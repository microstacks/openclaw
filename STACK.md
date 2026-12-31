<!-- Copyright 2026 Infranet Technologies, PBC; Author: Ashish Thakwani -->

# Personal AI Assistant

OpenClaw handles chat, provider sign-in, and model selection. The stack
uses stock OpenClaw and the private pgvector database.

```text
Caddy router
`-- OpenClaw (root component)
    `-- pgvector (private PostgreSQL 17 state and session database)
```

## Deploy

On a Mac with Sandbox and a Stack version that supports file configs and
`MICROSTACKS_DEPLOY_HOST`, deploy directly from GitHub:

```sh
stack deploy github.com/microstacks/openclaw
```

Stack mounts the non-secret OpenClaw config from the deployed GitHub commit
and waits for the pgvector endpoint before launching the image's stock
entrypoint. The Gateway arguments select loopback HTTP with no token. The
config mount is read-only: change stack-managed settings in
`openclaw/openclaw.json` and redeploy. Provider credentials, workspace files,
and database state are kept separately from that config.

Open [openclaw.microstacks.local](http://openclaw.microstacks.local).
The router serves the address directly over HTTP and does not change the hostname.
No Gateway token or StackHub account is needed.

Pass a custom `.local` name or a specific IP as the second argument to
`stack deploy` and open that address instead. On a Droplet, use
`stack deploy github.com/microstacks/openclaw 0.0.0.0` to listen on all interfaces,
then open the Droplet's IP over HTTP. Caddy checks the browser origin against
the requested host, and OpenClaw accepts that same origin. No browser-facing
hostname needs to be configured in the stack definition.

Stack mounts `ingress/Caddyfile` as a read-only config from the same revision as
the stack. Caddy has no data volume. It strips proxy attribution headers before
passing requests to OpenClaw over its private virtual endpoint. Access through
Caddy does not require a password or gateway token, including on a public bind.

## First Connection

Open the assistant at the deployed URL. In OpenClaw, go to **Settings >
Models > Add account**, choose **OpenAI** and its **Codex** sign-in option,
then select a model in Chat. See [provider connections](docs/provider-connections.md).

## Tools

The agent can read and edit its own workspace and fetch public web pages.
Configure a search provider in **Settings > Search** for keyword searches.
SearXNG is optional and, when configured, uses its native HTTP search API.
Neither fetching nor search requires MCP. Shell execution, privileged tools,
and the dashboard terminal are disabled for a fresh deployment.

This stack does not deploy n8n or Qdrant. Deploy n8n separately when you need
a workflow editor.

## Database

New installations use the `pgvector` block for OpenClaw state, chat history,
and supported plugins. It runs PostgreSQL 17 on private port 5432 and
generates separate database administrator and runtime credentials, and
installs `unaccent`, `pg_trgm`, and `vector`. With an embedding provider,
OpenClaw can use that same database for semantic memory search. No separate
vector database or database password is needed at deployment time.

Keep both the `personal-assistant-postgres` and `personal-assistant-agent`
volumes. The agent volume holds the workspace, provider credentials,
and the database anchors. The database credential volume is
`personal-assistant-postgres-secret`.

The mounted config selects PostgreSQL. For an existing SQLite deployment,
back up its state and run OpenClaw's offline migration before switching it to
this stack. See the [PostgreSQL operator guide](https://docs.openclaw.ai/gateway/postgresql).
Do not delete volumes to switch engines.

## Update and Verify

When switching an existing deployment, run
`stack kill -r openclaw.microstacks.local` before deploying
again. Keep all volumes. The agent volume preserves native OpenClaw provider
credentials and agent state. A ChatGPT account connected only through the old
Models setup page must be connected once in OpenClaw; the old Models volume
is not read or removed.

Back up `personal-assistant-agent`. If you previously ran the bundled n8n,
keep its database, state, and credentials volumes. Deploying the separate stack
does not import those volumes or workflows automatically.

Run `python3 -m unittest discover -s tests` to check the manifests. Open the
deployed URL, sign in to a model provider, and send a message from Chat.
