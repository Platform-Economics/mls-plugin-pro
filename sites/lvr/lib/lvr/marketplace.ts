import { z } from 'zod';
import type { Profile } from './types';
import type { AssociationVendor, VendorCapability, VendorCapabilityKey } from './association-vendor-types';
import type { MarketplaceState, VendorConnection, VendorConnectionScope, VendorCapabilityStatus } from './marketplace-types';
import { publicVendor, vendorCapabilitySchema } from './association-vendors';
import { all, database, first, json, LvrError, now, requireAdmin, requireContact, requireMember, policiesFor, run, uid, vaultKey, type Row } from './store';
import { sealSecret, openSecret, sha256, validateEndpoint, ProviderError } from './security';
import { callMcp, discoverMcp, type McpTool, type SearchCriteria } from './providers';
import { billingSettingsStatus } from './vendor-billing';

const scopeSchema=z.enum(['account','association']);
const vendorIdSchema=z.object({vendorId:z.string().uuid(),scope:scopeSchema.default('account')}).strict();
export async function requireMarketplaceUser(profile:Profile){if(profile.role!=='admin')await requireMember(profile);}
export function vendorConnectionOwner(profile:Profile,scope:VendorConnectionScope='account') {
  scopeSchema.parse(scope);
  if(scope==='association'){requireAdmin(profile);return 'association';}
  return profile.userId;
}
function associationJourneyChange(scope:VendorConnectionScope,vendorId:string,settingsChanged=true){
  return database().prepare(`UPDATE association_journeys SET ${settingsChanged?"input_hash='',":''}lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND ?='association' AND changes()>0 AND EXISTS(SELECT 1 FROM vendor_listing_selections WHERE owner_id='association' AND vendor_id=?)`).bind(now(),scope,vendorId);
}
function associationJourneyReadFailure(scope:VendorConnectionScope,vendorId:string){
  // A failed actual read invalidates source proof. Discovery alone cannot restore it.
  // This follows the credential diagnostic CAS in the same transaction.
  return database().prepare(`UPDATE association_journeys SET
    provider_receipt=CASE WHEN json_valid(provider_receipt) THEN CASE WHEN json_type(provider_receipt)='object' THEN json_set(provider_receipt,'$.displayVerified',json('false')) ELSE '{"displayVerified":false}' END ELSE '{"displayVerified":false}' END,
    stage=CASE WHEN status='published' THEN 'verify' ELSE stage END,
    status=CASE WHEN status='published' THEN 'running' ELSE status END,
    lease_token=NULL,lease_until=NULL,updated_at=?
    WHERE id='association' AND ?='association' AND changes()>0 AND EXISTS(SELECT 1 FROM vendor_listing_selections WHERE owner_id='association' AND vendor_id=?)`).bind(now(),scope,vendorId);
}
async function registeredVendor(id:string):Promise<AssociationVendor>{
  const row=await first('SELECT * FROM association_vendors WHERE id=?',id);
  if(!row)throw new LvrError('vendor_not_found','This vendor is no longer in the association catalog.',404);
  const vendor=publicVendor(row);
  if(!vendor.mcpEndpoint)throw new LvrError('vendor_not_ready','Configure the vendor’s MCP endpoint before connecting an account.',409);
  validateEndpoint(vendor.mcpEndpoint);
  return vendor;
}
export function assertApprovedVendor(vendor:AssociationVendor|null):asserts vendor is AssociationVendor{
  if(!vendor||vendor.status!=='approved')throw new LvrError('vendor_not_approved','This vendor is not currently approved by your association. Its actions are unavailable.',403);
  if(!vendor.mcpEndpoint||!vendor.capabilities.length)throw new LvrError('vendor_not_ready','The association has not finished this vendor’s connection and action definitions.',409);
  validateEndpoint(vendor.mcpEndpoint);
  for(const capability of vendor.capabilities)vendorCapabilitySchema.parse(capability);
}
export async function approvedVendor(id:string):Promise<AssociationVendor>{
  const row=await first('SELECT * FROM association_vendors WHERE id=?',id),vendor=row?publicVendor(row):null;
  assertApprovedVendor(vendor);return vendor;
}
export async function vendorConnection(profile:Profile,vendorId:string,scope:VendorConnectionScope='account'){return first('SELECT * FROM vendor_connections WHERE owner_id=? AND vendor_id=?',vendorConnectionOwner(profile,scope),vendorId);}
function authenticated(row:Row,vendor:AssociationVendor){
  return ['active','connected'].includes(row.status)&&!!row.secret_cipher&&row.tested_revision===row.revision&&row.endpoint===vendor.mcpEndpoint;
}
function publicConnection(row:Row,vendor:AssociationVendor,entitlement:Row|null):VendorConnection{
  return {id:row.id,vendorId:row.vendor_id,status:row.status,enabled:!!row.enabled,secretConfigured:!!row.secret_cipher,
    revision:row.revision,vendorRevision:row.vendor_revision,lastCheckedAt:row.last_checked_at,lastError:row.last_error,
    requiresRetest:row.vendor_revision!==vendor.revision||row.tested_revision!==row.revision||row.endpoint!==vendor.mcpEndpoint,
    accountStatus:authenticated(row,vendor)?'active':row.status==='error'?'error':'inactive',capabilityStatus:json<VendorCapabilityStatus>(row.capability_status,{}),
    billing:{status:entitlement?.risk_hold?'on_hold':entitlement?.status||'inactive',validUntil:entitlement?.valid_until||null,cancelAtPeriodEnd:!!entitlement?.cancel_at_period_end,mode:entitlement?.mode||null,riskHold:!!entitlement?.risk_hold}};
}
export async function marketplaceState(profile:Profile,scope:VendorConnectionScope='account'):Promise<MarketplaceState>{
  await requireMarketplaceUser(profile);
  const ownerId=vendorConnectionOwner(profile,scope);
  const [vendors,connections,entitlements,billing,legacy,selection]=await Promise.all([
    profile.role==='admin'?all('SELECT * FROM association_vendors ORDER BY name_key'):all('SELECT * FROM association_vendors WHERE status=? OR id IN (SELECT vendor_id FROM vendor_connections WHERE owner_id=?) ORDER BY name_key','approved',ownerId),
    all('SELECT * FROM vendor_connections WHERE owner_id=?',ownerId),
    all('SELECT e.* FROM vendor_entitlements e JOIN vendor_connections c ON c.id=e.connection_id WHERE c.owner_id=?',ownerId),
    billingSettingsStatus(),first("SELECT count(*) AS total FROM integrations WHERE owner_id=? AND kind IN ('highlevel','dotloop')",ownerId),
    first('SELECT vendor_id FROM vendor_listing_selections WHERE owner_id=?',ownerId),
  ]);
  const items=vendors.map(row=>{const vendor=publicVendor(row),connection=connections.find(c=>c.vendor_id===vendor.id);
    return {vendor,connection:connection?publicConnection(connection,vendor,entitlements.find(e=>e.connection_id===connection.id)||null):null,selectable:vendor.status==='approved'&&!!vendor.mcpEndpoint&&vendor.capabilities.length>0,configurable:!!vendor.mcpEndpoint&&(profile.role==='admin'||vendor.status==='approved'||!!connection),listingSelected:selection?.vendor_id===vendor.id};});
  // Keep removed-vendor subscriptions manageable until their owners cancel them.
  for(const connection of connections.filter(c=>!vendors.some(v=>v.id===c.vendor_id))){
    const vendor:AssociationVendor={id:connection.vendor_id,name:'Removed vendor',category:'other',description:'The association removed this vendor. Actions are blocked; manage any existing subscription below.',website:'',mcpEndpoint:'',status:'suspended',revision:0,authMethod:'bearer',capabilities:[],trestleMetadata:{TRESTLE_API_URL:'',TRESTLE_RETS_ID:'',TRESTLE_TOKEN_URL:''},monthlyPriceCents:0,createdAt:connection.created_at,updatedAt:connection.updated_at};
    items.push({vendor,connection:publicConnection(connection,vendor,entitlements.find(e=>e.connection_id===connection.id)||null),selectable:false,configurable:false,listingSelected:selection?.vendor_id===vendor.id});
  }
  return {items,billing:{configured:billing.configured,mode:billing.mode},billingScope:scope,scope,selectedListingVendorId:selection?.vendor_id||null,legacyConnections:Number(legacy?.total||0)};
}
export async function selectVendor(profile:Profile,input:unknown){
  await requireMarketplaceUser(profile);const {vendorId,scope}=vendorIdSchema.parse(input),ownerId=vendorConnectionOwner(profile,scope),vendor=await registeredVendor(vendorId);
  if(profile.role!=='admin')assertApprovedVendor(vendor);
  await run('INSERT OR IGNORE INTO vendor_connections (id,owner_id,vendor_id,vendor_revision,endpoint,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',uid(),ownerId,vendorId,vendor.revision,vendor.mcpEndpoint,now(),now());
  return marketplaceState(profile,scope);
}
export async function saveVendorConnection(profile:Profile,input:unknown,channel:'ui'|'mcp'='ui'){
  if(channel!=='ui')throw new LvrError('secure_settings_required','Enter credentials in the secure marketplace configuration. Never paste them in chat.',403);
  await requireMarketplaceUser(profile);
  const value=vendorIdSchema.extend({secret:z.string().trim().min(1).max(12000).optional()}).parse(input);
  const vendor=await registeredVendor(value.vendorId),row=await vendorConnection(profile,value.vendorId,value.scope);
  if(!row)throw new LvrError('select_vendor_first','Select this vendor before configuring it.',409);
  if(row.endpoint!==vendor.mcpEndpoint&&!value.secret)throw new LvrError('credential_reentry_required','The approved endpoint changed. Re-enter the credential; an existing secret is never sent to a new endpoint.');
  if(!value.secret&&!row.secret_cipher)throw new LvrError('secret_required','Enter the vendor access token.');
  const cipher=value.secret?await sealSecret(value.secret,vaultKey()):row.secret_cipher;
  const saved=await database().batch([
    database().prepare("UPDATE vendor_connections SET endpoint=?,vendor_revision=?,secret_cipher=?,status='configured',revision=revision+1,tested_revision=NULL,capability_status='{}',last_checked_at=NULL,last_error=NULL,updated_at=? WHERE id=? AND revision=? AND EXISTS(SELECT 1 FROM association_vendors WHERE id=? AND revision=?)").bind(vendor.mcpEndpoint,vendor.revision,cipher,now(),row.id,row.revision,vendor.id,vendor.revision),
    associationJourneyChange(value.scope,vendor.id),
  ]);
  if(!saved[0].meta.changes)throw new LvrError('connection_changed','This connection or vendor changed. Refresh and try again.',409);
  return marketplaceState(profile,value.scope);
}
export async function requireTestedConnection(profile:Profile,vendorId:string,scope:VendorConnectionScope='account'){
  await requireMarketplaceUser(profile);const vendor=await approvedVendor(vendorId),connection=await vendorConnection(profile,vendorId,scope);
  if(!connection||!authenticated(connection,vendor)||connection.vendor_revision!==vendor.revision)
    throw new LvrError('connection_test_required','Connect and successfully test this vendor before activation or use.',409);
  return {vendor,connection};
}
export async function testVendorConnection(profile:Profile,input:unknown){
  await requireMarketplaceUser(profile);const {vendorId,scope}=vendorIdSchema.parse(input),vendor=await registeredVendor(vendorId),connection=await vendorConnection(profile,vendorId,scope);
  if(!connection?.secret_cipher)throw new LvrError('connection_required','Save the vendor credential before testing.',409);
  if(connection.endpoint!==vendor.mcpEndpoint||connection.vendor_revision!==vendor.revision)throw new LvrError('connection_changed','Review and save the updated vendor configuration before testing.',409);
  try{
    const tools=await discoverMcp({endpoint:vendor.mcpEndpoint,secret:await openSecret(connection.secret_cipher,vaultKey())});
    const capabilityStatus:VendorCapabilityStatus={};
    for(const capability of vendor.capabilities)capabilityStatus[capability.key]=capabilityAvailability(capability,tools.find(tool=>tool.name===capability.tool));
    const saved=await run("UPDATE vendor_connections SET status='active',tested_revision=revision,capability_status=?,verification_revision=verification_revision+1,last_checked_at=?,last_error=NULL,updated_at=? WHERE id=? AND revision=? AND verification_revision=? AND EXISTS(SELECT 1 FROM association_vendors WHERE id=? AND revision=?)",JSON.stringify(capabilityStatus),now(),now(),connection.id,connection.revision,connection.verification_revision||0,vendor.id,vendor.revision);
    if(!saved.meta.changes)throw new LvrError('connection_changed','The connection or approval changed during testing. Test its current version.',409);
    return {active:true,connected:true,capabilitiesVerified:vendor.capabilities.length>0&&Object.values(capabilityStatus).every(value=>value.available),message:'The MCP endpoint accepted this account’s credential. Association approval, capability access, and any connection fee are evaluated separately.',state:await marketplaceState(profile,scope)};
  }catch(error){
    if(!(error instanceof LvrError&&error.code==='connection_changed'))await database().batch([
      database().prepare("UPDATE vendor_connections SET status='error',verification_revision=verification_revision+1,last_error=?,last_checked_at=? WHERE id=? AND revision=? AND verification_revision=?").bind('The MCP connection test failed. Check the account credential and endpoint.',now(),connection.id,connection.revision,connection.verification_revision||0),
      associationJourneyChange(scope,vendor.id,false),
    ]);
    throw error;
  }
}
export async function setVendorConnectionEnabled(profile:Profile,input:unknown){
  await requireMarketplaceUser(profile);const {vendorId,enabled,scope}=vendorIdSchema.extend({enabled:z.boolean()}).parse(input),ownerId=vendorConnectionOwner(profile,scope);
  if(enabled)await requireTestedConnection(profile,vendorId,scope);
  const result=await database().batch([
    database().prepare('UPDATE vendor_connections SET enabled=?,updated_at=? WHERE owner_id=? AND vendor_id=?').bind(+enabled,now(),ownerId,vendorId),
    associationJourneyChange(scope,vendorId),
  ]);
  if(!result[0].meta.changes)throw new LvrError('connection_missing','Select this vendor first.',404);
  return {state:await marketplaceState(profile,scope),message:enabled?'Actions enabled, subject to approval, billing, and broker permissions.':'Actions paused. Your subscription is unchanged; use Cancel subscription to stop renewal.'};
}
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
function capabilityAvailability(capability:VendorCapability,tool:McpTool|undefined):{available:boolean;message?:string}{
  if(!tool)return {available:false,message:'The configured MCP tool was not advertised by this account.'};
  if(!object(tool.inputSchema)||tool.inputSchema.type!=='object')return {available:false,message:'The MCP tool does not advertise a supported object input schema.'};
  const paths=capability.fields.map(field=>field.path);
  const required=(schema:Record<string,unknown>,prefix='',depth=0):boolean=>{
    if(depth>4)return false;
    if(schema.required!==undefined&&(!Array.isArray(schema.required)||schema.required.some(key=>typeof key!=='string')))return false;
    for(const key of Array.isArray(schema.required)?schema.required:[]){
      const path=prefix?`${prefix}.${key}`:String(key);
      if(!paths.some(mapped=>mapped===path||mapped.startsWith(`${path}.`)))return false;
      const child=object(schema.properties)?schema.properties[String(key)]:undefined;
      if(object(child)&&child.type==='object'&&!required(child,path,depth+1))return false;
    }
    return true;
  };
  if(!required(tool.inputSchema))return {available:false,message:'The approved mapping does not supply the tool’s required inputs.'};
  return {available:true};
}
export function vendorActionArguments(capability:VendorCapability,values:Record<string,unknown>):Record<string,unknown>{
  vendorCapabilitySchema.parse(capability);const output:Record<string,unknown>=Object.create(null);
  for(const field of capability.fields){const value=values[field.source];if(value===undefined)continue;const parts=field.path.split('.');let cursor=output;for(const part of parts.slice(0,-1)){if(!Object.hasOwn(cursor,part))cursor[part]=Object.create(null);cursor=cursor[part] as Record<string,unknown>;}cursor[parts.at(-1)!]=value;}
  return output;
}
export function assertPaidEntitlement(entitlement:Row|null,billingMode:string|null,current=now()){
  if(!entitlement||entitlement.status!=='active'||entitlement.risk_hold||!entitlement.valid_until||entitlement.valid_until<=current||entitlement.mode!=='live'||billingMode!=='live')
    throw new LvrError('paid_activation_required','An active paid subscription is required for this action. Test-mode payments never enable production vendor writes.',403);
}
async function requireVendorFee(vendor:AssociationVendor,connection:Row){
  if(vendor.monthlyPriceCents===0)return;
  const [entitlement,billing]=await Promise.all([first('SELECT * FROM vendor_entitlements WHERE connection_id=?',connection.id),billingSettingsStatus()]);
  assertPaidEntitlement(entitlement,billing.mode);
}
function requireCapability(vendor:AssociationVendor,connection:Row,key:VendorCapabilityKey):VendorCapability{
  const capability=vendor.capabilities.find(item=>item.key===key);
  if(!capability)throw new LvrError('capability_not_approved','This vendor does not have an approved mapping for the requested capability.',403);
  vendorCapabilitySchema.parse(capability);
  const status=json<VendorCapabilityStatus>(connection.capability_status,{});
  if(status[key]?.available!==true&&connection.status!=='connected')throw new LvrError('capability_unavailable','This account is active, but the requested vendor capability has not passed its connection check.',403);
  return capability;
}

export interface ListingVendorSnapshot {
  vendor:AssociationVendor|null;connection:Row|null;revision:string;providerId:string;endpoint:string;
}
/** Server-only routing snapshot. Its hash excludes check timestamps and diagnostics. */
export async function listingVendorSnapshot(profile:Profile,scope:VendorConnectionScope='account'):Promise<ListingVendorSnapshot|null>{
  await requireMarketplaceUser(profile);
  return snapshotForOwner(vendorConnectionOwner(profile,scope));
}
async function snapshotForOwner(ownerId:string):Promise<ListingVendorSnapshot|null>{
  const selection=await first('SELECT * FROM vendor_listing_selections WHERE owner_id=?',ownerId);
  if(!selection)return null;
  const [row,connection]=await Promise.all([
    first('SELECT * FROM association_vendors WHERE id=?',selection.vendor_id),
    first('SELECT * FROM vendor_connections WHERE owner_id=? AND vendor_id=?',ownerId,selection.vendor_id),
  ]);
  const vendor=row?publicVendor(row):null;
  const revision=await sha256(JSON.stringify({
    selected:selection.vendor_id,
    vendor:vendor?{id:vendor.id,revision:vendor.revision,status:vendor.status,endpoint:vendor.mcpEndpoint,capabilities:vendor.capabilities,monthlyPriceCents:vendor.monthlyPriceCents}:null,
    connection:connection?{id:connection.id,revision:connection.revision,vendorRevision:connection.vendor_revision,endpoint:connection.endpoint,credential:connection.secret_cipher,enabled:connection.enabled}:null,
  }));
  return {vendor,connection,revision,providerId:String(selection.vendor_id),endpoint:vendor?.mcpEndpoint||''};
}
export const selectedListingVendor=listingVendorSnapshot;

/** Choose one source explicitly; creating or authenticating a connection never chooses it implicitly. */
export async function setListingVendor(profile:Profile,input:unknown){
  await requireMarketplaceUser(profile);
  const {vendorId,scope}=z.object({vendorId:z.string().uuid().nullable(),scope:scopeSchema.default('account')}).strict().parse(input);
  const ownerId=vendorConnectionOwner(profile,scope),stamp=now();
  if(vendorId===null){
    await database().batch([
      database().prepare('DELETE FROM vendor_listing_selections WHERE owner_id=?').bind(ownerId),
      database().prepare("UPDATE association_journeys SET input_hash='',lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND ?='association' AND changes()>0").bind(stamp,scope),
    ]);
  }else{
    const vendor=await approvedVendor(vendorId);
    if(!vendor.capabilities.some(item=>scope==='association'?['listing.search','listing.detail','directory.members','directory.offices','member.detail'].includes(item.key):item.key==='listing.search'))throw new LvrError('listing_capability_required',scope==='association'?'Choose an approved vendor with an MLS listing or directory capability.':'Choose an approved vendor with a listing search capability.',409);
    const results=await database().batch([
      database().prepare('INSERT OR IGNORE INTO vendor_connections (id,owner_id,vendor_id,vendor_revision,endpoint,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').bind(uid(),ownerId,vendorId,vendor.revision,vendor.mcpEndpoint,stamp,stamp),
      database().prepare("INSERT INTO vendor_listing_selections (owner_id,vendor_id,updated_at) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM association_vendors WHERE id=? AND revision=? AND status='approved') ON CONFLICT(owner_id) DO UPDATE SET vendor_id=excluded.vendor_id,updated_at=excluded.updated_at WHERE vendor_listing_selections.vendor_id<>excluded.vendor_id").bind(ownerId,vendorId,stamp,vendorId,vendor.revision),
      associationJourneyChange(scope,vendorId),
    ]);
    if(!results[1].meta.changes){
      const selected=await listingVendorSnapshot(profile,scope);
      if(selected?.providerId!==vendorId||selected.vendor?.revision!==vendor.revision)throw new LvrError('vendor_changed','The vendor changed before selection. Refresh and choose its current configuration.',409);
    }
  }
  return marketplaceState(profile,scope);
}

/** Eligibility is separate from the account's authenticated/active state. */
export async function requireListingVendor(profile:Profile,scope:VendorConnectionScope='account'){
  await requireMarketplaceUser(profile);
  return requireSelectedOwner(vendorConnectionOwner(profile,scope));
}
async function requireSelectedOwner(ownerId:string){
  const snapshot=await snapshotForOwner(ownerId);
  if(!snapshot)throw new LvrError('listing_vendor_required','Choose an approved MLS vendor in your dashboard before requesting listing data.',409);
  assertApprovedVendor(snapshot.vendor);
  const {vendor,connection}=snapshot;
  if(!connection||!authenticated(connection,vendor)||connection.vendor_revision!==vendor.revision)throw new LvrError('connection_test_required','Configure and test the selected vendor account before using its data.',409);
  if(!connection.enabled)throw new LvrError('vendor_paused','The selected vendor connection is paused.',403);
  await requireVendorFee(vendor,connection);
  return {...snapshot,vendor,connection};
}

const readCapabilitySchema=z.enum(['listing.search','listing.detail','directory.members','directory.offices','member.detail']);
type VendorReadCapability=z.infer<typeof readCapabilitySchema>;
/** Current routing eligibility only; this does not assert that a live provider read succeeded. */
export async function requireListingVendorCapability(profile:Profile,key:VendorReadCapability,scope:VendorConnectionScope='account'){
  readCapabilitySchema.parse(key);
  const selected=await requireListingVendor(profile,scope);
  const capability=requireCapability(selected.vendor,selected.connection,key);
  return {...selected,capability};
}
function readValues(key:VendorReadCapability,input:Record<string,unknown>):Record<string,unknown>{
  const keyValue=z.string().trim().min(1).max(150).refine(value=>!/[\x00-\x1f\x7f]/.test(value));
  if(key==='listing.detail')return z.object({'listing.key':keyValue}).strict().parse(input);
  if(key==='member.detail')return z.object({'member.key':keyValue}).strict().parse(input);
  if(key.startsWith('directory.'))return z.object({
    'directory.q':z.string().trim().max(80).refine(value=>!value||value.length>=2).refine(value=>!/[\x00-\x1f\x7f]/.test(value)).optional(),
    'directory.offset':z.number().int().min(0).max(20_000).default(0),'directory.limit':z.number().int().min(1).max(50),
  }).strict().parse(input);
  return z.object({
    'search.city':z.string().trim().max(100).refine(value=>!/[\x00-\x1f\x7f]/.test(value)).optional(),
    'search.postalCode':z.string().regex(/^\d{5}$/).optional(),
    'search.minPrice':z.number().finite().min(0).max(1e9).optional(),'search.maxPrice':z.number().finite().min(0).max(1e9).optional(),
    'search.bedrooms':z.number().int().min(0).max(30).optional(),'search.limit':z.number().int().min(1).max(20),'search.status':z.literal('Active').default('Active'),
  }).strict().refine(value=>value['search.minPrice']===undefined||value['search.maxPrice']===undefined||value['search.minPrice']<=value['search.maxPrice']).parse(input);
}

/** A neutral read from the explicitly selected vendor; this never discovers a fallback source. */
export async function readSelectedVendorCapability(profile:Profile,key:VendorReadCapability,input:Record<string,unknown>,scope:VendorConnectionScope='association'):Promise<unknown>{
  readCapabilitySchema.parse(key);
  const values=readValues(key,input),authorized=await requireListingVendor(profile,scope);
  return readAuthorizedCapability(authorized,key,values,scope,()=>requireListingVendor(profile,scope));
}
async function readAuthorizedCapability(authorized:Awaited<ReturnType<typeof requireSelectedOwner>>,key:VendorReadCapability,values:Record<string,unknown>,scope:VendorConnectionScope,reload:()=>Promise<Awaited<ReturnType<typeof requireSelectedOwner>>>):Promise<unknown>{
  const capability=requireCapability(authorized.vendor,authorized.connection,key);
  const args=vendorActionArguments(capability,values);
  let result:unknown;
  try{
    result=await callMcp({endpoint:authorized.endpoint,secret:await openSecret(authorized.connection.secret_cipher,vaultKey())},capability.tool,args);
  }catch(error){
    if(error instanceof ProviderError&&(error.status===401||error.status===403)){
      const capabilities=json<VendorCapabilityStatus>(authorized.connection.capability_status,{});
      capabilities[key]={available:false,message:'The provider denied this capability for the connected account.'};
      await database().batch([
        database().prepare('UPDATE vendor_connections SET status=?,capability_status=?,verification_revision=verification_revision+1,last_error=?,last_checked_at=? WHERE id=? AND revision=? AND verification_revision=?').bind(error.status===401?'error':authorized.connection.status,JSON.stringify(capabilities),error.status===401?'The provider rejected this account credential.':'This account is active, but the provider denied the requested capability.',now(),authorized.connection.id,authorized.connection.revision,authorized.connection.verification_revision||0),
        associationJourneyReadFailure(scope,authorized.vendor.id),
      ]);
    }
    throw error;
  }
  // Selection, approval, keys, fees, and account pauses may change during I/O.
  const current=await reload();
  requireCapability(current.vendor,current.connection,key);
  if(current.revision!==authorized.revision)throw new LvrError('connection_changed','The selected vendor changed during the request. Run it again with the current selection.',409);
  return result;
}

/** Internal identity verification only: fixed association owner, fixed exact-member capability. */
export async function readAssociationVendorMemberForVerification(memberId:string):Promise<unknown>{
  const key=z.string().trim().regex(/^[A-Za-z0-9_.-]{1,64}$/).refine(value=>value!=='.'&&value!=='..').parse(memberId);
  const authorized=await requireSelectedOwner('association');
  return readAuthorizedCapability(authorized,'member.detail',{'member.key':key},'association',()=>requireSelectedOwner('association'));
}

function listingRecords(value:unknown,limit:number,depth=0):Record<string,unknown>[] {
  const invalid=()=>{throw new LvrError('vendor_response_invalid','The selected vendor did not return the expected MLS listing records.',502);};
  if(depth>5)return invalid();
  if(Array.isArray(value)){
    if(value.length>limit||value.some(item=>!object(item)||(!item.ListingKey&&!item.ListingId)))return invalid();
    return value as Record<string,unknown>[];
  }
  if(!object(value)||value.isError===true||value.ok===false||value.success===false||value.error!=null)return invalid();
  if(typeof value.ListingKey==='string'||typeof value.ListingId==='string')return [value];
  for(const key of ['structuredContent','value','listings','records','data'])if(Object.hasOwn(value,key))return listingRecords(value[key],limit,depth+1);
  if(Array.isArray(value.content)){
    const part=value.content.find(item=>object(item)&&item.type==='text'&&typeof item.text==='string');
    if(object(part)&&typeof part.text==='string'&&part.text.length<1_000_000){try{return listingRecords(JSON.parse(part.text),limit,depth+1);}catch{return invalid();}}
  }
  return invalid();
}
export async function readVendorListings(profile:Profile,criteria:SearchCriteria&{listingKey?:string}={},scope:VendorConnectionScope='account'):Promise<Record<string,unknown>[]>{
  const limit=criteria.listingKey?1:criteria.limit??20;
  const key:VendorReadCapability=criteria.listingKey?'listing.detail':'listing.search';
  const values=criteria.listingKey?{'listing.key':criteria.listingKey}:{
    'search.city':criteria.city,'search.postalCode':criteria.postalCode,'search.minPrice':criteria.minPrice,'search.maxPrice':criteria.maxPrice,
    'search.bedrooms':criteria.bedrooms,'search.limit':limit,'search.status':'Active',
  };
  const rows=listingRecords(await readSelectedVendorCapability(profile,key,values,scope),limit);
  if(criteria.listingKey&&rows.some(row=>row.ListingKey!==criteria.listingKey&&row.ListingId!==criteria.listingKey))throw new LvrError('vendor_response_invalid','The selected vendor returned a different listing than requested.',502);
  return rows;
}
async function authorizeVendorAction(profile:Profile,vendorId:string,capabilityKey:VendorCapabilityKey){
  const {vendor,connection}=await requireTestedConnection(profile,vendorId);
  if(!connection.enabled)throw new LvrError('vendor_paused','This integration is paused.',403);
  const capability=requireCapability(vendor,connection,capabilityKey);
  const policies=await policiesFor(profile);
  if(policies.effective.deniedVendorCapabilities?.includes(capabilityKey)||(capabilityKey==='contact.create'?policies.broker?.allowCrmWrites===false:policies.broker?.allowDotloopWrites===false))throw new LvrError('write_not_allowed','Your association documents or broker restrict this action.',403);
  await requireVendorFee(vendor,connection);
  return {vendor,connection,capability};
}
export async function executeVendorAction(profile:Profile,input:unknown){
  await requireContact(profile);
  const value=vendorIdSchema.extend({scope:z.literal('account').default('account'),capability:z.enum(['contact.create','transaction.create']),clientId:z.string().min(1).max(150),title:z.string().trim().max(200).optional(),confirmed:z.literal(true),idempotencyKey:z.string().uuid()}).parse(input);
  const authorized=await authorizeVendorAction(profile,value.vendorId,value.capability);
  const relationship=await first("SELECT * FROM relationships WHERE client_id=? AND agent_id=? AND status='active'",value.clientId,profile.userId);
  if(!relationship)throw new LvrError('client_not_linked','The client must accept your invitation before their information is shared with this vendor.',403);
  const args=vendorActionArguments(authorized.capability,{'client.name':relationship.client_name,'client.email':relationship.email,'transaction.title':value.title||`Purchase — ${relationship.client_name}`,'request.idempotencyKey':value.idempotencyKey});
  const operationId=`${profile.userId}:${value.idempotencyKey}`,hash=await sha256(JSON.stringify({vendorId:value.vendorId,revision:authorized.vendor.revision,capability:value.capability,clientId:value.clientId,args}));
  const prior=await first('SELECT * FROM operations WHERE id=?',operationId);
  if(prior){if(prior.request_hash!==hash)throw new LvrError('idempotency_conflict','This request key belongs to another action.',409);return {status:prior.status,receipt:json(prior.receipt,null),retryAllowed:false};}
  const claimed=await run('INSERT OR IGNORE INTO operations (id,owner_id,action,request_hash,status,created_at) VALUES (?,?,?,?,?,?)',operationId,profile.userId,`vendor:${value.vendorId}:${value.capability}`,hash,'pending',now());
  if(!claimed.meta.changes)throw new LvrError('operation_pending','This action is already in progress.',409);
  try{
    // Recheck live permissions immediately before crossing the provider boundary.
    const latest=await authorizeVendorAction(profile,value.vendorId,value.capability);
    if(latest.vendor.revision!==authorized.vendor.revision||latest.connection.revision!==authorized.connection.revision)throw new LvrError('connection_changed','The connection changed before the action. No new request was sent.',409);
    const result=await callMcp({endpoint:latest.vendor.mcpEndpoint,secret:await openSecret(latest.connection.secret_cipher,vaultKey())},latest.capability.tool,args);
    const receipt=result&&typeof result==='object'?result as Record<string,unknown>:{};
    if(receipt.success!==true||typeof receipt.id!=='string'||!receipt.id||receipt.id.length>200)throw new LvrError('provider_receipt_required','The vendor did not confirm success. Check its activity before another request.');
    const output={accepted:true,vendorId:value.vendorId,capability:value.capability,operationId:value.idempotencyKey,providerId:receipt.id};
    await run("UPDATE operations SET status='completed',receipt=? WHERE id=?",JSON.stringify(output),operationId);return output;
  }catch(error){await run("UPDATE operations SET status='outcome_unknown' WHERE id=?",operationId);throw error;}
}
