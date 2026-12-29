import { readFile, writeFile } from 'node:fs/promises';

const source = name => readFile(new URL('./ingress/' + name, import.meta.url), 'utf8');
async function sync(manifest, files, command, args) {
  const path = new URL(manifest, import.meta.url);
  const block = JSON.parse(await readFile(path, 'utf8'));
  block.command = command;
  block.args = args;
  for (const [key, file] of files) {
    const previous = block.env.find(entry => entry.key === key);
    // Keep Caddy's own placeholders intact through Overlay's environment expansion.
    const value = Buffer.from(await source(file)).toString('base64');
    if (previous) previous.value = value;
    else block.env.push({ key, value });
  }
  await writeFile(path, JSON.stringify(block, null, 2) + '\n');
}

await sync('./.stack', [['ASSISTANT_CADDYFILE', 'Caddyfile'], ['ASSISTANT_PUBLIC_CADDYFILE', 'public.Caddyfile']],
  ['/bin/sh'], ['-ec', await source('start-router.sh')]);
await sync('./.block', [['ASSISTANT_ROOT_CADDYFILE', 'root.Caddyfile']], ['/bin/sh'], ['-ec',
  'printf %s "$ASSISTANT_ROOT_CADDYFILE" | base64 -d > /tmp/assistant-root.Caddyfile\n' +
  'exec caddy run --config /tmp/assistant-root.Caddyfile --adapter caddyfile']);
