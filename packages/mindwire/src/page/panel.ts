// 浮层外壳：悬浮按钮 + 右侧面板（底边让出悬浮按钮，展开时它仍是开关），面板里是智能体 iframe。由嵌它的业务页负责：
// - iframe 首次展开才创建，收起只隐藏不销毁，对话继续；
// - 开合状态记在第一方 sessionStorage：用户开着面板整页跳转，新页面自动重新展开，智能体从 IndexedDB 接上会话；
// - 程序性收起（跳转类 action、collapsePanel）不改这个状态。
// 样式放在 shadow DOM 里，不受业务页 CSS 影响，也不污染业务页。
import { MARK_SVG } from '../core/brand.ts';
import { t } from '../core/i18n.ts';
import { cleanTheme, type Scene, type Theme } from '../core/theme.ts';
import { PROTOCOL, isMessage, type AgentState, type Message } from '../core/wire.ts';

/** 拖动调整大小的下限（px） */
const MIN_WIDTH = 320;
const MIN_HEIGHT = 320;

export type PanelOptions = {
  /** 悬浮按钮的提示文字 */
  fabText?: string;
  /** 悬浮按钮上的字，默认是 MindWire 标记 */
  fabIcon?: string;
  /** 面板默认宽度（CSS），默认 min(440px, calc(100vw - 24px))。用户拖标题栏移动、拖边缘调过的位置大小优先，双击标题栏或边缘恢复 */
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
  /** 悬浮按钮、抽屉、页面上的胶囊按主题换样式（面板里的配色由智能体自己按 PageInfo.theme 换）。 */
  setTheme(theme: Theme): void;
  /** 页面上的场景胶囊：面板收起时显示在悬浮按钮旁，点了回调 onPick。传空数组收起。 */
  setScenes(scenes: Scene[], onPick: (scene: Scene) => void): void;
  destroy(): void;
};

const CSS = `
:host { all: initial; }
.fab { position: fixed; bottom: 24px; width: 52px; height: 52px; border-radius: 50%; border: 0; cursor: pointer; touch-action: none; user-select: none;
  background: var(--fab-bg, #08112a); color: var(--fab-fg, #fbf0df); font: 22px/52px -apple-system, system-ui, sans-serif; text-align: center;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 6px 18px rgba(8,17,42,.28), 0 0 0 1px rgba(255,255,255,.08) inset; transition: transform .15s; padding: 0; }
.fab:hover:not(.dragging) { transform: scale(1.06); }
.fab.dragging { cursor: grabbing; transition: none; }
.fab svg { width: 32px; height: auto; display: block; }
/* 彩蛋：m 倒过来就是 w（Mind ↔ Wire）。只转默认图标，业务页自定义的不动 */
.fab.mark svg { transition: transform .7s cubic-bezier(.34, 1.8, .5, 1); }
.fab.mark:hover:not(.dragging) svg { transform: rotate(180deg); }
.tip { position: fixed; bottom: 50px; transform: translateY(var(--tip-ty, 50%)) translateX(var(--tip-dx, 4px)); pointer-events: none; opacity: 0;
  width: max-content; max-width: 220px; padding: 6px 10px; border-radius: 6px; background: #1f2328; color: #fff;
  font: 12px/1.5 var(--font, -apple-system, "PingFang SC", system-ui, sans-serif); box-shadow: 0 4px 14px rgba(0,0,0,.18);
  transition: opacity .12s, transform .12s; }
.tip.placed { bottom: auto; --tip-ty: -50%; }
.tip.right { right: 88px; } .tip.left { left: 88px; --tip-dx: -4px; }
.fab:hover + .tip, .fab:focus-visible + .tip { opacity: 1; transform: translateY(var(--tip-ty, 50%)); transition-delay: .25s; }
.fab.dragging + .tip { opacity: 0; transition: none; }
.grip { position: absolute; z-index: 2; touch-action: none; }
.grip.w, .grip.e { top: 0; bottom: 0; width: 8px; cursor: ew-resize; } .grip.w { left: 0; } .grip.e { right: 0; }
.grip.s { left: 14px; right: 14px; bottom: 0; height: 8px; cursor: ns-resize; }
.grip.sw, .grip.se { bottom: 0; width: 16px; height: 16px; } .grip.sw { left: 0; cursor: nesw-resize; } .grip.se { right: 0; cursor: nwse-resize; }
.grip.w::after, .grip.e::after { content: ''; position: absolute; top: 50%; width: 4px; height: 40px; margin-top: -20px; border-radius: 2px;
  background: rgba(0,0,0,.18); opacity: 0; transition: opacity .15s; }
.grip.w::after { left: 2px; } .grip.e::after { right: 2px; }
.grip.s::after { content: ''; position: absolute; left: 50%; bottom: 2px; width: 40px; height: 4px; margin-left: -20px; border-radius: 2px;
  background: rgba(0,0,0,.18); opacity: 0; transition: opacity .15s; }
.grip:hover::after, .resizing .grip::after { opacity: 1; }
/* 停靠时只留内侧边缘调宽度；浮动时左右下三边和两个下角都能拉 */
.drawer[data-mode="dock"] .grip:not(.inner) { display: none; }
.resizing iframe { pointer-events: none; }
.fab::after { content: ''; position: absolute; right: 2px; top: 2px; width: 10px; height: 10px; border-radius: 50%; border: 2px solid #fff; display: none; }
.fab[data-state="busy"]::after, .fab[data-state="tool"]::after { display: block; background: #f0b429; animation: pulse 1s infinite alternate; }
.fab[data-state="ask"]::after { display: block; background: #e5534b; }
.fab[data-state="done"]::after { display: block; background: #2da44e; }
@keyframes pulse { from { opacity: .4; } to { opacity: 1; } }
.drawer { position: fixed; top: 12px; bottom: 84px; border-radius: var(--radius, 12px); overflow: hidden; background: var(--bg, #fff);
  box-shadow: 0 8px 32px rgba(0,0,0,.28); display: none; }
.drawer.on { display: block; }
iframe { width: 100%; height: 100%; border: 0; display: block; background: var(--bg, #fff); }
.scenes { position: fixed; bottom: 88px; display: flex; flex-direction: column; gap: 8px; max-width: min(280px, calc(100vw - 48px)); }
.scenes.right { align-items: flex-end; } .scenes.left { align-items: flex-start; }
.scenes[hidden] { display: none; }
.scene { all: unset; box-sizing: border-box; max-width: 100%; padding: 8px 14px; cursor: pointer;
  font: 13px/1.35 var(--font, -apple-system, "PingFang SC", system-ui, sans-serif); color: var(--fg, #1f2328);
  background: var(--bg, #fff); border: 1px solid var(--line, rgba(8,17,42,.12)); border-radius: 999px;
  box-shadow: 0 4px 14px rgba(8,17,42,.12); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  animation: rise .25s ease-out both; transition: transform .15s, border-color .15s; }
.scene:hover, .scene:focus-visible { transform: translateY(-1px); border-color: var(--accent, #c9973f); }
.scene:focus-visible { outline: 2px solid var(--accent, #c9973f); outline-offset: 2px; }
@keyframes rise { from { opacity: 0; transform: translateY(6px); } }
@media (prefers-reduced-motion: reduce) { .scene { animation: none; } .fab.mark svg { transition: none; } .fab.mark:hover svg { transform: none; } }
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
  const fabTitle = () => theme.fab?.text ?? options.fabText ?? t('打开智能体（本页技能）', 'Open the agent (this page\'s skills)');
  const paintFab = () => {
    const icon = theme.fab?.icon ?? options.fabIcon;
    // 图标可以是文字或 <svg> 标记（业务页自己的内容，不跨 origin）
    fab.classList.toggle('mark', !icon);
    if (!icon) fab.innerHTML = MARK_SVG;
    else if (/^\s*<svg[\s>]/i.test(icon)) fab.innerHTML = icon;
    else fab.textContent = icon;
  };
  let theme: Theme = {};
  paintFab();
  // 提示用样式化的气泡（.tip，紧跟在按钮后面，悬停 / 聚焦时浮出），不用原生 title
  const tip = document.createElement('span');
  tip.className = `tip ${side}`; tip.setAttribute('aria-hidden', 'true');
  const setTip = (text: string) => { tip.textContent = text; fab.setAttribute('aria-label', text); };
  setTip(fabTitle());
  fab.style[side] = '24px';
  const drawer = document.createElement('div');
  drawer.className = 'drawer';
  drawer.style[side] = '12px';
  const scenesBox = document.createElement('div');
  scenesBox.className = `scenes ${side}`; scenesBox.hidden = true;
  scenesBox.style[side] = '24px';
  const z = String(options.zIndex ?? 2147483000);
  fab.style.zIndex = z; drawer.style.zIndex = z; scenesBox.style.zIndex = z; tip.style.zIndex = z;
  root.append(style, drawer, scenesBox, fab, tip);
  document.body.append(host);

  // 位置与大小：默认停靠在一侧（上下撑满，拖内侧边缘调宽度）；在标题栏拖动后变成自由浮动，四边、底角都能拉。
  // 都记在 localStorage（跨会话、跨页面沿用）。双击标题栏或任一边缘恢复默认停靠；浮动时拖回侧边也会重新停靠。
  type Free = { x: number; y: number; w: number; h: number };
  type Layout = { w?: number } | Free;
  const LAYOUT_KEY = `${KEY}.layout`;
  const isFree = (l: Layout): l is Free => 'x' in l;
  const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));
  let layout: Layout = {};
  try { const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}'); if (saved && typeof saved === 'object') layout = saved; } catch { /* 隐私模式或脏数据 */ }
  const save = () => { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* 隐私模式 */ } };
  const applyLayout = () => {
    const st = drawer.style;
    if (isFree(layout)) {
      // 收进视口，并以收进后的值为准（存下来的就是看到的）
      const w = clamp(layout.w, MIN_WIDTH, innerWidth - 16), h = clamp(layout.h, MIN_HEIGHT, innerHeight - 16);
      layout = { x: clamp(layout.x, 8, innerWidth - w - 8), y: clamp(layout.y, 8, innerHeight - h - 8), w, h };
      Object.assign(st, { left: `${layout.x}px`, top: `${layout.y}px`, width: `${w}px`, height: `${h}px`, right: 'auto', bottom: 'auto' });
      drawer.dataset.mode = 'free';
    } else {
      Object.assign(st, { left: '', right: '', top: '12px', bottom: '84px', height: '' });
      st[side] = '12px';
      st.width = layout.w ? `min(${layout.w}px, calc(100vw - 24px))` : (options.width ?? 'min(440px, calc(100vw - 24px))');
      drawer.dataset.mode = 'dock';
    }
  };
  const resetLayout = () => { layout = {}; try { localStorage.removeItem(LAYOUT_KEY); } catch { /* 隐私模式 */ } applyLayout(); };

  // 悬浮按钮位置：可拖到视口内任意位置，记住在 localStorage，窗口缩放时收进视口；气泡与场景胶囊跟着按钮走。
  const FAB_SIZE = 52, FAB_MARGIN = 8, DRAG_THRESHOLD = 5;
  const FAB_KEY = `${KEY}.fab`;
  let fabPos: { x: number; y: number } | null = null;
  try {
    const saved = JSON.parse(localStorage.getItem(FAB_KEY) || 'null');
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) fabPos = { x: saved.x, y: saved.y };
  } catch { /* 隐私模式或脏数据 */ }
  const saveFab = () => { try { if (fabPos) localStorage.setItem(FAB_KEY, JSON.stringify(fabPos)); } catch { /* 隐私模式 */ } };
  const applyFab = () => {
    if (!fabPos) return;
    const x = Math.round(clamp(fabPos.x, FAB_MARGIN, innerWidth - FAB_SIZE - FAB_MARGIN));
    const y = Math.round(clamp(fabPos.y, FAB_MARGIN, innerHeight - FAB_SIZE - FAB_MARGIN));
    fabPos = { x, y };
    Object.assign(fab.style, { left: `${x}px`, top: `${y}px`, right: 'auto', bottom: 'auto' });
    const onLeft = x + FAB_SIZE / 2 < innerWidth / 2;
    tip.className = `tip placed ${onLeft ? 'left' : 'right'}`;
    Object.assign(tip.style, onLeft
      ? { left: `${x + FAB_SIZE + 12}px`, right: 'auto', top: `${y + FAB_SIZE / 2}px` }
      : { right: `${innerWidth - x + 12}px`, left: 'auto', top: `${y + FAB_SIZE / 2}px` });
    const below = y < 160 && innerHeight - (y + FAB_SIZE) > y;
    scenesBox.className = `scenes ${onLeft ? 'left' : 'right'}`;
    Object.assign(scenesBox.style, {
      ...(onLeft ? { left: `${x}px`, right: 'auto' } : { right: `${innerWidth - x - FAB_SIZE}px`, left: 'auto' }),
      ...(below ? { top: `${y + FAB_SIZE + 12}px`, bottom: 'auto' } : { bottom: `${innerHeight - y + 12}px`, top: 'auto' }),
    });
  };

  let suppressClick = false;
  fab.onpointerdown = (down) => {
    if (down.button !== 0) return;
    const r = fab.getBoundingClientRect();
    let moved = false;
    const move = (e: PointerEvent) => {
      const dx = e.clientX - down.clientX, dy = e.clientY - down.clientY;
      if (!moved) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        moved = true;
        fab.classList.add('dragging');
        try { fab.setPointerCapture(down.pointerId); } catch { /* 合成指针 */ }
      }
      fabPos = { x: r.left + dx, y: r.top + dy };
      applyFab();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!moved) return;
      fab.classList.remove('dragging');
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      saveFab();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const onResize = () => { applyLayout(); applyFab(); };
  applyLayout();
  applyFab();
  addEventListener('resize', onResize);

  const inner = side === 'right' ? 'w' : 'e';
  for (const edge of ['w', 'e', 's', 'sw', 'se'] as const) {
    const grip = document.createElement('div');
    grip.className = `grip ${edge}${edge === inner ? ' inner' : ''}`;
    grip.title = t('拖动调整大小（双击恢复默认）', 'Drag to resize (double-click to reset)');
    drawer.append(grip);
    grip.ondblclick = resetLayout;
    grip.onpointerdown = (down) => {
      down.preventDefault();
      grip.setPointerCapture(down.pointerId);
      drawer.classList.add('resizing');
      const r = drawer.getBoundingClientRect();
      const move = (e: PointerEvent) => {
        if (!isFree(layout)) {
          layout = { w: Math.round(clamp(side === 'right' ? innerWidth - 12 - e.clientX : e.clientX - 12, MIN_WIDTH, innerWidth - 24)) };
        } else {
          const dx = e.clientX - down.clientX, dy = e.clientY - down.clientY;
          let { left: x } = r, w = r.width, h = r.height;
          if (edge.includes('w')) { w = clamp(r.width - dx, MIN_WIDTH, r.right - 8); x = r.right - w; }
          if (edge.includes('e')) w = clamp(r.width + dx, MIN_WIDTH, innerWidth - 8 - r.left);
          if (edge.includes('s')) h = clamp(r.height + dy, MIN_HEIGHT, innerHeight - 8 - r.top);
          layout = { x: Math.round(x), y: Math.round(r.top), w: Math.round(w), h: Math.round(h) };
        }
        applyLayout();
      };
      const up = () => { grip.removeEventListener('pointermove', move); drawer.classList.remove('resizing'); save(); };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up, { once: true });
      grip.addEventListener('pointercancel', up, { once: true });
    };
  }

  // 拖动：按下发生在智能体 iframe 的标题栏里，之后的鼠标事件浏览器也只发给 iframe，所以由智能体逐次转过来（屏幕坐标）。
  // 面板按屏幕坐标的位移移动；松手时贴到侧边就重新停靠。
  let drag: { x: number; y: number; r: DOMRect } | null = null;
  const onDrag = (phase: 'start' | 'move' | 'end', x: number, y: number) => {
    if (phase === 'start') {
      const r = drawer.getBoundingClientRect();
      drag = { x, y, r };
      if (!isFree(layout)) layout = { x: r.left, y: r.top, w: r.width, h: r.height };
      drawer.classList.add('moving');
      return;
    }
    if (!drag) return;
    const free = layout as Free;
    layout = { ...free, x: Math.round(drag.r.left + x - drag.x), y: Math.round(drag.r.top + y - drag.y) };
    applyLayout();
    if (phase === 'end') {
      drag = null;
      drawer.classList.remove('moving');
      const left = drawer.getBoundingClientRect().left, w = (layout as Free).w;
      if (side === 'right' ? left + w >= innerWidth - 10 : left <= 10) layout = { w };
      applyLayout();
      save();
    }
  };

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
    iframe.title = t('智能体', 'Agent');
    iframe.allow = 'clipboard-write';
    iframe.src = src();
    drawer.append(iframe);
  };

  const show = (on: boolean) => {
    if (on) ensureFrame();
    drawer.classList.toggle('on', on);
    fab.setAttribute('aria-expanded', String(on));
    setTip(on ? t('收起智能体', 'Close the agent') : fabTitle());
    scenesBox.hidden = on || !scenesBox.childElementCount;
  };

  // 智能体的消息：只认自己这个 iframe、精确 origin
  const onMessage = (event: MessageEvent) => {
    if (!iframe || event.source !== iframe.contentWindow || event.origin !== agentOrigin || !isMessage(event.data)) return;
    markReady();
    const data = event.data;
    if (data.type === 'state') fab.dataset.state = data.state as AgentState;
    else if (data.type === 'panel' && data.action === 'close') panel.close();
    else if (data.type === 'panel' && data.action === 'reset') resetLayout();
    else if (data.type === 'panel' && data.action === 'drag' && Number.isFinite(data.x) && Number.isFinite(data.y)) onDrag(data.phase, data.x, data.y);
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
    setTheme(next) {
      theme = cleanTheme(next);
      paintTheme();
      paintFab();
      if (!panel.isOpen()) setTip(fabTitle());
    },
    setScenes(scenes, onPick) {
      scenesBox.replaceChildren(...scenes.map((scene) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'scene'; b.textContent = scene.label; b.title = scene.title ?? scene.prompt;
        b.onclick = () => onPick(scene);
        return b;
      }));
      scenesBox.hidden = panel.isOpen() || !scenes.length;
    },
    destroy() { dark.removeEventListener('change', paintTheme); removeEventListener('resize', onResize); window.removeEventListener('message', onMessage); host.remove(); iframe = null; },
  };

  // 主题：token 写成 shadow 宿主上的 CSS 变量；深色（固定 dark，或 auto 且系统深色）叠加 dark 里的 token
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const VARS: Record<string, string> = { accent: '--accent', bg: '--bg', fg: '--fg', line: '--line', radius: '--radius', font: '--font' };
  function paintTheme() {
    const isDark = theme.colorScheme === 'dark' || (theme.colorScheme !== 'light' && dark.matches);
    const tokens: Record<string, string | undefined> = { ...theme.tokens, ...(isDark ? theme.dark : {}) };
    for (const [k, v] of Object.entries(VARS)) { if (tokens[k]) host.style.setProperty(v, tokens[k]!); else host.style.removeProperty(v); }
    const fabBg = theme.fab?.bg ?? tokens.primaryBg, fabFg = theme.fab?.fg ?? tokens.primaryFg;
    if (fabBg) host.style.setProperty('--fab-bg', fabBg); else host.style.removeProperty('--fab-bg');
    if (fabFg) host.style.setProperty('--fab-fg', fabFg); else host.style.removeProperty('--fab-fg');
  }
  dark.addEventListener('change', paintTheme);

  fab.onclick = () => { if (suppressClick) { suppressClick = false; return; } panel.toggle(); };
  const saved = remembered();
  if (saved === '1' || (saved === null && options.open)) show(true);
  return panel;
}

export const composeMessage = (text: string, send: boolean): Message => ({ mw: PROTOCOL, type: 'compose', text, send });
