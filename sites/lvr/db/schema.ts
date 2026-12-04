import { integer, sqliteTable, text, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

export * from './governance-schema';
export * from './association-members-schema';
export * from './association-vendors-schema';
export * from './marketplace-schema';
export * from './member-directory-schema';

export const profiles = sqliteTable('profiles', {
  userId: text('user_id').primaryKey(), email: text('email').notNull(),
  displayName: text('display_name').notNull(), memberId: text('member_id').notNull().default(''),
  licenseNumber: text('license_number').notNull().default(''), brokerageId: text('brokerage_id').notNull().default(''),
  phone: text('phone').notNull().default(''), phoneVerified: integer('phone_verified').notNull().default(0),
  contactEmail: text('contact_email').notNull(), contactEmailVerified: integer('contact_email_verified').notNull().default(1),
  updatedAt: text('updated_at').notNull(),
});
export const members = sqliteTable('members', {
  memberId: text('member_id').primaryKey(), email: text('email').notNull(), displayName: text('display_name').notNull(),
  phone: text('phone').notNull().default(''),
  licenseNumber: text('license_number').notNull(), brokerageId: text('brokerage_id').notNull(),
  officeName: text('office_name').notNull().default(''),
  role: text('role').notNull(), active: integer('active').notNull().default(1), updatedAt: text('updated_at').notNull(),
}, (t) => [uniqueIndex('members_email_unique').on(t.email)]);
export const memberAccessChallenges = sqliteTable('member_access_challenges', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(), memberId: text('member_id').notNull(),
  channel: text('channel').notNull(), target: text('target').notNull(), memberRevision: text('member_revision').notNull(),
  codeHash: text('code_hash').notNull().default(''), status: text('status').notNull(), providerId: text('provider_id'),
  attempts: integer('attempts').notNull().default(0), expiresAt: text('expires_at').notNull(), createdAt: text('created_at').notNull(),
}, (t) => [index('member_access_owner_created').on(t.ownerId,t.createdAt), index('member_access_member_created').on(t.memberId,t.createdAt), index('member_access_target_created').on(t.target,t.createdAt)]);
export const memberBindings = sqliteTable('member_bindings', {
  ownerId: text('owner_id').primaryKey(), memberId: text('member_id').notNull(), memberRevision: text('member_revision').notNull(), verifiedAt: text('verified_at').notNull(),
}, (t) => [uniqueIndex('member_bindings_member_unique').on(t.memberId)]);
export const dashboardAccess = sqliteTable('dashboard_access', {
  ownerId: text('owner_id').primaryKey(), memberId: text('member_id').notNull(), memberRevision: text('member_revision').notNull(),
  challengeId: text('challenge_id').notNull(), verifiedAt: text('verified_at').notNull(), expiresAt: text('expires_at').notNull(),
});
export const policies = sqliteTable('policies', {
  id: text('id').primaryKey(), data: text('data').notNull(), updatedBy: text('updated_by').notNull(), updatedAt: text('updated_at').notNull(),
});
export const integrations = sqliteTable('integrations', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(), kind: text('kind').notNull(),
  endpoint: text('endpoint').notNull().default(''), clientId: text('client_id').notNull().default(''),
  secretCipher: text('secret_cipher').notNull().default(''), enabled: integer('enabled').notNull().default(0),
  status: text('status').notNull().default('configured'), config: text('config').notNull().default('{}'),
  lastCheckedAt: text('last_checked_at'), lastError: text('last_error'), updatedAt: text('updated_at').notNull(),
}, (t) => [uniqueIndex('integration_owner_kind').on(t.ownerId,t.kind)]);
export const verifications = sqliteTable('verifications', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(), channel: text('channel').notNull(),
  target: text('target').notNull(), codeHash: text('code_hash').notNull().default(''), status: text('status').notNull(),
  attempts: integer('attempts').notNull().default(0), expiresAt: text('expires_at').notNull(), createdAt: text('created_at').notNull(),
});
export const invitations = sqliteTable('invitations', {
  id: text('id').primaryKey(), agentId: text('agent_id').notNull(), email: text('email').notNull(), clientName: text('client_name').notNull(),
  tokenHash: text('token_hash').notNull(), tokenCipher: text('token_cipher').notNull(),
  status: text('status').notNull().default('prepared'), providerId: text('provider_id'),
  createdAt: text('created_at').notNull(), expiresAt: text('expires_at').notNull(), acceptedAt: text('accepted_at'),
}, (t) => [uniqueIndex('invitation_token_hash').on(t.tokenHash),index('invitations_agent').on(t.agentId)]);
export const relationships = sqliteTable('relationships', {
  clientId: text('client_id').primaryKey(), agentId: text('agent_id').notNull(), invitationId: text('invitation_id').notNull(),
  clientName: text('client_name').notNull(), email: text('email').notNull(), status: text('status').notNull().default('active'),
  acceptedAt: text('accepted_at').notNull(),
});
export const audit = sqliteTable('audit_events', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(), brokerageId: text('brokerage_id').notNull().default(''),
  action: text('action').notNull(), outcome: text('outcome').notNull(), detail: text('detail').notNull(), createdAt: text('created_at').notNull(),
}, (t) => [index('audit_owner_date').on(t.ownerId,t.createdAt)]);
export const operations = sqliteTable('operations', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(), action: text('action').notNull(), requestHash: text('request_hash').notNull(),
  status: text('status').notNull(), receipt: text('receipt'), createdAt: text('created_at').notNull(),
});

export * from './association-benchmarks-schema';
export * from './association-journey-schema';
