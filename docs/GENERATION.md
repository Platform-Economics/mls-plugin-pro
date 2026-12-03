# Plugin generation

A plugin is the product of an agent, its active vendor integrations, and each vendor's MCP servers.

## Inputs

1. `agents/<agentId>/agent.json` — status must be `verified` or `active`.
2. `integrations/<agentId>/<vendorId>.json` — included only when
   `billing.entitlementActive === true` **and** `status === "active"`.
3. `vendors/<vendorId>/vendor.json` — `status` must be `approved`.

## Rules (fail closed)

- **No entitlement, no tools.** An integration whose Stripe entitlement is not active contributes
  nothing; it is never silently included.
- **Union of servers.** The plugin carries each selected vendor's declared MCP servers.
- **Duplicate server id is rejected.** Two vendors may not contribute the same `id`.
- **Duplicate tool name is rejected.** If two servers expose the same tool name, generation fails;
  the marketplace does not silently rename or drop one.
- **Tools must be declared.** A tool in the plugin must exist in its vendor's `mcpServers[].tools`.
- **Vendor set is explicit.** Every server and tool names a `vendorId` that appears in `vendorIds`.
- **Reproducible.** `plugin.json` plus the referenced vendor definitions is sufficient to regenerate
  the artifact. The artifact itself is stored by reference and digest, never inline.

## Lifecycle

| Event | Effect |
|---|---|
| integration activated | eligible for generation |
| vendor suspended | excluded at next generation |
| Stripe entitlement false (`past_due`, `canceled`) | excluded at next generation; existing plugin set `revoked` |
| contract digest changed | plugin is `draft` until regenerated |

## Billing boundary

Stripe owns the subscription, invoices, renewals, and dunning. This repository stores only
`billing.customerId`, `billing.subscriptionId`, the mirrored `billing.status`, and the last webhook
event id. `billing.entitlementActive` is the single flag the marketplace reads.
