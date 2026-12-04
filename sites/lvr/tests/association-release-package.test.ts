import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { after, afterEach, beforeEach, test } from 'node:test';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../db/schema';
import { BENCHMARK_CATALOG } from '../lib/lvr/association-benchmark-catalog';
import { governanceSha256 } from '../lib/lvr/governance-types';
import { createReleaseZip, releaseCrc32 } from '../lib/lvr/release-zip';
import type { Profile } from '../lib/lvr/types';
import type { AssociationReleaseStatus } from '../lib/lvr/association-release-types';

const runtime = { env: {} as Record<string, unknown>, headers: new Headers() };
const globals = globalThis as unknown as { __LVR_RELEASE_TEST?: typeof runtime };
globals.__LVR_RELEASE_TEST = runtime;
const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: moduleUrl('export const env=globalThis.__LVR_RELEASE_TEST.env'), shortCircuit: true };
  if (specifier === 'next/headers') return { url: moduleUrl('export async function headers(){return globalThis.__LVR_RELEASE_TEST.headers}'), shortCircuit: true };
  if (specifier === 'next/navigation') return { url: moduleUrl('export function redirect(url){throw new Error(url)}'), shortCircuit: true };
  return next(specifier, context);
} });
let sqlite: DatabaseSync;
class Prepared {
  private values: SQLInputValue[] = [];
  constructor(readonly sql: string) {}
  bind(...values: unknown[]) { this.values = values as SQLInputValue[]; return this; }
  async first<T>() { const row = sqlite.prepare(this.sql).get(...this.values); return row ? { ...row } as T : null; }
  async all<T>() { return { results: sqlite.prepare(this.sql).all(...this.values).map(row => ({ ...row })) as T[] }; }
  async run() { const result = sqlite.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } }; }
}
const service = await import('../lib/lvr/association-release-package');
const route = await import('../app/api/lvr/association/release-package/route');
const admin: Profile = { userId: 'release-admin', email: 'owner@example.com', displayName: 'Fixture Admin', role: 'admin', memberId: '', licenseNumber: '', brokerageId: '', phone: '', phoneVerified: false, contactEmail: 'owner@example.com', contactEmailVerified: true, membershipStatus: 'pending', updatedAt: '2026-01-01T00:00:00Z' };
const origin = 'https://lvr.example.com';
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
const stamp = '2026-11-25T12:00:00.000Z';
const hash = 'a'.repeat(64);
const required = BENCHMARK_CATALOG.stages.flatMap(stage => stage.scenarios);
beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  for (const table of Object.values(schema)) {
    const config = getTableConfig(table);
    const columns = config.columns.map(column => {
      const def = column.default === undefined ? '' : typeof column.default === 'string' ? ` DEFAULT '${column.default.replaceAll("'", "''")}'` : ` DEFAULT ${String(column.default)}`;
      return `${quote(column.name)} ${column.getSQLType()}${column.primary ? ' PRIMARY KEY' : ''}${column.notNull ? ' NOT NULL' : ''}${def}`;
    });
    sqlite.exec(`CREATE TABLE ${quote(config.name)} (${columns.join(',')})`);
    for (const index of config.indexes) { const i = index.config; sqlite.exec(`CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${quote(i.name)} ON ${quote(config.name)} (${i.columns.map(column => quote((column as { name: string }).name)).join(',')})`); }
  }
  for (const key of Object.keys(runtime.env)) delete runtime.env[key];
  Object.assign(runtime.env, { DB: { prepare: (sql: string) => new Prepared(sql) }, LVR_OWNER_EMAIL: admin.email, LVR_PUBLIC_URL: origin, LVR_VAULT_KEY: 'secret-never-exported', SENDGRID_API_KEY: 'email-secret-never-exported' });
  runtime.headers = new Headers();
});
afterEach(() => sqlite.close());
after(() => { hooks.deregister(); delete globals.__LVR_RELEASE_TEST; });
function signIn(email = admin.email) { runtime.headers.set('oai-authenticated-user-id', email === admin.email ? admin.userId : 'other-user'); runtime.headers.set('oai-authenticated-user-email', email); }
async function publication() {
  const policy = { approved: true, requireAttribution: true };
  const rules = [{ id: 'rule-1', text: 'Private legal source text never exported', category: 'display', conditions: [], exceptions: [], enforcement: 'server' }];
  const policyHash = await governanceSha256(JSON.stringify({ policy, rules }));
  sqlite.prepare('INSERT INTO governance_publications (id,version,job_id,source_manifest,manifest_hash,bundle_hash,policy,rules,terms_text,validation,published_by,published_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run('pub-7', 7, 'job-7', JSON.stringify([{ id: 'source-1', name: 'private-original.pdf', filename: 'private-original.pdf', sha256: hash, textHash: 'b'.repeat(64), pages: 4, provenance: { privateValue: 'secret-source-provenance' } }]), hash, hash, JSON.stringify(policy), JSON.stringify(rules), 'Private full source terms never exported', '{}', admin.userId, stamp);
  sqlite.prepare('INSERT INTO governance_active (id,publication_id,version) VALUES (?,?,?)').run('association', 'pub-7', 7);
  return policyHash;
}
function passingRun(policyHash: string) {
  return {
    run: { id: 'benchmark-1', kind: 'benchmark', status: 'completed', scenario_ids: JSON.stringify(required.map(s => s.id)), scenarios: JSON.stringify({ items: required }), suite_version: BENCHMARK_CATALOG.version, policy_hash: policyHash, compare_baseline: 0, total: required.length, completed: required.length, updated_at: stamp },
    rows: required.map(s => ({ scenario_id: s.id, stage_id: s.stageId, lane: 'governed', status: 'pass', payload: JSON.stringify({ scenarioId: s.id, stageId: s.stageId, lane: 'governed', status: 'pass', checks: [{ id: 'checked', passed: true }], grading: s.valueActions.length ? 'deterministic_actions' : 'fixed_key_ai', valueScore: { possible: s.valueActions.length, earned: s.valueActions.length }, question: 'private prompt', answer: 'private answer', responseId: 'private-response-id' }) })),
  };
}
function archiveFiles(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), files = new Map<string, string>(), decoder = new TextDecoder();
  let offset = 0;
  while (view.getUint32(offset, true) === 0x04034b50) {
    assert.equal(view.getUint16(offset + 8, true), 0);
    const size = view.getUint32(offset + 18, true), nameLength = view.getUint16(offset + 26, true), extraLength = view.getUint16(offset + 28, true);
    const path = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    const start = offset + 30 + nameLength + extraLength, content = bytes.subarray(start, start + size);
    assert.equal(view.getUint32(offset + 14, true), releaseCrc32(content));
    files.set(path, decoder.decode(content)); offset = start + size;
  }
  assert.equal(view.getUint32(offset, true), 0x02014b50);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  assert.equal(view.getUint16(end + 10, true), files.size);
  assert.equal(view.getUint32(end + 16, true), offset);
  return files;
}

test('release download and status require an authenticated administrator', async () => {
  let response = await route.GET(new Request(`${origin}/api/lvr/association/release-package`));
  assert.equal(response.status, 401);
  signIn('someone@example.com');
  response = await route.GET(new Request(`${origin}/api/lvr/association/release-package?format=status`));
  assert.equal(response.status, 403);
  await assert.rejects(service.releasePackageStatus({ ...admin, role: 'agent' }), { code: 'forbidden' });
});

test('an unpublished association has a precise block and cannot export an empty connector release', async () => {
  signIn();
  const statusResponse = await route.GET(new Request(`${origin}/api/lvr/association/release-package?format=status`));
  const status = (await statusResponse.json() as { data: AssociationReleaseStatus }).data;
  assert.equal(status.status, 'blocked'); assert.equal(status.downloadAvailable, false); assert.equal(status.version, null);
  assert.match(status.missing[0], /Publish a document-backed governance/);
  const response = await route.GET(new Request(`${origin}/api/lvr/association/release-package`));
  assert.equal(response.status, 409); assert.match(response.headers.get('cache-control')!, /no-store/);
});

test('published governance produces a real portable ZIP without secrets, original documents, or private App bindings', async () => {
  await publication(); signIn();
  const response = await route.GET(new Request(`${origin}/api/lvr/association/release-package`));
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'application/zip');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="lvr-for-las-vegas-realtors-governance-v7.zip"');
  assert.match(response.headers.get('cache-control')!, /no-store/);
  const files = archiveFiles(new Uint8Array(await response.arrayBuffer()));
  assert.equal(files.size, 6);
  const root = 'lvr-for-las-vegas-realtors/';
  const manifest = JSON.parse(files.get(`${root}plugin.json`)!);
  assert.equal(manifest.name, 'lvr-for-las-vegas-realtors'); assert.equal(manifest.version, '1.0.7');
  assert.equal(manifest.apps, undefined); assert.equal(manifest.author, undefined);
  assert.equal(manifest.extensions['com.openai'].interface.developerName, undefined);
  assert.equal(manifest.extensions['com.openai'].review.test_cases.positive.length, 5);
  assert.equal(manifest.extensions['com.openai'].review.test_cases.negative.length, 3);
  const mcp = JSON.parse(files.get(`${root}mcp.json`)!);
  assert.equal(mcp.mcpServers['lvr-mls'].url, `${origin}/mcp`);
  assert.equal(mcp.mcpServers['lvr-mls'].type, 'streamable-http');
  const evidence = JSON.parse(files.get(`${root}release-evidence.json`)!);
  assert.equal(evidence.governance.version, 7); assert.equal(evidence.package.publicReady, false);
  assert.equal(evidence.canonical.exportedAppBindings, false);
  assert.equal(evidence.benchmark.status, 'not_run');
  assert.ok(evidence.publication.missing.some((item: string) => item.includes('Verified publisher')));
  const allText = [...files.values()].join('\n');
  for (const secret of ['secret-never-exported', 'email-secret-never-exported', 'Private legal source text', 'Private full source terms', 'secret-source-provenance', 'private-original.pdf']) assert.ok(!allText.includes(secret));
  assert.ok(![...files.keys()].some(name => name.endsWith('.app.json')));
  const checksums = JSON.parse(files.get(`${root}checksums.json`)!);
  for (const item of checksums.files) assert.equal(item.sha256, await governanceSha256(files.get(`${root}${item.path}`)!));
});

test('public-submission gaps do not remove the authorized downloadable handoff', async () => {
  await publication();
  const result = await service.releasePackageStatus(admin);
  assert.equal(result.status, 'pending'); assert.equal(result.downloadAvailable, true);
  assert.equal(result.handoff.package, 'available'); assert.equal(result.handoff.publicMarketplace, 'external_review_required');
  assert.equal(result.publicReviewStatus, 'not_submitted'); assert.equal(result.canonicalAppPreserved, true);
  assert.equal(result.downloadUrl, `${origin}/api/lvr/association/release-package`);
  assert.equal(result.packageVersion, '1.0.7');
});

test('passing proof requires every current scenario, exact policy snapshot and current catalog definitions', () => {
  const { run, rows } = passingRun(hash);
  const evidence = service.releaseBenchmarkEvidence(run, rows, hash);
  assert.equal(evidence.status, 'passed'); assert.equal(evidence.passedScenarios, required.length);
  assert.equal(evidence.comparison.governedPassRate, 100);
  assert.equal(evidence.comparison.governedValueRating, 5);
  const badRows = structuredClone(rows); badRows[0].status = 'fail';
  for (const [candidate, records, policy] of [
    [{ ...run, policy_hash: 'b'.repeat(64) }, rows, hash],
    [{ ...run, suite_version: 'old-suite' }, rows, hash],
    [{ ...run, status: 'running' }, rows, hash],
    [{ ...run, total: 1, completed: 1, scenario_ids: JSON.stringify([required[0].id]) }, rows.slice(0, 1), hash],
    [run, rows.slice(1), hash], [run, badRows, hash],
    [{ ...run, scenarios: JSON.stringify({ items: required.map((item, index) => index ? item : { ...item, question: 'A different prompt' }) }) }, rows, hash],
  ] as const) assert.notEqual(service.releaseBenchmarkEvidence(candidate, [...records], policy).status, 'passed');
  assert.ok(!JSON.stringify(evidence).includes('private prompt')); assert.ok(!JSON.stringify(evidence).includes('private-response-id'));
});

test('ZIP uses the standard CRC and rejects unsafe or duplicate archive paths', () => {
  assert.equal(releaseCrc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  for (const path of ['../escape', '/absolute', 'lvr/../escape', 'lvr//empty', 'lvr\\windows']) assert.throws(() => createReleaseZip([{ path, content: 'x' }], stamp));
  assert.throws(() => createReleaseZip([{ path: 'lvr/test', content: 'x' }, { path: 'lvr/test', content: 'y' }], stamp));
  assert.throws(() => createReleaseZip([{ path: 'lvr/test', content: 'x'.repeat(512001) }], stamp));
});

test('invalid HTTPS configuration cannot be packaged as a trusted connection', async () => {
  await publication(); runtime.env.LVR_PUBLIC_URL = 'http://unverified.example.com';
  await assert.rejects(service.createAssociationReleasePackage(admin), { code: 'release_endpoint_invalid' });
});
