# Feed access validation (daily)

**MLS rule:** the participant account must be validated at least once every 24 hours.

This document removes the ambiguity that repeatedly blocked development. There is exactly one
procedure, one set of result states, and one fail-closed rule.

## What "active" means

Three conditions, all required, in this order:

1. **Credentials valid.** OAuth2 `client_credentials` at
   `https://api.cotality.com/trestle/oidc/connect/token` returns `200` with `access_token`.
2. **API reachable.** A RESO request with that token returns `200`.
3. **Feed access.** `GET https://api.cotality.com/trestle/odata/Property?$top=1&$select=ListingKey,StandardStatus`
   returns `200` with a `value` array.

Nothing else counts. A successful token alone does not prove feed access; a successful metadata read
alone does not prove the account is active.

## Procedure

```
POST /trestle/oidc/connect/token
  grant_type=client_credentials&client_id=<TRESTLE_CLIENT_ID>&client_secret=<TRESTLE_CLIENT_SECRET>
  timeout 10s

GET /trestle/odata/Property?$top=1&$select=ListingKey,StandardStatus
  Authorization: Bearer <token>
  timeout 20s
```

Do not fetch `$metadata` for the daily check (2 MB); it is a weekly cache, not a health probe.

## Result states

| status | Condition | Effect |
|---|---|---|
| `active` | token 200 and data 200 | valid for 24 hours |
| `invalid_credentials` | token 400/401 | agent re-enters credentials; integrations suspended |
| `unauthorized` | token 200, data 401/403 | account exists but lacks feed rights; association resolves |
| `upstream_error` | 5xx or timeout | retry twice with backoff; do not suspend; state stays unknown |
| `not_configured` | no credential reference | agent incomplete |

## Fail-closed rule

An integration is usable only while the newest check is `active` **and** less than 24 hours old.

```
feedAccessActive = latest(agent).status == 'active' && now - latest(agent).checkedAt < 24h
```

Otherwise data entitlement is `false`, and plugin generation rejects with `FEED_ACCESS_STALE`.
No reviewer, agent, or implementation may block on "how do we know the feed is active": this is the
procedure and the evidence.

## Evidence

Each check writes one row to `feed_access_checks` with `agentId`, `checkedAt`, `status`,
`httpToken`, `httpData`, `latencyMs`, and `evidenceDigest` (SHA-256 over the canonical check
record). **Never store listing rows or tokens.**

## Schedule

- Worker cron: daily at 06:00 UTC, one check per agent with a credential reference.
- On demand: before plugin generation and from the agent dashboard.
- Idempotent: at most one row per `(agentId, UTC day)`; a repeat updates that row.
