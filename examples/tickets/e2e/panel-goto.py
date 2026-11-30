# 面板模式 + 页面跳转续跑的端到端检查（browser-harness 执行，需要允许 CORS 的网关）。
# 用法：MW_BASE=https://网关 MW_MODEL=claude-sonnet-5-5 MW_KEY=sk-... browser-harness < examples/tickets/e2e/panel-goto.py
import json, os, time
base = os.environ['MW_BASE'].rstrip('/')
key = os.environ['MW_KEY']
model = os.environ.get('MW_MODEL', 'claude-sonnet-5-5')

def fjs(expr, tries=10):
    last = None
    for _ in range(tries):
        try:
            f = iframe_target("localhost:5180")
            if not f: raise RuntimeError('agent iframe target not found')
            return js(expr, target_id=f)
        except Exception as e:
            last = e; time.sleep(1)
    raise last

ensure_real_tab()
goto_url("http://127.0.0.1:5181/?view=list"); wait_for_load(); time.sleep(1)
js("demo.mw.isOpen() || demo.mw.open(); 1"); time.sleep(3)
fjs("localStorage.setItem('mindwire.settings', JSON.stringify({api:'anthropic-messages', baseUrl:%s, model:%s, headers:'', remember:false})); sessionStorage.setItem('mindwire.key', %s); 1" % (json.dumps(base), json.dumps(model), json.dumps(key)), )
fjs("document.querySelector('.mw-icon[title=新对话]').click(); 1")
print("pages:", fjs("mindwire.hub.list().map(p=>p.key+'/'+p.channel+'/'+p.origin).join()"), flush=True)
fjs("document.querySelector('.mw-compose textarea').value='跳到统计页，然后告诉我统计页上显示的工单总数和未关闭数（以统计页显示为准）'; document.querySelector('.mw-compose').requestSubmit(); 1")
time.sleep(1)
sid0 = fjs("mindwire.session().id.slice(0,8)")
print("session before jump:", sid0, flush=True)
seen = set()
for i in range(60):
    time.sleep(2)
    try:
        st = fjs("JSON.stringify({sid:mindwire.session().id.slice(0,8), streaming:mindwire.agent.state.isStreaming, resume:!document.querySelector('.mw-resume').hidden, note:document.querySelector('.mw-resume>span').textContent, n:mindwire.agent.state.messages.length})", tries=2)
    except Exception:
        st = '(reloading)'
    if st not in seen: print(i, st, flush=True); seen.add(st)
    if '"streaming":false' in st and '"resume":false' in st and '"n":0' not in st and i > 3: break
print("top url:", js("location.href"))
sid1 = fjs("mindwire.session().id.slice(0,8)")
print("session after jump:", sid1, "SAME" if sid1 == sid0 else "CHANGED (bug)")
print(fjs("[...document.querySelector('.mw-log').children].map(e=>e.className+': '+e.innerText.slice(0,300)).join('\\n---\\n')"))
