// @kinka/mindwire/console：现成的智能体页面（控制台 / 浮层面板）。自己部署时写一个入口：
//   import { startConsole } from '@kinka/mindwire/console';
//   import './my-agents.ts';                        // defineAgent(...)
//   startConsole(window.MINDWIRE_CONFIG, { plugins: [myPlugin] });
// 页面模板是包里的 console.html（构建产物 dist/console.html）。
export { startConsole, pickAgent, type ConsoleConfig, type ConsolePlugin, type PluginContext, type PluginInstance, type ScriptedMode } from './app.ts';
export { default as defaultAgent } from './default-agent.ts';
