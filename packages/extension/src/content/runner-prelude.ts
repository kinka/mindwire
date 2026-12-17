// 注入到 USER_SCRIPT / MAIN 世界的轻量技能容器。
// 直接复用 @kinka/mindwire 的 skillsExecutor，保证插件内技能语义与正式业务接入 100% 一致。
import { AFTER_REPLY_DELAY_MS, skillsExecutor, type ConfirmOutcome, type ConfirmSpec, type Executor, type SkillDefinition } from '@kinka/mindwire/core';
import { describeLiveSkill, type LiveSkill } from '../shared/tools.ts';
import { BRIDGE_CHANNEL, INVOKE_TIMEOUT_MS } from '../shared/types.ts';

type RegistryMap = Map<string, SkillDefinition>;

declare global {
  // eslint-disable-next-line no-var
  var __mwExtPreludeLoaded: boolean | undefined;
  // eslint-disable-next-line no-var
  var __mwExtSkills: RegistryMap | undefined;
  // eslint-disable-next-line no-var
  var __mwExtPending: Array<[string, SkillDefinition]> | undefined;
  // eslint-disable-next-line no-var
  var __mwExtRegister: ((id: string, skill: SkillDefinition) => void) | undefined;
  // eslint-disable-next-line no-var
  var __mwExtFail: ((id: string, error: string) => void) | undefined;
  // eslint-disable-next-line no-var
  var __mwExtClear: (() => void) | undefined;
  // eslint-disable-next-line no-var
  var __mwExtRunTest: ((testId: string, skill: SkillDefinition, action?: string, args?: Record<string, unknown>) => Promise<void>) | undefined;
}

if (!globalThis.__mwExtPreludeLoaded) {
  globalThis.__mwExtPreludeLoaded = true;
  const skillsMap: RegistryMap = (globalThis.__mwExtSkills = globalThis.__mwExtSkills ?? new Map());
  /** 模型看到的 id → 插件存储里的 id */
  const storedIds = new Map<string, string>();
  /** 没能加载的技能：存储 id → 原因 */
  const failures = new Map<string, string>();
  let executor: Executor = skillsExecutor([]);

  const rebuild = () => {
    executor = skillsExecutor([...skillsMap.values()]);
    window.postMessage({ channel: BRIDGE_CHANNEL, from: 'runner', type: 'skills_changed', count: skillsMap.size }, '*');
  };

  globalThis.__mwExtRegister = (id: string, skill: SkillDefinition) => {
    if (!skill || typeof skill !== 'object') return;
    const normalized: SkillDefinition = { ...skill, id: skill.id || id };
    // 逐个校验：一个技能写错只影响它自己，不拖垮同页的其他技能
    try {
      skillsExecutor([normalized]);
      if (!normalized.actions || !Object.keys(normalized.actions).length) throw new Error('技能没有声明任何动作（actions）');
    } catch (err) {
      globalThis.__mwExtFail!(id, (err as Error)?.message || String(err));
      return;
    }
    failures.delete(id);
    storedIds.set(normalized.id, id);
    // 统一用最终暴露给模型的 normalized.id 做 key，避免外部存储 id 与源码内 id 不一致导致 invoke 静默丢弃
    skillsMap.set(normalized.id, normalized);
    rebuild();
  };

  globalThis.__mwExtFail = (id: string, error: string) => {
    console.error('[MindWire Extension] Skill failed to load:', id, error);
    for (const [skillId, storedId] of storedIds) {
      if (storedId === id) { skillsMap.delete(skillId); storedIds.delete(skillId); }
    }
    failures.set(id, error);
    rebuild();
  };

  const describeAll = (): LiveSkill[] => [
    ...[...skillsMap.values()].map((skill) => describeLiveSkill(storedIds.get(skill.id) ?? skill.id, skill)),
    ...[...failures].map(([id, error]): LiveSkill => ({ storedId: id, id, name: id, description: '', available: false, actions: [], error })),
  ];

  globalThis.__mwExtClear = () => {
    skillsMap.clear();
    storedIds.clear();
    failures.clear();
    rebuild();
  };

  // 构建智能体沙箱试跑：编译并校验技能，可选试跑某个只读动作（写操作自动拒绝，绝不误改业务数据）
  globalThis.__mwExtRunTest = async (testId: string, skill: SkillDefinition, action?: string, args: Record<string, unknown> = {}) => {
    const post = (payload: Record<string, unknown>) => {
      window.postMessage({ channel: BRIDGE_CHANNEL, from: 'runner', type: 'test_result', testId, ...payload }, '*');
    };
    try {
      if (!skill || typeof skill !== 'object') throw new Error('技能代码未返回有效的 Skill 对象');
      const normalized: SkillDefinition = { ...skill, id: skill.id || 'draft-skill' };
      const tempExec = skillsExecutor([normalized]);
      const controller = new AbortController();
      const ctx = {
        bizIds: [],
        signal: controller.signal,
        deadline: Date.now() + 10_000,
        callId: testId,
        confirm: async (): Promise<ConfirmOutcome> => 'rejected',
      };
      const listed = await tempExec.listTools({}, ctx);
      if (!action) {
        post({ ok: true, listed });
        return;
      }
      // afterReply 是函数，不能跨 postMessage；试跑也不应该真的跳转
      const { afterReply: _, ...invoke } = await tempExec.invoke({ tool: normalized.id, args: { action, params: args } }, ctx);
      post({ ok: true, listed, invoke });
    } catch (err) {
      post({ ok: false, error: (err as Error)?.message || String(err) });
    }
  };

  if (Array.isArray(globalThis.__mwExtPending)) {
    for (const [id, skill] of globalThis.__mwExtPending) {
      globalThis.__mwExtRegister(id, skill);
    }
    globalThis.__mwExtPending = [];
  }

  const notify = (skill: string, event: string, data?: unknown) => {
    let json: string | undefined;
    try { json = data === undefined ? undefined : JSON.stringify(data)?.slice(0, 2_000); } catch { /* 带不走的数据就不带 */ }
    window.postMessage({ channel: BRIDGE_CHANNEL, from: 'runner', type: 'skill_event', skill, event: String(event), data: json }, '*');
  };

  /** 在途调用：reqId → 中止器 */
  const running = new Map<string, AbortController>();

  const requestConfirm = (spec: ConfirmSpec, reqId: string, signal: AbortSignal): Promise<ConfirmOutcome> => new Promise((resolve) => {
    if (signal.aborted) { resolve('rejected'); return; }
    const confirmId = `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const onConfirm = (ev: MessageEvent) => {
      if (ev.source !== window) return;
      const d = ev.data;
      if (!d || d.channel !== BRIDGE_CHANNEL || d.from !== 'bridge' || d.type !== 'confirm_reply' || d.confirmId !== confirmId) return;
      finish(d.approved === true ? 'confirmed' : d.timeout ? 'timeout' : 'rejected');
    };
    const onAbort = () => finish('rejected');
    const finish = (outcome: ConfirmOutcome) => {
      window.removeEventListener('message', onConfirm);
      signal.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    window.addEventListener('message', onConfirm);
    window.postMessage({ channel: BRIDGE_CHANNEL, from: 'runner', type: 'confirm_request', confirmId, reqId, spec }, '*');
  });

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.channel !== BRIDGE_CHANNEL || msg.from !== 'bridge') return;

    const reply = (payload: Record<string, unknown>) => {
      window.postMessage({ channel: BRIDGE_CHANNEL, from: 'runner', reqId: msg.reqId, ...payload }, '*');
    };

    const reqId = String(msg.reqId ?? '');
    if (msg.type === 'cancel') { running.get(reqId)?.abort(); return; }

    const controller = new AbortController();
    const ctx = {
      bizIds: [],
      signal: controller.signal,
      deadline: Date.now() + INVOKE_TIMEOUT_MS - 5_000,
      callId: reqId,
      notify,
      confirm: async (spec: ConfirmSpec): Promise<ConfirmOutcome> => {
        if (msg.approved) return 'confirmed';
        const outcome = await requestConfirm(spec, reqId, controller.signal);
        ctx.deadline = Date.now() + INVOKE_TIMEOUT_MS - 5_000; // 等确认的时间不算在执行时限里
        return outcome;
      },
    };

    try {
      if (msg.type === 'describe') {
        reply({ ok: true, result: describeAll() });
        return;
      }

      if (msg.type === 'list_tools') {
        if (skillsMap.size === 0) return; // 空世界不抢答，避免覆盖另一世界的有效技能
        const result = await executor.listTools({ domain: typeof msg.domain === 'string' ? msg.domain : undefined }, ctx);
        reply({ ok: true, result });
        return;
      }

      if (msg.type === 'invoke') {
        const tool = String(msg.tool ?? '');
        if (!skillsMap.has(tool)) return; // 只由拥有该技能的世界响应
        const args = (msg.args && typeof msg.args === 'object' ? msg.args : {}) as Record<string, unknown>;
        running.set(reqId, controller);
        try {
          // afterReply 是函数，不能跨 postMessage：先回执，再在本地执行（整页跳转类动作）
          const { afterReply, collapsePanel: _, ...result } = await executor.invoke({ tool, args }, ctx);
          reply({ ok: true, result });
          if (afterReply) setTimeout(afterReply, AFTER_REPLY_DELAY_MS);
        } finally {
          running.delete(reqId);
        }
        return;
      }
    } catch (err) {
      reply({ ok: false, error: (err as Error)?.message || String(err) });
    }
  });
}
