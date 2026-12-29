import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { modelsProvider } from '../models-integration/provider.mjs';

const exec = promisify(execFile);
const key = '2'.repeat(64);
const fixture = fileURLToPath(new URL('./codex-models.fixture.mjs', import.meta.url));
const tools = [{ type: 'function', function: { name: 'lookup_status', description: 'Look up the status of an item. The tool returns the authoritative result.',
  parameters: { type: 'object', properties: { item: { type: 'string', description: 'The item name' } }, required: ['item'] } } }];
const completion = (delta, finish_reason = null) => ({ object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] });
const eventStream = (...events) => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
  { headers: { 'Content-Type': 'text/event-stream' } });

async function stream(response) {
  const type = response.headers.get('content-type');
  const body = await response.text();
  assert.equal(response.status, 200, body);
  assert.match(type, /^text\/event-stream/);
  assert.match(body, /data: \[DONE\]/);
  const chunks = body.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  assert.ok(chunks.length);
  assert.ok(chunks.every(chunk => chunk.error === undefined), body);
  return chunks.flatMap(chunk => chunk.choices ?? []);
}

function toolCall(choices) {
  const calls = new Map();
  for (const delta of choices.flatMap(choice => choice.delta?.tool_calls ?? [])) {
    const call = calls.get(delta.index) ?? { type: 'function', function: { name: '', arguments: '' } };
    if (delta.id) call.id = delta.id;
    call.function.name += delta.function?.name ?? '';
    call.function.arguments += delta.function?.arguments ?? '';
    calls.set(delta.index, call);
  }
  const [first] = calls.values();
  assert.ok(first?.id, JSON.stringify(choices));
  assert.equal(first.function.name, 'lookup_status');
  assert.equal(JSON.parse(first.function.arguments).item, 'alpha');
  assert.ok(choices.some(choice => choice.finish_reason === 'tool_calls'));
  return first;
}
const text = choices => choices.map(choice => choice.delta?.content ?? '').join('');

test('checked-in stack gates setup and streams and round-trips tools on its private Models dependency', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'assistant-models-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const manifest = async file => JSON.parse(await readFile(new URL('../' + file, import.meta.url), 'utf8'));
  const root = await manifest('openclaw/.block');
  const env = Object.fromEntries(root.env.map(({ key, value }) => [key, value]));
  assert.match(root.hash, /^[a-f0-9]{32}$/);
  assert.deepEqual(JSON.parse(env.ASSISTANT_OPENCLAW_CONFIG).agents.defaults.modelPolicy.allow, ['microstacks-models/*']);
  const startup = root.args[1].split("node -e '")[1].split("' /home/node/.openclaw/openclaw.json")[0];
  const settings = join(directory, 'openclaw.json');
  await writeFile(settings, JSON.stringify({ gateway: { auth: { token: 'existing' } },
    agents: { defaults: { model: { primary: 'openai/paid', fallbacks: ['openai/paid-fallback'] } },
      entries: { main: { model: { primary: 'microstacks-models/edge/installed', fallbacks: ['openai/paid'] } } } },
    models: { mode: 'replace', providers: { 'microstacks-models': { baseUrl: 'https://api.openai.com/v1' } } } }));
  await exec(process.execPath, ['-e', startup, settings], { env: { ...process.env, ...env } });
  const config = JSON.parse(await readFile(settings, 'utf8'));
  const modelsBlock = await manifest('openclaw/models/.block');
  const browserOrigin = modelsBlock.env.find(e => e.key === 'ASSISTANT_MODELS_ORIGIN').value;
  assert.equal(browserOrigin, 'http://127.0.0.1');
  assert.equal(config.gateway.publicOrigin, browserOrigin);
  assert.deepEqual(config.gateway.controlUi.allowedOrigins, [browserOrigin]);
  assert.equal(config.gateway.auth.token, 'existing');
  assert.equal(config.agents.defaults.model, undefined);
  assert.deepEqual(config.agents.entries.main.model.fallbacks, []);
  assert.equal(config.models.providers['microstacks-models'], undefined);
  assert.equal((await manifest('setup-models/.block')).link, '../openclaw/models');
  assert.deepEqual((await manifest('setup-models/.block')).endpoints.map(e => e.port), [8788]);
  const appCaddy = Buffer.from((await manifest('.block')).env.find(e => e.key === 'ASSISTANT_ROOT_CADDYFILE').value, 'base64').toString();
  assert.match(appCaddy, /reverse_proxy 127\.0\.0\.1:18191/);
  assert.match(appCaddy, /handle_path \/openclaw\/\* \{\s+reverse_proxy 127\.0\.0\.1:18789/);
  assert.match(Buffer.from((await manifest('.stack')).env.find(e => e.key === 'ASSISTANT_CADDYFILE').value, 'base64').toString(),
    /forward_auth @entry 127\.0\.0\.1:80 \{\s+uri \/model-setup\/ready/);

  const bundle = modelsBlock.env.find(e => e.key === 'ASSISTANT_MODELS_BUNDLE').value;
  const files = JSON.parse(gunzipSync(Buffer.from(bundle, 'base64')));
  for (const [name, contents] of Object.entries(files)) await writeFile(join(directory, name), contents);
  const imported = name => import(pathToFileURL(join(directory, name)));
  const { assistantModels, connectionKey, createAssistantSetup } = await imported('assistant-models.mjs');
  const tokenFile = join(directory, 'auth-key');
  const generatedKey = await connectionKey(tokenFile);
  assert.match(generatedKey, /^[a-f0-9]{64}$/);
  assert.equal(await connectionKey(tokenFile), generatedKey);
  const { createCodexDevice } = await imported('codex-device.mjs');
  await mkdir(join(directory, 'account'));
  await writeFile(join(directory, 'account', 'auth.json'), '{}');
  const chatgpt = createCodexDevice({ directory, local: true, binary: process.execPath, binaryArgs: [fixture] });
  t.after(() => chatgpt.shutdown());
  let planConnected = false;
  let localAvailable = false;
  const setup = createAssistantSetup({ origin: browserOrigin,
    chatgpt: { localStatus: async () => ({ connected: planConnected, status: 'idle' }) },
    fetcher: async () => Response.json({ data: localAvailable ? [{ id: 'qwen' }] : [] }),
  }).listen(0, '127.0.0.1');
  await once(setup, 'listening');
  t.after(() => { setup.closeAllConnections(); setup.close(); });
  const browse = path => new Promise((resolve, reject) => {
    get(`http://127.0.0.1:${setup.address().port}${path}`, { headers: { Host: new URL(browserOrigin).host } }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, location: response.headers.location, body }));
      response.on('error', reject);
    }).on('error', reject);
  });
  const needSetup = await browse('/model-setup/ready');
  assert.equal(needSetup.status, 303);
  assert.equal(needSetup.location, '/model-setup');
  const setupResponse = await browse('/model-setup');
  assert.equal(setupResponse.status, 200);
  assert.match(setupResponse.body, /action="\/model-setup\/start"/);
  assert.doesNotMatch(setupResponse.body, /Continue without a model|API key/);
  planConnected = true;
  assert.equal((await browse('/model-setup/ready')).status, 204);
  planConnected = false;
  localAvailable = true;
  assert.equal((await browse('/model-setup/ready')).status, 204);
  const upstream = [];
  let offline = false;
  const liveOllama = process.env.MODELS_LIVE_OLLAMA;
  const app = assistantModels({ key, chatgpt, ollama: true, fetcher: async (address, options) => {
    const url = new URL(address);
    upstream.push(url.origin);
    if (url.hostname === 'host.edge.microstacks.local') {
      assert.equal(options.headers?.Authorization, undefined);
      if (offline) throw new Error('The local host is offline');
      if (liveOllama) return fetch(new URL(url.pathname, 'http://127.0.0.1:11434'), options);
      if (url.pathname === '/v1/models') return Response.json({ data: [{ id: 'installed' }, { id: 'remote:cloud' }] });
      assert.equal(url.pathname, '/v1/chat/completions');
      const payload = JSON.parse(options.body);
      assert.equal(payload.model, 'installed');
      assert.equal(payload.stream, true);
      if (payload.messages.at(-1).role === 'tool') {
        assert.match(payload.messages.at(-1).content, /fixture-ready/);
        return eventStream(completion({ content: 'Local model received the tool result.' }), completion({}, 'stop'));
      }
      if (!payload.tools) return eventStream(completion({ content: 'Local model streamed a reply.' }), completion({}, 'stop'));
      assert.deepEqual(payload.tools, tools);
      return eventStream(completion({ tool_calls: [{ index: 0, id: 'local-call', type: 'function',
        function: { name: 'lookup_status', arguments: '{"item":"alpha"}' } }] }), completion({}, 'tool_calls'));
    }
    if (url.origin === 'http://127.0.0.1:11434' && url.pathname === '/v1/models') return Response.json({ data: [] });
    throw new Error('Unexpected upstream: ' + url.origin);
  } }).listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => { app.closeAllConnections(); app.close(); });
  const origin = `http://127.0.0.1:${app.address().port}`;
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(origin + '/v1/models')).status, 401);
  const provider = modelsProvider({ readKey: async () => key, fetcher: (url, options) =>
    fetch(new URL(new URL(url).pathname, origin), options) });
  const { provider: catalog } = await provider.catalog.run({});
  assert.equal(catalog.api, 'openai-completions');
  assert.equal(catalog.baseUrl, 'http://127.0.0.1:18193/v1');
  const localModel = liveOllama ? 'edge/' + liveOllama : 'edge/installed';
  assert.ok(catalog.models.some(model => model.id === localModel), JSON.stringify(catalog.models));
  assert.ok(catalog.models.some(model => model.id === 'chatgpt/fixture-plan-model'));
  assert.ok(!catalog.models.some(model => model.id.includes(':cloud')));
  const send = (model, messages, extras = {}) => fetch(origin + '/v1/chat/completions', {
    headers, method: 'POST', body: JSON.stringify({ model, messages, stream: true, ...extras }), signal: AbortSignal.timeout(120_000),
  });
  const plain = [{ role: 'user', content: 'Say hello in one sentence.' }];
  const request = [{ role: 'user', content: 'Use the lookup_status function to look up alpha now. Call it with {"item":"alpha"}; do not answer directly before seeing the result.' }];
  for (const model of [localModel, 'chatgpt/fixture-plan-model']) {
    assert.ok(text(await stream(await send(model, plain, { think: false, max_tokens: 256 }))).trim());
    const call = toolCall(await stream(await send(model, request, { tools, think: false, max_tokens: 256 })));
    const finished = [...request, { role: 'assistant', content: null, tool_calls: [call] },
      { role: 'tool', tool_call_id: call.id, content: '{"status":"fixture-ready"}' }];
    const result = text(await stream(await send(model, finished, { tools, tool_choice: 'none', think: false, max_tokens: 256 })));
    if (liveOllama && model === localModel) assert.ok(result.trim());
    else assert.match(result, /received the tool result/);
    if (model.startsWith('chatgpt/')) {
      const nextTurn = [...finished, { role: 'assistant', content: result }, ...plain];
      assert.match(text(await stream(await send(model, nextTurn))), /streamed a reply/);
    }
  }
  const seen = upstream.length;
  assert.equal((await send('openai/paid-model', plain)).status, 404);
  assert.equal((await send('edge/remote:cloud', plain)).status, 400);
  assert.equal((await send('chatgpt/unknown-model', plain)).status, 404);
  assert.equal(upstream.length, seen, 'the paid or unknown models never contact an inference backend');
  offline = true;
  assert.equal((await send(localModel, plain)).status, 502);
  assert.equal(upstream.at(-1), 'http://host.edge.microstacks.local:11434');
  await rm(join(directory, 'account', 'auth.json'), { force: true });
});
