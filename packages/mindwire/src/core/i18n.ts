// 界面语言：中文 / 英文两种，文案就地写成 t('中文', 'English')。
// 取值顺序：setLang() > 地址栏 ?lang= > localStorage mindwire.lang > 浏览器语言（zh* 为中文，其余英文）。
// 只管界面文案；给模型的提示词、工具说明不翻译（系统提示词要求模型按用户的语言回答）。

export type Lang = 'zh' | 'en';

const STORE_KEY = 'mindwire.lang';
// core 也在 Node（中继）里用，没有 DOM 类型：浏览器全局对象都经 globalThis 取
const g = globalThis as any;
let current: Lang | undefined;

const normalize = (value: unknown): Lang | undefined =>
  typeof value === 'string' && value ? (/^zh/i.test(value) ? 'zh' : 'en') : undefined;

/** 显式指定的语言（地址栏 ?lang= 或本地存储），没有指定返回 undefined。页面 SDK 据此把语言传给面板。 */
export function explicitLang(): Lang | undefined {
  try {
    if (g.location?.search !== undefined) {
      const q = normalize(new URLSearchParams(g.location.search).get('lang'));
      if (q) return q;
    }
  } catch { /* 非浏览器 */ }
  try { return normalize(g.localStorage?.getItem(STORE_KEY)); } catch { return undefined; }
}

export function lang(): Lang {
  if (current) return current;
  const nav: string | undefined = g.navigator?.languages?.[0] ?? g.navigator?.language;
  current = explicitLang() ?? normalize(nav) ?? 'en';
  return current;
}

/** 指定界面语言；remember 为真时记到本地存储（之后打开都用它）。已经画好的界面不会自动重画。 */
export function setLang(value: Lang, options: { remember?: boolean } = {}): void {
  current = value;
  if (options.remember) { try { g.localStorage?.setItem(STORE_KEY, value); } catch { /* 隐私模式 */ } }
  const root = g.document?.documentElement;
  if (root && !root.lang) root.lang = value === 'zh' ? 'zh-CN' : 'en';
}

/** 按当前语言取文案。 */
export const t = (zh: string, en: string): string => (lang() === 'zh' ? zh : en);
