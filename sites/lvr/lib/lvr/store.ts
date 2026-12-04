import { env } from 'cloudflare:workers';
import type { ChatGPTUser } from '@/app/chatgpt-auth';
import type { Profile, FeedPolicy, Integration, Workspace, DeliveryConfigurationStatus } from './types';
import { BASELINE_POLICY, resolvePolicy } from './policy';
import { openSecret } from './security';
import { MEMBER_REVISION_SQL } from './member-record';
import { TRESTLE_API_URL } from './trestle-endpoints';

export class LvrError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); this.name='LvrError'; }
}
export function database(): D1Database {
  if (!env.DB) throw new LvrError('storage_unavailable','The workspace database is not available.',503);
  return env.DB;
}
export const now = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();
export const json = <T>(s: unknown, fallback: T): T => { try { return typeof s==='string' ? JSON.parse(s) : fallback; } catch { return fallback; } };
export function vaultKey(): string { if(!env.LVR_VAULT_KEY) throw new LvrError('vault_unavailable','Credential storage has not been configured.',503); return env.LVR_VAULT_KEY; }
export function siteUrl(): string { return env.LVR_PUBLIC_URL || 'https://lvr-realtors-connector.jason12474.chatgpt.site'; }
// SQLite query projections vary per prepared statement. Public results are explicitly projected below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export async function first(sql: string, ...args: unknown[]): Promise<Row|null> { return database().prepare(sql).bind(...args).first<Row>(); }
export async function all(sql: string, ...args: unknown[]): Promise<Row[]> { return (await database().prepare(sql).bind(...args).all<Row>()).results; }
export async function run(sql: string, ...args: unknown[]) { return database().prepare(sql).bind(...args).run(); }
export async function log(profile: Profile, action: string, outcome: string, detail='') {
  await run('INSERT INTO audit_events (id,owner_id,brokerage_id,action,outcome,detail,created_at) VALUES (?,?,?,?,?,?,?)',uid(),profile.userId,profile.brokerageId,action,outcome,detail.slice(0,350),now());
}

export async function profileFor(user: ChatGPTUser): Promise<Profile> {
  const email=user.email.toLowerCase().trim();
  await run('INSERT INTO profiles (user_id,email,display_name,contact_email,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO NOTHING',user.userId,email,user.fullName||email,email,now());
  let row=(await first('SELECT * FROM profiles WHERE user_id=?',user.userId))!;
  if(row.email!==email) {
    await run('UPDATE profiles SET email=?,contact_email_verified=CASE WHEN contact_email=? THEN 1 ELSE 0 END,updated_at=? WHERE user_id=?',email,email,now(),user.userId);
    row=(await first('SELECT * FROM profiles WHERE user_id=?',user.userId))!;
  }
  const bindingRecord=await first(`SELECT m.*,b.member_revision=${MEMBER_REVISION_SQL} AS binding_valid FROM member_bindings b JOIN members m ON m.member_id=b.member_id WHERE b.owner_id=?`,user.userId);
  const binding=bindingRecord?.binding_valid?bindingRecord:null;
  // Once an account is bound, registry changes require a fresh verification;
  // legacy email matching must not restore stale authority.
  const member=bindingRecord?binding:await first('SELECT * FROM members WHERE email=? AND member_id=? AND license_number=?',email,row.member_id,row.license_number);
  const owner=!!env.LVR_OWNER_EMAIL && email===env.LVR_OWNER_EMAIL.toLowerCase().trim();
  const relation=await first('SELECT * FROM relationships WHERE client_id=? AND status=?',user.userId,'active');
  const ownConnection=await first("SELECT * FROM integrations WHERE owner_id=? AND kind='trestle'",user.userId);
  const connectionConfig=json<{accountActive?:boolean}>(ownConnection?.config,{});
  const credentialActive=!!ownConnection?.enabled&&!!ownConnection.secret_cipher&&!!ownConnection.client_id&&ownConnection.endpoint===TRESTLE_API_URL&&ownConnection.status==='connected'&&connectionConfig.accountActive===true&&!ownConnection.last_error;
  // A selected personal connection, including a revoked one, takes precedence.
  // A stale directory identity cannot reactivate a rejected credential.
  const sourceActive=!!member?.active;
  const active=ownConnection?credentialActive:sourceActive;
  const sourceIdentity=sourceActive?member:null;
  return {
    userId:user.userId,email,displayName:row.display_name,role:owner?'admin':active?(sourceIdentity?.role==='broker'?'broker':'agent'):relation?'consumer':'pending',
    memberId:ownConnection?(sourceIdentity?.member_id||''):binding?binding.member_id:row.member_id,licenseNumber:ownConnection?(sourceIdentity?.license_number||''):binding?binding.license_number:row.license_number,brokerageId:active&&sourceIdentity?sourceIdentity.brokerage_id:'',
    phone:row.phone,phoneVerified:!!row.phone_verified,contactEmail:row.contact_email,contactEmailVerified:!!row.contact_email_verified,
    membershipStatus:active?'active':ownConnection||member?'suspended':'pending',membershipMethod:ownConnection?'credential':member?'directory':'none',updatedAt:row.updated_at,
  };
}
export function requireAdmin(p:Profile) { if(p.role!=='admin') throw new LvrError('forbidden','Only the workspace administrator can manage association settings.',403); }
export async function requireBroker(p:Profile) {
  if(p.role==='admin')return;
  if(p.role!=='broker')throw new LvrError('forbidden','A verified broker is required for broker permissions.',403);
  await requireMember(p);
}
export async function requireMember(p:Profile) {
  if(p.membershipStatus!=='active') throw new LvrError('membership_required','Verify your member record before using listing feeds or client invitations.',403);
  if(p.membershipMethod==='directory' && !p.brokerageId) throw new LvrError('brokerage_required','Your member identity is verified. Ask the association to supply your brokerage ID before using listing feeds or client invitations.',403);
  const { assertCurrentMemberAuthority } = await import('./member-authorization');
  await assertCurrentMemberAuthority(p);
}
export async function requireContact(p:Profile) {
  await requireMember(p);
  if(!p.phoneVerified||!p.contactEmailVerified) throw new LvrError('contact_verification_required','Verify your phone and contact email before inviting clients or writing to integrations.',403);
}
export async function policiesFor(p: Profile) {
  const base=resolvePolicy({...BASELINE_POLICY,...json<Partial<FeedPolicy>>((await first('SELECT data FROM policies WHERE id=?','association'))?.data,{})});
  const published=await first("SELECT a.version,p.policy,p.bundle_hash,p.published_at FROM governance_active a LEFT JOIN governance_publications p ON p.id=a.publication_id AND p.version=a.version WHERE a.id='association'");
  if(published && !published.policy)throw new LvrError('governance_unavailable','The active association policy could not be loaded. Feed access is paused.',503);
  const publishedPolicy=published?json<FeedPolicy|null>(published.policy,null):null;
  if(published && (!publishedPolicy||typeof publishedPolicy!=='object'||typeof publishedPolicy.approved!=='boolean'||['allowListingSearch','allowClientInvites','allowCrmWrites','allowDotloopWrites'].some(key=>typeof (publishedPolicy as unknown as Record<string,unknown>)[key]!=='boolean')))
    throw new LvrError('governance_unavailable','The active association policy is invalid. Feed access is paused.',503);
  // Staged document-derived settings may be complete before release verification.
  // Only an active publication can authorize runtime listing distribution.
  const association=publishedPolicy?resolvePolicy(publishedPolicy):resolvePolicy({...base,approved:false});
  const broker=p.brokerageId?json<Partial<FeedPolicy>|null>((await first('SELECT data FROM policies WHERE id=?',`broker:${p.brokerageId}`))?.data,null):null;
  return {association,base,broker,effective:resolvePolicy(association,broker||undefined),governance:published?{version:published.version as number,hash:published.bundle_hash as string,publishedAt:published.published_at as string}:null};
}
export function publicIntegration(row:Row):Integration {
  const c=json<Row>(row.config,{});
  return {id:row.id,kind:row.kind,endpoint:row.endpoint,clientId:row.client_id,enabled:!!row.enabled,secretConfigured:!!row.secret_cipher,status:row.status,
    searchTool:c.searchTool||'',detailTool:c.detailTool||'',writeTool:c.writeTool||'',allowWrites:!!c.allowWrites,
    lastCheckedAt:row.last_checked_at,lastError:row.last_error,updatedAt:row.updated_at};
}
// Optional vendors are exposed through the approved marketplace. Legacy records
// remain encrypted in storage, but are never reported as usable connections.
export async function integrationRows(ownerId:string) { return all('SELECT * FROM integrations WHERE owner_id=? AND kind IN (?,?)',ownerId,'trestle','mls'); }
export async function integrationSecret(row:Row):Promise<string> { return row.secret_cipher?openSecret(row.secret_cipher,vaultKey()):''; }
export interface DeliverySettings {
  accountSid: string; authToken: string; serviceSid: string; messagingServiceSid: string;
  apiKey: string; from: string;
}
export async function deliverySnapshot():Promise<{row:Row|null;settings:DeliverySettings}> {
  const row=await first('SELECT * FROM integrations WHERE owner_id=? AND kind=?','association','delivery');
  const c=row?.secret_cipher?json<Row>(await integrationSecret(row),{}):{};
  const settings={
    accountSid:c.accountSid||env.TWILIO_ACCOUNT_SID||'',authToken:c.authToken||env.TWILIO_AUTH_TOKEN||'',serviceSid:c.serviceSid||env.TWILIO_VERIFY_SERVICE_SID||'',messagingServiceSid:c.messagingServiceSid||env.TWILIO_MESSAGING_SERVICE_SID||'',
    // Provider-specific storage prevents a legacy email key from being sent to SendGrid.
    apiKey:c.sendgridApiKey||env.SENDGRID_API_KEY||'',from:c.from||env.LVR_EMAIL_FROM||'',
  };
  return {row,settings};
}
export async function deliverySettings():Promise<DeliverySettings> {
  return (await deliverySnapshot()).settings;
}
export async function deliveryConfiguration():Promise<DeliveryConfigurationStatus> {
  const {row,settings:c}=await deliverySnapshot();
  return {
    configured:{accountSid:!!c.accountSid,authToken:!!c.authToken,serviceSid:!!c.serviceSid,messagingServiceSid:!!c.messagingServiceSid,sendgridApiKey:!!c.apiKey,from:!!c.from},
    phoneVerification:!!(c.accountSid&&c.authToken&&c.serviceSid),emailDelivery:!!(c.apiKey&&c.from),smsInvitations:!!(c.accountSid&&c.authToken&&c.messagingServiceSid),updatedAt:row?.updated_at||null,
  };
}
export async function serviceReadiness() {
  const c=await deliverySettings();return {phoneVerification:!!(c.accountSid&&c.authToken&&c.serviceSid),emailDelivery:!!(c.apiKey&&c.from),vault:!!env.LVR_VAULT_KEY};
}
export function publicInvitation(r:Row) { return {id:r.id,email:r.email,clientName:r.client_name,agentName:r.agent_name||'',status:r.expires_at<now()&&r.status!=='accepted'&&r.status!=='revoked'?'expired':r.status,createdAt:r.created_at,expiresAt:r.expires_at,acceptedAt:r.accepted_at,providerId:r.provider_id}; }
export async function workspace(user:ChatGPTUser):Promise<Workspace> {
  const p=await profileFor(user), policies=await policiesFor(p);
  const [integrations,invitations,clients,events,members,services,relationship,delivery]=await Promise.all([
    integrationRows(p.userId),
    all('SELECT i.*,p.display_name AS agent_name FROM invitations i JOIN profiles p ON p.user_id=i.agent_id WHERE i.agent_id=? ORDER BY i.created_at DESC LIMIT 50',p.userId),
    all('SELECT r.*,p.display_name AS agent_name FROM relationships r JOIN profiles p ON p.user_id=r.agent_id WHERE r.agent_id=? AND r.status=? ORDER BY r.accepted_at DESC LIMIT 100',p.userId,'active'),
    p.role==='admin'?all('SELECT * FROM audit_events ORDER BY created_at DESC LIMIT 75'):all('SELECT * FROM audit_events WHERE owner_id=? ORDER BY created_at DESC LIMIT 50',p.userId),
    p.role==='admin'?all('SELECT * FROM members ORDER BY display_name LIMIT 200'):Promise.resolve([]),serviceReadiness(),
    first('SELECT r.*,p.display_name AS agent_name,p.member_id,p.brokerage_id FROM relationships r JOIN profiles p ON p.user_id=r.agent_id WHERE r.client_id=? AND r.status=?',p.userId,'active'),
    p.role==='admin'?deliveryConfiguration():Promise.resolve(null),
  ]);
  return {profile:p,integrations:integrations.map(publicIntegration),policy:policies.effective,associationPolicy:policies.association,baseAssociationPolicy:p.role==='admin'?policies.base:undefined,brokerPolicy:policies.broker,governance:policies.governance,
    invitations:invitations.map(publicInvitation),clients:clients.map(r=>({id:r.client_id,clientName:r.client_name,email:r.email,agentName:r.agent_name,status:r.status,acceptedAt:r.accepted_at})),
    members:members.map(r=>({memberId:r.member_id,licenseNumber:r.license_number,email:r.email,phone:r.phone,displayName:r.display_name,brokerageId:r.brokerage_id,role:r.role,active:!!r.active})),
    audit:events.map(r=>({id:r.id,action:r.action,outcome:r.outcome,createdAt:r.created_at,detail:r.detail})),services,delivery,setupUrl:`${siteUrl()}/${p.role==='admin'?'admin':'dashboard'}`,
    activeAgent:relationship?{name:relationship.agent_name,memberId:relationship.member_id,brokerageId:relationship.brokerage_id}:null,
    permissions:{manageAssociation:p.role==='admin',manageBroker:p.role==='admin'||p.role==='broker',search:policies.effective.approved&&policies.effective.allowListingSearch&&(p.membershipStatus==='active'||!!relationship),invite:p.membershipStatus==='active'&&p.phoneVerified&&p.contactEmailVerified&&policies.effective.allowClientInvites},
  };
}
