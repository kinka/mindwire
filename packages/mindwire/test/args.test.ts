import { expect, test } from 'bun:test';
import { unwrapArgs, withUnwrap } from '../src/agent/args.ts';
import { offersOf } from '../src/agent/offers.ts';

test('unwrapArgs: removes the extra layer only when the call could not have worked as sent', () => {
  const call = { action: 'list', params: { page: 2 } };
  expect(unwrapArgs({ params: call }, ['action'])).toBe(call);
  expect(unwrapArgs({ arguments: { params: call } }, ['action'])).toBe(call);
  for (const [args, required] of [
    [call, ['action']],                                   // 正常调用，里面的 params 不动
    [{ params: { action: 'x' } }, ['params']],            // params 本来就是必填项
    [{ params: { action: 'x' } }, []],                    // 没有必填项，无从判断
    [{ params: { page: 2 } }, ['action']],                // 里面也缺，交给校验报错
    [{ params: call, other: 1 }, ['action']],             // 外层还有别的键
    [{ data: call }, ['action']],
    [{ params: 'action' }, ['action']], [{ params: [call] }, ['action']], [null, ['action']],
  ] as Array<[unknown, string[]]>) expect(unwrapArgs(args, required)).toBe(args);
});

test('withUnwrap: a tool keeps its own prepareArguments', () => {
  const tool: any = { name: 't', parameters: { type: 'object', required: ['a'] }, prepareArguments: (v: any) => ({ ...v, seen: true }) };
  expect(withUnwrap(tool).prepareArguments!({ params: { a: 1 } })).toEqual({ a: 1, seen: true });
});

test('offersOf reads wrapped arguments, so saved sessions redraw their buttons', () => {
  const options = [{ label: 'a', message: 'b' }];
  expect(offersOf({ params: { options } })).toEqual(options);
});
