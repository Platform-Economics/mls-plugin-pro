-- Governance rules knowledge base.
--
-- One row per rule. A rule is a single obligation that changes what a plugin may
-- design or display on an AI website. Rules are not prose; each row must be
-- checkable, so it carries how it is enforced AND how an auditor verifies it.
--
-- The association is not controlling users here: it governs USE. So every rule
-- has a source (the agreement, or the platform baseline that stands in until the
-- agreement is loaded) and a per-infraction penalty.

CREATE TABLE IF NOT EXISTS rule_sources (
  source_id    TEXT PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('platform-baseline','association-contract','association-policy','statute','vendor-terms')),
  title        TEXT NOT NULL,
  -- Contract sources point at the object in R2 bucket lvr-governance-documents.
  r2_bucket    TEXT,
  r2_key       TEXT,
  sha256       TEXT,
  -- 'pending' is honest: the source is known to exist but has not been supplied,
  -- so any rule that would come from it is absent rather than invented.
  status       TEXT NOT NULL CHECK (status IN ('present','pending')),
  retrieved_at TEXT,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS governance_rules (
  rule_id      TEXT PRIMARY KEY,
  source_id    TEXT NOT NULL REFERENCES rule_sources(source_id),
  -- For contract-derived rules this is the extracted line number; for baseline
  -- rules it is the file:line of the enforcing code.
  evidence_ref TEXT NOT NULL,
  category     TEXT NOT NULL CHECK (category IN ('design','display','access','attribution','retention','billing','conduct','identity')),
  statement    TEXT NOT NULL CHECK (length(statement) BETWEEN 8 AND 400),
  requirement  TEXT NOT NULL CHECK (requirement IN ('must','must_not','may')),
  scope        TEXT NOT NULL CHECK (scope IN ('listing','member','vendor','plugin','agent','association','all')),
  enforcement  TEXT NOT NULL CHECK (enforcement IN ('server','display','contract','process')),
  audit_method TEXT NOT NULL,
  severity     TEXT NOT NULL CHECK (severity IN ('critical','major','minor')),
  penalty_usd  INTEGER NOT NULL DEFAULT 5000 CHECK (penalty_usd >= 0),
  status       TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft','published','retired')),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audits (
  audit_id      TEXT PRIMARY KEY,
  subject       TEXT NOT NULL,
  subject_ref   TEXT,
  ruleset_digest TEXT,
  status        TEXT NOT NULL DEFAULT 'complete' CHECK (status IN ('running','complete','failed')),
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  notes         TEXT
);

CREATE TABLE IF NOT EXISTS audit_findings (
  audit_id   TEXT NOT NULL REFERENCES audits(audit_id) ON DELETE CASCADE,
  rule_id    TEXT NOT NULL REFERENCES governance_rules(rule_id),
  -- not_verifiable is a first-class result: it means the surface does not expose
  -- the evidence, which is a finding about auditability, not a pass.
  result     TEXT NOT NULL CHECK (result IN ('pass','fail','not_verifiable','not_applicable')),
  evidence   TEXT NOT NULL,
  PRIMARY KEY (audit_id, rule_id)
);

CREATE INDEX IF NOT EXISTS idx_rules_category ON governance_rules (category);
CREATE INDEX IF NOT EXISTS idx_rules_scope    ON governance_rules (scope);
CREATE INDEX IF NOT EXISTS idx_rules_status   ON governance_rules (status);
CREATE INDEX IF NOT EXISTS idx_findings_rule  ON audit_findings (rule_id);

-- Exposure per audit: one infraction per 'fail'.
CREATE VIEW IF NOT EXISTS v_audit_summary AS
SELECT
  a.audit_id,
  a.subject,
  COUNT(f.rule_id)                                                        AS rules_checked,
  SUM(CASE WHEN f.result = 'pass' THEN 1 ELSE 0 END)                      AS passed,
  SUM(CASE WHEN f.result = 'fail' THEN 1 ELSE 0 END)                      AS failed,
  SUM(CASE WHEN f.result = 'not_verifiable' THEN 1 ELSE 0 END)            AS not_verifiable,
  SUM(CASE WHEN f.result = 'not_applicable' THEN 1 ELSE 0 END)            AS not_applicable,
  COALESCE(SUM(CASE WHEN f.result = 'fail' THEN r.penalty_usd ELSE 0 END), 0) AS exposure_usd
FROM audits a
LEFT JOIN audit_findings f ON f.audit_id = a.audit_id
LEFT JOIN governance_rules r ON r.rule_id = f.rule_id
GROUP BY a.audit_id, a.subject;

-- The design guideline source: every rule that changes how a plugin looks or
-- presents data.
CREATE VIEW IF NOT EXISTS v_design_rules AS
SELECT rule_id, category, requirement, scope, statement, enforcement, audit_method, severity, penalty_usd
FROM governance_rules
WHERE status = 'published' AND category IN ('design','display','attribution')
ORDER BY
  CASE severity WHEN 'critical' THEN 0 WHEN 'major' THEN 1 ELSE 2 END,
  rule_id;
