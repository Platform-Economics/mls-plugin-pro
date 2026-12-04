import type { Profile } from './types';
import { first, LvrError, type Row } from './store';
import { normalizeContact } from './contact';
import { MEMBER_REVISION_SQL, memberRevision } from './member-record';
import { readAssociationMemberForVerification, assertCurrentMemberCredentialAuthority } from './association-connection';
import { usableSourcePhone } from './member-source-access';

const membershipRequired = () => new LvrError('membership_required', 'Verify your member record before using listing feeds or client invitations.', 403);
const membershipChanged = () => new LvrError('membership_changed', 'Your MLS membership details changed. Verify your registered contact again before continuing.', 403);

async function boundIdentity(p: Profile): Promise<Row> {
  const member = await first(`SELECT m.*,b.member_revision AS authorized_revision
    FROM member_bindings b JOIN members m ON m.member_id=b.member_id
    WHERE b.owner_id=? AND b.member_id=? AND m.active=1 AND b.member_revision=${MEMBER_REVISION_SQL}`,
    p.userId, p.memberId);
  if (!member || p.memberId !== member.member_id || p.licenseNumber !== member.license_number || p.brokerageId !== member.brokerage_id || (p.role !== 'admin' && p.role !== member.role)) throw membershipRequired();
  return member;
}

/**
 * Protected operations check one existing verified identity against the source.
 * This read grants no role, imports no roster, and never treats a failed source
 * request as proof of inactivity or as permission to use a saved identity.
 */
export async function assertCurrentMemberAuthority(p: Profile): Promise<void> {
  const ownConnection=await first("SELECT id FROM integrations WHERE owner_id=? AND kind='trestle'",p.userId);
  if(ownConnection){await assertCurrentMemberCredentialAuthority(p);return;}
  if (p.membershipStatus !== 'active' || !p.memberId) throw membershipRequired();
  const member = await boundIdentity(p);
  let source;
  try { source = await readAssociationMemberForVerification(member.member_id); }
  catch {
    throw new LvrError('membership_source_unavailable', 'The association member connection could not verify your current access. Try again when the connection is available.', 503);
  }
  if (source.status?.toLowerCase() !== 'active' || source.absentFromFeedAt) throw new LvrError('membership_not_active', 'Your MLS membership is not active in the connected directory. Contact your association before continuing.', 403);
  const email = normalizeContact(source.email || '');
  const phone = await usableSourcePhone(member.member_id, source.phone || '');
  if (source.memberId.trim() !== member.member_id || email?.channel !== 'email' || email.value !== member.email ||
      phone !== member.phone || (source.licenseNumber || '').trim() !== member.license_number ||
      (source.officeId || source.officeKey || '').trim() !== member.brokerage_id) throw membershipChanged();
  // Reject a local revocation, binding replacement or identity change that
  // occurred while the authoritative request was in flight.
  const current = await boundIdentity(p);
  if (memberRevision(current) !== memberRevision(member)) throw membershipChanged();
}
