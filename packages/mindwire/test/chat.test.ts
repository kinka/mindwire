// chat/ 里不碰 DOM 的部分：用量统计、悬浮布局的几何。
import { describe, expect, test } from 'bun:test';
import { clamp, clampPoint, defaults, maxDock, snapSide } from '../src/chat/float.ts';
import { meterStats, tokens } from '../src/chat/meter.ts';

const usage = (input: number, cacheRead = 0, output = 100) => ({ input, cacheRead, cacheWrite: 0, output });
const window = { contextWindow: 200_000, maxTokens: 32_000 };

describe('meterStats', () => {
  test('没有 usage 的会话不显示', () => {
    expect(meterStats([], window)).toBeNull();
    expect(meterStats([{ role: 'user', content: [] }, { role: 'assistant', content: [] }], window)).toBeNull();
  });

  test('上下文取最后一次回复，本轮和会话分别累计', () => {
    const messages = [
      { role: 'user' }, { role: 'assistant', usage: usage(1000, 0, 50) },
      { role: 'user' }, { role: 'assistant', usage: usage(200, 1000, 20) }, { role: 'toolResult' },
      { role: 'assistant', usage: usage(300, 1200, 30) },
    ];
    const s = meterStats(messages, window)!;
    expect(s.used).toBe(1500);
    expect(s.level).toBe('');
    expect(s.turn).toEqual({ read: 2200, all: 2700, n: 2 });
    expect(s.total).toMatchObject({ input: 1500, read: 2200, output: 100, n: 3 });
  });

  test('快满时提醒，塞不下预留输出时标满', () => {
    expect(meterStats([{ role: 'assistant', usage: usage(150_000) }], window)!.level).toBe('warn');
    expect(meterStats([{ role: 'assistant', usage: usage(170_000) }], window)!.level).toBe('full');
  });

  test('tokens 缩写', () => {
    expect(tokens(950)).toBe('950');
    expect(tokens(1500)).toBe('1.5k');
    expect(tokens(128_000)).toBe('128k');
    expect(tokens(1_000_000)).toBe('1M');
  });
});

describe('悬浮布局', () => {
  test('默认停靠右侧，宽度在 420–640 之间', () => {
    const l = defaults(1600, 900, 76);
    expect(l).toMatchObject({ open: true, docked: true, side: 'right', y: 76 + 16 });
    expect(l.w).toBe(560);
    expect(defaults(1000, 800).w).toBe(420);
  });

  test('窗口变小后面板仍在屏幕内', () => {
    const l = clamp({ open: true, docked: false, side: 'right', x: 1500, y: 700, w: 600, h: 800 }, 1024, 700);
    expect(l.x + l.w).toBeLessThanOrEqual(1024);
    expect(l.y + l.h).toBeLessThanOrEqual(700);
    expect(l.x).toBeGreaterThanOrEqual(0);
  });

  test('停靠宽度给页面留位置', () => {
    expect(maxDock(1600)).toBe(960);
    expect(maxDock(1000)).toBe(520);
    expect(maxDock(600)).toBe(340);
  });

  test('拖到边缘停靠', () => {
    expect(snapSide(10, 1200)).toBe('left');
    expect(snapSide(1190, 1200)).toBe('right');
    expect(snapSide(600, 1200)).toBeNull();
  });

  test('悬浮按钮位置限制在视口内', () => {
    expect(clampPoint({ x: -30, y: -10 }, 100, 40, 1200, 800)).toEqual({ x: 8, y: 8 });
    expect(clampPoint({ x: 1500, y: 900 }, 100, 40, 1200, 800)).toEqual({ x: 1092, y: 752 });
    expect(clampPoint({ x: 320.4, y: 240.6 }, 100, 40, 1200, 800)).toEqual({ x: 320, y: 241 });
  });
});
