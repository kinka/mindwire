// 构建 @kinka/mindwire 的浏览器产物（dist/，不入库）：
// - dist/page-sdk.js   业务页 <script> 引入的 page SDK（IIFE，window.MindWire；document.currentScript 只在经典脚本里有值）
// - dist/console.js    智能体页面（控制台 / 浮层面板），dist/console.html 是它的页面，dist/icon.svg、icon-180.png 是图标，dist/probe.js 是浏览器安全探测脚本
// 自己的部署可以换控制台入口（注册自己的智能体和插件）：
//   import { build } from '@kinka/mindwire/build';
//   await build({ consoleEntry: './src/main.ts', outdir: './dist' });
// 整个站点（控制台 + 接入指南 + 工单 Demo + 安全说明）用 buildSite，见下文；命令行：bun scripts/build.ts --site <目录>
import { cp, readFile, readdir, rm } from 'node:fs/promises';
import { parseArgs } from 'node:util';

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

export type SiteOptions = {
  /** 输出目录：<outdir>/www 控制台和 page SDK，<outdir>/demo 工单 Demo，<outdir>/guide 接入指南（含 security/ 安全说明） */
  outdir: string;
  /** 控制台入口，默认 site/main.ts（内置智能体 + 首页入口）；自己的入口里 import { mountEntry } from '<包名>/site' */
  consoleEntry?: string;
  minify?: boolean;
};

/**
 * 构建整个站点。用 mindwire-serve 发布：
 *   mindwire-serve --dist <outdir>/www --mount /demo/=<outdir>/demo --mount /guide/=<outdir>/guide
 * 指南里的 npm 示例用本包 package.json 里的包名（包被改名重发时示例跟着变）。
 */
export async function buildSite(options: SiteOptions) {
  const out = options.outdir.replace(/\/?$/, '/');
  const site = pkg + 'site/';
  await rm(out, { recursive: true, force: true });
  const outputs = await build({ consoleEntry: options.consoleEntry ?? site + 'main.ts', outdir: out + 'www', minify: options.minify });
  const demo = await Bun.build({ entrypoints: [site + 'demo/biz.ts'], outdir: out + 'demo', target: 'browser', minify: options.minify ?? true, sourcemap: 'linked', naming: '[name].[ext]' });
  if (!demo.success) { for (const log of demo.logs) console.error(log); throw new Error('build failed'); }
  outputs.push(...demo.outputs.map((o) => o.path));
  await cp(site + 'demo/index.html', out + 'demo/index.html');
  outputs.push(out + 'demo/index.html');

  const { name } = JSON.parse(await readFile(pkg + 'package.json', 'utf8')) as { name: string };
  for (const file of await readdir(site + 'guide')) {
    const text = await readFile(site + 'guide/' + file, 'utf8');
    await Bun.write(out + 'guide/' + file, /\.(js|html)$/.test(file) ? text.replaceAll('@kinka/mindwire', name) : text);
    outputs.push(out + 'guide/' + file);
  }
  await cp(site + 'security', out + 'guide/security', { recursive: true });
  for (const file of await readdir(site + 'security')) outputs.push(out + 'guide/security/' + file);
  return outputs;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { site: { type: 'string' } } });
  console.log((values.site ? await buildSite({ outdir: values.site }) : await build()).join('\n'));
}
