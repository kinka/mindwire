// 自带模型：设置只存在本浏览器，key 由浏览器直接发给网关；宿主若提供同源转发（relay），也可以经它转发（不落 key）。
// 纯浏览器直连时网关必须允许跨域（CORS）。
import type { Api, Context, Model, SimpleStreamOptions } from '@earendil-works/pi-ai';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import type { ThinkingLevel } from '@earendil-works/pi-agent-core';
import { t } from '../core/i18n.ts';

export type ApiKind = 'anthropic-messages' | 'openai-completions' | 'openai-responses';
export type Settings = {
  api: ApiKind;
  /** 经宿主的同源转发（relayUrl）发请求，不直连 baseUrl */
  relay: boolean;
  /** 直连的网关地址，relay 关闭时用 */
  baseUrl: string;
  apiKey: string;
  /** key 存 localStorage；否则只存本标签页 */
  remember: boolean;
  model: string;
  /** 每行一个 "Name: value" */
  headers: string;
  thinking: ThinkingLevel;
  /** 模型能看图 */
  vision: boolean;
  contextWindow: number;
  maxTokens: number;
  /** 接口认浏览器登录态（例如同源网关的 Cookie）：Key 可不填，不填时请求不带鉴权头、带上 Cookie */
  loginAuth?: boolean;
};

export const defaults: Settings = {
  api: 'anthropic-messages', relay: false, baseUrl: '', apiKey: '', remember: false, model: '', headers: '',
  thinking: 'off', vision: true, contextWindow: 200_000, maxTokens: 16_000,
};

/** 同源转发的默认地址：当前页面旁的 llm/（宿主可用 relayUrl 覆盖）。 */
export const defaultRelay = () => new URL('llm', location.href).href;

export type SettingsStoreOptions<S extends Settings> = {
  /** 非机密设置存放的 localStorage 键 */
  key: string;
  /** 机密字段 → 存放键；按 remember 存 localStorage 或 sessionStorage，不进 key 那条 JSON */
  secrets: Partial<Record<keyof S & string, string>>;
  defaults: S;
  /** 存储格式版本；读到别的版本时交给 migrate 处理 */
  version?: number;
  migrate?: (saved: Partial<S>, version: number | undefined) => Partial<S>;
};

/** 一个应用一份设置：键名、机密字段、默认值都由应用定（mindshare 用 mindshare.agent.*，控制台用 mindwire.*）。 */
export function settingsStore<S extends Settings>(options: SettingsStoreOptions<S>) {
  const secretEntries = () => Object.entries(options.secrets) as [keyof S & string, string][];
  return {
    load(): S {
      let saved: Partial<S> & { version?: number } = {};
      try { saved = JSON.parse(localStorage.getItem(options.key) ?? '{}'); } catch {}
      let { version, ...rest } = saved;
      let kept = rest as Partial<S>;
      if (options.migrate && version !== options.version) kept = options.migrate(kept, version);
      const out = { ...options.defaults, ...kept } as S;
      for (const [field, name] of secretEntries()) (out as any)[field] = localStorage.getItem(name) ?? sessionStorage.getItem(name) ?? '';
      return out;
    },
    store(s: S) {
      const rest: Record<string, unknown> = { ...s };
      for (const [field] of secretEntries()) delete rest[field];
      localStorage.setItem(options.key, JSON.stringify(options.version === undefined ? rest : { ...rest, version: options.version }));
      for (const [field, name] of secretEntries()) {
        localStorage.removeItem(name); sessionStorage.removeItem(name);
        const value = s[field];
        if (value) (s.remember ? localStorage : sessionStorage).setItem(name, String(value));
      }
    },
  };
}

const own = settingsStore<Settings>({ key: 'mindwire.settings', secrets: { apiKey: 'mindwire.key' }, defaults });
export const load = own.load;
export const store = own.store;

export function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf(':'); if (at < 1) continue;
    const name = line.slice(0, at).trim(); const value = line.slice(at + 1).trim();
    if (/^[A-Za-z0-9-]+$/.test(name)) out[name] = value;
  }
  return out;
}

/** SDK 拼路径的根地址：Anthropic 再加 /v1/messages，OpenAI 再加 /chat/completions 或 /responses。 */
export function endpoint(s: Settings, relayUrl?: string): string {
  // 常见误填：把完整的请求路径（…/v1/messages、…/v1/responses、…/v1/chat/completions）当成接口地址；
  // Anthropic 的根地址不带 /v1（SDK 自己加）。
  const root = (s.relay ? relayUrl ?? defaultRelay() : s.baseUrl).trim().replace(/\/+$/, '')
    .replace(/\/(messages|responses|chat\/completions|models)$/, '').replace(/\/+$/, '');
  if (s.api === 'anthropic-messages') return root.replace(/\/v1$/, '');
  return /\/v\d+$/.test(root) ? root : root + '/v1';
}

/** 设置里还缺什么；空数组表示能用。relay=false 时 relay 选项不可用（宿主没有转发）也会提示。 */
/** 「没填模型名」这条问题的文案（设置页据此判断还差的是不是只有模型名）。 */
export const missingModel = (): string => t('请填写模型名', 'Enter a model name');

export function problems(s: Settings, options: { relayAvailable?: boolean } = {}): string[] {
  const out: string[] = [];
  if (!s.model.trim()) out.push(missingModel());
  if (!s.apiKey.trim() && !s.loginAuth) out.push(t('请填写 API Key', 'Enter an API key'));
  if (s.relay && options.relayAvailable === false) out.push(t('当前部署没有同源转发，请填写接口地址直连', 'This deployment has no same-origin relay; enter an endpoint URL to connect directly'));
  else if (!s.relay) {
    if (!/^https?:\/\//.test(s.baseUrl)) out.push(t('请填写以 http(s):// 开头的接口地址', 'Enter an endpoint URL starting with http(s)://'));
    else if (typeof location !== 'undefined' && location.protocol === 'https:' && s.baseUrl.startsWith('http:')) out.push(t('HTTPS 页面不能直连 HTTP 接口（混合内容会被浏览器拦截），请改用同源转发', 'An HTTPS page cannot call an HTTP endpoint (the browser blocks mixed content); use the same-origin relay'));
  }
  return out;
}

export function model(s: Settings, relayUrl?: string): Model<Api> {
  return {
    id: s.model.trim(), name: s.model.trim(), api: s.api, provider: 'mindwire', baseUrl: endpoint(s, relayUrl),
    reasoning: s.thinking !== 'off', input: s.vision ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: s.contextWindow, maxTokens: s.maxTokens,
    headers: parseHeaders(s.headers),
  } as Model<Api>;
}

// 用到时才建：模块顶层不做事，只引用页面连接的打包方能把这些都摇掉
type StreamApi = ReturnType<typeof anthropicMessagesApi>;
let apis: Record<ApiKind, StreamApi> | null = null;
const api = (kind: ApiKind) => (apis ??= { 'anthropic-messages': anthropicMessagesApi(), 'openai-completions': openAICompletionsApi(), 'openai-responses': openAIResponsesApi() } as Record<ApiKind, StreamApi>)[kind];
export const MAX_RETRIES = 2;

/** 用登录态：Key 留空且接口认登录态时，请求不带鉴权头（带了网关就不再看 Cookie）。
 *  Cookie 只在同源时带（same-origin）：跨站带 Cookie 要求接口 CORS 允许凭据，而这类网关通常只认同源 Cookie。 */
export const usesLogin = (s: Settings) => !!s.loginAuth && !s.apiKey.trim();
export const loginFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.delete('x-api-key'); headers.delete('authorization');
  return fetch(input, { ...init, headers, credentials: 'same-origin' });
};

/** 模型请求失败时给用户看的说明：出了什么事、下一步做什么，外加可以一键做的动作。 */
export type FailureHelp = {
  /** 一句话说明 + 建议 */
  text: string;
  /** 原始错误（与 text 相同时不必再显示） */
  detail: string;
  /** 登录页：在新标签页登录，回来再重试 */
  login?: string;
  /** 部署推荐的接口地址：当前没在用它时，可以一键改回 */
  suggest?: string;
  /** 值得打开模型设置看看 */
  settings?: boolean;
};

export type FailureContext = {
  /** 这次请求的根地址（runtime.endpoint()） */
  endpoint: string;
  /** 部署推荐的接口地址（ConsoleConfig.llm.baseUrl） */
  suggested?: string;
  /** 推荐接口的登录页：用登录态访问推荐接口、被拒时引导去登录 */
  loginUrl?: string;
  /** 本页 origin，默认 location.origin */
  origin?: string;
};

const NETWORK = /connection error|failed to fetch|networkerror|load failed|fetch failed|network request failed|err_[a-z_]+/i;
const sameUrl = (a: string, b: string) => a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '');
const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };
const originOf = (url: string) => { try { return new URL(url).origin; } catch { return ''; } };

/** 「401 {json}」里网关自己说的那句。 */
function gatewaySaid(detail: string): string {
  const body = detail.replace(/^\d{3}\s*/, '').trim();
  try {
    const j = JSON.parse(body);
    const said = j?.error?.message ?? j?.error_msg ?? j?.message ?? j?.detail ?? (typeof j?.error === 'string' ? j.error : '');
    return typeof said === 'string' ? said.trim() : '';
  } catch { return body.length <= 200 ? body : ''; }
}

/** 把 SDK 的错误（「Connection error.」「401 {...}」）翻译成用户能照着做的说明。 */
export function explainFailure(message: string | undefined, s: Settings, ctx: FailureContext): FailureHelp {
  const detail = message?.trim() || t('未知错误', 'Unknown error');
  const status = Number(/^(\d{3})\b/.exec(detail)?.[1] ?? 0);
  const said = status ? gatewaySaid(detail) : '';
  const quote = said ? t(`：${said}`, `: ${said}`) : '';
  const host = hostOf(ctx.endpoint);
  const here = ctx.origin ?? (typeof location !== 'undefined' ? location.origin : '');
  const crossOrigin = !!here && !!originOf(ctx.endpoint) && originOf(ctx.endpoint) !== here;
  const onSuggested = !s.relay && !!ctx.suggested && sameUrl(s.baseUrl, ctx.suggested);
  const suggest = !s.relay && ctx.suggested && !onSuggested ? ctx.suggested : undefined;
  const orSuggest = suggest ? t('，或者改回部署推荐的接口地址', ', or switch back to the endpoint recommended by this deployment') : '';
  const help = (text: string, extra: Omit<FailureHelp, 'text' | 'detail'> = {}): FailureHelp => ({ text, detail, ...extra });

  if (!status && NETWORK.test(detail)) {
    if (crossOrigin) {
      const headers = s.api === 'anthropic-messages' ? 'anthropic-*、x-stainless-*' : 'authorization、x-stainless-*';
      return help(t(`连不上 ${host}。它和本页不同源，最常见的原因是浏览器拦下了跨域请求：对方要允许本站跨域（放行 OPTIONS 预检和 ${headers} 等请求头）。也可能是地址写错或网络不通。${usesLogin(s) ? '另外，登录态只发给和本页同源的接口，跨域时要填 API Key。' : ''}请检查接口地址${orSuggest}。`,
        `Cannot reach ${host}. It is a different origin from this page, and the usual cause is the browser blocking the cross-origin request: the server must allow this site (answer the OPTIONS preflight and allow headers such as ${headers}). The URL may also be wrong or the network down.${usesLogin(s) ? ' Also, your login session is only sent to same-origin endpoints; cross-origin needs an API key.' : ''} Check the endpoint URL${orSuggest}.`), { suggest, settings: true });
    }
    return help(t(`连不上 ${host}：网络不通，或者服务没有启动。稍后点「重试」；一直这样请检查接口地址。`, `Cannot reach ${host}: the network is down or the service is not running. Click Retry later; if it keeps failing, check the endpoint URL.`), { settings: true });
  }
  if (/no api key/i.test(detail)) return help(t('还没有填 API Key：请在模型设置里填写。', 'No API key yet: add one in Model settings.'), { settings: true });

  if (status === 401 || status === 403) {
    if (usesLogin(s)) {
      // 登录态靠同源 Cookie（loginFetch 只在同源时带），跨域接口永远收不到
      if (crossOrigin) return help(t(`${host} 收不到你的登录态：登录态（Cookie）只会发给和本页同源的接口。请在模型设置里填 API Key${orSuggest}。`, `${host} does not get your login session: cookies are only sent to same-origin endpoints. Add an API key in Model settings${orSuggest}.`), { suggest, settings: true });
      const login = (onSuggested || s.relay) ? ctx.loginUrl : undefined;
      if (login) {
        return help(status === 401
          ? t(`需要先登录：你还没有登录 ${hostOf(login)}，或者登录已过期。点「去登录」，在新打开的页面登录后，回到这里点「重试」。`, `Sign-in needed: you are not signed in to ${hostOf(login)}, or the session expired. Click Sign in, sign in on the new page, then come back and click Retry.`)
          : t(`接口拒绝了请求（403）${quote}。如果是登录过期，点「去登录」重新登录后回来点「重试」；否则请在模型设置里填一个有权限的 API Key。`, `The endpoint refused the request (403)${quote}. If your session expired, click Sign in and then Retry; otherwise add an API key with access in Model settings.`), { login, settings: status === 403 });
      }
      return help(t(`接口要求登录（${status}）${quote}。请先登录 ${host} 再回来点「重试」，或者在模型设置里填 API Key${orSuggest}。`, `The endpoint requires sign-in (${status})${quote}. Sign in to ${host} and click Retry, or add an API key in Model settings${orSuggest}.`), { suggest, settings: true });
    }
    return help(t(`API Key 不对、已过期或没有权限（${status}）${quote}。请在模型设置里换一个 Key。`, `The API key is wrong, expired or lacks access (${status})${quote}. Use another key in Model settings.`), { settings: true });
  }
  if ((status === 400 || status === 404 || status === 422) && /model/i.test(said)) {
    return help(t(`接口不认模型「${s.model}」${quote}。请在模型设置里换一个模型（可以点「获取列表」）。`, `The endpoint does not know model "${s.model}"${quote}. Pick another model in Model settings (Fetch list helps).`), { settings: true });
  }
  if (status === 404) {
    return help(t(`接口地址不对：${ctx.endpoint} 下没有找到模型接口（404）。接口地址只填到网关根，不要带 /v1/messages、/chat/completions 之类的路径${orSuggest}。`, `Wrong endpoint URL: no model API under ${ctx.endpoint} (404). Use the gateway root only, without paths like /v1/messages or /chat/completions${orSuggest}.`), { suggest, settings: true });
  }
  if (status === 413) return help(t('请求太大（413）：对话或图片超出了接口的限制。可以点「整理上下文」，或者去掉大图再试。', 'Request too large (413): the conversation or images exceed the endpoint limit. Compact the context or drop large images and try again.'));
  if (status === 429) return help(t(`请求太频繁，或者额度用完了（429）${quote}。稍等片刻再点「重试」。`, `Too many requests or quota used up (429)${quote}. Wait a moment, then click Retry.`));
  if (status >= 500) return help(t(`接口出错（${status}）${quote}。模型服务暂时不可用，已经自动重试过；稍后再点「重试」，一直这样请联系接口维护方。`, `Endpoint error (${status})${quote}. The model service is unavailable and was already retried; click Retry later, and contact whoever runs the endpoint if it persists.`));
  if (status === 400) return help(t(`接口拒绝了这次请求（400）${quote}。`, `The endpoint rejected this request (400)${quote}.`), { settings: true });
  return help(detail);
}

export function streamFn(current: () => Settings) {
  return (m: Model<Api>, context: Context, options?: SimpleStreamOptions) => {
    const s = current();
    // SDK 没有 key 会直接报错，给个占位值，再由 loginFetch 把它对应的鉴权头去掉
    const auth = usesLogin(s) ? { apiKey: 'login', fetch: loginFetch as typeof fetch } : { apiKey: s.apiKey.trim() };
    // 连接错误、408/409/429、5xx 在开始流式返回前按退避重试；调用方可传 0。
    return api(m.api as ApiKind).streamSimple(m, context, { maxRetries: MAX_RETRIES, ...options, ...auth });
  };
}

/** 网关 /v1/models 里的模型 id，给选择框用。尽力而为：很多网关不提供。 */
export async function listModels(s: Settings, signal?: AbortSignal, relayUrl?: string): Promise<string[]> {
  const root = endpoint(s, relayUrl).replace(/\/v\d+$/, '');
  const key = s.apiKey.trim();
  let response: Response;
  if (usesLogin(s)) response = await fetch(root + '/v1/models', { credentials: 'same-origin', signal });
  else if (s.api === 'anthropic-messages') {
    // 有的网关见到 anthropic-version 会回 Anthropic 形状的列表并改写非 Claude 的 id（反转加前缀），发回去就不认了。
    // 先不带它问；官方接口要求带，失败再补上。
    response = await fetch(root + '/v1/models', { headers: { 'x-api-key': key }, signal });
    if (!response.ok) response = await fetch(root + '/v1/models', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, signal });
  } else response = await fetch(root + '/v1/models', { headers: { authorization: `Bearer ${key}` }, signal });
  if (!response.ok) {
    // 不少网关（例如只转发对话请求的）没有 /v1/models：不影响使用，手填模型名即可
    const hint = [401, 403, 404, 405, 501].includes(response.status) ? t('。这个接口可能不提供模型列表，可以直接填写模型名', '. This endpoint may not offer a model list; type the model name instead') + (response.status === 401 || response.status === 403 ? t('（Key 不对也会这样）', ' (a wrong key also causes this)') : '') : '';
    throw new Error(t(`获取模型列表失败（${response.status}）${hint}`, `Could not fetch the model list (${response.status})${hint}`));
  }
  const body = await response.json();
  return (body.data ?? body.models ?? []).map((m: { id?: string; name?: string }) => m.id ?? m.name).filter(Boolean).sort();
}
