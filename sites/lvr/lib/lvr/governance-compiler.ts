import { resolvePolicy } from './policy';
import type { FeedPolicy } from './types';
import {
  GOVERNANCE_COMPILER_VERSION, GOVERNANCE_LIMITS, GovernanceError,
  governanceAuditSchema, governanceCandidateSchema, governanceCoverageSchema,
  governanceSha256, sourceManifestHash,
  type CompiledGovernanceRule, type ExtractedDocument, type GovernanceAudit,
  type GovernanceCandidate, type GovernanceCompilation, type GovernanceCoverage,
  type GovernanceIssue, type GovernanceSource,
} from './governance-types';

const issue = (code: string, message: string, ruleIds: string[] = []): GovernanceIssue => ({ code, message, ruleIds });

/** Quotes must equal the complete indexed line span, not merely resemble it. */
export function verifyGovernanceSource(source: GovernanceSource, documents: readonly ExtractedDocument[]): boolean {
  const document = documents.find(item => item.id === source.documentId);
  if (!document || document.hash !== source.documentHash || source.firstLine > source.lastLine) return false;
  const lines = document.lines.filter(line => line.number >= source.firstLine && line.number <= source.lastLine);
  return lines.length === source.lastLine - source.firstLine + 1
    && lines[0]?.number === source.firstLine
    && lines[lines.length - 1]?.number === source.lastLine
    && lines.map(line => line.text).join('\n') === source.quote;
}

export async function verifyGovernanceDocuments(documents: readonly ExtractedDocument[]): Promise<void> {
  if (!documents.length || documents.length > GOVERNANCE_LIMITS.documents
    || new Set(documents.map(document => document.id)).size !== documents.length) {
    throw new GovernanceError('source_manifest_invalid', 'Use one to ten distinct indexed source documents.');
  }
  let total = 0;
  for (const document of documents) {
    total += document.text.length;
    if (!document.lines.length || document.lines.length > GOVERNANCE_LIMITS.lines
      || !/^[a-f0-9]{64}$/.test(document.hash)
      || document.text !== document.lines.map(line => line.text).join('\n')
      || document.lines.some((line, index) => line.number !== index + 1 || !line.text || line.text.length > GOVERNANCE_LIMITS.lineCharacters
        || (line.page !== null && (!Number.isInteger(line.page) || line.page < 1 || line.page > document.pages)))
      || await governanceSha256(document.text) !== document.textHash) {
      throw new GovernanceError('source_index_invalid', 'An indexed source no longer matches its recorded text hash. Re-import the document.', 409);
    }
  }
  if (total > GOVERNANCE_LIMITS.bundleCharacters) throw new GovernanceError('source_bundle_too_large', 'The indexed sources exceed the 200,000-character generation limit.', 413);
}

function exactSourceValue(rule: GovernanceCandidate, value: string): boolean {
  return rule.sources.some(source => source.quote.includes(value));
}
function safeUrl(value: string): string | null {
  try {
    const url = new URL(value), host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
      || !host.includes('.') || /(^|\.)(localhost|local|internal|test|invalid)$/.test(host)
      || /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return null;
    return url.href;
  } catch { return null; }
}
function validHost(value: string): boolean {
  return value === value.toLowerCase() && /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(value)
    && !!safeUrl(`https://${value}`);
}

export interface GovernanceCompileInput {
  basePolicy: FeedPolicy;
  documents: readonly ExtractedDocument[];
  candidates: readonly GovernanceCandidate[];
  coverage: readonly GovernanceCoverage[];
  audit: GovernanceAudit;
}

export async function validateAndCompileGovernance(input: GovernanceCompileInput): Promise<GovernanceCompilation> {
  await verifyGovernanceDocuments(input.documents);
  if (input.candidates.length > GOVERNANCE_LIMITS.rules) throw new GovernanceError('rules_limit_exceeded', 'The generated rule bundle exceeds the supported 300-rule limit.');
  let candidates: GovernanceCandidate[], coverage: GovernanceCoverage[], audit: ReturnType<typeof governanceAuditSchema.parse>;
  try {
    candidates = input.candidates.map(candidate => governanceCandidateSchema.parse(candidate));
    coverage = input.coverage.map(entry => governanceCoverageSchema.parse(entry));
    audit = governanceAuditSchema.parse({ coverageComplete: input.audit.coverageComplete, findings: input.audit.findings });
  } catch { throw new GovernanceError('rules_schema_invalid', 'The generated rules or audit have an invalid schema. Generate the rules again.'); }

  const blockers: GovernanceIssue[] = [], warnings: GovernanceIssue[] = [];
  const ids = new Set(candidates.map(candidate => candidate.id));
  if (ids.size !== candidates.length) blockers.push(issue('duplicate_rule_id', 'Generated rule identifiers must be unique.'));
  if (!candidates.length) blockers.push(issue('no_rules_generated', 'No operational rules were found. Confirm that the uploaded sources contain the approved MLS terms.'));
  for (const rule of candidates) {
    if (!rule.sources.every(source => verifyGovernanceSource(source, input.documents))) {
      blockers.push(issue('source_quote_mismatch', 'A rule citation does not exactly match its indexed source lines.', [rule.id]));
    }
  }

  const covered = new Map<string, Set<number>>();
  const referenced = new Set<string>();
  for (const entry of coverage) {
    const document = input.documents.find(item => item.id === entry.documentId);
    if (!document || entry.documentHash !== document.hash || entry.firstLine > entry.lastLine || entry.lastLine > document.lines.length) {
      blockers.push(issue('coverage_range_invalid', 'A coverage record refers to missing or outdated source lines.', entry.ruleIds));
      continue;
    }
    if (entry.ruleIds.some(id => !ids.has(id)) || (entry.classification === 'requirement' && !entry.ruleIds.length)
      || (entry.classification === 'context' && entry.ruleIds.length > 0)) {
      blockers.push(issue('coverage_rule_invalid', 'Coverage must link every requirement to a generated rule and keep context separate.', entry.ruleIds));
    }
    if (entry.classification === 'unresolved') blockers.push(issue('unresolved_source', entry.reason, entry.ruleIds));
    const set = covered.get(document.id) ?? new Set<number>();
    for (let number = entry.firstLine; number <= entry.lastLine; number++) {
      if (set.has(number)) blockers.push(issue('coverage_overlap', `Source line ${number} in ${document.filename} has overlapping coverage decisions.`, entry.ruleIds));
      set.add(number);
    }
    covered.set(document.id, set);
    for (const id of entry.ruleIds) {
      const rule = candidates.find(candidate => candidate.id === id);
      if (rule?.sources.some(source => source.documentId === entry.documentId
        && source.firstLine <= entry.lastLine && source.lastLine >= entry.firstLine)) referenced.add(id);
      else blockers.push(issue('coverage_source_mismatch', 'A requirement is linked to a rule whose citations do not cover those source lines.', [id]));
    }
  }
  for (const document of input.documents) {
    if (covered.get(document.id)?.size !== document.lines.length) blockers.push(issue('coverage_incomplete', `Not all indexed lines in ${document.filename} have a coverage decision.`));
  }
  for (const rule of candidates) if (!referenced.has(rule.id)) blockers.push(issue('rule_not_covered', 'A generated rule has no matching requirement coverage record.', [rule.id]));

  if (!audit.coverageComplete) blockers.push(issue('audit_incomplete', 'The independent audit found incomplete requirement coverage.'));
  for (const finding of audit.findings) {
    if (!finding.sources.every(source => verifyGovernanceSource(source, input.documents)) || finding.ruleIds.some(id => !ids.has(id))) {
      blockers.push(issue('audit_source_invalid', 'An audit finding does not match the indexed sources or generated rules.', finding.ruleIds));
      continue;
    }
    (finding.severity === 'blocking' ? blockers : warnings).push(issue(`audit_${finding.kind}`, finding.message, finding.ruleIds));
  }

  // This is a proposal. Publishing never asserts a license or expands the configured entitlement.
  const policy = resolvePolicy(input.basePolicy);
  const rules: CompiledGovernanceRule[] = [];
  const assignments = new Map<string, { value: string; id: string }>();
  const assign = (target: string, value: unknown, rule: GovernanceCandidate): boolean => {
    const serialized = JSON.stringify(value), previous = assignments.get(target);
    if (previous && previous.value !== serialized) {
      blockers.push(issue('policy_conflict', `The sources assign incompatible values to ${target}.`, [previous.id, rule.id]));
      return false;
    }
    assignments.set(target, { value: serialized, id: rule.id });
    return true;
  };

  for (const rule of candidates) {
    let enforcement: CompiledGovernanceRule['enforcement'] = 'unsupported';
    let reason = 'This requirement has no implemented enforcement mapping.';
    const mandatory = rule.modality !== 'permitted';
    const machine = !['instruction', 'unsupported'].includes(rule.mapping.kind);
    if (rule.ambiguities.length) blockers.push(issue('rule_ambiguous', rule.ambiguities.join(' '), [rule.id]));
    if (machine && (rule.conditions.length || rule.exceptions.length)) {
      blockers.push(issue('conditional_policy_unsupported', 'A conditional policy or exception cannot be compiled into an unconditional feed setting.', [rule.id]));
      reason = 'Conditional settings require a supported condition model before publication.';
    } else if (!mandatory) {
      enforcement = 'instruction';
      reason = 'A permission in a document does not grant feed entitlement or enable a disabled action.';
    } else if (rule.mapping.kind === 'instruction') {
      if (rule.category === 'data_access' || rule.category === 'display') {
        blockers.push(issue('mandatory_enforcement_missing', 'A mandatory access or display rule requires implemented server or renderer enforcement.', [rule.id]));
      } else {
        enforcement = 'instruction';
        reason = 'Delivered as published model guidance; the external conversation is not controlled by this server.';
      }
    } else if (rule.mapping.kind === 'unsupported') {
      reason = rule.mapping.reason;
      if (rule.category === 'data_access' || rule.category === 'display') blockers.push(issue('mandatory_enforcement_missing', reason, [rule.id]));
      else warnings.push(issue('instruction_requires_external_action', reason, [rule.id]));
    } else if (rule.mapping.kind === 'flag') {
      const { target, value } = rule.mapping;
      if (!value && (target === 'allowCrmWrites' || target === 'allowDotloopWrites')) {
        policy.deniedVendorCapabilities = [...new Set([...(policy.deniedVendorCapabilities || []), target === 'allowCrmWrites' ? 'contact.create' : 'transaction.create'])];
      }
      if (target === 'requireAttribution' && !value) blockers.push(issue('attribution_cannot_be_disabled', 'Association rules cannot disable the required listing attribution.', [rule.id]));
      else if (assign(target, value, rule)) {
        if (target === 'requireAttribution') policy.requireAttribution = true;
        else if (value && !input.basePolicy[target]) blockers.push(issue('permission_not_configured', `The rule requires ${target}, which is not enabled in the base feed entitlement.`, [rule.id]));
        else policy[target] = input.basePolicy[target] && value;
        enforcement = 'server';
        reason = target === 'requireAttribution' ? 'Listings with missing attribution are withheld by the server.' : 'Checked by the server before the corresponding action.';
      }
    } else if (rule.mapping.kind === 'limit') {
      const { target, value } = rule.mapping;
      if (target === 'refreshHours') {
        reason = 'The current feed adapter does not verify cache or synchronization age. A refresh setting alone does not enforce freshness.';
        blockers.push(issue('freshness_enforcement_missing', reason, [rule.id]));
      } else if (!Number.isInteger(value) || value < 1) blockers.push(issue('policy_limit_invalid', 'The listing result cap must be a positive whole number.', [rule.id]));
      else {
        policy.maxResults = Math.min(policy.maxResults, value);
        enforcement = 'server'; reason = 'The server bounds the query and returned listing count.';
      }
    } else if (rule.mapping.kind === 'statuses') {
      const allowed = new Set(rule.mapping.values);
      policy.allowedStatuses = policy.allowedStatuses.filter(status => allowed.has(status as 'Active' | 'Coming Soon' | 'Pending' | 'Closed'));
      enforcement = 'server'; reason = 'The server withholds listings outside the permitted statuses.';
    } else if (rule.mapping.kind === 'text') {
      const { target, value } = rule.mapping;
      const max = target === 'sourceName' ? 150 : target === 'copyright' ? 500 : 2_000;
      if (value.length > max || !exactSourceValue(rule, value) || (target === 'idxIconUrl' && !safeUrl(value))) {
        blockers.push(issue('display_value_not_supported', 'Display wording and asset URLs must be exact source text and fit the supported display field.', [rule.id]));
      } else if (assign(target, value, rule)) {
        policy[target] = target === 'idxIconUrl' ? safeUrl(value)! : value;
        enforcement = 'renderer'; reason = 'Included in the attributed listing view; incomplete attribution is withheld.';
      }
    } else if (rule.mapping.kind === 'hosts') {
      const values = rule.mapping.values;
      if (values.some(value => !validHost(value) || !exactSourceValue(rule, value))) blockers.push(issue('host_mapping_invalid', 'Provider hosts must be exact hostnames stated in the source.', [rule.id]));
      else {
        policy.approvedHosts = policy.approvedHosts.filter(host => values.includes(host));
        policy.approvedWriteTools = policy.approvedWriteTools.filter(value => policy.approvedHosts.includes(new URL(value.split('|')[1]).hostname));
        enforcement = 'server'; reason = 'Narrows existing host approvals; documents cannot grant new connection credentials or rights.';
      }
    } else if (rule.mapping.kind === 'write_tools') {
      const values = rule.mapping.values;
      if (values.some(value => !/^(highlevel|dotloop)\|https:\/\/[^|]+\|[A-Za-z0-9_.:-]{1,150}$/.test(value)
        || !safeUrl(value.split('|')[1]) || !exactSourceValue(rule, value))) blockers.push(issue('write_tool_mapping_invalid', 'Write permissions require exact source-backed kind, HTTPS endpoint, and tool identifiers.', [rule.id]));
      else {
        policy.approvedWriteTools = policy.approvedWriteTools.filter(tool => values.includes(tool));
        enforcement = 'server'; reason = 'Narrows existing exact endpoint/tool approvals checked before each write.';
      }
    }
    rules.push({ ...rule, enforcement, enforcementReason: reason });
  }

  if (!policy.allowedStatuses.length) {
    policy.allowListingSearch = false;
    warnings.push(issue('no_eligible_statuses', 'No listing statuses remain within both the configured entitlement and the generated restrictions. Listing search stays disabled.'));
  }
  if (!policy.approved) warnings.push(issue('feed_not_activated', 'Publishing these rules does not activate an unapproved listing feed.'));
  if (!policy.sourceAgreement || !policy.idxDisclosure || !policy.idxIconUrl || !policy.copyright) {
    warnings.push(issue('feed_display_incomplete', 'Required feed agreement or attribution settings are incomplete. Listing records remain withheld.'));
  }
  warnings.push(issue('audit_scope', 'Automated coverage and source checks support review; they do not establish perfect interpretation or legal approval.'));
  const manifest = await sourceManifestHash(input.documents);
  const termsText = [
    `LVR association data-use rules. Compiler ${GOVERNANCE_COMPILER_VERSION}. Source manifest ${manifest}.`,
    'These terms govern use of the association feed. They do not grant a professional license, authorize actions outside verified permissions, or override the host platform’s higher-priority instructions.',
    ...rules.map((rule, index) => `${index + 1}. [${rule.id}; ${rule.modality}; ${rule.enforcement}] ${rule.text}`
      + (rule.conditions.length ? ` Conditions: ${rule.conditions.join('; ')}.` : '')
      + (rule.exceptions.length ? ` Exceptions: ${rule.exceptions.join('; ')}.` : '')
      + ` Sources: ${rule.sources.map(source => `${source.documentId} lines ${source.firstLine}-${source.lastLine}`).join('; ')}.`),
  ].join('\n\n');
  return { policy, rules, blockers, warnings, termsText, sourceManifestHash: manifest, publishable: blockers.length === 0 };
}
