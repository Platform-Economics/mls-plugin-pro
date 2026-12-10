/**
 * Deployment identity for the platform home site.
 *
 * Shared by the Vite build (none today — the site has no bindings) and
 * scripts/deploy.mjs, which writes the Worker name and the hostnames into the
 * generated dist/server/wrangler.json before deploying.
 *
 * Cloudflare account: fe3f4dc811744c3285d4bcf2f7e5b753
 * Zone:              mlsplugin.pro (7333602087faa489eadb97d7693e9b17)
 *
 * Nothing secret belongs in this file. This site holds no runtime secrets.
 */

export const DEPLOY = {
  /** Worker name on Cloudflare. Distinct from the association Worker (lvr-website). */
  workerName: "mlsplugin-home",

  /**
   * Both the apex and www are attached as Workers custom domains, so Cloudflare
   * owns the DNS record and certificate for each.
   */
  hostnames: ["mlsplugin.pro", "www.mlsplugin.pro"],
};
