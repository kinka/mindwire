import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { MAX_WAKES, Waiter, describeWait, hubWaits, parseWait, pick, satisfied, waitTools, type Wake, type WaitSkill } from '../src/agent/waits.ts';

const skill: WaitSkill = {
  id: 'player',
  actions: [{ name: 'play', sideEffect: 'ui' }, { name: 'status', sideEffect: 'none' }],
  events: { stopped: '连播停下时' },
};
const base = { reason: '连播结束', next: '汇报' };
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

describe('等待条件', () => {
  const parse = (raw: Record<string, unknown>) => parseWait({ ...base, ...raw }, [skill]);
  test('认带页面前缀的工具名；默认比较方式', () => {
    expect(parse({ mode: 'event', skill: 'erp_com__player', event: 'stopped' })).toMatchObject({ skill: 'player', event: 'stopped' });
    expect(parse({ mode: 'check', action: 'status', field: 'data.running', value: false })).toMatchObject({ skill: 'player', field: 'running', op: 'equals', value: 'false', everyMs: 30_000 });
    expect(parse({ mode: 'check', action: 'status', seconds: 1 })).toMatchObject({ op: 'changed', everyMs: 10_000 });
    expect(parse({ mode: 'timer', seconds: 60, times: 999 })).toMatchObject({ times: MAX_WAKES });
  });
  test('写错了说明怎么改', () => {
    expect(() => parse({ mode: 'event', event: 'x' })).toThrow('可用：stopped');
    expect(() => parse({ mode: 'check', action: 'play' })).toThrow('不是读取动作');
    expect(() => parse({ mode: 'check', skill: 'nope', action: 'status' })).toThrow('没有技能');
    expect(() => parse({ mode: 'timer' })).toThrow('seconds');
  });
  test('取值和比较', () => {
    expect(pick({ a: [{ b: 0 }] }, 'a.0.b')).toBe(0);
    expect(pick({ a: 1 }, 'toString')).toBeUndefined();
    expect(satisfied('gte', '10', '9')).toBe(true);
    expect(satisfied('changed', 'a', '', undefined)).toBe(false);
    expect(['', 'null', '[]', '单元测验'].map((v) => satisfied('not_empty', v, ''))).toEqual([false, false, false, true]);
  });
});

describe('唤醒', () => {
  let busy = true; let data: any; let wakes: Wake[]; let notices: string[]; let w: Waiter;
  beforeEach(() => {
    jest.useFakeTimers();
    busy = true; data = { running: true }; wakes = []; notices = [];
    w = new Waiter({
      skills: () => [skill], busy: () => busy, changed() {}, notice: (t) => notices.push(t),
      read: async () => { if (data instanceof Error) throw data; return data; },
      wake: async (x) => { wakes.push(x); w.runStart('wake'); busy = true; return true; },
    });
    w.runStart('user');
  });
  afterEach(() => { w.cancel(); jest.useRealTimers(); });
  const start = (raw: Record<string, unknown>) => w.start(parseWait({ ...base, ...raw }, [skill]));
  const endRun = async (aborted = false) => { busy = false; w.runEnd(aborted); jest.advanceTimersByTime(0); await flush(); };
  const pass = async (ms: number) => { jest.advanceTimersByTime(ms); await flush(); };

  test('通知唤醒一次；智能体忙时等这一轮结束', async () => {
    await start({ mode: 'event', event: 'stopped' });
    w.onEvent({ skill: 'player', event: 'stopped', data: '{"at":3}' });
    await flush();
    expect(wakes).toHaveLength(0);
    await endRun();
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.context).toContain('{"at":3}');
    expect(w.active).toBeNull();
  });
  test('登记之前就来了的通知不会漏', async () => {
    w.onEvent({ skill: 'player', event: 'stopped' });
    expect((await start({ mode: 'event', event: 'stopped' })).waiting).toBe(false);
  });
  test('检查到条件满足才唤醒；字段不存在当场报错', async () => {
    await expect(start({ mode: 'check', action: 'status', field: 'nope', value: '1' })).rejects.toThrow('running');
    await start({ mode: 'check', action: 'status', field: 'running', value: 'false' });
    await endRun();
    await pass(30_000);
    expect(wakes).toHaveLength(0);
    data = { running: false };
    await pass(30_000);
    expect(wakes[0]!.context).toContain('running = false');
  });
  test('字段还是空的，状态条写清楚；有内容了就唤醒', async () => {
    data = { stopReason: '' };
    await start({ mode: 'check', action: 'status', field: 'stopReason', op: 'not_empty' });
    expect(describeWait(w.active!).detail).toContain('当前 stopReason 还是空的');
    await endRun();
    data = { stopReason: '当前是单元测验' };
    await pass(30_000);
    expect(wakes[0]!.context).toContain('stopReason = 当前是单元测验');
  });
  test('连续三次检查失败也唤醒说明', async () => {
    await start({ mode: 'check', action: 'status', field: 'running', value: 'false' });
    await endRun();
    data = new Error('页面没了');
    for (let i = 0; i < 3; i++) await pass(30_000);
    expect(wakes[0]!.context).toContain('页面没了');
  });
  test('循环从每轮结束后重新计时，到次数为止', async () => {
    await start({ mode: 'timer', seconds: 60, times: 2 });
    await endRun();
    await pass(60_000);
    expect(wakes).toHaveLength(1);
    await pass(600_000); // 这一轮还没跑完，不叠加
    expect(wakes).toHaveLength(1);
    await endRun(); await pass(60_000);
    expect(wakes).toHaveLength(2);
    expect(wakes[1]!.context).toContain('最后一次');
    await endRun(); await pass(600_000);
    expect(wakes).toHaveLength(2);
  });
  test('到时限、页面重新加载都会唤醒；点停止就取消', async () => {
    await start({ mode: 'event', event: 'stopped', timeout_minutes: 5 });
    await endRun(); await pass(300_000);
    expect(wakes[0]!.context).toContain('时限');
    await start({ mode: 'event', event: 'stopped' });
    await endRun(); w.pageReloaded(); await flush();
    expect(wakes[1]!.context).toContain('重新加载');
    await start({ mode: 'event', event: 'stopped' });
    await endRun(true);
    expect(w.active).toBeNull();
  });
  test('没有用户参与的自动唤醒有上限，用户说话后重新计', async () => {
    for (let i = 0; i < MAX_WAKES; i++) { await start({ mode: 'timer', seconds: 10 }); await endRun(); await pass(10_000); }
    expect(wakes).toHaveLength(MAX_WAKES);
    await expect(start({ mode: 'timer', seconds: 10 })).rejects.toThrow('汇报');
    w.runStart('user');
    expect((await start({ mode: 'timer', seconds: 10 })).waiting).toBe(true);
  });
  test('登记成功就结束本轮；正在等待时才给取消工具', async () => {
    const [wait, none] = waitTools(w, () => [skill]);
    expect(none).toBeUndefined();
    expect(await wait!.execute('1', { ...base, mode: 'timer', seconds: 60 })).toMatchObject({ terminate: true });
    expect(waitTools(w, () => [skill]).map((t) => t.name)).toEqual(['wait_for', 'cancel_wait']);
  });
});

describe('接业务页（hubWaits）', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  function fakeHub() {
    const hub = new EventTarget() as any;
    hub.pages = [];
    hub.list = () => hub.pages;
    hub.get = (key: string) => hub.pages.find((p: any) => p.key === key);
    hub.invoke = async (key: string, tool: string, args: any) => ({ data: { key, tool, args } });
    hub.listTools = async (key: string) => { hub.get(key).tools = { tools: [tool] }; };
    return hub;
  }
  const tool = { name: 'player', description: '', actions: skill.actions, events: skill.events };
  const page = (key: string, instance: string) => ({ key, info: { instance }, tools: { tools: [tool] } });
  const waiterFor = (waits: ReturnType<typeof hubWaits>) => {
    const wakes: Wake[] = [];
    const w = new Waiter({ skills: waits.skills, read: waits.read, busy: () => false, changed() {}, notice() {}, wake: async (x) => { wakes.push(x); return true; } });
    waits.bind(w);
    return { w, wakes, start: (raw: object) => w.start(parseWait({ ...base, ...raw }, waits.skills())) };
  };

  test('两个页面有同名技能：要写全工具名，只认那个页面的通知', async () => {
    const hub = fakeHub(); hub.pages = [page('a', '1'), page('b', '2')];
    const { wakes, start } = waiterFor(hubWaits(hub));
    expect(() => parseWait({ ...base, mode: 'event', skill: 'player', event: 'stopped' }, hubWaits(hub).skills())).toThrow('a__player、b__player');
    await start({ mode: 'event', skill: 'b__player', event: 'stopped' });
    const send = (p: any) => hub.dispatchEvent(new CustomEvent('skill-event', { detail: { page: p, tool: 'player', event: 'stopped', data: '1' } }));
    send(hub.pages[0]); await flush();
    expect(wakes).toHaveLength(0);
    send(hub.pages[1]); await flush();
    expect(wakes).toHaveLength(1);
  });
  test('读取动作发到技能所在的页面；清单作废了先重新取', async () => {
    const hub = fakeHub(); hub.pages = [{ ...page('a', '1'), tools: undefined }];
    expect(await hubWaits(hub).read('a__player', 'status', { x: 1 })).toEqual({ key: 'a', tool: 'player', args: { action: 'status', params: { x: 1 } } });
    await expect(hubWaits(hub).read('z__player', 'status', {})).rejects.toThrow('不在线');
  });
  test('页面刷新后重新连上、或者关掉，都会唤醒说明', async () => {
    for (const [after, why] of [[[page('a', '2')], '重新加载'], [[], '不在了']] as const) {
      const hub = fakeHub(); hub.pages = [page('a', '1')];
      const { wakes, start } = waiterFor(hubWaits(hub));
      await start({ mode: 'event', skill: 'a__player', event: 'stopped' });
      hub.dispatchEvent(new Event('change')); jest.advanceTimersByTime(5_000); await flush();
      expect(wakes).toHaveLength(0); // 页面还在，只是技能有变化
      hub.pages = after; hub.dispatchEvent(new Event('change')); jest.advanceTimersByTime(5_000); await flush();
      expect(wakes[0]!.context).toContain(why);
    }
  });
  test('旧版页面 SDK 没上报动作信息：提示改用 timer', () => {
    expect(() => parseWait({ ...base, mode: 'event', skill: 'old', event: 'x' }, [{ id: 'old' }])).toThrow('timer');
  });
});
