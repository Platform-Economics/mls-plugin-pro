-- Reference seed: approved vendor HETIBANK and the Michael Bell agent.
-- No secrets: the agent stores a credential reference only.
INSERT OR REPLACE INTO vendors (vendor_id, status, pricing_monthly_usd, updated_at)
VALUES ('hetibank', 'approved', 10, '2026-12-03T05:58:00Z');

INSERT OR REPLACE INTO vendor_mcp_servers (vendor_id, server_id, url, transport, auth)
VALUES ('hetibank', 'hetibank-mcp', 'https://mcp.hetibank.com/agent', 'streamable-http', 'oauth');

INSERT OR REPLACE INTO agents (agent_id, association_id, member_id, brokerage_id, status, trestle_credential_ref, updated_at)
VALUES ('michael-bell', 'lvr', '224763', 'MRID', 'pending', 'TRESTLE_CLIENT_ID', '2026-12-03T05:58:00Z');
