// 浏览器兼容检查：扫描构建产物（含打进来的第三方依赖）用到的 Web API、JS 内置方法和正则语法，
// 按 MDN 兼容数据（@mdn/browser-compat-data，Can I Use 也引用它）算出最低浏览器版本，超出 TARGETS 就失败。
//   bun scripts/compat.ts [文件 ...]      默认查 dist/console.js、dist/page-sdk.js、dist/probe.js
//   import { checkCompat } from '@kinka/mindwire/compat'   下游自己打包控制台时复用
// 文本扫描，不做类型推断：实例方法按「.方法名(」匹配，可能误报（别的对象恰好同名），看报告里的位置判断；
// 也可能漏报（经变量间接调用），所以它是兜底检查，不替代在目标浏览器上实测。
// 数据来源 https://unpkg.com/@mdn/browser-compat-data/data.json（缓存到 node_modules/.cache）。

// 支持下限：取当前产物的实测值，改动若抬高要求会在这里失败，确有必要再显式调高并同步 README「浏览器要求」
export const TARGETS: Record<Browser, string> = { chrome: '98', edge: '98', firefox: '104', safari: '16.4', safari_ios: '16.4' };
type Browser = 'chrome' | 'edge' | 'firefox' | 'safari' | 'safari_ios';
const BROWSERS = Object.keys(TARGETS) as Browser[];

// 只按实例调用出现的接口：全局单例的属性访问能确定类型
const SINGLETONS: Record<string, string> = { crypto: 'Crypto', navigator: 'Navigator', performance: 'Performance', document: 'Document', location: 'Location', history: 'History' };
// 实例方法按名字匹配时，太常见的名字（各种库自己也有）误报太多，不查；这些在所有目标版本里都早已支持
const GENERIC = new Set(['at', 'any', 'all', 'from', 'of', 'get', 'set', 'has', 'add', 'delete', 'keys', 'values', 'entries', 'map', 'filter', 'find', 'some', 'every', 'join', 'slice', 'flat', 'includes', 'toString', 'valueOf', 'next', 'then', 'catch', 'finally', 'raw', 'cause', 'size', 'length', 'name', 'description', 'source', 'flags', 'push', 'pop', 'sort', 'trim', 'split', 'replace', 'match', 'search', 'test', 'exec', 'apply', 'call', 'bind']);
// 业务代码、第三方库里常见的自定义方法名，和新内置方法同名（DisposableStack.adopt/dispose/use/move/defer、Iterator.drop/take），文本匹配会误报
const CUSTOM = new Set(['adopt', 'dispose', 'disposeAsync', 'use', 'move', 'defer', 'drop', 'take', 'error', 'suppressed', 'toArray']);
const SYNTAX: { name: string; re: RegExp; versions: Partial<Record<Browser, string>> }[] = [
  // 正则后行断言：老版本 Safari 解析整个脚本时就报语法错误，控制台直接打不开
  { name: 'RegExp 后行断言 (?<= (?<!', re: /\(\?<[=!]/, versions: { chrome: '62', edge: '79', firefox: '78', safari: '16.4', safari_ios: '16.4' } },
  { name: 'RegExp v 标志', re: /\/[dgimsuy]*v[dgimsuy]*[,;)\s.]/, versions: { chrome: '112', edge: '112', firefox: '116', safari: '17', safari_ios: '17' } },
];

type Feature = { key: string; needle: string; versions: Partial<Record<Browser, string>> };
export type Finding = { feature: string; file: string; line: number; snippet: string; over: string[] };

const cmp = (a: string, b: string) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};
const version = (s: any): string | null => {
  const v = Array.isArray(s) ? s.find((e) => !e.flags && !e.prefix && !e.alternative_name && !e.partial_implementation) ?? s[0] : s;
  if (!v) return null;
  const added = v.version_added;
  if (added === false || added === null || v.flags) return 'never';
  return typeof added === 'string' ? added.replace(/^≤/, '') : null;
};
const versions = (compat: any) => Object.fromEntries(BROWSERS.map((b) => [b, version(compat?.support?.[b])]).filter(([, v]) => v)) as Partial<Record<Browser, string>>;

async function loadData(): Promise<any> {
  const cache = new URL('../node_modules/.cache/bcd.json', import.meta.url).pathname;
  const f = Bun.file(cache);
  if (await f.exists()) return f.json();
  const res = await fetch('https://unpkg.com/@mdn/browser-compat-data/data.json');
  if (!res.ok) throw new Error(`下载兼容数据失败：${res.status}`);
  const text = await res.text();
  await Bun.write(cache, text);
  return JSON.parse(text);
}

function features(data: any): Feature[] {
  const out: Feature[] = [];
  const push = (key: string, needle: string, compat: any) => out.push({ key, needle, versions: versions(compat) });
  for (const [name, node] of Object.entries<any>(data.api)) {
    if (!/^[A-Z]/.test(name) && name !== 'structuredClone') continue;
    if (node.__compat && /^[A-Z]/.test(name)) push(`api.${name}`, `new ${name}(`, node.__compat);
    if (name === 'structuredClone') { push('api.structuredClone', 'structuredClone(', node.__compat); continue; }
    const holder = Object.entries(SINGLETONS).find(([, iface]) => iface === name)?.[0];
    for (const [member, sub] of Object.entries<any>(node)) {
      if (member === '__compat' || !sub.__compat) continue;
      if (member.endsWith('_static')) push(`api.${name}.${member}`, `${name}.${member.slice(0, -7)}`, sub.__compat);
      else if (holder && !GENERIC.has(member)) push(`api.${name}.${member}`, `${holder}.${member}`, sub.__compat);
    }
  }
  // 实例方法按「.名字(」匹配，分不出是哪个对象的：同名方法（Array.forEach 与 Iterator.forEach）取各浏览器里最早支持的版本
  const instance = new Map<string, { keys: string[]; versions: Partial<Record<Browser, string>> }>();
  for (const [name, node] of Object.entries<any>(data.javascript.builtins)) {
    for (const [member, sub] of Object.entries<any>(node)) {
      if (member === '__compat' || !sub.__compat || GENERIC.has(member) || CUSTOM.has(member) || member.startsWith('@@')) continue;
      // 规范锚点区分静态方法（#sec-array.from）和实例方法（#sec-array.prototype.findlast）
      const spec = [sub.__compat.spec_url ?? ''].flat().join(' ').toLowerCase();
      if (!spec) continue;
      if (!spec.includes('.prototype.') && spec.includes(`${name.toLowerCase()}.${member.toLowerCase()}`)) { push(`javascript.builtins.${name}.${member}`, `${name}.${member}`, sub.__compat); continue; }
      const vs = versions(sub.__compat);
      const cur = instance.get(member);
      if (!cur) { instance.set(member, { keys: [`${name}.${member}`], versions: vs }); continue; }
      cur.keys.push(`${name}.${member}`);
      for (const b of BROWSERS) {
        const a = cur.versions[b], v = vs[b];
        if (!v || !a) { delete cur.versions[b]; continue; }
        if (a === 'never' || (v !== 'never' && cmp(v, a) < 0)) cur.versions[b] = v;
      }
    }
  }
  for (const [member, { keys, versions: vs }] of instance) out.push({ key: `javascript.builtins.${keys.join('/')}`, needle: `.${member}(`, versions: vs });
  return out;
}

export async function checkCompat(files: string[], targets = TARGETS) {
  const all = features(await loadData());
  const findings: Finding[] = [];
  const floor: Partial<Record<Browser, { v: string; by: string }>> = {};
  const raise = (name: string, vs: Partial<Record<Browser, string>>) => {
    for (const b of BROWSERS) {
      const v = vs[b];
      if (!v) continue;
      const cur = floor[b];
      if (v === 'never' ? cur?.v !== 'never' : cur?.v !== 'never' && (!cur || cmp(v, cur.v) > 0)) floor[b] = { v, by: name };
    }
  };
  const overTargets = (vs: Partial<Record<Browser, string>>) => BROWSERS.filter((b) => vs[b] && (vs[b] === 'never' || cmp(vs[b]!, targets[b]) > 0)).map((b) => `${b} ${vs[b]}`);
  for (const file of files) {
    const text = await Bun.file(file).text();
    const lines = text.split('\n');
    const locate = (idx: number) => { let n = 0, line = 0; for (; line < lines.length; line++) { if (n + lines[line]!.length >= idx) break; n += lines[line]!.length + 1; } return line + 1; };
    const seen = new Set<string>();
    const hit = (name: string, idx: number, vs: Partial<Record<Browser, string>>) => {
      if (seen.has(name)) return;
      seen.add(name);
      raise(name, vs);
      const over = overTargets(vs);
      if (over.length) findings.push({ feature: name, file, line: locate(idx), snippet: text.slice(Math.max(0, idx - 40), idx + 60).replace(/\s+/g, ' '), over });
    };
    for (const f of all) {
      const idx = text.indexOf(f.needle);
      // 前一个字符是标识符字符时不算（如 myAbortSignal.any）
      if (idx < 0 || (f.needle[0] !== '.' && /[\w$]/.test(text[idx - 1] ?? ''))) continue;
      hit(f.key, idx, f.versions);
    }
    for (const s of SYNTAX) { const m = s.re.exec(text); if (m) hit(s.name, m.index, s.versions); }
  }
  return { findings, floor };
}

if (import.meta.main) {
  const dist = new URL('../dist/', import.meta.url).pathname;
  const files = process.argv.slice(2).length ? process.argv.slice(2) : ['console.js', 'page-sdk.js', 'probe.js'].map((f) => dist + f);
  const { findings, floor } = await checkCompat(files);
  console.log('目标：' + BROWSERS.map((b) => `${b} ${TARGETS[b]}`).join('，'));
  console.log('产物实际需要：' + BROWSERS.map((b) => `${b} ${floor[b]?.v ?? '?'}（${floor[b]?.by ?? '-'}）`).join('\n              '));
  for (const f of findings) console.log(`✗ ${f.feature}  需要 ${f.over.join('、')}\n    ${f.file.replace(dist, 'dist/')}:${f.line}  …${f.snippet}…`);
  if (findings.length) { console.error(`\n${findings.length} 项超出目标浏览器`); process.exit(1); }
  console.log('通过');
}
