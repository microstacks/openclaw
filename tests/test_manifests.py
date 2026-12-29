# Copyright 2026 Infranet Technologies, PBC
# Author: Ashish Thakwani

import base64
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest


ROOT = Path(__file__).resolve().parents[1]


def load(path):
    return json.loads((ROOT / path).read_text())


def environment(block):
    return {entry["key"]: entry["value"] for entry in block.get("env", [])}


class AssistantStack(unittest.TestCase):
    def setUp(self):
        self.files = {
            "/" + "/".join(f.parent.relative_to(ROOT).parts): json.loads(f.read_text())
            for f in ROOT.rglob(".block")
        }

    def test_openclaw_is_the_root_component_and_keeps_its_state(self):
        self.assertEqual(set(self.files), {"/", "/postgres"})
        root = self.files["/"]
        self.assertEqual(root["path"], "/")
        self.assertEqual(root["type"], "component")
        self.assertEqual(root["mode"], "absolute")
        self.assertNotIn("link", root)
        self.assertEqual(root["volumes"], [
            {"type": "volume", "source": "personal-assistant-local-ingress", "target": "/local-ingress", "readOnly": True},
            {"type": "volume", "source": "personal-assistant-agent", "target": "/home/node"},
            {"type": "volume", "source": "personal-assistant-postgres-secret",
             "target": "/database-credentials", "readOnly": True},
        ])

    def test_postgres_is_private_with_its_own_runtime_role_and_data_volume(self):
        database = self.files["/postgres"]
        self.assertEqual(database["type"], "service")
        self.assertRegex(database["image"]["name"], r"^pgvector/pgvector@sha256:[a-f0-9]{64}$")
        self.assertEqual(database["endpoints"], [{"port": 5432, "protocol": "tcp"}])
        self.assertEqual(database["args"], ["-ec", (ROOT / "postgres/start.sh").read_text()])
        env = environment(database)
        self.assertNotIn("POSTGRES_PASSWORD", env)
        self.assertEqual(env["POSTGRES_PASSWORD_FILE"], "/var/lib/postgresql/data/admin-password")
        self.assertEqual(database["volumes"], [
            {"type": "volume", "source": "personal-assistant-postgres", "target": "/var/lib/postgresql/data"},
            {"type": "volume", "source": "personal-assistant-postgres-secret", "target": "/database-credentials"},
        ])
        init = base64.b64decode(env["ASSISTANT_POSTGRES_INIT"]).decode()
        self.assertEqual(init, (ROOT / "postgres/init.sh").read_text())
        self.assertIn("CREATE ROLE openclaw_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE", init)
        for extension in ("unaccent", "pg_trgm", "vector"):
            self.assertIn(f"CREATE EXTENSION {extension} WITH SCHEMA public;", init)

    def test_only_the_router_exposes_ingress_ports(self):
        router = load(".stack")
        self.assertEqual(router["endpoints"], [{"port": 80, "protocol": "tcp"}])
        self.assertEqual(router["args"], ["-ec", (ROOT / "ingress/start-router.sh").read_text()])
        self.assertIn({"type": "volume", "source": "personal-assistant-local-ingress",
                       "target": "/local-ingress"}, router["volumes"])
        caddyfile = base64.b64decode(environment(router)["ASSISTANT_CADDYFILE"])
        self.assertEqual(caddyfile, (ROOT / "ingress/Caddyfile").read_bytes())
        self.assertNotIn(b"forward_auth", caddyfile)
        self.assertNotIn(b"model-setup", caddyfile)
        self.assertIn(b"reverse_proxy 127.0.0.1:80", caddyfile)
        self.assertIn(b"header_up -X-Forwarded-For", caddyfile)
        self.assertNotIn("ASSISTANT_PUBLIC_CADDYFILE", environment(router))
        components = {path for path, spec in self.files.items() if spec["type"] == "component"}
        self.assertEqual(components, {"/"})
        self.assertNotIn("ASSISTANT_ROOT_CADDYFILE", environment(self.files["/"]))
        for spec in self.files.values():
            for endpoint in spec["endpoints"]:
                self.assertFalse(endpoint.get("router"))
            for volume in spec.get("volumes", []):
                self.assertEqual(volume["type"], "volume")

    def test_wildcard_ingress_uses_http_without_granting_passwordless_access(self):
        router = load(".stack")
        with TemporaryDirectory() as temp:
            directory = Path(temp)
            password = directory / "password"
            password.write_text("test-only")
            key = directory / "key"
            key.write_text("a" * 64)
            caddyfile = directory / "Caddyfile"
            script = (router["args"][1]
                      .replace("/tmp/assistant.Caddyfile", str(caddyfile))
                      .replace("/data/assistant-ingress-password", str(password))
                      .replace("/local-ingress/key", str(key))
                      .replace('caddy hash-password --plaintext "$(cat "$password_file")"', 'printf "%s" test-hash')
                      .replace(f'exec caddy run --config {caddyfile} --adapter caddyfile', 'exit 0'))
            for edge in ("0.0.0.0", "192.0.2.5", "127.0.0.1"):
                with self.subTest(edge=edge):
                    env = {**os.environ, **environment(router), "com.microstacks.edge.address": edge}
                    subprocess.run(["sh", "-ec", script], env=env, check=True, capture_output=True)
                    config = caddyfile.read_text()
                    self.assertIn("auto_https off", config)
                    self.assertNotIn("redir https://", config)
                    self.assertNotIn("issuer acme", config)
                    if edge == "127.0.0.1":
                        self.assertIn("rewrite /_microstacks/local-owner", config)
                        self.assertNotIn("basic_auth {", config)
                    else:
                        self.assertIn("(http_entry) {\nbasic_auth {", config)
                        self.assertIn("import assistant", config)
                        self.assertNotIn("rewrite /_microstacks/local-owner", config)

    def test_native_chat_has_no_injected_provider_or_default(self):
        root = self.files["/"]
        agent = environment(root)
        config = json.loads(agent["ASSISTANT_OPENCLAW_CONFIG"])
        defaults = config["agents"]["defaults"]
        self.assertNotIn("models", defaults)
        self.assertNotIn("modelPolicy", defaults)
        self.assertNotIn("model", defaults)
        self.assertNotIn("models", config)
        self.assertNotIn("/model", self.files)
        self.assertNotIn("/agent", self.files)
        self.assertNotIn("/search", self.files)
        self.assertNotIn("com.microstacks.require.endpoint", agent)
        self.assertNotIn("ASSISTANT_PROVIDER_BRIDGE", agent)
        self.assertNotIn("ASSISTANT_MODELS_PLUGIN", agent)
        self.assertNotIn("OPENCLAW_GATEWAY_TOKEN", agent)
        self.assertRegex(root["image"]["name"], r"^openclaw/openclaw@sha256:[a-f0-9]{64}$")
        self.assertEqual(config["gateway"]["bind"], "lan")
        self.assertEqual(config["gateway"]["auth"], {"mode": "token"})
        self.assertEqual(root["endpoints"], [{"port": config["gateway"]["port"], "virtual": 80, "protocol": "tcp"}])
        self.assertTrue(config["gateway"]["controlUi"]["enabled"])
        self.assertEqual(config["gateway"]["controlUi"]["allowedOrigins"],
                         ["http://127.0.0.1"])
        self.assertFalse(config["gateway"]["http"]["endpoints"]["chatCompletions"]["enabled"])
        self.assertIn("exec node /app/openclaw.mjs gateway", root["args"][1])
        self.assertEqual(shlex.split(root["args"][1])[2], (ROOT / "openclaw/configure.cjs").read_text())
        bundle = json.loads(base64.b64decode(agent["ASSISTANT_LOCAL_INGRESS_PLUGIN"]))
        for filename in ("index.mjs", "openclaw.plugin.json"):
            self.assertEqual(bundle[filename], (ROOT / "openclaw/local-ingress" / filename).read_text())
        self.assertNotIn("providers", json.loads(bundle["openclaw.plugin.json"]))

    @unittest.skipUnless(shutil.which("node"), "Node.js is needed for config migration tests")
    def test_config_that_removes_the_old_provider_preserves_native_sign_in(self):
        command = shlex.split(self.files["/"]["args"][1])
        self.assertEqual(command[:2], ["node", "-e"])
        env = dict(os.environ, **environment(self.files["/"]), BIND_ADDRESS="127.0.0.1")
        with TemporaryDirectory() as directory:
            settings = Path(directory) / "openclaw.json"

            def startup():
                launch = subprocess.run([*command[:3], str(settings)], env=env, check=True,
                                        capture_output=True, text=True)
                self.assertEqual(launch.stdout, "")
                return json.loads(settings.read_text())

            seeded = startup()
            self.assertNotIn("n8n", seeded["mcp"]["servers"])
            self.assertEqual(settings.stat().st_mode & 0o777, 0o600)
            self.assertEqual(seeded["gateway"]["trustedProxies"], [])
            self.assertEqual(seeded["database"]["engine"], "postgres")
            self.assertEqual(seeded["database"]["postgres"]["connection"],
                             {"source": "file", "provider": "microstacks-postgres", "id": "value"})
            self.assertEqual(seeded["secrets"]["providers"]["microstacks-postgres"],
                             {"source": "file", "mode": "singleValue", "path": "/database-credentials/dsn"})
            policy = settings.parent / "policies/assistant-composio-policy.mjs"
            self.assertEqual(policy.read_text(), env["ASSISTANT_COMPOSIO_POLICY"])
            self.assertEqual(seeded["plugins"]["load"]["paths"],
                             [str(policy), str(policy.parent / "microstacks-local-ingress")])
            token = seeded["gateway"]["auth"]["token"]
            self.assertRegex(token, r"^[a-f0-9]{64}$")
            self.assertEqual(startup()["gateway"]["auth"]["token"], token)
            auth = {"profiles": {"openai:existing": {"provider": "openai", "mode": "oauth"}}}
            custom_provider = {"baseUrl": "http://127.0.0.1:11434/v1"}
            settings.write_text(json.dumps({
                "auth": auth,
                "gateway": {"bind": "loopback", "auth": {"token": token},
                            "trustedProxies": ["192.0.2.5"], "controlUi": {"enabled": False}},
                "tools": {"allow": ["ls", "read", "write", "edit", "web_fetch"], "exec": {"mode": "deny"}},
                "models": {"mode": "merge", "providers": {"microstacks-models": {}, "ollama": custom_provider}},
                "plugins": {"load": {"paths": [str(policy.parent / "microstacks-models")]},
                            "entries": {"microstacks-models": {"enabled": True}, "openai": {"enabled": True}},
                            "allow": ["microstacks-models", "openai"]},
                "mcp": {"servers": {"unrelated": {"command": "example"}, "composio": {"enabled": False}}},
                "agents": {
                    "defaults": {
                        "model": {"primary": "openai/gpt-example", "fallbacks": ["microstacks-models/edge/example"]},
                        "models": {"microstacks-models/*": {}, "openai/gpt-example": {}},
                        "modelPolicy": {"allow": ["microstacks-models/*", "openai/*"]},
                        "heartbeat": {"every": "0m"},
                    },
                    "entries": {"main": {
                        "model": {"primary": "microstacks-models/chatgpt/example", "fallbacks": []},
                        "modelPolicy": {"allow": ["microstacks-models/*"]},
                        "subagents": {"model": "openai/gpt-example"},
                    }},
                },
            }))
            migrated = startup()
            self.assertEqual(migrated["auth"], auth)
            self.assertEqual(migrated["database"]["engine"], "sqlite")
            self.assertEqual(migrated["database"]["postgres"], seeded["database"]["postgres"])
            self.assertEqual(migrated["gateway"]["auth"]["token"], token)
            self.assertEqual(migrated["gateway"]["trustedProxies"], [])
            self.assertEqual(migrated["models"]["providers"], {"ollama": custom_provider})
            defaults = migrated["agents"]["defaults"]
            self.assertEqual(defaults["model"], {"primary": "openai/gpt-example", "fallbacks": []})
            self.assertNotIn("heartbeat", defaults)
            self.assertEqual(defaults["models"], {"openai/gpt-example": {}})
            self.assertEqual(defaults["modelPolicy"]["allow"], ["openai/*"])
            main = migrated["agents"]["entries"]["main"]
            self.assertNotIn("model", main)
            self.assertNotIn("modelPolicy", main)
            self.assertEqual(main["subagents"]["model"], "openai/gpt-example")
            self.assertNotIn("microstacks-models", migrated["plugins"]["allow"])
            self.assertNotIn("microstacks-models", migrated["plugins"]["entries"])
            self.assertIn("openai", migrated["plugins"]["allow"])
            self.assertIn("openai", migrated["plugins"]["entries"])
            self.assertEqual(migrated["plugins"]["load"]["paths"], seeded["plugins"]["load"]["paths"])
            self.assertTrue(migrated["gateway"]["controlUi"]["enabled"])
            self.assertIn("web_search", migrated["tools"]["allow"])
            self.assertIn("composio__COMPOSIO_MULTI_EXECUTE_TOOL", migrated["tools"]["allow"])
            self.assertFalse(migrated["mcp"]["servers"]["composio"]["enabled"])
            self.assertEqual(migrated["mcp"]["servers"]["unrelated"], {"command": "example"})
            self.assertEqual(migrated["tools"]["exec"]["mode"], "deny")
            self.assertEqual(startup(), migrated)
            n8n = {"url": "http://127.0.0.1/automation/mcp/openclaw", "transport": "streamable-http",
                   "enabled": True, "headers": {"Authorization": "Bearer test-only"}}
            migrated["mcp"]["servers"]["n8n"] = n8n
            migrated["tools"]["allow"].append("n8n__assistant_*")
            settings.write_text(json.dumps(migrated))
            cleaned = startup()
            self.assertNotIn("n8n", cleaned["mcp"]["servers"])
            self.assertNotIn("n8n__assistant_*", cleaned["tools"]["allow"])
            n8n["url"] = "https://workflows.example.test/mcp"
            settings.write_text(json.dumps(migrated))
            self.assertEqual(startup(), migrated, "preserve independently configured MCP connections")
            external = {"source": "env", "provider": "default", "id": "EXTERNAL_POSTGRES_DSN"}
            migrated["database"]["postgres"]["connection"] = external
            settings.write_text(json.dumps(migrated))
            self.assertEqual(startup()["database"]["postgres"]["connection"], external)

    def test_composio_uses_hosted_oauth_and_only_required_meta_tools(self):
        config = json.loads(environment(self.files["/"])["ASSISTANT_OPENCLAW_CONFIG"])
        server = config["mcp"]["servers"]["composio"]
        self.assertEqual(server["url"], "https://connect.composio.dev/mcp")
        self.assertEqual(server["transport"], "streamable-http")
        self.assertEqual(server["auth"], "oauth")
        self.assertNotIn("headers", server)
        self.assertEqual(config["gateway"]["publicOrigin"], "http://127.0.0.1")
        self.assertEqual(set(server["toolFilter"]["include"]), {
            "COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS",
            "COMPOSIO_MANAGE_CONNECTIONS", "COMPOSIO_MULTI_EXECUTE_TOOL",
        })

    @unittest.skipUnless(shutil.which("node"), "Node.js is needed for tool policy tests")
    def test_composio_policy_blocks_mutations_and_bypass_tools(self):
        env = dict(os.environ, **environment(self.files["/"]))
        subprocess.run(["node", "--input-type=module", "-e", """
import assert from "node:assert/strict";
const code = Buffer.from(process.env.ASSISTANT_COMPOSIO_POLICY).toString("base64");
const {default: policy} = await import("data:text/javascript;base64," + code);
let handler;
policy.register({on(name, fn) {
  assert.equal(name, "before_tool_call");
  handler = fn;
}});
const call = (name, params) => handler({toolName: "composio__" + name, params});
const execute = (...slugs) => call("COMPOSIO_MULTI_EXECUTE_TOOL", {
  tools: slugs.map((tool_slug) => ({tool_slug, arguments: {}})),
  sync_response_to_workbench: false,
});
assert.equal(execute("GMAIL_LIST_THREADS", "GOOGLECALENDAR_EVENTS_LIST"), undefined);
assert.equal(call("COMPOSIO_MANAGE_CONNECTIONS", {toolkits: ["googlecalendar", "gmail"]}), undefined);
assert.equal(handler({toolName: "web_fetch", params: {}}), undefined);
for (const action of ["GMAIL_SEND_EMAIL", "GMAIL_DELETE_THREAD", "GOOGLECALENDAR_CREATE_EVENT"]) {
  assert.equal(execute("GMAIL_LIST_THREADS", action).block, true);
}
for (const meta of ["COMPOSIO_PROXY_EXECUTE", "COMPOSIO_REMOTE_BASH_TOOL", "COMPOSIO_REMOTE_WORKBENCH"]) {
  assert.equal(call(meta, {}).block, true);
}
assert.equal(execute().block, true);
assert.equal(call("COMPOSIO_MANAGE_CONNECTIONS", {toolkits: ["slack"]}).block, true);
assert.equal(call("COMPOSIO_MANAGE_CONNECTIONS", {toolkits: ["gmail"], action: "remove"}).block, true);
assert.equal(call("COMPOSIO_MULTI_EXECUTE_TOOL", {
  tools: [{tool_slug: "GMAIL_LIST_THREADS", arguments: {}}], sync_response_to_workbench: true,
}).block, true);
"""], env=env, check=True, capture_output=True, text=True)

    def test_agent_tools_stay_within_the_workspace_and_public_web(self):
        config = json.loads(environment(self.files["/"])["ASSISTANT_OPENCLAW_CONFIG"])
        tools = config["tools"]
        self.assertEqual(set(tools["allow"]), {"ls", "read", "write", "edit", "web_fetch", "web_search"})
        self.assertEqual(tools["deny"], ["apply_patch"])
        self.assertTrue(tools["fs"]["workspaceOnly"])
        self.assertEqual(tools["exec"]["mode"], "deny")
        self.assertFalse(tools["elevated"]["enabled"])
        self.assertFalse(config["gateway"]["terminal"]["enabled"])
        self.assertFalse(config["browser"]["enabled"])

if __name__ == "__main__":
    unittest.main()
