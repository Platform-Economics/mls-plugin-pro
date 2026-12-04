import { buyerCriteria, consumerLink } from './consumer';
import { z } from 'zod';
import type { Profile } from './types';
import { all, first, LvrError, log, now, requireMember, run, siteUrl, type Row } from './store';
import { MEMBER_REVISION_SQL } from './member-record';

const visibilitySchema = z.object({ visible: z.boolean() }).strict();
const searchSchema = z.object({
  memberId: z.string().max(150).optional(),
  searchContext: buyerCriteria.optional(),
  q: z.string().trim().max(100).refine(value => !value || value.length >= 2, 'Use at least two search characters.').refine(value => !/[\x00-\x1f\x7f]/.test(value)).optional(),
  office: z.string().trim().max(100).refine(value => !/[\x00-\x1f\x7f]/.test(value)).optional(),
  offset: z.number().int().min(0).max(10_000).default(0),
  limit: z.number().int().min(1).max(25).default(25),
}).strict();

async function registration(profile: Profile): Promise<Row | null> {
  return first(`SELECT m.member_id,m.display_name,m.license_number,m.brokerage_id,b.member_revision,b.verified_at
    FROM member_bindings b JOIN members m ON m.member_id=b.member_id
    WHERE b.owner_id=? AND m.active=1 AND b.member_revision=${MEMBER_REVISION_SQL}`, profile.userId);
}

export interface MemberVisibilityState {
  visible: boolean;
  eligible: boolean;
  requiresRegistration: boolean;
  status: 'visible' | 'hidden' | 'registration_required' | 'account_verification_required';
  memberId: string | null;
  updatedAt: string | null;
}

/** This passive view does not publish an account or claim a new verification. */
export async function readMyVisibility(profile: Profile): Promise<MemberVisibilityState> {
  const [member, publication] = await Promise.all([
    registration(profile), first('SELECT * FROM member_directory_publications WHERE owner_id=?', profile.userId),
  ]);
  const eligible = !!member && profile.membershipStatus === 'active';
  const visible = !!member && publication?.visible === 1 && publication.member_id === member.member_id && publication.member_revision === member.member_revision;
  return {
    visible, eligible, requiresRegistration: !member,
    status: visible ? 'visible' : !member ? 'registration_required' : eligible ? 'hidden' : 'account_verification_required',
    memberId: member?.member_id || null, updatedAt: publication?.updated_at || null,
  };
}

function nextTimestamp(previous: Row | null) {
  const prior = Date.parse(String(previous?.updated_at || ''));
  return new Date(Math.max(Date.now(), Number.isFinite(prior) ? prior + 1 : 0)).toISOString();
}

/** Only the registration's owner can opt in. Withdrawing visibility needs no provider access. */
export async function saveMemberVisibility(profile: Profile, input: unknown): Promise<MemberVisibilityState> {
  const { visible } = visibilitySchema.parse(input);
  const before = await first('SELECT * FROM member_directory_publications WHERE owner_id=?', profile.userId);
  const stamp = nextTimestamp(before);
  if (!visible) {
    // A hidden placeholder also cancels a first-time publication already checking the provider.
    await run(`INSERT INTO member_directory_publications(owner_id,member_id,member_revision,visible,updated_at)
      VALUES(?,'','',0,?) ON CONFLICT(owner_id) DO UPDATE SET member_id='',member_revision='',visible=0,updated_at=excluded.updated_at`, profile.userId, stamp);
    await log(profile, 'member_directory_visibility', 'hidden');
    return readMyVisibility(profile);
  }
  const registered = await registration(profile);
  if (!registered) throw new LvrError('member_registration_required', 'Complete your association member registration before publishing a professional directory profile.', 403);
  await requireMember(profile);
  const current = await registration(profile);
  if (!current || current.member_id !== registered.member_id || current.member_revision !== registered.member_revision)
    throw new LvrError('membership_changed', 'Your registered member identity changed during verification. Verify it again before choosing directory visibility.', 409);
  const unchangedIdentity = `EXISTS(SELECT 1 FROM member_bindings b JOIN members m ON m.member_id=b.member_id
    WHERE b.owner_id=? AND b.member_id=? AND b.member_revision=? AND m.active=1 AND b.member_revision=${MEMBER_REVISION_SQL})`;
  const result = before
    ? await run(`UPDATE member_directory_publications SET member_id=?,member_revision=?,visible=1,updated_at=?
      WHERE owner_id=? AND updated_at=? AND member_id=? AND member_revision=? AND visible=? AND ${unchangedIdentity}`,
      current.member_id, current.member_revision, stamp, profile.userId, before.updated_at, before.member_id, before.member_revision, before.visible,
      profile.userId, current.member_id, current.member_revision)
    : await run(`INSERT INTO member_directory_publications(owner_id,member_id,member_revision,visible,updated_at)
      SELECT ?,?,?,1,? WHERE NOT EXISTS(SELECT 1 FROM member_directory_publications WHERE owner_id=?) AND ${unchangedIdentity}
      ON CONFLICT(owner_id) DO NOTHING`,
      profile.userId, current.member_id, current.member_revision, stamp, profile.userId, profile.userId, current.member_id, current.member_revision);
  if (!result.meta.changes) throw new LvrError('visibility_changed', 'Your visibility or member registration changed during verification. Review the current setting before publishing.', 409);
  await log(profile, 'member_directory_visibility', 'visible');
  return readMyVisibility(profile);
}

export interface RegisteredMember {
  memberId: string;
  displayName: string;
  licenseNumber: string;
  officeId: string;
  officeName: string;
  registrationVerifiedAt: string;
  profileUrl: string;
}

/** Public professional fields from explicit opt-ins; contact and authentication records stay private. */
export async function searchRegisteredMembers(_profile: Profile | null | undefined, input: unknown = {}) {
  const { q, office, memberId, searchContext, offset, limit } = searchSchema.parse(input);
  const pattern = (value: string) => `%${value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
  const search = q ? pattern(q) : '';
  const from = `FROM member_directory_publications d JOIN member_bindings b ON b.owner_id=d.owner_id AND b.member_id=d.member_id
    JOIN members m ON m.member_id=b.member_id
    WHERE d.visible=1 AND m.active=1 AND b.member_revision=${MEMBER_REVISION_SQL} AND d.member_revision=b.member_revision
    ${memberId ? 'AND m.member_id=?' : ''}
    ${search ? "AND (m.display_name LIKE ? ESCAPE '\\' OR m.member_id LIKE ? ESCAPE '\\' OR m.license_number LIKE ? ESCAPE '\\' OR m.brokerage_id LIKE ? ESCAPE '\\' OR m.office_name LIKE ? ESCAPE '\\')" : ''}
    ${office ? "AND (m.brokerage_id LIKE ? ESCAPE '\\' OR m.office_name LIKE ? ESCAPE '\\')" : ''}`;
  const filters = [...(memberId ? [memberId] : []), ...(search ? [search, search, search, search, search] : []), ...(office ? [pattern(office), pattern(office)] : [])];
  const [rows, counted] = await Promise.all([
    all(`SELECT m.member_id,m.display_name,m.license_number,m.brokerage_id,m.office_name,b.verified_at ${from} ORDER BY m.display_name COLLATE NOCASE,m.member_id LIMIT ? OFFSET ?`, ...filters, limit, offset),
    first(`SELECT COUNT(*) AS total ${from}`, ...filters),
  ]);
  const items: RegisteredMember[] = rows.map(row => ({ memberId: row.member_id, displayName: row.display_name, licenseNumber: row.license_number, officeId: row.brokerage_id, officeName: row.office_name || '', registrationVerifiedAt: row.verified_at, profileUrl: consumerLink(siteUrl(), '/agents/' + encodeURIComponent(row.member_id), searchContext) }));
  const total = Number(counted?.total || 0);
  return { items, total, offset, limit, hasMore: offset + items.length < total, asOf: now() };
}
