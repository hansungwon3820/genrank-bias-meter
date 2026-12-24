# 시연 영상 생성 v3: data/data.json 실데이터로 1920x1080 슬라이드를 그려
# ffmpeg(xfade 전환 + 느린 줌인 + 막대 성장 애니메이션)로 약 59초 mp4(demo.mp4)를 만든다.
# 라운드22 새 분석(킹메이커: 한 AI를 빼면 바뀌는 1위, 합의도 0의 함정·절사 합의도) 장면 포함.
# 첫 장면 4초 훅, 마지막 장면 배포 URL CTA, 자막은 하단 바에 굽고 demo.srt도 함께 쓴다.
# 실행: python3 scripts/make-demo.py   (업로드는 하지 않는다)
import json, os, subprocess, shutil
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(__file__), '..')
DATA = json.load(open(os.path.join(ROOT, 'data/data.json')))
MODELS = DATA['models']
REG = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
BOLD = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
PAPER, INK, MUTED, RED, GREEN, AMBER, PANEL = '#f7f3ea', '#1c1a15', '#6b6455', '#b3372a', '#2e7d4f', '#8a5608', '#fffdf6'
SOFT, TRACK, BODY = '#f1ead9', '#eee5d2', '#3d382d'
W, H, FPS, XFADE = 1920, 1080, 30, 0.5
URL = 'hansungwon3820.github.io/genrank-bias-meter'

def font(size, bold=False):
    return ImageFont.truetype(BOLD if bold else REG, size, index=1)  # KR face

def metrics(row):
    rates = [c['mentions']/c['trials'] if c['trials'] else 0 for c in row['cells']]
    men = [c['mentions'] for c in row['cells']]; t = sum(men)
    mx, mn = max(rates), min(rates)
    cons = round(100*(1-(mx-mn)/(mx+mn))) if mx+mn else 0
    shares = [m/t if t else 0 for m in men]
    hhi = sum(p*p for p in shares)
    bias = round(100*max(0, (hhi-1/6)/(5/6)))
    sup = sum(1 for r in rates if r >= .1); mean = sum(rates)/6
    topIdx = shares.index(max(shares)); rest = [r for i, r in enumerate(rates) if i != topIdx]
    frag = round(100*max(0, (mean-sum(rest)/5)/mean)) if mean else 0
    robust = int(.4*cons+.3*(sup/6*100)+.2*(100-bias)+.1*(100-frag)+0.5)  # JS Math.round와 동일하게
    tr = sorted(rates)[1:-1]  # 절사 합의도: 최고·최저 언급률을 뺀 네 AI로 재계산
    tcons = round(100*(1-(max(tr)-min(tr))/(max(tr)+min(tr)))) if max(tr)+min(tr) else 0
    return dict(rates=rates, cons=cons, tcons=tcons, bias=bias, sup=sup,
                top=max(shares), topIdx=topIdx, totalM=t, adj=mean*robust/100, robust=robust)

ALL = [(cat, row, metrics(row)) for cat in DATA['categories'] for row in cat['rows']]
solo = sorted([x for x in ALL if x[2]['top'] >= .5 and x[2]['sup'] <= 2 and x[2]['totalM'] >= 8],
              key=lambda x: -x[2]['top'])
avg_cons = round(sum(x[2]['cons'] for x in ALL)/len(ALL))
with_prev = [(c, r, m, r['prevRank']-r['rank']) for c, r, m in ALL if r.get('prevRank') is not None]
solo_prev = [x for x in with_prev if x[2]['top'] >= .5 and x[2]['sup'] <= 2 and x[2]['totalM'] >= 8]
cons_prev = [x for x in with_prev if x[2]['cons'] >= 80 and x[2]['sup'] == 6]
solo_abs = sum(abs(x[3]) for x in solo_prev)/len(solo_prev)
cons_abs = sum(abs(x[3]) for x in cons_prev)/len(cons_prev)
domains = {}
for cat in DATA['categories']:
    for d in (cat.get('citations') or {}).get('domains', []):
        cur = domains.setdefault(d['domain'], [0, 0]); cur[0] += d['responses']; cur[1] += 1
top_domains = sorted(domains.items(), key=lambda kv: -kv[1][0])[:4]
# 예시는 언급량이 많고 실제로 순위가 흔들린 solo 브랜드 (없으면 최상위 solo)
_moved=[x for x in solo if x[1].get('prevRank') is not None
        and abs(x[1]['prevRank']-x[1]['rank'])>=2 and max(x[2]['rates'])>=.2]
example = max(_moved, key=lambda x: x[2]['top']) if _moved else solo[0]
adj_rank = {}
for cat in DATA['categories']:
    items = sorted([x for x in ALL if x[0] is cat], key=lambda x: -x[2]['adj'])
    for i, x in enumerate(items, 1): adj_rank[id(x[1])] = i
top1_changed = sum(1 for cat in DATA['categories']
                   if min((x for x in ALL if x[0] is cat), key=lambda x: adj_rank[id(x[1])])[1]['rank'] != 1)
gap5 = sum(1 for c, r, m in ALL if abs(adj_rank[id(r)] - r['rank']) >= 5)
NCAT, NBRAND = len(DATA['categories']), len(ALL)
# 킹메이커: AI 하나를 패널에서 빼고 평균 언급률로 다시 줄 세웠을 때 바뀌는 카테고리 1위 수
def _avg_rate(row, excl=None):
    rates = [c['mentions']/c['trials'] if c['trials'] else 0
             for i, c in enumerate(row['cells']) if i != excl]
    return sum(rates)/len(rates)
king = []
for excl in range(len(MODELS)):
    changed = lower = 0
    for cat in DATA['categories']:
        full = max(cat['rows'], key=lambda r: _avg_rate(r))
        without = max(cat['rows'], key=lambda r: _avg_rate(r, excl))
        if full is not without:
            changed += 1
            cell = lambda r: r['cells'][excl]['mentions']/r['cells'][excl]['trials'] if r['cells'][excl]['trials'] else 0
            lower += cell(without) < cell(full)
    king.append((changed, lower))
king_idx = max(range(len(MODELS)), key=lambda i: king[i][0])
king_name, (king_changed, king_lower) = MODELS[king_idx]['name'], king[king_idx]
# 합의도 0의 함정: 최저 언급률이 0이면 합의도는 무조건 0 (한 곳의 침묵)
zero = [x for x in ALL if x[2]['cons'] == 0]
zero_sup4 = sum(1 for x in zero if x[2]['sup'] >= 4)
zero_tcons = sum(x[2]['tcons'] for x in zero)/len(zero) if zero else 0

# 버팀 점수 5분위 사후 검증 (라운드108): 하위/상위 평균 순위 변동
_rsorted = sorted(with_prev, key=lambda x: x[2].get('robust', 0))
def _quintile(q):
    g = _rsorted[int(q*len(_rsorted)/5):int((q+1)*len(_rsorted)/5)]
    return sum(abs(x[3]) for x in g)/len(g)
robust_q1, robust_q5 = _quintile(0), _quintile(4)


# 설계 층화 (라운드143): 질문 적은/많은 카테고리의 평균 지지 AI
def _strata_support(lo, hi):
    items = [x for x in ALL if lo <= x[0]['questions'] <= hi]
    cats = sum(1 for c in DATA['categories'] if lo <= c['questions'] <= hi)
    return cats, sum(x[2]['sup'] for x in items)/len(items)
strata_few_cats, strata_few_sup = _strata_support(0, 8)
strata_many_cats, strata_many_sup = _strata_support(24, 10**9)

# ---------- 그리기 공통 ----------
def base(idx, total, accent, caption, dark=False):
    img = Image.new('RGB', (W, H), INK if dark else PAPER)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 14], fill=accent)
    # 상단 진행 바 (장면 위치)
    d.rectangle([0, 14, W*(idx+1)/total, 22], fill=accent)
    if not dark:
        d.text((110, 64), 'AI 추천 편향 계기판 · 출처: GenRank.com', font=font(34), fill=MUTED)
        d.text((W-110, 64), f'{idx+1} / {total}', font=font(34), fill=MUTED, anchor='ra')
    # 자막 바
    d.rectangle([0, H-128, W, H], fill=INK if not dark else '#000000')
    d.rectangle([0, H-128, 14, H], fill=accent)
    d.text((110, H-64), caption, font=font(42, True), fill=PAPER, anchor='lm')
    return img, d

def check(d, text, f, x=110):
    w = d.textlength(text, font=f)
    if x + w > W - 60:
        print(f'  ! 가로 넘침 가능: {text!r} {int(x+w)}px')

def slide(idx, total, title_lines, body, caption, accent=INK, stat=None):
    """title_lines: [(text, color)], body: [str], stat: (big, label, color) 오른쪽 큰 숫자"""
    img, d = base(idx, total, accent, caption)
    y = 170
    for text, color in title_lines:
        f = font(76, True); check(d, text, f)
        d.text((110, y), text, font=f, fill=color); y += 100
    y += 34
    for line in body:
        if not line:
            y += 26; continue
        f = font(44); check(d, line, f)
        d.text((110, y), line, font=f, fill=BODY); y += 66
    if stat:
        big, label, color = stat
        d.rounded_rectangle([W-620, 300, W-110, 640], radius=24, fill=PANEL, outline='#ddd3bd', width=3)
        d.rectangle([W-620, 300, W-110, 316], fill=color)
        _bs = 150
        while _bs > 60 and d.textlength(big, font=font(_bs, True)) > 460:
            _bs -= 10
        d.text(((W-620+W-110)/2, 470), big, font=font(_bs, True), fill=color, anchor='mm')
        d.text(((W-620+W-110)/2, 585), label, font=font(38), fill=MUTED, anchor='mm')
    return img

def hook(idx, total):
    img, d = base(idx, total, RED, '순위표가 아닙니다 — AI 추천의 반품 가능성 검사', dark=True)
    d.text((110, 150), '사기 전에 10초 검사', font=font(40, True), fill='#e8c87a')
    d.text((110, 250), 'AI가 1위로 추천한 브랜드,', font=font(96, True), fill=PAPER)
    d.text((110, 380), '진짜 1위일까요?', font=font(120, True), fill='#e07a6b')
    d.text((110, 580), f'여섯 AI가 같은 브랜드를 미는지, 한 AI만 미는지를 잽니다.',
           font=font(46), fill='#d8d0bc')
    chips = [f'카테고리 {NCAT}개', f'브랜드 {NBRAND:,}개', f'전체 평균 합의도 {avg_cons}']
    x = 110
    for c in chips:
        f = font(40, True); w = d.textlength(c, font=f) + 56
        d.rounded_rectangle([x, 680, x+w, 764], radius=42, outline='#e8c87a', width=3)
        d.text((x+w/2, 722), c, font=f, fill=PAPER, anchor='mm'); x += w + 28
    return img

def bars_frame(idx, total, t):
    """t: 0..1 막대 성장 진행도 (ease-out)"""
    cat, row, m = example
    caption = f"한 AI만 밉니다 — 언급의 {round(m['top']*100)}%가 {MODELS[m['topIdx']]['name']}에서"
    img, d = base(idx, total, RED, caption)
    d.text((110, 150), row['name'], font=font(84, True), fill=INK)
    d.text((110, 262), f"{cat['name']} {row['rank']}위 · 합의도 {m['cons']} · 편향도 {m['bias']} · 지지 {m['sup']}/6",
           font=font(42), fill=MUTED)
    ease = 1 - (1-t)**3
    y = 380
    for i, model in enumerate(MODELS):
        hot = i == m['topIdx']
        d.text((110, y), model['name'], font=font(40, hot), fill=RED if hot else INK)
        d.rounded_rectangle([640, y+6, 1560, y+46], radius=20, fill=TRACK)
        bw = 920 * m['rates'][i] * ease
        if bw > 44:
            d.rounded_rectangle([640, y+6, 640+bw, y+46], radius=min(20, bw/2), fill=RED if hot else INK)
        d.text((1600, y), f"{round(m['rates'][i]*100*ease)}%", font=font(40, hot),
               fill=RED if hot else INK)
        y += 78
    if row.get('prevRank') is not None and t >= 1:
        d.rounded_rectangle([110, y+6, 1100, y+84], radius=16, fill='#f6e3df')
        d.text((140, y+45), f"순위 변동: 지난주 {row['prevRank']}위 → 이번 주 {row['rank']}위",
               font=font(40, True), fill=RED, anchor='lm')
    return img

def cta(idx, total):
    img, d = base(idx, total, GREEN, 'GenRank가 재고, 계기판이 감사합니다 — 지금 검사', dark=True)
    d.text((W/2, 240), '지금 검사해 보세요', font=font(104, True), fill=PAPER, anchor='mm')
    d.text((W/2, 380), '브랜드 이름만 넣으면 구매 전 검증 영수증이 나옵니다',
           font=font(46), fill='#d8d0bc', anchor='mm')
    f = font(58, True); w = d.textlength(URL, font=f) + 110
    d.rounded_rectangle([(W-w)/2, 500, (W+w)/2, 640], radius=70, fill='#e8c87a')
    d.text((W/2, 572), URL, font=f, fill=INK, anchor='mm')
    d.text((W/2, 740), f'카테고리 {NCAT}개 개별 페이지 · 매주 갱신 · 출처: GenRank.com',
           font=font(42), fill='#d8d0bc', anchor='mm')
    return img

# ---------- 장면 구성 (길이 초) ----------
ratio = round(solo_abs/max(cons_abs, .01))
SCENES = [
    ('hook', 4.0, '순위표가 아닙니다 — AI 추천의 반품 가능성 검사'),
    ('paste', 6.5, '결제 직전·답변 받았을 때·후보 좁힐 때, 10초 검사'),
    ('bars', 8.0, f"한 AI만 밉니다 — 언급의 {round(example[2]['top']*100)}%가 {MODELS[example[2]['topIdx']]['name']}에서"),
    ('shake', 7.0, 'matrix API × rankings API 결합 분석'),
    ('king', 7.0, f'킹메이커 검사 — {king_name}를 빼면 1위 {king_changed}/{NCAT} 변경'),
    ('zero', 7.0, f'합의도 0의 함정 — {len(zero)}개, 절사 합의도로 침묵 분리'),
    ('family', 6.5, '독립 목소리 검사 · AI 제외 시뮬레이터'),
    ('adj', 6.5, '순위표 맨 위가 가장 고르게 미는 이름은 아닙니다'),
    ('cite', 5.5, '인용 출처까지 확인하는 영수증'),
    ('tie', 6.0, '이웃 순위 93%는 통계적 동률'),
    ('explorer', 6.5, '전체 1,440개 탐색기 · 계산 과정 그대로 재현'),
    ('robust', 6.5, f'버팀 점수 검증 — 하위 {robust_q1:.2f}계단 대 상위 {robust_q5:.2f}계단'),
    ('design', 6.5, '설계 층화 — 카테고리는 두 종류, 결론은 두 층 모두 유지'),
    ('cta', 5.5, 'GenRank가 재고, 계기판이 감사합니다 — 지금 검사'),
]
TOTAL = len(SCENES)

def render(i):
    kind = SCENES[i][0]
    if kind == 'hook': return hook(i, TOTAL)
    if kind == 'cta': return cta(i, TOTAL)
    if kind == 'paste':
        return slide(i, TOTAL,
                     [('브랜드 이름 하나,', INK), ('첫 화면에서 10초 검사', GREEN)],
                     ['가입·결제 없이 입력하면 구매 전 검증 영수증이 나옵니다.',
                      '맨 위에는 언급 수준(얼마나 자주 추천되나)과',
                      '합의 수준(얼마나 고르게 미나)을 두 축으로 나눠 찍고,',
                      '가장 큰 위험 이유 하나와 다음 행동을 함께 보여줍니다.',
                      '받은 AI 답변을 통째로 붙여넣는 검사도 있습니다.'],
                     SCENES[i][2], GREEN, stat=('1,440개', '찾을 수 있는 브랜드', GREEN))
    if kind == 'shake':
        return slide(i, TOTAL,
                     [('한 AI만 미는 브랜드는', INK), ('다음 주에 흔들립니다', RED)],
                     [f'순위 API 지난주 순위와 결합한 실측입니다.', '',
                      f'한 AI만 미는 브랜드: 평균 {solo_abs:.1f}계단 변동',
                      f'여섯 AI 합의 브랜드: 평균 {cons_abs:.2f}계단 변동'],
                     SCENES[i][2], RED, stat=(f'약 {ratio}배', '순위 흔들림 차이', RED))
    if kind == 'king':
        return slide(i, TOTAL,
                     [('빼면 1위가 바뀌는 AI,', INK), ('킹메이커는 따로 있습니다', RED)],
                     [f'{king_name}를 빼고 평균 언급률로',
                      f'다시 줄 세우면 카테고리 {NCAT}개 중',
                      f'{king_changed}곳의 1위가 바뀝니다. 새 1위',
                      f'{king_lower}/{king_changed}곳은 그 AI가 외면하던 이름이라,',
                      '세게 미는 AI와 순위판을 흔드는',
                      'AI는 다릅니다.'],
                     SCENES[i][2], RED,
                     stat=(f'{king_changed}/{NCAT}', f'{king_name} 제외 시 1위 변경', RED))
    if kind == 'zero':
        return slide(i, TOTAL,
                     [('합의도 0, 완전 불일치가', INK), ('아닐 수 있습니다', AMBER)],
                     [f'합의도 0인 브랜드 {len(zero)}개, 전부 한 곳',
                      '이상의 침묵(언급 0회)이 만든 0입니다.',
                      f'그중 {zero_sup4}개는 지지 AI가 4곳 이상이고,',
                      f'절사 합의도 평균은 {zero_tcons:.1f}입니다.',
                      '최고·최저를 뺀 절사 합의도를 함께',
                      '찍어 침묵과 불일치를 가릅니다.'],
                     SCENES[i][2], AMBER,
                     stat=(f'{len(zero)}개', f'합의도 0 ({round(len(zero)/NBRAND*100)}%)', AMBER))
    if kind == 'family':
        return slide(i, TOTAL,
                     [('여섯 AI 합의, 사실은', INK), ('네 가족일 수 있습니다', GREEN)],
                     ['Google과 Naver가 각각 두 화면을 차지합니다.',
                      '같은 가족을 접은 가족 지지와 실효 AI 수를',
                      '영수증에 따로 찍고, 믿지 않는 AI를 끄는',
                      '제외 시뮬레이터로 판정이 버티는지도 봅니다.'],
                     SCENES[i][2], GREEN, stat=('6 → 4', 'AI 화면 → 가족 수', GREEN))
    if kind == 'adj':
        return slide(i, TOTAL,
                     [('합의로 다시 줄 세우면', INK), ('1위가 바뀝니다', RED)],
                     ['평균 언급률에 버팀 점수를 곱한 합의 보정 순위로',
                      '다시 세우면, 공식 1위가 밀려나는 카테고리가',
                      f'{top1_changed}곳입니다. 브랜드 {gap5}개는 공식 순위와',
                      '5계단 이상 벌어집니다.'],
                     SCENES[i][2], RED,
                     stat=(f'{top1_changed}/{NCAT}', f'1위 교체 ({round(top1_changed/NCAT*100)}%)', RED))
    if kind == 'cite':
        return slide(i, TOTAL, [('AI 답변의 근거는 어디서 오나', INK)],
                     [f'{dom} — 인용 {v[0]:,}회 · {v[1]}개 카테고리' for dom, v in top_domains]
                     + ['', '출처가 한곳에 몰린 브랜드도 표시합니다.'],
                     SCENES[i][2], AMBER)
    if kind == 'tie':
        return slide(i, TOTAL,
                     [('1위와 2위, 대부분은', INK), ('통계적 동률', GREEN)],
                     ['이웃 순위 1,368쌍 중 1,272쌍은 언급률 차이가',
                      '측정 오차 안이라 구분되지 않습니다.',
                      '영수증에 동률 그룹을 함께 찍어 순위 한 칸을',
                      '실력 차이로 읽지 않게 합니다.'],
                     SCENES[i][2], GREEN, stat=('93%', '이웃 순위 동률 비율', GREEN))
    if kind == 'explorer':
        return slide(i, TOTAL,
                     [('전체 브랜드를 조건으로 좁히고,', INK), ('계산은 그대로 재현합니다', GREEN)],
                     ['탐색기에서 분야·판정·지지 AI로 걸러',
                      '버팀 점수·합의도 순으로 후보를 좁힙니다.',
                      '영수증과 브랜드 페이지에는 원본 mentions/trials를',
                      '공식에 대입한 계산 과정이 그대로 있어,',
                      '숫자를 계산기로 다시 확인할 수 있습니다.'],
                     SCENES[i][2], GREEN, stat=('1,440개', '탐색·재현 가능한 브랜드', GREEN))
    if kind == 'robust':
        return slide(i, TOTAL,
                     [('버팀 점수가 높을수록', INK), ('순위가 덜 흔들렸습니다', GREEN)],
                     ['지난주 순위가 있는 브랜드를 버팀 점수',
                      '5분위로 나눈 사후 검증입니다.', '',
                      f'하위 20%: 평균 {robust_q1:.2f}계단 변동',
                      f'상위 20%: 평균 {robust_q5:.2f}계단 변동'],
                     SCENES[i][2], GREEN,
                     stat=(f'{robust_q1/max(robust_q5,.01):.1f}배', '하위 대 상위 흔들림', GREEN))

    if kind == 'design':
        return slide(i, TOTAL,
                     [('카테고리는 두 종류입니다', INK), ('설계 차이를 분리합니다', GREEN)],
                     [f'질문 8개 이하 {strata_few_cats}곳은 평균 지지 AI {strata_few_sup:.2f}곳,',
                      f'질문 24개 이상 {strata_many_cats}곳은 {strata_many_sup:.2f}곳입니다.',
                      '전체 평균만 보면 설계 차이가 브랜드 차이로 보입니다.',
                      '흔들림 결론은 두 층 모두에서 유지되는지',
                      '따로 검증했습니다.'],
                     SCENES[i][2], GREEN,
                     stat=(f'{strata_few_sup:.2f} 대 {strata_many_sup:.2f}', '층별 평균 지지 AI', GREEN))
    raise ValueError(i)

# ---------- 렌더 + ffmpeg ----------
TMP = '/tmp/demo-scenes-v3'
shutil.rmtree(TMP, ignore_errors=True); os.makedirs(TMP)
inputs, filters = [], []
for i, (kind, dur, _cap) in enumerate(SCENES):
    if kind == 'bars':
        n = 45  # 1.5초 성장 후 정지 프레임 유지
        for k in range(n):
            bars_frame(i, TOTAL, k/(n-1)).save(f'{TMP}/bars-{k:03d}.png')
        inputs += ['-framerate', str(FPS), '-i', f'{TMP}/bars-%03d.png']
        filters.append(f'[{i}:v]tpad=stop_mode=clone:stop_duration={dur},trim=duration={dur},'
                       f'setpts=PTS-STARTPTS,fps={FPS},format=yuv420p[v{i}]')
    else:
        render(i).save(f'{TMP}/scene-{i}.png')
        inputs += ['-loop', '1', '-t', str(dur), '-i', f'{TMP}/scene-{i}.png']
        frames = int(dur*FPS)
        # 살짝 확대해 둔 뒤 느린 줌인 (정지 슬라이드 느낌 제거)
        filters.append(f'[{i}:v]scale=2112:1188,zoompan=z=\'min(1+0.0006*on,1.06)\':'
                       f'x=\'iw/2-(iw/zoom/2)\':y=\'ih/2-(ih/zoom/2)\':d={frames}:s={W}x{H}:fps={FPS},'
                       f'trim=duration={dur},setpts=PTS-STARTPTS,format=yuv420p[v{i}]')

# xfade 체인
offset, prev = 0.0, 'v0'
starts = [0.0]
for i in range(1, TOTAL):
    offset += SCENES[i-1][1] - XFADE
    starts.append(offset)
    out = 'vout' if i == TOTAL-1 else f'x{i}'
    filters.append(f'[{prev}][v{i}]xfade=transition=fade:duration={XFADE}:offset={offset:.2f}[{out}]')
    prev = out
total_dur = starts[-1] + SCENES[-1][1]

out_mp4 = os.path.join(ROOT, 'demo.mp4')
cmd = (['ffmpeg', '-y'] + inputs +
       ['-f', 'lavfi', '-t', f'{total_dur:.2f}', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
        '-filter_complex', ';'.join(filters),
        '-map', '[vout]', '-map', f'{TOTAL}:a',
        '-c:v', 'libx264', '-preset', 'superfast', '-crf', '23', '-r', str(FPS),
        '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', '-t', f'{total_dur:.2f}', out_mp4])
print('ffmpeg 실행 중… 목표 길이', round(total_dur, 1), '초')
r = subprocess.run(cmd, capture_output=True, text=True)
if r.returncode:
    print(r.stderr[-3000:]); raise SystemExit('ffmpeg 실패')

def srt_time(s):
    ms = int(round(s*1000)); h, ms = divmod(ms, 3600000); m, ms = divmod(ms, 60000); sec, ms = divmod(ms, 1000)
    return f'{h:02d}:{m:02d}:{sec:02d},{ms:03d}'

with open(os.path.join(ROOT, 'demo.srt'), 'w', encoding='utf-8') as f:
    for i, (_k, dur, cap) in enumerate(SCENES):
        f.write(f'{i+1}\n{srt_time(starts[i])} --> {srt_time(starts[i]+dur-XFADE)}\n{cap}\n\n')
print('demo.mp4 done', os.path.getsize(out_mp4), 'bytes · demo.srt 함께 생성')
