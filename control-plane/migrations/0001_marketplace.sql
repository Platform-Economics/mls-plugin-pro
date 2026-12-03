-- Runtime store for the association marketplace (D1 lvr-c6-governance).
-- Declared records live in git; runtime state lives here.

CREATE TABLE IF NOT EXISTS vendors (
  vendor_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','suspended')),
  pricing_monthly_usd INTEGER NOT NULL DEFAULT 10,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vendor_mcp_servers (
  vendor_id TEXT NOT NULL REFERENCES vendors(vendor_id),
  server_id TEXT NOT NULL,
  url TEXT NOT NULL,
  transport TEXT NOT NULL DEFAULT 'streamable-http',
  auth TEXT NOT NULL CHECK (auth IN ('oauth','apikey','anonymous')),
  PRIMARY KEY (vendor_id, server_id)
);

CREATE TABLE IF NOT EXISTS agents (
  agent_id TEXT PRIMARY KEY,
  association_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  brokerage_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','verified','active','suspended')),
  trestle_credential_ref TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS integrations (
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  vendor_id TEXT NOT NULL REFERENCES vendors(vendor_id),
  monthly_usd INTEGER NOT NULL DEFAULT 10,
  status TEXT NOT NULL CHECK (status IN ('pending','active','suspended','revoked')),
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  billing_status TEXT NOT NULL DEFAULT 'none'
    CHECK (billing_status IN ('none','active','past_due','canceled','incomplete')),
  entitlement_active INTEGER NOT NULL DEFAULT 0 CHECK (entitlement_active IN (0,1)),
  current_period_end TEXT,
  last_event_id TEXT,
  last_webhook_at TEXT,
  PRIMARY KEY (agent_id, vendor_id)
);

CREATE TABLE IF NOT EXISTS billing_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  received_at TEXT NOT NULL,
  payload_digest TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS feed_access_checks (
  check_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  check_day TEXT NOT NULL,              -- YYYY-MM-DD (UTC)
  checked_at TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('active','invalid_credentials','unauthorized','upstream_error','not_configured')),
  http_token INTEGER,
  http_data INTEGER,
  latency_ms INTEGER NOT NULL,
  evidence_digest TEXT NOT NULL,
  detail TEXT,
  UNIQUE (agent_id, check_day)
);

CREATE INDEX IF NOT EXISTS idx_feed_agent_checked ON feed_access_checks (agent_id, checked_at DESC);

CREATE TABLE IF NOT EXISTS plugins (
  plugin_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  status TEXT NOT NULL CHECK (status IN ('draft','generated','submitted','published','revoked')),
  artifact_key TEXT,
  artifact_sha256 TEXT,
  generated_at TEXT,
  definition_json TEXT NOT NULL
);
