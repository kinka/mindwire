// chrome.storage.local 持久化层：技能、共享仓库源、扩展设置。
import { validRecords, type VerifiedMap } from './verify.ts';
import type { ExtSettings, RegistrySource, StoredSkill } from './types.ts';

const KEYS = {
  skills: 'mw.ext.skills',
  sources: 'mw.ext.sources',
  settings: 'mw.ext.settings',
  verified: 'mw.ext.verified',
  history: 'mw.ext.history',
} as const;

export const DEFAULT_SETTINGS: ExtSettings = {
  showFab: false,
};

export const DEFAULT_SOURCES: RegistrySource[] = [
  {
    id: 'mindwire-official',
    name: 'MindWire Official Skills',
    spec: 'https://raw.githubusercontent.com/kinka/mindwire/main/skills/registry.json',
    enabled: true,
  },
];

export async function loadSkills(): Promise<StoredSkill[]> {
  const res = await chrome.storage.local.get(KEYS.skills);
  const list = res[KEYS.skills];
  return Array.isArray(list) ? list as StoredSkill[] : [];
}

export async function saveSkills(skills: StoredSkill[]): Promise<void> {
  await chrome.storage.local.set({ [KEYS.skills]: skills });
}

export async function upsertSkill(skill: StoredSkill): Promise<StoredSkill[]> {
  const list = await loadSkills();
  const idx = list.findIndex((s) => s.id === skill.id);
  const next = idx >= 0
    ? list.map((s, i) => (i === idx ? skill : s))
    : [skill, ...list];
  await saveSkills(next);
  return next;
}

export async function deleteSkill(id: string): Promise<StoredSkill[]> {
  const list = await loadSkills();
  const next = list.filter((s) => s.id !== id);
  await saveSkills(next);
  await updateMap<VerifiedMap>(KEYS.verified, (all) => { delete all[id]; });
  await updateMap<SkillVersion[]>(KEYS.history, (all) => { delete all[id]; });
  return next;
}

// ---------- 验证记录与历史版本 ----------
// 单独存放，不写进技能本身：更新它们不需要重新注入页面，导出和共享时也不会带出去。

/** 一个保存过的版本；note 是这一版改了什么。 */
export type SkillVersion = { at: number; code: string; note: string; verified: VerifiedMap };
const HISTORY_LIMIT = 10;

async function loadMap<T>(key: string): Promise<Record<string, T>> {
  const value = (await chrome.storage.local.get(key))[key];
  return value && typeof value === 'object' ? value as Record<string, T> : {};
}

let writing: Promise<unknown> = Promise.resolve();
/** 读-改-写排队执行，连续几次调用成功时不会互相覆盖。 */
function updateMap<T>(key: string, change: (all: Record<string, T>) => void): Promise<void> {
  const run = writing.then(async () => {
    const all = await loadMap<T>(key);
    change(all);
    await chrome.storage.local.set({ [key]: all });
  });
  writing = run.catch(() => {});
  return run;
}

export const loadVerified = () => loadMap<VerifiedMap>(KEYS.verified);
export const loadHistory = async (id: string): Promise<SkillVersion[]> => (await loadMap<SkillVersion[]>(KEYS.history))[id] ?? [];

/** 记下验证通过的动作；和当前代码对不上的旧记录顺便清掉。 */
export function addVerified(id: string, code: string, records: VerifiedMap): Promise<void> {
  return updateMap<VerifiedMap>(KEYS.verified, (all) => { all[id] = validRecords(code, { ...all[id], ...records }); });
}

/** 保存技能并留下历史版本。verified 是这次新增的验证记录；代码没变时不产生新版本。 */
export async function saveSkillVersion(skill: StoredSkill, note: string, verified: VerifiedMap = {}): Promise<void> {
  const previous = (await loadSkills()).find((s) => s.id === skill.id);
  const known = (await loadVerified())[skill.id] ?? {};
  await upsertSkill(skill);
  await addVerified(skill.id, skill.code, verified);
  if (previous?.code === skill.code) return;
  const now = (await loadVerified())[skill.id] ?? {};
  await updateMap<SkillVersion[]>(KEYS.history, (all) => {
    const list = all[skill.id] ?? [];
    // 换代码前，把旧版最新的验证记录一起存下来，恢复时不用重新验证
    if (previous && list[0]?.code === previous.code) list[0] = { ...list[0], verified: known };
    else if (previous) list.unshift({ at: previous.updatedAt, code: previous.code, note: list.length ? '未记录说明的版本' : '最初的版本', verified: known });
    list.unshift({ at: skill.updatedAt, code: skill.code, note, verified: now });
    all[skill.id] = list.slice(0, HISTORY_LIMIT);
  });
}

export async function loadSources(): Promise<RegistrySource[]> {
  const res = await chrome.storage.local.get(KEYS.sources);
  const list = res[KEYS.sources];
  return Array.isArray(list) ? list as RegistrySource[] : [...DEFAULT_SOURCES];
}

export async function saveSources(sources: RegistrySource[]): Promise<void> {
  await chrome.storage.local.set({ [KEYS.sources]: sources });
}

export async function loadSettings(): Promise<ExtSettings> {
  const res = await chrome.storage.local.get(KEYS.settings);
  const raw = res[KEYS.settings];
  if (raw && typeof raw === 'object') {
    return { ...DEFAULT_SETTINGS, ...(raw as Partial<ExtSettings>) };
  }
  return { ...DEFAULT_SETTINGS };
}

export async function saveSettings(patch: Partial<ExtSettings>): Promise<ExtSettings> {
  const next = { ...(await loadSettings()), ...patch };
  await chrome.storage.local.set({ [KEYS.settings]: next });
  return next;
}
