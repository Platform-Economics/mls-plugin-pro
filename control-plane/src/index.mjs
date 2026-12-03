/**
 * Association marketplace control plane.
 * Bindings: DB (D1 lvr-c6-governance), GOVERNANCE_DOCS (R2), TRESTLE_*, STRIPE_WEBHOOK_SECRET.
 * Runtime state only; declared records stay in git.
 */

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' }
const DAY_MS = 24 * 60 * 60 * 1000
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })

function todayUtc() {
  return new Date().toISOString().slice(0, 10)
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Run the one documented daily check. Never throws; always returns a state. */
export async function checkAgentFeedAccess(env, agentId) {
  const started = Date.now()
  const checkedAt = new Date().toISOString()
  let httpToken = null
  let httpData = null
  let status = 'upstream_error'
  let detail = ''
  let token = null

  try {
    const response = await fetch(env.TRESTLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: env.TRESTLE_CLIENT_ID,
        client_secret: env.TRESTLE_CLIENT_SECRET,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    httpToken = response.status
    if (response.status === 200) {
      const payload = await response.json()
      token = payload.access_token || null
      if (!token) detail = 'token response had no access_token'
    }
  } catch (error) {
    detail = `token: ${error.message}`
  }

  if (httpToken === 400 || httpToken === 401) {
    status = 'invalid_credentials'
  } else if (httpToken === 200 && token) {
    try {
      const response = await fetch(
        `${env.TRESTLE_API_BASE}/Property?$top=1&$select=ListingKey,StandardStatus`,
        {
          headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
          signal: AbortSignal.timeout(20_000),
        },
      )
      httpData = response.status
      if (response.status === 200) {
        const payload = await response.json()
        status = Array.isArray(payload.value) ? 'active' : 'unauthorized'
        if (status !== 'active') detail = 'response had no value array'
      } else if (response.status === 401 || response.status === 403) {
        status = 'unauthorized'
      } else if (response.status >= 500) {
        status = 'upstream_error'
      } else {
        status = 'unauthorized'
      }
    } catch (error) {
      status = 'upstream_error'
      detail = `data: ${error.message}`
    }
  }

  const latencyMs = Date.now() - started
  const record = { agentId, checkedAt, status, httpToken, httpData, latencyMs }
  const evidenceDigest = `sha256:${await sha256Hex(JSON.stringify(record))}`

  await env.DB.prepare(
    `INSERT INTO feed_access_checks
       (check_id, agent_id, check_day, checked_at, status, http_token, http_data, latency_ms, evidence_digest, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agent_id, check_day) DO UPDATE SET
       checked_at = excluded.checked_at,
       status = excluded.status,
       http_token = excluded.http_token,
       http_data = excluded.http_data,
       latency_ms = excluded.latency_ms,
       evidence_digest = excluded.evidence_digest,
       detail = excluded.detail`,
  )
    .bind(
      crypto.randomUUID(),
      agentId,
      todayUtc(),
      checkedAt,
      status,
      httpToken,
      httpData,
      latencyMs,
      evidenceDigest,
      detail || null,
    )
    .run()

  return { ...record, evidenceDigest, detail }
}

async function verifyStripe(env, payload, header) {
  if (!header || !env.STRIPE_WEBHOOK_SECRET) return false
  const parts = {}
  for (const piece of header.split(',')) {
    const index = piece.indexOf('=')
    if (index > 0) parts[piece.slice(0, index).trim()] = piece.slice(index + 1).trim()
  }
  if (!parts.t || !parts.v1) return false
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${parts.t}.${payload}`))
  const hex = [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return hex === parts.v1 && Math.abs(Date.now() / 1000 - Number(parts.t)) < 300
}

function billingStatus(value) {
  return ['active', 'past_due', 'canceled', 'incomplete'].includes(value) ? value : 'none'
}

async function handleStripe(env, request) {
  const payload = await request.text()
  if (!(await verifyStripe(env, payload, request.headers.get('stripe-signature')))) {
    return json({ error: 'invalid_signature' }, 400)
  }
  const event = JSON.parse(payload)
  const digest = `sha256:${await sha256Hex(JSON.stringify(event))}`
  await env.DB.prepare('INSERT OR IGNORE INTO billing_events (event_id, event_type, received_at, payload_digest) VALUES (?, ?, ?, ?)')
    .bind(event.id, event.type, new Date().toISOString(), digest)
    .run()

  const object = event.data?.object ?? {}
  if (event.type.startsWith('customer.subscription.')) {
    const status = billingStatus(object.status)
    const now = new Date().toISOString()
    await env.DB.prepare(
      `UPDATE integrations
         SET billing_status = ?, entitlement_active = ?, stripe_customer_id = ?, stripe_subscription_id = ?,
             current_period_end = ?, last_event_id = ?, last_webhook_at = ?
       WHERE stripe_subscription_id = ? OR (? IS NOT NULL AND stripe_customer_id = ?)`,
    )
      .bind(
        status,
        status === 'active' ? 1 : 0,
        object.customer ?? null,
        object.id ?? null,
        object.current_period_end ? new Date(object.current_period_end * 1000).toISOString() : null,
        event.id,
        now,
        object.id ?? '',
        object.customer ?? null,
        object.customer ?? '',
      )
      .run()
  } else if (event.type === 'invoice.payment_failed') {
    await env.DB.prepare(
      `UPDATE integrations SET billing_status = 'past_due', entitlement_active = 0, last_event_id = ?, last_webhook_at = ?
       WHERE stripe_customer_id = ?`,
    )
      .bind(event.id, new Date().toISOString(), object.customer ?? '')
      .run()
  }
  return json({ received: true })
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/health') {
      return json({ ok: true, service: 'association-marketplace-control-plane', version: '0.1.0' })
    }
    if (request.method === 'POST' && url.pathname === '/stripe/webhook') {
      return handleStripe(env, request)
    }
    const match = url.pathname.match(/^\/agents\/([^/]+)\/feed-access$/)
    if (request.method === 'POST' && match) {
      if (env.CONTROL_TOKEN && request.headers.get('x-control-token') !== env.CONTROL_TOKEN) {
        return json({ error: 'unauthorized' }, 401)
      }
      return json(await checkAgentFeedAccess(env, decodeURIComponent(match[1])))
    }
    return json({ error: 'not_found' }, 404)
  },

  async scheduled(_event, env) {
    const runId = crypto.randomUUID()
    const ranAt = new Date().toISOString()
    let selected = 0
    let processed = 0
    const errors = []
    try {
      const { results } = await env.DB.prepare(
        "SELECT agent_id FROM agents WHERE trestle_credential_ref IS NOT NULL AND status != 'suspended'",
      ).all()
      selected = (results ?? []).length
      for (const row of results ?? []) {
        try {
          await checkAgentFeedAccess(env, row.agent_id)
          processed += 1
        } catch (error) {
          errors.push(`${row.agent_id}: ${error.message}`)
        }
      }
    } catch (error) {
      errors.push(`select: ${error.message}`)
    }
    try {
      await env.DB.prepare(
        'INSERT INTO cron_runs (run_id, ran_at, selected, processed, errors) VALUES (?, ?, ?, ?, ?)',
      )
        .bind(runId, ranAt, selected, processed, errors.join('; ') || null)
        .run()
    } catch (error) {
      console.error('cron_runs write failed', error.message)
    }
  },
}

export const _internal = { billingStatus, todayUtc, DAY_MS }
