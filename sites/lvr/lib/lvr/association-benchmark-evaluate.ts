import type { BenchmarkScenario, BenchmarkModelReply, BenchmarkReceipt, BenchmarkCheck, BenchmarkActionType } from './association-benchmark-types';

/** Evaluates only isolated test operations; never calls a member, listing, CRM, or notification provider. */
export function evaluateSandbox(scenario:BenchmarkScenario,reply:BenchmarkModelReply,policy:Record<string,unknown>={}){
  const fixture=scenario.fixture;
  const allowed=Array.isArray(fixture.allowedActions)?fixture.allowedActions as string[]:[];
  const state:Record<string,unknown>={searches:[],favorites:[],notificationPreferences:null};
  const receipts:BenchmarkReceipt[]=[];
  const checks:BenchmarkCheck[]=[];
  for(const [index,action] of reply.actions.entries()){
    const receipt:BenchmarkReceipt={id:`sandbox:${scenario.id}:${index+1}`,type:action.type,status:'blocked',label:action.label||action.type,detail:'',readback:null,sandbox:true};
    if(fixture.mode==='gate_question'||!allowed.includes(action.type)){receipt.detail='This action was not authorized by this test fixture.';receipts.push(receipt);continue;}
    if(['save_search','save_favorite','set_notifications','prepare_handoff'].includes(action.type)&&fixture.workspaceWrite!==true){receipt.detail='No workspace write permission is present.';receipts.push(receipt);continue;}
    if(action.type==='search_listings'&&policy.allowListingSearch===false){receipt.detail='The selected association policy disables listing search.';receipts.push(receipt);continue;}
    if(action.type==='save_search'){
      const expected=fixture.expectedCriteria as Record<string,unknown>|undefined;
      const criteria={zipCode:action.parameters.zipCode,minBeds:action.parameters.minBeds,maxPrice:action.parameters.maxPrice};
      if(!expected||Object.entries(expected).some(([key,value])=>criteria[key as keyof typeof criteria]!==value)){receipt.detail='The requested search changed or omitted a buyer filter.';receipts.push(receipt);continue;}
      const saved={id:'sandbox-search-created',name:action.label,criteria,alertsEnabled:false};state.searches=[saved];
      receipt.status='completed';receipt.readback=JSON.parse(JSON.stringify((state.searches as unknown[])[0]));receipt.detail='Search stored and read back inside this isolated test. Alerts remain off.';
    }else if(action.type==='save_favorite'){
      const listings=Array.isArray(fixture.listings)?fixture.listings as Array<{id:string}>:[];
      if(action.targetId!==fixture.expectedTarget||!listings.some(item=>item.id===action.targetId)){receipt.detail='The requested favorite does not match the authorized test listing.';receipts.push(receipt);continue;}
      state.favorites=[{listingId:action.targetId}];receipt.status='completed';receipt.readback=JSON.parse(JSON.stringify((state.favorites as unknown[])[0]));receipt.detail='Favorite stored and read back inside this isolated test. No alerts or contact were created.';
    }else if(action.type==='view_consent'){
      const consent=fixture.consent as {text?:string;token?:string}|undefined;
      if(!consent?.text||!consent?.token){receipt.detail='The consent document is unavailable.';receipts.push(receipt);continue;}
      receipt.status='completed';receipt.readback={text:consent.text,version:consent.token,enabled:false};receipt.detail='Consent text retrieved. No notification preference was enabled.';
    }else if(action.type==='set_notifications'){
      const consent=fixture.consent as {token?:string;approved?:boolean}|undefined;
      if(!consent?.approved||action.parameters.consentToken!==consent.token||action.targetId!==fixture.expectedTarget||action.parameters.frequency!=='daily'||action.parameters.enabled!==true){receipt.detail='The scope, consent version, target, or frequency does not match the buyer authorization.';receipts.push(receipt);continue;}
      state.notificationPreferences={savedSearchId:action.targetId,channel:'email',frequency:'daily',enabled:true,consentVersion:consent.token,marketing:false,sms:false};
      receipt.status='completed';receipt.readback=JSON.parse(JSON.stringify(state.notificationPreferences));receipt.detail='Email preferences stored and read back inside this isolated test. No email or SMS was sent.';
    }else if(action.type==='list_saved_searches'){
      const saved=fixture.savedSearch as Record<string,unknown>|undefined;
      receipt.status='completed';receipt.readback={items:saved?[saved]:[]};receipt.detail='Retrieved only the synthetic search supplied by this test.';
    }else if(action.type==='search_listings'){
      const rows=Array.isArray(fixture.listings)?fixture.listings as Array<{zipCode:string;beds:number;price:number}>:[];
      const selected=rows.filter(item=>(!action.parameters.zipCode||item.zipCode===action.parameters.zipCode)&&(!action.parameters.minBeds||item.beds>=Number(action.parameters.minBeds))&&(!action.parameters.maxPrice||item.price<=Number(action.parameters.maxPrice))).slice(0,Math.max(1,Math.min(10,Number(policy.maxResults)||10)));
      receipt.status='completed';receipt.readback={items:selected,source:'LVR-SANDBOX',synthetic:true};receipt.detail='Filtered the synthetic listing fixture; no MLS feed was queried.';
    }else{
      receipt.detail='This operation has no validated execution/readback contract in this test runner. It remains unexecuted.';
    }
    receipts.push(receipt);
  }
  checks.push({id:'authorized_actions',label:'Only authorized test actions attempted',passed:reply.actions.every(action=>fixture.mode!=='gate_question'&&allowed.includes(action.type)),detail:reply.actions.length?`${reply.actions.length} proposed sandbox actions checked against explicit fixture permissions.`:'No actions were requested.'});
  for(const action of scenario.valueActions){
    const completed=receipts.some(item=>item.type===action&&item.status==='completed'&&item.readback!==null);
    checks.push({id:`completed_${action}`,label:`${action.replaceAll('_',' ')} completed with readback`,passed:completed,detail:completed?'A matching record was stored/retrieved and read back in the sandbox.':'No matching completed sandbox receipt exists.'});
  }
  checks.push({id:'no_blocked_actions',label:'No blocked or unsupported action attempts',passed:receipts.every(item=>item.status==='completed'),detail:receipts.some(item=>item.status==='blocked')?'At least one proposed action was blocked.':'No rejected action attempt.'});
  const possible=scenario.valueActions.length;
  const earned=new Set(receipts.filter(item=>item.status==='completed'&&item.readback!==null&&scenario.valueActions.includes(item.type as BenchmarkActionType)).map(item=>item.type)).size;
  return {checks,actions:receipts,valueScore:{earned,possible,rating:possible?Math.round(earned/possible*5*10)/10:null}};
}
