import { integer, sqliteTable, text, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

export const governanceDocuments = sqliteTable('governance_documents', {
  id: text('id').primaryKey(), title: text('title').notNull(), filename: text('filename').notNull(),
  mediaType: text('media_type').notNull(), byteLength: integer('byte_length').notNull(),
  originalKey: text('original_key').notNull(), sourceHash: text('source_hash').notNull().default(''),
  extractedKey: text('extracted_key'), textHash: text('text_hash'), extractionVersion: text('extraction_version'),
  status: text('status').notNull(), active: integer('active').notNull().default(1),
  pageCount: integer('page_count').notNull().default(0), lineCount: integer('line_count').notNull().default(0),
  error: text('error'), createdBy: text('created_by').notNull(), createdAt: text('created_at').notNull(),
  provenance: text('provenance').notNull().default('{}'),
  deletedAt: text('deleted_at'), deletedBy: text('deleted_by'),
  replacesId: text('replaces_id'), replacedById: text('replaced_by_id'),
});

export const governanceLines = sqliteTable('governance_lines', {
  id: text('id').primaryKey(), documentId: text('document_id').notNull(), lineNumber: integer('line_number').notNull(),
  pageNumber: integer('page_number'), content: text('content').notNull(),
}, t => [uniqueIndex('governance_document_line').on(t.documentId, t.lineNumber)]);

export const governanceJobs = sqliteTable('governance_jobs', {
  id: text('id').primaryKey(), createdBy: text('created_by').notNull(), status: text('status').notNull(),
  stage: text('stage').notNull(), documentIds: text('document_ids').notNull(), manifestHash: text('manifest_hash').notNull(),
  basePolicy: text('base_policy').notNull(), basePolicyHash: text('base_policy_hash').notNull(),
  expectedVersion: integer('expected_version').notNull(), model: text('model').notNull(),
  nextChunk: integer('next_chunk').notNull().default(0), chunkCount: integer('chunk_count').notNull(),
  candidates: text('candidates').notNull().default('[]'), coverage: text('coverage').notNull().default('[]'),
  audit: text('audit'), compilation: text('compilation'), responseIds: text('response_ids').notNull().default('[]'),
  pendingResponse: text('pending_response'),
  attempts: integer('attempts').notNull().default(0), leaseToken: text('lease_token'), leaseUntil: text('lease_until'),
  error: text('error'), createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(),
}, t => [index('governance_jobs_created').on(t.createdAt)]);

export const governancePublications = sqliteTable('governance_publications', {
  id: text('id').primaryKey(), version: integer('version').notNull(), jobId: text('job_id').notNull(),
  sourceManifest: text('source_manifest').notNull(), manifestHash: text('manifest_hash').notNull(),
  bundleHash: text('bundle_hash').notNull(), policy: text('policy').notNull(), rules: text('rules').notNull(),
  termsText: text('terms_text').notNull(), validation: text('validation').notNull(),
  publishedBy: text('published_by').notNull(), publishedAt: text('published_at').notNull(),
}, t => [uniqueIndex('governance_publication_version').on(t.version), uniqueIndex('governance_publication_job').on(t.jobId)]);

export const governanceActive = sqliteTable('governance_active', {
  id: text('id').primaryKey(), publicationId: text('publication_id').notNull(), version: integer('version').notNull(),
});
