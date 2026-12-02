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
