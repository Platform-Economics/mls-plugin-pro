import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPhoneCode, callMcp, discoverMcp, searchTrestle, sendEmail, sendSmsInvitation, checkTrestleAccount,validateTrestleApiUrl,TRESTLE_API_URL,getTrestleMember } from "../lib/lvr/providers";
import { openSecret, ProviderError, randomToken, sealSecret, sha256, validateEndpoint } from "../lib/lvr/security";

async function mockedFetch<T>(handler: typeof fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  try { return await run(); } finally { globalThis.fetch = original; }
}
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json", ...headers } });

test("provider endpoint rejects credential URLs and internal-network representations", () => {
  for (const endpoint of ["http://api.example.com/mcp", "https://127.0.0.1/mcp", "https://2130706433/mcp", "https://0x7f000001/mcp", "https://[::1]/mcp", "https://localhost/mcp", "https://api.internal/mcp", "https://user:secret@api.example.com/mcp", "https://api.example.com/mcp?api_key=secret", "https://api.example.com:8443/mcp", "https://169.254.169.254/latest", "https://127-0-0-1.nip.io/mcp"]) assert.throws(() => validateEndpoint(endpoint), ProviderError, endpoint);
  assert.equal(validateEndpoint("https://API.Example.COM:443/mcp"), "https://api.example.com/mcp");
});

test("vault encryption is randomized, authenticated, and rejects a different key", async () => {
  const key = randomToken(32), otherKey = randomToken(32);
  const a = await sealSecret("sensitive credential", key);
  const b = await sealSecret("sensitive credential", key);
  assert.notEqual(a, b);
  assert.equal(await openSecret(a, key), "sensitive credential");
  assert.ok(!a.includes("sensitive credential"));
  await assert.rejects(() => openSecret(a, otherKey), (e: unknown) => e instanceof ProviderError && e.code === "CREDENTIAL_UNAVAILABLE");
  const parts = a.split("."); parts[2] = `${parts[2][0] === "A" ? "B" : "A"}${parts[2].slice(1)}`;
  await assert.rejects(() => openSecret(parts.join("."), key), ProviderError);
  await assert.rejects(() => sealSecret("x", "short"), ProviderError);
  assert.equal(await sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("Trestle keeps credentials out of URLs, escapes OData and bounds results", async () => {
  let count = 0;
  await mockedFetch(async (input, init) => {
    const url = new URL(String(input)); count++;
    assert.equal(url.origin, "https://api.cotality.com");
    assert.ok(!url.toString().includes("client-secret"));
    assert.equal(init?.redirect, "manual");
    if (url.pathname.endsWith("/token")) return json({ access_token: "provider-token" });
    assert.equal(url.searchParams.get("$top"), "2");
    assert.ok(url.searchParams.get("$filter")?.includes("City eq 'O''Brien'"));
    assert.ok(url.searchParams.get("$filter")?.includes("InternetEntireListingDisplayYN eq true"));
    assert.ok(url.searchParams.get("$select")?.includes("ListOfficeName"));
    return json({ value: [{ ListingKey: "a" }, { ListingKey: "b" }, { ListingKey: "c" }] });
  }, async () => {
    const rows = await searchTrestle({ clientId: "client", secret: "client-secret" }, { city: "O'Brien", limit: 2 });
    assert.equal(rows.length, 2);
  });
  assert.equal(count, 2);
  await assert.rejects(() => searchTrestle({ clientId: "x", secret: "y" }, { limit: 500 }), ProviderError);
});

test('Trestle token authentication establishes account activity independently of resource capabilities',async()=>{
  const calls:string[]=[];
  await mockedFetch(async(input,init)=>{
    const url=new URL(String(input));calls.push(url.pathname);
    assert.equal(init?.redirect,'manual');
    if(url.pathname.endsWith('/token'))return json({access_token:'fixture-token',token_type:'Bearer'});
    assert.equal(url.searchParams.get('$top'),'1');
    if(url.pathname.endsWith('/Member'))return json({error:'private-provider-detail'},403);
    if(url.pathname.endsWith('/Office'))return json({value:'malformed'});
    return json({value:[]});
  },async()=>{
    const result=await checkTrestleAccount({clientId:'fixture-id',secret:'fixture-secret',apiUrl:TRESTLE_API_URL});
    assert.equal(result.accountActive,true);
    assert.deepEqual(result.capabilities,{members:false,offices:null,properties:true});
    assert.ok(!JSON.stringify(result).includes('fixture-token'));
    assert.ok(!JSON.stringify(result).includes('private-provider-detail'));
  });
  assert.equal(calls.length,4);
});

test('member credential checks can authenticate without fetching any MLS records',async()=>{
  let calls=0;
  await mockedFetch(async(input)=>{calls++;assert.ok(String(input).endsWith('/token'));return json({access_token:'fixture-token'});},async()=>{
    const result=await checkTrestleAccount({clientId:'fixture-id',secret:'fixture-secret'},{includeCapabilities:false});
    assert.equal(result.accountActive,true);assert.deepEqual(result.capabilities,{members:null,offices:null,properties:null});
  });
  assert.equal(calls,1);
});

test('Trestle client secrets cannot be sent to arbitrary endpoints or redirected token URLs',async()=>{
  assert.equal(validateTrestleApiUrl(TRESTLE_API_URL+'/'),TRESTLE_API_URL);
  for(const url of ['https://untrusted.example.com/trestle/odata','https://api.cotality.com/other','https://api.cotality.com/trestle/odata?client_secret=secret']){
    let calls=0;
    await mockedFetch(async()=>{calls++;throw new Error('must not call');},async()=>{
      await assert.rejects(()=>checkTrestleAccount({clientId:'fixture-id',secret:'fixture-secret',apiUrl:url}),ProviderError);
    });assert.equal(calls,0);
  }
  let calls=0;
  await mockedFetch(async(_input,init)=>{calls++;assert.equal(init?.redirect,'manual');return new Response('private-token-detail',{status:302,headers:{Location:'https://untrusted.example.com'}});},async()=>{
    await assert.rejects(()=>checkTrestleAccount({clientId:'fixture-id',secret:'fixture-secret'}),(error:unknown)=>error instanceof ProviderError&&!error.message.includes('private-token-detail'));
  });assert.equal(calls,1);
});

test('exact Trestle member reads accept only a matching bounded source record',async()=>{
  await mockedFetch(async(input)=>{
    const url=new URL(String(input));if(url.pathname.endsWith('/token'))return json({access_token:'fixture-token'});
    assert.equal(url.searchParams.get('$top'),'2');
    assert.equal(url.searchParams.get('$filter'),"MemberMlsId eq '000123' or MemberKey eq '000123'");
    return json({value:[{MemberKey:'source-123',MemberMlsId:'000123',MemberFullName:'Fixture Member',MemberStatus:'Active'}]});
  },async()=>{assert.equal((await getTrestleMember({clientId:'fixture-id',secret:'fixture-secret'},'000123')).memberId,'000123');});
  await mockedFetch(async(input)=>String(input).endsWith('/token')?json({access_token:'fixture-token'}):json({value:[{MemberKey:'other',MemberMlsId:'999999'}]}),async()=>{
    await assert.rejects(()=>getTrestleMember({clientId:'fixture-id',secret:'fixture-secret'},'000123'),ProviderError);
  });
});

test("modern MCP carries per-request metadata and handles SSE result safely", async () => {
  let calls = 0;
  await mockedFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)); calls++;
    assert.equal(body.params._meta["io.modelcontextprotocol/protocolVersion"], "2026-07-28");
    assert.deepEqual(body.params._meta["io.modelcontextprotocol/clientCapabilities"], {});
    if (body.method === "server/discover") return json({ jsonrpc: "2.0", id: body.id, result: { resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} } } });
    assert.equal(body.method, "tools/call");
    const content = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { resultType: "complete", structuredContent: { value: [{ ListingKey: "safe" }] } } })}\n\n`;
    return new Response(content, { headers: { "Content-Type": "text/event-stream" } });
  }, async () => { assert.deepEqual(await callMcp({ endpoint: "https://provider.example.com/mcp", secret: "secret" }, "search", {}), { value: [{ ListingKey: "safe" }] }); });
  assert.equal(calls, 2);
});

test("legacy MCP handshake carries session and sends initialized notification", async () => {
  const methods: string[] = [];
  await mockedFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)); methods.push(body.method);
    if (body.method === "server/discover") return json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } }, 400);
    if (body.method === "initialize") return json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } } }, 200, { "Mcp-Session-Id": "session123" });
    assert.equal(new Headers(init?.headers).get("Mcp-Session-Id"), "session123");
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    return json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "search", inputSchema: { type: "object" } }] } });
  }, async () => { assert.equal((await discoverMcp({ endpoint: "https://provider.example.com/mcp" }))[0].name, "search"); });
  assert.deepEqual(methods, ["server/discover", "initialize", "notifications/initialized", "tools/list"]);
});

test("MCP does not follow redirects or retry authentication failures", async () => {
  for (const status of [302, 401, 403]) {
    let calls = 0;
    await mockedFetch(async (_input, init) => {
      calls++; assert.equal(init?.redirect, "manual");
      return new Response("private upstream details", { status, headers: { Location: "https://unapproved.example.com/steal" } });
    }, async () => { await assert.rejects(() => discoverMcp({ endpoint: "https://provider.example.com/mcp", secret: "secret" }), (e: unknown) => e instanceof ProviderError && !e.message.includes("private upstream details")); });
    assert.equal(calls, 1);
  }
});

test("phone verification requires approved status for the same phone", async () => {
  const credentials = { accountSid: `AC${"a".repeat(32)}`, authToken: "auth", serviceSid: `VA${"b".repeat(32)}` };
  await mockedFetch(async () => json({ status: "approved", to: "+17025550124" }), async () => { assert.deepEqual(await checkPhoneCode(credentials, "+17025550123", "123456"), { verified: false }); });
  await mockedFetch(async () => json({ status: "approved", to: "+17025550123" }), async () => { assert.deepEqual(await checkPhoneCode(credentials, "+17025550123", "123456"), { verified: true }); });
});

test('member SMS invitations use Twilio Messaging with a real submission receipt', async () => {
  const credentials = { accountSid: `AC${'a'.repeat(32)}`, authToken: 'fixture-token', messagingServiceSid: `MG${'b'.repeat(32)}` };
  const sid = `SM${'c'.repeat(32)}`;
  let calls = 0;
  await mockedFetch(async (input, init) => {
    calls++;
    assert.equal(String(input), `https://api.twilio.com/2010-04-01/Accounts/${credentials.accountSid}/Messages.json`);
    assert.equal(init?.method, 'POST'); assert.equal(init?.redirect, 'manual');
    const body = new URLSearchParams(String(init?.body));
    assert.equal(body.get('To'), '+17025550123'); assert.equal(body.get('MessagingServiceSid'), credentials.messagingServiceSid);
    assert.equal(body.get('Body'), 'Fixture invitation.'); assert.equal(body.has('Channel'), false);
    return json({ sid, to: '+17025550123', account_sid: credentials.accountSid, status: 'accepted', error_code: null }, 201);
  }, async () => { assert.deepEqual(await sendSmsInvitation(credentials, { to: '+17025550123', text: 'Fixture invitation.' }), { providerId: sid }); });
  assert.equal(calls, 1);
  await mockedFetch(async () => { throw new Error('Must not send with a Verify SID'); }, async () => {
    await assert.rejects(() => sendSmsInvitation({ ...credentials, messagingServiceSid: `VA${'b'.repeat(32)}` }, { to: '+17025550123', text: 'Fixture invitation.' }), ProviderError);
  });
});

test('SMS invitation submission never invents a receipt or follows provider redirects', async () => {
  const credentials = { accountSid: `AC${'a'.repeat(32)}`, authToken: 'fixture-token', messagingServiceSid: `MG${'b'.repeat(32)}` };
  for (const response of [json({ status: 'accepted', to: '+17025550123' }, 201), new Response(null, { status: 302, headers: { Location: 'https://untrusted.example.com' } })]) {
    let calls = 0;
    await mockedFetch(async (_input, init) => { calls++; assert.equal(init?.redirect, 'manual'); return response; }, async () => {
      await assert.rejects(() => sendSmsInvitation(credentials, { to: '+17025550123', text: 'Fixture invitation.' }), ProviderError);
    });
    assert.equal(calls, 1);
  }
});

const emailCredentials = { apiKey: "test-secret", from: "sender@example.com" };
const emailInput = { to: "buyer@example.com", subject: "Invitation", text: "A test.", idempotencyKey: "invitation:123" };

test("SendGrid submits one recipient and accepts an empty 202 with a provider receipt", async () => {
  let calls = 0;
  await mockedFetch(async (input, init) => {
    calls++;
    assert.equal(String(input), "https://api.sendgrid.com/v3/mail/send");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization"), "Bearer test-secret");
    assert.equal(headers.get("Content-Type"), "application/json");
    assert.equal(headers.get("Idempotency-Key"), null);
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "manual");
    assert.ok(init?.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(String(init?.body)), {
      personalizations: [{ to: [{ email: "buyer@example.com" }] }], from: { email: "sender@example.com" },
      subject: "Invitation", content: [{ type: "text/plain", value: "A test." }],
      custom_args: { lvr_request_id: "invitation:123" },
    });
    return new Response(null, { status: 202, headers: { "X-Message-Id": "provider-receipt" } });
  }, async () => { assert.deepEqual(await sendEmail(emailCredentials, emailInput), { providerId: "provider-receipt" }); });
  assert.equal(calls, 1);
});

test("SendGrid never invents acceptance receipts or retries ambiguous responses", async () => {
  for (const [status, headers] of [[202, {}], [202, { "X-Message-Id": "x".repeat(1025) }], [200, { "X-Message-Id": "not-accepted" }]] as const) {
    let calls = 0;
    await mockedFetch(async () => { calls++; return new Response(null, { status, headers }); }, async () => {
      await assert.rejects(() => sendEmail(emailCredentials, emailInput), (e: unknown) => e instanceof ProviderError && e.code === "EMAIL_NOT_CONFIRMED");
    });
    assert.equal(calls, 1);
  }
});

test("SendGrid blocks redirects and returns sanitized provider errors without retrying", async () => {
  for (const [status, code] of [[302, "PROVIDER_REDIRECT_BLOCKED"], [401, "PROVIDER_AUTH_FAILED"], [403, "PROVIDER_AUTH_FAILED"], [429, "PROVIDER_RATE_LIMIT"], [500, "PROVIDER_REQUEST_FAILED"]] as const) {
    let calls = 0;
    await mockedFetch(async (_input, init) => {
      calls++; assert.equal(init?.redirect, "manual");
      return new Response("secret provider details", { status, headers: { Location: "https://unapproved.example.com/steal" } });
    }, async () => {
      await assert.rejects(() => sendEmail(emailCredentials, emailInput), (e: unknown) => e instanceof ProviderError && e.code === code && !e.message.includes("secret provider details") && !e.message.includes("test-secret"));
    });
    assert.equal(calls, 1);
  }
  let calls = 0;
  await mockedFetch(async () => { calls++; throw new Error("private network details"); }, async () => {
    await assert.rejects(() => sendEmail(emailCredentials, emailInput), (e: unknown) => e instanceof ProviderError && e.code === "PROVIDER_UNREACHABLE" && !e.message.includes("private network details"));
  });
  assert.equal(calls, 1);
});

test("SendGrid rejects missing credentials and invalid email input before sending", async () => {
  let calls = 0;
  await mockedFetch(async () => { calls++; throw new Error("must not send"); }, async () => {
    await assert.rejects(() => sendEmail({ ...emailCredentials, apiKey: "" }, emailInput), (e: unknown) => e instanceof ProviderError && e.code === "PROVIDER_NOT_CONFIGURED");
    await assert.rejects(() => sendEmail({ ...emailCredentials, apiKey: "key\r\ninjected" }, emailInput), (e: unknown) => e instanceof ProviderError && e.code === "INVALID_CREDENTIAL");
    for (const from of ["LVR <sender@example.com>", "sender@example.com\nother@example.com", "invalid"]) await assert.rejects(() => sendEmail({ ...emailCredentials, from }, emailInput), (e: unknown) => e instanceof ProviderError && e.code === "INVALID_EMAIL");
    for (const change of [{ to: "one@example.com,two@example.com" }, { subject: "\r\nBcc: other@example.com" }, { subject: "" }, { text: "" }, { idempotencyKey: "unbounded\nkey" }]) await assert.rejects(() => sendEmail(emailCredentials, { ...emailInput, ...change }), (e: unknown) => e instanceof ProviderError && e.code === "INVALID_EMAIL");
  });
  assert.equal(calls, 0);
});
