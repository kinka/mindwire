import { expect, test } from 'bun:test';
import { describeSkill, skillsExecutor, type SkillDefinition } from '../src/core/skills.ts';
import type { ConfirmOutcome, ExecutorContext } from '../src/core/wire.ts';

const ctx = (outcome: ConfirmOutcome = 'confirmed'): ExecutorContext & { asked: number } => {
  const c = { asked: 0, bizIds: ['t'], signal: new AbortController().signal, deadline: Date.now() + 1000, confirm: async () => { c.asked++; return outcome; } };
  return c;
};

// 宽松写法：裸 handler、params 自然语言说明、sideEffect 可省、outcome、ctx.requestConfirm
const loose: SkillDefinition = {
  id: 'tickets', name: '工单', description: '工单',
  actions: {
    list: () => ({ ok: true, data: [{ id: 'T-1' }] }),
    close: {
      description: '关闭工单', sideEffect: 'write', params: { id: '必填，工单编号' }, confirm: false,
      async handler(p, c) {
        const r = await c.requestConfirm({ title: `关闭 ${p.id}` });
        return r === 'confirmed' ? { ok: true, outcome: 'committed', data: { id: p.id } } : { ok: true, data: { outcome: 'not_submitted' } };
      },
    },
    flaky: { description: '会失败', sideEffect: 'write', confirm: false, handler: () => ({ ok: false, outcome: 'unknown', error: '网关 502' }) },
    go: { description: '跳转', sideEffect: 'navigation', handler: () => ({ ok: true, data: { to: 'x' }, afterReply: () => {} }) },
  },
};

test('page-sdk 写法：裸 handler 当只读，params 说明进工具描述', () => {
  const tool = describeSkill(loose);
  expect(tool.description).toContain('- list()：');
  expect(tool.description).toContain('- close(id)：关闭工单 [写操作，需用户确认]');
  expect(tool.description).toContain('    id：必填，工单编号');
  expect((tool.inputSchema as any).properties.action.enum).toEqual(['list', 'close', 'flaky', 'go']);
});

test('ctx.requestConfirm 走同一个审批，outcome 并进 data', async () => {
  const ex = skillsExecutor([loose]);
  const c = ctx();
  const r = await ex.invoke({ tool: 'tickets', args: { action: 'close', params: { id: 'T-1' } } }, c);
  expect(c.asked).toBe(1);
  expect(r.data).toEqual({ outcome: 'committed', id: 'T-1' });
});

test('失败时 outcome 标签贴在 error 前面', async () => {
  const ex = skillsExecutor([loose]);
  await expect(ex.invoke({ tool: 'tickets', args: { action: 'flaky' } }, ctx())).rejects.toThrow(/^【结果未知.*网关 502$/);
});

test('afterReply 留在页面进程里，回执只带 data', async () => {
  const r = await skillsExecutor([loose]).invoke({ tool: 'tickets', args: { action: 'go' } }, ctx());
  expect(typeof r.afterReply).toBe('function');
  expect(r.data).toEqual({ to: 'x' });
});

test('MindWire 写法：write 默认先审批，拒绝就不执行', async () => {
  let ran = false;
  const ex = skillsExecutor([{ id: 's', name: 's', description: 's', actions: { w: { description: 'w', sideEffect: 'write', handler: () => { ran = true; return { ok: true }; } } } }]);
  const r = await ex.invoke({ tool: 's', args: { action: 'w', params: { a: 1 } } }, ctx('rejected'));
  expect(ran).toBe(false);
  expect((r.data as any).outcome).toBe('not_submitted');
});

test('不认原型链上的 action 名', async () => {
  await expect(skillsExecutor([loose]).invoke({ tool: 'tickets', args: { action: 'toString' } }, ctx())).rejects.toThrow(/没有 action/);
});

test('available：false 隐藏、字符串标暂不可用并拒绝调用、抛错按暂不可用；action 级同理', async () => {
  let locked: boolean | string = true;
  const skills: SkillDefinition[] = [
    { id: 'hidden', name: 'h', description: 'h', available: () => false, actions: { a: () => ({ ok: true }) } },
    { id: 'boom', name: 'b', description: 'b', available: () => { throw new Error('还没加载完'); }, actions: { a: () => ({ ok: true }) } },
    {
      id: 'order', name: '订单', description: '订单', available: () => locked,
      actions: {
        view: () => ({ ok: true, data: 'v' }),
        approve: { description: '审批', sideEffect: 'write', available: () => '只有待审批的单据能审批', handler: () => ({ ok: true }) },
        admin: { description: '管理', available: () => false, handler: () => ({ ok: true }) },
      },
    },
    { id: 'empty', name: 'e', description: 'e', actions: { a: { available: () => false, handler: () => ({ ok: true }) } } },
  ];
  const ex = skillsExecutor(skills);
  const list = await ex.listTools({}, ctx());
  expect(list.tools.map((t) => t.name)).toEqual(['boom', 'order']);
  expect(list.tools[0]!.description).toStartWith('【暂不可用：还没加载完】');
  const order = list.tools[1]!;
  expect((order.inputSchema as any).properties.action.enum).toEqual(['view', 'approve']);
  expect(order.description).toContain('【暂不可用：只有待审批的单据能审批】');
  await expect(ex.invoke({ tool: 'order', args: { action: 'approve' } }, ctx())).rejects.toThrow('order.approve 现在不可用：只有待审批的单据能审批');
  await expect(ex.invoke({ tool: 'order', args: { action: 'admin' } }, ctx())).rejects.toThrow('现在不可用');
  await expect(ex.invoke({ tool: 'boom', args: { action: 'a' } }, ctx())).rejects.toThrow('boom 现在不可用：还没加载完');
  expect((await ex.invoke({ tool: 'order', args: { action: 'view' } }, ctx())).data).toBe('v');
  locked = '请先选中一张单据';
  await expect(ex.invoke({ tool: 'order', args: { action: 'view' } }, ctx())).rejects.toThrow('请先选中一张单据');
  // 不带 live 的 describeSkill 是静态描述，不看 available
  expect(describeSkill(skills[0]!).name).toBe('hidden');
});

test('技能 state：列工具时带上，出错的记 { error }，undefined 不带；domains 进工具描述', async () => {
  const ex = skillsExecutor([
    { id: 'a', name: 'a', description: 'a', domains: ['orders'], state: () => ({ selected: 'O-1' }), actions: { x: () => ({ ok: true }) } },
    { id: 'b', name: 'b', description: 'b', state: async () => { throw new Error('坏了'); }, actions: { x: () => ({ ok: true }) } },
    { id: 'c', name: 'c', description: 'c', state: () => undefined, actions: { x: () => ({ ok: true }) } },
    { id: 'd', name: 'd', description: 'd', available: () => false, state: () => 'hidden', actions: { x: () => ({ ok: true }) } },
  ], [{ id: 'orders', label: '订单', oneLiner: '订单相关' }]);
  const list = await ex.listTools({}, ctx());
  expect(list.state).toEqual({ skills: { a: { selected: 'O-1' }, b: { error: '坏了' } } });
  expect(list.tools[0]!.domains).toEqual(['orders']);
  expect((list.domains as any)[0].skillCount).toBe(1);
});

test('skillSet：owner 出现在重复报错和调试清单里', async () => {
  const { skillSet } = await import('../src/core/skills.ts');
  const set = skillSet();
  set.add([{ id: 'order', name: '订单', description: 'o', actions: { view: () => ({ ok: true }), pay: { sideEffect: 'write', available: () => '未选中', handler: () => ({ ok: true }) } } }], { owner: 'OrderDetail' });
  expect(() => set.add({ id: 'order', name: 'x', description: 'x', actions: {} }, { owner: 'Refund' })).toThrow('skill id 重复：order 已经被「OrderDetail」登记过（这次是「Refund」）');
  expect(set.summary()).toEqual([{
    id: 'order', name: '订单', owner: 'OrderDetail', available: true,
    actions: [{ name: 'view', sideEffect: 'none', available: true }, { name: 'pay', sideEffect: 'write', available: '未选中' }],
  }]);
});

const writer = (calls: unknown[]): SkillDefinition => ({
  id: 'orders', name: '订单', description: '订单',
  actions: {
    remove: { description: '删除', sideEffect: 'write', handler: (p, c) => { calls.push(c.headers); return { ok: true, outcome: 'committed' }; } },
    list: () => ({ ok: true, data: [] }),
  },
});

test('写操作频率上限：超了直接拒绝、不进审批；只读不计数', async () => {
  const calls: unknown[] = [];
  const ex = skillsExecutor([writer(calls)], [], { writeLimit: { max: 2, windowMs: 60_000 } });
  const c = ctx();
  for (let i = 0; i < 5; i++) await ex.invoke({ tool: 'orders', args: { action: 'list' } }, c);
  await ex.invoke({ tool: 'orders', args: { action: 'remove' } }, c);
  await ex.invoke({ tool: 'orders', args: { action: 'remove' } }, c);
  await expect(ex.invoke({ tool: 'orders', args: { action: 'remove' } }, c)).rejects.toThrow('写操作太频繁');
  expect(c.asked).toBe(2);
  expect(calls.length).toBe(2);
});

test('被拒绝的写操作不计数；writeLimit: false 关闭上限', async () => {
  const calls: unknown[] = [];
  const ex = skillsExecutor([writer(calls)], [], { writeLimit: { max: 1, windowMs: 60_000 } });
  await ex.invoke({ tool: 'orders', args: { action: 'remove' } }, ctx('rejected'));
  await ex.invoke({ tool: 'orders', args: { action: 'remove' } }, ctx());
  expect(calls.length).toBe(1);
  const open = skillsExecutor([writer(calls)], [], { writeLimit: false });
  for (let i = 0; i < 20; i++) await open.invoke({ tool: 'orders', args: { action: 'remove' } }, ctx());
  expect(calls.length).toBe(21);
});

test('handler 拿到标明智能体发起的请求头：调用 id、是否经用户确认', async () => {
  const calls: unknown[] = [];
  const ex = skillsExecutor([writer(calls)]);
  await ex.invoke({ tool: 'orders', args: { action: 'remove' } }, { ...ctx(), callId: 'c-1' });
  expect(calls[0]).toEqual({ 'x-mindwire-source': 'agent', 'x-mindwire-call': 'c-1', 'x-mindwire-confirmed': 'yes' });
});
