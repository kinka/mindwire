<picture>
  <source media="(prefers-color-scheme: dark)" srcset="design/icon/mindwire-flip-dark.gif">
  <img src="design/icon/mindwire-flip-light.gif" width="120" alt="MindWire：m 倒过来就是 w，Mind ↔ Wire">
</picture>

# MindWire

**页面开口，智能体动手。**

网页声明自己能做什么（查数据、填表单、切页面……），智能体在用户的登录态里直接调用，不用看着屏幕去猜；写操作由用户确认。

[在线 Demo](https://kinka.github.io/mindwire/) · [Chrome 插件](packages/extension/README.md) · [English](README.en.md) · [npm](https://www.npmjs.com/package/@kinka/mindwire) · MIT

![MindWire 演示：提问、审批、完成](design/demo.gif)

在线 Demo 不用 Key 也能体验：选「先看演示（不连模型）」，由预设脚本代替模型，技能调用、审批卡、页面联动都是真的；填自己的 Key 就换成真实模型。

业务页声明几个「页面技能」，智能体就能读页面上的数据、在页面上办事，用的是用户在那个页面的登录态。同一套技能规范有两条传输：

- **MindWire**：智能体也在浏览器里（面板、弹窗、嵌入），只走 `postMessage`，没有中继服务；模型请求由浏览器直连网关，服务端只发静态文件。
- **PageWire**：智能体在远端（任意 MCP 客户端），页面经 MCP 中继接入，支持配对码、发现、宿主绑定三种路由。

```html
<script src="https://agents.example.com/mindwire/page-sdk.js"></script>
<script>
  MindWire.init({
    bizId: 'tickets',
    skills: [{
      id: 'tickets', name: '工单', description: '查询、新建工单',
      actions: {
        list: { description: '列出工单', sideEffect: 'none', handler: (p) => ({ ok: true, data: listTickets(p) }) },
        create: { description: '新建工单', sideEffect: 'write', params: { title: '必填，标题' },
                  handler: (p) => ({ ok: true, outcome: 'committed', data: createTicket(p) }) },
      },
    }],
  });
</script>
```

页面右下角出现一个 ✦，点开就是智能体面板。写操作会先在面板里弹审批卡，用户确认了才执行。

## 为什么做成纯前端

很多公司不是不想用智能体，而是不敢放开。智能体一旦拿到 shell、文件系统、服务账号或宽权限令牌，它能做的事就超出了任何一个业务系统原本的权限设计。OWASP 把这类风险叫作「过度代理」（[Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)），根源是功能太多、权限太大、自主性太强。工信部 NVDB 针对 OpenClaw 类开源智能体的[风险防范建议](https://news.cctv.com/2026/03/11/ARTIU9NPnXcPCDiU9cOfqTlD260311.shtml)，也要求最小化授权、高危操作人工审批、保留完整日志。落到部署上，就是安全评审很难过：新服务要开网络出口、要持有凭证、要单独设计权限和审计。

MindWire 不给智能体新增任何能力和权限，所以也几乎没有新东西需要评审：

- **能力上限是页面注册的函数**：没有 shell、文件系统，也不能任意发请求，能调用的只有业务页自己声明的技能。
- **权限上限是用户本人**：技能用用户在这个页面的登录态执行，后端照常鉴权。不用给智能体发服务账号或长期令牌，也就没有凭证可以被套出来。
- **自主性上限是每一次写操作**：写操作逐条弹审批卡，用户点了才执行，并在页面内限流。请求带 `x-mindwire-source: agent`，后端可以对智能体单独收窄权限、做审计。
- **不新增服务端**：没有智能体服务，也没有中继，服务端只发静态文件。对外的出口只有模型网关和用户自己添加的 MCP 服务器（部署方可以锁定列表），管控集中在网关上做：允许哪些模型、内容审计、出口限制。
- **提示注入也翻不出边界**：页面内容里就算藏了恶意指令，智能体也没有任意发请求的通道；真正能改数据的写操作，都要用户确认。

代价是业务页要写几行接入代码，智能体也只能做页面允许的事，而这正是想要的边界。信任边界的详细分析见[安全文档](packages/mindwire/site/security/)。

## 不想先改业务代码？用 Chrome 插件先体验

想在业务代码上线前先验证页面技能效果，可以直接用配套的 **[MindWire Chrome 插件](packages/extension/README.md)**（Manifest V3，原生 Side Panel + 可选可拖动悬浮球）：

- **零代码试跑**：按站点按需授权，通过 Chrome 官方 `userScripts` 在隔离环境运行标准 MindWire 技能；写操作照样弹出审批卡。
- **AI 技能构建智能体**：内置多轮构建智能体，能自己探查当前页 DOM、编写技能、沙箱试跑只读动作并自动修正，生成后可继续用自然语言迭代修改。
- **共享技能市场 + 双层安全审查**：支持订阅公开 GitHub 或内部 GitLab 技能仓库（[示例库 `skills/`](skills/README.md)）；安装前自动做静态安全扫描，并支持一键 AI 深度安全审查。
- **一键导出上线**：插件里运行的技能与 `@kinka/mindwire/page` 100% 同构，体验满意后一键导出 `MindWire.init({ ... })` 代码即可直接放进业务项目上线。

详见 [插件安装与使用指引](packages/extension/README.md)（支持一键下载脚本手动加载，也已备妥 [Chrome Web Store 上架清单](packages/extension/CHROMEWEBSTORE.md)）。

## 仓库结构

```text
packages/mindwire/        @kinka/mindwire：技能规范（core）、页面 SDK、浏览器智能体运行时、对话面板与控制台
packages/extension/       MindWire Chrome 插件（MV3）：Side Panel 智能体、技能构建智能体、共享市场与安全审查
packages/pagewire/        @kinka/pagewire：浏览器 connector，把页面技能接到 MCP 中继
packages/pagewire-relay/  @kinka/pagewire-relay：MCP 中继服务（独立运行：pagewire-relay --port 8010）
skills/                   官方共享页面技能示例库（registry.json + Hacker News 示例，供 Chrome 插件直接拉取）
packages/mindwire/site/   站点：首页入口、接入指南、工单 Demo、安全说明（随 npm 包发布，buildSite 构建）
examples/tickets/         本地两 origin 的 dev 服务（工单台源文件在 site/demo/；react/、vue/ 是同一页面的框架写法，不随 npm 包发布）
```

`@kinka/mindwire` 按子路径分层，每层都能单独用：

| 子路径 | 内容 | 依赖 |
|---|---|---|
| `@kinka/mindwire/core` | 协议 `mindwire/1`、技能规范、执行器、审批、outcome | 无 |
| `@kinka/mindwire/page` | 业务页 SDK：`init`、`exposePage`、浮层面板；另有打好的 `dist/page-sdk.js` | 无 |
| `@kinka/mindwire/agent` | 连页面：`PageHub`、`pageTools`（技能 → 模型工具）、`defineAgent` | pi 的类型 |
| `@kinka/mindwire/runtime` | 智能体运行时 `AgentRuntime`：模型直连（Anthropic Messages / OpenAI Responses / Chat Completions，或经宿主同源转发）、会话持久化（存储可替换）、跳转续跑、运行中补充消息、失败重试、上下文精简与整理摘要、输出超限止损、下一步按钮 | `@earendil-works/pi-agent-core`、`pi-ai`（peer） |
| `@kinka/mindwire/chat` | 通用对话面板 `ChatPanel`（接在 AgentRuntime 上）：模型设置与首次引导、审批卡、历史、用量条，宿主用选项、钩子和插槽扩展；`ICONS` 是面板同款线性图标，宿主按钮用 `class="mw-icon"` + `data-tip` 得到同款提示气泡（`mw-icon-sm` 小号，`mw-tip-up` / `mw-tip-start` 调气泡方向） | 同上 |
| `@kinka/mindwire/console` | 现成的智能体页面（控制台 / 浮层面板），基于 `chat`，支持插件 | 同上 |
| `@kinka/mindwire/build` | 构建 `page-sdk.js`、`console.js`、`console.html`；`buildSite` 构建整个站点 | Bun |
| `@kinka/mindwire/site` | 站点首页入口 `mountEntry`（接入指南、工单 Demo、安全说明链接）、演示动画 `mountFlow`、演示模式的脚本模型 `scriptedStream` | `pi-ai`（peer，只有脚本模型用） |
| `mindwire-serve`（bin） | 部署用的静态服务 | Bun |

```sh
bun install
bun run dev          # 智能体 http://localhost:5180/   page SDK http://localhost:5180/page-sdk.js
                     # 业务页 http://localhost:5181/（只加载一行 page-sdk.js）
                     # 用 http://127.0.0.1:5181/ 打开时，面板是真正的跨站 iframe
bun run site         # 整个站点 http://127.0.0.1:5190/：控制台 + /demo/ 工单 Demo + /guide/ 接入指南
bun test && bun run typecheck && bun run build
```

安装：

```sh
npm i @kinka/mindwire                         # 页面 SDK + 智能体；用 runtime / console 时再装 peer：@earendil-works/pi-agent-core @earendil-works/pi-ai
npm i @kinka/pagewire                         # 浏览器 connector（给远端智能体用）
npx @kinka/pagewire-relay --port 8010         # MCP 中继（Node ≥ 20）
```

包里是编译好的 ESM + `.d.ts`。不打包的页面直接用 `@kinka/mindwire/page-sdk.js`（IIFE，`window.MindWire`）或 `@kinka/pagewire/browser`（UMD，`window.PageWire`）。`mindwire-serve` 和 `@kinka/mindwire/build` 需要 Bun。

## 业务页：`MindWire.init`

`init` 一次做完这些事：

- **挂协议**：页面技能对智能体可见。写操作的审批卡发回发起调用的智能体窗口，3 秒内没有 ack 就不执行（fail-closed）。
- **挂浮层**：悬浮按钮 + 面板，面板里是 `page-sdk.js` 所在那个 MindWire 部署的智能体。iframe 第一次展开才创建，收起只隐藏、不销毁；样式在 closed shadow DOM 里。
- **找智能体**：智能体地址和允许的 origin 默认取脚本自己的地址。用 `agentUrl` / `allowOrigins` / `agent`（也可以写在脚本的 `data-agent` 上）覆盖。
- **跨页续跑**：
  - 用户开着面板整页跳转，新页面自动重新展开面板，智能体从 IndexedDB 接上会话、继续上一轮。
  - 跳转类 action 返回 `afterReply`：SDK 先把回执送到智能体，再收起面板、执行跳转。
  - 用户在面板里点「收起」或点悬浮按钮关闭后，换页不再自动展开。
- **会话绑定**：传了 `pageId`（事项 key、文档 id）就按 `(bizId, pageId)` 绑定会话，跨标签页也是同一个；不传就按标签页接续。
- **面板位置和大小**：默认停靠在一侧，拖内侧边缘调宽度（默认宽度 `panel.width`）。拖标题栏可以把面板拖出来自由浮动，这时左右下三边和两个下角都能拉；拖回侧边重新停靠，双击标题栏或边缘恢复默认。位置大小记在 localStorage。标题栏在智能体的 iframe 里，按下后智能体捕获指针、把移动（屏幕坐标）逐次发给页面，由页面移动面板。
- **返回的句柄**：`open / close / toggle / fillInput / sendInput / setContext({ pageId }) / setTheme / setScenes / addSkills / removeSkills / skills / onState / destroy`。

### 写操作的约束：审批、频率上限、后端可识别

页面把什么做成技能，智能体就只能做什么：它拿不到用户的全部权限，只拿到业务页登记的这些动作。写类技能还有三道约束：

- **逐次审批**：`sideEffect: 'write'` 每次执行前都弹审批卡，用户点了才执行；拒绝或超时后告诉模型不要换路重试。
- **频率上限**：`init({ writeLimit: { max, windowMs } })`，默认 1 分钟 10 次写操作，超了直接拒绝（不进审批），并让模型停下来向用户说明进度；`false` 关闭。在页面里计数，智能体改不了。审批卡管住「每一次」，这个管住「一通连续调用」。
- **后端可识别**：handler 的 `ctx.headers` 是要随业务请求发出的请求头：`x-mindwire-source: agent`、`x-mindwire-call: <调用 id>`、`x-mindwire-confirmed: yes|no`。写成 `fetch(url, { headers: { ...ctx.headers } })`，后端就能给智能体发起的请求单独限权、限流、记审计，用调用 id 和智能体侧的会话记录对上。

设计技能时的几条规则：

1. 不做批量删除、批量修改类技能；需要批量时一次只处理一条，或给出明确的单次上限。
2. 敏感字段（证件号、手机号、账户、金额明细……）在技能里就不返回，或返回前脱敏：模型看到的内容会发往模型接口。
3. 写类技能的 `confirm` 写清对象和后果（改哪一条、从什么改成什么），不要只写「确认执行」。
4. 只暴露这个页面上用户本来就会做的操作；跨系统、管理类的能力不做成技能。
5. 后端按 `x-mindwire-source` 给智能体发起的请求收窄权限：人能做的，智能体不一定都要能做。

### 技能多、分模块：`addSkills`

一个页面只有一个 `bizId`，只 `init` 一次；重复 `init` 返回已有实例，传入的 skills 不生效。bizId 说的是「这是哪个业务的页面」（会话绑定、面板开合、智能体 profile 的 `bizIds` 过滤、工具名前缀都按它），技能是挂在它下面的一组 skill。

复杂页面里技能由各模块各自登记、随模块卸载注销：

```js
MindWire.init({ bizId: 'orders', skills: [commonSkill] });     // 外壳：全局都在的技能

// 订单详情组件挂载时登记，卸载时注销（不用拿 init 的句柄；在 init 之前调用也行，会排队）
const off = MindWire.addSkills([orderDetailSkill, refundSkill]);
// …组件卸载
off();
```

- 智能体每轮开始前重新拉技能清单，登记 / 注销从下一轮起生效；本轮中途变化可以用 `page_list` / `page_call` 拿到。
- 同一页面里 skill id 不能重复（重复登记直接抛错），建议按模块加前缀：`order-detail`、`order-refund`。
- 注销函数只撤自己登记的那几个对象；同 id 被重新登记后，旧的注销函数不会误删。也可以用 `page.removeSkills(id)` 按 id 注销。
- 页面上展开给模型的是「一个 skill 一个工具」，每个工具的说明里带全部 action。技能越多每轮上下文越大，所以只登记当前视图用得上的，把 action 归进少数几个 skill，比拆成很多小 skill 好。
- 用 `executor` 暴露技能时，增删由执行器自己管，`addSkills` 会报错。
- `addSkills(skills, { owner: 'OrderDetail' })` 记下登记者，id 冲突的报错会写明是谁先登记的。

### 技能很多时：领域收起、可用性、页面状态

**超过上限的技能收起。** 一个页面的技能超过 12 个（智能体 profile 的 `expandLimit` 可调）时，智能体不再全部展开：

- 页面声明了 `domains` 时，不属于任何领域的技能（导航、通用查询）照常展开，属于领域的收起，按领域列目录；
- 没声明领域时全部收起，逐个列名字和说明首行；
- 目录写在内置工具 `page_open` 的说明里。模型用 `page_open({ page, domain })` 或 `page_open({ page, skills: [...] })` 打开，本轮拿到完整说明后用 `page_call` 调用，下一轮起这些技能直接出现在工具列表里（按 bizId 记，页面刷新后还在）。

```js
MindWire.init({
  bizId: 'erp',
  domains: [
    { id: 'orders',    label: '订单', oneLiner: '查询、改价、退款' },
    { id: 'inventory', label: '库存', oneLiner: '盘点、调拨、预警' },
  ],
  skills: [navSkill, { ...orderSkill, domains: ['orders'] }, { ...stockSkill, domains: ['inventory'] }],
});
```

**`available`：现在能不能用。** 技能和 action 都可以带 `available()`，每次列工具、每次调用时现算：返回 `false` 不给模型看；返回字符串表示暂不可用，模型看得到原因（`【暂不可用：…】`），调用会直接被拒；函数抛错按暂不可用处理。

```js
const refund = {
  description: '给当前订单退款', sideEffect: 'write',
  available: () => store.selected ? true : '先在列表里选中一张订单',
  handler: async (p) => { /* … */ },
};
```

**`state`：页面当前状态。** `init({ state })` 给页面整体的，skill 上的 `state` 给这个技能相关的。智能体每轮开始时随技能清单拉一次，作为隐藏上下文（`<page-context>`）附在用户这条消息后面：模型据此理解「这个」「当前这单」，界面上不显示。只放「现在在哪、对着什么」，要短（超过 4000 字符截断），状态可能过时，写之前仍应用只读技能核实。

```js
MindWire.init({
  bizId: 'orders', skills,
  state: () => ({ route: location.pathname, selected: store.selected?.id ?? null, dirty: form.isDirty }),
});
```

**调试。** 浏览器控制台里 `MindWire.skills()`（或 `page.skills()`）列出当前登记的技能：登记者、领域、技能和各 action 现在的可用性；还没 `init` 时列出排队中的（`pending: true`）。控制台（`/mindwire/` 顶层页）的页面卡片上会标出哪些技能被收起，以及页面上报的状态。

### 长任务：做完了自动继续

播放、导出、批处理这类任务，动作启动后就返回，做完再用 `ctx.notify` 通知智能体。通知名写在 action 的 `events` 里：

```js
const exportAll = {
  description: '导出全部订单', sideEffect: 'ui',
  events: { done: '导出完成，带文件名' },
  handler: async (p, ctx) => { startExport(p).then((file) => ctx.notify('done', { file })); return { ok: true, data: { started: true } }; },
};
```

模型用内置工具 `wait_for` 登记「等什么、之后做什么」就结束本轮，等待期间不调用模型，条件满足后自动唤醒会话。三种方式：`event` 等技能通知，`check` 定时跑一个只读动作看结果，`timer` 到点（可循环）。输入框上方显示等待状态，用户可以立即继续或取消。用户不参与时最多连续自动唤醒 30 次。

- 等待只在面板开着、所在页面没刷新时有效。面板重新加载后等待就没了，智能体接着跑时会先核实状态。
- 不想要就在智能体 profile 里写 `waits: false`。自己组装运行时的，用 `hubWaits`、`waitTools`（`/runtime`）和 `connectWaits`（`/chat`）。

### 主题和场景胶囊

挂到不同业务上时，用 `theme` 让面板贴合业务风格，用 `scenes` 给出这个页面的常用问题：

```js
const page = MindWire.init({
  bizId: 'tickets', skills,
  theme: {
    colorScheme: 'auto',                       // auto | light | dark
    tokens: { accent: '#1f6feb', accentSoft: '#eaf2ff', primaryBg: '#1f6feb', primaryFg: '#fff', radius: '10px', font: 'PingFang SC' },
    dark: { bg: '#0d1117', fg: '#e6edf3' },    // 深色下覆盖的 token
    fab: { bg: '#1f6feb', text: '问问工单助手' }, // 悬浮按钮：bg / fg / icon（文字或 <svg>）/ text（悬停提示）
    css: '.mw-user { border-radius: 12px 12px 2px 12px }', // 追加给面板的 CSS
  },
  scenes: [
    { label: '本周 P0 汇总', prompt: '汇总本周未关闭的 P0 工单', send: true }, // send：点了直接发送
    { label: '导出当前列表', prompt: '把当前列表导出成表格' },               // 默认只填进输入框
  ],
  scenePlacement: 'both',                      // panel（默认）：输入框上方；page：面板收起时悬浮按钮旁；both
});
page.setTheme({ colorScheme: 'dark' });        // 业务页切主题时整套替换
page.setScenes([...], { placement: 'panel' }); // SPA 换页时换一组胶囊，传 [] 清掉
```

- token：`accent / accentInk / accentSoft / accentLine / bg / fg / muted / line / soft / userBg / userFg / primaryBg / primaryFg / radius / font`，对应面板里的 `--mw-*` 变量（见 `src/chat/style.ts`）。
- 主题和胶囊随页面信息（`PageInfo.theme / scenes`）通告给面板里的智能体，智能体那边再校验一遍：只收白名单里的 token，颜色、长度、字体名按格式校验；`css` 去掉 `@import`、`url()`；胶囊最多 8 个、标签限 24 字。

技能有两种写法，可以混用：

- **严格写法**：`paramsSchema`（JSON Schema，`required` 会被校验）+ 必写 `sideEffect`。
- **宽松写法**：裸 handler 当只读；`params` 写自然语言说明；`sideEffect` 不写就是 `none`。

两种写法都支持：回执带 `outcome`（`not_submitted / committed / failed / partial / unknown`，失败时标签贴在 error 前面，成功时并进 data）、`afterReply`、`collapsePanel`，handler 里用 `ctx.confirm`（或 `ctx.requestConfirm`）自己发审批。

**界面语言**：面板、控制台、审批卡有中文和英文两套文案，默认跟随浏览器语言（`zh*` 为中文，其余英文）。可以用地址栏 `?lang=zh|en`、`localStorage['mindwire.lang']` 或 `init({ lang })` 指定，业务页指定的语言会传给面板。给模型的提示词和工具说明不翻译，默认智能体按用户说话的语言回答。

只要协议、自己嵌智能体时，传 `panel: false`。打包的项目用 `import { init } from '@kinka/mindwire/page'`。

一个页面只挂一份：重复调 `MindWire.init` 返回已有实例，直接调 `exposePage` 也一样（登记在 `window` 上，页面里有两份 `page-sdk.js` 或两个包也互相看得见）。要换业务用 `setContext({ bizId })` / `update({ bizId })`，或先 `destroy()` / `stop()`。两份同时暴露时，智能体的握手和调用两边都会回，调用会随机失败。

### 和 React / Vue 一起用

不需要适配包：`@kinka/mindwire/page` 没有依赖，三个原语（`init`、`addSkills`、`setContext`）配上框架自己的生命周期就够了。[在线 Demo](https://kinka.github.io/mindwire/demo/) 顶部可以在原生 JS / React / Vue 三种写法之间切换，「查看源码」能看到每种写法接 MindWire 的那几行（源码在 [`site/demo/`](packages/mindwire/site/demo/)）。

几条原则：

1. **`init` 在模块顶层调一次**，不放进组件。组件会反复渲染，React StrictMode 下 effect 还会跑两遍；重复 `init` 只会拿回已有实例，传进去的技能不生效。用 npm 包时没有 `<script src>` 可推断智能体地址，要显式传 `agentUrl`。
2. **技能跟着组件走**：挂载时 `addSkills`，卸载时调它返回的注销函数。换路由、关弹窗，对应的技能下一轮就从模型的工具列表里消失。
3. **handler 改状态，不改 DOM**：智能体「代填表单」就是改受控组件 / `v-model` 绑定的数据；直接写 `input.value` 会在下次渲染时被框架覆盖回去。
4. **写操作走 store / 接口**：技能写进去，订阅它的组件自然刷新（React 用 `useSyncExternalStore`，Vue 用 ref）。和界面无关的技能（查询、新建）放进 `init` 的 `skills`，不必挂在组件上。
5. **SPA 换视图用 `sideEffect: 'ui'`**：`history.pushState` 不刷新页面，页面实例不变，不需要 `navigation` + `afterReply`（那是整页跳转用的）。换完调 `page.setContext({ pageKind })`，让智能体知道现在在哪一页。
6. **SSR**：`init` 只在浏览器里跑。Next.js 放在 `'use client'` 组件的 `useEffect` 或客户端入口里；Nuxt 写成 `plugins/mindwire.client.ts`。

React 有一个坑：技能只在挂载时登记一次，handler 里读的是那一次渲染的 state（闭包过期）。Demo 里的 `useSkills` 把调用转发到最新一次渲染，handler 就可以直接用当前的 state 和 setState：

```tsx
// mindwire.ts
export const page = init({ bizId: 'tickets', agentUrl: 'https://agents.example.com/mindwire/', skills: [ticketsSkill] });

export function useSkills(skills: SkillDefinition[], owner?: string) {
  const latest = useRef(skills);
  useLayoutEffect(() => { latest.current = skills; });               // 每次渲染后指向最新的技能对象
  const shape = skills.map((s) => `${s.id}:${Object.keys(s.actions)}`).join('|');
  useEffect(() => addSkills(forwardTo(latest), { owner }), [shape]); // 只在技能 id / action 名变化时重新登记
}

// 组件里
useSkills([{ id: 'view', state: () => ({ selected }), actions: {
  select: { sideEffect: 'ui', handler: (p) => { setSelected(String(p.id)); return { ok: true }; } },
} }], 'App');
```

`forwardTo` 把 `handler`、`available`、`state`、`confirm` 都包一层，调用时去 `latest.current` 里找同名的那个，完整实现见 [`site/demo/react/mindwire.ts`](packages/mindwire/site/demo/react/mindwire.ts)。Vue 的 ref 永远是当前值，没有这个问题：

```ts
export function useSkills(skills: SkillDefinition[], owner?: string) {
  let off: (() => void) | undefined;
  onMounted(() => { off = addSkills(skills, { owner }); });
  onUnmounted(() => off?.());
}
```

开发时的热更新（Vite HMR）重新执行模块，`init` 拿回的还是旧实例，组件里登记的技能照常随组件重建；改了 `init` 里的技能需要刷新页面。

## 智能体：部署和扩展

一个 MindWire 部署可以带多个智能体，按 `?agent=<id>` 选。它们共用模型直连、会话持久化、跳转续跑、页面技能展开、审批卡；各自不同的只有提示词、额外工具和接哪些业务的页面：

```ts
import { defineAgent } from '@kinka/mindwire/agent';
import { startConsole } from '@kinka/mindwire/console';

defineAgent({
  id: 'crm', name: 'CRM 助手', bizIds: ['crm'],
  systemPrompt: ({ pages }) => `你是 CRM 助手……`,
  tools: ({ hub }) => [],            // 可选：页面技能之外的工具
});
startConsole(window.MINDWIRE_CONFIG, { plugins: [] });
```

- `bizIds` 限定只接这些业务的页面；会话按智能体分区。
- **插件**（`ConsolePlugin`）：接别的协议（例如已有页面 SDK 的父页协议，用 `hub.attach(driver)` 挂进来）、换会话绑定方式、把运行状态回报给宿主页。
- **只要页面技能**：已经有自己智能体的前端，用 `@kinka/mindwire/agent` 的 `PageHub` + `pageTools` + `PAGE_RULES` 就够了，不会带上运行时。
- **自己的部署**：写一个控制台入口，用 `build({ consoleEntry })` 打包，`mindwire-serve --dist <目录>` 发布：

```sh
mindwire-serve --public-origin https://agents.example.com --base /mindwire \
  --dist ./dist --allow-origin https://crm.example.com --agents default,crm [--mount /demo/=./demo]
```

整个站点（控制台 + 接入指南 + 工单 Demo + 安全说明）用 `buildSite`。自己的智能体照 `site/main.ts` 写入口：`mountEntry()` 之后 `startConsole`。

```ts
import { buildSite } from '@kinka/mindwire/build';
await buildSite({ outdir: './dist', consoleEntry: './src/main.ts' });   // dist/www、dist/demo、dist/guide
```

```sh
mindwire-serve --dist ./dist/www --mount /demo/=./dist/demo --mount /guide/=./dist/guide ...
```

`buildSite({ static: true })`（命令行 `bun packages/mindwire/scripts/build.ts --site <目录> --static`）产出纯静态站点，放到 GitHub Pages 之类的静态托管就能用：控制台在根上，`config.js` 写成文件、按访问地址取 origin。静态托管设不了响应头，所以没有 CSP；GitHub Pages 还会给所有文件加 `Access-Control-Allow-Origin: *`，浏览器安全探测失去判断依据，静态构建因此关掉探测（`securityProbe: 'off'`）。这种部署只适合演示，接真实业务用 `mindwire-serve`。在线 Demo 就是这样发布的（`.github/workflows/pages.yml`）。

演示模式：`startConsole(config, { scripted: { streamFn } })` 让没配模型的用户可以点「先看演示」，用一个不连模型的 `streamFn` 走剧本（站点用的是 `site/scripted.ts`，只认工单 Demo）。用户保存了能用的模型设置后自动退出。

指南里的 SDK 地址和控制台地址按浏览器实际访问的地址生成，换域名、换部署前缀不用改源码；npm 示例里的包名取本包 `package.json` 的 `name`。

模型接口的默认值（用户没保存过设置时用，之后以用户自己的设置为准）：

- `--llm-url` / `--llm-api` / `--llm-model`：建议的接口地址、协议、模型名，写进 `config.js` 的 `llm`；自己写控制台入口时直接给 `startConsole({ ..., llm: { baseUrl, api, model, loginAuth, loginUrl } })`。
- `--llm-login`（`loginAuth`）：接口认浏览器登录态（例如同源网关看 Cookie）。Key 可不填；不填时请求去掉鉴权头，只在同源时带 Cookie（跨站的 Cookie 这类网关本来也不认）。
- `--llm-login-url`（`loginUrl`）：那个站点的登录页。用户用登录态请求推荐接口被拒（401/403）时，对话里给「去登录」按钮（新标签页打开），登录后回来点「重试」。
- 接口地址误填成完整请求路径（`…/v1/messages`、`…/v1/responses`、`…/v1/chat/completions`）时会自动去掉；网关没有 `/v1/models` 时「获取列表」会失败，手填模型名即可。

- `--allow-origin`：除本站外允许连接智能体的业务页，逗号分隔或多次给出。业务多时用通配，写法同 CSP：`https://*.example.com`（任意子域，不含 example.com 本身）、`https://*.example.com:*`（再加任意端口）、`http://localhost:*`。必须写协议，http 和 https 分开写。同一份规则既校验页面消息的来源，也写进 CSP 的 `frame-ancestors` / `frame-src`。

安全响应头（只加在 HTML 上）：

- `--csp enforce|report-only|off`：默认 `enforce`。`script-src 'self'`（不许内联和外站脚本）；`frame-ancestors` / `frame-src` 只放行本站和 `--allow-origin`（别的站点嵌不了智能体，智能体也只嵌允许的业务页）；`img-src 'self' data: blob:`（模型诱导渲染外站图片带出数据的路子走不通）；`object-src 'none'`、`base-uri 'none'`。想先观察再强制，用 `report-only`，违规只在浏览器控制台报。
- `--allow-connect <origin,...>`：浏览器允许连接的地址（模型网关、MCP 服务器）。给了就只放行这些、本站和 `--llm-url`，用户在设置里填别的地址会被浏览器拦下；不给则连接不限。它防的是页面被注入后把数据发去别处，不替代网络层的出口管控。
- `--security-probe block|warn|off`：浏览器安全探测，默认 `block`。前面的代理或静态托管给 MindWire 的文件加了跨域头（`Access-Control-Allow-Origin`）时探测无法判断，页面会说明是部署配置问题。启动时在 sandbox iframe 里读本站文件，读得到说明同源策略被关掉了（例如 `--disable-web-security`），这时整页换成说明、不提供服务。探测没完成（脚本没加载、超时）同样按不安全处理，页面给「重新检测」，否则屏蔽一个请求就能跳过检测。`warn` 只在对话里提示。它是门槛，不是强制：只测得出同源策略，测不出沙箱、站点隔离是否被关；检测本身在浏览器里执行，刻意修改脚本仍可规避。

部署方统一管控（用户在设置里改不了）：

- `--lock llm`：接口类型、地址、模型固定为 `--llm-*` 给的值，用户只能填自己的 Key。
- `--lock mcp`：只能用 `--mcp 名称=地址` 预置的服务器，不能增删、不能改地址和调用确认方式；没给 `--mcp` 就是不开放 MCP。`--mcp` 的地址会自动加进 `--allow-connect`。
- 自己写控制台入口时对应 `startConsole({ ..., managed: { llm: true, mcp: true }, securityProbe: 'block' })`。
- 这些是界面和本地设置层面的约束，挡误操作和普通用户；要对所有人强制，还得在服务端：模型只经网关（模型白名单、敏感数据识别、审计）、MCP 走代理、网络出口只放行网关和代理。

- 隔离按 origin 生效：智能体要用独立的 origin，不要和其它应用共用（同 origin 的其它页面不受这份 CSP 约束）。业务页自己的 CSP 要允许从智能体 origin 加载 `page-sdk.js`（`script-src`），并允许嵌入它（`frame-src`）。

部署检查清单：

- **独立 origin**：见上一条。
- **用 HTTPS 访问**：新建会话用的 `crypto.randomUUID` 只在安全上下文（HTTPS 或 localhost）里有，用 `http://内网地址` 打开控制台会报错。
- **静态资源不带 `Access-Control-Allow-Origin`**：浏览器安全探测靠「sandbox iframe 读不到本站文件」来判断同源策略生效。前面的代理或网关如果给静态资源统一加了 `*` 或 `null`，所有用户都会被判成「同源策略已关闭」而拒绝服务。MindWire 自己不加这个头，检查代理配置即可：`curl -sI https://<智能体域名>/<base>/icon.svg | grep -i access-control` 应当没有输出。
- **跨域业务接口放行请求头**：页面动作把 `ctx.headers`（`x-mindwire-source` / `-call` / `-confirmed`）带到业务接口上时，如果接口和业务页不同源，浏览器会先发预检请求，接口的 `Access-Control-Allow-Headers` 要放行这几个头，否则请求会被拦下。同源接口不受影响。
- **浏览器要求**：Chrome / Edge 98+、Firefox 104+、Safari 16.4+（含 iOS）。发布前用 `bun run compat` 按 MDN 兼容数据扫描构建产物，超出这个范围就失败。自己打包的控制台也能复用：`import { checkCompat } from '@kinka/mindwire/compat'`（Bun）。这是兜底检查，不能代替在目标浏览器上实测。

### MCP 服务器

控制台的设置里有「MCP 服务器」一节：填地址（Streamable HTTP）、请求头（每行 `Name: value`，例如 `Authorization: Bearer …`）、调用确认方式，点「测试连接」看工具清单。启用的服务器，工具会以 `mcp_<名称>__<工具>` 出现在下一轮对话里。浏览器直接连服务器，不经 MindWire 转发。

- **调用确认**：默认「只读工具直接调用，其余先确认」（看工具的 `readOnlyHint`），也可选每次都确认或都不确认。确认卡显示服务器和全部参数；拒绝后模型被告知不要重试。
- **请求头**：属于机密，默认只放 `sessionStorage`（关标签页即清除）；勾选「记住请求头」才放 `localStorage`。服务器列表本身存在 `localStorage` 的 `mindwire.mcp`。
- **跨域**：服务器要回应 `OPTIONS` 预检，允许 `Content-Type`、`Accept`、`Mcp-Session-Id`、`Mcp-Protocol-Version` 和你用到的鉴权头，并用 `Access-Control-Expose-Headers: Mcp-Session-Id` 暴露会话 id。连不上的服务器只跳过它的工具，在对话里提示一次。
- **部署预置**：`startConsole({ ...config, mcpServers: [{ name: 'docs', url: 'https://mcp.example.com/mcp' }] })`。用户没保存过 MCP 设置时显示这些服务器，默认不启用；请求头由用户自己填。
- **自己组装**：`@kinka/mindwire/runtime` 导出 `McpClient`（单个服务器）、`McpHub`（多服务器 → `AgentTool[]`，传给 `AgentRuntime` 的 `tools`）、`mcpStore`；`@kinka/mindwire/chat` 导出设置表单的 `mcpSection`。

## PageWire：给远端智能体用

```ts
import { createPageWire } from '@kinka/pagewire';
const wire = createPageWire({ serverUrl: 'https://relay.example.com', bizId: 'tickets', skills });  // 同一份 skills
await wire.connect();
```

```sh
pagewire-relay --port 8010            # MCP：/（配对码）、/discovery（模型选页面）、/bound（宿主绑定）
```

- 技能规范和 MindWire 相同：同一份 `skills` 可以同时交给 `MindWire.init` 和 `createPageWire`。
- 写操作照样要用户确认，默认审批卡弹在用户的页面上（`approval: 'page'`），也可以交给智能体客户端问用户（`'agent'`，MCP elicitation）、自定义或禁止；拒绝、超时、无法审批都不执行。审批期间中继会延长这次调用的超时，并给客户端发进度通知。
- 中继的页面注册、绑定、在途调用都在进程内存里，单实例部署；浏览器 SDK 由中继托管在 `/pagewire.js`，说明页在 `/`。
- 详见 [`packages/pagewire`](packages/pagewire/README.md) 和 [`packages/pagewire-relay`](packages/pagewire-relay/README.md)。
- **和 WebMCP 的关系**：WebMCP（`document.modelContext`，W3C 社区组草案，Chrome / Edge 在 origin trial）解决的是同一件事：页面把工具交给智能体。浏览器内置助手和扩展可以直接调用；要给 Claude Desktop 这类桌面客户端用，目前靠 MCP-B 这类扩展加本地中继桥接。PageWire 的不同之处只在部署方式：不装扩展，中继可以放在企业自己的网络里，远端或平台上的智能体也能接；配对和写操作审批有明确规则。技能的工具描述字段已经对齐 WebMCP，等规范稳定后，打算让 PageWire 直接转发页面用 WebMCP 注册的工具。

| | PageWire（`@kinka/pagewire` + `@kinka/pagewire-relay`） | MindWire |
|---|---|---|
| agent 在哪 | 远端：Claude CLI、任意 MCP client | 同一浏览器：pi-agent-core 在页面里跑 |
| 页面 ⇄ agent | 页面 SSE `/wire/events` + POST `/wire/results` ⇄ 中继 ⇄ MCP | `window.postMessage`，经窗口引用直达 |
| 路由 / 寻址 | pageId + pageToken，Paired / Discovery / Bound 三种模式 | 窗口引用本身就是寻址；页面句柄 = bizId（同业务多页加 `-2`） |
| 信任根 | 服务端签发的 pageToken、配对码、binding key | 窗口结构关系（parent / opener / 自己嵌的 iframe）+ 双向 origin 白名单 |
| 执行契约 | `listTools({domain})` / `invoke({tool,args})`，工具描述对齐 WebMCP | **完全相同**。多传一个 `signal` 和 `confirm` |
| 工具形状 | 回环桥只能静态暴露 `list_tools` / `invoke` 两个工具 | 每轮开始前拉最新清单，**直接按技能展开**（`<page>__<skill>` + action enum） |
| 写审批 | 默认弹在用户的页面上，也可交给 MCP 客户端问用户 | 审批卡发回发起调用的 agent 窗口。3 秒内没收到 ack 就不执行（fail-closed） |
| 模型 key | 在服务端 | 在用户浏览器（sessionStorage，可选 localStorage） |

执行契约没有变，所以一份 `Executor` 两边都能挂：`@kinka/pagewire` 的 Executor 模式和 MindWire 的 `exposePage({ executor })` 用同一个实现。

## 三种拓扑

```text
A 嵌入：agent 页 ──iframe──▶ 业务页            hub.embed(url)          页面看 window.parent
B 弹窗：agent 页 ──window.open──▶ 业务页       hub.open(url)，需用户点击   页面看 window.opener
C 面板：业务页 ──iframe──▶ agent 页（侧栏）    MindWire.init 的浮层     agent 看 window.parent，页面看自己嵌的 frame
```

浮层的 iframe 在 closed shadow DOM 里，不计入 `window.frames`，所以 SDK 把面板窗口显式交给协议层（`framePeers`）。

## 协议 `mindwire/1`

所有消息都带 `mw: "mindwire/1"` 字段：

- `ready {page}`：页面加载后主动发给 parent 和 opener，也用来回应 `hello`。`page.instance` 每次文档加载随机生成。
- `bye {instance}`：页面在 `pagehide` 时发出。
- `hello`：agent 探测页面。
- `call {id, instance, op: list_tools|invoke, input}` 和 `reply {id, ok, result|error}`。`call` 必须带当前 instance，否则拒绝执行，这样刷新或跳转之后不会把调用发错页面。
- `event {instance, tool, event, data?}`：技能的 `ctx.notify`，动作返回之后发给发起调用的窗口；`data` 是 JSON 文本，最长 2000 字符。旧版智能体会忽略它。
- `cancel {id}`：agent 的 AbortSignal 会传到页面里的 handler。
- `confirm {id, confirmId, spec}`、`confirm_ack`、`confirm_result`：只有发起这次调用的窗口、正确的 origin、带上这次的 confirmId，才能完成审批。
- 浮层面板用的三条：
  - `compose {text, send}`：页面 → 面板，对应 `fillInput` / `sendInput`。
  - `state {state}`：面板 → 页面，悬浮按钮表情（busy / tool / ask / done）。
  - `panel {action: 'close'}`：面板里点「收起」。
  - `panel {action: 'drag', phase: 'start' | 'move' | 'end', x, y}`：拖标题栏移动面板（屏幕坐标）；`panel {action: 'reset'}`：双击标题栏，恢复默认位置。
- `PageInfo` 里的 `pageId` 用于按页绑定会话，`shell` 表示页面挂了浮层。

执行契约是 `listTools({domain})` / `invoke({tool, args})`，工具描述对齐 WebMCP 草案的稳定核心。同一个 `Executor` 也可以挂到别的传输上（例如经服务端中继给远端智能体用）。

生命周期：

- 弹窗里整页跳转后，新文档会主动发 `ready`。同一个 Window 换了 instance，hub 就让旧实例在途的调用立即失败，并换上新实例。
- 弹窗被关掉、iframe 被移除时不会发 `bye`，由 hub 每秒检查一次兜底。
- 从 bfcache 恢复时页面会重新发 `ready`。

## 会话持久化与跳转续跑

会话存在浏览器本地的 IndexedDB，不上传。每条消息结束都写一次，不等一轮结束：面板模式下业务页一跳转，智能体 iframe 随时可能被卸载。保留 30 天或最近 50 个会话。

1. 嵌面板的一方记住面板是开着的（第一方 sessionStorage），整页跳转后重新打开面板。`MindWire.init` 的浮层已经做了。
2. 智能体重载后，等所在业务页发来 `ready`。有 `pageId` 就按 `(智能体, bizId, pageId)` 找会话，这页没绑过会话就是新对话；否则用 `tab` id 找本标签页正在用的会话。
3. `repair()`：最后一轮里发出了、但没收到结果的工具调用，补一条「结果未知（INTERRUPTED）」的结果。模型接口要求每个工具调用都有结果，模型也需要知道别盲目重试写操作。
4. 所有调用都有结果、且 60 秒内刚被打断（典型情况：`goto` 先回执、页面才跳），等页面重新上线后自动继续。有结果未知的调用时，只显示「继续」按钮，由用户决定。

两个踩过的坑：

- **跨站 iframe 里的 sessionStorage 跨父页跳转不可靠**，所以「本标签页用哪个会话」的 `tab` id 由页面在第一方 sessionStorage 里生成，随 `ready` 发给智能体。
- **存储按顶层站点分区**：嵌在 A 站里的面板和顶层打开的智能体页，看到的是两份 IndexedDB，历史是「每个宿主站点一份」。

## 和同类方案的区别

- **CopilotKit**：最知名的开源「应用内 copilot」框架，有前端工具、共享状态、人工审批和生成式 UI。主要区别在智能体放在哪、归谁：
  - CopilotKit 的智能体在服务端运行时（`CopilotRuntime`，模型 Key 在服务端），每个应用用框架组件（以 React 为主）各自内置一个 copilot。适合智能体是某个产品的一部分、需要丰富生成式 UI 的场景。
  - MindWire 的智能体在浏览器里，和页面只走 `postMessage`，不用部署运行时，服务端只发静态文件。业务页一个 script 标签接入，不绑框架；一个智能体可以同时连多个不同域名的业务页，每个页面自己决定允许哪些智能体来连。写操作逐条审批、页面内限流；同一套技能经 PageWire 也能给远端 MCP 客户端用。
- **浏览器自带的助手**（ChatGPT 桌面版的内置浏览器、Gemini in Chrome 这类）：用户自己带的智能体，模型和数据在助手厂商那边，企业管不了它连哪个模型、写操作怎么确认。MindWire 是企业自己部署的智能体：模型走企业的网关，写操作在页面里强制审批，请求带标记方便后端审计。
- **截图加点击的浏览器自动化**：不用改页面、哪个网站都能用；MindWire 要在页面里写几行，换来的是调用快、准，且只能做页面允许的事。

WebMCP（`document.modelContext`）不在这个列表里，因为它和 MindWire 不在同一层：它规定页面怎么把工具交给浏览器里的智能体，本身不带智能体。和它同层的是技能规范和 PageWire，见「PageWire：给远端智能体用」。

## 边界

1. **没有窗口关系的独立标签页连不上。** 用户自己在另一个标签页打开的跨站页面没有窗口引用；要连这类页面得靠浏览器扩展或服务端中继。MindWire 覆盖的是「智能体和页面本来就在一起」的场景。
2. **弹窗必须由用户手势触发**，所以 `open` 不作为工具暴露给模型。
3. **模型网关必须允许浏览器跨域（CORS）**，包括 `OPTIONS` 预检和 SDK 带的 `anthropic-dangerous-direct-browser-access`、`x-stainless-*` 等请求头。被拦时浏览器只报「Connection error.」；对话面板会把这类错误（以及 401/403/404、模型名不对、限流）翻译成能照着做的说明（`explainFailure`），并按情况给「去登录」「改用推荐地址并重试」「模型设置」。
4. **key 在浏览器里。** 适合每个用户自带 key，或者网关签发短期令牌；要隐藏 key 就得经同源服务转发。
5. **一次运行中工具集固定。** 运行中途上线的页面用 `page_list` + `page_call` 兜底，下一轮再展开。每轮开始前每个页面最多等 5 秒拉技能清单。
6. **页面跳转会打断进行中的调用。** 在途调用的结果拿不到，只能标为「结果未知」。

## 安全模型

- 页面只理会结构关系上的对端（parent、opener、本页嵌的 iframe），并且要求它们的 origin 在 `allowOrigins` 里。同一浏览器里其它标签页的脚本拿不到这些窗口引用。
- 智能体同样只理会自己嵌入或打开的窗口，以及自己的 parent 和 opener，并校验 origin。回复只认发往的那个窗口。
- `sideEffect: 'write'` 默认先审批，审批卡显示在智能体窗口；3 秒内没有 ack 就不执行。写操作有频率上限（默认 1 分钟 10 次），业务请求可带 `ctx.headers` 让后端识别智能体发起的调用。
- 智能体只能调用业务页登记的技能，拿不到用户的全部权限；能做什么、能看到哪些字段，由业务系统决定。
- 页面返回内容写进 DOM 一律用 `textContent`，模型给的文本不拼成 HTML。
- `mindwire-serve` 默认带 CSP：只执行本站脚本、只能被允许的业务页嵌入、可选的连接白名单（`--allow-connect`），见「自己的部署」。
- 控制台启动时探测同源策略是否被关掉，被关掉或没能完成检测就不提供服务（`--security-probe`）。
- 部署方可以锁定模型接口和 MCP 列表（`--lock llm,mcp`）。
- 浏览器里的这些控制防的是第三方（恶意站点、注入的脚本、提示词注入），挡不住用户自己改浏览器。要对用户本人生效的管控（可用模型、敏感数据、审计）放在服务端：模型网关、MCP 代理、网络出口；业务权限始终由业务后端鉴权。
- MCP 工具的描述和返回内容都来自外部服务器，工具描述里注明「只作资料」；写类工具默认先确认。只启用你信任的服务器。
- 主要残余风险：被授权的业务页本身被 XSS 攻破后，可以冒充页面给智能体回假数据。这属于页面自身的安全问题。

更完整的说明在 [`packages/mindwire/site/security/`](packages/mindwire/site/security/)（站点里是 `/guide/security/`）：架构与信任边界、与 WorkBuddy 的安全模型对比、安全问答与统一管控方案。

## 测试

- 单元测试：技能执行器（两种写法、outcome、afterReply）、`repair`、依赖边界（`core` / `page` 不能引用智能体侧和 pi）。
- PageWire：connector 对真实 wire 路由的集成测试（含「Skills 模式经中继写操作不执行」）；中继的注册、配对、绑定、业务范围、三种 MCP 路由（拉起独立中继、用 MCP 客户端核对各自的工具集）。
- 端到端（browser-harness，`examples/tickets/e2e/`）：
  - `page-sdk.py`（不需要模型）：一行接入、握手、审批、`afterReply` 跳转后面板自动展开重连、`fillInput`、收起后换页保持关闭。
  - `panel-goto.py`（需要允许 CORS 的网关，`MW_BASE` / `MW_KEY` / `MW_MODEL`）：真实模型下的跳转续跑。

## 路线

- **WebMCP 兼容**：等规范稳定后，把页面用 `document.modelContext.registerTool` 注册的工具包成 Executor，经 PageWire 或 MindWire 调用。
- **领域目录**：技能多了以后改成「常用技能直接展开 + `<page>__catalog` 两跳」。

## License

MIT
