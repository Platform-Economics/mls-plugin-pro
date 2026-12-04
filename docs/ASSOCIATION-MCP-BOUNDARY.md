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

Allowed fields:

- `member_id`
- `name`
- `office`
- `member_type`
- `status`

No email, phone, mobile number, marketing data, payment data, or write operations.

## Marketplace signup

1. Agent starts signup at the Association Marketplace.
2. Marketplace server calls the association MCP/API with its own server-side key.
3. The response proves active association membership and member identity.
4. Marketplace verifies the agent and creates the marketplace account.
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
