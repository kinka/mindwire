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
