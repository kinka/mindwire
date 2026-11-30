/**
 * PageWire tests for pageId + pageToken routing.
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import express from "express";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  PageWireRegistry,
  type WireToolRequest,
} from "../page-registry.js";
import {
  registerWireRoutes,
  registerAgentPresenceProbe,
  registerPageWireMcpAccessGuard,
  parsePageWireBizIds,
} from "../wire-routes.js";
import { registerPageWireLanding } from "../landing-routes.js";
import { registerPageWireTools } from "../register-tools.js";
import { runInSessionContext } from "../session-context.js";
import {
  derivePageIdFromToken,
  generatePageToken,
  hashPageToken,
  isValidPageToken,
} from "../page-tokens.js";


async function createPage(
  baseUrl: string,
  body: Record<string, unknown> = {},
): Promise<{ pageId: string; pageToken: string; resumed: boolean; status: number }> {
  const response = await fetch(`${baseUrl}/wire/pages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = (await response.json()) as {
    pageId: string;
    pageToken: string;
    resumed: boolean;
  };
  return { ...payload, status: response.status };
}

function pageAuth(pageToken: string): HeadersInit {
  return { Authorization: `PageToken ${pageToken}` };
}

describe("page tokens", () => {
  test("pageId is derived from token hash and does not equal the token", () => {
    const token = generatePageToken();
    expect(token).toHaveLength(43);
    expect(isValidPageToken(token)).toBe(true);
    const pageId = derivePageIdFromToken(token);
    expect(pageId.startsWith("page_")).toBe(true);
    expect(pageId).not.toContain(token);
    expect(hashPageToken(token)).toHaveLength(64);
  });

  test("pageToken validation rejects wrong length and non-base64url characters", () => {
    expect(isValidPageToken("a".repeat(42))).toBe(false);
    expect(isValidPageToken("a".repeat(44))).toBe(false);
    expect(isValidPageToken(`${"a".repeat(42)}+`)).toBe(false);
    expect(isValidPageToken(`${"a".repeat(42)}=`)).toBe(false);
  });
});

describe("PageWireRegistry", () => {
  let registry: PageWireRegistry;

  beforeEach(() => {
    registry = new PageWireRegistry({
      defaultTimeoutMs: 200,
      minTimeoutMs: 50,
      maxTimeoutMs: 500,
      reconnectTtlMs: 100,
    });
  });

  afterEach(() => {
    registry.dispose();
  });

  test("create page then resume with same token", () => {
    const first = registry.createOrResumePage({ metadata: { bizId: "billing" } });
    expect(first.resumed).toBe(false);
    expect(first.pageId).toBe(derivePageIdFromToken(first.pageToken));

    const second = registry.createOrResumePage({ pageToken: first.pageToken });
    expect(second.resumed).toBe(true);
    expect(second.pageId).toBe(first.pageId);
    expect(second.pageToken).toBe(first.pageToken);
  });

  test("syntactically invalid token creates a new page", () => {
    const first = registry.createOrResumePage({});
    const second = registry.createOrResumePage({ pageToken: "too-short" });
    expect(second.resumed).toBe(false);
    expect(second.pageId).not.toBe(first.pageId);
  });

  test("fresh registry recreates deterministic pageId from retained token", () => {
    const first = registry.createOrResumePage({ metadata: { bizId: "billing" } });
    registry.dispose();
    registry = new PageWireRegistry({ reconnectTtlMs: 100 });
    const recreated = registry.createOrResumePage({ pageToken: first.pageToken });
    expect(recreated).toEqual({
      pageId: first.pageId,
      pageToken: first.pageToken,
      resumed: true,
    });
  });

  test("bindings are last-writer-wins and only current page may unbind", () => {
    const pageA = registry.createOrResumePage({});
    const pageB = registry.createOrResumePage({});
    expect(registry.bindWithToken(pageA.pageToken, "session-1", ["sales"]).status).toBe("bound");
    expect(registry.bindWithToken(pageB.pageToken, "session-1", ["billing"]).status).toBe("bound");
    expect(registry.getBinding("session-1")).toEqual({
      bindingKey: "session-1",
      pageId: pageB.pageId,
      bizIds: ["billing"],
      source: "bound",
    });
    expect(registry.unbindWithToken(pageA.pageToken, "session-1").status).toBe("conflict");
    expect(registry.unbindWithToken(pageB.pageToken, "session-1").status).toBe("unbound");
  });

  test("page expiry removes bindings", async () => {
    const page = registry.createOrResumePage({});
    registry.bindWithToken(page.pageToken, "session-expiring", []);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(registry.getPage(page.pageId)).toBeNull();
    expect(registry.getBinding("session-expiring")).toBeNull();
  });

  test("routes only to the selected page", async () => {
    const pageA = registry.createOrResumePage({ metadata: { displayName: "A" } });
    const pageB = registry.createOrResumePage({ metadata: { displayName: "B" } });
    const receivedA: WireToolRequest[] = [];
    const receivedB: WireToolRequest[] = [];
    registry.attach(pageA.pageId, { send: (req) => receivedA.push(req) });
    registry.attach(pageB.pageId, { send: (req) => receivedB.push(req) });

    const promise = registry.waitForResult(pageA.pageId, "invoke", { tool: "demo.echo" });
    expect(receivedA).toHaveLength(1);
    expect(receivedB).toHaveLength(0);

    expect(
      registry.respondWithToken(pageA.pageToken, receivedA[0].requestId, {
        ok: true,
        data: { from: "A" },
      }),
    ).toBe("accepted");
    expect(await promise).toEqual({ ok: true, data: { from: "A" } });
  });

  test("cross-page result is forbidden", async () => {
    const pageA = registry.createOrResumePage({});
    const pageB = registry.createOrResumePage({});
    const received: WireToolRequest[] = [];
    registry.attach(pageA.pageId, { send: (req) => received.push(req) });
    const promise = registry.waitForResult(pageA.pageId, "list_tools", {});
    expect(received).toHaveLength(1);

    expect(
      registry.respondWithToken(pageB.pageToken, received[0].requestId, {
        ok: true,
        data: "hijack",
      }),
    ).toBe("forbidden");

    expect(
      registry.respondWithToken(pageA.pageToken, received[0].requestId, {
        ok: true,
        data: "ok",
      }),
    ).toBe("accepted");
    expect(await promise).toEqual({ ok: true, data: "ok" });
  });

  test("two pages can handle concurrent calls without cross-routing", async () => {
    const pageA = registry.createOrResumePage({ metadata: { displayName: "A" } });
    const pageB = registry.createOrResumePage({ metadata: { displayName: "B" } });
    const receivedA: WireToolRequest[] = [];
    const receivedB: WireToolRequest[] = [];
    registry.attach(pageA.pageId, { send: (req) => receivedA.push(req) });
    registry.attach(pageB.pageId, { send: (req) => receivedB.push(req) });

    const promiseA = registry.waitForResult(pageA.pageId, "invoke", { tool: "a.read" });
    const promiseB = registry.waitForResult(pageB.pageId, "invoke", { tool: "b.read" });

    expect(receivedA).toHaveLength(1);
    expect(receivedB).toHaveLength(1);
    expect((receivedA[0].input as { tool: string }).tool).toBe("a.read");
    expect((receivedB[0].input as { tool: string }).tool).toBe("b.read");

    registry.respondWithToken(pageB.pageToken, receivedB[0].requestId, {
      ok: true,
      data: { page: "B" },
    });
    registry.respondWithToken(pageA.pageToken, receivedA[0].requestId, {
      ok: true,
      data: { page: "A" },
    });

    expect(await Promise.all([promiseA, promiseB])).toEqual([
      { ok: true, data: { page: "A" } },
      { ok: true, data: { page: "B" } },
    ]);
  });

  test("page expires after reconnect TTL when empty", async () => {
    const created = registry.createOrResumePage({});
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(registry.getPage(created.pageId)).toBeNull();
    expect(registry.resolvePageByToken(created.pageToken)).toBeNull();
  });

  test("list_pages never exposes tokens", () => {
    const created = registry.createOrResumePage({
      metadata: { bizId: "billing", pageKind: "detail", displayName: "客户详情" },
    });
    const pages = registry.listPages();
    expect(pages).toHaveLength(1);
    expect(pages[0].pageId).toBe(created.pageId);
    expect(JSON.stringify(pages)).not.toContain(created.pageToken);
    expect(pages[0].metadata).toEqual({
      bizId: "billing",
      pageKind: "detail",
      displayName: "客户详情",
    });
  });
});

describe("wire routes (HTTP)", () => {
  let server: Server;
  let baseUrl: string;
  let registry: PageWireRegistry;

  beforeEach(async () => {
    registry = new PageWireRegistry({
      defaultTimeoutMs: 2_000,
      minTimeoutMs: 100,
      maxTimeoutMs: 5_000,
      reconnectTtlMs: 60_000,
    });
    const app = express();
    app.use(express.json());
    registerWireRoutes(app, registry);
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });

  afterEach(() => {
    registry.dispose();
    server.close();
  });

  test("create page and complete SSE tool request lifecycle", async () => {
    const created = await createPage(baseUrl, {
      metadata: { bizId: "demo", displayName: "Demo" },
    });
    expect(created.status).toBe(201);
    expect(created.resumed).toBe(false);

    const controller = new AbortController();
    const sseResponse = await fetch(`${baseUrl}/wire/events`, {
      headers: pageAuth(created.pageToken),
      signal: controller.signal,
    });
    expect(sseResponse.status).toBe(200);

    const reader = sseResponse.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const readEvent = async (eventName: string): Promise<Record<string, unknown>> => {
      while (true) {
        const marker = `event: ${eventName}\ndata: `;
        const start = buffer.indexOf(marker);
        if (start >= 0) {
          const dataStart = start + marker.length;
          const end = buffer.indexOf("\n\n", dataStart);
          if (end >= 0) {
            const data = buffer.slice(dataStart, end);
            buffer = buffer.slice(end + 2);
            return JSON.parse(data);
          }
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("SSE stream closed");
        buffer += decoder.decode(value, { stream: true });
      }
    };

    const ready = await readEvent("ready");
    expect(ready.pageId).toBe(created.pageId);

    const promise = registry.waitForResult(created.pageId, "invoke", {
      tool: "demo.echo",
      args: { msg: "hi" },
    });
    const request = await readEvent("tool_request");
    expect(request.toolName).toBe("invoke");

    const postResponse = await fetch(`${baseUrl}/wire/results/${request.requestId}`, {
      method: "POST",
      headers: { ...pageAuth(created.pageToken), "Content-Type": "application/json" },
      body: JSON.stringify({ ok: true, data: { echoed: "hi" } }),
    });
    expect(postResponse.status).toBe(200);
    expect(await promise).toEqual({ ok: true, data: { echoed: "hi" } });
    controller.abort();
  });

  test("resume page and reject cross-page result", async () => {
    const first = await createPage(baseUrl);
    const resumed = await createPage(baseUrl, { pageToken: first.pageToken });
    expect(resumed.status).toBe(200);
    expect(resumed.resumed).toBe(true);
    expect(resumed.pageId).toBe(first.pageId);

    const other = await createPage(baseUrl);
    registry.attach(first.pageId, { send: () => {} });
    const promise = registry.waitForResult(first.pageId, "list_tools", {});
    const pending = registry.listPendingForToken(first.pageToken)!;
    expect(pending).toHaveLength(1);

    const forbidden = await fetch(`${baseUrl}/wire/results/${pending[0].requestId}`, {
      method: "POST",
      headers: { ...pageAuth(other.pageToken), "Content-Type": "application/json" },
      body: JSON.stringify({ ok: true, data: "nope" }),
    });
    expect(forbidden.status).toBe(403);

    const accepted = await fetch(`${baseUrl}/wire/results/${pending[0].requestId}`, {
      method: "POST",
      headers: { ...pageAuth(first.pageToken), "Content-Type": "application/json" },
      body: JSON.stringify({ ok: true, data: { groups: [] } }),
    });
    expect(accepted.status).toBe(200);
    expect(await promise).toEqual({ ok: true, data: { groups: [] } });
  });

  test("wire results preserve rich content and reject malformed blocks", async () => {
    const page = await createPage(baseUrl);
    registry.attach(page.pageId, { send: () => {} });
    const promise = registry.waitForResult(page.pageId, "invoke", { tool: "capture", args: {} });
    const pending = registry.listPendingForToken(page.pageToken)!;
    const malformed = await fetch(`${baseUrl}/wire/results/${pending[0].requestId}`, {
      method: "POST",
      headers: { ...pageAuth(page.pageToken), "Content-Type": "application/json" },
      body: JSON.stringify({ ok: true, content: [{ type: "image", data: "", mimeType: "image/jpeg" }] }),
    });
    expect(malformed.status).toBe(400);
    const accepted = await fetch(`${baseUrl}/wire/results/${pending[0].requestId}`, {
      method: "POST",
      headers: { ...pageAuth(page.pageToken), "Content-Type": "application/json" },
      body: JSON.stringify({
        ok: true,
        data: { captured: true },
        content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" }],
      }),
    });
    expect(accepted.status).toBe(200);
    expect(await promise).toEqual({
      ok: true,
      data: { captured: true },
      content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" }],
    });
  });

  test("bind and unbind routes authenticate the owning page", async () => {
    const pageA = await createPage(baseUrl);
    const pageB = await createPage(baseUrl);
    const bind = await fetch(`${baseUrl}/wire/bindings/session:alpha`, {
      method: "PUT",
      headers: { ...pageAuth(pageA.pageToken), "Content-Type": "application/json" },
      body: JSON.stringify({ bizIds: ["sales", "billing", "sales"] }),
    });
    expect(bind.status).toBe(200);
    expect(await bind.json()).toEqual({
      bindingKey: "session:alpha",
      pageId: pageA.pageId,
      bizIds: ["sales", "billing"],
      bound: true,
    });

    const replaced = await fetch(`${baseUrl}/wire/bindings/session:alpha`, {
      method: "PUT",
      headers: { ...pageAuth(pageB.pageToken), "Content-Type": "application/json" },
      body: JSON.stringify({ bizIds: ["billing"] }),
    });
    expect(replaced.status).toBe(200);

    expect((await fetch(`${baseUrl}/wire/bindings/session:alpha`, {
      method: "DELETE",
      headers: pageAuth(pageA.pageToken),
    })).status).toBe(409);
    expect((await fetch(`${baseUrl}/wire/bindings/session:alpha`, {
      method: "DELETE",
      headers: pageAuth(pageB.pageToken),
    })).status).toBe(200);
  });

  test("binding routes reject invalid keys and malformed bizIds", async () => {
    const page = await createPage(baseUrl);
    expect((await fetch(`${baseUrl}/wire/bindings/bad%20key`, {
      method: "PUT",
      headers: { ...pageAuth(page.pageToken), "Content-Type": "application/json" },
      body: JSON.stringify({}),
    })).status).toBe(400);
    expect((await fetch(`${baseUrl}/wire/bindings/session-ok`, {
      method: "PUT",
      headers: { ...pageAuth(page.pageToken), "Content-Type": "application/json" },
      body: JSON.stringify({ bizIds: "sales" }),
    })).status).toBe(400);
  });

  test("missing token is 401", async () => {
    expect((await fetch(`${baseUrl}/wire/pending`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/wire/bindings/session`, { method: "PUT" })).status).toBe(401);
  });

  test("pairing-code issues a code for a valid pageToken and 401s otherwise", async () => {
    const page = await createPage(baseUrl);
    const ok = await fetch(`${baseUrl}/wire/pairing-code`, {
      method: "POST",
      headers: pageAuth(page.pageToken),
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { code: string; expiresAt: string };
    expect(body.code).toMatch(/^\d{6,}$/);
    expect(Number.isNaN(Date.parse(body.expiresAt))).toBe(false);

    expect((await fetch(`${baseUrl}/wire/pairing-code`, { method: "POST" })).status).toBe(401);
  });

  test("DELETE /wire/pairings unpairs the page and 401s without a token", async () => {
    const page = await createPage(baseUrl);
    const issued = registry.issuePairingCode(page.pageToken);
    if (issued.status !== "issued") throw new Error("unreachable");
    expect(registry.claimWithCode("mcp-session-x", issued.code).status).toBe("claimed");
    expect(registry.isPagePaired(page.pageId)).toBe(true);

    const deleted = await fetch(`${baseUrl}/wire/pairings`, {
      method: "DELETE",
      headers: pageAuth(page.pageToken),
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ unpaired: true, removed: 1 });
    expect(registry.isPagePaired(page.pageId)).toBe(false);

    expect((await fetch(`${baseUrl}/wire/pairings`, { method: "DELETE" })).status).toBe(401);
  });
});

describe("landing routes", () => {
  let server: Server;
  let baseUrl: string;
  let originalAccessToken: string | undefined;

  beforeEach(async () => {
    originalAccessToken = process.env.PAGEWIRE_MCP_ACCESS_TOKEN;
    delete process.env.PAGEWIRE_MCP_ACCESS_TOKEN;
    const app = express();
    registerPageWireLanding(app);
    const mcpFallback = (_req: express.Request, res: express.Response) => {
      res.status(400).json({ error: "Invalid or missing session ID" });
    };
    app.get("/", mcpFallback);
    app.get("/mcp", mcpFallback);
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });

  afterEach(() => {
    if (originalAccessToken === undefined) delete process.env.PAGEWIRE_MCP_ACCESS_TOKEN;
    else process.env.PAGEWIRE_MCP_ACCESS_TOKEN = originalAccessToken;
    server.close();
  });

  test("landing page describes pageId routing and no generate-key", async () => {
    const response = await fetch(`${baseUrl}/`, { headers: { Accept: "text/html" } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("pageId");
    expect(html).toContain("pageToken");
    expect(html).toContain("/wire/pages");
    expect(html).toContain("list_pages");
    expect(html).toContain("PAGEWIRE_MCP_ACCESS_TOKEN");
    expect(html).not.toContain('"Authorization"');
    expect(html).toContain(`"url": "${baseUrl}/bound"`);
    expect(html).toContain('"X-PageWire-Binding-Key": "session_123"');
    expect(html).toContain("setBinding()");
    expect(html).toContain("MCP bizIds ∩ binding bizIds");
    expect(html).toContain("首次 online、重连和服务重启恢复由 SDK 自动处理");
    expect(html).toContain("是路由句柄，不是鉴权凭据");
    expect(html).toContain("浏览器绑定操作由 SDK 私密持有的 pageToken 鉴权");
    expect(html).toContain("模式交互时序图");
    expect(html).toContain('id="sequence-skills"');
    expect(html).toContain('id="sequence-executor"');
    expect(html).toContain('id="sequence-paired"');
    expect(html).toContain('id="sequence-discovery"');
    expect(html).toContain('id="sequence-bound"');
    expect(html).toContain("claim({ code }) + Mcp-Session-Id=S");
    expect(html).toContain("SDK 自动 bind(agentSessionId, bizIds)");
    expect(html).not.toContain("scheduleActiveBinding");
    expect(html).toContain("Host-managed routing");
    expect(html).toContain("Agent 平台、企业工作台、IDE、测试控制台或嵌入式助手都可以使用 Bound");
    expect(html).toContain("若宿主拿不到 Agent 会话标识或无法注入 MCP header");
    expect(html).toContain("demo-link");
    expect(html).toContain("skill-spec-link");
    expect(html).not.toContain("/generate-key");
    expect(html).not.toContain("channelKey");
    expect(html).not.toContain("agentKey");
  });

  test("landing shows only an Authorization placeholder when MCP token auth is enabled", async () => {
    process.env.PAGEWIRE_MCP_ACCESS_TOKEN = "secret-that-must-not-render";
    const response = await fetch(`${baseUrl}/`, { headers: { Accept: "text/html" } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html.match(/"Authorization": "Bearer &lt;PAGEWIRE_MCP_ACCESS_TOKEN&gt;"/g)).toHaveLength(3);
    expect(html).not.toContain("secret-that-must-not-render");
    expect(html).toContain('"X-PageWire-Biz-Ids"');
    expect(html).toContain('"X-PageWire-Binding-Key"');
  });

  test("skill-spec includes routing contract", async () => {
    const response = await fetch(`${baseUrl}/skill-spec`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      routing?: { discovery?: { list_pages?: unknown }; bound?: { list_tools?: unknown } };
    };
    expect(body.routing?.discovery?.list_pages).toBeTruthy();
    expect(body.routing?.bound?.list_tools).toBeTruthy();
  });
});

describe("MCP bizIds parsing", () => {
  test("distinguishes absent, valid, wildcard, and malformed scopes", () => {
    expect(parsePageWireBizIds(undefined)).toEqual({ provided: false, bizIds: [] });
    expect(parsePageWireBizIds("sales,billing,sales")).toEqual({
      provided: true,
      bizIds: ["sales", "billing"],
    });
    expect(parsePageWireBizIds("*")).toEqual({ provided: true, bizIds: ["*"] });
    expect(parsePageWireBizIds(["sales", "billing,helpdesk"])).toEqual({
      provided: true,
      bizIds: ["sales", "billing", "helpdesk"],
    });
    expect(parsePageWireBizIds("sales,bad id")).toEqual({
      provided: true,
      bizIds: [],
      error: 'invalid X-PageWire-Biz-Ids entries: "bad id"',
    });
    expect(parsePageWireBizIds("")).toEqual({
      provided: true,
      bizIds: [],
      error: 'invalid X-PageWire-Biz-Ids entries: ""',
    });
  });
});

describe("MCP tool scope enforcement", () => {
  async function createToolClient(
    registry: PageWireRegistry,
    options: Parameters<typeof registerPageWireTools>[1],
  ) {
    const server = new McpServer({ name: "pagewire-test", version: "1.0.0" });
    registerPageWireTools(server, options);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "pagewire-test-client", version: "1.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return { client, server };
  }

  test("malformed explicit biz scope denies discovery tools", async () => {
    const registry = new PageWireRegistry();
    const page = registry.createOrResumePage({ metadata: { bizId: "sales" } });
    registry.attach(page.pageId, { send: () => {} });
    const { client } = await createToolClient(registry, {
      registry,
      mode: "discovery",
      bizScopeProvided: true,
      bizScopeError: 'invalid X-PageWire-Biz-Ids entries: "bad id"',
    });
    const result = await client.callTool({ name: "list_pages", arguments: {} });
    expect(result.isError).toBe(true);
    expect(((result.content as unknown[])[0] as { text: string }).text).toContain("invalid X-PageWire-Biz-Ids");
    await client.close();
    registry.dispose();
  });

  test("discovery forwards configured bizIds to the selected page executor", async () => {
    const registry = new PageWireRegistry();
    const page = registry.createOrResumePage({ metadata: { bizId: "sales" } });
    const received: WireToolRequest[] = [];
    registry.attach(page.pageId, {
      send: (request) => {
        received.push(request);
        registry.respondWithToken(page.pageToken, request.requestId, { ok: true, data: { tools: [] } });
      },
    });
    const { client } = await createToolClient(registry, {
      registry,
      mode: "discovery",
      bizIds: ["sales"],
      bizScopeProvided: true,
    });
    await client.callTool({ name: "list_tools", arguments: { pageId: page.pageId } });
    expect(received[0]?.input).toEqual({ bizIds: ["sales"] });
    await client.close();
    registry.dispose();
  });

  test("MCP invoke returns structured data and image content without JSON wrapping", async () => {
    const registry = new PageWireRegistry();
    const page = registry.createOrResumePage({ metadata: { bizId: "sales" } });
    registry.attach(page.pageId, {
      send: (request) => {
        registry.respondWithToken(page.pageToken, request.requestId, {
          ok: true,
          data: { captured: true },
          content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" }],
        });
      },
    });
    const { client } = await createToolClient(registry, { registry, mode: "discovery" });
    const result = await client.callTool({
      name: "invoke",
      arguments: { pageId: page.pageId, tool: "capture", args: {} },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({ captured: true });
    expect(result.content).toEqual([
      { type: "text", text: JSON.stringify({ captured: true }, null, 2) },
      { type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" },
    ]);
    await client.close();
    registry.dispose();
  });

  test("disjoint explicit bound scopes deny before browser dispatch", async () => {
    const registry = new PageWireRegistry();
    const page = registry.createOrResumePage({ metadata: { bizId: "host" } });
    const received: WireToolRequest[] = [];
    registry.attach(page.pageId, { send: (request) => received.push(request) });
    registry.bindWithToken(page.pageToken, "session-1", ["sales"]);
    const { client } = await createToolClient(registry, {
      registry,
      mode: "bound",
      bindingKey: "session-1",
      bizIds: ["billing"],
      bizScopeProvided: true,
    });
    const result = await client.callTool({ name: "list_tools", arguments: {} });
    expect(result.isError).toBe(true);
    expect(((result.content as unknown[])[0] as { text: string }).text).toContain("no bizId overlap");
    expect(received).toHaveLength(0);
    await client.close();
    registry.dispose();
  });
});

describe("MCP access guard", () => {
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    process.env.PAGEWIRE_MCP_ACCESS_TOKEN = "fixed-access-token";
    const app = express();
    app.use(express.json());
    registerPageWireMcpAccessGuard(app);
    app.post("/", (_req, res) => res.json({ ok: true }));
    app.post("/wire/pages", (_req, res) => res.json({ ok: true }));
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });

  afterEach(() => {
    delete process.env.PAGEWIRE_MCP_ACCESS_TOKEN;
    server.close();
  });

  test("rejects missing/wrong MCP token and accepts configured token", async () => {
    expect((await fetch(`${baseUrl}/`, { method: "POST" })).status).toBe(401);
    expect(
      (
        await fetch(`${baseUrl}/`, {
          method: "POST",
          headers: { Authorization: "Bearer wrong" },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetch(`${baseUrl}/`, {
          method: "POST",
          headers: { Authorization: "Bearer fixed-access-token" },
        })
      ).status,
    ).toBe(200);
  });

  test("does not guard browser wire routes or HTML landing", async () => {
    expect((await fetch(`${baseUrl}/wire/pages`, { method: "POST" })).status).toBe(200);
    // No HTML landing registered in this mini app, but the guard must not intercept Accept:text/html
    expect((await fetch(`${baseUrl}/`, { headers: { Accept: "text/html" } })).status).toBe(404);
  });
});

describe("agent presence probe", () => {
  let server: Server;
  let baseUrl: string;
  let registry: PageWireRegistry;

  beforeEach(async () => {
    registry = new PageWireRegistry();
    const app = express();
    app.use(express.json());
    registerAgentPresenceProbe(app, registry);
    app.post("/", (_req, res) => res.json({ ok: true }));
    app.get("/", (_req, res) => res.status(200).type("html").send("<html></html>"));
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });

  afterEach(() => {
    registry.dispose();
    server.close();
  });

  test("MCP request marks pages as agent-seen, HTML landing does not", async () => {
    const page = registry.createOrResumePage({});
    expect(registry.isAgentAttached(page.pageId)).toBe(false);

    await fetch(`${baseUrl}/`, { headers: { Accept: "text/html" } });
    expect(registry.isAgentAttached(page.pageId)).toBe(false);

    await fetch(`${baseUrl}/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(registry.isAgentAttached(page.pageId)).toBe(true);
  });
});

describe("PageWire Streamable HTTP mode routes", () => {
  test("/discovery is reachable and keeps discovery, bound, and paired tool sets distinct", async () => {
    const port = 40_000 + Math.floor(Math.random() * 10_000);
    const baseUrl = `http://127.0.0.1:${port}`;
    const child = Bun.spawn(["bun", new URL("../../bin/pagewire-relay.ts", import.meta.url).pathname, "--port", String(port), "--host", "127.0.0.1"], {
      env: { ...process.env, NODE_ENV: "test" },
      stdout: "ignore",
      stderr: "ignore",
    });

    const clients: Client[] = [];
    try {
      let healthy = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (child.exitCode !== null) throw new Error(`PageWire test server exited with code ${child.exitCode}`);
        try {
          healthy = (await fetch(`${baseUrl}/health`)).ok;
        } catch {
          // Server is still starting.
        }
        if (healthy) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(healthy).toBe(true);

      const listToolNames = async (path: string, headers?: Record<string, string>): Promise<string[]> => {
        const client = new Client({ name: `pagewire-route-${path}`, version: "1.0.0" });
        clients.push(client);
        const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}${path}`), {
          requestInit: headers ? { headers } : undefined,
        });
        await client.connect(transport);
        return (await client.listTools()).tools.map((tool) => tool.name);
      };

      expect(await listToolNames("/discovery")).toContain("list_pages");
      expect(await listToolNames("/bound", { "X-PageWire-Binding-Key": "session-test" }))
        .toEqual(["list_tools", "invoke"]);
      expect(await listToolNames("/")).toEqual(["claim", "list_tools", "invoke"]);
    } finally {
      await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
      child.kill();
      await child.exited;
    }
  });
});

describe("PageWireRegistry pairing codes", () => {
  test("issues a single-use code, keeps one live code per page, and binds on claim", () => {
    const registry = new PageWireRegistry();
    const page = registry.createOrResumePage({ metadata: { bizId: "sales" } });

    const issued = registry.issuePairingCode(page.pageToken);
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") throw new Error("unreachable");
    expect(issued.code).toMatch(/^\d{6,}$/);
    expect(Number.isNaN(Date.parse(issued.expiresAt))).toBe(false);

    // Re-requesting extends the same live code instead of accumulating new ones.
    const reissued = registry.issuePairingCode(page.pageToken);
    expect(reissued.status === "issued" ? reissued.code : null).toBe(issued.code);

    // claim binds the MCP session key to the page, reusing bound-mode machinery.
    const claim = registry.claimWithCode("mcp-session-1", issued.code);
    expect(claim.status).toBe("claimed");
    expect(registry.resolveBoundPage("mcp-session-1")?.binding.pageId).toBe(page.pageId);

    // Single-use: the consumed code cannot be claimed again.
    expect(registry.claimWithCode("mcp-session-2", issued.code).status).toBe("invalid_code");
    registry.dispose();
  });

  test("rejects unknown tokens, wrong codes, and expired codes", async () => {
    const registry = new PageWireRegistry({ pairingCodeTtlMs: 5 });
    expect(registry.issuePairingCode("not-a-real-token").status).toBe("unauthorized");

    const page = registry.createOrResumePage({});
    expect(registry.claimWithCode("s", "000000").status).toBe("invalid_code");

    const issued = registry.issuePairingCode(page.pageToken);
    if (issued.status !== "issued") throw new Error("unreachable");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(registry.claimWithCode("s", issued.code).status).toBe("invalid_code");
    registry.dispose();
  });
});

describe("PageWireRegistry paired presence + unpair", () => {
  test("claim broadcasts paired:true; unpairPage removes only paired bindings and broadcasts false", () => {
    const registry = new PageWireRegistry();
    const page = registry.createOrResumePage({ metadata: { bizId: "sales" } });
    const events: Array<{ event: string; data: unknown }> = [];
    registry.attach(page.pageId, {
      send: () => {},
      sendEvent: (event, data) => events.push({ event, data }),
    });

    // A host bound-mode binding must survive unpair (only paired bindings are removed).
    registry.bindWithToken(page.pageToken, "host-session", ["sales"]);
    expect(registry.isPagePaired(page.pageId)).toBe(false);

    const issued = registry.issuePairingCode(page.pageToken);
    if (issued.status !== "issued") throw new Error("unreachable");
    expect(registry.claimWithCode("mcp-session-1", issued.code).status).toBe("claimed");
    expect(registry.isPagePaired(page.pageId)).toBe(true);
    expect(events.filter((e) => e.event === "paired")).toEqual([{ event: "paired", data: { attached: true } }]);

    const result = registry.unpairPage(page.pageToken);
    expect(result).toEqual({ status: "ok", removed: 1 });
    expect(registry.isPagePaired(page.pageId)).toBe(false);
    // Bound-mode binding is untouched; the session can still resolve the page.
    expect(registry.resolveBoundPage("host-session")?.binding.pageId).toBe(page.pageId);
    // Unpair pushes paired:false so the page learns the agent left.
    expect(events.filter((e) => e.event === "paired").at(-1)).toEqual({
      event: "paired",
      data: { attached: false },
    });
    registry.dispose();
  });

  test("unpairPage on a page with no paired sessions is a no-op; unknown token is unauthorized", () => {
    const registry = new PageWireRegistry();
    const page = registry.createOrResumePage({});
    expect(registry.unpairPage(page.pageToken)).toEqual({ status: "ok", removed: 0 });
    expect(registry.unpairPage("not-a-real-token")).toEqual({ status: "unauthorized" });
    registry.dispose();
  });
});

describe("MCP paired mode", () => {
  async function createToolClient(registry: PageWireRegistry) {
    const server = new McpServer({ name: "pagewire-test", version: "1.0.0" });
    registerPageWireTools(server, { registry, mode: "paired", bizIds: ["sales"], bizScopeProvided: true });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "pagewire-test-client", version: "1.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return { client, server };
  }

  test("claim binds the session, then list_tools/invoke route without a pageId", async () => {
    const registry = new PageWireRegistry();
    const page = registry.createOrResumePage({ metadata: { bizId: "sales" } });
    const received: WireToolRequest[] = [];
    registry.attach(page.pageId, {
      send: (request) => {
        received.push(request);
        registry.respondWithToken(page.pageToken, request.requestId, { ok: true, data: { tools: [] } });
      },
    });
    const issued = registry.issuePairingCode(page.pageToken);
    if (issued.status !== "issued") throw new Error("unreachable");
    const { client } = await createToolClient(registry);

    // Every tool call runs inside the MCP session context; send() dispatches to the
    // server synchronously so getCurrentSessionId() sees this store.
    await runInSessionContext("mcp-session-A", async () => {
      const claimed = await client.callTool({ name: "claim", arguments: { code: issued.code } });
      expect(claimed.isError).not.toBe(true);
      expect(claimed.structuredContent).toEqual({
        paired: true,
        message: "已绑定当前会话到用户页面，可直接调用 list_tools / invoke。",
      });

      const listed = await client.callTool({ name: "list_tools", arguments: {} });
      expect(listed.isError).not.toBe(true);
    });
    // MCP header bizIds are forwarded to the executor; no pageId ever crossed the wire.
    expect(received[0]?.input).toEqual({ bizIds: ["sales"] });

    await client.close();
    registry.dispose();
  });

  test("list_tools before claim asks the user to pair; a bad code is rejected", async () => {
    const registry = new PageWireRegistry();
    const { client } = await createToolClient(registry);

    await runInSessionContext("mcp-session-B", async () => {
      const early = await client.callTool({ name: "list_tools", arguments: {} });
      expect(early.isError).toBe(true);
      expect(((early.content as unknown[])[0] as { text: string }).text).toContain("当前会话尚未配对");

      const bad = await client.callTool({ name: "claim", arguments: { code: "000000" } });
      expect(bad.isError).toBe(true);
      expect(((bad.content as unknown[])[0] as { text: string }).text).toContain("配对码无效或已过期");
    });

    await client.close();
    registry.dispose();
  });
});
