# LVR association marketplace

The association controls governance for its data and marketplace. Members register and may publish their professional profiles for discovery in ChatGPT. Agents choose approved data and intelligence vendors; the customer retains the choice of agent and service providers. HETIBANK is an optional vendor, with the same approval and credential boundaries as any other provider.

## Account and credential ownership

| Owner | Configuration | Meaning of a successful check |
| --- | --- | --- |
| Association | `TRESTLE_CLIENT_ID`, `TRESTLE_CLIENT_SECRET`, `TRESTLE_API_URL` | Association account active |
| Member | Their own `TRESTLE_CLIENT_ID`, `TRESTLE_CLIENT_SECRET`, `TRESTLE_API_URL` | Member account active |
| Vendor approval profile | `TRESTLE_API_URL`, `TRESTLE_RETS_ID`, `TRESTLE_TOKEN_URL`, approved MCP endpoint and capabilities | Identifies the vendor configuration; metadata alone never proves authentication |
| Account or association vendor connection | Its own encrypted vendor API key/access token | Vendor account active when authenticated MCP discovery succeeds |

Account activity, resource capabilities, association approval, governance, and fee status are separate. A denied Member, Office, or Property resource does not undo successful account authentication. An active vendor account does not automatically receive association approval or capability access.

Trestle client credentials are sent only to the supported Cotality token endpoint. Vendor credentials are bound to the exact approved MCP endpoint and stored separately per account/association and vendor. Secrets are encrypted with `LVR_VAULT_KEY`, excluded from API projections and audit logs, and never accepted through chat tool arguments. Changing an endpoint requires credential reentry. Redirects do not forward credentials.

## Administrator setup

1. Sign in with the verified ChatGPT account matching `LVR_OWNER_EMAIL`. Admin setup does not require MLS membership.
2. At `/admin/members`, configure the association’s Trestle connection. Save and verify establishes account activity; separate bounded checks report directory/resource availability.
3. At `/association?tab=vendors`, maintain the association’s vendor approval catalog. Define the exact MCP endpoint, capability names, argument mappings, Trestle identifiers, and any applicable platform connection fee. New profiles have no platform connection fee unless one is explicitly configured.
4. Connect and select the association’s existing approved vendor feed. Directory-only feeds can be selected without Property access.
5. Add the applicable governing agreements and rules. A technical Trestle reference guide alone does not satisfy the governing-document step. Document preparation can proceed before a listing vendor is selected; live listing verification and publication require the selected authorized feed.
6. Configure the needed delivery services for registered-contact codes and invitations. Saving delivery settings sends no messages.

The association connection uses `integrations.owner_id='association'`, `kind='trestle'`. Member credentials use the member’s own owner ID. Previous HETIBANK OAuth/platform records remain encrypted and are not automatically reused as association or listing authority.

## Las Vegas testing mode

Set `LVR_ASSOCIATION_TEST_MODE=las-vegas` to skip the association credential test during the authorized Las Vegas test. An Admin can override the setting through `/api/lvr/association-connection` with action `set_testing_mode` and input `{enabled,market:'las-vegas'}`.

The UI and journey label the test **skipped**. Missing credentials do not become an active account and no membership is fabricated. When Trestle credentials are absent, real directory and exact-member registration reads use the explicitly selected approved association vendor. Its approval, credential, exact capability mapping, and applicable fee remain enforced. A missing feed produces an actionable error rather than mock records.

## Member registration and discovery

Signed-in newcomers can open a setup workspace and configure their own Trestle credentials. Setup access permits only their profile and credential operations. Successful authentication activates the account; protected member operations recheck its current credentials. An independently source-verified broker identity is required for broker privileges. Credentials never create an Admin role.

Registration through the association’s source directory verifies the exact MLS member ID and registered contact. Email/SMS code completion binds that identity to the signed-in account. In testing mode this lookup can use the selected vendor’s `member.detail` tool. Directory browsing does not bulk import or register members.

A registered member can explicitly show or hide their professional profile from `/dashboard?section=profile`. Discovery searches name and source office name/ID. It returns professional name, MLS ID, license, office, and registration time only. Private email, phone, authentication IDs, and credentials are excluded. Changed or inactive identities stop appearing. Hiding remains available after membership access expires.

Consumers may discover members before choosing an agent. Viewing a profile never assigns representation or replaces an accepted relationship.

## Vendor routing and governance

The agent’s explicitly selected approved vendor MCP supplies listing data. There is no automatic HETIBANK, association credential, or direct Trestle listing fallback. The association selects its own provider for directory and release verification. Selections and credentials are independent.

Supported capabilities include `listing.search`, `listing.detail`, `directory.members`, `directory.offices`, `member.detail`, `contact.create`, and `transaction.create`. Exact approved tool mappings constrain arguments. Server-side source validation and current governance determine which results may be shown. Display permissions and attribution are preserved rather than manufactured.

Every provider result rechecks selection, approval, credential revision, enabled state, capability, and fee eligibility before returning. Configuration changes invalidate in-flight publication leases. Diagnostic checks do not restart saved document processing. Failed replacements preserve working credentials; disconnect invalidates outstanding work.

Existing optional CRM/transaction subscription behavior is retained. A zero platform fee creates no subscription prerequisite. External MLS/vendor fees remain subject to their own agreement and provider authorization. Referral payments, preferred-service-provider ranking, and appointment monetization are not configured by this repair.

## ChatGPT tools

The Site MCP endpoint is `/mcp`. Its tools expose the association journey, published governance, member/account state, the approved vendor marketplace, exact provider selection, governed listings, and customer-authorized invitations/actions.

Member discovery uses `lvr_search_registered_members` with `q`, `office`, `offset`, and `limit`. `lvr_get_member_visibility` reads the current publication choice; `lvr_set_member_visibility` changes only the signed-in member’s choice. `lvr_set_listing_provider` changes the explicit data provider without purchasing service or changing the chosen agent.

## Runtime and validation

React/Vinext runs on Cloudflare Workers with D1 and private R2 storage. `.openai/hosting.json` retains the existing Site identity, storage bindings, and MCP capability.

```sh
node node_modules/typescript/bin/tsc --noEmit --incremental false
node --import tsx --test tests/*.test.ts
```

Use the Sites build/source helpers for packaging and publication. Database changes are generated through the existing Drizzle configuration.

Workflow tests use real application modules with bounded fixture provider HTTP responses. They cover account/capability separation, testing-mode bypass, registration through an approved existing vendor, public-profile opt-in and revocation, explicit routing, fee separation, and guarded governance publication. Fixture tests do not prove that a live credential has been supplied or that an authenticated browser workflow completed.
