import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, beforeEach, test } from 'node:test';
import { isValidElement } from 'react';
import type { ChatGPTUser } from '../app/chatgpt-auth';
import type { AccessState } from '../lib/lvr/member-access';

type RouteRuntime = {
  headers: Headers;
  access: AccessState;
  accessUsers: ChatGPTUser[];
};
const runtime: RouteRuntime = {
  headers: new Headers(),
  access: { authenticated: false, canOpenDashboard: false, accessKind: 'none', memberId: '', expiresAt: null },
  accessUsers: [],
};
const globals = globalThis as unknown as { __LVR_ROUTE_TEST_RUNTIME?: RouteRuntime };
globals.__LVR_ROUTE_TEST_RUNTIME = runtime;
const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;

// Execute the actual server pages and ChatGPT auth helper, with only the request
// headers, downstream access lookup, redirect transport, and UI component mocked.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/headers') return {
      url: moduleUrl('export async function headers() { return globalThis.__LVR_ROUTE_TEST_RUNTIME.headers; }'),
      shortCircuit: true,
    };
    if (specifier === 'next/navigation') return {
      url: moduleUrl('export function redirect(destination) { const error = new Error("Route redirect"); error.destination = destination; throw error; }'),
      shortCircuit: true,
    };
    if (specifier === '@/lib/lvr/member-access' || specifier.endsWith('/lib/lvr/member-access.ts')) return {
      url: moduleUrl('export async function getAccessState(user) { const runtime = globalThis.__LVR_ROUTE_TEST_RUNTIME; runtime.accessUsers.push(user); return runtime.access; }'),
      shortCircuit: true,
    };
    if (specifier === '@/components/lvr-dashboard' || specifier.endsWith('/components/lvr-dashboard.tsx')) return {
      url: moduleUrl('export default function LvrDashboard() { return null; }'),
      shortCircuit: true,
    };
    return next(specifier, context);
  },
});

const { default: AdminDashboard } = await import('../app/admin/page');
const { default: AdminDeliverySettings } = await import('../app/admin/delivery/page');
const { default: AdminSettings } = await import('../app/admin/settings/page');
const { default: Dashboard } = await import('../app/dashboard/page');

beforeEach(() => {
  runtime.headers = new Headers();
  runtime.access = { authenticated: false, canOpenDashboard: false, accessKind: 'none', memberId: '', expiresAt: null };
  runtime.accessUsers = [];
});
after(() => { hooks.deregister(); delete globals.__LVR_ROUTE_TEST_RUNTIME; });

function signedIn(accessKind: AccessState['accessKind'], canOpenDashboard = true) {
  runtime.headers.set('oai-authenticated-user-id', 'test-account');
  runtime.headers.set('oai-authenticated-user-email', 'account@example.com');
  runtime.access = { authenticated: true, canOpenDashboard, accessKind, memberId: accessKind === 'member' ? 'LVR-test' : '', expiresAt: null };
}
const redirectTo = (destination: string) => (error: unknown) =>
  error instanceof Error && 'destination' in error && error.destination === destination;

test('an anonymous Admin request preserves its destination through ChatGPT sign-in', async () => {
  await assert.rejects(AdminDashboard, redirectTo('/signin-with-chatgpt?return_to=%2Fadmin'));
  assert.deepEqual(runtime.accessUsers, [], 'A missing platform identity must never reach the access lookup.');
});

test('an anonymous member dashboard request preserves its own sign-in destination', async () => {
  await assert.rejects(Dashboard, redirectTo('/signin-with-chatgpt?return_to=%2Fdashboard'));
  assert.deepEqual(runtime.accessUsers, []);
});

test('the trusted administrator receives the Admin dashboard', async () => {
  signedIn('admin');
  const element = await AdminDashboard();
  assert.ok(isValidElement<{ adminMode: boolean }>(element));
  assert.equal(element.props.adminMode, true);
  assert.equal(runtime.accessUsers.length, 1);
  assert.equal(runtime.accessUsers[0].userId, 'test-account');
  assert.equal(runtime.accessUsers[0].email, 'account@example.com');
});

for (const kind of ['member', 'client'] as const) {
  test(`an authenticated ${kind} cannot enter Admin and returns to its permitted dashboard`, async () => {
    signedIn(kind);
    await assert.rejects(AdminDashboard, redirectTo('/dashboard'));
  });
}

test('an authenticated account without access cannot enter either dashboard', async () => {
  signedIn('none', false);
  await assert.rejects(AdminDashboard, redirectTo('/'));
  await assert.rejects(Dashboard, redirectTo('/'));
});

test('a verified member opens the member dashboard without administrator controls', async () => {
  signedIn('member');
  const element = await Dashboard();
  assert.ok(isValidElement<{ adminMode: boolean }>(element));
  assert.equal(element.props.adminMode, false);
});

test('the administrator keeps Admin mode when opening the existing dashboard URL', async () => {
  signedIn('admin');
  const element = await Dashboard();
  assert.ok(isValidElement<{ adminMode: boolean }>(element));
  assert.equal(element.props.adminMode, true);
});

test('an anonymous delivery-settings request returns to that page after sign-in', async () => {
  await assert.rejects(AdminDeliverySettings, redirectTo('/signin-with-chatgpt?return_to=%2Fadmin%2Fdelivery'));
  assert.deepEqual(runtime.accessUsers, []);
});

test('an administrator opens the Settings view through the legacy delivery URL', async () => {
  signedIn('admin');
  const element = await AdminDeliverySettings();
  assert.ok(isValidElement<{ adminMode: boolean; initialView: string }>(element));
  assert.equal(element.props.adminMode, true);
  assert.equal(element.props.initialView, 'settings');
  assert.equal(runtime.accessUsers[0].userId, 'test-account');
});

for (const kind of ['member', 'client'] as const) {
  test(`an authenticated ${kind} cannot open association delivery settings`, async () => {
    signedIn(kind);
    await assert.rejects(AdminDeliverySettings, redirectTo('/dashboard'));
  });
}

test('an account without workspace access cannot open the delivery-settings URL', async () => {
  signedIn('none', false);
  await assert.rejects(AdminDeliverySettings, redirectTo('/'));
});

test('an anonymous Settings request preserves its destination through sign-in', async () => {
  await assert.rejects(AdminSettings, redirectTo('/signin-with-chatgpt?return_to=%2Fadmin%2Fsettings'));
  assert.deepEqual(runtime.accessUsers, []);
});

test('an administrator opens directly into Settings after a page reload', async () => {
  signedIn('admin');
  const element = await AdminSettings();
  assert.ok(isValidElement<{ adminMode: boolean; initialView: string }>(element));
  assert.equal(element.props.adminMode, true);
  assert.equal(element.props.initialView, 'settings');
});

for (const kind of ['member', 'client', 'none'] as const) {
  test(`an authenticated ${kind} cannot open Admin Settings`, async () => {
    signedIn(kind, kind !== 'none');
    await assert.rejects(AdminSettings, redirectTo(kind === 'none' ? '/' : '/dashboard'));
  });
}
