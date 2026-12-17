// 技能修改的回归保护：
// - analyzeSkill：静态分析每个动作依赖哪些顶层函数，算出「实现指纹」。公共函数一改，用到它的动作指纹都会变。
// - checkRegression：对比新旧两版。没受影响的直接放行；受影响的读取动作在当前页面新旧对跑；其余的必须说明理由。
import { parse, type Node, type Token } from 'acorn';
import { toFactoryBody } from './codegen.ts';

/** 某个动作验证通过的记录。fingerprint 和当前代码对不上就视为失效。 */
export type VerifiedRecord = {
  fingerprint: string;
  /** 读取动作验证时用的参数，回归时用同样的参数重跑 */
  args?: Record<string, unknown>;
  at: number;
  /** test：构建智能体试跑通过；use：对话里真实调用成功 */
  by: 'test' | 'use';
};
export type VerifiedMap = Record<string, VerifiedRecord>;

export type ActionInfo = {
  /** 动作自身加上它（间接）用到的所有顶层代码；不含说明文字、注释和空白 */
  fingerprint: string;
  sideEffect: string;
  /** 写了审批卡内容（只有 write 动作会真的弹出来） */
  confirm: boolean;
  params: string[];
  description: string;
  /** 参数说明和类型，写成字面量时才有 */
  notes: Record<string, { text: string; type?: string }>;
  /** 动作名在源码里的位置 */
  start: number;
};

export type SkillAnalysis = {
  actions: Record<string, ActionInfo>;
  id?: string;
  /** 使用场景，写成字面量时才有 */
  scenes: Array<{ label: string; prompt: string }>;
  /** 源码里技能 id 字面量的位置 */
  idRange?: [number, number];
};

/** toFactoryBody 把 export default 换成 return，或给纯对象加上 return ( … ); —— 把分析得到的位置换算回原文。 */
function toOriginal(code: string, pos: number): number {
  const trimmed = code.trim();
  const lead = code.length - code.trimStart().length;
  const exported = /\bexport\s+default\b/.exec(trimmed);
  if (exported) return lead + (pos <= exported.index ? pos : pos + exported[0].length - 'return'.length);
  return lead + (toFactoryBody(code) === trimmed ? pos : Math.max(0, pos - 'return ('.length));
}

/** 第一个语法或结构错误；没有问题返回 null。 */
export function findError(code: string): { message: string; pos: number } | null {
  try { analyzeSkill(code); return null; } catch (err) {
    const { message, pos } = err as Error & { pos?: number };
    return { message: message.replace(/ \(\d+:\d+\)$/, ''), pos: Math.min(code.length, pos === undefined ? 0 : toOriginal(code, pos)) };
  }
}

type AnyNode = Node & Record<string, any>;

function hash(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const isNode = (v: unknown): v is AnyNode => !!v && typeof v === 'object' && typeof (v as AnyNode).type === 'string';

function walk(node: AnyNode, visit: (n: AnyNode) => void) {
  visit(node);
  for (const [key, value] of Object.entries(node)) {
    // obj.name 和 { name: … } 里的 name 不是变量引用
    if (!node.computed && ((node.type === 'MemberExpression' && key === 'property')
      || (/^(Property|MethodDefinition|PropertyDefinition)$/.test(node.type) && key === 'key'))) continue;
    for (const child of Array.isArray(value) ? value : [value]) if (isNode(child)) walk(child, visit);
  }
}

function references(node: AnyNode): { names: Set<string>; usesThis: boolean } {
  const names = new Set<string>();
  let usesThis = false;
  walk(node, (n) => {
    if (n.type === 'Identifier') names.add(n.name);
    else if (n.type === 'ThisExpression') usesThis = true;
  });
  return { names, usesThis };
}

const keyOf = (p: AnyNode): string | undefined =>
  p.type !== 'Property' || (p.computed && p.key.type !== 'Literal') ? undefined : String(p.key.name ?? p.key.value);
const propOf = (obj: AnyNode | undefined, name: string): AnyNode | undefined =>
  obj?.type === 'ObjectExpression' ? obj.properties.find((p: AnyNode) => keyOf(p) === name) : undefined;

/** 字面量字符串（含无插值的模板串和 + 拼接）；算不出来返回空串。 */
function literal(node: AnyNode | undefined): string {
  if (node?.type === 'Literal') return String(node.value);
  if (node?.type === 'TemplateLiteral' && node.quasis.length === 1) return node.quasis[0].value.cooked ?? '';
  if (node?.type === 'BinaryExpression' && node.operator === '+') return literal(node.left) + literal(node.right);
  return '';
}

/** 语法错误，或 actions 不是能静态看清的对象时抛错。 */
export function analyzeSkill(code: string): SkillAnalysis {
  const source = toFactoryBody(code);
  const tokens: Token[] = [];
  const program = parse(source, {
    ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, onToken: tokens,
  }) as AnyNode;

  const textOf = (node: AnyNode, skip: AnyNode[] = []) => tokens
    .filter((t) => t.start >= node.start && t.end <= node.end && !skip.some((s) => t.start >= s.start && t.end <= s.end))
    .map((t) => source.slice(t.start, t.end)).join(' ');

  const body = program.body as AnyNode[];
  const exported = body.findLast((s) => s.type === 'ReturnStatement');
  if (!exported?.argument) throw new Error('没有找到 export default { ... }');

  type Unit = { text: string; refs: Set<string> };
  const declared = new Map<string, { unit: Unit; init?: AnyNode }>();
  const always: Unit[] = [];
  const unitOf = (node: AnyNode): Unit => ({ text: textOf(node), refs: references(node).names });
  for (const stmt of body) {
    if (stmt === exported) continue;
    if (/^(Function|Class)Declaration$/.test(stmt.type)) declared.set(stmt.id.name, { unit: unitOf(stmt) });
    else if (stmt.type === 'VariableDeclaration') {
      for (const d of stmt.declarations as AnyNode[]) {
        const unit = unitOf(d);
        for (const name of references(d.id).names) declared.set(name, { unit, init: d.id.type === 'Identifier' ? d.init : undefined });
      }
    } else always.push(unitOf(stmt)); // 顶层的裸语句每个动作都可能受它影响
  }

  const resolve = (node: AnyNode | undefined): AnyNode | undefined =>
    node?.type === 'Identifier' ? resolve(declared.get(node.name)?.init) : node;

  const skill = resolve(exported.argument);
  const actionsNode = resolve(propOf(skill, 'actions')?.value);
  if (actionsNode?.type !== 'ObjectExpression' || actionsNode.properties.some((p: AnyNode) => keyOf(p) === undefined)) {
    throw new Error('actions 必须直接写成 { 动作名: { ... } }，不要用展开或动态键名');
  }

  const actions: Record<string, ActionInfo> = {};
  for (const prop of actionsNode.properties as AnyNode[]) {
    const def = resolve(prop.value);
    const skip = ['description', 'params'].flatMap((k) => propOf(def, k) ?? []);
    const seen = new Set<Unit>(always);
    const queue = [...always.flatMap((u) => [...u.refs]), ...references(prop).names];
    for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
      const unit = declared.get(name)?.unit;
      if (!unit || seen.has(unit)) continue;
      seen.add(unit);
      queue.push(...unit.refs);
    }
    // 用了 this 就可能调到同技能的其他动作，整个技能对象都算进来
    const own = references(prop).usesThis && skill ? textOf(skill) : textOf(prop, skip);
    const schema = resolve(propOf(resolve(propOf(def, 'paramsSchema')?.value), 'properties')?.value);
    const notes: ActionInfo['notes'] = {};
    for (const p of [resolve(propOf(def, 'params')?.value), schema].flatMap((o) => (o?.type === 'ObjectExpression' ? o.properties : []) as AnyNode[])) {
      const name = keyOf(p);
      if (name === undefined) continue;
      const type = literal(propOf(p.value, 'type')?.value);
      const text = [notes[name]?.text, literal(p.value) || literal(propOf(p.value, 'description')?.value)].filter(Boolean).join('；');
      notes[name] = { text, ...(type ? { type } : {}) };
    }
    const effect = propOf(def, 'sideEffect')?.value;
    actions[keyOf(prop)!] = {
      fingerprint: hash([own, ...[...seen].map((u) => u.text).sort()].join('\n')),
      sideEffect: effect ? String(effect.value ?? 'unknown') : 'none',
      confirm: !!propOf(def, 'confirm') && propOf(def, 'confirm')!.value?.value !== false,
      params: Object.keys(notes),
      description: literal(propOf(def, 'description')?.value),
      notes,
      start: toOriginal(code, prop.key.start),
    };
  }
  const id = propOf(skill, 'id')?.value;
  const scenesNode = resolve(propOf(skill, 'scenes')?.value);
  const scenes = (scenesNode?.type === 'ArrayExpression' ? scenesNode.elements as Array<AnyNode | null> : []).flatMap((s) => {
    const [label, prompt] = ['label', 'prompt'].map((k) => literal(propOf(s ?? undefined, k)?.value));
    return label && prompt ? [{ label, prompt }] : [];
  });
  return { actions, scenes, ...(id?.type === 'Literal' ? { id: String(id.value), idRange: [toOriginal(code, id.start), toOriginal(code, id.end)] as [number, number] } : {}) };
}

/** 分析不了（语法错误等）时返回 null。 */
export function tryAnalyze(code: string): SkillAnalysis | null {
  try { return analyzeSkill(code); } catch { return null; }
}

/** 改写源码里的技能 id；同一页面上两个技能的 id 不能相同。 */
export function withSkillId(code: string, id: string): string {
  const range = analyzeSkill(code).idRange;
  if (!range) throw new Error('源码里没有写 id，无法自动改名');
  return code.slice(0, range[0]) + JSON.stringify(id) + code.slice(range[1]);
}

/** 只保留和这份代码对得上的验证记录。 */
export function validRecords(code: string, records: VerifiedMap): VerifiedMap {
  const actions = tryAnalyze(code)?.actions ?? {};
  return Object.fromEntries(Object.entries(records).filter(([name, r]) => Object.hasOwn(actions, name) && actions[name]!.fingerprint === r.fingerprint));
}

// ---------- 结果对比 ----------

const kind = (v: unknown) => v === null || v === undefined || v === '' ? 'empty' : Array.isArray(v) ? 'array' : typeof v;

/** 新结果比旧结果少了什么；只看结构和有无，不比具体的值（页面数据会变）。 */
export function resultLoss(before: unknown, after: unknown, path = '结果', depth = 0): string[] {
  const a = kind(before), b = kind(after);
  if (a === 'empty') return [];
  if (b === 'empty') return [`${path} 原来有值，现在为空`];
  if (a !== b) return [`${path} 的类型从 ${a} 变成 ${b}`];
  if (depth >= 5) return [];
  if (a === 'array') {
    const [x, y] = [before as unknown[], after as unknown[]];
    if (x.length && !y.length) return [`${path} 原来有 ${x.length} 条，现在为空`];
    return x.length ? resultLoss(x[0], y[0], `${path}[0]`, depth + 1) : [];
  }
  if (a === 'object') {
    const [x, y] = [before as Record<string, unknown>, after as Record<string, unknown>];
    return Object.keys(x).flatMap((k) => kind(x[k]) === 'empty' ? []
      : Object.hasOwn(y, k) ? resultLoss(x[k], y[k], `${path}.${k}`, depth + 1) : [`${path}.${k} 没有了`]);
  }
  return [];
}

/** 能不能替用户重跑。写了审批卡的动作（交卷、重置、提交）就算标成 none，也会真的改数据，不能拿来自动验证。 */
export const canRerun = (a: Pick<ActionInfo, 'sideEffect' | 'confirm'>) => a.sideEffect === 'none' && !a.confirm;

export type TestOutcome = { ok: true; data: unknown } | { ok: false; error: string };

export type RegressionReport = {
  ok: boolean;
  /** 必须解决的问题，给模型看 */
  problems: string[];
  /** 实现没有变化 */
  kept: string[];
  /** 实现变了，新旧对跑通过 */
  retested: string[];
  /** 实现变了，没法自动验证，需要用户实际用一次 */
  pending: string[];
  removed: string[];
  added: string[];
  /** 新代码上仍然有效的验证记录 */
  verified: VerifiedMap;
};

export async function checkRegression(options: {
  oldCode: string;
  newCode: string;
  verified: VerifiedMap;
  /** 模型声明的有意改动：动作名 → 理由 */
  declared: Record<string, string>;
  test(code: string, action: string, args: Record<string, unknown>): Promise<TestOutcome>;
}): Promise<RegressionReport> {
  const { oldCode, newCode, declared, test } = options;
  const report: RegressionReport = { ok: false, problems: [], kept: [], retested: [], pending: [], removed: [], added: [], verified: {} };
  const next = analyzeSkill(newCode);
  const prev = tryAnalyze(oldCode);
  const after = next.actions, before = prev?.actions;
  if (!before) {
    // 旧版本身就坏了，没有可对比的基准
    return { ...report, ok: true, pending: Object.keys(after) };
  }
  if (prev?.id !== next.id) report.problems.push(`技能 id 从 ${prev?.id} 变成了 ${next.id}，必须保持不变`);
  const records = validRecords(oldCode, options.verified);
  const isDeclared = (name: string) => Object.hasOwn(declared, name) && !!declared[name]!.trim();
  report.added = Object.keys(after).filter((n) => !Object.hasOwn(before, n));

  const unverifiable: string[] = [];
  for (const [name, old] of Object.entries(before)) {
    const tag = records[name] ? `「${name}」（已验证过）` : `「${name}」`;
    if (!Object.hasOwn(after, name)) {
      if (isDeclared(name)) report.removed.push(name);
      else report.problems.push(`${tag}不见了`);
      continue;
    }
    const now = after[name]!;
    const contract = [
      ...(now.sideEffect !== old.sideEffect ? [`sideEffect 从 ${old.sideEffect} 改成了 ${now.sideEffect}`] : []),
      ...old.params.filter((p) => !now.params.includes(p)).map((p) => `参数 ${p} 没有了`),
    ];
    if (contract.length && !isDeclared(name)) { report.problems.push(`${tag}${contract.join('，')}`); continue; }
    if (now.fingerprint === old.fingerprint) {
      report.kept.push(name);
      if (records[name]) report.verified[name] = records[name]!;
      continue;
    }

    // 只有新旧都是读取动作才能自动重跑；操作界面、跳转、写入不能替用户执行
    if (canRerun(old) && canRerun(now)) {
      const args = records[name]?.args ?? {};
      const compare = async () => {
        const was = await test(oldCode, name, args);
        if (!was.ok) return null;
        const is = await test(newCode, name, args);
        return is.ok ? { failed: false, losses: resultLoss(was.data, is.data) } : { failed: true, losses: [`旧版正常，新版报错：${is.error}`] };
      };
      let diff = await compare();
      if (diff?.losses.length) diff = await compare(); // 排除页面恰好在刷新
      if (diff && !diff.losses.length) {
        report.retested.push(name);
        report.verified[name] = { fingerprint: now.fingerprint, args, at: Date.now(), by: 'test' };
        continue;
      }
      // 新版直接报错不接受任何理由；结果结构变化可以是有意的
      if (diff && (diff.failed || !isDeclared(name))) { report.problems.push(`${tag}${diff.losses.slice(0, 4).join('；')}`); continue; }
    }
    if (isDeclared(name)) report.pending.push(name);
    else unverifiable.push(tag);
  }
  if (unverifiable.length) report.problems.push(`这些动作的实现被改动了（它自己或它用到的公共函数），而且无法自动验证：${unverifiable.join('、')}`);
  report.ok = !report.problems.length;
  return report;
}

/** 给用户看的一行结论。 */
export function reportText(report: RegressionReport): string {
  const part = (label: string, names: string[]) => names.length ? [`${label}：${names.join('、')}`] : [];
  return [
    ...(report.kept.length ? [`${report.kept.length} 个动作未受影响`] : []),
    ...part('新旧对比通过', report.retested),
    ...part('新增', report.added),
    ...part('⚠️ 已删除', report.removed),
    ...part('⚠️ 已改动、需要你实际用一次确认', report.pending),
  ].join('；');
}
