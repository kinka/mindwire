// 构建 @kinka/mindwire 的浏览器产物（dist/，不入库）：
// - dist/page-sdk.js   业务页 <script> 引入的 page SDK（IIFE，window.MindWire；document.currentScript 只在经典脚本里有值）
// - dist/console.js    智能体页面（控制台 / 浮层面板），dist/console.html 是它的页面，dist/icon.svg、icon-180.png 是图标，dist/probe.js 是浏览器安全探测脚本
// 自己的部署可以换控制台入口（注册自己的智能体和插件）：
//   import { build } from '@kinka/mindwire/build';
//   await build({ consoleEntry: './src/main.ts', outdir: './dist' });
// 整个站点（控制台 + 接入指南 + 工单 Demo + 安全说明）用 buildSite，见下文；命令行：bun scripts/build.ts --site <目录>
import { cp, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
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
  await cp(site + 'demo/demo.css', out + 'demo/demo.css');
  outputs.push(out + 'demo/index.html', out + 'demo/demo.css');
  outputs.push(...await buildDemoVariants(out + 'demo/', { minify: options.minify }));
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

const DEMO = pkg + 'site/demo/';
// 演示页「查看源码」里列出的文件（相对 site/demo/），按阅读顺序
const DEMO_SOURCES: Record<string, { name: string; note: string; noteEn: string }[]> = {
  vanilla: [
    { name: 'index.html', note: '接入只要两行 <script>：page-sdk.js 由智能体那边提供，config.js 给出允许的智能体 origin。', noteEn: 'Two <script> tags: page-sdk.js is served by the agent; config.js lists the agent origins this page allows.' },
    { name: 'biz.ts', note: '技能定义 + 一次 MindWire.init。界面状态在 tickets.ts，技能直接调它的函数。', noteEn: 'Skill definitions plus one MindWire.init. UI state lives in tickets.ts, and the skills call its functions directly.' },
    { name: 'tickets.ts', note: '界面本身：手写 DOM 渲染，和 MindWire 无关。', noteEn: 'The UI itself: hand-written DOM rendering, nothing MindWire-specific.' },
  ],
  react: [
    { name: 'react/mindwire.ts', note: '接入层：模块顶层 init 一次；useSkills 在组件挂载时登记技能、卸载时注销，并把调用转发到最新一次渲染（避免闭包过期）。', noteEn: 'The wiring: init once at module top level; useSkills registers skills on mount, unregisters on unmount, and forwards each call to the latest render (no stale closures).' },
    { name: 'react/App.tsx', note: '页面视图技能：handler 里直接 setState；SPA 换视图用 pushState + page.setContext。', noteEn: 'The page-view skill: handlers call setState directly; SPA view changes use pushState + page.setContext.' },
    { name: 'react/StatsView.tsx', note: '跟着路由走的技能：统计页挂载时才有 stats。', noteEn: 'A skill that follows the route: stats exists only while the stats view is mounted.' },
    { name: 'react/NewTicketDialog.tsx', note: '受控表单：智能体代填改的是 state，不碰 DOM。', noteEn: 'A controlled form: the agent fills it by changing state, never by touching the DOM.' },
    { name: 'react/main.tsx', note: '入口。', noteEn: 'Entry point.' },
    { name: 'tickets-skill.ts', note: '和界面无关的业务技能（查 / 建 / 关工单），React、Vue 两版共用。', noteEn: 'Business skills that do not depend on the UI (list / create / close tickets), shared by the React and Vue versions.' },
    { name: 'data.ts', note: '数据层（相当于 store / 接口）：技能写进来，组件订阅后刷新。', noteEn: 'The data layer (think store / API): skills write to it, components subscribe and re-render.' },
  ],
  vue: [
    { name: 'vue/mindwire.ts', note: '接入层：模块顶层 init 一次；useSkills 在 onMounted 登记、onUnmounted 注销。ref 永远是当前值，不需要转发。', noteEn: 'The wiring: init once at module top level; useSkills registers in onMounted and unregisters in onUnmounted. Refs always hold the current value, so no forwarding is needed.' },
    { name: 'vue/App.vue', note: '页面视图技能：handler 里直接改 ref；SPA 换视图用 pushState + page.setContext。', noteEn: 'The page-view skill: handlers write refs directly; SPA view changes use pushState + page.setContext.' },
    { name: 'vue/StatsView.vue', note: '跟着路由走的技能：统计页挂载时才有 stats。', noteEn: 'A skill that follows the route: stats exists only while the stats view is mounted.' },
    { name: 'vue/NewTicketDialog.vue', note: 'v-model 表单：智能体代填改的是数据，不碰 DOM。', noteEn: 'A v-model form: the agent fills it by changing data, never by touching the DOM.' },
    { name: 'vue/main.ts', note: '入口。', noteEn: 'Entry point.' },
    { name: 'tickets-skill.ts', note: '和界面无关的业务技能（查 / 建 / 关工单），React、Vue 两版共用。', noteEn: 'Business skills that do not depend on the UI (list / create / close tickets), shared by the React and Vue versions.' },
    { name: 'data.ts', note: '数据层（相当于 store / 接口）：技能写进来，组件订阅后刷新。', noteEn: 'The data layer (think store / API): skills write to it, components subscribe and re-render.' },
  ],
};

const resolvable = (dep: string) => { try { import.meta.resolve(dep); return true; } catch { return false; } };

/** 演示源码写的是 npm 用法 import '@kinka/mindwire/page'，构建时指到包里的源码（不依赖包自引用解析，CI 上的 Bun 解析不到）。 */
const selfPlugin: import('bun').BunPlugin = {
  name: 'mindwire-self',
  setup(b) { b.onResolve({ filter: /^@kinka\/mindwire\/page$/ }, () => ({ path: pkg + 'src/page/index.ts' })); },
};

/** 把 .vue 单文件组件编译成 JS 的 Bun 插件（只给演示用，vue 是仓库的开发依赖）。 */
const vuePlugin = (): import('bun').BunPlugin => ({
  name: 'vue-sfc',
  async setup(b) {
    // vue 只是本仓库的开发依赖：装了这个包的下游（没有 vue）做类型检查时不该因此报错
    // @ts-ignore
    const { parse, compileScript } = (await import('vue/compiler-sfc')) as typeof import('vue/compiler-sfc');
    b.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
      const { descriptor, errors } = parse(await Bun.file(path).text(), { filename: path });
      if (errors.length) throw errors[0];
      const id = Bun.hash(path).toString(36);
      return { contents: compileScript(descriptor, { id, inlineTemplate: true }).content, loader: 'ts' };
    });
  },
});

/**
 * 工单台的 React / Vue 写法（site/demo/react.html、vue.html）和「查看源码」用的 sources.json。
 * 这两版要 react / vue（仓库开发依赖），不随 npm 包发布：缺源码或依赖时跳过，切换条里也就只剩原生版。
 */
export async function buildDemoVariants(outdir: string, options: { minify?: boolean } = {}) {
  const outputs: string[] = [];
  const built: string[] = ['vanilla'];
  const variants = { react: 'react/main.tsx', vue: 'vue/main.ts' } as const;
  for (const [name, entry] of Object.entries(variants)) {
    const dep = name === 'vue' ? 'vue/compiler-sfc' : 'react-dom/client';
    if (!existsSync(DEMO + entry) || !resolvable(dep)) continue;
    const result = await Bun.build({
      entrypoints: [DEMO + entry], outdir, target: 'browser', minify: options.minify ?? true, sourcemap: 'linked', naming: `${name}.[ext]`,
      plugins: [selfPlugin, ...(name === 'vue' ? [vuePlugin()] : [])],
      define: { 'process.env.NODE_ENV': '"production"', __VUE_OPTIONS_API__: 'false', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false' },
    });
    if (!result.success) { for (const log of result.logs) console.error(log); throw new Error(`build ${name} demo failed`); }
    await cp(DEMO + name + '.html', outdir + name + '.html');
    outputs.push(...result.outputs.map((o) => o.path), outdir + name + '.html');
    built.push(name);
  }
  const sources: Record<string, { name: string; note: string; code: string }[]> = {};
  for (const v of built) sources[v] = await Promise.all(DEMO_SOURCES[v]!.map(async (f) => ({ ...f, code: (await readFile(DEMO + f.name, 'utf8')).replace('<!--MINDWIRE_SDK-->', '<script src="https://<agent-host>/page-sdk.js"></script>') })));
  await Bun.write(outdir + 'sources.json', JSON.stringify(sources));
  outputs.push(outdir + 'sources.json');
  return outputs;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { site: { type: 'string' }, static: { type: 'boolean', default: false } } });
  console.log((values.site ? await buildSite({ outdir: values.site, static: values.static }) : await build()).join('\n'));
}
