"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { AlertCircle, BookOpen, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Download, ExternalLink, FileCheck2, FileText, KeyRound, LoaderCircle, LockKeyhole, Mail, MessageSquare, RefreshCw, Search, Send, ShieldCheck, Upload, Users, X, FlaskConical, PanelsTopLeft, Settings2, Menu, Folder, MoreHorizontal, Trash2, Replace, RotateCcw, Home } from "lucide-react";
import AuthNavigationLink from "./auth-navigation-link";
import styles from "./lvr-association.module.css";
import AssociationVendors from "./lvr-association-vendors";
import LvrMarketplace from './lvr-marketplace';
import AssociationTesting from "./lvr-association-testing";
import AssociationJourney, { useAssociationJourney } from "./lvr-association-journey";
import { requestPortal, PortalRequestError as PortalError, generationIsActive as isGenerationActive, type GovernanceGeneration } from "../lib/lvr/governance-client";

type Tab = "home" | "members" | "documents" | "testing" | "vendors" | "settings";
const NAV = [{ id: "home", label: "Your platform", icon: Home }, { id: "documents", label: "Documents", icon: BookOpen }, { id: "testing", label: "Experience & benchmarks", icon: FlaskConical }, { id: "vendors", label: "Approved Vendors", icon: PanelsTopLeft }, { id: "members", label: "Members", icon: Users }, { id: "settings", label: "Settings", icon: Settings2 }] as const;
type SignupStatus = "signed_up" | "not_signed_up" | "needs_verification";
type Member = {
  key: string; memberId: string; displayName: string; email?: string | null; phone?: string | null;
  licenseNumber?: string | null; officeId?: string | null; officeName?: string | null;
  sourceStatus?: string | null; sourceUpdatedAt?: string | null; sourceSyncedAt?: string | null;
  signupStatus: SignupStatus; signedUpAt?: string | null; eligible: boolean; eligibilityReason?: string;
  canInviteEmail: boolean; canInviteSms: boolean;
};
type MemberState = {
  items: Member[]; total: number; offset: number; limit: number; pageSize: number; hasMore: boolean;
  summary: { totalMembers: number | null; signedUp: number | null; notSignedUp: number | null; needsVerification: number | null; scope: "page" };
  source: { name: string; endpoint: string; retrievedAt?: string | null };
  connection: { connected: boolean; status: string; message?: string };
  delivery: { email: boolean; sms: boolean };
};
type MemberInvitation = { id: string; memberId: string; displayName: string; channel: "email" | "sms"; to: string; subject?: string; text: string; status: string };
type GovernanceDocument = {
  id: string; name: string; title?: string; mimeType: string; status: string; active?: boolean;
  pages?: number; chunks?: number; lineCount?: number; createdAt: string; error?: string;
  sha256: string; deletedAt?: string; deletedBy?: string; replacesId?: string; replacedById?: string; canDelete?: boolean; canReplace?: boolean;
};
type RuleSource = { documentId: string; name: string; page?: number; lineStart?: number; lineEnd?: number; firstLine?: number; lastLine?: number; excerpt?: string; quote?: string };
type GovernanceRule = { id: string; text: string; category?: string; modality?: string; conditions?: string[]; exceptions?: string[]; ambiguities?: string[]; enforcementReason?: string; enforcement: "server" | "renderer" | "instruction" | "unsupported"; sources: RuleSource[] };
type DraftBundle = { id: string; version: number; rules: GovernanceRule[]; expectedActiveVersion: number; manifestHash: string; blockers: string[]; warnings: string[] };
type GenerationReadiness = {
  ready: boolean;
  code: "ready" | "no_active_sources" | "no_indexed_sources" | "source_not_ready" | "too_many_sources" | "missing_model" | "model_attention";
  message: string;
  activeDocumentCount: number;
  indexedDocumentCount: number;
  blockedDocumentCount: number;
};
type GovernanceState = {
  documents: GovernanceDocument[];
  deletedDocuments?: GovernanceDocument[];
  generation: GovernanceGeneration;
  draftBundle?: DraftBundle | null;
  publishedBundle?: { id: string; version: number; publishedAt: string; ruleCount: number; serverRuleCount?: number; instructionRuleCount?: number } | null;
  modelConfig: { configured: boolean; model: string; defaultModel?: string; updatedAt?: string | null };
  generationReadiness?: GenerationReadiness;
  capabilities: { canUpload: boolean; canGenerate: boolean; canPublish: boolean };
  repositorySources?: { available: number; pending: boolean };
  uploadResult?: { id: string; status: string; active: boolean; error?: string };
};
const MEMBERS_URL = "/api/lvr/association/members";
const GOVERNANCE_URL = "/api/lvr/association/governance";
const TERMS_URL = "/api/lvr/governance/terms";
const MAX_DOCUMENT_SELECTION = 50;
const PROCESSING_CONNECTION_ERROR = /OpenAI rejected the saved API key|OpenAI denied access for the saved API key|configured OpenAI model is unavailable|API project has no available quota|stored rule-generation API key is invalid|Choose a valid OpenAI model identifier/i;

function api<T>(url: string, init?: RequestInit, timeoutMs?: number): Promise<T> { return requestPortal<T>(url, init, { timeoutMs }); }
function post<T>(url: string, action: string, input: Record<string, unknown> = {}, options: { signal?: AbortSignal; timeoutMs?: number } = {}) { return api<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, input }), signal: options.signal }, options.timeoutMs); }
function message(error: unknown) { return error instanceof Error ? error.message : "The request could not be completed. Please try again."; }
function date(value?: string | null) { if (!value) return "Not yet"; const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? "Date unavailable" : parsed.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }); }
function count(value: number | null | undefined) { return typeof value === "number" ? value.toLocaleString() : "—"; }
function processingConnectionIssue(state: GovernanceState) {
  const error = state.generation.error || "";
  const changedAfterFailure = !!state.modelConfig.updatedAt && !!state.generation.updatedAt && Date.parse(state.modelConfig.updatedAt) > Date.parse(state.generation.updatedAt);
  if (changedAfterFailure) return "";
  return PROCESSING_CONNECTION_ERROR.test(error) ? error : "";
}
function statusLabel(value: string) { return value.replaceAll("_", " ").replace(/^\w/, s => s.toUpperCase()); }
function Spinner() { return <LoaderCircle className={styles.spinner} size={17} aria-hidden="true"/>; }
function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "amber" | "danger" }) { return <span className={`${styles.badge} ${styles[tone]}`}>{children}</span>; }
function Empty({ title, children, icon: Icon = FileText }: { title: string; children: ReactNode; icon?: typeof FileText }) { return <div className={styles.empty}><Icon size={30} strokeWidth={1.4}/><h3>{title}</h3><p>{children}</p></div>; }
function ErrorNote({ children }: { children: ReactNode }) { return <div className={`${styles.notice} ${styles.error}`} role="alert"><AlertCircle size={18}/><div>{children}</div></div>; }
function documentSource(id: string, format: "source" | "original") { return `${GOVERNANCE_URL}/documents?id=${encodeURIComponent(id)}&format=${format}`; }
const enforcementLabels = { server: "Server control", renderer: "Display requirement", instruction: "AI instruction", unsupported: "Needs implementation" };

export default function LvrAssociation() {
  const [tab, setTab] = useState<Tab>("home");
  const [mobileNav, setMobileNav] = useState(false);
  const [showDocumentUpload, setShowDocumentUpload] = useState(false);
  const [documentQuery, setDocumentQuery] = useState("");
  const [documentFilter, setDocumentFilter] = useState("all");
  const [uploadProgress, setUploadProgress] = useState("");
  const [selectedDocuments, setSelectedDocuments] = useState<string[]>([]);
  const [deleteDocuments, setDeleteDocuments] = useState<GovernanceDocument[] | null>(null);
  const [replacement, setReplacement] = useState<GovernanceDocument | null>(null);
  const [documentActionError, setDocumentActionError] = useState("");
  const [members, setMembers] = useState<MemberState | null>(null);
  const [governance, setGovernance] = useState<GovernanceState | null>(null);
  const [memberLoading, setMemberLoading] = useState(true);
  const [governanceLoading, setGovernanceLoading] = useState(true);
  const [memberError, setMemberError] = useState("");
  const [governanceError, setGovernanceError] = useState("");
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [signupFilter, setSignupFilter] = useState<"all" | SignupStatus>("all");
  const [offset, setOffset] = useState(0);
  const [memberRevision, setMemberRevision] = useState(0);
  const [governanceBusy, setGovernanceBusy] = useState("");
  const journey = useAssociationJourney({ deferAutomation: !!governanceBusy || !!deleteDocuments || !!replacement });
  const refreshJourney = journey.refresh;
  const [retryingDocumentId, setRetryingDocumentId] = useState<string | null>(null);
  const [inviteMember, setInviteMember] = useState<Member | null>(null);
  const [inviteChannel, setInviteChannel] = useState<"email" | "sms">("email");
  const [invitation, setInvitation] = useState<MemberInvitation | null>(null);
  const [inviteError, setInviteError] = useState("");
  const [inviteBusy, setInviteBusy] = useState("");
  const [inviteResult, setInviteResult] = useState("");
  const memberGeneration = useRef(0);
  const governanceGeneration = useRef(0);
  const governanceRefreshGeneration = useRef(0);
  const governanceRevision = useRef(0);
  const governanceOperation = useRef<number | null>(null);
  const statusRequest = useRef<Promise<GovernanceState | null> | null>(null);
  const statusController = useRef<AbortController | null>(null);
  const repositoryImportAttempted = useRef(false);
  const alive = useRef(true);
  const commitGovernance = useCallback((data: GovernanceState) => {
    governanceRevision.current++; setGovernance(data);
    const available = new Set(data.documents.filter(document => document.canDelete !== false && document.status !== "indexing").map(document => document.id));
    setSelectedDocuments(current => current.filter(id => available.has(id)));
  }, []);
  const beginGovernanceOperation = useCallback((action: string) => {
    const token = ++governanceGeneration.current;
    governanceOperation.current = token;
    setGovernanceBusy(action);
    return token;
  }, []);
  const finishGovernanceOperation = useCallback((token: number) => {
    if (governanceOperation.current === token) {
      governanceOperation.current = null;
      if (alive.current) setGovernanceBusy("");
    }
  }, []);

  const recordError = useCallback((error: unknown, setter: (value: string) => void) => {
    setter(message(error));
    if (error instanceof PortalError && error.status === 401 && error.code === "sign_in_required") setNeedsSignIn(true);
  }, []);

  useEffect(() => { alive.current = true; const requested = new URL(window.location.href).searchParams.get("tab"); if (requested === "terms") setTab("settings"); else if (NAV.some(item => item.id === requested)) setTab(requested as Tab); return () => { alive.current = false; statusController.current?.abort(); statusRequest.current = null; }; }, []);
  const switchTab = (next: Tab) => { setTab(next); setMobileNav(false); setNotice(""); const url = new URL(window.location.href); url.searchParams.set("tab", next); window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`); window.scrollTo({ top: 0, behavior: "instant" }); };

  useEffect(() => {
    if (tab !== "members") return;
    const generation = ++memberGeneration.current;
    const controller = new AbortController();
    setMemberLoading(true); setMemberError("");
    const search = new URLSearchParams({ q: appliedQuery, status: signupFilter, offset: String(offset), limit: "25" });
    void api<MemberState>(`${MEMBERS_URL}?${search}`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted && generation === memberGeneration.current) { setMembers(data); setNeedsSignIn(false); } })
      .catch(error => { if (!controller.signal.aborted && generation === memberGeneration.current) { setMembers(null); recordError(error, setMemberError); } })
      .finally(() => { if (!controller.signal.aborted && generation === memberGeneration.current) setMemberLoading(false); });
    return () => controller.abort();
  }, [tab, appliedQuery, signupFilter, offset, memberRevision, recordError]);

  const refreshGovernance = useCallback(function refreshSavedState(options: { background?: boolean; fresh?: boolean } = {}): Promise<GovernanceState | null> {
    if (!alive.current) return Promise.resolve(null);
    if (statusRequest.current) return options.fresh ? statusRequest.current.then(() => refreshSavedState({ ...options, fresh: false })) : statusRequest.current;
    const mutation = governanceGeneration.current;
    const revision = governanceRevision.current;
    const refreshToken = ++governanceRefreshGeneration.current;
    const controller = new AbortController(); statusController.current = controller;
    if (!options.background) { setGovernanceLoading(true); setGovernanceError(""); }
    const request = api<GovernanceState>(GOVERNANCE_URL, { signal: controller.signal }, 12_000)
      .then(data => {
        if (alive.current && refreshToken === governanceRefreshGeneration.current) {
          setNeedsSignIn(false);
          // A GET started before a write or its result must not replace the newer snapshot.
          if (mutation === governanceGeneration.current && revision === governanceRevision.current) { commitGovernance(data); setGovernanceError(""); }
        }
        return data;
      })
      .catch(error => {
        if (alive.current && refreshToken === governanceRefreshGeneration.current) recordError(error, setGovernanceError);
        return null;
      })
      .finally(() => {
        if (refreshToken === governanceRefreshGeneration.current) {
          statusRequest.current = null; statusController.current = null;
          if (alive.current) setGovernanceLoading(false);
        }
      });
    statusRequest.current = request;
    return request;
  }, [recordError, commitGovernance]);
  useEffect(() => { void refreshGovernance(); }, [refreshGovernance]);

  const runGovernance = useCallback(async (action: string, input: Record<string, unknown> = {}, success?: string) => {
    if (governanceOperation.current !== null) return null;
    const generation = beginGovernanceOperation(action); setGovernanceError("");
    try { const data = await post<GovernanceState>(GOVERNANCE_URL, action, input); if (alive.current && generation === governanceGeneration.current) { commitGovernance(data); if (success) setNotice(success); } return data; }
    catch (error) { if (alive.current && generation === governanceGeneration.current) { recordError(error, setGovernanceError); await refreshGovernance({ background: true, fresh: true }); } return null; }
    finally { finishGovernanceOperation(generation); }
  }, [recordError, beginGovernanceOperation, finishGovernanceOperation, commitGovernance, refreshGovernance]);

  const generation = governance?.generation;
  const generationRunning = generation ? isGenerationActive(generation) : false;
  const connectionIssue = governance ? processingConnectionIssue(governance) : "";
  useEffect(() => {
    if (!governance?.repositorySources?.pending || repositoryImportAttempted.current || governanceLoading || governanceBusy || generationRunning || needsSignIn) return;
    repositoryImportAttempted.current = true;
    void runGovernance("import_repository_documents").then(() => refreshJourney());
  }, [governance?.repositorySources?.pending, governanceLoading, governanceBusy, generationRunning, needsSignIn, runGovernance, refreshJourney]);
  useEffect(() => {
    if ((!generationRunning && journey.state?.status !== "running") || needsSignIn) return;
    // Document views follow the server-owned journey; this tab never advances processing jobs.
    const timer = window.setInterval(() => { void refreshGovernance({ background: true }); }, 15_000);
    return () => window.clearInterval(timer);
  }, [generationRunning, journey.state?.status, needsSignIn, refreshGovernance]);
  const journeyStatus = journey.state?.status;
  const journeyStage = journey.state?.currentStage;
  useEffect(() => { if (journeyStatus) void refreshGovernance({ background: true }); }, [journeyStatus, journeyStage, refreshGovernance]);

  async function upload(files: File[]): Promise<File[]> {
    if (governanceOperation.current !== null) return files;
    const token = beginGovernanceOperation("upload"); setGovernanceError(""); setNotice("");
    const failed: File[] = []; const failures: string[] = [];
    let next: GovernanceState | null = null; let indexed = 0;
    try {
      for (const [index, file] of files.entries()) {
        setUploadProgress(`Uploading ${index + 1} of ${files.length}: ${file.name}`);
        const form = new FormData(); form.set("file", file); form.set("title", file.name);
        try {
          next = await api<GovernanceState>(`${GOVERNANCE_URL}/documents`, { method: "POST", body: form }, 45_000);
          if (next.uploadResult?.status === "indexed") indexed++;
          if (alive.current && token === governanceGeneration.current) commitGovernance(next);
        } catch (error) { failed.push(file); failures.push(`${file.name}: ${message(error)}`); if (error instanceof PortalError && error.status === 401) setNeedsSignIn(true); }
      }
      if (alive.current && token === governanceGeneration.current) {
        const saved = files.length - failed.length;
        setNotice(saved ? `${saved} ${saved === 1 ? "file added" : "files added"} to your library. ${indexed} indexed${saved > indexed ? "; review the files that need attention below" : ""}.` : "");
        if (failures.length) setGovernanceError(failures.join(" "));
      }
      if (next && indexed > 0) {
        setUploadProgress("Your files are saved. Updating platform preparation…");
        await journey.act("start");
        if (alive.current && !failed.length) { setShowDocumentUpload(false); switchTab("home"); }
      } else if (next) {
        await journey.refresh();
        if (alive.current && next.documents.some(document => !["indexed", "indexing"].includes(document.status))) switchTab("documents");
      }
      return failed;
    } finally {
      if (alive.current && governanceOperation.current === token) setUploadProgress("");
      finishGovernanceOperation(token);
    }
  }
  async function changeDocument(document: GovernanceDocument, active: boolean) {
    const next = await runGovernance("set_document_active", { id: document.id, active });
    if (next) await journey.act("start");
  }
  async function retryDocument(document: GovernanceDocument) {
    if (governanceBusy || generationRunning) return;
    setRetryingDocumentId(document.id); setNotice("");
    try {
      const next = await runGovernance("retry_document", { id: document.id });
      if (!next || !alive.current) return;
      const retried = next.documents.find(source => source.id === document.id);
      setNotice(retried?.status === "indexed" ? "Document indexed and ready in your library." : "Original file saved. Indexing still needs attention; review its message in the library.");
      if (retried?.status === "indexed") await journey.act("start");
    } finally { if (alive.current) setRetryingDocumentId(null); }
  }
  function requestDelete(documents: GovernanceDocument[]) {
    const candidates = documents.filter(document => document.canDelete !== false && document.status !== "indexing");
    if (!candidates.length || governanceBusy) return;
    setDocumentActionError(""); setDeleteDocuments(candidates);
  }
  function requestReplacement(document: GovernanceDocument) {
    if (governanceBusy || document.canReplace === false || document.status === "indexing") return;
    setDocumentActionError(""); setReplacement(document);
  }
  async function documentAction(action: string, input: Record<string, unknown>) {
    if (governanceOperation.current !== null) return null;
    const token = beginGovernanceOperation(action); setDocumentActionError(""); setGovernanceError(""); setNotice("");
    try {
      const next = await post<GovernanceState>(GOVERNANCE_URL, action, input);
      if (alive.current && token === governanceGeneration.current) commitGovernance(next);
      return next;
    } catch (error) {
      if (alive.current && token === governanceGeneration.current) { recordError(error, setDocumentActionError); await refreshGovernance({ background: true, fresh: true }); }
      return null;
    } finally { finishGovernanceOperation(token); }
  }
  async function confirmDelete() {
    if (!deleteDocuments?.length) return;
    const removed = deleteDocuments;
    const next = await documentAction("delete_documents", { documents: removed.map(document => ({ id: document.id, sha256: document.sha256 })), confirmed: true });
    if (next && alive.current) { setDeleteDocuments(null); setSelectedDocuments(current => current.filter(id => !removed.some(document => document.id === id))); setNotice(`${removed.length === 1 ? "File" : `${removed.length} files`} removed from the library. You can restore ${removed.length === 1 ? "it" : "them"} from Deleted files.`); await journey.refresh(); }
  }
  async function restoreDocument(document: GovernanceDocument) {
    const next = await documentAction("restore_document", { id: document.id, sha256: document.sha256 });
    if (next && alive.current) {
      const restored = next.documents.find(source => source.id === document.id);
      setNotice(restored?.status === "indexed"
        ? `${document.title || document.name} restored as a reference file. Use its options to include it in governance.`
        : `${document.title || document.name} restored to your library. It still needs indexing before it can be used for governance.`);
      await journey.refresh();
    }
  }
  async function replaceDocument(file: File) {
    if (!replacement || governanceOperation.current !== null) return false;
    const original = replacement;
    const token = beginGovernanceOperation("replace_document"); setDocumentActionError(""); setGovernanceError(""); setNotice("");
    const form = new FormData(); form.set("file", file); form.set("title", file.name); form.set("replacesId", original.id); form.set("expectedHash", original.sha256);
    try {
      const next = await api<GovernanceState>(`${GOVERNANCE_URL}/documents`, { method: "POST", body: form }, 45_000);
      if (!alive.current || token !== governanceGeneration.current) return false;
      commitGovernance(next);
      if (next.uploadResult?.status !== "indexed" || next.documents.some(document => document.id === original.id)) {
        setDocumentActionError(next.uploadResult?.error || "The replacement was saved but could not be indexed. The original remains in your library. Choose a readable file or retry indexing the saved replacement.");
        return false;
      }
      setReplacement(null); setSelectedDocuments(current => current.filter(id => id !== original.id));
      setNotice(`${file.name} replaced ${original.title || original.name}. The previous file is available in Deleted files.`);
      await journey.act("start");
      return true;
    } catch (error) {
      if (alive.current && token === governanceGeneration.current) recordError(error, setDocumentActionError);
      return false;
    } finally { finishGovernanceOperation(token); }
  }
  function openInvitation(member: Member) {
    if (!memberConnectionReady) return;
    setInviteMember(member); setInviteChannel(member.canInviteEmail && members?.delivery.email ? "email" : "sms"); setInvitation(null); setInviteError(""); setInviteResult("");
  }
  async function prepareInvitation() {
    if (!inviteMember || inviteBusy || !memberConnectionReady) return;
    setInviteBusy("prepare"); setInviteError("");
    try { const data = await post<{ invitation: MemberInvitation }>(MEMBERS_URL, "prepare_invitation", { memberKey: inviteMember.key, channel: inviteChannel }); setInvitation(data.invitation); }
    catch (error) { recordError(error, setInviteError); }
    finally { setInviteBusy(""); }
  }
  async function sendInvitation() {
    if (!invitation || invitation.status !== "prepared" || inviteBusy || !memberConnectionReady) return;
    setInviteBusy("send"); setInviteError("");
    try { const data = await post<{ status: string; submitted: boolean; message: string }>(MEMBERS_URL, "send_invitation", { invitationId: invitation.id, confirmed: true }); setInviteResult(data.message || (data.submitted ? "Invitation submitted to the delivery provider." : "Delivery status is not confirmed.")); setInvitation(current => current ? { ...current, status: data.status } : current); setMemberRevision(value => value + 1); }
    catch (error) { recordError(error, setInviteError); }
    finally { setInviteBusy(""); }
  }
  const memberConnectionReady = !!members?.connection.connected && !memberLoading && !memberError && !needsSignIn;
  const loadedSummary = memberConnectionReady;
  const summary = members?.summary;
  const sourcePageLimitReached = !!members?.hasMore && members.offset + members.limit > 20_000;

  const libraryDocuments = (governance?.documents || []).filter(document => {
    const matchesQuery = `${document.name} ${document.title || ""}`.toLowerCase().includes(documentQuery.toLowerCase());
    const matchesFolder = documentFilter === "all" || (documentFilter === "governing" ? document.active : documentFilter === "attention" ? !["indexed", "indexing"].includes(document.status) : !document.active && document.status === "indexed");
    return matchesQuery && matchesFolder;
  });
  const selectableDocuments = libraryDocuments.filter(document => document.canDelete !== false && document.status !== "indexing");
  const failedDocuments = (governance?.documents || []).filter(document => !["indexed", "indexing"].includes(document.status) && document.canDelete !== false);
  const selectedRows = (governance?.documents || []).filter(document => selectedDocuments.includes(document.id));
  const allVisibleSelected = selectableDocuments.length > 0 && selectableDocuments.every(document => selectedDocuments.includes(document.id));
  const someVisibleSelected = selectableDocuments.some(document => selectedDocuments.includes(document.id));
  const selectionLimitReached = selectedRows.length >= MAX_DOCUMENT_SELECTION;
  const documentControlsBusy = governanceLoading || !!governanceBusy || needsSignIn;
  const activeNav = NAV.find(item => item.id === tab)!;
  const published = governance?.publishedBundle;
  const draft = governance?.draftBundle;
  const releaseDocuments = journey.state?.activeRelease?.documents || [];
  const includedDocumentCount = (governance?.documents || []).filter(document => releaseDocuments.some(source => source.id === document.id && source.sha256 === document.sha256)).length;
  function documentStatusLabel(document: GovernanceDocument) {
    if (releaseDocuments.some(source => source.id === document.id && source.sha256 === document.sha256)) return `Included in release v${journey.state?.activeRelease?.version}`;
    if (document.status === "indexed") return document.active ? "Indexed" : "Reference file";
    if (document.status === "indexing") return "Indexing";
    return "Action needed";
  }

  return <div className={styles.portal}>
    {mobileNav && <button type="button" aria-label="Close navigation" className={styles.navScrim} onClick={() => setMobileNav(false)}/>}
    <aside className={`${styles.sidebar} ${mobileNav ? styles.sidebarOpen : ""}`}>
      <Link className={styles.brand} href="/"><img className="lvr-brand-logo" src="/lvr-logo.png" width={44} height={44} alt="" /><span>LAS VEGAS<br/>REALTORS</span></Link>
      <p className={styles.navLabel}>ASSOCIATION WORKSPACE</p>
      <nav className={styles.sideNav} aria-label="Association workspace">{NAV.map(item => <button type="button" key={item.id} className={tab === item.id ? styles.activeNav : ""} aria-current={tab === item.id ? "page" : undefined} onClick={() => switchTab(item.id)}><item.icon size={20}/>{item.label}</button>)}</nav>
      <div className={styles.sidebarBottom}><ShieldCheck size={21}/><div><strong>Your data. Your standards.</strong><p>Govern the experience.<br/>See the evidence.</p></div></div>
      <AuthNavigationLink className={styles.adminLink} href="/admin"><Settings2 size={16}/>System administration</AuthNavigationLink>
    </aside>
    <div className={styles.mainShell}>
      <header className={styles.header}><div className={styles.breadcrumb}><button type="button" className={styles.mobileMenu} onClick={() => setMobileNav(true)} aria-label="Open navigation"><Menu size={23}/></button><span>Association</span><span>/</span><strong>{activeNav.label}</strong></div><div className={styles.headerActions}><Badge tone={journey.state?.status === "published" ? "good" : "neutral"}>{journey.state?.status === "published" ? "Platform online" : journey.state?.activeRelease ? `Release v${journey.state.activeRelease.version}` : journey.loading ? "Loading platform" : journey.state?.status === "running" ? "Setup in progress" : "Platform setup"}</Badge><span><LockKeyhole size={15}/>Admin</span></div></header>
      <main className={styles.main}>
      {(needsSignIn || journey.needsSignIn) && <ErrorNote><strong>Your session needs to be renewed.</strong><p>Sign in to continue. Unsaved fields stay in this tab.</p><AuthNavigationLink href="/signin-with-chatgpt?return_to=%2Fassociation" className={styles.button}>Sign in with ChatGPT</AuthNavigationLink></ErrorNote>}
      {notice && <div className={styles.notice} role="status"><CheckCircle2 size={18}/><span>{notice}</span><button type="button" onClick={() => setNotice("")} aria-label="Dismiss notice"><X size={17}/></button></div>}
      {tab === "home" && <section aria-label="Your association platform">{governanceError && <ErrorNote>{governanceError}</ErrorNote>}<AssociationJourney journey={journey} documents={() => switchTab("documents")} testing={() => switchTab("testing")} settings={() => switchTab("settings")} upload={governance ? <UploadPanel inputId="journey-file-input" disabled={!governance.capabilities.canUpload || governanceLoading || !!governanceBusy || generationRunning} busy={governanceBusy === "upload"} progress={uploadProgress} upload={upload}/> : <div className={styles.loading}><Spinner/>Loading document upload…</div>}/></section>}
      <section hidden={tab !== "members"} aria-label="Members">
        <div className={styles.sectionHeading}>
          <div><h2>A clear view of adoption.</h2><p>Connect to your MLS member directory and view verified LVR signup status.</p></div>
          <div className={styles.actions}>
            {memberLoading ? <Badge><Spinner/>Checking connection</Badge> : memberConnectionReady ? <Badge tone="good"><CheckCircle2 size={14}/>Connected</Badge> : members ? <AuthNavigationLink href="/admin/members" className={`${styles.button} ${styles.primary}`}><Users size={16}/>{members.connection.status === "reauthentication_required" ? "Reconnect member directory" : "Connect member directory"}</AuthNavigationLink> : <AuthNavigationLink href="/admin/members" className={styles.button}>Connection settings</AuthNavigationLink>}
            <button className={styles.button} type="button" disabled={memberLoading} onClick={() => setMemberRevision(value => value + 1)}><RefreshCw size={15}/>Refresh</button>
          </div>
        </div>
        <div className={styles.metrics}>
          <Metric label={appliedQuery ? "Matching MLS members" : "MLS members"} value={loadedSummary ? count(summary?.totalMembers) : "—"} note={appliedQuery ? "Matching source records" : "From connected MLS directory"}/>
          <Metric label="Signed up" value={loadedSummary ? count(summary?.signedUp) : "—"} note="On this page"/>
          <Metric label="Not signed up" value={loadedSummary ? count(summary?.notSignedUp) : "—"} note="On this page"/>
          <Metric label="Needs verification" value={loadedSummary ? count(summary?.needsVerification) : "—"} note="On this page"/>
        </div>
        {memberError && <ErrorNote>{memberError}</ErrorNote>}
        {members?.connection.message && !memberError && <ErrorNote>{members.connection.message}</ErrorNote>}
        <div className={styles.card}>
          <form className={styles.searchForm} onSubmit={event => { event.preventDefault(); if (query.trim().length === 1 || !memberConnectionReady) return; setAppliedQuery(query.trim()); setOffset(0); setMemberRevision(value => value + 1); }}>
            <label className={styles.searchField}><span>Member name</span><div><Search size={18}/><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Enter at least two characters" maxLength={80} disabled={!members?.connection.connected}/></div></label>
            <label className={styles.selectField}><span>Status on this page</span><div><select value={signupFilter} disabled={!members?.connection.connected || memberLoading} onChange={event => setSignupFilter(event.target.value as typeof signupFilter)}><option value="all">All members</option><option value="signed_up">Signed up</option><option value="not_signed_up">Not signed up</option><option value="needs_verification">Needs verification</option></select><ChevronDown size={15}/></div></label>
            <button className={styles.button} type="submit" disabled={!memberConnectionReady || query.trim().length === 1}>Search</button>
          </form>
          <div className={styles.sourceBar}><span><DatabaseIcon/> {members?.source.name || "MLS member directory"}</span><span>{memberLoading ? "Reading source connection" : members?.connection.connected ? `Last retrieved: ${date(members.source.retrievedAt)}` : members ? "Member directory not connected" : "Connection status unavailable"}</span></div>
          {memberLoading && !members ? <div className={styles.loading}><Spinner/>Checking the member directory</div> : members?.items.length ? <div className={`${styles.tableWrap} ${memberLoading ? styles.updating : ""}`} aria-busy={memberLoading}>
            <table><thead><tr><th>Member</th><th>Office</th><th>Access</th><th>Invitation</th></tr></thead><tbody>{members.items.map(member => <tr key={member.key}>
              <td><strong>{member.displayName || "Name not supplied"}</strong><span>MLS {member.memberId || "ID not supplied"}{member.licenseNumber ? ` · ${member.licenseNumber}` : ""}</span><span>{member.email || member.phone || "No contact supplied"}</span></td>
              <td><strong>{member.officeName || "Office not supplied"}</strong><span>{member.sourceStatus || "Source status not supplied"}</span></td>
              <td><Badge tone={member.signupStatus === "signed_up" ? "good" : member.signupStatus === "needs_verification" ? "amber" : "neutral"}>{statusLabel(member.signupStatus)}</Badge>{member.signedUpAt && <span>{date(member.signedUpAt)}</span>}</td>
              <td>{member.canInviteEmail || member.canInviteSms ? <button className={styles.button} type="button" disabled={!memberConnectionReady} onClick={() => openInvitation(member)}><Send size={14}/>Invite member</button> : <span>{member.signupStatus === "signed_up" ? "Member is connected" : member.eligibilityReason || "Contact not available"}</span>}</td>
            </tr>)}</tbody></table>
          </div> : <Empty title={members?.connection.connected ? signupFilter !== "all" && members.pageSize > 0 ? "No members with this status on this page." : "No members match this search." : memberError ? "Check your member connection." : "Connect your member directory."} icon={Users}>{members?.connection.connected ? signupFilter !== "all" && members.pageSize > 0 ? "Choose another status or move to the next page of source records." : "Try another member name or clear the search." : <>View member records through your association’s Trestle connection. <AuthNavigationLink href="/admin/members" className={styles.textLink}>Connection settings</AuthNavigationLink></>}</Empty>}
          {members?.connection.connected && members.total > 0 && <div className={styles.pagination}>
            <span>{memberLoading ? "Refreshing results…" : members.pageSize > 0 ? `Source records ${members.offset + 1}–${Math.min(members.offset + members.pageSize, members.total)} of ${count(members.total)}${signupFilter !== "all" ? ` · ${members.items.length} shown` : ""}` : "No source records on this page"}{!memberLoading && sourcePageLimitReached && " · Narrow the name search to view more records."}</span>
            <div><button type="button" className={styles.button} disabled={!memberConnectionReady || members.offset === 0} onClick={() => setOffset(Math.max(0, members.offset - members.limit))}><ChevronLeft size={15}/>Previous</button><button type="button" className={styles.button} disabled={!memberConnectionReady || !members.hasMore || sourcePageLimitReached} onClick={() => setOffset(members.offset + members.limit)}>Next<ChevronRight size={15}/></button></div>
          </div>}
        </div>
        <p className={styles.footnote}>Names, offices, and contact details are read from the connected MLS directory. Signup counts and status filters apply to the current page. <AuthNavigationLink href="/admin/members" className={styles.textLink}>Manage connection</AuthNavigationLink></p>
      </section>
      <section hidden={tab !== "documents"} aria-label="Documents">
        <div className={`${styles.sectionHeading} ${styles.documentHeading}`}><div><p className={styles.eyebrow}>YOUR GOVERNING SOURCES</p><h2>Document library.</h2><p>Manage the source documents for your governed MLS. New or replaced documents continue through the platform journey automatically.</p></div><div className={styles.actions}><button type="button" className={styles.button} onClick={() => switchTab("home")}><Home size={16}/>View platform</button>{!!governance?.documents.length && <button type="button" className={styles.button} onClick={() => setShowDocumentUpload(current => !current)}><Upload size={16}/>{showDocumentUpload ? "Close upload" : "Add documents"}</button>}</div></div>
        {governanceError && !connectionIssue && <ErrorNote>{governanceError}</ErrorNote>}
        {governanceLoading && !governance ? <div className={styles.loading}><Spinner/>Loading your library</div> : !governance ? <Empty title="Your library could not be loaded."><button className={styles.button} type="button" onClick={() => void refreshGovernance()}>Try again</button></Empty> : <>
          {(showDocumentUpload || !governance.documents.length) && <UploadPanel disabled={!governance.capabilities.canUpload || governanceLoading || !!governanceBusy || generationRunning} busy={governanceBusy === "upload"} progress={uploadProgress} upload={upload}/>}
          {journey.state?.status === "running" && <div className={styles.documentActivity} role="status"><Spinner/><span>{journey.state.activity?.label || "Preparing the next platform release"}</span><button type="button" onClick={() => switchTab("home")}>View progress<ChevronRight size={14}/></button></div>}
          <div className={styles.card}>
            <div className={styles.cardHeader}><div><h2><Folder size={21}/>Your files</h2><p>{governance.documents.length} {governance.documents.length === 1 ? "file" : "files"} · {governance.documents.filter(document => document.active).length} selected sources{includedDocumentCount > 0 ? ` · ${includedDocumentCount} in published release` : ""}</p></div><button className={styles.iconButton} type="button" aria-label="Refresh document library" disabled={governanceLoading || !!governanceBusy} onClick={() => void refreshGovernance()}><RefreshCw size={18}/></button></div>
            <div className={styles.libraryToolbar}><div className={styles.folderTabs} role="group" aria-label="Filter document library">{[{id:"all",label:"All files"},{id:"governing",label:"Governing documents"},{id:"attention",label:"Needs attention"},{id:"reference",label:"Reference files"}].map(item => <button type="button" key={item.id} aria-pressed={documentFilter === item.id} onClick={() => setDocumentFilter(item.id)}>{item.label}</button>)}</div><label className={styles.librarySearch}><Search size={17}/><input aria-label="Find a document" value={documentQuery} onChange={event => setDocumentQuery(event.target.value)} placeholder="Find a document"/></label></div>
            <div id="governance-source-documents" tabIndex={-1} className={styles.libraryPath}><Folder size={16}/>Association <ChevronRight size={14}/>Knowledge Base{failedDocuments.length > 1 && !selectedRows.length && <button type="button" className={styles.selectFailed} disabled={documentControlsBusy} onClick={() => {setSelectedDocuments(failedDocuments.slice(0,MAX_DOCUMENT_SELECTION).map(document => document.id));setDocumentFilter("attention");setDocumentQuery("");}}>Select {failedDocuments.length > MAX_DOCUMENT_SELECTION ? `first ${MAX_DOCUMENT_SELECTION}` : failedDocuments.length} failed files</button>}</div>
            {selectedRows.length > 0 && <div className={styles.bulkActions} role="region" aria-label="Selected file actions"><span>{selectedRows.length} {selectedRows.length === 1 ? "file" : "files"} selected{selectionLimitReached ? " · Batch limit reached" : ""}</span><button type="button" className={`${styles.button} ${styles.deleteButton}`} disabled={documentControlsBusy} onClick={() => requestDelete(selectedRows)}><Trash2 size={15}/>Delete selected</button><button type="button" className={styles.clearSelection} disabled={documentControlsBusy} onClick={() => setSelectedDocuments([])}>Clear selection</button></div>}
            {libraryDocuments.length ? <div className={styles.fileTableWrap}><table className={styles.fileTable}><thead><tr><th><label className={styles.selectFileHeader}><SelectionCheckbox checked={allVisibleSelected} mixed={someVisibleSelected && !allVisibleSelected} disabled={documentControlsBusy || !selectableDocuments.length || (selectionLimitReached && !allVisibleSelected)} label={`Select up to ${MAX_DOCUMENT_SELECTION} visible files`} change={checked => setSelectedDocuments(current => checked ? Array.from(new Set([...current,...selectableDocuments.map(document => document.id)])).slice(0,MAX_DOCUMENT_SELECTION) : current.filter(id => !selectableDocuments.some(document => document.id === id)))}/>File name</label></th><th>Status</th><th>Added</th><th><span className={styles.srOnly}>File actions</span></th></tr></thead><tbody>{libraryDocuments.map(document => <tr className={selectedDocuments.includes(document.id) ? styles.selectedFileRow : undefined} id={`governance-source-${document.id}`} tabIndex={-1} key={document.id}>
              <td><div className={styles.fileName}><SelectionCheckbox checked={selectedDocuments.includes(document.id)} disabled={documentControlsBusy || document.canDelete === false || document.status === "indexing" || (selectionLimitReached && !selectedDocuments.includes(document.id))} label={`Select ${document.title || document.name}`} change={checked => setSelectedDocuments(current => checked ? Array.from(new Set([...current,document.id])).slice(0,MAX_DOCUMENT_SELECTION) : current.filter(id => id !== document.id))}/><span className={styles.fileIcon}><FileText size={23}/></span><div><strong>{document.title || document.name}</strong><p>{document.name.toLowerCase().endsWith(".pdf") ? "PDF" : /\.md|\.markdown/i.test(document.name) ? "MARKDOWN" : "TEXT"}{document.pages ? ` · ${document.pages} pages` : ""}{document.lineCount ? ` · ${document.lineCount} indexed lines` : ""}</p>{document.error && <p className={styles.errorText}>{document.error}</p>}</div></div></td>
              <td><Badge tone={document.status === "indexed" ? document.active ? "good" : "neutral" : "amber"}>{documentStatusLabel(document)}</Badge>{document.status === "extraction_failed" && <button type="button" className={styles.fileRetry} disabled={governanceLoading || !!governanceBusy || generationRunning} onClick={() => void retryDocument(document)}>{retryingDocumentId === document.id ? <Spinner/> : <RefreshCw size={13}/>}Retry indexing</button>}</td>
              <td className={styles.fileDate}>{date(document.createdAt)}</td>
              <td><div className={styles.fileActions}><button type="button" className={styles.fileActionButton} disabled={documentControlsBusy || document.canReplace === false || document.status === "indexing"} onClick={() => requestReplacement(document)} aria-label={`Replace ${document.title || document.name}`}><Replace size={15}/>Replace</button><button type="button" className={`${styles.fileActionButton} ${styles.deleteFileAction}`} disabled={documentControlsBusy || document.canDelete === false || document.status === "indexing"} onClick={() => requestDelete([document])} aria-label={`Delete ${document.title || document.name}`}><Trash2 size={15}/>Delete</button><details className={styles.fileMenu}><summary aria-label={`More options for ${document.name}`}><MoreHorizontal size={20}/></summary><div>{document.status === "indexed" && <><a href={documentSource(document.id,"source")} target="_blank" rel="noopener noreferrer"><FileText size={16}/>Read indexed text</a><button type="button" disabled={governanceLoading || !!governanceBusy || generationRunning} onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); void changeDocument(document,!document.active); }}><BookOpen size={16}/>{document.active ? "Keep as reference only" : "Use for governance"}</button></>}<a href={documentSource(document.id,"original")}><Download size={16}/>Download original</a></div></details></div></td>
            </tr>)}</tbody></table></div> : <Empty title={documentFilter === "attention" && !documentQuery.trim() ? "No files need attention." : governance.documents.length ? "No matching files." : "Your library starts here."} icon={Folder}>{documentFilter === "attention" && !documentQuery.trim() ? "There are no failed files to resolve. View All files to return to your library." : governance.documents.length ? "Try another folder or file name." : "Upload an MLS agreement or display policy above. Your files and their status will appear here."}</Empty>}
          </div>
          {!deleteDocuments && !replacement && documentActionError && <ErrorNote>{documentActionError}</ErrorNote>}
          {!!governance.deletedDocuments?.length && <details className={styles.deletedFiles}><summary><Trash2 size={16}/><span>Deleted files</span><Badge>{governance.deletedDocuments.length}</Badge><ChevronDown size={15}/></summary><div className={styles.deletedFileList}>{governance.deletedDocuments.map(document => <div key={document.id} className={styles.deletedFileRow}><FileText size={20}/><div><strong>{document.title || document.name}</strong><p>{document.replacedById ? "Replaced" : "Deleted"}{document.deletedAt ? ` · ${date(document.deletedAt)}` : ""}</p></div><button type="button" className={styles.button} disabled={documentControlsBusy} onClick={() => void restoreDocument(document)} aria-label={`Restore ${document.title || document.name}`}><RotateCcw size={15}/>Restore</button></div>)}</div><p className={styles.deletedFileHint}>Restored files return to the library without being selected for governance. Published policy evidence is retained.</p></details>}
          {draft && <details className={styles.readOnlyEvidence}><summary><ShieldCheck size={17}/>Prepared requirements and source evidence<ChevronDown size={16}/></summary><RuleBundle bundle={draft}/></details>}
        </>}
      </section>
      {tab === "testing" && <AssociationTesting onOpenKnowledge={() => switchTab("documents")} onOpenSettings={() => switchTab("settings")}/>}
      {tab === "vendors" && <><AssociationVendors/><LvrMarketplace scope="association"/></>}
      <section hidden={tab !== "settings"} aria-label="Settings">
        <div className={styles.pageIntro}><p className={styles.eyebrow}>SETTINGS</p><h1>Connections & publication.</h1><p>Manage the services behind the workspace and download the policy currently in use.</p></div>
        {governanceError && <ErrorNote>{governanceError}</ErrorNote>}
        {governance && <div className={styles.settingsGrid}><ModelPanel config={governance.modelConfig} issue={connectionIssue} busy={!!governanceBusy || generationRunning} save={async input => {const result=await runGovernance("save_model_config",input,"Processing settings saved.");if(result)await journey.refresh();return !!result;}}/><div className={`${styles.card} ${styles.connectionCard}`}><Users size={25}/><h3>Member directory & delivery</h3><p>Manage the authorized MLS member connection, email, and SMS in system administration.</p><AuthNavigationLink className={styles.button} href="/admin/members">Member connection</AuthNavigationLink><AuthNavigationLink className={styles.button} href="/admin/settings">Email & SMS settings</AuthNavigationLink></div></div>}
        <div className={`${styles.card} ${styles.publicationCard}`}><div className={styles.cardHeader}><div><h2><FileCheck2 size={21}/>Published policy</h2><p>{published ? `Version ${published.version} · ${published.ruleCount} requirements · ${date(published.publishedAt)}` : "No document policy has been published yet."}</p></div><Badge tone={published ? "good" : "neutral"}>{published ? "Published" : "Not published"}</Badge></div>{published ? <div className={styles.publicationBody}><p>Use the versioned terms in connected applications. Server controls and AI instructions are identified separately in the payload.</p><div className={styles.actions}><a className={styles.button} href={`${TERMS_URL}?format=json`} download><Download size={16}/>Terms JSON</a><a className={styles.button} href={`${TERMS_URL}?format=prompt`} download><Download size={16}/>AI instructions</a></div></div> : <div className={styles.publicationBody}><p>The platform journey prepares, verifies, and publishes the policy automatically once its required inputs are available.</p><button className={styles.button} type="button" onClick={() => switchTab("home")}>View platform progress</button></div>}</div>
      </section>
      <footer className={styles.footer}><span>LVR for the Las Vegas REALTORS</span><span>Association workspace · Private access</span></footer>
      </main>
    </div>
    {deleteDocuments && <Modal title={`Delete ${deleteDocuments.length === 1 ? "this file" : `${deleteDocuments.length} files`}?`} close={() => setDeleteDocuments(null)} busy={!!governanceBusy}><p className={styles.bodyCopy}>Remove {deleteDocuments.length === 1 ? "this file" : "these files"} from the library and future document processing. You can restore {deleteDocuments.length === 1 ? "it" : "them"} from Deleted files.</p><ul className={styles.deleteFileList}>{deleteDocuments.map(document => <li key={document.id}><FileText size={17}/><span>{document.title || document.name}</span></li>)}</ul>{documentActionError && <ErrorNote>{documentActionError}</ErrorNote>}<div className={styles.modalActions}><button type="button" className={styles.button} disabled={!!governanceBusy} onClick={() => setDeleteDocuments(null)}>Cancel</button><button type="button" className={`${styles.button} ${styles.deleteConfirm}`} disabled={!!governanceBusy} onClick={() => void confirmDelete()}>{governanceBusy === "delete_documents" ? <Spinner/> : <Trash2 size={16}/>}Delete {deleteDocuments.length === 1 ? "file" : `${deleteDocuments.length} files`}</button></div></Modal>}
    {replacement && <ReplacementPanel document={replacement} busy={!!governanceBusy} error={documentActionError} close={() => setReplacement(null)} clearError={() => setDocumentActionError("")} replace={replaceDocument}/>}
    {inviteMember && <Modal title={invitation ? "Review the invitation." : "Invite your member."} close={() => { if (!inviteBusy) setInviteMember(null); }} busy={!!inviteBusy}><div className={styles.recipient}><Users size={22}/><div><strong>{inviteMember.displayName || "Member"}</strong><p>MLS {inviteMember.memberId}</p></div></div>{!invitation ? <><p className={styles.bodyCopy}>Choose a contact from the MLS directory. You’ll review the message before sending.</p><div className={styles.channelOptions}><label><input type="radio" name="invitation-channel" checked={inviteChannel === "email"} onChange={() => setInviteChannel("email")} disabled={!inviteMember.canInviteEmail || !members?.delivery.email || !!inviteBusy}/><Mail size={20}/><span><strong>Email</strong><small>{inviteMember.email || "No email on source record"}{!members?.delivery.email ? " · Delivery not configured" : ""}</small></span></label><label><input type="radio" name="invitation-channel" checked={inviteChannel === "sms"} onChange={() => setInviteChannel("sms")} disabled={!inviteMember.canInviteSms || !members?.delivery.sms || !!inviteBusy}/><MessageSquare size={20}/><span><strong>SMS</strong><small>{inviteMember.phone || "No phone on source record"}{!members?.delivery.sms ? " · Delivery not configured" : ""}</small></span></label></div></> : <><div className={styles.invitationMeta}><span>To</span><strong>{invitation.to}</strong>{invitation.subject && <><span>Subject</span><strong>{invitation.subject}</strong></>}</div><div className={styles.messagePreview}>{invitation.text}</div><p className={styles.footnote}>{invitation.status === "prepared" ? "This preview has not been sent. Submission and delivery are tracked separately." : invitation.status === "submitted" ? "This invitation has already been submitted. Delivery is tracked separately." : invitation.status === "submission_unknown" ? "A previous send attempt has an unconfirmed result. Sending again is disabled to avoid duplicate messages." : `Invitation status: ${statusLabel(invitation.status)}. Sending is unavailable.`}</p></>}{!memberConnectionReady && !inviteResult && <ErrorNote>Refresh the member directory connection before preparing or sending this invitation.</ErrorNote>}{inviteError && <ErrorNote>{inviteError}</ErrorNote>}{inviteResult && <div className={styles.notice} role="status"><CheckCircle2 size={18}/><span>{inviteResult}</span></div>}<div className={styles.modalActions}><button type="button" className={styles.button} disabled={!!inviteBusy} onClick={() => setInviteMember(null)}>{inviteResult ? "Done" : "Cancel"}</button>{!inviteResult && (invitation ? <button type="button" className={`${styles.button} ${styles.primary}`} disabled={!!inviteBusy || !memberConnectionReady || invitation.status !== "prepared"} onClick={() => void sendInvitation()}>{inviteBusy === "send" ? <Spinner/> : <Send size={15}/>}Send {invitation.channel === "sms" ? "SMS" : "email"}</button> : <button type="button" className={`${styles.button} ${styles.primary}`} disabled={!!inviteBusy || !memberConnectionReady || (inviteChannel === "email" ? !inviteMember.canInviteEmail || !members?.delivery.email : !inviteMember.canInviteSms || !members?.delivery.sms)} onClick={() => void prepareInvitation()}>{inviteBusy === "prepare" ? <Spinner/> : <FileText size={15}/>}Preview invitation</button>)}</div></Modal>}
  </div>;
}

function DatabaseIcon() { return <Users size={14}/>; }
function Metric({ label, value, note }: { label: string; value: string; note: string }) { return <div className={styles.metric}><p>{label}</p><strong>{value}</strong><span>{note}</span></div>; }
function SelectionCheckbox({ checked, mixed = false, disabled, label, change }: { checked: boolean; mixed?: boolean; disabled: boolean; label: string; change: (checked: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (input.current) input.current.indeterminate = mixed; }, [mixed]);
  return <input ref={input} className={styles.fileCheckbox} type="checkbox" aria-label={label} aria-checked={mixed ? "mixed" : checked} checked={checked} disabled={disabled} onChange={event => change(event.target.checked)}/>;
}
function ReplacementPanel({ document, busy, error, close, clearError, replace }: { document: GovernanceDocument; busy: boolean; error: string; close: () => void; clearError: () => void; replace: (file: File) => Promise<boolean> }) {
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  function choose(next: File | undefined) {
    if (!next) return;
    clearError();
    if (!/\.(pdf|txt|md|markdown)$/i.test(next.name) || !next.size || next.size > 8 * 1024 * 1024) { setFileError("Choose a nonempty PDF, TXT, or Markdown file, up to 8 MB."); return; }
    setFileError(""); setFile(next);
  }
  async function submit(event: FormEvent) { event.preventDefault(); if (!file || busy || fileError) return; await replace(file); }
  return <Modal title="Replace a document." close={close} busy={busy}><form onSubmit={event => void submit(event)}><div className={styles.replacementOriginal}><FileText size={22}/><div><span>Replacing</span><strong>{document.title || document.name}</strong></div></div><p className={styles.bodyCopy}>Choose the new copy. The existing file stays in your library until the replacement is successfully indexed.</p><div className={styles.replacementPicker}><input ref={input} className={styles.srOnly} id="replacement-file" aria-label="Replacement document" type="file" accept=".pdf,.txt,.md,.markdown" disabled={busy} onChange={event => choose(event.target.files?.[0])}/><span>{file ? <><FileText size={18}/>{file.name}</> : "PDF, Markdown, or TXT · 8 MB maximum"}</span><button type="button" className={styles.button} disabled={busy} onClick={() => input.current?.click()}>{file ? "Choose another file" : "Choose replacement"}</button></div>{(fileError || error) && <ErrorNote>{fileError || error}</ErrorNote>}{busy && <p className={styles.replacementProgress} role="status"><Spinner/>Uploading and indexing the replacement…</p>}<div className={styles.modalActions}><button type="button" className={styles.button} disabled={busy} onClick={close}>Cancel</button><button type="submit" className={`${styles.button} ${styles.primary}`} disabled={!file || busy || !!fileError}>{busy ? <Spinner/> : <Replace size={16}/>}Upload replacement</button></div></form></Modal>;
}
function UploadPanel({ disabled, busy, progress, upload, inputId = "governance-file-input" }: { disabled: boolean; busy: boolean; progress: string; upload: (files: File[]) => Promise<File[]>; inputId?: string }) {
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  function select(selected: File[]) {
    setError("");
    const invalid = selected.find(file => !/\.(pdf|txt|md|markdown)$/i.test(file.name) || !file.size || file.size > 8 * 1024 * 1024);
    if (invalid) { setError(`${invalid.name}: choose a nonempty PDF, TXT, or Markdown file, up to 8 MB.`); return; }
    if (selected.length > 10) { setError("Add up to 10 files at a time."); return; }
    setFiles(selected);
  }
  async function submit(event: FormEvent) { event.preventDefault(); if (!files.length || disabled) return; setError(""); const remaining = await upload(files); setFiles(remaining); if (input.current) input.current.value = ""; }
  return <form className={`${styles.uploadZone} ${dragging ? styles.dragging : ""}`} onSubmit={event => void submit(event)} onDragOver={event => {event.preventDefault();if(!disabled)setDragging(true);}} onDragLeave={() => setDragging(false)} onDrop={event => {event.preventDefault();setDragging(false);if(!disabled)select(Array.from(event.dataTransfer.files));}}>
    <div className={styles.uploadGlyph}><Upload size={27}/></div><div className={styles.uploadCopy}><h2>Upload governing documents</h2><p>{files.length ? `${files.length} ${files.length === 1 ? "file" : "files"} selected` : "Drop your files here, or choose files to add."}</p><small>PDF, Markdown, or TXT · 8 MB per file</small></div>
    <input ref={input} id={inputId} aria-label="Documents to upload" type="file" multiple accept=".pdf,.txt,.md,.markdown" className={styles.srOnly} disabled={disabled} onChange={event => select(Array.from(event.target.files || []))}/>
    <div className={styles.uploadButtons}><button type="button" className={styles.button} disabled={disabled} onClick={() => input.current?.click()}>Choose files</button>{files.length > 0 && <button type="submit" className={`${styles.button} ${styles.primary}`} disabled={disabled}>{busy ? <Spinner/> : <Upload size={16}/>}Add documents</button>}</div>
    {files.length > 0 && <div className={styles.selectedFiles}>{files.map((file,index) => <span key={`${file.name}-${index}`}><FileText size={14}/>{file.name}<button type="button" aria-label={`Remove ${file.name} from upload`} disabled={busy} onClick={() => setFiles(current => current.filter((_,i) => i !== index))}><X size={14}/></button></span>)}</div>}
    {busy && <p className={styles.uploadProgress} role="status"><Spinner/>{progress || "Adding files to your library…"}</p>}{error && <div className={styles.uploadError}><ErrorNote>{error}</ErrorNote></div>}
  </form>;
}
function ModelPanel({ config, issue, busy, save }: { config: GovernanceState["modelConfig"]; issue: string; busy: boolean; save: (input: Record<string, unknown>) => Promise<boolean> }) {
  const [apiKey, setApiKey] = useState("");
  const [modelDraft, setModelDraft] = useState<string | null>(null);
  const model = modelDraft ?? (config.model || config.defaultModel || "");
  async function submit(event: FormEvent) { event.preventDefault(); const input: Record<string, unknown> = { model: model.trim() }; if (apiKey.trim()) input.apiKey = apiKey.trim(); if (await save(input)) { setApiKey(""); setModelDraft(null); } }
  return <form className={`${styles.card} ${styles.modelCard}`} onSubmit={event => void submit(event)}><div className={styles.cardHeaderPlain}><KeyRound size={23}/><Badge tone={issue || !config.configured ? "amber" : "neutral"}>{issue ? "Connection needs attention" : config.configured ? "Key saved" : "Key required"}</Badge></div><h3>Automatic rule processing.</h3><p>Connect a model to extract document requirements and generate rules with source evidence.</p>{issue && <ErrorNote>{issue}</ErrorNote>}<label className={styles.field}><span>OpenAI API key</span><input id="governance-api-key" type="password" autoComplete="new-password" spellCheck={false} value={apiKey} onChange={event => setApiKey(event.target.value)} placeholder={issue ? "Enter a replacement API key" : config.configured ? "Leave blank to keep the saved key" : "Enter your API key"} disabled={busy}/></label><label className={styles.field}><span>Processing model</span><input value={model} onChange={event => setModelDraft(event.target.value)} disabled={busy} placeholder={config.defaultModel || "Model supplied by the server"}/></label><button className={styles.button} type="submit" disabled={busy || !model.trim() || !config.configured && !apiKey.trim()}>{busy ? <Spinner/> : <LockKeyhole size={15}/>}Save processing settings</button><small className={styles.uploadFootnote}>The key is stored securely. Saving it does not confirm model access; access is checked when processing starts.</small></form>;
}
function RuleBundle({ bundle }: { bundle: DraftBundle }) {
  return <div className={styles.card}>
    <div className={styles.cardHeader}><div><h3>Prepared requirements</h3><p>{bundle.rules.length} sourced requirements · Publication follows the platform’s verification checks</p></div><Badge tone={bundle.blockers.length ? "amber" : "neutral"}>{bundle.blockers.length ? "Action needed" : "Prepared"}</Badge></div>
    {bundle.blockers.length > 0 && <div className={styles.bundleMessages}><ErrorNote><strong>The platform is waiting on these requirements.</strong><ul>{bundle.blockers.map((text, index) => <li key={index}>{text}</li>)}</ul></ErrorNote></div>}
    {bundle.warnings.length > 0 && <div className={styles.bundleMessages}><div className={styles.notice}><AlertCircle size={18}/><div><strong>Evidence notes</strong><ul>{bundle.warnings.map((text, index) => <li key={index}>{text}</li>)}</ul></div></div></div>}
    <div className={styles.ruleList}>{bundle.rules.map((rule, index) => <article className={styles.rule} key={rule.id}>
      <div className={styles.ruleNumber}>{String(index + 1).padStart(2, "0")}</div>
      <div className={styles.ruleContent}><div className={styles.ruleMeta}><Badge tone={rule.enforcement === "unsupported" ? "amber" : "neutral"}>{enforcementLabels[rule.enforcement]}</Badge>{rule.category && <span>{statusLabel(rule.category)}</span>}</div>
        <p>{rule.text}</p>
        {rule.conditions?.length ? <RuleQualifications label="Applies when" items={rule.conditions}/> : null}
        {rule.exceptions?.length ? <RuleQualifications label="Exceptions" items={rule.exceptions}/> : null}
        {rule.ambiguities?.length ? <RuleQualifications label="Needs clarification" items={rule.ambiguities}/> : null}
        {rule.enforcementReason && <p className={styles.ruleEnforcement}>{rule.enforcementReason}</p>}
        <details className={styles.ruleSources}><summary><BookOpen size={14}/>{rule.sources.length} source {rule.sources.length === 1 ? "reference" : "references"}<ChevronDown size={14}/></summary>{rule.sources.map((source, sourceIndex) => {
          const start = source.lineStart ?? source.firstLine;
          const end = source.lineEnd ?? source.lastLine;
          return <div key={`${source.documentId}-${sourceIndex}`}><a href={documentSource(source.documentId, "source")} target="_blank" rel="noopener noreferrer">{source.name || "Source document"}{source.page ? ` · Page ${source.page}` : ""}{start ? ` · Lines ${start}${end && end !== start ? `–${end}` : ""}` : ""}<ExternalLink size={12}/></a>{(source.quote || source.excerpt) && <blockquote>{source.quote || source.excerpt}</blockquote>}</div>;
        })}</details>
      </div>
    </article>)}</div>
  </div>;
}
function RuleQualifications({ label, items }: { label: string; items: string[] }) { return <div className={styles.ruleQualifications}><strong>{label}</strong><ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul></div>; }
function Modal({ title, close, busy, children }: { title: string; close: () => void; busy: boolean; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  const busyRef = useRef(busy);
  useEffect(() => { closeRef.current = close; busyRef.current = busy; }, [close, busy]);
  useEffect(() => { const prior = document.activeElement as HTMLElement | null; const overflow = document.body.style.overflow; document.body.style.overflow = "hidden"; panel.current?.querySelector<HTMLElement>("button,input")?.focus(); const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !busyRef.current) closeRef.current(); if (event.key === "Tab") { const elements = panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),a[href]'); if (!elements?.length) return; const first = elements[0], last = elements[elements.length - 1]; if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); } } }; document.addEventListener("keydown", key); return () => { document.removeEventListener("keydown", key); document.body.style.overflow = overflow; prior?.focus(); }; }, []);
  return <div className={styles.modalBackdrop} onMouseDown={event => { if (event.target === event.currentTarget && !busy) close(); }}><div ref={panel} className={styles.modal} role="dialog" aria-modal="true" aria-label={title}><div className={styles.modalHeader}><h2>{title}</h2><button type="button" disabled={busy} onClick={close} aria-label="Close dialog"><X size={22}/></button></div>{children}</div></div>;
}
