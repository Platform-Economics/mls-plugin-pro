"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, BadgeCheck, Building2, CheckCircle2, ChevronLeft, ChevronRight, Database, LoaderCircle, LockKeyhole, RefreshCw, Search, ShieldCheck, Unplug, Users, X } from "lucide-react";
import { subscribeWorkspaceResume } from "@/lib/lvr/dashboard-lifecycle";
import AuthNavigationLink from "./auth-navigation-link";

type DirectoryResource = "members" | "offices";
type Connection = {
  connected: boolean;
  accountActive?: boolean;
  testingMode?: boolean;
  connectionTestSkipped?: boolean;
  canQueryDirectory?: boolean;
  directorySource?: "trestle" | "marketplace" | null;
  clientId?: string;
  secretConfigured?: boolean;
  ready?: boolean;
  status: string;
  endpoint: string;
  legacyConnection?: boolean;
  accountLabel?: string;
  message?: string;
  capabilities?: { members: boolean | null; offices: boolean | null; properties?: boolean | null };
  connectedAt?: string;
  lastCheckedAt?: string;
};
type MemberRecord = {
  key: string;
  memberId: string;
  displayName: string;
  email?: string | null;
  phone?: string | null;
  licenseNumber?: string | null;
  officeKey?: string | null;
  officeName?: string | null;
  memberType?: string | null;
  status?: string | null;
  sourceUpdatedAt?: string | null;
  sourceSyncedAt?: string | null;
};
type OfficeRecord = {
  key: string;
  officeId: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  city?: string | null;
  status?: string | null;
  memberCount?: number | null;
  designatedBrokers?: Array<string | { name?: string; displayName?: string; memberId?: string }> | null;
  sourceUpdatedAt?: string | null;
  sourceSyncedAt?: string | null;
};
type DirectoryPage = {
  items: Array<MemberRecord | OfficeRecord>;
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  retrievedAt?: string;
  source: string;
};
type ApiEnvelope<T> = { ok: boolean; data?: T; error?: { code?: string; message?: string } };
type DisplayPage = DirectoryPage & { resource: DirectoryResource; query: string };

class DirectoryError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}

async function request<T>(action?: string, input?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/lvr/association-connection", {
    method: action ? "POST" : "GET",
    cache: "no-store",
    credentials: "same-origin",
    ...(action ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...(input ? { input } : {}) }) } : {}),
    signal,
  });
  let result: ApiEnvelope<T>;
  try { result = await response.json() as ApiEnvelope<T>; }
  catch { throw new DirectoryError("The directory could not be reached. Please try again.", "invalid_response", response.status); }
  if (!response.ok || result.ok !== true || result.data === undefined) {
    throw new DirectoryError(result.error?.message || "The directory request could not be completed.", result.error?.code || "request_failed", response.status);
  }
  return result.data;
}

function errorMessage(error: unknown) { return error instanceof Error ? error.message : "The directory could not be reached. Please try again."; }
function sourceDate(value?: string | null) {
  if (!value) return "Not supplied";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not supplied" : date.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}
function friendlyLabel(value?: string | null) { return value ? value.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ") : "Not supplied"; }
function Status({ value }: { value?: string | null }) {
  const active = value?.toLowerCase() === "active";
  return <span className={`badge ${active ? "good" : "neutral"}`}>{friendlyLabel(value)}</span>;
}
function RecordDetails({ record }: { record: MemberRecord | OfficeRecord }) {
  const office = "officeId" in record;
  return <details className="directory-record-details"><summary>Source details</summary><dl>
    <div><dt>{office ? "Office key" : "Member key"}</dt><dd>{record.key || "Not supplied"}</dd></div>
    {!office && <div><dt>Office key</dt><dd>{record.officeKey || "Not supplied"}</dd></div>}
    <div><dt>Phone</dt><dd>{record.phone || "Not supplied"}</dd></div>
    <div><dt>Source updated</dt><dd>{sourceDate(record.sourceUpdatedAt)}</dd></div>
    <div><dt>Source synced</dt><dd>{sourceDate(record.sourceSyncedAt)}</dd></div>
  </dl></details>;
}

export default function LvrMemberDirectory() {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [oauthNotice, setOauthNotice] = useState<{ message: string; error?: boolean; signIn?: boolean } | null>(null);
  const [adminAuthorized, setAdminAuthorized] = useState(false);
  const [checking, setChecking] = useState(true);
  const [connectionError, setConnectionError] = useState("");
  const [action, setAction] = useState<"" | "disconnect" | "save">("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [apiUrl, setApiUrl] = useState("https://api.cotality.com/trestle/odata");
  const [editingConnection, setEditingConnection] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [resource, setResource] = useState<DirectoryResource>("members");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<DisplayPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState("");
  const [signInRequired, setSignInRequired] = useState(false);
  const connectionGeneration = useRef(0);
  const readGeneration = useRef(0);
  const resumeAllowed = useRef(false);
  const limit = 25;
  const resourceVerified = connection?.connected === true && connection?.capabilities?.[resource] === true || connection?.testingMode === true && connection?.canQueryDirectory === true;

  const handleAccessError = useCallback((error: unknown) => {
    if (!(error instanceof DirectoryError)) return;
    const code = error.code.toLowerCase();
    if (error.status === 401 && code === "sign_in_required") {
      setSignInRequired(true);
      setAdminAuthorized(false);
      setPage(null);
    }
    if (error.status === 403 && code === "forbidden") setAdminAuthorized(false);
    if (/reauthentication_required|trestle_auth|association_not_connected|provider_auth_failed/.test(code)) {
      setConnection(current => ({ ...(current || { endpoint: "https://api.cotality.com/trestle/odata" }), connected: false, accountActive: false, ready: false, status: "reauthentication_required", message: error.message }));
      setPage(null);
    }
  }, []);

  const checkConnection = useCallback(async (signal?: AbortSignal, verify = false) => {
    const generation = ++connectionGeneration.current;
    setChecking(true);
    setConnectionError("");
    try {
      const result = await request<Connection>(verify ? "check_connection" : undefined, undefined, signal);
      if (signal?.aborted || generation !== connectionGeneration.current) return;
      setConnection(result);
      setAdminAuthorized(true);
      setSignInRequired(false);
      if (!result.connected) setPage(null);
    } catch (error) {
      if (signal?.aborted || generation !== connectionGeneration.current) return;
      setConnectionError(errorMessage(error));
      handleAccessError(error);
    } finally { if (!signal?.aborted && generation === connectionGeneration.current) setChecking(false); }
  }, [handleAccessError]);

  useEffect(() => {
    const url = new URL(window.location.href);
    const outcome = url.searchParams.get("hetibank_oauth");
    if (outcome !== null) {
      if (["connected", "connection_check_required", "directory_access_required", "navigation_required", "wrong_connection_type", "platform_connection_required", "cancelled", "failed", "start_failed"].includes(outcome)) setOauthNotice({ message: "Use the association’s own Trestle credentials below to validate its active connection." });
      if (outcome === "sign_in_required") setOauthNotice({ message: "Sign in to LVR to connect the association.", signIn: true });
      if (outcome === "rate_limited") setOauthNotice({ message: "Too many connection attempts. Wait a moment, then try again.", error: true });
      if (outcome === "access_denied") setOauthNotice({ message: "This LVR login is not authorized to manage association settings. Sign in with the administrator account.", error: true, signIn: true });
      url.searchParams.delete("hetibank_oauth");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
    const controller = new AbortController();
    void checkConnection(controller.signal);
    return () => { controller.abort(); connectionGeneration.current++; readGeneration.current++; };
  }, [checkConnection]);

  useEffect(() => {
    if (!editingConnection) {
      setClientId(connection?.clientId || "");
      setApiUrl(connection?.endpoint || "https://api.cotality.com/trestle/odata");
    }
  }, [connection?.clientId, connection?.endpoint, editingConnection]);

  resumeAllowed.current = !checking && !action && !confirmDisconnect;
  useEffect(() => subscribeWorkspaceResume({
    windowTarget: window,
    documentTarget: document,
    onRefresh: checkConnection,
    canRefresh: () => resumeAllowed.current && !document.activeElement?.matches("input,textarea,select,[contenteditable=true]"),
  }), [checkConnection]);

  useEffect(() => {
    if (!resourceVerified || signInRequired) { setLoading(false); return; }
    const controller = new AbortController();
    const generation = ++readGeneration.current;
    setLoading(true);
    setReadError("");
    void request<DirectoryPage>(resource === "members" ? "search_members" : "search_offices", { ...(appliedQuery ? { q: appliedQuery } : {}), offset, limit }, controller.signal)
      .then(result => {
        if (controller.signal.aborted || generation !== readGeneration.current) return;
        if (!Array.isArray(result.items) || !Number.isSafeInteger(result.total) || result.total < 0 || !Number.isSafeInteger(result.offset) || result.offset < 0) throw new Error("The source returned an incomplete directory response. Please refresh.");
        setPage({ ...result, resource, query: appliedQuery });
      })
      .catch(error => {
        if (controller.signal.aborted || generation !== readGeneration.current) return;
        setReadError(errorMessage(error));
        handleAccessError(error);
      })
      .finally(() => { if (!controller.signal.aborted && generation === readGeneration.current) setLoading(false); });
    return () => { controller.abort(); readGeneration.current++; };
  }, [resourceVerified, resource, appliedQuery, offset, revision, signInRequired, handleAccessError]);

  async function disconnect() {
    if (action) return;
    setAction("disconnect"); setConnectionError("");
    try {
      const result = await request<Connection>("disconnect");
      readGeneration.current++;
      setConnection(result); setPage(null); setReadError(""); setConfirmDisconnect(false);
    } catch (error) { setConnectionError(errorMessage(error)); handleAccessError(error); }
    finally { setAction(""); }
  }

  async function saveConnection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (action || !adminAuthorized || !clientId.trim() || !apiUrl.trim() || (!clientSecret && !connection?.secretConfigured)) return;
    setAction("save"); setConnectionError("");
    try {
      const result = await request<Connection>("save_connection", { clientId: clientId.trim(), clientSecret, apiUrl: apiUrl.trim() });
      setConnection(result); setClientSecret(""); setEditingConnection(false); setOauthNotice(null);
      setPage(null); setReadError(""); setRevision(value => value + 1);
    } catch (error) { setConnectionError(errorMessage(error)); handleAccessError(error); }
    finally { setAction(""); }
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = query.trim();
    if (next.length === 1) { setReadError("Enter at least two characters, or clear the search to view all records."); return; }
    setAppliedQuery(next); setOffset(0); setRevision(value => value + 1);
  }

  function switchResource(next: DirectoryResource) {
    setResource(next); setQuery(""); setAppliedQuery(""); setOffset(0); setPage(null); setReadError("");
  }

  const visiblePage = page?.resource === resource ? page : null;
  const stale = !!visiblePage && (!!readError || loading || visiblePage.query !== appliedQuery || visiblePage.offset !== offset);
  const connected = connection?.connected === true;
  const unauthorizedResource = connection?.directorySource !== "marketplace" && connection?.capabilities?.[resource] === false;
  const accountActive = connection?.accountActive === true;
  const testSkipped = connection?.testingMode === true && connection?.connectionTestSkipped === true;
  const readyToContinue = adminAuthorized && (accountActive || testSkipped) && !checking && !action && !connectionError;
  const showConnectionForm = adminAuthorized && !signInRequired && ((!connected && !testSkipped) || editingConnection);

  return <div className="member-directory">
    <div className="page-heading"><div><div className="eyebrow">Association connection</div><h1>Your members. Your source.</h1><p className="page-subtitle">Validate the association’s Trestle account and view the directory resources it authorizes.</p></div><span className="badge neutral"><LockKeyhole size={13}/>Read only</span></div>

    {oauthNotice && <div className={`note-box directory-oauth-notice ${oauthNotice.error ? "amber" : ""}`} role={oauthNotice.error ? "alert" : "status"}><div><p>{oauthNotice.message}</p>{oauthNotice.signIn && <AuthNavigationLink className="button small spaced" href="/signin-with-chatgpt?return_to=%2Fadmin%2Fmembers">Sign in to LVR<ArrowRight size={13}/></AuthNavigationLink>}</div><button className="icon-button" type="button" aria-label="Dismiss connection notice" onClick={() => setOauthNotice(null)}><X size={16}/></button></div>}
    <section className="panel directory-connection" aria-busy={checking || action === "save"}>
      <div className="panel-body">
        <div className="directory-connection-title"><div className="directory-source-icon"><Database size={25} strokeWidth={1.6}/></div><div><h2>Association Trestle connection</h2><p>Account status and authorized resources</p></div><span className={`badge ${accountActive ? "good" : "neutral"}`}>{checking ? <><LoaderCircle size={12} className="spinner"/>Checking</> : accountActive ? <><CheckCircle2 size={12}/>Account active</> : testSkipped ? "Test skipped" : connected ? "Verification needed" : "Setup required"}</span></div>
        {adminAuthorized && !signInRequired && <div className="note-box" role="status"><ShieldCheck size={18}/><div><strong>Administrator access confirmed</strong><p>Your Admin account is authorized to connect the association. Agent membership verification is not required for this setup step.</p></div></div>}
        {testSkipped && <div className="note-box" role="status"><ShieldCheck size={18}/><div><strong>Las Vegas testing mode · Connection test skipped</strong><p>Continue setup and connect the existing feed from <a href="/association?tab=vendors">Approved vendors</a>. Member registration uses the real membership records returned by that connection.</p></div></div>}
        <div className="directory-connection-body"><div><p>{accountActive ? "Trestle accepted the association’s credentials. Your account is active." : testSkipped ? "Las Vegas testing mode is enabled. You can continue with the existing approved feed." : "Enter the credentials issued to your association."}</p><small>{accountActive ? "You can continue setup. Resource availability is shown separately below." : "Save and verify checks the credentials directly with Trestle."}</small>{connection?.message && <p className="directory-status-message">{connection.message}</p>}</div><div className="directory-connection-actions">
          {signInRequired ? <AuthNavigationLink className="button primary" href="/signin-with-chatgpt?return_to=%2Fadmin%2Fmembers">Sign in to LVR<ArrowRight size={14}/></AuthNavigationLink> : connected || testSkipped ? <>
            {readyToContinue && <AuthNavigationLink className="button primary" href="/association">Continue association setup<ArrowRight size={14}/></AuthNavigationLink>}
            <button className={`button ${!readyToContinue ? "primary" : ""}`} type="button" disabled={!!action || checking || !connection?.secretConfigured} onClick={() => void checkConnection(undefined, true)}><RefreshCw size={14} className={checking ? "spinner" : ""}/>Check connection</button>
            <button className="button ghost" type="button" disabled={!!action || checking} onClick={() => setEditingConnection(value => !value)}>{connected ? "Edit credentials" : "Configure Trestle credentials"}</button>
            {connected && <button className="button ghost" type="button" disabled={!!action || checking} onClick={() => setConfirmDisconnect(true)}><Unplug size={14}/>Disconnect</button>}
          </> : null}
        </div></div>
        {showConnectionForm && <form className="directory-platform-form" onSubmit={saveConnection}>
          <div className="field"><label htmlFor="trestle-client-id">TRESTLE_CLIENT_ID</label><input id="trestle-client-id" name="trestle-client-id" autoComplete="off" spellCheck={false} value={clientId} maxLength={300} required disabled={!!action || checking} onChange={event => setClientId(event.target.value)}/></div>
          <div className="field"><label htmlFor="trestle-client-secret">TRESTLE_CLIENT_SECRET</label><input id="trestle-client-secret" name="trestle-client-secret" type="password" autoComplete="new-password" spellCheck={false} value={clientSecret} maxLength={12000} required={!connection?.secretConfigured} disabled={!!action || checking} onChange={event => setClientSecret(event.target.value)}/><small>{connection?.secretConfigured ? "Leave blank to keep the saved secret for this client and endpoint." : "Enter the client secret issued with this Trestle connection."}</small></div>
          <div className="field"><label htmlFor="trestle-api-url">TRESTLE_API_URL</label><input id="trestle-api-url" name="trestle-api-url" type="url" autoComplete="off" spellCheck={false} value={apiUrl} maxLength={2000} required disabled={!!action || checking} onChange={event => setApiUrl(event.target.value)}/></div>
          <div className="directory-connection-actions"><button type="submit" className="button primary" disabled={!!action || checking || !clientId.trim() || !apiUrl.trim() || (!clientSecret && !connection?.secretConfigured)}>{action === "save" ? <LoaderCircle size={14} className="spinner"/> : <ShieldCheck size={14}/>}Save and verify connection</button></div>
          <p className="page-subtitle">The secret is encrypted for this association. Agents configure their own credentials and choose an approved MLS vendor from their dashboard.</p>
        </form>}
        {connected && <div className="form-grid" aria-label="Association access checks">{([['members','Member resource'],['offices','Office resource'],['properties','Property resource']] as const).map(([key,label]) => <div key={key}><p className="eyebrow">{label}</p><span className={`badge ${connection?.capabilities?.[key] === true ? "good" : connection?.capabilities?.[key] === false ? "amber" : "neutral"}`}>{connection?.capabilities?.[key] === true ? <><CheckCircle2 size={13}/>Live read verified</> : connection?.capabilities?.[key] === false ? "Access not verified" : "Not checked"}</span></div>)}</div>}
        {connectionError && <div className="inline-error" role="alert"><p>{connectionError}</p>{!connected && <button type="button" className="button small" disabled={checking || !!action} onClick={() => void checkConnection()}><RefreshCw size={12}/>Check saved status</button>}</div>}
        {confirmDisconnect && <div className="note-box amber directory-disconnect" role="alert"><div><strong>Disconnect the association’s Trestle account?</strong><p>Association directory reads will pause until credentials are connected again.</p></div><div className="copy-row"><button className="button small" type="button" disabled={!!action} onClick={() => void disconnect()}>{action === "disconnect" && <LoaderCircle size={12} className="spinner"/>}Disconnect</button><button className="button small ghost" type="button" disabled={!!action} onClick={() => setConfirmDisconnect(false)}>Cancel</button></div></div>}
      </div>
    </section>

    {(connected || testSkipped) && <section className="panel directory-results">
      <div className="panel-body directory-toolbar">
        <div className="directory-toolbar-top"><div className="tabs" role="group" aria-label="Directory record type"><button className={`tab ${resource === "members" ? "active" : ""}`} type="button" aria-pressed={resource === "members"} onClick={() => switchResource("members")}><Users size={16}/>Members</button><button className={`tab ${resource === "offices" ? "active" : ""}`} type="button" aria-pressed={resource === "offices"} onClick={() => switchResource("offices")}><Building2 size={16}/>Offices</button></div><button className="button small" type="button" disabled={loading || !!action || !resourceVerified} onClick={() => setRevision(value => value + 1)}><RefreshCw size={13} className={loading ? "spinner" : ""}/>Refresh</button></div>
        <form onSubmit={search} className="directory-search"><div className="field"><label htmlFor="directory-query">{resource === "members" ? "Search members by name" : "Search offices by name"}</label><div className="directory-search-input"><Search size={17}/><input id="directory-query" type="search" placeholder={resource === "members" ? "Enter a member name" : "Enter an office name"} value={query} maxLength={100} disabled={!resourceVerified} onChange={event => setQuery(event.target.value)}/></div></div><button className="button primary" type="submit" disabled={loading || !resourceVerified || query.trim().length === 1}>Search<ArrowRight size={14}/></button>{appliedQuery && <button className="button ghost" type="button" disabled={loading} onClick={() => { setQuery(""); setAppliedQuery(""); setOffset(0); }}>Clear</button>}</form>
      </div>
      {readError && <div className="directory-read-error note-box amber" role="alert"><div><strong>{readError}</strong>{visiblePage && <p>Previous results remain below. Refresh to check the source again.</p>}</div></div>}
      {!resourceVerified && !unauthorizedResource && !readError && <div className="directory-read-error note-box amber"><ShieldCheck size={16}/><span>Select Check connection to verify access before loading {resource}.</span></div>}
      {unauthorizedResource && !readError && <div className="directory-read-error note-box amber"><LockKeyhole size={16}/><span>This Trestle connection has not verified access to {resource}. The account’s active status is shown above.</span></div>}
      <div aria-busy={loading} aria-live="polite">
        {loading && !visiblePage ? <div className="empty-state"><LoaderCircle size={25} className="spinner"/><h3>Loading {resource}…</h3><p>Retrieving records from the association’s Trestle connection.</p></div> : visiblePage?.items.length ? <>
          <div className="directory-result-summary"><span>{visiblePage.total.toLocaleString()} {resource}{visiblePage.query ? ` matching “${visiblePage.query}”` : ""}</span>{stale && <span className="badge amber">{loading ? "Refreshing" : "Previous results"}</span>}</div>
          <div className={`table-wrap ${stale ? "directory-stale" : ""}`}><table className="data-table directory-table"><thead>{resource === "members" ? <tr><th>Member</th><th>MLS ID / License</th><th>Office</th><th>Member type / Status</th></tr> : <tr><th>Office</th><th>MLS ID / Location</th><th>Members / Brokers</th><th>Status</th></tr>}</thead><tbody>{resource === "members" ? (visiblePage.items as MemberRecord[]).map((member, index) => <tr key={member.key || `${member.memberId}-${index}`}><td><span className="primary-cell">{member.displayName || "Name not supplied"}</span><span className="secondary-cell">{member.email || "Email not supplied"}</span><RecordDetails record={member}/></td><td><span className="primary-cell">{member.memberId || "Not supplied"}</span><span className="secondary-cell">{member.licenseNumber || "License not supplied"}</span></td><td>{member.officeName || member.officeKey || "Not supplied"}</td><td><span className="directory-member-type">{friendlyLabel(member.memberType)}</span><Status value={member.status}/></td></tr>) : (visiblePage.items as OfficeRecord[]).map((office, index) => <tr key={office.key || `${office.officeId}-${index}`}><td><span className="primary-cell">{office.name || "Name not supplied"}</span><span className="secondary-cell">{office.email || "Email not supplied"}</span><RecordDetails record={office}/></td><td><span className="primary-cell">{office.officeId || "Not supplied"}</span><span className="secondary-cell">{office.city || "Location not supplied"}</span></td><td><span className="primary-cell">{typeof office.memberCount === "number" ? `${office.memberCount.toLocaleString()} members` : "Count not supplied"}</span>{office.designatedBrokers?.length ? office.designatedBrokers.map((broker, brokerIndex) => <span className="secondary-cell" key={brokerIndex}>{typeof broker === "string" ? broker : broker.displayName || broker.name || broker.memberId || "Broker name not supplied"}</span>) : <span className="secondary-cell">Broker not supplied</span>}</td><td><Status value={office.status}/></td></tr>)}</tbody></table></div>
          <div className="directory-pagination"><p>{visiblePage.offset + 1}–{visiblePage.offset + visiblePage.items.length} of {visiblePage.total.toLocaleString()}</p><div><button className="button small" type="button" disabled={loading || stale || visiblePage.offset === 0} onClick={() => setOffset(Math.max(0, visiblePage.offset - limit))}><ChevronLeft size={14}/>Previous</button><button className="button small" type="button" disabled={loading || stale || !visiblePage.hasMore} onClick={() => setOffset(visiblePage.offset + limit)}>Next<ChevronRight size={14}/></button></div></div>
        </> : visiblePage ? <div className="empty-state"><div className="empty-icon">{resource === "members" ? <Users size={23}/> : <Building2 size={23}/>}</div><h3>{visiblePage.query ? "No matching records" : `No ${resource} returned`}</h3><p>{visiblePage.query ? "Try a different name or clear the search." : "Your authorized source returned no records for this view."}</p></div> : !readError && resourceVerified ? <div className="empty-state"><p>Choose a record type to load the directory.</p></div> : null}
      </div>
      <div className="panel-footer directory-source"><span><Database size={13}/>{visiblePage?.source || "Association Trestle API"}</span>{visiblePage?.retrievedAt && <time dateTime={visiblePage.retrievedAt}>Retrieved {sourceDate(visiblePage.retrievedAt)}</time>}</div>
    </section>}
    {!connected && !testSkipped && !checking && !connectionError && <div className="directory-empty"><BadgeCheck size={29} strokeWidth={1.4}/><h2>One directory, from the source.</h2><p>Connect your association’s Trestle account to view the records it authorizes.</p></div>}
  </div>;
}
