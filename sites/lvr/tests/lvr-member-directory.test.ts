import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, afterEach, beforeEach, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Exercise the component's requests and rendered actions without mounting a DOM.
// React elements and the navigation link remain real; only its state/effect host
// is controlled so each test can complete or reject a provider response.
const runtime = {
  slots: [] as unknown[], cursor: 0, effects: [] as Array<() => void | (() => void)>,
  state(initial: unknown) {
    const index = this.cursor++;
    if (index === this.slots.length) this.slots.push(initial);
    return [this.slots[index], (next: unknown) => {
      this.slots[index] = typeof next === 'function' ? next(this.slots[index]) : next;
    }];
  },
  ref(initial: unknown) {
    const index = this.cursor++;
    if (index === this.slots.length) this.slots.push({ current: initial });
    return this.slots[index];
  },
};
const globals = globalThis as unknown as { __LVR_DIRECTORY_UI_TEST?: typeof runtime };
globals.__LVR_DIRECTORY_UI_TEST = runtime;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'react' && context.parentURL?.includes('/components/lvr-member-directory.tsx')) {
    return { url: 'data:text/javascript,' + encodeURIComponent(`
      export const useState = initial => globalThis.__LVR_DIRECTORY_UI_TEST.state(initial);
      export const useRef = initial => globalThis.__LVR_DIRECTORY_UI_TEST.ref(initial);
      export const useCallback = callback => callback;
      export const useEffect = effect => globalThis.__LVR_DIRECTORY_UI_TEST.effects.push(effect);
    `), shortCircuit: true };
  }
  return next(specifier, context);
} });
const { default: LvrMemberDirectory } = await import('../components/lvr-member-directory');

const originalFetch = globalThis.fetch;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const calls: Array<{ url: string; method: string; action?: string; input?: unknown }> = [];
let response: { ok: boolean; data?: unknown; error?: { code: string; message: string } };
let status = 200;
let cleanup: void | (() => void);

beforeEach(() => {
  runtime.slots = []; runtime.cursor = 0; runtime.effects = []; calls.length = 0; status = 200;
  cleanup = undefined;
  response = { ok: true, data: { ...active({ members: null, offices: null, properties: null }), accountActive: false, ready: false, status: 'configured' } };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    location: { href: 'https://lvr.example.com/admin/members' },
    history: { state: null, replaceState() {} },
  } });
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: String(url), method: init?.method || 'GET', ...(body ? { action: body.action, ...(body.input === undefined ? {} : { input: body.input }) } : {}) });
    return new Response(JSON.stringify(response), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup?.(); globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});
after(() => { hooks.deregister(); delete globals.__LVR_DIRECTORY_UI_TEST; });

function render() { runtime.cursor = 0; runtime.effects = []; return LvrMemberDirectory(); }
async function mount(query = '') {
  window.location.href = `https://lvr.example.com/admin/members${query}`;
  render(); cleanup = runtime.effects[0](); await setImmediate(); return render();
}
function text(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  if (typeof node === 'object' && 'props' in node) return text((node as ReactElement<{ children?: ReactNode }>).props.children);
  return '';
}
function button(node: ReactNode, label: string): ReactElement<{ onClick: () => void; disabled?: boolean }> | undefined {
  if (!node || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) return node.map(item => button(item, label)).find(Boolean);
  if (!('props' in node)) return undefined;
  const element = node as ReactElement<{ children?: ReactNode; onClick: () => void; disabled?: boolean }>;
  if (element.type === 'button' && text(element.props.children) === label) return element;
  return button(element.props.children, label);
}

const endpoint = '/api/lvr/association-connection';
const apiUrl = 'https://api.cotality.com/trestle/odata';
const disconnected = () => ({ connected: false, accountActive: false, ready: false, status: 'disconnected', provider: 'trestle', endpoint: apiUrl, secretConfigured: false });
function active(capabilities: { members: boolean | null; offices: boolean | null; properties: boolean | null }) {
  return { connected: true, accountActive: true, ready: true, status: 'active', provider: 'trestle', endpoint: apiUrl, clientId: 'fixture-client', secretConfigured: true, capabilities };
}
function element(node: ReactNode, predicate: (value: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>> | undefined {
  if (!node || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) return node.map(item => element(item, predicate)).find(Boolean);
  if (!('props' in node)) return undefined;
  const current = node as ReactElement<Record<string, unknown>>;
  return predicate(current) ? current : element(current.props.children as ReactNode, predicate);
}
async function click(tree: ReactNode, label: string) { const found = button(tree, label); assert.ok(found); assert.equal(found.props.disabled, false); found.props.onClick(); await setImmediate(); return render(); }
function setField(tree: ReactNode, label: string, value: string) {
  const labelElement = element(tree, item => item.type === 'label' && text(item.props.children as ReactNode) === label);
  assert.ok(labelElement, `Missing ${label} label`);
  const field = element(tree, item => item.type === 'input' && item.props.id === labelElement.props.htmlFor);
  assert.ok(field, `Missing ${label} input`);
  (field.props.onChange as (event: unknown) => void)({ target: { value } });
  return field;
}
function fillConnection(tree: ReactNode) {
  setField(tree, 'TRESTLE_CLIENT_ID', 'fixture-trestle-client');
  assert.equal(setField(tree, 'TRESTLE_CLIENT_SECRET', 'fixture-trestle-secret').props.type, 'password');
  setField(tree, 'TRESTLE_API_URL', apiUrl);
  return render();
}
async function submit(tree: ReactNode) { const form = element(tree, item => item.type === 'form' && item.props.className === 'directory-platform-form'); assert.ok(form); await (form.props.onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} }); return render(); }

test('opening association setup confirms Admin authority with a passive read and keeps unchecked capabilities distinct', async () => {
  const html = renderToStaticMarkup(await mount());
  assert.deepEqual(calls, [{ url: endpoint, method: 'GET' }]);
  assert.match(html, /Administrator access confirmed/); assert.match(html, /Agent membership verification is not required/);
  assert.match(html, /Association Trestle connection/); assert.match(html, /Member resource/); assert.match(html, /Office resource/);
  assert.equal((html.match(/Not checked/g) || []).length, 3); assert.doesNotMatch(html, /Continue association setup/);
});

test('a successful account check enables continuation despite missing or uncertain optional resource checks', async () => {
  let tree = await mount(); response = { ok: true, data: active({ members: false, offices: false, properties: null }) };
  tree = await click(tree, 'Check connection');
  assert.deepEqual(calls, [{ url: endpoint, method: 'GET' }, { url: endpoint, method: 'POST', action: 'check_connection' }]);
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Active/i); assert.match(html, /href="\/association"[^>]*>Continue association setup/);
  assert.match(html, /Access not verified|Unavailable/i);
});

test('a provider credential rejection does not revoke the signed-in Admin role or send the user to sign-in', async () => {
  response = { ok: true, data: active({ members: true, offices: true, properties: true }) };
  let tree = await mount(); assert.match(renderToStaticMarkup(tree), /Continue association setup/);
  status = 401; response = { ok: false, error: { code: 'PROVIDER_AUTH_FAILED', message: 'Trestle rejected these credentials.' } };
  tree = await click(tree, 'Check connection');
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Trestle rejected these credentials/); assert.match(html, /Administrator access confirmed/);
  assert.doesNotMatch(html, /Continue association setup|Sign in to LVR/);
});

test('legacy return links open the Trestle form without requiring HETIBANK authorization', async () => {
  response = { ok: true, data: disconnected() };
  const html = renderToStaticMarkup(await mount('?hetibank_oauth=navigation_required'));
  for (const field of ['TRESTLE_CLIENT_ID', 'TRESTLE_CLIENT_SECRET', 'TRESTLE_API_URL']) assert.ok(html.includes(field));
  assert.match(html, /Save and verify connection/); assert.match(html, /Administrator access confirmed/);
  assert.doesNotMatch(html, /href="\/api\/lvr\/hetibank\/start|LVR platform API key|not authorized to manage/);
});

test('missing Member access disables directory search while an active account can continue governance setup', async () => {
  response = { ok: true, data: active({ members: false, offices: true, properties: false }) };
  const tree = await mount(), html = renderToStaticMarkup(tree);
  assert.match(html, /Property resource/); assert.match(html, /Access not verified|Unavailable/i); assert.match(html, /Continue association setup/);
  assert.deepEqual(calls, [{ url: endpoint, method: 'GET' }]);
  assert.equal(element(tree, item => item.type === 'input' && item.props.id === 'directory-query')?.props.disabled, true);
});

test('Admin submits all three secure Trestle fields and continues after authentication alone', async () => {
  response = { ok: true, data: disconnected() };
  let tree = fillConnection(await mount());
  response = { ok: true, data: active({ members: false, offices: null, properties: false }) };
  tree = await submit(tree);
  assert.deepEqual(calls, [{ url: endpoint, method: 'GET' }, { url: endpoint, method: 'POST', action: 'save_connection', input: { clientId: 'fixture-trestle-client', clientSecret: 'fixture-trestle-secret', apiUrl } }]);
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Continue association setup/); assert.match(html, /Active/i);
  assert.doesNotMatch(html, /fixture-trestle-secret|directory-platform-form/);
});

test('rejected credentials retain setup and the provider error without falsely activating or removing Admin authority', async () => {
  response = { ok: true, data: disconnected() };
  let tree = fillConnection(await mount());
  status = 401; response = { ok: false, error: { code: 'PROVIDER_AUTH_FAILED', message: 'Trestle rejected these credentials.' } };
  tree = await submit(tree);
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Trestle rejected these credentials/); assert.match(html, /Administrator access confirmed/);
  assert.doesNotMatch(html, /Continue association setup|Sign in to LVR/);
});

test('Las Vegas testing mode shows the skipped check and continuation without claiming account authentication', async () => {
  response = { ok: true, data: { ...disconnected(), ready: true, status: 'testing', testingMode: true, testMarket: 'las-vegas', connectionTestSkipped: true, capabilities: { members: null, offices: null, properties: null } } };
  const html = renderToStaticMarkup(await mount());
  assert.match(html, /Las Vegas|Testing mode/i);
  assert.match(html, /skip/i);
  assert.match(html, /Continue association setup/);
  assert.doesNotMatch(html, /Account active|Live read verified/i);
  assert.deepEqual(calls, [{ url: endpoint, method: 'GET' }]);
});
