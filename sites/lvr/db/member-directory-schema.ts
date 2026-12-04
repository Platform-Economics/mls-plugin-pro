import { integer, sqliteTable, text, index } from 'drizzle-orm/sqlite-core';

// Visibility is an account's explicit choice for one verified registration.
// Provider credentials and personal contact details never belong in this table.
export const memberDirectoryPublications = sqliteTable('member_directory_publications', {
  ownerId: text('owner_id').primaryKey(),
  memberId: text('member_id').notNull().default(''),
  memberRevision: text('member_revision').notNull().default(''),
  visible: integer('visible').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
}, table => [index('member_directory_visible_member').on(table.visible, table.memberId)]);
