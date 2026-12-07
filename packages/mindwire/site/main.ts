// 站点的默认控制台入口（buildSite 不给 consoleEntry 时用）：内置智能体 + 首页入口，默认业务页是旁边的工单 Demo。
// 自己的部署：照这个文件写一个入口，import 自己的智能体，startConsole 时加上 mcpServers 等。
import '../src/console/default-agent.ts';
import { startConsole, type ConsoleConfig } from '../src/console/app.ts';
import { mountEntry } from './entry.ts';
import { scriptedStream } from './scripted.ts';

declare const MINDWIRE_CONFIG: ConsoleConfig | undefined;
const config: ConsoleConfig = typeof MINDWIRE_CONFIG === 'object' ? MINDWIRE_CONFIG : { allowOrigins: [location.origin] };

mountEntry();
startConsole({
  ...config,
  defaultPage  : new URL('./demo/', import.meta.url).href,
  allowOrigins : config.allowOrigins === '*' ? '*' : [...new Set([...config.allowOrigins, location.origin])],
}, { scripted: { streamFn: scriptedStream } });
