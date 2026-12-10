// Bundle size check: enforce per-file gzipped size budget.
//
// Default budget is tight (150 KB gzipped) so per-page entry chunks stay
// fast. A handful of vendor chunks legitimately exceed that, so we give
// them their own budget with a documented reason. Tool-scoped execution
// does not guarantee invocation-only downloads: current PWA precache also
// stores some chunks. New entries here require justification in the comment.

import { readdir, readFile, stat } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';

const gzipAsync = promisify(gzip);

const DEFAULT_BUDGET_KB = 150;

/**
 * Per-file budget overrides. Filename matches by basename startsWith
 * (Astro emits hashed names like `gpt-4o.D_UW28gY.js`). Each entry is a
 * line documenting its tool-scoped use and relevant loading behavior.
 *
 * These are execution/use profiles, not an invocation-only download
 * guarantee; the current PWA precache also stores some chunks.
 */
const VENDOR_BUDGETS_KB = [
  // gpt-tokenizer's BPE vocabulary for GPT-4o; lazy-loaded by token-count.
  // (v2 emitted the chunk as gpt-4o.*, v3 as GptEncoding.* — same payload.)
  { prefix: 'gpt-4o.', budgetKb: 1100, why: 'gpt-tokenizer vocab; token-count tool only' },
  { prefix: 'GptEncoding.', budgetKb: 1100, why: 'gpt-tokenizer vocab; token-count tool only' },
  // libheif 1.23.5 inlined WASM measures 694.98 KiB gzip, HEIC tool only.
  { prefix: 'wasm-bundle.', budgetKb: 700, why: 'libheif decoder; heic-to-jpg tool only' },
  // Explicit package chunks keep PDF libraries out of generic es.* exemptions.
  { prefix: 'pdf-lib.', budgetKb: 250, why: 'pdf-lib; PDF tools only' },
  { prefix: 'pdf-lib-extended.', budgetKb: 250, why: '@cantoo/pdf-lib; PDF tools only' },
  // pdfjs-dist worker; loaded by every PDF tool but as a Web Worker.
  { prefix: 'pdf.worker.', budgetKb: 600, why: 'pdfjs Web Worker; PDF tools only' },
  { prefix: 'bank-pdf-worker-', budgetKb: 600, why: 'pdfjs-dist 6.4.299 dedicated bank PDF worker; execution is tool-scoped; current PWA precache also stores this chunk' },
  // pdfjs main chunk; loaded by PDF render tools.
  { prefix: 'pdf.', budgetKb: 500, why: 'pdfjs core; PDF tools only' },
  // Bundled SVGO; loaded by svg-optimizer.
  { prefix: 'svgo-optimizer-', budgetKb: 250, why: 'svgo; svg-optimizer tool only' },
  // OpenPGP.js; loaded by PGP tools.
  { prefix: 'openpgp.', budgetKb: 250, why: 'openpgp; pgp-* tools only' },
  // transformers.js base; loaded by AI text/image tools.
  { prefix: 'transformers.web.', budgetKb: 200, why: 'transformers.js; AI text/image tools' },
  // ONNX Runtime web bundle; loaded by AI tools that need it.
  { prefix: 'ort.bundle.', budgetKb: 500, why: 'onnxruntime-web; AI tools only' },
  // xlsx (SheetJS); loaded by Excel tools.
  { prefix: 'xlsx.', budgetKb: 500, why: 'sheetjs; excel-* tools only' },
  // exceljs; richer Excel parser used alongside sheetjs by some excel-* tools.
  { prefix: 'exceljs.min.', budgetKb: 300, why: 'exceljs; excel-* tools only' },
  {
    prefix: 'exceljs.browser.',
    budgetKb: 300,
    why: 'rebuilt scoped ExcelJS; spreadsheet tools only',
  },
  // Astro page chunk that wraps an excel tool's runner.
  { prefix: 'excel-', budgetKb: 250, why: 'excel-* tool page chunks; lazy-loaded' },
  // Main app entry. Larger than ideal — see ROADMAP "Tech debt" #5
  // (lazy-load runner variants in ToolRunner.svelte). Capped at 500 KB
  // to ring the alarm if it grows further while we work toward shrinking
  // it. Don't raise this without first re-evaluating the runner-split.
  { prefix: 'main.', budgetKb: 500, why: 'app entry; ROADMAP tech debt #5 to shrink' },
  // Astro tool runner top-level chunk.
  { prefix: 'ToolRunner.', budgetKb: 500, why: 'shared runner shell; same as main' },
  // The static core registry has separate utility-provider modules, each under the default cap.
  // Retarget the existing registry profile; browser/execution keep the default budget.
  { prefix: 'core-registry.', budgetKb: 250, why: '@wyreup/core registry; static providers separate; runner-loaded' },
  // html-minifier-terser is the bulk of the html-minify tool; lazy-loaded.
  { prefix: 'htmlminifier.', budgetKb: 200, why: 'html-minifier-terser; html-minify tool only' },
  // clean-css for css-minify; lazy-loaded.
  { prefix: 'clean-css.', budgetKb: 200, why: 'clean-css; css-minify tool only' },
];

/**
 * @param {string} file
 * @returns {number}
 */
function budgetForFile(file) {
  const name = basename(file);
  for (const { prefix, budgetKb } of VENDOR_BUDGETS_KB) {
    if (name.startsWith(prefix)) return budgetKb;
  }
  return DEFAULT_BUDGET_KB;
}

/**
 * @param {object} options
 * @param {string} options.targetDir
 * @param {string[]} options.extensions
 * @param {number} [options.maxGzipKb] When set, overrides every per-file
 *   budget with a single uniform cap. Used by tests; production callers
 *   omit this and rely on the per-file VENDOR_BUDGETS_KB table.
 * @returns {Promise<{ ok: boolean, violations: Array<{ file: string, sizeKb: number, budgetKb: number }> }>}
 */
export async function checkBundleSize({ targetDir, extensions, maxGzipKb }) {
  const violations = [];
  const files = await walkDir(targetDir);

  for (const file of files) {
    if (!extensions.some((ext) => file.endsWith(ext))) continue;
    const content = await readFile(file);
    const gzipped = await gzipAsync(content);
    const sizeKb = gzipped.length / 1024;
    const budgetKb = maxGzipKb ?? budgetForFile(file);
    if (sizeKb > budgetKb) {
      violations.push({
        file,
        sizeKb: Number(sizeKb.toFixed(2)),
        budgetKb,
      });
    }
  }

  return { ok: violations.length === 0, violations };
}

/**
 * Cloudflare Pages rejects any single asset over 25 MiB, and it rejects it
 * at *deploy* time — the build succeeds, CI goes green, and the failure only
 * shows up after the commit is already on main.
 *
 * checkBundleSize above can't catch this: it measures gzipped size and only
 * looks at .js/.mjs. Pages measures raw bytes and cares about every file. A
 * 25.6 MiB onnxruntime-web .wasm went through CI clean for exactly that
 * reason, then broke the deploy.
 *
 * So this walks every file and compares raw size against the real limit.
 * `warnRatio` surfaces assets that are close enough to matter — the ONNX
 * wasm currently sits around 95%, so a routine patch bump can push it over.
 *
 * @param {object} options
 * @param {string} options.targetDir
 * @param {number} [options.limitBytes] Pages' hard per-file cap.
 * @param {number} [options.warnRatio] Fraction of the limit that triggers a warning.
 * @returns {Promise<{ ok: boolean, violations: Array<{ file: string, bytes: number }>, warnings: Array<{ file: string, bytes: number, pct: number }> }>}
 */
export async function checkPagesFileSize({
  targetDir,
  limitBytes = 25 * 1024 * 1024,
  warnRatio = 0.9,
}) {
  const violations = [];
  const warnings = [];
  const files = await walkDir(targetDir);

  for (const file of files) {
    const { size } = await stat(file);
    if (size > limitBytes) {
      violations.push({ file, bytes: size });
    } else if (size >= limitBytes * warnRatio) {
      warnings.push({ file, bytes: size, pct: Math.round((size / limitBytes) * 100) });
    }
  }

  return { ok: violations.length === 0, violations, warnings };
}

async function walkDir(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await walkDir(full)));
      } else {
        files.push(full);
      }
    }
    return files;
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

// CLI entry point
if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await checkBundleSize({
    targetDir: 'packages/web/dist',
    extensions: ['.js', '.mjs'],
  });

  const pages = await checkPagesFileSize({ targetDir: 'packages/web/dist' });

  if (!result.ok || !pages.ok) {
    if (!result.ok) {
      console.error('Bundle size check FAILED:');
      for (const v of result.violations) {
        console.error(`  ${v.file}: ${v.sizeKb} KB (budget ${v.budgetKb} KB)`);
      }
    }
    if (!pages.ok) {
      console.error('Cloudflare Pages per-file limit EXCEEDED (deploy would fail):');
      for (const v of pages.violations) {
        console.error(`  ${v.file}: ${(v.bytes / 1024 / 1024).toFixed(2)} MiB (limit 25 MiB)`);
      }
    }
    process.exit(1);
  }

  for (const w of pages.warnings) {
    console.warn(`  warning: ${w.file} is ${w.pct}% of the 25 MiB Pages limit`);
  }

  console.log(`Bundle size check passed`);
}
