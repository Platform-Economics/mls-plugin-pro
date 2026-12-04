import { ProviderError, randomToken, validateEndpoint } from './security';

// This connection is deliberately separate from the Site's ChatGPT sign-in.
// Only the provider's advertised endpoints are used. No passwords are accepted.
export const HETIBANK_RESOURCE = 'https://mcp.hetibank.com';
export const HETIBANK_CALLBACK = '/api/lvr/hetibank/callback';
export const HETIBANK_METADATA = '/api/lvr/hetibank/client-metadata';
const READ_SCOPES = ['mls-member:read', 'mls-office:read'];
const MAX_BYTES = 256 * 1024;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];

export interface OAuthMetadata {
  resource: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  revocationEndpoint?: string;
  supportsClientMetadata: boolean;
  supportsIssuerResponse: boolean;
  tokenAuthMethods: string[];
  grantTypes: string[];
  scope: string;
}
export interface OAuthClient {
  clientId: string;
  clientSecret?: string;
  authMethod: 'none' | 'client_secret_basic' | 'client_secret_post';
  redirectUri: string;
}
export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: string | null;
  scope: string;
}

function canonical(value: string): string { return value.replace(/\/$/, ''); }
function httpsUrl(value: unknown, allowedOrigins?: Set<string>, allowQuery = false): string {
  if (typeof value !== 'string' || value.length > 4096) throw new ProviderError('oauth_metadata_invalid', 'Hetibank returned an invalid OAuth endpoint.');
  let u: URL;
  try { u = new URL(value); } catch { throw new ProviderError('oauth_metadata_invalid', 'Hetibank returned an invalid OAuth endpoint.'); }
  validateEndpoint(`${u.origin}${u.pathname}`);
  if (u.username || u.password || u.hash || (!allowQuery && u.search) || (allowedOrigins && !allowedOrigins.has(u.origin))) {
    throw new ProviderError('oauth_metadata_invalid', 'Hetibank advertised an OAuth endpoint outside its authorization server.');
  }
  return u.toString();
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderError('oauth_response_invalid', 'Hetibank returned an empty OAuth response.');
  let text = '', bytes = 0;
  const decoder = new TextDecoder();
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > MAX_BYTES) throw new ProviderError('oauth_response_invalid', 'Hetibank returned an oversized OAuth response.');
      text += decoder.decode(part.value, { stream: true });
    }
    const parsed: unknown = JSON.parse(text + decoder.decode());
    if (!object(parsed)) throw new Error('object required');
    return parsed;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('oauth_response_invalid', 'Hetibank returned an invalid OAuth response.');
  } finally { await reader.cancel().catch(() => {}); }
}

async function request(url: string, init: RequestInit = {}, missingAllowed = false): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, { ...init, headers: { Accept: 'application/json', ...Object.fromEntries(new Headers(init.headers)) }, redirect: 'manual', signal: controller.signal });
    if (missingAllowed && [404, 405].includes(response.status)) { await response.body?.cancel(); return null; }
    if (!response.ok) {
      let providerCode: unknown;
      try { providerCode = (await readJson(response)).error; } catch { /* Never expose provider bodies or secrets. */ }
      if (providerCode === 'invalid_grant' || providerCode === 'invalid_client') throw new ProviderError('reauthentication_required', 'Hetibank authorization has expired. Connect your account again.', response.status);
      if (response.status === 403) throw new ProviderError('oauth_access_blocked', 'Hetibank blocked this connection request. Check the MCP server access rules for this LVR application.', 403);
      if (response.status === 401) throw new ProviderError('oauth_registration_required', 'Hetibank requires an authorized OAuth client for this application.', 401);
      if (response.status === 429) throw new ProviderError('oauth_rate_limited', 'Hetibank has temporarily limited connection requests. Try again later.', 429);
      if (response.status >= 300 && response.status < 400) throw new ProviderError('oauth_redirect_blocked', 'Hetibank redirected an OAuth service request. Its advertised endpoints must be the final HTTPS endpoints.', response.status);
      throw new ProviderError('oauth_request_failed', 'Hetibank could not complete the OAuth request. Check the MCP server configuration and try again.', response.status);
    }
    return await readJson(response);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('oauth_unreachable', controller.signal.aborted ? 'Hetibank did not respond in time. Try again later.' : 'The Hetibank OAuth service could not be reached.');
  } finally { clearTimeout(timer); }
}

/** Read a challenge without sending a credential. An explicit access denial is terminal. */
async function protectedResourceMetadata(): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let location: string | undefined;
  try {
    const response = await fetch(HETIBANK_RESOURCE, { headers: { Accept: 'application/json, text/event-stream' }, redirect: 'manual', signal: controller.signal });
    const challenge = response.headers.get('www-authenticate') || '';
    const match = /\bresource_metadata\s*=\s*"([^"\r\n]+)"/i.exec(challenge);
    if (match) location = httpsUrl(match[1], new Set([new URL(HETIBANK_RESOURCE).origin]));
    await response.body?.cancel();
    if (response.status === 403) throw new ProviderError('oauth_access_blocked', 'Hetibank blocked OAuth discovery. Allow this LVR application to reach the MCP server before connecting.', 403);
    if (response.status === 429) throw new ProviderError('oauth_rate_limited', 'Hetibank has temporarily limited connection requests. Try again later.', 429);
    if (response.status >= 300 && response.status < 400) throw new ProviderError('oauth_redirect_blocked', 'The Hetibank MCP endpoint redirected discovery. Check its configured public endpoint.', response.status);
    if (response.status >= 500) throw new ProviderError('oauth_unreachable', 'Hetibank is temporarily unavailable.', response.status);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('oauth_unreachable', 'The Hetibank MCP server could not be reached.');
  } finally { clearTimeout(timer); }
  const metadata = await request(location || `${HETIBANK_RESOURCE}/.well-known/oauth-protected-resource`);
  if (!metadata) throw new ProviderError('oauth_metadata_missing', 'Hetibank has not published OAuth resource metadata.');
  return metadata;
}

/** MCP authorization discovery: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization */
export async function discoverHetibankOAuth(): Promise<OAuthMetadata> {
  const resource = await protectedResourceMetadata();
  if (typeof resource.resource !== 'string' || canonical(httpsUrl(resource.resource)) !== canonical(HETIBANK_RESOURCE)) throw new ProviderError('oauth_resource_mismatch', 'Hetibank OAuth metadata does not match mcp.hetibank.com.');
  const issuers = strings(resource.authorization_servers);
  if (!issuers.length) throw new ProviderError('oauth_metadata_missing', 'Hetibank has not advertised an OAuth authorization server.');
  const issuer = issuers[0];
  const issuerUrl = new URL(httpsUrl(issuer));
  const path = issuerUrl.pathname.replace(/\/$/, '');
  const candidates = [...new Set([
    `${issuerUrl.origin}/.well-known/oauth-authorization-server${path}`,
    `${issuerUrl.origin}/.well-known/openid-configuration${path}`,
    `${issuerUrl.origin}${path}/.well-known/openid-configuration`,
  ])];
  let metadata: Record<string, unknown> | null = null;
  for (const candidate of candidates) { metadata = await request(candidate, {}, true); if (metadata) break; }
  if (!metadata) throw new ProviderError('oauth_metadata_missing', 'Hetibank has not published authorization server metadata.');
  if (metadata.issuer !== issuer) throw new ProviderError('oauth_issuer_mismatch', 'Hetibank returned a different OAuth issuer. The connection was stopped.');
  if (!strings(metadata.code_challenge_methods_supported).includes('S256')) throw new ProviderError('oauth_pkce_required', 'Hetibank must advertise PKCE S256 before this admin connection can be authorized.');
  if (!strings(metadata.response_types_supported).includes('code')) throw new ProviderError('oauth_code_required', 'Hetibank must support the OAuth authorization code flow.');
  const origins = new Set([issuerUrl.origin]);
  // Scope names are provider-defined. Request only advertised MLS read scopes;
  // if this server uses role-based defaults, its consent screen governs access.
  const advertised = strings(resource.scopes_supported ?? metadata.scopes_supported);
  const scope = READ_SCOPES.filter(s => advertised.includes(s)).join(' ');
  return {
    resource: resource.resource,
    issuer,
    authorizationEndpoint: httpsUrl(metadata.authorization_endpoint, origins, true),
    tokenEndpoint: httpsUrl(metadata.token_endpoint, origins),
    ...(metadata.registration_endpoint ? { registrationEndpoint: httpsUrl(metadata.registration_endpoint, origins) } : {}),
    ...(metadata.revocation_endpoint ? { revocationEndpoint: httpsUrl(metadata.revocation_endpoint, origins) } : {}),
    supportsClientMetadata: metadata.client_id_metadata_document_supported === true,
    supportsIssuerResponse: metadata.authorization_response_iss_parameter_supported === true,
    tokenAuthMethods: strings(metadata.token_endpoint_auth_methods_supported),
    grantTypes: strings(metadata.grant_types_supported),
    scope,
  };
}

export function clientMetadata(origin: string) {
  return {
    client_id: `${origin}${HETIBANK_METADATA}`,
    client_name: 'LVR for the Las Vegas REALTORS — Admin directory',
    client_uri: origin,
    redirect_uris: [`${origin}${HETIBANK_CALLBACK}`],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

export async function registerHetibankClient(metadata: OAuthMetadata, origin: string): Promise<OAuthClient> {
  httpsUrl(origin);
  const details = clientMetadata(origin);
  if (metadata.supportsClientMetadata && (!metadata.tokenAuthMethods.length || metadata.tokenAuthMethods.includes('none'))) return { clientId: details.client_id, authMethod: 'none', redirectUri: details.redirect_uris[0] };
  if (!metadata.registrationEndpoint) throw new ProviderError('oauth_registration_required', 'Hetibank must advertise dynamic client registration or client metadata support for the LVR admin connection.');
  const methods = metadata.tokenAuthMethods;
  const requestedMethod = methods.includes('none') || !methods.length ? 'none' : methods.includes('client_secret_basic') ? 'client_secret_basic' : methods.includes('client_secret_post') ? 'client_secret_post' : null;
  if (!requestedMethod) throw new ProviderError('oauth_client_unsupported', 'Hetibank does not advertise a supported OAuth client authentication method.');
  const { client_id: _clientId, ...registration } = details;
  void _clientId;
  const value = await request(metadata.registrationEndpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...registration, token_endpoint_auth_method: requestedMethod,
      grant_types: metadata.grantTypes.length && !metadata.grantTypes.includes('refresh_token') ? ['authorization_code'] : registration.grant_types,
      ...(metadata.scope ? { scope: metadata.scope } : {}),
    }),
  });
  const clientId = value?.client_id;
  const method = value?.token_endpoint_auth_method ?? requestedMethod;
  if (typeof clientId !== 'string' || !clientId || clientId.length > 2048 || /[\r\n]/.test(clientId) || !['none', 'client_secret_basic', 'client_secret_post'].includes(String(method))) throw new ProviderError('oauth_client_invalid', 'Hetibank did not return a valid registered OAuth client.');
  if (!strings(value?.redirect_uris).includes(details.redirect_uris[0])) throw new ProviderError('oauth_callback_mismatch', 'Hetibank did not register the LVR callback URL.');
  const clientSecret = value?.client_secret;
  if (method !== 'none' && (typeof clientSecret !== 'string' || !clientSecret || clientSecret.length > 16000 || /[\r\n]/.test(clientSecret))) throw new ProviderError('oauth_client_invalid', 'Hetibank did not return the registered client credential.');
  return { clientId, authMethod: method as OAuthClient['authMethod'], redirectUri: details.redirect_uris[0], ...(method !== 'none' ? { clientSecret: clientSecret as string } : {}) };
}

export async function authorizationRequest(metadata: OAuthMetadata, client: OAuthClient, state: string) {
  const verifier = randomToken(48);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const url = new URL(metadata.authorizationEndpoint);
  url.searchParams.delete('scope');
  for (const [key, value] of Object.entries({ response_type: 'code', client_id: client.clientId, redirect_uri: client.redirectUri, resource: metadata.resource, state, code_challenge: challenge, code_challenge_method: 'S256' })) url.searchParams.set(key, value);
  if (metadata.scope) url.searchParams.set('scope', metadata.scope);
  return { authorizationUrl: url.toString(), verifier };
}

export function validateIssuerResponse(metadata: OAuthMetadata, issuer: string | null) {
  if ((metadata.supportsIssuerResponse && !issuer) || (issuer !== null && issuer !== metadata.issuer)) throw new ProviderError('oauth_issuer_mismatch', 'The OAuth response did not match Hetibank’s authorization server. Connect again.');
}

function tokenRequest(metadata: OAuthMetadata, client: OAuthClient, grant: Record<string, string>) {
  const body = new URLSearchParams({ ...grant, client_id: client.clientId, resource: metadata.resource });
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (client.authMethod === 'client_secret_basic') {
    const formEncode = (value: string) => new URLSearchParams({v:value}).toString().slice(2);
    headers.Authorization = `Basic ${btoa(`${formEncode(client.clientId)}:${formEncode(client.clientSecret || '')}`)}`;
  }
  if (client.authMethod === 'client_secret_post') body.set('client_secret', client.clientSecret || '');
  return request(metadata.tokenEndpoint, { method: 'POST', headers, body });
}
function tokens(value: Record<string, unknown> | null, previousScope: string, previousRefresh?: string): OAuthTokens {
  if (!value || typeof value.access_token !== 'string' || !value.access_token || value.access_token.length > 16000 || /[\r\n]/.test(value.access_token) || String(value.token_type).toLowerCase() !== 'bearer') throw new ProviderError('oauth_token_invalid', 'Hetibank did not return a valid bearer access token.');
  const refresh = value.refresh_token ?? previousRefresh;
  if (refresh !== undefined && (typeof refresh !== 'string' || !refresh || refresh.length > 16000 || /[\r\n]/.test(refresh))) throw new ProviderError('oauth_token_invalid', 'Hetibank returned an invalid refresh token.');
  let expiresAt: string | null = null;
  if (value.expires_in !== undefined) {
    if (typeof value.expires_in !== 'number' && !(typeof value.expires_in === 'string' && /^\d+$/.test(value.expires_in))) throw new ProviderError('oauth_token_invalid', 'Hetibank returned an invalid token expiry.');
    const seconds = Number(value.expires_in);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 366 * 24 * 3600) throw new ProviderError('oauth_token_invalid', 'Hetibank returned an invalid token expiry.');
    expiresAt = new Date(Date.now() + seconds * 1000).toISOString();
  }
  if (value.scope !== undefined && (typeof value.scope !== 'string' || value.scope.length > 4096)) throw new ProviderError('oauth_token_invalid', 'Hetibank returned invalid authorization scopes.');
  return { accessToken: value.access_token, ...(refresh ? { refreshToken: refresh as string } : {}), expiresAt, scope: typeof value.scope === 'string' ? value.scope : previousScope };
}
export async function exchangeHetibankCode(metadata: OAuthMetadata, client: OAuthClient, code: string, verifier: string): Promise<OAuthTokens> {
  if (!code || code.length > 8192 || /[\r\n]/.test(code)) throw new ProviderError('oauth_code_invalid', 'Hetibank returned an invalid authorization code.');
  return tokens(await tokenRequest(metadata, client, { grant_type: 'authorization_code', code, redirect_uri: client.redirectUri, code_verifier: verifier }), metadata.scope);
}
export async function refreshHetibankTokens(metadata: OAuthMetadata, client: OAuthClient, current: OAuthTokens): Promise<OAuthTokens> {
  if (!current.refreshToken) throw new ProviderError('reauthentication_required', 'Connect your Hetibank account again to continue.');
  return tokens(await tokenRequest(metadata, client, { grant_type: 'refresh_token', refresh_token: current.refreshToken }), current.scope, current.refreshToken);
}
