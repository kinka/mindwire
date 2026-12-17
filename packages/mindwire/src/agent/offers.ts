// 「下一步」按钮：模型提议、用户决定。超出这次要求的工作（同样的改动用到别处、顺手补一份图表）不擅自做，
// 而是在本轮最后摆出 1–3 个按钮，用户点了才作为下一条消息发回来。
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { unwrapArgs } from './args.ts';
import { t } from '../core/i18n.ts';

export type Offer = { label: string; message: string };
export const OFFER_TOOL = 'offer_next';

const DESCRIPTION = 'Show the user 1–3 buttons, each a follow-up they can start with one click. Use it as the LAST step of a turn to propose work that goes beyond what was asked — applying the change just made to similar items, a natural next task — instead of doing it unasked. Say in your reply what you propose and why; the buttons only carry it out. Each message is sent back to you verbatim as the user\'s next message, so write it as a complete instruction naming the exact targets. Do not act on the options yourself.';

export function offerTool(show: (offers: Offer[]) => void, description = DESCRIPTION): AgentTool<any> {
  return {
    name: OFFER_TOOL, label: t('提议下一步', 'Suggesting next steps'), description,
    // 纯 JSON Schema：不为一个工具引 pi-ai 主入口（会带上全部 provider）
    parameters: {
      type: 'object', required: ['options'],
      properties: {
        options: {
          type: 'array', minItems: 1, maxItems: 3,
          items: {
            type: 'object', required: ['label', 'message'],
            properties: {
              label: { type: 'string', minLength: 1, maxLength: 24, description: '按钮文字，说清动作和范围' },
              message: { type: 'string', minLength: 1, maxLength: 600, description: '点击后作为用户消息发送的完整指令' },
            },
          },
        },
      },
    } as any,
    async execute(_id, params: any) {
      const offers = offersOf(params);
      if (!offers.length) throw new Error('options needs 1–3 entries, each with a label and a message');
      show(offers);
      return { content: [{ type: 'text', text: `已向用户展示 ${offers.length} 个按钮。不要执行其中任何一项，现在结束本轮，等用户选择。` }], details: {} };
    },
  };
}

/** 调用参数里的按钮，清洗过；恢复历史会话时也用它重画按钮。 */
export function offersOf(input: any): Offer[] {
  const args = unwrapArgs(input, ['options']) as any;
  const list: unknown[] = Array.isArray(args?.options) ? args.options : [];
  return list.filter((o: any) => typeof o?.label === 'string' && typeof o?.message === 'string' && o.label.trim() && o.message.trim())
    .slice(0, 3).map((o: any) => ({ label: o.label.trim().slice(0, 24), message: o.message.trim().slice(0, 600) }));
}

/** 一段对话最后一轮提出的按钮（新的用户消息作废之前的）。 */
export function lastOffers(messages: readonly any[]): Offer[] {
  let offers: Offer[] = [];
  for (const m of messages) {
    if (m.role === 'user') offers = [];
    else if (m.role === 'assistant' && Array.isArray(m.content)) for (const c of m.content) if (c?.type === 'toolCall' && c.name === OFFER_TOOL) offers = offersOf(c.arguments);
  }
  return offers;
}
