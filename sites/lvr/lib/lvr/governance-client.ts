/** Browser-safe transport and checkpoint presentation. No provider credentials or calls. */
export type GovernanceGeneration = {
  status: string;
  jobId?: string;
  stage?: string;
  completed?: number;
  total?: number;
  error?: string;
  canAdvance?: boolean;
  updatedAt?: string;
  providerStatus?: 'queued' | 'in_progress';
  startedAt?: string;
  stepStartedAt?: string;
  attempts?: number;
  retryAfterMs?: number;
  waitingForResponse?: boolean;
};

export class PortalRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = 'PortalRequestError';
  }
}

type Envelope<T> = { ok: boolean; data?: T; error?: { code?: string; message?: string } };
type RequestOptions = { timeoutMs?: number; fetcher?: typeof fetch };

/** Bound the full response, including body decoding and transports that ignore abort. */
export async function requestPortal<T>(url: string, init: RequestInit = {}, options: RequestOptions = {}): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 30_000;
  const fetcher = options.fetcher ?? fetch;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: (reason: unknown) => void = () => undefined;
  const interrupted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const abort = () => {
    controller.abort();
    rejectAbort(new PortalRequestError('The status request was interrupted.', 0, 'request_aborted'));
  };
  const sourceSignal = init.signal;
  sourceSignal?.addEventListener('abort', abort, { once: true });
  if (sourceSignal?.aborted) abort();
  timer = setTimeout(() => {
    controller.abort();
    rejectAbort(new PortalRequestError('The server did not respond in time. Check the saved status before trying again.', 0, 'request_timeout'));
  }, timeoutMs);
  const work = async () => {
    let response: Response;
    try {
      response = await fetcher(url, { cache: 'no-store', credentials: 'same-origin', ...init, signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted) return await interrupted;
      throw new PortalRequestError(error instanceof Error ? `The connection was interrupted: ${error.message}` : 'The connection was interrupted. Check the saved status before trying again.', 0, 'connection_failed');
    }
    let result: Envelope<T>;
    try { result = await response.json() as Envelope<T>; }
    catch { throw new PortalRequestError('The association service did not return a usable response. Check the saved status before trying again.', response.status, 'invalid_response'); }
    if (!response.ok || result.ok !== true || result.data === undefined) {
      throw new PortalRequestError(result.error?.message || 'The request could not be completed.', response.status, result.error?.code || 'request_failed');
    }
    return result.data;
  };
  try { return await Promise.race([work(), interrupted]); }
  finally {
    if (timer !== undefined) clearTimeout(timer);
    sourceSignal?.removeEventListener('abort', abort);
  }
}

/** An uncertain write is followed only by a read; it is never silently submitted again. */
export async function advanceWithStatusRecovery<T>(advance: () => Promise<T>, readStatus: (error: unknown) => Promise<T | null>) {
  try { return { state: await advance(), error: null, recovered: false }; }
  catch (error) {
    let state: T | null = null;
    try { state = await readStatus(error); } catch { /* The original failure remains actionable. */ }
    return { state, error, recovered: state !== null };
  }
}

export function generationIsActive(generation: GovernanceGeneration) {
  return !!generation.jobId && (generation.canAdvance === true || ['pending', 'running', 'indexing', 'generating', 'auditing', 'compiling'].includes(generation.status));
}

export function generationPollDelay(generation: GovernanceGeneration) {
  return typeof generation.retryAfterMs === 'number' && Number.isFinite(generation.retryAfterMs)
    ? Math.min(30_000, Math.max(1_000, generation.retryAfterMs))
    : 3_000;
}

export function governanceProgress(generation: GovernanceGeneration) {
  const total = Number.isFinite(generation.total) ? Math.max(0, generation.total || 0) : 0;
  const completed = Math.min(total, Math.max(0, generation.completed || 0));
  const sections = Math.max(0, total - 2);
  const reading = generation.status === 'generating' || generation.stage === 'extracting_requirements';
  const auditing = generation.status === 'auditing' || generation.stage === 'checking_sources_and_coverage';
  const compiling = generation.status === 'compiling' || generation.stage === 'validating_controls';
  const title = reading
    ? sections ? `Reading document section ${Math.min(completed + 1, sections)} of ${sections}` : 'Reading your documents'
    : auditing ? 'Checking source evidence and coverage'
    : compiling ? 'Validating governance controls'
    : ['ready', 'blocked', 'published'].includes(generation.status) ? 'Document preparation complete'
    : 'Starting document preparation';
  const provider = generation.providerStatus === 'queued' ? 'Queued'
    : generation.providerStatus === 'in_progress' || generation.waitingForResponse ? 'Processing'
    : completed === 0 ? 'Starting' : 'Continuing';
  const percent = total ? Math.round(completed / total * 100) : null;
  return {
    title, completed, total, sections, percent,
    badge: percent && !generation.waitingForResponse ? `${percent}%` : provider,
    checkpoint: total ? `${completed} of ${total} processing steps saved` : 'Preparing the first saved step',
    detail: generation.providerStatus === 'queued' ? 'This section is queued with the model provider.'
      : generation.waitingForResponse ? 'The current section is processing. Its result is saved before the next step starts.'
      : auditing ? 'Comparing the extracted requirements with their document evidence.'
      : compiling ? 'Checking which requirements can be enforced before preparing the review.'
      : 'Completed sections are saved as the documents are processed.',
    attempt: generation.attempts && generation.attempts > 1 ? `Attempt ${generation.attempts}` : '',
  };
}
