"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import {
  Activity, ArrowRight, ArrowUpRight, BadgeCheck, BedDouble,
  Check, CheckCircle2, ChevronRight, ClipboardCheck,
  Copy, Database, House, KeyRound, LayoutDashboard, Link2,
  LoaderCircle, LockKeyhole, Mail, Menu, Phone, Plug, RefreshCw,
  Search, Send, Settings2, Shield, ShieldCheck, SlidersHorizontal, Smartphone, Square,
  User, UserCheck, UserPlus, Users, X, XCircle, Bath,
} from "lucide-react";
import type { Workspace, FeedPolicy, IntegrationKind, Integration, Listing, Invitation, DeliveryConfigurationStatus, DeliveryField } from "@/lib/lvr/types";
import { subscribeWorkspaceResume } from "@/lib/lvr/dashboard-lifecycle";
import LvrDeliverySettings from "./lvr-delivery-settings";
import LvrMarketplace from "./lvr-marketplace";
import LvrMemberVisibility from "./lvr-member-visibility";
import LvrBillingSettings from "./lvr-billing-settings";
import LvrMemberDirectory from "./lvr-association-members";
import AuthNavigationLink from "./auth-navigation-link";

type View = "overview" | "marketplace" | "profile" | "integrations" | "controls" | "clients" | "members" | "activity" | "search" | "settings";
type JsonRecord = Record<string, unknown>;
type ApiResponse<T> = {ok: boolean; data: T; error?:{code?:string; message?:string}};
type InvitationResult = { invitation: Invitation; invitationUrl: string; emailDraft: {to: string; subject: string; body: string; mailtoUrl: string} };
type SearchResult = { listings: Listing[]; source: string; asOf: string; excludedCount: number };
const VIEWS: { id: View; title: string; icon: typeof House; group: string }[] = [
  {id:"overview",title:"Overview",icon:LayoutDashboard,group:"workspace"},
  {id:"search",title:"Listing search",icon:Search,group:"workspace"},
  {id:"clients",title:"Client connections",icon:Users,group:"workspace"},
  {id:"profile",title:"My profile",icon:User,group:"setup"},
  {id:"integrations",title:"Member connection",icon:Database,group:"setup"},
  {id:"marketplace",title:"Marketplace",icon:Plug,group:"workspace"},
  {id:"controls",title:"Feed controls",icon:SlidersHorizontal,group:"setup"},
  {id:"members",title:"Membership",icon:BadgeCheck,group:"manage"},
  {id:"activity",title:"Activity log",icon:Activity,group:"manage"},
  {id:"settings",title:"Settings",icon:Settings2,group:"manage"},
];
const ADMIN_VIEWS: typeof VIEWS = [
  {id:"overview",title:"Admin dashboard",icon:LayoutDashboard,group:"manage"},
  {id:"members",title:"Members & offices",icon:BadgeCheck,group:"manage"},
  {id:"controls",title:"Feed controls",icon:SlidersHorizontal,group:"manage"},
  {id:"settings",title:"Settings",icon:Settings2,group:"manage"},
  {id:"activity",title:"Activity log",icon:Activity,group:"manage"},
  {id:"integrations",title:"Member connection",icon:Database,group:"workspace"},
  {id:"marketplace",title:"Marketplace",icon:Plug,group:"workspace"},
  {id:"clients",title:"My client invitations",icon:Users,group:"workspace"},
  {id:"search",title:"Listing search",icon:Search,group:"workspace"},
  {id:"profile",title:"My profile",icon:User,group:"workspace"},
];
const PROVIDERS: {kind: IntegrationKind; name:string; short:string; category:string; description:string}[] = [
  {kind:"trestle",name:"Trestle",short:"T",category:"Member account verification",description:"Verify your own Trestle credentials to confirm that your member account is active. Choose your MLS vendor separately in the marketplace."},
];

function label(value: string) { return value.replaceAll("_", " "); }
function initials(name: string) { return name.split(/[\s@]+/).filter(Boolean).slice(0,2).map(x=>x[0]).join("").toUpperCase(); }
function date(value?: string | null) { if (!value) return "Not yet"; const d=new Date(value); return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"}); }
function time(value: string) { const d=new Date(value); return Number.isNaN(d.getTime()) ? value : d.toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}); }
function safeUrl(value?: string | null) { if (!value) return undefined; try {const u=new URL(value); return u.protocol==="https:" ? u.href : undefined;} catch { return undefined; } }
function Badge({children,tone="neutral"}:{children:ReactNode;tone?:"neutral"|"good"|"amber"|"ink"|"danger"}) { return <span className={`badge ${tone}`}>{children}</span>; }
function Spinner() { return <LoaderCircle size={14} className="spinner" aria-label="Working" />; }
function Empty({icon:Icon=Users,title,children,action}:{icon?:typeof Users;title:string;children:ReactNode;action?:ReactNode}) { return <div className="empty-state"><div className="empty-icon"><Icon size={23}/></div><h3>{title}</h3><p>{children}</p>{action}</div>; }
function Panel({title,subtitle,action,children,footer,className=""}:{title:string;subtitle?:string;action?:ReactNode;children:ReactNode;footer?:ReactNode;className?:string}) { return <section className={`panel ${className}`}><div className="panel-header"><div><h2>{title}</h2>{subtitle&&<p>{subtitle}</p>}</div>{action}</div><div className="panel-body">{children}</div>{footer&&<div className="panel-footer">{footer}</div>}</section>; }
function Field({label:caption,children,hint,full=false}:{label:string;children:ReactNode;hint?:string;full?:boolean}) { return <div className={`field ${full?"full":""}`}><label>{caption}{children}</label>{hint&&<small>{hint}</small>}</div>; }
function Toggle({on,onChange,disabled,title,description}:{on:boolean;onChange:(on:boolean)=>void;disabled?:boolean;title:string;description:string}) {return <div className="toggle-row"><div><h3>{title}</h3><p>{description}</p></div><button type="button" role="switch" aria-label={title} aria-checked={on} disabled={disabled} className={`toggle ${on?"on":""}`} onClick={()=>onChange(!on)}/></div>;}
function Modal({title,subtitle,onClose,children,wide=false}:{title:string;subtitle?:string;onClose:()=>void;children:ReactNode;wide?:boolean}) {
  const ref=useRef<HTMLDivElement>(null);
  useEffect(()=>{const before=document.activeElement as HTMLElement;const overflow=document.body.style.overflow;document.body.style.overflow="hidden";ref.current?.querySelector<HTMLElement>("input,button,select,textarea,a[href]")?.focus();function handler(e:KeyboardEvent){if(e.key==="Escape")onClose();if(e.key==="Tab"){const items=ref.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href]');if(!items?.length)return;const first=items[0],last=items[items.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}}document.addEventListener("keydown",handler);return()=>{document.body.style.overflow=overflow;document.removeEventListener("keydown",handler);before?.focus();};},[onClose]);
  return <div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}><div className={`modal ${wide?"wide":""}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}><div className="modal-header"><div><h2>{title}</h2>{subtitle&&<p>{subtitle}</p>}</div><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={20}/></button></div><div className="modal-body">{children}</div></div></div>;
}

export default function LvrDashboard({adminMode=false,initialView="overview"}:{adminMode?:boolean;initialView?:View}) {
  const [workspace,setWorkspace]=useState<Workspace|null>(null);
  const [view,setView]=useState<View>(initialView);
  const [loading,setLoading]=useState(true);
  const initialized=useRef(false);
  const requestGeneration=useRef(0);
  const resumeAllowed=useRef(false);
  const [unauthorized,setUnauthorized]=useState(false);
  const [accessBlocked,setAccessBlocked]=useState(false);
  const [loadError,setLoadError]=useState("");
  const [busy,setBusy]=useState("");
  const [mobile,setMobile]=useState(false);
  const [notice,setNotice]=useState<{message:string;error:boolean}|null>(null);
  const [integrationModal,setIntegrationModal]=useState<IntegrationKind|null>(null);
  const [inviteModal,setInviteModal]=useState(false);
  const [inviteResult,setInviteResult]=useState<InvitationResult|null>(null);
  const [sending,setSending]=useState<Invitation|null>(null);
  const [searchResult,setSearchResult]=useState<SearchResult|null>(null);
  const toast=useCallback((message:string,error=false)=>setNotice({message,error}),[]);
  useEffect(()=>{if(!notice)return;const t=setTimeout(()=>setNotice(null),9000);return()=>clearTimeout(t);},[notice]);
  const refresh=useCallback(async()=>{
    const generation=++requestGeneration.current;
    try {
      const r=await fetch("/api/lvr",{cache:"no-store"});
      const response=await r.json() as ApiResponse<Workspace>;
      if(generation!==requestGeneration.current)return;
      if(r.status===401){setUnauthorized(true);setLoadError("");return;}
      if(r.status===403&&response.error?.code==="member_access_required"){setAccessBlocked(true);setLoadError(response.error.message||"Your workspace access needs to be renewed.");return;}
      if(!r.ok||!response.ok)throw new Error(response.error?.message||"The workspace could not be loaded. Please try again.");
      if(adminMode&&response.data.profile.role!=="admin"){setAccessBlocked(true);setLoadError("Your account no longer has administrator access.");return;}
      setWorkspace(response.data);setUnauthorized(false);setAccessBlocked(false);setLoadError("");
    }catch(e){if(generation===requestGeneration.current)setLoadError(e instanceof Error?e.message:"The workspace could not be loaded.");}
    finally{
      if(generation===requestGeneration.current){
        setLoading(false);
        if(!initialized.current){initialized.current=true;const requested=["/admin/settings","/admin/delivery"].includes(window.location.pathname)?"settings":window.location.pathname==="/admin/members"?"members":window.location.hash.slice(1)||new URLSearchParams(window.location.search).get("section");const destination=requested==="listings"?"search":requested==="delivery"?"settings":requested;if((adminMode?ADMIN_VIEWS:VIEWS.filter(v=>v.id!=="settings")).some(v=>v.id===destination))setView(destination as View);}
      }
    }
  },[adminMode]);
  useEffect(()=>{let mounted=true;queueMicrotask(()=>{if(mounted)void refresh();});return()=>{mounted=false;};},[refresh]);
  useEffect(()=>{resumeAllowed.current=view!=="settings"&&view!=="marketplace"&&!integrationModal&&!inviteModal&&!inviteResult&&!sending&&!busy;},[view,integrationModal,inviteModal,inviteResult,sending,busy]);
  useEffect(()=>subscribeWorkspaceResume({windowTarget:window,documentTarget:document,onRefresh:refresh,canRefresh:()=>resumeAllowed.current&&!document.activeElement?.matches("input,textarea,select,[contenteditable=true]")}),[refresh]);
  const navigate=(next:View)=>{if(initialized.current)requestGeneration.current++;setView(next);setMobile(false);window.history.replaceState(null,"",adminMode?(next==="settings"?"/admin/settings":next==="members"?"/admin/members":`/admin#${next}`):`/dashboard#${next}`);};
  const returnPath=adminMode?(view==="settings"?"/admin/settings":view==="members"?"/admin/members":`/admin#${view}`):`/dashboard#${view}`;
  const signInHref=`/signin-with-chatgpt?return_to=${encodeURIComponent(returnPath)}`;
  const act=async<T=JsonRecord,>(action:string,input:JsonRecord={},success?:string):Promise<T|null>=>{
    if(busy)return null;setBusy(action);
    try {const r=await fetch("/api/lvr",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,input})});const response=await r.json() as ApiResponse<T>;if(r.status===401)setUnauthorized(true);if(r.status===403&&response.error?.code==="member_access_required")setAccessBlocked(true);if(!r.ok||!response.ok)throw new Error(response.error?.message||"The request could not be completed.");await refresh();if(success)toast(success);return response.data as T;}catch(e){toast(e instanceof Error?e.message:"The request could not be completed.",true);return null;}finally{setBusy("");}
  };
  const saveDelivery=async(input:Partial<Record<DeliveryField,string>>):Promise<DeliveryConfigurationStatus>=>{
    // A credential save has its own response; no workspace reload may reset the editor.
    requestGeneration.current++;
    const r=await fetch("/api/lvr",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"save_delivery_settings",input})});
    const response=await r.json() as ApiResponse<{saved:true;delivery:DeliveryConfigurationStatus}>;
    if(r.status===401)setUnauthorized(true);
    if(r.status===403)setAccessBlocked(true);
    if(!r.ok||!response.ok)throw new Error(response.error?.message||"The settings could not be saved. Your entries are still here; try again.");
    requestGeneration.current++;
    const delivery=response.data.delivery;
    setWorkspace(current=>current?{...current,delivery,services:{...current.services,phoneVerification:delivery.phoneVerification,emailDelivery:delivery.emailDelivery}}:current);
    setUnauthorized(false);setAccessBlocked(false);setLoadError("");
    return delivery;
  };
  const copy=async(value:string)=>{try{await navigator.clipboard.writeText(value);toast("Copied to clipboard.");}catch{toast("Clipboard access is unavailable. You can select and copy the text.",true);}};
  const profile=workspace?.profile;
  const isAdmin=adminMode&&workspace?.permissions.manageAssociation===true;
  const navigation=adminMode?ADMIN_VIEWS:VIEWS.filter(v=>v.id!=="settings");
  const currentView=navigation.find(v=>v.id===view)||navigation[0];
  const connectedFeed=workspace?.integrations.find(i=>(i.kind==="trestle"||i.kind==="mls")&&i.enabled&&i.status==="connected");
  const readySteps=workspace?[profile?.membershipStatus==="active",profile?.contactEmailVerified&&profile?.phoneVerified,!!connectedFeed,workspace.policy.approved].filter(Boolean).length:0;
  const closeIntegration=useCallback(()=>setIntegrationModal(null),[]);
  const closeInvite=useCallback(()=>setInviteModal(false),[]);
  const closeDraft=useCallback(()=>setInviteResult(null),[]);
  const closeSending=useCallback(()=>setSending(null),[]);

  return <div className={`app-shell${adminMode?" admin-shell":""}`}>
    {mobile&&<div className="mobile-scrim" onClick={()=>setMobile(false)}/>}
    <aside className={`sidebar ${mobile?"open":""}`}>
      <button className="brand" style={{background:"transparent",border:0,textAlign:"left"}} onClick={()=>navigate("overview")} aria-label="LVR overview"><img className="lvr-brand-logo" src="/lvr-logo.png" width={44} height={44} alt="" /><div><div className="brand-name">LVR</div><div className="brand-caption">Las Vegas REALTORS</div></div></button>
      {(adminMode?["manage","workspace"]:["workspace","setup","manage"]).map(group=><div key={group}><p className="nav-label">{group==="workspace"?(adminMode?"My workspace":"Workspace"):group==="setup"?"Configuration":"Administration"}</p>{adminMode&&group==="manage"&&<a href="/association" className="nav-item"><ShieldCheck size={17} strokeWidth={1.7}/>Association portal</a>}{navigation.filter(v=>v.group===group).map(({id,title,icon:Icon})=><button key={id} className={`nav-item ${view===id?"active":""}`} onClick={()=>navigate(id)} aria-current={view===id?"page":undefined}><Icon size={17} strokeWidth={1.7}/>{title}{view===id&&<ChevronRight size={13} className="chevron"/>}</button>)}</div>)}
      <div className="sidebar-footer"><div className="workspace-tag"><ShieldCheck size={19} color="#59846a"/><div>{adminMode?"Administrator workspace":"Agent connection workspace"}<small>Identity · Permissions · Attribution</small></div></div><p className="sidebar-note">Private workspace<br/>Association rollout pending</p></div>
    </aside>
    <div className="main-shell">
      <header className="topbar"><div style={{display:"flex",alignItems:"center",gap:12}}><button className="icon-button mobile-menu" onClick={()=>setMobile(true)} aria-label="Open navigation"><Menu size={20}/></button><div className="breadcrumb"><Link href="/" aria-label="LVR home" style={{display:"inline-flex",color:"inherit"}}><House size={13}/></Link><ChevronRight size={12}/><span>{adminMode?"Administration":"Workspace"}</span><ChevronRight size={12}/><strong>{currentView.title}</strong></div></div><div className="topbar-right"><div className="top-status"><span className="status-dot"/>Private access</div>{profile?<div className="account"><div className="avatar">{initials(profile.displayName||profile.email)}</div><div><div className="account-name">{profile.displayName||profile.email}</div><div className="account-role">{profile.role==="admin"?"Workspace administrator":label(profile.role)}</div></div></div>:<AuthNavigationLink className="button small" href={signInHref}>Sign in<ArrowUpRight size={12}/></AuthNavigationLink>}</div></header>
      <main className="content">
        {loading?<div className="loading-shell" aria-busy="true"><div className="skeleton" style={{height:35,width:280}}/><div className="skeleton" style={{height:220}}/><div className="metrics">{[1,2,3,4].map(i=><div className="skeleton" key={i} style={{height:110}}/>)}</div><p className="muted small-text">Loading your workspace…</p></div>:
        unauthorized&&!workspace?<section className="auth-panel"><div className="eyebrow">Your professional connection</div><h1>Your clients.<br/>Your data. Your controls.</h1><p>Sign in to set up your member profile, connect an authorized listing feed, and manage your client relationships from one workspace.</p><AuthNavigationLink href={signInHref} className="button primary">Continue with ChatGPT<ArrowRight size={15}/></AuthNavigationLink><div className="auth-list"><div><BadgeCheck size={17}/>Verified member identity</div><div><ShieldCheck size={17}/>Broker-controlled permissions</div><div><Database size={17}/>Your authorized MLS source</div></div></section>:
        loadError&&!workspace?<section className="auth-panel"><div className="eyebrow">Workspace connection</div><h1>Let’s reconnect.</h1><p>{loadError}</p><button className="button primary" onClick={()=>{setLoading(true);void refresh();}}><RefreshCw size={14}/>Try again</button></section>:
        workspace&&<>
          {(unauthorized||accessBlocked||loadError)&&<div className="note-box amber workspace-reconnect" role="alert"><LockKeyhole size={18}/><div><strong>{unauthorized?"Sign in again to save changes.":accessBlocked?"Your workspace access needs attention.":"The workspace could not refresh."}</strong><p>{unauthorized?"Your saved settings are safe. Sign in to continue with the remaining fields.":loadError||"Your settings have not been changed. Refresh access to continue."}</p><div className="copy-row">{unauthorized?<AuthNavigationLink className="button" href={signInHref}>Sign in with ChatGPT</AuthNavigationLink>:<button type="button" className="button" onClick={()=>void refresh()}>Check access again</button>}</div></div></div>}
          {view==="overview"&&isAdmin&&<AdminOverview workspace={workspace} navigate={navigate}/>}
          {view==="overview"&&!isAdmin&&<>
            <div className="page-heading"><div><div className="eyebrow">Agent workspace</div><h1>Everything starts with a connection.</h1><p className="page-subtitle">Bring your identity, listing source, and client relationships into one place.</p></div><button className="button" onClick={()=>navigate("profile")}><Settings2 size={14}/>Complete setup</button></div>
            <section className="hero-panel"><div className="hero-copy"><div className="eyebrow">Built around your relationships</div><h2>A clear connection between<br/>the buyer and their agent.</h2><p>Search through an authorized provider. Keep the selected agent attached. Carry the source and listing attribution into every result.</p><button className="hero-link" style={{background:"none",border:0,padding:0}} onClick={()=>navigate("controls")}>View your feed controls<ArrowRight size={14}/></button></div><div className="hero-visual" aria-hidden="true"><span className="hero-ring"/><span className="hero-ring"/><span className="hero-ring"/><div className="hero-symbol"><ShieldCheck size={65} strokeWidth={1}/><span>Connected with confidence</span></div></div></section>
            <div className="metrics"><Metric title="Member account" value={workspace.profile.membershipStatus==="active"?"Active":"Not verified"} note={workspace.profile.memberId?`Member ${workspace.profile.memberId}`:"Add your membership details"} icon={BadgeCheck}/><Metric title="Trestle account" value={connectedFeed?"Active":"Not verified"} note={connectedFeed?PROVIDERS.find(p=>p.kind===connectedFeed.kind)?.name||"Authorized provider":"Use your existing provider"} icon={Database}/><Metric title="Client connections" value={String(workspace.clients.filter(c=>c.status==="active").length)} note="Accepted client relationships" icon={Users}/><Metric title="Setup progress" value={`${readySteps} of 4`} note={readySteps===4?"Core setup complete":"Continue the checklist below"} icon={ClipboardCheck}/></div>
            <div className="two-column"><Panel title="Make your workspace ready" subtitle="A few steps to connect your practice." action={<Badge tone={readySteps===4?"good":"amber"}>{readySteps===4?"Ready":"In progress"}</Badge>}><Checklist done={workspace.profile.membershipStatus==="active"} number={1} title="Verify your membership" text="Connect your Trestle credentials or verify your registered member contact." button="Set up" onClick={()=>navigate("integrations")}/><Checklist done={workspace.profile.contactEmailVerified&&workspace.profile.phoneVerified} number={2} title="Confirm your contact details" text="Verify the email and phone associated with your profile." button="Verify" onClick={()=>navigate("profile")}/><Checklist done={!!connectedFeed} number={3} title="Choose an approved MLS vendor" text="Select and connect the vendor that supplies your MLS data." button="Choose vendor" onClick={()=>navigate("marketplace")}/><Checklist done={workspace.policy.approved} number={4} title="Activate your feed permissions" text="Apply the association baseline and your broker’s controls." button="Review" onClick={()=>navigate("controls")}/></Panel>
            <Panel title="Your integrations" subtitle="Existing systems, connected." action={<button className="link-button" onClick={()=>navigate("integrations")}>Manage<ArrowUpRight size={12}/></button>} footer={<><LockKeyhole size={13}/><span>Credentials are stored securely on the server.</span></>}>
              {PROVIDERS.map(p=>{const i=workspace.integrations.find(x=>x.kind===p.kind);return <div className="connection-item" key={p.kind}><div className="provider-icon">{p.short}</div><div className="connection-copy"><h3>{p.name}</h3><p>{p.category}</p></div><Badge tone={i?.status==="connected"?"good":i?.status==="error"?"danger":"neutral"}>{i?.status==="connected"?"Connected":i?.status==="error"?"Check needed":i?.secretConfigured?"Configured":"Not connected"}</Badge></div>;})}
            </Panel></div>
            <div className="note-box spaced"><UserCheck size={17}/><div><strong>The consumer keeps the choice.</strong> Client invitations establish a connection only after acceptance. A consumer’s active agent is never silently replaced.</div></div>
          </>}
          {view==="settings"&&workspace.permissions.manageAssociation&&<>{workspace.delivery&&<LvrDeliverySettings status={workspace.delivery} disabled={unauthorized||accessBlocked} save={saveDelivery}/>}<LvrBillingSettings/></>}
          {view==="marketplace"&&<LvrMarketplace/>}
          {view==="profile"&&<ProfileView key={workspace.profile.updatedAt} workspace={workspace} busy={busy} act={act}/>}
          {view==="integrations"&&<>
            <Heading eyebrow="Configuration" title="Your tools, connected." subtitle="Validate your own account, then choose an approved vendor for MLS data."/>
            <div className="note-box" style={{marginBottom:24}}><KeyRound size={17}/><div>Your provider’s data agreement and access remain in place. Add credentials here; never paste secrets into a chat conversation.</div></div>
            <div className="integration-grid">{PROVIDERS.map(p=>{const i=workspace.integrations.find(x=>x.kind===p.kind);return <section className="integration-card" key={p.kind}><div className="integration-card-head"><div className="provider-icon">{p.short}</div><Badge tone={i?.status==="connected"?"good":i?.status==="error"?"danger":i?.status==="configured"?"amber":"neutral"}>{i?label(i.status):"Not configured"}</Badge></div><h3>{p.name}</h3><p>{p.description}</p><div className="integration-meta">{i?.endpoint||p.category}</div>{i?.lastError&&<div className="inline-error">{i.lastError}</div>}<div className="integration-actions"><button className="button" onClick={()=>setIntegrationModal(p.kind)}><Settings2 size={13}/>{i?.secretConfigured?"Edit connection":"Configure"}</button><button className="button" disabled={!i?.enabled||!!busy} onClick={()=>void act("test_integration",{kind:p.kind},"Connection check finished.")}>{busy==="test_integration"?<Spinner/>:<RefreshCw size={13}/>}Check account</button></div>{i?.lastCheckedAt&&<p style={{fontSize:14,marginTop:10}}>Last checked {time(i.lastCheckedAt)}</p>}</section>;})}</div>
            <div className="note-box spaced"><Plug size={17}/><div>Choose the vendor that supplies your MLS data from the <button type="button" className="link-button" onClick={()=>navigate("marketplace")}>Approved vendor marketplace</button>.</div></div>
            <Panel title="Email and verification" subtitle="Delivery services are separate from listing access." className="spaced" action={workspace.permissions.manageAssociation?<button className="button small" onClick={()=>navigate("settings")}><Settings2 size={12}/>Admin settings</button>:undefined}><div className="equal-columns"><div><div className="verification-heading"><h3><Mail size={15}/>Client email</h3><Badge tone={workspace.services.emailDelivery?"good":"amber"}>{workspace.services.emailDelivery?"Delivery configured":"Provider required"}</Badge></div><p className="muted small-text">Prepare an invitation here, then use your connected email in ChatGPT or open your email application. Automatic sending becomes available when the workspace email service is configured.</p><button className="link-button spaced" onClick={()=>navigate("clients")}>Manage invitations<ArrowRight size={12}/></button></div><div><div className="verification-heading"><h3><Smartphone size={15}/>Phone verification</h3><Badge tone={workspace.services.phoneVerification?"good":"amber"}>{workspace.services.phoneVerification?"Service configured":"Provider required"}</Badge></div><p className="muted small-text">Phone numbers are marked verified only after a verification provider approves the submitted code. Email sign-in and member verification remain distinct.</p><button className="link-button spaced" onClick={()=>navigate("profile")}>Verify contact details<ArrowRight size={12}/></button></div></div></Panel>
          </>}
          {view==="controls"&&<ControlsView key={JSON.stringify([workspace.baseAssociationPolicy,workspace.associationPolicy,workspace.brokerPolicy])} workspace={workspace} busy={busy} act={act}/>}
          {view==="clients"&&<>
            <Heading eyebrow="Relationships" title="A connection the client chooses." subtitle="Invite a client, share the next step, and track acceptance in one place." action={<button className="button primary" disabled={!workspace.permissions.invite} onClick={()=>setInviteModal(true)}><UserPlus size={14}/>Invite a client</button>}/>
            {!workspace.permissions.invite&&<div className="note-box amber" style={{marginBottom:24}}><LockKeyhole size={16}/><span>Invitations become available after member verification, contact verification, and the required permissions are active.</span></div>}
            {workspace.activeAgent&&<div className="identity-strip"><div className="avatar">{initials(workspace.activeAgent.name)}</div><div><h3>Your selected agent: {workspace.activeAgent.name}</h3><p>Member {workspace.activeAgent.memberId} · Brokerage {workspace.activeAgent.brokerageId}</p></div><Badge tone="good">Active connection</Badge></div>}
            <section className="panel"><div className="panel-header"><div><h2>Active clients</h2><p>Relationships accepted by the client.</p></div><Badge>{workspace.clients.length} connections</Badge></div>{workspace.clients.length?<div className="table-wrap"><table className="data-table"><thead><tr><th>Client</th><th>Agent</th><th>Accepted</th><th>Status</th></tr></thead><tbody>{workspace.clients.map(c=><tr key={c.id}><td><span className="primary-cell">{c.clientName||c.email}</span><span className="secondary-cell">{c.email}</span></td><td>{c.agentName}</td><td>{date(c.acceptedAt)}</td><td><Badge tone="good">{label(c.status)}</Badge></td></tr>)}</tbody></table></div>:<Empty title="Your first connection starts here" icon={UserCheck}>Send a personal invitation. Once the client accepts, their connection to you will appear here.</Empty>}</section>
            <section className="panel"><div className="panel-header"><div><h2>Invitations</h2><p>Preparation, email submission, and acceptance are recorded separately.</p></div></div>{workspace.invitations.length?<div className="table-wrap"><table className="data-table"><thead><tr><th>Client</th><th>Status</th><th>Expires</th><th>Actions</th></tr></thead><tbody>{workspace.invitations.map(i=><tr key={i.id}><td><span className="primary-cell">{i.clientName||i.email}</span><span className="secondary-cell">{i.email}</span></td><td><Badge tone={i.status==="accepted"?"good":i.status==="revoked"?"neutral":"amber"}>{label(i.status)}</Badge></td><td>{date(i.expiresAt)}</td><td><div style={{display:"flex",gap:6}}>{["prepared","pending"].includes(i.status)&&<button className="button small" disabled={!workspace.services.emailDelivery||!!busy} onClick={()=>setSending(i)}><Send size={12}/>Send</button>}{!["accepted","revoked","expired"].includes(i.status)&&<button className="button small ghost" disabled={!!busy} onClick={()=>void act("revoke_invitation",{id:i.id},"Invitation revoked.")}>Revoke</button>}</div></td></tr>)}</tbody></table></div>:<Empty title="No invitations yet" icon={Mail}>Prepare an invitation to get a secure acceptance link and an email draft for your client.</Empty>}</section>
            <div className="note-box spaced"><Mail size={17}/><span>Using the email connected to ChatGPT? Ask LVR to prepare an invitation, then explicitly ask your email app to send the draft. A prepared invitation is never presented as a delivered email.</span></div>
          </>}
          {view==="members"&&(workspace.permissions.manageAssociation?<LvrMemberDirectory/>:<>
            <Heading eyebrow="Your membership" title="Your professional identity." subtitle="Membership and office details are verified against the source records."/>
            <section className="panel"><div className="panel-header"><div><h2>Your membership</h2><p>Registered details are maintained in the MLS Member and Office records.</p></div><Badge>{label(workspace.profile.membershipStatus)}</Badge></div><div className="panel-body"><div className="form-grid"><div><p className="eyebrow">Member ID</p><p>{workspace.profile.memberId||"Not provided"}</p></div><div><p className="eyebrow">License</p><p>{workspace.profile.licenseNumber||"Not provided"}</p></div><div><p className="eyebrow">Brokerage</p><p>{workspace.profile.brokerageId||"Not provided"}</p></div><div><p className="eyebrow">Status</p><Badge tone={workspace.profile.membershipStatus==="active"?"good":"amber"}>{label(workspace.profile.membershipStatus)}</Badge></div></div><button className="button spaced" onClick={()=>navigate("profile")}>Open my profile<ArrowRight size={14}/></button></div></section>
          </>)}
          {view==="activity"&&<>
            <Heading eyebrow="Workspace history" title="Every action, accounted for." subtitle="Review account changes, connection checks, and client activity. Secrets are excluded." action={<button className="button" onClick={()=>void refresh()}><RefreshCw size={14}/>Refresh</button>}/>
            <section className="panel"><div className="panel-header"><div><h2>Recent activity</h2><p>Events visible to your current role.</p></div><Badge>{workspace.audit.length} events</Badge></div>{workspace.audit.length?<div className="table-wrap"><table className="data-table"><thead><tr><th>Event</th><th>Result</th><th>Details</th><th>Time</th></tr></thead><tbody>{workspace.audit.map(e=><tr key={e.id}><td className="primary-cell">{label(e.action)}</td><td><Badge tone={["success","allowed"].includes(e.outcome)?"good":e.outcome==="error"?"danger":"neutral"}>{label(e.outcome)}</Badge></td><td style={{maxWidth:320,overflowWrap:"anywhere"}}>{e.detail||"—"}</td><td style={{whiteSpace:"nowrap"}}>{time(e.createdAt)}</td></tr>)}</tbody></table></div>:<Empty title="Your workspace history starts here" icon={Activity}>Saved profile changes, integration checks, and invitations will appear as activity is recorded.</Empty>}</section>
          </>}
          {view==="search"&&<SearchView workspace={workspace} busy={busy} act={act} result={searchResult} setResult={setSearchResult} navigate={navigate}/>}
          <p className="footer-note">LVR for the Las Vegas REALTORS · Private workspace · Association rollout pending</p>
        </>}
      </main>
    </div>
    {notice&&<div className={`notification ${notice.error?"error":""}`} role={notice.error?"alert":"status"}>{notice.error?<XCircle size={17}/>:<CheckCircle2 size={17}/>}<span>{notice.message}</span><button className="icon-button" aria-label="Dismiss notification" onClick={()=>setNotice(null)}><X size={15}/></button></div>}
    {integrationModal&&workspace&&<IntegrationModal kind={integrationModal} integration={workspace.integrations.find(i=>i.kind===integrationModal)} policy={workspace.policy} busy={busy} act={act} close={closeIntegration}/>}
    {inviteModal&&workspace&&<InviteModal busy={busy} close={closeInvite} prepare={async(input)=>{const result=await act<InvitationResult>("prepare_invitation",input);if(result){setInviteModal(false);setInviteResult(result);}}}/>}
    {inviteResult&&<Modal title="Your invitation is prepared" subtitle="Share the acceptance link or send the email draft." onClose={closeDraft}><div className="note-box"><CheckCircle2 size={16}/><span>Prepared for {inviteResult.emailDraft.to}. No email has been sent.</span></div><div className="field spaced"><label>Acceptance link</label><input readOnly value={inviteResult.invitationUrl}/></div><div className="copy-row"><button className="button small" onClick={()=>void copy(inviteResult.invitationUrl)}><Copy size={12}/>Copy link</button>{inviteResult.emailDraft.mailtoUrl?.startsWith("mailto:")&&<a className="button small" href={inviteResult.emailDraft.mailtoUrl}><Mail size={12}/>Open email app</a>}</div><div className="section-heading">Email draft</div><div className="draft-box"><strong>To: </strong>{inviteResult.emailDraft.to}{"\n"}<strong>Subject: </strong>{inviteResult.emailDraft.subject}{"\n\n"}{inviteResult.emailDraft.body}</div><div className="copy-row"><button className="button small" onClick={()=>void copy(`To: ${inviteResult.emailDraft.to}\nSubject: ${inviteResult.emailDraft.subject}\n\n${inviteResult.emailDraft.body}`)}><Copy size={12}/>Copy draft</button></div><div className="modal-actions"><button className="button" onClick={closeDraft}>Done</button>{workspace?.services.emailDelivery&&<button className="button primary" onClick={()=>{setSending(inviteResult.invitation);setInviteResult(null);}}><Send size={13}/>Review and send</button>}</div></Modal>}
    {sending&&<Modal title="Send client invitation" subtitle="Review the recipient before submitting this email." onClose={closeSending}><div className="identity-strip"><div className="avatar">{initials(sending.clientName||sending.email)}</div><div><h3>{sending.clientName||"Client invitation"}</h3><p>{sending.email}</p></div></div><div className="note-box"><Mail size={16}/><span>This will submit one invitation email through the configured workspace provider. Provider acceptance is tracked separately from delivery.</span></div><div className="modal-actions"><button className="button" onClick={closeSending}>Cancel</button><button className="button primary" disabled={!!busy} onClick={async()=>{if(await act("send_invitation",{id:sending.id,confirmed:true},"Invitation submitted to the email provider."))setSending(null);}}>{busy?<Spinner/>:<Send size={13}/>}Send invitation</button></div></Modal>}
  </div>;
}

function AdminOverview({workspace,navigate}:{workspace:Workspace;navigate:(view:View)=>void}) {
  const tasks: {view:View;title:string;description:string;icon:typeof House}[] = [
    {view:"members",title:"Members & offices",description:"Connect the association’s Trestle account and view its Member and Office records.",icon:BadgeCheck},
    {view:"controls",title:"Listing-feed controls",description:"Manage the association baseline, approved providers, attribution, and available actions.",icon:SlidersHorizontal},
  ];
  const delivery=workspace.delivery;
  const pendingDelivery=delivery?[
    !delivery.phoneVerification&&"SMS verification",
    !delivery.emailDelivery&&"email delivery",
  ].filter(Boolean).join(", "):"";
  return <>
    <Heading eyebrow="LVR administration" title="Admin dashboard" subtitle="Manage member access, listing-feed rules, and association activity." action={<button className="button" onClick={()=>navigate("settings")}><Settings2 size={16}/>Settings</button>}/>
    {(!delivery||pendingDelivery)&&<div className="note-box amber admin-settings-notice" role="status"><Mail size={18}/><p>{delivery?<>Finish settings for {pendingDelivery}.</>:"SMS & email settings are unavailable."}</p><button className="button small" onClick={()=>navigate("settings")}>Open settings<ArrowRight size={14}/></button></div>}
    <div className="admin-task-grid"><a className="admin-task" href="/association"><span className="admin-task-icon"><ShieldCheck size={23} strokeWidth={1.6}/></span><h3>Association portal</h3><p>See member adoption, send invitations, and publish sourced rules from your approved MLS documents.</p><span className="admin-task-action">Open association portal</span></a>{tasks.map(({view:target,title,description,icon:Icon})=><button key={target} className="admin-task" onClick={()=>navigate(target)}><span className="admin-task-icon"><Icon size={23} strokeWidth={1.6}/></span><h3>{title}</h3><p>{description}</p><span className="admin-task-action">Open {title.toLowerCase()}</span></button>)}</div>
    {workspace.audit.length>0&&<Panel title="Recent activity" subtitle="Latest events across this workspace." className="spaced" action={<button className="button small" onClick={()=>navigate("activity")}>View activity log</button>}>
      {workspace.audit.slice(0,4).map(event=><div className="activity-row" key={event.id}><div className="activity-icon"><Activity size={15}/></div><div className="activity-copy"><h3>{label(event.action)}</h3><p>{event.detail||label(event.outcome)}</p></div><time dateTime={event.createdAt}>{time(event.createdAt)}</time></div>)}
    </Panel>}
  </>;
}

function Metric({title,value,note,icon:Icon}:{title:string;value:string;note:string;icon:typeof House}) {return <div className="metric"><div className="metric-top"><span>{title}</span><Icon size={15} strokeWidth={1.6}/></div><div className="metric-value">{value}</div><p className="metric-note">{note}</p></div>;}
function Checklist({done,number,title,text,button,onClick}:{done:boolean;number:number;title:string;text:string;button:string;onClick:()=>void}) {return <div className="checklist-item"><span className={`step-icon ${done?"complete":""}`}>{done?<Check size={15}/>:number}</span><div className="checklist-copy"><h3>{title}</h3><p>{text}</p></div><button className="link-button" onClick={onClick}>{done?"View":button}<ChevronRight size={12}/></button></div>;}
function Heading({eyebrow,title,subtitle,action}:{eyebrow:string;title:string;subtitle:string;action?:ReactNode}) {return <div className="page-heading"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p className="page-subtitle">{subtitle}</p></div>{action}</div>;}

type Act = <T=JsonRecord>(action:string,input?:JsonRecord,success?:string)=>Promise<T|null>;

function ProfileView({workspace,busy,act}:{workspace:Workspace;busy:string;act:Act}) {
  const p=workspace.profile;
  const [form,setForm]=useState({displayName:p.displayName,memberId:p.memberId,licenseNumber:p.licenseNumber,brokerageId:p.brokerageId,phone:p.phone,contactEmail:p.contactEmail});
  const [phoneCode,setPhoneCode]=useState("");
  const [emailCode,setEmailCode]=useState("");
  const [phoneRequested,setPhoneRequested]=useState(false);
  const [emailRequested,setEmailRequested]=useState(false);
  const set=(key:keyof typeof form,value:string)=>setForm(f=>({...f,[key]:value}));
  const save=async(e:FormEvent)=>{e.preventDefault();await act("save_profile",form,"Profile saved.");};
  return <><Heading eyebrow="Member setup" title="A profile you can stand behind." subtitle="Confirm your professional identity and the contact details clients will use."/>
    <LvrMemberVisibility/>
    <div className="identity-strip"><div className="avatar">{initials(p.displayName||p.email)}</div><div><h3>{p.displayName||p.email}</h3><p>Signed in as {p.email}</p></div><Badge tone={p.membershipStatus==="active"?"good":"amber"}>{p.membershipStatus==="active"?<><CheckCircle2 size={11}/>Account active</>:"Membership pending"}</Badge></div>
    <div className="two-column"><Panel title="Professional details" subtitle="These details are matched to the member register."><form onSubmit={save}><div className="form-grid"><Field label="Display name" full><input value={form.displayName} onChange={e=>set("displayName",e.target.value)} placeholder="Your full name" autoComplete="name" required maxLength={120}/></Field><Field label="Member ID"><input value={form.memberId} onChange={e=>set("memberId",e.target.value)} placeholder="Your member number" maxLength={100}/></Field><Field label="License number"><input value={form.licenseNumber} onChange={e=>set("licenseNumber",e.target.value)} placeholder="Nevada real estate license" maxLength={100}/></Field><Field label="Brokerage ID" full hint="Use the brokerage identifier in your association member record."><input value={form.brokerageId} onChange={e=>set("brokerageId",e.target.value)} placeholder="Brokerage identifier" maxLength={100}/></Field><Field label="Contact email" full hint="Use the address clients should see. A changed address must be verified."><input value={form.contactEmail} type="email" onChange={e=>set("contactEmail",e.target.value)} autoComplete="email" placeholder="you@brokerage.com" required/></Field><Field label="Mobile phone" full hint="Include the country code, for example +17025550123."><input value={form.phone} type="tel" onChange={e=>set("phone",e.target.value)} autoComplete="tel" placeholder="+17025550123" maxLength={30}/></Field></div><div className="form-actions"><button className="button primary" disabled={!!busy} type="submit">{busy==="save_profile"?<Spinner/>:<Check size={14}/>}Save profile</button></div></form><div className="form-divider"/><div className="verification-heading"><h3><BadgeCheck size={16}/>Member verification</h3><Badge tone={p.membershipStatus==="active"?"good":"amber"}>{label(p.membershipStatus)}</Badge></div><p className="muted small-text">Save your details, then match your membership against the workspace’s approved register.</p><button className="button spaced" disabled={!!busy||!p.memberId||!p.licenseNumber} onClick={()=>void act("verify_member",{},"Member verification completed.")}>{busy==="verify_member"?<Spinner/>:<UserCheck size={14}/>}Verify membership</button></Panel>
    <Panel title="Contact verification" subtitle="A signed-in account and member status are separate checks."><div className="verification-card"><div className="verification-heading"><h3><Mail size={15}/>Email address</h3><Badge tone={p.contactEmailVerified?"good":"amber"}>{p.contactEmailVerified?"Verified":"Not verified"}</Badge></div><p>{p.contactEmail||"Save a contact email in your profile."}</p>{p.contactEmailVerified?<div className="note-box"><CheckCircle2 size={15}/><span>The saved contact email has been verified.</span></div>:<><button className="button small" disabled={!!busy||!p.contactEmail||!workspace.services.emailDelivery} onClick={async()=>{if(await act("start_email_verification",{email:p.contactEmail},"Email verification code requested."))setEmailRequested(true);}}>{busy==="start_email_verification"?<Spinner/>:<Mail size={12}/>}Send verification code</button>{!workspace.services.emailDelivery&&<p>Email delivery must be configured before a new address can receive a code. An address matching your verified sign-in may already be verified.</p>}{emailRequested&&<form className="verify-row spaced" onSubmit={async e=>{e.preventDefault();if(await act("check_email_verification",{email:p.contactEmail,code:emailCode},"Email verified.")){setEmailRequested(false);setEmailCode("");}}}><Field label="Email verification code"><input value={emailCode} onChange={e=>setEmailCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" minLength={6} maxLength={8} required/></Field><button className="button primary" disabled={!!busy}>Verify</button></form>}</>}</div>
    <div className="verification-card"><div className="verification-heading"><h3><Phone size={15}/>Mobile phone</h3><Badge tone={p.phoneVerified?"good":"amber"}>{p.phoneVerified?"Verified":"Not verified"}</Badge></div><p>{p.phone||"Save a mobile number in your profile."}</p>{p.phoneVerified?<div className="note-box"><CheckCircle2 size={15}/><span>The verification provider has confirmed this phone number.</span></div>:<><button className="button small" disabled={!!busy||!p.phone||!workspace.services.phoneVerification} onClick={async()=>{if(await act("start_phone_verification",{phone:p.phone},"SMS verification code requested."))setPhoneRequested(true);}}>{busy==="start_phone_verification"?<Spinner/>:<Smartphone size={12}/>}Send SMS code</button>{!workspace.services.phoneVerification&&<p>The workspace’s phone verification provider must be configured before codes can be sent.</p>}{phoneRequested&&<form className="verify-row spaced" onSubmit={async e=>{e.preventDefault();if(await act("check_phone_verification",{phone:p.phone,code:phoneCode},"Phone verified.")){setPhoneRequested(false);setPhoneCode("");}}}><Field label="SMS verification code"><input value={phoneCode} onChange={e=>setPhoneCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" minLength={4} maxLength={10} required/></Field><button className="button primary" disabled={!!busy}>Verify</button></form>}</>}</div>
    <div className="note-box spaced"><Shield size={16}/><span>Verification cannot be checked off manually. Member records and provider confirmations determine your status.</span></div></Panel></div>
  </>;
}

function IntegrationModal({kind,integration,busy,act,close}:{kind:IntegrationKind;integration?:Integration;policy:FeedPolicy;busy:string;act:Act;close:()=>void}) {
  const provider=PROVIDERS.find(p=>p.kind===kind)!;
  const [form,setForm]=useState({endpoint:integration?.endpoint||(kind==="trestle"?"https://api.cotality.com/trestle/odata":""),clientId:integration?.clientId||"",secret:"",enabled:integration?.enabled??true,searchTool:integration?.searchTool||"",detailTool:integration?.detailTool||"",writeTool:"",allowWrites:false});
  const save=async(e:FormEvent)=>{e.preventDefault();if(await act("save_integration",{kind,...form,brokerageShared:false},`${provider.name} settings saved.`))close();};
  return <Modal title={`Connect ${provider.name}`} subtitle={provider.category} onClose={close} wide><form onSubmit={save}><div className="note-box" style={{marginBottom:22}}><LockKeyhole size={16}/><span>{kind==="trestle"?"Enter the client credentials issued for your existing Trestle data connection.":"Use the exact HTTPS MCP endpoint provided by your vendor. The association verifies this provider as part of its governed MLS setup."} Credentials are never returned in a chat response.</span></div><div className="form-grid"><Field label={kind==="trestle"?"TRESTLE_API_URL":"MCP server URL"} full><input type="url" value={form.endpoint} onChange={e=>setForm(f=>({...f,endpoint:e.target.value}))} placeholder="https://provider.example.com/mcp" required/></Field>{kind==="trestle"&&<Field label="TRESTLE_CLIENT_ID" full><input value={form.clientId} onChange={e=>setForm(f=>({...f,clientId:e.target.value}))} placeholder="Trestle client ID" autoComplete="off" required/></Field>}<Field label={kind==="trestle"?"TRESTLE_CLIENT_SECRET":"Bearer token / API credential"} full hint={integration?.secretConfigured?"A credential is already stored. Leave blank to keep it, or enter a replacement.":"Enter the credential supplied by your provider."}><input type="password" value={form.secret} onChange={e=>setForm(f=>({...f,secret:e.target.value}))} placeholder={integration?.secretConfigured?"Stored securely · unchanged":"Enter credential"} autoComplete="new-password" required={kind==="trestle"&&!integration?.secretConfigured}/></Field>{kind==="mls"&&<><Field label="Search tool name" hint="Exact name exposed by the MCP server."><input value={form.searchTool} onChange={e=>setForm(f=>({...f,searchTool:e.target.value}))} placeholder="search_listings" required/></Field><Field label="Listing detail tool name"><input value={form.detailTool} onChange={e=>setForm(f=>({...f,detailTool:e.target.value}))} placeholder="get_listing"/></Field></>}</div><div className="form-divider"/><Toggle title="Enable this connection" description="Use these credentials to verify your member account. Your chosen vendor supplies listing data." on={form.enabled} onChange={enabled=>setForm(f=>({...f,enabled}))}/><div className="modal-actions"><button className="button" type="button" onClick={close}>Cancel</button><button className="button primary" disabled={!!busy} type="submit">{busy==="save_integration"?<Spinner/>:<Check size={14}/>}Save and verify account</button></div></form></Modal>;
}

function ControlsView({workspace,busy,act}:{workspace:Workspace;busy:string;act:Act}) {
  const [scope,setScope]=useState<"association"|"broker">(workspace.permissions.manageAssociation?"association":"broker");
  const [draft,setDraft]=useState({...workspace.policy,allowCrmWrites:workspace.brokerPolicy?.allowCrmWrites!==false,allowDotloopWrites:workspace.brokerPolicy?.allowDotloopWrites!==false});
  const canEdit=workspace.permissions.manageBroker;
  const update=<K extends keyof FeedPolicy>(key:K,value:FeedPolicy[K])=>setDraft(p=>({...p,[key]:value}));
  const submit=async(e:FormEvent)=>{e.preventDefault();await act("save_policy",{scope:"broker",policy:{allowListingSearch:draft.allowListingSearch,allowClientInvites:draft.allowClientInvites,allowCrmWrites:draft.allowCrmWrites,allowDotloopWrites:draft.allowDotloopWrites,maxResults:draft.maxResults,allowedStatuses:draft.allowedStatuses}},"Broker permissions saved.");};
  return <><Heading eyebrow="Governed access" title="Clear rules. Consistent access." subtitle="Association rules come from your published documents. Broker permissions can further restrict approved capabilities."/>
    <div className="tabs"><button className={`tab ${scope==="association"?"active":""}`} onClick={()=>setScope("association")}>Association governance</button><button className={`tab ${scope==="broker"?"active":""}`} onClick={()=>setScope("broker")}>Broker permissions</button></div>
    {scope==="association"?<Panel title={workspace.governance?`Published governance · Version ${workspace.governance.version}`:"Association setup"} subtitle={workspace.governance?"These settings are derived from the governing documents and verified connection.":"Complete the association journey to prepare and publish the governed MLS."} action={<Badge tone={workspace.governance?"good":"amber"}>{workspace.governance?"Published":"In preparation"}</Badge>}>
      <div className="rule-line"><ShieldCheck size={17}/><div><strong>Source</strong>{workspace.associationPolicy.sourceName||"Awaiting authorized provider"}</div></div>
      {workspace.governance&&<><div className="rule-line"><ShieldCheck size={17}/><div><strong>Display disclosure</strong>{workspace.associationPolicy.idxDisclosure}</div></div><div className="rule-line"><ShieldCheck size={17}/><div><strong>Copyright</strong>{workspace.associationPolicy.copyright}</div></div><div className="rule-line"><ShieldCheck size={17}/><div><strong>Release</strong>{workspace.associationPolicy.ruleVersion}</div></div></>}
      <p className="muted small-text spaced">Upload or replace governing documents in the association journey. Configuration, verification, and publication follow from those inputs.</p>
      {workspace.permissions.manageAssociation&&<a href="/association" className="button primary spaced">Open association journey<ArrowRight size={14}/></a>}
    </Panel>:<form onSubmit={submit}><Panel title="Broker restrictions" subtitle="These settings narrow access. They do not approve new vendors or grant MLS rights.">
      {!canEdit&&<div className="note-box"><LockKeyhole size={16}/><span>Your verified broker manages these permissions.</span></div>}
      <Toggle title="Listing search" description="Allow searches through an approved, authorized data connection." on={draft.allowListingSearch} disabled={!canEdit||!workspace.associationPolicy.allowListingSearch} onChange={v=>update("allowListingSearch",v)}/>
      <Toggle title="Client invitations" description="Allow verified agents to invite clients to accept a relationship." on={draft.allowClientInvites} disabled={!canEdit||!workspace.associationPolicy.allowClientInvites} onChange={v=>update("allowClientInvites",v)}/>
      <Toggle title="Approved CRM actions" description="Permit confirmed client actions through association-approved vendors." on={draft.allowCrmWrites} disabled={!canEdit||workspace.associationPolicy.deniedVendorCapabilities?.includes("contact.create")} onChange={v=>update("allowCrmWrites",v)}/>
      <Toggle title="Approved transaction actions" description="Permit confirmed transaction workspace actions through association-approved vendors." on={draft.allowDotloopWrites} disabled={!canEdit||workspace.associationPolicy.deniedVendorCapabilities?.includes("transaction.create")} onChange={v=>update("allowDotloopWrites",v)}/>
      <div className="form-grid spaced"><Field label="Maximum listings per request"><input type="number" min={1} max={workspace.associationPolicy.maxResults} value={draft.maxResults} disabled={!canEdit} onChange={e=>update("maxResults",Number(e.target.value))}/></Field><Field label="Allowed listing statuses"><input value={draft.allowedStatuses.join(", ")} disabled={!canEdit} onChange={e=>update("allowedStatuses",e.target.value.split(",").map(x=>x.trim()))}/></Field></div>
      {canEdit&&<div className="form-actions"><button className="button primary" disabled={!!busy} type="submit">{busy?<Spinner/>:<Check size={14}/>}Save broker permissions</button></div>}
    </Panel></form>}
  </>;
}

function InviteModal({busy,close,prepare}:{busy:string;close:()=>void;prepare:(input:JsonRecord)=>Promise<void>}) {
  const [clientName,setName]=useState("");const [email,setEmail]=useState("");
  return <Modal title="Invite a client" subtitle="A personal connection, accepted by the client." onClose={close}><form onSubmit={async e=>{e.preventDefault();await prepare({email,clientName});}}><div className="form-grid"><Field label="Client name" full><input value={clientName} onChange={e=>setName(e.target.value)} placeholder="Client’s full name" autoComplete="off" maxLength={120} required/></Field><Field label="Client email" full><input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="client@example.com" autoComplete="off" required/></Field></div><div className="note-box spaced"><UserCheck size={17}/><span>Preparing this invitation creates a secure acceptance link and an email draft. It does not send an email or replace an existing agent relationship.</span></div><div className="modal-actions"><button className="button" type="button" onClick={close}>Cancel</button><button className="button primary" disabled={!!busy} type="submit">{busy?<Spinner/>:<Link2 size={14}/>}Prepare invitation</button></div></form></Modal>;
}

function SearchView({workspace,busy,act,result,setResult,navigate}:{workspace:Workspace;busy:string;act:Act;result:SearchResult|null;setResult:(r:SearchResult|null)=>void;navigate:(v:View)=>void}) {
  const [form,setForm]=useState({city:"Las Vegas",postalCode:"",minPrice:"",maxPrice:"",bedrooms:""});
  const submit=async(e:FormEvent)=>{e.preventDefault();const input:JsonRecord={limit:Math.min(workspace.policy.maxResults,12)};for(const [key,value] of Object.entries(form)){if(value.trim())input[key]=["minPrice","maxPrice","bedrooms"].includes(key)?Number(value):value.trim();}setResult(null);const r=await act<SearchResult>("search_listings",input);if(r)setResult(r);};
  return <><Heading eyebrow="Authorized listing feed" title="Find a home. Keep the connection." subtitle="Results come from the connected provider, with source and listing attribution attached."/>
    {workspace.activeAgent&&<div className="identity-strip"><div className="avatar">{initials(workspace.activeAgent.name)}</div><div><h3>Connected to {workspace.activeAgent.name}</h3><p>Your selected agent stays attached to this search.</p></div><Badge tone="good"><UserCheck size={11}/>Agent connected</Badge></div>}
    {!workspace.permissions.search&&<div className="note-box amber" style={{marginBottom:24}}><LockKeyhole size={17}/><div>Search is awaiting the required member or client connection, an authorized provider, and approved feed controls.<br/><button className="link-button" onClick={()=>navigate("integrations")}>Review connections<ArrowRight size={12}/></button></div></div>}
    <Panel title="Search criteria" subtitle="Use property details to narrow your results."><form className="search-bar" onSubmit={submit}><Field label="City"><input value={form.city} onChange={e=>setForm(f=>({...f,city:e.target.value}))} placeholder="Las Vegas"/></Field><Field label="ZIP code"><input value={form.postalCode} onChange={e=>setForm(f=>({...f,postalCode:e.target.value}))} placeholder="89135" inputMode="numeric" pattern="[0-9]{5}" maxLength={5}/></Field><Field label="Minimum price"><input type="number" min={0} value={form.minPrice} onChange={e=>setForm(f=>({...f,minPrice:e.target.value}))} placeholder="No minimum"/></Field><Field label="Maximum price"><input type="number" min={0} value={form.maxPrice} onChange={e=>setForm(f=>({...f,maxPrice:e.target.value}))} placeholder="No maximum"/></Field><Field label="Bedrooms"><select value={form.bedrooms} onChange={e=>setForm(f=>({...f,bedrooms:e.target.value}))}><option value="">Any</option>{[1,2,3,4,5,6].map(n=><option key={n} value={n}>{n}+</option>)}</select></Field><button className="button primary" type="submit" disabled={!workspace.permissions.search||!!busy}>{busy==="search_listings"?<Spinner/>:<Search size={14}/>}Search</button></form></Panel>
    {result&&workspace.permissions.search?<><div className="search-result-note"><span>{result.listings.length} listings · {result.source}</span><span>Retrieved {time(result.asOf)}</span></div>{result.excludedCount>0&&<div className="note-box spaced"><ShieldCheck size={16}/><span>{result.excludedCount} result{result.excludedCount===1?" was":"s were"} excluded because display permission or required attribution was unavailable.</span></div>}{result.listings.length?<div className="listing-grid">{result.listings.map(listing=><ListingCard listing={listing} key={listing.listingKey}/>)}</div>:<div className="panel spaced"><Empty icon={Search} title="No displayable listings matched">Adjust the property criteria or confirm your provider’s coverage. No substitute web results have been added.</Empty></div>}</>:<div className="panel spaced"><Empty icon={House} title="Your authorized search starts here">Connect the listing source and complete the required permissions to view live results. Listings will appear with the originating MLS and listing firm attached.</Empty></div>}
  </>;
}
/* Provider-hosted images keep their licensed original URLs; no image-proxy redistribution. */
/* eslint-disable @next/next/no-img-element */
function ListingCard({listing:l}:{listing:Listing}) {
  const photo=safeUrl(l.photoUrl),icon=safeUrl(l.idxIconUrl),details=safeUrl(l.detailUrl);
  const [asset,setAsset]=useState<{url:string;status:"pending"|"ready"|"error"}>({url:icon||"",status:"pending"});
  const ready=!!icon&&asset.url===icon&&asset.status==="ready";
  const failed=!icon||(asset.url===icon&&asset.status==="error");
  useEffect(()=>{
    if(!icon||(asset.url===icon&&asset.status!=="pending"))return;
    const timeout=setTimeout(()=>setAsset(current=>current.url===icon&&current.status==="ready"?current:{url:icon,status:"error"}),8000);
    return()=>clearTimeout(timeout);
  },[icon,asset.url,asset.status]);
  return <article className="listing-card">
    {!ready&&<div className="empty-state" role="status"><div className="empty-icon">{failed?<Shield size={23}/>:<LoaderCircle size={23} className="spinner"/>}</div><h3>{failed?"Listing withheld":"Checking required attribution"}</h3><p>{failed?"The required IDX source asset could not be loaded. Search again after the source connection is restored.":"The property will appear once its approved IDX source asset has loaded."}</p></div>}
    {ready&&<><div className="listing-photo">{photo?<img src={photo} alt={l.address} loading="lazy" referrerPolicy="no-referrer"/>:<House size={38} strokeWidth={1}/>}</div><div className="listing-content"><div style={{display:"flex",justifyContent:"space-between",gap:10,alignItems:"center"}}><p className="listing-price">{l.price===null?"Price unavailable":new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0}).format(l.price)}</p><Badge tone="good">{l.status}</Badge></div><h3 className="listing-address">{l.address}</h3><div className="listing-specs"><span><BedDouble size={13}/>{l.bedrooms??"—"} beds</span><span><Bath size={13}/>{l.bathrooms??"—"} baths</span><span><Square size={12}/>{l.sqft?.toLocaleString()??"—"} sqft</span></div>{details&&<a className="link-button spaced" href={details} target="_blank" rel="noopener noreferrer">View provider details<ArrowUpRight size={13}/></a>}</div></>}
    <div className="listing-source" hidden={!ready}>
      {icon&&<img src={icon} alt="IDX" loading="eager" referrerPolicy="no-referrer" onLoad={e=>{const valid=e.currentTarget.naturalWidth>0;setAsset(current=>current.url===icon&&current.status==="error"?current:{url:icon,status:valid?"ready":"error"});}} onError={()=>setAsset({url:icon,status:"error"})}/>}
      {ready&&<><div><strong>Listing firm: {l.listingBroker}</strong></div><div>{l.listingAgent}{l.listingAgent&&l.contact?" · ":""}{l.contact}</div><div>Source: {l.sourceName} · Listing {l.listingKey}</div><p>{l.idxDisclosure}</p><p>{l.copyright}</p>{l.lastUpdated&&<p>Listing updated {time(l.lastUpdated)}</p>}</>}
    </div>
  </article>;
}
/* eslint-enable @next/next/no-img-element */
