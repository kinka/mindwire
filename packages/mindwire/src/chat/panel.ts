// 通用对话面板：接在 AgentRuntime 上的那一半界面。实时事件和恢复历史共用同一套渲染，接着聊的会话看起来和当时一样。
// 宿主（mindshare 的演示助手、MindWire 控制台……）只提供自己领域的东西：
// - 设置里多出来的几段（sections）、首次引导里多出来的几项；
// - 发消息前把文本加工成完整 user 消息（附图、隐藏上下文）：beforeSend；用户气泡下的附注：userExtras；
// - 工具卡的说明（toolSummary / toolLabels）和恢复历史时工具结果的附加卡片（renderToolResult）；
// - 插槽：标题栏按钮（actions）、对话上方的区块（top）、输入框上方（bar、composeTop）、发送按钮左边（tools）。
// 撤销本轮修改之类的宿主状态，自己监听 runtime.on('run_start' / 'run_end' / 'session')。
import type { AgentEvent, AgentMessage } from '@earendil-works/pi-agent-core';
import { userText } from '../agent/context.ts';
import { LENGTH_NOTICE, LENGTH_STOP } from '../agent/limits.ts';
import { explainFailure, type Settings } from '../agent/model.ts';
import { lastOffers, OFFER_TOOL, offersOf, type Offer } from '../agent/offers.ts';
import type { AgentRuntime, Loaded, RunResult, RuntimeEvent } from '../agent/runtime.ts';
import type { Session, SessionSummary } from '../agent/store.ts';
import { tokenDecls, type Scene, type Theme } from '../core/theme.ts';
import type { ConfirmSpec } from '../core/wire.ts';
import { MARK_SVG } from '../core/brand.ts';
import { t } from '../core/i18n.ts';
import { h } from './dom.ts';
import { draggableLauncher, floating, type FloatOptions } from './float.ts';
import { ICONS, type IconName } from './icons.ts';
import { renderMeter, tokens, type MeterNotes } from './meter.ts';
import { rich } from './rich.ts';
import { SettingsUI, type SettingsUIOptions } from './settings.ts';
import { injectStyle } from './style.ts';

/** send：点了直接发送；否则填进输入框 */
export type Example = { label: string; text: string; send?: boolean };

export type ChatPanelOptions<S extends Settings> = {
  runtime: AgentRuntime<S>;
  settings: SettingsUIOptions<S>;
  /** 标题栏 */
  title?: string;
  eyebrow?: string;
  /** 标题前的 MindWire 标记，默认显示 */
  brand?: boolean;
  /**
   * fill：铺满 container（独立页面、iframe 里的面板）；
   * float：固定在页面上，可停靠到左右两侧或悬浮拖动，收起后留一个启动按钮。
   */
  layout?: { mode: 'fill' } | ({ mode: 'float'; launcher?: string; onOpen?: (open: boolean) => void } & FloatOptions);
  /** 挂到哪，默认 document.body */
  container?: HTMLElement;
  /** auto 跟随系统深色；light 固定浅色（宿主自己定配色时） */
  colorScheme?: 'auto' | 'light';
  /** 空对话时的说明和示例（点了填进输入框） */
  empty?: string;
  examples?: Example[];
  examplesHint?: string;
  placeholder?: string;
  busyPlaceholder?: string;
  /** 工具在等待提示里叫什么（「正在<label>」） */
  toolLabels?: Record<string, string>;
  /** 工具卡标题；返回空用默认的「名字 参数」 */
  toolSummary?(name: string, args: any): string | undefined;
  /** 恢复历史时，工具结果后面追加的卡片（例如生成的图片）；实时运行时由工具自己调 panel.append */
  renderToolResult?(result: any, call: any): Node | null | undefined;
  /** 用户气泡下的附注（附带了哪些上下文）；附图缩略图默认会画 */
  userExtras?(message: any): Node[];
  /**
   * 发送前把输入加工成完整的 user 消息（附图、隐藏上下文……）。
   * 返回 false 表示不发（宿主自己提示了原因）；返回 undefined 用纯文本。
   */
  beforeSend?(text: string): Promise<AgentMessage | false | undefined> | AgentMessage | false | undefined;
  /** 输入框为空时，还有没有别的可发（附件） */
  hasDraft?(): boolean;
  /** 用量条；false 不显示 */
  meter?: MeterNotes | false;
  /** 历史抽屉里的一句说明 */
  historyNote?: string;
  /** 给了就在历史抽屉里显示「清空全部」 */
  clearHistory?(): Promise<void>;
  /** 提示；默认在对话里显示一行 */
  notice?(text: string, error?: boolean): void;
  /** 二次确认；默认 window.confirm */
  confirm?(text: string): boolean | Promise<boolean>;
  /** 新对话时空态上方的一句话 */
  freshLead?: string;
  compactConfirm?: string;
  compactHint?: string;
  /** 打开被打断的会话时，是否自动续跑（例如等业务页重新上线）；默认不自动 */
  autoResume?(loaded: Loaded): Promise<boolean>;
};

const DEFAULT_LABELS: Record<string, string> = { offer_next: t('提议下一步', 'Suggesting next steps'), page_list: t('查看在线页面', 'Listing open pages'), page_call: t('调用页面技能', 'Calling a page skill') };
/** 工具参数的可读写法：一行一个，字符串里的换行照原样显示。没有参数返回空串。 */
const argsText = (args: any): string => {
  if (!args || typeof args !== 'object' || !Object.keys(args).length) return '';
  return Object.entries(args).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}`).join('\n');
};
const clip = (s: string, n = 4000) => s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s;
const resultText = (result: any) => (result?.content ?? []).map((c: any) => c.type === 'text' ? c.text : c.type === 'image' ? '[image]' : '').join('\n');
const imagesOf = (content: unknown): string[] => Array.isArray(content)
  ? content.filter((c) => c?.type === 'image' && typeof c.data === 'string').map((c) => `data:${c.thumb || c.reference ? 'image/jpeg' : c.mimeType};base64,${c.thumb ?? c.data}`)
  : [];
const clock = (time: number) => {
  const d = new Date(time), now = new Date(), hm = d.toTimeString().slice(0, 5);
  return d.toDateString() === now.toDateString() ? hm : t(`${d.getMonth() + 1}月${d.getDate()}日 ${hm}`, `${d.toLocaleDateString('en', { month: 'short', day: 'numeric' })} ${hm}`);
};

export class ChatPanel<S extends Settings = Settings> {
  readonly root: HTMLElement;
  readonly log: HTMLElement;
  readonly input: HTMLTextAreaElement;
  readonly settingsUI: SettingsUI<S>;
  /** 宿主可以往里放东西的位置 */
  readonly slots: { actions: HTMLElement; top: HTMLElement; bar: HTMLElement; composeTop: HTMLElement; tools: HTMLElement };
  readonly runtime: AgentRuntime<S>;
  private o: ChatPanelOptions<S>;
  private sync: HTMLElement;
  private status: HTMLElement;
  private send$: HTMLButtonElement;
  private stop$: HTMLButtonElement;
  private compact$: HTMLButtonElement;
  private history: HTMLElement;
  private historyList: HTMLElement;
  private historyToggle: HTMLButtonElement;
  private meter$: HTMLElement;
  private resume: { bar: HTMLElement; note: HTMLElement; button: HTMLButtonElement };
  private launcher?: HTMLButtonElement;
  private view?: ReturnType<typeof floating>;
  private bubble: HTMLElement | null = null;
  private thinking: HTMLElement | null = null;
  private toolCards = new Map<string, HTMLElement>();
  private running = new Set<string>();
  private loading = false;
  private stopping = false;
  private labels: Record<string, string>;
  // 等待指示：首个 token 前、思考折叠时、工具参数还在流、工具很慢……底部一个指示全包了
  private pending: HTMLElement;
  private waitSince = 0;
  private waitLabel = '';
  private waitTimer: ReturnType<typeof setInterval> | undefined;
  // 跟随输出：读者在底部时新内容才把视图带到底；往上翻就停下，浮出一个「回到最新」
  private follow = true;
  private unseen = false;
  private lastTop = 0;
  private jump: HTMLButtonElement;
  private scenes$: HTMLElement;

  constructor(options: ChatPanelOptions<S>) {
    injectStyle();
    this.o = options;
    this.runtime = options.runtime;
    this.labels = { ...DEFAULT_LABELS, ...options.toolLabels };
    const float = options.layout?.mode === 'float' ? options.layout : null;

    // ---------- 骨架 ----------
    // 提示用 data-tip（样式化的气泡，见 style.ts），第一行同时作无障碍名称
    const icon = (name: IconName, tip: string) => h('button', { type: 'button', class: 'mw-icon', innerHTML: ICONS[name], 'data-tip': tip, 'aria-label': tip.split('\n')[0] });
    this.historyToggle = icon('history', t('历史对话', 'History')); this.historyToggle.setAttribute('aria-expanded', 'false');
    this.compact$ = icon('compact', t('整理上下文\n调用当前模型整理摘要，另存为新会话，原会话保留', 'Compact context\nSummarize with the current model into a new conversation; the original is kept'));
    const fresh = icon('compose', t('新对话', 'New conversation'));
    const gear = icon('settings', t('模型设置', 'Model settings'));
    const actions = h('span', { class: 'mw-actions-slot' });
    const dock = float ? icon('dockRight', t('停靠', 'Dock')) : null;
    const close = float ? icon('minimize', t('收起', 'Minimize')) : null;
    this.sync = h('p', { class: 'mw-sync' });
    const brand = options.brand === false ? [] : [h('span', { class: 'mw-mark', innerHTML: MARK_SVG })];
    const head = h('div', { class: 'mw-head' },
      h('div', { class: 'mw-head-title' }, ...(options.eyebrow ? [h('p', { class: 'mw-eyebrow', textContent: options.eyebrow })] : []),
        h('h2', {}, ...brand, h('span', { textContent: options.title ?? 'MindWire' })), this.sync),
      h('div', { class: 'mw-head-actions' }, actions, this.historyToggle, this.compact$, fresh, gear, ...(dock ? [dock] : []), ...(close ? [close] : [])));

    this.historyList = h('ul');
    const historyNew = h('button', { type: 'button', class: 'mw-btn mw-small', textContent: t('新对话', 'New') });
    const clearAll = options.clearHistory ? h('button', { type: 'button', class: 'mw-btn mw-small mw-quiet', textContent: t('清空全部', 'Clear all') }) : null;
    this.history = h('div', { class: 'mw-history', hidden: true },
      h('div', { class: 'mw-row' }, h('span', { class: 'mw-label', textContent: options.historyNote ?? t('历史对话', 'History') }), ...(clearAll ? [clearAll] : []), historyNew),
      this.historyList);

    this.settingsUI = new SettingsUI<S>({ ...options.settings, onApply: (s) => { options.settings.onApply?.(s); this.paintMeter(); } });

    const top = h('div', { class: 'mw-top' });
    this.log = h('div', { class: 'mw-log', 'aria-live': 'polite' });
    const resumeNote = h('span');
    const resumeButton = h('button', { type: 'button', class: 'mw-btn mw-primary mw-small', textContent: t('继续', 'Continue') });
    this.resume = { bar: h('div', { class: 'mw-resume', hidden: true }, resumeNote, resumeButton), note: resumeNote, button: resumeButton };
    const bar = h('div', { class: 'mw-bar' });

    this.meter$ = h('div', { class: 'mw-meter', tabIndex: 0, hidden: true });
    const composeTop = h('div', { class: 'mw-compose-top' });
    this.input = h('textarea', { rows: 3, placeholder: this.placeholder(false) });
    const tools = h('span', { class: 'mw-tools' });
    this.status = h('span', { class: 'mw-status' });
    this.stop$ = h('button', { type: 'button', class: 'mw-btn', textContent: t('停止', 'Stop'), hidden: true });
    this.send$ = h('button', { type: 'submit', class: 'mw-btn mw-primary', textContent: t('发送', 'Send') });
    this.jump = h('button', { type: 'button', class: 'mw-jump', title: t('回到最新', 'Jump to latest'), hidden: true }, h('span', { class: 'mw-dots' }, h('i'), h('i'), h('i')), h('span'));
    this.scenes$ = h('div', { class: 'mw-scenes', role: 'toolbar', 'aria-label': t('常用场景', 'Suggestions') });
    const compose = h('form', { class: 'mw-compose' }, this.jump, this.scenes$, composeTop, this.meter$, this.input,
      h('div', { class: 'mw-row' }, tools, this.status, this.stop$, this.send$));
    this.pending = h('div', { class: 'mw-pending', role: 'status' }, h('span', { class: 'mw-dots' }, h('i'), h('i'), h('i')), h('span'));

    this.root = h(float ? 'aside' : 'section', { class: 'mw-panel' + (float ? '' : ' mw-fill') + (options.colorScheme === 'light' ? '' : ' mw-auto') },
      head, this.history, this.settingsUI.guide, this.settingsUI.form, top, this.log, this.resume.bar, bar, compose);
    this.root.setAttribute('aria-label', options.title ?? t('智能体', 'Agent'));
    this.slots = { actions, top, bar, composeTop, tools };
    (options.container ?? document.body).append(this.root);

    // ---------- 悬浮 / 停靠 ----------
    if (float) {
      this.launcher = h('button', { type: 'button', class: 'mw-launcher' + (options.colorScheme === 'light' ? '' : ' mw-auto'), title: t('打开', 'Open') },
        ...(float.launcher ? [float.launcher] : [h('span', { class: 'mw-mark', innerHTML: MARK_SVG }), t('智能体', 'Agent')]));
      document.body.append(this.launcher);
      const launcherDrag = draggableLauncher(this.launcher, () => this.open(true), float.key ? `${float.key}.launcher` : undefined);
      this.view = floating(this.root, head, ({ open, docked, x, w }) => {
        this.launcher!.hidden = open;
        if (!open) launcherDrag.place();
        const side = x + w / 2 < innerWidth / 2 ? 'left' : 'right';
        dock!.innerHTML = ICONS[docked ? 'float' : side === 'left' ? 'dockLeft' : 'dockRight'];
        const tip = docked ? t('改为悬浮\n也可以直接拖动标题栏', 'Undock\nOr just drag the title bar') : t(`停靠到${side === 'left' ? '左' : '右'}侧\n也可以把面板拖到屏幕边缘`, `Dock to the ${side}\nOr drag the panel to the screen edge`);
        dock!.dataset.tip = tip; dock!.setAttribute('aria-label', tip.split('\n')[0]!);
        float.onOpen?.(open);
      }, float);
      close!.onclick = () => this.open(false);
      dock!.onclick = () => this.view!.dock(this.view!.layout.docked ? false : this.view!.nearest());
    }

    // ---------- 交互 ----------
    this.historyToggle.onclick = () => this.toggleHistory();
    historyNew.onclick = fresh.onclick = () => void this.fresh();
    if (clearAll) clearAll.onclick = async () => {
      if (this.guard() || !await this.ask(t('清空本浏览器里保存的全部会话？无法恢复。', 'Delete all conversations saved in this browser? This cannot be undone.'))) return;
      try { await options.clearHistory!(); this.runtime.fresh(); this.toggleHistory(false); }
      catch (e) { this.notice(t(`清空失败：${(e as Error).message}`, `Could not clear: ${(e as Error).message}`), true); }
    };
    gear.onclick = () => this.settingsUI.toggle();
    this.compact$.onclick = () => void this.compact();
    this.stop$.onclick = () => { this.stopping = true; this.runtime.abort(); };
    resumeButton.onclick = () => {
      if (this.guard() || !this.ready()) return;
      this.resume.bar.hidden = true; this.wait(t('正在继续', 'Continuing')); void this.runtime.continue();
    };
    compose.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = this.input.value.trim();
      if (text === '/compact') { if (await this.compact() && this.input.value.trim() === '/compact') this.input.value = ''; return; }
      if (!text && !options.hasDraft?.()) return;
      if (await this.send(text) && this.input.value.trim() === text) this.input.value = '';
    });
    // 宿主的按键处理（@ 补全菜单等）用 capture 注册、preventDefault 即可先拿到回车
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !e.defaultPrevented) { e.preventDefault(); compose.requestSubmit(); }
    });
    this.log.addEventListener('scroll', () => {
      // 我们自己滚只会往下；往上是读者在翻。回到底部附近就恢复跟随
      const top = this.log.scrollTop;
      if (top < this.lastTop - 4) this.follow = false;
      if (this.log.scrollHeight - top - this.log.clientHeight < 40) { this.follow = true; this.unseen = false; }
      this.lastTop = top; this.paintJump();
    }, { passive: true });
    this.jump.onclick = () => this.scroll(true);

    this.runtime.subscribe((event) => this.onAgent(event));
    this.runtime.on((event) => this.onRuntime(event));
    this.log.append(this.emptyState());
    if (this.settingsUI.problems().length) this.settingsUI.openGuide();
  }

  // ---------- 对外 ----------

  /** 打开 / 收起（float 模式）。 */
  open(on: boolean) { this.view?.open(on); if (on) this.input.focus(); }
  get isOpen() { return this.view ? this.view.layout.open : true; }

  /** 往对话里追加一块（工具实时产出的卡片等），跟随滚动。 */
  append(node: Node) {
    if (this.pending.isConnected) this.log.insertBefore(node, this.pending); else this.log.append(node);
    this.scroll();
  }

  /** 提示一句话：宿主有自己的提示条就用它，否则显示在对话里。 */
  notice(text: string, error = false) {
    if (this.o.notice) return this.o.notice(text, error);
    this.append(h('p', { class: error ? 'mw-error' : 'mw-hint', role: 'status', textContent: text }));
  }

  /** 填入输入框；send 为真且空闲时直接发送。 */
  compose(text: string, send = false) {
    this.input.value = text; this.input.focus();
    const blank = /【[^】]*】/.exec(text); // 有【待填内容】就选中它，直接输入即可替换
    this.input.setSelectionRange(blank?.index ?? text.length, blank ? blank.index + blank[0].length : text.length);
    if (send && !this.runtime.busy) void this.send(text).then((ok) => { if (ok && this.input.value === text) this.input.value = ''; });
  }

  /**
   * 主题（宿主的业务风格）：token 写成 --mw-* 变量，深色 token 跟着配色方案走，再追加宿主的 CSS。
   * 传进来之前须已校验（cleanTheme）。整套替换，传 {} 恢复默认。
   */
  setTheme(theme: Theme) {
    const doc = this.root.ownerDocument;
    let style = doc.getElementById('mw-theme') as HTMLStyleElement | null;
    if (!style) { style = doc.createElement('style'); style.id = 'mw-theme'; doc.head.append(style); }
    const scheme = theme.colorScheme ?? (this.o.colorScheme === 'light' ? 'light' : 'auto');
    for (const el of [this.root, this.launcher]) {
      el?.classList.toggle('mw-auto', scheme === 'auto');
      el?.classList.toggle('mw-dark', scheme === 'dark');
    }
    const sel = '.mw-panel,.mw-launcher';
    const dark = tokenDecls(theme.dark);
    style.textContent = [
      theme.tokens ? `${sel}{${tokenDecls(theme.tokens)}}` : '',
      dark && scheme === 'auto' ? `@media (prefers-color-scheme:dark){.mw-panel.mw-auto,.mw-launcher.mw-auto{${dark}}}` : '',
      dark && scheme === 'dark' ? `${sel}{${dark}}` : '',
      theme.css ?? '',
    ].join('\n');
  }

  /** 场景胶囊：输入框上方一排，点了填入（send 为真直接发送）。传空数组清掉。 */
  setScenes(scenes: Scene[]) {
    this.scenes$.replaceChildren(...scenes.map((scene) => {
      const button = h('button', { type: 'button', class: 'mw-chip', textContent: scene.label, title: scene.title ?? scene.prompt });
      button.onclick = () => this.pick(scene.prompt, scene.send);
      return button;
    }));
  }

  private pick(text: string, send = false) {
    if (!send) { this.compose(text); return; }
    if (!this.guard()) void this.send(text);
  }

  /** 换空对话时的说明和示例（例如页面换了、技能变了）；正显示着空态就立刻重画。 */
  setEmpty(empty: { text?: string; examples?: Example[]; hint?: string }) {
    this.o.empty = empty.text; this.o.examples = empty.examples; this.o.examplesHint = empty.hint;
    this.log.querySelector('.mw-empty')?.replaceWith(this.emptyState());
  }

  /** 正在运行、整理或载入：提示一句并返回 true。 */
  guard(): boolean {
    if (!this.loading && !this.runtime.busy) return false;
    this.notice(this.runtime.compactingNow || this.loading ? t('正在整理或载入对话，请稍候。', 'Compacting or loading the conversation, one moment.') : t('智能体正在运行，请先停止或等待本轮结束。', 'The agent is running. Stop it or wait for this turn to finish.'), true);
    return true;
  }

  /** 模型能用就返回 true，否则打开引导。 */
  ready(): boolean {
    const issues = this.settingsUI.problems();
    if (!issues.length) return true;
    this.settingsUI.openGuide(issues.join('；'));
    return false;
  }

  /** 发一条消息：空闲时开一轮，运行中作为补充插进下一步。返回是否发出（发出了调用方清空输入框）。hidden 是只给模型看的 <xxx-context> 段。 */
  async send(text: string, hidden?: string): Promise<boolean> {
    if (this.loading || this.runtime.compactingNow) { this.notice(t('正在整理或载入对话，请稍候。', 'Compacting or loading the conversation, one moment.'), true); return false; }
    if (!this.ready()) return false;
    if (this.runtime.busy && !this.runtime.streaming) { this.notice(t('智能体正在准备这一轮，请稍候再补充。', 'The agent is preparing this turn; add more in a moment.'), true); return false; }
    const built = await this.o.beforeSend?.(text);
    if (built === false) return false;
    const message = built ?? { role: 'user', content: [{ type: 'text', text }, ...(hidden ? [{ type: 'text', text: hidden }] : [])], timestamp: Date.now() } as AgentMessage;
    if (this.runtime.streaming) {
      await this.runtime.send(message);
      this.userBubble(message); if (this.waitLabel) this.wait(this.waitLabel); this.scroll(true);
      return true;
    }
    if (this.runtime.busy) { this.notice(t('智能体正在运行，请稍候。', 'The agent is running, one moment.'), true); return false; }
    this.log.querySelector('.mw-empty')?.remove(); this.retire('.mw-offers');
    this.userBubble(message); this.wait(t('等待模型响应', 'Waiting for the model')); this.scroll(true);
    void this.runtime.send(message).catch((e) => this.notice(t(`运行出错：${(e as Error).message}`, `Error: ${(e as Error).message}`), true));
    return true;
  }

  /** 启动时接上该接着用的会话（默认 runtime.restore()）。用户已经开始说话就不打扰。 */
  async boot(find: () => Promise<Session | undefined> = () => this.runtime.restore()) {
    try {
      const found = await find();
      if (!found?.messages.length || this.runtime.messages.length || this.runtime.busy || this.loading) return;
      this.loaded(this.runtime.load(found), true);
      if (this.resume.bar.hidden) this.setSync(t('已接上次的对话，可以直接继续。', 'Picked up your last conversation; carry on.'));
    } catch (e) { this.setSync(t(`读取历史对话失败：${(e as Error).message}`, `Could not read history: ${(e as Error).message}`), true); }
  }

  /**
   * 审批卡：页面写操作（PageHub 的 confirm），也用于 MCP 工具调用（verb 换成「请求调用」）。
   * signal 中止表示这次调用已经结束（超时、停止、页面刷新）：卡片作废，不能再点。
   */
  confirmCard(spec: ConfirmSpec, from: string, verb = t('请求写操作', 'wants to write'), signal?: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const yes = h('button', { type: 'button', class: 'mw-btn mw-primary mw-small', textContent: spec.confirmText || t('确认执行', 'Approve') });
      const no = h('button', { type: 'button', class: 'mw-btn mw-small', textContent: t('拒绝', 'Reject') });
      const card = h('div', { class: 'mw-confirm' },
        h('strong', { textContent: t(`${from} ${verb}：${spec.title}`, `${from} ${verb}: ${spec.title}`) }),
        ...(spec.summary ? [h('p', { textContent: spec.summary })] : []),
        ...(spec.fields?.length ? [h('dl', {}, ...spec.fields.flatMap((f) => [h('dt', { textContent: f.label }), h('dd', { textContent: f.value })]))] : []),
        h('div', { class: 'mw-row' }, yes, no));
      const done = (ok: boolean, label = ok ? t('已确认', 'Approved') : t('已拒绝', 'Rejected')) => {
        signal?.removeEventListener('abort', expire);
        yes.disabled = no.disabled = true; card.classList.add(ok ? 'approved' : 'rejected');
        card.append(h('small', { textContent: label })); resolve(ok);
      };
      const expire = () => done(false, t('已失效，操作未执行', 'Expired, not run'));
      yes.onclick = () => done(true); no.onclick = () => done(false);
      if (signal?.aborted) expire(); else signal?.addEventListener('abort', expire, { once: true });
      this.append(card); this.scroll(true); yes.focus();
    });
  }

  /** 整理上下文：摘要另存新会话并切过去，原会话保留。 */
  async compact(): Promise<boolean> {
    if (this.guard()) return false;
    if (!this.runtime.messages.length) { this.notice(t('当前还没有需要整理的对话。', 'Nothing to compact yet.'), true); return false; }
    if (!this.ready()) return false;
    if (!await this.ask(this.o.compactConfirm ?? t('调用当前模型整理上下文，并另存为新会话？原对话完整保留；整理成功后不会自动执行任务。', 'Summarize the context with the current model and save it as a new conversation? The original is kept in full; nothing runs automatically afterwards.'))) return false;
    this.stopping = false;
    this.setBusy(true, t('整理上下文', 'Compacting'));
    try {
      const { before, after } = await this.runtime.compact();
      this.setSync(t(`已整理：约 ${tokens(before)} → ${tokens(after)}；原会话保留在历史中。`, `Compacted: about ${tokens(before)} → ${tokens(after)}; the original is in history.`));
      this.append(h('p', { class: 'mw-hint', textContent: this.o.compactHint ?? t('摘要仅作为历史参考。请核对摘要后发送未完成的任务；尚未自动续跑。', 'The summary is for reference only. Check it, then send any unfinished task; nothing has been resumed.') }));
      this.toggleHistory(false);
      return true;
    } catch (e) {
      this.notice(this.stopping || (e as Error).name === 'AbortError' ? t('已取消整理，仍保留原会话。', 'Compaction cancelled; the original conversation is kept.') : t(`整理失败，仍保留原会话：${(e as Error).message}`, `Compaction failed; the original conversation is kept: ${(e as Error).message}`), true);
      return false;
    } finally {
      this.wait(null); this.setBusy(false); this.scroll();
    }
  }

  /** 换成新对话（旧的已保存）。 */
  async fresh() {
    if (this.guard()) return;
    this.runtime.fresh();
    this.setSync('');
    this.toggleHistory(false);
  }

  /** 打开一段保存过的会话。 */
  async switchTo(id: string) {
    if (this.guard() || id === this.runtime.session.id) return;
    this.loading = true;
    try {
      const loaded = await this.runtime.open(id);
      if (!loaded) throw new Error(t('找不到这段对话', 'Conversation not found'));
      this.loaded(loaded);
      if (this.resume.bar.hidden) this.setSync(t('已载入历史对话，可以直接接着说。', 'Conversation loaded; carry on.'));
      this.toggleHistory(false);
    } catch (e) { this.notice(t(`载入对话失败：${(e as Error).message}`, `Could not load the conversation: ${(e as Error).message}`), true); }
    finally { this.loading = false; }
  }

  /** 重画用量条（设置变了、宿主改了消息之后）。 */
  paintMeter() {
    if (this.o.meter === false) return;
    renderMeter(this.meter$, this.runtime.messages, this.o.settings.get(), this.runtime.trimmer.last, this.o.meter);
  }

  // ---------- 事件 ----------

  private onAgent(event: AgentEvent) {
    const label = (name: string) => this.labels[name] ?? (name.includes('__') ? t(`调用 ${name.replace('__', ' · ')}`, `Calling ${name.replace('__', ' · ')}`) : t(`运行 ${name}`, `Running ${name}`));
    switch (event.type) {
      case 'message_start':
        if ((event.message as any).role === 'assistant') { this.bubble = null; this.thinking = null; this.wait(t('正在思考', 'Thinking')); }
        break;
      case 'message_update':
      case 'message_end': {
        const message = event.message as any; if (message.role !== 'assistant') return;
        this.showAssistant(message, event.type === 'message_end');
        const last = message.content.at(-1);
        if (event.type === 'message_end') { this.wait(null); this.paintMeter(); }
        else if (last?.type === 'toolCall') this.wait(t(`正在准备${label(last.name)}（${JSON.stringify(last.arguments ?? {}).length} 字）`, `Preparing: ${label(last.name)} (${JSON.stringify(last.arguments ?? {}).length} chars)`));
        else if (last?.type === 'text' && last.text) this.wait(null);
        else this.wait(t('正在思考', 'Thinking'));
        this.scroll();
        break;
      }
      case 'tool_execution_start':
        this.running.add(event.toolCallId); this.startTool(event.toolCallId, event.toolName, event.args);
        this.wait(t(`正在${label(event.toolName)}`, label(event.toolName))); this.scroll();
        break;
      case 'tool_execution_update': {
        // 慢工具自己的进度，接在名字后面；计时从开始算
        const note = (event.partialResult as any)?.content?.[0]?.text;
        if (this.running.size === 1 && typeof note === 'string' && note) this.wait(t(`正在${label(event.toolName)} · ${note.slice(0, 40)}`, `${label(event.toolName)} · ${note.slice(0, 40)}`), true);
        break;
      }
      case 'tool_execution_end':
        this.running.delete(event.toolCallId); this.endTool(event.toolCallId, event.isError, event.result);
        if (!this.running.size) { this.wait(t('正在思考', 'Thinking')); this.scroll(); }
        break;
      case 'agent_end':
        this.running.clear(); this.wait(null);
        break;
    }
  }

  private onRuntime(event: RuntimeEvent) {
    switch (event.type) {
      case 'run_start':
        this.stopping = false; this.retire('.mw-retry'); this.resume.bar.hidden = true;
        this.setBusy(true, t('运行中', 'Running'));
        break;
      case 'nudge': this.userBubble(event.message); this.bubble = null; this.thinking = null; this.wait(t('等待模型响应', 'Waiting for the model')); break;
      case 'run_end': this.ended(event); break;
      case 'saved': this.setSync(t(`对话已保存 · ${clock(Date.now())}`, `Saved · ${clock(Date.now())}`)); break;
      case 'save_error': this.setSync(t(`对话保存失败：${event.error.message}`, `Could not save: ${event.error.message}`), true); break;
      case 'forked': this.notice(t('另一个标签页也在继续这段对话，这里的新内容已另存为一段新对话。', 'Another tab is continuing this conversation; what you add here was saved as a new conversation.')); break;
      case 'session':
        this.resume.bar.hidden = true;
        this.replay(event.session.messages, event.reason === 'fresh' ? this.o.freshLead ?? t('新对话。之前的对话已保存，可在 ☰ 历史对话里找回。', 'New conversation. The previous one is saved under History.') : undefined);
        break;
      case 'compact':
        this.wait({ saving: t('正在保存原会话', 'Saving the original'), summarizing: t('正在生成上下文摘要', 'Summarizing'), storing: t('正在保存整理后的会话', 'Saving the compacted conversation') }[event.phase]);
        break;
    }
  }

  private ended(result: RunResult) {
    this.wait(null); this.setBusy(false);
    if (result.error) this.append(h('p', { class: 'mw-error', textContent: t(`运行出错：${result.error.message}`, `Error: ${result.error.message}`) }));
    if (result.lengthStopped) this.append(h('p', { class: 'mw-error', role: 'status', textContent: LENGTH_STOP }));
    // 没来得及处理的补充：完整消息（附图、引用）留着，用户点了再原样发
    for (const message of result.unprocessed) {
      const resend = h('button', { type: 'button', class: 'mw-btn mw-small', textContent: t('重新发送这条补充', 'Resend this note') });
      const card = h('div', { class: 'mw-unprocessed' }, h('p', { textContent: t('以下补充尚未处理：', 'Not processed yet: ') + userText((message as any).content) }), resend);
      resend.onclick = () => { if (this.guard()) return; card.remove(); this.wait(t('等待模型响应', 'Waiting for the model')); void this.runtime.run(message); };
      this.append(card);
    }
    if (result.offers.length) this.showOffers(result.offers);
    if (result.failed) this.offerRetry();
    else if (result.stalled && !result.error && !this.stopping) this.offerContinue();
    else if (result.unkept && !result.error && !this.stopping) this.notice(t('模型说了要继续，但没有真正执行，提醒后还是这样。任务可能还没做完，可以发一句「继续」；经常出现的话，建议换一个工具调用更稳定的模型。', 'The model said it would go on but never made the call, even after a reminder. The task may be unfinished: send "continue". If this keeps happening, try a model with more reliable tool calling.'), true);
    if (!this.history.hidden) void this.renderHistory();
    this.scroll();
  }

  private loaded(loaded: Loaded, boot = false) {
    if (!loaded.interrupted) return;
    this.resume.note.textContent = loaded.repaired
      ? t(`上一轮被页面刷新或跳转打断，有 ${loaded.repaired} 个调用没收到结果（可能已执行）。点「继续」让智能体先核实再接着做。`, `The last turn was cut off by a reload or navigation; ${loaded.repaired} call(s) got no result (they may have run). Click Continue and the agent will check before going on.`)
      : t('上一轮被页面刷新或跳转打断。', 'The last turn was cut off by a reload or navigation.');
    this.resume.bar.hidden = false;
    if (boot && loaded.autoResume && this.o.autoResume) {
      this.resume.note.textContent = t('已重新连上，正在继续上一轮…', 'Reconnected, continuing the last turn…');
      void this.o.autoResume(loaded).then((go) => {
        if (go && !this.runtime.busy && !this.resume.bar.hidden && !this.settingsUI.problems().length) this.resume.button.click();
      });
    }
  }

  // ---------- 渲染 ----------

  private emptyState(lead = this.o.empty ?? t('告诉我你想做什么。对话会自动保存，下次打开可以接着做。', 'Tell me what you want to do. Conversations are saved automatically; pick up where you left off next time.')) {
    const box = h('div', { class: 'mw-empty' }, h('p', { textContent: lead }));
    if (this.o.examples?.length) {
      box.append(h('div', { class: 'mw-examples' }, ...this.o.examples.map(({ label, text, send }) => {
        const button = h('button', { type: 'button', class: 'mw-chip', textContent: label, title: text });
        button.onclick = () => this.pick(text, send);
        return button;
      })));
      if (this.o.examplesHint) box.append(h('p', { class: 'mw-hint', textContent: this.o.examplesHint }));
    }
    return box;
  }

  private userBubble(message: any) {
    if (message.contextSummary) {
      this.append(h('div', { class: 'mw-summary mw-bot' }, h('strong', { textContent: t('整理后的上下文 · 原会话保留在历史中', 'Compacted context · the original is in history') }), rich(userText(message.content))));
      return;
    }
    const images = imagesOf(message.content);
    this.append(h('div', { class: 'mw-user', textContent: userText(message.content) },
      ...(images.length ? [h('span', { class: 'mw-user-images' }, ...images.map((src) => h('img', { src, alt: t('附图', 'Attached image') })))] : []),
      ...(this.o.userExtras?.(message) ?? [])));
  }

  private showAssistant(message: any, done: boolean) {
    const text = message.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('');
    const thought = message.content.filter((c: any) => c.type === 'thinking').map((c: any) => c.thinking).join('');
    if (thought) {
      if (!this.thinking) { this.thinking = h('details', { class: 'mw-thinking' }, h('summary', { textContent: t('思考过程', 'Reasoning') }), h('div')); this.append(this.thinking); }
      this.thinking.lastElementChild!.textContent = thought;
    }
    if (text) {
      if (!this.bubble) { this.bubble = h('div', { class: 'mw-bot' }); this.append(this.bubble); }
      this.bubble.replaceChildren(rich(text));
    }
    if (done && message.stopReason === 'length') this.append(h('p', { class: 'mw-error', role: 'status', textContent: LENGTH_NOTICE }));
    if (done && message.stopReason === 'error') {
      const help = this.explain(message.errorMessage);
      this.append(h('div', { class: 'mw-error mw-failure' }, h('p', { textContent: t(`模型请求失败：${help.text}`, `Model request failed: ${help.text}`) }),
        ...(help.detail !== help.text ? [h('details', {}, h('summary', { textContent: t('原始错误', 'Raw error') }), h('code', { textContent: help.detail }))] : [])));
    }
  }

  private explain(message: string | undefined) {
    return explainFailure(message, this.o.settings.get(), { endpoint: this.runtime.endpoint(), suggested: this.o.settings.baseUrlDefault, loginUrl: this.o.settings.loginUrl });
  }

  private summary(name: string, args: any) {
    const custom = this.o.toolSummary?.(name, args);
    if (custom) return custom;
    if (name === OFFER_TOOL) return t('提议下一步：', 'Next steps: ') + offersOf(args).map((o) => o.label).join(' / ');
    return `${name} ${JSON.stringify(args ?? {}).slice(0, 200)}`;
  }

  private startTool(id: string, name: string, args: any) {
    const full = argsText(args);
    // 悬停看完整参数；浏览器的提示框放不下太长的，展开卡片能看全
    const tip = full.length > 900 ? `${full.slice(0, 900)}\n${t('…（点开看完整参数）', '… (expand for all arguments)')}` : full;
    const card = h('details', { class: 'mw-tool running' },
      h('summary', { textContent: this.summary(name, args), title: full ? `${name}\n${tip}` : name }),
      ...(full ? [h('small', { textContent: t('参数', 'Arguments') }), h('pre', { textContent: clip(full, 20_000) }), h('small', { textContent: t('结果', 'Result') })] : []),
      h('pre', { class: 'mw-tool-out', textContent: '…' }));
    this.toolCards.set(id, card); this.append(card); this.bubble = null;
  }

  private endTool(id: string, isError: boolean, result: any) {
    const card = this.toolCards.get(id); if (!card) return;
    card.classList.remove('running'); card.classList.toggle('failed', isError);
    card.querySelector('.mw-tool-out')!.textContent = clip(resultText(result) || (isError ? String(result) : '(no output)'));
  }

  /** 从保存的消息重画整段对话。 */
  private replay(messages: readonly any[], lead?: string) {
    this.log.replaceChildren(); this.toolCards.clear(); this.bubble = null; this.thinking = null; this.running.clear();
    const calls = new Map<string, any>();
    for (const m of messages) {
      if (m.role === 'user') { this.userBubble(m); this.bubble = null; this.thinking = null; }
      else if (m.role === 'assistant') {
        this.bubble = null; this.thinking = null; this.showAssistant(m, true);
        for (const c of m.content ?? []) if (c.type === 'toolCall') { calls.set(c.id, c); this.startTool(c.id, c.name, c.arguments); }
      } else if (m.role === 'toolResult') {
        this.endTool(m.toolCallId, m.isError, m);
        const extra = this.o.renderToolResult?.(m, calls.get(m.toolCallId));
        if (extra) this.append(extra);
      }
    }
    const offers = lastOffers(messages);
    if (offers.length) this.showOffers(offers);
    if (!messages.length) this.log.append(this.emptyState(lead));
    this.bubble = null; this.thinking = null;
    this.scroll(true); this.paintMeter();
    // 调用方随后会改状态栏（日志区高度跟着变），等布局稳定再落到最后一行
    requestAnimationFrame(() => this.scroll(true));
  }

  /** 一排一键跟进的按钮；新的用户消息让之前的作废。 */
  private showOffers(offers: Offer[]) {
    const row = h('div', { class: 'mw-offers', 'aria-label': t('下一步', 'Next steps') }, ...offers.map((o) => {
      const button = h('button', { type: 'button', class: 'mw-chip', textContent: o.label, title: o.message });
      button.onclick = () => { if (!this.guard()) void this.send(o.message); };
      return button;
    }));
    this.append(row);
  }

  private retire(selector: string) { this.log.querySelectorAll(selector).forEach((el) => el.remove()); }

  /** 模型请求失败：丢掉失败的回复，从上一条用户消息或工具结果接着跑；按错误给去登录、改回推荐地址、打开设置。 */
  /** 模型中断、自动重发也没用：说清楚停在哪，给一个「继续」。 */
  private offerContinue() {
    const go = h('button', { type: 'button', class: 'mw-btn mw-small mw-primary', textContent: t('继续', 'Continue') });
    go.onclick = () => {
      if (this.guard() || !this.runtime.stalled) return;
      this.wait(t('正在继续', 'Continuing'));
      void this.runtime.retry().catch((e) => { this.wait(null); this.retire('.mw-retry'); this.notice((e as Error).message, true); });
    };
    this.append(h('div', { class: 'mw-retry' },
      h('p', { class: 'mw-error', role: 'status', textContent: t('模型中断了：这次既没有回复，也没有真正发出操作，自动重发后还是这样。任务可能还没做完，可以点「继续」；经常出现的话，建议换一个工具调用更稳定的模型。', 'The model stalled: it neither replied nor made a tool call, even after an automatic retry. The task may be unfinished. Click Continue; if this keeps happening, try a model with more reliable tool calling.') }),
      h('div', { class: 'mw-row' }, go)));
  }

  private offerRetry() {
    const retry = () => {
      if (this.guard() || !this.runtime.failed) return;
      this.wait(t('重试中', 'Retrying'));
      void this.runtime.retry().catch((e) => { this.wait(null); this.retire('.mw-retry'); this.notice((e as Error).message, true); });
    };
    const help = this.explain((this.runtime.messages.at(-1) as any)?.errorMessage);
    const row = h('div', { class: 'mw-retry mw-row' });
    if (help.login) {
      row.append(h('a', { class: 'mw-btn mw-small mw-primary', href: help.login, target: '_blank', rel: 'noopener', textContent: t('去登录 ↗', 'Sign in ↗'), title: t(`新标签页打开 ${help.login}，登录后回来点「重试」`, `Opens ${help.login} in a new tab; sign in, then come back and click Retry`) }));
    }
    if (help.suggest) {
      const use = h('button', { type: 'button', class: 'mw-btn mw-small mw-primary', textContent: t('改用推荐地址并重试', 'Use the suggested URL and retry'), title: help.suggest });
      use.onclick = () => {
        if (this.guard()) return;
        this.o.settings.set({ ...this.o.settings.get(), relay: false, baseUrl: help.suggest! });
        this.settingsUI.fill(); this.paintMeter();
        retry();
      };
      row.append(use);
    }
    const again = h('button', { type: 'button', class: 'mw-btn mw-small', textContent: t('重试', 'Retry') });
    again.onclick = retry;
    row.append(again);
    if (help.settings) {
      const open = h('button', { type: 'button', class: 'mw-btn mw-small mw-quiet', textContent: t('模型设置', 'Model settings') });
      open.onclick = () => this.settingsUI.toggle(true);
      row.append(open);
    }
    this.append(row);
  }

  // ---------- 状态 ----------

  private placeholder(busy: boolean) {
    return busy ? this.o.busyPlaceholder ?? t('运行中…可以输入补充说明，发送后在下一步生效', 'Running… type a note; it applies from the next step') : this.o.placeholder ?? t('输入需求，Enter 发送，Shift+Enter 换行', 'What should I do? Enter to send, Shift+Enter for a new line');
  }

  private setBusy(busy: boolean, status = '') {
    this.compact$.disabled = busy;
    this.input.disabled = this.runtime.compactingNow;
    this.send$.hidden = busy; this.stop$.hidden = !busy; this.status.textContent = status;
    this.input.placeholder = this.placeholder(busy);
    this.root.classList.toggle('mw-busy', busy);
  }

  private setSync(text: string, failed = false) { this.sync.textContent = text; this.sync.classList.toggle('failed', failed); }

  private ask(text: string) { return Promise.resolve(this.o.confirm ? this.o.confirm(text) : confirm(text)); }

  private wait(label: string | null, keepTime = false) {
    if (label === null) { this.pending.remove(); clearInterval(this.waitTimer); this.waitTimer = undefined; this.waitLabel = ''; this.paintJump(); return; }
    if (label !== this.waitLabel || !this.waitTimer) { if (!keepTime || !this.waitTimer) this.waitSince = Date.now(); this.waitLabel = label; }
    clearInterval(this.waitTimer); this.waitTimer = setInterval(() => this.paintWait(), 1000);
    if (this.log.lastElementChild !== this.pending) this.log.append(this.pending);
    this.paintWait();
  }

  private paintWait() {
    const seconds = Math.floor((Date.now() - this.waitSince) / 1000);
    this.pending.lastElementChild!.textContent = this.waitLabel + (seconds >= 3 ? ` · ${seconds}s` : '');
    this.paintJump();
  }

  private paintJump() {
    this.jump.hidden = this.follow || (!this.waitLabel && !this.unseen);
    if (this.jump.hidden) return;
    this.jump.classList.toggle('idle', !this.waitLabel);
    this.jump.lastElementChild!.textContent = `${this.waitLabel ? this.pending.lastElementChild!.textContent : t('有新内容', 'New messages')} ↓`;
  }

  private scroll(force = false) {
    if (force) this.follow = true;
    if (this.follow) { this.log.scrollTop = this.log.scrollHeight; this.lastTop = this.log.scrollTop; this.unseen = false; }
    else this.unseen = true;
    this.paintJump();
  }

  // ---------- 历史 ----------

  private toggleHistory(open = this.history.hidden) {
    this.history.hidden = !open; this.historyToggle.setAttribute('aria-expanded', String(open));
    if (open) void this.renderHistory();
  }

  private async renderHistory() {
    let list: SessionSummary[];
    try { list = await this.runtime.list(); }
    catch (e) { this.historyList.replaceChildren(h('li', { class: 'mw-error', textContent: t(`读取历史失败：${(e as Error).message}`, `Could not read history: ${(e as Error).message}`) })); return; }
    if (!list.length) { this.historyList.replaceChildren(h('li', { class: 'mw-empty', textContent: t('还没有保存的对话。发出第一条消息后会自动保存。', 'No saved conversations yet. They are saved after your first message.') })); return; }
    this.historyList.replaceChildren(...list.map((s) => {
      const remove = h('button', { type: 'button', class: 'mw-icon', innerHTML: ICONS.close, 'data-tip': t('删除这段对话', 'Delete this conversation'), 'aria-label': t('删除这段对话', 'Delete this conversation') });
      remove.onclick = async (e) => {
        e.stopPropagation();
        if (this.guard() || !await this.ask(t(`删除对话「${s.title}」？删除后无法恢复。`, `Delete "${s.title}"? This cannot be undone.`))) return;
        this.loading = true;
        try { await this.runtime.remove(s.id); void this.renderHistory(); }
        catch (error) { this.notice(t(`删除失败：${(error as Error).message}`, `Could not delete: ${(error as Error).message}`), true); }
        finally { this.loading = false; }
      };
      const item = h('li', { class: s.id === this.runtime.session.id ? 'current' : '', tabIndex: 0, title: t('继续这段对话', 'Continue this conversation') },
        h('span', {}, h('strong', { textContent: s.title }), h('small', { textContent: t(`${clock(s.updatedAt)} · ${s.count} 条消息`, `${clock(s.updatedAt)} · ${s.count} messages`) })), remove);
      item.onclick = () => void this.switchTo(s.id);
      item.onkeydown = (e) => { if (e.key === 'Enter') void this.switchTo(s.id); };
      return item;
    }));
  }
}

