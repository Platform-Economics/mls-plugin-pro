export type Role = 'admin' | 'broker' | 'agent' | 'consumer' | 'pending';
export type IntegrationKind = 'trestle' | 'mls' | 'highlevel' | 'dotloop';
export interface Profile {
  userId: string; email: string; displayName: string; role: Role;
  memberId: string; licenseNumber: string; brokerageId: string;
  phone: string; phoneVerified: boolean; contactEmail: string; contactEmailVerified: boolean;
  membershipStatus: 'pending' | 'active' | 'suspended'; updatedAt: string;
  membershipMethod?: 'credential' | 'directory' | 'none';
}
export interface FeedPolicy {
  approved: boolean; sourceName: string; sourceAgreement: string; ruleVersion: string;
  requireAttribution: true; allowListingSearch: boolean; allowClientInvites: boolean;
  allowCrmWrites: boolean; allowDotloopWrites: boolean; maxResults: number;
  allowedStatuses: string[]; refreshHours: number;
  idxDisclosure: string; idxIconUrl: string; copyright: string;
  approvedHosts: string[];
  approvedWriteTools: string[];
  deniedVendorCapabilities?: string[];
}
export interface Integration {
  id: string; kind: IntegrationKind; endpoint: string; clientId: string;
  enabled: boolean; secretConfigured: boolean; status: 'unconfigured'|'configured'|'connected'|'error'|'disconnected';
  searchTool: string; detailTool: string; writeTool: string; allowWrites: boolean;
  lastCheckedAt: string|null; lastError: string|null; updatedAt: string;
}
export interface Listing {
  listingKey: string; address: string; price: number|null; bedrooms: number|null;
  bathrooms: number|null; sqft: number|null; status: string; photoUrl: string|null;
  sourceName: string; listingBroker: string; listingAgent: string; contact: string;
  idxDisclosure: string; idxIconUrl: string; copyright: string; lastUpdated: string|null;
  detailUrl: string|null;
}
export interface Invitation {
  id: string; email: string; clientName: string; agentName: string; status: string;
  createdAt: string; expiresAt: string; acceptedAt: string|null; providerId: string|null;
}
export interface ClientRelationship {
  id: string; clientName: string; email: string; agentName: string;
  status: string; acceptedAt: string;
}
export interface Member {
  memberId: string; licenseNumber: string; email: string; phone: string; displayName: string;
  brokerageId: string; role: 'agent'|'broker'; active: boolean;
}
export interface AuditEvent {
  id: string; action: string; outcome: string; createdAt: string; detail: string;
}
export type DeliveryField = 'accountSid' | 'authToken' | 'serviceSid' | 'messagingServiceSid' | 'sendgridApiKey' | 'from';
export interface DeliveryConfigurationStatus {
  configured: Record<DeliveryField, boolean>;
  phoneVerification: boolean; emailDelivery: boolean; smsInvitations: boolean; updatedAt: string|null;
}
export interface Workspace {
  governance?: {version:number;hash:string;publishedAt:string}|null;
  baseAssociationPolicy?: FeedPolicy;
  profile: Profile; integrations: Integration[]; policy: FeedPolicy;
  associationPolicy: FeedPolicy; brokerPolicy: Partial<FeedPolicy>|null;
  invitations: Invitation[]; clients: ClientRelationship[]; members: Member[]; audit: AuditEvent[];
  services: { phoneVerification: boolean; emailDelivery: boolean; vault: boolean };
  delivery: DeliveryConfigurationStatus|null;
  setupUrl: string; activeAgent: {name:string; memberId:string; brokerageId:string}|null;
  permissions: {manageAssociation:boolean;manageBroker:boolean;search:boolean;invite:boolean};
}
