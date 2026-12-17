import { describe, expect, test } from 'bun:test';
import type { SkillDefinition } from '@kinka/mindwire/core';
import { frameErrors, actionPrompt, describeLiveSkill, mergeLiveSkills, mergeToolLists, pageScenes, sendsDirectly, type LiveSkill } from '../src/shared/tools.ts';

const ok = () => ({ ok: true });
const orders: SkillDefinition = {
  id: 'orders', name: '订单助手', description: '查订单',
  actions: {
    list: ok,
    search: {
      description: '按关键词查', handler: ok,
      paramsSchema: { type: 'object', required: ['keyword'], properties: { keyword: { type: 'string', description: '关键词' } } },
      params: { status: '状态' },
    },
    close: { description: '关闭订单', sideEffect: 'write', handler: ok, available: () => '请先选中订单' },
    hidden: { handler: ok, available: () => false },
  },
};
const failed = (storedId: string): LiveSkill => ({ storedId, id: storedId, name: storedId, description: '', available: false, actions: [], error: '坏了' });

describe('可用工具清单', () => {
  test('列出动作、副作用、参数和可用性；available 为 false 的不列', () => {
    const live = describeLiveSkill('stored-orders', orders);
    expect(live.storedId).toBe('stored-orders');
    expect(live.id).toBe('orders');
    expect(live.actions.map((a) => [a.name, a.sideEffect, a.available])).toEqual([
      ['list', 'none', true], ['search', 'none', true], ['close', 'write', '请先选中订单'],
    ]);
    expect(live.actions[1]!.params).toEqual([
      { name: 'keyword', type: 'string', required: true, description: '关键词' },
      { name: 'status', required: false, description: '状态' },
    ]);
    expect(structuredClone(live)).toEqual(live); // 能跨 postMessage
  });

  test('合并多个 frame：去重，成功加载的优先于失败的', () => {
    const live = describeLiveSkill('a', orders);
    expect(mergeLiveSkills([[failed('a'), failed('b')], [live]])).toEqual([live, failed('b')]);
    expect(mergeLiveSkills([[live], [failed('a')]])).toEqual([live]);
  });

  test('合并两个执行环境的工具，都保留', () => {
    const merged = mergeToolLists([
      { tools: [{ name: 'a', description: '1' }], state: { skills: { a: 1 } } },
      { tools: [{ name: 'b', description: '2' }, { name: 'a', description: '重复' }], state: { skills: { a: 9, b: 2 } } },
    ]);
    expect(merged.tools.map((t) => t.description)).toEqual(['1', '2']);
    expect(merged.state).toEqual({ skills: { a: 1, b: 2 } });
    expect(mergeToolLists([{ tools: [] }])).toEqual({ tools: [] });
  });

  test('点击动作生成的提示词带上必填参数', () => {
    const live = describeLiveSkill('orders', orders);
    expect(actionPrompt(live, live.actions[0]!)).toBe('用「订单助手」的 list');
    expect(actionPrompt(live, live.actions[1]!)).toBe('用「订单助手」的 search：按关键词查（keyword=）');
  });
});

describe('使用场景', () => {
  const skill = (id: string, extra: Partial<SkillDefinition> = {}) => describeLiveSkill(id, { ...orders, id, ...extra });
  const labels = (skills: LiveSkill[]) => pageScenes(skills).map((s) => s.label);

  test('优先用技能自带的，多个技能轮流取，最后总有一个通用场景', () => {
    const scenes = (p: string) => [1, 2, 3, 4].map((n) => ({ label: p + n, prompt: 'x' }));
    expect(labels([skill('a', { scenes: scenes('a') }), skill('b', { scenes: scenes('b') })])).toEqual(['a1', 'b1', 'a2', 'b2', 'a3', 'b3', '还能帮我做什么？']);
  });
  test('没写场景时用不需要填参数的读取动作顶上；加载失败的技能不算', () => {
    const read = { description: '读取订单列表，含状态', handler: ok };
    expect(labels([skill('a', { actions: { ...orders.actions, read } })])).toEqual(['读取订单列表', '还能帮我做什么？']);
    expect(labels([failed('x')])).toEqual([]);
  });
  test('格式不对的忽略；带【占位】的不直接发送', () => {
    const s = skill('a', { scenes: [{ label: '', prompt: 'x' }, null, { label: '查', prompt: '查【订单号】' }] as never });
    expect(s.scenes).toEqual([{ label: '查', prompt: '查【订单号】' }]);
    expect(sendsDirectly(s.scenes![0]!)).toBe(false);
  });
});

test('多个 frame 都失败时，主页面的原因不会被子 iframe 的盖掉', () => {
  const top = { frameId: 0, error: '没有找到题目' };
  expect(frameErrors([top])).toBe('没有找到题目');
  expect(frameErrors([top, { frameId: 5, error: '没有找到题目' }])).toBe('没有找到题目');
  expect(frameErrors([top, { frameId: 5, error: '没有 #container' }])).toMatch(/^没有找到题目（.*内嵌 iframe.*没有 #container/);
  expect(frameErrors([{ frameId: 5, error: 'x' }])).toBe('x');
  expect(frameErrors([])).toBe('');
});
