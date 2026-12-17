// 一个页面只暴露一份技能：重复 exposePage / init 复用已有实例，不会出现两份同时回应握手和调用。
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';

type Listener = (event: { data: unknown; source: unknown; origin: string }) => void;
const AGENT = 'https://agent.example';
let listeners: Set<Listener>;
const saved: Record<string, PropertyDescriptor | undefined> = {};
function set(name: string, value: unknown) {
  if (!(name in saved)) saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

beforeEach(() => {
  listeners = new Set();
  const win: Record<string, unknown> = {
    addEventListener: (type: string, fn: Listener) => { if (type === 'message') listeners.add(fn); },
    removeEventListener: (type: string, fn: Listener) => { if (type === 'message') listeners.delete(fn); },
    postMessage: () => {},
    location: { href: 'https://biz.example/list' },
    frames: { length: 0 },
    opener: null,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  win.parent = win;
  set('window', win);
  set('location', win.location);
  set('sessionStorage', { getItem: () => null, setItem: () => {} });
  set('document', { title: '列表', documentElement: { dataset: {} }, currentScript: null, body: null, addEventListener: () => {} });
});
afterEach(() => {
  for (const [k, d] of Object.entries(saved)) {
    if (d) Object.defineProperty(globalThis, k, d);
    else Reflect.deleteProperty(globalThis, k);
    delete saved[k];
  }
});

const skills = (tag: string) => [{ id: 'orders', name: '订单', description: tag, actions: { list: async () => ({ ok: true, data: tag }) } }];

test('重复 exposePage：复用已有实例，页面上只有一套监听；stop 之后可以重新暴露', async () => {
  const { exposePage } = await import('../src/page/expose.ts');
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const first = exposePage({ bizId: 'orders', allowOrigins: [AGENT], skills: skills('first') });
  const second = exposePage({ bizId: 'orders', allowOrigins: [AGENT], skills: skills('second') });
  expect(second).toBe(first);
  expect(listeners.size).toBe(1);
  expect(warn.mock.calls[0]![0]).toContain('复用已有实例');

  // 换了 bizId：提示怎么换
  exposePage({ bizId: 'crm', allowOrigins: [AGENT], skills: skills('crm') });
  expect(warn.mock.calls[1]![0]).toContain('要换成 bizId=crm');

  first.stop();
  expect(listeners.size).toBe(0);
  const third = exposePage({ bizId: 'crm', allowOrigins: [AGENT], skills: skills('crm') });
  expect(third).not.toBe(first);
  expect(third.info.bizId).toBe('crm');
  third.stop();
  warn.mockRestore();
});

test('握手只有一份回应（之前两份同时回，instance 对不上的那份报「页面已刷新」）', async () => {
  const { exposePage } = await import('../src/page/expose.ts');
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const page = exposePage({ bizId: 'orders', allowOrigins: [AGENT], skills: skills('a'), framePeers: () => [agent as unknown as Window] });
  exposePage({ bizId: 'orders', allowOrigins: [AGENT], skills: skills('b') });
  const posted: Array<Record<string, unknown>> = [];
  const agent = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
  for (const fn of [...listeners]) fn({ data: { mw: 'mindwire/1', type: 'hello' }, source: agent, origin: AGENT });
  expect(posted.filter((m) => m.type === 'ready')).toHaveLength(1);
  page.stop();
  warn.mockRestore();
});

test('MindWire.init 重复调用返回同一实例；destroy 之后可以重新 init', async () => {
  const { init } = await import('../src/page/sdk.ts');
  const info = spyOn(console, 'info').mockImplementation(() => {});
  const a = init({ bizId: 'orders', agentUrl: `${AGENT}/`, skills: skills('a'), panel: false });
  const b = init({ bizId: 'orders', agentUrl: `${AGENT}/`, skills: skills('b'), panel: false });
  expect(b).toBe(a);
  expect(listeners.size).toBe(2); // exposePage + 面板状态监听，各一个
  a.destroy();
  const c = init({ bizId: 'orders', agentUrl: `${AGENT}/`, skills: skills('c'), panel: false });
  expect(c).not.toBe(a);
  c.destroy();
  info.mockRestore();
});

test('addSkills：init 之前排队、之后直接追加；注销只撤自己登记的；技能变化会重新通告', async () => {
  const { init } = await import('../src/page/sdk.ts');
  const { addSkills } = await import('../src/page/expose.ts');
  const skill = (id: string, tag = id) => ({ id, name: id, description: tag, actions: { go: async () => ({ ok: true, data: tag }) } });

  const early = addSkills(skill('early'));         // init 之前：排队
  const dropped = addSkills(skill('dropped'));
  dropped();                                       // 排队期间就注销了：不收
  const page = init({ bizId: 'orders', agentUrl: `${AGENT}/`, skills: [skill('base')], panel: false });

  const posted: Array<Record<string, unknown>> = [];
  const agent = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
  (window as unknown as { opener: unknown }).opener = agent; // 智能体是打开本页的那个窗口
  for (const fn of [...listeners]) fn({ data: { mw: 'mindwire/1', type: 'hello' }, source: agent, origin: AGENT });
  const instance = (posted.find((m) => m.type === 'ready')!.page as { instance: string }).instance;
  const listTools = async () => {
    posted.length = 0;
    for (const fn of [...listeners]) await fn({ data: { mw: 'mindwire/1', type: 'call', id: 'x', instance, op: 'list_tools', input: {} }, source: agent, origin: AGENT });
    const reply = posted.find((m) => m.type === 'reply') as { result: { tools: { name: string }[] } };
    return reply.result.tools.map((t) => t.name);
  };
  expect(await listTools()).toEqual(['base', 'early']);

  const offDetail = page.addSkills([skill('detail')]); // 之后：直接追加
  const offGlobal = addSkills(skill('global'));        // 全局入口也落到同一个页面
  expect(await listTools()).toEqual(['base', 'early', 'detail', 'global']);
  expect(() => page.addSkills(skill('detail'))).toThrow(/skill id 重复：detail/);

  // 增删合并成一次重新通告
  posted.length = 0;
  offDetail(); early();
  await Promise.resolve();
  expect(posted.filter((m) => m.type === 'ready')).toHaveLength(1);
  expect(await listTools()).toEqual(['base', 'global']);

  // 旧的注销函数不会误删后来同 id 重新登记的技能
  offGlobal();
  page.addSkills(skill('global', 'v2'));
  offGlobal();
  expect(await listTools()).toEqual(['base', 'global']);
  page.removeSkills('global');
  expect(await listTools()).toEqual(['base']);
  page.destroy();
});

test('state / owner / skills()：页面状态随 list_tools 上报；调试清单带登记者和可用性', async () => {
  const { init } = await import('../src/page/sdk.ts');
  const { addSkills, listSkills } = await import('../src/page/expose.ts');
  let selected: string | null = null;
  const order = { id: 'order', name: '订单', description: 'o', state: () => ({ selected }), actions: { refund: { sideEffect: 'write' as const, available: () => selected ? true : '先选中一张订单', handler: async () => ({ ok: true }) } } };
  const off = addSkills(order, { owner: 'OrderDetail' });
  expect(listSkills()).toEqual([{ id: 'order', name: '订单', owner: 'OrderDetail', available: true, pending: true, actions: [{ name: 'refund', sideEffect: 'write', available: '先选中一张订单' }] }]);

  const page = init({ bizId: 'orders', agentUrl: `${AGENT}/`, panel: false, state: () => ({ route: '/orders', fn: () => 1 }) });
  expect(page.skills()[0]!.owner).toBe('OrderDetail');
  expect(listSkills()[0]).not.toHaveProperty('pending');
  expect(() => addSkills({ ...order }, { owner: 'Refund' })).toThrow('已经被「OrderDetail」登记过（这次是「Refund」）');

  const posted: Array<Record<string, unknown>> = [];
  const agent = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
  (window as unknown as { opener: unknown }).opener = agent;
  for (const fn of [...listeners]) fn({ data: { mw: 'mindwire/1', type: 'hello' }, source: agent, origin: AGENT });
  const instance = (posted.find((m) => m.type === 'ready')!.page as { instance: string }).instance;
  const list = async () => {
    posted.length = 0;
    for (const fn of [...listeners]) await fn({ data: { mw: 'mindwire/1', type: 'call', id: 'x', instance, op: 'list_tools', input: {} }, source: agent, origin: AGENT });
    return (posted.find((m) => m.type === 'reply') as { result: { tools: { description: string }[]; state: unknown } }).result;
  };
  let r = await list();
  expect(r.state).toEqual({ skills: { order: { selected: null } }, page: { route: '/orders' } }); // 函数被 JSON 滤掉
  expect(r.tools[0]!.description).toContain('【暂不可用：先选中一张订单】');
  selected = 'O-1';
  r = await list();
  expect(r.state).toEqual({ skills: { order: { selected: 'O-1' } }, page: { route: '/orders' } });
  expect(r.tools[0]!.description).not.toContain('暂不可用');
  off();
  page.destroy();
});

test('宿主页覆写全局 Map / Set / URL 时，init / list_tools / invoke / confirm / addSkills 仍正常工作', async () => {
  const { init } = await import('../src/page/sdk.ts');
  const NativeURL = globalThis.URL;
  // 模拟老 JSP 页面把 Map/Set 覆盖成非迭代假实现、把 URL 覆盖成字符串
  set('Map', function LegacyMap() { throw new Error('LegacyMap should not be used'); });
  set('Set', function LegacySet() { throw new Error('LegacySet should not be used'); });
  set('URL', 'http://legacy.invalid/url');
  (document as unknown as { createElement: (tag: string) => unknown }).createElement = (tag: string) => {
    if (tag !== 'a') return {};
    let current = '';
    return {
      get href() { return current; },
      set href(v: string) { current = new NativeURL(v, 'https://biz.example/list').href; },
      get protocol() { return new NativeURL(current).protocol; },
      get origin() { return new NativeURL(current).origin; },
      get host() { return new NativeURL(current).host; },
    };
  };

  let savedCount = 0;
  const page = init({
    bizId: 'legacy',
    agentUrl: `${AGENT}/panel/`,
    panel: false,
    domains: [{ id: 'form', label: '表单', oneLiner: '表单读写与保存' }],
    skills: [{
      id: 'cab',
      name: 'CAB',
      description: '老页面表单',
      domains: ['form'],
      actions: {
        read: { description: '读取', paramsSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }, handler: async (p) => ({ ok: true, data: { id: p.id } }) },
        save: { description: '保存', sideEffect: 'write', handler: async () => { savedCount += 1; return { ok: true, data: { savedCount } }; } },
      },
    }],
  });

  const posted: Array<Record<string, unknown>> = [];
  const agent = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
  (window as unknown as { opener: unknown }).opener = agent;
  for (const fn of [...listeners]) fn({ data: { mw: 'mindwire/1', type: 'hello' }, source: agent, origin: AGENT });
  const ready = posted.find((m) => m.type === 'ready');
  expect(ready).toBeDefined();
  const instance = (ready!.page as { instance: string }).instance;

  // list_tools
  posted.length = 0;
  for (const fn of [...listeners]) await fn({ data: { mw: 'mindwire/1', type: 'call', id: 'c1', instance, op: 'list_tools', input: { domain: 'form' } }, source: agent, origin: AGENT });
  const listed = posted.find((m) => m.type === 'reply' && m.id === 'c1') as { ok: boolean; result: { tools: { name: string }[] } };
  expect(listed.ok).toBe(true);
  expect(listed.result.tools.map((t) => t.name)).toEqual(['cab']);

  // invoke read
  posted.length = 0;
  for (const fn of [...listeners]) await fn({ data: { mw: 'mindwire/1', type: 'call', id: 'c2', instance, op: 'invoke', input: { tool: 'cab', args: { action: 'read', params: { id: '42' } } } }, source: agent, origin: AGENT });
  const readRes = posted.find((m) => m.type === 'reply' && m.id === 'c2') as { ok: boolean; result: { data: { id: string } } };
  expect(readRes.ok).toBe(true);
  expect(readRes.result.data).toEqual({ id: '42' });

  // invoke write + confirm_ack + confirm_result
  posted.length = 0;
  const invokePromise = Promise.all([...listeners].map((fn) =>
    fn({ data: { mw: 'mindwire/1', type: 'call', id: 'c3', instance, op: 'invoke', input: { tool: 'cab', args: { action: 'save' } } }, source: agent, origin: AGENT }),
  ));
  await Promise.resolve();
  const confirmMsg = posted.find((m) => m.type === 'confirm') as { confirmId: string } | undefined;
  expect(confirmMsg).toBeDefined();
  for (const fn of [...listeners]) fn({ data: { mw: 'mindwire/1', type: 'confirm_ack', confirmId: confirmMsg!.confirmId }, source: agent, origin: AGENT });
  for (const fn of [...listeners]) fn({ data: { mw: 'mindwire/1', type: 'confirm_result', confirmId: confirmMsg!.confirmId, approved: true }, source: agent, origin: AGENT });
  await invokePromise;
  const saveRes = posted.find((m) => m.type === 'reply' && m.id === 'c3') as { ok: boolean; result: { data: { savedCount: number } } };
  expect(saveRes.ok).toBe(true);
  expect(saveRes.result.data.savedCount).toBe(1);

  // 动态增删技能 + ready 重新通告
  posted.length = 0;
  const offExtra = page.addSkills({ id: 'extra', name: '附加', description: 'e', actions: { ping: async () => ({ ok: true }) } });
  await Promise.resolve();
  expect(posted.some((m) => m.type === 'ready')).toBe(true);
  offExtra();
  page.destroy();
});

test('ctx.notify：动作返回之后，通知发给发起调用的智能体', async () => {
  const { exposePage } = await import('../src/page/expose.ts');
  let later!: () => void;
  const play = { events: { done: '播完' }, handler: async (_p: unknown, ctx: any) => { later = () => ctx.notify('done', { n: 1 }); return { ok: true }; } };
  const page = exposePage({ bizId: 'orders', allowOrigins: [AGENT], skills: [{ id: 'player', name: '播放', description: 'd', actions: { play } }] });
  const posted: Array<Record<string, any>> = [];
  const agent = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
  (window as unknown as { opener: unknown }).opener = agent;
  const call = async (op: string, input: object) => { for (const fn of [...listeners]) await fn({ data: { mw: 'mindwire/1', type: 'call', id: op, instance: page.info.instance, op, input }, source: agent, origin: AGENT }); };
  await call('list_tools', {});
  expect(posted.at(-1)!.result.tools[0]).toMatchObject({ actions: [{ name: 'play', sideEffect: 'none' }], events: { done: '播完' } });
  await call('invoke', { tool: 'player', args: { action: 'play' } });
  expect(posted.at(-1)!.type).toBe('reply');
  later();
  expect(posted.at(-1)).toEqual({ mw: 'mindwire/1', type: 'event', instance: page.info.instance, tool: 'player', event: 'done', data: '{"n":1}' });
  page.stop();
});
