// 浏览器安全探测：检查同源策略有没有被关掉（--disable-web-security 之类的启动参数）。
// 做法：建一个 sandbox iframe（origin 为 null），让它去读本站的文件（assets/probe.js）。本站不给 null 开跨域，
// 正常浏览器一定读不到；读到了，说明这个浏览器的同源策略已失效，页面间的隔离、origin 白名单都靠不住。
// 只能测同源策略；沙箱（--no-sandbox）、站点隔离是否被关，页面脚本测不出来。探测本身在浏览器里执行，刻意改脚本仍可规避，
// 所以它是门槛（发现并拒绝），不是强制，强制的一层仍在服务端。
// 探测没完成（超时、probe.js 被拦）时结果是 unknown：调用方应按不安全处理，否则屏蔽一个请求就能跳过检测。

// 读到了也可能是服务器给静态文件加了 Access-Control-Allow-Origin（GitHub Pages 这类静态托管默认 *）：
// 那样正常浏览器也读得到，测不出同源策略。同源请求能看到这个响应头，据此报 cors（部署问题），不误报成浏览器被改。
export type ProbeResult = 'ok' | 'disabled' | 'unknown' | 'cors';
import { t } from '../core/i18n.ts';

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
      if (answer === 'readable') void corsHeader(script).then((cors) => done(cors ? 'cors' : 'disabled'));
      else if (answer === 'blocked') done('ok');
    };
    const timer = setTimeout(() => done('unknown'), options.timeout ?? 3000);
    window.addEventListener('message', onMessage);
    document.documentElement.append(frame);
  });
}

/** 探测读的文件（probe.js 读同目录的 icon.svg）带不带跨域头。 */
async function corsHeader(script: string): Promise<boolean> {
  try {
    const r = await fetch(new URL('icon.svg', script), { cache: 'no-store', credentials: 'same-origin' });
    return r.headers.has('access-control-allow-origin');
  } catch { return false; }
}

export const PROBE_CORS = t('这个部署给静态文件加了跨域响应头（Access-Control-Allow-Origin），浏览器安全检测因此无法判断，智能体暂不提供服务。请管理员去掉 MindWire 静态文件上的跨域头；静态托管去不掉时，把 securityProbe 设为 off 并知悉风险。',
  'This deployment adds a cross-origin header (Access-Control-Allow-Origin) to its static files, so the browser security check cannot decide, and the agent is not available. Ask the administrator to remove that header from the MindWire files; on static hosts where it cannot be removed, set securityProbe to off and accept the risk.');

export const PROBE_BLOCKED = t('这个浏览器关闭了同源策略等安全机制（例如用 --disable-web-security 启动），智能体在这种环境下不提供服务。请用正常方式启动浏览器后再打开本页。',
  'This browser has the same-origin policy or similar protections turned off (for example started with --disable-web-security), so the agent is not available. Start the browser normally and open this page again.');

export const PROBE_UNKNOWN = t('没能完成浏览器安全检测（检测脚本没有加载或超时），无法确认这个浏览器的同源策略是否生效，智能体暂不提供服务。网络恢复后点「重新检测」；如果一直失败，请联系管理员。',
  'The browser security check did not finish (its script did not load or timed out), so it is unclear whether the same-origin policy is in force, and the agent is not available. Click Check again once the network is back; if it keeps failing, contact your administrator.');
