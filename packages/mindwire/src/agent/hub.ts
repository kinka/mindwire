// agent 侧：管理同一浏览器里能直接通信的业务页（嵌入的 iframe、自己打开的弹窗、嵌着自己的父页）。
// 对上层暴露的仍是 PageWire 的 listTools / invoke 形状，只是多了一层 page 寻址。
import { t } from '../core/i18n.ts';
import { originAllowed } from '../core/origins.ts';
import {
  CALL_TIMEOUT_MS, PROTOCOL, isMessage, randomId,
  type AgentState, type ConfirmSpec, type InvokeResult, type ListToolsResult, type Message, type PageInfo,
} from '../core/wire.ts';

/** 父页（MindWire.init 挂的浮层）请智能体填入 / 发送输入框。 */
export type ComposeEvent = CustomEvent<{ text: string; send: boolean; page: PageConn }>;

/** 技能的 ctx.notify：动作返回之后页面主动发来的通知。 */
export type SkillEventMessage = CustomEvent<{ page: PageConn; tool: string; event: string; data?: string }>;

export type Channel = 'iframe' | 'popup' | 'parent' | 'opener';

/** 不讲 mindwire/1 的页面（例如别的页面 SDK 的私有协议）由适配器实现这两个方法，挂进 hub 后对上层一视同仁。 */
export type Driver = {
  protocol: string;
  listTools(domain?: string): Promise<ListToolsResult>;
  invoke(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<InvokeResult>;
};

export type PageConn = {
  /** 模型可见的短句柄：bizId，同业务多页时加 -2、-3 */
  key: string;
  info: PageInfo;
  channel: Channel;
  origin: string;
  window: Window;
  /** iframe 通道才有 */
  frame?: HTMLIFrameElement;
  tools?: ListToolsResult;
  driver?: Driver;
};

type Pending = { resolve(value: unknown): void; reject(error: Error): void; target: Window; instance: string; timer: number };
type Known = { window: Window; origin: string; channel: Channel; frame?: HTMLIFrameElement };

export type HubOptions = {
  /** 允许连接的业务页 origin，可用通配（https://*.example.com:*，见 core/origins.ts）；'*' 只用于本地演示 */
  allowOrigins: string[] | '*';
  /** 写操作审批 UI。返回 true 才执行。 */
  confirm(spec: ConfirmSpec, page: PageConn): Promise<boolean>;
  /** 只接这些业务的页面（智能体 profile 的 bizIds）；不填不限。 */
  bizIds?: string[];
};

export class PageHub extends EventTarget {
  private known: Known[] = [];
  private pages = new Map<string, PageConn>(); // instance → conn
  private pending = new Map<string, Pending>();
  private watch = 0;

  constructor(private options: HubOptions) {
    super();
    window.addEventListener('message', this.onMessage);
    // 嵌在业务页里（面板模式）或被业务页打开：直接把 parent / opener 当候选对端
    if (window.parent !== window) this.track(window.parent, '*', 'parent');
    if (window.opener) this.track(window.opener as Window, '*', 'opener');
    this.watch = window.setInterval(() => this.sweep(), 1000);
  }

  list(): PageConn[] { return [...this.pages.values()]; }
  get(key: string): PageConn | undefined { return this.list().find((p) => p.key === key); }

  /** 在 container 里嵌入业务页。 */
  embed(url: string, container: HTMLElement): HTMLIFrameElement {
    const target = new URL(url, location.href);
    this.check(target.origin);
    const frame = document.createElement('iframe');
    frame.src = target.href;
    frame.title = target.host;
    container.append(frame);
    this.track(frame.contentWindow!, target.origin, 'iframe', frame);
    return frame;
  }

  /** 弹窗打开业务页。必须在用户手势里调用，否则浏览器拦截——所以不暴露给模型。 */
  open(url: string): Window {
    const target = new URL(url, location.href);
    this.check(target.origin);
    // 不能 noopener：要拿到窗口引用。业务页靠 origin 白名单 + opener 关系判断是否信任我们。
    const win = window.open(target.href, '_blank');
    if (!win) throw new Error(t('弹窗被浏览器拦截了，请允许本站弹出窗口', 'The browser blocked the popup; allow popups for this site'));
    this.track(win, target.origin, 'popup');
    return win;
  }

  close(key: string) {
    const page = this.get(key); if (!page) return;
    if (page.channel === 'iframe') page.frame?.remove();
    if (page.channel === 'popup') page.window.close();
    this.known = this.known.filter((k) => k.window !== page.window);
    this.drop(page.info.instance, '页面已关闭');
  }

  async listTools(key: string, domain?: string): Promise<ListToolsResult> {
    const page = this.require(key);
    const result = page.driver ? await page.driver.listTools(domain) : await this.call(page, 'list_tools', domain ? { domain } : {}) as ListToolsResult;
    page.tools = result;
    this.changed();
    return result;
  }

  async invoke(key: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<InvokeResult> {
    const page = this.require(key);
    return page.driver ? await page.driver.invoke(tool, args, signal) : await this.call(page, 'invoke', { tool, args }, signal) as InvokeResult;
  }

  /** 挂接由适配器驱动的页面。 */
  attach(conn: Omit<PageConn, 'key'>): PageConn {
    const page: PageConn = { ...conn, key: this.keyFor(conn.info.bizId) };
    this.pages.set(conn.info.instance, page);
    this.changed();
    return page;
  }

  /** 嵌着本智能体的页面（parent 通道、讲 mindwire/1）：发运行状态、请它收起面板。 */
  notifyParent(message: { type: 'state'; state: AgentState } | { type: 'panel'; action: 'close' | 'reset' } | { type: 'panel'; action: 'drag'; phase: 'start' | 'move' | 'end'; x: number; y: number }) {
    for (const page of this.list()) {
      if (page.channel !== 'parent' || page.driver) continue;
      try { page.window.postMessage({ mw: PROTOCOL, ...message } satisfies Message, page.origin); } catch { /* 父页已卸载 */ }
    }
  }

  /** 适配器收到写操作审批请求时走同一张审批卡。 */
  approve(spec: ConfirmSpec, page: PageConn): Promise<boolean> {
    return this.options.confirm(spec, page).catch(() => false);
  }

  // ---------------------------------------------------------------------------

  private check(origin: string) {
    if (!originAllowed(origin, this.options.allowOrigins)) throw new Error(t(`${origin} 不在允许连接的业务页名单里`, `${origin} is not on the list of allowed business pages`));
  }

  private require(key: string): PageConn {
    const page = this.get(key);
    if (!page) throw new Error(`页面 ${key} 不在线；在线页面：${this.list().map((p) => p.key).join(', ') || '（无）'}`);
    return page;
  }

  private track(win: Window, origin: string, channel: Channel, frame?: HTMLIFrameElement) {
    if (this.known.some((k) => k.window === win)) return;
    this.known.push({ window: win, origin, channel, frame });
    // parent / opener 的 origin 事先不知道，只能先广播 hello，凭回应的 event.origin 再校验
    const hello: Message = { mw: PROTOCOL, type: 'hello' };
    const say = () => { try { win.postMessage(hello, origin); } catch {} };
    say();
    if (frame) frame.addEventListener('load', say);
  }

  private onMessage = (event: MessageEvent) => {
    const data = event.data;
    if (!isMessage(data)) return;
    const known = this.known.find((k) => k.window === event.source);
    if (!known) return;
    if (known.origin !== '*' && known.origin !== event.origin) return;
    if (!originAllowed(event.origin, this.options.allowOrigins)) return;
    const source = event.source as Window;
    switch (data.type) {
      case 'ready': {
        if (this.options.bizIds?.length && !this.options.bizIds.includes(data.page.bizId)) return;
        // 同一窗口来了新文档：旧实例作废，在途调用直接失败，不让它们干等超时
        for (const page of this.list()) if (page.window === source && !page.driver && page.info.instance !== data.page.instance) this.drop(page.info.instance, '页面已刷新或跳转');
        const existing = this.pages.get(data.page.instance);
        // 同一文档重新通告（技能增删、SPA 换页）：技能清单作废，下次用到时重新拉
        if (existing) { existing.info = data.page; existing.tools = undefined; this.changed(); return; }
        this.pages.set(data.page.instance, {
          key: this.keyFor(data.page.bizId), info: data.page, channel: known.channel, origin: event.origin, window: source, frame: known.frame,
        });
        this.changed();
        return;
      }
      case 'bye': this.drop(data.instance, '页面已卸载'); return;
      case 'compose': {
        // 只认嵌着我们的那个页面，而且它已经握过手
        const page = this.list().find((p) => p.window === source && p.channel === 'parent' && !p.driver);
        if (!page || typeof data.text !== 'string') return;
        this.dispatchEvent(new CustomEvent('compose', { detail: { text: data.text, send: data.send === true, page } }));
        return;
      }
      case 'event': {
        const page = this.pages.get(data.instance);
        if (!page || page.window !== source || page.driver || typeof data.tool !== 'string' || typeof data.event !== 'string') return;
        this.dispatchEvent(new CustomEvent('skill-event', { detail: { page, tool: data.tool, event: data.event, ...(typeof data.data === 'string' ? { data: data.data.slice(0, 2_000) } : {}) } }));
        return;
      }
      case 'reply': {
        const entry = this.pending.get(data.id);
        if (!entry || entry.target !== source) return;
        this.pending.delete(data.id); clearTimeout(entry.timer);
        if (data.ok) entry.resolve(data.result); else entry.reject(new Error(data.error));
        return;
      }
      case 'confirm': {
        const entry = this.pending.get(data.id);
        const page = this.pages.get(entry?.instance ?? '');
        // 只审批我们自己发起、还在途的调用
        if (!entry || entry.target !== source || !page) return;
        source.postMessage({ mw: PROTOCOL, type: 'confirm_ack', confirmId: data.confirmId } satisfies Message, event.origin);
        void this.options.confirm(data.spec, page).catch(() => false).then((approved) => {
          source.postMessage({ mw: PROTOCOL, type: 'confirm_result', confirmId: data.confirmId, approved } satisfies Message, event.origin);
        });
        return;
      }
    }
  };

  private keyFor(bizId: string): string {
    const base = bizId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24) || 'page';
    const used = new Set(this.list().map((p) => p.key));
    if (!used.has(base)) return base;
    for (let i = 2; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
  }

  private call(page: PageConn, op: 'list_tools' | 'invoke', input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const id = randomId();
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('已取消'));
      const timer = window.setTimeout(() => { this.pending.delete(id); reject(new Error('页面没有响应（超时）')); }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, target: page.window, instance: page.info.instance, timer });
      signal?.addEventListener('abort', () => {
        if (!this.pending.has(id)) return;
        page.window.postMessage({ mw: PROTOCOL, type: 'cancel', id } satisfies Message, page.origin);
        this.pending.delete(id); clearTimeout(timer); reject(new Error('已取消'));
      }, { once: true });
      page.window.postMessage({ mw: PROTOCOL, type: 'call', id, instance: page.info.instance, op, input } satisfies Message, page.origin);
    });
  }

  private drop(instance: string, reason: string) {
    if (!this.pages.delete(instance)) return;
    for (const [id, entry] of this.pending) if (entry.instance === instance) { clearTimeout(entry.timer); this.pending.delete(id); entry.reject(new Error(reason)); }
    this.changed();
  }

  /** 弹窗被关、iframe 被移走时不会有 bye（崩溃、强关），靠轮询兜底。 */
  private sweep() {
    for (const k of [...this.known]) {
      const gone = k.channel === 'iframe' ? !k.frame?.isConnected : (() => { try { return k.window.closed; } catch { return true; } })();
      if (!gone) continue;
      this.known = this.known.filter((x) => x !== k);
      for (const page of this.list()) if (page.window === k.window) this.drop(page.info.instance, '页面已关闭');
    }
  }

  private changed() { this.dispatchEvent(new Event('change')); }

  dispose() { window.removeEventListener('message', this.onMessage); clearInterval(this.watch); }
}
