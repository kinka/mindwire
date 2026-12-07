// 演示模式的「脚本模型」：不连真实模型，按用户的话和工单 Demo 的技能走固定剧本。
// 让没有 Key 的访客也能完整看一遍：查询 → 审批卡 → 写入 → 页面高亮。技能调用、审批、页面联动都是真的，只有「模型」是假的。
// 只认工单 Demo（tickets__tickets / tickets__view）；用户写英文就回英文。
import type { StreamFn } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream, type AssistantMessage, type Context } from '@earendil-works/pi-ai';
import { lang } from '../src/core/i18n.ts';

type Call = { name: string; arguments: { action: string; params?: Record<string, unknown> } };
type Reply = { text?: string; call?: Call };
type Row = { id: string; title: string; priority?: string; status?: string; assignee?: string };

const THINK_MS = 700;

/** 界面上的按钮名：按界面语言，不按回复语言（用户用英文提问但界面是中文时，要说中文按钮名）。 */
const ui = (zh: string, en: string) => (lang() === 'zh' ? `「${zh}」` : en);

const firstText = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? String(content.find((c: any) => c?.type === 'text')?.text ?? '') : '';

function parse(text: string): unknown { try { return JSON.parse(text); } catch { return undefined; } }

function titleOf(text: string): string | undefined {
  const quoted = /[『「“"']([^』」”"']{1,80})[』」”"']/.exec(text)?.[1];
  if (quoted) return quoted.trim();
  return /(?:titled|called|标题为|标题是|叫)\s*[:：]?\s*(.{1,80}?)(?:[，,。.]|的\s*P\d|$)/i.exec(text)?.[1]?.trim();
}

export function plan(context: Context): Reply {
  const messages = context.messages as any[];
  let u = messages.length - 1;
  while (u >= 0 && messages[u].role !== 'user') u--;
  const said = u >= 0 ? firstText(messages[u].content) : '';
  const en = !/[一-鿿]/.test(said);
  const t = (zh: string, english: string) => en ? english : zh;
  const tool = (skill: string) => context.tools?.find((x) => x.name.endsWith(`__${skill}`))?.name;
  const tickets = tool('tickets'), view = tool('view');

  // 本轮已经调过工具：看最后一个结果决定下一步
  const turn = messages.slice(u + 1);
  const result = [...turn].reverse().find((m) => m.role === 'toolResult');
  if (result) {
    const call = [...turn].reverse().find((m) => m.role === 'assistant')?.content?.find((c: any) => c.type === 'toolCall');
    const action = call?.arguments?.action as string | undefined;
    const text = firstText(result.content);
    if (result.isError) return { text: t(`没有完成：${text}`, `That did not go through: ${text}`) };
    const data = (result.details ?? parse(text)) as any;
    if (action === 'list') {
      const rows = (Array.isArray(data) ? data : []) as Row[];
      if (!rows.length) return { text: t('没有符合条件的工单。', 'No tickets match.') };
      const lines = rows.map((r) => { const meta = [r.priority, r.assignee].filter(Boolean).join(' · '); return `- **${r.id}** ${r.title}${en ? ` (${meta})` : `（${meta}）`}`; });
      return { text: t(`共 ${rows.length} 张：\n\n${lines.join('\n')}\n\n要新建一张，可以说「建一张标题为『检查导出』的 P2 工单」。`, `${rows.length} ticket(s):\n\n${lines.join('\n')}\n\nTry: create a P2 ticket titled "Check export".`) };
    }
    if (action === 'create' && data?.id) {
      if (view) return { call: { name: view, arguments: { action: 'highlight', params: { id: data.id } } } };
      return { text: t(`已新建 **${data.id}**「${data.title}」。`, `Created **${data.id}** "${data.title}".`) };
    }
    if (action === 'highlight') return { text: t(`已新建并在列表里高亮了 **${data?.highlighted}**。写操作要你确认才执行，刚才那张审批卡就是。`, `Created and highlighted **${data?.highlighted}**. Writes only run after you approve them; that was the approval card.`) };
    if (action === 'close') return { text: t(`已关闭 **${data?.id}**。`, `Closed **${data?.id}**.`) };
    if (action === 'goto') return { text: t('已切到统计页。', 'Switched to the stats view.') };
    return { text: t('好了。', 'Done.') };
  }

  if (!tickets) return { text: t('演示模式只能操作工单 Demo：在左侧点「嵌入到本页」，或打开 demo/ 页面右下角的 ✦。', `Demo mode only drives the tickets demo: click ${ui('嵌入到本页', 'Embed here')} on the left, or open the ✦ on the demo/ page.`) };
  const id = /T-\d+/i.exec(said)?.[0]?.toUpperCase();
  if (/新建|建一张|创建|\bcreate\b|\bnew ticket\b|\badd\b/i.test(said)) {
    const title = titleOf(said) ?? t('检查导出', 'Check export');
    const priority = /\bP[0-2]\b/i.exec(said)?.[0]?.toUpperCase() ?? 'P2';
    return { call: { name: tickets, arguments: { action: 'create', params: { title, priority } } } };
  }
  if (id && /关闭|关掉|\bclose\b/i.test(said)) return { call: { name: tickets, arguments: { action: 'close', params: { id } } } };
  if (id && view && /高亮|定位|\bhighlight\b|\bshow\b/i.test(said)) return { call: { name: view, arguments: { action: 'highlight', params: { id } } } };
  if (view && /统计|\bstats?\b|\bstatistics\b/i.test(said)) return { call: { name: view, arguments: { action: 'goto', params: { view: 'stats' } } } };
  if (/未关闭|没关|有哪些|列出|列表|工单|\bopen\b|\blist\b|\btickets?\b/i.test(said)) return { call: { name: tickets, arguments: { action: 'list', params: { status: 'open' } } } };
  return {
    text: t(
      '现在是演示模式（预设脚本，不连模型）。可以试试：\n\n- 有哪些未关闭的工单？\n- 建一张标题为『检查导出』的 P2 工单\n- 关闭 T-102\n- 看看统计页\n\n想用真实模型，在右上角「模型设置」填自己的 Key。',
      `This is demo mode (scripted, no model). Try:\n\n- Which tickets are open?\n- Create a P2 ticket titled "Check export"\n- Close T-102\n- Show the stats\n\nTo use a real model, put your own key in ${ui('模型设置', 'Model settings')} at the top right.`),
  };
}

/** 交给 startConsole 的 scripted.streamFn。 */
export const scriptedStream: StreamFn = (model, context) => {
  const stream = createAssistantMessageEventStream();
  const reply = plan(context);
  const message: AssistantMessage = {
    role: 'assistant', api: model.api, provider: model.provider, model: model.id || 'scripted-demo', timestamp: Date.now(),
    content: [
      ...(reply.text ? [{ type: 'text' as const, text: reply.text }] : []),
      ...(reply.call ? [{ type: 'toolCall' as const, id: `demo_${Date.now().toString(36)}`, name: reply.call.name, arguments: reply.call.arguments }] : []),
    ],
    stopReason: reply.call ? 'toolUse' : 'stop',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  setTimeout(() => {
    stream.push({ type: 'start', partial: { ...message, content: [] } });
    stream.push({ type: 'done', reason: message.stopReason as 'stop', message });
    stream.end();
  }, THINK_MS);
  return stream;
};
