import assert from 'node:assert/strict';
import { test } from 'node:test';
import plugin, { localOwnerEntry } from '../openclaw/local-ingress/index.mjs';

const key = 'a'.repeat(64);
const headers = {
  'x-assistant-local-key': key,
  'x-assistant-local-host': '127.27.119.1',
};

test('the local ingress plugin only registers the private pairing route', () => {
  const routes = [];
  plugin.register({ registerHttpRoute(route) { routes.push(route); } });
  assert.equal(routes.length, 1);
  assert.equal(routes[0].path, '/_microstacks/local-owner');
  assert.equal(routes[0].match, 'exact');
  assert.equal(routes[0].auth, 'plugin');
});

async function run({ edge = '', requestHeaders = headers, method = 'GET', readKey = async () => key } = {}) {
  let calls = 0;
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    writeHead(status, extra = {}) {
      this.status = status;
      for (const [name, value] of Object.entries(extra)) this.setHeader(name, value);
      return this;
    },
    end(body) { this.body = body; },
  };
  await localOwnerEntry({ edge, readKey, mint: async () => {
    calls++;
    return { token: 'one-time-grant' };
  } })({ method, headers: requestHeaders }, response);
  return { ...response, calls };
}

test('verified local HTTP ingress returns the official one-time owner fragment, not a shared Gateway token', async () => {
  const result = await run();
  assert.equal(result.status, 200);
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.equal(result.headers['referrer-policy'], 'no-referrer');
  const target = result.body.match(/location\.replace\(("[^"]+")\)/)?.[1];
  const url = new URL(JSON.parse(target), 'http://127.27.119.1');
  assert.equal(url.origin, 'http://127.27.119.1');
  assert.equal(url.pathname, '/chat');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(url.hash.slice(1))), {
    bootstrapToken: 'one-time-grant',
    bootstrapProfile: 'owner',
    gatewayUrl: 'ws://127.27.119.1',
  });
  assert.equal(result.calls, 1);
});

test('no browser grant for a public bind, untrusted host, forged headers, or missing key', async () => {
  for (const [options, expected] of [
    [{ edge: '0.0.0.0' }, 404],
    [{ edge: '192.0.2.5' }, 404],
    [{ requestHeaders: { ...headers, 'x-assistant-local-host': 'example.org' } }, 403],
    [{ requestHeaders: { ...headers, 'x-assistant-local-host': '127.0.0.1:99@example.org' } }, 403],
    [{ requestHeaders: { 'x-assistant-local-host': '127.0.0.1' } }, 403],
    [{ requestHeaders: { ...headers, 'x-assistant-local-key': 'b'.repeat(64) } }, 403],
    [{ requestHeaders: { ...headers, 'sec-fetch-site': 'cross-site' } }, 403],
    [{ method: 'POST' }, 403],
    [{ readKey: async () => { throw new Error('not mounted'); } }, 403],
  ]) {
    const result = await run(options);
    assert.equal(result.status, expected);
    assert.equal(result.calls, 0);
  }
});
