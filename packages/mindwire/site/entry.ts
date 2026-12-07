// 站点首页入口：控制台顶层页面左栏的「接入指南 / 工单 Demo / 安全说明」和「它是怎么工作的」演示卡片。
// 只在顶层页面挂（业务页浮层里的控制台不显示）；样式在 guide/entry.css。
import { mountFlow } from './flow.ts';

export type EntryOptions = {
  /** 接入指南目录，默认 console.js 旁的 guide/（安全说明在 guide/security/） */
  guideUrl?: URL;
  /** 工单 Demo，默认 console.js 旁的 demo/ */
  demoUrl?: URL;
};

const SECURITY_DOCS: [file: string, label: string][] = [
  ['security-architecture.html', '架构与信任边界'],
  ['security-comparison.html', '与 WorkBuddy 对比'],
  ['security-governance.html', '安全问答与统一管控'],
];

export function mountEntry(options: EntryOptions = {}): void {
  if (window.parent !== window) return;
  const guideUrl = options.guideUrl ?? new URL('./guide/', import.meta.url);
  const demoUrl  = options.demoUrl ?? new URL('./demo/', import.meta.url);

  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = new URL('entry.css', guideUrl).href;
  document.head.append(stylesheet);

  const nav = document.createElement('nav');
  nav.className = 'guide-entry';
  nav.setAttribute('aria-label', 'MindWire 接入');
  const heading = document.createElement('h1');
  heading.textContent = '把 MindWire 接入你的网页';
  const description = document.createElement('p');
  description.textContent = '一行引入 SDK，复制代码就能跑通第一个页面技能。';
  const guide = document.createElement('a');
  guide.className = 'guide-entry-primary';
  guide.href = guideUrl.href;
  guide.textContent = '查看接入指南 →';
  const demo = document.createElement('a');
  demo.href = demoUrl.href;
  demo.textContent = '体验工单 Demo';
  const actions = document.createElement('div');
  actions.className = 'guide-entry-actions';
  actions.append(guide, demo);

  const security = document.createElement('p');
  security.className = 'guide-entry-security';
  security.append('安全说明：');
  SECURITY_DOCS.forEach(([file, label], i) => {
    const link = document.createElement('a');
    link.href = new URL(`security/${file}`, guideUrl).href;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = label;
    security.append(...(i ? [' · '] : []), link);
  });
  nav.append(heading, description, actions, security);

  const side = document.getElementById('side');
  if (!side) return;
  side.prepend(nav);
  // 演示卡片放在入口下面；第一次连上真实页面时自动收起，把位置让给页面列表
  const slot = document.createElement('div');
  nav.after(slot);
  mountFlow(slot);
  const pages = document.getElementById('pages');
  if (!pages) return;
  const watch = new MutationObserver(() => {
    if (!pages.querySelector('.page')) return;
    slot.querySelector('details')?.removeAttribute('open');
    watch.disconnect();
  });
  watch.observe(pages, { childList: true });
}
