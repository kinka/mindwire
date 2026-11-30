// 技能定义 → 执行器（listTools / invoke）。
// 两种写法都收：MindWire 自己的 SkillDefinition v2（paramsSchema + sideEffect 必写），
// 以及更宽松的写法（裸 handler、params 自然语言说明、outcome、afterReply、ctx.requestConfirm），
// 方便已有页面 SDK 的技能定义原样交给 MindWire.init。
import {
  CONFIRM_TIMEOUT_ERROR, CONFIRM_UNAVAILABLE_ERROR, REJECTED_ERROR,
  type ConfirmOutcome, type ConfirmSpec, type ContentBlock, type Executor, type InvokeResult, type JsonSchema, type ToolDefinition,
} from './wire.ts';

export type SideEffect = 'none' | 'navigation' | 'ui' | 'write';

/**
 * 写操作的落地状态，和 page-sdk 相同。最要紧的是分清「没提交」和「不知道成没成」：
 * not_submitted 没发出去；committed 已生效；failed 上游明确拒绝、没生效；partial 只做了一部分；unknown 可能已生效，先回读。
 */
export type WriteOutcome = 'not_submitted' | 'committed' | 'failed' | 'partial' | 'unknown';

export type ActionContext = {
  signal: AbortSignal;
  /** 把审批卡发给发起调用的智能体窗口；页面脚本伪造不出确认。 */
  confirm(spec: ConfirmSpec): Promise<ConfirmOutcome>;
  /** page-sdk 的名字，同一个函数。 */
  requestConfirm(spec: ConfirmSpec): Promise<ConfirmOutcome>;
  /** 调用方截止时间（Unix 毫秒）。 */
  deadline: number;
  source: 'mindwire';
};

export type ActionResult = {
  ok: boolean;
  data?: unknown;
  error?: string;
  content?: ContentBlock[];
  /** 只对写操作有意义。 */
  outcome?: WriteOutcome;
  /** 整页跳转类 action：SDK 先把回执发给智能体，再执行它。handler 里直接跳转的话，回执永远发不出去。 */
  afterReply?: () => void;
  /** 回执发出后收起面板（只隐藏，对话继续）。默认：有 afterReply 时收起。 */
  collapsePanel?: boolean;
};

export type ActionHandler = (params: Record<string, unknown>, ctx: ActionContext) => ActionResult | Promise<ActionResult>;

export type ActionDefinition = {
  /** 面向模型的一句话：做什么、什么时候用。 */
  description?: string;
  /** 缺省 none。write 默认先审批再执行。 */
  sideEffect?: SideEffect;
  /** JSON Schema 形式的参数（MindWire 写法），required 会被校验。 */
  paramsSchema?: JsonSchema;
  /** 参数名 → 一句话说明（page-sdk 写法），原样交给模型。 */
  params?: Record<string, string>;
  /** 只对 write 生效：返回审批卡内容；false 表示 handler 自己调 ctx.confirm（先把参数解析成真实对象再审批）。 */
  confirm?: false | ((params: Record<string, unknown>) => ConfirmSpec | Promise<ConfirmSpec>);
  handler: ActionHandler;
};

/** 裸 handler 等价于 { handler, sideEffect: 'none' }。 */
export type SkillAction = ActionHandler | ActionDefinition;

export type DomainDefinition = { id: string; label: string; oneLiner: string };

export type SkillDefinition = {
  id: string;
  name: string;
  description: string;
  domains?: string[];
  actions: Record<string, SkillAction>;
};

const NAME = /^[a-zA-Z0-9_-]{1,48}$/;

const OUTCOME_LABEL: Record<WriteOutcome, string> = {
  not_submitted: '【未提交】',
  committed: '【已生效】',
  failed: '【失败，未生效，可修正参数后重试】',
  partial: '【部分完成，只补缺的部分，不要整体重做】',
  unknown: '【结果未知，可能已生效：先回读核实，不要直接重做】',
};

const EFFECT: Record<SideEffect, string> = {
  none: '', ui: ' [操作页面界面]', write: ' [写操作，需用户确认]',
  navigation: ' [会跳转页面；跳转后面板会重载，对话会自动接上]',
};

/** 审批没通过时回给模型的结果：写明不要换路重试。handler 自己调 ctx.confirm 时也用它。 */
export function notSubmitted(outcome: Exclude<ConfirmOutcome, 'confirmed'>): ActionResult {
  const error = outcome === 'rejected' ? REJECTED_ERROR : outcome === 'timeout' ? CONFIRM_TIMEOUT_ERROR : CONFIRM_UNAVAILABLE_ERROR;
  return { ok: true, data: { ok: false, outcome: 'not_submitted', error } };
}

/** page-sdk 同名函数：handler 里自己审批。 */
export const confirmWrite = (spec: ConfirmSpec, ctx: Pick<ActionContext, 'confirm'>) => ctx.confirm(spec);

const define = (action: SkillAction): ActionDefinition => typeof action === 'function' ? { handler: action } : action;

/** 一个 action 的参数说明行：paramsSchema 的属性和 params 的自然语言说明合在一起。 */
function paramLines(a: ActionDefinition): { signature: string; notes: string[] } {
  const props = (a.paramsSchema?.properties ?? {}) as Record<string, { type?: string; description?: string }>;
  const required = new Set((a.paramsSchema?.required as string[] | undefined) ?? []);
  const names = [...new Set([...Object.keys(props), ...Object.keys(a.params ?? {})])];
  const signature = names.map((k) => props[k] ? `${k}${required.has(k) ? '' : '?'}: ${props[k]!.type ?? 'any'}` : k).join(', ');
  const notes = names.flatMap((k) => {
    const text = [props[k]?.description, a.params?.[k]].filter(Boolean).join('；');
    return text ? [`    ${k}：${text}`] : [];
  });
  return { signature, notes };
}

export function describeSkill(skill: SkillDefinition): ToolDefinition {
  const actions = Object.entries(skill.actions).map(([name, a]) => [name, define(a)] as const);
  const lines = actions.map(([name, a]) => {
    const { signature, notes } = paramLines(a);
    return [`- ${name}(${signature})：${a.description ?? ''}${EFFECT[a.sideEffect ?? 'none'] ?? ''}`, ...notes].join('\n');
  });
  return {
    name: skill.id,
    title: skill.name,
    description: `${skill.description}\nactions:\n${lines.join('\n')}`,
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: actions.map(([name]) => name) },
        params: { type: 'object', description: '所选 action 的参数，见工具说明' },
      },
    },
    annotations: { readOnlyHint: actions.every(([, a]) => (a.sideEffect ?? 'none') === 'none') },
  };
}

/** 成功时 outcome 并进 data，失败时贴在 error 前面（和 page-sdk 一样），模型据此决定要不要回读、重试。 */
export function settle(tool: string, action: string, result: ActionResult): InvokeResult {
  if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') throw new Error(`${tool}.${action} 返回格式不对：需要 { ok, data?, error? }`);
  if (!result.ok) throw new Error(`${result.outcome ? OUTCOME_LABEL[result.outcome] : ''}${result.error || `${tool}.${action} 失败`}`);
  const data = result.outcome
    ? (result.data && typeof result.data === 'object' && !Array.isArray(result.data) ? { outcome: result.outcome, ...result.data } : { outcome: result.outcome, ...(result.data === undefined ? {} : { data: result.data }) })
    : result.data;
  return {
    data, content: result.content,
    ...(result.afterReply ? { afterReply: result.afterReply } : {}),
    ...(result.collapsePanel !== undefined ? { collapsePanel: result.collapsePanel } : {}),
  };
}

export function validateSkills(skills: SkillDefinition[], domains: DomainDefinition[] = []) {
  const ids = new Set<string>();
  const domainIds = new Set(domains.map((d) => d.id));
  for (const skill of skills) {
    if (!NAME.test(skill.id)) throw new Error(`skill id 不合法：${skill.id}`);
    if (ids.has(skill.id)) throw new Error(`skill id 重复：${skill.id}`);
    ids.add(skill.id);
    if (!skill.description) throw new Error(`skill ${skill.id} 缺 description`);
    for (const d of skill.domains ?? []) if (!domainIds.has(d)) throw new Error(`skill ${skill.id} 引用了未注册的领域 ${d}`);
    for (const [name, action] of Object.entries(skill.actions ?? {})) {
      if (!NAME.test(name)) throw new Error(`${skill.id}.${name}：action 名不合法`);
      if (typeof define(action).handler !== 'function') throw new Error(`${skill.id}.${name} 缺 handler`);
    }
  }
}

/** per-skill 展开：一个技能一个工具，action 做 enum。参数说明进 description，不放顶层 oneOf（Anthropic 不收）。 */
export function skillsExecutor(skills: SkillDefinition[], domains: DomainDefinition[] = []): Executor {
  validateSkills(skills, domains);
  const domainIds = new Set(domains.map((d) => d.id));
  return {
    listTools({ domain }) {
      if (domain && !domainIds.has(domain)) throw new Error(`未知领域 ${domain}；可用：${[...domainIds].join(', ') || '（无）'}`);
      const visible = domain ? skills.filter((s) => s.domains?.includes(domain)) : skills;
      return {
        tools: visible.map(describeSkill),
        ...(domains.length ? { domains: domains.map((d) => ({ ...d, skillCount: skills.filter((s) => s.domains?.includes(d.id)).length })) } : {}),
      };
    },
    async invoke({ tool, args }, ctx) {
      const skill = skills.find((s) => s.id === tool);
      if (!skill) throw new Error(`没有技能 ${tool}；可用：${skills.map((s) => s.id).join(', ')}`);
      const actionName = String(args.action ?? '');
      const raw = Object.hasOwn(skill.actions, actionName) ? skill.actions[actionName] : undefined;
      if (!raw) throw new Error(`${tool} 没有 action「${actionName}」；可用：${Object.keys(skill.actions).join(', ')}`);
      const action = define(raw);
      const params = (args.params && typeof args.params === 'object' && !Array.isArray(args.params) ? args.params : {}) as Record<string, unknown>;
      for (const key of (action.paramsSchema?.required as string[] | undefined) ?? []) {
        if (params[key] === undefined || params[key] === '') throw new Error(`${tool}.${actionName} 缺少参数 ${key}`);
      }
      if (action.sideEffect === 'write' && action.confirm !== false) {
        const spec = action.confirm ? await action.confirm(params) : {
          title: `${skill.name}：${actionName}`,
          fields: Object.entries(params).map(([label, value]) => ({ label, value: typeof value === 'string' ? value : JSON.stringify(value) })),
        };
        const outcome = await ctx.confirm(spec);
        if (outcome !== 'confirmed') return { data: notSubmitted(outcome).data };
      }
      ctx.signal.throwIfAborted();
      const actionCtx: ActionContext = { signal: ctx.signal, confirm: ctx.confirm, requestConfirm: ctx.confirm, deadline: ctx.deadline, source: 'mindwire' };
      return settle(tool, actionName, await action.handler(params, actionCtx));
    },
  };
}
