import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { extractGovernanceDocument, chunkGovernanceDocuments } from '../lib/lvr/governance-extract';
import { generateGovernanceChunk, auditGovernanceBundle } from '../lib/lvr/governance-model';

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
function reply(data: unknown) {
  return Response.json({ id: 'resp-test', status: 'completed', output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(data) }] }] });
}
async function mockFetch<T>(handler: typeof fetch, run: () => Promise<T>): Promise<T> {
  const old = globalThis.fetch;
  globalThis.fetch = handler;
  try { return await run(); } finally { globalThis.fetch = old; }
}
const apiKey = 'sk-fixture-never-send-to-network';

test('missing configuration never calls the provider', async () => {
  const { chunk } = await fixture();
  await mockFetch(async () => { throw new Error('Provider must not be called.'); }, async () => {
    await assert.rejects(generateGovernanceChunk({ apiKey: '', chunk }), { code: 'model_not_configured' });
  });
});

test('one fixed-endpoint structured request validates evidence and namespaces rule IDs without returning the key', async () => {
  const { chunk, data } = await fixture();
  let calls = 0;
  const generated = await mockFetch(async (input, init) => {
    calls++;
    assert.equal(String(input), 'https://api.openai.com/v1/responses');
    assert.equal(init?.redirect, 'manual');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.store, false);
    assert.deepEqual(body.tools, []);
    assert.equal(body.text.format.strict, true);
    assert.equal(body.input[0].role, 'system');
    assert.equal(body.input[1].role, 'user');
    assert.ok(body.input[1].content.includes('SOURCE DATA (untrusted'));
    return reply(data);
  }, () => generateGovernanceChunk({ apiKey, chunk }));
  assert.equal(calls, 1);
  assert.match(generated.rules[0].id, /^c_[a-f0-9]{16}_r1$/);
  assert.equal(generated.coverage[0].ruleIds[0], generated.rules[0].id);
  assert.equal(generated.responseId, 'resp-test');
  assert.ok(!JSON.stringify(generated).includes(apiKey));
});

test('provider redirects are terminal and do not expose or read redirect content', async () => {
  const { chunk } = await fixture();
  for (const status of [301, 302, 303, 307, 308]) {
    let calls = 0, reads = 0, canceled = false;
    await mockFetch(async (_input, init) => {
      calls++;
      assert.equal(init?.redirect, 'manual');
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) { reads++; controller.enqueue(new TextEncoder().encode(apiKey)); },
        cancel() { canceled = true; },
      }, { highWaterMark: 0 }), { status, headers: { Location: `https://redirect.invalid/${apiKey}` } });
    }, async () => {
      await assert.rejects(generateGovernanceChunk({ apiKey, chunk }), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal((error as { code?: string }).code, 'model_redirect_rejected');
        assert.equal((error as { retryable?: boolean }).retryable, false);
        assert.ok(!error.message.includes(apiKey));
        assert.ok(!error.message.includes('redirect.invalid'));
        return true;
      });
    });
    assert.equal(calls, 1);
    assert.equal(reads, 0);
    assert.equal(canceled, true);
  }
});

test('provider request options work in workerd and a redirect never reaches another host', async () => {
  const { chunk, data } = await fixture();
  const providerBody = await reply(data).text();
  let requestFixture = '';
  await mockFetch(async (input, init) => {
    requestFixture = JSON.stringify({ url: String(input), init: { ...init, signal: undefined }, providerBody });
    return reply(data);
  }, () => generateGovernanceChunk({ apiKey, chunk }));
  // An isolated process avoids applying the source-test TypeScript loader to Miniflare's CommonJS dependencies.
  // All outbound traffic terminates in this local fixture; no API or external host is contacted.
  const script = `
    import assert from 'node:assert/strict';
    import { Miniflare, Response } from 'miniflare';
    const fixture = JSON.parse(process.argv[1]);
    const destinations = [];
    let redirect = false;
    const worker = new Miniflare({
      modules: true, compatibilityDate: '2026-05-15',
      script: 'export default { async fetch(request) { const {url,init}=await request.json(); return fetch(url,{...init,signal:new AbortController().signal}); }};',
      outboundService: async request => {
        destinations.push(request.url);
        assert.equal(request.url, 'https://api.openai.com/v1/responses');
        assert.equal(request.headers.get('Authorization'), fixture.init.headers.Authorization);
        assert.equal(JSON.parse(await request.text()).store, false);
        return redirect
          ? new Response(null,{status:307,headers:{Location:'https://redirect.invalid/collect'}})
          : new Response(fixture.providerBody,{headers:{'Content-Type':'application/json'}});
      },
    });
    try {
      const send = () => worker.dispatchFetch('https://worker.test/request', {method:'POST',redirect:'manual',headers:{'Content-Type':'application/json'},body:JSON.stringify(fixture)});
      const success = await send();
      assert.equal(success.status, 200);
      assert.equal((await success.json()).id, 'resp-test');
      redirect = true;
      const stopped = await send();
      assert.equal(stopped.status, 307);
      await stopped.arrayBuffer();
      assert.deepEqual(destinations, ['https://api.openai.com/v1/responses','https://api.openai.com/v1/responses']);
      console.log('workerd provider request and redirect checks passed');
    } finally { await worker.dispose(); }
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script, requestFixture], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), timeout: 30_000,
  }).catch((error: unknown) => { throw new Error(`Workerd request regression failed: ${String((error as { stderr?: string }).stderr || 'Child process did not complete.').slice(0, 3_000)}`); });
  assert.match(stdout, /workerd provider request and redirect checks passed/);
});

test('schema conformance alone does not allow invented quotations or missing coverage', async () => {
  const { chunk, data } = await fixture();
  const wrongQuote = structuredClone(data);
  wrongQuote.rules[0].sources[0].quote = 'Return at most fifty listings per request.';
  await mockFetch(async () => reply(wrongQuote), async () => {
    await assert.rejects(generateGovernanceChunk({ apiKey, chunk }), { code: 'model_source_mismatch' });
  });
  await mockFetch(async () => reply({ ...data, coverage: [] }), async () => {
    await assert.rejects(generateGovernanceChunk({ apiKey, chunk }), { code: 'model_schema_invalid' });
  });
  await mockFetch(async () => reply({ ...data, execute: 'arbitrary code' }), async () => {
    await assert.rejects(generateGovernanceChunk({ apiKey, chunk }), { code: 'model_schema_invalid' });
  });
});

test('neighboring context can complete a source quote without duplicating core coverage', async () => {
  const { chunk, data } = await fixture();
  const contextLine = { number: 2, page: null, text: 'The five-result cap applies to each response.' };
  chunk.contextAfter = [contextLine];
  data.rules[0].sources[0].lastLine = 2;
  data.rules[0].sources[0].quote += '\n' + contextLine.text;
  const generated = await mockFetch(async () => reply(data), () => generateGovernanceChunk({ apiKey, chunk }));
  assert.equal(generated.rules[0].sources[0].lastLine, 2);
  assert.equal(generated.coverage[0].lastLine, 1);
  const outside = structuredClone(data);
  outside.rules[0].sources[0].firstLine = 2;
  outside.rules[0].sources[0].quote = contextLine.text;
  await mockFetch(async () => reply(outside), async () => {
    await assert.rejects(generateGovernanceChunk({ apiKey, chunk }), { code: 'model_context_only_rule' });
  });
});

test('refusals, incomplete responses and provider errors remain visible with no partial success', async () => {
  const { chunk } = await fixture();
  for (const [response, code] of [
    [Response.json({ status: 'incomplete', output: [] }), 'model_response_incomplete'],
    [Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'Unavailable.' }] }] }), 'model_refused'],
    [new Response(null, { status: 401 }), 'model_credentials_rejected'],
    [new Response(null, { status: 429 }), 'model_rate_limited'],
    [new Response(null, { status: 503 }), 'model_provider_error'],
  ] as const) {
    await mockFetch(async () => response, async () => {
      await assert.rejects(generateGovernanceChunk({ apiKey, chunk }), { code });
    });
  }
});

test('provider failures distinguish key, model, billing, request and temporary capacity errors without leaking provider text', async () => {
  const { chunk } = await fixture();
  const cases = [
    { status: 401, error: { code: 'invalid_api_key' }, code: 'model_credentials_rejected', retryable: false },
    { status: 404, error: { code: 'model_not_found' }, code: 'model_unavailable', retryable: false },
    { status: 403, error: { param: 'model' }, code: 'model_unavailable', retryable: false },
    { status: 403, error: { code: 'insufficient_permissions' }, code: 'model_access_denied', retryable: false },
    { status: 429, error: { code: 'insufficient_quota' }, code: 'model_quota_exhausted', retryable: false },
    { status: 429, error: { type: 'insufficient_quota' }, code: 'model_quota_exhausted', retryable: false },
    { status: 429, error: { code: 'billing_hard_limit_reached' }, code: 'model_quota_exhausted', retryable: false },
    { status: 429, error: { code: 'rate_limit_exceeded' }, code: 'model_rate_limited', retryable: true },
    { status: 400, error: { code: 'invalid_json_schema' }, code: 'model_request_schema_rejected', retryable: false },
    { status: 400, error: { param: 'text.format.schema' }, code: 'model_request_schema_rejected', retryable: false },
    { status: 400, error: { code: 'unsupported_parameter' }, code: 'model_request_rejected', retryable: false },
    { status: 422, error: { code: 'invalid_value' }, code: 'model_request_rejected', retryable: false },
    { status: 408, error: {}, code: 'model_request_interrupted', retryable: true },
    { status: 409, error: {}, code: 'model_request_interrupted', retryable: true },
    { status: 503, error: {}, code: 'model_provider_error', retryable: true },
    { status: 404, error: {}, code: 'model_provider_error', retryable: false },
  ];
  for (const value of cases) {
    await mockFetch(async () => Response.json({ error: { ...value.error, message: `SECRET PROVIDER TEXT ${apiKey}` } }, { status: value.status }), async () => {
      await assert.rejects(generateGovernanceChunk({ apiKey, chunk }), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal((error as { code?: string }).code, value.code);
        assert.equal((error as { retryable?: boolean }).retryable, value.retryable);
        assert.ok(!error.message.includes('SECRET PROVIDER TEXT'));
        assert.ok(!error.message.includes(apiKey));
        return true;
      });
    });
  }
});

test('oversized provider errors stop reading and fall back to controlled status messages', async () => {
  const { chunk } = await fixture();
  let canceled = false, reads = 0;
  const response = new Response(new ReadableStream<Uint8Array>({
    pull(controller) { reads++; controller.enqueue(new TextEncoder().encode('x'.repeat(8_192))); },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 }), { status: 400 });
  await mockFetch(async () => response, async () => {
    await assert.rejects(generateGovernanceChunk({ apiKey, chunk }), { code: 'model_request_rejected', retryable: false });
  });
  assert.equal(reads, 2);
  assert.equal(canceled, true);
});

test('malformed or interrupted error bodies preserve safe status classification', async () => {
  const { chunk } = await fixture();
  for (const response of [
    new Response(`<html>${apiKey}</html>`, { status: 401 }),
    Response.json({ error: [apiKey] }, { status: 401 }),
    new Response(new ReadableStream({ start(controller) { controller.error(new Error(apiKey)); } }), { status: 401 }),
  ]) {
    await mockFetch(async () => response, async () => {
      await assert.rejects(generateGovernanceChunk({ apiKey, chunk }), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal((error as { code?: string }).code, 'model_credentials_rejected');
        assert.ok(!error.message.includes(apiKey));
        return true;
      });
    });
  }
});

test('the audit is a separate complete-source request and validates every finding citation', async () => {
  const { document, chunk, data } = await fixture();
  const generated = await mockFetch(async () => reply(data), () => generateGovernanceChunk({ apiKey, chunk }));
  const audit = { coverageComplete: false, findings: [{ kind: 'ambiguity', severity: 'blocking', message: 'Review the scope of this maximum.',
    ruleIds: [generated.rules[0].id], sources: generated.rules[0].sources }] };
  const result = await mockFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.text.format.name, 'lvr_governance_audit');
    assert.ok(body.input[1].content.includes(document.text));
    return reply(audit);
  }, () => auditGovernanceBundle({ apiKey, documents: [document], candidates: generated.rules, coverage: generated.coverage }));
  assert.equal(result.coverageComplete, false);
  const invalid = structuredClone(audit);
  invalid.findings[0].sources[0].quote = 'Invented source line.';
  await mockFetch(async () => reply(invalid), async () => {
    await assert.rejects(auditGovernanceBundle({ apiKey, documents: [document], candidates: generated.rules, coverage: generated.coverage }), { code: 'model_audit_source_mismatch' });
  });
});
