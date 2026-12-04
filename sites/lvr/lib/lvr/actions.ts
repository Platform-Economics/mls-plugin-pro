import { associationMcpAdmin, lookupAssociationMcpMember } from './association-mcp';
import { z } from 'zod';
import type { ChatGPTUser } from '@/app/chatgpt-auth';
import type { FeedPolicy, Profile } from './types';
import { first, run, database, now, uid, json, LvrError, profileFor, workspace, requireAdmin, requireBroker, requireMember, policiesFor, publicIntegration, integrationSecret, deliverySettings, deliverySnapshot, deliveryConfiguration, vaultKey, siteUrl, log } from './store';
import { validateEndpoint, sealSecret, sha256 } from './security';
import { sendPhoneCode, checkPhoneCode, sendEmail } from './providers';
import { saveMemberConnection, checkMemberConnection, checkAssociationConnection } from './association-connection';
import { marketplaceState, selectVendor, testVendorConnection, setVendorConnectionEnabled, executeVendorAction, setListingVendor } from './marketplace';
import { invitationAction } from './invitations';
import { readMyVisibility, saveMemberVisibility, searchRegisteredMembers } from './member-marketplace';
import { searchListings } from './search';

const text=(max=250)=>z.string().trim().max(max);
const email=z.string().trim().email().max(254).transform(v=>v.toLowerCase());
const phone=z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use international format, for example +17025550123.');
const kind=z.enum(['trestle','mls','highlevel','dotloop']);
const profileSchema=z.object({displayName:text(120).min(1),memberId:text(80).default(''),licenseNumber:text(80).default(''),brokerageId:text(100).default(''),phone:z.union([phone,z.literal('')]).default(''),contactEmail:email}).strict();
const integrationSchema=z.object({kind,endpoint:text(2000).default(''),clientId:text(300).default(''),secret:z.string().max(12000).optional(),enabled:z.boolean(),searchTool:text(150).default(''),detailTool:text(150).default(''),writeTool:text(150).default(''),allowWrites:z.boolean().default(false),brokerageShared:z.literal(false).optional()}).strict();
const policySchema=z.object({approved:z.boolean(),sourceName:text(150).min(1),sourceAgreement:text(1000),ruleVersion:text(120),requireAttribution:z.literal(true),allowListingSearch:z.boolean(),allowClientInvites:z.boolean(),allowCrmWrites:z.boolean(),allowDotloopWrites:z.boolean(),maxResults:z.number().int().min(1).max(50),allowedStatuses:z.array(z.enum(['Active','Coming Soon','Pending','Closed'])).min(1).max(4),refreshHours:z.number().positive().max(12),idxDisclosure:text(2000),idxIconUrl:text(2000),copyright:text(500),approvedHosts:z.array(text(253)).max(50),approvedWriteTools:z.array(text(2300)).max(100).default([]),deniedVendorCapabilities:z.array(z.enum(['contact.create','transaction.create','listing.search','listing.detail','directory.members','directory.offices','member.detail'])).max(7).default([])}).strict();
const brokerPolicySchema=policySchema.pick({allowListingSearch:true,allowClientInvites:true,allowCrmWrites:true,allowDotloopWrites:true,maxResults:true,allowedStatuses:true,refreshHours:true}).partial().strict();

export function assertApprovedEndpoint(endpoint:string,policy:FeedPolicy):string {
  const url=validateEndpoint(endpoint), host=new URL(url).hostname.toLowerCase();
  if(!policy.approvedHosts.includes(host)) throw new LvrError('host_not_approved','Add this exact provider hostname to the association’s approved integration hosts before connecting.',403);
  return url;
}
async function saveProfile(p:Profile,input:unknown) {
  const v=profileSchema.parse(input);
  const verifiedPhone=v.phone===p.phone&&p.phoneVerified;
  const verifiedEmail=v.contactEmail===p.email||(v.contactEmail===p.contactEmail&&p.contactEmailVerified);
  await run('UPDATE profiles SET display_name=?,member_id=?,license_number=?,brokerage_id=?,phone=?,phone_verified=?,contact_email=?,contact_email_verified=?,updated_at=? WHERE user_id=?',v.displayName,v.memberId,v.licenseNumber,v.brokerageId,v.phone,+verifiedPhone,v.contactEmail,+verifiedEmail,now(),p.userId);
  return {saved:true};
}
async function savePolicy(p:Profile,input:unknown) {
  const v=z.object({scope:z.enum(['association','broker']),policy:z.record(z.unknown())}).strict().parse(input);
  let policy:Partial<FeedPolicy>,id:string;
  if(v.scope==='association') {
    requireAdmin(p);policy=policySchema.parse(v.policy);id='association';
    policy.approvedHosts=[...new Set(policy.approvedHosts!.map(host=>{
      if(host.includes('/')||host.includes(':')) throw new LvrError('invalid_host','Use an exact hostname, without a scheme, port, or path.');
      return new URL(validateEndpoint(`https://${host}`)).hostname;
    }))];
    if(policy.idxIconUrl) policy.idxIconUrl=validateEndpoint(policy.idxIconUrl);
    policy.approvedWriteTools=policy.approvedWriteTools!.map(value=>{
      const [kind,endpoint,tool,...extra]=value.split('|');
      if(!['highlevel','dotloop'].includes(kind)||!endpoint||!tool||extra.length||!/^[A-Za-z0-9_.:-]{1,150}$/.test(tool))throw new LvrError('invalid_write_approval','Use kind|https://provider.example/mcp|tool_name for each approved write action.');
      const normalized=validateEndpoint(endpoint);
      if(!policy.approvedHosts!.includes(new URL(normalized).hostname))throw new LvrError('write_host_not_approved','Approve the integration host before its write actions.');
      return `${kind}|${normalized}|${tool}`;
    });
    if(policy.approved&&(!policy.sourceAgreement||!policy.idxDisclosure||!policy.idxIconUrl||!policy.copyright||!policy.ruleVersion)) throw new LvrError('policy_incomplete','Activation needs the data agreement reference, rule version, approved IDX icon URL, disclosure, and copyright notice.');
  } else {
    await requireBroker(p);if(!p.brokerageId)throw new LvrError('brokerage_required','Complete the verified brokerage record first.');
    // Full forms may submit the immutable association fields; never persist those as broker overrides.
    const subset=Object.fromEntries(Object.entries(v.policy).filter(([k])=>['allowListingSearch','allowClientInvites','allowCrmWrites','allowDotloopWrites','maxResults','allowedStatuses','refreshHours'].includes(k)));
    policy=brokerPolicySchema.parse(subset);id=`broker:${p.brokerageId}`;
  }
  const statement=database().prepare('INSERT INTO policies (id,data,updated_by,updated_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_by=excluded.updated_by,updated_at=excluded.updated_at').bind(id,JSON.stringify(policy),p.userId,now());
  if(v.scope==='association')await database().batch([statement,database().prepare("UPDATE governance_jobs SET status='superseded',error='Base feed settings changed. Generate a new document bundle.',lease_token=NULL,lease_until=NULL,updated_at=? WHERE status IN ('generating','auditing','compiling','ready','blocked')").bind(now())]);
  else await statement.run();
  const current=await policiesFor(p);
  return {saved:true,requiresPublication:v.scope==='association'&&!!current.governance,policy:v.scope==='association'?current.association:current.effective};
}
async function saveIntegration(p:Profile,input:unknown,channel:string) {
  if(channel!=='ui') throw new LvrError('secure_settings_required',`Enter provider credentials in the secure integration page: ${siteUrl()}/dashboard?section=integrations`);
  const v=integrationSchema.parse(input);
  if(v.kind!=='trestle') throw new LvrError('use_vendor_marketplace','Choose an association-approved vendor in the marketplace and configure its connection there.',409);
  return saveMemberConnection(p,{clientId:v.clientId,clientSecret:v.secret||'',apiUrl:v.endpoint,enabled:v.enabled});
}
async function testIntegration(p:Profile,input:unknown) {
  const {kind:k,memberId,directory}=z.object({kind,directory:z.boolean().optional(),memberId:z.string().trim().min(1).max(80).optional()}).strict().parse(input);
  if(directory) {
    requireAdmin(p);
    if(k !== 'mls' || memberId)throw new LvrError('invalid_integration_test', 'Choose the association directory search test.');
    return associationMcpAdmin(p, 'check');
  }
  if(memberId !== undefined) {
    requireAdmin(p);
    if(k !== 'mls')throw new LvrError('invalid_integration_test', 'An association member lookup requires the MLS integration.');
    const member=await lookupAssociationMcpMember(memberId);
    return {provider:'association_mcp',lookupVerified:true,matchedMlsId:member.memberId===memberId};
  }
  if(k==='trestle')return checkMemberConnection(p);
  if(k==='mls' && p.role==='admin')return checkAssociationConnection(p);
  throw new LvrError('use_vendor_marketplace','Test your chosen vendor in the approved vendor marketplace.',409);
}
async function saveDeliverySettings(p:Profile,input:unknown,channel:string) {
  requireAdmin(p);if(channel!=='ui')throw new LvrError('secure_settings_required','Use the secure delivery settings form for service credentials.');
  const v=z.object({accountSid:text(100).optional(),authToken:text(500).optional(),serviceSid:text(100).optional(),messagingServiceSid:text(100).optional(),sendgridApiKey:text(500).optional(),from:text(254).optional()}).strict().parse(input);
  if(v.messagingServiceSid&&!/^MG[0-9a-fA-F]{32}$/.test(v.messagingServiceSid))throw new LvrError('invalid_messaging_service','Enter the MG service SID from Twilio Messaging.');
  if(v.from&&!/^[^\s<>]+@[^\s<>]+\.[^\s<>]+$/.test(v.from))throw new LvrError('invalid_sender','Enter the email address verified with the delivery provider.');
  // Blank fields preserve their current settings. Save only the supplied fields;
  // another tab may be saving a different credential at the same time.
  if(!Object.values(v).some(Boolean))return {saved:true,delivery:await deliveryConfiguration()};
  for(let attempt=0;attempt<5;attempt++) {
    const {row,settings:old}=await deliverySnapshot();
    const merged={
      emailProvider:'sendgrid',
      accountSid:v.accountSid||old.accountSid,authToken:v.authToken||old.authToken,serviceSid:v.serviceSid||old.serviceSid,messagingServiceSid:v.messagingServiceSid||old.messagingServiceSid,
      sendgridApiKey:v.sendgridApiKey||old.apiKey,from:v.from||old.from,
    };
    const cipher=await sealSecret(JSON.stringify(merged),vaultKey());
    // The prior ciphertext is an exact revision token. A conflict is re-read
    // and merged before retrying, preventing lost updates without a schema change.
    const saved=row
      ?await run('UPDATE integrations SET secret_cipher=?,updated_at=? WHERE owner_id=? AND kind=? AND secret_cipher=?',cipher,now(),'association','delivery',row.secret_cipher)
      :await run('INSERT OR IGNORE INTO integrations (id,owner_id,kind,secret_cipher,config,updated_at) VALUES (?,?,?,?,?,?)','association-delivery','association','delivery',cipher,'{}',now());
    if(saved.meta.changes)return {saved:true,delivery:await deliveryConfiguration()};
  }
  throw new LvrError('delivery_settings_changed','Another administrator is updating delivery settings. Your changes have not been saved; try again.',409);
}
async function beginVerification(p:Profile,channel:'phone'|'email',input:unknown) {
  const target=channel==='phone'?z.object({phone}).strict().parse(input).phone:z.object({email}).strict().parse(input).email;
  if(channel==='email'&&target===p.email) {await run('UPDATE profiles SET contact_email=?,contact_email_verified=1,updated_at=? WHERE user_id=?',target,now(),p.userId);return {verified:true,method:'ChatGPT verified email'};}
  const id=`${p.userId}:${channel}`, last=await first('SELECT * FROM verifications WHERE id=?',id);
  if(last&&Date.now()-Date.parse(last.created_at)<60_000)throw new LvrError('rate_limited','Wait one minute before requesting another code.',429);
  const recent=await first('SELECT COUNT(*) AS n FROM audit_events WHERE owner_id=? AND action=? AND created_at>?',p.userId,`start_${channel}_verification`,new Date(Date.now()-3600_000).toISOString());
  if((recent?.n||0)>=5)throw new LvrError('rate_limited','Verification requests are limited to five per hour.',429);
  const c=await deliverySettings();let code='',hash='';
  if(channel==='phone'&&!(c.accountSid&&c.authToken&&c.serviceSid))throw new LvrError('phone_service_required','An administrator must configure Twilio Verify in delivery settings before phone verification.');
  if(channel==='email'&&!(c.apiKey&&c.from))throw new LvrError('email_service_required','An administrator must configure email delivery to verify a different contact email.');
  if(channel==='email') {const bytes=crypto.getRandomValues(new Uint32Array(1));code=String(100000+(bytes[0]%900000));hash=await sha256(`${id}:${code}:${vaultKey()}`);}
  const created=now(),expires=new Date(Date.now()+600_000).toISOString();
  const claim=await run('INSERT INTO verifications (id,owner_id,channel,target,code_hash,status,attempts,expires_at,created_at) VALUES (?,?,?,?,?,?,0,?,?) ON CONFLICT(id) DO UPDATE SET target=excluded.target,code_hash=excluded.code_hash,status=excluded.status,attempts=0,expires_at=excluded.expires_at,created_at=excluded.created_at WHERE verifications.created_at<?',id,p.userId,channel,target,hash,'sending',expires,created,new Date(Date.now()-60_000).toISOString());
  if(!claim.meta.changes)throw new LvrError('rate_limited','A verification code is already being requested.',429);
  try {
    if(channel==='phone')await sendPhoneCode({accountSid:c.accountSid,authToken:c.authToken,serviceSid:c.serviceSid},target);
    else await sendEmail({apiKey:c.apiKey,from:c.from},{to:target,subject:'Your LVR verification code',text:`Your LVR verification code is ${code}. It expires in 10 minutes. If you did not request this code, ignore this message.`,idempotencyKey:`verify-${await sha256(id+created)}`});
    await run('UPDATE verifications SET status=? WHERE id=? AND created_at=?','pending',id,created);
  }catch(e){await run('UPDATE verifications SET status=? WHERE id=? AND created_at=?','send_failed',id,created);throw e;}
  return {submitted:true,expiresAt:expires,message:'The provider accepted the verification request. Enter the code when it arrives.'};
}
async function checkVerification(p:Profile,channel:'phone'|'email',input:unknown) {
  const schema=channel==='phone'?z.object({phone,code:z.string().regex(/^\d{4,10}$/)}).strict():z.object({email,code:z.string().regex(/^\d{6}$/)}).strict();
  const v=schema.parse(input), target='phone' in v?v.phone:v.email;
  const id=`${p.userId}:${channel}`,r=await first('SELECT * FROM verifications WHERE id=?',id);
  if(!r||r.status!=='pending'||r.target!==target||r.expires_at<now())throw new LvrError('verification_expired','Request a new code for this phone or email.');
  const attempt=await run('UPDATE verifications SET attempts=attempts+1 WHERE id=? AND status=? AND attempts<5 AND expires_at>? AND created_at=?',id,'pending',now(),r.created_at);
  if(!attempt.meta.changes)throw new LvrError('verification_attempts','Too many attempts. Request a new code.');
  let verified=false;
  if(channel==='phone'){const c=await deliverySettings();verified=(await checkPhoneCode({accountSid:c.accountSid,authToken:c.authToken,serviceSid:c.serviceSid},target,v.code)).verified;}
  else {const actual=await sha256(`${id}:${v.code}:${vaultKey()}`);let diff=actual.length^r.code_hash.length;for(let i=0;i<actual.length;i++)diff|=actual.charCodeAt(i)^r.code_hash.charCodeAt(i);verified=diff===0;}
  if(!verified)throw new LvrError('invalid_code','The verification code was not accepted.');
  // Bind the profile update to the same still-pending challenge. A newer code cannot verify an older target.
  const field=channel==='phone'?'phone':'contact_email',flag=channel==='phone'?'phone_verified':'contact_email_verified';
  const update=await run(`UPDATE profiles SET ${field}=?,${flag}=1,updated_at=? WHERE user_id=? AND EXISTS(SELECT 1 FROM verifications WHERE id=? AND created_at=? AND status=? AND expires_at>?)`,target,now(),p.userId,id,r.created_at,'pending',now());
  if(!update.meta.changes)throw new LvrError('verification_superseded','This verification expired or was replaced. Request a new code.');
  await run('UPDATE verifications SET status=? WHERE id=? AND created_at=?','verified',id,r.created_at);
  return {verified:true};
}

async function integrationWrite() {
  throw new LvrError('use_vendor_marketplace','Legacy vendor actions are paused. Select an association-approved vendor in the marketplace, verify its connection, and activate the integration.',403);
}

export async function executeAction(user:ChatGPTUser,action:string,input:unknown,channel:'ui'|'mcp'='ui'):Promise<unknown> {
  const p=await profileFor(user);
  try {
    let result:unknown;
    switch(action){
      case 'get_context': return workspace(user);
      case 'save_profile':result=await saveProfile(p,input);break;
      case 'verify_member':await requireMember(p);result={verified:true,method:'Current authorized member connection',memberId:p.memberId,role:p.role};break;
      case 'save_member':
        requireAdmin(p);
        throw new LvrError('member_source_read_only','Member and Office records come from the association’s Trestle connection. Update the authoritative source instead of creating or editing members here.',403);
      case 'save_policy':result=await savePolicy(p,input);break;
      case 'save_integration':result=await saveIntegration(p,input,channel);break;
      case 'test_integration':result=await testIntegration(p,input);break;
      case 'save_delivery_settings':result=await saveDeliverySettings(p,input,channel);break;
      case 'start_phone_verification':result=await beginVerification(p,'phone',input);break;
      case 'start_email_verification':result=await beginVerification(p,'email',input);break;
      case 'check_phone_verification':result=await checkVerification(p,'phone',input);break;
      case 'check_email_verification':result=await checkVerification(p,'email',input);break;
      case 'prepare_invitation':case 'send_invitation':case 'revoke_invitation':case 'accept_invitation':case 'inspect_invitation':case 'record_external_invitation_send':result=await invitationAction(p,action,input);break;
      case 'search_listings':result=await searchListings(p,input);break;
      case 'sync_client':result=await integrationWrite();break;
      case 'get_marketplace':return marketplaceState(p,z.object({scope:z.enum(['account','association']).default('account')}).strict().parse(input||{}).scope);
      case 'search_registered_members':return searchRegisteredMembers(p,input);
      case 'get_member_visibility':return readMyVisibility(p);
      case 'set_member_visibility':result=await saveMemberVisibility(p,input);break;
      case 'select_vendor':result=await selectVendor(p,input);break;
      case 'set_listing_provider':result=await setListingVendor(p,input);break;
      case 'test_vendor_connection':result=await testVendorConnection(p,input);break;
      case 'set_vendor_enabled':result=await setVendorConnectionEnabled(p,input);break;
      case 'execute_vendor_action':result=await executeVendorAction(p,input);break;
      default:throw new LvrError('unknown_action','This action is not supported.',404);
    }
    if(!['inspect_invitation','search_listings'].includes(action))await log(p,action,'success');
    return result;
  } catch(e) {
    // No credentials, codes, invite tokens, search criteria, or provider response bodies are logged.
    if(!['get_context','inspect_invitation'].includes(action))await log(p,action,'failed',e instanceof LvrError?e.code:'request_failed');
    throw e;
  }
}
