import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { after, afterEach, beforeEach, test } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../db/schema';
import { randomToken, openSecret } from '../lib/lvr/security';
import { memberRevision } from '../lib/lvr/member-record';
import type { Profile, Workspace } from '../lib/lvr/types';

// Real routes/services/provider adapters; only the request/runtime, storage,
// and external HTTP boundaries are fixtures. No credential or role bypass route.
const runtime = { env: {} as Record<string, unknown>, headers: new Headers() };
const globals = globalThis as unknown as { __LVR_ACCOUNT_WORKFLOW?: typeof runtime };
globals.__LVR_ACCOUNT_WORKFLOW = runtime;
const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: moduleUrl('export const env = globalThis.__LVR_ACCOUNT_WORKFLOW.env;'), shortCircuit: true };
  if (specifier === 'next/headers') return { url: moduleUrl('export async function headers() { return globalThis.__LVR_ACCOUNT_WORKFLOW.headers; }'), shortCircuit: true };
  if (specifier === 'next/navigation') return { url: moduleUrl('export function redirect(url) { throw Object.assign(new Error("Redirect"), { destination: url }); }'), shortCircuit: true };
  return next(specifier, context);
} });
let sqlite: DatabaseSync;
class Prepared {
  private values: SQLInputValue[] = [];
  constructor(private sql: string) {}
  bind(...values: unknown[]) { this.values = values as SQLInputValue[]; return this; }
  async first<T>(column?: string): Promise<T | null> { const row = sqlite.prepare(this.sql).get(...this.values); return row ? (column ? row[column] : { ...row }) as T : null; }
  async all<T>() { return { results: sqlite.prepare(this.sql).all(...this.values).map(row => ({ ...row })) as T[] }; }
  runSync() { const result = sqlite.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } }; }
  async run() { return this.runSync(); }
}
class MemoryBucket {
  readonly objects = new Map<string, Uint8Array>();
  async put(key: string, value: Uint8Array | string) { this.objects.set(key, typeof value === 'string' ? new TextEncoder().encode(value) : Uint8Array.from(value)); return { key }; }
  async get(key: string) { const bytes = this.objects.get(key); return bytes ? { size: bytes.length, text: async () => new TextDecoder().decode(bytes), body: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } }) } : null; }
}
const connection = await import('../lib/lvr/association-connection');
const route = await import('../app/api/lvr/association-connection/route');
const workspaceRoute = await import('../app/api/lvr/route');
const marketplaceRoute = await import('../app/api/lvr/marketplace/route');
const accessRoute = await import('../app/api/lvr/access/route');
const memberMarketplaceRoute = await import('../app/api/lvr/member-marketplace/route');
const journey = await import('../lib/lvr/association-journey');
const governance = await import('../lib/lvr/governance-service');
const { profileFor, requireMember } = await import('../lib/lvr/store');
const { getAccessState } = await import('../lib/lvr/member-access');
const { callLvrTool } = await import('../lib/lvr/mcp');
const members = await import('../lib/lvr/association-members');
const memberMarketplace = await import('../lib/lvr/member-marketplace');
const registry = await import('../lib/lvr/association-vendors');
const marketplace = await import('../lib/lvr/marketplace');
const { searchListings } = await import('../lib/lvr/search');
const { BASELINE_POLICY, resolvePolicy } = await import('../lib/lvr/policy');

const origin = 'https://lvr.example.com';
const apiUrl = 'https://api.cotality.com/trestle/odata';
const tokenUrl = 'https://api.cotality.com/trestle/oidc/connect/token';
const adminUser = { userId: 'admin-account', email: 'owner@example.com', displayName: 'Fixture Admin', fullName: 'Fixture Admin' };
const memberUser = { userId: 'member-account', email: 'member@example.com', displayName: 'Fixture Member', fullName: 'Fixture Member' };
const buyerUser = { userId: 'buyer-account', email: 'buyer@example.com', displayName: 'Fixture Buyer', fullName: 'Fixture Buyer' };
const admin: Profile = { ...adminUser, role: 'admin', memberId: '', licenseNumber: '', brokerageId: '', phone: '', phoneVerified: false, contactEmail: adminUser.email, contactEmailVerified: true, membershipStatus: 'pending', updatedAt: '2026-01-01T00:00:00Z' };
const credentials = { clientId: 'fixture-association-client', clientSecret: 'fixture-association-secret', apiUrl };
const memberCredentials = { clientId: 'fixture-member-client', clientSecret: 'fixture-member-secret', apiUrl };
const sourceMember = { MemberKey: 'member-key', MemberMlsId: '000123', MemberFullName: 'Fixture Member', MemberEmail: 'member@example.com', MemberMobilePhone: '+17025550123', MemberStateLicense: 'S.00123', MemberStatus: 'Active', MemberType: 'RealtorSalesperson', OfficeKey: 'office-key', OfficeMlsId: 'OFFICE-1', OfficeName: 'Fixture Realty' };
const listing = { ListingKey: 'listing-key', ListingId: 'MLS-1', StandardStatus: 'Active', InternetEntireListingDisplayYN: true, InternetAddressDisplayYN: true, ListOfficeName: 'Fixture Realty', ListAgentFullName: 'Fixture Agent', ListOfficeEmail: 'agent@example.com', OriginatingSystemName: 'Fixture MLS', UnparsedAddress: '123 Fixture Lane', ListPrice: 500000 };
type Reply = { status?: number; body?: unknown };
type ApiBody<T> = { ok: boolean; data: T; error: { code: string; message: string } };
type Call = { url: URL; method: string; body: string; headers: Headers };
let calls: Call[];
let tokenReplies: Record<string, Reply>;
let resourceReplies: Partial<Record<'Member' | 'Office' | 'Property', Reply>>;
let vendorReplies: Record<string, { status?: number; tools: string[]; records?: Record<string, unknown>[]; toolResults?: Record<string, unknown> }>;
let deliveredFixtureCode: string | undefined;
let beforeExactMemberRead: (() => Promise<void>) | undefined;
let unexpected: string[];
let originalFetch: typeof fetch;
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
const reply = (value: unknown, status = 200) => Response.json(value, { status });
const errorCode = (expected: string) => (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === expected;

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  for (const table of Object.values(schema)) {
    const config = getTableConfig(table);
    const columns = config.columns.map(column => `${quote(column.name)} ${column.getSQLType()}${column.primary ? ' PRIMARY KEY' : ''}${column.notNull ? ' NOT NULL' : ''}${column.default === undefined ? '' : typeof column.default === 'string' ? ` DEFAULT '${column.default.replaceAll("'", "''")}'` : ` DEFAULT ${String(column.default)}`}`);
    sqlite.exec(`CREATE TABLE ${quote(config.name)} (${columns.join(',')})`);
    for (const index of config.indexes) { const i = index.config; sqlite.exec(`CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${quote(i.name)} ON ${quote(config.name)} (${i.columns.map(column => quote((column as { name: string }).name)).join(',')})`); }
  }
  for (const key of Object.keys(runtime.env)) delete runtime.env[key];
  Object.assign(runtime.env, { DB: { prepare: (sql: string) => new Prepared(sql), batch: async (statements: Prepared[]) => { sqlite.exec('BEGIN IMMEDIATE'); try { const result = statements.map(statement => statement.runSync()); sqlite.exec('COMMIT'); return result; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } } }, BUCKET: new MemoryBucket(), LVR_OWNER_EMAIL: admin.email, LVR_PUBLIC_URL: origin, LVR_VAULT_KEY: randomToken(32) });
  runtime.headers = new Headers(); calls = []; tokenReplies = {}; resourceReplies = {}; vendorReplies = {}; unexpected = []; deliveredFixtureCode = undefined; beforeExactMemberRead = undefined;
  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method || 'GET', body = String(init?.body || ''), headers = new Headers(init?.headers);
    calls.push({ url, method, body, headers });
    assert.equal(init?.redirect, 'manual');
    if (url.href === tokenUrl && method === 'POST') {
      const values = new URLSearchParams(body); assert.equal(values.get('grant_type'), 'client_credentials'); assert.equal(values.get('scope'), 'api');
      assert.ok(values.get('client_id')); assert.ok(values.get('client_secret'));
      const response = tokenReplies[values.get('client_id')!];
      return reply(response?.body ?? (response?.status ? { error: `Private token error ${credentials.clientSecret}` } : { access_token: 'fixture-trestle-access', token_type: 'Bearer', expires_in: 3600 }), response?.status || 200);
    }
    if (url.href.startsWith(apiUrl + '/') && method === 'GET') {
      assert.equal(headers.get('Authorization'), 'Bearer fixture-trestle-access');
      const resource = url.pathname.split('/').at(-1) as 'Member' | 'Office' | 'Property';
      const response = resourceReplies[resource];
      if (response) return reply(response.body ?? { error: `Private resource error ${credentials.clientSecret}` }, response.status || 200);
      const value = resource === 'Member' ? sourceMember : resource === 'Office' ? { OfficeKey: 'office-key', OfficeMlsId: 'OFFICE-1', OfficeName: 'Fixture Realty' } : listing;
      return reply({ value: [value], '@odata.count': 1 });
    }
    if (vendorReplies[url.origin] && url.pathname === '/mcp' && method === 'POST') {
      const provider = vendorReplies[url.origin];
      assert.ok(headers.get('Authorization')?.startsWith('Bearer fixture-vendor-'));
      if (provider.status) return reply({ error: 'Fixture vendor unavailable' }, provider.status);
      const rpc = JSON.parse(body);
      if (rpc.method === 'tools/call' && rpc.params.name === 'provider_member' && beforeExactMemberRead) await beforeExactMemberRead();
      const result = rpc.method === 'server/discover' ? { supportedVersions: ['2026-07-28'] }
        : rpc.method === 'tools/list' ? { tools: provider.tools.map(name => ({ name, inputSchema: { type: 'object' } })) }
        : rpc.method === 'tools/call' ? { structuredContent: provider.toolResults?.[rpc.params.name] ?? { value: provider.records ?? [{ ...listing, ListingKey: `${url.hostname}-listing` }] } } : null;
      if (result) return reply({ jsonrpc: '2.0', id: rpc.id, result });
    }
    if (url.href === 'https://api.sendgrid.com/v3/mail/send' && method === 'POST' && runtime.env.SENDGRID_API_KEY === 'fixture-only-sendgrid-key') {
      assert.equal(headers.get('Authorization'), 'Bearer fixture-only-sendgrid-key');
      const email = JSON.parse(body); assert.equal(email.personalizations[0].to[0].email, memberUser.email);
      deliveredFixtureCode = email.content[0].value.match(/\b\d{6}\b/)?.[0];
      assert.ok(deliveredFixtureCode);
      return new Response(null, { status: 202, headers: { 'x-message-id': 'fixture-sendgrid-receipt' } });
    }
    unexpected.push(`${method} ${url.origin}${url.pathname}`); throw new Error('Unexpected outbound request.');
  };
});
afterEach(() => { globalThis.fetch = originalFetch; sqlite.close(); assert.deepEqual(unexpected, [], 'No implicit HETIBANK, unselected vendor, or unrelated service request is allowed.'); });
after(() => { hooks.deregister(); delete globals.__LVR_ACCOUNT_WORKFLOW; });

function signedIn(user = adminUser) { runtime.headers.set('oai-authenticated-user-id', user.userId); runtime.headers.set('oai-authenticated-user-email', user.email); }
function post(action: string, input?: unknown, requestOrigin = origin, path = '/api/lvr/association-connection') { return new Request(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: requestOrigin }, body: JSON.stringify({ action, ...(input === undefined ? {} : { input }) }) }); }
function visibilityPost(visible: boolean) { return new Request(origin + '/api/lvr/member-marketplace', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ visible }) }); }
function count(table: string) { return Number(sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n); }
function saved(owner = 'association') { return sqlite.prepare("SELECT * FROM integrations WHERE owner_id=? AND kind='trestle'").get(owner); }
function noSecrets(value: unknown) { const text = JSON.stringify(value); for (const secret of [credentials.clientSecret, memberCredentials.clientSecret, 'fixture-replacement-secret', 'fixture-trestle-access']) assert.ok(!text.includes(secret)); }
async function saveAssociation(input = credentials) { signedIn(); const response = await route.POST(post('save_connection', input)); const body = await response.json() as { ok: boolean; data?: Awaited<ReturnType<typeof connection.associationConnectionStatus>>; error?: { code: string; message: string } }; noSecrets(body); return { response, body }; }
async function activeMember() {
  signedIn(memberUser);
  const response = await workspaceRoute.POST(post('save_integration', { kind: 'trestle', endpoint: apiUrl, clientId: memberCredentials.clientId, secret: memberCredentials.clientSecret, enabled: true }, origin, '/api/lvr'));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body)); noSecrets(body);
  return profileFor(memberUser);
}
function publishPolicy() {
  const stamp = new Date().toISOString(), policy = resolvePolicy({ ...BASELINE_POLICY, approved: true, sourceName: 'Fixture MLS', sourceAgreement: 'Fixture agreement', ruleVersion: 'Fixture 1', idxDisclosure: 'Fixture listing disclosure.', idxIconUrl: 'https://mls.example.com/idx.svg', copyright: 'Fixture MLS copyright', approvedHosts: ['vendor-one.example.com', 'vendor-two.example.com', 'api.cotality.com'] });
  sqlite.prepare('INSERT INTO governance_publications(id,version,job_id,source_manifest,manifest_hash,bundle_hash,policy,rules,terms_text,validation,published_by,published_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('publication', 1, 'job', '[]', 'a'.repeat(64), 'b'.repeat(64), JSON.stringify(policy), '[]', 'Fixture terms', '{}', admin.userId, stamp);
  sqlite.prepare('INSERT INTO governance_active(id,publication_id,version) VALUES(?,?,?)').run('association', 'publication', 1);
}
async function createVendor(name: string, host: string, options: { status?: 'approved' | 'review'; price?: number } = {}) {
  vendorReplies[`https://${host}`] = { tools: ['provider_listing_search'] };
  const state = await registry.createAssociationVendor(admin, { name, category: 'listing', description: 'Fixture registered MLS vendor', website: `https://${host}/`, mcpEndpoint: `https://${host}/mcp`, status: options.status || 'approved', monthlyPriceCents: options.price || 0,
    capabilities: [{ key: 'listing.search', tool: 'provider_listing_search', fields: [{ path: 'city', source: 'search.city' }, { path: 'limit', source: 'search.limit' }, { path: 'status', source: 'search.status' }] }] });
  return state.items.find(item => item.name === name)!;
}
async function marketplaceRequest<T = Awaited<ReturnType<typeof marketplace.marketplaceState>>>(user: typeof adminUser, action: string, input: unknown) {
  signedIn(user);
  const response = await marketplaceRoute.POST(post(action, input, origin, '/api/lvr/marketplace'));
  const body = await response.json() as ApiBody<T>;
  return { response, body };
}
async function connectVendor(user: typeof adminUser, vendorId: string, scope: 'account' | 'association' = 'account') {
  for (const [action, input] of [['select', { vendorId, scope }], ['configure', { vendorId, scope, secret: `fixture-vendor-${vendorId}` }]] as const) {
    const result = await marketplaceRequest(user, action, input); assert.equal(result.response.status, 200, JSON.stringify(result.body));
  }
  const tested = await marketplaceRequest<Awaited<ReturnType<typeof marketplace.testVendorConnection>>>(user, 'test', { vendorId, scope }); assert.equal(tested.response.status, 200, JSON.stringify(tested.body));
  return tested.body.data;
}
const vendorCalls = () => calls.filter(call => call.url.pathname === '/mcp');
async function registeredMemberThroughSelectedVendor() {
  runtime.env.LVR_ASSOCIATION_TEST_MODE = 'las-vegas';
  runtime.env.SENDGRID_API_KEY = 'fixture-only-sendgrid-key'; runtime.env.LVR_EMAIL_FROM = 'association@example.com';
  const vendorOrigin = 'https://directory-vendor.example.com';
  const state = await registry.createAssociationVendor(admin, { name: 'Directory Vendor', category: 'listing', description: 'Existing association membership feed', website: vendorOrigin, mcpEndpoint: vendorOrigin + '/mcp', status: 'approved',
    capabilities: [{ key: 'directory.members', tool: 'provider_members', fields: [{ path: 'limit', source: 'directory.limit' }, { path: 'offset', source: 'directory.offset' }] }, { key: 'member.detail', tool: 'provider_member', fields: [{ path: 'memberId', source: 'member.key' }] }] });
  const vendor = state.items[0];
  vendorReplies[vendorOrigin] = { tools: ['provider_members', 'provider_member'], toolResults: { provider_members: { value: [sourceMember], '@odata.count': 1 }, provider_member: sourceMember } };
  await connectVendor(adminUser, vendor.id, 'association');
  assert.equal((await marketplaceRequest(adminUser, 'set_listing_provider', { vendorId: vendor.id, scope: 'association' })).response.status, 200);
  const directory = await members.associationMemberSnapshot(admin, { limit: 25 });
  assert.equal(directory.items[0].memberId, '000123'); assert.equal(count('members'), 0); assert.equal(count('member_bindings'), 0);
  signedIn(memberUser);
  const started = await accessRoute.POST(post('start', { memberId: '000123', contact: memberUser.email }, origin, '/api/lvr/access'));
  const challenge = await started.json() as ApiBody<{ challengeId: string }>;
  assert.equal(started.status, 200, JSON.stringify(challenge)); assert.ok(deliveredFixtureCode);
  const completed = await accessRoute.POST(post('complete', { challengeId: challenge.data.challengeId, code: deliveredFixtureCode }, origin, '/api/lvr/access'));
  assert.equal(completed.status, 200, JSON.stringify(await completed.json()));
  return profileFor(memberUser);
}

test('pending-membership Admin authenticates its own Trestle account and reaches document/governance setup without HETIBANK or a vendor', async () => {
  const p = await profileFor(adminUser); assert.equal(p.role, 'admin'); assert.equal(p.membershipStatus, 'pending');
  resourceReplies = { Member: { status: 403 }, Office: { status: 403 }, Property: { status: 403 } };
  const connected = await saveAssociation(); assert.equal(connected.response.status, 200, JSON.stringify(connected.body));
  assert.equal(connected.body.data?.accountActive, true); assert.equal(connected.body.data?.ready, true);
  assert.deepEqual(connected.body.data?.capabilities, { members: false, offices: false, properties: false });
  assert.equal(await openSecret(String(saved()!.secret_cipher), String(runtime.env.LVR_VAULT_KEY)), credentials.clientSecret);
  assert.ok(!String(saved()!.secret_cipher).includes(credentials.clientSecret));
  const documents = await journey.getAssociationJourney(p); assert.equal(documents.currentStage, 'documents'); assert.equal(documents.status, 'needs_documents');
  assert.ok(!documents.issues.some(issue => /hetibank|vendor|scope|directory_access_required/i.test(issue.code + ' ' + issue.message)));
  await governance.storeGovernanceDocument(p, { filename: 'fixture-rules.md', contentType: 'text/markdown', bytes: new TextEncoder().encode('Always preserve the source brokerage attribution.') });
  await governance.saveGovernanceModel(p, { apiKey: 'fixture-document-model-key', model: 'fixture-model' });
  const ready = await journey.getAssociationJourney(p); assert.equal(ready.canStart, true, JSON.stringify(ready.issues));
  const progressed = await journey.advanceAssociationJourney(p, 'start'); assert.equal(progressed.currentStage, 'prepare', JSON.stringify(progressed.issues));
  assert.equal(progressed.stages.find(stage => stage.id === 'connect')?.status, 'complete');
  assert.equal(count('governance_publications'), 0); assert.equal(count('association_vendors'), 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM integrations WHERE kind LIKE 'hetibank%' OR endpoint LIKE '%hetibank%'").get()?.n, 0);
  noSecrets({ documents, progressed, audit: sqlite.prepare('SELECT * FROM audit_events').all() });
});

test('resource outages and later resource denial do not deactivate a successfully authenticated account', async () => {
  resourceReplies = { Member: { status: 503 }, Office: { body: { value: 'invalid' } }, Property: { status: 403 } };
  const result = await saveAssociation(); assert.equal(result.response.status, 200);
  assert.equal(result.body.data?.accountActive, true); assert.equal(result.body.data?.ready, true);
  assert.deepEqual(result.body.data?.capabilities, { members: null, offices: null, properties: false });
  resourceReplies.Member = { status: 403 };
  await assert.rejects(() => connection.readAssociationDirectory(admin, 'members', {}));
  const current = await connection.associationConnectionStatus(admin); assert.equal(current.accountActive, true); assert.equal(current.ready, true); assert.equal(current.capabilities.members, false);
  noSecrets(current);
});

test('rejected replacement credentials preserve the previous verified account and never leak upstream details', async () => {
  assert.equal((await saveAssociation()).body.data?.accountActive, true); const before = saved()!;
  tokenReplies['fixture-replacement-client'] = { status: 401 };
  const rejected = await saveAssociation({ ...credentials, clientId: 'fixture-replacement-client', clientSecret: 'fixture-replacement-secret' });
  assert.equal(rejected.response.status, 401); assert.equal(rejected.body.ok, false); assert.equal(saved()!.secret_cipher, before.secret_cipher);
  assert.equal((await connection.associationConnectionStatus(admin)).accountActive, true);
  noSecrets(rejected.body);
});

test('association credentials remain Admin-only and same-origin while live directory reads use Trestle', async () => {
  assert.equal((await route.POST(post('save_connection', credentials))).status, 401);
  signedIn(memberUser); assert.equal((await route.POST(post('save_connection', credentials))).status, 403);
  signedIn(); assert.equal((await route.POST(post('save_connection', credentials, 'https://other.example.com'))).status, 403);
  assert.equal(calls.length, 0); assert.equal(count('integrations'), 0);
  await saveAssociation();
  const snapshot = await members.associationMemberSnapshot(admin, { q: 'Fixture', limit: 25 });
  assert.equal(snapshot.items[0].memberId, '000123'); assert.equal(snapshot.source.endpoint, apiUrl); assert.match(snapshot.source.name, /Trestle/);
  assert.equal(count('members'), 0); assert.equal(count('association_roster'), 0); noSecrets(snapshot);
});

test('the existing Admin MLS test action verifies the association Trestle account without requiring a personal connection', async () => {
  await saveAssociation(); calls = [];
  const result = await callLvrTool(adminUser, 'lvr_test_integration', { kind: 'mls' });
  const status = result.structuredContent as Awaited<ReturnType<typeof connection.associationConnectionStatus>>;
  assert.equal(status.accountActive, true); assert.equal(status.provider, 'trestle'); assert.equal(saved(admin.userId), undefined);
  assert.equal(calls.filter(call => call.url.href === tokenUrl).length, 1); noSecrets(result);
});

test('a pending member authenticates personal credentials as an agent without inventing MLS identity or elevated roles', async () => {
  const pending = await profileFor(memberUser); assert.equal(pending.role, 'pending'); assert.equal(pending.membershipStatus, 'pending');
  signedIn(memberUser);
  const access = await getAccessState(memberUser); assert.equal(access.canOpenDashboard, true); assert.equal(access.accessKind, 'setup');
  const workspace = await workspaceRoute.GET(); assert.equal(workspace.status, 200);
  assert.equal((await workspace.json() as ApiBody<Workspace>).data.profile.role, 'pending');
  for (const action of ['search_listings', 'get_marketplace', 'prepare_invitation']) {
    const protectedResponse = await workspaceRoute.POST(post(action, {}, origin, '/api/lvr'));
    assert.equal(protectedResponse.status, 403); assert.equal((await protectedResponse.json() as ApiBody<unknown>).error.code, 'membership_required');
  }
  assert.equal(calls.length, 0, 'Setup-only access cannot request provider data or protected member actions.');
  const active = await activeMember(); assert.equal(active.role, 'agent'); assert.equal(active.membershipStatus, 'active'); assert.equal(active.membershipMethod, 'credential');
  assert.equal((await getAccessState(memberUser)).accessKind, 'member'); assert.equal(count('dashboard_access'), 0, 'Credential activation does not fabricate an OTP receipt.');
  assert.equal(active.memberId, ''); assert.equal(active.licenseNumber, ''); assert.equal(active.brokerageId, '');
  assert.equal(count('members'), 0); assert.equal(count('member_bindings'), 0); assert.equal(saved(), undefined);
  assert.equal(calls.length, 1); assert.equal(calls[0].url.href, tokenUrl);
  await assert.rejects(() => connection.saveAssociationConnection(active, credentials), errorCode('forbidden'));
  noSecrets({ active, status: await connection.memberConnectionStatus(active) });
});

test('a rejected selected member credential cannot recover authority from a stale active roster binding', async () => {
  const active = await activeMember(), stamp = new Date().toISOString();
  sqlite.prepare('INSERT INTO members(member_id,email,display_name,phone,license_number,brokerage_id,role,active,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run('000123', memberUser.email, memberUser.displayName, '+17025550123', 'S.00123', 'OFFICE-1', 'agent', 1, stamp);
  const row = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('000123')!;
  sqlite.prepare('INSERT INTO member_bindings(owner_id,member_id,member_revision,verified_at) VALUES(?,?,?,?)').run(memberUser.userId, '000123', memberRevision(row), stamp);
  tokenReplies[memberCredentials.clientId] = { status: 401 };
  await assert.rejects(() => connection.checkMemberConnection(active));
  const rejected = await profileFor(memberUser); assert.equal(rejected.role, 'pending'); assert.equal(rejected.membershipStatus, 'suspended');
  await assert.rejects(() => requireMember(rejected), errorCode('membership_required'));
  assert.equal(sqlite.prepare('SELECT active FROM members WHERE member_id=?').get('000123')?.active, 1, 'The fixture has a stale active roster, but it grants no fallback authority.');
});

test('Las Vegas testing mode explicitly skips connection checking and reaches governance setup without credentials or invented account activity', async () => {
  runtime.env.LVR_ASSOCIATION_TEST_MODE = 'las-vegas';
  signedIn(memberUser);
  assert.equal((await route.POST(post('set_testing_mode', { enabled: true, market: 'las-vegas' }))).status, 403);
  signedIn();
  const statusResponse = await route.GET(), statusBody = await statusResponse.json() as ApiBody<Awaited<ReturnType<typeof connection.associationConnectionStatus>>>;
  assert.equal(statusBody.data.testingMode, true); assert.equal(statusBody.data.connectionTestSkipped, true);
  assert.equal(statusBody.data.accountActive, false); assert.equal(statusBody.data.connected, false); assert.equal(statusBody.data.ready, true);
  assert.equal(statusBody.data.status, 'testing'); assert.equal(statusBody.data.testMarket, 'las-vegas');
  assert.equal((await route.POST(post('set_testing_mode', { enabled: true, market: 'las-vegas' }))).status, 200);
  const pending = await profileFor(memberUser); assert.equal(pending.role, 'pending'); assert.equal(pending.membershipStatus, 'pending');
  assert.equal(count('members'), 0); assert.equal(count('member_bindings'), 0); assert.equal(count('integrations'), 0);
  const documents = await journey.getAssociationJourney(admin);
  assert.equal(documents.currentStage, 'documents'); assert.equal(documents.status, 'needs_documents');
  assert.equal(documents.stages.find(stage => stage.id === 'connect')?.status, 'complete');
  await governance.storeGovernanceDocument(admin, { filename: 'test-mode-rules.md', contentType: 'text/markdown', bytes: new TextEncoder().encode('Preserve the source brokerage attribution for all displayed records.') });
  await governance.saveGovernanceModel(admin, { apiKey: 'fixture-model-key', model: 'fixture-model' });
  const progressed = await journey.advanceAssociationJourney(admin, 'start');
  assert.equal(progressed.currentStage, 'prepare', JSON.stringify(progressed.issues));
  assert.equal(progressed.stages.find(stage => stage.id === 'connect')?.status, 'complete');
  assert.equal(count('governance_publications'), 0);
  await assert.rejects(() => connection.readAssociationDirectory(admin, 'members', {}));
  assert.equal(calls.length, 0, 'Skipping a setup check neither reads fabricated data nor invokes an unconfigured provider.');
  noSecrets({ statusBody, progressed });
});

test('authenticated vendor accounts are active while approval, unavailable capabilities, and fees remain separate execution checks', async () => {
  const review = await createVendor('Review MLS', 'vendor-review.example.com', { status: 'review', price: 1500 });
  vendorReplies['https://vendor-review.example.com'].tools = [];
  const tested = await connectVendor(adminUser, review.id, 'association');
  assert.equal(tested.active, true); assert.equal(tested.capabilitiesVerified, false);
  const configured = tested.state.items.find(item => item.vendor.id === review.id)!;
  assert.equal(configured.connection?.status, 'active'); assert.equal(configured.connection?.accountStatus, 'active');
  assert.equal(configured.connection?.capabilityStatus['listing.search']?.available, false);
  assert.equal(configured.vendor.status, 'review'); assert.equal(configured.connection?.billing.status, 'inactive');
  const notApproved = await marketplaceRequest(adminUser, 'set_listing_provider', { vendorId: review.id, scope: 'association' });
  assert.equal(notApproved.response.status, 403); assert.equal(notApproved.body.error.code, 'vendor_not_approved');

  const paid = await createVendor('Paid MLS', 'vendor-paid.example.com', { price: 1500 });
  assert.equal((await connectVendor(adminUser, paid.id, 'association')).active, true);
  const selected = await marketplaceRequest(adminUser, 'set_listing_provider', { vendorId: paid.id, scope: 'association' });
  assert.equal(selected.response.status, 200); calls = [];
  await assert.rejects(() => marketplace.readVendorListings(admin, { limit: 1 }, 'association'), errorCode('paid_activation_required'));
  assert.equal(calls.length, 0, 'Unpaid execution is blocked before provider data requests.');
  assert.equal((await marketplace.marketplaceState(admin, 'association')).items.find(item => item.vendor.id === paid.id)?.connection?.accountStatus, 'active');
});

test('an authenticated member must choose its own approved vendor before runtime listing reads; neither personal Trestle nor association selection is a fallback', async () => {
  const active = await activeMember(); publishPolicy();
  const vendor = await createVendor('Vendor One', 'vendor-one.example.com');
  await connectVendor(memberUser, vendor.id);
  await connectVendor(adminUser, vendor.id, 'association');
  assert.equal((await marketplaceRequest(adminUser, 'set_listing_provider', { vendorId: vendor.id, scope: 'association' })).response.status, 200);
  calls = [];
  await assert.rejects(() => searchListings(active, { limit: 1 }), errorCode('listing_vendor_required'));
  assert.equal(vendorCalls().length, 0); assert.ok(calls.every(call => call.url.href === tokenUrl));
  await assert.rejects(() => searchListings(admin, { limit: 1 }), errorCode('agent_connection_required'));
  const scopeDenied = await marketplaceRequest(memberUser, 'set_listing_provider', { vendorId: vendor.id, scope: 'association' });
  assert.equal(scopeDenied.response.status, 403); assert.equal(scopeDenied.body.error.code, 'forbidden');
  assert.equal(sqlite.prepare('SELECT vendor_id FROM vendor_listing_selections WHERE owner_id=?').get(memberUser.userId), undefined);
});

test('dashboard selection routes governed listing search only to the chosen vendor and missing display fields remain withheld', async () => {
  const active = await activeMember(); publishPolicy();
  const first = await createVendor('Vendor One', 'vendor-one.example.com'), second = await createVendor('Vendor Two', 'vendor-two.example.com');
  await connectVendor(memberUser, first.id); await connectVendor(memberUser, second.id);
  const selected = await marketplaceRequest(memberUser, 'set_listing_provider', { vendorId: first.id });
  assert.equal(selected.response.status, 200); assert.equal(selected.body.data.selectedListingVendorId, first.id); calls = [];
  const found = await searchListings(active, { city: 'Henderson', limit: 2 });
  assert.equal(found.listings.length, 1); assert.equal(found.listings[0].listingKey, 'vendor-one.example.com-listing');
  assert.ok(vendorCalls().length > 0); assert.ok(vendorCalls().every(call => call.url.hostname === 'vendor-one.example.com'));
  assert.ok(calls.every(call => call.url.href === tokenUrl || call.url.hostname === 'vendor-one.example.com'));
  const toolRequest = vendorCalls().map(call => JSON.parse(call.body)).find(value => value.method === 'tools/call');
  assert.equal(toolRequest.params.name, 'provider_listing_search');
  assert.deepEqual(toolRequest.params.arguments, { city: 'Henderson', limit: 2, status: 'Active' });

  vendorReplies['https://vendor-one.example.com'].records = [{ ListingKey: 'without-permission', StandardStatus: 'Active', ListPrice: 500000 }];
  calls = [];
  const withheld = await searchListings(active, { limit: 1 }); assert.equal(withheld.listings.length, 0); assert.equal(withheld.excludedCount, 1);
  assert.ok(vendorCalls().every(call => call.url.hostname === 'vendor-one.example.com'));
  assert.equal((await marketplace.marketplaceState(active)).items.find(item => item.vendor.id === first.id)?.connection?.accountStatus, 'active');
});

test('selected-vendor failure cannot silently switch to another configured vendor or a direct Trestle feed', async () => {
  const active = await activeMember(); publishPolicy();
  const first = await createVendor('Vendor One', 'vendor-one.example.com'), second = await createVendor('Vendor Two', 'vendor-two.example.com');
  await connectVendor(memberUser, first.id); await connectVendor(memberUser, second.id);
  assert.equal((await marketplaceRequest(memberUser, 'set_listing_provider', { vendorId: first.id })).response.status, 200);
  vendorReplies['https://vendor-one.example.com'].status = 503; calls = [];
  await assert.rejects(() => searchListings(active, { limit: 1 }));
  assert.ok(vendorCalls().length > 0); assert.ok(vendorCalls().every(call => call.url.hostname === 'vendor-one.example.com'));
  assert.ok(calls.every(call => call.url.href === tokenUrl || call.url.hostname === 'vendor-one.example.com'));
  assert.equal((await marketplace.selectedListingVendor(active))?.providerId, first.id);
});

test('the selected existing feed verifies registration in testing mode, and professional discovery requires a separate explicit opt-in', async () => {
  const registered = await registeredMemberThroughSelectedVendor();
  assert.equal(registered.role, 'agent'); assert.equal(registered.memberId, '000123'); assert.equal(registered.membershipStatus, 'active');
  assert.equal(count('member_bindings'), 1); assert.equal(count('dashboard_access'), 1); assert.equal(saved(), undefined);
  assert.ok(calls.every(call => call.url.hostname === 'directory-vendor.example.com' || call.url.hostname === 'api.sendgrid.com'), 'Registration uses the configured existing feed; no Trestle or HETIBANK credential is fabricated.');
  assert.equal((await memberMarketplace.searchRegisteredMembers(null, {})).total, 0);
  const hidden = (await callLvrTool(memberUser, 'lvr_get_member_visibility', {})).structuredContent as Awaited<ReturnType<typeof memberMarketplace.readMyVisibility>>;
  assert.equal(hidden.visible, false); assert.equal(hidden.eligible, true); assert.equal(hidden.requiresRegistration, false);
  const published = (await callLvrTool(memberUser, 'lvr_set_member_visibility', { visible: true })).structuredContent as Awaited<ReturnType<typeof memberMarketplace.readMyVisibility>>;
  assert.equal(published.visible, true);
  const buyer = await profileFor(buyerUser); assert.equal(buyer.membershipStatus, 'pending'); assert.equal(count('relationships'), 0);
  const found = (await callLvrTool(buyerUser, 'lvr_search_registered_members', { q: 'fixture', office: 'office-1', limit: 1 })).structuredContent as Awaited<ReturnType<typeof memberMarketplace.searchRegisteredMembers>>;
  assert.equal(found.total, 1); assert.equal(found.hasMore, false);
  assert.deepEqual(Object.keys(found.items[0]).sort(), ['displayName', 'licenseNumber', 'memberId', 'officeId', 'officeName', 'profileUrl', 'registrationVerifiedAt']);
  assert.equal(found.items[0].displayName, sourceMember.MemberFullName); assert.equal(found.items[0].memberId, '000123'); assert.equal(found.items[0].officeId, 'OFFICE-1');
  assert.equal(found.items[0].officeName, 'Fixture Realty');
  assert.equal(new URL(found.items[0].profileUrl).pathname, '/agents/000123');
  assert.equal((await memberMarketplace.searchRegisteredMembers(null, { office: 'fixture realty' })).total, 1);
  signedIn(buyerUser);
  const buyerSearch = await memberMarketplaceRoute.GET(new Request(origin + '/api/lvr/member-marketplace?office=Fixture%20Realty'));
  assert.equal(buyerSearch.status, 200); assert.equal((await buyerSearch.json() as ApiBody<Awaited<ReturnType<typeof memberMarketplace.searchRegisteredMembers>>>).data.total, 1);
  assert.equal((await memberMarketplace.searchRegisteredMembers(undefined, { office: 'another-office' })).total, 0);
  assert.equal((await memberMarketplace.searchRegisteredMembers(null, { q: '%%' })).total, 0, 'Wildcard input is treated literally.');
  const publicResult = JSON.stringify(found);
  for (const privateValue of [memberUser.email, memberUser.userId, sourceMember.MemberMobilePhone, 'fixture-vendor-', 'fixture-only-sendgrid-key']) assert.ok(!publicResult.includes(privateValue));
});

test('working personal credentials alone cannot publish an unregistered professional identity', async () => {
  const active = await activeMember(); calls = [];
  const state = await memberMarketplace.readMyVisibility(active);
  assert.equal(state.visible, false); assert.equal(state.eligible, false); assert.equal(state.requiresRegistration, true);
  await assert.rejects(() => callLvrTool(memberUser, 'lvr_set_member_visibility', { visible: true }), errorCode('member_registration_required'));
  assert.equal(count('member_directory_publications'), 0); assert.equal(calls.length, 0);
  assert.equal((await memberMarketplace.saveMemberVisibility(active, { visible: false })).visible, false);
});

test('changed or revoked registration disappears from discovery, and withdrawing visibility never needs provider access', async () => {
  await registeredMemberThroughSelectedVendor();
  assert.equal((await memberMarketplaceRoute.POST(visibilityPost(true))).status, 200);
  sqlite.prepare('UPDATE members SET active=0 WHERE member_id=?').run('000123');
  assert.equal((await memberMarketplace.searchRegisteredMembers(null, {})).total, 0);
  const revoked = await profileFor(memberUser); assert.notEqual(revoked.membershipStatus, 'active'); assert.equal((await getAccessState(memberUser)).accessKind, 'setup'); calls = [];
  const hiddenResponse = await memberMarketplaceRoute.POST(visibilityPost(false)); assert.equal(hiddenResponse.status, 200);
  const hidden = (await hiddenResponse.json() as ApiBody<Awaited<ReturnType<typeof memberMarketplace.readMyVisibility>>>).data;
  assert.equal(hidden.visible, false); assert.equal(hidden.requiresRegistration, true); assert.equal(calls.length, 0);
  assert.equal(sqlite.prepare('SELECT visible FROM member_directory_publications WHERE owner_id=?').get(memberUser.userId)?.visible, 0);
});

test('withdrawing visibility cancels publication while its live member verification is still in flight', async () => {
  const registered = await registeredMemberThroughSelectedVendor();
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const reached = new Promise<void>(resolve => { entered = resolve; });
  beforeExactMemberRead = async () => { beforeExactMemberRead = undefined; entered(); await waiting; };
  const publishing = memberMarketplace.saveMemberVisibility(registered, { visible: true });
  await reached;
  assert.equal((await memberMarketplace.saveMemberVisibility(registered, { visible: false })).visible, false);
  release();
  await assert.rejects(() => publishing, errorCode('visibility_changed'));
  assert.equal((await memberMarketplace.searchRegisteredMembers(null, {})).total, 0);
});
