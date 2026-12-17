// 技能构建智能体（Skill Builder Agent）：
// 基于与 MindWire 同内核的 pi-agent-core Agent，自主执行：
//   探索页面 DOM（capture_page_snapshot / query_dom）
//   → 编写或修改标准 MindWire Skill
//   → 在真实页面沙箱试跑验证只读动作与 state()（test_skill，写操作自动拦截）
//   → 报错或结果为空时自动修正
//   → 调用 finish_skill 提交；修改已有技能时，先过回归检查（见 shared/verify.ts），不通过就退回继续改。
import { Agent, type AgentMessage, type AgentTool, type AgentToolResult } from '@earendil-works/pi-agent-core';
import { models, recoverStalled, withUnwrap, type Settings } from '@kinka/mindwire/runtime';
import { extractGeneratedCode } from '../shared/generator.ts';
import type { PageSnapshot } from '../shared/types.ts';
import { analyzeSkill, canRerun, checkRegression, reportText, tryAnalyze, validRecords, type TestOutcome, type VerifiedMap } from '../shared/verify.ts';

export type BuilderStep =
  | { kind: 'tool_start'; name: string; summary: string }
  | { kind: 'tool_end'; name: string; ok: boolean; summary: string }
  | { kind: 'status'; text: string }
  | { kind: 'progress'; text: string };

export type BuilderHost = {
  captureSnapshot(): Promise<PageSnapshot>;
  queryDom(params: { selector?: string; text?: string; limit?: number }): Promise<unknown>;
  testSkill(params: { code: string; action?: string; args?: Record<string, unknown>; world?: 'USER_SCRIPT' | 'MAIN' }): Promise<{ listed?: unknown; invoke?: { data?: unknown } }>;
};

export type BuilderRunOptions = {
  mode: 'generate' | 'refine';
  settings: Settings;
  host: BuilderHost;
  currentCode?: string;
  instruction?: string;
  /** 当前代码上已经验证过的动作 */
  verified?: VerifiedMap;
  /** 最近几次保存的修改说明，新的在前 */
  recentNotes?: string[];
  world?: 'USER_SCRIPT' | 'MAIN';
  /** 草稿每次变化时回调，界面可以实时显示 */
  onDraft?: (code: string) => void;
  onStep?: (step: BuilderStep) => void;
};

export type BuilderResult = {
  code: string;
  summary: string;
  /** 这份代码上验证通过的动作 */
  verified: VerifiedMap;
  /** 和旧版对比的结论；新生成的技能没有 */
  report?: string;
};

const BUILDER_SYSTEM_PROMPT = `你是 MindWire 技能构建智能体（Skill Builder Agent），职责是像资深前端工程师一样为当前真实网页编写或修改高质量的 MindWire 页面技能。

## 工作草稿
- 代码保存在「工作草稿」里，各工具共用这一份。首次写入时把完整源码传给 \`test_skill\` 的 \`code\`；之后一律用 \`edit_skill\` 做局部替换，再调用 \`test_skill\`（不带 code）试跑。
- 记不清草稿现在的内容时用 \`read_skill\` 查看，不要凭记忆重写。

## 工作流（务必高效、简洁，控制在 4–8 轮内完成）
1. **快速探查（最多 3 次 DOM 探查）**：
   - 第 1 步调用 \`capture_page_snapshot\` 了解整体结构。
   - 如需确认表格、分页、筛选器细节，用 \`query_dom\` 最多查 **2–3 次**（把多个选择器用逗号合并到一次查询，例如 \`table.el-table__header thead th, table.el-table__body tbody tr, .el-pagination\`），不要逐个零碎查询。
2. **写精炼代码并沙箱试跑验证**：
   - 新写的代码保持简洁清晰（新技能控制在 80–150 行以内；**修改已有技能时不受此限，绝不为了精简而删改现有代码**）。
   - DOM 探测请用 \`query_dom\`，**不要**用 \`test_skill\` 写临时探测/probe 脚手架；\`test_skill\` 只用来试跑**完整可用的技能**，至少试跑 1 个核心只读 action，确认能取到真实非空数据。
   - 若试跑报错或返回空数据，修正后再试跑一次。
3. **验证通过立刻交付**：
   - \`test_skill\` 返回真实数据后，**立刻调用 \`finish_skill\`** 提交草稿与一句中文摘要（不要只在普通文本里贴代码）。

## MindWire Skill 精确规范（务必严格遵守）
- 纯浏览器 ES2022 JS，无外部 import，以 \`export default { ... }\` 导出。
- 顶层字段：\`id\`（小写 kebab-case，不以下划线开头）、\`name\`、\`description\`、可选 \`state()\`、\`scenes\`、\`actions\`。
- \`scenes\`：2–4 个使用场景，让第一次用的人点一下就能用起来。每项 \`{ label, prompt }\`：
  - \`label\` 是按钮文字，不超过 12 个字，写用户想达成的事（如「找出超时未处理的订单」），不写动作名。
  - \`prompt\` 是点了之后发给智能体的完整的话，说清要什么结果、怎么整理；最好把几个动作串起来，体现这个页面最实用的用法。
  - 第一个必须只读、不用填任何内容就能出结果。需要用户补充的地方写成 \`【订单号】\` 这样的占位。
  - 只能用到已有的动作；新增或删除动作后同步调整。
- 每个 action 对象：
  - \`description\`: string（一句话说明做什么、什么时候用）
  - \`sideEffect\`: \`'none' | 'ui' | 'navigation' | 'write'\`（只读查询用 \`'none'\`，筛选/展开/翻页等界面交互用 \`'ui'\`，修改提交删除等真正写数据用 \`'write'\`）
  - \`params\`: \`Record<string, string>\`（**值必须是纯字符串说明**，例如 \`{ status: '在场状态，如 在场 / 离场', keyword: '人员姓名或编号' }\`；**严禁写成对象**，否则工具说明会出现 \`[object Object]\`！）
  - \`confirm\`: 仅 \`sideEffect: 'write'\` 时提供，\`(params) => ({ title: string, summary: string })\`
  - \`handler(params, ctx)\`: 返回 \`{ ok: true, data }\` 或 \`{ ok: false, error }\`（支持 \`async\`）。
  - \`events\`（可选）: \`Record<string, string>\`，这个动作启动的后台任务会发的通知，通知名 → 什么时候发、带什么数据。
- 长时间任务（播放、导出、批处理，超过 20 秒）：单次调用最多 30 秒，handler 里**不要**一直等。正确写法：
  - 启动任务后立刻返回；在页面里监听真实事件（如 video 的 \`ended\`、MutationObserver），任务完成、失败或停下时都调用 \`ctx.notify('通知名', { 简短结果 })\`，并在该动作的 \`events\` 里声明同名通知。智能体会据此等待并自动继续，期间不消耗 token。
  - 重复启动时先清掉上一次的监听，避免重复通知。
  - 另外提供一个只读的状态动作，返回 \`running\` 之类的明确字段，供核实和定时检查。
- 常见组件库、iframe 与 Shadow DOM 注意：
  - **同源 iframe**：若 \`capture_page_snapshot\` 返回了 \`frames\` 或 \`query_dom\` 结果带 \`frame\` 字段（例如 \`#container\`），说明目标内容在同源 iframe 里！代码里务必通过 \`document.querySelector('#container')?.contentDocument\` 读取和操作元素，不能只查顶层 \`document\`。
  - **跨域 iframe**：若 \`frame\` 以 \`cross-origin:\` 开头，说明目标内容在跨域 iframe 中，无法从顶层读 \`contentDocument\`，应直接按当前 \`document\` 写逻辑并在 \`matches\` 中加入该子 iframe 的 origin（扩展支持 \`allFrames: true\` 直接注入到子 iframe）。
  - \`query_dom\` 可以用 \`>>>\` 逐层进入同源 iframe 或 Shadow DOM，例如 \`#container >>> .btn\`；不写也会自动查所有同源 iframe。\`>>>\` 只能用在 \`query_dom\` 里，技能代码里不能用。
  - **Shadow DOM**：若 \`query_dom\` 结果带 \`shadow\` 字段（例如 \`my-dialog >>> my-form\`），需依次通过 \`host.shadowRoot.querySelector(...)\` 穿透访问内部元素。
  - Element UI 表格常含固定列副本，优先用 \`.el-table__body-wrapper table.el-table__body tbody tr\` 和 \`.el-table__header-wrapper table.el-table__header thead th\`；不要因为多个 \`.el-table__body\` 就报错返回 0。
  - Element UI 下拉框（\`.el-select\`）可点击输入框展开 \`.el-select-dropdown:not([style*="display: none"]) .el-select-dropdown__item\` 按文字点击选择，再点「查询」按钮并等待表格刷新。
  - 若页面有「更多条件」折叠项，请留意其中可能包含日期/年份等筛选字段。
- 禁止硬编码密码或向外部域名发请求。

## 修改已有技能（最重要：不能破坏现有动作）
- 只改用户要求的部分。现有动作的名称、参数、sideEffect、返回结构都保持不变。
- 改公共函数会影响所有用到它的动作。只有个别动作需要新行为时，**新增一个函数**或加带默认值的参数，不要直接改公共函数。
- 提交时会自动和旧版对比：受影响的读取动作会新旧各跑一遍；动作丢失、结果变差、或改到了无法自动验证的动作，都会被退回。
- 被退回时，先把不该动的部分改回去。只有用户的要求确实需要改动那个动作时，才在 \`finish_skill\` 的 \`changes\` 里写明动作名和理由，理由会原样展示给用户。
- 「最近的修改」里的改动是之前修好的问题，不要改回去。`;

const IDLE_TIMEOUT_MS = 60_000;
const TURN_TIMEOUT_MS = 180_000;
const SNAPSHOT_TIMEOUT_MS = 20_000;
const TEST_TIMEOUT_MS = 35_000; // 比页面里的 30 秒略长，让页面先报出原因
const MAX_TURNS = { generate: 12, refine: 16 };
/** 草稿写好了却没提交时，额外给几轮收尾 */
const WRAP_UP_TURNS = 4;

const TOOL_LABELS: Record<string, string> = {
  capture_page_snapshot: '采集页面骨架',
  query_dom: '探查 DOM',
  read_skill: '查看技能草稿',
  edit_skill: '修改技能代码',
  test_skill: '编写并试跑技能代码',
  finish_skill: '提交并做回归检查',
};

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}超时（>${Math.round(ms / 1000)}s），请检查目标页面是否卡顿后重试`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

/** 精简较早轮次的上下文，避免第 4–6 轮后 prompt 体积膨胀导致模型变慢或截断 */
function trimBuilderMessages(messages: AgentMessage[]): AgentMessage[] {
  const keepFrom = Math.max(1, messages.length - 4);
  return messages.map((msg, idx) => {
    if (idx === 0 || idx >= keepFrom) return msg;
    const m = msg as { role?: string; content?: Array<Record<string, unknown>> };
    if (m.role === 'toolResult' && Array.isArray(m.content)) {
      let changed = false;
      const nextContent = m.content.map((b) => {
        if (b.type === 'text' && typeof b.text === 'string' && b.text.length > 1200) {
          changed = true;
          return { ...b, text: `${b.text.slice(0, 900)}\n…（历史探查结果已精简，原长 ${b.text.length} 字符）` };
        }
        return b;
      });
      return changed ? ({ ...msg, content: nextContent } as unknown as AgentMessage) : msg;
    }
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      let changed = false;
      const nextContent = m.content.map((b) => {
        if (b.type === 'toolCall' && b.name === 'test_skill' && b.arguments && typeof b.arguments === 'object') {
          const args = b.arguments as Record<string, unknown>;
          if (typeof args.code === 'string' && args.code.length > 600) {
            changed = true;
            return {
              ...b,
              arguments: { ...args, code: `/* 已写入工作草稿，此处省略 ${args.code.length} 字符；需要时用 read_skill 查看 */` },
            };
          }
        }
        return b;
      });
      return changed ? ({ ...msg, content: nextContent } as unknown as AgentMessage) : msg;
    }
    return msg;
  });
}

/** 没有得到可用的结果，但有一份改到一半的草稿，用户可以自己看看要不要。 */
export class DraftRejected extends Error {
  draft: string;
  constructor(message: string, draft: string) { super(message); this.draft = draft; }
}

const textResult = (data: unknown): AgentToolResult<unknown> => {
  const raw = typeof data === 'string' ? data : JSON.stringify(data, null, 1);
  const text = raw.length > 12_000 ? `${raw.slice(0, 12_000)}\n…（已截断，原长 ${raw.length} 字符）` : raw;
  return { content: [{ type: 'text', text }], details: data };
};

export function createSkillBuilderRun(options: BuilderRunOptions) {
  let finished: BuilderResult | null = null;
  /** 修改前的代码；新生成时为空 */
  const original = options.mode === 'refine' ? (options.currentCode ?? '').trim() : '';
  let draft = original;
  /** 试跑成功过的动作；代码再改动后，指纹对不上的会自动失效 */
  const tested: VerifiedMap = {};
  let userAborted = false;
  let timedOutReason = '';

  const runTest = async (code: string, action?: string, args: Record<string, unknown> = {}, world = options.world) =>
    await withTimeout(options.host.testSkill({ code, action, args, world }), TEST_TIMEOUT_MS, action ? `试跑动作 ${action}` : '编译校验技能');
  const tryTest = async (code: string, action: string, args: Record<string, unknown>): Promise<TestOutcome> => {
    try { return { ok: true, data: (await runTest(code, action, args)).invoke?.data }; } catch (err) { return { ok: false, error: (err as Error).message }; }
  };

  /** 和修改前相比，实现有变化的现有动作 */
  const affected = (): string[] => {
    const now = tryAnalyze(draft)?.actions ?? {};
    return Object.entries(tryAnalyze(original)?.actions ?? {}).filter(([name, info]) => now[name]?.fingerprint !== info.fingerprint).map(([name]) => name);
  };

  /** 提交前的检查；通过才返回结果。 */
  const finalize = async (code: string, summary: string, declared: Record<string, string>): Promise<BuilderResult | { problems: string[] }> => {
    try {
      const info = analyzeSkill(code);
      await runTest(code);
      const passed = validRecords(code, tested);
      if (!original) {
        const reads = Object.keys(info.actions).filter((n) => info.actions[n]!.sideEffect === 'none');
        if (reads.length && !reads.some((n) => passed[n])) return { problems: [`还没有任何读取动作在当前代码上试跑通过，请先用 test_skill 试跑（可选：${reads.join('、')}）`] };
        return { code, summary, verified: passed };
      }
      const report = await checkRegression({ oldCode: original, newCode: code, verified: options.verified ?? {}, declared, test: tryTest });
      if (!report.ok) return { problems: report.problems };
      const verified = { ...report.verified, ...passed };
      report.pending = report.pending.filter((n) => !verified[n]);
      return { code, summary, verified, report: reportText(report) };
    } catch (err) {
      return { problems: [(err as Error).message] };
    }
  };

  const tools: AgentTool<any>[] = [
    {
      name: 'capture_page_snapshot',
      label: '采集页面 DOM 骨架',
      description: '采集当前页面的标题、URL、标题层级、表格、表单和主要可交互按钮的精简骨架。',
      parameters: { type: 'object', properties: {}, required: [] },
      async execute() {
        options.onStep?.({ kind: 'tool_start', name: 'capture_page_snapshot', summary: '采集当前页面结构骨架…' });
        const snap = await withTimeout(options.host.captureSnapshot(), SNAPSHOT_TIMEOUT_MS, '采集页面结构');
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
        const res = await withTimeout(options.host.queryDom(params), SNAPSHOT_TIMEOUT_MS, 'DOM 探查') as { total?: number; shown?: number };
        options.onStep?.({ kind: 'tool_end', name: 'query_dom', ok: true, summary: `DOM 探查（${label}）：命中 ${res?.total ?? 0} 个元素` });
        return textResult(res);
      },
    },
    {
      name: 'read_skill',
      label: '查看技能草稿',
      description: '查看工作草稿的当前源码。代码较长时用 around 只看包含某段文字的部分。',
      parameters: {
        type: 'object',
        properties: { around: { type: 'string', description: '可选：只返回包含这段文字的位置及前后各 40 行' } },
        required: [],
      },
      async execute(_callId, rawParams) {
        const around = String((rawParams as { around?: string })?.around ?? '');
        if (!draft) return textResult({ ok: false, error: '草稿还是空的，先用 test_skill 传入完整源码' });
        const at = around ? draft.indexOf(around) : -1;
        if (around && at < 0) return textResult({ ok: false, error: '草稿里没有这段文字' });
        if (!around) return { content: [{ type: 'text', text: draft }], details: null };
        const line = draft.slice(0, at).split('\n').length - 1;
        return textResult(draft.split('\n').slice(Math.max(0, line - 40), line + 41).join('\n'));
      },
    },
    {
      name: 'edit_skill',
      label: '修改技能草稿',
      description: '对工作草稿做一处或多处精确替换。oldText 必须和草稿完全一致且只出现一次（不够唯一就多带几行上下文）；任何一处对不上，全部不生效。',
      parameters: {
        type: 'object',
        properties: {
          edits: {
            type: 'array',
            items: {
              type: 'object',
              properties: { oldText: { type: 'string', description: '要替换的原文' }, newText: { type: 'string', description: '替换成的内容；留空表示删除' } },
              required: ['oldText', 'newText'],
            },
          },
        },
        required: ['edits'],
      },
      async execute(_callId, rawParams) {
        const edits = (rawParams as { edits?: Array<{ oldText?: string; newText?: string }> })?.edits ?? [];
        const fail = (error: string) => {
          options.onStep?.({ kind: 'tool_end', name: 'edit_skill', ok: false, summary: `修改没有生效：${error}` });
          return textResult({ ok: false, error });
        };
        if (!Array.isArray(edits) || !edits.length) return fail('没有传入 edits');
        let next = draft;
        for (const [i, { oldText = '', newText = '' }] of edits.entries()) {
          const count = oldText ? next.split(oldText).length - 1 : 0;
          if (count !== 1) return fail(`第 ${i + 1} 处的 oldText ${count ? `出现了 ${count} 次，请多带几行上下文` : '在草稿里找不到，请用 read_skill 核对'}`);
          next = next.replace(oldText, () => newText);
        }
        try { analyzeSkill(next); } catch (err) { return fail(`改完后代码有误：${(err as Error).message}`); }
        draft = next;
        options.onDraft?.(draft);
        options.onStep?.({ kind: 'tool_end', name: 'edit_skill', ok: true, summary: `已修改 ${edits.length} 处` });
        const changed = original ? affected() : [];
        const now = original ? analyzeSkill(draft).actions : {};
        const manual = changed.filter((n) => !now[n] || !canRerun(now[n]!));
        return textResult({
          ok: true, ...(original ? { affectedActions: changed } : {}),
          ...(manual.length ? { hint: `${manual.join('、')} 的实现也变了，而且没法自动验证。用户没要求改的，现在就改回去，把新行为放进新函数；确实要改的，提交时在 finish_skill 的 changes 里逐个说明理由` } : {}),
        });
      },
    },
    {
      name: 'test_skill',
      label: '沙箱试跑技能',
      description: '在当前页面沙箱编译并校验工作草稿；传入 action 时试跑该动作并返回真实结果（写操作会被自动拦截）。',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: '仅首次写入时传：完整的 export default { ... } 技能源码。修改已有草稿请用 edit_skill' },
          action: { type: 'string', description: '可选：要试跑的 action 名称' },
          argsJson: { type: 'string', description: '可选：传给该 action 的参数 JSON 字符串，例如 "{\"status\":\"在场\"}"' },
          world: { type: 'string', enum: ['USER_SCRIPT', 'MAIN'], description: '执行世界，默认沿用技能现有设置' },
        },
        required: [],
      },
      async execute(_callId, rawParams) {
        const params = (rawParams ?? {}) as { code?: string; action?: string; argsJson?: string; world?: 'USER_SCRIPT' | 'MAIN' };
        let args: Record<string, unknown> = {};
        if (params.argsJson?.trim()) {
          try { args = JSON.parse(params.argsJson); } catch { return textResult({ ok: false, error: 'argsJson 不是合法的 JSON' }); }
        }
        if (params.code?.trim()) {
          draft = extractGeneratedCode(params.code);
          options.onDraft?.(draft);
        }
        if (!draft) return textResult({ ok: false, error: '草稿还是空的，请在 code 里传入完整源码' });
        const label = params.action ? `试跑动作 ${params.action}` : '编译校验技能';
        options.onStep?.({ kind: 'tool_start', name: 'test_skill', summary: `沙箱${label}…` });
        try {
          const info = analyzeSkill(draft).actions[params.action ?? ''];
          if (info?.confirm && info.sideEffect !== 'write') throw new Error('这个动作写了 confirm，执行后会真的改变业务数据，构建时不试跑。改到它就在 finish_skill 的 changes 里说明，由用户实际使用时确认');
          const res = await runTest(draft, params.action, args, params.world);
          const data = res.invoke?.data as { ok?: unknown } | undefined;
          // 写操作在沙箱里一定被拦下，handler 没有真正执行，不算验证过
          if (params.action && info && info.sideEffect !== 'write' && data?.ok !== false) {
            tested[params.action] = { fingerprint: info.fingerprint, ...(info.sideEffect === 'none' ? { args } : {}), at: Date.now(), by: 'test' };
          }
          options.onStep?.({ kind: 'tool_end', name: 'test_skill', ok: true, summary: `${label}成功` });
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
      description: '提交工作草稿。修改已有技能时会自动和旧版对比，不通过会返回原因，改好后再次提交。',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: '一句话说明本次生成或修改了什么、试跑验证了什么' },
          changes: {
            type: 'array',
            description: '仅当用户的要求确实需要改动或删除某个现有动作时填写',
            items: {
              type: 'object',
              properties: { action: { type: 'string' }, reason: { type: 'string', description: '为什么必须改动，会展示给用户' } },
              required: ['action', 'reason'],
            },
          },
        },
        required: ['summary'],
      },
      async execute(_callId, rawParams) {
        const params = (rawParams ?? {}) as { summary?: string; changes?: Array<{ action?: string; reason?: string }> };
        const declared = Object.fromEntries((Array.isArray(params.changes) ? params.changes : []).map((c) => [String(c.action ?? ''), String(c.reason ?? '')]));
        const summary = String(params.summary ?? '').trim() || '已完成';
        if (!original && !tryAnalyze(draft)?.scenes.length) {
          return textResult({ ok: false, problems: ['还没有使用场景，请按规范补上 scenes（2–4 个）'] });
        }
        options.onStep?.({ kind: 'tool_start', name: 'finish_skill', summary: original ? '与旧版做回归对比…' : '提交前检查…' });
        const outcome = await finalize(draft, summary, declared);
        if ('problems' in outcome) {
          options.onStep?.({ kind: 'tool_end', name: 'finish_skill', ok: false, summary: `未通过检查：${outcome.problems.join('；')}` });
          return textResult({ ok: false, problems: outcome.problems, hint: '先把不该动的部分改回去；只有用户的要求确实需要时，才在 changes 里说明理由' });
        }
        finished = outcome;
        for (const [action, reason] of Object.entries(declared)) options.onStep?.({ kind: 'status', text: `改动了现有动作 ${action}：${reason}` });
        options.onStep?.({ kind: 'tool_end', name: 'finish_skill', ok: true, summary: [summary, outcome.report].filter(Boolean).join('｜') });
        return textResult({ ok: true, savedToEditor: true });
      },
    },
  ];

  let turn = 0;
  let turnLimit = MAX_TURNS[options.mode];
  let inModelTurn = false;
  let turnStartMs = 0;
  let lastActivityMs = 0;
  let phaseLabel = '等待模型响应';
  let receivedChars = 0;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const stopHeartbeat = () => {
    inModelTurn = false;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const emitProgress = () => {
    if (!inModelTurn) return;
    const now = Date.now();
    const elapsedSec = Math.max(1, Math.floor((now - turnStartMs) / 1000));
    const idleMs = now - lastActivityMs;
    if (idleMs >= IDLE_TIMEOUT_MS) {
      timedOutReason = `模型超过 ${Math.round(IDLE_TIMEOUT_MS / 1000)} 秒无新输出，已自动中止（可点击重试或切换更快模型）`;
      stopHeartbeat();
      agent.abort();
      return;
    }
    if (now - turnStartMs >= TURN_TIMEOUT_MS) {
      timedOutReason = `单轮生成超过 ${Math.round(TURN_TIMEOUT_MS / 1000)} 秒，已自动中止（请精简修改要求后重试）`;
      stopHeartbeat();
      agent.abort();
      return;
    }
    const charsHint = receivedChars > 0 ? ` · 已接收 ${receivedChars} 字` : '';
    options.onStep?.({ kind: 'progress', text: `${phaseLabel}（${elapsedSec}s${charsHint}）` });
  };

  const startHeartbeat = () => {
    stopHeartbeat();
    inModelTurn = true;
    turnStartMs = Date.now();
    lastActivityMs = turnStartMs;
    phaseLabel = '等待模型首包响应';
    receivedChars = 0;
    heartbeatTimer = setInterval(emitProgress, 1000);
  };

  const agent = new Agent({
    initialState: {
      systemPrompt: BUILDER_SYSTEM_PROMPT,
      model: models.model(options.settings),
      thinkingLevel: options.settings.thinking,
      tools: tools.map(withUnwrap),
      messages: [],
    },
    toolExecution: 'sequential',
    transformContext: async (messages) => trimBuilderMessages(messages),
    shouldStopAfterTurn: () => !!finished || turn >= turnLimit,
    streamFn: models.streamFn(() => options.settings),
    getApiKey: () => options.settings.apiKey,
  });

  agent.subscribe((ev) => {
    if (ev.type === 'turn_start') {
      turn++;
      options.onStep?.({ kind: 'status', text: `第 ${turn} 轮思考与决策中…` });
      startHeartbeat();
    } else if (ev.type === 'message_update') {
      const m = ev.message as { role?: string; content?: Array<{ type: string; text?: string; thinking?: string; name?: string; arguments?: unknown }> };
      if (m.role !== 'assistant') return;
      lastActivityMs = Date.now();
      const blocks = m.content ?? [];
      const last = blocks.at(-1);
      if (last?.type === 'toolCall') {
        const toolName = last.name || '';
        phaseLabel = TOOL_LABELS[toolName] ? `正在${TOOL_LABELS[toolName]}` : `正在调用 ${toolName}`;
        receivedChars = JSON.stringify(last.arguments ?? {}).length;
      } else if (last?.type === 'thinking') {
        phaseLabel = '模型深度思考中';
        receivedChars = (last.thinking ?? '').length;
      } else if (last?.type === 'text') {
        phaseLabel = '模型生成内容中';
        receivedChars = (last.text ?? '').length;
      }
    } else if (ev.type === 'message_end') {
      const m = ev.message as { role?: string; stopReason?: string; errorMessage?: string; content?: Array<{ type: string; text?: string; name?: string }> };
      if (m.role === 'assistant') {
        stopHeartbeat();
        const blocks = (m.content ?? []).map((b) => b.type === 'toolCall' ? `tool:${b.name}` : b.type).join(', ');
        console.info('[SkillBuilder] assistant message_end:', m.stopReason, blocks, m.errorMessage || '');
        if (m.stopReason === 'error') {
          options.onStep?.({ kind: 'tool_end', name: 'llm', ok: false, summary: `模型报错：${m.errorMessage || 'unknown'}` });
        } else if (m.stopReason === 'length') {
          options.onStep?.({ kind: 'tool_end', name: 'llm', ok: false, summary: '模型输出达到最大长度被截断' });
        }
      }
    } else if (ev.type === 'agent_end') {
      stopHeartbeat();
    }
  });

  const verifiedNames = Object.keys(validRecords(original, options.verified ?? {}));
  const userPrompt = options.mode === 'generate'
    ? [
        '请为当前打开的网页生成一个可直接运行的 MindWire 页面技能。',
        options.instruction?.trim() ? `用户具体需求：${options.instruction.trim()}` : '请先探查页面结构，自动提炼最有价值的 2–5 个读/写动作。',
        '请务必先探查 DOM、再用 test_skill 试跑验证至少一个只读动作，最后调用 finish_skill 交付。',
      ].join('\n\n')
    : [
        '请按用户要求修改下面这个现有的 MindWire 页面技能。源码已经在工作草稿里：先在页面上核对 DOM，用 edit_skill 做最小改动，用 test_skill 试跑改到的动作，再调用 finish_skill 提交。',
        `用户修改要求：${options.instruction?.trim() || '优化选择器和可用性'}`,
        ...(verifiedNames.length ? [`以下动作已经验证过能正常工作，不能破坏：${verifiedNames.join('、')}`] : []),
        ...(options.recentNotes?.length ? [`最近的修改（新的在前）：\n${options.recentNotes.map((n) => `- ${n}`).join('\n')}`] : []),
        `修改前的源码：\n\`\`\`js\n${(options.currentCode || '').trim()}\n\`\`\``,
      ].join('\n\n');

  const promise = (async (): Promise<BuilderResult> => {
    options.onStep?.({ kind: 'status', text: '技能构建智能体已启动…' });
    try {
      await agent.prompt(userPrompt);
      const stop = () => !!finished || userAborted || !!timedOutReason || turn >= turnLimit;
      await recoverStalled(agent, stop);
      // 轮数用完或忘了提交：草稿已经改好的话，让它提交，不要直接作废
      const ended = agent.state.messages.at(-1) as { stopReason?: string } | undefined;
      if (!finished && !userAborted && !timedOutReason && draft && draft !== original && ended?.stopReason !== 'error') {
        turnLimit = turn + WRAP_UP_TURNS;
        options.onStep?.({ kind: 'status', text: '草稿还没提交，提醒模型收尾…' });
        const changed = original ? affected() : [];
        await agent.prompt([
          `草稿还没有提交。不要再探查或试跑，最多还有 ${WRAP_UP_TURNS} 轮，现在就调用 finish_skill。`,
          ...(changed.length ? [`和修改前相比，这些现有动作的实现变了：${changed.join('、')}。用户要求确实需要改的，在 changes 里逐个写明理由；其余的先用 edit_skill 改回去。`] : []),
        ].join('\n'));
        await recoverStalled(agent, stop);
      }
    } finally {
      stopHeartbeat();
    }

    if (userAborted) {
      options.onStep?.({ kind: 'tool_end', name: 'abort', ok: false, summary: '已手动停止' });
      throw new Error('已手动停止');
    }
    if (timedOutReason) {
      options.onStep?.({ kind: 'tool_end', name: 'timeout', ok: false, summary: timedOutReason });
      throw new Error(timedOutReason);
    }
    if (finished) return finished;

    // 检查是否模型请求失败（pi-agent-core 将错误记在最后一条 assistant 消息的 stopReason=error）
    const last = agent.state.messages.at(-1) as { role?: string; stopReason?: string; errorMessage?: string } | undefined;
    if (last?.role === 'assistant' && last.stopReason === 'error') {
      throw new Error(last.errorMessage || '模型请求失败');
    }
    if (agent.state.errorMessage) {
      throw new Error(agent.state.errorMessage);
    }

    // 兜底：模型没有调用 finish_skill。代码块或草稿一样要过检查，不能绕过
    for (const m of [...agent.state.messages].reverse()) {
      if (draft !== original) break;
      if (m?.role !== 'assistant') continue;
      const text = (m.content ?? []).flatMap((b) => b.type === 'text' ? [b.text] : []).join('\n');
      const code = extractGeneratedCode(text);
      if (/export\s+default/.test(code)) { draft = code; break; }
    }
    if (draft && draft !== original) {
      const outcome = await finalize(draft, '智能体没有正常收尾，已采用它最后的草稿，请检查后再保存。', {});
      if (!('problems' in outcome)) {
        options.onStep?.({ kind: 'tool_end', name: 'finish_skill', ok: true, summary: [outcome.summary, outcome.report].filter(Boolean).join('｜') });
        return outcome;
      }
      if (original) throw new DraftRejected(`模型用了 ${turn} 轮仍没有正常提交，最后的草稿也没通过回归检查，已保留原来的代码。${outcome.problems.join('；')}`, draft);
      return { code: draft, summary: `⚠️ 这份代码没有通过检查（${outcome.problems.join('；')}），请修改后再保存。`, verified: {} };
    }
    if (last?.stopReason === 'length') {
      throw new Error('模型输出超过最大长度（maxTokens）被截断，请精简修改要求或在设置中调大 maxTokens 后重试');
    }
    throw new Error('智能体未返回有效的技能代码');
  })();

  return {
    promise,
    abort: () => {
      userAborted = true;
      stopHeartbeat();
      agent.abort();
    },
  };
}
