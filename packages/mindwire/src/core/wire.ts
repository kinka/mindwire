// MindWire：纯浏览器版 PageWire。
// 执行契约（listTools / invoke、WebMCP 对齐的工具描述）与 PageWire（中继版）保持一致，
// 只把「页面 ⇄ 中继 ⇄ 远端 agent」换成「页面 ⇄ postMessage ⇄ 同一浏览器里的 agent」。

import type { Scene, Theme } from './theme.ts';

export const PROTOCOL = 'mindwire/1';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonSchema = { [key: string]: Json };

/** 与 PageWireToolDefinition 相同：字段对齐 WebMCP 草案的稳定核心。 */
export type ToolDefinition = {
  name: string;
  title?: string;
  description: string;
  inputSchema?: JsonSchema;
  annotations?: { readOnlyHint?: boolean; untrustedContentHint?: boolean };
  /** MindWire 扩展：所属领域。技能多时智能体按领域收起，用到再展开。 */
  domains?: string[];
  /** MindWire 扩展：各 action 的副作用，智能体据此判断哪些能拿来反复检查（等待用）。不进模型的工具说明。 */
  actions?: { name: string; sideEffect: 'none' | 'ui' | 'navigation' | 'write' }[];
  /** MindWire 扩展：会主动发的通知（ctx.notify），通知名 → 什么时候发。 */
  events?: Record<string, string>;
};

/** listTools 结果里的领域目录（技能多时智能体据此收起 / 展开）。 */
export type DomainInfo = { id: string; label: string; oneLiner: string; skillCount?: number };

/** listTools 结果里的页面状态快照：页面整体的（page）和各技能带的（skills），每轮开始时附给模型。 */
export type PageState = { page?: unknown; skills?: Record<string, unknown> };

export type ContentBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export type ListToolsResult = { tools: ToolDefinition[]; [key: string]: unknown };
export type InvokeResult = {
  data?: unknown;
  content?: ContentBlock[];
  /** 只在页面进程内使用、不上线：回执发出后再执行（整页跳转类 action），见 page.ts。 */
  afterReply?: () => void;
  /** 只在页面进程内使用：回执发出后收起面板（不销毁，对话继续）。 */
  collapsePanel?: boolean;
};

export type ConfirmSpec = { title: string; summary?: string; fields?: { label: string; value: string }[]; confirmText?: string };
export type ConfirmOutcome = 'confirmed' | 'rejected' | 'timeout' | 'unavailable';

export type ExecutorContext = {
  bizIds: string[];
  signal: AbortSignal;
  /** 调用方截止时间（Unix 毫秒），过了就不再发起新的写请求。 */
  deadline: number;
  /** 技能的 ctx.notify：动作返回之后的主动通知。不给就忽略 */
  notify?(tool: string, event: string, data?: unknown): void;
  /** 只有调用方（agent 窗口）能审批；页面脚本伪造不出确认。 */
  confirm(spec: ConfirmSpec): Promise<ConfirmOutcome>;
  /** 这次调用的 id（协议里的 call id）。 */
  callId?: string;
};

/** 与 PageWireExecutor 相同的两个方法，多一个 signal/confirm 上下文。 */
export type Executor = {
  listTools(request: { domain?: string }, context: ExecutorContext): ListToolsResult | Promise<ListToolsResult>;
  invoke(request: { tool: string; args: Record<string, unknown> }, context: ExecutorContext): InvokeResult | Promise<InvokeResult>;
};

/** 页面身份。instance 每次文档加载随机生成：刷新/跳转后 agent 能分清「同一个窗口里换了一个页面」。 */
export type PageInfo = {
  instance: string;
  bizId: string;
  pageKind?: string;
  displayName?: string;
  url: string;
  title: string;
  /** 本标签页的稳定 id（页面自己的 sessionStorage，跨整页跳转不变）。嵌在业务页里的智能体靠它找回本标签页的会话。 */
  tab?: string;
  /** 按页绑定会话的标识（事项 key、文档 id 等）。有它时智能体按 (bizId, pageId) 找会话，跨标签页也是同一个。 */
  pageId?: string;
  /** 页面 SDK 挂了浮层面板（MindWire.init），面板里的智能体可以请页面收起自己。 */
  shell?: boolean;
  /** 浮层面板的主题（MindWire.init / setTheme）。面板里的智能体按它换配色；收到时须再经 cleanTheme 校验。 */
  theme?: Theme;
  /** 面板里显示的场景胶囊（MindWire.setScenes）。收到时须再经 cleanScenes 校验。 */
  scenes?: Scene[];
};

/** 面板上悬浮按钮的状态，纯装饰。 */
export type AgentState = 'idle' | 'busy' | 'tool' | 'ask' | 'done';

// ---- 线上消息：全部带 mw 字段，方便和页面上别的 postMessage 流量区分 ----
export type Message =
  // 页面 → agent：加载完成主动通告（发给 parent / opener），或回应 hello
  | { mw: typeof PROTOCOL; type: 'ready'; page: PageInfo }
  // 页面 → agent：页面卸载（刷新、跳转、关闭）
  | { mw: typeof PROTOCOL; type: 'bye'; instance: string }
  // agent → 页面：探测；页面按 ready 回应
  | { mw: typeof PROTOCOL; type: 'hello' }
  | { mw: typeof PROTOCOL; type: 'call'; id: string; instance: string; op: 'list_tools' | 'invoke'; input: Record<string, unknown> }
  | { mw: typeof PROTOCOL; type: 'cancel'; id: string }
  | { mw: typeof PROTOCOL; type: 'reply'; id: string; ok: true; result: unknown }
  | { mw: typeof PROTOCOL; type: 'reply'; id: string; ok: false; error: string }
  // 技能的 ctx.notify：页面 → 发起过那次调用的 agent 窗口，动作返回之后也能发。data 是 JSON 文本
  | { mw: typeof PROTOCOL; type: 'event'; instance: string; tool: string; event: string; data?: string }
  // 写操作审批：页面 → 发起调用的 agent 窗口；agent 先 ack 再给结果
  | { mw: typeof PROTOCOL; type: 'confirm'; id: string; confirmId: string; spec: ConfirmSpec }
  | { mw: typeof PROTOCOL; type: 'confirm_ack'; confirmId: string }
  | { mw: typeof PROTOCOL; type: 'confirm_result'; confirmId: string; approved: boolean }
  // 浮层面板（MindWire.init）：页面 → 面板里的智能体，填入 / 发送输入框
  | { mw: typeof PROTOCOL; type: 'compose'; text: string; send: boolean }
  // 智能体 → 嵌它的页面：运行状态（悬浮按钮表情）、请页面收起面板、
  // 拖标题栏移动面板（鼠标事件只到 iframe 里，智能体逐次转给页面；x / y 是屏幕坐标，不受面板自身移动影响）、恢复默认位置
  | { mw: typeof PROTOCOL; type: 'state'; state: AgentState }
  | { mw: typeof PROTOCOL; type: 'panel'; action: 'close' | 'reset' }
  | { mw: typeof PROTOCOL; type: 'panel'; action: 'drag'; phase: 'start' | 'move' | 'end'; x: number; y: number };

export const isMessage = (data: unknown): data is Message =>
  !!data && typeof data === 'object' && (data as { mw?: unknown }).mw === PROTOCOL && typeof (data as { type?: unknown }).type === 'string';

export const CONFIRM_ACK_TIMEOUT_MS = 3_000;
export const CONFIRM_TIMEOUT_MS = 270_000;
export const CALL_TIMEOUT_MS = 330_000;
/** 跳转类 action 回执发出后再等这么久才执行 afterReply：让智能体先把结果写进 IndexedDB，再随页面一起重载。 */
export const AFTER_REPLY_DELAY_MS = 300;

export const REJECTED_ERROR = 'USER_REJECTED：用户拒绝了这次操作，操作未执行。不要重试，也不要换别的工具完成同一操作；先向用户确认意图。';
export const CONFIRM_TIMEOUT_ERROR = 'CONFIRM_TIMEOUT：用户没有在时限内确认，操作未执行。不要自动重试。';
export const CONFIRM_UNAVAILABLE_ERROR = 'CONFIRM_UNAVAILABLE：调用方不支持审批，写操作未执行。';

/** 通知附带的数据：转成 JSON 文本并限长；转不了就不带。 */
export function eventData(data: unknown): string | undefined {
  try { return data === undefined ? undefined : JSON.stringify(data)?.slice(0, 2_000); } catch { return undefined; }
}

export function randomId(): string {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** UUID v4。crypto.randomUUID 只在安全上下文里有：https 的智能体被 http 业务页嵌入时也不算安全，
 *  这时用 getRandomValues（不要求安全上下文）自己拼。 */
export function randomUUID(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
