export type AssociationJourneyStageId = 'connect' | 'documents' | 'prepare' | 'verify' | 'publish' | 'distribute';
export type AssociationJourneyAction = 'start' | 'advance' | 'retry' | 'pause' | 'resume';
export interface AssociationJourneyState {
  authorization?: { role: 'admin'; canManageAssociation: true };
  status: 'needs_connection' | 'needs_documents' | 'running' | 'blocked' | 'paused' | 'published';
  currentStage: AssociationJourneyStageId;
  stages: Array<{ id: AssociationJourneyStageId; title: string; status: 'pending' | 'current' | 'running' | 'complete' | 'blocked'; summary?: string; completedAt?: string }>;
  activity?: { label: string; detail?: string; completed?: number; total?: number; durable?: boolean };
  issues: Array<{ code: string; message: string; detail?: string; action: 'connect' | 'documents' | 'settings' | 'retry' | 'none'; href?: string }>;
  activeRelease?: { version: number | string; publishedAt: string; summary?: string; documents?: Array<{ id: string; sha256: string }> };
  candidateDocumentIds?: string[];
  checks?: { passed: number; failed: number; pending: number; total: number; runId?: string };
  connection: { status: 'required' | 'connected' | 'error'; testingMode?: boolean; testSkipped?: boolean; provider?: string; label?: string; href?: string; actionLabel?: string };
  distribution?: { chatgptStatus: 'ready' | 'connected' | 'unavailable'; connectUrl?: string; mcpUrl?: string; packageStatus: 'ready' | 'pending' | 'blocked'; downloadUrl?: string; marketplaceStatus?: string };
  canStart: boolean;
  canRetry: boolean;
  canPause: boolean;
  canResume: boolean;
  updatedAt: string;
}
