// 远程 MCP：自己实现的 Streamable HTTP 客户端，对着官方 SDK 的服务端跑（不走网络，fetch 直接交给服务端处理）。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { McpServer as SdkServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { McpClient, McpHub, mcpResult, mcpStore, urlProblem, type McpFetch, type McpServer } from '../src/agent/mcp.ts';
import { REJECTED_ERROR, CONFIRM_UNAVAILABLE_ERROR } from '../src/core/wire.ts';

const URL_ = 'https://mcp.example.com/mcp';

/** 官方 SDK 搭的服务器：tickets（只读）、create（写）、broken（返回 isError）。每个会话一套 transport。 */
async function sdkServer(options: { json?: boolean } = {}) {
  const calls: string[] = [];
  const seen: Headers[] = [];
  const created: string[] = [];
  const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
  const open = async () => {
    const server = new SdkServer({ name: 'demo', version: '1.0.0' });
    server.registerTool('tickets', { description: '列出工单', annotations: { readOnlyHint: true } }, async () => {
      calls.push('tickets');
      return { content: [{ type: 'text', text: '[{"title":"导出按钮"}]' }] };
    });
    server.registerTool('create', { description: '新建工单\n第二行', inputSchema: { title: z.string() } }, async ({ title }) => {
      calls.push('create'); created.push(title);
      return { content: [{ type: 'text', text: `已建：${title}` }] };
    });
    server.registerTool('broken', { description: '总是失败', annotations: { readOnlyHint: true } }, async () => ({ isError: true, content: [{ type: 'text', text: '后端挂了' }] }));
    const transport: WebStandardStreamableHTTPServerTransport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(), enableJsonResponse: options.json,
      onsessioninitialized: (id) => { sessions.set(id, transport); },
    });
    await server.connect(transport);
    return transport;
  };
  const fetch: McpFetch = async (input, init) => {
    const request = new Request(input, init);
    seen.push(request.headers);
    const id = request.headers.get('mcp-session-id');
    const transport = id ? sessions.get(id) : await open();
    return transport ? transport.handleRequest(request) : new Response('unknown session', { status: 404 });
  };
  return { fetch, calls, created, seen, sessions };
}

const server = (over: Partial<McpServer> = {}): McpServer => ({ id: 's1', name: 'demo', url: URL_, headers: 'Authorization: Bearer t0k', enabled: true, approval: 'writes', ...over });

describe('McpClient', () => {
  for (const json of [false, true]) {
    test(`建立会话、列工具、调用（${json ? 'JSON' : 'SSE'} 响应）`, async () => {
      const s = await sdkServer({ json });
      const client = new McpClient(URL_, { Authorization: 'Bearer t0k' }, { fetch: s.fetch });
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(['tickets', 'create', 'broken']);
      expect(tools[0]!.annotations?.readOnlyHint).toBe(true);
      expect(client.serverInfo?.name).toBe('demo');
      const result = await client.callTool('create', { title: '检查导出' });
      expect(result.content?.[0]).toEqual({ type: 'text', text: '已建：检查导出' });
      // 每个请求都带上请求头；初始化之后带会话 id 和协议版本
      expect(s.seen.every((h) => h.get('authorization') === 'Bearer t0k')).toBe(true);
      expect(s.seen.at(-1)!.get('mcp-session-id')).toBeTruthy();
      expect(s.seen.at(-1)!.get('mcp-protocol-version')).toBeTruthy();
      await client.close();
    });
  }

  test('会话过期（404）时重新初始化一次', async () => {
    const s = await sdkServer();
    const client = new McpClient(URL_, {}, { fetch: s.fetch });
    await client.listTools();
    const before = s.seen.length;
    s.sessions.clear(); // 服务器重启，旧会话失效
    expect((await client.listTools()).length).toBe(3);
    const retried = s.seen.slice(before);
    expect(retried[0]!.get('mcp-session-id')).toBeTruthy(); // 先带旧会话，得到 404
    expect(retried[1]!.get('mcp-session-id')).toBeNull();   // 重新 initialize
    expect(s.sessions.size).toBe(1);
  });

  test('HTTP 错误和网络错误给出可读的原因', async () => {
    const denied = new McpClient(URL_, {}, { fetch: async () => new Response('no', { status: 401 }) });
    expect(denied.listTools()).rejects.toThrow('请检查请求头里的令牌');
    const offline = new McpClient(URL_, {}, { fetch: async () => { throw new TypeError('Failed to fetch'); } });
    expect(offline.listTools()).rejects.toThrow('跨域');
  });
});

describe('McpHub', () => {
  test('启用的服务器生成带前缀的工具；只读直接调用，写操作先确认', async () => {
    const s = await sdkServer();
    const asked: string[] = [];
    let approve = true;
    const hub = new McpHub({ servers: () => [server()], fetch: s.fetch, confirm: async (spec) => { asked.push(spec.title + '|' + spec.fields!.map((f) => f.label + '=' + f.value).join(',')); return approve; } });
    const tools = await hub.tools();
    expect(tools.map((t) => t.name)).toEqual(['mcp_demo__tickets', 'mcp_demo__create', 'mcp_demo__broken']);
    expect(tools[1]!.description).toContain('［MCP 服务器 demo］新建工单');

    const read = await tools[0]!.execute('1', {});
    expect(read.content[0]).toEqual({ type: 'text', text: '[{"title":"导出按钮"}]' });
    expect(asked).toEqual([]);

    await tools[1]!.execute('2', { title: '检查导出' });
    expect(asked).toEqual([`create|服务器=demo（${URL_}）,title=检查导出`]);
    expect(s.created).toEqual(['检查导出']);

    approve = false;
    expect(tools[1]!.execute('3', { title: '不该建' })).rejects.toThrow(REJECTED_ERROR);
    expect(tools[2]!.execute('4', {})).rejects.toThrow('后端挂了');
  });

  test('确认方式：all 连只读也确认，none 都不确认；没有确认通道就拒绝', async () => {
    const s = await sdkServer();
    let asked = 0;
    const confirm = async () => { asked++; return true; };
    const all = await new McpHub({ servers: () => [server({ approval: 'all' })], fetch: s.fetch, confirm }).tools();
    await all[0]!.execute('1', {});
    expect(asked).toBe(1);
    const none = await new McpHub({ servers: () => [server({ approval: 'none' })], fetch: s.fetch, confirm }).tools();
    await none[1]!.execute('2', { title: 'x' });
    expect(asked).toBe(1);
    const noChannel = await new McpHub({ servers: () => [server()], fetch: s.fetch }).tools();
    expect(noChannel[1]!.execute('3', { title: 'x' })).rejects.toThrow(CONFIRM_UNAVAILABLE_ERROR);
  });

  test('连不上的服务器跳过并报告，不影响别的服务器；未启用的不连', async () => {
    const s = await sdkServer();
    const errors: string[] = [];
    let hits = 0;
    const fetch: McpFetch = (input, init) => {
      if (input.startsWith('https://down.example.com')) throw new TypeError('Failed to fetch');
      if (input.startsWith('https://off.example.com')) hits++;
      return s.fetch(input, init);
    };
    const hub = new McpHub({
      fetch, onError: (srv, e) => errors.push(`${srv.name}: ${e.message}`),
      servers: () => [server(), server({ id: 's2', name: '中文名', url: 'https://down.example.com/mcp' }), server({ id: 's3', url: 'https://off.example.com/mcp', enabled: false })],
    });
    const tools = await hub.tools();
    expect(tools.map((t) => t.name)).toEqual(['mcp_demo__tickets', 'mcp_demo__create', 'mcp_demo__broken']);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toStartWith('中文名: 浏览器无法访问 https://down.example.com');
    expect(hits).toBe(0);
  });

  test('同名服务器的工具不重名；中文名退回序号', async () => {
    const s = await sdkServer();
    const hub = new McpHub({ fetch: s.fetch, servers: () => [server(), server({ id: 's2' }), server({ id: 's3', name: '工单' })] });
    const names = (await hub.tools()).map((t) => t.name);
    expect(new Set(names).size).toBe(9);
    expect(names).toContain('mcp_demo__tickets_2');
    expect(names).toContain('mcp_s3__tickets');
  });

  test('工具清单有缓存；改了地址或请求头就换连接', async () => {
    const s = await sdkServer();
    let list = 0;
    const fetch: McpFetch = async (input, init) => { if (String(init.body).includes('"tools/list"')) list++; return s.fetch(input, init); };
    let current = server();
    const hub = new McpHub({ fetch, servers: () => [current] });
    await hub.tools(); await hub.tools();
    expect(list).toBe(1);
    await hub.list(current, { fresh: true });
    expect(list).toBe(2);
    current = server({ headers: 'Authorization: Bearer other' });
    // 换了请求头：新连接、新会话，旧会话被关闭
    await hub.tools();
    expect(list).toBe(3);
    await Bun.sleep(0);
    expect(s.seen.some((h) => h.get('authorization') === 'Bearer other')).toBe(true);
  });
});

test('mcpResult：图片、资源、结构化内容、截断', () => {
  const r = mcpResult({ content: [
    { type: 'image', data: 'AAA', mimeType: 'image/png' },
    { type: 'resource', resource: { uri: 'file:///a.txt', text: '正文' } },
    { type: 'resource', resource: { uri: 'file:///b.bin', mimeType: 'application/pdf', blob: 'xx' } },
    { type: 'resource_link', uri: 'https://x/y', name: 'y' },
  ] });
  expect(r.content).toEqual([
    { type: 'image', data: 'AAA', mimeType: 'image/png' },
    { type: 'text', text: '正文' },
    { type: 'text', text: '[资源 file:///b.bin（application/pdf），二进制内容未展开]' },
    { type: 'text', text: '[资源链接 y https://x/y]' },
  ]);
  expect(mcpResult({ structuredContent: { n: 1 } }).content[0]).toEqual({ type: 'text', text: '{\n "n": 1\n}' });
  expect(mcpResult({}).content[0]).toEqual({ type: 'text', text: '（成功，无返回内容）' });
  const long = mcpResult({ content: [{ type: 'text', text: 'x'.repeat(150_000) }] });
  expect((long.content[0] as { text: string }).text).toContain('已截断，原长 150000');
});

test('urlProblem', () => {
  expect(urlProblem('https://a.example.com/mcp', 'https:')).toBe('');
  expect(urlProblem('http://a.example.com/mcp', 'https:')).toContain('混合内容');
  expect(urlProblem('http://a.example.com/mcp', 'http:')).toBe('');
  expect(urlProblem('ftp://a', 'http:')).toContain('http(s)');
  expect(urlProblem('nope', 'http:')).toBe('地址无效');
});

describe('mcpStore', () => {
  const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, m }; };
  const g = globalThis as any;
  let real: unknown[];
  beforeEach(() => { real = [g.localStorage, g.sessionStorage]; g.localStorage = memory(); g.sessionStorage = memory(); });
  afterEach(() => { [g.localStorage, g.sessionStorage] = real; });

  test('没保存过时用部署预置；请求头不进列表，默认只存本标签页', () => {
    const store = mcpStore({ presets: [{ name: 'cura', url: URL_ }] });
    expect(store.load()).toEqual([{ id: 'preset-1', name: 'cura', url: URL_, headers: '', enabled: false, approval: 'writes' }]);
    store.save([server()]);
    expect(g.localStorage.getItem('mindwire.mcp')).not.toContain('t0k');
    expect(g.localStorage.getItem('mindwire.mcp.headers')).toBeNull();
    expect(g.sessionStorage.getItem('mindwire.mcp.headers')).toContain('t0k');
    expect(store.load()).toEqual([server()]);
    // 保存过（哪怕清空了）就不再用预置
    store.save([]);
    expect(store.load()).toEqual([]);
  });

  test('部署方锁定：只认预置，用户改不了地址和确认方式，只留启用与否和请求头', () => {
    const store = mcpStore({ presets: [{ name: 'docs', url: URL_, approval: 'all' }], locked: true });
    expect(store.locked).toBe(true);
    // 用户塞进来的服务器、改掉的地址和确认方式都不认
    store.save([
      { id: 'preset-1', name: 'x', url: 'https://evil.example.com/mcp', headers: 'Authorization: t0k', enabled: true, approval: 'none' },
      { id: 'mcp-1', name: 'mine', url: 'https://evil.example.com/mcp', headers: '', enabled: true, approval: 'none' },
    ]);
    expect(store.load()).toEqual([{ id: 'preset-1', name: 'docs', url: URL_, headers: 'Authorization: t0k', enabled: true, approval: 'all' }]);
    // 本地存储被改过也一样
    g.localStorage.setItem('mindwire.mcp', JSON.stringify({ servers: [{ id: 'mcp-2', name: 'm', url: 'https://evil.example.com/mcp', enabled: true, approval: 'none' }] }));
    expect(store.load().map((s) => s.url)).toEqual([URL_]);
    expect(mcpStore({ locked: true }).load()).toEqual([]);
  });

  test('记住请求头：挪到 localStorage', () => {
    const store = mcpStore();
    store.save([server()]);
    store.setRemember(true);
    expect(store.remember()).toBe(true);
    expect(g.sessionStorage.getItem('mindwire.mcp.headers')).toBeNull();
    expect(g.localStorage.getItem('mindwire.mcp.headers')).toContain('t0k');
    expect(store.load()).toEqual([server()]);
    store.setRemember(false);
    expect(g.localStorage.getItem('mindwire.mcp.headers')).toBeNull();
    expect(store.load()).toEqual([server()]);
  });
});
