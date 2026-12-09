// 本地演示：两个端口 = 两个 origin，证明跨源也只靠 postMessage。服务端只发静态文件。
//   智能体 http://localhost:5180/（?agent= 选智能体）  page SDK http://localhost:5180/page-sdk.js
//   业务页 http://localhost:5181/（只加载一行 page-sdk.js）；用 http://127.0.0.1:5181/ 打开时面板是真正的跨站 iframe
// EXTRA_ORIGINS：再放行哪些智能体 / 业务页 origin（默认放行本机 8765，方便别的应用的智能体面板来连）。
import { build, buildDemoVariants } from '@kinka/mindwire/build';

const HOST = process.env.HOST ?? 'localhost';
const AGENT_PORT = Number(process.env.AGENT_PORT ?? 5180);
const BIZ_PORT = Number(process.env.BIZ_PORT ?? 5181);
const agentOrigin = `http://${HOST}:${AGENT_PORT}`;
const bizOrigin = `http://${HOST}:${BIZ_PORT}`;
// localhost 和 127.0.0.1 是两个站点
const variants = (port: number) => HOST === 'localhost' ? [`http://localhost:${port}`, `http://127.0.0.1:${port}`] : [`http://${HOST}:${port}`];
const extraOrigins = (process.env.EXTRA_ORIGINS ?? 'http://localhost:8765,http://127.0.0.1:8765').split(',').filter(Boolean);

const here = new URL('.', import.meta.url).pathname;
const dist = here + 'dist/';
// 工单台的源文件在包里（site/demo/），站点构建（buildSite）用的是同一份
const demo = new URL('../../packages/mindwire/site/demo/', import.meta.url).pathname;
// react.html / vue.html：同一个工单台的 React、Vue 写法（npm 包方式接入），sources.json 是「查看源码」用的
const rebuild = async () => { await build({ outdir: dist, extra: [demo + 'biz.ts'], minify: false }); await buildDemoVariants(dist, { minify: false }); };
await rebuild();

const js = (body: string) => new Response(body, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
const file = (path: string) => new Response(Bun.file(path), { headers: { 'cache-control': 'no-store' } });
const html = async (path: string) => new Response((await Bun.file(path).text()).replace('<!--MINDWIRE_SDK-->', `<script src="${agentOrigin}/page-sdk.js"></script>`), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

function serve(port: number, routes: Record<string, () => Response | Promise<Response>>) {
  Bun.serve({
    hostname: HOST === 'localhost' ? '127.0.0.1' : HOST, port,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (process.env.WATCH) await rebuild();
      const route = routes[pathname] ?? (/^\/[\w.-]+\.(js|map|json|html)$/.test(pathname) ? () => file(dist + pathname.slice(1)) : null);
      return route ? route() : new Response('not found', { status: 404 });
    },
  });
}

serve(AGENT_PORT, {
  '/': () => file(dist + 'console.html'),
  '/config.js': () => js(`window.MINDWIRE_CONFIG = ${JSON.stringify({ allowOrigins: [...variants(BIZ_PORT), ...extraOrigins], defaultPage: bizOrigin + '/' })};`),
});
serve(BIZ_PORT, {
  '/': () => html(demo + 'index.html'),
  '/index.html': () => html(demo + 'index.html'),
  '/demo.css': () => new Response(Bun.file(demo + 'demo.css'), { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' } }),
  '/config.js': () => js(`window.BIZ_CONFIG = ${JSON.stringify({ agentOrigins: [...variants(AGENT_PORT), ...extraOrigins], agentUrl: agentOrigin + '/' })};`),
});
console.log(`agent  ${agentOrigin}/\nsdk    ${agentOrigin}/page-sdk.js\nbiz    ${bizOrigin}/`);
