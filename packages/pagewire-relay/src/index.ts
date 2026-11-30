/** @kinka/pagewire-relay：智能体 ↔ 浏览器页面技能的 MCP 中继。独立服务见 startRelay / createRelayApp。 */
export {
  generatePageToken,
  hashPageToken,
  pageIdFromTokenHash,
  derivePageIdFromToken,
  isValidPageToken,
  shortPageId,
  PAGEWIRE_PAGE_TOKEN_BYTES,
  PAGEWIRE_PAGE_ID_PREFIX,
} from "./page-tokens.js";
export {
  PageWireRegistry,
  WIRE_DEFAULT_TIMEOUT_MS,
  WIRE_CONFIRM_HOLD_MS,
  WIRE_MIN_TIMEOUT_MS,
  WIRE_MAX_TIMEOUT_MS,
  PAGE_RECONNECT_TTL_MS,
  AGENT_PRESENCE_TTL_MS,
  PAIRING_CODE_TTL_MS,
  PAIRING_CODE_DIGITS,
  type WireCallResult,
  type WireContentBlock,
  type WireToolRequest,
  type WireConnection,
  type PageMetadata,
  type PageSummary,
  type PageBinding,
  type BindResult,
  type UnbindResult,
  type PairingCodeResult,
  type ClaimResult,
  type PageWireRegistryOptions,
  type ConfirmVia,
  type WireConfirmHooks,
  type ConfirmWithTokenResult,
} from "./page-registry.js";
export {
  registerWireRoutes,
  registerAgentPresenceProbe,
  registerPageWireMcpAccessGuard,
  parsePageWireBizIds,
} from "./wire-routes.js";
export { registerPageWireLanding } from "./landing-routes.js";
export {
  registerPageWireTools,
  PAGEWIRE_INSTRUCTIONS,
  PAGEWIRE_DISCOVERY_INSTRUCTIONS,
  PAGEWIRE_BOUND_INSTRUCTIONS,
  PAGEWIRE_PAIRED_INSTRUCTIONS,
  PAGEWIRE_WRITE_NOTE,
  elicitConfirm,
  type PageWireMcpMode,
  type RegisterPageWireToolsOptions,
} from "./register-tools.js";

export { createRelayApp, startRelay, type RelayOptions, type RelayApp } from "./server.js";
export { getCurrentSessionId, runInSessionContext } from "./session-context.js";
