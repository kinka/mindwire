/** PageWire connector SDK public types. */

// 协议形状和 MindWire 同源：工具描述、执行契约、技能规范都来自 @kinka/mindwire/core，
// 同一个 Executor / SkillDefinition 两条传输（页面内 postMessage、经中继给远端智能体）都能挂。
import type {
  ConfirmOutcome, ConfirmSpec,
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
 * 执行上下文和 MindWire 相同。经中继调用时 confirm 按 PageWireOptions.approval 走（默认在页面上弹审批卡），
 * 拒绝 / 超时 / 无法审批都不执行。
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

/**
 * 写操作（sideEffect: 'write' 或 handler 里调 ctx.confirm）由谁审批：
 * - 'page'（默认）：在本页弹审批卡，用户确认才执行
 * - 'agent'：请中继让发起调用的 MCP 客户端问用户（elicitation）；客户端不支持就不执行
 * - 'deny'：不允许远端写操作
 * - 函数：自己审批（接业务已有的确认框、按规则放行等）
 * 拒绝、超时、无法审批一律不执行，回 outcome: not_submitted。
 */
export type PageWireApproval =
  | "page"
  | "agent"
  | "deny"
  | ((spec: ConfirmSpec, request: { tool: string; bizIds: string[] }) => ConfirmOutcome | Promise<ConfirmOutcome>);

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
  /** 写操作审批方式，默认 'page'。见 PageWireApproval。 */
  approval?: PageWireApproval;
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
