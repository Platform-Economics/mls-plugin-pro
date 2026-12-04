import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MouseEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import AuthNavigationLink from '../components/auth-navigation-link';

const destination = '/api/lvr/hetibank/start';

function clickContext(embedded: boolean, modifiers: Partial<MouseEvent<HTMLAnchorElement>> = {}) {
  const self = {};
  const currentWindow = { self, top: embedded ? {} : self };
  const anchor = { target: '_blank', ownerDocument: { defaultView: currentWindow } };
  let prevented = false;
  const event = {
    currentTarget: anchor,
    get defaultPrevented() { return prevented; },
    preventDefault() { prevented = true; },
    ...modifiers,
  } as unknown as MouseEvent<HTMLAnchorElement>;
  return { anchor, event };
}

test('authentication is an ordinary navigable anchor even before client hydration', () => {
  const link = AuthNavigationLink({ href: destination, children: 'Connect HETIBANK' });
  const html = renderToStaticMarkup(link);
  assert.equal(link.type, 'a');
  assert.match(html, /href="\/api\/lvr\/hetibank\/start"/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer"/);
});

test('a standalone click navigates in the existing top-level tab without cancelling native navigation', () => {
  const link = AuthNavigationLink({ href: destination });
  const { anchor, event } = clickContext(false);
  link.props.onClick(event);
  assert.equal(anchor.target, '_self');
  assert.equal(event.defaultPrevented, false);
  assert.equal(link.props.href, destination);
});

test('an embedded click opens a top-level tab instead of attempting sandboxed parent navigation', () => {
  const link = AuthNavigationLink({ href: destination });
  const { anchor, event } = clickContext(true);
  link.props.onClick(event);
  assert.equal(anchor.target, '_blank');
  assert.equal(event.defaultPrevented, false);
  assert.equal(link.props.rel, 'noopener noreferrer');
});

test('modifier clicks remain native link actions', () => {
  const link = AuthNavigationLink({ href: '/signin-with-chatgpt?return_to=%2Fadmin%2Fmembers' });
  for (const modifiers of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
    const { event } = clickContext(false, modifiers);
    link.props.onClick(event);
    assert.equal(event.defaultPrevented, false);
  }
});

test('a caller can cancel the action without starting navigation', () => {
  const link = AuthNavigationLink({ href: destination, onClick: event => event.preventDefault() });
  const { anchor, event } = clickContext(false);
  link.props.onClick(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(anchor.target, '_blank');
});
