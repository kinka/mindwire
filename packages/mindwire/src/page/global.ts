// 打成 dist/page-sdk.js（IIFE，经典 <script> 引入），挂到 window.MindWire：
//   <script src="https://<mindwire>/page-sdk.js" data-agent="default"></script>
//   <script>MindWire.init({ bizId: 'tickets', skills })</script>
// 智能体地址默认取这个脚本所在目录，所以业务页不用另外配置。
import { init } from './sdk.ts';
import { addSkills, exposePage, listSkills } from './expose.ts';
import { confirmWrite, notSubmitted, skillsExecutor } from '../core/skills.ts';
import { PROTOCOL } from '../core/wire.ts';

(window as any).MindWire = { version: PROTOCOL, init, addSkills, skills: listSkills, exposePage, skillsExecutor, notSubmitted, confirmWrite };
