import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { beforeEach, afterEach, test } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../db/schema';
import { randomToken, sealSecret } from '../lib/lvr/security';
import { memberRevision } from '../lib/lvr/member-record';
import type { DeliveryConfigurationStatus, DeliveryField } from '../lib/lvr/types';
import type { DirectoryMember } from '../lib/lvr/hetibank-directory';

// Test-only binding. The production modules still import the real Worker binding.
const runtime: Record<string, unknown> = {};
(globalThis as unknown as { __LVR_TEST_ENV: Record<string, unknown> }).__LVR_TEST_ENV = runtime;
const associationConnectionModule = new URL('../lib/lvr/association-connection.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env = globalThis.__LVR_TEST_ENV', shortCircuit: true };
    if (specifier === './association-connection') return { url: `data:text/javascript,${encodeURIComponent(`
      export * from ${JSON.stringify(associationConnectionModule)};
      export async function readAssociationMemberForVerification(memberId) {
        const r=globalThis.__LVR_TEST_ENV; r.sourceReads++;
        if(r.sourceUnavailable)throw new Error('Fixture source unavailable');
        const member=await r.DB.prepare('SELECT * FROM members WHERE member_id=?').bind(memberId).first();
        if(!member)throw new Error('Fixture source member missing');
        return {key:'source-'+memberId,memberId,displayName:member.display_name,email:member.email,phone:member.phone,
          licenseNumber:member.license_number,officeId:member.brokerage_id,status:member.active?'Active':'Inactive',
          ...(r.sourceOverrides.get(memberId)||{})};
      }
    `)}`, shortCircuit: true };
    if (specifier === './governance-model') return {url:`data:text/javascript,${encodeURIComponent(`
      export async function advanceGovernanceChunk(input){return globalThis.__LVR_TEST_ENV.advanceGovernanceModel('generate',input)}
      export async function advanceGovernanceAudit(input){return globalThis.__LVR_TEST_ENV.advanceGovernanceModel('audit',input)}
    `)}`,shortCircuit:true};
    return next(specifier, context);
  },
});

let sqlite: DatabaseSync;
class Prepared {
  private values: SQLInputValue[] = [];
  constructor(private sql: string) {}
  bind(...args: unknown[]) { this.values = args as SQLInputValue[]; return this; }
  async first<T>(column?: string): Promise<T | null> {
    const row = sqlite.prepare(this.sql).get(...this.values);
    return row ? (column ? row[column] : { ...row }) as T : null;
  }
  async all<T>() { return { results: sqlite.prepare(this.sql).all(...this.values).map(r => ({ ...r })) as T[] }; }
  runSync() { const r = sqlite.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
  async run() { return this.runSync(); }
}

const { executeAction } = await import('../lib/lvr/actions');
const { callLvrTool, mcpTools } = await import('../lib/lvr/mcp');
const governanceService = await import('../lib/lvr/governance-service');
const { workspace, deliverySettings } = await import('../lib/lvr/store');
const registry = await import('../lib/lvr/association-vendors');
const marketplace = await import('../lib/lvr/marketplace');
const { TRESTLE_API_URL, TRESTLE_TOKEN_URL } = await import('../lib/lvr/trestle-endpoints');
const quote = (v: string) => `"${v.replaceAll('"', '""')}"`;

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  for (const table of Object.values(schema)) {
    const config = getTableConfig(table);
    const columns = config.columns.map(c => {
      const def = c.default === undefined ? '' : typeof c.default === 'string' ? ` DEFAULT '${c.default.replaceAll("'", "''")}'` : ` DEFAULT ${String(c.default)}`;
      return `${quote(c.name)} ${c.getSQLType()}${c.primary ? ' PRIMARY KEY' : ''}${c.notNull ? ' NOT NULL' : ''}${def}`;
    });
    sqlite.exec(`CREATE TABLE ${quote(config.name)} (${columns.join(',')})`);
    for (const index of config.indexes) {
      const i = index.config;
      sqlite.exec(`CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${quote(i.name)} ON ${quote(config.name)} (${i.columns.map(c => quote((c as { name: string }).name)).join(',')})`);
    }
  }
  for (const key of Object.keys(runtime)) delete runtime[key];
  Object.assign(runtime, {
    DB: {
      prepare: (sql: string) => new Prepared(sql),
      batch: async (statements: Prepared[]) => {
        sqlite.exec('BEGIN IMMEDIATE');
        try { const results = statements.map(s => s.runSync()); sqlite.exec('COMMIT'); return results; }
        catch (e) { sqlite.exec('ROLLBACK'); throw e; }
      },
    },
    LVR_OWNER_EMAIL: 'owner@example.com', LVR_VAULT_KEY: randomToken(32),
    LVR_PUBLIC_URL: 'https://lvr.example.com', SENDGRID_API_KEY: 'test-only-key', LVR_EMAIL_FROM: 'sender@example.com',
    sourceReads: 0, sourceUnavailable: false, sourceOverrides: new Map<string, Partial<DirectoryMember>>(),
  });
});
afterEach(() => sqlite.close());

const user = (name: string) => ({ userId: name, email: `${name}@example.com`, displayName: name, fullName: name });
const owner = user('owner');
const code = (expected: string) => (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === expected;

async function agent(name: string) {
  const u = user(name);
  // Test-only source fixture: production exposes no manual membership write path.
  sqlite.prepare('INSERT INTO members (member_id,license_number,email,phone,display_name,brokerage_id,role,active,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(`m-${name}`,`lic-${name}`,u.email,'',name,'brokerage-a','agent',1,new Date().toISOString());
  await executeAction(u, 'save_profile', { displayName: name, memberId: `m-${name}`, licenseNumber: `lic-${name}`, brokerageId: 'brokerage-a', phone: '+17025550123', contactEmail: u.email });
  // Fixture represents an already completed phone verification, without sending SMS.
  sqlite.prepare('UPDATE profiles SET phone_verified=1 WHERE user_id=?').run(name);
  const member = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get(`m-${name}`)!;
  sqlite.prepare('INSERT INTO member_bindings (owner_id,member_id,member_revision,verified_at) VALUES (?,?,?,?)')
    .run(u.userId, member.member_id, memberRevision(member), new Date().toISOString());
  return u;
}
async function invitation(agentUser: ReturnType<typeof user>, clientName: string) {
  const draft = await executeAction(agentUser, 'prepare_invitation', { email: `${clientName}@example.com`, clientName }) as {invitation:{id:string};invitationUrl:string};
  return { id: draft.invitation.id as string, token: new URL(draft.invitationUrl).searchParams.get('token')! };
}

const listingCapability={key:'listing.search' as const,tool:'listings',fields:[{path:'limit',source:'search.limit' as const},{path:'status',source:'search.status' as const}]};
const vendorSecret='fixture-owned-listing-token';
function providerFixture() {
  const original=globalThis.fetch;
  const requests:Array<{url:string;method:string;body:string}>=[];
  let tokenAccepted=true;
  globalThis.fetch=async(input,init)=>{
    const url=String(input),body=String(init?.body||'');
    requests.push({url,method:init?.method||'GET',body});
    if(url===TRESTLE_TOKEN_URL){
      const form=new URLSearchParams(body);
      assert.equal(form.get('grant_type'),'client_credentials');assert.equal(form.get('scope'),'api');
      return tokenAccepted?Response.json({access_token:'fixture-trestle-access',token_type:'Bearer',expires_in:300}):Response.json({error:'invalid_client'},{status:401});
    }
    assert.equal(url,'https://feed.example.com/mcp','Only the explicitly chosen approved vendor receives listing requests.');
    assert.equal(new Headers(init?.headers).get('Authorization'),`Bearer ${vendorSecret}`);
    const rpc=JSON.parse(body);let result:unknown;
    if(rpc.method==='server/discover')result={supportedVersions:['2026-07-28'],capabilities:{tools:{}}};
    else if(rpc.method==='tools/list')result={tools:[{name:listingCapability.tool,inputSchema:{type:'object',required:['limit','status'],properties:{limit:{type:'integer'},status:{type:'string'}}}}]};
    else{
      assert.equal(rpc.method,'tools/call');assert.equal(rpc.params.name,listingCapability.tool);
      assert.equal(rpc.params.arguments.status,'Active');assert.ok(rpc.params.arguments.limit<=20);
      result={structuredContent:{listings:[]}};
    }
    return Response.json({jsonrpc:'2.0',id:rpc.id,result});
  };
  return {requests,revokeToken(){tokenAccepted=false;},restore(){globalThis.fetch=original;}};
}
async function configureListingVendor(u:ReturnType<typeof user>,select=true){
  const admin=(await workspace(owner)).profile,profile=(await workspace(u)).profile;
  const vendor=(await registry.createAssociationVendor(admin,{name:'Fixture MLS vendor',category:'listing',description:'Approved fixture listing provider',website:'https://feed.example.com',mcpEndpoint:'https://feed.example.com/mcp',status:'approved',capabilities:[listingCapability],monthlyPriceCents:0})).items[0];
  await executeAction(u,'select_vendor',{vendorId:vendor.id});
  await marketplace.saveVendorConnection(profile,{vendorId:vendor.id,secret:vendorSecret});
  await executeAction(u,'test_vendor_connection',{vendorId:vendor.id});
  if(select)await executeAction(u,'set_listing_provider',{vendorId:vendor.id});
  return vendor;
}
async function publishFeedPolicy(){
  const policy=(await workspace(owner)).associationPolicy;
  await executeAction(owner,'save_policy',{scope:'association',policy:{...policy,approved:true,sourceAgreement:'Fixture approved agreement',ruleVersion:'fixture-1',idxDisclosure:'Fixture listing disclosure',idxIconUrl:'https://feed.example.com/idx.png',copyright:'Fixture MLS',approvedHosts:['feed.example.com']}});
  // Runtime policy requires an explicit publication; staged settings are insufficient.
  const staged=sqlite.prepare('SELECT data FROM policies WHERE id=?').get('association')!.data;
  sqlite.prepare('INSERT INTO governance_publications (id,version,job_id,source_manifest,manifest_hash,bundle_hash,policy,rules,terms_text,validation,published_by,published_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('fixture-publication',1,'fixture-job','[]','fixture-manifest','fixture-bundle',staged,'[]','Fixture published terms','{}',owner.userId,new Date().toISOString());
  sqlite.prepare('INSERT INTO governance_active (id,publication_id,version) VALUES (?,?,?)').run('association','fixture-publication',1);
}

test('self-declared member details cannot grant a role; registry revocation removes authority', async () => {
  const a = await agent('agent-a');
  assert.equal((await workspace(a)).profile.role, 'agent');
  await executeAction(user('stranger'), 'save_profile', { displayName: 'stranger', memberId: 'm-agent-a', licenseNumber: 'lic-agent-a', brokerageId: 'brokerage-a', phone: '', contactEmail: 'stranger@example.com' });
  assert.equal((await workspace(user('stranger'))).profile.role, 'pending');
  sqlite.prepare('UPDATE members SET active=0 WHERE member_id=?').run('m-agent-a');
  // Revocation invalidates the completed binding and requires fresh verification.
  assert.notEqual((await workspace(a)).profile.membershipStatus, 'active');
  await assert.rejects(() => executeAction(a, 'prepare_invitation', { email: 'buyer@example.com', clientName: 'buyer' }), code('membership_required'));
  await assert.rejects(() => executeAction(user('stranger'), 'save_member', {}), code('forbidden'));
});

test('the workspace owner cannot create or edit authoritative member records through application actions', async () => {
  const proposed = { memberId: 'source-fixture', licenseNumber: 'lic-fixture', email: 'fixture@example.com', displayName: 'Fixture Member', brokerageId: 'fixture-office', role: 'broker', active: true };
  for (const channel of ['ui', 'mcp'] as const) {
    await assert.rejects(() => executeAction(owner, 'save_member', proposed, channel), code('member_source_read_only'));
  }
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM members').get()?.count, 0);
  await agent('agent-a');
  const before = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a');
  await assert.rejects(() => executeAction(owner, 'save_member', { ...proposed, memberId: 'm-agent-a', active: false }), code('member_source_read_only'));
  assert.deepEqual(sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a'), before);
});

test('the member directory MCP link opens the stable admin route and rejects non-admin users', async () => {
  const result = await callLvrTool(owner, 'lvr_open_settings', { section: 'members' });
  assert.equal((result.structuredContent as { url: string }).url, 'https://lvr.example.com/admin/members');
  await assert.rejects(() => callLvrTool(user('stranger'), 'lvr_open_settings', { section: 'members' }), code('forbidden'));
});

test('admin settings links use the settings page while preserving the delivery alias', async () => {
  for (const section of ['settings', 'delivery']) {
    const result=await callLvrTool(owner,'lvr_open_settings',{section});
    assert.equal((result.structuredContent as {url:string}).url,'https://lvr.example.com/admin/settings');
    await assert.rejects(()=>callLvrTool(user('stranger'),'lvr_open_settings',{section}),code('forbidden'));
  }
});

test('document MCP management requires admin authority and exact confirmed file identities', async () => {
  const identity={id:'failed-test-upload',sha256:'a'.repeat(64)};
  sqlite.prepare('INSERT INTO governance_documents (id,title,filename,media_type,byte_length,original_key,source_hash,status,active,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(identity.id,'Failed fixture','fixture.md','text/markdown',8,'private-fixture-original',identity.sha256,'extraction_failed',0,'owner',new Date().toISOString());
  for(const name of ['lvr_get_document_library','lvr_delete_governance_documents','lvr_restore_governance_document']) {
    await assert.rejects(()=>callLvrTool(user('stranger'),name,{}),code('forbidden'));
  }
  const before=await callLvrTool(owner,'lvr_get_document_library',{});
  assert.equal((before.structuredContent as {total:number}).total,1);
  await assert.rejects(()=>callLvrTool(owner,'lvr_delete_governance_documents',{documents:[identity]}));
  await assert.rejects(()=>callLvrTool(owner,'lvr_delete_governance_documents',{documents:[{...identity,sha256:'b'.repeat(64)}],confirmed:true}));
  assert.equal(sqlite.prepare('SELECT deleted_at FROM governance_documents WHERE id=?').get(identity.id)?.deleted_at,null);
  const removed=await callLvrTool(owner,'lvr_delete_governance_documents',{documents:[identity],confirmed:true});
  assert.equal((removed.structuredContent as {total:number}).total,0);
  assert.equal((removed.structuredContent as {deletedDocuments:unknown[]}).deletedDocuments.length,1);
  const record=sqlite.prepare('SELECT * FROM governance_documents WHERE id=?').get(identity.id)!;
  assert.ok(record.deleted_at);
  assert.equal(record.original_key,'private-fixture-original');
  assert.equal(record.active,0);
  const restored=await callLvrTool(owner,'lvr_restore_governance_document',identity);
  assert.equal((restored.structuredContent as {total:number}).total,1);
  assert.equal(sqlite.prepare('SELECT deleted_at,active FROM governance_documents WHERE id=?').get(identity.id)?.deleted_at,null);
  assert.equal(sqlite.prepare('SELECT active FROM governance_documents WHERE id=?').get(identity.id)?.active,0);
});

test('governance continuation MCP performs one existing admin job step and returns only safe progress', async () => {
  const objects=new Map<string,Uint8Array>();
  runtime.BUCKET={
    async put(key:string,value:Uint8Array|string){objects.set(key,typeof value==='string'?new TextEncoder().encode(value):Uint8Array.from(value));return {key};},
    async get(key:string){const bytes=objects.get(key);return bytes?{size:bytes.length,text:async()=>new TextDecoder().decode(bytes),body:new ReadableStream({start(controller){controller.enqueue(Uint8Array.from(bytes));controller.close();}})}:null;},
  };
  const providerCalls:Array<{stage:string;responseId?:string}>=[];
  const secret='fixture-private-processing-key-123';
  const source='Always display the source brokerage. PRIVATE_FIXTURE_SOURCE_TEXT';
  runtime.advanceGovernanceModel=async(stage:string,input:{apiKey:string;responseId?:string})=>{
    assert.equal(input.apiKey,secret);
    providerCalls.push({stage,responseId:input.responseId});
    return {state:'pending',responseId:input.responseId||'resp_fixture_governance_mcp',providerStatus:input.responseId?'in_progress':'queued'};
  };
  const admin=(await workspace(owner)).profile;
  await governanceService.saveGovernanceModel(admin,{apiKey:secret,model:'fixture-model'});
  await governanceService.storeGovernanceDocument(admin,{id:'fixture-processing-source',filename:'fixture-source.txt',contentType:'text/plain',bytes:new TextEncoder().encode(source)});
  const started=await governanceService.startGovernanceGeneration(admin),jobId=started.generation.jobId!;
  const name='lvr_continue_governance_processing';
  const descriptor=mcpTools.find(tool=>tool.name===name)!;
  assert.equal(descriptor.annotations.readOnlyHint,false);
  assert.equal(descriptor.annotations.idempotentHint,false);
  for(const outsider of [user('stranger'),await agent('agent-a')])await assert.rejects(()=>callLvrTool(outsider,name,{jobId}),code('forbidden'));
  await assert.rejects(()=>callLvrTool(owner,name,{jobId:'missing-existing-job'}),code('generation_not_found'));
  for(const args of [{},{jobId:'../bad'},{jobId,apiKey:secret}])await assert.rejects(()=>callLvrTool(owner,name,args));
  assert.equal(providerCalls.length,0);

  const library=await callLvrTool(owner,'lvr_get_document_library',{});
  assert.equal((library.structuredContent as {processing:{jobId:string}}).processing.jobId,jobId);
  const submitted=await callLvrTool(owner,name,{jobId});
  const progress=submitted.structuredContent as {processing:{jobId:string;status:string;completed:number;total:number;providerStatus:string;waitingForResponse:boolean;canAdvance:boolean};draftSummary:unknown};
  assert.equal(providerCalls.length,1,'One MCP call submits at most one provider step.');
  assert.equal(progress.processing.jobId,jobId);
  assert.equal(progress.processing.status,'generating');
  assert.equal(progress.processing.providerStatus,'queued');
  assert.equal(progress.processing.waitingForResponse,true);
  assert.equal(progress.processing.canAdvance,true);
  assert.equal(progress.processing.completed,0);
  assert.equal(progress.processing.total,3);
  assert.equal(progress.draftSummary,null);
  const serialized=JSON.stringify(submitted);
  for(const forbidden of [secret,source,'resp_fixture_governance_mcp','original_key','candidates'])assert.equal(serialized.includes(forbidden),false,`Do not expose ${forbidden}.`);
  assert.equal(Object.hasOwn(progress,'documents'),false);

  const polled=await callLvrTool(owner,name,{jobId});
  assert.equal(providerCalls.length,2,'One subsequent call only polls the persisted response.');
  assert.equal(providerCalls[1].responseId,'resp_fixture_governance_mcp');
  assert.equal((polled.structuredContent as {processing:{providerStatus:string}}).processing.providerStatus,'in_progress');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM governance_jobs').get()?.n,1);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM governance_publications').get()?.n,0);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM governance_documents').get()?.n,1);

  // A completed draft is summarized; invoking continuation cannot publish or restart it.
  sqlite.prepare("UPDATE governance_jobs SET status='ready',stage='ready_for_review',next_chunk=chunk_count,pending_response=NULL,compilation=? WHERE id=?")
    .run(JSON.stringify({publishable:true,rules:[{id:'fixture-rule',text:'PRIVATE_FULL_DRAFT_RULE',sources:[]}],blockers:[],warnings:[{message:'PRIVATE_WARNING_TEXT'}]}),jobId);
  const completed=await callLvrTool(owner,name,{jobId});
  const done=completed.structuredContent as {processing:{canAdvance:boolean};draftSummary:{ruleCount:number;blockerCount:number;warningCount:number;canPublish:boolean}};
  assert.equal(done.processing.canAdvance,false);
  assert.equal(done.draftSummary.ruleCount,1);
  assert.equal(done.draftSummary.blockerCount,0);
  assert.equal(done.draftSummary.warningCount,1);
  assert.equal(done.draftSummary.canPublish,true);
  assert.equal(JSON.stringify(completed).includes('PRIVATE_FULL_DRAFT_RULE'),false);
  assert.equal(JSON.stringify(completed).includes('PRIVATE_WARNING_TEXT'),false);
  assert.equal(providerCalls.length,2);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM governance_jobs').get()?.n,1);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM governance_publications').get()?.n,0);
});

test('an invitation requires the designated verified email and explicit consent', async () => {
  const a = await agent('agent-a'), invite = await invitation(a, 'buyer');
  await assert.rejects(() => executeAction(user('other'), 'accept_invitation', { token: invite.token, consent: true }), code('recipient_mismatch'));
  await assert.rejects(() => executeAction(user('buyer'), 'accept_invitation', { token: invite.token }), code('consent_required'));
  const accepted = await executeAction(user('buyer'), 'accept_invitation', { token: invite.token, consent: true }) as {accepted:boolean};
  assert.equal(accepted.accepted, true);
  assert.equal(sqlite.prepare('SELECT agent_id FROM relationships WHERE client_id=?').get('buyer')?.agent_id, a.userId);
});

test('bound agents can invite across account emails and membership is rechecked at acceptance', async () => {
  const a = await agent('agent-a');
  sqlite.prepare('UPDATE members SET email=? WHERE member_id=?').run('registered-agent@example.com', 'm-agent-a');
  const member = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a')!;
  // Fixture represents a completed registered-contact OTP binding, with no provider send.
  sqlite.prepare('INSERT INTO member_bindings (owner_id,member_id,member_revision,verified_at) VALUES (?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET member_revision=excluded.member_revision,verified_at=excluded.verified_at')
    .run(a.userId, 'm-agent-a', memberRevision(member), new Date().toISOString());
  const invite = await invitation(a, 'buyer');
  const inspected = await executeAction(user('buyer'), 'inspect_invitation', { token: invite.token }) as {invitation:{memberId:string}};
  assert.equal(inspected.invitation.memberId, 'm-agent-a');
  assert.equal((await executeAction(user('buyer'), 'accept_invitation', { token: invite.token, consent: true }) as {accepted:boolean}).accepted, true);

  const second = await invitation(a, 'another-buyer');
  const db = runtime.DB as {batch:(statements:Prepared[])=>Promise<unknown>};
  const originalBatch = db.batch;
  db.batch = async statements => {
    // Simulate registry revocation after the initial read, just before the atomic grant.
    sqlite.prepare('UPDATE members SET active=0 WHERE member_id=?').run('m-agent-a');
    return originalBatch(statements);
  };
  try {
    await assert.rejects(() => executeAction(user('another-buyer'), 'accept_invitation', { token: second.token, consent: true }), code('invitation_unavailable'));
  } finally { db.batch = originalBatch; }
  assert.equal(sqlite.prepare('SELECT * FROM relationships WHERE client_id=?').get('another-buyer'), undefined);
  // Even a now-matching account email must not bypass an existing stale binding.
  sqlite.prepare('UPDATE members SET active=1,email=? WHERE member_id=?').run(a.email, 'm-agent-a');
  await assert.rejects(() => executeAction(user('another-buyer'), 'inspect_invitation', { token: second.token }), code('agent_not_active'));
});

test('concurrent invitations cannot silently replace a client’s accepted agent', async () => {
  const a = await agent('agent-a'), b = await agent('agent-b');
  const [first, second] = await Promise.all([invitation(a, 'buyer'), invitation(b, 'buyer')]);
  const result = await Promise.allSettled([
    executeAction(user('buyer'), 'accept_invitation', { token: first.token, consent: true }),
    executeAction(user('buyer'), 'accept_invitation', { token: second.token, consent: true }),
  ]);
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM relationships WHERE client_id=?').get('buyer')?.n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM invitations WHERE status='accepted'").get()?.n, 1);
});

test('a suspended member’s invitation cannot be accepted and another agent cannot revoke it', async () => {
  const a = await agent('agent-a'), b = await agent('agent-b');
  const invite = await invitation(a, 'buyer');
  await assert.rejects(() => executeAction(b, 'revoke_invitation', { id: invite.id }), code('invitation_not_found'));
  sqlite.prepare('UPDATE members SET active=0 WHERE member_id=?').run('m-agent-a');
  await assert.rejects(() => executeAction(user('buyer'), 'accept_invitation', { token: invite.token, consent: true }), code('agent_not_active'));
});

test('duplicate invitation sends make at most one provider request and expose no secrets', async () => {
  const a = await agent('agent-a'), invite = await invitation(a, 'buyer');
  const original = globalThis.fetch; let calls = 0;
  globalThis.fetch = async (input) => {
    calls++; assert.equal(String(input), 'https://api.sendgrid.com/v3/mail/send');
    return new Response(null, { status: 202, headers: { 'X-Message-Id': 'submitted-receipt' } });
  };
  try {
    await Promise.allSettled([
      executeAction(a, 'send_invitation', { id: invite.id, confirmed: true }),
      executeAction(a, 'send_invitation', { id: invite.id, confirmed: true }),
    ]);
    assert.equal(calls, 1);
    assert.equal(sqlite.prepare('SELECT status FROM invitations WHERE id=?').get(invite.id)?.status, 'submitted');
    const again = await executeAction(a, 'send_invitation', { id: invite.id, confirmed: true }) as {providerId:string};
    assert.equal(again.providerId, 'submitted-receipt'); assert.equal(calls, 1);
    assert.ok(!JSON.stringify(await workspace(a)).includes('test-only-key'));
  } finally { globalThis.fetch = original; }
});

test('an accepted email without a receipt remains uncertain and is never sent again automatically', async () => {
  const a = await agent('agent-a'), invite = await invitation(a, 'buyer');
  const original = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(null, { status: 202 }); };
  try {
    await assert.rejects(() => executeAction(a, 'send_invitation', { id: invite.id, confirmed: true }), code('EMAIL_NOT_CONFIRMED'));
    assert.equal(sqlite.prepare('SELECT status FROM invitations WHERE id=?').get(invite.id)?.status, 'submission_unknown');
    const retry = await executeAction(a, 'send_invitation', { id: invite.id, confirmed: true }) as {status:string;submitted:boolean};
    assert.equal(retry.status, 'submission_unknown');
    assert.equal(retry.submitted, false);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

test('MCP cannot save credentials through a chat tool argument', async () => {
  const a = await agent('agent-a');
  await assert.rejects(() => executeAction(a, 'save_integration', { kind: 'trestle', clientId: 'client', secret: 'secret', enabled: true }, 'mcp'), code('secure_settings_required'));
});

test('only the trusted administrator can save delivery credentials through the secure UI', async () => {
  const a = await agent('agent-a'), b = await agent('broker-a');
  sqlite.prepare('UPDATE members SET role=? WHERE member_id=?').run('broker', 'm-broker-a');
  const invite = await invitation(a, 'buyer');
  await executeAction(user('buyer'), 'accept_invitation', { token: invite.token, consent: true });
  const settings = { sendgridApiKey: 'test-only-sendgrid-key', from: 'sender@example.com' };
  for (const account of [a, b, user('buyer'), user('stranger')]) {
    await assert.rejects(() => executeAction(account, 'save_delivery_settings', settings, 'ui'), code('forbidden'));
  }
  await assert.rejects(() => executeAction(owner, 'save_delivery_settings', settings, 'mcp'), code('secure_settings_required'));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM integrations WHERE kind='delivery'").get()?.n, 0);
});

test('saved SendGrid and Twilio credentials stay encrypted and blank saves preserve them', async () => {
  const original = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('Saving credentials must not send a message.'); };
  try {
    const settings = {
      accountSid: `AC${'a'.repeat(32)}`, authToken: 'test-only-twilio-secret', serviceSid: `VA${'b'.repeat(32)}`,
      sendgridApiKey: 'test-only-sendgrid-secret', from: 'sender@example.com',
    };
    const saved = await executeAction(owner, 'save_delivery_settings', settings, 'ui') as {saved:boolean;delivery:DeliveryConfigurationStatus};
    assert.equal(saved.saved, true);
    assert.deepEqual(saved.delivery.configured, { accountSid:true, authToken:true, serviceSid:true, messagingServiceSid:false, sendgridApiKey:true, from:true });
    const before = await deliverySettings();
    assert.equal(before.apiKey, settings.sendgridApiKey);
    assert.equal(before.authToken, settings.authToken);
    const cipher = String(sqlite.prepare("SELECT secret_cipher FROM integrations WHERE owner_id='association' AND kind='delivery'").get()?.secret_cipher);
    assert.ok(cipher.startsWith('v1.'));
    for (const secret of [settings.sendgridApiKey, settings.authToken]) {
      assert.ok(!cipher.includes(secret));
      assert.ok(!JSON.stringify(await workspace(owner)).includes(secret));
    }
    await executeAction(owner, 'save_delivery_settings', { sendgridApiKey: '', authToken: '', from: '' }, 'ui');
    assert.deepEqual(await deliverySettings(), before);
    assert.deepEqual((await workspace(owner)).services, { phoneVerification: true, emailDelivery: true, vault: true });
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test('delivery credentials can be saved one field at a time with safe progress after every save', async () => {
  delete runtime.SENDGRID_API_KEY;
  delete runtime.LVR_EMAIL_FROM;
  const configured = { accountSid:false, authToken:false, serviceSid:false, messagingServiceSid:false, sendgridApiKey:false, from:false };
  const settings = {
    accountSid: `AC${'a'.repeat(32)}`, authToken: 'test-only-twilio-secret', serviceSid: `VA${'b'.repeat(32)}`,
    messagingServiceSid: `MG${'c'.repeat(32)}`, sendgridApiKey: 'test-only-sendgrid-secret', from: 'sender@example.com',
  };
  const initial = await workspace(owner);
  assert.deepEqual(initial.delivery?.configured, configured);
  assert.equal(initial.delivery?.updatedAt, null);
  for (const [field, value] of Object.entries(settings)) {
    const saved = await executeAction(owner, 'save_delivery_settings', { [field]:value }, 'ui') as {saved:boolean;delivery:DeliveryConfigurationStatus};
    configured[field as DeliveryField] = true;
    assert.equal(saved.saved, true);
    assert.deepEqual(saved.delivery.configured, configured);
    assert.ok(saved.delivery.updatedAt);
    assert.equal(saved.delivery.phoneVerification, configured.accountSid && configured.authToken && configured.serviceSid);
    assert.equal(saved.delivery.emailDelivery, configured.sendgridApiKey && configured.from);
    assert.equal(saved.delivery.smsInvitations, configured.accountSid && configured.authToken && configured.messagingServiceSid);
    const reopened = await workspace(owner);
    assert.deepEqual(reopened.delivery, saved.delivery, 'Reopening the page must retain the saved field status.');
    for (const secret of Object.values(settings)) {
      assert.ok(!JSON.stringify(saved).includes(secret), 'Save responses must contain status only.');
      assert.ok(!JSON.stringify(reopened).includes(secret), 'Workspace responses must not reveal delivery credentials.');
    }
  }
  assert.deepEqual(await deliverySettings(), {
    accountSid:settings.accountSid,authToken:settings.authToken,serviceSid:settings.serviceSid,messagingServiceSid:settings.messagingServiceSid,
    apiKey:settings.sendgridApiKey,from:settings.from,
  });
  assert.equal((await workspace(user('stranger'))).delivery, null, 'Only the administrator receives field-level setup status.');
});

test('concurrent delivery field saves merge without discarding another saved field', async () => {
  delete runtime.SENDGRID_API_KEY;
  delete runtime.LVR_EMAIL_FROM;
  // Seed the owner so this concurrency test isolates the delivery row's updates.
  await workspace(owner);
  const accountSid = `AC${'c'.repeat(32)}`;
  const authToken = 'test-only-concurrent-twilio-secret';
  const serviceSid = `VA${'d'.repeat(32)}`;
  await Promise.all([
    executeAction(owner, 'save_delivery_settings', { accountSid }, 'ui'),
    executeAction(owner, 'save_delivery_settings', { authToken }, 'ui'),
    executeAction(owner, 'save_delivery_settings', { serviceSid }, 'ui'),
  ]);
  const before = await deliverySettings();
  assert.equal(before.accountSid, accountSid);
  assert.equal(before.authToken, authToken);
  assert.equal(before.serviceSid, serviceSid);
  await Promise.all([
    executeAction(owner, 'save_delivery_settings', { sendgridApiKey:'test-only-concurrent-sendgrid-key' }, 'ui'),
    executeAction(owner, 'save_delivery_settings', { from:'sender@example.com' }, 'ui'),
  ]);
  const after = await deliverySettings();
  assert.equal(after.accountSid, accountSid);
  assert.equal(after.authToken, authToken);
  assert.equal(after.serviceSid, serviceSid);
  assert.equal(after.apiKey, 'test-only-concurrent-sendgrid-key');
  assert.equal(after.from, 'sender@example.com');
  assert.deepEqual((await workspace(owner)).delivery?.configured, { accountSid:true,authToken:true,serviceSid:true,messagingServiceSid:false,sendgridApiKey:true,from:true });
});

test('legacy email credentials cannot be sent to the new SendGrid provider', async () => {
  delete runtime.SENDGRID_API_KEY;
  runtime.RESEND_API_KEY = 'legacy-env-resend-secret';
  const legacy = { apiKey: 'legacy-saved-resend-secret', from: 'sender@example.com' };
  const cipher = await sealSecret(JSON.stringify(legacy), String(runtime.LVR_VAULT_KEY));
  sqlite.prepare('INSERT INTO integrations (id,owner_id,kind,secret_cipher,config,updated_at) VALUES (?,?,?,?,?,?)')
    .run('legacy-delivery', 'association', 'delivery', cipher, '{}', new Date().toISOString());
  assert.equal((await deliverySettings()).apiKey, '');
  assert.equal((await workspace(owner)).services.emailDelivery, false);
  await executeAction(owner, 'save_delivery_settings', { from: 'replacement@example.com' }, 'ui');
  assert.equal((await deliverySettings()).apiKey, '');
  assert.equal((await workspace(owner)).services.emailDelivery, false);
  await executeAction(owner, 'save_delivery_settings', { sendgridApiKey: 'new-sendgrid-secret' }, 'ui');
  assert.equal((await deliverySettings()).apiKey, 'new-sendgrid-secret');
});

test('revoking invitation permission blocks acceptance while preserving owner revocation', async () => {
  const a = await agent('agent-a'), invite = await invitation(a, 'buyer');
  const policy = (await workspace(owner)).associationPolicy;
  await executeAction(owner, 'save_policy', { scope: 'association', policy: { ...policy, allowClientInvites: false } });
  await assert.rejects(() => executeAction(user('buyer'), 'accept_invitation', { token: invite.token, consent: true }), code('invites_disabled'));
  sqlite.prepare('UPDATE members SET active=0 WHERE member_id=?').run('m-agent-a');
  assert.deepEqual(await executeAction(a, 'revoke_invitation', { id: invite.id }), { revoked: true });
  assert.equal(sqlite.prepare('SELECT status FROM invitations WHERE id=?').get(invite.id)?.status, 'revoked');
});

test('changing a personal Trestle client requires its secret and cannot redirect an existing credential', async () => {
  const a=user('own-credential-member'),fixture=providerFixture();
  const input={kind:'trestle',endpoint:TRESTLE_API_URL,clientId:'fixture-personal-client',secret:'private-client-secret',enabled:true};
  try{
    const result=await executeAction(a,'save_integration',input) as {accountActive:boolean};
    assert.equal(result.accountActive,true);assert.equal(fixture.requests.length,1);
    await assert.rejects(()=>executeAction(a,'save_integration',{...input,clientId:'different-client',secret:''}),code('secret_required'));
    await assert.rejects(()=>executeAction(a,'save_integration',{...input,endpoint:'https://unapproved.example.com/odata',secret:''}),code('TRESTLE_ENDPOINT_NOT_ALLOWED'));
    assert.equal(fixture.requests.length,1,'Rejected identity or endpoint changes must not forward the saved credential.');
    const row=sqlite.prepare("SELECT endpoint,client_id,secret_cipher FROM integrations WHERE owner_id=? AND kind='trestle'").get(a.userId);
    assert.equal(row?.endpoint,TRESTLE_API_URL);assert.equal(row?.client_id,input.clientId);
    assert.ok(!String(row?.secret_cipher).includes(input.secret));
    assert.ok(!JSON.stringify(await workspace(a)).includes(input.secret));
  }finally{fixture.restore();}
});

test('legacy provider connections cannot bypass marketplace approval or payment and retain stored credentials', async () => {
  const a = await agent('agent-a');
  const cipher = await sealSecret('legacy-private-key', String(runtime.LVR_VAULT_KEY));
  sqlite.prepare('INSERT INTO integrations (id,owner_id,kind,endpoint,secret_cipher,enabled,status,config,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('legacy-crm',a.userId,'highlevel','https://crm.example.com/mcp',cipher,1,'connected',JSON.stringify({allowWrites:true,writeTool:'create_contact'}),new Date().toISOString());
  await assert.rejects(() => executeAction(a, 'save_integration', { kind:'highlevel',endpoint:'https://crm.example.com/mcp',enabled:true,allowWrites:true,writeTool:'create_contact' }), code('use_vendor_marketplace'));
  await assert.rejects(() => executeAction(a, 'test_integration', { kind:'highlevel' }), code('use_vendor_marketplace'));
  await assert.rejects(() => executeAction(a, 'sync_client', {kind:'highlevel',clientId:'buyer',confirmed:true,idempotencyKey:crypto.randomUUID()}), code('use_vendor_marketplace'));
  assert.equal(sqlite.prepare('SELECT secret_cipher FROM integrations WHERE id=?').get('legacy-crm')?.secret_cipher,cipher);
});

test('an active verified source identity can read its explicitly selected approved vendor with current member checks', async () => {
  const a = await agent('agent-a');
  const fixture=providerFixture();
  try {
    await publishFeedPolicy();await configureListingVendor(a);
    runtime.sourceReads=0;fixture.requests.length=0;
    const before = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a');
    const result = await executeAction(a, 'search_listings', {}) as { listings: unknown[] };
    assert.deepEqual(result.listings, []);assert.ok(Number(runtime.sourceReads)>0);
    assert.equal(fixture.requests.filter(request=>JSON.parse(request.body).method==='tools/call').length,1);
    assert.ok(fixture.requests.every(request=>request.url==='https://feed.example.com/mcp'));
    assert.deepEqual(sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a'), before);
  } finally { fixture.restore(); }
});

test('working personal credentials activate an agent, while listings require an explicit approved vendor and live credentials',async()=>{
  const a=user('credential-only-agent'),fixture=providerFixture();
  try{
    const initial=await workspace(a);assert.equal(initial.profile.role,'pending');
    await executeAction(a,'save_integration',{kind:'trestle',endpoint:TRESTLE_API_URL,clientId:'fixture-own-client',secret:'fixture-own-secret',enabled:true});
    const active=(await workspace(a)).profile;
    assert.equal(active.role,'agent');assert.equal(active.membershipStatus,'active');assert.equal(active.memberId,'');assert.equal(active.brokerageId,'');
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM members').get()?.n,0);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM member_bindings').get()?.n,0);
    await publishFeedPolicy();
    sqlite.prepare('INSERT INTO integrations (id,owner_id,kind,endpoint,enabled,config,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run('obsolete-direct-feed',a.userId,'mls','https://legacy.example.com/mcp',1,JSON.stringify({searchTool:'listings'}),new Date().toISOString());
    await assert.rejects(()=>executeAction(a,'search_listings',{}),code('listing_vendor_required'));
    const vendor=await configureListingVendor(a,false);
    await assert.rejects(()=>executeAction(a,'search_listings',{}),code('listing_vendor_required'));
    await executeAction(a,'set_listing_provider',{vendorId:vendor.id});
    const result=await executeAction(a,'search_listings',{}) as {listings:unknown[]};
    assert.deepEqual(result.listings,[]);assert.equal(runtime.sourceReads,0);
    assert.ok(fixture.requests.every(request=>[TRESTLE_TOKEN_URL,'https://feed.example.com/mcp'].includes(request.url)));
    const listingCalls=fixture.requests.filter(request=>request.url==='https://feed.example.com/mcp'&&JSON.parse(request.body).method==='tools/call').length;
    assert.equal(listingCalls,1);fixture.revokeToken();
    await assert.rejects(()=>executeAction(a,'search_listings',{}),code('membership_not_active'));
    assert.notEqual((await workspace(a)).profile.membershipStatus,'active');
    assert.equal(fixture.requests.filter(request=>request.url==='https://feed.example.com/mcp'&&JSON.parse(request.body).method==='tools/call').length,listingCalls);
  }finally{fixture.restore();}
});

test('source suspension blocks both agent and accepted-client feed access despite a valid saved binding', async () => {
  const a = await agent('agent-a'), invite = await invitation(a, 'buyer');
  await executeAction(user('buyer'), 'accept_invitation', { token: invite.token, consent: true });
  const before = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a');
  (runtime.sourceOverrides as Map<string, Partial<DirectoryMember>>).set('m-agent-a', { status: 'Inactive' });
  runtime.sourceReads = 0;
  await assert.rejects(() => executeAction(a, 'search_listings', {}), code('membership_not_active'));
  await assert.rejects(() => executeAction(user('buyer'), 'search_listings', {}), code('membership_not_active'));
  await assert.rejects(() => executeAction(a, 'prepare_invitation', { email: 'another@example.com', clientName: 'Another Buyer' }), code('membership_not_active'));
  assert.equal(runtime.sourceReads, 3);
  assert.deepEqual(sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a'), before);
});

test('changed source identity or absent status prevents protected use without granting replacement authority', async () => {
  const a = await agent('agent-a');
  const before = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a');
  const source = runtime.sourceOverrides as Map<string, Partial<DirectoryMember>>;
  source.set('m-agent-a', { officeId: 'another-office' });
  await assert.rejects(() => executeAction(a, 'verify_member', {}), code('membership_changed'));
  source.set('m-agent-a', { absentFromFeedAt: '2026-01-02T00:00:00Z' });
  await assert.rejects(() => executeAction(a, 'search_listings', {}), code('membership_not_active'));
  assert.deepEqual(sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a'), before);
});

test('source outages fail protected use closed while owner settings remain available and grants are unchanged', async () => {
  const a = await agent('agent-a');
  const before = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a');
  runtime.sourceUnavailable = true;
  await assert.rejects(() => executeAction(a, 'search_listings', {}), code('membership_source_unavailable'));
  assert.deepEqual(sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a'), before);
  const policy = (await workspace(owner)).associationPolicy;
  await executeAction(owner, 'save_policy', { scope: 'association', policy: { ...policy, allowClientInvites: false } });
  assert.equal((await workspace(owner)).associationPolicy.allowClientInvites, false);
  assert.equal(runtime.sourceReads, 1);
});

test('a locally matched profile without its completed OTP binding cannot gain protected source access', async () => {
  const a = await agent('agent-a');
  sqlite.prepare('DELETE FROM member_bindings WHERE owner_id=?').run(a.userId);
  await assert.rejects(() => executeAction(a, 'verify_member', {}), code('membership_required'));
  assert.equal(runtime.sourceReads, 0);
});

test('a valid email-only binding accepts a source phone that is suppressed for a known shared contact', async () => {
  const a = await agent('agent-a');
  sqlite.prepare('INSERT INTO members (member_id,license_number,email,phone,display_name,brokerage_id,role,active,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('other-member', 'other-license', 'other@example.com', '+17025550123', 'Other Member', 'other-office', 'agent', 1, new Date().toISOString());
  (runtime.sourceOverrides as Map<string, Partial<DirectoryMember>>).set('m-agent-a', { phone: '+17025550123' });
  const before = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a');
  const result = await executeAction(a, 'verify_member', {}) as { verified: boolean };
  assert.equal(result.verified, true); assert.equal(runtime.sourceReads, 1);
  assert.deepEqual(sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('m-agent-a'), before);
});

test('both administrators and members configure listing connections through the approved vendor marketplace',async()=>{
  const a=await agent('agent-a');
  const input={kind:'mls',endpoint:'https://new-provider.example.com/mcp',secret:'fixture-provider-token',enabled:true,searchTool:'search_listings'};
  for(const current of [a,owner])await assert.rejects(executeAction(current,'save_integration',input),code('use_vendor_marketplace'));
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM integrations WHERE kind='mls'").get()?.n,0);
  const fixture=providerFixture();
  try{
    const vendor=await configureListingVendor(a);
    assert.equal(sqlite.prepare('SELECT vendor_id FROM vendor_listing_selections WHERE owner_id=?').get(a.userId)?.vendor_id,vendor.id);
    assert.equal(sqlite.prepare('SELECT status FROM vendor_connections WHERE owner_id=? AND vendor_id=?').get(a.userId,vendor.id)?.status,'active');
  }finally{fixture.restore();}
  assert.equal((await workspace(owner)).associationPolicy.approvedHosts.includes('new-provider.example.com'),false);
});

test('staged first-launch settings cannot enable listing access before publication',async()=>{
  const a=await agent('agent-a'),policy=(await workspace(owner)).associationPolicy;
  await executeAction(owner,'save_policy',{scope:'association',policy:{...policy,approved:true,sourceAgreement:'Fixture agreement',ruleVersion:'candidate-1',idxDisclosure:'Fixture disclosure',idxIconUrl:'https://feed.example.com/idx.png',copyright:'Fixture MLS',approvedHosts:['feed.example.com']}});
  const stored=sqlite.prepare('SELECT data FROM policies WHERE id=?').get('association')!;
  assert.equal(JSON.parse(String(stored.data)).approved,true);
  const state=await workspace(a);assert.equal(state.associationPolicy.approved,false);assert.equal(state.policy.approved,false);assert.equal(state.permissions.search,false);assert.equal(state.governance,null);
  await assert.rejects(executeAction(a,'search_listings',{}),code('feed_not_enabled'));
});
