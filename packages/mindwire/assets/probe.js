// MindWire 浏览器安全探测（console/probe.ts 用）：在无源（sandbox，origin 为 null）的 iframe 里读本站文件。
// 正常浏览器按同源策略拦下（本站不给 null 开跨域）；读得到说明同源策略被关了（例如 --disable-web-security）。
fetch(new URL('icon.svg', document.baseURI), { cache: 'no-store' })
  .then((r) => r.text())
  .then(() => parent.postMessage({ mwProbe: 'readable' }, '*'), () => parent.postMessage({ mwProbe: 'blocked' }, '*'));
