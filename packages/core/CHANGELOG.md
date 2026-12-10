# @wyreup/core

## 3.0.5

### Patch Changes

- 6fdc462: Bundle SVGO with the patched CSS selector parser so consumers no longer install the vulnerable transitive dependency for the SVG Optimizer.

## 3.0.4

### Patch Changes

- b822017: Load browser FFmpeg assets from models.wyreup.com, share engine initialization across concurrent callers, and retry initialization after a load failure.

## 3.0.3

### Patch Changes

- ef0797d: Require the patched fast-xml-parser release and rebuild the maintained ExcelJS archive bundle with patched glob and minimatch.
- Updated dependencies [ef0797d]
  - @wyreup/exceljs@0.2.2

## 3.0.2

### Patch Changes

- d407751: Fix Redact PDF to remove covered text and image pixels instead of drawing recoverable visual covers. Rebuild pages locally at 144 DPI with extractable text outside the boxes, and discard source metadata, annotations, forms and attachments.
  
  Resolve Node standard-font assets to retain visible text. Add image-only export to remove all text layers, including hidden or misaligned OCR, and omit output timestamps. Explain positional text retention and discarded visible annotations/forms.

## 3.0.1

### Patch Changes

- 62c37c1: Update the packaged Core and MCP guides for Wyreup's free-only service.

## 3.0.0

### Major Changes

- deeadbd: Replace retiring hosted analysis, grammar and speech models. Speech now supports English and Spanish only, with a 500-byte input limit. Grammar input is limited to 4,000 bytes; analysis document and question limits are 34,000 and 1,500 bytes. Limits also apply to normalized text.

### Patch Changes

- 1c00d0a: Preserve the original whitespace and UTF-8 byte-order mark when submitting files to Fix Grammar, and reject invalid UTF-8 before dispatch.

## 2.2.0

### Minor Changes

- abbcfca: `transcribe-pro` takes a `format` parameter: `text` (default, unchanged), `srt` or `vtt`. Subtitle formats return the hosted model's timed captions as an SRT or WebVTT file, at the same 3-credit cost. If the model returns no timed cues (including a header-only WebVTT), the run fails and the credits are refunded.
  
  `convertVttToSrt` (and so `convert-subtitles`) no longer drops cue text that is only a number, such as "42"; only a cue identifier before the timing line is removed. CLI and MCP save `application/x-subrip` output as `.srt` and `text/vtt` as `.vtt`, and the CLI prints SRT to the terminal like other text. MCP returns SRT inline like other text when no output path is given, instead of refusing it after the run. `convertVttToSrt` also keeps a cue that follows the `WEBVTT` header without a blank line.

## 2.1.1

### Patch Changes

- 9043360: Ship the maintained spreadsheet library's Node archive runtime with fixed glob and minimatch dependencies and recorded source and license provenance. Preserve streaming workbook writes, queued data and file-backed images without requiring consumer dependency overrides.
  
  Existing application lockfiles should be refreshed and audited when upgrading; repository resolution overrides do not update a consumer's preexisting lockfile. Package-manager audits do not inspect bundled archive code, which is checked through the recorded graph and full workspace audit before release.
- Updated dependencies [9043360]
  - @wyreup/exceljs@0.2.1

## 2.1.0

### Minor Changes

- ffd0fd0: Add calculators, developer helpers, planning tools and local file converters to the default catalog. Extend text, date, color and data tools with bounded validation and cancellation. Support typed CLI parameters and MCP schemas, and disclose the public domain-registration lookup. Include dedicated local file workers and their PDF.js license and patch notices. Add the browser execution entry while preserving the root API and shared runtime state.

  The MCP major release makes the tightened filesystem contract explicit: filesystem tools require macOS, Linux, or WSL and protected directories; native Windows fails closed.

### Patch Changes

- ffd0fd0: Preserve every file through one-input chain steps, enforce declared input limits, harden PDF processing, correct AI model pipeline selection, keep CLI watch and fallback egress lifecycle safe, and make MCP worker execution validate its paths, sizes, version, and model CDN egress. Filesystem-backed MCP calls now require macOS, Linux, or WSL and fail closed on native Windows, where Node cannot verify the required ACL and handle-relative path guarantees.

  PDF compression reports a processing error when every attempted supported image fails to decode or encode. It still preserves the original when successful re-encoding does not reduce size, and skips unsupported image encodings.

  Blank optional fields in hosted Pro requests use their documented defaults, including the JSON extraction schema hint. Invalid types and oversized fields remain rejected before provider work.

  MCP file reads reject named pipes without blocking while retaining regular-file, ownership, symlink, and inode checks.

## 2.0.3

### Patch Changes

- 28e7ec5: Correct PDF visual-cover disclosures: rectangles and subsequent PDF compression do not securely remove covered content. Update related web recommendations and distributed tool descriptions.

## 2.0.2

### Patch Changes

- Make published dependency manifests deterministic after workspace version conversion so repeated releases preserve exact package archive integrity.

## 2.0.1

### Patch Changes

- 7a9ce82: Preserve displayed EXIF orientation when re-encoding PNG and WebP images, including metadata removal. Bound orientation parsing to each container's metadata payload and validate TIFF tag type, count, and offsets while preserving JPEG lossless orientation updates.

## 2.0.0

### Major Changes

- 6880ace: Require Node.js 22.13.0 or newer and upgrade vulnerable document, image, markup, model and MCP dependencies. AI tools retain the official optional @huggingface/transformers peer in core, with the runtime included in CLI and MCP. Update transitive dependencies in existing consumer lockfiles with npm update or pnpm update --depth Infinity.
  
  Spreadsheet and DOCX tools use maintained, integrity-pinned library distributions with patched dependencies and audited browser bundles. Spreadsheet UUID generation uses native cryptographic UUIDs; DOCX includes the library API without the unrelated standalone command-line parser.
  
  Upgrade to OpenPGP.js 6. Standard v4 keys, protected keys, armored/binary messages and detached signatures remain interoperable. Experimental legacy v5 keys are rejected by the upstream default. Browser cryptography requires a secure context.
  
  Correct image similarity to process decoded image pixels with the image-feature-extraction pipeline, keep quantized model selection consistent across runtimes, and adapt PDF.js lifecycle and DOCX inputs for Node and browsers.

### Patch Changes

- Updated dependencies [6880ace]
  - @wyreup/exceljs@0.2.0
  - @wyreup/mammoth@0.2.0

## 1.0.1

### Patch Changes

- 97981c3: Fix `WYREUP_CORE_VERSION` reporting `0.0.0`.

  The constant was a hardcoded string literal in `src/index.ts`, written at the
  scaffold commit and never updated since — so the published package advertised
  `0.0.0` all the way through the 1.0.0 release. Changesets rewrites
  `package.json` on release and has no reason to touch a literal in source, so the
  two could only ever drift further apart.

  It's now injected by tsup's `define`, read from `package.json` at build time, in
  both the browser and node bundles. Built output reports the real version;
  importing from source (tests) yields `0.0.0-src`, an intentionally
  unbuildable-looking sentinel rather than a plausible wrong number.

## 1.0.0

### Major Changes

- 3d038e0: **Breaking (`@wyreup/core`): `@huggingface/transformers` is now an optional peer dependency instead of a direct dependency.**

  Installing `@wyreup/core` used to pull in `@huggingface/transformers`, which
  depends on `sharp@^0.34.5` — a range with unpatched libvips advisories
  (CVE-2026-33327, -33328, -35590, -35591; patched in sharp 0.35.0). Verified by
  installing the published package from npm: consumers received sharp 0.34.5.

  npm gives a library no way to fix this for its consumers. `pnpm.overrides` and
  npm `overrides` only apply in the _root_ project, so ours protect this repo but
  are not published. Declaring `sharp@^0.35.3` directly in core doesn't work
  either — `^0.34.5` means `>=0.34.5 <0.35.0`, so the ranges are disjoint and npm
  installs both, with transformers still loading its own nested 0.34.5. Both were
  tested rather than assumed.

  Since only 12 of ~276 tools need transformers, making the other 264 carry a
  vulnerable transitive dependency wasn't defensible. Consumers now opt in, which
  also puts the sharp version in their project root where an override actually
  takes effect.

  **If you use only non-AI tools:** nothing to do. You no longer install
  transformers, onnxruntime, or sharp at all — a much smaller install with no HIGH
  advisories.

  **If you use the AI tools** (anything calling `getPipeline`), install the peer:

  ```
  npm install @huggingface/transformers
  ```

  and pin a patched sharp in your project root:

  ```json
  { "overrides": { "sharp": "^0.35.3" } }
  ```

  Calling an AI tool without the peer installed now throws an error naming both
  steps, rather than a bare module-not-found.

  `@wyreup/cli` and `@wyreup/mcp` are unaffected in behaviour: they're
  applications rather than libraries, so they now declare
  `@huggingface/transformers` directly and their AI tools keep working with no
  action required. Note this means they still resolve the vulnerable sharp
  transitively — that exposure is now confined to the two packages that genuinely
  need it, and can only be fully resolved upstream in transformers.

## 0.9.0

### Minor Changes

- 650b74c: New PRO tool translate-document-pro: whole-document translation (PDF/text, 100+ languages, hosted m2m100), 3 credits, 40-page cap.

## 0.8.2

### Patch Changes

- cb33668: Rename the hosted OCR tool's display name to "High-Accuracy OCR" — it shared
  the literal name "OCR" with the free on-device tool, making the pair
  indistinguishable on tool pages, suggestions, and agent tool lists. Ids and
  slugs are unchanged.

## 0.8.1

### Patch Changes

- 52efd5d: Curated chainSuggestions for ~50 high-traffic tools so "Use this result in"
  suggestions read as sensible next actions instead of raw MIME matches.
- 65de1de: Compress-family tools (compress, pdf-compress, compress-video,
  compress-image-to-size) never return an output larger than the input without
  keeping the original bytes or, when a format/container change was explicitly
  requested, emitting a clear warning.

## 0.8.0

### Minor Changes

- bf1651d: Eight new tools from the phase-2 opportunities review, batch 2: merge-audio and audio-speed (the thinnest category, riding the existing ffmpeg engine — join clips, change speed with natural pitch), images-to-gif (animated GIF from stills via gifenc), epub-to-text (completes the document trio next to pdf-to-text/docx-to-text), har-sanitize (strip cookies/tokens/auth from network captures before sharing — redacts in place, stays DevTools-loadable), vcf-to-csv (contacts to spreadsheet, sibling of ics-to-csv), toml-convert (TOML⇄JSON via smol-toml), and ip-subnet-calc (CIDR math with correct /31 and /32 handling). All free, all local, all with curated chain suggestions that lead with free tools.

## 0.7.0

### Minor Changes

- 9fe2e7a: Six new tools from the phase-2 opportunities review: heic-to-jpg (iPhone HEIC/HEIF to JPG/PNG/WebP via libheif wasm — unlocks Apple photos for every image tool), compress-image-to-size (hit an exact KB target for passport/visa/upload forms; binary-searches quality then optionally downscales; never touches already-small files), image-collage (strip or grid from 2-20 photos), pixelate-region (block-pixelate a region — or everything — before sharing screenshots), ics-to-csv (calendar exports to CSV/JSON for the spreadsheet suite), and x509-decode (PEM/DER certificate to a readable report with SANs, validity, and fingerprints). All run entirely in the browser, all wired into chain suggestions.

## 0.6.9

### Patch Changes

- 174011f: split-sheets gains curated chain suggestions (zip-extract, zip-info, zip-flatten); the phase-1 review's two "dead-end tool" claims were verified false and corrected.

## 0.6.8

### Patch Changes

- 42a4e90: Truth-in-metadata pass from the phase-1 tool review: descriptions now disclose actual behavior (csv-json array requirement, csv-merge dropped key column, color-palette transparency handling, word-counter markdown counting, pdf-flatten no-op passthrough, image-diff JSON stats output, pdf-metadata read-mode JSON, url-build spec-param input, strip-video-metadata container-only scope); bg-remove and color-blind-simulator declare their real image/\* output; roman-numeral no longer claims file input it ignores.

## 0.6.7

### Patch Changes

- e763e4b: 249 of 261 tools now carry curated chainSuggestions (semantic next-step lists from the phase-1 tool review, filtered to MIME-legal edges; JSON-report tools fall back to the generic JSON utilities). Inline per-tool suggestions keep precedence. The web chain panel, CLI, and MCP all read this via the default registry.

## 0.6.6

### Patch Changes

- 955165a: Compress never returns a larger file than its input: when a same-format re-encode comes out bigger (flat-color PNGs, screenshots), the original bytes are returned untouched. Also renames the hosted upscale tool to "Upscale (Hosted GPU)" to distinguish it from the free in-browser "Upscale 2x".

## 0.6.5

### Patch Changes

- d1191e4: Update cron-parser to v5 (CronExpressionParser.parse API); cron tool behavior unchanged, 'L' day markers are filtered out of the numeric field lists as before.

## 0.6.4

### Patch Changes

- 69fa8a4: Follow-up hardening: linear indexOf-based comment stripping in css/xml/html-clean formatters, backslash escaping in openapi-report table cells, bounded money regex in pdf-extract-data, formula-backed Date headers stringify correctly again in Excel-to-JSON, and install-skill's local read is race-free and FreeBSD-correct via open+fstat.

## 0.6.3

### Patch Changes

- 61af8e9: Harden tool internals against adversarial input: 13 quadratic-backtracking regexes rewritten to linear parsing (base32, convert-subtitles, css-formatter, markdown-frontmatter, morse-code, pdf-extract-data, pgp-armor, text-stats-by-paragraph, text-template, video-quality-metrics, word-counter), and sanitization gaps closed in html-clean (attributed closing tags, recombination via loop-until-stable), html-formatter/xml-formatter (comment recombination), html-extract-links (entity double-decoding), and openapi-report (CR in table cells). Each fix ships with a pathological-input regression test.

## 0.6.2

### Patch Changes

- 5861f16: Update runtime dependencies to current majors: tesseract.js ^7.0.0 and gpt-tokenizer ^3.4.0 in core, commander ^15.0.0 in the CLI. No API changes; full test suite passes on the new versions.
- b556b2e: Security dependency bumps: js-yaml to ^4.3.0 (quadratic-complexity DoS in merge-key handling, affects >= 4.0.0 <= 4.1.1) and diff to ^8.0.3 (DoS in parsePatch/applyPatch in the 6.x-7.x line).
- 8b8bff3: Security hardening: password-generator now draws characters and shuffles with rejection-sampled unbiased randomness (a bare modulo over getRandomValues skewed toward low charset indices), and install-skill reads local --source files without a stat-then-read TOCTOU window.

## 0.6.1

### Patch Changes

- 5b603dc: Security hardening from a full-platform review.
  - **html-to-pdf**: sandbox the render iframe (`allow-same-origin` without `allow-scripts`) so untrusted HTML can no longer execute scripts in the page origin, while preserving html2canvas screenshotting.
  - **markdown-to-html**: escape raw embedded HTML and neutralize `javascript:`/`data:`/`vbscript:` link hrefs (marked 15 does not strip these by default) to prevent XSS, especially when chained into html-to-pdf.
  - **csv-to-excel / json-to-excel**: defang spreadsheet formula injection by prefixing cell values that begin with `= + - @` (or tab/CR) so they import as literal text.
  - **regex tools**: reject catastrophic-backtracking (ReDoS) patterns and cap pattern length before execution.
  - **preflight**: distinguish un-analysed files (oversized / no checker) from genuinely clean ones via a new `unanalysed` verdict.
  - **MCP egress lock**: the key-holding worker now always installs the lock and derives its allowlist from the IPC-delivered, parent-validated origin; the disable flag and origin override are no longer forwarded into the worker, and the test-only reset is inert outside tests.
  - **MCP chains**: enforce per-step and cumulative size caps on intermediate outputs to prevent memory exhaustion.
  - **CLI**: `watch` now writes outputs via the atomic, symlink-safe, 0600 publisher; `login` warns when an API key is passed as a positional argument; `install-skill` enforces content-type, size, and optional SHA-256 integrity checks on fetched skills.

## 0.6.0

### Minor Changes

- f2b1c8f: Add 18 ffmpeg.wasm media tools, all client-side and free-tier on the existing ffmpeg core (no new dependencies):
  - Editing: resize-video, mute-video, rotate-video, extract-frame, replace-audio, crop-video, reverse-video, fade-video (in/out), loop-video, letterbox-video, vignette-video, video-volume, video-side-by-side.
  - Audio: normalize-loudness (EBU R128 / ATSC / Spotify / Apple Music / YouTube / Amazon targets), analyze-loudness (LUFS/true-peak report), mix-audio (background music), strip-video-metadata.
  - Measurement: video-quality-metrics (PSNR/SSIM).

  Also fixes discoverability: audio/convert/inspect tools (trim-media, convert-audio, etc.) now carry secondary `categories[]` so they surface under the right filters, and `registry.byCategory` matches `categories[]` so CLI/MCP listings agree with the web catalog.

## 0.5.0

### Minor Changes

- 490b3d5: Add `cron-from-text` — generate a cron expression from a natural-language schedule.

  Recognises: `every N minutes/hours/days/weeks/months`, specific times
  (`HH:MM`, 12h with am/pm, `midnight`, `noon`), days of week
  (`monday`–`sunday`, `weekdays`, `weekends`, lists), and days of month
  (`1st`, `last day`).

  Output is JSON with `cron` (5-field), `fields` breakdown,
  `explanation`, `confidence`, `matchedTokens`. Free permanent — no
  LLM, no model. When no heuristic matches, returns `confidence:
'no-match'` with an `upgrade` field for the future hosted-AI fallback.

  Public exports: `cronFromText` (ToolModule), `generateCronFromText`
  (standalone function), types, defaults.

- c31656b: Add `image-to-ascii` — convert any image to ASCII or Unicode-block art.

  Configurable output width (10-400 columns), three character ramps
  (standard 70-char Paul Bourke ramp, simple 10-char, Unicode blocks),
  optional invert for dark-mode terminals. Rec. 709 luminance with
  alpha-blend onto white background.

  Output is `text/plain` — paste anywhere monospace renders. Free
  permanent — pure canvas + math, no LLM.

  Public exports: `imageToAsciiArt`, `imageToAscii`, types, defaults.

- 84e2a81: Add `setModelCdn` — single configuration point for AI model fetch host.

  `packages/core/src/lib/model-cdn.ts` provides:
  - `setModelCdn(base)` — point all model fetches at a different host.
  - `getModelCdn()` — read the configured base (null = upstream defaults).
  - `modelUrl(path, upstreamFallback)` — used inside tools to resolve URLs.

  Wired up:
  - `face-blur` (MediaPipe WASM + face-detector model)
  - `audio-enhance` (FlashSR ONNX)
  - `convert-geo` (gdal3.js WASM/data/js)
  - `transformers.js` pipeline loader (auto-mirrors `env.remoteHost`)

  Defaults stay the upstream CDNs (jsdelivr, googleapis, huggingface) so
  this change is a no-op until `setModelCdn()` is called.

  Migration path to R2 self-hosting:
  1. Provision an R2 bucket `wyreup-models`, mirror upstream model paths.
  2. Call `setModelCdn('https://models.wyreup.com')` once at app startup.
  3. Drop third-party domains from the privacy-scan allow-list.

  8 new tests cover the helper; existing tool tests unaffected.

- c0fd450: Add `pdf-extract-data` — extract structured fields from invoice /
  receipt PDFs without an LLM.

  Pure heuristic — runs pdf.js text extraction in-browser, then a
  labelled-money + date + invoice-number + line-item pass over the
  text. No model download, no upload.

  Detected fields:
  - **vendor** — first non-numeric line near the top of the PDF.
  - **invoiceNumber** — after Invoice / Receipt / Order / Reference labels.
  - **date** — first ISO (`YYYY-MM-DD`), US (`MM/DD/YYYY`), or long-form
    (`May 14, 2026`) date.
  - **total** — after Total / Amount Due / Grand Total labels; fallback
    to the largest currency amount in the document.
  - **subtotal** — after Subtotal / Sub-total labels.
  - **tax** — after Tax / Sales Tax / VAT / GST labels.
  - **lineItems** — description + amount pairs from rows that match the
    layout (excludes the total/subtotal/tax lines).

  Configurable currency symbol (`$` default; works with `£`, `€`, etc.).
  Output includes a confidence score (`high` / `medium` / `low`),
  warnings for missing fields, and the raw extracted text so callers
  can run their own checks.

  Public exports: `pdfExtractData` (ToolModule), `extractPdfData`
  (PDF → fields), `extractFieldsFromText` (pure text → fields, useful
  for testing and downstream composition), types, defaults.

  19 tests using a synthetic invoice text corpus.

- a76433d: Add `prompt-injection-demo` — visualise where prompt-injection content
  hides in text.

  Surfaces three categories of risk in one pass:
  1. **Hidden / invisible content** — zero-width characters, BOM, control
     chars (would be hidden from a human reader but seen by an LLM).
  2. **Confusable lookalikes** — Cyrillic а vs Latin a, Greek ο vs Latin o,
     fullwidth and mathematical alphanumeric impersonators. Mixed-script
     tokens that combine alphabets in one word.
  3. **Instruction-override phrases and chat fences** — "ignore previous
     instructions", "disregard the above", "you are now", `[INST]` /
     `[/INST]`, `<|im_start|>` / `<|im_end|>`, `System:` role spoofing,
     named jailbreaks (DAN).

  Each finding has a start/end offset, severity, kind, and human-readable
  detail. Output JSON also includes a pre-rendered HTML view with
  `<mark data-kind="…" data-severity="…">` spans the UI can show directly
  — ready for a side-by-side "before/after" demo.

  Composes `text-confusable`'s analyzer for the homoglyph layer. Free
  permanent — no LLM. 19 tests.

  Public exports: `promptInjectionDemo`, `analyzePromptInjection`,
  types, defaults.

- 909186d: Self-host every AI model fetch on R2 via `models.wyreup.com`.

  The browser, CLI, and MCP no longer touch huggingface.co,
  cdn.jsdelivr.net, or storage.googleapis.com at runtime. All model
  URLs (face-blur WASM + tflite, audio-enhance ONNX, convert-geo
  gdal3.js bundle, and every transformers.js pipeline) route through
  `models.wyreup.com` — a first-party Cloudflare Worker
  (`packages/worker-models/`) backed by the `wyreup-models` R2 bucket.

  The Worker serves cached objects directly from R2 and lazy-mirrors
  from the original upstream on cache-miss, writing back to R2 in
  the background. Cold-start cost: one upstream fetch per file ever,
  happening server-side inside Cloudflare's network. Hot path:
  first-party R2 origin, no third-party touch.

  Wired automatically in:
  - **Web app** — `BaseLayout.astro` calls `setModelCdn` before any
    tool runner hydrates.
  - **`@wyreup/cli`** — startup; override with `WYREUP_MODEL_CDN=<url>`
    or `WYREUP_MODEL_CDN=disabled` to fall back to upstream CDNs.
  - **`@wyreup/mcp`** — same startup pattern.

  Privacy-scan allow-list updated to remove `jsdelivr.net`,
  `googleapis.com`, and `huggingface.co` — any future code that
  sneaks them back in will now fail `tools/check-privacy.mjs`.

- 7adf1f8: Add `regex-explain` — translate a regex into plain English.

  Walks the regexp-tree AST (same parser as `regex-visualize`) and emits
  an ordered per-part breakdown: each entry has the source fragment, a
  plain-English meaning, and a kind tag (`literal` / `class` / `group` /
  `assertion` / `quantifier` / `alternation` / `backreference` /
  `special`).

  Recognises ~30 known patterns by shape (emails, URLs, UUIDs, IPv4,
  dates, hex colors, etc.) via shared `regex-from-text` patterns table —
  when the input regex matches a known shape, the summary calls it out
  ("Recognised pattern: Email addresses.").

  Notes active flags in the summary (`g`, `i`, `m`, `s`, `u`, `y`).
  Output is JSON. Free permanent — no LLM. Completes the regex tool
  suite: `from-text` → `tester` → `visualize` → `explain`.

  Public exports: `regexExplain`, `explainRegex`, types, defaults.

- b8a8027: Add `regex-from-text` — generate a regex from a natural-language description.

  Heuristic engine covers ~30 common patterns: emails, URLs, phone numbers,
  ISO and US dates, UUIDs, hex colors, IPv4 / IPv6, credit cards, SSNs, ZIPs,
  hashtags, mentions, markdown links, HTML tags, semver, prices, percentages,
  unix timestamps, comments (JS/Python/HTML), file paths, emoji, and more.

  Detects flag modifiers in the description ("case insensitive", "multiline",
  "first match only", etc.) and combines them with each pattern's defaults.

  Output is JSON with `pattern`, `flags`, `fullRegex`, `explanation`,
  `confidence` (`high` | `medium` | `low` | `no-match`), and any
  `alternatives`. Chains cleanly into `regex-tester` and `regex-visualize`.

  When no heuristic matches, returns `confidence: 'no-match'` and an
  `upgrade` field — the no-match path is the seam where the future hosted-AI
  variant will plug in.

  Public exports: `regexFromText` (ToolModule), `generateRegexFromText`
  (standalone function), `RegexFromTextParams`, `RegexFromTextResult`,
  `defaultRegexFromTextParams`.

- 3e30ec5: Comprehensive security hardening across the toolkit. Full design + threat model in `docs/superpowers/specs/2026-05-24-wyreup-mcp-hardening-design.md`; this release applies the full plan plus follow-ups from two external security reviews.

  **`@wyreup/mcp`** — nine defense-in-depth layers around tool execution:
  - **Process isolation** — every tool call (free + Pro) runs in a `child_process.fork` worker. Native-binding SIGSEGV cannot take down the server. Worker spawns with a strict env allowlist (no `NODE_OPTIONS`, no `LD_PRELOAD`, no `WYREUP_API_KEY`; Pro bearer passed via IPC). `execArgv` filtered to a vetted allowlist (no `--inspect`, `--require`, etc.). Disable for debugging via `WYREUP_DISABLE_WORKER_ISOLATION=1`.
  - **Path allowlist** — `input_paths` / `output_path` / `output_dir` resolved via `fs.realpath` and prefix-checked against `WYREUP_ALLOW_PATHS` (default: CWD + `os.tmpdir()`; `*` disables). Worker re-validates immediately before each `fs` op to close the TOCTOU window. Symlink-escape blocked. Resolved allowed roots logged to stderr at startup.
  - **Atomic, symlink-safe output writes** — `atomicPublish` writes to `<target>.tmp.<pid>-<uuid>` with `O_EXCL`, then publishes via `rename` (overwrite mode) or `link` (exclusive-create mode). Symlinks at the target rejected via `lstat` in **both** modes — `open(target, 'w')` is never called. Published files have mode `0o600` (owner-only).
  - **Per-tool timeout** — `timeout_ms` on every tool, default 300 000, range [1, 3 600 000]; `0` requires `WYREUP_ALLOW_DISABLE_TIMEOUT=1`. Strict validation rejects NaN / Infinity / negative / fractional. No kill timer scheduled when timeout disabled.
  - **Capability annotations** — MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) on every tool listing so clients (e.g. Claude Code) can drive approval UI. `wyreup_chain` advertises worst-case annotations.
  - **Input / intermediate / output size caps** — aggregate `WYREUP_MAX_INPUT_BYTES` (default 500 MB) checked at three points.
  - **Audit log** — opt-in JSONL via `WYREUP_AUDIT_LOG` (file created mode `0o600`); strict mode via `WYREUP_AUDIT_REQUIRED=1`. `params` intentionally excluded from records.
  - **Bearer-token sanitizer** — wraps every error output path. Redacts the literal API key plus `Bearer <token>` patterns.
  - **`fetch` egress lock** — `globalThis.fetch` restricted to `WYREUP_ORIGIN`. Manual-redirect handling: cross-origin 3xx blocked, 5-hop max. Installed via side-effect import in the bin entry so no module captures the original fetch first. Disable with `WYREUP_DISABLE_EGRESS_LOCK=1`.

  Schema invariant: every tool exposes `input_paths`, `params`, `timeout_ms`, `allow_overwrite`, plus `output_path` or `output_dir`. No other path-bearing field. CI-enforced.

  **Behavioral change:** outputs no longer silently overwrite. Pass `allow_overwrite: true` to preserve old behavior. Symlink targets are rejected regardless of `allow_overwrite`.

  **`@wyreup/cli`** — symmetric defenses for the shell surface:
  - `atomicPublish` replaces 5 plain `writeFile` call sites in `run` and `chain`. Same symlink rejection and atomic publish semantics as MCP.
  - `--overwrite` flag (default false), `--timeout <ms>` flag (same validation as MCP).
  - Multi-origin egress lock — allows both `WYREUP_ORIGIN` (default `https://wyreup.com`) and `WYREUP_MODEL_CDN` (default `https://models.wyreup.com`).
  - Bearer-token sanitizer wired through `printError` helper; applied to `executeTool`, `executeChain`, and `balance` error paths.

  **`@wyreup/core`** — parser-level hardening and per-tool budgets:
  - **New module `lib/budget.ts`** — exports `BudgetExceededError`, `assertPdfPageBudget`, `assertDurationBudget`, `assertDimensionsBudget`. New optional `Tool.budget?: ToolBudget` field.
  - **New module `lib/zip-safety.ts`** — exports `MAX_ZIP_ENTRIES` (50 000), `MAX_ZIP_UNCOMPRESSED_BYTES` (4 GB), `sanitizeZipEntryName`, `assertEntryBudget`, `assertDeclaredSizeBudget`, `ZipSafetyError`.
  - **Archive bomb defenses** — `zip-extract`, `zip-flatten`, `zip-remove`, `zip-info` enforce: entry-count cap (50 000), aggregate uncompressed cap (4 GB), filename sanitization (strips leading slashes, drops `..` traversal, normalizes Windows separators, blocks null-byte tricks). Enforcement runs **before decompression** via declared `uncompressedSize` + **per-chunk during stream** via `entry.internalStream()` — bytes never accumulate in heap before the cap fires.
  - **PDF page-count budgets** declared on 27 tools — `chat-long-pdf-pro` / `pdf-q-and-a` / `pdf-summarize` / `pdf-suspicious` get 500 (LLM-backed, per-page cost is huge); `pdf-compress` / `pdf-flatten` / `rotate-pdf` / `pdf-redact` / extraction tools get 2 000; metadata / split / merge tools get 5 000.
  - **Audio / video duration budgets** declared on 7 tools — `transcribe` / `convert-audio` / `extract-audio` get 4 hr; `audio-enhance` / `convert-video` / `compress-video` / `burn-subtitles` get 2 hr. Probe runs after the existing duration-known step, before the transform.
  - Adversarial lock-down tests for `parseChainString` — pin the threat model so a future refactor cannot silently add regex (ReDoS), eval-like coercion (RCE), or nested-object coercion (prototype pollution).

  **Cross-cutting follow-ups from two external security reviews:**
  - `__Host-` cookie prefix on the session cookie (was `wyreup_session`, now `__Host-wyreup_session`). Browser-enforced invariants for `Secure` + `Path=/` + no `Domain`.
  - `X-Wyreup-CSRF: 1` header gate on every state-changing cookie-authed POST endpoint (`tools/pro/run`, `account/keys`, `account/keys/revoke`, `account/signout`, `credits/checkout`, `admin/grant`). Bearer-authed callers (CLI / MCP) bypass — cookies aren't in play.
  - `/api/tools/pro/run` error sanitization — raw `String(err)` no longer returned to the client. Generic message + `requestId` (the spend ledger ID, already in scope) for operator correlation.
  - Cap of 10 active (non-revoked) keys per user — closes the persistence vector if a session or key is compromised.
  - PWA share-intake cache: per-file 100 MB cap, timestamp + 10-minute TTL sweep on service-worker `activate` and at every `handleShareTarget`. Backstop for the `/share-receive` page failing to clean up.
  - Triggers system **G5** — confirmed-bypass now disabled for chains containing Pro tools (`tool.cost === 'credit'`). The preview sheet always shows for Pro-tool chains so the user sees the network-egress disclosure before any byte reaches `wyreup.com`. Same pattern as G4's high-suspicion-verdict force.
  - `worker-models` ships streaming SHA-256 manifest verification via Cloudflare's `crypto.DigestStream` — no memory cap, every cached model size including `m2m100_418M` (~1 GB) is verified. R2 cache write passes the stream directly (no chunk buffering). Mismatch deletes the just-uploaded R2 object.

  **Documented non-defenses** in `SECURITY.md`: raw `node:http` / `node:net` / native-extension sockets; tool-spawned subprocesses; DNS-channel exfiltration; MCP clients ignoring capability annotations; image-dimension per-tool budgets (sharp / jsquash internal limits cover the practical surface).

- 6d8214a: Add `ToolSeoContent` — optional richer content for the public tool page.

  A tool can now declare `seoContent` with:
  - `intro` — one to three paragraphs explaining what the tool is for.
  - `useCases` — bullet list of common uses.
  - `faq` — Q&A pairs (also emitted as FAQPage JSON-LD).
  - `alsoTry` — curated cross-links with the reason to click them.

  When `seoContent` is present the public page renders the full body and
  adds a FAQPage schema for SERP enhancement. When absent the page falls
  back to auto-generated sections from existing metadata
  (`description` / `llmDescription` / `input` / `output` / `cost` /
  `memoryEstimate` / `installGroup`) — every tool page is now richer
  than the previous one-line description, regardless of whether
  `seoContent` was filled in.

  `seoContent` populated for: `regex-from-text`, `regex-explain`,
  `regex-visualize`, `cron-from-text`, `sql-format-explain`,
  `image-to-ascii`, `prompt-injection-demo`, `pdf-extract-data`.

- a93afa8: Add `sql-format-explain` — pretty-print SQL and annotate each clause
  with a plain-English meaning.

  Walks the formatted SQL clause by clause (SELECT, FROM, JOIN /
  LEFT / RIGHT / FULL / CROSS, WHERE, GROUP BY, HAVING, ORDER BY, LIMIT,
  OFFSET, UNION / INTERSECT / EXCEPT, INSERT / UPDATE / DELETE,
  RETURNING, WITH / CTEs) and emits structured annotations: the clause
  keyword, its body, and an explanation.

  Detects the statement type, flags aggregate functions in SELECT, and
  builds a one-line summary (e.g. "Read query, with joins, with grouping,
  with filtering, with sorting, with row limit.").

  Supports dialects: standard SQL, PostgreSQL, MySQL, SQLite, BigQuery.
  Free permanent — no LLM. Composes the existing `sql-formatter` library.

  Public exports: `sqlFormatExplain`, `explainSql`, types, defaults.

- bb025af: Wave T — trigger rules: drop a file, get the right pipeline proposed.

  A trigger rule binds a file MIME pattern to a saved chain. When a
  matching file arrives anywhere on Wyreup, the rule's chain is
  _proposed_ via a preview sheet — never auto-run. The user confirms;
  the chain executes locally.

  **`@wyreup/core` additions** (all new public API):
  - `TriggerRule`, `TriggerKit` types — versioned schema (v1).
  - `matchRule(fileMime, rules, fires)` — pure-function matcher,
    most-specific MIME wins, user-`order` tiebreak, deterministic id
    tiebreak; rate-limit gate is part of the match outcome.
  - `parseTriggerKit`, `serializeTriggerKit` — validates MIME shape,
    rejects bare wildcards. Forward-compat migration shape.
  - `updateTriggerRule(rule, patch)` — enforces G2: meaningful field
    changes re-arm `confirmed: false`. The receiver has to re-approve.
  - `strippedForImport(kit)` — every imported rule lands unconfirmed.
  - `runPreflight(file)` — suspicious-content pre-flight; uses
    text-suspicious / pdf-suspicious depending on MIME. Returns a
    verdict the UI surfaces before showing Run.
  - `readFileHeader(file)` — first 256 bytes + recognised magic
    (PDF / PNG / JPEG / GIF / ZIP-shaped / GZIP / WebP). Helps users
    spot MIME-spoofed files.
  - `validateChain(chain, registry)` — spoof gate. Reports any chain
    step that references a tool ID not in the built-in registry.
  - `DEFAULT_RATE_LIMIT`, `MAX_RATE_LIMIT`, `clampRateLimit`,
    `pruneFires` — flood-prevention helpers.

  **Security model**

  Eight enforced guarantees in code:
  G1 preview before every run, G2 per-rule "don't ask again",
  G3 file_handlers route through the preview, G4 suspicious-file
  pre-flight, G5 no network egress, G6 output-collision reporting,
  G7 per-rule rate limit, G8 spoof gate (only built-in tools run).
  Full spec: docs/triggers-security.md.

  **`@wyreup/cli`**: `--from-kit` flag help updated for the
  "My Kit" → "Toolbelt" rename.

  **`@wyreup/mcp`**: no API surface change; tracks the core minor.

## 0.4.0

### Minor Changes

- 72787e1: Architectural cleanup + test backfill.

  **Breaking-but-internal (`@wyreup/core`)**:
  - Removed the vestigial `Component` field from `ToolModule`. The UI lives in
    the web package's runner variants; the field was unused in every tool. The
    re-exported `ComponentType` / `ToolComponentProps` types are removed too.
  - Removed the `presence: 'editor' | 'standalone' | 'both'` field. It was a
    leftover from the original spec and had no consumer.
  - Added `llmDescription?: string` to `ToolModule`. When set, MCP / agent
    surfaces use this in place of the default `${name}: ${description}`.
    Migrated the 7 genuinely-useful overrides; deleted the 57 that were no
    better than the canonical description.

  **`@wyreup/mcp`**:
  - Deleted the 64-entry `TOOL_DESCRIPTIONS` map. Tool descriptions now come
    from the canonical `description` (or `llmDescription` when overridden).

  **`@wyreup/cli`**:
  - `wyreup install-skill --source <path>` flag for local skill dev — reads
    skill.md from a local file or directory instead of fetching from GitHub.

  **Tests**: added a meta-test that iterates the entire default registry and
  verifies structural invariants + smoke-runs every cheap-to-test tool against
  synthetic input. Test count grew from 1,623 to 3,409 — closing the gap on
  the 65 tools that had no per-tool test directory.

  **Docs**: `docs/ARCHITECTURE.md` refreshed to reflect the 189-tool reality,
  OIDC publishing, and the variantMap pattern.

## 0.3.0

### Minor Changes

- 372a312: Add ~70 new tools across five sprints + emergent compositions.

  **Secrets / auth suite:** hmac, base32, base58, totp-code, hotp-code, jwt-sign, signed-url, backup-codes, otpauth-uri, webhook-verify, webhook-replay, signed-cookie-decode, api-key-format, license-key, pgp-armor.

  **Data wrangling:** csv-deduplicate, csv-merge, csv-diff, csv-info, csv-to-json-schema, csv-template (NEW mail-merge — render N documents from a CSV + mustache template), json-flatten, json-unflatten, json-diff, json-path, json-merge (NEW deep-merge with conflict report), json-schema-infer, json-schema-validate, frontmatter-to-csv, yaml-validate, xml-to-json, json-to-xml.

  **Security inspect:** text-confusable, text-redact, text-suspicious (NEW prompt-injection verdict), pdf-suspicious (NEW PDF prompt-injection scanner).

  **Spec validators:** openapi-validate, package-json-validate.

  **Text / HTML:** unicode-info, markdown-toc, markdown-frontmatter, color-contrast, password-strength, text-frequency, text-stats-by-paragraph, morse-code, roman-numeral, mime-detect, url-parse, url-build, url-shorten-local, html-clean, html-extract-links, favicon-from-url, css-minify, html-minify, file-fingerprint, text-template, color-blind-simulator.

  All tools ship as `presence: 'both'` — available in web, CLI (`wyreup run <tool>`), and MCP (`@wyreup/mcp`).

## 0.2.0

### Minor Changes

- ebe8507: Initial public release — Wyreup 0.1.0.
  - 72 tools across image, PDF, audio, text/dev, create, and finance categories
  - CLI for shell invocation
  - MCP server for agent integration
  - Agent skill for Claude and skill-compatible runtimes
  - CLI-only agent skill (smaller token footprint, no MCP)
  - MCP-only agent skill (smaller token footprint, no CLI)
