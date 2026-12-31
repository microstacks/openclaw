# Copyright 2026 Infranet Technologies, PBC
# Author: Ashish Thakwani

import json
from pathlib import Path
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
        self.assertEqual(set(self.files), {"/", "/pgvector"})
        root = self.files["/"]
        self.assertEqual(root["path"], "/")
        self.assertEqual(root["type"], "component")
        self.assertEqual(root["mode"], "absolute")
        self.assertNotIn("link", root)
        self.assertEqual(root["volumes"], [
            {"type": "volume", "source": "personal-assistant-agent", "target": "/home/node"},
            {"type": "volume", "source": "personal-assistant-postgres-secret",
             "target": "/database-credentials", "readOnly": True},
        ])

    def test_postgres_is_private_with_its_own_runtime_role_and_data_volume(self):
        database = self.files["/pgvector"]
        self.assertEqual(database["type"], "service")
        self.assertEqual(database["name"], "pgvector")
        self.assertRegex(database["image"]["name"], r"^pgvector/pgvector@sha256:[a-f0-9]{64}$")
        self.assertEqual(database["endpoints"], [{"port": 5432, "protocol": "tcp"}])
        self.assertEqual(database["args"], ["/etc/microstacks/pgvector/start.sh"])
        self.assertEqual(database["configs"], [
            {"source": "./start.sh", "target": "/etc/microstacks/pgvector/start.sh"},
            {"source": "./init.sh", "target": "/docker-entrypoint-initdb.d/10-openclaw.sh"},
        ])
        env = environment(database)
        self.assertNotIn("POSTGRES_PASSWORD", env)
        self.assertEqual(env["POSTGRES_PASSWORD_FILE"], "/var/lib/postgresql/data/admin-password")
        self.assertEqual(database["volumes"], [
            {"type": "volume", "source": "personal-assistant-postgres", "target": "/var/lib/postgresql/data"},
            {"type": "volume", "source": "personal-assistant-postgres-secret", "target": "/database-credentials"},
        ])
        self.assertNotIn("ASSISTANT_POSTGRES_INIT", env)
        init = (ROOT / "pgvector/init.sh").read_text()
        self.assertIn("CREATE ROLE openclaw_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE", init)
        for extension in ("unaccent", "pg_trgm", "vector"):
            self.assertIn(f"CREATE EXTENSION {extension} WITH SCHEMA public;", init)

    def test_only_the_router_exposes_ingress_ports(self):
        router = load(".stack")
        self.assertEqual(router["endpoints"], [{"port": 80, "protocol": "tcp"}])
        self.assertEqual(router["command"], ["caddy"])
        target = "/etc/microstacks/assistant-router/Caddyfile"
        self.assertEqual(router["args"], ["run", "--config", target, "--adapter", "caddyfile"])
        self.assertNotIn("volumes", router)
        self.assertEqual(router["configs"], [{"source": "./ingress/Caddyfile", "target": target}])
        self.assertNotIn("ASSISTANT_CADDYFILE", environment(router))
        self.assertNotIn("ASSISTANT_PUBLIC_CADDYFILE", environment(router))
        components = {path for path, spec in self.files.items() if spec["type"] == "component"}
        self.assertEqual(components, {"/"})
        self.assertNotIn("ASSISTANT_ROOT_CADDYFILE", environment(self.files["/"]))
        for spec in self.files.values():
            for endpoint in spec["endpoints"]:
                self.assertFalse(endpoint.get("router"))
            for volume in spec.get("volumes", []):
                self.assertEqual(volume["type"], "volume")

    def test_router_serves_http_without_redirect_or_forwarding_headers(self):
        config = (ROOT / "ingress/Caddyfile").read_text()
        self.assertIn("auto_https off", config)
        self.assertIn("reverse_proxy @deployHost 127.0.0.1:80", config)
        self.assertIn("{env.MICROSTACKS_DEPLOY_HOST}", config)
        self.assertRegex(config, r"(?m)^\s+respond 403$")
        self.assertNotRegex(config, r"(?m)^\s*redir\b")
        for header in ("Forwarded", "X-Forwarded-*", "X-Real-IP"):
            self.assertIn(f"header_up -{header}", config)
        self.assertNotRegex(config, r"(?m)^\s*header_up\s+[^-]")
        for matcher in ("foreignOrigin", "crossSite"):
            self.assertRegex(config, rf"respond @{matcher}\b[^\n]*403")
        self.assertIn('"{$com.microstacks.edge.address}" == "0.0.0.0"', config)
        self.assertNotIn("only supports loopback", config)

    def test_native_chat_has_no_injected_provider_or_default(self):
        root = self.files["/"]
        agent = environment(root)
        config = load("openclaw/openclaw.json")
        defaults = config["agents"]["defaults"]
        self.assertNotIn("models", defaults)
        self.assertNotIn("modelPolicy", defaults)
        self.assertNotIn("model", defaults)
        self.assertNotIn("models", config)
        self.assertNotIn("/model", self.files)
        self.assertNotIn("/agent", self.files)
        self.assertNotIn("/search", self.files)
        self.assertEqual(agent["com.microstacks.require.endpoint"], "127.0.0.1:5432")
        self.assertNotIn("ASSISTANT_PROVIDER_BRIDGE", agent)
        self.assertNotIn("ASSISTANT_MODELS_PLUGIN", agent)
        self.assertNotIn("OPENCLAW_GATEWAY_TOKEN", agent)
        self.assertNotIn("ASSISTANT_COMPOSIO_POLICY", agent)
        self.assertNotIn("ASSISTANT_LOCAL_INGRESS_PLUGIN", agent)
        self.assertRegex(root["image"]["name"], r"^openclaw/openclaw@sha256:[a-f0-9]{64}$")
        self.assertEqual(config["gateway"]["bind"], "loopback")
        self.assertEqual(config["gateway"]["auth"], {"mode": "none"})
        self.assertFalse(config["gateway"]["tls"]["enabled"])
        self.assertNotIn("mcp", config)
        self.assertEqual(root["endpoints"], [{"port": config["gateway"]["port"], "virtual": 80, "protocol": "tcp"}])
        self.assertTrue(config["gateway"]["controlUi"]["enabled"])
        self.assertEqual(config["gateway"]["controlUi"]["allowedOrigins"],
                         ["http://${MICROSTACKS_DEPLOY_HOST}"])
        self.assertNotIn("publicOrigin", config["gateway"])
        self.assertTrue(config["gateway"]["controlUi"]["dangerouslyAllowHostHeaderOriginFallback"])
        self.assertFalse(config["gateway"]["http"]["endpoints"]["chatCompletions"]["enabled"])
        self.assertEqual(root["command"], ["tini", "-s", "--", "node", "/app/docker-entrypoint.mjs"])
        self.assertEqual(root["args"], [
            "node", "openclaw.mjs", "gateway", "--bind", "loopback", "--port", "18789", "--auth", "none",
        ])
        self.assertNotIn("ASSISTANT_OPENCLAW_CONFIG", agent)
        self.assertEqual(root["configs"], [
            {"source": "./openclaw/openclaw.json", "target": agent["OPENCLAW_CONFIG_PATH"]},
        ])

    def test_mounted_openclaw_config_uses_bundled_pgvector_credentials(self):
        config = load("openclaw/openclaw.json")
        database = config["database"]
        self.assertEqual(database["engine"], "postgres")
        self.assertEqual(database["postgres"]["connection"],
                         {"source": "file", "provider": "microstacks-postgres", "id": "value"})
        self.assertEqual(config["secrets"]["providers"]["microstacks-postgres"],
                         {"source": "file", "mode": "singleValue", "path": "/database-credentials/dsn"})

    def test_agent_tools_stay_within_the_workspace_and_public_web(self):
        config = load("openclaw/openclaw.json")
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
