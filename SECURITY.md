# Security Policy

## Reporting a vulnerability

Please report security issues to **security@wyreup.com**. Include:

- A description of the issue
- Steps to reproduce (if applicable)
- Potential impact

We will acknowledge within 72 hours. Please do not open public issues for security concerns.

## Threat model

Wyreup is a privacy-first file-processing toolkit with four execution surfaces:

| Surface | Threat | Defense focus |
| --- | --- | --- |
| **Web** (`wyreup.com`) | Untrusted user-uploaded files; HTML/SVG output; cross-origin attack vectors | Client-side parsing in user's tab (no shared server state); DOMPurify on user-visible HTML; per-tool input size caps; CSP/SRI on first-party origin |
| **MCP** (`@wyreup/mcp`) | LLM agent autonomously constructs tool calls — paths, params, redirects | Path allowlist + worker re-validation; child_process fork isolation; fetch egress lock; capability annotations for client approval; per-tool timeout; atomic+symlink-safe output writes; bearer-token sanitization |
| **CLI** (`@wyreup/cli`) | User invokes commands intentionally; risk is mostly footguns | Same atomic+symlink-safe writes; fetch egress lock (multi-origin: wyreup.com + models.wyreup.com); per-command `--timeout` flag; refuse-by-default `--overwrite` |
| **Cloudflare worker** (`@wyreup/worker-models`, `models.wyreup.com`) | Supply-chain proxy for AI model assets; bandwidth/storage abuse | Hard allowlist of HuggingFace slugs + version-pinned prefixes; path-traversal rejection; method allowlist (GET/HEAD/OPTIONS); 1.5 GB streaming size cap; 30 s upstream timeout; immutable cache headers |

## Hardened components

The MCP and CLI packages shipped a comprehensive hardening pass in v0.5.0. The design and implementation are documented at:

- `docs/superpowers/specs/2026-05-24-wyreup-mcp-hardening-design.md` — full threat model, 9-layer design, limitations
- `docs/superpowers/plans/2026-05-24-wyreup-mcp-hardening.md` — 22-task implementation plan

Key environment variables (production deployments should review):

| Var | Used by | Purpose |
| --- | --- | --- |
| `WYREUP_API_KEY` | MCP, CLI | Bearer token. Read once at startup; never inherited by worker subprocesses (passed via IPC). |
| `WYREUP_ALLOW_PATHS` | MCP | Platform-delimited absolute path roots (`:` on POSIX, `;` on Windows). Default: CWD + `os.tmpdir()`. `*` disables (not recommended). |
| `WYREUP_MAX_INPUT_BYTES` | MCP | Aggregate input size cap. Default 500 MB. |
| `WYREUP_AUDIT_LOG` | MCP | Opt-in JSONL audit log path (file is created mode `0o600`). |
| `WYREUP_AUDIT_REQUIRED=1` | MCP | Strict mode — audit write failure fails the call. |
| `WYREUP_ALLOW_DISABLE_TIMEOUT=1` | MCP, CLI | Permit timeout disable (`timeout_ms: 0` / `--timeout 0`). |
| `WYREUP_DISABLE_WORKER_ISOLATION=1` | MCP | Debug only — runs tools in-process. |
| `WYREUP_DISABLE_EGRESS_LOCK=1` | MCP, CLI | Disables the `fetch` egress lock. |

Per-call options on every MCP tool and on `wyreup run` / `wyreup chain`:

- `timeout_ms` / `--timeout <ms>` — default 300_000, range `[1, 3_600_000]`, `0` requires the `WYREUP_ALLOW_DISABLE_TIMEOUT` env var
- `allow_overwrite` / `--overwrite` — default `false`; refuses to clobber existing outputs; rejects symlink targets in both modes

Atomic output publishing: writes go through `<target>.tmp.<pid>-<uuid>` opened with `O_EXCL`, then `rename` (overwrite mode) or `link` + `unlink` (exclusive create). Published files have mode `0o600`.

## Web HTML sink audit

The web app currently has 22 explicit HTML-rendering sites. All have been audited:

- **6 sites** in the job and tool pages use `set:html={JSON.stringify(...)}` for JSON-LD structured data. Input is build-time tool metadata, not user input. Safe.
- **6 sites** in `pages/share-receive.astro` use `innerHTML` with literal string templates (no interpolation of user input). Safe.
- **1 site** in `layouts/BaseLayout.astro` (search dropdown) interpolates tool fields through `escapeHtml()` and URL parameters through `URLSearchParams`. Safe.
- **3 runner components** (`TextResultRunner`, `TextInputRunner`, `TwoTextInputRunner`) render tool-produced HTML through `DOMPurify.sanitize()`. Safe.
- **6 Svelte sites** in `ScenarioGrid` and `ToolFilter` render SVG constants defined in the same component. No file, query-string, or network value can enter those strings. Safe.

No raw user input reaches HTML sinks without sanitization. New HTML rendering MUST follow one of these patterns:

- Compile-time `set:html` only for trusted server-derived JSON (e.g. JSON-LD)
- Runtime `innerHTML` only with `escapeHtml()`-wrapped interpolation or fully literal templates
- Tool-produced HTML only through `DOMPurify.sanitize()`

## Archive parsing (zip-bomb defense)

`@wyreup/core`'s archive tools (`zip-extract`, `zip-flatten`, `zip-remove`, `zip-info`) enforce:

- **Entry count cap** (50_000 entries) — rejects archives with absurd file counts
- **Uncompressed total cap** (4 GB) — rejects classic zip bombs
- **Filename sanitization** — strips leading slashes, drops `..` components, normalizes Windows separators, blocks null-byte tricks. Entries with no usable component are rejected.

`zip-create` is the producer side and is not subject to these defenses (the threat model is the opposite direction).

## Astro security posture

The web app uses Astro 7 and Svelte 5. Both `pnpm audit --prod` and the full `pnpm audit` must return no known vulnerabilities before release, without advisory exclusions.

The static deployment contract remains defense-in-depth:

- `packages/web` is configured with `output: 'static'`; Pages Functions live separately under `/functions` and serve `/api/*`.
- The web source contains no Astro `server:` islands. Interactive components use browser-side Svelte hydration.
- CI rejects server-island directives and any change away from static output unless that invariant is deliberately reviewed and updated.

The production dependency audit is blocking in CI. It must not be softened with `continue-on-error`; patch or replace vulnerable dependencies instead.

## What this does NOT defend against

Open work, in priority order:

1. **Raw socket egress** — the fetch egress lock does not intercept `node:http`, `node:https`, `node:net`, `node:dgram`, or native-extension sockets. A compromised dependency that uses raw sockets can still exfiltrate.
2. **Subprocesses spawned by tools** — not sandboxed.
3. **DNS-channel exfiltration** — allowed origin still resolves DNS; a compromised dependency could encode data in DNS queries.
4. **MCP clients that ignore capability annotations** — `openWorldHint` / `idempotentHint` are advisory.
5. **Image-dimension budgets** — PDF page-count and audio/video duration budgets ship in `@wyreup/core`. Image-dimension budgets are not declared per-tool yet; sharp/jsquash enforce internal limits, and `WYREUP_MAX_INPUT_BYTES` caps total bytes.
6. **First-fetch model availability** — the model proxy fails closed against an exact generated SHA-256 manifest, but a manifest-listed object that has not reached R2 yet still depends on the pinned upstream being available for its first verified fetch.

## Dependency hygiene

- Production and development audits are blocking at every severity. Audit exclusions and soft-failing security jobs are not permitted. An advisory with no safe remediation stops the release.
- Backend tests and typechecking run explicitly in CI; `functions/` is not a pnpm workspace.
- Public packages require Node.js 22.13.0 or newer because patched PDF.js requires that floor. CI tests that exact version and Node 24.
- Dependabot proposes weekly grouped updates; security/parser libs (DOMPurify, JSZip, pdfjs-dist, MCP/Anthropic SDKs) are flagged for prioritized review.
- Root overrides apply only to development/build parents: Miniflare pins an affected sharp release and tsup restricts esbuild to the affected 0.27 line. The web package explicitly supplies a patched Workbox build peer. These build settings are not presented as a fix for npm consumers.

## Maintained upstream packages

Upstream Transformers.js 4.2.0 requires the affected sharp 0.34 line, and its native ONNX dependency includes an unpatched archive extractor. Root overrides never reach downstream npm installations.

`@wyreup/transformers` and `@wyreup/onnxruntime-node` carry narrow maintained changes: a normal patched sharp dependency, a scoped native runtime import, and a bounded streaming installer that replaces the vulnerable ZIP library. Core exposes the scoped transformer as an optional peer; CLI and MCP include it as a normal dependency. Core users enabling AI should install `@wyreup/transformers` alongside core.

The runtime packages retain upstream licenses and modification notices. Their `UPSTREAM.json` files pin exact upstream releases and SHA-512 integrity. Build generation verifies those bytes, applies reviewed transformations, and records every generated file hash. Prepack only verifies; it does not fetch or regenerate files. Generated source and native binaries are excluded from Git.

`@wyreup/exceljs` replaces ExcelJS's UUID dependency with native `crypto.randomUUID()` and rebuilds its browser distribution from the pinned upstream source and audited browser dependencies. Core depends on this scoped package directly. The original browser bundle is excluded, so its embedded vulnerable dependency is also removed. The same provenance, inventory, and packed-consumer release checks apply to this package.

CPU inference works from included native binaries with install scripts disabled. pnpm consumers must explicitly allow the native package's install script if they need optional CUDA installation. An explicit CUDA request fails when its pinned archive cannot be downloaded or verified. GPU hardware execution is a separate acceptance check from archive installation and CPU inference.

Retire these maintained changes when official releases provide patched dependency ranges and equivalent secure installation, after the same native CPU, image, browser, and consumer checks pass. Dependency update review must inspect the upstream pins as well as npm version alerts.

## Release artifact verification

CI packs every public package, records the source commit and tarball hashes, and installs those exact artifacts through an isolated local registry. Consumers have no overrides. Checks cover npm and pnpm, missing dependency graphs, library type entrypoints, CLI startup, MCP initialization and tool discovery, PDF parsing, native CPU inference and image decoding, including installation without lifecycle scripts.

Release consumes artifacts from the successful CI run on the exact current main commit. Changesets owns package versions and publishes the verified tarballs in dependency order. A rerun skips a version only when npm's integrity matches the artifact; mismatched existing bytes stop publication. Repair a mismatch by deprecating the affected version and releasing a corrected version, never by overwriting or bypassing integrity checks.

Manual recovery starts the full gate with `gh workflow run CI --ref main`; it cannot publish directly. Production deployment and npm publication are complete only after the live site and every public package match the approved source.

## Production deployment checklist

For operators running `@wyreup/mcp` or `@wyreup/cli` in production:

- [ ] Set `WYREUP_ALLOW_PATHS` explicitly — don't rely on the CWD + tmpdir default
- [ ] Set `WYREUP_AUDIT_LOG` to a path on persistent storage if compliance requires call tracking
- [ ] Set `WYREUP_AUDIT_REQUIRED=1` if audit-write failure should fail the call (default is loose)
- [ ] Do NOT set `WYREUP_DISABLE_WORKER_ISOLATION` or `WYREUP_DISABLE_EGRESS_LOCK` in production
- [ ] Do NOT set `WYREUP_ALLOW_PATHS=*` in production
- [ ] Treat `WYREUP_API_KEY` as a secret (file mode `0o600` in `~/.wyreup/config.json` for CLI, env var for MCP)
- [ ] Audit log files have mode `0o600` on creation — preserve that mode in rotation

Filesystem-backed MCP tools fail closed on native Windows because Node does not
expose sufficient ACL and handle-relative path primitives for the documented
local-attacker guarantee. Run the MCP server under WSL on Windows. On POSIX,
processes running as the same uid are inside the local trust boundary.

Every input/output directory and ancestor must disallow group/world writes,
normally mode `0700` or `0755`. Sticky shared parents such as `/tmp` are allowed
only when the relevant child belongs to the server uid. Denials include the
offending path and octal mode. The path allowlist, including `*`, never disables
this requirement. Umask `002` project trees, permissive Docker bind mounts,
FAT/exFAT volumes, and default WSL `/mnt/c` mounts may not qualify; use a protected
POSIX working directory (the WSL Linux filesystem on Windows).
