/**
 * Vendor registry API.
 *
 * Serves the MCP vendor registry from D1. The read model is v_mcp_catalog, so
 * ratings and counts always come from the underlying rows (v_mcp_ratings derives
 * the average from `reviews`) rather than from columns someone has to remember
 * to update.
 *
 * Response envelope matches the association marketplace: { ok, data } / { ok, error }.
 */

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;
const SORTS = {
  rating: "rating_average DESC, rating_count DESC, title ASC",
  reviews: "review_count DESC, rating_average DESC, title ASC",
  installs: "installs DESC, title ASC",
  title: "title ASC",
};

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function ok(data, status = 200) {
  return json({ ok: true, data }, status);
}

function fail(code, message, status) {
  return json({ ok: false, error: { code, message } }, status);
}

function asInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseTags(csv) {
  if (!csv) return [];
  return String(csv).split(",").filter(Boolean).sort();
}

/** Map a catalog row to the public shape, mirroring the marketplace profile. */
function toProfile(row) {
  return {
    mcpId: row.mcp_id,
    company: {
      id: row.company_id,
      name: row.company_name,
      website: row.company_website,
      category: row.category,
    },
    title: row.title,
    summary: row.summary,
    details: row.details,
    endpoint: row.endpoint_url,
    endpointTemplate: row.endpoint_template,
    transport: row.transport,
    auth: row.auth,
    availability: row.availability,
    classification: row.classification,
    verification: row.verification,
    probeStatus: row.probe_status,
    tags: parseTags(row.tags),
    toolCount: row.tool_count,
    reviewCount: row.review_count,
    installs: row.installs,
    rating: { average: row.rating_average, count: row.rating_count },
    firstSeenAt: row.first_seen_at,
    updatedAt: row.updated_at,
  };
}

async function listMcps(url, env) {
  const q = url.searchParams.get("q");
  const tag = url.searchParams.get("tag");
  const sort = SORTS[url.searchParams.get("sort")] ?? SORTS.rating;
  const limit = Math.min(MAX_LIMIT, Math.max(1, asInt(url.searchParams.get("limit"), DEFAULT_LIMIT)));
  const offset = Math.max(0, asInt(url.searchParams.get("offset"), 0));

  const where = [];
  const binds = [];
  if (q) {
    where.push("(title LIKE ? OR summary LIKE ? OR company_name LIKE ?)");
    const like = `%${q}%`;
    binds.push(like, like, like);
  }
  if (tag) {
    where.push("mcp_id IN (SELECT mcp_id FROM mcp_tags WHERE tag = ?)");
    binds.push(tag);
  }
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

  const { results } = await env.DB
    .prepare(`SELECT * FROM v_mcp_catalog ${clause} ORDER BY ${sort} LIMIT ? OFFSET ?`)
    .bind(...binds, limit, offset)
    .all();

  const total = await env.DB
    .prepare(`SELECT COUNT(*) AS n FROM v_mcp_catalog ${clause}`)
    .bind(...binds)
    .first();

  return ok({
    total: total?.n ?? 0,
    limit,
    offset,
    entries: results.map(toProfile),
  });
}

async function getMcp(mcpId, env) {
  const row = await env.DB.prepare("SELECT * FROM v_mcp_catalog WHERE mcp_id = ?").bind(mcpId).first();
  if (!row) return fail("not_found", `No MCP with id '${mcpId}'.`, 404);

  const tools = await env.DB
    .prepare("SELECT name, source FROM mcp_tools WHERE mcp_id = ? ORDER BY name")
    .bind(mcpId)
    .all();

  const reviews = await env.DB
    .prepare(
      "SELECT review_id, author_name, rating, title, body, helpful_count, created_at FROM v_reviews WHERE mcp_id = ? AND status = 'published' ORDER BY helpful_count DESC, created_at DESC LIMIT 50",
    )
    .bind(mcpId)
    .all();

  return ok({
    ...toProfile(row),
    tools: (tools.results ?? []).map((t) => ({ name: t.name, source: t.source })),
    reviews: (reviews.results ?? []).map((r) => ({
      reviewId: r.review_id,
      authorName: r.author_name,
      rating: r.rating,
      title: r.title,
      body: r.body,
      helpfulCount: r.helpful_count,
      createdAt: r.created_at,
    })),
  });
}

async function createReview(request, mcpId, env) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return fail("invalid_json", "Request body must be JSON.", 400);
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return fail("invalid_body", "Request body must be a JSON object.", 400);
  }

  const authorId = typeof payload.authorId === "string" ? payload.authorId.trim() : "";
  const authorName = typeof payload.authorName === "string" ? payload.authorName.trim() : "";
  const body = typeof payload.body === "string" ? payload.body.trim() : "";
  const title = typeof payload.title === "string" ? payload.title.trim() : null;
  const rating = payload.rating;

  if (authorId === "" || authorId.length > 128) return fail("invalid_author", "authorId is required (max 128 characters).", 400);
  if (authorName === "" || authorName.length > 128) return fail("invalid_author", "authorName is required (max 128 characters).", 400);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return fail("invalid_rating", "rating must be an integer from 1 to 5.", 400);
  if (body === "" || body.length > 4000) return fail("invalid_body", "body must be 1 to 4000 characters.", 400);
  if (title !== null && title.length > 200) return fail("invalid_title", "title must be 200 characters or fewer.", 400);

  const mcp = await env.DB.prepare("SELECT mcp_id FROM mcp_servers WHERE mcp_id = ?").bind(mcpId).first();
  if (!mcp) return fail("not_found", `No MCP with id '${mcpId}'.`, 404);

  const now = new Date().toISOString();
  const reviewId = crypto.randomUUID();

  try {
    await env.DB
      .prepare(
        "INSERT INTO reviews (review_id, mcp_id, author_id, author_name, rating, title, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)",
      )
      .bind(reviewId, mcpId, authorId, authorName, rating, title, body, now, now)
      .run();
  } catch (error) {
    const message = String(error?.message ?? error);
    if (message.includes("UNIQUE")) {
      return fail("review_exists", "This author has already reviewed this MCP. Edit that review instead.", 409);
    }
    throw error;
  }

  const ratingRow = await env.DB.prepare("SELECT rating_average, rating_count FROM v_mcp_ratings WHERE mcp_id = ?").bind(mcpId).first();

  return ok(
    {
      reviewId,
      mcpId,
      rating,
      rating_after: { average: ratingRow?.rating_average ?? rating, count: ratingRow?.rating_count ?? 1 },
    },
    201,
  );
}

async function reviewPayload(env, reviewId) {
  return env.DB.prepare("SELECT review_id FROM reviews WHERE review_id = ?").bind(reviewId).first();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type, x-voter-id",
        },
      });
    }

    try {
      if (url.pathname === "/health") {
        const row = await env.DB.prepare("SELECT COUNT(*) AS mcps FROM mcp_servers").first();
        return ok({ status: "ok", mcps: row?.mcps ?? 0 });
      }

      if (url.pathname === "/api/v1/companies" && request.method === "GET") {
        const { results } = await env.DB
          .prepare(
            "SELECT c.company_id, c.name, c.website, c.category, COUNT(m.mcp_id) AS mcp_count FROM companies c LEFT JOIN mcp_servers m ON m.company_id = c.company_id GROUP BY c.company_id ORDER BY c.name",
          )
          .all();
        return ok({ total: results.length, entries: results });
      }

      if (url.pathname === "/api/v1/tags" && request.method === "GET") {
        const { results } = await env.DB
          .prepare("SELECT tag, COUNT(*) AS n FROM mcp_tags GROUP BY tag ORDER BY n DESC, tag ASC")
          .all();
        return ok({ total: results.length, entries: results });
      }

      if (url.pathname === "/api/v1/mcps" && request.method === "GET") {
        return await listMcps(url, env);
      }

      const mcpMatch = url.pathname.match(/^\/api\/v1\/mcps\/([^/]+)$/);
      if (mcpMatch) {
        const mcpId = decodeURIComponent(mcpMatch[1]);
        if (request.method === "GET") return await getMcp(mcpId, env);
        if (request.method === "POST") return await createReview(request, mcpId, env);
        return fail("method_not_allowed", "Use GET or POST.", 405);
      }

      const reviewMatch = url.pathname.match(/^\/api\/v1\/mcps\/([^/]+)\/reviews$/);
      if (reviewMatch && request.method === "GET") {
        const mcpId = decodeURIComponent(reviewMatch[1]);
        const { results } = await env.DB
          .prepare("SELECT review_id, author_name, rating, title, body, helpful_count, created_at FROM v_reviews WHERE mcp_id = ? AND status = 'published' ORDER BY created_at DESC LIMIT 100")
          .bind(mcpId)
          .all();
        return ok({ total: results.length, entries: results });
      }

      const helpfulMatch = url.pathname.match(/^\/api\/v1\/reviews\/([^/]+)\/helpful$/);
      if (helpfulMatch && request.method === "POST") {
        const reviewId = decodeURIComponent(helpfulMatch[1]);
        const voterId = (request.headers.get("x-voter-id") ?? "").trim();
        if (voterId === "") return fail("invalid_voter", "Send an x-voter-id header.", 400);

        const exists = await reviewPayload(env, reviewId);
        if (!exists) return fail("not_found", `No review with id '${reviewId}'.`, 404);

        try {
          await env.DB
            .prepare("INSERT INTO review_votes (review_id, voter_id, created_at) VALUES (?, ?, ?)")
            .bind(reviewId, voterId, new Date().toISOString())
            .run();
        } catch (error) {
          const message = String(error?.message ?? error);
          if (message.includes("UNIQUE") || message.includes("PRIMARY KEY")) {
            const current = await env.DB.prepare("SELECT helpful_count FROM v_reviews WHERE review_id = ?").bind(reviewId).first();
            return ok({ reviewId, alreadyVoted: true, helpfulCount: current?.helpful_count ?? 0 });
          }
          throw error;
        }

        const current = await env.DB.prepare("SELECT helpful_count FROM v_reviews WHERE review_id = ?").bind(reviewId).first();
        return ok({ reviewId, alreadyVoted: false, helpfulCount: current?.helpful_count ?? 0 });
      }

      /* ---------------- governance rules ---------------- */

      if (url.pathname === "/api/v1/sources" && request.method === "GET") {
        const { results } = await env.DB
          .prepare(
            "SELECT s.*, (SELECT COUNT(*) FROM governance_rules r WHERE r.source_id = s.source_id AND r.status = 'published') AS rule_count FROM rule_sources s ORDER BY s.kind, s.source_id",
          )
          .all();
        return ok({ total: results.length, entries: results });
      }

      if (url.pathname === "/api/v1/rules" && request.method === "GET") {
        const category = url.searchParams.get("category");
        const scope = url.searchParams.get("scope");
        const severity = url.searchParams.get("severity");
        const where = ["r.status = 'published'"];
        const binds = [];
        if (category) { where.push("r.category = ?"); binds.push(category); }
        if (scope) { where.push("r.scope = ?"); binds.push(scope); }
        if (severity) { where.push("r.severity = ?"); binds.push(severity); }
        const { results } = await env.DB
          .prepare(
            `SELECT r.rule_id, r.source_id, s.title AS source_title, s.status AS source_status, r.evidence_ref, r.category, r.statement, r.requirement, r.scope, r.enforcement, r.audit_method, r.severity, r.penalty_usd
             FROM governance_rules r JOIN rule_sources s ON s.source_id = r.source_id
             WHERE ${where.join(" AND ")}
             ORDER BY CASE r.severity WHEN 'critical' THEN 0 WHEN 'major' THEN 1 ELSE 2 END, r.rule_id`,
          )
          .bind(...binds)
          .all();
        const totalPenalty = results.reduce((sum, row) => sum + row.penalty_usd, 0);
        return ok({ total: results.length, exposureIfAllFailedUsd: totalPenalty, entries: results });
      }

      if (url.pathname === "/api/v1/guidelines" && request.method === "GET") {
        const { results } = await env.DB.prepare("SELECT * FROM v_design_rules").all();
        return ok({ total: results.length, entries: results });
      }

      /* ---------------- audits ---------------- */

      if (url.pathname === "/api/v1/audits" && request.method === "GET") {
        const { results } = await env.DB.prepare("SELECT * FROM v_audit_summary ORDER BY audit_id").all();
        return ok({ total: results.length, entries: results });
      }

      if (url.pathname === "/api/v1/audits" && request.method === "POST") {
        let payload;
        try {
          payload = await request.json();
        } catch {
          return fail("invalid_json", "Request body must be JSON.", 400);
        }
        const subject = typeof payload?.subject === "string" ? payload.subject.trim() : "";
        if (subject === "") return fail("invalid_subject", "subject is required.", 400);
        const findings = Array.isArray(payload.findings) ? payload.findings : [];
        if (findings.length === 0) return fail("invalid_findings", "findings must be a non-empty array.", 400);

        const allowed = new Set(["pass", "fail", "not_verifiable", "not_applicable"]);
        for (const finding of findings) {
          if (typeof finding?.ruleId !== "string" || !allowed.has(finding?.result)) {
            return fail("invalid_findings", "Each finding needs a ruleId and a result of pass|fail|not_verifiable|not_applicable.", 400);
          }
        }

        const unknown = [];
        for (const finding of findings) {
          const rule = await env.DB.prepare("SELECT rule_id FROM governance_rules WHERE rule_id = ?").bind(finding.ruleId).first();
          if (!rule) unknown.push(finding.ruleId);
        }
        if (unknown.length > 0) return fail("unknown_rule", `Unknown ruleId(s): ${unknown.join(", ")}.`, 400);

        const auditId = payload.auditId ?? `audit-${crypto.randomUUID()}`;
        const now = new Date().toISOString();
        await env.DB
          .prepare("INSERT INTO audits (audit_id, subject, subject_ref, ruleset_digest, status, started_at, finished_at, notes) VALUES (?, ?, ?, ?, 'complete', ?, ?, ?)")
          .bind(auditId, subject, payload.subjectRef ?? null, payload.rulesetDigest ?? null, now, now, payload.notes ?? null)
          .run();

        for (const finding of findings) {
          await env.DB
            .prepare("INSERT OR REPLACE INTO audit_findings (audit_id, rule_id, result, evidence) VALUES (?, ?, ?, ?)")
            .bind(auditId, finding.ruleId, finding.result, String(finding.evidence ?? "").slice(0, 2000))
            .run();
        }

        const summary = await env.DB.prepare("SELECT * FROM v_audit_summary WHERE audit_id = ?").bind(auditId).first();
        return ok({ auditId, summary }, 201);
      }

      const auditMatch = url.pathname.match(/^\/api\/v1\/audits\/([^/]+)$/);
      if (auditMatch && request.method === "GET") {
        const auditId = decodeURIComponent(auditMatch[1]);
        const summary = await env.DB.prepare("SELECT * FROM v_audit_summary WHERE audit_id = ?").bind(auditId).first();
        if (!summary) return fail("not_found", `No audit with id '${auditId}'.`, 404);
        const { results } = await env.DB
          .prepare(
            `SELECT f.rule_id, r.statement, r.category, r.severity, r.penalty_usd, f.result, f.evidence
             FROM audit_findings f JOIN governance_rules r ON r.rule_id = f.rule_id
             WHERE f.audit_id = ?
             ORDER BY CASE f.result WHEN 'fail' THEN 0 WHEN 'not_verifiable' THEN 1 WHEN 'pass' THEN 2 ELSE 3 END, r.rule_id`,
          )
          .bind(auditId)
          .all();
        return ok({ summary, findings: results });
      }

      return fail("not_found", "No such route.", 404);
    } catch (error) {
      console.error("registry error", error?.stack ?? error);
      return fail("internal_error", "The registry could not complete that request.", 500);
    }
  },
};
