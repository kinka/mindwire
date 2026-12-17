// 技能定义 → 执行器（listTools / invoke）。
// 两种写法都收：MindWire 自己的 SkillDefinition v2（paramsSchema + sideEffect 必写），
// 以及更宽松的写法（裸 handler、params 自然语言说明、outcome、afterReply、ctx.requestConfirm），
// 方便已有页面 SDK 的技能定义原样交给 MindWire.init。
import {
  CONFIRM_TIMEOUT_ERROR, CONFIRM_UNAVAILABLE_ERROR, REJECTED_ERROR,
  type ConfirmOutcome, type ConfirmSpec, type ContentBlock, type Executor, type InvokeResult, type JsonSchema, type PageState, type ToolDefinition,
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
  /** 这次调用的 id（智能体发起调用时生成），写进业务后端日志，和智能体侧的会话记录对得上。 */
  callId: string;
  /** 这次调用前用户有没有在审批卡上点确认（handler 自己调 ctx.confirm 的，以 handler 里的结果为准）。 */
  confirmed: boolean;
  /**
   * 发给业务后端的请求头：标明「这是智能体发起的」，后端据此单独限权、限流、记审计。
   * fetch(url, { headers: { ...ctx.headers, ... } })
   */
  headers: Record<string, string>;
  /**
   * 主动通知智能体：动作已经返回、后台任务后来才完成时用（播完、导出好了）。通知名要写在 action 的 events 里。
   * 宿主不支持唤醒时什么也不做。
   */
  notify(event: string, data?: unknown): void;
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
  /** 这个动作启动的后台任务会发哪些通知（ctx.notify）：通知名 → 什么时候发、带什么数据。 */
  events?: Record<string, string>;
  /** 只对 write 生效：返回审批卡内容；false 表示 handler 自己调 ctx.confirm（先把参数解析成真实对象再审批）。 */
  confirm?: false | ((params: Record<string, unknown>) => ConfirmSpec | Promise<ConfirmSpec>);
  /** 当前能不能用，每次列工具、调用时现算：false 不给模型看；字符串是暂不可用的原因（模型看得到，调用会被拒）。 */
  available?: Availability;
  handler: ActionHandler;
};

/** true 可用；false 隐藏；字符串表示暂不可用及原因。函数抛错按暂不可用处理，原因是错误信息。 */
export type Availability = () => boolean | string;

/** 裸 handler 等价于 { handler, sideEffect: 'none' }。 */
export type SkillAction = ActionHandler | ActionDefinition;

export type DomainDefinition = { id: string; label: string; oneLiner: string };

export type SkillDefinition = {
  id: string;
  name: string;
  description: string;
  domains?: string[];
  /** 同 ActionDefinition.available，作用于整个技能。 */
  available?: Availability;
  /** 这个技能相关的页面状态（当前选中的单据、筛选条件……），每轮开始时附给模型。要短，别放整张表。 */
  state?: () => unknown;
  /** 给用户看的使用场景，不给模型：label 是按钮文字，prompt 是点了之后发给智能体的话（含【待填内容】时只填进输入框）。 */
  scenes?: { label: string; prompt: string }[];
  actions: Record<string, SkillAction>;
};

/**
 * 写操作频率上限（本页内计数，智能体改不了）：windowMs 内最多 max 次写操作，超了直接拒绝、不进审批。
 * 默认 1 分钟 10 次；false 关闭。审批卡挡的是「每一次」，这个挡的是「一通连续调用」。
 */
export type WriteLimit = { max: number; windowMs: number } | false;
export const DEFAULT_WRITE_LIMIT = { max: 10, windowMs: 60_000 };

/** 智能体发起的请求带的请求头名。 */
export const AGENT_HEADERS = { source: 'x-mindwire-source', call: 'x-mindwire-call', confirmed: 'x-mindwire-confirmed' } as const;

/** 调试用的技能清单：MindWire.skills() / page.skills()。 */
export type SkillSummary = {
  id: string;
  name: string;
  owner?: string;
  domains?: string[];
  available: boolean | string;
  actions: { name: string; sideEffect: SideEffect; available: boolean | string }[];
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
  const required = (a.paramsSchema?.required as string[] | undefined) ?? [];
  const names: string[] = [];
  for (const k of [...Object.keys(props), ...Object.keys(a.params ?? {})]) if (!names.includes(k)) names.push(k);
  const signature = names.map((k) => props[k] ? `${k}${required.includes(k) ? '' : '?'}: ${props[k]!.type ?? 'any'}` : k).join(', ');
  const notes = names.flatMap((k) => {
    const text = [props[k]?.description, a.params?.[k]].filter(Boolean).join('；');
    return text ? [`    ${k}：${text}`] : [];
  });
  return { signature, notes };
}

/** 现算 available：true / false / 原因。抛错按暂不可用，原因是错误信息。 */
export function availability(fn: Availability | undefined): boolean | string {
  if (!fn) return true;
  try {
    const v = fn();
    if (typeof v === 'string') return v.trim() || false;
    return v !== false;
  } catch (e) {
    return (e as Error)?.message || String(e) || false;
  }
}

const unavailable = (reason: string) => `【暂不可用：${reason}】`;

/** 技能当前对模型可见的样子；整个技能或全部 action 都是 false 时返回 null（不列出）。 */
export function describeSkill(skill: SkillDefinition): ToolDefinition;
export function describeSkill(skill: SkillDefinition, options: { live: true }): ToolDefinition | null;
export function describeSkill(skill: SkillDefinition, options?: { live: true }): ToolDefinition | null {
  const live = !!options?.live;
  const skillAvail = live ? availability(skill.available) : true;
  if (skillAvail === false) return null;
  const actions = Object.entries(skill.actions)
    .map(([name, a]) => [name, define(a)] as const)
    .map(([name, a]) => [name, a, live ? availability(a.available) : true] as const)
    .filter(([, , avail]) => avail !== false);
  if (live && !actions.length) return null;
  const lines = actions.map(([name, a, avail]) => {
    const { signature, notes } = paramLines(a);
    const tag = typeof avail === 'string' ? unavailable(avail) : '';
    return [`- ${name}(${signature})：${a.description ?? ''}${EFFECT[a.sideEffect ?? 'none'] ?? ''}${tag}`, ...notes, ...Object.entries(a.events ?? {}).map(([event, when]) => `    完成通知 ${event}：${when}`)].join('\n');
  });
  const head = typeof skillAvail === 'string' ? `${unavailable(skillAvail)}${skill.description}` : skill.description;
  return {
    name: skill.id,
    title: skill.name,
    description: `${head}\nactions:\n${lines.join('\n')}`,
    ...(skill.domains?.length ? { domains: [...skill.domains] } : {}),
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: actions.map(([name]) => name) },
        params: { type: 'object', description: '所选 action 的参数，见工具说明' },
      },
    },
    actions: actions.map(([name, a]) => ({ name, sideEffect: a.sideEffect ?? 'none' })),
    ...(actions.some(([, a]) => a.events) ? { events: Object.assign({}, ...actions.map(([, a]) => a.events ?? {})) as Record<string, string> } : {}),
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
  const ids: Record<string, true> = Object.create(null);
  const domainIds: Record<string, true> = Object.create(null);
  for (const d of domains) domainIds[d.id] = true;
  for (const skill of skills) {
    if (!NAME.test(skill.id)) throw new Error(`skill id 不合法：${skill.id}`);
    if (ids[skill.id]) throw new Error(`skill id 重复：${skill.id}`);
    ids[skill.id] = true;
    if (!skill.description) throw new Error(`skill ${skill.id} 缺 description`);
    for (const d of skill.domains ?? []) if (!domainIds[d]) throw new Error(`skill ${skill.id} 引用了未注册的领域 ${d}`);
    for (const [name, action] of Object.entries(skill.actions ?? {})) {
      if (!NAME.test(name)) throw new Error(`${skill.id}.${name}：action 名不合法`);
      if (typeof define(action).handler !== 'function') throw new Error(`${skill.id}.${name} 缺 handler`);
    }
  }
}

/** per-skill 展开：一个技能一个工具，action 做 enum。参数说明进 description，不放顶层 oneOf（Anthropic 不收）。 */
export function skillsExecutor(skills: SkillDefinition[], domains: DomainDefinition[] = [], options: { writeLimit?: WriteLimit } = {}): Executor {
  validateSkills(skills, domains);
  return executorOver(() => skills, domains, options.writeLimit);
}

/**
 * 可增删的技能集合：复杂页面里各模块（路由、组件、微前端子应用）各自登记自己的技能，卸载时注销。
 * add 返回的注销函数只撤掉它自己登记的那几个对象：同一个 id 后来被别人重新登记，旧的注销函数不会误删。
 */
export type SkillSet = {
  /** owner：登记者的名字（模块名），出现在重复报错和调试清单里，方便查是谁登记的。 */
  add(skills: SkillDefinition | SkillDefinition[], options?: { owner?: string }): () => void;
  remove(ids: string | string[]): void;
  list(): SkillDefinition[];
  /** 调试清单：每个技能的登记者、当前可用性、各 action。 */
  summary(): SkillSummary[];
  /** 技能有增删时回调（同一轮事件里的多次增删合并成一次）。 */
  onChange(listener: () => void): () => void;
  executor: Executor;
};

export function skillSet(initial: SkillDefinition[] = [], domains: DomainDefinition[] = [], options: { owner?: string; writeLimit?: WriteLimit } = {}): SkillSet {
  validateSkills(initial, domains);
  let skills = [...initial];
  const owners = new WeakMap<SkillDefinition, string>();
  if (options.owner) for (const s of initial) owners.set(s, options.owner);
  const listeners: Array<() => void> = [];
  let queued = false;
  const changed = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; for (const l of [...listeners]) l(); });
  };
  return {
    add(input, { owner } = {}) {
      const added = Array.isArray(input) ? input : [input];
      if (!added.length) return () => {};
      for (const s of added) {
        const taken = skills.find((t) => t.id === s?.id);
        if (!taken) continue;
        const by = owners.get(taken);
        throw new Error(`skill id 重复：${s.id} 已经${by ? `被「${by}」` : ''}登记过${owner ? `（这次是「${owner}」）` : ''}；同一页面里各模块的 skill id 要互不相同（建议加模块前缀），或先注销旧的`);
      }
      validateSkills([...skills, ...added], domains);
      if (owner) for (const s of added) owners.set(s, owner);
      skills = [...skills, ...added];
      changed();
      return () => {
        const before = skills.length;
        skills = skills.filter((s) => !added.includes(s));
        if (skills.length !== before) changed();
      };
    },
    remove(ids) {
      const drop = Array.isArray(ids) ? ids : [ids];
      const before = skills.length;
      skills = skills.filter((s) => !drop.includes(s.id));
      if (skills.length !== before) changed();
    },
    list: () => [...skills],
    summary: () => skills.map((s) => summarize(s, owners.get(s))),
    onChange(listener) {
      if (!listeners.includes(listener)) listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    executor: executorOver(() => skills, domains, options.writeLimit),
  };
}

export function summarize(skill: SkillDefinition, owner?: string): SkillSummary {
  return {
    id: skill.id,
    name: skill.name,
    ...(owner ? { owner } : {}),
    ...(skill.domains?.length ? { domains: [...skill.domains] } : {}),
    available: availability(skill.available),
    actions: Object.entries(skill.actions).map(([name, raw]) => {
      const a = define(raw);
      return { name, sideEffect: a.sideEffect ?? 'none', available: availability(a.available) };
    }),
  };
}

/** 技能自带的状态快照；抛错的记成 { error }，不影响别的。 */
async function skillStates(skills: SkillDefinition[]): Promise<Record<string, unknown> | undefined> {
  const entries = await Promise.all(skills.filter((s) => s.state).map(async (s): Promise<[string, unknown] | null> => {
    try {
      const value: unknown = await s.state!();
      return value === undefined ? null : [s.id, value];
    } catch (e) {
      return [s.id, { error: (e as Error)?.message || String(e) }];
    }
  }));
  const found = entries.filter((e) => e !== null);
  return found.length ? Object.fromEntries(found) : undefined;
}

function executorOver(current: () => SkillDefinition[], domains: DomainDefinition[], writeLimit: WriteLimit = DEFAULT_WRITE_LIMIT): Executor {
  const domainIds = domains.map((d) => d.id);
  let writes: number[] = []; // 最近写操作的时间
  const overLimit = () => {
    if (!writeLimit) return false;
    const now = Date.now();
    writes = writes.filter((t) => now - t < writeLimit.windowMs);
    return writes.length >= writeLimit.max;
  };
  return {
    async listTools({ domain }) {
      const skills = current();
      if (domain && !domainIds.includes(domain)) throw new Error(`未知领域 ${domain}；可用：${domainIds.join(', ') || '（无）'}`);
      const visible = domain ? skills.filter((s) => s.domains?.includes(domain)) : skills;
      const tools = visible.map((s) => describeSkill(s, { live: true })).filter((t): t is ToolDefinition => !!t);
      const states = await skillStates(visible.filter((s) => tools.some((t) => t.name === s.id)));
      return {
        tools,
        ...(domains.length ? { domains: domains.map((d) => ({ ...d, skillCount: tools.filter((t) => t.domains?.includes(d.id)).length })) } : {}),
        ...(states ? { state: { skills: states } satisfies PageState } : {}),
      };
    },
    async invoke({ tool, args }, ctx) {
      const skills = current();
      const skill = skills.find((s) => s.id === tool);
      if (!skill) throw new Error(`没有技能 ${tool}；可用：${skills.map((s) => s.id).join(', ')}`);
      const skillAvail = availability(skill.available);
      if (skillAvail !== true) throw new Error(`${tool} 现在不可用${typeof skillAvail === 'string' ? `：${skillAvail}` : ''}`);
      const actionName = String(args.action ?? '');
      const raw = Object.hasOwn(skill.actions, actionName) ? skill.actions[actionName] : undefined;
      if (!raw) throw new Error(`${tool} 没有 action「${actionName}」；可用：${Object.keys(skill.actions).join(', ')}`);
      const action = define(raw);
      const actionAvail = availability(action.available);
      if (actionAvail !== true) throw new Error(`${tool}.${actionName} 现在不可用${typeof actionAvail === 'string' ? `：${actionAvail}` : ''}`);
      const params = (args.params && typeof args.params === 'object' && !Array.isArray(args.params) ? args.params : {}) as Record<string, unknown>;
      for (const key of (action.paramsSchema?.required as string[] | undefined) ?? []) {
        if (params[key] === undefined || params[key] === '') throw new Error(`${tool}.${actionName} 缺少参数 ${key}`);
      }
      const write = action.sideEffect === 'write';
      if (write && overLimit()) {
        const { max, windowMs } = writeLimit as { max: number; windowMs: number };
        throw new Error(`写操作太频繁：${Math.round(windowMs / 1000)} 秒内最多 ${max} 次，这次没有执行（未提交）。不要继续重试，先向用户说明已做了哪些、还剩哪些，请用户稍后再让你继续`);
      }
      let confirmed = false;
      if (write && action.confirm !== false) {
        const spec = action.confirm ? await action.confirm(params) : {
          title: `${skill.name}：${actionName}`,
          fields: Object.entries(params).map(([label, value]) => ({ label, value: typeof value === 'string' ? value : JSON.stringify(value) })),
        };
        const outcome = await ctx.confirm(spec);
        if (outcome !== 'confirmed') return { data: notSubmitted(outcome).data };
        confirmed = true;
      }
      ctx.signal.throwIfAborted();
      if (write) writes.push(Date.now());
      const callId = ctx.callId ?? '';
      const headers = { [AGENT_HEADERS.source]: 'agent', ...(callId ? { [AGENT_HEADERS.call]: callId } : {}), [AGENT_HEADERS.confirmed]: confirmed ? 'yes' : 'no' };
      const actionCtx: ActionContext = { signal: ctx.signal, confirm: ctx.confirm, requestConfirm: ctx.confirm, deadline: ctx.deadline, source: 'mindwire', callId, confirmed, headers, notify: (event, data) => ctx.notify?.(skill.id, event, data) };
      return settle(tool, actionName, await action.handler(params, actionCtx));
    },
  };
}
