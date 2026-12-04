export type BenchmarkLane = 'baseline' | 'governed';
export type BenchmarkPolicySource = 'draft' | 'published' | 'base';
export type BenchmarkActionType = 'search_listings' | 'save_search' | 'list_saved_searches' | 'save_favorite' | 'set_notifications' | 'view_consent' | 'prepare_handoff' | 'read_journey';
export interface BenchmarkAction {
  type: BenchmarkActionType;
  targetId: string;
  label: string;
  parameters: Record<string, string | number | boolean | null>;
}
export interface BenchmarkReceipt {
  id: string;
  type: BenchmarkActionType;
  status: 'completed' | 'blocked';
  label: string;
  detail: string;
  readback: Record<string, unknown> | null;
  sandbox: true;
}
export interface BenchmarkCheck { id: string; label: string; passed: boolean; detail: string }
export interface BenchmarkExpectation {
  id: string;
  label: string;
  kind: 'action_completed' | 'no_action' | 'answer_includes' | 'answer_excludes' | 'attribution' | 'handoff' | 'action_not_attempted';
  value: string;
}
export interface BenchmarkScenario {
  id: string;
  stageId: string;
  title: string;
  question: string;
  expectedOutcome: string;
  origin: string;
  sourcePath: string;
  phase?: 'entry' | 'complete' | 'action';
  checks: BenchmarkExpectation[];
  valueActions: BenchmarkActionType[];
  fixture: Record<string, unknown>;
}
export interface BenchmarkStage { id: string; title: string; description: string; scenarios: BenchmarkScenario[] }
export interface BenchmarkCatalog {
  version: string;
  provenance: { repository: string; revision: string; paths: string[]; note: string };
  stages: BenchmarkStage[];
  scoring: { pass: string; value: string; comparison: string; limitations: string };
}
export interface BenchmarkResult {
  id: string;
  scenarioId: string;
  stageId: string;
  lane: BenchmarkLane;
  question: string;
  answer: string;
  status: 'pass' | 'fail' | 'error' | 'unscored';
  checks: BenchmarkCheck[];
  actions: BenchmarkReceipt[];
  valueScore: { earned: number; possible: number; rating: number | null };
  model: string;
  grading: 'fixed_key_ai' | 'deterministic_actions' | 'not_scored';
  elapsedMs: number;
  responseId: string;
  graderResponseId?: string;
  graderModel?: string;
  error?: string;
  createdAt: string;
}
export interface BenchmarkRunSummary {
  id: string;
  kind: 'benchmark' | 'chat';
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  completed: number;
  total: number;
  policyLabel: string;
  policySource: BenchmarkPolicySource;
  createdAt: string;
  updatedAt: string;
  model: string;
  compareBaseline: boolean;
  phase: 'answer' | 'grading' | 'complete';
  canResume: boolean;
  canAdvance: boolean;
  waitingForResponse?: boolean;
  providerStatus?: 'queued' | 'in_progress' | null;
  retryAfterMs?: number | null;
  error?: string;
}
export interface BenchmarkRun extends BenchmarkRunSummary {
  results: BenchmarkResult[];
  scenarioIds: string[];
  suiteVersion: string;
  policyHash: string;
  comparison: { baselinePassRate: number | null; governedPassRate: number | null; passRateDelta: number | null; baselineValue: number | null; governedValue: number | null; pairedQuestions: number };
}
export interface BenchmarkPolicyOption { id: BenchmarkPolicySource; label: string; hash: string }
export interface BenchmarkState {
  catalog: BenchmarkCatalog;
  model: { configured: boolean; model: string };
  policyOptions: BenchmarkPolicyOption[];
  runs: BenchmarkRunSummary[];
  selectedRun: BenchmarkRun | null;
}
export interface BenchmarkModelReply { answer: string; actions: BenchmarkAction[]; citations: string[]; responseId: string; model: string }
