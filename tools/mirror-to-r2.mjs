#!/usr/bin/env node
/** Warm the deployed model worker; it owns pinned downloads and R2 integrity metadata.
 * Run after deploying its manifest: node tools/mirror-to-r2.mjs [direct|transformers|all]
 */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export function selectEntries(manifest, mode = 'direct') {
  if (!['direct', 'transformers', 'all'].includes(mode)) {
    throw new Error('Usage: node tools/mirror-to-r2.mjs [direct|transformers|all]');
  }
  return Object.entries(manifest).filter(([key]) => {
    const transformer = key.includes('/resolve/main/') && !key.startsWith('YatharthS/FlashSR/');
    return mode === 'all' || (mode === 'transformers' ? transformer : !transformer);
  });
}

export async function warmEntry(key, entry, fetchImpl = fetch) {
  const response = await fetchImpl(`https://models.wyreup.com/${key}`, {
    redirect: 'error',
    signal: AbortSignal.timeout(15 * 60 * 1000),
  });
  if (!response.ok || !response.body)
    throw new Error(`Worker failed for ${key}: ${response.status}`);
  const reader = response.body.getReader();
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > entry.bytes) throw new Error(`Size mismatch for ${key}`);
      hash.update(value);
    }
    if (bytes !== entry.bytes || hash.digest('hex') !== entry.sha256) {
      throw new Error(`Integrity mismatch for ${key}`);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function main() {
  const { tsImport } = await import('tsx/esm/api');
  const { MANIFEST } = await tsImport('../packages/worker-models/src/manifest.ts', import.meta.url);
  const entries = selectEntries(MANIFEST, process.argv[2] ?? 'direct');
  for (const [key, entry] of entries) {
    await warmEntry(key, entry);
    console.log(`Verified: ${key} (${entry.bytes} bytes)`);
  }
  console.log(`Verified ${entries.length} model assets through the deployed worker.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
