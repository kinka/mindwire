// 登录态鉴权：接口认 Cookie 时 Key 可不填，请求不带鉴权头、带上 Cookie。
import { afterEach, expect, test } from 'bun:test';
import { defaults, loginFetch, problems, usesLogin } from '../src/agent/model.ts';

const base = { ...defaults, baseUrl: 'https://gw.example.com/llm/', model: 'm' };

test('loginAuth 时 Key 可不填', () => {
  expect(problems(base)).toContain('请填写 API Key');
  expect(problems({ ...base, loginAuth: true })).toEqual([]);
  expect(usesLogin({ ...base, loginAuth: true })).toBe(true);
  expect(usesLogin({ ...base, loginAuth: true, apiKey: 'k' })).toBe(false);
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test('loginFetch 去掉鉴权头、只在同源带 Cookie，其余头保留', async () => {
  let seen: RequestInit | undefined;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => { seen = init; return new Response('{}'); }) as typeof fetch;
  await loginFetch('https://gw.example.com/llm/v1/messages', { method: 'POST', headers: { 'x-api-key': 'login', authorization: 'Bearer login', 'anthropic-version': '2023-06-01' } });
  const headers = new Headers(seen!.headers);
  expect(headers.has('x-api-key')).toBe(false);
  expect(headers.has('authorization')).toBe(false);
  expect(headers.get('anthropic-version')).toBe('2023-06-01');
  expect(seen!.credentials).toBe('same-origin');
  expect(seen!.method).toBe('POST');
});
