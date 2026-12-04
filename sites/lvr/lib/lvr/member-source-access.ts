import type { DirectoryMember } from './hetibank-directory';
import type { MemberContact } from './contact';
import { normalizeContact } from './contact';
import { readAssociationMemberForVerification } from './association-connection';
import { first, LvrError, now, run, type Row } from './store';

const mismatch = () => new LvrError('member_contact_mismatch', 'We could not verify that combination. Use your MLS ID and a phone number or email registered with your association.', 403);

async function invalidate(id: string) {
  if (id && id.length <= 80) await run('UPDATE members SET active=0,updated_at=? WHERE member_id=? AND active<>0', now(), id);
}

/** A known shared phone is unusable for SMS, while a unique email remains valid. */
export async function usableSourcePhone(memberId: string, raw: string): Promise<string> {
  const parsed = normalizeContact(raw);
  const phone = parsed?.channel === 'sms' ? parsed.value : '';
  if (!phone) return '';
  const shared = await first('SELECT member_id FROM members WHERE member_id<>? AND active=1 AND phone=? LIMIT 1', memberId, phone);
  return shared ? '' : phone;
}

/** Retains one requested authentication identity, never a source roster or page. */
export async function provisionVerifiedSourceMember(source: DirectoryMember): Promise<Row> {
  const id = source.memberId.trim(), name = source.displayName.trim();
  const license = (source.licenseNumber || '').trim();
  const office = (source.officeId || source.officeKey || '').trim();
  const officeName = (source.officeName || '').trim();
  const officeRequired = !('source' in source && source.source === 'association_mcp');
  const parsedEmail = normalizeContact(source.email || '');
  const email = parsedEmail?.channel === 'email' && !/[,;]/.test(parsedEmail.value) ? parsedEmail.value : '';
  const phone = await usableSourcePhone(id, source.phone || '');
  const active = source.status?.toLowerCase() === 'active' && !source.absentFromFeedAt;
  if (!active || !id || id.length > 80 || !name || name.length > 200 || !license || license.length > 80 || (officeRequired && !office) || office.length > 100 || !email) {
    await invalidate(id);
    throw new LvrError('source_member_ineligible', 'The source membership needs an active status, MLS ID, license, office, and registered email before access can be verified.', 409);
  }
  // This checks existing application identities only. It does not claim that a
  // bounded source lookup proves contact uniqueness across the entire MLS.
  const conflict = await first('SELECT member_id FROM members WHERE member_id<>? AND email=? LIMIT 1', id, email);
  if (conflict) {
    await invalidate(id);
    throw new LvrError('member_contact_conflict', 'This registered contact is already associated with another member. Ask your association to verify the source record.', 409);
  }
  const existing = await first('SELECT * FROM members WHERE member_id=?', id);
  // A raw MemberType does not grant a broker or administrator permission.
  const role = 'agent';
  const unchanged = existing && existing.email === email && existing.phone === phone && existing.license_number === license && existing.brokerage_id === office && existing.role === role && Number(existing.active) === 1;
  const updated = unchanged ? existing.updated_at : now();
  try {
    const result = await run(`INSERT INTO members (member_id,email,display_name,phone,license_number,brokerage_id,office_name,role,active,updated_at)
      SELECT ?,?,?,CASE WHEN ?<>'' AND EXISTS (SELECT 1 FROM members other WHERE other.member_id<>? AND other.active=1 AND other.phone=?) THEN '' ELSE ? END,?,?,?,?,1,? WHERE NOT EXISTS (
        SELECT 1 FROM members WHERE member_id<>? AND email=?)
      ON CONFLICT(member_id) DO UPDATE SET email=excluded.email,display_name=excluded.display_name,phone=excluded.phone,license_number=excluded.license_number,brokerage_id=excluded.brokerage_id,office_name=excluded.office_name,role=excluded.role,active=1,updated_at=excluded.updated_at`,
      id, email, name, phone, id, phone, phone, license, office, officeName, role, updated, id, email);
    if (!result.meta.changes) throw new LvrError('member_contact_conflict', 'The registered contact changed during verification. Try again after your association verifies the source record.', 409);
  } catch (error) {
    if (error instanceof LvrError) throw error;
    // Unique email constraints are intentionally not exposed to the caller.
    throw new LvrError('member_contact_conflict', 'The registered contact could not be verified. Ask your association to verify the source record.', 409);
  }
  const member = await first('SELECT * FROM members WHERE member_id=? AND active=1', id);
  if (!member) throw new LvrError('member_record_changed', 'The member record changed during verification. Try again.', 409);
  return member;
}

/** A claimed contact is compared in the server before any identity is stored. */
export async function refreshMemberForAccess(memberId: string, contact: MemberContact): Promise<Row> {
  let source: DirectoryMember;
  try { source = await readAssociationMemberForVerification(memberId); }
  catch (error) {
    const issue = error && typeof error === 'object' ? error as { code?: string; status?: number } : {};
    // An opaque tool failure is only a failed verification, never evidence that
    // a source record is absent. Keep its outward result indistinguishable from
    // a wrong contact; authenticated connection/network errors remain retryable.
    if (issue.status === 404 || ['source_member_mismatch', 'TRESTLE_MEMBER_NOT_FOUND', 'MCP_TOOL_FAILED'].includes(issue.code || '')) throw mismatch();
    throw new LvrError('member_source_unavailable', 'Your association’s member connection is unavailable. Try again later or contact your association.', 503);
  }
  if (source.memberId.trim() !== memberId) throw mismatch();
  if (source.status?.toLowerCase() !== 'active' || source.absentFromFeedAt) {
    await invalidate(memberId);
    throw mismatch();
  }
  const existing = await first('SELECT * FROM members WHERE member_id=?', memberId);
  const sourceEmail = normalizeContact(source.email || '');
  const sourcePhone = await usableSourcePhone(memberId, source.phone || '');
  if (existing && (existing.email !== (sourceEmail?.channel === 'email' ? sourceEmail.value : '') || existing.phone !== sourcePhone || existing.license_number !== (source.licenseNumber || '').trim() || existing.brokerage_id !== (source.officeId || source.officeKey || '').trim())) await invalidate(memberId);
  const registered = normalizeContact(contact.channel === 'email' ? source.email || '' : sourcePhone);
  if (!registered || registered.channel !== contact.channel || registered.value !== contact.value) throw mismatch();
  const member = await provisionVerifiedSourceMember(source);
  if (contact.channel === 'email' ? member.email !== contact.value : member.phone !== contact.value) throw mismatch();
  return member;
}
