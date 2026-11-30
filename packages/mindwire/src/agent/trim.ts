// Long sessions outgrow the model's window: every turn resends old tool outputs, page snapshots and encrypted
// reasoning. Once the estimate passes the budget, earlier turns are shrunk in the copy sent to the model only; the
// transcript the user sees and the saved session keep everything. Tools can be called again to read fresh state.
import { hiddenTag } from './context.ts';

type Message = Record<string, any>;
const KEEP = 600;   // characters of an old tool output, argument or page snapshot that stay
const TAIL = 8;     // messages of the current turn left whole when even that turn has to shrink

/** Rough token count: a CJK character is about one token, ASCII about a third of one. Encrypted reasoning is left out:
 *  providers drop it from earlier turns. Real usage calibrates this per model (see Trimmer). */
export function estimate(value: unknown): number {
  const text = typeof value === 'string' ? value : JSON.stringify(value, (k, v) => k === 'thinkingSignature' ? undefined : v) ?? '';
  let wide = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0x7f) wide++;
  return Math.ceil(wide + (text.length - wide) / 3);
}

/** What the request may hold: the window less the reply's reserve, with a margin for the estimate's error. */
export function budget(s: { contextWindow: number; maxTokens: number }): number {
  const room = s.contextWindow - s.maxTokens;
  return Math.floor((room > s.contextWindow * 0.3 ? room : s.contextWindow * 0.6) * 0.9);
}

/** Keeps a clipped tool output where the model can read it back; returns its path, or nothing if it could not. */
export type Stash = (name: string, text: string) => string | undefined;

const clip = (text: string) => text.length > KEEP ? `${text.slice(0, KEEP)}\n…（较早的内容已省略 ${text.length - KEEP} 字符，需要时重新读取）` : text;
const clipDeep = (value: any): any => typeof value === 'string' ? clip(value)
  : Array.isArray(value) ? value.map(clipDeep)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clipDeep(v)])) : value;

/** One message with its bulk clipped. Reasoning goes too unless kept; OpenAI pairs reasoning with the ids of the items
 *  that follow it, so those ids go with it, as pi-ai does for messages from another model. */
function shrink(m: Message, keepThinking: boolean, stash?: Stash): Message {
  if (!Array.isArray(m.content)) return m;
  if (m.role === 'toolResult') {
    const text = m.content.filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('\n');
    const images = m.content.filter((c: any) => c?.type === 'image').map(() => ({ type: 'text', text: '[较早的图片已省略]' }));
    const path = text.length > KEEP ? stash?.(`${m.toolName}-${String(m.toolCallId).split('|')[0]}`.replace(/[^\w-]/g, '_'), text) : undefined;
    const kept = path ? `${text.slice(0, KEEP)}\n…（较早的输出已省略 ${text.length - KEEP} 字符，全文在 ${path}，需要时 read）` : clip(text);
    // The call's id loses its item half below, so the result's id must too: providers other than Responses match them whole.
    return { ...m, ...(keepThinking ? {} : { toolCallId: String(m.toolCallId).split('|')[0] }), content: [...(text ? [{ type: 'text', text: kept }] : []), ...images] };
  }
  if (m.role === 'user') return { ...m, content: m.content.map((c: any) => {
    const tag = c?.type === 'text' && c.text.length > KEEP ? hiddenTag(c.text) : null;
    return tag ? { ...c, text: `${clip(c.text)}\n</${tag}>` } : c;
  }) };
  if (m.role !== 'assistant') return m;
  const content = m.content.flatMap((c: any) => {
    if (c?.type === 'thinking') return keepThinking ? [c] : [];
    if (c?.type === 'toolCall') return [{ ...c, ...(keepThinking ? {} : { id: String(c.id).split('|')[0] }), arguments: clipDeep(c.arguments) }];
    if (c?.type === 'text' && !keepThinking) { const { textSignature, ...rest } = c; return [rest]; }
    return [c];
  });
  return { ...m, content };
}

/**
 * Over the limit, shrinks whole earliest turns until the request is well under it, so the cut (and the provider's
 * prompt cache before it) holds for a while instead of moving every request. Turns start at user messages; the
 * current one stays whole unless it alone is too big, and then only its tool bulk is clipped, never its last messages.
 * Messages before `keep` are shrunk regardless: a cut once made stays, even when the estimate says it is not needed.
 */
export function trimContext(messages: readonly Message[], limit: number, stash?: Stash, keep = 0): Message[] {
  return cutContext(messages, limit, stash, keep).messages;
}

export function cutContext(messages: readonly Message[], limit: number, stash: Stash | undefined, keep: number): { messages: Message[]; cut: number } {
  const sizes = messages.map(estimate);
  let total = sizes.reduce((a, b) => a + b, 0);
  const out = [...messages];
  let cut = 0;
  const shrinkTo = (end: number) => {
    for (; cut < end; cut++) {
      const small = shrink(messages[cut]!, false, stash);
      total += estimate(small) - sizes[cut]!; out[cut] = small;
    }
  };
  const turns = messages.flatMap((m, i) => m.role === 'user' && i > 0 ? [i] : []);
  shrinkTo(Math.max(0, ...turns.filter((i) => i <= keep)));
  if (total <= limit) return { messages: out, cut };
  const target = limit * 0.7;
  for (const end of turns) {
    if (end <= cut) continue;
    shrinkTo(end);
    if (total <= target) return { messages: out, cut };
  }
  const whole = cut;
  for (let i = cut; i < messages.length - TAIL && total > limit; i++) {
    const small = shrink(messages[i]!, true, stash);
    total += estimate(small) - sizes[i]!; out[i] = small;
  }
  return { messages: out, cut: whole };
}

/** Learns how far the estimate is from the provider's count, from the usage of each reply to a trimmed request. */
export class Trimmer {
  private scale = 1;
  private sent = 0;
  private cut = 0;
  /** The last request, in calibrated tokens: whole history, what was sent, and how many earlier turns were shrunk. */
  last: { full: number; sent: number; turns: number } | null = null;
  constructor(private stash?: Stash) {}
  /** `fixed` is the estimate for what goes along besides the messages: system prompt and tool schemas. */
  apply(messages: readonly Message[], limit: number, fixed: number): Message[] {
    const { messages: out, cut } = cutContext(messages, limit / this.scale - fixed, this.stash, this.cut);
    this.cut = cut;
    this.sent = estimate(out) + fixed;
    const turns = messages.slice(0, cut).filter((m) => m.role === 'user').length;
    this.last = { full: Math.round((estimate(messages) + fixed) * this.scale), sent: Math.round(this.sent * this.scale), turns };
    return out;
  }
  /** For another transcript: a new or switched session, or one reloaded from the server. */
  reset() { this.last = null; this.cut = 0; }
  learn(usage: { input?: number; cacheRead?: number; cacheWrite?: number } | undefined) {
    const real = (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
    if (real > 1000 && this.sent > 1000) this.scale = Math.min(2, Math.max(0.3, real / this.sent));
  }
}
