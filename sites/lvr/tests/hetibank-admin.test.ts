import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { beforeEach, afterEach, after, test } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../db/schema';
import { openSecret, randomToken, sealSecret } from '../lib/lvr/security';
import type { Profile } from '../lib/lvr/types';

const runtime: { env: Record<string, unknown>; headers: Headers } = { env: {}, headers: new Headers() };
const globals = globalThis as unknown as { __LVR_HETIBANK_ADMIN_TEST?: typeof runtime };
globals.__LVR_HETIBANK_ADMIN_TEST = runtime;
const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: moduleUrl('export const env = globalThis.__LVR_HETIBANK_ADMIN_TEST.env;'), shortCircuit: true };
  if (specifier === 'next/headers') return { url: moduleUrl('export async function headers() { return globalThis.__LVR_HETIBANK_ADMIN_TEST.headers; }'), shortCircuit: true };
  if (specifier === 'next/navigation') return { url: moduleUrl('export function redirect(url) { throw new Error(`Unexpected redirect ${url}`); }'), shortCircuit: true };
  return next(specifier, context);
} });

let sqlite: DatabaseSync;
class Prepared {
  private values: SQLInputValue[] = [];
  constructor(private sql: string) {}
  bind(...args: unknown[]) { this.values = args as SQLInputValue[]; return this; }
  async first<T>(column?: string): Promise<T | null> { const row = sqlite.prepare(this.sql).get(...this.values); return row ? (column ? row[column] : { ...row }) as T : null; }
  async all<T>() { return { results: sqlite.prepare(this.sql).all(...this.values).map(row => ({ ...row })) as T[] }; }
  runSync() { const result = sqlite.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } }; }
  async run() { return this.runSync(); }
}
const adminApi = await import('../lib/lvr/hetibank-admin');
const route = await import('../app/api/lvr/hetibank/route');
const callbackRoute = await import('../app/api/lvr/hetibank/callback/route');
const startRoute = await import('../app/api/lvr/hetibank/start/route');
const metadataRoute = await import('../app/api/lvr/hetibank/client-metadata/route');
const { HETIBANK_PLATFORM_ENDPOINT: endpoint } = await import('../lib/lvr/hetibank-platform');
const origin = 'https://lvr.example.com';
const fixtureKey = 'hbk_fixture_admin_platform_only';
const admin: Profile = { userId: 'admin-account', email: 'owner@example.com', displayName: 'Fixture Admin', role: 'admin', memberId: '', licenseNumber: '', brokerageId: '', phone: '', phoneVerified: false, contactEmail: 'owner@example.com', contactEmailVerified: true, membershipStatus: 'pending', updatedAt: '2026-01-01T00:00:00.000Z' };
const code = (expected: string) => (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === expected;
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
const asJson = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
let originalFetch: typeof fetch;
let requests: URL[];
let exactMember: Record<string, unknown>;
let requestHook: ((url: URL) => Promise<Response | void>) | undefined;

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  for (const table of Object.values(schema)) {
    const c = getTableConfig(table);
    const columns = c.columns.map(column => {
      const def = column.default === undefined ? '' : typeof column.default === 'string' ? ` DEFAULT '${column.default.replaceAll("'", "''")}'` : ` DEFAULT ${String(column.default)}`;
      return `${quote(column.name)} ${column.getSQLType()}${column.primary ? ' PRIMARY KEY' : ''}${column.notNull ? ' NOT NULL' : ''}${def}`;
    });
    sqlite.exec(`CREATE TABLE ${quote(c.name)} (${columns.join(',')})`);
    for (const index of c.indexes) {
      const i = index.config;
      sqlite.exec(`CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${quote(i.name)} ON ${quote(c.name)} (${i.columns.map(column => quote((column as { name: string }).name)).join(',')})`);
    }
  }
  for (const key of Object.keys(runtime.env)) delete runtime.env[key];
  Object.assign(runtime.env, {
    DB: { prepare: (sql: string) => new Prepared(sql), batch: async (statements: Prepared[]) => {
      sqlite.exec('BEGIN IMMEDIATE');
      try { const result=statements.map(statement=>statement.runSync()); sqlite.exec('COMMIT'); return result; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    } },
    LVR_OWNER_EMAIL: admin.email, LVR_PUBLIC_URL: origin, LVR_VAULT_KEY: randomToken(32),
  });
  runtime.headers = new Headers(); requests = []; requestHook = undefined;
  exactMember = { member_key: 'source-123', member_mls_id: '000123', member_full_name: 'Fixture Member', member_status: 'Active', member_email: 'member@example.com', member_state_license: 'S.00123', office_mls_id: 'OFFICE-1' };
  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(url);
    assert.equal(init?.redirect, 'manual');
    assert.equal(init?.method, 'GET');
    assert.equal(new Headers(init?.headers).get('X-API-Key'), fixtureKey);
    assert.equal(url.origin + url.pathname.split('/').slice(0, 4).join('/'), endpoint);
    const override=await requestHook?.(url);
    if(override)return override;
    if (url.pathname === '/api/v1/mls/members/000123' || url.pathname === '/api/v1/mls/members/source-123') return asJson({ data: exactMember });
    const limit = Number(url.searchParams.get('limit')), offset = Number(url.searchParams.get('offset'));
    if (url.pathname === '/api/v1/mls/members' || url.pathname === '/api/v1/mls/offices') return asJson({ data: [], total: 0, limit, offset });
    if (url.pathname === '/api/v1/mls/properties') {
      assert.equal(url.searchParams.get('status'), 'Active');
      return asJson({ data: [], next_cursor: null });
    }
    throw new Error('Unexpected provider request');
  };
});
afterEach(() => { globalThis.fetch = originalFetch; sqlite.close(); });
after(() => { hooks.deregister(); delete globals.__LVR_HETIBANK_ADMIN_TEST; });
function signedIn(email = admin.email, id = admin.userId) { runtime.headers.set('oai-authenticated-user-id', id); runtime.headers.set('oai-authenticated-user-email', email); }
function post(action: string, requestOrigin = origin) { return new Request(`${origin}/api/lvr/hetibank`, { method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, input: { apiKey: fixtureKey } }) }); }
function saved() { return sqlite.prepare("SELECT * FROM integrations WHERE owner_id='association' AND kind='mls'").get(); }
async function connect() { return adminApi.saveHetibankPlatformConnection(admin, { apiKey: fixtureKey }); }
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function legacy() {
  const cipher = await sealSecret('fixture-person-oauth-token', String(runtime.env.LVR_VAULT_KEY));
  sqlite.prepare('INSERT INTO integrations(id,owner_id,kind,endpoint,secret_cipher,enabled,status,updated_at) VALUES(?,?,?,?,?,1,?,?)').run('legacy-person',admin.userId,'hetibank_admin_oauth','https://mcp.hetibank.com',cipher,'connected',admin.updatedAt);
  return cipher;
}

for (const role of ['pending', 'consumer', 'agent', 'broker'] as const) test(`${role} cannot call any Admin connection operation`, async () => {
  const unauthorized = { ...admin, role };
  for (const action of [
    () => adminApi.hetibankStatus(unauthorized), () => adminApi.saveHetibankPlatformConnection(unauthorized, { apiKey: fixtureKey }),
    () => adminApi.checkHetibankConnection(unauthorized), () => adminApi.readHetibankDirectory(unauthorized, 'members', {}),
    () => adminApi.disconnectHetibank(unauthorized), () => adminApi.readHetibankMember(unauthorized, '000123'),
  ]) await assert.rejects(action, code('forbidden'));
  assert.equal(requests.length, 0);
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM integrations').get()?.count, 0);
});

test('retired HETIBANK route cannot configure or read any provider connection', async () => {
  const actions = ['save_connection', 'connect', 'disconnect', 'check_connection', 'search_members', 'search_offices'];
  assert.equal((await route.GET()).status, 410);
  for(const identity of [null,'unprivileged@example.com',admin.email]) {
    if(identity)signedIn(identity,identity===admin.email?admin.userId:'unprivileged');
    for(const action of actions) {
      const response=await route.POST(post(action));
      assert.equal(response.status,410);
      assert.match(await response.text(),/association-connection/);
    }
  }
  assert.equal(requests.length,0);
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM integrations').get()?.count,0);
});

test('legacy standalone provider storage still encrypts credentials and never logs plaintext', async () => {
  const body=await connect();
  assert.equal(body.ready,true);
  assert.equal(body.connectionType,'platform');
  assert.ok(!JSON.stringify(body).includes(fixtureKey));
  assert.equal(await openSecret(String(saved()!.secret_cipher),String(runtime.env.LVR_VAULT_KEY)),fixtureKey);
  assert.ok(!JSON.stringify(sqlite.prepare('SELECT * FROM audit_events').all()).includes(fixtureKey));
});

test('legacy personal authorization is diagnosed and is never used as a directory fallback', async () => {
  const cipher = await legacy();
  const status = await adminApi.hetibankStatus(admin);
  assert.equal(status.status, 'wrong_connection_type');
  assert.equal(status.ready, false);
  assert.equal(status.connected, false);
  await assert.rejects(() => adminApi.readAssociationMemberForVerification('000123'), code('association_connection_required'));
  await assert.rejects(() => adminApi.readHetibankDirectory(admin,'members',{}), code('association_connection_required'));
  assert.equal(requests.length, 0);
  await connect();
  await adminApi.disconnectHetibank(admin);
  assert.equal(saved()!.secret_cipher, '');
  assert.equal(saved()!.enabled, 0);
  assert.equal(sqlite.prepare("SELECT secret_cipher FROM integrations WHERE id='legacy-person'").get()!.secret_cipher,cipher);
  assert.equal((await adminApi.hetibankStatus(admin)).ready,false);
});

test('retired OAuth start and callback ignore forged returns, codes and replay without any provider exchange', async () => {
  signedIn();
  for (const path of ['/api/lvr/hetibank/start','/api/lvr/hetibank/callback']) {
    for (let repeat=0;repeat<2;repeat++) {
      const url = `${origin}${path}?return_to=https://untrusted.example.com&state=forged&code=secret-code&error_description=provider-secret`;
      const response = await (path.endsWith('start') ? startRoute : callbackRoute).GET(new Request(url));
      assert.equal(response.status,303);
      assert.equal(response.headers.get('Location'),`${origin}/admin/members?hetibank_oauth=wrong_connection_type`);
      assert.match(response.headers.get('set-cookie')!,/Max-Age=0/);
    }
  }
  assert.equal((await route.POST(post('connect'))).status,410);
  assert.equal(metadataRoute.GET().status,410);
  assert.equal(requests.length,0);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM operations').get()!.n,0);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM integrations').get()!.n,0);
});

test('retired OAuth links route signed-out visitors to LVR sign-in and preserve the Admin gate', async () => {
  const anonymous = await startRoute.GET(new Request(origin+'/api/lvr/hetibank/start'));
  assert.equal(anonymous.status,303);
  assert.ok(anonymous.headers.get('location')!.includes('return_to=%2Fadmin%2Fmembers'));
  signedIn('agent@example.com','agent-user');
  assert.equal((await startRoute.GET(new Request(origin+'/api/lvr/hetibank/start'))).headers.get('Location'),origin+'/admin/members?hetibank_oauth=access_denied');
  assert.equal((await callbackRoute.GET(new Request(origin+'/api/lvr/hetibank/callback?code=ignored'))).headers.get('Location'),origin+'/admin/members?hetibank_oauth=access_denied');
  assert.equal(requests.length,0);
});

test('exact membership verification uses the canonical key and rejects a source-key alias for another MLS ID', async () => {
  await connect(); requests=[];
  assert.equal((await adminApi.readAssociationMemberForVerification('000123')).memberId,'000123');
  assert.deepEqual(requests.map(url=>url.pathname),['/api/v1/mls/members/000123']);
  await assert.rejects(()=>adminApi.readAssociationMemberForVerification('source-123'),code('source_member_mismatch'));
  assert.equal((await adminApi.hetibankStatus(admin)).ready,true,'A rejected member claim must not poison the shared connection.');
});

test('disconnect during verification prevents a late replacement from resurrecting the saved connection', async () => {
  await connect();
  const entered=deferred(),release=deferred();
  requestHook=async url=>{if(url.pathname==='/api/v1/mls/members'){entered.resolve();await release.promise;}};
  const replacement=connect();
  await entered.promise;
  await adminApi.disconnectHetibank(admin);
  release.resolve();
  await assert.rejects(()=>replacement,code('association_connection_changed'));
  assert.equal(saved()!.secret_cipher,'');
  assert.equal(saved()!.enabled,0);
});

test('disconnect during exact member read prevents returning a result authorized by an obsolete connection', async () => {
  await connect();
  const entered=deferred(),release=deferred();
  requestHook=async url=>{if(url.pathname.endsWith('/members/000123')){entered.resolve();await release.promise;}};
  const member=adminApi.readAssociationMemberForVerification('000123');
  await entered.promise;
  await adminApi.disconnectHetibank(admin);
  release.resolve();
  await assert.rejects(()=>member,code('association_connection_changed'));
});

test('verified save can repair a legacy association row with a null credential', async () => {
  // Older stored schemas may allow NULL; the current schema defaults to ''.
  sqlite.exec('CREATE TABLE legacy_integrations AS SELECT * FROM integrations');
  sqlite.exec('DROP TABLE integrations');
  sqlite.exec('ALTER TABLE legacy_integrations RENAME TO integrations');
  sqlite.prepare('INSERT INTO integrations(id,owner_id,kind,secret_cipher,updated_at) VALUES(?,?,?,?,?)').run('old-association','association','mls',null,admin.updatedAt);
  const status=await connect();
  assert.equal(status.ready,true);
  assert.equal(saved()!.id,'old-association');
  assert.equal(await openSecret(String(saved()!.secret_cipher),String(runtime.env.LVR_VAULT_KEY)),fixtureKey);
});

function publishingJourney() {
  sqlite.prepare('INSERT INTO association_journeys(id,owner_id,input_hash,status,stage,lease_token,lease_until,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('association',admin.userId,'verified-stable-input','running','publish','pending-publication',new Date(Date.now()+60000).toISOString(),admin.updatedAt,admin.updatedAt);
}

test('a late successful check cannot erase a newer authorization failure on the same key', async () => {
  await connect(); publishingJourney();
  const entered=deferred(),release=deferred(); let denyOffices=false;
  requestHook=async url=>{
    if(url.pathname==='/api/v1/mls/members'){entered.resolve();await release.promise;}
    if(url.pathname==='/api/v1/mls/offices'&&denyOffices)return new Response('{}',{status:403});
  };
  const pending=adminApi.checkHetibankConnection(admin);
  await entered.promise;
  denyOffices=true;
  await assert.rejects(()=>adminApi.readHetibankDirectory(admin,'offices',{}),code('HETIBANK_ACCESS_DENIED'));
  const diagnostic=saved()!.last_error;
  const cancelled=sqlite.prepare('SELECT * FROM association_journeys').get()!;
  assert.equal(cancelled.lease_token,null);
  assert.equal(cancelled.input_hash,'verified-stable-input','A failed check cancels publication without discarding stable progress.');
  release.resolve();
  await assert.rejects(()=>pending,code('association_connection_changed'));
  assert.equal(saved()!.last_error,diagnostic);
  assert.equal((await adminApi.hetibankStatus(admin)).ready,false);
});

test('successful replacement and disconnect atomically invalidate the old publication lease and input', async () => {
  await connect(); publishingJourney();
  await connect();
  let row=sqlite.prepare('SELECT * FROM association_journeys').get()!;
  assert.equal(row.lease_token,null);assert.equal(row.input_hash,'');
  sqlite.prepare('UPDATE association_journeys SET input_hash=?,lease_token=?').run('new-verified-input','another-publication');
  await adminApi.disconnectHetibank(admin);
  row=sqlite.prepare('SELECT * FROM association_journeys').get()!;
  assert.equal(row.lease_token,null);assert.equal(row.input_hash,'');
  assert.equal(saved()!.secret_cipher,'');assert.equal(saved()!.enabled,0);
});

test('disconnect also cancels a first save that has not stored credentials yet', async () => {
  const entered=deferred(),release=deferred();
  requestHook=async url=>{if(url.pathname==='/api/v1/mls/members'){entered.resolve();await release.promise;}};
  const pending=connect();
  await entered.promise;
  await adminApi.disconnectHetibank(admin);
  release.resolve();
  await assert.rejects(()=>pending,code('association_connection_changed'));
  assert.equal((await adminApi.hetibankStatus(admin)).connected,false);
  assert.equal(saved()!.secret_cipher,'');
});
