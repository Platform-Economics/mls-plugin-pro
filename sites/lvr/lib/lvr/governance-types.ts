import { z } from 'zod';
import type { FeedPolicy } from './types';

export const GOVERNANCE_LIMITS = {
  bytes: 8 * 1024 * 1024,
  pages: 80,
  characters: 200_000,
  bundleCharacters: 200_000,
  documents: 10,
  lineCharacters: 600,
  lines: 8_000,
  chunkCharacters: 6_000,
  rulesPerChunk: 40,
  rules: 300,
  modelResponseBytes: 768 * 1024,
} as const;
export const GOVERNANCE_EXTRACTION_VERSION = 'lvr-text-v1';
export const GOVERNANCE_SCHEMA_VERSION = 'lvr-rules-v1';
export const GOVERNANCE_COMPILER_VERSION = 'lvr-compiler-v1';
export const DEFAULT_GOVERNANCE_MODEL = 'gpt-6.2-sol';

export class GovernanceError extends Error {
  constructor(public code: string, message: string, public status = 400, public retryable = false) {
    super(message);
    this.name = 'GovernanceError';
  }
}

export interface GovernanceLine { number: number; page: number | null; text: string }
export interface ExtractedDocument {
  id: string;
  hash: string;
  textHash: string;
  filename: string;
  mediaType: 'application/pdf' | 'text/plain' | 'text/markdown';
  pages: number;
  lines: GovernanceLine[];
  text: string;
  extractionVersion: string;
}
export interface GovernanceChunk {
  id: string;
  documentId: string;
  documentHash: string;
  firstLine: number;
  lastLine: number;
  text: string;
  lines: GovernanceLine[];
  contextBefore?: GovernanceLine[];
  contextAfter?: GovernanceLine[];
}

const identifier = z.string().min(1).max(180).regex(/^[A-Za-z0-9_.:-]+$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const shortText = z.string().trim().min(1).max(1_500);
export const governanceSourceSchema = z.object({
  documentId: identifier,
  documentHash: digest,
  firstLine: z.number().int().positive().max(GOVERNANCE_LIMITS.lines),
  lastLine: z.number().int().positive().max(GOVERNANCE_LIMITS.lines),
  quote: z.string().min(1).max(6_000),
}).strict();
export type GovernanceSource = z.infer<typeof governanceSourceSchema>;

export const governanceMappingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('flag'), target: z.enum(['allowListingSearch', 'allowClientInvites', 'allowCrmWrites', 'allowDotloopWrites', 'requireAttribution']), value: z.boolean() }).strict(),
  z.object({ kind: z.literal('limit'), target: z.enum(['maxResults', 'refreshHours']), value: z.number().positive().max(100_000) }).strict(),
  z.object({ kind: z.literal('statuses'), values: z.array(z.enum(['Active', 'Coming Soon', 'Pending', 'Closed'])).min(1).max(4) }).strict(),
  z.object({ kind: z.literal('text'), target: z.enum(['sourceName', 'idxDisclosure', 'copyright', 'idxIconUrl']), value: z.string().trim().min(1).max(2_000) }).strict(),
  z.object({ kind: z.literal('hosts'), values: z.array(z.string().max(253)).min(1).max(50) }).strict(),
  z.object({ kind: z.literal('write_tools'), values: z.array(z.string().max(2_300)).min(1).max(100) }).strict(),
  z.object({ kind: z.literal('instruction') }).strict(),
  z.object({ kind: z.literal('unsupported'), reason: shortText }).strict(),
]);
export type GovernanceMapping = z.infer<typeof governanceMappingSchema>;
export const governanceCandidateSchema = z.object({
  id: identifier,
  text: shortText,
  category: z.enum(['data_access', 'display', 'assistant_behavior', 'administrative']),
  modality: z.enum(['required', 'prohibited', 'permitted']),
  sources: z.array(governanceSourceSchema).min(1).max(8),
  conditions: z.array(shortText).max(12),
  exceptions: z.array(shortText).max(12),
  ambiguities: z.array(shortText).max(12),
  mapping: governanceMappingSchema,
}).strict();
export type GovernanceCandidate = z.infer<typeof governanceCandidateSchema>;

export const governanceCoverageSchema = z.object({
  documentId: identifier,
  documentHash: digest,
  firstLine: z.number().int().positive().max(GOVERNANCE_LIMITS.lines),
  lastLine: z.number().int().positive().max(GOVERNANCE_LIMITS.lines),
  classification: z.enum(['requirement', 'context', 'unresolved']),
  ruleIds: z.array(identifier).max(GOVERNANCE_LIMITS.rulesPerChunk),
  reason: shortText,
}).strict();
export type GovernanceCoverage = z.infer<typeof governanceCoverageSchema>;
export const generatedChunkSchema = z.object({
  rules: z.array(governanceCandidateSchema).max(GOVERNANCE_LIMITS.rulesPerChunk),
  coverage: z.array(governanceCoverageSchema).min(1).max(500),
}).strict();
export interface GeneratedChunk extends z.infer<typeof generatedChunkSchema> {
  chunkId: string;
  model: string;
  responseId: string;
}

export const governanceAuditSchema = z.object({
  coverageComplete: z.boolean(),
  findings: z.array(z.object({
    kind: z.enum(['omission', 'conflict', 'ambiguity', 'unresolved_reference']),
    severity: z.enum(['blocking', 'warning']),
    message: shortText,
    ruleIds: z.array(identifier).max(30),
    sources: z.array(governanceSourceSchema).min(1).max(8),
  }).strict()).max(100),
}).strict();
export interface GovernanceAudit extends z.infer<typeof governanceAuditSchema> {
  model: string;
  responseId: string;
}
export interface GovernanceIssue { code: string; message: string; ruleIds: string[] }
export interface CompiledGovernanceRule extends GovernanceCandidate {
  enforcement: 'server' | 'renderer' | 'instruction' | 'unsupported';
  enforcementReason: string;
}
export interface GovernanceCompilation {
  policy: FeedPolicy;
  rules: CompiledGovernanceRule[];
  blockers: GovernanceIssue[];
  warnings: GovernanceIssue[];
  termsText: string;
  sourceManifestHash: string;
  publishable: boolean;
}

/** Stable cryptographic hashes; no runtime/provider state enters a source manifest. */
export async function governanceSha256(value: string | Uint8Array): Promise<string> {
  const input = typeof value === 'string' ? new TextEncoder().encode(value) : Uint8Array.from(value);
  const hash = await crypto.subtle.digest('SHA-256', input);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function sourceManifestHash(documents: readonly ExtractedDocument[]): Promise<string> {
  return governanceSha256(JSON.stringify([...documents].sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, hash, textHash }) => ({ id, hash, textHash }))));
}

/** A dedicated JSON Schema for the provider; Zod independently checks business bounds. */
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const str = { type: 'string' };
const number = { type: 'number' };
const integer = { type: 'integer' };
const strings = { type: 'array', items: str };
const enumeration = (values: string[]) => ({ type: 'string', enum: values });
const sourceJson = object({ documentId: str, documentHash: str, firstLine: integer, lastLine: integer, quote: str });
const mappingJson = { anyOf: [
  object({ kind: enumeration(['flag']), target: enumeration(['allowListingSearch', 'allowClientInvites', 'allowCrmWrites', 'allowDotloopWrites', 'requireAttribution']), value: { type: 'boolean' } }),
  object({ kind: enumeration(['limit']), target: enumeration(['maxResults', 'refreshHours']), value: number }),
  object({ kind: enumeration(['statuses']), values: { type: 'array', items: enumeration(['Active', 'Coming Soon', 'Pending', 'Closed']) } }),
  object({ kind: enumeration(['text']), target: enumeration(['sourceName', 'idxDisclosure', 'copyright', 'idxIconUrl']), value: str }),
  object({ kind: enumeration(['hosts']), values: strings }),
  object({ kind: enumeration(['write_tools']), values: strings }),
  object({ kind: enumeration(['instruction']) }),
  object({ kind: enumeration(['unsupported']), reason: str }),
] };
const candidateJson = object({
  id: str, text: str,
  category: enumeration(['data_access', 'display', 'assistant_behavior', 'administrative']),
  modality: enumeration(['required', 'prohibited', 'permitted']),
  sources: { type: 'array', items: sourceJson }, conditions: strings, exceptions: strings, ambiguities: strings, mapping: mappingJson,
});
export const GOVERNANCE_GENERATION_JSON_SCHEMA = object({
  rules: { type: 'array', items: candidateJson },
  coverage: { type: 'array', items: object({
    documentId: str, documentHash: str, firstLine: integer, lastLine: integer,
    classification: enumeration(['requirement', 'context', 'unresolved']), ruleIds: strings, reason: str,
  }) },
});
export const GOVERNANCE_AUDIT_JSON_SCHEMA = object({
  coverageComplete: { type: 'boolean' },
  findings: { type: 'array', items: object({
    kind: enumeration(['omission', 'conflict', 'ambiguity', 'unresolved_reference']),
    severity: enumeration(['blocking', 'warning']), message: str, ruleIds: strings,
    sources: { type: 'array', items: sourceJson },
  }) },
});
