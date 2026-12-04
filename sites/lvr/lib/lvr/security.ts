/** Worker-safe cryptography and endpoint validation. No secrets are logged. */
export class ProviderError extends Error {
  constructor(public code: string, message: string, public status?: number, public rpcCode?: number) {
    super(message);
    this.name = "ProviderError";
  }
}

/**
 * Validate syntax, then require the caller to enforce an administrator-approved
 * exact hostname allowlist. This function is not a DNS or network egress ACL.
 */
export function validateEndpoint(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new ProviderError("INVALID_ENDPOINT", "Enter a valid HTTPS MCP endpoint."); }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const privateSuffixes = [".localhost", ".local", ".internal", ".home", ".lan", ".test", ".invalid", ".nip.io", ".sslip.io", ".localtest.me"];
  const invalid = url.protocol !== "https:" || !!url.username || !!url.password || !!url.hash || !!url.search ||
    (!!url.port && url.port !== "443") || host.length > 253 || !host.includes(".") ||
    /^\d+(?:\.\d+)*$/.test(host) || host.includes(":") || host.startsWith("[") ||
    host === "metadata.google.internal" || privateSuffixes.some(suffix => host.endsWith(suffix)) ||
    host.split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  if (invalid) throw new ProviderError("INVALID_ENDPOINT", "Use a public HTTPS hostname on port 443, without query parameters, fragments, or embedded credentials.");
  url.hostname = host;
  return url.toString();
}

function encode(bytes: Uint8Array): string {
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function decode(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  return Uint8Array.from(raw, char => char.charCodeAt(0));
}
async function vaultKey(value: string): Promise<CryptoKey> {
  try {
    const bytes = decode(value);
    if (bytes.length !== 32) throw new Error("key length");
    return await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  } catch { throw new ProviderError("VAULT_NOT_CONFIGURED", "Secure credential storage is not configured. Contact the workspace administrator."); }
}
const AAD = new TextEncoder().encode("lvr-secret:v1");

export async function sealSecret(plain: string, keyBase64: string): Promise<string> {
  if (plain.length > 65536) throw new ProviderError("INVALID_SECRET", "The credential is too long.");
  const key = await vaultKey(keyBase64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, new TextEncoder().encode(plain));
  return `v1.${encode(iv)}.${encode(new Uint8Array(encrypted))}`;
}

export async function openSecret(cipher: string, keyBase64: string): Promise<string> {
  const key = await vaultKey(keyBase64);
  try {
    const [version, ivText, cipherText, extra] = cipher.split(".");
    if (version !== "v1" || !ivText || !cipherText || extra || cipher.length > 90000) throw new Error("envelope");
    const iv = decode(ivText);
    if (iv.length !== 12) throw new Error("iv length");
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, decode(cipherText));
    return new TextDecoder().decode(decrypted);
  } catch { throw new ProviderError("CREDENTIAL_UNAVAILABLE", "The saved credential could not be opened. Re-enter it in Integrations."); }
}

export async function sha256(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function randomToken(bytes = 32): string {
  if (!Number.isInteger(bytes) || bytes < 16 || bytes > 64) throw new ProviderError("INVALID_TOKEN_SIZE", "Token size is invalid.");
  return encode(crypto.getRandomValues(new Uint8Array(bytes)));
}
