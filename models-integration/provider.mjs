import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';

const providerId = 'microstacks-models';
const baseUrl = 'http://127.0.0.1:18193/v1';
const modelId = /^(?:edge|ollama|chatgpt)\/[A-Za-z0-9_.:-]+(?:\/[A-Za-z0-9_.:-]+)*$/;
const localOwnerPath = '/_microstacks/local-owner';
const hexKey = /^[a-f0-9]{64}$/;

function localSocket(authority) {
  if (typeof authority !== 'string' || !/^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?$/.test(authority)) return;
  const hostname = authority.split(':')[0];
  if (hostname.startsWith('127.') && isIP(hostname) !== 4) return;
  try { return new URL('ws://' + authority).origin; } catch { return undefined; }
}

async function mintOwnerGrant() {
  const sdk = createRequire('/app/package.json').resolve('openclaw/plugin-sdk/device-bootstrap');
  const { issueDeviceBootstrapToken, BOOTSTRAP_HANDOFF_OPERATOR_SCOPES } = await import(pathToFileURL(sdk).href);
  return issueDeviceBootstrapToken({ profile: {
    purpose: 'control-ui-owner', roles: ['operator'],
    scopes: ['operator.admin', 'operator.pairing', ...BOOTSTRAP_HANDOFF_OPERATOR_SCOPES],
  } });
}

export function localOwnerEntry({ edge = process.env['com.microstacks.edge.address'] ?? '',
  readKey = () => readFile('/local-ingress/key', 'utf8'), mint = mintOwnerGrant } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    if (edge && !localSocket(edge === '::1' ? '[::1]' : edge)) {
      res.writeHead(404).end();
      return true;
    }
    const claim = req.headers['x-assistant-local-key'];
    const socket = localSocket(req.headers['x-assistant-local-host']);
    const key = await readKey().catch(() => '');
    if (req.method !== 'GET' || req.headers['sec-fetch-site'] === 'cross-site' || !socket ||
        typeof claim !== 'string' || !hexKey.test(claim) || !hexKey.test(key) ||
        !timingSafeEqual(Buffer.from(claim), Buffer.from(key))) {
      res.writeHead(403).end();
      return true;
    }
    try {
      const { token } = await mint();
      const fragment = new URLSearchParams({ bootstrapToken: token, bootstrapProfile: 'owner', gatewayUrl: socket });
      const nonce = randomBytes(16).toString('base64');
      // The Overlay rewrites backend Location headers into its internal path.
      // Let the browser navigate on its current origin instead.
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
      }).end(`<!doctype html><title>OpenClaw</title><script nonce="${nonce}">location.replace(${JSON.stringify('/chat#' + fragment)})</script>`);
    } catch {
      res.writeHead(503).end('OpenClaw browser pairing is not ready.');
    }
    return true;
  };
}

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
  register(api) {
    api.registerProvider(modelsProvider());
    api.registerHttpRoute?.({ path: localOwnerPath, match: 'exact', auth: 'plugin', handler: localOwnerEntry() });
  },
};
