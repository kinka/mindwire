// 会话存在本浏览器的 IndexedDB 里（按智能体 origin 天然隔离），不上传任何地方。
// 面板模式下业务页跳转会把智能体 iframe 一起重载：每条消息落盘、当前会话 id 记在 sessionStorage，重载后接着用。
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { userText as visibleText } from './context.ts';
import { t } from '../core/i18n.ts';
import { randomUUID } from '../core/wire.ts';

export type PageRef = { bizId: string; url: string; title: string };
/** agent 是智能体 profile id；旧会话没有这个字段，算 default。 */
export type Session = { id: string; agent?: string; title: string; createdAt: number; updatedAt: number; pages: PageRef[]; messages: AgentMessage[] };
export type SessionSummary = Omit<Session, 'messages'> & { count: number };

const DB = 'mindwire';
const STORE = 'sessions';
const CURRENT = 'mindwire.session';
export const KEEP_DAYS = 30;
export const KEEP_COUNT = 50;

let opening: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  return opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' }).createIndex('updatedAt', 'updatedAt');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { opening = null; reject(req.error); };
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const store = (await db()).transaction(STORE, mode).objectStore(STORE);
  return new Promise((resolve, reject) => {
    const req = run(store);
    store.transaction.oncomplete = () => resolve(req ? req.result : (undefined as T));
    store.transaction.onerror = () => reject(store.transaction.error);
    store.transaction.onabort = () => reject(store.transaction.error ?? new Error('IndexedDB 事务中止'));
  });
}

// 「本标签页正在用哪个会话」的指针。
// 顶层打开时放 sessionStorage；嵌在业务页里时，跨站 iframe 的 sessionStorage 跨父页跳转不可靠（实测会读到别的值），
// 改放 localStorage，按业务页发来的 tab id 区分标签页。
let slot: string | null = null;
export function useTab(tab: string) { slot = `${CURRENT}.${tab}`; }
export const currentId = () => slot ? localStorage.getItem(slot) : sessionStorage.getItem(CURRENT);
export const setCurrentId = (id: string | null) => {
  const area = slot ? localStorage : sessionStorage, key = slot ?? CURRENT;
  if (id) area.setItem(key, id); else area.removeItem(key);
};

export const get = (id: string) => tx<Session | undefined>('readonly', (s) => s.get(id));
export const remove = (id: string) => tx('readwrite', (s) => { s.delete(id); });
export const clear = async () => {
  await tx('readwrite', (s) => { s.clear(); });
  for (const key of Object.keys(localStorage)) if (key.startsWith(CURRENT + '.')) localStorage.removeItem(key);
};

// 写入串行：后发的一定覆盖先发的
let chain: Promise<unknown> = Promise.resolve();
export function save(session: Session): Promise<void> {
  // 结构化克隆会拒绝函数等不可克隆值；消息本来就是 JSON，先过一遍更保险
  const copy = JSON.parse(JSON.stringify(session)) as Session;
  const next = chain.catch(() => {}).then(() => tx('readwrite', (s) => { s.put(copy); }));
  chain = next;
  return next as Promise<void>;
}

export const agentOf = (s: Pick<Session, 'agent'>) => s.agent || 'default';

/** 最近更新的在前，同时清理过期和超量的会话（全部智能体一起算）。传 agent 只返回这个智能体的。 */
export async function list(agent?: string): Promise<SessionSummary[]> {
  const all = await tx<Session[]>('readonly', (s) => s.getAll());
  all.sort((a, b) => b.updatedAt - a.updatedAt);
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  const keep = all.filter((s, i) => i < KEEP_COUNT && s.updatedAt >= cutoff);
  const drop = all.filter((s) => !keep.includes(s));
  if (drop.length) await tx('readwrite', (s) => { for (const d of drop) s.delete(d.id); });
  return keep.filter((s) => !agent || agentOf(s) === agent).map(({ messages, ...rest }) => ({ ...rest, count: messages.length }));
}

export function newSession(agent = 'default', id: string = randomUUID()): Session {
  const now = Date.now();
  return { id, agent, title: t('新对话', 'New conversation'), createdAt: now, updatedAt: now, pages: [], messages: [] };
}

/** 用户自己说的话（不含隐藏上下文）。 */
export function userText(m: AgentMessage): string {
  return visibleText((m as { content?: unknown }).content);
}

/**
 * 会话存哪由宿主决定：默认本浏览器 IndexedDB（indexedDbStore），也可以是宿主自己的服务端。
 * save 返回实际存下的 id：服务端发现别的标签页也在写同一会话时可以另存一份（fork），运行时随之换 id。
 * save 失败必须 reject（整理上下文要靠它确认原会话已保存）；合并、去重、排队由实现自己做。
 */
export interface SessionStore {
  /** 新会话 id；服务端对 id 格式有要求时提供 */
  newId?(): string;
  /** 最近更新的在前；传 agent 只返回这个智能体的 */
  list(agent?: string): Promise<SessionSummary[]>;
  get(id: string): Promise<Session | undefined>;
  save(session: Session): Promise<string>;
  remove(id: string): Promise<void>;
  /** 本标签页正在用的会话 */
  currentId(): string | null;
  setCurrentId(id: string | null): void;
}

export const indexedDbStore: SessionStore = {
  list, get, currentId, setCurrentId,
  remove: async (id) => { await remove(id); },
  save: async (session) => { await save(session); return session.id; },
};

export const INTERRUPTED = 'INTERRUPTED：这次调用发出后智能体所在页面被刷新或跳转，没有收到结果。操作可能已经执行，也可能没有。写操作不要直接重试，先用只读查询核实当前状态。';

/**
 * 运行被打断时，最后一条 assistant 消息里的工具调用可能没有结果。
 * 补上「结果未知」的错误结果：模型接口要求每个 tool_use 都有 tool_result，模型也需要知道别盲目重试写操作。
 * 返回补齐后的消息、这一轮是否停在半路（可继续），以及补了几条「结果未知」。
 */
export function repair(messages: AgentMessage[]): { messages: AgentMessage[]; interrupted: boolean; repaired: number } {
  const out = [...messages];
  const before = out.length;
  const lastAssistant = out.map((m) => (m as any).role).lastIndexOf('assistant');
  if (lastAssistant >= 0) {
    const calls = ((out[lastAssistant] as any).content ?? []).filter((c: any) => c.type === 'toolCall');
    const answered = new Set(out.slice(lastAssistant + 1).filter((m: any) => m.role === 'toolResult').map((m: any) => m.toolCallId));
    for (const call of calls) {
      if (answered.has(call.id)) continue;
      out.push({ role: 'toolResult', toolCallId: call.id, toolName: call.name, content: [{ type: 'text', text: INTERRUPTED }], isError: true, timestamp: Date.now() } as AgentMessage);
    }
  }
  const last = out[out.length - 1] as any;
  // 停在用户消息或工具结果上 = 模型还欠一次回复
  return { messages: out, interrupted: !!last && (last.role === 'toolResult' || last.role === 'user'), repaired: out.length - before };
}
