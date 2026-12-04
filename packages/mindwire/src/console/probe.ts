// 浏览器安全探测：检查同源策略有没有被关掉（--disable-web-security 之类的启动参数）。
// 做法：建一个 sandbox iframe（origin 为 null），让它去读本站的文件（assets/probe.js）。本站不给 null 开跨域，
// 正常浏览器一定读不到；读到了，说明这个浏览器的同源策略已失效，页面间的隔离、origin 白名单都靠不住。
// 只能测同源策略；沙箱（--no-sandbox）、站点隔离是否被关，页面脚本测不出来。探测本身在浏览器里执行，刻意改脚本仍可规避，
// 所以它是门槛（发现并拒绝），不是强制，强制的一层仍在服务端。
// 探测没完成（超时、probe.js 被拦）时结果是 unknown：调用方应按不安全处理，否则屏蔽一个请求就能跳过检测。

export type ProbeResult = 'ok' | 'disabled' | 'unknown';

export function probeWebSecurity(options: { script?: string; timeout?: number } = {}): Promise<ProbeResult> {
  const script = options.script ?? new URL('probe.js', location.href).href;
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.display = 'none';
    // srcdoc 继承本页的 CSP：脚本只能来自本站，所以探测脚本是单独的文件
    frame.srcdoc = `<script src="${script.replace(/"/g, '&quot;')}"></script>`;
    const done = (result: ProbeResult) => { clearTimeout(timer); window.removeEventListener('message', onMessage); frame.remove(); resolve(result); };
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return;
      const answer = (e.data as { mwProbe?: string } | null)?.mwProbe;
      if (answer === 'readable') done('disabled');
      else if (answer === 'blocked') done('ok');
    };
    const timer = setTimeout(() => done('unknown'), options.timeout ?? 3000);
    window.addEventListener('message', onMessage);
    document.documentElement.append(frame);
  });
}

export const PROBE_BLOCKED = '这个浏览器关闭了同源策略等安全机制（例如用 --disable-web-security 启动），智能体在这种环境下不提供服务。请用正常方式启动浏览器后再打开本页。';

export const PROBE_UNKNOWN = '没能完成浏览器安全检测（检测脚本没有加载或超时），无法确认这个浏览器的同源策略是否生效，智能体暂不提供服务。网络恢复后点「重新检测」；如果一直失败，请联系管理员。';
