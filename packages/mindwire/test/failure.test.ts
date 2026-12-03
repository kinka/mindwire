// 模型请求失败的说明：把 SDK 的错误翻译成能照着做的话，并给出去登录 / 改回推荐地址 / 打开设置。
import { expect, test } from 'bun:test';
import { defaults, explainFailure, type Settings } from '../src/agent/model.ts';

const HERE = 'https://hybrid.example.com';
const SUGGESTED = 'https://hybrid.example.com/cura/api/llm/';
const LOGIN = 'https://hybrid.example.com/cura/';
const onSuggested: Settings = { ...defaults, baseUrl: SUGGESTED, model: 'dsf', loginAuth: true };
const ctx = (s: Settings) => ({ endpoint: s.baseUrl.replace(/\/+$/, ''), suggested: SUGGESTED, loginUrl: LOGIN, origin: HERE });
const AUTH_401 = '401 {"type":"error","error":{"type":"authentication_error","message":"需要登录态或有效的 API Key"}}';

test('推荐接口 + 登录态 + 401：给「去登录」', () => {
  const help = explainFailure(AUTH_401, onSuggested, ctx(onSuggested));
  expect(help.login).toBe(LOGIN);
  expect(help.suggest).toBeUndefined();
  expect(help.text).toContain('需要先登录');
  expect(help.detail).toBe(AUTH_401);
});

test('填了 Key 的 401：说 Key 的问题，不给登录', () => {
  const s = { ...onSuggested, apiKey: 'k' };
  const help = explainFailure(AUTH_401, s, ctx(s));
  expect(help.login).toBeUndefined();
  expect(help.text).toContain('API Key 不对');
  expect(help.text).toContain('需要登录态或有效的 API Key');
  expect(help.settings).toBe(true);
});

test('别的接口地址的 401：不拿推荐接口的登录页去引导', () => {
  const s = { ...onSuggested, baseUrl: 'https://hybrid.example.com/other/llm/' };
  const help = explainFailure(AUTH_401, s, ctx(s));
  expect(help.login).toBeUndefined();
  expect(help.suggest).toBe(SUGGESTED);
});

test('跨域连不上：说明 CORS，带上登录态只发同源，给改回推荐地址', () => {
  const s = { ...onSuggested, baseUrl: 'https://prod.example.com/cura/api/llm/' };
  const help = explainFailure('Connection error.', s, ctx(s));
  expect(help.text).toContain('prod.example.com');
  expect(help.text).toContain('跨域');
  expect(help.text).toContain('x-stainless-*');
  expect(help.text).toContain('登录态只发给和本页同源的接口');
  expect(help.suggest).toBe(SUGGESTED);
  expect(help.login).toBeUndefined();
});

test('同源连不上：网络或服务的问题，不提跨域', () => {
  const help = explainFailure('Failed to fetch', onSuggested, ctx(onSuggested));
  expect(help.text).toContain('网络不通');
  expect(help.text).not.toContain('跨域');
  expect(help.suggest).toBeUndefined();
});

test('404：接口地址只填到网关根', () => {
  const s = { ...onSuggested, baseUrl: 'https://hybrid.example.com/nope/', apiKey: 'k' };
  const help = explainFailure('404 {"error_msg":"404 Route Not Found"}', s, ctx(s));
  expect(help.text).toContain('接口地址不对');
  expect(help.suggest).toBe(SUGGESTED);
});

test('模型名不对、限流、服务出错、未知错误', () => {
  const s = { ...onSuggested, apiKey: 'k' };
  expect(explainFailure('400 {"error":{"message":"model not found: dsx"}}', s, ctx(s)).text).toContain('不认模型「dsf」');
  expect(explainFailure('429 {"error":{"message":"rate limited"}}', s, ctx(s)).text).toContain('429');
  expect(explainFailure('502 Bad Gateway', s, ctx(s)).text).toContain('已经自动重试过');
  const odd = explainFailure('something odd', s, ctx(s));
  expect(odd.text).toBe('something odd');
  expect(odd.detail).toBe(odd.text);
});
