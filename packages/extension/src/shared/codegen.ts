// 技能代码包装（供 chrome.userScripts 注入）与一键导出正式业务接入代码。
import type { StoredSkill } from './types.ts';

/** 规范化技能 ID，确保符合 chrome.userScripts 的 id 约束（不能以 '_' 开头）。 */
export function sanitizeSkillId(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[_-]+|[-]+$/g, '');
  return cleaned || `skill-${Date.now().toString(36)}`;
}

/**
 * 把标准的 `export default { ... }`（或直接对象表达式）技能源码包装成自执行注册脚本，
 * 运行在 chrome.userScripts 环境中，注册到 globalThis.__mwExtRegister。
 */
export function wrapSkillForUserScript(skill: Pick<StoredSkill, 'id' | 'code'>): string {
  const body = toFactoryBody(skill.code);
  const meta = JSON.stringify({ id: skill.id });
  return [
    `/* MindWire Extension Skill: ${skill.id} */`,
    `(function () {`,
    `  try {`,
    `    var __mwSkill = (function () {`,
    body,
    `    })();`,
    `    if (__mwSkill && typeof __mwSkill === 'object') {`,
    `      if (typeof globalThis.__mwExtRegister === 'function') {`,
    `        globalThis.__mwExtRegister(${meta}.id, __mwSkill);`,
    `      } else {`,
    `        globalThis.__mwExtPending = globalThis.__mwExtPending || [];`,
    `        globalThis.__mwExtPending.push([${meta}.id, __mwSkill]);`,
    `      }`,
    `    }`,
    `  } catch (err) {`,
    `    if (typeof globalThis.__mwExtFail === 'function') globalThis.__mwExtFail(${meta}.id, (err && err.message) || String(err));`,
    `    else console.error('[MindWire Extension] Skill failed to load:', ${meta}.id, err);`,
    `  }`,
    `})();`,
  ].join('\n');
}

/** 将 `export default ...` 转为函数体 `return ...`，同时兼容已写 `return {...}` 或纯对象字面量。 */
export function toFactoryBody(code: string): string {
  const trimmed = code.trim();
  if (/\bexport\s+default\b/.test(trimmed)) {
    return trimmed.replace(/\bexport\s+default\b/, 'return');
  }
  if (/^\s*\{[\s\S]*\}\s*;?\s*$/.test(trimmed)) {
    return `return (${trimmed.replace(/;\s*$/, '')});`;
  }
  return trimmed;
}

/**
 * 导出正式业务接入代码：业务方在插件里验证通过后，可直接粘贴进业务项目上线。
 */
export function exportBusinessSnippet(skill: Pick<StoredSkill, 'id' | 'name' | 'code'>, agentUrl = 'https://your-agent.example/'): string {
  const trimmed = skill.code.trim();
  const skillExpr = /\bexport\s+default\b/.test(trimmed)
    ? trimmed.replace(/\bexport\s+default\s+/, 'const skill = ')
    : `const skill = ${trimmed};`;

  return [
    `// 由 MindWire Chrome 插件导出 — 可直接放入业务页面上线`,
    `import { init } from '@kinka/mindwire/page';`,
    ``,
    skillExpr,
    ``,
    `init({`,
    `  bizId: ${JSON.stringify(skill.id)},`,
    `  agentUrl: ${JSON.stringify(agentUrl)},`,
    `  skills: [skill],`,
    `});`,
  ].join('\n');
}

/** 默认技能代码模板（新建技能时的初始内容）。 */
export function starterSkillCode(id = 'page-helper', name = '当前页面助手'): string {
  return `export default {
  id: ${JSON.stringify(id)},
  name: ${JSON.stringify(name)},
  description: '读取当前页面主要信息并执行常用交互',
  scenes: [
    { label: '总结这个页面', prompt: '读取当前页面，用几句话告诉我这个页面是做什么的。' },
  ],
  state() {
    return {
      title: document.title,
      url: location.href,
    };
  },
  actions: {
    getSummary: {
      description: '读取页面标题与主要文本摘要',
      handler() {
        const headings = [...document.querySelectorAll('h1, h2, h3')]
          .map((el) => el.textContent?.trim())
          .filter(Boolean)
          .slice(0, 12);
        return { ok: true, data: { title: document.title, url: location.href, headings } };
      },
    },
  },
};
`;
}
