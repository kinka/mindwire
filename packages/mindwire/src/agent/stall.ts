// 模型中断：一轮正常结束，却既没有回复正文，也没有发出工具调用。
// 常见于工具调用不稳的模型：把调用当文字写进思考过程（<toolcall>{…}</toolcall>），实际什么也没发出去。
// 另一种是说了没做：正文以「我现在去登记等待」收尾，却没有跟着发出调用（见 promisesAction）。
import type { Agent, AgentMessage } from '@earendil-works/pi-agent-core';
import { t } from '../core/i18n.ts';

/** 把调用写成了文字、并且以它收尾的正文 */
const WRITTEN_CALL = /<\/(?:tool_?calls?|function_?calls?)>\s*$/i;
/** 一次运行里最多自动补救几回 */
const MAX_RECOVERIES = 5;

const NUDGE = '<retry-context>\n你上一次回复是空的：没有正文，也没有真正发出工具调用（写在思考或正文里的 <toolcall> 文字不会被执行）。请接着做：需要操作就用工具调用接口真正发起调用；已经完成就直接用文字回复用户。\n</retry-context>';

export function isStalled(message: unknown): boolean {
  const m = message as { role?: string; stopReason?: string; content?: Array<{ type: string; text?: string }> } | undefined;
  if (m?.role !== 'assistant' || m.stopReason !== 'stop' || !Array.isArray(m.content)) return false;
  if (m.content.some((c) => c.type === 'toolCall')) return false;
  const text = m.content.flatMap((c) => c.type === 'text' ? [c.text ?? ''] : []).join('').trim();
  return !text || WRITTEN_CALL.test(text);
}

/** 丢掉末尾没有内容的回复，回到上一条用户消息或工具结果。返回还能不能接着跑。 */
export function dropStalled(agent: Agent): boolean {
  while (isStalled(agent.state.messages.at(-1))) agent.state.messages = agent.state.messages.slice(0, -1);
  const last = agent.state.messages.at(-1) as { role?: string } | undefined;
  return !!last && last.role !== 'assistant';
}

/**
 * 中断了就让模型重发：丢掉空回复，附一句提醒（只发给模型，不进会话）再接着跑。
 * 已执行的工具不会重跑。重发后没有任何进展就停下，交给调用方提示用户。
 */
export async function recoverStalled(agent: Agent, done: () => boolean = () => false): Promise<void> {
  let from = -1;
  for (let i = 0; i < MAX_RECOVERIES && !done() && isStalled(agent.state.messages.at(-1)); i++) {
    const at = agent.state.messages.length - 1;
    if (at === from) return;
    from = at;
    if (!dropStalled(agent)) return;
    const transform = agent.transformContext;
    let nudged = false;
    agent.transformContext = async (messages, signal) => {
      const out = transform ? await transform(messages, signal) : messages;
      if (nudged) return out;
      nudged = true;
      return [...out, { role: 'user', content: [{ type: 'text', text: NUDGE }], timestamp: Date.now() } as AgentMessage];
    };
    try { await agent.continue(); } finally { agent.transformContext = transform; }
  }
}

/** 「我现在就去做某事」。要求有「我」和表示马上的词，避免把建议、总结当成承诺 */
const PROMISE_ZH = /(?:我(?:现在|这就|马上|接下来|先)|(?:现在|接下来|下面|这就)我)(?:就|来|去|先|再|会|要|将|开始|继续)*(?:登记|注册|设置|调用|启动|执行|运行|读取|查询|查看|检查|核实|点击|选择|打开|填写|提交|等待|重试|继续|获取|刷新|切换|跳转|处理)/;
const PROMISE_EN = /\b(?:I(?:'|’)ll now|I will now|I(?:'|’)m going to|now I(?:'|’)ll|let me(?: now)?)\s+(?:register|set|call|start|run|read|query|check|verify|click|select|open|fill|submit|wait|retry|continue|fetch|refresh|switch)\b/i;
/** 在等用户拿主意，不是自己接着做 */
const ASKS_USER = /[?？]|吗|如果|需要的话|是否|要不要|等(?:待)?[你您]|[你您]的?(?:回复|确认|选择|决定|指示|同意|点|选|告诉|提供|登录)|\b(?:if|would you|your|once you|you can|let me know)\b/i;

/** 正文最后一句说马上要做某个操作，这一轮却没有发出任何调用就结束了。 */
export function promisesAction(message: unknown): boolean {
  const m = message as { role?: string; stopReason?: string; content?: Array<{ type: string; text?: string }> } | undefined;
  if (m?.role !== 'assistant' || m.stopReason !== 'stop' || !Array.isArray(m.content) || m.content.some((c) => c.type === 'toolCall')) return false;
  const text = m.content.flatMap((c) => c.type === 'text' ? [c.text ?? ''] : []).join('').replace(/（[^（）]*）|\([^()]*\)/g, '');
  const last = text.match(/[^。！!？?\n]+[。！!？?]*/g)?.map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s)).at(-1) ?? '';
  return (PROMISE_ZH.test(last) || PROMISE_EN.test(last)) && !ASKS_USER.test(last);
}

/** 提醒模型把刚才说的做掉。原来的回复用户已经看到，所以保留，提醒作为隐藏上下文接在后面。 */
export const promiseNudge = (): AgentMessage => ({
  role: 'user', timestamp: Date.now(),
  content: [
    { type: 'text', text: t('自动提醒 · 刚才说的操作还没有执行', 'Automatic reminder · the action just announced has not run') },
    { type: 'text', text: '<retry-context>\n这条消息是程序自动发的，不是用户说的话。你上一次回复说马上要做某个操作，但没有发出工具调用，所以什么都没有发生。确实要做就现在用工具调用接口真正发起，不用重复刚才的说明；其实不需要操作的话，用一句话说明现状即可。不要借此做用户没有要求的事。\n</retry-context>' },
  ],
}) as AgentMessage;
