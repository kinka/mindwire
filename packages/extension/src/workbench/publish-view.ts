// 发布窗口：检查 → 连接 GitHub / GitLab（Gitee 企业版用浏览器登录状态）→ 核对内容 → 创建 PR / MR。点最后的按钮之前只读不写。
// 其他平台没有通用的提交接口：备好文件，由用户自己提交。
import { loadSkills, loadSources, upsertSkill } from '../shared/storage.ts';
import { fetchRegistry, resolveRegistryUrl } from '../shared/registry.ts';
import { gitlabApi, planGitLab, publishGitLab } from '../shared/publish-gitlab.ts';
import { giteeApi, giteeWeb, planGitee, publishGitee } from '../shared/publish-gitee.ts';
import type { RegistrySource, StoredSkill } from '../shared/types.ts';
import {
  checkPublish, clearToken, githubApi, isPublicTarget, loadToken, locateSkill, newerVersion, planPublish, publish, publishFiles, publishTarget, pullRequestText,
  saveToken, suggestVersion, targetName, tokenUrl, validVersion, type PublishInput, type PublishPlan, type PublishResult, type PublishTarget,
} from '../shared/publish.ts';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const btn = (text: string, onclick: () => void, primary = false) => el('button', { type: 'button', className: `ext-btn${primary ? ' ext-btn-primary' : ''}`, textContent: text, onclick });
const link = (text: string, href: string) => el('a', { href, target: '_blank', rel: 'noopener', textContent: text });
const field = (label: string, input: HTMLElement) => el('label', { className: 'ext-field' }, el('span', { textContent: label }), input);

type Session = { plan(): Promise<PublishPlan>; publish(plan: PublishPlan, input: PublishInput, onStep: (text: string) => void): Promise<PublishResult> };
function session(target: PublishTarget, token: string, skill: StoredSkill): Session {
  if (target.kind === 'gitlab') {
    const api = gitlabApi(target.origin, token);
    return { plan: () => planGitLab(api, target, skill), publish: (...args) => publishGitLab(api, ...args) };
  }
  if (target.kind === 'gitee') {
    const api = giteeApi(target.origin);
    return { plan: () => planGitee(api, target, skill), publish: (...args) => publishGitee(api, ...args) };
  }
  if (target.kind !== 'github') throw new Error('这个平台只能手动提交');
  const api = githubApi(token);
  return { plan: () => planPublish(api, target, skill), publish: (...args) => publish(api, ...args) };
}

/** 自建平台要先授权访问它的域名；GitHub 已经有权限。 */
const originOf = (t: PublishTarget) => t.kind === 'github' ? null : `${new URL(resolveRegistryUrl(t.spec)).origin}/*`;
const granted = async (t: PublishTarget) => { const o = originOf(t); return !o || chrome.permissions.contains({ origins: [o] }); };
/** 必须在点击处理里最先调用，Chrome 才会弹授权框。 */
const grant = async (t: PublishTarget) => { const o = originOf(t); return !o || chrome.permissions.request({ origins: [o] }); };

/** skill 是已保存的版本；note 是更新时预填的改动说明。 */
export async function openPublish(skill: StoredSkill, note: string): Promise<void> {
  document.querySelector('dialog.wb-publish')?.remove();
  const body = el('div', { className: 'wb-publish-body' });
  const status = el('p', { className: 'ext-muted', role: 'status' } as Partial<HTMLParagraphElement>);
  const dialog = el('dialog', { className: 'wb-publish' },
    el('header', {}, el('strong', { textContent: `发布「${skill.name}」到共享市场` }), btn('关闭', () => dialog.close())), body, status);
  let working = false;
  dialog.addEventListener('cancel', (e) => { if (working) e.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();

  const options = (await loadSources()).flatMap((source) => { const t = publishTarget(source.spec); return t ? [{ source, target: t }] : []; });
  if (!options.length) { body.append(el('p', { textContent: '还没有添加技能库。先到侧边栏的「共享市场」添加一个仓库，再来发布。' })); return; }
  // 从哪个库装的就默认发回哪个库
  const home = skill.origin.kind === 'registry' ? skill.origin.repo : '';
  let current: { source: RegistrySource; target: PublishTarget } = options.find((o) => o.source.spec === home) ?? options[0]!;
  const say = (text: string, error = false) => { status.textContent = text; status.className = error ? 'ext-load-err' : 'ext-muted'; };

  const issuesFor = (t: PublishTarget) => checkPublish(skill, isPublicTarget(t));
  const issueList = (issues: ReturnType<typeof checkPublish>) => issues.length
    ? el('ul', { className: 'wb-publish-issues' }, ...issues.map((i) => el('li', { className: i.level, textContent: `${i.level === 'block' ? '必须先处理：' : '留意：'}${i.text}` })))
    : el('p', { className: 'ext-muted', textContent: '检查通过：没有发现密钥或高风险代码。' });

  const select = () => {
    const box = el('select', { onchange: () => { current = options[box.selectedIndex]!; void render(); } }, ...options.map((o) => new Option(targetName(o.target))));
    box.selectedIndex = options.findIndex((o) => o.source === current.source);
    return field('发布到', box);
  };

  let round = 0;
  async function render(): Promise<void> {
    const mine = ++round;
    const { source, target } = current;
    say('');
    const issues = issuesFor(target);
    body.replaceChildren(select(), issueList(issues));
    if (issues.some((i) => i.level === 'block')) return;
    if (target.kind === 'manual') { await manual(source, target, () => mine === round); return; }
    const [token, allowed] = await Promise.all([loadToken(target), granted(target)]);
    if (mine !== round) return;
    const byLogin = target.kind === 'gitee';
    if (byLogin && !allowed) {
      body.append(el('p', { textContent: `用你在浏览器里的登录状态提交，不需要 Token。先允许扩展访问 ${new URL(target.origin).host}。` }), authorize(target));
      return;
    }
    if (!byLogin && (!token || !allowed)) { body.append(connect(target, source)); return; }
    say('正在读取技能库…');
    const remote = session(target, token, skill);
    try {
      const plan = await remote.plan();
      if (mine !== round) return;
      say('');
      confirm(plan, remote, issues.length > 0);
    } catch (err) {
      if (mine !== round) return;
      say((err as Error).message, true);
      body.append(el('div', { className: 'ext-row' },
        byLogin ? btn('重试', () => { void render(); }, true) : btn('换一个 Token', () => { void clearToken(target).then(render); }),
        byManual()));
    }
  }

  const authorize = (target: PublishTarget) => btn('授权访问', () => { void grant(target).then((ok) => { if (ok) void render(); else say('没有授权，读不到技能库', true); }); }, true);
  /** 自动提交走不通时的退路 */
  const byManual = () => btn('改为手动提交', () => {
    const mine = ++round;
    body.replaceChildren(select());
    void manual(current.source, current.target, () => mine === round);
  });

  /** 没有自动提交接口的平台：给出改好的文件，照着提交就行。 */
  async function manual(source: RegistrySource, target: PublishTarget, alive: () => boolean) {
    if (!await granted(target)) {
      if (alive()) body.append(el('p', { textContent: '要先读取这个技能库的 registry.json，才能替你改好。' }), authorize(target));
      return;
    }
    if (!alive()) return;
    say('正在读取技能库…');
    const loaded = await fetchRegistry(source.spec, { token: source.token }).catch((err: Error) => err);
    if (!alive()) return;
    if (loaded instanceof Error) { say(loaded.message, true); body.append(btn('重试', () => { void render(); })); return; }
    say('');
    const { existing, entry } = locateSkill(loaded.text, target.path, skill.id);
    const plan = { target, entry, registryText: loaded.text, ...(existing ? { existing } : {}) };
    const version = suggestVersion(skill.version, existing?.version);
    const input = { skill, version, note: existing ? note : '' };
    const files = publishFiles(plan, input);
    const pr = pullRequestText(plan, input);
    const row = (title: string, text: string, download?: string) => {
      const copy = btn('复制', () => { void navigator.clipboard.writeText(text).then(() => { copy.textContent = '已复制'; }); });
      const save = download ? [btn('下载', () => {
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
        el('a', { href: url, download }).click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      })] : [];
      return el('div', { className: 'wb-publish-files' }, el('div', { className: 'ext-row' }, copy, ...save, el('code', { textContent: title })), el('details', {}, el('summary', { textContent: '查看内容' }), el('pre', { textContent: text })));
    };
    body.append(
      el('p', { textContent: `${target.kind === 'manual' ? '这个平台没有通用的提交接口，不能自动提交。' : ''}下面是改好的文件（v${version}），放进仓库对应位置再提交合并请求就行。${target.kind === 'manual' ? '路径从 registry.json 所在目录算起。' : ''}` }),
      ...files.map((f) => row(f.path, f.content, f.path.split('/').pop())), row('合并请求说明', `${pr.title}\n\n${pr.body}`),
      ...(target.kind === 'gitee' ? [el('p', {}, link('打开仓库 ↗', giteeWeb(target)))] : /^https?:/.test(source.spec) && !source.spec.endsWith('.json') ? [el('p', {}, link('打开仓库 ↗', source.spec))] : []));
  }

  function connect(target: PublishTarget, source: RegistrySource): HTMLElement {
    const gitlab = target.kind === 'gitlab';
    const host = gitlab ? new URL(target.origin).host : 'api.github.com';
    const input = el('input', { type: 'password', autocomplete: 'off', placeholder: gitlab ? 'glpat-…' : 'ghp_…' });
    const remember = el('input', { type: 'checkbox' });
    const submit = async () => {
      const token = input.value.trim();
      if (!token) { input.focus(); return; }
      if (!await grant(target)) { say(`需要允许访问 ${host}`, true); return; }
      await saveToken(target, token, remember.checked);
      await render();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') void submit(); });
    return el('div', { className: 'ext-card' },
      el('strong', { textContent: gitlab ? `连接 ${host}` : '连接 GitHub' }),
      el('p', {}, `需要一个 Token 来替你创建 ${gitlab ? 'MR' : 'PR'}：`, link(`在 ${gitlab ? 'GitLab' : 'GitHub'} 生成（权限已选好）↗`, tokenUrl(target)), '，创建后复制回来。'),
      el('p', { className: 'ext-muted', textContent: gitlab
        ? `Token 只发给 ${host}，需要 api 权限，它能读写你有权限的所有项目，建议有效期选短一点。链接打不开的话，到个人设置的 Access Tokens 里创建。${source.token ? '拉取用的 Token 一般只能读，所以要单独填。' : ''}`
        : 'Token 只发给 api.github.com。public_repo 权限能写你的所有公开仓库，建议有效期选短一点。发到私有仓库要改勾 repo。' }),
      field('Token', input),
      el('label', { className: 'ext-check' }, remember, el('span', { textContent: '在这台电脑上记住（不勾则关闭浏览器后清除）' })),
      btn('连接', () => { void submit(); }, true));
  }

  function confirm(plan: PublishPlan, remote: Session, warned: boolean) {
    const { target } = plan;
    const PR = target.kind === 'gitlab' ? 'MR' : 'PR';
    const mark = target.kind === 'gitlab' ? '!' : '#';
    const open = isPublicTarget(target);
    const old = plan.existing;
    const version = el('input', { value: suggestVersion(skill.version, old?.version), spellcheck: false });
    const notes = el('textarea', { rows: 2, value: old ? note : '', placeholder: old ? '这次改了什么，给审查的人看' : '可选：补充说明' });
    const repo = target.kind === 'github' ? `${target.owner}/${target.repo}` : target.kind === 'manual' ? '' : target.project;
    const base = target.kind === 'manual' ? '' : target.branch;
    const input = () => ({ skill, version: version.value.trim(), note: notes.value });
    const same = !!old && plan.publishedCode?.trim() === skill.code.trim() && old.name === skill.name && old.description === skill.description
      && old.matches.join() === skill.matches.join() && (old.world ?? 'USER_SCRIPT') === skill.world;

    const preview = el('div', { className: 'wb-publish-files' });
    const paint = () => {
      const pr = pullRequestText(plan, input());
      const [code, registry] = publishFiles(plan, input());
      const item = JSON.parse(registry!.content).skills.find((s: { id: string }) => s.id === skill.id);
      const block = (title: string, text: string) => el('details', {}, el('summary', { textContent: title }), el('pre', { textContent: text }));
      preview.replaceChildren(block(`${PR} 说明：${pr.title}`, pr.body), block(code!.path, code!.content), block(`${registry!.path}（只改这一条）`, JSON.stringify(item, null, 2)));
    };
    paint();
    version.addEventListener('input', paint); notes.addEventListener('input', paint);

    const ack = el('input', { type: 'checkbox' });
    const go = btn(plan.openPr ? `更新 ${PR} ${mark}${plan.openPr.number}` : `创建 ${PR}`, () => { void run(); }, true);
    const sync = () => { go.disabled = same || !ack.checked; };
    ack.addEventListener('change', sync);
    sync();

    const what = [
      `以 ${plan.user.login} 的身份${old ? `更新已有技能「${old.name}」（v${old.version}${old.author ? `，作者 ${old.author}` : ''}）` : '新增这个技能'}`,
      plan.openPr ? `已有一个没合并的 ${PR} ${mark}${plan.openPr.number}，会在上面追加提交`
        : plan.fork ? `你没有 ${repo} 的写权限，会先 fork 到你的账号，再提 ${PR}` : `在 ${repo} 新建分支并提 ${PR}，不会直接改 ${base}`,
    ];
    body.append(
      el('ul', { className: 'wb-publish-plan' }, ...what.map((t) => el('li', { textContent: t }))),
      ...(same ? [el('p', { textContent: '和技能库里的内容一样，没有需要发布的改动。' })] : []),
      field('版本号', version), field('改动说明', notes),
      el('div', {}, el('strong', { textContent: open ? '会公开的内容' : '要提交的内容' }), preview),
      el('label', { className: 'ext-check' }, ack, el('span', { textContent: `我看过了，同意${open ? '公开' : '提交'}以上内容${warned ? '，并了解上面的提醒' : ''}` })),
      el('div', { className: 'ext-row' }, go, target.kind === 'gitee' ? byManual() : btn('换一个账号', () => { void clearToken(target).then(render); })));

    async function run() {
      const v = version.value.trim();
      if (!validVersion(v)) { say('版本号要写成 1.2.3 这样', true); version.focus(); return; }
      if (old && !newerVersion(v, old.version)) { say(`版本号要比已发布的 ${old.version} 大，别人才会收到更新`, true); version.focus(); return; }
      working = true;
      for (const c of dialog.querySelectorAll<HTMLButtonElement>('button, input, textarea, select')) c.disabled = true;
      try {
        const result = await remote.publish(plan, input(), (text) => say(text));
        const latest = (await loadSkills()).find((s) => s.id === skill.id);
        if (latest && latest.code === skill.code && latest.version !== v) await upsertSkill({ ...latest, version: v, updatedAt: Date.now() });
        body.replaceChildren(
          el('p', {}, el('strong', { textContent: result.created ? `${PR} 已${plan.openPr ? '更新' : '创建'}` : '代码已提交，还差最后一步' })),
          el('p', { textContent: result.created ? '合并之后，大家就能在「共享市场」里安装或更新。' : `没能自动创建 ${PR}（${result.reason}）。打开下面的页面，点创建按钮就行。` }),
          el('p', {}, link(result.created ? `查看 ${PR} ↗` : `打开页面创建 ${PR} ↗`, /^https?:/.test(result.url) ? result.url : '#')));
        say('');
      } catch (err) {
        for (const c of dialog.querySelectorAll<HTMLButtonElement>('button, input, textarea, select')) c.disabled = false;
        sync();
        say(`没有发布成功：${(err as Error).message}`, true);
      } finally {
        working = false;
        for (const c of dialog.querySelectorAll<HTMLButtonElement>('header button')) c.disabled = false;
      }
    }
  }

  await render();
}
