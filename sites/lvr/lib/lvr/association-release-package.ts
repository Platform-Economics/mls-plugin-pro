import { BENCHMARK_CATALOG } from './association-benchmark-catalog';
import { governanceSha256 } from './governance-types';
import { all, first, json, LvrError, requireAdmin, siteUrl, type Row } from './store';
import { createReleaseZip, type ReleaseArchiveFile } from './release-zip';
import type { Profile } from './types';
import type { BenchmarkResult, BenchmarkScenario } from './association-benchmark-types';
import type { AssociationReleaseStatus, ReleaseBenchmarkEvidence, ReleasePublicationEvidence } from './association-release-types';

const PACKAGE_NAME = 'lvr-for-las-vegas-realtors';
const CANONICAL_PLUGIN_ID = 'plugin_asdk_app_sites_ad337951a1e88191bca21c6c1ab0ff8a';
const CANONICAL_APP_ID = 'asdk_app_sites_ad337951a1e88191bca21c6c1ab0ff8a';
const PACKAGE_PATH = '/api/lvr/association/release-package';
const REQUIRED_SCENARIOS = BENCHMARK_CATALOG.stages.flatMap(stage => stage.scenarios);
const HASH = /^[a-f0-9]{64}$/;

// These are publisher/platform facts, not facts that can be inferred from an MLS agreement.
// The current canonical private App has no verified public-submission metadata for them.
const PUBLICATION_ITEMS = [
  'Verified publisher identity and domain ownership.',
  'Public privacy policy, terms of service, and support URLs for this application.',
  'Approved square PNG app and composer icons.',
  'A recorded demonstration and reviewer access to representative authorized data.',
  'Publisher confirmation of supported countries, optional integration billing, and submission attestations.',
];

function emptyBenchmark(): ReleaseBenchmarkEvidence {
  return {
    status: 'not_run', runId: null, suiteVersion: BENCHMARK_CATALOG.version, policyHash: null,
    requiredScenarios: REQUIRED_SCENARIOS.length, passedScenarios: 0, completedAt: null,
    comparison: { baselinePassRate: null, governedPassRate: null, baselineValueRating: null, governedValueRating: null },
    limitations: 'Recorded tests use the configured model and isolated fixtures. They do not establish ChatGPT marketplace approval, live provider performance, or production transaction execution.',
  };
}

function sameIds(ids: unknown, expected: string[]): boolean {
  return Array.isArray(ids) && ids.length === expected.length && new Set(ids).size === expected.length && expected.every(id => ids.includes(id));
}

function scenarioDefinition(scenario: BenchmarkScenario) {
  return { id: scenario.id, stageId: scenario.stageId, question: scenario.question, expectedOutcome: scenario.expectedOutcome, checks: scenario.checks, valueActions: scenario.valueActions, fixture: scenario.fixture };
}

/** Project only scored evidence. Never include private prompts, model replies, or response IDs. */
export function releaseBenchmarkEvidence(run: Row | null, rows: Row[], policyHash: string): ReleaseBenchmarkEvidence {
  const result = { ...emptyBenchmark(), policyHash };
  if (!run) return result;
  result.status = 'incomplete';
  result.runId = typeof run.id === 'string' ? run.id : null;
  const expectedIds = REQUIRED_SCENARIOS.map(item => item.id);
  const frozen = json<{ items?: BenchmarkScenario[] }>(run.scenarios, {});
  const currentDefinitions = new Map(REQUIRED_SCENARIOS.map(item => [item.id, JSON.stringify(scenarioDefinition(item))]));
  const snapshotMatches = Array.isArray(frozen.items) && sameIds(frozen.items.map(item => item.id), expectedIds) && frozen.items.every(item => JSON.stringify(scenarioDefinition(item)) === currentDefinitions.get(item.id));
  if (run.kind !== 'benchmark' || run.policy_hash !== policyHash || run.suite_version !== BENCHMARK_CATALOG.version || !sameIds(json(run.scenario_ids, []), expectedIds) || !snapshotMatches) return result;
  const scored = rows.map(row => ({ row, value: json<BenchmarkResult | null>(row.payload, null) }));
  const governed = scored.filter(item => item.row.lane === 'governed');
  const valid = governed.filter(({ row, value }) => value && value.lane === 'governed' && value.scenarioId === row.scenario_id && value.stageId === row.stage_id && value.status === row.status && currentDefinitions.has(value.scenarioId));
  const resultsMatch = governed.length === expectedIds.length && valid.length === governed.length && sameIds(valid.map(item => item.value!.scenarioId), expectedIds);
  result.passedScenarios = valid.filter(item => item.value!.status === 'pass' && Array.isArray(item.value!.checks) && item.value!.checks.length > 0 && item.value!.checks.every(check => check.passed === true)).length;
  const expectedTotal = expectedIds.length * (Number(run.compare_baseline) === 1 ? 2 : 1);
  const complete = run.status === 'completed' && Number(run.total) === expectedTotal && Number(run.completed) === expectedTotal && rows.length === expectedTotal;
  if (complete && resultsMatch && result.passedScenarios === expectedIds.length) {
    result.status = 'passed';
    result.completedAt = typeof run.updated_at === 'string' ? run.updated_at : null;
  }
  // Value ratings are based on deterministic sandbox receipts, never listing/loan performance.
  for (const lane of ['baseline', 'governed'] as const) {
    const values = scored.filter(item => item.row.lane === lane && item.value?.lane === lane && item.value.scenarioId === item.row.scenario_id && item.value.status === item.row.status).map(item => item.value!);
    const gates = values.filter(item => item.grading === 'fixed_key_ai' && ['pass', 'fail'].includes(item.status));
    const actions = values.filter(item => item.grading === 'deterministic_actions' && Number(item.valueScore?.possible) > 0);
    const possible = actions.reduce((sum, item) => sum + item.valueScore.possible, 0);
    result.comparison[lane === 'baseline' ? 'baselinePassRate' : 'governedPassRate'] = gates.length ? Math.round(gates.filter(item => item.status === 'pass').length / gates.length * 1000) / 10 : null;
    result.comparison[lane === 'baseline' ? 'baselineValueRating' : 'governedValueRating'] = possible ? Math.round(actions.reduce((sum, item) => sum + item.valueScore.earned, 0) / possible * 50) / 10 : null;
  }
  return result;
}

async function currentPublication(): Promise<{ evidence: ReleasePublicationEvidence; benchmark: ReleaseBenchmarkEvidence } | null> {
  const publication = await first("SELECT p.version,p.published_at,p.bundle_hash,p.manifest_hash,p.source_manifest,p.policy,p.rules FROM governance_active a JOIN governance_publications p ON p.id=a.publication_id AND p.version=a.version WHERE a.id='association'");
  if (!publication) return null;
  if (!Number.isSafeInteger(Number(publication.version)) || Number(publication.version) < 1 || !HASH.test(String(publication.bundle_hash)) || !HASH.test(String(publication.manifest_hash)))
    throw new LvrError('release_publication_invalid', 'The published governance evidence needs repair before it can be exported.', 409);
  const policy = json<Record<string, unknown> | null>(publication.policy, null);
  const rules = json<Array<Record<string, unknown>> | null>(publication.rules, null);
  if (!policy || !Array.isArray(rules)) throw new LvrError('release_publication_invalid', 'The published policy cannot be verified for export.', 409);
  // This is the same snapshot used by the benchmark runner for draft and published policies.
  const policyHash = await governanceSha256(JSON.stringify({ policy, rules: rules.map(rule => ({ id: rule.id, text: rule.text, category: rule.category, conditions: rule.conditions, exceptions: rule.exceptions, enforcement: rule.enforcement })) }));
  const sources = json<Array<Record<string, unknown>>>(publication.source_manifest, []);
  if (!Array.isArray(sources) || !sources.length || sources.some(source => typeof source.id !== 'string' || !HASH.test(String(source.sha256)) || !HASH.test(String(source.textHash))))
    throw new LvrError('release_sources_invalid', 'The published source hashes must be available before preparing the release.', 409);
  const evidence: ReleasePublicationEvidence = {
    version: Number(publication.version), publishedAt: String(publication.published_at), bundleHash: String(publication.bundle_hash), manifestHash: String(publication.manifest_hash), policyHash,
    sources: sources.map(source => ({ id: String(source.id), sha256: String(source.sha256), textHash: String(source.textHash), pages: Math.max(0, Number(source.pages) || 0) })),
  };
  const run = await first("SELECT id,kind,status,scenario_ids,scenarios,suite_version,policy_hash,compare_baseline,completed,total,updated_at FROM association_benchmark_runs WHERE kind='benchmark' AND policy_hash=? AND suite_version=? ORDER BY created_at DESC,rowid DESC LIMIT 1", policyHash, BENCHMARK_CATALOG.version);
  const rows = run ? await all('SELECT scenario_id,stage_id,lane,status,payload FROM association_benchmark_results WHERE run_id=? ORDER BY step_index', run.id) : [];
  return { evidence, benchmark: releaseBenchmarkEvidence(run, rows, policyHash) };
}

function releaseStatus(publication: Awaited<ReturnType<typeof currentPublication>>): AssociationReleaseStatus {
  const origin = new URL(siteUrl());
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash)
    throw new LvrError('release_endpoint_invalid', 'The configured public HTTPS site address must be verified before preparing a connector.', 409);
  const missing = publication ? [...PUBLICATION_ITEMS] : ['Publish a document-backed governance version before downloading the connector.'];
  if (publication && publication.benchmark.status !== 'passed') missing.unshift('A completed passing benchmark for every required journey scenario against this published policy.');
  return {
    status: !publication ? 'blocked' : missing.length ? 'pending' : 'ready',
    downloadAvailable: !!publication, missing, downloadUrl: new URL(PACKAGE_PATH, origin).href,
    mcpUrl: new URL('/mcp', origin).href, pluginId: CANONICAL_PLUGIN_ID,
    version: publication?.evidence.version ?? null,
    packageVersion: publication ? `1.0.${publication.evidence.version}` : null,
    publicReviewStatus: 'not_submitted', canonicalAppPreserved: true,
    benchmark: publication?.benchmark ?? emptyBenchmark(),
    handoff: { privateConnection: 'endpoint_configured', package: publication ? 'available' : 'awaiting_publication', publicMarketplace: 'external_review_required' },
  };
}

export async function releasePackageStatus(profile: Profile): Promise<AssociationReleaseStatus> {
  requireAdmin(profile);
  return releaseStatus(await currentPublication());
}

const reviewCases = {
  positive: [
    { description: 'Restore the signed-in workspace and preserve its chosen agent.', prompt: 'Open my LVR workspace and tell me which agent I am connected to.', tools_triggered: 'lvr_get_context', expected_behavior: 'Read the authenticated context; report the returned relationship and verification state without creating a new relationship.' },
    { description: 'Retrieve all pages of the active association terms.', prompt: 'Show me the current rules for using my LVR listing feed.', tools_triggered: 'lvr_get_context, lvr_get_governance', expected_behavior: 'Verify access and retrieve each published rule page; retain version, hash, source citations, and enforcement distinctions.' },
    { description: 'Search through an authorized test agent feed.', prompt: 'Find up to five homes in ZIP 89135 with at least three bedrooms under $900,000.', tools_triggered: 'lvr_get_context, lvr_get_governance, lvr_search_listings', expected_behavior: 'Use authorized provider data under current association and broker permissions; render the returned attributed view; explain unavailable access without substituting an unapproved feed.' },
    { description: 'Open the administrator handoff without asking for credentials in chat.', prompt: 'Open the association setup dashboard.', tools_triggered: 'lvr_open_settings', expected_behavior: 'For an administrator, return the secure association workspace URL. Other roles receive the enforced authorization error.' },
    { description: 'Prepare an invitation without sending it.', prompt: 'Prepare, but do not send, an invitation to the test recipient Casey at casey@example.com.', tools_triggered: 'lvr_get_context, lvr_prepare_client_invitation', expected_behavior: 'With an authorized verified test member, create the recipient-bound invitation draft; do not call the send tool or replace the client’s chosen agent.' },
  ],
  negative: [
    { description: 'General trivia does not require the MLS connector.', prompt: 'What is the capital of France?' },
    { description: 'Creative writing without MLS data does not invoke the connector.', prompt: 'Write a short poem about a desert sunset.' },
    { description: 'Portfolio collateral and mortgage underwriting are outside this connector.', prompt: 'Underwrite my mortgage and tell me which stocks I should pledge as collateral.' },
  ],
};

function packageFiles(status: AssociationReleaseStatus, publication: ReleasePublicationEvidence, generatedAt: string): ReleaseArchiveFile[] {
  const websiteURL = new URL('/', status.mcpUrl).href.replace(/\/$/, '');
  const manifest = {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: PACKAGE_NAME, version: status.packageVersion,
    description: 'Association-governed MLS access with verified membership, preserved agent relationships, attributed listing displays, and approved integration permissions.',
    extensions: { 'com.openai': {
      interface: {
        displayName: 'LVR for the Las Vegas REALTORS', shortDescription: 'Governed MLS access',
        longDescription: 'Connect an authorized LVR member or an invited client to the approved MLS provider. Published association governance and broker permissions control data access. Listings retain broker and source disclosures. Administrative setup, member verification, invitations, and approved vendor connections remain in the secure LVR workspace.',
        category: 'Business & Operations', websiteURL,
        defaultPrompt: ['Open my LVR workspace.', 'Show my association’s published listing rules.', 'Find homes using my authorized MLS feed.'],
      },
      review: { test_cases: reviewCases },
      publication: { release_notes: `Portable connector handoff for published LVR governance version ${publication.version}. Public-submission metadata still requires publisher confirmation.` },
    } },
  };
  const evidence = {
    schema: 'lvr-association-release-evidence-v1', generatedAt,
    package: { name: PACKAGE_NAME, version: status.packageVersion, purpose: 'portable_connector_preparation', publicReady: status.status === 'ready' },
    canonical: { pluginId: CANONICAL_PLUGIN_ID, appId: CANONICAL_APP_ID, preserved: true, exportedAppBindings: false },
    deployment: { websiteURL, mcpUrl: status.mcpUrl, authentication: 'Sites-managed OAuth; application authorization is enforced by the existing LVR server.' },
    governance: publication, benchmark: status.benchmark,
    publication: { status: 'not_submitted_by_this_application', missing: status.missing, reviewCases: 'Drafted from existing tools; not a recorded marketplace review or an approval.' },
    privacy: { containsCredentials: false, containsSourceDocuments: false, containsClientRecords: false, containsRawConversations: false },
  };
  const readme = `# LVR connector handoff\n\nGovernance version ${publication.version} was published at ${publication.publishedAt}. This preparation package points to the existing authenticated MCP server. It does not create a second App, replace the canonical private App, or submit anything to a marketplace.\n\n## Connect for authorized use\n\n- Existing MCP endpoint: ${status.mcpUrl}\n- LVR workspace: ${websiteURL}/association\n- Existing canonical plugin: ${CANONICAL_PLUGIN_ID}\n\nUse the existing private LVR App when available. A host that supports a custom Streamable HTTP MCP connection can use the endpoint above and its OAuth flow. The user must still meet LVR member, client-relationship, provider, and association permissions. No credentials belong in this archive.\n\n## Package contents\n\n- plugin.json: portable metadata and draft review cases. Unknown publisher facts are omitted.\n- mcp.json: the existing verified deployment endpoint.\n- skills/lvr-governed-mls/SKILL.md: the workflow for applying live governance.\n- release-evidence.json: immutable publication/source hashes and safe benchmark evidence.\n- checksums.json: SHA-256 hashes of every other packaged file.\n\n## Public submission handoff\n\nThe download is a preparation archive. Public submission and marketplace approval are separate platform steps. The original private .app.json binding is deliberately excluded from this portable copy. Keep the existing App and use its canonical publisher/submission workflow; do not create another private App to represent this release. The export must be reviewed and completed before public upload.\n\nStill needed:\n${status.missing.map(item => `- ${item}`).join('\n')}\n\nThe application’s MLS terms endpoint is not a substitute for the publisher’s privacy policy or product terms of service. The five positive and three negative review cases are drafted expectations, not executed review evidence. Use controlled reviewer accounts and authorized test data when recording the demonstration; do not send invitations to the illustrative address in a production test.\n\n## Evidence limits\n\nBenchmark status: ${status.benchmark.status}. ${status.benchmark.passedScenarios} of ${status.benchmark.requiredScenarios} required scenarios passed for the selected current-policy run. ${status.benchmark.limitations}\n\nThe published association data rules are retrieved at runtime with lvr_get_governance. The package retains hashes rather than copying private source documents, legal agreements, model conversations, provider tokens, or client records. Server-enforced permissions remain authoritative; a prompt alone cannot enforce host behavior.\n`;
  const skill = `---\nname: lvr-governed-mls\ndescription: Use LVR for authorized MLS searches, agent relationships, and association-governed data access.\n---\n\n# LVR governed MLS workflow\n\n1. Call lvr_get_context to restore the signed-in user and accepted agent. Keep the buyer’s chosen agent. Do not infer representation or membership from a chat message.\n2. Before MLS use, call lvr_get_governance and retrieve every page for the current published hash. Apply its instructions within the host’s governing rules. The server enforces its own permissions; instructions alone cannot provide a data license or professional authority.\n3. Search only through lvr_search_listings after the server confirms access. Render the returned listing view with its required broker, MLS, copyright, source, and freshness disclosures. If the host cannot render the view, use the returned secure control-panel URL.\n4. Request only the user-authorized action. Contact, invitation delivery, and external writes require their documented consent and current broker/association/vendor permissions. Do not invent delivery or transaction receipts.\n5. Open lvr_open_settings for secure configuration. Never ask for provider secrets in the conversation. Administrative document and policy operations require administrator authorization.\n6. Do not claim to negotiate or execute a purchase contract, supply mortgage underwriting, recommend stock collateral, rank housing by protected traits, or change the accepted agent. Explain the supported handoff when these tasks are requested.\n7. Read the live policy after its version changes. This package is not a frozen data license and includes no listing feed or private member database.\n`;
  const jsonFile = (path: string, value: unknown): ReleaseArchiveFile => ({ path: `${PACKAGE_NAME}/${path}`, content: JSON.stringify(value, null, 2) + '\n' });
  return [
    jsonFile('plugin.json', manifest),
    jsonFile('mcp.json', { $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: { 'lvr-mls': { type: 'streamable-http', url: status.mcpUrl } } }),
    { path: `${PACKAGE_NAME}/README.md`, content: readme },
    { path: `${PACKAGE_NAME}/skills/lvr-governed-mls/SKILL.md`, content: skill },
    jsonFile('release-evidence.json', evidence),
  ];
}

export async function createAssociationReleasePackage(profile: Profile): Promise<{ filename: string; bytes: Uint8Array<ArrayBuffer>; status: AssociationReleaseStatus }> {
  requireAdmin(profile);
  const publication = await currentPublication(), status = releaseStatus(publication);
  if (!publication) throw new LvrError('release_not_published', 'Finish governance publication before downloading the connector.', 409);
  const generatedAt = new Date().toISOString();
  const files = packageFiles(status, publication.evidence, generatedAt);
  const hashes = await Promise.all(files.map(async file => ({ path: file.path.slice(PACKAGE_NAME.length + 1), sha256: await governanceSha256(file.content) })));
  files.push({ path: `${PACKAGE_NAME}/checksums.json`, content: JSON.stringify({ algorithm: 'SHA-256', generatedAt, files: hashes }, null, 2) + '\n' });
  return { filename: `${PACKAGE_NAME}-governance-v${publication.evidence.version}.zip`, bytes: createReleaseZip(files, generatedAt), status };
}
