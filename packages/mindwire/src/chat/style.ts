// 面板样式，运行时注入一次。所有类名带 mw- 前缀；配色、字体走 CSS 变量，默认值放在 :where() 里（特异性 0），
// 宿主在自己的样式里写 .mw-panel { --mw-accent: … } 就能覆盖。
// 宿主页面要给停靠的面板让位，用 body.mw-docked / body.mw-left 和 --mw-panel-w。
/** 深色配色：跟随系统（mw-auto）和宿主固定深色（mw-dark）共用 */
const DARK = `
  --mw-bg:#1b1f1a;--mw-fg:#e6e9e1;--mw-muted:#949b8f;--mw-line:#30362e;--mw-input-line:#3a4138;--mw-soft:#222721;--mw-code:#262b25;
  --mw-accent:#a9c93a;--mw-accent-ink:#d6e6a0;--mw-accent-soft:#2a3320;--mw-accent-line:#46562a;
  --mw-user-bg:#39432f;--mw-user-fg:#f2f5ec;--mw-primary-bg:#a9c93a;--mw-primary-fg:#151a12;--mw-launcher-fg:#d5f347;
  --mw-danger:#e08a7c;--mw-danger-line:#6b3a33;--mw-warn:#d9b25a;--mw-warn-bg:#2d2817;--mw-warn-line:#5f5126;
  --mw-shadow:0 18px 48px #0008;
`;

const CSS = String.raw`
:where(.mw-panel,.mw-launcher){
  --mw-bg:#fff;--mw-fg:#20251f;--mw-muted:#81887d;--mw-line:#e3e6dc;--mw-input-line:#dfe3d9;--mw-soft:#fafbf7;--mw-code:#f4f5f0;
  --mw-accent:#9fbd22;--mw-accent-ink:#3d4a2c;--mw-accent-soft:#f2f6df;--mw-accent-line:#dbe5ad;
  --mw-user-bg:#252c24;--mw-user-fg:#fff;--mw-primary-bg:#252c24;--mw-primary-fg:#fff;--mw-launcher-fg:#d5f347;
  --mw-danger:#8c3a2f;--mw-danger-line:#e3b9b2;--mw-warn:#9a6a12;--mw-warn-bg:#fff9e9;--mw-warn-line:#d8bd78;
  --mw-radius:0;--mw-font:inherit;--mw-mono:ui-monospace,'SF Mono',Menlo,Consolas,monospace;
  --mw-shadow:0 18px 48px #1e281a2e,0 2px 6px #1e281a14;
}
@media (prefers-color-scheme:dark){:where(.mw-panel.mw-auto,.mw-launcher.mw-auto){${DARK}}}
/* 宿主固定深色（主题 colorScheme: dark） */
:where(.mw-panel.mw-dark,.mw-launcher.mw-dark){${DARK}}
.mw-panel.mw-dark{color-scheme:dark}
.mw-panel{box-sizing:border-box;display:flex;flex-direction:column;background:var(--mw-bg);color:var(--mw-fg);font-family:var(--mw-font);font-size:14px;color-scheme:light}
.mw-panel.mw-auto{color-scheme:light dark}
.mw-panel *,.mw-panel *::before,.mw-panel *::after{box-sizing:border-box}
.mw-panel [hidden],.mw-launcher[hidden],.mw-panel[hidden]{display:none!important}
.mw-panel button,.mw-panel input,.mw-panel textarea,.mw-panel select{font:inherit;color:inherit}
.mw-panel button{cursor:pointer}.mw-panel button:disabled{cursor:not-allowed;opacity:.45}
.mw-panel :focus-visible{outline:2px solid var(--mw-accent);outline-offset:2px}
.mw-panel input:not([type=checkbox]),.mw-panel select,.mw-panel textarea{border:1px solid var(--mw-input-line);background:var(--mw-bg);border-radius:var(--mw-radius);padding:7px 8px;min-width:0}

/* 布局：fill 铺满容器；float 由 float.ts 切换 mw-floating / mw-docked，窄屏全屏 */
.mw-panel.mw-fill{height:100%;min-height:0}
.mw-panel:not(.mw-fill){position:fixed;inset:0;z-index:2147483000}
.mw-panel.mw-floating{inset:auto;border:1px solid var(--mw-line);box-shadow:var(--mw-shadow);border-radius:var(--mw-radius)}
.mw-panel.mw-docked{inset:var(--mw-panel-top,0) 0 0 auto;width:var(--mw-panel-w,420px);border-left:1px solid var(--mw-line);box-shadow:-12px 0 30px #26331b14}
.mw-panel.mw-docked[data-side=left]{inset:var(--mw-panel-top,0) auto 0 0;border-left:0;border-right:1px solid var(--mw-line);box-shadow:12px 0 30px #26331b14}
.mw-panel.mw-floating .mw-head,.mw-panel.mw-docked .mw-head{cursor:grab}
.mw-panel.mw-moving{user-select:none}.mw-panel.mw-moving .mw-head{cursor:grabbing}
.mw-grip{position:absolute;z-index:1}.mw-panel:not(.mw-floating):not(.mw-docked) .mw-grip,.mw-panel.mw-docked .mw-grip{display:none}
.mw-grip-w{left:-4px;top:12px;bottom:12px;width:8px;cursor:ew-resize}.mw-grip-e{right:-4px;top:12px;bottom:12px;width:8px;cursor:ew-resize}
.mw-grip-s{bottom:-4px;left:12px;right:12px;height:8px;cursor:ns-resize}
.mw-grip-sw{left:-5px;bottom:-5px;width:14px;height:14px;cursor:nesw-resize}.mw-grip-se{right:-5px;bottom:-5px;width:14px;height:14px;cursor:nwse-resize}
.mw-panel.mw-docked[data-side=right] .mw-grip-w,.mw-panel.mw-docked[data-side=left] .mw-grip-e{display:block;top:0;bottom:0;width:10px}
.mw-panel.mw-docked .mw-grip-w{left:-5px}.mw-panel.mw-docked .mw-grip-e{right:-5px}
.mw-panel.mw-docked .mw-grip-w:hover,.mw-panel.mw-docked .mw-grip-e:hover{background:linear-gradient(90deg,transparent 4px,var(--mw-accent) 4px,var(--mw-accent) 6px,transparent 6px)}
body.mw-snap-left::after,body.mw-snap-right::after{content:"";position:fixed;top:var(--mw-panel-top,0);bottom:0;width:var(--mw-panel-w,420px);background:#98b8261c;border:2px dashed #98b826;z-index:2147482999;pointer-events:none}
body.mw-snap-left::after{left:0}body.mw-snap-right::after{right:0}
.mw-launcher{position:fixed;right:20px;bottom:20px;z-index:2147483000;border:0;display:inline-flex;align-items:center;gap:8px;background:var(--mw-user-bg);color:var(--mw-launcher-fg);font:800 13px var(--mw-font,inherit);padding:12px 18px;border-radius:999px;box-shadow:0 10px 28px #1e281a40;cursor:pointer;touch-action:none;user-select:none}
.mw-launcher:hover{filter:brightness(1.15)}
.mw-launcher.mw-moving{cursor:grabbing}
.mw-launcher .mw-mark svg{height:15px;transition:transform .7s cubic-bezier(.34,1.8,.5,1)}
.mw-launcher:hover:not(.mw-moving) .mw-mark svg{transform:rotate(180deg)}

/* 标题栏 */
.mw-head{position:relative;z-index:4;display:flex;justify-content:space-between;align-items:center;gap:8px;padding:12px 14px 10px;border-bottom:1px solid var(--mw-line)}
.mw-head-title{min-width:0}
.mw-head h2{display:flex;align-items:center;gap:9px;font-size:15px;letter-spacing:-.03em;margin:0}
.mw-mark{display:inline-flex;flex:none}.mw-mark svg{height:20px;width:auto;display:block}
.mw-eyebrow{font:10px var(--mw-mono);letter-spacing:.12em;color:var(--mw-muted);margin:0 0 6px}
.mw-sync{font:10px var(--mw-mono);color:var(--mw-muted);margin:4px 0 0}.mw-sync:empty{display:none}.mw-sync.failed{color:var(--mw-danger)}
.mw-head-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:2px;max-width:280px}
.mw-actions-slot{display:contents}
.mw-icon{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border:0;background:transparent;color:var(--mw-muted);padding:0;line-height:1;font-size:17px;border-radius:var(--mw-icon-radius,8px);transition:background .15s,color .15s}
.mw-icon svg{width:18px;height:18px;display:block}
/* 图标提示：悬停或键盘聚焦稍等片刻浮出；配色取正文色反相，深浅主题都清楚 */
.mw-icon[data-tip]{position:relative}
.mw-icon[data-tip]::after{content:attr(data-tip);position:absolute;top:calc(100% + 6px);right:0;z-index:10;width:max-content;max-width:240px;padding:6px 9px;border-radius:6px;background:var(--mw-fg);color:var(--mw-bg);font:12px/1.5 var(--mw-font);font-weight:500;letter-spacing:0;text-align:left;white-space:pre-line;box-shadow:0 4px 14px #0000002e;pointer-events:none;opacity:0;transform:translateY(-3px);transition:opacity .12s,transform .12s}
.mw-icon[data-tip]:hover::after,.mw-icon[data-tip]:focus-visible::after{opacity:1;transform:none;transition-delay:.25s}
/* 宿主可用的变体：小号按钮（标签里的 ×）；气泡朝上（靠近面板底部）、左对齐（靠近左边） */
.mw-icon.mw-icon-sm{width:22px;height:22px}.mw-icon.mw-icon-sm svg{width:14px;height:14px}
.mw-icon.mw-tip-up[data-tip]::after{top:auto;bottom:calc(100% + 6px);transform:translateY(3px)}
.mw-icon.mw-tip-up[data-tip]:hover::after,.mw-icon.mw-tip-up[data-tip]:focus-visible::after{transform:none}
.mw-icon.mw-tip-start[data-tip]::after{right:auto;left:0}
.mw-history .mw-icon[data-tip]::after{top:50%;right:calc(100% + 6px);transform:translate(3px,-50%)}
.mw-history .mw-icon[data-tip]:hover::after,.mw-history .mw-icon[data-tip]:focus-visible::after{transform:translate(0,-50%)}
.mw-icon[aria-expanded=true]{color:var(--mw-fg);background:var(--mw-accent-soft)}
.mw-icon:hover:not(:disabled){color:var(--mw-fg);background:var(--mw-accent-soft)}
.mw-btn{border:1px solid var(--mw-primary-bg);background:var(--mw-bg);padding:9px 15px;font-size:12px;font-weight:700;border-radius:var(--mw-radius);transition:background .15s}
.mw-btn:hover:not(:disabled){background:var(--mw-soft)}
.mw-btn.mw-primary{background:var(--mw-primary-bg);color:var(--mw-primary-fg)}
.mw-btn.mw-primary:hover:not(:disabled){filter:brightness(1.2)}
.mw-btn.mw-small{padding:6px 10px;font-size:11px;white-space:nowrap}
.mw-btn.mw-quiet{border-color:var(--mw-input-line);color:var(--mw-muted)}
.mw-row{display:flex;align-items:center;gap:8px}
.mw-label{font:10px var(--mw-mono);letter-spacing:.1em;color:var(--mw-muted);flex:1}
.mw-hint{font-size:11px;line-height:1.6;color:var(--mw-muted);margin:0}
.mw-msg{font-size:11px;color:var(--mw-warn);margin:0;min-height:1em;overflow-wrap:anywhere}
.mw-error{color:var(--mw-danger);font-size:12px;margin:0;overflow-wrap:anywhere}

/* 设置、引导、历史：在标题栏下展开，过长自己滚 */
.mw-settings{padding:12px 14px;border-bottom:1px solid var(--mw-line);background:var(--mw-soft);display:grid;gap:9px;max-height:55vh;overflow:auto;flex:0 1 auto;min-height:0}
.mw-settings label{display:grid;gap:5px;font-size:11px;font-weight:700;color:var(--mw-muted)}
.mw-settings .mw-row>label{flex:1}.mw-settings .mw-row input{flex:1}
.mw-settings .mw-check{display:flex;align-items:center;gap:7px;font-weight:600}
.mw-settings .mw-hint{font-weight:400}
.mw-guide{background:var(--mw-accent-soft);max-height:none}
.mw-guide h3{margin:0;font-size:14px}
.mw-secret{-webkit-text-security:disc}
/* 设置里的 MCP 服务器 */
.mw-mcp{border:1px solid var(--mw-line);border-radius:var(--mw-radius);margin:0;padding:8px 10px 10px;display:grid;gap:8px;min-width:0}
.mw-mcp legend{font-size:11px;font-weight:700;color:var(--mw-muted);padding:0 4px}
.mw-mcp-list{display:grid;gap:8px}
.mw-mcp-server{border:1px solid var(--mw-line);background:var(--mw-bg);border-radius:var(--mw-radius);padding:8px;display:grid;gap:7px}
.mw-mcp-server .mw-row>input{flex:1;min-width:0}
.mw-mcp .mw-row>label.mw-check{flex:none}
.mw-mcp-status{flex:1}.mw-mcp-status.ok{color:var(--mw-muted)}
.mw-history{border-bottom:1px solid var(--mw-line);background:var(--mw-soft);padding:10px 14px;max-height:45%;overflow:auto;display:grid;gap:8px;flex:0 1 auto;min-height:0}
.mw-history ul{list-style:none;margin:0;padding:0;display:grid;gap:4px}
.mw-history li{display:flex;align-items:center;gap:6px;padding:7px 4px 7px 9px;border:1px solid var(--mw-line);background:var(--mw-bg);cursor:pointer}
.mw-history li:hover,.mw-history li:focus-visible{border-color:var(--mw-accent-line)}
.mw-history li.current{border-color:var(--mw-accent);background:var(--mw-accent-soft)}
.mw-history li>span{flex:1;min-width:0;display:grid;gap:2px}
.mw-history li strong{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mw-history li small{font:10px var(--mw-mono);color:var(--mw-muted)}
.mw-history li .mw-icon{width:24px;height:24px}.mw-history li .mw-icon svg{width:14px;height:14px}
.mw-scenes{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;padding:1px}.mw-scenes::-webkit-scrollbar{display:none}.mw-scenes:empty{display:none}
.mw-scenes .mw-chip{flex:none;white-space:nowrap;border-radius:var(--mw-chip-radius,999px)}
.mw-history li.mw-empty,.mw-history li.mw-error{cursor:default;border-style:dashed}
.mw-top:empty,.mw-bar:empty,.mw-compose-top:empty{display:none}
.mw-top{padding:10px 14px;border-bottom:1px solid var(--mw-line)}

/* 对话 */
.mw-log{flex:1 1 160px;min-height:140px;overflow:auto;padding:14px;display:flex;flex-direction:column;gap:9px;font-size:13px;line-height:1.65}
.mw-empty{color:var(--mw-muted);font-size:12px}.mw-empty>p{margin:0}.mw-empty .mw-hint{margin-top:8px}
.mw-examples,.mw-offers{display:flex;flex-wrap:wrap;gap:6px}.mw-examples{margin-top:10px}
.mw-chip{border:1px solid var(--mw-accent-line);background:var(--mw-accent-soft);color:var(--mw-accent-ink);font-size:12px;padding:6px 10px;border-radius:var(--mw-radius);text-align:left}
.mw-chip:hover,.mw-chip:focus-visible{border-color:var(--mw-accent)}
.mw-offers .mw-chip{font-weight:500}
.mw-user{align-self:flex-end;max-width:88%;background:var(--mw-user-bg);color:var(--mw-user-fg);padding:8px 11px;white-space:pre-wrap;overflow-wrap:anywhere;border-radius:var(--mw-radius)}
.mw-user small{display:block;margin-top:4px;font-size:10px;opacity:.65}
.mw-user-images{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
.mw-user-images img{max-width:120px;max-height:90px;display:block;border:1px solid rgba(255,255,255,.25)}
.mw-bot{white-space:pre-wrap;overflow-wrap:anywhere}
.mw-bot code,.mw-tool pre,.mw-bot pre{font:11px var(--mw-mono)}
.mw-bot code{background:var(--mw-code);padding:1px 4px}
.mw-bot pre{background:var(--mw-code);padding:8px;overflow:auto;white-space:pre}.mw-bot pre code{background:none;padding:0}
.mw-bot .mw-md-h{margin:10px 0 2px;font-size:14px;line-height:1.4;white-space:normal}.mw-bot h3.mw-md-h{font-size:15px}
.mw-bot blockquote{margin:4px 0;padding:2px 0 2px 10px;border-left:3px solid var(--mw-accent-line);color:var(--mw-muted)}
.mw-bot hr{border:0;border-top:1px solid var(--mw-line);margin:8px 0}
.mw-md-table{overflow-x:auto;margin:4px 0;white-space:normal}
.mw-md-table table{border-collapse:collapse;font-size:12px}
.mw-md-table th,.mw-md-table td{border:1px solid var(--mw-line);padding:4px 8px;text-align:left;vertical-align:top}.mw-md-table th{background:var(--mw-code)}
.mw-summary{padding:10px 12px;border:1px solid var(--mw-accent-line);background:var(--mw-accent-soft)}
.mw-summary>strong:first-child{display:block;color:var(--mw-accent-ink);margin-bottom:5px;white-space:normal}
.mw-thinking,.mw-tool{border:1px solid var(--mw-line);font-size:11px}
.mw-thinking summary,.mw-tool summary{cursor:pointer;padding:5px 8px;color:var(--mw-muted);font:11px var(--mw-mono);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mw-thinking div{padding:4px 8px 8px;color:var(--mw-muted);white-space:pre-wrap;max-height:240px;overflow:auto}
.mw-tool pre{margin:0;padding:6px 8px 8px;max-height:260px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;border-top:1px solid var(--mw-line)}
.mw-tool small{display:block;padding:5px 8px 0;border-top:1px solid var(--mw-line);color:var(--mw-muted);font-size:10px}.mw-tool small+pre{border-top:0;padding-top:2px}
.mw-tool.running summary::before{content:'… '}
.mw-tool.failed{border-color:var(--mw-danger-line)}.mw-tool.failed summary{color:var(--mw-danger)}
.mw-pending{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--mw-muted)}
.mw-dots{display:inline-flex;gap:3px}
.mw-dots i{width:5px;height:5px;border-radius:50%;background:currentColor;animation:mw-dot 1.2s infinite ease-in-out both}
.mw-dots i:nth-child(2){animation-delay:.15s}.mw-dots i:nth-child(3){animation-delay:.3s}
@keyframes mw-dot{0%,80%,100%{opacity:.25;transform:scale(.8)}40%{opacity:1;transform:scale(1)}}
@media (prefers-reduced-motion:reduce){.mw-dots i{animation:none;opacity:.6}.mw-launcher .mw-mark svg{transition:none}.mw-launcher:hover .mw-mark svg{transform:none}}
.mw-unprocessed,.mw-confirm{border:1px solid var(--mw-warn-line);background:var(--mw-warn-bg);padding:8px 10px;font-size:12px;overflow-wrap:anywhere}
.mw-unprocessed p{margin:0 0 6px;white-space:pre-wrap}
.mw-confirm{display:grid;gap:6px}.mw-confirm p{margin:0}
.mw-confirm dl{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin:0}.mw-confirm dt{color:var(--mw-muted)}.mw-confirm dd{margin:0;overflow-wrap:anywhere}
.mw-confirm small{font:10px var(--mw-mono);color:var(--mw-muted)}
.mw-confirm.approved{border-color:var(--mw-accent-line);background:var(--mw-accent-soft)}.mw-confirm.rejected{opacity:.7}
.mw-retry{margin:4px 0 10px;flex-wrap:wrap}
a.mw-btn{color:inherit;text-decoration:none;display:inline-block}a.mw-btn.mw-primary{color:var(--mw-primary-fg)}
.mw-failure p{margin:0}.mw-failure details{margin-top:4px;color:var(--mw-muted)}.mw-failure summary{cursor:pointer;font-size:11px}
.mw-failure code{display:block;margin-top:2px;font:11px var(--mw-mono);white-space:pre-wrap;overflow-wrap:anywhere}

/* 输入区上方的条：中断续跑、宿主的撤销条等 */
.mw-resume,.mw-bar>*{display:flex;align-items:center;gap:8px;padding:8px 14px;background:var(--mw-warn-bg);border-top:1px solid var(--mw-warn-line);font-size:11px;color:var(--mw-warn)}
.mw-resume>span,.mw-bar>*>span:first-child{flex:1}

/* 输入 */
.mw-compose{position:relative;border-top:1px solid var(--mw-line);padding:12px 14px;display:grid;gap:8px}
.mw-compose textarea{width:100%;resize:vertical;background:var(--mw-soft);padding:9px;font-size:13px;line-height:1.5}
.mw-compose-top{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.mw-wait{flex:1 1 100%;min-width:0;display:flex;align-items:center;gap:6px;padding:7px 9px;border:1px solid var(--mw-input-line);border-left:2px solid var(--mw-primary-bg);background:var(--mw-soft);font-size:12px}
.mw-wait>div{flex:1;min-width:0}
.mw-wait strong,.mw-wait span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mw-wait span{white-space:normal;overflow-wrap:anywhere;color:var(--mw-muted);font-size:11px;font-variant-numeric:tabular-nums}
.mw-wait .mw-btn{flex:none}
.mw-tools{display:flex;align-items:center;gap:4px;min-width:0}
.mw-status{flex:1;font-size:11px;color:var(--mw-muted)}
.mw-jump{position:absolute;left:50%;top:-42px;transform:translateX(-50%);z-index:3;display:flex;align-items:center;gap:8px;max-width:86%;padding:6px 14px;border:1px solid var(--mw-input-line);border-radius:999px;background:var(--mw-bg);color:var(--mw-accent-ink);font-size:12px;white-space:nowrap;box-shadow:0 6px 18px rgba(30,40,20,.14)}
.mw-jump>span:last-child{overflow:hidden;text-overflow:ellipsis}.mw-jump.idle .mw-dots{display:none}.mw-jump:hover{background:var(--mw-accent-soft)}
.mw-meter{position:relative;display:flex;align-items:center;gap:8px;font:10px var(--mw-mono);color:var(--mw-muted);cursor:default;outline:0}
.mw-meter-tip{display:none;position:absolute;left:0;bottom:calc(100% + 6px);z-index:6;max-width:100%;width:max-content;padding:8px 10px;background:var(--mw-bg);border:1px solid var(--mw-input-line);box-shadow:0 6px 20px rgba(0,0,0,.12);font:11px/1.6 var(--mw-mono);white-space:normal}
.mw-meter-tip div+div{margin-top:3px}
.mw-meter:hover .mw-meter-tip,.mw-meter:focus .mw-meter-tip{display:block}
.mw-meter-bar{flex:0 0 64px;height:4px;background:var(--mw-line);overflow:hidden}.mw-meter-bar i{display:block;height:100%;background:var(--mw-accent)}
.mw-meter.warn{color:var(--mw-warn)}.mw-meter.warn .mw-meter-bar i{background:#c58a1b}
.mw-meter.full{color:var(--mw-danger)}.mw-meter.full .mw-meter-bar i{background:var(--mw-danger)}
@media (max-width:760px){.mw-launcher{right:12px;bottom:12px}}
`;

let injected = false;
/** 把面板样式插到 <head> 最前面，宿主自己的样式写在后面就能覆盖。 */
export function injectStyle(doc: Document = document) {
  if (injected || doc.getElementById('mw-style')) { injected = true; return; }
  const style = doc.createElement('style');
  style.id = 'mw-style';
  style.textContent = CSS;
  doc.head.prepend(style);
  injected = true;
}
