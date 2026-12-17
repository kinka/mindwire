// 工作台的模型设置：默认跟随对话，也可以只换模型，或者接口和 Key 都单独设置。
import { models, type Settings } from '@kinka/mindwire/runtime';
import { loadSharedSettings, resolveWorkbench, workbenchSettings, type WorkbenchSettings } from '../sidepanel/llm-settings.ts';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const btn = (text: string, onclick: () => void, primary = false) => el('button', { type: 'button', className: `ext-btn${primary ? ' ext-btn-primary' : ''}`, textContent: text, onclick });
const field = (label: string, ...inputs: HTMLElement[]) => el('label', { className: 'ext-field' }, el('span', { textContent: label }), ...inputs);
const check = (input: HTMLInputElement, text: string) => el('label', { className: 'wb-check' }, input, text);
const select = (options: Array<[string, string]>) => el('select', {}, ...options.map(([value, text]) => el('option', { value, textContent: text })));

/** 开始一次 AI 任务时用的设置。 */
export const loadWorkbenchModel = async (): Promise<Settings> => resolveWorkbench(await loadSharedSettings(), workbenchSettings.load());

/** 按钮上的字。 */
export async function modelLabel(): Promise<string> {
  const { model } = await loadWorkbenchModel();
  return `模型：${model || '未配置'}${workbenchSettings.load().mode === 'follow' ? '（跟随对话）' : ''}`;
}

export async function openModelSettings(changed: () => void): Promise<void> {
  const chat = await loadSharedSettings();
  const saved = workbenchSettings.load();
  document.querySelector('dialog.wb-model')?.remove();

  const mode = select([['follow', '跟随对话'], ['same', '只换模型（接口和 Key 用对话的）'], ['own', '单独设置接口、Key 和模型']]);
  const api = select([['anthropic-messages', 'Anthropic Messages'], ['openai-completions', 'OpenAI 兼容（Chat Completions）'], ['openai-responses', 'OpenAI Responses']]);
  const baseUrl = el('input', { type: 'text', placeholder: 'https://gateway.example.com', autocomplete: 'off', spellcheck: false });
  const apiKey = el('input', { type: 'text', className: 'mw-secret', placeholder: '只保存在这个浏览器里', autocomplete: 'off', spellcheck: false });
  const remember = el('input', { type: 'checkbox' });
  const headers = el('textarea', { rows: 2, placeholder: 'x-trace-id: …', spellcheck: false });
  const list = el('datalist', { id: 'wb-model-list' });
  const model = el('input', { type: 'text', placeholder: '例如 claude-opus-5-5', autocomplete: 'off', spellcheck: false });
  model.setAttribute('list', list.id);
  const thinking = select([['off', '关闭'], ['low', '低'], ['medium', '中'], ['high', '高']]);
  const vision = el('input', { type: 'checkbox' });
  const status = el('p', { className: 'ext-muted' });
  status.setAttribute('role', 'status');

  // 第一次单独选时，从对话的设置开始改
  const from: Settings = saved.model ? saved : chat;
  mode.value = saved.mode;
  api.value = from.api; model.value = from.model; thinking.value = from.thinking; vision.checked = from.vision;
  baseUrl.value = saved.baseUrl; apiKey.value = saved.apiKey; headers.value = saved.headers; remember.checked = saved.remember;

  const read = (): WorkbenchSettings => ({
    ...saved, mode: mode.value as WorkbenchSettings['mode'], api: api.value as Settings['api'], model: model.value.trim(),
    thinking: thinking.value as Settings['thinking'], vision: vision.checked,
    baseUrl: baseUrl.value.trim(), apiKey: apiKey.value.trim(), headers: headers.value, remember: remember.checked,
  });

  let seq = 0;
  const fetchList = async () => {
    const turn = ++seq;
    const settings = resolveWorkbench(chat, read());
    const missing = models.problems(settings).find((p) => p !== models.missingModel());
    if (missing) { status.textContent = missing; return; }
    status.textContent = '正在获取模型列表…';
    try {
      const ids = await models.listModels(settings);
      if (turn !== seq) return;
      list.replaceChildren(...ids.map((value) => el('option', { value })));
      status.textContent = ids.length ? `找到 ${ids.length} 个模型，清空输入框可以看到全部。` : '接口没有返回模型，请直接填模型名。';
    } catch (err) { if (turn === seq) status.textContent = `${(err as Error).message}（也可以直接填模型名）`; }
  };

  const same = el('div', { className: 'wb-model-fields' },
    field('接口类型', api),
    field('模型', model),
    el('div', { className: 'ext-row' }, field('推理强度', thinking), check(vision, '模型能看图'), btn('获取模型列表', () => void fetchList())), list);
  const own = el('div', { className: 'wb-model-fields' },
    field('接口地址', baseUrl), field('API Key', apiKey), check(remember, '记住 Key（否则关闭工作台即清除）'), field('附加请求头（每行 Name: value）', headers));
  const note = el('p', { className: 'ext-muted' });
  const show = () => {
    own.hidden = mode.value !== 'own';
    same.hidden = mode.value === 'follow';
    note.textContent = mode.value === 'follow' ? `现在对话用的是 ${chat.model || '（还没配置）'}，对话换模型时工作台一起换。`
      : mode.value === 'same' ? `接口用对话的 ${chat.baseUrl || '（还没配置）'}，只影响工作台里的 AI 生成和修改。`
      : '只影响工作台里的 AI 生成和修改，对话不变。';
    status.textContent = '';
    list.replaceChildren();
    seq++;
    if (mode.value === 'same') void fetchList();
  };
  mode.addEventListener('change', show);

  const save = () => {
    const next = read();
    const problem = next.mode === 'follow' ? undefined : models.problems(resolveWorkbench(chat, next))[0];
    if (problem) { status.textContent = problem; return; }
    workbenchSettings.store(next);
    dialog.close();
    changed();
  };
  const dialog = el('dialog', { className: 'wb-publish wb-model' },
    el('header', {}, el('strong', { textContent: '工作台模型' }), btn('关闭', () => dialog.close())),
    el('div', { className: 'wb-publish-body' }, field('使用哪个模型', mode), note, own, same,
      el('div', { className: 'ext-row' }, btn('保存', save, true))),
    status);
  dialog.addEventListener('close', () => { seq++; dialog.remove(); });
  document.body.append(dialog);
  show();
  dialog.showModal();
}
