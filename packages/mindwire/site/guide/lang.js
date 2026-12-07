// 非中文浏览器打开中文指南时换到英文版（en.html）。?lang= 和 localStorage mindwire.lang 优先，规则同 MindWire 界面。
// 单独成文件、在 <head> 里同步加载：mindwire-serve 的 CSP 是 script-src 'self'，内联脚本不会执行。
try {
  const pick = new URLSearchParams(location.search).get('lang') || localStorage.getItem('mindwire.lang') || navigator.language || '';
  if (!/^zh/i.test(pick)) location.replace('en.html' + location.search + location.hash);
} catch {}
