import { readFile, writeFile } from 'node:fs/promises';

const source = name => readFile(new URL('./ingress/' + name, import.meta.url), 'utf8');
const path = new URL('./.stack', import.meta.url);
const router = JSON.parse(await readFile(path, 'utf8'));
router.args = ['-ec', await source('start-router.sh')];
// Keep Caddy's placeholders intact through Overlay's environment expansion.
router.env.find(entry => entry.key === 'ASSISTANT_CADDYFILE').value =
  Buffer.from(await source('Caddyfile')).toString('base64');
await writeFile(path, JSON.stringify(router, null, 2) + '\n');
