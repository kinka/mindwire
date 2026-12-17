// Side Panel 主入口：
// - 对话：复用 @kinka/mindwire 的 AgentRuntime + ChatPanel + PageHub（通过 ChromeTabDriver 桥接当前活跃标签页）
// - 页面技能：查看/启停/删除/导出接入代码；新建、编辑和 AI 生成在技能工作台（workbench/）里
// - 共享市场：从用户配置的 GitHub / Raw URL 技能库按需拉取、审查源码并安装
// - 设置：开关页面可拖动悬浮球、环境诊断、已授权站点管理
import { PAGE_RULES, PageHub, defineAgent, type Driver, type PageConn } from '@kinka/mindwire/agent';
import { ChatPanel } from '@kinka/mindwire/chat';
import { AgentRuntime, models, store } from '@kinka/mindwire/runtime';
import { AUDIT_SYSTEM_PROMPT, buildAuditPrompt, staticAuditSkill, type StaticAuditReport } from '../shared/audit.ts';
import { exportBusinessSnippet, sanitizeSkillId } from '../shared/codegen.ts';
import { matchesAny } from '../shared/match.ts';
import { fetchRegistry, fetchSkillCode, resolveRegistryUrl } from '../shared/registry.ts';
import { addVerified, deleteSkill, loadHistory, loadSettings, loadSkills, loadSources, loadVerified, saveSettings, saveSkillVersion, saveSources, upsertSkill } from '../shared/storage.ts';
import { actionPrompt, pageScenes, sendsDirectly, type LiveSkill } from '../shared/tools.ts';
import type { ExtStatus, RegistrySkillItem, StoredSkill } from '../shared/types.ts';
import { tryAnalyze, validRecords } from '../shared/verify.ts';
import { savedSettings, shareSettings } from './llm-settings.ts';
import { WAIT_RULES, Waiter, describeWait, waitTools } from './waits.ts';
import { countActions, loadedSkills, paintCardTools, toolGroups, type CardTools, type UseAction } from './tools-view.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// 注册扩展内置的默认智能体 profile
const profile = defineAgent({
  id: 'mindwire-ext',
  name: 'MindWire',
  description: '浏览器页面技能智能体：先通过插件体验和生成页面技能，成熟后一键导出到业务代码上线。',
  systemPrompt: `你是 MindWire 浏览器扩展内置的页面智能体，帮助用户通过已注入的页面技能读取与操作当前标签页。\n\n${PAGE_RULES}\n\n${WAIT_RULES}`,
  welcome: '已就绪。在上方为当前站点点击「启用当前站点」，即可在「页面技能」里用 AI 自动生成或从共享市场安装技能，然后直接在这里对话操作页面。',
  placeholder: '输入你想让智能体在当前页面做的事…',
});

let llmSettings = savedSettings.load();

// ---------- PageHub + ChromeTabDriver（按标签页隔离 + 同 Tab 跨站防串台） ----------

const rawTabParam = new URLSearchParams(location.search).get('tabId');
const scopedTabId = rawTabParam && /^\d+$/.test(rawTabParam) ? Number(rawTabParam) : undefined;

let chat!: ChatPanel;
let currentStatus: ExtStatus = { userScriptsAvailable: true, siteGranted: false, activeSkills: [] };
let attachedKey: string | null = null;
/** 当前对话一旦发过消息，就锁定到起始站点；同 Tab 跨站跳转时不自动切技能上下文，防止串台 */
let boundSession: { origin: string; url: string; host: string } | null = null;

const hub = new PageHub({
  allowOrigins: '*',
  confirm: async (spec, page) => await chat.confirmCard(spec, page.info.displayName || page.key),
});

async function sendToTab<T = Record<string, unknown>>(tabId: number, url: string | undefined, message: Record<string, unknown>): Promise<T> {
  try {
    return await chrome.tabs.sendMessage(tabId, message) as T;
  } catch (err) {
    const msg = (err as Error)?.message || '';
    if (!/Receiving end does not exist|Could not establish connection/i.test(msg)) throw err;
    // 扩展重载或老标签页尚未注入 bridge.js：自动同步注入一次再重试
    await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId, url });
    return await chrome.tabs.sendMessage(tabId, message) as T;
  }
}

/** 本侧边栏发起的在途调用；调用结束时中止，还没点的审批卡随之作废 */
const activeCalls = new Map<string, AbortController>();

function makeTabDriver(tabId: number, origin: string): Driver {
  // 连接在同站点跳转、刷新后沿用，地址每次取最新的
  const currentUrl = () => currentStatus.tabId === tabId && currentStatus.origin === origin ? currentStatus.url : origin;
  return {
    protocol: 'mindwire-ext/1',
    async listTools(domain?: string) {
      const url = currentUrl();
      let resp = await chrome.runtime.sendMessage({ type: 'mw-ext:all_list_tools', tabId, url, domain });
      if (!resp?.ok) {
        await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId, url });
        resp = await chrome.runtime.sendMessage({ type: 'mw-ext:all_list_tools', tabId, url, domain });
      }
      if (!resp?.ok) throw new Error(resp?.error || '无法读取当前页面技能');
      return resp.result as Awaited<ReturnType<Driver['listTools']>>;
    },
    async invoke(tool: string, args: Record<string, unknown>, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const callId = crypto.randomUUID();
      const call = new AbortController();
      activeCalls.set(callId, call);
      const onAbort = () => {
        call.abort();
        void chrome.runtime.sendMessage({ type: 'mw-ext:all_cancel', tabId, callId }).catch(() => {});
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const resp = await chrome.runtime.sendMessage({ type: 'mw-ext:all_invoke', callId, tabId, url: currentUrl(), tool, args, approved: false });
        if (!resp?.ok) throw new Error(resp?.error || '页面技能调用失败');
        void recordUse(tool, args, (resp.result as { data?: unknown })?.data).catch((err) => console.warn('[MindWire Extension] record verified action failed:', err));
        return resp.result as Awaited<ReturnType<Driver['invoke']>>;
      } finally {
        signal?.removeEventListener('abort', onAbort);
        activeCalls.delete(callId);
        call.abort();
      }
    },
  };
}

async function refreshTabBridge(forceRebind = false) {
  await rebindTab(forceRebind);
  void refreshLiveTools();
}

async function rebindTab(forceRebind: boolean) {
  const resp = await chrome.runtime.sendMessage({ type: 'mw-ext:status', tabId: scopedTabId }).catch(() => null);
  if (!resp?.ok) return;
  currentStatus = resp.status as ExtStatus;

  const hostEl = $('site-host');
  const dotEl = $('site-dot');
  const grantBtn = $('btn-grant');
  const banner = $('us-banner');
  const navBanner = $('nav-banner');

  banner.hidden = currentStatus.userScriptsAvailable;
  $('badge-skills').textContent = String(currentStatus.activeSkills.length);
  renderOnboarding();

  if (!currentStatus.url || !currentStatus.origin) {
    hostEl.textContent = '非网页标签';
    dotEl.classList.remove('on');
    grantBtn.hidden = true;
    navBanner.hidden = true;
    if (!boundSession || forceRebind) detachCurrentPage();
    return;
  }

  const host = new URL(currentStatus.origin).host;
  hostEl.textContent = currentStatus.siteGranted
    ? `${host}（${currentStatus.activeSkills.length} 个技能）`
    : `${host}（未授权）`;
  dotEl.classList.toggle('on', currentStatus.siteGranted && currentStatus.activeSkills.length > 0);
  grantBtn.hidden = currentStatus.siteGranted;

  // 若会话已清空（用户点了「新会话」），解除旧站点绑定
  if (!runtime.messages.length) boundSession = null;

  // 同 Tab 跨站跳转且当前会话已有对话：不自动切换技能上下文，弹顶部提示由用户决定
  if (boundSession && boundSession.origin !== currentStatus.origin && !forceRebind) {
    $('nav-banner-title').textContent = `当前对话绑定在 ${boundSession.host}`;
    $('nav-banner-desc').textContent = `本标签页已跳转到 ${host}，为避免上下文串台未自动切换技能。`;
    navBanner.hidden = false;
    waiter.pageLeft();
    detachCurrentPage();
    return;
  }

  navBanner.hidden = true;
  // 同一标签页、同一站点：沿用原连接。断开重连的话，恰好在刷新后发消息的那一轮会拿不到工具
  const attached = attachedKey ? hub.get(attachedKey) : undefined;
  if (attached && currentStatus.siteGranted && attached.info.instance === `tab-${currentStatus.tabId}` && attached.origin === currentStatus.origin) {
    attached.info = { ...attached.info, url: currentStatus.url };
    return;
  }
  detachCurrentPage();
  if (currentStatus.siteGranted && currentStatus.tabId !== undefined) {
    const bizId = sanitizeSkillId(host);
    const conn: PageConn = hub.attach({
      info: {
        instance: `tab-${currentStatus.tabId}`,
        bizId,
        displayName: host,
        url: currentStatus.url,
        title: host,
      },
      channel: 'iframe',
      origin: currentStatus.origin,
      window,
      driver: makeTabDriver(currentStatus.tabId, currentStatus.origin),
    });
    attachedKey = conn.key;
  }
}

// ---------- 可用工具：页面里实际加载到的技能和动作 ----------

let live: { state: 'idle' | 'loading' | 'ready'; skills: LiveSkill[] } = { state: 'idle', skills: [] };
let liveSeq = 0;
/** 用户手动展开 / 收起过的技能卡片；没动过的按是否匹配当前页决定 */
const cardOpen = new Map<string, boolean>();

async function refreshLiveTools() {
  const seq = ++liveSeq;
  const { tabId, url, siteGranted, userScriptsAvailable, activeSkills } = currentStatus;
  if (tabId === undefined || !url || !siteGranted || !userScriptsAvailable) {
    live = { state: 'idle', skills: [] };
    paintLiveTools();
    return;
  }
  if (live.state === 'idle') { live = { state: 'loading', skills: [] }; paintLiveTools(); }
  // 页面刚打开时技能可能还没注入完，缺了就稍等再问
  for (let attempt = 0; ; attempt++) {
    const resp = await chrome.runtime.sendMessage({ type: 'mw-ext:all_describe', tabId, url }).catch(() => null);
    if (seq !== liveSeq) return;
    const skills = (resp?.ok ? resp.skills : []) as LiveSkill[];
    const complete = activeSkills.every((a) => skills.some((s) => s.storedId === a.id));
    if (complete || attempt >= 2) {
      await markVerified(skills);
      if (seq !== liveSeq) return;
      live = { state: 'ready', skills };
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (seq !== liveSeq) return;
  }
  paintLiveTools();
}

/** 按验证记录给动作打上「已验证」 */
async function markVerified(skills: LiveSkill[]) {
  const [stored, verified] = await Promise.all([loadSkills(), loadVerified()]);
  for (const skill of skills) {
    const code = stored.find((s) => s.id === skill.storedId)?.code;
    const valid = code ? validRecords(code, verified[skill.storedId] ?? {}) : {};
    for (const action of skill.actions) action.verified = Object.hasOwn(valid, action.name);
  }
}

/** 对话里真实调用成功，就记为验证过。读取动作连同参数一起记下，改代码时用同样的参数重跑。 */
async function recordUse(tool: string, args: Record<string, unknown>, data: unknown) {
  const result = data as { ok?: unknown; outcome?: unknown } | undefined;
  if (result?.ok === false || (result?.outcome !== undefined && result.outcome !== 'committed')) return;
  const live1 = live.skills.find((s) => s.id === tool && !s.error);
  const skill = live1 && (await loadSkills()).find((s) => s.id === live1.storedId);
  const name = String(args.action ?? '');
  const actions = skill ? tryAnalyze(skill.code)?.actions ?? {} : {};
  if (!skill || !Object.hasOwn(actions, name)) return;
  const { fingerprint, sideEffect } = actions[name]!;
  const params = args.params && typeof args.params === 'object' ? args.params as Record<string, unknown> : {};
  const keepArgs = sideEffect === 'none' && JSON.stringify(params).length < 2_000;
  await addVerified(skill.id, skill.code, { [name]: { fingerprint, ...(keepArgs ? { args: params } : {}), at: Date.now(), by: 'use' } });
  await markVerified(live.skills);
  paintLiveTools();
}

/** 把动作填进输入框，由用户补充后发送；已有草稿时接在后面。 */
const useAction: UseAction = (skill, action) => {
  const draft = document.querySelector<HTMLTextAreaElement>('#chat-root .mw-compose textarea')?.value.trimEnd() ?? '';
  switchExtTab('chat');
  ($('tools-box') as HTMLDetailsElement).open = false;
  chat.compose(`${draft ? `${draft}\n` : ''}${actionPrompt(skill, action)}`);
};

function paintLiveTools() {
  const loaded = loadedSkills(live.skills);
  const failed = live.skills.length - loaded.length;
  const missing = live.state === 'ready' ? currentStatus.activeSkills.filter((a) => !live.skills.some((s) => s.storedId === a.id)).length : 0;

  // 会话还绑在别的站点时（attachedKey 为空），智能体用不到这些工具，不展示
  const box = $('tools-box') as HTMLDetailsElement;
  box.hidden = !attachedKey || (!live.skills.length && !currentStatus.activeSkills.length);
  if (!box.hidden) {
    $('tools-summary').textContent = live.state === 'ready'
      ? [
        `可用工具：${loaded.length} 个技能，${countActions(loaded)} 个动作`,
        ...(failed ? [`${failed} 个加载失败`] : []),
        ...(missing ? [`${missing} 个未加载`] : []),
      ].join(' · ')
      : '正在读取可用工具…';
    const groups = toolGroups(live.skills, useAction);
    if (missing) {
      const hint = document.createElement('p');
      hint.className = 'ext-load-err';
      hint.textContent = '有技能已启用，但还没加载到当前页面。请到「页面技能」查看，或刷新页面。';
      groups.push(hint);
    }
    $('tools-body').replaceChildren(...groups);
  }

  for (const card of document.querySelectorAll<HTMLElement>('[data-card-tools]')) paintCard(card);
  paintScenes();
}

let paintedScenes = '';
/** 使用场景：空对话时放在欢迎语下面，聊起来之后收成输入框上方的一排。 */
function paintScenes(talking = runtime.messages.length > 0) {
  const scenes = attachedKey && live.state === 'ready' ? pageScenes(live.skills) : [];
  const names = loadedSkills(live.skills).map((s) => s.name).join('、');
  const key = JSON.stringify([talking, names, scenes]);
  if (key === paintedScenes) return;
  paintedScenes = key;
  chat.setScenes(talking ? scenes.map((s) => ({ ...s, send: sendsDirectly(s) })) : []);
  chat.setEmpty(scenes.length ? {
    text: `当前页面可以用「${names}」。点一个场景直接开始，或者用自己的话说想做什么：`,
    examples: scenes.map((s) => ({ label: s.label, text: s.prompt, send: sendsDirectly(s) })),
    hint: '涉及写入、提交的操作，执行前都会先请你确认。',
  } : { text: profile.welcome });
}

function paintCard(box: HTMLElement) {
  const id = box.dataset.cardTools!;
  const matched = box.dataset.matched === '1';
  paintCardTools(box, cardTools(id, box.dataset.enabled === '1', matched), {
    open: cardOpen.get(id) ?? matched,
    onToggle: (open) => { if (open !== (cardOpen.get(id) ?? matched)) cardOpen.set(id, open); },
    onUse: useAction,
    onReload: () => { if (currentStatus.tabId !== undefined) void chrome.tabs.reload(currentStatus.tabId); },
  });
}

function cardTools(id: string, enabled: boolean, matched: boolean): CardTools {
  if (!enabled) return { kind: 'note', text: '已停用，启用后显示可用动作' };
  const skill = live.skills.find((s) => s.storedId === id);
  if (skill?.error) return { kind: 'note', text: `加载失败：${skill.error}`, error: true };
  if (skill) return { kind: 'loaded', skill };
  if (!matched) return { kind: 'note', text: '打开匹配的页面后显示可用动作' };
  if (!currentStatus.siteGranted) return { kind: 'note', text: '启用当前站点后显示可用动作' };
  if (!currentStatus.userScriptsAvailable) return { kind: 'note', text: '需要先开启「允许用户脚本」' };
  if (live.state !== 'ready') return { kind: 'note', text: '正在读取可用动作…' };
  return { kind: 'note', text: '已启用，但没有加载到当前页面。刷新后仍然如此，请检查源码是否有语法错误。', error: true, reload: true };
}

$('tools-box').addEventListener('toggle', () => {
  // 动作的可用性随页面状态变化，展开时取最新的
  if (($('tools-box') as HTMLDetailsElement).open) void refreshLiveTools();
});

function detachCurrentPage() {
  if (attachedKey) {
    try { hub.close(attachedKey); } catch { /* ignore */ }
    attachedKey = null;
  }
}

// 接收来自 content/bridge.ts 的写操作审批请求，弹出 MindWire 原生审批卡
let skillsChangedTimer: ReturnType<typeof setTimeout> | undefined;
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'mw-ext:confirm-request') {
    // 每个标签页的侧边栏都会收到，只处理自己发起的调用
    const call = activeCalls.get(String(msg.callId));
    if (!call) return false;
    (async () => {
      try {
        const approved = await chat.confirmCard(msg.spec, msg.title || msg.url || '当前页面', undefined, call.signal);
        sendResponse({ approved });
      } catch {
        sendResponse({ approved: false });
      }
    })();
    return true;
  }
  if (msg.type === 'mw-ext:skill-event' && sender.tab?.id === (scopedTabId ?? currentStatus.tabId)) {
    waiter.onEvent({ skill: String(msg.skill), event: String(msg.event), ...(typeof msg.data === 'string' ? { data: msg.data } : {}) });
    return false;
  }
  if (msg.type === 'mw-ext:page-loaded' && sender.tab?.id === (scopedTabId ?? currentStatus.tabId)) {
    setTimeout(() => waiter.pageReloaded(), 1_500); // 等技能注入完，唤醒后马上就能用
    return false;
  }
  if (msg.type === 'mw-ext:skills-changed' && sender.tab?.id === (scopedTabId ?? currentStatus.tabId)) {
    // 一次同步里每个技能、每个 frame 都会各报一次，合并成一次刷新
    clearTimeout(skillsChangedTimer);
    skillsChangedTimer = setTimeout(() => {
      void refreshTabBridge();
      void renderSkillsList();
    }, 150);
  }
  return false;
});

// 初始化 MindWire AgentRuntime + ChatPanel
const runtime: AgentRuntime = new AgentRuntime({
  profile,
  hub,
  settings: () => llmSettings,
  tools: () => attachedKey ? waitTools(waiter, () => live.skills) : [],
});

// ---------- 等待与唤醒（见 waits.ts） ----------

const waiter: Waiter = new Waiter({
  skills: () => live.skills,
  async read(tool, action, params) {
    const { tabId, url } = currentStatus;
    const resp = await chrome.runtime.sendMessage({ type: 'mw-ext:all_invoke', callId: crypto.randomUUID(), tabId, url, tool, args: { action, params }, approved: false });
    if (!resp?.ok) throw new Error(resp?.error || '页面技能调用失败');
    return (resp.result as { data?: unknown })?.data;
  },
  busy: () => runtime.busy,
  wake: ({ title, context }) => chat.send(title, context),
  changed: paintWait,
  notice: (text) => chat.notice(text, true),
});

let waitTick: ReturnType<typeof setInterval> | undefined;
function paintWait() {
  const slot = chat.slots.composeTop;
  let bar = slot.querySelector<HTMLElement>('.ext-wait');
  if (!waiter.active) { bar?.remove(); clearInterval(waitTick); waitTick = undefined; return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'ext-wait';
    const text = document.createElement('div');
    text.append(document.createElement('strong'), document.createElement('span'));
    const button = (label: string, onClick: () => void) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ext-btn ext-btn-small'; b.textContent = label;
      b.addEventListener('click', onClick);
      return b;
    };
    bar.append(text, button('立即继续', () => waiter.wakeNow()), button('取消', () => waiter.cancel()));
    slot.append(bar);
  }
  const { title, detail } = describeWait(waiter.active);
  bar.querySelector('strong')!.textContent = `正在等待：${title}`;
  bar.querySelector('span')!.textContent = detail;
  waitTick ??= setInterval(paintWait, 1_000);
}

runtime.on((ev) => {
  if (ev.type === 'run_start') waiter.runStart(JSON.stringify(ev.message ?? '').includes('<wake-context>') ? 'wake' : 'user');
  if (ev.type === 'run_end') waiter.runEnd((runtime.messages.at(-1) as { stopReason?: string } | undefined)?.stopReason === 'aborted');
  if (ev.type === 'session' && ev.reason !== 'compact') waiter.cancel(); // 换了会话，原来的等待不再有意义
});

// 一旦在当前站点发起对话，就锁定本会话所属站点；新建会话时自动解锁
runtime.on((ev) => {
  if (ev.type === 'run_start' && !boundSession && currentStatus.origin && currentStatus.url) {
    boundSession = {
      origin: currentStatus.origin,
      url: currentStatus.url,
      host: new URL(currentStatus.origin).host,
    };
  }
  if (ev.type === 'run_start') paintScenes(true);
  if (ev.type === 'session') paintScenes(ev.session.messages.length > 0);
  // 一轮操作后页面状态可能变了，动作的可用性跟着更新
  if (ev.type === 'run_end') void refreshLiveTools();
});

$('btn-nav-switch').addEventListener('click', async () => {
  boundSession = null;
  runtime.fresh();
  await refreshTabBridge(true);
});

$('btn-nav-back').addEventListener('click', async () => {
  if (!boundSession || currentStatus.tabId === undefined) return;
  await chrome.tabs.update(currentStatus.tabId, { url: boundSession.url });
});

chat = new ChatPanel({
  runtime,
  container: $('chat-root'),
  layout: { mode: 'fill' },
  title: 'MindWire',
  empty: profile.welcome,
  placeholder: profile.placeholder,
  settings: {
    get: () => llmSettings,
    set: (s) => { llmSettings = s; savedSettings.store(s); void shareSettings(s); renderOnboarding(); },
    guideHint: 'API Key 仅保存在本浏览器，直接发往你配置的模型接口。配置好后既可用于对话，也可一键 AI 生成当前页面技能。',
  },
  historyNote: '会话仅存在本浏览器本地',
  clearHistory: () => store.clear(),
});

// ---------- 4 步上手状态引导卡（全部就绪后自动隐藏） ----------

let onboardingDismissed = false;

function switchExtTab(target: string) {
  for (const b of document.querySelectorAll<HTMLButtonElement>('.ext-tab')) {
    const active = b.dataset.tab === target;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  }
  for (const p of document.querySelectorAll<HTMLElement>('.ext-pane')) {
    p.classList.toggle('active', p.id === `pane-${target}`);
  }
  if (target === 'skills') void renderSkillsList();
  if (target === 'market') void renderSources();
  if (target === 'settings') void renderSettings();
}

function renderOnboarding() {
  const box = $('onboarding-card');
  if (onboardingDismissed) { box.hidden = true; return; }

  const hasUserScripts = currentStatus.userScriptsAvailable;
  const hasModel = models.problems(llmSettings).length === 0;
  const isWebPage = !!currentStatus.origin;
  const hasSite = !isWebPage || currentStatus.siteGranted;
  const hasSkill = !isWebPage || currentStatus.activeSkills.length > 0;

  if (hasUserScripts && hasModel && hasSite && hasSkill) {
    box.hidden = true;
    return;
  }

  box.hidden = false;
  box.replaceChildren();

  const head = document.createElement('div');
  head.className = 'ext-onboard-head';
  const doneCount = [hasUserScripts, hasModel, hasSite, hasSkill].filter(Boolean).length;
  const title = document.createElement('strong');
  title.textContent = `快速上手（${doneCount}/4）`;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button'; closeBtn.className = 'ext-btn'; closeBtn.textContent = '收起';
  closeBtn.style.padding = '2px 7px'; closeBtn.style.fontSize = '11px';
  closeBtn.addEventListener('click', () => { onboardingDismissed = true; box.hidden = true; });
  head.append(title, closeBtn);
  box.append(head);

  const addStep = (done: boolean, label: string, actions: Array<{ text: string; primary?: boolean; onClick: () => void }>) => {
    const row = document.createElement('div');
    row.className = `ext-onboard-step${done ? ' done' : ''}`;
    const span = document.createElement('span');
    span.textContent = `${done ? '✅' : '○'} ${label}`;
    row.append(span);
    if (!done && actions.length) {
      const grp = document.createElement('div');
      grp.className = 'ext-row';
      for (const a of actions) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `ext-btn${a.primary ? ' ext-btn-primary' : ''}`;
        b.textContent = a.text;
        b.addEventListener('click', a.onClick);
        grp.append(b);
      }
      row.append(grp);
    }
    box.append(row);
  };

  addStep(hasUserScripts, '开启「允许用户脚本」', [{ text: '去开启', primary: true, onClick: openExtDetails }]);
  addStep(hasModel, '配置模型接口与 API Key', [{
    text: '去配置',
    primary: hasUserScripts,
    onClick: () => {
      const gear = document.querySelector<HTMLButtonElement>('#chat-root .mw-head-actions button:last-of-type');
      gear?.click();
    },
  }]);
  if (isWebPage) {
    addStep(hasSite, `授权当前站点（${new URL(currentStatus.origin!).host}）`, [{
      text: '立即启用',
      primary: hasUserScripts && hasModel,
      onClick: () => $('btn-grant').click(),
    }]);
    addStep(hasSkill, '为当前页准备页面技能', [
      {
        text: 'AI 生成',
        primary: hasUserScripts && hasModel && hasSite,
        onClick: () => { void openWorkbench({ create: 'generate' }); },
      },
      {
        text: '共享市场',
        onClick: () => switchExtTab('market'),
      },
    ]);
  }
}

// ---------- 顶部栏与 Tab 切换 ----------

for (const tabBtn of document.querySelectorAll<HTMLButtonElement>('.ext-tab')) {
  tabBtn.addEventListener('click', () => switchExtTab(tabBtn.dataset.tab!));
}

// 站点按需授权（必须在用户点击手势里直接调用 chrome.permissions.request）
$('btn-grant').addEventListener('click', async () => {
  if (!currentStatus.origin) return;
  try {
    const granted = await chrome.permissions.request({ origins: [`${currentStatus.origin}/*`] });
    if (!granted) return;
    await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: currentStatus.tabId, url: currentStatus.url });
    await refreshTabBridge();
    await renderSkillsList();
  } catch (err) {
    chat.notice(`站点授权失败：${(err as Error).message}`, true);
  }
});

$('btn-refresh').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: currentStatus.tabId, url: currentStatus.url });
  await refreshTabBridge();
  await renderSkillsList();
});

const openExtDetails = () => {
  void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
};
$('btn-open-ext-settings').addEventListener('click', openExtDetails);
$('btn-diag-ext').addEventListener('click', openExtDetails);

// 只监听本 Side Panel 所属标签页的更新（跨 Tab 切换由 Tab-scoped Side Panel 自动隔离）
chrome.tabs.onUpdated.addListener((tabId, info) => {
  const targetId = scopedTabId ?? currentStatus.tabId;
  if (tabId === targetId && (info.status === 'complete' || info.url)) {
    void refreshTabBridge();
    void renderSkillsList();
  }
});

// ---------- 页面技能管理 + 导出（编辑和生成在工作台里，见 workbench/） ----------

/**
 * 打开技能工作台（独立窗口，业务页面留在前台）。已经开着就让它切过去。
 * 「不记住 Key」时 Key 只在本窗口的 sessionStorage，经 storage.session（只在内存、仅扩展页面可读）交给工作台。
 */
async function openWorkbench(target: { skill?: string; create?: 'blank' | 'generate'; publish?: '1' }) {
  await shareSettings(llmSettings);
  const tabId = scopedTabId ?? currentStatus.tabId;
  const resp = await chrome.runtime.sendMessage({ type: 'mw-ext:workbench-open', tabId, ...target }).catch(() => null);
  if (resp?.ok) return;
  const query = new URLSearchParams({ ...(tabId !== undefined ? { tabId: String(tabId) } : {}), ...target });
  await chrome.windows.create({ url: chrome.runtime.getURL(`workbench/index.html?${query}`), type: 'popup', width: 1320, height: 860 });
}

$('btn-ai-gen').addEventListener('click', () => { void openWorkbench({ create: 'generate' }); });
$('btn-new-skill').addEventListener('click', () => { void openWorkbench({ create: 'blank' }); });

// 工作台里保存、试跑后，这边跟着更新
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes['mw.ext.skills']) { void refreshTabBridge(); void renderSkillsList(); }
  else if (changes['mw.ext.verified']) void markVerified(live.skills).then(paintLiveTools);
});

$('btn-export-copy').addEventListener('click', async () => {
  const text = ($('export-code') as HTMLTextAreaElement).value;
  await navigator.clipboard.writeText(text);
  $('btn-export-copy').textContent = '已复制';
  setTimeout(() => { $('btn-export-copy').textContent = '复制'; }, 1500);
});
$('btn-export-close').addEventListener('click', () => { $('export-box').hidden = true; });

let othersOpen = false;
async function renderSkillsList() {
  const listEl = $('skills-list');
  const skills = await loadSkills();
  if (!skills.length) {
    listEl.innerHTML = '<p class="ext-muted">还没有页面技能。点击上方「AI 生成当前页技能」、「新建技能」，或去「共享市场」拉取。</p>';
    return;
  }

  const url = currentStatus.url;
  const isMatched = (s: StoredSkill) => !!url && matchesAny(url, s.matches);
  const sorted = [...skills].sort((a, b) => b.updatedAt - a.updatedAt);
  const cardOf = (skill: StoredSkill) => {
    const matched = isMatched(skill);
    const card = document.createElement('div');
    card.className = `ext-item${matched ? ' matched' : ''}`;

    const head = document.createElement('div');
    head.className = 'ext-item-head';
    const title = document.createElement('span');
    title.className = 'ext-item-title';
    title.textContent = `${skill.name}`;

    const toggle = document.createElement('label');
    toggle.className = 'ext-check';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = skill.enabled;
    chk.addEventListener('change', async () => {
      await upsertSkill({ ...skill, enabled: chk.checked, updatedAt: Date.now() });
      await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: currentStatus.tabId, url: currentStatus.url });
      await refreshTabBridge();
      await renderSkillsList();
    });
    toggle.append(chk, document.createTextNode(skill.enabled ? '已启用' : '已停用'));
    head.append(title, toggle);

    const desc = document.createElement('p');
    desc.className = 'ext-muted';
    desc.textContent = skill.description || '无描述';

    const meta = document.createElement('div');
    meta.className = 'ext-item-meta';
    meta.textContent = `${skill.id} · v${skill.version} · ${skill.world} · ${skill.matches.join(', ')}`;

    const tools = document.createElement('div');
    tools.dataset.cardTools = skill.id;
    tools.dataset.enabled = skill.enabled ? '1' : '0';
    tools.dataset.matched = matched ? '1' : '0';
    paintCard(tools);

    const actions = document.createElement('div');
    actions.className = 'ext-row';
    const editBtn = document.createElement('button');
    editBtn.type = 'button'; editBtn.className = 'ext-btn'; editBtn.textContent = '在工作台编辑';
    editBtn.addEventListener('click', () => { void openWorkbench({ skill: skill.id }); });

    const expBtn = document.createElement('button');
    expBtn.type = 'button'; expBtn.className = 'ext-btn'; expBtn.textContent = '导出上线代码';
    expBtn.addEventListener('click', () => {
      ($('export-code') as HTMLTextAreaElement).value = exportBusinessSnippet(skill);
      $('export-box').hidden = false;
    });

    const pubBtn = document.createElement('button');
    pubBtn.type = 'button'; pubBtn.className = 'ext-btn'; pubBtn.textContent = '发布'; pubBtn.title = '向技能库提 PR，合并后别人就能安装';
    pubBtn.addEventListener('click', () => { void openWorkbench({ skill: skill.id, publish: '1' }); });

    const delBtn = document.createElement('button');
    delBtn.type = 'button'; delBtn.className = 'ext-btn ext-btn-danger'; delBtn.textContent = '删除';
    delBtn.addEventListener('click', async () => {
      await deleteSkill(skill.id);
      await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: currentStatus.tabId, url: currentStatus.url });
      await refreshTabBridge();
      await renderSkillsList();
    });

    actions.append(editBtn, expBtn, pubBtn, delBtn);
    card.append(head, desc, meta, tools, actions);
    return card;
  };

  // 只展示当前页面能用的；其他的收起来，需要管理时再展开
  const here = sorted.filter(isMatched);
  const others = sorted.filter((s) => !isMatched(s));
  const nodes: HTMLElement[] = here.map(cardOf);
  if (!here.length) {
    const hint = document.createElement('p');
    hint.className = 'ext-muted';
    hint.textContent = '当前页面还没有技能。可以点上方「AI 生成当前页技能」，或去「共享市场」看看。';
    nodes.push(hint);
  }
  if (others.length) {
    const fold = document.createElement('details');
    fold.className = 'ext-others';
    fold.open = othersOpen;
    fold.addEventListener('toggle', () => { othersOpen = fold.open; });
    const summary = document.createElement('summary');
    summary.textContent = `其他页面的技能（${others.length}）`;
    const list = document.createElement('div');
    list.className = 'ext-list';
    list.append(...others.map(cardOf));
    fold.append(summary, list);
    nodes.push(fold);
  }
  listEl.replaceChildren(...nodes);
}

// ---------- 共享技能市场（GitHub / Raw URL） ----------

let pendingInstall: { sourceId: string; repo: string; item: RegistrySkillItem; code: string; report: StaticAuditReport } | null = null;

async function renderSources() {
  const el = $('sources-list');
  const sources = await loadSources();
  el.replaceChildren(...sources.map((src) => {
    const chip = document.createElement('span');
    chip.className = 'ext-chip';
    chip.append(document.createTextNode(src.token ? `${src.spec} 🔑` : src.spec));
    const rm = document.createElement('button');
    rm.type = 'button'; rm.textContent = '×'; rm.title = '移除该仓库';
    rm.addEventListener('click', async () => {
      await saveSources(sources.filter((s) => s.id !== src.id));
      await renderSources();
    });
    chip.append(rm);
    return chip;
  }));
}

$('btn-add-source').addEventListener('click', async () => {
  const input = $('source-input') as HTMLInputElement;
  const tokenInput = $('source-token') as HTMLInputElement;
  const spec = input.value.trim();
  const token = tokenInput.value.trim() || undefined;
  if (!spec) return;

  // 校验格式，并对非 GitHub 的自定义内网 GitLab 域名按需申请主机权限（自动免 CORS）
  let originPattern: string | null = null;
  try {
    const resolved = new URL(resolveRegistryUrl(spec));
    if (resolved.hostname !== 'raw.githubusercontent.com' && resolved.hostname !== 'api.github.com') {
      originPattern = `${resolved.origin}/*`;
    }
  } catch (err) {
    $('market-status').textContent = (err as Error).message;
    return;
  }

  if (originPattern) {
    try {
      const granted = await chrome.permissions.request({ origins: [originPattern] });
      if (!granted) {
        $('market-status').textContent = `需要授权访问 ${originPattern} 才能拉取该内部仓库`;
        return;
      }
    } catch (err) {
      $('market-status').textContent = `域名授权失败：${(err as Error).message}`;
      return;
    }
  }

  const sources = await loadSources();
  const idx = sources.findIndex((s) => s.spec === spec);
  if (idx >= 0) {
    sources[idx] = { ...sources[idx]!, token };
  } else {
    sources.push({ id: sanitizeSkillId(spec), name: spec, spec, token, enabled: true });
  }
  await saveSources(sources);
  input.value = '';
  tokenInput.value = '';
  $('market-status').textContent = `已添加仓库 ${spec}，点击「拉取列表」即可浏览。`;
  await renderSources();
});

$('btn-fetch-market').addEventListener('click', async () => {
  const statusEl = $('market-status');
  const listEl = $('market-list');
  const sources = await loadSources();
  const enabledSources = sources.filter((s) => s.enabled);

  // 对尚未授权的自定义内部仓库域名，趁用户点击手势自动申请一次权限
  const needOrigins = new Set<string>();
  for (const src of enabledSources) {
    try {
      const u = new URL(resolveRegistryUrl(src.spec));
      if (u.hostname !== 'raw.githubusercontent.com' && u.hostname !== 'api.github.com') {
        needOrigins.add(`${u.origin}/*`);
      }
    } catch { /* ignore */ }
  }
  if (needOrigins.size) {
    const origins = [...needOrigins];
    const hasAll = await chrome.permissions.contains({ origins });
    if (!hasAll) {
      const ok = await chrome.permissions.request({ origins }).catch(() => false);
      if (!ok) {
        statusEl.textContent = `需要授权访问 ${origins.join(', ')} 才能拉取内部仓库。`;
        return;
      }
    }
  }

  const installed = new Map((await loadSkills()).map((s) => [s.id, s]));

  statusEl.textContent = '正在拉取共享技能索引…';
  listEl.replaceChildren();
  const errors: string[] = [];
  let total = 0;

  for (const src of enabledSources) {
    try {
      const { url, manifest } = await fetchRegistry(src.spec, { token: src.token });
      for (const item of manifest.skills) {
        total++;
        const existing = installed.get(item.id);
        const card = document.createElement('div');
        card.className = 'ext-item';
        const head = document.createElement('div');
        head.className = 'ext-item-head';
        const title = document.createElement('span');
        title.className = 'ext-item-title';
        title.textContent = `${item.name} (v${item.version})`;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ext-btn ext-btn-primary';
        btn.textContent = existing ? (existing.version === item.version ? '重装/查看' : `更新 (${existing.version}→${item.version})`) : '审查并安装';
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const code = await fetchSkillCode(url, item.entry, { token: src.token });
            const world = item.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT';
            const report = staticAuditSkill(code, item.matches, world);
            pendingInstall = { sourceId: src.id, repo: src.spec, item, code, report };
            $('review-title').textContent = `安装前源码审查：${item.name} (v${item.version})`;
            $('review-meta').textContent = `来源：${src.spec} · 匹配：${item.matches.join(', ')} · 世界：${world}`;
            ($('review-code') as HTMLTextAreaElement).value = code;

            const auditEl = $('review-audit');
            auditEl.className = `ext-audit ${report.level}`;
            const badge = report.level === 'high' ? '🔴 高风险' : report.level === 'medium' ? '🟡 中风险' : '🟢 低风险';
            auditEl.replaceChildren();
            const headLine = document.createElement('strong');
            headLine.textContent = `${badge} · ${report.summary}`;
            auditEl.append(headLine);
            if (report.findings.length) {
              const ul = document.createElement('ul');
              for (const f of report.findings) {
                const li = document.createElement('li');
                li.textContent = `[${f.level === 'high' ? '高' : '中'}] ${f.detail}`;
                ul.append(li);
              }
              auditEl.append(ul);
            }

            $('review-ai-box').hidden = true;
            $('review-ai-box').textContent = '';
            $('review-ai-status').textContent = '';
            $('btn-review-install').textContent = report.level === 'high' ? '我已了解风险，仍要安装' : '确认安装并启用';
            $('market-review').hidden = false;
          } catch (err) {
            statusEl.textContent = `拉取源码失败：${(err as Error).message}`;
          } finally {
            btn.disabled = false;
          }
        });
        head.append(title, btn);

        const desc = document.createElement('p');
        desc.className = 'ext-muted';
        desc.textContent = item.description || '无描述';

        const meta = document.createElement('div');
        meta.className = 'ext-item-meta';
        meta.textContent = `${item.id} · ${item.matches.join(', ')}${item.author ? ` · by ${item.author}` : ''}`;

        card.append(head, desc, meta);
        listEl.append(card);
      }
    } catch (err) {
      errors.push(`${src.spec}: ${(err as Error).message}`);
    }
  }

  statusEl.textContent = errors.length
    ? `拉取完成（共 ${total} 个技能；部分仓库失败：${errors.join('；')}）`
    : `共找到 ${total} 个共享技能。`;
});

$('btn-review-close').addEventListener('click', () => {
  pendingInstall = null;
  $('market-review').hidden = true;
});

$('btn-review-ai').addEventListener('click', async () => {
  if (!pendingInstall) return;
  const aiBtn = $('btn-review-ai') as HTMLButtonElement;
  const aiBox = $('review-ai-box');
  const statusEl = $('review-ai-status');

  const problems = models.problems(llmSettings);
  if (problems.length) {
    statusEl.textContent = `请先在「对话」右上角配置模型（${problems[0]}）`;
    return;
  }

  aiBtn.disabled = true;
  aiBox.hidden = false;
  aiBox.textContent = 'AI 正在深度审查源码…';
  statusEl.textContent = '';

  try {
    const { item, repo, code, report } = pendingInstall;
    const world = item.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT';
    const stream = models.streamFn(() => llmSettings);
    const model = models.model(llmSettings);
    const response = await stream(
      model,
      {
        systemPrompt: AUDIT_SYSTEM_PROMPT,
        messages: [{
          role: 'user',
          content: buildAuditPrompt(code, { name: item.name, repo, matches: item.matches, world }, report),
          timestamp: Date.now(),
        }],
      },
      { apiKey: llmSettings.apiKey },
    );

    let full = '';
    for await (const ev of response) {
      if (ev.type === 'text_delta') {
        full += ev.delta;
        aiBox.textContent = full;
      } else if (ev.type === 'error') {
        throw new Error(ev.error?.errorMessage || 'AI 审查失败');
      }
    }
    if (!full.trim()) aiBox.textContent = '模型未返回审查内容。';
  } catch (err) {
    aiBox.textContent = `AI 审查失败：${(err as Error).message}`;
  } finally {
    aiBtn.disabled = false;
  }
});

$('btn-review-install').addEventListener('click', async () => {
  if (!pendingInstall) return;
  const { sourceId, repo, item, code } = pendingInstall;
  const skill: StoredSkill = {
    id: sanitizeSkillId(item.id),
    name: item.name,
    description: item.description,
    matches: item.matches,
    code,
    enabled: true,
    world: item.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT',
    version: item.version,
    origin: { kind: 'registry', sourceId, repo, entry: item.entry, version: item.version },
    updatedAt: Date.now(),
  };
  await saveSkillVersion(skill, `从共享市场安装 v${item.version}`);
  await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: currentStatus.tabId, url: currentStatus.url });
  pendingInstall = null;
  $('market-review').hidden = true;
  $('market-status').textContent = `已安装并启用技能「${skill.name}」。打开匹配的页面，到「对话」里点一个场景就能用。`;
  await refreshTabBridge();
  await renderSkillsList();
});

// ---------- 设置与诊断 ----------

async function renderSettings() {
  const settings = await loadSettings();
  const fabChk = $('opt-show-fab') as HTMLInputElement;
  fabChk.checked = settings.showFab;

  const diag = $('diag-list');
  diag.innerHTML = [
    `<div>User Scripts API：<strong>${currentStatus.userScriptsAvailable ? '✅ 已开启' : '⚠️ 未开启（需在扩展详情页开启「允许用户脚本」）'}</strong></div>`,
    `<div>扩展 ID：${chrome.runtime.id}</div>`,
    `<div>当前站点：${currentStatus.origin ?? '（无）'}</div>`,
  ].join('');

  const perms = await chrome.permissions.getAll();
  const origins = (perms.origins ?? []).filter(
    (o) => !o.startsWith('https://raw.githubusercontent.com/') && !o.startsWith('https://api.github.com/'),
  );
  const grantedEl = $('granted-list');
  if (!origins.length) {
    grantedEl.innerHTML = '<p class="ext-muted">暂无已授权业务站点。</p>';
  } else {
    grantedEl.replaceChildren(...origins.map((origin) => {
      const row = document.createElement('div');
      row.className = 'ext-item';
      const head = document.createElement('div');
      head.className = 'ext-item-head';
      const label = document.createElement('span');
      label.className = 'ext-item-meta';
      label.textContent = origin;
      const rm = document.createElement('button');
      rm.type = 'button'; rm.className = 'ext-btn ext-btn-danger'; rm.textContent = '撤销';
      rm.addEventListener('click', async () => {
        await chrome.permissions.remove({ origins: [origin] });
        await refreshTabBridge();
        await renderSettings();
      });
      head.append(label, rm);
      row.append(head);
      return row;
    }));
  }
}

$('opt-show-fab').addEventListener('change', async (e) => {
  const checked = (e.target as HTMLInputElement).checked;
  await saveSettings({ showFab: checked });
});

$('btn-diag-sync').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: currentStatus.tabId, url: currentStatus.url });
  await refreshTabBridge();
  await renderSettings();
});

$('btn-open-welcome').addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('welcome/index.html') });
});

// 启动初始化
void refreshTabBridge();
void renderSkillsList();
void renderSources();
