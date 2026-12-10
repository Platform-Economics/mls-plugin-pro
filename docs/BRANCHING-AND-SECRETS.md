# Branching and secrets

This repository is **public**. Two rules follow from that, and both are
enforced rather than remembered.

## 1. `main` is the base, and it is protected

`main` is the only long-lived branch and the deployment base for
`lvr.mlsplugin.pro`. The nine `docs/*`, `feat/*` and `fix/*` branches that
existed on 2026-12-10 were reviewed and removed: every file's exact content
already existed in `main`'s history, so there was nothing left to merge.

Required server-side settings for `main`:

- Require a pull request before merging, with **1 approving review**.
- Dismiss stale approvals when new commits are pushed.
- Require approval of the most recent push (`require_last_push_approval`).
- Block force pushes and branch deletion.
- Require conversation resolution.

The `gh` token currently in use does **not** have Administration permission, so
these could not be set from the CLI (HTTP 403). A repo admin must run one of the
following.

GitHub UI: **Settings → Branches → Add branch protection rule** for `main`, then
tick the five items above.

CLI, with an admin-scoped token:

```sh
gh api -X PUT repos/Platform-Economics/mls-plugin-pro/branches/main/protection \
  --input - <<'JSON'
{
  "required_status_checks": null,
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": false,
    "required_approving_review_count": 1,
    "require_last_push_approval": true
  },
  "restrictions": null,
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true
}
JSON
```

`enforce_admins` is deliberately `false`: with a single maintainer, full
enforcement would make an emergency fix impossible. Set it to `true` once there
are at least two people who can review.

Also enable, in **Settings → Code security** (admin only; currently both are
**disabled**):

- Secret scanning
- Push protection

## 2. No credential may be committed

Enable the hooks once per clone:

```sh
git config core.hooksPath .githooks
```

| Hook | Control |
|---|---|
| `pre-commit` | Runs `tools/check-secrets.mjs` over the files in the commit. |
| `pre-push` | Refuses a direct push to `main` unless `ALLOW_MAIN_PUSH=1`. |

`tools/check-secrets.mjs` fails closed on provider token shapes (Cloudflare,
GitHub, Stripe, Supabase, AWS, Google, Slack, OpenAI), private-key blocks,
forbidden filenames (`.env*`, `.dev.vars*`, `*.pem`, `*.key`, `id_rsa`,
`.credentials.yaml`) and secret-named assignments in non-test code. It prints
only a masked fragment, never the value. A deliberate fixture must carry one of
the allow markers listed at the top of the file.

Check the whole repository at any time:

```sh
node tools/check-secrets.mjs --all
```

## Where the real runtime secrets live

Worker secrets belong to the Cloudflare deployment, not to this repository:

```sh
npx wrangler secret put LVR_VAULT_KEY --name lvr-website
```

`LVR_VAULT_KEY` has no default. `sites/lvr/lib/lvr/store.ts` throws a 503
`vault_unavailable` error when it is unset, rather than falling back to a
committed value. Never add a fallback key.

If a credential is ever committed, rotate it first and remove it second — the
value is already in every clone and fork, so deleting the line is not the fix.
