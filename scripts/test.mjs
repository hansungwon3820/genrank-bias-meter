// 데이터·코드 무결성 검증. 실행: node scripts/test.mjs
// 실데이터 검사에 더해, 깨진 데이터·빈 카테고리 같은 경계 입력을 임시 폴더에서
// 실제 build.mjs에 넣어 (1) 검증 오류로 멈추고 (2) 기존 산출물을 건드리지
// 않는지까지 확인한다. 임시 폴더 밖(실제 산출물)은 이 테스트가 쓰지 않는다.
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
// 지표 불변식(property) 전수 검사: 공식을 여기서 다시 구현해 전 브랜드에서
// 범위·합·단조성이 깨지지 않는지 본다. 특정 브랜드 예시가 아니라 성질이라
// 다음 주 데이터로 갈아도 그대로 유효하다.
{
  let props = 0;
  const met = cells => {
    const rates = cells.map(c => c.trials ? c.mentions / c.trials : 0);
    const men = cells.map(c => c.mentions), totalM = men.reduce((a, b) => a + b, 0);
    const mx = Math.max(...rates), mn = Math.min(...rates);
    const consensus = mx + mn === 0 ? 0 : Math.round(100 * (1 - (mx - mn) / (mx + mn)));
    const shares = men.map(m => totalM ? m / totalM : 0);
    const hhi = shares.reduce((a, p) => a + p * p, 0);
    const bias = Math.round(100 * Math.max(0, (hhi - 1 / 6) / (5 / 6)));
    const support = rates.filter(r => r >= 0.10).length;
    const mean = rates.reduce((a, b) => a + b, 0) / 6;
    const top = shares.indexOf(Math.max(...shares));
    const restMean = rates.filter((_, i) => i !== top).reduce((a, b) => a + b, 0) / 5;
    const fragility = mean > 0 ? Math.round(100 * Math.max(0, (mean - restMean) / mean)) : 0;
    const robust = Math.round(0.4 * consensus + 0.3 * (support / 6 * 100) + 0.2 * (100 - bias) + 0.1 * (100 - fragility));
    return { rates, totalM, consensus, shares, hhi, bias, support, mean, restMean, fragility, robust, topShare: shares[top] };
  };
  for (const cat of data.categories) for (const row of cat.rows) {
    const m = met(row.cells);
    for (const [label, v] of [['합의도', m.consensus], ['편향도', m.bias], ['무너짐', m.fragility], ['버팀', m.robust]]) {
      assert.ok(v >= 0 && v <= 100, `${row.name} ${label} 범위 ${v}`); props++;
    }
    assert.ok(m.support >= 0 && m.support <= 6, `${row.name} 지지 범위`); props++;
    if (m.totalM > 0) {
      assert.ok(Math.abs(m.shares.reduce((a, b) => a + b, 0) - 1) < 1e-9, `${row.name} 비중 합 1`); props++;
      assert.ok(m.hhi >= 1 / 6 - 1e-9 && m.hhi <= 1, `${row.name} HHI 범위`); props++;
      assert.ok(1 / m.hhi >= 1 && 1 / m.hhi <= 6 + 1e-9, `${row.name} 실효 AI 수 범위`); props++;
    }
    assert.ok(m.mean >= Math.min(...m.rates) - 1e-12 && m.mean <= Math.max(...m.rates) + 1e-12,
      `${row.name} 평균이 최소·최대 사이`); props++;
    // 카테고리 안 trials가 균일하므로 최다 비중 AI를 빼면 평균은 오르지 않는다
    assert.ok(m.restMean <= m.mean + 1e-12, `${row.name} 반사실 평균 비증가`); props++;
    // 단조성: 어느 AI든 언급 1회가 늘면 평균·지지는 줄지 않는다
    row.cells.forEach((c, i) => {
      if (c.mentions >= c.trials) return;
      const bumped = met(row.cells.map((cc, j) => j === i ? { ...cc, mentions: cc.mentions + 1 } : cc));
      assert.ok(bumped.mean >= m.mean && bumped.support >= m.support,
        `${row.name} 언급 증가 단조성 AI${i}`); props++;
    });
    // 합의도 100은 여섯 언급률이 모두 같을 때만 (반올림 허용 오차 0.5/100)
    if (m.consensus === 100)
      assert.ok(Math.max(...m.rates) - Math.min(...m.rates) <= 0.01 * (Math.max(...m.rates) + Math.min(...m.rates)) + 1e-12,
        `${row.name} 합의도 100 조건`); props++;
  }
  console.log(`지표 불변식: 브랜드 ${brands}개, 성질 검사 ${props.toLocaleString('ko-KR')}건 통과`);
}
const apiCode = ['src/genrank-api.mjs', 'scripts/collect.mjs', 'scripts/collect-rankings.mjs', 'scripts/collect-graph.mjs', 'scripts/collect-questions.mjs']
  .map(file => readFileSync(root + file, 'utf8')).join('\n');
for (const ep of ['/models', '/categories', '/matrix', '/rankings', '/graph', '/citations', '/questions'])
  assert.ok(apiCode.includes(ep), `엔드포인트 ${ep} 코드에 있음`);
assert.ok(!JSON.stringify(data).includes('grk_'), '데이터에 API 키 없음');
assert.ok(existsSync(root + 'index.html') && existsSync(root + 'sitemap.xml'));
assert.ok(existsSync(root + 'manifest.webmanifest') && existsSync(root + 'sw.js') && existsSync(root + 'icon-512.png'), 'PWA 파일 있음');
const manifest = JSON.parse(readFileSync(root + 'manifest.webmanifest', 'utf8'));
assert.equal(manifest.display, 'standalone', 'PWA standalone');
assert.ok(readFileSync(root + 'sw.js', 'utf8').includes('data/data.json'), '서비스워커가 데이터 캐시');
const appCode = readFileSync(root + 'app.js', 'utf8');
for (const token of ['fragility', 'robustScore', 'restSupport', 'ciLow', 'counterfactual', 'conditionalStats', 'sourceConcentration', 'seenModel', 'choseongOf', 'suggestBrands', 'storageGet', 'dataStatus', 'decision-check', 'text/csv', 'effectiveAIs', 'familySupport', 'familyConsensus', 'weightedMean', '독립 목소리 검사', '동반자 그늘 지수', '상대 위치', 'simulateExclusion', 'evidenceGrade', 'adjScore', 'adjRank', '합의 보정 순위', '통계적 동률 그룹', 'sim-toggle', 'AI 제외 시뮬레이터', 'AbortController', 'retryLoad', 'unexpected data shape', 'aria-label="${esc(summary)}"', 'extractBrandsFromText', 'runPasteAudit', 'pasteAuditText', '전송·저장 없음'])
  assert.ok(appCode.includes(token), `반사실 검사 ${token} 있음`);
const indexCode = readFileSync(root + 'index.html', 'utf8');
assert.ok(indexCode.includes('무너짐 지수'), '정적 본문에 무너짐 지수 설명 있음');
for (const token of ['부트스트랩 95% 구간', '민감도 분석', '교차 확인율', '한 우물 지수', '한계와 재현 방법', '인과를 증명하지 않습니다', '실효 AI 수', '가족 합의도', '네 가족', '1위라고 여섯 AI가 합의한 건 아닙니다', '같은 브랜드도', '동반자 그늘 지수', '출처 유형', '한 AI만 인용한 곳', '합의 보정 재순위', '합의로 다시 줄 세우면', '통계적 동률입니다', '동률 그룹', '킹메이커 지수', '독주 강도', '단독 지지 브랜드', '합의도 0의 함정', '절사 합의도', '한 곳의 침묵', '공식 점수 감사', '1위는 가장 많이 언급된 브랜드가 아닙니다', '언급 1회당 점수', '점수 역산', 'id="score-audit"'])
  assert.ok(indexCode.includes(token), `정적 본문에 ${token} 있음`);
// 정적 산출물 무결성: 중복 id, 깨진 내부 카테고리 링크, JSON-LD 파싱, sitemap 수
const htmlFiles = ['index.html', 'en/index.html', ...data.categories.map(c => `c/${c.key}/index.html`)];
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
assert.equal((sitemap.match(/<url>/g) || []).length, data.categories.length + 2 + brands, 'sitemap URL 수(루트+영어+카테고리+브랜드)');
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
// 브랜드 착지 페이지: 전 브랜드 파일·canonical·영수증 링크, 루트 예시 칩·SearchAction
for (const cat of data.categories) for (const row of cat.rows) {
  const file = root + `b/${cat.key}/${row.slug}/index.html`;
  assert.ok(existsSync(file), `${cat.key}/${row.slug} 브랜드 페이지 있음`);
}
{
  const sample = readFileSync(root + `b/${data.categories[0].key}/${data.categories[0].rows[0].slug}/index.html`, 'utf8');
  for (const token of ['rel="canonical"', '구매 전 검증 영수증 찍기', 'mentions/trials', '자주 묻는 질문', '"@type":"BreadcrumbList"', '"@type":"FAQPage"'])
    assert.ok(sample.includes(token), `브랜드 페이지 ${token} 있음`);
  const catHtml = readFileSync(root + `c/${data.categories[0].key}/index.html`, 'utf8');
  assert.ok(catHtml.includes(`href="../../b/${data.categories[0].key}/`), '카테고리 표에서 브랜드 페이지로 링크');
}
for (const token of ['example-chip', '예시로 바로 보기', 'verdict-legend', '"@type":"SearchAction"', 'search_term_string'])
  assert.ok(indexCode.includes(token), `루트 동선/검색 ${token} 있음`);
assert.ok(indexCode.indexOf('id="checker"') < indexCode.indexOf('id="toc"'), '검사기가 목차보다 먼저');
for (const token of ['id="paste-audit"', 'id="pasteInput"', 'AI 답변을 통째로 붙여넣어 검사하기', '전송·저장되지 않습니다'])
  assert.ok(indexCode.includes(token), `붙여넣기 검사 ${token} 있음`);

// ── 안정성: 실데이터 경계값·타입 심층 검사 ────────────────────────────────
// build.mjs 사전 검증과 같은 전제를 테스트 쪽에서도 독립으로 확인한다.
// (한쪽만 고쳐 전제가 어긋나는 것을 잡기 위한 이중 검사다.)
{
  const raw = readFileSync(root + 'data/data.json', 'utf8');
  assert.ok(!/:\s*(NaN|Infinity)\b/.test(raw), '데이터 원문에 NaN/Infinity 없음');
  assert.ok(!raw.toLowerCase().includes('</script'), '데이터에 </script> 없음');
  assert.ok(Math.abs(data.models.reduce((a, m) => a + m.weight, 0) - 1) <= 1e-6, '패널 가중치 합 1');
  assert.equal(new Set(data.models.map(m => m.id)).size, 6, '모델 id 중복 없음');
  assert.equal(new Set(data.models.map(m => m.provider)).size, 4, '제공자 네 가족');
  const from = Date.parse(data.window.from_week + 'T00:00:00Z');
  const to = Date.parse(data.window.to_week + 'T00:00:00Z');
  assert.equal(to - from, 21 * 864e5, '측정 구간 최근 4주(21일 간격)');
  for (const f of ['collectedAt', 'rankingsCollectedAt', 'graphCollectedAt', 'questionsCollectedAt'])
    assert.ok(Number.isFinite(Date.parse(data[f])), `${f} 파싱 가능`);
  const modelIds = data.models.map(m => m.id).join(',');
  for (const cat of data.categories) {
    assert.match(cat.key, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `${cat.key} 슬러그 형식(경로 탈출 불가)`);
    assert.equal(cat.surfaces.join(','), modelIds, `${cat.key} surfaces 순서 = 모델 순서`);
    assert.equal(cat.rows.length, 20, `${cat.key} 행 20개(빈/부분 카테고리 아님)`);
    assert.equal(cat.weekStart, data.window.to_week, `${cat.key} weekStart = 구간 종료`);
    assert.equal(new Set(cat.rows.map(r => r.name)).size, 20, `${cat.key} 브랜드 이름 중복 없음`);
    const catTrials = cat.rows[0].cells[0].trials;
    cat.rows.forEach((row, ri) => {
      const id = `${cat.key}/${row.name}`;
      assert.equal(row.rank, ri + 1, `${id} 순위순 정렬`);
      assert.ok(row.prevRank === null || (Number.isSafeInteger(row.prevRank) && row.prevRank > 0), `${id} prevRank`);
      assert.ok(Number.isFinite(row.score) && row.score >= 0, `${id} score 유한`);
      let sumM = 0, sumT = 0;
      for (const c of row.cells) {
        assert.ok(Number.isSafeInteger(c.mentions) && Number.isSafeInteger(c.trials), `${id} 셀 정수`);
        assert.ok(c.trials > 0 && c.mentions >= 0 && c.mentions <= c.trials, `${id} 셀 범위`);
        assert.equal(c.trials, catTrials, `${id} 카테고리 안 trials 균일`);
        sumM += c.mentions; sumT += c.trials;
      }
      assert.equal(row.total.mentions, sumM, `${id} total.mentions 합계`);
      assert.equal(row.total.trials, sumT, `${id} total.trials 합계`);
      assert.ok(Number.isSafeInteger(row.answers) && row.answers >= 0 && row.answers <= sumT, `${id} answers 범위`);
      row.partners.forEach((p, i) => {
        assert.ok(p.answers <= row.answers, `${id} 파트너 동시언급 <= 답변`);
        if (i) assert.ok(row.partners[i - 1].answers >= p.answers, `${id} 파트너 내림차순`);
      });
    });
    assert.equal(cat.citations.answers.length, 6, `${cat.key} 인용 답변 6곳`);
    cat.citations.answers.forEach((a, i) => {
      assert.equal(a.model, data.models[i].id, `${cat.key} 인용 답변 모델 순서`);
      assert.ok(a.cited >= 0 && a.cited <= a.asked, `${cat.key} cited<=asked`);
    });
    assert.ok(cat.citations.domains.length > 0, `${cat.key} 인용 도메인 있음`);
    cat.citations.domains.forEach((d, i) => {
      assert.ok(d.models >= 1 && d.models <= 6 && d.responses > 0, `${cat.key} 도메인 범위`);
      if (i) assert.ok(cat.citations.domains[i - 1].responses >= d.responses, `${cat.key} 도메인 내림차순`);
    });
  }
  // 산출물에 계산 실패 흔적(NaN/undefined)이 값으로 찍히지 않았는지
  for (const file of htmlFiles) {
    const html = readFileSync(root + file, 'utf8');
    assert.ok(!/(?:^|[\s>(])NaN(?:[\s<)%]|$)/.test(html), `${file} NaN 값 없음`);
    assert.ok(!/(?:^|[\s>(])undefined(?:[\s<)]|$)/.test(html), `${file} undefined 값 없음`);
  }
}

// ── 안정성: 깨진 데이터로 실제 빌드를 돌리는 경계 테스트 ──────────────────
// 임시 폴더에 build.mjs와 변형한 data.json, 그리고 기존 산출물 흉내(센티넬)를
// 놓고 실행한다. 깨진 입력은 검증 오류(종료 코드 != 0, '데이터 검증 실패')로
// 멈추고 센티넬이 그대로여야 하며, 극단값이지만 유효한 입력은 NaN 없이
// 빌드돼야 한다.
{
  const buildCode = readFileSync(root + 'scripts/build.mjs', 'utf8');
  // 케이스마다 임시 폴더가 따로라 병렬로 돌려도 서로 간섭하지 않는다.
  const runBuild = async mutate => {
    const dir = mkdtempSync(join(tmpdir(), 'genrank-test-'));
    try {
      mkdirSync(join(dir, 'scripts')); mkdirSync(join(dir, 'data'));
      mkdirSync(join(dir, 'c', 'keep'), { recursive: true });
      mkdirSync(join(dir, 'b', 'keep'), { recursive: true });
      writeFileSync(join(dir, 'scripts', 'build.mjs'), buildCode);
      writeFileSync(join(dir, 'index.html'), 'SENTINEL-INDEX');
      writeFileSync(join(dir, 'sitemap.xml'), 'SENTINEL-SITEMAP');
      writeFileSync(join(dir, 'robots.txt'), 'SENTINEL-ROBOTS');
      writeFileSync(join(dir, 'c', 'keep', 'index.html'), 'SENTINEL-CAT');
      writeFileSync(join(dir, 'b', 'keep', 'index.html'), 'SENTINEL-BRAND');
      const input = mutate(structuredClone(data));
      writeFileSync(join(dir, 'data', 'data.json'),
        typeof input === 'string' ? input : JSON.stringify(input));
      const r = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [join(dir, 'scripts', 'build.mjs')], { cwd: dir });
        let stdout = '', stderr = '';
        const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
        child.stdout.on('data', d => stdout += d);
        child.stderr.on('data', d => stderr += d);
        child.on('error', reject);
        child.on('close', status => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
      });
      const read = p => existsSync(join(dir, p)) ? readFileSync(join(dir, p), 'utf8') : null;
      return { status: r.status, stdout: r.stdout, stderr: r.stderr,
        sentinel: [read('index.html'), read('sitemap.xml'), read('robots.txt'), read('c/keep/index.html'), read('b/keep/index.html')],
        catDirs: existsSync(join(dir, 'c')) ? readdirSync(join(dir, 'c')).length : -1,
        index: read('index.html'), sitemap: read('sitemap.xml') };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const runPool = async (items, fn, limit = 8) => {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
    }));
    return out;
  };
  const SENTINEL = ['SENTINEL-INDEX', 'SENTINEL-SITEMAP', 'SENTINEL-ROBOTS', 'SENTINEL-CAT', 'SENTINEL-BRAND'];
  // [이름, 변형, 오류 메시지에 있어야 할 조각]
  const broken = [
    ['깨진 JSON', () => '{broken', '읽기/파싱 불가'],
    ['최상위 null', () => null, '최상위 값이 객체가 아님'],
    ['최상위 배열', () => [], '최상위 값이 객체가 아님'],
    ['빈 카테고리 목록', d => (d.categories = [], d), '카테고리 수 < 70'],
    ['부분 수집(카테고리 10개)', d => (d.categories = d.categories.slice(0, 10), d), '부분 수집 의심'],
    ['빈 카테고리(rows=[])', d => (d.categories[0].rows = [], d), '행 수 != 20'],
    ['행 19개', d => (d.categories[0].rows.pop(), d), '행 수 != 20'],
    ['카테고리 key 중복', d => (d.categories[1].key = d.categories[0].key, d), '카테고리 중복'],
    ['key 경로 탈출', d => (d.categories[0].key = '../escape', d), '슬러그 형식 아님'],
    ['브랜드 slug 경로 탈출', d => (d.categories[0].rows[0].slug = '../escape', d), 'slug 이상'],
    ['모델 5곳', d => (d.models.pop(), d), '모델 수 != 6'],
    ['가중치 합 깨짐', d => (d.models[0].weight = 0.9, d), '패널 가중치 합 != 1'],
    ['제공자 가족 수 변화', d => (d.models[5].provider = 'NewCo', d), '제공자 가족 수 != 4'],
    ['surfaces 순서 뒤바뀜', d => (d.categories[0].surfaces.reverse(), d), 'surfaces 순서'],
    ['mentions>trials', d => (d.categories[0].rows[0].cells[0].mentions = 9999, d), 'mentions/trials 이상'],
    ['mentions 소수', d => (d.categories[0].rows[0].cells[0].mentions = 1.5, d), 'mentions/trials 이상'],
    ['mentions 문자열', d => (d.categories[0].rows[0].cells[0].mentions = '3', d), 'mentions/trials 이상'],
    ['mentions 음수', d => (d.categories[0].rows[0].cells[0].mentions = -1, d), 'mentions/trials 이상'],
    ['trials 0', d => { const c = d.categories[0].rows[0].cells[0]; c.trials = 0; c.mentions = 0; return d; }, 'mentions/trials 이상'],
    ['셀 5개', d => (d.categories[0].rows[0].cells.pop(), d), 'cells 수 != 6'],
    ['trials 불균일', d => { const r = d.categories[0].rows[0]; r.cells[0].trials++; r.total.trials++; return d; }, 'trials가 카테고리 공통값과 다름'],
    ['total.mentions 불일치', d => (d.categories[0].rows[0].total.mentions++, d), 'total 불일치'],
    ['total.trials 불일치', d => (d.categories[0].rows[0].total.trials++, d), 'total 불일치'],
    ['total 없음', d => (delete d.categories[0].rows[0].total, d), 'total 불일치'],
    ['순위 뒤바뀜', d => { const r = d.categories[0].rows; [r[0].rank, r[1].rank] = [r[1].rank, r[0].rank]; return d; }, 'rank가 행 순서와 다름'],
    ['prevRank 0', d => (d.categories[0].rows[0].prevRank = 0, d), 'prevRank 이상'],
    ['prevRank 소수', d => (d.categories[0].rows[0].prevRank = 1.5, d), 'prevRank 이상'],
    ['prevRank 전부 null(순위 수집 실패)', d => { d.categories.forEach(c => c.rows.forEach(r => r.prevRank = null)); return d; }, 'rankings 부분 수집 의심'],
    ['score 문자열', d => (d.categories[0].rows[0].score = 'high', d), 'score 이상'],
    ['브랜드 이름 공백', d => (d.categories[0].rows[0].name = '  ', d), 'name 이상'],
    ['브랜드 이름 중복', d => (d.categories[0].rows[1].name = d.categories[0].rows[0].name, d), '브랜드 이름 중복'],
    ['window 없음', d => (delete d.window, d), 'window.from_week/to_week'],
    ['window 역전', d => ([d.window.from_week, d.window.to_week] = [d.window.to_week, d.window.from_week], d), '최근 4주'],
    ['없는 날짜(2월 30일)', d => (d.window.to_week = '2026-02-30', d), 'window.from_week/to_week'],
    ['수집 시각 깨짐', d => (d.collectedAt = '어제', d), 'collectedAt 수집 시각'],
    ['수집 시각 누락(부분 수집)', d => (delete d.graphCollectedAt, d), 'graphCollectedAt 수집 시각'],
    ['methodology 없음', d => (delete d.methodology, d), 'methodology'],
    ['source 다름', d => (d.source = 'Elsewhere', d), 'source가 GenRank.com이 아님'],
    ['질문 텍스트 비어 있음', d => (d.categories[0].questionTexts = [], d), 'questionTexts'],
    ['인용 도메인 비어 있음', d => (d.categories[0].citations.domains = [], d), 'citations.domains 비어 있음'],
    ['인용 cited>asked', d => (d.categories[0].citations.answers[0].cited = 9999, d), 'citations.answers[0] 이상'],
    ['인용 주 불일치', d => (d.categories[0].citations.weekStart = d.categories[0].previousWeek, d), 'citations.weekStart'],
    ['카테고리 주 불일치', d => (d.categories[0].weekStart = d.categories[0].previousWeek, d), 'weekStart가 window.to_week와 다름'],
    ['파트너 동시언급 초과', d => { const r = d.categories[0].rows[0]; r.partners[0].answers = r.answers + 1; return d; }, 'partners[0] 이상'],
    ['brands 너무 적음', d => (d.categories[0].brands = 3, d), 'brands 이상'],
    ['url 다른 호스트', d => (d.categories[0].url = 'https://example.com/c/' + d.categories[0].key, d), 'url 이상'],
    ['API 키 섞임', d => (d.categories[0].rows[0].name = 'grk_testsecret', d), 'API 키로 보이는 문자열'],
    ['</script> 섞임', d => (d.categories[0].rows[0].name = 'x</script><script>alert(1)', d), '</script> 문자열 포함'],
  ];
  const brokenResults = await runPool(broken, ([, mutate]) => runBuild(mutate));
  broken.forEach(([name, , needle], i) => {
    const r = brokenResults[i];
    assert.notEqual(r.status, 0, `${name}: 빌드 실패해야 함`);
    assert.ok(r.stderr.includes('데이터 검증 실패'), `${name}: 검증 오류 메시지 (${r.stderr.slice(0, 200)})`);
    assert.ok(r.stderr.includes(needle), `${name}: 오류에 "${needle}" 포함 (${r.stderr.slice(0, 300)})`);
    assert.ok(!r.stdout.includes('built:'), `${name}: built 로그 없음`);
    assert.deepEqual(r.sentinel, SENTINEL, `${name}: 기존 산출물 무변경`);
    assert.equal(r.catDirs, 1, `${name}: c/ 무변경(센티넬만)`);
  });
  // 오류 메시지가 비밀값을 그대로 찍지 않는지
  const secretCase = brokenResults[broken.findIndex(([name]) => name === 'API 키 섞임')];
  assert.ok(!secretCase.stderr.includes('grk_testsecret'), '검증 오류에 API 키 값 노출 없음');

  // 유효한 극단값은 빌드되고 NaN/undefined가 찍히지 않아야 한다.
  const okCases = [
    ['원본 그대로', d => d],
    ['한 브랜드 언급 0회', d => { const r = d.categories[0].rows[19];
      r.cells.forEach(c => c.mentions = 0); r.total.mentions = 0; r.answers = 0; r.partners = []; return d; }],
    ['한 브랜드 전 AI 만점', d => { const r = d.categories[0].rows[0];
      r.cells.forEach(c => c.mentions = c.trials); r.total.mentions = r.total.trials; return d; }],
    ['한 AI만 전부 언급', d => { const r = d.categories[0].rows[0];
      r.cells.forEach((c, i) => c.mentions = i === 0 ? c.trials : 0);
      r.total.mentions = r.cells[0].trials; return d; }],
    ['HTML 특수문자 브랜드명', d => (d.categories[0].rows[0].name = '<b>&"\'테스트', d)],
  ];
  const okResults = await runPool(okCases, ([, mutate]) => runBuild(mutate));
  okCases.forEach(([name], i) => {
    const r = okResults[i];
    assert.equal(r.status, 0, `${name}: 빌드 성공해야 함 (${r.stderr.slice(0, 300)})`);
    assert.ok(r.stdout.includes('built:'), `${name}: built 로그`);
    assert.equal(r.catDirs, data.categories.length, `${name}: 카테고리 페이지 수`);
    assert.equal((r.sitemap.match(/<url>/g) || []).length, data.categories.length + 2 + brands, `${name}: sitemap URL 수`);
    assert.ok(!/(?:^|[\s>(])NaN(?:[\s<)%]|$)/.test(r.index), `${name}: NaN 값 없음`);
    assert.ok(!/(?:^|[\s>(])undefined(?:[\s<)]|$)/.test(r.index), `${name}: undefined 값 없음`);
    if (name.includes('HTML 특수문자'))
      assert.ok(r.index.includes('&lt;b&gt;&amp;&quot;&#39;테스트'), '브랜드명 HTML 이스케이프');
  });
  console.log(`안정성 경계: 깨진 입력 ${broken.length}종 거부+산출물 무변경, 유효 극단값 ${okCases.length}종 빌드 확인`);
}
// 내부 링크 무결성: 생성 페이지 전부(루트·영어·카테고리·브랜드)의 상대
// 링크와 #조각이 실제 파일·id를 가리키는지 검사한다. 깨진 착지 페이지는
// 검색 유입을 그대로 버리는 것이라 빌드 산출물 전체를 대상으로 한다.
{
  const BASE_URL = 'https://hansungwon3820.github.io/genrank-bias-meter/';
  const pages = ['index.html', 'en/index.html',
    ...data.categories.map(c => `c/${c.key}/index.html`),
    ...data.categories.flatMap(c => c.rows.map(r => `b/${c.key}/${r.slug}/index.html`))];
  const idCache = new Map();
  const idsOf = file => {
    if (!idCache.has(file)) {
      const html = existsSync(root + file) ? readFileSync(root + file, 'utf8') : '';
      idCache.set(file, new Set([...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1])));
    }
    return idCache.get(file);
  };
  let linkChecks = 0;
  for (const page of pages) {
    const html = readFileSync(root + page, 'utf8');
    const dir = page.includes('/') ? page.slice(0, page.lastIndexOf('/') + 1) : '';
    for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      let href = m[1].replace(/&amp;/g, '&');
      if (/^(data:|mailto:|tel:|javascript:)/.test(href)) continue;
      let absolute = false;
      if (href.startsWith(BASE_URL)) { href = href.slice(BASE_URL.length) || './'; absolute = true; }
      else if (/^https?:\/\//.test(href) || href.startsWith('//')) continue;
      const [pathQuery, frag] = href.split('#');
      const path = pathQuery.split('?')[0];
      let target = page;
      if (path) {
        const joined = absolute ? path : path.startsWith('/') ? path.replace(/^\/genrank-bias-meter\//, '') : dir + path;
        const parts = [];
        for (const seg of joined.split('/')) {
          if (seg === '..') parts.pop();
          else if (seg && seg !== '.') parts.push(seg);
        }
        target = parts.join('/');
        if (path.endsWith('/') || target === '') target = (target ? target + '/' : '') + 'index.html';
        try { target = decodeURIComponent(target); } catch { /* 그대로 검사 */ }
      }
      linkChecks++;
      assert.ok(existsSync(root + target), `${page} 링크 대상 없음: ${m[1]} -> ${target}`);
      if (frag && target.endsWith('.html'))
        assert.ok(idsOf(target).has(decodeURIComponent(frag)), `${page} 조각 대상 없음: ${m[1]}`);
    }
  }
  console.log(`내부 링크 무결성: 페이지 ${pages.length}개, 링크 ${linkChecks}건 전부 대상 있음`);
}
_log();
