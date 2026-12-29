import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const { positionals: [destination, source, ...rest], values } = parseArgs({ allowPositionals: true,
  options: { ollama: { type: 'boolean' }, 'host-model-port': { type: 'string', default: '11434' },
    origin: { type: 'string', default: 'http://127.0.0.1:8080' } } });
if (!destination || !source || rest.length || !/^\d{1,5}$/.test(values['host-model-port']) ||
    Number(values['host-model-port']) < 1 || Number(values['host-model-port']) > 65535) {
  throw new Error('Usage: node prepare-models.mjs OUTPUT MODELS_SOURCE [--ollama] [--host-model-port PORT] [--origin LOOPBACK_URL]');
}
const origin = new URL(values.origin);
if (origin.protocol !== 'http:' || origin.origin !== values.origin || origin.hostname !== '127.0.0.1') {
  throw new Error('Use a loopback HTTP origin with no trailing slash, such as http://127.0.0.1.');
}
const here = dirname(fileURLToPath(import.meta.url));
const output = resolve(destination);
const upstream = resolve(source);
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const image = (await readFile(join(upstream, 'codex-image.txt'), 'utf8')).trim();
if (!/^[-a-zA-Z0-9_./]+@sha256:[a-f0-9]{64}$/.test(image)) throw new Error('The Models Codex image must be pinned.');

const root = await json(join(here, '.block'));
root.image.name = root.image.name.replace(/^ghcr\.io\/openclaw\/openclaw@/, 'openclaw/openclaw@');
const seedEntry = root.env.find(item => item.key === 'ASSISTANT_OPENCLAW_CONFIG');
const seed = JSON.parse(seedEntry.value);
seed.gateway.publicOrigin = origin.origin;
seed.gateway.controlUi.allowedOrigins = [origin.origin];
const providerId = 'microstacks-models';
seed.agents.defaults.models = { [`${providerId}/*`]: {} };
seed.agents.defaults.modelPolicy.allow = [`${providerId}/*`];
seedEntry.value = JSON.stringify(seed);

const pluginFiles = {};
for (const name of ['provider.mjs', 'openclaw.plugin.json']) {
  pluginFiles[name] = await readFile(join(here, 'models-profile', name), 'utf8');
}
pluginFiles['package.json'] = JSON.stringify({ name: providerId, version: '1.0.0', type: 'module',
  openclaw: { extensions: ['./provider.mjs'] } });
root.env.push({ key: 'ASSISTANT_MODELS_PLUGIN', value: Buffer.from(JSON.stringify(pluginFiles)).toString('base64') });
const pluginRegistration = `
// Load the bundled private Models catalog; provider configuration comes from
// this plugin, not from a previously selected OpenAI endpoint.
const modelsPlugin = "microstacks-models";
const modelsFolder = path.join(path.dirname(file), "policies", modelsPlugin);
const modelsPluginFiles = JSON.parse(Buffer.from(process.env.ASSISTANT_MODELS_PLUGIN, "base64"));
fs.mkdirSync(modelsFolder, { recursive: true, mode: 0o700 });
for (const name of ["provider.mjs", "openclaw.plugin.json", "package.json"]) {
  fs.writeFileSync(path.join(modelsFolder, name), modelsPluginFiles[name], { mode: 0o600 });
}
pluginLoad.paths = [...new Set([...pluginLoad.paths, modelsFolder])];
pluginEntries[modelsPlugin] = { enabled: true };
if (plugins.allow?.length) plugins.allow = [...new Set([...plugins.allow, modelsPlugin])];
if (plugins.deny?.includes(modelsPlugin)) throw new Error("The Models profile requires its provider plugin");
config.models ??= {};
config.models.mode = "merge";
delete config.models.providers?.[modelsPlugin];
`;
const insertion = 'pluginEntries[pluginId] = { enabled: true };';
if (!root.args[1].includes(insertion)) throw new Error('OpenClaw startup no longer matches the Models profile.');
root.args[1] = root.args[1].replace(insertion, insertion + pluginRegistration);
root.volumes.push({ type: 'volume', source: 'personal-assistant-models-link', target: '/models-link', readOnly: true });

const library = {};
for (const name of ['server.mjs', 'codex-device.mjs', 'codex-tools.mjs', 'local-connect.mjs', 'model-preferences.mjs',
  'provider-connections.mjs', 'models-setup-page.mjs']) library[name] = await readFile(join(upstream, name), 'utf8');
library['assistant-models.mjs'] = await readFile(join(here, 'models-profile', 'assistant-models.mjs'), 'utf8');
const loader = `import { mkdtempSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
const directory = mkdtempSync('/tmp/assistant-models-');
const files = JSON.parse(gunzipSync(Buffer.from(process.env.ASSISTANT_MODELS_BUNDLE, 'base64')));
delete process.env.ASSISTANT_MODELS_BUNDLE;
for (const name of ${JSON.stringify(Object.keys(library))}) writeFileSync(directory + '/' + name, files[name], { mode: 0o600 });
const { serveAssistantModels } = await import(pathToFileURL(directory + '/assistant-models.mjs'));
await serveAssistantModels(process.env);`;
const ports = [port(8788, 18191), port(8789, 18193)];
const backend = {
  ...block('service', '/model-backend', image), command: ['node'], args: ['--input-type=module', '-e', loader], endpoints: ports,
  env: [...bind(), ...env({ ASSISTANT_MODELS_BUNDLE: gzipSync(JSON.stringify(library)).toString('base64'),
    ASSISTANT_BUNDLED_OLLAMA: values.ollama ? '1' : '0', ASSISTANT_HOST_MODEL_PORT: values['host-model-port'],
    ASSISTANT_MODELS_ORIGIN: origin.origin })],
  volumes: [volume('personal-assistant-models', '/models-state'), volume('personal-assistant-models-link', '/models-link')],
};
const setup = {
  ...block('component', '/model-setup', 'caddy:2'), mode: 'absolute',
  command: ['caddy'], args: ['reverse-proxy', '--from', ':8787', '--to', '127.0.0.1:18191'], endpoints: [port(8787, 80)],
  env: bind(),
};
const link = { ...block('service', '/model-setup/backend', image), link: '../../model-backend', endpoints: ports };

// Refuse to overwrite a checkout or a previous generated stack.
await mkdir(output);
await Promise.all(['.stack', 'README.md', 'LICENSE', 'STACK.md'].map(name => copyFile(join(here, name), join(output, name))));
await save('.block', root);
await save('model-setup/.block', setup);
await save('model-setup/backend/.block', link);
await save('model-backend/.block', backend);
if (values.ollama) {
  await save('model-backend/ollama/.block', {
    ...block('service', '/model-backend/ollama', 'ollama/ollama@sha256:4dea9fb511947e24a84237bb636b0203abcb2ff0d3fbc7b4ff865deb91362131'),
    command: ['/bin/ollama'], args: ['serve'], endpoints: [port(11434)],
    env: [...bind(), ...env({ OLLAMA_HOST: '0.0.0.0:11434', OLLAMA_NO_CLOUD: '1' })],
    volumes: [volume('personal-assistant-models-ollama', '/root/.ollama')],
  });
}

function block(type, path, name) {
  return { version: 1, type, path, name: path.split('/').at(-1), rank: 2,
    image: { name }, mode: 'relative', health: { disabled: true } };
}
function port(port, virtual) { return { port, ...(virtual && { virtual }), protocol: 'tcp' }; }
function volume(source, target, readOnly = false) { return { type: 'volume', source, target, ...(readOnly && { readOnly }) }; }
function bind() { return [{ key: 'com.microstacks.block.bind', value: 'true' }]; }
function env(entries) { return Object.entries(entries).map(([key, value]) => ({ key, value })); }
async function save(path, data) {
  const file = join(output, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data, null, 2) + '\n');
}
