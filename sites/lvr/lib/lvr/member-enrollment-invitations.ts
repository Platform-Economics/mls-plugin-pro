import { z } from 'zod';
import type { Profile } from './types';
import { deliverySettings, first, LvrError, log, now, requireAdmin, run, siteUrl, uid, type Row } from './store';
import { readAssociationMember } from './association-connection';
import { provisionVerifiedSourceMember } from './member-source-access';
import { memberRevision, MEMBER_REVISION_SQL } from './member-record';
import { sendEmail, sendSmsInvitation } from './providers';
import { sha256 } from './security';

const prepareSchema = z.object({ memberKey: z.string().min(1).max(255), channel: z.enum(['email', 'sms']) }).strict();
const sendSchema = z.object({ invitationId: z.string().uuid(), confirmed: z.literal(true) }).strict();
const INVITATION_LIFETIME = 15 * 60_000;
/** Resolve this one member again for each preview/send; no cached roster fallback. */
async function sourceRecipient(p: Profile, sourceKey: string, channel: 'email' | 'sms') {
  const source = await readAssociationMember(p, sourceKey);
  if (source.key !== sourceKey) throw new LvrError('source_member_mismatch', 'The source did not confirm that member. Refresh the directory.', 409);
  const member = await provisionVerifiedSourceMember(source);
  const target = String(channel === 'email' ? member.email : member.phone);
  if (!target) throw new LvrError('member_contact_unavailable', `A registered ${channel === 'email' ? 'email address' : 'phone number'} is required for this invitation.`, 409);
  const conflict = await first(`SELECT member_id FROM members WHERE member_id<>? AND ${channel === 'email' ? 'email' : 'phone'}=? LIMIT 1`, member.member_id, target);
  if (conflict) throw new LvrError('member_contact_unavailable', 'This contact is shared with another known member. Update it in the source directory.', 409);
  const revision = await sha256(JSON.stringify([source.key, member.member_id, member.display_name, member.email, member.phone, member.license_number, member.brokerage_id, Number(member.active), source.sourceUpdatedAt || null]));
  const verified: Row = { ...member, source_key: source.key };
  return { member: verified, target, revision };
}

function publicInvitation(row: Row) {
  return { id: row.id, memberId: row.member_id, displayName: row.display_name, channel: row.channel, to: row.target, subject: row.subject, text: row.body, status: row.status };
}

export async function prepareMemberEnrollmentInvitation(p: Profile, input: unknown) {
  requireAdmin(p);
  const values = prepareSchema.parse(input);
  const { member, target, revision } = await sourceRecipient(p, values.memberKey, values.channel);
  const settings = await deliverySettings();
  if (values.channel === 'email' && !(settings.apiKey && settings.from)) throw new LvrError('email_service_required', 'Configure SendGrid in SMS & email before inviting members by email.', 503);
  if (values.channel === 'sms' && !(settings.accountSid && settings.authToken && settings.messagingServiceSid)) throw new LvrError('sms_service_required', 'Configure a Twilio Messaging Service in SMS & email before inviting members by SMS.', 503);
  const recent = await first('SELECT * FROM member_enrollment_invitations WHERE owner_id=? AND source_key=? AND channel=? AND source_revision=? AND expires_at>? ORDER BY created_at DESC LIMIT 1', p.userId, values.memberKey, values.channel, revision, now());
  if (recent) return { invitation: publicInvitation(recent) };
  const subject = 'Connect with your buyers on ChatGPT with LVR';
  const url = new URL('/', siteUrl());
  url.searchParams.set('member', member.member_id);
  const text = values.channel === 'sms'
    ? `LVR invitation for ${member.display_name}: Connect with your buyers on ChatGPT. Open ${url.href} and verify your MLS ID and registered contact to get started.`
    : `Hi ${member.display_name},\n\nYour association invites you to connect with your buyers on ChatGPT through LVR for the Las Vegas REALTORS.\n\nGet started: ${url.href}\n\nSign in and verify your MLS ID (${member.member_id}) using your registered phone number or email. This invitation does not grant account access; verification is required.\n\nLVR for the Las Vegas REALTORS`;
  const id = uid(), created = now();
  await run('INSERT INTO member_enrollment_invitations (id,owner_id,source_key,member_id,display_name,channel,target,source_revision,subject,body,status,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', id, p.userId, member.source_key, member.member_id, member.display_name, values.channel, target, revision, subject, text, 'prepared', created, new Date(Date.now() + INVITATION_LIFETIME).toISOString());
  return { invitation: publicInvitation((await first('SELECT * FROM member_enrollment_invitations WHERE id=?', id))!) };
}

export async function sendMemberEnrollmentInvitation(p: Profile, input: unknown) {
  requireAdmin(p);
  const values = sendSchema.parse(input);
  const invitation = await first('SELECT * FROM member_enrollment_invitations WHERE id=? AND owner_id=?', values.invitationId, p.userId);
  if (!invitation) throw new LvrError('invitation_not_found', 'This member invitation is not in your workspace.', 404);
  if (['sending', 'submitted', 'submission_unknown'].includes(invitation.status)) return {
    status: invitation.status, submitted: invitation.status === 'submitted', providerId: invitation.provider_id || null,
    message: 'This send request has already been processed. Its status is preserved to avoid duplicate messages.',
  };
  if (invitation.status !== 'prepared' || invitation.expires_at <= now()) throw new LvrError('invitation_expired', 'Prepare a new invitation to review the current source contact.', 409);
  const channel = invitation.channel as 'email' | 'sms';
  const current = await sourceRecipient(p, invitation.source_key, channel);
  if (current.revision !== invitation.source_revision || current.target !== invitation.target) throw new LvrError('member_contact_changed', 'The source member record changed. Prepare a new invitation and review its recipient.', 409);
  const settings = await deliverySettings();
  if (channel === 'email' && !(settings.apiKey && settings.from)) throw new LvrError('email_service_required', 'Configure SendGrid before sending this invitation.', 503);
  if (channel === 'sms' && !(settings.accountSid && settings.authToken && settings.messagingServiceSid)) throw new LvrError('sms_service_required', 'Configure Twilio Messaging before sending this invitation.', 503);
  const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
  const claim = await run(`UPDATE member_enrollment_invitations SET status='sending' WHERE id=? AND owner_id=? AND status='prepared' AND expires_at>?
    AND EXISTS(SELECT 1 FROM members m WHERE m.member_id=? AND m.active=1 AND ${MEMBER_REVISION_SQL}=?)
    AND NOT EXISTS(SELECT 1 FROM members other WHERE other.member_id<>? AND (?='email' AND other.email=? OR ?='sms' AND other.phone=?))
    AND NOT EXISTS(SELECT 1 FROM member_enrollment_invitations other WHERE other.id<>? AND other.source_key=? AND other.channel=? AND other.status IN ('sending','submitted','submission_unknown') AND other.created_at>?)`, invitation.id, p.userId, now(), current.member.member_id, memberRevision(current.member), current.member.member_id, channel, current.target, channel, current.target, invitation.id, invitation.source_key, channel, since);
  if (!claim.meta.changes) throw new LvrError('invitation_already_processed', 'This member already has a recent invitation on this channel. Check its status before sending again.', 409);
  try {
    const receipt = channel === 'email'
      ? await sendEmail({ apiKey: settings.apiKey, from: settings.from }, { to: invitation.target, subject: invitation.subject, text: invitation.body, idempotencyKey: `lvr-member-${invitation.id}` })
      : await sendSmsInvitation({ accountSid: settings.accountSid, authToken: settings.authToken, messagingServiceSid: settings.messagingServiceSid }, { to: invitation.target, text: invitation.body });
    await run("UPDATE member_enrollment_invitations SET status='submitted',provider_id=?,submitted_at=? WHERE id=? AND status='sending'", receipt.providerId, now(), invitation.id);
    await log(p, 'association_member_invitation', 'submitted', `${channel} invitation submitted for MLS member ${invitation.member_id}.`);
    return { status: 'submitted', submitted: true, providerId: receipt.providerId, message: 'The provider accepted the invitation. Delivery and member signup are separate statuses.' };
  } catch (error) {
    // A timeout may happen after a provider accepted a message. Never auto-retry.
    await run("UPDATE member_enrollment_invitations SET status='submission_unknown' WHERE id=? AND status='sending'", invitation.id);
    await log(p, 'association_member_invitation', 'submission_unknown', channel);
    throw error;
  }
}
