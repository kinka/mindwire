// 模型设置：侧边栏和技能工作台共用。
import { models, type Settings } from '@kinka/mindwire/runtime';

export const savedSettings = models.settingsStore({
  key: 'mindwire.ext.llm.settings',
  secrets: { apiKey: 'mindwire.ext.llm.key' },
  defaults: { ...models.defaults },
});

const SESSION_KEY = 'mw.ext.llm.session-key';

/** 没勾「记住」的 Key 只在当前窗口里，放进 storage.session（不落盘）让工作台也能用。 */
export const shareSettings = (s: Settings) => chrome.storage.session.set({ [SESSION_KEY]: s.apiKey });

export async function loadSharedSettings(): Promise<Settings> {
  const settings = savedSettings.load();
  if (!settings.apiKey) settings.apiKey = String((await chrome.storage.session.get(SESSION_KEY))[SESSION_KEY] ?? '');
  return settings;
}

/**
 * 工作台自己的模型：
 * follow 跟随对话；same 用对话的接口和 Key，只换模型；own 接口、Key、模型都单独设置。
 */
export type WorkbenchSettings = Settings & { mode: 'follow' | 'same' | 'own' };

export const workbenchSettings = models.settingsStore<WorkbenchSettings>({
  key: 'mindwire.ext.workbench.llm.settings',
  secrets: { apiKey: 'mindwire.ext.workbench.llm.key' },
  defaults: { ...models.defaults, remember: true, mode: 'follow' },
});

/** 工作台实际使用的设置。same 的接口和 Key 每次取对话当前的，对话里换了 Key 这边不用再改。 */
export function resolveWorkbench(chat: Settings, own: WorkbenchSettings): Settings {
  if (own.mode === 'follow') return chat;
  const { mode, ...settings } = own;
  if (mode === 'own') return settings;
  const { api, model, thinking, vision } = own;
  return { ...chat, api, model, thinking, vision };
}
