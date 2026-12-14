# MindWire Shared Page Skills

Official example skills for the [MindWire Chrome Extension](../packages/extension/README.md).

## Use in the MindWire Extension
1. Open the MindWire side panel and switch to **Shared Market** (`共享市场`).
2. The default repository already points to:
   ```text
   https://raw.githubusercontent.com/kinka/mindwire/main/skills/registry.json
   ```
3. Click **Fetch list** (`拉取列表`), review the source code of any skill (such as **Hacker News Reader**), and click **Install**.
4. Open `https://news.ycombinator.com/newest`, click **Enable this site**, and chat with your agent to summarize, filter, or navigate stories.

## Included Skills
- [`hn-newest/skill.js`](./hn-newest/skill.js) — Hacker News Reader (`https://news.ycombinator.com/*`): list stories, filter by keyword/domain/points, open articles or comments, and paginate.
