// 把本地技能发布到 GitHub 技能库：检查 → 生成要提交的文件 → 自动 fork（没有写权限时）、建分支、提交、开 PR。
// GitLab 见 publish-gitlab.ts，Gitee 企业版见 publish-gitee.ts；没有通用接口的平台备好文件，由用户自己提交。
// 所有内容先给用户看过、点了确认才会写。
import { staticAuditSkill } from './audit.ts';
import { codeRepoOf, resolveRegistryUrl, type CodeRepo } from './registry.ts';
import { EFFECT_LABEL } from './tools.ts';
import type { RegistrySkillItem, StoredSkill } from './types.ts';
import { tryAnalyze } from './verify.ts';

// ---------- 目标仓库 ----------

type TargetBase = { /** 技能库里填的地址 */ spec: string; /** registry.json 在仓库里的路径 */ path: string };
export type GitHubTarget = TargetBase & { kind: 'github'; owner: string; repo: string; branch: string };
export type PublishTarget =
  | GitHubTarget
  | (TargetBase & { kind: 'gitlab'; origin: string; project: string; branch: string })
  | (TargetBase & CodeRepo & { kind: 'gitee'; origin: string })
  /** 没有通用的提交接口：备好文件手动提交 */
  | (TargetBase & { kind: 'manual' });

export const targetName = (t: PublishTarget) => t.kind === 'github' ? `${t.owner}/${t.repo}（${t.branch}）`
  : t.kind === 'gitlab' || t.kind === 'gitee' ? `${new URL(t.origin).host}/${t.project}（${t.branch}）` : `${t.spec}（手动提交）`;
/** 发布出去是不是谁都能看到；自建平台按内部仓库对待。 */
export const isPublicTarget = (t: PublishTarget) => t.kind === 'github' || (t.kind === 'gitlab' && new URL(t.origin).hostname === 'gitlab.com');

/** 技能库地址对应的仓库；地址无效返回 null。 */
export function publishTarget(spec: string): PublishTarget | null {
  let url: URL;
  try { url = new URL(resolveRegistryUrl(spec)); } catch { return null; }
  if (url.hostname !== 'raw.githubusercontent.com') {
    const code = codeRepoOf(new URL(spec.trim()));
    if (code) return { kind: 'gitee', spec, origin: url.origin, ...code };
    const gitlab = /^\/(.+?)\/-\/raw\/([^/]+)\/(.+)$/.exec(url.pathname);
    if (!gitlab) return { kind: 'manual', spec, path: 'registry.json' };
    const [project, branch, path] = gitlab.slice(1).map(decodeURIComponent);
    return { kind: 'gitlab', spec, origin: url.origin, project: project!, branch: branch!, path: path! };
  }
  const [owner, repo, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const at = rest[0] === 'refs' && rest[1] === 'heads' ? rest.slice(2) : rest;
  if (!owner || !repo || at.length < 2) return null;
  return { kind: 'github', spec, owner, repo, branch: at[0]!, path: at.slice(1).join('/') };
}

// ---------- 发布前检查 ----------

export type PublishIssue = { level: 'block' | 'warn'; text: string };

const SECRETS: Array<[RegExp, string]> = [
  [/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|AKIA[0-9A-Z]{16}|xox[abp]-[\w-]{10,})/, '访问密钥'],
  [/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/, '登录令牌（JWT）'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, '私钥'],
  [/(?:password|passwd|pwd|secret|api_?key|access_?token|密码)["']?\s*[:=]\s*["'`][^"'`\s]{6,}["'`]/i, '写死的密码或密钥'],
];
const INTERNAL_HOST = /^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|[^.]+$)|\.(?:local|lan|internal|intra|intranet|corp|test)$/i;

const hostsIn = (text: string) => [...text.matchAll(/https?:\/\/(?:\*\.)?([a-z0-9.-]+)/gi)].map((m) => m[1]!.toLowerCase());

export function checkPublish(skill: Pick<StoredSkill, 'code' | 'matches' | 'world' | 'description'>, isPublic = true): PublishIssue[] {
  const block = (text: string): PublishIssue => ({ level: 'block', text });
  const warn = (text: string): PublishIssue => ({ level: 'warn', text });
  const info = tryAnalyze(skill.code);
  if (!info) return [block('代码有语法或结构错误，先修好再发布')];
  const issues: PublishIssue[] = [];
  for (const [pattern, what] of SECRETS) if (pattern.test(skill.code)) issues.push(block(`代码里疑似有${what}，发布后会泄露，请先删掉`));
  if (!skill.description.trim()) issues.push(block('还没有简介，别人看不出这个技能做什么'));

  const internal = !isPublic ? [] : [...new Set([...skill.matches, skill.code].flatMap(hostsIn).filter((h) => INTERNAL_HOST.test(h)))];
  if (internal.length) issues.push(warn(`包含内部地址：${internal.slice(0, 4).join('、')}。发布后所有人可见，别人也用不了`));
  if (isPublic && (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(skill.code) || /(?<!\d)1[3-9]\d{9}(?!\d)/.test(skill.code))) issues.push(warn('代码里有邮箱或手机号，确认可以公开'));
  const unguarded = Object.entries(info.actions).filter(([, a]) => a.confirm && a.sideEffect !== 'write').map(([name]) => name);
  if (unguarded.length) issues.push(warn(`${unguarded.join('、')} 写了确认内容，但没标成 write：别人使用时会直接执行，不会先确认`));
  for (const f of staticAuditSkill(skill.code, skill.matches, skill.world).findings) issues.push(warn(f.detail));
  if (!info.scenes.length) issues.push(warn('没有使用场景，别人安装后可能不知道怎么用'));
  return issues;
}

// ---------- 版本 ----------

const parts = (v: string) => (/^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim()) ?? []).slice(1).map(Number);
export const validVersion = (v: string) => parts(v).length === 3;
export function newerVersion(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
/** 建议的版本号：本地的已经更新就用本地的，否则在线上版本上加一个小版本。 */
export function suggestVersion(local: string, published?: string): string {
  if (!published) return validVersion(local) ? local : '0.1.0';
  if (validVersion(local) && newerVersion(local, published)) return local;
  const [major = 0, minor = 1, patch = 0] = parts(published);
  return `${major}.${minor}.${patch + 1}`;
}

// ---------- GitHub ----------

export class GitHubError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

type Api = <T = any>(method: string, path: string, body?: unknown) => Promise<T>;

export function githubApi(token: string, fetcher: typeof fetch = fetch): Api {
  return async (method, path, body) => {
    const res = await fetcher(`https://api.github.com${path}`, {
      method, cache: 'no-store', credentials: 'omit',
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => null) as any;
    if (res.ok) return data;
    const detail = [data?.message, ...(data?.errors ?? []).map((e: any) => e?.message ?? e?.code)].filter(Boolean).join('；');
    const hint = res.status === 401 ? 'Token 无效或已过期，请重新生成'
      : res.status === 403 && /rate limit/i.test(detail) ? 'GitHub 请求太频繁，稍后再试'
      : res.status === 403 ? 'Token 权限不够，公开仓库需要 public_repo 权限，私有仓库需要 repo 权限' : '';
    throw new GitHubError(res.status, [hint, detail || `GitHub 返回 ${res.status}`].filter(Boolean).join('：'));
  };
}

export const decodeBase64 = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
const repoPath = (full: string) => `/repos/${full.split('/').map(encodeURIComponent).join('/')}`;
const filePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

export type PublishPlan = {
  target: PublishTarget;
  user: { login: string; id: number };
  /** 没有写权限，要先 fork */
  fork: boolean;
  /** 同一个技能已经有没合并的 PR：在它上面追加提交 */
  openPr?: { number: number; url: string };
  existing?: RegistrySkillItem;
  /** 已发布的代码（更新时） */
  publishedCode?: string;
  entry: string;
  registryText: string;
  /** 新提交的父提交和基准树 */
  parent: string;
  branch: string;
  gitlab?: { project: number; source: number };
  gitee?: { project: number };
};
export type PublishResult = { url: string; created: boolean; reason?: string };

export const branchOf = (id: string) => `mindwire/skill-${id}`;

/** 技能在 registry.json 里的位置。已有条目沿用它的文件；路径会跳出目录的不认。 */
export function locateSkill(registryText: string, registryPath: string, id: string): { existing?: RegistrySkillItem; entry: string; dir: string } {
  const skills = (JSON.parse(registryText).skills as RegistrySkillItem[] | undefined) ?? [];
  const existing = skills.find((s) => s?.id === id);
  // 新技能跟着库里已有技能的目录习惯放，比如 skills/<id>/skill.js
  const suffix = (s: RegistrySkillItem) => `${s.id}/skill.js`;
  const sibling = skills.find((s) => typeof s?.entry === 'string' && /^(?:[\w-]+\/)*$/.test(s.entry.slice(0, -suffix(s).length)) && s.entry.endsWith(suffix(s)));
  const prefix = sibling ? sibling.entry.slice(0, -suffix(sibling).length) : '';
  const entry = existing && !/^https?:|^\/|(^|\/)\.\.(\/|$)/i.test(existing.entry) ? existing.entry : `${prefix}${id}/skill.js`;
  return { ...(existing ? { existing } : {}), entry, dir: registryPath.includes('/') ? registryPath.slice(0, registryPath.lastIndexOf('/') + 1) : '' };
}

/** 只读：看看会新增还是更新、要不要 fork、有没有没合并的 PR。 */
export async function planPublish(api: Api, target: GitHubTarget, skill: Pick<StoredSkill, 'id'>): Promise<PublishPlan> {
  const user = await api('GET', '/user');
  const upstream = `${target.owner}/${target.repo}`;
  const repo = await api('GET', repoPath(upstream)).catch((err) => {
    throw err instanceof GitHubError && err.status === 404 ? new Error(`找不到仓库 ${upstream}，或者 Token 没有权限访问它（私有仓库需要 repo 权限）`) : err;
  });
  const fork = !repo.permissions?.push;
  let branch = branchOf(skill.id);
  const prs = await api<any[]>('GET', `${repoPath(upstream)}/pulls?state=open&base=${encodeURIComponent(target.branch)}&head=${encodeURIComponent(`${fork ? user.login : target.owner}:${branch}`)}`);
  const pr = prs[0];
  const parent: string = pr?.head?.sha ?? (await api('GET', `${repoPath(upstream)}/git/ref/heads/${filePath(target.branch)}`)).object.sha;
  // 之前用过的同名分支（PR 已合并或关闭）不去动它，换一个名字
  if (!pr) branch = `${branch}-${Date.now().toString(36)}`;

  const source = pr?.head?.repo?.full_name ?? upstream;
  const read = async (path: string) => decodeBase64((await api('GET', `${repoPath(source)}/contents/${filePath(path)}?ref=${parent}`)).content);
  const registryText = await read(target.path).catch((err) => {
    throw err instanceof GitHubError && err.status === 404 ? new Error(`${upstream} 的 ${target.branch} 分支里没有 ${target.path}`) : err;
  });
  const { existing, entry, dir } = locateSkill(registryText, target.path, skill.id);
  const publishedCode = existing ? await read(dir + entry).catch(() => undefined) : undefined;
  return {
    target, user: { login: user.login, id: user.id }, fork, entry, registryText, parent, branch,
    ...(pr ? { openPr: { number: pr.number, url: pr.html_url } } : {}),
    ...(existing ? { existing } : {}), ...(publishedCode !== undefined ? { publishedCode } : {}),
  };
}

/** 生成文件只需要这些 */
export type FilePlan = Pick<PublishPlan, 'target' | 'entry' | 'registryText' | 'existing'> & { user?: PublishPlan['user'] };
export type PublishInput = { skill: StoredSkill; version: string; note: string };

/** 要提交的文件。registry.json 只动这一条，其他内容原样保留。 */
export function publishFiles(plan: FilePlan, { skill, version }: PublishInput): Array<{ path: string; content: string }> {
  const registry = JSON.parse(plan.registryText);
  if (!Array.isArray(registry.skills)) throw new Error('registry.json 缺少 skills 数组');
  const old = plan.existing;
  const item = {
    ...old, id: skill.id, name: skill.name, description: skill.description, matches: skill.matches, version, entry: plan.entry,
    world: skill.world, ...(old?.author ?? plan.user?.login ? { author: old?.author ?? plan.user?.login } : {}),
  };
  const at = registry.skills.findIndex((s: any) => s?.id === skill.id);
  if (at >= 0) registry.skills[at] = item; else registry.skills.push(item);
  const { dir } = locateSkill(plan.registryText, plan.target.path, skill.id);
  return [
    { path: dir + plan.entry, content: `${skill.code.trim()}\n` },
    { path: plan.target.path, content: `${JSON.stringify(registry, null, 2)}\n` },
  ];
}

/** 文字里的 @ 会通知到真实的 GitHub 用户，拆开它。 */
const plain = (s: string) => s.replace(/@(?=\w)/g, '@​');

export function pullRequestText(plan: Pick<PublishPlan, 'target' | 'existing'>, { skill, version, note }: PublishInput): { title: string; body: string } {
  const info = tryAnalyze(skill.code);
  const cell = (s: string) => plain(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  const lines = [
    plain(skill.description), '',
    ...(note.trim() ? ['### 这次改了什么', '', plain(note.trim()), ''] : []),
    `- 技能 ID：\`${skill.id}\``,
    `- 版本：${plan.existing ? `${plan.existing.version} → ` : ''}${version}`,
    `- 适用网址：${skill.matches.map((m) => `\`${m}\``).join('、')}`,
    `- 执行环境：${skill.world}`, '',
    '### 动作', '', '| 动作 | 类型 | 说明 |', '| --- | --- | --- |',
    ...Object.entries(info?.actions ?? {}).map(([name, a]) => `| \`${name}\` | ${EFFECT_LABEL[a.sideEffect as keyof typeof EFFECT_LABEL] ?? a.sideEffect} | ${cell(a.description)} |`),
    ...(info?.scenes.length ? ['', '### 使用场景', '', ...info.scenes.map((s) => `- **${cell(s.label)}**：${cell(s.prompt)}`)] : []),
  ];
  const issues = checkPublish(skill, isPublicTarget(plan.target));
  if (issues.length) lines.push('', '### 请审查时留意', '', ...issues.map((i) => `- ${plain(i.text)}`));
  return { title: plan.existing ? `更新技能：${plain(skill.name)} v${version}` : `新增技能：${plain(skill.name)}`, body: lines.join('\n') };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 真正写入 GitHub。返回 PR 地址；提交已经推上去、只差开 PR 时，返回打开就能手动创建的地址。 */
export async function publish(api: Api, plan: PublishPlan, input: PublishInput, onStep: (text: string) => void = () => {}, wait = sleep): Promise<PublishResult> {
  const { user, branch } = plan;
  const target = plan.target as GitHubTarget;
  const upstream = `${target.owner}/${target.repo}`;
  let head = upstream;
  if (plan.fork) {
    onStep('正在准备你的 fork…');
    head = (await api('POST', `${repoPath(upstream)}/forks`, { default_branch_only: true })).full_name; // 已经 fork 过会直接返回它
    for (let i = 0; ; i++) { // 新建的 fork 要过一会儿才能用
      try { await api('GET', `${repoPath(head)}/git/ref/heads/${filePath(target.branch)}`); break; } catch (err) {
        if (!(err instanceof GitHubError) || ![404, 409].includes(err.status) || i >= 15) throw err;
        await wait(2_000);
      }
    }
  }

  onStep('正在提交文件…');
  const { title, body } = pullRequestText(plan, input);
  const at = repoPath(head);
  const author = { name: user.login, email: `${user.id}+${user.login}@users.noreply.github.com` }; // 不公开用户的真实邮箱
  const commit = async () => {
    const base = await api('GET', `${at}/git/commits/${plan.parent}`);
    const tree = await api('POST', `${at}/git/trees`, {
      base_tree: base.tree.sha,
      tree: publishFiles(plan, input).map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
    });
    return (await api('POST', `${at}/git/commits`, { message: title, tree: tree.sha, parents: [plan.parent], author })).sha as string;
  };
  const sha = await commit().catch(async (err) => {
    // fork 落后太多，还没有上游的最新提交：先同步再试一次
    if (!plan.fork || !(err instanceof GitHubError) || ![404, 409, 422].includes(err.status)) throw err;
    onStep('正在同步你的 fork…');
    await api('POST', `${at}/merge-upstream`, { branch: target.branch });
    return commit();
  });
  if (plan.openPr) {
    await api('PATCH', `${at}/git/refs/heads/${filePath(branch)}`, { sha, force: false });
    await api('PATCH', `${repoPath(upstream)}/pulls/${plan.openPr.number}`, { title, body }).catch(() => {});
    return { url: plan.openPr.url, created: true };
  }
  await api('POST', `${at}/git/refs`, { ref: `refs/heads/${branch}`, sha });

  onStep('正在创建 PR…');
  const headOwner = head.split('/')[0]!;
  try {
    const pr = await api('POST', `${repoPath(upstream)}/pulls`, { title, body, head: `${headOwner}:${branch}`, base: target.branch, ...(plan.fork ? { maintainer_can_modify: true } : {}) });
    return { url: pr.html_url, created: true };
  } catch (err) {
    const url = `https://github.com/${upstream}/compare/${encodeURIComponent(target.branch)}...${headOwner}:${filePath(branch)}?${new URLSearchParams({ expand: '1', title })}`;
    return { url, created: false, reason: (err as Error).message };
  }
}

// ---------- Token ----------

/** 各平台的 Token 分开存，互不混用。 */
const tokenKey = (t: PublishTarget) => `mw.ext.publish.token:${t.kind === 'gitlab' ? t.origin : 'github'}`;

export const tokenUrl = (t: PublishTarget) => t.kind === 'gitlab'
  ? `${t.origin}/-/user_settings/personal_access_tokens?${new URLSearchParams({ name: 'MindWire 发布技能', scopes: 'api' })}`
  : `https://github.com/settings/tokens/new?${new URLSearchParams({ scopes: 'public_repo', description: 'MindWire 发布技能' })}`;

/** 默认只放内存，关掉浏览器就没了；勾了「记住」才落盘。 */
export async function saveToken(t: PublishTarget, token: string, remember: boolean): Promise<void> {
  await clearToken(t);
  await (remember ? chrome.storage.local : chrome.storage.session).set({ [tokenKey(t)]: token });
}
export async function loadToken(t: PublishTarget): Promise<string> {
  const key = tokenKey(t);
  const [session, local] = await Promise.all([chrome.storage.session.get(key), chrome.storage.local.get(key)]);
  return String(session[key] ?? local[key] ?? '');
}
export async function clearToken(t: PublishTarget): Promise<void> {
  await Promise.all([chrome.storage.session.remove(tokenKey(t)), chrome.storage.local.remove(tokenKey(t))]);
}
