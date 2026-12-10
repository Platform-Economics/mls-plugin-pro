import vinext from "vinext";
import { defineConfig } from "vite";

/**
 * The platform home site. Same renderer and Cloudflare build as the association
 * sites (vinext on Vite, bundled into a Worker), but static: no D1, no R2, no
 * runtime secrets, so there is nothing to bind or assert before a deploy.
 */
export default defineConfig(async () => {
  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    plugins: [
      vinext(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        inspectorPort: false,
        config: {
          main: "./worker/index.ts",
          compatibility_flags: ["nodejs_compat"],
        },
      }),
    ],
  };
});
