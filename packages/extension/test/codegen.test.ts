import { describe, expect, test } from 'bun:test';
import { exportBusinessSnippet, sanitizeSkillId, toFactoryBody, wrapSkillForUserScript } from '../src/shared/codegen.ts';
import { buildRefinerPrompt, extractGeneratedCode, sniffSkillMeta } from '../src/shared/generator.ts';

describe('codegen & generator', () => {
  test('sanitizeSkillId 去掉前导下划线与非法字符', () => {
    expect(sanitizeSkillId('_My Skill/1')).toBe('my-skill-1');
    expect(sanitizeSkillId('___')).toMatch(/^skill-/);
  });

  test('toFactoryBody 与 wrapSkillForUserScript 正确包装 export default', () => {
    const src = `export default { id: 'orders', name: '订单', actions: {} };`;
    expect(toFactoryBody(src)).toContain('return {');
    const wrapped = wrapSkillForUserScript({ id: 'orders', code: src });
    expect(wrapped).toContain('globalThis.__mwExtRegister');
    expect(wrapped).toContain('"orders"');
  });

  test('exportBusinessSnippet 生成可上线代码', () => {
    const snippet = exportBusinessSnippet({
      id: 'orders',
      name: '订单助手',
      code: `export default { id: 'orders', name: '订单助手', actions: {} };`,
    }, 'https://agent.gf.example/');
    expect(snippet).toContain(`import { init } from '@kinka/mindwire/page';`);
    expect(snippet).toContain(`bizId: "orders"`);
    expect(snippet).toContain(`agentUrl: "https://agent.gf.example/"`);
  });

  test('extractGeneratedCode 与 sniffSkillMeta 提取代码块与元信息', () => {
    const reply = '这是生成的技能：\n```js\nexport default {\n  id: "crm-board",\n  name: "CRM 看板",\n  description: "查询客户列表",\n  actions: {}\n};\n```';
    const code = extractGeneratedCode(reply);
    expect(code.startsWith('export default')).toBe(true);
    expect(sniffSkillMeta(code)).toEqual({
      id: 'crm-board',
      name: 'CRM 看板',
      description: '查询客户列表',
    });
  });

  test('buildRefinerPrompt 包含现有代码、修改要求与可选快照', () => {
    const prompt = buildRefinerPrompt('export default { id: "a", actions: {} };', '增加按年份筛选');
    expect(prompt).toContain('export default { id: "a", actions: {} };');
    expect(prompt).toContain('增加按年份筛选');
  });
});
