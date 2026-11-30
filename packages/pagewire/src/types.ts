/** PageWire connector SDK public types. */

// 协议形状和 MindWire 同源：工具描述、执行契约、技能规范都来自 @kinka/mindwire/core，
// 同一个 Executor / SkillDefinition 两条传输（页面内 postMessage、经中继给远端智能体）都能挂。
import type {
  ContentBlock, DomainDefinition as CoreDomainDefinition, Executor, ExecutorContext, InvokeResult, Json, JsonSchema,
  ListToolsResult, SkillDefinition as CoreSkillDefinition, ActionHandler, ActionResult, ToolDefinition,
} from "@kinka/mindwire/core";

export type PageWireJsonValue = Json;
export type PageWireJsonSchema = JsonSchema;
export type PageWireToolAnnotations = NonNullable<ToolDefinition["annotations"]>;
/** Descriptor fields intentionally align with the current WebMCP CG draft. */
export type PageWireToolDefinition = ToolDefinition;
export type PageWireContentBlock = ContentBlock;
export type PageWireListToolsRequest = { domain?: string };
export type PageWireInvokeRequest = { tool: string; args: Record<string, unknown> };
/**
 * 执行上下文和 MindWire 相同。经中继调用时没有审批通道：confirm 一律返回 unavailable，
 * 所以 sideEffect: 'write' 的技能默认不会执行（fail-closed）。
 */
export type PageWireExecutorContext = ExecutorContext;
export type PageWireListToolsResult = ListToolsResult;
export type PageWireInvokeResult = Pick<InvokeResult, "data" | "content">;
export type PageWireExecutor = Executor;
export type SkillActionResult = ActionResult;
export type SkillActionHandler = ActionHandler;
export type DomainDefinition = CoreDomainDefinition;
/** 和 MindWire 同一套技能规范：action 可以是裸 handler（只读），也可以带 description / params / sideEffect。 */
export type SkillDefinition = CoreSkillDefinition;

export type WireToolRequest = {
  requestId: string;
  toolName: string;
  input: unknown;
  createdAt: string;
};

export type PageWireState = "idle" | "connecting" | "online" | "offline";

export type PageMetadata = {
  bizId?: string;
  pageKind?: string;
  displayName?: string;
};

export type PageWireBindingOptions = {
  /** Business scopes forwarded to the bound MCP executor. */
  bizIds?: string[];
};

/** Desired single binding maintained by the SDK across reconnects. */
export type PageWireDesiredBinding = PageWireBindingOptions & {
  /** Stable key shared with the Agent MCP X-PageWire-Binding-Key header. */
  bindingKey: string;
};

export type PageWireBindingResult = {
  bindingKey: string;
  pageId: string;
  bound: true;
};

export type PageWireUnbindingResult = {
  bindingKey: string;
  pageId: string;
  unbound: true;
};

export type PageWireManagedBindingStatus = "idle" | "pending" | "bound" | "error";

/** Observable state of the SDK-managed single binding. */
export type PageWireManagedBindingState = {
  status: PageWireManagedBindingStatus;
  desired: PageWireDesiredBinding | null;
  applied: PageWireBindingResult | null;
  error: string | null;
};

/** Paired mode: a short-lived, single-use code the user reads back to the agent. */
export type PageWirePairingCode = {
  code: string;
  /** ISO timestamp when the code expires. */
  expiresAt: string;
};

export type PageWireOptions = {
  /** PageWire service base URL. Root is MCP; /wire/* is browser protocol. */
  serverUrl: string;
  /** Direct skills registration. */
  skills?: SkillDefinition[];
  /** Controlled domain vocabulary for progressive disclosure. */
  domains?: DomainDefinition[];
  /** Structured host executor. Mutually exclusive with direct skills. */
  executor?: PageWireExecutor;
  /** Discovery metadata (untrusted). */
  bizId?: string;
  pageKind?: string;
  displayName?: string;
  /** Optional sessionStorage key override for pageToken. */
  pageTokenStorageKey?: string;
  /**
   * Optional host-managed binding desired state. The SDK reapplies it whenever
   * the connector becomes online. The host still owns session selection.
   */
  binding?: PageWireDesiredBinding;
  onStateChange?: (state: PageWireState) => void;
  onAgentChange?: (attached: boolean) => void;
  /** Fired when the SDK-managed binding becomes pending, bound, idle, or fails. */
  onBindingChange?: (state: PageWireManagedBindingState) => void;
  /** Paired mode: fired when an agent pairs to / unpairs from this page. */
  onPairedChange?: (paired: boolean) => void;
  /** Paired mode: fired when the most recently issued pairing code reaches its TTL. */
  onPairingCodeExpired?: () => void;
};
