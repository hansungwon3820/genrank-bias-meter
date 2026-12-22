# AI 추천 편향 계기판

여섯 AI(ChatGPT, 네이버 AI 브리핑, Claude, Gemini, 구글 AI 개요, 네이버 AI탭)가
같은 브랜드를 미는지, 한 AI만 미는지를 재는 정적 웹앱입니다.
GenRank.com 개발·영상 공모전 2027 개발 트랙 출품작입니다.

출처: GenRank.com

## 무엇을 보여주나

- **브랜드 검사**: 브랜드 이름을 넣으면 AI별 언급률과 판정(한 AI만 밉니다 / 여섯 AI 합의 등)을 보여줍니다.
- **한 AI만 미는 브랜드**: 전체 언급의 절반 이상이 한 AI에서 나온 브랜드 목록.
- **여섯 AI가 합의한 브랜드**: 합의도 80 이상, 여섯 AI 모두 언급률 30% 이상인 브랜드 목록.
- **AI끼리 얼마나 닮았나**: AI 쌍별 언급률 상관계수 표와 AI별 성향(평균 언급률, 혼자 미는 브랜드 수, 가장 닮은 AI).
- **카테고리별 계기판**: 카테고리 상위 브랜드마다 AI별 언급률 막대와 합의도·편향도 게이지.

## 지표

- 언급률 = 최근 4주 그 카테고리 질문 답변 중 브랜드가 나온 비율 (API 매트릭스의 mentions/trials)
- 합의도 = 100 × (1 − (최고 언급률 − 최저 언급률) ÷ (최고 + 최저))
- 편향도 = AI별 언급 비중 허핀달 지수의 정규화 (한 AI 독점이면 100, 균등이면 0)
- 지지 AI = 언급률 10% 이상인 AI 수

합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI 추천 순위는 품질·판매 순위가 아닙니다.

## 쓴 GenRank.com API

베이스: `https://www.genrank.com/api/v2` (문서: https://www.genrank.com/api/v2/docs.md)

- `GET /models?language=ko` — AI 패널과 가중치
- `GET /categories?language=ko&limit=1000` — 카테고리 목록
- `GET /categories/{key}/matrix?language=ko&limit=20` — 카테고리 상위 브랜드의 AI별 mentions/trials

데이터는 빌드 시점에 수집해 `public/data/data.json`으로 저장합니다.
API 키는 수집 스크립트만 `.env`에서 읽고, 프론트엔드와 저장소에는 들어가지 않습니다.
새 주 측정이 나오면 수집 스크립트를 다시 돌려 갱신합니다.

## 실행

```bash
# 1) 데이터 수집 (최초 1회, .env에 GENRANK_API_KEY 필요)
cp .env.example .env   # 키 입력
node scripts/collect.mjs

# 2) 정적 서버
cd public && python3 -m http.server 8000
# http://localhost:8000
```

배포는 `public/` 폴더를 그대로 정적 호스팅(GitHub Pages, Netlify, Vercel 등)에 올리면 됩니다.

## 구조

```
scripts/collect.mjs   API 수집 → public/data/data.json
public/index.html     화면 구조, 메타 태그
public/style.css      계기판 디자인
public/app.js         지표 계산, 렌더링, 브랜드 검사
public/data/data.json 수집된 데이터 (키 없음)
```

## AI 도구 사용 명시

- 코드 작성과 지표 설계에 AI 코딩 도구(Muse 계열 에이전트)를 사용했습니다.
- 아이디어 후보 도출에 Antigravity CLI를 사용했고, 최종 선택과 검수는 사람이 했습니다.
- 데이터는 GenRank.com API 응답만 사용했고, 지어낸 숫자는 없습니다.
