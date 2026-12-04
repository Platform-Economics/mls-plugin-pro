import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { subscribeWorkspaceResume } from '../lib/lvr/dashboard-lifecycle';

class TestDocument extends EventTarget {
  visibilityState = 'visible';
}

function surfaces() {
  const windowTarget = new EventTarget();
  const documentTarget = new TestDocument();
  return {
    windowTarget, documentTarget,
    focus: () => windowTarget.dispatchEvent(new Event('focus')),
    visibility: (state = 'visible') => {
      documentTarget.visibilityState = state;
      documentTarget.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

test('returning from another app does not refresh an active settings editor', async () => {
  const events = surfaces();
  let editing = true, calls = 0;
  const cleanup = subscribeWorkspaceResume({ ...events, canRefresh: () => !editing, onRefresh: () => { calls++; } });
  try {
    events.visibility('hidden');
    events.focus();
    events.visibility('visible');
    events.focus();
    await setImmediate();
    assert.equal(calls, 0);
    editing = false;
    events.focus();
    await setImmediate();
    assert.equal(calls, 1, 'A later idle resume can refresh normally.');
  } finally { cleanup(); }
});

test('hidden documents never refresh on focus or visibility events', async () => {
  const events = surfaces();
  let calls = 0;
  const cleanup = subscribeWorkspaceResume({ ...events, canRefresh: () => true, onRefresh: () => { calls++; } });
  try {
    events.visibility('hidden');
    events.focus();
    await setImmediate();
    assert.equal(calls, 0);
    events.visibility('visible');
    await setImmediate();
    assert.equal(calls, 1);
  } finally { cleanup(); }
});

test('focus and visibility events share one pending request and permit the next resume', async () => {
  const events = surfaces();
  let calls = 0;
  let finish!: () => void;
  const request = new Promise<void>(resolve => { finish = resolve; });
  const cleanup = subscribeWorkspaceResume({
    ...events, canRefresh: () => true,
    onRefresh: () => { calls++; return calls === 1 ? request : undefined; },
  });
  try {
    events.focus();
    events.visibility();
    await setImmediate();
    events.focus();
    events.visibility();
    await setImmediate();
    assert.equal(calls, 1);
    finish();
    await setImmediate();
    events.focus();
    await setImmediate();
    assert.equal(calls, 2);
  } finally { finish(); cleanup(); }
});

test('opening an editor before a queued resume begins cancels that refresh', async () => {
  const events = surfaces();
  let editing = false, calls = 0;
  const cleanup = subscribeWorkspaceResume({ ...events, canRefresh: () => !editing, onRefresh: () => { calls++; } });
  try {
    events.focus();
    editing = true;
    await setImmediate();
    assert.equal(calls, 0);
    editing = false;
    events.visibility();
    await setImmediate();
    assert.equal(calls, 1);
  } finally { cleanup(); }
});

test('cleanup removes both subscriptions and cancels a queued refresh', async () => {
  const events = surfaces();
  let calls = 0;
  const cleanup = subscribeWorkspaceResume({ ...events, canRefresh: () => true, onRefresh: () => { calls++; } });
  events.focus();
  cleanup();
  events.focus();
  events.visibility();
  await setImmediate();
  assert.equal(calls, 0);
});

test('a failed background request does not block a subsequent resume', async () => {
  const events = surfaces();
  let calls = 0;
  const cleanup = subscribeWorkspaceResume({
    ...events, canRefresh: () => true,
    onRefresh: async () => { calls++; if (calls === 1) throw new Error('Test network interruption'); },
  });
  try {
    events.focus();
    await setImmediate();
    events.visibility();
    await setImmediate();
    assert.equal(calls, 2);
  } finally { cleanup(); }
});
