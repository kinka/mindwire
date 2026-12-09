"""m ↔ w 翻转动图：mindwire-icon.svg 的字形绕中心转半圈，m 倒过来就是 w（Mind ↔ Wire）。
依赖 rsvg-convert、ffmpeg。用法：python3 design/icon/flip.py
  → mindwire-flip.gif（带 MindWire 字样，发帖用）
  → mindwire-flip-light.gif / mindwire-flip-dark.gif（只有图标，README 按 GitHub 主题二选一）
"""
import math, os, re, subprocess, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, 'mindwire-icon.svg')).read()
inner = src[src.index('>') + 1: src.rindex('</svg>')]
defs = re.search(r'<defs>.*?</defs>', inner, re.S).group(0)
body = inner.replace(defs, '')
tile = re.search(r'<rect width="1024"[^>]*/>', body).group(0)
glyph = body.replace(tile, '')

FPS, W, H = 30, 480, 600
ON, OFF = '#E2B877', '#9aa3b5'

def mix(a, b, t):
    a = [int(a[i:i + 2], 16) for i in (1, 3, 5)]; b = [int(b[i:i + 2], 16) for i in (1, 3, 5)]
    return '#' + ''.join('%02x' % round(x + (y - x) * t) for x, y in zip(a, b))

def flip(a, b):
    out = []
    n = round(0.16 * FPS)
    out += [a - (b - a) * 0.10 * math.sin(math.pi * i / n) for i in range(n)]  # 蓄力：先往反方向扭一下
    out += [a + (b - a) * (1 - math.exp(-4.5 * i / FPS) * math.cos(8 * i / FPS)) for i in range(FPS)]  # 阻尼弹簧：转过头再晃回来
    return out

hold = round(1.0 * FPS)
frames = [0] * hold + flip(0, 1) + [1] * hold + flip(1, 0)

def render(name, w_, h_, bg, size, text):
    with tempfile.TemporaryDirectory() as tmp:
        for k, p in enumerate(frames):
            w = min(1, max(0, (1 - math.cos(p * math.pi)) / 2))  # 0 = m（Mind 亮），1 = w（Wire 亮）
            label = (f'<text x="{w_ / 2}" y="530" text-anchor="middle" font-family="Avenir Next, Helvetica Neue, sans-serif" font-size="56" font-weight="600" letter-spacing="1">'
                     f'<tspan fill="{mix(ON, OFF, w)}">Mind</tspan><tspan fill="{mix(OFF, ON, w)}">Wire</tspan></text>') if text else ''
            pad = (w_ - size) / 2
            svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{w_}" height="{h_}" viewBox="0 0 {w_} {h_}">
<rect width="{w_}" height="{h_}" fill="{bg}"/>
<g transform="translate({pad},{30 if text else pad}) scale({size / 1024})">{defs}{tile}<g transform="rotate({p * 180:.3f} 512 512)">{glyph}</g></g>{label}
</svg>'''
            open(f'{tmp}/x.svg', 'w').write(svg)
            subprocess.run(['rsvg-convert', f'{tmp}/x.svg', '-o', f'{tmp}/{k:03d}.png'], check=True)
        out = os.path.join(HERE, name)
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-framerate', str(FPS), '-i', f'{tmp}/%03d.png',
                        '-vf', 'split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none', '-loop', '0', out], check=True)
        print(out, len(frames), 'frames')

render('mindwire-flip.gif', W, H, '#0E1729', 400, True)
render('mindwire-flip-light.gif', 240, 240, '#ffffff', 216, False)  # GitHub 浅色主题背景
render('mindwire-flip-dark.gif', 240, 240, '#0d1117', 216, False)   # GitHub 深色主题背景
