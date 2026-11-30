// 面板里共用的小工具：建元素。props 里 class 设 className；aria-*、data-*、role 和只读的 list / form / for 设成属性；
// 其余直接赋给元素（textContent、title、hidden……）。
const ATTRS = new Set(['role', 'list', 'form', 'for']);
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === 'class') el.className = String(v);
    else if (k.startsWith('aria-') || k.startsWith('data-') || ATTRS.has(k)) el.setAttribute(k, String(v));
    else (el as any)[k] = v;
  }
  el.append(...children);
  return el;
}
