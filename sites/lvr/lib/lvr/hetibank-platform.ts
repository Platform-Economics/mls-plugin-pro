import { z } from 'zod';
import { ProviderError } from './security';

export const HETIBANK_PLATFORM_ENDPOINT = 'https://www.hetibank.com/api/v1/mls';
export const HETIBANK_PLATFORM_PROVIDER = 'hetibank_rest';
export type HetibankPlatformConfig = { endpoint: string; secret: string };
export type HetibankListingSearch = {
  city?: string; postalCode?: string; minPrice?: number; maxPrice?: number;
  bedrooms?: number; limit?: number; listingKey?: string;
};

const REQUEST_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const keySchema = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/).refine(value => value !== '.' && value !== '..');
const statuses = ['Active', 'ActiveUnderContract', 'Pending', 'Closed', 'ComingSoon', 'Expired', 'Hold', 'Withdrawn'] as const;
const optionalText = z.string().max(16_000).nullable().optional();
const optionalNumber = z.number().finite().nonnegative().nullable().optional();
const propertySchema = z.object({
  listing_key: keySchema, listing_id: optionalText, standard_status: z.enum(statuses),
  property_type: optionalText, property_sub_type: optionalText, unparsed_address: optionalText,
  city: optionalText, state_or_province: optionalText, postal_code: optionalText,
  list_price: optionalNumber, bedrooms: optionalNumber, bathrooms: optionalNumber, living_area: optionalNumber,
  list_agent_key: optionalText, list_agent_name: optionalText, list_office_key: optionalText, list_office_name: optionalText,
  updated_at: optionalText, modification_timestamp: optionalText, status_change_timestamp: optionalText,
  photo_url: optionalText,
}).passthrough();
const searchSchema = z.object({
  city: z.string().trim().min(1).max(60).refine(value => !/[\u0000-\u001f\u007f]/.test(value)).optional(),
  postalCode: z.string().regex(/^\d{5}$/).optional(),
  minPrice: z.number().finite().min(0).max(1e9).optional(),
  maxPrice: z.number().finite().min(0).max(1e9).optional(),
  bedrooms: z.number().finite().min(0).max(50).optional(),
  limit: z.number().int().min(1).max(20).default(12),
  listingKey: keySchema.optional(),
}).strict().refine(value => value.minPrice === undefined || value.maxPrice === undefined || value.minPrice <= value.maxPrice);

function configured(config: HetibankPlatformConfig): void {
  // Credential-bearing requests may only reach this fixed, server-owned API.
  if (config.endpoint !== HETIBANK_PLATFORM_ENDPOINT) {
    throw new ProviderError('HETIBANK_ENDPOINT_NOT_ALLOWED', 'Use the approved HETIBANK MLS Data API endpoint.');
  }
  if (typeof config.secret !== 'string' || !config.secret.trim()) {
    throw new ProviderError('HETIBANK_AUTH_REQUIRED', 'Add the association’s HETIBANK platform API key to connect MLS data.', 401);
  }
  if (config.secret.length > 16_000 || !/^[\x21-\x7e]+$/.test(config.secret)) {
    throw new ProviderError('INVALID_CREDENTIAL', 'The HETIBANK platform API key is invalid.');
  }
}

function httpError(status: number): ProviderError {
  if (status === 401) return new ProviderError('HETIBANK_AUTH_REQUIRED', 'HETIBANK rejected the platform API key. Check or replace the association’s key.', status);
  if (status === 403) return new ProviderError('HETIBANK_ACCESS_DENIED', 'HETIBANK denied this MLS resource. Check the platform key’s MLS read scopes and any required subscriber authorization.', status);
  if (status === 404) return new ProviderError('HETIBANK_RECORD_NOT_FOUND', 'The requested MLS record was not found in HETIBANK.', status);
  if (status === 429) return new ProviderError('PROVIDER_RATE_LIMIT', 'HETIBANK’s request limit was reached. Wait a minute before trying again.', status);
  if (status >= 300 && status < 400) return new ProviderError('PROVIDER_REDIRECT_BLOCKED', 'HETIBANK redirected the MLS request. The platform key was not forwarded.', status);
  if (status === 400 || status === 422) return new ProviderError('HETIBANK_INVALID_SEARCH', 'HETIBANK could not run this search. Check the filters or narrow the search by city or ZIP code.', status);
  return new ProviderError('PROVIDER_REQUEST_FAILED', 'HETIBANK could not complete the MLS request. Try again later.', status);
}

async function safeJson(response: Response): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderError('PROVIDER_INVALID_RESPONSE', 'HETIBANK returned an empty response.');
  let bytes = 0, body = '';
  const decoder = new TextDecoder();
  try {
    if (Number(response.headers.get('content-length') || 0) > MAX_RESPONSE_BYTES) {
      throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE', 'HETIBANK returned too much data. Narrow the request.');
    }
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE', 'HETIBANK returned too much data. Narrow the request.');
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    let value: unknown;
    try { value = JSON.parse(body); } catch { throw new ProviderError('PROVIDER_INVALID_RESPONSE', 'HETIBANK returned invalid JSON.'); }
    if (!record(value) || value.error != null || value.isError === true || value.ok === false || value.success === false) {
      throw new ProviderError('PROVIDER_INVALID_RESPONSE', 'HETIBANK returned an invalid MLS response.');
    }
    return value;
  } finally { await reader.cancel().catch(() => {}); }
}

/** Fixed-host, bounded GET transport. Never follows redirects or retries without the key. */
export async function hetibankPlatformGet(config: HetibankPlatformConfig, resource: 'members' | 'offices' | 'properties', input: { key?: string; query?: URLSearchParams } = {}): Promise<Record<string, unknown>> {
  configured(config);
  if (!['members', 'offices', 'properties'].includes(resource) || (input.key !== undefined && !keySchema.safeParse(input.key).success)) {
    throw new ProviderError('HETIBANK_INVALID_SEARCH', 'Choose a valid MLS resource and record key.', 400);
  }
  const url = new URL(`${HETIBANK_PLATFORM_ENDPOINT}/${resource}${input.key === undefined ? '' : `/${encodeURIComponent(input.key)}`}`);
  if (input.query) url.search = input.query.toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_MS);
  try {
    const response = await fetch(url.toString(), {
      method: 'GET', headers: { 'X-API-Key': config.secret, Accept: 'application/json' },
      redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw httpError(response.status);
    }
    return await safeJson(response);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(controller.signal.aborted ? 'PROVIDER_TIMEOUT' : 'PROVIDER_UNREACHABLE', controller.signal.aborted ? 'HETIBANK timed out. Try again later.' : 'HETIBANK could not be reached. Try again later.');
  } finally { clearTimeout(timer); }
}

function invalidPropertyResponse(): never {
  throw new ProviderError('HETIBANK_PROPERTY_INVALID_RESPONSE', 'HETIBANK did not return valid MLS property records. Listing readiness has not been confirmed.');
}
function property(value: unknown): Record<string, unknown> {
  const parsed = propertySchema.safeParse(value);
  if (!parsed.success) invalidPropertyResponse();
  return parsed.data;
}
function propertyPage(value: Record<string, unknown>, limit: number): Record<string, unknown>[] {
  if (!Array.isArray(value.data) || value.data.length > limit
    || !(value.next_cursor === null || (typeof value.next_cursor === 'string' && /^[A-Za-z0-9_-]{1,300}$/.test(value.next_cursor)))
    || (value.next_cursor !== null && value.data.length !== limit)) invalidPropertyResponse();
  const rows = value.data.map(property);
  if (rows.some(row => row.standard_status !== 'Active') || new Set(rows.map(row => row.listing_key)).size !== rows.length) invalidPropertyResponse();
  return rows;
}

/** A real resource read verifies scope only. It does not certify IDX display permission. */
export async function probeHetibankProperties(config: HetibankPlatformConfig): Promise<{ properties: true }> {
  propertyPage(await hetibankPlatformGet(config, 'properties', { query: new URLSearchParams({ status: 'Active', limit: '1' }) }), 1);
  return { properties: true };
}

// The REST API exposes snake_case governed source fields. Copy only actual
// values, including absent/null/false display grants; never infer a grant from
// a successful scope check, an Active status, or the presence of an address.
const RESO_FIELDS: ReadonlyArray<readonly [string, string]> = [
  ['listing_key', 'ListingKey'], ['listing_id', 'ListingId'], ['standard_status', 'StandardStatus'],
  ['property_type', 'PropertyType'], ['property_sub_type', 'PropertySubType'], ['unparsed_address', 'UnparsedAddress'],
  ['city', 'City'], ['state_or_province', 'StateOrProvince'], ['postal_code', 'PostalCode'], ['county_or_parish', 'CountyOrParish'], ['parcel_number', 'ParcelNumber'],
  ['list_price', 'ListPrice'], ['original_list_price', 'OriginalListPrice'], ['bedrooms', 'BedroomsTotal'], ['bathrooms', 'BathroomsTotalDecimal'],
  ['living_area', 'LivingArea'], ['living_area_units', 'LivingAreaUnits'], ['lot_size_acres', 'LotSizeAcres'], ['year_built', 'YearBuilt'],
  ['stories_total', 'StoriesTotal'], ['garage_spaces', 'GarageSpaces'], ['number_of_units', 'NumberOfUnitsTotal'], ['floor_number', 'EntryLevel'],
  ['days_on_market', 'DaysOnMarket'], ['latitude', 'Latitude'], ['longitude', 'Longitude'], ['building_name', 'BuildingName'], ['zoning', 'Zoning'],
  ['listing_terms', 'ListingTerms'], ['public_remarks', 'PublicRemarks'], ['list_date', 'ListingContractDate'],
  ['list_agent_key', 'ListAgentKey'], ['list_agent_name', 'ListAgentFullName'], ['list_agent_first_name', 'ListAgentFirstName'], ['list_agent_last_name', 'ListAgentLastName'],
  ['list_agent_email', 'ListAgentEmail'], ['list_agent_direct_phone', 'ListAgentDirectPhone'], ['list_agent_office_phone', 'ListAgentOfficePhone'],
  ['list_office_key', 'ListOfficeKey'], ['list_office_name', 'ListOfficeName'], ['list_office_email', 'ListOfficeEmail'], ['list_office_phone', 'ListOfficePhone'],
  ['originating_system_name', 'OriginatingSystemName'], ['originating_system_key', 'OriginatingSystemKey'], ['status_change_timestamp', 'StatusChangeTimestamp'],
  ['updated_at', 'ModificationTimestamp'], ['modification_timestamp', 'ModificationTimestamp'], ['photo_url', 'PhotoURL'],
  ['listing_url', 'ListingURL'], ['original_entry_url', 'OriginalEntryURL'],
  ['internet_entire_listing_display_yn', 'InternetEntireListingDisplayYN'], ['internet_address_display_yn', 'InternetAddressDisplayYN'],
  ['land_lot_size_area', 'LotSizeArea'], ['land_lot_size_square_feet', 'LotSizeSquareFeet'], ['land_lot_size_units', 'LotSizeUnits'],
  ['land_lot_size_dimensions', 'LotSizeDimensions'], ['land_lot_size_source', 'LotSizeSource'], ['land_zoning_description', 'ZoningDescription'],
  ['land_current_use', 'CurrentUse'], ['land_possible_use', 'PossibleUse'], ['land_lot_features', 'LotFeatures'], ['land_frontage_length', 'FrontageLength'],
  ['land_frontage_type', 'FrontageType'], ['land_road_frontage_type', 'RoadFrontageType'], ['land_number_of_lots', 'NumberOfLots'],
  ['land_topography', 'Topography'], ['land_fencing', 'Fencing'], ['land_horse_yn', 'HorseYN'], ['land_additional_parcels_yn', 'AdditionalParcelsYN'],
  ['land_additional_parcels_description', 'AdditionalParcelsDescription'], ['land_irrigation_source', 'IrrigationSource'],
  ['land_irrigation_water_rights_acres', 'IrrigationWaterRightsAcres'], ['land_irrigation_water_rights_yn', 'IrrigationWaterRightsYN'],
  ['land_water_source', 'WaterSource'], ['land_sewer', 'Sewer'], ['land_utilities', 'Utilities'],
  ['land_distance_to_water_numeric', 'DistanceToWaterNumeric'], ['land_distance_to_water_units', 'DistanceToWaterUnits'],
  ['land_distance_to_sewer_numeric', 'DistanceToSewerNumeric'], ['land_distance_to_sewer_units', 'DistanceToSewerUnits'],
  ['land_road_surface_type', 'RoadSurfaceType'], ['land_road_responsibility', 'RoadResponsibility'],
  ['land_waterfront_yn', 'WaterfrontYN'], ['land_waterfront_features', 'WaterfrontFeatures'], ['land_lease_yn', 'LandLeaseYN'],
];
function resoProperty(row: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [source, target] of RESO_FIELDS) {
    if (Object.hasOwn(row, source)) output[target] = row[source];
    else if (!Object.hasOwn(output, target) && Object.hasOwn(row, target)) output[target] = row[target];
  }
  return output;
}
async function propertyDetail(config: HetibankPlatformConfig, listingKey: string): Promise<Record<string, unknown>> {
  const result = await hetibankPlatformGet(config, 'properties', { key: listingKey });
  const row = property(result.data);
  if (row.listing_key !== listingKey) invalidPropertyResponse();
  return row;
}

/** A bounded search followed by exact full records; the caller still enforces its approved display policy. */
export async function searchHetibankListings(config: HetibankPlatformConfig, input: HetibankListingSearch = {}): Promise<Record<string, unknown>[]> {
  const parsed = searchSchema.safeParse(input);
  if (!parsed.success) throw new ProviderError('HETIBANK_INVALID_SEARCH', 'Check the property filters and select between 1 and 20 listings.', 400);
  const criteria = parsed.data;
  if (criteria.listingKey) return [resoProperty(await propertyDetail(config, criteria.listingKey))];
  const query = new URLSearchParams({ status: 'Active', limit: String(criteria.limit) });
  if (criteria.city) query.set('city', criteria.city);
  if (criteria.postalCode) query.set('postal_code', criteria.postalCode);
  if (criteria.minPrice !== undefined) query.set('min_price', String(criteria.minPrice));
  if (criteria.maxPrice !== undefined) query.set('max_price', String(criteria.maxPrice));
  if (criteria.bedrooms !== undefined) query.set('min_beds', String(criteria.bedrooms));
  const rows = propertyPage(await hetibankPlatformGet(config, 'properties', { query }), criteria.limit);
  const details = await Promise.all(rows.map(row => propertyDetail(config, row.listing_key as string)));
  return details.map(resoProperty);
}
