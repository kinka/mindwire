// 演示业务页「工单台」：一个普通的业务前端，只加载智能体那边的 page-sdk.js（见 index.html），
// 调一次 MindWire.init 就完成接入：协议、悬浮按钮、面板、跳转续跑、审批卡都由 SDK 负责。
// 这里只有 import type，打出来的 biz.js 里不含任何 MindWire 代码。
import type { ActionResult, ConfirmOutcome, InitOptions, MindWirePage, SkillDefinition } from '../../src/page/index.ts';
import { load, save, setFilter, snapshot, summary, tx, view, type Filter, type Ticket } from './tickets.ts';

// 允许哪些智能体连本页：MindWire 自己（面板）之外，本地还放行别的应用的智能体面板（见 examples/tickets/serve.ts 的 EXTRA_ORIGINS）。
// 由服务端生成的 config.js 给出：examples/tickets/serve.ts，或 mindwire-serve 挂载的演示目录
declare const BIZ_CONFIG: { agentOrigins: string[] };
declare const MindWire: { init(options: InitOptions): MindWirePage; notSubmitted(outcome: Exclude<ConfirmOutcome, 'confirmed'>): ActionResult };
const notSubmitted = (outcome: Exclude<ConfirmOutcome, 'confirmed'>) => MindWire.notSubmitted(outcome);

const skills: SkillDefinition[] = [{
  id: 'tickets',
  name: tx('工单', 'Tickets'),
  description: '查询、新建、关闭工单。用户说「工单/缺陷/bug/问题单/谁在处理」时用。',
  domains: ['ops'],
  actions: {
    list: {
      description: '按状态、关键词、处理人筛选工单，返回摘要列表',
      sideEffect: 'none',
      paramsSchema: { type: 'object', properties: { status: { type: 'string', description: 'open | closed' }, keyword: { type: 'string' }, assignee: { type: 'string' } } },
      handler: (p) => ({ ok: true, data: load().filter((t) => (!p.status || t.status === p.status) && (!p.keyword || t.title.includes(String(p.keyword))) && (!p.assignee || t.assignee === p.assignee)).map(summary) }),
    },
    get: {
      description: '读取一张工单的全部字段',
      sideEffect: 'none',
      paramsSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string', description: '如 T-101' } } },
      handler: (p) => { const t = load().find((x) => x.id === p.id); return t ? { ok: true, data: t } : { ok: false, error: tx(`没有工单 ${p.id}`, `No ticket ${p.id}`) }; },
    },
    create: {
      description: '新建一张工单',
      sideEffect: 'write',
      paramsSchema: { type: 'object', required: ['title', 'priority'], properties: { title: { type: 'string' }, priority: { type: 'string', description: 'P0 | P1 | P2' }, assignee: { type: 'string' } } },
      confirm: (p) => ({ title: tx('新建工单', 'New ticket'), fields: [{ label: tx('标题', 'Title'), value: String(p.title) }, { label: tx('优先级', 'Priority'), value: String(p.priority) }, { label: tx('处理人', 'Assignee'), value: String(p.assignee || tx('未指派', 'Unassigned')) }], confirmText: tx('新建', 'Create') }),
      handler: (p) => {
        if (!['P0', 'P1', 'P2'].includes(String(p.priority))) return { ok: false, error: tx('priority 只能是 P0 / P1 / P2', 'priority must be P0 / P1 / P2') };
        const list = load();
        const id = `T-${Math.max(100, ...list.map((t) => Number(t.id.slice(2)))) + 1}`;
        const ticket: Ticket = { id, title: String(p.title).slice(0, 80), priority: p.priority as Ticket['priority'], status: 'open', assignee: String(p.assignee || tx('未指派', 'Unassigned')), createdAt: new Date().toISOString().slice(0, 10) };
        save([...list, ticket]);
        return { ok: true, data: summary(ticket) };
      },
    },
    close: {
      description: '关闭一张工单，可附处理说明',
      sideEffect: 'write',
      paramsSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, note: { type: 'string' } } },
      // confirm: false —— handler 先解析出真实工单再审批，用户确认的就是要关的那一张
      confirm: false,
      async handler(p, ctx) {
        const list = load();
        const t = list.find((x) => x.id === p.id);
        if (!t) return { ok: false, error: tx(`没有工单 ${p.id}`, `No ticket ${p.id}`) };
        if (t.status === 'closed') return { ok: true, data: { ...summary(t), already: true } };
        const outcome = await ctx.confirm({ title: tx(`关闭工单 ${t.id}`, `Close ticket ${t.id}`), summary: t.title, fields: [{ label: tx('处理人', 'Assignee'), value: t.assignee }, { label: tx('说明', 'Note'), value: String(p.note || tx('（无）', '(none)')) }], confirmText: tx('关闭', 'Close') });
        if (outcome !== 'confirmed') return notSubmitted(outcome);
        t.status = 'closed'; if (p.note) t.note = String(p.note);
        save(list);
        return { ok: true, data: summary(t) };
      },
    },
  },
}, {
  id: 'view',
  name: tx('页面视图', 'Page view'),
  description: '工单台页面本身：读取用户正在看的内容（含统计页数字）、切换筛选、高亮某张工单、跳到统计页。',
  domains: ['ops'],
  actions: {
    read: {
      description: '读取用户此刻在页面上看到的内容：当前是列表还是统计页、统计数字、列表筛选和行',
      sideEffect: 'none',
      handler: () => ({ ok: true, data: snapshot() }),
    },
    filter: {
      description: '切换列表页的状态筛选（仅列表页有效）',
      sideEffect: 'ui',
      paramsSchema: { type: 'object', required: ['status'], properties: { status: { type: 'string', description: 'all | open | closed' } } },
      handler: (p) => {
        if (view !== 'list') return { ok: false, error: tx('当前在统计页，先用 goto 跳到 list', 'On the stats view; use goto to switch to list first') };
        if (!['all', 'open', 'closed'].includes(String(p.status))) return { ok: false, error: tx('status 只能是 all / open / closed', 'status must be all / open / closed') };
        setFilter(p.status as Filter); return { ok: true, data: { filter: p.status } };
      },
    },
    highlight: {
      description: '在列表里滚动到并高亮一张工单',
      sideEffect: 'ui',
      paramsSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      handler: (p) => {
        const row = document.getElementById(String(p.id));
        if (!row) return { ok: false, error: tx(`列表里看不到 ${p.id}（可能被筛选掉，或不在列表页）`, `${p.id} is not visible in the list (filtered out, or not on the list view)`) };
        row.scrollIntoView({ block: 'center' }); row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
        return { ok: true, data: { highlighted: p.id } };
      },
    },
    goto: {
      description: '跳到 list（列表）或 stats（统计）页。会整页跳转，跳转后需重新获取页面工具。',
      sideEffect: 'navigation',
      paramsSchema: { type: 'object', required: ['view'], properties: { view: { type: 'string', description: 'list | stats' } } },
      handler: (p) => {
        const target = p.view === 'stats' ? 'stats' : 'list';
        if (target === view) return { ok: true, data: { view, navigated: false } };
        // afterReply：SDK 先把回执送到智能体（它要把结果写进 IndexedDB），再收起面板、执行跳转；新页面上面板自动展开续跑
        return { ok: true, data: { view: target, navigated: true }, afterReply: () => { location.search = `?view=${target}`; } };
      },
    },
  },
}];

const mw = MindWire.init({
  bizId: 'tickets',
  pageKind: view,
  displayName: tx('工单台', 'Tickets'),
  allowOrigins: BIZ_CONFIG.agentOrigins,
  domains: [{ id: 'ops', label: tx('运维', 'Ops'), oneLiner: tx('工单与处理进度', 'Tickets and their progress') }],
  skills,
  log: (line) => { const el = document.getElementById('wire-log'); if (el) el.textContent = `${new Date().toLocaleTimeString()} ${line}\n` + el.textContent!.slice(0, 2000); },
});
document.getElementById('instance')!.textContent = mw.info.instance.slice(0, 8);
const toggle = document.getElementById('toggle-agent') as HTMLButtonElement;
toggle.textContent = tx('智能体（MindWire 浮层）', 'Agent (MindWire panel)');
toggle.onclick = () => mw.toggle();
(window as any).demo = { mw }; // 端到端测试用
