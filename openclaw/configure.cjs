const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");

const file = process.argv[1];
const seed = JSON.parse(process.env.ASSISTANT_OPENCLAW_CONFIG);
let config;
try {
  config = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (err) {
  if (err.code !== "ENOENT") throw err;
}
const before = JSON.stringify(config);
const home = path.dirname(file);
const existingState = config !== undefined ||
  ["state", "agents"].some((directory) => fs.existsSync(path.join(home, directory)));
config ??= seed;
const gateway = config.gateway ?? {};
if (gateway.controlUi?.enabled === false) {
  const previousAllow = seed.tools.allow.filter((tool) => tool !== "web_search").sort();
  const existingAllow = config.tools?.allow;
  if (Array.isArray(existingAllow) && JSON.stringify([...existingAllow].sort()) === JSON.stringify(previousAllow)) {
    config.tools.allow = seed.tools.allow;
  }
}
config.browser ??= seed.browser;
const token = gateway.auth?.token || randomBytes(32).toString("hex");
config.gateway = {
  ...gateway,
  ...seed.gateway,
  auth: { mode: "token", token },
  // Caddy strips forwarded headers. Overlay's peer address is not an identity proxy.
  trustedProxies: [],
  controlUi: seed.gateway.controlUi,
  http: { ...gateway.http, endpoints: { ...gateway.http?.endpoints, ...seed.gateway.http.endpoints } },
};

if (!config.database?.postgres?.connection) {
  const database = config.database ??= {};
  // An existing SQLite installation must use OpenClaw's offline port, not a config flip.
  database.engine ??= existingState ? "sqlite" : "postgres";
  const postgres = database.postgres ??= {};
  postgres.connection = { source: "file", provider: "microstacks-postgres", id: "value" };
  const secretProviders = (config.secrets ??= {}).providers ??= {};
  secretProviders["microstacks-postgres"] = {
    source: "file", mode: "singleValue", path: "/database-credentials/dsn",
  };
}

const legacyProvider = "microstacks-models";
const legacyModel = (ref) => typeof ref === "string" && ref.startsWith(legacyProvider + "/");
const withoutLegacy = (refs) => refs.filter((ref) => !legacyModel(ref));
function migrateAgent(agent) {
  // The earlier stack used this retired setting to disable heartbeat.
  if (agent.heartbeat?.every === "0m" && Object.keys(agent.heartbeat).length === 1) {
    delete agent.heartbeat;
  }
  if (legacyModel(agent.model)) delete agent.model;
  if (agent.model && typeof agent.model === "object") {
    if (legacyModel(agent.model.primary)) delete agent.model.primary;
    if (agent.model.fallbacks?.some(legacyModel)) agent.model.fallbacks = withoutLegacy(agent.model.fallbacks);
    if (Object.keys(agent.model).length === 0 ||
        (!agent.model.primary && Object.keys(agent.model).length === 1 && agent.model.fallbacks?.length === 0)) {
      delete agent.model;
    }
  }
  if (agent.models && Object.keys(agent.models).some(legacyModel)) {
    for (const model of Object.keys(agent.models).filter(legacyModel)) delete agent.models[model];
    if (Object.keys(agent.models).length === 0) delete agent.models;
  }
  if (agent.modelPolicy?.allow?.some(legacyModel)) {
    agent.modelPolicy.allow = withoutLegacy(agent.modelPolicy.allow);
    if (agent.modelPolicy.allow.length === 0) delete agent.modelPolicy.allow;
    if (Object.keys(agent.modelPolicy).length === 0) delete agent.modelPolicy;
  }
  if (agent.subagents) migrateAgent(agent.subagents);
}

const agents = config.agents ??= {};
migrateAgent(agents.defaults ??= seed.agents.defaults);
for (const agent of [...Object.values(agents.entries ?? {}), ...(agents.list ?? [])]) migrateAgent(agent);
delete config.models?.providers?.[legacyProvider];

// GitHub deploys read manifests, so unpack the policies outside the agent workspace.
const policies = path.join(path.dirname(file), "policies");
const policyFile = path.join(policies, "assistant-composio-policy.mjs");
const policyId = "assistant-composio-policy";
const pairingId = "microstacks-local-ingress";
const pairingFolder = path.join(policies, pairingId);
const policy = process.env.ASSISTANT_COMPOSIO_POLICY;
if (!policy) throw new Error("Missing Composio tool policy");
const pluginFiles = JSON.parse(Buffer.from(process.env.ASSISTANT_LOCAL_INGRESS_PLUGIN, "base64"));
fs.mkdirSync(pairingFolder, { recursive: true, mode: 0o700 });
fs.writeFileSync(policyFile, policy, { mode: 0o600 });
for (const name of ["index.mjs", "owner-link.mjs", "openclaw.plugin.json", "package.json"]) {
  fs.writeFileSync(path.join(pairingFolder, name), pluginFiles[name], { mode: 0o600 });
}

const plugins = config.plugins ??= {};
const pluginLoad = plugins.load ??= {};
const legacyFolder = path.join(policies, legacyProvider);
const loadPaths = (pluginLoad.paths ?? []).filter((entry) => path.resolve(entry) !== path.resolve(legacyFolder));
pluginLoad.paths = [...new Set([...loadPaths, policyFile, pairingFolder])];
const pluginEntries = plugins.entries ??= {};
delete pluginEntries[legacyProvider];
pluginEntries[policyId] = { enabled: true };
pluginEntries[pairingId] = { enabled: true };
if (plugins.allow?.length) {
  plugins.allow = [...new Set([...plugins.allow.filter((id) => id !== legacyProvider), policyId, pairingId])];
}
if (plugins.enabled === false || plugins.deny?.includes(policyId) || plugins.deny?.includes(pairingId)) {
  throw new Error("The assistant requires its tool policy and local ingress plugins");
}

const servers = (config.mcp ??= {}).servers ??= {};
servers.composio = { ...seed.mcp.servers.composio, enabled: servers.composio?.enabled ?? true };
const tools = config.tools ??= seed.tools;
// Remove only the n8n connection previously bundled with this stack.
if (servers.n8n?.url === "http://127.0.0.1/automation/mcp/openclaw" &&
    servers.n8n.transport === "streamable-http" && !servers.n8n.command) {
  delete servers.n8n;
  if (Array.isArray(tools.allow)) tools.allow = tools.allow.filter((tool) => tool !== "n8n__assistant_*");
}
const mcpTools = servers.composio.toolFilter.include.map((name) => "composio__" + name);
tools.allow = [...new Set([...(tools.allow ?? seed.tools.allow), ...mcpTools])];

if (JSON.stringify(config) !== before) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = fs.mkdtempSync(file + ".");
  try {
    const next = path.join(temp, "config");
    fs.writeFileSync(next, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(next, file);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
