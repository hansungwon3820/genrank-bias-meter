# AI 추천 편향 계기판

여섯 AI(ChatGPT, 네이버 AI 브리핑, Claude, Gemini, 구글 AI 개요, 네이버 AI탭)가
같은 브랜드를 미는지, 한 AI만 미는지를 재는 정적 웹앱입니다.
GenRank.com 개발·영상 공모전 2027 개발 트랙 출품작입니다.

출처: GenRank.com

## GenRank.com API를 실제로 쓰는 코드 (심사 확인용)

이 작품의 모든 숫자는 GenRank.com API v2 응답에서 옵니다. 호출 코드는 저장소에 있습니다.

- [`src/genrank-api.mjs`](src/genrank-api.mjs) — API 클라이언트. `fetch`로 `https://www.genrank.com/api/v2`를 호출하고 `Authorization: Bearer` 헤더를 붙입니다. 키는 `.env`의 `GENRANK_API_KEY`에서만 읽습니다.
- [`scripts/collect.mjs`](scripts/collect.mjs) — 전체 수집. 아래 엔드포인트를 카테고리마다 호출해 `data/data.json`을 만듭니다.
- [`scripts/collect-rankings.mjs`](scripts/collect-rankings.mjs) — 순위 변동만 다시 수집해 합칩니다.
- [`scripts/collect-graph.mjs`](scripts/collect-graph.mjs) — 동시언급 그래프와 인용 출처를 수집해 합칩니다.
- [`scripts/collect-questions.mjs`](scripts/collect-questions.mjs) — 카테고리별 실제 질문을 수집해 합칩니다.

호출하는 엔드포인트:

- `GET /models?language=ko` — AI 패널 6곳과 가중치
- `GET /categories?language=ko&limit=1000` — 카테고리 목록
- `GET /categories/{key}/matrix?language=ko&limit=20` — 브랜드×AI mentions/trials 매트릭스 (합의도·편향도의 원자료)
- `GET /categories/{key}/rankings?language=ko&limit=20` — 이번 주 순위와 지난주 순위 `previous_rank` (순위 흔들림 분석의 원자료)
- `GET /categories/{key}/graph?language=ko` — 브랜드 동시언급 그래프 (영수증의 "같이 언급되는 브랜드")
- `GET /categories/{key}/citations?language=ko` — 답변 인용 출처 도메인과 AI별 인용률 ("근거 출처" 섹션)
- `GET /categories/{key}/questions?language=ko` — 실제 측정 질문 (영수증의 "어떤 질문에 답하다 나온 추천인가")

프론트엔드(`app.js`)는 키를 브라우저에 넣지 않기 위해 수집된 `data/data.json`만 읽습니다. API 문서도 "키를 브라우저에 넣지 말 것"이라고 명시합니다. 새 주 측정이 나오면 `node scripts/collect.mjs && node scripts/build.mjs`로 갱신합니다.


## 무엇을 보여주나

- **검색 보정**: 띄어쓰기·구두점 제거, 한글 초성, 한 글자 오타 후보 제안으로 표기가 달라도 브랜드를 찾습니다.
- **구매 전 검증 영수증**: AI가 추천한 브랜드를 사기 전에 검사하면 판정 한 줄, AI별 언급률, 합의도·편향도, 측정 구간, 출처를 영수증 카드로 찍어줍니다. 영수증 주소(?brand=브랜드)와 텍스트를 복사해 공유할 수 있고, 같은 카테고리에서 여섯 AI가 더 합의한 대안 3개와 GenRank.com 원본 링크를 함께 보여줍니다.
- **두 브랜드 비교**: 후보 A vs B의 합의도·지지 AI·편향도·AI별 언급률을 맞붙인 비교 영수증(?a=&b= 주소 공유 가능).
- **카테고리 개별 페이지**: 72개 카테고리마다 /c/{key}/ 정적 페이지(제목·설명·상위 브랜드 표가 HTML에 포함)가 있어 검색으로 바로 들어올 수 있습니다. 루트 index.html도 본문이 정적으로 박혀 있고 og:image·canonical·sitemap.xml·robots.txt를 갖췄습니다.
- **한 AI만 미는 브랜드**: 전체 언급의 절반 이상이 한 AI에서 나온 브랜드 목록.
- **여섯 AI가 합의한 브랜드**: 합의도 80 이상, 여섯 AI 모두 언급률 30% 이상인 브랜드 목록.
- **AI끼리 얼마나 닮았나**: AI 쌍별 언급률 상관계수 표와 AI별 성향(평균 언급률, 혼자 미는 브랜드 수, 가장 닮은 AI).
- **카테고리별 계기판**: 카테고리 상위 브랜드마다 AI별 언급률 막대와 합의도·편향도 게이지.
- **이번 주 흔들린 브랜드**: rankings API의 지난주 순위와 비교해 급등·급락·신규 진입 브랜드를 보여줍니다.
- **흔들림 검증**: 한 AI만 미는 브랜드와 여섯 AI 합의 브랜드의 평균·중앙값 순위 변동, 3계단 이상 변동 비율, 평균 차이의 부트스트랩 95% 구간, 극단값·저표본 제외 민감도 분석까지 표시합니다. 무너짐 지수 구간별 실제 변동도 함께 검증합니다.
- **AI 편향 지문**: AI마다 다른 AI들과 얼마나 다르게 미는지(평균 괴리), 어느 분야에서 가장 튀는지, 혼자 미는 브랜드가 무엇인지.
- **독립 목소리 검사**: 여섯 화면의 제공자는 네 가족(Google·Naver 각 2곳)이라, 같은 가족을 접은 가족 합의도·가족 지지(/4), 언급 비중 허핀달 역수인 실효 AI 수, 패널 가중 언급률을 영수증에 함께 찍습니다. 같은 가족 상관이 가장 높다는 실측도 정적 본문에 있습니다.
- **순위의 해상도(통계적 동률)**: 이웃 순위 1,368쌍 중 1,272쌍(93%)은 통합 언급률 차이가 측정 오차(z<1.96) 안이라 구분되지 않고, 1·2위도 72개 중 57개 카테고리가 동률입니다. 영수증에 동률 그룹을 함께 찍습니다.
- **합의 보정 재순위**: 평균 언급률×버팀 점수로 카테고리마다 다시 줄 세우면 72개 중 18개(25%)에서 1위가 바뀌고, 1,440개 중 197개는 공식 순위와 5계단 이상 벌어집니다(평균 이동 2.2계단). 영수증·CSV에도 공식 순위와 보정 순위를 나란히 찍습니다.
- **1위 착시·맥락 의존성**: 순위 구간별 합의도/지지 비율, 1위인데 지지 5곳 미만인 브랜드 수, 같은 이름이 카테고리마다 합의도가 얼마나 벌어지는지, 동시언급 동반자 그늘 지수(거의 항상 큰 이름 옆에 끼어 등장하는 비율)를 실측해 보여줍니다. 영수증에는 합의도 전체 백분위·카테고리 내 버팀 백분위도 찍습니다.
- **AI 제외 시뮬레이터·증거 등급**: 영수증에서 믿지 않는 AI를 끄면 남은 AI만으로 합의도·지지·평균 언급률을 즉시 재계산합니다. 답변·질문 표본으로 나눈 증거 등급(높음/보통/낮음)도 함께 표시하고, 근거 출처는 유형별(포털·소셜·쇼핑·공공 등) 비중과 한 AI만 인용한 도메인 수까지 분석합니다.
- **교차 확인율**: 어느 AI에서 본 추천인지 고르면, 그 AI가 민 브랜드 중 다른 AI 3곳 이상도 지지한 비율을 영수증에 함께 표시합니다. AI별 표도 정적 본문에 있습니다.
- **한 우물 지수**: 카테고리 상위 인용 출처 중 1위 도메인의 비중. 합의가 같은 출처에서 왔을 가능성을 표시합니다.
- **검사 보관함**: 검사한 브랜드를 저장해 두고 다음 주 측정에서 다시 확인하는 재방문 동선.
- **같이 언급되는 브랜드 / 근거 출처**: 동시언급 그래프와 인용 출처를 영수증에 결합. 합의도가 높아도 같은 출처 한 우물인지 확인 가능.
- **반사실 검사**: 가장 많이 민 AI 한 곳을 빼고 나머지 다섯의 평균 언급률·지지·합의도를 다시 계산하는 무너짐 지수와, 합의도·지지·편향·무너짐을 합친 버팀 점수. 영수증에는 언급/답변 횟수와 Wilson 95% 구간도 표시해 표본이 적은 판정을 과장하지 않습니다.

## 지표

- 언급률 = 최근 4주 그 카테고리 질문 답변 중 브랜드가 나온 비율 (API 매트릭스의 mentions/trials)
- 합의도 = 100 × (1 − (최고 언급률 − 최저 언급률) ÷ (최고 + 최저))
- 편향도 = AI별 언급 비중 허핀달 지수의 정규화 (한 AI 독점이면 100, 균등이면 0)
- 지지 AI = 언급률 10% 이상인 AI 수
- 무너짐 지수 = 가장 많이 민 AI를 뺐을 때 평균 언급률이 줄어드는 비율
- 실효 AI 수 = 언급 비중 허핀달 지수의 역수 (균등하면 6.0, 한 AI 독점이면 1.0)
- 가족 합의도·가족 지지 = 제공자 네 가족으로 접어 다시 잰 합의도와 지지 가족 수
- 버팀 점수 = 합의도 40% + 지지 비율 30% + (100−편향도) 20% + (100−무너짐 지수) 10%

합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI 추천 순위는 품질·판매 순위가 아닙니다.

## 실행

```bash
# 1) 데이터 수집 (최초 1회, .env에 GENRANK_API_KEY 필요)
cp .env.example .env   # 키 입력
node scripts/collect.mjs

# 2) 정적 페이지 생성 (루트 본문 + 카테고리 72개 페이지 + sitemap/robots)
node scripts/build.mjs
python3 scripts/make-og.py   # og.png 재생성 (선택)

# 3) 정적 서버
python3 -m http.server 8000
# http://localhost:8000
```

배포는 저장소 루트를 그대로 정적 호스팅(GitHub Pages 등)에 올리면 됩니다.
배포 주소: https://hansungwon3820.github.io/genrank-bias-meter/

## 구조

```
src/genrank-api.mjs   GenRank.com API v2 클라이언트 (실제 fetch 호출)
scripts/collect.mjs   API 수집 → data/data.json
scripts/collect-rankings.mjs  순위 변동 수집
scripts/collect-graph.mjs     동시언급·인용 출처 수집
scripts/build.mjs     정적 빌드 → index.html, c/{key}/ 72개, sitemap.xml, robots.txt
scripts/make-og.py    og.png 생성
index.html            본문 포함 정적 페이지 (build.mjs 생성)
c/{key}/index.html    카테고리 개별 페이지 (build.mjs 생성)
style.css             계기판·영수증 디자인
app.js                지표 계산, 영수증·비교·공유, 렌더링
data/data.json        수집된 데이터 (키 없음)
```

## AI 도구 사용 명시

- 코드 작성과 지표 설계에 AI 코딩 도구(Muse 계열 에이전트)를 사용했습니다.
- 아이디어 후보 도출에 Antigravity CLI를 사용했고, 최종 선택과 검수는 사람이 했습니다.
- 데이터는 GenRank.com API 응답만 사용했고, 지어낸 숫자는 없습니다.
