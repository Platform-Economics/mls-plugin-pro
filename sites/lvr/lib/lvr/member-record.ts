/** Changes to membership or registered contact details invalidate prior verification. */
export function memberRevision(member: Record<string, unknown>): string {
  return JSON.stringify([member.member_id, member.email, member.phone || '', member.license_number, member.brokerage_id, member.role, Number(member.active), member.updated_at]);
}

// SQLite json_array is intentionally identical to memberRevision; used inside atomic grants.
export const MEMBER_REVISION_SQL = 'json_array(m.member_id,m.email,m.phone,m.license_number,m.brokerage_id,m.role,m.active,m.updated_at)';
