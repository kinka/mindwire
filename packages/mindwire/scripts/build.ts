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
  /**
   * 纯静态站点（GitHub Pages 之类，不用 mindwire-serve）：控制台在 <outdir>/ 根上，demo/、guide/ 在它下面；
   * config.js 写成文件、按访问地址取 origin，Demo 页直接引 ../page-sdk.js。没有 CSP 响应头（静态托管设不了响应头）。
   */
  static?: boolean;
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
  const www = options.static ? out : out + 'www/';
  const outputs = await build({ consoleEntry: options.consoleEntry ?? site + 'main.ts', outdir: www.slice(0, -1), minify: options.minify });
  const demo = await Bun.build({ entrypoints: [site + 'demo/biz.ts'], outdir: out + 'demo', target: 'browser', minify: options.minify ?? true, sourcemap: 'linked', naming: '[name].[ext]' });
  if (!demo.success) { for (const log of demo.logs) console.error(log); throw new Error('build failed'); }
  outputs.push(...demo.outputs.map((o) => o.path));
  const demoHtml = await readFile(site + 'demo/index.html', 'utf8');
  await Bun.write(out + 'demo/index.html', options.static ? demoHtml.replace('<!--MINDWIRE_SDK-->', '<script src="../page-sdk.js"></script>') : demoHtml);
  outputs.push(out + 'demo/index.html');
  if (options.static) {
    // mindwire-serve 动态生成的两个 config.js，这里按浏览器实际访问的地址算
    // 静态托管（GitHub Pages 默认给所有文件加 Access-Control-Allow-Origin: *）让浏览器安全探测失去判断依据，这里关掉；
    // 这类部署也没有 CSP，只适合演示，不适合接真实业务
    await Bun.write(www + 'config.js', "window.MINDWIRE_CONFIG = { allowOrigins: [location.origin], securityProbe: 'off' };\n");
    await Bun.write(out + 'demo/config.js', "window.BIZ_CONFIG = { agentOrigins: [location.origin], agentUrl: new URL('../', location.href).href };\n");
    await Bun.write(out + '.nojekyll', '');
    // 静态托管按目录找 index.html（mindwire-serve 把 / 映射到 console.html）
    await cp(www + 'console.html', www + 'index.html');
    outputs.push(www + 'config.js', out + 'demo/config.js', out + '.nojekyll', www + 'index.html');
  }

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
  const { values } = parseArgs({ options: { site: { type: 'string' }, static: { type: 'boolean', default: false } } });
  console.log((values.site ? await buildSite({ outdir: values.site, static: values.static }) : await build()).join('\n'));
}
