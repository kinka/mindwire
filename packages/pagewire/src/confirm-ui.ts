/**
 * 页面上的写操作审批卡：远端智能体经中继要执行写操作时，由用户在自己的页面上确认。
 * 样式放在 closed shadow DOM 里，不受页面 CSS 影响；内容一律 textContent。
 * 没人处理就按时限算 timeout（fail-closed）；调用被取消算 rejected。
 */
import type { ConfirmOutcome, ConfirmSpec } from "@kinka/mindwire/core";

export type PageConfirmOptions = {
  /** 卡片上写的来源，默认「远端智能体」 */
  requester?: string;
  timeoutMs: number;
  signal?: AbortSignal;
};

const CSS = `
:host { all: initial; }
.mask { position: fixed; inset: 0; background: rgba(0,0,0,.28); display: flex; align-items: center; justify-content: center; z-index: 2147483600;
  font: 14px/1.5 -apple-system, "PingFang SC", system-ui, sans-serif; color: #1f2328; }
.card { width: min(440px, calc(100vw - 32px)); max-height: calc(100vh - 48px); overflow: auto; background: #fff; border-radius: 12px; padding: 18px 20px;
  box-shadow: 0 12px 40px rgba(0,0,0,.3); border-top: 4px solid #bf8700; }
.eyebrow { font-size: 12px; color: #6e7781; margin: 0 0 4px; }
h2 { font-size: 16px; margin: 0 0 8px; }
p { margin: 0 0 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 8px 0 12px; }
dt { color: #6e7781; } dd { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.row { display: flex; gap: 8px; align-items: center; justify-content: flex-end; }
.left { margin-right: auto; font-size: 12px; color: #6e7781; }
button { font: inherit; border-radius: 6px; padding: 6px 14px; cursor: pointer; border: 1px solid #d0d7de; background: #fff; color: inherit; }
button.yes { background: #1f6feb; border-color: #1f6feb; color: #fff; }
`;

export function showPageConfirm(spec: ConfirmSpec, options: PageConfirmOptions): Promise<ConfirmOutcome> {
  if (typeof document === "undefined" || !document.body) return Promise.resolve("unavailable");
  return new Promise((resolve) => {
    const host = document.createElement("div");
    host.dataset.pagewireConfirm = "";
    const root = host.attachShadow({ mode: "closed" });
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const style = el("style"); style.textContent = CSS;
    const mask = el("div", "mask");
    const card = el("div", "card");
    card.setAttribute("role", "alertdialog");
    card.setAttribute("aria-modal", "true");
    card.append(el("p", "eyebrow", `${options.requester || "远端智能体"}请求执行写操作`), el("h2", undefined, spec.title));
    if (spec.summary) card.append(el("p", undefined, spec.summary));
    if (spec.fields?.length) {
      const dl = el("dl");
      for (const field of spec.fields) dl.append(el("dt", undefined, field.label), el("dd", undefined, field.value));
      card.append(dl);
    }
    const countdown = el("span", "left");
    const no = el("button", undefined, "拒绝");
    const yes = el("button", "yes", spec.confirmText || "确认执行");
    const row = el("div", "row"); row.append(countdown, no, yes);
    card.append(row);
    mask.append(card);
    root.append(style, mask);
    document.body.append(host);
    yes.focus();

    // 标签页在后台时闪标题提醒
    const title = document.title;
    let flash = false;
    const deadline = Date.now() + options.timeoutMs;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      countdown.textContent = `${left} 秒内未处理视为拒绝`;
      if (document.hidden) { flash = !flash; document.title = flash ? "【待确认】" + title : title; }
      else if (document.title !== title) document.title = title;
    };
    tick();
    const timer = setInterval(tick, 1000);
    const expiry = setTimeout(() => done("timeout"), options.timeoutMs);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") done("rejected"); };
    root.addEventListener("keydown", onKey as EventListener);
    const onAbort = () => done("rejected");
    options.signal?.addEventListener("abort", onAbort, { once: true });

    let settled = false;
    function done(outcome: ConfirmOutcome) {
      if (settled) return;
      settled = true;
      clearInterval(timer); clearTimeout(expiry);
      options.signal?.removeEventListener("abort", onAbort);
      document.title = title;
      host.remove();
      resolve(outcome);
    }
    yes.addEventListener("click", () => done("confirmed"));
    no.addEventListener("click", () => done("rejected"));
  });
}
