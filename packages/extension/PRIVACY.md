# Privacy Policy — MindWire Chrome Extension

Last Updated: 2026-12-17

MindWire is a local-first browser extension designed to let users attach, generate, and share page skills for AI agents directly in the browser.

## What Data the Extension Stores Locally
All extension data is stored locally in your browser (`chrome.storage.local` and `localStorage`):
- Page skills you create, generate, or install from repositories you explicitly choose
- Repository sources you add (e.g., GitHub repository specs)
- Your extension preferences (such as whether to display the floating launcher button)
- Your AI model endpoint configuration and API key (if you choose to remember it)
- Local conversation history
- GitHub or GitLab tokens, only if you connect them to publish skills (kept in memory until the browser closes, unless you choose to remember them; each is sent only to its own server)

MindWire does **not** operate a telemetry server, does **not** collect analytics, and does **not** sell or share user data with third parties.

## Network Requests Made by the Extension
Network requests only happen when you explicitly initiate an action:
1. **AI Model Requests**: When you send a chat message or click "Generate skill for this page", the extension sends your prompt (and, when generating a skill, a sanitized page structure snapshot that omits password and token input values) directly from your browser to the AI model endpoint you configured.
2. **Skill Repository Fetches**: When you click "Fetch list" or "Review & Install" in the Shared Market tab, the extension fetches `registry.json` and skill files directly from the GitHub or HTTPS repository URLs you configured.

3. **Publishing a Skill**: When you click "Create PR" / "Create MR" in the publish dialog, the extension sends the skill's code and metadata shown in that dialog to the repository you selected (GitHub, or a GitLab / Gitee Enterprise server you added), using the token you provided for it (for Gitee Enterprise, your existing browser sign-in), to create a fork (if needed), a branch, and a pull or merge request. Before that, the dialog only reads the target repository and your username.

## Page Access & Permissions
- The extension does not access any business website until you explicitly grant permission for that site via the "Enable this site" button.
- You can revoke site access at any time in the Settings tab or Chrome's extension details page.
- Write actions defined in page skills require your explicit approval in the confirmation card before running.

## Contact
For privacy questions or issues, please open an issue at https://github.com/kinka/mindwire/issues.
