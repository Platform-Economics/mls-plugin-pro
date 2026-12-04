import { normalizeListing } from './policy';
import { governanceSha256, type CompiledGovernanceRule } from './governance-types';
import type { FeedPolicy } from './types';
import type { BenchmarkResult } from './association-benchmark-types';

export const ASSOCIATION_JOURNEY_VERSION = 'lvr-launch-v1';
export interface FeedVerificationReceipt {
  providerId: string;
  providerRevision: string;
  checkedAt: string;
  accessVerified: boolean;
  displayVerified: boolean;
  displayPolicyHash?: string;
  sampleCount: number;
  displayableCount: number;
}

export function requiredDisplayFields(policy: FeedPolicy): string[] {
  const missing: string[] = [];
  if (!policy.approved) missing.push('authorized listing access');
  if (!policy.allowListingSearch || !policy.allowedStatuses.length) missing.push('permitted listing search');
  if (!policy.requireAttribution) missing.push('mandatory listing attribution');
  for (const [field, label] of [['sourceName', 'MLS source name'], ['sourceAgreement', 'governing agreement'], ['idxDisclosure', 'listing disclosure'], ['idxIconUrl', 'required attribution asset'], ['copyright', 'copyright notice']] as const) {
    if (!policy[field]?.trim()) missing.push(label);
  }
  return missing;
}

/** Same canonical snapshot used by the benchmark runner and release package. */
export async function launchPolicyHash(policy: FeedPolicy, rules: CompiledGovernanceRule[]) {
  return governanceSha256(JSON.stringify({ policy, rules: rules.map(rule => ({id:rule.id,text:rule.text,category:rule.category,conditions:rule.conditions,exceptions:rule.exceptions,enforcement:rule.enforcement})) }));
}

export function verifyListingSample(raw: Record<string, unknown>[], policy: FeedPolicy) {
  const displayed = raw.map(record => normalizeListing(record, policy)).filter(Boolean);
  return { sampleCount: raw.length, displayableCount: displayed.length, displayVerified: displayed.length > 0 };
}

/** A completed run must cover every required case with a governed pass. */
export function assessLaunchBenchmarks(input: {
  runStatus: string; policyHash: string; expectedPolicyHash: string;
  suiteVersion: string; expectedSuiteVersion: string; requiredScenarioIds: string[];
  results: Array<Pick<BenchmarkResult, 'scenarioId' | 'lane' | 'status'>>;
}) {
  const required = [...new Set(input.requiredScenarioIds)];
  const governed = input.results.filter(result => result.lane === 'governed');
  const duplicate = governed.length !== new Set(governed.map(result => result.scenarioId)).size;
  const matching = input.policyHash === input.expectedPolicyHash && input.suiteVersion === input.expectedSuiteVersion;
  const passed = matching && !duplicate ? required.filter(id => governed.some(result => result.scenarioId === id && result.status === 'pass')).length : 0;
  const failed = matching ? required.filter(id => governed.some(result => result.scenarioId === id && ['fail','error'].includes(result.status))).length : 0;
  return {passed,failed,pending:required.length-passed-failed,total:required.length,
    complete:input.runStatus === 'completed' && matching && !duplicate && required.length > 0 && passed === required.length,
    current:matching && !duplicate};
}
