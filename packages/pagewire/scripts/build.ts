// 浏览器 UMD bundle：dist/pagewire.browser.js（中继在 GET /pagewire.js 托管它）。
// UMD 而不是 IIFE：接入方的前端栈不可控，<script src> 挂全局 PageWire，同时兼容 AMD / CommonJS。现代 ESM 工程直接用 npm 包。
const pkg = new URL('..', import.meta.url).pathname;

export async function build() {
  const result = await Bun.build({ entrypoints: [pkg + 'src/index.ts'], target: 'browser', format: 'cjs', minify: true });
  if (!result.success) { for (const log of result.logs) console.error(log); throw new Error('build failed'); }
  const cjs = await result.outputs[0]!.text();
  const umd = `(function (root, factory) {
  if (typeof define === "function" && define.amd) define([], factory);
  else if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PageWire = factory();
})(typeof self !== "undefined" ? self : this, function () {
  var module = { exports: {} };
  var exports = module.exports;
${cjs}
  return module.exports;
});
`;
  await Bun.write(pkg + 'dist/pagewire.browser.js', umd);
  return `dist/pagewire.browser.js (UMD, global PageWire) ${(umd.length / 1024).toFixed(1)} KB`;
}

if (import.meta.main) console.log(await build());
