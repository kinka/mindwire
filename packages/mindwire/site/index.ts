// 站点：控制台 + 首页入口（接入指南、工单 Demo、安全说明、演示动画）。构建见 scripts/build.ts 的 buildSite。
// 自己的部署要加智能体或预置 MCP：照 site/main.ts 写一个入口，mountEntry() 后 startConsole。
export { mountEntry, type EntryOptions } from './entry.ts';
export { mountFlow } from './flow.ts';
export { plan as scriptedPlan, scriptedStream } from './scripted.ts';
