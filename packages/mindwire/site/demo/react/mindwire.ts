// MindWire × React 的接入层：两件事。
// 1. init 在模块顶层调一次，不放进组件：组件会反复渲染，StrictMode 下 effect 还会跑两遍。
//    （再调一次 init 也只会拿回已有实例，但传进去的技能不会生效。）
// 2. useSkills：组件挂载时登记技能、卸载时注销，技能跟着组件走（换路由、关弹窗就消失）。
import { useEffect, useLayoutEffect, useRef } from 'react';
import { addSkills, init, type ActionDefinition, type SkillAction, type SkillDefinition } from '@kinka/mindwire/page';
import { bizConfig, opsDomain, ticketsSkill } from '../tickets-skill.ts';
import { tx } from '../data.ts';

export const page = init({
  bizId: 'tickets',
  displayName: tx('工单台（React）', 'Tickets (React)'),
  agentUrl: bizConfig.agentUrl,           // 用 npm 包时没有 <script src> 可推断，要显式给
  allowOrigins: bizConfig.agentOrigins,
  domains: [opsDomain],
  skills: [ticketsSkill],                 // 和界面无关的技能：一开始就登记
});

const asDefinition = (action: SkillAction): ActionDefinition => (typeof action === 'function' ? { handler: action } : action);

/**
 * 组件里登记技能。handler 里可以直接用这次渲染的 state 和 setState：
 * 登记只在挂载时做一次，调用时转发到「最新一次渲染」里的同名函数，所以不会读到旧的 state（闭包过期）。
 * 技能 id、action 名变了才重新登记。
 */
export function useSkills(skills: SkillDefinition[], owner?: string) {
  const latest = useRef(skills);
  useLayoutEffect(() => { latest.current = skills; });
  const shape = skills.map((s) => `${s.id}:${Object.keys(s.actions).join(',')}`).join('|');
  useEffect(() => {
    const current = (id: string) => latest.current.find((s) => s.id === id)!;
    const action = (id: string, name: string) => asDefinition(current(id).actions[name]!);
    const forwarded = latest.current.map((skill): SkillDefinition => ({
      ...skill,
      ...(skill.state ? { state: () => current(skill.id).state?.() } : {}),
      ...(skill.available ? { available: () => current(skill.id).available?.() ?? true } : {}),
      actions: Object.fromEntries(Object.entries(skill.actions).map(([name, raw]) => {
        const def = asDefinition(raw);
        return [name, {
          ...def,
          handler: (params, ctx) => action(skill.id, name).handler(params, ctx),
          ...(def.available ? { available: () => action(skill.id, name).available?.() ?? true } : {}),
          ...(typeof def.confirm === 'function' ? { confirm: (params: Record<string, unknown>) => (action(skill.id, name).confirm as Exclude<ActionDefinition['confirm'], false | undefined>)(params) } : {}),
        } satisfies ActionDefinition];
      })),
    }));
    return addSkills(forwarded, owner ? { owner } : {}); // 返回的注销函数正好是 effect 的清理函数
  }, [shape, owner]);
}
