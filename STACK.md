<!-- Copyright 2026 Infranet Technologies, PBC; Author: Ashish Thakwani -->

# Personal AI Assistant

OpenClaw is the root application. Its native Control UI handles chat, provider
sign-in, and model selection. It uses hosted OpenAI, Anthropic, Gemini, or Grok
models. No Open WebUI, local model server, or custom image is required.
Gmail and Google Calendar are optional connections through Composio MCP.

```text
Caddy router
`-- OpenClaw (one persistent state volume)
```

## Deploy on a Droplet

Use Ubuntu 24.04 LTS and a current Microstacks release. Only SSH needs to be
reachable from your computer. Keep the operator UI private; do not bind this
stack to `0.0.0.0`.

```sh
curl -sSL https://install.microstacks.com | sh
sudo stack deploy github.com/microstacks/personal-assistant 127.0.0.1
sudo stack ps -r personal-assistant.microstacks.local
```

To test a local checkout, run
`sudo stack deploy --stack . personal-assistant 127.0.0.1` from the repository.
Port 80 must be free on the Droplet's loopback.

From your computer:

```sh
ssh -N -L 127.0.0.1:8080:127.0.0.1:80 USER@DROPLET_IP
```

## First Connection

Open [OpenClaw](http://127.0.0.1:8080/). For the first browser connection, run
the following on the Droplet to read the Gateway token in a private terminal.
Enter it in OpenClaw's **Gateway secret** field. Do not share the token.

```sh
SERVICE=$(sudo docker service ls --filter 'label=com.microstacks.vector.map=personal-assistant.microstacks.local' --filter 'label=com.microstacks.block.path=/' --filter 'label=com.microstacks.block.type=component' --format '{{.Name}}')
TASK=$(sudo docker ps --filter "label=com.docker.swarm.service.name=$SERVICE" --format '{{.ID}}')
sudo docker exec -it -u node "$TASK" openclaw gateway auth-token --show
```

When the browser requests pairing, use the matching request ID shown by
`sudo docker exec -it -u node "$TASK" openclaw devices list` and approve it
with `sudo docker exec -it -u node "$TASK" openclaw devices approve REQUEST_ID`.
Reconnect in the same browser. Pairing and provider sign-in are separate.

In **Settings > Models**, connect a provider and choose an available model in
the chat picker. See [provider setup](docs/provider-connections.md).

## Optional Models Block

Use this profile to pick local models and ChatGPT subscription models in the
OpenClaw model picker. The default stack remains OpenClaw-only. The profile
needs Microstacks 0.7.0-alpha or later and a Models checkout that includes
the Codex tool adapter (`codex-tools.mjs`). Generate into a new directory:

```sh
node prepare-models.mjs ../personal-assistant-models /path/to/models
sudo stack deploy ../personal-assistant-models 127.0.0.1
```

Keep the deployment private and use the same SSH tunnel on local port `8080`.
On a Mac with Sandbox, generate with `--origin http://127.0.0.1` and deploy to
`127.0.0.1` to open the UI directly on port 80 without an SSH tunnel. Open
`http://127.0.0.1/model-setup` for ChatGPT setup.
For an existing installation, use the same Vector Map name and preserve the
agent volume; do not replace an existing deployment with a different map if
you expect to keep its state. The optional Models state is stored separately
in `personal-assistant-models`; keep it to preserve ChatGPT sign-in.

- **Local:** Models looks for an OpenAI-compatible server on the Microstacks
  edge host at port `11434`. Use `--host-model-port PORT` when generating
  the profile if yours differs. Configure only a local inference server; do
  not point it at a cloud relay. Add `--ollama` to include a local-only Ollama
  block instead of supplying a host server. That block starts with no model
  weights; pull a local, tool-capable model into it explicitly.
- **ChatGPT:** Open [Models setup](http://127.0.0.1:8080/model-setup) and
  approve the device code using your ChatGPT account. No OpenAI API key is
  used by this profile.
- **Pick a model:** Back in OpenClaw, refresh **Settings > Models** after
  installing or connecting a model, then choose a Local, Ollama, or ChatGPT
  model in chat. The profile does not configure any model fallbacks. An
  unavailable local server or expired ChatGPT sign-in fails on that route.

The setup page is for the trusted loopback operator. Only the setup listener
is proxied by Caddy; inference uses the private Models port with a
deployment-generated key. Model tools still run in OpenClaw under its existing
tool policy. For local tool calls, use a model that supports function tools.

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
