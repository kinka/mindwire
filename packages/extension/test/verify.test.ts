import { describe, expect, test } from 'bun:test';
import { analyzeSkill, checkRegression, findError, resultLoss, validRecords, withSkillId, type TestOutcome, type VerifiedMap } from '../src/shared/verify.ts';

const base = `
const text = (el) => el.textContent.trim();
function choose(o) { o.click(); }
const pick = (o) => choose(o);
export default {
  id: 'orders', name: '订单', description: 'd',
  actions: {
    list: { description: '列表', params: { status: '状态' }, handler(p) { return { ok: true, data: { rows: [{ id: 1, name: text(document.body) }] } }; } },
    answer: { description: '作答', sideEffect: 'ui', handler() { pick(document.body); return { ok: true }; } },
    title: { description: '标题', handler() { return { ok: true, data: document.title }; } },
  },
};`;
const fp = (code: string, name: string) => analyzeSkill(code).actions[name]!.fingerprint;
const verifiedOf = (code: string, args = {}): VerifiedMap =>
  Object.fromEntries(Object.entries(analyzeSkill(code).actions).map(([n, a]) => [n, { fingerprint: a.fingerprint, args, at: 1, by: 'use' as const }]));
const same = async (): Promise<TestOutcome> => ({ ok: true, data: { rows: [{ id: 1 }] } });
const check = (newCode: string, extra: Partial<Parameters<typeof checkRegression>[0]> = {}) =>
  checkRegression({ oldCode: base, newCode, verified: verifiedOf(base), declared: {}, test: same, ...extra });

describe('实现指纹', () => {
  test('改公共函数只影响（间接）用到它的动作', () => {
    const next = base.replace('o.click();', 'o.focus(); o.click();');
    expect(fp(next, 'answer')).not.toBe(fp(base, 'answer'));
    expect(fp(next, 'list')).toBe(fp(base, 'list'));
    expect(fp(next, 'title')).toBe(fp(base, 'title'));
  });
  test('注释、缩进、说明文字不算改动；顶层裸语句影响所有动作', () => {
    const cosmetic = base.replace("description: '列表'", "description: '读取订单列表'").replace('function choose', '// 点击\n\nfunction   choose');
    expect(fp(cosmetic, 'list')).toBe(fp(base, 'list'));
    expect(fp(cosmetic, 'answer')).toBe(fp(base, 'answer'));
    const guarded = `if (window !== window.top) return null;\n${base}`;
    expect(fp(guarded, 'title')).not.toBe(fp(base, 'title'));
  });
  test('同名属性不当成引用，通过 this 调用其他动作时整体计入', () => {
    const code = (n: number) => `const list = ${n}; export default { id: 'a', actions: { x: { handler() { return document.list; } }, y: { handler() { return this.actions; } }, z() { return ${n}; } } };`;
    expect(fp(code(1), 'x')).toBe(fp(code(2), 'x'));
    expect(fp(code(1), 'y')).not.toBe(fp(code(2), 'y'));
  });
  test('代码变了，对应的验证记录失效', () => {
    const next = base.replace('o.click();', 'o.focus();');
    expect(Object.keys(validRecords(next, verifiedOf(base))).sort()).toEqual(['list', 'title']);
  });
  test('改写 id 只动 id', () => {
    expect(withSkillId(base, 'orders-2')).toBe(base.replace("id: 'orders'", 'id: "orders-2"'));
    expect(withSkillId(`{ id: 'a', actions: { x() {} } }`, 'b')).toBe(`{ id: "b", actions: { x() {} } }`);
    expect(withSkillId(`const n = 1;\nreturn { id: 'a', actions: { x() {} } }`, 'b')).toBe(`const n = 1;\nreturn { id: "b", actions: { x() {} } }`);
  });
});

describe('给工作台用的信息', () => {
  test('说明、参数和动作位置都对应原文', () => {
    const code = `\n  const helper = 1;\n  export   default { id: 'a', actions: {\n    find: { description: '查' + '找', params: { q: '关键字' }, paramsSchema: { properties: { q: { type: 'string', description: '必填' }, n: { type: 'number' } } }, handler() {} } } };`;
    const find = analyzeSkill(code).actions.find!;
    expect([find.description, find.notes]).toEqual(['查找', { q: { text: '关键字；必填', type: 'string' }, n: { text: '', type: 'number' } }]);
    expect(code.slice(find.start, find.start + 5)).toBe('find:');
    const plain = ` { id: 'a', actions: { x() {} } }`;
    expect(plain.slice(analyzeSkill(plain).actions.x!.start)[0]).toBe('x');
  });
  test('读出使用场景；改场景不影响动作的验证记录', () => {
    const next = base.replace("name: '订单',", "name: '订单', scenes: [{ label: '看列表', prompt: '读取' + '列表' }],");
    expect(analyzeSkill(next).scenes).toEqual([{ label: '看列表', prompt: '读取列表' }]);
    expect(Object.keys(validRecords(next, verifiedOf(base)))).toHaveLength(3);
  });
  test('语法错误给出原文位置', () => {
    expect(findError(base)).toBeNull();
    const bad = base.replace("id: 'orders',", "id: 'orders' @");
    expect(bad[findError(bad)!.pos]).toBe('@');
  });
});

describe('结果对比', () => {
  test('只看结构和有无', () => {
    expect(resultLoss({ a: 1, rows: [{ x: 1 }] }, { a: 9, rows: [{ x: 2, y: 3 }], z: 1 })).toEqual([]);
    expect(resultLoss({ rows: [1, 2] }, { rows: [] })).toEqual(['结果.rows 原来有 2 条，现在为空']);
    expect(resultLoss({ rows: [{ id: 1, n: 'a' }] }, { rows: [{ id: 1 }] })).toEqual(['结果.rows[0].n 没有了']);
    expect(resultLoss({ a: '', b: null }, {})).toEqual([]);
    expect(resultLoss({ a: [1] }, { a: '1' })).toEqual(['结果.a 的类型从 array 变成 string']);
  });
});

describe('回归检查', () => {
  test('新增动作、其余不动：放行并保留验证记录', async () => {
    const r = await check(base.replace('    title: {', '    extra: { handler() { return { ok: true }; } },\n    title: {'));
    expect([r.ok, r.added, r.kept, Object.keys(r.verified)]).toEqual([true, ['extra'], ['list', 'answer', 'title'], ['list', 'answer', 'title']]);
  });
  test('动作丢失、改签名、改 sideEffect、改 id 都退回', async () => {
    const lost = base.replace(/    title: .*\n/, '');
    expect((await check(lost)).problems).toEqual(['「title」（已验证过）不见了']);
    expect((await check(lost, { declared: { title: '用户要求删除' } })).removed).toEqual(['title']);
    expect((await check(base.replace('status:', 'state:'))).problems[0]).toContain('参数 status 没有了');
    expect((await check(base.replace("sideEffect: 'ui'", "sideEffect: 'write'"))).problems[0]).toContain('从 ui 改成了 write');
    expect((await check(base.replace("id: 'orders'", "id: 'x'"))).ok).toBe(false);
  });
  test('改到没法自动验证的动作：没说明就退回，说明了标为待确认', async () => {
    const next = base.replace('o.click();', 'o.focus(); o.click();');
    expect((await check(next)).problems[0]).toContain('「answer」');
    const r = await check(next, { declared: { answer: '修复多选' } });
    expect([r.ok, r.pending, Object.keys(r.verified)]).toEqual([true, ['answer'], ['list', 'title']]);
  });
  test('受影响的读取动作用原来的参数新旧对跑', async () => {
    const next = base.replace('.trim()', '.trim().slice(0, 9)');
    const calls: unknown[] = [];
    const run = (after: TestOutcome) => check(next, {
      verified: verifiedOf(base, { status: '在场' }),
      test: async (code, name, args) => { calls.push([code === base ? 'old' : 'new', name, args]); return code === base ? { ok: true, data: { rows: [1] } } : after; },
    });
    expect((await run({ ok: true, data: { rows: [2] } })).retested).toEqual(['list']);
    expect(calls).toEqual([['old', 'list', { status: '在场' }], ['new', 'list', { status: '在场' }]]);
    expect((await run({ ok: true, data: { rows: [] } })).problems[0]).toContain('现在为空');
    expect((await run({ ok: false, error: 'boom' })).problems[0]).toContain('新版报错：boom');
  });
  test('新版直接报错时，说明理由也不放行；旧版在本页也跑不了则需要说明', async () => {
    const next = base.replace('.trim()', '.trim().slice(0, 9)');
    const declared = { list: '改了' };
    expect((await check(next, { declared, test: async (c) => c === base ? { ok: true, data: 1 } : { ok: false, error: 'x' } })).ok).toBe(false);
    const offline = async (): Promise<TestOutcome> => ({ ok: false, error: '页面不对' });
    expect((await check(next, { test: offline })).ok).toBe(false);
    expect((await check(next, { test: offline, declared })).pending).toEqual(['list']);
  });
  test('写了审批卡的动作标成 none 也不会被自动重跑', async () => {
    const risky = base.replace("sideEffect: 'ui', handler() { pick", "sideEffect: 'none', confirm: () => ({ title: '确认交卷' }), handler() { pick");
    const ran: string[] = [];
    const r = await checkRegression({
      oldCode: risky, newCode: risky.replace('o.click();', 'o.focus(); o.click();'), verified: verifiedOf(risky), declared: {},
      test: async (_code, name) => { ran.push(name); return { ok: true, data: 1 }; },
    });
    expect([ran, r.ok]).toEqual([[], false]);
    expect(r.problems[0]).toContain('无法自动验证：「answer」');
  });
});
