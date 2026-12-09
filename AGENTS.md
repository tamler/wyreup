# wyreup.com — project guide

Read with global rules. Direct user instructions govern authorized scope; nearest project conventions apply within it. Honesty, process ownership, security and verification remain mandatory.

## Release authority and verification

Source push, deployment and npm publication are distinct actions. Follow the current direct task and standing authority. A source-only request does not authorize extra merge/deploy/publish effects; cleanup/review authorizes none. Before a future push or dispatch, trace the actual branch/event automation. Do not push a source-only change onto a path that cascades into unapproved deployment/publication; use a non-releasing path within the task's authority. Do not disable workflows or change settings merely to evade that boundary.

Current static trigger trace (recheck before acting):
- `.github/workflows/ci.yml:3-8` runs on manual dispatch, push to `main`, or PR targeting `main`.
- `deploy.yml:3-7,16-19` and `release.yml:3-7,15-18` listen to completed CI on `main`; jobs require successful CI, original event `push` or `workflow_dispatch`, and the same head repository. A PR CI result alone does not satisfy this guard.
- Deploy checks the tested SHA is current `main` (`deploy.yml:29-42,51-58`), then applies remote D1 migrations and deploys the model Worker and Pages (`68-86`). Release checks tested/context/checkout/current-main equality (`release.yml:35-49`), verifies downloaded artifacts (`62-68`), then Changesets can create a version PR or run `pnpm release:publish` (`80-91`). When a PR number exists and `hasChangesets == 'true'`, `106-112` attempts auto squash merge and falls back to immediate squash merge. Therefore a successful main push/manual CI can produce deployment, merge and publication effects even if the operator only names a source push.

When a full release is already authorized, complete its stages without inventing a new per-step approval checkpoint. The full-release result requires FOUR verified outcomes:

1. Code lands on `origin/main` (`git push`)
2. **Cloudflare Pages deploy succeeded** on the latest commit (auto-runs on `main` push)
3. **For any file under `packages/web/`**: the live URL at wyreup.com actually serves the new content (a green Deploy workflow is necessary but not sufficient — the edge cache may be stale, or the deploy may have been a no-op because the source file isn't in the build output)
4. **npm packages match `main`'s source** (`@wyreup/mcp`, `@wyreup/cli`, `@wyreup/core` published with the current code)

Step 2 is the one that bit us on 2026-05-25 — the build-tooling dep bump moved TypeScript to 6.0.3, breaking tsup's DTS step in `@wyreup/core`, and every subsequent Cloudflare Pages deploy failed silently. Three legal-update commits in a row landed on `main` but never reached `wyreup.com`. Always check the Deploy workflow's conclusion, not just `git push` output.

Step 3 is its own trap. The Deploy workflow can succeed but produce a build artifact that doesn't include your change — wrong path, wrong glob, cached layer. The only proof is fetching the live URL.

Step 4 is the npm gap: the Changesets workflow gates npm publish behind a "version packages" PR. If that PR is unmerged, **main is ahead of npm** and users on `npm install @wyreup/<pkg>` still get old code.

### Verify the authorized delivery outcome

For an authorized full release, run these checks before claiming shipped. For narrower work, verify the authorized source outcome and name the unrequested release stages; do not perform them just to satisfy this runbook:

```bash
# 1. Source on main vs origin
git status -sb

# 2. Cloudflare Pages deploy on the latest commit succeeded
SHA=$(git rev-parse --short origin/main)
gh run list --branch main --commit "$SHA" --workflow 'Deploy to Cloudflare Pages' \
  --json status,conclusion --jq '.[0]'
# Expect: {"status":"completed","conclusion":"success"}.
# If "failure" / "in_progress" / empty — main is ahead of the live site.

# 3. For changes touching packages/web/, verify the live URL actually
#    serves the new content. Pick a signature string from the diff and
#    grep it from the deployed page:
git diff origin/main~ origin/main -- packages/web/ | grep '^+'  # find a new line
curl -s https://wyreup.com/<path> | grep '<signature string>'
# A 200 response alone is not proof — only matching content is.

# 4. Are there orphaned changesets? (i.e. work landed on main with a
#    .changeset/*.md file but the changesets release PR hasn't merged)
ls .changeset/ | grep -v '^README\|^config\.' | head

# 5. Is the changesets release PR open?
gh pr list --head changeset-release/main --json number,title,state

# 6. Does npm match source? — for each public package:
diff <(node -e "console.log(require('./packages/mcp/package.json').version)") \
     <(npm view @wyreup/mcp version)
# repeat for @wyreup/cli, @wyreup/core
```

For a full release, unpushed commits, unsuccessful deployment, missing applicable live content, pending changesets/release PR or npm version mismatch mean the release is incomplete. Surface the gap; do not claim success. For narrower authorized work, report its verified outcome and the separate unrequested/incomplete release stages accurately.

### When a dep bump breaks the deploy

If CI / Deploy / Release start failing across commits unrelated to whatever was just pushed, the cause is almost always an earlier dependency upgrade landing on `main` without verification. Common pattern: Dependabot auto-merge + an integration that silently regressed. Triage in this order:

1. `gh run list --branch main --limit 10` — find the first failing commit on main.
2. Read the failed job logs (`gh run view <id> --log-failed`) for the exact error.
3. Check whether the previous Green commit and the first Red commit differ in a `package.json` / `pnpm-lock.yaml`. If yes, the dep bump is the suspect.
4. Either revert the offending PR, pin the regressing dependency back, or fix the integration. Don't ship more commits on top of a broken `main` without fixing the underlying breakage first — those commits won't deploy either.

### Auto-merge backstop

`.github/workflows/release.yml` enables auto-merge on the Changesets release PR via `gh pr merge --auto --squash`. When code lands on `main` with a changeset, the version PR auto-creates, CI runs, and the PR merges itself, triggering publish. This is existing workflow behavior, not permission to enable auto-merge, merge or publish during an unrelated task. The checks above catch disabled/paused auto-merge during an authorized full release.

### When committing code that should ship

If a commit makes a change that users should be able to consume from npm (new API, bug fix, hardening), it needs a `.changeset/<name>.md` file describing the bump kind (`major` / `minor` / `patch`). No changeset = no version bump = no publish, even after merge.

```bash
# Create one interactively
pnpm changeset

# Or write it directly: .changeset/your-change.md
# ---
# '@wyreup/core': minor
# '@wyreup/cli': minor
# '@wyreup/mcp': minor
# ---
# Description that becomes the CHANGELOG entry.
```

Do NOT manually edit `package.json` `version` fields. Changesets owns those. Manual bumps desync Changesets' state machine and the bot will end up proposing the wrong next version.

## Other project-specific rules

(Add other wyreup-specific conventions here as they come up. The global `~/.codex/AGENTS.md` covers the rest.)
