// 页面侧协议：把业务页的技能暴露给同一浏览器里的 agent 窗口（mindwire/1）。
// 没有服务端、没有 pageToken：信任来自窗口之间的结构关系（parent / opener / 本页嵌的 iframe）+ origin 白名单。
// 一般不直接用它，用 sdk.ts 的 MindWire.init：协议 + 浮层面板一次挂好。
import {
  AFTER_REPLY_DELAY_MS, CALL_TIMEOUT_MS, CONFIRM_ACK_TIMEOUT_MS, CONFIRM_TIMEOUT_MS, PROTOCOL,
  eventData, isMessage, randomId,
  type ConfirmOutcome, type Executor, type ExecutorContext, type InvokeResult, type ListToolsResult, type Message, type PageInfo, type PageState,
} from '../core/wire.ts';
import { skillSet, summarize, type DomainDefinition, type SkillDefinition, type SkillSet, type SkillSummary, type WriteLimit } from '../core/skills.ts';

export type ExposeOptions = {
  bizId: string;
  pageKind?: string;
  displayName?: string;
  /** 按页绑定会话的标识，见 PageInfo.pageId。 */
  pageId?: string;
  /** 允许调用本页技能的 agent origin；'*' 只用于本地演示。 */
  allowOrigins: string[] | '*';
  skills?: SkillDefinition[];
  domains?: DomainDefinition[];
  executor?: Executor;
  /** 写操作频率上限，见 WriteLimit（默认 1 分钟 10 次）。 */
  writeLimit?: WriteLimit;
  /** 页面状态快照（当前路由、选中的记录、筛选条件……），智能体每轮开始时拉一次附给模型。要短：只放模型判断「现在在哪、对着什么」需要的。 */
  state?: () => unknown;
  /** 由 MindWire.init 设置：本页挂了浮层面板。 */
  shell?: boolean;
  /** 本页嵌的、但不在 window.frames 里的智能体窗口（shadow DOM 里的 iframe 不计入 window.frames）。 */
  framePeers?: () => (Window | null | undefined)[];
  log?: (line: string) => void;
  /** 回执发出后、执行 afterReply 之前调用（面板据此收起）。 */
  onAfterReply?: (result: InvokeResult) => void;
};

export type ExposedPage = {
  info: PageInfo;
  /** SPA 换页：更新页面身份并重新通告（instance 不变，在途调用不受影响）。 */
  update(patch: Partial<Pick<PageInfo, 'bizId' | 'pageKind' | 'displayName' | 'pageId' | 'theme' | 'scenes'>>): void;
  /** 追加技能，返回注销函数。智能体每轮开始前重新拉技能清单，下一轮就能用。用 executor 暴露时不可用。 */
  addSkills(skills: SkillDefinition | SkillDefinition[], options?: AddSkillsOptions): () => void;
  removeSkills(ids: string | string[]): void;
  /** 调试：当前登记的技能、登记者、可用性。用 executor 暴露时为空。 */
  skills(): SkillSummary[];
  stop(): void;
  peers(): number;
};

/**
 * 一个页面只暴露一份技能：两份同时在听，智能体握手 / 调用时两边都会回（instance 对不上的那份回「页面已刷新」），
 * 调用就会随机失败。登记在 window 上（Symbol.for），同一页面里打进不同包的 MindWire（page-sdk.js、业务自己打包的、
 * 别的 SDK 内嵌的）也能互相看见。stop() 之后才能重新暴露。
 */
const EXPOSED = Symbol.for('mindwire/1.exposedPage');
/** 页面还没暴露时登记的技能先排在这里，暴露时一并收进去。同样挂在 window 上，各个包共用一份。 */
const PENDING = Symbol.for('mindwire/1.pendingSkills');
type Pending = { skills: SkillDefinition[]; owner?: string; dispose?: () => void; cancelled?: boolean };

export type AddSkillsOptions = {
  /** 登记者（模块名），出现在 id 冲突的报错和 MindWire.skills() 里。 */
  owner?: string;
};
type ExposedHost = { [EXPOSED]?: ExposedPage; [PENDING]?: Pending[] };

/**
 * 模块各自登记技能，不用拿到 init 返回的句柄：页面已暴露就直接追加，还没暴露就排队，等 init / exposePage 时收进去。
 * 返回注销函数（组件卸载、路由离开时调用）。
 */
export function addSkills(skills: SkillDefinition | SkillDefinition[], options: AddSkillsOptions = {}): () => void {
  const host = window as unknown as ExposedHost;
  const page = host[EXPOSED];
  if (page) return page.addSkills(skills, options);
  const entry: Pending = { skills: Array.isArray(skills) ? skills : [skills], ...(options.owner ? { owner: options.owner } : {}) };
  (host[PENDING] ??= []).push(entry);
  return () => {
    entry.cancelled = true;
    if (entry.dispose) entry.dispose();
    else host[PENDING] = (host[PENDING] ?? []).filter((e) => e !== entry);
  };
}

/** 调试：本页当前的技能清单（还没 init 时是排队中的，标 pending）。在控制台敲 MindWire.skills() 看。 */
export function listSkills(): (SkillSummary & { pending?: true })[] {
  const host = window as unknown as ExposedHost;
  const page = host[EXPOSED];
  if (page) return page.skills();
  return (host[PENDING] ?? []).filter((e) => !e.cancelled).flatMap((e) => e.skills.map((s) => ({ ...summarize(s, e.owner), pending: true as const })));
}

/** 页面整体的状态 + 技能各自的状态；页面状态出错记成 { error }，不影响列工具。 */
async function withPageState(result: ListToolsResult, state: (() => unknown) | undefined): Promise<ListToolsResult> {
  if (!state) return result;
  let page: unknown;
  try { page = await state(); } catch (e) { page = { error: (e as Error)?.message || String(e) }; }
  if (page === undefined) return result;
  const prev = (result.state && typeof result.state === 'object' ? result.state : {}) as PageState;
  return { ...result, state: { ...prev, page } satisfies PageState };
}

export function exposePage(options: ExposeOptions): ExposedPage {
  const host = window as unknown as ExposedHost;
  const existing = host[EXPOSED];
  if (existing) {
    const other = options.bizId !== existing.info.bizId;
    console.warn(`[mindwire] 本页已经暴露过页面技能（bizId=${existing.info.bizId}），复用已有实例，这次传入的技能定义不生效；要追加技能用 addSkills`
      + (other ? `；要换成 bizId=${options.bizId}，先 stop() 旧实例，或用 update({ bizId })` : ''));
    return existing;
  }
  if (options.skills && options.executor) throw new Error('skills 和 executor 二选一');
  const set: SkillSet | null = options.executor ? null : skillSet(options.skills ?? [], options.domains, options.writeLimit !== undefined ? { writeLimit: options.writeLimit } : {});
  const executor = options.executor ?? set!.executor;
  const log = options.log ?? ((line: string) => console.debug('[mindwire]', line));
  // 第一方 sessionStorage 跨整页跳转可靠；跨站 iframe 里的 sessionStorage 不可靠，所以由页面来发这个 id
  let tab = '';
  try { tab = sessionStorage.getItem('mindwire.tab') || ''; if (!tab) { tab = randomId(); sessionStorage.setItem('mindwire.tab', tab); } } catch { tab = randomId(); }
  const info: PageInfo = {
    tab,
    instance: randomId(), bizId: options.bizId, pageKind: options.pageKind, displayName: options.displayName,
    url: location.href, title: document.title,
    ...(options.pageId ? { pageId: options.pageId } : {}),
    ...(options.shell ? { shell: true } : {}),
  };
  const current = (): PageInfo => ({ ...info, title: document.title, url: location.href });
  const allowed = (origin: string) => options.allowOrigins === '*' ? /^https?:\/\//.test(origin) : options.allowOrigins.includes(origin);
  // 结构关系上的对端：嵌我的 parent、开我的 opener、我自己嵌的 iframe（agent 面板）。别的窗口一律不理。
  const isStructuralPeer = (source: MessageEventSource | null): source is Window => {
    if (!source || source === window) return false;
    if (source === window.parent || source === window.opener) return true;
    for (let i = 0; i < window.frames.length; i++) if (window.frames[i] === source) return true;
    return !!options.framePeers?.().includes(source as Window);
  };
  // 不依赖全局 Map：老业务页（如 JSP）常覆写 window.Map，改用数组和无原型对象。
  const peers: Array<{ target: Window; origin: string }> = []; // 已握手的对端窗口 → origin
  const setPeer = (target: Window, origin: string) => {
    const existingPeer = peers.find((item) => item.target === target);
    if (existingPeer) existingPeer.origin = origin;
    else peers.push({ target, origin });
  };
  const inflight: Record<string, { controller: AbortController; source: Window }> = Object.create(null);
  const confirms: Record<string, { source: Window; origin: string; acked: () => void; settle: (approved: boolean) => void }> = Object.create(null);
  const send = (target: Window, origin: string, message: Message) => { try { target.postMessage(message, origin); } catch { /* 对端已卸载 */ } };

  const context = (source: Window, origin: string, callId: string, signal: AbortSignal, deadline: number): ExecutorContext => ({
    bizIds: [info.bizId],
    callId,
    signal,
    deadline,
    notify: (tool, event, data) => {
      const json = eventData(data);
      send(source, origin, { mw: PROTOCOL, type: 'event', instance: info.instance, tool, event: String(event), ...(json === undefined ? {} : { data: json }) });
    },
    confirm: (spec) => new Promise<ConfirmOutcome>((resolve) => {
      const confirmId = randomId();
      let ackTimer = 0, doneTimer = 0;
      const finish = (outcome: ConfirmOutcome) => { clearTimeout(ackTimer); clearTimeout(doneTimer); delete confirms[confirmId]; resolve(outcome); };
      // 没 ack 就 fail-closed：宁可做不成，不能没人审就写
      ackTimer = window.setTimeout(() => finish('unavailable'), CONFIRM_ACK_TIMEOUT_MS);
      confirms[confirmId] = {
        source, origin,
        acked: () => { clearTimeout(ackTimer); doneTimer = window.setTimeout(() => finish('timeout'), CONFIRM_TIMEOUT_MS); },
        settle: (approved) => finish(approved ? 'confirmed' : 'rejected'),
      };
      signal.addEventListener('abort', () => finish('rejected'), { once: true });
      send(source, origin, { mw: PROTOCOL, type: 'confirm', id: callId, confirmId, spec: JSON.parse(JSON.stringify(spec)) });
    }),
  });

  /** 跳转类 action：回执先送到，再收起面板、执行跳转。 */
  const after = (result: InvokeResult) => {
    if (!result.afterReply && !result.collapsePanel) return;
    options.onAfterReply?.(result);
    if (result.afterReply) {
      const run = result.afterReply;
      window.setTimeout(() => { try { run(); } catch (e) { console.warn('[mindwire] afterReply 出错', e); } }, AFTER_REPLY_DELAY_MS);
    }
  };

  const onMessage = async (event: MessageEvent) => {
    const data = event.data;
    if (!isMessage(data) || !isStructuralPeer(event.source) || !allowed(event.origin)) return;
    const source = event.source;
    switch (data.type) {
      case 'hello':
        setPeer(source, event.origin);
        send(source, event.origin, { mw: PROTOCOL, type: 'ready', page: current() });
        return;
      case 'cancel': {
        const entry = inflight[data.id];
        if (entry && entry.source === source) entry.controller.abort(new Error('调用已取消'));
        return;
      }
      case 'confirm_ack': case 'confirm_result': {
        const entry = confirms[data.confirmId];
        if (!entry || entry.source !== source || entry.origin !== event.origin) return;
        if (data.type === 'confirm_ack') entry.acked(); else entry.settle(data.approved === true);
        return;
      }
      case 'call': {
        if (data.instance !== info.instance) {
          send(source, event.origin, { mw: PROTOCOL, type: 'reply', id: data.id, ok: false, error: '页面已刷新或跳转，请重新获取工具列表后再调用' });
          return;
        }
        setPeer(source, event.origin);
        const controller = new AbortController();
        const deadline = Date.now() + CALL_TIMEOUT_MS;
        const timer = window.setTimeout(() => controller.abort(new Error('调用超时')), CALL_TIMEOUT_MS);
        inflight[data.id] = { controller, source };
        const ctx = context(source, event.origin, data.id, controller.signal, deadline);
        log(`${data.op} ${data.op === 'invoke' ? String(data.input.tool) : ''} ← ${event.origin}`);
        try {
          if (data.op === 'list_tools') {
            const listed = await executor.listTools({ domain: typeof data.input.domain === 'string' ? data.input.domain : undefined }, ctx);
            // 状态里可能有函数、循环引用：先过一遍 JSON，过不去就只报错，不让整个列工具失败
            let result: ListToolsResult = await withPageState(listed, options.state);
            if (result.state !== undefined) {
              try { result = { ...result, state: JSON.parse(JSON.stringify(result.state)) }; } catch (e) { result = { ...result, state: { error: `状态没法序列化：${(e as Error).message}` } }; }
            }
            send(source, event.origin, { mw: PROTOCOL, type: 'reply', id: data.id, ok: true, result });
          } else {
            const result: InvokeResult = await executor.invoke({ tool: String(data.input.tool ?? ''), args: (data.input.args ?? {}) as Record<string, unknown> }, ctx);
            // afterReply 是函数，不能上线
            send(source, event.origin, { mw: PROTOCOL, type: 'reply', id: data.id, ok: true, result: { data: result.data, ...(result.content ? { content: result.content } : {}) } });
            after(result);
          }
        } catch (error) {
          send(source, event.origin, { mw: PROTOCOL, type: 'reply', id: data.id, ok: false, error: error instanceof Error ? error.message : String(error) });
        } finally { clearTimeout(timer); delete inflight[data.id]; }
        return;
      }
    }
  };
  window.addEventListener('message', onMessage);

  // 主动通告：popup 里跳到同业务另一页、或 iframe 刷新后，agent 不用重新握手就能接上新文档
  const announce = (message: Message) => {
    for (const target of [window.parent !== window ? window.parent : null, window.opener as Window | null]) {
      if (!target) continue;
      if (options.allowOrigins === '*') target.postMessage(message, '*');
      else for (const origin of options.allowOrigins) target.postMessage(message, origin);
    }
    for (const { target: peer, origin } of peers) if (peer !== window.parent && peer !== window.opener) send(peer, origin, message);
  };
  announce({ mw: PROTOCOL, type: 'ready', page: info });
  const onHide = () => { for (const id of Object.keys(inflight)) inflight[id]!.controller.abort(new Error('页面已卸载')); announce({ mw: PROTOCOL, type: 'bye', instance: info.instance }); };
  window.addEventListener('pagehide', onHide);
  // 从 bfcache 回来：文档没变，重新通告即可
  const onShow = (event: PageTransitionEvent) => { if (event.persisted) announce({ mw: PROTOCOL, type: 'ready', page: current() }); };
  window.addEventListener('pageshow', onShow);
  document.documentElement.dataset.mindwireBiz = options.bizId;

  const page: ExposedPage = {
    info,
    peers: () => peers.length,
    update(patch) {
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) delete (info as Record<string, unknown>)[k];
        else (info as Record<string, unknown>)[k] = v;
      }
      document.documentElement.dataset.mindwireBiz = info.bizId;
      announce({ mw: PROTOCOL, type: 'ready', page: current() });
    },
    addSkills(skills, addOptions) {
      if (!set) throw new Error('本页用 executor 暴露技能，追加技能请在 executor 里处理');
      return set.add(skills, addOptions);
    },
    skills: () => set?.summary() ?? [],
    removeSkills(ids) {
      if (!set) throw new Error('本页用 executor 暴露技能，注销技能请在 executor 里处理');
      set.remove(ids);
    },
    stop() {
      window.removeEventListener('message', onMessage); window.removeEventListener('pagehide', onHide); window.removeEventListener('pageshow', onShow);
      offChange?.();
      onHide(); delete document.documentElement.dataset.mindwireBiz;
      if (host[EXPOSED] === page) delete host[EXPOSED];
    },
  };
  // 技能有增删就重新通告：智能体的页面列表马上更新，下一轮拉到新的技能清单
  const offChange = set?.onChange(() => announce({ mw: PROTOCOL, type: 'ready', page: current() }));
  host[EXPOSED] = page;
  // 收下 init 之前排队登记的技能；某一批登记失败（id 冲突等）只跳过那一批
  if (set) {
    for (const entry of host[PENDING] ?? []) {
      if (entry.cancelled) continue;
      try { entry.dispose = set.add(entry.skills, entry.owner ? { owner: entry.owner } : {}); } catch (error) { console.error('[mindwire] 排队登记的技能没收进来：', error); }
    }
    delete host[PENDING];
  }
  return page;
}
