// 智能体运行时：与界面无关的那一半，别的前端（别的应用自带的面板、自己写的 UI）也能直接用。
// - 每轮开始前按在线页面刷新工具（页面技能展开 + profile 自己的工具）和系统提示词；
// - 每条消息结束就落盘（面板模式下业务页一跳转，智能体 iframe 随时可能被卸载）；
// - 打开会话时补齐被打断的工具调用，判断能不能自动续跑。
import { Agent, type AgentEvent } from '@earendil-works/pi-agent-core';
import type { PageHub } from './hub.ts';
import * as models from './model.ts';
import { systemPromptOf, type AgentProfile } from './profiles.ts';
import * as store from './store.ts';
import { pageTools } from './tools.ts';

/** 刚被打断多久以内、且没有结果未知的调用，才自动续跑。 */
export const AUTO_RESUME_MS = 60_000;

export type RuntimeOptions = {
  profile: AgentProfile;
  hub: PageHub;
  settings: () => models.Settings;
  /** 会话落盘之后（面板里用它把会话 id 回报给 page-sdk） */
  onSaved?: (session: store.Session) => void;
};

export type Loaded = {
  /** 停在半路，可以继续 */
  interrupted: boolean;
  /** 补了几条「结果未知」 */
  repaired: number;
  /** 工具都有结果、刚刚才断：可以等页面重新上线后自动续跑 */
  autoResume: boolean;
};

export class AgentRuntime {
  readonly agent: Agent;
  readonly profile: AgentProfile;
  session: store.Session;
  private hub: PageHub;
  private settings: () => models.Settings;
  private onSaved?: (session: store.Session) => void;

  constructor(options: RuntimeOptions) {
    this.profile = options.profile;
    this.hub = options.hub;
    this.settings = options.settings;
    this.onSaved = options.onSaved;
    this.session = store.newSession(this.profile.id);
    this.agent = new Agent({
      streamFn: models.streamFn(this.settings),
      initialState: { systemPrompt: '', model: models.model(this.settings()), tools: [], messages: [] },
      toolExecution: 'sequential',
    });
    this.agent.subscribe((event: AgentEvent) => {
      if (event.type === 'message_end' || event.type === 'agent_end') this.persist();
    });
  }

  get streaming() { return this.agent.state.isStreaming; }
  subscribe(listener: (event: AgentEvent) => void) { return this.agent.subscribe(listener); }
  problems() { return models.problems(this.settings()); }

  /** 刷新模型、工具、提示词，然后开跑。 */
  private async prepare() {
    const pages = this.hub.list();
    const ctx = { hub: this.hub, pages };
    const [page, own] = await Promise.all([pageTools(this.hub), Promise.resolve(this.profile.tools?.(ctx) ?? [])]);
    this.agent.state.model = models.model(this.settings());
    this.agent.state.tools = [...page, ...own];
    this.agent.state.systemPrompt = systemPromptOf(this.profile, { hub: this.hub, pages: this.hub.list() });
  }

  async prompt(text: string) { await this.prepare(); await this.agent.prompt(text); }
  async continue() { await this.prepare(); await this.agent.continue(); }
  abort() { this.agent.abort(); }

  /** 每条消息结束都落盘。bump=false 只写回补齐的结果，不改更新时间（旧会话不能因为被打开而变成「刚刚打断」）。 */
  persist(bump = true) {
    const messages = this.agent.state.messages;
    if (!messages.length) return;
    const session = this.session;
    const first = messages.find((m: any) => m.role === 'user');
    if (session.title === '新对话' && first) session.title = store.userText(first).replace(/\s+/g, ' ').slice(0, 40) || '新对话';
    for (const p of this.hub.list()) {
      if (!session.pages.some((x) => x.bizId === p.info.bizId && x.url === p.info.url)) session.pages.push({ bizId: p.info.bizId, url: p.info.url, title: p.info.title });
    }
    session.pages = session.pages.slice(-10);
    if (bump) session.updatedAt = Date.now();
    session.messages = messages;
    store.setCurrentId(session.id);
    this.onSaved?.(session);
    void store.save(session).catch((e) => console.warn('[mindwire] 会话保存失败', e));
  }

  /** 换到一个已保存的会话。 */
  load(next: store.Session): Loaded {
    const { messages, interrupted, repaired } = store.repair(next.messages);
    this.session = { ...next, agent: store.agentOf(next), messages };
    this.agent.state.messages = messages;
    store.setCurrentId(this.session.id);
    if (interrupted) this.persist(false);
    // 有调用结果未知（补了 INTERRUPTED）就交给用户决定，避免模型在没人看着时补做写操作
    return { interrupted, repaired, autoResume: interrupted && !repaired && Date.now() - next.updatedAt < AUTO_RESUME_MS };
  }

  fresh() {
    if (this.streaming) return;
    this.session = store.newSession(this.profile.id);
    this.agent.state.messages = [];
    store.setCurrentId(null);
  }

  /**
   * 启动时找回该接着用的会话：threadId 指定的 → 本标签页（或本页 pageId）正在用的 → 这个智能体最近一次的。
   * recent=false 用于按页绑定：这页没绑过会话就是新对话，不把别的页的对话带过来。bizId 限定「最近一次」只找这个业务的。
   */
  async restore(options: { threadId?: string; recent?: boolean; bizId?: string } = {}): Promise<store.Session | undefined> {
    const mine = (s?: store.Session) => s && store.agentOf(s) === this.profile.id ? s : undefined;
    for (const id of [options.threadId, store.currentId()]) {
      const s = id ? mine(await store.get(id)) : undefined;
      if (s) return s;
    }
    if (options.recent === false) return undefined;
    const recent = (await store.list(this.profile.id)).find((s) => !options.bizId || s.pages.some((p) => p.bizId === options.bizId));
    return recent ? mine(await store.get(recent.id)) : undefined;
  }
}
