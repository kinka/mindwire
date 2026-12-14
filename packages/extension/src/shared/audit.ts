// 安装前安全审查：内置静态扫描（瞬时、离线）+ AI 深度安全审计提示词。
import type { ExecutionWorld } from './types.ts';

export type RiskLevel = 'low' | 'medium' | 'high';

export type AuditFinding = {
  level: 'medium' | 'high';
  rule: string;
  detail: string;
};

export type StaticAuditReport = {
  level: RiskLevel;
  findings: AuditFinding[];
  summary: string;
};

const RULES: Array<{ level: 'medium' | 'high'; rule: string; pattern: RegExp; detail: string }> = [
  {
    level: 'high',
    rule: 'network-request',
    pattern: /\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource)\b/,
    detail: '包含网络请求 API（fetch / XHR / WebSocket 等），请核实是否向外部发送页面数据',
  },
  {
    level: 'high',
    rule: 'credential-access',
    pattern: /\b(document\.cookie|localStorage|sessionStorage|indexedDB)\b/,
    detail: '访问浏览器存储或 Cookie（document.cookie / storage），存在泄露登录态风险',
  },
  {
    level: 'high',
    rule: 'dynamic-code',
    pattern: /\b(eval\s*\(|new\s+Function\s*\(|document\.write\s*\()/,
    detail: '包含动态代码执行（eval / new Function / document.write）',
  },
  {
    level: 'high',
    rule: 'script-injection',
    pattern: /createElement\s*\(\s*['"`]script['"`]\s*\)/i,
    detail: '尝试动态创建 <script> 标签注入外部或内联脚本',
  },
  {
    level: 'medium',
    rule: 'dom-html-write',
    pattern: /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/,
    detail: '直接写入 HTML 字符串（innerHTML / insertAdjacentHTML），请确认无 XSS 风险',
  },
  {
    level: 'medium',
    rule: 'form-submit-or-click',
    pattern: /\.(submit|click)\s*\(/,
    detail: '包含页面点击或表单提交操作，请确认涉及写数据时已标注 sideEffect: "write"',
  },
];

/** 对待安装技能源码执行静态安全扫描。 */
export function staticAuditSkill(code: string, matches: string[], world: ExecutionWorld = 'USER_SCRIPT'): StaticAuditReport {
  const findings: AuditFinding[] = [];

  for (const r of RULES) {
    if (r.pattern.test(code)) {
      findings.push({ level: r.level, rule: r.rule, detail: r.detail });
    }
  }

  if (world === 'MAIN') {
    findings.push({
      level: 'medium',
      rule: 'main-world',
      detail: '声明运行在 MAIN 世界（与宿主页共享 JS 上下文，可访问页面全局变量）',
    });
  }

  if (matches.some((m) => m === '<all_urls>' || m === '*://*/*' || m === 'https://*/*' || m === 'http://*/*')) {
    findings.push({
      level: 'high',
      rule: 'broad-match',
      detail: '匹配范围覆盖全部网站（<all_urls> 或 *://*/*），建议限定到具体业务域名',
    });
  }

  const highCount = findings.filter((f) => f.level === 'high').length;
  const medCount = findings.filter((f) => f.level === 'medium').length;
  const level: RiskLevel = highCount > 0 ? 'high' : medCount > 0 ? 'medium' : 'low';

  const summary = level === 'high'
    ? `静态扫描发现 ${highCount} 项高风险、${medCount} 项中风险，安装前请仔细审查`
    : level === 'medium'
      ? `静态扫描发现 ${medCount} 项需留意的中风险，未发现外联/窃取凭证特征`
      : '静态扫描通过：未发现网络外联、读取 Cookie/存储或动态执行代码特征';

  return { level, findings, summary };
}

export const AUDIT_SYSTEM_PROMPT = `你是浏览器安全审计专家，负责在用户安装 MindWire 页面技能前，用通俗简明的中文审查技能源码。

请严格按以下 4 点输出（总字数控制在 250 字以内，不要复述整段代码）：
1. **结论**：【建议安装】/【谨慎安装】/【建议拒绝】+ 一句话理由。
2. **实际功能**：用大白话列出这个技能在页面上会读取什么、操作什么。
3. **隐私与外泄**：有没有读取 Cookie/Token/敏感字段，或向外部域名发送数据。
4. **写操作安全**：涉及修改/提交/删除的动作是否正确标了 sideEffect: 'write'（受审批保护），有没有隐藏的静默操作。`;

export function buildAuditPrompt(
  code: string,
  meta: { name: string; repo: string; matches: string[]; world: ExecutionWorld },
  report: StaticAuditReport,
): string {
  const staticLines = report.findings.length
    ? report.findings.map((f) => `- [${f.level.toUpperCase()}] ${f.detail}`).join('\n')
    : '- 无异常命中';

  return [
    `技能名称：${meta.name}`,
    `来源仓库：${meta.repo}`,
    `匹配范围：${meta.matches.join(', ')}`,
    `执行世界：${meta.world}`,
    `\n内置静态扫描结果（${report.level.toUpperCase()}）：\n${staticLines}`,
    `\n待审查源码：\n\`\`\`js\n${code.slice(0, 14_000)}\n\`\`\``,
  ].join('\n');
}
