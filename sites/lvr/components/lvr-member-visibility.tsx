"use client";
import { useEffect, useState } from 'react';
import { CheckCircle2, LoaderCircle, ShieldCheck } from 'lucide-react';
type Visibility={visible:boolean;eligible:boolean;requiresRegistration:boolean;status:string;memberId:string;updatedAt:string|null};
const url='/api/lvr/member-marketplace?scope=mine';
export default function LvrMemberVisibility(){
  const [state,setState]=useState<Visibility|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{const controller=new AbortController();void fetch(url,{credentials:'same-origin',cache:'no-store',signal:controller.signal}).then(async response=>{const payload=await response.json() as {ok:boolean;data:Visibility;error?:{message:string}};if(!response.ok||!payload.ok)throw new Error(payload.error?.message||'Visibility could not be loaded.');setState(payload.data);}).catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'Visibility could not be loaded.');});return()=>controller.abort();},[]);
  async function setVisibility(visible:boolean){
    if(busy)return;setBusy(true);setError('');
    try{const response=await fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({visible})});const payload=await response.json() as {ok:boolean;data:Visibility;error?:{message:string}};if(!response.ok||!payload.ok)throw new Error(payload.error?.message||'Visibility could not be changed.');setState(payload.data);}
    catch(cause){setError(cause instanceof Error?cause.message:'Visibility could not be changed.');}finally{setBusy(false);}
  }
  return <section className="panel spaced"><div className="panel-body"><div className="verification-heading"><h3><ShieldCheck size={18}/>Your association marketplace profile</h3><span className={`badge ${state?.visible?'good':'neutral'}`}>{state?.visible?'Visible in ChatGPT':'Not published'}</span></div><p>Let people find you by name or office through the association’s ChatGPT plugin. Your professional profile includes your source-verified name, MLS ID, license, and office. Private contact details are excluded.</p>{error&&<p className="inline-error" role="alert">{error}</p>}{state?.requiresRegistration?<div className="note-box spaced"><ShieldCheck size={18}/><span>Verify your MLS ID and registered contact to publish the association’s record of your professional identity. <a href="/">Complete member registration</a></span></div>:state&&!state.eligible&&!state.visible?<p className="note-box">Verify your active member account before publishing your profile.</p>:null}{state&&<button type="button" className={`button spaced ${state.visible?'':'primary'}`} disabled={busy||!state.visible&&!state.eligible} onClick={()=>void setVisibility(!state.visible)}>{busy?<LoaderCircle className="spinner" size={16}/>:<CheckCircle2 size={16}/>} {state.visible?'Hide my marketplace profile':'Show my professional profile in ChatGPT'}</button>}</div></section>;
}
