<!-- Copyright 2026 Infranet Technologies, PBC; Author: Ashish Thakwani -->

# Provider Connections in OpenClaw

OpenClaw opens directly at the deployment URL. In **Settings > Models >
Add account**, choose **OpenAI** and the **Codex** sign-in option. OpenClaw
handles the sign-in and token refresh directly. No API key or paid fallback
is configured by this stack.

- Select a model in Chat or New Session. This changes that chat, not the
  agent's default for other sessions.
- Keep the agent volume across redeployments. It stores native provider
  sign-ins and Gateway configuration. Accounts connected only through the
  old Models setup need to be connected once in OpenClaw.

The Gateway uses a persistent local token and browser pairing. Access the
dashboard on loopback as described in the [stack guide](../STACK.md).
Do not expose the dashboard or put the token in a URL.

Web search uses OpenClaw's [native search settings](https://docs.openclaw.ai/tools/web).
No search backend, workflow runner, or MCP server is required for provider
sign-in or ordinary chat.
