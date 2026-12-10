# Deploying the platform home site

This directory is the **platform home site** — the marketplace entry page served
at <https://mlsplugin.pro> and <https://www.mlsplugin.pro>. It belongs to the
`mls-plugin-pro` repository and holds no bindings and no runtime secrets.

Stack: Next.js 16 rendered by vinext on Vite, built into a Cloudflare Worker by
`@cloudflare/vite-plugin`. Same renderer and pipeline as the association sites,
but static — every section is server-rendered content.

## What it deploys to

| Item | Value |
|---|---|
| Worker | `mlsplugin-home` |
| Hostnames | `mlsplugin.pro`, `www.mlsplugin.pro` (Workers custom domains) |
| Cloudflare account | `fe3f4dc811744c3285d4bcf2f7e5b753` |
| Bindings | none |

Recorded in `deploy.config.mjs`. `scripts/deploy.mjs` writes the Worker name and
both hostnames into the generated `dist/server/wrangler.json`, then deploys it.

## Deploy

```sh
npm install                 # first time, or after a package.json change
export CLOUDFLARE_API_TOKEN=...   # Workers scripts + routes write
export CLOUDFLARE_ACCOUNT_ID=fe3f4dc811744c3285d4bcf2f7e5b753
npm run deploy              # build, then deploy
```

Other forms:

```sh
npm run build               # build only
npm run deploy:dry          # build and show what would be deployed
node scripts/deploy.mjs --no-build   # redeploy the existing dist/
```

`dist/` is gitignored. Do not hand-edit the generated wrangler config; the
script writes it on every deploy.

## Editing the page

- `app/page.tsx` — content, as data arrays plus markup. Claims here must stay
  true of the running system; the "Current status" section exists precisely to
  keep that honest.
- `app/page.module.css` — all presentation. No utility framework.
- `app/layout.tsx` — metadata and the document shell.
- `app/globals.css` — reset and design tokens.

The page links to the LVR deployment at `https://lvr.mlsplugin.pro`. When a
second association deploys, add it to the `associations` section and the
"associations live today" fact rather than growing a new page.

## Guards

The parent repository's guard covers this directory:

```sh
git config core.hooksPath .githooks
node tools/check-secrets.mjs --all
```
