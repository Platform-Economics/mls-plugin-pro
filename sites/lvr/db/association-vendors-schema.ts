import { integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const associationVendors = sqliteTable('association_vendors', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  nameKey: text('name_key').notNull(),
  category: text('category').notNull(),
  description: text('description').notNull().default(''),
  website: text('website').notNull(),
  mcpEndpoint: text('mcp_endpoint').notNull().default(''),
  status: text('status').notNull(),
  revision: integer('revision').notNull().default(1),
  authMethod: text('auth_method').notNull().default('bearer'),
  capabilities: text('capabilities').notNull().default('[]'),
  trestleMetadata: text('trestle_metadata').notNull().default('{}'),
  monthlyPriceCents: integer('monthly_price_cents').notNull().default(0),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, t => [uniqueIndex('association_vendor_name').on(t.nameKey)]);
