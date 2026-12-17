// @kinka/mindwire/agent：智能体侧的「连页面」部分，轻量，不带模型和运行时。
// 已有自己智能体的前端（如别的应用的面板）只要这里：PageHub 连页面，pageTools 把技能变成 pi 工具，PAGE_RULES 拼进提示词。
// 整套运行时（模型、会话、续跑）在 @kinka/mindwire/runtime。
export type { AgentState, ConfirmSpec, InvokeResult, ListToolsResult, PageInfo, ToolDefinition } from '../core/wire.ts';
export { PageHub, type PageConn, type Driver, type HubOptions, type ComposeEvent, type SkillEventMessage, type Channel } from './hub.ts';
export { pageTools, LIST_TIMEOUT_MS } from './tools.ts';
export { defineAgent, agents, getAgent, systemPromptOf, PAGE_RULES, type AgentProfile, type ProfileContext } from './profiles.ts';
