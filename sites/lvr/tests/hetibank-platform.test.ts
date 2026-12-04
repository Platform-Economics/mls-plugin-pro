import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HETIBANK_PLATFORM_ENDPOINT, HETIBANK_PLATFORM_PROVIDER, hetibankPlatformGet, probeHetibankProperties, searchHetibankListings } from '../lib/lvr/hetibank-platform';
import { BASELINE_POLICY, normalizeListing } from '../lib/lvr/policy';
import { ProviderError } from '../lib/lvr/security';

const config = { endpoint: HETIBANK_PLATFORM_ENDPOINT, secret: 'fixture-dedicated-platform-key' };
// Fields follow the published REST service and a live full-detail response.
// The present source does not provide display grants or contact information.
const summary = {
  listing_key: 'fixture-listing-1', listing_id: '1234567', standard_status: 'Active',
  property_type: 'Residential', property_sub_type: 'Townhouse', unparsed_address: '123 Fixture Avenue 101',
  city: 'Las Vegas', state_or_province: 'NV', postal_code: '89129', parcel_number: 'fixture-parcel',
  list_price: 365000, original_list_price: 395000, bedrooms: 3, bathrooms: 2, living_area: 1534,
  lot_size_acres: 0.1564, year_built: 1996, days_on_market: 187, latitude: 36.21, longitude: -115.29,
  list_agent_key: 'fixture-agent', list_agent_name: 'Fixture Agent', list_office_key: 'fixture-office', list_office_name: 'Fixture Brokerage',
  list_date: null, status_change_timestamp: '2026-05-15T12:37:51.000Z', updated_at: '2026-11-26T20:03:56.440Z',
  photo_url: 'https://www.hetibank.com/api/mls/photo?listingKey=fixture-listing-1&order=0',
};
const detail = {
  ...summary, county_or_parish: 'Clark', stories_total: null, garage_spaces: 2, number_of_units: null,
  floor_number: null, has_pool: false, building_name: null, zoning: null, listing_terms: 'Cash,Conventional,FHA,VaLoan',
  public_remarks: 'Fixture source remarks.', modification_timestamp: summary.updated_at,
  land_lot_size_area: 0.1564, land_lot_size_square_feet: 6812, land_lot_size_acres: 0.1564, land_lot_size_units: 'Acres',
  land_zoning_description: 'Single Family', land_lot_features: 'DesertLandscaping,Landscaped',
  land_water_source: 'Public', land_sewer: 'PublicSewer', land_utilities: 'UndergroundUtilities', land_lease_yn: null,
};
const policy = { ...BASELINE_POLICY, approved: true, sourceAgreement: 'Fixture agreement', idxIconUrl: 'https://assets.example.com/idx.svg', idxDisclosure: 'Fixture authorized data notice.', copyright: 'Fixture copyright.' };
const json = (value: unknown, status = 200, extraHeaders: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...extraHeaders } });
const rejectsCode = (code: string) => (error: unknown) => error instanceof ProviderError && error.code === code;
async function withRest<T>(respond: (url: URL) => Response | Promise<Response>, run: (requests: URL[]) => Promise<T>): Promise<T> {
  const oldFetch = globalThis.fetch;
  const requests: URL[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://www.hetibank.com');
    assert.ok(url.pathname.startsWith('/api/v1/mls/'));
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.credentials, 'omit');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('X-API-Key'), config.secret);
    assert.equal(headers.get('Authorization'), null);
    assert.equal(headers.get('X-HETIBANK-Subscriber'), null);
    assert.ok(!url.href.includes(config.secret));
    requests.push(url);
    return respond(url);
  };
  try { return await run(requests); } finally { globalThis.fetch = oldFetch; }
}

test('platform property scope probe performs a single real Active limit1 request and makes no display claim', async () => {
  assert.equal(HETIBANK_PLATFORM_PROVIDER, 'hetibank_rest');
  for (const data of [[], [summary]]) {
    await withRest(() => json({ data, next_cursor: null }), async requests => {
      assert.deepEqual(await probeHetibankProperties(config), { properties: true });
      assert.equal(requests.length, 1);
      assert.equal(requests[0].pathname, '/api/v1/mls/properties');
      assert.deepEqual(Object.fromEntries(requests[0].searchParams), { status: 'Active', limit: '1' });
    });
  }
});

test('property probes reject advertised tools, malformed pages and unexpected source statuses', async () => {
  for (const page of [
    { tools: [{ name: 'search_mls_properties' }] }, { data: [] }, { data: [], next_cursor: 'cursor' },
    { data: { data: [summary] }, next_cursor: null }, { data: [summary, summary], next_cursor: null },
    { data: [{ ...summary, listing_key: null }], next_cursor: null },
    { data: [{ ...summary, standard_status: 'Closed' }], next_cursor: null },
    { data: [{ ...summary, list_price: '365000' }], next_cursor: null },
  ]) await withRest(() => json(page), async () => {
    await assert.rejects(probeHetibankProperties(config), rejectsCode('HETIBANK_PROPERTY_INVALID_RESPONSE'));
  });
});

test('search uses published filter names and exact full details without inventing missing display permissions', async () => {
  await withRest(url => json(url.pathname.endsWith('/properties') ? { data: [summary], next_cursor: null } : { data: detail }), async requests => {
    const rows = await searchHetibankListings(config, { city: ' Las Vegas ', postalCode: '89129', minPrice: 0, maxPrice: 500000, bedrooms: 3, limit: 3 });
    assert.equal(requests.length, 2);
    assert.deepEqual(Object.fromEntries(requests[0].searchParams), { status: 'Active', limit: '3', city: 'Las Vegas', postal_code: '89129', min_price: '0', max_price: '500000', min_beds: '3' });
    assert.equal(requests[1].pathname, '/api/v1/mls/properties/fixture-listing-1');
    assert.equal(requests[1].search, '');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].ListingKey, detail.listing_key);
    assert.equal(rows[0].BedroomsTotal, 3);
    assert.equal(rows[0].BathroomsTotalDecimal, 2);
    assert.equal(rows[0].ListAgentFullName, 'Fixture Agent');
    assert.equal(rows[0].ListOfficeName, 'Fixture Brokerage');
    assert.equal(rows[0].PublicRemarks, detail.public_remarks);
    assert.equal(rows[0].LotSizeSquareFeet, 6812);
    assert.equal(rows[0].ModificationTimestamp, detail.modification_timestamp);
    assert.equal(rows[0].PhotoURL, detail.photo_url);
    for (const field of ['InternetEntireListingDisplayYN', 'InternetAddressDisplayYN', 'ListOfficePhone', 'ListAgentEmail', 'OriginatingSystemName']) assert.equal(Object.hasOwn(rows[0], field), false);
    assert.equal(normalizeListing(rows[0], policy), null, 'Successful source access must not manufacture listing display permission.');
  });
});

test('only actually supplied display flags and attribution map through to the existing display policy', async () => {
  for (const permission of [true, false, null]) {
    const source = { ...detail, internet_entire_listing_display_yn: permission, internet_address_display_yn: false, list_office_phone: '+17025550100', originating_system_name: 'Fixture MLS' };
    await withRest(() => json({ data: source }), async requests => {
      const [row] = await searchHetibankListings(config, { listingKey: detail.listing_key });
      assert.equal(requests.length, 1);
      assert.equal(row.InternetEntireListingDisplayYN, permission);
      assert.equal(row.InternetAddressDisplayYN, false);
      assert.equal(row.ListOfficePhone, '+17025550100');
      const displayed = normalizeListing(row, policy);
      if (permission === true) {
        assert.ok(displayed);
        assert.equal(displayed.address, 'Address withheld');
        assert.equal(displayed.photoUrl, null);
      } else assert.equal(displayed, null);
    });
  }
});

test('current detail governs identity, status and display flags even if a search summary is stale', async () => {
  await withRest(url => json(url.pathname.endsWith('/properties')
    ? { data: [{ ...summary, internet_entire_listing_display_yn: true }], next_cursor: null }
    : { data: { ...detail, standard_status: 'Withdrawn', internet_entire_listing_display_yn: false } }), async () => {
    const [row] = await searchHetibankListings(config, { limit: 1 });
    assert.equal(row.StandardStatus, 'Withdrawn');
    assert.equal(row.InternetEntireListingDisplayYN, false);
    assert.equal(normalizeListing(row, policy), null);
  });
  for (const data of [null, [detail], { ...detail, listing_key: 'wrong-key' }]) {
    await withRest(() => json({ data }), async requests => {
      await assert.rejects(searchHetibankListings(config, { listingKey: detail.listing_key }), rejectsCode('HETIBANK_PROPERTY_INVALID_RESPONSE'));
      assert.equal(requests.length, 1);
    });
  }
});

test('property search is bounded, rejects unsafe or unsupported filters and does not send invalid keys', async () => {
  await withRest(() => { throw new Error('Unexpected provider call'); }, async requests => {
    for (const input of [{ limit: 21 }, { limit: 0 }, { limit: 1.1 }, { minPrice: -1 }, { maxPrice: Infinity }, { minPrice: 5, maxPrice: 4 }, { bedrooms: 51 }, { postalCode: '8912' }, { city: 'ok\u0000' }, { city: 'x'.repeat(61) }, { listingKey: '../members' }, { listingKey: '..' }, { listingKey: 'a/b' }, { status: 'Closed' }]) {
      await assert.rejects(searchHetibankListings(config, input), rejectsCode('HETIBANK_INVALID_SEARCH'));
    }
    for (const secret of ['', 'x\r\nAuthorization: injected', 'x'.repeat(16_001)]) await assert.rejects(probeHetibankProperties({ ...config, secret }), ProviderError);
    for (const endpoint of ['https://mcp.hetibank.com/mcp', `${config.endpoint}?next=evil`, 'https://www.hetibank.com.evil.example/api/v1/mls', 'https://user:pass@www.hetibank.com/api/v1/mls']) {
      await assert.rejects(probeHetibankProperties({ ...config, endpoint }), rejectsCode('HETIBANK_ENDPOINT_NOT_ALLOWED'));
    }
    await assert.rejects(hetibankPlatformGet(config, 'properties', { key: '..' }), rejectsCode('HETIBANK_INVALID_SEARCH'));
    assert.equal(requests.length, 0);
  });
  await withRest(() => json({ data: [], next_cursor: null }), async requests => {
    assert.deepEqual(await searchHetibankListings(config), []);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].searchParams.get('limit'), '12');
  });
});

test('denied or subscription-bound credentials never produce readiness, expose provider details or retry anonymously', async () => {
  for (const [status, code] of [[401, 'HETIBANK_AUTH_REQUIRED'], [403, 'HETIBANK_ACCESS_DENIED'], [404, 'HETIBANK_RECORD_NOT_FOUND'], [429, 'PROVIDER_RATE_LIMIT'], [503, 'PROVIDER_REQUEST_FAILED']] as const) {
    await withRest(() => json({ error: `subscriber_required private ${config.secret}` }, status), async requests => {
      await assert.rejects(probeHetibankProperties(config), error => rejectsCode(code)(error) && !(error as Error).message.includes(config.secret));
      assert.equal(requests.length, 1);
    });
  }
  await withRest(() => json({}, 302, { Location: 'https://other.example.com/collect-key' }), async requests => {
    await assert.rejects(probeHetibankProperties(config), rejectsCode('PROVIDER_REDIRECT_BLOCKED'));
    assert.equal(requests.length, 1);
  });
});

test('invalid JSON, declared or streamed oversized bodies and transport errors fail safely', async () => {
  const responses: Array<[() => Response | Promise<Response>, string]> = [
    [() => new Response('<html>private server page</html>', { status: 200 }), 'PROVIDER_INVALID_RESPONSE'],
    [() => json({ error: config.secret }), 'PROVIDER_INVALID_RESPONSE'],
    [() => json([], 200), 'PROVIDER_INVALID_RESPONSE'],
    [() => json({}, 200, { 'Content-Length': String(2 * 1024 * 1024 + 1) }), 'PROVIDER_RESPONSE_TOO_LARGE'],
    [() => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); controller.close(); } })), 'PROVIDER_RESPONSE_TOO_LARGE'],
    [async () => { throw new Error(`network error ${config.secret}`); }, 'PROVIDER_UNREACHABLE'],
  ];
  for (const [response, code] of responses) await withRest(response, async () => {
    await assert.rejects(probeHetibankProperties(config), error => rejectsCode(code)(error) && !(error as Error).message.includes(config.secret));
  });
});
