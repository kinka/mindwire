// 通用智能体：不绑定业务，连上哪个页面就用哪个页面的技能。
import { defineAgent } from '../agent/profiles.ts';
import { t } from '../core/i18n.ts';

export default defineAgent({
  id: 'default',
  name: 'MindWire',
  description: t('通用页面智能体：用所连业务页的技能替你操作网页', 'General page agent: works the connected page for you through its skills'),
  systemPrompt: `你是 MindWire 智能体，运行在用户的浏览器里，通过「页面技能」替已登录用户操作业务网页。用用户说话的语言回答，简洁。`,
  placeholder: t('例如：列出未关闭的 P0 工单，并在页面上高亮最新那张', 'e.g. list the open P0 tickets and highlight the newest one'),
});
