import { readFile, writeFile } from 'node:fs/promises';

const manifestPath = new URL('./.block', import.meta.url);
const block = JSON.parse(await readFile(manifestPath, 'utf8'));
// When args are explicit, Stack needs the image's ENTRYPOINT as well.
block.command = ['tini', '-s', '--', 'node', '/app/docker-entrypoint.mjs'];
block.args = ['node', 'openclaw.mjs', 'gateway', '--bind', 'loopback', '--port', '18789', '--auth', 'none'];
const configPath = '/etc/microstacks/openclaw/openclaw.json';
block.configs = [{ source: './openclaw/openclaw.json', target: configPath }];
const retired = new Set(['ASSISTANT_OPENCLAW_CONFIG', 'ASSISTANT_COMPOSIO_POLICY', 'ASSISTANT_LOCAL_INGRESS_PLUGIN']);
const settings = {
  OPENCLAW_CONFIG_PATH: configPath,
  'com.microstacks.require.endpoint': '127.0.0.1:5432',
};
block.env = [
  ...block.env.filter(({ key }) => !retired.has(key) && !Object.hasOwn(settings, key)),
  ...Object.entries(settings).map(([key, value]) => ({ key, value })),
];
block.volumes = block.volumes.filter(({ target }) => target !== '/local-ingress');
await writeFile(manifestPath, JSON.stringify(block, null, 2) + '\n');

const postgresPath = new URL('./pgvector/.block', import.meta.url);
const postgres = JSON.parse(await readFile(postgresPath, 'utf8'));
postgres.args = ['/etc/microstacks/pgvector/start.sh'];
postgres.configs = [
  { source: './start.sh', target: '/etc/microstacks/pgvector/start.sh' },
  { source: './init.sh', target: '/docker-entrypoint-initdb.d/10-openclaw.sh' },
];
postgres.env = postgres.env.filter(({ key }) => key !== 'ASSISTANT_POSTGRES_INIT');
await writeFile(postgresPath, JSON.stringify(postgres, null, 2) + '\n');
