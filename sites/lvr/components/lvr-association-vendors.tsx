"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, ArrowUpRight, Building2, CheckCircle2, CirclePlus, LoaderCircle, Pencil, RefreshCw, Search, ShieldCheck, Trash2, X } from 'lucide-react';
import AuthNavigationLink from './auth-navigation-link';
import { VENDOR_CATEGORY_LABELS, VENDOR_STATUS_LABELS, VENDOR_SUGGESTIONS, VENDOR_CAPABILITY_LABELS, type VendorCapabilityKey, type VendorFieldSource, type AssociationVendor, type AssociationVendorState, type VendorCategory, type VendorInput, type VendorStatus } from '@/lib/lvr/association-vendor-types';
import styles from './lvr-association-vendors.module.css';

const URL='/api/lvr/association/vendors';
const blank:VendorInput={name:'',category:'other',description:'',website:'',mcpEndpoint:'',status:'review',authMethod:'bearer',capabilities:[],monthlyPriceCents:0,trestleMetadata:{TRESTLE_API_URL:"",TRESTLE_RETS_ID:"",TRESTLE_TOKEN_URL:""}};
const defaultMappings:Record<VendorCapabilityKey,string>={
  'contact.create':'name=client.name\nemail=client.email\nidempotencyKey=request.idempotencyKey',
  'transaction.create':'name=transaction.title\nclient.name=client.name\nclient.email=client.email\nidempotencyKey=request.idempotencyKey',
  'listing.search':'city=search.city\npostalCode=search.postalCode\nminPrice=search.minPrice\nmaxPrice=search.maxPrice\nbedrooms=search.bedrooms\nlimit=search.limit',
  'listing.detail':'listingKey=listing.key',
  'directory.members':'q=directory.q\noffset=directory.offset\nlimit=directory.limit',
  'directory.offices':'q=directory.q\noffset=directory.offset\nlimit=directory.limit',
  'member.detail':'id=member.key',
};
class VendorError extends Error { constructor(message:string,readonly status:number){super(message);} }
async function request(action?:string,input?:unknown):Promise<AssociationVendorState> {
  const response=await fetch(URL,{credentials:'same-origin',cache:'no-store',...(action?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,input})}:{})});
  const body=await response.json().catch(()=>null) as {ok?:boolean;data?:AssociationVendorState;error?:{message?:string}}|null;
  if(!response.ok||!body?.ok||!Array.isArray(body?.data?.items))throw new VendorError(body?.error?.message||'The vendor directory could not be loaded. Try again.',response.status);
  return body.data!;
}
function errorMessage(error:unknown){return error instanceof Error?error.message:'The change could not be saved. Try again.';}
function humanDate(value:string){return new Date(value).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});}

export default function AssociationVendors(){
  const [state,setState]=useState<AssociationVendorState|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [needsSignIn,setNeedsSignIn]=useState(false);
  const [notice,setNotice]=useState('');
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState<'all'|VendorStatus>('all');
  const [editor,setEditor]=useState<{value:VendorInput;vendor?:AssociationVendor}|null>(null);
  const [removing,setRemoving]=useState<AssociationVendor|null>(null);
  const [busy,setBusy]=useState(false);
  const busyRef=useRef(false);useEffect(()=>{busyRef.current=busy;},[busy]);
  const [formError,setFormError]=useState('');
  const [mappings,setMappings]=useState(defaultMappings);
  const alive=useRef(true);
  const revision=useRef(0);
  const lastFocus=useRef<HTMLElement|null>(null);
  const dialogRef=useRef<HTMLDivElement>(null);
  const editorOpen=editor!==null||removing!==null;
  const fail=useCallback((caught:unknown)=>{setError(errorMessage(caught));if(caught instanceof VendorError&&caught.status===401)setNeedsSignIn(true);},[]);
  const refresh=useCallback(async()=>{
    const current=++revision.current;setLoading(true);setError('');
    try{const next=await request();if(alive.current&&current===revision.current){setState(next);setNeedsSignIn(false);}}
    catch(caught){if(alive.current&&current===revision.current)fail(caught);}
    finally{if(alive.current&&current===revision.current)setLoading(false);}
  },[fail]);
  useEffect(()=>{alive.current=true;queueMicrotask(()=>{if(alive.current)void refresh();});return()=>{alive.current=false;};},[refresh]);
  useEffect(()=>{
    if(!editorOpen)return;
    const before=document.body.style.overflow;document.body.style.overflow='hidden';
    lastFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    (dialogRef.current?.querySelector<HTMLElement>('input:not(:disabled)')||dialogRef.current?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
    const key=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&!busyRef.current){setEditor(null);setRemoving(null);}
      if(event.key==='Tab'){
        const elements=Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href]')||[]);
        if(!elements.length)return;
        const first=elements[0],last=elements[elements.length-1];
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
      }
    };
    document.addEventListener('keydown',key);
    return()=>{document.body.style.overflow=before;document.removeEventListener('keydown',key);lastFocus.current?.focus();};
  },[editorOpen]);
  function openEditor(value:VendorInput,vendor?:AssociationVendor){setFormError('');setNotice('');setMappings({...defaultMappings,...Object.fromEntries((value.capabilities||[]).map(capability=>[capability.key,capability.fields.map(field=>`${field.path}=${field.source}`).join('\n')]))});setEditor({value:{name:value.name,category:value.category,description:value.description,website:value.website,mcpEndpoint:value.mcpEndpoint,status:value.status,authMethod:'bearer',capabilities:value.capabilities||[],monthlyPriceCents:value.monthlyPriceCents??0,trestleMetadata:value.trestleMetadata||{TRESTLE_API_URL:"",TRESTLE_RETS_ID:"",TRESTLE_TOKEN_URL:""}},vendor});}
  function close(){if(!busy){setEditor(null);setRemoving(null);setFormError('');}}
  async function save(event:FormEvent){
    event.preventDefault();if(!editor||busy)return;setBusy(true);setFormError('');
    try{
      const capabilities=(editor.value.capabilities||[]).map(capability=>({...capability,fields:mappings[capability.key].split('\n').filter(line=>line.trim()).map(line=>{const [path,source,...extra]=line.split('=');if(extra.length||!path?.trim()||!source?.trim())throw new Error('Map each action field as field.path=source.');return {path:path.trim(),source:source.trim() as VendorFieldSource};})}));
      const next=await request(editor.vendor?'update':'create',{...editor.value,capabilities,...(editor.vendor?{id:editor.vendor.id,revision:editor.vendor.revision}:{})});
      if(alive.current){setState(next);setNotice(`${editor.value.name} ${editor.vendor?'updated':'added'} to your vendor directory.`);setEditor(null);}
    }catch(caught){if(alive.current){setFormError(errorMessage(caught));if(caught instanceof VendorError&&caught.status===401)setNeedsSignIn(true);}}
    finally{if(alive.current)setBusy(false);}
  }
  async function remove(){
    if(!removing||busy)return;setBusy(true);setFormError('');
    try{const next=await request('remove',{id:removing.id,revision:removing.revision});if(alive.current){setState(next);setNotice(`${removing.name} removed from your vendor directory.`);setRemoving(null);}}
    catch(caught){if(alive.current)setFormError(errorMessage(caught));}
    finally{if(alive.current)setBusy(false);}
  }
  const vendors=state?.items||[];
  const shown=vendors.filter(item=>(filter==='all'||item.status===filter)&&`${item.name} ${item.description} ${VENDOR_CATEGORY_LABELS[item.category]}`.toLowerCase().includes(query.toLowerCase().trim()));
  const suggestions=VENDOR_SUGGESTIONS.filter(item=>!vendors.some(v=>v.name.toLowerCase()===item.name.toLowerCase()));
  const approved=vendors.filter(item=>item.status==='approved').length;
  const setField=<K extends keyof VendorInput>(field:K,value:VendorInput[K])=>setEditor(current=>current?{...current,value:{...current.value,[field]:value}}:null);

  return <div className={styles.workspace}>
    <div className={styles.heading}><div><p className={styles.eyebrow}>YOUR VENDOR DIRECTORY</p><h2>Choose who belongs<br/>in your experience.</h2><p>Manage the providers your association approves for its members.</p></div><button type="button" className={`${styles.button} ${styles.primary}`} disabled={!state||loading} onClick={()=>openEditor(blank)}><CirclePlus size={18}/>Add vendor</button></div>
    {needsSignIn&&<div className={styles.error} role="alert"><AlertCircle size={18}/><div>Your session needs to be renewed. <AuthNavigationLink href="/signin-with-chatgpt?return_to=%2Fassociation%3Ftab%3Dvendors">Sign in to continue</AuthNavigationLink></div></div>}
    {error&&<div className={styles.error} role="alert"><AlertCircle size={18}/><span>{error}</span><button type="button" className={styles.textButton} onClick={()=>void refresh()}>Try again</button></div>}
    {notice&&<div className={styles.notice} role="status"><CheckCircle2 size={18}/><span>{notice}</span><button type="button" aria-label="Dismiss message" onClick={()=>setNotice('')}><X size={16}/></button></div>}
    <div className={styles.card}>
      <div className={styles.toolbar}><div className={styles.directoryTitle}><ShieldCheck size={21}/><strong>Approved vendors</strong><span>{state?approved:'—'}</span></div><button className={styles.iconButton} type="button" onClick={()=>void refresh()} disabled={loading||busy} aria-label="Refresh vendors"><RefreshCw size={17} className={loading?styles.spin:undefined}/></button></div>
      {vendors.length>0&&<div className={styles.filters}><label className={styles.search}><Search size={17}/><input aria-label="Search vendors" placeholder="Search vendors" value={query} onChange={event=>setQuery(event.target.value)}/></label><label className={styles.filterLabel}>Status<select value={filter} onChange={event=>setFilter(event.target.value as typeof filter)}><option value="all">All statuses</option><option value="approved">Approved</option><option value="review">In review</option><option value="suspended">Suspended</option></select></label></div>}
      {loading&&!state?<div className={styles.empty}><LoaderCircle className={styles.spin} size={25}/><p>Loading the vendor directory…</p></div>:shown.length?<div className={styles.rows} aria-busy={loading}>{shown.map(item=><article className={styles.row} key={item.id}>
        <div className={styles.vendorMark} aria-hidden="true">{item.name.slice(0,1).toUpperCase()}</div>
        <div className={styles.vendorInfo}><div className={styles.nameLine}><h3>{item.name}</h3><span className={`${styles.badge} ${styles[item.status]}`}>{VENDOR_STATUS_LABELS[item.status]}</span></div><p>{item.description||VENDOR_CATEGORY_LABELS[item.category]}</p><div className={styles.metadata}><span>{VENDOR_CATEGORY_LABELS[item.category]}</span><span>Updated {humanDate(item.updatedAt)}</span>{item.mcpEndpoint&&<span>Endpoint on file</span>}</div></div>
        <div className={styles.rowActions}><a className={styles.iconButton} href={item.website} target="_blank" rel="noopener noreferrer" aria-label={`Visit ${item.name} website`}><ArrowUpRight size={18}/></a><button type="button" className={styles.button} onClick={()=>openEditor(item,item)}><Pencil size={14}/>Edit</button><button type="button" className={`${styles.iconButton} ${styles.remove}`} aria-label={`Remove ${item.name}`} onClick={()=>{setFormError('');setRemoving(item);}}><Trash2 size={17}/></button></div>
      </article>)}</div>:<div className={styles.empty}><Building2 size={32} strokeWidth={1.4}/><h3>{vendors.length?'No vendors match your search.':'Your directory starts here.'}</h3><p>{vendors.length?'Try another name or status.':'Add a vendor profile, then mark it approved when it is ready for member use.'}</p>{!vendors.length&&state&&<button type="button" className={styles.button} onClick={()=>openEditor(blank)}><CirclePlus size={16}/>Add your first vendor</button>}</div>}
      <div className={styles.footerNote}>Approval makes the defined actions available for member selection. Suspension or removal blocks actions immediately. Working credentials confirm account activity. Approval, capabilities, and any applicable fees govern usage.</div>
    </div>
    {state&&suggestions.length>0&&<section className={styles.suggestions}><div><h3>Add a familiar provider</h3><p>Start with a profile and review it before approving.</p></div><div className={styles.suggestionGrid}>{suggestions.map(item=><button className={styles.suggestion} type="button" key={item.name} onClick={()=>openEditor(item)}><span className={styles.suggestionIcon}><Building2 size={20}/></span><span><strong>{item.name}</strong><small>{VENDOR_CATEGORY_LABELS[item.category]}</small></span><CirclePlus size={19}/></button>)}</div></section>}
    {editorOpen&&<div className={styles.overlay} onMouseDown={event=>{if(event.target===event.currentTarget)close();}}><div ref={dialogRef} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="vendor-dialog-title"><div className={styles.dialogHeader}><div><p className={styles.eyebrow}>APPROVED VENDORS</p><h3 id="vendor-dialog-title">{removing?`Remove ${removing.name}?`:editor?.vendor?'Edit vendor profile':'Add a vendor profile'}</h3></div><button type="button" disabled={busy} className={styles.iconButton} onClick={close} aria-label="Close vendor editor"><X size={20}/></button></div>
      {formError&&<div className={styles.error} role="alert"><AlertCircle size={18}/><span>{formError}</span></div>}
      {removing?<><p className={styles.removeCopy}>This removes the vendor’s approval profile from the association directory. The change will remain in the activity record.</p><div className={styles.formActions}><button type="button" className={styles.button} disabled={busy} onClick={close}>Cancel</button><button type="button" className={`${styles.button} ${styles.destructive}`} disabled={busy} onClick={()=>void remove()}>{busy?<LoaderCircle size={16} className={styles.spin}/>:<Trash2 size={16}/>}Remove vendor</button></div></>:editor&&<form onSubmit={save} className={styles.form}>
        <label>Vendor name<input autoComplete="organization" required minLength={2} maxLength={100} value={editor.value.name} disabled={busy} onChange={event=>setField('name',event.target.value)} placeholder="Provider name"/></label>
        <div className={styles.formGrid}><label>Category<select value={editor.value.category} disabled={busy} onChange={event=>setField('category',event.target.value as VendorCategory)}>{Object.entries(VENDOR_CATEGORY_LABELS).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><label>Approval status<select value={editor.value.status} disabled={busy} onChange={event=>setField('status',event.target.value as VendorStatus)}>{Object.entries(VENDOR_STATUS_LABELS).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label></div>
        <label>Website<input type="url" required maxLength={2048} value={editor.value.website} disabled={busy} onChange={event=>setField('website',event.target.value)} placeholder="https://"/></label>
        <label>What members use it for<textarea rows={3} maxLength={800} value={editor.value.description} disabled={busy} onChange={event=>setField('description',event.target.value)} placeholder="A brief description of this provider"/></label>
        <label>MCP endpoint <span className={styles.optional}>Optional</span><input type="url" maxLength={2048} value={editor.value.mcpEndpoint} disabled={busy} onChange={event=>setField('mcpEndpoint',event.target.value)} placeholder="https://provider.example.com/mcp"/><small>Use the provider’s published endpoint. Do not include API keys or other credentials.</small></label>
        <details><summary>Vendor Trestle connection details</summary><p className={styles.removeCopy}>Keep the vendor’s Trestle identifiers and endpoints with its approval profile. The vendor connection uses its own API key.</p>{(['TRESTLE_API_URL','TRESTLE_RETS_ID','TRESTLE_TOKEN_URL'] as const).map(key=><label key={key}>{key}<input type={key==='TRESTLE_RETS_ID'?'text':'url'} autoComplete="off" maxLength={key==='TRESTLE_RETS_ID'?300:2048} value={editor.value.trestleMetadata?.[key]||''} disabled={busy} onChange={event=>setField('trestleMetadata',{TRESTLE_API_URL:'',TRESTLE_RETS_ID:'',TRESTLE_TOKEN_URL:'',...editor.value.trestleMetadata,[key]:event.target.value})}/></label>)}</details>
        <details><summary>Data access, actions, and connection fees</summary><p className={styles.removeCopy}>Members can connect only after an endpoint and supported action are defined. A successful authenticated connection confirms the account is active. The mapped capabilities, approval, and applicable fees determine which operations it can perform.</p>
          {(Object.keys(VENDOR_CAPABILITY_LABELS) as VendorCapabilityKey[]).map(key=>{const capability=editor.value.capabilities?.find(item=>item.key===key);return <div key={key} style={{display:'grid',gap:12,margin:'18px 0'}}>
            <label><span><input type="checkbox" style={{width:18,height:18,display:"inline-block",verticalAlign:"middle",margin:0}} checked={!!capability} disabled={busy} onChange={event=>setField('capabilities',event.target.checked?[...(editor.value.capabilities||[]),{key,tool:'',fields:[]}]:editor.value.capabilities?.filter(item=>item.key!==key)||[])}/>{' '}{VENDOR_CAPABILITY_LABELS[key]}</span></label>
            {capability&&<><label>Approved MCP tool<input required maxLength={128} value={capability.tool} disabled={busy} onChange={event=>setField('capabilities',editor.value.capabilities?.map(item=>item.key===key?{...item,tool:event.target.value}:item)||[])} placeholder="Exact tool name supplied by this vendor"/></label><label>Action field mapping<textarea rows={4} value={mappings[key]} disabled={busy} onChange={event=>setMappings(current=>({...current,[key]:event.target.value}))}/><small>{key.startsWith("listing.")?"Search sources: search.city, search.postalCode, search.minPrice, search.maxPrice, search.bedrooms, search.limit, search.status. Detail: listing.key.":key.startsWith("directory.")||key==="member.detail"?"Directory sources: directory.q, directory.offset, directory.limit. Exact member: member.key.":"Action sources: client.name, client.email, transaction.title, request.idempotencyKey. Writes require an idempotency key."}</small></label></>}
          </div>;})}
          <label>Monthly integration price (USD)<input type="number" min={0} max={1000} step="0.01" value={(editor.value.monthlyPriceCents??0)/100} disabled={busy} onChange={event=>setField('monthlyPriceCents',Math.round(Number(event.target.value)*100))}/><small>Enter the applicable platform connection fee, or 0 when none applies. Existing subscriptions keep their agreed price. External vendor and MLS fees remain governed by their agreements.</small></label>
        </details>
        <div className={styles.formActions}><button type="button" disabled={busy} className={styles.button} onClick={close}>Cancel</button><button type="submit" disabled={busy} className={`${styles.button} ${styles.primary}`}>{busy?<LoaderCircle size={16} className={styles.spin}/>:<CheckCircle2 size={16}/>} {editor.value.status==='approved'?(editor.vendor?'Save approval':'Approve and add'):editor.vendor?'Save changes':'Add profile'}</button></div>
      </form>}
    </div></div>}
  </div>;
}
