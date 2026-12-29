import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';

const localOwnerPath = '/_microstacks/local-owner';
const operatorOwnerPath = '/_microstacks/operator-owner';
const hexKey = /^[a-f0-9]{64}$/;
const readIngressKey = () => readFile('/local-ingress/key', 'utf8');

async function validClaim(claim, readKey) {
  const key = await readKey().catch(() => '');
  return typeof claim === 'string' && hexKey.test(claim) && hexKey.test(key) &&
    timingSafeEqual(Buffer.from(claim), Buffer.from(key));
}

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
  readKey = readIngressKey, mint = mintOwnerGrant } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    if (edge && !localSocket(edge === '::1' ? '[::1]' : edge)) {
      res.writeHead(404).end();
      return true;
    }
    const socket = localSocket(req.headers['x-assistant-local-host']);
    if (req.method !== 'GET' || req.headers['sec-fetch-site'] === 'cross-site' || !socket ||
        !(await validClaim(req.headers['x-assistant-local-key'], readKey))) {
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

// Called by the operator inside the Gateway container, never routed by Caddy.
export function operatorOwnerEntry({ readKey = readIngressKey, mint = mintOwnerGrant } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const peer = req.socket?.remoteAddress;
    if (req.method !== 'POST' || req.headers.origin || req.headers['sec-fetch-site'] ||
        !peer || peer !== req.socket.localAddress ||
        !(await validClaim(req.headers['x-assistant-local-key'], readKey))) {
      res.writeHead(403).end();
      return true;
    }
    try {
      const { token } = await mint();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ token }));
    } catch {
      res.writeHead(503).end('OpenClaw browser pairing is not ready.');
    }
    return true;
  };
}

export default {
  id: 'microstacks-local-ingress',
  name: 'Microstacks Local Ingress',
  register(api) {
    api.registerHttpRoute({ path: localOwnerPath, match: 'exact', auth: 'plugin', handler: localOwnerEntry() });
    api.registerHttpRoute({ path: operatorOwnerPath, match: 'exact', auth: 'plugin', handler: operatorOwnerEntry() });
  },
};
