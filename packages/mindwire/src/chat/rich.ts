// 极简 markdown：代码块、标题、表格、引用、分隔线、行内代码和加粗；其余原样当文本（不解析 HTML，不会注入）。
import { h } from './dom.ts';

function inline(text: string, into: Node = document.createDocumentFragment()) {
  for (const piece of text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)) {
    if (piece.startsWith('`') && piece.endsWith('`') && piece.length > 2) into.appendChild(h('code', { textContent: piece.slice(1, -1) }));
    else if (piece.startsWith('**') && piece.endsWith('**') && piece.length > 4) into.appendChild(h('strong', { textContent: piece.slice(2, -2) }));
    else if (piece) into.appendChild(document.createTextNode(piece));
  }
  return into;
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const RULE_ROW = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function blocks(part: string, frag: DocumentFragment) {
  const lines = part.split('\n');
  let run: string[] = [];
  // 紧挨着块的空行算块的边距，不算多出来的文本行
  const flush = () => { const text = run.join('\n').replace(/^\n+|\n+$/g, ''); if (text) frag.append(inline(text)); run = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) { flush(); frag.append(inline(heading[2]!, h(`h${Math.min(heading[1]!.length + 2, 6)}` as 'h3', { class: 'mw-md-h' }))); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); frag.append(h('hr')); continue; }
    if (line.trimStart().startsWith('|') && RULE_ROW.test(lines[i + 1] ?? '')) {
      flush();
      const body = h('tbody');
      const table = h('table', {}, h('thead', {}, h('tr', {}, ...cells(line).map((c) => inline(c, h('th'))))), body);
      for (i += 2; i < lines.length && lines[i]!.trimStart().startsWith('|'); i++) body.append(h('tr', {}, ...cells(lines[i]!).map((c) => inline(c, h('td')))));
      i--;
      frag.append(h('div', { class: 'mw-md-table' }, table));
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const quote: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]!); i++) quote.push(lines[i]!.replace(/^\s*>\s?/, ''));
      i--;
      frag.append(inline(quote.join('\n'), h('blockquote')));
      continue;
    }
    run.push(line);
  }
  flush();
}

export function rich(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  text.split(/```[^\n]*\n?/).forEach((part, i) => {
    if (i % 2) frag.append(h('pre', {}, h('code', { textContent: part.replace(/\n$/, '') })));
    else blocks(part, frag);
  });
  return frag;
}
