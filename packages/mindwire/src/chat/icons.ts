// 面板里的线性图标：24 网格、1.8 描边、圆角线端，颜色跟随 currentColor。
// 宿主自己的按钮也可以用：<button class="mw-icon" data-tip="说明" aria-label="说明">${ICONS.close}</button>，
// data-tip 会显示成面板同款的提示气泡（样式见 style.ts）。
const svg = (body: string) =>
  `<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ICONS = {
  /** 历史对话：逆时针箭头 + 表针 */
  history: svg('<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 3.5v5h5"/><path d="M12 7.5V12l3 2"/>'),
  /** 整理上下文：向内收拢 */
  compact: svg('<path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="m14 10 6.5-6.5"/><path d="M3.5 20.5 10 14"/>'),
  /** 新对话：方框里一支笔 */
  compose: svg('<path d="M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/><path d="M17.6 3.4a2 2 0 0 1 2.9 2.9L12 14.8l-3.6.8.8-3.6Z"/>'),
  /** 模型设置：三条滑杆 */
  settings: svg('<path d="M4 7h9"/><path d="M17 7h3"/><path d="M4 17h3"/><path d="M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  /** 停靠到右侧 / 左侧 */
  dockRight: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>'),
  dockLeft: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>'),
  /** 改为悬浮 */
  float: svg('<rect x="3" y="8" width="13" height="13" rx="2"/><path d="M8 8V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-3"/>'),
  /** 收起 */
  minimize: svg('<path d="M5 12h14"/>'),
  /** 删除 */
  close: svg('<path d="M6 6l12 12"/><path d="M18 6 6 18"/>'),
  /** 附件：回形针 */
  attach: svg('<path d="m21 11.5-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.9-8.9a3.7 3.7 0 0 1 5.2 5.2l-8.9 8.9a1.8 1.8 0 0 1-2.6-2.6l8.2-8.2"/>'),
} as const;

export type IconName = keyof typeof ICONS;
