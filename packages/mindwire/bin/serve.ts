#!/usr/bin/env bun
// mindwire-serve：MindWire 部署的静态服务。只发文件和按公开地址生成的 config.js，不参与技能调用，也不转发模型请求。
//   <base>/              智能体页面（console.html，?agent= 选智能体）
//   <base>/console.js    控制台脚本
//   <base>/page-sdk.js   业务页一行接入的 page SDK
//   <base>/config.js     window.MINDWIRE_CONFIG（允许的业务页 origin、启用的智能体）
//   <base><mount>/       可选：挂一个演示业务页目录（--mount /demo/=./examples），HTML 里的 <!--MINDWIRE_SDK--> 换成 SDK 脚本
//
// 用法：mindwire-serve --public-origin https://agents.example.com --base /mindwire \
//         [--dist ./dist] [--allow-origin https://biz.example.com ...] [--agents default,other] [--mount /demo/=./demo-dist]
//         [--llm-url https://gateway.example.com/] [--llm-api anthropic-messages] [--llm-model <模型名>] [--llm-login] [--llm-login-url <登录页>]
// 反向代理用「去掉 <base> 前缀」的方式转进来（nginx: proxy_pass http://host:port/;）。
import { parseArgs } from 'node:util';
import { extname, join, normalize, resolve } from 'node:path';

const { values } = parseArgs({
  options: {
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '8766' },
    'public-origin': { type: 'string' },
    base: { type: 'string', default: '' },
    dist: { type: 'string', default: new URL('../dist', import.meta.url).pathname },
    // 除自己以外，还允许哪些业务页 origin 连接智能体（逗号分隔或多次给出）
    'allow-origin': { type: 'string', multiple: true, default: [] },
    agents: { type: 'string', default: '' },
    'default-agent': { type: 'string', default: '' },
    mount: { type: 'string', multiple: true, default: [] },
    // 建议的模型接口（用户没保存过设置时的默认值）：地址、协议（anthropic-messages / openai-responses / openai-completions）、模型名
    'llm-url': { type: 'string', default: '' },
    'llm-api': { type: 'string', default: '' },
    'llm-model': { type: 'string', default: '' },
    // 建议的接口认浏览器登录态（同源网关的 Cookie）：Key 可不填
    'llm-login': { type: 'boolean', default: false },
    // 那个站点的登录页：用登录态请求被拒时，对话里给「去登录」
    'llm-login-url': { type: 'string', default: '' },
  },
});

const list = (items: string[]) => items.flatMap((v) => v.split(',')).map((v) => v.trim().replace(/\/+$/, '')).filter(Boolean);
const port = Number(values.port);
const origin = (values['public-origin'] ?? `http://${values.host}:${port}`).replace(/\/+$/, '');
const base = values.base!.replace(/\/+$/, '');
const dist = resolve(values.dist!);
for (const f of ['console.html', 'console.js', 'page-sdk.js']) {
  if (!(await Bun.file(join(dist, f)).exists())) { console.error(`缺少 ${join(dist, f)}：先构建（bun run build）`); process.exit(1); }
}

const agents = list([values.agents!]);
const allowOrigins = [...new Set([origin, ...list(values['allow-origin']!)])];
const config = {
  allowOrigins,
  ...(agents.length ? { agents } : {}),
  ...(values['default-agent'] ? { defaultAgent: values['default-agent'] } : {}),
};
const APIS = ['anthropic-messages', 'openai-responses', 'openai-completions'];
if (values['llm-api'] && !APIS.includes(values['llm-api'])) { console.error(`--llm-api 只能是 ${APIS.join(' / ')}`); process.exit(1); }
const llm = Object.fromEntries(Object.entries({ baseUrl: values['llm-url'], api: values['llm-api'], model: values['llm-model'], loginAuth: values['llm-login'], loginUrl: values['llm-login-url'] }).filter(([, v]) => v));
if (Object.keys(llm).length) Object.assign(config, { llm });
const mounts = values.mount!.map((m) => {
  const at = m.indexOf('=');
  if (at < 1) throw new Error(`--mount 格式是 /路径/=目录：${m}`);
  const path = '/' + m.slice(0, at).replace(/^\/+|\/+$/g, '') + '/';
  return { path, dir: resolve(m.slice(at + 1)) };
});
if (mounts.length) Object.assign(config, { defaultPage: `${origin}${base}${mounts[0]!.path}` });

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.map': 'application/json', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const headers = (type: string) => ({ 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
const js = (body: string) => new Response(body, { headers: headers(TYPES['.js']!) });
const sdkTag = `<script src="${origin}${base}/page-sdk.js"></script>`;

async function file(dir: string, rel: string): Promise<Response | null> {
  const path = normalize(join(dir, rel));
  if (!path.startsWith(dir + '/') && path !== dir) return null; // 不出目录
  const f = Bun.file(path);
  if (!(await f.exists())) return null;
  const type = TYPES[extname(path)] ?? 'application/octet-stream';
  if (type.startsWith('text/html')) return new Response((await f.text()).replace('<!--MINDWIRE_SDK-->', sdkTag), { headers: headers(type) });
  return new Response(f, { headers: headers(type) });
}

Bun.serve({
  hostname: values.host, port,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === '/healthz') return new Response('ok');
    if (pathname === '/' || pathname === '/index.html') return (await file(dist, 'console.html'))!;
    if (pathname === '/config.js') return js(`window.MINDWIRE_CONFIG = ${JSON.stringify(config)};`);
    // 旧地址，留给按它接入的页面
    if (pathname === '/mindwire-page.js') return (await file(dist, 'page-sdk.js'))!;
    for (const m of mounts) {
      if (pathname === m.path.slice(0, -1)) return Response.redirect(`${origin}${base}${m.path}`, 301);
      if (!pathname.startsWith(m.path)) continue;
      const rel = pathname.slice(m.path.length) || 'index.html';
      // 演示页的配置：允许本部署的智能体连接、智能体地址
      if (rel === 'config.js') return js(`window.BIZ_CONFIG = ${JSON.stringify({ agentOrigins: [origin], agentUrl: `${origin}${base}/` })};`);
      return (await file(m.dir, rel)) ?? new Response('not found', { status: 404 });
    }
    return (await file(dist, pathname.slice(1))) ?? new Response('not found', { status: 404 });
  },
});
console.log(`mindwire  ${origin}${base}/  →  ${values.host}:${port}${mounts.map((m) => `\n  ${m.path} → ${m.dir}`).join('')}`);
