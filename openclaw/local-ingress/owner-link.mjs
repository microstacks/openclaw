import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';

async function main() {
  let origin;
  try {
    const url = new URL(process.argv[2]);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) throw new Error();
    origin = url;
  } catch {
    throw new Error('Pass the exact browser origin, for example http://DROPLET_IP.');
  }
  const config = JSON.parse(await readFile('/home/node/.openclaw/openclaw.json', 'utf8'));
  const address = networkInterfaces().eth0?.find(({ family, internal }) => family === 'IPv4' && !internal)?.address;
  if (!address) throw new Error('OpenClaw has no private IPv4 interface.');
  const key = await readFile('/local-ingress/key', 'utf8');
  const port = config.gateway.port;
  const result = await fetch(`http://${address}:${port}/_microstacks/operator-owner`, {
    method: 'POST',
    headers: { 'X-Assistant-Local-Key': key },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!result.ok) throw new Error(`Gateway could not issue a pairing link (HTTP ${result.status}).`);
  const { token } = await result.json();
  if (typeof token !== 'string' || !token) throw new Error('The Gateway returned no pairing grant.');
  const link = new URL('/chat', origin);
  const gateway = new URL(origin);
  gateway.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
  link.hash = new URLSearchParams({ bootstrapToken: token, bootstrapProfile: 'owner', gatewayUrl: gateway.origin });
  process.stdout.write(link.href + '\n');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
