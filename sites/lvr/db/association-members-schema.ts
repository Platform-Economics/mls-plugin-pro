import { integer, sqliteTable, text, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

export const associationMemberSyncs = sqliteTable('association_member_syncs', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(),
  activeSlot: text('active_slot'), status: text('status').notNull(),
  nextOffset: integer('next_offset').notNull().default(0),
  projectionOffset: integer('projection_offset').notNull().default(0),
  total: integer('total'), provisioned: integer('provisioned').notNull().default(0),
  leaseToken: text('lease_token'), leaseUntil: text('lease_until'),
  lastError: text('last_error'), startedAt: text('started_at').notNull(),
  updatedAt: text('updated_at').notNull(), completedAt: text('completed_at'),
}, t => [uniqueIndex('association_sync_active').on(t.activeSlot), index('association_sync_completed').on(t.status, t.completedAt)]);

export const associationRoster = sqliteTable('association_roster', {
  id: text('id').primaryKey(), syncId: text('sync_id').notNull(), sourceKey: text('source_key').notNull(),
  sourceOffset: integer('source_offset').notNull(), memberId: text('member_id').notNull(),
  displayName: text('display_name').notNull(), email: text('email').notNull().default(''),
  phone: text('phone').notNull().default(''), licenseNumber: text('license_number').notNull().default(''),
  officeId: text('office_id').notNull().default(''), officeKey: text('office_key').notNull().default(''),
  officeName: text('office_name').notNull().default(''), sourceStatus: text('source_status').notNull().default(''),
  sourceType: text('source_type').notNull().default(''), active: integer('active').notNull().default(0),
  sourceUpdatedAt: text('source_updated_at'), sourceSyncedAt: text('source_synced_at'),
  eligible: integer('eligible').notNull().default(0), eligibilityReason: text('eligibility_reason').notNull().default('Source verification is in progress.'),
}, t => [uniqueIndex('association_roster_source').on(t.syncId, t.sourceKey), index('association_roster_member').on(t.syncId, t.memberId), index('association_roster_email').on(t.syncId, t.email), index('association_roster_phone').on(t.syncId, t.phone)]);

export const memberEnrollmentInvitations = sqliteTable('member_enrollment_invitations', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(), sourceKey: text('source_key').notNull(),
  memberId: text('member_id').notNull(), displayName: text('display_name').notNull(),
  channel: text('channel').notNull(), target: text('target').notNull(),
  sourceRevision: text('source_revision').notNull(), subject: text('subject').notNull(), body: text('body').notNull(),
  status: text('status').notNull(), providerId: text('provider_id'),
  createdAt: text('created_at').notNull(), expiresAt: text('expires_at').notNull(), submittedAt: text('submitted_at'),
}, t => [index('member_enrollment_source').on(t.sourceKey, t.createdAt), index('member_enrollment_owner').on(t.ownerId, t.createdAt)]);
