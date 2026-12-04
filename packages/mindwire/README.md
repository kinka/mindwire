# @kinka/mindwire

Browser-native page skills for AI agents. A business page exposes skills with one script tag; an agent running in the same browser calls them over `postMessage`. No relay server.

- `@kinka/mindwire/core` — protocol `mindwire/1`, skill spec, executor, approvals, outcomes (zero deps)
- `@kinka/mindwire/page` — page SDK (`init`, `exposePage`, floating panel); `dist/page-sdk.js` for plain `<script>`
- `@kinka/mindwire/agent` — `PageHub`, `pageTools`, `defineAgent`
- `@kinka/mindwire/runtime` — `AgentRuntime`: direct model calls, persisted sessions, resume across navigation, steering, retries, context trimming and compaction (peer: `@earendil-works/pi-agent-core`, `pi-ai`)
- `@kinka/mindwire/chat` — `ChatPanel`, a generic chat UI on `AgentRuntime` (settings and onboarding, approvals, history, usage meter); `ICONS` line icons for host buttons (`class="mw-icon"` + `data-tip` tooltip)
- `@kinka/mindwire/console` — ready-made agent page built on `chat`, with plugins; deployment-suggested model endpoint, optional login (cookie) auth; remote MCP servers (Streamable HTTP) configured in settings, with per-server headers and call approval (`McpClient` / `McpHub` in `runtime`, `mcpSection` in `chat`)
- `mindwire-serve` — static server for a deployment: CSP headers, optional connect allowlist, deployment-locked model endpoint and MCP servers (`--lock llm,mcp`), and a startup probe that refuses to run when the browser's same-origin policy is disabled
- Write skills: per-call approval, a per-page write rate limit (`writeLimit`), and `ctx.headers` so business backends can tell agent-initiated requests apart

Docs (Chinese): https://github.com/kinka/mindwire
