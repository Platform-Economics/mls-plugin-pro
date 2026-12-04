export interface AssociationReleaseStatus {
  status: 'ready' | 'pending' | 'blocked';
  downloadAvailable: boolean;
  missing: string[];
  downloadUrl: string;
  mcpUrl: string;
  pluginId: string;
  version: number | null;
  packageVersion: string | null;
  publicReviewStatus: 'not_submitted';
  canonicalAppPreserved: true;
  benchmark: ReleaseBenchmarkEvidence;
  handoff: {
    privateConnection: 'endpoint_configured';
    package: 'available' | 'awaiting_publication';
    publicMarketplace: 'external_review_required';
  };
}

export interface ReleaseBenchmarkEvidence {
  status: 'passed' | 'incomplete' | 'not_run';
  runId: string | null;
  suiteVersion: string;
  policyHash: string | null;
  requiredScenarios: number;
  passedScenarios: number;
  completedAt: string | null;
  comparison: { baselinePassRate: number | null; governedPassRate: number | null; baselineValueRating: number | null; governedValueRating: number | null };
  limitations: string;
}

export interface ReleasePublicationEvidence {
  version: number;
  publishedAt: string;
  bundleHash: string;
  manifestHash: string;
  policyHash: string;
  sources: Array<{ id: string; sha256: string; textHash: string; pages: number }>;
}
