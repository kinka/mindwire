// Manifest V3 Service Worker：
// 1. 点击工具栏图标 / 页面悬浮球打开 Side Panel
// 2. 管理 chrome.userScripts 注册与更新（扩展重装/更新时自动从 chrome.storage 恢复）
// 3. 为已授权站点注册 content/bridge.js 桥接脚本
import { toFactoryBody, wrapSkillForUserScript } from '../shared/codegen.ts';
import { matchesAny } from '../shared/match.ts';
import { loadSkills } from '../shared/storage.ts';
import type { ExtStatus, StoredSkill } from '../shared/types.ts';

const BRIDGE_SCRIPT_ID = 'mw-ext-bridge';
const PRELUDE_US_ID = 'mw-prelude-us';
const PRELUDE_MAIN_ID = 'mw-prelude-main';

// 按标签页隔离 Side Panel（Tab-scoped）：关闭全局默认面板，只在用户点击图标或悬浮球时为当前 Tab 开启。
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch((err) => {
  console.warn('[MindWire Extension] setPanelBehavior failed:', err);
});

function openTabSidePanel(tabId: number) {
  // 注意：不可在 open() 前 await，否则会丢失用户手势导致 sidePanel.open 报错
  void chrome.sidePanel.setOptions({
    tabId,
    path: `sidepanel/index.html?tabId=${tabId}`,
    enabled: true,
  });
  return chrome.sidePanel.open({ tabId });
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) {
    void openTabSidePanel(tab.id).catch((err) => {
      console.warn('[MindWire Extension] sidePanel.open failed:', err);
    });
  }
});

/** 检测用户是否已开启「允许用户脚本」（Chrome 138+）或开发者模式（Chrome < 138）。 */
function isUserScriptsAvailable(): boolean {
  try {
    return typeof chrome.userScripts?.register === 'function';
  } catch {
    return false;
  }
}

/** 同步已授权站点的 bridge.js Content Script 注册。 */
async function syncBridgeRegistration(): Promise<void> {
  const perms = await chrome.permissions.getAll();
  const origins = (perms.origins ?? []).filter(
    (o) => !o.startsWith('https://raw.githubusercontent.com/') && !o.startsWith('https://api.github.com/'),
  );

  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [BRIDGE_SCRIPT_ID] });
    if (existing.length) {
      await chrome.scripting.unregisterContentScripts({ ids: [BRIDGE_SCRIPT_ID] });
    }
  } catch { /* 尚未注册 */ }

  if (!origins.length) return;

  await chrome.scripting.registerContentScripts([{
    id: BRIDGE_SCRIPT_ID,
    matches: origins,
    js: ['content/bridge.js'],
    runAt: 'document_idle',
    persistAcrossSessions: true,
  }]);
}

/** 将所有已启用的技能重新同步到 chrome.userScripts。 */
async function syncUserScripts(): Promise<{ available: boolean; registered: number }> {
  if (!isUserScriptsAvailable()) {
    return { available: false, registered: 0 };
  }

  try {
    await chrome.userScripts.configureWorld({ messaging: true });
  } catch { /* 部分版本可选 */ }

  // 清理旧注册，保证与 storage 一致
  const existing = await chrome.userScripts.getScripts();
  const oldIds = existing.map((s) => s.id).filter((id) => id.startsWith('mw-'));
  if (oldIds.length) {
    await chrome.userScripts.unregister({ ids: oldIds });
  }

  const skills = (await loadSkills()).filter((s) => s.enabled && s.matches.length > 0);
  if (!skills.length) return { available: true, registered: 0 };

  const usMatches = [...new Set(skills.filter((s) => s.world !== 'MAIN').flatMap((s) => s.matches))];
  const mainMatches = [...new Set(skills.filter((s) => s.world === 'MAIN').flatMap((s) => s.matches))];

  const toRegister: chrome.userScripts.RegisteredUserScript[] = [];

  if (usMatches.length) {
    toRegister.push({
      id: PRELUDE_US_ID,
      matches: usMatches,
      js: [{ file: 'content/runner-prelude.js' }],
      world: 'USER_SCRIPT',
      runAt: 'document_start',
    });
  }
  if (mainMatches.length) {
    toRegister.push({
      id: PRELUDE_MAIN_ID,
      matches: mainMatches,
      js: [{ file: 'content/runner-prelude.js' }],
      world: 'MAIN',
      runAt: 'document_start',
    });
  }

  for (const skill of skills) {
    toRegister.push({
      id: `mw-skill-${skill.id}`,
      matches: skill.matches,
      js: [{ code: wrapSkillForUserScript(skill) }],
      world: skill.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT',
      runAt: 'document_idle',
    });
  }

  await chrome.userScripts.register(toRegister);
  return { available: true, registered: skills.length };
}

/** 立即向指定标签页注入 bridge.js 与匹配技能（若浏览器支持 userScripts.execute 则无需刷新）。 */
async function injectIntoTab(tabId: number, url: string): Promise<{ liveInjected: boolean }> {
  // 1. 确保 bridge.js 已在当前标签页运行
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/bridge.js'] });
  } catch (err) {
    console.warn('[MindWire Extension] bridge executeScript failed:', err);
  }

  // 2. 若支持 chrome.userScripts.execute (Chrome 135+)，立即把匹配技能注入当前标签页，免刷新体验
  if (!isUserScriptsAvailable()) return { liveInjected: false };
  const usApi = chrome.userScripts as typeof chrome.userScripts & {
    execute?: (injection: { target: { tabId: number }; world?: 'USER_SCRIPT' | 'MAIN'; js: Array<{ file?: string; code?: string }> }) => Promise<unknown>;
  };
  if (typeof usApi.execute !== 'function') return { liveInjected: false };

  const skills = (await loadSkills()).filter((s) => s.enabled && matchesAny(url, s.matches));
  if (!skills.length) return { liveInjected: true };

  for (const world of ['USER_SCRIPT', 'MAIN'] as const) {
    // 先清掉该世界里旧的已停用/删除技能，防止抢答
    try {
      await usApi.execute({ target: { tabId }, world, js: [{ code: 'if (typeof globalThis.__mwExtClear === "function") globalThis.__mwExtClear();' }] });
    } catch { /* ignore */ }
    const group = skills.filter((s) => (s.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT') === world);
    if (!group.length) continue;
    try {
      await usApi.execute({ target: { tabId }, world, js: [{ file: 'content/runner-prelude.js' }] });
      for (const skill of group) {
        await usApi.execute({ target: { tabId }, world, js: [{ code: wrapSkillForUserScript(skill) }] });
      }
    } catch (err) {
      console.warn(`[MindWire Extension] live userScripts.execute (${world}) failed:`, err);
      return { liveInjected: false };
    }
  }
  return { liveInjected: true };
}

async function getActiveStatus(tabId?: number): Promise<ExtStatus> {
  let tab: chrome.tabs.Tab | undefined;
  if (tabId !== undefined) {
    try { tab = await chrome.tabs.get(tabId); } catch { /* closed */ }
  } else {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = active;
  }

  const url = tab?.url;
  let origin: string | undefined;
  let siteGranted = false;
  if (url && /^https?:\/\//.test(url)) {
    try {
      origin = new URL(url).origin;
      siteGranted = await chrome.permissions.contains({ origins: [`${origin}/*`] });
    } catch { /* ignore */ }
  }

  const skills: StoredSkill[] = url ? (await loadSkills()).filter((s) => s.enabled && matchesAny(url, s.matches)) : [];
  return {
    userScriptsAvailable: isUserScriptsAvailable(),
    tabId: tab?.id,
    url,
    origin,
    siteGranted,
    activeSkills: skills.map((s) => ({ id: s.id, name: s.name, version: s.version })),
  };
}

// 扩展安装、更新、浏览器重启时恢复注册，并关闭全局默认 Side Panel（仅按标签页启用）
chrome.runtime.onInstalled.addListener((details) => {
  void chrome.sidePanel.setOptions({ enabled: false }).catch(() => {});
  void syncBridgeRegistration();
  void syncUserScripts();
  if (details.reason === 'install') {
    void chrome.tabs.create({ url: chrome.runtime.getURL('welcome/index.html') }).catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(() => {
  void chrome.sidePanel.setOptions({ enabled: false }).catch(() => {});
  void syncBridgeRegistration();
  void syncUserScripts();
});

chrome.permissions.onAdded.addListener(() => {
  void syncBridgeRegistration();
});

chrome.permissions.onRemoved.addListener(() => {
  void syncBridgeRegistration();
});

// 消息路由
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'mw-ext:open-sidepanel') {
    const tabId = sender.tab?.id;
    if (tabId !== undefined) {
      openTabSidePanel(tabId)
        .then(() => sendResponse({ ok: true }))
        .catch((err) => sendResponse({ ok: false, error: (err as Error).message }));
      return true;
    }
    sendResponse({ ok: false, error: 'Missing tabId' });
    return false;
  }

  if (msg.type === 'mw-ext:status') {
    (async () => {
      try {
        sendResponse({ ok: true, status: await getActiveStatus(msg.tabId) });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }

  if (msg.type === 'mw-ext:sync') {
    (async () => {
      try {
        await syncBridgeRegistration();
        const res = await syncUserScripts();
        let liveInjected = false;
        if (typeof msg.tabId === 'number' && typeof msg.url === 'string' && /^https?:\/\//.test(msg.url)) {
          const granted = await chrome.permissions.contains({ origins: [`${new URL(msg.url).origin}/*`] });
          if (granted) {
            liveInjected = (await injectIntoTab(msg.tabId, msg.url)).liveInjected;
          }
        }
        sendResponse({ ok: true, ...res, liveInjected });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }

  if (msg.type === 'mw-ext:test_skill') {
    (async () => {
      try {
        const tabId = Number(msg.tabId);
        const code = String(msg.code ?? '');
        const action = typeof msg.action === 'string' && msg.action.trim() ? msg.action.trim() : undefined;
        const args = (msg.args && typeof msg.args === 'object' ? msg.args : {}) as Record<string, unknown>;
        const world = msg.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT';

        if (!isUserScriptsAvailable()) {
          sendResponse({ ok: false, error: '未开启「允许用户脚本」，无法沙箱试跑' });
          return;
        }
        const usApi = chrome.userScripts as typeof chrome.userScripts & {
          execute?: (injection: { target: { tabId: number }; world?: 'USER_SCRIPT' | 'MAIN'; js: Array<{ file?: string; code?: string }> }) => Promise<unknown>;
        };
        if (typeof usApi.execute !== 'function') {
          sendResponse({ ok: false, error: '当前 Chrome 版本不支持 userScripts.execute 实时试跑（需 Chrome 135+）' });
          return;
        }

        // 确保 bridge.js 和 runner-prelude.js 都已就绪
        await chrome.scripting.executeScript({ target: { tabId }, files: ['content/bridge.js'] });
        await usApi.execute({ target: { tabId }, world, js: [{ file: 'content/runner-prelude.js' }] });

        const testId = `t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const waitPromise = chrome.tabs.sendMessage(tabId, { type: 'mw-ext:wait_test', testId });

        const body = toFactoryBody(code);
        const testScript = [
          `(function () {`,
          `  try {`,
          `    var __mwDraft = (function () {`,
          body,
          `    })();`,
          `    if (typeof globalThis.__mwExtRunTest === 'function') {`,
          `      globalThis.__mwExtRunTest(${JSON.stringify(testId)}, __mwDraft, ${JSON.stringify(action ?? null)} || undefined, ${JSON.stringify(args)});`,
          `    }`,
          `  } catch (err) {`,
          `    window.postMessage({ channel: 'mindwire-ext/1', from: 'runner', type: 'test_result', testId: ${JSON.stringify(testId)}, ok: false, error: (err && err.message) || String(err) }, '*');`,
          `  }`,
          `})();`,
        ].join('\n');

        await usApi.execute({ target: { tabId }, world, js: [{ code: testScript }] });
        const result = await waitPromise;
        sendResponse(result);
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }

  return false;
});
