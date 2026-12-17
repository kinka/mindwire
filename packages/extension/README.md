# MindWire Chrome Extension

在业务代码正式上线之前，直接通过 Chrome 插件为任意网页注入、自动生成和共享 **MindWire 页面技能**，让 AI 智能体安全地读取和操作页面；验证满意后，一键导出与正式 SDK 100% 同构的接入代码。

## 核心能力

- **默认侧边栏 + 可选可拖动悬浮球**：点击插件图标打开 Chrome Side Panel（切页不断连）；也可在「设置」中开启页面悬浮球（支持拖到视口任意位置）。
- **零改造成本迁移上线**：插件里运行的技能就是标准 MindWire `Skill`（支持只读动作、带审批卡片的写操作与实时 `state()`），点击「导出业务接入代码」即可直接粘进业务项目上线。
- **看得见智能体能做什么**：对话页顶部的「可用工具」和技能卡片会列出当前页面实际加载到的动作、参数，以及是读取、跳转还是需确认的写入；加载失败会显示原因。点一下动作即可填入输入框。
- **一点就能用起来**：技能可以自带「使用场景」（`scenes: [{ label, prompt }]`），用户在对话里点一下就开始；含 `【待填内容】` 的场景会先填进输入框。AI 生成技能时会自动写好，旧技能可在工作台里一键补上。
- **长任务自动等待、自动继续**：播放、导出、批处理这类任务启动后，智能体登记「等什么」就结束本轮，等待期间不消耗 token；收到技能的完成通知（`ctx.notify`）、定时检查的条件满足、或到了设定时间，会话自动唤醒接着做。输入框上方可以看到在等什么，随时立即继续或取消。需要侧边栏保持打开。
- **AI 一键生成页面技能**：采集当前页面的精简 DOM 结构（自动屏蔽密码等敏感输入），调用你已配置的模型生成可立即试跑的技能代码。
- **越改越稳，不会改坏旧功能**：AI 修改技能时只做局部改动；提交前自动和旧版对比，动作丢失、结果变差会被退回，受影响的读取动作会在当前页面新旧各跑一遍。没法自动验证的改动会明确提示你实际用一次。用过且成功的动作标记为「已验证」，每次保存都留有历史版本，可随时恢复。
- **工作台可以单独选模型**：生成和修改技能用的模型默认跟随对话，也可以只换模型，或者接口、Key、模型都单独设置，不影响对话。
- **技能工作台**：在独立窗口里编辑技能，带语法高亮、错误提示和改动对比；动作、参数和说明随代码实时更新，AI 修改时也能边改边看。读取和界面操作类动作可直接填参数，在业务页面上试跑。
- **一键发布技能**：在工作台或技能卡片上点「发布」，先检查密钥、内部地址和高风险代码，再让你核对要公开的内容，然后自动 fork、提交并创建 PR；之前的 PR 还没合并时会在上面追加提交。支持 GitHub（提 PR）、GitLab（含自建，提 MR）和 Gitee 企业版（提 PR，用浏览器登录状态，不需要 Token）；其他代码平台会备好改好的文件，由你自己提交。GitHub 和 GitLab 需要对应平台的 Token，只发给该平台，默认关闭浏览器后清除。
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
4. 切换到 **页面技能**，点击 **AI 生成当前页技能** 打开技能工作台 → 开始生成 → 试跑动作、审阅代码 → **保存并注入**。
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
