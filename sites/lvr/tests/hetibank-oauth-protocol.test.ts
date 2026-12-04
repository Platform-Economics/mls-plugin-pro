import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  HETIBANK_CALLBACK, HETIBANK_METADATA, HETIBANK_RESOURCE,
  authorizationRequest, clientMetadata, discoverHetibankOAuth,
  exchangeHetibankCode, refreshHetibankTokens, registerHetibankClient,
  validateIssuerResponse, type OAuthClient, type OAuthMetadata,
} from '../lib/lvr/hetibank-oauth-protocol';
import { ProviderError } from '../lib/lvr/security';

const origin = 'https://lvr.example.com';
const issuer = 'https://auth.hetibank.com/tenant';
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const rejectsCode = (code: string) => (error: unknown) => error instanceof ProviderError && error.code === code;
const metadata: OAuthMetadata = {
  resource: HETIBANK_RESOURCE, issuer,
  authorizationEndpoint: 'https://auth.hetibank.com/authorize',
  tokenEndpoint: 'https://auth.hetibank.com/token',
  registrationEndpoint: 'https://auth.hetibank.com/register',
  supportsClientMetadata: false, supportsIssuerResponse: true,
  tokenAuthMethods: ['none'], grantTypes: ['authorization_code', 'refresh_token'],
  scope: 'mls-member:read mls-office:read',
};
const client: OAuthClient = {
  clientId: 'lvr-test-client', authMethod: 'none', redirectUri: `${origin}${HETIBANK_CALLBACK}`,
};
const resourceDocument = {
  resource: HETIBANK_RESOURCE, authorization_servers: [issuer],
  scopes_supported: ['mls-member:read', 'mls-office:read', 'mls-property:write', 'admin'],
};
const authorizationDocument = {
  issuer, authorization_endpoint: metadata.authorizationEndpoint,
  token_endpoint: metadata.tokenEndpoint, registration_endpoint: metadata.registrationEndpoint,
  code_challenge_methods_supported: ['S256'], response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  token_endpoint_auth_methods_supported: ['none'],
  authorization_response_iss_parameter_supported: true,
};

async function mockFetch<T>(handler: typeof fetch, action: () => Promise<T>): Promise<T> {
  const previous = globalThis.fetch;
  globalThis.fetch = handler;
  try { return await action(); } finally { globalThis.fetch = previous; }
}

async function discoverWith(doc = authorizationDocument, resource = resourceDocument) {
  return mockFetch(async (input, init) => {
    assert.equal(init?.redirect, 'manual');
    const url = String(input);
    if (url === HETIBANK_RESOURCE) return new Response(null, { status: 401 });
    if (url === `${HETIBANK_RESOURCE}/.well-known/oauth-protected-resource`) return json(resource);
    if (url === 'https://auth.hetibank.com/.well-known/oauth-authorization-server/tenant') return json(doc);
    throw new Error(`Unexpected discovery request: ${url}`);
  }, discoverHetibankOAuth);
}

test('Hetibank discovery follows authoritative challenge and issuer metadata, requesting only roster scopes', async () => {
  const visited: string[] = [];
  const result = await mockFetch(async (input, init) => {
    const url = String(input); visited.push(url);
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('Authorization'), null);
    assert.ok(init?.signal instanceof AbortSignal);
    if (url === HETIBANK_RESOURCE) return new Response(null, {
      status: 401, headers: { 'WWW-Authenticate': `Bearer resource_metadata="${HETIBANK_RESOURCE}/oauth/metadata", scope="mls-member:read"` },
    });
    if (url === `${HETIBANK_RESOURCE}/oauth/metadata`) return json(resourceDocument);
    if (url === 'https://auth.hetibank.com/.well-known/oauth-authorization-server/tenant') return json(authorizationDocument);
    throw new Error(`Unexpected URL ${url}`);
  }, discoverHetibankOAuth);
  assert.deepEqual(visited, [HETIBANK_RESOURCE, `${HETIBANK_RESOURCE}/oauth/metadata`, 'https://auth.hetibank.com/.well-known/oauth-authorization-server/tenant']);
  assert.equal(result.resource, HETIBANK_RESOURCE);
  assert.equal(result.issuer, issuer);
  assert.equal(result.scope, 'mls-member:read mls-office:read');
  assert.equal(result.supportsIssuerResponse, true);
  assert.equal(result.registrationEndpoint, metadata.registrationEndpoint);
});

test('an explicit discovery denial stops immediately without metadata fallback or retry', async () => {
  for (const [status, code] of [[403, 'oauth_access_blocked'], [429, 'oauth_rate_limited'], [302, 'oauth_redirect_blocked'], [503, 'oauth_unreachable']] as const) {
    let calls = 0;
    await mockFetch(async () => {
      calls++;
      return new Response('private provider diagnostic', { status, headers: { Location: 'https://other.example.com/' } });
    }, async () => {
      await assert.rejects(discoverHetibankOAuth, error => rejectsCode(code)(error) && !(error as Error).message.includes('private provider diagnostic'));
    });
    assert.equal(calls, 1);
  }
});

test('discovery falls back through issuer metadata paths only for missing endpoints', async () => {
  const paths: string[] = [];
  await mockFetch(async (input) => {
    const url = String(input); paths.push(url);
    if (url === HETIBANK_RESOURCE) return new Response(null, { status: 405 });
    if (url.endsWith('/.well-known/oauth-protected-resource')) return json(resourceDocument);
    if (url === 'https://auth.hetibank.com/.well-known/oauth-authorization-server/tenant') return new Response(null, { status: 404 });
    if (url === 'https://auth.hetibank.com/.well-known/openid-configuration/tenant') return new Response(null, { status: 405 });
    return json(authorizationDocument);
  }, discoverHetibankOAuth);
  assert.deepEqual(paths.slice(2), [
    'https://auth.hetibank.com/.well-known/oauth-authorization-server/tenant',
    'https://auth.hetibank.com/.well-known/openid-configuration/tenant',
    'https://auth.hetibank.com/tenant/.well-known/openid-configuration',
  ]);
  let calls = 0;
  await mockFetch(async (input) => {
    calls++;
    if (String(input) === HETIBANK_RESOURCE) return new Response(null, { status: 401 });
    if (String(input).endsWith('/.well-known/oauth-protected-resource')) return json(resourceDocument);
    return json({ error: 'denied' }, 403);
  }, async () => { await assert.rejects(discoverHetibankOAuth, rejectsCode('oauth_access_blocked')); });
  assert.equal(calls, 3);
});

test('resource and issuer mismatches fail closed before authorization', async () => {
  await assert.rejects(() => discoverWith(authorizationDocument, { ...resourceDocument, resource: 'https://unrelated.example.com/mcp' }), rejectsCode('oauth_resource_mismatch'));
  await assert.rejects(() => discoverWith({ ...authorizationDocument, issuer: 'https://auth.hetibank.com/tenant/' }), rejectsCode('oauth_issuer_mismatch'));
  await assert.rejects(() => discoverWith({ ...authorizationDocument, token_endpoint: 'https://unrelated.example.com/token' }), rejectsCode('oauth_metadata_invalid'));
  await assert.rejects(() => discoverWith({ ...authorizationDocument, token_endpoint: 'https://127.0.0.1/token' }), ProviderError);
  await assert.rejects(() => discoverWith({ ...authorizationDocument, token_endpoint: 'https://auth.hetibank.com/token?secret=bad' }), rejectsCode('oauth_metadata_invalid'));
});

test('PKCE S256 and authorization code support are required', async () => {
  for (const methods of [[], ['plain']]) {
    await assert.rejects(() => discoverWith({ ...authorizationDocument, code_challenge_methods_supported: methods }), rejectsCode('oauth_pkce_required'));
  }
  const absent = { ...authorizationDocument } as Record<string, unknown>;
  delete absent.code_challenge_methods_supported;
  await assert.rejects(() => discoverWith(absent as typeof authorizationDocument), rejectsCode('oauth_pkce_required'));
  await assert.rejects(() => discoverWith({ ...authorizationDocument, response_types_supported: ['token'] }), rejectsCode('oauth_code_required'));
});

test('client metadata uses this application and its exact callback', async () => {
  const document = clientMetadata(origin);
  assert.equal(document.client_id, `${origin}${HETIBANK_METADATA}`);
  assert.deepEqual(document.redirect_uris, [client.redirectUri]);
  assert.equal(document.token_endpoint_auth_method, 'none');
  let calls = 0;
  await mockFetch(async () => { calls++; throw new Error('CIMD must not register'); }, async () => {
    const registered = await registerHetibankClient({ ...metadata, supportsClientMetadata: true }, origin);
    assert.equal(registered.clientId, document.client_id);
    assert.equal(registered.redirectUri, client.redirectUri);
    assert.equal(registered.clientSecret, undefined);
  });
  assert.equal(calls, 0);
});

test('DCR registers only the current callback and uses advertised grants and scopes', async () => {
  let calls = 0;
  await mockFetch(async (input, init) => {
    calls++;
    assert.equal(String(input), metadata.registrationEndpoint);
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'manual');
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.redirect_uris, [client.redirectUri]);
    assert.deepEqual(body.grant_types, ['authorization_code']);
    assert.equal(body.scope, metadata.scope);
    assert.equal(body.client_id, undefined);
    assert.equal(body.token_endpoint_auth_method, 'none');
    return json({ client_id: 'registered-client', redirect_uris: [client.redirectUri], token_endpoint_auth_method: 'none' }, 201);
  }, async () => {
    const registered = await registerHetibankClient({ ...metadata, grantTypes: ['authorization_code'] }, origin);
    assert.equal(registered.clientId, 'registered-client');
  });
  assert.equal(calls, 1);
});

test('DCR rejects a different callback and does not invent a registration URL', async () => {
  await mockFetch(async () => json({ client_id: 'client', redirect_uris: ['https://other.example.com/callback'], token_endpoint_auth_method: 'none' }), async () => {
    await assert.rejects(() => registerHetibankClient(metadata, origin), rejectsCode('oauth_callback_mismatch'));
  });
  let calls = 0;
  await mockFetch(async () => { calls++; throw new Error('No registered endpoint'); }, async () => {
    await assert.rejects(() => registerHetibankClient({ ...metadata, registrationEndpoint: undefined }, origin), rejectsCode('oauth_registration_required'));
  });
  assert.equal(calls, 0);
});

test('DCR requires a secret for confidential clients and never follows a registration redirect', async () => {
  await mockFetch(async () => json({ client_id: 'client', redirect_uris: [client.redirectUri], token_endpoint_auth_method: 'client_secret_basic' }), async () => {
    await assert.rejects(() => registerHetibankClient({ ...metadata, tokenAuthMethods: ['client_secret_basic'] }, origin), rejectsCode('oauth_client_invalid'));
  });
  let calls = 0;
  await mockFetch(async () => { calls++; return new Response(null, { status: 302, headers: { Location: 'https://other.example.com/register' } }); }, async () => {
    await assert.rejects(() => registerHetibankClient(metadata, origin), rejectsCode('oauth_redirect_blocked'));
  });
  assert.equal(calls, 1);
});

test('authorization binds state, callback, resource and independently verifiable random PKCE S256', async () => {
  const first = await authorizationRequest(metadata, client, 'single-use-state');
  const second = await authorizationRequest(metadata, client, 'second-state');
  const url = new URL(first.authorizationUrl);
  assert.equal(url.origin, 'https://auth.hetibank.com');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), client.clientId);
  assert.equal(url.searchParams.get('redirect_uri'), client.redirectUri);
  assert.equal(url.searchParams.get('resource'), HETIBANK_RESOURCE);
  assert.equal(url.searchParams.get('state'), 'single-use-state');
  assert.equal(url.searchParams.get('scope'), metadata.scope);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(first.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(first.verifier).digest('base64url'));
  assert.notEqual(first.verifier, second.verifier);
  assert.equal(url.searchParams.get('code_verifier'), null);
  assert.ok(!first.authorizationUrl.includes(first.verifier));
});

test('authorization never inherits broader scopes from an endpoint query string', async () => {
  const request = await authorizationRequest({ ...metadata, scope: '', authorizationEndpoint: `${metadata.authorizationEndpoint}?scope=admin%20write&ui_locales=en` }, client, 'state');
  const url = new URL(request.authorizationUrl);
  assert.equal(url.searchParams.get('scope'), null);
  assert.equal(url.searchParams.get('ui_locales'), 'en');
});

test('authorization response issuer is compared exactly before any token request', () => {
  validateIssuerResponse(metadata, issuer);
  validateIssuerResponse({ ...metadata, supportsIssuerResponse: false }, null);
  for (const supplied of [null, '', `${issuer}/`, issuer.toUpperCase(), 'https://unrelated.example.com']) {
    assert.throws(() => validateIssuerResponse(metadata, supplied), rejectsCode('oauth_issuer_mismatch'));
  }
  assert.throws(() => validateIssuerResponse({ ...metadata, supportsIssuerResponse: false }, 'https://unrelated.example.com'), rejectsCode('oauth_issuer_mismatch'));
});

test('token exchange keeps the code and verifier in the POST body and binds the original resource', async () => {
  const before = Date.now();
  const result = await mockFetch(async (input, init) => {
    assert.equal(String(input), metadata.tokenEndpoint);
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'manual');
    assert.equal(new Headers(init?.headers).get('Content-Type'), 'application/x-www-form-urlencoded');
    assert.equal(new Headers(init?.headers).get('Authorization'), null);
    const body = new URLSearchParams(String(init?.body));
    assert.equal(body.get('grant_type'), 'authorization_code');
    assert.equal(body.get('code'), 'provider-code');
    assert.equal(body.get('code_verifier'), 'private-verifier');
    assert.equal(body.get('redirect_uri'), client.redirectUri);
    assert.equal(body.get('client_id'), client.clientId);
    assert.equal(body.get('resource'), HETIBANK_RESOURCE);
    assert.equal(body.get('client_secret'), null);
    return json({ access_token: 'access-token', refresh_token: 'refresh-token', token_type: 'Bearer', expires_in: 3600 });
  }, () => exchangeHetibankCode(metadata, client, 'provider-code', 'private-verifier'));
  assert.equal(result.accessToken, 'access-token');
  assert.equal(result.refreshToken, 'refresh-token');
  assert.equal(result.scope, metadata.scope);
  const expiry = Date.parse(result.expiresAt!);
  assert.ok(expiry >= before + 3600_000 && expiry <= Date.now() + 3600_000);
});

test('confidential token authentication uses exactly its configured method', async () => {
  for (const method of ['client_secret_basic', 'client_secret_post'] as const) {
    const confidential = { ...client, authMethod: method, clientSecret: 'private+secret:with/slash' };
    await mockFetch(async (input, init) => {
      assert.ok(!String(input).includes(confidential.clientSecret));
      const headers = new Headers(init?.headers);
      const body = new URLSearchParams(String(init?.body));
      if (method === 'client_secret_basic') {
        assert.equal(headers.get('Authorization'), `Basic ${btoa(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(confidential.clientSecret)}`)}`);
        assert.equal(body.get('client_secret'), null);
      } else {
        assert.equal(headers.get('Authorization'), null);
        assert.equal(body.get('client_secret'), confidential.clientSecret);
      }
      return json({ access_token: 'token', token_type: 'bearer', expires_in: 60 });
    }, () => exchangeHetibankCode(metadata, confidential, 'code', 'verifier'));
  }
});

test('Basic client credentials use OAuth form encoding, including spaces and punctuation', async () => {
  const confidential: OAuthClient = { ...client, clientId: 'client name!', authMethod: 'client_secret_basic', clientSecret: "private secret'()+" };
  let actual = '';
  await mockFetch(async (_input, init) => {
    const headers = new Headers(init?.headers);
    actual = atob(headers.get('Authorization')!.replace(/^Basic /, ''));
    assert.equal(new URLSearchParams(String(init?.body)).get('client_secret'), null);
    return json({ access_token: 'token', token_type: 'bearer', expires_in: 60 });
  }, () => exchangeHetibankCode(metadata, confidential, 'code', 'verifier'));
  assert.equal(actual, 'client+name%21:private+secret%27%28%29%2B');
});

test('malformed token values and expiry are rejected without exposing provider content', async () => {
  const base = { access_token: 'token', token_type: 'bearer', expires_in: 60 };
  for (const change of [
    { access_token: '' }, { access_token: 'bad\r\nAuthorization' }, { access_token: 'x'.repeat(16001) },
    { token_type: 'MAC' }, { refresh_token: '' }, { refresh_token: 'bad\nrefresh' },
    { expires_in: 0 }, { expires_in: -1 }, { expires_in: 'Infinity' }, { expires_in: 366 * 86400 + 1 },
    { scope: ['mls-member:read'] },
  ]) {
    await mockFetch(async () => json({ ...base, ...change, diagnostic: 'secret diagnostic' }), async () => {
      await assert.rejects(() => exchangeHetibankCode(metadata, client, 'code', 'verifier'), error => rejectsCode('oauth_token_invalid')(error) && !(error as Error).message.includes('secret diagnostic'));
    });
  }
});

test('expiry rejects boolean, array and object coercion', async () => {
  for (const expires_in of [true, [60], { value: 60 }]) {
    await mockFetch(async () => json({ access_token: 'token', token_type: 'bearer', expires_in }), async () => {
      await assert.rejects(() => exchangeHetibankCode(metadata, client, 'code', 'verifier'), rejectsCode('oauth_token_invalid'));
    });
  }
});

test('invalid_grant, invalid_client and transport failures do not retry or leak provider details', async () => {
  for (const error of ['invalid_grant', 'invalid_client']) {
    let calls = 0;
    await mockFetch(async () => { calls++; return json({ error, error_description: 'secret code details' }, 400); }, async () => {
      await assert.rejects(() => exchangeHetibankCode(metadata, client, 'code', 'verifier'), e => rejectsCode('reauthentication_required')(e) && !(e as Error).message.includes('secret code details'));
    });
    assert.equal(calls, 1);
  }
  let calls = 0;
  await mockFetch(async () => { calls++; throw new Error('private network details'); }, async () => {
    await assert.rejects(() => exchangeHetibankCode(metadata, client, 'code', 'verifier'), e => rejectsCode('oauth_unreachable')(e) && !(e as Error).message.includes('private network details'));
  });
  assert.equal(calls, 1);
});

test('refresh tokens rotate on provider replacement and retain the current token when omitted', async () => {
  const current = { accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: null, scope: metadata.scope };
  await mockFetch(async (_input, init) => {
    const body = new URLSearchParams(String(init?.body));
    assert.equal(body.get('grant_type'), 'refresh_token');
    assert.equal(body.get('refresh_token'), current.refreshToken);
    assert.equal(body.get('resource'), HETIBANK_RESOURCE);
    assert.equal(body.get('code'), null);
    return json({ access_token: 'new-access', refresh_token: 'rotated-refresh', token_type: 'bearer', expires_in: 3600 });
  }, async () => {
    const refreshed = await refreshHetibankTokens(metadata, client, current);
    assert.equal(refreshed.refreshToken, 'rotated-refresh');
    assert.equal(refreshed.accessToken, 'new-access');
    assert.equal(current.refreshToken, 'old-refresh');
  });
  await mockFetch(async () => json({ access_token: 'new-access', token_type: 'bearer' }), async () => {
    const refreshed = await refreshHetibankTokens(metadata, client, current);
    assert.equal(refreshed.refreshToken, current.refreshToken);
    assert.equal(refreshed.expiresAt, null);
    assert.equal(refreshed.scope, current.scope);
  });
  let calls = 0;
  await mockFetch(async () => { calls++; throw new Error('must not request'); }, async () => {
    await assert.rejects(() => refreshHetibankTokens(metadata, client, { ...current, refreshToken: undefined }), rejectsCode('reauthentication_required'));
  });
  assert.equal(calls, 0);
});
