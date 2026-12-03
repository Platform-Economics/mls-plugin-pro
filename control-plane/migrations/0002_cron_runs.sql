-- Every scheduled invocation records one row, so "the cron ran" is observable.
CREATE TABLE IF NOT EXISTS cron_runs (
  run_id TEXT PRIMARY KEY,
  ran_at TEXT NOT NULL,
  selected INTEGER NOT NULL DEFAULT 0,
  processed INTEGER NOT NULL DEFAULT 0,
  errors TEXT
);
