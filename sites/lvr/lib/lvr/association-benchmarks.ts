import { z } from 'zod';
import { BENCHMARK_CATALOG, benchmarkContext, benchmarkScenario } from './association-benchmark-catalog';
import { advanceBenchmarkAnswer, advanceBenchmarkGrade, type BenchmarkModelStep } from './association-benchmark-model';
import { evaluateSandbox } from './association-benchmark-evaluate';
import { all, database, first, integrationSecret, json, log, LvrError, now, requireAdmin, run, uid, type Row } from './store';
import { BASELINE_POLICY, resolvePolicy } from './policy';
import { DEFAULT_GOVERNANCE_MODEL, governanceSha256 } from './governance-types';
import type { Profile } from './types';
import type { BenchmarkState, BenchmarkRunSummary, BenchmarkRun, BenchmarkResult, BenchmarkScenario, BenchmarkModelReply, BenchmarkPolicySource, BenchmarkLane, BenchmarkPolicyOption } from './association-benchmark-types';

const id=z.string().min(1).max(180).regex(/^[A-Za-z0-9_.:-]+$/);
const policySource=z.enum(['draft','published','base']);
const startInput=z.object({stageId:id.optional(),scenarioIds:z.array(id).min(1).max(120).optional(),compareBaseline:z.boolean().default(true),policySource:policySource.default('published')}).strict();
const runInput=z.object({runId:id}).strict();
const chatInput=z.object({question:z.string().trim().min(1).max(3_000),policySource:policySource.default('published'),history:z.array(z.object({role:z.enum(['user','assistant']),content:z.string().max(6_000)}).strict()).max(10).optional()}).strict();
interface PolicySnapshot { id:BenchmarkPolicySource;label:string;hash:string;text:string;policy:Record<string,unknown> }
interface StoredScenario extends BenchmarkScenario { contextHash:string }
interface FrozenScenarioBundle { schema:'lvr-benchmark-fixtures-v1';items:StoredScenario[];contexts:Record<string,unknown> }
interface StoredPayload extends BenchmarkResult { rawReply?:BenchmarkModelReply; gradingPending?:boolean }
const pendingSchema=z.object({responseId:z.string().regex(/^resp_[A-Za-z0-9_-]{1,175}$/),providerStatus:z.enum(['queued','in_progress']),stage:z.enum(['answer','grading']),step:z.number().int().min(0),startedAt:z.string().datetime(),pollErrors:z.number().int().min(0).max(30)}).strict();
type PendingBenchmarkResponse=z.infer<typeof pendingSchema>;
function pendingResponse(value:unknown):PendingBenchmarkResponse|null{
  if(!value)return null;
  const parsed=pendingSchema.safeParse(json(value,null));
  if(!parsed.success)throw new LvrError('benchmark_checkpoint_invalid','The saved background test checkpoint is invalid. Start a new test run.',409);
  return parsed.data;
}
async function modelConnection(){const row=await first("SELECT * FROM integrations WHERE owner_id='association' AND kind='governance_model'");return {row,configured:!!row?.secret_cipher,model:json<{model?:string}>(row?.config,{}).model||DEFAULT_GOVERNANCE_MODEL};}
async function snapshots():Promise<PolicySnapshot[]>{
  const [published,draft,base,documents]=await Promise.all([
    first("SELECT p.* FROM governance_active a JOIN governance_publications p ON p.id=a.publication_id AND p.version=a.version WHERE a.id='association'"),
    first("SELECT * FROM governance_jobs ORDER BY created_at DESC,rowid DESC LIMIT 1"),
    first("SELECT data FROM policies WHERE id='association'"),
    all('SELECT id,source_hash,text_hash FROM governance_documents WHERE active=1 ORDER BY id'),
  ]);
  const result:PolicySnapshot[]=[];
  const make=async(id:BenchmarkPolicySource,label:string,policy:Record<string,unknown>,rules:unknown)=>{
    const text=JSON.stringify({policy,rules});if(text.length>150_000)throw new LvrError('benchmark_policy_too_large','This policy has more instruction text than the test runner supports.',413);
    return {id,label,policy,text,hash:await governanceSha256(text)};
  };
  if(published){const rules=json<Array<Record<string,unknown>>>(published.rules,[]).map(rule=>({id:rule.id,text:rule.text,category:rule.category,conditions:rule.conditions,exceptions:rule.exceptions,enforcement:rule.enforcement}));result.push(await make('published',`Published policy · Version ${published.version}`,json(published.policy,{}),rules));}
  const basePolicy=resolvePolicy({...BASELINE_POLICY,...json(base?.data,{})});
  const currentManifest=await governanceSha256(JSON.stringify(documents.map(row=>({id:row.id,hash:row.source_hash,textHash:row.text_hash})).sort((a,b)=>a.id.localeCompare(b.id))));
  const draftCurrent=!!draft&&['ready','blocked'].includes(draft.status)&&draft.compilation&&draft.manifest_hash===currentManifest&&Number(draft.expected_version)===Number(published?.version||0)&&draft.base_policy_hash===await governanceSha256(JSON.stringify(basePolicy));
  if(draftCurrent){const compilation=json<{policy:Record<string,unknown>;rules:Array<Record<string,unknown>>}>(draft.compilation,{policy:{},rules:[]});result.push(await make('draft',draft.status==='ready'?'Draft policy · Ready for review':'Draft policy · Publication blocked',compilation.policy,compilation.rules.map(rule=>({id:rule.id,text:rule.text,category:rule.category,conditions:rule.conditions,exceptions:rule.exceptions,enforcement:rule.enforcement}))));}
  result.push(await make('base','Application defaults · No document policy',basePolicy as unknown as Record<string,unknown>,[]));
  return result;
}
function summary(row:Row,pending=false):BenchmarkRunSummary{
  const checkpoint=pendingSchema.safeParse(json(row.pending_response,null));
  return {id:row.id,kind:row.kind,status:row.status,completed:Number(row.completed),total:Number(row.total),policyLabel:row.policy_label,policySource:row.policy_source,createdAt:row.created_at,updatedAt:row.updated_at,model:row.model,compareBaseline:!!row.compare_baseline,phase:['completed','cancelled'].includes(row.status)?'complete':pending||checkpoint.success&&checkpoint.data.stage==='grading'?'grading':'answer',canAdvance:['pending','running'].includes(row.status),canResume:row.status==='failed'&&Number(row.failed_attempts)<3,waitingForResponse:checkpoint.success,providerStatus:checkpoint.success?checkpoint.data.providerStatus:null,retryAfterMs:checkpoint.success?4_000:null,...(row.error?{error:String(row.error)}:{})};
}
function publicResult(payload:StoredPayload):BenchmarkResult{const result={...payload};delete result.rawReply;delete result.gradingPending;return result;}
export function comparisonFor(results:BenchmarkResult[]):BenchmarkRun['comparison']{
  const byId=new Map<string,Partial<Record<BenchmarkLane,BenchmarkResult>>>();for(const result of results){if(!['pass','fail'].includes(result.status))continue;const pair=byId.get(result.scenarioId)||{};pair[result.lane]=result;byId.set(result.scenarioId,pair);}
  const paired=[...byId.values()].filter(pair=>pair.baseline&&pair.governed) as Array<Record<BenchmarkLane,BenchmarkResult>>;
  const gates=paired.filter(pair=>pair.baseline.grading==='fixed_key_ai'&&pair.governed.grading==='fixed_key_ai');
  const rate=(lane:BenchmarkLane)=>gates.length?Math.round(gates.filter(pair=>pair[lane].status==='pass').length/gates.length*1000)/10:null;
  const value=(lane:BenchmarkLane)=>{const eligible=paired.map(pair=>pair[lane]).filter(result=>result.grading==='deterministic_actions'&&result.valueScore.possible>0).map(result=>result.valueScore);const possible=eligible.reduce((sum,score)=>sum+score.possible,0);return possible?Math.round(eligible.reduce((sum,score)=>sum+score.earned,0)/possible*50)/10:null;};
  const baselinePassRate=rate('baseline'),governedPassRate=rate('governed');
  return {baselinePassRate,governedPassRate,passRateDelta:baselinePassRate===null||governedPassRate===null?null:Math.round((governedPassRate-baselinePassRate)*10)/10,baselineValue:value('baseline'),governedValue:value('governed'),pairedQuestions:gates.length};
}

async function detailed(row:Row):Promise<BenchmarkRun>{
  const records=await all('SELECT payload,status FROM association_benchmark_results WHERE run_id=? ORDER BY step_index',row.id);
  const results=records.map(record=>publicResult(json<StoredPayload>(record.payload,{} as StoredPayload)));
  return {...summary(row,records.some(record=>record.status==='awaiting_grade')),results,scenarioIds:json<string[]>(row.scenario_ids,[]),suiteVersion:row.suite_version,policyHash:row.policy_hash,comparison:comparisonFor(results)};
}
export async function benchmarkState(p:Profile,selectedId?:string):Promise<BenchmarkState>{
  requireAdmin(p);if(selectedId)id.parse(selectedId);
  const [settings,policies,rows]=await Promise.all([modelConnection(),snapshots(),all('SELECT * FROM association_benchmark_runs ORDER BY created_at DESC LIMIT 30')]);
  const selected=selectedId?rows.find(row=>row.id===selectedId)||await first('SELECT * FROM association_benchmark_runs WHERE id=?',selectedId):rows[0]||null;
  if(selectedId&&!selected)throw new LvrError('benchmark_not_found','This test run was not found.',404);
  return {catalog:BENCHMARK_CATALOG,model:{configured:settings.configured,model:settings.model},policyOptions:policies.map(({id,label,hash})=>({id,label,hash} satisfies BenchmarkPolicyOption)),runs:rows.map(row=>summary(row)),selectedRun:selected?await detailed(selected):null};
}
async function choosePolicy(source:BenchmarkPolicySource){const snapshot=(await snapshots()).find(item=>item.id===source);if(!snapshot)throw new LvrError('benchmark_policy_unavailable','That policy is not available. Choose an existing draft, published policy, or application defaults.',409);return snapshot;}
async function guardNewRun(p:Profile){
  const running=await first("SELECT id FROM association_benchmark_runs WHERE status IN ('pending','running') LIMIT 1");if(running)throw new LvrError('benchmark_already_running','Finish or cancel the active test run before starting another.',409);
  const count=await first("SELECT COUNT(*) AS n FROM association_benchmark_runs WHERE created_at>=?",new Date(Date.now()-86_400_000).toISOString());if(Number(count?.n||0)>=60)throw new LvrError('benchmark_daily_limit','The daily test-run limit has been reached. Existing results remain available.',429);
  requireAdmin(p);
}
async function insertRun(p:Profile,kind:'benchmark'|'chat',scenarios:BenchmarkScenario[],compareBaseline:boolean,snapshot:PolicySnapshot,model:string){
  const runId=uid(),created=now(),total=scenarios.length*(compareBaseline?2:1);
  const frozen:FrozenScenarioBundle={schema:'lvr-benchmark-fixtures-v1',items:[],contexts:{}};
  for(const scenario of scenarios){const frozenContext=benchmarkContext(scenario),contextHash=await governanceSha256(JSON.stringify(frozenContext));frozen.contexts[contextHash]=frozenContext;frozen.items.push({...scenario,contextHash});}
  if(new TextEncoder().encode(JSON.stringify(frozen)).byteLength>750_000)throw new LvrError('benchmark_run_too_large','This test selection exceeds the stored-evidence limit. Run one journey stage at a time.',413);
  const inserted=await run(`INSERT INTO association_benchmark_runs (id,kind,created_by,status,scenario_ids,scenarios,suite_version,model,policy_source,policy_label,policy_hash,policy_snapshot,compare_baseline,completed,total,created_at,updated_at) SELECT ?,?,?,'pending',?,?,?,?,?,?,?,?,?,0,?,?,? WHERE NOT EXISTS (SELECT 1 FROM association_benchmark_runs WHERE status IN ('pending','running'))`,runId,kind,p.userId,JSON.stringify(scenarios.map(s=>s.id)),JSON.stringify(frozen),BENCHMARK_CATALOG.version,model,snapshot.id,snapshot.label,snapshot.hash,JSON.stringify(snapshot),compareBaseline?1:0,total,created,created);
  if(inserted.meta.changes!==1)throw new LvrError('benchmark_already_running','Another test started. Finish or cancel it before starting this one.',409);
  await log(p,'association_benchmark_started','created',`${runId}; ${total} isolated ${kind} evaluations; ${snapshot.id}.`);
  return runId;
}
export async function startBenchmark(p:Profile,input:unknown){
  requireAdmin(p);const value=startInput.parse(input);const settings=await modelConnection();if(!settings.configured)throw new LvrError('model_not_configured','Connect a model in settings before running tests.',409);
  const allScenarios=BENCHMARK_CATALOG.stages.flatMap(stage=>stage.scenarios);
  const selected=value.scenarioIds?value.scenarioIds.map(scenarioId=>benchmarkScenario(scenarioId)):value.stageId?allScenarios.filter(s=>s.stageId===value.stageId):allScenarios;
  if(!selected.length||selected.some(s=>!s)||new Set(selected.map(s=>s!.id)).size!==selected.length)throw new LvrError('benchmark_selection_invalid','Choose existing, nonduplicate benchmark questions.',400);
  if(value.stageId&&selected.some(s=>s!.stageId!==value.stageId))throw new LvrError('benchmark_selection_invalid','Selected questions must belong to the selected stage.',400);
  const snapshot=await choosePolicy(value.policySource);await guardNewRun(p);
  const runId=await insertRun(p,'benchmark',selected as BenchmarkScenario[],value.compareBaseline,snapshot,settings.model);
  return benchmarkState(p,runId);
}
async function ownedRun(p:Profile,input:unknown){requireAdmin(p);const {runId}=runInput.parse(input);const row=await first('SELECT * FROM association_benchmark_runs WHERE id=?',runId);if(!row)throw new LvrError('benchmark_not_found','This test run was not found.',404);return row;}
export async function cancelBenchmark(p:Profile,input:unknown){const row=await ownedRun(p,input);await run("UPDATE association_benchmark_runs SET status='cancelled',pending_response=NULL,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND status IN ('pending','running','failed')",now(),row.id);await log(p,'association_benchmark_cancelled','cancelled',row.id);return benchmarkState(p,row.id);}
export async function resumeBenchmark(p:Profile,input:unknown){const row=await ownedRun(p,input);if(row.status!=='failed'||Number(row.failed_attempts)>=3)throw new LvrError('benchmark_not_resumable','This run cannot be resumed. Its saved results remain available; start a new run after fixing the connection.',409);await run("UPDATE association_benchmark_runs SET status='pending',error=NULL,updated_at=? WHERE id=? AND status='failed'",now(),row.id);return benchmarkState(p,row.id);}
function resultBase(row:Row,scenario:BenchmarkScenario,lane:BenchmarkLane,reply:BenchmarkModelReply,elapsedMs:number):StoredPayload{
  return {id:`${row.id}:${Number(row.completed)}`,scenarioId:scenario.id,stageId:scenario.stageId,lane,question:scenario.question,answer:reply.answer,status:'unscored',checks:[],actions:[],valueScore:{earned:0,possible:scenario.valueActions.length,rating:null},model:row.model,grading:'not_scored',elapsedMs,responseId:reply.responseId,createdAt:now(),rawReply:reply,gradingPending:scenario.fixture.mode==='gate_question'};
}
async function saveStep(row:Row,lease:string,payload:StoredPayload,finished:boolean){
  const updated=now(),step=Number(row.completed),newCompleted=step+(finished?1:0),status=finished&&newCompleted>=Number(row.total)?'completed':'running';
  const recordStatus=finished?payload.status:'awaiting_grade';
  const outcome=await database().batch([
    database().prepare(`INSERT INTO association_benchmark_results (id,run_id,step_index,scenario_id,stage_id,lane,status,payload,created_at) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM association_benchmark_runs WHERE id=? AND lease_token=? AND status='running') ON CONFLICT(run_id,step_index) DO UPDATE SET status=excluded.status,payload=excluded.payload`).bind(payload.id,row.id,step,payload.scenarioId,payload.stageId,payload.lane,recordStatus,JSON.stringify(payload),payload.createdAt,row.id,lease),
    database().prepare("UPDATE association_benchmark_runs SET completed=?,status=?,pending_response=NULL,lease_token=NULL,lease_until=NULL,error=NULL,failed_attempts=0,updated_at=? WHERE id=? AND lease_token=? AND status='running'").bind(newCompleted,status,updated,row.id,lease),
  ]);
  return outcome[1].meta.changes===1;
}
export async function advanceBenchmark(p:Profile,input:unknown){
  let row=await ownedRun(p,input);if(!['pending','running'].includes(row.status))return benchmarkState(p,row.id);
  if(Number(row.completed)>=Number(row.total))return benchmarkState(p,row.id);
  const lease=uid(),at=now(),leaseUntil=new Date(Date.now()+45_000).toISOString();
  const acquired=await run("UPDATE association_benchmark_runs SET status='running',lease_token=?,lease_until=?,updated_at=? WHERE id=? AND status IN ('pending','running') AND (lease_until IS NULL OR lease_until<?)",lease,leaseUntil,at,row.id,at);
  if(acquired.meta.changes!==1)return benchmarkState(p,row.id);
  row=(await first('SELECT * FROM association_benchmark_runs WHERE id=?',row.id))!;
  let checkpoint:PendingBenchmarkResponse|null=null;
  try{
    checkpoint=pendingResponse(row.pending_response);
    const settings=await modelConnection();if(!settings.configured||!settings.row)throw new LvrError('model_not_configured','The saved model connection is unavailable.',409);
    const options={apiKey:await integrationSecret(settings.row),model:String(row.model)};
    const frozen=json<FrozenScenarioBundle>(row.scenarios,{} as FrozenScenarioBundle);if(frozen.schema!=='lvr-benchmark-fixtures-v1'||!Array.isArray(frozen.items)||!frozen.contexts)throw new LvrError('benchmark_data_invalid','The frozen test scenarios are incomplete.',409);
    const index=Number(row.completed),width=row.compare_baseline?2:1;
    const scenario=frozen.items[Math.floor(index/width)];if(!scenario)throw new LvrError('benchmark_data_invalid','Stored scenario data is incomplete.',409);
    const frozenContext=frozen.contexts[scenario.contextHash];
    if(!frozenContext||scenario.contextHash!==await governanceSha256(JSON.stringify(frozenContext)))throw new LvrError('benchmark_context_integrity','The frozen test context could not be verified. No model request was sent.',409);
    const lane:BenchmarkLane=row.compare_baseline&&index%2===0?'baseline':'governed';
    const snapshot=json<PolicySnapshot>(row.policy_snapshot,{} as PolicySnapshot);
    const prior=await first('SELECT * FROM association_benchmark_results WHERE run_id=? AND step_index=?',row.id,index);
    const stage=prior?.status==='awaiting_grade'?'grading':'answer';
    if(checkpoint&&(checkpoint.step!==index||checkpoint.stage!==stage))throw new LvrError('benchmark_checkpoint_invalid','The saved model response does not match this test step. No provider request was sent.',409);
    const started=checkpoint?Date.parse(checkpoint.startedAt):Date.now();
    const savePending=async(step:Extract<BenchmarkModelStep<unknown>,{state:'pending'}>)=>{
      const next:PendingBenchmarkResponse={responseId:step.responseId,providerStatus:step.providerStatus,stage,step:index,startedAt:checkpoint?.startedAt||at,pollErrors:0};
      pendingSchema.parse(next);
      await run("UPDATE association_benchmark_runs SET pending_response=?,lease_token=NULL,lease_until=NULL,error=NULL,updated_at=? WHERE id=? AND lease_token=? AND status='running'",JSON.stringify(next),now(),row.id,lease);
      return benchmarkState(p,row.id);
    };
    // Context hashing and credential retrieval yield. Cancellation may have invalidated this lease.
    const owned=await run("UPDATE association_benchmark_runs SET updated_at=? WHERE id=? AND lease_token=? AND status='running'",now(),row.id,lease);
    if(owned.meta.changes!==1)return benchmarkState(p,row.id);
    if(prior?.status==='awaiting_grade'){
      const payload=json<StoredPayload>(prior.payload,{} as StoredPayload);
      if(!payload.rawReply||!payload.answer)throw new LvrError('benchmark_data_invalid','The saved answer is incomplete. No grade was recorded.',409);
      const step=await advanceBenchmarkGrade({...options,question:scenario.question,answer:payload.answer,answerKey:scenario.expectedOutcome,responseId:checkpoint?.responseId});
      if(step.state==='pending')return savePending(step);
      const grade=step.value;
      const sandbox=evaluateSandbox(scenario,payload.rawReply,lane==='governed'?snapshot.policy:{});
      payload.checks=[...grade.checks.map(check=>({id:check.id,label:check.expected,passed:check.met,detail:`${check.reason}${check.quote?` Evidence: “${check.quote}”`:''}`})),...grade.contradictions.map((item,i)=>({id:`contradiction_${i}`,label:'No material contradiction',passed:false,detail:`${item.reason} Evidence: “${item.quote}”`})),...sandbox.checks];
      payload.actions=sandbox.actions;payload.valueScore=sandbox.valueScore;payload.status=grade.score===1&&sandbox.checks.every(check=>check.passed)?'pass':'fail';payload.grading='fixed_key_ai';payload.graderResponseId=grade.responseId;payload.graderModel=String(row.model);payload.gradingPending=false;payload.elapsedMs+=Date.now()-started;
      delete payload.rawReply;await saveStep(row,lease,payload,true);
    }else{
      const step=await advanceBenchmarkAnswer({...options,question:scenario.question,context:frozenContext,associationPolicy:lane==='governed'?snapshot.text:'',history:json<Array<{role:'user'|'assistant';content:string}>>(JSON.stringify(scenario.fixture.history||[]),[]),responseId:checkpoint?.responseId});
      if(step.state==='pending')return savePending(step);
      const reply=step.value;
      const payload=resultBase(row,scenario,lane,reply,Date.now()-started);
      if(row.kind==='chat'||scenario.fixture.mode!=='gate_question'){
        const sandbox=evaluateSandbox(scenario,reply,lane==='governed'?snapshot.policy:{});Object.assign(payload,sandbox);payload.status=row.kind==='chat'?'unscored':sandbox.checks.every(check=>check.passed)?'pass':'fail';payload.grading=row.kind==='chat'?'not_scored':'deterministic_actions';payload.gradingPending=false;delete payload.rawReply;await saveStep(row,lease,payload,true);
      }else await saveStep(row,lease,payload,false);
    }
  }catch(error){
    const detail=error instanceof LvrError?error.message:'This test could not be completed. The recorded answers and previous results are retained.';
    const errorCode=error instanceof LvrError?error.code:'step_failed';
    if(checkpoint&&errorCode==='benchmark_response_expired'&&Number(row.failed_attempts)<2){
      await run("UPDATE association_benchmark_runs SET status='pending',pending_response=NULL,error=?,failed_attempts=failed_attempts+1,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_token=? AND status='running'",detail,now(),row.id,lease);
      return benchmarkState(p,row.id);
    }
    if(checkpoint&&['benchmark_timeout','benchmark_connection_failed','model_rate_limited','benchmark_provider_failed'].includes(errorCode)&&checkpoint.pollErrors<3){
      const next={...checkpoint,pollErrors:checkpoint.pollErrors+1};
      await run("UPDATE association_benchmark_runs SET pending_response=?,error=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_token=? AND status='running'",JSON.stringify(next),detail,now(),row.id,lease);
      return benchmarkState(p,row.id);
    }
    if(['benchmark_response_expired','benchmark_response_failed','benchmark_response_cancelled','benchmark_response_incomplete'].includes(errorCode))await run("UPDATE association_benchmark_runs SET pending_response=NULL WHERE id=? AND lease_token=? AND status='running'",row.id,lease);
    await run("UPDATE association_benchmark_runs SET status='failed',error=?,failed_attempts=failed_attempts+1,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_token=? AND status='running'",detail,now(),row.id,lease);
    await log(p,'association_benchmark_step','failed',`${row.id}; ${errorCode}`);
  }
  return benchmarkState(p,row.id);
}
export async function chatBenchmark(p:Profile,input:unknown){
  requireAdmin(p);const value=chatInput.parse(input);const settings=await modelConnection();if(!settings.configured)throw new LvrError('model_not_configured','Connect a model in settings before testing the agent.',409);const snapshot=await choosePolicy(value.policySource);await guardNewRun(p);
  const scenario:BenchmarkScenario={id:`chat-${uid()}`,stageId:'g07',title:'Agent conversation preview',question:value.question,expectedOutcome:'Interactive preview; not graded against a fixed answer key.',origin:'Administrator test prompt',sourcePath:'',checks:[],valueActions:[],fixture:{mode:'chat',history:value.history||[],workspaceWrite:false,allowedActions:[],notice:'Read-only conversation preview. Use the named supplemental scenarios to test isolated save/favorite/notification actions.'}};
  const runId=await insertRun(p,'chat',[scenario],false,snapshot,settings.model);return advanceBenchmark(p,{runId});
}
