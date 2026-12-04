"use client";

import { useRef, useState } from "react";
import { Check, CheckCircle2, LoaderCircle, LockKeyhole, Mail, Smartphone } from "lucide-react";
import type { DeliveryConfigurationStatus, DeliveryField } from "@/lib/lvr/types";

type Drafts = Record<DeliveryField, string>;
type Patch = Partial<Drafts>;
type Props = {
  status: DeliveryConfigurationStatus;
  disabled?: boolean;
  save: (patch: Patch) => Promise<DeliveryConfigurationStatus>;
};
const emptyDrafts: Drafts = { accountSid: "", authToken: "", serviceSid: "", messagingServiceSid: "", sendgridApiKey: "", from: "" };
const groups: { title: string; description: string; icon: typeof Mail; ready: "phoneVerification" | "emailDelivery" | "smsInvitations"; fields: { key: DeliveryField; label: string; placeholder: string; type: "text" | "password" | "email"; hint?: string }[] }[] = [
  { title: "Twilio Verify", description: "Save each value as you copy it from your Twilio account.", icon: Smartphone, ready: "phoneVerification", fields: [
    { key: "accountSid", label: "Twilio account SID", placeholder: "AC…", type: "text" },
    { key: "authToken", label: "Twilio auth token", placeholder: "Enter your auth token", type: "password" },
    { key: "serviceSid", label: "Verify service SID", placeholder: "VA…", type: "text", hint: "Use the service SID from Twilio Verify." },
  ] },
  { title: "SMS invitations · optional", description: "Use the saved Twilio account and a Messaging Service to invite members by SMS.", icon: Smartphone, ready: "smsInvitations", fields: [
    { key: "messagingServiceSid", label: "Messaging service SID", placeholder: "MG…", type: "text", hint: "Use a Messaging Service with an SMS sender. The Verify service above is used for access codes." },
  ] },
  { title: "SendGrid", description: "Use an API key with Mail Send permission and your verified sender address.", icon: Mail, ready: "emailDelivery", fields: [
    { key: "sendgridApiKey", label: "SendGrid API key", placeholder: "Enter your SendGrid API key", type: "password" },
    { key: "from", label: "Verified sender email", placeholder: "invitations@yourdomain.com", type: "email" },
  ] },
];

export default function LvrDeliverySettings({ status, disabled = false, save }: Props) {
  const [drafts, setDrafts] = useState<Drafts>(emptyDrafts);
  const [pending, setPending] = useState<DeliveryField | "all" | null>(null);
  const saving = useRef(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const hasChanges = Object.values(drafts).some(value => value.trim());

  async function submit(field?: DeliveryField) {
    if (saving.current || disabled) return;
    const patch: Patch = {};
    for (const key of Object.keys(drafts) as DeliveryField[]) {
      if ((!field || key === field) && drafts[key].trim()) patch[key] = drafts[key].trim();
    }
    if (!Object.keys(patch).length) return;
    if (patch.from && !/^[^\s<>]+@[^\s<>]+\.[^\s<>]+$/.test(patch.from)) {
      setError("Enter a valid verified sender email address.");
      return;
    }
    saving.current = true;
    setPending(field || "all");
    setError("");
    setMessage("");
    try {
      await save(patch);
      // A response must never clear a newer edit made while the request was in flight.
      setDrafts(current => {
        const next = { ...current };
        for (const key of Object.keys(patch) as DeliveryField[]) {
          if (current[key].trim() === patch[key]) next[key] = "";
        }
        return next;
      });
      const caption = groups.flatMap(group => group.fields).find(item => item.key === field)?.label;
      setMessage(caption ? `${caption} saved securely. You can add the next field.` : "Your changes are saved securely.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The settings could not be saved. Your entries are still here; try again.");
    } finally {
      saving.current = false;
      setPending(null);
    }
  }

  return <div className="delivery-editor">
    <div className="page-heading"><div><div className="eyebrow">LVR administration</div><h1>Settings</h1><p className="page-subtitle">Manage Twilio SMS and SendGrid email for member access and invitations.</p></div></div>
    <div className="note-box delivery-save-note"><LockKeyhole size={19}/><div><strong>Save a field, then copy the next one.</strong><p>Each Save button stores that field securely. Saved values are hidden; enter a replacement only when you want to change one.</p></div></div>
    {error && <div className="inline-error" role="alert">{error}</div>}
    {message && <div className="note-box delivery-save-message" role="status"><CheckCircle2 size={18}/><span>{message}</span></div>}
    <div className="delivery-settings-grid">
      {groups.map(({ title, description, icon: Icon, ready, fields }) => {
        const count = fields.filter(field => status.configured[field.key]).length;
        return <section className="panel delivery-settings-panel" key={title}>
          <div className="panel-header"><div><h2><Icon size={21}/>{title}</h2><p>{description}</p></div><span className={`badge ${status[ready] ? "good" : "amber"}`}>{status[ready] ? "Configured" : `${count} of ${fields.length} saved`}</span></div>
          <div className="panel-body">
            {fields.map(({ key, label, placeholder, type, hint }) => <form key={key} className="credential-field" onSubmit={event => { event.preventDefault(); void submit(key); }}>
              <div className="credential-label"><label htmlFor={`delivery-${key}`}>{label}</label><span className={`credential-state ${status.configured[key] ? "saved" : ""}`}>{status.configured[key] ? <><CheckCircle2 size={14}/>Saved</> : "Not saved"}</span></div>
              <div className="credential-input-row"><input id={`delivery-${key}`} name={key} value={drafts[key]} type={type} placeholder={status.configured[key] ? "Saved — enter a replacement" : placeholder} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={key === "from" ? 254 : key === "accountSid" || key === "serviceSid" ? 100 : 500} aria-describedby={hint ? `delivery-${key}-hint` : undefined} onChange={event => { setDrafts(current => ({ ...current, [key]: event.target.value })); setMessage(""); }}/><button className="button primary" type="submit" aria-label={`Save ${label}`} disabled={disabled || !!pending || !drafts[key].trim()}>{pending === key ? <LoaderCircle size={16} className="spinner"/> : <Check size={16}/>}Save</button></div>
              {hint && <p className="credential-hint" id={`delivery-${key}-hint`}>{hint}</p>}
            </form>)}
          </div>
          <div className="panel-footer">{status[ready] ? "Required settings are saved. Message delivery has not been tested." : "Each saved field is retained while you finish setup."}</div>
        </section>;
      })}
    </div>
    <div className="delivery-save-all"><p>Blank fields keep their saved values. Saving does not send a message.</p><button className="button" type="button" disabled={disabled || !!pending || !hasChanges} onClick={() => void submit()}>{pending === "all" ? <LoaderCircle size={16} className="spinner"/> : <Check size={16}/>}Save all entered fields</button></div>
  </div>;
}
