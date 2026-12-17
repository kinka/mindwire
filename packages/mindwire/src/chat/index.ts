// @kinka/mindwire/chat：通用对话面板（浏览器端）。接在 AgentRuntime 上，宿主用选项、钩子和插槽加自己的东西。
export { ChatPanel, type ChatPanelOptions, type Example } from './panel.ts';
export { connectWaits } from './waits.ts';
export { mcpSection } from './mcp.ts';
export { SettingsUI, type SettingsUIOptions, type SettingsSection } from './settings.ts';
export { floating, maxDock, type FloatOptions, type Layout } from './float.ts';
export { meterStats, renderMeter, tokens, type MeterNotes } from './meter.ts';
export { rich } from './rich.ts';
export { h } from './dom.ts';
export { ICONS, type IconName } from './icons.ts';
export { injectStyle } from './style.ts';
