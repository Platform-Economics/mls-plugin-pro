import { z } from 'zod';
import type { Profile } from './types';
import type { BillingSettingsStatus, VendorConnectionScope } from './marketplace-types';
import { first, run, database, json, now, uid, requireAdmin, vaultKey, siteUrl, integrationSecret, LvrError, log, type Row } from './store';
import { sealSecret, sha256 } from './security';
import { StripeClient, stripeId, object, dataItems, verifyStripeEvent, type StripeObject } from './stripe-client';

const SETTINGS_KIND='vendor-billing';
const WEBHOOK_PATH='/api/lvr/billing/webhook';
interface BillingSettings {apiKey:string;webhookSecret:string;portalConfigurationId:string;mode:'live'|'test'|null;row:Row|null;}
async function billingSettings():Promise<BillingSettings>{
  const row=await first('SELECT * FROM integrations WHERE owner_id=? AND kind=?','association',SETTINGS_KIND);
  const value=row?.secret_cipher?json<Record<string,string>>(await integrationSecret(row),{}):{};
  const apiKey=value.apiKey||'',mode=/^[sr]k_live_/.test(apiKey)?'live':/^[sr]k_test_/.test(apiKey)?'test':null;
  return {apiKey,webhookSecret:value.webhookSecret||'',portalConfigurationId:value.portalConfigurationId||'',mode,row};
}
export async function billingSettingsStatus():Promise<BillingSettingsStatus>{
  const settings=await billingSettings();
  return {apiKeyConfigured:!!settings.apiKey,webhookSecretConfigured:!!settings.webhookSecret,configured:!!(settings.apiKey&&settings.webhookSecret&&settings.mode),mode:settings.mode,webhookUrl:`${siteUrl()}${WEBHOOK_PATH}`,portalConfigurationId:settings.portalConfigurationId,updatedAt:settings.row?.updated_at||null};
}
export async function saveBillingSettings(profile:Profile,input:unknown){
  requireAdmin(profile);
  const value=z.object({apiKey:z.string().trim().regex(/^[sr]k_(test|live)_[A-Za-z0-9_]{12,}$/).optional(),webhookSecret:z.string().trim().regex(/^whsec_[A-Za-z0-9_]{12,}$/).optional(),portalConfigurationId:z.string().trim().regex(/^(bpc_[A-Za-z0-9]+)?$/).optional()}).strict().parse(input);
  for(let attempt=0;attempt<4;attempt++){
    const previous=await billingSettings(),merged={apiKey:value.apiKey||previous.apiKey,webhookSecret:value.webhookSecret||previous.webhookSecret,portalConfigurationId:value.portalConfigurationId??previous.portalConfigurationId};
    if(value.apiKey&&previous.apiKey&&value.apiKey.includes('_live_')!==previous.apiKey.includes('_live_')&&!value.webhookSecret)throw new LvrError('webhook_secret_required','Supply the matching webhook signing secret when switching billing environments.');
    const cipher=await sealSecret(JSON.stringify(merged),vaultKey());
    const saved=previous.row?await run('UPDATE integrations SET secret_cipher=?,updated_at=? WHERE id=? AND secret_cipher=?',cipher,now(),previous.row.id,previous.row.secret_cipher):await run('INSERT OR IGNORE INTO integrations (id,owner_id,kind,secret_cipher,updated_at) VALUES (?,?,?,?,?)','association-vendor-billing','association',SETTINGS_KIND,cipher,now());
    if(saved.meta.changes){await log(profile,'billing_settings_saved','success');return billingSettingsStatus();}
  }
  throw new LvrError('billing_settings_changed','Another settings save is in progress. Try saving again.',409);
}
async function billingClient(){
  const settings=await billingSettings();
  if(!settings.apiKey||!settings.webhookSecret||!settings.mode)throw new LvrError('billing_not_configured','The administrator must connect billing and its verified webhook before paid activation is available.',503);
  return {settings,client:new StripeClient(settings.apiKey)};
}
function billingOwner(profile:Profile,scope:VendorConnectionScope){if(scope==='association'){requireAdmin(profile);return 'association';}return profile.userId;}
function marketplaceReturn(scope:VendorConnectionScope){return `${siteUrl()}/${scope==='association'?'admin':'dashboard'}?section=marketplace${scope==='association'?'&scope=association':''}`;}
async function customer(profile:Profile,client:StripeClient,mode:string,ownerId:string){
  const existing=await first('SELECT * FROM billing_customers WHERE owner_id=? AND mode=?',ownerId,mode);
  if(existing)return String(existing.customer_id);
  const result=await client.request('/customers','POST',{email:profile.contactEmail||profile.email,name:profile.displayName},`lvr-customer-${await sha256(`${mode}:${ownerId}`)}`);
  const id=stripeId(result);if(!/^cus_[A-Za-z0-9]+$/.test(id))throw new LvrError('billing_customer_error','Stripe did not confirm a billing account.',502);
  await run('INSERT OR IGNORE INTO billing_customers (owner_id,mode,customer_id,created_at) VALUES (?,?,?,?)',ownerId,mode,id,now());
  return String((await first('SELECT customer_id FROM billing_customers WHERE owner_id=? AND mode=?',ownerId,mode))!.customer_id);
}
export async function startVendorCheckout(profile:Profile,input:unknown){
  const value=z.object({vendorId:z.string().uuid(),confirmed:z.literal(true),monthlyPriceCents:z.number().int().positive(),scope:z.enum(['account','association']).default('account')}).strict().parse(input);
  const ownerId=billingOwner(profile,value.scope);
  const {requireTestedConnection}=await import('./marketplace');
  const {vendor,connection}=await requireTestedConnection(profile,value.vendorId,value.scope);
  if(vendor.monthlyPriceCents!==value.monthlyPriceCents)throw new LvrError('price_changed','The integration price changed. Refresh and review it before continuing.',409);
  const {client,settings}=await billingClient();
  const entitlement=await first('SELECT * FROM vendor_entitlements WHERE connection_id=?',connection.id);
  if(entitlement&&!['canceled','incomplete_expired'].includes(entitlement.status))throw new LvrError('subscription_exists','This connection already has a subscription. Manage its payment or cancellation instead of starting another.',409);
  const existing=await first('SELECT * FROM vendor_checkouts WHERE connection_id=?',connection.id);
  if(existing&&existing.mode!==settings.mode&&existing.status!=='expired')throw new LvrError('billing_environment_changed','Resolve the previous checkout before switching billing environments.',409);
  if(existing?.session_id){
    const remote=await client.request(`/checkout/sessions/${existing.session_id}`);
    if(remote.status==='complete'&&(!entitlement||!['canceled','incomplete_expired'].includes(entitlement.status)))throw new LvrError('payment_pending','Checkout is complete. Waiting for verified billing confirmation; no second subscription will be created.',409);
    if(remote.status==='open'&&typeof remote.url==='string')return {url:checkedBillingUrl(remote.url,'checkout.stripe.com'),mode:settings.mode,existing:true};
    if(remote.status!=='expired'&&remote.status!=='complete')throw new LvrError('checkout_pending','The previous checkout is still being resolved. Try again shortly.',409);
    await run("UPDATE vendor_checkouts SET status='expired' WHERE connection_id=? AND session_id=?",connection.id,existing.session_id);
  }
  if(existing?.status==='creating'&&Date.now()-Date.parse(existing.created_at)>23*60*60*1000)throw new LvrError('checkout_review_required','This earlier checkout could not be confirmed. Ask the administrator to reconcile it in Stripe before creating another subscription.',409);
  const customerId=await customer(profile,client,settings.mode!,ownerId);
  const attemptId=existing?.status==='creating'?existing.attempt_id:uid();
  await run("INSERT INTO vendor_checkouts (connection_id,attempt_id,customer_id,mode,amount_cents,status,created_at) VALUES (?,?,?,?,?,'creating',?) ON CONFLICT(connection_id) DO UPDATE SET attempt_id=excluded.attempt_id,customer_id=excluded.customer_id,mode=excluded.mode,amount_cents=excluded.amount_cents,status='creating',created_at=excluded.created_at,session_id=NULL,url=NULL,expires_at=NULL WHERE vendor_checkouts.status='expired'",connection.id,attemptId,customerId,settings.mode,vendor.monthlyPriceCents,now());
  const checkout=await first('SELECT * FROM vendor_checkouts WHERE connection_id=?',connection.id);
  if(!checkout||checkout.status!=='creating')throw new LvrError('checkout_pending','A checkout is already being prepared. Refresh to continue.',409);
  // A stable persisted attempt key makes repeated requests safe, including uncertain provider outcomes.
  const identifier=`lvr_vendor_${String(checkout.attempt_id).replace(/[^a-z]/g,'').padEnd(8,'x').slice(0,8)}`;
  const result=await client.request('/checkout/sessions','POST',{
    mode:'subscription',customer:customerId,client_reference_id:connection.id,
    'line_items[0][price_data][currency]':'usd','line_items[0][price_data][unit_amount]':String(checkout.amount_cents),
    'line_items[0][price_data][recurring][interval]':'month','line_items[0][price_data][product_data][name]':`${vendor.name} integration`,
    'line_items[0][quantity]':'1',integration_identifier:identifier,
    success_url:`${marketplaceReturn(value.scope)}&checkout=returned`,cancel_url:`${marketplaceReturn(value.scope)}&checkout=canceled`,
  },`lvr-checkout-${checkout.attempt_id}`);
  if(!/^cs_[A-Za-z0-9_]+$/.test(stripeId(result))||typeof result.url!=='string'||typeof result.expires_at!=='number')throw new LvrError('checkout_not_confirmed','Stripe did not confirm a checkout session. Retry the same action.',502);
  const url=checkedBillingUrl(result.url,'checkout.stripe.com');
  await run("UPDATE vendor_checkouts SET session_id=?,url=?,expires_at=?,status='open' WHERE connection_id=? AND attempt_id=?",stripeId(result),url,new Date(result.expires_at*1000).toISOString(),connection.id,checkout.attempt_id);
  await log(profile,'vendor_checkout_created','success',vendor.id);
  return {url,mode:settings.mode,existing:false};
}
function checkedBillingUrl(value:string,host:string){const url=new URL(value);if(url.protocol!=='https:'||url.hostname!==host||url.username||url.password)throw new LvrError('invalid_billing_url','The billing provider returned an invalid destination.',502);return url.toString();}
export async function openVendorBillingPortal(profile:Profile,input:unknown={}){
  // Subscription management belongs to its authenticated owner even after MLS
  // membership expires. It never grants access to listings or vendor actions.
  const {scope}=z.object({scope:z.enum(['account','association']).default('account')}).strict().parse(input),ownerId=billingOwner(profile,scope);
  const {client,settings}=await billingClient();
  const owner=await first('SELECT * FROM billing_customers WHERE owner_id=? AND mode=?',ownerId,settings.mode);
  if(!owner)throw new LvrError('billing_account_missing','There is no billing account for this user.',404);
  const result=await client.request('/billing_portal/sessions','POST',{customer:owner.customer_id,return_url:marketplaceReturn(scope),...(settings.portalConfigurationId?{configuration:settings.portalConfigurationId}:{})});
  return {url:checkedBillingUrl(String(result.url||''),'billing.stripe.com')};
}
export async function cancelVendorSubscription(profile:Profile,input:unknown){
  const value=z.object({vendorId:z.string().uuid(),confirmed:z.literal(true),scope:z.enum(['account','association']).default('account')}).strict().parse(input),ownerId=billingOwner(profile,value.scope);
  const {client,settings}=await billingClient();
  const entitlement=await first('SELECT e.* FROM vendor_entitlements e JOIN vendor_connections c ON c.id=e.connection_id WHERE c.owner_id=? AND c.vendor_id=?',ownerId,value.vendorId);
  if(!entitlement||entitlement.mode!==settings.mode)throw new LvrError('subscription_missing','No subscription exists in the active billing environment.',404);
  const result=await client.request(`/subscriptions/${entitlement.subscription_id}`,'POST',{cancel_at_period_end:'true'},`lvr-cancel-${entitlement.subscription_id}`);
  if(result.cancel_at_period_end!==true)throw new LvrError('cancellation_unconfirmed','Stripe did not confirm cancellation. Check billing before trying again.',502);
  await run('UPDATE vendor_entitlements SET cancel_at_period_end=1,updated_at=? WHERE connection_id=? AND subscription_id=?',now(),entitlement.connection_id,entitlement.subscription_id);
  await log(profile,'vendor_subscription_cancel_scheduled','success',value.vendorId);
  return {scheduled:true,message:'Subscription renewal is canceled. Access remains available through the paid period unless separately paused or restricted.'};
}
export async function ownedVendorSubscriptions(profile:Profile,scope:VendorConnectionScope='account'){
  const ownerId=billingOwner(profile,z.enum(['account','association']).parse(scope));
  const {all}=await import('./store');
  return all('SELECT c.vendor_id AS vendorId,COALESCE(v.name,\'Removed vendor\') AS name,e.status,e.valid_until AS validUntil,e.cancel_at_period_end AS cancelAtPeriodEnd,e.mode,e.risk_hold AS riskHold FROM vendor_entitlements e JOIN vendor_connections c ON c.id=e.connection_id LEFT JOIN association_vendors v ON v.id=c.vendor_id WHERE c.owner_id=? ORDER BY name',ownerId);
}

function subscriptionFromInvoice(invoice:StripeObject){return stripeId(object(object(invoice.parent).subscription_details).subscription)||stripeId(invoice.subscription);}
export function paidSubscriptionSnapshot(subscription:StripeObject,invoice:StripeObject,expected:{amountCents:number;currency:string}){
  const items=dataItems(subscription.items),item=items[0]||{},price=object(item.price),recurring=object(price.recurring);
  const validPrice=items.length===1&&item.quantity===1&&price.unit_amount===expected.amountCents&&price.currency===expected.currency&&recurring.interval==='month'&&(recurring.interval_count===undefined||recurring.interval_count===1);
  const periodEnd=Number(item.current_period_end||subscription.current_period_end||0);
  const paid=invoice.status==='paid'&&invoice.paid!==false&&subscriptionFromInvoice(invoice)===stripeId(subscription);
  const active=subscription.status==='active'&&!subscription.pause_collection&&validPrice&&paid&&periodEnd>Date.now()/1000;
  return {status:active?'active':validPrice?String(subscription.status||'inactive')==='active'?'unpaid':String(subscription.status||'inactive'):'price_mismatch',validUntil:active?new Date(periodEnd*1000).toISOString():null,cancelAtPeriodEnd:subscription.cancel_at_period_end===true,invoiceId:stripeId(invoice)};
}

async function resolveCheckout(client:StripeClient,subscriptionId:string){
  const entitlement=await first('SELECT * FROM vendor_entitlements WHERE subscription_id=?',subscriptionId);
  if(entitlement)return {entitlement,checkout:await first('SELECT * FROM vendor_checkouts WHERE connection_id=?',entitlement.connection_id)};
  // Resolve through Stripe's first-class Checkout Session; metadata never establishes ownership.
  const sessions=dataItems(await client.request('/checkout/sessions','GET',{subscription:subscriptionId,limit:'10'}));
  for(const session of sessions){const checkout=await first('SELECT * FROM vendor_checkouts WHERE session_id=?',stripeId(session));if(checkout)return {entitlement:null,checkout};}
  // A webhook may arrive before session creation returns and its ID is stored.
  for(const session of sessions){if(await first("SELECT * FROM vendor_checkouts WHERE customer_id=? AND status='creating'",stripeId(session.customer)))throw new LvrError('checkout_mapping_pending','Checkout registration is still in progress. Retry this webhook.',503);}
  return {entitlement:null,checkout:null};
}
async function reconcileSubscription(client:StripeClient,subscriptionId:string,event:StripeObject,mode:string,riskHold=false){
  const {checkout,entitlement}=await resolveCheckout(client,subscriptionId);
  if(!checkout)return;
  const subscription=await client.request(`/subscriptions/${subscriptionId}`);
  if(stripeId(subscription.customer)!==checkout.customer_id||checkout.mode!==mode||subscription.livemode!==(mode==='live'))throw new LvrError('billing_ownership_mismatch','Billing ownership does not match this connection.',409);
  if(entitlement&&entitlement.last_event_created>Number(event.created)&&!riskHold)return;
  const invoiceId=stripeId(subscription.latest_invoice),invoice=invoiceId?await client.request(`/invoices/${invoiceId}`):{};
  const snapshot=paidSubscriptionSnapshot(subscription,invoice,{amountCents:checkout.amount_cents,currency:checkout.currency});
  const held=!!entitlement?.risk_hold||riskHold;
  await database().batch([
    database().prepare('INSERT INTO vendor_entitlements (connection_id,customer_id,subscription_id,invoice_id,mode,status,valid_until,cancel_at_period_end,risk_hold,last_event_created,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(connection_id) DO UPDATE SET customer_id=excluded.customer_id,subscription_id=excluded.subscription_id,invoice_id=excluded.invoice_id,mode=excluded.mode,status=excluded.status,valid_until=excluded.valid_until,cancel_at_period_end=excluded.cancel_at_period_end,risk_hold=MAX(vendor_entitlements.risk_hold,excluded.risk_hold),last_event_created=MAX(vendor_entitlements.last_event_created,excluded.last_event_created),updated_at=excluded.updated_at WHERE excluded.last_event_created>=vendor_entitlements.last_event_created OR excluded.risk_hold=1').bind(checkout.connection_id,checkout.customer_id,subscriptionId,snapshot.invoiceId||null,mode,snapshot.status,snapshot.validUntil,+snapshot.cancelAtPeriodEnd,+held,Number(event.created),now()),
    database().prepare("UPDATE association_journeys SET lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND changes()>0 AND EXISTS(SELECT 1 FROM vendor_listing_selections s JOIN vendor_connections c ON c.owner_id=s.owner_id AND c.vendor_id=s.vendor_id JOIN vendor_entitlements e ON e.connection_id=c.id WHERE s.owner_id='association' AND c.id=? AND (e.status<>'active' OR e.risk_hold=1 OR e.mode<>'live' OR e.valid_until IS NULL OR e.valid_until<=?))").bind(now(),checkout.connection_id,now()),
  ]);
  await run("UPDATE vendor_checkouts SET status='complete' WHERE connection_id=? AND session_id=?",checkout.connection_id,checkout.session_id);
}
async function subscriptionsForRisk(client:StripeClient,payload:StripeObject,type:string){
  let paymentIntent=stripeId(payload.payment_intent);
  if(!paymentIntent){const chargeId=type==='charge.refunded'?stripeId(payload):stripeId(payload.charge);if(chargeId)paymentIntent=stripeId((await client.request(`/charges/${chargeId}`)).payment_intent);}
  if(!paymentIntent)return [];
  const payments=dataItems(await client.request('/invoice_payments','GET',{'payment[type]':'payment_intent','payment[payment_intent]':paymentIntent,status:'paid',limit:'100'}));
  const subscriptions=new Set<string>();
  for(const payment of payments){const id=stripeId(payment.invoice);if(id){const subscriptionId=subscriptionFromInvoice(await client.request(`/invoices/${id}`));if(subscriptionId)subscriptions.add(subscriptionId);}}
  return [...subscriptions];
}
const riskEvents=new Set(['charge.dispute.created','charge.refunded','radar.early_fraud_warning.created']);
const sessionEvents=new Set(['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','checkout.session.expired']);
export async function handleBillingWebhook(raw:string,signature:string|null){
  const {settings,client}=await billingClient(),event=await verifyStripeEvent(raw,signature,settings.webhookSecret);
  if(event.livemode!==(settings.mode==='live'))throw new LvrError('billing_environment_mismatch','Webhook environment does not match the configured billing account.',400);
  const previous=await first('SELECT * FROM billing_events WHERE id=?',event.id);
  if(previous?.status==='processed')return {received:true,duplicate:true};
  const timestamp=now(),lease=new Date(Date.now()+60_000).toISOString();
  const claim=await run("INSERT INTO billing_events (id,event_type,status,lease_until,created_at,updated_at) VALUES (?,?,'processing',?,?,?) ON CONFLICT(id) DO UPDATE SET status='processing',lease_until=excluded.lease_until,error=NULL,updated_at=excluded.updated_at WHERE billing_events.status='failed' OR (billing_events.status='processing' AND billing_events.lease_until<?)",event.id,event.type,lease,timestamp,timestamp,timestamp);
  if(!claim.meta.changes)throw new LvrError('webhook_processing','This event is already processing. Retry shortly.',503);
  try{
    const payload=object(object(event.data).object),type=String(event.type);
    if(sessionEvents.has(type)){
      const checkout=await first('SELECT * FROM vendor_checkouts WHERE session_id=?',stripeId(payload));
      if(!checkout&&await first("SELECT * FROM vendor_checkouts WHERE customer_id=? AND status='creating'",stripeId(payload.customer)))throw new LvrError('checkout_mapping_pending','Checkout registration is still in progress.',503);
      if(checkout){
        if(stripeId(payload.customer)!==checkout.customer_id)throw new LvrError('billing_ownership_mismatch','The checkout customer does not match.',409);
        const remote=await client.request(`/checkout/sessions/${stripeId(payload)}`);
        if(type==='checkout.session.expired'&&remote.status==='expired')await run("UPDATE vendor_checkouts SET status='expired' WHERE session_id=?",stripeId(payload));
        const subscriptionId=stripeId(remote.subscription);
        if(subscriptionId)await reconcileSubscription(client,subscriptionId,event,settings.mode!);
      }
    }else if(type.startsWith('customer.subscription.')){
      await reconcileSubscription(client,stripeId(payload),event,settings.mode!);
    }else if(['invoice.paid','invoice.payment_failed','invoice.payment_action_required','invoice.marked_uncollectible','invoice.voided'].includes(type)){
      const subscriptionId=subscriptionFromInvoice(payload);if(subscriptionId)await reconcileSubscription(client,subscriptionId,event,settings.mode!);
    }else if(riskEvents.has(type)){
      for(const subscriptionId of await subscriptionsForRisk(client,payload,type))await reconcileSubscription(client,subscriptionId,event,settings.mode!,true);
    }
    await run("UPDATE billing_events SET status='processed',lease_until=NULL,updated_at=? WHERE id=?",now(),event.id);
    return {received:true};
  }catch(error){await run("UPDATE billing_events SET status='failed',lease_until=NULL,error=?,updated_at=? WHERE id=?",error instanceof LvrError?error.code:'billing_processing_failed',now(),event.id);throw error;}
}
