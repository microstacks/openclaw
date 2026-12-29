import { readFile, writeFile } from 'node:fs/promises';

const file = name => new URL('./openclaw/' + name, import.meta.url);
const source = name => readFile(file(name), 'utf8');
const block = JSON.parse(await source('.block'));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
block.args = ['-ec', [
  `node -e ${quote(await source('configure.cjs'))} /home/node/.openclaw/openclaw.json`,
  'node --check /home/node/.openclaw/policies/assistant-composio-policy.mjs',
  'exec node /app/openclaw.mjs gateway',
].join('\n') + '\n'];

const manifest = await source('local-ingress/openclaw.plugin.json');
const plugin = {
  'index.mjs': await source('local-ingress/index.mjs'),
  'openclaw.plugin.json': manifest,
  'package.json': JSON.stringify({ name: JSON.parse(manifest).id, version: '1.0.0', type: 'module',
    openclaw: { extensions: ['./index.mjs'] } }),
};
const key = 'ASSISTANT_LOCAL_INGRESS_PLUGIN';
const value = Buffer.from(JSON.stringify(plugin)).toString('base64');
const previous = block.env.find(entry => entry.key === key);
if (previous) previous.value = value;
else block.env.push({ key, value });
await writeFile(file('.block'), JSON.stringify(block, null, 2) + '\n');
