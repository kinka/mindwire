// @kinka/mindwire：总入口，等于 core + page + agent + console。按需从子路径引用可以少带依赖：
//   @kinka/mindwire/core    协议与技能规范（零依赖）
//   @kinka/mindwire/page    业务页 SDK（零依赖）
//   @kinka/mindwire/agent   连页面：PageHub、pageTools（轻量）
//   @kinka/mindwire/runtime 智能体运行时（peer：pi-agent-core / pi-ai）
//   @kinka/mindwire/console 现成的智能体页面
export * from './page/index.ts';
export * from './agent/index.ts';
export * from './runtime/index.ts';
export * from './console/index.ts';
