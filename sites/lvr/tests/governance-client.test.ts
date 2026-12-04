import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advanceWithStatusRecovery, generationIsActive, generationPollDelay, governanceProgress, PortalRequestError, requestPortal, type GovernanceGeneration } from '../lib/lvr/governance-client';

const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const errorCode = (expected: string) => (error: unknown) => error instanceof PortalRequestError && error.code === expected;

test('a transport that ignores abort cannot leave the request pending indefinitely', { timeout: 1_000 }, async () => {
  let signal: AbortSignal | null | undefined;
  const fetcher: typeof fetch = async (_url, init) => {
    signal = init?.signal;
    return new Promise<Response>(() => undefined);
  };
  await assert.rejects(requestPortal('/status', {}, { fetcher, timeoutMs: 10 }), errorCode('request_timeout'));
  assert.equal(signal?.aborted, true);
});

test('the request deadline also bounds a response body that never finishes', { timeout: 1_000 }, async () => {
  const fetcher: typeof fetch = async () => ({ ok: true, status: 200, json: () => new Promise(() => undefined) }) as unknown as Response;
  await assert.rejects(requestPortal('/status', {}, { fetcher, timeoutMs: 10 }), errorCode('request_timeout'));
});

test('an uncertain advance is recovered by GET without duplicating the write', { timeout: 1_000 }, async () => {
  const calls: string[] = [];
  const saved: GovernanceGeneration = { jobId: 'saved-job', status: 'generating', completed: 1, total: 4, canAdvance: true };
  const fetcher: typeof fetch = async (_url, init) => {
    const method = init?.method || 'GET'; calls.push(method);
    return method === 'POST' ? new Promise<Response>(() => undefined) : ok(saved);
  };
  const result = await advanceWithStatusRecovery(
    () => requestPortal<GovernanceGeneration>('/governance', { method: 'POST' }, { fetcher, timeoutMs: 10 }),
    () => requestPortal<GovernanceGeneration>('/governance', {}, { fetcher, timeoutMs: 10 }),
  );
  assert.deepEqual(calls, ['POST', 'GET']);
  assert.equal(result.recovered, true);
  assert.equal(result.state?.completed, 1);
  assert.ok(errorCode('request_timeout')(result.error));
});

test('failed recovery preserves the original interruption without an automatic resubmit', async () => {
  let writes = 0; let reads = 0;
  const original = new PortalRequestError('Connection interrupted', 0, 'connection_failed');
  const result = await advanceWithStatusRecovery(
    async () => { writes++; throw original; },
    async () => { reads++; throw new Error('Status unavailable'); },
  );
  assert.equal(writes, 1); assert.equal(reads, 1);
  assert.equal(result.state, null); assert.equal(result.error, original); assert.equal(result.recovered, false);
});

test('queued and processing responses retain their checkpoint until the server commits it', async () => {
  const states: GovernanceGeneration[] = [
    { jobId: 'run', status: 'generating', completed: 0, total: 3, canAdvance: true, waitingForResponse: true, providerStatus: 'queued', retryAfterMs: 5_000 },
    { jobId: 'run', status: 'generating', completed: 0, total: 3, canAdvance: true, waitingForResponse: true, providerStatus: 'in_progress', retryAfterMs: 4_000 },
    { jobId: 'run', status: 'auditing', completed: 1, total: 3, canAdvance: true },
    { jobId: 'run', status: 'compiling', completed: 2, total: 3, canAdvance: true },
    { jobId: 'run', status: 'ready', completed: 3, total: 3, canAdvance: false },
  ];
  let calls = 0;
  const fetcher: typeof fetch = async () => ok(states[calls++]);
  const saved: number[] = [];
  let generation: GovernanceGeneration = { jobId: 'run', status: 'generating', completed: 0, total: 3, canAdvance: true };
  while (generationIsActive(generation)) {
    generation = await requestPortal('/governance', { method: 'POST' }, { fetcher });
    saved.push(governanceProgress(generation).completed);
  }
  assert.deepEqual(saved, [0, 0, 1, 2, 3]);
  assert.equal(calls, 5);
  assert.equal(generationPollDelay(states[0]), 5_000);
  assert.equal(generationPollDelay(states[1]), 4_000);
  assert.equal(generationPollDelay(states[2]), 3_000);
});

test('the first pending section has a meaningful status instead of a bare zero percent', () => {
  const queued = governanceProgress({ status: 'generating', completed: 0, total: 7, providerStatus: 'queued', waitingForResponse: true });
  assert.equal(queued.title, 'Reading document section 1 of 5');
  assert.equal(queued.badge, 'Queued'); assert.equal(queued.checkpoint, '0 of 7 processing steps saved');
  const audit = governanceProgress({ status: 'auditing', completed: 5, total: 7 });
  assert.equal(audit.title, 'Checking source evidence and coverage'); assert.equal(audit.completed, 5);
  assert.equal(governanceProgress({ status: 'compiling', completed: 6, total: 7 }).title, 'Validating governance controls');
});

test('external cancellation releases a pending browser request without a provider cancellation call', { timeout: 1_000 }, async () => {
  const controller = new AbortController(); let calls = 0;
  const fetcher: typeof fetch = async () => { calls++; return new Promise<Response>(() => undefined); };
  const request = requestPortal('/status', { signal: controller.signal }, { fetcher, timeoutMs: 500 });
  controller.abort();
  await assert.rejects(request, errorCode('request_aborted'));
  assert.equal(calls, 1);
});
