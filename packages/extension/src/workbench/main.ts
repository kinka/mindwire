// 技能工作台：左边技能列表，中间代码和 AI 修改，右边随代码实时更新的动作清单（可直接在业务页面上试跑）。
// 独立窗口打开，业务页面留在前台，页面里的定时器不会被后台限速。
import { models } from '@kinka/mindwire/runtime';
import type { SideEffect } from '@kinka/mindwire/core';
import type { EditorState, TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { exportBusinessSnippet, sanitizeSkillId, starterSkillCode } from '../shared/codegen.ts';
import { sniffSkillMeta } from '../shared/generator.ts';
import { defaultMatchForUrl, matchesAny, normalizeMatches } from '../shared/match.ts';
import { addVerified, loadHistory, loadSkills, loadVerified, saveSkillVersion, type SkillVersion } from '../shared/storage.ts';
import { EFFECT_LABEL, type LiveSkill } from '../shared/tools.ts';
import type { ExtStatus, PageSnapshot, StoredSkill } from '../shared/types.ts';
import { canRerun, findError, tryAnalyze, validRecords, withSkillId, type ActionInfo, type SkillAnalysis, type VerifiedMap } from '../shared/verify.ts';
import { DraftRejected, createSkillBuilderRun, type BuilderHost, type BuilderStep } from '../sidepanel/builder-agent.ts';
import { loadWorkbenchModel, modelLabel, openModelSettings } from './model-view.ts';
import { openPublish } from './publish-view.ts';
import { countChunks, createView, goToNextChunk, goToPreviousChunk, newState, replaceCode, setCompare, setReadOnly } from './editor.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => $<HTMLButtonElement>(id);
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

type Meta = { id: string; name: string; description: string; matches: string; world: StoredSkill['world'] };
type RunResult = { text: string; ok: boolean; busy?: boolean };

/** 一个打开的技能。没保存的内容、AI 运行状态都跟着它走，切换技能不会丢也不会串。 */
type Doc = {
  saved?: StoredSkill;
  meta: Meta;
  state: EditorState;
  /** 还没保存的改动说明 */
  notes: string[];
  /** 打开后新验证通过的动作；代码变了会按指纹自动失效 */
  verified: VerifiedMap;
  undo: Array<{ code: string; notes: string[]; meta: Meta }>;
  history: SkillVersion[];
  instruction: string;
  log: BuilderStep[];
  message: { text: string; error?: boolean };
  abort?: () => void;
  /** 没通过检查、没采用的草稿，以及它是在什么代码上改的 */
  rejected?: { code: string; base: string; instruction: string };
  compareWith: string | null;
  /** 最近一次能解析的结果；正在输入、语法暂时不完整时先显示它 */
  analysis: SkillAnalysis | null;
  open: Set<string>;
  args: Record<string, Record<string, string>>;
  results: Record<string, RunResult>;
  origin: StoredSkill['origin'];
};

const query = new URLSearchParams(location.search);
let tabId: number | undefined = query.get('tabId') ? Number(query.get('tabId')) : undefined;
let status: ExtStatus = { userScriptsAvailable: true, siteGranted: false, activeSkills: [] };
let live: LiveSkill[] = [];
let skills: StoredSkill[] = [];
let verified: Record<string, VerifiedMap> = {};
/** 已保存的技能按 id 缓存；新建未保存的放在 fresh */
const docs = new Map<string, Doc>();
let fresh: Doc[] = [];
let doc: Doc | null = null;

const view = createView($('editor'), () => { if (doc) { doc.state = view.state; onCodeChange(doc); } });
const codeOf = (d: Doc) => d.state.doc.toString();
const apply = (d: Doc, spec: TransactionSpec) => {
  if (d !== doc) { d.state = d.state.update(spec).state; return; }
  view.dispatch(spec);
  d.state = view.state;
};
const metaOf = (s: StoredSkill): Meta => ({ id: s.id, name: s.name, description: s.description, matches: s.matches.join('\n'), world: s.world });
const isDirty = (d: Doc) => d.saved
  ? codeOf(d) !== d.saved.code || JSON.stringify(d.meta) !== JSON.stringify(metaOf(d.saved))
  : !!codeOf(d).trim();
const recordsOf = (d: Doc): VerifiedMap => ({ ...(d.saved ? verified[d.saved.id] : {}), ...d.verified });

// ---------- 业务页面 ----------

async function refreshTarget() {
  const resp = await chrome.runtime.sendMessage({ type: 'mw-ext:status', tabId: tabId ?? -1 }).catch(() => null);
  if (resp?.ok) status = resp.status as ExtStatus;
  const described = status.tabId !== undefined && status.siteGranted
    ? await chrome.runtime.sendMessage({ type: 'mw-ext:all_describe', tabId: status.tabId, url: status.url }).catch(() => null) : null;
  live = described?.ok ? described.skills as LiveSkill[] : [];
  const host = status.origin ? new URL(status.origin).host : '';
  $('target-host').textContent = host || '没有连接业务页面';
  $('target-host').title = status.url ?? '';
  $('target-dot').classList.toggle('on', status.siteGranted);
  button('btn-grant').hidden = !host || status.siteGranted;
  button('btn-focus').hidden = !host;
  $('target-note').textContent = !host ? '业务页面已关闭或不是网页。请在业务页面的侧边栏里重新打开工作台，这里的内容会保留。'
    : !status.siteGranted ? '启用站点后才能让 AI 查看页面和试跑动作'
    : !status.userScriptsAvailable ? '需要先在扩展详情页开启「允许用户脚本」' : '';
  renderSkills();
  renderActions();
}

/** 必须在点击处理里先于其他 await 调用，Chrome 才会弹授权框。 */
async function ensureGranted(): Promise<string | null> {
  if (status.tabId === undefined || !status.origin) return '没有连接业务页面';
  if (status.siteGranted) return null;
  if (!await chrome.permissions.request({ origins: [`${status.origin}/*`] })) return '需要启用当前站点才能查看页面和试跑';
  await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: status.tabId, url: status.url });
  await refreshTarget();
  return null;
}

button('btn-grant').addEventListener('click', () => { void ensureGranted(); });
button('btn-focus').addEventListener('click', async () => {
  if (status.tabId === undefined) return;
  const tab = await chrome.tabs.update(status.tabId, { active: true });
  if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
});

let targetTimer: ReturnType<typeof setTimeout> | undefined;
const refreshTargetSoon = () => { clearTimeout(targetTimer); targetTimer = setTimeout(() => { void refreshTarget(); }, 250); };
chrome.tabs.onUpdated.addListener((id, info) => { if (id === tabId && (info.status === 'complete' || info.url)) refreshTargetSoon(); });
chrome.tabs.onRemoved.addListener((id) => { if (id === tabId) refreshTargetSoon(); });

function hostFor(): BuilderHost {
  const { tabId, url } = status;
  const ask = async (message: Record<string, unknown>, fallback: string) => {
    const resp = await chrome.runtime.sendMessage({ tabId, url, ...message });
    if (!resp?.ok) throw new Error(resp?.error || fallback);
    return resp;
  };
  return {
    captureSnapshot: async () => (await ask({ type: 'mw-ext:all_snapshot' }, '无法采集页面结构，请刷新页面后重试')).snapshot as PageSnapshot,
    queryDom: async (params) => (await ask({ type: 'mw-ext:all_query_dom', ...params }, 'DOM 查询失败')).result,
    testSkill: async (params) => (await ask({ type: 'mw-ext:test_skill', ...params }, '技能试跑失败')).result,
  };
}

// ---------- 打开、新建、切换 ----------

function makeDoc(init: Pick<Doc, 'meta' | 'origin'> & { saved?: StoredSkill; code: string }): Doc {
  return {
    saved: init.saved, meta: init.meta, origin: init.origin, state: newState(init.code, () => { void save(); }),
    notes: [], verified: {}, undo: [], history: [], instruction: '', log: [], message: { text: '' }, compareWith: null,
    analysis: tryAnalyze(init.code), open: new Set(), args: {}, results: {},
  };
}

async function openSkill(id: string) {
  const skill = skills.find((s) => s.id === id);
  if (!skill) return;
  let d = docs.get(id);
  if (!d) { d = makeDoc({ saved: skill, meta: metaOf(skill), origin: skill.origin, code: skill.code }); docs.set(id, d); }
  show(d);
  d.history = await loadHistory(id);
  if (d === doc) renderBar();
}

function create(mode: 'blank' | 'generate') {
  const host = status.origin ? new URL(status.origin).hostname : '';
  const id = host ? sanitizeSkillId(host) : 'page-helper';
  const name = host ? `${host} 助手` : '当前页面助手';
  const generate = mode === 'generate';
  // 已经有一个还没开始的空白生成页就直接用它
  const idle = generate ? fresh.find((d) => !codeOf(d).trim() && !d.abort) : undefined;
  const d = idle ?? makeDoc({
    meta: { id: generate ? '' : id, name: generate ? '' : name, description: '', matches: (status.url && defaultMatchForUrl(status.url)) ?? '', world: 'USER_SCRIPT' },
    origin: generate ? { kind: 'generated', generatedFrom: status.url ?? '' } : { kind: 'local' },
    code: generate ? '' : starterSkillCode(id, name),
  });
  if (!idle) fresh.push(d);
  show(d);
  if (generate) $('ai-input').focus(); else view.focus();
}

function show(d: Doc) {
  doc = d;
  view.setState(d.state);
  renderAll();
}

button('btn-generate').addEventListener('click', () => create('generate'));
button('btn-blank').addEventListener('click', () => create('blank'));

// ---------- 渲染 ----------

function renderAll() { renderSkills(); renderBar(); renderAi(); renderActions(); renderMeta(); }

/** 用户手动展开 / 收起过「其他页面的技能」；没动过按当前情况决定 */
let othersOpen: boolean | undefined;

function renderSkills() {
  const url = status.url;
  const matched = (s: StoredSkill) => !!url && matchesAny(url, s.matches);
  const row = (d: Doc | undefined, title: string, sub: string, onClick: () => void, current: boolean) => {
    const btn = el('button', 'wb-skill');
    btn.type = 'button';
    btn.setAttribute('aria-current', String(current));
    btn.append(el('b', '', title), d?.abort ? el('span', 'busy', 'AI 正在修改…') : el('span', '', [d && isDirty(d) ? '● 未保存' : '', sub].filter(Boolean).join(' · ')));
    btn.addEventListener('click', onClick);
    return btn;
  };
  const item = (s: StoredSkill) => {
    const d = docs.get(s.id);
    return row(d, d?.meta.name || s.name, s.enabled ? '' : '已停用', () => { void openSkill(s.id); }, !!d && d === doc);
  };
  const sorted = [...skills].sort((a, b) => b.updatedAt - a.updatedAt);
  const others = sorted.filter((s) => !matched(s));
  const fold = el('details', 'wb-others');
  fold.open = othersOpen ?? (!url || others.some((s) => !!doc && docs.get(s.id) === doc));
  const summary = el('summary', '', `其他页面的技能（${others.length}）`);
  summary.addEventListener('click', () => { othersOpen = !fold.open; });
  fold.append(summary, ...others.map(item));
  $('skills').replaceChildren(
    ...fresh.map((d) => row(d, d.meta.name || '新技能', '新建', () => show(d), d === doc)),
    ...sorted.filter(matched).map(item),
    ...(others.length ? [fold] : []),
  );
}

function renderBar() {
  const d = doc;
  $('doc-title').textContent = d ? d.meta.name || '新技能' : '选择或新建一个技能';
  $('doc-state').textContent = !d ? '' : isDirty(d) ? '● 未保存' : d.saved ? '已保存' : '';
  button('btn-save').disabled = !d || !!d.abort || !isDirty(d);
  button('btn-publish').disabled = !d?.saved || !!d.abort || isDirty(d);
  button('btn-publish').title = d?.saved && isDirty(d) ? '先保存，再发布' : '向技能库提 PR，合并后别人就能安装';
  button('btn-export').disabled = !d || !codeOf(d).trim();
  const comparable = !!d && (d.compareWith !== null || (!!d.saved && codeOf(d) !== d.saved.code));
  button('btn-diff').disabled = !comparable;
  button('btn-diff').setAttribute('aria-pressed', String(d?.compareWith != null));
  $('diff-nav').hidden = d?.compareWith == null;
  if (d?.compareWith != null) $('diff-count').textContent = `${countChunks(d.state)} 处改动`;
  const history = $<HTMLSelectElement>('history');
  history.hidden = !d || d.history.length < 2;
  history.disabled = !!d?.abort;
  history.replaceChildren(new Option('历史版本', ''), ...(d?.history ?? []).map((v, i) => {
    const time = new Date(v.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    return new Option(`${time}${i === 0 ? '（当前）' : ''} ${v.note.slice(0, 50)}`, String(i));
  }));
}

function logLine(step: BuilderStep): HTMLElement {
  if (step.kind === 'progress') return el('div', 'ext-log-live', `  ↳ ${step.text}`);
  if (step.kind === 'tool_start') return el('div', '', `⏳ ${step.summary}`);
  if (step.kind === 'tool_end') return el('div', step.ok ? 'ext-log-ok' : 'ext-log-err', `${step.ok ? '✓' : '✗'} ${step.summary}`);
  return el('div', '', `• ${step.text}`);
}

function renderAi() {
  const d = doc;
  const log = $('ai-log');
  log.hidden = !d?.log.length;
  log.replaceChildren(...(d?.log ?? []).map(logLine));
  log.scrollTop = log.scrollHeight;
  $('message').hidden = !d?.message.text;
  $('message').textContent = d?.message.text ?? '';
  $('message').classList.toggle('error', !!d?.message.error);
  const input = $<HTMLTextAreaElement>('ai-input');
  if (input.value !== (d?.instruction ?? '')) input.value = d?.instruction ?? '';
  const generating = !!d && !d.saved && !codeOf(d).trim();
  input.placeholder = generating ? '想让智能体在这个页面上做什么？留空则自动分析页面，例如：查询订单、按状态筛选' : '想怎么改？例如：增加按状态筛选的动作（⌘/Ctrl + 回车开始）';
  input.disabled = !d || !!d.abort;
  button('btn-run').textContent = generating ? '开始生成' : 'AI 修改';
  button('btn-run').disabled = !d || !!d.abort;
  button('btn-stop').hidden = !d?.abort;
  button('btn-undo').hidden = !d?.undo.length || !!d.abort;
  button('btn-draft').hidden = !d?.rejected || !!d.abort;
}

function renderMeta() {
  const m = doc?.meta;
  const set = (id: string, value = '') => { const f = $<HTMLInputElement>(id); if (f.value !== value) f.value = value; f.disabled = !m; };
  set('f-id', m?.id); set('f-name', m?.name); set('f-description', m?.description); set('f-matches', m?.matches); set('f-world', m?.world ?? 'USER_SCRIPT');
  $<HTMLInputElement>('f-id').readOnly = !!doc?.saved;
}

function renderActions() {
  const d = doc;
  const box = $('actions');
  const code = d ? codeOf(d) : '';
  const error = code.trim() ? findError(code) : null;
  const now = d?.analysis?.actions ?? {};
  const names = Object.keys(now);
  $('actions-title').textContent = names.length ? `${names.length} 个动作` : '动作';
  $('actions-error').hidden = !error;
  if (error) $('actions-error').textContent = `第 ${d!.state.doc.lineAt(error.pos).number} 行：${error.message}`;
  box.classList.toggle('stale', !!error);
  const scenes = d?.analysis?.scenes ?? [];
  button('btn-scenes').disabled = !names.length || !!error || !!d?.abort;
  button('btn-scenes').textContent = scenes.length ? 'AI 重写场景' : 'AI 补充场景';
  $('scenes').replaceChildren(...(scenes.length ? scenes.map((s) => {
    const item = el('div', 'wb-scene');
    item.append(el('b', '', s.label), el('span', '', s.prompt));
    return item;
  }) : [el('p', 'ext-muted', '还没有场景。写上之后，用户在对话里点一下就能用，不用自己想怎么问。')]));

  const loaded = d?.saved && live.find((s) => s.storedId === d.saved!.id);
  $('live-state').textContent = !d?.saved || !status.siteGranted ? '' : !d.saved.enabled ? '已停用' : !loaded ? '未加载到当前页面'
    : loaded.error ? `页面加载失败：${loaded.error}` : isDirty(d) ? '页面上是已保存的版本' : '✓ 已在页面生效';

  if (!d || !names.length) {
    box.replaceChildren(el('p', 'ext-muted', d?.abort ? '智能体写出代码后，动作会实时出现在这里' : '动作会随代码实时出现在这里'));
    return;
  }
  const before = d.saved ? tryAnalyze(d.saved.code)?.actions ?? {} : null;
  const ok = validRecords(code, recordsOf(d));
  box.replaceChildren(
    ...names.map((name) => actionCard(d, name, now[name]!, {
      isNew: !!before && !Object.hasOwn(before, name),
      changed: !!before && Object.hasOwn(before, name) && before[name]!.fingerprint !== now[name]!.fingerprint,
      verified: Object.hasOwn(ok, name),
      blocked: !isDirty(d) ? loaded?.actions.find((a) => a.name === name)?.available : undefined,
    })),
    ...Object.keys(before ?? {}).filter((n) => !Object.hasOwn(now, n)).map((n) => {
      const gone = el('div', 'wb-action removed');
      const line = el('div', 'wb-action-line');
      line.append(el('code', '', n), el('span', 'wb-mark warn', '已删除'));
      gone.append(line);
      return gone;
    }),
  );
}

function actionCard(d: Doc, name: string, info: ActionInfo, flags: { isNew: boolean; changed: boolean; verified: boolean; blocked?: true | string }): HTMLElement {
  const opened = d.open.has(name);
  const card = el('div', `wb-action${opened ? ' open' : ''}`);
  card.dataset.action = name;
  const head = el('button', 'wb-action-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(opened));
  const line = el('span', 'wb-action-line');
  line.append(el('code', '', name), el('span', `ext-effect ${info.sideEffect}`, EFFECT_LABEL[info.sideEffect as SideEffect] ?? info.sideEffect));
  if (flags.isNew) line.append(el('span', 'wb-mark', '新增'));
  if (flags.changed) line.append(el('span', 'wb-mark', '有改动'));
  if (flags.verified) line.append(el('span', 'wb-mark', '✓ 已验证'));
  else if (flags.changed) line.append(el('span', 'wb-mark warn', '待验证'));
  head.append(line, el('span', 'wb-action-desc', info.description || '没有写说明，智能体会不知道什么时候用它'));
  if (info.params.length) head.append(el('span', 'ext-act-params', `参数：${info.params.join('、')}`));
  if (typeof flags.blocked === 'string') head.append(el('span', 'ext-act-blocked', `当前页面暂不可用：${flags.blocked}`));
  head.addEventListener('click', () => {
    if (opened) d.open.delete(name);
    else {
      d.open.add(name);
      if (!findError(codeOf(d))) view.dispatch({ selection: { anchor: info.start }, effects: EditorView.scrollIntoView(info.start, { y: 'start', yMargin: 40 }) });
    }
    renderActions();
  });
  card.append(head);
  if (!opened) return card;

  const body = el('div', 'wb-action-body');
  if (info.sideEffect === 'write') {
    body.append(el('p', 'ext-muted', '写入动作不能在这里试跑。保存后到侧边栏对话里使用，执行前会请你确认。'));
    card.append(body);
    return card;
  }
  const values = (d.args[name] ??= {});
  for (const param of info.params) {
    const field = el('label', 'ext-field');
    const input = el('input');
    input.value = values[param] ?? '';
    input.placeholder = info.notes[param]?.text ?? '';
    input.title = input.placeholder;
    input.addEventListener('input', () => { values[param] = input.value; });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) void runAction(d, name); });
    field.append(el('span', '', param), input);
    body.append(field);
  }
  const result = d.results[name];
  const row = el('div', 'ext-row');
  const run = el('button', 'ext-btn', result?.busy ? '试跑中…' : '试跑');
  run.type = 'button';
  run.disabled = !!result?.busy || !!d.abort;
  run.addEventListener('click', () => { void runAction(d, name); });
  row.append(run);
  if (!canRerun(info)) row.append(el('span', 'ext-muted', '会真的操作业务页面'));
  body.append(row);
  if (result && !result.busy) body.append(el('pre', `wb-result${result.ok ? '' : ' error'}`, result.text));
  card.append(body);
  return card;
}

// ---------- 试跑 ----------

async function runAction(d: Doc, name: string) {
  const denied = await ensureGranted();
  const code = codeOf(d);
  const info = tryAnalyze(code)?.actions[name];
  if (denied || !info) { d.results[name] = { ok: false, text: denied ?? '代码有语法错误，先改好再试跑' }; renderActions(); return; }
  const args = Object.fromEntries(Object.entries(d.args[name] ?? {}).filter(([k, v]) => v.trim() && info.params.includes(k)).map(([k, v]) => {
    const type = info.notes[k]?.type;
    return [k, /^(number|integer)$/.test(type ?? '') ? Number(v) : type === 'boolean' ? /^(true|1|是)$/i.test(v.trim()) : v];
  }));
  d.results[name] = { ok: true, text: '', busy: true };
  renderActions();
  try {
    const { invoke } = await hostFor().testSkill({ code, action: name, args, world: d.meta.world });
    const text = JSON.stringify(invoke?.data, null, 2) ?? '执行成功，没有返回数据';
    d.results[name] = { ok: true, text: text.length > 20_000 ? `${text.slice(0, 20_000)}\n…（共 ${text.length} 字符，已截断）` : text };
    if ((invoke?.data as { ok?: unknown } | undefined)?.ok !== false) {
      d.verified[name] = { fingerprint: info.fingerprint, ...(info.sideEffect === 'none' ? { args } : {}), at: Date.now(), by: 'test' };
      if (d.saved?.code === code) await addVerified(d.saved.id, code, { [name]: d.verified[name]! });
    }
  } catch (err) {
    d.results[name] = { ok: false, text: (err as Error).message };
  }
  if (d === doc) renderActions();
}

// ---------- 编辑 ----------

let changeTimer: ReturnType<typeof setTimeout> | undefined;
function onCodeChange(d: Doc) {
  renderBar();
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => {
    d.analysis = tryAnalyze(codeOf(d)) ?? (codeOf(d).trim() ? d.analysis : null);
    if (d === doc) { renderActions(); renderSkills(); renderAi(); }
  }, 200);
}

/** 程序改代码（AI、历史版本、撤销）走这里，清单立即更新。 */
function setCode(d: Doc, code: string) {
  apply(d, replaceCode(d.state, code));
  d.analysis = tryAnalyze(code) ?? (code.trim() ? d.analysis : null);
}

function compareWith(d: Doc, base: string | null) {
  d.compareWith = base;
  apply(d, setCompare(base));
}

for (const [id, key] of [['f-id', 'id'], ['f-name', 'name'], ['f-description', 'description'], ['f-matches', 'matches'], ['f-world', 'world']] as const) {
  $(id).addEventListener('input', () => {
    if (!doc) return;
    (doc.meta as Record<string, string>)[key] = $<HTMLInputElement>(id).value;
    renderBar(); renderSkills();
  });
}

button('btn-diff').addEventListener('click', () => {
  if (!doc) return;
  compareWith(doc, doc.compareWith === null ? doc.saved?.code ?? null : null);
  if (doc.compareWith !== null) goToNextChunk(view);
  renderBar();
});
button('btn-prev').addEventListener('click', () => { goToPreviousChunk(view); });
button('btn-next').addEventListener('click', () => { goToNextChunk(view); });

$('history').addEventListener('change', () => {
  const select = $<HTMLSelectElement>('history');
  const version = doc && select.value ? doc.history[Number(select.value)] : undefined;
  select.value = '';
  if (!doc || !version) return;
  const base = codeOf(doc);
  doc.undo.push({ code: base, notes: doc.notes, meta: { ...doc.meta } });
  setCode(doc, version.code);
  doc.verified = { ...doc.verified, ...version.verified };
  doc.notes = [`恢复到「${version.note}」`];
  doc.message = { text: '已载入这个历史版本，保存后生效。' };
  compareWith(doc, base);
  renderAll();
});

button('btn-export').addEventListener('click', async () => {
  if (!doc) return;
  const id = sanitizeSkillId(doc.meta.id || 'my-page');
  await navigator.clipboard.writeText(exportBusinessSnippet({ id, name: doc.meta.name || id, code: codeOf(doc) }));
  doc.message = { text: '接入代码已复制，放进业务页面即可上线。' };
  renderAi();
});

const publishDoc = (d: Doc | null) => { if (d?.saved && !isDirty(d)) void openPublish(d.saved, d.history[0]?.note ?? ''); };
button('btn-publish').addEventListener('click', () => publishDoc(doc));

async function save() {
  const d = doc;
  if (!d || d.abort || !isDirty(d)) return;
  const fail = (text: string) => { d.message = { text, error: true }; renderAi(); };
  let code = codeOf(d).trim();
  const error = findError(code);
  if (error) return fail(`还不能保存，第 ${d.state.doc.lineAt(error.pos).number} 行：${error.message}`);
  const sniffed = sniffSkillMeta(code, status.url);
  const matches = normalizeMatches(d.meta.matches.split(/\r?\n/));
  if (!matches.length) { $<HTMLDetailsElement>('meta').open = true; return fail('请在右侧「技能信息」里填写至少一条匹配网址，例如 https://example.com/*'); }
  skills = await loadSkills();
  let id = d.saved?.id ?? sanitizeSkillId(d.meta.id || sniffed.id);
  if (!d.saved && skills.some((s) => s.id === id)) {
    // 和已有技能重名会把它覆盖掉，自动换一个
    const base = id;
    for (let n = 2; skills.some((s) => s.id === id); n++) id = `${base}-${n}`;
    code = withSkillId(code, id);
  }
  const current = skills.find((s) => s.id === id);
  const next: StoredSkill = {
    id, name: d.meta.name.trim() || sniffed.name || id, description: d.meta.description.trim() || sniffed.description, matches, code,
    enabled: current?.enabled ?? true, world: d.meta.world, version: current?.version ?? '0.1.0', origin: current?.origin ?? d.origin, updatedAt: Date.now(),
  };
  await saveSkillVersion(next, d.notes.join('；') || (current ? '手动修改' : '新建'), d.verified);
  d.log = [];
  d.saved = next;
  d.meta = metaOf(next);
  d.notes = [];
  if (codeOf(d) !== code) setCode(d, code);
  compareWith(d, null);
  fresh = fresh.filter((f) => f !== d);
  docs.set(id, d);
  const synced = await chrome.runtime.sendMessage({ type: 'mw-ext:sync', tabId: status.tabId, url: status.url }).catch(() => null);
  d.message = { text: synced?.liveInjected ? '已保存，并在业务页面生效。' : '已保存，刷新业务页面后生效。' };
  [skills, verified, d.history] = await Promise.all([loadSkills(), loadVerified(), loadHistory(id)]);
  if (d === doc) renderAll(); else renderSkills();
  refreshTargetSoon();
}
button('btn-save').addEventListener('click', () => { void save(); });

// ---------- AI 生成与修改 ----------

async function runAi() {
  const d = doc;
  if (!d || d.abort) return;
  const fail = (text: string) => { d.message = { text, error: true }; if (d === doc) renderAi(); };
  const base = codeOf(d);
  const generate = !d.saved && !base.trim();
  const instruction = d.instruction.trim();
  if (!generate && !instruction) return fail('先写一下想怎么改');
  const denied = await ensureGranted();
  if (denied) return fail(denied);
  const settings = await loadWorkbenchModel();
  const problem = models.problems(settings)[0];
  if (problem) return fail(`还没有可用的模型（${problem}）。点下方的「模型」单独设置，或在侧边栏「对话」右上角配置。`);

  d.log = [];
  d.message = { text: '' };
  d.rejected = undefined;
  const run = createSkillBuilderRun({
    mode: generate ? 'generate' : 'refine',
    settings,
    host: hostFor(),
    currentCode: base,
    instruction,
    verified: recordsOf(d),
    recentNotes: [...[...d.notes].reverse(), ...d.history.map((v) => v.note)].slice(0, 6),
    world: d.meta.world,
    onDraft: (code) => {
      setCode(d, code);
      if (d === doc) { renderBar(); renderActions(); }
    },
    onStep: (step) => {
      if (d.log.at(-1)?.kind === 'progress') d.log.pop();
      d.log.push(step);
      if (d === doc) renderAi();
    },
  });
  d.abort = run.abort;
  apply(d, setReadOnly(true));
  if (!generate) compareWith(d, base);
  if (d === doc) renderAll();

  try {
    const result = await run.promise;
    setCode(d, result.code);
    d.undo.push({ code: base, notes: d.notes, meta: { ...d.meta } });
    d.notes = [...d.notes, (generate ? `AI 生成：${result.summary}` : `${instruction} → ${result.summary}`).slice(0, 300)];
    d.verified = { ...d.verified, ...result.verified };
    const sniffed = sniffSkillMeta(result.code, status.url);
    if (generate) Object.assign(d.meta, { id: sniffed.id, name: sniffed.name, description: sniffed.description });
    else if (sniffed.description) d.meta.description = sniffed.description;
    d.instruction = '';
    d.message = { text: [result.summary, result.report, '检查后点「保存并注入」生效。'].filter(Boolean).join('\n') };
  } catch (err) {
    // 中途的草稿没通过检查，退回修改前的代码
    setCode(d, base);
    compareWith(d, null);
    if (err instanceof DraftRejected) d.rejected = { code: err.draft, base, instruction };
    d.message = { text: `${generate ? '生成' : '修改'}没有完成：${(err as Error).message}`, error: true };
  } finally {
    if (d.log.at(-1)?.kind === 'progress') d.log.pop();
    d.abort = undefined;
    apply(d, setReadOnly(false));
    if (d === doc) { if (d.compareWith !== null) goToNextChunk(view); renderAll(); } else renderSkills();
  }
}

const renderModel = async () => { button('btn-model').textContent = await modelLabel(); };
button('btn-model').addEventListener('click', () => { void openModelSettings(() => { void renderModel(); }); });
// 侧边栏里换了对话模型，这里跟着更新
window.addEventListener('storage', (e) => { if (e.key?.startsWith('mindwire.ext.')) void renderModel(); });
void renderModel();

button('btn-scenes').addEventListener('click', () => {
  if (!doc || doc.abort) return;
  doc.instruction = '根据现有动作和页面内容，写 2–4 个最实用的使用场景（scenes）。只改 scenes，不要改任何动作。';
  renderAi();
  void runAi();
});
button('btn-run').addEventListener('click', () => { void runAi(); });
button('btn-stop').addEventListener('click', () => { doc?.abort?.(); });
$('ai-input').addEventListener('input', () => { if (doc) doc.instruction = $<HTMLTextAreaElement>('ai-input').value; });
$('ai-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void runAi(); } });
button('btn-draft').addEventListener('click', () => {
  const d = doc;
  if (!d?.rejected) return;
  const { code, base, instruction } = d.rejected;
  d.rejected = undefined;
  d.undo.push({ code: codeOf(d), notes: d.notes, meta: { ...d.meta } });
  setCode(d, code);
  compareWith(d, base);
  d.notes = [...d.notes, `${instruction}（未通过回归检查的草稿，人工采用）`.slice(0, 300)];
  d.message = { text: '已载入草稿，还没有保存。它没通过回归检查：先看一遍改动，试跑改到的动作，没问题再保存；不要的话点「撤销上一步」。', error: true };
  renderAll();
  goToNextChunk(view);
});
button('btn-undo').addEventListener('click', () => {
  const last = doc?.undo.pop();
  if (!doc || !last) return;
  setCode(doc, last.code);
  doc.notes = last.notes;
  doc.meta = last.meta;
  compareWith(doc, null);
  doc.message = { text: '已撤销上一步。' };
  renderAll();
});

// ---------- 与侧边栏同步 ----------

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !(changes['mw.ext.skills'] || changes['mw.ext.verified'])) return;
  [skills, verified] = await Promise.all([loadSkills(), loadVerified()]);
  for (const [id, d] of docs) {
    const latest = skills.find((s) => s.id === id);
    if (!d.saved || latest?.updatedAt === d.saved.updatedAt) continue;
    if (!latest) { // 在侧边栏删掉了：内容留着，可以重新保存
      docs.delete(id);
      d.saved = undefined;
      fresh.push(d);
      continue;
    }
    const clean = !isDirty(d) && !d.abort;
    d.saved = latest;
    if (clean) { d.meta = metaOf(latest); setCode(d, latest.code); }
  }
  renderAll();
  if (changes['mw.ext.skills']) refreshTargetSoon();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'mw-ext:workbench-open') {
    if (typeof msg.tabId === 'number') tabId = msg.tabId;
    sendResponse({ ok: true });
    void (async () => {
      const win = await chrome.windows.getCurrent();
      if (win.id !== undefined) await chrome.windows.update(win.id, { focused: true });
      await refreshTarget();
      await start(msg);
    })();
    return false;
  }
  if (msg?.type === 'mw-ext:skills-changed' && sender.tab?.id === tabId) refreshTargetSoon();
  return false;
});

window.addEventListener('beforeunload', (e) => {
  if ([...docs.values(), ...fresh].some((d) => d.abort || isDirty(d))) e.preventDefault();
});

async function start(target: { skill?: string | null; create?: string | null; publish?: string | null }) {
  skills = await loadSkills();
  if (target.skill) {
    await openSkill(target.skill);
    if (target.publish) {
      if (doc && isDirty(doc)) { doc.message = { text: '这个技能有没保存的改动，先保存再点「发布」。', error: true }; renderAi(); } else publishDoc(doc);
    }
    return;
  }
  if (target.create) return create(target.create === 'generate' ? 'generate' : 'blank');
  const first = skills.find((s) => status.url && matchesAny(status.url, s.matches)) ?? skills[0];
  if (first) await openSkill(first.id); else create('generate');
}

void (async () => {
  verified = await loadVerified();
  await refreshTarget();
  await start({ skill: query.get('skill'), create: query.get('create'), publish: query.get('publish') });
})();
