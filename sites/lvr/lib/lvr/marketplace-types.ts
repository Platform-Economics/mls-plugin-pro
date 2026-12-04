import type { AssociationVendor, VendorCapabilityKey } from './association-vendor-types';

export type VendorConnectionScope = 'account' | 'association';
export type VendorCapabilityStatus = Partial<Record<VendorCapabilityKey, { available: boolean; message?: string }>>;

export interface VendorConnection {
  id:string; vendorId:string; status:string; enabled:boolean; secretConfigured:boolean;
  revision:number; vendorRevision:number; lastCheckedAt:string|null; lastError:string|null;
  requiresRetest:boolean;
  accountStatus:'inactive'|'active'|'error';
  capabilityStatus:VendorCapabilityStatus;
  billing:{status:string; validUntil:string|null; cancelAtPeriodEnd:boolean; mode:'test'|'live'|null; riskHold:boolean};
}
export interface MarketplaceItem { vendor:AssociationVendor; connection:VendorConnection|null; selectable:boolean; configurable:boolean; listingSelected:boolean; }
export interface MarketplaceState {
  items:MarketplaceItem[];
  billing:{configured:boolean; mode:'test'|'live'|null};
  billingScope:VendorConnectionScope;
  scope:VendorConnectionScope;
  selectedListingVendorId:string|null;
  legacyConnections:number;
}
export interface BillingSettingsStatus {
  apiKeyConfigured:boolean; webhookSecretConfigured:boolean; configured:boolean;
  mode:'test'|'live'|null; webhookUrl:string; portalConfigurationId:string; updatedAt:string|null;
}
