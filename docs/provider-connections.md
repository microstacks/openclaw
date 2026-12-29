<!-- Copyright 2026 Infranet Technologies, PBC; Author: Ashish Thakwani -->

# Provider Connections in OpenClaw

The router checks Models before opening OpenClaw. Use
`/model-setup` on the deployment's browser URL to connect ChatGPT or run a local
OpenAI-compatible inference server on the edge host at port `11434`.
There is no metered API fallback.

- Select a model in Chat or New Session. This changes that chat, not the
  agent's default for other sessions.
- Keep the Models and agent volumes across redeployments. Models stores
  its own provider session; the agent stores the Gateway configuration.

The Gateway uses a persistent local token and browser pairing. Access the
dashboard on loopback as described in the [stack guide](../STACK.md).
Do not expose the dashboard or put the token in a URL.

Web search uses OpenClaw's [native search settings](https://docs.openclaw.ai/tools/web).
No search backend, workflow runner, or MCP server is required for provider
sign-in or ordinary chat.
