# page SDK（MindWire.init）的端到端检查，不需要模型（browser-harness 执行）：
# 一行接入 → 悬浮按钮 → 面板握手 → 读、写（审批卡）→ afterReply 跳转（回执先到、面板收起、新页面自动展开重连）
# → fillInput → 面板里「收起」后换页不再自动展开。
# 用法：bun run dev，然后 browser-harness < test/e2e/page-sdk.py
import time, json
def fjs(expr, tries=10):
    last=None
    for _ in range(tries):
        try:
            f = iframe_target("localhost:5180")
            if not f: raise RuntimeError('no agent iframe')
            return js(expr, target_id=f)
        except Exception as e:
            last=e; time.sleep(0.7)
    raise last
for t in cdp("Target.getTargets")["targetInfos"]:
    if t["type"] == "page" and any(p in t["url"] for p in ("5180", "5181", "8765")): cdp("Target.closeTarget", targetId=t["targetId"])
new_tab("http://127.0.0.1:5181/?view=list"); wait_for_load()
js("localStorage.removeItem('mindwire-demo.tickets'); sessionStorage.clear(); 1")
goto_url("http://127.0.0.1:5181/?view=list"); wait_for_load(); time.sleep(1)
print("MindWire global:", js("typeof MindWire + ' ' + MindWire.version"))
print("panel host:", js("!!document.querySelector('[data-mindwire-panel]')"), "open before click:", js("demo.mw.isOpen()"))
js("document.getElementById('toggle-agent').click(); 1"); time.sleep(3)
print("agent title:", fjs("document.querySelector('.mw-head h2').textContent"), "| shell:", fjs("document.body.classList.contains('shell')"), "| collapse visible:", fjs("!document.querySelector('[aria-label=收起面板]').hidden"))
print("pages:", fjs("mindwire.hub.list().map(p=>p.key+'/'+p.channel+'/'+(p.tools?p.tools.tools.map(t=>t.name).join('+'):'-')).join()"))
print("list:", fjs("mindwire.hub.invoke('tickets','tickets',{action:'list',params:{status:'open'}}).then(r=>JSON.stringify(r.data).slice(0,120))"))
# 写操作：审批卡出现在面板里，点确认
fjs("window._c = mindwire.hub.invoke('tickets','tickets',{action:'create',params:{title:'SDK 测试',priority:'P1'}}).then(r=>JSON.stringify(r.data)); 1")
time.sleep(1)
print("confirm card:", fjs("document.querySelector('.mw-confirm strong')?.textContent"))
fjs("document.querySelector('.mw-confirm .mw-primary').click(); 1"); time.sleep(0.5)
print("create result:", fjs("window._c"))
# afterReply 跳转：回执先到，面板收起再跳，新页面自动展开
print("goto:", fjs("mindwire.hub.invoke('tickets','view',{action:'goto',params:{view:'stats'}}).then(r=>JSON.stringify(r.data))"))
time.sleep(0.15)
print("right after reply: open=", js("demo.mw.isOpen()"), "search=", js("location.search"))
time.sleep(3)
print("after nav:", js("location.search"), "| panel reopened:", fjs("document.querySelector('.mw-head h2').textContent"))
print("pages after nav:", fjs("mindwire.hub.list().map(p=>p.key+'/'+p.info.pageKind).join()"))
# sendInput 在模型未配置时只会提示；fillInput 只填
print("open after nav:", js("demo.mw.isOpen()"))
js("demo.mw.fillInput('帮我看看统计页'); 1"); time.sleep(1)
print("filled:", fjs("document.querySelector('.mw-compose textarea').value"))
fjs("document.querySelector('[aria-label=收起面板]').click(); 1"); time.sleep(0.5)
print("after 收起: open=", js("demo.mw.isOpen()"), "remembered=", js("sessionStorage.getItem('mindwire.panel.tickets')"))
goto_url("http://127.0.0.1:5181/?view=list"); wait_for_load(); time.sleep(1.5)
print("after manual close + nav: open=", js("demo.mw.isOpen()"))
