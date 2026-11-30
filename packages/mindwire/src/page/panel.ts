// 浮层外壳：悬浮按钮 + 右侧面板（底边让出悬浮按钮，展开时它仍是开关），面板里是智能体 iframe。由嵌它的业务页负责：
// - iframe 首次展开才创建，收起只隐藏不销毁，对话继续；
// - 开合状态记在第一方 sessionStorage：用户开着面板整页跳转，新页面自动重新展开，智能体从 IndexedDB 接上会话；
// - 程序性收起（跳转类 action、collapsePanel）不改这个状态。
// 样式放在 shadow DOM 里，不受业务页 CSS 影响，也不污染业务页。
import { PROTOCOL, isMessage, type AgentState, type Message } from '../core/wire.ts';

export type PanelOptions = {
  /** 悬浮按钮的提示文字 */
  fabText?: string;
  /** 悬浮按钮上的字，默认 ✦ */
  fabIcon?: string;
  /** 面板宽度（CSS），默认 min(440px, calc(100vw - 24px)) */
  width?: string;
  side?: 'left' | 'right';
  /** 第一次进页面时是否展开，默认 false。之后以用户的开合为准。 */
  open?: boolean;
  /** 开合状态的存储作用域，默认 bizId。一个站点下 bizId 会变时传一个固定值。 */
  storageScope?: string;
  /** 层级，默认 2147483000 */
  zIndex?: number;
};

export type Panel = {
  open(): void;
  /** 用户语义的关闭：记住「关」，之后换页不再自动展开。 */
  close(): void;
  /** 程序性收起：不改开合状态。 */
  collapse(): void;
  toggle(): void;
  isOpen(): boolean;
  /** 等智能体在 iframe 里就绪（它会先发 hello）。 */
  whenReady(timeoutMs?: number): Promise<boolean>;
  post(message: Message): void;
  /** 换了 pageId 等：下次展开（或现在）重载 iframe。 */
  reload(): void;
  frame(): HTMLIFrameElement | null;
  destroy(): void;
};

const CSS = `
:host { all: initial; }
.fab { position: fixed; bottom: 24px; width: 48px; height: 48px; border-radius: 50%; border: 0; cursor: pointer;
  background: #1f6feb; color: #fff; font: 22px/48px -apple-system, system-ui, sans-serif; text-align: center;
  box-shadow: 0 4px 14px rgba(0,0,0,.25); transition: transform .15s; padding: 0; }
.fab:hover { transform: scale(1.06); }
.fab::after { content: ''; position: absolute; right: 2px; top: 2px; width: 10px; height: 10px; border-radius: 50%; border: 2px solid #fff; display: none; }
.fab[data-state="busy"]::after, .fab[data-state="tool"]::after { display: block; background: #f0b429; animation: pulse 1s infinite alternate; }
.fab[data-state="ask"]::after { display: block; background: #e5534b; }
.fab[data-state="done"]::after { display: block; background: #2da44e; }
@keyframes pulse { from { opacity: .4; } to { opacity: 1; } }
.drawer { position: fixed; top: 12px; bottom: 84px; border-radius: 12px; overflow: hidden; background: #fff;
  box-shadow: 0 8px 32px rgba(0,0,0,.28); display: none; }
.drawer.on { display: block; }
iframe { width: 100%; height: 100%; border: 0; display: block; background: #fff; }
`;

export function createPanel(scope: string, src: () => string, agentOrigin: string, options: PanelOptions = {}): Panel {
  const KEY = `mindwire.panel.${options.storageScope || scope}`;
  const side = options.side === 'left' ? 'left' : 'right';
  const host = document.createElement('div');
  host.dataset.mindwirePanel = '';
  // 有些页面的抽屉「点外部就关」，常见的白名单属性带上
  host.setAttribute('data-not-drawer-handle-target', '');
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = CSS;
  const fab = document.createElement('button');
  fab.className = 'fab'; fab.type = 'button';
  fab.textContent = options.fabIcon ?? '✦';
  fab.title = options.fabText ?? '打开智能体（本页技能）';
  fab.style[side] = '24px';
  const drawer = document.createElement('div');
  drawer.className = 'drawer';
  drawer.style[side] = '12px';
  drawer.style.width = options.width ?? 'min(440px, calc(100vw - 24px))';
  const z = String(options.zIndex ?? 2147483000);
  fab.style.zIndex = z; drawer.style.zIndex = z;
  root.append(style, drawer, fab);
  document.body.append(host);

  let iframe: HTMLIFrameElement | null = null;
  let stale = false;
  let ready = false;
  let waiters: (() => void)[] = [];
  const markReady = () => { if (ready) return; ready = true; for (const w of waiters) w(); waiters = []; };

  const remember = (open: boolean) => { try { sessionStorage.setItem(KEY, open ? '1' : '0'); } catch { /* 隐私模式 */ } };
  const remembered = () => { try { return sessionStorage.getItem(KEY); } catch { return null; } };

  const ensureFrame = () => {
    if (iframe && !stale) return;
    iframe?.remove();
    stale = false; ready = false;
    iframe = document.createElement('iframe');
    iframe.title = '智能体';
    iframe.allow = 'clipboard-write';
    iframe.src = src();
    drawer.append(iframe);
  };

  const show = (on: boolean) => {
    if (on) ensureFrame();
    drawer.classList.toggle('on', on);
    fab.setAttribute('aria-expanded', String(on));
    fab.title = on ? '收起智能体' : (options.fabText ?? '打开智能体（本页技能）');
  };

  // 智能体的消息：只认自己这个 iframe、精确 origin
  const onMessage = (event: MessageEvent) => {
    if (!iframe || event.source !== iframe.contentWindow || event.origin !== agentOrigin || !isMessage(event.data)) return;
    markReady();
    const data = event.data;
    if (data.type === 'state') fab.dataset.state = data.state as AgentState;
    else if (data.type === 'panel' && data.action === 'close') panel.close();
  };
  window.addEventListener('message', onMessage);

  const panel: Panel = {
    open() { remember(true); show(true); },
    close() { remember(false); show(false); },
    collapse() { show(false); },
    toggle() { if (panel.isOpen()) panel.close(); else panel.open(); },
    isOpen: () => drawer.classList.contains('on'),
    whenReady(timeoutMs = 10_000) {
      if (ready) return Promise.resolve(true);
      return new Promise((resolve) => {
        const timer = setTimeout(() => { waiters = waiters.filter((w) => w !== done); resolve(false); }, timeoutMs);
        const done = () => { clearTimeout(timer); resolve(true); };
        waiters.push(done);
      });
    },
    post(message) { try { iframe?.contentWindow?.postMessage(message, agentOrigin); } catch { /* iframe 正在重载 */ } },
    reload() {
      if (!iframe) return;
      stale = true;
      if (panel.isOpen()) ensureFrame();
    },
    frame: () => iframe,
    destroy() { window.removeEventListener('message', onMessage); host.remove(); iframe = null; },
  };

  fab.onclick = () => panel.toggle();
  const saved = remembered();
  if (saved === '1' || (saved === null && options.open)) show(true);
  return panel;
}

export const composeMessage = (text: string, send: boolean): Message => ({ mw: PROTOCOL, type: 'compose', text, send });
