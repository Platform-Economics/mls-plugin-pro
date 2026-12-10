-- Vendor registry for MCP plugin servers.
--
-- Shaped after the DeepSeek Marketplace plugin profile so the two catalogues read
-- alike: publisher/company, name/title, description/summary, tags, verification,
-- tools, rating {average, count}, reviewCount, installs, source, timestamps.
--
-- Two deliberate choices:
--   1. Ratings are NOT stored columns. They are derived from `reviews` through
--      v_mcp_ratings, so an average can never drift away from the rows behind it.
--   2. `reviews` has UNIQUE (mcp_id, author_id): one review per author per MCP,
--      enforced by the database rather than by the application.
--
-- Declared records live in git (vendors/, docs/discovery/); this database holds
-- the served copy plus the reviews that arrive at runtime.

CREATE TABLE IF NOT EXISTS companies (
  company_id  TEXT PRIMARY KEY,               -- stable slug, e.g. 'followupboss'
  name        TEXT NOT NULL,                  -- company name
  slug        TEXT NOT NULL UNIQUE,
  website     TEXT,
  category    TEXT,
  summary     TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_servers (
  mcp_id            TEXT PRIMARY KEY,
  company_id        TEXT NOT NULL REFERENCES companies(company_id) ON DELETE CASCADE,
  title             TEXT NOT NULL,            -- MCP title
  summary           TEXT NOT NULL,            -- MCP summary (one or two sentences)
  details           TEXT,                     -- MCP details (the long form)
  endpoint_url      TEXT,
  endpoint_template TEXT,                     -- tenant-scoped URLs are not fetchable
  transport         TEXT CHECK (transport IS NULL OR transport IN ('streamable-http','sse','stdio')),
  auth              TEXT CHECK (auth IS NULL OR auth IN ('oauth','apikey','anonymous','unknown')),
  availability      TEXT CHECK (availability IS NULL OR availability IN ('public','beta','partner-gated','paid-tier','unknown')),
  classification    TEXT,
  verification      TEXT NOT NULL DEFAULT 'unverified'
                      CHECK (verification IN ('unverified','docs-verified','probe-verified','runtime-verified')),
  probe_status      INTEGER,                  -- HTTP status seen in the last probe
  installs          INTEGER NOT NULL DEFAULT 0,
  first_seen_at     TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  CHECK (endpoint_url IS NULL OR endpoint_url LIKE 'https://%')
);

CREATE TABLE IF NOT EXISTS mcp_tools (
  mcp_id TEXT NOT NULL REFERENCES mcp_servers(mcp_id) ON DELETE CASCADE,
  name   TEXT NOT NULL,
  -- observed: returned by tools/list on a live server. documented: named in vendor docs.
  source TEXT NOT NULL DEFAULT 'documented' CHECK (source IN ('observed','documented')),
  PRIMARY KEY (mcp_id, name)
);

CREATE TABLE IF NOT EXISTS mcp_tags (
  mcp_id TEXT NOT NULL REFERENCES mcp_servers(mcp_id) ON DELETE CASCADE,
  tag    TEXT NOT NULL,
  PRIMARY KEY (mcp_id, tag)
);

CREATE TABLE IF NOT EXISTS reviews (
  review_id   TEXT PRIMARY KEY,
  mcp_id      TEXT NOT NULL REFERENCES mcp_servers(mcp_id) ON DELETE CASCADE,
  author_id   TEXT NOT NULL,
  author_name TEXT NOT NULL,
  rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  title       TEXT,
  body        TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  status      TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published','hidden')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (mcp_id, author_id)
);

CREATE TABLE IF NOT EXISTS review_votes (
  review_id  TEXT NOT NULL REFERENCES reviews(review_id) ON DELETE CASCADE,
  voter_id   TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (review_id, voter_id)
);

CREATE INDEX IF NOT EXISTS idx_mcp_company       ON mcp_servers (company_id);
CREATE INDEX IF NOT EXISTS idx_mcp_availability  ON mcp_servers (availability);
CREATE INDEX IF NOT EXISTS idx_mcp_title         ON mcp_servers (title);
CREATE INDEX IF NOT EXISTS idx_tools_mcp         ON mcp_tools (mcp_id);
CREATE INDEX IF NOT EXISTS idx_tags_tag          ON mcp_tags (tag);
CREATE INDEX IF NOT EXISTS idx_reviews_mcp       ON reviews (mcp_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reviews_status    ON reviews (status);

-- Derived rating aggregate. One row per MCP, including MCPs with no reviews.
CREATE VIEW IF NOT EXISTS v_mcp_ratings AS
SELECT
  m.mcp_id,
  COALESCE(ROUND(AVG(r.rating), 2), 0) AS rating_average,
  COUNT(r.review_id)                   AS rating_count
FROM mcp_servers m
LEFT JOIN reviews r
  ON r.mcp_id = m.mcp_id
 AND r.status = 'published'
GROUP BY m.mcp_id;

-- Reviews with their helpful-vote count, derived rather than stored.
CREATE VIEW IF NOT EXISTS v_reviews AS
SELECT
  r.review_id, r.mcp_id, r.author_id, r.author_name, r.rating,
  r.title, r.body, r.status, r.created_at, r.updated_at,
  (SELECT COUNT(*) FROM review_votes v WHERE v.review_id = r.review_id) AS helpful_count
FROM reviews r;

-- The read model the API serves for list and detail.
CREATE VIEW IF NOT EXISTS v_mcp_catalog AS
SELECT
  m.mcp_id,
  m.company_id,
  c.name        AS company_name,
  c.website     AS company_website,
  c.category,
  m.title,
  m.summary,
  m.details,
  m.endpoint_url,
  m.endpoint_template,
  m.transport,
  m.auth,
  m.availability,
  m.classification,
  m.verification,
  m.probe_status,
  m.installs,
  m.first_seen_at,
  m.updated_at,
  COALESCE(v.rating_average, 0) AS rating_average,
  COALESCE(v.rating_count, 0)   AS rating_count,
  (SELECT COUNT(*) FROM mcp_tools t WHERE t.mcp_id = m.mcp_id) AS tool_count,
  (SELECT COUNT(*) FROM reviews rr WHERE rr.mcp_id = m.mcp_id AND rr.status = 'published') AS review_count,
  (SELECT group_concat(tag, ',') FROM (SELECT tag FROM mcp_tags WHERE mcp_id = m.mcp_id ORDER BY tag)) AS tags
FROM mcp_servers m
JOIN companies c          ON c.company_id = m.company_id
LEFT JOIN v_mcp_ratings v ON v.mcp_id = m.mcp_id;
