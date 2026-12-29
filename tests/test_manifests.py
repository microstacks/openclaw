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
MODELS = ["microstacks-models/*"]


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

    def test_openclaw_has_a_private_models_dependency_and_keeps_its_state(self):
        self.assertEqual(set(self.files), {"/", "/openclaw", "/openclaw/models", "/setup-models"})
        self.assertEqual(self.files["/openclaw"]["path"], "/openclaw")
        self.assertEqual(self.files["/openclaw"]["type"], "service")
        self.assertNotIn("link", self.files["/openclaw"])
        self.assertEqual(self.files["/openclaw"]["volumes"], [
            {"type": "volume", "source": "personal-assistant-local-ingress", "target": "/local-ingress", "readOnly": True},
            {"type": "volume", "source": "personal-assistant-agent", "target": "/home/node"},
            {"type": "volume", "source": "personal-assistant-models-link", "target": "/models-link", "readOnly": True},
        ])
        self.assertEqual(self.files["/openclaw/models"]["type"], "service")

    def test_only_the_router_exposes_ingress_ports(self):
        router = load(".stack")
        self.assertEqual(router["endpoints"], [{"port": port, "protocol": "tcp"} for port in (80, 443)])
        self.assertEqual(router["args"], ["-ec", (ROOT / "ingress/start-router.sh").read_text()])
        self.assertIn({"type": "volume", "source": "personal-assistant-local-ingress",
                       "target": "/local-ingress"}, router["volumes"])
        for key, filename in {
            "ASSISTANT_CADDYFILE": "Caddyfile",
            "ASSISTANT_PUBLIC_CADDYFILE": "public.Caddyfile",
        }.items():
            self.assertEqual(base64.b64decode(environment(router)[key]), (ROOT / "ingress" / filename).read_bytes())
        components = {path for path, spec in self.files.items() if spec["type"] == "component"}
        self.assertEqual(components, {"/"})
        app_config = environment(self.files["/"])["ASSISTANT_ROOT_CADDYFILE"]
        self.assertEqual(base64.b64decode(app_config), (ROOT / "ingress/root.Caddyfile").read_bytes())
        for spec in self.files.values():
            for endpoint in spec["endpoints"]:
                self.assertFalse(endpoint.get("router"))
            for volume in spec.get("volumes", []):
                self.assertEqual(volume["type"], "volume")

    def test_native_chat_uses_only_the_private_models_provider(self):
        root = self.files["/openclaw"]
        agent = environment(root)
        config = json.loads(agent["ASSISTANT_OPENCLAW_CONFIG"])
        defaults = config["agents"]["defaults"]
        self.assertEqual(list(defaults["models"]), MODELS)
        self.assertEqual(defaults["modelPolicy"]["allow"], MODELS)
        self.assertNotIn("model", defaults)  # Pick from the installed Models catalog.
        self.assertNotIn("models", config)
        self.assertNotIn("/model", self.files)
        self.assertNotIn("/agent", self.files)
        self.assertNotIn("/search", self.files)
        self.assertNotIn("com.microstacks.require.endpoint", agent)
        self.assertNotIn("ASSISTANT_PROVIDER_BRIDGE", agent)
        self.assertNotIn("OPENCLAW_GATEWAY_TOKEN", agent)
        self.assertRegex(root["image"]["name"], r"^openclaw/openclaw@sha256:[a-f0-9]{64}$")
        self.assertEqual(config["gateway"]["bind"], "lan")
        self.assertEqual(config["gateway"]["auth"], {"mode": "token"})
        self.assertEqual(root["endpoints"], [{"port": config["gateway"]["port"],
                                              "virtual": config["gateway"]["port"], "protocol": "tcp"}])
        self.assertTrue(config["gateway"]["controlUi"]["enabled"])
        self.assertEqual(config["gateway"]["controlUi"]["allowedOrigins"],
                         ["http://127.0.0.1"])
        self.assertFalse(config["gateway"]["http"]["endpoints"]["chatCompletions"]["enabled"])
        self.assertIn("exec node /app/openclaw.mjs gateway", root["args"][1])

    @unittest.skipUnless(shutil.which("node"), "Node.js is needed for config migration tests")
    def test_models_config_preserves_accounts_and_drops_old_fallbacks(self):
        command = shlex.split(self.files["/openclaw"]["args"][1])
        self.assertEqual(command[:2], ["node", "-e"])
        env = dict(os.environ, **environment(self.files["/openclaw"]), BIND_ADDRESS="127.0.0.1")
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
            policy = settings.parent / "policies/assistant-composio-policy.mjs"
            self.assertEqual(policy.read_text(), env["ASSISTANT_COMPOSIO_POLICY"])
            self.assertEqual(seeded["plugins"]["load"]["paths"],
                             [str(policy), str(policy.parent / "microstacks-models")])
            token = seeded["gateway"]["auth"]["token"]
            self.assertRegex(token, r"^[a-f0-9]{64}$")
            self.assertEqual(startup()["gateway"]["auth"]["token"], token)
            auth = {"profiles": {"openai:existing": {"provider": "openai", "mode": "oauth"}}}
            settings.write_text(json.dumps({
                "auth": auth,
                "gateway": {"bind": "loopback", "controlUi": {"enabled": False}},
                "tools": {"allow": ["ls", "read", "write", "edit", "web_fetch"], "exec": {"mode": "deny"}},
                "models": {"providers": {"ollama": {}, "google": {}}},
                "mcp": {"servers": {"unrelated": {"command": "example"}, "composio": {"enabled": False}}},
                "agents": {
                    "defaults": {
                        "model": "ollama/qwen3.5:2b",
                        "models": {"ollama/qwen3.5:2b": {}},
                        "heartbeat": {"every": "0m"},
                    },
                    "entries": {"main": {
                        "model": {"primary": "google/gemini-test", "fallbacks": ["ollama/qwen3.5:2b", "xai/grok-test"]},
                        "modelPolicy": {"allow": []},
                        "subagents": {"model": "ollama/qwen3.5:2b"},
                    }},
                },
            }))
            migrated = startup()
            self.assertEqual(migrated["auth"], auth)
            self.assertEqual(migrated["models"]["providers"], {})
            self.assertNotIn("model", migrated["agents"]["defaults"])
            self.assertNotIn("heartbeat", migrated["agents"]["defaults"])
            self.assertEqual(list(migrated["agents"]["defaults"]["models"]), MODELS)
            main = migrated["agents"]["entries"]["main"]
            self.assertNotIn("model", main)
            self.assertEqual(main["modelPolicy"]["allow"], MODELS)
            self.assertNotIn("model", main["subagents"])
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

    def test_composio_uses_hosted_oauth_and_only_required_meta_tools(self):
        config = json.loads(environment(self.files["/openclaw"])["ASSISTANT_OPENCLAW_CONFIG"])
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
        env = dict(os.environ, **environment(self.files["/openclaw"]))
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
        config = json.loads(environment(self.files["/openclaw"])["ASSISTANT_OPENCLAW_CONFIG"])
        tools = config["tools"]
        self.assertEqual(set(tools["allow"]), {"ls", "read", "write", "edit", "web_fetch", "web_search"})
        self.assertEqual(tools["deny"], ["apply_patch"])
        self.assertTrue(tools["fs"]["workspaceOnly"])
        self.assertEqual(tools["exec"]["mode"], "deny")
        self.assertFalse(tools["elevated"]["enabled"])
        self.assertEqual(config["agents"]["defaults"]["models"], {"microstacks-models/*": {}})
        self.assertFalse(config["gateway"]["terminal"]["enabled"])
        self.assertFalse(config["browser"]["enabled"])

if __name__ == "__main__":
    unittest.main()
