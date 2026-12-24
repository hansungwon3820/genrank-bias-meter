#!/usr/bin/env python3
"""og.png(1200x630) 생성. 수치는 data/data.json 실제 데이터에서 계산한다.

공유 미리보기 첫인상이 옛 '합의도 계기판'이 아니라 현재 차별점(순위표가
아닌 반품 가능성 검사 + 추천 유효기간 분포)을 말하게 한다. 유효기간 단계는
app.js decisionGuide / build.mjs guideLevelOf와 같은 임계값으로 재계산한다.
"""
import json, math, os
from PIL import Image, ImageDraw, ImageFont

root = os.path.join(os.path.dirname(__file__), '..')
data = json.load(open(os.path.join(root, 'data/data.json')))
providers = [m['provider'] for m in data['models']]
families = list(dict.fromkeys(providers))

def jsround(x):  # JS Math.round(양수)와 같은 반올림
    return math.floor(x + 0.5)

def metrics(row):
    rates = [c['mentions'] / c['trials'] if c['trials'] else 0 for c in row['cells']]
    mentions = [c['mentions'] for c in row['cells']]
    total = sum(mentions)
    mx, mn = max(rates), min(rates)
    consensus = 0 if mx + mn == 0 else jsround(100 * (1 - (mx - mn) / (mx + mn)))
    shares = [m / total if total else 0 for m in mentions]
    hhi = sum(p * p for p in shares)
    bias = jsround(100 * max(0, (hhi - 1 / 6) / (5 / 6)))
    support = sum(1 for r in rates if r >= 0.10)
    top = shares.index(max(shares))
    mean = sum(rates) / 6
    rest = [r for i, r in enumerate(rates) if i != top]
    fragility = jsround(100 * max(0, (mean - sum(rest) / 5) / mean)) if mean else 0
    robust = jsround(0.4 * consensus + 0.3 * (support / 6 * 100) + 0.2 * (100 - bias) + 0.1 * (100 - fragility))
    fam_rates = []
    for f in families:
        idx = [i for i, p in enumerate(providers) if p == f]
        fam_rates.append(sum(rates[i] for i in idx) / len(idx))
    family_support = sum(1 for r in fam_rates if r >= 0.10)
    return dict(consensus=consensus, top_share=max(shares), support=support,
                fragility=fragility, robust=robust, family_support=family_support)

def guide_level(m):
    fails = (m['support'] <= 2) + (m['family_support'] <= 1) + (m['fragility'] >= 30 or m['top_share'] >= 0.5)
    if m['support'] <= 1 or (m['top_share'] >= 0.5 and m['support'] <= 2) or fails >= 2:
        return 'hold'
    if m['support'] >= 5 and m['family_support'] >= 3 and m['fragility'] < 25 and m['robust'] >= 65 and fails == 0:
        return 'go'
    if m['support'] >= 4 and m['family_support'] >= 2 and m['fragility'] < 30:
        return 'compare'
    return 'check'

all_rows = [metrics(r) for c in data['categories'] for r in c['rows']]
cats = len(data['categories']); brands = len(all_rows)
levels = [guide_level(m) for m in all_rows]
hold = levels.count('hold'); go = levels.count('go'); mid = brands - hold - go
short_pct = jsround((hold + mid) / brands * 100)

W, H = 1200, 630
img = Image.new('RGB', (W, H), (247, 243, 234))
d = ImageDraw.Draw(img)
bold = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
reg = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
f_title = ImageFont.truetype(bold, 76)
f_sub = ImageFont.truetype(bold, 38)
f_num = ImageFont.truetype(bold, 110)
f_lab = ImageFont.truetype(reg, 30)
f_small = ImageFont.truetype(reg, 26)
ink, muted, red, amber, green = (28, 26, 21), (107, 100, 85), (179, 55, 42), (196, 123, 18), (46, 125, 50)

d.rectangle([0, 0, W, 14], fill=ink)
d.text((70, 52), 'AI 추천 편향 계기판', font=f_title, fill=ink)
d.text((72, 148), '순위표가 아닙니다 — AI 추천 반품 가능성 검사', font=f_sub, fill=red)

# 왼쪽: 한 주를 온전히 못 버티는 추천 비중
cx, cy = 300, 400
d.text((cx, cy - 95), f'{short_pct}%', font=f_num, fill=red, anchor='ma')
d.text((cx, cy + 35), '한 주를 온전히 못 버티는 추천', font=ImageFont.truetype(bold, 32), fill=ink, anchor='ma')
d.text((cx, cy + 82), f'브랜드 {brands:,}개 중 {hold + mid:,}개', font=f_lab, fill=muted, anchor='ma')

stats = [(f'{hold:,}개 ({jsround(hold / brands * 100)}%)', '추천 유효기간: 이미 만료에 가까움', red),
         (f'{mid:,}개 ({jsround(mid / brands * 100)}%)', '다음 측정 전까지만', amber),
         (f'{go:,}개 ({jsround(go / brands * 100)}%)', '다음 주 측정까지', green)]
y = 218
for num, lab, color in stats:
    d.text((620, y), num, font=ImageFont.truetype(bold, 52), fill=color)
    d.text((622, y + 66), lab, font=f_lab, fill=muted)
    y += 104

w = data['window']
d.text((70, H - 88), '구매 전 검증 영수증 · 다음 행동 · 추천 유효기간 스탬프', font=ImageFont.truetype(bold, 28), fill=ink)
d.text((70, H - 48), f"GenRank.com API 실측 · 카테고리 {cats}개 · 브랜드 {brands:,}개 · {w['from_week']} ~ {w['to_week']}", font=ImageFont.truetype(reg, 24), fill=muted)
img.save(os.path.join(root, 'og.png'))
print(f'og.png hold={hold} mid={mid} go={go} short={short_pct}% cats={cats} brands={brands}')
