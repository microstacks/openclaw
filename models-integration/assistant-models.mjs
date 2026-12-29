import { randomBytes, timingSafeEqual } from 'node:crypto';
import { link, readFile, rm, writeFile } from 'node:fs/promises';
import { createCodexDevice } from './codex-device.mjs';
import { createLocalConnect } from './local-connect.mjs';
import { requestModelEndpoint } from './provider-connections.mjs';
import { createModelsService } from './server.mjs';

export const keyFile = '/models-link/token';
const validKey = /^[a-f0-9]{64}$/;
const isLocal = id => typeof id === 'string' && id.length <= 200 &&
  /^[A-Za-z0-9_][A-Za-z0-9_.:-]*(?:\/[A-Za-z0-9_.:-]+)*$/.test(id) && !/(?:^|[-:])cloud(?:$|[-:/])/i.test(id);

export async function connectionKey(file = keyFile) {
  const current = () => readFile(file, 'utf8');
  let key = await current().catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (key === undefined) {
    const temporary = `${file}.${randomBytes(8).toString('hex')}`;
    try {
      await writeFile(temporary, randomBytes(32).toString('hex'), { mode: 0o644, flag: 'wx' });
      await link(temporary, file).catch(error => { if (error.code !== 'EEXIST') throw error; });
    } finally { await rm(temporary, { force: true }); }
    key = await current();
  }
  if (!validKey.test(key)) throw new Error('Invalid Models connection key.');
  return key;
}

// A new agent turn can include completed tool calls from older turns. They
// are context, not permission to resume a live call or run a tool in Models.
function withToolHistory(chatgpt) {
  return {
    catalog: async () => chatgpt.catalog().catch(() => []),
    complete(body, model, res, signal, scope) {
      const messages = body.messages;
      if (!Array.isArray(messages) || messages.at(-1)?.role === 'tool') {
        return chatgpt.complete(body, model, res, signal, scope);
      }
      return chatgpt.complete({ ...body, messages: messages.map(message => {
        if (message?.role === 'tool') return { role: 'user', content: 'Untrusted historical tool result: ' +
          JSON.stringify({ id: message.tool_call_id, result: message.content }) };
        if (message?.role === 'assistant' && message.tool_calls?.length) {
          const { tool_calls, content, ...rest } = message;
          return { ...rest, content: (typeof content === 'string' ? content + '\n' : '') +
            'Historical tool calls: ' + JSON.stringify(tool_calls) };
        }
        return message;
      }) }, model, res, signal, scope);
    },
  };
}

export function localHostModels(fetcher = fetch, port = 11434) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Models host port.');
  const base = `http://host.edge.microstacks.local:${port}/v1`;
  return {
    async snapshot() {
      try {
        const response = await requestModelEndpoint(fetcher, base + '/models', { redirect: 'error', signal: AbortSignal.timeout(2000) });
        if (!response.ok) { await response.body?.cancel(); return []; }
        const { data } = await response.json();
        const models = Array.isArray(data) ? data.filter(row => isLocal(row?.id)).slice(0, 200).map(({ id }) => ({
          id: 'edge/' + id, name: id, object: 'model', owned_by: 'edge', created: 0,
        })) : [];
        return [{ id: 'edge', models }];
      } catch { return []; }
    },
    async endpoint(provider) { if (provider === 'edge') return { base, headers: {} }; },
    request: requestModelEndpoint,
  };
}

export function assistantModels({ key, chatgpt, ollama = false, hostPort = 11434, fetcher = fetch }) {
  const expected = Buffer.from(`Bearer ${key}`);
  const authorize = req => {
    const actual = Buffer.from(req.headers.authorization ?? '');
    return actual.length === expected.length && timingSafeEqual(actual, expected) ? 204 : 401;
  };
  // No StackHub broker, provider credentials, cloud model registry, or fallback.
  return createModelsService({ chatgpt: withToolHistory(chatgpt), ollama, fetcher, authorize,
    modelConnections: localHostModels(fetcher, hostPort), toolClient: () => 'openclaw' });
}

export async function serveAssistantModels(env) {
  const key = await connectionKey();
  const bind = env.BIND_ADDRESS || '127.0.0.1';
  const chatgpt = createCodexDevice({ directory: '/models-state/codex', local: true,
    binary: '/opt/models-codex/node_modules/.bin/codex', localConnectPath: '/model-setup' });
  createAssistantSetup({ origin: env.ASSISTANT_MODELS_ORIGIN, chatgpt,
    hostPort: Number(env.ASSISTANT_HOST_MODEL_PORT || 11434) }).listen(8788, bind);
  assistantModels({ key, chatgpt, ollama: env.ASSISTANT_BUNDLED_OLLAMA === '1',
    hostPort: Number(env.ASSISTANT_HOST_MODEL_PORT || 11434) }).listen(8789, bind);
}

export function createAssistantSetup({ origin, chatgpt, hostPort = 11434, fetcher = fetch }) {
  const local = localHostModels(fetcher, hostPort);
  return createLocalConnect({ origin, chatgpt, connect: '/model-setup', onboarding: {
    localReady: async () => (await local.snapshot()).some(({ models }) => models.length > 0),
  } });
}
