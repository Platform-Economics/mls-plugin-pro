"use client";
import { useCallback,useEffect,useRef,useState,type FormEvent } from 'react';
import { CheckCircle2, LoaderCircle, Plug, RefreshCw, ShieldCheck } from 'lucide-react';
import { VENDOR_CAPABILITY_LABELS,VENDOR_CATEGORY_LABELS } from '@/lib/lvr/association-vendor-types';
import type { MarketplaceItem,MarketplaceState,VendorConnectionScope } from '@/lib/lvr/marketplace-types';
import styles from './lvr-marketplace.module.css';

const endpoint='/api/lvr/marketplace';
const money=(amount:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(amount/100);
async function request<T=Record<string,unknown>>(scope:VendorConnectionScope,action?:string,input:Record<string,unknown>={}):Promise<T>{
  const response=await fetch(`${endpoint}?scope=${scope}`,{cache:'no-store',credentials:'same-origin',...(action?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,input:{...input,scope}})}:{})});
  const payload=await response.json() as {ok:boolean;data:T;error?:{message?:string}};
  if(!response.ok||!payload.ok)throw new Error(payload.error?.message||'The marketplace could not be loaded.');
  return payload.data;
}
export default function LvrMarketplace({scope='account'}:{scope?:VendorConnectionScope}){
  const [state,setState]=useState<MarketplaceState|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(''),[editor,setEditor]=useState<string|null>(null),[secret,setSecret]=useState('');
  const alive=useRef(true);
  const refresh=useCallback(async()=>{try{const value=await request<MarketplaceState>(scope);if(alive.current){setState(value);setError('');}return value;}catch(caught){if(alive.current)setError(caught instanceof Error?caught.message:'The marketplace could not be loaded.');}},[scope]);
  useEffect(()=>{alive.current=true;queueMicrotask(()=>{if(alive.current)void refresh();});return()=>{alive.current=false;};},[refresh]);
  useEffect(()=>{
    if(new URLSearchParams(window.location.search).get('checkout')!=='returned')return;
    queueMicrotask(()=>{if(alive.current)setNotice('Checking the payment confirmation.');});
    let count=0;
    const timer=setInterval(()=>{void refresh().then(next=>{
      const confirmed=next?.items.some(item=>item.connection?.billing.status==='active');
      if(confirmed&&alive.current){clearInterval(timer);setNotice('Subscription confirmed. Vendor approval and governance apply to each operation.');const url=new URL(window.location.href);url.searchParams.delete('checkout');window.history.replaceState(null,'',url.pathname+url.search+url.hash);}
      else if(++count>=12){clearInterval(timer);if(alive.current)setNotice('Payment confirmation is pending. Refresh later; another checkout is not needed.');}
    });},2500);
    return()=>clearInterval(timer);
  },[refresh]);
  async function act(action:string,input:Record<string,unknown>={},message=''){
    if(busy)return;setBusy(action);setError('');setNotice('');
    try{const result=await request(scope,action,input);if(typeof result.url==='string'){window.location.assign(result.url);return result;}await refresh();if(message)setNotice(message);return result;}
    catch(caught){setError(caught instanceof Error?caught.message:'The action could not be completed.');return null;}finally{setBusy('');}
  }
  async function select(item:MarketplaceItem){const result=await act('select',{vendorId:item.vendor.id});if(result){setEditor(item.vendor.id);setSecret('');}}
  async function configure(event:FormEvent,vendorId:string){event.preventDefault();const result=await act('configure',{vendorId,...(secret?{secret}:{})},'Credential saved. Check the connection to verify that the account is active.');if(result){setSecret('');setEditor(null);}}
  function accountBadge(item:MarketplaceItem){
    const connection=item.connection;
    if(!connection)return 'Not connected';
    if(connection.accountStatus==='active')return 'Account active';
    if(connection.accountStatus==='error')return 'Connection needs attention';
    return connection.secretConfigured?'Verification needed':'Credential needed';
  }
  function card(item:MarketplaceItem){
    const {vendor,connection}=item;
    const accountActive=!!connection&&connection.accountStatus==='active'&&!connection.requiresRetest;
    const hasSubscription=!!connection&&!['inactive','canceled','incomplete_expired'].includes(connection.billing.status);
    const feeApplies=vendor.monthlyPriceCents>0;
    const canSupplyFeed=vendor.capabilities.some(capability=>capability.key==='listing.search'||scope==='association'&&['directory.members','directory.offices','member.detail'].includes(capability.key));
    const approved=vendor.status==='approved';
    return <article className={styles.card} key={vendor.id}>
      <div className={styles.top}><span className={styles.category}>{VENDOR_CATEGORY_LABELS[vendor.category]}</span><span className={styles.badge}>{accountBadge(item)}</span></div>
      <h3>{vendor.name}</h3><p>{vendor.description}</p>
      <p className={styles.fine}>Association approval: {approved?'Approved':vendor.status==='suspended'?'Suspended':'In review'}{item.listingSelected?' · Selected MLS provider':''}</p>
      {!!vendor.capabilities.length&&<ul className={styles.list}>{vendor.capabilities.map(capability=><li key={capability.key}>{VENDOR_CAPABILITY_LABELS[capability.key]}{connection?.capabilityStatus[capability.key]?.available===false?' · Tool unavailable':''}</li>)}</ul>}
      <div className={styles.price}>{feeApplies?money(vendor.monthlyPriceCents):'No platform fee'}{feeApplies&&<small> / month per connection</small>}</div>
      {!connection&&<div className={styles.actions}><button className={styles.primary} disabled={!!busy||!item.configurable} onClick={()=>void select(item)}><Plug size={15}/>{item.configurable?'Connect vendor':'Setup pending'}</button></div>}
      {connection&&<>
        {connection.lastError&&<p className={styles.error}>{connection.lastError}</p>}
        {connection.requiresRetest&&connection.secretConfigured&&<p>Check the connection after changes to its credentials or approved configuration.</p>}
        {editor===vendor.id?<form className={styles.editor} onSubmit={event=>void configure(event,vendor.id)}>
          <div className={styles.endpoint}>{vendor.mcpEndpoint}</div>
          <label>Vendor API key / access token<input type="password" autoComplete="new-password" value={secret} onChange={event=>setSecret(event.target.value)} placeholder={connection.secretConfigured?'Stored securely — enter only to replace':'Enter the vendor credential'} required={!connection.secretConfigured} disabled={!!busy}/></label>
          <p className={styles.fine}>This credential is encrypted for {scope==='association'?'the association':'your account'}. Saving it does not start billing.</p>
          <div className={styles.actions}><button type="submit" className={styles.primary} disabled={!!busy}>Save connection</button><button type="button" disabled={!!busy} onClick={()=>{setEditor(null);setSecret('');}}>Close</button></div>
        </form>:<div className={styles.actions}>
          {item.configurable&&<button disabled={!!busy} onClick={()=>{setEditor(vendor.id);setSecret('');}}>Edit credentials</button>}
          {item.configurable&&connection.secretConfigured&&<button disabled={!!busy} onClick={()=>void act('test',{vendorId:vendor.id},'The vendor accepted the credential. Its account is active; approval, capabilities, and fees are shown separately.')}><CheckCircle2 size={15}/>Check connection</button>}
          {canSupplyFeed&&approved&&accountActive&&<button className={styles.primary} disabled={!!busy||item.listingSelected} onClick={()=>void act('set_listing_provider',{vendorId:vendor.id},`${vendor.name} is selected for ${scope==='association'?'the association':'your MLS searches'}.`)}>{item.listingSelected?'Selected provider':scope==='association'?'Use association feed':'Use for MLS'}</button>}
          {item.listingSelected&&<button disabled={!!busy} onClick={()=>void act('set_listing_provider',{vendorId:null},'Provider selection cleared.')}>Clear selection</button>}
          {item.selectable&&accountActive&&feeApplies&&!hasSubscription&&<button disabled={!!busy||!state?.billing.configured} onClick={()=>{if(window.confirm(`Review ${vendor.name} at ${money(vendor.monthlyPriceCents)} per month for ${scope==='association'?'the association':'this account'}? Payment is authorized in Stripe Checkout.`))void act('checkout',{vendorId:vendor.id,monthlyPriceCents:vendor.monthlyPriceCents,confirmed:true});}}>Review fee · {money(vendor.monthlyPriceCents)}/month</button>}
          {connection.secretConfigured&&item.configurable&&<button disabled={!!busy} onClick={()=>void act('set_enabled',{vendorId:vendor.id,enabled:!connection.enabled},connection.enabled?'Vendor usage paused.':'Vendor connection enabled.')}>{connection.enabled?'Pause usage':'Enable usage'}</button>}
          {hasSubscription&&<button disabled={!!busy} onClick={()=>void act('billing_portal')}>Manage billing</button>}
          {hasSubscription&&!connection.billing.cancelAtPeriodEnd&&<button className={styles.danger} disabled={!!busy} onClick={()=>{if(window.confirm(`Cancel renewal for ${vendor.name}? The paid period remains available.`))void act('cancel_subscription',{vendorId:vendor.id,confirmed:true},'Renewal canceled.');}}>Cancel subscription</button>}
        </div>}
        {accountActive&&feeApplies&&!hasSubscription&&<p className={styles.fine}>Account active. The configured connection fee must be satisfied before use.{!state?.billing.configured?' Platform billing is not configured yet.':''}</p>}
        {accountActive&&!approved&&<p className={styles.fine}>The API credential works. Association approval is required before this vendor can provide data.</p>}
        {connection.billing.mode==='test'&&feeApplies&&<p className={styles.fine}>Sandbox payment only. Paid production operations remain unavailable.</p>}
        {connection.billing.cancelAtPeriodEnd&&connection.billing.validUntil&&<p className={styles.fine}>Renewal canceled. Paid access ends {new Date(connection.billing.validUntil).toLocaleDateString()}.</p>}
        {connection.lastCheckedAt&&<p className={styles.fine}>Connection checked {new Date(connection.lastCheckedAt).toLocaleString()}.</p>}
      </>}
    </article>;
  }
  const selected=state?.items.filter(item=>item.connection)||[],available=state?.items.filter(item=>!item.connection)||[];
  return <div className={styles.workspace}>
    <header className={styles.heading}><div className={styles.eyebrow}>{scope==='association'?'ASSOCIATION FEED':'APPROVED VENDORS'}</div><h2>{scope==='association'?'Connect your existing feed.':'Choose your MLS provider.'}</h2><p>{scope==='association'?'Connect an approved vendor for membership records and MLS data.':'Choose an association-approved vendor and verify your key.'} A working credential confirms an active account.</p></header>
    {error&&<div className={styles.error} role="alert">{error}</div>}{notice&&<div className={styles.notice} role="status">{notice}</div>}
    <div className={styles.top}><h3 className={styles.sectionTitle}>{selected.length?'Your connections':'Available vendors'}</h3><button type="button" className={styles.button} disabled={!!busy} onClick={()=>void refresh()} aria-label="Refresh marketplace"><RefreshCw size={15}/></button></div>
    {!state&&!error&&<div className={styles.empty}><LoaderCircle size={24} className={styles.spinner}/>Loading vendors…</div>}
    {selected.length>0&&<div className={styles.grid}>{selected.map(card)}</div>}
    {selected.length>0&&available.length>0&&<h3 className={styles.sectionTitle}>Available to add</h3>}
    {available.length>0&&<div className={styles.grid}>{available.map(card)}</div>}
    {state&&!state.items.length&&<div className={styles.empty}><ShieldCheck size={28}/><h3>No vendors configured yet.</h3><p>{scope==='association'?'Add and approve a vendor above, then refresh this section to connect its feed.':'Your association’s approved vendors will appear here.'}</p></div>}
    <p className={styles.fine}>Association approval, governance, and applicable fees control data use. Each credential belongs to {scope==='association'?'the association':'your account'}. External MLS and vendor fees follow their agreements.</p>
  </div>;
}
