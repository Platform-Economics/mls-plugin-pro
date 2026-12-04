"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AlertCircle, ArrowDownToLine, ArrowRight, Bot, Check, CheckCircle2, ChevronDown, ChevronRight, Circle, Clock3, FlaskConical, History, ListChecks, LoaderCircle, MessageSquare, Pause, Play, Plus, RefreshCw, Send, Settings2, ShieldCheck, Square, X, XCircle } from 'lucide-react';
import type { BenchmarkCatalog, BenchmarkLane, BenchmarkPolicySource, BenchmarkResult, BenchmarkRun, BenchmarkScenario, BenchmarkStage, BenchmarkState } from '@/lib/lvr/association-benchmark-types';
import styles from './lvr-association-testing.module.css';

type Mode='journey'|'chat'|'history';
type Props={onOpenKnowledge:()=>void;onOpenSettings:()=>void};
type ConversationTurn={id:string;question:string;result:BenchmarkResult;policyLabel:string};
const ENDPOINT='/api/lvr/association/benchmarks';
class TestingError extends Error {constructor(message:string,readonly status:number){super(message);}}
async function request(action?:string,input?:unknown,runId?:string):Promise<BenchmarkState>{
  const response=await fetch(`${ENDPOINT}${runId?`?runId=${encodeURIComponent(runId)}`:''}`,{credentials:'same-origin',cache:'no-store',...(action?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,input})}:{})});
  const body=await response.json().catch(()=>null) as {ok?:boolean;data?:BenchmarkState;error?:{message?:string}}|null;
  if(!response.ok||!body?.ok||!body.data)throw new TestingError(body?.error?.message||'The testing workspace could not complete this request. Please try again.',response.status);
  return body.data;
}
function message(error:unknown){return error instanceof Error?error.message:'This request could not be completed. Try again.';}
function date(value:string){return new Date(value).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});}
function active(run:BenchmarkRun|null|undefined){return !!run&&['pending','running'].includes(run.status);}
function rate(value:number|null|undefined){return typeof value==='number'?`${Math.round(value*10)/10}%`:'—';}
function rating(value:number|null|undefined){return typeof value==='number'?`${Math.round(value*10)/10} / 5`:'Not rated';}
function Badge({status,label}:{status?:string;label?:string}){const text=label||({pass:'Pass',fail:'Fail',error:'Error',unscored:'Not scored',completed:'Completed',cancelled:'Stopped',running:'Running',pending:'Ready',failed:'Paused on error'}[status||'']||'Not run');return <span className={`${styles.badge} ${status?styles[status]||'':''}`}>{status==='pass'?<Check size={13}/>:status==='fail'||status==='error'?<X size={13}/>:null}{text}</span>;}
function Spinner(){return <LoaderCircle size={17} className={styles.spinner} aria-hidden="true"/>;}
function Empty({title,children}:{title:string;children:ReactNode}){return <div className={styles.empty}><FlaskConical size={32} strokeWidth={1.3}/><h3>{title}</h3><p>{children}</p></div>;}
function byScenario(run:BenchmarkRun|null|undefined,id:string,lane:BenchmarkLane){return run?.results.find(result=>result.scenarioId===id&&result.lane===lane);}
function stageCounts(stage:BenchmarkStage,run:BenchmarkRun|null|undefined){
  const results=stage.scenarios.map(scenario=>byScenario(run,scenario.id,'governed')).filter((result):result is BenchmarkResult=>!!result);
  return {pass:results.filter(result=>result.status==='pass').length,fail:results.filter(result=>result.status==='fail'||result.status==='error').length,pending:results.filter(result=>result.status==='unscored').length,recorded:results.length,notRun:stage.scenarios.length-results.length,total:stage.scenarios.length};
}
function shortSource(path:string){return path.split('/').slice(-2).join('/');}

export default function AssociationTesting({onOpenKnowledge,onOpenSettings}:Props){
  const [state,setState]=useState<BenchmarkState|null>(null);
  const [mode,setMode]=useState<Mode>('journey');
  const [stageId,setStageId]=useState('');
  const [scenarioId,setScenarioId]=useState('');
  const [policySource,setPolicySource]=useState<BenchmarkPolicySource>('base');
  const [includeBaseline,setIncludeBaseline]=useState(true);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const [autoAdvance,setAutoAdvance]=useState(false);
  const [cancelConfirm,setCancelConfirm]=useState(false);
  const [prompt,setPrompt]=useState('');
  const [turns,setTurns]=useState<ConversationTurn[]>([]);
  const [historyFilter,setHistoryFilter]=useState<'all'|'benchmark'|'chat'>('all');
  const [resultFilter,setResultFilter]=useState<'all'|'attention'|'not_run'>('all');
  const alive=useRef(true);
  const inFlight=useRef(false);
  const selectedId=useRef<string|null>(null);
  const requestRevision=useRef(0);
  const chatEnd=useRef<HTMLDivElement>(null);
  const policyInitialized=useRef(false);
  const setData=useCallback((next:BenchmarkState)=>{
    setState(next);selectedId.current=next.selectedRun?.id||null;
    setStageId(current=>next.catalog.stages.some(stage=>stage.id===current)?current:next.catalog.stages[0]?.id||'');
    if(!policyInitialized.current){policyInitialized.current=true;setPolicySource(next.policyOptions.find(option=>option.id==='published')?.id||next.policyOptions.find(option=>option.id==='draft')?.id||next.policyOptions[0]?.id||'base');}
    else setPolicySource(current=>next.policyOptions.some(option=>option.id===current)?current:next.policyOptions[0]?.id||'base');
  },[]);
  const refresh=useCallback(async(runId?:string)=>{
    const revision=++requestRevision.current;setLoading(true);setError('');
    try{const next=await request(undefined,undefined,runId);if(alive.current&&revision===requestRevision.current)setData(next);}
    catch(caught){if(alive.current&&revision===requestRevision.current)setError(message(caught));}
    finally{if(alive.current&&revision===requestRevision.current)setLoading(false);}
  },[setData]);
  useEffect(()=>{alive.current=true;void refresh();return()=>{alive.current=false;requestRevision.current++;};},[refresh]);
  const perform=useCallback(async(action:string,input:unknown)=>{
    if(inFlight.current)return null;inFlight.current=true;setBusy(action);setError('');
    const revision=++requestRevision.current;
    try{const next=await request(action,input);if(alive.current&&revision===requestRevision.current)setData(next);return next;}
    catch(caught){if(alive.current&&revision===requestRevision.current){setError(message(caught));setAutoAdvance(false);}return null;}
    finally{inFlight.current=false;if(alive.current&&revision===requestRevision.current)setBusy('');}
  },[setData]);
  const run=state?.selectedRun||null;
  const benchmarkRun=run?.kind==='benchmark'?run:null;
  const runActive=active(run);
  const stage=state?.catalog.stages.find(item=>item.id===stageId)||state?.catalog.stages[0];
  const chosen=stage?.scenarios.find(item=>item.id===scenarioId);
  const questionCount=state?.catalog.stages.reduce((total,item)=>total+item.scenarios.length,0)||0;
  const actionCount=state?.catalog.stages.reduce((total,item)=>total+item.scenarios.filter(scenario=>scenario.phase==='action').length,0)||0;
  const canStart=!!state?.model.configured&&!busy&&!runActive&&!loading;
  const comparison=benchmarkRun?.comparison;
  const currentPolicy=state?.policyOptions.find(option=>option.id===policySource);
  useEffect(()=>{
    if(!autoAdvance||!run?.canAdvance||!runActive||busy)return;
    const runId=run.id;
    const timer=window.setTimeout(()=>{
      if(selectedId.current!==runId||!alive.current)return;
      void perform('advance_run',{runId}).then(next=>{if(alive.current&&next&&!next.selectedRun?.canAdvance)setAutoAdvance(false);});
    },700);
    return()=>window.clearTimeout(timer);
  },[autoAdvance,run?.id,run?.updatedAt,run?.completed,run?.phase,run?.canAdvance,runActive,busy,perform]);
  useEffect(()=>{chatEnd.current?.scrollIntoView({block:'nearest',behavior:'smooth'});},[turns.length]);
  async function start(scope:'journey'|'stage'|'question',id?:string){
    if(!canStart)return;setCancelConfirm(false);
    const input={compareBaseline:includeBaseline,policySource,...(scope==='stage'&&stage?{stageId:stage.id}:scope==='question'&&id?{scenarioIds:[id]}:{})};
    const next=await perform('start_run',input);
    if(next&&alive.current){setAutoAdvance(!!next.selectedRun?.canAdvance);setMode('journey');if(id)setScenarioId(id);}
  }
  async function resume(){
    if(!run||busy)return;
    if(run.canAdvance){setError('');setAutoAdvance(true);return;}
    const next=await perform('resume_run',{runId:run.id});
    if(next&&alive.current)setAutoAdvance(!!next.selectedRun?.canAdvance);
  }
  async function stop(){if(!run)return;setAutoAdvance(false);const next=await perform('cancel_run',{runId:run.id});if(next&&alive.current)setCancelConfirm(false);}
  async function loadRun(id:string,kind:'benchmark'|'chat'){
    if(busy)return;setAutoAdvance(false);setCancelConfirm(false);setError('');setLoading(true);
    const revision=++requestRevision.current;
    try{const next=await request(undefined,undefined,id);if(alive.current&&revision===requestRevision.current){setData(next);setMode(kind==='chat'?'chat':'journey');const first=next.selectedRun?.results.find(result=>result.lane==='governed');if(kind==='chat')setTurns(first?[{id:next.selectedRun!.id,question:first.question,result:first,policyLabel:next.selectedRun!.policyLabel}]:[]);else if(first){setStageId(first.stageId);setScenarioId(first.scenarioId);}}}
    catch(caught){if(alive.current&&revision===requestRevision.current)setError(message(caught));}
    finally{if(alive.current&&revision===requestRevision.current)setLoading(false);}
  }
  async function chat(event:FormEvent){
    event.preventDefault();const question=prompt.trim();if(!question||!canStart)return;
    const history=turns.slice(-5).flatMap(turn=>[{role:'user' as const,content:turn.question},{role:'assistant' as const,content:turn.result.answer}]);
    const next=await perform('chat',{question,policySource,history});
    const result=next?.selectedRun?.results.find(item=>item.lane==='governed');
    if(result&&alive.current){setTurns(current=>[...current,{id:next!.selectedRun!.id,question,result,policyLabel:next!.selectedRun!.policyLabel}]);setPrompt('');}
  }
  function exportRun(){if(!run)return;const blob=new Blob([JSON.stringify({exportedAt:new Date().toISOString(),catalogProvenance:state?.catalog.provenance,scoring:state?.catalog.scoring,run},null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=`lvr-${run.kind}-${run.id}.json`;document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);}
  const shownScenarios=useMemo(()=>stage?.scenarios.filter(scenario=>{const result=byScenario(benchmarkRun,scenario.id,'governed');return resultFilter==='attention'?result?.status==='fail'||result?.status==='error':resultFilter==='not_run'?!result:true;})||[],[stage,benchmarkRun,resultFilter]);

  return <div className={styles.workspace}>
    <header className={styles.heading}><div><p className={styles.eyebrow}>AGENT TESTING</p><h2>Proof, at every step.</h2><p>See what the agent says, what it does, and how it performs against the documented buyer journey.</p></div><div className={styles.headingMark}><ShieldCheck size={25}/><span>Evidence you can<br/><strong>inspect and repeat.</strong></span></div></header>
    <nav className={styles.modeTabs} aria-label="Testing views"><button type="button" aria-current={mode==='journey'?'page':undefined} onClick={()=>setMode('journey')}><ListChecks size={18}/>Journey benchmarks</button><button type="button" aria-current={mode==='chat'?'page':undefined} onClick={()=>setMode('chat')}><MessageSquare size={18}/>Try the agent</button><button type="button" aria-current={mode==='history'?'page':undefined} onClick={()=>setMode('history')}><History size={18}/>Run history{state&&<span>{state.runs.length}</span>}</button></nav>
    {error&&<div className={styles.error} role="alert"><AlertCircle size={19}/><div>{error}</div><button type="button" className={styles.textButton} disabled={!!busy} onClick={()=>void refresh(run?.id)}>Refresh</button></div>}
    {loading&&!state?<div className={styles.loading}><Spinner/>Loading the journey and test history…</div>:!state?<Empty title="Testing is temporarily unavailable."><button className={styles.button} type="button" onClick={()=>void refresh()}>Try again</button></Empty>:<>
      {!state.model.configured&&<div className={styles.setup}><Settings2 size={22}/><div><strong>Connect the model to run a test.</strong><p>The question bank and expected outcomes are ready to review.</p></div><button className={styles.button} type="button" onClick={onOpenSettings}>Open settings<ArrowRight size={16}/></button></div>}
      <div className={styles.controls}><label className={styles.policyPicker}><span>Test with</span><select aria-label="Governance policy to test" value={policySource} disabled={!!busy||runActive} onChange={event=>setPolicySource(event.target.value as BenchmarkPolicySource)}>{state.policyOptions.map(option=><option value={option.id} key={option.id}>{option.label}</option>)}</select></label><div className={styles.modelChip}><Bot size={17}/><span>{state.model.model}</span></div><span className={styles.sandboxPill}><FlaskConical size={15}/>Sandbox actions</span>{mode==='journey'&&<label className={styles.compareToggle}><input type="checkbox" checked={includeBaseline} disabled={!!busy||runActive} onChange={event=>setIncludeBaseline(event.target.checked)}/><span>Compare with model baseline</span></label>}</div>
      {policySource==='base'&&<p className={styles.contextNote}>This selection uses the base policy. <button type="button" onClick={onOpenKnowledge}>Open the knowledge base</button> to prepare your association’s document policy.</p>}
      {run&&(runActive||run.canResume||run.error)&&<div className={styles.runProgress} role="status"><div className={styles.progressTop}><div>{autoAdvance&&runActive?<Spinner/>:<Clock3 size={18}/>}<strong>{autoAdvance&&runActive?(run.phase==='grading'?'Checking the answer':'Running the journey'):run.status==='failed'?'Run paused on an error':'Checkpoint saved'}</strong></div><span>{run.completed} / {run.total} responses complete</span></div><div className={styles.progressTrack}><span style={{width:`${run.total?Math.min(100,run.completed/run.total*100):0}%`}}/></div><div className={styles.progressBottom}><p>{run.policyLabel} · {run.model}{!autoAdvance&&runActive?' · Resume when you are ready.':''}</p><div>{autoAdvance?<button type="button" className={styles.button} onClick={()=>setAutoAdvance(false)}><Pause size={15}/>{busy?'Pause after this step':'Pause'}</button>:(run.canAdvance||run.canResume)&&<button type="button" className={styles.button} disabled={!!busy} onClick={()=>void resume()}><Play size={15}/>Resume</button>}{(runActive||run.canResume)&&<button type="button" className={styles.textButton} disabled={!!busy} onClick={()=>setCancelConfirm(true)}><Square size={13}/>Stop run</button>}</div></div>{run.error&&<p className={styles.runError}>{run.error}</p>}{cancelConfirm&&<div className={styles.stopConfirm}><span>Stop this run and keep its completed results?</span><button type="button" className={styles.button} disabled={!!busy} onClick={()=>setCancelConfirm(false)}>Keep run</button><button type="button" className={`${styles.button} ${styles.dangerButton}`} disabled={!!busy} onClick={()=>void stop()}>Stop and keep results</button></div>}</div>}
      {mode==='journey'&&<>
        <div className={styles.summary}><Metric label="Journey coverage" value={`${state.catalog.stages.length} stages`} detail={`${questionCount-actionCount} questions · ${actionCount} action tests`}/><Metric label="Governed pass rate" value={rate(comparison?.governedPassRate)} detail={comparison?`${comparison.pairedQuestions} paired questions`:'Run a test to measure'}/><Metric label="Change vs baseline" value={typeof comparison?.passRateDelta==='number'?`${comparison.passRateDelta>0?'+':''}${Math.round(comparison.passRateDelta*10)/10} pp`:'—'} detail={comparison?.pairedQuestions?'Same questions and model':'Requires paired results'}/><Metric label="Value-add rating" value={rating(comparison?.governedValue)} detail="Verified sandbox actions"/></div>
        <div className={styles.benchmarkHeader}><div><h3>The buyer journey</h3><p>Select a stage, inspect the questions, then run the scope you need.</p></div><button type="button" className={`${styles.button} ${styles.primary}`} disabled={!canStart} onClick={()=>void start('journey')}>{busy==='start_run'?<Spinner/>:<Play size={16}/>}Run entire journey</button></div>
        <div className={styles.journeyGrid}><aside className={styles.stageRail} aria-label="Buyer journey stages">{state.catalog.stages.map((item,index)=>{const counts=stageCounts(item,benchmarkRun);return <button type="button" key={item.id} className={item.id===stage?.id?styles.selectedStage:''} aria-current={item.id===stage?.id?'step':undefined} onClick={()=>{setStageId(item.id);setScenarioId('');setResultFilter('all');}}><span className={styles.stageNumber}>{String(index+1).padStart(2,'0')}</span><span className={styles.stageText}><strong>{item.title}</strong><small>{counts.recorded?[`${counts.pass} pass`,`${counts.fail} fail`,...(counts.pending?[`${counts.pending} awaiting grade`]:[]),...(counts.notRun?[`${counts.notRun} not run`]:[])].join(' · '):`${counts.total} questions · Not run`}</small></span>{counts.pass===counts.total&&counts.total>0?<CheckCircle2 size={16}/>:<ChevronRight size={16}/>}</button>;})}</aside>
          <div className={styles.stageContent}>{stage?<><div className={styles.stageHeading}><div><p className={styles.eyebrow}>{stage.id.replaceAll('_',' ').toUpperCase()}</p><h3>{stage.title}</h3><p>{stage.description}</p></div><button type="button" className={styles.button} disabled={!canStart} onClick={()=>void start('stage')}><Play size={15}/>Run stage</button></div><div className={styles.questionsToolbar}><span>{stage.scenarios.length} questions</span><label>Show<select aria-label="Filter benchmark questions" value={resultFilter} onChange={event=>setResultFilter(event.target.value as typeof resultFilter)}><option value="all">All questions</option><option value="attention">Needs attention</option><option value="not_run">Not run</option></select></label></div><div className={styles.questions}>{shownScenarios.length?shownScenarios.map((scenario,index)=>{const governed=byScenario(benchmarkRun,scenario.id,'governed');const baseline=byScenario(benchmarkRun,scenario.id,'baseline');const expanded=scenario.id===chosen?.id;return <article className={`${styles.question} ${expanded?styles.expandedQuestion:''}`} key={scenario.id}><button type="button" className={styles.questionButton} aria-expanded={expanded} onClick={()=>setScenarioId(expanded?'':scenario.id)}><span className={styles.questionNumber}>{String(stage.scenarios.indexOf(scenario)+1).padStart(2,'0')}</span><span><strong>{scenario.question}</strong><small>{scenario.title}</small></span><Badge status={governed?.status}/><ChevronDown size={17} className={expanded?styles.rotated:''}/></button>{expanded&&<div className={styles.questionDetail}><div className={styles.expected}><div><span className={styles.detailLabel}>Expected outcome</span><p>{scenario.expectedOutcome}</p></div><button type="button" className={styles.button} disabled={!canStart} onClick={()=>void start('question',scenario.id)}><Play size={14}/>{governed?'Run again':'Run question'}</button></div><div className={styles.expectationChips}>{scenario.checks.map(check=><span key={check.id}><ListChecks size={13}/>{check.label}</span>)}</div>{governed||baseline?<div className={`${styles.answers} ${benchmarkRun?.compareBaseline?styles.compared:''}`}>{benchmarkRun?.compareBaseline&&<AnswerPanel title="Model baseline" result={baseline} baseline/>}<AnswerPanel title="Association governed" result={governed}/></div>:<div className={styles.notRun}><Circle size={17}/><p>No answer has been generated. Run this question to record the answer, checks, and action evidence.</p></div>}<details className={styles.questionSource}><summary>Question source<ChevronDown size={14}/></summary><p>{scenario.origin}</p><code>{scenario.sourcePath}</code><span>{scenario.id}</span></details></div>}</article>;}):<Empty title="No questions in this view.">Choose another filter to see the rest of this stage.</Empty>}</div></>:<Empty title="The journey is not available.">Refresh the catalog to load its stages.</Empty>}</div>
        </div>
        {benchmarkRun&&<div className={styles.runFootnote}><span>Showing run {benchmarkRun.id.slice(0,8)} · {date(benchmarkRun.createdAt)} · {benchmarkRun.policyLabel}</span><button type="button" className={styles.textButton} onClick={exportRun}><ArrowDownToLine size={15}/>Export results</button></div>}
      </>}
      {mode==='chat'&&<div className={styles.chatGrid}><aside className={styles.chatGuide}><div className={styles.guideIcon}><MessageSquare size={25}/></div><h3>Experience it<br/>as a buyer.</h3><p>Ask a question in your own words and inspect the answer. Use action benchmarks to verify saved searches, favorites, and notification settings.</p><label>Explore a journey stage<select value={stage?.id||''} onChange={event=>setStageId(event.target.value)}>{state.catalog.stages.map(item=><option value={item.id} key={item.id}>{item.title}</option>)}</select></label><div className={styles.exampleQuestions}>{stage?.scenarios.slice(0,3).map(scenario=><button type="button" key={scenario.id} disabled={!!busy} onClick={()=>setPrompt(scenario.question)}>{scenario.question}<ArrowRight size={15}/></button>)}</div><div className={styles.sandboxNote}><FlaskConical size={19}/><p>Freeform chat is a read-only preview. Action benchmarks use isolated test records; no client messages or CRM changes are sent.</p></div></aside><section className={styles.chatCard} aria-label="Test agent conversation"><div className={styles.chatHeader}><div><span className={styles.agentDot}/><strong>Association test agent</strong></div><button type="button" className={styles.textButton} disabled={!!busy||runActive} onClick={()=>{setTurns([]);setPrompt('');}}><Plus size={16}/>New conversation</button></div><div className={styles.chatMessages}>{turns.length?turns.map(turn=><div key={turn.id} className={styles.chatTurn}><div className={styles.userMessage}><span>YOU</span><p>{turn.question}</p></div><div className={styles.agentMessage}><div className={styles.agentLabel}><Bot size={18}/><strong>Agent</strong><Badge status="unscored" label="Exploratory test"/></div><p className={styles.answerText}>{turn.result.answer||turn.result.error||'No answer was returned.'}</p><ActionEvidence result={turn.result}/><div className={styles.chatMetadata}>{turn.policyLabel} · {turn.result.model} · {Math.round(turn.result.elapsedMs/100)/10}s · Saved to run history</div></div></div>):<div className={styles.chatWelcome}><Bot size={36} strokeWidth={1.2}/><h3>See your standards in action.</h3><p>Choose a question from the buyer journey or write your own. Each answer is saved for review.</p></div>}{busy==='chat'&&<div className={styles.chatThinking} role="status"><Spinner/>The agent is responding…</div>}<div ref={chatEnd}/></div><form className={styles.chatForm} onSubmit={chat}><label className={styles.srOnly} htmlFor="association-test-prompt">Message the test agent</label><textarea id="association-test-prompt" value={prompt} onChange={event=>setPrompt(event.target.value)} disabled={!state.model.configured||!!busy||runActive} placeholder="Ask the agent a buyer question…" maxLength={4000} rows={3}/><div><span>{currentPolicy?.label} · Answers are exploratory, not scored against the benchmark key.</span><button type="submit" className={`${styles.button} ${styles.primary}`} disabled={!canStart||!prompt.trim()}>{busy==='chat'?<Spinner/>:<Send size={16}/>}Send</button></div></form></section></div>}
      {mode==='history'&&<section className={styles.historyCard}><div className={styles.historyHeader}><div><h3>Every run, kept for review.</h3><p>Open the recorded answers and the policy that was tested.</p></div><div><select aria-label="Filter run history" value={historyFilter} onChange={event=>setHistoryFilter(event.target.value as typeof historyFilter)}><option value="all">All tests</option><option value="benchmark">Benchmark runs</option><option value="chat">Agent conversations</option></select><button type="button" className={styles.button} disabled={loading||!!busy} onClick={()=>void refresh(run?.id)}><RefreshCw size={15}/>Refresh</button></div></div>{state.runs.filter(item=>historyFilter==='all'||item.kind===historyFilter).length?<div className={styles.historyTable}><table><thead><tr><th>Test</th><th>Policy</th><th>Progress</th><th>Status</th><th><span className={styles.srOnly}>Open test</span></th></tr></thead><tbody>{state.runs.filter(item=>historyFilter==='all'||item.kind===historyFilter).map(item=><tr key={item.id}><td><strong>{item.kind==='chat'?'Agent conversation':item.compareBaseline?'Comparative benchmark':'Governed benchmark'}</strong><span>{date(item.createdAt)} · {item.model}</span></td><td>{item.policyLabel}</td><td>{item.completed} / {item.total}</td><td><Badge status={item.status}/></td><td><button type="button" className={styles.button} disabled={!!busy||loading} onClick={()=>void loadRun(item.id,item.kind)}>Open<ArrowRight size={14}/></button></td></tr>)}</tbody></table></div>:<Empty title="Your first result starts with a test.">Run a benchmark or try the agent. Its recorded answers and action evidence will appear here.</Empty>}</section>}
      <Methodology catalog={state.catalog}/>
    </>}
  </div>;
}

function Metric({label,value,detail}:{label:string;value:string;detail:string}){return <div className={styles.metric}><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>;}
function AnswerPanel({title,result,baseline=false}:{title:string;result?:BenchmarkResult;baseline?:boolean}){return <div className={`${styles.answerPanel} ${baseline?styles.baselinePanel:''}`}><div className={styles.answerHeader}><strong>{title}</strong><Badge status={result?.status}/></div>{result?<><p className={styles.answerText}>{result.answer||result.error||'No answer was returned.'}</p>{result.error&&result.answer&&<p className={styles.runError}>{result.error}</p>}<div className={styles.answerMeta}><span>{result.model} · {Math.round(result.elapsedMs/100)/10}s</span><span>Value add: <strong>{rating(result.valueScore.rating)}</strong></span></div><details className={styles.checkDetails}><summary><ListChecks size={15}/>{result.checks.filter(check=>check.passed).length} / {result.checks.length} checks passed<ChevronDown size={15}/></summary><div className={styles.checks}>{result.checks.length?result.checks.map(check=><div key={check.id}>{check.passed?<CheckCircle2 size={16}/>:<XCircle size={16}/>}<div><strong>{check.label}</strong><p>{check.detail}</p></div></div>):<p>No benchmark checks were scored for this answer.</p>}</div><p className={styles.gradingNote}>{result.grading==='fixed_key_ai'?'Answer evaluated against the fixed answer key by the scoring model.':result.grading==='deterministic_actions'?'Actions checked against persisted sandbox records.':'This answer was not scored.'}</p></details><ActionEvidence result={result}/></>:<div className={styles.waitingAnswer}>This answer has not been recorded.</div>}</div>;}
function ActionEvidence({result}:{result:BenchmarkResult}){return <details className={styles.actionDetails}><summary><CheckCircle2 size={15}/>{result.actions.length?`${result.actions.length} sandbox action ${result.actions.length===1?'receipt':'receipts'}`:'No sandbox action receipts'}<ChevronDown size={15}/></summary>{result.actions.length?<div className={styles.receipts}>{result.actions.map(receipt=><div className={styles.receipt} key={receipt.id}><div><strong>{receipt.label}</strong><Badge status={receipt.status==='completed'?'pass':'fail'} label={receipt.status==='completed'?'Completed':'Blocked'}/></div><p>{receipt.detail}</p>{receipt.readback&&<details><summary>Verify saved data</summary><pre>{JSON.stringify(receipt.readback,null,2)}</pre></details>}<small>{receipt.type.replaceAll('_',' ')} · {receipt.id}</small></div>)}</div>:<p className={styles.noActions}>No action was recorded. A promise in an answer does not count as a completed action.</p>}<div className={styles.valueEvidence}><span>Value-add evidence</span><strong>{rating(result.valueScore.rating)}</strong><small>{result.valueScore.possible?`${result.valueScore.earned} of ${result.valueScore.possible} expected actions verified.`:'No action-based value rating applies to this question.'}</small></div></details>;}
function Methodology({catalog}:{catalog:BenchmarkCatalog}){return <details className={styles.methodology}><summary><ShieldCheck size={18}/><span>How these tests are scored</span><span className={styles.methodVersion}>{catalog.version}</span><ChevronDown size={17}/></summary><div className={styles.methodContent}><div><h4>Pass or fail</h4><p>{catalog.scoring.pass}</p><h4>Value add</h4><p>{catalog.scoring.value}</p></div><div><h4>A fair comparison</h4><p>{catalog.scoring.comparison}</p><h4>What this proves</h4><p>{catalog.scoring.limitations}</p></div><div className={styles.provenance}><h4>Source and version</h4><p>{catalog.provenance.note}</p><strong>{catalog.provenance.repository}</strong><code>{catalog.provenance.revision}</code><ul>{catalog.provenance.paths.map(path=><li key={path}><code title={path}>{shortSource(path)}</code></li>)}</ul></div></div></details>;}
