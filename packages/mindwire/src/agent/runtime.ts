// 智能体运行时：与界面无关的那一半，别的前端（别的应用自带的面板、自己写的 UI）也能直接用。
// - 每轮开始前刷新模型、工具（页面技能展开 + profile 自己的工具 + 下一步按钮）和系统提示词；
// - 发给模型的是精简过的副本（Trimmer）：较早的轮次超预算就收缩，用户看到的、存下的始终是全文；
// - 连续两次输出超限就停（LengthGuard）；运行中发来的消息作为补充插进下一步（steer），没来得及处理的交还给界面；
// - 每条消息结束就落盘（面板模式下业务页一跳转，智能体 iframe 随时可能被卸载）；打开会话时补齐被打断的工具调用；
// - 模型请求失败可以重试；上下文太长可以整理成摘要，另存为新会话。
import { withUnwrap } from './args.ts';
import { dropStalled, isStalled, promiseNudge, promisesAction, recoverStalled } from './stall.ts';
import { Agent, type AgentEvent, type AgentMessage, type AgentTool, type StreamFn } from '@earendil-works/pi-agent-core';
import { summaryTranscript, titleOf } from './context.ts';
import type { PageHub } from './hub.ts';
import { LengthGuard } from './limits.ts';
import * as models from './model.ts';
import { lastOffers, offerTool, type Offer } from './offers.ts';
import { systemPromptOf, type AgentProfile, type ProfileContext } from './profiles.ts';
import * as store from './store.ts';
import { summarizeContext, type SummaryOptions } from './summary.ts';
import { pageContext, pageTools } from './tools.ts';
import { Trimmer, budget, estimate, type Stash } from './trim.ts';
import { t } from '../core/i18n.ts';

/** 刚被打断多久以内、且没有结果未知的调用，才自动续跑。 */
export const AUTO_RESUME_MS = 60_000;

export type RuntimeOptions<S extends models.Settings = models.Settings> = {
  profile: AgentProfile;
  /** 连业务页；不接业务页的宿主可以不给 */
  hub?: PageHub;
  settings: () => S;
  /** 会话存哪；默认本浏览器 IndexedDB */
  store?: store.SessionStore;
  /** settings.relay 时请求发到这里；默认当前页面旁的 llm/ */
  relayUrl?: string;
  /** 精简时被截掉的工具输出存到哪（返回模型能读回的路径）；不给就只截断 */
  stash?: Stash;
  /** 每轮额外的工具，排在 profile 工具之后（宿主按自身状态提供，如远程 MCP） */
  tools?: (ctx: ProfileContext) => AgentTool<any>[] | Promise<AgentTool<any>[]>;
  /** 每轮接在系统提示词后面的内容 */
  prompt?: (ctx: ProfileContext) => string;
  /** 会话落盘之后（面板里用它把会话 id 回报给 page-sdk） */
  onSaved?: (session: store.Session) => void;
  /** 换掉模型请求（测试、宿主自己的网关封装）；默认按 settings 直连或经转发 */
  streamFn?: StreamFn;
};

export type Loaded = {
  /** 停在半路，可以继续 */
  interrupted: boolean;
  /** 补了几条「结果未知」 */
  repaired: number;
  /** 工具都有结果、刚刚才断：可以等页面重新上线后自动续跑 */
  autoResume: boolean;
};

export type RunResult = {
  /** prompt/continue 本身抛的错（模型请求失败不算，它在最后一条消息的 stopReason=error 里） */
  error?: Error;
  /** 本轮模型给的下一步按钮 */
  offers: Offer[];
  /** 运行中发来、没来得及处理的补充消息（完整内容，可原样重发） */
  unprocessed: AgentMessage[];
  /** 连续两次输出超限被停下 */
  lengthStopped: boolean;
  /** 最后一次模型请求失败，可以 retry() */
  failed: boolean;
  /** 模型中断：没有正文也没发出调用，自动重发后仍然如此，可以 retry() */
  stalled: boolean;
  /** 模型说了马上要做某个操作却没有发出调用，提醒过一次仍然如此 */
  unkept: boolean;
};

export type RuntimeEvent =
  | { type: 'run_start'; message?: AgentMessage }
  | ({ type: 'run_end' } & RunResult)
  | { type: 'steer'; message: AgentMessage }
  /** 模型说了没做，自动提醒了它一次 */
  | { type: 'nudge'; message: AgentMessage }
  | { type: 'saved'; session: store.Session }
  | { type: 'save_error'; error: Error }
  /** 别的标签页也在写这段会话，这里的新内容另存成了 to */
  | { type: 'forked'; from: string; to: string }
  /** 换了会话：载入、新建、整理后 */
  | { type: 'session'; session: store.Session; reason: 'load' | 'fresh' | 'compact' }
  | { type: 'compact'; phase: 'saving' | 'summarizing' | 'storing' };

export type CompactResult = { before: number; after: number; source: string };

const failedLast = (messages: readonly AgentMessage[]) => {
  const last = messages.at(-1) as any;
  return last?.role === 'assistant' && last.stopReason === 'error';
};

export class AgentRuntime<S extends models.Settings = models.Settings> {
  readonly agent: Agent;
  readonly profile: AgentProfile;
  readonly store: store.SessionStore;
  readonly trimmer: Trimmer;
  readonly lengthGuard = new LengthGuard();
  session: store.Session;
  private hub?: PageHub;
  private settings: () => S;
  private options: RuntimeOptions<S>;
  private listeners = new Set<(event: RuntimeEvent) => void>();
  private queued = new Set<AgentMessage>();
  private offered: Offer[] = [];
  private running = false;
  private compacting: AbortController | null = null;

  constructor(options: RuntimeOptions<S>) {
    this.options = options;
    this.profile = options.profile;
    this.hub = options.hub;
    this.settings = options.settings;
    this.store = options.store ?? store.indexedDbStore;
    this.trimmer = new Trimmer(options.stash);
    this.session = this.newSession();
    this.agent = new Agent({
      streamFn: options.streamFn ?? models.streamFn(this.settings),
      initialState: { systemPrompt: '', model: models.model(this.settings(), options.relayUrl), tools: [], messages: [] },
      toolExecution: 'sequential',
      shouldStopAfterTurn: ({ message }) => this.lengthGuard.after(message),
      // 只改发给模型的副本；系统提示词和工具说明也占窗口，一起算
      transformContext: async (messages) => this.trimmer.apply(messages, budget(this.settings()),
        estimate(this.agent.state.systemPrompt) + estimate(this.agent.state.tools.map((t) => [t.description, t.parameters]))) as AgentMessage[],
    });
    this.agent.subscribe((event: AgentEvent) => {
      if (event.type === 'message_start' && (event.message as any).role === 'user') this.queued.delete(event.message);
      if (event.type === 'message_end' && (event.message as any).role === 'assistant') this.trimmer.learn((event.message as any).usage);
      if (event.type === 'message_end' || event.type === 'agent_end') this.persist();
    });
  }

  get streaming() { return this.agent.state.isStreaming; }
  /** 运行、整理上下文期间都算忙：不能换会话、不能再开一轮。 */
  get busy() { return this.running || this.streaming || !!this.compacting; }
  get compactingNow() { return !!this.compacting; }
  get messages() { return this.agent.state.messages; }
  /** 最后一次模型请求失败，可以重试 */
  get failed() { return failedLast(this.agent.state.messages); }
  /** 最后一次回复是空的（见 stall.ts），可以重试。给过下一步按钮的不算 */
  get stalled() { return isStalled(this.agent.state.messages.at(-1)) && !this.offers().length; }

  /** 最后一次回复说了要做却没做（见 stall.ts）。给过下一步按钮的是在等用户选，不算 */
  private get unkept() { return !!this.agent.state.tools.length && !this.offered.length && !this.lengthGuard.stopped && promisesAction(this.agent.state.messages.at(-1)); }

  subscribe(listener: (event: AgentEvent) => void) { return this.agent.subscribe(listener); }
  /** 运行时自己的事件：运行开始/结束、保存、分叉、换会话、整理进度。 */
  on(listener: (event: RuntimeEvent) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private emit(event: RuntimeEvent) { for (const l of this.listeners) { try { l(event); } catch (e) { console.error('[mindwire] 事件处理出错', e); } } }

  problems(options?: { relayAvailable?: boolean }) { return models.problems(this.settings(), options); }
  /** 当前设置对应的请求地址 */
  endpoint() { return models.endpoint(this.settings(), this.options.relayUrl); }

  private newSession() { return store.newSession(this.profile.id, this.store.newId?.()); }
  private context(): ProfileContext { return { hub: this.hub, pages: this.hub?.list() ?? [] }; }

  /** 刷新模型、工具、提示词。 */
  private async prepare() {
    const s = this.settings();
    const ctx = this.context();
    const offers = this.profile.offers ?? true;
    const [page, own, extra] = await Promise.all([
      this.hub ? pageTools(this.hub, this.profile.expandLimit === undefined ? {} : { expandLimit: this.profile.expandLimit }) : [],
      Promise.resolve(this.profile.tools?.(ctx) ?? []),
      Promise.resolve(this.options.tools?.(ctx) ?? []),
    ]);
    this.agent.state.model = models.model(s, this.options.relayUrl);
    this.agent.state.thinkingLevel = s.thinking;
    this.agent.state.tools = [...own, ...extra, ...page, ...(offers ? [offerTool((o) => { this.offered = o; }, typeof offers === 'string' ? offers : undefined)] : [])].map(withUnwrap);
    this.agent.state.systemPrompt = systemPromptOf(this.profile, this.context()) + (this.options.prompt?.(this.context()) ?? '');
    this.agent.sessionId = this.session.id;
  }

  /**
   * 发一条用户消息：空闲时开一轮；正在运行就作为补充插进下一步（返回 'steer'）。
   * 消息可以是纯文本，也可以是带图片、隐藏上下文的完整 user 消息。
   */
  async send(input: string | AgentMessage): Promise<'run' | 'steer'> {
    const message = typeof input === 'string' ? { role: 'user', content: [{ type: 'text', text: input }], timestamp: Date.now() } as AgentMessage : input;
    if (this.streaming) { this.queued.add(message); this.agent.steer(message); this.emit({ type: 'steer', message }); return 'steer'; }
    if (this.busy) throw new Error(t('智能体正在运行或整理上下文', 'The agent is running or compacting'));
    await this.run(message);
    return 'run';
  }

  /** 兼容旧接口：发一段文本并等本轮结束。 */
  async prompt(text: string) { await this.send(text); }
  /** 从停下的地方接着跑（被打断、补齐了工具结果之后）。 */
  async continue() { await this.run(); }

  /** 丢掉失败或中断的那次回复（连同已流出的部分），从上一条用户消息或工具结果接着跑。 */
  async retry() {
    if (this.busy || !(this.failed || this.stalled)) return;
    dropStalled(this.agent);
    while (failedLast(this.agent.state.messages)) this.agent.state.messages = this.agent.state.messages.slice(0, -1);
    const last = this.agent.state.messages.at(-1) as any;
    if (!last || last.role === 'assistant') throw new Error(t('没有可以接着重试的消息，请重新发送。', 'Nothing to retry; send your message again.'));
    await this.run();
  }

  /** 新的用户消息附上各页面的状态快照（隐藏上下文，界面上不显示）。只附在新消息上：接着跑、插话不重复附。 */
  private withPageContext(message: AgentMessage): AgentMessage {
    const m = message as any;
    if (!this.hub || m.role !== 'user') return message;
    const blocks = pageContext(this.hub);
    if (!blocks.length) return message;
    const content = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : [...(m.content ?? [])];
    return { ...m, content: [...content, ...blocks.map((text) => ({ type: 'text', text }))] } as AgentMessage;
  }

  /** 一轮：有 message 就是新消息，没有就接着跑。返回本轮结果，同时发 run_end 事件。 */
  async run(message?: AgentMessage): Promise<RunResult> {
    if (this.busy) throw new Error(t('智能体正在运行或整理上下文', 'The agent is running or compacting'));
    this.running = true;
    this.lengthGuard.reset();
    this.offered = [];
    this.emit({ type: 'run_start', message });
    let error: Error | undefined;
    try {
      await this.prepare();
      if (message) await this.agent.prompt(this.withPageContext(message)); else await this.agent.continue();
      await recoverStalled(this.agent, () => !this.stalled);
      if (this.unkept) {
        const reminder = promiseNudge();
        this.emit({ type: 'nudge', message: reminder });
        await this.agent.prompt(reminder);
        await recoverStalled(this.agent, () => !this.stalled);
      }
    } catch (e) {
      error = e instanceof Error ? e : new Error(String(e));
    } finally {
      this.running = false;
    }
    this.agent.clearAllQueues();
    const unprocessed = [...this.queued];
    this.queued.clear();
    this.persist();
    const result: RunResult = { error, offers: this.offered, unprocessed, lengthStopped: this.lengthGuard.stopped, failed: this.failed, stalled: this.stalled, unkept: this.unkept };
    this.emit({ type: 'run_end', ...result });
    return result;
  }

  abort() {
    if (this.compacting) this.compacting.abort();
    else this.agent.abort();
  }

  /** 每条消息结束都落盘。bump=false 只写回补齐的结果，不改更新时间（旧会话不能因为被打开而变成「刚刚打断」）。 */
  persist(bump = true): Promise<void> {
    const messages = this.agent.state.messages;
    if (!messages.length) return Promise.resolve();
    const session = this.session;
    session.title = titleOf(messages);
    for (const p of this.hub?.list() ?? []) {
      if (!session.pages.some((x) => x.bizId === p.info.bizId && x.url === p.info.url)) session.pages.push({ bizId: p.info.bizId, url: p.info.url, title: p.info.title });
    }
    session.pages = session.pages.slice(-10);
    if (bump) session.updatedAt = Date.now();
    session.messages = messages;
    this.store.setCurrentId(session.id);
    this.options.onSaved?.(session);
    const from = session.id;
    return this.store.save(session).then((id) => {
      if (id !== from && this.session === session && session.id === from) {
        session.id = id; this.store.setCurrentId(id); this.agent.sessionId = id;
        this.emit({ type: 'forked', from, to: id });
        this.options.onSaved?.(session);
      }
      this.emit({ type: 'saved', session });
    }, (e) => {
      const error = e instanceof Error ? e : new Error(String(e));
      console.warn('[mindwire] 会话保存失败', error);
      this.emit({ type: 'save_error', error });
    });
  }

  private adopt(next: store.Session, reason: 'load' | 'fresh' | 'compact') {
    this.agent.reset();
    this.session = next;
    this.agent.state.messages = next.messages;
    this.agent.sessionId = next.id;
    this.trimmer.reset(); this.lengthGuard.reset(); this.queued.clear();
    this.store.setCurrentId(next.messages.length ? next.id : null);
    this.emit({ type: 'session', session: next, reason });
  }

  /** 换到一个已保存的会话。 */
  load(next: store.Session): Loaded {
    const { messages, interrupted, repaired } = store.repair(next.messages);
    this.adopt({ ...next, agent: store.agentOf(next), pages: next.pages ?? [], messages }, 'load');
    this.store.setCurrentId(this.session.id);
    if (interrupted) void this.persist(false);
    // 有调用结果未知（补了 INTERRUPTED）就交给用户决定，避免模型在没人看着时补做写操作
    return { interrupted, repaired, autoResume: interrupted && !repaired && Date.now() - next.updatedAt < AUTO_RESUME_MS };
  }

  /** 按 id 打开已保存的会话。 */
  async open(id: string): Promise<Loaded | undefined> {
    if (this.busy) return undefined;
    const s = await this.store.get(id);
    return s ? this.load(s) : undefined;
  }

  fresh() {
    if (this.busy) return;
    this.adopt(this.newSession(), 'fresh');
  }

  /** 删除一段会话；删的是当前这段就换成新对话。 */
  async remove(id: string) {
    await this.store.remove(id);
    if (id === this.session.id && !this.busy) this.fresh();
  }

  /** 这个智能体的会话列表。 */
  list() { return this.store.list(this.profile.id); }

  /** 最后一轮提出的下一步按钮（恢复会话时重画用）。 */
  offers() { return lastOffers(this.agent.state.messages); }

  /**
   * 整理上下文：先确认原会话已保存，再单独请求一次模型生成摘要，摘要另存为新会话并切过去。
   * 原会话完整保留；整理后不自动续跑。失败或取消就留在原会话。abort() 可取消。
   */
  async compact(options: Pick<SummaryOptions, 'stream' | 'timeoutMs'> = {}): Promise<CompactResult> {
    if (this.busy) throw new Error(t('智能体正在运行或整理上下文', 'The agent is running or compacting'));
    if (!this.agent.state.messages.length) throw new Error(t('当前还没有需要整理的对话', 'Nothing to compact yet'));
    const controller = new AbortController();
    this.compacting = controller;
    const messages = structuredClone(this.agent.state.messages) as AgentMessage[];
    try {
      this.emit({ type: 'compact', phase: 'saving' });
      const source = { ...this.session, title: titleOf(messages), messages, updatedAt: Date.now() };
      const sourceId = await this.store.save(source);
      if (sourceId !== this.session.id) { this.session.id = sourceId; this.store.setCurrentId(sourceId); } // 保存时分叉了
      controller.signal.throwIfAborted();
      this.emit({ type: 'compact', phase: 'summarizing' });
      const text = await summarizeContext(this.settings(), messages, controller.signal, {
        ...options, notes: this.profile.summaryNotes, relayUrl: this.options.relayUrl,
      });
      controller.signal.throwIfAborted();
      this.emit({ type: 'compact', phase: 'storing' });
      const next = this.newSession();
      next.messages = summaryTranscript(text, { id: sourceId, title: source.title }, new Date().toISOString(), this.profile.summaryVerify) as AgentMessage[];
      next.title = titleOf(next.messages);
      next.pages = [...this.session.pages];
      next.id = await this.store.save(next);
      controller.signal.throwIfAborted();
      this.compacting = null;
      this.adopt(next, 'compact');
      return { before: estimate(messages), after: estimate(next.messages), source: sourceId };
    } finally {
      if (this.compacting === controller) this.compacting = null;
    }
  }

  /**
   * 启动时找回该接着用的会话：threadId 指定的 → 本标签页（或本页 pageId）正在用的 → 这个智能体最近一次的。
   * recent=false 用于按页绑定：这页没绑过会话就是新对话，不把别的页的对话带过来。bizId 限定「最近一次」只找这个业务的。
   */
  async restore(options: { threadId?: string; recent?: boolean; bizId?: string } = {}): Promise<store.Session | undefined> {
    const mine = (s?: store.Session) => s && store.agentOf(s) === this.profile.id ? s : undefined;
    for (const id of [options.threadId, this.store.currentId()]) {
      const s = id ? mine(await this.store.get(id)) : undefined;
      if (s) return s;
    }
    if (options.recent === false) return undefined;
    const recent = (await this.store.list(this.profile.id)).find((s) => !options.bizId || s.pages?.some((p) => p.bizId === options.bizId));
    return recent ? mine(await this.store.get(recent.id)) : undefined;
  }
}
