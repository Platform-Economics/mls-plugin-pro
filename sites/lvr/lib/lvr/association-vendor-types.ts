export type VendorCategory = 'crm' | 'transaction' | 'listing' | 'other';
export type VendorStatus = 'approved' | 'review' | 'suspended';
export type VendorCapabilityKey = 'contact.create' | 'transaction.create' | 'listing.search' | 'listing.detail' | 'directory.members' | 'directory.offices' | 'member.detail';
export type VendorFieldSource = 'client.name' | 'client.email' | 'transaction.title' | 'request.idempotencyKey'
  | 'search.city' | 'search.postalCode' | 'search.minPrice' | 'search.maxPrice' | 'search.bedrooms' | 'search.limit' | 'search.status' | 'listing.key'
  | 'directory.q' | 'directory.offset' | 'directory.limit' | 'member.key';
export interface VendorTrestleMetadata {
  TRESTLE_API_URL: string;
  TRESTLE_RETS_ID: string;
  TRESTLE_TOKEN_URL: string;
}
export interface VendorCapability {
  key: VendorCapabilityKey;
  tool: string;
  fields: { path: string; source: VendorFieldSource }[];
}
export const VENDOR_CAPABILITY_LABELS: Record<VendorCapabilityKey, string> = {
  'contact.create': 'Save an accepted client to CRM',
  'transaction.create': 'Create a client transaction workspace',
  'listing.search': 'Search governed MLS listings',
  'listing.detail': 'Read one governed MLS listing',
  'directory.members': 'Read MLS membership records',
  'directory.offices': 'Read MLS office records',
  'member.detail': 'Verify one MLS member record',
};
export interface AssociationVendor {
  id: string;
  name: string;
  category: VendorCategory;
  description: string;
  website: string;
  mcpEndpoint: string;
  status: VendorStatus;
  revision: number;
  authMethod: 'bearer';
  capabilities: VendorCapability[];
  trestleMetadata: VendorTrestleMetadata;
  monthlyPriceCents: number;
  createdAt: string;
  updatedAt: string;
}
export type VendorInput = Pick<AssociationVendor, 'name' | 'category' | 'description' | 'website' | 'mcpEndpoint' | 'status'> & Partial<Pick<AssociationVendor, 'authMethod' | 'capabilities' | 'trestleMetadata' | 'monthlyPriceCents'>>;
export interface AssociationVendorState { items: AssociationVendor[]; }

// Suggested profiles are not approvals, connections, or claims that an MCP endpoint exists.
export const VENDOR_SUGGESTIONS: VendorInput[] = [
  { name: 'Dotloop', category: 'transaction', description: 'Transaction documents and collaboration.', website: 'https://www.dotloop.com/', mcpEndpoint: '', status: 'review' },
  { name: 'Follow Up Boss', category: 'crm', description: 'Client relationship management and follow-up.', website: 'https://www.followupboss.com/', mcpEndpoint: '', status: 'review' },
];
export const VENDOR_CATEGORY_LABELS: Record<VendorCategory, string> = { crm: 'CRM', transaction: 'Transaction management', listing: 'Listing data', other: 'Other' };
export const VENDOR_STATUS_LABELS: Record<VendorStatus, string> = { approved: 'Approved', review: 'In review', suspended: 'Suspended' };
