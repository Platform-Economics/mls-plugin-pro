import { env } from 'cloudflare:workers';
import { z } from 'zod';
import type { FeedPolicy, Profile } from './types';
import { all, database, first, integrationSecret, json, log, LvrError, now, profileFor, requireAdmin, requireMember, run, uid, vaultKey, type Row } from './store';
import { BASELINE_POLICY, resolvePolicy } from './policy';
import { sealSecret } from './security';
import { extractGovernanceDocument, chunkGovernanceDocuments } from './governance-extract';
import { advanceGovernanceChunk, advanceGovernanceAudit, type ModelStep } from './governance-model';
import { validateAndCompileGovernance } from './governance-compiler';
import { DEFAULT_GOVERNANCE_MODEL, GOVERNANCE_LIMITS, GOVERNANCE_COMPILER_VERSION, GOVERNANCE_SCHEMA_VERSION, GovernanceError, governanceSha256, sourceManifestHash, type ExtractedDocument, type GovernanceCandidate, type GovernanceCoverage, type GovernanceAudit, type GovernanceCompilation, type CompiledGovernanceRule } from './governance-types';

const ACTIVE_JOB_STATES = "('generating','auditing','compiling','ready','blocked')";
const RUNNING_JOB_STATES = "('generating','auditing','compiling')";
const SUPERSEDE_SQL = `UPDATE governance_jobs SET status='superseded',error='The active source documents changed. Generate a new bundle.',lease_token=NULL,lease_until=NULL,updated_at=? WHERE status IN ${ACTIVE_JOB_STATES}`;
const identifier = z.string().min(1).max(180).regex(/^[A-Za-z0-9_.:-]+$/);
const sourceHash = z.string().regex(/^[a-f0-9]{64}$/);
const pendingResponseSchema = z.object({
  responseId: z.string().regex(/^resp_[A-Za-z0-9_-]{1,175}$/),
  providerStatus: z.enum(['queued', 'in_progress']),
  startedAt: z.string().datetime(),
  stage: z.enum(['generating', 'auditing']),
  chunk: z.number().int().nonnegative(),
  pollErrors: z.number().int().nonnegative().default(0),
}).strict();
type PendingResponse = z.infer<typeof pendingResponseSchema>;
function pendingResponse(value: unknown): PendingResponse | null {
  if (!value) return null;
  const parsedValue = pendingResponseSchema.safeParse(json(value, null));
  if (!parsedValue.success) throw new LvrError('generation_checkpoint_invalid', 'The saved processing request is invalid. Generate a new bundle.', 409);
  return parsedValue.data;
}
const modelInput = z.object({ apiKey: z.string().trim().max(1_000).refine(value=>!value||value.length>=16&&!/\s/.test(value),'Enter a valid model API key.').optional(), model: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/) }).strict();
const byteLimit = GOVERNANCE_LIMITS.bytes;
function bucket(): R2Bucket { if (!env.BUCKET) throw new LvrError('document_storage_unavailable', 'Private document storage is not configured.', 503); return env.BUCKET; }
function describeError(error: unknown) { return error instanceof GovernanceError || error instanceof LvrError ? error.message : 'Document processing could not be completed. The published policy has not changed.'; }
function parsed<T>(value: unknown): T { if (typeof value !== 'string') throw new LvrError('governance_data_invalid', 'Stored governance data is incomplete.', 409); try { return JSON.parse(value) as T; } catch { throw new LvrError('governance_data_invalid', 'Stored governance data is invalid.', 409); } }
function checkArtifactSize(...values:(string|null)[]) {
  const bytes=values.reduce((total,value)=>total+new TextEncoder().encode(value||'').byteLength,0);
  if(bytes>1_250_000)throw new LvrError('governance_bundle_too_large','The generated evidence exceeds the supported storage size. Use a smaller active document set; the published policy has not changed.',413);
}
async function activePublication() { return first("SELECT p.* FROM governance_active a JOIN governance_publications p ON p.id=a.publication_id AND p.version=a.version WHERE a.id='association'"); }
async function modelSettings() {
  const row = await first("SELECT * FROM integrations WHERE owner_id='association' AND kind='governance_model'");
  return { row, model: json<{model?:string}>(row?.config, {}).model || DEFAULT_GOVERNANCE_MODEL, configured: !!row?.secret_cipher };
}
function generationReadiness(documents: Row[], configured: boolean) {
  const active = documents.filter(document => !!document.active);
  const counts = {
    activeDocumentCount: active.length,
    indexedDocumentCount: documents.filter(document => document.status === 'indexed').length,
    blockedDocumentCount: documents.filter(document => !['indexed', 'indexing'].includes(document.status)).length,
  };
  const blocked = (code: string, message: string) => ({ ready: false, code, message, ...counts });
  if (!configured) return blocked('missing_model', 'Save your OpenAI API key in processing settings before generating rules.');
  if (!documents.length) return blocked('no_indexed_sources', 'Your API key is saved. Add an approved MLS agreement or display policy to generate rules.');
  if (!active.length) {
    if (!counts.indexedDocumentCount) return blocked('no_indexed_sources', 'Your API key is saved, but no source document is ready. Review the document errors below and add a readable source copy.');
    return blocked('no_active_sources', 'Your API key is saved. Select at least one indexed source document for this rule bundle. Selecting a source does not publish a policy.');
  }
  if (active.length > GOVERNANCE_LIMITS.documents) return blocked('too_many_sources', `Select no more than ${GOVERNANCE_LIMITS.documents} source documents for one rule bundle.`);
  if (active.some(document => document.status !== 'indexed')) return blocked('source_not_ready', 'A selected source document is not indexed. Resolve its document error before generating rules.');
  return { ready: true, code: 'ready', message: `${active.length} indexed ${active.length === 1 ? 'source is' : 'sources are'} selected. Ready to generate a draft rule bundle.`, ...counts };
}
async function basePolicy() { const row = await first("SELECT data FROM policies WHERE id='association'"); return { raw: String(row?.data || ''), policy: resolvePolicy({ ...BASELINE_POLICY, ...json<Partial<FeedPolicy>>(row?.data, {}) }) }; }
async function activeDocuments() { return all('SELECT * FROM governance_documents WHERE active=1 AND deleted_at IS NULL ORDER BY id'); }
function documentManifest(rows: Row[]) { return rows.map(r => ({id:r.id, hash:r.source_hash, textHash:r.text_hash})).sort((a,b) => a.id.localeCompare(b.id)); }
async function manifestHash(rows: Row[]) { return governanceSha256(JSON.stringify(documentManifest(rows))); }

export async function saveGovernanceModel(p: Profile, input: unknown) {
  requireAdmin(p); const value = modelInput.parse(input); const prior = await modelSettings();
  if (!value.apiKey && !prior.configured) throw new LvrError('model_key_required', 'Enter a model API key in the secure form.');
  if (prior.configured && value.model===prior.model && (!value.apiKey || value.apiKey===await integrationSecret(prior.row!))) return governanceState(p);
  const cipher = value.apiKey ? await sealSecret(value.apiKey, vaultKey()) : null;
  await run(`INSERT INTO integrations (id,owner_id,kind,secret_cipher,enabled,config,updated_at) VALUES (?,'association','governance_model',?,1,?,?)
    ON CONFLICT(owner_id,kind) DO UPDATE SET secret_cipher=CASE WHEN ? IS NULL THEN integrations.secret_cipher ELSE excluded.secret_cipher END,config=excluded.config,updated_at=excluded.updated_at`,
    uid(), cipher || '', JSON.stringify({model:value.model}), now(), cipher);
  await log(p,'governance_model_config','saved','Model connection saved. No API key returned to the browser.');
  return governanceState(p);
}

export interface DocumentUpload { filename:string; title?:string; contentType:string; bytes:Uint8Array; id?:string; active?:boolean; provenance?:Record<string,unknown>; replacesId?:string; expectedHash?:string }
interface ReplacementSnapshot { id:string; sha256:string; status:string; active:number }
async function documentUploadResult(id: string) {
  const stored=(await first('SELECT status,active,error,deleted_at,replaces_id,replaced_by_id FROM governance_documents WHERE id=?',id))!;
  return {id,status:stored.status as string,active:!!stored.active,error:stored.error as string|null,
    deletedAt:stored.deleted_at as string|null,replacesId:stored.replaces_id as string|null,replacedById:stored.replaced_by_id as string|null};
}
/** Originals stay private even when extraction fails; only complete indexed sources can become active. */
export async function storeGovernanceDocument(p: Profile, input: DocumentUpload) {
  requireAdmin(p); const storage = bucket();
  const name = z.string().trim().min(1).max(250).regex(/^[^\u0000-\u001f/\\]+$/).parse(input.filename);
  const title = z.string().trim().max(200).parse(input.title || name);
  if (!input.bytes.length || input.bytes.length > byteLimit) throw new LvrError('document_size_exceeded','Upload a nonempty document no larger than 8 MB.',413);
  if (!/\.(pdf|txt|md|markdown)$/i.test(name)) throw new LvrError('document_type_unsupported','Upload a PDF, TXT, or Markdown document.');
  const id = input.id ? identifier.parse(input.id) : uid();
  const hash = await governanceSha256(input.bytes);
  if (!input.id && !input.replacesId) {
    const duplicate = await first("SELECT id FROM governance_documents WHERE source_hash=? AND deleted_at IS NULL AND status='indexed' ORDER BY created_at LIMIT 1", hash);
    if (duplicate) return documentUploadResult(duplicate.id);
  }
  const prior = await first('SELECT * FROM governance_documents WHERE id=?',id);
  if (prior && prior.source_hash !== hash) throw new LvrError('document_identity_conflict','This document identifier belongs to a different original.',409);
  // A repository import or an upload retry cannot resurrect an explicitly deleted source.
  if (prior && (prior.deleted_at || prior.status !== 'indexing')) return documentUploadResult(id);
  let replacement:ReplacementSnapshot|undefined;
  if (input.replacesId!==undefined || input.expectedHash!==undefined) {
    const replacementInput=z.object({replacesId:identifier,expectedHash:sourceHash}).strict().parse({replacesId:input.replacesId,expectedHash:input.expectedHash});
    if(replacementInput.replacesId===id)throw new LvrError('replacement_identity_invalid','A replacement must have a new document identifier.',409);
    const old=await first('SELECT * FROM governance_documents WHERE id=?',replacementInput.replacesId);
    if(!old)throw new LvrError('document_not_found','The document to replace was not found.',404);
    if(old.deleted_at)throw new LvrError('document_deleted','Restore this document before replacing it.',409);
    if(old.source_hash!==replacementInput.expectedHash)throw new LvrError('document_changed','The selected document changed. Refresh before replacing it.',409);
    if(old.status==='indexing')throw new LvrError('document_indexing','Wait for indexing to finish before replacing this document.',409);
    replacement={id:old.id,sha256:old.source_hash,status:old.status,active:old.active?1:0};
  }
  const count = await first('SELECT COUNT(*) AS n FROM governance_documents WHERE deleted_at IS NULL');
  // One temporary slot allows a full library to replace a file without first removing its evidence.
  if (!prior && Number(count?.n || 0) >= (replacement?51:50)) throw new LvrError('document_library_full','This library supports 50 live source documents. Remove failed uploads before adding more.',409);
  const key = `governance/originals/${id}/${hash}`;
  const media = /\.pdf$/i.test(name) ? 'application/pdf' : /\.(md|markdown)$/i.test(name) ? 'text/markdown' : 'text/plain';
  await storage.put(key,input.bytes,{httpMetadata:{contentType:media}});
  await run(`INSERT INTO governance_documents (id,title,filename,media_type,byte_length,original_key,source_hash,status,active,created_by,created_at,provenance,replaces_id)
    VALUES (?,?,?,?,?,?,?,'indexing',0,?,?,?,?) ON CONFLICT(id) DO NOTHING`,id,title,name,media,input.bytes.length,key,hash,p.userId,now(),JSON.stringify({...input.provenance,declaredContentType:input.contentType.slice(0,200),requestedActive:replacement?!!replacement.active:input.active!==false,
      ...(replacement?{replacement}: {})}),replacement?.id||null);
  await indexGovernanceDocument(id,{...input,filename:name},p.userId,replacement);
  await log(p,'governance_document_import','stored',`${id}; sha256 ${hash}; private original retained.`);
  return documentUploadResult(id);
}

async function indexGovernanceDocument(id: string, input: DocumentUpload, actorId:string, replacement?:ReplacementSnapshot) {
  const storage=bucket();
  try {
    const extracted = await extractGovernanceDocument({id,filename:input.filename,contentType:input.contentType,bytes:input.bytes});
    const extractedKey = `governance/indexed/${id}/${extracted.textHash}.json`;
    await storage.put(extractedKey,JSON.stringify(extracted),{httpMetadata:{contentType:'application/json'}});
    // Index in bounded batches. A source cannot activate while its index is incomplete.
    for(let offset=0;offset<extracted.lines.length;offset+=400) await database().batch(extracted.lines.slice(offset,offset+400).map(line =>
      database().prepare('INSERT INTO governance_lines (id,document_id,line_number,page_number,content) VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING').bind(`${id}:${line.number}`,id,line.number,line.page,line.text)));
    if(replacement) {
      const stamp=now();
      const results=await database().batch([
        database().prepare(`UPDATE governance_documents SET extracted_key=?,text_hash=?,extraction_version=?,status='indexed',page_count=?,line_count=?,error=NULL,active=0
          WHERE id=? AND source_hash=? AND status='indexing' AND deleted_at IS NULL AND replaces_id=?
          AND EXISTS(SELECT 1 FROM governance_documents old WHERE old.id=? AND old.source_hash=? AND old.status=? AND old.active=? AND old.deleted_at IS NULL)`)
          .bind(extractedKey,extracted.textHash,extracted.extractionVersion,extracted.pages,extracted.lines.length,id,extracted.hash,replacement.id,replacement.id,replacement.sha256,replacement.status,replacement.active),
        database().prepare(`UPDATE governance_documents SET deleted_at=?,deleted_by=?,active=0,replaced_by_id=?
          WHERE id=? AND source_hash=? AND status=? AND active=? AND deleted_at IS NULL
          AND EXISTS(SELECT 1 FROM governance_documents replacement WHERE replacement.id=? AND replacement.replaces_id=? AND replacement.status='indexed' AND replacement.deleted_at IS NULL AND replacement.text_hash=?)`)
          .bind(stamp,actorId,id,replacement.id,replacement.sha256,replacement.status,replacement.active,id,replacement.id,extracted.textHash),
        database().prepare(`UPDATE governance_documents SET active=? WHERE id=? AND status='indexed' AND deleted_at IS NULL
          AND EXISTS(SELECT 1 FROM governance_documents old WHERE old.id=? AND old.source_hash=? AND old.deleted_at=? AND old.deleted_by=? AND old.replaced_by_id=?)`)
          .bind(replacement.active,id,replacement.id,replacement.sha256,stamp,actorId,id),
        database().prepare(`${SUPERSEDE_SQL} AND ?=1 AND EXISTS(SELECT 1 FROM governance_documents WHERE id=? AND deleted_at=? AND deleted_by=? AND replaced_by_id=?)`)
          .bind(stamp,replacement.active,replacement.id,stamp,actorId,id),
      ]);
      if(!results[0].meta.changes||!results[1].meta.changes||!results[2].meta.changes)throw new LvrError('replacement_conflict','The original document changed while its replacement was indexing. The original was not retired; refresh and replace it again.',409);
      return;
    }
    const wanted = input.active !== false;
    const results = await database().batch([
      database().prepare(`UPDATE governance_documents SET extracted_key=?,text_hash=?,extraction_version=?,status='indexed',page_count=?,line_count=?,error=NULL,
        active=CASE WHEN ?=1 AND (SELECT COUNT(*) FROM governance_documents WHERE active=1 AND deleted_at IS NULL AND id<>?)<? THEN 1 ELSE 0 END WHERE id=? AND source_hash=? AND status='indexing' AND deleted_at IS NULL`)
        .bind(extractedKey,extracted.textHash,extracted.extractionVersion,extracted.pages,extracted.lines.length,wanted?1:0,id,GOVERNANCE_LIMITS.documents,id,extracted.hash),
      database().prepare(`${SUPERSEDE_SQL} AND EXISTS (SELECT 1 FROM governance_documents WHERE id=? AND active=1 AND deleted_at IS NULL)`).bind(now(),id),
    ]);
    if (!results[0].meta.changes) throw new LvrError('document_index_failed','The document index could not be finalized.',409);
    if (wanted && !(await first('SELECT active FROM governance_documents WHERE id=?',id))?.active)
      await run('UPDATE governance_documents SET error=? WHERE id=? AND deleted_at IS NULL','Indexed but inactive: no more than ten source documents may be active.',id);
  } catch(error) {
    await run("UPDATE governance_documents SET status=?,active=0,error=? WHERE id=? AND status='indexing' AND deleted_at IS NULL",error instanceof GovernanceError && error.code==='document_pdf_encrypted'?'needs_unlocked_copy':'extraction_failed',describeError(error),id);
  }
}

/** Recover a failed index from its verified private original without uploading a duplicate. */
export async function retryGovernanceDocument(p: Profile, input: unknown) {
  requireAdmin(p);
  const {id}=z.object({id:identifier}).strict().parse(input);
  const row=await first('SELECT * FROM governance_documents WHERE id=?',id);
  if(!row)throw new LvrError('document_not_found','The source document was not found.',404);
  if(row.deleted_at)throw new LvrError('document_deleted','Restore this document before retrying it.',409);
  if(row.status==='indexed')return {...await governanceState(p),uploadResult:await documentUploadResult(id)};
  if(!['extraction_failed','needs_unlocked_copy'].includes(row.status)||row.active)
    throw new LvrError('document_indexing','This document cannot be retried while indexing is in progress. Refresh its status before trying again.',409);
  const original=await bucket().get(row.original_key);
  if(!original)throw new LvrError('document_original_missing','The saved original is unavailable. Upload the complete source document again.',409);
  if(!original.size||original.size>byteLimit||original.size!==Number(row.byte_length))
    throw new LvrError('document_original_integrity','The saved original does not match its recorded size. Upload the complete source document again.',409);
  const bytes=new Uint8Array(await new Response(original.body).arrayBuffer());
  if(bytes.length!==Number(row.byte_length)||await governanceSha256(bytes)!==row.source_hash)
    throw new LvrError('document_original_integrity','The saved original does not match its recorded hash. Upload the complete source document again.',409);
  // Only one request owns the retry. Other requests cannot clear or finalize
  // its index, and the document stays inactive until every line is indexed.
  const claimed=await run(`UPDATE governance_documents SET status='indexing',error=NULL WHERE id=? AND source_hash=? AND active=0 AND deleted_at IS NULL AND status IN ('extraction_failed','needs_unlocked_copy')`,id,row.source_hash);
  if(!claimed.meta.changes)throw new LvrError('document_indexing','This document is already being processed. Refresh its status.',409);
  try {
    await run('DELETE FROM governance_lines WHERE document_id=?',id);
    const provenance=json<Record<string,unknown>>(row.provenance,{});
    const replacement=row.replaces_id?z.object({id:identifier,sha256:sourceHash,status:z.string().min(1).max(80),active:z.union([z.literal(0),z.literal(1)])}).strict().parse(provenance.replacement):undefined;
    await indexGovernanceDocument(id,{
      filename:row.filename,bytes,
      contentType:typeof provenance.declaredContentType==='string'?provenance.declaredContentType:row.media_type,
      active:provenance.requestedActive===false||!!provenance.repository?false:true,
    },p.userId,replacement);
    const uploadResult=await documentUploadResult(id);
    await log(p,'governance_document_retry',uploadResult.status,`${id}; saved original verified; no model request.`);
    return {...await governanceState(p),uploadResult};
  } catch(error) {
    await run(`UPDATE governance_documents SET status='extraction_failed',active=0,error=? WHERE id=? AND status='indexing' AND deleted_at IS NULL`,describeError(error),id);
    throw error;
  }
}

/** Reversible removal. The original, source index and published evidence remain private and intact. */
export async function deleteGovernanceDocuments(p:Profile,input:unknown) {
  requireAdmin(p);
  const value=z.object({documents:z.array(z.object({id:identifier,sha256:sourceHash}).strict()).min(1).max(50)
    .refine(documents=>new Set(documents.map(document=>document.id)).size===documents.length,'Select each document only once.'),confirmed:z.literal(true)}).strict().parse(input);
  const requested=JSON.stringify(value.documents);
  const rows=await all(`SELECT * FROM governance_documents WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?))`,requested);
  if(rows.length!==value.documents.length)throw new LvrError('document_not_found','A selected document was not found. Refresh before removing files.',404);
  if(rows.some(row=>row.source_hash!==value.documents.find(document=>document.id===row.id)!.sha256))throw new LvrError('document_changed','A selected document changed. Refresh before removing files.',409);
  if(rows.every(row=>!!row.deleted_at))return governanceState(p);
  if(rows.some(row=>row.deleted_at))throw new LvrError('document_deleted','A selected document has already been removed. Refresh the selection.',409);
  if(rows.some(row=>row.status==='indexing'))throw new LvrError('document_indexing','Wait for indexing to finish before removing these documents.',409);
  const snapshots=JSON.stringify(rows.map(row=>({id:row.id,sha256:row.source_hash,status:row.status,active:row.active?1:0})));
  const stamp=now(),changesSources=rows.some(row=>!!row.active);
  const results=await database().batch([
    database().prepare(`WITH matches AS MATERIALIZED (SELECT COUNT(*) AS n FROM governance_documents expected JOIN json_each(?) snapshot ON expected.id=json_extract(snapshot.value,'$.id')
        WHERE expected.source_hash=json_extract(snapshot.value,'$.sha256') AND expected.status=json_extract(snapshot.value,'$.status')
        AND expected.active=json_extract(snapshot.value,'$.active') AND expected.status<>'indexing' AND expected.deleted_at IS NULL)
      UPDATE governance_documents SET deleted_at=?,deleted_by=?,active=0
      WHERE deleted_at IS NULL AND id IN (SELECT json_extract(value,'$.id') FROM json_each(?)) AND (SELECT n FROM matches)=?`)
      .bind(snapshots,stamp,p.userId,requested,rows.length),
    database().prepare(`${SUPERSEDE_SQL} AND ?=1 AND
      (SELECT COUNT(*) FROM governance_documents WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?)) AND deleted_at=? AND deleted_by=?)=?`)
      .bind(stamp,changesSources?1:0,requested,stamp,p.userId,rows.length),
  ]);
  if(results[0].meta.changes!==rows.length)throw new LvrError('document_changed','A selected document changed while removal was being applied. No files in this selection were removed.',409);
  await log(p,'governance_document_delete','deleted',`${rows.length} documents removed from the live library: ${rows.map(row=>row.id).join(', ')}. Originals and publication evidence retained.`);
  return governanceState(p);
}

/** Restoring a source never silently selects it for a new rule generation. */
export async function restoreGovernanceDocument(p:Profile,input:unknown) {
  requireAdmin(p);const value=z.object({id:identifier,sha256:sourceHash}).strict().parse(input);
  const row=await first('SELECT * FROM governance_documents WHERE id=?',value.id);
  if(!row)throw new LvrError('document_not_found','The removed document was not found.',404);
  if(row.source_hash!==value.sha256)throw new LvrError('document_changed','The removed document changed. Refresh before restoring it.',409);
  if(!row.deleted_at)return governanceState(p);
  if(row.status==='indexing')throw new LvrError('document_indexing','An indexing document cannot be restored. Refresh its status.',409);
  const result=await run(`UPDATE governance_documents SET deleted_at=NULL,deleted_by=NULL,active=0
    WHERE id=? AND source_hash=? AND deleted_at=? AND COALESCE(deleted_by,'')=? AND status=?
    AND (SELECT COUNT(*) FROM governance_documents WHERE deleted_at IS NULL)<50`,value.id,value.sha256,row.deleted_at,row.deleted_by||'',row.status);
  if(!result.meta.changes)throw new LvrError('document_restore_conflict','The document changed or the live library is full. Refresh before restoring it.',409);
  await log(p,'governance_document_restore','restored',`${value.id}; source sha256 ${value.sha256}; restored inactive.`);
  return governanceState(p);
}

export async function setGovernanceDocumentActive(p: Profile,input: unknown) {
  requireAdmin(p); const value = z.object({id:identifier,active:z.boolean()}).strict().parse(input);
  const row = await first('SELECT * FROM governance_documents WHERE id=?',value.id);
  if (!row) throw new LvrError('document_not_found','The source document was not found.',404);
  if(row.deleted_at)throw new LvrError('document_deleted','Restore this document before selecting it for generation.',409);
  if (value.active && row.status!=='indexed') throw new LvrError('document_not_indexed','Only a completely indexed document can be activated. Upload an unlocked, flattened text-based copy.',409);
  if (!!row.active === value.active) return governanceState(p);
  const result = await database().batch([
    database().prepare(`UPDATE governance_documents SET active=? WHERE id=? AND deleted_at IS NULL AND source_hash=? AND status=? AND active=?
      AND (?=0 OR (SELECT COUNT(*) FROM governance_documents WHERE active=1 AND deleted_at IS NULL)<?)`).bind(value.active?1:0,value.id,row.source_hash,row.status,row.active,value.active?1:0,GOVERNANCE_LIMITS.documents),
    database().prepare(`${SUPERSEDE_SQL} AND EXISTS(SELECT 1 FROM governance_documents WHERE id=? AND deleted_at IS NULL AND active=?)`).bind(now(),value.id,value.active?1:0),
  ]);
  if (!result[0].meta.changes) throw new LvrError('document_count_exceeded','Use no more than ten active source documents.',409);
  return governanceState(p);
}

async function loadIndexedDocuments(rows: Row[]): Promise<ExtractedDocument[]> {
  const documents: ExtractedDocument[]=[];
  for(const row of rows) {
    if(row.status!=='indexed'||!row.extracted_key) throw new LvrError('source_not_ready','Every active source must be completely indexed.',409);
    const object = await bucket().get(row.extracted_key);
    if (!object || object.size > 2_000_000) throw new LvrError('source_not_available','An indexed source is missing or exceeds its storage limit.',409);
    const doc = JSON.parse(await object.text()) as ExtractedDocument;
    if(doc.id!==row.id||doc.hash!==row.source_hash||doc.textHash!==row.text_hash||!Array.isArray(doc.lines)||doc.lines.length!==row.line_count||doc.text!==doc.lines.map(l=>l.text).join('\n')||await governanceSha256(doc.text)!==row.text_hash)
      throw new LvrError('source_integrity_failed','The indexed source does not match its recorded hash.',409);
    documents.push(doc);
  }
  return documents;
}

export async function startGovernanceGeneration(p: Profile) {
  requireAdmin(p);
  if(await first(`SELECT id FROM governance_jobs WHERE status IN ${RUNNING_JOB_STATES} LIMIT 1`)) return governanceState(p);
  const config = await modelSettings(); if(!config.configured) throw new LvrError('model_key_required','Add a model API key in document processing settings before generating rules.',409);
  const sources = await all('SELECT * FROM governance_documents WHERE deleted_at IS NULL ORDER BY id');
  const readiness = generationReadiness(sources, config.configured);
  if (!readiness.ready) throw new LvrError(readiness.code, readiness.message, 409);
  const rows = sources.filter(document => !!document.active); const documents = await loadIndexedDocuments(rows); const chunks = chunkGovernanceDocuments(documents);
  const base = await basePolicy(); const active = await activePublication(); const manifest = await sourceManifestHash(documents); const stamp = now();
  const baseHash = await governanceSha256(JSON.stringify(base.policy));
  const latest = await first('SELECT id,status,manifest_hash,base_policy_hash,model,expected_version FROM governance_jobs ORDER BY created_at DESC,rowid DESC LIMIT 1');
  if (latest && latest.manifest_hash===manifest && latest.base_policy_hash===baseHash && latest.model===config.model
    && ['ready','blocked','published','failed'].includes(latest.status)
    && (Number(latest.expected_version)===Number(active?.version||0) || latest.status==='published' && active?.job_id===latest.id)) return governanceState(p);
  const recent = await first("SELECT COUNT(*) AS n FROM governance_jobs WHERE created_at>=?",new Date(Date.now()-86400_000).toISOString());
  if(Number(recent?.n||0)>=20) throw new LvrError('generation_limit','Twenty document-generation runs are allowed per day. Reopen an existing run to resume it.',429);
  await database().batch([
    database().prepare("UPDATE governance_jobs SET status='superseded',updated_at=? WHERE status IN ('ready','blocked','failed')").bind(stamp),
    database().prepare(`INSERT INTO governance_jobs (id,created_by,status,stage,document_ids,manifest_hash,base_policy,base_policy_hash,expected_version,model,chunk_count,created_at,updated_at)
      SELECT ?,?,'generating','extracting_requirements',?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM governance_jobs WHERE status IN ${RUNNING_JOB_STATES})`)
      .bind(uid(),p.userId,JSON.stringify(rows.map(r=>r.id)),manifest,JSON.stringify(base.policy),baseHash,Number(active?.version||0),config.model,chunks.length,stamp,stamp),
  ]);
  await log(p,'governance_generation','started',`${documents.length} active sources; ${chunks.length} saved processing steps.`);
  return governanceState(p);
}

/** Internal launch step: entitlement comes from a verified provider, never model prose.
 * Existing extraction/audit evidence is reused when only the derived configuration changes.
 */
export async function prepareGovernanceForLaunch(p: Profile, policy: FeedPolicy) {
  requireAdmin(p);
  const rows=await activeDocuments(), manifest=await manifestHash(rows), config=await modelSettings();
  const normalized=resolvePolicy(policy), baseHash=await governanceSha256(JSON.stringify(normalized));
  const prior=await basePolicy(), active=await activePublication(), stamp=now();
  if (await governanceSha256(JSON.stringify(prior.policy))!==baseHash) {
    await run("INSERT INTO policies (id,data,updated_by,updated_at) VALUES ('association',?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_by=excluded.updated_by,updated_at=excluded.updated_at",JSON.stringify(normalized),p.userId,stamp);
  }
  const job=await first('SELECT * FROM governance_jobs WHERE manifest_hash=? AND model=? ORDER BY created_at DESC,rowid DESC LIMIT 1',manifest,config.model);
  if (job && job.status!=='published' && !['superseded','failed'].includes(job.status)) {
    if (job.base_policy_hash!==baseHash || Number(job.expected_version)!==Number(active?.version||0)) {
      const compiled=['ready','blocked'].includes(job.status);
      await run("UPDATE governance_jobs SET base_policy=?,base_policy_hash=?,expected_version=?,status=?,stage=?,compilation=NULL,updated_at=? WHERE id=? AND status=? AND (lease_until IS NULL OR lease_until<?)",JSON.stringify(normalized),baseHash,Number(active?.version||0),compiled?'compiling':job.status,compiled?'validating_controls':job.stage,stamp,job.id,job.status,stamp);
    }
    return governanceState(p);
  }
  if (job?.audit && Number(job.next_chunk)===Number(job.chunk_count)) {
    if(job.status==='published' && job.base_policy_hash===baseHash && active?.job_id===job.id)return governanceState(p);
    const id=uid();
    await run("INSERT INTO governance_jobs (id,created_by,status,stage,document_ids,manifest_hash,base_policy,base_policy_hash,expected_version,model,next_chunk,chunk_count,candidates,coverage,audit,response_ids,created_at,updated_at) SELECT ?,?,'compiling','validating_controls',?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM governance_jobs WHERE status IN ('generating','auditing','compiling'))",id,p.userId,job.document_ids,manifest,JSON.stringify(normalized),baseHash,Number(active?.version||0),config.model,job.next_chunk,job.chunk_count,job.candidates,job.coverage,job.audit,job.response_ids,stamp,stamp);
    return governanceState(p);
  }
  return startGovernanceGeneration(p);
}

export async function retryGovernanceGeneration(p: Profile, jobId: string) {
  requireAdmin(p);identifier.parse(jobId);
  const job=await first("SELECT * FROM governance_jobs WHERE id=? AND status='failed'",jobId);
  if(!job)return governanceState(p);
  if(await manifestHash(await activeDocuments())!==job.manifest_hash) return startGovernanceGeneration(p);
  const pending=pendingResponse(job.pending_response);
  const status=pending?.stage || (job.audit?'compiling':Number(job.next_chunk)>=Number(job.chunk_count)?'auditing':'generating');
  await run("UPDATE governance_jobs SET status=?,attempts=0,error=NULL,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND status='failed'",status,now(),jobId);
  return governanceState(p);
}

export async function advanceGovernanceGeneration(p: Profile,input: unknown) {
  requireAdmin(p); const {jobId} = z.object({jobId:identifier}).strict().parse(input);
  let job = await first('SELECT * FROM governance_jobs WHERE id=?',jobId);
  if(!job) throw new LvrError('generation_not_found','The document generation was not found.',404);
  if(!['generating','auditing','compiling'].includes(job.status)) return governanceState(p);
  const lease=uid(),stamp=now();
  // A lease covers one short submission/retrieval, never the model's entire runtime.
  // Polling the same persisted response must not consume another generation attempt.
  const locked = await run(`UPDATE governance_jobs SET lease_token=?,lease_until=?,updated_at=? WHERE id=? AND status IN ${RUNNING_JOB_STATES} AND (lease_until IS NULL OR lease_until<?) AND (attempts<3 OR pending_response IS NOT NULL)`,lease,new Date(Date.now()+45_000).toISOString(),stamp,jobId,stamp);
  if(!locked.meta.changes) {
    await run(`UPDATE governance_jobs SET status='failed',error='Processing stopped after repeated interrupted steps. Generate a new bundle to retry.',lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND status IN ${RUNNING_JOB_STATES} AND attempts>=3 AND pending_response IS NULL AND (lease_until IS NULL OR lease_until<?)`,stamp,jobId,stamp);
    return governanceState(p);
  }
  job = (await first('SELECT * FROM governance_jobs WHERE id=?',jobId))!;
  let pending: PendingResponse | null = null;
  try {
    pending = pendingResponse(job.pending_response);
    if (pending && (pending.stage !== job.status || pending.chunk !== Number(job.next_chunk))) {
      throw new LvrError('generation_checkpoint_invalid', 'The saved processing request does not match the current document step.', 409);
    }
    const rows=await activeDocuments();
    if(await manifestHash(rows)!==job.manifest_hash) throw new LvrError('source_changed','Active source documents changed. Generate a new bundle.',409);
    const documents=await loadIndexedDocuments(rows),chunks=chunkGovernanceDocuments(documents);
    const candidates=parsed<GovernanceCandidate[]>(job.candidates),coverage=parsed<GovernanceCoverage[]>(job.coverage),responses=parsed<string[]>(job.response_ids);
    let status=job.status,stage=job.stage,next=Number(job.next_chunk),audit=job.audit,compilation=job.compilation;
    const savePending = async (step: Extract<ModelStep<unknown>, {state:'pending'}>) => {
      const checkpoint: PendingResponse = {
        responseId: step.responseId, providerStatus: step.providerStatus,
        startedAt: pending?.startedAt || stamp, stage: job.status as 'generating'|'auditing',
        chunk: next, pollErrors: 0,
      };
      pendingResponseSchema.parse(checkpoint);
      await run(`UPDATE governance_jobs SET pending_response=?,lease_token=NULL,lease_until=NULL,error=NULL,updated_at=? WHERE id=? AND lease_token=? AND status IN ${RUNNING_JOB_STATES}`,
        JSON.stringify(checkpoint),now(),jobId,lease);
      return governanceState(p);
    };
    // Loading source objects yields control. A concurrent document edit may already
    // have superseded this job; do not submit or retrieve work after losing ownership.
    const owned=await run(`UPDATE governance_jobs SET attempts=attempts+? WHERE id=? AND lease_token=? AND status IN ${RUNNING_JOB_STATES}`,pending?0:1,jobId,lease);
    if (!owned.meta.changes) return governanceState(p);
    if (!pending) job.attempts = Number(job.attempts) + 1;
    if(job.status==='generating') {
      const config=await modelSettings(); if(!config.row?.secret_cipher) throw new LvrError('model_key_required','The document model API key is missing.',409);
      const chunk=chunks[next]; if(!chunk) throw new LvrError('generation_checkpoint_invalid','The saved document step is invalid.',409);
      const step=await advanceGovernanceChunk({apiKey:await integrationSecret(config.row),model:job.model,chunk,responseId:pending?.responseId});
      if (step.state === 'pending') return await savePending(step);
      const generated=step.value;
      candidates.push(...generated.rules);coverage.push(...generated.coverage);responses.push(generated.responseId);next++;
      if(candidates.length>GOVERNANCE_LIMITS.rules) throw new LvrError('rule_limit_exceeded','The document set generates more than 300 rules. Use a smaller approved source set.',409);
      if(next===chunks.length){status='auditing';stage='checking_sources_and_coverage';}
    } else if(job.status==='auditing') {
      const config=await modelSettings(); if(!config.row?.secret_cipher) throw new LvrError('model_key_required','The document model API key is missing.',409);
      const step=await advanceGovernanceAudit({apiKey:await integrationSecret(config.row),model:job.model,documents,candidates,coverage,responseId:pending?.responseId});
      if (step.state === 'pending') return await savePending(step);
      const audited=step.value;
      audit=JSON.stringify(audited);responses.push(audited.responseId);status='compiling';stage='validating_controls';
    } else {
      const result=await validateAndCompileGovernance({basePolicy:parsed<FeedPolicy>(job.base_policy),documents,candidates,coverage,audit:parsed<GovernanceAudit>(audit)});
      compilation=JSON.stringify(result);status=result.publishable?'ready':'blocked';stage=result.publishable?'ready_for_review':'review_blockers';
    }
    const candidateJson=JSON.stringify(candidates),coverageJson=JSON.stringify(coverage),responseJson=JSON.stringify(responses);
    checkArtifactSize(candidateJson,coverageJson,audit,compilation,responseJson,job.base_policy,job.document_ids);
    // A source change supersedes the job and clears this lease. Its late response cannot commit.
    await run(`UPDATE governance_jobs SET status=?,stage=?,next_chunk=?,candidates=?,coverage=?,audit=?,compilation=?,response_ids=?,pending_response=NULL,attempts=0,lease_token=NULL,lease_until=NULL,error=NULL,updated_at=? WHERE id=? AND lease_token=? AND status IN ${RUNNING_JOB_STATES}`,
      status,stage,next,candidateJson,coverageJson,audit,compilation,responseJson,now(),jobId,lease);
  } catch(error) {
    // An expired provider checkpoint restarts only this unfinished section. A transient
    // retrieval failure retains its response ID; it must never submit duplicate work.
    const expired=error instanceof GovernanceError && error.code==='model_response_expired';
    if (expired) pending=null;
    if (pending) pending.pollErrors++;
    const retry=error instanceof GovernanceError && error.retryable && (pending ? pending.pollErrors<3 : Number(job.attempts)<3);
    await run(`UPDATE governance_jobs SET status=CASE WHEN ?=1 THEN status ELSE 'failed' END,error=?,pending_response=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_token=? AND status IN ${RUNNING_JOB_STATES}`,
      retry?1:0,describeError(error),pending?JSON.stringify(pending):null,now(),jobId,lease);
  }
  return governanceState(p);
}

export async function publishGovernance(p: Profile,input: unknown, journeyGuard?: { lease: string; inputHash: string }) {
  requireAdmin(p); const v=z.object({bundleId:identifier,expectedActiveVersion:z.number().int().nonnegative(),manifestHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(input);
  const job=await first('SELECT * FROM governance_jobs WHERE id=?',v.bundleId);
  if(!job) throw new LvrError('bundle_not_found','The rule bundle was not found.',404);
  if(job.status==='published') {
    if((await activePublication())?.job_id!==job.id)throw new LvrError('bundle_superseded','This bundle is no longer the active publication.',409);
    return governanceState(p);
  }
  if(job.status!=='ready'||job.manifest_hash!==v.manifestHash||job.expected_version!==v.expectedActiveVersion) throw new LvrError('bundle_not_ready','Generate and review the current rule bundle before publishing.',409);
  const base=await basePolicy();
  if(await governanceSha256(JSON.stringify(base.policy))!==job.base_policy_hash) throw new LvrError('base_policy_changed','The feed controls changed after generation. Regenerate before publishing.',409);
  const rows=await activeDocuments(),documents=await loadIndexedDocuments(rows);
  if(await sourceManifestHash(documents)!==v.manifestHash) throw new LvrError('source_changed','The active source set changed. Generate a new rule bundle.',409);
  const result=await validateAndCompileGovernance({basePolicy:base.policy,documents,candidates:parsed<GovernanceCandidate[]>(job.candidates),coverage:parsed<GovernanceCoverage[]>(job.coverage),audit:parsed<GovernanceAudit>(job.audit)});
  if(!result.publishable) throw new LvrError('bundle_blocked','Resolve the document or implementation blockers before publishing.',409);
  const version=v.expectedActiveVersion+1,id=uid(),stamp=now();
  const manifest=rows.map(r=>({id:r.id,name:r.title,filename:r.filename,sha256:r.source_hash,textHash:r.text_hash,pages:r.page_count,provenance:json(r.provenance,{})}));
  const bundleHash=await governanceSha256(JSON.stringify({version,manifestHash:v.manifestHash,policy:result.policy,rules:result.rules,compiler:GOVERNANCE_COMPILER_VERSION}));
  const manifestJson=JSON.stringify(manifest),policyJson=JSON.stringify(result.policy),rulesJson=JSON.stringify(result.rules),validationJson=JSON.stringify({compiler:GOVERNANCE_COMPILER_VERSION,schema:GOVERNANCE_SCHEMA_VERSION,warnings:result.warnings,audit:parsed(job.audit),model:job.model,responseIds:parsed(job.response_ids)});
  checkArtifactSize(manifestJson,policyJson,rulesJson,result.termsText,validationJson);
  // Pause, replacement, and lease expiry must be checked inside the publication transaction.
  const journeyPredicate=journeyGuard ? " AND EXISTS(SELECT 1 FROM association_journeys WHERE id='association' AND generation_id=? AND lease_token=? AND input_hash=? AND paused=0 AND lease_until>=?)" : '';
  const journeyBindings=journeyGuard ? [job.id,journeyGuard.lease,journeyGuard.inputHash,stamp] : [];
  const inserted=await database().batch([
    database().prepare(`INSERT INTO governance_publications (id,version,job_id,source_manifest,manifest_hash,bundle_hash,policy,rules,terms_text,validation,published_by,published_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM governance_jobs WHERE id=? AND status='ready' AND manifest_hash=?)
      AND COALESCE((SELECT version FROM governance_active WHERE id='association'),0)=? AND COALESCE((SELECT data FROM policies WHERE id='association'),'')=?${journeyPredicate}`)
      .bind(id,version,job.id,manifestJson,v.manifestHash,bundleHash,policyJson,rulesJson,result.termsText,validationJson,p.userId,stamp,job.id,v.manifestHash,v.expectedActiveVersion,base.raw,...journeyBindings),
    database().prepare(`INSERT INTO governance_active (id,publication_id,version) SELECT 'association',id,version FROM governance_publications WHERE id=?
      ON CONFLICT(id) DO UPDATE SET publication_id=excluded.publication_id,version=excluded.version`).bind(id),
    database().prepare("UPDATE governance_jobs SET status='published',stage='published',updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM governance_publications WHERE id=?)").bind(stamp,job.id,id),
  ]);
  if(!inserted[0].meta.changes) throw new LvrError('publication_conflict','The source set or active policy changed while publishing. Refresh and regenerate.',409);
  await log(p,'governance_publish','published',`Version ${version}; bundle sha256 ${bundleHash}.`);
  return governanceState(p);
}

function projectRules(rules:CompiledGovernanceRule[],rows:Row[]) {
  return rules.map(rule=>({...rule,sources:rule.sources.map(source=>({ ...source,name:rows.find(r=>r.id===source.documentId)?.title||source.documentId }))}));
}
export async function governanceState(p:Profile) {
  requireAdmin(p);
  const [allDocuments,job,published,config]=await Promise.all([all('SELECT * FROM governance_documents ORDER BY created_at DESC'),first('SELECT * FROM governance_jobs ORDER BY created_at DESC,rowid DESC LIMIT 1'),activePublication(),modelSettings()]);
  const documents=allDocuments.filter(document=>!document.deleted_at),deletedDocuments=allDocuments.filter(document=>!!document.deleted_at)
    .sort((a,b)=>String(b.deleted_at).localeCompare(String(a.deleted_at))||String(a.id).localeCompare(String(b.id)));
  const compilation=job && ['ready','blocked'].includes(job.status)?json<GovernanceCompilation|null>(job.compilation,null):null;
  const currentManifest=await manifestHash(documents.filter(r=>r.active));
  const currentBase=await basePolicy();
  const draftCurrent=!!job && currentManifest===job.manifest_hash && Number(published?.version||0)===job.expected_version && await governanceSha256(JSON.stringify(currentBase.policy))===job.base_policy_hash;
  const rules=published?parsed<CompiledGovernanceRule[]>(published.rules):[];
  const readiness=generationReadiness(documents,config.configured);
  const pending=job?pendingResponse(job.pending_response):null;
  const projectDocument=(r:Row)=>({id:r.id,name:r.filename,title:r.title,mimeType:r.media_type,status:r.status,active:!!r.active,createdAt:r.created_at,pages:r.page_count,lineCount:r.line_count,error:r.error||undefined,sha256:r.source_hash,provenance:json(r.provenance,{}),
    deletedAt:r.deleted_at as string|null,deletedBy:r.deleted_by as string|null,replacesId:r.replaces_id as string|null,replacedById:r.replaced_by_id as string|null,
    canDelete:!r.deleted_at&&r.status!=='indexing',canReplace:!r.deleted_at&&r.status!=='indexing'});
  return {
    documents:documents.map(projectDocument),deletedDocuments:deletedDocuments.map(projectDocument),
    generation:job?{status:job.status,jobId:job.id,stage:job.stage,updatedAt:job.updated_at as string,
      startedAt:job.created_at as string,stepStartedAt:pending?.startedAt,providerStatus:pending?.providerStatus,
      waitingForResponse:!!pending,attempts:Number(job.attempts),retryAfterMs:job.error?5_000:3_000,
      completed:job.next_chunk+(job.status==='compiling'?1:['ready','blocked','published'].includes(job.status)?2:0),total:job.chunk_count+2,canAdvance:['generating','auditing','compiling'].includes(job.status),error:job.error||undefined}:{status:'idle'},
    draftBundle:compilation?{id:job!.id,version:job!.expected_version+1,expectedActiveVersion:job!.expected_version,manifestHash:job!.manifest_hash,rules:projectRules(compilation.rules,allDocuments),blockers:[...compilation.blockers.map(i=>i.message),...(!draftCurrent?['The active policy or sources changed. Generate a new bundle.']:[])],warnings:compilation.warnings.map(i=>i.message)}:null,
    publishedBundle:published?{id:published.id,version:published.version,publishedAt:published.published_at,ruleCount:rules.length,serverRuleCount:rules.filter(r=>r.enforcement==='server'||r.enforcement==='renderer').length,instructionRuleCount:rules.filter(r=>r.enforcement==='instruction').length}:null,
    modelConfig:{configured:config.configured,model:config.model,defaultModel:DEFAULT_GOVERNANCE_MODEL,updatedAt:(config.row?.updated_at as string|null)||null},
    generationReadiness:readiness,
    capabilities:{canUpload:!!env.BUCKET && documents.length<50,canGenerate:readiness.ready,canPublish:!!compilation?.publishable && draftCurrent && job?.status==='ready'},
    repositorySources:{available:3,pending:['repo-lvr-dla-2026','repo-glvar-data-2020','repo-trestle-managers-v3'].some(id=>!allDocuments.some(d=>d.id===id && (!!d.deleted_at||d.status!=='indexing')))},
  };
}

export async function readGovernanceSource(p:Profile,id:string,format:string) {
  requireAdmin(p);identifier.parse(id);
  const row=await first('SELECT * FROM governance_documents WHERE id=?',id);
  if(!row)throw new LvrError('document_not_found','The source document was not found.',404);
  if(format==='original') {
    const object=await bucket().get(row.original_key);
    if(!object)throw new LvrError('document_not_found','The private original is unavailable.',404);
    return {body:object.body,filename:row.filename,type:row.media_type};
  }
  if(format!=='source')throw new LvrError('invalid_format','Choose original or source.');
  const [document]=await loadIndexedDocuments([row]);
  const text=[row.title,`SHA-256: ${row.source_hash}`,`Canonical extracted lines; page numbers refer to the original PDF.`,...document.lines.map(l=>`[${l.page?`page ${l.page}, `:''}line ${l.number}] ${l.text}`)].join('\n');
  return {body:text,filename:`${row.filename}.source.txt`,type:'text/plain; charset=utf-8'};
}

async function requireGovernanceReader(p:Profile) {
  if(p.role==='admin')return;
  if(p.membershipStatus==='active'){await requireMember(p);return;}
  const relation=await first("SELECT p.* FROM relationships r JOIN profiles p ON p.user_id=r.agent_id WHERE r.client_id=? AND r.status='active'",p.userId);
  if(!relation)throw new LvrError('governance_access_required','Connect with a verified member before accessing association terms.',403);
  await requireMember(await profileFor({userId:relation.user_id,email:relation.email,displayName:relation.display_name,fullName:relation.display_name}));
}
export async function publishedGovernance(p:Profile) {
  await requireGovernanceReader(p);const publication=await activePublication();
  if(!publication)throw new LvrError('governance_unpublished','The association has not published a document-derived rule bundle.',404);
  return {version:publication.version,bundleHash:publication.bundle_hash,sourceManifestHash:publication.manifest_hash,publishedAt:publication.published_at,policy:parsed<FeedPolicy>(publication.policy),rules:parsed<CompiledGovernanceRule[]>(publication.rules),sources:parsed<unknown[]>(publication.source_manifest),termsText:publication.terms_text,
    enforcement:{server:'The LVR server applies supported access and feed controls.',renderer:'The LVR listing renderer preserves required display fields.',instruction:'AI instructions require the host to apply them; this payload cannot override the host system prompt.'}};
}
