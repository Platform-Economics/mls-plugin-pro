import { z } from 'zod';
import type { Profile } from './types';
import { all, deliverySettings, LvrError, now, requireAdmin, type Row } from './store';
import { normalizeContact } from './contact';
import { associationConnectionStatus, readAssociationDirectory } from './association-connection';
import type { DirectoryMember } from './hetibank-directory';
import { memberRevision } from './member-record';

export const ASSOCIATION_SOURCE = { name: 'Association Trestle API', endpoint: 'https://api.cotality.com/trestle/odata' } as const;
const querySchema = z.object({
  q: z.string().trim().max(80).refine(value => !value || value.length >= 2, 'Use at least two characters for a name search.').refine(value => !/[\u0000-\u001f\u007f]/.test(value), 'Control characters are not allowed.').default(''),
  status: z.enum(['all', 'signed_up', 'not_signed_up', 'needs_verification']).default('all'),
  offset: z.number().int().min(0).max(20_000).default(0),
  limit: z.number().int().min(1).max(50).default(25),
}).strict();

function sourceValues(member: DirectoryMember) {
  const email = normalizeContact(member.email || '');
  const phone = normalizeContact(member.phone || '');
  return {
    key: member.key, memberId: member.memberId.trim(), displayName: member.displayName.trim(),
    email: email?.channel === 'email' && /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email.value) ? email.value : '',
    phone: phone?.channel === 'sms' ? phone.value : '',
    licenseNumber: (member.licenseNumber || '').trim(), officeId: (member.officeId || member.officeKey || '').trim(),
    officeName: member.officeName || '', sourceStatus: member.status || '',
    active: member.status?.toLowerCase() === 'active' && !member.absentFromFeedAt,
    sourceUpdatedAt: member.sourceUpdatedAt || null, sourceSyncedAt: member.sourceSyncedAt || null,
  };
}

function eligibility(member: ReturnType<typeof sourceValues>, duplicateId: boolean, emailConflict: boolean) {
  if (!member.memberId || member.memberId.length > 80 || duplicateId) return 'The source needs a unique MLS member ID.';
  if (!member.active) return 'The source membership is inactive or absent from the feed.';
  if (!member.displayName || member.displayName.length > 200) return 'The source needs a valid member name.';
  if (!member.licenseNumber || member.licenseNumber.length > 80) return 'The source needs a valid license number.';
  if (!member.officeId || member.officeId.length > 100) return 'The source needs a valid office identifier.';
  if (!member.email) return 'A registered email is required to enable member access.';
  if (emailConflict) return 'This email is shared with another known member. Update it in the source directory.';
  return '';
}

/**
 * A live, bounded directory view. Only local account bindings are read to show
 * signup state. Viewing/searching a page never imports a roster or grants access.
 */
export async function associationMemberSnapshot(p: Profile, input: unknown = {}) {
  requireAdmin(p);
  const values = querySchema.parse(input);
  const state = await associationConnectionStatus(p);
  const connection = { connected: state.connected, status: state.status, ...(state.message ? { message: state.message } : {}) };
  const settings = await deliverySettings();
  const delivery = { email: !!(settings.apiKey && settings.from), sms: !!(settings.accountSid && settings.authToken && settings.messagingServiceSid) };
  if (!connection.connected && !state.testingMode) return {
    items: [], total: 0, offset: values.offset, limit: values.limit, pageSize: 0, hasMore: false,
    summary: { totalMembers: null, signedUp: 0, notSignedUp: 0, needsVerification: 0, scope: 'page' as const },
    source: { ...ASSOCIATION_SOURCE, endpoint: state.endpoint, retrievedAt: null }, connection, delivery,
  };

  const page = await readAssociationDirectory(p, 'members', { ...(values.q ? { q: values.q } : {}), offset: values.offset, limit: values.limit });
  connection.connected = true;
  connection.status = 'connected';
  // A successful provider read clears the stored error; do not return its old message.
  delete connection.message;
  const sourceMembers = page.items.map(member => sourceValues(member as DirectoryMember));
  const ids = [...new Set(sourceMembers.map(member => member.memberId).filter(Boolean))];
  const local = ids.length ? await all(`WITH requested(member_id) AS (VALUES ${ids.map(() => '(?)').join(',')})
    SELECT requested.member_id AS requested_id,m.*,b.owner_id AS bound_owner,b.member_revision AS bound_revision,b.verified_at AS signed_up_at
    FROM requested LEFT JOIN members m ON m.member_id=requested.member_id LEFT JOIN member_bindings b ON b.member_id=requested.member_id`, ...ids) : [];
  const byId = new Map<string, Row>(local.map(member => [String(member.requested_id), member]));
  // These are known local conflicts only. No directory-wide uniqueness claim is
  // made, and no extra provider page is fetched to calculate adoption counts.
  const emails = [...new Set(sourceMembers.map(member => member.email).filter(Boolean))];
  const phones = [...new Set(sourceMembers.map(member => member.phone).filter(Boolean))];
  const clauses = [emails.length ? `email IN (${emails.map(() => '?').join(',')})` : '', phones.length ? `phone IN (${phones.map(() => '?').join(',')})` : ''].filter(Boolean);
  const contacts = clauses.length ? await all(`SELECT member_id,email,phone,active FROM members WHERE ${clauses.join(' OR ')}`, ...emails, ...phones) : [];
  const items = sourceMembers.map(member => {
    const registered = byId.get(member.memberId);
    const emailConflict = contacts.some(other => other.member_id !== member.memberId && other.email === member.email)
      || sourceMembers.some(other => other.key !== member.key && other.email && other.email === member.email);
    const localPhoneConflict = contacts.some(other => other.member_id !== member.memberId && other.active === 1 && other.phone && other.phone === member.phone);
    const phoneConflict = localPhoneConflict || sourceMembers.some(other => other.key !== member.key && other.phone && other.phone === member.phone);
    const duplicateId = sourceMembers.some(other => other.key !== member.key && other.memberId === member.memberId);
    const reason = eligibility(member, duplicateId, emailConflict);
    const identityMatches = registered && member.active && registered.active === 1 && registered.email === member.email
      && registered.phone === (localPhoneConflict ? '' : member.phone) && registered.license_number === member.licenseNumber && registered.brokerage_id === member.officeId;
    const validBinding = registered?.bound_owner && identityMatches && registered.bound_revision === memberRevision(registered);
    const signupStatus = registered?.bound_owner ? validBinding ? 'signed_up' : 'needs_verification' : 'not_signed_up';
    return {
      key: member.key, memberId: member.memberId, displayName: member.displayName, email: member.email, phone: member.phone,
      licenseNumber: member.licenseNumber, officeId: member.officeId, officeName: member.officeName,
      sourceStatus: member.sourceStatus, sourceUpdatedAt: member.sourceUpdatedAt, sourceSyncedAt: member.sourceSyncedAt,
      signupStatus, signedUpAt: registered?.signed_up_at || null, eligible: !reason,
      eligibilityReason: reason || (phoneConflict ? 'SMS is unavailable because this phone is shared with another known member.' : 'Membership and contact are checked again before an invitation.'),
      canInviteEmail: !reason && delivery.email,
      canInviteSms: !reason && !!member.phone && !phoneConflict && delivery.sms,
    };
  });
  return {
    items: values.status === 'all' ? items : items.filter(member => member.signupStatus === values.status),
    total: page.total, offset: page.offset, limit: page.limit, pageSize: page.items.length, hasMore: page.hasMore,
    summary: {
      totalMembers: page.total,
      signedUp: items.filter(member => member.signupStatus === 'signed_up').length,
      notSignedUp: items.filter(member => member.signupStatus === 'not_signed_up').length,
      needsVerification: items.filter(member => member.signupStatus === 'needs_verification').length,
      scope: 'page' as const,
    },
    source: { name: page.source, endpoint: page.sourceEndpoint || state.endpoint, retrievedAt: page.retrievedAt || now() }, connection, delivery,
  };
}

/** Historical tables remain intact, but bulk importing is no longer offered. */
export async function startAssociationMemberSync(p: Profile) {
  requireAdmin(p);
  throw new LvrError('member_sync_retired', 'Member syncing has been replaced by a live directory connection. Connect the member directory and refresh the page.', 410);
}
export async function advanceAssociationMemberSync(p: Profile, _input: unknown) {
  return startAssociationMemberSync(p);
}
