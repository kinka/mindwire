// 演示页顶部的切换条：同一个工单台的三种写法（原生 JS / React / Vue）之间切换，并能查看各自接 MindWire 的源码。
// 和 MindWire 无关，只是演示站点的外壳。源码由站点构建写进 sources.json（scripts/build.ts），没有的写法不显示。
import { tx } from './data.ts';

export type Variant = 'vanilla' | 'react' | 'vue';
type Source = { name: string; code: string; note?: string };

const PAGES: Record<Variant, { label: string; href: string }> = {
  vanilla: { label: tx('原生 JS', 'Vanilla JS'), href: 'index.html' },
  react: { label: 'React', href: 'react.html' },
  vue: { label: 'Vue', href: 'vue.html' },
};

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};

// 和 MindWire 有关的行加底色，读者一眼能看到接入点在哪
const MW = /mindwire|MindWire|useSkills|addSkills|\binit\(|setContext|notSubmitted|page\.(toggle|info)|\bmw\.|BIZ_CONFIG|page-sdk/;
const COMMENT = /^\s*(\/\/|\/\*|\*|<!--)/;

function renderCode(code: string) {
  const pre = h('pre', { className: 'src-code' });
  code.replace(/\n$/, '').split('\n').forEach((line, i) => {
    const kind = COMMENT.test(line) ? 'cm' : MW.test(line) ? 'mw' : '';
    const row = h('span', { className: ('src-line ' + kind).trim() });
    row.dataset.n = String(i + 1);
    row.textContent = line + '\n'; // textContent：源码原样显示，不会被当成 HTML
    pre.append(row);
  });
  return pre;
}

export async function mountSwitcher(current: Variant) {
  let sources: Partial<Record<Variant, Source[]>> = {};
  try { sources = await (await fetch('sources.json', { cache: 'no-store' })).json(); } catch { /* 开发时没生成也能用 */ }
  const available = (Object.keys(PAGES) as Variant[]).filter((v) => v === current || sources[v]);

  const bar = h('div', { id: 'demo-switcher' }, h('span', { className: 'label' }, tx('同一个页面的三种写法：', 'Same page, three ways:')));
  for (const v of available) {
    const a = h('a', { href: PAGES[v].href + location.search, textContent: PAGES[v].label });
    if (v === current) a.className = 'on';
    bar.append(a);
  }
  if (sources[current]?.length) {
    const btn = h('button', { type: 'button', textContent: tx('查看源码', 'View source') });
    btn.onclick = () => openSource(available.filter((v) => sources[v]?.length), sources as Record<Variant, Source[]>, current);
    bar.append(btn);
  }
  bar.append(h('span', { className: 'hint', textContent: tx('智能体用的技能 id 和动作都一样，换写法后可以问同样的问题', 'Same skill ids and actions in every version, so the same questions work') }));
  document.body.prepend(bar);
}

function openSource(variants: Variant[], sources: Record<Variant, Source[]>, start: Variant) {
  document.getElementById('src-dialog')?.remove();
  const body = h('div', { className: 'src-body' });
  const files = h('div', { className: 'src-files' });
  const tabs = h('div', { className: 'src-tabs' });
  const dialog = h('dialog', { id: 'src-dialog' },
    h('div', { className: 'src-head' }, tabs, h('span', { className: 'src-legend', textContent: tx('底色行 = 和 MindWire 有关', 'Highlighted lines = MindWire') }),
      h('button', { type: 'button', className: 'x', textContent: '×', title: tx('关闭（Esc）', 'Close (Esc)'), onclick: () => dialog.close() })),
    files, body);

  const showFile = (list: Source[], i: number) => {
    files.querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', j === i));
    body.replaceChildren(...(list[i]!.note ? [h('p', { className: 'src-note', textContent: list[i]!.note })] : []), renderCode(list[i]!.code));
    body.scrollTop = 0;
  };
  const showVariant = (v: Variant) => {
    tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    const list = sources[v];
    files.replaceChildren(...list.map((s, i) => h('button', { type: 'button', textContent: s.name, onclick: () => showFile(list, i) })));
    showFile(list, 0);
  };
  for (const v of variants) {
    const b = h('button', { type: 'button', textContent: PAGES[v].label, onclick: () => showVariant(v) });
    b.dataset.v = v;
    tabs.append(b);
  }
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); }); // 点遮罩关闭
  document.body.append(dialog);
  showVariant(start);
  dialog.showModal();
}
