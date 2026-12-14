<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/icon/mindwire-flip-dark.gif">
  <img src="design/icon/mindwire-flip-light.gif" width="120" alt="MindWire: turn the m upside down and it is a w, Mind ↔ Wire">
</picture>

# MindWire

**Your page speaks. The agent acts.**

A web page declares what it can do (read data, fill a form, switch views…), and an agent calls it directly with the user's session instead of guessing from pixels. Writes wait for the user's approval.

[Live demo](https://kinka.github.io/mindwire/) · [Chrome Extension](packages/extension/README.md) · [中文](README.md) · [npm](https://www.npmjs.com/package/@kinka/mindwire) · MIT

![MindWire demo: ask, approve, done](design/demo.gif)

Most "AI operates the web" approaches look at screenshots and simulate clicks. MindWire takes the other road: **the page declares what it can do** (a few "page skills"), and an agent calls them directly, with the user's own logged-in session.

- **In the browser, no relay server.** The agent runs in the same browser (side panel, popup or embedded) and talks to the page over `postMessage`. Model requests go straight from the browser to your model gateway; the server only serves static files.
- **Zero capability by default.** No shell, no file system, no arbitrary requests. The agent can only call functions the page registered, so it can never do more than the user can do on that page.
- **Writes need approval.** Every `sideEffect: 'write'` call shows an approval card with what will change; nothing runs unless the user clicks. Writes are also rate-limited (10 per minute by default) and tagged with request headers so your backend can tell agent calls apart.
- **One skill spec, two transports.** The same `skills` array works with MindWire (agent in the browser) and with PageWire (any remote MCP client through a relay).

The [live demo](https://kinka.github.io/mindwire/) runs without an API key: pick "Try the demo (no model needed)" and a scripted model drives the real skill calls, approval card and page updates. Put in your own key to use a real model.

The UI (panel, console, approval cards) speaks English and Chinese and follows the browser language; force one with `?lang=en|zh` or `init({ lang })`. There is an [integration guide in English](https://kinka.github.io/mindwire/guide/en.html); the longer security write-ups are in Chinese for now.

## Why front-end only

Many companies want agents but don't dare to let them loose. Once an agent holds a shell, a file system, a service account or a broad token, it can do more than any business system's permission model was designed for. OWASP calls this [Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/): too much functionality, too many permissions, too much autonomy. In practice it shows up as a security review that never ends: a new service with network egress, credentials to hold, its own permissions and audit trail.

MindWire gives the agent no new capability and no new privilege, so there is little new to review:

- **Capability is capped at what the page registered.** No shell, no files, no arbitrary requests.
- **Privilege is capped at the user.** Skills run with the user's own session and the backend authorizes as usual. There's no service account or long-lived token for the agent, so nothing to leak.
- **Autonomy is capped per write.** Every write is approved by the user, rate-limited in the page, and tagged with `x-mindwire-source: agent` so the backend can narrow permissions or audit.
- **No new server.** No agent service, no relay; the server only serves static files. Egress is the model gateway (plus MCP servers the user adds, which a deployment can lock), so policy lives in one place.
- **Prompt injection stays inside the box.** Injected instructions in page content find no arbitrary-request channel, and anything that changes data needs a click.

The price is a few lines of integration per page, and the agent can only do what the page allows. That is the point.


## Try before shipping code: Chrome Extension

Want to test page skills on an existing internal or public web app before touching its codebase? Use the **[MindWire Chrome Extension](packages/extension/README.md)** (Manifest V3, tab-scoped Side Panel + optional draggable floating button):

- **Zero-code prototyping:** Grant access per site on demand and run standard MindWire skills via Chrome's `userScripts` API, with the same write-approval cards.
- **Built-in Skill Builder Agent:** Inspects live DOM elements, drafts or refines skills, runs read-only actions in a sandbox to self-verify, and hands you clean code to save.
- **Shared skill registries with two-layer audit:** Pull skills on demand from GitHub or self-hosted GitLab registries (see [official examples in `skills/`](skills/README.md)), backed by an instant static security scan plus one-click AI code review before installing.
- **One-click export to production:** Skills running in the extension use the exact same spec as `@kinka/mindwire/page` — export a ready-to-paste `MindWire.init({ ... })` snippet whenever you are ready to ship.

## Quick start

Add one script tag and describe what the page can do:

```html
<script src="https://agents.example.com/mindwire/page-sdk.js"></script>
<script>
  MindWire.init({
    bizId: 'tickets',
    skills: [{
      id: 'tickets', name: 'Tickets', description: 'List and create tickets',
      actions: {
        list: { description: 'List tickets', sideEffect: 'none', handler: (p) => ({ ok: true, data: listTickets(p) }) },
        create: { description: 'Create a ticket', sideEffect: 'write', params: { title: 'required, the title' },
                  handler: (p) => ({ ok: true, outcome: 'committed', data: createTicket(p) }) },
      },
    }],
  });
</script>
```

A ✦ button appears in the corner. Open it and you have an agent that can list and create tickets on this page, asking before every write.

With npm:

```sh
npm i @kinka/mindwire                  # page SDK + agent; for runtime / console also install the peers:
                                       #   @earendil-works/pi-agent-core @earendil-works/pi-ai
npm i @kinka/pagewire                  # browser connector for remote (MCP) agents
npx @kinka/pagewire-relay --port 8010  # the MCP relay (Node ≥ 20)
```

```ts
import { init, addSkills } from '@kinka/mindwire/page';

init({ bizId: 'orders', agentUrl: 'https://agents.example.com/mindwire/', skills: [navSkill] });
// modules register their own skills while mounted (see "Using it with React / Vue" below)
useEffect(() => addSkills([orderDetailSkill, refundSkill], { owner: 'OrderDetail' }), []);
```

## Using it with React / Vue

No adapter package needed: `@kinka/mindwire/page` has no dependencies, and three primitives (`init`, `addSkills`, `setContext`) plus the framework's own lifecycle are enough. The [live demo](https://kinka.github.io/mindwire/demo/) switches between vanilla JS, React and Vue versions of the same page, and "View source" shows the lines each one uses to wire up MindWire (source in [`site/demo/`](packages/mindwire/site/demo/)).

- **Call `init` once at module scope**, not inside a component. Components re-render and React StrictMode runs effects twice; a second `init` returns the existing instance and ignores the skills passed to it. With the npm package there is no `<script src>` to infer the agent from, so pass `agentUrl`.
- **Skills follow components**: `addSkills` on mount, call the returned function on unmount. Change route or close a dialog, and those skills are gone from the model's tools on the next turn.
- **Handlers change state, not the DOM**: "fill in the form" means updating controlled-component / `v-model` data; writing `input.value` gets overwritten on the next render.
- **Writes go through your store / API**, so subscribed components refresh on their own. Skills unrelated to the UI (query, create) go in `init`'s `skills`.
- **SPA route changes are `sideEffect: 'ui'`**: `pushState` keeps the page instance, so no `navigation` + `afterReply` (that's for full-page jumps). Call `page.setContext({ pageKind })` afterwards.
- **SSR**: `init` runs in the browser only. Next.js: a `'use client'` component's `useEffect`; Nuxt: `plugins/mindwire.client.ts`.

One React gotcha: a skill registered once on mount sees the state of that render (stale closure). The demo's `useSkills` forwards each call to the latest render, so handlers can use current state and setters directly:

```tsx
export const page = init({ bizId: 'tickets', agentUrl: 'https://agents.example.com/mindwire/', skills: [ticketsSkill] });

export function useSkills(skills: SkillDefinition[], owner?: string) {
  const latest = useRef(skills);
  useLayoutEffect(() => { latest.current = skills; });               // point at this render's skills
  const shape = skills.map((s) => `${s.id}:${Object.keys(s.actions)}`).join('|');
  useEffect(() => addSkills(forwardTo(latest), { owner }), [shape]); // re-register only when ids / actions change
}
```

Full version in [`site/demo/react/mindwire.ts`](packages/mindwire/site/demo/react/mindwire.ts). Vue refs are always current, so the composable is just `onMounted(() => { off = addSkills(skills, { owner }) })` + `onUnmounted(() => off?.())`.

## How it works

```text
A embed:  agent page ──iframe──▶ business page          page trusts window.parent
B popup:  agent page ──window.open──▶ business page     page trusts window.opener
C panel:  business page ──iframe──▶ agent page (side)   what MindWire.init sets up
```

- Each side only talks to structural peers (parent, opener, its own iframe) **and** checks their origin against an allowlist.
- Before every turn the agent fetches the page's current skill list and exposes each skill as a model tool (`<page>__<skill>` with an `action` enum). Pages with many skills fold them by domain; the agent opens a domain when it needs it.
- The page can attach a short state snapshot (`state: () => ({ route, selected })`) that the model sees at the start of each turn.
- Navigation-type actions return `afterReply`: the SDK delivers the result first, then navigates; the panel reopens on the new page and the agent continues the turn from IndexedDB.

## Packages

| Package / subpath | What it is |
|---|---|
| `@kinka/mindwire/core` | Protocol `mindwire/1`, skill spec, executor, approvals, outcomes. No dependencies. |
| `@kinka/mindwire/page` | Page SDK: `init`, `addSkills`, the floating panel. Also shipped prebuilt as `dist/page-sdk.js` (`window.MindWire`). |
| `@kinka/mindwire/agent` | Connect to pages: `PageHub`, `pageTools`, `defineAgent`. Use this if you already have your own agent. |
| `@kinka/mindwire/runtime` | `AgentRuntime`: direct model calls (Anthropic Messages, OpenAI Responses, Chat Completions), persisted sessions, resume across navigation, retries, context trimming. |
| `@kinka/mindwire/chat` | `ChatPanel`: settings and onboarding, approval cards, history, usage meter. |
| `@kinka/mindwire/console` | A ready-made agent page (console / side panel) with plugins. |
| `@kinka/mindwire/site` | The demo site pieces: home entry, the "how it works" animation, the scripted demo model. |
| `@kinka/mindwire/build` | `build` (SDK + console) and `buildSite` (console + guide + tickets demo + security docs; `static: true` for GitHub Pages). |
| `mindwire-serve` (bin) | Static server for deployments, with CSP headers and `config.js`. |
| `@kinka/pagewire`, `@kinka/pagewire-relay` | Same skills for remote agents: browser connector + MCP relay (pairing code, discovery, host binding). |

## Your own deployment

A deployment can host several agents (`?agent=<id>`). They share the runtime and differ in prompt, extra tools and which business pages they connect to:

```ts
import { defineAgent } from '@kinka/mindwire/agent';
import { startConsole } from '@kinka/mindwire/console';

defineAgent({ id: 'crm', name: 'CRM assistant', bizIds: ['crm'], systemPrompt: () => 'You are the CRM assistant…' });
startConsole(window.MINDWIRE_CONFIG);
```

```ts
import { buildSite } from '@kinka/mindwire/build';
await buildSite({ outdir: './dist', consoleEntry: './src/main.ts' });
```

```sh
mindwire-serve --public-origin https://agents.example.com --base /mindwire \
  --dist ./dist/www --mount /demo/=./dist/demo --mount /guide/=./dist/guide \
  --allow-origin https://crm.example.com --llm-url https://gateway.example.com/ --lock llm,mcp
```

`mindwire-serve` sends a CSP by default (own scripts only, embedding limited to allowed pages, images limited to the site, optional `--allow-connect` egress allowlist), probes at startup whether the browser's same-origin policy was turned off, and can lock the model endpoint and the MCP server list (`--lock llm,mcp`).

`buildSite({ static: true })` produces a plain static site for hosts like GitHub Pages (that is how the live demo is published). Static hosts cannot send a CSP, and GitHub Pages adds `Access-Control-Allow-Origin: *` to every file, which defeats the browser security probe, so the static build turns the probe off. Use it for demos; use `mindwire-serve` for real business pages.

## Security model

- The agent only gets the skills the page registered, running with the user's own session; the backend authorizes as usual.
- Writes are approved one by one in the agent's window (fail-closed: no acknowledgement within 3 s means no execution), rate-limited, and carry `x-mindwire-source: agent` so the backend can narrow permissions or audit.
- Page results are written with `textContent`; model text is never turned into HTML.
- Browser-side controls protect the user against third parties (malicious sites, injected scripts, prompt injection). They cannot stop a user who modifies their own browser. Controls that must hold against the user (allowed models, sensitive data, audit) belong on the server: model gateway, MCP proxy, network egress.
- Main residual risk: an authorized business page that is itself compromised by XSS can feed the agent false data.

Longer write-ups (in Chinese) live in [`packages/mindwire/site/security/`](packages/mindwire/site/security/): architecture and trust boundaries, a comparison with desktop agents (WorkBuddy), and a security Q&A with the governance roadmap.

## Related

- **CopilotKit** is the best-known open-source framework for in-app copilots, with frontend tools, shared state, human-in-the-loop and generative UI. The two differ in where the agent lives and who owns it:
  - CopilotKit's agent runs behind a server-side runtime (`CopilotRuntime`, model keys on your server), and each app embeds its own copilot through framework components (React first). It is a good fit when the agent is part of one product and you want rich generative UI.
  - MindWire's agent runs in the browser and talks to pages over `postMessage`: no runtime to deploy, the server only serves static files. A page integrates with one script tag and no framework, and one agent can work across several business pages on different origins, each of which decides which agents may connect. Every write is approved per call and rate-limited inside the page. Pages are reachable from remote MCP clients through PageWire.
- **Browser-built-in assistants** (the browser inside the ChatGPT desktop app, Gemini in Chrome and the like) are agents the user brings: the model and the data sit with the assistant's vendor, and the company has no say in which model runs or how writes are confirmed. MindWire is the company's own agent: models go through the company's gateway, every write is approved inside the page, and agent requests are tagged for backend audit.
- **Computer use / browser automation** agents work on any site without integration; MindWire needs a few lines in the page, in exchange for calls that are fast, exact and scoped to what the page allows.
- **WebMCP** (`document.modelContext`, a W3C Community Group draft in origin trials in Chrome and Edge) sits at a different layer: it defines how a page hands tools to an agent in the browser, and ships no agent of its own. Its counterpart here is the skill spec plus PageWire. Browser-built-in agents and extensions call WebMCP tools directly, and bridges such as MCP-B (an extension plus a local relay) bring them to desktop MCP clients. PageWire differs only in deployment: no extension, a relay that can live inside the company network so remote or platform-hosted agents can connect, and explicit pairing and write approval. Skill tool descriptions already follow WebMCP's fields; once the spec settles, PageWire is meant to forward tools that pages register through WebMCP.

## Develop

```sh
bun install
bun run dev        # agent http://localhost:5180/, business page http://localhost:5181/ (two origins)
bun run site       # the whole site http://127.0.0.1:5190/: console + /demo/ + /guide/
bun test && bun run typecheck && bun run build
```

## License

MIT
