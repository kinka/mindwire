// 注入到 USER_SCRIPT / MAIN 世界的轻量技能容器。
// 直接复用 @kinka/mindwire 的 skillsExecutor，保证插件内技能语义与正式业务接入 100% 一致。
import { skillsExecutor, type ConfirmOutcome, type ConfirmSpec, type Executor, type SkillDefinition } from '@kinka/mindwire/core';
import { BRIDGE_CHANNEL } from '../shared/types.ts';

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
  var __mwExtClear: (() => void) | undefined;
  // eslint-disable-next-line no-var
  var __mwExtRunTest: ((testId: string, skill: SkillDefinition, action?: string, args?: Record<string, unknown>) => Promise<void>) | undefined;
}

if (!globalThis.__mwExtPreludeLoaded) {
  globalThis.__mwExtPreludeLoaded = true;
  const skillsMap: RegistryMap = (globalThis.__mwExtSkills = globalThis.__mwExtSkills ?? new Map());
  let executor: Executor = skillsExecutor([]);

  const rebuild = () => {
    try {
      executor = skillsExecutor([...skillsMap.values()]);
    } catch (err) {
      console.error('[MindWire Extension] Failed to compile skills:', err);
    }
    window.postMessage({ channel: BRIDGE_CHANNEL, from: 'runner', type: 'skills_changed', count: skillsMap.size }, '*');
  };

  globalThis.__mwExtRegister = (id: string, skill: SkillDefinition) => {
    if (!skill || typeof skill !== 'object') return;
    const normalized: SkillDefinition = { ...skill, id: skill.id || id };
    // 统一用最终暴露给模型的 normalized.id 做 key，避免外部存储 id 与源码内 id 不一致导致 invoke 静默丢弃
    skillsMap.set(normalized.id, normalized);
    rebuild();
  };

  globalThis.__mwExtClear = () => {
    skillsMap.clear();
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
      const invokeRes = await tempExec.invoke({ tool: normalized.id, args: { action, params: args } }, ctx);
      post({ ok: true, listed, invoke: invokeRes });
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

  const requestConfirm = (spec: ConfirmSpec): Promise<ConfirmOutcome> => new Promise((resolve) => {
    const confirmId = `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const onConfirm = (ev: MessageEvent) => {
      if (ev.source !== window) return;
      const d = ev.data;
      if (!d || d.channel !== BRIDGE_CHANNEL || d.from !== 'bridge' || d.type !== 'confirm_reply' || d.confirmId !== confirmId) return;
      window.removeEventListener('message', onConfirm);
      resolve(d.approved ? 'confirmed' : 'rejected');
    };
    window.addEventListener('message', onConfirm);
    window.postMessage({ channel: BRIDGE_CHANNEL, from: 'runner', type: 'confirm_request', confirmId, spec }, '*');
  });

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.channel !== BRIDGE_CHANNEL || msg.from !== 'bridge') return;

    const reply = (payload: Record<string, unknown>) => {
      window.postMessage({ channel: BRIDGE_CHANNEL, from: 'runner', reqId: msg.reqId, ...payload }, '*');
    };

    const controller = new AbortController();
    const ctx = {
      bizIds: [],
      signal: controller.signal,
      deadline: Date.now() + 25_000,
      callId: String(msg.reqId ?? ''),
      confirm: async (spec: ConfirmSpec): Promise<ConfirmOutcome> => {
        if (msg.approved) return 'confirmed';
        return await requestConfirm(spec);
      },
    };

    try {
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
        const result = await executor.invoke({ tool, args }, ctx);
        reply({ ok: true, result });
        return;
      }
    } catch (err) {
      reply({ ok: false, error: (err as Error)?.message || String(err) });
    }
  });
}
