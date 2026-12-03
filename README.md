# Association marketplace

**Connect your association, brokers, and agents with ChatGPT.**

The marketplace is the product. An association brings its members and their rights; a vendor brings
an MCP server and data; an agent selects the vendors it needs and pays for each integration. The
marketplace then generates and stores the agent's plugin with the selected MCP servers and tools.

Governance is a layer inside the marketplace, not its identity.

## Flows

1. **Association joins** → `associations/<mls>/` records the MLS, its members and its policy.
2. **Agent registers** → `agents/<agentId>/` holds the agent contract, vendor contract and Trestle
   credential reference; identity is verified by member email or phone.
3. **Vendor lists its capability** → `vendors/<vendorId>/` holds vendor settings and its MCP servers.
4. **Agent subscribes** → `integrations/<agentId>/<vendorId>.json`, **$10 per month per integration**.
5. **Marketplace generates the plugin** → `plugins/<agentId>/<pluginId>/` with the merged MCP servers
   and tools, stored and versioned.
6. **Broker and association oversight** read the same records; the association does not re-host data.

## Layout

```
associations/<mls>/          association context, membership, policy
vendors/<vendorId>/          vendor settings, MCP servers, pricing
agents/<agentId>/            agent setup: contracts, Trestle reference, status
integrations/<agentId>/      one file per vendor subscription ($10/month)
plugins/<agentId>/<id>/      generated plugin: merged MCP servers and tools
```

## Rules

1. **No credentials in git.** Trestle secrets and tokens are referenced by name only.
2. **A subscription is evidence.** Every integration cites its contracts and their digests.
3. **The vendor moves and hosts data.** The marketplace stores settings, contracts and generated
   plugins, never listing data.
4. **A generated plugin is reproducible** from its vendor set and MCP server list.

## Documentation

- [Feed access validation (daily)](docs/FEED-ACCESS.md) — the one procedure, the result states, and the fail-closed rule.
- [Billing](docs/BILLING.md) — Stripe owns subscriptions; we mirror status.
- [Plugin generation](docs/GENERATION.md) — the merge rules.
- [Control plane](control-plane/README.md) — Worker, D1 migration, bindings.
- [Association member MCP](supabase/functions/association-mcp/README.md) — read-only member directory, API-key auth, deployment and harness config.
- [REST integration brief](docs/ASSOCIATION-REST-INTEGRATION.md) — server-side website integration for ChatGPT; no MCP or JSON-RPC.
