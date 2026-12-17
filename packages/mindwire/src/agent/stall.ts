// 模型中断：一轮正常结束，却既没有回复正文，也没有发出工具调用。
// 常见于工具调用不稳的模型：把调用当文字写进思考过程（<toolcall>{…}</toolcall>），实际什么也没发出去。
import type { Agent, AgentMessage } from '@earendil-works/pi-agent-core';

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
