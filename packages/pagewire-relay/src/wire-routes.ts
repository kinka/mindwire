/**
 * PageWire browser endpoints (/wire/*).
 *
 * - POST /wire/pages                 create or resume a page → { pageId, pageToken, resumed }
 * - GET  /wire/events                SSE task channel, Authorization: PageToken <token>
 * - POST /wire/results/:requestId    post result for a pending call
 * - GET  /wire/pending               compensate after reconnect/refresh
 */
import { timingSafeEqual } from "node:crypto";
import type { Express, Request, Response } from "express";
import type { ConfirmSpec } from "@kinka/mindwire/core";
import type { PageMetadata, PageWireRegistry, WireContentBlock, WireToolRequest } from "./page-registry.js";
import { isValidPageToken } from "./page-tokens.js";

const SSE_HEARTBEAT_INTERVAL_MS = 25_000;
const BINDING_KEY_PATTERN = /^[A-Za-z0-9._:/-]{1,200}$/;
const BIZ_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

function extractPageToken(req: Request): string | null {
  const header = req.headers.authorization;
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return null;
  if (value.startsWith("PageToken ")) return value.slice("PageToken ".length).trim();
  // Accept Bearer as alias for pageToken to ease some proxies/tools.
  if (value.startsWith("Bearer ")) return value.slice("Bearer ".length).trim();
  return null;
}

function parseWireContent(value: unknown): WireContentBlock[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return undefined;
  const blocks: WireContentBlock[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const block = item as Record<string, unknown>;
    if (block.type === "text" && typeof block.text === "string") {
      blocks.push({ type: "text", text: block.text });
      continue;
    }
    if (
      block.type === "image"
      && typeof block.data === "string"
      && block.data.length > 0
      && typeof block.mimeType === "string"
      && block.mimeType.length > 0
    ) {
      blocks.push({ type: "image", data: block.data, mimeType: block.mimeType });
      continue;
    }
    return undefined;
  }
  return blocks;
}

function resolvePageOr401(req: Request, res: Response, registry: PageWireRegistry) {
  const pageToken = extractPageToken(req);
  if (!isValidPageToken(pageToken)) {
    res.status(401).json({
      error: 'missing or invalid pageToken: expect "Authorization: PageToken <pageToken>"',
    });
    return null;
  }
  const page = registry.resolvePageByToken(pageToken);
  if (!page) {
    res.status(401).json({ error: "unknown or expired pageToken" });
    return null;
  }
  return { pageToken, page };
}

/** True for MCP transport traffic, but false for a browser opening the HTML landing page. */
function isMcpTransportRequest(req: Request): boolean {
  if (req.path === "/messages" || req.path === "/sse") return true;
  if (req.path !== "/" && req.path !== "/mcp" && req.path !== "/bound" && req.path !== "/discovery") return false;
  if (req.method === "POST" || req.method === "DELETE") return true;
  if (req.headers["mcp-session-id"]) return true;
  const accept = Array.isArray(req.headers.accept)
    ? req.headers.accept.join(",")
    : req.headers.accept ?? "";
  return accept.includes("text/event-stream");
}

/**
 * Deployment-level MCP admission guard.
 * When PAGEWIRE_MCP_ACCESS_TOKEN is configured, all MCP transport requests must
 * use Authorization: Bearer <configured token>. Browser /wire/* and HTML landing
 * requests are not affected. When unset, local development remains open.
 */
export function registerPageWireMcpAccessGuard(app: Express): void {
  app.use((req, res, next) => {
    if (!isMcpTransportRequest(req)) return next();
    const expected = process.env.PAGEWIRE_MCP_ACCESS_TOKEN;
    if (!expected) return next();
    const header = Array.isArray(req.headers.authorization)
      ? req.headers.authorization[0]
      : req.headers.authorization;
    const actual = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    if (!safeTokenEqual(actual, expected)) {
      res.status(401).json({ error: "missing or invalid PageWire MCP access token" });
      return;
    }
    next();
  });
}

/** Mark registered pages as agent-seen for actual MCP activity only. */
export function registerAgentPresenceProbe(app: Express, registry: PageWireRegistry): void {
  app.use((req, _res, next) => {
    if (isMcpTransportRequest(req)) registry.markAgentSeen();
    next();
  });
}

export type PageWireBizScope =
  | { provided: false; bizIds: [] }
  | { provided: true; bizIds: string[] }
  | { provided: true; bizIds: []; error: string };

export function parsePageWireBizIds(value: string | string[] | undefined): PageWireBizScope {
  if (value === undefined) return { provided: false, bizIds: [] };
  const entries = (Array.isArray(value) ? value : [value])
    .flatMap((item) => item.split(","))
    .map((item) => item.trim());
  const invalid = entries.filter((entry) => !entry || (entry !== "*" && !BIZ_ID_PATTERN.test(entry)));
  if (invalid.length > 0) {
    return {
      provided: true,
      bizIds: [],
      error: `invalid X-PageWire-Biz-Ids entries: ${invalid.map((entry) => JSON.stringify(entry)).join(", ")}`,
    };
  }
  return { provided: true, bizIds: [...new Set(entries)] };
}

function parseBindingKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const bindingKey = value.trim();
  return BINDING_KEY_PATTERN.test(bindingKey) ? bindingKey : null;
}

function safeTokenEqual(actual: string, expected: string): boolean {
  const actualBuffer = Buffer.from(actual, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

export function registerWireRoutes(app: Express, registry: PageWireRegistry): void {
  app.post("/wire/pages", (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      pageToken?: unknown;
      metadata?: PageMetadata;
    };
    const pageToken = typeof body.pageToken === "string" ? body.pageToken : undefined;
    const created = registry.createOrResumePage({
      pageToken,
      metadata: body.metadata,
    });
    res.status(created.resumed ? 200 : 201).json(created);
  });

  // Paired mode: the page requests a short-lived code when the user clicks "connect".
  // The user reads it back to the agent, which submits it via the claim tool.
  app.post("/wire/pairing-code", (req: Request, res: Response) => {
    const pageToken = extractPageToken(req);
    if (!isValidPageToken(pageToken)) {
      res.status(401).json({
        error: 'missing or invalid pageToken: expect "Authorization: PageToken <pageToken>"',
      });
      return;
    }
    const result = registry.issuePairingCode(pageToken);
    if (result.status === "unauthorized") {
      res.status(401).json({ error: "unknown or expired pageToken" });
      return;
    }
    res.json({ code: result.code, expiresAt: result.expiresAt });
  });

  app.delete("/wire/pairings", (req: Request, res: Response) => {
    const pageToken = extractPageToken(req);
    if (!isValidPageToken(pageToken)) {
      res.status(401).json({ error: "missing or invalid pageToken" });
      return;
    }
    const result = registry.unpairPage(pageToken);
    if (result.status === "unauthorized") {
      res.status(401).json({ error: "unknown or expired pageToken" });
      return;
    }
    res.json({ unpaired: true, removed: result.removed });
  });

  app.put("/wire/bindings/:bindingKey", (req: Request, res: Response) => {
    const pageToken = extractPageToken(req);
    if (!isValidPageToken(pageToken)) {
      res.status(401).json({ error: "missing or invalid pageToken" });
      return;
    }
    const bindingKey = parseBindingKey((req.params as { bindingKey?: unknown }).bindingKey);
    if (!bindingKey) {
      res.status(400).json({ error: "invalid bindingKey: use 1-200 letters, digits, '.', '_', ':', '/', or '-'" });
      return;
    }
    const body = (req.body ?? {}) as { bizIds?: unknown };
    if (body.bizIds !== undefined && (!Array.isArray(body.bizIds) || body.bizIds.some((value) => typeof value !== "string"))) {
      res.status(400).json({ error: "invalid bizIds: expect string[]" });
      return;
    }
    const scope = parsePageWireBizIds(body.bizIds as string[] | undefined);
    if ("error" in scope) {
      res.status(400).json({ error: scope.error });
      return;
    }
    const result = registry.bindWithToken(pageToken, bindingKey, scope.bizIds);
    if (result.status === "unauthorized") {
      res.status(401).json({ error: "unknown or expired pageToken" });
      return;
    }
    res.json({
      bindingKey: result.binding.bindingKey,
      pageId: result.binding.pageId,
      bizIds: result.binding.bizIds,
      bound: true,
    });
  });

  app.delete("/wire/bindings/:bindingKey", (req: Request, res: Response) => {
    const pageToken = extractPageToken(req);
    if (!isValidPageToken(pageToken)) {
      res.status(401).json({ error: "missing or invalid pageToken" });
      return;
    }
    const bindingKey = parseBindingKey((req.params as { bindingKey?: unknown }).bindingKey);
    if (!bindingKey) {
      res.status(400).json({ error: "invalid bindingKey" });
      return;
    }
    const result = registry.unbindWithToken(pageToken, bindingKey);
    if (result.status === "unauthorized") {
      res.status(401).json({ error: "unknown or expired pageToken" });
      return;
    }
    if (result.status === "not_found") {
      res.status(404).json({ error: `binding not found: ${bindingKey}` });
      return;
    }
    if (result.status === "conflict") {
      res.status(409).json({ error: `binding "${bindingKey}" is currently owned by another page` });
      return;
    }
    if (result.status !== "unbound") return;
    res.json({
      bindingKey: result.binding.bindingKey,
      pageId: result.binding.pageId,
      unbound: true,
    });
  });

  app.get("/wire/events", (req: Request, res: Response) => {
    const resolved = resolvePageOr401(req, res, registry);
    if (!resolved) return;
    const { page } = resolved;

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const writeEvent = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const connectionId = registry.attach(page.pageId, {
      send: (request: WireToolRequest) => writeEvent("tool_request", request),
      sendEvent: writeEvent,
    });

    writeEvent("ready", {
      pageId: page.pageId,
      pending: registry.listPendingForToken(resolved.pageToken)?.length ?? 0,
      agent: { attached: registry.isAgentAttached(page.pageId) },
      paired: { attached: registry.isPagePaired(page.pageId) },
    });

    const heartbeat = setInterval(() => {
      res.write(`: ping\n\n`);
    }, SSE_HEARTBEAT_INTERVAL_MS);

    req.on("close", () => {
      clearInterval(heartbeat);
      registry.detach(page.pageId, connectionId);
    });
  });

  app.post("/wire/results/:requestId", (req: Request, res: Response) => {
    const pageToken = extractPageToken(req);
    if (!isValidPageToken(pageToken)) {
      res.status(401).json({
        error: 'missing or invalid pageToken: expect "Authorization: PageToken <pageToken>"',
      });
      return;
    }

    const { requestId } = req.params as { requestId: string };
    const body = req.body as { ok?: unknown; data?: unknown; content?: unknown; error?: unknown } | undefined;
    if (!body || typeof body.ok !== "boolean") {
      res.status(400).json({ error: "invalid body: expect { ok: boolean, data?, content?, error? }" });
      return;
    }

    const content = parseWireContent(body.content);
    if (body.ok && body.content !== undefined && !content) {
      res.status(400).json({ error: "invalid content: expect text/image content blocks" });
      return;
    }
    const result = body.ok
      ? {
          ok: true as const,
          ...(body.data !== undefined ? { data: body.data } : {}),
          ...(content ? { content } : {}),
          ...(body.data === undefined && content === undefined ? { data: null } : {}),
        }
      : {
          ok: false as const,
          error:
            typeof body.error === "string" && body.error
              ? body.error
              : "browser reported failure without error message",
        };

    const status = registry.respondWithToken(pageToken, requestId, result);
    if (status === "unauthorized") {
      res.status(401).json({ error: "unknown or expired pageToken" });
      return;
    }
    if (status === "forbidden") {
      res.status(403).json({ error: "this page is not allowed to respond to the request" });
      return;
    }
    if (status === "not_found") {
      res.status(404).json({ error: "requestId not found (already resolved, timed out, or unknown)" });
      return;
    }
    res.json({ accepted: true });
  });

  // 写操作审批：页面执行写技能前调用。via=page 只延长这次调用的超时（审批卡在页面上）；
  // via=agent 由中继请发起调用的 MCP 客户端确认（elicitation），返回 { outcome }。
  app.post("/wire/confirm/:requestId", async (req: Request, res: Response) => {
    const pageToken = extractPageToken(req);
    if (!isValidPageToken(pageToken)) {
      res.status(401).json({ error: 'missing or invalid pageToken: expect "Authorization: PageToken <pageToken>"' });
      return;
    }
    const { requestId } = req.params as { requestId: string };
    const body = req.body as { spec?: unknown; via?: unknown } | undefined;
    const spec = parseConfirmSpec(body?.spec);
    const via = body?.via === "agent" ? "agent" : body?.via === "page" ? "page" : null;
    if (!spec || !via) {
      res.status(400).json({ error: 'invalid body: expect { spec: { title, summary?, fields?, confirmText? }, via: "page" | "agent" }' });
      return;
    }
    const result = await registry.confirmWithToken(pageToken, requestId, spec, via);
    if (result.status === "unauthorized") { res.status(401).json({ error: "unknown or expired pageToken" }); return; }
    if (result.status === "forbidden") { res.status(403).json({ error: "this page does not own the request" }); return; }
    if (result.status === "not_found") { res.status(404).json({ error: "requestId not found (already resolved, timed out, or unknown)" }); return; }
    res.json(result.status === "ok" && result.outcome ? { outcome: result.outcome } : { holding: true });
  });

  app.get("/wire/pending", (req: Request, res: Response) => {
    const pageToken = extractPageToken(req);
    if (!isValidPageToken(pageToken)) {
      res.status(401).json({
        error: 'missing or invalid pageToken: expect "Authorization: PageToken <pageToken>"',
      });
      return;
    }
    const pending = registry.listPendingForToken(pageToken);
    if (!pending) {
      res.status(401).json({ error: "unknown or expired pageToken" });
      return;
    }
    res.json({ pending });
  });
}

/** 页面发来的审批卡内容：只收字符串，长度有限，交给智能体侧展示前不信任它。 */
function parseConfirmSpec(raw: unknown): ConfirmSpec | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const spec = raw as Record<string, unknown>;
  const text = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : undefined;
  const title = text(spec.title, 200);
  if (!title) return null;
  const fields = Array.isArray(spec.fields)
    ? spec.fields.slice(0, 20).flatMap((field) => {
        const f = field as Record<string, unknown> | null;
        const label = text(f?.label, 100), value = text(f?.value, 1000);
        return label !== undefined && value !== undefined ? [{ label, value }] : [];
      })
    : undefined;
  const summary = text(spec.summary, 1000), confirmText = text(spec.confirmText, 40);
  return { title, ...(summary ? { summary } : {}), ...(fields?.length ? { fields } : {}), ...(confirmText ? { confirmText } : {}) };
}
