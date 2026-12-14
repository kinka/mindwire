// AI 自动生成页面技能：构造提示词 & 从 LLM 回复中提取技能代码与元信息。
import { sanitizeSkillId } from './codegen.ts';
import type { PageSnapshot } from './types.ts';

export const GENERATOR_SYSTEM_PROMPT = `You are a senior frontend engineer writing a MindWire Page Skill for a live web page.

Return ONLY one JavaScript code block (\`\`\`js ... \`\`\`) containing \`export default { ... }\` following the MindWire Skill specification:
- id: short lowercase kebab-case identifier (no leading underscore)
- name: concise human-readable name (use Chinese if the page is Chinese, else English)
- description: one sentence explaining what this page skill lets an AI agent read or do
- state(): optional synchronous function returning key live page state (plain JSON)
- actions: map of actionName -> {
    description: string,
    sideEffect?: 'none' | 'ui' | 'navigation' | 'write', // MUST mark submit/delete/save/mutate as sideEffect: 'write', UI filter/pagination as 'ui'
    params?: { [paramName]: string }, // plain string description per param, NEVER nested object
    confirm?: (params) => ({ title: string, summary: string }), // for sideEffect: 'write'
    handler(params) { ... return { ok: true, data: ... }; }
  }

Rules:
1. Use ONLY resilient DOM selectors present in the page snapshot (prefer data-testid, id, aria-label, name, semantic tags).
2. Never hardcode sensitive values or passwords. Never send data to external URLs.
3. All handlers must return { ok: true, data } or { ok: false, error }.
4. Include 2–5 high-value actions (mix of read actions for tables/lists/details and write actions for forms/filters/buttons if present).
5. Pure browser JavaScript (ES2022), no external imports.`;

export function buildGeneratorPrompt(snapshot: PageSnapshot, userHint?: string): string {
  const compact = JSON.stringify(snapshot, null, 2).slice(0, 12_000);
  const extra = userHint?.trim() ? `\n\n用户补充需求：\n${userHint.trim()}` : '';
  return `请根据以下页面结构快照，生成一个可直接注入运行的 MindWire 页面技能（export default { ... }）：\n\n\`\`\`json\n${compact}\n\`\`\`${extra}`;
}

export const REFINER_SYSTEM_PROMPT = `You are a senior frontend engineer refining an existing MindWire Page Skill.

Return ONLY one JavaScript code block (\`\`\`js ... \`\`\`) containing the COMPLETE updated \`export default { ... }\` skill.
Rules:
1. Apply the user's requested changes accurately while preserving existing working actions and metadata unless asked to change them.
2. Keep the same MindWire Skill contract (id, name, description, state?, actions with mode: 'write' + confirm on mutations, handlers returning { ok: true, data } or { ok: false, error }).
3. If a page DOM snapshot is provided, use real resilient selectors from it.
4. Pure browser JavaScript (ES2022), no external imports, no partial diffs or placeholders like "// ...existing code".`;

export function buildRefinerPrompt(currentCode: string, instruction: string, snapshot?: PageSnapshot): string {
  const parts = [
    `当前技能源码：\n\n\`\`\`js\n${currentCode.trim()}\n\`\`\``,
    `请按以下要求修改上述技能，并输出修改后的完整代码：\n${instruction.trim()}`,
  ];
  if (snapshot) {
    const compact = JSON.stringify(snapshot, null, 2).slice(0, 10_000);
    parts.push(`当前页面最新结构快照（供核对选择器）：\n\n\`\`\`json\n${compact}\n\`\`\``);
  }
  return parts.join('\n\n');
}

/** 从 LLM 回复文本中提取 JavaScript 技能代码。 */
export function extractGeneratedCode(text: string): string {
  const fence = /```(?:js|javascript|ts|typescript)?\s*\n([\s\S]*?)```/i.exec(text);
  const raw = (fence ? fence[1] : text)!.trim();
  return raw;
}

/** 从技能源码中静态提取 id / name / description（用于自动填表单）。 */
export function sniffSkillMeta(code: string, fallbackUrl?: string): { id: string; name: string; description: string } {
  const pick = (field: string): string => {
    const m = new RegExp(`\\b${field}\\s*:\\s*(['"\`])((?:\\\\.|(?!\\1)[\\s\\S])*?)\\1`).exec(code);
    return m ? m[2]!.trim() : '';
  };
  let hostId = 'page-skill';
  if (fallbackUrl) {
    try { hostId = sanitizeSkillId(new URL(fallbackUrl).hostname.replace(/^www\./, '')); } catch { /* ignore */ }
  }
  const id = sanitizeSkillId(pick('id') || hostId);
  const name = pick('name') || id;
  const description = pick('description') || '';
  return { id, name, description };
}
