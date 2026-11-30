# @kinka/mindwire

Browser-native page skills for AI agents. A business page exposes skills with one script tag; an agent running in the same browser calls them over `postMessage`. No relay server.

- `@kinka/mindwire/core` — protocol `mindwire/1`, skill spec, executor, approvals, outcomes (zero deps)
- `@kinka/mindwire/page` — page SDK (`init`, `exposePage`, floating panel); `dist/page-sdk.js` for plain `<script>`
- `@kinka/mindwire/agent` — `PageHub`, `pageTools`, `defineAgent`
- `@kinka/mindwire/runtime` — `AgentRuntime` (peer: `@earendil-works/pi-agent-core`, `pi-ai`)
- `@kinka/mindwire/console` — ready-made agent page with plugins
- `mindwire-serve` — static server for a deployment

Docs (Chinese): https://github.com/kinka/mindwire
