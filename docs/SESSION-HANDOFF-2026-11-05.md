# Wyreup session handoff — 5 November 2026

## Start here

The approved release of **139 additions is complete**. Wyreup now has **415 tools**. Source, deployment, live content and all five public npm packages were verified together at **2026-11-05 03:41 UTC**. This document records that completed baseline; refresh live state before making a new release claim.

**Released main:** `f40969ec47285f8b575ddf89a2268aa509c47568`.

Do not restart the closed release qualification or hold these shipped additions for DWG. **DWG-to-PDF remains unfinished and separately deferred with Jacob's approval.** The 139 count comprises 137 new-task IDs from the competitor review plus two additional IDs from extension work; overlapping extension rows are not additional tools.

There was no owned process, unfinished release job, cleanup approval or authentication handoff pending when the session closed.

## First task next session: reconcile the original checkout

The original working folder was preserved rather than overwritten during integration:

- Folder: `/Users/jacob/Projects/working/wyreup.com`.
- Observed local HEAD: `3c439567`, branch `main`.
- Last observed relationship: two commits ahead of, and 33 behind, local `origin/main`.
- **236 Git porcelain status entries before adding this handoff.** These include untracked directories, so this is not an exact file count. Adding this document creates another local entry.
- The original checkout's manifests, changesets and workflow files can differ from the released versions. They are not the authoritative release state.

Begin with read-only inspection:

```bash
git status -sb
git log --oneline --left-right main...origin/main
git diff --stat
git ls-files --others --exclude-standard
```

Refresh remote refs when needed, then compare local-only commits and dirty files against the released commit. Classify changes as already shipped, genuinely unreleased, or concurrent/unrelated. Preserve all existing work. Do not blindly pull, reset, rebase, stash, delete untracked files, or replay the local changesets: some work is already present on released main under different integration commits.

Use an isolated checkout of the released baseline for new implementation until reconciliation is understood. If remote main has advanced, distinguish that new source from this verified release before carrying over its claims. The previous verification checkout was clean at the released SHA. This handoff is a local document addition, not a new commit, deployment or npm release.

## Completed release evidence

| Outcome | Verified result |
| --- | --- |
| Source | Final released SHA was on `origin/main`; Changesets PR [95](https://github.com/tamler/wyreup/pull/95) merged; no pending release PR or changeset remained in the final checkout. |
| CI | [41951298984](https://github.com/tamler/wyreup/actions/runs/41951298984): all 23 logical job gates passed. One Linux native-download failure passed on a targeted unchanged retry. |
| Production deploy | [41957614436](https://github.com/tamler/wyreup/actions/runs/41957614436): success on the final SHA, including D1 migrations, model Worker and Pages. |
| npm release | [41957614694](https://github.com/tamler/wyreup/actions/runs/41957614694): success after an idempotent retry of an immediate registry-visibility failure. |
| Live pages | All 139 new canonical tool pages returned 200 with real headings and matching canonical URLs. Stripe Fee Calculator and Bulk Meta Description Generator changed from recorded pre-release 404s to the new content. |
| Search discovery | [robots.txt](https://wyreup.com/robots.txt) advertises [sitemap.xml](https://wyreup.com/sitemap.xml). It contained 460 URLs, including all 415 tool URLs and all 139 additions. Google indexing and ranking gains were not established by this check. |
| Live browser case | [Stripe Fee Calculator](https://wyreup.com/tools/stripe-fee-calculator/): hypothetical USD 100 gross, 2.9% and 0.30 fixed fee produced 3.20 fees and 96.80 net. Native browser result and screenshot inspected. |

Published versions were checked through the registry and npm CLI. Each exact package's SHA512 integrity matched its final-main CI tarball:

| Package | Published version |
| --- | --- |
| `@wyreup/core` | `2.1.1` |
| `@wyreup/cli` | `1.1.1` |
| `@wyreup/mcp` | `2.0.1` |
| `@wyreup/exceljs` | `0.2.1` |
| `@wyreup/mammoth` | `0.2.0` |

Mammoth retained its version because its bytes matched the existing publication. Changesets owns version fields; do not manually bump them.

The page checks establish public availability, not exhaustive manual functional acceptance of all 139 tools. The historical pending catalog audit is not a new universal release gate; no all-193-row human-acceptance claim was made.

## Production authentication and monitoring

The production rollout was explicitly approved, including invalidating legacy keys and sessions while preserving accounts and credits.

- Migrations `0001` through `0008` are applied. Final aggregate checks preserved one existing account, zero credit events and the zero balance.
- The original key remains stored with `email_bound = 0`; the emailed recovery key and dedicated monitoring key have `email_bound = 1`.
- The new production recovery message was retrieved from the operator's inbox. Sender, recipient and UTC time matched the single request; DKIM, SPF and DMARC passed. No key or email body was printed.
- Emailed-key login and admin access returned 200. The host-only, Secure, HttpOnly, SameSite=Lax session had a 24-hour lifetime; cookie authentication passed and a tampered cookie returned 401.
- Production `SESSION_SECRET` was preserved and was not read. Independent HMAC calculation was performed in the same-source isolated rehearsal, not against the production secret.
- The dedicated monitoring key was verified, saved to the existing GitHub `WYREUP_ADMIN_KEY` secret, and checked afterward against `/api/admin/alerts`: HTTP 200, `ok: true`, zero alerts.
- The scheduled monitoring workflow was **not manually dispatched**. Do not report a scheduled run as observed. The original raw production legacy key was unavailable, so no direct production legacy-Bearer test is claimed.

The user has the new emailed key for PRO access. Do not resend recovery mail, rotate the signing secret, replace monitoring credentials, or replay the migration merely to re-prove this completed work. Investigate a new reproduced problem if one appears.

## Cleanup completed

Removed only the temporary authentication rehearsal resources:

- Pages project `wyreup-auth-rehearsal-172` and D1 `37cbed5d-f089-4c0d-a1c0-fc329681e060`: deletion succeeded and subsequent API reads returned 404. Production Pages and D1 remained present.
- Access applications `wyreup-auth-rehearsal-172-previews` and `wyreup-auth-rehearsal-172-root`.
- Their reusable policy `wyreup-auth-rehearsal-172-service`, after confirming zero attached applications.
- Expired service token `wyreup-auth-rehearsal-172`, confirmed absent after reloading the token list. Cloudflare required removing policy references before token deletion.

The old preview URLs, D1 target and Access credential are intentionally retired. Their failure is not a production regression. Never fall back to production when an old rehearsal target is missing. Local evidence and worktrees were retained; production mail configuration and the private ChatGPT pilot were not removed as part of this cleanup.

## Recommended next work

1. **Reconcile the local checkout safely**, as above, before further code work.
2. **Use the released product.** Try representative text, file and calculator workflows, plus the private ChatGPT pilot, with real user tasks. Record concrete failures and usability problems. These are focused user checks, not another exhaustive promotion framework.
3. **Measure search discovery and demand.** Read the released `docs/SEO-STRATEGY.md`, inspect priority URLs in Search Console, and compare indexing, impressions and queries against its dated baseline. Sitemap presence does not prove indexing or rankings. The strategy prioritizes improving useful pages and avoiding near-duplicate keyword routes.
4. **Treat DWG as a separate bounded feature.** Choose a viable engine and a concrete implementation route before starting more resource trials. Do not delay or reopen the completed 139-tool release for it.

Phonon-2 is already recorded as an optional English ASR candidate in the released `docs/ROADMAP.md`. It is not a shipped Wyreup integration or a qualified browser model. Its ONNX conversion is not a 164 MB drop-in; use the recorded size and runtime limits when revisiting it.

## DWG stop condition

No DWG engine or dependency was added to the product. The current QuickJS candidate stopped before runtime, and all twelve proposed resource executions remained unused.

The inspected compiled allocator body increased its allocation counter by a constant eight bytes rather than requested payload size. This prevented qualification of the proposed 64 MiB cumulative guest-memory accounting. Narrow static stack/arithmetic facts were accepted; full runtime containment, parser behavior, rendering and drawing fidelity were not established.

Do not resume the rejected trial by increasing memory, changing retained-buffer ranges, treating a fixed linear-memory hypothesis as qualified, or claiming the candidate passed. A replacement engine or custom build needs its own concrete reviewed plan and executed checks under the current project rules.

## Release lessons and maintenance notes

- Plan Changesets versioning before final promotion. In this release the automatic version PR advanced main after the first CI run, and the stale-source guard correctly stopped the superseded deployment. That added an avoidable full CI cycle. Do not weaken the guard or manually edit versions to avoid it.
- A native ONNX dependency download failed with IPv4 timeout and IPv6 unreachable. Only the failed Linux job was retried unchanged after the other jobs finished; all other results were preserved. GitHub refused a job rerun while its original workflow was still active.
- The publisher reported success before its immediate registry check returned 404. Inspect actual versions and integrity before deciding what to retry. The existing `tools/check-release-artifacts.mjs` supports source/artifact verification, `--prepare-publish` and `--registry`; no replacement verification framework is needed. Verify final-main artifacts, not an older local build.
- Dependency audit policy passed; do not call the full raw workspace audit zero when its rejected-advisory exception is present. Twenty-five then-open Dependabot alerts were compared with fixed locked versions and appeared stale; none was dismissed. A separate updater failed when attempted Astro/PDF.js upgrades left their version-specific patches unused. Future upgrades need deliberate patch review/rebase, not removal of the patches just to make the updater green.

Read current `AGENTS.md` and trace actual branch/event automation before any future push or dispatch. Completed release authority is not blanket permission for unrelated releases, DNS, purchases, provider changes or new credentials. Preserve the recorded project-scoped review permissions and exclusions; do not resend credentials, customer data, signed links or unrelated files to reviewers.

## Evidence and working locations

These local paths were present at handoff time but are under temporary storage and may disappear. Essential release facts and durable GitHub links are embedded above so resumption does not depend on them.

- Final verification checkout: `/private/tmp/wyreup-release-published-20261105`, detached at released main. The temporary dependency symlink was removed; the checkout was clean.
- Earlier accepted candidate checkout: `/private/tmp/wyreup-release-final-20261104`, candidate `7055775611eef0bdec2751320a0f120dd6e02a40`.
- Evidence root: `/private/tmp/wyreup-release-final-20261104-evidence`.
- Closure record: `production-rollout-705/release-complete.json` under that evidence root.
- Evidence-root records: `task.md` and `implemented-additions.md`.
- Records inside its `production-rollout-705/` subdirectory: `all-139-live-pages.json`, `live-sitemap-check.json`, `final-npm-cli-parity-v3.json`, `production-auth.result.json`, `after-secret-monitor.result.json`, `final-preservation.summary.json`, `rehearsal-cleanup.result.json`, and `access-cleanup-ui.result.json`.
- DWG explanation: `dwg-reader-inspection/modern-vm-hypothesis-stop.md` under the evidence root.

**Do not copy or commit the entire evidence directory.** It also contains private credentials, cookies and raw email alongside ordinary evidence. Keep those out of handoffs, source control, review packets and chat. Read only the specific records needed for the next task.
