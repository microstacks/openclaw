import { readFile, writeFile } from 'node:fs/promises';

const manifest = new URL('./.stack', import.meta.url);
const router = JSON.parse(await readFile(manifest, 'utf8'));
const source = name => readFile(new URL('./ingress/' + name, import.meta.url), 'utf8');
router.args = ['-ec', await source('start-router.sh')];
for (const [key, file] of [['ASSISTANT_CADDYFILE', 'Caddyfile'], ['ASSISTANT_PUBLIC_CADDYFILE', 'public.Caddyfile']]) {
  const previous = router.env.find(entry => entry.key === key);
  // Keep Caddy's own placeholders intact through Overlay's environment expansion.
  const value = Buffer.from(await source(file)).toString('base64');
  if (previous) previous.value = value;
  else router.env.push({ key, value });
}
await writeFile(manifest, JSON.stringify(router, null, 2) + '\n');
