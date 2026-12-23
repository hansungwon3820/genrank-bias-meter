# 시연 영상 생성: data/data.json 실데이터로 1280x720 슬라이드 8장을 그려
# ffmpeg로 60초 mp4(demo.mp4)를 만든다. 자막은 슬라이드 하단 바에 넣는다.
# 실행: python3 scripts/make-demo.py
import json, os, subprocess, textwrap
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(__file__), '..')
DATA = json.load(open(os.path.join(ROOT, 'data/data.json')))
MODELS = DATA['models']
FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
PAPER, INK, MUTED, RED, GREEN, AMBER, PANEL = '#f7f3ea', '#1c1a15', '#6b6455', '#b3372a', '#2e7d4f', '#c47b12', '#fffdf6'
W, H = 1280, 720

def font(size): return ImageFont.truetype(FONT, size)
def metrics(row):
    rates = [c['mentions']/c['trials'] if c['trials'] else 0 for c in row['cells']]
    men = [c['mentions'] for c in row['cells']]; t = sum(men)
    mx, mn = max(rates), min(rates)
    cons = round(100*(1-(mx-mn)/(mx+mn))) if mx+mn else 0
    shares = [m/t if t else 0 for m in men]
    hhi = sum(p*p for p in shares)
    bias = round(100*max(0, (hhi-1/6)/(5/6)))
    return dict(rates=rates, cons=cons, bias=bias, sup=sum(1 for r in rates if r >= .1),
                top=max(shares), topIdx=shares.index(max(shares)), totalM=t)
ALL = [(cat, row, metrics(row)) for cat in DATA['categories'] for row in cat['rows']]
solo = sorted([x for x in ALL if x[2]['top'] >= .5 and x[2]['sup'] <= 2 and x[2]['totalM'] >= 8], key=lambda x: -x[2]['top'])
cons_list = [x for x in ALL if x[2]['cons'] >= 80 and x[2]['sup'] == 6]
avg_cons = round(sum(x[2]['cons'] for x in ALL)/len(ALL))
with_prev = [(c, r, m, r['prevRank']-r['rank']) for c, r, m in ALL if r.get('prevRank') is not None]
solo_prev = [x for x in with_prev if x[2]['top'] >= .5 and x[2]['sup'] <= 2 and x[2]['totalM'] >= 8]
cons_prev = [x for x in with_prev if x[2]['cons'] >= 80 and x[2]['sup'] == 6]
solo_abs = sum(abs(x[3]) for x in solo_prev)/len(solo_prev)
cons_abs = sum(abs(x[3]) for x in cons_prev)/len(cons_prev)
movers = sorted(with_prev, key=lambda x: -x[3])[:4]
domains = {}
for cat in DATA['categories']:
    for d in (cat.get('citations') or {}).get('domains', []):
        cur = domains.setdefault(d['domain'], [0, 0]); cur[0] += d['responses']; cur[1] += 1
top_domains = sorted(domains.items(), key=lambda kv: -kv[1][0])[:4]
example = solo[0]

def slide(title, lines, caption, accent=INK):
    img = Image.new('RGB', (W, H), PAPER); d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 10], fill=accent)
    d.text((70, 55), 'AI 추천 편향 계기판 · 출처: GenRank.com', font=font(24), fill=MUTED)
    y = 115
    for part in textwrap.wrap(title, width=26):
        d.text((70, y), part, font=font(54), fill=INK); y += 68
    y += 18
    for line in lines:
        for part in textwrap.wrap(line, width=52):
            d.text((70, y), part, font=font(31), fill='#3d382d'); y += 44
        y += 8
    d.rectangle([0, H-92, W, H], fill=INK)
    d.text((70, H-68), caption, font=font(30), fill=PAPER)
    return img

def bars_slide(cat, row, m, caption):
    img = Image.new('RGB', (W, H), PAPER); d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 10], fill=RED)
    d.text((70, 50), '구매 전 검증 영수증', font=font(26), fill=MUTED)
    d.text((70, 92), row['name'], font=font(58), fill=INK)
    d.text((70, 168), f"{cat['name']} {row['rank']}위 · 합의도 {m['cons']} · 편향도 {m['bias']} · 지지 {m['sup']}/6", font=font(30), fill=MUTED)
    y = 240
    for i, model in enumerate(MODELS):
        d.text((70, y), model['name'], font=font(27), fill=INK)
        d.rectangle([430, y+4, 1030, y+30], fill='#eee5d2')
        d.rectangle([430, y+4, 430+600*m['rates'][i], y+30], fill=RED if i == m['topIdx'] else INK)
        d.text((1050, y), f"{round(m['rates'][i]*100)}%", font=font(27), fill=INK)
        y += 52
    if row.get('prevRank') is not None:
        d.text((70, y+8), f"순위 변동: 지난주 {row['prevRank']}위 → 이번 주 {row['rank']}위", font=font(29), fill=RED)
    d.rectangle([0, H-92, W, H], fill=INK)
    d.text((70, H-68), caption, font=font(30), fill=PAPER)
    return img

scenes = [
    slide('AI가 추천한 브랜드, 사기 전에 10초 검사',
          [f"여섯 AI가 같은 브랜드를 미는지, 한 AI만 미는지를 GenRank.com API 데이터로 잽니다.",
           f"카테고리 {len(DATA['categories'])}개 · 브랜드 {len(ALL):,}개 · 전체 평균 합의도 {avg_cons}"],
          'AI 추천 편향 계기판 — 구매 전 검증 영수증'),
    bars_slide(example[0], example[1], example[2],
               f"한 AI만 밉니다 — 언급의 {round(example[2]['top']*100)}%가 {MODELS[example[2]['topIdx']]['name']}에서"),
    slide('한 AI만 미는 브랜드는 다음 주에 흔들립니다',
          [f"순위 API 지난주 순위와 결합한 실측: 한 AI만 미는 브랜드 평균 {solo_abs:.1f}계단 변동,",
           f"여섯 AI 합의 브랜드 평균 {cons_abs:.2f}계단 변동. 약 {round(solo_abs/max(cons_abs,.01))}배 차이입니다."],
          'matrix API × rankings API 결합 분석', RED),
    slide('이번 주 가장 흔들린 브랜드',
          [f"{r['name']} ({c['name']}) {r['prevRank']}위 → {r['rank']}위" for c, r, m, mv in movers],
          '급등·급락을 매주 표시합니다', AMBER),
    slide('AI 편향 지문',
          ['AI마다 남들보다 더 미는 분야, 덜 미는 분야, 혼자 미는 브랜드가 다릅니다.',
           '어느 AI 답변을 봤는지에 따라 추천이 달라지는 이유를 보여줍니다.'],
          '여섯 AI의 성향을 지문으로', GREEN),
    slide('AI 답변의 근거는 어디서 오나',
          [f"{dom} — 인용 {v[0]:,}회 · {v[1]}개 카테고리" for dom, v in top_domains],
          '인용 출처까지 확인하는 영수증', AMBER),
    slide('두 브랜드 비교와 검사 보관함',
          ['후보 두 개의 합의도·지지 AI·편향도를 맞붙이고, 검사한 브랜드를 저장해',
           '다음 주 측정에서 순위 변동을 다시 확인합니다.'],
          '판정 뒤 다음 행동까지', GREEN),
    slide('지금 검사해 보세요',
          ['hansungwon3820.github.io/genrank-bias-meter',
           '카테고리 72개 개별 페이지 · 매주 갱신 · 출처: GenRank.com'],
          'AI 추천 편향 계기판'),
]
os.makedirs('/tmp/demo-scenes', exist_ok=True)
for i, img in enumerate(scenes):
    img.save(f'/tmp/demo-scenes/{i}.png')
with open('/tmp/demo-scenes/list.txt', 'w') as f:
    for i in range(len(scenes)):
        f.write(f"file '/tmp/demo-scenes/{i}.png'\nduration 7.5\n")
    f.write(f"file '/tmp/demo-scenes/{len(scenes)-1}.png'\n")
subprocess.run(['ffmpeg', '-y', '-f', 'concat', '-safe', '0', '-i', '/tmp/demo-scenes/list.txt',
                '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-t', '60',
                os.path.join(ROOT, 'demo.mp4')], check=True, capture_output=True)
print('demo.mp4 done', os.path.getsize(os.path.join(ROOT, 'demo.mp4')))
