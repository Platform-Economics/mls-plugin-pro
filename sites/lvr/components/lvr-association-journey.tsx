"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertCircle, ArrowRight, Check, CheckCircle2, ChevronDown, Download, ExternalLink, FileText, FlaskConical, Link2, LoaderCircle, Pause, Play, RefreshCw, ShieldCheck } from "lucide-react";
import AuthNavigationLink from "./auth-navigation-link";
import { PortalRequestError, requestPortal } from "../lib/lvr/governance-client";
import type { AssociationJourneyState } from "../lib/lvr/association-journey-types";
import styles from "./lvr-association-journey.module.css";

const JOURNEY_URL = "/api/lvr/association/journey";
type JourneyAction = "start" | "advance" | "retry" | "pause" | "resume";
type ConnectionNotice = { message: string; error?: boolean; check?: boolean; signIn?: boolean };
const connectionNotices: Record<string, ConnectionNotice> = {
  connected: { message: "Your current association connection and saved progress are shown below." },
  directory_access_required: { message: "Verify the association’s Trestle credentials to continue.", check: true },
  wrong_connection_type: { message: "Connect the association’s own Trestle account in connection settings." },
  platform_connection_required: { message: "Connect the association’s own Trestle account in connection settings." },
  connection_check_required: { message: "Verify the credentials to confirm the account is active.", check: true },
  navigation_required: { message: "Open connection details to configure the association’s Trestle account." },
  access_denied: { message: "Sign in with your Admin account to manage the association connection.", error: true, signIn: true },
  sign_in_required: { message: "Sign in with your LVR Admin account to manage the association connection.", signIn: true },
  cancelled: { message: "Your completed setup steps are saved. Connect the association’s Trestle account when ready." },
  start_failed: { message: "Open connection details to configure the association’s Trestle credentials.", error: true },
  failed: { message: "Open connection details to check the association’s Trestle credentials.", error: true },
  rate_limited: { message: "Wait a moment before checking the connection again.", error: true },
};

/** Reads persisted release state. The server, rather than this tab, owns progression. */
export function useAssociationJourney({ deferAutomation = false }: { deferAutomation?: boolean } = {}) {
  const [state, setState] = useState<AssociationJourneyState | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<JourneyAction | null>(null);
  const [error, setError] = useState("");
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [connectionNotice, setConnectionNotice] = useState<ConnectionNotice | null>(null);
  const [checkingConnection, setCheckingConnection] = useState(false);
  const alive = useRef(true);
  const mutation = useRef(0);
  const activeAction = useRef(false);
  const pendingRead = useRef<Promise<AssociationJourneyState | null> | null>(null);
  const readController = useRef<AbortController | null>(null);
  const actionController = useRef<AbortController | null>(null);
  const automaticStartAttempted = useRef(false);

  const reportError = useCallback((cause: unknown) => {
    setError(cause instanceof Error ? cause.message : "The latest platform status could not be loaded.");
    if (cause instanceof PortalRequestError && cause.status === 401) setNeedsSignIn(true);
  }, []);

  const refresh = useCallback(function readSavedJourney(): Promise<AssociationJourneyState | null> {
    if (!alive.current) return Promise.resolve(null);
    if (pendingRead.current) return pendingRead.current;
    const version = mutation.current;
    const controller = new AbortController();
    readController.current = controller;
    setRefreshing(true);
    const request = requestPortal<AssociationJourneyState>(JOURNEY_URL, { signal: controller.signal }, { timeoutMs: 15_000 })
      .then(next => {
        if (alive.current && !controller.signal.aborted && version === mutation.current) {
          setState(next); setError(""); setNeedsSignIn(false);
        }
        return next;
      })
      .catch(cause => { if (alive.current && !controller.signal.aborted && version === mutation.current) reportError(cause); return null; })
      .finally(() => {
        if (readController.current === controller) { readController.current = null; pendingRead.current = null; }
        if (alive.current && !controller.signal.aborted) { setLoading(false); setRefreshing(false); }
      });
    pendingRead.current = request;
    return request;
  }, [reportError]);

  const act = useCallback(async (action: JourneyAction): Promise<AssociationJourneyState | null> => {
    if (!alive.current || activeAction.current) return null;
    activeAction.current = true;
    if (action === "start" || action === "retry" || action === "resume") automaticStartAttempted.current = true;
    mutation.current++;
    readController.current?.abort(); readController.current = null; pendingRead.current = null;
    const controller = new AbortController(); actionController.current = controller;
    setBusy(action); setError(""); setRefreshing(false);
    try {
      const next = await requestPortal<AssociationJourneyState>(JOURNEY_URL, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }), signal: controller.signal,
      }, { timeoutMs: 25_000 });
      if (alive.current && !controller.signal.aborted) { mutation.current++; setState(next); setNeedsSignIn(false); }
      return next;
    } catch (cause) {
      if (alive.current && !controller.signal.aborted) {
        reportError(cause);
        // An uncertain mutation is followed only by a status read, never a duplicate write.
        await refresh();
      }
      return null;
    } finally {
      activeAction.current = false;
      if (actionController.current === controller) actionController.current = null;
      if (alive.current) { setBusy(null); setLoading(false); }
    }
  }, [refresh, reportError]);

  const checkConnection = useCallback(async () => {
    if (!alive.current || activeAction.current) return;
    activeAction.current = true;
    mutation.current++;
    readController.current?.abort(); readController.current = null; pendingRead.current = null;
    const controller = new AbortController(); actionController.current = controller;
    setCheckingConnection(true);
    setRefreshing(false);
    try {
      const result = await requestPortal<{ ready?: boolean; accountActive?: boolean }>("/api/lvr/association-connection", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "check_connection" }), signal: controller.signal,
      }, { timeoutMs: 25_000 });
      if (alive.current && !controller.signal.aborted) {
        setConnectionNotice(result.accountActive ? { message: "The association’s credentials work and its account is active. Continue with the next setup task below." } : connectionNotices.directory_access_required);
        await refresh();
      }
    } catch (cause) {
      if (alive.current && !controller.signal.aborted) setConnectionNotice({ message: cause instanceof Error ? cause.message : "The connection could not be verified. Your authorization is saved.", error: true, check: true });
    } finally {
      activeAction.current = false;
      if (actionController.current === controller) actionController.current = null;
      if (alive.current) setCheckingConnection(false);
    }
  }, [refresh]);

  useEffect(() => {
    alive.current = true;
    const url = new URL(window.location.href);
    const outcome = url.searchParams.get("hetibank_oauth");
    if (outcome) {
      setConnectionNotice(connectionNotices[outcome] || null);
      url.searchParams.delete("hetibank_oauth");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
    void refresh();
    const onFocus = () => { if (!activeAction.current) void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => {
      alive.current = false;
      readController.current?.abort(); actionController.current?.abort(); pendingRead.current = null;
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  const journeyStatus = state?.status;
  useEffect(() => {
    if (!journeyStatus || needsSignIn) return;
    const timer = window.setInterval(() => { if (!activeAction.current) void refresh(); }, journeyStatus === "running" ? 5_000 : 20_000);
    return () => window.clearInterval(timer);
  }, [journeyStatus, needsSignIn, refresh]);

  useEffect(() => {
    if (!state?.canStart) { automaticStartAttempted.current = false; return; }
    if (loading || busy || checkingConnection || error || needsSignIn || deferAutomation || journeyStatus === "paused" || automaticStartAttempted.current) return;
    automaticStartAttempted.current = true;
    void act("start");
  }, [state?.canStart, journeyStatus, loading, busy, checkingConnection, error, needsSignIn, deferAutomation, act]);

  useEffect(() => {
    if (journeyStatus !== "running" || loading || busy || checkingConnection || refreshing || error || needsSignIn || deferAutomation) return;
    const timer = window.setTimeout(() => {
      if (!activeAction.current && !pendingRead.current) void act("advance");
    }, 2_500);
    return () => window.clearTimeout(timer);
  }, [journeyStatus, loading, busy, checkingConnection, refreshing, error, needsSignIn, deferAutomation, act]);

  return { state, loading, refreshing, busy, error, needsSignIn, refresh, act, connectionNotice, checkingConnection, checkConnection };
}

function safeHref(value?: string) {
  if (!value) return undefined;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  try { const url = new URL(value); return url.protocol === "https:" ? url.href : undefined; } catch { return undefined; }
}

function formattedDate(value?: string) {
  if (!value) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function Spinner() { return <LoaderCircle size={18} className={styles.spinner} aria-hidden="true"/>; }

type JourneyProps = {
  journey: ReturnType<typeof useAssociationJourney>;
  upload: ReactNode;
  documents: () => void;
  testing: () => void;
  settings: () => void;
};

export default function AssociationJourney({ journey, upload, documents, testing, settings }: JourneyProps) {
  const { state, loading, refreshing, busy, error, refresh, act, connectionNotice, checkingConnection, checkConnection } = journey;
  if (loading && !state) return <div className={styles.loading} role="status"><Spinner/>Loading your platform’s saved progress…</div>;
  if (!state) return <div className={styles.unavailable}><AlertCircle size={28}/><h1>We couldn’t load your platform.</h1><p>{error || "Check the connection and try again. Your saved work is retained."}</p><button type="button" className={styles.button} onClick={() => void refresh()} disabled={refreshing}>{refreshing ? <Spinner/> : <RefreshCw size={16}/>}Check status</button></div>;

  const current = state.stages.find(stage => stage.id === state.currentStage);
  const stepNumber = state.stages.findIndex(stage => stage.id === state.currentStage) + 1;
  const complete = state.stages.filter(stage => stage.status === "complete");
  const issue = state.issues[0];
  const running = state.status === "running";
  const paused = state.status === "paused";
  const published = state.status === "published";
  const blocked = state.status === "blocked";
  const needsDocuments = state.status === "needs_documents" || blocked && issue?.action === "documents";
  const connectionHref = safeHref(issue?.action === "connect" ? issue.href : state.connection.href) || safeHref(state.connection.href);
  const connectUrl = safeHref(state.distribution?.connectUrl);
  const downloadUrl = safeHref(state.distribution?.downloadUrl);
  const mcpUrl = safeHref(state.distribution?.mcpUrl);
  const activity = state.activity;
  const total = typeof activity?.total === "number" && Number.isFinite(activity.total) ? Math.max(0, activity.total) : 0;
  const completed = typeof activity?.completed === "number" && Number.isFinite(activity.completed) ? Math.min(total, Math.max(0, activity.completed)) : 0;
  const connected = state.distribution?.chatgptStatus === "connected";
  const title = published ? connected ? "Your platform is live and connected." : "Your governed MLS is online."
    : paused ? "Your progress is saved."
    : blocked ? issue?.message || "One item needs your attention."
    : state.status === "needs_connection" ? issue?.message || "Authorize your association connection."
    : state.status === "needs_documents" ? "Add the documents that govern your MLS."
    : activity?.label || current?.title || "Preparing your platform";
  const description = published ? `Your governed service${state.activeRelease ? `, version ${state.activeRelease.version},` : ""} has passed the required publication checks.`
    : paused ? "Resume when you’re ready. Completed work stays saved."
    : blocked ? issue?.detail || "The completed steps remain saved. Resolve this item to continue."
    : state.status === "needs_connection" ? issue?.detail || "Your Admin account can authorize the provider connection and continue setup."
    : state.status === "needs_documents" ? "Add your agreements, rules, and display requirements together. Preparation starts automatically once the required inputs are available."
    : activity?.detail || current?.summary || "The platform is checking the next requirement. Saved results will appear here.";

  function issueAction() {
    if (!issue) return null;
    if (issue.action === "documents") return null;
    if (issue.action === "settings") return <button type="button" className={`${styles.button} ${styles.primary}`} onClick={settings}>Open connection settings<ArrowRight size={17}/></button>;
    if (issue.action === "connect" && connectionHref) return <AuthNavigationLink className={`${styles.button} ${styles.primary}`} href={connectionHref}>{state?.connection.actionLabel || "Open provider connection"}</AuthNavigationLink>;
    if (issue.action === "retry" && state?.canRetry) return <button type="button" className={`${styles.button} ${styles.primary}`} disabled={!!busy} onClick={() => void act("retry")}>{busy ? <Spinner/> : <RefreshCw size={17}/>}Retry this step</button>;
    return null;
  }

  return <div className={styles.journey}>
    <div className={styles.intro}>
      <p className={styles.eyebrow}>{published ? "YOUR ASSOCIATION PLATFORM" : state.activeRelease ? "PLATFORM UPDATE" : "YOUR PATH TO LAUNCH"}</p>
      <h1>{published ? <>Your MLS.<br/><span>{connected ? "Connected to your buyers." : "Governed. Published. Ready."}</span></> : <>Your data.<br/><span>Your standards. Your experience.</span></>}</h1>
      <p>{published ? "Your governed service is published. Manage the experience and see the evidence behind every release." : "Connect your provider and add your governing documents. We prepare, verify, and publish the platform from there."}</p>
    </div>

    {state.connection.testingMode && <div className={styles.connectionNotice} role="status"><ShieldCheck size={19}/><div><strong>Las Vegas testing mode</strong><p>The association connection test is skipped. Continue with the existing approved feed and membership directory.</p><a href="/association?tab=vendors">Configure the association feed</a></div></div>}
    <ol className={styles.stageRail} aria-label="Association launch progress">{state.stages.map((stage, index) => <li key={stage.id} className={`${styles.stage} ${stage.status === "complete" ? styles.complete : stage.id === state.currentStage ? styles.current : styles.pending}`} aria-current={stage.id === state.currentStage ? "step" : undefined}>
      <span className={styles.stepNumber}>{stage.status === "complete" ? <Check size={15}/> : String(index + 1).padStart(2, "0")}</span>
      <div><strong>{stage.title}</strong><span>{stage.status === "complete" ? "Complete" : stage.id === state.currentStage ? running ? "In progress" : paused ? "Paused" : blocked ? "Action needed" : published ? "Ready" : "Your next step" : "Upcoming"}</span></div>
    </li>)}</ol>

    {error && <div className={styles.error} role="alert"><AlertCircle size={18}/><div><strong>The latest status could not be confirmed.</strong><p>{error}</p><button type="button" className={styles.textButton} disabled={refreshing || !!busy} onClick={() => void refresh()}>Check saved status</button></div></div>}
    {connectionNotice && <div className={connectionNotice.error ? styles.error : styles.connectionNotice} role={connectionNotice.error ? "alert" : "status"}><ShieldCheck size={18}/><div><p>{connectionNotice.message}</p>{connectionNotice.check && <button type="button" className={styles.button} disabled={checkingConnection || !!busy} onClick={() => void checkConnection()}>{checkingConnection ? <Spinner/> : <RefreshCw size={16}/>}Verify connection</button>}{connectionNotice.signIn && <AuthNavigationLink className={styles.button} href="/signin-with-chatgpt?return_to=%2Fassociation">Sign in as Admin</AuthNavigationLink>}{connectionNotice.error && <a className={styles.textButton} href="/admin/members">Open connection details</a>}</div></div>}
    {state.activeRelease && !published && <div className={styles.liveReceipt}><ShieldCheck size={17}/><span>Published release <strong>v{state.activeRelease.version}</strong><span> · {formattedDate(state.activeRelease.publishedAt)}</span></span></div>}

    <section className={`${styles.currentCard} ${published ? styles.liveCard : ""}`} aria-label="Current launch step">
      <div className={styles.cardTop}>
        <span className={styles.kicker}>{published ? "PUBLISHED SERVICE" : `STEP ${String(stepNumber || 1).padStart(2, "0")} · ${current?.title || "Platform setup"}`}</span>
        <span className={`${styles.status} ${blocked ? styles.attention : ""}`}>{running ? <Spinner/> : published ? <CheckCircle2 size={15}/> : paused ? <Pause size={14}/> : blocked ? <AlertCircle size={14}/> : null}{published ? "Online" : paused ? "Paused" : blocked ? "Action needed" : running ? "Working" : "Ready when you are"}</span>
      </div>
      <div className={styles.currentCopy} aria-live="polite"><h2>{title}</h2><p>{description}</p></div>
      {state.currentStage === "connect" && state.authorization?.canManageAssociation && <div className={styles.adminAuthorization}><ShieldCheck size={18}/><div><strong>Admin authorization confirmed</strong><p>You can authorize connections and complete association setup. MLS member verification is not required for these Admin actions.</p></div><CheckCircle2 size={18}/></div>}

      {running && total > 0 && <div className={styles.progress}><div><span>{completed} of {total} steps saved</span><span>{Math.round(completed / total * 100)}%</span></div><div className={styles.track} role="progressbar" aria-label="Saved progress in the current stage" aria-valuemin={0} aria-valuemax={total} aria-valuenow={completed}><span style={{ width: `${completed / total * 100}%` }}/></div></div>}
      {running && activity?.durable && <p className={styles.backgroundNote}>Your progress is saved. Preparation continues when you leave this page.</p>}

      {needsDocuments && <div className={styles.uploadArea}>{upload}<button className={styles.textButton} type="button" onClick={documents}><FileText size={15}/>Manage existing documents<ArrowRight size={14}/></button></div>}

      {!needsDocuments && <div className={styles.currentActions}>
        {state.status === "needs_connection" && (connectionHref ? <AuthNavigationLink href={connectionHref} className={`${styles.button} ${styles.primary}`}><Link2 size={17}/>{state.connection.actionLabel || "Authorize connection"}</AuthNavigationLink> : <button type="button" className={`${styles.button} ${styles.primary}`} onClick={settings}>Open connection settings</button>)}
        {blocked && issueAction()}
        {paused && state.canResume && <button type="button" className={`${styles.button} ${styles.primary}`} disabled={!!busy} onClick={() => void act("resume")}>{busy ? <Spinner/> : <Play size={16}/>}Resume setup</button>}
        {running && state.currentStage === "verify" && <button type="button" className={styles.button} onClick={testing}><FlaskConical size={16}/>View test results</button>}
        {published && connectUrl && <a href={connectUrl} className={`${styles.button} ${styles.primary}`} target="_blank" rel="noopener noreferrer">{connected ? "Open in ChatGPT" : "Connect to ChatGPT"}<ExternalLink size={16}/></a>}
        {published && downloadUrl && <a href={downloadUrl} className={`${styles.button} ${!connectUrl ? styles.primary : ""}`} download><Download size={16}/>{state.distribution?.packageStatus === "ready" ? "Download release package" : "Download connection package"}</a>}
        {running && state.canPause && <button type="button" className={styles.textButton} disabled={!!busy} onClick={() => void act("pause")}>{busy === "pause" ? <Spinner/> : <Pause size={14}/>}Pause</button>}
      </div>}

      {state.checks && (state.currentStage === "verify" || published) && <div className={styles.checkSummary}><span><CheckCircle2 size={16}/><strong>{state.checks.passed}</strong> passed</span>{state.checks.failed > 0 && <span className={styles.failed}><AlertCircle size={16}/><strong>{state.checks.failed}</strong> need attention</span>}{state.checks.pending > 0 && <span><strong>{state.checks.pending}</strong> remaining</span>}<button className={styles.textButton} type="button" onClick={testing}>View evidence<ArrowRight size={14}/></button></div>}

      {state.issues.length > 1 && <details className={styles.otherIssues}><summary>{state.issues.length - 1} more {state.issues.length === 2 ? "item" : "items"} to resolve<ChevronDown size={15}/></summary><ul>{state.issues.slice(1).map(item => <li key={item.code}><strong>{item.message}</strong>{item.detail && <p>{item.detail}</p>}</li>)}</ul></details>}

      {published && mcpUrl && <div className={styles.endpoint}><label htmlFor="association-mcp-endpoint"><Link2 size={16}/>Connection endpoint</label><input id="association-mcp-endpoint" readOnly value={mcpUrl} onFocus={event => event.currentTarget.select()}/><p>Use this endpoint with the connection instructions in your package.</p></div>}
      {published && <div className={styles.distribution}>
        <div><Link2 size={17}/><div><strong>ChatGPT connection</strong><span>{connected ? "Connected" : state.distribution?.chatgptStatus === "ready" ? "Ready to connect" : mcpUrl ? "Endpoint available · connection not confirmed" : "Connection details are not yet available"}</span></div></div>
        <div><Download size={17}/><div><strong>Release package</strong><span>{state.distribution?.packageStatus === "ready" ? "Ready to download" : downloadUrl ? "Connection package available · submission details required" : state.distribution?.packageStatus === "blocked" ? "A required package item is missing" : "Package preparation pending"}</span></div></div>
        <div><ExternalLink size={17}/><div><strong>Public marketplace</strong><span>{state.distribution?.marketplaceStatus || "Not submitted"}</span></div></div>
      </div>}

      <div className={styles.statusFooter}><span>{refreshing ? "Checking saved progress…" : state.updatedAt ? `Last updated ${formattedDate(state.updatedAt)}` : "Saved progress"}</span><button type="button" className={styles.textButton} onClick={() => void refresh()} disabled={refreshing || !!busy} aria-label="Refresh platform status">{refreshing ? <Spinner/> : <RefreshCw size={14}/>}Refresh</button></div>
    </section>

    {complete.length > 0 && <details className={styles.receipts}><summary><CheckCircle2 size={18}/><span>{complete.length} {complete.length === 1 ? "step" : "steps"} completed</span><span className={styles.receiptHint}>View results</span><ChevronDown size={16}/></summary><div>{complete.map(stage => <article key={stage.id}><Check size={17}/><div><h3>{stage.title}</h3>{stage.summary && <p>{stage.summary}</p>}{stage.completedAt && <small>{formattedDate(stage.completedAt)}</small>}</div></article>)}</div></details>}
    <div className={styles.secondaryLinks}><button type="button" onClick={documents}><FileText size={16}/>Documents</button><button type="button" onClick={testing}><FlaskConical size={16}/>Experience & benchmarks</button><button type="button" onClick={settings}>Connection settings<ArrowRight size={14}/></button></div>
  </div>;
}
