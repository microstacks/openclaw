import { readFile, writeFile } from 'node:fs/promises';

const file = name => new URL('./openclaw/' + name, import.meta.url);
const source = name => readFile(file(name), 'utf8');
const manifestPath = new URL('./.block', import.meta.url);
const block = JSON.parse(await readFile(manifestPath, 'utf8'));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
block.args = ['-ec', [
  `node -e ${quote(await source('configure.cjs'))} /home/node/.openclaw/openclaw.json`,
  'node --check /home/node/.openclaw/policies/assistant-composio-policy.mjs',
  `node -e ${quote(await source('wait-for-postgres.cjs'))}`,
  'if [ "${ASSISTANT_MIGRATE_POSTGRES:-0}" = 1 ] && ' +
    'node -e ' + quote('const d = require("/home/node/.openclaw/openclaw.json").database; ' +
      'process.exit(d?.engine === "sqlite" && d?.postgres?.connection?.provider === "microstacks-postgres" ? 0 : 1);') + '; then',
  '  node /app/openclaw.mjs doctor --fix --non-interactive',
  '  node /app/openclaw.mjs database port --to postgres',
  'fi',
  'exec node /app/openclaw.mjs gateway',
].join('\n') + '\n'];

const manifest = await source('local-ingress/openclaw.plugin.json');
const plugin = {
  'index.mjs': await source('local-ingress/index.mjs'),
  'owner-link.mjs': await source('local-ingress/owner-link.mjs'),
  'openclaw.plugin.json': manifest,
  'package.json': JSON.stringify({ name: JSON.parse(manifest).id, version: '1.0.0', type: 'module',
    openclaw: { extensions: ['./index.mjs'] } }),
};
const key = 'ASSISTANT_LOCAL_INGRESS_PLUGIN';
const value = Buffer.from(JSON.stringify(plugin)).toString('base64');
const previous = block.env.find(entry => entry.key === key);
if (previous) previous.value = value;
else block.env.push({ key, value });
await writeFile(manifestPath, JSON.stringify(block, null, 2) + '\n');

const postgresFile = name => new URL('./pgvector/' + name, import.meta.url);
const postgresSource = name => readFile(postgresFile(name), 'utf8');
const postgres = JSON.parse(await postgresSource('.block'));
postgres.args = ['-ec', await postgresSource('start.sh')];
const initKey = 'ASSISTANT_POSTGRES_INIT';
const init = Buffer.from(await postgresSource('init.sh')).toString('base64');
const existing = postgres.env.find(entry => entry.key === initKey);
if (existing) existing.value = init;
else postgres.env.push({ key: initKey, value: init });
await writeFile(postgresFile('.block'), JSON.stringify(postgres, null, 2) + '\n');
