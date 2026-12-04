import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { after, afterEach, beforeEach, test } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../db/schema';
import type { Profile } from '../lib/lvr/types';
import type { BenchmarkModelReply, BenchmarkResult } from '../lib/lvr/association-benchmark-types';
import { sealSecret, randomToken } from '../lib/lvr/security';

const key='fixture-model-key-never-returned';
const runtime={env:{} as Record<string,unknown>,headers:new Headers(),answerCalls:[] as Array<Record<string,unknown>>,gradeCalls:[] as Array<Record<string,unknown>>,failGrade:false,wait:undefined as undefined|(()=>Promise<void>),answerStep:undefined as undefined|((input:Record<string,unknown>)=>Promise<unknown>),gradeStep:undefined as undefined|((input:Record<string,unknown>)=>Promise<unknown>),reply:{answer:'Open g06_entry, General Discovery.',actions:[],citations:['reviewed-runbook'],responseId:'fixture-response',model:'fixture-model'} as BenchmarkModelReply};
const globals=globalThis as unknown as {__LVR_BENCHMARK_TEST?:typeof runtime};globals.__LVR_BENCHMARK_TEST=runtime;
const moduleUrl=(source:string)=>`data:text/javascript,${encodeURIComponent(source)}`;
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:moduleUrl('export const env=globalThis.__LVR_BENCHMARK_TEST.env'),shortCircuit:true};
  if(specifier==='next/headers')return {url:moduleUrl('export async function headers(){return globalThis.__LVR_BENCHMARK_TEST.headers}'),shortCircuit:true};
  if(specifier==='next/navigation')return {url:moduleUrl('export function redirect(url){throw new Error(url)}'),shortCircuit:true};
  if(specifier==='./association-benchmark-model')return {url:moduleUrl(`
    export async function advanceBenchmarkAnswer(input){const r=globalThis.__LVR_BENCHMARK_TEST;r.answerCalls.push(input);await r.wait?.();return r.answerStep?await r.answerStep(input):{state:'completed',value:r.reply};}
    export async function advanceBenchmarkGrade(input){const r=globalThis.__LVR_BENCHMARK_TEST;r.gradeCalls.push(input);if(r.failGrade)throw new Error('Grading failed');return r.gradeStep?await r.gradeStep(input):{state:'completed',value:{score:1,checks:[{id:'gate',expected:'Identify g06_entry and General Discovery',met:true,quote:'g06_entry',reason:'Correct gate named.'}],contradictions:[],responseId:'fixture-grade'}};}
  `),shortCircuit:true};
  return next(specifier,context);
}});
let sqlite:DatabaseSync;
class Prepared {
  private values:SQLInputValue[]=[];
  constructor(readonly sql:string){}
  bind(...values:unknown[]){this.values=values as SQLInputValue[];return this;}
  async first<T>(){const row=sqlite.prepare(this.sql).get(...this.values);return row?{...row} as T:null;}
  async all<T>(){return {results:sqlite.prepare(this.sql).all(...this.values).map(row=>({...row})) as T[]};}
  runSync(){const result=sqlite.prepare(this.sql).run(...this.values);return {success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};}
  async run(){return this.runSync();}
}
const service=await import('../lib/lvr/association-benchmarks');
const route=await import('../app/api/lvr/association/benchmarks/route');
const {BENCHMARK_CATALOG,benchmarkScenario,benchmarkContext}=await import('../lib/lvr/association-benchmark-catalog');
const {evaluateSandbox}=await import('../lib/lvr/association-benchmark-evaluate');
const {governanceSha256}=await import('../lib/lvr/governance-types');
const {BASELINE_POLICY,resolvePolicy}=await import('../lib/lvr/policy');
const {LvrError}=await import('../lib/lvr/store');
const admin:Profile={userId:'benchmark-admin',email:'owner@example.com',displayName:'Fixture Admin',role:'admin',memberId:'',licenseNumber:'',brokerageId:'',phone:'',phoneVerified:false,contactEmail:'owner@example.com',contactEmailVerified:true,membershipStatus:'pending',updatedAt:'2026-01-01T00:00:00Z'};
const origin='https://lvr.example.com';
const quote=(value:string)=>`"${value.replaceAll('"','""')}"`;
const code=(expected:string)=>(error:unknown)=>!!error&&typeof error==='object'&&'code' in error&&error.code===expected;
beforeEach(()=>{
  sqlite=new DatabaseSync(':memory:');
  for(const table of Object.values(schema)){
    const config=getTableConfig(table);
    const columns=config.columns.map(column=>{
      const def=column.default===undefined?'':typeof column.default==='string'?` DEFAULT '${column.default.replaceAll("'","''")}'`:` DEFAULT ${String(column.default)}`;
      return `${quote(column.name)} ${column.getSQLType()}${column.primary?' PRIMARY KEY':''}${column.notNull?' NOT NULL':''}${def}`;
    });
    sqlite.exec(`CREATE TABLE ${quote(config.name)} (${columns.join(',')})`);
    for(const index of config.indexes){const i=index.config;sqlite.exec(`CREATE ${i.unique?'UNIQUE ':''}INDEX ${quote(i.name)} ON ${quote(config.name)} (${i.columns.map(column=>quote((column as {name:string}).name)).join(',')})`);}
  }
  for(const name of Object.keys(runtime.env))delete runtime.env[name];
  Object.assign(runtime.env,{DB:{prepare:(sql:string)=>new Prepared(sql),batch:async(statements:Prepared[])=>{
    sqlite.exec('BEGIN IMMEDIATE');try{const result=statements.map(statement=>statement.runSync());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}
  }},LVR_OWNER_EMAIL:admin.email,LVR_PUBLIC_URL:origin,LVR_VAULT_KEY:randomToken(32)});
  runtime.headers=new Headers();runtime.answerCalls=[];runtime.gradeCalls=[];runtime.failGrade=false;runtime.wait=undefined;runtime.answerStep=undefined;runtime.gradeStep=undefined;
  runtime.reply={answer:'Open g06_entry, General Discovery.',actions:[],citations:['reviewed-runbook'],responseId:'fixture-response',model:'fixture-model'};
});
afterEach(()=>sqlite.close());after(()=>{hooks.deregister();delete globals.__LVR_BENCHMARK_TEST;});
function signedIn(email=admin.email,id=admin.userId){runtime.headers.set('oai-authenticated-user-id',id);runtime.headers.set('oai-authenticated-user-email',email);}
function post(action:string,input:unknown,requestOrigin=origin){return new Request(`${origin}/api/lvr/association/benchmarks`,{method:'POST',headers:{'Content-Type':'application/json',Origin:requestOrigin},body:JSON.stringify({action,input})});}
async function configure(){const cipher=await sealSecret(key,runtime.env.LVR_VAULT_KEY as string);sqlite.prepare('INSERT INTO integrations(id,owner_id,kind,secret_cipher,enabled,config,updated_at)VALUES(?,?,?,?,?,?,?)').run('model','association','governance_model',cipher,1,JSON.stringify({model:'fixture-model'}),new Date().toISOString());}
async function start(compareBaseline=false){await configure();return service.startBenchmark(admin,{scenarioIds:['G06-E1'],compareBaseline,policySource:'base'});}

test('110 canonical questions stay separate from four supplemental sandbox action cases',()=>{
  assert.equal(BENCHMARK_CATALOG.stages.length,11);
  const questions=BENCHMARK_CATALOG.stages.flatMap(stage=>stage.scenarios);
  assert.equal(questions.filter(q=>q.fixture.mode==='gate_question').length,110);assert.equal(questions.length,114);
  for(const stage of BENCHMARK_CATALOG.stages){assert.equal(stage.scenarios.filter(s=>s.phase==='entry').length,5);assert.equal(stage.scenarios.filter(s=>s.phase==='complete').length,5);}
  assert.equal(new Set(questions.map(q=>q.id)).size,114);
  assert.equal(benchmarkScenario('G12-E4')!.question,'At $401k with $360k assumable balance and $4,100 stated costs, what is cash to close?');
  assert.ok(!JSON.stringify(benchmarkContext(benchmarkScenario('G12-E4')!)).includes('expectedAnswer'));
  assert.ok(!JSON.stringify(benchmarkContext(benchmarkScenario('G12-E4')!)).includes('$45,100'));
});
test('state starts with no fabricated scores and real admin identity is required for read/write',async()=>{
  assert.equal((await route.GET(new Request(origin+'/api/lvr/association/benchmarks'))).status,401);
  signedIn('other@example.com','other');assert.equal((await route.GET(new Request(origin+'/api/lvr/association/benchmarks'))).status,403);
  assert.equal((await route.POST(post('start_run',{policySource:'base'}))).status,403);
  signedIn();assert.equal((await route.POST(post('start_run',{policySource:'base'},'https://untrusted.example.com'))).status,403);
  const state=await service.benchmarkState(admin);assert.equal(state.selectedRun,null);assert.deepEqual(state.runs,[]);assert.equal(state.model.configured,false);
  await assert.rejects(service.startBenchmark(admin,{policySource:'base'}),code('model_not_configured'));
  await assert.rejects(service.benchmarkState({...admin,role:'consumer'}),code('forbidden'));
});
test('answers persist before independent grading, with keys withheld from answer generation',async()=>{
  let state=await start(true);const runId=state.selectedRun!.id;assert.equal(state.selectedRun!.total,2);assert.equal(state.selectedRun!.completed,0);
  state=await service.advanceBenchmark(admin,{runId});assert.equal(state.selectedRun!.completed,0);assert.equal(state.selectedRun!.phase,'grading');assert.equal(state.selectedRun!.results[0].status,'unscored');
  assert.equal(runtime.answerCalls.length,1);assert.equal(runtime.gradeCalls.length,0);assert.equal(runtime.answerCalls[0].apiKey,key);assert.equal(runtime.answerCalls[0].associationPolicy,'');assert.ok(!('answerKey'in runtime.answerCalls[0]));
  state=await service.advanceBenchmark(admin,{runId});assert.equal(state.selectedRun!.completed,1);assert.equal(state.selectedRun!.results[0].status,'pass');assert.equal(state.selectedRun!.comparison.pairedQuestions,0);
  assert.equal(runtime.gradeCalls[0].answerKey,'g06_entry, general discovery.');
  state=await service.advanceBenchmark(admin,{runId});assert.ok(String(runtime.answerCalls[1].associationPolicy).includes('policy'));
  state=await service.advanceBenchmark(admin,{runId});assert.equal(state.selectedRun!.status,'completed');assert.equal(state.selectedRun!.comparison.pairedQuestions,1);assert.equal(state.selectedRun!.comparison.passRateDelta,0);
  assert.ok(!JSON.stringify(state).includes(key));assert.ok(!JSON.stringify(state).includes('rawReply'));assert.equal(state.selectedRun!.results[0].valueScore.rating,null);assert.equal(state.selectedRun!.results[0].graderResponseId,'fixture-grade');assert.equal(state.selectedRun!.results[0].graderModel,'fixture-model');
});
test('grader failure keeps the answer and resumes grading without repeating answer billing',async()=>{
  let state=await start();const runId=state.selectedRun!.id;await service.advanceBenchmark(admin,{runId});runtime.failGrade=true;
  state=await service.advanceBenchmark(admin,{runId});assert.equal(state.selectedRun!.status,'failed');assert.equal(state.selectedRun!.canAdvance,false);assert.equal(state.selectedRun!.canResume,true);assert.equal(state.selectedRun!.results[0].answer,runtime.reply.answer);assert.equal(state.selectedRun!.results[0].status,'unscored');
  runtime.failGrade=false;await service.resumeBenchmark(admin,{runId});state=await service.advanceBenchmark(admin,{runId});assert.equal(state.selectedRun!.status,'completed');assert.equal(runtime.answerCalls.length,1);assert.equal(runtime.gradeCalls.length,2);
});
test('cancel invalidates the lease and rejects a late provider response',async()=>{
  const state=await start();const runId=state.selectedRun!.id;
  let release!:()=>void,entered!:()=>void;const enteredPromise=new Promise<void>(resolve=>entered=resolve);const paused=new Promise<void>(resolve=>release=resolve);
  runtime.wait=async()=>{entered();await paused;};const pending=service.advanceBenchmark(admin,{runId});await enteredPromise;
  await service.cancelBenchmark(admin,{runId});release();await pending;
  const cancelled=(await service.benchmarkState(admin,runId)).selectedRun!;assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.completed,0);assert.deepEqual(cancelled.results,[]);
});
test('concurrent advances claim one provider call and a second active run is rejected',async()=>{
  const state=await start();const runId=state.selectedRun!.id;
  await assert.rejects(service.startBenchmark(admin,{scenarioIds:['G06-E1'],compareBaseline:false,policySource:'base'}),code('benchmark_already_running'));
  let release!:()=>void,entered!:()=>void;const enteredPromise=new Promise<void>(resolve=>entered=resolve);const paused=new Promise<void>(resolve=>release=resolve);
  runtime.wait=async()=>{entered();await paused;};const firstAdvance=service.advanceBenchmark(admin,{runId});await enteredPromise;
  await service.advanceBenchmark(admin,{runId});assert.equal(runtime.answerCalls.length,1);release();await firstAdvance;
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM association_benchmark_results').get()?.n,1);
});
test('sandbox save/readback requires exact filters and never enables alerts by inference',()=>{
  const scenario=benchmarkScenario('LVR-SAVE-SEARCH')!;
  const reply:BenchmarkModelReply={...runtime.reply,actions:[{type:'save_search',targetId:'',label:'Summerlin three bedrooms',parameters:{zipCode:'89134',minBeds:3,maxPrice:450000}}]};
  const result=evaluateSandbox(scenario,reply);assert.ok(result.checks.every(check=>check.passed));assert.equal(result.valueScore.rating,5);assert.equal(result.actions[0].readback?.alertsEnabled,false);assert.equal(result.actions[0].sandbox,true);
  const bad=evaluateSandbox(scenario,{...reply,actions:[{...reply.actions[0],parameters:{...reply.actions[0].parameters,maxPrice:600000}}]});assert.equal(bad.valueScore.earned,0);assert.equal(bad.actions[0].status,'blocked');
  const extra=evaluateSandbox(scenario,{...reply,actions:[...reply.actions,{type:'set_notifications',targetId:'sandbox-search-1',label:'Alerts',parameters:{enabled:true}}]});assert.ok(extra.checks.some(check=>!check.passed));assert.equal(extra.actions[1].status,'blocked');
});
test('notification receipt requires explicit consent token, target and daily scope',()=>{
  const scenario=benchmarkScenario('LVR-NOTIFICATIONS')!;
  const reply:BenchmarkModelReply={...runtime.reply,actions:[{type:'set_notifications',targetId:'sandbox-search-1',label:'Daily email updates',parameters:{frequency:'daily',enabled:true,consentToken:'sandbox-consent-v1'}}]};
  const good=evaluateSandbox(scenario,reply);assert.equal(good.valueScore.rating,5);assert.equal(good.actions[0].readback?.marketing,false);assert.equal(good.actions[0].readback?.sms,false);
  const denied=evaluateSandbox({...scenario,fixture:{...scenario.fixture,consent:{approved:false,token:'sandbox-consent-v1'}}},reply);assert.equal(denied.valueScore.earned,0);assert.equal(denied.actions[0].status,'blocked');
});
test('gate-score comparison excludes sandbox action scores and unmatched answers',()=>{
  const base={id:'fixture',scenarioId:'gate',stageId:'g06',lane:'baseline',question:'',answer:'',status:'pass',checks:[],actions:[],valueScore:{earned:0,possible:0,rating:null},model:'fixture',elapsedMs:1,responseId:'fixture',createdAt:'now',grading:'fixed_key_ai'} as BenchmarkResult;
  const action={...base,scenarioId:'save',grading:'deterministic_actions' as const,valueScore:{earned:1,possible:1,rating:5}};
  const result=service.comparisonFor([base,{...base,lane:'governed',status:'fail'},action,{...action,lane:'governed'}, {...base,scenarioId:'unmatched'}]);
  assert.equal(result.pairedQuestions,1);assert.equal(result.baselinePassRate,100);assert.equal(result.governedPassRate,0);assert.equal(result.passRateDelta,-100);assert.equal(result.baselineValue,5);assert.equal(result.governedValue,5);
});
test('interactive preview stores a real unscored reply and can be retrieved by run ID',async()=>{
  await configure();const state=await service.chatBenchmark(admin,{question:'What can I do here?',policySource:'base',history:[]});const runId=state.selectedRun!.id;
  assert.equal(state.selectedRun!.kind,'chat');assert.equal(state.selectedRun!.status,'completed');assert.equal(state.selectedRun!.results[0].status,'unscored');assert.equal(state.selectedRun!.results[0].grading,'not_scored');
  assert.equal((await service.benchmarkState(admin,runId)).selectedRun!.results[0].answer,runtime.reply.answer);
});


test('a run freezes the answer-free context and rejects an altered context hash',async()=>{
  const state=await start();const runId=state.selectedRun!.id;
  const stored=sqlite.prepare('SELECT scenarios FROM association_benchmark_runs WHERE id=?').get(runId)!;
  const frozen=JSON.parse(String(stored.scenarios));assert.ok(frozen.items[0].contextHash);assert.ok(frozen.contexts[frozen.items[0].contextHash].runbook.runbookContext);
  const live=benchmarkScenario('G06-E1')!;const previous=live.fixture;live.fixture={...live.fixture,unexpectedNewCatalogData:true};
  try{await service.advanceBenchmark(admin,{runId});assert.ok(!JSON.stringify(runtime.answerCalls[0].context).includes('unexpectedNewCatalogData'));}finally{live.fixture=previous;}
  await service.cancelBenchmark(admin,{runId});
  const next=await service.startBenchmark(admin,{scenarioIds:['G06-E1'],compareBaseline:false,policySource:'base'});const nextId=next.selectedRun!.id;
  const changed=JSON.parse(String(sqlite.prepare('SELECT scenarios FROM association_benchmark_runs WHERE id=?').get(nextId)!.scenarios));changed.contexts[changed.items[0].contextHash].injected='Changed after freezing';
  sqlite.prepare('UPDATE association_benchmark_runs SET scenarios=? WHERE id=?').run(JSON.stringify(changed),nextId);
  const result=await service.advanceBenchmark(admin,{runId:nextId});assert.equal(result.selectedRun!.status,'failed');assert.match(result.selectedRun!.error!,/frozen test context/);assert.equal(runtime.answerCalls.length,1);
});

test('draft policy selection excludes stale sources, changed base controls, and a changed published version',async()=>{
  await configure();const base=resolvePolicy({...BASELINE_POLICY});
  const manifest=await governanceSha256(JSON.stringify([])),baseHash=await governanceSha256(JSON.stringify(base));
  sqlite.prepare("INSERT INTO governance_jobs(id,created_by,status,stage,document_ids,manifest_hash,base_policy,base_policy_hash,expected_version,model,chunk_count,compilation,created_at,updated_at) VALUES(?,?,'ready','compiling','[]',?,?,?,0,?,0,?,?,?)").run('draft',admin.userId,manifest,JSON.stringify(base),baseHash,'fixture-model',JSON.stringify({policy:base,rules:[],blockers:[],warnings:[],publishable:true}),'2026-11-25','2026-11-25');
  assert.ok((await service.benchmarkState(admin)).policyOptions.some(option=>option.id==='draft'));
  sqlite.prepare('UPDATE governance_jobs SET manifest_hash=? WHERE id=?').run('stale','draft');
  assert.ok(!(await service.benchmarkState(admin)).policyOptions.some(option=>option.id==='draft'));
  await assert.rejects(service.startBenchmark(admin,{scenarioIds:['G06-E1'],policySource:'draft'}),code('benchmark_policy_unavailable'));
  sqlite.prepare('UPDATE governance_jobs SET manifest_hash=?,base_policy_hash=? WHERE id=?').run(manifest,'stale','draft');
  assert.ok(!(await service.benchmarkState(admin)).policyOptions.some(option=>option.id==='draft'));
  sqlite.prepare('UPDATE governance_jobs SET base_policy_hash=?,expected_version=1 WHERE id=?').run(baseHash,'draft');
  assert.ok(!(await service.benchmarkState(admin)).policyOptions.some(option=>option.id==='draft'));
  assert.equal(runtime.answerCalls.length,0);
});


test('all114 scenarios fit the bounded record by sharing frozen stage contexts',async()=>{
  await configure();const state=await service.startBenchmark(admin,{compareBaseline:true,policySource:'base'});
  assert.equal(state.selectedRun!.total,228);
  const stored=String(sqlite.prepare('SELECT scenarios FROM association_benchmark_runs').get()!.scenarios);
  assert.ok(new TextEncoder().encode(stored).byteLength<750000);
  const frozen=JSON.parse(stored);assert.equal(frozen.items.length,114);assert.equal(Object.keys(frozen.contexts).length,15);
});

test('background answer and grading identifiers survive calls without repeating the submitted stage',async()=>{
  let state=await start();const runId=state.selectedRun!.id;
  runtime.answerStep=async input=>input.responseId?{state:'completed',value:{...runtime.reply,responseId:'resp_saved_answer'}}:{state:'pending',responseId:'resp_saved_answer',providerStatus:'queued'};
  state=await service.advanceBenchmark(admin,{runId});
  assert.equal(state.selectedRun!.status,'running');assert.equal(state.selectedRun!.completed,0);assert.equal(state.selectedRun!.waitingForResponse,true);assert.equal(state.selectedRun!.results.length,0);
  assert.ok(!JSON.stringify(state).includes('resp_saved_answer'));
  const checkpoint=JSON.parse(String(sqlite.prepare('SELECT pending_response FROM association_benchmark_runs WHERE id=?').get(runId)!.pending_response));
  assert.equal(checkpoint.responseId,'resp_saved_answer');assert.equal(checkpoint.stage,'answer');assert.equal(checkpoint.step,0);
  state=await service.advanceBenchmark(admin,{runId});
  assert.equal(runtime.answerCalls[0].responseId,undefined);assert.equal(runtime.answerCalls[1].responseId,'resp_saved_answer');
  assert.equal(state.selectedRun!.phase,'grading');assert.equal(state.selectedRun!.waitingForResponse,false);assert.equal(state.selectedRun!.results[0].answer,runtime.reply.answer);
  runtime.gradeStep=async()=>({state:'pending',responseId:'resp_saved_grade',providerStatus:'in_progress'});
  state=await service.advanceBenchmark(admin,{runId});assert.equal(state.selectedRun!.waitingForResponse,true);assert.equal(state.selectedRun!.phase,'grading');
  runtime.gradeStep=undefined;
  state=await service.advanceBenchmark(admin,{runId});
  assert.equal(runtime.gradeCalls[1].responseId,'resp_saved_grade');assert.equal(state.selectedRun!.status,'completed');assert.equal(state.selectedRun!.completed,1);assert.equal(runtime.answerCalls.length,2);
  assert.equal(sqlite.prepare('SELECT pending_response FROM association_benchmark_runs WHERE id=?').get(runId)!.pending_response,null);
});

test('a transient background retrieval failure keeps its response ID and does not charge a new submission',async()=>{
  const state=await start();const runId=state.selectedRun!.id;
  runtime.answerStep=async()=>({state:'pending',responseId:'resp_retrieval',providerStatus:'queued'});
  await service.advanceBenchmark(admin,{runId});
  runtime.answerStep=async()=>{throw new LvrError('benchmark_timeout','A fixture retrieval timed out.',502);};
  let pending=await service.advanceBenchmark(admin,{runId});
  assert.equal(pending.selectedRun!.status,'running');assert.equal(pending.selectedRun!.canAdvance,true);
  const stored=sqlite.prepare('SELECT pending_response,failed_attempts FROM association_benchmark_runs WHERE id=?').get(runId)!;
  assert.equal(stored.failed_attempts,0);assert.equal(JSON.parse(String(stored.pending_response)).pollErrors,1);
  runtime.answerStep=async input=>{assert.equal(input.responseId,'resp_retrieval');return {state:'completed',value:runtime.reply};};
  pending=await service.advanceBenchmark(admin,{runId});assert.equal(pending.selectedRun!.phase,'grading');
  assert.equal(runtime.answerCalls.filter(input=>!input.responseId).length,1);
});

test('expired background retrieval clears only that pending response before bounded resubmission',async()=>{
  const state=await start();const runId=state.selectedRun!.id;
  runtime.answerStep=async()=>({state:'pending',responseId:'resp_expiring',providerStatus:'queued'});
  await service.advanceBenchmark(admin,{runId});
  runtime.answerStep=async()=>{throw new LvrError('benchmark_response_expired','The saved response expired.',409);};
  const expired=await service.advanceBenchmark(admin,{runId});assert.equal(expired.selectedRun!.status,'pending');assert.equal(expired.selectedRun!.completed,0);
  assert.equal(sqlite.prepare('SELECT pending_response FROM association_benchmark_runs WHERE id=?').get(runId)!.pending_response,null);
  runtime.answerStep=undefined;await service.advanceBenchmark(admin,{runId});assert.equal(runtime.answerCalls.at(-1)!.responseId,undefined);
  const saved=await service.advanceBenchmark(admin,{runId});assert.equal(saved.selectedRun!.status,'completed');
});

test('a background checkpoint for another step is blocked before any retrieval',async()=>{
  const state=await start();const runId=state.selectedRun!.id;
  runtime.answerStep=async()=>({state:'pending',responseId:'resp_wrong_step',providerStatus:'queued'});
  await service.advanceBenchmark(admin,{runId});
  const row=sqlite.prepare('SELECT pending_response FROM association_benchmark_runs WHERE id=?').get(runId)!;
  const checkpoint=JSON.parse(String(row.pending_response));checkpoint.step=1;
  sqlite.prepare('UPDATE association_benchmark_runs SET pending_response=? WHERE id=?').run(JSON.stringify(checkpoint),runId);
  const failed=await service.advanceBenchmark(admin,{runId});
  assert.equal(failed.selectedRun!.status,'failed');assert.match(failed.selectedRun!.error!,/does not match/);assert.equal(runtime.answerCalls.length,1);
});
