import { describe, expect, test } from 'bun:test';
import { checkOriginRule, originAllowed } from '../src/core/origins.ts';

describe('originAllowed', () => {
  test('exact origins, default ports are equivalent', () => {
    const rules = ['https://crm.example.com', 'http://dev.example.com:8088/'];
    expect(originAllowed('https://crm.example.com', rules)).toBe(true);
    expect(originAllowed('https://crm.example.com:443', rules)).toBe(false); // URL.origin drops :443, so this string is not a real origin
    expect(originAllowed('http://dev.example.com:8088', rules)).toBe(true);
    expect(originAllowed('http://crm.example.com', rules)).toBe(false);
    expect(originAllowed('https://crm.example.com.evil.com', rules)).toBe(false);
    expect(originAllowed('http://dev.example.com', rules)).toBe(false);
  });

  test('subdomain wildcard', () => {
    const rules = ['https://*.example.com'];
    expect(originAllowed('https://a.example.com', rules)).toBe(true);
    expect(originAllowed('https://a.b.example.com', rules)).toBe(true);
    expect(originAllowed('https://example.com', rules)).toBe(false);
    expect(originAllowed('https://evilexample.com', rules)).toBe(false);
    expect(originAllowed('https://example.com.evil.com', rules)).toBe(false);
    expect(originAllowed('https://a.example.com:8443', rules)).toBe(false);
    expect(originAllowed('http://a.example.com', rules)).toBe(false);
  });

  test('port wildcard', () => {
    expect(originAllowed('http://a.example.com:8088', ['http://*.example.com:*'])).toBe(true);
    expect(originAllowed('http://a.example.com', ['http://*.example.com:*'])).toBe(true);
    expect(originAllowed('http://localhost:5173', ['http://localhost:*'])).toBe(true);
    expect(originAllowed('https://localhost:5173', ['http://localhost:*'])).toBe(false);
  });

  test('star allows all, junk never matches', () => {
    expect(originAllowed('https://anything.test', '*')).toBe(true);
    expect(originAllowed('null', ['https://*.example.com'])).toBe(false);
    expect(originAllowed('https://a.example.com', ['*.example.com', 'https://*'])).toBe(false);
  });

  test('checkOriginRule', () => {
    for (const ok of ['https://crm.example.com', 'https://*.example.com', 'https://*.example.com:*', 'http://localhost:8088']) expect(checkOriginRule(ok)).toBeUndefined();
    for (const bad of ['*.example.com', 'https://*', 'https://a.*.com', 'ftp://a.com', 'https://a.com/path']) expect(checkOriginRule(bad)).toBeString();
  });
});
