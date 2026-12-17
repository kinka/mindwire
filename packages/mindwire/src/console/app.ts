// MindWire 智能体控制台（也是业务页浮层面板里的那个智能体）：界面层。
// 运行时在 runtime.ts，智能体配置在 profiles.ts，对话界面是 chat/ 的 ChatPanel；这里只管控制台自己的东西：
// 页面列表与调试调用、嵌入 / 弹窗打开业务页、插件、浮层的运行状态和会话绑定。
// 三种所处位置：
// - 顶层打开：控制台，可以嵌入 / 弹窗打开业务页；
// - 被 MindWire.init 的浮层嵌入（父页讲 mindwire/1）：只留对话，标题栏有「收起」；
// - 被别的页面 SDK 当面板嵌入：由插件（ConsolePlugin）接管和父页的通信，外壳是对方的。
import type { StreamFn } from '@earendil-works/pi-agent-core';
import { PageHub, type ComposeEvent, type PageConn } from '../agent/hub.ts';
import { McpHub, mcpStore, type McpPreset } from '../agent/mcp.ts';
import * as models from '../agent/model.ts';
import { agents, getAgent, type AgentProfile } from '../agent/profiles.ts';
import { AgentRuntime } from '../agent/runtime.ts';
import { WAIT_RULES, hubWaits, waitTools } from '../agent/waits.ts';
import { EXPAND_LIMIT, splitTools } from '../agent/tools.ts';
import * as store from '../agent/store.ts';
import { ChatPanel } from '../chat/panel.ts';
import { h } from '../chat/dom.ts';
import { ICONS } from '../chat/icons.ts';
import { mcpSection } from '../chat/mcp.ts';
import { connectWaits } from '../chat/waits.ts';
import { cleanScenes, cleanTheme } from '../core/theme.ts';
import { lang, t } from '../core/i18n.ts';
import { PROBE_BLOCKED, PROBE_CORS, PROBE_UNKNOWN, probeWebSecurity } from './probe.ts';
import type { AgentState, DomainInfo, PageState } from '../core/wire.ts';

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
  /**
   * 部署方建议的模型接口：没保存过设置的用户以它为默认值。loginAuth：接口认登录态（同源网关的 Cookie），Key 可不填；
   * loginUrl：那个站点的登录页，用登录态请求被拒（401/403）时，对话里给「去登录」。
   */
  llm?: { baseUrl?: string; api?: models.ApiKind; model?: string; loginAuth?: boolean; loginUrl?: string };
  /** 部署方预置的 MCP 服务器（不含令牌）：用户没保存过 MCP 设置时作为初始列表，令牌由用户在设置里填 */
  mcpServers?: McpPreset[];
  /**
   * 部署方锁定、用户在设置里改不了的部分：
   * llm —— 接口类型、地址、模型固定为上面 llm 给的值（用户只填自己的 Key）；
   * mcp —— 只能用 mcpServers 里的服务器，不能增删、不能改地址和确认方式（没给 mcpServers 就是不开放 MCP）。
   * 这是界面和本地设置层面的约束，挡误操作和普通用户；强制的一层在服务端（模型网关、MCP 代理、出口白名单）。
   */
  managed?: { llm?: boolean; mcp?: boolean };
  /**
   * 浏览器安全探测（见 probe.ts）：启动时检查同源策略是否被关掉。
   * block（默认）—— 被关掉、或没能完成检测（超时、脚本被拦）就不提供服务，后者可重新检测；warn —— 只在对话里提示；off —— 不探测。
   */
  securityProbe?: 'block' | 'warn' | 'off';
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** console.html 里写死的中文：英文界面时换掉。 */
function localizeShell() {
  document.documentElement.lang = lang() === 'zh' ? 'zh-CN' : 'en';
  if (lang() === 'zh') return;
  const url = document.getElementById('url') as HTMLInputElement | null;
  if (url) url.placeholder = 'Business page URL, e.g. http://localhost:5181/';
  const set = (id: string, text: string) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  set('embed', 'Embed here'); set('open', 'Open in popup');
  const hint = document.querySelector('#connect .hint');
  if (hint) hint.textContent = 'Both talk through window references and postMessage, never through a server. The popup must be opened by your click (browsers only allow popups from a user gesture).';
}

/** 按 ?agent= 选智能体；不在本部署启用名单里的不给用。 */
export function pickAgent(config: ConsoleConfig, search = location.search): { profile: AgentProfile; warning?: string } {
  const enabled = (config.agents?.length ? config.agents : agents().map((a) => a.id)).filter((id) => getAgent(id));
  const fallback = getAgent(config.defaultAgent && enabled.includes(config.defaultAgent) ? config.defaultAgent : enabled[0] ?? 'default') ?? agents()[0];
  if (!fallback) throw new Error(t('没有注册任何智能体', 'No agent is registered'));
  const wanted = new URLSearchParams(search).get('agent')?.trim();
  if (!wanted) return { profile: fallback };
  if (!enabled.includes(wanted)) return { profile: fallback, warning: t(`本部署没有启用智能体「${wanted}」，已改用 ${fallback.name}。可用：${enabled.join(', ')}`, `Agent "${wanted}" is not enabled on this deployment; using ${fallback.name}. Available: ${enabled.join(', ')}`) };
  return { profile: getAgent(wanted)! };
}

/**
 * 演示模式：没配模型的访客也能点「先看演示」，用一个不连模型的 streamFn 走预设剧本（例如站点的 site/scripted.ts）。
 * 存在 localStorage，面板和控制台共用；用户保存了能用的模型设置后自动退出。
 */
export type ScriptedMode = { streamFn: StreamFn; label?: string; notice?: string };
const SCRIPTED_KEY = 'mindwire.scripted';

export function startConsole(config: ConsoleConfig, options: { plugins?: ConsolePlugin[]; scripted?: ScriptedMode } = {}) {
  const { profile, warning } = pickAgent(config);
  const panelMode = window.parent !== window; // 嵌在业务页里当侧栏
  document.body.classList.toggle('panel', panelMode);
  document.title = profile.name;
  localizeShell();

  // 部署方给的模型接口作默认值；用户保存过的设置优先
  const { loginUrl, ...suggested } = config.llm ?? {};
  const llm = Object.fromEntries(Object.entries(suggested).filter(([, v]) => v)) as Partial<models.Settings>;
  const saved = models.settingsStore({ key: 'mindwire.settings', secrets: { apiKey: 'mindwire.key' }, defaults: { ...models.defaults, ...llm } });
  // 锁定时这几项总是部署方的值：本地存的设置被改过也不认
  const pinned = config.managed?.llm
    ? { api: models.defaults.api, ...Object.fromEntries((['api', 'baseUrl', 'model', 'loginAuth'] as const).filter((k) => k in llm).map((k) => [k, llm[k]])) } as Partial<models.Settings>
    : {};
  const pin = (s: models.Settings): models.Settings => ({ ...s, ...pinned, ...(config.managed?.llm ? { relay: false } : {}) });
  let settings = pin(saved.load());
  const scripted = options.scripted;
  const scriptedOn = () => !!scripted && localStorage.getItem(SCRIPTED_KEY) === 'on' && models.problems(settings).length > 0;
  let plugins: PluginInstance[] = [];
  let chat: ChatPanel;
  const setState = (state: AgentState) => { for (const p of plugins) p.state?.(state); hub.notifyParent({ type: 'state', state }); };
  const hub = new PageHub({
    allowOrigins: config.allowOrigins, bizIds: profile.bizIds,
    confirm: async (spec, page) => {
      setState('ask');
      try { return await chat.confirmCard(spec, page.info.displayName || page.key); } finally { setState('tool'); }
    },
  });
  // 远程 MCP 服务器：在设置里配置，浏览器直接连接；同一个错误只提示一次，恢复后再出错再提示
  const mcpServers = mcpStore({ presets: config.mcpServers, locked: !!config.managed?.mcp });
  const mcpErrors = new Map<string, string>();
  const mcp = new McpHub({
    servers: () => mcpServers.load(),
    confirm: async (spec, server) => {
      setState('ask');
      try { return await chat.confirmCard(spec, `MCP ${server.name}`, t('请求调用', 'wants to call')); } finally { setState('tool'); }
    },
    onError: (server, error) => {
      if (mcpErrors.get(server.id) === error.message) return;
      mcpErrors.set(server.id, error.message);
      chat.notice(t(`MCP 服务器「${server.name || server.url}」本轮不可用，已跳过：${error.message}`, `MCP server "${server.name || server.url}" is unavailable this turn and was skipped: ${error.message}`), true);
    },
    onListed: (server) => { mcpErrors.delete(server.id); },
  });
  const realStream = models.streamFn(() => settings);
  // 等待与唤醒：页面上的长任务做完（或到点）自动继续。没有页面在线时不给，免得白占工具说明
  const waits = hubWaits(hub);
  const canWait = () => profile.waits !== false && hub.list().length > 0;
  const runtime: AgentRuntime = new AgentRuntime({
    profile, hub, prompt: () => canWait() ? `\n\n${WAIT_RULES}` : '', settings: () => settings,
    ...(scripted ? { streamFn: ((model, context, opts) => scriptedOn() ? scripted.streamFn(model, context, opts) : realStream(model, context, opts)) as StreamFn } : {}),
    tools: async () => [...await mcp.tools(), ...(canWait() ? waitTools(waiter, waits.skills) : [])],
    onSaved: (s) => { for (const p of plugins) p.saved?.(s); },
  });

  const waiter = connectWaits(runtime, () => chat, waits);
  waits.bind(waiter);

  // ---------- 对话 ----------
  const status = h('span', { class: 'mw-console-status' });
  const collapse = h('button', { type: 'button', class: 'mw-icon', innerHTML: ICONS.minimize, 'data-tip': t('收起面板', 'Minimize panel'), 'aria-label': t('收起面板', 'Minimize panel'), hidden: true });
  chat = new ChatPanel({
    runtime,
    container: $('chat'),
    layout: { mode: 'fill' },
    title: profile.name,
    empty: profile.welcome ?? profile.description,
    placeholder: profile.placeholder,
    settings: {
      get: () => settings,
      set: (s) => { settings = pin(s); saved.store(settings); if (!models.problems(settings).length) localStorage.removeItem(SCRIPTED_KEY); },
      ...(Object.keys(pinned).length ? { locked: { fields: Object.keys(pinned).filter((k) => k !== 'loginAuth'), note: t('本部署统一指定，不能修改', 'Set by this deployment; cannot be changed') } } : {}),
      baseUrlDefault: llm.baseUrl,
      loginUrl,
      sections: [mcpSection({ store: mcpServers, hub: mcp })],
      guideHint: t('Key 只保存在这个浏览器里，由浏览器直接发给模型接口（接口须允许本站跨域）。以后可以在右上角的「模型设置」里修改。', 'Your key stays in this browser and goes straight to the model endpoint (which must allow this site cross-origin). You can change it later under Model settings (top right).'),
      ...(scripted ? {
        guideAction: {
          label: scripted.label ?? t('先看演示（不连模型）', 'Try the demo (no model needed)'),
          active: scriptedOn,
          start: () => { localStorage.setItem(SCRIPTED_KEY, 'on'); chat.notice(scripted.notice ?? t('演示模式：回复来自预设脚本，不连模型；技能调用、审批卡和页面联动都是真的。在「模型设置」填自己的 Key 即可换成真实模型。', 'Demo mode: replies come from a script, not a model. The skill calls, approval cards and page updates are real. Add your own key under Model settings to switch to a real model.')); },
        },
      } : {}),
    },
    historyNote: t('只存在本浏览器，保留 30 天 / 最近 50 个', 'Kept in this browser only: 30 days / last 50'),
    clearHistory: () => store.clear(),
    autoResume: () => whenPagesOnline(5000).then(() => true),
  });
  chat.root.querySelector('h2')!.title = profile.description ?? '';
  chat.slots.actions.append(status, collapse);
  runtime.subscribe((event) => {
    if (event.type === 'tool_execution_start') setState('tool');
    else if (event.type === 'tool_execution_end') setState('busy');
  });
  runtime.on((event) => {
    if (event.type === 'run_start') setState('busy');
    else if (event.type === 'run_end') setState(event.error || event.failed || event.stalled ? 'idle' : 'done');
  });

  let blocked = false;
  hub.addEventListener('compose', (e) => { if (blocked) return; const { text, send } = (e as ComposeEvent).detail; chat.compose(text, send); });
  plugins = (options.plugins ?? []).flatMap((plugin) => {
    try {
      const on = plugin.activate({ hub, config, profile, compose: (text, send) => chat.compose(text, send), notice: (text) => chat.notice(text) });
      return on ? [on] : [];
    } catch (e) { console.warn(`[mindwire] 插件 ${plugin.name} 启动失败`, e); return []; }
  });
  document.body.classList.toggle('embedded', plugins.some((p) => p.embedded));
  if (warning) chat.notice(warning, true);
  if (scriptedOn()) chat.notice(scripted!.notice ?? t('演示模式：回复来自预设脚本，不连模型。在「模型设置」填自己的 Key 即可换成真实模型。', 'Demo mode: replies come from a script, not a model. Add your own key under Model settings to switch to a real model.'));

  // ---------- 页面列表 + 调试调用 ----------
  const pagesEl = $('pages');
  function renderPages() {
    const pages = hub.list();
    pagesEl.replaceChildren(...(pages.length ? pages.map(pageCard) : [h('p', { class: 'hint', textContent: panelMode ? t('正在连接所在页面…', 'Connecting to this page…') : t('还没有连接业务页。在上方填地址，嵌入或用弹窗打开。', 'No business page connected. Enter a URL above, then embed it or open it in a popup.') })]));
    status.textContent = pages.length ? t(`${pages.length} 个页面在线`, `${pages.length} page(s) online`) : t('无页面', 'No pages');
    // MindWire 浮层嵌着我们：标题栏给一个「收起」，由页面收起面板
    const host = pages.find((p) => p.channel === 'parent' && p.info.shell);
    collapse.hidden = !host;
    document.body.classList.toggle('shell', !!host);
    // 嵌着我们的业务页定的主题、场景胶囊（来自另一个 origin，再校验一遍）；没变就不重画
    const look = JSON.stringify([host?.info.theme ?? {}, host?.info.scenes ?? []]);
    if (look !== lastLook) {
      lastLook = look;
      chat.setTheme(cleanTheme(host?.info.theme));
      chat.setScenes(cleanScenes(host?.info.scenes));
    }
  }
  let lastLook = '';
  function pageCard(page: PageConn) {
    const select = h('select', {}, ...(page.tools?.tools ?? []).map((tool) => h('option', { value: tool.name, textContent: tool.title ? `${tool.name} · ${tool.title}` : tool.name })));
    const args = h('textarea', { rows: 3, spellcheck: false, value: '{"action": ""}' });
    const out = h('pre', { class: 'out' });
    const run = h('button', { textContent: t('调用', 'Call') });
    run.onclick = async () => {
      out.textContent = '…';
      try { out.textContent = JSON.stringify(await hub.invoke(page.key, select.value, JSON.parse(args.value || '{}')), null, 1); }
      catch (e) { out.textContent = t('错误：', 'Error: ') + (e as Error).message; }
    };
    const close = h('button', { class: 'quiet', textContent: page.channel === 'iframe' ? t('移除', 'Remove') : page.channel === 'popup' ? t('关闭', 'Close') : '' });
    close.hidden = page.channel === 'parent' || page.channel === 'opener';
    close.onclick = () => hub.close(page.key);
    const refresh = h('button', { class: 'quiet', textContent: t('刷新技能', 'Refresh skills') });
    refresh.onclick = () => void hub.listTools(page.key).catch((e) => { out.textContent = t('错误：', 'Error: ') + e.message; });
    // 和智能体看到的一致：哪些技能收起了（要 page_open）、页面上报了什么状态
    const defs = page.tools?.tools ?? [];
    const { collapsed } = splitTools(defs, page.tools?.domains as DomainInfo[] | undefined, new Set(), profile.expandLimit ?? EXPAND_LIMIT);
    const folded = new Set(collapsed.map((tool) => tool.name));
    const state = page.tools?.state as PageState | undefined;
    const tag = (text: string, title: string) => h('small', { class: 'tag', textContent: text, title });
    return h('details', { class: 'page', open: !panelMode },
      h('summary', {}, h('b', { textContent: page.key }), ` ${page.info.title || page.info.url} `, h('small', { textContent: `${page.channel} · ${page.origin}` })),
      ...(folded.size ? [h('p', { class: 'hint', textContent: t(`${defs.length} 个技能，超过 ${profile.expandLimit ?? EXPAND_LIMIT} 个：标「收起」的默认不展开，智能体用 page_open 打开后再用`, `${defs.length} skills, more than ${profile.expandLimit ?? EXPAND_LIMIT}: those marked folded are hidden until the agent opens them with page_open`) })] : []),
      h('ul', {}, ...defs.map((tool) => h('li', {},
        h('code', { textContent: tool.name }), ' ',
        ...(tool.domains?.length ? [tag(tool.domains.join(','), t('所属领域', 'Domain')), ' '] : []),
        ...(folded.has(tool.name) ? [tag(t('收起', 'folded'), t('默认不展开，智能体用 page_open 打开', 'Hidden by default; the agent opens it with page_open')), ' '] : []),
        tool.description.split('\n')[0]!))),
      ...(state ? [h('details', { class: 'state' }, h('summary', { textContent: t('页面状态（每轮附给模型）', 'Page state (sent to the model each turn)') }), h('pre', { class: 'out', textContent: JSON.stringify(state, null, 1) }))] : []),
      h('div', { class: 'debug' }, select, args, h('div', { class: 'row' }, run, refresh, close), out));
  }
  hub.addEventListener('change', renderPages);
  renderPages();
  // 新上线的页面先拉一次技能，列表里才看得到
  hub.addEventListener('change', () => { for (const p of hub.list()) if (!p.tools) void hub.listTools(p.key).catch(() => {}); });
  collapse.onclick = () => hub.notifyParent({ type: 'panel', action: 'close' });
  // 嵌在 MindWire 浮层里时，标题栏就是面板的拖动把手：按下交给页面接管移动，双击恢复默认位置
  const head = chat.root.querySelector<HTMLElement>('.mw-head')!;
  // 按下后捕获指针：鼠标移出 iframe 也照样收到移动，逐次转给页面（屏幕坐标）
  head.addEventListener('pointerdown', (down) => {
    if (!document.body.classList.contains('shell') || down.button !== 0 || (down.target as Element).closest('button,input,select,textarea,a')) return;
    down.preventDefault();
    head.setPointerCapture(down.pointerId);
    const send = (phase: 'start' | 'move' | 'end', e: PointerEvent) => hub.notifyParent({ type: 'panel', action: 'drag', phase, x: e.screenX, y: e.screenY });
    send('start', down);
    const move = (e: PointerEvent) => send('move', e);
    const up = (e: PointerEvent) => {
      head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); head.removeEventListener('pointercancel', up);
      send('end', e);
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
    head.addEventListener('pointercancel', up);
  });
  head.addEventListener('dblclick', (e) => {
    if (!document.body.classList.contains('shell') || (e.target as Element).closest('button')) return;
    hub.notifyParent({ type: 'panel', action: 'reset' });
  });

  const url = $<HTMLInputElement>('url');
  url.value = config.defaultPage ?? '';
  $('embed').onclick = () => { try { hub.embed(url.value, $('frames')); } catch (e) { alert((e as Error).message); } };
  $('open').onclick = () => { try { hub.open(url.value); } catch (e) { alert((e as Error).message); } };

  function whenPagesOnline(timeout: number): Promise<void> {
    return new Promise((resolve) => {
      if (hub.list().length) return resolve();
      const done = () => { hub.removeEventListener('change', check); clearTimeout(timer); resolve(); };
      const check = () => { if (hub.list().length) done(); };
      const timer = setTimeout(done, timeout);
      hub.addEventListener('change', check);
    });
  }

  // 启动前先探测浏览器安全机制。block 模式下，同源策略失效、或没能完成检测都不提供服务：整页换成说明，不接会话、不发模型请求。
  // 没完成检测按不安全处理（否则屏蔽 probe.js 就能跳过），给「重新检测」应对网络慢；重试成功就换回原页面照常启动。
  const probeMode = config.securityProbe ?? 'block';
  const page = [...document.body.childNodes];
  const pageClass = document.body.className;
  const refuse = (title: string, text: string, retry?: () => void) => {
    blocked = true;
    document.body.className = 'blocked';
    document.body.replaceChildren(h('div', { class: 'mw-blocked', role: 'alert' },
      h('h2', { textContent: title }), h('p', { textContent: text }),
      ...(retry ? [h('button', { type: 'button', textContent: t('重新检测', 'Check again'), onclick: retry })] : [])));
  };
  const probe = (timeout?: number) => {
    const probed = probeMode === 'off' ? Promise.resolve('ok' as const) : probeWebSecurity(timeout ? { timeout } : {});
    void probed.then((result) => {
      if (result === 'ok') {
        if (blocked) { blocked = false; document.body.className = pageClass; document.body.replaceChildren(...page); }
        return boot();
      }
      console.warn(result === 'disabled' ? '[mindwire] 浏览器同源策略已失效' : result === 'cors' ? '[mindwire] 静态文件带跨域头，安全检测无法判断' : '[mindwire] 浏览器安全检测没有完成');
      const text = result === 'disabled' ? PROBE_BLOCKED : result === 'cors' ? PROBE_CORS : PROBE_UNKNOWN;
      if (probeMode === 'warn') { chat.notice(text.replace(/暂不提供服务|不提供服务/, '不应使用').replace('the agent is not available', 'the agent should not be used'), true); return boot(); }
      if (result === 'disabled') return refuse(t('无法在此浏览器中使用', 'Cannot run in this browser'), PROBE_BLOCKED);
      if (result === 'cors') return refuse(t('部署配置有问题', 'Deployment misconfigured'), PROBE_CORS);
      refuse(t('无法确认浏览器的安全状态', 'Cannot verify browser security'), PROBE_UNKNOWN, () => { refuse(t('正在重新检测…', 'Checking again…'), t('请稍候。', 'One moment.')); probe(8000); });
    });
  };
  probe();

  // 启动：找回该接着用的会话（面板被业务页跳转重载时靠它接上）
  const boot = () => chat.boot(async () => {
    const slot = (key: string) => store.useTab(`${profile.id}.${key}`);
    const owner = plugins.find((p) => p.restore);
    if (owner) return owner.restore!(runtime);
    if (!panelMode) return runtime.restore();
    // 先等所在业务页通告，拿到它的 tab id / pageId 再找会话
    await whenPagesOnline(3000);
    const parent = hub.list().find((p) => p.channel === 'parent')?.info;
    if (parent?.pageId) { slot(`page.${parent.bizId}.${parent.pageId}`); return runtime.restore({ recent: false }); }
    if (parent?.tab) slot(`tab.${parent.tab}`);
    return runtime.restore({ bizId: parent?.bizId });
  });

  (window as any).mindwire = { hub, mcp, agent: runtime.agent, runtime, store, profile, chat, session: () => runtime.session };
  return { hub, mcp, runtime, chat };
}
