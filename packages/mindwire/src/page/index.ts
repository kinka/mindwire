// @kinka/mindwire/page：业务页用的 SDK（零依赖）。不打包的页面直接 <script src=".../page-sdk.js">，用 window.MindWire。
export * from '../core/index.ts';
export { addSkills, exposePage, listSkills, type AddSkillsOptions, type ExposeOptions, type ExposedPage } from './expose.ts';
export { init, type InitOptions, type MindWirePage } from './sdk.ts';
export { createPanel, type Panel, type PanelOptions } from './panel.ts';
