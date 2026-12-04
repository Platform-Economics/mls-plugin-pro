import { z } from 'zod';
import type { Profile } from './types';
import type { Row } from './store';
import { first, run, database, now, uid, LvrError, requireContact, requireMember, policiesFor, profileFor, deliverySettings, publicInvitation, siteUrl, vaultKey } from './store';
import { randomToken, sha256, sealSecret, openSecret } from './security';
import { sendEmail } from './providers';
import { MEMBER_REVISION_SQL } from './member-record';

const idSchema=z.object({id:z.string().uuid()}).strict();
// A verified binding is authoritative, including when the ChatGPT and registry
// emails differ. Stale bindings cannot regain authority through legacy matching.
const activeAgentMemberSql=`SELECT m.* FROM profiles ap
  LEFT JOIN member_bindings b ON b.owner_id=ap.user_id
  JOIN members m ON m.member_id=COALESCE(b.member_id,ap.member_id)
  WHERE m.active=1 AND (
    (b.owner_id IS NOT NULL AND b.member_revision=${MEMBER_REVISION_SQL})
    OR (b.owner_id IS NULL AND m.email=ap.email AND m.license_number=ap.license_number)
  )`;
async function agentInvitation(p:Profile,id:string) {
  const r=await first('SELECT i.*,p.display_name AS agent_name FROM invitations i JOIN profiles p ON p.user_id=i.agent_id WHERE i.id=? AND i.agent_id=?',id,p.userId);
  if(!r)throw new LvrError('invitation_not_found','The invitation is not in your workspace.',404);
  return r;
}
async function invitationDraft(p:Profile,r:Row) {
  const token=await openSecret(r.token_cipher,vaultKey()),invitationUrl=`${siteUrl()}/invite?token=${encodeURIComponent(token)}`;
  const subject=`${p.displayName} invited you to connect in LVR`;
  const body=`Hi ${r.client_name},\n\n${p.displayName} has invited you to connect for your home search in LVR for the Las Vegas REALTORS.\n\nReview and accept this invitation: ${invitationUrl}\n\nSign in with ${r.email}. Accepting links your home-search workspace to this agent. It does not sign a representation or purchase agreement, and it does not replace another agent without your choice.\n\nThis invitation expires ${new Date(r.expires_at).toUTCString()}.\n\n${p.displayName}`;
  return {invitation:publicInvitation({...r,agent_name:p.displayName}),invitationUrl,emailDraft:{to:r.email,subject,body,mailtoUrl:`mailto:${encodeURIComponent(r.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`},connectedEmailInstructions:'When the client and recipient are confirmed, use the user’s connected Gmail or Outlook send capability. Preparing this draft does not send email. Record only the actual returned message identifier using record_external_invitation_send; that status is reported, not independently verified by LVR.'};
}
export async function invitationAction(p:Profile,action:string,input:unknown):Promise<unknown> {
  // An owner may always revoke a pending invitation, even after membership or invitation permission is removed.
  if(action==='revoke_invitation') {
    const v=idSchema.parse(input);const r=await agentInvitation(p,v.id);
    if(r.status==='accepted')throw new LvrError('accepted_invitation','This invitation is already accepted; revoking it cannot disconnect a client.');
    const change=await run('UPDATE invitations SET status=? WHERE id=? AND agent_id=? AND status<>?','revoked',v.id,p.userId,'accepted');
    if(!change.meta.changes)throw new LvrError('status_conflict','This invitation was accepted while the request was being processed.',409);
    return {revoked:true};
  }
  if(action==='inspect_invitation'||action==='accept_invitation') {
    const v=z.object({token:z.string().min(20).max(160),consent:z.boolean().optional()}).strict().parse(input);
    const tokenHash=await sha256(v.token);
    const r=await first('SELECT i.*,p.display_name AS agent_name,p.member_id,p.license_number,p.email AS agent_email,p.brokerage_id FROM invitations i JOIN profiles p ON p.user_id=i.agent_id WHERE i.token_hash=?',tokenHash);
    if(!r||r.expires_at<now()||['revoked','expired'].includes(r.status))throw new LvrError('invitation_unavailable','This invitation is invalid, expired, or revoked.',404);
    if(p.email!==r.email)throw new LvrError('recipient_mismatch','Sign in with the email address this invitation was sent to.',403);
    const member=await first(`${activeAgentMemberSql} AND ap.user_id=?`,r.agent_id);
    if(!member)throw new LvrError('agent_not_active','The inviting agent’s membership is no longer active.',403);
    const agent=await profileFor({userId:r.agent_id,email:r.agent_email,displayName:r.agent_name,fullName:r.agent_name});
    await requireMember(agent);
    if(!(await policiesFor(agent)).effective.allowClientInvites)throw new LvrError('invites_disabled','The inviting agent’s broker or association has disabled new client connections.',403);
    const current=await first('SELECT r.*,p.display_name AS agent_name FROM relationships r JOIN profiles p ON p.user_id=r.agent_id WHERE r.client_id=? AND r.status=?',p.userId,'active');
    if(action==='inspect_invitation')return {invitation:{clientName:r.client_name,email:r.email,agentName:r.agent_name,memberId:member.member_id,brokerageId:member.brokerage_id,expiresAt:r.expires_at,status:r.status},existingAgent:current?{name:current.agent_name,sameAgent:current.agent_id===r.agent_id}:null};
    if(v.consent!==true)throw new LvrError('consent_required','Accepting an agent connection requires your explicit choice.');
    if(current&&current.agent_id!==r.agent_id)throw new LvrError('existing_agent','You already have an active agent connection. This invitation will not replace it.',409);
    if(current)return {accepted:true,agentName:r.agent_name,existingConnection:true};
    const at=now();
    // D1 batch is transactional. The unique client primary key prevents concurrent invitations from reassigning the relationship.
    await database().batch([
      database().prepare(`INSERT OR IGNORE INTO relationships (client_id,agent_id,invitation_id,client_name,email,status,accepted_at)
        SELECT ?,i.agent_id,i.id,i.client_name,i.email,?,? FROM invitations i
        WHERE i.id=? AND i.token_hash=? AND i.email=? AND i.expires_at>? AND i.status NOT IN (?,?)
          AND EXISTS (${activeAgentMemberSql} AND ap.user_id=i.agent_id)`).bind(p.userId,'active',at,r.id,tokenHash,p.email,at,'revoked','expired'),
      database().prepare('UPDATE invitations SET status=?,accepted_at=? WHERE id=? AND EXISTS (SELECT 1 FROM relationships WHERE client_id=? AND invitation_id=?)').bind('accepted',at,r.id,p.userId,r.id),
    ]);
    const accepted=await first('SELECT * FROM relationships WHERE client_id=?',p.userId);
    if(!accepted)throw new LvrError('invitation_unavailable','The invitation or inviting agent’s verification changed before acceptance. No connection was created.',409);
    if(accepted?.agent_id!==r.agent_id)throw new LvrError('existing_agent','A different agent connection already exists. It was not changed.',409);
    return {accepted:true,agentName:r.agent_name};
  }
  await requireContact(p);
  const policy=(await policiesFor(p)).effective;
  if(!policy.allowClientInvites)throw new LvrError('invites_disabled','Client invitations are disabled by your broker or association.',403);
  if(action==='prepare_invitation') {
    const v=z.object({email:z.string().trim().email().max(254).transform(s=>s.toLowerCase()),clientName:z.string().trim().min(1).max(120)}).strict().parse(input);
    if(v.email===p.email)throw new LvrError('self_invitation','Invite a client using their own email address.');
    const current=await first('SELECT * FROM relationships WHERE email=? AND status=?',v.email,'active');
    if(current&&current.agent_id!==p.userId)throw new LvrError('client_already_connected','This client already has an active agent connection. It will not be reassigned.',409);
    if(current)throw new LvrError('client_already_connected','This client is already connected to you.');
    const existing=await first('SELECT * FROM invitations WHERE agent_id=? AND email=? AND expires_at>? AND status NOT IN (?,?,?) ORDER BY created_at DESC LIMIT 1',p.userId,v.email,now(),'revoked','expired','accepted');
    if(existing)return invitationDraft(p,existing);
    const token=randomToken(32),id=uid(),created=now(),expires=new Date(Date.now()+7*86400_000).toISOString();
    await run('INSERT INTO invitations (id,agent_id,email,client_name,token_hash,token_cipher,status,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)',id,p.userId,v.email,v.clientName,await sha256(token),await sealSecret(token,vaultKey()),'prepared',created,expires);
    return invitationDraft(p,await agentInvitation(p,id));
  }
  if(action==='send_invitation') {
    const v=z.object({id:z.string().uuid(),confirmed:z.literal(true)}).strict().parse(input),r=await agentInvitation(p,v.id);
    if(r.expires_at<now()||['accepted','revoked'].includes(r.status))throw new LvrError('invitation_unavailable','This invitation cannot be sent.');
    if(['submitted','reported_sent','sending','submission_unknown'].includes(r.status))return {status:r.status,submitted:r.status==='submitted',providerId:r.provider_id,message:'This send request has already been processed. Its status is preserved to avoid duplicate messages.'};
    const c=await deliverySettings();if(!(c.apiKey&&c.from))throw new LvrError('email_service_required','Configure direct email delivery, or send the prepared invitation with your connected email app.');
    const claim=await run('UPDATE invitations SET status=? WHERE id=? AND agent_id=? AND status=?','sending',v.id,p.userId,'prepared');
    if(!claim.meta.changes)throw new LvrError('send_in_progress','This invitation is already being processed.',409);
    try {
      const draft=await invitationDraft(p,r),receipt=await sendEmail({apiKey:c.apiKey,from:c.from},{to:r.email,subject:draft.emailDraft.subject,text:draft.emailDraft.body,idempotencyKey:`lvr-invitation-${r.id}`});
      await run('UPDATE invitations SET status=?,provider_id=? WHERE id=? AND status=?','submitted',receipt.providerId,r.id,'sending');
      return {status:'submitted',submitted:true,providerId:receipt.providerId,message:'The email provider accepted the invitation. Delivery and client acceptance are separate statuses.'};
    } catch(e) {await run('UPDATE invitations SET status=? WHERE id=? AND status=?','submission_unknown',r.id,'sending');throw e;}
  }
  if(action==='record_external_invitation_send') {
    const v=z.object({id:z.string().uuid(),provider:z.enum(['gmail','outlook','other']),messageId:z.string().min(1).max(250),confirmed:z.literal(true)}).strict().parse(input);
    const r=await agentInvitation(p,v.id);if(r.status!=='prepared')throw new LvrError('status_conflict','Only a prepared invitation can be marked as externally sent.');
    const change=await run('UPDATE invitations SET status=?,provider_id=? WHERE id=? AND agent_id=? AND status=?','reported_sent',`${v.provider}:${v.messageId}`,v.id,p.userId,'prepared');
    if(!change.meta.changes)throw new LvrError('status_conflict','This invitation changed while the receipt was being recorded.',409);
    return {status:'reported_sent',independentlyVerified:false,message:'External send receipt recorded. LVR has not independently verified delivery.'};
  }
  throw new LvrError('unknown_action','Unknown invitation action.');
}
