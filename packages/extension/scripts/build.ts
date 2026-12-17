// 构建 MindWire Chrome Extension（Manifest V3）并可选打包为 Chrome Web Store / 手动安装用 ZIP。
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const DIST = join(ROOT, 'dist');
const PACK = process.argv.includes('--pack');

rmSync(DIST, { recursive: true, force: true });
mkdirSync(join(DIST, 'background'), { recursive: true });
mkdirSync(join(DIST, 'content'), { recursive: true });
mkdirSync(join(DIST, 'sidepanel'), { recursive: true });
mkdirSync(join(DIST, 'welcome'), { recursive: true });
mkdirSync(join(DIST, 'workbench'), { recursive: true });

async function bundle(entry: string, outdir: string, format: 'esm' | 'iife') {
  const res = await Bun.build({
    entrypoints: [join(ROOT, entry)],
    outdir: join(DIST, outdir),
    target: 'browser',
    format,
    conditions: ['source'], // 直接打包 SDK 源码：不依赖 packages/mindwire/dist 是否存在、是否最新
    minify: false,
    sourcemap: 'none',
  });
  if (!res.success) {
    for (const log of res.logs) console.error(log);
    throw new Error(`Build failed for ${entry}`);
  }
  for (const out of res.outputs) console.log(out.path);
}

// 1. 打包各入口（content scripts & user scripts 必须使用 iife 格式）
await bundle('src/background/service-worker.ts', 'background', 'esm');
await bundle('src/content/bridge.ts', 'content', 'iife');
await bundle('src/content/runner-prelude.ts', 'content', 'iife');
// Chrome 在同一 frame 里对同一个脚本文件只注入一次：两个执行环境共用一个文件时，有一边会拿不到，所以 MAIN 用单独的副本
copyFileSync(join(DIST, 'content/runner-prelude.js'), join(DIST, 'content/runner-prelude-main.js'));
await bundle('src/sidepanel/main.ts', 'sidepanel', 'esm');
await bundle('src/workbench/main.ts', 'workbench', 'esm');
await bundle('src/welcome/welcome.ts', 'welcome', 'esm');

// 2. 复制静态文件
copyFileSync(join(ROOT, 'manifest.json'), join(DIST, 'manifest.json'));
copyFileSync(join(ROOT, 'src/sidepanel/index.html'), join(DIST, 'sidepanel/index.html'));
copyFileSync(join(ROOT, 'src/sidepanel/style.css'), join(DIST, 'sidepanel/style.css'));
copyFileSync(join(ROOT, 'src/workbench/index.html'), join(DIST, 'workbench/index.html'));
copyFileSync(join(ROOT, 'src/workbench/workbench.css'), join(DIST, 'workbench/workbench.css'));
copyFileSync(join(ROOT, 'src/welcome/index.html'), join(DIST, 'welcome/index.html'));
copyFileSync(join(ROOT, 'src/welcome/welcome.css'), join(DIST, 'welcome/welcome.css'));

// 3. 复制正版 MindWire PNG 图标（16 / 32 / 48 / 128，源自 packages/mindwire/assets/icon-180.png）
mkdirSync(join(DIST, 'icons'), { recursive: true });
for (const size of [16, 32, 48, 128]) {
  copyFileSync(join(ROOT, `icons/icon-${size}.png`), join(DIST, `icons/icon-${size}.png`));
}
console.log(join(DIST, 'icons/icon-{16,32,48,128}.png'));

// 4. 可选：打成干净的发布 ZIP（仅包含 dist/ 内容，不含源码/node_modules/CHROMEWEBSTORE.md）
if (PACK) {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };
  const zipPath = join(ROOT, `mindwire-extension-v${pkg.version}.zip`);
  rmSync(zipPath, { force: true });
  const proc = Bun.spawnSync(['zip', '-r', '-q', zipPath, '.'], { cwd: DIST, stdout: 'inherit', stderr: 'inherit' });
  if (proc.exitCode !== 0) throw new Error('zip 打包失败');
  console.log(`Packed: ${zipPath}`);
}
