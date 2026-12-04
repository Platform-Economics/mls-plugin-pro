import { z } from 'zod';
import type { Profile } from './types';
import { database, first, run, now, uid, json, vaultKey, requireAdmin, log, LvrError, type Row } from './store';
import { openSecret, sealSecret, ProviderError } from './security';
import { directoryCapabilities, searchDirectory, getDirectoryMember, type DirectoryKind } from './hetibank-directory';
import { HETIBANK_PLATFORM_ENDPOINT, HETIBANK_PLATFORM_PROVIDER, probeHetibankProperties, type HetibankPlatformConfig } from './hetibank-platform';

// Retained only to expire cookies from the retired personal OAuth flow.
export const OAUTH_COOKIE = '__Host-lvr-hetibank-oauth';
const OWNER = 'association';
const KIND = 'mls';
const LEGACY_CONNECTION = 'hetibank_admin_oauth';
const platformKey = z.object({ apiKey: z.string().trim().min(1).max(12000).refine(value => !/[\r\n\u0000]/.test(value), 'Enter a valid platform API key.') }).strict();
interface ConnectionConfig {
  provider?: string;
  connectionRevision?: string;
  connectedAt?: string;
  verifiedAt?: string;
  verificationRevision?: string;
  capabilities?: { members: boolean; offices: boolean; properties: boolean };
}

async function connectionRow() { return first('SELECT * FROM integrations WHERE owner_id=? AND kind=?', OWNER, KIND); }
function isPlatform(row: Row | null): row is Row {
  return !!row && row.endpoint === HETIBANK_PLATFORM_ENDPOINT && json<ConnectionConfig>(row.config, {}).provider === HETIBANK_PLATFORM_PROVIDER;
}
function messageFor(error: unknown): string {
  return error instanceof ProviderError || error instanceof LvrError ? error.message : 'The HETIBANK platform connection could not be verified. Try the connection check again.';
}
async function currentConnection() {
  const row = await connectionRow();
  if (!isPlatform(row) || !row.enabled || !row.secret_cipher) throw new LvrError('association_connection_required', 'Configure the association HETIBANK platform API key in Admin → Members. Personal HETIBANK sign-in cannot authorize the MLS directory.', 409);
  return row;
}
async function configFor(row: Row): Promise<HetibankPlatformConfig> {
  return { endpoint: HETIBANK_PLATFORM_ENDPOINT, secret: await openSecret(row.secret_cipher, vaultKey()) };
}
async function unchanged(row: Row) {
  const current = await connectionRow();
  if (!isPlatform(current) || !current.enabled || current.id !== row.id || current.secret_cipher !== row.secret_cipher) throw new LvrError('association_connection_changed', 'The association connection changed during this request. Refresh and try again.', 409);
}
async function recordError(row: Row, error: unknown) {
  // Diagnostics never alter the connection revision. An error disables readiness
  // until a fresh complete check succeeds, without destroying the saved key.
  const db = database(), stamp = now();
  const config = JSON.stringify({ ...json<ConnectionConfig>(row.config, {}), verificationRevision: uid() });
  await db.batch([
    db.prepare('UPDATE integrations SET status=?,config=?,last_error=?,last_checked_at=? WHERE id=? AND owner_id=? AND kind=? AND secret_cipher=?').bind('error', config, messageFor(error).slice(0,500), stamp, row.id, OWNER, KIND, row.secret_cipher),
    // A known failed connection cancels an in-flight publication without
    // discarding the candidate or its stable input hash.
    db.prepare("UPDATE association_journeys SET lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND EXISTS (SELECT 1 FROM integrations WHERE owner_id=? AND kind=? AND secret_cipher=? AND config=?)").bind(stamp, OWNER, KIND, row.secret_cipher, config),
  ]);
}
async function recordReadError(row: Row, error: unknown) {
  // A rejected member claim or an invalid search is not a connection failure.
  if (error instanceof ProviderError && error.status !== 404 && error.status !== 400) await recordError(row, error);
}
async function verifiedCapabilities(config: HetibankPlatformConfig) {
  const [directory, property] = await Promise.all([directoryCapabilities(config), probeHetibankProperties(config)]);
  if (!directory.members || !directory.offices) throw new LvrError('directory_access_required', 'This platform API key needs both mls-member:read and mls-office:read. Check the key scopes in HETIBANK, then verify the connection again.', 403);
  return { members: true, offices: true, properties: property.properties };
}

export async function hetibankStatus(p: Profile) {
  requireAdmin(p);
  const [candidate, legacy] = await Promise.all([
    connectionRow(),
    first('SELECT id FROM integrations WHERE owner_id=? AND kind=? AND secret_cipher IS NOT NULL AND secret_cipher<>?', p.userId, LEGACY_CONNECTION, ''),
  ]);
  const row = isPlatform(candidate) ? candidate : null;
  const config = json<ConnectionConfig>(row?.config, {});
  const connected = !!(row?.enabled && row.secret_cipher);
  const ready = connected && row?.status === 'connected' && config.capabilities?.members === true && config.capabilities.offices === true && config.capabilities.properties === true && !row?.last_error;
  const wrongConnection = !connected && !!legacy;
  const message = row?.last_error || (wrongConnection ? 'Your Admin access is confirmed. The saved personal HETIBANK login cannot grant MLS Member, Office, or Property access. Configure the association platform API key here.' : undefined);
  return {
    connected, ready, connectionType: 'platform' as const, setupRequired: !connected, legacyConnection: !!legacy,
    status: connected ? ready ? 'connected' : 'error' : wrongConnection ? 'wrong_connection_type' : 'disconnected',
    endpoint: HETIBANK_PLATFORM_ENDPOINT,
    ...(wrongConnection ? { errorCode: 'wrong_connection_type' } : {}),
    ...(message ? { message: String(message) } : {}),
    ...(config.capabilities ? { capabilities: config.capabilities } : {}),
    ...(config.connectedAt ? { connectedAt: config.connectedAt } : {}),
    ...(row?.last_checked_at ? { lastCheckedAt: String(row.last_checked_at) } : {}),
  };
}

/** Validate every required scope against real reads before replacing any key. */
export async function saveHetibankPlatformConnection(p: Profile, input: unknown) {
  requireAdmin(p);
  const { apiKey } = platformKey.parse(input);
  const existing = await connectionRow();
  const capabilities = await verifiedCapabilities({ endpoint: HETIBANK_PLATFORM_ENDPOINT, secret: apiKey });
  const stamp = now(), cipher = await sealSecret(apiKey, vaultKey());
  const config: ConnectionConfig = { provider: HETIBANK_PLATFORM_PROVIDER, connectionRevision: uid(), connectedAt: stamp, verifiedAt: stamp, verificationRevision: uid(), capabilities };
  const db = database();
  const write = existing
    ? db.prepare('UPDATE integrations SET endpoint=?,client_id=?,secret_cipher=?,enabled=1,status=?,config=?,last_checked_at=?,last_error=NULL,updated_at=? WHERE id=? AND owner_id=? AND kind=? AND secret_cipher IS ? AND updated_at IS ? AND config IS ?').bind(HETIBANK_PLATFORM_ENDPOINT, '', cipher, 'connected', JSON.stringify(config), stamp, stamp, existing.id, OWNER, KIND, existing.secret_cipher, existing.updated_at, existing.config)
    : db.prepare('INSERT OR IGNORE INTO integrations (id,owner_id,kind,endpoint,secret_cipher,enabled,status,config,last_checked_at,updated_at) VALUES (?,?,?,?,?,1,?,?,?,?)').bind(uid(), OWNER, KIND, HETIBANK_PLATFORM_ENDPOINT, cipher, 'connected', JSON.stringify(config), stamp, stamp);
  const results = await db.batch([
    write,
    db.prepare("UPDATE association_journeys SET input_hash='',lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND EXISTS (SELECT 1 FROM integrations WHERE owner_id=? AND kind=? AND secret_cipher=?)").bind(stamp, OWNER, KIND, cipher),
  ]);
  if (!results[0].meta.changes) throw new LvrError('association_connection_changed', 'Another administrator changed the association connection while this key was being checked. Refresh before trying again.', 409);
  await log(p, 'hetibank_platform_connection', 'connected', 'Member, Office, and Property reads verified for the association platform connection.');
  return hetibankStatus(p);
}

export async function checkHetibankConnection(p: Profile) {
  requireAdmin(p);
  const row = await currentConnection();
  try {
    const capabilities = await verifiedCapabilities(await configFor(row));
    await unchanged(row);
    const config = json<ConnectionConfig>(row.config, {}), stamp = now();
    const result = await run('UPDATE integrations SET config=?,status=?,last_checked_at=?,last_error=NULL WHERE id=? AND owner_id=? AND kind=? AND secret_cipher=? AND enabled=1 AND config IS ? AND status IS ? AND last_checked_at IS ? AND last_error IS ?', JSON.stringify({ ...config, capabilities, verifiedAt: stamp, verificationRevision: uid() }), 'connected', stamp, row.id, OWNER, KIND, row.secret_cipher, row.config, row.status, row.last_checked_at, row.last_error);
    if (!result.meta.changes) throw new LvrError('association_connection_changed', 'The association connection changed during this check. Refresh and try again.', 409);
    return hetibankStatus(p);
  } catch (error) {
    if (!(error instanceof LvrError && error.code === 'association_connection_changed')) await recordError(row, error);
    throw error;
  }
}

export async function readHetibankDirectory(p: Profile, kind: DirectoryKind, input: unknown) {
  requireAdmin(p);
  const row = await currentConnection();
  try {
    const result = await searchDirectory(await configFor(row), kind, input);
    await unchanged(row);
    return result;
  } catch (error) { await recordReadError(row, error); throw error; }
}

/** Admin-only exact lookup for an individual invitation or verification. */
export async function readHetibankMember(p: Profile, memberKey: string) {
  requireAdmin(p);
  const row = await currentConnection();
  try {
    const member = await getDirectoryMember(await configFor(row), memberKey);
    await unchanged(row);
    return member;
  } catch (error) { await recordReadError(row, error); throw error; }
}

/** Internal onboarding uses only the exact claimed ID and the association key. */
export async function readAssociationMemberForVerification(memberId: string) {
  const row = await currentConnection();
  try {
    const member = await getDirectoryMember(await configFor(row), memberId);
    if (member.memberId !== memberId) throw new LvrError('source_member_mismatch', 'The source did not confirm that MLS member ID.', 403);
    await unchanged(row);
    return member;
  } catch (error) { await recordReadError(row, error); throw error; }
}

export async function disconnectHetibank(p: Profile) {
  requireAdmin(p);
  const row = await connectionRow();
  if (row && !isPlatform(row)) return hetibankStatus(p);
  const db = database(), stamp = now();
  const config = JSON.stringify({ provider: HETIBANK_PLATFORM_PROVIDER, connectionRevision: uid() });
  // Keep a credential-free disabled revision so an already-running initial
  // save cannot recreate a connection after the Admin disconnects it.
  const write = row
    ? db.prepare('UPDATE integrations SET client_id=?,secret_cipher=?,enabled=0,status=?,config=?,last_checked_at=NULL,last_error=NULL,updated_at=? WHERE id=? AND owner_id=? AND kind=? AND secret_cipher IS ? AND config IS ?').bind('', '', 'disconnected', config, stamp, row.id, OWNER, KIND, row.secret_cipher, row.config)
    : db.prepare('INSERT OR IGNORE INTO integrations (id,owner_id,kind,endpoint,secret_cipher,enabled,status,config,updated_at) VALUES (?,?,?,?,?,0,?,?,?)').bind(uid(), OWNER, KIND, HETIBANK_PLATFORM_ENDPOINT, '', 'disconnected', config, stamp);
  const results = await db.batch([
    write,
    db.prepare("UPDATE association_journeys SET input_hash='',lease_token=NULL,lease_until=NULL,updated_at=? WHERE id='association' AND EXISTS (SELECT 1 FROM integrations WHERE owner_id=? AND kind=? AND enabled=0 AND config=?)").bind(stamp, OWNER, KIND, config),
  ]);
  if (!results[0].meta.changes) throw new LvrError('association_connection_changed', 'Another administrator changed the association connection. Refresh before disconnecting it.', 409);
  await log(p, 'hetibank_disconnect', 'success', 'Disconnected the association platform MLS connection.');
  return hetibankStatus(p);
}
