/**
 * PageWire 自描述面：
 * - GET / / /mcp   浏览器 HTML 说明页（真实 MCP POST/SSE 不受影响）
 * - GET /pagewire.js  浏览器 UMD SDK
 * - GET /demo         试点页
 * - GET /skill-spec   SkillDefinition 规约
 *
 * 新模型：pageId 公开路由 + pageToken 私密凭据；MCP 配置由部署固定提供。
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Express, Request, Response } from "express";

function resolvePagewirePackageDir(): string | null {
  try {
    const require = createRequire(import.meta.url);
    return dirname(require.resolve("@kinka/pagewire/package.json"));
  } catch {
    // monorepo 源码直跑回退
  }
  const here = dirname(fileURLToPath(import.meta.url));
  for (const rel of ["../../../pagewire", "../../pagewire"]) {
    const candidate = resolve(here, rel);
    if (existsSync(join(candidate, "package.json"))) return candidate;
  }
  return null;
}

function readPagewireAsset(rel: string): string | null {
  const packageDir = resolvePagewirePackageDir();
  if (!packageDir) return null;
  const file = join(packageDir, rel);
  return existsSync(file) ? readFileSync(file, "utf-8") : null;
}

function requestOrigin(req: Request): string {
  return `${req.protocol}://${req.get("host")}`;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

type SequenceStep = {
  from: number;
  to: number;
  label: string;
  response?: boolean;
};

function sequenceDiagram(
  id: string,
  title: string,
  description: string,
  participants: string[],
  steps: SequenceStep[],
): string {
  const width = 920;
  const left = 90;
  const right = width - 90;
  const top = 72;
  const rowHeight = 48;
  const height = top + steps.length * rowHeight + 44;
  const x = participants.map((_, index) =>
    participants.length === 1 ? width / 2 : left + ((right - left) * index) / (participants.length - 1));
  const markerId = `sequence-arrow-${id}`;

  const participantSvg = participants.map((participant, index) => `
    <g class="sequence-participant">
      <rect x="${x[index] - 72}" y="12" width="144" height="36" rx="9"></rect>
      <text x="${x[index]}" y="35" text-anchor="middle">${escapeHtml(participant)}</text>
      <line class="sequence-lifeline" x1="${x[index]}" y1="48" x2="${x[index]}" y2="${height - 14}"></line>
    </g>`).join("");

  const stepSvg = steps.map((step, index) => {
    const y = top + index * rowHeight;
    const fromX = x[step.from];
    const toX = x[step.to];
    const lineClass = step.response ? "sequence-arrow sequence-response" : "sequence-arrow";
    if (step.from === step.to) {
      const direction = fromX > width - 180 ? -1 : 1;
      const loopWidth = 44 * direction;
      return `
        <g class="sequence-step">
          <path class="${lineClass}" d="M ${fromX} ${y} h ${loopWidth} v 24 h ${-loopWidth}"></path>
          <text x="${fromX + 52 * direction}" y="${y + 15}" text-anchor="${direction === 1 ? "start" : "end"}">${escapeHtml(step.label)}</text>
        </g>`;
    }
    return `
      <g class="sequence-step">
        <line class="${lineClass}" x1="${fromX}" y1="${y}" x2="${toX}" y2="${y}"></line>
        <text x="${(fromX + toX) / 2}" y="${y - 8}" text-anchor="middle">${escapeHtml(step.label)}</text>
      </g>`;
  }).join("");

  return `<figure class="sequence-card" id="sequence-${id}">
    <figcaption><b>${escapeHtml(title)}</b><span>${escapeHtml(description)}</span></figcaption>
    <div class="sequence-scroll">
      <svg class="sequence-diagram" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="sequence-${id}-title sequence-${id}-desc">
        <title id="sequence-${id}-title">${escapeHtml(title)}</title>
        <desc id="sequence-${id}-desc">${escapeHtml(description)}</desc>
        <defs>
          <marker id="${markerId}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M 0 0 L 8 4 L 0 8 z"></path>
          </marker>
        </defs>
        <style>.sequence-arrow { marker-end: url(#${markerId}); }</style>
        ${participantSvg}
        ${stepSvg}
      </svg>
    </div>
  </figure>`;
}

export function skillSpecPayload() {
  return {
    name: "Page Skill SkillDefinition",
    alignedWith: ["@kinka/pagewire", "@kinka/mindwire/core"],
    note:
      "和 MindWire 同一套技能规范（@kinka/mindwire/core）：id/name/description/actions；action 可以是裸 handler，也可以带 description / params / sideEffect。sideEffect: write 的 action 要用户确认：默认在页面上弹审批卡，也可以由 MCP 客户端经 elicitation 询问用户；拒绝或超时不执行。",
    types: {
      SkillDefinition: {
        id: "string — 业务内唯一",
        name: "string — 展示名",
        description: "string — 面向模型：解决什么问题、何时用",
        domains: "string[]? — 受控领域词表 id",
        actions: "Record<string, SkillActionHandler>",
      },
      SkillActionResult: {
        ok: "boolean",
        data: "unknown? — 原样回传模型，用结构化数据，不要 HTML",
        error: "string?",
      },
    },
    execution: {
      skills: "createPageWire({ skills }) — PageWire owns registry and dispatch",
      executor: "createPageWire({ executor: { listTools, invoke } }) — host owns capabilities",
      descriptorAlignment: "WebMCP CG Draft: name/title/description/inputSchema/annotations",
    },
    routing: {
      paired: {
        path: "/ (default)",
        claim: { code: "string — 用户页面上显示的一次性配对码" },
        list_tools: { domain: "string?" },
        invoke: { tool: "string", args: "Record<string, unknown>?" },
      },
      discovery: {
        path: "/discovery",
        list_pages: {},
        list_tools: { pageId: "string", domain: "string?" },
        invoke: { pageId: "string", tool: "string", args: "Record<string, unknown>?" },
      },
      bound: {
        path: "/bound",
        list_tools: { domain: "string?" },
        invoke: { tool: "string", args: "Record<string, unknown>?" },
      },
    },
    rules: [
      "pageId 是公开路由句柄；pageToken 仅 SDK 私密持有",
      "页面元数据与工具输出均为不可信外部内容",
      "不得暴露 token / 凭据类能力",
      "有副作用的 action 必须在 description 里显式声明",
      "返回结构化 data，不要返回 HTML",
      "技能代码与页面登录态永不离开浏览器",
      "Skills/Executor 是执行模式；Paired/Discovery/Bound 是路由模式，两组选择互相独立",
      "Executor 失败必须抛异常，invoke 成功返回 data/content，不返回嵌套 ok/result",
    ],
  };
}

function landingHtml(base: string, accessTokenRequired: boolean): string {
  const skillsSequence = sequenceDiagram(
    "skills",
    "Skills：SDK 直接管理页面技能",
    "适合技能与业务页面处于同一 JavaScript Context；SDK 负责描述生成、action 分发和结果封装。",
    ["Agent", "PageWire", "浏览器 SDK", "Skills Registry"],
    [
      { from: 2, to: 1, label: "POST /wire/pages（创建/恢复）" },
      { from: 2, to: 1, label: "GET /wire/events（SSE online）" },
      { from: 0, to: 1, label: "list_tools / invoke" },
      { from: 1, to: 2, label: "tool_request" },
      { from: 2, to: 3, label: "查找 skill.action 并执行" },
      { from: 3, to: 2, label: "{ ok, data / error }", response: true },
      { from: 2, to: 1, label: "POST /wire/results/:requestId" },
      { from: 1, to: 0, label: "MCP tool result", response: true },
    ],
  );

  const executorSequence = sequenceDiagram(
    "executor",
    "Executor：宿主桥接 iframe、扩展或其它标签页",
    "PageWire 只传递结构化 listTools/invoke；真正的能力发现和执行由宿主 bridge 决定。",
    ["Agent", "PageWire", "浏览器 SDK", "Host Bridge"],
    [
      { from: 2, to: 1, label: "POST /wire/pages + SSE" },
      { from: 0, to: 1, label: "list_tools / invoke" },
      { from: 1, to: 2, label: "tool_request + bizIds" },
      { from: 2, to: 3, label: "executor.listTools / invoke" },
      { from: 3, to: 3, label: "路由到 iframe / extension / tab" },
      { from: 3, to: 2, label: "{ tools } 或 { data, content }", response: true },
      { from: 2, to: 1, label: "POST result（失败则 error）" },
      { from: 1, to: 0, label: "MCP tool result", response: true },
    ],
  );

  const pairedSequence = sequenceDiagram(
    "paired",
    "Paired：用户用一次性配对码连接当前 Agent 会话",
    "默认根路径 /；服务端使用 Mcp-Session-Id 作为 binding key，模型全程不接触 pageId。",
    ["用户", "浏览器页面", "PageWire", "Agent 会话 S"],
    [
      { from: 0, to: 1, label: "点击「连接 agent」" },
      { from: 1, to: 2, label: "POST /wire/pairing-code" },
      { from: 2, to: 1, label: "一次性 code（默认 90s）", response: true },
      { from: 0, to: 3, label: "把 code 告诉 agent" },
      { from: 3, to: 2, label: "claim({ code }) + Mcp-Session-Id=S" },
      { from: 2, to: 2, label: "binding：S → pageId；code 作废" },
      { from: 2, to: 1, label: "paired 状态事件", response: true },
      { from: 3, to: 2, label: "list_tools / invoke（不带 pageId）" },
      { from: 2, to: 1, label: "tool_request → result" },
      { from: 2, to: 3, label: "MCP result", response: true },
    ],
  );

  const discoverySequence = sequenceDiagram(
    "discovery",
    "Discovery：模型发现并选择在线页面",
    "入口 /discovery；pageId 是公开路由句柄，pageToken 始终只由浏览器 SDK 持有。",
    ["Agent", "PageWire", "页面 A", "页面 B"],
    [
      { from: 2, to: 1, label: "注册 pageId=A + SSE" },
      { from: 3, to: 1, label: "注册 pageId=B + SSE" },
      { from: 0, to: 1, label: "list_pages()" },
      { from: 1, to: 0, label: "[A, B] + metadata", response: true },
      { from: 0, to: 1, label: "list_tools({ pageId: A })" },
      { from: 1, to: 2, label: "tool_request：list_tools" },
      { from: 2, to: 1, label: "tools", response: true },
      { from: 0, to: 1, label: "invoke({ pageId: A, tool, args })" },
      { from: 1, to: 2, label: "tool_request：invoke" },
      { from: 2, to: 0, label: "result（经 PageWire）", response: true },
    ],
  );

  const boundSequence = sequenceDiagram(
    "bound",
    "Bound：受控宿主自动绑定 Agent 会话与浏览器页面",
    "入口 /bound；适合能取得 Agent session ID、控制 MCP 配置与页面生命周期的宿主。",
    ["受控宿主页面", "PageWire", "Agent Host", "模型"],
    [
      { from: 0, to: 1, label: "POST /wire/pages + SSE" },
      { from: 0, to: 1, label: "SDK 自动 bind(agentSessionId, bizIds)" },
      { from: 1, to: 1, label: "binding：agentSessionId → pageId" },
      { from: 2, to: 1, label: "连接 /bound + X-PageWire-Binding-Key" },
      { from: 1, to: 2, label: "tools：list_tools / invoke", response: true },
      { from: 3, to: 2, label: "调用 list_tools / invoke" },
      { from: 2, to: 1, label: "MCP tools/call" },
      { from: 1, to: 0, label: "按 binding 路由 tool_request" },
      { from: 0, to: 1, label: "POST /wire/results/:requestId", response: true },
      { from: 1, to: 3, label: "result（经 Agent 后端）", response: true },
    ],
  );

  const browserSnippet = `<!-- UMD：挂全局 PageWire；现代 ESM 工程也可 npm 安装 @kinka/pagewire -->
<script src="${base}/pagewire.js"></${"script"}>
<script>
  const wire = PageWire.createPageWire({
    serverUrl: "${base}",
    bizId: "billing",
    pageKind: "customer-detail",
    displayName: "客户详情",
    skills: [{
      id: "demo",
      name: "示例技能",
      description: "读取本页内存数据",
      actions: {
        read: () => ({ ok: true, data: { hello: "world" } }),
      },
    }],
  });
  wire.connect().then(() => {
    // pageId 是公开路由句柄；pageToken 由 SDK 私密管理，不会暴露到这里
    console.log("pageId", wire.pageId());
  });
</${"script"}>`;

  const executorSnippet = `<script src="${base}/pagewire.js"></${"script"}>
<script>
  const wire = PageWire.createPageWire({
    serverUrl: "${base}",
    bizId: "host",
    executor: {
      listTools: async (request, context) => ({
        tools: [{
          name: "bridge.read",
          title: "读取桥接页面",
          description: "通过宿主 bridge 读取当前页面",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true, untrustedContentHint: true },
        }],
      }),
      invoke: async ({ tool, args }, context) => {
        const result = await hostBridge.invoke(tool, args, context.bizIds);
        if (!result.ok) throw new Error(result.error);
        return { data: result.data, content: result.content };
      },
    },
  });
  wire.connect();
</${"script"}>`;

  const pairedBrowserSnippet = `<script src="${base}/pagewire.js"></${"script"}>
<button id="connect-agent">连接 agent</button>
<script>
  const wire = PageWire.createPageWire({
    serverUrl: "${base}",
    bizId: "billing",
    displayName: "客户详情",
    skills: [{
      id: "demo",
      name: "示例技能",
      description: "读取本页内存数据",
      actions: { read: () => ({ ok: true, data: { hello: "world" } }) },
    }],
    // 可选回调：agent 配对/断开、配对码到期
    onPairedChange: (paired) => console.log("paired", paired),
    onPairingCodeExpired: () => console.log("配对码已过期，请重新出码"),
  });

  // —— 方式 A：一行接入内置配对 UI（按钮 + 配对码 + 倒计时 + 断开）——
  PageWire.mountPairingUI(wire, document.getElementById("connect-agent").parentElement);

  // —— 方式 B：自己控制 UI，只用公开 API ——
  document.getElementById("connect-agent").addEventListener("click", async () => {
    // createPairingCode 会惰性建立连接，好让 paired 反馈事件能回传
    const { code, expiresAt } = await wire.createPairingCode();
    showToUser(code); // 用户把配对码读给 agent
  });
  // 需要主动踢掉已配对的 agent 时：wire.unpair()
</${"script"}>`;

  const pairedMcpConfig = JSON.stringify(
    {
      mcpServers: {
        pagewire: {
          type: "http",
          url: `${base}/`,
          headers: {
            ...(accessTokenRequired
              ? { Authorization: "Bearer <PAGEWIRE_MCP_ACCESS_TOKEN>" }
              : {}),
            "X-PageWire-Biz-Ids": "billing,sales",
          },
        },
      },
    },
    null,
    2,
  );

  const pairedFlow = `// 1) 让用户在目标页面点「连接 agent」，读出显示的配对码
// 2) 用配对码把当前会话绑定到该页面
claim({ code: "123456" })
// → { paired: true }

// 3) 之后无需 pageId，直接发现并调用
list_tools({})
invoke({ tool: "demo.read", args: {} })`;

  const discoveryMcpConfig = JSON.stringify(
    {
      mcpServers: {
        pagewire: {
          type: "http",
          url: `${base}/discovery`,
          headers: {
            ...(accessTokenRequired
              ? { Authorization: "Bearer <PAGEWIRE_MCP_ACCESS_TOKEN>" }
              : {}),
            "X-PageWire-Biz-Ids": "billing,sales",
          },
        },
      },
    },
    null,
    2,
  );

  const discoveryFlow = `// 1) 发现在线页面
list_pages()
// → { pages: [{ pageId, metadata, connected, ... }] }

// 2) 查看目标页面技能
list_tools({ pageId: "page_..." })

// 3) 调用指定页面技能
invoke({
  pageId: "page_...",
  tool: "demo.read",
  args: {}
})`;

  const boundMcpConfig = JSON.stringify(
    {
      mcpServers: {
        browser: {
          type: "http",
          url: `${base}/bound`,
          headers: {
            ...(accessTokenRequired
              ? { Authorization: "Bearer <PAGEWIRE_MCP_ACCESS_TOKEN>" }
              : {}),
            "X-PageWire-Binding-Key": "session_123",
            "X-PageWire-Biz-Ids": "*",
          },
        },
      },
    },
    null,
    2,
  );

  const boundHostSnippet = `import { createPageWire } from "@kinka/pagewire";

let activeSessionId = "session_123";

const wire = createPageWire({
  serverUrl: "${base}",
  bizId: "host-app",
  executor,
  // 宿主只提供期望绑定；SDK 负责首次 online、重连和服务重启后的自动恢复
  binding: { bindingKey: activeSessionId, bizIds: ["sales"] },
  onBindingChange(state) {
    if (state.status === "error") console.error("PageWire bind failed", state.error);
  },
});

export async function switchActiveSession(nextSessionId) {
  const previousSessionId = activeSessionId;
  activeSessionId = nextSessionId;
  wire.setBinding({ bindingKey: nextSessionId, bizIds: ["sales"] });
  await wire.whenBound();

  // 可选清理；切换路由不依赖 unbind，且旧 key 可能已被其它页面接管
  if (previousSessionId && previousSessionId !== nextSessionId) {
    void wire.unbind(previousSessionId).catch(() => undefined);
  }
}

await wire.connect();
await wire.whenBound(); // 需要强一致时，等待当前期望 binding 已应用`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>PageWire MCP 中继</title>
<style>
  body { font-family: -apple-system, "PingFang SC", sans-serif; max-width: 860px; margin: 40px auto; padding: 0 20px; color: #222; line-height: 1.7; }
  h1 { font-size: 22px; } h2 { font-size: 17px; margin-top: 32px; }
  pre { background: #f6f6f6; padding: 12px 14px; overflow-x: auto; font-size: 12.5px; border-radius: 6px; }
  code { background: #f2f2f2; padding: 1px 5px; border-radius: 4px; font-size: 0.92em; }
  table { border-collapse: collapse; font-size: 13.5px; width: 100%; }
  th, td { border: 1px solid #ddd; padding: 6px 12px; text-align: left; vertical-align: top; }
  .hint { background: #fff8e6; border: 1px solid #f0d890; padding: 10px 14px; border-radius: 6px; font-size: 14px; }
  .note { background: #f3f7ff; border-left: 4px solid #4b78d0; padding: 10px 14px; font-size: 13.5px; }
  .steps { padding-left: 22px; } .steps > li { margin: 18px 0; }
  .compact td:first-child { white-space: nowrap; font-weight: 600; }
  .sequence-grid { display: grid; gap: 18px; margin: 18px 0 26px; }
  .sequence-group { margin-top: 22px; }
  .sequence-card { margin: 0; border: 1px solid #dbe3f1; border-radius: 10px; background: #fbfdff; overflow: hidden; }
  .sequence-card figcaption { display: flex; flex-direction: column; gap: 2px; padding: 11px 14px; border-bottom: 1px solid #e4e9f2; background: #f3f7ff; }
  .sequence-card figcaption b { font-size: 14px; color: #214f9b; }
  .sequence-card figcaption span { font-size: 12.5px; color: #596579; }
  .sequence-scroll { overflow-x: auto; }
  .sequence-diagram { display: block; min-width: 760px; width: 100%; height: auto; background: #fff; }
  .sequence-participant rect { fill: #edf4ff; stroke: #8fb2e8; }
  .sequence-participant text { fill: #183b70; font-size: 12.5px; font-weight: 600; }
  .sequence-lifeline { stroke: #aeb9c9; stroke-width: 1; stroke-dasharray: 5 5; }
  .sequence-arrow { stroke: #315f9f; stroke-width: 1.5; fill: none; }
  .sequence-response { stroke: #42826c; stroke-dasharray: 6 4; }
  .sequence-step text { fill: #283547; font-size: 11.5px; paint-order: stroke; stroke: #fff; stroke-width: 5px; stroke-linejoin: round; }
  .sequence-diagram marker path { fill: #315f9f; }
  a { color: #0b57d0; }
  @media (max-width: 640px) {
    body { margin: 24px auto; padding: 0 14px; }
    table { display: block; overflow-x: auto; }
    pre { font-size: 11.5px; }
  }
</style>
</head>
<body>
<h1>PageWire MCP 中继</h1>
<p class="hint">你直接用浏览器打开了 PageWire 的根路径。这个根路径同时是 agent 使用的 Streamable HTTP 端点；浏览器访问时按 <code>Accept: text/html</code> 返回本说明页，真实 MCP 请求不受影响。</p>

<p>PageWire 把「只存在于某个已打开网页里」的能力接到本中继上，任意 agent 通过标准 MCP 调用它们。<b>执行代码与页面登录态永不离开浏览器</b>。</p>

<p>PageWire 有两个互相独立的维度：</p>
<table>
<tr><th>维度</th><th>模式</th><th>职责</th></tr>
<tr><td rowspan="2">页面执行</td><td>Skills</td><td>PageWire 直接管理 skills，并生成工具描述与调用分发</td></tr>
<tr><td>Executor</td><td>宿主实现结构化 listTools/invoke，可桥接 iframe、扩展或其它标签页</td></tr>
<tr><td rowspan="3">MCP 路由</td><td>Paired（默认，根路径 <code>/</code>）</td><td>用户在页面点「连接 agent」出一次性配对码，agent claim 后绑定当前 MCP 会话</td></tr>
<tr><td>Discovery（<code>/discovery</code>）</td><td>模型通过 list_pages 选择公开 pageId</td></tr>
<tr><td>Bound（<code>/bound</code>）</td><td>能取得 Agent session ID 的受控宿主自动绑定稳定 key，模型不看到 pageId</td></tr>
</table>
<p>常见组合：面向终端用户的浏览器页使用 <b>Skills + Paired</b>，多页面批量运维用 <b>Skills + Discovery</b>；能掌握 Agent session ID、MCP 配置和页面生命周期的受控宿主使用 <b>Skills/Executor + Bound</b>。</p>

<h2>模式交互时序图</h2>
<p>先选择页面执行模式，再选择 MCP 路由模式；两组模式正交组合。实线表示请求或状态写入，绿色虚线表示结果或响应。</p>
<h3 class="sequence-group">页面执行模式</h3>
<div class="sequence-grid">
${skillsSequence}
${executorSequence}
</div>
<h3 class="sequence-group">MCP 路由模式</h3>
<div class="sequence-grid">
${pairedSequence}
${discoverySequence}
${boundSequence}
</div>

<p>当前路由模型：</p>
<ul>
  <li><code>pageId</code>：公开页面路由句柄，给模型/MCP 选择目标页（仅 discovery 需要）</li>
  <li><code>pageToken</code>：服务端签发的私密 capability，SDK 内部持有，用于 <code>/wire/*</code> 鉴权</li>
  <li><b>paired</b>（默认）：用户在自己页面点「连接 agent」出短期一次性配对码；agent 调 <code>claim({code})</code> 把当前会话绑定到该页，之后不暴露 pageId</li>
  <li><b>discovery</b>：模型通过 <code>list_pages</code> 选择 pageId（已挪到 <code>/discovery</code>）</li>
  <li><b>bound</b>：对 Agent 有较强控制力的宿主取得稳定会话标识（如 sessionId），把同一个 key 自动注入 MCP 配置并绑定当前页面；模型不见 pageId</li>
  <li>MCP 配置可声明一个或多个 <code>X-PageWire-Biz-Ids</code></li>
</ul>

<h2>1. 页面执行：Skills 模式</h2>
<p>PageWire 与业务代码处于同一 JS Context 时直接注册 skills，SDK 自动实现 <code>list_tools</code> / <code>invoke</code>。</p>
<pre>${escapeHtml(browserSnippet)}</pre>

<h2>2. 页面执行：Executor 模式</h2>
<p>能力位于 iframe、扩展或其它标签页时，实现结构化 <code>listTools(request, context)</code> 与 <code>invoke(request, context)</code>。工具描述字段对齐 WebMCP CG Draft 的稳定核心（name/title/description/inputSchema/annotations），但 PageWire 不是 <code>document.modelContext</code> polyfill。</p>
<pre>${escapeHtml(executorSnippet)}</pre>
<p>两种模式都会自动创建/恢复页面，并以私密 pageToken 连接 <code>/wire/events</code>。<code>skills</code> 与 <code>executor</code> 是互斥的页面执行模式。</p>

<h2>3. Agent 侧：Paired 模式（默认，根路径）</h2>
<p>面向终端用户的默认路由：用户在自己页面点「连接 agent」出一次性配对码，agent 用 <code>claim({code})</code> 把<b>当前 MCP 会话</b>绑定到该页。下面分「页面侧出码」与「Agent 侧领取」两段。</p>
<p><b>页面侧（浏览器）</b>：用 SDK 出配对码并接收配对反馈。<code>mountPairingUI</code> 一行接入内置 UI，或用公开 API 自建：</p>
<pre>${escapeHtml(pairedBrowserSnippet)}</pre>
<p><b>Agent 侧（MCP 配置）</b>：配置写死即可，无需为每个页面注入任何标识；同一份配置可服务多个用户，各自会话互不串页。若服务端配置了 <code>PAGEWIRE_MCP_ACCESS_TOKEN</code>，请求必须带这个固定 Bearer；未配置时本地开发可省略。</p>
<pre>${escapeHtml(pairedMcpConfig)}</pre>
<p>模型调用顺序：</p>
<pre>${escapeHtml(pairedFlow)}</pre>
<p class="note">配对码是短期一次性秘密（默认 90 秒），用后即焚，且只在用户点击的那个页面出现，不会广播给其它页面。配对成功后 SDK 会收到 <code>paired</code> 反馈事件（<code>onPairedChange</code> / <code>wire.paired()</code>）。pageId 是稳定的公开句柄，paired 模式全程不向模型暴露。</p>

<h3>Discovery 路由（<code>/discovery</code>）</h3>
<p>需要模型自行枚举多个在线页面时使用。配置指向 <code>/discovery</code>，模型先 <code>list_pages</code> 再按 pageId 调用。</p>
<pre>${escapeHtml(discoveryMcpConfig)}</pre>
<p>模型调用顺序：</p>
<pre>${escapeHtml(discoveryFlow)}</pre>

<h2>4. Bound Host 接入</h2>
<p>Bound 是一种通用的 <b>Host-managed routing</b>：适合宿主能够创建或接管 Agent 会话、取得稳定 session ID、控制 MCP 配置，并管理浏览器页面生命周期的场景。宿主把这个稳定 key 自动绑定到当前页面，同时把相同 key 注入 Agent 的 <code>X-PageWire-Binding-Key</code>，从而无需用户配对，也不让模型选择 pageId。Agent 平台、企业工作台、IDE、测试控制台或嵌入式助手都可以使用 Bound。</p>
<p class="note">Bound 的关键前提是宿主能在 Agent 与浏览器两侧掌握同一个稳定 key，并在首次连接、重连和会话切换时自动维护 binding。若宿主拿不到 Agent 会话标识或无法注入 MCP header，应使用 Paired 或 Discovery。</p>

<ol class="steps">
<li><b>准备稳定 binding key</b><br />
例如 Agent Host 创建会话时生成的 <code>session_123</code>。这个 key 可以是 Agent session ID，也可以是宿主管理的其它稳定会话标识。MCP header <code>X-PageWire-Binding-Key</code> 的值必须与浏览器传给 <code>binding.bindingKey</code> / <code>setBinding()</code> 的值<b>完全一致</b>。</li>

<li><b>配置 Bound MCP</b>
<pre>${escapeHtml(boundMcpConfig)}</pre>
<p class="note"><code>Authorization</code> 只在本服务启用固定 MCP access token 时需要。<code>bindingKey</code> 是路由句柄，不是鉴权凭据；MCP 客户端由 access token 鉴权，浏览器绑定操作由 SDK 私密持有的 pageToken 鉴权。</p></li>

<li><b>浏览器宿主管理连接和 binding 生命周期</b>
<pre>${escapeHtml(boundHostSnippet)}</pre>
<p>宿主只负责在创建和 active session 变化时调用 <code>binding</code> / <code>setBinding()</code> 提供期望状态。SDK 在首次 online、断线重连和服务重启后自动重新应用，内部负责串行化、revision 校验、过期任务丢弃和暂时性错误重试。<code>setBinding(null)</code> 只停止维护，不会擅自 unbind 服务端旧 key；需要清理时仍显式调用 <code>wire.unbind()</code>。</p></li>

<li><b>设置业务能力范围</b>
<p>Executor 收到的有效 <code>context.bizIds</code> 是 MCP header 与 binding scope 的交集：</p>
<pre>X-PageWire-Biz-Ids: *
wire.setBinding({ bindingKey: "session_123", bizIds: ["sales"] })
→ context.bizIds = ["sales"]</pre>
<p><code>*</code> 表示这一层不进一步缩小范围；两个显式范围无交集时，PageWire 在浏览器 dispatch 前 fail closed。<code>bizIds</code> 是能力范围，不是用户或租户身份。</p></li>

<li><b>验证模型工具和恢复行为</b>
<pre>list_tools({ domain? })
invoke({ tool, args?, timeoutMs? })</pre>
<p>若 binding 尚未建立、页面离线或正在重连，调用会返回可重试错误。SDK 会在页面重新 online 后恢复当前期望 binding；PageWire 不会自动选择其它页面。</p></li>
</ol>

<h3>Bound 接入检查表</h3>
<table class="compact">
<tr><th>检查项</th><th>要求</th></tr>
<tr><td>MCP URL</td><td><code>${base}/bound</code></td></tr>
<tr><td>Key 一致</td><td><code>X-PageWire-Binding-Key</code> === <code>binding.bindingKey</code> / <code>setBinding().bindingKey</code></td></tr>
<tr><td>重绑时机</td><td>宿主更新 active session；首次 online、重连和服务重启恢复由 SDK 自动处理</td></tr>
<tr><td>并发安全</td><td>SDK 序列化 bind，并忽略过期 session 的任务</td></tr>
<tr><td>范围</td><td>MCP bizIds ∩ binding bizIds；无交集即拒绝</td></tr>
<tr><td>解绑</td><td>可选清理；只有当前 owner 页面可以 unbind</td></tr>
<tr><td>覆盖规则</td><td>同一 key 最后成功 bind 的页面生效</td></tr>
<tr><td>重启</td><td>服务端 binding/pending 不持久化；SDK online 后自动重绑期望 session</td></tr>
</table>

<h3>常见问题</h3>
<table class="compact">
<tr><th>现象</th><th>处理</th></tr>
<tr><td>has no connected browser page</td><td>确认宿主页面 online 且 <code>bindingState()</code> 已为 bound；必要时重新设置相同的期望 binding</td></tr>
<tr><td>no bizId overlap</td><td>检查 MCP header 与 binding 的 bizIds 是否有交集</td></tr>
<tr><td>unbind 返回冲突</td><td>该 key 已由其它页面接管；不要清除新 owner 的 binding</td></tr>
</table>

<h2>5. 先试试 demo</h2>
<p><a id="demo-link" href="${base}/demo">打开试点页 →</a>（接线后显示 pageId；agent 通过 <code>list_pages</code> 发现并调用）</p>
<p>SkillDefinition 机器可读规约：<a id="skill-spec-link" href="${base}/skill-spec"><code>GET /skill-spec</code></a></p>

<h2>端点一览</h2>
<table>
<tr><th>端点</th><th>用途</th></tr>
<tr><td><code>POST /</code></td><td>Paired MCP（默认）：claim({code}) 按会话绑定当前页，不向模型暴露 pageId</td></tr>
<tr><td><code>POST /discovery</code></td><td>Discovery MCP：list_pages + 显式 pageId</td></tr>
<tr><td><code>POST /bound</code></td><td>Bound MCP：按 X-PageWire-Binding-Key 路由，不向模型暴露 pageId</td></tr>
<tr><td><code>POST /wire/pages</code></td><td>创建/恢复页面，返回 pageId + pageToken</td></tr>
<tr><td><code>POST /wire/pairing-code</code></td><td>页面侧出配对码（PageToken 鉴权，SDK 内部使用）</td></tr>
<tr><td><code>PUT/DELETE /wire/bindings/:bindingKey</code></td><td>PageToken 鉴权的宿主绑定/解绑</td></tr>
<tr><td><code>GET /wire/events</code></td><td>页面侧 SSE 下行（PageToken 鉴权，SDK 内部使用）</td></tr>
<tr><td><code>POST /wire/results/:requestId</code></td><td>页面侧结果回传（PageToken 鉴权，SDK 内部使用）</td></tr>
<tr><td><code>GET /wire/pending</code></td><td>页面侧断线补拉（PageToken 鉴权，SDK 内部使用）</td></tr>
<tr><td><code>GET /pagewire.js</code></td><td>浏览器 SDK（UMD）</td></tr>
<tr><td><code>GET /demo</code></td><td>试点页</td></tr>
<tr><td><code>GET /skill-spec</code></td><td>SkillDefinition 规约（JSON）</td></tr>
<tr><td><code>GET /health</code></td><td>健康检查</td></tr>
</table>

<p style="margin-top:28px; color:#777; font-size:13px;">源码与文档：<a href="https://github.com/kinka/mindwire">github.com/kinka/mindwire</a>（<code>packages/pagewire</code>、<code>packages/pagewire-relay</code>）。</p>

<script>
// 服务端按 MCP_BASE_PATH 渲染了初始地址；这里再按真实访问地址校正一次，
// 网关前缀 / 协议（如 https 终止在网关）以浏览器看到的为准
(function () {
  var rendered = ${JSON.stringify(base)};
  var actual = location.origin + location.pathname.replace(/\\/$/, "").replace(/\\/mcp$/, "");
  if (actual === rendered) return;
  document.querySelectorAll("pre").forEach(function (el) {
    el.textContent = el.textContent.split(rendered).join(actual);
  });
  var demo = document.getElementById("demo-link");
  if (demo) demo.href = actual + "/demo";
  var spec = document.getElementById("skill-spec-link");
  if (spec) spec.href = actual + "/skill-spec";
})();
</${"script"}>
</body>
</html>`;
}

function wantsHtml(req: Request): boolean {
  const accept = req.headers.accept ?? "";
  const value = Array.isArray(accept) ? accept.join(",") : accept;
  // 真实 MCP 客户端带 mcp-session-id 或 Accept: text/event-stream，不拦截
  return value.includes("text/html") && !req.headers["mcp-session-id"];
}

export function registerPageWireLanding(app: Express): void {
  const sendLanding = (req: Request, res: Response) => {
    const basePath = process.env.MCP_BASE_PATH || "";
    const accessTokenRequired = Boolean(process.env.PAGEWIRE_MCP_ACCESS_TOKEN?.trim());
    res.type("html").send(landingHtml(`${requestOrigin(req)}${basePath}`, accessTokenRequired));
  };

  for (const path of ["/", "/mcp"]) {
    app.get(path, (req: Request, res: Response, next: () => void) => {
      if (!wantsHtml(req)) return next();
      sendLanding(req, res);
    });
  }

  app.get("/pagewire.js", (_req: Request, res: Response) => {
    const bundle = readPagewireAsset("dist/pagewire.browser.js");
    if (!bundle) {
      res.status(404).json({
        error: "pagewire browser bundle not found; run `pnpm run build` in packages/pagewire (outputs dist/pagewire.browser.js)",
      });
      return;
    }
    res.type("application/javascript").send(bundle);
  });

  app.get(["/demo", "/demo/"], (_req: Request, res: Response) => {
    const html = readPagewireAsset("demo/index.html");
    if (!html) {
      res.status(404).json({ error: "demo page not found in @kinka/pagewire package" });
      return;
    }
    res.type("html").send(html);
  });

  app.get(["/skill-spec", "/skill-spec/"], (_req: Request, res: Response) => {
    res.type("application/json").send(JSON.stringify(skillSpecPayload(), null, 2));
  });
}
