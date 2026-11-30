// MindWire 智能体控制台（也是业务页浮层面板里的那个智能体）：界面层。
// 运行时在 runtime.ts，智能体配置在 profiles.ts / agents/，这里只管 DOM：页面列表与调试调用、对话、审批卡、历史、续跑。
// 三种所处位置：
// - 顶层打开：控制台，可以嵌入 / 弹窗打开业务页；
// - 被 MindWire.init 的浮层嵌入（父页讲 mindwire/1）：只留对话，标题栏有「收起」；
// - 被别的页面 SDK 当面板嵌入：由插件（ConsolePlugin）接管和父页的通信，外壳是对方的。
import type { AgentEvent } from '@earendil-works/pi-agent-core';
import { PageHub, type ComposeEvent, type PageConn } from '../agent/hub.ts';
import * as models from '../agent/model.ts';
import { agents, getAgent, type AgentProfile } from '../agent/profiles.ts';
import { AgentRuntime } from '../agent/runtime.ts';
import * as store from '../agent/store.ts';
import type { AgentState, ConfirmSpec } from '../core/wire.ts';

/** 插件拿到的东西。 */
export type PluginContext = {
  hub: PageHub;
  config: ConsoleConfig;
  profile: AgentProfile;
  /** 填入输入框；send 为真且空闲时直接发送 */
  compose(text: string, send: boolean): void;
  /** 在对话里显示一条系统提示 */
  notice(text: string): void;
};

/** 一个生效的插件。都是可选的。 */
export type PluginInstance = {
  /** 外壳由宿主页提供（别的 SDK 的浮层）：隐藏页面列表，只留对话 */
  embedded?: boolean;
  /** 运行状态（悬浮按钮表情） */
  state?(state: AgentState): void;
  /** 会话落盘之后（例如把会话 id 回报给宿主页，按页绑定） */
  saved?(session: store.Session): void;
  /** 启动时由插件决定接哪个会话；有它就不走默认逻辑 */
  restore?(runtime: AgentRuntime): Promise<store.Session | undefined>;
};

/**
 * 控制台插件：接别的协议（例如某个已有页面 SDK 的父页协议）、换会话绑定方式。
 * activate 在启动时调用一次，返回 null 表示这次不适用（比如不是被那个 SDK 嵌入的）。
 * 页面连接本身用 hub.attach(Driver) 挂进来，对智能体一视同仁。
 */
export type ConsolePlugin = { name: string; activate(ctx: PluginContext): PluginInstance | null | undefined };

export type ConsoleConfig = {
  allowOrigins: string[] | '*';
  /** 控制台「嵌入 / 弹窗打开」的默认地址 */
  defaultPage?: string;
  /** 本部署启用的智能体 id；不填 = 已注册的全部 */
  agents?: string[];
  /** 地址上没有 ?agent= 时用哪个，默认 default */
  defaultAgent?: string;
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k === 'class') el.className = String(v); else (el as any)[k] = v;
  el.append(...children);
  return el;
}

/** 按 ?agent= 选智能体；不在本部署启用名单里的不给用。 */
export function pickAgent(config: ConsoleConfig, search = location.search): { profile: AgentProfile; warning?: string } {
  const enabled = (config.agents?.length ? config.agents : agents().map((a) => a.id)).filter((id) => getAgent(id));
  const fallback = getAgent(config.defaultAgent && enabled.includes(config.defaultAgent) ? config.defaultAgent : enabled[0] ?? 'default') ?? agents()[0];
  if (!fallback) throw new Error('没有注册任何智能体');
  const wanted = new URLSearchParams(search).get('agent')?.trim();
  if (!wanted) return { profile: fallback };
  if (!enabled.includes(wanted)) return { profile: fallback, warning: `本部署没有启用智能体「${wanted}」，已改用 ${fallback.name}。可用：${enabled.join(', ')}` };
  return { profile: getAgent(wanted)! };
}

export function startConsole(config: ConsoleConfig, options: { plugins?: ConsolePlugin[] } = {}) {
  const { profile, warning } = pickAgent(config);
  const panel = window.parent !== window; // 嵌在业务页里当侧栏
  document.body.classList.toggle('panel', panel);
  document.title = profile.name;
  $('agent-name').textContent = profile.name;
  $('agent-name').title = profile.description ?? '';

  let settings = models.load();
  const log = $('log');
  const input = $<HTMLTextAreaElement>('input');
  if (profile.placeholder) input.placeholder = profile.placeholder;
  const scroll = () => { log.scrollTop = log.scrollHeight; };
  const system = (text: string) => { log.append(h('div', { class: 'msg system', textContent: text })); scroll(); };

  // ---------- 运行状态：page-sdk 的悬浮按钮 / MindWire 浮层的悬浮按钮 ----------
  let plugins: PluginInstance[] = [];
  const hub = new PageHub({ allowOrigins: config.allowOrigins, confirm: confirmCard, bizIds: profile.bizIds });
  const setState = (state: AgentState) => { for (const p of plugins) p.state?.(state); hub.notifyParent({ type: 'state', state }); };

  // ---------- 审批 ----------
  function confirmCard(spec: ConfirmSpec, page: PageConn): Promise<boolean> {
    setState('ask');
    return new Promise((resolve) => {
      const yes = h('button', { class: 'primary', textContent: spec.confirmText || '确认执行' });
      const no = h('button', { textContent: '拒绝' });
      const card = h('div', { class: 'confirm' },
        h('strong', { textContent: `${page.info.displayName || page.key} 请求写操作：${spec.title}` }),
        ...(spec.summary ? [h('p', { textContent: spec.summary })] : []),
        ...(spec.fields?.length ? [h('dl', {}, ...spec.fields.flatMap((f) => [h('dt', { textContent: f.label }), h('dd', { textContent: f.value })]))] : []),
        h('div', { class: 'row' }, yes, no));
      const done = (ok: boolean) => {
        yes.disabled = no.disabled = true; card.classList.add(ok ? 'approved' : 'rejected');
        card.append(h('small', { textContent: ok ? '已确认' : '已拒绝' })); setState('tool'); resolve(ok);
      };
      yes.onclick = () => done(true); no.onclick = () => done(false);
      log.append(card); scroll(); yes.focus();
    });
  }

  const runtime = new AgentRuntime({ profile, hub, settings: () => settings, onSaved: (s) => { for (const p of plugins) p.saved?.(s); } });
  const agent = runtime.agent;

  const compose = (text: string, sendNow: boolean) => {
    input.value = text; input.focus();
    if (sendNow && !runtime.streaming) void send();
  };
  hub.addEventListener('compose', (e) => { const { text, send } = (e as ComposeEvent).detail; compose(text, send); });
  plugins = (options.plugins ?? []).flatMap((plugin) => {
    try { const on = plugin.activate({ hub, config, profile, compose, notice: system }); return on ? [on] : []; }
    catch (e) { console.warn(`[mindwire] 插件 ${plugin.name} 启动失败`, e); return []; }
  });
  document.body.classList.toggle('embedded', plugins.some((p) => p.embedded));
  if (warning) system(warning);

  // ---------- 页面列表 + 调试调用 ----------
  const pagesEl = $('pages');
  function renderPages() {
    const pages = hub.list();
    pagesEl.replaceChildren(...(pages.length ? pages.map(pageCard) : [h('p', { class: 'hint', textContent: panel ? '正在连接所在页面…' : '还没有连接业务页。在上方填地址，嵌入或用弹窗打开。' })]));
    $('status').textContent = pages.length ? `${pages.length} 个页面在线` : '无页面';
    // MindWire 浮层嵌着我们：标题栏给一个「收起」，由页面收起面板
    const shell = pages.some((p) => p.channel === 'parent' && p.info.shell);
    $('collapse').hidden = !shell;
    document.body.classList.toggle('shell', shell);
  }
  function pageCard(page: PageConn) {
    const select = h('select', {}, ...(page.tools?.tools ?? []).map((t) => h('option', { value: t.name, textContent: t.title ? `${t.name} · ${t.title}` : t.name })));
    const args = h('textarea', { rows: 3, spellcheck: false, value: '{"action": ""}' });
    const out = h('pre', { class: 'out' });
    const run = h('button', { textContent: '调用' });
    run.onclick = async () => {
      out.textContent = '…';
      try { out.textContent = JSON.stringify(await hub.invoke(page.key, select.value, JSON.parse(args.value || '{}')), null, 1); }
      catch (e) { out.textContent = '错误：' + (e as Error).message; }
    };
    const close = h('button', { class: 'quiet', textContent: page.channel === 'iframe' ? '移除' : page.channel === 'popup' ? '关闭' : '' });
    close.hidden = page.channel === 'parent' || page.channel === 'opener';
    close.onclick = () => hub.close(page.key);
    const refresh = h('button', { class: 'quiet', textContent: '刷新技能' });
    refresh.onclick = () => void hub.listTools(page.key).catch((e) => { out.textContent = '错误：' + e.message; });
    return h('details', { class: 'page', open: !panel },
      h('summary', {}, h('b', { textContent: page.key }), ` ${page.info.title || page.info.url} `, h('small', { textContent: `${page.channel} · ${page.origin}` })),
      h('ul', {}, ...(page.tools?.tools ?? []).map((t) => h('li', {}, h('code', { textContent: t.name }), ' ', t.description.split('\n')[0]))),
      h('div', { class: 'debug' }, select, args, h('div', { class: 'row' }, run, refresh, close), out));
  }
  hub.addEventListener('change', renderPages);
  renderPages();
  // 新上线的页面先拉一次技能，列表里才看得到
  hub.addEventListener('change', () => { for (const p of hub.list()) if (!p.tools) void hub.listTools(p.key).catch(() => {}); });
  $('collapse').onclick = () => hub.notifyParent({ type: 'panel', action: 'close' });

  const url = $<HTMLInputElement>('url');
  url.value = config.defaultPage ?? '';
  $('embed').onclick = () => { try { hub.embed(url.value, $('frames')); } catch (e) { alert((e as Error).message); } };
  $('open').onclick = () => { try { hub.open(url.value); } catch (e) { alert((e as Error).message); } };

  // ---------- 设置 ----------
  const dialog = $<HTMLDialogElement>('settings');
  const field = (name: string) => dialog.querySelector(`[name="${name}"]`) as HTMLInputElement;
  function fill() { for (const k of ['api', 'baseUrl', 'apiKey', 'model', 'headers'] as const) field(k).value = settings[k]; field('remember').checked = settings.remember; }
  $('open-settings').onclick = () => { fill(); dialog.showModal(); };
  dialog.querySelector('form')!.addEventListener('submit', (e) => {
    if ((e.submitter as HTMLButtonElement | null)?.value === 'cancel') return;
    settings = { ...settings, api: field('api').value as models.ApiKind, baseUrl: field('baseUrl').value.trim(), apiKey: field('apiKey').value.trim(), model: field('model').value.trim(), headers: field('headers').value, remember: field('remember').checked };
    models.store(settings);
  });

  // ---------- 对话渲染（实时事件和历史恢复共用） ----------
  let bubble: HTMLElement | null = null;
  const cards = new Map<string, HTMLElement>();
  const textOf = (m: any) => (m.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('');
  const userBubble = (text: string) => { log.append(h('div', { class: 'msg user', textContent: text })); scroll(); };
  function welcome() {
    if (!profile.welcome && !profile.description) return;
    log.append(h('div', { class: 'msg welcome', textContent: profile.welcome ?? profile.description ?? '' }));
  }
  function assistantText(m: any, live: boolean) {
    const text = textOf(m);
    if (!bubble && (text || m.errorMessage)) { bubble = h('div', { class: 'msg assistant' }); log.append(bubble); }
    if (bubble) bubble.textContent = text + (m.errorMessage ? `\n⚠ ${m.errorMessage}` : '');
    if (!live) bubble = null;
    scroll();
  }
  function toolStart(id: string, name: string, args: unknown) {
    const card = h('details', { class: 'tool' }, h('summary', { textContent: `⚙ ${name} ${JSON.stringify(args ?? {}).slice(0, 200)}` }));
    cards.set(id, card); log.append(card); scroll();
  }
  function toolEnd(id: string, content: any[], isError: boolean) {
    const card = cards.get(id);
    card?.classList.add(isError ? 'error' : 'done');
    card?.append(h('pre', { textContent: (content ?? []).map((c: any) => c.type === 'text' ? c.text : `[${c.type}]`).join('\n').slice(0, 4000) }));
  }
  function renderHistory(messages: any[]) {
    log.replaceChildren(); cards.clear(); bubble = null;
    if (!messages.length) welcome();
    for (const m of messages) {
      if (m.role === 'user') userBubble(store.userText(m));
      else if (m.role === 'assistant') {
        assistantText(m, false);
        for (const c of m.content ?? []) if (c.type === 'toolCall') toolStart(c.id, c.name, c.arguments);
      } else if (m.role === 'toolResult') toolEnd(m.toolCallId, m.content, m.isError);
    }
  }
  welcome();

  runtime.subscribe((event: AgentEvent) => {
    switch (event.type) {
      case 'agent_start': setState('busy'); break;
      case 'message_update': if ((event.message as any).role === 'assistant') assistantText(event.message, true); break;
      case 'message_end': if ((event.message as any).role === 'assistant') assistantText(event.message, false); break;
      case 'tool_execution_start': toolStart(event.toolCallId, event.toolName, event.args); setState('tool'); break;
      case 'tool_execution_end': toolEnd(event.toolCallId, event.result?.content, event.isError); setState('busy'); break;
      case 'agent_end': busy(false); void renderHistoryList(); setState('done'); break;
    }
  });

  // ---------- 发送 / 继续 ----------
  function busy(on: boolean) { $<HTMLButtonElement>('send').hidden = on; $<HTMLButtonElement>('stop').hidden = !on; input.disabled = on; if (!on) input.focus(); }
  function ready(): boolean {
    const issues = runtime.problems();
    if (!issues.length) return true;
    system('请先在设置里配置模型：' + issues.join('；')); fill(); dialog.showModal();
    return false;
  }
  async function run(start: () => Promise<void>) {
    busy(true);
    try { await start(); }
    catch (e) { system('出错：' + (e as Error).message); busy(false); setState('idle'); }
  }
  async function send() {
    const text = input.value.trim();
    if (!text || runtime.streaming || !ready()) return;
    $('resume-bar').hidden = true;
    input.value = '';
    log.querySelector('.welcome')?.remove();
    userBubble(text);
    await run(() => runtime.prompt(text));
  }
  $('send').onclick = () => void send();
  $('stop').onclick = () => runtime.abort();
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); } });
  $('resume').onclick = () => { if (runtime.streaming || !ready()) return; $('resume-bar').hidden = true; void run(() => runtime.continue()); };

  // ---------- 会话切换 ----------
  function load(next: store.Session, boot = false) {
    const { interrupted, repaired, autoResume } = runtime.load(next);
    renderHistory(runtime.session.messages);
    $('resume-bar').hidden = !interrupted;
    if (!interrupted) return;
    // 工具都有结果（典型：goto 回执后页面才跳）、刚刚才断：等页面重新上线后自动接着做
    $('resume-note').textContent = repaired
      ? `上一轮被页面刷新或跳转打断，有 ${repaired} 个页面调用没收到结果（可能已执行）。点「继续」让智能体先核实再接着做。`
      : '上一轮被页面刷新或跳转打断。';
    if (boot && autoResume) {
      $('resume-note').textContent = '页面跳转后已重新连上，正在继续上一轮…';
      whenPagesOnline(5000).then(() => { if (!runtime.streaming && !$('resume-bar').hidden && !runtime.problems().length) $('resume').click(); });
    }
  }
  function whenPagesOnline(timeout: number): Promise<void> {
    return new Promise((resolve) => {
      if (hub.list().length) return resolve();
      const done = () => { hub.removeEventListener('change', check); clearTimeout(timer); resolve(); };
      const check = () => { if (hub.list().length) done(); };
      const timer = setTimeout(done, timeout);
      hub.addEventListener('change', check);
    });
  }
  function fresh() {
    if (runtime.streaming) return;
    runtime.fresh();
    renderHistory([]);
    $('resume-bar').hidden = true;
    void renderHistoryList();
  }
  $('reset').onclick = fresh;

  const historyDialog = $<HTMLDialogElement>('history');
  const when = (t: number) => new Date(t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  async function renderHistoryList() {
    const sessions = await store.list(profile.id).catch(() => []);
    $('history-list').replaceChildren(...(sessions.length ? sessions.map((s) => {
      const open = h('button', { class: 'item' + (s.id === runtime.session.id ? ' on' : '') },
        h('b', { textContent: s.title }),
        h('small', { textContent: `${when(s.updatedAt)} · ${s.count} 条 · ${[...new Set(s.pages.map((p) => p.bizId))].join(', ') || '无页面'}` }));
      open.onclick = async () => {
        if (runtime.streaming) return;
        const full = await store.get(s.id); if (full) load(full);
        historyDialog.close();
      };
      const del = h('button', { class: 'quiet', textContent: '删除', title: '删除这个会话' });
      del.onclick = async () => { await store.remove(s.id); if (s.id === runtime.session.id) fresh(); void renderHistoryList(); };
      return h('div', { class: 'row' }, open, del);
    }) : [h('p', { class: 'hint', textContent: '还没有保存的会话。' })]));
  }
  $('open-history').onclick = () => { void renderHistoryList(); historyDialog.showModal(); };
  $('clear-history').onclick = async () => {
    if (!confirm('清空本浏览器里保存的全部 MindWire 会话（所有智能体）？无法恢复。')) return;
    await store.clear(); fresh(); historyDialog.close();
  };

  // 启动：找回该接着用的会话（面板被业务页跳转重载时靠它接上）
  void (async () => {
    try {
      const slot = (key: string) => store.useTab(`${profile.id}.${key}`);
      let found: store.Session | undefined;
      const owner = plugins.find((p) => p.restore);
      if (owner) found = await owner.restore!(runtime);
      else if (panel) {
        // 先等所在业务页通告，拿到它的 tab id / pageId 再找会话
        await whenPagesOnline(3000);
        const parent = hub.list().find((p) => p.channel === 'parent')?.info;
        if (parent?.pageId) { slot(`page.${parent.bizId}.${parent.pageId}`); found = await runtime.restore({ recent: false }); }
        else { if (parent?.tab) slot(`tab.${parent.tab}`); found = await runtime.restore({ bizId: parent?.bizId }); }
      } else found = await runtime.restore();
      if (found && !agent.state.messages.length) load(found, true);
    } catch (e) { console.warn('[mindwire] 读取会话失败', e); }
  })();

  (window as any).mindwire = { hub, agent, runtime, store, profile, session: () => runtime.session };
  return { hub, runtime };
}
