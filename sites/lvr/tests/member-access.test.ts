import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { beforeEach, afterEach, test } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../db/schema';
import { randomToken } from '../lib/lvr/security';
import type { DirectoryMember } from '../lib/lvr/hetibank-directory';

// This test-only runtime uses real SQLite and intercepts all delivery requests.
const runtime: Record<string, unknown> = {};
(globalThis as unknown as { __LVR_ACCESS_TEST_ENV: Record<string, unknown> }).__LVR_ACCESS_TEST_ENV = runtime;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env = globalThis.__LVR_ACCESS_TEST_ENV', shortCircuit: true };
    if (specifier === './association-connection') return { url: `data:text/javascript,${encodeURIComponent(`
      export async function readAssociationMemberForVerification(memberId) {
        const r = globalThis.__LVR_ACCESS_TEST_ENV; r.sourceReads++;
        if (r.sourceUnavailable) throw new Error('The association source connection is unavailable.');
        if (r.sourceFailureCode) throw Object.assign(new Error('An opaque tool failure'), { code: r.sourceFailureCode });
        const member = r.sourceMembers.get(memberId);
        if (!member) throw Object.assign(new Error('The source could not verify this membership.'), { code: 'TRESTLE_MEMBER_NOT_FOUND', status: 404 });
        return structuredClone(member);
      }
      export async function assertCurrentMemberCredentialAuthority() { throw new Error('Personal credentials are outside this registration fixture.'); }
    `)}`, shortCircuit: true };
    return next(specifier, context);
  },
});

let sqlite: DatabaseSync;
class Prepared {
  private values: SQLInputValue[] = [];
  constructor(private sql: string) {}
  bind(...args: unknown[]) { this.values = args as SQLInputValue[]; return this; }
  async first<T>(column?: string): Promise<T | null> {
    const row = sqlite.prepare(this.sql).get(...this.values);
    return row ? (column ? row[column] : { ...row }) as T : null;
  }
  async all<T>() { return { results: sqlite.prepare(this.sql).all(...this.values).map(r => ({ ...r })) as T[] }; }
  runSync() { const r = sqlite.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
  async run() { return this.runSync(); }
}

const originalFetch = globalThis.fetch;
const quote = (v: string) => `"${v.replaceAll('"', '""')}"`;
const user = (name: string, email = `${name}@example.com`) => ({ userId: name, email, displayName: name, fullName: name });
const actor = user('account-a', 'different-chatgpt-email@example.com');
const other = user('account-b');
const owner = user('owner');
const registeredEmail = 'member@example.com';
const registeredPhone = '+17025550123';
const memberId = 'LVR-1001';
let delivered: Array<{ channel: 'email' | 'phone'; target: string; code: string }> = [];
let providerCalls = 0;
let failDelivery = false;
let verificationHook: (() => void | Promise<void>) | null = null;

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  for (const table of Object.values(schema)) {
    const config = getTableConfig(table);
    const columns = config.columns.map(c => {
      const def = c.default === undefined ? '' : typeof c.default === 'string' ? ` DEFAULT '${c.default.replaceAll("'", "''")}'` : ` DEFAULT ${String(c.default)}`;
      return `${quote(c.name)} ${c.getSQLType()}${c.primary ? ' PRIMARY KEY' : ''}${c.notNull ? ' NOT NULL' : ''}${def}`;
    });
    sqlite.exec(`CREATE TABLE ${quote(config.name)} (${columns.join(',')})`);
    for (const index of config.indexes) {
      const i = index.config;
      sqlite.exec(`CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${quote(i.name)} ON ${quote(config.name)} (${i.columns.map(c => quote((c as { name: string }).name)).join(',')})`);
    }
  }
  for (const key of Object.keys(runtime)) delete runtime[key];
  Object.assign(runtime, {
    DB: {
      prepare: (sql: string) => new Prepared(sql),
      batch: async (statements: Prepared[]) => {
        sqlite.exec('BEGIN IMMEDIATE');
        try { const results = statements.map(s => s.runSync()); sqlite.exec('COMMIT'); return results; }
        catch (e) { sqlite.exec('ROLLBACK'); throw e; }
      },
    },
    LVR_OWNER_EMAIL: owner.email, LVR_VAULT_KEY: randomToken(32), LVR_PUBLIC_URL: 'https://lvr.example.com',
    SENDGRID_API_KEY: 'test-only-email-key', LVR_EMAIL_FROM: 'sender@example.com',
    TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`, TWILIO_AUTH_TOKEN: 'test-only-phone-secret', TWILIO_VERIFY_SERVICE_SID: `VA${'b'.repeat(32)}`,
    sourceMembers: new Map<string, DirectoryMember>(), sourceReads: 0, sourceUnavailable: false, sourceFailureCode: '',
  });
  delivered = []; providerCalls = 0; failDelivery = false; verificationHook = null;
  globalThis.fetch = async (input, init) => {
    providerCalls++;
    const url = String(input);
    if (failDelivery) return new Response(JSON.stringify({ error: 'Test provider failure' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    if (url === 'https://api.sendgrid.com/v3/mail/send') {
      const body = JSON.parse(String(init?.body));
      const code = String(body.content?.find((item: { type: string }) => item.type === 'text/plain')?.value).match(/\b\d{6}\b/)?.[0];
      assert.ok(code, 'Email delivery must contain the OTP.');
      delivered.push({ channel: 'email', target: body.personalizations[0].to[0].email, code });
      return new Response(null, { status: 202, headers: { 'X-Message-Id': `email-receipt-${delivered.length}` } });
    }
    if (url.startsWith('https://verify.twilio.com/v2/Services/')) {
      const body = new URLSearchParams(String(init?.body));
      if (url.endsWith('/Verifications')) {
        delivered.push({ channel: 'phone', target: body.get('To')!, code: '123456' });
        return new Response(JSON.stringify({ sid: `VE${'c'.repeat(32)}`, status: 'pending', to: body.get('To') }), { headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/VerificationCheck')) {
        if (verificationHook) await verificationHook();
        const valid = body.get('Code') === '123456';
        return new Response(JSON.stringify({ sid: `VE${'c'.repeat(32)}`, status: valid ? 'approved' : 'pending', valid, to: body.get('To') || registeredPhone }), { headers: { 'Content-Type': 'application/json' } });
      }
    }
    throw new Error(`Unexpected network request in member-access test: ${url}`);
  };
});
afterEach(() => { globalThis.fetch = originalFetch; sqlite.close(); });

const { getAccessState, startMemberAccess, completeMemberAccess, requireDashboardAccess } = await import('../lib/lvr/member-access');
const { profileFor } = await import('../lib/lvr/store');

function registerMember(id = memberId, email = registeredEmail, phone = registeredPhone) {
  sourceMember(id, email, phone);
  sqlite.prepare('INSERT INTO members (member_id,email,display_name,phone,license_number,brokerage_id,role,active,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, email, 'Registered Member', phone, `license-${id}`, 'brokerage-one', 'agent', 1, new Date().toISOString());
}

function sourceMember(id = memberId, email = registeredEmail, phone = registeredPhone, extra: Partial<DirectoryMember> = {}) {
  const member: DirectoryMember = { key: `key-${id}`, memberId: id, displayName: 'Registered Member', email, phone, licenseNumber: `license-${id}`, officeId: 'brokerage-one', status: 'Active', memberType: 'RealtorSalesperson', ...extra };
  (runtime.sourceMembers as Map<string, DirectoryMember>).set(id, member);
  return member;
}

async function begin(account = actor, contact = registeredEmail, id = memberId) {
  const before = delivered.length;
  const result = await startMemberAccess(account, { memberId: id, contact });
  assert.ok(result.challengeId, 'A successfully submitted verification returns its challenge ID.');
  assert.ok(delivered.length > 0);
  const otp = delivered.slice(before).find(message => message.target === contact) ?? delivered.at(-1)!;
  assert.ok(!JSON.stringify(result).includes(otp.code), 'OTP digits are never returned to the caller.');
  assert.ok(!JSON.stringify(result).includes('test-only-'));
  return { challengeId: result.challengeId, code: otp.code, channel: otp.channel, result };
}

test('signed-out users have no access and unverified users receive setup without protected member features or registry details', async () => {
  registerMember();
  const signedOut = await getAccessState(null);
  assert.ok(!JSON.stringify(signedOut).includes(registeredEmail));
  assert.ok(!JSON.stringify(signedOut).includes(registeredPhone));
  const setup = await getAccessState(actor);
  assert.equal(setup.accessKind, 'setup'); assert.equal(setup.canOpenDashboard, true);
  assert.equal(setup.memberId, '');
  await assert.rejects(() => requireDashboardAccess(actor));
  assert.equal(providerCalls, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM dashboard_access').get()?.n, 0);
});

test('a new signup reads one source member and retains only its authentication identity', async () => {
  sourceMember();
  sourceMember('LVR-9999', 'unrequested@example.com', '+17025559999');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM members').get()?.n, 0);
  const challenge = await begin();
  assert.equal(runtime.sourceReads, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM members').get()?.n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM association_roster').get()?.n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM association_member_syncs').get()?.n, 0);
  await completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code });
  assert.equal(runtime.sourceReads, 2, 'Completion rechecks the exact source identity.');
  assert.equal((await getAccessState(actor)).accessKind, 'member');
});

test('a wrong claimed contact cannot cause a source identity to be persisted', async () => {
  sourceMember();
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: 'unknown@example.com' }));
  assert.equal(runtime.sourceReads, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM members').get()?.n, 0);
  assert.equal(providerCalls, 0);
});

test('missing member IDs and incorrect contacts return the same generic verification failure', async () => {
  sourceMember();
  const errors = await Promise.allSettled([
    startMemberAccess(actor, { memberId, contact: 'unknown@example.com' }),
    startMemberAccess(other, { memberId: 'missing', contact: registeredEmail }),
  ]);
  const messages = errors.map(result => {
    assert.equal(result.status, 'rejected');
    const error = (result as PromiseRejectedResult).reason;
    assert.equal(error.code, 'member_contact_mismatch');
    assert.equal(error.status, 403);
    return error.message;
  });
  assert.equal(messages[0], messages[1]);
  assert.equal(providerCalls, 0);
});

test('an opaque source tool failure is generic and cannot revoke a stored member as absent', async () => {
  registerMember();
  runtime.sourceFailureCode = 'MCP_TOOL_FAILED';
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: registeredEmail }), (error: unknown) => {
    assert.equal((error as { code: string }).code, 'member_contact_mismatch');
    assert.equal((error as { status: number }).status, 403);
    return true;
  });
  assert.equal(sqlite.prepare('SELECT active FROM members WHERE member_id=?').get(memberId)?.active, 1);
  assert.equal(providerCalls, 0);
});

test('source unavailability fails closed even when a former local member record exists', async () => {
  registerMember();
  runtime.sourceUnavailable = true;
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: registeredEmail }));
  assert.equal(providerCalls, 0);
  runtime.sourceUnavailable = false;
  const challenge = await begin();
  runtime.sourceUnavailable = true;
  await assert.rejects(() => completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 0);
});

test('source contact changes prevent completion and invalidate the stored identity', async () => {
  sourceMember();
  const challenge = await begin();
  sourceMember(memberId, 'changed@example.com');
  await assert.rejects(() => completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }));
  assert.equal(sqlite.prepare('SELECT active FROM members WHERE member_id=?').get(memberId)?.active, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 0);
});

test('source deactivation while the phone provider verifies a code prevents the grant', async () => {
  sourceMember();
  const challenge = await begin(actor, registeredPhone);
  verificationHook = () => { sourceMember(memberId, registeredEmail, registeredPhone, { status: 'Inactive' }); };
  await assert.rejects(() => completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }));
  assert.equal(sqlite.prepare('SELECT active FROM members WHERE member_id=?').get(memberId)?.active, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM dashboard_access').get()?.n, 0);
});

test('a shared phone blocks SMS while unique email remains usable without revision churn or elevated authority', async () => {
  registerMember('LVR-OTHER', 'other@example.com', registeredPhone);
  sourceMember(memberId, registeredEmail, registeredPhone, { memberType: 'DesignatedRealtorParticipant' });
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: registeredPhone }));
  assert.equal(providerCalls, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM members WHERE member_id=?').get(memberId)?.n, 0);
  const challenge = await begin();
  const identity = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get(memberId)!;
  assert.equal(identity.phone, '');
  assert.equal(identity.email, registeredEmail);
  await completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code });
  assert.equal((await profileFor(actor)).role, 'agent');
  assert.equal(sqlite.prepare('SELECT updated_at FROM members WHERE member_id=?').get(memberId)?.updated_at, identity.updated_at);
  sqlite.prepare('UPDATE member_access_challenges SET created_at=?').run('2000-01-01T00:00:00.000Z');
  const repeated = await begin();
  await completeMemberAccess(actor, { challengeId: repeated.challengeId, code: repeated.code });
  assert.equal(sqlite.prepare('SELECT updated_at FROM members WHERE member_id=?').get(memberId)?.updated_at, identity.updated_at);
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: registeredPhone }));
  assert.equal(delivered.filter(item => item.channel === 'phone').length, 0);
});

test('a known shared email still blocks member provisioning', async () => {
  registerMember('LVR-OTHER', registeredEmail, '+17025550999');
  sourceMember();
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: registeredEmail }));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM members WHERE member_id=?').get(memberId)?.n, 0);
  assert.equal(providerCalls, 0);
});

test('administrator access uses the trusted owner identity and remains separate from member access', async () => {
  registerMember();
  const admin = await getAccessState(owner);
  assert.equal(admin.accessKind, 'admin');
  assert.equal(admin.canOpenDashboard, true);
  assert.equal(providerCalls, 0, 'The owner can configure delivery before OTP services are available.');
  const challenge = await begin();
  await completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code });
  const member = await getAccessState(actor);
  assert.equal(member.accessKind, 'member');
  assert.equal(member.canOpenDashboard, true);
  const impersonator = { ...other, fullName: owner.fullName, displayName: owner.displayName };
  assert.equal((await getAccessState(impersonator)).accessKind, 'setup');
  await assert.rejects(() => requireDashboardAccess(impersonator));
});

test('authoritative registered contact is required before any provider receives an OTP request', async () => {
  registerMember();
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: actor.email }));
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: '+17025559999' }));
  await assert.rejects(() => startMemberAccess(actor, { memberId: 'missing-member', contact: registeredEmail }));
  assert.equal(providerCalls, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 0);
});

test('a different ChatGPT email gains access only after verifying the registered email OTP', async () => {
  registerMember();
  await assert.rejects(() => requireDashboardAccess(actor));
  const challenge = await begin();
  assert.equal(challenge.channel, 'email');
  assert.deepEqual(new Set(delivered.map(message => message.target)), new Set([registeredEmail, registeredPhone]));
  assert.equal(challenge.result.destinations.length, 2);
  await assert.rejects(() => requireDashboardAccess(actor));
  await completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code });
  await assert.doesNotReject(() => requireDashboardAccess(actor));
  const binding = sqlite.prepare('SELECT owner_id,member_id FROM member_bindings').get();
  assert.equal(binding?.owner_id, actor.userId);
  assert.equal(binding?.member_id, memberId);
  assert.ok(!JSON.stringify(await getAccessState(actor)).includes(challenge.code));
  assert.ok(!JSON.stringify(await getAccessState(actor)).includes('test-only-'));
});

test('phone access verifies only the registered target with the provider', async () => {
  registerMember();
  const challenge = await begin(actor, registeredPhone);
  assert.equal(challenge.channel, 'phone');
  assert.ok(delivered.some(message => message.target === registeredPhone));
  await completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code });
  await assert.doesNotReject(() => requireDashboardAccess(actor));
  assert.equal(providerCalls, 3, 'Two sends and one actual verification check are required.');
});

test('a code and challenge ID cannot be redeemed by a different signed-in account', async () => {
  registerMember();
  const challenge = await begin();
  await assert.rejects(() => completeMemberAccess(other, { challengeId: challenge.challengeId, code: challenge.code }));
  await assert.rejects(() => requireDashboardAccess(other));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 0);
  await completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code });
  await assert.doesNotReject(() => requireDashboardAccess(actor));
});

test('OTP challenges expire and cannot grant access after their deadline', async () => {
  registerMember();
  const challenge = await begin();
  sqlite.prepare('UPDATE member_access_challenges SET expires_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z', challenge.challengeId);
  await assert.rejects(() => completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }));
  await assert.rejects(() => requireDashboardAccess(actor));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 0);
});

test('five incorrect attempts lock the challenge even when the next code is correct', async () => {
  registerMember();
  const challenge = await begin();
  const wrong = challenge.code === '000000' ? '111111' : '000000';
  for (let n = 0; n < 5; n++) {
    await assert.rejects(() => completeMemberAccess(actor, { challengeId: challenge.challengeId, code: wrong }));
  }
  await assert.rejects(() => completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }));
  await assert.rejects(() => requireDashboardAccess(actor));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 0);
});

test('cooldown blocks another delivery request for the same user and registered contact', async () => {
  registerMember();
  await begin();
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: registeredEmail }));
  await assert.rejects(() => startMemberAccess(other, { memberId, contact: registeredEmail }));
  assert.equal(delivered.length, 2);
  assert.equal(providerCalls, 2);
});

test('successful OTP redemption is single-use, including concurrent completion attempts', async () => {
  registerMember();
  const challenge = await begin();
  const result = await Promise.allSettled([
    completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }),
    completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }),
  ]);
  assert.equal(result.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM dashboard_access').get()?.n, 1);
  await assert.rejects(() => completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }));
});

test('one registered member cannot be rebound to a different ChatGPT account', async () => {
  registerMember();
  const challenge = await begin();
  await completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code });
  sqlite.prepare('UPDATE member_access_challenges SET created_at=?').run('2000-01-01T00:00:00.000Z');
  await assert.rejects(() => startMemberAccess(other, { memberId, contact: registeredEmail }));
  assert.equal(providerCalls, 2);
  assert.equal(sqlite.prepare('SELECT owner_id FROM member_bindings WHERE member_id=?').get(memberId)?.owner_id, actor.userId);
});

test('one account cannot silently replace its verified member with another member', async () => {
  registerMember();
  registerMember('LVR-1002', 'second-member@example.com', '+17025550124');
  const challenge = await begin();
  await completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code });
  sqlite.prepare('UPDATE member_access_challenges SET created_at=?').run('2000-01-01T00:00:00.000Z');
  await assert.rejects(() => startMemberAccess(actor, { memberId: 'LVR-1002', contact: 'second-member@example.com' }));
  assert.equal(providerCalls, 2);
  assert.equal(sqlite.prepare('SELECT member_id FROM member_bindings WHERE owner_id=?').get(actor.userId)?.member_id, memberId);
});

test('registry deactivation during an OTP challenge prevents access', async () => {
  registerMember();
  const challenge = await begin();
  sqlite.prepare('UPDATE members SET active=0 WHERE member_id=?').run(memberId);
  await assert.rejects(() => completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }));
  await assert.rejects(() => requireDashboardAccess(actor));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 0);
});

test('changing the authoritative contact after OTP submission invalidates that challenge', async () => {
  registerMember();
  const challenge = await begin();
  sqlite.prepare('UPDATE members SET email=?,updated_at=? WHERE member_id=?').run('replacement@example.com', new Date(Date.now() + 1000).toISOString(), memberId);
  await assert.rejects(() => completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }));
  await assert.rejects(() => requireDashboardAccess(actor));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 0);
});

test('registry revocation and dashboard-session expiry invalidate previously granted access', async () => {
  registerMember();
  const challenge = await begin();
  await completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code });
  await assert.doesNotReject(() => requireDashboardAccess(actor));
  sqlite.prepare('UPDATE dashboard_access SET expires_at=? WHERE owner_id=?').run('2000-01-01T00:00:00.000Z', actor.userId);
  await assert.rejects(() => requireDashboardAccess(actor));
  sqlite.prepare('UPDATE dashboard_access SET expires_at=? WHERE owner_id=?').run('2099-01-01T00:00:00.000Z', actor.userId);
  sqlite.prepare('UPDATE members SET active=0 WHERE member_id=?').run(memberId);
  await assert.rejects(() => requireDashboardAccess(actor));
});

test('missing delivery configuration never claims the OTP was sent', async () => {
  registerMember();
  delete runtime.SENDGRID_API_KEY;
  delete runtime.TWILIO_AUTH_TOKEN;
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: registeredEmail }));
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: registeredPhone }));
  assert.equal(providerCalls, 0);
  assert.equal(delivered.length, 0);
  await assert.rejects(() => requireDashboardAccess(actor));
});

test('a failed provider request leaves no usable challenge or dashboard grant', async () => {
  registerMember();
  failDelivery = true;
  await assert.rejects(() => startMemberAccess(actor, { memberId, contact: registeredEmail }));
  assert.equal(delivered.length, 0);
  const records = sqlite.prepare('SELECT status FROM member_access_challenges').all();
  assert.ok(records.every(record => record.status !== 'pending' && record.status !== 'verified'));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM dashboard_access').get()?.n, 0);
  await assert.rejects(() => requireDashboardAccess(actor));
});

test('a stale verified binding cannot regain MCP authority through legacy email matching', async () => {
  registerMember();
  const matchingAccount = user('matching-account', registeredEmail);
  const challenge = await begin(matchingAccount);
  await completeMemberAccess(matchingAccount, { challengeId: challenge.challengeId, code: challenge.code });
  assert.equal((await profileFor(matchingAccount)).membershipStatus, 'active');
  sqlite.prepare('UPDATE members SET phone=?,updated_at=? WHERE member_id=?').run('+17025550199', new Date(Date.now() + 1000).toISOString(), memberId);
  assert.notEqual((await profileFor(matchingAccount)).membershipStatus, 'active');
  assert.notEqual((await profileFor(matchingAccount)).role, 'agent');
  await assert.rejects(() => requireDashboardAccess(matchingAccount));
});

test('requesting a new code supersedes the prior challenge before it can be redeemed', async () => {
  registerMember();
  const previous = await begin();
  sqlite.prepare('UPDATE member_access_challenges SET created_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z', previous.challengeId);
  const current = await begin();
  assert.equal(sqlite.prepare('SELECT status FROM member_access_challenges WHERE id=?').get(previous.challengeId)?.status, 'superseded');
  await assert.rejects(() => completeMemberAccess(actor, { challengeId: previous.challengeId, code: previous.code }));
  await completeMemberAccess(actor, { challengeId: current.challengeId, code: current.code });
  await assert.doesNotReject(() => requireDashboardAccess(actor));
});

test('registry changes during provider verification cannot race an atomic dashboard grant', async () => {
  registerMember();
  const challenge = await begin(actor, registeredPhone);
  verificationHook = () => {
    sqlite.prepare('UPDATE members SET phone=?,updated_at=? WHERE member_id=?').run('+17025550199', new Date(Date.now() + 1000).toISOString(), memberId);
  };
  await assert.rejects(() => completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM dashboard_access').get()?.n, 0);
  await assert.rejects(() => requireDashboardAccess(actor));
});

test('an OTP expiring while the phone provider is verifying it cannot grant access', async () => {
  registerMember();
  const challenge = await begin(actor, registeredPhone);
  verificationHook = () => {
    sqlite.prepare('UPDATE member_access_challenges SET expires_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z', challenge.challengeId);
  };
  await assert.rejects(() => completeMemberAccess(actor, { challengeId: challenge.challengeId, code: challenge.code }));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM member_bindings').get()?.n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM dashboard_access').get()?.n, 0);
});
