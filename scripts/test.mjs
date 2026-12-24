// 데이터·코드 무결성 검증. 실행: node scripts/test.mjs
import { readFileSync, existsSync } from 'node:fs';
import assert from 'node:assert';
const root = new URL('..', import.meta.url).pathname;
const data = JSON.parse(readFileSync(root + 'data/data.json', 'utf8'));
assert.equal(data.source, 'GenRank.com');
assert.equal(data.models.length, 6, 'AI 패널 6곳');
assert.ok(data.categories.length >= 70, '카테고리 70개 이상');
let brands = 0;
for (const cat of data.categories) {
  assert.ok(cat.questionTexts?.length, `${cat.name} 질문 있음`);
  assert.ok(cat.citations?.domains?.length, `${cat.name} 인용 출처 있음`);
  for (const row of cat.rows) {
    brands++;
    assert.equal(row.cells.length, 6, `${row.name} 셀 6개`);
    assert.ok('prevRank' in row, `${row.name} 지난주 순위 필드`);
    for (const c of row.cells) assert.ok(c.mentions <= c.trials, `${row.name} mentions<=trials`);
  }
}
const apiCode = ['src/genrank-api.mjs', 'scripts/collect.mjs', 'scripts/collect-rankings.mjs', 'scripts/collect-graph.mjs', 'scripts/collect-questions.mjs']
  .map(file => readFileSync(root + file, 'utf8')).join('\n');
for (const ep of ['/models', '/categories', '/matrix', '/rankings', '/graph', '/citations', '/questions'])
  assert.ok(apiCode.includes(ep), `엔드포인트 ${ep} 코드에 있음`);
assert.ok(!JSON.stringify(data).includes('grk_'), '데이터에 API 키 없음');
assert.ok(existsSync(root + 'index.html') && existsSync(root + 'sitemap.xml'));
const appCode = readFileSync(root + 'app.js', 'utf8');
for (const token of ['fragility', 'robustScore', 'restSupport', 'ciLow', 'counterfactual', 'conditionalStats', 'sourceConcentration', 'seenModel', 'choseongOf', 'suggestBrands', 'storageGet', 'dataStatus', 'decision-check', 'text/csv', 'effectiveAIs', 'familySupport', 'familyConsensus', 'weightedMean', '독립 목소리 검사', '동반자 그늘 지수', '상대 위치', 'simulateExclusion', 'evidenceGrade', 'adjScore', 'adjRank', '합의 보정 순위', '통계적 동률 그룹', 'sim-toggle', 'AI 제외 시뮬레이터', 'AbortController', 'retryLoad', 'unexpected data shape', 'aria-label="${esc(summary)}"'])
  assert.ok(appCode.includes(token), `반사실 검사 ${token} 있음`);
const indexCode = readFileSync(root + 'index.html', 'utf8');
assert.ok(indexCode.includes('무너짐 지수'), '정적 본문에 무너짐 지수 설명 있음');
for (const token of ['부트스트랩 95% 구간', '민감도 분석', '교차 확인율', '한 우물 지수', '한계와 재현 방법', '인과를 증명하지 않습니다', '실효 AI 수', '가족 합의도', '네 가족', '1위라고 여섯 AI가 합의한 건 아닙니다', '같은 브랜드도', '동반자 그늘 지수', '출처 유형', '한 AI만 인용한 곳', '합의 보정 재순위', '합의로 다시 줄 세우면', '통계적 동률입니다', '동률 그룹', '킹메이커 지수', '독주 강도', '단독 지지 브랜드', '합의도 0의 함정', '절사 합의도', '한 곳의 침묵'])
  assert.ok(indexCode.includes(token), `정적 본문에 ${token} 있음`);
// 정적 산출물 무결성: 중복 id, 깨진 내부 카테고리 링크, JSON-LD 파싱, sitemap 수
const htmlFiles = ['index.html', ...data.categories.map(c => `c/${c.key}/index.html`)];
for (const file of htmlFiles) {
  const html = readFileSync(root + file, 'utf8');
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, `${file} 중복 id 없음`);
  for (const match of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g))
    assert.doesNotThrow(() => JSON.parse(match[1]), `${file} JSON-LD 파싱`);
}
for (const cat of data.categories)
  assert.ok(existsSync(root + `c/${cat.key}/index.html`), `${cat.key} 페이지 있음`);
const sitemap = readFileSync(root + 'sitemap.xml', 'utf8');
assert.equal((sitemap.match(/<url>/g) || []).length, data.categories.length + 1, 'sitemap URL 수');
assert.ok(indexCode.includes('id="seenModel"'), '추천을 본 AI 선택 있음');
assert.ok(indexCode.includes('aria-live="polite"'), '결과 영역 aria-live 있음');
// (통과 로그는 파일 끝)
const _log=()=>console.log(`통과: 카테고리 ${data.categories.length}개, 브랜드 ${brands}개, API 엔드포인트 코드 확인, 키 없음`);

// 접근성: 카테고리 페이지 건너뛰기 링크가 실제 id를 가리키고, 표 영역이 키보드 스크롤 가능
for (const cat of data.categories) {
  const html = readFileSync(root + `c/${cat.key}/index.html`, 'utf8');
  assert.ok(html.includes('href="#category-main"') && html.includes('id="category-main"'), `${cat.key} skip link 대상 있음`);
}
assert.ok(indexCode.includes('tabindex="0" role="region"'), '표 영역 키보드 접근 가능');
assert.ok(indexCode.includes('role="img" aria-label="AI별 언급률:'), '막대 대체 텍스트 있음');
assert.ok(indexCode.includes('aria-describedby="checkerHint"'), '검사 입력 설명 연결');

// SEO: 공유 메타·구조화데이터·내부링크가 빌드 산출물에 실제로 있는지,
// FAQ JSON-LD의 질문이 화면 본문에도 그대로 있는지(구글 정책) 검사한다.
for (const token of ['og:locale" content="ko_KR"', 'og:image:width" content="1200"', 'og:image:alt"',
  'twitter:title"', 'twitter:image"', 'rel="icon"', 'name="robots"', '"@type":"Dataset"',
  '"@type":"ItemList"', '"@type":"FAQPage"', 'id="faq"', '자주 묻는 질문'])
  assert.ok(indexCode.includes(token), `루트 SEO ${token} 있음`);
const rootDesc = indexCode.match(/name="description" content="([^"]*)"/)[1];
assert.ok(rootDesc.length <= 170, `루트 설명 ${rootDesc.length}자 <= 170`);
const rootFaq = [...indexCode.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
  .map(m => JSON.parse(m[1])).find(x => x['@type'] === 'FAQPage');
assert.ok(rootFaq.mainEntity.length >= 8, '루트 FAQ 8개 이상');
for (const q of rootFaq.mainEntity)
  assert.ok(indexCode.includes(`<dt>${q.name}</dt>`), `루트 FAQ 화면에도 있음: ${q.name}`);
const seenTitles = new Set(), seenDescs = new Set();
for (const cat of data.categories) {
  const html = readFileSync(root + `c/${cat.key}/index.html`, 'utf8');
  const title = html.match(/<title>([^<]*)<\/title>/)[1];
  const desc = html.match(/name="description" content="([^"]*)"/)[1];
  assert.ok(!seenTitles.has(title) && !seenDescs.has(desc), `${cat.key} 제목·설명 중복 없음`);
  seenTitles.add(title); seenDescs.add(desc);
  assert.ok(desc.length <= 175, `${cat.key} 설명 ${desc.length}자 <= 175`);
  for (const token of ['og:locale" content="ko_KR"', 'og:image:height" content="630"', 'twitter:title"',
    'article:modified_time"', '"@type":"BreadcrumbList"', '"@type":"ItemList"', '"@type":"FAQPage"',
    '자주 묻는 질문', '평균 합의도가 비슷한 다른 분야', '이전 카테고리', '다음 카테고리', '../../#faq'])
    assert.ok(html.includes(token), `${cat.key} SEO ${token} 있음`);
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]));
  const itemList = ld.find(x => x['@type'] === 'ItemList');
  assert.equal(itemList.itemListElement.length, cat.rows.length, `${cat.key} ItemList 브랜드 수`);
  const faq = ld.find(x => x['@type'] === 'FAQPage');
  for (const q of faq.mainEntity)
    assert.ok(html.includes(`<dt>${q.name}</dt>`), `${cat.key} FAQ 화면에도 있음: ${q.name}`);
  // 내부링크 대상 카테고리가 실제로 존재하는지
  for (const m of html.matchAll(/href="\.\.\/([a-z0-9-]+)\/"/g))
    assert.ok(data.categories.some(c => c.key === m[1]), `${cat.key} 내부링크 ${m[1]} 존재`);
}
assert.ok(sitemap.includes('xmlns:image=') && sitemap.includes('<image:loc>'), 'sitemap 이미지 확장 있음');
assert.ok(sitemap.includes('<changefreq>weekly</changefreq>'), 'sitemap 주기 있음');
_log();
