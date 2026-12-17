// Manifest V3 Service Worker：
// 1. 点击工具栏图标 / 页面悬浮球打开 Side Panel
// 2. 管理 chrome.userScripts 注册与更新（扩展重装/更新时自动从 chrome.storage 恢复）
// 3. 为已授权站点注册 content/bridge.js 桥接脚本
import { toFactoryBody, wrapSkillForUserScript } from '../shared/codegen.ts';
import { matchesAny } from '../shared/match.ts';
import { loadSkills } from '../shared/storage.ts';
import { frameErrors, mergeLiveSkills, mergeToolLists, type LiveSkill, type ToolList } from '../shared/tools.ts';
import type { ExtStatus, StoredSkill } from '../shared/types.ts';

const BRIDGE_SCRIPT_ID = 'mw-ext-bridge';
const PRELUDE_US_ID = 'mw-prelude-us';
const PRELUDE_MAIN_ID = 'mw-prelude-main';
/** 两个执行环境各用一份文件（内容相同），见 scripts/build.ts */
const PRELUDE_FILE = { USER_SCRIPT: 'content/runner-prelude.js', MAIN: 'content/runner-prelude-main.js' } as const;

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
    allFrames: true,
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
      js: [{ file: PRELUDE_FILE.USER_SCRIPT }],
      world: 'USER_SCRIPT',
      allFrames: true,
      runAt: 'document_start',
    });
  }
  if (mainMatches.length) {
    toRegister.push({
      id: PRELUDE_MAIN_ID,
      matches: mainMatches,
      js: [{ file: PRELUDE_FILE.MAIN }],
      world: 'MAIN',
      allFrames: true,
      runAt: 'document_start',
    });
  }

  for (const skill of skills) {
    toRegister.push({
      id: `mw-skill-${skill.id}`,
      matches: skill.matches,
      js: [{ code: wrapSkillForUserScript(skill) }],
      world: skill.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT',
      allFrames: true,
      runAt: 'document_idle',
    });
  }

  await chrome.userScripts.register(toRegister);
  return { available: true, registered: skills.length };
}

/** 立即向指定标签页（含所有已授权子 frame）注入 bridge.js 与匹配技能。 */
async function injectIntoTab(tabId: number, url: string): Promise<{ liveInjected: boolean }> {
  // 1. 确保 bridge.js 已在当前标签页及所有已授权子 frame 运行
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/bridge.js'] });
  } catch (err) {
    console.warn('[MindWire Extension] bridge executeScript failed:', err);
  }

  // 2. 若支持 chrome.userScripts.execute (Chrome 135+)，立即把匹配技能注入当前标签页，免刷新体验
  if (!isUserScriptsAvailable()) return { liveInjected: false };
  const usApi = chrome.userScripts as typeof chrome.userScripts & {
    execute?: (injection: { target: { tabId: number; frameIds?: number[] }; world?: 'USER_SCRIPT' | 'MAIN'; js: Array<{ file?: string; code?: string }> }) => Promise<unknown>;
  };
  if (typeof usApi.execute !== 'function') return { liveInjected: false };

  const frames = await listAuthorizedFrames(tabId, url);
  const allSkills = (await loadSkills()).filter((s) => s.enabled);

  for (const f of frames) {
    const matched = allSkills.filter((s) => matchesAny(f.href, s.matches));
    for (const world of ['USER_SCRIPT', 'MAIN'] as const) {
      try {
        await usApi.execute({ target: { tabId, frameIds: [f.frameId] }, world, js: [{ code: 'if (typeof globalThis.__mwExtClear === "function") globalThis.__mwExtClear();' }] });
      } catch { /* ignore */ }
      const group = matched.filter((s) => (s.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT') === world);
      if (!group.length) continue;
      try {
        await usApi.execute({ target: { tabId, frameIds: [f.frameId] }, world, js: [{ file: PRELUDE_FILE[world] }] });
        for (const skill of group) {
          try {
            await usApi.execute({ target: { tabId, frameIds: [f.frameId] }, world, js: [{ code: wrapSkillForUserScript(skill) }] });
          } catch (err) {
            console.warn(`[MindWire Extension] inject skill ${skill.id} failed:`, err);
          }
        }
      } catch (err) {
        console.warn(`[MindWire Extension] live userScripts.execute (${world}, frame ${f.frameId}) failed:`, err);
        return { liveInjected: false };
      }
    }
  }
  return { liveInjected: true };
}

type FrameInfo = { frameId: number; href: string; origin: string; isTop: boolean };

/** 无需 webNavigation 权限，直接用 executeScript 枚举当前标签页所有已授权可访问的 frame。 */
async function listAuthorizedFrames(tabId: number, fallbackUrl?: string): Promise<FrameInfo[]> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => ({ href: location.href, origin: location.origin, isTop: window === window.top }),
    });
    const out: FrameInfo[] = [];
    for (const r of results) {
      if (typeof r.frameId === 'number' && r.result && typeof r.result.href === 'string' && /^https?:\/\//.test(r.result.href)) {
        out.push({ frameId: r.frameId, href: r.result.href, origin: r.result.origin, isTop: !!r.result.isTop });
      }
    }
    if (out.length) return out.sort((a, b) => a.frameId - b.frameId);
  } catch { /* fallback */ }
  if (fallbackUrl && /^https?:\/\//.test(fallbackUrl)) {
    try { return [{ frameId: 0, href: fallbackUrl, origin: new URL(fallbackUrl).origin, isTop: true }]; } catch { /* ignore */ }
  }
  return [];
}

async function sendFrameMessage<T = Record<string, unknown>>(tabId: number, frameId: number, msg: Record<string, unknown>): Promise<T | null> {
  try {
    return await chrome.tabs.sendMessage(tabId, msg, { frameId }) as T;
  } catch {
    return null;
  }
}

/**
 * 当前标签页里真正加载了技能的 frame，顶层在前。
 * 没装技能的 frame 不会应答，所以只问顶层和 URL 命中已启用技能的子 frame，避免整页等它们超时。
 */
async function framesWithSkills(tabId: number, url?: string): Promise<Array<{ frameId: number; skills: LiveSkill[] }>> {
  const frames = await listAuthorizedFrames(tabId, url);
  const enabled = (await loadSkills()).filter((s) => s.enabled);
  const candidates = frames.filter((f) => f.frameId === 0 || enabled.some((s) => matchesAny(f.href, s.matches)));
  const described = await Promise.all(candidates.map(async ({ frameId }) => {
    const resp = await sendFrameMessage<{ ok?: boolean; skills?: LiveSkill[] }>(tabId, frameId, { type: 'mw-ext:describe' });
    return { frameId, skills: resp?.skills ?? [] };
  }));
  return described.filter((d) => d.skills.length);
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

/** 已取消的调用：取消可能发生在还没派发到 frame 的时候 */
const cancelledCalls = new Set<string>();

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

  if (msg.type === 'mw-ext:all_snapshot') {
    (async () => {
      try {
        const tabId = Number(msg.tabId);
        const url = typeof msg.url === 'string' ? msg.url : undefined;
        await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/bridge.js'] }).catch(() => {});
        const frames = await listAuthorizedFrames(tabId, url);
        const top = frames.find((f) => f.frameId === 0) ?? frames[0];
        if (!top) { sendResponse({ ok: false, error: '未找到可访问的页面帧' }); return; }
        const topResp = await sendFrameMessage<{ ok?: boolean; snapshot?: Record<string, any> }>(tabId, top.frameId, { type: 'mw-ext:snapshot' });
        if (!topResp?.ok || !topResp.snapshot) { sendResponse({ ok: false, error: '采集顶层页面快照失败' }); return; }
        const merged = topResp.snapshot;
        // 仅对真正跨域的已授权子 frame 做额外聚合（同源子 frame 已由顶层 collectRoots 穿透采集）
        const crossFrames = frames.filter((f) => f.frameId !== top.frameId && f.origin !== top.origin);
        for (const cf of crossFrames) {
          const sub = await sendFrameMessage<{ ok?: boolean; snapshot?: Record<string, any> }>(tabId, cf.frameId, { type: 'mw-ext:snapshot' });
          if (!sub?.ok || !sub.snapshot) continue;
          const s = sub.snapshot;
          merged.frames = [...(merged.frames ?? []), { selector: `cross-origin(${cf.origin})`, url: cf.href, title: s.title || '', crossOrigin: true }];
          const tag = `cross-origin:${cf.origin}`;
          merged.headings = [...(merged.headings ?? []), ...(s.headings ?? []).map((h: string) => `[${tag}] ${h}`)].slice(0, 32);
          merged.tables = [...(merged.tables ?? []), ...(s.tables ?? []).map((t: Record<string, unknown>) => ({ ...t, frame: tag }))].slice(0, 12);
          merged.forms = [...(merged.forms ?? []), ...(s.forms ?? []).map((fm: Record<string, unknown>) => ({ ...fm, frame: tag }))].slice(0, 12);
          merged.actions = [...(merged.actions ?? []), ...(s.actions ?? []).map((a: Record<string, unknown>) => ({ ...a, frame: tag }))].slice(0, 70);
        }
        sendResponse({ ok: true, snapshot: merged });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }

  if (msg.type === 'mw-ext:all_query_dom') {
    (async () => {
      try {
        const tabId = Number(msg.tabId);
        const url = typeof msg.url === 'string' ? msg.url : undefined;
        await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/bridge.js'] }).catch(() => {});
        const frames = await listAuthorizedFrames(tabId, url);
        const top = frames.find((f) => f.frameId === 0) ?? frames[0];
        const targets = top ? [top, ...frames.filter((f) => f.frameId !== top.frameId && f.origin !== top.origin)] : frames;
        const limit = Math.min(Math.max(1, Number(msg.limit) || 10), 25);
        let total = 0;
        const items: Record<string, unknown>[] = [];
        let answered = false, error = '';
        for (const f of targets) {
          const resp = await sendFrameMessage<{ ok?: boolean; error?: string; result?: { total?: number; items?: Record<string, unknown>[] } }>(
            tabId,
            f.frameId,
            { type: 'mw-ext:query_dom', selector: msg.selector, text: msg.text, limit },
          );
          if (!resp?.ok || !resp.result) { error ||= resp?.error ?? ''; continue; }
          answered = true;
          total += resp.result.total ?? 0;
          for (const it of resp.result.items ?? []) {
            if (items.length >= limit) break;
            items.push(f.frameId !== 0 ? { ...it, frame: `cross-origin:${f.origin}` } : it);
          }
        }
        // 选择器写错时要说出来，不能当成「命中 0 个」
        if (!answered && error) throw new Error(error);
        sendResponse({ ok: true, result: { total, shown: items.length, items } });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }

  if (msg.type === 'mw-ext:all_describe') {
    (async () => {
      try {
        const frames = await framesWithSkills(Number(msg.tabId), typeof msg.url === 'string' ? msg.url : undefined);
        sendResponse({ ok: true, skills: mergeLiveSkills(frames.map((f) => f.skills)) });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }

  if (msg.type === 'mw-ext:all_list_tools') {
    (async () => {
      try {
        const tabId = Number(msg.tabId);
        const frames = (await framesWithSkills(tabId, typeof msg.url === 'string' ? msg.url : undefined))
          .filter((f) => f.skills.some((s) => !s.error));
        const responses = await Promise.all(frames.map((f) =>
          sendFrameMessage<{ ok?: boolean; result?: ToolList }>(tabId, f.frameId, { type: 'mw-ext:list_tools', domain: msg.domain }),
        ));
        const lists = responses.flatMap((r) => r?.ok && r.result ? [r.result] : []);
        if (!lists.length) {
          sendResponse({ ok: false, error: '页面技能未响应（请确认已启用「允许用户脚本」并刷新页面）' });
          return;
        }
        sendResponse({ ok: true, result: mergeToolLists(lists) });
      } catch (err) {
        sendResponse({ ok: false, error: (err as Error).message });
      }
    })();
    return true;
  }

  if (msg.type === 'mw-ext:all_cancel') {
    const callId = String(msg.callId);
    cancelledCalls.add(callId);
    setTimeout(() => cancelledCalls.delete(callId), 60_000);
    // 不带 frameId 会发给该标签页的所有 frame，只有持有这次调用的会处理
    chrome.tabs.sendMessage(Number(msg.tabId), { type: 'mw-ext:cancel', callId }).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'mw-ext:all_invoke') {
    (async () => {
      try {
        const tabId = Number(msg.tabId);
        const callId = String(msg.callId || crypto.randomUUID());
        const tool = String(msg.tool ?? '');
        const actionName = String(msg.args?.action ?? '');
        const holders = (await framesWithSkills(tabId, typeof msg.url === 'string' ? msg.url : undefined)).flatMap((f) => {
          const skill = f.skills.find((s) => s.id === tool && !s.error);
          return skill ? [{ frameId: f.frameId, action: skill.actions.find((a) => a.name === actionName) }] : [];
        });
        // 逐个 frame 调用，成功就停：同一技能可能同时加载在顶层和子 frame，并发会让动作执行多次。
        // 只有读取动作失败才换下一个 frame，其他动作失败时可能已经生效，不能换地方重做。
        const failures: Array<{ frameId: number; error: string }> = [];
        for (const { frameId, action } of holders) {
          if (cancelledCalls.has(callId)) { sendResponse({ ok: false, error: '已取消' }); return; }
          const resp = await sendFrameMessage<{ ok?: boolean; result?: unknown; error?: string; timedOut?: boolean }>(
            tabId, frameId, { type: 'mw-ext:invoke', callId, tool, args: msg.args, approved: !!msg.approved },
          );
          if (resp?.ok) { sendResponse(resp); return; }
          failures.push({ frameId, error: resp?.error || '页面在执行过程中刷新或跳转了，没有拿到结果。如果是写入操作，先核实是否已生效，不要直接重试' });
          if (resp?.timedOut || (action && action.sideEffect !== 'none')) break;
        }
        sendResponse({ ok: false, error: frameErrors(failures) || `技能 ${tool} 没有加载到当前页面，请刷新页面后重试` });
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
        await usApi.execute({ target: { tabId }, world, js: [{ file: PRELUDE_FILE[world] }] });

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
