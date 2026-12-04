import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { projectVendorMember } from './association-vendor-directory';
import { callStatelessMcp } from './providers';
import { openSecret, ProviderError, sealSecret, validateEndpoint } from './security';
import { first, LvrError, now, requireAdmin, run, uid, vaultKey } from './store';

const memberKeySchema = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_.-]+$/);
const optionalText = z.string().max(2048).nullish();
const memberSchema = z.object({
    member_id: memberKeySchema,
    mls_id: memberKeySchema,
    name: optionalText,
    office: optionalText,
    office_key: optionalText,
    office_mls_id: optionalText,
    member_type: optionalText,
    status: optionalText,
    phone: optionalText,
    mobile_phone: optionalText,
    email: optionalText,
    license: optionalText,
    source_modified_at: optionalText,
    last_synced_at: optionalText,
    absent_from_feed_at: optionalText,
});
const responseSchema = z.object({ member: memberSchema });

const connection = () => first('SELECT * FROM integrations WHERE owner_id=? AND kind=?', 'association', 'association_mcp');

export async function associationMcpConfigured() {
  return !!((await connection())?.secret_cipher || env.ASSOCIATION_MCP_API_KEY?.trim());
}

async function mcpConfig() {
  const row = await connection();
  const secret = row?.enabled && row.secret_cipher
    ? await openSecret(row.secret_cipher, vaultKey())
    : env.ASSOCIATION_MCP_API_KEY?.trim();
  const endpoint = row?.enabled ? row.endpoint : env.ASSOCIATION_API_URL?.trim();
  if (!secret || !endpoint) {
    throw new LvrError('association_mcp_not_configured', 'Enter the association MCP URL and API key on the Members page.', 503);
  }
  return { endpoint: String(endpoint), secret };
}

export async function lookupAssociationMcpMember(input: string) {
  const memberKey = memberKeySchema.parse(input);
  const {endpoint, secret} = await mcpConfig();
  const result = await callStatelessMcp({ endpoint, secret }, 'get_member', { member_id: memberKey });
  const parsed = responseSchema.safeParse(result);
  if (!parsed.success) {
    throw new ProviderError('ASSOCIATION_MCP_INVALID_MEMBER', 'The association MCP did not return a valid member record.');
  }
  return {...projectMember(parsed.data.member, memberKey), source: 'association_mcp' as const};
}

function projectMember(member: z.infer<typeof memberSchema>, memberKey: string) {
  return projectVendorMember({
    member_key: member.member_id,
    member_mls_id: member.mls_id,
    member_full_name: member.name,
    office_key: member.office_key,
    office_mls_id: member.office_mls_id,
    office_name: member.office,
    member_type: member.member_type,
    member_status: member.status,
    member_phone: member.phone,
    member_mobile_phone: member.mobile_phone,
    member_email: member.email,
    member_state_license: member.license,
    modification_ts: member.source_modified_at,
    last_synced_at: member.last_synced_at,
    absent_from_feed_at: member.absent_from_feed_at,
  }, memberKey);
}

const searchInput = z.object({q:z.string().trim().min(2).max(100), offset:z.number().int().min(0).max(20_000).default(0)}).strict();
const searchResponse = z.object({
  members: z.array(memberSchema).optional(),
  data: z.array(memberSchema).optional(),
  items: z.array(memberSchema).optional(),
  results: z.array(memberSchema).optional(),
  total: z.number().int().nonnegative().optional(),
  has_more: z.boolean().optional(),
});

async function searchMcp(config: {endpoint: string; secret: string}, query: z.infer<typeof searchInput>, limit = 20) {
  const result = await callStatelessMcp(config, 'search_members', { q:query.q, offset:query.offset, limit }).catch(error => {
    if (error instanceof ProviderError && error.rpcCode !== undefined) {
      throw new ProviderError(error.code, `The association MCP rejected member search (RPC ${error.rpcCode}).`, error.status, error.rpcCode);
    }
    throw error;
  });
  const parsed = searchResponse.safeParse(result);
  const rows = parsed.success ? parsed.data.members ?? parsed.data.data ?? parsed.data.items ?? parsed.data.results : undefined;
  if (!parsed.success || !rows || rows.length > limit) {
    throw new ProviderError('ASSOCIATION_MCP_INVALID_SEARCH', 'The association MCP did not return a valid member search response.');
  }
  return {
    items: rows.map(row => projectMember(row, row.member_id)),
    offset: query.offset,
    hasMore: parsed.data.has_more ?? (parsed.data.total === undefined ? rows.length === limit : query.offset + rows.length < parsed.data.total),
  };
}

export async function associationMcpAdmin(profile: Parameters<typeof requireAdmin>[0], action?: string, input?: unknown) {
  requireAdmin(profile);
  const saved = await connection();
  if (action === 'search') return searchMcp(await mcpConfig(), searchInput.parse(input));
  if (action === 'lookup') {
    const {memberId} = z.object({ memberId: memberKeySchema }).strict().parse(input);
    return lookupAssociationMcpMember(memberId);
  }
  if (action === 'save') {
    const values = z.object({
      endpoint: z.string().trim().max(1000),
      apiKey: z.string().trim().min(1).max(12000).regex(/^[^\r\n\0]+$/),
    }).strict().parse(input);
    const endpoint = validateEndpoint(values.endpoint);
    await searchMcp({endpoint,secret:values.apiKey}, {q:"an",offset:0}, 1);
    const stamp = now();
    const cipher = await sealSecret(values.apiKey, vaultKey());
    await run(`INSERT INTO integrations (id,owner_id,kind,endpoint,secret_cipher,enabled,status,last_checked_at,updated_at)
      VALUES (?,'association','association_mcp',?,?,1,'connected',?,?)
      ON CONFLICT(owner_id,kind) DO UPDATE SET endpoint=excluded.endpoint,secret_cipher=excluded.secret_cipher,enabled=1,
      status='connected',last_checked_at=excluded.last_checked_at,updated_at=excluded.updated_at`, uid(), endpoint, cipher, stamp, stamp);
    return {endpoint, configured:true, healthy:true, checkedAt:stamp};
  }
  if (action === 'check') {
    const config = await mcpConfig();
    await searchMcp(config, {q:"an",offset:0}, 1);
    return {endpoint:config.endpoint, configured:true, healthy:true, checkedAt:now()};
  }
  if (action) throw new LvrError('invalid_action', 'Choose a supported association MCP action.');
  return {endpoint:saved?.endpoint || env.ASSOCIATION_API_URL || '', configured:!!(saved?.secret_cipher || env.ASSOCIATION_MCP_API_KEY), healthy:false, checkedAt:saved?.last_checked_at || null};
}
