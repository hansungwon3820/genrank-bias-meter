// app.js 실행 테스트: 브라우저 영수증 숫자가 정적 페이지·독립 재계산과
// 어긋나지 않는지, DOM 없이 VM으로 app.js를 실제로 실행해 전 브랜드 대조한다.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(readFileSync(join(root, 'data/data.json'), 'utf8'));
const code = readFileSync(join(root, 'app.js'), 'utf8');

const el = () => null;
const sandbox = {
  console, URL, URLSearchParams, setTimeout, clearTimeout, requestAnimationFrame: fn => fn(),
  document: {
    querySelector: el, querySelectorAll: () => [], getElementById: el, addEventListener: () => {},
    createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {} }),
    body: { appendChild: () => {} }, currentScript: { src: 'https://example.test/app.js?v=test' },
    activeElement: null,
  },
  window: { matchMedia: () => ({ matches: false }), addEventListener: () => {} },
  location: { search: '', hash: '', href: 'https://example.test/', origin: 'https://example.test', pathname: '/' },
  history: { replaceState: () => {} },
  navigator: {},
  localStorage: { getItem: () => null, setItem: () => {} },
  IntersectionObserver: class { observe() {} },
  fetch: () => Promise.reject(new Error('no network in test')),
  AbortController,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(code + `
;globalThis.__api = { metrics, verdict, decisionGuide, decisionGuideHTML, receiptText, compareText, twoAxisHTML, crossCheckPrompt, relativeSupport, multiCompareHTML, multiCompareWinner, expiryStampHTML, expiryCounts, pasteAuditText, watchExportJSON, parseWatchImport, mergeWatchImport, explorerRows, explorerRowHTML, explorerCSV, explorerStateFromParams, explorerParamsFromState, worksheetLines,
  setData(d) { DATA = d; MODELS = d.models;
    ALL = d.categories.flatMap(cat => cat.rows.map(row => ({ cat, row, m: metrics(row) })));
    for (const cat of d.categories) {
      const items = ALL.filter(x => x.cat.key === cat.key)
        .sort((a, b) => b.m.adjScore - a.m.adjScore || b.m.mean - a.m.mean);
      items.forEach((x, i) => { x.adjRank = i + 1; x.adjGap = x.adjRank - x.row.rank; });
    }
    return ALL; } };`, sandbox, { filename: 'app.js' });

const api = sandbox.__api;
assert.ok(api, 'app.js API 노출');
const ALL = api.setData(data);
assert.equal(ALL.length, 1440, '브랜드 1440개');

// 독립 재계산과 전수 대조
let checked = 0;
for (const cat of data.categories) for (const row of cat.rows) {
  const rates = row.cells.map(c => c.mentions / c.trials);
  const mentions = row.cells.map(c => c.mentions);
  const totalM = mentions.reduce((a, b) => a + b, 0);
  const mx = Math.max(...rates), mn = Math.min(...rates);
  const consensus = mx + mn === 0 ? 0 : Math.round(100 * (1 - (mx - mn) / (mx + mn)));
  const shares = mentions.map(m => totalM ? m / totalM : 0);
  const hhi = shares.reduce((a, p) => a + p * p, 0);
  const bias = Math.round(100 * Math.max(0, (hhi - 1 / 6) / (5 / 6)));
  const support = rates.filter(r => r >= 0.10).length;
  const m = api.metrics(row);
  assert.equal(m.consensus, consensus, `${row.name} 합의도`);
  assert.equal(m.bias, bias, `${row.name} 편향도`);
  assert.equal(m.support, support, `${row.name} 지지`);
  assert.equal(m.totalM, totalM, `${row.name} 총 언급`);
  assert.ok(Number.isFinite(m.robustScore) && Number.isFinite(m.fragility), `${row.name} 유한값`);
  checked++;
}
// 행동 가이드·2축 요약이 전 브랜드에서 예외 없이 생성되는지
const expiryShortByLevel = { go: '다음 주 측정까지', hold: '이미 만료에 가까움',
  check: '다음 측정 전까지만', compare: '다음 측정 전까지만' };
const guideLevelsSeen = new Set();
for (const item of ALL) {
  const guide = api.decisionGuide(item);
  guideLevelsSeen.add(guide.level);
  assert.ok(['hold', 'check', 'compare', 'go'].includes(guide.level), `${item.row.name} 가이드 단계`);
  // 추천 유효기간: 단계와 문구가 맞물리고 화면 영수증 HTML에도 찍히는지
  assert.equal(guide.expiryShort, expiryShortByLevel[guide.level], `${item.row.name} 유효기간 짧은 문구`);
  assert.ok(guide.expiry.startsWith(guide.expiryShort.replace('이미 만료에 가까움', '이미 만료에 가깝습니다')),
    `${item.row.name} 유효기간 긴 문구`);
  const guideHTML = api.decisionGuideHTML(item, { alts: [], stronger: false }, guide);
  assert.ok(guideHTML.includes(`추천 유효기간:</strong> ${guide.expiry}`), `${item.row.name} 영수증 유효기간 스탬프`);
  const html = api.twoAxisHTML(item, guide);
  assert.ok(html.includes('언급 수준') && html.includes('합의 수준'), `${item.row.name} 2축 요약`);
  assert.ok(!html.includes('NaN') && !html.includes('undefined'), `${item.row.name} 2축 NaN 없음`);
  const prompt = api.crossCheckPrompt(item.row.name, item.cat);
  assert.ok(prompt.includes(item.row.name) && !prompt.includes('undefined'), `${item.row.name} 교차검증 질문 생성`);
  if (item.cat.questionTexts?.[0]) assert.ok(prompt.includes(item.cat.questionTexts[0]), `${item.row.name} 카테고리 실제 질문 포함`);
}
assert.equal(guideLevelsSeen.size, 4, '가이드 단계 네 가지 모두 등장');
// 공유 텍스트에도 다음 행동·추천 유효기간이 남는지 (카테고리마다 첫 브랜드 표본)
for (const cat of data.categories) {
  const item = ALL.find(x => x.cat.key === cat.key);
  const guide = api.decisionGuide(item);
  const text = api.receiptText(item);
  assert.ok(text.includes(`다음 행동: ${guide.next}`), `${item.row.name} 공유 텍스트 다음 행동`);
  assert.ok(text.includes(`추천 유효기간: ${guide.expiry}`), `${item.row.name} 공유 텍스트 유효기간`);
  assert.ok(!text.includes('NaN') && !text.includes('undefined'), `${item.row.name} 공유 텍스트 NaN 없음`);
  const other = ALL.filter(x => x.cat.key === cat.key)[1];
  const cmp = api.compareText(item, other);
  assert.ok(cmp.includes('추천 유효기간:') && cmp.includes(guide.expiryShort)
    && cmp.includes(api.decisionGuide(other).expiryShort), `${cat.name} 비교 텍스트 유효기간`);
}
// 상대 지지: 카테고리 평균 언급률 기준 독립 재계산과 전 브랜드 대조
for (const item of ALL) {
  const items = ALL.filter(x => x.cat.key === item.cat.key);
  const catMean = items.reduce((a, x) => a + x.m.mean, 0) / items.length;
  assert.equal(api.relativeSupport(item), item.m.rates.filter(r => r >= catMean).length,
    `${item.row.name} 상대 지지`);
}
// 후보 3~4개 비교: 같은 카테고리 상위 4개로 표·승자·NaN 없음을 검사한다.
for (const cat of data.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key).slice(0, 4);
  const html = api.multiCompareHTML(items);
  assert.ok(html.includes('후보 4개 비교 영수증') && !html.includes('NaN') && !html.includes('undefined'), `${cat.name} 4개 비교`);
  const winner = api.multiCompareWinner(items);
  if (winner) assert.ok(items.every(x => winner.m.robustScore >= x.m.robustScore), `${cat.name} 비교 승자 버팀 최대`);
  const html3 = api.multiCompareHTML(items.slice(0, 3));
  assert.ok(html3.includes('후보 3개 비교 영수증'), `${cat.name} 3개 비교`);
  // 화면 비교 영수증에도 유효기간 스탬프가 후보마다 찍히는지
  for (const x of items.slice(0, 3))
    assert.ok(html3.includes(`${x.row.name} — ${api.decisionGuide(x).expiryShort}`),
      `${cat.name} ${x.row.name} 비교 화면 유효기간`);
  const stamp = api.expiryStampHTML(items.slice(0, 2));
  assert.ok(stamp.includes('추천 유효기간:') && items.slice(0, 2).every(x =>
    stamp.includes(`${x.row.name} — ${api.decisionGuide(x).expiryShort}`)), `${cat.name} 유효기간 스탬프 헬퍼`);
  const ec = api.expiryCounts(items);
  assert.equal(ec.hold + ec.mid + ec.go, items.length, `${cat.name} 유효기간 분포 합`);
  assert.equal(ec.hold, items.filter(x => api.decisionGuide(x).level === 'hold').length,
    `${cat.name} 유효기간 만료 임박 수`);
  // 붙여넣기 결과 텍스트에도 분포와 브랜드별 유효기간이 남는지
  const pasteText = api.pasteAuditText(items.slice(0, 3).map(item => ({ item, dup: 1 })));
  assert.ok(pasteText.includes('추천 유효기간: 이미 만료에 가까움'), `${cat.name} 붙여넣기 텍스트 분포`);
  for (const x of items.slice(0, 3))
    assert.ok(pasteText.includes(`유효기간 ${api.decisionGuide(x).expiryShort}`),
      `${cat.name} ${x.row.name} 붙여넣기 텍스트 유효기간`);
}
// 보관함 내보내기·가져오기: 왕복, 깨진 입력 거부, 중복 병합, 스냅샷 정제
{
  const list = [{ name: '푸들', cat: 'animals-dogs', snap: { consensus: 70, rank: 1, verdict: '대체로 합의', window: '2026-12-20' } },
    { name: '레고', cat: null, snap: null }];
  const back = api.parseWatchImport(api.watchExportJSON(list, '2026-12-20'));
  assert.equal(JSON.stringify(back), JSON.stringify(list), '보관함 왕복');
  assert.equal(api.parseWatchImport('not json'), null, '깨진 JSON 거부');
  assert.equal(api.parseWatchImport('{"items": 3}'), null, 'items 아님 거부');
  const dirty = api.parseWatchImport(JSON.stringify({ items: [
    { name: '', cat: 'x' }, { name: '정상', cat: 'bad cat!', snap: { consensus: '높음', rank: 1 } },
    { name: '스냅', cat: 'a-b', snap: { consensus: 50, rank: 3, verdict: '의견 갈림', window: '2026-12-20' } }] }));
  assert.equal(dirty.length, 2, '빈 이름 제외');
  assert.equal(dirty[0].cat, null, '이상한 카테고리 제거');
  assert.equal(dirty[0].snap, null, '숫자 아닌 스냅샷 제거');
  const merged = api.mergeWatchImport(list, [...list, { name: '새것', cat: 'x', snap: null }]);
  assert.equal(merged.length, 3, '중복 병합 방지');
}
// 전체 브랜드 탐색기: 필터 총합·정렬 순서·원본 병기를 독립 재계산과 대조
{
  const all = api.explorerRows(ALL, {});
  assert.equal(all.total, 1440, '탐색기 전체 수');
  assert.equal(all.rows.length, 50, '탐색기 표시 상한');
  for (let i = 1; i < all.rows.length; i++)
    assert.ok(all.rows[i-1].m.robustScore >= all.rows[i].m.robustScore, '탐색기 버팀 내림차순');
  const solo = api.explorerRows(ALL, { verdictText: '한 AI만 밉니다' });
  assert.equal(solo.total, ALL.filter(x => api.verdict(x.m)[0] === '한 AI만 밉니다').length, '탐색기 판정 필터');
  const sup6 = api.explorerRows(ALL, { minSupport: 6, sort: 'consensus' });
  assert.ok(sup6.rows.every(x => x.m.support === 6), '탐색기 지지 필터');
  for (let i = 1; i < sup6.rows.length; i++)
    assert.ok(sup6.rows[i-1].m.consensus >= sup6.rows[i].m.consensus, '탐색기 합의도 정렬');
  const rootName = ALL[0].cat.rootName;
  assert.equal(api.explorerRows(ALL, { root: rootName }).total,
    ALL.filter(x => x.cat.rootName === rootName).length, '탐색기 분야 필터');
  // 결정 프리셋: 개수를 독립 조건으로 다시 세어 대조
  assert.equal(api.explorerRows(ALL, { preset: 'safe' }).total,
    ALL.filter(x => x.m.support >= 5 && x.m.fragility <= 10 && x.m.consensus >= 50).length, '프리셋 안전 후보');
  assert.equal(api.explorerRows(ALL, { preset: 'hidden' }).total,
    ALL.filter(x => x.row.rank >= 11 && x.m.consensus >= 80).length, '프리셋 숨은 합의');
  const risk = api.explorerRows(ALL, { preset: 'risk' });
  assert.equal(risk.total, ALL.filter(x => x.m.fragility >= 40).length, '프리셋 흔들릴 위험');
  assert.ok(risk.rows.every(x => x.m.fragility >= 40), '프리셋 위험 조건');
  assert.equal(api.explorerRows(ALL, { preset: '없는프리셋' }).total, 1440, '모르는 프리셋은 무시');
  const csv = api.explorerCSV(api.explorerRows(ALL, { preset: 'hidden', limit: ALL.length }).rows);
  const csvLines = csv.replace(/^\ufeff/, '').split('\n');
  assert.equal(csvLines.length, 1 + api.explorerRows(ALL, { preset: 'hidden' }).total, '탐색기 CSV 행 수(상한 무관)');
  assert.ok(csvLines[0].startsWith('"brand","root","category"'), '탐색기 CSV 머리글');
  const commaBrand = ALL.find(x => x.row.name.includes(','));
  assert.ok(api.explorerCSV([commaBrand]).includes(`"${commaBrand.row.name}"`), '쉼표 브랜드명 따옴표 처리');
  assert.ok(!csv.includes('NaN') && !csv.includes('undefined'), '탐색기 CSV NaN 없음');
  assert.ok(csv.includes('"guideLevel","expiry"'), '탐색기 CSV 유효기간 열');
  const html = api.explorerRowHTML(all.rows[0]);
  assert.ok(html.includes(api.decisionGuide(all.rows[0]).expiryShort), '탐색기 행 유효기간');
  assert.ok(html.includes(all.rows[0].m.mentions.join('·') + '/' + all.rows[0].row.cells[0].trials), '탐색기 원본 mentions 병기');
  assert.ok(!html.includes('NaN') && !html.includes('undefined'), '탐색기 NaN 없음');
}
// 탐색기 주소 상태: 왕복 복원, 기본값 생략, 깨진 값 거부
{
  const state = { q: '레고', root: ALL[0].cat.rootName, verdictText: '대체로 합의',
    minSupport: 5, sort: 'consensus', preset: 'safe' };
  const back = api.explorerStateFromParams(api.explorerParamsFromState(state));
  assert.equal(JSON.stringify(back), JSON.stringify(state), '탐색기 주소 상태 왕복');
  assert.equal(api.explorerParamsFromState({ q: '', root: '', verdictText: '',
    minSupport: 0, sort: 'robust', preset: '' }).toString(), '', '기본 조건은 주소에 안 담김');
  const dirty = api.explorerStateFromParams(new URLSearchParams(
    'exsupport=99&exsort=evil&expreset=evil&exq=' + '가'.repeat(200)));
  assert.equal(dirty.minSupport, 0, '이상한 지지 값 거부');
  assert.equal(dirty.sort, 'robust', '이상한 정렬 값 거부');
  assert.equal(dirty.preset, '', '이상한 프리셋 거부');
  assert.equal(dirty.q.length, 60, '검색어 길이 제한');
  // 복원한 조건으로 실제 필터가 같은 결과를 내는지
  assert.equal(api.explorerRows(ALL, back).total, api.explorerRows(ALL, state).total,
    '복원 조건 필터 결과 동일');
}
// 계산 워크시트: 전 브랜드에서 대입 결과가 지표와 일치하고 NaN이 없는지
for (const item of ALL) {
  const lines = api.worksheetLines(item);
  assert.equal(lines.length, 6, `${item.row.name} 워크시트 줄 수`);
  const joined = lines.join('\n');
  assert.ok(joined.includes(`= ${item.m.consensus}`) || joined.includes('합의도 = 0'), `${item.row.name} 워크시트 합의도`);
  assert.ok(joined.endsWith(`= ${item.m.robustScore}`), `${item.row.name} 워크시트 버팀`);
  assert.ok(joined.includes(`${item.m.mentions[0]}/${item.row.cells[0].trials}`), `${item.row.name} 워크시트 원본`);
  assert.ok(!joined.includes('NaN') && !joined.includes('undefined'), `${item.row.name} 워크시트 NaN 없음`);
}
// 잭나이프 합의도 전 브랜드 독립 재계산
for (const item of ALL) {
  const cs = item.m.rates.map((_, i) => {
    const rest = item.m.rates.filter((_, j) => j !== i);
    const rMax = Math.max(...rest), rMin = Math.min(...rest);
    return rMax + rMin === 0 ? 0 : Math.round(100 * (1 - (rMax - rMin) / (rMax + rMin)));
  });
  assert.equal(item.m.jackRange, Math.max(...cs) - Math.min(...cs), `${item.row.name} 잭나이프 범위`);
  assert.equal(item.m.jackMax, Math.max(...cs), `${item.row.name} 잭나이프 최대`);
}
console.log(`app.js 실행 테스트 통과: 브랜드 ${checked}개 지표 독립 재계산 일치, 행동 가이드·2축 요약·교차검증 질문 전수 생성`);
