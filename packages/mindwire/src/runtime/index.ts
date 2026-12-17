// @kinka/mindwire/runtime：浏览器里的智能体运行时。依赖 @earendil-works/pi-agent-core / pi-ai（peer）。
// AgentRuntime：每轮刷新工具和提示词、精简上下文、输出超限止损、补充消息、重试、整理上下文、逐条落盘、补齐被打断的调用。
export { AgentRuntime, AUTO_RESUME_MS, type RuntimeOptions, type RuntimeEvent, type RunResult, type CompactResult, type Loaded } from '../agent/runtime.ts';
export type { AgentProfile, ProfileContext } from '../agent/profiles.ts';
export * as models from '../agent/model.ts';
export * as store from '../agent/store.ts';
export type { Settings, ApiKind, SettingsStoreOptions, FailureHelp, FailureContext } from '../agent/model.ts';
export type { Session, SessionSummary, SessionStore, PageRef } from '../agent/store.ts';
export { Trimmer, budget, estimate, trimContext, type Stash } from '../agent/trim.ts';
export { unwrapArgs, withUnwrap } from '../agent/args.ts';
export { isStalled, promisesAction, recoverStalled } from '../agent/stall.ts';
export { Waiter, hubWaits, waitTools, describeWait, WAIT_RULES, MAX_WAKES, type WaitSkill, type WaiterDeps, type WaitSpec, type SkillEvent } from '../agent/waits.ts';
export { LengthGuard, LENGTH_NOTICE, LENGTH_STOP } from '../agent/limits.ts';
export { summarizeContext, buildSummaryInput, summaryPrompt, type SummaryInput, type SummaryOptions, type SummaryStream } from '../agent/summary.ts';
export { hiddenTag, isHidden, textOf, userText, titleOf, summaryTranscript, type SummarySource } from '../agent/context.ts';
export { McpClient, McpHub, mcpStore, mcpResult, needsApproval, urlProblem, MCP_PROTOCOL_VERSION, type McpServer, type McpPreset, type McpApproval, type McpTool, type McpStore, type McpHubOptions, type McpCallResult, type McpFetch } from '../agent/mcp.ts';
export { offerTool, offersOf, lastOffers, OFFER_TOOL, type Offer } from '../agent/offers.ts';
