// 「可用工具」的渲染：对话页顶部的折叠清单和技能卡片共用同一套动作列表。
import { EFFECT_LABEL, type LiveAction, type LiveSkill } from '../shared/tools.ts';

export type UseAction = (skill: LiveSkill, action: LiveAction) => void;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export const loadedSkills = (skills: LiveSkill[]) => skills.filter((s) => !s.error);
export const countActions = (skills: LiveSkill[]) => loadedSkills(skills).reduce((n, s) => n + s.actions.length, 0);

/** 一个技能的动作列表。点一行把它填进对话输入框，不会直接执行。 */
export function actionList(skill: LiveSkill, onUse: UseAction): HTMLElement {
  const list = el('ul', 'ext-acts');
  for (const action of skill.actions) {
    const blocked = typeof skill.available === 'string' ? skill.available
      : skill.available === false ? '技能当前不可用'
      : action.available === true ? '' : action.available;
    const btn = el('button', 'ext-act');
    btn.type = 'button';
    btn.disabled = !!blocked;
    btn.title = blocked ? `暂不可用：${blocked}` : '填入对话输入框';

    const head = el('span', 'ext-act-head');
    head.append(el('code', '', action.name), el('span', `ext-effect ${action.sideEffect}`, EFFECT_LABEL[action.sideEffect] ?? action.sideEffect));
    if (action.verified) {
      const mark = el('span', 'ext-verified', '✓ 已验证');
      mark.title = '在当前代码上成功运行过；AI 修改技能时会保护它不被改坏';
      head.append(mark);
    }
    btn.append(head);
    if (action.description) btn.append(el('span', 'ext-act-desc', action.description));
    if (action.params.length) {
      const params = el('span', 'ext-act-params', `参数：${action.params.map((p) => p.required ? `${p.name}（必填）` : p.name).join('、')}`);
      params.title = action.params.map((p) => `${p.name}${p.type ? `: ${p.type}` : ''}${p.description ? ` — ${p.description}` : ''}`).join('\n');
      btn.append(params);
    }
    if (blocked) btn.append(el('span', 'ext-act-blocked', `暂不可用：${blocked}`));
    btn.addEventListener('click', () => onUse(skill, action));

    const item = el('li');
    item.append(btn);
    list.append(item);
  }
  if (!skill.actions.length) list.append(el('li', 'ext-muted', '当前没有可用动作'));
  return list;
}

/** 对话页清单的内容：按技能分组，加载失败的也列出来。 */
export function toolGroups(skills: LiveSkill[], onUse: UseAction): HTMLElement[] {
  return skills.map((skill) => {
    const group = el('section', 'ext-tool-group');
    group.append(el('strong', '', skill.name));
    group.append(skill.error ? el('p', 'ext-load-err', `加载失败：${skill.error}`) : actionList(skill, onUse));
    return group;
  });
}

export type CardTools =
  | { kind: 'loaded'; skill: LiveSkill }
  | { kind: 'note'; text: string; error?: boolean; reload?: boolean };

/** 技能卡片里的工具区。open 由调用方记住，重绘时不会把用户展开的列表收起来。 */
export function paintCardTools(box: HTMLElement, tools: CardTools, options: { open: boolean; onToggle(open: boolean): void; onUse: UseAction; onReload(): void }) {
  if (tools.kind === 'note') {
    const row = el('div', 'ext-row');
    row.append(el('span', tools.error ? 'ext-load-err' : 'ext-muted', tools.text));
    if (tools.reload) {
      const btn = el('button', 'ext-btn ext-btn-small', '刷新页面');
      btn.type = 'button';
      btn.addEventListener('click', options.onReload);
      row.append(btn);
    }
    box.replaceChildren(row);
    return;
  }
  const details = el('details', 'ext-card-tools');
  details.open = options.open;
  details.append(el('summary', '', `${tools.skill.actions.length} 个动作`), actionList(tools.skill, options.onUse));
  details.addEventListener('toggle', () => options.onToggle(details.open));
  box.replaceChildren(details);
}
