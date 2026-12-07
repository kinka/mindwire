// 模型设置表单和首次引导。改动即时生效（勾了框还要再点保存才算数，看起来像坏了）；
// 宿主的额外设置（生图、搜索 key、远程工具……）作为 section 插在表单里，引导里也可以插几项。
import * as models from '../agent/model.ts';
import { h } from './dom.ts';
import { t } from '../core/i18n.ts';

/** 插进设置表单（或引导）的一段：自己的元素、怎么填、怎么读回、还缺什么。 */
export type SettingsSection<S> = {
  node: HTMLElement;
  fill?(s: S): void;
  read?(s: S): S;
  problems?(s: S): string[];
};

export type SettingsUIOptions<S extends models.Settings> = {
  get(): S;
  /** 保存并生效（宿主负责持久化，例如 settingsStore().store） */
  set(s: S): void;
  /** 宿主提供同源转发时给出；不给就不显示「经本站转发」 */
  relay?: { available: boolean; url?: string; upstream?: string; note?: string };
  /** 直连时接口地址的缺省值（宿主建议的网关） */
  baseUrlDefault?: string;
  /** 建议网关的登录页（它认登录态时）：用它时被拒（401/403），对话里给「去登录」 */
  loginUrl?: string;
  /** 读回表单之后、生效之前（跟随模型调整别的设置、补默认 key 等） */
  normalize?(prev: S, next: S): S;
  sections?: SettingsSection<S>[];
  /** 首次引导里额外的几项（例如搜索 key） */
  guideSections?: SettingsSection<S>[];
  guideTitle?: string;
  guideHint?: string;
  /** 拿到模型列表之后（例如另填一份图片模型列表） */
  onModels?(ids: string[]): void;
  /** 引导里拿到列表、模型还空着时选哪个；默认第一个 */
  preferredModel?(ids: string[]): string | undefined;
  /** 设置生效后（重画用量条等） */
  onApply?(s: S): void;
  /** 部署方锁定的字段（例如 api、baseUrl、model）：表单里只读，旁边给说明 */
  locked?: { fields: string[]; note: string };
  /** 引导里的另一条路（例如「先看演示」）：点了收起引导；active() 为真时不再要求配置模型 */
  guideAction?: { label: string; active(): boolean; start(): void };
};

const secret = (name: string, placeholder: string) => h('input', { name, class: 'mw-secret', autocomplete: 'off', spellcheck: false, autocapitalize: 'off', placeholder, 'data-1p-ignore': '', 'data-lpignore': 'true' });
const label = (text: string | Node, ...children: (Node | string)[]) => h('label', {}, ...(typeof text === 'string' ? [h('span', { textContent: text })] : [text]), ...children);
const check = (name: string, text: string) => h('label', { class: 'mw-check' }, h('input', { type: 'checkbox', name }), text);

let uid = 0;

export class SettingsUI<S extends models.Settings> {
  readonly form: HTMLFormElement;
  readonly guide: HTMLFormElement;
  private o: SettingsUIOptions<S>;
  private msg: HTMLElement;
  private guideMsg: HTMLElement;
  private list: HTMLDataListElement;
  private loaded = false;

  constructor(options: SettingsUIOptions<S>) {
    this.o = options;
    const listId = `mw-models-${++uid}`;
    this.list = h('datalist', { id: listId });
    const relay = options.relay;
    this.msg = h('p', { class: 'mw-msg', role: 'status' });
    const listButton = h('button', { type: 'button', class: 'mw-btn', textContent: t('获取列表', 'Fetch list') });
    listButton.onclick = () => void this.loadModels();
    this.form = h('form', { class: 'mw-settings', hidden: true },
      label(t('接口类型', 'API type'), h('select', { name: 'api' },
        h('option', { value: 'anthropic-messages', textContent: 'Anthropic Messages' }),
        h('option', { value: 'openai-completions', textContent: t('OpenAI 兼容（Chat Completions）', 'OpenAI-compatible (Chat Completions)') }),
        h('option', { value: 'openai-responses', textContent: 'OpenAI Responses' }))),
      ...(relay ? [h('label', { class: 'mw-check' }, h('input', { type: 'checkbox', name: 'relay' }), t(' 经本站转发（', ' Relay through this site ('), h('span', { class: 'mw-relay-note' }), t('）', ')'))] : []),
      h('label', { class: 'mw-base-row' }, h('span', { textContent: t('接口地址', 'Endpoint URL') }), h('input', { name: 'baseUrl', placeholder: 'https://gateway.example.com', autocomplete: 'off' }), h('span', { class: 'mw-hint mw-base-note' })),
      label('API Key', secret('apiKey', t('只保存在这个浏览器里', 'Stored only in this browser'))),
      check('remember', t(' 记住密钥（否则关闭标签页即清除）', ' Remember the key (otherwise cleared when the tab closes)')),
      label(t('模型', 'Model'), h('span', { class: 'mw-row' }, h('input', { name: 'model', placeholder: t('例如 claude-sonnet-5-5', 'e.g. claude-sonnet-5-5'), autocomplete: 'off', list: listId } as any), listButton)),
      this.list,
      h('span', { class: 'mw-row' },
        label(t('推理强度', 'Reasoning effort'), h('select', { name: 'thinking' }, ...[['off', t('关闭', 'Off')], ['low', t('低', 'Low')], ['medium', t('中', 'Medium')], ['high', t('高', 'High')]].map(([value, text]) => h('option', { value, textContent: text })))),
        check('vision', t(' 模型能看图', ' Model can see images'))),
      label(t('附加请求头（每行 Name: value）', 'Extra request headers (one Name: value per line)'), h('textarea', { name: 'headers', rows: 2, placeholder: 'x-trace-id: …' })),
      ...(options.sections ?? []).map((s) => s.node),
      this.msg,
      h('div', { class: 'mw-row' }, h('button', { type: 'submit', class: 'mw-btn mw-primary', textContent: t('保存设置', 'Save') })));
    if (relay) {
      this.form.querySelector('.mw-relay-note')!.textContent = relay.note ?? (relay.available ? t('同源转发，可绕过混合内容和跨域限制', 'same-origin, avoids mixed-content and CORS limits') : t('当前部署没有配置转发', 'not configured on this deployment'));
      this.field('relay').disabled = !relay.available;
      this.field('relay').addEventListener('change', () => this.showBase());
    }
    // 密码管理器会往隐藏的表单里自动填已存的密码；只认用户看得见的改动，其余的填回去，免得自动填充冲掉 key
    this.form.addEventListener('change', () => { if (this.form.hidden) { this.fill(); return; } this.apply(); });
    this.form.addEventListener('submit', (e) => { e.preventDefault(); if (!this.apply().length) setTimeout(() => { this.form.hidden = true; }, 900); });

    // ---------- 首次引导 ----------
    this.guideMsg = h('p', { class: 'mw-msg', role: 'status' });
    const guideList = h('button', { type: 'button', class: 'mw-btn', textContent: t('获取列表', 'Fetch list') });
    guideList.onclick = () => void this.guideModels();
    const more = h('button', { type: 'button', class: 'mw-btn', textContent: t('更多设置', 'More settings') });
    more.onclick = () => { this.fromGuide(); this.fill(); this.guide.hidden = true; this.form.hidden = false; };
    this.guide = h('form', { class: 'mw-settings mw-guide', hidden: true },
      h('h3', { textContent: options.guideTitle ?? t('开始之前，配置模型', 'First, set up a model') }),
      h('p', { class: 'mw-hint', textContent: options.guideHint ?? t('Key 只保存在这个浏览器里，由浏览器直接发给对应服务。以后可以在右上角的「模型设置」里修改。', 'Your key stays in this browser and is sent straight to the service. You can change it later under Model settings (top right).') }),
      h('label', { class: 'mw-step mw-guide-base' }, h('span', { textContent: t('模型接口地址', 'Model endpoint URL') }), h('input', { name: 'baseUrl', placeholder: 'https://gateway.example.com', autocomplete: 'off' })),
      h('label', { class: 'mw-step' }, h('span', { textContent: t('模型 API Key', 'Model API key') }), secret('apiKey', t('必填', 'Required')), h('span', { class: 'mw-hint mw-guide-key-note' })),
      label(t('模型', 'Model'), h('span', { class: 'mw-row' }, h('input', { name: 'model', list: listId, placeholder: t('填好 Key 后可从列表选择', 'Pick from the list once the key is in'), autocomplete: 'off' } as any), guideList)),
      ...(options.guideSections ?? []).map((s) => { s.node.classList.add('mw-step'); return s.node; }),
      h('label', { class: 'mw-check' }, h('input', { type: 'checkbox', name: 'remember', checked: true }), t(' 在这个浏览器记住 Key（公用电脑请取消）', ' Remember the key in this browser (untick on shared computers)')),
      this.guideMsg,
      h('div', { class: 'mw-row' }, h('button', { type: 'submit', class: 'mw-btn mw-primary', textContent: t('开始使用', 'Start') }), more, ...this.guideActionButton()));
    this.gfield('apiKey').addEventListener('change', () => { if (!this.guide.hidden && this.gfield('apiKey').value.trim() && !this.gfield('model').value) void this.guideModels(); });
    this.guide.addEventListener('submit', (e) => {
      e.preventDefault();
      this.fromGuide();
      const issues = this.problems();
      if (issues.length) { this.guideMsg.textContent = issues.join('；'); return; }
      this.guide.hidden = true;
    });
    this.fill();
  }

  private guideActionButton(): HTMLElement[] {
    const action = this.o.guideAction;
    if (!action) return [];
    const button = h('button', { type: 'button', class: 'mw-btn', textContent: action.label });
    button.onclick = () => { action.start(); this.guide.hidden = true; };
    return [button];
  }

  private field(name: string) { return this.form.elements.namedItem(name) as HTMLInputElement; }
  private gfield(name: string) { return this.guide.elements.namedItem(name) as HTMLInputElement; }
  private relayOn() { return !!this.o.relay?.available && !!(this.field('relay')?.checked); }

  problems(s: S = this.o.get()): string[] {
    if (this.o.guideAction?.active()) return [];
    return [...models.problems(s, { relayAvailable: this.o.relay?.available ?? false }), ...(this.o.sections ?? []).flatMap((x) => x.problems?.(s) ?? [])];
  }

  fill() {
    const s = this.o.get();
    for (const [k, v] of Object.entries(s)) {
      const el = this.field(k); if (!el || !('type' in el)) continue;
      if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v);
    }
    for (const section of this.o.sections ?? []) section.fill?.(s);
    for (const name of this.o.locked?.fields ?? []) {
      const el = this.field(name) as HTMLInputElement | HTMLSelectElement | undefined;
      if (el) { el.disabled = true; el.title = this.o.locked!.note; }
    }
    this.field('apiKey').placeholder = s.loginAuth ? t('可不填：不填就用你在接口站点的登录态', 'Optional: leave empty to use your login on the endpoint site') : t('只保存在这个浏览器里', 'Stored only in this browser');
    this.showBase();
  }

  /** 经转发时请求发到宿主配置的网关：只读显示。直连时从宿主建议的地址开始。 */
  private showBase() {
    const base = this.field('baseUrl'), note = this.form.querySelector('.mw-base-note')!;
    const relayed = this.relayOn(), s = this.o.get();
    base.readOnly = relayed;
    base.value = relayed ? this.o.relay?.upstream ?? '' : s.baseUrl || this.o.baseUrlDefault || '';
    note.textContent = relayed ? t('经本站转发时由服务端决定；要改地址请取消上方勾选', 'Set by the server when relayed; untick the relay above to change it') : '';
  }

  private read(): S {
    const s = this.o.get();
    const relay = this.relayOn();
    let next = {
      ...s, api: this.field('api').value as models.ApiKind, relay, baseUrl: relay ? s.baseUrl : this.field('baseUrl').value.trim(),
      apiKey: this.field('apiKey').value.trim(), remember: this.field('remember').checked, model: this.field('model').value.trim(),
      headers: this.field('headers').value, thinking: this.field('thinking').value as models.Settings['thinking'], vision: this.field('vision').checked,
    } as S;
    for (const section of this.o.sections ?? []) if (section.read) next = section.read(next);
    return next;
  }

  /** 读表单、生效、显示还缺什么。返回问题列表。 */
  apply(): string[] {
    const prev = this.o.get();
    let next = this.read();
    if (this.o.normalize) next = this.o.normalize(prev, next);
    this.o.set(next);
    // normalize 可能改了表单上的值（跟随模型、补了 key）：填回去
    for (const k of ['apiKey', 'model'] as const) if (this.field(k).value !== next[k]) this.field(k).value = next[k];
    for (const section of this.o.sections ?? []) section.fill?.(next);
    const issues = this.problems(next);
    this.msg.textContent = issues.length ? issues.join(t('；', '; ')) : t(`已生效。请求地址：${models.endpoint(next, this.o.relay?.url)}`, `Saved. Requests go to ${models.endpoint(next, this.o.relay?.url)}`);
    this.o.onApply?.(next);
    return issues;
  }

  /** 显示 / 收起表单；打开时顺手拉一次模型列表。 */
  toggle(open = this.form.hidden) {
    this.guide.hidden = true;
    if (open) this.fill();
    this.form.hidden = !open;
    if (open && !this.loaded) void this.loadModels();
  }

  /** 打开表单并显示一句话（例如「请先勾选模型能看图」）。 */
  show(message: string) { this.toggle(true); this.msg.textContent = message; }

  async loadModels(): Promise<string[]> {
    const s = this.read();
    if (models.problems(s, { relayAvailable: this.o.relay?.available ?? false }).filter((p) => p !== models.missingModel()).length) return [];
    this.msg.textContent = t('正在获取模型列表…', 'Fetching the model list…');
    try {
      const ids = await models.listModels(s, undefined, this.o.relay?.url);
      this.loaded = true;
      this.list.replaceChildren(...ids.map((id) => h('option', { value: id })));
      this.o.onModels?.(ids);
      this.msg.textContent = ids.length ? t(`找到 ${ids.length} 个模型，可在输入框里选择。`, `Found ${ids.length} models; pick one in the field.`) : t('接口没有返回模型。', 'The endpoint returned no models.');
      return ids;
    } catch (error) { this.msg.textContent = (error as Error).message; return []; }
  }

  /** 首次引导：只要接口地址（没有时）、key、模型和宿主加的几项，写进同一份设置。 */
  openGuide(message = '') {
    const s = this.o.get();
    const askBase = !s.relay && !s.baseUrl;
    (this.guide.querySelector('.mw-guide-base') as HTMLElement).hidden = !askBase;
    const target = s.relay ? t('本站转发', 'the relay on this site') : s.baseUrl;
    this.guide.querySelector('.mw-guide-key-note')!.textContent = (target ? t(`用于 ${target}。`, `For ${target}. `) : '') + (s.loginAuth ? t('不填就用你在该站点的登录态。', 'Leave empty to use your login on that site.') : '');
    this.gfield('apiKey').placeholder = s.loginAuth ? t('可不填', 'Optional') : t('必填', 'Required');
    for (const name of ['baseUrl', 'apiKey', 'model'] as const) this.gfield(name).value = s[name];
    for (const name of this.o.locked?.fields ?? []) { const el = this.gfield(name); if (el) el.disabled = true; }
    if (s.remember) this.gfield('remember').checked = true;
    for (const section of this.o.guideSections ?? []) section.fill?.(s);
    this.fill();
    this.form.hidden = true; this.guide.hidden = false; this.guideMsg.textContent = message;
  }

  get guideOpen() { return !this.guide.hidden; }

  private fromGuide() {
    if (!(this.guide.querySelector('.mw-guide-base') as HTMLElement).hidden) this.field('baseUrl').value = this.gfield('baseUrl').value.trim();
    for (const name of ['apiKey', 'model'] as const) this.field(name).value = this.gfield(name).value.trim();
    this.field('remember').checked = this.gfield('remember').checked;
    let issues = this.apply();
    if (this.o.guideSections?.length) {
      let s = this.o.get();
      for (const section of this.o.guideSections) if (section.read) s = section.read(s);
      this.o.set(s); this.fill();
      issues = this.problems(s);
    }
    return issues;
  }

  private async guideModels() {
    this.fromGuide();
    const ids = await this.loadModels();
    this.guideMsg.textContent = this.msg.textContent ?? '';
    if (!this.gfield('model').value && ids.length) {
      const pick = this.o.preferredModel?.(ids) ?? ids[0]!;
      this.gfield('model').value = pick;
      // GPT、Grok 系列走 Responses 接口；别的保持当前接口类型
      if (/^(gpt-|grok)/i.test(pick)) this.field('api').value = 'openai-responses';
      this.fromGuide();
    }
  }
}
