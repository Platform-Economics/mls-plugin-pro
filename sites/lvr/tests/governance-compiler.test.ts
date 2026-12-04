import test from 'node:test';
import assert from 'node:assert/strict';
import { extractGovernanceDocument } from '../lib/lvr/governance-extract';
import { validateAndCompileGovernance, verifyGovernanceSource } from '../lib/lvr/governance-compiler';
import { BASELINE_POLICY } from '../lib/lvr/policy';
import { sourceManifestHash, type GovernanceCandidate, type GovernanceCoverage, type GovernanceAudit, type GovernanceMapping } from '../lib/lvr/governance-types';

const base = { ...BASELINE_POLICY, approved: true, sourceAgreement: 'Confirmed test agreement', idxIconUrl: 'https://assets.example.com/idx.svg', idxDisclosure: 'Approved MLS disclosure.', copyright: 'Copyright Example MLS.' };
const audit: GovernanceAudit = { coverageComplete: true, findings: [], model: 'fixture', responseId: 'fixture-audit' };
async function fixture(lines: string[], mappings: GovernanceMapping[]) {
  const document = await extractGovernanceDocument({ id: 'terms', filename: 'terms.txt', contentType: 'text/plain', bytes: new TextEncoder().encode(lines.join('\n')) });
  const candidates: GovernanceCandidate[] = mappings.map((mapping, index) => ({
    id: `r${index + 1}`, text: lines[index], category: mapping.kind === 'instruction' ? 'assistant_behavior' : 'display', modality: 'required',
    sources: [{ documentId: document.id, documentHash: document.hash, firstLine: index + 1, lastLine: index + 1, quote: lines[index] }],
    conditions: [], exceptions: [], ambiguities: [], mapping,
  }));
  const coverage: GovernanceCoverage[] = candidates.map((rule, index) => ({ documentId: document.id, documentHash: document.hash,
    firstLine: index + 1, lastLine: index + 1, classification: 'requirement', ruleIds: [rule.id], reason: 'Explicit source requirement.' }));
  return { basePolicy: base, documents: [document], candidates, coverage, audit };
}

test('source-backed rules compile restrictive settings and distinguish server enforcement from instructions', async () => {
  const input = await fixture(['Return at most five listings per request.', 'Keep mandatory listing attribution visible.', 'Do not provide legal advice on behalf of an agent.'], [
    { kind: 'limit', target: 'maxResults', value: 5 }, { kind: 'flag', target: 'requireAttribution', value: true }, { kind: 'instruction' },
  ]);
  const result = await validateAndCompileGovernance(input);
  assert.equal(result.publishable, true);
  assert.equal(result.policy.maxResults, 5);
  assert.equal(input.basePolicy.maxResults, 20);
  assert.deepEqual(result.rules.map(rule => rule.enforcement), ['server', 'server', 'instruction']);
  assert.ok(result.termsText.includes('terms lines 1-1'));
  assert.ok(result.warnings.some(warning => warning.code === 'audit_scope'));
});

test('source quotation mismatch, stale source hash and modified canonical text cannot be published', async () => {
  const input = await fixture(['Return at most five listings per request.'], [{ kind: 'limit', target: 'maxResults', value: 5 }]);
  assert.equal(verifyGovernanceSource(input.candidates[0].sources[0], input.documents), true);
  input.candidates[0].sources[0].quote = 'Return at most fifty listings per request.';
  assert.equal((await validateAndCompileGovernance(input)).publishable, false);
  input.candidates[0].sources[0].quote = input.documents[0].lines[0].text;
  input.candidates[0].sources[0].documentHash = 'f'.repeat(64);
  assert.ok((await validateAndCompileGovernance(input)).blockers.some(blocker => blocker.code === 'source_quote_mismatch'));
  input.documents[0].text += ' altered';
  await assert.rejects(validateAndCompileGovernance(input), { code: 'source_index_invalid' });
});

test('missing, overlapping and unresolved source coverage block publication', async () => {
  const input = await fixture(['Return at most five listings per request.', 'Keep mandatory listing attribution visible.'], [
    { kind: 'limit', target: 'maxResults', value: 5 }, { kind: 'flag', target: 'requireAttribution', value: true },
  ]);
  const gap = await validateAndCompileGovernance({ ...input, coverage: input.coverage.slice(0, 1) });
  assert.ok(gap.blockers.some(blocker => blocker.code === 'coverage_incomplete'));
  const overlap = await validateAndCompileGovernance({ ...input, coverage: [...input.coverage, input.coverage[0]] });
  assert.ok(overlap.blockers.some(blocker => blocker.code === 'coverage_overlap'));
  const unresolved = await validateAndCompileGovernance({ ...input, coverage: [{ ...input.coverage[0], classification: 'unresolved' }, input.coverage[1]] });
  assert.ok(unresolved.blockers.some(blocker => blocker.code === 'unresolved_source'));
});

test('the independent audit can block a syntactically complete first-pass rule bundle', async () => {
  const input = await fixture(['Return at most five listings per request.'], [{ kind: 'limit', target: 'maxResults', value: 5 }]);
  const result = await validateAndCompileGovernance({ ...input, audit: { ...audit, coverageComplete: false, findings: [{
    kind: 'ambiguity', severity: 'blocking', message: 'The source references a definition that has not been included.', ruleIds: ['r1'], sources: input.candidates[0].sources,
  }] } });
  assert.equal(result.publishable, false);
  assert.ok(result.blockers.some(blocker => blocker.code === 'audit_ambiguity'));
});

test('conditional policy, unsupported mandatory display and unimplemented freshness are explicit blockers', async () => {
  const conditional = await fixture(['Return at most five listings when showing sold properties.'], [{ kind: 'limit', target: 'maxResults', value: 5 }]);
  conditional.candidates[0].conditions = ['Only while showing sold properties.'];
  assert.ok((await validateAndCompileGovernance(conditional)).blockers.some(blocker => blocker.code === 'conditional_policy_unsupported'));
  const unsupported = await fixture(['The source icon must have a specific minimum pixel height.'], [{ kind: 'unsupported', reason: 'The renderer has no approved pixel-height mapping.' }]);
  assert.ok((await validateAndCompileGovernance(unsupported)).blockers.some(blocker => blocker.code === 'mandatory_enforcement_missing'));
  const freshness = await fixture(['Listing data must be refreshed every three hours.'], [{ kind: 'limit', target: 'refreshHours', value: 3 }]);
  assert.ok((await validateAndCompileGovernance(freshness)).blockers.some(blocker => blocker.code === 'freshness_enforcement_missing'));
});

test('publication cannot activate a feed or grant disabled write permission from a permissive clause', async () => {
  const input = await fixture(['An authorized user may write to a CRM.'], [{ kind: 'flag', target: 'allowCrmWrites', value: true }]);
  input.candidates[0].modality = 'permitted';
  const result = await validateAndCompileGovernance({ ...input, basePolicy: { ...base, approved: false } });
  assert.equal(result.publishable, true);
  assert.equal(result.policy.approved, false);
  assert.equal(result.policy.allowCrmWrites, false);
  assert.ok(result.warnings.some(warning => warning.code === 'feed_not_activated'));
});

test('conflicting exact display wording is rejected and text cannot be fabricated into a display field', async () => {
  const input = await fixture(['Show the wording Copyright First MLS.', 'Show the wording Copyright Second MLS.'], [
    { kind: 'text', target: 'copyright', value: 'Copyright First MLS.' },
    { kind: 'text', target: 'copyright', value: 'Copyright Second MLS.' },
  ]);
  assert.ok((await validateAndCompileGovernance(input)).blockers.some(blocker => blocker.code === 'policy_conflict'));
  input.candidates[1].mapping = { kind: 'text', target: 'copyright', value: 'Copyright Invented MLS.' };
  assert.ok((await validateAndCompileGovernance(input)).blockers.some(blocker => blocker.code === 'display_value_not_supported'));
});

test('the manifest hash has the agreed stable sorted serialization', async () => {
  const first = (await fixture(['Return at most five listings per request.'], [{ kind: 'limit', target: 'maxResults', value: 5 }])).documents[0];
  const second = await extractGovernanceDocument({ id: 'another', filename: 'terms.txt', contentType: 'text/plain', bytes: new TextEncoder().encode('Attribution must remain visible with every result.') });
  assert.equal(await sourceManifestHash([first, second]), await sourceManifestHash([second, first]));
  const { governanceSha256 } = await import('../lib/lvr/governance-types');
  assert.equal(await sourceManifestHash([first, second]), await governanceSha256(JSON.stringify([second, first].map(({ id, hash, textHash }) => ({ id, hash, textHash })))));
});
