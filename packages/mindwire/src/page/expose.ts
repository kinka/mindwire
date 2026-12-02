// 页面侧协议：把业务页的技能暴露给同一浏览器里的 agent 窗口（mindwire/1）。
// 没有服务端、没有 pageToken：信任来自窗口之间的结构关系（parent / opener / 本页嵌的 iframe）+ origin 白名单。
// 一般不直接用它，用 sdk.ts 的 MindWire.init：协议 + 浮层面板一次挂好。
import {
  AFTER_REPLY_DELAY_MS, CALL_TIMEOUT_MS, CONFIRM_ACK_TIMEOUT_MS, CONFIRM_TIMEOUT_MS, PROTOCOL,
  isMessage, randomId,
  type ConfirmOutcome, type Executor, type ExecutorContext, type InvokeResult, type ListToolsResult, type Message, type PageInfo,
} from '../core/wire.ts';
import { skillsExecutor, type DomainDefinition, type SkillDefinition } from '../core/skills.ts';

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
  stop(): void;
  peers(): number;
};

/**
 * 一个页面只暴露一份技能：两份同时在听，智能体握手 / 调用时两边都会回（instance 对不上的那份回「页面已刷新」），
 * 调用就会随机失败。登记在 window 上（Symbol.for），同一页面里打进不同包的 MindWire（page-sdk.js、业务自己打包的、
 * 别的 SDK 内嵌的）也能互相看见。stop() 之后才能重新暴露。
 */
const EXPOSED = Symbol.for('mindwire/1.exposedPage');
type ExposedHost = { [EXPOSED]?: ExposedPage };

export function exposePage(options: ExposeOptions): ExposedPage {
  const host = window as unknown as ExposedHost;
  const existing = host[EXPOSED];
  if (existing) {
    const other = options.bizId !== existing.info.bizId;
    console.warn(`[mindwire] 本页已经暴露过页面技能（bizId=${existing.info.bizId}），复用已有实例，这次传入的技能定义不生效`
      + (other ? `；要换成 bizId=${options.bizId}，先 stop() 旧实例，或用 update({ bizId })` : ''));
    return existing;
  }
  if (!!options.skills === !!options.executor) throw new Error('skills 和 executor 二选一');
  const executor = options.executor ?? skillsExecutor(options.skills!, options.domains);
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
  const peers = new Map<Window, string>(); // 已握手的对端窗口 → origin
  const inflight = new Map<string, { controller: AbortController; source: Window }>();
  const confirms = new Map<string, { source: Window; origin: string; acked: () => void; settle: (approved: boolean) => void }>();
  const send = (target: Window, origin: string, message: Message) => { try { target.postMessage(message, origin); } catch { /* 对端已卸载 */ } };

  const context = (source: Window, origin: string, callId: string, signal: AbortSignal, deadline: number): ExecutorContext => ({
    bizIds: [info.bizId],
    signal,
    deadline,
    confirm: (spec) => new Promise<ConfirmOutcome>((resolve) => {
      const confirmId = randomId();
      let ackTimer = 0, doneTimer = 0;
      const finish = (outcome: ConfirmOutcome) => { clearTimeout(ackTimer); clearTimeout(doneTimer); confirms.delete(confirmId); resolve(outcome); };
      // 没 ack 就 fail-closed：宁可做不成，不能没人审就写
      ackTimer = window.setTimeout(() => finish('unavailable'), CONFIRM_ACK_TIMEOUT_MS);
      confirms.set(confirmId, {
        source, origin,
        acked: () => { clearTimeout(ackTimer); doneTimer = window.setTimeout(() => finish('timeout'), CONFIRM_TIMEOUT_MS); },
        settle: (approved) => finish(approved ? 'confirmed' : 'rejected'),
      });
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
        peers.set(source, event.origin);
        send(source, event.origin, { mw: PROTOCOL, type: 'ready', page: current() });
        return;
      case 'cancel': {
        const entry = inflight.get(data.id);
        if (entry && entry.source === source) entry.controller.abort(new Error('调用已取消'));
        return;
      }
      case 'confirm_ack': case 'confirm_result': {
        const entry = confirms.get(data.confirmId);
        if (!entry || entry.source !== source || entry.origin !== event.origin) return;
        if (data.type === 'confirm_ack') entry.acked(); else entry.settle(data.approved === true);
        return;
      }
      case 'call': {
        if (data.instance !== info.instance) {
          send(source, event.origin, { mw: PROTOCOL, type: 'reply', id: data.id, ok: false, error: '页面已刷新或跳转，请重新获取工具列表后再调用' });
          return;
        }
        peers.set(source, event.origin);
        const controller = new AbortController();
        const deadline = Date.now() + CALL_TIMEOUT_MS;
        const timer = window.setTimeout(() => controller.abort(new Error('调用超时')), CALL_TIMEOUT_MS);
        inflight.set(data.id, { controller, source });
        const ctx = context(source, event.origin, data.id, controller.signal, deadline);
        log(`${data.op} ${data.op === 'invoke' ? String(data.input.tool) : ''} ← ${event.origin}`);
        try {
          if (data.op === 'list_tools') {
            const result: ListToolsResult = await executor.listTools({ domain: typeof data.input.domain === 'string' ? data.input.domain : undefined }, ctx);
            send(source, event.origin, { mw: PROTOCOL, type: 'reply', id: data.id, ok: true, result });
          } else {
            const result: InvokeResult = await executor.invoke({ tool: String(data.input.tool ?? ''), args: (data.input.args ?? {}) as Record<string, unknown> }, ctx);
            // afterReply 是函数，不能上线
            send(source, event.origin, { mw: PROTOCOL, type: 'reply', id: data.id, ok: true, result: { data: result.data, ...(result.content ? { content: result.content } : {}) } });
            after(result);
          }
        } catch (error) {
          send(source, event.origin, { mw: PROTOCOL, type: 'reply', id: data.id, ok: false, error: error instanceof Error ? error.message : String(error) });
        } finally { clearTimeout(timer); inflight.delete(data.id); }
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
    for (const [peer, origin] of peers) if (peer !== window.parent && peer !== window.opener) send(peer, origin, message);
  };
  announce({ mw: PROTOCOL, type: 'ready', page: info });
  const onHide = () => { for (const { controller } of inflight.values()) controller.abort(new Error('页面已卸载')); announce({ mw: PROTOCOL, type: 'bye', instance: info.instance }); };
  window.addEventListener('pagehide', onHide);
  // 从 bfcache 回来：文档没变，重新通告即可
  const onShow = (event: PageTransitionEvent) => { if (event.persisted) announce({ mw: PROTOCOL, type: 'ready', page: current() }); };
  window.addEventListener('pageshow', onShow);
  document.documentElement.dataset.mindwireBiz = options.bizId;

  const page: ExposedPage = {
    info,
    peers: () => peers.size,
    update(patch) {
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) delete (info as Record<string, unknown>)[k];
        else (info as Record<string, unknown>)[k] = v;
      }
      document.documentElement.dataset.mindwireBiz = info.bizId;
      announce({ mw: PROTOCOL, type: 'ready', page: current() });
    },
    stop() {
      window.removeEventListener('message', onMessage); window.removeEventListener('pagehide', onHide); window.removeEventListener('pageshow', onShow);
      onHide(); delete document.documentElement.dataset.mindwireBiz;
      if (host[EXPOSED] === page) delete host[EXPOSED];
    },
  };
  host[EXPOSED] = page;
  return page;
}
