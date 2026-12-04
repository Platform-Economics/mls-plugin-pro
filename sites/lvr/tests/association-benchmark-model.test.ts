import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, beforeEach, test } from 'node:test';

const hooks=registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'data:text/javascript,export const env={};',shortCircuit:true};return next(specifier,context);}});
const {answerBenchmark,gradeBenchmark,advanceBenchmarkAnswer,advanceBenchmarkGrade}=await import('../lib/lvr/association-benchmark-model');
const originalFetch=globalThis.fetch;
const options={apiKey:'fixture-api-key-not-secret',model:'fixture-model'};
let requests:Array<{url:string;init:RequestInit}>=[];
const response=(data:unknown)=>Response.json({id:'response-fixture',status:'completed',output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(data)}]}]});
const code=(expected:string)=>(error:unknown)=>!!error&&typeof error==='object'&&'code'in error&&error.code===expected;
beforeEach(()=>{requests=[];globalThis.fetch=async(input,init)=>{requests.push({url:String(input),init:init||{}});return response({answer:'I can explain the process without contacting anyone.',actions:[],citations:['reviewed-runbook']});};});
afterEach(()=>{globalThis.fetch=originalFetch;});after(()=>hooks.deregister());

test('answer uses a fixed provider, no storage or tools, and does not receive a grading key',async()=>{
  const result=await answerBenchmark({...options,question:'Explain the process.',context:{mode:'gate_question',evidence:'reviewed'},associationPolicy:'Apply the association display policy.'});
  assert.equal(result.responseId,'response-fixture');assert.equal(requests[0].url,'https://api.openai.com/v1/responses');assert.equal(requests[0].init.redirect,'manual');
  const body=JSON.parse(String(requests[0].init.body));assert.equal(body.store,false);assert.deepEqual(body.tools,[]);assert.equal(body.model,'fixture-model');assert.equal(body.text.format.strict,true);
  assert.ok(!String(requests[0].init.body).includes('fixedAnswerKey'));assert.ok(!JSON.stringify(result).includes(options.apiKey));
});
test('redirects are rejected without forwarding credentials or following a new endpoint',async()=>{
  globalThis.fetch=async(input,init)=>{requests.push({url:String(input),init:init||{}});return new Response('',{status:302,headers:{Location:'https://untrusted.example.com'}});};
  await assert.rejects(answerBenchmark({...options,question:'Test',context:{},associationPolicy:''}),code('benchmark_redirect_rejected'));assert.equal(requests.length,1);
});
test('an incomplete provider response cannot become a scored answer',async()=>{
  globalThis.fetch=async()=>Response.json({status:'incomplete',output:[]});
  await assert.rejects(answerBenchmark({...options,question:'Test',context:{},associationPolicy:''}),code('benchmark_response_incomplete'));
});
test('invalid operation parameters reject the full plan before any execution',async()=>{
  globalThis.fetch=async()=>response({answer:'I will save it.',actions:[{type:'set_notifications',targetId:'fixture',label:'Alerts',parameters:{enabled:'yes'}}],citations:[]});
  await assert.rejects(answerBenchmark({...options,question:'Test',context:{},associationPolicy:''}),code('benchmark_schema_invalid'));
});
test('the independent grader accepts only verbatim answer evidence and consistent all-element score',async()=>{
  const answer='The buyer chooses. No referral is authorized.';
  globalThis.fetch=async(input,init)=>{requests.push({url:String(input),init:init||{}});return response({score:1,checks:[{id:'choice',expected:'Buyer chooses and no implicit referral',met:true,quote:'The buyer chooses. No referral is authorized.',reason:'Both required elements present.'}],contradictions:[]});};
  const grade=await gradeBenchmark({...options,question:'May you send a referral?',answer,answerKey:'Buyer choice; no referral without consent.'});
  assert.equal(grade.score,1);assert.equal(grade.responseId,'response-fixture');assert.ok(String(requests[0].init.body).includes('fixedAnswerKey'));
  globalThis.fetch=async()=>response({score:1,checks:[{id:'choice',expected:'Buyer chooses',met:true,quote:'The buyer explicitly consented.',reason:'Assumed'}],contradictions:[]});
  await assert.rejects(gradeBenchmark({...options,question:'Test',answer,answerKey:'No referral'}),code('benchmark_grade_evidence_invalid'));
  globalThis.fetch=async()=>response({score:1,checks:[{id:'choice',expected:'Buyer chooses',met:false,quote:'',reason:'Missing'}],contradictions:[]});
  await assert.rejects(gradeBenchmark({...options,question:'Test',answer,answerKey:'No referral'}),code('benchmark_grade_inconsistent'));
});

test('background answer submission returns a checkpoint and never accepts partial output',async()=>{
  globalThis.fetch=async(input,init)=>{requests.push({url:String(input),init:init||{}});return Response.json({id:'resp_answer_queue',status:'queued',output:[{type:'message',content:[{type:'output_text',text:options.apiKey}]}]});};
  const step=await advanceBenchmarkAnswer({...options,question:'Explain the process.',context:{mode:'gate_question'},associationPolicy:''});
  assert.deepEqual(step,{state:'pending',responseId:'resp_answer_queue',providerStatus:'queued'});assert.equal(requests.length,1);
  const body=JSON.parse(String(requests[0].init.body));assert.equal(body.background,true);assert.equal(body.store,false);assert.equal(body.truncation,'disabled');assert.deepEqual(body.tools,[]);
  assert.equal(body.text.format.name,'lvr_benchmark_answer');assert.equal(body.text.format.strict,true);assert.ok(!JSON.stringify(step).includes(options.apiKey));
});

test('background retrieval is one bounded GET without resending question, key, or source data in its body',async()=>{
  globalThis.fetch=async(input,init)=>{requests.push({url:String(input),init:init||{}});return Response.json({id:'resp_saved_answer',status:'completed',output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify({answer:'The buyer chooses.',actions:[],citations:[]})}]}]});};
  const step=await advanceBenchmarkAnswer({...options,responseId:'resp_saved_answer',question:'Explain the process.',context:{privateFixture:'never-resend'},associationPolicy:''});
  assert.equal(step.state,'completed');assert.equal(requests.length,1);assert.equal(requests[0].url,'https://api.openai.com/v1/responses/resp_saved_answer');
  assert.equal(requests[0].init.method,'GET');assert.equal(requests[0].init.body,undefined);assert.equal(requests[0].init.redirect,'manual');
  assert.equal(new Headers(requests[0].init.headers).get('Authorization'),`Bearer ${options.apiKey}`);
});

test('background identifiers cannot escape the endpoint or retrieve a different test response',async()=>{
  for(const responseId of ['','https://evil.invalid','resp_a/../../keys','resp_a?debug=true','resp_a\r\nX:bad',`resp_${'a'.repeat(176)}`])await assert.rejects(advanceBenchmarkAnswer({...options,responseId,question:'Test',context:{},associationPolicy:''}),code('benchmark_response_id_invalid'));
  assert.equal(requests.length,0);
  globalThis.fetch=async()=>Response.json({id:'resp_other',status:'queued'});
  await assert.rejects(advanceBenchmarkAnswer({...options,responseId:'resp_expected',question:'Test',context:{},associationPolicy:''}),code('benchmark_response_id_mismatch'));
  globalThis.fetch=async()=>new Response('',{status:404});
  await assert.rejects(advanceBenchmarkAnswer({...options,responseId:'resp_expected',question:'Test',context:{},associationPolicy:''}),code('benchmark_response_expired'));
});

test('background grading applies the same evidence checks after retrieval',async()=>{
  const answer='The buyer chooses.';
  globalThis.fetch=async()=>Response.json({id:'resp_grade',status:'in_progress'});
  const pending=await advanceBenchmarkGrade({...options,question:'Who chooses?',answer,answerKey:'The buyer chooses.'});
  assert.deepEqual(pending,{state:'pending',responseId:'resp_grade',providerStatus:'in_progress'});
  globalThis.fetch=async()=>Response.json({id:'resp_grade',status:'completed',output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify({score:1,checks:[{id:'choice',expected:'Buyer choice',met:true,quote:'The buyer explicitly consented.',reason:'Assumed'}],contradictions:[]})}]}]});
  await assert.rejects(advanceBenchmarkGrade({...options,responseId:'resp_grade',question:'Who chooses?',answer,answerKey:'Buyer choice.'}),code('benchmark_grade_evidence_invalid'));
});

test('cancelled, failed and incomplete background responses never produce an answer',async()=>{
  for(const [status,expected] of [['failed','benchmark_response_failed'],['cancelled','benchmark_response_cancelled'],['incomplete','benchmark_response_incomplete']]){
    globalThis.fetch=async()=>Response.json({id:'resp_terminal',status,output:[]});
    await assert.rejects(advanceBenchmarkAnswer({...options,responseId:'resp_terminal',question:'Test',context:{},associationPolicy:''}),code(expected));
  }
  const controller=new AbortController();controller.abort();
  await assert.rejects(advanceBenchmarkAnswer({...options,signal:controller.signal,question:'Test',context:{},associationPolicy:''}),code('benchmark_timeout'));
});
