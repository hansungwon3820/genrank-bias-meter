#!/usr/bin/env python3
"""og.png(1200x630) 생성. 수치는 data/data.json 실제 데이터에서 계산한다."""
import json, math, os
from PIL import Image, ImageDraw, ImageFont

root = os.path.join(os.path.dirname(__file__), '..')
data = json.load(open(os.path.join(root, 'data/data.json')))

def metrics(row):
    rates = [c['mentions'] / c['trials'] if c['trials'] else 0 for c in row['cells']]
    mentions = [c['mentions'] for c in row['cells']]
    total = sum(mentions)
    mx, mn = max(rates), min(rates)
    consensus = 0 if mx + mn == 0 else round(100 * (1 - (mx - mn) / (mx + mn)))
    shares = [m / total if total else 0 for m in mentions]
    support = sum(1 for r in rates if r >= 0.10)
    return consensus, max(shares), support, total

all_rows = [metrics(r) for c in data['categories'] for r in c['rows']]
avg = round(sum(m[0] for m in all_rows) / len(all_rows))
solo = sum(1 for m in all_rows if m[1] >= 0.5 and m[2] <= 2 and m[3] >= 8)
cats = len(data['categories']); brands = len(all_rows)
# 흔들림 실측: 지난주 순위가 있는 브랜드 중 독주 그룹 vs 합의 그룹의 평균 순위 변동.
# 그룹 정의는 build.mjs의 흔들림 검증과 같다.
paired = [(r, metrics(r)) for c in data['categories'] for r in c['rows'] if r.get('prevRank') is not None]
def shake(group):
    return sum(abs(r['prevRank'] - r['rank']) for r, _ in group) / len(group)
solo_shake = shake([(r, m) for r, m in paired if m[1] >= 0.5 and m[2] <= 2 and m[3] >= 8])
cons_shake = shake([(r, m) for r, m in paired if m[0] >= 80 and m[2] == 6])

W, H = 1200, 630
img = Image.new('RGB', (W, H), (247, 243, 234))
d = ImageDraw.Draw(img)
bold = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
reg = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
f_title = ImageFont.truetype(bold, 84)
f_sub = ImageFont.truetype(reg, 40)
f_num = ImageFont.truetype(bold, 72)
f_lab = ImageFont.truetype(reg, 30)
f_small = ImageFont.truetype(reg, 26)
ink, muted, red, amber = (28, 26, 21), (107, 100, 85), (179, 55, 42), (196, 123, 18)

d.rectangle([0, 0, W, 14], fill=ink)
d.text((70, 60), 'AI 추천 편향 계기판', font=f_title, fill=ink)
d.text((72, 170), 'AI가 추천한 그 브랜드, 사기 전에 10초 검사', font=f_sub, fill=muted)

# 게이지 (평균 합의도)
cx, cy, r = 300, 405, 125
d.arc([cx - r, cy - r, cx + r, cy + r], 180, 360, fill=(227, 217, 195), width=34)
ang = math.radians(180 + 180 * avg / 100)
d.line([cx, cy, cx + (r - 30) * math.cos(ang), cy + (r - 30) * math.sin(ang)], fill=amber, width=10)
d.ellipse([cx - 14, cy - 14, cx + 14, cy + 14], fill=ink)
d.text((cx, cy + 18), str(avg), font=f_num, fill=ink, anchor='ma')
d.text((cx, cy + 100), '전체 평균 합의도', font=f_lab, fill=muted, anchor='ma')

stats = [(str(solo), '한 AI만 미는 브랜드', red),
         (f'{solo_shake:.1f} vs {cons_shake:.2f}계단', '다음 주 순위 흔들림 (독주 vs 합의)', red),
         (f'{cats}개 · {brands:,}개', '카테고리 · 브랜드', ink)]
y = 248
for num, lab, color in stats:
    d.text((620, y), num, font=ImageFont.truetype(bold, 52), fill=color)
    d.text((622, y + 66), lab, font=f_lab, fill=muted)
    y += 112

w = data['window']
d.text((70, H - 48), f"측정 {w['from_week']} ~ {w['to_week']} · 출처: GenRank.com", font=f_small, fill=muted)
img.save(os.path.join(root, 'og.png'))
print(f'og.png avg={avg} solo={solo} cats={cats} brands={brands} shake={solo_shake:.1f}vs{cons_shake:.2f}')
