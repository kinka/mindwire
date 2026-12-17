import { describe, expect, test } from 'bun:test';
import { fetchRegistry, fetchSkillCode, parseRegistryManifest, resolveRegistryUrl, resolveSkillEntryUrl, toAuthenticatedRequest } from '../src/shared/registry.ts';

describe('registry', () => {
  test('解析 GitHub 简写、内部 GitLab 仓库与完整 HTTPS URL', () => {
    expect(resolveRegistryUrl('kinka/mindwire-skills')).toBe(
      'https://raw.githubusercontent.com/kinka/mindwire-skills/main/registry.json',
    );
    expect(resolveRegistryUrl('kinka/mindwire-skills@v1')).toBe(
      'https://raw.githubusercontent.com/kinka/mindwire-skills/v1/registry.json',
    );
    expect(resolveRegistryUrl('https://gitlab.example.com/team/common/mindwire-skills')).toBe(
      'https://gitlab.example.com/team/common/mindwire-skills/-/raw/main/registry.json',
    );
    expect(resolveRegistryUrl('https://gitlab.example.com/team/common/mindwire-skills/-/tree/master')).toBe(
      'https://gitlab.example.com/team/common/mindwire-skills/-/raw/master/registry.json',
    );
    expect(resolveRegistryUrl('https://gitlab.example.com/team/common/mindwire-skills@master')).toBe(
      'https://gitlab.example.com/team/common/mindwire-skills/-/raw/master/registry.json',
    );
    expect(resolveRegistryUrl('https://code.example.com/org/_code/team/sub/mindwire-skills/-/code')).toBe(
      'https://code.example.com/api/code/api/team/sub/mindwire-skills/-/heads%2Fmaster/blobs?path=registry.json',
    );
    expect(resolveSkillEntryUrl(
      'https://code.example.com/api/code/api/team/sub/mindwire-skills/-/heads%2Fmaster/blobs?path=registry.json',
      'skills/demo/skill.js',
    )).toBe(
      'https://code.example.com/api/code/api/team/sub/mindwire-skills/-/heads%2Fmaster/blobs?path=skills%2Fdemo%2Fskill.js',
    );
    expect(resolveRegistryUrl('https://internal.example.com/skills/registry.json')).toBe(
      'https://internal.example.com/skills/registry.json',
    );
    expect(() => resolveRegistryUrl('invalid')).toThrow();
  });

  test('GitLab 私有库带 Token 时自动转换为 API v4 Raw 接口，无 Token 时带 Cookie', () => {
    const raw = 'https://gitlab.example.com/team/common/mindwire-skills/-/raw/master/skills/demo.js';
    const withCookie = toAuthenticatedRequest(raw);
    expect(withCookie.url).toBe(raw);
    expect(withCookie.init.credentials).toBe('include');

    const withToken = toAuthenticatedRequest(raw, 'glpat-secret');
    expect(withToken.url).toBe(
      'https://gitlab.example.com/api/v4/projects/team%2Fcommon%2Fmindwire-skills/repository/files/skills%2Fdemo.js/raw?ref=master',
    );
    expect((withToken.init.headers as Record<string, string>)['PRIVATE-TOKEN']).toBe('glpat-secret');
  });

  test('Gitee 企业版：地址栏里复制的各种地址都能认', () => {
    const at = 'https://code.example.com/org/_code/team/sub/skills';
    const api = (branch: string, path: string) => `https://code.example.com/api/code/api/team/sub/skills/-/heads%2F${branch}/blobs?path=${path}`;
    for (const spec of [at, `${at}/`, `${at}.git`, `${at}/registry.json`, `${at}/-/code`, `${at}/-/pull_requests`, `${at}/-/blob/heads%2Fmaster?path=registry.json`]) {
      expect(resolveRegistryUrl(spec)).toBe(api('master', 'registry.json'));
    }
    expect(resolveRegistryUrl(`${at}/-/tree/heads%2Fdev`)).toBe(api('dev', 'registry.json'));
    const nested = resolveRegistryUrl(`${at}/-/blob/heads%2Fdev?path=pages/registry.json`);
    expect(nested).toBe(api('dev', 'pages%2Fregistry.json'));
    expect(resolveSkillEntryUrl(nested, 'demo/skill.js')).toBe(api('dev', 'pages%2Fdemo%2Fskill.js'));
  });

  test('拿到网页而不是文件：说清楚原因，也不会把网页当成技能代码', async () => {
    const fetcher = (async () => new Response('<!doctype html><html></html>', { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch;
    await expect(fetchRegistry('https://x.example.com/registry.json', { fetcher })).rejects.toThrow('拿到的是网页，不是文件内容。请先在浏览器里登录 x.example.com');
    await expect(fetchSkillCode('https://x.example.com/registry.json', 'a.js', { fetcher })).rejects.toThrow('拿到的是网页');
  });

  test('解析相对与绝对技能入口 URL', () => {
    const reg = 'https://raw.githubusercontent.com/kinka/mindwire-skills/main/registry.json';
    expect(resolveSkillEntryUrl(reg, 'skills/jira/skill.js')).toBe(
      'https://raw.githubusercontent.com/kinka/mindwire-skills/main/skills/jira/skill.js',
    );
    expect(resolveSkillEntryUrl(reg, 'https://cdn.example.com/s.js')).toBe('https://cdn.example.com/s.js');
  });

  test('校验 registry.json 并过滤非法技能项', () => {
    const manifest = parseRegistryManifest({
      name: 'Demo Registry',
      skills: [
        { id: 'ok-skill', name: 'OK', description: 'desc', matches: ['https://a.com/*'], version: '1.2.0', entry: 'a.js' },
        { id: '_bad_id', name: 'Bad', matches: ['https://a.com/*'], entry: 'b.js' },
        { id: 'no-match', name: 'NoMatch', matches: ['invalid'], entry: 'c.js' },
      ],
    });
    expect(manifest.name).toBe('Demo Registry');
    expect(manifest.skills).toHaveLength(1);
    expect(manifest.skills[0]).toMatchObject({ id: 'ok-skill', version: '1.2.0', world: 'USER_SCRIPT' });
  });
});
