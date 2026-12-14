# MindWire Chrome Extension

在业务代码正式上线之前，直接通过 Chrome 插件为任意网页注入、自动生成和共享 **MindWire 页面技能**，让 AI 智能体安全地读取和操作页面；验证满意后，一键导出与正式 SDK 100% 同构的接入代码。

## 核心能力

- **默认侧边栏 + 可选可拖动悬浮球**：点击插件图标打开 Chrome Side Panel（切页不断连）；也可在「设置」中开启页面悬浮球（支持拖到视口任意位置）。
- **零改造成本迁移上线**：插件里运行的技能就是标准 MindWire `Skill`（支持只读动作、带审批卡片的写操作与实时 `state()`），点击「导出业务接入代码」即可直接粘进业务项目上线。
- **AI 一键生成页面技能**：采集当前页面的精简 DOM 结构（自动屏蔽密码等敏感输入），调用你已配置的模型生成可立即试跑的技能代码。
- **GitHub 共享技能市场**：订阅任意 GitHub 技能库（如 `owner/repo@main` 或 Raw HTTPS URL），按需拉取列表，**审查源码并确认后**再安装启用。

---

## 安装方式

### 方式一：Chrome Web Store（上架后推荐）
上架后直接从 Chrome 应用商店一键安装，并按提示开启「允许用户脚本」即可。

### 方式二：一键脚本自动下载安装（macOS / Linux，未上架阶段）
```bash
curl -fsSL https://raw.githubusercontent.com/kinka/mindwire/main/packages/extension/scripts/install.sh | bash
```
脚本会自动从 GitHub Releases 下载最新预构建包、解压到 `~/.mindwire-extension/dist`，并自动打开 `chrome://extensions` 与目标目录。

### 方式三：本地从源码构建并加载
```bash
# 在 mindwire 仓库根目录
bun install
cd packages/extension
bun run build
# 如需生成上架/分发用 zip：
bun run pack
```

然后在 Chrome 中完成 3 步：
1. 地址栏输入 `chrome://extensions` 并回车。
2. 打开右上角 **开发者模式**，点击 **加载已解压的扩展程序**，选择 `packages/extension/dist`（或 `~/.mindwire-extension/dist`）。
3. 点击该扩展卡片上的 **详情**，开启 **允许用户脚本**（Chrome 138+；Chrome 138 以下保持开发者模式开启即可）。

---

## 首次使用（3 分钟跑通）

1. 点击浏览器工具栏的 **MindWire** 图标打开侧边栏。
2. 在「对话」右上角点击设置图标，填写你的模型接口与 API Key（仅保存在本地浏览器）。
3. 打开任意目标业务页，点击顶部 **启用当前站点** 完成按需授权。
4. 切换到 **页面技能**，点击 **AI 生成当前页技能** → 审阅生成的代码 → **保存并注入**。
5. 切回 **对话**，直接让智能体读取页面信息或执行操作（写操作会自动弹出审批卡片）。
6. 体验满意后，在技能卡片点击 **导出上线代码**，直接复制到业务仓库上线。

---

## 共享技能仓库规范（GitHub）

任何人都可以建一个 GitHub 仓库来共享页面技能，只需包含一个 `registry.json` 与对应的技能文件：

```text
my-mindwire-skills/
├── registry.json
└── skills/
    └── github-pr/
        └── skill.js
```

`registry.json` 示例：
```json
{
  "name": "Team MindWire Skills",
  "description": "团队共享的业务页面技能库",
  "skills": [
    {
      "id": "github-pr-helper",
      "name": "GitHub PR 助手",
      "description": "读取 PR 标题、变更文件列表与评论摘要",
      "matches": ["https://github.com/*/*/pull/*"],
      "version": "1.0.0",
      "entry": "skills/github-pr/skill.js",
      "world": "USER_SCRIPT",
      "author": "kinka"
    }
  ]
}
```

在插件的 **共享市场** 中输入 `owner/repo@main`、内部 GitLab 仓库地址（如 `https://gitlab.company.com/team/mindwire-skills/-/tree/master`）或完整 `https://.../registry.json`，按需授权域名后点击 **拉取列表**，审查源码即可一键安装（私有库留空 Token 默认复用浏览器登录态，也可填写 Private Token 走 GitLab API v4）。
