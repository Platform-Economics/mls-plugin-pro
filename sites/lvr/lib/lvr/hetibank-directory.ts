import { z } from 'zod';
import { hetibankPlatformGet, type HetibankPlatformConfig } from './hetibank-platform';
import { ProviderError } from './security';

export type DirectoryKind = 'members' | 'offices';
export interface DirectorySearchInput { q?: string; offset?: number; limit?: number }
export interface DirectoryMember {
  key: string; memberId: string; displayName: string;
  email?: string; phone?: string; licenseNumber?: string;
  officeKey?: string; officeId?: string; officeName?: string; memberType?: string; status?: string;
  sourceUpdatedAt?: string; sourceSyncedAt?: string; absentFromFeedAt?: string;
}
export interface DirectoryOffice {
  key: string; officeId: string; name: string;
  email?: string; phone?: string; city?: string; status?: string;
  memberCount?: number; designatedBrokers?: string[];
}
export interface DirectoryPage<T extends DirectoryMember | DirectoryOffice> {
  items: T[]; total: number; offset: number; limit: number; hasMore: boolean;
  retrievedAt?: string; source: 'HETIBANK MLS Data API';
}
export interface DirectoryCapabilities { members: boolean; offices: boolean }

const SOURCE = 'HETIBANK MLS Data API' as const;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const optionalText = z.string().max(2048).nullable().optional();
const key = z.string().min(1).max(255);
const count = z.number().int().nonnegative().safe();
const memberSchema = z.object({
  member_key: key, member_mls_id: optionalText, member_full_name: optionalText,
  member_first_name: optionalText, member_last_name: optionalText,
  member_type: optionalText, member_status: optionalText, member_state_license: optionalText,
  member_email: optionalText, member_phone: optionalText, member_mobile_phone: optionalText,
  office_key: optionalText, office_mls_id: optionalText, office_name: optionalText,
  modification_ts: optionalText, last_synced_at: optionalText, absent_from_feed_at: optionalText,
});
const officeSchema = z.object({
  office_key: key.nullable().optional(), office_mls_id: optionalText, office_name: optionalText,
  office_email: optionalText, office_phone: optionalText, city: optionalText, office_status: optionalText,
  member_count: count.nullable().optional(),
  designated_brokers: z.array(z.object({ member_full_name: optionalText })).max(100).nullable().optional(),
});
const inputSchema = z.object({
  q: z.string().trim().max(80).refine(value => !value || value.length >= 2, 'Use at least two characters.').refine(value => !/[\u0000-\u001f\u007f]/.test(value), 'Control characters are not allowed.').optional(),
  offset: z.number().int().min(0).max(20_000).default(0),
  limit: z.number().int().min(1).max(50).default(25),
}).strict();

function invalidResponse(): never {
  throw new ProviderError('HETIBANK_DIRECTORY_INVALID_RESPONSE', 'Hetibank did not return a valid directory page. The displayed records have not been refreshed.');
}
export async function directoryCapabilities(config: HetibankPlatformConfig): Promise<DirectoryCapabilities> {
  const probe = async (kind: DirectoryKind) => {
    try { await searchDirectory(config, kind, { limit: 1, offset: 0 }); return true; }
    catch (error) {
      if (error instanceof ProviderError && error.status === 403) return false;
      throw error;
    }
  };
  const [members, offices] = await Promise.all([probe('members'), probe('offices')]);
  return { members, offices };
}

function optional(value: string | null | undefined): string | undefined { return value || undefined; }
function projectMember(value: unknown): DirectoryMember {
  const parsed = memberSchema.safeParse(value);
  if (!parsed.success) invalidResponse();
  const row = parsed.data;
  return {
    key: row.member_key, memberId: row.member_mls_id || '',
    displayName: row.member_full_name || [row.member_first_name, row.member_last_name].filter(Boolean).join(' '),
    email: optional(row.member_email), phone: optional(row.member_mobile_phone || row.member_phone),
    licenseNumber: optional(row.member_state_license), officeKey: optional(row.office_key), officeId: optional(row.office_mls_id), officeName: optional(row.office_name),
    memberType: optional(row.member_type), status: optional(row.member_status),
    sourceUpdatedAt: optional(row.modification_ts), sourceSyncedAt: optional(row.last_synced_at), absentFromFeedAt: optional(row.absent_from_feed_at),
  };
}
function projectOffice(value: unknown): DirectoryOffice {
  const parsed = officeSchema.safeParse(value);
  if (!parsed.success) invalidResponse();
  const row = parsed.data;
  // OfficeKey is nullable for offices derived from the Member roster. The
  // source's Office MLS ID remains the authoritative identity in that case.
  const officeKey = row.office_key || row.office_mls_id;
  if (!officeKey) invalidResponse();
  return {
    key: officeKey, officeId: row.office_mls_id || '', name: row.office_name || '',
    email: optional(row.office_email), phone: optional(row.office_phone), city: optional(row.city), status: optional(row.office_status),
    memberCount: row.member_count ?? undefined,
    designatedBrokers: row.designated_brokers?.map(broker => broker.member_full_name).filter((name): name is string => !!name) ?? undefined,
  };
}
function pageBody(value: unknown): { page: Record<string, unknown>; retrievedAt?: string } {
  if (!record(value) || value.isError === true || value.ok === false || value.success === false || value.error != null) invalidResponse();
  if (value.status !== undefined && value.status !== 'success') invalidResponse();
  if (value.source !== undefined && value.source !== SOURCE) invalidResponse();
  let retrievedAt: string | undefined;
  if (value.retrievedAt !== undefined) {
    if (typeof value.retrievedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value.retrievedAt) || !Number.isFinite(Date.parse(value.retrievedAt))) invalidResponse();
    retrievedAt = value.retrievedAt;
  }
  return { page: value, retrievedAt };
}

export function searchDirectory(config: HetibankPlatformConfig, kind: 'members', input?: unknown): Promise<DirectoryPage<DirectoryMember>>;
export function searchDirectory(config: HetibankPlatformConfig, kind: 'offices', input?: unknown): Promise<DirectoryPage<DirectoryOffice>>;
export function searchDirectory(config: HetibankPlatformConfig, kind: DirectoryKind, input?: unknown): Promise<DirectoryPage<DirectoryMember | DirectoryOffice>>;
/** Live, bounded reads only. This module cannot import members or alter app permissions. */
export async function searchDirectory(config: HetibankPlatformConfig, kind: DirectoryKind, input: unknown = {}): Promise<DirectoryPage<DirectoryMember | DirectoryOffice>> {
  if (kind !== 'members' && kind !== 'offices') throw new ProviderError('HETIBANK_INVALID_SEARCH', 'Choose members or offices.', 400);
  const parsedInput = inputSchema.safeParse(input);
  if (!parsedInput.success) throw new ProviderError('HETIBANK_INVALID_SEARCH', 'Use a name of at least two characters and a page size from 1 to 50.', 400);
  const { q, offset, limit } = parsedInput.data;
  if (kind === 'offices' && offset > 5_000) throw new ProviderError('HETIBANK_INVALID_SEARCH', 'The office directory offset must not exceed 5,000.', 400);
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (q) query.set('q', q);
  const result = await hetibankPlatformGet(config, kind, { query });
  const { page, retrievedAt } = pageBody(result);
  if (!Array.isArray(page.data) || page.data.length > limit || !count.safeParse(page.total).success || page.limit !== limit || page.offset !== offset) invalidResponse();
  const total = page.total as number;
  // A partial page with a larger total would make offset-based pagination skip records.
  if (page.data.length !== Math.min(limit, Math.max(total - offset, 0))) invalidResponse();
  const items = kind === 'members' ? page.data.map(projectMember) : page.data.map(projectOffice);
  if (new Set(items.map(item => item.key)).size !== items.length) invalidResponse();
  return { items, total, offset, limit, hasMore: offset + items.length < total, ...(retrievedAt ? { retrievedAt } : {}), source: SOURCE };
}

/** One authoritative record only; never enumerate the directory to resolve an ID. */
export async function getDirectoryMember(config: HetibankPlatformConfig, memberKey: string): Promise<DirectoryMember> {
  const parsed = z.string().trim().regex(/^[A-Za-z0-9_.-]{1,64}$/).refine(value => value !== '.' && value !== '..').safeParse(memberKey);
  if (!parsed.success) throw new ProviderError('HETIBANK_INVALID_MEMBER', 'Choose a valid MLS member ID or source member key.', 400);
  const result = await hetibankPlatformGet(config, 'members', { key: parsed.data });
  const { page } = pageBody(result);
  const member = projectMember(record(page.data) ? page.data : invalidResponse());
  if (member.key !== parsed.data && member.memberId !== parsed.data) invalidResponse();
  return member;
}
