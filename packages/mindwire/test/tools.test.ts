// 技能多的页面：超过上限收起成目录，page_open 打开后下一轮展开；页面状态拼成隐藏上下文。
import { expect, test } from 'bun:test';
import type { PageConn, PageHub } from '../src/agent/hub.ts';
import { EXPAND_LIMIT, pageContext, pageTools, splitTools } from '../src/agent/tools.ts';
import { isHidden } from '../src/agent/context.ts';
import type { ListToolsResult, ToolDefinition } from '../src/core/wire.ts';

const def = (name: string, domains?: string[]): ToolDefinition => ({ name, description: `${name} 的说明\nactions:\n- go()`, ...(domains ? { domains } : {}) });

function fakeHub(result: ListToolsResult, bizId = 'erp') {
  const page = { key: bizId, info: { instance: 'i', bizId, url: 'https://biz.example/', title: '业务页' }, channel: 'iframe', origin: 'https://biz.example' } as PageConn;
  const calls: string[] = [];
  const hub = {
    list: () => [page],
    get: (key: string) => key === page.key ? page : undefined,
    async listTools() { page.tools = result; return result; },
    async invoke(_key: string, tool: string) { calls.push(tool); return { data: 'ok' }; },
  } as unknown as PageHub;
  return { hub, page, calls };
}

test('splitTools：不超上限全展开；有领域时无领域的照常展开；打开过的始终展开', () => {
  const few = [def('a'), def('b')];
  expect(splitTools(few, undefined, new Set()).collapsed).toEqual([]);
  const many = [def('nav'), ...Array.from({ length: EXPAND_LIMIT }, (_, i) => def(`o${i}`, ['orders']))];
  const domains = [{ id: 'orders', label: '订单', oneLiner: '订单' }];
  const s1 = splitTools(many, domains, new Set(['o3']));
  expect(s1.expanded.map((t) => t.name)).toEqual(['nav', 'o3']);
  expect(s1.collapsed).toHaveLength(EXPAND_LIMIT - 1);
  // 没声明领域：全部收起
  expect(splitTools(many, undefined, new Set()).expanded).toEqual([]);
});

test('pageTools：收起的技能进 page_open 目录；打开后本轮返回完整说明，下一轮直接展开', async () => {
  const defs = Array.from({ length: 15 }, (_, i) => def(`s${i}`));
  const { hub, calls } = fakeHub({ tools: defs });
  const first = await pageTools(hub);
  expect(first.map((t) => t.name)).toEqual(['page_list', 'page_call', 'page_open']);
  const open = first.find((t) => t.name === 'page_open')!;
  expect(open.description).toContain('页面 erp（业务页）收起了 15 个技能');
  expect(open.description).toContain('- s7：s7 的说明');

  const opened = await open.execute('1', { page: 'erp', skills: ['s2', 's9', 'nope'] } as any, undefined as any);
  const text = (opened.content[0] as { text: string }).text;
  expect(text).toContain('已打开 2 个技能');
  expect(text).toContain('没找到：nope');
  expect(text).toContain('## s9\ns9 的说明\nactions:');
  await expect(open.execute('2', { page: 'erp' } as any, undefined as any)).rejects.toThrow('至少给一个');

  const second = await pageTools(hub);
  expect(second.map((t) => t.name)).toEqual(['erp__s2', 'erp__s9', 'page_list', 'page_call', 'page_open']);
  await second[0]!.execute('3', { action: 'go' } as any, undefined as any);
  expect(calls).toEqual(['s2']);

  // page_list 对大页面只列名字和首行
  const listed = await second.find((t) => t.name === 'page_list')!.execute('4', {} as any, undefined as any);
  expect((listed.details as any)[0].tools[0]).toEqual({ name: 's0', summary: 's0 的说明' });
});

test('pageTools：按领域打开；expandLimit 可调', async () => {
  const defs = [def('nav'), def('a1', ['a']), def('a2', ['a']), def('b1', ['b'])];
  const domains = [{ id: 'a', label: 'A 模块', oneLiner: '管 A' }, { id: 'b', label: 'B 模块', oneLiner: '管 B' }];
  const { hub } = fakeHub({ tools: defs, domains }, 'mod');
  const tools = await pageTools(hub, { expandLimit: 2 });
  expect(tools.map((t) => t.name)).toEqual(['mod__nav', 'page_list', 'page_call', 'page_open']);
  const open = tools.at(-1)!;
  expect(open.description).toContain('- 领域 a（A 模块，2 个）：管 A｜a1、a2');
  await open.execute('1', { page: 'mod', domain: 'a' } as any, undefined as any);
  expect((await pageTools(hub, { expandLimit: 2 })).map((t) => t.name).slice(0, 3)).toEqual(['mod__nav', 'mod__a1', 'mod__a2']);
  expect((await pageTools(hub, { expandLimit: Infinity })).length).toBe(4 + 3);
});

test('pageContext：页面状态拼成隐藏上下文，过长截断；没有状态不出块', async () => {
  const { hub } = fakeHub({ tools: [], state: { page: { route: '/orders/O-1' }, skills: { order: { selected: 'O-1' } } } });
  await pageTools(hub);
  const [block] = pageContext(hub);
  expect(isHidden(block)).toBe(true);
  expect(block).toStartWith('<page-context page="erp" name="业务页">');
  expect(block).toContain('"route":"/orders/O-1"');
  const big = fakeHub({ tools: [], state: { page: 'x'.repeat(10_000) } });
  await pageTools(big.hub);
  expect(pageContext(big.hub)[0]).toContain('已截断');
  const none = fakeHub({ tools: [] });
  await pageTools(none.hub);
  expect(pageContext(none.hub)).toEqual([]);
});
