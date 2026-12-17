import { expect, test } from 'bun:test';
import { models } from '@kinka/mindwire/runtime';
import { resolveWorkbench, type WorkbenchSettings } from '../src/sidepanel/llm-settings.ts';

const chat = { ...models.defaults, baseUrl: 'https://chat.example.com', apiKey: 'chat-key', model: 'small', headers: 'x-a: 1' };
const own: WorkbenchSettings = { ...models.defaults, mode: 'follow', api: 'openai-responses', baseUrl: 'https://own.example.com', apiKey: 'own-key', model: 'big', thinking: 'high' };

test('工作台模型：跟随对话、只换模型、完全单独', () => {
  expect(resolveWorkbench(chat, own)).toBe(chat);
  // 只换模型：接口和 Key 总用对话当前的，不混进单独设置过的
  expect(resolveWorkbench(chat, { ...own, mode: 'same' })).toMatchObject({ baseUrl: chat.baseUrl, apiKey: 'chat-key', headers: 'x-a: 1', api: 'openai-responses', model: 'big', thinking: 'high' });
  const separate = resolveWorkbench(chat, { ...own, mode: 'own' });
  expect(separate).toMatchObject({ baseUrl: own.baseUrl, apiKey: 'own-key', headers: '', model: 'big' });
  expect(separate).not.toHaveProperty('mode');
});
