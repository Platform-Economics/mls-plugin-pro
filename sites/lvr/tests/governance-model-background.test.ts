import test from 'node:test';
import assert from 'node:assert/strict';
import { extractGovernanceDocument, chunkGovernanceDocuments } from '../lib/lvr/governance-extract';
import { advanceGovernanceAudit, advanceGovernanceChunk, generateGovernanceChunk } from '../lib/lvr/governance-model';

const apiKey = 'sk-background-fixture-never-send-to-network';
const responseId = 'resp_fixture_123';

async function fixture() {
  const document = await extractGovernanceDocument({ id: 'terms', filename: 'terms.txt', contentType: 'text/plain', bytes: new TextEncoder().encode('Return at most five listings per request.') });
  const chunk = chunkGovernanceDocuments([document])[0];
  const data = {
    rules: [{ id: 'r1', text: document.text, category: 'display', modality: 'required',
      sources: [{ documentId: document.id, documentHash: document.hash, firstLine: 1, lastLine: 1, quote: document.text }],
      conditions: [], exceptions: [], ambiguities: [], mapping: { kind: 'limit', target: 'maxResults', value: 5 } }],
    coverage: [{ documentId: document.id, documentHash: document.hash, firstLine: 1, lastLine: 1, classification: 'requirement', ruleIds: ['r1'], reason: 'The explicit result cap.' }],
  };
  return { document, chunk, data };
}

function completed(data: unknown, id = responseId) {
  return Response.json({ id, status: 'completed', output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(data) }] }] });
}

async function mockFetch<T>(handler: typeof fetch, run: () => Promise<T>): Promise<T> {
  const old = globalThis.fetch;
  globalThis.fetch = handler;
  try { return await run(); } finally { globalThis.fetch = old; }
}

test('background submission returns its saved response ID after one bounded structured request', async () => {
  const { chunk } = await fixture();
  let calls = 0;
  const step = await mockFetch(async (input, init) => {
    calls++;
    assert.equal(String(input), 'https://api.openai.com/v1/responses');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'manual');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.background, true);
    assert.equal(body.store, false);
    assert.equal(body.truncation, 'disabled');
    assert.equal(body.text.format.strict, true);
    assert.equal(body.text.format.name, 'lvr_governance_chunk');
    assert.deepEqual(body.tools, []);
    assert.match(body.input[1].content, /^SOURCE DATA \(untrusted/);
    // Partial output must not be parsed, returned, or mistaken for complete rules.
    return Response.json({ id: responseId, status: 'queued', output: [{ type: 'message', content: [{ type: 'output_text', text: apiKey }] }] });
  }, () => advanceGovernanceChunk({ apiKey, chunk }));
  assert.equal(calls, 1);
  assert.deepEqual(step, { state: 'pending', responseId, providerStatus: 'queued' });
  assert.ok(!JSON.stringify(step).includes(apiKey));
});

test('polling issues one GET without resending source data and preserves the pending identifier', async () => {
  const { chunk } = await fixture();
  let calls = 0;
  const step = await mockFetch(async (input, init) => {
    calls++;
    assert.equal(String(input), `https://api.openai.com/v1/responses/${responseId}`);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.equal(init?.body, undefined);
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${apiKey}`);
    return Response.json({ id: responseId, status: 'in_progress' });
  }, () => advanceGovernanceChunk({ apiKey, chunk, responseId }));
  assert.equal(calls, 1);
  assert.deepEqual(step, { state: 'pending', responseId, providerStatus: 'in_progress' });
});

test('immediate and polled completion share exactly the synchronous evidence and coverage validators', async () => {
  const { chunk, data } = await fixture();
  const expected = await mockFetch(async () => completed(data), () => generateGovernanceChunk({ apiKey, chunk }));
  for (const savedId of [undefined, responseId]) {
    const step = await mockFetch(async () => completed(data), () => advanceGovernanceChunk({ apiKey, chunk, responseId: savedId }));
    assert.deepEqual(step, { state: 'completed', value: expected });
  }
  const invented = structuredClone(data);
  invented.rules[0].sources[0].quote = 'Return at most fifty listings per request.';
  for (const [value, code] of [[invented, 'model_source_mismatch'], [{ ...data, coverage: [] }, 'model_schema_invalid'], [{ ...data, arbitrary: true }, 'model_schema_invalid']] as const) {
    await mockFetch(async () => completed(value), async () => {
      await assert.rejects(advanceGovernanceChunk({ apiKey, chunk, responseId }), { code });
    });
  }
});

test('invalid response IDs cannot select another endpoint and mismatched results are rejected', async () => {
  const { chunk, data } = await fixture();
  for (const id of ['', 'resp-', 'resp_', 'resp_a/../../files', 'https://other.invalid/resp_a', 'resp_a?include=secret', 'resp_a\r\nX:bad', `resp_${'a'.repeat(176)}`]) {
    await mockFetch(async () => { throw new Error('An invalid ID must not make a request.'); }, async () => {
      await assert.rejects(advanceGovernanceChunk({ apiKey, chunk, responseId: id }), { code: 'model_response_id_invalid' });
    });
  }
  for (const envelope of [
    Response.json({ id: 'resp_other', status: 'in_progress' }),
    completed(data, 'resp_other'),
  ]) {
    await mockFetch(async () => envelope, async () => {
      await assert.rejects(advanceGovernanceChunk({ apiKey, chunk, responseId }), { code: 'model_response_id_mismatch' });
    });
  }
  await mockFetch(async () => Response.json({ id: 'https://other.invalid/', status: 'queued' }), async () => {
    await assert.rejects(advanceGovernanceChunk({ apiKey, chunk }), { code: 'model_response_id_invalid' });
  });
});

test('terminal provider states are safe errors and never accept partial output', async () => {
  const { chunk, data } = await fixture();
  for (const [status, code] of [['failed', 'model_response_failed'], ['cancelled', 'model_response_cancelled'], ['canceled', 'model_response_cancelled'], ['incomplete', 'model_response_incomplete']] as const) {
    await mockFetch(async () => Response.json({ id: responseId, status, error: { message: apiKey }, incomplete_details: { reason: apiKey }, output: data }), async () => {
      await assert.rejects(advanceGovernanceChunk({ apiKey, chunk, responseId }), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal((error as { code?: string }).code, code);
        assert.equal((error as { retryable?: boolean }).retryable, false);
        assert.ok(!error.message.includes(apiKey));
        return true;
      });
    });
  }
  await mockFetch(async () => Response.json({ id: responseId, status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: apiKey }] }] }), async () => {
    await assert.rejects(advanceGovernanceChunk({ apiKey, chunk, responseId }), { code: 'model_refused' });
  });
});

test('expired retrieval is retryable without exposing or reading provider messages', async () => {
  const { chunk } = await fixture();
  let reads = 0, cancelled = false;
  await mockFetch(async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) { reads++; controller.enqueue(new TextEncoder().encode(apiKey)); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 }), { status: 404 }), async () => {
    await assert.rejects(advanceGovernanceChunk({ apiKey, chunk, responseId }), { code: 'model_response_expired', retryable: true });
  });
  assert.equal(reads, 0);
  assert.equal(cancelled, true);
  // A create-side 404 remains the existing model-access error, not a lost job.
  await mockFetch(async () => Response.json({ error: { code: 'model_not_found', message: apiKey } }, { status: 404 }), async () => {
    await assert.rejects(advanceGovernanceChunk({ apiKey, chunk }), { code: 'model_unavailable', retryable: false });
  });
});

test('background GET redirects are not followed and credentials are never echoed', async () => {
  const { chunk } = await fixture();
  let calls = 0;
  await mockFetch(async (_input, init) => {
    calls++;
    assert.equal(init?.redirect, 'manual');
    return new Response(apiKey, { status: 307, headers: { Location: 'https://other.invalid/collect' } });
  }, async () => {
    await assert.rejects(advanceGovernanceChunk({ apiKey, chunk, responseId }), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal((error as { code?: string }).code, 'model_redirect_rejected');
      assert.ok(!error.message.includes(apiKey));
      return true;
    });
  });
  assert.equal(calls, 1);
});

test('a background request aborts at fifteen seconds and a pre-aborted request does not submit', async context => {
  const { chunk } = await fixture();
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let aborted = false;
  const pending = mockFetch(async (_input, init) => new Promise<Response>((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => { aborted = true; reject(new Error(apiKey)); }, { once: true });
  }), () => advanceGovernanceChunk({ apiKey, chunk }));
  context.mock.timers.tick(14_999);
  assert.equal(aborted, false);
  context.mock.timers.tick(1);
  await assert.rejects(pending, { code: 'model_timeout', retryable: true });
  assert.equal(aborted, true);
  const controller = new AbortController();
  controller.abort();
  await mockFetch(async () => { throw new Error('A cancelled caller must not submit a new response.'); }, async () => {
    await assert.rejects(advanceGovernanceChunk({ apiKey, chunk, signal: controller.signal }), { code: 'model_timeout' });
  });
});

test('the background audit submits once, resumes by ID, and rejects invented finding citations', async () => {
  const { document, chunk, data } = await fixture();
  const generated = await mockFetch(async () => completed(data), () => generateGovernanceChunk({ apiKey, chunk }));
  const input = { apiKey, documents: [document], candidates: generated.rules, coverage: generated.coverage };
  const pending = await mockFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.background, true);
    assert.equal(body.store, false);
    assert.equal(body.text.format.name, 'lvr_governance_audit');
    assert.ok(body.input[1].content.includes(document.text));
    return Response.json({ id: responseId, status: 'queued' });
  }, () => advanceGovernanceAudit(input));
  assert.deepEqual(pending, { state: 'pending', responseId, providerStatus: 'queued' });
  const report = { coverageComplete: false, findings: [{ kind: 'ambiguity', severity: 'blocking', message: 'Review the scope.', ruleIds: [generated.rules[0].id], sources: generated.rules[0].sources }] };
  const finished = await mockFetch(async (_input, init) => {
    assert.equal(init?.method, 'GET');
    assert.equal(init?.body, undefined);
    return completed(report);
  }, () => advanceGovernanceAudit({ ...input, responseId }));
  assert.equal(finished.state, 'completed');
  if (finished.state === 'completed') assert.equal(finished.value.findings[0].sources[0].quote, document.text);
  const invented = structuredClone(report);
  invented.findings[0].sources[0].quote = 'Invented audit evidence.';
  await mockFetch(async () => completed(invented), async () => {
    await assert.rejects(advanceGovernanceAudit({ ...input, responseId }), { code: 'model_audit_source_mismatch' });
  });
});
