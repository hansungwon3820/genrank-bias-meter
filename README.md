# AI 추천 편향 계기판

> **AI가 추천한 브랜드, 사기 전에 10초 검사.**
> 여섯 AI(ChatGPT, 네이버 AI 브리핑, Claude, Gemini, 구글 AI 개요, 네이버 AI탭)가
> 같은 브랜드를 고르게 미는지, 한 AI만 미는지를 **구매 전 검증 영수증** 한 장으로 보여줍니다.
> GenRank.com 개발·영상 공모전 2027 개발 트랙 출품작 · 출처: GenRank.com

**바로 써보기:** https://hansungwon3820.github.io/genrank-bias-meter/
(카테고리 72개 · 브랜드 1,440개 실측, API 키 없이 열립니다)

## 핵심 발견 (전부 실측, 지어낸 숫자 없음)

1. **한 AI만 미는 추천은 다음 주에 흔들립니다.** 한 AI만 미는 브랜드 18개는 순위가 평균 **2.5계단**,
   여섯 AI 합의 브랜드는 **0.31계단**만 움직였습니다(약 8배, 부트스트랩 95% 구간 1.1~3.6계단).
2. **세게 미는 AI와 순위판을 흔드는 AI는 다릅니다.** AI를 하나씩 빼고 다시 줄 세우면
   Naver AI Tab을 뺄 때 카테고리 1위가 **13/72곳** 바뀌는데, 독주 강도는 여섯 AI 중 가장 낮고(1.12%p)
   혼자 미는 브랜드는 0개입니다.
3. **합의도 0은 대부분 "한 곳의 침묵"입니다.** 합의도 0인 브랜드 **397/1,440개(28%)** 전부
   한 AI 이상이 한 번도 언급하지 않은 경우이고, 그중 164개는 지지 AI가 4곳 이상입니다.
   최고·최저를 뺀 **절사 합의도**를 함께 계산해 완전 불일치와 구분합니다.
4. **여섯 화면은 네 가족입니다.** Google·Naver가 각 2곳이라 같은 가족끼리 상관이 가장 높습니다
   (0.82·0.76). 가족 합의도·가족 지지(/4)와 실효 AI 수(중앙값 5.2곳, 90개는 3곳 미만)를 따로 찍습니다.
5. **순위 대부분은 통계적 동률입니다.** 이웃 순위 1,368쌍 중 **93%**는 측정 오차(z<1.96) 안이고,
   1·2위도 72개 중 57개 카테고리가 동률입니다. 합의로 다시 줄 세우면 **18/72곳(25%)에서 1위가 바뀝니다.**

## 실행법 (키 불필요)

```bash
npm run build     # data/data.json → index.html + 카테고리 72개 페이지 생성
npm run verify    # 원본 mentions/trials에서 전 지표 독립 재계산·대조 (114,099건, 불일치 0)
npm test          # 단위·경계 테스트
npm run serve     # http://localhost:8000
```

## GenRank.com API 사용 위치 (심사 확인용)

모든 숫자는 GenRank.com API v2 응답에서 옵니다. 호출 코드는 저장소에 그대로 있습니다.

| 파일 | 역할 |
|---|---|
| [`src/genrank-api.mjs`](src/genrank-api.mjs) | API 클라이언트 — `fetch`로 `https://www.genrank.com/api/v2` 호출, `Authorization: Bearer` 헤더. 키는 `.env`의 `GENRANK_API_KEY`에서만 읽음 |
| [`scripts/collect.mjs`](scripts/collect.mjs) | `GET /models`, `/categories`, `/categories/{key}/matrix` 수집 → `data/data.json` |
| [`scripts/collect-rankings.mjs`](scripts/collect-rankings.mjs) | `GET /categories/{key}/rankings` — 지난주 순위 `previous_rank` (흔들림 검증의 원자료) |
| [`scripts/collect-graph.mjs`](scripts/collect-graph.mjs) | `GET /categories/{key}/graph`·`/citations` — 동시언급 그래프·인용 출처 |
| [`scripts/collect-questions.mjs`](scripts/collect-questions.mjs) | `GET /categories/{key}/questions` — 실제 측정 질문 |
| `app.js` (프론트엔드) | 키를 브라우저에 넣지 않기 위해 수집된 `data/data.json`만 읽음 (API 문서 지침대로) |

## 재현 명령 (수집부터)

```bash
cp .env.example .env   # GENRANK_API_KEY 입력 (.env는 저장소에 없음)
npm run collect        # API 수집 → data/data.json (collect 4종 순차 실행)
npm run build && npm run verify && npm test
npm run serve          # http://localhost:8000
```

키가 없으면 수집만 건너뛰고 위 "실행법"대로 저장소의 `data/data.json`으로 전부 재현됩니다.
`scripts/verify.mjs`는 화면 코드(`app.js`·`build.mjs`)를 가져다 쓰지 않고 공식대로 다시 구현해
대조하므로, 화면 숫자가 원본에서 재현되지 않으면 종료 코드 1로 드러납니다.
상세 공식·데이터 필드·주간 갱신 절차는 아래에 있습니다.

## 무엇을 보여주나

- **검색 보정**: 띄어쓰기·구두점 제거, 한글 초성, 한 글자 오타 후보 제안으로 표기가 달라도 브랜드를 찾습니다.
- **구매 전 검증 영수증**: AI가 추천한 브랜드를 사기 전에 검사하면 판정 한 줄, AI별 언급률, 합의도·편향도, 측정 구간, 출처를 영수증 카드로 찍어줍니다. 영수증 주소(?brand=브랜드)와 텍스트를 복사해 공유할 수 있고, 같은 카테고리에서 여섯 AI가 더 합의한 대안 3개와 GenRank.com 원본 링크를 함께 보여줍니다.
- **AI 답변 붙여넣기 검사**: 받은 추천 답변을 통째로 붙여넣으면 등장 브랜드를 찾아 한 번에 판정합니다. 글은 브라우저 안에서만 처리되고 전송·저장되지 않습니다.
- **후보 비교**: 후보 A vs B의 합의도·지지 AI·편향도·AI별 언급률을 맞붙인 비교 영수증(?a=&b= 주소 공유 가능). C·D 칸까지 채우면 최대 네 후보를 한 표에서 비교합니다(?a=&b=&c=&d=).
- **카테고리·브랜드 개별 페이지**: 카테고리 72개(/c/{key}/)와 브랜드 1,440개(/b/{cat}/{slug}/) 정적 페이지가 있어 "{브랜드} AI 추천 합의도" 검색으로 바로 들어올 수 있습니다. 브랜드 페이지마다 판정·AI별 원본 mentions/trials·반사실·더 버티는 대안·FAQ가 그 브랜드 실측으로 채워지고, 영수증 검사로 이어집니다. sitemap.xml은 루트+카테고리+브랜드 1,514개 URL이며, 루트에는 WebSite SearchAction 구조화 데이터도 있습니다.
- **예시 칩·판정 범례**: 검사기 아래 독주·합의·1위 착시 실측 사례 칩을 한 번 눌러 영수증을 볼 수 있고, 판정 색 세 단계(빨강/노랑/초록)를 검사기에서 바로 설명합니다. 전체 목차는 검사기 뒤로 내려 도구부터 보이게 했습니다.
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
- **순위 변동 폭별 합의도(역방향 검증)**: 순위를 지킨 브랜드 571개의 평균 합의도는 49.8, 3계단 이상 움직인 브랜드 276개는 26.8입니다. 순위 구간 안에서도 같은 방향이라, 크게 흔들린 브랜드는 원래부터 AI들이 갈리던 브랜드였습니다.
- **이름 표기의 착시**: 영문 이름 브랜드의 합의도가 높아 보여도 카테고리 평균을 빼면 한글만(+0.2)·영문만(+0.2) 차이는 사라지고, 한글+영문 혼합 표기 95개만 합의도 편차 -2.3·지지 편차 -0.27곳으로 낮습니다.
- **언급 집중도**: 공식 순위 1~5위의 총 언급 비중 중앙값은 38%인데 언어 카테고리는 71%, 유튜브 채널은 29%입니다. 집중도와 평균 합의도의 상관은 -0.15로, 언급이 몰리는 것과 고르게 미는 것은 다른 질문입니다.
- **점수 간격 해상도**: 이웃 순위의 상대 점수차 중앙값은 4.2%이고 1,368쌍 중 754쌍(55%)은 5% 미만, 219쌍은 1% 미만 차이로 순위가 갈렸습니다.
- **전체 지표 CSV·PWA·히트맵 필터**: 브랜드 1,440개 지표와 AI별 원본 mentions/trials를 담은 `data/brands.csv`·`data/brands.json` 다운로드(verify가 전 행 대조), 홈 화면 설치·오프라인 재방문용 매니페스트+서비스워커, 1,440칸 히트맵의 판정별 필터를 제공합니다. 영수증에서는 다른 AI에 붙여넣을 교차검증 질문(카테고리 실제 질문 기반)을 바로 복사할 수 있습니다.
- **AI별 1위 픽**: 카테고리마다 각 AI가 언급률로 가장 세게 미는 브랜드를 뽑으면 여섯 AI의 1위 픽이 전부 같은 카테고리는 12/72곳뿐이고, 서로 다른 1위 픽이 평균 2.88개 나옵니다. 공식 1위와 가장 자주 같은 답은 GPT-6 Luna(55/72곳), 가장 다른 답은 Naver AI Briefing·Gemini(각 32/72곳)입니다. 브랜드 착지 페이지마다 그 브랜드를 1위로 미는 AI도 표시합니다(픽을 받은 브랜드 207/1,440개).
- **침묵의 정체**: 언급 0회 칸 657개 중 Naver AI Tab이 199개 브랜드를 한 번도 언급하지 않은 반면 Claude Haiku 5.5는 46개뿐이라, 합의도 0을 만들 때 어느 AI가 침묵했는지가 신호의 무게를 정합니다.
- **TOP20 경계 교체**: 지난주 순위권 밖에서 들어온 브랜드는 99개(7%)지만 평균 현재 순위는 18.5위이고 5위권 진입은 0개입니다. 경계 교체는 전부 아래쪽에서 일어납니다.
- **AI 쌍별 TOP5 겹침**: 카테고리마다 AI별 언급률 상위 5개 집합을 비교하면 열다섯 쌍 평균 다섯 중 3.09개만 겹쳐, 묻는 AI에 따라 후보 약 38%가 바뀝니다. 같은 가족 쌍(Gemini–Google AI 개요 3.39개)이 가장 닮았고 Claude Haiku 5.5–Naver AI Tab(2.69개)이 가장 다릅니다.
- **순위 지속성**: 지난주 1위 72개 중 64개(89%)가 이번 주도 1위를 지켰고 전부 TOP20에 남았지만, 지난주 16~20위 360개 중 남은 것은 275개(76%)뿐입니다. 분모에 순위권 밖으로 떨어진 브랜드까지 넣어 생존 편향을 막았습니다.
- **AI별 인용 습관**: 출처 인용률은 Naver AI Briefing 2,242/2,248(100%) 대 Google AI Overviews 1,877/2,248(83%)로 갈리지만, 카테고리 인용률과 평균 합의도의 상관은 0.07로 사실상 무관합니다.
- **반사실 검사**: 가장 많이 민 AI 한 곳을 빼고 나머지 다섯의 평균 언급률·지지·합의도를 다시 계산하는 무너짐 지수와, 합의도·지지·편향·무너짐을 합친 버팀 점수. 영수증에는 언급/답변 횟수와 Wilson 95% 구간도 표시해 표본이 적은 판정을 과장하지 않습니다.

## 지표 공식

모든 지표는 브랜드 행(row)의 원시값인 AI별 `cells[i].mentions` / `cells[i].trials`
여섯 쌍에서만 계산합니다. 별도로 저장된 지표값은 없습니다. `i`는 패널 순서
(`data.json`의 `models` 배열 순서 = 각 카테고리 `surfaces` 순서)입니다.
화면 표기는 언급률 `Math.round(비율×100)%`, 실효 AI 수 소수 1자리입니다.

| 지표 | 공식 (원시값 기준) | 범위·읽는 법 |
|---|---|---|
| AI별 언급률 `rate[i]` | `mentions[i] ÷ trials[i]` (trials=0이면 0) | 0~1. 최근 4주 그 AI 답변 중 브랜드가 나온 비율 |
| 평균 언급률 | `Σ rate[i] ÷ 6` | 0~1 |
| 통합 언급률 | `Σ mentions ÷ Σ trials` | 0~1. Wilson 95% 구간(z=1.96)을 함께 표시 |
| 합의도 | `round(100 × (1 − (최고 rate − 최저 rate) ÷ (최고 + 최저)))`, 최고+최저=0이면 0 | 0~100, 고를수록 100 |
| 언급 비중 `share[i]` | `mentions[i] ÷ Σ mentions` | 합계 1 |
| 허핀달 지수 HHI | `Σ share[i]²` | 균등 1/6≈0.167, 한 AI 독점 1 |
| 편향도 | `round(100 × max(0, (HHI − 1/6) ÷ (1 − 1/6)))` | 0~100, 한 AI 독점이면 100 |
| 실효 AI 수 | `1 ÷ HHI` (HHI=0이면 0) | 1.0~6.0, "몇 곳만큼의 목소리인가" |
| 지지 AI | `rate[i] ≥ 0.10`인 AI 수 | 0~6 |
| 무너짐 지수 | 가장 많이 민 AI(share 최대, 동점이면 앞 순서)를 빼고 `round(100 × max(0, (평균 − 제외 후 평균) ÷ 평균))` | 0~100, 높을수록 한 AI에 기댐 |
| 버팀 점수 | `round(0.4×합의도 + 0.3×(지지÷6×100) + 0.2×(100−편향도) + 0.1×(100−무너짐))` | 0~100, 비교용 합성 점수 |
| 가족 언급률 | 제공자(provider)별로 묶어 가족 내 rate 평균 (Google·Naver 각 2곳, OpenAI·Anthropic 각 1곳) | 가족 4개 |
| 가족 합의도·가족 지지 | 가족 언급률 4개에 합의도 공식 적용 / 가족 언급률 ≥0.10인 가족 수 | 0~100 / 0~4 |
| 패널 가중 언급률 | `Σ rate[i] × models[i].weight` (가중치 합 1) | 0~1 |
| 합의 보정 점수·순위 | `평균 언급률 × 버팀 점수 ÷ 100`으로 카테고리 안에서 내림차순 재정렬 (동점이면 평균 언급률) | 공식 순위와 나란히 표시 |
| 동반자 그늘 지수 | `partners[0].answers ÷ answers` (graph API 원시값) | 0~1, 0.9 이상이면 거의 항상 파트너와 동시 등장 |
| 판정 | share 최대 ≥0.5이고 지지 ≤2 → "한 AI만 밉니다" / 합의도 ≥80이고 지지 6 → "여섯 AI 합의" / 지지 ≥5 → "대체로 합의" / 편향도 ≥35 → "한쪽으로 쏠림" / 그 외 "의견 갈림" | 위 순서대로 먼저 맞는 것 |

합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI 추천 순위는 품질·판매 순위가 아닙니다.

## 원본 데이터 필드 (`data/data.json`)

수집 스크립트가 API 응답을 그대로 옮긴 정적 파일입니다. API 키는 들어 있지 않습니다.

- 최상위: `source`("GenRank.com"), `collectedAt`(수집 시각), `window.from_week/to_week`(측정 구간),
  `methodology`(API 방법론 버전), `models`, `categories`,
  `rankingsCollectedAt`·`graphCollectedAt`·`questionsCollectedAt`(부분 재수집 시각)
- `models[i]`: `id`, `name`, `provider`, `weight` — AI 패널 6곳. 이 순서가 모든 `cells`의 순서입니다.
- `categories[]`: `key`, `name`, `root`/`rootName`(분야), `questions`(질문 수), `brands`(전체 브랜드 수),
  `url`(GenRank.com 원본), `surfaces`(모델 id 순서), `weekStart`/`previousWeek`, `rows`,
  `citations`, `questionTexts`(실제 질문 문장)
- `rows[]` (카테고리 상위 20개 브랜드): `name`, `slug`, `rank`(공식 순위),
  `prevRank`(지난주 순위, 신규면 `null`), `score`(GenRank 점수),
  `cells[6]` = AI별 `{trials, mentions}` 원시값, `total` = `{trials, mentions}` 합계(API 제공),
  `answers`(브랜드가 등장한 답변 수), `partners[]` = `{slug, name, answers}` 동시언급 상위 3개
- `citations`: `weekStart`, `answers[]` = AI별 `{model, asked, cited}`,
  `domains[]` = `{domain, type, responses, models}` 인용 출처

## 상세 재현 절차 (수집 → 빌드 → 검증)

```bash
# 0) 준비: API 키는 .env에만 둡니다 (브라우저·저장소에 넣지 않음)
cp .env.example .env   # GENRANK_API_KEY 입력

# 1) 수집: API 응답 → data/data.json (순위·그래프·질문까지 한 번에)
npm run collect
#    = collect.mjs && collect-rankings.mjs && collect-graph.mjs && collect-questions.mjs

# 2) 빌드: data.json만으로 루트 index.html + 카테고리 72개 + 브랜드 1,440개 페이지 + sitemap/robots 생성
npm run build
python3 scripts/make-og.py   # og.png 재생성 (선택)

# 3) 검증: 원시 mentions/trials에서 모든 지표를 독립 재계산해
#    저장된 total 합계와 정적 화면(index·카테고리 표)의 숫자와 대조합니다.
#    대표 브랜드 3개(합의·쏠림·중간)의 수기 계산 과정을 함께 출력하고,
#    불일치가 하나라도 있으면 목록을 찍고 종료 코드 1로 끝납니다.
npm run verify
npm test

# 4) 정적 서버
python3 -m http.server 8000
# http://localhost:8000
```

키가 없어도 2~4단계는 저장소에 있는 `data/data.json`으로 그대로 재현됩니다.
`scripts/verify.mjs`는 `app.js`·`build.mjs`의 계산 코드를 가져다 쓰지 않고
위 공식대로 다시 구현하므로, 화면 숫자가 원본에서 재현되지 않으면 바로 드러납니다.

배포는 저장소 루트를 그대로 정적 호스팅(GitHub Pages 등)에 올리면 됩니다.
배포 주소: https://hansungwon3820.github.io/genrank-bias-meter/

## 구조

```
src/genrank-api.mjs   GenRank.com API v2 클라이언트 (실제 fetch 호출)
scripts/collect.mjs   API 수집 → data/data.json
scripts/collect-rankings.mjs  순위 변동 수집
scripts/collect-graph.mjs     동시언급·인용 출처 수집
scripts/build.mjs     정적 빌드 → index.html, c/{key}/ 72개, b/{cat}/{slug}/ 1,440개, sitemap.xml, robots.txt
scripts/verify.mjs    원시 mentions/trials에서 지표 독립 재계산 → 저장값·화면값 대조 (npm run verify)
scripts/make-og.py    og.png 생성
index.html            본문 포함 정적 페이지 (build.mjs 생성)
c/{key}/index.html    카테고리 개별 페이지 (build.mjs 생성)
b/{cat}/{slug}/index.html  브랜드 착지 페이지 1,440개 (build.mjs 생성)
style.css             계기판·영수증 디자인
app.js                지표 계산, 영수증·비교·공유, 렌더링
data/data.json        수집된 데이터 (키 없음)
data/brands.csv       브랜드 1,440개 지표 CSV (build.mjs 생성, verify 전 행 대조)
data/brands.json      브랜드 1,440개 지표 JSON (build.mjs 생성, verify 전 행 대조)
manifest.webmanifest  PWA 매니페스트 (build.mjs 생성)
sw.js                 오프라인 서비스워커 (build.mjs 생성, 화면·데이터 네트워크 우선)
icon-512.png          PWA 아이콘
```

## AI 도구 사용 명시

- 코드 작성과 지표 설계에 AI 코딩 도구(Muse 계열 에이전트)를 사용했습니다.
- 아이디어 후보 도출에 Antigravity CLI를 사용했고, 최종 선택과 검수는 사람이 했습니다.
- 데이터는 GenRank.com API 응답만 사용했고, 지어낸 숫자는 없습니다.


## 주간 갱신 런북

1. `cp data/data.json /tmp/data-backup.json` 백업.
2. `npm run collect` (API 약 434건, 대기 포함 약 15분, 쿼터 30/분·1,000/일). 어느 단계든 실패하면 빌드·게시하지 말고 백업 복원.
3. 측정 구간·방법론·부분 수집 시각 확인 후 `npm run build && npm test && npm run verify`.
4. 화면 데이터 스탬프(측정 구간·수집일·방법론)와 sitemap 날짜 확인 후 푸시. 재제출은 하루 1회.
