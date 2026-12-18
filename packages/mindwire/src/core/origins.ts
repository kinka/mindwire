// 业务页 origin 名单：除了完整 origin，也支持 CSP 同款的通配写法，业务多了不用一个个登记。
//   https://crm.example.com        只认这一个（默认端口写不写都一样）
//   https://*.example.com          example.com 的任意子域（不含 example.com 本身），默认端口
//   https://*.example.com:*        同上，任意端口
//   http://localhost:*             这个主机的任意端口
// 必须写协议；同一份规则既用于校验 postMessage 来源，也原样写进 CSP 的 frame-ancestors / frame-src。

const RULE = /^(https?):\/\/(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::(\d{1,5}|\*))?$/i;
const DEFAULT_PORT: Record<string, string> = { http: '80', https: '443' };

type Parsed = { scheme: string; wildcard: boolean; host: string; port: string };

function parse(text: string): Parsed | undefined {
  const m = RULE.exec(text.trim().replace(/\/+$/, ''));
  if (!m) return undefined;
  const scheme = m[1]!.toLowerCase();
  return { scheme, wildcard: !!m[2], host: m[3]!.toLowerCase(), port: m[4] ?? DEFAULT_PORT[scheme]! };
}

/** 规则写得对不对；不对时返回原因（给启动参数校验用）。 */
export function checkOriginRule(rule: string): string | undefined {
  return parse(rule) ? undefined : `不是有效的 origin 规则：${rule}（例：https://crm.example.com、https://*.example.com、https://*.example.com:*）`;
}

/** origin 是否命中名单；'*' 表示不限（只用于本地演示）。 */
export function originAllowed(origin: string, rules: readonly string[] | '*'): boolean {
  if (rules === '*') return true;
  let url: URL;
  try { url = new URL(origin); } catch { return false; }
  if (url.origin !== origin) return false; // 'null'、带路径之类的都不算
  const scheme = url.protocol.slice(0, -1);
  const host = url.hostname.toLowerCase();
  const port = url.port || DEFAULT_PORT[scheme];
  return rules.some((text) => {
    const rule = parse(text);
    if (!rule || rule.scheme !== scheme) return false;
    if (rule.port !== '*' && rule.port !== port) return false;
    return rule.wildcard ? host.endsWith(`.${rule.host}`) : host === rule.host;
  });
}
