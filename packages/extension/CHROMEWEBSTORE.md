# Chrome Web Store Listing — MindWire — Page Skills for AI Agents

> Last Updated: 2026-12-14

## Store Listing

**Extension Name** [REQUIRED]
MindWire — Page Skills for AI Agents

**Short Description** [REQUIRED]
Attach, generate, and share page skills on any website so AI agents can read and act on pages safely with your approval.

**Detailed Description** [REQUIRED]
MindWire turns any web page into structured, human-approved skills for AI agents — right in your browser, before you ever ship a line of code to production.

Key Features:
Side Panel AI Assistant: Chat with an AI agent alongside any web page without losing context as you navigate.
Optional Draggable Floating Button: Enable a compact floating launcher on authorized sites and drag it anywhere on screen.
One-Click AI Skill Generator: Analyze the current page's layout to draft ready-to-run page skills in seconds, then refine and test immediately.
Human-in-the-Loop Safety: Read actions run seamlessly while write actions always present a clear approval card before making changes.
Community & Team Skill Sharing: Subscribe to GitHub skill repositories, review the full source code before installing, and keep skills updated on demand.
Export to Production: Once a page skill works the way you want, export it as a ready-to-paste snippet for your web app.

How to Use:
1. Click the MindWire toolbar icon to open the side panel.
2. Configure your preferred AI model endpoint and API key in Settings.
3. Click "Enable this site" on any page you want to work with.
4. Generate a page skill with AI, write your own, or install one from a GitHub skill repository after reviewing its code.
5. Chat with the agent in the side panel to query or act on the page.

Privacy First:
All skills, conversation history, and API keys stay locally in your browser. MindWire only accesses websites you explicitly authorize and never collects analytics or transmits data to MindWire servers.

Support & Source Code:
https://github.com/kinka/mindwire

**Category** [REQUIRED]
Developer Tools

**Single Purpose** [REQUIRED]
Let users create, install, and run browser-native page skills so an AI assistant in the side panel can inspect and interact with authorized web pages under user approval.

**Primary Language** [REQUIRED]
English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-1-welcome.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-2-skills.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-3-market.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 PNG | ✅ Ready | `store-assets/promo-small.png` |

### Screenshot Notes
- Screenshot 1: First-run onboarding guide with live User Scripts status check and quick-start steps.
- Screenshot 2: "Page Skills" tab showing the Skill Builder Agent, active page skill, and export-to-production workflow.
- Screenshot 3: "Shared Market" tab showing GitHub registry listing with instant static security scan and AI code audit before installation.

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `sidePanel` | permissions | Displays the MindWire AI assistant and skill manager in Chrome's native side panel alongside web pages. |
| `storage` | permissions | Stores user-created and user-installed page skills, repository sources, and preferences locally on the device. |
| `tabs` | permissions | Reads the active tab's URL and title to match installed page skills to the current page and show connection status. |
| `scripting` | permissions | Injects the lightweight page bridge and optional floating button only into websites the user has explicitly authorized. |
| `userScripts` | permissions | Runs user-authored, AI-generated, or user-reviewed page skills in isolated execution worlds on sites the user enables, similar to a userscript manager. |
| `https://raw.githubusercontent.com/*` | host_permissions | Fetches `registry.json` indexes and skill source files when the user clicks "Fetch list" or "Review & Install" in the Shared Market. |
| `https://api.github.com/*` | host_permissions | Supports resolving GitHub skill repository metadata when requested by the user. |
| `<all_urls>` | optional_host_permissions | Requested per-origin only when the user clicks "Enable this site" so MindWire can work on arbitrary internal or public web apps without blanket access. |

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** Yes (only processed locally or sent directly to user-configured AI endpoints upon explicit user action; never collected by the developer).

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | — | No |
| Health info | No | No | — | No |
| Financial info | No | No | — | No |
| Authentication info | No (API key stored locally only) | Sent only to user's own chosen LLM endpoint | Authenticate user's own LLM requests | No |
| Personal communications | No | No | — | No |
| Location | No | No | — | No |
| Web history | No | No | — | No |
| User activity | No | No | — | No |
| Website content | Only when user invokes a skill or clicks "Generate skill" | Sent only to user's own chosen LLM endpoint | Answer user prompts and draft page skills | No |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
https://github.com/kinka/mindwire/blob/main/packages/extension/PRIVACY.md

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name** [REQUIRED]
kinka

**Contact Email** [REQUIRED]
kinkabrain@gmail.com

**Support URL / Email** [RECOMMENDED]
https://github.com/kinka/mindwire/issues

**Homepage URL** [RECOMMENDED]
https://github.com/kinka/mindwire

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 0.1.0 | 2026-12-14 | Initial MV3 release: Tab-scoped Side Panel assistant, optional draggable FAB, Skill Builder Agent with DOM inspection & sandbox testing, GitHub/GitLab skill registries with static + AI security audit, onboarding welcome page, and production code export. | Ready for Submission |
