import { z } from 'zod';
import type { ChatGPTUser } from '@/app/chatgpt-auth';
import { database, deliverySettings, first, LvrError, log, now, profileFor, run, uid, vaultKey } from './store';
import { maskContact, normalizeContact } from './contact';
import { MEMBER_REVISION_SQL, memberRevision } from './member-record';
import { checkPhoneCode, sendEmail, sendPhoneCode } from './providers';
import { sha256 } from './security';
import { refreshMemberForAccess } from './member-source-access';

const CODE_LIFETIME = 10 * 60_000;
const ACCESS_LIFETIME = 12 * 60 * 60_000;
const RESEND_DELAY = 60_000;
const MAX_ATTEMPTS = 5;
const startSchema = z.object({ memberId: z.string().trim().min(1).max(80), contact: z.string().trim().min(1).max(254) }).strict();
const completeSchema = z.object({ challengeId: z.string().uuid(), code: z.string().trim().regex(/^\d{6}$/, 'Enter the six-digit code.') }).strict();
export interface AccessState {
  authenticated: boolean; canOpenDashboard: boolean;
  accessKind: 'admin' | 'member' | 'client' | 'setup' | 'none'; memberId: string; expiresAt: string | null;
}

const noAccess = (authenticated: boolean): AccessState => ({ authenticated, canOpenDashboard: false, accessKind: 'none', memberId: '', expiresAt: null });
const mismatch = () => new LvrError('member_contact_mismatch', 'We could not verify that combination. Use your MLS ID and a phone number or email registered with your association.', 403);
const invalidCode = () => new LvrError('invalid_code', 'That code is incorrect, expired, or already used. Check the latest code or request a new one.', 400);

export async function getAccessState(user: ChatGPTUser | null): Promise<AccessState> {
  if (!user) return noAccess(false);
  const profile = await profileFor(user);
  // The platform-authenticated owner can configure the registry and delivery services.
  if (profile.role === 'admin') return { authenticated: true, canOpenDashboard: true, accessKind: 'admin', memberId: profile.memberId, expiresAt: null };
  // A consumer's accepted connection is separate from professional membership access.
  if (profile.role === 'consumer') return { authenticated: true, canOpenDashboard: true, accessKind: 'client', memberId: '', expiresAt: null };
  if(profile.membershipMethod==='credential')return {authenticated:true,canOpenDashboard:true,accessKind:profile.membershipStatus==='active'?'member':'setup',memberId:profile.memberId,expiresAt:null};
  const access = await first(`SELECT a.* FROM dashboard_access a JOIN member_bindings b ON b.owner_id=a.owner_id AND b.member_id=a.member_id JOIN members m ON m.member_id=a.member_id
    WHERE a.owner_id=? AND a.expires_at>? AND m.active=1 AND a.member_revision=${MEMBER_REVISION_SQL} AND b.member_revision=a.member_revision`, user.userId, now());
  return access ? { authenticated: true, canOpenDashboard: true, accessKind: 'member', memberId: access.member_id, expiresAt: access.expires_at } : {authenticated:true,canOpenDashboard:true,accessKind:'setup',memberId:'',expiresAt:null};
}

export async function requireDashboardAccess(user: ChatGPTUser,options:{allowSetup?:boolean}={}): Promise<AccessState> {
  const state = await getAccessState(user);
  if (!state.canOpenDashboard || (state.accessKind==='setup'&&!options.allowSetup)) throw new LvrError('member_access_required', 'Verify your Trestle credentials or your registered MLS contact before using member features.', 403);
  return state;
}

function newCode(): string {
  // Rejection sampling avoids bias when mapping random bytes to six decimal digits.
  const numbers = new Uint32Array(1), limit = Math.floor(0x100000000 / 1_000_000) * 1_000_000;
  do { crypto.getRandomValues(numbers); } while (numbers[0] >= limit);
  return String(numbers[0] % 1_000_000).padStart(6, '0');
}

export async function startMemberAccess(user: ChatGPTUser, input: unknown) {
  const values = startSchema.parse(input), contact = normalizeContact(values.contact);
  if (!contact) throw new LvrError('invalid_contact', 'Enter a valid email address or phone number, including a country code for numbers outside the US.');
  const profile = await profileFor(user), created = now();
  // Failed lookups are limited too; an MLS ID never reveals contact details.
  const recent = await first('SELECT COUNT(*) AS n FROM audit_events WHERE owner_id=? AND action=? AND created_at>?', user.userId, 'member_access_request', new Date(Date.now() - 3600_000).toISOString());
  if ((recent?.n || 0) >= 10) throw new LvrError('rate_limited', 'Too many verification requests. Please try again later.', 429);
  await log(profile, 'member_access_request', 'requested');
  const member = await refreshMemberForAccess(values.memberId, contact);
  if (!member || (contact.channel === 'email' ? String(member.email).toLowerCase() !== contact.value : member.phone !== contact.value)) throw mismatch();
  const binding = await first('SELECT * FROM member_bindings WHERE member_id=? OR owner_id=?', values.memberId, user.userId);
  if (binding && (binding.owner_id !== user.userId || binding.member_id !== values.memberId)) throw new LvrError('member_already_linked', 'This member or account already has a verified connection. Contact the workspace administrator to update it.', 409);

  const settings = await deliverySettings();
  const sendText = !!(member.phone && settings.accountSid && settings.authToken && settings.serviceSid);
  const sendMail = !!(member.email && settings.apiKey && settings.from);
  if (!sendText && !sendMail) throw new LvrError('verification_delivery_unavailable', 'Verification email and text delivery are unavailable. Ask the workspace administrator to check delivery settings.', 503);

  const id = uid(), expiresAt = new Date(Date.now() + CODE_LIFETIME).toISOString(), resendAt = new Date(Date.now() + RESEND_DELAY).toISOString();
  const code = sendMail ? newCode() : '';
  const hash = code ? await sha256(`${id}:${user.userId}:${code}:${vaultKey()}`) : '';
  // Atomic reservation covers the user, member, and destination, including simultaneous requests.
  const claimed = await run(`INSERT INTO member_access_challenges (id,owner_id,member_id,channel,target,member_revision,code_hash,status,attempts,expires_at,created_at)
    SELECT ?,?,?,?,?,?,?,'sending',0,?,? WHERE NOT EXISTS (
      SELECT 1 FROM member_access_challenges WHERE (owner_id=? OR member_id=? OR target=?) AND created_at>?)
    AND (SELECT COUNT(*) FROM member_access_challenges WHERE (owner_id=? OR member_id=? OR target=?) AND created_at>?)<5`,
    id, user.userId, member.member_id, contact.channel, contact.value, memberRevision(member), hash, expiresAt, created,
    user.userId, member.member_id, contact.value, new Date(Date.now() - RESEND_DELAY).toISOString(),
    user.userId, member.member_id, contact.value, new Date(Date.now() - 3600_000).toISOString());
  if (!claimed.meta.changes) throw new LvrError('rate_limited', 'Wait one minute before requesting another code. Codes are limited to five per hour.', 429);
  await run(`UPDATE member_access_challenges SET status='superseded' WHERE id<>? AND (owner_id=? OR member_id=? OR target=?) AND status IN ('pending','sending','verifying')`, id, user.userId, member.member_id, contact.value);
  try {
    const [sms, email] = await Promise.allSettled([
      sendText ? sendPhoneCode({ accountSid: settings.accountSid, authToken: settings.authToken, serviceSid: settings.serviceSid }, member.phone) : null,
      sendMail ? sendEmail({ apiKey: settings.apiKey, from: settings.from }, { to: member.email, subject: 'Your LVR access code', text: `Your LVR access code is ${code}. It expires in 10 minutes. Use it only on the LVR access page. If you did not request this code, ignore this message.`, idempotencyKey: `lvr-access-${id}` }) : null,
    ]);
    const submitted = { sms: sms.status === 'fulfilled' ? sms.value?.providerId ?? null : null, email: email.status === 'fulfilled' ? email.value?.providerId ?? null : null };
    if (!submitted.sms && !submitted.email) throw new LvrError('verification_delivery_failed', 'Neither verification message could be submitted. Ask the workspace administrator to check delivery settings.', 503);
    const pending = await run("UPDATE member_access_challenges SET status='pending',provider_id=?,code_hash=? WHERE id=? AND status='sending'", JSON.stringify(submitted), submitted.email ? hash : '', id);
    if (!pending.meta.changes) throw invalidCode();
    const destinations = [
      ...(submitted.email ? [{channel:'email' as const, maskedContact:maskContact({channel:'email',value:member.email})}] : []),
      ...(submitted.sms ? [{channel:'sms' as const, maskedContact:maskContact({channel:'sms',value:member.phone})}] : []),
    ];
    await log(profile, 'member_access_delivery', 'submitted', destinations.map(item => item.channel).join(','));
    return { challengeId: id, ...destinations[0], destinations, expiresAt, resendAt };

  } catch (error) {
    await run("UPDATE member_access_challenges SET status='failed' WHERE id=? AND status='sending'", id);
    throw error;
  }
}

export async function completeMemberAccess(user: ChatGPTUser, input: unknown) {
  const values = completeSchema.parse(input);
  const challenge = await first('SELECT * FROM member_access_challenges WHERE id=? AND owner_id=?', values.challengeId, user.userId);
  if (!challenge || challenge.status !== 'pending' || challenge.expires_at <= now() || challenge.attempts >= MAX_ATTEMPTS) throw invalidCode();
  const registered = await first('SELECT * FROM members WHERE member_id=? AND active=1', challenge.member_id);
  if (!registered || memberRevision(registered) !== challenge.member_revision) throw invalidCode();
  const claimed = await run("UPDATE member_access_challenges SET status='verifying',attempts=attempts+1 WHERE id=? AND owner_id=? AND status='pending' AND attempts<? AND expires_at>?", values.challengeId, user.userId, MAX_ATTEMPTS, now());
  if (!claimed.meta.changes) throw invalidCode();
  let verified = false;
  let verifiedChannel = challenge.channel as 'email' | 'sms';
  try {
    const receipts = typeof challenge.provider_id === 'string' && challenge.provider_id.startsWith('{')
      ? JSON.parse(challenge.provider_id) as {sms: string | null; email: string | null}
      : null;
    if (challenge.code_hash && (receipts?.email || (!receipts && challenge.channel === 'email'))) {
      const hash = await sha256(`${challenge.id}:${user.userId}:${values.code}:${vaultKey()}`);
      let difference = hash.length ^ challenge.code_hash.length;
      for (let i = 0; i < hash.length; i++) difference |= hash.charCodeAt(i) ^ (challenge.code_hash.charCodeAt(i) || 0);
      verified = difference === 0;
      if (verified) verifiedChannel = 'email';
    }
    if (!verified && (receipts?.sms || (!receipts && challenge.channel === 'sms'))) {
      const c = await deliverySettings();
      verified = (await checkPhoneCode({ accountSid: c.accountSid, authToken: c.authToken, serviceSid: c.serviceSid }, receipts ? registered.phone : challenge.target, values.code)).verified;
      if (verified) verifiedChannel = 'sms';
    }
  } catch (error) {
    await run("UPDATE member_access_challenges SET status=CASE WHEN attempts>=? THEN 'locked' ELSE 'pending' END WHERE id=? AND status='verifying'", MAX_ATTEMPTS, challenge.id);
    throw error;
  }

  if (!verified) {
    await run("UPDATE member_access_challenges SET status=CASE WHEN attempts>=? THEN 'locked' ELSE 'pending' END WHERE id=? AND status='verifying'", MAX_ATTEMPTS, challenge.id);
    throw invalidCode();
  }

  // Recheck the exact source after verifying the code and immediately before
  // granting access. Neither the old roster nor a prior source read is enough.
  let member;
  try {
    member = await refreshMemberForAccess(challenge.member_id, { channel: challenge.channel === 'sms' ? 'sms' : 'email', value: challenge.target });
    if (memberRevision(member) !== challenge.member_revision) throw invalidCode();
  } catch (error) {
    await run("UPDATE member_access_challenges SET status='failed' WHERE id=? AND status='verifying'", challenge.id);
    throw error;
  }

  const verifiedAt = now(), expiresAt = new Date(Date.now() + ACCESS_LIFETIME).toISOString();
  const db = database();
  try {
    // D1 batch is transactional. All grants recheck registry revision and the claimed challenge.
    // A unique member binding prevents two accounts from acquiring the same member concurrently.
    const results = await db.batch([
      db.prepare(`INSERT INTO member_bindings (owner_id,member_id,member_revision,verified_at)
        SELECT c.owner_id,c.member_id,c.member_revision,? FROM member_access_challenges c JOIN members m ON m.member_id=c.member_id
        WHERE c.id=? AND c.owner_id=? AND c.status='verifying' AND c.expires_at>? AND m.active=1 AND c.member_revision=${MEMBER_REVISION_SQL}
        ON CONFLICT(owner_id) DO UPDATE SET member_revision=excluded.member_revision,verified_at=excluded.verified_at WHERE member_bindings.member_id=excluded.member_id`).bind(verifiedAt, challenge.id, user.userId, verifiedAt),
      db.prepare(`INSERT INTO dashboard_access (owner_id,member_id,member_revision,challenge_id,verified_at,expires_at)
        SELECT b.owner_id,b.member_id,b.member_revision,c.id,?,? FROM member_bindings b JOIN member_access_challenges c ON c.owner_id=b.owner_id AND c.member_id=b.member_id AND c.member_revision=b.member_revision JOIN members m ON m.member_id=c.member_id
        WHERE c.id=? AND c.owner_id=? AND c.status='verifying' AND c.expires_at>? AND m.active=1 AND c.member_revision=${MEMBER_REVISION_SQL}
        ON CONFLICT(owner_id) DO UPDATE SET member_id=excluded.member_id,member_revision=excluded.member_revision,challenge_id=excluded.challenge_id,verified_at=excluded.verified_at,expires_at=excluded.expires_at`).bind(verifiedAt, expiresAt, challenge.id, user.userId, verifiedAt),
      db.prepare(`UPDATE profiles SET member_id=?,license_number=?,brokerage_id=?,display_name=?,
        phone_verified=CASE WHEN ?='sms' THEN 1 WHEN phone=? THEN phone_verified ELSE 0 END,phone=?,
        contact_email_verified=CASE WHEN ?='email' OR email=? THEN 1 WHEN contact_email=? THEN contact_email_verified ELSE 0 END,contact_email=?,updated_at=?
        WHERE user_id=? AND EXISTS(SELECT 1 FROM dashboard_access WHERE owner_id=? AND challenge_id=?)`).bind(member.member_id, member.license_number, member.brokerage_id, member.display_name, verifiedChannel, member.phone, member.phone, verifiedChannel, member.email, member.email, member.email, verifiedAt, user.userId, user.userId, challenge.id),
      db.prepare("UPDATE member_access_challenges SET status='verified' WHERE id=? AND status='verifying' AND EXISTS(SELECT 1 FROM dashboard_access WHERE owner_id=? AND challenge_id=?)").bind(challenge.id, user.userId, challenge.id),
    ]);
    if (!results[3].meta.changes) throw invalidCode();
  } catch (error) {
    await run("UPDATE member_access_challenges SET status='failed' WHERE id=? AND status='verifying'", challenge.id);
    if (error instanceof LvrError) throw error;
    // Do not expose provider credentials, database constraint names, or other account identifiers.
    throw new LvrError('member_already_linked', 'This member or account already has a verified connection. Contact the workspace administrator to update it.', 409);
  }
  await log(await profileFor(user), 'member_access_verified', 'verified');
  return { verified: true as const, dashboardUrl: '/dashboard', expiresAt };
}
