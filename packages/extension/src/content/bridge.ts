// Content Script 桥接层：
// 1. 桥接扩展 Side Panel 与页面里运行的技能容器（USER_SCRIPT / MAIN 世界）
// 2. 采集页面精简 DOM 骨架（供 AI 自动生成技能，自动屏蔽敏感输入值）
// 3. 可选渲染可拖动的页面悬浮球 FAB（点击打开 Side Panel）
import { mergeLiveSkills, mergeToolLists, type LiveSkill, type ToolList } from '../shared/tools.ts';
import { BRIDGE_CHANNEL, CONFIRM_WAIT_MS, INVOKE_TIMEOUT_MS, type PageSnapshot, type PageSnapshotElement } from '../shared/types.ts';
import { MARK_SVG } from '../../../mindwire/src/core/brand.ts';

declare global {
  // eslint-disable-next-line no-var
  var __mwExtBridgeLoaded: boolean | undefined;
}

if (!globalThis.__mwExtBridgeLoaded) {
  globalThis.__mwExtBridgeLoaded = true;
  // 每次页面加载只会走到这里一次：告诉侧边栏页面是新的，页面里原来在跑的任务已经没了
  if (window.top === window) chrome.runtime.sendMessage({ type: 'mw-ext:page-loaded' }).catch(() => {});

  type PendingCall = {
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    /** 超时处理；等用户确认期间停表，确认后用它重新计时 */
    expire: () => void;
  };

  type RunnerReply = { ok?: boolean; result?: unknown; error?: string };

  class InvokeTimeout extends Error {}

  const pending = new Map<string, PendingCall>();
  /** 要收齐多个执行环境（USER_SCRIPT / MAIN）回复的请求 */
  const collecting = new Map<string, (reply: RunnerReply) => void>();

  // 监听来自 runner-prelude 的回复与写操作审批请求
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.channel !== BRIDGE_CHANNEL || msg.from !== 'runner') return;

    if (msg.type === 'skills_changed') {
      chrome.runtime.sendMessage({ type: 'mw-ext:skills-changed', count: msg.count }).catch(() => {});
      return;
    }

    if (msg.type === 'skill_event') {
      chrome.runtime.sendMessage({
        type: 'mw-ext:skill-event', skill: String(msg.skill), event: String(msg.event), ...(typeof msg.data === 'string' ? { data: msg.data.slice(0, 2_000) } : {}),
      }).catch(() => {});
      return;
    }

    if (msg.type === 'confirm_request') {
      const reqId = String(msg.reqId ?? '');
      const entry = pending.get(reqId);
      const answer = (reply: { approved: boolean; timeout?: boolean }) => {
        window.postMessage({ channel: BRIDGE_CHANNEL, from: 'bridge', type: 'confirm_reply', confirmId: msg.confirmId, ...reply }, '*');
      };
      // 调用已经超时或取消：不再请用户确认，否则会出现「报了失败却又执行」
      if (!entry) { answer({ approved: false }); return; }
      clearTimeout(entry.timer);
      let settled = false;
      const settle = (reply: { approved: boolean; timeout?: boolean }) => {
        if (settled) return;
        settled = true;
        clearTimeout(waitTimer);
        if (pending.get(reqId) !== entry) { answer({ approved: false }); return; }
        entry.timer = setTimeout(entry.expire, INVOKE_TIMEOUT_MS); // 确认之后才重新开始计时
        answer(reply);
      };
      const waitTimer = setTimeout(() => settle({ approved: false, timeout: true }), CONFIRM_WAIT_MS);
      chrome.runtime.sendMessage({
        type: 'mw-ext:confirm-request', callId: reqId, spec: msg.spec, url: location.href, title: document.title,
      }).then((resp) => settle({ approved: resp?.approved === true }), () => settle({ approved: false }));
      return;
    }

    if (msg.type === 'test_result') {
      const testId = typeof msg.testId === 'string' ? msg.testId : '';
      const entry = pending.get(testId);
      if (!entry) return;
      pending.delete(testId);
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve({ listed: msg.listed, invoke: msg.invoke });
      else entry.reject(new Error(msg.error || 'Skill test failed'));
      return;
    }

    const reqId = typeof msg.reqId === 'string' ? msg.reqId : '';
    const collect = collecting.get(reqId);
    if (collect) { collect(msg); return; }
    const entry = pending.get(reqId);
    if (!entry) return;
    pending.delete(reqId);
    clearTimeout(entry.timer);
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error || 'Skill invocation failed'));
  });

  function invokeRunner(reqId: string, payload: Record<string, unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const expire = () => {
        pending.delete(reqId);
        cancelRunner(reqId);
        reject(new InvokeTimeout(`页面技能 ${INVOKE_TIMEOUT_MS / 1000} 秒内没有返回结果。如果是写入或跳转，可能已经执行：先用读取动作核实，不要直接重试`));
      };
      pending.set(reqId, { resolve, reject, expire, timer: setTimeout(expire, INVOKE_TIMEOUT_MS) });
      window.postMessage({ channel: BRIDGE_CHANNEL, from: 'bridge', reqId, type: 'invoke', ...payload }, '*');
    });
  }

  function cancelRunner(reqId: string) {
    window.postMessage({ channel: BRIDGE_CHANNEL, from: 'bridge', reqId, type: 'cancel' }, '*');
  }

  /**
   * 向两个执行环境都问一遍。页面不知道会有几个环境回复：第一个回来后再等 graceMs 收齐；
   * firstMs 内一个都没有就返回空数组。
   */
  function collectRunner(payload: Record<string, unknown>, firstMs: number, graceMs = 100): Promise<RunnerReply[]> {
    return new Promise((resolve) => {
      const reqId = `r_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const replies: RunnerReply[] = [];
      const finish = () => { collecting.delete(reqId); resolve(replies); };
      let timer = setTimeout(finish, firstMs);
      collecting.set(reqId, (reply) => {
        replies.push(reply);
        if (replies.length === 1) { clearTimeout(timer); timer = setTimeout(finish, graceMs); }
      });
      window.postMessage({ channel: BRIDGE_CHANNEL, from: 'bridge', reqId, ...payload }, '*');
    });
  }

  // ---------- DOM 骨架采集（给 AI 生成页面技能用，脱敏敏感输入） ----------

  function buildSelector(el: Element): string {
    const testId = el.getAttribute('data-testid') || el.getAttribute('data-test-id');
    if (testId) return `[data-testid="${CSS.escape(testId)}"]`;
    if (el.id && !/^\d/.test(el.id)) return `#${CSS.escape(el.id)}`;
    const aria = el.getAttribute('aria-label');
    if (aria && aria.length <= 40) return `${el.tagName.toLowerCase()}[aria-label="${CSS.escape(aria)}"]`;
    const name = el.getAttribute('name');
    if (name) return `${el.tagName.toLowerCase()}[name="${CSS.escape(name)}"]`;
    const cls = [...el.classList].filter((c) => c.length <= 32 && !/\d{4,}/.test(c)).slice(0, 2);
    return cls.length ? `${el.tagName.toLowerCase()}.${cls.map((c) => CSS.escape(c)).join('.')}` : el.tagName.toLowerCase();
  }

  function isVisible(el: Element): boolean {
    const htmlEl = el as HTMLElement;
    if (htmlEl.hidden) return false;
    const win = el.ownerDocument?.defaultView || window;
    const style = win.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }

  type RootCtx = { root: Document | ShadowRoot; doc: Document; frame?: string; shadow?: string };

  /** 递归收集主文档、所有可访问同源 iframe，以及所有开放 ShadowRoot（跳过插件自己的 FAB）。 */
  function collectRoots(root: Document | ShadowRoot = document, doc: Document = document, frame = '', shadow = ''): RootCtx[] {
    const out: RootCtx[] = [{ root, doc, frame: frame || undefined, shadow: shadow || undefined }];

    // 1. 递归进入开放 Shadow DOM
    for (const el of [...root.querySelectorAll('*')]) {
      if (el.hasAttribute('data-mindwire-ext-fab')) continue;
      if (el.shadowRoot) {
        const hostSel = buildSelector(el);
        const nextShadow = shadow ? `${shadow} >>> ${hostSel}` : hostSel;
        out.push(...collectRoots(el.shadowRoot, doc, frame, nextShadow));
      }
    }

    // 2. 递归进入同源 iframe
    for (const iframe of [...root.querySelectorAll('iframe')]) {
      try {
        const subDoc = iframe.contentDocument;
        if (!subDoc || !subDoc.body) continue;
        const sel = buildSelector(iframe);
        const nextFrame = frame ? `${frame} >>> ${sel}` : sel;
        out.push(...collectRoots(subDoc, subDoc, nextFrame, ''));
      } catch { /* 跨域 iframe 由 allFrames: true 在各自 frameId 中处理 */ }
    }
    return out;
  }

  function describeEl(el: Element, frame?: string, shadow?: string): PageSnapshotElement {
    const input = el as HTMLInputElement;
    const isSecret = input.type === 'password' || /token|secret|key|passwd/i.test(input.name || input.id || '');
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    return {
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || undefined,
      text: text || undefined,
      selector: buildSelector(el),
      ...(frame ? { frame } : {}),
      ...(shadow ? { shadow } : {}),
      type: input.type || undefined,
      name: input.name || undefined,
      placeholder: isSecret ? undefined : (input.placeholder || undefined),
      ariaLabel: el.getAttribute('aria-label') || undefined,
      href: el.tagName === 'A' ? (el.getAttribute('href') || undefined) : undefined,
    };
  }

  function captureSnapshot(): PageSnapshot {
    const roots = collectRoots();
    const seenFrames = new Set<string>();
    const frames: NonNullable<PageSnapshot['frames']> = [];
    for (const r of roots) {
      if (r.frame && !seenFrames.has(r.frame)) {
        seenFrames.add(r.frame);
        frames.push({ selector: r.frame, url: r.doc.location?.href || '', title: r.doc.title || '' });
      }
    }

    const headings: string[] = [];
    const landmarks: string[] = [];
    const tables: PageSnapshot['tables'] = [];
    const forms: PageSnapshot['forms'] = [];
    const actions: PageSnapshot['actions'] = [];

    for (const { root, frame, shadow } of roots) {
      const prefix = [frame, shadow].filter(Boolean).join(' / ');
      for (const el of [...root.querySelectorAll('h1, h2, h3')].filter(isVisible)) {
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        if (t && headings.length < 24) headings.push(prefix ? `[${prefix}] ${t}` : t);
      }
      for (const el of [...root.querySelectorAll('header, nav, main, aside, footer, [role="main"], [role="navigation"]')].filter(isVisible)) {
        if (landmarks.length < 16) landmarks.push(prefix ? `[${prefix}] ${buildSelector(el)}` : buildSelector(el));
      }
      for (const table of [...root.querySelectorAll('table')].filter(isVisible)) {
        if (tables.length >= 8) break;
        tables.push({
          selector: buildSelector(table),
          ...(frame ? { frame } : {}),
          ...(shadow ? { shadow } : {}),
          headers: [...table.querySelectorAll('thead th, tr:first-child th')]
            .map((th) => (th.textContent || '').trim().slice(0, 40))
            .filter(Boolean)
            .slice(0, 12),
          rowCount: table.querySelectorAll('tbody tr').length || table.querySelectorAll('tr').length,
        });
      }
      for (const form of [...root.querySelectorAll('form')].filter(isVisible)) {
        if (forms.length >= 8) break;
        forms.push({
          selector: buildSelector(form),
          ...(frame ? { frame } : {}),
          ...(shadow ? { shadow } : {}),
          fields: [...form.querySelectorAll('input, select, textarea, button')]
            .filter(isVisible)
            .slice(0, 15)
            .map((el) => describeEl(el, frame, shadow)),
        });
      }
      for (const el of [...root.querySelectorAll('button, [role="button"], input[type="submit"], input[type="radio"], input[type="checkbox"], a[href], input[type="search"], select')].filter((n) => isVisible(n) && !n.closest('[data-mindwire-ext-fab]'))) {
        if (actions.length >= 50) break;
        actions.push(describeEl(el, frame, shadow));
      }
    }

    return {
      url: location.href,
      origin: location.origin,
      title: document.title,
      ...(frames.length ? { frames } : {}),
      headings,
      landmarks,
      tables,
      forms,
      actions,
    };
  }

  /** 支持 #frame >>> .item：逐层进入同源 iframe 或 Shadow DOM 再查。 */
  function selectIn(roots: RootCtx[], selector: string): Array<{ el: Element; frame?: string; shadow?: string }> {
    const inner = (el: Element): Node | null => { try { return el.shadowRoot ?? (el as HTMLIFrameElement).contentDocument ?? null; } catch { return null; } };
    const found = new Map<Element, { el: Element; frame?: string; shadow?: string }>();
    // 没有 >>> 就整条交给浏览器；有的话按最外层逗号拆开，各走各的层级
    for (const part of selector.includes('>>>') ? selector.split(/,(?![^([]*[)\]])/) : [selector]) {
      const steps = part.split('>>>').map((s) => s.trim());
      const last = steps.pop()!;
      let scope = roots;
      for (const step of steps) {
        const next = new Set(scope.flatMap((r) => [...r.root.querySelectorAll(step)].map(inner)));
        scope = roots.filter((r) => next.has(r.root));
      }
      for (const { root, frame, shadow } of scope) for (const el of root.querySelectorAll(last)) if (!found.has(el)) found.set(el, { el, frame, shadow });
    }
    return [...found.values()];
  }

  function queryDom(params: { selector?: string; text?: string; limit?: number }) {
    const limit = Math.min(Math.max(1, Number(params.limit) || 10), 25);
    const selector = typeof params.selector === 'string' ? params.selector.trim() : '';
    const textQuery = typeof params.text === 'string' ? params.text.trim().toLowerCase() : '';

    const matched: Array<{ el: Element; frame?: string; shadow?: string }> = [];
    const roots = collectRoots();
    if (selector) matched.push(...selectIn(roots, selector).filter(({ el }) => !el.closest('[data-mindwire-ext-fab]')));
    else for (const { root, frame, shadow } of roots) {
      if (textQuery) {
        const all = [...root.querySelectorAll('*')].filter((el) => !el.closest('[data-mindwire-ext-fab]') && isVisible(el));
        for (const el of all) {
          const txt = (el.textContent || '').trim().toLowerCase();
          if (!txt || !txt.includes(textQuery) || txt.length > 300) continue;
          const childHit = [...el.children].some((c) => (c.textContent || '').trim().toLowerCase().includes(textQuery));
          if (!childHit) matched.push({ el, frame, shadow });
        }
      }
    }

    const items = matched.slice(0, limit).map(({ el, frame, shadow }) => {
      const parent = el.parentElement;
      const attrs: Record<string, string> = {};
      for (const a of ['id', 'role', 'name', 'type', 'aria-label', 'data-testid', 'placeholder', 'href']) {
        const v = el.getAttribute(a);
        if (v) attrs[a] = v.slice(0, 80);
      }
      return {
        tag: el.tagName.toLowerCase(),
        selector: buildSelector(el),
        ...(frame ? { frame } : {}),
        ...(shadow ? { shadow } : {}),
        parentSelector: parent ? buildSelector(parent) : undefined,
        classes: [...el.classList].slice(0, 6),
        text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
        attrs,
        childCount: el.children.length,
        visible: isVisible(el),
      };
    });

    return { total: matched.length, shown: items.length, items };
  }

  // ---------- 可选页面悬浮球 FAB（可拖到任意位置，点击打开 Side Panel） ----------

  let fabHost: HTMLDivElement | null = null;
  let fabResizeHandler: (() => void) | null = null;

  function mountFab() {
    // 仅在顶层窗口渲染悬浮球，避免 allFrames: true 在子 iframe 中重复出现
    if (window !== window.top || fabHost || !document.body) return;
    const host = document.createElement('div');
    host.dataset.mindwireExtFab = '';
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .fab {
        position: fixed; right: 24px; bottom: 24px; z-index: 2147483000;
        width: 52px; height: 52px; border-radius: 50%; border: 0; padding: 0;
        background: #08112a; color: #fbf0df; cursor: pointer;
        display: flex; align-items: center; justify-content: center;
        box-shadow: 0 6px 18px rgba(8, 17, 42, .28), 0 0 0 1px rgba(255,255,255,.08) inset;
        touch-action: none; user-select: none; transition: transform .15s;
      }
      .fab:hover:not(.dragging) { transform: scale(1.06); }
      .fab.dragging { cursor: grabbing; transition: none; }
      .fab svg { width: 32px; height: auto; display: block; transition: transform .7s cubic-bezier(.34,1.8,.5,1); }
      .fab:hover:not(.dragging) svg { transform: rotate(180deg); }
    `;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fab';
    btn.title = 'MindWire（拖动可移动位置，点击打开侧边栏）';
    btn.setAttribute('aria-label', 'Open MindWire Side Panel');
    btn.innerHTML = MARK_SVG;
    shadow.append(style, btn);
    document.body.append(host);
    fabHost = host;

    const FAB_KEY = 'mindwire.ext.fab';
    const FAB_SIZE = 52, MARGIN = 8, THRESHOLD = 5;
    let pos: { x: number; y: number } | null = null;
    try {
      const saved = JSON.parse(localStorage.getItem(FAB_KEY) || 'null');
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) pos = saved;
    } catch { /* ignore */ }

    const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));
    const applyPos = () => {
      if (!pos) return;
      pos = {
        x: Math.round(clamp(pos.x, MARGIN, innerWidth - FAB_SIZE - MARGIN)),
        y: Math.round(clamp(pos.y, MARGIN, innerHeight - FAB_SIZE - MARGIN)),
      };
      Object.assign(btn.style, { left: `${pos.x}px`, top: `${pos.y}px`, right: 'auto', bottom: 'auto' });
    };
    applyPos();
    fabResizeHandler = applyPos;
    window.addEventListener('resize', applyPos);

    let suppressClick = false;
    btn.addEventListener('pointerdown', (down) => {
      if (down.button !== 0) return;
      const r = btn.getBoundingClientRect();
      let moved = false;
      const move = (e: PointerEvent) => {
        const dx = e.clientX - down.clientX, dy = e.clientY - down.clientY;
        if (!moved) {
          if (Math.hypot(dx, dy) < THRESHOLD) return;
          moved = true;
          btn.classList.add('dragging');
          try { btn.setPointerCapture(down.pointerId); } catch { /* ignore */ }
        }
        pos = { x: r.left + dx, y: r.top + dy };
        applyPos();
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        if (!moved) return;
        btn.classList.remove('dragging');
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
        try { if (pos) localStorage.setItem(FAB_KEY, JSON.stringify(pos)); } catch { /* ignore */ }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });

    btn.addEventListener('click', () => {
      if (suppressClick) { suppressClick = false; return; }
      chrome.runtime.sendMessage({ type: 'mw-ext:open-sidepanel' }).catch(() => {});
    });
  }

  function unmountFab() {
    if (fabResizeHandler) {
      window.removeEventListener('resize', fabResizeHandler);
      fabResizeHandler = null;
    }
    fabHost?.remove();
    fabHost = null;
  }

  async function syncFabSetting() {
    try {
      const res = await chrome.storage.local.get('mw.ext.settings');
      const show = !!res['mw.ext.settings']?.showFab;
      if (show) mountFab(); else unmountFab();
    } catch { /* ignore */ }
  }

  void syncFabSetting();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes['mw.ext.settings']) {
      void syncFabSetting();
    }
  });

  // ---------- 响应来自 Side Panel / Service Worker 的指令 ----------

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;

    if (msg.type === 'mw-ext:ping') {
      sendResponse({ ok: true, url: location.href, title: document.title, origin: location.origin });
      return false;
    }

    if (msg.type === 'mw-ext:snapshot') {
      sendResponse({ ok: true, snapshot: captureSnapshot() });
      return false;
    }

    if (msg.type === 'mw-ext:query_dom') {
      try {
        sendResponse({ ok: true, result: queryDom({ selector: msg.selector, text: msg.text, limit: msg.limit }) });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
      return false;
    }

    if (msg.type === 'mw-ext:wait_test') {
      const testId = String(msg.testId || '');
      const expire = () => {
        pending.delete(testId);
        sendResponse({ ok: false, error: `试跑 ${INVOKE_TIMEOUT_MS / 1000} 秒内没有返回结果：动作可能一直在等页面变化，或者页面中途跳转了。它可能已经执行了一部分` });
      };
      pending.set(testId, {
        resolve: (result) => sendResponse({ ok: true, result }),
        reject: (err) => sendResponse({ ok: false, error: err.message }),
        expire,
        timer: setTimeout(expire, INVOKE_TIMEOUT_MS),
      });
      return true;
    }

    if (msg.type === 'mw-ext:describe') {
      void collectRunner({ type: 'describe' }, 800).then((replies) => {
        sendResponse({ ok: true, skills: mergeLiveSkills(replies.filter((r) => r.ok).map((r) => r.result as LiveSkill[])) });
      });
      return true;
    }

    if (msg.type === 'mw-ext:list_tools') {
      (async () => {
        try {
          const replies = await collectRunner({ type: 'list_tools', domain: msg.domain }, 4_000);
          const lists = replies.filter((r) => r.ok).map((r) => r.result as ToolList);
          if (!lists.length) throw new Error(replies.find((r) => r.error)?.error || '页面技能未响应（请确认已启用「允许用户脚本」并刷新页面）');
          sendResponse({ ok: true, result: mergeToolLists(lists) });
        } catch (err) {
          sendResponse({ ok: false, error: (err as Error).message });
        }
      })();
      return true;
    }

    if (msg.type === 'mw-ext:cancel') {
      const reqId = String(msg.callId);
      const entry = pending.get(reqId);
      if (entry) {
        pending.delete(reqId);
        clearTimeout(entry.timer);
        cancelRunner(reqId);
        entry.reject(new Error('已取消'));
      }
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'mw-ext:invoke') {
      (async () => {
        try {
          const result = await invokeRunner(String(msg.callId), { tool: msg.tool, args: msg.args, approved: !!msg.approved });
          sendResponse({ ok: true, result });
        } catch (err) {
          sendResponse({ ok: false, error: (err as Error).message, timedOut: err instanceof InvokeTimeout });
        }
      })();
      return true;
    }

    return false;
  });
}
