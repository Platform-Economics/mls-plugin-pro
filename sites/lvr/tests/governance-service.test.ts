import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { after, afterEach, beforeEach, test } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../db/schema';
import type { FeedPolicy, Profile } from '../lib/lvr/types';
import { memberRevision } from '../lib/lvr/member-record';
import { openSecret, randomToken } from '../lib/lvr/security';
import { GOVERNANCE_LIMITS, GovernanceError, generatedChunkSchema, governanceSha256, type ExtractedDocument, type GovernanceChunk, type GovernanceCandidate, type GovernanceCoverage } from '../lib/lvr/governance-types';

type Runtime = {
  env: Record<string, unknown>; headers: Headers;
  memberSourceStatus: 'Active' | 'Inactive';
  modelCalls: Array<{ stage: string; model: string }>;
  failModel: boolean; badQuote: boolean; blockAudit: boolean;
  repeatEvidence: boolean; generatedRules: GovernanceCandidate[];
  modelWait?: () => Promise<void>;
  beforeSourceRead?: () => Promise<void>;
  advanceModel?: (stage: 'generate' | 'audit', input: { apiKey: string; model: string; responseId?: string; chunk?: GovernanceChunk; candidates?: GovernanceCandidate[] }) => Promise<unknown>;
  generate: (input: { apiKey: string; model: string; chunk: GovernanceChunk }) => Promise<unknown>;
  audit: (input: { model: string; candidates: GovernanceCandidate[] }) => Promise<unknown>;
  beforeBatch?: (statements: Prepared[]) => void;
};
const apiKey = 'fixture-private-model-key-123456789';
const runtime: Runtime = {
  env: {}, headers: new Headers(), memberSourceStatus: 'Active', modelCalls: [], failModel: false, badQuote: false, blockAudit: false, repeatEvidence: false, generatedRules: [],
  async generate(input) {
    assert.equal(input.apiKey, apiKey, 'Only the decrypted model credential reaches the provider adapter.');
    runtime.modelCalls.push({ stage: 'generate', model: input.model });
    await runtime.modelWait?.();
    if (runtime.failModel) throw new GovernanceError('fixture_model_failed', 'The model could not complete this fixture request.', 502);
    if (runtime.repeatEvidence) {
      const rules: GovernanceCandidate[] = Array.from({ length: 4 }, (_, index) => ({
        id: `${input.chunk.documentId}-bundle-${input.chunk.firstLine}-${index}`,
        text: 'Apply the approved assistant guidance from this source span.',
        category: 'assistant_behavior', modality: 'required', conditions: [], exceptions: [], ambiguities: [],
        sources: Array.from({ length: 8 }, () => ({
          documentId: input.chunk.documentId, documentHash: input.chunk.documentHash,
          firstLine: input.chunk.firstLine, lastLine: input.chunk.lastLine, quote: input.chunk.text,
        })),
        mapping: { kind: 'instruction' },
      }));
      const coverage: GovernanceCoverage[] = [{
        documentId: input.chunk.documentId, documentHash: input.chunk.documentHash,
        firstLine: input.chunk.firstLine, lastLine: input.chunk.lastLine,
        classification: 'requirement', ruleIds: rules.map(rule => rule.id), reason: 'The source span contains operational requirements.',
      }];
      const generated = generatedChunkSchema.parse({ rules, coverage });
      assert.ok(new TextEncoder().encode(JSON.stringify(generated)).byteLength < GOVERNANCE_LIMITS.modelResponseBytes, 'Each response independently satisfies the model size bound.');
      runtime.generatedRules.push(...rules);
      return { ...generated, chunkId: input.chunk.id, model: input.model, responseId: `fixture-generation-${runtime.modelCalls.length}` };
    }
    const rules: GovernanceCandidate[] = input.chunk.lines.map(line => ({
      id: `${input.chunk.documentId}-rule-${line.number}`,
      text: line.text,
      category: line.text.includes('no more than 5') ? 'data_access' : 'assistant_behavior',
      modality: 'required', conditions: [], exceptions: [], ambiguities: [],
      sources: [{ documentId: input.chunk.documentId, documentHash: input.chunk.documentHash, firstLine: line.number, lastLine: line.number, quote: runtime.badQuote ? 'An invented source quote.' : line.text }],
      mapping: line.text.includes('no more than 5') ? { kind: 'limit', target: 'maxResults', value: 5 } : { kind: 'instruction' },
    }));
    const coverage: GovernanceCoverage[] = input.chunk.lines.map((line, index) => ({
      documentId: input.chunk.documentId, documentHash: input.chunk.documentHash, firstLine: line.number, lastLine: line.number,
      classification: 'requirement', ruleIds: [rules[index].id], reason: 'The source line contains an operational requirement.',
    }));
    return { chunkId: input.chunk.id, model: input.model, responseId: `fixture-generation-${runtime.modelCalls.length}`, rules, coverage };
  },
  async audit(input) {
    runtime.modelCalls.push({ stage: 'audit', model: input.model });
    return { coverageComplete: !runtime.blockAudit, findings: [], model: input.model, responseId: `fixture-audit-${runtime.modelCalls.length}` };
  },
};
const globals = globalThis as unknown as { __LVR_GOVERNANCE_SERVICE_TEST?: Runtime };
globals.__LVR_GOVERNANCE_SERVICE_TEST = runtime;
const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: moduleUrl('export const env = globalThis.__LVR_GOVERNANCE_SERVICE_TEST.env;'), shortCircuit: true };
  if (specifier === 'next/headers') return { url: moduleUrl('export async function headers() { return globalThis.__LVR_GOVERNANCE_SERVICE_TEST.headers; }'), shortCircuit: true };
  if (specifier === 'next/navigation') return { url: moduleUrl('export function redirect(url) { throw new Error(url); }'), shortCircuit: true };
  if (specifier === './association-connection' && /\/(?:member-authorization|member-source-access)\.ts$/.test(context.parentURL || '')) return { url: moduleUrl(`
    export async function assertCurrentMemberCredentialAuthority() {throw new Error('This fixture uses verified association member identities, not personal Trestle credentials.');}
    export async function readAssociationMemberForVerification(memberId) {
      if (memberId !== 'MLS-1') throw new Error('Unexpected fixture member ID');
      return {key:'source-MLS-1',memberId,displayName:'Fixture Agent',email:'agent@example.com',phone:'+17025550123',licenseNumber:'S.1',officeId:'OFFICE-1',status:globalThis.__LVR_GOVERNANCE_SERVICE_TEST.memberSourceStatus};
    }
  `), shortCircuit: true };
  if (specifier === './governance-model') return { url: moduleUrl(`
    export async function generateGovernanceChunk(input){return globalThis.__LVR_GOVERNANCE_SERVICE_TEST.generate(input)}
    export async function auditGovernanceBundle(input){return globalThis.__LVR_GOVERNANCE_SERVICE_TEST.audit(input)}
    export async function advanceGovernanceChunk(input){const runtime=globalThis.__LVR_GOVERNANCE_SERVICE_TEST;return runtime.advanceModel?runtime.advanceModel('generate',input):{state:'completed',value:await runtime.generate(input)}}
    export async function advanceGovernanceAudit(input){const runtime=globalThis.__LVR_GOVERNANCE_SERVICE_TEST;return runtime.advanceModel?runtime.advanceModel('audit',input):{state:'completed',value:await runtime.audit(input)}}
  `), shortCircuit: true };
  if (specifier === 'unpdf') return { url: moduleUrl(`export async function getDocumentProxy(){const error=new Error('Fixture password required');error.name='PasswordException';throw error}`), shortCircuit: true };
  return next(specifier, context);
} });

let sqlite: DatabaseSync;
class Prepared {
  private values: SQLInputValue[] = [];
  constructor(readonly sql: string) {}
  bind(...args: unknown[]) { this.values = args as SQLInputValue[]; return this; }
  async first<T>(column?: string): Promise<T | null> { const row = sqlite.prepare(this.sql).get(...this.values); return row ? (column ? row[column] : { ...row }) as T : null; }
  async all<T>() { return { results: sqlite.prepare(this.sql).all(...this.values).map(row => ({ ...row })) as T[] }; }
  runSync() { const result = sqlite.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } }; }
  async run() { return this.runSync(); }
}
class MemoryBucket {
  readonly objects = new Map<string, Uint8Array>();
  async put(key: string, value: Uint8Array | string) {
    this.objects.set(key, typeof value === 'string' ? new TextEncoder().encode(value) : Uint8Array.from(value));
    return { key };
  }
  async get(key: string) {
    await runtime.beforeSourceRead?.();
    const bytes = this.objects.get(key);
    if (!bytes) return null;
    return {
      size: bytes.length,
      text: async () => new TextDecoder().decode(bytes),
      body: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(Uint8Array.from(bytes)); controller.close(); } }),
    };
  }
}
let bucket: MemoryBucket;
let originalFetch: typeof fetch;
const service = await import('../lib/lvr/governance-service');
const route = await import('../app/api/lvr/association/governance/route');
const documentsRoute = await import('../app/api/lvr/association/governance/documents/route');
const termsRoute = await import('../app/api/lvr/governance/terms/route');
const { policiesFor, workspace } = await import('../lib/lvr/store');
const { executeAction } = await import('../lib/lvr/actions');
const admin: Profile = { userId: 'governance-admin', email: 'owner@example.com', displayName: 'Fixture Admin', role: 'admin', memberId: '', licenseNumber: '', brokerageId: '', phone: '', phoneVerified: false, contactEmail: 'owner@example.com', contactEmailVerified: true, membershipStatus: 'pending', updatedAt: '2026-01-01T00:00:00Z' };
const origin = 'https://lvr.example.com';
const text = "Return no more than 5 listings per search.\nAlways identify the buyer's selected agent before making recommendations.";
const bytes = (value: string) => new TextEncoder().encode(value);
const code = (expected: string) => (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === expected;
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
beforeEach(() => {
  sqlite = new DatabaseSync(':memory:'); bucket = new MemoryBucket();
  for (const table of Object.values(schema)) {
    const config = getTableConfig(table);
    const columns = config.columns.map(column => {
      const value = column.default;
      const def = value === undefined ? '' : typeof value === 'string' ? ` DEFAULT '${value.replaceAll("'", "''")}'` : ` DEFAULT ${String(value)}`;
      return `${quote(column.name)} ${column.getSQLType()}${column.primary ? ' PRIMARY KEY' : ''}${column.notNull ? ' NOT NULL' : ''}${def}`;
    });
    sqlite.exec(`CREATE TABLE ${quote(config.name)} (${columns.join(',')})`);
    for (const index of config.indexes) {
      const i = index.config;
      sqlite.exec(`CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${quote(i.name)} ON ${quote(config.name)} (${i.columns.map(column => quote((column as { name: string }).name)).join(',')})`);
    }
  }
  for (const key of Object.keys(runtime.env)) delete runtime.env[key];
  Object.assign(runtime.env, {
    DB: { prepare: (sql: string) => new Prepared(sql), batch: async (statements: Prepared[]) => {
      runtime.beforeBatch?.(statements);
      sqlite.exec('BEGIN IMMEDIATE');
      try { const results = statements.map(statement => statement.runSync()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    } }, BUCKET: bucket, LVR_OWNER_EMAIL: admin.email, LVR_PUBLIC_URL: origin, LVR_VAULT_KEY: randomToken(32),
  });
  runtime.headers = new Headers(); runtime.memberSourceStatus = 'Active'; runtime.modelCalls = []; runtime.failModel = false; runtime.badQuote = false; runtime.blockAudit = false; runtime.repeatEvidence = false; runtime.generatedRules = []; runtime.modelWait = undefined; runtime.beforeSourceRead = undefined; runtime.advanceModel = undefined; runtime.beforeBatch = undefined;
  originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Integration fixtures must not make external network requests.'); };
});
afterEach(() => { globalThis.fetch = originalFetch; sqlite.close(); });
after(() => { hooks.deregister(); delete globals.__LVR_GOVERNANCE_SERVICE_TEST; });
function signedIn(email = admin.email, id = admin.userId) { runtime.headers.set('oai-authenticated-user-id', id); runtime.headers.set('oai-authenticated-user-email', email); }
function post(action: string, input?: unknown, requestOrigin = origin) {
  return new Request(`${origin}/api/lvr/association/governance`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: requestOrigin }, body: JSON.stringify({ action, ...(input !== undefined ? { input } : {}) }) });
}
function uploadRequest(filename = 'fixture-agreement.txt', content = text, requestOrigin = origin) {
  const form = new FormData(); form.append('file', new File([content], filename, { type: 'text/plain' })); form.append('title', 'Fixture agreement');
  return new Request(`${origin}/api/lvr/association/governance/documents`, { method: 'POST', headers: { Origin: requestOrigin }, body: form });
}
async function configure() { await service.saveGovernanceModel(admin, { apiKey, model: 'fixture-model' }); }
async function upload(id = 'fixture-agreement', content = text, active = true) {
  await service.storeGovernanceDocument(admin, { id, filename: `${id}.txt`, contentType: 'text/plain', bytes: bytes(content), active });
}
async function ready() {
  let state = await service.startGovernanceGeneration(admin);
  for (let step = 0; state.generation.canAdvance && step < 10; step++) state = await service.advanceGovernanceGeneration(admin, { jobId: state.generation.jobId });
  assert.equal(state.generation.status, 'ready', JSON.stringify(state.draftBundle?.blockers || state.generation));
  assert.equal(state.capabilities.canPublish, true);
  return state;
}
async function publish(state: Awaited<ReturnType<typeof service.governanceState>>) {
  assert.ok(state.draftBundle);
  return service.publishGovernance(admin, { bundleId: state.draftBundle.id, expectedActiveVersion: state.draftBundle.expectedActiveVersion, manifestHash: state.draftBundle.manifestHash });
}
async function firstPublication() { await configure(); await upload(); return publish(await ready()); }
function selection(id:string) {
  const document=sqlite.prepare('SELECT source_hash FROM governance_documents WHERE id=?').get(id)!;
  return {id,sha256:String(document.source_hash)};
}
async function failedUpload(id:string) {
  await service.storeGovernanceDocument(admin,{id,filename:`${id}.txt`,contentType:'text/plain',bytes:Uint8Array.of(0xff)});
}

test('deleting failed uploads preserves the only valid active source and an existing draft', async () => {
  await configure();await upload('repo-trestle-managers-v3');
  const stateBefore=await ready();
  const failed=['failed-a','failed-b','repo-glvar-data-2020','repo-lvr-dla-2026'];
  for(const id of failed)await failedUpload(id);
  const originals=new Map(bucket.objects);
  const selected=failed.map(selection);
  const state=await service.deleteGovernanceDocuments(admin,{documents:selected,confirmed:true});
  assert.deepEqual(state.documents.map(document=>document.id),['repo-trestle-managers-v3']);
  assert.equal(state.documents[0].active,true);
  assert.equal(state.deletedDocuments.length,4);
  assert.ok(state.deletedDocuments.every(document=>document.deletedAt&&document.deletedBy===admin.userId&&!document.active));
  assert.equal(state.generation.jobId,stateBefore.generation.jobId);
  assert.equal(state.generation.status,'ready','Inactive failed uploads do not invalidate a generation from a different active source.');
  assert.equal(state.capabilities.canPublish,true);
  assert.equal(state.generationReadiness.blockedDocumentCount,0);
  assert.deepEqual(bucket.objects,originals,'Private original objects are retained unchanged.');
  const again=await service.deleteGovernanceDocuments(admin,{documents:selected,confirmed:true});
  assert.deepEqual(again.deletedDocuments,state.deletedDocuments,'An exact repeated removal is idempotent.');
});

test('deleted source evidence and published terms survive removal; restore is inactive', async () => {
  const published=await firstPublication(),selected=selection('fixture-agreement');
  const termsBefore=await service.publishedGovernance(admin);
  const linesBefore=sqlite.prepare('SELECT COUNT(*) AS n FROM governance_lines').get()?.n;
  const removed=await service.deleteGovernanceDocuments(admin,{documents:[selected],confirmed:true});
  assert.equal(removed.documents.length,0);
  assert.equal(removed.publishedBundle?.id,published.publishedBundle?.id);
  assert.deepEqual(await service.publishedGovernance(admin),termsBefore);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_lines').get()?.n,linesBefore);
  assert.ok((await service.readGovernanceSource(admin,selected.id,'source')).body.toString().includes('Return no more than 5'));
  await assert.rejects(service.retryGovernanceDocument(admin,{id:selected.id}),code('document_deleted'));
  await assert.rejects(service.setGovernanceDocumentActive(admin,{id:selected.id,active:true}),code('document_deleted'));
  const restored=await service.restoreGovernanceDocument(admin,selected);
  assert.equal(restored.deletedDocuments.length,0);assert.equal(restored.documents.length,1);
  assert.equal(restored.documents[0].active,false);assert.equal(restored.documents[0].status,'indexed');
  assert.equal(restored.documents[0].deletedAt,null);
  assert.deepEqual(await service.publishedGovernance(admin),termsBefore);
});

test('bulk removal is hash-bound and atomic when a selected status changes before mutation', async () => {
  await failedUpload('first-failed');await failedUpload('second-failed');
  const selected=[selection('first-failed'),selection('second-failed')];
  await assert.rejects(service.deleteGovernanceDocuments(admin,{documents:[selected[0],{...selected[1],sha256:'f'.repeat(64)}],confirmed:true}),code('document_changed'));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_documents WHERE deleted_at IS NOT NULL').get()?.n,0);
  runtime.beforeBatch=statements=>{
    if(!statements.some(statement=>statement.sql.includes('WITH matches AS MATERIALIZED')))return;
    runtime.beforeBatch=undefined;
    sqlite.prepare("UPDATE governance_documents SET status='indexing' WHERE id='second-failed'").run();
  };
  await assert.rejects(service.deleteGovernanceDocuments(admin,{documents:selected,confirmed:true}),code('document_changed'));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_documents WHERE deleted_at IS NOT NULL').get()?.n,0,'Neither selection member is removed after a stale status.');
  await assert.rejects(service.deleteGovernanceDocuments(admin,{documents:[selection('second-failed')],confirmed:true}),code('document_indexing'));
});

test('removing an active source supersedes a generation and invalidates its late model lease', async () => {
  await configure();await upload();
  const state=await service.startGovernanceGeneration(admin);
  let entered!:()=>void,release!:()=>void;
  const called=new Promise<void>(resolve=>{entered=resolve;});
  const pending=new Promise<void>(resolve=>{release=resolve;});
  runtime.modelWait=async()=>{entered();await pending;};
  const advancing=service.advanceGovernanceGeneration(admin,{jobId:state.generation.jobId});
  await called;
  const removed=await service.deleteGovernanceDocuments(admin,{documents:[selection('fixture-agreement')],confirmed:true});
  assert.equal(removed.generation.status,'superseded');
  release();await advancing;
  const job=sqlite.prepare('SELECT status,next_chunk,lease_token FROM governance_jobs WHERE id=?').get(state.generation.jobId!)!;
  assert.equal(job.status,'superseded');assert.equal(job.next_chunk,0);assert.equal(job.lease_token,null);
});

test('a replacement retires the original only after indexing succeeds and keeps source selection', async () => {
  await configure();await upload('replace-original');await ready();
  const original=selection('replace-original'),prior=sqlite.prepare('SELECT * FROM governance_documents WHERE id=?').get(original.id)!;
  let sawFinalization=false;
  runtime.beforeBatch=statements=>{
    if(!statements.some(statement=>statement.sql.includes('UPDATE governance_documents SET extracted_key=')))return;
    runtime.beforeBatch=undefined;sawFinalization=true;
    const old=sqlite.prepare('SELECT deleted_at,active FROM governance_documents WHERE id=?').get(original.id)!;
    assert.equal(old.deleted_at,null);assert.equal(old.active,1,'The old source remains selected during replacement indexing.');
  };
  const result=await service.storeGovernanceDocument(admin,{id:'replacement',filename:'replacement.txt',contentType:'text/plain',bytes:bytes(text+'\nAlways retain the listing broker attribution.'),replacesId:original.id,expectedHash:original.sha256});
  assert.equal(sawFinalization,true);assert.equal(result.status,'indexed');assert.equal(result.active,true);
  const state=await service.governanceState(admin);
  assert.deepEqual(state.documents.map(document=>document.id),['replacement']);
  assert.equal(state.deletedDocuments[0].id,original.id);assert.equal(state.deletedDocuments[0].replacedById,'replacement');
  assert.equal(state.documents[0].replacesId,original.id);
  assert.equal(state.generation.status,'superseded');
  assert.equal(sqlite.prepare('SELECT original_key FROM governance_documents WHERE id=?').get(original.id)?.original_key,prior.original_key);
  assert.ok(bucket.objects.has(String(prior.original_key)));
});

test('failed and conflicting replacements leave the previous source intact', async () => {
  await upload('old-guide');const original=selection('old-guide');
  const failed=await service.storeGovernanceDocument(admin,{id:'broken-replacement',filename:'broken.txt',contentType:'text/plain',bytes:Uint8Array.of(0xff),replacesId:original.id,expectedHash:original.sha256});
  assert.equal(failed.status,'extraction_failed');assert.equal(failed.active,false);
  assert.equal(sqlite.prepare('SELECT deleted_at FROM governance_documents WHERE id=?').get(original.id)?.deleted_at,null);
  assert.equal(sqlite.prepare('SELECT active FROM governance_documents WHERE id=?').get(original.id)?.active,1);
  runtime.beforeBatch=statements=>{
    if(!statements.some(statement=>statement.sql.includes('UPDATE governance_documents SET extracted_key=')))return;
    runtime.beforeBatch=undefined;
    sqlite.prepare('UPDATE governance_documents SET active=0 WHERE id=?').run(original.id);
  };
  const conflict=await service.storeGovernanceDocument(admin,{id:'racing-replacement',filename:'new.txt',contentType:'text/plain',bytes:bytes(text),replacesId:original.id,expectedHash:original.sha256});
  assert.equal(conflict.status,'extraction_failed');assert.match(conflict.error!,/original document changed/);
  const old=sqlite.prepare('SELECT deleted_at,active,source_hash FROM governance_documents WHERE id=?').get(original.id)!;
  assert.equal(old.deleted_at,null);assert.equal(old.source_hash,original.sha256);assert.equal(old.active,0,'The concurrent selection change is preserved.');
});

test('repository re-import cannot resurrect removed documents or reset their tombstones', async () => {
  for(const id of ['repo-lvr-dla-2026','repo-glvar-data-2020'])await failedUpload(id);
  await upload('repo-trestle-managers-v3');
  const selected=[selection('repo-lvr-dla-2026'),selection('repo-glvar-data-2020')];
  const removed=await service.deleteGovernanceDocuments(admin,{documents:selected,confirmed:true});
  const before=new Map(bucket.objects);
  const {importRepositoryDocuments}=await import('../lib/lvr/governance-repository');
  const imported=await importRepositoryDocuments(admin);
  assert.deepEqual(imported.deletedDocuments,removed.deletedDocuments);
  assert.equal(imported.repositorySources.pending,false);
  assert.deepEqual(imported.documents.map(document=>document.id),['repo-trestle-managers-v3']);
  assert.deepEqual(bucket.objects,before);
  assert.equal(runtime.modelCalls.length,0);
});

test('delete, restore and replacement HTTP actions retain identity, origin, confirmation and stale-hash guards', async () => {
  await upload('route-source');const selected=selection('route-source');
  assert.equal((await route.POST(post('delete_documents',{documents:[selected],confirmed:true}))).status,401);
  signedIn('agent@example.com','ordinary-user');
  assert.equal((await route.POST(post('delete_documents',{documents:[selected],confirmed:true}))).status,403);
  signedIn();
  assert.equal((await route.POST(post('delete_documents',{documents:[selected],confirmed:true},'https://foreign.example.com'))).status,403);
  assert.equal((await route.POST(post('delete_documents',{documents:[selected],confirmed:false}))).status,400);
  const form=new FormData();form.append('file',new File([text],'replacement.txt',{type:'text/plain'}));form.append('replacesId',selected.id);form.append('expectedHash','f'.repeat(64));
  const replacement=await documentsRoute.POST(new Request(`${origin}/api/lvr/association/governance/documents`,{method:'POST',headers:{Origin:origin},body:form}));
  assert.equal(replacement.status,409);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_documents').get()?.n,1);
  assert.equal((await route.POST(post('delete_documents',{documents:[selected],confirmed:true}))).status,200);
  assert.equal((await route.POST(post('restore_document',selected,'https://foreign.example.com'))).status,403);
  assert.equal((await route.POST(post('restore_document',selected))).status,200);
  assert.equal(sqlite.prepare('SELECT active FROM governance_documents WHERE id=?').get(selected.id)?.active,0);
});

test('governance APIs require administrator identity and same-origin mutation requests', async () => {
  assert.equal((await route.GET()).status, 401);
  assert.equal((await route.POST(post('generate'))).status, 401);
  assert.equal((await documentsRoute.POST(uploadRequest())).status, 401);
  signedIn('visitor@example.com', 'visitor');
  assert.equal((await route.GET()).status, 403);
  assert.equal((await documentsRoute.POST(uploadRequest())).status, 403);
  signedIn();
  assert.equal((await route.POST(post('save_model_config', { apiKey, model: 'fixture-model' }, 'https://foreign.example.com'))).status, 403);
  assert.equal((await documentsRoute.POST(uploadRequest('fixture.txt', text, 'https://foreign.example.com'))).status, 403);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_documents').get()?.n, 0);
  assert.equal(bucket.objects.size, 0); assert.equal(runtime.modelCalls.length, 0);
});

test('a secure upload keeps the original and indexes canonical source lines with matching hashes', async () => {
  signedIn();
  const response = await documentsRoute.POST(uploadRequest());
  assert.equal(response.status, 200);
  const state = (await response.json() as { data: Awaited<ReturnType<typeof service.governanceState>> & { uploadResult: Awaited<ReturnType<typeof service.storeGovernanceDocument>> } }).data;
  assert.equal(state.documents.length, 1); assert.equal(state.documents[0].status, 'indexed'); assert.equal(state.documents[0].active, true);
  assert.deepEqual(state.uploadResult, { id: state.documents[0].id, status: 'indexed', active: true, error: null, deletedAt:null, replacesId:null, replacedById:null });
  const row = sqlite.prepare('SELECT * FROM governance_documents').get()!;
  assert.deepEqual(bucket.objects.get(String(row.original_key)), bytes(text));
  assert.equal(row.source_hash, await governanceSha256(bytes(text)));
  assert.equal(row.line_count, 2);
  const lines = sqlite.prepare('SELECT * FROM governance_lines ORDER BY line_number').all();
  assert.deepEqual(lines.map(line => line.content), text.split('\n'));
  assert.ok(lines.every(line => line.page_number === null));
  const extracted = JSON.parse(await (await bucket.get(String(row.extracted_key)))!.text()) as ExtractedDocument;
  assert.equal(extracted.textHash, await governanceSha256(extracted.text));
  assert.equal(runtime.modelCalls.length, 0, 'Uploading a source does not silently spend on model generation.');
});

test('complete Markdown multipart uploads accept OS MIME aliases and persist every indexed line', async () => {
  signedIn(); await configure();
  for(const [filename,type] of [['agreement.md','text/x-markdown'],['agreement.markdown','application/x-markdown']]) {
    // Each alias has distinct source bytes so this exercises MIME normalization,
    // rather than returning an already indexed duplicate before extraction.
    const source=Array.from({length:420},(_,index)=>index===0?`## ${filename}`:index%14===0?`## Source page ${index/14+1}`:`Term ${index}: Keep the listing broker and source attribution visible on every listing display.`).join('\n');
    const form=new FormData(); form.append('file',new File([source],filename,{type}));
    const response=await documentsRoute.POST(new Request(`${origin}/api/lvr/association/governance/documents`,{method:'POST',headers:{Origin:origin},body:form}));
    assert.equal(response.status,200);
    const {data}=await response.json() as {data:Awaited<ReturnType<typeof service.retryGovernanceDocument>>};
    assert.equal(data.uploadResult.status,'indexed'); assert.equal(data.uploadResult.active,true);
    const row=sqlite.prepare('SELECT * FROM governance_documents WHERE id=?').get(data.uploadResult.id)!;
    assert.equal(row.media_type,'text/markdown');
    assert.equal(JSON.parse(String(row.provenance)).declaredContentType,type);
    assert.equal(row.line_count,420);
    assert.deepEqual(sqlite.prepare('SELECT content FROM governance_lines WHERE document_id=? ORDER BY line_number').all(row.id).map(line=>line.content),source.split('\n'));
    assert.deepEqual(bucket.objects.get(String(row.original_key)),bytes(source));
    assert.equal(row.source_hash,await governanceSha256(bytes(source)));
    assert.equal(data.generation.status,'idle'); assert.equal(data.publishedBundle,null);
  }
  assert.equal(runtime.modelCalls.length,0,'An upload indexes documents without making a model request.');
});

test('uploading identical source bytes again reuses the indexed document and preserves original provenance', async () => {
  signedIn(); await configure();
  const initial=await documentsRoute.POST(uploadRequest('original-agreement.txt',text));
  const first=await initial.json() as {data:Awaited<ReturnType<typeof service.retryGovernanceDocument>>};
  assert.equal(initial.status,200);assert.equal(first.data.uploadResult.status,'indexed');
  const original=sqlite.prepare('SELECT * FROM governance_documents WHERE id=?').get(first.data.uploadResult.id)!;
  const objectCount=bucket.objects.size;
  const repeated=await documentsRoute.POST(uploadRequest('another-name.txt',text));
  const second=await repeated.json() as {data:Awaited<ReturnType<typeof service.retryGovernanceDocument>>};
  assert.equal(repeated.status,200);assert.equal(second.data.uploadResult.id,first.data.uploadResult.id);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_documents').get()!.n,1);
  assert.deepEqual(sqlite.prepare('SELECT * FROM governance_documents WHERE id=?').get(first.data.uploadResult.id),original);
  assert.equal(bucket.objects.size,objectCount);assert.equal(runtime.modelCalls.length,0);
});

test('retry indexes a retained legacy Markdown original once without duplicates or model generation', async () => {
  signedIn(); await configure();
  await service.storeGovernanceDocument(admin,{id:'retained-markdown',filename:'agreement.md',contentType:'text/html',bytes:bytes(text)});
  // Before MIME normalization existed, rejected aliases were saved with only
  // the canonical media_type and empty provenance, as in the production report.
  sqlite.prepare("UPDATE governance_documents SET provenance='{}' WHERE id='retained-markdown'").run();
  sqlite.prepare("INSERT INTO governance_lines VALUES ('retained-markdown:999','retained-markdown',999,NULL,'Incomplete stale index')").run();
  const before=sqlite.prepare("SELECT * FROM governance_documents WHERE id='retained-markdown'").get()!;
  const response=await route.POST(post('retry_document',{id:'retained-markdown'}));
  assert.equal(response.status,200);
  const {data}=await response.json() as {data:Awaited<ReturnType<typeof service.retryGovernanceDocument>>};
  assert.deepEqual(data.uploadResult,{id:'retained-markdown',status:'indexed',active:true,error:null,deletedAt:null,replacesId:null,replacedById:null});
  const after=sqlite.prepare("SELECT * FROM governance_documents WHERE id='retained-markdown'").get()!;
  for(const field of ['id','original_key','source_hash','byte_length','created_at'])assert.equal(after[field],before[field]);
  assert.deepEqual(bucket.objects.get(String(after.original_key)),bytes(text));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_documents').get()?.n,1);
  assert.deepEqual(sqlite.prepare('SELECT content FROM governance_lines ORDER BY line_number').all().map(line=>line.content),text.split('\n'));
  assert.equal(data.generation.status,'idle'); assert.equal(data.publishedBundle,null);
  assert.equal(data.generationReadiness.ready,true);
  assert.equal(runtime.modelCalls.length,0);
  const again=await service.retryGovernanceDocument(admin,{id:'retained-markdown'});
  assert.deepEqual(again.uploadResult,data.uploadResult,'A repeated completed retry is a no-op.');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='governance_document_retry'").get()?.n,1);
  assert.equal(runtime.modelCalls.length,0);
});

test('retry requires admin origin, verifies the immutable original, and permits only one indexing owner', async () => {
  await service.storeGovernanceDocument(admin,{id:'retry-protected',filename:'agreement.md',contentType:'text/html',bytes:bytes(text)});
  sqlite.prepare("UPDATE governance_documents SET provenance='{}' WHERE id='retry-protected'").run();
  assert.equal((await route.POST(post('retry_document',{id:'retry-protected'}))).status,401);
  signedIn('visitor@example.com','visitor');
  assert.equal((await route.POST(post('retry_document',{id:'retry-protected'}))).status,403);
  signedIn();
  assert.equal((await route.POST(post('retry_document',{id:'retry-protected'},'https://foreign.example.com'))).status,403);
  const row=sqlite.prepare("SELECT * FROM governance_documents WHERE id='retry-protected'").get()!;
  const original=bucket.objects.get(String(row.original_key))!;
  const changed=Uint8Array.from(original); changed[0]=changed[0]===65?66:65;
  bucket.objects.set(String(row.original_key),changed);
  await assert.rejects(()=>service.retryGovernanceDocument(admin,{id:'retry-protected'}),code('document_original_integrity'));
  assert.equal(sqlite.prepare("SELECT status FROM governance_documents WHERE id='retry-protected'").get()?.status,'extraction_failed');
  bucket.objects.set(String(row.original_key),original);
  const results=await Promise.allSettled([service.retryGovernanceDocument(admin,{id:'retry-protected'}),service.retryGovernanceDocument(admin,{id:'retry-protected'})]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  assert.ok(results.some(result=>result.status==='rejected'&&code('document_indexing')(result.reason)));
  assert.equal(sqlite.prepare("SELECT status FROM governance_documents WHERE id='retry-protected'").get()?.status,'indexed');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM governance_lines WHERE document_id='retry-protected'").get()?.n,2);
  assert.equal(runtime.modelCalls.length,0);
});

test('retry preserves explicit inactive sources and still rejects incompatible declared media', async () => {
  for(const [id,provenance] of [['inactive',{requestedActive:false}],['repository',{repository:'fixture-repository'}]] as const) {
    await service.storeGovernanceDocument(admin,{id,filename:'agreement.md',contentType:'text/html',bytes:bytes(text),active:false});
    sqlite.prepare('UPDATE governance_documents SET provenance=? WHERE id=?').run(JSON.stringify(provenance),id);
    const result=await service.retryGovernanceDocument(admin,{id});
    assert.equal(result.uploadResult.status,'indexed'); assert.equal(result.uploadResult.active,false);
  }
  await service.storeGovernanceDocument(admin,{id:'wrong-type',filename:'agreement.md',contentType:'text/html',bytes:bytes(text)});
  const blocked=await service.retryGovernanceDocument(admin,{id:'wrong-type'});
  assert.equal(blocked.uploadResult.status,'extraction_failed'); assert.equal(blocked.uploadResult.active,false);
  assert.match(blocked.uploadResult.error!,/Upload a text-based PDF/);
  assert.equal(runtime.modelCalls.length,0);
});

test('failed extraction and password-protected PDFs retain private originals and remain inactive', async () => {
  await service.storeGovernanceDocument(admin, { id: 'bad-text', filename: 'bad.txt', contentType: 'text/plain', bytes: new Uint8Array([255, 254]) });
  const pdf = bytes('%PDF-1.7\nFixture encrypted parser input\n%%EOF');
  await service.storeGovernanceDocument(admin, { id: 'locked-pdf', filename: 'locked.pdf', contentType: 'application/pdf', bytes: pdf });
  const state = await service.governanceState(admin);
  assert.equal(state.documents.find(document => document.id === 'bad-text')!.status, 'extraction_failed');
  assert.equal(state.documents.find(document => document.id === 'locked-pdf')!.status, 'needs_unlocked_copy');
  assert.ok(state.documents.every(document => !document.active));
  assert.equal(state.capabilities.canGenerate, false);
  for (const row of sqlite.prepare('SELECT * FROM governance_documents').all()) {
    assert.ok(bucket.objects.has(String(row.original_key))); assert.equal(row.extracted_key, null);
    await assert.rejects(() => service.setGovernanceDocumentActive(admin, { id: row.id, active: true }), code('document_not_indexed'));
  }
  const download = await service.readGovernanceSource(admin, 'locked-pdf', 'original');
  assert.deepEqual(new Uint8Array(await new Response(download.body).arrayBuffer()), pdf);
});

test('upload result reports malformed text and encrypted PDFs as retained but not indexed', async () => {
  signedIn();
  const cases = [
    { filename: 'bad.txt', type: 'text/plain', content: new Uint8Array([255, 254]), status: 'extraction_failed' },
    { filename: 'locked.pdf', type: 'application/pdf', content: bytes('%PDF-1.7\nFixture encrypted parser input\n%%EOF'), status: 'needs_unlocked_copy' },
  ];
  for (const item of cases) {
    const form = new FormData();
    form.append('file', new File([Uint8Array.from(item.content).buffer], item.filename, { type: item.type }));
    const response = await documentsRoute.POST(new Request(`${origin}/api/lvr/association/governance/documents`, { method: 'POST', headers: { Origin: origin }, body: form }));
    assert.equal(response.status, 200, 'Retaining an original is a successful upload even when extraction needs attention.');
    const { data } = await response.json() as { data: Awaited<ReturnType<typeof service.governanceState>> & { uploadResult: Awaited<ReturnType<typeof service.storeGovernanceDocument>> } };
    assert.equal(data.uploadResult.status, item.status);
    assert.equal(data.uploadResult.active, false);
    assert.ok(data.uploadResult.error);
    const document = data.documents.find(row => row.id === data.uploadResult.id)!;
    assert.equal(document.status, item.status); assert.equal(document.active, false);
    const stored = sqlite.prepare('SELECT original_key,extracted_key FROM governance_documents WHERE id=?').get(document.id)!;
    assert.deepEqual(bucket.objects.get(String(stored.original_key)), item.content);
    assert.equal(stored.extracted_key, null);
    assert.equal(data.capabilities.canGenerate, false);
  }
  assert.equal(runtime.modelCalls.length, 0);
});

test('model credentials stay encrypted and redacted while blank saves preserve them', async () => {
  await assert.rejects(() => service.saveGovernanceModel(admin, { model: 'fixture-model', apiKey: '' }), code('model_key_required'));
  const state = await service.saveGovernanceModel(admin, { apiKey, model: 'fixture-model' });
  assert.equal(state.modelConfig.configured, true); assert.ok(!JSON.stringify(state).includes(apiKey));
  const before = sqlite.prepare("SELECT * FROM integrations WHERE kind='governance_model'").get()!;
  assert.ok(String(before.secret_cipher).startsWith('v1.')); assert.ok(!String(before.secret_cipher).includes(apiKey));
  assert.equal(await openSecret(String(before.secret_cipher), String(runtime.env.LVR_VAULT_KEY)), apiKey);
  await service.saveGovernanceModel(admin, { apiKey: '', model: 'fixture-model-2' });
  const after = sqlite.prepare("SELECT * FROM integrations WHERE kind='governance_model'").get()!;
  assert.equal(after.secret_cipher, before.secret_cipher);
  signedIn();
  const payload = await (await route.GET()).text();
  assert.ok(!payload.includes(apiKey)); assert.ok(!payload.includes(String(before.secret_cipher)));
  assert.ok(!JSON.stringify(sqlite.prepare('SELECT * FROM audit_events').all()).includes(apiKey));
  assert.equal(runtime.modelCalls.length, 0);
});

test('a saved key with inactive repository sources explains why generation cannot start', async () => {
  await configure();
  await upload('repository-guide', text, false);
  await service.storeGovernanceDocument(admin, { id: 'unreadable-agreement', filename: 'agreement.pdf', contentType: 'application/pdf', bytes: bytes('%PDF-1.7\nFixture encrypted parser input\n%%EOF'), active: false });
  const state = await service.governanceState(admin);
  assert.equal(state.modelConfig.configured, true);
  assert.equal(state.generationReadiness.ready, false);
  assert.equal(state.generationReadiness.code, 'no_active_sources');
  assert.equal(state.generationReadiness.activeDocumentCount, 0);
  assert.equal(state.generationReadiness.indexedDocumentCount, 1);
  assert.equal(state.generationReadiness.blockedDocumentCount, 1);
  assert.match(state.generationReadiness.message, /API key is saved/);
  assert.match(state.generationReadiness.message, /Select at least one/);
  signedIn();
  const response = await route.POST(post('generate'));
  assert.equal(response.status, 409);
  const result = await response.json() as { error: { code: string; message: string } };
  assert.equal(result.error.code, state.generationReadiness.code);
  assert.equal(result.error.message, state.generationReadiness.message);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_jobs').get()?.n, 0);
  assert.equal(runtime.modelCalls.length, 0);
  assert.ok((await service.governanceState(admin)).documents.every(document => !document.active));

  const selected = await service.setGovernanceDocumentActive(admin, { id: 'repository-guide', active: true });
  assert.equal(selected.generationReadiness.ready, true);
  assert.equal(selected.generationReadiness.activeDocumentCount, 1);
  assert.equal(selected.capabilities.canGenerate, true);
  assert.equal(selected.publishedBundle, null);
  assert.equal((await service.startGovernanceGeneration(admin)).generation.status, 'generating');
});

test('generation prerequisites distinguish a missing key from unreadable source documents', async () => {
  assert.equal((await service.governanceState(admin)).generationReadiness.code, 'missing_model');
  await configure();
  assert.equal((await service.governanceState(admin)).generationReadiness.code, 'no_indexed_sources');
  await service.storeGovernanceDocument(admin, { id: 'bad-source', filename: 'bad.txt', contentType: 'text/plain', bytes: new Uint8Array([255, 254]), active: false });
  const state = await service.governanceState(admin);
  assert.equal(state.generationReadiness.code, 'no_indexed_sources');
  assert.equal(state.generationReadiness.blockedDocumentCount, 1);
  assert.match(state.generationReadiness.message, /document errors/);
  await assert.rejects(() => service.startGovernanceGeneration(admin), code('no_indexed_sources'));
  assert.equal(runtime.modelCalls.length, 0);
});

test('generation persists extraction, audit and compilation checkpoints before explicit publication', async () => {
  await configure(); await upload();
  let state = await service.startGovernanceGeneration(admin);
  assert.equal(state.generation.status, 'generating'); assert.equal(state.publishedBundle, null);
  const jobId = state.generation.jobId!;
  state = await service.advanceGovernanceGeneration(admin, { jobId });
  assert.equal(state.generation.status, 'auditing');
  const generated = sqlite.prepare('SELECT * FROM governance_jobs WHERE id=?').get(jobId)!;
  assert.equal(JSON.parse(String(generated.candidates)).length, 2); assert.equal(generated.next_chunk, 1);
  assert.equal(generated.lease_token, null); assert.equal(generated.lease_until, null);
  state = await service.advanceGovernanceGeneration(admin, { jobId });
  assert.equal(state.generation.status, 'compiling');
  state = await service.advanceGovernanceGeneration(admin, { jobId });
  assert.equal(state.generation.status, 'ready'); assert.equal(state.capabilities.canPublish, true);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_publications').get()?.n, 0);
  assert.deepEqual(runtime.modelCalls.map(call => call.stage), ['generate', 'audit']);
  state = await publish(state);
  assert.equal(state.generation.status, 'published'); assert.equal(state.publishedBundle!.version, 1);
  const bundle = await service.publishedGovernance(admin);
  assert.equal(bundle.policy.maxResults, 5); assert.equal(bundle.rules.length, 2);
  assert.equal(bundle.rules.filter(rule => rule.enforcement === 'server').length, 1);
  assert.equal(bundle.rules.filter(rule => rule.enforcement === 'instruction').length, 1);
  assert.match(bundle.termsText, /fixture-agreement lines 1-1/);
  assert.match(bundle.enforcement.instruction, /cannot override/);
  assert.equal((await policiesFor(admin)).effective.maxResults, 5);
});

test('processing unchanged inputs reuses the ready or published job without new model work', async () => {
  await configure();await upload();
  const draft=await ready(),jobId=draft.generation.jobId,modelCalls=runtime.modelCalls.length;
  const repeatedDraft=await service.startGovernanceGeneration(admin);
  assert.equal(repeatedDraft.generation.status,'ready');assert.equal(repeatedDraft.generation.jobId,jobId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_jobs').get()!.n,1);
  await publish(draft);
  const repeatedPublished=await service.startGovernanceGeneration(admin);
  assert.equal(repeatedPublished.generation.status,'published');assert.equal(repeatedPublished.generation.jobId,jobId);
  assert.equal(repeatedPublished.publishedBundle!.version,1);assert.equal(runtime.modelCalls.length,modelCalls);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_jobs').get()!.n,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_publications').get()!.n,1);
});

test('background steps save response checkpoints and resume without resubmission or exhausting attempts', async () => {
  await configure(); await upload();
  let state = await service.startGovernanceGeneration(admin);
  const jobId = state.generation.jobId!;
  let submissions = 0, retrievals = 0;
  runtime.advanceModel = async (stage, input) => {
    assert.equal(stage, 'generate');
    if (!input.responseId) {
      submissions++;
      return {state:'pending',responseId:'resp_durable_section',providerStatus:'queued'};
    }
    assert.equal(input.responseId, 'resp_durable_section');
    retrievals++;
    if (retrievals < 5) return {state:'pending',responseId:input.responseId,providerStatus:'in_progress'};
    return {state:'completed',value:await runtime.generate({...input,chunk:input.chunk!})};
  };
  state = await service.advanceGovernanceGeneration(admin, {jobId});
  assert.equal(state.generation.completed, 0);
  assert.equal(state.generation.waitingForResponse, true);
  assert.equal(state.generation.providerStatus, 'queued');
  assert.equal(state.generation.attempts, 1);
  const stored = sqlite.prepare('SELECT pending_response,lease_token FROM governance_jobs WHERE id=?').get(jobId)!;
  assert.equal(JSON.parse(String(stored.pending_response)).responseId, 'resp_durable_section');
  assert.equal(stored.lease_token, null, 'The request ends without holding a lease for the model runtime.');
  state = await service.governanceState(admin); // A fresh browser/server invocation reads the durable checkpoint.
  for (let poll = 0; poll < 4; poll++) {
    state = await service.advanceGovernanceGeneration(admin, {jobId:state.generation.jobId});
    assert.equal(state.generation.status, 'generating');
    assert.equal(state.generation.attempts, 1, 'Polling is not another billable generation attempt.');
  }
  state = await service.advanceGovernanceGeneration(admin, {jobId});
  assert.equal(state.generation.status, 'auditing');
  assert.equal(state.generation.completed, 1);
  assert.equal(state.generation.waitingForResponse, false);
  assert.equal(sqlite.prepare('SELECT pending_response FROM governance_jobs WHERE id=?').get(jobId)!.pending_response, null);
  assert.equal(submissions, 1);
  assert.equal(retrievals, 5);
  assert.equal(state.publishedBundle, null);
});

test('a source change during source loading stops new provider work before submission', async () => {
  await configure(); await upload();
  const {generation} = await service.startGovernanceGeneration(admin);
  runtime.beforeSourceRead = async () => {
    runtime.beforeSourceRead = undefined;
    await service.setGovernanceDocumentActive(admin, {id:'fixture-agreement',active:false});
  };
  const state = await service.advanceGovernanceGeneration(admin, {jobId:generation.jobId});
  assert.equal(state.generation.status, 'superseded');
  assert.equal(runtime.modelCalls.length, 0);
});

test('a transient poll failure retains the provider checkpoint and exposes its error', async () => {
  await configure(); await upload();
  const {generation} = await service.startGovernanceGeneration(admin);
  let calls = 0;
  runtime.advanceModel = async (_stage, input) => {
    calls++;
    if (calls === 1) return {state:'pending',responseId:'resp_retained_section',providerStatus:'queued'};
    assert.equal(input.responseId, 'resp_retained_section');
    if (calls === 2) throw new GovernanceError('model_timeout','The model status request timed out. Your processing request is saved.',504,true);
    return {state:'completed',value:await runtime.generate({...input,chunk:input.chunk!})};
  };
  await service.advanceGovernanceGeneration(admin, {jobId:generation.jobId});
  let state = await service.advanceGovernanceGeneration(admin, {jobId:generation.jobId});
  assert.equal(state.generation.status, 'generating');
  assert.equal(state.generation.waitingForResponse, true);
  assert.match(state.generation.error!, /timed out/);
  assert.equal(state.generation.attempts, 1);
  state = await service.advanceGovernanceGeneration(admin, {jobId:generation.jobId});
  assert.equal(state.generation.status, 'auditing');
  assert.equal(state.generation.error, undefined);
});

test('an expired provider response retries only the unfinished section with a bounded new submission', async () => {
  await configure(); await upload();
  const {generation} = await service.startGovernanceGeneration(admin);
  let submissions = 0;
  runtime.advanceModel = async (_stage, input) => {
    if (!input.responseId) {
      submissions++;
      return {state:'pending',responseId:`resp_section_${submissions}`,providerStatus:'queued'};
    }
    if (input.responseId === 'resp_section_1') throw new GovernanceError('model_response_expired','The saved model response expired. This section can restart.',409,true);
    return {state:'completed',value:await runtime.generate({...input,chunk:input.chunk!})};
  };
  await service.advanceGovernanceGeneration(admin, {jobId:generation.jobId});
  let state = await service.advanceGovernanceGeneration(admin, {jobId:generation.jobId});
  assert.equal(state.generation.waitingForResponse, false);
  assert.equal(state.generation.completed, 0);
  assert.equal(state.generation.attempts, 1);
  state = await service.advanceGovernanceGeneration(admin, {jobId:generation.jobId});
  assert.equal(state.generation.attempts, 2);
  state = await service.advanceGovernanceGeneration(admin, {jobId:generation.jobId});
  assert.equal(state.generation.status, 'auditing');
  assert.equal(submissions, 2);
});

test('a pending independent audit finishes before compilation and publication remains explicit', async () => {
  await configure(); await upload();
  let state = await service.startGovernanceGeneration(admin);
  const jobId = state.generation.jobId!;
  state = await service.advanceGovernanceGeneration(admin, {jobId});
  runtime.advanceModel = async (stage,input) => {
    assert.equal(stage, 'audit');
    if (!input.responseId) return {state:'pending',responseId:'resp_independent_audit',providerStatus:'queued'};
    return {state:'completed',value:await runtime.audit({model:input.model,candidates:input.candidates!})};
  };
  state = await service.advanceGovernanceGeneration(admin, {jobId});
  assert.equal(state.generation.status, 'auditing');
  assert.equal(state.generation.waitingForResponse, true);
  assert.equal(state.generation.completed, 1);
  state = await service.advanceGovernanceGeneration(admin, {jobId});
  assert.equal(state.generation.status, 'compiling');
  assert.equal(state.generation.completed, 2);
  state = await service.advanceGovernanceGeneration(admin, {jobId});
  assert.equal(state.generation.status, 'ready');
  assert.equal(state.publishedBundle, null);
});

test('a source quote mismatch or incomplete audit blocks publication without changing active terms', async () => {
  await firstPublication();
  const original = await service.publishedGovernance(admin);
  await upload('quote-review-addendum', 'Keep the listing attribution visible when presenting a result.');
  runtime.badQuote = true;
  let state = await service.startGovernanceGeneration(admin);
  for (let step = 0; state.generation.canAdvance && step < 5; step++) state = await service.advanceGovernanceGeneration(admin, { jobId: state.generation.jobId });
  assert.equal(state.generation.status, 'blocked'); assert.equal(state.capabilities.canPublish, false);
  assert.ok(state.draftBundle!.blockers.some(message => message.includes('citation')));
  await assert.rejects(() => publish(state), code('bundle_not_ready'));
  assert.equal((await service.publishedGovernance(admin)).bundleHash, original.bundleHash);
  runtime.badQuote = false; runtime.blockAudit = true;
  await upload('audit-review-addendum', 'Identify the source document when explaining an association rule.');
  state = await service.startGovernanceGeneration(admin);
  for (let step = 0; state.generation.canAdvance && step < 5; step++) state = await service.advanceGovernanceGeneration(admin, { jobId: state.generation.jobId });
  assert.equal(state.generation.status, 'blocked');
  assert.ok(state.draftBundle!.blockers.some(message => message.includes('audit')));
  assert.equal((await service.publishedGovernance(admin)).version, 1);
});

test('a failed new model run leaves the prior published policy in force', async () => {
  await firstPublication();
  const original = await service.publishedGovernance(admin);
  await upload('next-model-source', 'Preserve the chosen agent when preparing a search.');
  runtime.failModel = true;
  let state = await service.startGovernanceGeneration(admin);
  state = await service.advanceGovernanceGeneration(admin, { jobId: state.generation.jobId });
  assert.equal(state.generation.status, 'failed'); assert.equal(state.generation.canAdvance, false);
  assert.equal((await service.publishedGovernance(admin)).bundleHash, original.bundleHash);
  assert.equal((await policiesFor(admin)).effective.maxResults, 5);
});

test('staged base approval stays inactive until regenerated rules are explicitly published', async () => {
  await firstPublication();
  const original = await service.publishedGovernance(admin);
  assert.equal(original.policy.approved, false);
  await upload('staged-policy-source', 'Keep the selected agent attached to the buyer conversation.');
  const oldDraft = await ready();
  const callsBeforeSave = runtime.modelCalls.length;
  const stagedPolicy: FeedPolicy = {
    ...(await policiesFor(admin)).base,
    approved: true,
    sourceAgreement: 'fixture-approved-terms', ruleVersion: 'fixture-v2',
    idxDisclosure: 'Fixture attribution disclosure.', idxIconUrl: 'https://example.com/idx.svg',
    copyright: 'Fixture copyright.', approvedHosts: ['example.com'],
  };
  const owner = { userId: admin.userId, email: admin.email, displayName: admin.displayName, fullName: admin.displayName };
  const result = await executeAction(owner, 'save_policy', { scope: 'association', policy: stagedPolicy }, 'ui') as { saved: boolean; requiresPublication: boolean; policy: FeedPolicy };
  assert.equal(result.saved, true); assert.equal(result.requiresPublication, true);
  assert.equal(result.policy.approved, false, 'The save response continues to return the active policy.');
  const current = await policiesFor(admin);
  assert.equal(current.base.approved, true); assert.equal(current.base.sourceAgreement, stagedPolicy.sourceAgreement);
  assert.equal(current.association.approved, false); assert.equal(current.effective.approved, false);
  const dashboard = await workspace(owner);
  assert.equal(dashboard.baseAssociationPolicy!.approved, true);
  assert.equal(dashboard.associationPolicy.approved, false); assert.equal(dashboard.policy.approved, false);
  assert.equal(dashboard.permissions.search, false);
  assert.equal((await service.publishedGovernance(admin)).bundleHash, original.bundleHash);
  const superseded = sqlite.prepare('SELECT status,lease_token,lease_until FROM governance_jobs WHERE id=?').get(oldDraft.generation.jobId!)!;
  assert.equal(superseded.status, 'superseded'); assert.equal(superseded.lease_token, null); assert.equal(superseded.lease_until, null);
  await assert.rejects(() => publish(oldDraft), code('bundle_not_ready'));
  assert.equal(runtime.modelCalls.length, callsBeforeSave, 'Staging settings does not silently generate or publish rules.');
  const regenerated = await ready();
  assert.equal((await policiesFor(admin)).association.approved, false, 'A ready draft still has no effect before publication.');
  await publish(regenerated);
  const activated = await policiesFor(admin);
  assert.equal(activated.governance!.version, 2);
  assert.equal(activated.association.approved, true); assert.equal(activated.effective.approved, true);
  assert.equal(activated.association.sourceAgreement, stagedPolicy.sourceAgreement);
  assert.equal(activated.effective.maxResults, 5, 'The document restriction remains enforced with the newly approved base.');
});

test('aggregate repeated evidence is bounded by UTF-8 bytes while the old publication stays active', async () => {
  await firstPublication();
  const original = await service.publishedGovernance(admin);
  await service.setGovernanceDocumentActive(admin, { id: 'fixture-agreement', active: false });
  await upload('large-evidence', Array.from({ length: 32 }, () => `Model guidance ${'界'.repeat(560)}`).join('\n'));
  runtime.repeatEvidence = true;
  let state = await service.startGovernanceGeneration(admin);
  const jobId = state.generation.jobId!;
  for (let step = 0; state.generation.canAdvance && step < 10; step++) state = await service.advanceGovernanceGeneration(admin, { jobId });
  assert.equal(state.generation.status, 'failed'); assert.equal(state.generation.canAdvance, false);
  assert.match(state.generation.error!, /supported storage size/);
  assert.equal(state.capabilities.canPublish, false);
  const rejectedAggregate = JSON.stringify(runtime.generatedRules);
  assert.ok(rejectedAggregate.length < 1_250_000, 'Character count alone would incorrectly allow this evidence.');
  assert.ok(bytes(rejectedAggregate).byteLength > 1_250_000, 'UTF-8 evidence exceeds the supported aggregate storage limit.');
  const checkpoint = sqlite.prepare('SELECT * FROM governance_jobs WHERE id=?').get(jobId)!;
  assert.ok(Number(checkpoint.next_chunk) > 0, 'Valid earlier chunks persist before the accumulated evidence reaches the bound.');
  assert.ok(Number(checkpoint.next_chunk) < Number(checkpoint.chunk_count));
  assert.ok(JSON.parse(String(checkpoint.candidates)).length < runtime.generatedRules.length, 'The rejected chunk must not overwrite the previous safe checkpoint.');
  const savedBytes = ['candidates', 'coverage', 'audit', 'compilation', 'response_ids', 'base_policy', 'document_ids']
    .reduce((total, field) => total + bytes(String(checkpoint[field] || '')).byteLength, 0);
  assert.ok(savedBytes <= 1_250_000);
  assert.equal(checkpoint.lease_token, null); assert.equal(checkpoint.lease_until, null);
  assert.equal((await service.publishedGovernance(admin)).bundleHash, original.bundleHash);
  assert.equal((await service.publishedGovernance(admin)).version, 1);
  assert.equal((await policiesFor(admin)).effective.maxResults, 5);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_publications').get()?.n, 1);
});

test('changing active documents supersedes stale drafts and never changes published terms', async () => {
  await firstPublication();
  await upload('first-addendum', 'Name the approved source when showing a listing.');
  const draft = await ready();
  const before = await service.publishedGovernance(admin);
  await upload('additional-source', 'Require the assistant to name the responsible broker before discussing an action.');
  const changed = await service.governanceState(admin);
  assert.equal(changed.generation.status, 'superseded'); assert.equal(changed.capabilities.canPublish, false);
  await assert.rejects(() => publish(draft), code('bundle_not_ready'));
  assert.equal((await service.publishedGovernance(admin)).bundleHash, before.bundleHash);
});

test('a base-policy change requires regeneration before publication', async () => {
  await configure(); await upload(); const draft = await ready();
  sqlite.prepare('INSERT INTO policies (id,data,updated_by,updated_at) VALUES (?,?,?,?)').run('association', JSON.stringify({ maxResults: 10 }), admin.userId, new Date().toISOString());
  await assert.rejects(() => publish(draft), code('base_policy_changed'));
  assert.equal((await service.governanceState(admin)).capabilities.canPublish, false);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_publications').get()?.n, 0);
});

test('publication performs an atomic compare-and-swap against the exact base policy', async () => {
  await configure(); await upload(); const draft = await ready();
  runtime.beforeBatch = statements => {
    if (!statements.some(statement => statement.sql.includes('INSERT INTO governance_publications'))) return;
    runtime.beforeBatch = undefined;
    sqlite.prepare('INSERT INTO policies (id,data,updated_by,updated_at) VALUES (?,?,?,?)').run('association', JSON.stringify({ maxResults: 8 }), admin.userId, new Date().toISOString());
  };
  await assert.rejects(() => publish(draft), code('publication_conflict'));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_publications').get()?.n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_active').get()?.n, 0);
  assert.equal(sqlite.prepare('SELECT status FROM governance_jobs').get()?.status, 'ready');
});

test('journey publication checks pause and lease ownership inside the atomic publication batch', async () => {
  await configure();await upload();const draft=await ready();
  const lease='fixture-publication-lease',inputHash='f'.repeat(64),stamp=new Date().toISOString();
  sqlite.prepare("INSERT INTO association_journeys (id,owner_id,input_hash,status,stage,generation_id,lease_token,lease_until,created_at,updated_at) VALUES ('association',?,?,'running','publish',?,?,?,?,?)").run(admin.userId,inputHash,draft.generation.jobId!,lease,new Date(Date.now()+60_000).toISOString(),stamp,stamp);
  const input={bundleId:draft.draftBundle!.id,expectedActiveVersion:draft.draftBundle!.expectedActiveVersion,manifestHash:draft.draftBundle!.manifestHash};
  runtime.beforeBatch=statements=>{
    if(!statements.some(statement=>statement.sql.includes('INSERT INTO governance_publications')))return;
    runtime.beforeBatch=undefined;
    sqlite.prepare("UPDATE association_journeys SET paused=1 WHERE id='association'").run();
  };
  await assert.rejects(service.publishGovernance(admin,input,{lease,inputHash}),code('publication_conflict'));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_publications').get()!.n,0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_active').get()!.n,0);
  assert.equal(sqlite.prepare('SELECT status FROM governance_jobs WHERE id=?').get(draft.generation.jobId!)!.status,'ready');
  sqlite.prepare("UPDATE association_journeys SET paused=0 WHERE id='association'").run();
  const published=await service.publishGovernance(admin,input,{lease,inputHash});
  assert.equal(published.publishedBundle!.version,1);
});

test('concurrent publication cannot create duplicate or skipped active versions', async () => {
  await configure(); await upload(); const draft = await ready();
  const outcomes = await Promise.allSettled([publish(draft), publish(draft)]);
  assert.ok(outcomes.some(outcome => outcome.status === 'fulfilled'));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM governance_publications').get()?.n, 1);
  assert.equal((await service.publishedGovernance(admin)).version, 1);
});

test('a late model response cannot commit after a source change supersedes its lease', async () => {
  await configure(); await upload(); const started = await service.startGovernanceGeneration(admin);
  let release!: () => void, entered!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  const running = new Promise<void>(resolve => { entered = resolve; });
  runtime.modelWait = async () => { entered(); await paused; };
  const pending = service.advanceGovernanceGeneration(admin, { jobId: started.generation.jobId });
  await running;
  await upload('new-source', 'Require source attribution on every returned listing display.');
  release(); await pending;
  const job = sqlite.prepare('SELECT * FROM governance_jobs WHERE id=?').get(started.generation.jobId!)!;
  assert.equal(job.status, 'superseded'); assert.equal(job.next_chunk, 0); assert.equal(job.candidates, '[]');
  assert.equal(job.lease_token, null);
});

test('indexed content tampering is rejected before any model call', async () => {
  await configure(); await upload();
  const row = sqlite.prepare('SELECT * FROM governance_documents').get()!;
  const object = JSON.parse(await (await bucket.get(String(row.extracted_key)))!.text());
  object.lines[0].text = 'Changed content not in the approved source.';
  await bucket.put(String(row.extracted_key), JSON.stringify(object));
  await assert.rejects(() => service.startGovernanceGeneration(admin), code('source_integrity_failed'));
  assert.equal(runtime.modelCalls.length, 0);
});

test('source downloads require an administrator and include private attachment headers', async () => {
  await upload();
  const request = (format = 'source') => new Request(`${origin}/api/lvr/association/governance/documents?id=fixture-agreement&format=${format}`);
  assert.equal((await documentsRoute.GET(request())).status, 401);
  signedIn('visitor@example.com', 'visitor');
  assert.equal((await documentsRoute.GET(request('original'))).status, 403);
  signedIn();
  const source = await documentsRoute.GET(request());
  assert.equal(source.status, 200); assert.match(source.headers.get('cache-control')!, /no-store/);
  assert.match(source.headers.get('content-disposition')!, /attachment/); assert.match(source.headers.get('content-security-policy')!, /sandbox/);
  assert.match(await source.text(), /\[line 1\] Return no more than 5/);
  assert.equal(await (await documentsRoute.GET(request('original'))).text(), text);
});

test('terms require an authorized member relationship and do not expose model credentials', async () => {
  await firstPublication();
  const request = (format = 'json') => new Request(`${origin}/api/lvr/governance/terms?format=${format}`);
  assert.equal((await termsRoute.GET(request())).status, 401);
  signedIn('visitor@example.com', 'visitor'); assert.equal((await termsRoute.GET(request())).status, 403);
  signedIn();
  const json = await termsRoute.GET(request()); assert.equal(json.status, 200);
  const body = await json.text(); assert.ok(!body.includes(apiKey)); assert.ok(!body.includes('secret_cipher'));
  assert.equal((JSON.parse(body) as { version: number }).version, 1);
  const prompt = await termsRoute.GET(request('prompt')); assert.equal(prompt.status, 200); assert.match(await prompt.text(), /cannot override/);
  sqlite.prepare('INSERT INTO members (member_id,email,display_name,phone,license_number,brokerage_id,role,active,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run('MLS-1', 'agent@example.com', 'Fixture Agent', '+17025550123', 'S.1', 'OFFICE-1', 'agent', 1, '2026-01-01T00:00:00Z');
  const member = sqlite.prepare('SELECT * FROM members WHERE member_id=?').get('MLS-1')!;
  sqlite.prepare('INSERT INTO profiles (user_id,email,display_name,contact_email,member_id,license_number,updated_at) VALUES (?,?,?,?,?,?,?)').run('agent', 'agent@example.com', 'Fixture Agent', 'agent@example.com', 'MLS-1', 'S.1', '2026-01-01T00:00:00Z');
  sqlite.prepare('INSERT INTO member_bindings (owner_id,member_id,member_revision,verified_at) VALUES (?,?,?,?)').run('agent', 'MLS-1', memberRevision(member), '2026-01-01T00:00:00Z');
  signedIn('agent@example.com', 'agent'); assert.equal((await termsRoute.GET(request())).status, 200);
  sqlite.prepare('INSERT INTO relationships (client_id,agent_id,invitation_id,client_name,email,accepted_at) VALUES (?,?,?,?,?,?)').run('client', 'agent', 'fixture-invitation', 'Fixture Client', 'client@example.com', '2026-01-01T00:00:00Z');
  signedIn('client@example.com', 'client'); assert.equal((await termsRoute.GET(request())).status, 200);
  runtime.memberSourceStatus = 'Inactive';
  assert.equal((await termsRoute.GET(request())).status, 403, 'An accepted client cannot use a stale local member grant after source suspension.');
  assert.equal(sqlite.prepare('SELECT active FROM members WHERE member_id=?').get('MLS-1')?.active, 1, 'Source revalidation does not require a roster import or rewrite.');
  runtime.memberSourceStatus = 'Active';
  sqlite.prepare('UPDATE members SET active=0 WHERE member_id=?').run('MLS-1');
  assert.equal((await termsRoute.GET(request())).status, 403);
});
