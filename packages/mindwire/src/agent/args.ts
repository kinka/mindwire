// 有的模型会把整份工具参数多包一层：要 { action }，给的是 { params: { action } }。在校验之前拆开，省得白白失败重试。
import type { AgentTool } from '@earendil-works/pi-agent-core';

const WRAPPERS = new Set(['params', 'args', 'arguments']);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * 只拆确定是多包的：外层只有这一个键、缺必填项，而里面必填项齐全。
 * 这样的调用原样执行必定校验失败，所以不会改变任何本来能成功的调用。拆不了就原样返回。
 */
export function unwrapArgs(args: unknown, required: unknown): unknown {
  if (!Array.isArray(required) || !required.length) return args;
  const complete = (v: Record<string, unknown>) => required.every((k) => Object.hasOwn(v, k));
  let value = args;
  for (let depth = 0; depth < 3 && isObject(value) && !complete(value); depth++) {
    const keys = Object.keys(value);
    if (keys.length !== 1 || !WRAPPERS.has(keys[0]!)) return args;
    value = value[keys[0]!];
  }
  return isObject(value) && complete(value) ? value : args;
}

/** 给工具加上拆包；工具自己的 prepareArguments 照常在其后执行。 */
export function withUnwrap<T extends AgentTool<any>>(tool: T): T {
  const own = tool.prepareArguments?.bind(tool);
  const prepareArguments = (args: unknown) => {
    const value = unwrapArgs(args, (tool.parameters as { required?: unknown })?.required);
    return own ? own(value) : value;
  };
  return { ...tool, prepareArguments } as T;
}
