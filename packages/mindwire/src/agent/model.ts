// 自带模型：设置只存在本浏览器，key 由浏览器直接发给网关。纯浏览器版没有同源转发，网关必须允许跨域（CORS）。
import type { Api, Context, Model, SimpleStreamOptions } from '@earendil-works/pi-ai';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';

export type ApiKind = 'anthropic-messages' | 'openai-completions' | 'openai-responses';
export type Settings = { api: ApiKind; baseUrl: string; apiKey: string; model: string; headers: string; remember: boolean };

const KEY = 'mindwire.settings';
const SECRET = 'mindwire.key';
export const defaults: Settings = { api: 'anthropic-messages', baseUrl: '', apiKey: '', model: '', headers: '', remember: false };

export function load(): Settings {
  let saved: Partial<Settings> = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch {}
  return { ...defaults, ...saved, apiKey: localStorage.getItem(SECRET) ?? sessionStorage.getItem(SECRET) ?? '' };
}

export function store(s: Settings) {
  const { apiKey, ...rest } = s;
  localStorage.setItem(KEY, JSON.stringify(rest));
  localStorage.removeItem(SECRET); sessionStorage.removeItem(SECRET);
  if (apiKey) (s.remember ? localStorage : sessionStorage).setItem(SECRET, apiKey);
}

export function problems(s: Settings): string[] {
  const out: string[] = [];
  if (!/^https?:\/\//.test(s.baseUrl)) out.push('接口地址须以 http(s):// 开头');
  else if (location.protocol === 'https:' && s.baseUrl.startsWith('http:')) out.push('HTTPS 页面不能直连 HTTP 接口（混合内容）');
  if (!s.apiKey.trim()) out.push('缺 API Key');
  if (!s.model.trim()) out.push('缺模型名');
  return out;
}

function headers(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf(':'); if (at < 1) continue;
    const name = line.slice(0, at).trim(); if (/^[A-Za-z0-9-]+$/.test(name)) out[name] = line.slice(at + 1).trim();
  }
  return out;
}

export function model(s: Settings): Model<Api> {
  const root = s.baseUrl.replace(/\/+$/, '');
  const baseUrl = s.api !== 'anthropic-messages' && !/\/v\d+$/.test(root) ? root + '/v1' : root;
  return {
    id: s.model.trim(), name: s.model.trim(), api: s.api, provider: 'mindwire', baseUrl,
    reasoning: false, input: ['text', 'image'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000, maxTokens: 16_000, headers: headers(s.headers),
  } as Model<Api>;
}

// 用到时才建：模块顶层不做事，只引用页面连接的打包方能把这些都摇掉
let apis: Record<ApiKind, ReturnType<typeof anthropicMessagesApi>> | null = null;
const api = (kind: ApiKind) => (apis ??= { 'anthropic-messages': anthropicMessagesApi(), 'openai-completions': openAICompletionsApi(), 'openai-responses': openAIResponsesApi() } as Record<ApiKind, ReturnType<typeof anthropicMessagesApi>>)[kind];
export function streamFn(current: () => Settings) {
  return (m: Model<Api>, context: Context, options?: SimpleStreamOptions) =>
    api(m.api as ApiKind).streamSimple(m, context, { maxRetries: 2, ...options, apiKey: current().apiKey.trim() });
}
