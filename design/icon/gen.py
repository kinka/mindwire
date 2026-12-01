# MindWire 图标生成器
#   m：g1 草稿描图（m-raw.svg，像素坐标 1254），横向压缩 sx、整体缩放 s
#   尾线：出锋处顺势接出金线，竖直上行 rise、圆角右转、水平 run，末端实心端子
#   头线 head：'wire' 起笔处中心对称接出金线（向下 drop、左转 hrun）；'dot' 只放端子，与笔端隔 hgap 倍半径；None 不要
# 依赖 rsvg-convert（brew install librsvg）
# 用法：uv run --with pillow python gen.py          → 定稿：mindwire-icon(-light).svg、favicon.svg（随浏览器深浅色切换）、png/、favicon.ico、包里的 assets/
#       python3 gen.py '{"名字": {参数...}}'         → 试稿：名字.svg + 名字.png(512)
import re, sys, json, subprocess

raw = open('m-raw.svg').read()
G = re.sub(r'fill="#000000"', '', re.search(r'(<g[^>]*>.*</g>)', raw, re.S).group(1))
BX0, BY0, BX1, BY1 = 142, 515, 982, 769
TIP = (982, 633)    # 出锋端点（像素）
HEAD = (147, 719)   # 起笔端点（像素）


def svg(sx=0.62, s=1.25, wire=12, dot=19, rise=200, run=58, r=34, lean=26, head=None, drop=None, hrun=None, hgap=1.2,
        bg='#08112A', ink='#FBF0DF', gold='#E2B877', tile=True, dx=0, dy=0, crop=None, pid=''):
    """crop=留白：viewBox 裁到标记本身（不画底板，内联用）；pid：id 前缀，内联进别人页面时避免撞 id"""
    a, b = s * sx, s
    drop = rise if drop is None else drop
    hrun = run if hrun is None else hrun
    tx, ty = TIP[0] * a, TIP[1] * b
    hx, hy = HEAD[0] * a, HEAD[1] * b
    xv, yb = tx + lean, ty - rise
    paths = [(tx - 10, ty + 14, tx + 12.6, ty - 17, xv, ty - 40, xv, ty - 80, xv, yb + r, xv, yb, xv + r, yb, xv + run, yb)]
    dots = [(xv + run + dot * 0.6, yb)]
    x0, y0, x1, y1 = BX0 * a, min(BY0 * b, yb - dot), xv + run + dot * 1.6, BY1 * b
    if head == 'wire':
        xh, yh = hx - lean, hy + drop
        paths.append((hx + 10, hy - 14, hx - 12.6, hy + 17, xh, hy + 40, xh, hy + 80, xh, yh - r, xh, yh, xh - r, yh, xh - hrun, yh))
        dots.append((xh - hrun - dot * 0.6, yh))
        x0, y1 = min(x0, xh - hrun - dot * 1.6), max(y1, yh + dot)
    elif head == 'dot':
        # 金点放在起笔笔势的延长线上，与笔端留一道缝（hgap × 点半径），“将触未触”
        k = dot * (1 + hgap)
        dots.append((hx - 0.55 * k, hy + 0.83 * k))
        x0, y1 = min(x0, dots[-1][0] - dot), max(y1, dots[-1][1] + dot)
    ox = (1024 - (x1 - x0)) / 2 - x0 + dx
    oy = (1024 - (y1 - y0)) / 2 - y0 + dy

    def d(p):
        q = [(p[i] + ox, p[i + 1] + oy) for i in range(0, len(p), 2)]
        f = lambda t: f'{t[0]:.1f},{t[1]:.1f}'
        return (f'M{f(q[0])} C{f(q[1])} {f(q[2])} {f(q[3])} L{f(q[4])} Q{f(q[5])} {f(q[6])} L{f(q[7])}')

    grad = lambda gid, p0, p1: (f'<linearGradient id="{gid}" gradientUnits="userSpaceOnUse" x1="{p0[0]*10}" y1="{(1254-p0[1])*10}" '
                                f'x2="{p1[0]*10}" y2="{(1254-p1[1])*10}"><stop offset="0" stop-color="{ink}"/><stop offset="1" stop-color="{gold}"/></linearGradient>')
    defs = (grad('g', (885, 712), (972, 622)) + grad('h', (190, 655), (150, 716)) +
            '<clipPath id="c" clipPathUnits="userSpaceOnUse"><rect x="862" y="560" width="200" height="260"/></clipPath>'
            '<clipPath id="ch" clipPathUnits="userSpaceOnUse"><rect x="120" y="640" width="72" height="130"/></clipPath>')
    over = f'<g fill="url(#g)" clip-path="url(#c)">{G}</g>' + (f'<g fill="url(#h)" clip-path="url(#ch)">{G}</g>' if head == 'wire' else '')
    rect = f'<rect width="1024" height="1024" rx="228" fill="{bg}"/>' if tile and crop is None else ''
    body = ''.join(f'<path d="{d(p)}" fill="none" stroke="{gold}" stroke-width="{wire}" stroke-linecap="round" stroke-linejoin="round"/>\n' for p in paths)
    body += ''.join(f'<circle cx="{cx+ox:.1f}" cy="{cy+oy:.1f}" r="{dot}" fill="{gold}"/>\n' for cx, cy in dots)
    vb = '0 0 1024 1024' if crop is None else f'{x0+ox-crop:.0f} {y0+oy-crop:.0f} {x1-x0+2*crop:.0f} {y1-y0+2*crop:.0f}'
    out = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}">\n<defs>{defs}</defs>\n{rect}\n'
           f'<g transform="matrix({a},0,0,{b},{ox:.1f},{oy:.1f})"><g fill="{ink}">{G}</g>{over}</g>\n{body}</svg>\n')
    return re.sub(r'(id="|url\(#)(\w+)', rf'\1{pid}\2', out) if pid else out


def mark(path):
    """面板、悬浮按钮内联用的标记（TS 模块）：m 跟随 currentColor，金线固定中金色，两种底色上都看得清"""
    s = svg(**FINAL, ink='currentColor', gold='#C9973F', crop=12, pid='mwmark-')
    s = re.sub(r'\s*\n\s*', ' ', s).replace('<svg ', '<svg aria-hidden="true" focusable="false" ').strip()
    open(path, 'w').write('// MindWire 标记（由 design/icon/gen.py 生成，勿手改）：m 跟随 currentColor\n'
                          f'export const MARK_SVG = {json.dumps(s, ensure_ascii=False)};\n')


FINAL = dict(head='dot', hgap=1.0)   # 定稿 dot-b
LIGHT = dict(FINAL, bg='#F6F1E7', ink='#141B2D', gold='#B98A3E')
FAV = dict(s=1.45)                    # favicon：标记放大、少留白，16px 也看得清


def favicon():
    """标签页图标：跟随浏览器配色——浅色界面用深色底，深色界面换米白底，始终与标签栏有反差"""
    inner = lambda s: s[s.index('>') + 1:s.rindex('</svg>')]
    dark = inner(svg(**FINAL, **FAV))
    light = re.sub(r'(id="|url\(#)(\w+)', r'\1L\2', inner(svg(**LIGHT, **FAV)))
    css = '.l{display:none}@media (prefers-color-scheme:dark){.d{display:none}.l{display:inline}}'
    out = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><style>{css}</style>'
           f'<g class="d">{dark}</g><g class="l">{light}</g></svg>')
    open('favicon.svg', 'w').write(re.sub(r'\s*\n\s*', ' ', out).strip() + '\n')
    for name, kw in (('favicon-preview-dark-ui', LIGHT), ('favicon-preview-light-ui', FINAL)):
        open(f'/tmp/{name}.svg', 'w').write(svg(**kw, **FAV))


def final():
    """不带参数运行：生成定稿 SVG、各尺寸 PNG、favicon.ico，并更新包里的图标"""
    import os, shutil
    os.makedirs('png', exist_ok=True)
    for name, kw in (('mindwire-icon', FINAL), ('mindwire-icon-light', LIGHT)):
        open(name + '.svg', 'w').write(re.sub(r'\s*\n\s*', ' ', svg(**kw)).strip() + '\n')
    for z in (16, 32, 48, 180, 192, 512, 1024):
        subprocess.run(['rsvg-convert', '-w', str(z), '-h', str(z), 'mindwire-icon.svg', '-o', f'png/mindwire-icon-{z}.png'], check=True)
    subprocess.run(['rsvg-convert', '-w', '512', '-h', '512', 'mindwire-icon-light.svg', '-o', 'png/mindwire-icon-light-512.png'], check=True)
    favicon()
    # favicon.ico（不认配色，用放大标记的深色底）需要 Pillow：uv run --with pillow python gen.py
    try:
        from PIL import Image
        open('/tmp/mw-fav.svg', 'w').write(svg(**FINAL, **FAV))
        subprocess.run(['rsvg-convert', '-w', '48', '-h', '48', '/tmp/mw-fav.svg', '-o', '/tmp/mw-fav-48.png'], check=True)
        Image.open('/tmp/mw-fav-48.png').save('favicon.ico', sizes=[(16, 16), (32, 32), (48, 48)])
    except ImportError:
        print('没有 Pillow，跳过 favicon.ico')
    assets = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../packages/mindwire/assets')
    os.makedirs(assets, exist_ok=True)
    shutil.copy('favicon.svg', os.path.join(assets, 'icon.svg'))
    mark(os.path.join(assets, '../src/core/brand.ts'))
    shutil.copy('png/mindwire-icon-180.png', os.path.join(assets, 'icon-180.png'))
    print('ok')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        final()
        sys.exit()
    for name, kw in json.loads(sys.argv[1]).items():
        open(name + '.svg', 'w').write(svg(**kw))
        subprocess.run(['rsvg-convert', '-w', '512', '-h', '512', name + '.svg', '-o', name + '.png'], check=True)
        print(name)
