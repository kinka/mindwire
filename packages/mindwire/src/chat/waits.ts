// 把等待与唤醒（agent/waits.ts）接到对话面板上：到点后往会话里发唤醒消息，等待期间在输入框上方显示状态条。
import type { AgentRuntime } from '../agent/runtime.ts';
import { Waiter, describeWait, type WaiterDeps } from '../agent/waits.ts';
import { t } from '../core/i18n.ts';
import { h } from './dom.ts';
import type { ChatPanel } from './panel.ts';

/** chat 用函数给：运行时要先于面板创建，等待工具又要先于面板登记。 */
export function connectWaits(runtime: AgentRuntime<any>, chat: () => ChatPanel<any>, source: Pick<WaiterDeps, 'skills' | 'read'>): Waiter {
  let bar: HTMLElement | undefined;
  let tick: ReturnType<typeof setInterval> | undefined;
  const title = h('strong'), detail = h('span');
  const button = (label: string, onclick: () => void) => h('button', { type: 'button', class: 'mw-btn mw-small', textContent: label, onclick });
  const paint = () => {
    if (!waiter.active) { bar?.remove(); bar = undefined; clearInterval(tick); tick = undefined; return; }
    if (!bar) {
      bar = h('div', { class: 'mw-wait' }, h('div', {}, title, detail),
        button(t('立即继续', 'Continue now'), () => waiter.wakeNow()), button(t('取消', 'Cancel'), () => { waiter.cancel(); }));
      chat().slots.composeTop.append(bar);
    }
    const now = describeWait(waiter.active);
    title.textContent = t(`正在等待：${now.title}`, `Waiting: ${now.title}`);
    detail.textContent = now.detail;
    tick ??= setInterval(paint, 1_000);
  };
  const waiter: Waiter = new Waiter({
    ...source,
    busy: () => runtime.busy,
    wake: ({ title, context }) => chat().send(title, context),
    changed: paint,
    notice: (text) => chat().notice(text, true),
  });
  runtime.on((ev) => {
    if (ev.type === 'run_start') waiter.runStart(JSON.stringify(ev.message ?? '').includes('<wake-context>') ? 'wake' : 'user');
    if (ev.type === 'run_end') waiter.runEnd((runtime.messages.at(-1) as { stopReason?: string } | undefined)?.stopReason === 'aborted');
    if (ev.type === 'session' && ev.reason !== 'compact') waiter.cancel(); // 换了会话，原来的等待不再有意义
  });
  return waiter;
}
