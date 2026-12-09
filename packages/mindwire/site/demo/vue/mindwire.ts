// MindWire × Vue 的接入层：两件事。
// 1. init 在模块顶层调一次（main.ts 里 createApp 之前 import 进来），不放进组件。
// 2. useSkills：组件挂载时登记技能、卸载时注销。Vue 的 handler 读的是响应式对象（ref / reactive），
//    永远是当前值，不存在闭包过期，所以这里不用像 React 版那样做转发。
import { onMounted, onUnmounted } from 'vue';
import { addSkills, init, type SkillDefinition } from '@kinka/mindwire/page';
import { bizConfig, opsDomain, ticketsSkill } from '../tickets-skill.ts';
import { tx } from '../data.ts';

export const page = init({
  bizId: 'tickets',
  displayName: tx('工单台（Vue）', 'Tickets (Vue)'),
  agentUrl: bizConfig.agentUrl,           // 用 npm 包时没有 <script src> 可推断，要显式给
  allowOrigins: bizConfig.agentOrigins,
  domains: [opsDomain],
  skills: [ticketsSkill],                 // 和界面无关的技能：一开始就登记
});

/** 组件里登记技能（在 setup 里调用）。 */
export function useSkills(skills: SkillDefinition[], owner?: string) {
  let off: (() => void) | undefined;
  onMounted(() => { off = addSkills(skills, owner ? { owner } : {}); });
  onUnmounted(() => off?.());
}
