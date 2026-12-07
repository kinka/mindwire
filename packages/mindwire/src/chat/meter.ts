// 上下文用量：真实数字来自最后一次回复的 usage；精简器再补上为了塞进窗口把较早历史缩了多少。
import type { Settings } from '../agent/model.ts';
import { budget } from '../agent/trim.ts';
import { h } from './dom.ts';
import { lang, t } from '../core/i18n.ts';

export const tokens = (n: number) => n >= 1e6 ? `${+(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : n >= 1000 ? `${+(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n);
const pct = (a: number, b: number) => `${b ? Math.round(a / b * 100) : 0}%`;

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite?: number; reasoning?: number };
export type MeterStats = {
  /** 上次请求占用的上下文 */
  used: number;
  size: number;
  level: '' | 'warn' | 'full';
  last: Usage;
  turn: { read: number; all: number; n: number };
  total: { input: number; read: number; write: number; output: number; reasoning: number; n: number };
};

/** 没有带 usage 的回复就返回 null（新会话、旧版本存下的会话）。 */
export function meterStats(messages: readonly any[], s: Pick<Settings, 'contextWindow' | 'maxTokens'>): MeterStats | null {
  const at = messages.findLastIndex((m) => m.role === 'assistant' && (m.usage?.input || m.usage?.cacheRead));
  const last = messages[at]?.usage as Usage | undefined;
  if (!last) return null;
  const used = last.input + last.cacheRead + (last.cacheWrite ?? 0), size = s.contextWindow;
  // 本轮各次请求的缓存命中：历史刚被截过一刀会在这里表现为一次下降
  const start = messages.slice(0, at).findLastIndex((m) => m.role === 'user');
  const turn = messages.slice(start + 1, at + 1).filter((m) => m.role === 'assistant' && m.usage).reduce((t, m) => ({
    read: t.read + (m.usage.cacheRead ?? 0), all: t.all + m.usage.input + (m.usage.cacheRead ?? 0) + (m.usage.cacheWrite ?? 0), n: t.n + 1 }), { read: 0, all: 0, n: 0 });
  const total = messages.filter((m) => m.role === 'assistant' && m.usage).reduce((t, m) => ({
    input: t.input + m.usage.input, read: t.read + (m.usage.cacheRead ?? 0), write: t.write + (m.usage.cacheWrite ?? 0),
    output: t.output + m.usage.output, reasoning: t.reasoning + (m.usage.reasoning ?? 0), n: t.n + 1 }), { input: 0, read: 0, write: 0, output: 0, reasoning: 0, n: 0 });
  const level = used + s.maxTokens > size ? 'full' : used > budget(s as Settings) * 0.8 ? 'warn' : '';
  return { used, size, level, last, turn, total };
}

export type MeterNotes = {
  /** 较早轮次被精简时，被省略的全文在哪（例如「被省略的工具输出全文在 /work/.history」） */
  trimmed?: string;
  /** 会话总量后面补一句（例如「生图另计」） */
  billing?: string;
};

/** 画到 el 里；trim 是精简器上次的结果（Trimmer.last）。 */
export function renderMeter(el: HTMLElement, messages: readonly any[], s: Settings, trim: { turns: number; full: number; sent: number } | null | undefined, notes: MeterNotes = {}) {
  const stats = meterStats(messages, s);
  if (!stats) { el.hidden = true; return; }
  const { used, size, last, turn, total } = stats;
  const sent = total.input + total.read + total.write;
  el.hidden = false;
  el.className = 'mw-meter' + (stats.level ? ' ' + stats.level : '');
  // 悬停 / 聚焦时展开的说明，不用 title（出得慢或者不出）
  const detail = lang() === 'zh' ? [
    `上次请求：新输入 ${tokens(last.input)}，缓存命中 ${tokens(last.cacheRead)}${last.cacheWrite ? `，写入缓存 ${tokens(last.cacheWrite)}` : ''}，输出 ${tokens(last.output)}；缓存命中率 ${pct(last.cacheRead, used)}`,
    ...(turn.all ? [`本轮 ${turn.n} 次请求：共输入 ${tokens(turn.all)}，缓存命中 ${tokens(turn.read)}（${pct(turn.read, turn.all)}）`] : []),
    `本会话 ${total.n} 次请求共 ${tokens(sent + total.output)}：输入 ${tokens(sent)}（新输入 ${tokens(total.input)}，缓存命中 ${tokens(total.read)}${total.write ? `，写入缓存 ${tokens(total.write)}` : ''}；命中率 ${pct(total.read, sent)}），输出 ${tokens(total.output)}${total.reasoning ? `（含思考 ${tokens(total.reasoning)}）` : ''}${notes.billing ? `；${notes.billing}` : ''}`,
    `上下文窗口 ${tokens(size)}，其中预留输出 ${tokens(s.maxTokens)}`,
    ...(trim?.turns ? [`完整历史约 ${tokens(trim.full)}，精简后约 ${tokens(trim.sent)}${notes.trimmed ? `；${notes.trimmed}` : ''}`] : []),
  ] : [
    `Last request: new input ${tokens(last.input)}, cache hit ${tokens(last.cacheRead)}${last.cacheWrite ? `, cache write ${tokens(last.cacheWrite)}` : ''}, output ${tokens(last.output)}; cache hit rate ${pct(last.cacheRead, used)}`,
    ...(turn.all ? [`This turn, ${turn.n} requests: input ${tokens(turn.all)}, cache hit ${tokens(turn.read)} (${pct(turn.read, turn.all)})`] : []),
    `This conversation, ${total.n} requests, ${tokens(sent + total.output)} in all: input ${tokens(sent)} (new ${tokens(total.input)}, cache hit ${tokens(total.read)}${total.write ? `, cache write ${tokens(total.write)}` : ''}; hit rate ${pct(total.read, sent)}), output ${tokens(total.output)}${total.reasoning ? ` (reasoning ${tokens(total.reasoning)})` : ''}${notes.billing ? `; ${notes.billing}` : ''}`,
    `Context window ${tokens(size)}, ${tokens(s.maxTokens)} reserved for output`,
    ...(trim?.turns ? [`Full history about ${tokens(trim.full)}, trimmed to about ${tokens(trim.sent)}${notes.trimmed ? `; ${notes.trimmed}` : ''}`] : []),
  ];
  const bar = h('i'); bar.style.width = `${Math.min(100, used / size * 100).toFixed(1)}%`;
  el.replaceChildren(h('span', { class: 'mw-meter-bar' }, bar),
    t(`上下文 ${tokens(used)} / ${tokens(size)}`, `Context ${tokens(used)} / ${tokens(size)}`) + (turn.all ? t(` · 缓存 ${pct(turn.read, turn.all)}`, ` · cache ${pct(turn.read, turn.all)}`) : '') + t(` · 会话共 ${tokens(sent + total.output)}`, ` · total ${tokens(sent + total.output)}`) + (trim?.turns ? t(` · 较早 ${trim.turns} 轮已精简`, ` · ${trim.turns} earlier turns trimmed`) : ''),
    h('div', { class: 'mw-meter-tip', role: 'tooltip' }, ...detail.map((line) => h('div', {}, line))));
}
