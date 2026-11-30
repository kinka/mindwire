/**
 * PageWire page registry: in-memory runtime only.
 *
 * One page registration = one public pageId + private pageToken hash.
 * Connections and pending calls are scoped to pageId.
 * A page with no connections and no pending remains resumable for reconnectTTL,
 * then is cleaned up and its token becomes invalid.
 */
import { CONFIRM_TIMEOUT_MS, type ConfirmOutcome, type ConfirmSpec } from "@kinka/mindwire/core";
import { randomInt, randomUUID } from "node:crypto";
import {
  derivePageIdFromToken,
  generatePageToken,
  hashPageToken,
  isValidPageToken,
  shortPageId,
} from "./page-tokens.js";

export type WireContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type WireCallResult =
  | { ok: true; data?: unknown; content?: WireContentBlock[] }
  | { ok: false; error: string };

export type WireToolRequest = {
  requestId: string;
  toolName: string;
  input: unknown;
  createdAt: string;
};

export type WireConnection = {
  id: string;
  send: (request: WireToolRequest) => void;
  sendEvent?: (event: string, data: unknown) => void;
};

export type PageMetadata = {
  bizId?: string;
  pageKind?: string;
  displayName?: string;
};

export type PageSummary = {
  pageId: string;
  metadata: PageMetadata;
  connected: boolean;
  connectionCount: number;
  pendingCount: number;
  createdAt: string;
  lastSeenAt: string;
};

export type PageBinding = {
  bindingKey: string;
  pageId: string;
  bizIds: string[];
  /** How the binding was created: host-driven bind vs user pairing handshake. */
  source: "bound" | "paired";
};

export type BindResult =
  | { status: "bound"; binding: PageBinding }
  | { status: "unauthorized" };

export type PairingCodeResult =
  | { status: "issued"; code: string; expiresAt: string }
  | { status: "unauthorized" };

export type ClaimResult =
  | { status: "claimed"; binding: PageBinding }
  | { status: "invalid_code" };

export type UnbindResult =
  | { status: "unbound"; binding: PageBinding }
  | { status: "unauthorized" | "not_found" | "conflict" };

/**
 * 写操作审批：页面执行 sideEffect: 'write' 的技能前，经 /wire/confirm 告诉中继。
 * - via 'page'：审批卡在页面上，中继只延长这次调用的超时，并（可选）告诉智能体「等用户在页面上确认」
 * - via 'agent'：中继请发起调用的 MCP 客户端向用户确认（elicitation），把结果回给页面
 */
export type ConfirmVia = "page" | "agent";
export type WireConfirmHooks = {
  /** 智能体侧审批；没有就是 unavailable（页面会 fail-closed） */
  confirm?: (spec: ConfirmSpec) => Promise<ConfirmOutcome>;
  /** 页面侧审批开始了 */
  awaitingPage?: (spec: ConfirmSpec) => void;
};
export type ConfirmWithTokenResult =
  | { status: "ok"; outcome?: ConfirmOutcome }
  | { status: "unauthorized" | "not_found" | "forbidden" };
/** 审批期间这次调用的超时：审批时限 + 审批后执行的余量 */
export const WIRE_CONFIRM_HOLD_MS = CONFIRM_TIMEOUT_MS + 60_000;

type PendingCall = {
  requestId: string;
  targetPageId: string;
  toolName: string;
  input: unknown;
  createdAt: Date;
  resolve: (result: WireCallResult) => void;
  timeoutHandle: ReturnType<typeof setTimeout>;
  /** 超时处理：审批时重新计时用 */
  expire: () => void;
  hooks?: WireConfirmHooks;
};

type PageRegistration = {
  pageId: string;
  tokenHash: string;
  metadata: PageMetadata;
  connections: Map<string, WireConnection>;
  pending: Map<string, PendingCall>;
  createdAt: number;
  lastSeenAt: number;
  emptySince: number | null;
};

export type PageWireRegistryOptions = {
  defaultTimeoutMs?: number;
  minTimeoutMs?: number;
  maxTimeoutMs?: number;
  reconnectTtlMs?: number;
  agentPresenceTtlMs?: number;
  pairingCodeTtlMs?: number;
};

export const WIRE_DEFAULT_TIMEOUT_MS = 60_000;
export const WIRE_MIN_TIMEOUT_MS = 10_000;
export const WIRE_MAX_TIMEOUT_MS = 600_000;
export const PAGE_RECONNECT_TTL_MS = 2 * 60_000;
export const AGENT_PRESENCE_TTL_MS = 15 * 60_000;
export const PAIRING_CODE_TTL_MS = 90_000;
export const PAIRING_CODE_DIGITS = 6;

const METADATA_MAX_LEN = 64;

export class PageWireRegistry {
  private pages = new Map<string, PageRegistration>();
  private tokenHashToPageId = new Map<string, string>();
  private expiredTokenHashes = new Set<string>();
  private bindings = new Map<string, PageBinding>();
  private bindingKeysByPageId = new Map<string, Set<string>>();
  private agentSeenAt = new Map<string, number>();
  // Short-lived, single-use pairing codes for paired mode: code → { pageId, expiresAt }.
  private pairingCodes = new Map<string, { pageId: string; expiresAt: number }>();
  private codeByPageId = new Map<string, string>();
  private readonly defaultTimeoutMs: number;
  private readonly minTimeoutMs: number;
  private readonly maxTimeoutMs: number;
  private readonly reconnectTtlMs: number;
  private readonly agentPresenceTtlMs: number;
  private readonly pairingCodeTtlMs: number;
  private readonly sweepHandle: ReturnType<typeof setInterval>;

  constructor(options: PageWireRegistryOptions = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? WIRE_DEFAULT_TIMEOUT_MS;
    this.minTimeoutMs = options.minTimeoutMs ?? WIRE_MIN_TIMEOUT_MS;
    this.maxTimeoutMs = options.maxTimeoutMs ?? WIRE_MAX_TIMEOUT_MS;
    this.reconnectTtlMs = options.reconnectTtlMs ?? PAGE_RECONNECT_TTL_MS;
    this.agentPresenceTtlMs = options.agentPresenceTtlMs ?? AGENT_PRESENCE_TTL_MS;
    this.pairingCodeTtlMs = options.pairingCodeTtlMs ?? PAIRING_CODE_TTL_MS;
    this.sweepHandle = setInterval(() => {
      this.sweepExpiredPages();
      this.sweepAgentPresence();
      this.sweepExpiredCodes();
    }, Math.min(Math.max(Math.floor(this.reconnectTtlMs / 3), 10), 30_000));
    this.sweepHandle.unref?.();
  }

  dispose(): void {
    clearInterval(this.sweepHandle);
    for (const page of this.pages.values()) {
      for (const pending of page.pending.values()) clearTimeout(pending.timeoutHandle);
    }
    this.pages.clear();
    this.tokenHashToPageId.clear();
    this.expiredTokenHashes.clear();
    this.bindings.clear();
    this.bindingKeysByPageId.clear();
    this.agentSeenAt.clear();
    this.pairingCodes.clear();
    this.codeByPageId.clear();
  }

  createOrResumePage(input: {
    pageToken?: string;
    metadata?: PageMetadata;
  }): { pageId: string; pageToken: string; resumed: boolean } {
    const metadata = sanitizeMetadata(input.metadata);
    if (isValidPageToken(input.pageToken)) {
      const existing = this.resolvePageByToken(input.pageToken);
      if (existing) {
        existing.metadata = { ...existing.metadata, ...metadata };
        this.touch(existing);
        return { pageId: existing.pageId, pageToken: input.pageToken, resumed: true };
      }

      const retainedTokenHash = hashPageToken(input.pageToken);
      if (!this.expiredTokenHashes.has(retainedTokenHash)) {
        const recreated = this.registerPage(input.pageToken, retainedTokenHash, metadata);
        console.log(`♻️ [pagewire ${shortPageId(recreated.pageId)}] page recreated from retained token`);
        return { pageId: recreated.pageId, pageToken: input.pageToken, resumed: true };
      }
    }

    const pageToken = generatePageToken();
    const tokenHash = hashPageToken(pageToken);
    const pageId = derivePageIdFromToken(pageToken);
    this.registerPage(pageToken, tokenHash, metadata);
    console.log(`🆕 [pagewire ${shortPageId(pageId)}] page created`);
    return { pageId, pageToken, resumed: false };
  }

  resolvePageByToken(pageToken: string): PageRegistration | null {
    if (!isValidPageToken(pageToken)) return null;
    const pageId = this.tokenHashToPageId.get(hashPageToken(pageToken));
    if (!pageId) return null;
    return this.pages.get(pageId) ?? null;
  }

  getPage(pageId: string): PageRegistration | null {
    return this.pages.get(pageId) ?? null;
  }

  listPages(): PageSummary[] {
    return [...this.pages.values()]
      .map((page) => ({
        pageId: page.pageId,
        metadata: page.metadata,
        connected: page.connections.size > 0,
        connectionCount: page.connections.size,
        pendingCount: page.pending.size,
        createdAt: new Date(page.createdAt).toISOString(),
        lastSeenAt: new Date(page.lastSeenAt).toISOString(),
      }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  bindWithToken(pageToken: string, bindingKey: string, bizIds: string[]): BindResult {
    const page = this.resolvePageByToken(pageToken);
    if (!page) return { status: "unauthorized" };

    const previous = this.bindings.get(bindingKey);
    if (previous) this.removeBinding(previous);

    const binding: PageBinding = { bindingKey, pageId: page.pageId, bizIds: [...bizIds], source: "bound" };
    this.bindings.set(bindingKey, binding);
    const keys = this.bindingKeysByPageId.get(page.pageId) ?? new Set<string>();
    keys.add(bindingKey);
    this.bindingKeysByPageId.set(page.pageId, keys);
    this.touch(page);
    return { status: "bound", binding: { ...binding, bizIds: [...binding.bizIds] } };
  }

  unbindWithToken(pageToken: string, bindingKey: string): UnbindResult {
    const page = this.resolvePageByToken(pageToken);
    if (!page) return { status: "unauthorized" };
    const binding = this.bindings.get(bindingKey);
    if (!binding) return { status: "not_found" };
    if (binding.pageId !== page.pageId) return { status: "conflict" };
    this.removeBinding(binding);
    return { status: "unbound", binding: { ...binding, bizIds: [...binding.bizIds] } };
  }

  getBinding(bindingKey: string): PageBinding | null {
    const binding = this.bindings.get(bindingKey);
    return binding ? { ...binding, bizIds: [...binding.bizIds] } : null;
  }

  resolveBoundPage(bindingKey: string): { binding: PageBinding; connected: boolean } | null {
    const binding = this.bindings.get(bindingKey);
    if (!binding) return null;
    const page = this.pages.get(binding.pageId);
    if (!page) {
      this.removeBinding(binding);
      return null;
    }
    return {
      binding: { ...binding, bizIds: [...binding.bizIds] },
      connected: page.connections.size > 0,
    };
  }

  /**
   * Paired mode: the user clicked "connect" on their own page; issue a short-lived,
   * single-use code the agent will read back via claim. A page keeps at most one live
   * code — re-requesting extends the current one instead of accumulating codes.
   */
  issuePairingCode(pageToken: string): PairingCodeResult {
    const page = this.resolvePageByToken(pageToken);
    if (!page) return { status: "unauthorized" };

    const existingCode = this.codeByPageId.get(page.pageId);
    if (existingCode) {
      const entry = this.pairingCodes.get(existingCode);
      if (entry && entry.expiresAt > Date.now()) {
        entry.expiresAt = Date.now() + this.pairingCodeTtlMs;
        this.touch(page);
        return { status: "issued", code: existingCode, expiresAt: new Date(entry.expiresAt).toISOString() };
      }
      this.dropCode(existingCode);
    }

    const code = this.generateUniqueCode();
    const expiresAt = Date.now() + this.pairingCodeTtlMs;
    this.pairingCodes.set(code, { pageId: page.pageId, expiresAt });
    this.codeByPageId.set(page.pageId, code);
    this.touch(page);
    return { status: "issued", code, expiresAt: new Date(expiresAt).toISOString() };
  }

  /**
   * Paired mode: the agent submits the user-conveyed code. On success the code is
   * consumed (single-use) and sessionKey (the MCP session id) is bound to the page,
   * reusing the same binding machinery as bound mode.
   */
  claimWithCode(sessionKey: string, code: string): ClaimResult {
    const entry = this.pairingCodes.get(code);
    if (!entry || entry.expiresAt <= Date.now()) {
      if (entry) this.dropCode(code);
      return { status: "invalid_code" };
    }
    const page = this.pages.get(entry.pageId);
    if (!page) {
      this.dropCode(code);
      return { status: "invalid_code" };
    }
    this.dropCode(code);

    const previous = this.bindings.get(sessionKey);
    if (previous) this.removeBinding(previous);
    const binding: PageBinding = { bindingKey: sessionKey, pageId: page.pageId, bizIds: [], source: "paired" };
    this.bindings.set(sessionKey, binding);
    const keys = this.bindingKeysByPageId.get(page.pageId) ?? new Set<string>();
    keys.add(sessionKey);
    this.bindingKeysByPageId.set(page.pageId, keys);
    this.touch(page);
    console.log(`🔗 [pagewire ${shortPageId(page.pageId)}] paired to session (last-writer-wins)`);
    // Close the feedback loop: let the page know an agent is now paired to it.
    this.broadcastEvent(page.pageId, "paired", { attached: true });
    return { status: "claimed", binding: { ...binding, bizIds: [] } };
  }

  /** Whether at least one paired-mode binding currently points at this page. */
  isPagePaired(pageId: string): boolean {
    const keys = this.bindingKeysByPageId.get(pageId);
    if (!keys) return false;
    for (const key of keys) {
      if (this.bindings.get(key)?.source === "paired") return true;
    }
    return false;
  }

  /**
   * Paired mode: the user proactively disconnects the agent from their page.
   * Removes only paired bindings for this page (bound-mode host bindings untouched),
   * authenticated by the page's own pageToken.
   */
  unpairPage(pageToken: string): { status: "ok"; removed: number } | { status: "unauthorized" } {
    const page = this.resolvePageByToken(pageToken);
    if (!page) return { status: "unauthorized" };
    const keys = this.bindingKeysByPageId.get(page.pageId);
    if (!keys) return { status: "ok", removed: 0 };
    const pairedBindings = [...keys]
      .map((key) => this.bindings.get(key))
      .filter((binding): binding is PageBinding => binding?.source === "paired");
    for (const binding of pairedBindings) this.removeBinding(binding);
    this.touch(page);
    if (pairedBindings.length > 0) {
      console.log(`🔌 [pagewire ${shortPageId(page.pageId)}] unpaired ${pairedBindings.length} session(s)`);
    }
    return { status: "ok", removed: pairedBindings.length };
  }

  markAgentSeen(pageId?: string): void {
    if (pageId) {
      this.agentSeenAt.set(pageId, Date.now());
      this.broadcastEvent(pageId, "agent", { attached: true });
      return;
    }
    const now = Date.now();
    for (const id of this.pages.keys()) {
      this.agentSeenAt.set(id, now);
      this.broadcastEvent(id, "agent", { attached: true });
    }
  }

  isAgentAttached(pageId: string): boolean {
    const seenAt = this.agentSeenAt.get(pageId);
    return seenAt !== undefined && Date.now() - seenAt <= this.agentPresenceTtlMs;
  }

  attach(pageId: string, connection: Omit<WireConnection, "id">): string {
    const page = this.pages.get(pageId);
    if (!page) throw new Error(`unknown page ${pageId}`);
    const id = randomUUID();
    page.connections.set(id, { id, send: connection.send, sendEvent: connection.sendEvent });
    this.touch(page);
    console.log(`🔌 [pagewire ${shortPageId(pageId)}] browser attached (connections=${page.connections.size})`);
    return id;
  }

  detach(pageId: string, connectionId: string): void {
    const page = this.pages.get(pageId);
    if (!page) return;
    if (page.connections.delete(connectionId)) {
      console.log(
        `🔌 [pagewire ${shortPageId(pageId)}] browser detached (connections=${page.connections.size}, pending=${page.pending.size})`,
      );
    }
    this.markEmptyIfNeeded(page);
  }

  waitForResult(pageId: string, toolName: string, input: unknown, timeoutMs?: number, hooks?: WireConfirmHooks): Promise<WireCallResult> {
    const page = this.pages.get(pageId);
    if (!page || page.connections.size === 0) {
      return Promise.resolve({
        ok: false,
        error: `no browser connected for pageId=${pageId}; ask the user to open/reconnect the target page`,
      });
    }

    const effectiveTimeoutMs = Math.min(
      Math.max(timeoutMs ?? this.defaultTimeoutMs, this.minTimeoutMs),
      this.maxTimeoutMs,
    );
    const requestId = `wire_${randomUUID()}`;
    const createdAt = new Date();
    const request: WireToolRequest = {
      requestId,
      toolName,
      input,
      createdAt: createdAt.toISOString(),
    };

    return new Promise<WireCallResult>((resolve) => {
      const expire = () => {
        const pending = page.pending.get(requestId);
        if (!pending) return;
        page.pending.delete(requestId);
        const waited = Date.now() - createdAt.getTime();
        console.warn(
          `⏰ [pagewire ${shortPageId(pageId)}] ${toolName} timed out after ${waited}ms (requestId=${requestId})`,
        );
        pending.resolve({ ok: false, error: `browser did not respond within ${waited}ms; if this was a write, its outcome is unknown — read back before retrying` });
        this.markEmptyIfNeeded(page);
      };
      const timeoutHandle = setTimeout(expire, effectiveTimeoutMs);

      page.pending.set(requestId, {
        requestId,
        targetPageId: pageId,
        toolName,
        input,
        createdAt,
        resolve,
        timeoutHandle,
        expire,
        ...(hooks ? { hooks } : {}),
      });
      this.touch(page);
      console.log(
        `📤 [pagewire ${shortPageId(pageId)}] ${toolName} → browser (requestId=${requestId}, connections=${page.connections.size})`,
      );
      this.broadcast(page, request);
    });
  }

  /**
   * 页面要为一次在途调用做写操作审批。只认拥有这次调用的页面（pageToken）。
   * 审批期间延长这次调用的超时；via 'agent' 时等智能体侧的审批结果。
   */
  async confirmWithToken(pageToken: string, requestId: string, spec: ConfirmSpec, via: ConfirmVia): Promise<ConfirmWithTokenResult> {
    const page = this.resolvePageByToken(pageToken);
    if (!page) return { status: "unauthorized" };
    const pending = page.pending.get(requestId);
    if (!pending) {
      for (const other of this.pages.values()) if (other.pageId !== page.pageId && other.pending.has(requestId)) return { status: "forbidden" };
      return { status: "not_found" };
    }
    clearTimeout(pending.timeoutHandle);
    pending.timeoutHandle = setTimeout(pending.expire, WIRE_CONFIRM_HOLD_MS);
    this.touch(page);
    console.log(`🛂 [pagewire ${shortPageId(page.pageId)}] confirm via ${via}: ${spec.title} (requestId=${requestId})`);
    if (via === "page") {
      try { pending.hooks?.awaitingPage?.(spec); } catch { /* 通知失败不影响审批 */ }
      return { status: "ok" };
    }
    if (!pending.hooks?.confirm) return { status: "ok", outcome: "unavailable" };
    try {
      return { status: "ok", outcome: await pending.hooks.confirm(spec) };
    } catch {
      return { status: "ok", outcome: "unavailable" };
    }
  }

  /**
   * Accept a browser result only when the authenticated page owns the pending request.
   * Returns: accepted | not_found | forbidden
   */
  respondWithToken(
    pageToken: string,
    requestId: string,
    result: WireCallResult,
  ): "accepted" | "not_found" | "forbidden" | "unauthorized" {
    const page = this.resolvePageByToken(pageToken);
    if (!page) return "unauthorized";

    const pending = page.pending.get(requestId);
    if (!pending) {
      // Another page may own this requestId; reject cross-page response explicitly when found.
      for (const other of this.pages.values()) {
        if (other.pageId === page.pageId) continue;
        if (other.pending.has(requestId)) return "forbidden";
      }
      return "not_found";
    }
    if (pending.targetPageId !== page.pageId) return "forbidden";

    page.pending.delete(requestId);
    clearTimeout(pending.timeoutHandle);
    pending.resolve(result);
    this.touch(page);
    console.log(
      `📥 [pagewire ${shortPageId(page.pageId)}] ${pending.toolName} resolved ok=${result.ok} (requestId=${requestId}, waitedMs=${Date.now() - pending.createdAt.getTime()})`,
    );
    this.markEmptyIfNeeded(page);
    return "accepted";
  }

  listPendingForToken(pageToken: string): WireToolRequest[] | null {
    const page = this.resolvePageByToken(pageToken);
    if (!page) return null;
    this.touch(page);
    return Array.from(page.pending.values()).map((pending) => ({
      requestId: pending.requestId,
      toolName: pending.toolName,
      input: pending.input,
      createdAt: pending.createdAt.toISOString(),
    }));
  }

  stats(): { pages: number; connections: number; pending: number } {
    let connections = 0;
    let pending = 0;
    for (const page of this.pages.values()) {
      connections += page.connections.size;
      pending += page.pending.size;
    }
    return { pages: this.pages.size, connections, pending };
  }

  private registerPage(pageToken: string, tokenHash: string, metadata: PageMetadata): PageRegistration {
    const pageId = derivePageIdFromToken(pageToken);
    const now = Date.now();
    const page: PageRegistration = {
      pageId,
      tokenHash,
      metadata,
      connections: new Map(),
      pending: new Map(),
      createdAt: now,
      lastSeenAt: now,
      emptySince: now,
    };
    this.pages.set(pageId, page);
    this.tokenHashToPageId.set(tokenHash, pageId);
    return page;
  }

  /** Pick a code not currently live, so collisions among active codes are impossible. */
  private generateUniqueCode(): string {
    const max = 10 ** PAIRING_CODE_DIGITS;
    for (let i = 0; i < 50; i++) {
      const code = String(randomInt(0, max)).padStart(PAIRING_CODE_DIGITS, "0");
      if (!this.pairingCodes.has(code)) return code;
    }
    // Effectively unreachable while the live-code set is small; widen space as a fallback.
    return String(randomInt(0, max * 1000)).padStart(PAIRING_CODE_DIGITS + 3, "0");
  }

  private dropCode(code: string): void {
    const entry = this.pairingCodes.get(code);
    if (!entry) return;
    this.pairingCodes.delete(code);
    if (this.codeByPageId.get(entry.pageId) === code) this.codeByPageId.delete(entry.pageId);
  }

  private dropCodeForPage(pageId: string): void {
    const code = this.codeByPageId.get(pageId);
    if (code) this.pairingCodes.delete(code);
    this.codeByPageId.delete(pageId);
  }

  private sweepExpiredCodes(): void {
    const now = Date.now();
    for (const [code, entry] of this.pairingCodes) {
      if (entry.expiresAt <= now) this.dropCode(code);
    }
  }

  private removeBinding(binding: PageBinding): void {
    this.bindings.delete(binding.bindingKey);
    const keys = this.bindingKeysByPageId.get(binding.pageId);
    if (keys) {
      keys.delete(binding.bindingKey);
      if (keys.size === 0) this.bindingKeysByPageId.delete(binding.pageId);
    }
    // Dropping a paired binding may flip the page's paired status; notify it.
    if (binding.source === "paired") {
      this.broadcastEvent(binding.pageId, "paired", { attached: this.isPagePaired(binding.pageId) });
    }
  }

  private removeBindingsForPage(pageId: string): void {
    const keys = this.bindingKeysByPageId.get(pageId);
    if (!keys) return;
    for (const key of keys) this.bindings.delete(key);
    this.bindingKeysByPageId.delete(pageId);
  }

  private touch(page: PageRegistration): void {
    page.lastSeenAt = Date.now();
    if (page.connections.size > 0 || page.pending.size > 0) {
      page.emptySince = null;
    }
  }

  private markEmptyIfNeeded(page: PageRegistration): void {
    if (page.connections.size === 0 && page.pending.size === 0) {
      page.emptySince = Date.now();
    }
  }

  private sweepExpiredPages(): void {
    const now = Date.now();
    for (const page of [...this.pages.values()]) {
      if (page.connections.size > 0 || page.pending.size > 0) continue;
      const emptySince = page.emptySince ?? page.lastSeenAt;
      if (now - emptySince <= this.reconnectTtlMs) continue;
      this.pages.delete(page.pageId);
      this.tokenHashToPageId.delete(page.tokenHash);
      this.expiredTokenHashes.add(page.tokenHash);
      this.removeBindingsForPage(page.pageId);
      this.dropCodeForPage(page.pageId);
      this.agentSeenAt.delete(page.pageId);
      console.log(`🧹 [pagewire ${shortPageId(page.pageId)}] page expired after reconnect TTL`);
    }
  }

  private sweepAgentPresence(): void {
    const now = Date.now();
    for (const [pageId, seenAt] of this.agentSeenAt) {
      if (now - seenAt > this.agentPresenceTtlMs) {
        this.agentSeenAt.delete(pageId);
        this.broadcastEvent(pageId, "agent", { attached: false });
      }
    }
  }

  private broadcast(page: PageRegistration, request: WireToolRequest): void {
    for (const connection of [...page.connections.values()]) {
      try {
        connection.send(request);
      } catch (error) {
        console.warn(
          `⚠️ [pagewire ${shortPageId(page.pageId)}] drop dead connection ${connection.id}:`,
          error instanceof Error ? error.message : error,
        );
        page.connections.delete(connection.id);
      }
    }
    this.markEmptyIfNeeded(page);
  }

  private broadcastEvent(pageId: string, event: string, data: unknown): void {
    const page = this.pages.get(pageId);
    if (!page) return;
    for (const connection of [...page.connections.values()]) {
      try {
        connection.sendEvent?.(event, data);
      } catch (error) {
        console.warn(
          `⚠️ [pagewire ${shortPageId(pageId)}] drop dead connection ${connection.id}:`,
          error instanceof Error ? error.message : error,
        );
        page.connections.delete(connection.id);
      }
    }
    this.markEmptyIfNeeded(page);
  }
}

function sanitizeMetadata(metadata: PageMetadata | undefined): PageMetadata {
  if (!metadata) return {};
  const next: PageMetadata = {};
  for (const key of ["bizId", "pageKind", "displayName"] as const) {
    const value = metadata[key];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    next[key] = trimmed.slice(0, METADATA_MAX_LEN);
  }
  return next;
}
