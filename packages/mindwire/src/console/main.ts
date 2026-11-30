// 控制台打包入口（dist/src/main.js）：注册内置智能体，按部署的 config.js 启动。
// 自己部署别的智能体：照这个文件写一个入口，import 自己的 profile 再 startConsole。
import './default-agent.ts';
import { startConsole, type ConsoleConfig } from './app.ts';

declare const MINDWIRE_CONFIG: ConsoleConfig | undefined;
startConsole(typeof MINDWIRE_CONFIG === 'object' ? MINDWIRE_CONFIG : { allowOrigins: '*' });
