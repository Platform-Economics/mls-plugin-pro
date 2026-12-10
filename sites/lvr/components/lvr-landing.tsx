"use client";

import AuthNavigationLink from "./auth-navigation-link";
import LvrAiLearning from "./lvr-ai-learning";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, BadgeCheck, CheckCircle2, Link2, LoaderCircle, Mail, Phone, ShieldCheck } from "lucide-react";
import styles from "./lvr-landing.module.css";
import { normalizeContact } from "@/lib/lvr/contact";

type AccessStatus = {
  authenticated: boolean;
  canOpenDashboard: boolean;
  accessKind: "admin" | "member" | "client" | "setup" | "none";
  memberId: string;
  expiresAt: string | null;
};
type Challenge = {
  challengeId: string;
  destinations?: Array<{channel: "sms" | "email"; maskedContact: string}>;
  channel: "email" | "sms";
  maskedContact: string;
  expiresAt: string;
  resendAt: string;
};
type VerifiedAccess = { verified: true; dashboardUrl: "/dashboard" };
type ApiReply<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
type Step = "member" | "contact" | "code" | "complete";
type PendingAction = "start" | "resend" | "complete" | null;

class AccessError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) { super(message); }
}

async function readResponse<T>(response: Response): Promise<T> {
  const result = await response.json() as ApiReply<T>;
  if (!result.ok) throw new AccessError(result.error.code, result.error.message, response.status);
  if (!response.ok) throw new AccessError("request_failed", "We couldn’t complete that request. Please try again.", response.status);
  return result.data;
}

async function accessRequest<T>(action: "start" | "complete", input: Record<string, string>): Promise<T> {
  const response = await fetch("/api/lvr/access", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, input }),
  });
  return readResponse<T>(response);
}


function remainingSeconds(date: string | undefined, now: number): number {
  if (!date) return 0;
  const timestamp = Date.parse(date);
  return Number.isFinite(timestamp) ? Math.max(0, Math.ceil((timestamp - now) / 1000)) : 0;
}

export default function LvrLanding() {
  const [step, setStep] = useState<Step>("member");
  const [memberId, setMemberId] = useState("");
  const [contact, setContact] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [access, setAccess] = useState<AccessStatus | null>(null);
  const [checkingAccess, setCheckingAccess] = useState(true);
  const [accessError, setAccessError] = useState(false);
  const [pending, setPending] = useState<PendingAction>(null);
  const [error, setError] = useState("");
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [clock, setClock] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const previousStep = useRef<Step>("member");
  const hasEditedMember = useRef(false);
  const submissionInFlight = useRef(false);
  const stepNumber = step === "member" ? 1 : step === "contact" ? 2 : 3;
  const resendSeconds = remainingSeconds(challenge?.resendAt, clock);
  const expired = !!challenge && clock > 0 && remainingSeconds(challenge.expiresAt, clock) === 0;
  const isPhone = !contact.includes("@") && !!contact.trim() && /^[+()\d.\-\s]+$/.test(contact.trim());
  const contactHint = contact.trim().includes("@") ? "Email address" : isPhone ? "Mobile phone" : "Phone or email";

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/lvr/access", { cache: "no-store", signal: controller.signal })
      .then(response => readResponse<AccessStatus>(response))
      .then(result => {
        if (controller.signal.aborted) return;
        setAccess(result);
        if (!hasEditedMember.current && result.memberId) setMemberId(result.memberId);
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (failure instanceof AccessError && failure.status === 401) setNeedsSignIn(true);
        else setAccessError(true);
      })
      .finally(() => { if (!controller.signal.aborted) setCheckingAccess(false); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (step !== "code" || !challenge) return;
    const interval = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [step, challenge]);

  useEffect(() => { if (step !== "complete" && step !== previousStep.current) field.current?.focus(); previousStep.current = step; }, [step]);

  function showFailure(failure: unknown) {
    if (failure instanceof AccessError && (failure.status === 401 || failure.code === "sign_in_required")) setNeedsSignIn(true);
    setError(failure instanceof Error ? failure.message : "We couldn’t complete that request. Please try again.");
  }

  function goBack() {
    if (pending) return;
    setError("");
    setAnnouncement("");
    if (step === "code") {
      setStep("contact");
      setCode("");
      setChallenge(null);
    } else {
      setStep("member");
    }
  }

  async function startChallenge(resend = false) {
    if (submissionInFlight.current) return;
    const normalized = normalizeContact(contact);
    if (!normalized) {
      setError("Enter a valid email address or mobile number. Include the country code for an international number.");
      field.current?.focus();
      return;
    }
    if (resend && resendSeconds > 0) return;
    submissionInFlight.current = true;
    setPending(resend ? "resend" : "start");
    setError("");
    setAnnouncement("");
    try {
      const result = await accessRequest<Challenge>("start", { memberId: memberId.trim(), contact: normalized.value });
      if (!result.challengeId || !["email", "sms"].includes(result.channel) || !result.maskedContact || !Number.isFinite(Date.parse(result.expiresAt)) || !Number.isFinite(Date.parse(result.resendAt))) {
        throw new Error("The service did not confirm a verification request. Please try again.");
      }
      setChallenge(result);
      setClock(Date.now());
      setCode("");
      setStep("code");
      setNeedsSignIn(false);
      setAnnouncement(resend ? "Another verification code has been requested. Enter the latest code when it arrives." : `Verification requested for ${result.destinations?.map(item => item.maskedContact).join(" and ") || result.maskedContact}.`);
      if (resend) field.current?.focus();
    } catch (failure) {
      showFailure(failure);
    } finally {
      submissionInFlight.current = false;
      setPending(null);
    }
  }

  async function completeChallenge() {
    if (submissionInFlight.current || !challenge) return;
    if (!/^\d{6}$/.test(code)) {
      setError("Enter the six-digit verification code.");
      field.current?.focus();
      return;
    }
    if (expired) {
      setError("This code has expired. Request a new code to continue.");
      return;
    }
    submissionInFlight.current = true;
    setPending("complete");
    setError("");
    try {
      const result = await accessRequest<VerifiedAccess>("complete", { challengeId: challenge.challengeId, code });
      if (result.verified !== true || result.dashboardUrl !== "/dashboard") throw new Error("Access has not been confirmed. Please try again.");
      setStep("complete");
      setAnnouncement("Your access is verified. Opening your workspace.");
      // Re-enter the protected page with a fresh document request after access changes.
      window.location.assign("/dashboard");
    } catch (failure) {
      showFailure(failure);
    } finally {
      submissionInFlight.current = false;
      setPending(null);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (step === "member") {
      const formatted = memberId.trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(formatted)) {
        setError("Enter your MLS ID using letters, numbers, periods, hyphens, or underscores.");
        field.current?.focus();
        return;
      }
      setMemberId(formatted);
      setStep("contact");
      setAnnouncement("Next, enter the phone number or email address on your member record.");
    } else if (step === "contact") await startChallenge();
    else if (step === "code") await completeChallenge();
  }

  return (
    <div className={styles.landing}>
      <header className={styles.header}>
        <Link href="/" className={styles.brand} aria-label="LVR home">
          <span className={styles.brandEmblem} aria-hidden="true"/><span className={styles.brandText}>LAS VEGAS<br/>REALTORS</span>
        </Link>
        <div className={styles.headerRight}>
          {access?.canOpenDashboard ? <AuthNavigationLink href={access.accessKind === "admin" ? "/admin" : "/dashboard"} className={styles.dashboardLink}>{access.accessKind === "admin" ? "Admin dashboard" : "Open dashboard"}</AuthNavigationLink> : needsSignIn || access?.authenticated === false ? <AuthNavigationLink href="/signin-with-chatgpt?return_to=%2F" className={styles.dashboardLink}>Sign in<ArrowRight size={14}/></AuthNavigationLink> : <span className={styles.headerStatus}>{checkingAccess ? <LoaderCircle className={styles.spinner} size={13}/> : <span className={styles.statusDot}/>}<span>{checkingAccess ? "Checking access" : "Member workspace"}</span></span>}
        </div>
      </header>

      <main className={styles.main}>
        <LvrAiLearning opening={learnButton => <section className={styles.hero} aria-labelledby="lvr-hero-heading">
          <div className={styles.heroCopy}>
            <h1 id="lvr-hero-heading">Connect with<br className={styles.desktopBreak}/> your buyers<br className={styles.desktopBreak}/> on <span>ChatGPT</span></h1>
            <p className={styles.subheading}>Control the user experience by adding value from the start of the home search in ChatGPT.</p>
            <div className={styles.heroActions}><a href="#access-heading" className={styles.heroAction}>Get member access</a>{learnButton}</div>
          </div>

          <div className={styles.accessColumn}>
            <section className={styles.accessCard} aria-labelledby="access-heading">
              <div className={styles.cardTop}><div className={styles.accessIcon}>{step === "complete" ? <CheckCircle2 size={21} strokeWidth={1.65}/> : <Link2 size={21} strokeWidth={1.65}/>}</div><span>{step === "complete" ? "ACCESS CONFIRMED" : "MEMBER ACCESS"}</span>{step !== "complete" && <span className={styles.stepCount}>{String(stepNumber).padStart(2,"0")}<span>/ 03</span></span>}</div>

              {step === "complete" ? <div className={styles.success}><h2 id="access-heading">You’re connected.</h2><p>Your member access is verified. Your workspace is ready.</p><a href="/dashboard" className={styles.primaryButton}>Open your dashboard<ArrowRight size={17}/></a></div> : <>
                <div className={styles.formHeading}>
                  <h2 id="access-heading">{step === "member" ? "First, your MLS ID." : step === "contact" ? "Let’s verify it’s you." : challenge?.destinations?.length === 2 ? "Check your email and phone." : challenge?.channel === "sms" ? "Check your phone." : "Check your email."}</h2>
                  <p>{step === "member" ? "Use the ID associated with your LVR membership." : step === "contact" ? "Enter the phone number or email address on your member record." : challenge?.destinations?.length === 2 ? <>Enter either six-digit code requested for <strong>{challenge.destinations.map(item => item.maskedContact).join(" or ")}</strong>.</> : <>Enter the six-digit code requested for <strong>{challenge?.maskedContact}</strong>.</>}</p>
                </div>

                <form onSubmit={event => void submit(event)} noValidate className={styles.form}>
                  <label className={styles.fieldLabel} htmlFor="member-access-field">{step === "member" ? "MLS ID" : step === "contact" ? "Phone number or email address" : "Verification code"}</label>
                  <div className={`${styles.inputWrap} ${error ? styles.inputError : ""}`}>
                    {step === "member" ? <input key="member" ref={field} id="member-access-field" name="memberId" value={memberId} onChange={event => { hasEditedMember.current = true; setMemberId(event.target.value); if (error) setError(""); }} type="text" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={80} placeholder="Enter your MLS ID" aria-invalid={!!error} aria-describedby={error ? "access-error" : "access-field-hint"} disabled={!!pending}/> : step === "contact" ? <input key="contact" ref={field} id="member-access-field" name="contact" value={contact} onChange={event => { setContact(event.target.value); if (error) setError(""); }} type="text" inputMode={isPhone ? "tel" : "text"} autoComplete="email" autoCapitalize="off" spellCheck={false} maxLength={254} placeholder="Mobile number or email" aria-invalid={!!error} aria-describedby={error ? "access-error" : "access-field-hint"} disabled={!!pending}/> : <input key="code" ref={field} id="member-access-field" name="code" value={code} onChange={event => { setCode(event.target.value.replace(/\D/g, "").slice(0,6)); if (error) setError(""); }} className={styles.codeInput} type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="000000" aria-label="Six-digit verification code" aria-invalid={!!error} aria-describedby={error ? "access-error" : "access-field-hint"} disabled={!!pending}/>} 
                    <span className={styles.fieldIcon} aria-hidden="true">{step === "member" ? <BadgeCheck size={19}/> : step === "contact" ? isPhone ? <Phone size={18}/> : <Mail size={18}/> : <ShieldCheck size={19}/>}</span>
                  </div>
                  <div className={styles.fieldHint} id="access-field-hint">{step === "member" ? <><span className={styles.smallDot}/>Your membership is checked in the next step.</> : step === "contact" ? <><span className={styles.smallDot}/>{contactHint} · We’ll request a one-time code.</> : expired ? <span className={styles.expired}>This code has expired. Request a new one below.</span> : <><span className={styles.smallDot}/>Use the latest code. It expires in a few minutes.</>}</div>
                  {error && <div id="access-error" className={styles.error} role="alert">{error}</div>}
                  {needsSignIn && <AuthNavigationLink className={styles.signInNote} href="/signin-with-chatgpt?return_to=%2F">Sign in with ChatGPT to continue<ArrowRight size={14}/></AuthNavigationLink>}
                  <button type="submit" className={styles.primaryButton} disabled={!!pending || (step === "code" && (code.length !== 6 || expired))}>{pending ? <><LoaderCircle size={17} className={styles.spinner}/>{pending === "complete" ? "Verifying your code…" : pending === "resend" ? "Requesting another code…" : "Requesting your code…"}</> : <>{step === "member" ? "Continue" : step === "contact" ? "Send verification code" : "Verify and open workspace"}<ArrowRight size={17}/></>}</button>
                </form>

                <div className={styles.secondaryActions}>{step === "member" ? <span className={styles.initialNote}>Three simple steps to your workspace.</span> : <button type="button" className={styles.backButton} disabled={!!pending} onClick={goBack}><ArrowLeft size={13}/>{step === "code" ? "Change contact" : "Edit MLS ID"}</button>}{step === "code" && <button type="button" className={styles.resendButton} disabled={!!pending || resendSeconds > 0} onClick={() => void startChallenge(true)}>{resendSeconds > 0 ? `Resend in ${Math.floor(resendSeconds / 60)}:${String(resendSeconds % 60).padStart(2,"0")}` : "Resend code"}</button>}</div>
                <div className={styles.progress} aria-label={`Step ${stepNumber} of 3`}><span className={styles.progressActive}/><span className={stepNumber >= 2 ? styles.progressActive : ""}/><span className={stepNumber >= 3 ? styles.progressActive : ""}/></div>
              </>}
            </section>
            <div className={styles.accessFootnote}><ShieldCheck size={14}/><span>Your identity connects you to the right workspace.</span></div>
            {accessError && <p className={styles.connectionNote} role="status">Access status is unavailable right now. You can still try the verification steps above.</p>}
          </div>
        </section>} />

        <div className={styles.supportingRow} aria-label="What connects with your workspace"><div><UserConnectionIcon/><span>Your agent identity</span></div><span className={styles.supportingDivider}/><div><ShieldCheck size={18} strokeWidth={1.55}/><span>Your authorized listing feed</span></div><span className={styles.supportingDivider}/><div><Link2 size={18} strokeWidth={1.55}/><span>Your client relationships</span></div></div>
      </main>
      <footer className={styles.footer}><span>LVR for the Las Vegas REALTORS</span><span>Private workspace<span className={styles.footerDot}/>Association rollout pending</span></footer>
      <div className={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
    </div>
  );
}

function UserConnectionIcon() { return <BadgeCheck size={18} strokeWidth={1.55}/>; }
