import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { listingResource, LISTING_RESOURCE_URI } from '../lib/lvr/view';

test('MCP App resource advertises restricted exact resource origins and inline support', () => {
  const resource = listingResource('https://lvr.example.com/', ['https://idx.example.com/icon.svg']);
  assert.equal(resource.uri, LISTING_RESOURCE_URI);
  assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
  assert.deepEqual(resource._meta.ui.csp.resourceDomains, ['https://lvr.example.com', 'https://idx.example.com']);
  assert.deepEqual(resource._meta.ui.csp.connectDomains, []);
  assert.equal(resource._meta['openai/ui'].preferredDisplayMode, 'inline');
});

test('invalid or private resource origins are rejected, not turned into image/script permissions', () => {
  for (const value of ['javascript:alert(1)', 'http://lvr.example.com', 'https://localhost/a', 'https://127.0.0.1/', 'https://169.254.169.254/', 'https://user:password@example.com']) {
    assert.throws(() => listingResource(value));
    assert.throws(() => listingResource('https://lvr.example.com', [value]));
  }
});

test('resource script is syntactically valid and configuration cannot break out of the script tag', () => {
  const resource = listingResource('https://lvr.example.com/path?x=</script><script>alert(1)</script>');
  const scripts = [...resource.text.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.doesNotThrow(() => new vm.Script(scripts[0][1]));
  assert.ok(!resource.text.includes('alert(1)'));
  assert.ok(!resource.text.includes('.innerHTML'));
  assert.ok(!resource.text.includes('document.write'));
});
