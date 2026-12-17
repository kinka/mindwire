// 共享技能库（GitHub / 内部 GitLab / 自定义 Raw HTTPS）解析与按需拉取。
// 仅在用户主动点击「刷新 / 安装 / 更新」时发起请求，绝不后台静默拉取执行。
import { normalizeMatches } from './match.ts';
import type { RegistryManifest, RegistrySkillItem } from './types.ts';

const GH_SPEC_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:@([A-Za-z0-9_./-]+))?$/;
const GITLAB_TREE_RE = /^\/(.+?)\/-\/(?:tree|blob)\/([^/]+)(?:\/.*)?$/;
const GITLAB_RAW_RE = /^\/(.+?)\/-\/raw\/([^/]+)\/(.+)$/;
const CODE_PLATFORM_RE = /^\/([^/]+)\/_code\/(.+?)(?:\/-(?:\/(.*))?)?$/;

export type CodeRepo = { /** 地址里 _code 前面那段 */ space: string; project: string; branch: string; /** registry.json 在仓库里的路径 */ path: string };
/**
 * Gitee 企业版的仓库地址，从浏览器地址栏复制哪种都认：仓库首页、分支或目录页、registry.json 的文件页，
 * 以及手写的「仓库地址/registry.json」（它返回的是网页外壳，不是文件内容）。不是这种地址返回 null。
 */
export function codeRepoOf(url: URL): CodeRepo | null {
  const m = CODE_PLATFORM_RE.exec(url.pathname.replace(/\/+$/, ''));
  if (!m) return null;
  let project = decodeURIComponent(m[2]!);
  let path = url.searchParams.get('path') ?? '';
  if (m[3] === undefined && project.endsWith('.json')) {
    path = project.slice(project.lastIndexOf('/') + 1);
    project = project.slice(0, -path.length - 1);
  }
  const ref = /^(?:code|tree|blob)\/([^/]+)/.exec(m[3] ?? '')?.[1];
  return {
    space: decodeURIComponent(m[1]!), project: project.replace(/\.git$/i, ''),
    branch: ref ? decodeURIComponent(ref).replace(/^heads\//, '') : 'master',
    path: path.endsWith('.json') ? path.replace(/^\/+/, '') : 'registry.json',
  };
}

/**
 * 把仓库规格解析为 registry.json 的原始 URL：
 * - "owner/repo" → https://raw.githubusercontent.com/owner/repo/main/registry.json
 * - "owner/repo@branch" → https://raw.githubusercontent.com/owner/repo/branch/registry.json
 * - "https://gitlab.example.com/group/repo" → https://gitlab.example.com/group/repo/-/raw/main/registry.json
 * - "https://gitlab.example.com/group/repo/-/tree/master" → https://gitlab.example.com/group/repo/-/raw/master/registry.json
 * - "https://code.example.com/<空间>/_code/group/repo" → 该平台读取文件的接口（见 codeRepoOf）
 * - "https://.../registry.json" → 原样返回
 */
export function resolveRegistryUrl(spec: string): string {
  const trimmed = spec.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const u = new URL(trimmed);
    const pathname = u.pathname.replace(/\/+$/, '');
    const code = codeRepoOf(u);
    if (code) {
      return `${u.origin}/api/code/api/${code.project}/-/heads%2F${encodeURIComponent(code.branch)}/blobs?path=${encodeURIComponent(code.path)}`;
    }
    if (pathname.endsWith('.json')) return u.href;

    // GitLab 网页地址（/-/tree/<branch> 或 /-/blob/<branch>/...）
    const treeMatch = GITLAB_TREE_RE.exec(pathname);
    if (treeMatch) {
      const [, projectPath, branch] = treeMatch;
      return `${u.origin}/${projectPath}/-/raw/${branch}/registry.json`;
    }

    // 裸 GitLab 仓库地址（支持可选 .git 后缀与 @branch 后缀）
    const cleanPath = pathname.replace(/\.git$/i, '');
    const branchMatch = /^(.+?)@([A-Za-z0-9_./-]+)$/.exec(cleanPath);
    if (branchMatch) {
      return `${u.origin}${branchMatch[1]}/-/raw/${branchMatch[2]}/registry.json`;
    }
    return `${u.origin}${cleanPath}/-/raw/main/registry.json`;
  }

  const m = GH_SPEC_RE.exec(trimmed);
  if (!m) {
    throw new Error(`无效的技能库地址：${spec}（请使用 owner/repo@branch、GitLab 仓库 URL 或 https://.../registry.json）`);
  }
  const [, owner, repo, branch = 'main'] = m;
  return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/registry.json`;
}

/** 解析技能源码文件的绝对 URL。 */
export function resolveSkillEntryUrl(registryUrl: string, entry: string): string {
  const cleanEntry = entry.trim();
  if (/^https?:\/\//i.test(cleanEntry)) return cleanEntry;
  const u = new URL(registryUrl);
  if (u.pathname.endsWith('/blobs') && u.searchParams.has('path')) {
    const next = new URL(u.href);
    // 入口相对 registry.json 所在目录
    next.searchParams.set('path', decodeURIComponent(new URL(cleanEntry.replace(/^\/+/, ''), `http://x/${u.searchParams.get('path')}`).pathname.slice(1)));
    return next.href;
  }
  return new URL(cleanEntry, registryUrl).href;
}

/**
 * 若提供了私有仓库 Token 且目标为 GitLab `/-/raw/<branch>/<file>` 地址，
 * 自动转为标准 GitLab API v4 Raw 接口（私有库对 API v4 + PRIVATE-TOKEN 支持最稳定）。
 */
export function toAuthenticatedRequest(url: string, token?: string): { url: string; init: RequestInit } {
  const cleanToken = token?.trim();
  if (!cleanToken) {
    return { url, init: { cache: 'no-store', credentials: 'include' } };
  }
  const u = new URL(url);
  const glRaw = GITLAB_RAW_RE.exec(u.pathname);
  if (glRaw) {
    const [, projectPath, branch, filePath] = glRaw;
    const apiUrl = `${u.origin}/api/v4/projects/${encodeURIComponent(projectPath!)}/repository/files/${encodeURIComponent(filePath!)}/raw?ref=${encodeURIComponent(branch!)}`;
    return {
      url: apiUrl,
      init: {
        cache: 'no-store',
        headers: { 'PRIVATE-TOKEN': cleanToken },
      },
    };
  }
  return {
    url,
    init: {
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'PRIVATE-TOKEN': cleanToken,
      },
    },
  };
}

/** 校验并清洗 registry.json 结构。 */
export function parseRegistryManifest(raw: unknown): RegistryManifest {
  if (!raw || typeof raw !== 'object') throw new Error('registry.json 格式错误：根节点必须是对象');
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.skills)) throw new Error('registry.json 缺少 skills 数组');

  const skills: RegistrySkillItem[] = [];
  for (const item of obj.skills) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const id = typeof s.id === 'string' ? s.id.trim() : '';
    const name = typeof s.name === 'string' ? s.name.trim() : id;
    const entry = typeof s.entry === 'string' ? s.entry.trim() : '';
    const matches = Array.isArray(s.matches) ? normalizeMatches(s.matches.map(String)) : [];
    if (!id || id.startsWith('_') || !entry || !matches.length) continue;
    skills.push({
      id,
      name: name || id,
      description: typeof s.description === 'string' ? s.description : '',
      matches,
      version: typeof s.version === 'string' && s.version.trim() ? s.version.trim() : '0.1.0',
      entry,
      world: s.world === 'MAIN' ? 'MAIN' : 'USER_SCRIPT',
      author: typeof s.author === 'string' ? s.author : undefined,
      tags: Array.isArray(s.tags) ? s.tags.map(String) : undefined,
    });
  }

  return {
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'MindWire Skills',
    description: typeof obj.description === 'string' ? obj.description : undefined,
    skills,
  };
}

export type FetchRegistryOptions = {
  token?: string;
  fetcher?: typeof fetch;
};

/** 读文件却拿到网页：地址不是文件直链，或者被带到了登录页。 */
function rejectHtml(text: string, url: string): void {
  if (/^\s*<(?:!doctype|html|head|\?xml)/i.test(text)) {
    throw new Error(`拿到的是网页，不是文件内容。请先在浏览器里登录 ${new URL(url).host}；已经登录的话，检查技能库地址，可以直接复制仓库首页的地址`);
  }
}

/** 兼容直接返回纯文本或返回 `{ raw_content: string }` 包裹体的代码平台接口。 */
function unwrapRawText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { raw_content?: unknown };
      if (typeof parsed.raw_content === 'string') return parsed.raw_content;
    } catch { /* 不是 JSON，原样返回 */ }
  }
  return text;
}

export async function fetchRegistry(spec: string, options: FetchRegistryOptions = {}): Promise<{ url: string; manifest: RegistryManifest; text: string }> {
  const fetcher = options.fetcher ?? fetch;
  const rawUrl = resolveRegistryUrl(spec);
  const req = toAuthenticatedRequest(rawUrl, options.token);
  const res = await fetcher(req.url, req.init);
  if (!res.ok) throw new Error(`拉取技能库失败 (${res.status}): ${rawUrl}`);
  const text = unwrapRawText(await res.text());
  rejectHtml(text, rawUrl);
  let data: unknown;
  try { data = JSON.parse(text); } catch (err) { throw new Error(`registry.json 不是有效的 JSON：${(err as Error).message}`); }
  return { url: rawUrl, manifest: parseRegistryManifest(data), text };
}

export async function fetchSkillCode(registryUrl: string, entry: string, options: FetchRegistryOptions = {}): Promise<string> {
  const fetcher = options.fetcher ?? fetch;
  const rawUrl = resolveSkillEntryUrl(registryUrl, entry);
  const req = toAuthenticatedRequest(rawUrl, options.token);
  const res = await fetcher(req.url, req.init);
  if (!res.ok) throw new Error(`拉取技能源码失败 (${res.status}): ${rawUrl}`);
  const code = unwrapRawText(await res.text());
  rejectHtml(code, rawUrl);
  return code;
}
