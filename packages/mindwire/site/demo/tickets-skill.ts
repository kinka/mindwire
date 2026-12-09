// 「工单」技能：只碰数据（data.ts），不碰界面，所以和框架无关，React 版和 Vue 版都在 init 时直接带上。
// 用 npm 包接入：import from '@kinka/mindwire/page'（页面自己打包 SDK，不用 <script src=page-sdk.js>）。
import { notSubmitted, type SkillDefinition } from '@kinka/mindwire/page';
import { closeTicket, createTicket, isPriority, load, summary, tx } from './data.ts';

export const ticketsSkill: SkillDefinition = {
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
      // 写进数据层（真实项目里是调后端接口 / store 的 action）：订阅了它的组件自己会刷新，不用在技能里操心界面
      handler: (p) => {
        if (!isPriority(p.priority)) return { ok: false, error: tx('priority 只能是 P0 / P1 / P2', 'priority must be P0 / P1 / P2') };
        const ticket = createTicket({ title: String(p.title), priority: p.priority, assignee: String(p.assignee || '') });
        return { ok: true, outcome: 'committed', data: summary(ticket) };
      },
    },
    close: {
      description: '关闭一张工单，可附处理说明',
      sideEffect: 'write',
      paramsSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, note: { type: 'string' } } },
      // confirm: false：handler 先找到真实的工单再审批，用户确认的就是要关的那一张
      confirm: false,
      async handler(p, ctx) {
        const t = load().find((x) => x.id === p.id);
        if (!t) return { ok: false, error: tx(`没有工单 ${p.id}`, `No ticket ${p.id}`) };
        if (t.status === 'closed') return { ok: true, data: { ...summary(t), already: true } };
        const outcome = await ctx.confirm({ title: tx(`关闭工单 ${t.id}`, `Close ticket ${t.id}`), summary: t.title, fields: [{ label: tx('处理人', 'Assignee'), value: t.assignee }, { label: tx('说明', 'Note'), value: String(p.note || tx('（无）', '(none)')) }], confirmText: tx('关闭', 'Close') });
        if (outcome !== 'confirmed') return notSubmitted(outcome);
        const closed = closeTicket(t.id, p.note ? String(p.note) : undefined);
        return closed ? { ok: true, outcome: 'committed', data: summary(closed) } : { ok: false, error: tx(`没有工单 ${p.id}`, `No ticket ${p.id}`) };
      },
    },
  },
};

export const opsDomain = { id: 'ops', label: tx('运维', 'Ops'), oneLiner: tx('工单与处理进度', 'Tickets and their progress') };

// 演示页的部署配置（config.js 给出）：允许哪些智能体连本页、智能体在哪
declare const BIZ_CONFIG: { agentOrigins: string[]; agentUrl: string };
export const bizConfig = BIZ_CONFIG;
