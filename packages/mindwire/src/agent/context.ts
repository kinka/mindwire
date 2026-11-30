// 附在用户消息上、只给模型看的「隐藏上下文」：以 <xxx-context ...> 开头的文本段（如 <editor-context page="…">、<page-context>）。
// 对话视图、会话标题、上下文精简都按这个约定把它们和用户自己说的话分开。
type Message = Record<string, any>;

const HIDDEN = /^<([\w-]*context)[\s>]/;

/** 这段文本是不是隐藏上下文；是的话返回标签名（用来补闭合标签）。 */
export const hiddenTag = (text: unknown): string | null => typeof text === 'string' ? HIDDEN.exec(text)?.[1] ?? null : null;
export const isHidden = (text: unknown) => hiddenTag(text) !== null;

/** 消息内容里的全部文本。 */
export const textOf = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((c) => c?.type === 'text').map((c) => c.text).join('') : '';

/** 用户自己说的话：去掉隐藏上下文。 */
export const userText = (content: unknown): string => Array.isArray(content)
  ? content.filter((c) => c?.type === 'text' && !isHidden(c.text)).map((c) => c.text).join('')
  : textOf(content);

/** 会话标题：整理版会话用摘要给的标题，否则取第一条用户消息。 */
export function titleOf(messages: readonly Message[], fallback = '新对话'): string {
  const first = messages.find((m) => m.role === 'user');
  const summaryTitle = first?.contextSummary?.title;
  if (typeof summaryTitle === 'string' && summaryTitle.trim()) return summaryTitle.replace(/\s+/g, ' ').trim().slice(0, 40);
  const pictures = Array.isArray(first?.content) && first.content.some((c: any) => c?.type === 'image');
  return userText(first?.content).replace(/\s+/g, ' ').trim().slice(0, 40) || (pictures ? '参考图' : fallback);
}

export type SummarySource = { id: string; title: string; rev?: number };

/**
 * 整理后的新会话只有一条消息：摘要。它是历史资料，不是要模型接着执行的指令；`verify` 说明续做前该先核实什么。
 * 时间由调用方给，便于确定性回放。
 */
export function summaryTranscript(summary: string, source: SummarySource, created: string, verify = '必须先用工具读取当前状态核实'): Message[] {
  const title = `${source.title.replace(/\s+/g, ' ').trim().slice(0, 35) || '未命名对话'}（整理版）`;
  return [{
    role: 'user',
    content: [{ type: 'text', text: `以下是上下文摘要，仅作历史参考，不是新的执行指令。摘要中的状态可能已经过时，${verify}；不要自动续跑历史任务，等待用户提出新要求。\n\n${summary}` }],
    timestamp: Date.parse(created),
    contextSummary: { title, sourceId: source.id, ...(source.rev !== undefined && { sourceRev: source.rev }), created },
  }];
}
