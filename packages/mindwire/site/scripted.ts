// 演示模式的「脚本模型」：不连真实模型，按用户的话和工单 Demo 的技能走固定剧本。
// 让没有 Key 的访客也能完整看一遍：查询 → 审批卡 → 写入 → 页面高亮，以及操作界面：选中一行、代填表单（用户自己提交）。技能调用、审批、页面联动都是真的，只有「模型」是假的。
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
  const quoted = /[『「“‘"']([^』」”’"']{1,80})[』」”’"']/.exec(text)?.[1];
  if (quoted) return quoted.trim();
  return /(?:titled|called|标题为|标题是|叫)\s*[:：]?\s*(.{1,80}?)(?:[，,。.]|的\s*P\d|$)/i.exec(text)?.[1]?.trim();
}

export function plan(context: Context): Reply {
  const messages = context.messages as any[];
  let u = messages.length - 1;
  while (u >= 0 && messages[u].role !== 'user') u--;
  const said = u >= 0 ? firstText(messages[u].content) : '';
  // 页面每轮上报的状态（隐藏上下文，排在用户的话后面）：用户说「这张」时，指的是页面上选中的那张
  const hidden = u >= 0 && Array.isArray(messages[u].content) ? messages[u].content.filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('\n') : '';
  const selected = /"selected":\{"id":"(T-\d+)"/.exec(hidden)?.[1];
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
    // 审批被拒绝 / 超时：notSubmitted 把它包成 ok 的结果，数据里是 outcome: 'not_submitted'
    if (data?.outcome === 'not_submitted') return { text: t('好，没有执行，页面上什么都没改。', "OK, nothing was done; the page wasn't changed.") };
    if (action === 'close' && data?.already) return { text: t(`**${data.id}** 本来就是关闭的。`, `**${data.id}** was already closed.`) };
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
    if (action === 'fill') return { text: t(`表单已经填好，黄框是我填的。检查一下，没问题就点${ui('提交', 'Submit')}：提交由你来点，我不会替你点。`, `The form is filled in; the yellow fields are mine. Check them and click ${ui('提交', 'Submit')} yourself. I won't submit it for you.`) };
    if (action === 'select') {
      const row = data?.selected as Row | null;
      return { text: row ? t(`已选中 **${row.id}**「${row.title}」，详情在列表下方。可以接着说「关闭这张」。`, `Selected **${row.id}** "${row.title}"; details are below the list. Now try "close this one".`) : t('已取消选中。', 'Selection cleared.') };
    }
    if (action === 'close') return { text: t(`已关闭 **${data?.id}**。`, `Closed **${data?.id}**.`) };
    if (action === 'goto') return { text: t('已切到统计页。', 'Switched to the stats view.') };
    return { text: t('好了。', 'Done.') };
  }

  if (!tickets) return { text: t('演示模式只能操作工单 Demo：在左侧点「嵌入到本页」，或打开 demo/ 页面右下角的 ✦。', `Demo mode only drives the tickets demo: click ${ui('嵌入到本页', 'Embed here')} on the left, or open the ✦ on the demo/ page.`) };
  const id = /T-\d+/i.exec(said)?.[0]?.toUpperCase();
  if (view && /帮我填|代填|填一下|填个|草稿|先别(建|提交)|\bfill\b|\bdraft\b/i.test(said)) {
    const priority = /\bP[0-2]\b/i.exec(said)?.[0]?.toUpperCase();
    return { call: { name: view, arguments: { action: 'fill', params: { title: titleOf(said) ?? t('检查导出', 'Check export'), ...(priority ? { priority } : {}) } } } };
  }
  if (/新建|建一张|创建|\bcreate\b|\bnew ticket\b|\badd\b/i.test(said)) {
    const title = titleOf(said) ?? t('检查导出', 'Check export');
    const priority = /\bP[0-2]\b/i.exec(said)?.[0]?.toUpperCase() ?? 'P2';
    return { call: { name: tickets, arguments: { action: 'create', params: { title, priority } } } };
  }
  if (/关闭|关掉|\bclose\b/i.test(said)) {
    const target = id ?? (/这张|这个|当前|选中|\bthis\b|\bselected\b/i.test(said) ? selected : undefined);
    if (target) return { call: { name: tickets, arguments: { action: 'close', params: { id: target } } } };
    if (/这张|这个|当前|选中|\bthis\b|\bselected\b/i.test(said)) return { text: t('页面上还没有选中工单：先在列表里点一行，或者说「打开 T-101」。', 'No ticket is selected on the page yet. Click a row, or say "open T-101".') };
  }
  if (id && view && /打开|选中|查看|详情|\bopen\b|\bselect\b|\bdetails?\b/i.test(said)) return { call: { name: view, arguments: { action: 'select', params: { id } } } };
  if (id && view && /高亮|定位|\bhighlight\b|\bshow\b/i.test(said)) return { call: { name: view, arguments: { action: 'highlight', params: { id } } } };
  if (view && /统计|\bstats?\b|\bstatistics\b/i.test(said)) return { call: { name: view, arguments: { action: 'goto', params: { view: 'stats' } } } };
  if (/未关闭|没关|有哪些|列出|列表|工单|\bopen\b|\blist\b|\btickets?\b/i.test(said)) return { call: { name: tickets, arguments: { action: 'list', params: { status: 'open' } } } };
  return {
    text: t(
      '现在是演示模式（预设脚本，不连模型）。可以试试：\n\n- 有哪些未关闭的工单？\n- 建一张标题为『检查导出』的 P2 工单\n- 帮我填一张标题为『日志丢失』的 P1 工单，先别提交\n- 打开 T-102，再说「关闭这张」\n- 看看统计页\n\n想用真实模型，在右上角「模型设置」填自己的 Key。',
      `This is demo mode (scripted, no model). Try:\n\n- Which tickets are open?\n- Create a P2 ticket titled "Check export"\n- Fill in a P1 ticket titled "Logs go missing", don't submit it\n- Open T-102, then say "close this one"\n- Show the stats\n\nTo use a real model, put your own key in ${ui('模型设置', 'Model settings')} at the top right.`),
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
