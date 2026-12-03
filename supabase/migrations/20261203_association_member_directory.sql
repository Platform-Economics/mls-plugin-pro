-- Read-only member directory view for the association MCP server.
-- The association_mcp_reader role is provisioned separately with a secret password.
CREATE SCHEMA IF NOT EXISTS api;

CREATE OR REPLACE VIEW api.association_members_v1 AS
SELECT member_key, member_full_name, office_name, member_type, member_status
FROM public.members
WHERE member_status = 'Active' AND absent_from_feed_at IS NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'association_mcp_reader') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA api TO association_mcp_reader';
    EXECUTE 'GRANT SELECT ON api.association_members_v1 TO association_mcp_reader';
  END IF;
END $$;
