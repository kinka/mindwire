// 工单台的数据层：三个版本（原生 JS、React、Vue）共用，和界面框架无关。
// 数据存在本 origin 的 localStorage，代表「页面用自己的登录态访问的业务后端」；三个版本看到的是同一份工单。
export type Ticket = { id: string; title: string; priority: 'P0' | 'P1' | 'P2'; status: 'open' | 'closed'; assignee: string; note?: string; createdAt: string };
export type Priority = Ticket['priority'];
export type Filter = 'all' | 'open' | 'closed';
export type View = 'list' | 'stats';
/** 新建表单的内容（用户自己填，或智能体代填）。 */
export type Draft = { title: string; priority: Priority; assignee: string };
export const EMPTY_DRAFT: Draft = { title: '', priority: 'P2', assignee: '' };
/** 新建表单的草稿：filled 是智能体填过、用户还没改的字段（标黄）；byUser 表示用户自己点开的。 */
export type DraftState = { fields: Draft; filled: Set<keyof Draft>; byUser?: boolean };
export const PRIORITIES = ['P0', 'P1', 'P2'] as const;

// 界面语言，规则同 MindWire（?lang= > localStorage mindwire.lang > 浏览器语言）。
const pick = (() => { try { return new URLSearchParams(location.search).get('lang') || localStorage.getItem('mindwire.lang') || navigator.language; } catch { return navigator.language; } })();
export const zh = /^zh/i.test(pick || '');
export const tx = (cn: string, en: string) => (zh ? cn : en);
document.documentElement.lang = zh ? 'zh-CN' : 'en';
// 中英文各存一份：种子数据跟语言走，切换语言不会看到另一种语言的工单
const KEY = zh ? 'mindwire-demo.tickets' : 'mindwire-demo.tickets.en';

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

/** 每次都读一份新的（可以随意改，改完 save）。 */
export const load = (): Ticket[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '') as Ticket[]; } catch { return structuredClone(seed); } };

// 订阅：React 用 useSyncExternalStore，Vue 用一个 ref 接住。快照在下次 save 之前保持同一个引用。
const listeners = new Set<() => void>();
let snap: Ticket[] | null = null;
export const tickets = (): Ticket[] => (snap ??= load());
export const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function save(list: Ticket[]) {
  localStorage.setItem(KEY, JSON.stringify(list));
  snap = null;
  for (const listener of listeners) listener();
}

/** 新建一张（表单提交和 create 技能共用）。 */
export function createTicket(fields: Draft): Ticket {
  const list = load();
  const id = `T-${Math.max(100, ...list.map((t) => Number(t.id.slice(2)))) + 1}`;
  const ticket: Ticket = { id, title: fields.title.slice(0, 80), priority: fields.priority, status: 'open', assignee: fields.assignee || tx('未指派', 'Unassigned'), createdAt: new Date().toISOString().slice(0, 10) };
  save([...list, ticket]);
  return ticket;
}

/** 关闭一张；返回关之前的状态，没有这张返回 null。 */
export function closeTicket(id: string, note?: string): Ticket | null {
  const list = load();
  const t = list.find((x) => x.id === id);
  if (!t) return null;
  t.status = 'closed';
  if (note) t.note = note;
  save(list);
  return t;
}

export const summary = (t: Ticket) => ({ id: t.id, title: t.title, priority: t.priority, status: t.status, assignee: t.assignee });
export const statusText = (t: Ticket) => (t.status === 'open' ? tx('未关闭', 'Open') : tx('已关闭', 'Closed'));
export const isPriority = (p: unknown): p is Priority => PRIORITIES.includes(p as Priority);
