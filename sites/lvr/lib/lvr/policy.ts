import type { FeedPolicy, Listing } from './types';

/** Initial settings are deliberately unapproved. The server owns approval and feed entitlement. */
export const BASELINE_POLICY: FeedPolicy = {
  approved: false,
  sourceName: 'Las Vegas REALTORS MLS',
  sourceAgreement: '',
  ruleVersion: 'LVR IDX baseline · review required',
  requireAttribution: true,
  allowListingSearch: true,
  allowClientInvites: true,
  allowCrmWrites: false,
  allowDotloopWrites: false,
  maxResults: 20,
  allowedStatuses: ['Active'],
  refreshHours: 12,
  idxDisclosure: '',
  idxIconUrl: '',
  copyright: '',
  approvedHosts: [],
  approvedWriteTools: [],
  deniedVendorCapabilities: [],
};

const PERMISSIONS = [
  'allowListingSearch', 'allowClientInvites', 'allowCrmWrites', 'allowDotloopWrites',
] as const;

function bounded(value: unknown, fallback: number, minimum: number, maximum: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(minimum, Math.min(maximum, Math.floor(value)))
    : fallback;
}

function uniqueStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim()).filter(Boolean))];
}

/** A brokerage may narrow the association policy; it cannot grant additional feed rights. */
export function resolvePolicy(association: FeedPolicy, broker?: Partial<FeedPolicy> | null): FeedPolicy {
  const parent: FeedPolicy = {
    ...BASELINE_POLICY,
    ...association,
    approved: association.approved === true,
    requireAttribution: true,
    maxResults: bounded(association.maxResults, 20, 1, 50),
    refreshHours: bounded(association.refreshHours, 12, 1, 12),
    allowedStatuses: uniqueStrings(association.allowedStatuses),
    approvedHosts: uniqueStrings(association.approvedHosts),
    approvedWriteTools: uniqueStrings(association.approvedWriteTools),
    deniedVendorCapabilities: uniqueStrings(association.deniedVendorCapabilities),
  };
  for (const permission of PERMISSIONS) {
    parent[permission] = association[permission] === true;
  }
  if (!broker) return parent;

  const result = { ...parent };
  result.deniedVendorCapabilities = [...new Set([...(parent.deniedVendorCapabilities || []), ...uniqueStrings(broker.deniedVendorCapabilities)])];
  for (const permission of PERMISSIONS) {
    result[permission] = parent[permission] && broker[permission] !== false;
  }
  result.maxResults = Math.min(parent.maxResults, bounded(broker.maxResults, parent.maxResults, 1, 50));
  result.refreshHours = Math.min(parent.refreshHours, bounded(broker.refreshHours, parent.refreshHours, 1, 12));
  if (broker.allowedStatuses !== undefined) {
    const requested = new Set(uniqueStrings(broker.allowedStatuses).map((status) => status.toLowerCase()));
    result.allowedStatuses = parent.allowedStatuses.filter((status) => requested.has(status.toLowerCase()));
  }
  // Association approval, source agreement, host/tool allowlists, and attribution wording are not overridable.
  return result;
}

function cleanText(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

function firstText(record: Record<string, unknown>, fields: string[], max = 500): string {
  for (const field of fields) {
    const value = cleanText(record[field], max);
    if (value) return value;
  }
  return '';
}

function numberOrNull(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function explicitlyTrue(value: unknown): boolean {
  return value === true || value === 1 || (typeof value === 'string' && ['true', 'yes', 'y', '1'].includes(value.toLowerCase().trim()));
}

/** Public display URLs only. The provider adapter has a separate, stricter approved-host gate. */
function safePublicUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null;
    if (!host.includes('.') || host.includes(':') || host.startsWith('[')
      || /(^|\.)(localhost|local|internal|test|invalid)$/.test(host)) return null;
    // Numeric/IP literals are unnecessary for a listing display and avoid unusual private-IP encodings.
    if (/^\d+(\.\d+){0,3}$/.test(host) || /^(?:0x[0-9a-f]+\.)*0x[0-9a-f]+$/i.test(host)) return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

function photoUrl(record: Record<string, unknown>): string | null {
  const media = Array.isArray(record.Media) ? record.Media : [];
  const photos = media.filter((entry): entry is Record<string, unknown> => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const category = cleanText((entry as Record<string, unknown>).MediaCategory).toLowerCase();
    return !category || category === 'photo' || category === 'image';
  }).sort((a, b) => (numberOrNull(a.Order) ?? 9999) - (numberOrNull(b.Order) ?? 9999));
  for (const photo of photos) {
    const url = safePublicUrl(photo.MediaURL);
    if (url) return url;
  }
  return safePublicUrl(record.PhotoURL) ?? safePublicUrl(record.photoUrl);
}

function brokerContact(record: Record<string, unknown>): string {
  const email = firstText(record, ['ListOfficeEmail', 'ListAgentEmail']);
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return email;
  for (const field of ['ListOfficePhone', 'ListAgentDirectPhone', 'ListAgentOfficePhone']) {
    const phone = cleanText(record[field], 70);
    if (/^[+()\d\s.\-xextEXT]+$/.test(phone) && phone.replace(/\D/g, '').length >= 7) return phone;
  }
  return '';
}

/**
 * Returns the complete display envelope, never arbitrary provider metadata.
 * Missing permission/attribution removes the row rather than publishing a partial citation.
 */
export function normalizeListing(raw: Record<string, unknown>, policy: FeedPolicy): Listing | null {
  if (!policy.approved || !policy.allowListingSearch || !policy.requireAttribution) return null;
  if (!explicitlyTrue(raw.InternetEntireListingDisplayYN)) return null;
  const listingKey = firstText(raw, ['ListingKey', 'ListingId'], 150);
  const status = firstText(raw, ['StandardStatus'], 80);
  if (!listingKey || !policy.allowedStatuses.some((allowed) => allowed.toLowerCase() === status.toLowerCase())) return null;

  const sourceName = firstText(raw, ['OriginatingSystemName', 'ListingSource']) || cleanText(policy.sourceName);
  const listingBroker = firstText(raw, ['ListOfficeName']);
  const listingAgent = firstText(raw, ['ListAgentFullName'])
    || [cleanText(raw.ListAgentFirstName), cleanText(raw.ListAgentLastName)].filter(Boolean).join(' ');
  const contact = brokerContact(raw);
  const idxIconUrl = safePublicUrl(policy.idxIconUrl);
  if (!sourceName || !listingBroker || !listingAgent || !contact || !idxIconUrl
    || !cleanText(policy.idxDisclosure) || !cleanText(policy.copyright)) return null;

  const addressAllowed = explicitlyTrue(raw.InternetAddressDisplayYN);
  const composedAddress = [
    [raw.StreetNumber, raw.StreetDirPrefix, raw.StreetName, raw.StreetSuffix, raw.StreetDirSuffix, raw.UnitNumber]
      .map((part) => cleanText(typeof part === 'number' ? String(part) : part, 100)).filter(Boolean).join(' '),
    cleanText(raw.City, 100),
    [cleanText(raw.StateOrProvince, 20), cleanText(raw.PostalCode, 20)].filter(Boolean).join(' '),
  ].filter(Boolean).join(', ');
  const address = addressAllowed ? (firstText(raw, ['UnparsedAddress']) || composedAddress || 'Address unavailable') : 'Address withheld';
  const rawTimestamp = firstText(raw, ['ModificationTimestamp', 'StatusChangeTimestamp'], 80);
  const date = rawTimestamp ? new Date(rawTimestamp) : null;
  const lastUpdated = date && Number.isFinite(date.getTime()) ? date.toISOString() : null;

  return {
    listingKey,
    address,
    price: numberOrNull(raw.ListPrice),
    bedrooms: numberOrNull(raw.BedroomsTotal),
    bathrooms: numberOrNull(raw.BathroomsTotalDecimal) ?? numberOrNull(raw.BathroomsTotalInteger),
    sqft: numberOrNull(raw.LivingArea),
    status,
    photoUrl: addressAllowed ? photoUrl(raw) : null,
    sourceName,
    listingBroker,
    listingAgent,
    contact,
    idxDisclosure: cleanText(policy.idxDisclosure, 4000),
    idxIconUrl,
    copyright: cleanText(policy.copyright, 1000),
    lastUpdated,
    detailUrl: addressAllowed ? safePublicUrl(raw.ListingURL) ?? safePublicUrl(raw.OriginalEntryURL) : null,
  };
}
