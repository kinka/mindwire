// 构建 @kinka/mindwire 的浏览器产物（dist/，不入库）：
// - dist/page-sdk.js   业务页 <script> 引入的 page SDK（IIFE，window.MindWire；document.currentScript 只在经典脚本里有值）
// - dist/console.js    智能体页面（控制台 / 浮层面板），dist/console.html 是它的页面，dist/icon.svg、icon-180.png 是图标，dist/probe.js 是浏览器安全探测脚本
// 自己的部署可以换控制台入口（注册自己的智能体和插件）：
//   import { build } from '@kinka/mindwire/build';
//   await build({ consoleEntry: './src/main.ts', outdir: './dist' });
import { cp } from 'node:fs/promises';

const pkg = new URL('..', import.meta.url).pathname;

export type BuildOptions = {
  /** 控制台入口，默认包里的 src/console/main.ts（只带 default 智能体） */
  consoleEntry?: string;
  outdir?: string;
  /** 额外打包的入口（例如示例业务页），输出到 outdir，保持文件名 */
  extra?: string[];
  minify?: boolean;
};

export async function build(options: BuildOptions = {}) {
  const outdir = options.outdir ?? pkg + 'dist';
  const outputs: string[] = [];
  const run = async (config: Parameters<typeof Bun.build>[0]) => {
    const result = await Bun.build({ target: 'browser', minify: options.minify ?? true, sourcemap: 'linked', ...config });
    if (!result.success) { for (const log of result.logs) console.error(log); throw new Error('build failed'); }
    outputs.push(...result.outputs.map((o) => o.path));
  };
  await run({ entrypoints: [options.consoleEntry ?? pkg + 'src/console/main.ts'], outdir, naming: 'console.[ext]' });
  await run({ entrypoints: [pkg + 'src/page/global.ts'], outdir, format: 'iife', naming: 'page-sdk.[ext]' });
  if (options.extra?.length) await run({ entrypoints: options.extra, outdir, naming: '[name].[ext]' });
  await cp(pkg + 'console.html', outdir + '/console.html');
  outputs.push(outdir + '/console.html');
  // 图标（源文件与生成脚本在仓库根的 design/icon/）
  // probe.js：浏览器安全探测在 sandbox iframe 里跑的脚本（src/console/probe.ts）
  for (const f of ['icon.svg', 'icon-180.png', 'probe.js']) {
    await cp(pkg + 'assets/' + f, outdir + '/' + f);
    outputs.push(outdir + '/' + f);
  }
  return outputs;
}

if (import.meta.main) console.log((await build()).join('\n'));
