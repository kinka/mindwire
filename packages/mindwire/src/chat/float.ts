// 悬浮 / 停靠：面板默认停靠在一侧并把页面挤开；拖标题栏可以拉成悬浮窗，拖到屏幕边缘又停靠回去，边缘和角可以调大小。
// 位置和大小按浏览器记住。body 上的类名供宿主挤开自己的布局：
//   body.mw-docked（停靠中）、body.mw-left（停靠在左侧）、--mw-panel-w（停靠宽度）、body.mw-snap-left/right（拖动中将要停靠）。
export type Side = 'left' | 'right';
export type Layout = { open: boolean; docked: boolean; side: Side; x: number; y: number; w: number; h: number };

export type FloatOptions = {
  /** 记住位置用的 localStorage 键 */
  key?: string;
  /** 面板上沿（宿主的顶栏高度），默认 0 */
  top?: number;
  /** 停靠时至少给页面留多宽，默认 480 */
  reserve?: () => number;
  /** 第一次打开停在哪边，默认 right */
  side?: Side;
  /** 第一次是否打开，默认 true */
  open?: boolean;
  /** 窄屏（默认 760px 以下）铺满 */
  narrow?: string;
};

const MARGIN = 16, MIN_W = 340, MIN_H = 360, SNAP = 24;

/** 停靠时最多占窗口 60%，且给页面留 keep 宽。 */
export const maxDock = (vw: number, keep = 480) => Math.max(MIN_W, Math.min(Math.round(vw * 0.6), vw - keep));

export function defaults(vw: number, vh: number, top = 0, side: Side = 'right', open = true): Layout {
  const w = Math.min(Math.max(420, Math.min(640, Math.round(vw * 0.35))), vw - 2 * MARGIN), h = Math.max(MIN_H, vh - top - 2 * MARGIN);
  return { open, docked: true, side, x: vw - w - MARGIN, y: top + MARGIN, w, h };
}

/** 整个面板留在屏幕内、不小于最小尺寸，不管窗口自上次保存后变成了什么样。 */
export function clamp(l: Layout, vw: number, vh: number): Layout {
  const w = Math.max(Math.min(MIN_W, vw), Math.min(l.w, vw)), h = Math.max(Math.min(MIN_H, vh), Math.min(l.h, vh));
  return { ...l, w, h, x: Math.min(Math.max(0, l.x), vw - w), y: Math.min(Math.max(0, l.y), vh - h) };
}

/** 拖动时指针贴着屏幕边缘就停靠到那一侧。 */
export const snapSide = (px: number, vw: number): Side | null => px <= SNAP ? 'left' : px >= vw - SNAP ? 'right' : null;

export type Point = { x: number; y: number };

/** 把任意尺寸的悬浮元素收进视口内（留 margin 边距）。 */
export function clampPoint(p: Point, w: number, h: number, vw: number, vh: number, margin = 8): Point {
  const maxX = Math.max(margin, vw - w - margin), maxY = Math.max(margin, vh - h - margin);
  return { x: Math.round(Math.min(Math.max(margin, p.x), maxX)), y: Math.round(Math.min(Math.max(margin, p.y), maxY)) };
}

/** 让悬浮按钮可拖到视口任意位置并记住位置；未超过拖动阈值时按点击处理。 */
export function draggableLauncher(el: HTMLElement, onClick: () => void, key?: string) {
  let pos: Point | null = null;
  if (key) {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) pos = { x: saved.x, y: saved.y };
    } catch { /* 隐私模式或脏数据 */ }
  }
  const store = () => { if (key && pos) try { localStorage.setItem(key, JSON.stringify(pos)); } catch { /* 隐私模式 */ } };
  const place = () => {
    if (!pos || el.hidden) return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    pos = clampPoint(pos, r.width, r.height, innerWidth, innerHeight);
    Object.assign(el.style, { left: `${pos.x}px`, top: `${pos.y}px`, right: 'auto', bottom: 'auto' });
  };

  let suppressClick = false;
  el.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return;
    const r = el.getBoundingClientRect();
    let moved = false;
    const move = (e: PointerEvent) => {
      const dx = e.clientX - down.clientX, dy = e.clientY - down.clientY;
      if (!moved) {
        if (Math.hypot(dx, dy) < 5) return;
        moved = true;
        el.classList.add('mw-moving');
        try { el.setPointerCapture(down.pointerId); } catch { /* 合成指针 */ }
      }
      pos = { x: r.left + dx, y: r.top + dy };
      place();
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      if (!moved) return;
      el.classList.remove('mw-moving');
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      store();
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  });
  el.onclick = () => { if (suppressClick) { suppressClick = false; return; } onClick(); };
  addEventListener('resize', place);
  place();
  return { place };
}

export function floating(panel: HTMLElement, head: HTMLElement, onChange: (layout: Layout) => void, options: FloatOptions = {}) {
  const top = options.top ?? 0;
  const reserve = options.reserve ?? (() => 480);
  const base = () => defaults(innerWidth, innerHeight, top, options.side, options.open);
  const fit = (l: Layout) => clamp(l, innerWidth, innerHeight);
  const load = (): Layout => {
    try {
      const saved = options.key ? JSON.parse(localStorage.getItem(options.key) ?? 'null') : null;
      if (saved && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(saved[k]))) {
        return fit({ ...base(), ...saved, open: saved.open !== false, docked: !!saved.docked, side: saved.side === 'left' ? 'left' : 'right' });
      }
    } catch { /* 读不了就用默认 */ }
    return base();
  };
  const store = (l: Layout) => { if (options.key) try { localStorage.setItem(options.key, JSON.stringify({ ...l, v: 2 })); } catch { /* 隐私模式 */ } };

  let layout = load();
  const narrow = matchMedia(options.narrow ?? '(max-width: 760px)');
  const body = document.body;
  const apply = () => {
    const free = !layout.docked || narrow.matches;
    panel.hidden = !layout.open;
    panel.classList.toggle('mw-floating', !narrow.matches && !layout.docked);
    panel.classList.toggle('mw-docked', layout.docked && !narrow.matches);
    panel.dataset.side = layout.side;
    body.classList.toggle('mw-docked', layout.open && layout.docked);
    body.classList.toggle('mw-left', layout.open && layout.docked && layout.side === 'left');
    body.style.setProperty('--mw-panel-w', Math.min(layout.w, maxDock(innerWidth, reserve())) + 'px');
    body.style.setProperty('--mw-panel-top', top + 'px');
    if (free && !narrow.matches) Object.assign(panel.style, { left: layout.x + 'px', top: layout.y + 'px', width: layout.w + 'px', height: layout.h + 'px' });
    else for (const k of ['left', 'top', 'width', 'height'] as const) panel.style[k] = '';
    onChange(layout);
  };
  const set = (patch: Partial<Layout>) => { layout = fit({ ...layout, ...patch }); store(layout); apply(); };
  const hint = (side: Side | null) => { body.classList.toggle('mw-snap-left', side === 'left'); body.classList.toggle('mw-snap-right', side === 'right'); };

  // 一次指针手势：移动（edges 为空）或调大小（edges 说明哪几条边跟着指针）。停靠时只能拖内侧边调宽，拖标题栏移动一点就脱离停靠。
  const gesture = (event: PointerEvent, edges: string) => {
    if (narrow.matches || event.button !== 0) return;
    event.preventDefault();
    const start = { ...layout, px: event.clientX, py: event.clientY };
    let loose = !layout.docked, snap: Side | null = null;
    panel.classList.add('mw-moving');
    const move = (e: PointerEvent) => {
      const dx = e.clientX - start.px, dy = e.clientY - start.py;
      if (!edges && !loose) {
        if (Math.hypot(dx, dy) < 8) return;
        // 在指针下脱离，抓的位置尽量还是标题栏上原来那一点
        loose = true;
        const grab = Math.min(start.w - 40, Math.max(40, start.px - panel.getBoundingClientRect().left));
        Object.assign(start, { x: e.clientX - grab, y: e.clientY - 24, docked: false, px: e.clientX, py: e.clientY });
        layout = fit({ ...layout, docked: false, x: start.x, y: start.y }); apply();
        return;
      }
      let { x, y, w, h } = start;
      if (!edges) { x += dx; y += dy; snap = snapSide(e.clientX, innerWidth); hint(snap); }
      if (edges.includes('e')) w = Math.max(MIN_W, start.w + dx);
      if (edges.includes('w')) { w = Math.max(MIN_W, start.w - dx); x = start.x + start.w - w; }
      if (edges.includes('s')) h = Math.max(MIN_H, start.h + dy);
      if (layout.docked) w = Math.min(w, maxDock(innerWidth, reserve()));
      layout = fit({ ...layout, x, y, w, h }); apply();
    };
    // 指针捕获让事件越过页面里的 iframe 也能继续收到
    try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); } catch { /* 合成的指针 */ }
    const end = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
      panel.classList.remove('mw-moving'); hint(null);
      if (snap) set({ docked: true, side: snap }); else store(layout);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  };
  head.addEventListener('pointerdown', (e) => { if (!(e.target as HTMLElement).closest('button, a, input, select, textarea')) gesture(e, ''); });
  for (const edges of ['w', 'e', 's', 'sw', 'se']) {
    const grip = document.createElement('div'); grip.className = `mw-grip mw-grip-${edges}`; grip.setAttribute('aria-hidden', 'true');
    grip.addEventListener('pointerdown', (e) => gesture(e, edges)); panel.append(grip);
  }
  // 双击标题栏复位
  head.addEventListener('dblclick', (e) => { if (!(e.target as HTMLElement).closest('button')) set({ ...base(), open: true }); });
  addEventListener('resize', () => { layout = fit(layout); apply(); });
  narrow.addEventListener('change', apply);
  apply();
  return {
    get layout() { return layout; },
    open: (open: boolean) => set({ open }),
    /** 停靠到 side；false 改为悬浮 */
    dock: (side: Side | false) => set(side ? { docked: true, side } : { docked: false }),
    /** 悬浮的面板离哪边近 */
    nearest: (): Side => layout.x + layout.w / 2 < innerWidth / 2 ? 'left' : 'right',
  };
}
