import { describe, expect, test } from 'bun:test';
import { defaultMatchForUrl, isValidMatchPattern, matchesAny, matchesPattern, normalizeMatches } from '../src/shared/match.ts';

describe('match pattern', () => {
  test('校验合法与非法 pattern', () => {
    expect(isValidMatchPattern('https://example.com/*')).toBe(true);
    expect(isValidMatchPattern('*://*.example.com/orders/*')).toBe(true);
    expect(isValidMatchPattern('<all_urls>')).toBe(true);
    expect(isValidMatchPattern('ftp://example.com/*')).toBe(false);
    expect(isValidMatchPattern('not-a-pattern')).toBe(false);
  });

  test('规范化并去重', () => {
    expect(normalizeMatches([' https://a.com/* ', 'bad', 'https://a.com/*', 'http://localhost:5181/*'])).toEqual([
      'https://a.com/*',
      'http://localhost:5181/*',
    ]);
  });

  test('从 URL 生成默认 match', () => {
    expect(defaultMatchForUrl('https://app.example.com/a/b?x=1')).toBe('https://app.example.com/*');
    expect(defaultMatchForUrl('chrome://extensions')).toBeNull();
  });

  test('URL 匹配通配符与子域名', () => {
    expect(matchesPattern('https://sub.example.com/orders/123', 'https://*.example.com/orders/*')).toBe(true);
    expect(matchesPattern('https://example.com/orders/123', 'https://*.example.com/orders/*')).toBe(true);
    expect(matchesPattern('https://other.com/orders/123', 'https://*.example.com/orders/*')).toBe(false);
    expect(matchesAny('http://localhost:5181/tickets', ['https://a.com/*', 'http://localhost:5181/*'])).toBe(true);
  });
});
