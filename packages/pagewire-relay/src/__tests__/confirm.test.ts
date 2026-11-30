// 经中继的写操作审批：智能体侧（MCP elicitation）、页面侧（延长超时）、只认拥有调用的页面。
import { describe, test, expect } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { PageWireRegistry, type WireToolRequest } from "../page-registry.js";
import { registerPageWireTools } from "../register-tools.js";

const spec = { title: "关闭工单 T-1", fields: [{ label: "说明", value: "已修复" }], confirmText: "关闭" };

async function connect(registry: PageWireRegistry, answer?: (message: string) => { action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }) {
  const server = new McpServer({ name: "pagewire-test", version: "1.0.0" });
  registerPageWireTools(server, { registry, mode: "discovery" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" }, answer ? { capabilities: { elicitation: { form: {} } } } : {});
  const asked: string[] = [];
  if (answer) client.setRequestHandler(ElicitRequestSchema, async (request) => {
    const message = String((request.params as { message?: unknown }).message);
    asked.push(message);
    return answer(message);
  });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, asked };
}

/** 模拟页面：收到 invoke 就先经中继审批（via agent），按结果决定执不执行。 */
function fakePage(registry: PageWireRegistry) {
  const page = registry.createOrResumePage({ metadata: { bizId: "tickets" } });
  const outcomes: string[] = [];
  registry.attach(page.pageId, {
    send: (request: WireToolRequest) => {
      void (async () => {
        const confirmed = await registry.confirmWithToken(page.pageToken, request.requestId, spec, "agent");
        const outcome = confirmed.status === "ok" ? confirmed.outcome ?? "none" : confirmed.status;
        outcomes.push(outcome);
        registry.respondWithToken(page.pageToken, request.requestId, outcome === "confirmed"
          ? { ok: true, data: { outcome: "committed" } }
          : { ok: true, data: { ok: false, outcome: "not_submitted", reason: outcome } });
      })();
    },
  });
  return { page, outcomes };
}

const invoke = (client: Client, pageId: string) =>
  client.callTool({ name: "invoke", arguments: { pageId, tool: "tickets", args: { action: "close", params: { id: "T-1" } } } });
const textOf = (result: Awaited<ReturnType<Client["callTool"]>>) => ((result.content as { text: string }[])[0]?.text ?? "");

describe("PageWire write approval via the agent (MCP elicitation)", () => {
  test("the client approves: the page executes", async () => {
    const registry = new PageWireRegistry();
    const { page, outcomes } = fakePage(registry);
    const { client, asked } = await connect(registry, () => ({ action: "accept", content: { approve: true } }));
    const result = await invoke(client, page.pageId);
    expect(outcomes).toEqual(["confirmed"]);
    expect(textOf(result)).toContain("committed");
    expect(asked[0]).toContain("关闭工单 T-1");
    expect(asked[0]).toContain("说明：已修复");
    await client.close(); registry.dispose();
  });

  test("the client declines or unticks approve: not executed", async () => {
    for (const answer of [{ action: "decline" as const }, { action: "accept" as const, content: { approve: false } }]) {
      const registry = new PageWireRegistry();
      const { page, outcomes } = fakePage(registry);
      const { client } = await connect(registry, () => answer);
      const result = await invoke(client, page.pageId);
      expect(outcomes).toEqual(["rejected"]);
      expect(textOf(result)).toContain("not_submitted");
      await client.close(); registry.dispose();
    }
  });

  test("a client without elicitation cannot approve: unavailable, fail closed", async () => {
    const registry = new PageWireRegistry();
    const { page, outcomes } = fakePage(registry);
    const { client } = await connect(registry);
    await invoke(client, page.pageId);
    expect(outcomes).toEqual(["unavailable"]);
    await client.close(); registry.dispose();
  });
});

describe("PageWire write approval on the page", () => {
  test("confirm via page holds the call past its normal timeout", async () => {
    const registry = new PageWireRegistry({ defaultTimeoutMs: 40, minTimeoutMs: 10 });
    const page = registry.createOrResumePage({ metadata: { bizId: "tickets" } });
    let requestId = "";
    registry.attach(page.pageId, { send: (request) => { requestId = request.requestId; } });
    const awaiting: string[] = [];
    const pending = registry.waitForResult(page.pageId, "invoke", { tool: "tickets" }, undefined, { awaitingPage: (s) => awaiting.push(s.title) });
    expect(await registry.confirmWithToken(page.pageToken, requestId, spec, "page")).toEqual({ status: "ok" });
    expect(awaiting).toEqual(["关闭工单 T-1"]);
    await new Promise((resolve) => setTimeout(resolve, 120)); // 超过原来的 40ms
    expect(registry.respondWithToken(page.pageToken, requestId, { ok: true, data: { outcome: "committed" } })).toBe("accepted");
    expect(await pending).toEqual({ ok: true, data: { outcome: "committed" } });
    registry.dispose();
  });

  test("only the page that owns the call can ask for approval", async () => {
    const registry = new PageWireRegistry();
    const owner = registry.createOrResumePage({ metadata: { bizId: "tickets" } });
    const other = registry.createOrResumePage({ metadata: { bizId: "tickets" } });
    let requestId = "";
    registry.attach(owner.pageId, { send: (request) => { requestId = request.requestId; } });
    registry.attach(other.pageId, { send: () => {} });
    void registry.waitForResult(owner.pageId, "invoke", { tool: "tickets" });
    expect(await registry.confirmWithToken(other.pageToken, requestId, spec, "agent")).toEqual({ status: "forbidden" });
    expect(await registry.confirmWithToken(owner.pageToken, "wire_missing", spec, "agent")).toEqual({ status: "not_found" });
    registry.dispose();
  });
});
