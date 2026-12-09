# Email-bound key rollout

Migration 0006 disables all legacy API keys and sessions. Account data and credits remain intact. The requesting browser never receives the signup or recovery key; only the mailbox receives it.

Before pushing a release containing this migration, verify real delivery through the production ZeptoMail configuration to an operator-approved inbox. A configured secret or provider HTTP success alone is insufficient evidence of inbox delivery. The operator must be able to recover an account listed in `ADMIN_EMAILS`.

After deployment, request a new emailed admin key, sign in, and create a dedicated device key for the signup monitor. Replace the GitHub Actions `WYREUP_ADMIN_KEY` secret with that trusted key through secure input, then verify `/api/admin/alerts` returns HTTP 200. Do not print raw keys in logs, commit them, or reuse the disabled legacy monitor key. Existing CLI/MCP installations must similarly request an emailed key and update their local credentials.

Confirm legacy credentials are rejected, an emailed key authenticates, balances are unchanged, and the live account page offers email recovery. The deployment and npm release gates in the project guide still apply.
