import { promisesAction } from '../src/agent/stall.ts';
import { describe, expect, test } from 'bun:test';
import type { AgentMessage, StreamFn } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream, type AssistantMessage, type Context } from '@earendil-works/pi-ai';
import { AgentRuntime } from '../src/agent/runtime.ts';
import { defineAgent } from '../src/agent/profiles.ts';
import { defaults, endpoint, listModels, settingsStore, type Settings } from '../src/agent/model.ts';
import { Trimmer, budget, estimate, trimContext } from '../src/agent/trim.ts';
import { lastOffers, offerTool, offersOf } from '../src/agent/offers.ts';
import { hiddenTag, summaryTranscript, titleOf, userText } from '../src/agent/context.ts';
import type { Session, SessionStore, SessionSummary } from '../src/agent/store.ts';

const settings: Settings = { ...defaults, baseUrl: 'https://gw.invalid', apiKey: 'k', model: 'm' };

describe('hidden context', () => {
  test('any <*-context> part stays out of the visible text and the title', () => {
    const content = [{ type: 'text', text: '把这页标题改成问句' }, { type: 'text', text: '<editor-context page="01">\n{}\n</editor-context>' }, { type: 'text', text: '<page-context>x</page-context>' }];
    expect(userText(content)).toBe('把这页标题改成问句');
    expect(titleOf([{ role: 'user', content }])).toBe('把这页标题改成问句');
    expect(hiddenTag('<editor-context deck>')).toBe('editor-context');
    expect(hiddenTag('<context>')).toBe('context');
    expect(hiddenTag('<b>context</b>')).toBeNull();
  });
  test('a summary transcript is history, titled after its source', () => {
    const [m] = summaryTranscript('摘要', { id: 's1', title: '季度\n汇报' }, '2026-01-01T00:00:00Z', '先读取当前 deck 核实');
    expect(m!.content[0].text).toContain('先读取当前 deck 核实');
    expect(m!.contextSummary).toEqual({ title: '季度 汇报（整理版）', sourceId: 's1', created: '2026-01-01T00:00:00Z' });
    expect(titleOf([m!])).toBe('季度 汇报（整理版）');
  });
});

describe('offers', () => {
  test('offer_next hands cleaned options over and tells the model to stop', async () => {
    let shown: unknown = null;
    const tool = offerTool((offers) => { shown = offers; });
    const result = await tool.execute('1', { options: [{ label: ' 同样改 s07 ', message: '把 s07 也改了' }, { label: '', message: 'x' }] });
    expect(shown).toEqual([{ label: '同样改 s07', message: '把 s07 也改了' }]);
    expect((result.content[0] as any).text).toContain('不要执行');
    expect(tool.execute('2', { options: [{ label: ' ', message: ' ' }] })).rejects.toThrow(/1–3/);
    expect(offersOf({ options: Array.from({ length: 5 }, (_, i) => ({ label: `L${i}`, message: 'm' })) })).toHaveLength(3);
  });
  test('only the offers of the last turn stand', () => {
    const call = (label: string) => ({ role: 'assistant', content: [{ type: 'toolCall', id: label, name: 'offer_next', arguments: { options: [{ label, message: label }] } }] });
    expect(lastOffers([call('a'), { role: 'user', content: 'x' }, call('b')])).toEqual([{ label: 'b', message: 'b' }]);
    expect(lastOffers([call('a'), { role: 'user', content: 'x' }])).toEqual([]);
  });
});

describe('model settings', () => {
  const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
  test('an app keeps its own keys, secrets and migration', () => {
    const g = globalThis as any; const real = [g.localStorage, g.sessionStorage];
    g.localStorage = memory(); g.sessionStorage = memory();
    type Mine = Settings & { searchKey: string; imageEnabled: boolean };
    const s = settingsStore<Mine>({
      key: 'app.settings', secrets: { apiKey: 'app.key', searchKey: 'app.search' }, version: 2,
      defaults: { ...defaults, relay: true, searchKey: '', imageEnabled: true },
      migrate: (saved) => { const { imageEnabled, ...rest } = saved; return rest; },
    });
    try {
      g.localStorage.setItem('app.settings', JSON.stringify({ model: 'm', imageEnabled: false }));
      expect(s.load()).toMatchObject({ model: 'm', imageEnabled: true, relay: true });
      s.store({ ...s.load(), imageEnabled: false, apiKey: 'k1', searchKey: 's1' });
      expect(s.load()).toMatchObject({ imageEnabled: false, apiKey: 'k1', searchKey: 's1' });
      expect(JSON.parse(g.localStorage.getItem('app.settings'))).not.toHaveProperty('apiKey');
      expect(g.sessionStorage.getItem('app.key')).toBe('k1');
      s.store({ ...s.load(), remember: true });
      expect(g.localStorage.getItem('app.search')).toBe('s1');
      expect(g.sessionStorage.getItem('app.search')).toBeNull();
    } finally { [g.localStorage, g.sessionStorage] = real; }
  });
  test('endpoint: relay goes to the host relay, OpenAI roots get /v1', () => {
    expect(endpoint({ ...settings, api: 'openai-responses', baseUrl: 'http://gw.example/' })).toBe('http://gw.example/v1');
    expect(endpoint({ ...settings, baseUrl: 'http://gw.example/' })).toBe('http://gw.example');
    expect(endpoint({ ...settings, relay: true }, 'https://app.example/llm/')).toBe('https://app.example/llm');
  });
  test('endpoint: full request paths pasted as the base URL are trimmed', () => {
    const base = 'https://gw.example/cura/api/llm';
    for (const tail of ['/v1/messages', '/v1/messages/', '/v1/responses', '/v1/chat/completions', '/v1/models', '/v1', '/'])
      expect(endpoint({ ...settings, api: 'anthropic-messages', baseUrl: base + tail })).toBe(base);
    for (const tail of ['/v1/messages', '/v1/responses', '/v1/chat/completions', '/v1', ''])
      expect(endpoint({ ...settings, api: 'openai-responses', baseUrl: base + tail })).toBe(base + '/v1');
    expect(endpoint({ ...settings, api: 'openai-completions', baseUrl: 'https://gw.example/api/v4' })).toBe('https://gw.example/api/v4');
  });
  test('anthropic model list asks without anthropic-version first, then with it', async () => {
    const calls: Record<string, string>[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      calls.push({ ...(init?.headers as Record<string, string>) });
      return new Response(JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }] }), { status: calls.length === 1 ? 400 : 200 });
    }) as typeof fetch;
    try { expect(await listModels(settings)).toEqual(['a', 'b']); } finally { globalThis.fetch = real; }
    expect(calls).toEqual([{ 'x-api-key': 'k' }, { 'x-api-key': 'k', 'anthropic-version': '2023-06-01' }]);
  });
});

describe('context trimming', () => {
  const big = 'x'.repeat(30000);
  const turn = (n: number) => [
    { role: 'user', content: [{ type: 'text', text: `第 ${n} 轮` }, { type: 'text', text: `<page-context id="0${n}">\n${big}\n</page-context>` }] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'plan', thinkingSignature: '{"id":"rs_1"}' }, { type: 'text', text: '好', textSignature: '{"id":"msg_1"}' }, { type: 'toolCall', id: `call_${n}|fc_${n}`, name: 'write', arguments: { path: '/a.json', content: big } }] },
    { role: 'toolResult', toolCallId: `call_${n}|fc_${n}`, toolName: 'read', content: [{ type: 'text', text: big }] },
  ];
  const messages = [1, 2, 3, 4].flatMap(turn);

  test('leaves a conversation under budget untouched', () => {
    expect(trimContext(messages, 1e9)).toEqual(messages);
  });
  test('shrinks the earliest whole turns and keeps the current one', () => {
    const out = trimContext(messages, estimate(messages) * 0.6);
    expect(estimate(out)).toBeLessThan(estimate(messages) * 0.6 * 0.7);
    const old = out[1]!;
    expect(old.content.some((c: any) => c.type === 'thinking')).toBe(false);
    expect(old.content.find((c: any) => c.type === 'toolCall').id).toBe('call_1');
    expect(out[2]!.toolCallId).toBe('call_1');
    expect(out[2]!.content[0].text.length).toBeLessThan(1000);
    // The hidden part is clipped and closed with its own tag.
    expect(out[0]!.content[1].text.length).toBeLessThan(1000);
    expect(out[0]!.content[1].text.endsWith('</page-context>')).toBe(true);
    expect(out.slice(9)).toEqual(messages.slice(9));
  });
  test('a clipped tool output is stashed whole and the request points at it', () => {
    const kept = new Map<string, string>();
    const out = trimContext(messages, estimate(messages) * 0.6, (name, text) => { kept.set(name, text); return `/stash/${name}`; });
    expect(out[2]!.content[0].text).toContain('/stash/read-call_1');
    expect(kept.get('read-call_1')).toBe(big);
  });
  test('a cut once made holds; calibration follows the reported usage', () => {
    const trimmer = new Trimmer();
    const first = trimmer.apply(messages, estimate(messages) * 0.6, 0);
    expect(trimmer.last!.turns).toBeGreaterThan(0);
    trimmer.learn({ input: estimate(first) * 0.3 });
    const next = trimmer.apply([...messages, ...turn(5)], estimate(messages) * 0.6, 0);
    expect(next.slice(0, first.length - 6)).toEqual(first.slice(0, first.length - 6));
    trimmer.reset();
    expect(trimmer.apply(messages, 1e9, 0)).toEqual(messages);
    expect(budget({ contextWindow: 200000, maxTokens: 32000 })).toBe(151200);
  });
});

// ---------- the runtime, against a scripted model ----------

type Step = { text?: string; calls?: { id: string; name: string; arguments: any }[]; stop?: AssistantMessage['stopReason']; error?: string; wait?: Promise<unknown> };

function scripted(steps: Step[]) {
  const requests: Context[] = [];
  const streamFn: StreamFn = (model, context) => {
    requests.push({ systemPrompt: context.systemPrompt, messages: structuredClone(context.messages), tools: context.tools });
    const step = steps[requests.length - 1];
    if (!step) throw new Error('Unexpected model request');
    const stream = createAssistantMessageEventStream();
    const message: AssistantMessage = {
      role: 'assistant', api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
      content: [...(step.text ? [{ type: 'text' as const, text: step.text }] : []), ...(step.calls ?? []).map((c) => ({ type: 'toolCall' as const, ...c }))],
      stopReason: step.stop ?? (step.calls?.length ? 'toolUse' : 'stop'),
      ...(step.error && { errorMessage: step.error }),
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    void (async () => {
      await step.wait;
      stream.push({ type: 'start', partial: { ...message, content: [] } });
      if (message.stopReason === 'error') stream.push({ type: 'error', reason: 'error', error: message });
      else stream.push({ type: 'done', reason: message.stopReason as 'stop', message });
      stream.end();
    })();
    return stream;
  };
  return { streamFn, requests };
}

function memoryStore(options: { forkNext?: () => boolean; failOn?: (s: Session) => boolean } = {}): SessionStore & { data: Map<string, Session>; saves: number } {
  const data = new Map<string, Session>();
  let current: string | null = null;
  let n = 0;
  return {
    data, saves: 0,
    newId: () => `s${++n}`,
    async list(agent) {
      return [...data.values()].filter((s) => !agent || s.agent === agent).sort((a, b) => b.updatedAt - a.updatedAt)
        .map(({ messages, ...rest }): SessionSummary => ({ ...rest, count: messages.length }));
    },
    async get(id) { return data.has(id) ? structuredClone(data.get(id)) : undefined; },
    async save(session) {
      this.saves++;
      if (options.failOn?.(session)) throw new Error('disk full');
      let id = session.id;
      if (options.forkNext?.() && data.has(id)) id = `${id}-fork`;
      data.set(id, structuredClone({ ...session, id }));
      return id;
    },
    async remove(id) { data.delete(id); },
    currentId: () => current,
    setCurrentId(id) { current = id; },
  };
}

const profile = defineAgent({ id: 'test', name: 'Test', systemPrompt: 'You test.', pageRules: false });
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(steps: Step[], storeOptions?: Parameters<typeof memoryStore>[0], extra: Partial<ConstructorParameters<typeof AgentRuntime>[0]> = {}) {
  const model = scripted(steps);
  const store = memoryStore(storeOptions);
  const runtime = new AgentRuntime({ profile, settings: () => settings, store, streamFn: model.streamFn, ...extra });
  const events: string[] = [];
  runtime.on((e) => events.push(e.type));
  return { runtime, store, events, requests: model.requests };
}

describe('AgentRuntime', () => {
  test('page state rides along each new user message as hidden context, not on continue', async () => {
    const page: any = { key: 'erp', info: { instance: 'i', bizId: 'erp', url: 'https://biz.example/', title: '订单' }, channel: 'iframe', origin: 'https://biz.example' };
    const hub = {
      list: () => [page], get: () => page,
      async listTools() { page.tools = { tools: [], state: { page: { route: '/orders/O-1' } } }; return page.tools; },
    } as any;
    const { runtime, requests } = setup([{ text: '好' }], undefined, { hub });
    await runtime.send('把这单退了');
    const sent = requests[0]!.messages[0] as any;
    expect(sent.content[0].text).toBe('把这单退了');
    expect(sent.content[1].text).toStartWith('<page-context page="erp" name="订单">');
    expect(sent.content[1].text).toContain('/orders/O-1');
    expect(titleOf(runtime.agent.state.messages)).toBe('把这单退了');
    expect(requests[0]!.tools!.map((t) => t.name)).toContain('page_open');
  });

  test('a run sends the profile prompt and offer_next, saves the session and reports offers', async () => {
    const { runtime, store, events, requests } = setup([
      { calls: [{ id: 'c1', name: 'offer_next', arguments: { options: [{ label: '继续', message: '继续做' }] } }] },
      { text: '好了' },
    ]);
    const done: any[] = [];
    runtime.on((e) => { if (e.type === 'run_end') done.push(e); });
    expect(await runtime.send('你好')).toBe('run');
    expect(requests[0]!.systemPrompt).toBe('You test.');
    expect(requests[0]!.tools!.map((t) => t.name)).toEqual(['offer_next']);
    expect(done[0].offers).toEqual([{ label: '继续', message: '继续做' }]);
    expect(runtime.offers()).toEqual([{ label: '继续', message: '继续做' }]);
    await tick();
    const saved = store.data.get(runtime.session.id)!;
    expect(saved.title).toBe('你好');
    expect(saved.messages).toHaveLength(4);
    expect(store.currentId()).toBe(runtime.session.id);
    expect(events).toContain('run_start');
    expect(events).toContain('saved');
  });

  test('a message sent while running steers the next step', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const tool = { name: 'slow', label: 'slow', description: 'slow', parameters: { type: 'object', properties: {} } as any, execute: async () => { await gate; return { content: [{ type: 'text' as const, text: 'ok' }], details: {} }; } };
    const { runtime, requests } = setup([{ calls: [{ id: 'c1', name: 'slow', arguments: {} }] }, { text: 'done' }], undefined, { tools: () => [tool] });
    const run = runtime.send('开始');
    await tick(); await tick();
    expect(runtime.streaming).toBe(true);
    expect(await runtime.send('顺便也看看 B')).toBe('steer');
    release();
    await run;
    const last = requests[1]!.messages.at(-1) as any;
    expect(last.role).toBe('user');
    expect(userText(last.content)).toBe('顺便也看看 B');
  });

  test('a steer left when the run stops at a turn boundary comes back as unprocessed', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const call = (id: string) => ({ calls: [{ id, name: 'offer_next', arguments: {} }], stop: 'length' as const });
    const { runtime, requests } = setup([call('a'), { ...call('b'), wait: gate }]);
    const ends: any[] = [];
    runtime.on((e) => { if (e.type === 'run_end') ends.push(e); });
    const run = runtime.send('开始');
    while (requests.length < 2) await tick();
    expect(await runtime.send('补充')).toBe('steer');
    release();
    await run;
    expect(ends[0].lengthStopped).toBe(true);
    expect(ends[0].unprocessed.map((m: AgentMessage) => userText((m as any).content))).toEqual(['补充']);
    expect(runtime.messages.some((m: any) => m.role === 'user' && userText(m.content) === '补充')).toBe(false);
  });

  test('a failed request can be retried from the last user message', async () => {
    const { runtime, requests } = setup([{ stop: 'error', error: 'HTTP 502' }, { text: '成功' }]);
    await runtime.send('问题');
    expect(runtime.failed).toBe(true);
    await runtime.retry();
    expect(runtime.failed).toBe(false);
    expect(requests[1]!.messages.map((m: any) => m.role)).toEqual(['user']);
    expect((runtime.messages.at(-1) as any).content[0].text).toBe('成功');
  });

  test('two truncated replies in a row stop the run', async () => {
    const call = (id: string) => ({ calls: [{ id, name: 'offer_next', arguments: {} }], stop: 'length' as const });
    const { runtime, requests } = setup([call('a'), call('b'), { text: 'never' }]);
    const ends: any[] = [];
    runtime.on((e) => { if (e.type === 'run_end') ends.push(e); });
    await runtime.send('写很长的东西');
    expect(requests).toHaveLength(2);
    expect(ends[0].lengthStopped).toBe(true);
  });

  test('a save that forks moves the session to the new id', async () => {
    let fork = false;
    const { runtime, store, events } = setup([{ text: '一' }, { text: '二' }], { forkNext: () => { const f = fork; fork = false; return f; } });
    await runtime.send('第一句');
    await tick();
    const first = runtime.session.id;
    fork = true; // 另一个标签页在这期间写过
    await runtime.send('第二句');
    await tick();
    expect(runtime.session.id).toBe(`${first}-fork`);
    expect(store.currentId()).toBe(`${first}-fork`);
    expect(events).toContain('forked');
  });

  test('compact saves the original, summarizes it and switches to the summary session', async () => {
    const { runtime, store } = setup([{ text: '回答' }]);
    await runtime.send('很长的任务');
    await tick();
    const source = runtime.session.id;
    const summary = '当前目标：完成任务。已成功：回答了一次。未完成：无。';
    const reply = (): AssistantMessage => ({ role: 'assistant', api: 'anthropic-messages', provider: 'p', model: 'm', timestamp: 0, content: [{ type: 'text', text: summary }], stopReason: 'stop', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    const result = await runtime.compact({ stream: () => ({ result: async () => reply() }) });
    expect(result.source).toBe(source);
    expect(runtime.session.id).not.toBe(source);
    expect(runtime.messages).toHaveLength(1);
    expect((runtime.messages[0] as any).contextSummary.sourceId).toBe(source);
    expect(store.data.get(source)!.messages).toHaveLength(2);
    expect(store.data.get(runtime.session.id)!.title).toBe('很长的任务（整理版）');
    expect(runtime.busy).toBe(false);
  });

  test('compact stays on the original when the original cannot be saved', async () => {
    let fail = false;
    const { runtime } = setup([{ text: '回答' }], { failOn: () => fail });
    await runtime.send('任务');
    await tick();
    const source = runtime.session.id;
    fail = true;
    await expect(runtime.compact({ stream: () => { throw new Error('must not summarize'); } })).rejects.toThrow('disk full');
    expect(runtime.session.id).toBe(source);
    expect(runtime.messages).toHaveLength(2);
    expect(runtime.busy).toBe(false);
  });

  test('open repairs an interrupted call; fresh starts over and clears the pointer', async () => {
    const { runtime, store } = setup([]);
    const now = Date.now();
    store.data.set('old', { id: 'old', agent: 'test', title: 't', createdAt: now, updatedAt: now, pages: [], messages: [
      { role: 'user', content: 'x', timestamp: now },
      { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'w', arguments: {} }], stopReason: 'toolUse' } as any,
    ] });
    const loaded = await runtime.open('old');
    expect(loaded).toMatchObject({ interrupted: true, repaired: 1, autoResume: false });
    expect(runtime.messages).toHaveLength(3);
    expect(store.currentId()).toBe('old');
    runtime.fresh();
    expect(runtime.messages).toHaveLength(0);
    expect(store.currentId()).toBeNull();
    expect(runtime.session.id).toMatch(/^s\d+$/);
  });

  // 工具调用不稳的模型：把调用写成文字，实际没发出去
  const written = { text: '<toolcall>{"name":"look","params":{}}</toolcall>' };
  const look = (id: string) => ({ calls: [{ id, name: 'look', arguments: {} }] });
  const withLook = () => {
    let runs = 0;
    const tool: any = { name: 'look', label: 'look', description: 'd', parameters: { type: 'object', properties: {} }, execute: async () => { runs++; return { content: [{ type: 'text', text: 'seen' }], details: {} }; } };
    return { extra: { tools: () => [tool] }, runs: () => runs };
  };

  test('a stalled reply is dropped and asked again; the nudge stays out of the session', async () => {
    const { extra, runs } = withLook();
    const { runtime, requests } = setup([look('a'), {}, look('b'), written, { text: '做完了' }], undefined, extra);
    const result = await runtime.run({ role: 'user', content: 'x', timestamp: 0 } as AgentMessage);
    expect(result).toMatchObject({ stalled: false, failed: false });
    expect(runs()).toBe(2);
    expect(requests.map((r) => JSON.stringify(r.messages).includes('<retry-context>'))).toEqual([false, false, true, false, true]);
    expect(JSON.stringify(runtime.messages)).not.toMatch(/retry-context|toolcall>/);
    expect(runtime.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'toolResult', 'assistant', 'toolResult', 'assistant']);
  });

  test('stalling twice in a row stops and reports it; retry picks up from there', async () => {
    const { extra, runs } = withLook();
    const { runtime, requests } = setup([look('a'), {}, {}, { text: '好了' }], undefined, extra);
    const result = await runtime.run({ role: 'user', content: 'x', timestamp: 0 } as AgentMessage);
    expect(result.stalled).toBe(true);
    expect(requests).toHaveLength(3);
    await runtime.retry();
    expect(runtime.stalled).toBe(false);
    expect(runs()).toBe(1);
  });

  test('an empty reply after offering next steps is a normal ending', async () => {
    const { runtime, requests } = setup([{ calls: [{ id: 'o', name: 'offer_next', arguments: { options: [{ label: 'a', message: 'b' }] } }] }, {}]);
    const result = await runtime.run({ role: 'user', content: 'x', timestamp: 0 } as AgentMessage);
    expect(result).toMatchObject({ stalled: false, offers: [{ label: 'a', message: 'b' }] });
    expect(requests.length).toBeLessThanOrEqual(2);
  });

  test('arguments wrapped in an extra params layer still run; a call that is really incomplete still fails', async () => {
    const got: unknown[] = [];
    const tool: any = { name: 'skill', label: 's', description: 'd', parameters: { type: 'object', required: ['action'], properties: { action: { type: 'string' }, params: { type: 'object' } } }, execute: async (_: string, a: unknown) => { got.push(a); return { content: [{ type: 'text', text: 'ok' }], details: {} }; } };
    const call = (id: string, args: object) => ({ calls: [{ id, name: 'skill', arguments: args as any }] });
    const { runtime } = setup([call('a', { params: { action: 'list', params: { page: 2 } } }), call('b', { params: { page: 2 } }), { text: '好了' }], undefined, { tools: () => [tool] });
    await runtime.send('x');
    expect(got).toEqual([{ action: 'list', params: { page: 2 } }]);
    expect(runtime.messages.filter((m: any) => m.role === 'toolResult').map((m: any) => m.isError)).toEqual([false, true]);
  });

  test('page_call unwraps the skill arguments too', async () => {
    const got: unknown[] = [];
    const page: any = { key: 'erp', info: { instance: 'i', bizId: 'erp', url: 'https://biz.example/', title: 't' }, tools: { tools: [{ name: 'orders', description: 'd', inputSchema: { type: 'object', required: ['action'] } }] } };
    const hub = { list: () => [page], get: () => page, listTools: async () => page.tools, invoke: async (_p: string, _t: string, a: unknown) => { got.push(a); return { data: 'ok' }; } } as any;
    const { runtime } = setup([{ calls: [{ id: 'a', name: 'page_call', arguments: { page: 'erp', tool: 'orders', args: { params: { action: 'list' } } } }] }, { text: '好了' }], undefined, { hub });
    await runtime.send('x');
    expect(got).toEqual([{ action: 'list' }]);
  });

  const promise = { text: '视频已经开始播放。\n\n我现在登记一个等待，收到完成通知后再继续（到时如果停在下一节，我会接着做）。' };

  test('announcing an action without calling it gets one reminder; the reply stays', async () => {
    const { extra, runs } = withLook();
    const { runtime, events } = setup([promise, look('a'), { text: '看完了。' }], undefined, extra);
    const result = await runtime.run({ role: 'user', content: 'x', timestamp: 0 } as AgentMessage);
    expect(result).toMatchObject({ unkept: false, stalled: false });
    expect(runs()).toBe(1);
    expect(events.filter((e) => e === 'nudge')).toHaveLength(1);
    expect(runtime.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'toolResult', 'assistant']);
  });

  test('a model that keeps announcing is reminded once, then reported', async () => {
    const { extra } = withLook();
    const { runtime, requests } = setup([promise, promise, { text: '不该到这里' }], undefined, extra);
    const result = await runtime.run({ role: 'user', content: 'x', timestamp: 0 } as AgentMessage);
    expect(result.unkept).toBe(true);
    expect(requests).toHaveLength(2);
  });

  test('promisesAction: only a last sentence that says "I am doing it now"', () => {
    const says = (text: string, extra: object = {}) => promisesAction({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }], ...extra });
    for (const text of ['好的。我现在登记一个等待，完成后告诉你。', '接下来我去读取订单列表：', '我先查看当前状态', "Done.\n\nI'll now check the status.", 'Let me open the page.']) expect([text, says(text)]).toEqual([text, true]);
    for (const text of [
      '已经登记等待，完成后会自动继续。', '我先读取了列表，共 3 条。\n\n以上就是全部结果。', '需要的话我现在就去提交。', '要我现在提交吗？', '我先等待你的确认。',
      '如果没问题，我接下来会提交。', '你现在可以查看结果。', '现在查看订单列表即可。', 'Let me know if you need more.', "I'll now wait for your reply.", '',
    ]) expect([text, says(text)]).toEqual([text, false]);
    expect(says('我现在登记等待', { stopReason: 'aborted' })).toBe(false);
  });
});
