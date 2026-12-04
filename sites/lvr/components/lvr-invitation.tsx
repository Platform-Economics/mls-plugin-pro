"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight, CheckCircle2, LoaderCircle, ShieldCheck, UserCheck } from "lucide-react";

type InvitationDetails = {
  invitation: {
    clientName: string;
    email: string;
    agentName: string;
    memberId: string;
    brokerageId: string;
    expiresAt: string;
    status: string;
  };
  existingAgent: { name: string; sameAgent: boolean } | null;
};
type Acceptance = { accepted: boolean; agentName: string; existingConnection?: boolean };
type ApiResponse<T> = { ok: boolean; data: T; error?: { message?: string } };

class InvitationRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request<T>(action: "inspect_invitation" | "accept_invitation", token: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/lvr", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, input: { token, ...(action === "accept_invitation" ? { consent: true } : {}) } }),
    signal,
  });
  const result = await response.json() as ApiResponse<T>;
  if (!response.ok || !result.ok) {
    throw new InvitationRequestError(result.error?.message || "This invitation could not be loaded.", response.status);
  }
  return result.data;
}

export default function InvitationPage({ token }: { token: string }) {
  const [data, setData] = useState<InvitationDetails | null>(null);
  const [error, setError] = useState(token ? "" : "This invitation link is incomplete.");
  const [signIn, setSignIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [consent, setConsent] = useState(false);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    void request<InvitationDetails>("inspect_invitation", token, controller.signal)
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : "This invitation could not be loaded.");
        setSignIn(failure instanceof InvitationRequestError && failure.status === 401);
      });
    return () => controller.abort();
  }, [token]);

  async function accept() {
    if (!consent || !data || busy || (data.existingAgent && !data.existingAgent.sameAgent)) return;
    setBusy(true);
    setError("");
    try {
      const result = await request<Acceptance>("accept_invitation", token);
      if (result.accepted !== true) throw new Error("The server did not confirm acceptance. Please review your connection before trying again.");
      setAccepted(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to accept this invitation.");
      if (failure instanceof InvitationRequestError && failure.status === 401) setSignIn(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="invitation-page">
      <section className="invitation-panel">
        <div className="brand" style={{ padding: 0 }}><img className="lvr-brand-logo" src="/lvr-logo.png" width={44} height={44} alt="" /><div><div className="brand-name">LVR</div><div className="brand-caption">Las Vegas REALTORS</div></div></div>
        <div className="eyebrow" style={{ marginTop: 35 }}>{accepted ? "Connection accepted" : "A personal invitation"}</div>
        <h1>{accepted ? "Your agent connection is active." : "Your home search, your agent."}</h1>
        {data && !accepted && (
          <>
            <div className="identity-strip" style={{ marginTop: 25 }}>
              <div className="avatar"><UserCheck size={21} /></div>
              <div><h3>{data.invitation.agentName}</h3><p>Member {data.invitation.memberId} · Brokerage {data.invitation.brokerageId}</p></div>
            </div>
            <p className="invitation-copy"><strong>{data.invitation.agentName}</strong> invited you to connect. This attaches your search workspace to this agent. It does not sign a representation or purchase agreement.</p>
            {data.existingAgent && !data.existingAgent.sameAgent ? (
              <div className="note-box amber spaced" role="alert"><ShieldCheck size={18} /><span>You are already connected to {data.existingAgent.name}. This invitation will not replace that connection.</span></div>
            ) : (
              <>
                <label className="invitation-consent"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} /> <span>I choose to connect with <strong>{data.invitation.agentName}</strong>.</span></label>
                <button className="button primary" disabled={!consent || busy} onClick={() => void accept()}>{busy ? <LoaderCircle size={15} className="spinner" /> : <UserCheck size={15} />}{busy ? "Connecting…" : "Accept invitation"}</button>
              </>
            )}
          </>
        )}
        {!data && !error && <p className="invitation-copy" role="status"><LoaderCircle size={14} className="spinner" style={{ display: "inline", marginRight: 8, verticalAlign: "middle" }} />Loading your invitation…</p>}
        {error && <p className="inline-error" role="alert">{error}</p>}
        {signIn && <a className="button primary" href={`/signin-with-chatgpt?return_to=${encodeURIComponent(`/invite?token=${token}`)}`} target="_top">Sign in to review invitation<ArrowRight size={14} /></a>}
        {accepted && <><div className="note-box spaced"><CheckCircle2 size={18} /><span>Your chosen agent is attached to your workspace. Listing access uses their authorized feed.</span></div><Link className="button primary spaced" href="/dashboard">Open LVR workspace<ArrowRight size={14} /></Link></>}
        <p className="invitation-audience-note">Private workspace · Client access requires the workspace audience to include the recipient.</p>
      </section>
    </main>
  );
}
