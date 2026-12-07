// 演示用的业务：工单台的数据和渲染（biz.ts 用 MindWire page SDK 接入）。
// 数据存在本 origin 的 localStorage，代表「页面用自己的登录态访问的业务后端」。
export type Ticket = { id: string; title: string; priority: 'P0' | 'P1' | 'P2'; status: 'open' | 'closed'; assignee: string; note?: string; createdAt: string };
const KEY = 'mindwire-demo.tickets';

// 界面语言，规则同 MindWire（?lang= > localStorage mindwire.lang > 浏览器语言）。业务页不引 MindWire 代码，所以自己判断。
const pick = (() => { try { return new URLSearchParams(location.search).get('lang') || localStorage.getItem('mindwire.lang') || navigator.language; } catch { return navigator.language; } })();
export const zh = /^zh/i.test(pick || '');
export const tx = (cn: string, en: string) => (zh ? cn : en);
document.documentElement.lang = zh ? 'zh-CN' : 'en';

const seed: Ticket[] = zh ? [
  { id: 'T-101', title: '登录页偶发白屏', priority: 'P0', status: 'open', assignee: '张三', createdAt: '2026-11-20' },
  { id: 'T-102', title: '导出 Excel 中文乱码', priority: 'P1', status: 'open', assignee: '李四', createdAt: '2026-11-21' },
  { id: 'T-103', title: '首页 banner 图片模糊', priority: 'P2', status: 'closed', assignee: '王五', createdAt: '2026-11-18', note: '已换 2x 图' },
  { id: 'T-104', title: '行情推送延迟超过 3 秒', priority: 'P0', status: 'open', assignee: '张三', createdAt: '2026-11-24' },
] : [
  { id: 'T-101', title: 'Login page sometimes goes blank', priority: 'P0', status: 'open', assignee: 'Ann', createdAt: '2026-11-20' },
  { id: 'T-102', title: 'Excel export garbles non-ASCII text', priority: 'P1', status: 'open', assignee: 'Bob', createdAt: '2026-11-21' },
  { id: 'T-103', title: 'Home page banner image is blurry', priority: 'P2', status: 'closed', assignee: 'Cara', createdAt: '2026-11-18', note: 'Swapped in a 2x image' },
  { id: 'T-104', title: 'Price feed lags more than 3 seconds', priority: 'P0', status: 'open', assignee: 'Ann', createdAt: '2026-11-24' },
];
export const load = (): Ticket[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '') as Ticket[]; } catch { return structuredClone(seed); } };
export const save = (list: Ticket[]) => { localStorage.setItem(KEY, JSON.stringify(list)); render(); };

export const view = new URLSearchParams(location.search).get('view') === 'stats' ? 'stats' : 'list';
export type Filter = 'all' | 'open' | 'closed';
let filter: Filter = 'all';
export const getFilter = () => filter;
export function setFilter(next: Filter) { filter = next; render(); }
const app = document.getElementById('app')!;

// ---------- 选中的工单：用户点一行，或智能体 open ----------
let selected: string | null = null;
export const getSelected = () => selected;
export function select(id: string | null) { selected = id; render(); }

// ---------- 新建表单：用户自己填，或智能体 draft 代填（只填不提交） ----------
type Draft = { title: string; priority: Ticket['priority']; assignee: string };
const EMPTY: Draft = { title: '', priority: 'P2', assignee: '' };
let draft: Draft | null = null;          // null = 表单收着
let filledByAgent = new Set<keyof Draft>(); // 智能体填过、用户还没改的字段：高亮出来请用户检查
export const getDraft = () => draft && { ...draft, filledByAgent: [...filledByAgent] };
export function fillDraft(fields: Partial<Draft>) {
  draft = { ...(draft ?? EMPTY) };
  filledByAgent = new Set();
  for (const key of ['title', 'priority', 'assignee'] as const) {
    const value = fields[key];
    if (value === undefined || value === '') continue;
    (draft as any)[key] = String(value).slice(0, 80);
    filledByAgent.add(key);
  }
  renderDialog();
}

/** 新建一张（表单提交和 create 技能共用）。 */
export function createTicket(fields: Draft): Ticket {
  const list = load();
  const id = `T-${Math.max(100, ...list.map((t) => Number(t.id.slice(2)))) + 1}`;
  const ticket: Ticket = { id, title: fields.title.slice(0, 80), priority: fields.priority, status: 'open', assignee: fields.assignee || tx('未指派', 'Unassigned'), createdAt: new Date().toISOString().slice(0, 10) };
  save([...list, ticket]);
  return ticket;
}

/** index.html 里写死的中文：英文界面时换掉。 */
function localizeHeader() {
  if (zh) return;
  const brand = document.querySelector('header b'); if (brand) brand.textContent = 'Tickets';
  document.querySelectorAll<HTMLAnchorElement>('nav a').forEach((a) => { a.textContent = a.dataset.view === 'stats' ? 'Stats' : 'List'; });
  const meta = document.querySelector('header .meta'); if (meta?.firstChild) meta.firstChild.textContent = 'MindWire page instance ';
}

const statusText = (t: Ticket) => (t.status === 'open' ? tx('未关闭', 'Open') : tx('已关闭', 'Closed'));
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

// 新建表单是一个非模态 <dialog>（show()，不是 showModal()）：模态会让页面其余部分失效，MindWire 面板也在其中，
// 用户就没法在表单开着时继续让智能体改字段。dialog 常驻 body，只在表单状态变化时重画，列表重绘不会抢走焦点。
const dialog = el('dialog', { id: 'new-dialog', ariaLabel: tx('新建工单', 'New ticket') });
document.body.append(dialog);
dialog.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeDraft(); } });

function closeDraft() { draft = null; filledByAgent = new Set(); renderDialog(); }

/** byUser：用户点「新建」打开的，焦点放到标题；智能体代填的，焦点留在原处（用户可能正在面板里打字）。 */
function renderDialog(byUser = false) {
  if (!draft) { if (dialog.open) dialog.close(); dialog.replaceChildren(); return; }
  const d = draft;
  const mark = (key: keyof Draft, input: HTMLInputElement | HTMLSelectElement) => {
    if (filledByAgent.has(key)) input.classList.add('ai-filled');
    input.oninput = () => { (d as any)[key] = input.value; filledByAgent.delete(key); input.classList.remove('ai-filled'); if (!filledByAgent.size) dialog.querySelector('.ai-note')?.remove(); };
    return input;
  };
  const title = mark('title', el('input', { name: 'title', value: d.title, required: true, placeholder: tx('一句话描述问题', 'Describe the problem in one line') }));
  const priority = mark('priority', el('select', { name: 'priority' }, ...(['P0', 'P1', 'P2'] as const).map((p) => el('option', { value: p, textContent: p, selected: p === d.priority }))));
  const assignee = mark('assignee', el('input', { name: 'assignee', value: d.assignee, placeholder: tx('不填为未指派', 'Leave empty for unassigned') }));
  const form = el('form', { id: 'new-form' },
    el('div', { className: 'row head' }, el('b', { textContent: tx('新建工单', 'New ticket') }), el('button', { type: 'button', className: 'x', textContent: '×', title: tx('关闭（Esc）', 'Close (Esc)'), onclick: closeDraft })),
    el('label', {}, tx('标题', 'Title'), title),
    el('label', {}, tx('优先级', 'Priority'), priority),
    el('label', {}, tx('处理人', 'Assignee'), assignee),
    ...(filledByAgent.size ? [el('p', { className: 'ai-note', textContent: tx('黄框是智能体代填的，检查后由你点「提交」。', 'Fields in yellow were filled in by the agent. Check them, then click Submit yourself.') })] : []),
    el('div', { className: 'row' },
      el('button', { type: 'submit', className: 'primary', textContent: tx('提交', 'Submit') }),
      el('button', { type: 'button', textContent: tx('取消', 'Cancel'), onclick: closeDraft })));
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!d.title.trim()) { title.focus(); return; }
    const ticket = createTicket({ title: d.title.trim(), priority: d.priority, assignee: d.assignee.trim() });
    selected = ticket.id;
    closeDraft();
    render();
  };
  dialog.replaceChildren(form);
  if (!dialog.open) {
    const before = document.activeElement as HTMLElement | null;
    dialog.show(); // show() 会把焦点移进弹框，下面按来源纠正
    if (byUser) title.focus();
    else if (before && before !== document.body) before.focus();
    else (document.activeElement as HTMLElement | null)?.blur();
  }
}

const newButton = () => el('button', { type: 'button', className: 'new-btn', textContent: tx('＋ 新建工单', '+ New ticket'), onclick: () => { if (!draft) { draft = { ...EMPTY }; filledByAgent = new Set(); } renderDialog(true); } });

function detailView(list: Ticket[]): HTMLElement | null {
  const t = list.find((x) => x.id === selected);
  if (!t) return null;
  const row = (label: string, value: string) => el('div', {}, el('span', { textContent: label }), el('b', { textContent: value }));
  return el('aside', { id: 'detail' },
    el('div', { className: 'row' }, el('b', { textContent: `${t.id} ${t.title}` }), el('button', { type: 'button', textContent: '×', title: tx('取消选择', 'Deselect'), onclick: () => select(null) })),
    row(tx('优先级', 'Priority'), t.priority), row(tx('状态', 'Status'), statusText(t)), row(tx('处理人', 'Assignee'), t.assignee),
    row(tx('创建于', 'Created'), t.createdAt), ...(t.note ? [row(tx('说明', 'Note'), t.note)] : []),
    el('p', { className: 'hint', textContent: tx('选中后可以直接对智能体说「关闭这张」。', 'With a ticket selected, you can tell the agent "close this one".') }));
}

export function render() {
  const list = load();
  document.title = view === 'stats' ? tx('工单台 · 统计', 'Tickets · Stats') : tx('工单台 · 列表', 'Tickets · List');
  localizeHeader();
  document.querySelectorAll<HTMLAnchorElement>('nav a').forEach((a) => a.classList.toggle('on', a.dataset.view === view));
  if (view === 'stats') {
    const by = (k: keyof Ticket) => list.reduce<Record<string, number>>((acc, t) => ((acc[String(t[k])] = (acc[String(t[k])] ?? 0) + 1), acc), {});
    const open = list.filter((t) => t.status === 'open').length;
    app.innerHTML = `<h2>${tx('统计', 'Stats')}</h2><p>${tx(`共 ${list.length} 张，未关闭 ${open} 张`, `${list.length} tickets, ${open} open`)}</p>`
      + `<table><tr><th>${tx('优先级', 'Priority')}</th><th>${tx('数量', 'Count')}</th></tr>${Object.entries(by('priority')).map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`;
    return;
  }
  const shown = list.filter((t) => filter === 'all' || t.status === filter);
  // 标题、处理人可能来自模型，一律按文本写入，不拼 HTML
  const filters = el('div', { className: 'filters' }, ...(['all', 'open', 'closed'] as const).map((f) =>
    el('button', { type: 'button', className: f === filter ? 'on' : '', textContent: { all: tx('全部', 'All'), open: tx('未关闭', 'Open'), closed: tx('已关闭', 'Closed') }[f], onclick: () => setFilter(f) })));
  const table = el('table', {},
    el('tr', {}, ...[tx('编号', 'ID'), tx('标题', 'Title'), tx('优先级', 'Priority'), tx('状态', 'Status'), tx('处理人', 'Assignee')].map((h) => el('th', { textContent: h }))),
    ...shown.map((t) => {
      const tr = el('tr', { id: t.id, className: t.id === selected ? 'selected' : '', title: tx('点一下选中', 'Click to select'), onclick: () => select(t.id === selected ? null : t.id) },
        ...[t.id, t.title, t.priority, statusText(t), t.assignee].map((v) => el('td', { textContent: v })));
      return tr;
    }));
  const detail = detailView(list);
  app.replaceChildren(el('h2', { textContent: tx('工单列表', 'Tickets') }), el('div', { className: 'toolbar' }, filters, newButton()), table, ...(detail ? [detail] : []));
}
render();

export const summary = (t: Ticket) => ({ id: t.id, title: t.title, priority: t.priority, status: t.status, assignee: t.assignee });

/** 每轮附给模型的页面状态：在哪、选中了哪张、表单填到哪了。要短。 */
export const pageState = () => {
  const t = selected ? load().find((x) => x.id === selected) : undefined;
  return { view, filter: view === 'list' ? filter : undefined, selected: t ? summary(t) : null, newTicketForm: getDraft() };
};

/** 用户此刻在页面上看到的内容（统计页的数字、列表页当前筛选和行）。 */
export const snapshot = () => ({ ...pageState(), title: document.title, text: app.innerText.replace(/\t/g, ' ').slice(0, 4000) });
