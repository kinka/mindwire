// chrome.storage.local 持久化层：技能、共享仓库源、扩展设置。
import type { ExtSettings, RegistrySource, StoredSkill } from './types.ts';

const KEYS = {
  skills: 'mw.ext.skills',
  sources: 'mw.ext.sources',
  settings: 'mw.ext.settings',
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
  return next;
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
