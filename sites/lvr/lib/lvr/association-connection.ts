import { z } from 'zod';
import { env } from 'cloudflare:workers';
import type { Profile } from './types';
import { database, first, run, now, uid, json, vaultKey, requireAdmin, log, LvrError, type Row } from './store';
import { openSecret, sealSecret, ProviderError } from './security';
import { TRESTLE_API_URL, validateTrestleApiUrl, checkTrestleAccount, searchTrestleDirectory, getTrestleMember, type TrestleConfig, type TrestleCapabilities, type TrestleCapabilityIssues, type TrestleDirectoryKind } from './providers';
import { projectVendorDirectory,projectVendorMember } from './association-vendor-directory';

import { associationMcpConfigured, lookupAssociationMcpMember } from './association-mcp';

export const ASSOCIATION_CONNECTION_KIND = 'trestle';
const ASSOCIATION = 'association';
const TEST_MODE_SETTING='association_connection_test_mode';
const credentials = z.object({
  clientId:z.string().trim().max(500).optional().default(''), clientSecret:z.string().trim().max(12000).optional().default(''),
  apiUrl:z.string().trim().max(1000).optional().default(TRESTLE_API_URL), enabled:z.boolean().optional().default(true),
}).strict();
export interface AssociationConnectionConfig {
  provider?:'trestle'; accountActive?:boolean; connectionRevision?:string;
  connectedAt?:string; verifiedAt?:string; verificationRevision?:string;
  capabilities?:TrestleCapabilities; capabilityIssues?:TrestleCapabilityIssues;
}
const emptyCapabilities = ():TrestleCapabilities=>({members:null,offices:null,properties:null});
/** Explicit Las Vegas setup testing mode; it never authenticates a member. */
export async function associationTestingMode():Promise<boolean>{
  const row=await first('SELECT data FROM policies WHERE id=?',TEST_MODE_SETTING);
  if(row){const value=json<{enabled?:boolean;market?:string}>(row.data,{});return value.enabled===true&&value.market==='las-vegas';}
  return env.LVR_ASSOCIATION_TEST_MODE==='las-vegas';
}
export async function setAssociationTestingMode(p:Profile,input:unknown){
  requireAdmin(p);const value=z.object({enabled:z.boolean(),market:z.literal('las-vegas')}).strict().parse(input);
  const db=database(),stamp=now(),data=JSON.stringify({...value,revision:uid()});
  await db.batch([
    db.prepare('INSERT INTO policies(id,data,updated_by,updated_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_by=excluded.updated_by,updated_at=excluded.updated_at').bind(TEST_MODE_SETTING,data,p.userId,stamp),
    db.prepare("UPDATE association_journeys SET input_hash='',lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association'").bind(stamp),
  ]);
  await log(p,'association_testing_mode',value.enabled?'enabled':'disabled','Las Vegas association connection test bypass '+(value.enabled?'enabled':'disabled')+'. Account and member credential activity remain separately verified.');
  return status(ASSOCIATION);
}
function memberOwner(p:Profile):string {
  if(!p.userId||p.userId===ASSOCIATION)throw new LvrError('sign_in_required','Sign in before configuring your Trestle credentials.',401);
  return p.userId;
}
async function connectionRow(owner:string) { return first('SELECT * FROM integrations WHERE owner_id=? AND kind=?',owner,ASSOCIATION_CONNECTION_KIND); }
function configured(row:Row|null):row is Row {
  return !!row && row.endpoint===TRESTLE_API_URL && !!row.enabled && !!row.client_id && !!row.secret_cipher;
}
async function currentConnection(owner:string) {
  const row=await connectionRow(owner);
  if(!configured(row))throw new LvrError('trestle_connection_required',owner===ASSOCIATION?'Configure the association’s Trestle client ID, client secret, and API URL.':'Configure and verify your own Trestle client credentials.',409);
  return row;
}
async function providerConfig(row:Row):Promise<TrestleConfig> { return {clientId:String(row.client_id),secret:await openSecret(row.secret_cipher,vaultKey()),apiUrl:validateTrestleApiUrl(row.endpoint)}; }
async function unchanged(row:Row) {
  const current=await connectionRow(row.owner_id);
  if(!configured(current)||current.id!==row.id||current.secret_cipher!==row.secret_cipher||current.client_id!==row.client_id||current.endpoint!==row.endpoint||json<AssociationConnectionConfig>(current.config,{}).connectionRevision!==json<AssociationConnectionConfig>(row.config,{}).connectionRevision)
    throw new LvrError('association_connection_changed','The Trestle connection changed during this request. Refresh and try again.',409);
}
function safeMessage(error:unknown):string { return error instanceof ProviderError||error instanceof LvrError?error.message:'Trestle authentication could not be verified. Try again later.'; }
async function status(owner:string) {
  const row=await connectionRow(owner),config=json<AssociationConnectionConfig>(row?.config,{});
  const connected=configured(row), accountActive=connected&&row.status==='connected'&&config.accountActive===true&&!row.last_error;
  const testingMode=owner===ASSOCIATION&&await associationTestingMode();
  return {provider:'trestle' as const,connected,ready:accountActive||testingMode,accountActive,setupRequired:!connected&&!testingMode,testingMode,testMarket:testingMode?'las-vegas' as const:null,connectionTestSkipped:testingMode,canQueryDirectory:connected||testingMode,directorySource:connected?'trestle' as const:testingMode?'marketplace' as const:null,
    endpoint:row?.endpoint||TRESTLE_API_URL,clientId:String(row?.client_id||''),secretConfigured:!!row?.secret_cipher,enabled:!!row?.enabled,
    status:accountActive?'connected':testingMode?'testing':connected?'error':'disconnected',capabilities:config.capabilities||emptyCapabilities(),capabilityIssues:config.capabilityIssues||{},
    ...(row?.last_error?{message:String(row.last_error)}:{}),...(config.connectedAt?{connectedAt:config.connectedAt}:{}),...(row?.last_checked_at?{lastCheckedAt:String(row.last_checked_at)}:{})};
}
async function recordAccountError(row:Row,error:unknown) {
  const db=database(),stamp=now(),config=JSON.stringify({...json<AssociationConnectionConfig>(row.config,{}),accountActive:false,verificationRevision:uid()});
  await db.batch([
    db.prepare('UPDATE integrations SET config=?,status=?,last_error=?,last_checked_at=? WHERE id=? AND owner_id=? AND kind=? AND secret_cipher=? AND client_id=? AND endpoint=?').bind(config,'error',safeMessage(error).slice(0,500),stamp,row.id,row.owner_id,ASSOCIATION_CONNECTION_KIND,row.secret_cipher,row.client_id,row.endpoint),
    db.prepare("UPDATE association_journeys SET lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND ?='association' AND EXISTS(SELECT 1 FROM integrations WHERE owner_id=? AND kind=? AND secret_cipher=? AND config=?)").bind(stamp,row.owner_id,row.owner_id,ASSOCIATION_CONNECTION_KIND,row.secret_cipher,config),
  ]);
}
async function recordResourceError(row:Row,kind:TrestleDirectoryKind,error:unknown) {
  if(error instanceof ProviderError&&['TRESTLE_AUTH_FAILED','TRESTLE_AUTH_UNAVAILABLE'].includes(error.code)){await recordAccountError(row,error);return;}
  if(!(error instanceof ProviderError)||[400,404].includes(error.status||0))return;
  const current=await connectionRow(row.owner_id);
  if(!current||current.secret_cipher!==row.secret_cipher||current.client_id!==row.client_id||current.endpoint!==row.endpoint)return;
  const config=json<AssociationConnectionConfig>(current.config,{});
  const updated={...config,verificationRevision:uid(),capabilities:{...(config.capabilities||emptyCapabilities()),[kind]:[401,403].includes(error.status||0)?false:null},capabilityIssues:{...config.capabilityIssues,[kind]:safeMessage(error).slice(0,500)}};
  // Resource authorization does not revoke an account whose token authenticated.
  await run('UPDATE integrations SET config=? WHERE id=? AND owner_id=? AND secret_cipher=? AND config IS ?',JSON.stringify(updated),current.id,current.owner_id,current.secret_cipher,current.config);
}
async function save(p:Profile,owner:string,input:unknown,includeCapabilities:boolean) {
  const value=credentials.parse(input),existing=await connectionRow(owner);
  if(!value.enabled)return disable(p,owner,existing,false);
  const apiUrl=validateTrestleApiUrl(value.apiUrl||TRESTLE_API_URL);
  if(!value.clientId)throw new LvrError('client_id_required','Enter the Trestle client ID.',400);
  let secret=value.clientSecret;
  if(!secret){
    if(!existing?.secret_cipher||existing.client_id!==value.clientId||existing.endpoint!==apiUrl)throw new LvrError('secret_required','Enter the client secret when adding credentials or changing the client ID or API URL.',400);
    secret=await openSecret(existing.secret_cipher,vaultKey());
  }
  const checked=await checkTrestleAccount({clientId:value.clientId,secret,apiUrl},{includeCapabilities});
  const stamp=now(),cipher=await sealSecret(secret,vaultKey()),db=database();
  const config:AssociationConnectionConfig={provider:'trestle',accountActive:true,connectionRevision:uid(),connectedAt:stamp,verifiedAt:stamp,verificationRevision:uid(),capabilities:checked.capabilities,capabilityIssues:checked.capabilityIssues};
  const write=existing
    ?db.prepare('UPDATE integrations SET endpoint=?,client_id=?,secret_cipher=?,enabled=1,status=?,config=?,last_checked_at=?,last_error=NULL,updated_at=? WHERE id=? AND owner_id=? AND kind=? AND secret_cipher IS ? AND client_id IS ? AND endpoint IS ? AND config IS ?').bind(apiUrl,value.clientId,cipher,'connected',JSON.stringify(config),stamp,stamp,existing.id,owner,ASSOCIATION_CONNECTION_KIND,existing.secret_cipher,existing.client_id,existing.endpoint,existing.config)
    :db.prepare('INSERT OR IGNORE INTO integrations(id,owner_id,kind,endpoint,client_id,secret_cipher,enabled,status,config,last_checked_at,updated_at) VALUES(?,?,?,?,?,?,1,?,?,?,?)').bind(uid(),owner,ASSOCIATION_CONNECTION_KIND,apiUrl,value.clientId,cipher,'connected',JSON.stringify(config),stamp,stamp);
  const results=await db.batch([write,db.prepare("UPDATE association_journeys SET input_hash='',lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND ?='association' AND EXISTS(SELECT 1 FROM integrations WHERE owner_id=? AND kind=? AND secret_cipher=?)").bind(stamp,owner,owner,ASSOCIATION_CONNECTION_KIND,cipher)]);
  if(!results[0].meta.changes)throw new LvrError('association_connection_changed','The connection changed while these credentials were being verified. Refresh and try again.',409);
  await log(p,owner===ASSOCIATION?'association_connection':'member_connection','active','Trestle accepted the account credentials. Resource access is reported separately.');
  return status(owner);
}
async function check(owner:string,includeCapabilities:boolean) {
  const row=await currentConnection(owner);
  try{
    const checked=await checkTrestleAccount(await providerConfig(row),{includeCapabilities});
    await unchanged(row);
    const previous=json<AssociationConnectionConfig>(row.config,{}),stamp=now();
    const config={...previous,provider:'trestle',accountActive:true,verifiedAt:stamp,verificationRevision:uid(),...(includeCapabilities?{capabilities:checked.capabilities,capabilityIssues:checked.capabilityIssues}:{})};
    const result=await run('UPDATE integrations SET config=?,status=?,last_checked_at=?,last_error=NULL WHERE id=? AND owner_id=? AND kind=? AND enabled=1 AND secret_cipher=? AND client_id=? AND endpoint=? AND config IS ? AND status IS ? AND last_checked_at IS ? AND last_error IS ?',JSON.stringify(config),'connected',stamp,row.id,owner,ASSOCIATION_CONNECTION_KIND,row.secret_cipher,row.client_id,row.endpoint,row.config,row.status,row.last_checked_at,row.last_error);
    if(!result.meta.changes)throw new LvrError('association_connection_changed','The Trestle connection changed during this check. Refresh and try again.',409);
    return status(owner);
  }catch(error){if(!(error instanceof LvrError&&error.code==='association_connection_changed'))await recordAccountError(row,error);throw error;}
}
async function disable(p:Profile,owner:string,row:Row|null,clearCredential:boolean) {
  const db=database(),stamp=now(),config=JSON.stringify({...json<AssociationConnectionConfig>(row?.config,{}),provider:'trestle',accountActive:false,connectionRevision:uid(),verificationRevision:uid()});
  const write=row
    ?db.prepare('UPDATE integrations SET enabled=0,secret_cipher=?,status=?,config=?,last_error=NULL,updated_at=? WHERE id=? AND owner_id=? AND kind=? AND secret_cipher IS ? AND config IS ?').bind(clearCredential?'':row.secret_cipher,'disconnected',config,stamp,row.id,owner,ASSOCIATION_CONNECTION_KIND,row.secret_cipher,row.config)
    :db.prepare('INSERT OR IGNORE INTO integrations(id,owner_id,kind,endpoint,enabled,status,config,updated_at) VALUES(?,?,?,?,0,?,?,?)').bind(uid(),owner,ASSOCIATION_CONNECTION_KIND,TRESTLE_API_URL,'disconnected',config,stamp);
  const results=await db.batch([write,db.prepare("UPDATE association_journeys SET input_hash='',lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND ?='association' AND EXISTS(SELECT 1 FROM integrations WHERE owner_id=? AND kind=? AND config=?)").bind(stamp,owner,owner,ASSOCIATION_CONNECTION_KIND,config)]);
  if(!results[0].meta.changes)throw new LvrError('association_connection_changed','The connection changed. Refresh before disconnecting it.',409);
  await log(p,owner===ASSOCIATION?'association_connection':'member_connection','disconnected','Trestle account authorization disabled.');
  return status(owner);
}

export async function associationConnectionStatus(p:Profile){requireAdmin(p);return status(ASSOCIATION);}
export async function saveAssociationConnection(p:Profile,input:unknown){requireAdmin(p);return save(p,ASSOCIATION,input,true);}
export async function checkAssociationConnection(p:Profile){requireAdmin(p);return check(ASSOCIATION,true);}
export async function disconnectAssociationConnection(p:Profile){requireAdmin(p);return disable(p,ASSOCIATION,await connectionRow(ASSOCIATION),true);}
export async function memberConnectionStatus(p:Profile){return status(memberOwner(p));}
export async function saveMemberConnection(p:Profile,input:unknown){return save(p,memberOwner(p),input,false);}
export async function checkMemberConnection(p:Profile){return check(memberOwner(p),false);}
export async function assertCurrentMemberCredentialAuthority(p:Profile):Promise<void>{
  const owner=memberOwner(p),row=await connectionRow(owner);
  if(!configured(row))throw new LvrError('membership_not_active','Your own Trestle connection is disabled or unavailable. Reconnect it before continuing.',403);
  let result;
  try{result=await check(owner,false);}
  catch(error){
    if(error instanceof LvrError)throw error;
    const rejected=error instanceof ProviderError&&error.code==='TRESTLE_AUTH_FAILED';
    throw new LvrError(rejected?'membership_not_active':'membership_source_unavailable',rejected?'Trestle rejected your account credentials. Verify or replace them before continuing.':'Your Trestle account could not be checked. Try again when the provider is available.',rejected?403:503);
  }
  if(!result.accountActive)throw new LvrError('membership_not_active','Trestle has not verified your account credentials.',403);
}
export async function readAssociationDirectory(p:Profile,kind:TrestleDirectoryKind,input:unknown){
  requireAdmin(p);const candidate=await connectionRow(ASSOCIATION);
  if(!configured(candidate)&&await associationTestingMode()){
    const values=z.object({q:z.string().trim().max(80).refine(value=>!value||value.length>=2).refine(value=>!/[\u0000-\u001f\u007f]/.test(value)).optional(),offset:z.number().int().min(0).max(20000).default(0),limit:z.number().int().min(1).max(50).default(25)}).strict().parse(input);
    if(kind!=='members'&&kind!=='offices')throw new LvrError('invalid_action','Choose Member or Office records.',400);
    const {readSelectedVendorCapability,listingVendorSnapshot}=await import('./marketplace');
    const source=await listingVendorSnapshot(p,'association');
    const raw=await readSelectedVendorCapability(p,kind==='members'?'directory.members':'directory.offices',{'directory.q':values.q,'directory.offset':values.offset,'directory.limit':values.limit},'association');
    const currentSource=await listingVendorSnapshot(p,'association');
    if(!source||!currentSource||source.revision!==currentSource.revision||!await associationTestingMode()||configured(await connectionRow(ASSOCIATION)))throw new LvrError('association_connection_changed','The directory source changed during this request. Refresh and try again.',409);
    return {...projectVendorDirectory(raw,kind,values),sourceEndpoint:source.endpoint};
  }
  const row=await currentConnection(ASSOCIATION);
  try{const result=await searchTrestleDirectory(await providerConfig(row),kind,input);await unchanged(row);return {...result,sourceEndpoint:String(row.endpoint)};}
  catch(error){await recordResourceError(row,kind,error);throw error;}
}
async function memberRead(memberId:string){
  const row=await currentConnection(ASSOCIATION);
  try{const member=await getTrestleMember(await providerConfig(row),memberId);await unchanged(row);return member;}
  catch(error){await recordResourceError(row,'members',error);throw error;}
}
export async function readAssociationMember(p:Profile,memberId:string){
  requireAdmin(p);
  if(await associationMcpConfigured())return lookupAssociationMcpMember(memberId);
  if(!configured(await connectionRow(ASSOCIATION))&&await associationTestingMode()){
    const key=z.string().trim().min(1).max(80).refine(value=>!/[\u0000-\u001f\u007f]/.test(value)).parse(memberId);
    const {readSelectedVendorCapability}=await import('./marketplace');
    const raw=await readSelectedVendorCapability(p,'member.detail',{'member.key':key},'association');
    if(!await associationTestingMode()||configured(await connectionRow(ASSOCIATION)))throw new LvrError('association_connection_changed','The directory source changed during this request. Refresh and try again.',409);
    return projectVendorMember(raw,key);
  }
  return memberRead(memberId);
}
export async function readAssociationMemberForVerification(memberId:string){
  let member;
  if(await associationMcpConfigured()){
    member=await lookupAssociationMcpMember(memberId);
  }else if(!configured(await connectionRow(ASSOCIATION))&&await associationTestingMode()){
    const {readAssociationVendorMemberForVerification}=await import('./marketplace');
    const raw=await readAssociationVendorMemberForVerification(memberId);
    if(!await associationTestingMode()||configured(await connectionRow(ASSOCIATION)))throw new LvrError('association_connection_changed','The directory source changed during this request. Try again.',409);
    member=projectVendorMember(raw,memberId);
  }else member=await memberRead(memberId);
  if(member.memberId!==memberId)throw new LvrError('source_member_mismatch','The source did not confirm that MLS member ID.',403);
  return member;
}
