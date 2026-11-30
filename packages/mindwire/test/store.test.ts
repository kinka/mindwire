import { expect, test } from 'bun:test';
import { INTERRUPTED, repair } from '../src/agent/store.ts';

const user = { role: 'user', content: '跳到统计页并告诉我数据', timestamp: 1 } as any;
const call = (id: string, name = 'tickets__view') => ({ type: 'toolCall', id, name, arguments: {} });
const assistant = (...calls: any[]) => ({ role: 'assistant', content: [{ type: 'text', text: '' }, ...calls], timestamp: 2 } as any);
const result = (id: string) => ({ role: 'toolResult', toolCallId: id, toolName: 'tickets__view', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 3 } as any);
const reply = { role: 'assistant', content: [{ type: 'text', text: '完成' }], timestamp: 4 } as any;

test('完整结束的会话不动', () => {
  const r = repair([user, assistant(call('a')), result('a'), reply]);
  expect(r).toMatchObject({ interrupted: false, repaired: 0 });
  expect(r.messages).toHaveLength(4);
});

test('工具有结果但模型还没回复：可继续，不补结果', () => {
  const r = repair([user, assistant(call('a')), result('a')]);
  expect(r).toMatchObject({ interrupted: true, repaired: 0 });
});

test('调用发出后被打断：补「结果未知」并标为可继续', () => {
  const r = repair([user, assistant(call('a'), call('b')), result('a')]);
  expect(r).toMatchObject({ interrupted: true, repaired: 1 });
  const added = r.messages.at(-1) as any;
  expect(added).toMatchObject({ role: 'toolResult', toolCallId: 'b', isError: true });
  expect(added.content[0].text).toBe(INTERRUPTED);
});

test('只发了用户消息就被打断：可继续', () => {
  expect(repair([user])).toMatchObject({ interrupted: true, repaired: 0 });
});

test('不修改传入的数组', () => {
  const input = [user, assistant(call('a'))];
  repair(input);
  expect(input).toHaveLength(2);
});
