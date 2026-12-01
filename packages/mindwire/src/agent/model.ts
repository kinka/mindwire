// 自带模型：设置只存在本浏览器，key 由浏览器直接发给网关；宿主若提供同源转发（relay），也可以经它转发（不落 key）。
// 纯浏览器直连时网关必须允许跨域（CORS）。
import type { Api, Context, Model, SimpleStreamOptions } from '@earendil-works/pi-ai';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import type { ThinkingLevel } from '@earendil-works/pi-agent-core';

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
export function problems(s: Settings, options: { relayAvailable?: boolean } = {}): string[] {
  const out: string[] = [];
  if (!s.model.trim()) out.push('请填写模型名');
  if (!s.apiKey.trim() && !s.loginAuth) out.push('请填写 API Key');
  if (s.relay && options.relayAvailable === false) out.push('当前部署没有同源转发，请填写接口地址直连');
  else if (!s.relay) {
    if (!/^https?:\/\//.test(s.baseUrl)) out.push('请填写以 http(s):// 开头的接口地址');
    else if (typeof location !== 'undefined' && location.protocol === 'https:' && s.baseUrl.startsWith('http:')) out.push('HTTPS 页面不能直连 HTTP 接口（混合内容会被浏览器拦截），请改用同源转发');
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
    const hint = [401, 403, 404, 405, 501].includes(response.status) ? '。这个接口可能不提供模型列表，可以直接填写模型名' + (response.status === 401 || response.status === 403 ? '（Key 不对也会这样）' : '') : '';
    throw new Error(`获取模型列表失败（${response.status}）${hint}`);
  }
  const body = await response.json();
  return (body.data ?? body.models ?? []).map((m: { id?: string; name?: string }) => m.id ?? m.name).filter(Boolean).sort();
}
