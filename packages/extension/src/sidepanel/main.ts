// Side Panel 主入口：
// - 对话：复用 @kinka/mindwire 的 AgentRuntime + ChatPanel + PageHub（通过 ChromeTabDriver 桥接当前活跃标签页）
// - 页面技能：查看/新建/编辑/启停/删除/导出接入代码 + AI 一键分析当前页面生成技能
// - 共享市场：从用户配置的 GitHub / Raw URL 技能库按需拉取、审查源码并安装
// - 设置：开关页面可拖动悬浮球、环境诊断、已授权站点管理
import { PAGE_RULES, PageHub, defineAgent, type Driver, type PageConn } from '@kinka/mindwire/agent';
import { ChatPanel } from '@kinka/mindwire/chat';
import { AgentRuntime, models, store } from '@kinka/mindwire/runtime';
import { AUDIT_SYSTEM_PROMPT, buildAuditPrompt, staticAuditSkill, type StaticAuditReport } from '../shared/audit.ts';
import { exportBusinessSnippet, sanitizeSkillId, starterSkillCode } from '../shared/codegen.ts';
import { sniffSkillMeta } from '../shared/generator.ts';
import { defaultMatchForUrl, matchesAny, normalizeMatches } from '../shared/match.ts';
import { fetchRegistry, fetchSkillCode, resolveRegistryUrl } from '../shared/registry.ts';
import { deleteSkill, loadSettings, loadSkills, loadSources, saveSettings, saveSources, upsertSkill } from '../shared/storage.ts';
import type { ExtStatus, PageSnapshot, RegistrySkillItem, StoredSkill } from '../shared/types.ts';
import { createSkillBuilderRun, type BuilderHost, type BuilderStep } from './builder-agent.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// 注册扩展内置的默认智能体 profile
const profile = defineAgent({
  id: 'mindwire-ext',
  name: 'MindWire',
  description: '浏览器页面技能智能体：先通过插件体验和生成页面技能，成熟后一键导出到业务代码上线。',
  systemPrompt: `你是 MindWire 浏览器扩展内置的页面智能体，帮助用户通过已注入的页面技能读取与操作当前标签页。\n\n${PAGE_RULES}`,
  welcome: '已就绪。在上方为当前站点点击「启用当前站点」，即可在「页面技能」里用 AI 自动生成或从共享市场安装技能，然后直接在这里对话操作页面。',
  placeholder: '输入你想让智能体在当前页面做的事…',
});

const savedSettings = models.settingsStore({
  key: 'mindwire.ext.llm.settings',
  secrets: { apiKey: 'mindwire.ext.llm.key' },
  defaults: { ...models.defaults },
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

function makeTabDriver(tabId: number, url: string): Driver {
  return {
    protocol: 'mindwire-ext/1',
    async listTools(domain?: string) {
      let resp = await chrome.runtime.sendMessage({ type: 'mw-ext:all_list_tools', tabId, url, domain });
      if (!resp?.ok) {
        await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId, url });
        resp = await chrome.runtime.sendMessage({ type: 'mw-ext:all_list_tools', tabId, url, domain });
      }
      if (!resp?.ok) throw new Error(resp?.error || '无法读取当前页面技能');
      return resp.result as Awaited<ReturnType<Driver['listTools']>>;
    },
    async invoke(tool: string, args: Record<string, unknown>) {
      const resp = await chrome.runtime.sendMessage({ type: 'mw-ext:all_invoke', tabId, url, tool, args, approved: false });
      if (!resp?.ok) throw new Error(resp?.error || '页面技能调用失败');
      return resp.result as Awaited<ReturnType<Driver['invoke']>>;
    },
  };
}

async function refreshTabBridge(forceRebind = false) {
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
    detachCurrentPage();
    return;
  }

  navBanner.hidden = true;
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
      driver: makeTabDriver(currentStatus.tabId, currentStatus.url),
    });
    attachedKey = conn.key;
  }
}

function detachCurrentPage() {
  if (attachedKey) {
    try { hub.close(attachedKey); } catch { /* ignore */ }
    attachedKey = null;
  }
}

// 接收来自 content/bridge.ts 的写操作审批请求，弹出 MindWire 原生审批卡
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'mw-ext:confirm-request') {
    (async () => {
      try {
        const approved = await chat.confirmCard(msg.spec, msg.title || msg.url || '当前页面');
        sendResponse({ approved });
      } catch {
        sendResponse({ approved: false });
      }
    })();
    return true;
  }
  if (msg.type === 'mw-ext:skills-changed') {
    void refreshTabBridge();
    void renderSkillsList();
  }
  return false;
});

// 初始化 MindWire AgentRuntime + ChatPanel
const runtime = new AgentRuntime({
  profile,
  hub,
  settings: () => llmSettings,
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
    set: (s) => { llmSettings = s; savedSettings.store(s); renderOnboarding(); },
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
        onClick: () => { switchExtTab('skills'); $('ai-gen-box').hidden = false; },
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

// ---------- 页面技能管理 + 编辑器 + 导出 ----------

let editingSkillId: string | null = null;
let codeBeforeAiEdit: string | null = null;
let activeBuilderAbort: (() => void) | null = null;

function appendLog(box: HTMLElement, step: BuilderStep) {
  box.hidden = false;
  const line = document.createElement('div');
  if (step.kind === 'tool_start') {
    line.textContent = `⏳ ${step.summary}`;
  } else if (step.kind === 'tool_end') {
    line.className = step.ok ? 'ext-log-ok' : 'ext-log-err';
    line.textContent = `${step.ok ? '✓' : '✗'} ${step.summary}`;
  } else {
    line.textContent = `• ${step.text}`;
  }
  box.append(line);
  box.scrollTop = box.scrollHeight;
}

function makeBuilderHost(tabId: number, url: string): BuilderHost {
  return {
    async captureSnapshot() {
      const resp = await chrome.runtime.sendMessage({ type: 'mw-ext:all_snapshot', tabId, url }) as { ok?: boolean; snapshot?: PageSnapshot; error?: string };
      if (!resp?.ok || !resp.snapshot) throw new Error(resp?.error || '无法采集页面结构，请刷新页面后重试');
      return resp.snapshot;
    },
    async queryDom(params) {
      const resp = await chrome.runtime.sendMessage({ type: 'mw-ext:all_query_dom', tabId, url, ...params }) as { ok?: boolean; result?: unknown; error?: string };
      if (!resp?.ok) throw new Error(resp?.error || 'DOM 查询失败');
      return resp.result;
    },
    async testSkill(params) {
      const resp = await chrome.runtime.sendMessage({ type: 'mw-ext:test_skill', tabId, ...params });
      if (!resp?.ok) throw new Error(resp?.error || '技能试跑失败');
      return resp;
    },
  };
}

function openEditor(skill?: StoredSkill) {
  editingSkillId = skill?.id ?? null;
  codeBeforeAiEdit = null;
  ($('ed-ai-input') as HTMLInputElement).value = '';
  $('btn-ed-ai-undo').hidden = true;
  $('ed-ai-log').hidden = true;
  $('ed-ai-log').replaceChildren();
  $('editor-title').textContent = skill ? `编辑技能：${skill.name}` : '新建页面技能';
  ($('ed-id') as HTMLInputElement).value = skill?.id ?? '';
  ($('ed-name') as HTMLInputElement).value = skill?.name ?? '';
  ($('ed-desc') as HTMLInputElement).value = skill?.description ?? '';
  const defaultMatch = currentStatus.url ? (defaultMatchForUrl(currentStatus.url) ?? '') : '';
  ($('ed-matches') as HTMLTextAreaElement).value = (skill?.matches ?? (defaultMatch ? [defaultMatch] : [])).join('\n');
  ($('ed-world') as HTMLSelectElement).value = skill?.world ?? 'USER_SCRIPT';
  ($('ed-code') as HTMLTextAreaElement).value = skill?.code ?? starterSkillCode(
    currentStatus.origin ? sanitizeSkillId(new URL(currentStatus.origin).hostname) : 'page-helper',
    currentStatus.origin ? `${new URL(currentStatus.origin).hostname} 助手` : '当前页面助手',
  );
  $('ed-msg').textContent = '';
  $('skill-editor').hidden = false;
  $('export-box').hidden = true;
}

$('btn-new-skill').addEventListener('click', () => openEditor());
$('btn-editor-close').addEventListener('click', () => { $('skill-editor').hidden = true; });

async function runAiRefine() {
  const inputEl = $('ed-ai-input') as HTMLInputElement;
  const codeEl = $('ed-code') as HTMLTextAreaElement;
  const runBtn = $('btn-ed-ai-run') as HTMLButtonElement;
  const stopBtn = $('btn-ed-ai-stop');
  const undoBtn = $('btn-ed-ai-undo');
  const logBox = $('ed-ai-log');
  const msgEl = $('ed-msg');

  const instruction = inputEl.value.trim();
  const currentCode = codeEl.value.trim();
  if (!instruction) { msgEl.textContent = '请先输入你想让智能体修改什么'; return; }
  if (!currentCode) { msgEl.textContent = '当前源码为空，请先新建或生成技能'; return; }

  const problems = models.problems(llmSettings);
  if (problems.length) {
    msgEl.textContent = `请先在「对话」右上角配置模型（${problems[0]}）`;
    return;
  }
  if (!currentStatus.tabId || !currentStatus.url || !currentStatus.origin) {
    msgEl.textContent = '当前标签页不是可操作的网页';
    return;
  }
  if (!currentStatus.siteGranted) {
    const granted = await chrome.permissions.request({ origins: [`${currentStatus.origin}/*`] });
    if (!granted) { msgEl.textContent = '需要授权当前站点才能查 DOM 与试跑验证'; return; }
    await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: currentStatus.tabId, url: currentStatus.url });
    await refreshTabBridge();
  }

  runBtn.disabled = true;
  stopBtn.hidden = false;
  logBox.replaceChildren();
  logBox.hidden = false;
  msgEl.textContent = '技能构建智能体运行中…';

  const run = createSkillBuilderRun({
    mode: 'refine',
    settings: llmSettings,
    host: makeBuilderHost(currentStatus.tabId, currentStatus.url),
    currentCode,
    instruction,
    onStep: (step) => appendLog(logBox, step),
  });
  activeBuilderAbort = run.abort;

  try {
    const result = await run.promise;
    codeBeforeAiEdit = currentCode;
    codeEl.value = result.code;
    const meta = sniffSkillMeta(result.code, currentStatus.url);
    if (!($('ed-name') as HTMLInputElement).value.trim() && meta.name) ($('ed-name') as HTMLInputElement).value = meta.name;
    if (meta.description) ($('ed-desc') as HTMLInputElement).value = meta.description;
    inputEl.value = '';
    undoBtn.hidden = false;
    msgEl.textContent = `${result.summary}（检查后点击「保存并注入」即可生效）`;
  } catch (err) {
    msgEl.textContent = `智能体修改失败：${(err as Error).message}`;
  } finally {
    activeBuilderAbort = null;
    runBtn.disabled = false;
    stopBtn.hidden = true;
  }
}

$('btn-ed-ai-run').addEventListener('click', () => { void runAiRefine(); });
$('btn-ed-ai-stop').addEventListener('click', () => { activeBuilderAbort?.(); });
$('ed-ai-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void runAiRefine(); }
});
$('btn-ed-ai-undo').addEventListener('click', () => {
  if (codeBeforeAiEdit === null) return;
  ($('ed-code') as HTMLTextAreaElement).value = codeBeforeAiEdit;
  codeBeforeAiEdit = null;
  $('btn-ed-ai-undo').hidden = true;
  $('ed-msg').textContent = '已撤销上次 AI 修改。';
});

$('btn-ed-save').addEventListener('click', async () => {
  const code = ($('ed-code') as HTMLTextAreaElement).value.trim();
  const sniffed = sniffSkillMeta(code, currentStatus.url);
  const id = sanitizeSkillId(($('ed-id') as HTMLInputElement).value || editingSkillId || sniffed.id);
  const name = ($('ed-name') as HTMLInputElement).value.trim() || sniffed.name || id;
  const description = ($('ed-desc') as HTMLInputElement).value.trim() || sniffed.description;
  const matches = normalizeMatches(($('ed-matches') as HTMLTextAreaElement).value.split(/\r?\n/));
  const world = ($('ed-world') as HTMLSelectElement).value === 'MAIN' ? 'MAIN' : 'USER_SCRIPT';

  if (!code) { $('ed-msg').textContent = '请填写技能源码'; return; }
  if (!matches.length) { $('ed-msg').textContent = '请至少填写一条合法的 Match Pattern（如 https://example.com/*）'; return; }

  const existing = (await loadSkills()).find((s) => s.id === id);
  const next: StoredSkill = {
    id,
    name,
    description,
    matches,
    code,
    enabled: existing ? existing.enabled : true,
    world,
    version: existing?.version ?? '0.1.0',
    origin: existing?.origin ?? { kind: 'local' },
    updatedAt: Date.now(),
  };

  await upsertSkill(next);
  const syncRes = await chrome.runtime.sendMessage({
    type: 'mw-ext:sync',
    tabId: currentStatus.tabId,
    url: currentStatus.url,
  });

  $('ed-msg').textContent = syncRes?.liveInjected
    ? '已保存并实时注入当前页面'
    : '已保存（刷新目标页面即可生效）';
  editingSkillId = id;
  ($('ed-id') as HTMLInputElement).value = id;
  await refreshTabBridge();
  await renderSkillsList();
});

$('btn-ed-export').addEventListener('click', () => {
  const code = ($('ed-code') as HTMLTextAreaElement).value.trim();
  const id = sanitizeSkillId(($('ed-id') as HTMLInputElement).value || 'my-page');
  const name = ($('ed-name') as HTMLInputElement).value.trim() || id;
  ($('export-code') as HTMLTextAreaElement).value = exportBusinessSnippet({ id, name, code });
  $('export-box').hidden = false;
});

$('btn-export-copy').addEventListener('click', async () => {
  const text = ($('export-code') as HTMLTextAreaElement).value;
  await navigator.clipboard.writeText(text);
  $('btn-export-copy').textContent = '已复制';
  setTimeout(() => { $('btn-export-copy').textContent = '复制'; }, 1500);
});
$('btn-export-close').addEventListener('click', () => { $('export-box').hidden = true; });

async function renderSkillsList() {
  const listEl = $('skills-list');
  const skills = await loadSkills();
  if (!skills.length) {
    listEl.innerHTML = '<p class="ext-muted">还没有页面技能。点击上方「AI 生成当前页技能」、「新建技能」，或去「共享市场」拉取。</p>';
    return;
  }

  const url = currentStatus.url;
  const sorted = [...skills].sort((a, b) => {
    const am = url && matchesAny(url, a.matches) ? 1 : 0;
    const bm = url && matchesAny(url, b.matches) ? 1 : 0;
    return bm - am || b.updatedAt - a.updatedAt;
  });

  listEl.replaceChildren(...sorted.map((skill) => {
    const matched = !!(url && matchesAny(url, skill.matches));
    const card = document.createElement('div');
    card.className = `ext-item${matched ? ' matched' : ''}`;

    const head = document.createElement('div');
    head.className = 'ext-item-head';
    const title = document.createElement('span');
    title.className = 'ext-item-title';
    title.textContent = `${skill.name}${matched ? ' · 当前页' : ''}`;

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

    const actions = document.createElement('div');
    actions.className = 'ext-row';
    const editBtn = document.createElement('button');
    editBtn.type = 'button'; editBtn.className = 'ext-btn'; editBtn.textContent = '编辑';
    editBtn.addEventListener('click', () => openEditor(skill));

    const expBtn = document.createElement('button');
    expBtn.type = 'button'; expBtn.className = 'ext-btn'; expBtn.textContent = '导出上线代码';
    expBtn.addEventListener('click', () => {
      ($('export-code') as HTMLTextAreaElement).value = exportBusinessSnippet(skill);
      $('export-box').hidden = false;
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button'; delBtn.className = 'ext-btn ext-btn-danger'; delBtn.textContent = '删除';
    delBtn.addEventListener('click', async () => {
      await deleteSkill(skill.id);
      await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: currentStatus.tabId, url: currentStatus.url });
      await refreshTabBridge();
      await renderSkillsList();
    });

    actions.append(editBtn, expBtn, delBtn);
    card.append(head, desc, meta, actions);
    return card;
  }));
}

// ---------- AI 自动生成页面技能 ----------

$('btn-ai-gen').addEventListener('click', () => {
  $('ai-gen-box').hidden = !$('ai-gen-box').hidden;
  $('ai-gen-status').textContent = '';
  $('ai-gen-log').hidden = true;
  $('ai-gen-log').replaceChildren();
});
$('btn-ai-cancel').addEventListener('click', () => { activeBuilderAbort?.(); $('ai-gen-box').hidden = true; });
$('btn-ai-stop').addEventListener('click', () => { activeBuilderAbort?.(); });

$('btn-ai-run').addEventListener('click', async () => {
  const statusEl = $('ai-gen-status');
  const runBtn = $('btn-ai-run') as HTMLButtonElement;
  const stopBtn = $('btn-ai-stop');
  const logBox = $('ai-gen-log');

  const problems = models.problems(llmSettings);
  if (problems.length) {
    statusEl.textContent = `请先在「对话」右上角配置模型（${problems[0]}）`;
    return;
  }
  if (!currentStatus.tabId || !currentStatus.url || !currentStatus.origin) {
    statusEl.textContent = '当前标签页不是可分析的网页';
    return;
  }
  if (!currentStatus.siteGranted) {
    const granted = await chrome.permissions.request({ origins: [`${currentStatus.origin}/*`] });
    if (!granted) { statusEl.textContent = '需要授权当前站点才能采集页面结构'; return; }
    await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: currentStatus.tabId, url: currentStatus.url });
    await refreshTabBridge();
  }

  runBtn.disabled = true;
  stopBtn.hidden = false;
  logBox.replaceChildren();
  logBox.hidden = false;
  statusEl.textContent = '技能构建智能体运行中…';

  const userHint = ($('ai-gen-hint') as HTMLInputElement).value;
  const run = createSkillBuilderRun({
    mode: 'generate',
    settings: llmSettings,
    host: makeBuilderHost(currentStatus.tabId, currentStatus.url),
    instruction: userHint,
    onStep: (step) => appendLog(logBox, step),
  });
  activeBuilderAbort = run.abort;

  try {
    const result = await run.promise;
    const meta = sniffSkillMeta(result.code, currentStatus.url);
    const match = defaultMatchForUrl(currentStatus.url) ?? '';
    openEditor({
      id: meta.id,
      name: meta.name,
      description: meta.description,
      matches: match ? [match] : [],
      code: result.code,
      enabled: true,
      world: 'USER_SCRIPT',
      version: '0.1.0',
      origin: { kind: 'generated', generatedFrom: currentStatus.url },
      updatedAt: Date.now(),
    });
    $('ai-gen-box').hidden = true;
    $('ed-msg').textContent = `${result.summary}（检查无误后点击「保存并注入」即可体验）`;
  } catch (err) {
    statusEl.textContent = `生成失败：${(err as Error).message}`;
  } finally {
    activeBuilderAbort = null;
    runBtn.disabled = false;
    stopBtn.hidden = true;
  }
});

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
  await upsertSkill(skill);
  await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: currentStatus.tabId, url: currentStatus.url });
  pendingInstall = null;
  $('market-review').hidden = true;
  $('market-status').textContent = `已安装并启用技能「${skill.name}」。`;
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
