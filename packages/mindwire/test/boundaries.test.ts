// 依赖边界：core / page 零依赖（业务页只加载它们），不能引用智能体侧和 pi。
import { expect, test } from 'bun:test';
import { Glob } from 'bun';

const src = new URL('../src/', import.meta.url).pathname;
const imports = async (dir: string) => {
  const out: string[] = [];
  for await (const f of new Glob(`${dir}/**/*.ts`).scan(src)) {
    for (const m of (await Bun.file(src + f).text()).matchAll(/from\s+'([^']+)'/g)) out.push(`${f} → ${m[1]}`);
  }
  return out;
};

test('core 只引用自己', async () => {
  expect((await imports('core')).filter((l) => !/→ \.\/[\w-]+\.ts$/.test(l))).toEqual([]);
});

test('page 只引用 core 和自己，不带 pi', async () => {
  expect((await imports('page')).filter((l) => !/→ (\.\/[\w-]+|\.\.\/core\/[\w-]+)\.ts$/.test(l))).toEqual([]);
});
