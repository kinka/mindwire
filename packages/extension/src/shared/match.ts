// Chrome match pattern 匹配与规范化工具（纯函数，无浏览器依赖，方便单测）。

const PATTERN_RE = /^(\*|https?):\/\/(\*|\*\.[^/*]+|[^/*]+)(\/.*)$/;

/** 校验 Chrome match pattern 是否合法（用于 chrome.userScripts / chrome.scripting）。 */
export function isValidMatchPattern(pattern: string): boolean {
  if (pattern === '<all_urls>') return true;
  return PATTERN_RE.test(pattern.trim());
}

/** 清理并去重 match patterns；非法项会被过滤掉。 */
export function normalizeMatches(patterns: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of patterns) {
    const p = raw.trim();
    if (!p || !isValidMatchPattern(p) || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/** 从当前页面 URL 生成默认的站点级 match pattern，例如 https://app.example.com/*。 */
export function defaultMatchForUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.origin}/*`;
  } catch {
    return null;
  }
}

/** 判断给定 URL 是否命中一个 Chrome match pattern。 */
export function matchesPattern(url: string, pattern: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (pattern === '<all_urls>') return true;

  const m = PATTERN_RE.exec(pattern.trim());
  if (!m) return false;
  const [, scheme, hostSpec, pathSpec] = m;

  if (scheme !== '*' && `${scheme}:` !== u.protocol) return false;

  // Host 匹配（含可选端口）
  if (hostSpec !== '*') {
    const targetHost = u.port ? `${u.hostname}:${u.port}` : u.hostname;
    if (hostSpec!.startsWith('*.')) {
      const suffix = hostSpec!.slice(2).toLowerCase();
      const h = u.hostname.toLowerCase();
      if (h !== suffix && !h.endsWith(`.${suffix}`)) return false;
    } else if (hostSpec!.includes(':')) {
      if (targetHost.toLowerCase() !== hostSpec!.toLowerCase()) return false;
    } else if (u.hostname.toLowerCase() !== hostSpec!.toLowerCase()) {
      return false;
    }
  }

  // Path + search 通配符匹配
  const escaped = pathSpec!.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  const pathWithSearch = u.pathname + u.search;
  return new RegExp(`^${escaped}$`).test(pathWithSearch);
}

/** 判断 URL 是否命中任一 match pattern。 */
export function matchesAny(url: string, patterns: string[]): boolean {
  return patterns.some((p) => matchesPattern(url, p));
}
