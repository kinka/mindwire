// 技能构建智能体（Skill Builder Agent）：
// 基于与 MindWire 同内核的 pi-agent-core Agent，自主执行：
//   探索页面 DOM（capture_page_snapshot / query_dom）
//   → 编写或修改标准 MindWire Skill
//   → 在真实页面沙箱试跑验证只读动作与 state()（test_skill，写操作自动拦截）
//   → 报错或结果为空时自动修正
//   → 验证通过后调用 finish_skill 提交最终代码。
import { Agent, type AgentTool, type AgentToolResult } from '@earendil-works/pi-agent-core';
import { models, type Settings } from '@kinka/mindwire/runtime';
import { extractGeneratedCode } from '../shared/generator.ts';
import type { PageSnapshot } from '../shared/types.ts';

export type BuilderStep =
  | { kind: 'tool_start'; name: string; summary: string }
  | { kind: 'tool_end'; name: string; ok: boolean; summary: string }
  | { kind: 'status'; text: string };

export type BuilderHost = {
  captureSnapshot(): Promise<PageSnapshot>;
  queryDom(params: { selector?: string; text?: string; limit?: number }): Promise<unknown>;
  testSkill(params: { code: string; action?: string; args?: Record<string, unknown>; world?: 'USER_SCRIPT' | 'MAIN' }): Promise<unknown>;
};

export type BuilderRunOptions = {
  mode: 'generate' | 'refine';
  settings: Settings;
  host: BuilderHost;
  currentCode?: string;
  instruction?: string;
  onStep?: (step: BuilderStep) => void;
};

export type BuilderResult = {
  code: string;
  summary: string;
};

const BUILDER_SYSTEM_PROMPT = `你是 MindWire 技能构建智能体（Skill Builder Agent），职责是像资深前端工程师一样为当前真实网页编写或修改高质量的 MindWire 页面技能。

## 工作流（务必高效、简洁，控制在 4–7 轮内完成）
1. **快速探查（最多 3 次 DOM 探查）**：
   - 第 1 步调用 \`capture_page_snapshot\` 了解整体结构。
   - 如需确认表格、分页、筛选器细节，用 \`query_dom\` 最多查 **2–3 次**（把多个选择器用逗号合并到一次查询，例如 \`table.el-table__header thead th, table.el-table__body tbody tr, .el-pagination\`），不要逐个零碎查询。
2. **写精炼代码并沙箱试跑验证**：
   - 保持代码简洁清晰（**控制在 80–150 行以内**，直接写核心逻辑，不写冗长样板）。
   - 调用 \`test_skill\` 在真实页面编译并试跑 1 个核心只读 action（例如读取表格和总条数），确认能取到真实非空数据。
   - 若试跑报错或返回空数据，修正后再试跑一次。
3. **验证通过立刻交付**：
   - \`test_skill\` 返回真实数据后，**立刻调用 \`finish_skill\`** 提交完整代码与一句中文摘要。

## MindWire Skill 精确规范（务必严格遵守）
- 纯浏览器 ES2022 JS，无外部 import，以 \`export default { ... }\` 导出。
- 顶层字段：\`id\`（小写 kebab-case，不以下划线开头）、\`name\`、\`description\`、可选 \`state()\`、\`actions\`。
- 每个 action 对象：
  - \`description\`: string（一句话说明做什么、什么时候用）
  - \`sideEffect\`: \`'none' | 'ui' | 'navigation' | 'write'\`（只读查询用 \`'none'\`，筛选/展开/翻页等界面交互用 \`'ui'\`，修改提交删除等真正写数据用 \`'write'\`）
  - \`params\`: \`Record<string, string>\`（**值必须是纯字符串说明**，例如 \`{ status: '在场状态，如 在场 / 离场', keyword: '人员姓名或编号' }\`；**严禁写成对象**，否则工具说明会出现 \`[object Object]\`！）
  - \`confirm\`: 仅 \`sideEffect: 'write'\` 时提供，\`(params) => ({ title: string, summary: string })\`
  - \`handler(params)\`: 返回 \`{ ok: true, data }\` 或 \`{ ok: false, error }\`（支持 \`async\`）。
- 常见组件库、iframe 与 Shadow DOM 注意：
  - **同源 iframe**：若 \`capture_page_snapshot\` 返回了 \`frames\` 或 \`query_dom\` 结果带 \`frame\` 字段（例如 \`#container\`），说明目标内容在同源 iframe 里！代码里务必通过 \`document.querySelector('#container')?.contentDocument\` 读取和操作元素，不能只查顶层 \`document\`。
  - **跨域 iframe**：若 \`frame\` 以 \`cross-origin:\` 开头，说明目标内容在跨域 iframe 中，无法从顶层读 \`contentDocument\`，应直接按当前 \`document\` 写逻辑并在 \`matches\` 中加入该子 iframe 的 origin（扩展支持 \`allFrames: true\` 直接注入到子 iframe）。
  - **Shadow DOM**：若 \`query_dom\` 结果带 \`shadow\` 字段（例如 \`my-dialog >>> my-form\`），需依次通过 \`host.shadowRoot.querySelector(...)\` 穿透访问内部元素。
  - Element UI 表格常含固定列副本，优先用 \`.el-table__body-wrapper table.el-table__body tbody tr\` 和 \`.el-table__header-wrapper table.el-table__header thead th\`；不要因为多个 \`.el-table__body\` 就报错返回 0。
  - Element UI 下拉框（\`.el-select\`）可点击输入框展开 \`.el-select-dropdown:not([style*="display: none"]) .el-select-dropdown__item\` 按文字点击选择，再点「查询」按钮并等待表格刷新。
  - 若页面有「更多条件」折叠项，请留意其中可能包含日期/年份等筛选字段。
- 禁止硬编码密码或向外部域名发请求。`;

const textResult = (data: unknown): AgentToolResult<unknown> => {
  const raw = typeof data === 'string' ? data : JSON.stringify(data, null, 1);
  const text = raw.length > 14_000 ? `${raw.slice(0, 14_000)}\n…（已截断，原长 ${raw.length} 字符）` : raw;
  return { content: [{ type: 'text', text }], details: data };
};

export function createSkillBuilderRun(options: BuilderRunOptions) {
  let finished: BuilderResult | null = null;
  let lastTestedCode = '';

  const tools: AgentTool<any>[] = [
    {
      name: 'capture_page_snapshot',
      label: '采集页面 DOM 骨架',
      description: '采集当前页面的标题、URL、标题层级、表格、表单和主要可交互按钮的精简骨架。',
      parameters: { type: 'object', properties: {}, required: [] },
      async execute() {
        options.onStep?.({ kind: 'tool_start', name: 'capture_page_snapshot', summary: '采集当前页面结构骨架…' });
        const snap = await options.host.captureSnapshot();
        options.onStep?.({ kind: 'tool_end', name: 'capture_page_snapshot', ok: true, summary: `已采集：${snap.tables.length} 个表格、${snap.forms.length} 个表单、${snap.actions.length} 个交互控件` });
        return textResult(snap);
      },
    },
    {
      name: 'query_dom',
      label: '查询页面 DOM',
      description: '在当前页面按 CSS selector 查询元素，或按可见文字 text 反查包含该文字的元素及其选择器、类名、父级结构。',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS 选择器，例如 ".ant-table-row" 或 "table"' },
          text: { type: 'string', description: '按页面可见文字反查元素，例如 "在场人员" 或 "查询"' },
          limit: { type: 'number', description: '最多返回条数（1-25，默认 10）' },
        },
        required: [],
      },
      async execute(_callId, rawParams) {
        const params = (rawParams ?? {}) as { selector?: string; text?: string; limit?: number };
        const label = params.selector ? `selector="${params.selector}"` : `text="${params.text ?? ''}"`;
        options.onStep?.({ kind: 'tool_start', name: 'query_dom', summary: `探查 DOM（${label}）…` });
        const res = await options.host.queryDom(params) as { total?: number; shown?: number };
        options.onStep?.({ kind: 'tool_end', name: 'query_dom', ok: true, summary: `DOM 探查（${label}）：命中 ${res?.total ?? 0} 个元素` });
        return textResult(res);
      },
    },
    {
      name: 'test_skill',
      label: '沙箱试跑技能',
      description: '在当前页面沙箱编译并校验技能代码；传入 action 时可试跑该只读动作并返回真实结果（写操作会被自动拦截）。',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: '完整的 export default { ... } 技能源码' },
          action: { type: 'string', description: '可选：要试跑的只读 action 名称' },
          argsJson: { type: 'string', description: '可选：传给该 action 的参数 JSON 字符串，例如 "{\"status\":\"在场\"}"' },
          world: { type: 'string', enum: ['USER_SCRIPT', 'MAIN'], description: '执行世界，默认 USER_SCRIPT' },
        },
        required: ['code'],
      },
      async execute(_callId, rawParams) {
        const params = (rawParams ?? {}) as { code: string; action?: string; argsJson?: string; world?: 'USER_SCRIPT' | 'MAIN' };
        let parsedArgs: Record<string, unknown> = {};
        if (params.argsJson?.trim()) {
          try { parsedArgs = JSON.parse(params.argsJson); } catch { /* ignore */ }
        }
        lastTestedCode = params.code;
        const label = params.action ? `试跑动作 ${params.action}` : '编译校验技能';
        options.onStep?.({ kind: 'tool_start', name: 'test_skill', summary: `沙箱${label}…` });
        try {
          const res = await options.host.testSkill({ code: params.code, action: params.action, args: parsedArgs, world: params.world }) as { invoke?: { ok?: boolean; error?: string } };
          const invokeFailed = res?.invoke && res.invoke.ok === false;
          options.onStep?.({
            kind: 'tool_end',
            name: 'test_skill',
            ok: !invokeFailed,
            summary: invokeFailed ? `${label}返回失败：${res.invoke?.error || '未知错误'}` : `${label}成功`,
          });
          return textResult(res);
        } catch (err) {
          const msg = (err as Error).message;
          options.onStep?.({ kind: 'tool_end', name: 'test_skill', ok: false, summary: `${label}报错：${msg}` });
          return textResult({ ok: false, error: msg });
        }
      },
    },
    {
      name: 'finish_skill',
      label: '提交最终技能代码',
      description: '验证通过后提交最终完整的 export default { ... } 技能源码和简要中文说明。',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: '最终完整的 export default { ... } 技能源码' },
          summary: { type: 'string', description: '一句话说明本次生成或修改了什么、试跑验证了什么' },
        },
        required: ['code', 'summary'],
      },
      async execute(_callId, rawParams) {
        const params = (rawParams ?? {}) as { code: string; summary: string };
        finished = { code: extractGeneratedCode(params.code), summary: params.summary };
        options.onStep?.({ kind: 'tool_end', name: 'finish_skill', ok: true, summary: params.summary });
        return textResult({ ok: true, savedToEditor: true });
      },
    },
  ];

  let turn = 0;
  const agent = new Agent({
    initialState: {
      systemPrompt: BUILDER_SYSTEM_PROMPT,
      model: models.model(options.settings),
      thinkingLevel: options.settings.thinking,
      tools,
      messages: [],
    },
    toolExecution: 'sequential',
    shouldStopAfterTurn: () => !!finished || turn >= 10,
    streamFn: models.streamFn(() => options.settings),
    getApiKey: () => options.settings.apiKey,
  });

  agent.subscribe((ev) => {
    if (ev.type === 'turn_start') {
      turn++;
      options.onStep?.({ kind: 'status', text: `第 ${turn} 轮思考与决策中…` });
    } else if (ev.type === 'message_end') {
      const m = ev.message as { role?: string; stopReason?: string; errorMessage?: string; content?: Array<{ type: string; text?: string; name?: string }> };
      if (m.role === 'assistant') {
        const blocks = (m.content ?? []).map((b) => b.type === 'toolCall' ? `tool:${b.name}` : b.type).join(', ');
        console.info('[SkillBuilder] assistant message_end:', m.stopReason, blocks, m.errorMessage || '');
        if (m.stopReason === 'error') {
          options.onStep?.({ kind: 'tool_end', name: 'llm', ok: false, summary: `模型报错：${m.errorMessage || 'unknown'}` });
        }
      }
    }
  });

  const userPrompt = options.mode === 'generate'
    ? [
        '请为当前打开的网页生成一个可直接运行的 MindWire 页面技能。',
        options.instruction?.trim() ? `用户具体需求：${options.instruction.trim()}` : '请先探查页面结构，自动提炼最有价值的 2–5 个读/写动作。',
        '请务必先探查 DOM、再用 test_skill 试跑验证至少一个只读动作，最后调用 finish_skill 交付。',
      ].join('\n\n')
    : [
        '请按用户要求修改下面这个现有的 MindWire 页面技能，并先在页面上核对 DOM、用 test_skill 试跑验证，再调用 finish_skill 提交完整更新代码。',
        `用户修改要求：${options.instruction?.trim() || '优化选择器和可用性'}`,
        `当前技能源码：\n\`\`\`js\n${(options.currentCode || '').trim()}\n\`\`\``,
      ].join('\n\n');

  const promise = (async (): Promise<BuilderResult> => {
    options.onStep?.({ kind: 'status', text: '技能构建智能体已启动…' });
    await agent.prompt(userPrompt);
    if (finished) return finished;

    // 检查是否模型请求失败（pi-agent-core 将错误记在最后一条 assistant 消息的 stopReason=error）
    const last = agent.state.messages.at(-1) as { role?: string; stopReason?: string; errorMessage?: string } | undefined;
    if (last?.role === 'assistant' && last.stopReason === 'error') {
      throw new Error(last.errorMessage || '模型请求失败');
    }
    if (agent.state.errorMessage) {
      throw new Error(agent.state.errorMessage);
    }

    // 兜底：若模型直接输出了代码块而未调用 finish_skill
    const msgs = agent.state.messages;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m?.role !== 'assistant') continue;
      const text = (m.content ?? [])
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      const code = extractGeneratedCode(text);
      if (code && /export\s+default/.test(code)) {
        return { code, summary: '智能体已完成生成，请检查后保存并注入。' };
      }
    }
    if (lastTestedCode) {
      return { code: lastTestedCode, summary: '已采用最近一次试跑的技能代码，请检查后保存。' };
    }
    throw new Error('智能体未返回有效的技能代码');
  })();

  return {
    promise,
    abort: () => agent.abort(),
  };
}
