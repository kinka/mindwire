import { describe, expect, test } from 'bun:test';
import { checkPublish, githubApi, newerVersion, planPublish, publish, publishFiles, publishTarget, pullRequestText, suggestVersion } from '../src/shared/publish.ts';
import { gitlabApi, planGitLab, publishGitLab } from '../src/shared/publish-gitlab.ts';
import { giteeApi, planGitee, publishGitee } from '../src/shared/publish-gitee.ts';
import type { StoredSkill } from '../src/shared/types.ts';

const code = "export default { id: 'demo', name: '演示', description: 'd', scenes: [{ label: '看', prompt: '读' }], actions: { read: { description: '读 | @kinka', handler() { return { ok: true }; } } } };";
const skill: StoredSkill = {
  id: 'demo', name: '演示', description: '读取列表', matches: ['https://example.com/*'], code, enabled: true, world: 'USER_SCRIPT', version: '0.1.0', origin: { kind: 'local' }, updatedAt: 1,
};
const target = { kind: 'github' as const, spec: 's', owner: 'up', repo: 'skills', branch: 'main', path: 'skills/registry.json' };
const b64 = (s: string) => Buffer.from(s).toString('base64');

/** 假的 GitHub：按「方法 路径」应答，记下所有请求。 */
function github(over: Record<string, (body: any) => unknown> = {}, registry: any = { name: '库', extra: 1, skills: [{ id: 'other', name: '别的', entry: 'other/skill.js', tags: ['x'] }] }) {
  const calls: Array<{ key: string; body: any }> = [];
  const routes: Record<string, (body: any) => unknown> = {
    'GET /user': () => ({ login: 'me', id: 7 }),
    'GET /repos/up/skills': () => ({ permissions: { push: false } }),
    'GET /repos/up/skills/pulls': () => [],
    'GET /repos/up/skills/git/ref/heads/main': () => ({ object: { sha: 'base' } }),
    'GET /repos/up/skills/contents/skills/registry.json': () => ({ content: b64(JSON.stringify(registry)) }),
    'GET /repos/up/skills/contents/skills/demo/skill.js': () => ({ content: b64(code) }),
    'POST /repos/up/skills/forks': () => ({ full_name: 'me/skills-1' }),
    'GET /repos/me/skills-1/git/ref/heads/main': () => ({ object: { sha: 'old' } }),
    'GET /repos/me/skills-1/git/commits/base': () => ({ tree: { sha: 'tree0' } }),
    'POST /repos/me/skills-1/git/trees': () => ({ sha: 'tree1' }),
    'POST /repos/me/skills-1/git/commits': () => ({ sha: 'commit1' }),
    'POST /repos/me/skills-1/git/refs': () => ({}),
    'POST /repos/me/skills-1/merge-upstream': () => ({}),
    'POST /repos/up/skills/pulls': () => ({ html_url: 'https://github.com/up/skills/pull/3' }),
    ...over,
  };
  const fetcher = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    expect(u.origin).toBe('https://api.github.com');
    const key = `${init.method} ${u.pathname}`;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, body });
    const out = routes[key]?.(body) as any;
    if (out === undefined) return Response.json({ message: 'Not Found' }, { status: 404 });
    return out?.fail ? Response.json({ message: out.message ?? 'x' }, { status: out.fail }) : Response.json(out);
  }) as unknown as typeof fetch;
  return { api: githubApi('tok', fetcher), calls, keys: () => calls.map((c) => c.key) };
}
const noWait = async () => {};
const input = { skill, version: '0.1.0', note: '' };

describe('发布前检查', () => {
  const texts = (over: Partial<StoredSkill>) => checkPublish({ ...skill, ...over }).map((i) => `${i.level}:${i.text}`).join('\n');
  test('干净的技能没有提醒', () => { expect(checkPublish(skill)).toEqual([]); });
  test('密钥、语法错误、没有简介不能发布', () => {
    expect(texts({ code: code.replace("'d'", "'ghp_abcdefghijklmnopqrstuvwxyz0123'") })).toContain('block:代码里疑似有访问密钥');
    expect(texts({ code: `const password = 'hunter2222';\n${code}` })).toContain('block:');
    expect(texts({ code: 'export default {' })).toContain('block:');
    expect(texts({ description: ' ' })).toContain('block:');
  });
  test('内部地址、没有审批的动作只提醒', () => {
    expect(texts({ matches: ['http://10.2.3.4/*', 'https://erp.corp/*'] })).toContain('warn:包含内部地址：10.2.3.4、erp.corp');
    expect(checkPublish({ ...skill, matches: ['https://erp.corp/*'] }, false)).toEqual([]);
    expect(texts({ matches: ['https://news.example.com/*'] })).toBe('');
    const submit = (effect: string) => code.replace('actions: {', `actions: { submit: { description: 's', sideEffect: '${effect}', confirm: () => ({}), handler() {} },`);
    expect(texts({ code: submit('none') })).toContain('submit 写了确认内容');
    expect(texts({ code: submit('write') })).not.toContain('确认内容');
  });
});

test('目标仓库和版本号', () => {
  expect(publishTarget('https://raw.githubusercontent.com/kinka/mindwire/main/skills/registry.json')).toMatchObject({ kind: 'github', owner: 'kinka', repo: 'mindwire', branch: 'main', path: 'skills/registry.json' });
  expect(publishTarget('a/b@dev')).toMatchObject({ owner: 'a', repo: 'b', branch: 'dev', path: 'registry.json' });
  expect(publishTarget('https://gitlab.example.com/a/b/c@dev')).toMatchObject({ kind: 'gitlab', origin: 'https://gitlab.example.com', project: 'a/b/c', branch: 'dev', path: 'registry.json' });
  expect(publishTarget('https://code.example.com/org/_code/team/skills/-/code')).toMatchObject({ kind: 'gitee', origin: 'https://code.example.com', space: 'org', project: 'team/skills', branch: 'master', path: 'registry.json' });
  expect(publishTarget('https://x.example.com/registry.json')).toMatchObject({ kind: 'manual' });
  expect(publishTarget('???')).toBeNull();
  expect(newerVersion('0.10.0', '0.9.9')).toBe(true);
  expect([suggestVersion('0.1.0'), suggestVersion('0.1.0', '1.2.3'), suggestVersion('2.0.0', '1.2.3')]).toEqual(['0.1.0', '1.2.4', '2.0.0']);
});

describe('创建 PR', () => {
  test('没有写权限：fork、提交、从 fork 提 PR；核对阶段只读', async () => {
    const gh = github();
    const plan = await planPublish(gh.api, target, skill);
    expect(plan).toMatchObject({ fork: true, parent: 'base', entry: 'demo/skill.js' });
    expect(gh.keys().every((k) => k.startsWith('GET '))).toBe(true);
    expect(await publish(gh.api, plan, input, undefined, noWait)).toEqual({ url: 'https://github.com/up/skills/pull/3', created: true });
    const sent = (key: string) => gh.calls.find((c) => c.key === key)!.body;
    expect(sent('POST /repos/me/skills-1/git/commits').author.email).toBe('7+me@users.noreply.github.com');
    expect(sent('POST /repos/up/skills/pulls')).toMatchObject({ base: 'main', head: `me:${plan.branch}` });
    expect(gh.keys().some((k) => /up\/skills\/git\/(trees|commits|refs)$/.test(k))).toBe(false);
    const files = publishFiles(plan, input);
    expect(files.map((f) => f.path)).toEqual(['skills/demo/skill.js', 'skills/registry.json']);
    const registry = JSON.parse(files[1]!.content);
    expect(registry.extra).toBe(1);
    expect(registry.skills[0]).toEqual({ id: 'other', name: '别的', entry: 'other/skill.js', tags: ['x'] });
    expect(registry.skills[1]).toMatchObject({ id: 'demo', author: 'me', version: '0.1.0' });
  });
  test('更新已有技能：保留原作者、标签和文件位置', async () => {
    const gh = github({}, { skills: [{ id: 'demo', name: '旧名', version: '1.0.0', entry: 'x/old.js', author: 'someone', tags: ['t'], matches: ['https://example.com/*'] }] });
    const plan = await planPublish(gh.api, target, skill);
    const [file, registry] = publishFiles(plan, { ...input, version: '1.0.1' });
    expect(file!.path).toBe('skills/x/old.js');
    expect(JSON.parse(registry!.content).skills).toMatchObject([{ name: '演示', version: '1.0.1', author: 'someone', tags: ['t'] }]);
    expect(pullRequestText(plan, { ...input, version: '1.0.1' }).title).toBe('更新技能：演示 v1.0.1');
  });
  test('仓库里的路径不能跳出目录', async () => {
    const gh = github({}, { skills: [{ id: 'demo', version: '1.0.0', entry: '../../.github/workflows/x.yml', matches: [] }] });
    expect((await planPublish(gh.api, target, skill)).entry).toBe('demo/skill.js');
  });
  test('有没合并的 PR：追加提交，不再开新的，也不强推', async () => {
    const gh = github({
      'GET /repos/up/skills/pulls': () => [{ number: 3, html_url: 'https://github.com/up/skills/pull/3', head: { sha: 'prhead', repo: { full_name: 'me/skills-1' } } }],
      'GET /repos/me/skills-1/contents/skills/registry.json': () => ({ content: b64('{"skills":[]}') }),
      'GET /repos/me/skills-1/git/commits/prhead': () => ({ tree: { sha: 't' } }),
      'PATCH /repos/me/skills-1/git/refs/heads/mindwire/skill-demo': () => ({}),
      'PATCH /repos/up/skills/pulls/3': () => ({}),
    });
    const plan = await planPublish(gh.api, target, skill);
    expect((await publish(gh.api, plan, input, undefined, noWait)).url).toContain('/pull/3');
    expect(gh.calls.find((c) => c.key.startsWith('PATCH /repos/me'))!.body).toEqual({ sha: 'commit1', force: false });
    expect(gh.keys()).not.toContain('POST /repos/up/skills/pulls');
  });
  test('fork 落后：同步后再提交一次', async () => {
    let synced = false;
    const gh = github({
      'GET /repos/me/skills-1/git/commits/base': () => synced ? { tree: { sha: 't' } } : { fail: 404 },
      'POST /repos/me/skills-1/merge-upstream': () => { synced = true; return {}; },
    });
    expect((await publish(gh.api, await planPublish(gh.api, target, skill), input, undefined, noWait)).created).toBe(true);
  });
  test('开 PR 失败时给出手动创建的地址；Token 无效说清楚', async () => {
    const gh = github({ 'POST /repos/up/skills/pulls': () => ({ fail: 403, message: 'no' }) });
    const result = await publish(gh.api, await planPublish(gh.api, target, skill), input, undefined, noWait);
    expect(result.created).toBe(false);
    expect(result.url).toMatch(/^https:\/\/github\.com\/up\/skills\/compare\/main\.\.\.me:mindwire\/skill-demo/);
    await expect(planPublish(github({ 'GET /user': () => ({ fail: 401, message: 'Bad credentials' }) }).api, target, skill)).rejects.toThrow('Token 无效');
  });
  test('PR 说明不会误通知别人，也不会弄坏表格', async () => {
    const { body } = pullRequestText(await planPublish(github().api, target, skill), input);
    expect(body).not.toContain('@kinka');
    expect(body).toContain('读 \\| ');
  });
});

describe('GitLab', () => {
  const at = { kind: 'gitlab' as const, spec: 's', origin: 'https://git.corp', project: 'team/skills', branch: 'master', path: 'registry.json' };
  function gitlab(over: Record<string, unknown> = {}, level = 30) {
    const calls: Array<{ key: string; body: any; token: string }> = [];
    const routes: Record<string, unknown> = {
      'GET /user': { username: 'me', id: 7 },
      'GET /projects/team%2Fskills': { id: 1, permissions: { group_access: { access_level: level } } },
      'GET /projects/1/merge_requests': [],
      'GET /projects/1/repository/branches/master': { commit: { id: 'base' } },
      'GET /projects/1/repository/files/registry.json': { content: b64('{"skills":[]}') },
      'GET /projects/1/forks': [],
      'POST /projects/1/fork': { id: 2, import_status: 'started', path_with_namespace: 'me/skills' },
      'GET /projects/2': { id: 2, import_status: 'finished', path_with_namespace: 'me/skills' },
      'POST /projects/1/repository/commits': {}, 'POST /projects/2/repository/commits': {},
      'POST /projects/1/merge_requests': { web_url: 'https://git.corp/team/skills/-/merge_requests/5' },
      'POST /projects/2/merge_requests': { web_url: 'https://git.corp/team/skills/-/merge_requests/6' },
      ...over,
    };
    const fetcher = (async (url: string, init: any) => {
      const u = new URL(url);
      const key = `${init.method} ${u.pathname.replace('/api/v4', '')}`;
      calls.push({ key, body: init.body && JSON.parse(init.body), token: init.headers['PRIVATE-TOKEN'] });
      expect(u.origin).toBe('https://git.corp');
      return key in routes ? Response.json(routes[key]) : Response.json({ message: '404 Not Found' }, { status: 404 });
    }) as unknown as typeof fetch;
    return { api: gitlabApi('https://git.corp', 'tok', fetcher), calls, sent: (key: string) => calls.find((c) => c.key === key)?.body };
  }

  test('有写权限：在原项目建分支、提交、开 MR；核对阶段只读', async () => {
    const gl = gitlab();
    const plan = await planGitLab(gl.api, at, skill);
    expect(plan.fork).toBe(false);
    expect(gl.calls.every((c) => c.key.startsWith('GET ') && c.token === 'tok')).toBe(true);
    expect(await publishGitLab(gl.api, plan, input, undefined, noWait)).toEqual({ url: 'https://git.corp/team/skills/-/merge_requests/5', created: true });
    expect(gl.sent('POST /projects/1/repository/commits')).toMatchObject({ branch: plan.branch, start_sha: 'base', actions: [{ action: 'create', file_path: 'demo/skill.js' }, { action: 'update', file_path: 'registry.json' }] });
  });
  test('没有写权限：等 fork 完成，再从 fork 提 MR', async () => {
    const gl = gitlab({}, 20);
    expect((await publishGitLab(gl.api, await planGitLab(gl.api, at, skill), input, undefined, noWait)).url).toContain('/6');
    expect(gl.sent('POST /projects/2/merge_requests')).toMatchObject({ target_project_id: 1, target_branch: 'master' });
    expect(gl.sent('POST /projects/1/repository/commits')).toBeUndefined();
  });
  test('自己没合并的 MR：追加提交；别人的同名 MR 不碰', async () => {
    const mr = (id: number) => ({ 'GET /projects/1/merge_requests': [{ iid: 9, sha: 'mrhead', source_project_id: 1, web_url: 'https://git.corp/9', author: { id } }], 'PUT /projects/1/merge_requests/9': {} });
    const gl = gitlab(mr(7));
    const plan = await planGitLab(gl.api, at, skill);
    await publishGitLab(gl.api, plan, input, undefined, noWait);
    expect(gl.sent('POST /projects/1/repository/commits')).toMatchObject({ branch: 'mindwire/skill-demo' });
    expect(gl.sent('POST /projects/1/repository/commits').start_sha).toBeUndefined();
    expect(gl.sent('POST /projects/1/merge_requests')).toBeUndefined();
    expect((await planGitLab(gitlab(mr(8)).api, at, skill)).openPr).toBeUndefined();
  });
});

describe('Gitee 企业版', () => {
  const at = { kind: 'gitee' as const, spec: 's', origin: 'https://code.example.com', space: 'org', project: 'team/skills', branch: 'master', path: 'registry.json' };
  const other = { id: 'other', name: '别的', version: '1.0.0', entry: 'skills/other/skill.js', matches: ['https://a.com/*'], tags: ['x'] };

  /** 有状态的假平台：分支 → 文件 → 内容。 */
  function gitee({ user = { id: 7, username: 'me' } as any, canBranch = true, pulls = [] as any[], failPr = false, html = false } = {}) {
    const branches: Record<string, Record<string, string>> = { master: { 'registry.json': JSON.stringify({ name: '库', skills: [other] }) } };
    const writes: Array<{ key: string; body: any }> = [];
    const fetcher = (async (url: string, init: any) => {
      const u = new URL(url);
      expect(u.origin).toBe('https://code.example.com');
      expect(init.credentials).toBe('include');
      if (html) return new Response('<!doctype html>');
      const path = u.pathname.replace('/api/code/api', '');
      const body = init.body && JSON.parse(init.body);
      if (init.method !== 'GET') writes.push({ key: `${init.method} ${path}`, body });
      const fail = (status: number, code: number, message: string) => Response.json({ message, code }, { status });
      if (path === '/enterprises/org/information') return Response.json({ user });
      if (path === '/team/skills/-') return Response.json({ id: 9, permissions: { can_create_branch: canBranch } });
      if (path === '/team/skills/-/branches') {
        if (branches[body.name]) return fail(400, 0, 'branch exists');
        branches[body.name] = { ...branches[body.ref.replace('heads/', '')]! };
        return Response.json({});
      }
      if (path === '/team/skills/-/pull_requests/new') return Response.json({ primary_reviewers: [{ id: 3 }, { id: 4, assign_type: 'organization' }], primary_reviewer_num: 1, pull_request: { default_merge_type: 'squash' } });
      if (path === '/team/skills/-/pull_requests') {
        if (init.method === 'GET') return Response.json({ data: { list: pulls } });
        return failPr ? fail(422, 0, '不允许') : Response.json({ iid: 12 });
      }
      const blob = /^\/team\/skills\/-\/([^/]+)\/blobs$/.exec(path);
      const files = blob && branches[decodeURIComponent(blob[1]!).replace('heads/', '')];
      if (!files) return fail(500, 404, 'branch does not exist');
      if (init.method === 'GET') {
        const p = u.searchParams.get('path')!;
        return p in files ? Response.json({ raw_content: files[p], encoding: 'UTF-8', commit: { id: 'c1' } }) : fail(404, 0, 'file does not exist');
      }
      files[init.method === 'POST' ? body.file_path : body.path] = body.content;
      return Response.json({});
    }) as unknown as typeof fetch;
    return { api: giteeApi('https://code.example.com', fetcher), branches, writes };
  }

  test('核对只读；建分支、提交两个文件、带上默认审批人开 PR，不动主分支', async () => {
    const g = gitee();
    const before = structuredClone(g.branches.master);
    const plan = await planGitee(g.api, at, skill);
    expect(g.writes).toEqual([]);
    expect(plan).toMatchObject({ user: { login: 'me' }, entry: 'skills/demo/skill.js', fork: false });
    expect(await publishGitee(g.api, plan, input)).toEqual({ url: 'https://code.example.com/org/_code/team/skills/-/pull_requests/12', created: true });
    expect(g.branches.master).toEqual(before!);
    const files = g.branches[plan.branch]!;
    expect(files['skills/demo/skill.js']).toBe(`${code}\n`);
    expect(JSON.parse(files['registry.json']!).skills).toMatchObject([other, { id: 'demo', entry: 'skills/demo/skill.js', author: 'me' }]);
    expect(g.writes.map((w) => w.key.split(' ')[0])).toEqual(['POST', 'POST', 'PUT', 'POST']);
    expect(g.writes[2]!.body).toMatchObject({ path: 'registry.json', last_commit_sha: 'c1' });
    expect(g.writes[3]!.body).toMatchObject({ source_branch: plan.branch, target_branch: 'master', target_project_id: 9, primary_reviewer_ids: [3], primary_reviewer_org_ids: [4], default_merge_type: 'squash' });
  });
  test('自己没合并的 PR 追加提交；别人的不碰', async () => {
    const pr = (username: string) => [{ iid: 5, source_branch: 'mindwire/skill-demo--a', target_branch: 'master', author: { username } }];
    const g = gitee({ pulls: pr('me') });
    g.branches['mindwire/skill-demo--a'] = { ...g.branches.master! };
    const plan = await planGitee(g.api, at, skill);
    expect((await publishGitee(g.api, plan, input)).url).toEndWith('/pull_requests/5');
    expect(g.writes.some((w) => /branches$|pull_requests$/.test(w.key))).toBe(false);
    expect((await planGitee(gitee({ pulls: pr('someone') }).api, at, skill)).openPr).toBeUndefined();
  });
  test('核对之后技能库被别人更新：停下，不覆盖对方的改动', async () => {
    const g = gitee();
    const plan = await planGitee(g.api, at, skill);
    g.branches.master!['registry.json'] = '{"skills":[]}';
    await expect(publishGitee(g.api, plan, input)).rejects.toThrow('刚刚有人更新过');
    expect(g.writes).toEqual([]);
  });
  test('中途失败后重试：接着用已建好的分支；PR 没开成给出网页地址', async () => {
    const g = gitee({ failPr: true });
    const plan = await planGitee(g.api, at, skill);
    for (let i = 0; i < 2; i++) {
      const result = await publishGitee(g.api, plan, input);
      expect(result).toMatchObject({ created: false, reason: '不允许' });
      expect(result.url).toContain('/-/pull_requests/new?source_branch=mindwire');
    }
    expect(Object.keys(g.branches)).toHaveLength(2);
  });
  test('没登录、没有权限都说清楚', async () => {
    await expect(planGitee(gitee({ html: true }).api, at, skill)).rejects.toThrow('请先在浏览器里登录 code.example.com');
    await expect(planGitee(gitee({ user: {} }).api, at, skill)).rejects.toThrow('请先在浏览器里登录');
    await expect(planGitee(gitee({ canBranch: false }).api, at, skill)).rejects.toThrow('建分支的权限');
  });
});
