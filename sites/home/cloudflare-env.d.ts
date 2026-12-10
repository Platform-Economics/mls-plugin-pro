declare namespace Cloudflare {
  interface Env {
    /** The home site is static; it declares no bindings and holds no secrets. */
    readonly SITE_NAME?: string;
  }
}
