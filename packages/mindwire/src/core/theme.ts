// 主题与场景胶囊：业务页（MindWire.init / setTheme / setScenes）定，随 PageInfo 通告给面板里的智能体。
// 两边共用这里的类型和校验：token 只收白名单里的名字、值按格式校验；自定义 CSS 去掉会加载外部资源的写法。
// 零依赖，page SDK 和智能体都能引。

/** 配色、圆角、字体。对应面板里的 --mw-* 变量；悬浮按钮、页面上的胶囊也用其中几项。 */
export type ThemeTokens = {
  /** 强调色（焦点框、胶囊边框、进度条） */
  accent?: string;
  /** 强调色上的文字 / 胶囊文字 */
  accentInk?: string;
  /** 强调色浅底（胶囊、选中项背景） */
  accentSoft?: string;
  /** 强调色描边（胶囊边框、摘要框） */
  accentLine?: string;
  /** 面板背景、正文、次要文字、分隔线、浅底 */
  bg?: string;
  fg?: string;
  muted?: string;
  line?: string;
  soft?: string;
  /** 用户气泡 */
  userBg?: string;
  userFg?: string;
  /** 主按钮（发送） */
  primaryBg?: string;
  primaryFg?: string;
  /** 圆角，如 8px */
  radius?: string;
  /** 字体族 */
  font?: string;
};

export type Theme = {
  /** auto 跟随系统；light / dark 固定 */
  colorScheme?: 'auto' | 'light' | 'dark';
  tokens?: ThemeTokens;
  /** 深色下覆盖的 token（colorScheme 为 auto 且系统是深色，或固定 dark 时生效） */
  dark?: ThemeTokens;
  /** 悬浮按钮：背景、前景色、图标（文字或 <svg> 标记）、悬停提示 */
  fab?: { bg?: string; fg?: string; icon?: string; text?: string };
  /** 追加给面板的 CSS（类名见 chat/style.ts，均以 mw- 开头）。@import、url() 会被去掉。 */
  css?: string;
};

/** 场景胶囊：点一下填进输入框，send 为 true 直接发送。 */
export type Scene = { label: string; prompt: string; send?: boolean; title?: string };
/** 胶囊显示在哪：面板里（空对话和输入框上方）、页面上（面板收起时悬浮按钮旁）、或两处都显示 */
export type ScenePlacement = 'panel' | 'page' | 'both';

export const TOKEN_VARS: Record<keyof ThemeTokens, string> = {
  accent: '--mw-accent', accentInk: '--mw-accent-ink', accentSoft: '--mw-accent-soft', accentLine: '--mw-accent-line',
  bg: '--mw-bg', fg: '--mw-fg', muted: '--mw-muted', line: '--mw-line', soft: '--mw-soft',
  userBg: '--mw-user-bg', userFg: '--mw-user-fg', primaryBg: '--mw-primary-bg', primaryFg: '--mw-primary-fg',
  radius: '--mw-radius', font: '--mw-font',
};

const COLOR = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\([\d\s.,%/+-]*(deg|turn|rad)?[\d\s.,%/+-]*\)|[a-z]{3,20})$/i;
const LENGTH = /^(0|\d{1,3}(\.\d+)?(px|rem|em|%))$/;
const FONT = /^[^;{}<>\\()]{1,200}$/u;

/** 单个 token 值是否合法；不合法的直接丢掉（不报错，主题只是装饰）。 */
export function validToken(name: string, value: unknown): value is string {
  if (typeof value !== 'string' || !(name in TOKEN_VARS)) return false;
  const v = value.trim();
  if (name === 'radius') return LENGTH.test(v);
  if (name === 'font') return FONT.test(v);
  return COLOR.test(v);
}

export const cleanTokens = (tokens: unknown): ThemeTokens => {
  const out: Record<string, string> = {};
  if (tokens && typeof tokens === 'object') for (const [k, v] of Object.entries(tokens)) if (validToken(k, v)) out[k] = v.trim();
  return out as ThemeTokens;
};

/** 自定义 CSS：去掉会加载外部资源或跳出 <style> 的写法，限长。 */
export function safeCss(css: unknown): string {
  if (typeof css !== 'string') return '';
  return css.slice(0, 20_000)
    .replace(/<\/?\s*style/gi, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\s*\([^)]*\)/gi, 'none')
    .replace(/expression\s*\(/gi, '(');
}

const str = (v: unknown, max: number) => typeof v === 'string' ? v.trim().slice(0, max) : '';

/** 收到的主题（来自另一个 origin 的页面）：只留认得、合法的部分。 */
export function cleanTheme(theme: unknown): Theme {
  if (!theme || typeof theme !== 'object') return {};
  const t = theme as Theme;
  const out: Theme = {};
  if (t.colorScheme === 'auto' || t.colorScheme === 'light' || t.colorScheme === 'dark') out.colorScheme = t.colorScheme;
  const tokens = cleanTokens(t.tokens); if (Object.keys(tokens).length) out.tokens = tokens;
  const dark = cleanTokens(t.dark); if (Object.keys(dark).length) out.dark = dark;
  const css = safeCss(t.css); if (css) out.css = css;
  if (t.fab && typeof t.fab === 'object') {
    const fab: NonNullable<Theme['fab']> = {};
    if (validToken('accent', t.fab.bg)) fab.bg = t.fab.bg.trim();
    if (validToken('accent', t.fab.fg)) fab.fg = t.fab.fg.trim();
    if (str(t.fab.icon, 20_000)) fab.icon = str(t.fab.icon, 20_000);
    if (str(t.fab.text, 60)) fab.text = str(t.fab.text, 60);
    if (Object.keys(fab).length) out.fab = fab;
  }
  return out;
}

export const MAX_SCENES = 8;

export function cleanScenes(scenes: unknown): Scene[] {
  if (!Array.isArray(scenes)) return [];
  return scenes.flatMap((s): Scene[] => {
    const label = str(s?.label, 24), prompt = str(s?.prompt, 2000);
    if (!label || !prompt) return [];
    const title = str(s?.title, 200);
    return [{ label, prompt, ...(s.send === true ? { send: true } : {}), ...(title ? { title } : {}) }];
  }).slice(0, MAX_SCENES);
}

/** token → 一段 CSS 变量声明（不含选择器）。 */
export const tokenDecls = (tokens: ThemeTokens = {}) =>
  Object.entries(tokens).map(([k, v]) => `${TOKEN_VARS[k as keyof ThemeTokens]}:${v}`).join(';');
