import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync,type SQLInputValue } from 'node:sqlite';
import { beforeEach,afterEach,after,test } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../db/schema';
import type { Profile } from '../lib/lvr/types';
import { randomToken, openSecret } from '../lib/lvr/security';
import { memberRevision } from '../lib/lvr/member-record';

const runtime:Record<string,unknown>={};
(globalThis as unknown as {__MARKETPLACE_TEST:Record<string,unknown>}).__MARKETPLACE_TEST=runtime;
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'data:text/javascript,export const env=globalThis.__MARKETPLACE_TEST',shortCircuit:true};
  if(specifier==='./association-connection'||specifier==='./hetibank-admin')return {url:`data:text/javascript,${encodeURIComponent(`export async function assertCurrentMemberCredentialAuthority(){throw new Error('This fixture has no personal Trestle credential');} export async function readAssociationMemberForVerification(id){const member=await globalThis.__MARKETPLACE_TEST.DB.prepare('SELECT * FROM members WHERE member_id=?').bind(id).first();if(!member)throw new Error('Missing test source member');return {memberId:id,displayName:member.display_name,email:member.email,phone:member.phone,licenseNumber:member.license_number,officeId:member.brokerage_id,status:member.active?'Active':'Inactive'};}`)}`,shortCircuit:true};
  return next(specifier,context);
}});
let sqlite:DatabaseSync;
class Prepared{
  private values:SQLInputValue[]=[];
  constructor(private sql:string){}
  bind(...values:unknown[]){this.values=values as SQLInputValue[];return this;}
  async first<T>(){const row=sqlite.prepare(this.sql).get(...this.values);return row?{...row} as T:null;}
  async all<T>(){return {results:sqlite.prepare(this.sql).all(...this.values).map(row=>({...row})) as T[]};}
  runSync(){const result=sqlite.prepare(this.sql).run(...this.values);return {success:true,meta:{changes:Number(result.changes)}};}
  async run(){return this.runSync();}
}
const registry=await import('../lib/lvr/association-vendors');
const marketplace=await import('../lib/lvr/marketplace');
const billing=await import('../lib/lvr/vendor-billing');
const {verifyStripeEvent}=await import('../lib/lvr/stripe-client');
const {BASELINE_POLICY}=await import('../lib/lvr/policy');
const admin:Profile={userId:'admin',email:'admin@example.com',displayName:'Admin',role:'admin',memberId:'member-admin',licenseNumber:'license-admin',brokerageId:'office',phone:'+17025550123',phoneVerified:true,contactEmail:'admin@example.com',contactEmailVerified:true,membershipStatus:'active',updatedAt:new Date().toISOString()};
// "test" is deliberate, not cosmetic: the app's validator accepts both forms
// (/^[sr]k_(test|live)_.../), and a live-shaped fixture trips GitHub push
// protection on any clone or extraction of this repo.
const key='rk_test_fixtureOnlyNotACredential123456',webhookSecret='whsec_fixtureOnlyNotACredential123456';
const capability={key:'contact.create' as const,tool:'vendor_save_contact',fields:[{path:'full_name',source:'client.name' as const},{path:'email',source:'client.email' as const},{path:'idempotencyKey',source:'request.idempotencyKey' as const}]};
const vendorDraft=()=>({name:'Independent CRM',category:'crm' as const,description:'Fixture vendor',website:'https://vendor.example.com/',mcpEndpoint:'https://vendor.example.com/mcp',status:'approved' as const,capabilities:[capability],monthlyPriceCents:1000});
const issue=(code:string)=>(error:unknown)=>!!error&&typeof error==='object'&&'code'in error&&error.code===code;
const originalFetch=globalThis.fetch;
let remoteStatus='active',invoicePaid=true,sessionStatus='open',calls:Array<{url:string;method:string;body:string}>=[],writes=0,confirmedReceipt=true;
const periodEnd=()=>Math.floor(Date.now()/1000)+86400;
function subscription(){return {id:'sub_fixture',customer:'cus_fixture',livemode:true,status:remoteStatus,cancel_at_period_end:false,latest_invoice:'in_fixture',items:{data:[{quantity:1,current_period_end:periodEnd(),price:{unit_amount:1000,currency:'usd',recurring:{interval:'month',interval_count:1}}}]}};}
function invoice(){return {id:'in_fixture',status:invoicePaid?'paid':'open',paid:invoicePaid,parent:{subscription_details:{subscription:'sub_fixture'}}};}
beforeEach(()=>{
  sqlite=new DatabaseSync(':memory:');
  const quote=(name:string)=>`"${name.replaceAll('"','""')}"`;
  for(const table of Object.values(schema)){const definition=getTableConfig(table);sqlite.exec(`CREATE TABLE ${quote(definition.name)} (${definition.columns.map(column=>`${quote(column.name)} ${column.getSQLType()}${column.primary?' PRIMARY KEY':''}${column.notNull?' NOT NULL':''}${column.default===undefined?'':typeof column.default==='string'?` DEFAULT '${column.default.replaceAll("'","''")}'`:` DEFAULT ${String(column.default)}`}`).join(',')})`);for(const item of definition.indexes){const index=item.config;sqlite.exec(`CREATE ${index.unique?'UNIQUE ':''}INDEX ${quote(index.name)} ON ${quote(definition.name)} (${index.columns.map(column=>quote((column as {name:string}).name)).join(',')})`);}}
  Object.assign(runtime,{DB:{prepare:(sql:string)=>new Prepared(sql),batch:async(statements:Prepared[])=>{sqlite.exec('BEGIN IMMEDIATE');try{const results=statements.map(statement=>statement.runSync());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}},LVR_VAULT_KEY:randomToken(32),LVR_PUBLIC_URL:'https://lvr.example.com'});
  sqlite.prepare('INSERT INTO members (member_id,email,phone,display_name,license_number,brokerage_id,role,active,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run(admin.memberId,admin.email,admin.phone,admin.displayName,admin.licenseNumber,admin.brokerageId,'agent',1,admin.updatedAt);
  const member=sqlite.prepare('SELECT * FROM members WHERE member_id=?').get(admin.memberId)!;
  sqlite.prepare('INSERT INTO member_bindings (owner_id,member_id,member_revision,verified_at) VALUES (?,?,?,?)').run(admin.userId,admin.memberId,memberRevision(member),admin.updatedAt);
  sqlite.prepare('INSERT INTO relationships (client_id,agent_id,invitation_id,client_name,email,status,accepted_at) VALUES (?,?,?,?,?,?,?)').run('buyer',admin.userId,'fixture-invitation','Buyer Name','buyer@example.com','active',admin.updatedAt);
  calls=[];writes=0;confirmedReceipt=true;remoteStatus='active';invoicePaid=true;sessionStatus='open';
  globalThis.fetch=async(input,init)=>{
    const url=String(input),method=init?.method||'GET',body=String(init?.body||'');calls.push({url,method,body});
    if(url==='https://vendor.example.com/mcp'){
      const rpc=JSON.parse(body);let result:unknown;
      if(rpc.method==='server/discover')result={supportedVersions:['2026-07-28']};
      else if(rpc.method==='tools/list')result={tools:[{name:capability.tool,inputSchema:{type:'object'}}]};
      else if(rpc.method==='tools/call'){writes++;result={structuredContent:{success:confirmedReceipt,id:'contact-fixture'}};}
      else throw new Error(`Unexpected MCP method ${rpc.method}`);
      return Response.json({jsonrpc:'2.0',id:rpc.id,result});
    }
    const parsed=new URL(url),path=parsed.pathname;
    if(path==='/v1/customers'&&method==='POST')return Response.json({id:'cus_fixture'});
    if(path==='/v1/checkout/sessions'&&method==='POST')return Response.json({id:'cs_live_fixture',url:'https://checkout.stripe.com/c/pay/cs_live_fixture',expires_at:periodEnd()});
    if(path==='/v1/checkout/sessions/cs_live_fixture')return Response.json({id:'cs_live_fixture',customer:'cus_fixture',status:sessionStatus,url:'https://checkout.stripe.com/c/pay/cs_live_fixture',subscription:sessionStatus==='complete'?'sub_fixture':null});
    if(path==='/v1/checkout/sessions')return Response.json({data:[{id:'cs_live_fixture',customer:'cus_fixture'}]});
    if(path==='/v1/subscriptions/sub_fixture')return Response.json({...subscription(),...(method==='POST'?{cancel_at_period_end:true}:{})});
    if(path==='/v1/invoices/in_fixture')return Response.json(invoice());
    if(path==='/v1/invoice_payments')return Response.json({data:[{invoice:'in_fixture'}]});
    if(path==='/v1/billing_portal/sessions')return Response.json({url:'https://billing.stripe.com/p/session_fixture'});
    throw new Error(`Unexpected fixture request: ${url}`);
  };
});
afterEach(()=>{sqlite.close();globalThis.fetch=originalFetch;});
after(()=>hooks.deregister());

async function vendor(){return (await registry.createAssociationVendor(admin,vendorDraft())).items[0];}
async function connected(){const value=await vendor();await marketplace.selectVendor(admin,{vendorId:value.id});await marketplace.saveVendorConnection(admin,{vendorId:value.id,secret:'fixture-vendor-token'});await marketplace.testVendorConnection(admin,{vendorId:value.id});return value;}
async function readyCheckout(){const value=await connected();await billing.saveBillingSettings(admin,{apiKey:key,webhookSecret});await billing.startVendorCheckout(admin,{vendorId:value.id,monthlyPriceCents:1000,confirmed:true});return value;}
async function signedEvent(type:string,payload:Record<string,unknown>,created=Math.floor(Date.now()/1000),id=`evt_${crypto.randomUUID().replaceAll('-','')}`){
  const raw=JSON.stringify({id,type,created,livemode:true,data:{object:payload}}),timestamp=Math.floor(Date.now()/1000);
  const signingKey=await crypto.subtle.importKey('raw',new TextEncoder().encode(webhookSecret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const bytes=new Uint8Array(await crypto.subtle.sign('HMAC',signingKey,new TextEncoder().encode(`${timestamp}.${raw}`)));
  return {raw,signature:`t=${timestamp},v1=${Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('')}`};
}
async function pay(){sessionStatus='complete';const event=await signedEvent('checkout.session.completed',{id:'cs_live_fixture',customer:'cus_fixture'});await billing.handleBillingWebhook(event.raw,event.signature);return event;}
const action=(vendorId:string)=>({vendorId,capability:'contact.create',clientId:'buyer',confirmed:true,idempotencyKey:crypto.randomUUID()});

test('registry approval and selection precede configuration; credentials remain private',async()=>{
  const value=await vendor();await assert.rejects(marketplace.saveVendorConnection(admin,{vendorId:value.id,secret:'token'}),issue('select_vendor_first'));
  await marketplace.selectVendor(admin,{vendorId:value.id});
  await assert.rejects(marketplace.saveVendorConnection(admin,{vendorId:value.id,secret:'token'},'mcp'),issue('secure_settings_required'));
  const state=await marketplace.saveVendorConnection(admin,{vendorId:value.id,secret:'fixture-vendor-secret'});
  assert.equal(state.items[0].connection?.secretConfigured,true);assert.ok(!JSON.stringify(state).includes('fixture-vendor-secret'));
  await assert.rejects(marketplace.selectVendor({...admin,userId:'unverified',role:'pending',membershipStatus:'pending'},{vendorId:value.id}),issue('membership_required'));
});
test('unpaid and sandbox entitlements cannot execute vendor actions',async()=>{
  const value=await connected();await assert.rejects(marketplace.executeVendorAction(admin,action(value.id)),issue('paid_activation_required'));assert.equal(writes,0);
  assert.throws(()=>marketplace.assertPaidEntitlement({status:'active',risk_hold:0,mode:'test',valid_until:new Date(Date.now()+86400000).toISOString()},'test'),issue('paid_activation_required'));
});
test('a verified paid connection executes approved mappings once and preserves client authorization',async()=>{
  const value=await readyCheckout();await pay();const request=action(value.id);
  const receipt=await marketplace.executeVendorAction(admin,request);assert.equal('accepted'in receipt&&receipt.accepted,true);assert.equal(writes,1);
  await marketplace.executeVendorAction(admin,request);assert.equal(writes,1);
  const write=calls.find(call=>call.body.includes('tools/call'))!;const args=JSON.parse(write.body).params.arguments;assert.equal(args.full_name,'Buyer Name');assert.equal(args.email,'buyer@example.com');assert.equal(args.idempotencyKey,request.idempotencyKey);
  await assert.rejects(marketplace.executeVendorAction(admin,{...action(value.id),clientId:'someone-else'}),issue('client_not_linked'));
  await assert.rejects(marketplace.executeVendorAction(admin,{...action(value.id),confirmed:false}));
});
test('suspension and removal revoke runtime access even with a paid connected account',async()=>{
  const value=await readyCheckout();await pay();
  await registry.updateAssociationVendor(admin,{...vendorDraft(),id:value.id,revision:value.revision,status:'suspended'});
  await assert.rejects(marketplace.executeVendorAction(admin,action(value.id)),issue('vendor_not_approved'));assert.equal(writes,0);
  const current=(await registry.associationVendorState(admin)).items[0];await registry.removeAssociationVendor(admin,{id:current.id,revision:current.revision});
  const state=await marketplace.marketplaceState(admin);assert.equal(state.items[0].vendor.name,'Removed vendor');assert.equal(state.items[0].connection?.billing.status,'active');
  await billing.cancelVendorSubscription(admin,{vendorId:value.id,confirmed:true});assert.equal((await marketplace.marketplaceState(admin)).items[0].connection?.billing.cancelAtPeriodEnd,true);
});
test('broker and document restrictions override approval; baseline legacy false flags do not block approved vendors',async()=>{
  const value=await readyCheckout();await pay();
  assert.equal(BASELINE_POLICY.allowCrmWrites,false);
  await marketplace.executeVendorAction(admin,action(value.id));assert.equal(writes,1);
  sqlite.prepare('INSERT INTO policies (id,data,updated_by,updated_at) VALUES (?,?,?,?)').run('broker:office',JSON.stringify({allowCrmWrites:false}),'admin',new Date().toISOString());
  await assert.rejects(marketplace.executeVendorAction(admin,action(value.id)),issue('write_not_allowed'));
  sqlite.prepare('DELETE FROM policies').run();
  sqlite.prepare('INSERT INTO policies (id,data,updated_by,updated_at) VALUES (?,?,?,?)').run('association',JSON.stringify({...BASELINE_POLICY,deniedVendorCapabilities:['contact.create']}),'admin',new Date().toISOString());
  await assert.rejects(marketplace.executeVendorAction(admin,action(value.id)),issue('write_not_allowed'));assert.equal(writes,1);
});
test('vendor endpoint changes require a new credential and invalidate the tested version',async()=>{
  const value=await connected();await registry.updateAssociationVendor(admin,{...vendorDraft(),id:value.id,revision:value.revision,mcpEndpoint:'https://new-vendor.example.com/mcp'});
  await assert.rejects(marketplace.saveVendorConnection(admin,{vendorId:value.id}),issue('credential_reentry_required'));
  await assert.rejects(marketplace.requireTestedConnection(admin,value.id),issue('connection_test_required'));
  assert.ok(!calls.some(call=>call.url.includes('new-vendor')));
});
test('failed connection or missing billing configuration never starts checkout',async()=>{
  const value=await vendor();await marketplace.selectVendor(admin,{vendorId:value.id});
  await assert.rejects(billing.startVendorCheckout(admin,{vendorId:value.id,monthlyPriceCents:1000,confirmed:true}),issue('connection_test_required'));
  await marketplace.saveVendorConnection(admin,{vendorId:value.id,secret:'token'});await marketplace.testVendorConnection(admin,{vendorId:value.id});
  await assert.rejects(billing.startVendorCheckout(admin,{vendorId:value.id,monthlyPriceCents:1000,confirmed:true}),issue('billing_not_configured'));
  assert.equal(calls.filter(call=>call.url.includes('stripe.com')).length,0);
});
test('checkout repeats return the same session and do not create a second subscription',async()=>{
  const value=await readyCheckout();const repeated=await billing.startVendorCheckout(admin,{vendorId:value.id,monthlyPriceCents:1000,confirmed:true});
  assert.equal(repeated.existing,true);assert.equal(calls.filter(call=>call.url.endsWith('/checkout/sessions')&&call.method==='POST').length,1);
  await assert.rejects(billing.startVendorCheckout(admin,{vendorId:value.id,monthlyPriceCents:1500,confirmed:true}),issue('price_changed'));
  const post=calls.find(call=>call.url.endsWith('/checkout/sessions')&&call.method==='POST')!;assert.equal(new URLSearchParams(post.body).get('mode'),'subscription');assert.equal(new URLSearchParams(post.body).get('line_items[0][price_data][unit_amount]'),'1000');assert.equal(new URLSearchParams(post.body).has('payment_method_types'),false);
});
test('webhook signature rejects tampering and replay, and success URLs do not grant access',async()=>{
  await readyCheckout();assert.equal(sqlite.prepare('SELECT count(*) AS n FROM vendor_entitlements').get()?.n,0);
  const event=await signedEvent('checkout.session.completed',{id:'cs_live_fixture',customer:'cus_fixture'});
  await assert.rejects(billing.handleBillingWebhook(event.raw+' ',event.signature),issue('invalid_webhook_signature'));
  await assert.rejects(verifyStripeEvent(event.raw,event.signature,webhookSecret,Date.now()+400000),issue('invalid_webhook_signature'));
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM vendor_entitlements').get()?.n,0);
  const paid=await pay();assert.equal(sqlite.prepare('SELECT status FROM vendor_entitlements').get()?.status,'active');
  const repeated=await billing.handleBillingWebhook(paid.raw,paid.signature);assert.equal(repeated.duplicate,true);
});
test('asynchronous unpaid checkout, failed renewal, cancellation and risk events cannot leave paid actions unlocked',async()=>{
  const value=await readyCheckout();invoicePaid=false;await pay();assert.equal(sqlite.prepare('SELECT status FROM vendor_entitlements').get()?.status,'unpaid');
  invoicePaid=true;let event=await signedEvent('invoice.paid',invoice());await billing.handleBillingWebhook(event.raw,event.signature);assert.equal(sqlite.prepare('SELECT status FROM vendor_entitlements').get()?.status,'active');
  remoteStatus='past_due';invoicePaid=false;event=await signedEvent('invoice.payment_failed',invoice());await billing.handleBillingWebhook(event.raw,event.signature);await assert.rejects(marketplace.executeVendorAction(admin,action(value.id)),issue('paid_activation_required'));
  remoteStatus='active';invoicePaid=true;event=await signedEvent('invoice.paid',invoice());await billing.handleBillingWebhook(event.raw,event.signature);
  event=await signedEvent('charge.dispute.created',{id:'dp_fixture',payment_intent:'pi_fixture'});await billing.handleBillingWebhook(event.raw,event.signature);assert.equal(sqlite.prepare('SELECT risk_hold FROM vendor_entitlements').get()?.risk_hold,1);
  event=await signedEvent('invoice.paid',invoice());await billing.handleBillingWebhook(event.raw,event.signature);await assert.rejects(marketplace.executeVendorAction(admin,action(value.id)),issue('paid_activation_required'));
  remoteStatus='canceled';event=await signedEvent('customer.subscription.deleted',subscription());await billing.handleBillingWebhook(event.raw,event.signature);assert.equal(sqlite.prepare('SELECT status FROM vendor_entitlements').get()?.status,'canceled');
});
test('an older event cannot overwrite a newer cancellation',async()=>{
  await readyCheckout();await pay();const epoch=Math.floor(Date.now()/1000);
  remoteStatus='canceled';let event=await signedEvent('customer.subscription.deleted',subscription(),epoch+20);await billing.handleBillingWebhook(event.raw,event.signature);
  remoteStatus='active';event=await signedEvent('customer.subscription.updated',subscription(),epoch+10);await billing.handleBillingWebhook(event.raw,event.signature);
  assert.equal(sqlite.prepare('SELECT status FROM vendor_entitlements').get()?.status,'canceled');
});
test('field mapping rejects prototype pollution and unapproved source data',async()=>{
  for(const path of ['__proto__.isAdmin','constructor.prototype','client.__proto__.value'])await assert.rejects(registry.createAssociationVendor(admin,{...vendorDraft(),capabilities:[{...capability,fields:[{path,source:'client.email'},{path:'idempotencyKey',source:'request.idempotencyKey'}]}]}));
  await assert.rejects(registry.createAssociationVendor(admin,{...vendorDraft(),capabilities:[{...capability,fields:[{path:'secret',source:'credential'}]}]}));
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM association_vendors').get()?.n,0);
});

test('an uncertain provider outcome is persisted and never blindly retried',async()=>{
  const value=await readyCheckout();await pay();confirmedReceipt=false;const request=action(value.id);
  await assert.rejects(marketplace.executeVendorAction(admin,request),issue('provider_receipt_required'));assert.equal(writes,1);
  const repeated=await marketplace.executeVendorAction(admin,request);assert.equal('status'in repeated&&repeated.status,'outcome_unknown');assert.equal('retryAllowed'in repeated&&repeated.retryAllowed,false);assert.equal(writes,1);
});
test('another account cannot configure, test, activate, or cancel this account’s connection',async()=>{
  const value=await readyCheckout();await pay();const other={...admin,userId:'another-admin'};
  await assert.rejects(marketplace.saveVendorConnection(other,{vendorId:value.id,secret:'other-secret'}),issue('select_vendor_first'));
  await assert.rejects(marketplace.testVendorConnection(other,{vendorId:value.id}),issue('connection_required'));
  await assert.rejects(billing.startVendorCheckout(other,{vendorId:value.id,monthlyPriceCents:1000,confirmed:true}),issue('connection_test_required'));
  await assert.rejects(billing.cancelVendorSubscription(other,{vendorId:value.id,confirmed:true}),issue('subscription_missing'));
});
test('wrong-price subscriptions and expired entitlements cannot authorize production actions',()=>{
  const wrong={...subscription(),items:{data:[{quantity:1,current_period_end:periodEnd(),price:{unit_amount:1,currency:'usd',recurring:{interval:'month'}}}]}};
  assert.equal(billing.paidSubscriptionSnapshot(wrong,invoice(),{amountCents:1000,currency:'usd'}).status,'price_mismatch');
  assert.throws(()=>marketplace.assertPaidEntitlement({status:'active',risk_hold:0,mode:'live',valid_until:new Date(Date.now()-1000).toISOString()},'live'),issue('paid_activation_required'));
});

test('safe argument containers do not traverse inherited object properties',()=>{
  const args=marketplace.vendorActionArguments({...capability,fields:[{path:'toString.value',source:'client.name'},{path:'idempotencyKey',source:'request.idempotencyKey'}]},{'client.name':'Buyer','request.idempotencyKey':'fixture'});
  assert.equal((args.toString as unknown as Record<string,unknown>).value,'Buyer');
  assert.equal(Object.hasOwn(Object.prototype.toString,'value'),false);
});

test('membership revocation blocks vendor use but never traps the owner in a paid subscription',async()=>{
  const value=await readyCheckout();await pay();const revoked={...admin,role:'pending' as const,membershipStatus:'suspended' as const};
  await assert.rejects(marketplace.executeVendorAction(revoked,action(value.id)),issue('membership_required'));
  assert.equal((await billing.ownedVendorSubscriptions(revoked)).length,1);
  const result=await billing.cancelVendorSubscription(revoked,{vendorId:value.id,confirmed:true});assert.equal(result.scheduled,true);
});

test('a working vendor key activates its account independently of review, fee status, and unavailable capabilities',async()=>{
  const value=(await registry.createAssociationVendor(admin,{...vendorDraft(),status:'review',monthlyPriceCents:5000})).items[0];
  await marketplace.selectVendor(admin,{vendorId:value.id});
  await marketplace.saveVendorConnection(admin,{vendorId:value.id,secret:'fixture-accepted-key'});
  globalThis.fetch=async(input,init)=>{
    assert.equal(String(input),value.mcpEndpoint);
    assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer fixture-accepted-key');
    const rpc=JSON.parse(String(init?.body));
    return Response.json({jsonrpc:'2.0',id:rpc.id,result:rpc.method==='server/discover'?{supportedVersions:['2026-07-28']}:{tools:[]}});
  };
  const result=await marketplace.testVendorConnection(admin,{vendorId:value.id});
  assert.equal(result.active,true);assert.equal(result.capabilitiesVerified,false);
  const item=result.state.items[0];
  assert.equal(item.connection?.status,'active');assert.equal(item.connection?.accountStatus,'active');
  assert.equal(item.connection?.capabilityStatus['contact.create']?.available,false);
  assert.equal(item.vendor.status,'review');assert.equal(item.connection?.billing.status,'inactive');
  assert.equal(item.selectable,false);assert.equal(item.configurable,true);
  assert.ok(!JSON.stringify(result).includes('fixture-accepted-key'));
  await assert.rejects(marketplace.requireTestedConnection(admin,value.id),issue('vendor_not_approved'));
});

test('association credentials are isolated from the same administrator’s account credentials',async()=>{
  const value=await vendor();
  for(const [scope,secret] of [['account','fixture-account-key'],['association','fixture-association-key']] as const){
    await marketplace.selectVendor(admin,{vendorId:value.id,scope});
    await marketplace.saveVendorConnection(admin,{vendorId:value.id,scope,secret});
    assert.equal((await marketplace.testVendorConnection(admin,{vendorId:value.id,scope})).state.scope,scope);
  }
  const rows=sqlite.prepare('SELECT * FROM vendor_connections ORDER BY owner_id').all();
  assert.equal(rows.length,2);
  const personal=rows.find(row=>row.owner_id===admin.userId)!,association=rows.find(row=>row.owner_id==='association')!;
  assert.equal(await openSecret(String(personal.secret_cipher),String(runtime.LVR_VAULT_KEY)),'fixture-account-key');
  assert.equal(await openSecret(String(association.secret_cipher),String(runtime.LVR_VAULT_KEY)),'fixture-association-key');
  const member={...admin,role:'agent' as const};
  await assert.rejects(marketplace.marketplaceState(member,'association'),issue('forbidden'));
  await assert.rejects(marketplace.testVendorConnection(member,{vendorId:value.id,scope:'association'}),issue('forbidden'));
  await assert.rejects(marketplace.saveVendorConnection(member,{vendorId:value.id,scope:'association',secret:'other-key'}),issue('forbidden'));
  assert.equal((await marketplace.marketplaceState(admin,'association')).items[0].connection?.accountStatus,'active');
});

test('association checkout, paid entitlement, portal and cancellation use only the association-owned connection',async()=>{
  const value=await vendor();
  await marketplace.selectVendor(admin,{vendorId:value.id,scope:'association'});
  await marketplace.saveVendorConnection(admin,{vendorId:value.id,scope:'association',secret:'fixture-association-key'});
  await marketplace.testVendorConnection(admin,{vendorId:value.id,scope:'association'});
  await billing.saveBillingSettings(admin,{apiKey:key,webhookSecret});
  await billing.startVendorCheckout(admin,{vendorId:value.id,scope:'association',monthlyPriceCents:1000,confirmed:true});
  assert.equal(sqlite.prepare('SELECT owner_id FROM billing_customers').get()?.owner_id,'association');
  const checkout=sqlite.prepare('SELECT * FROM vendor_checkouts').get()!;
  assert.equal(checkout.connection_id,sqlite.prepare("SELECT id FROM vendor_connections WHERE owner_id='association'").get()?.id);
  const body=new URLSearchParams(calls.find(call=>call.url.endsWith('/checkout/sessions')&&call.method==='POST')!.body);
  assert.match(body.get('success_url')||'',/\/admin\?section=marketplace&scope=association&checkout=returned$/);
  await pay();
  assert.equal((await marketplace.marketplaceState(admin,'association')).items[0].connection?.billing.status,'active');
  assert.equal((await marketplace.marketplaceState(admin,'account')).items[0].connection,null);
  await assert.rejects(billing.cancelVendorSubscription(admin,{vendorId:value.id,confirmed:true}),issue('subscription_missing'));
  assert.match((await billing.openVendorBillingPortal(admin,{scope:'association'})).url,/^https:\/\/billing\.stripe\.com\//);
  assert.equal((await billing.cancelVendorSubscription(admin,{vendorId:value.id,scope:'association',confirmed:true})).scheduled,true);
  await assert.rejects(billing.openVendorBillingPortal({...admin,role:'agent'},{scope:'association'}),issue('forbidden'));
});

test('an older authentication success cannot overwrite a concurrent failed check',async()=>{
  const value=await vendor();await marketplace.selectVendor(admin,{vendorId:value.id});await marketplace.saveVendorConnection(admin,{vendorId:value.id,secret:'fixture-racing-key'});
  let release!:()=>void,started!:()=>void;
  const blocked=new Promise<void>(resolve=>{release=resolve;}),waiting=new Promise<void>(resolve=>{started=resolve;});
  let denied=false;
  globalThis.fetch=async(_input,init)=>{
    if(denied)return Response.json({error:'Fixture rejected key'}, {status:401});
    const rpc=JSON.parse(String(init?.body));
    if(rpc.method==='tools/list'){started();await blocked;}
    return Response.json({jsonrpc:'2.0',id:rpc.id,result:rpc.method==='server/discover'?{supportedVersions:['2026-07-28']}:{tools:[{name:capability.tool,inputSchema:{type:'object'}}]}});
  };
  const earlier=marketplace.testVendorConnection(admin,{vendorId:value.id});await waiting;denied=true;
  await assert.rejects(marketplace.testVendorConnection(admin,{vendorId:value.id}));
  release();await assert.rejects(earlier,issue('connection_changed'));
  const state=await marketplace.marketplaceState(admin);
  assert.equal(state.items[0].connection?.accountStatus,'error');
  assert.equal(state.items[0].connection?.status,'error');
});

test('read mappings preserve numbers and omit absent optional filters without requiring write idempotency',()=>{
  const args=marketplace.vendorActionArguments({key:'listing.search',tool:'query_properties',fields:[{path:'filters.max_price',source:'search.maxPrice'},{path:'filters.city',source:'search.city'},{path:'page.limit',source:'search.limit'}]}, {'search.maxPrice':0,'search.limit':3});
  assert.equal((args.filters as Record<string,unknown>).max_price,0);
  assert.equal(Object.hasOwn(args.filters as Record<string,unknown>,'city'),false);
  assert.equal((args.page as Record<string,unknown>).limit,3);
  assert.ok(!('idempotencyKey' in args));
});

test('a directory-only association feed can verify one exact member internally without a fabricated Admin profile or Property scope',async()=>{
  const memberCapability={key:'member.detail' as const,tool:'lookup_member',fields:[{path:'memberKey',source:'member.key' as const}]};
  const value=(await registry.createAssociationVendor(admin,{...vendorDraft(),name:'Membership Provider',category:'listing',monthlyPriceCents:0,capabilities:[memberCapability]})).items[0];
  const invoked:Array<{name:string;arguments:Record<string,unknown>}>=[];
  globalThis.fetch=async(input,init)=>{
    assert.equal(String(input),value.mcpEndpoint);
    assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer fixture-membership-key');
    const rpc=JSON.parse(String(init?.body));
    if(rpc.method==='server/discover')return Response.json({jsonrpc:'2.0',id:rpc.id,result:{supportedVersions:['2026-07-28']}});
    if(rpc.method==='tools/list')return Response.json({jsonrpc:'2.0',id:rpc.id,result:{tools:[{name:memberCapability.tool,inputSchema:{type:'object',required:['memberKey']}}]}});
    invoked.push(rpc.params);
    return Response.json({jsonrpc:'2.0',id:rpc.id,result:{structuredContent:{data:{member_key:'source-key',member_mls_id:rpc.params.arguments.memberKey,member_status:'Active'}}}});
  };
  await marketplace.selectVendor(admin,{vendorId:value.id,scope:'association'});
  await marketplace.saveVendorConnection(admin,{vendorId:value.id,scope:'association',secret:'fixture-membership-key'});
  await marketplace.testVendorConnection(admin,{vendorId:value.id,scope:'association'});
  await assert.rejects(marketplace.setListingVendor(admin,{vendorId:value.id}),issue('listing_capability_required'));
  await marketplace.setListingVendor(admin,{vendorId:value.id,scope:'association'});
  assert.deepEqual(await marketplace.readAssociationVendorMemberForVerification('000123'),{data:{member_key:'source-key',member_mls_id:'000123',member_status:'Active'}});
  assert.equal(invoked.length,1);assert.equal(invoked[0].name,'lookup_member');assert.deepEqual(invoked[0].arguments,{memberKey:'000123'});
  for(const memberId of ['', '../members', 'member/key', 'x'.repeat(65)])await assert.rejects(marketplace.readAssociationVendorMemberForVerification(memberId));
  assert.equal(invoked.length,1);
  const before=(await marketplace.listingVendorSnapshot(admin,'association'))!.revision;
  await marketplace.testVendorConnection(admin,{vendorId:value.id,scope:'association'});
  assert.equal((await marketplace.listingVendorSnapshot(admin,'association'))!.revision,before,'A repeated check does not change the stable connection revision.');
  await registry.updateAssociationVendor(admin,{...vendorDraft(),name:value.name,category:'listing',id:value.id,revision:value.revision,status:'suspended',monthlyPriceCents:0,capabilities:[memberCapability]});
  await assert.rejects(marketplace.readAssociationVendorMemberForVerification('000123'),issue('vendor_not_approved'));
  assert.equal(invoked.length,1);
});

test('current vendor eligibility reflects repaired diagnostics and fee expiry without a provider request or stable revision change',async()=>{
  const listingCapability={key:'listing.search' as const,tool:capability.tool,fields:[{path:'limit',source:'search.limit' as const}]};
  const value=(await registry.createAssociationVendor(admin,{...vendorDraft(),name:'Listing Provider',category:'listing',capabilities:[listingCapability]})).items[0];
  await marketplace.setListingVendor(admin,{vendorId:value.id,scope:'association'});
  await marketplace.saveVendorConnection(admin,{vendorId:value.id,scope:'association',secret:'fixture-listings-key'});
  await marketplace.testVendorConnection(admin,{vendorId:value.id,scope:'association'});
  const stable=(await marketplace.listingVendorSnapshot(admin,'association'))!.revision;
  const row=sqlite.prepare("SELECT * FROM vendor_connections WHERE owner_id='association' AND vendor_id=?").get(value.id)!;
  calls=[];
  await assert.rejects(marketplace.requireListingVendorCapability(admin,'listing.search','association'),issue('paid_activation_required'));
  await billing.saveBillingSettings(admin,{apiKey:key,webhookSecret});
  const expiry=new Date(Date.now()+86400000).toISOString();
  sqlite.prepare('INSERT INTO vendor_entitlements(connection_id,customer_id,subscription_id,status,mode,valid_until,updated_at) VALUES(?,?,?,?,?,?,?)').run(row.id,'cus_eligibility_fixture','sub_eligibility_fixture','active','live',expiry,expiry);
  assert.equal((await marketplace.requireListingVendorCapability(admin,'listing.search','association')).capability.key,'listing.search');
  sqlite.prepare("UPDATE vendor_connections SET status='error',verification_revision=verification_revision+1 WHERE id=?").run(row.id);
  await assert.rejects(marketplace.requireListingVendorCapability(admin,'listing.search','association'),issue('connection_test_required'));
  sqlite.prepare("UPDATE vendor_connections SET status='active',capability_status=? WHERE id=?").run(JSON.stringify({'listing.search':{available:false}}),row.id);
  await assert.rejects(marketplace.requireListingVendorCapability(admin,'listing.search','association'),issue('capability_unavailable'));
  sqlite.prepare('UPDATE vendor_connections SET capability_status=? WHERE id=?').run(JSON.stringify({'listing.search':{available:true}}),row.id);
  await marketplace.requireListingVendorCapability(admin,'listing.search','association');
  sqlite.prepare("UPDATE vendor_entitlements SET valid_until='2020-01-01T00:00:00Z' WHERE connection_id=?").run(row.id);
  await assert.rejects(marketplace.requireListingVendorCapability(admin,'listing.search','association'),issue('paid_activation_required'));
  assert.equal((await marketplace.listingVendorSnapshot(admin,'association'))!.revision,stable);
  assert.deepEqual(calls,[],'Eligibility checks read current authorization only and never claim live provider verification.');
});

test('an association read denial invalidates published proof and discovery cannot restore it; account failures stay isolated',async()=>{
  const listingCapability={key:'listing.search' as const,tool:capability.tool,fields:[{path:'limit',source:'search.limit' as const}]};
  const value=(await registry.createAssociationVendor(admin,{...vendorDraft(),name:'Proof Provider',category:'listing',monthlyPriceCents:0,capabilities:[listingCapability]})).items[0];
  for(const scope of ['account','association'] as const){
    await marketplace.setListingVendor(admin,{vendorId:value.id,scope});
    await marketplace.saveVendorConnection(admin,{vendorId:value.id,scope,secret:'fixture-proof-key'});
    await marketplace.testVendorConnection(admin,{vendorId:value.id,scope});
  }
  const receipt={displayVerified:true,accessVerified:true,providerRevision:'stable-provider-proof'};
  sqlite.prepare("INSERT INTO association_journeys(id,owner_id,input_hash,status,stage,generation_id,benchmark_id,provider_receipt,published_version,paused,lease_token,lease_until,created_at,updated_at) VALUES('association','admin','stable-input','published','distribute','generation-fixture','benchmark-fixture',?,7,1,'lease-fixture','2099-01-01','2026-01-01','2026-01-01')").run(JSON.stringify(receipt));
  const stable=(await marketplace.listingVendorSnapshot(admin,'association'))!.revision;
  const acceptedFetch=globalThis.fetch;
  globalThis.fetch=async(input,init)=>JSON.parse(String(init?.body)).method==='tools/call'?Response.json({error:'Fixture capability denied'},{status:403}):acceptedFetch(input,init);
  await assert.rejects(marketplace.readVendorListings(admin,{limit:1},'account'));
  assert.equal(sqlite.prepare("SELECT status FROM association_journeys WHERE id='association'").get()?.status,'published');
  assert.deepEqual(JSON.parse(String(sqlite.prepare("SELECT provider_receipt FROM association_journeys WHERE id='association'").get()?.provider_receipt)),receipt);
  await assert.rejects(marketplace.readVendorListings(admin,{limit:1},'association'));
  const journey=sqlite.prepare("SELECT * FROM association_journeys WHERE id='association'").get()!;
  assert.equal(journey.status,'running');assert.equal(journey.stage,'verify');assert.equal(journey.input_hash,'stable-input');assert.equal(journey.generation_id,'generation-fixture');assert.equal(journey.benchmark_id,'benchmark-fixture');assert.equal(journey.published_version,7);assert.equal(journey.paused,1);assert.equal(journey.lease_token,null);assert.equal(journey.lease_until,null);
  assert.deepEqual(JSON.parse(String(journey.provider_receipt)),{...receipt,displayVerified:false});
  await marketplace.testVendorConnection(admin,{vendorId:value.id,scope:'association'});
  await marketplace.requireListingVendorCapability(admin,'listing.search','association');
  assert.equal(JSON.parse(String(sqlite.prepare("SELECT provider_receipt FROM association_journeys WHERE id='association'").get()?.provider_receipt)).displayVerified,false,'Accepted discovery restores account eligibility, not actual data-read proof.');
  assert.equal((await marketplace.listingVendorSnapshot(admin,'association'))!.revision,stable);
  sqlite.prepare("UPDATE association_journeys SET status='published',stage='distribute',provider_receipt='malformed receipt' WHERE id='association'").run();
  await assert.rejects(marketplace.readVendorListings(admin,{limit:1},'association'));
  assert.deepEqual(JSON.parse(String(sqlite.prepare("SELECT provider_receipt FROM association_journeys WHERE id='association'").get()?.provider_receipt)),{displayVerified:false});
});
