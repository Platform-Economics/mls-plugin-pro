import assert from 'node:assert/strict';
import { test } from 'node:test';
import { directoryCapabilities, searchDirectory, getDirectoryMember } from '../lib/lvr/hetibank-directory';
import { HETIBANK_PLATFORM_ENDPOINT } from '../lib/lvr/hetibank-platform';
import { ProviderError } from '../lib/lvr/security';

const config = { endpoint: HETIBANK_PLATFORM_ENDPOINT, secret: 'fixture-platform-key' };
const member = {
  member_key: 'fixture-member-key', member_mls_id: '000123', member_full_name: 'Fixture Member',
  member_type: 'DesignatedRealtorParticipant', member_status: 'Inactive', member_state_license: 'FIXTURE.001',
  member_email: 'member@example.com', member_phone: '+17025550100', member_mobile_phone: null,
  office_key: 'fixture-office-key', office_mls_id: 'FIX001', office_name: 'Fixture Brokerage',
  modification_ts: '2026-01-02T03:04:05.000Z', last_synced_at: '2026-01-03T00:00:00.000Z', absent_from_feed_at: null,
};
const office = {
  office_key: 'fixture-office-key', office_mls_id: 'FIX001', office_name: 'Fixture Brokerage',
  member_count: 12, designated_brokers: [{ member_key: 'fixture-member-key', member_full_name: 'Fixture Broker' }], city: 'Fixture City',
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
async function withRest<T>(respond: (url: URL) => Response | Promise<Response>, run: (requests: URL[]) => Promise<T>): Promise<T> {
  const oldFetch = globalThis.fetch;
  const requests: URL[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://www.hetibank.com');
    assert.ok(url.pathname.startsWith('/api/v1/mls/'));
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.cache, 'no-store');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('X-API-Key'), config.secret);
    assert.equal(headers.get('Authorization'), null);
    assert.equal(headers.get('X-HETIBANK-Subscriber'), null);
    assert.equal(init?.body, undefined);
    assert.ok(!url.href.includes(config.secret));
    requests.push(url);
    return respond(url);
  };
  try { return await run(requests); } finally { globalThis.fetch = oldFetch; }
}
const rejectsCode = (code: string) => (error: unknown) => error instanceof ProviderError && error.code === code;

test('directory capabilities require two authenticated, valid, minimal resource reads', async () => {
  await withRest(url => json({ data: url.pathname.endsWith('/members') ? [member] : [office], total: 1, limit: 1, offset: 0 }), async requests => {
    assert.deepEqual(await directoryCapabilities(config), { members: true, offices: true });
    assert.deepEqual(requests.map(url => url.pathname).sort(), ['/api/v1/mls/members', '/api/v1/mls/offices']);
    for (const url of requests) assert.deepEqual(Object.fromEntries(url.searchParams), { limit: '1', offset: '0' });
  });
  await withRest(url => url.pathname.endsWith('/members') ? json({ error: 'subscriber_required' }, 403) : json({ data: [], total: 0, limit: 1, offset: 0 }), async requests => {
    assert.deepEqual(await directoryCapabilities(config), { members: false, offices: true });
    assert.equal(requests.length, 2);
  });
});

test('a tool advertisement, malformed response or provider outage cannot certify directory capability', async () => {
  for (const response of [() => json({ tools: [{ name: 'search_mls_members' }] }), () => json({ data: [] }), () => json({ error: 'private detail' }, 503)]) {
    await withRest(response, async () => { await assert.rejects(directoryCapabilities(config), ProviderError); });
  }
});

test('member search preserves source identifiers, status and timestamps without granting an app role', async () => {
  await withRest(() => json({ data: [member], total: 31, limit: 1, offset: 2 }), async requests => {
    const page = await searchDirectory(config, 'members', { q: '  Fixture  ', limit: 1, offset: 2 });
    assert.equal(page.total, 31);
    assert.equal(page.hasMore, true);
    assert.equal(page.retrievedAt, undefined);
    assert.equal(page.source, 'HETIBANK MLS Data API');
    assert.equal(page.items[0].memberId, '000123');
    assert.equal(page.items[0].memberType, 'DesignatedRealtorParticipant');
    assert.equal(page.items[0].status, 'Inactive');
    assert.equal(page.items[0].sourceSyncedAt, member.last_synced_at);
    assert.equal(page.items[0].officeId, 'FIX001');
    assert.ok(!('role' in page.items[0]));
    assert.ok(!('active' in page.items[0]));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].pathname, '/api/v1/mls/members');
    assert.deepEqual(Object.fromEntries(requests[0].searchParams), { q: 'Fixture', limit: '1', offset: '2' });
  });
});

test('office search accepts a source office MLS ID when OfficeKey is null and brokers remain display names', async () => {
  await withRest(() => json({ data: [{ ...office, office_key: null }], total: 1, limit: 25, offset: 0 }), async requests => {
    const page = await searchDirectory(config, 'offices');
    assert.equal(page.hasMore, false);
    assert.deepEqual(page.items[0], { key: 'FIX001', officeId: 'FIX001', name: 'Fixture Brokerage', email: undefined, phone: undefined, city: 'Fixture City', status: undefined, memberCount: 12, designatedBrokers: ['Fixture Broker'] });
    assert.equal(requests[0].pathname, '/api/v1/mls/offices');
    assert.deepEqual(Object.fromEntries(requests[0].searchParams), { offset: '0', limit: '25' });
  });
  await withRest(() => json({ data: [{ ...office, office_key: null, office_mls_id: null }], total: 1, limit: 25, offset: 0 }), async () => {
    await assert.rejects(searchDirectory(config, 'offices'), rejectsCode('HETIBANK_DIRECTORY_INVALID_RESPONSE'));
  });
});

test('an empty confirmed directory page is distinct from malformed or failed responses', async () => {
  await withRest(() => json({ data: [], total: 0, limit: 25, offset: 0 }), async () => {
    assert.deepEqual(await searchDirectory(config, 'members'), { items: [], total: 0, offset: 0, limit: 25, hasMore: false, source: 'HETIBANK MLS Data API' });
  });
  const invalidPages = [
    null, {}, { data: [] },
    { error: 'private details', data: [], total: 0, limit: 25, offset: 0 },
    { isError: true, data: [], total: 0, limit: 25, offset: 0 },
    { success: false, data: [], total: 0, limit: 25, offset: 0 },
    { data: { data: [], total: 0, limit: 25, offset: 0 } },
    { data: [], total: 1, limit: 25, offset: 0 },
    { data: [member], total: 10, limit: 25, offset: 0 },
    { data: [], total: -1, limit: 25, offset: 0 },
    { data: [], total: '0', limit: 25, offset: 0 },
    { data: [], total: 0, limit: 1000, offset: 0 },
    { data: [], total: 0, limit: 25, offset: 1 },
    { data: [], total: 0, limit: 25, offset: 0, source: 'Unverified mirror' },
    { data: [], total: 0, limit: 25, offset: 0, retrievedAt: 'not a timestamp' },
  ];
  for (const result of invalidPages) await withRest(() => json(result), async () => {
    await assert.rejects(searchDirectory(config, 'members'), error => error instanceof ProviderError && ['HETIBANK_DIRECTORY_INVALID_RESPONSE', 'PROVIDER_INVALID_RESPONSE'].includes(error.code) && !error.message.includes('private details'));
  });
});

test('missing keys, duplicate rows and oversized pages fail instead of hiding records', async () => {
  for (const rows of [[{ ...member, member_key: undefined }], [member, member], [{ ...member, member_key: 123 }]]) {
    await withRest(() => json({ data: rows, total: rows.length, limit: 25, offset: 0 }), async () => {
      await assert.rejects(searchDirectory(config, 'members'), rejectsCode('HETIBANK_DIRECTORY_INVALID_RESPONSE'));
    });
  }
  await withRest(() => json({ data: [member, { ...member, member_key: 'other-key' }], total: 2, limit: 1, offset: 0 }), async () => {
    await assert.rejects(searchDirectory(config, 'members', { limit: 1 }), rejectsCode('HETIBANK_DIRECTORY_INVALID_RESPONSE'));
  });
});

test('invalid filters, missing keys and noncanonical endpoints make no provider call', async () => {
  await withRest(() => { throw new Error('Unexpected provider call'); }, async requests => {
    for (const input of [{ q: 'x' }, { q: 'x'.repeat(81) }, { q: 'ok\u0000' }, { limit: 51 }, { limit: 0 }, { offset: -1 }, { offset: 0.5 }, { offset: 20_001 }, { action: 'save_member' }, { include_absent: true }]) {
      await assert.rejects(searchDirectory(config, 'members', input), rejectsCode('HETIBANK_INVALID_SEARCH'));
    }
    await assert.rejects(searchDirectory(config, 'offices', { offset: 5_001 }), rejectsCode('HETIBANK_INVALID_SEARCH'));
    await assert.rejects(searchDirectory({ ...config, secret: '' }, 'members'), rejectsCode('HETIBANK_AUTH_REQUIRED'));
    for (const endpoint of ['https://mcp.hetibank.com/mcp', 'https://other.example.com/api/v1/mls', `${config.endpoint}?target=evil`, `${config.endpoint}/../other`, 'http://www.hetibank.com/api/v1/mls']) {
      await assert.rejects(searchDirectory({ ...config, endpoint }, 'members'), rejectsCode('HETIBANK_ENDPOINT_NOT_ALLOWED'));
    }
    assert.equal(requests.length, 0);
  });
});

test('authorization, subscription and redirect failures do not fall back to anonymous or MCP reads', async () => {
  for (const [status, code] of [[401, 'HETIBANK_AUTH_REQUIRED'], [403, 'HETIBANK_ACCESS_DENIED'], [302, 'PROVIDER_REDIRECT_BLOCKED'], [429, 'PROVIDER_RATE_LIMIT']] as const) {
    await withRest(() => json({ error: `private details ${config.secret}` }, status), async requests => {
      await assert.rejects(searchDirectory(config, 'members'), error => rejectsCode(code)(error) && !(error as Error).message.includes(config.secret));
      assert.equal(requests.length, 1);
    });
  }
});

test('exact member lookup requests one authoritative record and confirms requested key or MLS ID', async () => {
  await withRest(() => json({ data: member }), async requests => {
    assert.equal((await getDirectoryMember(config, '000123')).key, member.member_key);
    assert.equal((await getDirectoryMember(config, member.member_key)).memberId, '000123');
    assert.deepEqual(requests.map(url => url.pathname), ['/api/v1/mls/members/000123', '/api/v1/mls/members/fixture-member-key']);
    assert.ok(requests.every(url => !url.search));
  });
});

test('exact lookup rejects mismatched IDs, missing records and arrays without enumerating source pages', async () => {
  for (const result of [{ data: { ...member, member_mls_id: 'different' } }, { data: null }, { data: [member] }, { data: { data: member } }]) {
    await withRest(() => json(result), async requests => {
      await assert.rejects(getDirectoryMember(config, '000123'), rejectsCode('HETIBANK_DIRECTORY_INVALID_RESPONSE'));
      assert.equal(requests.length, 1);
    });
  }
  await withRest(() => json({ error: 'not found' }, 404), async requests => {
    await assert.rejects(getDirectoryMember(config, '000123'), rejectsCode('HETIBANK_RECORD_NOT_FOUND'));
    assert.equal(requests.length, 1);
  });
  await withRest(() => { throw new Error('Unexpected provider call'); }, async requests => {
    for (const value of ['', 'bad\u0000', '../offices', '.', '..', 'x'.repeat(65), 'member/key']) {
      await assert.rejects(getDirectoryMember(config, value), rejectsCode('HETIBANK_INVALID_MEMBER'));
    }
    assert.equal(requests.length, 0);
  });
});
