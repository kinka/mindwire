import { afterEach, describe, expect, test } from 'bun:test';
import { lang, setLang, t } from '../src/core/i18n.ts';
import { problems, missingModel, explainFailure } from '../src/agent/model.ts';

afterEach(() => setLang('zh'));

describe('i18n', () => {
  test('t picks the current language', () => {
    setLang('en');
    expect(lang()).toBe('en');
    expect(t('发送', 'Send')).toBe('Send');
    setLang('zh');
    expect(t('发送', 'Send')).toBe('发送');
  });
  test('settings problems and failure help follow the language', () => {
    setLang('en');
    const s = { api: 'anthropic-messages', baseUrl: 'https://gw.example.com', apiKey: '', model: '', relay: false } as any;
    expect(problems(s)).toContain(missingModel());
    expect(missingModel()).toBe('Enter a model name');
    expect(problems(s).join(' ')).not.toMatch(/[一-鿿]/);
    const help = explainFailure('429 {"error":{"message":"slow down"}}', { ...s, apiKey: 'k', model: 'm' }, { endpoint: 'https://gw.example.com/v1/messages' });
    expect(help.text).toStartWith('Too many requests');
  });
});
