<!-- Copyright 2026 Infranet Technologies, PBC; Author: Ashish Thakwani -->

# Personal AI Assistant

OpenClaw handles chat, provider sign-in, and model selection. Gmail and
Google Calendar are optional connections through Composio MCP.

```text
Caddy router
`-- OpenClaw (root component)
    `-- PostgreSQL (private state and session database)
```

## Deploy

On a Mac with Sandbox, deploy directly from GitHub:

```sh
stack deploy github.com/microstacks/personal-assistant
```

Open the assigned loopback IP. On a Mac, find it with
`dscacheutil -q host -a name personal-assistant.microstacks.local`. Use the
numeric IP, not the `.local` name, for HTTP. To use a fixed loopback address,
pass `127.0.0.1` as the deploy target. A loopback deployment uses plain HTTP.
Open the root URL: the router supplies a one-time
OpenClaw browser pairing grant. No password, Gateway token, or terminal
pairing command is needed.

## Droplet Access

To listen on all interfaces:

```sh
stack deploy github.com/microstacks/personal-assistant 0.0.0.0
```

Open `http://PUBLIC_IPV4` or a DNS name that points to the host. Only TCP port
80 is used, and no host or certificate configuration is required. HTTP does
not encrypt credentials or chat traffic; use it on a trusted network or
restrict port 80 to your own IP at the firewall.

Non-loopback deployments require HTTP basic authentication before opening
OpenClaw. The user is `openclaw`.
Read the generated password privately from
`/data/assistant-ingress-password` in the router container. The
`personal-assistant-ingress` volume preserves it across redeployments. This is
separate from OpenClaw's Gateway secret.

## First Connection

Open the assistant at the deployed URL. In OpenClaw, go to **Settings >
Models > Add account**, choose **OpenAI** and its **Codex** sign-in option,
then select a model in Chat. See [provider connections](docs/provider-connections.md).

For a **public** browser connection, read the Gateway token in a private
terminal and enter it in OpenClaw's **Gateway secret** field. Do not share the
token. On Mac, point Docker to the Sandbox API shown by `stack info`.

```sh
SERVICE=$(sudo docker service ls --filter 'label=com.microstacks.vector.map=personal-assistant.microstacks.local' --filter 'label=com.microstacks.block.path=/' --filter 'label=com.microstacks.block.type=component' --format '{{.Name}}')
TASK=$(sudo docker ps --filter "label=com.docker.swarm.service.name=$SERVICE" --format '{{.ID}}')
sudo docker exec -it -u node "$TASK" openclaw gateway auth-token --show
```

When the browser requests pairing, use the matching request ID shown by
`sudo docker exec -it -u node "$TASK" openclaw devices list` and approve it
with `sudo docker exec -it -u node "$TASK" openclaw devices approve REQUEST_ID`.
Reconnect in the same browser. Pairing and provider sign-in are separate.

## Connect Calendar and Gmail

Keep the SSH tunnel open and sign in to **Composio** from **Settings > MCP**
in the OpenClaw Control UI. In a private chat, ask "Show my calendar for
tomorrow" or "Summarize my latest unread Gmail threads." Open the corresponding
Composio connection link, choose your Google account, and approve the requested
access. Then ask again. Connecting Composio does not itself connect your Gmail
or Calendar account.

Composio provides the Google OAuth app. You do not need to register one,
configure a redirect with Google, or provide an API key to the stack. The
connection belongs to this single-operator Gateway; do not share it with
untrusted users. Composio is a hosted service, and tool results can be sent to
the model provider selected for the chat.

Review the consent screen before connecting Gmail: the default [Composio Gmail
grant](https://docs.composio.dev/toolkits/gmail#scopes) gives Composio full
mailbox access. The stack only lets OpenClaw search and read mail, read events,
and check availability. It blocks sending, deleting, and creating events.
To disconnect a Google account, remove it in Composio or revoke its grant
in your Google Account.

## Tools

The agent can read and edit its own workspace and fetch public web pages.
Configure a search provider in **Settings > Search** for keyword searches.
SearXNG is optional and, when configured, uses its native HTTP search API.
Neither fetching nor search requires MCP. Shell execution, privileged tools,
and the dashboard terminal are disabled for a fresh deployment.

This stack does not deploy n8n or Qdrant. Deploy n8n separately when you need
a workflow editor.

## Database

New installations use PostgreSQL for OpenClaw state, chat history, and
supported plugins. The database is a private dependency on port 5432. It
generates separate database administrator and runtime credentials, and
installs `unaccent`, `pg_trgm`, and `vector`. No database password is needed
at deployment time.

Keep both the `personal-assistant-postgres` and `personal-assistant-agent`
volumes. The agent volume still holds the workspace, local configuration,
and the database anchors. The database credential volume is
`personal-assistant-postgres-secret`.

An existing SQLite installation stays on SQLite by default, with the
PostgreSQL connection ready for an offline migration. Back up its agent
volume, stop the old deployment, and set `ASSISTANT_MIGRATE_POSTGRES=1` in
the root `.block` in a local checkout before redeploying. Before the Gateway
starts, it runs OpenClaw Doctor and the native SQLite-to-PostgreSQL port
command. Neither the redeploy nor the migration requires deleting volumes.
See the [PostgreSQL operator guide](https://docs.openclaw.ai/gateway/postgresql)
for requirements and recovery.

## Update and Verify

When switching an existing deployment, run
`sudo stack kill -r personal-assistant.microstacks.local` before deploying
again. Keep all volumes. The agent volume preserves native OpenClaw provider
credentials and agent state. A ChatGPT account connected only through the old
Models setup page must be connected once in OpenClaw; the old Models volume
is not read or removed.

Back up `personal-assistant-agent`. If you previously ran the bundled n8n,
keep its database, state, and credentials volumes. Deploying the separate stack
does not import those volumes or workflows automatically.

Run `python3 -m unittest discover -s tests` to check the manifests. On the
Droplet, verify pairing, send a message using a connected provider, and select
a different model in a second session.
