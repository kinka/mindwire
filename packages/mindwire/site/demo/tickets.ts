// 演示用的业务：工单台的数据和渲染（biz.ts 用 MindWire page SDK 接入）。
// 数据存在本 origin 的 localStorage，代表「页面用自己的登录态访问的业务后端」。
export type Ticket = { id: string; title: string; priority: 'P0' | 'P1' | 'P2'; status: 'open' | 'closed'; assignee: string; note?: string; createdAt: string };
const KEY = 'mindwire-demo.tickets';
const seed: Ticket[] = [
  { id: 'T-101', title: '登录页偶发白屏', priority: 'P0', status: 'open', assignee: '张三', createdAt: '2026-11-20' },
  { id: 'T-102', title: '导出 Excel 中文乱码', priority: 'P1', status: 'open', assignee: '李四', createdAt: '2026-11-21' },
  { id: 'T-103', title: '首页 banner 图片模糊', priority: 'P2', status: 'closed', assignee: '王五', createdAt: '2026-11-18', note: '已换 2x 图' },
  { id: 'T-104', title: '行情推送延迟超过 3 秒', priority: 'P0', status: 'open', assignee: '张三', createdAt: '2026-11-24' },
];
export const load = (): Ticket[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '') as Ticket[]; } catch { return structuredClone(seed); } };
export const save = (list: Ticket[]) => { localStorage.setItem(KEY, JSON.stringify(list)); render(); };

export const view = new URLSearchParams(location.search).get('view') === 'stats' ? 'stats' : 'list';
export type Filter = 'all' | 'open' | 'closed';
let filter: Filter = 'all';
export const getFilter = () => filter;
export function setFilter(next: Filter) { filter = next; render(); }
const app = document.getElementById('app')!;

export function render() {
  const list = load();
  document.title = view === 'stats' ? '工单台 · 统计' : '工单台 · 列表';
  document.querySelectorAll<HTMLAnchorElement>('nav a').forEach((a) => a.classList.toggle('on', a.dataset.view === view));
  if (view === 'stats') {
    const by = (k: keyof Ticket) => list.reduce<Record<string, number>>((acc, t) => ((acc[String(t[k])] = (acc[String(t[k])] ?? 0) + 1), acc), {});
    app.innerHTML = `<h2>统计</h2><p>共 ${list.length} 张，未关闭 ${list.filter((t) => t.status === 'open').length} 张</p>`
      + `<table><tr><th>优先级</th><th>数量</th></tr>${Object.entries(by('priority')).map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`;
    return;
  }
  const shown = list.filter((t) => filter === 'all' || t.status === filter);
  app.innerHTML = `<h2>工单列表</h2><div class="filters">${(['all', 'open', 'closed'] as const).map((f) => `<button data-filter="${f}" class="${f === filter ? 'on' : ''}">${{ all: '全部', open: '未关闭', closed: '已关闭' }[f]}</button>`).join('')}</div>`
    + `<table><tr><th>编号</th><th>标题</th><th>优先级</th><th>状态</th><th>处理人</th></tr>${shown.map((t) => `<tr id="${t.id}"><td>${t.id}</td><td></td><td>${t.priority}</td><td>${t.status === 'open' ? '未关闭' : '已关闭'}</td><td></td></tr>`).join('')}</table>`;
  // 标题、处理人可能来自模型，按文本写入，不拼 HTML
  for (const t of shown) { const row = document.getElementById(t.id)!; row.children[1].textContent = t.title; row.children[4].textContent = t.assignee; }
  app.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((b) => (b.onclick = () => { filter = b.dataset.filter as typeof filter; render(); }));
}
render();

export const summary = (t: Ticket) => ({ id: t.id, title: t.title, priority: t.priority, status: t.status, assignee: t.assignee });


/** 用户此刻在页面上看到的内容（统计页的数字、列表页当前筛选和行）。 */
export const snapshot = () => ({ view, title: document.title, filter: view === 'list' ? filter : undefined, text: app.innerText.replace(/\t/g, ' ').slice(0, 4000) });
