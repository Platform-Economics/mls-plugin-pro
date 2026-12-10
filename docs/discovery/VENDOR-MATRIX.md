# MCP discovery matrix — ChatGPT "Real Estate Agent" partner ecosystem

Research round: 2026-12-09 (America/Los_Angeles).
Companion files: [`CHATGPT-REAL-ESTATE-PLUGIN.md`](CHATGPT-REAL-ESTATE-PLUGIN.md) (the plugin's own
surface), [`mcp-probes.json`](mcp-probes.json) (raw probe records), and
[`vendor-classification.json`](vendor-classification.json) (the reviewed input that
`tools/vendor-profiles.mjs` turns into `vendors/<vendorId>/`).

## Headline

Of the 25 apps in the plugin's "works with" list (24 distinct vendors), **23 have a documented,
provider-published MCP server**. That is unusual and worth stating plainly, because the useful
question is not "does MCP exist" but "who holds the credential".

- **19** vendors expose a fetchable `https://` MCP endpoint that was probed.
- **4** of those answered `initialize` and `tools/list` **without any authentication**, so 88 tool
  names are *observed* rather than documented.
- **15** answered with an authentication challenge, which proves the endpoint exists and proves
  nothing about its tools.
- **4** Microsoft servers (Teams, Outlook Email, Outlook Calendar, SharePoint) are tenant-scoped
  templates in preview, which Microsoft itself labels legacy → effectively not integrable today.
- **1** vendor, Zillow, states it runs an MCP connection but publishes no endpoint at all.

## Classification vocabulary

| Label | Meaning |
|---|---|
| `official-remote-mcp` | The vendor documents a hosted MCP endpoint. |
| `official-local-mcp` | The vendor publishes an MCP server you run locally over stdio. |
| `official-mcp-not-published` | The vendor says an MCP exists (typically behind its own app) but publishes no endpoint, transport, auth or tools. |
| `third-party-mcp-only` | Only community wrappers exist. |
| `no-mcp` | No MCP found; the vendor has a REST API or app integration instead. |
| `unknown` | Insufficient evidence. |

## The matrix

| Vendor | Category | Classification | Endpoint | Auth | Availability | Probe | Tools |
|---|---|---|---|---|---|---|---|
| Follow Up Boss | CRM & Lead Management | official-remote-mcp | `https://fub-mcp.zillow.com/` | oauth | public | 401 | 17 |
| Cloze | CRM & Lead Management | official-remote-mcp | `https://api.cloze.com/v1/mcp` | oauth | paid-tier | 401 | 14 |
| BoldTrail | CRM & Lead Management | official-remote-mcp | `https://api.boldtrail.com/crm/mcp` | oauth | public | 401 | — |
| Lofty | CRM & Lead Management | official-remote-mcp | `https://mcp.lofty.com/mcp` | oauth | public | **200 + tools** | 31 |
| Client Keeper | CRM & Lead Management | official-remote-mcp | `https://mcp.clientkeepercrm.com/api/mcp` | oauth | public | 401 | — |
| DocuSign | Contracts & Transactions | official-remote-mcp | `https://mcp.docusign.com/mcp` | oauth | public | 401 | 15 |
| Zillow | Property Search & MLS | official-mcp-not-published | — | — | partner-gated | not probed | — |
| Gmail | Email & Calendar | official-remote-mcp | `https://gmailmcp.googleapis.com/mcp/v1` | oauth | public | **200 + tools** | 30 |
| Outlook Email | Email & Calendar | official-remote-mcp | _(tenant template)_ | oauth | beta | not probed | 10 |
| Google Calendar | Email & Calendar | official-remote-mcp | `https://calendarmcp.googleapis.com/mcp/v1` | oauth | public | **200 + tools** | 9 |
| Outlook Calendar | Email & Calendar | official-remote-mcp | _(tenant template)_ | oauth | beta | not probed | 11 |
| Calendly | Email & Calendar | official-remote-mcp | `https://mcp.calendly.com/` | oauth | public | 401 | 12 |
| Slack | Messaging & Meetings | official-remote-mcp | `https://mcp.slack.com/mcp` | oauth | public | 401 | 2 |
| Microsoft Teams | Messaging & Meetings | official-remote-mcp | _(tenant template)_ | oauth | beta | not probed | 10 |
| Zoom | Messaging & Meetings | official-remote-mcp | `https://mcp.zoom.us/mcp/zoom/streamable` | oauth | public | 401 | 12 |
| Google Drive | Knowledge & Files | official-remote-mcp | `https://drivemcp.googleapis.com/mcp/v1` | oauth | public | **200 + tools** | 18 |
| Microsoft SharePoint | Knowledge & Files | official-remote-mcp | _(tenant template)_ | oauth | beta | not probed | 14 |
| Dropbox | Knowledge & Files | official-remote-mcp | `https://mcp.dropbox.com/mcp` | oauth | beta | 401 | 3 |
| Box | Knowledge & Files | official-remote-mcp | `https://mcp.box.com` | oauth | public | 401 | 21 |
| Notion | Knowledge & Files | official-remote-mcp | `https://mcp.notion.com/mcp` | oauth | beta | 401 | 7 |
| Canva | Marketing & Design | official-remote-mcp | `https://api.canva.com/connect/v1/mcp` | oauth | public | 401 | 20 |
| Adobe | Marketing & Design | official-remote-mcp | `https://mcp.adobeaemcloud.com/adobe/mcp/aem` | oauth | paid-tier | 401 | — |
| Pedra | Listing Photos & Virtual Tours | official-remote-mcp | `https://app.pedra.ai/mcp` | oauth | public | 401 | 18 |
| QuickStage | Listing Photos & Virtual Tours | official-remote-mcp | `https://www.quickstage.io/api/mcp` | oauth | beta | 401 | — |

`Tools` counts **observed** names where a probe returned a list (Lofty, Gmail, Google Calendar,
Google Drive), otherwise **documented** names, which is not the same evidence. A dash means
neither was published.

## Findings that change how we should build

### 1. Every endpoint is per-user OAuth. None is per-association.
All 19 probed endpoints answer to a user's own vendor account. There is no shared or service-level
credential, and the OAuth metadata for each names the *vendor's* authorisation server (Box:
`api.box.com`, Canva: `www.canva.com`, Docusign: `mcp.docusign.com`, and so on).

This is the central architectural fact for the association marketplace: **an association cannot
hold, grant or bill a partner MCP connection on a member's behalf.** The member authorises their
own account. Association governance therefore has to act on *which* vendors are approved and
*what data may be displayed*, exactly as the repo's existing boundary documents already say —
it cannot act as the credential holder.

### 2. Google's and Lofty's tool lists are public.
`initialize` and `tools/list` succeeded anonymously on four servers. Tool *schemas* are readable
without a token; calls are not. That gave us real observed tool names — 88 of them — and it is
also worth knowing that this is publicly enumerable surface of those servers.

### 3. Microsoft's four are not usable for this.
Teams, Outlook Email, Outlook Calendar and SharePoint resolve only through a
`/agents/tenants/{tenantId}/` template, are preview-only, are limited to Frontier-program tenants,
and Microsoft's own docs mark these workload servers legacy in favour of Work IQ MCP. They are
recorded as templates and deliberately **not** written into `vendor.json` as fetchable URLs.

### 4. Zillow is the real gap, and the interesting collision.
Zillow publishes no MCP endpoint even though it says its app and Claude connector run on one.
Meanwhile **Follow Up Boss's MCP server is hosted on `fub-mcp.zillow.com`** — Zillow owns Follow Up
Boss. So an MCP path to Zillow-owned lead data is reachable today through FUB, while a path to
Zillow's own listing/search data is not.

### 5. "Adobe" almost certainly does not mean what it appears to.
The public Adobe endpoint found is **Adobe Experience Manager** (enterprise CMS), with all
`aem.*` scopes. The plugin listing's "Adobe" in Marketing & Design more likely means
Creative Cloud (Express/Photoshop). No Creative Cloud MCP was found. Treat this row as an open
question, not a capability.

### 6. Two vendor-side cross-links worth noticing.
Cloze's own MCP tool list already includes `canva_create_designs`, and it bridges to CloudCMA and
HomeSpotter — i.e. vendors are composing each other's MCP servers. That is the same pattern this
marketplace is trying to govern, and it argues for profile records that can express one vendor
calling another.

## What is NOT verified

| Gap | Why it matters |
|---|---|
| Tool **behaviour** | Only names are known. No tool was ever called successfully — every call needs an OAuth grant the research did not have. |
| Scopes per tool | Only endpoint-level scope lists from OAuth metadata are recorded. |
| Rate limits and quotas | Vendor docs mention tier limits (e.g. Gmail 5,000 req/day free tier) but none were measured. |
| Plan entitlement | Whether a given plan unlocks the MCP (Cloze needs Business Platinum, Canva many tools need Pro) is taken from docs, not tested. |
| Transport for 7 endpoints | Where vendor docs never name the transport, `streamable-http` in `vendor.json` is **inferred**, flagged as `transportEvidence: "inferred"` in the classification. The schema admits only that value, so the inference is visible in discovery.md rather than hidden. |
| The plugin's own MCP endpoint | Not published; not asserted. |

## Method

Each documented endpoint received exactly one unauthenticated MCP `initialize` over HTTP, followed
by `tools/list` only when the server allowed it (`tools/mcp-probe.mjs`). No credential was sent, no
auth flow was attempted, and no access control was probed for weaknesses. A `401` is recorded as
"endpoint exists, auth required" and never as tool discovery.
