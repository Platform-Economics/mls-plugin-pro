import { integer, sqliteTable, text, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const associationBenchmarkRuns = sqliteTable('association_benchmark_runs', {
  id: text('id').primaryKey(), kind: text('kind').notNull(), createdBy: text('created_by').notNull(),
  status: text('status').notNull(), scenarioIds: text('scenario_ids').notNull(), scenarios: text('scenarios').notNull(),
  suiteVersion: text('suite_version').notNull(), model: text('model').notNull(),
  policySource: text('policy_source').notNull(), policyLabel: text('policy_label').notNull(), policyHash: text('policy_hash').notNull(), policySnapshot: text('policy_snapshot').notNull(),
  compareBaseline: integer('compare_baseline').notNull().default(1), completed: integer('completed').notNull().default(0), total: integer('total').notNull(),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  pendingResponse: text('pending_response'),
  leaseToken: text('lease_token'), leaseUntil: text('lease_until'), error: text('error'),
  createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(),
}, t => [index('association_benchmark_runs_created').on(t.createdAt)]);

export const associationBenchmarkResults = sqliteTable('association_benchmark_results', {
  id: text('id').primaryKey(), runId: text('run_id').notNull(), stepIndex: integer('step_index').notNull(),
  scenarioId: text('scenario_id').notNull(), stageId: text('stage_id').notNull(), lane: text('lane').notNull(),
  status: text('status').notNull(), payload: text('payload').notNull(), createdAt: text('created_at').notNull(),
}, t => [uniqueIndex('association_benchmark_step').on(t.runId, t.stepIndex), index('association_benchmark_result_run').on(t.runId)]);
