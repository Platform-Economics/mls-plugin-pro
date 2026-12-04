import type { ChatGPTUser } from '@/app/chatgpt-auth';
import { executeAction } from './actions';
import { siteUrl, LvrError, profileFor, requireAdmin } from './store';
import { affordabilityFields, buyerCriteriaFields, estimateAffordability } from './consumer';
import type { searchListings } from './search';
import { LISTING_RESOURCE_URI } from './view';
import { publishedGovernance, governanceState, deleteGovernanceDocuments, restoreGovernanceDocument, advanceGovernanceGeneration } from './governance-service';

const string=(description?:string)=>({type:'string',...(description?{description}:{})});
const object=(properties:Record<string,unknown>={},required:string[]=[])=>({type:'object',properties,required,additionalProperties:false});
const uuid={type:'string',format:'uuid'};
const documentIdentity=object({id:{type:'string',minLength:1,maxLength:180,pattern:'^[A-Za-z0-9_.:-]+$'},sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},['id','sha256']);
const tool=(name:string,title:string,description:string,inputSchema:unknown,readOnlyHint:boolean,extra:Record<string,unknown>={})=>({name,title,description,inputSchema,annotations:{title,readOnlyHint,destructiveHint:false,idempotentHint:readOnlyHint,openWorldHint:!readOnlyHint},...extra});
type GovernanceState=Awaited<ReturnType<typeof governanceState>>;
function processingSummary(state:GovernanceState) {
  const generation=state.generation;
  return {status:generation.status,jobId:generation.jobId||null,stage:generation.stage||null,
    completed:generation.completed??0,total:generation.total??0,canAdvance:generation.canAdvance===true,
    waitingForResponse:generation.waitingForResponse===true,providerStatus:generation.providerStatus||null,
    startedAt:generation.startedAt||null,stepStartedAt:generation.stepStartedAt||null,updatedAt:generation.updatedAt||null,
    attempts:generation.attempts??0,retryAfterMs:generation.retryAfterMs??null,error:generation.error||null};
}
const criteriaSchema = object(buyerCriteriaFields);
export const mcpTools=[
  tool('lvr_estimate_home_affordability','Estimate monthly housing costs','Calculate a fixed-rate purchase scenario using explicit price, down payment, annual interest rate, term, taxes, insurance and monthly dues. Use zero only when confirmed or clearly stated as a scenario assumption. The result is an estimate. It does not fetch rates, preapprove a borrower or estimate cash to close.',object(affordabilityFields,['price','downPayment','annualInterestRate','termYears','annualPropertyTax','annualHomeInsurance','monthlyHoa','monthlyMortgageInsurance']),true),
  tool('lvr_get_association_journey','Association setup progress','Administrator only. Read the association launch journey, completed receipts, exact missing inputs, benchmark results and ChatGPT release handoff. A published rule bundle alone is not proof that the MLS is online.',object(),true),
  tool('lvr_continue_association_setup','Continue automatic association setup','Administrator only. Continue the saved association launch workflow through source preparation, required tests and guarded publication. Reuses completed work and never changes source documents, purchases integrations or sends invitations. Suitable for the authorized background worker. Stop when paused, blocked, waiting for source input, or published; do not invent completed steps.',object({maxSteps:{type:'integer',minimum:1,maximum:4}}),false,{annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:true}}),
  tool('lvr_get_marketplace','Approved integration marketplace','Read approved vendors, credential activity, capabilities, and separate fee status. Use association scope only as Admin. Account activity comes from a successful authenticated connection check.',object({scope:{type:'string',enum:['account','association']}}),true),
  tool('lvr_select_vendor','Select an approved integration','Select an association-approved vendor to configure. This does not purchase a subscription or send data to the vendor. Credentials and checkout are handled in the secure control panel.',object({vendorId:string(),scope:{type:'string',enum:['account','association']}},['vendorId']),false),
  tool('lvr_test_vendor_connection','Test a selected integration','Test the selected approved vendor connection and supported capabilities. This does not start paid service or write customer data.',object({vendorId:string(),scope:{type:'string',enum:['account','association']}},['vendorId']),false),
  tool('lvr_set_vendor_enabled','Manage integration availability','Enable or pause a selected connection under the association approval, broker permissions and paid entitlement. Pausing actions does not cancel billing; use secure billing settings to cancel.',object({vendorId:string(),enabled:{type:'boolean'},scope:{type:'string',enum:['account','association']}},['vendorId','enabled']),false),
  tool('lvr_execute_vendor_action','Use an approved integration','Perform an explicitly requested contact or transaction-workspace action through an approved paid vendor connection. Requires the accepted client relationship, current broker and association permission, active payment entitlement and confirmation. Never draft, sign or submit a legal purchase agreement. Reuse the idempotency key for a retry of the same action.',object({vendorId:string(),capability:{type:'string',enum:['contact.create','transaction.create']},clientId:string(),confirmed:{type:'boolean',const:true},idempotencyKey:uuid,title:string()},['vendorId','capability','clientId','confirmed','idempotencyKey']),false),
  tool('lvr_set_listing_provider','Choose an MLS vendor','Select or clear the exact approved vendor used for MLS data. This never purchases service, sends referrals, or changes the consumer’s chosen agent. Association scope is Admin-only.',object({vendorId:{type:['string','null']},scope:{type:'string',enum:['account','association']}},['vendorId']),false),
  tool('lvr_search_registered_members','Find registered agents and brokers','Search the association marketplace by name or office for active registered members who chose to make their professional profile visible. Returns professional source fields only; does not expose private contact details, assign an agent, or imply representation. A consumer may browse before choosing an agent.',object({q:{type:'string',maxLength:100},office:{type:'string',maxLength:100},searchContext:criteriaSchema,offset:{type:'integer',minimum:0,maximum:10000},limit:{type:'integer',minimum:1,maximum:25}}),true),
  tool('lvr_get_member_visibility','My marketplace visibility','Read whether your verified professional profile is visible in the association’s ChatGPT marketplace. Does not publish it.',object(),true),
  tool('lvr_set_member_visibility','Manage my professional profile visibility','Show or hide your own source-verified registered professional profile in the association marketplace, only when the user requests that choice. Does not publish contact credentials or grant membership. A profile can always be hidden.',object({visible:{type:'boolean'}},['visible']),false),
  tool('lvr_get_context','LVR workspace','Start here for LVR. Read the signed-in member, chosen agent, verification state, approved feed permissions, and redacted integration settings. Identity does not prove MLS membership. Preserve the buyer’s chosen agent. Do not infer legal representation from this connection.',object(),true),
  tool('lvr_get_governance','Association data terms','Read the published association rules and source citations before using MLS data. Fetch every page when the policy hash changes. Server controls are enforced by LVR; AI instructions require the host to apply them and cannot override host safety rules. This does not grant a data license or professional authority.',object({offset:{type:'integer',minimum:0,maximum:300},limit:{type:'integer',minimum:1,maximum:10}}),true),
  tool('lvr_open_settings','LVR control panel','Open the secure LVR control panel, association journey, approved vendor marketplace, billing, provider connections, or email and SMS settings. Never request client secrets, service tokens, or passwords in chat.',object({section:{type:'string',enum:['overview','profile','integrations','controls','clients','members','activity','delivery','settings','association','marketplace','billing']} }),true),
  tool('lvr_get_document_library','Association document library','Administrator only. Read the live association document library, indexing status, and immutable file hashes before managing documents. Optionally include up to 50 recently deleted files. This does not read document contents or return provider credentials.',object({includeDeleted:{type:'boolean'}}),true),
  tool('lvr_continue_governance_processing','Continue document processing','Administrator only. Continue one bounded step of an existing document-processing job that the user has already started or authorized. First read lvr_get_document_library for its current jobId and progress. Retrieves an already queued response or submits the next unfinished document section to the configured processing provider. Wait for retryAfterMs before the next request. Does not start a new generation, publish rules, change documents, or accept credentials. Returns progress and draft counts only.',object({jobId:{type:'string',minLength:1,maxLength:180,pattern:'^[A-Za-z0-9_.:-]+$',description:'Existing jobId from the current document-library processing state.'}},['jobId']),false),
  tool('lvr_delete_governance_documents','Delete association documents','Administrator only. Move the exact user-selected documents to Deleted files using IDs and SHA-256 hashes from a current library read. Requires an explicit user request and confirmed:true. Files leave the working library and pending source set; private originals and published-policy evidence remain recoverable. Never delete unrelated files or infer a cleanup from an error alone.',object({documents:{type:'array',items:documentIdentity,minItems:1,maxItems:50},confirmed:{type:'boolean',const:true}},['documents','confirmed']),false,{annotations:{title:'Delete association documents',readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}}),
  tool('lvr_restore_governance_document','Restore an association document','Administrator only. Restore a document from Deleted files when the user requests it, using its current ID and SHA-256. Restoring does not publish rules or silently activate a source.',documentIdentity,false,{annotations:{title:'Restore an association document',readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}}),
  tool('lvr_save_profile','Update agent profile','Save the signed-in person’s member ID, license number, brokerage, and contact details. Profile edits cannot assign roles or verify membership. Account activity is verified through the member’s own credentials or registered member verification. Profile edits cannot grant brokerage authority or publish an unverified identity.',object({displayName:string(),memberId:string(),licenseNumber:string(),brokerageId:string(),phone:string('E.164 phone, e.g. +17025550123, or empty.'),contactEmail:{type:'string',format:'email'}},['displayName','contactEmail']),false),
  tool('lvr_verify_member','Verify member record','Recheck the signed-in member’s own configured credentials or registered source identity. A successful credential check confirms account activity. Does not assign broker or Admin roles or publish a professional profile.',object(),true),
  tool('lvr_start_verification','Request a verification code','Send a code to the phone or contact email specified by the user. This sends a real message when the delivery service is configured. Obtain the user’s request before sending. The identical verified ChatGPT email requires no extra code.',object({channel:{type:'string',enum:['phone','email']},target:string()},['channel','target']),false),
  tool('lvr_complete_verification','Confirm a verification code','Check the code provided by the user against the pending verification. Never guess or generate a code. Success is recorded only after the verification provider or stored challenge accepts it.',object({channel:{type:'string',enum:['phone','email']},target:string(),code:string()},['channel','target','code']),false),
  tool('lvr_test_integration','Test a configured MLS connection','Test stored provider credentials without exposing them. Kind trestle checks the signed-in member’s own Trestle credentials. For Admin, kind mls checks the association’s Trestle account, or tests the server-configured association MCP by exact member ID when memberId is supplied. Use directory:true to verify association member search. Diagnostics omit member contact data. A working credential means active; resource capabilities are separate. Las Vegas testing mode can skip the association setup check. Use the vendor marketplace tools to test the selected MCP connection.',object({kind:{type:'string',enum:['trestle','mls']},memberId:{type:'string',minLength:1,maxLength:80},directory:{type:'boolean'}},['kind']),true),
  tool('lvr_search_listings','Search authorized MLS listings','Query the verified agent’s explicitly selected approved vendor MCP under current association and broker rules. A consumer needs an accepted agent connection. Render the returned LVR listing view with its full attribution. Do not substitute web listings if access is unavailable, strip source/broker disclosures, recommend homes by protected traits, negotiate contracts, or claim licensing authority. Full records are provided only to the UI view; the model receives a bounded summary.',object({city:string(),postalCode:{type:'string',pattern:'^\\d{5}$'},minPrice:{type:'number',minimum:0},maxPrice:{type:'number',minimum:0},bedrooms:{type:'integer',minimum:0,maximum:30},limit:{type:'integer',minimum:1,maximum:20},listingKey:string('Optional exact provider ListingKey for an attributed detail lookup.'),consumerSearch:{type:'boolean',description:'Apply the Clark County consumer display scope.'},searchContext:criteriaSchema}),true,{_meta:{ui:{resourceUri:LISTING_RESOURCE_URI},'openai/toolInvocation/invoking':'Checking authorized listings','openai/toolInvocation/invoked':'LVR listing results'}}),
  tool('lvr_prepare_client_invitation','Prepare client invitation','Create a recipient-bound, expiring client invitation and an email draft. This does not send email or change the client’s agent. Confirm the recipient from the user’s request. Use their connected Gmail/Outlook send tool when explicitly authorized, or use lvr_send_client_invitation for configured direct delivery. Do not send twice.',object({clientName:string(),email:{type:'string',format:'email'}},['clientName','email']),false),
  tool('lvr_send_client_invitation','Send client invitation','Submit an existing invitation through the configured email delivery provider. Requires the user’s explicit request to send and confirmed:true. A provider submission receipt does not mean delivered or accepted. If email delivery is not configured, use the prepared draft through an available user-connected email tool.',object({id:uuid,confirmed:{type:'boolean',const:true}},['id','confirmed']),false),
  tool('lvr_record_external_email_send','Record connected email receipt','After the user’s connected Gmail/Outlook tool actually returns a successful send message ID, record that receipt against a prepared invitation. Never invent a message ID or call this for a draft. LVR labels the result reported_sent, not independently verified delivery.',object({id:uuid,provider:{type:'string',enum:['gmail','outlook','other']},messageId:string(),confirmed:{type:'boolean',const:true}},['id','provider','messageId','confirmed']),false),
  tool('lvr_revoke_client_invitation','Revoke invitation','Revoke an invitation owned by the signed-in agent. Does not disconnect a client who already accepted. This remains available if invitation creation is later disabled.',object({id:uuid},['id']),false),
  tool('lvr_accept_client_invitation','Accept agent connection','The invited client may accept an invitation only while signed in with its recipient email and after explicitly choosing the agent. consent:true is required. Existing different agent connections are never silently replaced. This action does not sign a buyer representation agreement.',object({token:string(),consent:{type:'boolean',const:true}},['token','consent']),false),
];

export async function callLvrTool(user:ChatGPTUser,name:string,args:Record<string,unknown>) {
  if(name==='lvr_sync_client')throw new LvrError('use_vendor_marketplace','Choose the approved integration in the marketplace and use lvr_execute_vendor_action.',409);
  if(!mcpTools.some(t=>t.name===name))throw new LvrError('tool_not_found','Unknown LVR tool.',404);
  if(name==='lvr_estimate_home_affordability') {
    const result=estimateAffordability(args);
    return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
  }
  if(name==='lvr_get_association_journey'||name==='lvr_continue_association_setup') {
    const p=await profileFor(user);requireAdmin(p);
    const {getAssociationJourney,advanceAssociationJourney}=await import('./association-journey');
    let state=await getAssociationJourney(p);
    if(name==='lvr_get_association_journey') {if(Object.keys(args).length)throw new LvrError('invalid_arguments','This status request accepts no arguments.');}
    else {
      const max=args.maxSteps??1;
      if(Object.keys(args).some(key=>key!=='maxSteps')||typeof max!=='number'||!Number.isInteger(max)||max<1||max>4)throw new LvrError('invalid_arguments','Use one to four saved setup steps.');
      const started=Date.now();
      for(let step=0;step<max;step++) {
        if(state.status==='paused'||state.status==='published'||state.status==='needs_connection'||state.status==='needs_documents'||state.status==='blocked'&&!state.canRetry)break;
        const before=JSON.stringify([state.status,state.currentStage,state.activity?.completed,state.checks?.passed]);
        state=await advanceAssociationJourney(p,state.canStart?'start':'advance',true);
        if(Date.now()-started>10_000||before===JSON.stringify([state.status,state.currentStage,state.activity?.completed,state.checks?.passed]))break;
      }
    }
    return {content:[{type:'text',text:JSON.stringify(state)}],structuredContent:state};
  }
  if(name==='lvr_continue_governance_processing') {
    const p=await profileFor(user);requireAdmin(p);
    const state=await advanceGovernanceGeneration(p,args);
    const draft=state.draftBundle;
    const data={processing:processingSummary(state),readiness:state.generationReadiness,
      draftSummary:draft?{id:draft.id,version:draft.version,ruleCount:draft.rules.length,blockerCount:draft.blockers.length,warningCount:draft.warnings.length,canPublish:state.capabilities.canPublish}:null,
      libraryUrl:`${siteUrl()}/association?tab=documents`};
    return {content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data};
  }
  if(['lvr_get_document_library','lvr_delete_governance_documents','lvr_restore_governance_document'].includes(name)) {
    const p=await profileFor(user);requireAdmin(p);
    let state:Awaited<ReturnType<typeof governanceState>>;
    if(name==='lvr_get_document_library') {
      if(Object.keys(args).some(key=>key!=='includeDeleted')||args.includeDeleted!==undefined&&typeof args.includeDeleted!=='boolean')throw new LvrError('invalid_arguments','Choose whether to include deleted files.');
      state=await governanceState(p);
    } else if(name==='lvr_delete_governance_documents') state=await deleteGovernanceDocuments(p,args);
    else state=await restoreGovernanceDocument(p,args);
    const includeDeleted=name!=='lvr_get_document_library'||args.includeDeleted===true;
    const data={documents:state.documents,total:state.documents.length,...(includeDeleted?{deletedDocuments:state.deletedDocuments.slice(0,50),deletedTotal:state.deletedDocuments.length,hasMoreDeleted:state.deletedDocuments.length>50}:{}),processing:processingSummary(state),libraryUrl:`${siteUrl()}/association?tab=documents`};
    return {content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data};
  }
  if(name==='lvr_get_governance') {
    const offset=args.offset===undefined?0:args.offset,limit=args.limit===undefined?10:args.limit;
    if(Object.keys(args).some(k=>!['offset','limit'].includes(k))||typeof offset!=='number'||!Number.isInteger(offset)||offset<0||offset>300||typeof limit!=='number'||!Number.isInteger(limit)||limit<1||limit>10)throw new LvrError('invalid_pagination','Use an offset of 0–300 and a limit of 1–10.');
    const bundle=await publishedGovernance(await profileFor(user));
    const rules=bundle.rules.slice(offset,offset+limit).map(rule=>({...rule,sources:rule.sources.map(source=>({...source,quote:source.quote.slice(0,350),quoteTruncated:source.quote.length>350}))}));
    const data={version:bundle.version,bundleHash:bundle.bundleHash,publishedAt:bundle.publishedAt,rules,total:bundle.rules.length,offset,hasMore:offset+rules.length<bundle.rules.length,nextOffset:offset+rules.length,termsUrl:`${siteUrl()}/api/lvr/governance/terms?format=json`,enforcement:bundle.enforcement};
    return {content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data};
  }
  if(name==='lvr_open_settings') {
    const section=String(args.section||'overview');if(!['overview','profile','integrations','controls','clients','members','activity','delivery','settings','association','marketplace','billing'].includes(section))throw new LvrError('invalid_section','Choose a valid control-panel section.');
    const p=await profileFor(user);if(['delivery','settings','members','association'].includes(section))requireAdmin(p);
    const url=section==='billing'?`${siteUrl()}/billing`:section==='association'?`${siteUrl()}/association`:section==='delivery'||section==='settings'?`${siteUrl()}/admin/settings`:section==='members'?`${siteUrl()}/admin/members`:`${siteUrl()}/${p.role==='admin'?'admin':'dashboard'}?section=${section}`;
    const guidance=section==='members'?'Configure the association’s own Trestle client ID, client secret, and API URL in the secure form. In Las Vegas testing mode this setup test can be skipped while the existing approved feed provides member data. Never share credentials in chat.':'Enter provider secrets only in the secure form.';
    return {content:[{type:'text',text:`Open LVR settings: ${url}. ${guidance}`}],structuredContent:{url}};
  }
  const map:Record<string,string>={lvr_get_context:'get_context',lvr_save_profile:'save_profile',lvr_verify_member:'verify_member',lvr_test_integration:'test_integration',lvr_search_listings:'search_listings',lvr_prepare_client_invitation:'prepare_invitation',lvr_send_client_invitation:'send_invitation',lvr_record_external_email_send:'record_external_invitation_send',lvr_revoke_client_invitation:'revoke_invitation',lvr_accept_client_invitation:'accept_invitation',lvr_sync_client:'sync_client',lvr_get_marketplace:'get_marketplace',lvr_set_listing_provider:'set_listing_provider',lvr_search_registered_members:'search_registered_members',lvr_get_member_visibility:'get_member_visibility',lvr_set_member_visibility:'set_member_visibility',lvr_select_vendor:'select_vendor',lvr_test_vendor_connection:'test_vendor_connection',lvr_set_vendor_enabled:'set_vendor_enabled',lvr_execute_vendor_action:'execute_vendor_action'};
  let action=map[name],input=args;
  if(name==='lvr_start_verification'||name==='lvr_complete_verification') {
    if(!['phone','email'].includes(String(args.channel)))throw new LvrError('invalid_channel','Select phone or email.');
    action=`${name==='lvr_start_verification'?'start':'check'}_${args.channel}_verification`;
    input={ [String(args.channel)]:args.target,...(name==='lvr_complete_verification'?{code:args.code}:{}) };
  }
  const result=await executeAction(user,action,input,'mcp');
  if(name==='lvr_search_listings') {
    const found=result as Awaited<ReturnType<typeof searchListings>>;
    const summary={count:found.listings.length,source:found.source,asOf:found.asOf,governance:found.governance,excludedCount:found.excludedCount,agent:found.agent,controlPanelUrl:`${siteUrl()}/dashboard?section=listings`,message:found.message,searchContext:found.searchContext,appliedFilters:found.appliedFilters,contextOnlyFilters:found.contextOnlyFilters};
    return {content:[{type:'text',text:`${found.listings.length} displayable listings from ${found.source}. Use the LVR view to review full records with required attribution. If this host cannot render the view, open ${summary.controlPanelUrl}.`}],structuredContent:summary,_meta:{listings:found.listings,source:found.source,asOf:found.asOf,controlPanelUrl:summary.controlPanelUrl}};
  }
  return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
}
