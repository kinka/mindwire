// 发布到 GitLab（含自建）：流程和 GitHub 一样，用 API v4 提交文件并开 MR。
import { GitHubError as ApiError, branchOf, decodeBase64, locateSkill, publishFiles, pullRequestText, type PublishInput, type PublishPlan, type PublishResult, type PublishTarget } from './publish.ts';
import type { StoredSkill } from './types.ts';

type GitLabTarget = Extract<PublishTarget, { kind: 'gitlab' }>;
type Api = <T = any>(method: string, path: string, body?: unknown) => Promise<T>;
const enc = encodeURIComponent;
/** Developer 及以上才能推分支 */
const CAN_PUSH = 30;

export function gitlabApi(origin: string, token: string, fetcher: typeof fetch = fetch): Api {
  return async (method, path, body) => {
    const res = await fetcher(`${origin}/api/v4${path}`, {
      method, cache: 'no-store', credentials: 'omit',
      headers: { 'PRIVATE-TOKEN': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => null) as any;
    if (res.ok && data !== null) return data;
    if (res.ok) throw new ApiError(res.status, `${origin} 返回的不是 GitLab 接口数据，可能不是 GitLab，或者需要先登录`);
    const raw = data?.message ?? data?.error_description ?? data?.error;
    const detail = typeof raw === 'string' ? raw : raw ? JSON.stringify(raw) : '';
    const hint = res.status === 401 ? 'Token 无效或已过期' : res.status === 403 ? 'Token 权限不够，需要 api 权限' : '';
    throw new ApiError(res.status, [hint, detail || `GitLab 返回 ${res.status}`].filter(Boolean).join('：'));
  };
}

/** 只读。 */
export async function planGitLab(api: Api, target: GitLabTarget, skill: Pick<StoredSkill, 'id'>): Promise<PublishPlan> {
  const user = await api('GET', '/user');
  const project = await api('GET', `/projects/${enc(target.project)}`).catch((err) => {
    throw err instanceof ApiError && err.status === 404 ? new Error(`找不到项目 ${target.project}，或者 Token 没有权限访问它`) : err;
  });
  const level = Math.max(project.permissions?.project_access?.access_level ?? 0, project.permissions?.group_access?.access_level ?? 0);
  let branch = branchOf(skill.id);
  const mrs = await api<any[]>('GET', `/projects/${project.id}/merge_requests?state=opened&source_branch=${enc(branch)}&target_branch=${enc(target.branch)}`);
  const mr = mrs.find((m) => m.author?.id === user.id);
  const parent: string = mr?.sha ?? (await api('GET', `/projects/${project.id}/repository/branches/${enc(target.branch)}`)).commit.id;
  if (!mr) branch = `${branch}-${Date.now().toString(36)}`;

  const source: number = mr?.source_project_id ?? project.id;
  const read = async (path: string) => decodeBase64((await api('GET', `/projects/${source}/repository/files/${enc(path)}?ref=${enc(parent)}`)).content);
  const registryText = await read(target.path).catch((err) => {
    throw err instanceof ApiError && err.status === 404 ? new Error(`${target.project} 的 ${target.branch} 分支里没有 ${target.path}`) : err;
  });
  const { existing, entry, dir } = locateSkill(registryText, target.path, skill.id);
  const publishedCode = await read(dir + entry).catch((err) => { if (err instanceof ApiError && err.status === 404) return undefined; throw err; });
  return {
    target, user: { login: user.username, id: user.id }, fork: !mr && level < CAN_PUSH, entry, registryText, parent, branch,
    gitlab: { project: project.id, source },
    ...(mr ? { openPr: { number: mr.iid, url: mr.web_url } } : {}),
    ...(existing ? { existing } : {}), ...(publishedCode !== undefined ? { publishedCode } : {}),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function publishGitLab(api: Api, plan: PublishPlan, input: PublishInput, onStep: (text: string) => void = () => {}, wait = sleep): Promise<PublishResult> {
  const target = plan.target as GitLabTarget;
  const { project } = plan.gitlab!;
  let source = plan.gitlab!.source;
  let sourcePath = target.project;
  if (plan.fork) {
    onStep('正在准备你的 fork…');
    const mine = await api<any[]>('GET', `/projects/${project}/forks?owned=true`);
    let fork = mine[0] ?? await api('POST', `/projects/${project}/fork`, {});
    for (let i = 0; !['finished', 'none'].includes(fork.import_status ?? 'none'); i++) {
      if (fork.import_status === 'failed' || i >= 30) throw new Error('fork 没有完成，请稍后再试');
      await wait(2_000);
      fork = await api('GET', `/projects/${fork.id}`);
    }
    source = fork.id; sourcePath = fork.path_with_namespace;
  }

  onStep('正在提交文件…');
  const { title, body } = pullRequestText(plan, input);
  const [code, registry] = publishFiles(plan, input);
  await api('POST', `/projects/${source}/repository/commits`, {
    branch: plan.branch, commit_message: title,
    ...(plan.openPr ? {} : { start_sha: plan.parent, start_project: project }),
    actions: [
      { action: plan.publishedCode === undefined ? 'create' : 'update', file_path: code!.path, content: code!.content },
      { action: 'update', file_path: registry!.path, content: registry!.content },
    ],
  });
  if (plan.openPr) {
    await api('PUT', `/projects/${project}/merge_requests/${plan.openPr.number}`, { title, description: body }).catch(() => {});
    return { url: plan.openPr.url, created: true };
  }

  onStep('正在创建 MR…');
  try {
    const mr = await api('POST', `/projects/${source}/merge_requests`, {
      source_branch: plan.branch, target_branch: target.branch, target_project_id: project, title, description: body, remove_source_branch: true,
    });
    return { url: mr.web_url, created: true };
  } catch (err) {
    const query = new URLSearchParams({ 'merge_request[source_branch]': plan.branch, 'merge_request[target_branch]': target.branch, 'merge_request[title]': title });
    return { url: `${target.origin}/${sourcePath}/-/merge_requests/new?${query}`, created: false, reason: (err as Error).message };
  }
}
