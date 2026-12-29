<!-- Copyright 2026 Infranet Technologies, PBC; Author: Ashish Thakwani -->

# Personal AI Assistant

OpenClaw handles chat and model selection. Models handles connections to
ChatGPT or a local inference server. Gmail and Google Calendar are optional
connections through Composio MCP.

```text
Caddy router
|-- Models setup (browser route)
`-- OpenClaw
    `-- Models (private inference)
```

## Deploy

On a Mac with Sandbox, deploy directly from GitHub. Keep the operator UI
private; do not bind it to `0.0.0.0`.

```sh
stack deploy github.com/microstacks/personal-assistant 127.0.0.1
```

The browser origin is `http://127.0.0.1`. On a remote host, use a private SSH
forward that preserves this local origin rather than exposing the dashboard.

## First Connection

Open [the assistant](http://127.0.0.1/). Caddy checks Models first. When no
connection is available, it sends the browser to
[Models setup](http://127.0.0.1/model-setup). Approve the ChatGPT device sign-in,
or run an OpenAI-compatible local server such as Ollama on the edge host at
port `11434`. Once Models is ready, Caddy opens OpenClaw. Choose an available
model in the chat picker.

For the first browser connection, read the Gateway token in a private
terminal and enter it in OpenClaw's **Gateway secret** field. Do not share the
token. On Mac, point Docker to the Sandbox API shown by `stack info`.

```sh
SERVICE=$(sudo docker service ls --filter 'label=com.microstacks.vector.map=personal-assistant.microstacks.local' --filter 'label=com.microstacks.block.path=/openclaw' --filter 'label=com.microstacks.block.type=component' --format '{{.Name}}')
TASK=$(sudo docker ps --filter "label=com.docker.swarm.service.name=$SERVICE" --format '{{.ID}}')
sudo docker exec -it -u node "$TASK" openclaw gateway auth-token --show
```

When the browser requests pairing, use the matching request ID shown by
`sudo docker exec -it -u node "$TASK" openclaw devices list` and approve it
with `sudo docker exec -it -u node "$TASK" openclaw devices approve REQUEST_ID`.
Reconnect in the same browser. Pairing and provider sign-in are separate.

Only the setup UI is proxied by Caddy. OpenClaw calls Models on a private port
with a deployment-generated credential. No API key or paid fallback is
configured. An unavailable local server or expired ChatGPT sign-in fails
on that route. Keep the `personal-assistant-models` volume to retain sign-in.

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

This stack does not deploy n8n, PostgreSQL, or Qdrant. OpenClaw uses its own
local state volume. Deploy n8n separately when you need a workflow editor.

## Update and Verify

When switching an existing deployment, run
`sudo stack kill -r personal-assistant.microstacks.local` before deploying
again. Keep all volumes. The original agent volume preserves provider
credentials and agent state, and the previous Open WebUI chat database stays
on its volume; those chats are not imported into the Control UI.

Back up `personal-assistant-agent`. If you previously ran the bundled n8n,
keep its database, state, and credentials volumes. Deploying the separate stack
does not import those volumes or workflows automatically.

Run `python3 -m unittest discover -s tests` to check the manifests. On the
Droplet, verify pairing, send a message using a connected provider, and select
a different model in a second session.
