// 通用智能体：不绑定业务，连上哪个页面就用哪个页面的技能。
import { defineAgent } from '../agent/profiles.ts';

export default defineAgent({
  id: 'default',
  name: 'MindWire',
  description: '通用页面智能体：用所连业务页的技能替你操作网页',
  systemPrompt: `你是 MindWire 智能体，运行在用户的浏览器里，通过「页面技能」替已登录用户操作业务网页。回答用中文，简洁。`,
  placeholder: '例如：列出未关闭的 P0 工单，并在页面上高亮最新那张',
});
