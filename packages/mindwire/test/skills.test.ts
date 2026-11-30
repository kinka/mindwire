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
