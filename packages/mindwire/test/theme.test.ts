// 主题与场景胶囊来自另一个 origin 的业务页：只留认得、合法的部分。
import { expect, test } from 'bun:test';
import { cleanScenes, cleanTheme, MAX_SCENES, safeCss, tokenDecls } from '../src/core/theme.ts';

test('token 只收白名单名字和合法值', () => {
  const t = cleanTheme({
    colorScheme: 'dark',
    tokens: { accent: '#1f6feb', bg: 'rgb(255, 255, 255)', radius: '8px', font: 'PingFang SC, sans-serif', evil: 'red', fg: 'red;}body{display:none' },
    dark: { bg: 'oklch(20% 0.02 260)' },
  });
  expect(t.colorScheme).toBe('dark');
  expect(t.tokens).toEqual({ accent: '#1f6feb', bg: 'rgb(255, 255, 255)', radius: '8px', font: 'PingFang SC, sans-serif' });
  expect(t.dark).toEqual({ bg: 'oklch(20% 0.02 260)' });
  expect(tokenDecls(t.tokens)).toBe('--mw-accent:#1f6feb;--mw-bg:rgb(255, 255, 255);--mw-radius:8px;--mw-font:PingFang SC, sans-serif');
});

test('圆角、字体格式不对就丢', () => {
  expect(cleanTheme({ tokens: { radius: 'calc(1px)', font: 'x;y', accent: 'url(a)' } }).tokens).toBeUndefined();
  expect(cleanTheme({ colorScheme: 'neon' }).colorScheme).toBeUndefined();
  expect(cleanTheme(null)).toEqual({});
});

test('自定义 CSS 去掉外部资源和 </style>', () => {
  const css = safeCss('@import "https://x/a.css"; .mw-panel{background:url(https://x/t.png)} </style><script>');
  expect(css).not.toContain('@import');
  expect(css).not.toContain('url(');
  expect(css.toLowerCase()).not.toContain('</style');
  expect(css).toContain('.mw-panel{background:none}');
});

test('悬浮按钮：颜色校验，图标和提示限长', () => {
  const t = cleanTheme({ fab: { bg: '#000', fg: 'javascript:1', icon: '问', text: 'x'.repeat(100) } });
  expect(t.fab).toEqual({ bg: '#000', icon: '问', text: 'x'.repeat(60) });
});

test('场景胶囊：缺字段的丢掉，限数量、限长度', () => {
  const scenes = cleanScenes([
    { label: '本周 P0', prompt: '汇总本周未关闭的 P0', send: true },
    { label: '', prompt: 'x' },
    { label: '只有标签' },
    'nope',
    ...Array.from({ length: 20 }, (_, i) => ({ label: `场景${i}`.repeat(10), prompt: 'p', send: 'yes' })),
  ]);
  expect(scenes).toHaveLength(MAX_SCENES);
  expect(scenes[0]).toEqual({ label: '本周 P0', prompt: '汇总本周未关闭的 P0', send: true });
  expect(scenes[1]!.label.length).toBeLessThanOrEqual(24);
  expect(scenes[1]!.send).toBeUndefined();
  expect(cleanScenes('x')).toEqual([]);
});
