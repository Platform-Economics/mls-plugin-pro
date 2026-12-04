import { ProviderError, validateEndpoint } from "./security";
import { z } from 'zod';
import type { DirectoryMember, DirectoryOffice } from './hetibank-directory';
import { TRESTLE_TOKEN_URL,validateTrestleApiUrl } from './trestle-endpoints';
export { TRESTLE_API_URL,TRESTLE_TOKEN_URL,validateTrestleApiUrl } from './trestle-endpoints';
export { ProviderError } from "./security";

export type TrestleConfig = { clientId: string; secret: string; apiUrl?: string };
export type TrestleCapabilities = { members: boolean | null; offices: boolean | null; properties: boolean | null };
export type TrestleCapabilityIssues = Partial<Record<keyof TrestleCapabilities, string>>;
export type TrestleAccountCheck = { accountActive: true; capabilities: TrestleCapabilities; capabilityIssues: TrestleCapabilityIssues };
export type SearchCriteria = { city?: string; postalCode?: string; minPrice?: number; maxPrice?: number; bedrooms?: number; limit?: number };
export type McpConfig = { endpoint: string; secret?: string };
export type McpTool = { name: string; description?: string; inputSchema?: unknown };
export type PhoneCredentials = { accountSid: string; authToken: string; serviceSid: string };
export type EmailCredentials = { apiKey: string; from: string };

const REQUEST_MS = 15000;
const MAX_RESPONSE = 2 * 1024 * 1024;
const MODERN = "2026-07-28";
const LEGACY = "2025-11-25";
const PROPERTY_FIELDS = ["ListingKey", "ListingId", "StandardStatus", "ListPrice", "UnparsedAddress", "City", "StateOrProvince", "PostalCode", "BedroomsTotal", "BathroomsTotalInteger", "LivingArea", "LivingAreaUnits", "LotSizeAcres", "PropertyType", "InternetEntireListingDisplayYN", "InternetAddressDisplayYN", "ListOfficeName", "ListOfficeEmail", "ListOfficePhone", "ListAgentFullName", "ListAgentEmail", "ListAgentDirectPhone", "OriginatingSystemName", "OriginatingSystemKey", "ModificationTimestamp", "PhotosCount"];
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function requireValue(value: string | undefined, label: string): asserts value is string {
  if (!value || !value.trim()) throw new ProviderError("PROVIDER_NOT_CONFIGURED", `${label} must be configured before this action can run.`);
}
function bearer(value: string): string {
  if (/[\r\n]/.test(value) || value.length > 16000) throw new ProviderError("INVALID_CREDENTIAL", "The provider credential is invalid.");
  return `Bearer ${value}`;
}

async function readLimited(response: Response): Promise<string> {
  if (Number(response.headers.get("content-length") || 0) > MAX_RESPONSE) throw new ProviderError("PROVIDER_RESPONSE_TOO_LARGE", "The provider returned too much data. Narrow the request.");
  const reader = response.body?.getReader();
  if (!reader) return "";
  let size = 0;
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_RESPONSE) throw new ProviderError("PROVIDER_RESPONSE_TOO_LARGE", "The provider returned too much data. Narrow the request.");
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally { await reader.cancel().catch(() => {}); }
}

function httpError(status: number): ProviderError {
  if (status === 401 || status === 403) return new ProviderError("PROVIDER_AUTH_FAILED", "The provider rejected access. Check the credential and feed authorization.", status);
  if (status === 429) return new ProviderError("PROVIDER_RATE_LIMIT", "The provider rate limit was reached. Try again later.", status);
  if (status >= 300 && status < 400) return new ProviderError("PROVIDER_REDIRECT_BLOCKED", "The provider redirected the request. Save its final approved HTTPS endpoint instead.", status);
  return new ProviderError("PROVIDER_REQUEST_FAILED", "The provider could not complete this request. Check the configured integration and selected tool.", status);
}

async function requestJson(url: string, init: RequestInit, timeoutMs = REQUEST_MS): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, redirect: "manual", signal: controller.signal });
    if (!response.ok) { await response.body?.cancel(); throw httpError(response.status); }
    let value: unknown;
    try { value = JSON.parse(await readLimited(response)); } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("PROVIDER_INVALID_RESPONSE", "The provider returned an invalid response.");
    }
    if (!record(value)) throw new ProviderError("PROVIDER_INVALID_RESPONSE", "The provider returned an unexpected response.");
    return value;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(controller.signal.aborted ? "PROVIDER_TIMEOUT" : "PROVIDER_UNREACHABLE", controller.signal.aborted ? "The provider timed out. Try again later." : "The provider could not be reached. Check its endpoint and credentials.");
  } finally { clearTimeout(timer); }
}

/** https://trestle-documentation.corelogic.com/web-api/ */
export async function trestleToken(config: TrestleConfig, timeoutMs = REQUEST_MS): Promise<string> {
  validateTrestleApiUrl(config.apiUrl);
  requireValue(config.clientId, "Trestle client ID"); requireValue(config.secret, "Trestle client secret");
  if (config.clientId.length > 500 || config.secret.length > 12000 || /[\u0000-\u0020\u007f]/.test(config.clientId + config.secret)) throw new ProviderError('INVALID_CREDENTIAL', 'Enter valid Trestle client credentials.', 400);
  let value: Record<string, unknown>;
  try { value = await requestJson(TRESTLE_TOKEN_URL, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.secret, grant_type: "client_credentials", scope: "api" }),
  }, timeoutMs); }
  catch (error) {
    if (error instanceof ProviderError) throw new ProviderError([400,401,403].includes(error.status || 0) ? 'TRESTLE_AUTH_FAILED' : 'TRESTLE_AUTH_UNAVAILABLE', [400,401,403].includes(error.status || 0) ? 'Trestle rejected these client credentials. Check the client ID and secret.' : 'Trestle authentication could not be verified. Try again when the provider is available.', error.status);
    throw error;
  }
  if (typeof value.access_token !== "string" || !value.access_token || (value.token_type !== undefined && String(value.token_type).toLowerCase() !== 'bearer') || (typeof value.expires_in === 'number' && value.expires_in <= 0)) throw new ProviderError("TRESTLE_AUTH_FAILED", "Trestle did not return a valid access token.");
  bearer(value.access_token);
  return value.access_token;
}

/** Token acceptance establishes account activity; each resource has separate evidence. */
export async function checkTrestleAccount(config: TrestleConfig, options: { includeCapabilities?: boolean } = {}): Promise<TrestleAccountCheck> {
  const endpoint = validateTrestleApiUrl(config.apiUrl);
  const token = await trestleToken(config, 8000);
  const capabilities: TrestleCapabilities = { members: null, offices: null, properties: null };
  const capabilityIssues: TrestleCapabilityIssues = {};
  if (options.includeCapabilities !== false) await Promise.all(([
    ['members','Member','MemberKey'], ['offices','Office','OfficeKey'], ['properties','Property','ListingKey'],
  ] as const).map(async ([name, resource, key]) => {
    const url = new URL(`${endpoint}/${resource}`);
    url.searchParams.set('$top','1'); url.searchParams.set('$select',key);
    try {
      const response = await requestJson(url.toString(), { method:'GET', headers:{Authorization:bearer(token),Accept:'application/json'} }, 8000);
      if (!Array.isArray(response.value) || response.value.length > 1 || response.value.some(row => !record(row) || typeof row[key] !== 'string' || !row[key])) throw new ProviderError('PROVIDER_INVALID_RESPONSE','Trestle did not return a valid '+resource+' collection.');
      capabilities[name] = true;
    } catch (error) {
      capabilities[name] = error instanceof ProviderError && [401,403,404].includes(error.status || 0) ? false : null;
      capabilityIssues[name] = error instanceof ProviderError ? error.message : 'This resource could not be checked.';
    }
  }));
  return { accountActive:true, capabilities, capabilityIssues };
}
function odataString(value: string, maxLength = 100): string {
  if (value.length > maxLength || /[\u0000-\u001f]/.test(value)) throw new ProviderError("INVALID_SEARCH", "A search value is invalid.");
  return `'${value.replace(/'/g, "''")}'`;
}
function nonnegative(value: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) throw new ProviderError("INVALID_SEARCH", "The search range is invalid.");
  return value;
}
async function queryTrestle(config: TrestleConfig, filter: string, limit: number): Promise<Record<string, unknown>[]> {
  const token = await trestleToken(config);
  const url = new URL(`${validateTrestleApiUrl(config.apiUrl)}/Property`);
  url.searchParams.set("$select", PROPERTY_FIELDS.join(","));
  url.searchParams.set("$expand", "Media($select=MediaURL,MediaCategory,Order;$top=1;$orderby=Order)");
  url.searchParams.set("$filter", filter);
  url.searchParams.set("$top", String(limit));
  url.searchParams.set("$orderby", "ModificationTimestamp desc");
  const result = await requestJson(url.toString(), { headers: { Authorization: bearer(token), Accept: "application/json" } });
  if (!Array.isArray(result.value)) throw new ProviderError("PROVIDER_INVALID_RESPONSE", "Trestle did not return a listing collection.");
  return result.value.filter(record).slice(0, limit);
}
export async function searchTrestle(config: TrestleConfig, criteria: SearchCriteria): Promise<Record<string, unknown>[]> {
  const filters = ["InternetEntireListingDisplayYN eq true", "StandardStatus eq 'Active'", "PropertyType eq 'Residential'"];
  if (criteria.city) filters.push(`City eq ${odataString(criteria.city)}`);
  if (criteria.postalCode) filters.push(`PostalCode eq ${odataString(criteria.postalCode, 20)}`);
  if (criteria.minPrice !== undefined) filters.push(`ListPrice ge ${nonnegative(criteria.minPrice, 1e10)}`);
  if (criteria.maxPrice !== undefined) filters.push(`ListPrice le ${nonnegative(criteria.maxPrice, 1e10)}`);
  if (criteria.bedrooms !== undefined) filters.push(`BedroomsTotal ge ${nonnegative(criteria.bedrooms, 100)}`);
  if (criteria.minPrice !== undefined && criteria.maxPrice !== undefined && criteria.minPrice > criteria.maxPrice) throw new ProviderError("INVALID_SEARCH", "Minimum price must not exceed maximum price.");
  const limit = criteria.limit === undefined ? 12 : nonnegative(criteria.limit, 20);
  if (!Number.isInteger(limit) || limit < 1) throw new ProviderError("INVALID_SEARCH", "Select between 1 and 20 listings.");
  return queryTrestle(config, filters.join(" and "), limit);
}
export async function getTrestleListing(config: TrestleConfig, listingKey: string): Promise<Record<string, unknown> | null> {
  if (!listingKey) throw new ProviderError("INVALID_LISTING", "A listing key is required.");
  const rows = await queryTrestle(config, `ListingKey eq ${odataString(listingKey, 255)} and InternetEntireListingDisplayYN eq true and StandardStatus eq 'Active'`, 1);
  return rows[0] ?? null;
}

export type TrestleDirectoryKind = 'members' | 'offices';
export interface TrestleDirectoryPage<T extends DirectoryMember | DirectoryOffice = DirectoryMember | DirectoryOffice> {
  items: T[]; total: number; offset: number; limit: number; hasMore: boolean;
  retrievedAt: string; source: 'Trestle';
}
const directoryInput = z.object({
  q:z.string().trim().max(80).refine(value=>!value || value.length>=2).refine(value=>!/[\u0000-\u001f\u007f]/.test(value)).optional(),
  offset:z.number().int().min(0).max(20000).default(0),limit:z.number().int().min(1).max(50).default(25),
}).strict();
const MEMBER_FIELDS = ['MemberKey','MemberMlsId','MemberFullName','MemberFirstName','MemberLastName','MemberEmail','MemberMobilePhone','MemberDirectPhone','MemberOfficePhone','MemberStateLicense','MemberStatus','MemberType','OfficeKey','OfficeMlsId','OfficeName','ModificationTimestamp'];
const OFFICE_FIELDS = ['OfficeKey','OfficeMlsId','OfficeName','OfficeEmail','OfficePhone','OfficeCity','OfficeStatus'];
function directoryInvalid(): never { throw new ProviderError('TRESTLE_DIRECTORY_INVALID_RESPONSE','Trestle did not return a valid directory response. No directory records were accepted.'); }
function directoryText(row:Record<string,unknown>,name:string):string|undefined {
  const value=row[name];
  if(value===undefined||value===null||value==='')return undefined;
  if(typeof value!=='string'||value.length>2048)directoryInvalid();
  return value;
}
function trestleMember(value:unknown):DirectoryMember {
  if(!record(value))directoryInvalid();
  const key=directoryText(value,'MemberKey');if(!key)directoryInvalid();
  return {key,memberId:directoryText(value,'MemberMlsId')||'',displayName:directoryText(value,'MemberFullName')||[directoryText(value,'MemberFirstName'),directoryText(value,'MemberLastName')].filter(Boolean).join(' '),
    email:directoryText(value,'MemberEmail'),phone:directoryText(value,'MemberMobilePhone')||directoryText(value,'MemberDirectPhone')||directoryText(value,'MemberOfficePhone'),
    licenseNumber:directoryText(value,'MemberStateLicense'),status:directoryText(value,'MemberStatus'),memberType:directoryText(value,'MemberType'),
    officeKey:directoryText(value,'OfficeKey'),officeId:directoryText(value,'OfficeMlsId'),officeName:directoryText(value,'OfficeName'),sourceUpdatedAt:directoryText(value,'ModificationTimestamp')};
}
function trestleOffice(value:unknown):DirectoryOffice {
  if(!record(value))directoryInvalid();
  const key=directoryText(value,'OfficeKey')||directoryText(value,'OfficeMlsId');if(!key)directoryInvalid();
  return {key,officeId:directoryText(value,'OfficeMlsId')||'',name:directoryText(value,'OfficeName')||'',email:directoryText(value,'OfficeEmail'),phone:directoryText(value,'OfficePhone'),city:directoryText(value,'OfficeCity'),status:directoryText(value,'OfficeStatus')};
}
export { trestleMember as projectTrestleMember, trestleOffice as projectTrestleOffice };
export async function searchTrestleDirectory(config:TrestleConfig,kind:TrestleDirectoryKind,input:unknown={}):Promise<TrestleDirectoryPage> {
  if(kind!=='members'&&kind!=='offices')throw new ProviderError('INVALID_SEARCH','Choose Member or Office records.',400);
  const parsed=directoryInput.safeParse(input);if(!parsed.success)throw new ProviderError('INVALID_SEARCH','Use at least two search characters and a page size from 1 to 50.',400);
  const {q,offset,limit}=parsed.data, member=kind==='members';
  const url=new URL(`${validateTrestleApiUrl(config.apiUrl)}/${member?'Member':'Office'}`);
  url.searchParams.set('$top',String(limit));url.searchParams.set('$skip',String(offset));url.searchParams.set('$count','true');
  url.searchParams.set('$select',(member?MEMBER_FIELDS:OFFICE_FIELDS).join(','));url.searchParams.set('$orderby',member?'MemberKey':'OfficeKey');
  if(q)url.searchParams.set('$filter',member?`contains(MemberFullName,${odataString(q)}) or MemberMlsId eq ${odataString(q)}`:`contains(OfficeName,${odataString(q)}) or OfficeMlsId eq ${odataString(q)}`);
  const token=await trestleToken(config);
  const result=await requestJson(url.toString(),{method:'GET',headers:{Authorization:bearer(token),Accept:'application/json'}});
  const total=result['@odata.count'];
  if(!Array.isArray(result.value)||result.value.length>limit||typeof total!=='number'||!Number.isSafeInteger(total)||total<0||result.value.length!==Math.min(limit,Math.max(total-offset,0)))directoryInvalid();
  const items=member?result.value.map(trestleMember):result.value.map(trestleOffice);
  if(new Set(items.map(item=>item.key)).size!==items.length)directoryInvalid();
  return {items,total,offset,limit,hasMore:offset+items.length<total,retrievedAt:new Date().toISOString(),source:'Trestle'};
}
export async function getTrestleMember(config:TrestleConfig,memberId:string):Promise<DirectoryMember> {
  const parsed=z.string().trim().min(1).max(80).refine(value=>!/[\u0000-\u001f\u007f]/.test(value)).safeParse(memberId);
  if(!parsed.success)throw new ProviderError('INVALID_MEMBER','Enter a valid MLS member ID.',400);
  const url=new URL(`${validateTrestleApiUrl(config.apiUrl)}/Member`);
  url.searchParams.set('$filter',`MemberMlsId eq ${odataString(parsed.data)} or MemberKey eq ${odataString(parsed.data)}`);
  url.searchParams.set('$select',MEMBER_FIELDS.join(','));url.searchParams.set('$top','2');
  const token=await trestleToken(config);
  const result=await requestJson(url.toString(),{method:'GET',headers:{Authorization:bearer(token),Accept:'application/json'}});
  if(!Array.isArray(result.value)||result.value.length>2)directoryInvalid();
  if(!result.value.length)throw new ProviderError('TRESTLE_MEMBER_NOT_FOUND','The requested member record was not found.',404);
  if(result.value.length!==1)directoryInvalid();
  const member=trestleMember(result.value[0]);
  if(member.memberId!==parsed.data&&member.key!==parsed.data)directoryInvalid();
  return member;
}

type RpcResponse = { jsonrpc: "2.0"; id: string | number; result?: Record<string, unknown>; error?: { code?: number } };
type McpSession = { config: McpConfig; version: string; sessionId?: string };
function matchingResponse(value: unknown, id: string): value is RpcResponse {
  return record(value) && value.jsonrpc === "2.0" && value.id === id && ("result" in value || "error" in value);
}
async function readRpcResponse(response: Response, id: string): Promise<RpcResponse> {
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    let parsed: unknown;
    try { parsed = JSON.parse(await readLimited(response)); } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("MCP_INVALID_RESPONSE", "The MCP endpoint returned invalid JSON.");
    }
    if (!matchingResponse(parsed, id)) throw new ProviderError("MCP_INVALID_RESPONSE", "The MCP endpoint returned a mismatched response.");
    return parsed;
  }
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderError("MCP_INVALID_RESPONSE", "The MCP endpoint returned an empty stream.");
  const decoder = new TextDecoder();
  let buffer = "", bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE) throw new ProviderError("PROVIDER_RESPONSE_TOO_LARGE", "The MCP response exceeded the size limit.");
      buffer += decoder.decode(chunk.value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? "";
      for (const event of events) {
        const data = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).replace(/^ /, "")).join("\n");
        if (!data) continue;
        try { const parsed: unknown = JSON.parse(data); if (matchingResponse(parsed, id)) return parsed; } catch { /* Ignore non-response events. */ }
      }
    }
    throw new ProviderError("MCP_INVALID_RESPONSE", "The MCP stream ended without a matching response.");
  } finally { await reader.cancel().catch(() => {}); }
}
async function rpc(session: McpSession, method: string, params: Record<string, unknown> = {}, notification = false): Promise<Record<string, unknown>> {
  const endpoint = validateEndpoint(session.config.endpoint);
  const id = crypto.randomUUID();
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": session.version };
  if (session.config.secret) headers.Authorization = bearer(session.config.secret);
  if (session.sessionId) headers["Mcp-Session-Id"] = session.sessionId;
  const actualParams = session.version === MODERN ? { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientInfo": { name: "lvr-connector", version: "1.0.0" }, "io.modelcontextprotocol/clientCapabilities": {} } } : params;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_MS);
  try {
    const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id }), method, params: actualParams }), redirect: "manual", signal: controller.signal });
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw httpError(response.status); }
    if (response.status === 401 || response.status === 403 || response.status === 429 || response.status >= 500) { await response.body?.cancel(); throw httpError(response.status); }
    if (notification && response.ok) { await response.body?.cancel(); return {}; }
    const reply = await readRpcResponse(response, id);
    if (reply.error) throw new ProviderError("MCP_REQUEST_FAILED", "The MCP provider rejected the request. Check its configured tool and permissions.", response.status, reply.error.code);
    if (!response.ok) throw httpError(response.status);
    if (!record(reply.result)) throw new ProviderError("MCP_INVALID_RESPONSE", "The MCP provider returned an unexpected result.");
    if (reply.result.resultType && reply.result.resultType !== "complete") throw new ProviderError("MCP_INPUT_REQUIRED", "The provider requires an additional interactive step. Complete it in the provider's application.");
    const sessionId = response.headers.get("Mcp-Session-Id");
    if (sessionId && sessionId.length < 1024 && /^[\x21-\x7e]+$/.test(sessionId)) session.sessionId = sessionId;
    return reply.result;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(controller.signal.aborted ? "PROVIDER_TIMEOUT" : "PROVIDER_UNREACHABLE", controller.signal.aborted ? "The MCP provider timed out." : "The MCP provider could not be reached.");
  } finally { clearTimeout(timer); }
}
async function openMcp(config: McpConfig): Promise<McpSession> {
  const session: McpSession = { config: { ...config, endpoint: validateEndpoint(config.endpoint) }, version: MODERN };
  try {
    const discovery = await rpc(session, "server/discover");
    if (Array.isArray(discovery.supportedVersions) && discovery.supportedVersions.includes(MODERN)) return session;
  } catch (error) {
    // Never downgrade authentication, redirect, rate-limit, network, or timeout errors.
    if (!(error instanceof ProviderError) || !(["MCP_REQUEST_FAILED", "MCP_INVALID_RESPONSE"].includes(error.code) || error.status === 400)) throw error;
  }
  session.version = LEGACY; session.sessionId = undefined;
  const initialized = await rpc(session, "initialize", { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "lvr-connector", version: "1.0.0" } });
  if (typeof initialized.protocolVersion !== "string" || ![LEGACY, "2025-06-18", "2025-03-26"].includes(initialized.protocolVersion)) throw new ProviderError("MCP_UNSUPPORTED_VERSION", "The provider's MCP version is not supported.");
  session.version = initialized.protocolVersion;
  await rpc(session, "notifications/initialized", {}, true);
  return session;
}
export async function discoverMcp(config: McpConfig): Promise<McpTool[]> {
  const session = await openMcp(config);
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const result = await rpc(session, "tools/list", cursor ? { cursor } : {});
    if (!Array.isArray(result.tools)) throw new ProviderError("MCP_INVALID_RESPONSE", "The MCP provider did not return a tool list.");
    for (const tool of result.tools) {
      if (record(tool) && typeof tool.name === "string" && tool.name.length <= 128) tools.push({ name: tool.name, ...(typeof tool.description === "string" ? { description: tool.description.slice(0, 1000) } : {}), ...(record(tool.inputSchema) ? { inputSchema: tool.inputSchema } : {}) });
    }
    cursor = typeof result.nextCursor === "string" ? result.nextCursor : undefined;
    if (!cursor || tools.length >= 200) break;
  }
  return tools.slice(0, 200);
}
/** The caller must authorize the exact tool and its arguments before invoking. */
export async function callMcp(config: McpConfig, tool: string, args: Record<string, unknown>): Promise<unknown> {
  if (!tool || tool.length > 128 || /[\u0000-\u001f]/.test(tool)) throw new ProviderError("INVALID_TOOL", "Choose a valid approved MCP tool.");
  if (JSON.stringify(args).length > 65536) throw new ProviderError("INVALID_TOOL_ARGUMENTS", "The tool request is too large.");
  const session = await openMcp(config);
  return callMcpTool(session, tool, args);
}

/** For a configured stateless provider that accepts direct JSON-RPC calls. */
export async function callStatelessMcp(config: McpConfig, tool: string, args: Record<string, unknown>): Promise<unknown> {
  return callMcpTool({ config, version: LEGACY }, tool, args);
}

async function callMcpTool(session: McpSession, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const result = await rpc(session, "tools/call", { name: tool, arguments: args });
  if (result.isError === true) throw new ProviderError("MCP_TOOL_FAILED", "The provider tool reported a failure. No successful action has been confirmed.");
  if (result.structuredContent !== undefined) return result.structuredContent;
  if (Array.isArray(result.content)) {
    const texts = result.content.filter(record).filter(item => item.type === "text" && typeof item.text === "string");
    if (texts.length === 1) { try { return JSON.parse(texts[0].text as string); } catch { return { text: texts[0].text }; } }
  }
  return result;
}

function phoneCredentials(credentials: PhoneCredentials): Record<string, string> {
  requireValue(credentials.accountSid, "Twilio account"); requireValue(credentials.authToken, "Twilio credential"); requireValue(credentials.serviceSid, "Twilio Verify service");
  if (!/^AC[0-9a-fA-F]{32}$/.test(credentials.accountSid) || !/^VA[0-9a-fA-F]{32}$/.test(credentials.serviceSid) || /[^\x20-\x7e]/.test(credentials.authToken)) throw new ProviderError("INVALID_PROVIDER_CONFIG", "The Twilio Verify configuration is invalid.");
  return { Authorization: `Basic ${btoa(`${credentials.accountSid}:${credentials.authToken}`)}`, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
}
function validPhone(phone: string): void {
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new ProviderError("INVALID_PHONE", "Enter a phone number in international format, such as +17025550123.");
}
/** Twilio accepts the send request; pending is not proof of verification. */
export async function sendPhoneCode(credentials: PhoneCredentials, phone: string): Promise<{ providerId: string; status: "pending" }> {
  validPhone(phone);
  const value = await requestJson(`https://verify.twilio.com/v2/Services/${credentials.serviceSid}/Verifications`, { method: "POST", headers: phoneCredentials(credentials), body: new URLSearchParams({ To: phone, Channel: "sms" }) });
  if (value.status !== "pending" || value.to !== phone || typeof value.sid !== "string") throw new ProviderError("VERIFICATION_NOT_STARTED", "The provider did not confirm a pending verification. Try again later.");
  return { providerId: value.sid, status: "pending" };
}
export async function checkPhoneCode(credentials: PhoneCredentials, phone: string, code: string): Promise<{ verified: boolean }> {
  validPhone(phone);
  if (!/^\d{4,10}$/.test(code)) throw new ProviderError("INVALID_CODE", "Enter the verification code from your phone.");
  const value = await requestJson(`https://verify.twilio.com/v2/Services/${credentials.serviceSid}/VerificationCheck`, { method: "POST", headers: phoneCredentials(credentials), body: new URLSearchParams({ To: phone, Code: code }) });
  return { verified: value.status === "approved" && value.to === phone };
}

/** Twilio Messaging submission is separate from Verify; callers claim sends locally. */
export async function sendSmsInvitation(credentials: { accountSid: string; authToken: string; messagingServiceSid: string }, input: { to: string; text: string }): Promise<{ providerId: string }> {
  validPhone(input.to);
  requireValue(credentials.accountSid, 'Twilio account');
  requireValue(credentials.authToken, 'Twilio credential');
  requireValue(credentials.messagingServiceSid, 'Twilio Messaging service');
  if (!/^AC[0-9a-fA-F]{32}$/.test(credentials.accountSid) || !/^MG[0-9a-fA-F]{32}$/.test(credentials.messagingServiceSid) || /[^\x20-\x7e]/.test(credentials.authToken) || !input.text.trim() || input.text.length > 1600) throw new ProviderError('INVALID_PROVIDER_CONFIG', 'The Twilio Messaging configuration or invitation is invalid.');
  const value = await requestJson(`https://api.twilio.com/2010-04-01/Accounts/${credentials.accountSid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${credentials.accountSid}:${credentials.authToken}`)}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ To: input.to, Body: input.text, MessagingServiceSid: credentials.messagingServiceSid }),
  });
  if (typeof value.sid !== 'string' || !/^SM[0-9a-fA-F]{32}$/.test(value.sid) || value.to !== input.to || value.account_sid !== credentials.accountSid || value.error_code != null || !['accepted', 'queued', 'sending', 'sent', 'delivered'].includes(String(value.status))) throw new ProviderError('SMS_NOT_CONFIRMED', 'Twilio did not confirm invitation submission. Check messaging activity before sending again.');
  return { providerId: value.sid };
}
/** SendGrid's acceptance receipt proves submission, not inbox delivery. No implicit retry. */
export async function sendEmail(credentials: EmailCredentials, input: { to: string; subject: string; text: string; idempotencyKey: string }): Promise<{ providerId: string }> {
  requireValue(credentials.apiKey, "SendGrid API key"); requireValue(credentials.from, "Verified sender address");
  const email = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
  if (!email.test(input.to) || !email.test(credentials.from) || input.to.length > 254 || credentials.from.length > 254 || /[\r\n]/.test(input.subject) || !input.subject.trim() || input.subject.length > 300 || !input.text.trim() || input.text.length > 100000 || !/^[A-Za-z0-9_.:-]{1,256}$/.test(input.idempotencyKey)) throw new ProviderError("INVALID_EMAIL", "The email request is invalid.");
  const authorization = bearer(credentials.apiKey);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_MS);
  try {
    const response = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST", headers: { Authorization: authorization, "Content-Type": "application/json" },
      redirect: "manual", signal: controller.signal,
      body: JSON.stringify({
        personalizations: [{ to: [{ email: input.to }] }], from: { email: credentials.from },
        subject: input.subject, content: [{ type: "text/plain", value: input.text }],
        // This is a correlation ID only. Callers must claim and deduplicate sends locally.
        custom_args: { lvr_request_id: input.idempotencyKey },
      }),
    });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw httpError(response.status);
    if (response.status !== 202) throw new ProviderError("EMAIL_NOT_CONFIRMED", "SendGrid did not confirm email submission.", response.status);
    const receipt = response.headers.get("X-Message-Id");
    if (!receipt || !/^[\x21-\x7e]{1,1024}$/.test(receipt)) throw new ProviderError("EMAIL_NOT_CONFIRMED", "SendGrid accepted the request without a usable submission receipt. Check delivery activity before requesting another send.", response.status);
    return { providerId: receipt };
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(controller.signal.aborted ? "PROVIDER_TIMEOUT" : "PROVIDER_UNREACHABLE", controller.signal.aborted ? "SendGrid did not confirm submission before the request timed out. Check delivery activity before requesting another send." : "Email submission could not be confirmed. Check SendGrid delivery activity before requesting another send.");
  } finally { clearTimeout(timer); }
}
