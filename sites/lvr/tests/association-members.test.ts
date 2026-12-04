import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { after, afterEach, beforeEach, test } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as coreSchema from '../db/schema';
import * as memberSchema from '../db/association-members-schema';
import type { DirectoryMember } from '../lib/lvr/hetibank-directory';
import type { Profile } from '../lib/lvr/types';
import { memberRevision } from '../lib/lvr/member-record';
import { randomToken } from '../lib/lvr/security';

type Runtime = { env: Record<string, unknown>; headers: Headers; rows: DirectoryMember[]; connected: boolean; connectionMessage?: string; reads: number; exactReads: string[]; inputs: unknown[]; sends: Array<{ channel: string; to: string }>; failSend: boolean; failRead: boolean };
const runtime: Runtime = { env: {}, headers: new Headers(), rows: [], connected: true, reads: 0, exactReads: [], inputs: [], sends: [], failSend: false, failRead: false };
const globals = globalThis as unknown as { __LVR_ASSOCIATION_MEMBERS_TEST?: Runtime };
globals.__LVR_ASSOCIATION_MEMBERS_TEST = runtime;
const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: moduleUrl('export const env = globalThis.__LVR_ASSOCIATION_MEMBERS_TEST.env;'), shortCircuit: true };
  if (specifier === 'next/headers') return { url: moduleUrl('export async function headers() { return globalThis.__LVR_ASSOCIATION_MEMBERS_TEST.headers; }'), shortCircuit: true };
  if (specifier === 'next/navigation') return { url: moduleUrl('export function redirect(url) { throw new Error(url); }'), shortCircuit: true };
  if (specifier === './association-connection') return { url: moduleUrl(`
    export async function associationConnectionStatus() { const r=globalThis.__LVR_ASSOCIATION_MEMBERS_TEST; return {connected:r.connected,testingMode:false,endpoint:'https://api.cotality.com/trestle/odata',status:r.connected?'connected':'disconnected',...(r.connectionMessage?{message:r.connectionMessage}:{})}; }
    export async function readAssociationDirectory(p,kind,input) {
      const r=globalThis.__LVR_ASSOCIATION_MEMBERS_TEST; r.reads++; r.inputs.push(input);
      if(r.failRead)throw Object.assign(new Error('Fixture source unavailable'),{code:'source_unavailable'});
      const rows=input.q ? r.rows.filter(row=>row.displayName.toLowerCase().includes(input.q.toLowerCase())) : r.rows;
      return {items:rows.slice(input.offset,input.offset+input.limit),total:rows.length,offset:input.offset,limit:input.limit,hasMore:input.offset+input.limit<rows.length,source:'Association Trestle API',retrievedAt:'2026-11-25T12:00:00Z'};
    }
    export async function readAssociationMember(p,key) {
      const r=globalThis.__LVR_ASSOCIATION_MEMBERS_TEST; r.exactReads.push(key);
      if(!r.connected||r.failRead)throw Object.assign(new Error('Fixture source unavailable'),{code:'source_unavailable'});
      const row=r.rows.find(member=>member.key===key||member.memberId===key);
      if(!row)throw Object.assign(new Error('Fixture member missing'),{code:'member_not_found'});
      return row;
    }
    export async function readAssociationMemberForVerification(key) {return readAssociationMember(null,key);}
    export async function assertCurrentMemberCredentialAuthority() {throw new Error('This fixture uses verified association member identities, not personal Trestle credentials.');}
  `), shortCircuit: true };
  if (specifier === './providers' && context.parentURL?.includes('member-enrollment-invitations')) return { url: moduleUrl(`
    async function send(channel,input){ const r=globalThis.__LVR_ASSOCIATION_MEMBERS_TEST; r.sends.push({channel,to:input.to}); if(r.failSend)throw new Error('Fixture uncertain submission'); return {providerId:'fixture-'+r.sends.length}; }
    export async function sendEmail(config,input){return send('email',input)}
    export async function sendSmsInvitation(config,input){return send('sms',input)}
  `), shortCircuit: true };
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
const members = await import('../lib/lvr/association-members');
const invitations = await import('../lib/lvr/member-enrollment-invitations');
const route = await import('../app/api/lvr/association/members/route');
const admin: Profile = { userId: 'association-admin', email: 'owner@example.com', displayName: 'Association Admin', role: 'admin', memberId: '', licenseNumber: '', brokerageId: '', phone: '', phoneVerified: false, contactEmail: 'owner@example.com', contactEmailVerified: true, membershipStatus: 'pending', updatedAt: '2026-01-01T00:00:00Z' };
const origin = 'https://lvr.example.com';
const code = (expected: string) => (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === expected;
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
function fixture(index: number, extra: Partial<DirectoryMember> = {}): DirectoryMember {
  return { key: `source-${index}`, memberId: `MLS-${index}`, displayName: `Member ${index}`, email: `member${index}@example.com`, phone: `+1702555${String(index).padStart(4, '0')}`, licenseNumber: `S.${index}`, officeId: 'OFFICE-1', officeKey: 'office-key-1', officeName: 'Fixture Office', status: 'Active', memberType: 'Realtor', sourceUpdatedAt: '2026-01-01T00:00:00Z', sourceSyncedAt: '2026-01-02T00:00:00Z', ...extra };
}
beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  for (const table of Object.values({ ...coreSchema, ...memberSchema })) {
    const config = getTableConfig(table);
    const columns = config.columns.map(column => {
      const value = column.default;
      const def = value === undefined ? '' : typeof value === 'string' ? ` DEFAULT '${value.replaceAll("'", "''")}'` : ` DEFAULT ${String(value)}`;
      return `${quote(column.name)} ${column.getSQLType()}${column.primary ? ' PRIMARY KEY' : ''}${column.notNull ? ' NOT NULL' : ''}${def}`;
    });
    sqlite.exec(`CREATE TABLE ${quote(config.name)} (${columns.join(',')})`);
    for (const index of config.indexes) {
      const i = index.config;
      sqlite.exec(`CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${quote(i.name)} ON ${quote(config.name)} (${i.columns.map(column => quote((column as {name:string}).name)).join(',')})`);
    }
  }
  for (const key of Object.keys(runtime.env)) delete runtime.env[key];
  Object.assign(runtime.env, {
    DB: { prepare: (sql: string) => new Prepared(sql), batch: async (statements: Prepared[]) => {
      sqlite.exec('BEGIN IMMEDIATE');
      try { const results = statements.map(statement => statement.runSync()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    } },
    LVR_OWNER_EMAIL: admin.email, LVR_PUBLIC_URL: origin, LVR_VAULT_KEY: randomToken(32),
    TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`, TWILIO_AUTH_TOKEN: 'fixture-token', TWILIO_MESSAGING_SERVICE_SID: `MG${'b'.repeat(32)}`,
    SENDGRID_API_KEY: 'fixture-key', LVR_EMAIL_FROM: 'association@example.com',
  });
  runtime.headers = new Headers(); runtime.rows = [fixture(1), fixture(2)]; runtime.connected = true; runtime.connectionMessage = undefined; runtime.reads = 0; runtime.exactReads = []; runtime.inputs = []; runtime.sends = []; runtime.failSend = false; runtime.failRead = false;
});
afterEach(() => sqlite.close());
after(() => { hooks.deregister(); delete globals.__LVR_ASSOCIATION_MEMBERS_TEST; });
function registerMember(source: DirectoryMember) {
  sqlite.prepare('INSERT INTO members (member_id,email,display_name,phone,license_number,brokerage_id,role,active,updated_at) VALUES (?,?,?,?,?,?,?,1,?)')
    .run(source.memberId, source.email!, source.displayName, source.phone || '', source.licenseNumber!, source.officeId!, 'agent', '2026-01-01T00:00:00Z');
}
function bindMember(id: string) {
  const row = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get(id)!;
  sqlite.prepare('INSERT INTO member_bindings (owner_id,member_id,member_revision,verified_at) VALUES (?,?,?,?)').run(`account-${id}`, id, memberRevision(row), '2026-01-01T00:00:00Z');
}
function request(action: string, input?: unknown, requestOrigin = origin) {
  return new Request(`${origin}/api/lvr/association/members`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: requestOrigin }, body: JSON.stringify({ action, ...(input ? { input } : {}) }) });
}
function signedIn() { runtime.headers.set('oai-authenticated-user-id', admin.userId); runtime.headers.set('oai-authenticated-user-email', admin.email); }
function historicalSnapshot() {
  sqlite.prepare("INSERT INTO association_member_syncs (id,owner_id,status,started_at,updated_at,completed_at,total) VALUES ('historic','owner','completed','2026-01-01','2026-01-01','2026-01-01',1)").run();
  sqlite.prepare("INSERT INTO association_roster (id,sync_id,source_key,source_offset,member_id,display_name) VALUES ('historic-row','historic','old-key',0,'OLD-MEMBER','Old Member')").run();
}
const countRows = (table: string) => sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n;

test('association endpoints require owner and same-origin before source reads or sends', async () => {
  assert.equal((await route.GET(new Request(`${origin}/api/lvr/association/members`))).status, 401);
  assert.equal((await route.POST(request('prepare_invitation'))).status, 401);
  runtime.headers.set('oai-authenticated-user-id', 'other'); runtime.headers.set('oai-authenticated-user-email', 'other@example.com');
  assert.equal((await route.GET(new Request(`${origin}/api/lvr/association/members`))).status, 403);
  signedIn();
  assert.equal((await route.POST(request('prepare_invitation', undefined, 'https://foreign.example.com'))).status, 403);
  assert.equal(runtime.reads, 0); assert.equal(runtime.exactReads.length, 0); assert.equal(runtime.sends.length, 0);
});

test('disconnected state returns no records or historic snapshot fallback', async () => {
  historicalSnapshot(); runtime.connected = false;
  const result = await members.associationMemberSnapshot(admin);
  assert.deepEqual(result.connection, { connected: false, status: 'disconnected' });
  assert.equal(result.summary.totalMembers, null); assert.equal(result.summary.scope, 'page');
  assert.equal(result.items.length, 0); assert.equal(result.pageSize, 0); assert.equal(result.hasMore, false);
  assert.equal(runtime.reads, 0); assert.equal(countRows('association_roster'), 1);
});

test('a view fetches only the requested live page and persists no members or source roster', async () => {
  historicalSnapshot(); runtime.rows = Array.from({ length: 57 }, (_, i) => fixture(i + 1));
  runtime.connectionMessage = 'An earlier request could not reach the source.';
  const result = await members.associationMemberSnapshot(admin, { offset: 25, limit: 25 });
  assert.equal(Object.hasOwn(result.connection, 'message'), false);
  assert.equal(result.items[0].memberId, 'MLS-26'); assert.equal(result.items.length, 25);
  assert.equal(result.pageSize, 25); assert.equal(result.total, 57); assert.equal(result.hasMore, true);
  assert.deepEqual(result.summary, { totalMembers: 57, signedUp: 0, notSignedUp: 25, needsVerification: 0, scope: 'page' });
  assert.deepEqual(runtime.inputs, [{ offset: 25, limit: 25 }]); assert.equal(runtime.reads, 1);
  assert.equal(countRows('members'), 0); assert.equal(countRows('association_roster'), 1); assert.equal(countRows('association_member_syncs'), 1);
});

test('page adoption categories are distinct and reflect fresh source identity without modifying auth records', async () => {
  runtime.rows = [fixture(1), fixture(2), fixture(3)];
  registerMember(runtime.rows[0]); registerMember(runtime.rows[1]); bindMember('MLS-1'); bindMember('MLS-2');
  runtime.rows[1] = fixture(2, { email: 'changed@example.com' });
  const result = await members.associationMemberSnapshot(admin);
  assert.deepEqual(result.summary, { totalMembers: 3, signedUp: 1, notSignedUp: 1, needsVerification: 1, scope: 'page' });
  assert.deepEqual(result.items.map(row => row.signupStatus), ['signed_up', 'needs_verification', 'not_signed_up']);
  assert.equal(sqlite.prepare('SELECT email FROM members WHERE member_id=?').get('MLS-2')?.email, 'member2@example.com');
  assert.equal(countRows('dashboard_access'), 0); assert.equal(countRows('association_roster'), 0);
});

test('status filtering applies only within the source page and preserves upstream pagination', async () => {
  runtime.rows = Array.from({ length: 57 }, (_, i) => fixture(i + 1));
  registerMember(runtime.rows[26]); bindMember('MLS-27');
  const first = await members.associationMemberSnapshot(admin, { status: 'signed_up', limit: 25 });
  assert.equal(first.items.length, 0); assert.equal(first.total, 57); assert.equal(first.pageSize, 25); assert.equal(first.hasMore, true);
  const second = await members.associationMemberSnapshot(admin, { status: 'signed_up', limit: 25, offset: 25 });
  assert.deepEqual(second.items.map(row => row.memberId), ['MLS-27']);
  assert.equal(second.summary.signedUp, 1); assert.equal(second.summary.notSignedUp, 24); assert.equal(second.hasMore, true);
  assert.equal(runtime.reads, 2); assert.equal(countRows('members'), 1);
});

test('name search rejects one character and forwards only supported bounded source arguments', async () => {
  await assert.rejects(() => members.associationMemberSnapshot(admin, { q: 'x' }));
  await assert.rejects(() => members.associationMemberSnapshot(admin, { q: 'bad\u0000' }));
  await assert.rejects(() => members.associationMemberSnapshot(admin, { limit: 51 }));
  assert.equal(runtime.reads, 0);
  const result = await members.associationMemberSnapshot(admin, { q: '  Member 1  ', status: 'not_signed_up' });
  assert.equal(result.items.length, 1); assert.deepEqual(runtime.inputs, [{ q: 'Member 1', offset: 0, limit: 25 }]);
  runtime.rows[0] = fixture(1, { displayName: 'Updated Person' });
  assert.equal((await members.associationMemberSnapshot(admin, { q: 'Member 1' })).items.length, 0);
});

test('source read failure never returns stale historical records', async () => {
  historicalSnapshot(); runtime.failRead = true;
  await assert.rejects(() => members.associationMemberSnapshot(admin), code('source_unavailable'));
  assert.equal(countRows('association_roster'), 1); assert.equal(countRows('members'), 0);
});

test('retired bulk sync routes return 410 without deleting history or reading the source', async () => {
  historicalSnapshot(); signedIn();
  for (const action of ['start_sync', 'advance_sync']) {
    const response = await route.POST(request(action, { syncId: 'historic' }));
    assert.equal(response.status, 410); assert.equal((await response.json() as { error: { code: string } }).error.code, 'member_sync_retired');
  }
  assert.equal(runtime.reads, 0); assert.equal(countRows('association_roster'), 1); assert.equal(countRows('association_member_syncs'), 1);
});

test('preview resolves one exact member and creates no bulk roster or messages', async () => {
  runtime.rows = Array.from({ length: 57 }, (_, i) => fixture(i + 1));
  await assert.rejects(() => invitations.prepareMemberEnrollmentInvitation(admin, { memberKey: 'source-1', channel: 'email', to: 'wrong@example.com' }));
  assert.equal(runtime.exactReads.length, 0);
  const draft = await invitations.prepareMemberEnrollmentInvitation(admin, { memberKey: 'source-1', channel: 'email' });
  assert.equal(draft.invitation.to, 'member1@example.com'); assert.match(draft.invitation.text, /verification is required/);
  assert.deepEqual(runtime.exactReads, ['source-1']); assert.equal(runtime.reads, 0); assert.equal(runtime.sends.length, 0);
  assert.equal(countRows('members'), 1); assert.equal(countRows('association_roster'), 0); assert.equal(countRows('member_bindings'), 0);
});

test('send requires confirmation, rechecks source and preserves idempotent receipts', async () => {
  const draft = await invitations.prepareMemberEnrollmentInvitation(admin, { memberKey: 'source-1', channel: 'email' });
  await assert.rejects(() => invitations.sendMemberEnrollmentInvitation(admin, { invitationId: draft.invitation.id, confirmed: false }));
  assert.equal(runtime.exactReads.length, 1);
  const sent = await invitations.sendMemberEnrollmentInvitation(admin, { invitationId: draft.invitation.id, confirmed: true });
  assert.equal(sent.status, 'submitted'); assert.equal(runtime.exactReads.length, 2);
  await invitations.sendMemberEnrollmentInvitation(admin, { invitationId: draft.invitation.id, confirmed: true });
  assert.deepEqual(runtime.sends, [{ channel: 'email', to: 'member1@example.com' }]); assert.equal(runtime.exactReads.length, 2);
});

test('source contact changes invalidate an invitation before any send', async () => {
  const draft = await invitations.prepareMemberEnrollmentInvitation(admin, { memberKey: 'source-1', channel: 'email' });
  runtime.rows[0] = fixture(1, { email: 'changed@example.com' });
  await assert.rejects(() => invitations.sendMemberEnrollmentInvitation(admin, { invitationId: draft.invitation.id, confirmed: true }), code('member_contact_changed'));
  assert.equal(runtime.sends.length, 0); assert.equal(runtime.exactReads.length, 2);
});

test('inactive source and disconnected provider cannot reuse a previously eligible identity', async () => {
  const draft = await invitations.prepareMemberEnrollmentInvitation(admin, { memberKey: 'source-1', channel: 'sms' });
  runtime.rows[0] = fixture(1, { status: 'Inactive' });
  await assert.rejects(() => invitations.sendMemberEnrollmentInvitation(admin, { invitationId: draft.invitation.id, confirmed: true }), code('source_member_ineligible'));
  assert.equal(sqlite.prepare('SELECT active FROM members WHERE member_id=?').get('MLS-1')?.active, 0);
  runtime.connected = false;
  await assert.rejects(() => invitations.prepareMemberEnrollmentInvitation(admin, { memberKey: 'source-2', channel: 'email' }), code('source_unavailable'));
  assert.equal(runtime.sends.length, 0);
});

test('known contact conflicts stop individual provisioning without claiming global source uniqueness', async () => {
  registerMember(fixture(2));
  runtime.rows[0] = fixture(1, { email: 'member2@example.com' });
  await assert.rejects(() => invitations.prepareMemberEnrollmentInvitation(admin, { memberKey: 'source-1', channel: 'email' }), code('member_contact_conflict'));
  assert.equal(countRows('members'), 1); assert.equal(runtime.sends.length, 0);
  const result = await members.associationMemberSnapshot(admin);
  assert.equal(result.items[0].canInviteEmail, false);
});

test('uncertain message submission is recorded and never automatically retried', async () => {
  const draft = await invitations.prepareMemberEnrollmentInvitation(admin, { memberKey: 'source-1', channel: 'sms' });
  runtime.failSend = true;
  await assert.rejects(() => invitations.sendMemberEnrollmentInvitation(admin, { invitationId: draft.invitation.id, confirmed: true }));
  runtime.failSend = false;
  const retry = await invitations.sendMemberEnrollmentInvitation(admin, { invitationId: draft.invitation.id, confirmed: true });
  assert.equal(retry.status, 'submission_unknown'); assert.equal(retry.submitted, false); assert.equal(runtime.sends.length, 1);
});


test('an existing signup whose local identity is missing is marked for verification', async () => {
  registerMember(runtime.rows[0]); bindMember('MLS-1');
  sqlite.prepare('DELETE FROM members WHERE member_id=?').run('MLS-1');
  const result=await members.associationMemberSnapshot(admin);
  assert.equal(result.items[0].signupStatus,'needs_verification');
  assert.equal(result.summary.needsVerification,1); assert.equal(result.summary.signedUp,0);
});

test('a known shared phone blocks SMS while preserving unique-email invitations and verification status', async () => {
  registerMember(fixture(2));
  runtime.rows[0] = fixture(1, { phone: fixture(2).phone });
  const draft = await invitations.prepareMemberEnrollmentInvitation(admin, { memberKey: 'source-1', channel: 'email' });
  assert.equal(draft.invitation.to, 'member1@example.com');
  assert.equal(sqlite.prepare('SELECT phone FROM members WHERE member_id=?').get('MLS-1')?.phone, '');
  bindMember('MLS-1');
  const result = await members.associationMemberSnapshot(admin);
  assert.equal(result.items[0].eligible, true); assert.equal(result.items[0].canInviteEmail, true);
  assert.equal(result.items[0].canInviteSms, false); assert.equal(result.items[0].signupStatus, 'signed_up');
  await assert.rejects(() => invitations.prepareMemberEnrollmentInvitation(admin, { memberKey: 'source-1', channel: 'sms' }), code('member_contact_unavailable'));
  assert.equal(runtime.sends.length, 0);
});
