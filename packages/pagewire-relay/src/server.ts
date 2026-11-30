// PageWire 中继的独立 MCP 服务：浏览器页面经 /wire/* 接入，远端智能体经 MCP（Streamable HTTP）调用页面技能。
//   POST/GET/DELETE /           Paired 模式（默认）：用户在页面上点「连接」得到一次性配对码，智能体 claim 后绑定本会话
//   POST/GET/DELETE /discovery  Discovery 模式：模型用 list_pages 选页面
//   POST/GET/DELETE /bound      Bound 模式：宿主用 X-PageWire-Binding-Key 绑定页面，模型看不到 pageId
//   /wire/*                     浏览器协议（SSE 下行 + POST 上行）；GET / 在浏览器里是说明页，/pagewire.js 是浏览器 SDK
// 页面注册、绑定和在途调用都在进程内存里：单实例部署，重启后页面会自动重连。
import { randomUUID } from 'node:crypto';
import express, { type Express, type Request, type Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { PageWireRegistry } from './page-registry.ts';
import { parsePageWireBizIds, registerAgentPresenceProbe, registerPageWireMcpAccessGuard, registerWireRoutes } from './wire-routes.ts';
import { registerPageWireLanding } from './landing-routes.ts';
import {
  PAGEWIRE_BOUND_INSTRUCTIONS, PAGEWIRE_DISCOVERY_INSTRUCTIONS, PAGEWIRE_PAIRED_INSTRUCTIONS, registerPageWireTools, type PageWireMcpMode,
} from './register-tools.ts';
import { runInSessionContext } from './session-context.ts';

export type RelayOptions = {
  port?: number;
  host?: string;
  registry?: PageWireRegistry;
  /** 允许跨域访问的 origin；不填时回显请求的 Origin（任何页面都能连，靠 pageToken / 配对码 / binding key 控制） */
  corsOrigins?: string[];
  /** 会话空闲多久回收，默认 30 分钟 */
  idleMs?: number;
  log?: (line: string) => void;
};

const header = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)?.trim();
const modeOf = (path: string): PageWireMcpMode => (path === '/bound' ? 'bound' : path === '/discovery' ? 'discovery' : 'paired');

/** 每个 MCP 会话一个 server：初始化请求的路径和请求头决定它的模式、binding key 和业务范围。 */
function createMcpServer(registry: PageWireRegistry, req: Request): McpServer {
  const mode = modeOf(req.path);
  const scope = parsePageWireBizIds(req.headers['x-pagewire-biz-ids']);
  const instructions = mode === 'bound' ? PAGEWIRE_BOUND_INSTRUCTIONS : mode === 'paired' ? PAGEWIRE_PAIRED_INSTRUCTIONS : PAGEWIRE_DISCOVERY_INSTRUCTIONS;
  const server = new McpServer({ name: 'pagewire', version: '0.1.0' }, { instructions });
  registerPageWireTools(server, {
    registry, mode,
    bindingKey: header(req.headers['x-pagewire-binding-key']),
    bizIds: scope.bizIds,
    bizScopeProvided: scope.provided,
    bizScopeError: 'error' in scope ? scope.error : undefined,
  });
  return server;
}

export type RelayApp = {
  app: Express;
  registry: PageWireRegistry;
  sessions: Map<string, { transport: StreamableHTTPServerTransport; seen: number }>;
  close: () => void;
};

export function createRelayApp(options: RelayOptions = {}): RelayApp {
  const registry = options.registry ?? new PageWireRegistry();
  const log = options.log ?? ((line: string) => console.error(line));
  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; seen: number }>();
  const app = express();

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (!options.corsOrigins || options.corsOrigins.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-PageWire-Binding-Key, X-PageWire-Biz-Ids, MCP-Session-Id, MCP-Protocol-Version, Last-Event-ID');
    res.setHeader('Access-Control-Expose-Headers', 'MCP-Session-Id');
    if (req.method === 'OPTIONS') { res.status(204).end(); return; }
    next();
  });
  app.use(express.json({ limit: '4mb' }));
  app.get('/health', (_req, res) => { res.json({ ok: true, sessions: sessions.size }); });

  // access guard、presence 探针要先于 MCP 端点挂上
  registerPageWireMcpAccessGuard(app);
  registerAgentPresenceProbe(app, registry);
  registerWireRoutes(app, registry);
  registerPageWireLanding(app);

  const post = async (req: Request, res: Response) => {
    const sessionId = header(req.headers['mcp-session-id']);
    try {
      const existing = sessionId ? sessions.get(sessionId) : undefined;
      if (existing) {
        existing.seen = Date.now();
        await runInSessionContext(sessionId!, () => existing.transport.handleRequest(req, res, req.body));
        return;
      }
      if (sessionId || !isInitializeRequest(req.body)) {
        res.status(400).json({ jsonrpc: '2.0', error: { code: -32600, message: 'Invalid request: missing session ID or not an initialization request' }, id: null });
        return;
      }
      const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => { sessions.set(sid, { transport, seen: Date.now() }); log(`[pagewire] session ${sid} (${modeOf(req.path)})`); },
      });
      transport.onclose = () => { if (transport.sessionId) sessions.delete(transport.sessionId); };
      await createMcpServer(registry, req).connect(transport);
      // 会话 id 在处理初始化请求时才生成；初始化请求本身不调工具，不需要会话上下文
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      log(`[pagewire] request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
    }
  };
  const forward = async (req: Request, res: Response) => {
    const sessionId = header(req.headers['mcp-session-id']);
    const entry = sessionId ? sessions.get(sessionId) : undefined;
    if (!entry) { res.status(400).send('Invalid or missing session ID'); return; }
    entry.seen = Date.now();
    await runInSessionContext(sessionId!, () => entry.transport.handleRequest(req, res));
  };
  for (const path of ['/', '/discovery', '/bound']) {
    app.post(path, post);
    app.get(path, forward);
    app.delete(path, forward);
  }

  const idleMs = options.idleMs ?? 30 * 60_000;
  const sweeper = setInterval(() => {
    const cutoff = Date.now() - idleMs;
    for (const [sid, entry] of sessions) if (entry.seen < cutoff) { sessions.delete(sid); void entry.transport.close().catch(() => {}); }
  }, Math.min(idleMs, 60_000));
  sweeper.unref?.();

  return { app, registry, sessions, close: () => clearInterval(sweeper) };
}

export function startRelay(options: RelayOptions = {}) {
  const { app, registry, close } = createRelayApp(options);
  const port = options.port ?? 8010;
  const host = options.host ?? '127.0.0.1';
  const server = app.listen(port, host, () => (options.log ?? console.error)(`[pagewire] relay http://${host}:${port}/  (paired /, discovery /discovery, bound /bound)`));
  server.on('close', close);
  return { server, registry };
}
