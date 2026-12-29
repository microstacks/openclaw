import assert from 'node:assert/strict';
import { test } from 'node:test';
import plugin, { localOwnerEntry, operatorOwnerEntry } from '../openclaw/local-ingress/index.mjs';

const key = 'a'.repeat(64);
const headers = {
  'x-assistant-local-key': key,
  'x-assistant-local-host': '127.27.119.1',
};

test('the ingress plugin only registers private pairing routes', () => {
  const routes = [];
  plugin.register({ registerHttpRoute(route) { routes.push(route); } });
  assert.deepEqual(routes.map(({ path, match, auth }) => ({ path, match, auth })), [
    { path: '/_microstacks/local-owner', match: 'exact', auth: 'plugin' },
    { path: '/_microstacks/operator-owner', match: 'exact', auth: 'plugin' },
  ]);
});

async function run({ edge = '', requestHeaders = headers, method = 'GET', readKey = async () => key,
  handler = localOwnerEntry, socket } = {}) {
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
  await handler({ edge, readKey, mint: async () => {
    calls++;
    return { token: 'one-time-grant' };
  } })({ method, headers: requestHeaders, socket }, response);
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

test('the operator command requires a same-host private request and the ingress key', async () => {
  const socket = { remoteAddress: '10.0.3.5', localAddress: '10.0.3.5' };
  const base = { handler: operatorOwnerEntry, edge: '0.0.0.0', method: 'POST', socket };
  const success = await run(base);
  assert.equal(success.status, 200);
  assert.deepEqual(JSON.parse(success.body), { token: 'one-time-grant' });
  assert.equal(success.headers['cache-control'], 'no-store');
  for (const override of [
    { method: 'GET' },
    { socket: { ...socket, remoteAddress: '10.0.3.9' } },
    { requestHeaders: { ...headers, origin: 'http://example.test' } },
    { requestHeaders: { ...headers, 'sec-fetch-site': 'same-origin' } },
    { requestHeaders: {} },
    { requestHeaders: { ...headers, 'x-assistant-local-key': 'b'.repeat(64) } },
  ]) {
    const result = await run({ ...base, ...override });
    assert.equal(result.status, 403);
    assert.equal(result.calls, 0);
  }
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
