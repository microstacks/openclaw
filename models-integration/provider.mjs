import { readFile } from 'node:fs/promises';

const providerId = 'microstacks-models';
const baseUrl = 'http://127.0.0.1:18193/v1';
const modelId = /^(?:edge|ollama|chatgpt)\/[A-Za-z0-9_.:-]+(?:\/[A-Za-z0-9_.:-]+)*$/;

export function modelsProvider({ fetcher = fetch, readKey = () => readFile('/models-link/token', 'utf8') } = {}) {
  return {
    id: providerId,
    label: 'Microstacks Models',
    auth: [],
    catalog: {
      order: 'late', liveModelDiscovery: true, discoveryMode: 'strict',
      async run(ctx) {
        if (ctx.providerIds?.size && !ctx.providerIds.has(providerId)) return null;
        try {
          const apiKey = await readKey();
          if (!/^[a-f0-9]{64}$/.test(apiKey)) return null;
          const response = await fetcher(`${baseUrl}/models`, {
            headers: { Authorization: `Bearer ${apiKey}` }, redirect: 'error', signal: AbortSignal.timeout(6500),
          });
          if (!response.ok) { await response.body?.cancel(); return null; }
          const { data } = await response.json();
          if (!Array.isArray(data)) return null;
          const names = { edge: 'Local', ollama: 'Ollama', chatgpt: 'ChatGPT' };
          const models = [...new Map(data.filter(row => typeof row?.id === 'string' && row.id.length <= 240 &&
            modelId.test(row.id) && !/(?:^|[-:])cloud(?:$|[-:/])/i.test(row.id)).slice(0, 250).map(row => {
            const [prefix, ...id] = row.id.split('/');
            return [row.id, { id: row.id, name: `${names[prefix]}: ${String(row.name || id.join('/')).slice(0, 150)}`,
              input: ['text'], contextWindow: 16384, maxTokens: 4096,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }];
          })).values()];
          return { provider: { baseUrl, api: 'openai-completions', apiKey, models } };
        } catch { return null; }
      },
    },
  };
}

export default {
  id: providerId,
  name: 'Microstacks Models',
  register(api) { api.registerProvider(modelsProvider()); },
};
