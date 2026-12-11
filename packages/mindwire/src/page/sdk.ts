// MindWire page SDK：业务页加载一个脚本、调一次 init，就完成整套接入：
//   1. 挂 mindwire/1 协议，把技能暴露给智能体；
//   2. 注入悬浮按钮 + 面板，面板里是智能体（默认就是 page-sdk.js 所在的那个 MindWire）；
//   3. 跳转类 action 先回执再跳、跳转后面板自动展开并续跑，写操作审批回到面板里。
//
//   <script src="https://agents.example.com/mindwire/page-sdk.js"></script>
//   <script>MindWire.init({ bizId: 'tickets', skills: [...] })</script>
//
// 技能有两种写法都收（见 core/skills.ts），已有页面 SDK 的技能定义通常可以原样传进来。
import { exposePage, type ExposedPage } from './expose.ts';
import { composeMessage, createPanel, type Panel, type PanelOptions } from './panel.ts';
import type { DomainDefinition, SkillDefinition, SkillSummary, WriteLimit } from '../core/skills.ts';
import { cleanScenes, cleanTheme, type Scene, type ScenePlacement, type Theme } from '../core/theme.ts';
import type { AgentState, Executor, PageInfo } from '../core/wire.ts';
import { explicitLang, setLang, type Lang } from '../core/i18n.ts';

export type InitOptions = {
  /** 业务标识，如 tickets、crm */
  bizId: string;
  skills?: SkillDefinition[];
  domains?: DomainDefinition[];
  /** 技能由别的运行时持有时（扩展、另一个 iframe），给结构化的执行器；和 skills 二选一。 */
  executor?: Executor;
  /** 写操作频率上限：{ max, windowMs }，默认 1 分钟 10 次；false 关闭。本页内计数，智能体改不了。 */
  writeLimit?: WriteLimit;
  /**
   * 页面状态快照，智能体每轮开始时拉一次附给模型（模型看得到、用户界面上不显示）。
   * 放「现在在哪、对着什么」：当前路由、选中的记录、筛选条件、表单是否有未保存的修改。要短，别放整张表。
   */
  state?: () => unknown;
  /** 智能体地址。默认是 page-sdk.js 所在目录，例如 https://host/mindwire/。 */
  agentUrl?: string;
  /** 用哪个智能体（MindWire 部署里的 profile id），作为 ?agent= 传给智能体。默认取脚本的 data-agent。 */
  agent?: string;
  /** 允许调用本页技能的智能体 origin，默认只有 agentUrl 的 origin。 */
  allowOrigins?: string[];
  pageKind?: string;
  displayName?: string;
  /** 按页绑定会话（事项 key、文档 id）。不传就按标签页接续会话。 */
  pageId?: string;
  /** 浮层设置；false 表示不挂浮层，只挂协议（由业务自己嵌智能体，或智能体用 iframe / 弹窗打开本页）。 */
  panel?: PanelOptions | false;
  /** 主题：配色、圆角、字体、悬浮按钮、追加 CSS，让面板贴合业务风格。之后可用 setTheme 换。 */
  theme?: Theme;
  /** 场景胶囊：常用问题，点了填进输入框（send: true 直接发送）。之后可用 setScenes 换。 */
  scenes?: Scene[];
  /** 胶囊显示在哪，默认 panel：面板里；page：面板收起时悬浮按钮旁；both：两处 */
  scenePlacement?: ScenePlacement;
  log?: (line: string) => void;
  /** 界面语言（面板跟着用）。默认跟随浏览器；本页地址带 ?lang= 时也会传给面板。 */
  lang?: Lang;
};

export type MindWirePage = {
  readonly info: PageInfo;
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  /** 展开面板，等智能体就绪后填进输入框（不发送）。返回是否在超时前就绪。 */
  fillInput(text: string, options?: { timeoutMs?: number }): Promise<boolean>;
  /** 展开面板并发送；智能体正在运行时只填不发。 */
  sendInput(text: string, options?: { timeoutMs?: number }): Promise<boolean>;
  /** SPA 换页。pageId 变了会换会话（重载面板）。 */
  setContext(context: { bizId?: string; pageId?: string | null; pageKind?: string; displayName?: string }): void;
  /** 换主题（整套替换）。 */
  setTheme(theme: Theme): void;
  /** 换场景胶囊（整套替换，传空数组清掉）；placement 不传沿用上次。 */
  setScenes(scenes: Scene[], options?: { placement?: ScenePlacement }): void;
  /** 追加技能（模块、路由各自登记），返回注销函数；下一轮对话起生效。也可以不拿句柄，直接用 MindWire.addSkills。 */
  addSkills(skills: SkillDefinition | SkillDefinition[], options?: { owner?: string }): () => void;
  /** 按 skill id 注销。 */
  removeSkills(ids: string | string[]): void;
  /** 调试：当前登记的技能、登记者、可用性。 */
  skills(): SkillSummary[];
  /** 智能体运行状态（悬浮按钮表情用的同一份）。 */
  onState(listener: (state: AgentState) => void): () => void;
  destroy(): void;
};

type ParsedUrl = { href: string; origin: string; protocol: string };

/** 宿主页可能覆盖全局 window.URL（如改成字符串），非构造器时用 <a> 兜底解析。 */
function parseUrl(input: string, base?: string): ParsedUrl {
  if (typeof URL === 'function') {
    try {
      const parsed = base ? new URL(input, base) : new URL(input);
      return { href: parsed.href, origin: parsed.origin, protocol: parsed.protocol };
    } catch (error) {
      // 原生 URL 抛 SyntaxError/TypeError（非法地址）直接透出；非构造器异常再走 DOM 兜底
      if (typeof document === 'undefined' || !/is not a constructor/i.test(String(error))) throw error;
    }
  }
  if (typeof document !== 'undefined') {
    const a = document.createElement('a');
    a.href = input;
    const protocol = a.protocol || '';
    const origin = a.origin && a.origin !== 'null' ? a.origin : (protocol && a.host ? `${protocol}//${a.host}` : '');
    return { href: a.href, origin, protocol };
  }
  throw new Error(`MindWire.init：无法解析地址 ${input}`);
}

function setQueryParams(href: string, params: Record<string, string>): string {
  const entries = Object.entries(params).filter(([, v]) => Boolean(v));
  if (!entries.length) return href;
  if (typeof URL === 'function') {
    try {
      const url = new URL(href);
      for (const [k, v] of entries) url.searchParams.set(k, v);
      return url.href;
    } catch { /* fall through to string manipulation */ }
  }
  const hashIndex = href.indexOf('#');
  const beforeHash = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const hash = hashIndex >= 0 ? href.slice(hashIndex) : '';
  const queryIndex = beforeHash.indexOf('?');
  const base = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const rawQuery = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : '';
  const pairs = rawQuery ? rawQuery.split('&').filter(Boolean) : [];
  for (const [k, v] of entries) {
    const encodedKey = encodeURIComponent(k);
    const encoded = `${encodedKey}=${encodeURIComponent(v)}`;
    const idx = pairs.findIndex((p) => p === encodedKey || p.startsWith(`${encodedKey}=`));
    if (idx >= 0) pairs[idx] = encoded;
    else pairs.push(encoded);
  }
  return `${base}${pairs.length ? `?${pairs.join('&')}` : ''}${hash}`;
}

/** 加载本脚本时记下自己的地址：智能体默认就在同一个目录。 */
const script = typeof document !== 'undefined' ? document.currentScript as HTMLScriptElement | null : null;
const scriptBase = (() => {
  if (!script?.src) return '';
  try { return parseUrl('./', script.src).href; } catch { return script.src.replace(/[^/]*$/, ''); }
})();
const scriptAgent = script?.dataset.agent || '';

/** 一个页面只挂一份（含浮层）：登记在 window 上，页面里有两份 page-sdk.js / 两个包时也只挂一次。destroy() 后才能重新 init。 */
const MOUNTED = Symbol.for('mindwire/1.page');
type MountedHost = { [MOUNTED]?: MindWirePage };
const host = (): MountedHost => window as unknown as MountedHost;

export function init(options: InitOptions): MindWirePage {
  if (!options?.bizId || typeof options.bizId !== 'string') throw new Error('MindWire.init：缺少 bizId');
  const existing = host()[MOUNTED];
  if (existing) {
    console.info(`[mindwire] 本页已经初始化过（bizId=${existing.info.bizId}），返回已有实例`
      + (options.bizId !== existing.info.bizId ? `；要换成 bizId=${options.bizId}，用 setContext({ bizId }) 或先 destroy()` : '')
      + (options.skills?.length ? '；这次传入的 skills 不生效，要追加技能用 addSkills' : ''));
    return existing;
  }
  if (options.lang) setLang(options.lang);
  const agentUrl = parseUrl(options.agentUrl || scriptBase || location.href, location.href);
  if (!/^https?:$/.test(agentUrl.protocol)) throw new Error(`MindWire.init：agentUrl 须是 http(s) 地址：${agentUrl.href}`);
  const agent = options.agent ?? scriptAgent;
  const allowOrigins = options.allowOrigins?.length ? options.allowOrigins : [agentUrl.origin];

  let pageId = options.pageId || '';
  const src = () => {
    const params: Record<string, string> = {};
    if (agent) params.agent = agent;
    const language = options.lang ?? explicitLang();
    if (language) params.lang = language;
    return setQueryParams(agentUrl.href, params);
  };

  let panel: Panel | null = null;
  const listeners: Array<(state: AgentState) => void> = [];
  const wire: ExposedPage = exposePage({
    bizId: options.bizId, pageKind: options.pageKind, displayName: options.displayName, pageId,
    allowOrigins, domains: options.domains, log: options.log,
    ...(options.state ? { state: options.state } : {}),
    ...(options.writeLimit !== undefined ? { writeLimit: options.writeLimit } : {}),
    ...(options.executor ? { executor: options.executor } : { skills: options.skills ?? [] }),
    shell: options.panel !== false,
    framePeers: () => [panel?.frame()?.contentWindow],
    // 跳转前收起面板（程序性，不改开合状态）：新页面会自动重新展开
    onAfterReply: (result) => { if (result.collapsePanel ?? !!result.afterReply) panel?.collapse(); },
  });
  // 主题、胶囊：面板里那份随 PageInfo 通告给智能体；悬浮按钮、页面上的胶囊由外壳自己画
  let theme = cleanTheme(options.theme);
  let scenes = cleanScenes(options.scenes);
  let placement: ScenePlacement = options.scenePlacement ?? 'panel';
  const inPanel = () => placement !== 'page', onPage = () => placement !== 'panel';
  const paintShell = () => {
    panel?.setTheme(theme);
    panel?.setScenes(onPage() ? scenes : [], (scene) => void compose(scene.prompt, scene.send === true));
  };
  if (Object.keys(theme).length || scenes.length) wire.update({ theme, scenes: inPanel() ? scenes : [] });

  if (options.panel !== false) {
    const start = () => { panel = createPanel(options.bizId, src, agentUrl.origin, options.panel || {}); paintShell(); };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
  }
  const onState = (event: MessageEvent) => {
    const frame = panel?.frame();
    const data = event.data as { mw?: string; type?: string; state?: AgentState } | null;
    if (!frame || event.source !== frame.contentWindow || event.origin !== agentUrl.origin || data?.type !== 'state' || !data.state) return;
    for (const l of [...listeners]) l(data.state);
  };
  window.addEventListener('message', onState);

  const compose = async (text: string, send: boolean, timeoutMs?: number) => {
    if (!panel) return false;
    panel.open();
    const ready = await panel.whenReady(timeoutMs);
    if (!ready) console.warn('[mindwire] 等待智能体就绪超时，仍尝试填入输入框');
    panel.post(composeMessage(text, send));
    return ready;
  };

  const mounted: MindWirePage = {
    get info() { return wire.info; },
    open: () => panel?.open(),
    close: () => panel?.close(),
    toggle: () => panel?.toggle(),
    isOpen: () => panel?.isOpen() ?? false,
    fillInput: (text, o) => compose(text, false, o?.timeoutMs),
    sendInput: (text, o) => compose(text, true, o?.timeoutMs),
    setContext(context) {
      const nextPageId = context.pageId === undefined ? pageId : context.pageId || '';
      wire.update({
        ...(context.bizId ? { bizId: context.bizId } : {}),
        ...(context.pageKind !== undefined ? { pageKind: context.pageKind } : {}),
        ...(context.displayName !== undefined ? { displayName: context.displayName } : {}),
        pageId: nextPageId,
      });
      // 换页即换会话：智能体启动时按 pageId 找会话，最简单可靠的做法是重载面板
      if (nextPageId !== pageId) { pageId = nextPageId; panel?.reload(); }
    },
    setTheme(next) {
      theme = cleanTheme(next);
      wire.update({ theme });
      paintShell();
    },
    setScenes(next, o) {
      scenes = cleanScenes(next);
      if (o?.placement) placement = o.placement;
      wire.update({ scenes: inPanel() ? scenes : [] });
      paintShell();
    },
    addSkills: (skills, addOptions) => wire.addSkills(skills, addOptions),
    skills: () => wire.skills(),
    removeSkills: (ids) => wire.removeSkills(ids),
    onState(listener) {
      if (!listeners.includes(listener)) listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    destroy() { window.removeEventListener('message', onState); wire.stop(); panel?.destroy(); panel = null; if (host()[MOUNTED] === mounted) delete host()[MOUNTED]; },
  };
  host()[MOUNTED] = mounted;
  return mounted;
}
