import { z } from 'zod';
import type { FeedPolicy, Profile } from './types';
import { all, first, json, log, LvrError, now, requireAdmin, run, uid, type Row } from './store';
import { BASELINE_POLICY, resolvePolicy } from './policy';
import { validateEndpoint } from './security';
import { prepareGovernanceForLaunch, advanceGovernanceGeneration, publishGovernance, retryGovernanceGeneration } from './governance-service';
import { governanceSha256, GOVERNANCE_COMPILER_VERSION, type GovernanceCompilation, type CompiledGovernanceRule } from './governance-types';
import { BENCHMARK_CATALOG } from './association-benchmark-catalog';
import { benchmarkState, startBenchmark, advanceBenchmark, resumeBenchmark, cancelBenchmark } from './association-benchmarks';
import { checkAssociationConnection, associationTestingMode } from './association-connection';
import { listingVendorSnapshot, readVendorListings, requireListingVendorCapability } from './marketplace';
import { releasePackageStatus } from './association-release-package';
import { ASSOCIATION_JOURNEY_VERSION, assessLaunchBenchmarks, launchPolicyHash, requiredDisplayFields, verifyListingSample, type FeedVerificationReceipt } from './association-launch';
import type { AssociationJourneyAction, AssociationJourneyStageId, AssociationJourneyState } from './association-journey-types';

const stageOrder: AssociationJourneyStageId[] = ['connect','documents','prepare','verify','publish','distribute'];
const titles = {connect:'Connect your association',documents:'Add governing documents',prepare:'Prepare your governed MLS',verify:'Verify the experience',publish:'Publish your platform',distribute:'Connect to ChatGPT'};
const requiredScenarios = BENCHMARK_CATALOG.stages.flatMap(stage => stage.scenarios.map(scenario => scenario.id));
const transientCodes = new Set(['provider_unavailable','feed_sample_unavailable','model_failed','benchmark_failed','publication_interrupted','publication_conflict','workflow_interrupted']);
const directorySetupHref = '/admin/members';
const vendorConnectionCodes=new Set(['listing_vendor_required','listing_connection_required','listing_capability_required','vendor_not_found','vendor_not_approved','vendor_not_ready','vendor_connection_required','vendor_fee_required','connection_test_required','connection_required','capability_unavailable','capability_not_approved','paid_activation_required','vendor_paused','connection_changed','vendor_changed']);
type Context = Awaited<ReturnType<typeof context>>;

function hasGoverningDocuments(documents:Row[]):boolean {
  return documents.some(document => !/Trestle[\s_-]*(?:for[\s_-]*)?(?:Multiple[\s_-]*Listing[\s_-]*Managers|Technology[\s_-]*Providers)|reference[\s_-]+guide/i.test(`${document.title || ''} ${document.filename || ''}`));
}
async function context(p:Profile) {
  requireAdmin(p);
  const [journey,documents,latestJob,published,model,base,directory,feed,testingMode]=await Promise.all([
    first("SELECT * FROM association_journeys WHERE id='association'"),
    all('SELECT * FROM governance_documents WHERE deleted_at IS NULL ORDER BY id'),
    first('SELECT * FROM governance_jobs ORDER BY created_at DESC,rowid DESC LIMIT 1'),
    first("SELECT p.* FROM governance_active a JOIN governance_publications p ON p.id=a.publication_id AND p.version=a.version WHERE a.id='association'"),
    first("SELECT * FROM integrations WHERE owner_id='association' AND kind='governance_model'"),
    first("SELECT data FROM policies WHERE id='association'"),
    first("SELECT * FROM integrations WHERE owner_id='association' AND kind='trestle'"),
    listingVendorSnapshot(p,'association'),
    associationTestingMode(),
  ]);
  let vendorIssue:AssociationJourneyState['issues'][number]|null=null;
  try { await requireListingVendorCapability(p,'listing.search','association'); }
  catch(error) { vendorIssue={code:error instanceof LvrError?error.code:'provider_unavailable',message:error instanceof LvrError?error.message:'The selected vendor’s access could not be verified.',action:'connect',href:'/association?tab=vendors'}; }
  const active=documents.filter(document=>document.active && document.status==='indexed');
  const manifest=active.map(document=>({id:document.id,hash:document.source_hash,textHash:document.text_hash}));
  const manifestHash=await governanceSha256(JSON.stringify(manifest));
  const basePolicy=resolvePolicy({...BASELINE_POLICY,...json<Partial<FeedPolicy>>(base?.data,{})});
  const {approved:_approved,approvedHosts:_hosts,sourceAgreement:_agreement,ruleVersion:_version,...configuredRestrictions}=basePolicy;
  const stableConnection=(row:Row|null)=>{
    if(!row)return null;
    const {capabilities:_capabilities,capabilityIssues:_issues,accountActive:_active,verifiedAt:_verifiedAt,verificationRevision:_verificationRevision,...settings}=json<Row>(row.config,{});
    return {id:row.id,kind:row.kind,endpoint:row.endpoint,clientId:row.client_id,credential:row.secret_cipher,config:settings,enabled:row.enabled};
  };
  // Capability checks and error diagnostics cannot restart document processing.
  // Replacing the endpoint, key, or provider configuration invalidates receipts.
  const providerRevision=feed?.revision || await governanceSha256('no-selected-vendor');
  const directoryRevision=await governanceSha256(JSON.stringify(stableConnection(directory)));
  const inputHash=await governanceSha256(JSON.stringify({manifest,providerRevision,directoryRevision,testingMode,model:json(model?.config,{}),modelRevision:model?.updated_at||null,configuredRestrictions,compiler:GOVERNANCE_COMPILER_VERSION,suite:BENCHMARK_CATALOG.version,journey:ASSOCIATION_JOURNEY_VERSION}));
  const sameInput=journey?.input_hash===inputHash;
  // A concurrent review must never replace the candidate owned by this journey.
  const job=sameInput && journey?.generation_id
    ? await first('SELECT * FROM governance_jobs WHERE id=?',journey.generation_id)
    : latestJob;
  const directoryConnected=!!directory?.enabled && !!directory?.secret_cipher && !!directory?.client_id;
  const feedConfigured=!!feed?.vendor?.mcpEndpoint && !!feed.connection?.enabled && !!feed.connection.secret_cipher && feed.vendor.capabilities.some(capability=>capability.key==='listing.search');
  return {journey,documents,active,manifestHash,job,published,model,basePolicy,directory,directoryConnected,feed,feedConfigured,providerRevision,inputHash,sameInput,testingMode,vendorIssue};
}
function issueAction(code:string):AssociationJourneyState['issues'][number]['action'] {
  if (code.includes('model')) return 'settings';
  if(vendorConnectionCodes.has(code))return 'connect';
  if (['provider_unavailable','feed_sample_unavailable','listing_connection_required','listing_vendor_required','vendor_not_approved','vendor_connection_required','vendor_fee_required','directory_connection_required','directory_access_required'].includes(code)) return 'connect';
  if (['governance_blocked','feed_display_incomplete','source_required','source_not_ready'].includes(code)) return 'documents';
  if (code==='benchmark_checks_failed') return 'none';
  return transientCodes.has(code)?'retry':'none';
}
function connectionIssue(c:Context):AssociationJourneyState['issues'][number]|null {
  if(c.testingMode)return null;
  if(!c.directoryConnected)return {code:'directory_connection_required',message:'Connect the association’s Trestle account.',detail:'Your Admin account can complete this step. Enter the association’s TRESTLE_CLIENT_ID, TRESTLE_CLIENT_SECRET, and TRESTLE_API_URL.',action:'connect',href:directorySetupHref};
  if(c.directory?.status!=='connected' || c.directory.last_error)return {code:'directory_access_required',message:'Verify the association’s credentials.',detail:c.directory?.last_error ? String(c.directory.last_error).slice(0,500) : 'Check the connection to confirm that the association’s account is active.',action:'connect',href:directorySetupHref};
  return null;
}
function directoryAccessRepaired(c:Context):boolean {
  return c.sameInput && !connectionIssue(c) && (c.journey?.error_code==='directory_access_required' || vendorConnectionCodes.has(String(c.journey?.error_code)) && !c.vendorIssue);
}
async function resultChecks(c:Context) {
  const compilation=c.job?json<GovernanceCompilation|null>(c.job.compilation,null):null;
  const policy=compilation?.policy || (c.published?json<FeedPolicy>(c.published.policy,BASELINE_POLICY):null);
  const rules=compilation?.rules || (c.published?json<CompiledGovernanceRule[]>(c.published.rules,[]):[]);
  if(!c.journey?.benchmark_id || !policy) return null;
  const row=await first('SELECT * FROM association_benchmark_runs WHERE id=?',c.journey.benchmark_id);
  if(!row) return null;
  const records=await all('SELECT payload FROM association_benchmark_results WHERE run_id=? ORDER BY step_index',row.id);
  const results=records.map(record=>json<{scenarioId:string;lane:'baseline'|'governed';status:'pass'|'fail'|'error'|'unscored'}>(record.payload,{} as never));
  const checks=assessLaunchBenchmarks({runStatus:row.status,policyHash:row.policy_hash,expectedPolicyHash:await launchPolicyHash(policy,rules),suiteVersion:row.suite_version,expectedSuiteVersion:BENCHMARK_CATALOG.version,requiredScenarioIds:requiredScenarios,results});
  return {...checks,runId:row.id as string,status:row.status as string};
}

export async function getAssociationJourney(p:Profile):Promise<AssociationJourneyState> {
  const c=await context(p), row=c.journey, connection=connectionIssue(c);
  const sourceReady=hasGoverningDocuments(c.active) && !c.documents.some(document=>document.active && document.status!=='indexed');
  const jobCurrent=c.sameInput && !!c.job && row?.generation_id===c.job.id && c.job.manifest_hash===c.manifestHash;
  const generationDone=jobCurrent && ['ready','blocked','published'].includes(c.job!.status);
  const checks=c.sameInput?await resultChecks(c):null;
  const receipt=json<Partial<FeedVerificationReceipt>>(row?.provider_receipt,{});
  const verifiedRelease=!connection && !c.vendorIssue && c.sameInput && row?.status==='published' && row.published_version===c.published?.version && receipt.providerRevision===c.providerRevision && receipt.displayVerified && checks?.complete;
  let status:AssociationJourneyState['status']='running';
  let current:AssociationJourneyStageId=c.sameInput?(row?.stage||'prepare'):'prepare';
  const issues:AssociationJourneyState['issues']=[];
  if(connection){status='needs_connection';current='connect';issues.push(connection);}
  else if(!sourceReady){status='needs_documents';current='documents';issues.push({code:'source_required',message:'Add the documents that govern your MLS.',detail:'Upload the applicable agreements and display requirements. Technical guides can remain reference documents.',action:'documents'});}
  else if(!c.model?.secret_cipher){status='blocked';current='prepare';issues.push({code:'model_required',message:'Connect document processing.',detail:'Save the model connection in platform settings to prepare governance from the uploaded documents.',action:'settings',href:'/association?tab=settings'});}
  else if(row?.paused){status='paused';}
  else if(c.sameInput && row && ['verify','publish','distribute'].includes(row.stage) && c.vendorIssue){status='blocked';current=row.stage==='distribute'?'verify':row.stage;issues.push(c.vendorIssue);}
  else if(verifiedRelease){status='published';current='distribute';}
  else if(c.sameInput && row?.status==='blocked' && !directoryAccessRepaired(c)){
    status='blocked';const code=String(row.error_code||'workflow_interrupted');
    issues.push({code,message:String(row.error||'The current step needs attention.'),action:issueAction(code),...(code==='benchmark_checks_failed'?{href:'/association?tab=testing'}:code.startsWith('directory_')?{href:directorySetupHref}:vendorConnectionCodes.has(code)?{href:'/association?tab=vendors'}:{})});
  } else if(!c.sameInput || !row){current='connect';}
  const accessVerified=c.sameInput && receipt.providerRevision===c.providerRevision && !!receipt.accessVerified;
  const completed = {
    connect:!connection, documents:sourceReady, prepare:!!generationDone && c.job?.status!=='blocked',
    verify:!!checks?.complete && !!receipt.displayVerified, publish:!!verifiedRelease, distribute:false,
  };
  const stages=stageOrder.map(id=>({id,title:titles[id],status:completed[id]?'complete' as const:id===current?status==='blocked'||status==='needs_connection'||status==='needs_documents'?'blocked' as const:status==='running'?'running' as const:'current' as const:'pending' as const,
    ...(completed[id]?{summary:id==='connect'?c.testingMode?'Las Vegas testing: connection test skipped.':'Association credentials accepted; account active.':id==='documents'?c.active.length+' indexed documents.':id==='prepare'?'Rules prepared from source evidence.':id==='verify'?'Required release checks passed.':'Version '+c.published?.version+' published.'}:{})}));
  const canStart=!connection && sourceReady && !!c.model?.secret_cipher && !row?.paused && (!row || !c.sameInput || row.status==='pending' || directoryAccessRepaired(c));
  const updatedAt=String(row?.updated_at||c.job?.updated_at||c.published?.published_at||p.updatedAt||now());
  const state:AssociationJourneyState={
    authorization:{role:'admin',canManageAssociation:true},
    status,currentStage:current,stages,issues,canStart,
    canRetry:status==='blocked' && transientCodes.has(String(row?.error_code)),
    canPause:status==='running' && !!row && !row.paused,
    canResume:status==='paused',updatedAt,candidateDocumentIds:c.active.map(document=>document.id),
    connection:{status:connection?'required':'connected',provider:'Trestle',label:connection?.message||(c.testingMode?'Las Vegas testing: connection test skipped.':'Association account active.'),href:connection?.href||directorySetupHref,actionLabel:connection?.code==='directory_access_required'?'Check association connection':'Configure association connection',testingMode:c.testingMode,testSkipped:c.testingMode},
  };
  if(c.published) state.activeRelease={version:Number(c.published.version),publishedAt:c.published.published_at,summary:verifiedRelease?'Governed MLS is online.':'Published rules retained while this platform release is verified.',documents:json<Array<{id:string;sha256:string}>>(c.published.source_manifest,[]).map(item=>({id:item.id,sha256:item.sha256}))};
  if(checks) state.checks={passed:checks.passed,failed:checks.failed,pending:checks.pending,total:checks.total,runId:checks.runId};
  if(status==='running') {
    const generation=jobCurrent?c.job:null;
    const processingTotal=generation?Number(generation.chunk_count)+2:0;
    state.activity={label:current==='connect'?'Verifying your provider connections':current==='verify'?'Testing the governed experience':current==='publish'?'Publishing the verified release':'Preparing governance from your documents',
      detail:current==='connect'?c.testingMode?'Continuing with the existing feed in Las Vegas testing mode.':'Checking the association’s account credentials.':current==='verify'?'Recorded answers and results are saved after each question.':'Each completed section is saved and reused.',
      completed:current==='verify'?checks?.passed||0:generation?Number(generation.next_chunk)+(generation.status==='compiling'?1:generationDone?2:0):0,
      total:current==='verify'?requiredScenarios.length:processingTotal,
      durable:!!row?.background_heartbeat && Date.now()-Date.parse(row.background_heartbeat)<20*60_000};
  }
  if(c.published) {
    const pkg=await releasePackageStatus(p);
    state.distribution={chatgptStatus:'unavailable',mcpUrl:pkg.mcpUrl,packageStatus:pkg.status,downloadUrl:pkg.downloadAvailable?pkg.downloadUrl:undefined,marketplaceStatus:'Not submitted'};
  }
  return state;
}

async function readFeed(p:Profile,c:Context) {
  if(!c.feed || !c.feedConfigured)throw new LvrError('listing_vendor_required','Choose and connect an approved MLS vendor in the association’s Vendors page. Your account connection and prepared governance are saved.',409);
  return readVendorListings(p,{limit:3},'association');
}
function derivedBase(c:Context):FeedPolicy {
  const sourceAgreement=c.active.map(document=>String(document.id)+'@'+String(document.source_hash).slice(0,16)).join('; ').slice(0,1000);
  const providerHosts=c.feed?.endpoint && c.feed.vendor?.status==='approved'?[new URL(validateEndpoint(c.feed.endpoint)).hostname]:[];
  const version=Number(c.published?.version||0)+1;
  return resolvePolicy({...c.basePolicy,approved:true,sourceAgreement,ruleVersion:'LVR governed release '+version,approvedHosts:[...new Set([...c.basePolicy.approvedHosts,...providerHosts])]});
}
async function block(p:Profile,lease:string,code:string,message:string) {
  await run("UPDATE association_journeys SET status='blocked',error_code=?,error=?,retry_count=retry_count+1,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND lease_token=?",code,message.slice(0,2000),now(),lease);
  await log(p,'association_launch',code,message.slice(0,500));
}
async function checkpoint(lease:string,stage:AssociationJourneyStageId,updates:{generationId?:string;benchmarkId?:string;receipt?:FeedVerificationReceipt;publishedVersion?:number}={}) {
  await run("UPDATE association_journeys SET stage=?,generation_id=COALESCE(?,generation_id),benchmark_id=COALESCE(?,benchmark_id),provider_receipt=COALESCE(?,provider_receipt),published_version=COALESCE(?,published_version),status=?,error_code=NULL,error=NULL,retry_count=0,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND lease_token=?",stage,updates.generationId||null,updates.benchmarkId||null,updates.receipt?JSON.stringify(updates.receipt):null,updates.publishedVersion??null,stage==='distribute'?'published':'running',now(),lease);
}

/** One bounded server-owned step. Foreground polling and unattended workers share the same leases. */
export async function advanceAssociationJourney(p:Profile,action:AssociationJourneyAction='advance',background=false):Promise<AssociationJourneyState> {
  requireAdmin(p);z.enum(['start','advance','retry','pause','resume']).parse(action);
  let c=await context(p);
  if(action==='pause') {await run("UPDATE association_journeys SET paused=1,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association'",now());return getAssociationJourney(p);}
  if(action==='resume') {await run("UPDATE association_journeys SET paused=0,updated_at=? WHERE id='association'",now());c=await context(p);}
  if(c.journey?.paused) return getAssociationJourney(p);
  const missing=connectionIssue(c);
  if(missing || !hasGoverningDocuments(c.active) || !c.model?.secret_cipher) return getAssociationJourney(p);
  if(c.documents.some(document=>document.active && document.status!=='indexed')) return getAssociationJourney(p);
  if(!c.journey || !c.sameInput) {
    if(c.journey?.benchmark_id) {
      const old=await first("SELECT status FROM association_benchmark_runs WHERE id=?",c.journey.benchmark_id);
      if(old && ['pending','running'].includes(old.status)) await cancelBenchmark(p,{runId:c.journey.benchmark_id});
    }
    const stamp=now();
    await run("INSERT INTO association_journeys (id,owner_id,input_hash,status,stage,auto_enabled,created_at,updated_at) VALUES ('association',?,?,'running','connect',1,?,?) ON CONFLICT(id) DO UPDATE SET owner_id=excluded.owner_id,input_hash=excluded.input_hash,status='running',stage='connect',generation_id=NULL,benchmark_id=NULL,provider_receipt='{}',error_code=NULL,error=NULL,lease_token=NULL,lease_until=NULL,updated_at=excluded.updated_at",p.userId,c.inputHash,stamp,stamp);
    c=await context(p);
  }
  if(background) await run("UPDATE association_journeys SET background_heartbeat=? WHERE id='association'",now());
  if(directoryAccessRepaired(c)) {
    await run("UPDATE association_journeys SET status='running',error_code=NULL,error=NULL,updated_at=? WHERE id='association' AND input_hash=? AND error_code=?",now(),c.inputHash,c.journey?.error_code);
    c=await context(p);
  }
  if(background && c.journey?.status==='blocked' && transientCodes.has(String(c.journey.error_code)) && Number(c.journey.retry_count)<3) action='retry';
  if(c.journey?.status==='published') return getAssociationJourney(p);
  if(c.journey?.status==='blocked' && action!=='retry') return getAssociationJourney(p);
  if(action==='retry' && c.journey?.status==='blocked') {
    if(!transientCodes.has(String(c.journey.error_code)))return getAssociationJourney(p);
    if(c.journey.generation_id) await retryGovernanceGeneration(p,c.journey.generation_id);
    if(c.journey.benchmark_id) {
      const old=await benchmarkState(p,c.journey.benchmark_id);
      if(old.selectedRun?.canResume)await resumeBenchmark(p,{runId:c.journey.benchmark_id});
    }
    await run("UPDATE association_journeys SET status='running',error_code=NULL,error=NULL,updated_at=? WHERE id='association'",now());
    c=await context(p);
  }
  const lease=uid(),stamp=now();
  const acquired=await run("UPDATE association_journeys SET lease_token=?,lease_until=?,status='running',updated_at=? WHERE id='association' AND input_hash=? AND paused=0 AND status IN ('running','pending') AND (lease_until IS NULL OR lease_until<?)",lease,new Date(Date.now()+55_000).toISOString(),stamp,c.inputHash,stamp);
  if(!acquired.meta.changes)return getAssociationJourney(p);
  try {
    const row=c.journey!, receipt=json<Partial<FeedVerificationReceipt>>(row.provider_receipt,{});
    if(row.stage==='connect') {
      if(!c.testingMode) {
        const directory=await checkAssociationConnection(p);
        if(!directory.accountActive)throw new LvrError('directory_access_required','Verify the association’s Trestle credentials in connection settings.',409);
      }
      const verified:FeedVerificationReceipt={providerId:c.feed?.providerId||'association-trestle',providerRevision:c.providerRevision,checkedAt:now(),accessVerified:true,displayVerified:false,sampleCount:0,displayableCount:0};
      await checkpoint(lease,'prepare',{receipt:verified});
    } else if(row.stage==='prepare' || row.stage==='documents') {
      if(receipt.providerRevision!==c.providerRevision || !receipt.accessVerified) {await checkpoint(lease,'connect');return getAssociationJourney(p);}
      const prepared=await prepareGovernanceForLaunch(p,derivedBase(c));
      const jobId=prepared.generation.jobId;
      if(!jobId)throw new LvrError('workflow_interrupted','Document preparation did not create a saved job.',409);
      await run("UPDATE association_journeys SET generation_id=? WHERE id='association' AND lease_token=?",jobId,lease);
      const generation=prepared.generation.canAdvance?await advanceGovernanceGeneration(p,{jobId}):prepared;
      if(generation.generation.status==='failed') {await block(p,lease,'model_failed',generation.generation.error||'The model connection could not finish the saved section.');}
      else if(generation.draftBundle?.blockers.length) {await block(p,lease,'governance_blocked',generation.draftBundle.blockers.join(' '));}
      else if(['ready','published'].includes(generation.generation.status)) {
        const updatedJob=await first('SELECT * FROM governance_jobs WHERE id=?',jobId);
        const compiled=json<GovernanceCompilation|null>(updatedJob?.compilation,null);
        if(!compiled)throw new LvrError('workflow_interrupted','The prepared policy is not available.',409);
        const missing=requiredDisplayFields(compiled.policy);
        if(missing.length) {await block(p,lease,'feed_display_incomplete','Add the governing source or provider metadata for: '+missing.join(', ')+'. The prepared rules are saved.');}
        else await checkpoint(lease,'verify',{generationId:jobId});
      } else await checkpoint(lease,'prepare',{generationId:jobId});
    } else if(row.stage==='verify') {
      const job=await first('SELECT * FROM governance_jobs WHERE id=?',row.generation_id);
      const compiled=json<GovernanceCompilation|null>(job?.compilation,null);
      if(!job || !compiled?.publishable || job.manifest_hash!==c.manifestHash)throw new LvrError('governance_blocked','The current source documents need a valid prepared rule bundle.',409);
      const hash=await launchPolicyHash(compiled.policy,compiled.rules);
      if(!receipt.displayVerified || receipt.displayPolicyHash!==hash) {
        const sample=verifyListingSample(await readFeed(p,c),compiled.policy);
        if(!sample.displayVerified)throw new LvrError('feed_sample_unavailable','The provider connection returned no listing that passes the required display checks. Check its display permission and attribution fields.',409);
        await checkpoint(lease,'verify',{receipt:{...receipt as FeedVerificationReceipt,...sample,displayPolicyHash:hash,checkedAt:now()}});
      } else if(!row.benchmark_id) {
        const candidates=await all("SELECT * FROM association_benchmark_runs WHERE kind='benchmark' AND policy_hash=? AND suite_version=? ORDER BY created_at DESC LIMIT 10",hash,BENCHMARK_CATALOG.version);
        let selected:string|undefined;
        for(const run of candidates) {
          const ids=json<string[]>(run.scenario_ids,[]);
          if(requiredScenarios.every(id=>ids.includes(id)) && ['completed','pending','running'].includes(run.status)) {selected=run.id;break;}
        }
        if(!selected) {
          const started=await startBenchmark(p,{policySource:job.status==='published'?'published':'draft',compareBaseline:false});
          selected=started.selectedRun?.id;
        }
        if(!selected)throw new LvrError('benchmark_failed','The required journey test run could not be started.',409);
        await checkpoint(lease,'verify',{benchmarkId:selected});
      } else {
        const advanced=await advanceBenchmark(p,{runId:row.benchmark_id}), current=advanced.selectedRun;
        if(!current)throw new LvrError('benchmark_failed','The saved benchmark run is unavailable.',409);
        if(current.status==='failed')throw new LvrError('benchmark_failed',current.error||'The test connection needs attention; completed answers are saved.',409);
        const assessment=assessLaunchBenchmarks({runStatus:current.status,policyHash:current.policyHash,expectedPolicyHash:hash,suiteVersion:current.suiteVersion,expectedSuiteVersion:BENCHMARK_CATALOG.version,requiredScenarioIds:requiredScenarios,results:current.results});
        if(!assessment.current)throw new LvrError('benchmark_checks_failed','The saved tests refer to a different policy or test catalog. Prepare an update before publication.',409);
        if(current.status==='completed' && !assessment.complete)throw new LvrError('benchmark_checks_failed',assessment.failed+' required questions failed. Review the recorded answers and governing evidence before publishing.',409);
        await checkpoint(lease,assessment.complete?'publish':'verify');
      }
    } else if(row.stage==='publish') {
      const fresh=await context(p);
      if(fresh.inputHash!==c.inputHash)throw new LvrError('workflow_interrupted','The inputs changed during publication. The updated journey will resume from the affected step.',409);
      if(connectionIssue(fresh))throw new LvrError('directory_access_required','Verify the current association connection before publishing.',409);
      const checks=await resultChecks(fresh);
      const job=await first('SELECT * FROM governance_jobs WHERE id=?',row.generation_id);
      const compiled=json<GovernanceCompilation|null>(job?.compilation,null);
      if(!checks?.complete || !compiled?.publishable || requiredDisplayFields(compiled.policy).length)throw new LvrError('benchmark_checks_failed','The exact candidate release must pass its required checks before publication.',409);
      const sample=verifyListingSample(await readFeed(p,fresh),compiled.policy);
      if(!sample.displayVerified)throw new LvrError('feed_sample_unavailable','The final provider check could not verify an attributed listing. The existing release remains unchanged.',409);
      const verified:FeedVerificationReceipt={providerId:fresh.feed!.providerId,providerRevision:fresh.providerRevision,checkedAt:now(),accessVerified:true,...sample,displayPolicyHash:await launchPolicyHash(compiled.policy,compiled.rules)};
      if((await context(p)).inputHash!==fresh.inputHash)throw new LvrError('workflow_interrupted','The selected vendor changed during verification. Check the current connection before publishing.',409);
      // Re-check the journey lease after network work. A pause or source update cancels this publication.
      const owned=await first("SELECT id FROM association_journeys WHERE id='association' AND lease_token=? AND input_hash=? AND paused=0",lease,c.inputHash);
      if(!owned)return getAssociationJourney(p);
      const published=await publishGovernance(p,{bundleId:job!.id,expectedActiveVersion:Number(job!.expected_version),manifestHash:job!.manifest_hash},{lease,inputHash:c.inputHash});
      if(!published.publishedBundle)throw new LvrError('publication_interrupted','Publication did not return a verified release.',409);
      await checkpoint(lease,'distribute',{publishedVersion:published.publishedBundle.version,receipt:verified});
      await log(p,'association_launch','published','Governed MLS release '+published.publishedBundle.version+' passed its required journey and live display checks.');
    } else await checkpoint(lease,'connect');
  } catch(error) {
    const code=error instanceof LvrError?error.code:'provider_unavailable';
    const safe=error instanceof LvrError?error.message:'The provider could not complete this step. Saved progress and the existing release are retained.';
    await block(p,lease,code,safe);
  }
  return getAssociationJourney(p);
}

