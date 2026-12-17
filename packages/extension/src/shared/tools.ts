// 页面里实际加载到的技能与动作清单：给侧边栏展示「智能体现在能用哪些工具」。
// 数据来自页面运行时，不是从源码里猜的，所以和智能体拿到的一致。
import { availability, type ActionDefinition, type SideEffect, type SkillDefinition, type ToolDefinition } from '@kinka/mindwire/core';

export type LiveParam = { name: string; type?: string; required: boolean; description?: string };

export type LiveAction = {
  name: string;
  description: string;
  sideEffect: SideEffect;
  /** true 可用；字符串是暂不可用的原因。available() 返回 false 的动作不会出现在清单里。 */
  available: true | string;
  params: LiveParam[];
  /** 当前代码上验证通过过（由侧边栏按验证记录填写） */
  verified?: boolean;
};

export type LiveSkill = {
  /** 插件存储里的 id，用来对应技能卡片（可能和源码里的 id 不同）。 */
  storedId: string;
  /** 源码里的 id，也就是模型看到的工具名。 */
  id: string;
  name: string;
  description: string;
  available: boolean | string;
  actions: LiveAction[];
  /** 会主动发的通知：名字 → 什么时候发 */
  events?: Record<string, string>;
  /** 技能作者写的使用场景 */
  scenes?: SkillScene[];
  /** 技能没能加载的原因；有它时 actions 为空。 */
  error?: string;
};

export type SkillScene = { label: string; prompt: string };

/** 场景来自技能源码，格式不对的直接忽略。 */
export function cleanScenes(raw: unknown): SkillScene[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((s) => {
    const label = typeof s?.label === 'string' ? s.label.trim().slice(0, 30) : '';
    const prompt = typeof s?.prompt === 'string' ? s.prompt.trim().slice(0, 1_000) : '';
    return label && prompt ? [{ label, prompt }] : [];
  }).slice(0, 6);
}

/** 要用户先补内容的场景只填进输入框，其余点了直接发送。 */
export const sendsDirectly = (scene: SkillScene) => !/【[^】]*】/.test(scene.prompt);

/**
 * 当前页面能一键开始的场景：各技能轮流取，最多 6 个。
 * 技能没写场景时，用一个不需要填参数的读取动作顶上；最后总有一个「还能做什么」让智能体结合页面给建议。
 */
export function pageScenes(skills: LiveSkill[]): SkillScene[] {
  const usable = skills.filter((s) => !s.error && s.available === true && s.actions.length);
  if (!usable.length) return [];
  const groups = usable.map((skill) => {
    if (skill.scenes?.length) return skill.scenes;
    const read = skill.actions.find((a) => a.sideEffect === 'none' && a.available === true && a.description && !a.params.some((p) => p.required));
    if (!read) return [];
    const what = read.description.split(/[，,。；;（(\n]/)[0]!.trim();
    return [{ label: what.slice(0, 18), prompt: `用「${skill.name}」${what}，挑重点整理给我。` }];
  });
  const picked: SkillScene[] = [];
  for (let i = 0; i < 6; i++) for (const g of groups) if (g[i] && picked.length < 6) picked.push(g[i]!);
  return [...picked, { label: '还能帮我做什么？', prompt: '先看一下当前页面的内容和可用的页面技能，再结合页面上的真实内容，给我 3 个现在就能做的具体例子，做成可以直接点的按钮。先不要执行任何操作。' }];
}

export const EFFECT_LABEL: Record<SideEffect, string> = {
  none: '读取',
  ui: '操作界面',
  navigation: '跳转',
  write: '写入 · 需确认',
};

function liveParams(action: ActionDefinition): LiveParam[] {
  const props = (action.paramsSchema?.properties ?? {}) as Record<string, { type?: unknown; description?: unknown }>;
  const required = Array.isArray(action.paramsSchema?.required) ? action.paramsSchema.required as string[] : [];
  const names = [...new Set([...Object.keys(props), ...Object.keys(action.params ?? {})])];
  return names.map((name) => {
    const description = [props[name]?.description, action.params?.[name]].filter(Boolean).map(String).join('；');
    return {
      name,
      ...(typeof props[name]?.type === 'string' ? { type: props[name]!.type as string } : {}),
      required: required.includes(name),
      ...(description ? { description } : {}),
    };
  });
}

/** 技能定义 → 可跨 postMessage 传递的清单（不含函数）。 */
export function describeLiveSkill(storedId: string, skill: SkillDefinition): LiveSkill {
  const actions: LiveAction[] = [];
  const events: Record<string, string> = {};
  for (const [name, raw] of Object.entries(skill.actions ?? {})) {
    const action: ActionDefinition = typeof raw === 'function' ? { handler: raw } : raw;
    const available = availability(action.available);
    for (const [event, when] of Object.entries(action.events ?? {})) events[event] = String(when);
    if (available === false) continue;
    actions.push({
      name,
      description: String(action.description ?? ''),
      sideEffect: action.sideEffect ?? 'none',
      available,
      params: liveParams(action),
    });
  }
  return {
    storedId,
    id: String(skill.id),
    name: String(skill.name ?? skill.id),
    description: String(skill.description ?? ''),
    available: availability(skill.available),
    actions,
    events,
    scenes: cleanScenes(skill.scenes),
  };
}

/** 合并多个 frame / 执行环境报上来的清单：同一技能只留一份，成功加载的优先于失败的。 */
export function mergeLiveSkills(groups: LiveSkill[][]): LiveSkill[] {
  const merged = new Map<string, LiveSkill>();
  for (const skill of groups.flat()) {
    const existing = merged.get(skill.storedId);
    if (!existing || (existing.error && !skill.error)) merged.set(skill.storedId, skill);
  }
  return [...merged.values()];
}

export type ToolList = { tools?: ToolDefinition[]; state?: { skills?: Record<string, unknown> } };

/** 合并多份 listTools 结果，同名工具和状态都以先出现的为准。 */
export function mergeToolLists(lists: ToolList[]): { tools: ToolDefinition[]; state?: { skills: Record<string, unknown> } } {
  const tools = new Map<string, ToolDefinition>();
  const skills: Record<string, unknown> = {};
  for (const list of lists) {
    for (const tool of list.tools ?? []) if (tool.name && !tools.has(tool.name)) tools.set(tool.name, tool);
    for (const [id, state] of Object.entries(list.state?.skills ?? {})) if (!Object.hasOwn(skills, id)) skills[id] = state;
  }
  return { tools: [...tools.values()], ...(Object.keys(skills).length ? { state: { skills } } : {}) };
}

/** 点击某个动作时填进输入框的话；必填参数留空让用户补。 */
export function actionPrompt(skill: Pick<LiveSkill, 'name'>, action: LiveAction): string {
  const required = action.params.filter((p) => p.required).map((p) => `${p.name}=`);
  const what = action.description.split('\n')[0]!.trim();
  return `用「${skill.name}」的 ${action.name}${what ? `：${what}` : ''}${required.length ? `（${required.join('，')}）` : ''}`;
}

/**
 * 同一技能在多个 frame 里都失败时的说明。顶层的原因放最前：
 * 按顶层写的技能在子 iframe 里多半报「找不到 iframe」，不能让它盖掉真正的原因。
 */
export function frameErrors(failures: Array<{ frameId: number; error: string }>): string {
  const top = failures.find((f) => f.frameId === 0);
  const rest = [...new Set(failures.filter((f) => f !== top).map((f) => f.error))].filter((e) => e !== top?.error);
  if (!top) return rest.join('；');
  return rest.length ? `${top.error}（以上是主页面的结果；在内嵌 iframe 里重试也失败：${rest.join('；')}）` : top.error;
}
