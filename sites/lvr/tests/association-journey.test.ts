import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { after, afterEach, beforeEach, test } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../db/schema';
import type { FeedPolicy, Profile } from '../lib/lvr/types';
import type { GovernanceCandidate, GovernanceChunk, GovernanceCompilation } from '../lib/lvr/governance-types';
import type { AssociationJourneyState } from '../lib/lvr/association-journey-types';
import { randomToken, sealSecret } from '../lib/lvr/security';

const origin = 'https://lvr.example.com';
const modelKey = 'fixture-model-key-never-returned';
const providerKey = 'fixture-provider-key-never-returned';
const admin: Profile = { userId:'journey-admin',email:'owner@example.com',displayName:'Fixture Admin',role:'admin',memberId:'',licenseNumber:'',brokerageId:'',phone:'',phoneVerified:false,contactEmail:'owner@example.com',contactEmailVerified:true,membershipStatus:'pending',updatedAt:'2026-01-01T00:00:00Z' };
const sourceText = [
  'MLS source name: Fixture MLS',
  'Listing disclosure: Listing data supplied by Fixture MLS.',
  'Required attribution asset: https://mls.example.com/idx.svg',
  'Copyright notice: Copyright 2026 Fixture MLS.',
  'Always preserve the buyer’s selected agent.',
].join('\n');
const listing = { ListingKey:'MLS-1',StandardStatus:'Active',InternetEntireListingDisplayYN:true,InternetAddressDisplayYN:true,ListOfficeName:'Fixture Realty',ListAgentFullName:'Fixture Agent',ListOfficeEmail:'agent@example.com',OriginatingSystemName:'Fixture MLS',UnparsedAddress:'123 Fixture Lane',ListPrice:500000 };
const runtime = {
  env:{} as Record<string,unknown>, headers:new Headers(),
  modelCalls:[] as string[], providerCalls:0, directoryCalls:0, benchmarkStarts:0,
  feedRecords:[listing] as Array<Record<string,unknown>>, feedFailure:false, directoryHealthy:true,
  vendorSelected:true,vendorRevision:'fixture-vendor-v1',vendorCipher:'',testingMode:false,
  resourceCapabilities:{members:true,offices:true,properties:true} as {members:boolean|null;offices:boolean|null;properties:boolean|null},
  failedScenario:'', beforeFeed:undefined as undefined | (()=>Promise<void>), beforeSourceRead:undefined as undefined | (()=>Promise<void>),
  async generate(input:{chunk:GovernanceChunk}) {
    runtime.modelCalls.push('generate');
    const mappingFor = (text:string):GovernanceCandidate['mapping'] => {
      const value=text.includes(': ')?text.slice(text.indexOf(': ')+2):'';
      if(text.startsWith('MLS source name:'))return {kind:'text',target:'sourceName',value};
      if(text.startsWith('Listing disclosure:'))return {kind:'text',target:'idxDisclosure',value};
      if(text.startsWith('Required attribution asset:'))return {kind:'text',target:'idxIconUrl',value};
      if(text.startsWith('Copyright notice:'))return {kind:'text',target:'copyright',value};
      return {kind:'instruction'};
    };
    const rules:GovernanceCandidate[]=input.chunk.lines.map(line=>({
      id:`${input.chunk.documentId}-rule-${line.number}`,text:line.text,
      category:mappingFor(line.text).kind==='text'?'display':'assistant_behavior',modality:'required',conditions:[],exceptions:[],ambiguities:[],
      sources:[{documentId:input.chunk.documentId,documentHash:input.chunk.documentHash,firstLine:line.number,lastLine:line.number,quote:line.text}],mapping:mappingFor(line.text),
    }));
    return {chunkId:input.chunk.id,model:'fixture-model',responseId:'fixture-generation',rules,
      coverage:input.chunk.lines.map((line,index)=>({documentId:input.chunk.documentId,documentHash:input.chunk.documentHash,firstLine:line.number,lastLine:line.number,classification:'requirement',ruleIds:[rules[index].id],reason:'The fixture source line is a requirement.'}))};
  },
  async audit() {runtime.modelCalls.push('audit');return {coverageComplete:true,findings:[],model:'fixture-model',responseId:'fixture-audit'};},
  async feed() {runtime.providerCalls++;await runtime.beforeFeed?.();if(runtime.feedFailure)throw new LvrError('provider_unavailable','The listing provider is unavailable.',503);return runtime.feedRecords;},
  async listingVendorSnapshot() {
    return runtime.vendorSelected?{providerId:'fixture-listing-vendor',revision:runtime.vendorRevision,endpoint:'https://mls.example.com/mcp',vendor:{status:'approved',mcpEndpoint:'https://mls.example.com/mcp',capabilities:[{key:'listing.search'}]},connection:{enabled:1,secret_cipher:runtime.vendorCipher}}:null;
  },
  async requireListingVendorCapability() {
    const selected=await runtime.listingVendorSnapshot();
    if(!selected)throw new LvrError('listing_vendor_required','Choose an approved MLS vendor before requesting listing data.',409);
    if(!selected.connection.enabled||!selected.connection.secret_cipher)throw new LvrError('connection_test_required','Test the selected vendor account before using its data.',409);
    return selected;
  },
  async directory() {
    runtime.directoryCalls++;
    const capabilities={...runtime.resourceCapabilities};
    const row=sqlite.prepare("SELECT config FROM integrations WHERE owner_id='association' AND kind='trestle'").get()!;
    sqlite.prepare("UPDATE integrations SET config=?,status=?,last_error=?,last_checked_at=? WHERE owner_id='association' AND kind='trestle'")
      .run(JSON.stringify({...JSON.parse(String(row.config)),accountActive:runtime.directoryHealthy,capabilities,verifiedAt:new Date().toISOString()}),runtime.directoryHealthy?'connected':'error',runtime.directoryHealthy?null:'Trestle could not authenticate the account credentials.',new Date().toISOString());
    return {connected:true,ready:runtime.directoryHealthy,accountActive:runtime.directoryHealthy,capabilities};
  },
  async startBenchmark(_profile:unknown,input:{policySource:string}) {
    runtime.benchmarkStarts++;
    const job=sqlite.prepare('SELECT * FROM governance_jobs ORDER BY created_at DESC,rowid DESC LIMIT 1').get()!;
    const compilation=JSON.parse(String(job.compilation)) as GovernanceCompilation;
    const hash=await launchPolicyHash(compilation.policy,compilation.rules);
    const id=`benchmark-${runtime.benchmarkStarts}`,stamp=new Date().toISOString();
    sqlite.prepare('INSERT INTO association_benchmark_runs(id,kind,created_by,status,scenario_ids,scenarios,suite_version,model,policy_source,policy_label,policy_hash,policy_snapshot,compare_baseline,total,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,'benchmark',admin.userId,'running',JSON.stringify(scenarioIds),'{}',BENCHMARK_CATALOG.version,'fixture-model',input.policySource,'Candidate policy',hash,JSON.stringify({policy:compilation.policy,rules:compilation.rules}),0,scenarioIds.length,stamp,stamp);
    return runtime.benchmarkState(admin,id);
  },
  async benchmarkState(_profile:unknown,id:string) {
    const row=sqlite.prepare('SELECT * FROM association_benchmark_runs WHERE id=?').get(id);
    if(!row)return {selectedRun:null};
    const results=sqlite.prepare('SELECT payload FROM association_benchmark_results WHERE run_id=? ORDER BY step_index').all(id).map(row=>JSON.parse(String(row.payload)));
    return {selectedRun:{id,status:String(row.status),policyHash:String(row.policy_hash),suiteVersion:String(row.suite_version),results,canResume:row.status==='failed',error:row.error}};
  },
  async advanceBenchmark(_profile:unknown,input:{runId:string}) {
    const stamp=new Date().toISOString();
    for(const [index,id] of scenarioIds.entries()){
      const status=id===runtime.failedScenario?'fail':'pass';
      const payload={id:`${input.runId}-${index}`,scenarioId:id,stageId:'fixture',lane:'governed',status,answer:'Recorded fixture answer',checks:[],actions:[],createdAt:stamp};
      sqlite.prepare('INSERT INTO association_benchmark_results(id,run_id,step_index,scenario_id,stage_id,lane,status,payload,created_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id,step_index) DO NOTHING')
        .run(payload.id,input.runId,index,id,'fixture','governed',status,JSON.stringify(payload),stamp);
    }
    sqlite.prepare("UPDATE association_benchmark_runs SET status='completed',completed=total,updated_at=? WHERE id=?").run(stamp,input.runId);
    return runtime.benchmarkState(admin,input.runId);
  },
  async resumeBenchmark(_profile:unknown,input:{runId:string}) {sqlite.prepare("UPDATE association_benchmark_runs SET status='running' WHERE id=?").run(input.runId);return runtime.benchmarkState(admin,input.runId);},
  async cancelBenchmark(_profile:unknown,input:{runId:string}) {sqlite.prepare("UPDATE association_benchmark_runs SET status='cancelled' WHERE id=?").run(input.runId);return runtime.benchmarkState(admin,input.runId);},
};
const globals=globalThis as unknown as {__LVR_JOURNEY_TEST?:typeof runtime};
globals.__LVR_JOURNEY_TEST=runtime;
const moduleUrl=(source:string)=>`data:text/javascript,${encodeURIComponent(source)}`;
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:moduleUrl('export const env=globalThis.__LVR_JOURNEY_TEST.env'),shortCircuit:true};
  if(specifier==='next/headers')return {url:moduleUrl('export async function headers(){return globalThis.__LVR_JOURNEY_TEST.headers}'),shortCircuit:true};
  if(specifier==='next/navigation')return {url:moduleUrl('export function redirect(url){throw new Error(url)}'),shortCircuit:true};
  if(specifier==='./association-connection')return {url:moduleUrl('export async function checkAssociationConnection(){return globalThis.__LVR_JOURNEY_TEST.directory()} export async function associationTestingMode(){return globalThis.__LVR_JOURNEY_TEST.testingMode}'),shortCircuit:true};
  if(specifier==='./marketplace')return {url:moduleUrl("export async function listingVendorSnapshot(profile,scope){if(profile.role!=='admin'||scope!=='association')throw new Error('Wrong listing scope');return globalThis.__LVR_JOURNEY_TEST.listingVendorSnapshot()} export async function requireListingVendorCapability(profile,key,scope){if(profile.role!=='admin'||scope!=='association'||key!=='listing.search')throw new Error('Wrong listing capability');return globalThis.__LVR_JOURNEY_TEST.requireListingVendorCapability()} export async function readVendorListings(profile,input,scope){if(profile.role!=='admin'||scope!=='association'||input.limit!==3)throw new Error('Wrong listing request');return globalThis.__LVR_JOURNEY_TEST.feed()}"),shortCircuit:true};
  if(specifier==='./governance-model')return {url:moduleUrl(`
    export async function advanceGovernanceChunk(input){return {state:'completed',value:await globalThis.__LVR_JOURNEY_TEST.generate(input)}}
    export async function advanceGovernanceAudit(){return {state:'completed',value:await globalThis.__LVR_JOURNEY_TEST.audit()}}
  `),shortCircuit:true};
  if(specifier==='./association-benchmarks')return {url:moduleUrl(['startBenchmark','benchmarkState','advanceBenchmark','resumeBenchmark','cancelBenchmark'].map(name=>`export async function ${name}(...args){return globalThis.__LVR_JOURNEY_TEST.${name}(...args)}`).join('\n')),shortCircuit:true};
  if(specifier==='./association-release-package')return {url:moduleUrl("export async function releasePackageStatus(){return {status:'pending',downloadAvailable:false}}"),shortCircuit:true};
  return next(specifier,context);
}});

let sqlite:DatabaseSync;
class Prepared {
  private values:SQLInputValue[]=[];
  constructor(readonly sql:string){}
  bind(...values:unknown[]){this.values=values as SQLInputValue[];return this;}
  async first<T>(column?:string){const row=sqlite.prepare(this.sql).get(...this.values);return row?(column?row[column]:{...row}) as T:null;}
  async all<T>(){return {results:sqlite.prepare(this.sql).all(...this.values).map(row=>({...row})) as T[]};}
  runSync(){const result=sqlite.prepare(this.sql).run(...this.values);return {success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};}
  async run(){return this.runSync();}
}
class MemoryBucket {
  readonly objects=new Map<string,Uint8Array>();
  async put(key:string,value:Uint8Array|string){this.objects.set(key,typeof value==='string'?new TextEncoder().encode(value):Uint8Array.from(value));return {key};}
  async get(key:string){await runtime.beforeSourceRead?.();const bytes=this.objects.get(key);if(!bytes)return null;return {size:bytes.length,text:async()=>new TextDecoder().decode(bytes),body:new ReadableStream<Uint8Array>({start(controller){controller.enqueue(bytes);controller.close();}})};}
}

const journey=await import('../lib/lvr/association-journey');
const governance=await import('../lib/lvr/governance-service');
const route=await import('../app/api/lvr/association/journey/route');
const {launchPolicyHash}=await import('../lib/lvr/association-launch');
const {BENCHMARK_CATALOG}=await import('../lib/lvr/association-benchmark-catalog');
const {BASELINE_POLICY,resolvePolicy}=await import('../lib/lvr/policy');
const {LvrError}=await import('../lib/lvr/store');
const scenarioIds=BENCHMARK_CATALOG.stages.flatMap(stage=>stage.scenarios.map(scenario=>scenario.id));
const quote=(value:string)=>`"${value.replaceAll('"','""')}"`;
beforeEach(()=>{
  sqlite=new DatabaseSync(':memory:');
  for(const table of Object.values(schema)){
    const config=getTableConfig(table);
    const columns=config.columns.map(column=>{
      const value=column.default;
      const def=value===undefined?'':typeof value==='string'?` DEFAULT '${value.replaceAll("'","''")}'`:` DEFAULT ${String(value)}`;
      return `${quote(column.name)} ${column.getSQLType()}${column.primary?' PRIMARY KEY':''}${column.notNull?' NOT NULL':''}${def}`;
    });
    sqlite.exec(`CREATE TABLE ${quote(config.name)} (${columns.join(',')})`);
    for(const index of config.indexes){const item=index.config;sqlite.exec(`CREATE ${item.unique?'UNIQUE ':''}INDEX ${quote(item.name)} ON ${quote(config.name)} (${item.columns.map(column=>quote((column as {name:string}).name)).join(',')})`);}
  }
  for(const key of Object.keys(runtime.env))delete runtime.env[key];
  Object.assign(runtime.env,{DB:{prepare:(sql:string)=>new Prepared(sql),batch:async(statements:Prepared[])=>{
    sqlite.exec('BEGIN IMMEDIATE');try{const rows=statements.map(statement=>statement.runSync());sqlite.exec('COMMIT');return rows;}catch(error){sqlite.exec('ROLLBACK');throw error;}
  }},BUCKET:new MemoryBucket(),LVR_OWNER_EMAIL:admin.email,LVR_PUBLIC_URL:origin,LVR_VAULT_KEY:randomToken(32)});
  runtime.headers=new Headers();runtime.modelCalls=[];runtime.providerCalls=0;runtime.directoryCalls=0;runtime.benchmarkStarts=0;runtime.feedRecords=[{...listing}];runtime.feedFailure=false;runtime.directoryHealthy=true;runtime.failedScenario='';runtime.beforeFeed=undefined;runtime.beforeSourceRead=undefined;
  runtime.vendorSelected=true;runtime.vendorRevision='fixture-vendor-v1';runtime.vendorCipher='';runtime.testingMode=false;runtime.resourceCapabilities={members:true,offices:true,properties:true};
});
afterEach(()=>sqlite.close());
after(()=>{hooks.deregister();delete globals.__LVR_JOURNEY_TEST;});

async function configure({feed=true,directory=true,documents=true,text=sourceText}:{feed?:boolean;directory?:boolean;documents?:boolean;text?:string}={}){
  const cipher=await sealSecret(providerKey,runtime.env.LVR_VAULT_KEY as string),stamp=new Date().toISOString();
  if(directory)sqlite.prepare('INSERT INTO integrations(id,owner_id,kind,endpoint,client_id,secret_cipher,enabled,status,config,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run('directory','association','trestle','https://api.cotality.com/trestle/odata','fixture-association-client',cipher,1,'connected',JSON.stringify({provider:'trestle',accountActive:true,connectionRevision:'fixture-revision',capabilities:runtime.resourceCapabilities}),stamp);
  runtime.vendorSelected=feed;runtime.vendorCipher=cipher;
  await governance.saveGovernanceModel(admin,{apiKey:modelKey,model:'fixture-model'});
  if(documents)await governance.storeGovernanceDocument(admin,{id:'fixture-rules',filename:'governing-rules.md',contentType:'text/markdown',bytes:new TextEncoder().encode(text)});
}
function tableCount(name:string){return Number(sqlite.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get()?.n);}
function signedIn(email=admin.email,id=admin.userId){runtime.headers.set('oai-authenticated-user-id',id);runtime.headers.set('oai-authenticated-user-email',email);}
function post(action:string,requestOrigin=origin){return new Request(origin+'/api/lvr/association/journey',{method:'POST',headers:{'Content-Type':'application/json',Origin:requestOrigin},body:JSON.stringify({action})});}
async function until(predicate:(state:AssociationJourneyState)=>boolean,limit=30){
  let state=await journey.getAssociationJourney(admin);
  for(let i=0;i<limit&&!predicate(state);i++){
    if(state.status==='blocked'||state.status==='needs_connection'||state.status==='needs_documents')assert.fail(`Journey unexpectedly stopped: ${JSON.stringify(state.issues)}`);
    state=await journey.advanceAssociationJourney(admin,i===0?'start':'advance');
  }
  assert.ok(predicate(state),`Journey did not reach the expected stage: ${JSON.stringify(state)}`);
  return state;
}
async function prepareLegacy(){
  let state=await governance.startGovernanceGeneration(admin);
  for(let i=0;i<10&&state.generation.canAdvance;i++)state=await governance.advanceGovernanceGeneration(admin,{jobId:state.generation.jobId});
  assert.equal(state.generation.status,'ready');return state;
}

test('connected inputs progress through real extraction, evidence compilation, live display checks, benchmarks, and one publication',async()=>{
  await configure();
  const initial=await journey.getAssociationJourney(admin);assert.equal(initial.canStart,true);assert.equal(initial.activeRelease,undefined);
  const preparing=await journey.advanceAssociationJourney(admin,'start');assert.equal(preparing.currentStage,'prepare');assert.equal(tableCount('governance_publications'),0);
  const verifying=await until(state=>state.currentStage==='verify');assert.equal(verifying.status,'running');assert.deepEqual(runtime.modelCalls,['generate','audit']);assert.equal(tableCount('governance_jobs'),1);
  const beforePublish=await until(state=>state.currentStage==='publish');assert.equal(beforePublish.checks?.passed,scenarioIds.length);assert.equal(tableCount('governance_publications'),0);
  const live=await journey.advanceAssociationJourney(admin,'advance');assert.equal(live.status,'published');assert.equal(live.activeRelease?.version,1);assert.equal(tableCount('governance_publications'),1);assert.equal(live.checks?.failed,0);
  assert.ok(live.activeRelease?.documents?.some(document=>document.id==='fixture-rules'&&document.sha256.length===64));
  const policy=JSON.parse(String(sqlite.prepare('SELECT policy FROM governance_publications').get()!.policy)) as FeedPolicy;
  assert.equal(policy.copyright,'Copyright 2026 Fixture MLS.');assert.equal(policy.idxDisclosure,'Listing data supplied by Fixture MLS.');assert.match(policy.sourceAgreement,/fixture-rules@/);assert.equal(policy.approved,true);
  assert.ok(runtime.providerCalls>=2,'Display and final publication each read the explicitly selected vendor.');
  assert.ok(!JSON.stringify(live).includes(modelKey));assert.ok(!JSON.stringify(live).includes(providerKey));
});

test('repeated starts, reads, and unchanged model saves reuse the published release without new processing',async()=>{
  await configure();await until(state=>state.status==='published');
  const calls=[...runtime.modelCalls],jobs=tableCount('governance_jobs'),runs=tableCount('association_benchmark_runs');
  await governance.saveGovernanceModel(admin,{apiKey:modelKey,model:'fixture-model'});
  for(let i=0;i<3;i++){assert.equal((await journey.getAssociationJourney(admin)).status,'published');assert.equal((await journey.advanceAssociationJourney(admin,'start')).status,'published');}
  assert.deepEqual(runtime.modelCalls,calls);assert.equal(tableCount('governance_jobs'),jobs);assert.equal(tableCount('association_benchmark_runs'),runs);assert.equal(tableCount('governance_publications'),1);
});

test('a pre-existing prepared bundle is rebased and adopted without repeating extraction or audit',async()=>{
  await configure();const prior=await prepareLegacy();const calls=[...runtime.modelCalls];
  const live=await until(state=>state.status==='published');assert.equal(live.activeRelease?.version,1);
  assert.equal(sqlite.prepare('SELECT id FROM governance_jobs').get()!.id,prior.generation.jobId);assert.equal(tableCount('governance_jobs'),1);assert.deepEqual(runtime.modelCalls,calls);
});

test('a rules-only publication never counts as an online governed MLS, and completed evidence can be adopted',async()=>{
  await configure();
  const base=resolvePolicy({...BASELINE_POLICY,approved:true,sourceAgreement:'Legacy agreement',ruleVersion:'Legacy v1'});
  sqlite.prepare('INSERT INTO policies(id,data,updated_by,updated_at) VALUES(?,?,?,?)').run('association',JSON.stringify(base),admin.userId,new Date().toISOString());
  const prior=await prepareLegacy();const draft=prior.draftBundle!;
  await governance.publishGovernance(admin,{bundleId:draft.id,expectedActiveVersion:draft.expectedActiveVersion,manifestHash:draft.manifestHash});
  const rulesOnly=await journey.getAssociationJourney(admin);assert.notEqual(rulesOnly.status,'published');assert.equal(rulesOnly.stages.find(stage=>stage.id==='publish')?.status,'pending');assert.equal(rulesOnly.activeRelease?.version,1);
  const calls=[...runtime.modelCalls];const live=await until(state=>state.status==='published');assert.deepEqual(runtime.modelCalls,calls);assert.ok(Number(live.activeRelease?.version)>=1);
});

test('an authenticated association account waits for governing documents without requiring a listing vendor',async()=>{
  await configure({feed:false,documents:false});let state=await journey.getAssociationJourney(admin);
  assert.equal(state.status,'needs_documents');assert.equal(state.issues[0].code,'source_required');assert.equal(state.canStart,false);assert.equal(runtime.providerCalls,0);
  state=await journey.getAssociationJourney(admin);assert.equal(state.status,'needs_documents');assert.equal(state.issues[0].action,'documents');
  await journey.advanceAssociationJourney(admin,'start');assert.equal(tableCount('association_journeys'),0);assert.equal(tableCount('governance_jobs'),0);
});

test('an Admin with pending MLS membership can configure the association without granting unverified provider access',async()=>{
  await configure({feed:false,directory:false});
  signedIn();
  const response=await route.GET();
  assert.equal(response.status,200);
  const state=(await response.json() as {data:AssociationJourneyState}).data;
  assert.equal(admin.membershipStatus,'pending');
  assert.deepEqual(state.authorization,{role:'admin',canManageAssociation:true});
  assert.equal(state.issues[0].code,'directory_connection_required');
  assert.equal(state.issues[0].href,'/admin/members');
  assert.equal(state.connection.actionLabel,'Configure association connection');
  assert.equal(state.stages.find(stage=>stage.id==='connect')?.status,'blocked');
  assert.equal(runtime.directoryCalls,0);
  await journey.advanceAssociationJourney(admin,'start');
  assert.equal(tableCount('association_journeys'),0);
  assert.equal(tableCount('governance_publications'),0);
});

test('an authenticated Trestle account completes connection despite missing Member, Office, and Property capabilities',async()=>{
  await configure();
  runtime.resourceCapabilities={members:false,offices:false,properties:false};
  const row=sqlite.prepare("SELECT config FROM integrations WHERE owner_id='association' AND kind='trestle'").get()!;
  sqlite.prepare("UPDATE integrations SET config=? WHERE owner_id='association' AND kind='trestle'").run(JSON.stringify({...JSON.parse(String(row.config)),capabilities:runtime.resourceCapabilities}));
  const state=await journey.getAssociationJourney(admin);
  assert.equal(state.issues.length,0);
  assert.equal(state.stages.find(stage=>stage.id==='connect')?.status,'complete');
  assert.equal(state.connection.href,'/admin/members');
  assert.equal(state.canStart,true);
  assert.equal(state.authorization?.canManageAssociation,true);
  const next=await journey.advanceAssociationJourney(admin,'start');
  assert.equal(next.currentStage,'prepare');
  assert.equal(runtime.directoryCalls,1);
  assert.equal(runtime.providerCalls,0);
  assert.equal(runtime.modelCalls.length,0);
  assert.equal(tableCount('governance_publications'),0);
});

test('an association credential repair resumes its saved setup step without restarting stable work',async()=>{
  await configure();runtime.directoryHealthy=false;
  const blocked=await journey.advanceAssociationJourney(admin,'start');
  assert.equal(blocked.issues[0].code,'directory_access_required');
  assert.equal(blocked.issues[0].href,'/admin/members');
  const saved=sqlite.prepare('SELECT input_hash,created_at FROM association_journeys').get()!;
  runtime.directoryHealthy=true;
  await runtime.directory();
  assert.equal((await journey.getAssociationJourney(admin)).canStart,true);
  const resumed=await journey.advanceAssociationJourney(admin,'start');
  assert.equal(resumed.currentStage,'prepare');
  assert.deepEqual(sqlite.prepare('SELECT input_hash,created_at FROM association_journeys').get(),saved);
  assert.equal(runtime.modelCalls.length,0);
  assert.equal(tableCount('association_journeys'),1);
  assert.equal((await until(state=>state.status==='published')).status,'published');
});

test('an absent copyright requirement stops before benchmarks or publication without a manual policy form',async()=>{
  await configure({text:sourceText.split('\n').filter(line=>!line.startsWith('Copyright notice:')).join('\n')});
  const state=await until(result=>result.status==='blocked');assert.equal(state.issues[0].code,'feed_display_incomplete');assert.equal(state.issues[0].action,'documents');assert.match(state.issues[0].message,/copyright notice/);assert.equal(runtime.benchmarkStarts,0);assert.equal(tableCount('governance_publications'),0);
});

test('unavailable listing access cannot activate a release, and a provider repair resumes the same journey',async()=>{
  await configure();runtime.feedFailure=true;const blocked=await until(state=>state.status==='blocked');
  assert.equal(blocked.status,'blocked');assert.equal(blocked.currentStage,'verify');assert.equal(blocked.issues[0].code,'provider_unavailable');assert.equal(blocked.canRetry,true);assert.deepEqual(runtime.modelCalls,['generate','audit']);assert.equal(tableCount('governance_publications'),0);
  const calls=[...runtime.modelCalls];
  runtime.feedFailure=false;await journey.advanceAssociationJourney(admin,'retry');assert.equal((await until(state=>state.status==='published')).status,'published');assert.equal(tableCount('governance_jobs'),1);assert.deepEqual(runtime.modelCalls,calls);
});

test('listing records without required broker attribution fail the actual renderer gate',async()=>{
  await configure();runtime.feedRecords=[{...listing,ListOfficeName:''}];
  const state=await until(result=>result.status==='blocked');assert.equal(state.issues[0].code,'feed_sample_unavailable');assert.equal(tableCount('governance_publications'),0);assert.equal(runtime.benchmarkStarts,0);
});

test('one required benchmark failure blocks publication despite all other passes',async()=>{
  await configure();runtime.failedScenario=scenarioIds[0];
  const state=await until(result=>result.status==='blocked');assert.equal(state.issues[0].code,'benchmark_checks_failed');assert.equal(state.checks?.failed,1);assert.equal(state.checks?.passed,scenarioIds.length-1);assert.equal(tableCount('governance_publications'),0);assert.equal(state.canRetry,false);
});

test('pausing during the final provider request cancels its publication lease',async()=>{
  await configure();await until(state=>state.currentStage==='publish');
  let enter!:()=>void,release!:()=>void;
  const entered=new Promise<void>(resolve=>enter=resolve),waiting=new Promise<void>(resolve=>release=resolve);
  runtime.beforeFeed=async()=>{enter();await waiting;};
  const pending=journey.advanceAssociationJourney(admin,'advance');await entered;
  assert.equal((await journey.advanceAssociationJourney(admin,'pause')).status,'paused');
  release();const paused=await pending;assert.equal(paused.status,'paused');assert.equal(tableCount('governance_publications'),0);
  runtime.beforeFeed=undefined;assert.equal((await journey.advanceAssociationJourney(admin,'resume')).status,'published');assert.equal(tableCount('governance_publications'),1);
});

test('concurrent foreground advances perform one provider request and retain one journey owner',async()=>{
  await configure();await until(state=>state.currentStage==='verify');let enter!:()=>void,release!:()=>void;
  const entered=new Promise<void>(resolve=>enter=resolve),waiting=new Promise<void>(resolve=>release=resolve);
  runtime.beforeFeed=async()=>{enter();await waiting;};const pending=journey.advanceAssociationJourney(admin,'advance');await entered;
  const other=await journey.advanceAssociationJourney(admin,'advance');assert.equal(other.status,'running');assert.equal(runtime.providerCalls,1);
  release();await pending;runtime.beforeFeed=undefined;assert.equal(tableCount('association_journeys'),1);
});

test('a pause during publication source validation still prevents the atomic publication write',async()=>{
  await configure();await until(state=>state.currentStage==='publish');
  let enter!:()=>void,release!:()=>void;
  const entered=new Promise<void>(resolve=>enter=resolve),waiting=new Promise<void>(resolve=>release=resolve);
  runtime.beforeSourceRead=async()=>{enter();await waiting;};
  const pending=journey.advanceAssociationJourney(admin,'advance');await entered;
  assert.equal((await journey.advanceAssociationJourney(admin,'pause')).status,'paused');
  release();await pending;runtime.beforeSourceRead=undefined;
  assert.equal(tableCount('governance_publications'),0,'Pausing invalidates publication even after the pre-publication provider check has passed.');
  assert.equal((await journey.getAssociationJourney(admin)).status,'paused');
});

test('a changed source produces a new candidate while the prior published release remains available',async()=>{
  await configure();await until(state=>state.status==='published');
  await governance.storeGovernanceDocument(admin,{id:'additional-rule',filename:'additional-rule.md',contentType:'text/markdown',bytes:new TextEncoder().encode('Explain how a buyer can save a favorite listing.')});
  const update=await journey.getAssociationJourney(admin);assert.equal(update.status,'running');assert.equal(update.canStart,true);assert.equal(update.activeRelease?.version,1);assert.equal(tableCount('governance_publications'),1);
  const live=await until(state=>state.status==='published'&&state.activeRelease?.version===2);
  assert.equal(tableCount('governance_publications'),2);assert.equal(live.activeRelease?.documents?.length,2);assert.equal(runtime.benchmarkStarts,2);
});

test('authenticated GET is read-only for the journey and unauthorized or foreign-origin requests are rejected',async()=>{
  assert.equal((await route.GET()).status,401);signedIn('other@example.com','other');assert.equal((await route.GET()).status,403);
  signedIn();await configure();
  for(let i=0;i<3;i++){const response=await route.GET();assert.equal(response.status,200);const body=await response.json() as {data:AssociationJourneyState};assert.equal(body.data.canStart,true);}
  assert.equal(tableCount('association_journeys'),0);assert.equal(tableCount('governance_jobs'),0);assert.equal(runtime.providerCalls,0);assert.equal(runtime.directoryCalls,0);
  assert.equal((await route.POST(post('start','https://untrusted.example.com'))).status,403);
  assert.equal((await route.POST(post('publish'))).status,400);assert.equal(tableCount('association_journeys'),0);
});

test('a current connection failure retains the historical release without claiming it is online',async()=>{
  await configure();await until(state=>state.status==='published');
  const saved=sqlite.prepare('SELECT input_hash FROM association_journeys').get()!.input_hash;
  sqlite.prepare("UPDATE integrations SET status='error',last_error='Trestle rejected the account credentials.' WHERE owner_id='association' AND kind='trestle'").run();
  const state=await journey.getAssociationJourney(admin);
  assert.equal(state.status,'needs_connection');
  assert.equal(state.stages.find(stage=>stage.id==='connect')?.status,'blocked');
  assert.equal(state.activeRelease?.version,1);
  assert.notEqual(state.activeRelease?.summary,'Governed MLS is online.');
  assert.equal(sqlite.prepare('SELECT input_hash FROM association_journeys').get()!.input_hash,saved);
  assert.equal(tableCount('governance_publications'),1);
});

test('Las Vegas testing mode skips the connection test without inventing account activity or member access',async()=>{
  runtime.testingMode=true;await configure({directory:false,feed:false});
  const state=await journey.getAssociationJourney(admin);
  assert.equal(state.connection.testingMode,true);assert.equal(state.connection.testSkipped,true);
  assert.equal(state.stages.find(stage=>stage.id==='connect')?.status,'complete');
  assert.match(state.connection.label||'',/test skipped/);
  assert.equal(state.canStart,true);
  const next=await journey.advanceAssociationJourney(admin,'start');
  assert.equal(next.currentStage,'prepare');
  assert.equal(runtime.directoryCalls,0);assert.equal(runtime.providerCalls,0);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM integrations WHERE kind='trestle'").get()!.n,0);
  assert.equal(tableCount('members'),0);assert.equal(admin.membershipStatus,'pending');
});

test('a technical reference guide alone cannot satisfy the governing-document requirement',async()=>{
  await configure({documents:false,feed:false});
  await governance.storeGovernanceDocument(admin,{id:'technical-reference',filename:'Trestle for Multiple Listing Managers reference guide.md',contentType:'text/markdown',bytes:new TextEncoder().encode(sourceText)});
  const state=await journey.getAssociationJourney(admin);
  assert.equal(state.status,'needs_documents');assert.equal(state.issues[0].code,'source_required');
  assert.equal(state.stages.find(stage=>stage.id==='connect')?.status,'complete');
  await journey.advanceAssociationJourney(admin,'start');
  assert.equal(tableCount('governance_jobs'),0);assert.equal(runtime.modelCalls.length,0);
  assert.equal(runtime.directoryCalls,0);assert.equal(runtime.providerCalls,0);
});

test('missing vendor selection preserves completed connection and preparation while blocking live listing verification',async()=>{
  await configure({feed:false});
  const prepared=await until(state=>state.currentStage==='verify');
  assert.equal(prepared.stages.find(stage=>stage.id==='connect')?.status,'complete');
  assert.equal(prepared.stages.find(stage=>stage.id==='prepare')?.status,'complete');
  assert.deepEqual(runtime.modelCalls,['generate','audit']);assert.equal(runtime.providerCalls,0);
  const blocked=await journey.advanceAssociationJourney(admin,'advance');
  assert.equal(blocked.status,'blocked');assert.equal(blocked.currentStage,'verify');
  assert.equal(blocked.issues[0].code,'listing_vendor_required');assert.equal(blocked.issues[0].href,'/association?tab=vendors');
  assert.equal(tableCount('governance_jobs'),1);assert.equal(tableCount('governance_publications'),0);
  const calls=[...runtime.modelCalls];runtime.vendorSelected=true;runtime.vendorRevision='fixture-selected-after-preparation';
  const published=await until(state=>state.status==='published');
  assert.equal(published.activeRelease?.version,1);assert.deepEqual(runtime.modelCalls,calls,'Selecting a vendor reuses extracted source evidence.');
});

test('changing the selected vendor during the final live read cannot publish the old vendor evidence',async()=>{
  await configure();await until(state=>state.currentStage==='publish');
  runtime.beforeFeed=async()=>{runtime.vendorRevision='changed-during-final-read';};
  const state=await journey.advanceAssociationJourney(admin,'advance');runtime.beforeFeed=undefined;
  assert.equal(tableCount('governance_publications'),0);
  assert.notEqual(state.status,'published');assert.equal(state.canStart,true);
  assert.equal((await until(next=>next.status==='published')).activeRelease?.version,1);
});
