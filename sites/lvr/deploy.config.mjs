/**
 * Deployment identity for the LVR association deployment.
 *
 * This is the single source of truth shared by the Vite build (bindings) and
 * scripts/deploy.mjs (Worker name, custom domain). The starter shipped with
 * placeholder values ("site-creator-d1", an all-zero database id, a
 * "site-creator-r2" bucket); deploying those would bind the Worker to a
 * database that does not exist, so the real account resources are named here.
 *
 * Cloudflare account: fe3f4dc811744c3285d4bcf2f7e5b753
 * Zone:              mlsplugin.pro (7333602087faa489eadb97d7693e9b17)
 *
 * Nothing secret belongs in this file. Runtime secrets (LVR_VAULT_KEY,
 * TRESTLE_*) are set on the Worker with `wrangler secret put`, never committed.
 */

export const DEPLOY = {
  /** Worker name on Cloudflare. Owned by this site, not the shared starter. */
  workerName: "lvr-website",

  /** Public hostname. Attached as a Workers custom domain so Cloudflare owns DNS + TLS. */
  hostname: "lvr.mlsplugin.pro",

  /** D1 database bound as DB. Created 2026-12-04; the drizzle schema is applied. */
  d1: {
    binding: "DB",
    databaseName: "lvr-site",
    databaseId: "74163b3c-694d-4844-a536-0ca191a906be",
  },

  /** Private R2 bucket bound as BUCKET. */
  r2: {
    binding: "BUCKET",
    bucketName: "lvr-site-storage",
  },
};
