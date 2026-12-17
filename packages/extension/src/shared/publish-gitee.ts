// 发布到 Gitee 企业版（地址形如 https://<host>/<空间>/_code/<仓库>）：
// 和网页上操作走同一套接口，用浏览器里的登录状态，不需要 Token。
import { GitHubError as ApiError, branchOf, locateSkill, publishFiles, pullRequestText, type PublishInput, type PublishPlan, type PublishResult, type PublishTarget } from './publish.ts';
import type { StoredSkill } from './types.ts';

type GiteeTarget = Extract<PublishTarget, { kind: 'gitee' }>;
type Api = <T = any>(method: string, path: string, body?: unknown) => Promise<T>;
const enc = encodeURIComponent;

const repoApi = (t: GiteeTarget) => `/${t.project}/-`;
const blobPath = (t: GiteeTarget, branch: string, path?: string) => `${repoApi(t)}/${enc(`heads/${branch}`)}/blobs${path === undefined ? '' : `?path=${enc(path)}`}`;
export const giteeWeb = (t: GiteeTarget, page = 'code') => `${t.origin}/${t.space}/_code/${t.project}/-/${page}`;

export function giteeApi(origin: string, fetcher: typeof fetch = fetch): Api {
  return async (method, path, body) => {
    const res = await fetcher(`${origin}/api/code/api${path}`, {
      method, cache: 'no-store', credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* 网页或空内容 */ }
    if (res.status === 401 || (!data && /^\s*</.test(text))) throw new ApiError(401, `请先在浏览器里登录 ${new URL(origin).host}，再重试`);
    if (res.ok) return data ?? {};
    // 有的错误 HTTP 状态是 500，真正的状态在 code 里
    const status = Number(data?.code) >= 400 ? Number(data.code) : res.status;
    throw new ApiError(status, [status === 403 ? '没有权限' : '', data?.message || `平台返回 ${res.status}`].filter(Boolean).join('：'));
  };
}

type Blob = { raw_content: string; encoding?: string; commit?: { id?: string }; [key: string]: unknown };
const readBlob = (api: Api, t: GiteeTarget, branch: string, path: string): Promise<Blob | undefined> =>
  api<Blob>('GET', blobPath(t, branch, path)).catch((err) => {
    if (err instanceof ApiError && err.status === 404 && !/branch/i.test(err.message)) return undefined;
    throw err;
  });

/** 只读。 */
export async function planGitee(api: Api, target: GiteeTarget, skill: Pick<StoredSkill, 'id'>): Promise<PublishPlan> {
  const [{ user }, project] = await Promise.all([
    api('GET', `/enterprises/${enc(target.space)}/information?program_uuid=`),
    api('GET', repoApi(target)).catch((err) => { throw err instanceof ApiError && err.status === 404 ? new Error(`找不到仓库 ${target.project}，或者你没有权限访问`) : err; }),
  ]);
  if (!user?.username) throw new Error(`请先在浏览器里登录 ${new URL(target.origin).host}，再重试`);
  if (project.permissions?.can_create_branch === false) throw new Error(`你没有在 ${target.project} 建分支的权限，不能自动提交。可以找仓库管理员开通，或者改为手动提交`);

  const name = branchOf(skill.id);
  const pulls = await api('GET', `${repoApi(target)}/pull_requests?state=opened&page=1&per_page=100`);
  const mine = ((pulls.data?.list ?? []) as any[]).find((p) => p?.author?.username === user.username && p.target_branch === target.branch
    && typeof p.source_branch === 'string' && (p.source_branch === name || p.source_branch.startsWith(`${name}--`)));
  const base = mine?.source_branch ?? target.branch;

  const registry = await readBlob(api, target, base, target.path);
  if (!registry) throw new Error(`${target.project} 的 ${base} 分支里没有 ${target.path}`);
  const { existing, entry, dir } = locateSkill(registry.raw_content, target.path, skill.id);
  const code = await readBlob(api, target, base, dir + entry);
  return {
    target, user: { login: user.username, id: user.id }, fork: false, entry, registryText: registry.raw_content, parent: base,
    branch: mine ? base : `${name}--${Date.now().toString(36)}`, gitee: { project: project.id },
    ...(mine ? { openPr: { number: mine.iid, url: giteeWeb(target, `pull_requests/${mine.iid}`) } } : {}),
    ...(existing ? { existing } : {}), ...(code ? { publishedCode: code.raw_content } : {}),
  };
}

export async function publishGitee(api: Api, plan: PublishPlan, input: PublishInput, onStep: (text: string) => void = () => {}): Promise<PublishResult> {
  const target = plan.target as GiteeTarget;
  const { branch } = plan;
  const { title, body } = pullRequestText(plan, input);

  // 接口按整个文件覆盖：核对之后有人改过索引的话，接着提交会把对方的改动冲掉。
  const latest = await readBlob(api, target, plan.parent, target.path);
  if (latest?.raw_content !== plan.registryText) throw new Error('技能库刚刚有人更新过，请关掉这个窗口再点一次「发布」');

  if (!plan.openPr) {
    onStep('正在新建分支…');
    await api('POST', `${repoApi(target)}/branches`, {
      ref: `heads/${target.branch}`, name: branch, branch_prefix: '', description: title, target_arr: [], jira_issue: [], cardProjectName: '',
    }).catch(async (err) => {
      // 分支名带时间戳，已经存在就是上次没走完留下的，接着用
      if (!await readBlob(api, target, branch, target.path).catch(() => undefined)) throw err;
    });
  }

  onStep('正在提交文件…');
  for (const file of publishFiles(plan, input)) {
    const old = await readBlob(api, target, branch, file.path);
    if (old?.raw_content === file.content) continue;
    const name = file.path.split('/').pop()!;
    if (!old) {
      await api('POST', blobPath(target, branch), {
        branch_name: branch, path: file.path.slice(0, -name.length - 1), file_name: name, file_path: file.path, content: file.content, commit_message: title, extended_information: '',
      });
    } else {
      await api('PUT', blobPath(target, branch), {
        name, path: file.path, raw_content: old.raw_content, content: file.content, commit_message: title,
        encoding: old.encoding, commit: old.commit, last_commit_sha: old.commit?.id,
      });
    }
  }
  if (plan.openPr) return { url: plan.openPr.url, created: true };

  onStep('正在创建 PR…');
  const project = plan.gitee!.project;
  const query = { source_branch: branch, target_branch: target.branch, source_full_path: target.project, source_project_id: String(project), target_project_id: String(project) };
  try {
    // 仓库设置的默认审批人和合并方式照常带上，和网页上新建时一样
    const defaults = await api('GET', `${repoApi(target)}/pull_requests/new?${new URLSearchParams(query)}`).catch(() => ({}));
    const ids = (list: any, org: boolean) => (Array.isArray(list) ? list : []).filter((r) => (r?.assign_type === 'organization') === org).map((r) => r.id);
    const pr = await api('POST', `${repoApi(target)}/pull_requests`, {
      ...query, source_project_id: project, target_project_id: project, state: 'opened', title, body, label_ids: [],
      primary_reviewer_ids: ids(defaults.primary_reviewers, false), primary_reviewer_org_ids: ids(defaults.primary_reviewers, true), primary_reviewer_num: Number(defaults.primary_reviewer_num) || 0,
      general_reviewer_ids: ids(defaults.general_reviewers, false), general_reviewer_org_ids: ids(defaults.general_reviewers, true), general_reviewer_num: Number(defaults.general_reviewer_num) || 0,
      issue_ids: [], target_arr: [], title_arr: [], url_arr: [], default_merge_type: defaults.pull_request?.default_merge_type ?? '', prune_branch: true,
    });
    if (!pr.iid) throw new Error('平台没有返回 PR 编号');
    return { url: giteeWeb(target, `pull_requests/${pr.iid}`), created: true };
  } catch (err) {
    return { url: giteeWeb(target, `pull_requests/new?${new URLSearchParams({ source_branch: branch, target_branch: target.branch, title })}`), created: false, reason: (err as Error).message };
  }
}
