# Association MCP boundary

The association MCP is a separate product from HETIBANK, AgentHouse and any association plugin.

## Purpose

Feed **MLS member-directory data** to the Association Marketplace so the marketplace can let agents
sign up and verify that they are active members of the association.

It is **not**:

- the HETIBANK offer catalog
- a property, listing, pricing or transaction API
- an offer-term or document catalog
- an association plugin
- a general agent CRM or messaging API

## Tools and data

The association MCP may expose only read-only member lookup/verification tools:

- `search_members` — name/office search
- `get_member` — one member by member id

Directory lookup fields:

- `member_id`
- `name`
- `office`
- `member_type`
- `status`
- license/MLS identifiers when the association permits their release

No email, phone, mobile number, marketing data, payment data, or write operations in **directory
search results**.

## Identity verification is a separate operation

A name, office and active status are **not identity proof**. They are lookup attributes and can be
enumerated. The association must provide an explicit verification result, not just a directory row.

Acceptable verification paths, in order:

1. **Association SSO / signed assertion** — the agent authenticates at the association member portal;
   the association returns a signed assertion containing member id, verified name, license/MLS id,
   membership status and timestamp.
2. **Association-issued one-time code** — the association sends a code to the email or phone already on
   file and verifies it server-side. The marketplace receives a pass/fail result and minimal claims;
   it does not receive the contact value.
3. **Documented step-up match** — license/MLS id plus name/office match, followed by an independent
   check. This is weaker and must not be labeled verified identity on its own.

The MCP/API needs a verification tool or endpoint that returns claims such as:

```json
{
  "verified": true,
  "member_id": "2381900",
  "verified_name": "...",
  "license_id": "...",
  "mls_id": "...",
  "association_status": "Active",
  "method": "association_sso|otp|documented_step_up",
  "verified_at": "..."
}
```

It must not expose a searchable email/phone directory.

## Marketplace signup

1. Agent starts signup at the Association Marketplace.
2. Marketplace server calls the association MCP/API with its own server-side key.
3. The association performs SSO, OTP or documented step-up verification.
4. Marketplace creates the account only from the returned verification claims.
5. The agent never receives the association MCP key.

The MCP does not issue marketplace sessions or define marketplace roles.

## Isolation

- Separate MCP server name and endpoint: `lvr_association`.
- Separate server-side credential: `ASSOCIATION_MCP_API_KEY`.
- Separate read-only database access.
- Do not reuse HETIBANK, AgentHouse or any vendor key.
- Do not mix association member rows with HETIBANK listings, offers, transactions or catalog rows.
- Scope every read to the association represented by the deployment.

## Plugin is a different product

If an association wants a ChatGPT plugin, that is a separate product with its own plugin package,
tool catalog, approval and distribution. The association MCP must not gain plugin-specific tools or
HETIBANK/AgentHouse tools just to support a plugin.
