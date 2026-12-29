import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

// Maintainer command. Deployments use the checked-in manifests directly.
if (process.argv.length !== 3) throw new Error('Usage: node sync-models.mjs MODELS_SOURCE');
const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(process.argv[2]);
const read = file => readFile(file, 'utf8');
const files = {};
for (const name of ['server.mjs', 'codex-device.mjs', 'codex-tools.mjs', 'local-connect.mjs',
  'model-preferences.mjs', 'provider-connections.mjs', 'models-setup-page.mjs']) {
  files[name] = await read(join(source, name));
}
files['assistant-models.mjs'] = await read(join(here, 'models-integration', 'assistant-models.mjs'));
const image = (await read(join(source, 'codex-image.txt'))).trim();
if (!/^[-a-zA-Z0-9_./]+@sha256:[a-f0-9]{64}$/.test(image)) throw new Error('The Models image must be pinned.');
const plugin = {};
for (const name of ['provider.mjs', 'openclaw.plugin.json']) {
  plugin[name] = await read(join(here, 'models-integration', name));
}
plugin['package.json'] = JSON.stringify({ name: 'microstacks-models', version: '1.0.0', type: 'module',
  openclaw: { extensions: ['./provider.mjs'] } });

await update('openclaw/.block', block => {
  block.env.find(({ key }) => key === 'ASSISTANT_MODELS_PLUGIN').value = Buffer.from(JSON.stringify(plugin)).toString('base64');
});
await update('openclaw/models/.block', block => {
  block.image.name = image;
  block.env.find(({ key }) => key === 'ASSISTANT_MODELS_BUNDLE').value = gzipSync(JSON.stringify(files)).toString('base64');
});
await update('setup-models/.block', block => { block.image.name = image; });

async function update(relative, change) {
  const file = join(here, relative);
  const block = JSON.parse(await read(file));
  change(block);
  await writeFile(file, JSON.stringify(block, null, 2) + '\n');
}
