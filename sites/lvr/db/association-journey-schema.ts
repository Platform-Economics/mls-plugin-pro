import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const associationJourneys = sqliteTable('association_journeys', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  inputHash: text('input_hash').notNull().default(''),
  status: text('status').notNull().default('pending'),
  stage: text('stage').notNull().default('connect'),
  autoEnabled: integer('auto_enabled').notNull().default(1),
  paused: integer('paused').notNull().default(0),
  generationId: text('generation_id'),
  benchmarkId: text('benchmark_id'),
  providerReceipt: text('provider_receipt').notNull().default('{}'),
  publishedVersion: integer('published_version'),
  errorCode: text('error_code'),
  error: text('error'),
  retryCount: integer('retry_count').notNull().default(0),
  leaseToken: text('lease_token'),
  leaseUntil: text('lease_until'),
  backgroundHeartbeat: text('background_heartbeat'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});
