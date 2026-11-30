/**
 * PageWire connector:
 * 1) POST /wire/pages to create/resume a page and receive pageId + pageToken
 * 2) GET /wire/events with Authorization: PageToken <token>
 * 3) execute skills and POST /wire/results/:requestId with the same token
 */
import { CONFIRM_TIMEOUT_MS, skillsExecutor, type ConfirmOutcome, type ConfirmSpec } from "@kinka/mindwire/core";
import { showPageConfirm } from "./confirm-ui.js";
import { clearPageToken, defaultPageTokenStorageKey, loadPageToken, savePageToken } from "./storage.js";
import type {
  DomainDefinition,
  PageWireBindingOptions,
  PageWireBindingResult,
  PageWireContentBlock,
  PageWireDesiredBinding,
  PageWireExecutor,
  PageWireExecutorContext,
  PageWireInvokeResult,
  PageWireJsonSchema,
  PageWireJsonValue,
  PageWireListToolsResult,
  PageWireManagedBindingState,
  PageWireOptions,
  PageWirePairingCode,
  PageWireState,
  PageWireToolDefinition,
  PageWireUnbindingResult,
  SkillDefinition,
  WireToolRequest,
} from "./types.js";

const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 15_000;

export type PageWire = {
  connect: () => Promise<void>;
  disconnect: () => void;
  state: () => PageWireState;
  agentAttached: () => boolean;
  /** Public page routing handle. Null before the first successful page create/resume. */
  pageId: () => string | null;
  /** Bind a stable host key (for example a conversation sessionId) to this page. */
  bind: (bindingKey: string, options?: PageWireBindingOptions) => Promise<PageWireBindingResult>;
  /** Remove a binding only when it still points to this authenticated page. */
  unbind: (bindingKey: string) => Promise<PageWireUnbindingResult>;
  /**
   * Set the single binding the SDK should maintain across first connect and
   * reconnects. Passing null stops maintenance without deleting a server binding.
   */
  setBinding: (binding: PageWireDesiredBinding | null) => void;
  /** Current observable state of the SDK-managed binding. */
  bindingState: () => PageWireManagedBindingState;
  /** Wait until the currently desired managed binding is applied. */
  whenBound: () => Promise<PageWireBindingResult>;
  /**
   * Paired mode: request a short-lived pairing code to display to the user, who reads
   * it back to the agent. Call this from a user gesture ("connect agent"), not on load.
   * Ensures the connection is live so the "paired" feedback event can arrive.
   */
  createPairingCode: () => Promise<PageWirePairingCode>;
  /** Whether an agent is currently paired to this page (server-truth, via SSE). */
  paired: () => boolean;
  /** Subscribe to paired-state changes; returns an unsubscribe function. */
  onPaired: (listener: (paired: boolean) => void) => () => void;
  /** Paired mode: proactively disconnect all agents paired to this page. */
  unpair: () => Promise<{ removed: number }>;
};

/**
 * Skills 模式：和 MindWire 同一个执行器（一个技能一个工具、action 做 enum、参数说明、outcome）。
 * 外面补上 bizId / href / mode，供远端智能体看清是哪个页面。
 */
function createSkillsExecutor(skills: SkillDefinition[], bizId: string, domains: DomainDefinition[]): PageWireExecutor {
  const core = skillsExecutor(skills, domains);
  return {
    async listTools(request, context) {
      const href = typeof location !== "undefined" ? location.href : undefined;
      return { bizId, href, mode: "skills", ...(request.domain ? { domain: request.domain } : {}), ...(await core.listTools(request, context)) };
    },
    invoke: (request, context) => core.invoke(request, context),
  };
}

/** 审批之外，一次中继调用在页面上最多跑多久（中继侧默认 60s 超时，审批期间会延长）。 */
const RELAY_CALL_TIMEOUT_MS = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeJsonValue(value: unknown): PageWireJsonValue | undefined {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    const normalized: PageWireJsonValue[] = [];
    for (const item of value) {
      const next = normalizeJsonValue(item);
      if (next === undefined) return undefined;
      normalized.push(next);
    }
    return normalized;
  }
  if (!isRecord(value)) return undefined;
  const normalized: PageWireJsonSchema = {};
  for (const [key, item] of Object.entries(value)) {
    const next = normalizeJsonValue(item);
    if (next === undefined) return undefined;
    normalized[key] = next;
  }
  return normalized;
}

function normalizeJsonSchema(value: unknown): PageWireJsonSchema | undefined {
  if (!isRecord(value)) return undefined;
  const normalized: PageWireJsonSchema = {};
  for (const [key, item] of Object.entries(value)) {
    const next = normalizeJsonValue(item);
    if (next === undefined) return undefined;
    normalized[key] = next;
  }
  return normalized;
}

function normalizeToolDefinition(value: unknown): PageWireToolDefinition {
  if (!isRecord(value) || typeof value.name !== "string" || !value.name.trim()) {
    throw new Error("listTools returned a tool without a non-empty name");
  }
  if (typeof value.description !== "string" || !value.description.trim()) {
    throw new Error(`tool "${value.name}" is missing a non-empty description`);
  }
  const inputSchema = value.inputSchema === undefined ? undefined : normalizeJsonSchema(value.inputSchema);
  if (value.inputSchema !== undefined && !inputSchema) throw new Error(`tool "${value.name}" has an invalid inputSchema`);
  const annotations = value.annotations;
  if (annotations !== undefined && !isRecord(annotations)) throw new Error(`tool "${value.name}" has invalid annotations`);
  if (isRecord(annotations)) {
    for (const key of ["readOnlyHint", "untrustedContentHint"]) {
      if (annotations[key] !== undefined && typeof annotations[key] !== "boolean") {
        throw new Error(`tool "${value.name}" annotation ${key} must be boolean`);
      }
    }
  }
  return {
    name: value.name.trim(),
    ...(typeof value.title === "string" && value.title ? { title: value.title } : {}),
    description: value.description.trim(),
    ...(inputSchema ? { inputSchema } : {}),
    ...(isRecord(annotations) ? { annotations: {
      ...(typeof annotations.readOnlyHint === "boolean" ? { readOnlyHint: annotations.readOnlyHint } : {}),
      ...(typeof annotations.untrustedContentHint === "boolean" ? { untrustedContentHint: annotations.untrustedContentHint } : {}),
    } } : {}),
  };
}

function normalizeListToolsResult(value: unknown): PageWireListToolsResult {
  if (!isRecord(value) || !Array.isArray(value.tools)) throw new Error("listTools must return { tools: [...] }");
  const tools = value.tools.map(normalizeToolDefinition);
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`listTools returned duplicate tool name "${tool.name}"`);
    names.add(tool.name);
  }
  return { ...value, tools };
}

function normalizeContent(value: unknown): PageWireContentBlock[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("invoke content must be an array");
  return value.map((item): PageWireContentBlock => {
    if (!isRecord(item)) throw new Error("invoke content contains an invalid block");
    if (item.type === "text" && typeof item.text === "string") return { type: "text", text: item.text };
    if (item.type === "image" && typeof item.data === "string" && item.data && typeof item.mimeType === "string" && item.mimeType) {
      return { type: "image", data: item.data, mimeType: item.mimeType };
    }
    throw new Error("invoke content contains an unsupported or malformed block");
  });
}

function normalizeInvokeResult(value: unknown): PageWireInvokeResult {
  if (!isRecord(value)) throw new Error("invoke must return an object with data and/or content");
  const content = normalizeContent(value.content);
  return {
    ...(value.data !== undefined ? { data: value.data } : {}),
    ...(content ? { content } : {}),
    ...(value.data === undefined && content === undefined ? { data: null } : {}),
  };
}

export function createPageWire(options: PageWireOptions): PageWire {
  const serverUrl = options.serverUrl.replace(/\/+$/, "");
  const storageKey = options.pageTokenStorageKey ?? defaultPageTokenStorageKey(serverUrl);

  if (options.executor && options.skills) {
    throw new Error("PageWire options.executor and options.skills are mutually exclusive");
  }
  let executor: PageWireExecutor;
  if (options.executor) {
    executor = options.executor;
  } else {
    const skills = options.skills ?? [];
    const domains = options.domains ?? [];
    executor = createSkillsExecutor(skills, options.bizId ?? "page", domains);
  }

  let state: PageWireState = "idle";
  let agentIsAttached = false;
  let pairedState = false;
  let abortController: AbortController | null = null;
  let stopped = false;
  let currentPageId: string | null = null;
  let currentPageToken: string | null = loadPageToken(storageKey);
  const inFlightRequestIds = new Set<string>();
  const pairedListeners = new Set<(paired: boolean) => void>();
  let pairingCodeExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  let desiredBinding: PageWireDesiredBinding | null = null;
  let managedBindingState: PageWireManagedBindingState = {
    status: "idle",
    desired: null,
    applied: null,
    error: null,
  };
  let bindingRevision = 0;
  let appliedBindingRevision = -1;
  let bindingInFlightRevision: number | null = null;
  let bindingPermanentError = false;
  let bindingQueue: Promise<void> = Promise.resolve();
  let bindingRetryAttempt = 0;
  let bindingRetryTimer: ReturnType<typeof setTimeout> | null = null;
  const bindingWaiters = new Set<{
    revision: number;
    resolve: (result: PageWireBindingResult) => void;
    reject: (error: Error) => void;
  }>();

  const cloneDesiredBinding = (binding: PageWireDesiredBinding | null): PageWireDesiredBinding | null =>
    binding ? { bindingKey: binding.bindingKey, bizIds: binding.bizIds ? [...binding.bizIds] : undefined } : null;

  const setManagedBindingState = (next: PageWireManagedBindingState) => {
    managedBindingState = {
      status: next.status,
      desired: cloneDesiredBinding(next.desired),
      applied: next.applied ? { ...next.applied } : null,
      error: next.error,
    };
    options.onBindingChange?.({
      ...managedBindingState,
      desired: cloneDesiredBinding(managedBindingState.desired),
      applied: managedBindingState.applied ? { ...managedBindingState.applied } : null,
    });
  };

  const clearBindingRetry = () => {
    if (bindingRetryTimer) clearTimeout(bindingRetryTimer);
    bindingRetryTimer = null;
  };

  const setState = (next: PageWireState) => {
    if (state === next) return;
    state = next;
    options.onStateChange?.(next);
    if (next !== "online") {
      setAgentAttached(false);
      clearBindingRetry();
      if (desiredBinding && managedBindingState.status !== "pending") {
        setManagedBindingState({ status: "pending", desired: desiredBinding, applied: null, error: null });
      }
    }
  };

  const setAgentAttached = (next: boolean) => {
    if (agentIsAttached === next) return;
    agentIsAttached = next;
    options.onAgentChange?.(next);
  };

  // paired is server-truth (persistent binding), reconciled by ready/paired SSE events.
  // Unlike agent presence, it is not reset on going offline; reconnect's ready re-syncs it.
  const setPaired = (next: boolean) => {
    if (pairedState === next) return;
    pairedState = next;
    options.onPairedChange?.(next);
    for (const listener of [...pairedListeners]) {
      try {
        listener(next);
      } catch {
        // a listener throwing must not break others or the event loop
      }
    }
  };

  const pageAuthHeaders = (): HeadersInit => {
    if (!currentPageToken) throw new Error("pageToken is not available");
    return { Authorization: `PageToken ${currentPageToken}` };
  };

  const ensurePage = async (): Promise<{ pageId: string; pageToken: string }> => {
    const response = await fetch(`${serverUrl}/wire/pages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pageToken: currentPageToken ?? undefined,
        metadata: {
          bizId: options.bizId,
          pageKind: options.pageKind,
          displayName: options.displayName,
        },
      }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`page create/resume failed: ${response.status} ${body.slice(0, 200)}`);
    }
    const payload = (await response.json()) as {
      pageId?: string;
      pageToken?: string;
      resumed?: boolean;
    };
    if (!payload.pageId || !payload.pageToken) {
      throw new Error("page create/resume response missing pageId/pageToken");
    }
    currentPageId = payload.pageId;
    currentPageToken = payload.pageToken;
    savePageToken(storageKey, payload.pageToken);
    return { pageId: payload.pageId, pageToken: payload.pageToken };
  };

  const parseErrorBody = async (response: Response): Promise<string> => {
    const text = await response.text().catch(() => "");
    if (!text) return "";
    try {
      const payload = JSON.parse(text) as { error?: unknown };
      return typeof payload.error === "string" ? payload.error : text.slice(0, 200);
    } catch {
      return text.slice(0, 200);
    }
  };

  const normalizeBindingKey = (bindingKey: string): string => {
    const normalized = bindingKey.trim();
    if (!normalized) throw new Error("PageWire bindingKey must not be empty");
    return normalized;
  };

  const normalizeBizIds = (bizIds: string[] | undefined): string[] | undefined => {
    if (!bizIds) return undefined;
    const normalized = [...new Set(bizIds.map((value) => value.trim()).filter(Boolean))];
    return normalized.length > 0 ? normalized : undefined;
  };

  const bind = async (
    bindingKey: string,
    bindingOptions: PageWireBindingOptions = {},
  ): Promise<PageWireBindingResult> => {
    await ensurePage();
    const normalizedKey = normalizeBindingKey(bindingKey);
    const response = await fetch(`${serverUrl}/wire/bindings/${encodeURIComponent(normalizedKey)}`, {
      method: "PUT",
      headers: { ...pageAuthHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ bizIds: normalizeBizIds(bindingOptions.bizIds) }),
    });
    if (!response.ok) {
      const detail = await parseErrorBody(response);
      throw new Error(`PageWire bind failed for "${normalizedKey}": ${response.status}${detail ? ` ${detail}` : ""}`);
    }
    const payload = (await response.json()) as Partial<PageWireBindingResult>;
    if (payload.bound !== true || payload.bindingKey !== normalizedKey || typeof payload.pageId !== "string") {
      throw new Error("PageWire bind response is invalid");
    }
    return { bindingKey: payload.bindingKey, pageId: payload.pageId, bound: true };
  };

  const unbind = async (bindingKey: string): Promise<PageWireUnbindingResult> => {
    await ensurePage();
    const normalizedKey = normalizeBindingKey(bindingKey);
    const response = await fetch(`${serverUrl}/wire/bindings/${encodeURIComponent(normalizedKey)}`, {
      method: "DELETE",
      headers: pageAuthHeaders(),
    });
    if (!response.ok) {
      const detail = await parseErrorBody(response);
      throw new Error(`PageWire unbind failed for "${normalizedKey}": ${response.status}${detail ? ` ${detail}` : ""}`);
    }
    const payload = (await response.json()) as Partial<PageWireUnbindingResult>;
    if (payload.unbound !== true || payload.bindingKey !== normalizedKey || typeof payload.pageId !== "string") {
      throw new Error("PageWire unbind response is invalid");
    }
    return { bindingKey: payload.bindingKey, pageId: payload.pageId, unbound: true };
  };

  const normalizeDesiredBinding = (binding: PageWireDesiredBinding): PageWireDesiredBinding => ({
    bindingKey: normalizeBindingKey(binding.bindingKey),
    bizIds: normalizeBizIds(binding.bizIds),
  });

  const sameDesiredBinding = (
    left: PageWireDesiredBinding | null,
    right: PageWireDesiredBinding | null,
  ): boolean => {
    if (!left || !right) return left === right;
    if (left.bindingKey !== right.bindingKey) return false;
    const leftBizIds = left.bizIds ?? [];
    const rightBizIds = right.bizIds ?? [];
    return leftBizIds.length === rightBizIds.length && leftBizIds.every((value, index) => value === rightBizIds[index]);
  };

  const rejectObsoleteBindingWaiters = (currentRevision: number) => {
    for (const waiter of [...bindingWaiters]) {
      if (waiter.revision === currentRevision) continue;
      bindingWaiters.delete(waiter);
      waiter.reject(new Error("PageWire desired binding changed before it was applied"));
    }
  };

  const settleBindingWaiters = (
    revision: number,
    result: PageWireBindingResult | null,
    error: Error | null,
  ) => {
    for (const waiter of [...bindingWaiters]) {
      if (waiter.revision !== revision) continue;
      bindingWaiters.delete(waiter);
      if (result) waiter.resolve(result);
      else waiter.reject(error ?? new Error("PageWire managed binding failed"));
    }
  };

  const isPermanentBindingError = (error: Error): boolean => /:\s4\d\d(?:\s|$)/.test(error.message);

  const reconcileManagedBinding = (): Promise<void> => {
    const target = desiredBinding;
    const revision = bindingRevision;
    if (!target || state !== "online") return bindingQueue;
    if (bindingInFlightRevision === revision) return bindingQueue;

    clearBindingRetry();
    bindingInFlightRevision = revision;
    bindingPermanentError = false;
    setManagedBindingState({ status: "pending", desired: target, applied: null, error: null });

    const task = bindingQueue.catch(() => undefined).then(async () => {
      if (revision !== bindingRevision || !sameDesiredBinding(target, desiredBinding) || state !== "online") return;
      try {
        const result = await bind(target.bindingKey, { bizIds: target.bizIds });
        if (revision !== bindingRevision || !sameDesiredBinding(target, desiredBinding)) return;
        bindingRetryAttempt = 0;
        appliedBindingRevision = revision;
        setManagedBindingState({ status: "bound", desired: target, applied: result, error: null });
        settleBindingWaiters(revision, result, null);
      } catch (cause) {
        if (revision !== bindingRevision || !sameDesiredBinding(target, desiredBinding)) return;
        const error = cause instanceof Error ? cause : new Error(String(cause));
        setManagedBindingState({ status: "error", desired: target, applied: null, error: error.message });
        if (isPermanentBindingError(error)) {
          bindingPermanentError = true;
          settleBindingWaiters(revision, null, error);
          return;
        }
        const delay = Math.min(RECONNECT_BASE_DELAY_MS * 2 ** bindingRetryAttempt, RECONNECT_MAX_DELAY_MS);
        bindingRetryAttempt += 1;
        bindingRetryTimer = setTimeout(() => {
          bindingRetryTimer = null;
          if (revision === bindingRevision && state === "online") void reconcileManagedBinding();
        }, delay);
      } finally {
        if (bindingInFlightRevision === revision) bindingInFlightRevision = null;
      }
    });

    bindingQueue = task.catch(() => undefined);
    return task;
  };

  const setBinding = (binding: PageWireDesiredBinding | null): void => {
    const normalized = binding ? normalizeDesiredBinding(binding) : null;
    if (sameDesiredBinding(desiredBinding, normalized) && managedBindingState.status !== "error") return;

    desiredBinding = normalized;
    bindingRevision += 1;
    appliedBindingRevision = -1;
    bindingInFlightRevision = null;
    bindingPermanentError = false;
    bindingRetryAttempt = 0;
    clearBindingRetry();
    rejectObsoleteBindingWaiters(bindingRevision);

    if (!desiredBinding) {
      setManagedBindingState({ status: "idle", desired: null, applied: null, error: null });
      return;
    }

    setManagedBindingState({ status: "pending", desired: desiredBinding, applied: null, error: null });
    if (state === "online") void reconcileManagedBinding();
  };

  const bindingState = (): PageWireManagedBindingState => ({
    ...managedBindingState,
    desired: cloneDesiredBinding(managedBindingState.desired),
    applied: managedBindingState.applied ? { ...managedBindingState.applied } : null,
  });

  const whenBound = (): Promise<PageWireBindingResult> => {
    if (!desiredBinding) return Promise.reject(new Error("PageWire has no desired managed binding"));
    if (managedBindingState.status === "bound" && managedBindingState.applied && appliedBindingRevision === bindingRevision) {
      return Promise.resolve({ ...managedBindingState.applied });
    }
    if (managedBindingState.status === "error" && bindingPermanentError && managedBindingState.error) {
      return Promise.reject(new Error(managedBindingState.error));
    }
    const revision = bindingRevision;
    return new Promise<PageWireBindingResult>((resolve, reject) => {
      bindingWaiters.add({ revision, resolve, reject });
      if (state === "online") void reconcileManagedBinding();
    });
  };

  const armPairingCodeExpiry = (expiresAt: string) => {
    if (pairingCodeExpiryTimer) clearTimeout(pairingCodeExpiryTimer);
    pairingCodeExpiryTimer = null;
    if (!options.onPairingCodeExpired) return;
    const delay = new Date(expiresAt).getTime() - Date.now();
    if (Number.isNaN(delay)) return;
    pairingCodeExpiryTimer = setTimeout(() => {
      pairingCodeExpiryTimer = null;
      options.onPairingCodeExpired?.();
    }, Math.max(0, delay));
  };

  const createPairingCode = async (): Promise<PageWirePairingCode> => {
    await ensurePage();
    // Ensure the SSE stream is running so the "paired" feedback event can arrive.
    if (!abortController) void connect();
    const response = await fetch(`${serverUrl}/wire/pairing-code`, {
      method: "POST",
      headers: pageAuthHeaders(),
    });
    if (!response.ok) {
      const detail = await parseErrorBody(response);
      throw new Error(`PageWire pairing-code failed: ${response.status}${detail ? ` ${detail}` : ""}`);
    }
    const payload = (await response.json()) as Partial<PageWirePairingCode>;
    if (typeof payload.code !== "string" || !payload.code || typeof payload.expiresAt !== "string") {
      throw new Error("PageWire pairing-code response is invalid");
    }
    armPairingCodeExpiry(payload.expiresAt);
    return { code: payload.code, expiresAt: payload.expiresAt };
  };

  const unpair = async (): Promise<{ removed: number }> => {
    await ensurePage();
    const response = await fetch(`${serverUrl}/wire/pairings`, {
      method: "DELETE",
      headers: pageAuthHeaders(),
    });
    if (!response.ok) {
      const detail = await parseErrorBody(response);
      throw new Error(`PageWire unpair failed: ${response.status}${detail ? ` ${detail}` : ""}`);
    }
    const payload = (await response.json()) as { removed?: number };
    // paired=false is also pushed via SSE; reconcile locally in case the stream is idle.
    setPaired(false);
    return { removed: typeof payload.removed === "number" ? payload.removed : 0 };
  };

  /**
   * 一次中继调用的执行上下文。写操作的审批按 options.approval 走；不管哪种，拒绝 / 超时 / 无法审批都不执行。
   * 进入审批前先告诉中继（/wire/confirm），中继把这次调用的超时延长到审批时限。
   */
  const contextFor = (requestId: string, tool: string, bizIds: string[]): PageWireExecutorContext => {
    const signal = AbortSignal.timeout(CONFIRM_TIMEOUT_MS + RELAY_CALL_TIMEOUT_MS);
    const notifyRelay = async (spec: ConfirmSpec, via: "page" | "agent"): Promise<ConfirmOutcome | null> => {
      try {
        const response = await fetch(`${serverUrl}/wire/confirm/${encodeURIComponent(requestId)}`, {
          method: "POST",
          headers: { ...pageAuthHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({ spec, via }),
          signal,
        });
        if (!response.ok) return via === "agent" ? "unavailable" : null;
        const body = (await response.json()) as { outcome?: ConfirmOutcome };
        return body.outcome ?? null;
      } catch {
        return via === "agent" ? "unavailable" : null;
      }
    };
    const approval = options.approval ?? "page";
    return {
      bizIds,
      signal,
      deadline: Date.now() + CONFIRM_TIMEOUT_MS + RELAY_CALL_TIMEOUT_MS,
      async confirm(spec) {
        if (approval === "deny") return "unavailable";
        if (approval === "agent") return (await notifyRelay(spec, "agent")) ?? "unavailable";
        if (typeof approval === "function") {
          void notifyRelay(spec, "page");
          try { return await approval(spec, { tool, bizIds }); } catch { return "unavailable"; }
        }
        await notifyRelay(spec, "page");
        return showPageConfirm(spec, { timeoutMs: CONFIRM_TIMEOUT_MS, signal, requester: "远端智能体" });
      },
    };
  };

  const postResult = async (
    requestId: string,
    payload: { ok: boolean; data?: unknown; content?: PageWireContentBlock[]; error?: string },
  ) => {
    try {
      const response = await fetch(`${serverUrl}/wire/results/${requestId}`, {
        method: "POST",
        headers: { ...pageAuthHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok && response.status !== 404) {
        console.warn(`[pagewire] result post failed: ${response.status}`);
      }
    } catch (error) {
      console.warn("[pagewire] result post failed:", error instanceof Error ? error.message : error);
    }
  };

  const handleRequest = async (request: WireToolRequest) => {
    if (inFlightRequestIds.has(request.requestId)) return;
    inFlightRequestIds.add(request.requestId);
    try {
      const input = isRecord(request.input) ? request.input : {};
      const bizIds = Array.isArray(input.bizIds)
        ? input.bizIds.filter((item): item is string => typeof item === "string")
        : [];
      if (request.toolName === "list_tools") {
        const domain = typeof input.domain === "string" && input.domain ? input.domain : undefined;
        const result = normalizeListToolsResult(await executor.listTools({ ...(domain ? { domain } : {}) }, contextFor(request.requestId, "list_tools", bizIds)));
        await postResult(request.requestId, { ok: true, data: result });
        return;
      }
      if (request.toolName === "invoke") {
        const tool = typeof input.tool === "string" ? input.tool.trim() : "";
        if (!tool) throw new Error('invoke input missing non-empty "tool"');
        const args = isRecord(input.args) ? input.args : {};
        const result = normalizeInvokeResult(await executor.invoke({ tool, args }, contextFor(request.requestId, tool, bizIds)));
        await postResult(request.requestId, { ok: true, ...result });
        return;
      }
      throw new Error(`unknown bridged tool "${request.toolName}" (expect list_tools / invoke)`);
    } catch (error) {
      await postResult(request.requestId, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      inFlightRequestIds.delete(request.requestId);
    }
  };

  const drainPending = async () => {
    try {
      const response = await fetch(`${serverUrl}/wire/pending`, { headers: pageAuthHeaders() });
      if (!response.ok) return;
      const { pending } = (await response.json()) as { pending: WireToolRequest[] };
      for (const request of pending) void handleRequest(request);
    } catch {
      // Non-fatal; SSE path remains primary.
    }
  };

  const runEventStream = async (signal: AbortSignal, onOnline: () => void): Promise<void> => {
    await ensurePage();
    const response = await fetch(`${serverUrl}/wire/events`, {
      headers: pageAuthHeaders(),
      signal,
    });
    if (response.status === 401) {
      // Token expired or unknown: clear and recreate on next loop.
      clearPageToken(storageKey);
      currentPageToken = null;
      currentPageId = null;
      const body = await response.text().catch(() => "");
      throw new Error(`unauthorized: ${body.slice(0, 200)}`);
    }
    if (!response.ok || !response.body) throw new Error(`SSE connect failed: ${response.status}`);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });

      let separatorIndex: number;
      while ((separatorIndex = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, separatorIndex);
        buffer = buffer.slice(separatorIndex + 2);
        const eventMatch = block.match(/^event: (.+)$/m);
        const dataMatch = block.match(/^data: (.+)$/m);
        if (!eventMatch || !dataMatch) continue;

        if (eventMatch[1] === "ready") {
          setState("online");
          const ready = JSON.parse(dataMatch[1]) as {
            pageId?: string;
            agent?: { attached?: boolean };
            paired?: { attached?: boolean };
          };
          if (typeof ready.pageId === "string") currentPageId = ready.pageId;
          setAgentAttached(ready.agent?.attached === true);
          setPaired(ready.paired?.attached === true);
          onOnline();
          void reconcileManagedBinding();
          void drainPending();
          continue;
        }
        if (eventMatch[1] === "agent") {
          const presence = JSON.parse(dataMatch[1]) as { attached?: boolean };
          setAgentAttached(presence.attached === true);
          continue;
        }
        if (eventMatch[1] === "paired") {
          const presence = JSON.parse(dataMatch[1]) as { attached?: boolean };
          setPaired(presence.attached === true);
          continue;
        }
        if (eventMatch[1] === "tool_request") {
          setAgentAttached(true);
          void handleRequest(JSON.parse(dataMatch[1]) as WireToolRequest);
        }
      }
    }
  };

  const connect = (): Promise<void> => {
    if (abortController) return Promise.resolve();
    stopped = false;
    abortController = new AbortController();
    const { signal } = abortController;

    return new Promise<void>((resolveFirstOnline) => {
      let firstOnlineResolved = false;
      const markOnline = () => {
        if (!firstOnlineResolved) {
          firstOnlineResolved = true;
          resolveFirstOnline();
        }
      };

      void (async () => {
        let attempt = 0;
        while (!stopped) {
          setState("connecting");
          try {
            await runEventStream(signal, () => {
              attempt = 0;
              markOnline();
            });
          } catch (error) {
            if (!stopped) {
              console.warn("[pagewire] connection error:", error instanceof Error ? error.message : error);
            }
          }
          if (stopped) break;
          setState("offline");
          const delay = Math.min(RECONNECT_BASE_DELAY_MS * 2 ** attempt, RECONNECT_MAX_DELAY_MS);
          attempt += 1;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
        setState("idle");
        markOnline();
      })();
    });
  };

  const disconnect = () => {
    stopped = true;
    abortController?.abort();
    abortController = null;
    if (pairingCodeExpiryTimer) clearTimeout(pairingCodeExpiryTimer);
    pairingCodeExpiryTimer = null;
    clearBindingRetry();
  };

  if (options.binding) setBinding(options.binding);

  return {
    connect,
    disconnect,
    state: () => state,
    agentAttached: () => agentIsAttached,
    pageId: () => currentPageId,
    bind,
    unbind,
    setBinding,
    bindingState,
    whenBound,
    createPairingCode,
    paired: () => pairedState,
    onPaired: (listener) => {
      pairedListeners.add(listener);
      return () => pairedListeners.delete(listener);
    },
    unpair,
  };
}
