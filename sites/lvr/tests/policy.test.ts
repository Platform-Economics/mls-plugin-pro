import test from 'node:test';
import assert from 'node:assert/strict';
import { BASELINE_POLICY, normalizeListing, resolvePolicy } from '../lib/lvr/policy';
import type { FeedPolicy } from '../lib/lvr/types';

const policy: FeedPolicy = {
  ...BASELINE_POLICY,
  approved: true,
  sourceAgreement: 'Approved test feed agreement',
  idxIconUrl: 'https://assets.example.com/approved-idx.svg',
  idxDisclosure: 'Authorized listing data from the configured MLS.',
  copyright: 'Test display copyright notice',
};

const listing: Record<string, unknown> = {
  ListingKey: 'test-listing', StandardStatus: 'Active',
  InternetEntireListingDisplayYN: true, InternetAddressDisplayYN: true,
  UnparsedAddress: '123 Example Street', City: 'Las Vegas', ListPrice: 450000,
  BedroomsTotal: 3, BathroomsTotalDecimal: 2.5, LivingArea: 2100,
  OriginatingSystemName: 'Test MLS', ListOfficeName: 'Test Brokerage',
  ListAgentFullName: 'Example Agent', ListOfficeEmail: 'broker@example.com',
  Media: [{ MediaCategory: 'Photo', MediaURL: 'https://images.example.com/home.jpg', Order: 1 }],
  ListingURL: 'https://broker.example.com/homes/123-example-street',
  ModificationTimestamp: '2026-11-25T12:00:00Z',
};

test('an agent/broker cannot weaken association permissions or rewrite approved attribution', () => {
  const resolved = resolvePolicy({ ...policy, maxResults: 10, refreshHours: 6, approvedHosts: ['feed.example.com'] }, {
    approved: false, requireAttribution: false as true, allowCrmWrites: true,
    maxResults: 50, refreshHours: 12, allowedStatuses: ['Active', 'Closed'],
    idxDisclosure: 'Replace source', idxIconUrl: 'https://other.example.com/icon',
    approvedHosts: ['malicious.example.com'],
  });
  assert.equal(resolved.approved, true);
  assert.equal(resolved.requireAttribution, true);
  assert.equal(resolved.allowCrmWrites, false);
  assert.equal(resolved.maxResults, 10);
  assert.equal(resolved.refreshHours, 6);
  assert.deepEqual(resolved.allowedStatuses, ['Active']);
  assert.equal(resolved.idxDisclosure, policy.idxDisclosure);
  assert.deepEqual(resolved.approvedHosts, ['feed.example.com']);
});

test('a broker can narrow available operations, result size, and statuses', () => {
  const resolved = resolvePolicy({ ...policy, allowCrmWrites: true, allowedStatuses: ['Active', 'Pending'] }, {
    allowCrmWrites: false, allowClientInvites: false, maxResults: 5, refreshHours: 2, allowedStatuses: ['Pending'],
  });
  assert.equal(resolved.allowCrmWrites, false);
  assert.equal(resolved.allowClientInvites, false);
  assert.equal(resolved.maxResults, 5);
  assert.equal(resolved.refreshHours, 2);
  assert.deepEqual(resolved.allowedStatuses, ['Pending']);
});

test('a broker cannot widen or replace the association write-tool allowlist', () => {
  const approved = ['highlevel|https://crm.example.com/mcp|create_contact'];
  const resolved = resolvePolicy({ ...policy, approvedWriteTools: approved }, {
    approvedWriteTools: ['dotloop|https://other.example.com/mcp|delete_transaction'],
  });
  assert.deepEqual(resolved.approvedWriteTools, approved);
  assert.deepEqual(BASELINE_POLICY.approvedWriteTools, []);
});

test('unapproved policy and missing or denied internet display permission fail closed', () => {
  assert.equal(normalizeListing(listing, BASELINE_POLICY), null);
  for (const permission of [false, 'false', 'No', 0, null, undefined]) {
    assert.equal(normalizeListing({ ...listing, InternetEntireListingDisplayYN: permission }, policy), null);
  }
});

test('withheld address never leaks via display address, photo, or external detail URL', () => {
  const result = normalizeListing({ ...listing, InternetAddressDisplayYN: false }, policy);
  assert.ok(result);
  assert.equal(result.address, 'Address withheld');
  assert.equal(result.photoUrl, null);
  assert.equal(result.detailUrl, null);
  assert.ok(!JSON.stringify(result).includes('123'));
});

test('missing broker, agent, contact, source or approved attribution removes the listing', () => {
  for (const field of ['ListOfficeName', 'ListAgentFullName', 'ListOfficeEmail']) {
    assert.equal(normalizeListing({ ...listing, [field]: '' }, policy), null);
  }
  assert.equal(normalizeListing({ ...listing, OriginatingSystemName: '' }, { ...policy, sourceName: '' }), null);
  assert.equal(normalizeListing(listing, { ...policy, idxIconUrl: '' }), null);
  assert.equal(normalizeListing(listing, { ...policy, idxDisclosure: '' }), null);
  assert.equal(normalizeListing(listing, { ...policy, copyright: '' }), null);
});

test('unsafe remote content is removed while complete listing attribution survives', () => {
  for (const url of ['javascript:alert(1)', 'https://127.0.0.1/a', 'https://169.254.169.254/a', 'https://localhost/a', 'https://[::1]/a', 'https://user:secret@example.com/a']) {
    const result = normalizeListing({ ...listing, Media: [{ MediaURL: url }], ListingURL: url }, policy);
    assert.ok(result);
    assert.equal(result.photoUrl, null);
    assert.equal(result.detailUrl, null);
    assert.equal(result.listingBroker, 'Test Brokerage');
    assert.equal(result.contact, 'broker@example.com');
    assert.equal(result.sourceName, 'Test MLS');
  }
});

test('only allowed statuses are displayed; invalid numbers and extra confidential fields do not leak', () => {
  assert.equal(normalizeListing({ ...listing, StandardStatus: 'Closed' }, policy), null);
  const result = normalizeListing({ ...listing, ListPrice: 'not a number', BedroomsTotal: -1, PrivateRemarks: 'Access code secret', OccupantName: 'Private Name' }, policy);
  assert.ok(result);
  assert.equal(result.price, null);
  assert.equal(result.bedrooms, null);
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.ok(!Object.prototype.hasOwnProperty.call(result, 'OccupantName'));
});

test('canonical listing result contains the complete attributed display envelope', () => {
  const result = normalizeListing(listing, policy);
  assert.ok(result);
  assert.equal(result.price, 450000);
  assert.equal(result.bathrooms, 2.5);
  assert.equal(result.idxIconUrl, policy.idxIconUrl);
  assert.equal(result.idxDisclosure, policy.idxDisclosure);
  assert.equal(result.copyright, policy.copyright);
  assert.equal(result.lastUpdated, '2026-11-25T12:00:00.000Z');
  assert.equal(result.photoUrl, 'https://images.example.com/home.jpg');
});
