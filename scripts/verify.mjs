// 재현성 검증: data/data.json의 원시값(cells의 mentions/trials)만으로 모든 지표를
// 독립 재계산해, (1) data.json에 저장된 합계(total)와 (2) 정적 화면(index.html,
// c/{key}/·b/{cat}/{slug}/index.html)에 찍힌 숫자와 나란히 대조한다. app.js·build.mjs의 metrics를
// import하지 않고 README의 공식대로 여기서 다시 구현하므로, 두 구현이 어긋나면 잡힌다.
// 실행: npm run verify   (또는 node scripts/verify.mjs)
// 불일치가 하나라도 있으면 목록을 출력하고 종료 코드 1로 끝난다.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = JSON.parse(readFileSync(join(root, 'data/data.json'), 'utf8'));
const MODELS = DATA.models;
const N = MODELS.length;

let checks = 0;
const mismatches = [];
// eq(label, 저장/화면값, 원본에서 재계산한 값)
function eq(label, shown, recomputed) {
  checks++;
  if (String(shown) !== String(recomputed))
    mismatches.push(`${label}: 저장/화면=${shown} vs 재계산=${recomputed}`);
}
function near(label, shown, recomputed, eps = 1e-9) {
  checks++;
  if (!(Math.abs(shown - recomputed) <= eps))
    mismatches.push(`${label}: 저장/화면=${shown} vs 재계산=${recomputed}`);
}
const pct = r => Math.round(r * 100) + '%'; // 화면 표기 규칙 (app.js·build.mjs와 동일)
// 행동 가이드 단계 독립 재계산(app.js decisionGuide 임계값): 카테고리 핵심발견
// 유효기간 분포·og 대체텍스트·브랜드 착지 스탬프가 같은 분포인지 대조한다.
const guideLevelOfV = m => {
  const fails = (m.support <= 2) + (m.familySupport <= 1) + (m.fragility >= 30 || m.topShare >= 0.5);
  return (m.support <= 1 || (m.topShare >= 0.5 && m.support <= 2) || fails >= 2) ? 'hold'
    : (m.support >= 5 && m.familySupport >= 3 && m.fragility < 25 && m.robustScore >= 65 && fails === 0) ? 'go'
    : (m.support >= 4 && m.familySupport >= 2 && m.fragility < 30) ? 'compare' : 'check';
};

// ── 독립 재계산 (원시 cells + models의 provider/weight만 사용) ──────────────
function recompute(row) {
  const rates = row.cells.map(c => (c.trials > 0 ? c.mentions / c.trials : 0));
  const mentions = row.cells.map(c => c.mentions);
  const totalM = mentions.reduce((a, b) => a + b, 0);
  const trials = row.cells.reduce((a, c) => a + c.trials, 0);
  const max = Math.max(...rates), min = Math.min(...rates);
  const consensus = max + min === 0 ? 0 : Math.round(100 * (1 - (max - min) / (max + min)));
  const shares = mentions.map(m => (totalM > 0 ? m / totalM : 0));
  const hhi = shares.reduce((a, p) => a + p * p, 0);
  const bias = Math.round(100 * Math.max(0, (hhi - 1 / N) / (1 - 1 / N)));
  const support = rates.filter(r => r >= 0.10).length;
  const topIdx = shares.indexOf(Math.max(...shares));
  const mean = rates.reduce((a, b) => a + b, 0) / N;
  const rest = rates.filter((_, i) => i !== topIdx);
  const restMean = rest.reduce((a, b) => a + b, 0) / rest.length;
  const restSupport = rest.filter(r => r >= 0.10).length;
  const rMax = Math.max(...rest), rMin = Math.min(...rest);
  const restConsensus = rMax + rMin === 0 ? 0 : Math.round(100 * (1 - (rMax - rMin) / (rMax + rMin)));
  const fragility = mean > 0 ? Math.round(100 * Math.max(0, (mean - restMean) / mean)) : 0;
  const pooledRate = trials > 0 ? totalM / trials : 0;
  const z = 1.96, t = Math.max(trials, 1);
  const denom = 1 + (z * z) / t;
  const centre = (pooledRate + (z * z) / (2 * t)) / denom;
  const half = trials > 0 ? (z * Math.sqrt((pooledRate * (1 - pooledRate) + (z * z) / (4 * trials)) / trials)) / denom : 0;
  const robustScore = Math.round(0.4 * consensus + 0.3 * ((support / N) * 100) + 0.2 * (100 - bias) + 0.1 * (100 - fragility));
  const familyNames = [...new Set(MODELS.map(m => m.provider))];
  const familyRates = familyNames.map(f => {
    const idx = MODELS.map((m, i) => (m.provider === f ? i : -1)).filter(i => i >= 0);
    return idx.reduce((a, i) => a + rates[i], 0) / idx.length;
  });
  const fMax = Math.max(...familyRates), fMin = Math.min(...familyRates);
  const familyConsensus = fMax + fMin === 0 ? 0 : Math.round(100 * (1 - (fMax - fMin) / (fMax + fMin)));
  const familySupport = familyRates.filter(r => r >= 0.10).length;
  const effectiveAIs = hhi > 0 ? 1 / hhi : 0;
  const weightedMean = rates.reduce((a, r, i) => a + r * (MODELS[i].weight || 0), 0);
  const adjScore = (mean * robustScore) / 100;
  const verdict =
    shares[topIdx] >= 0.5 && support <= 2 ? '한 AI만 밉니다'
    : consensus >= 80 && support === N ? '여섯 AI 합의'
    : support >= 5 ? '대체로 합의'
    : bias >= 35 ? '한쪽으로 쏠림' : '의견 갈림';
  return { rates, mentions, shares, hhi, totalM, trials, max, min, consensus, bias, support,
    topIdx, topShare: shares[topIdx], mean, restMean, restSupport, restConsensus, fragility,
    pooledRate, ciLow: Math.max(0, centre - half), ciHigh: Math.min(1, centre + half),
    robustScore, familyNames, familyRates, familyConsensus, familySupport,
    effectiveAIs, weightedMean, adjScore, verdict };
}

// ── 1) 저장값 대조: 원시 cells 합계 vs row.total, 순서·범위 무결성 ─────────
near('패널 가중치 합', MODELS.reduce((a, m) => a + m.weight, 0), 1, 1e-9);
const ALL = [];
for (const cat of DATA.categories) {
  // cells[i]가 models[i]의 값이라는 전제: 카테고리 surfaces 순서가 패널 순서와 같아야 한다.
  eq(`${cat.key} surfaces 순서`, cat.surfaces.join(','), MODELS.map(m => m.id).join(','));
  const ranks = cat.rows.map(r => r.rank).sort((a, b) => a - b);
  eq(`${cat.key} 순위 1..${cat.rows.length}`, ranks.join(','), cat.rows.map((_, i) => i + 1).join(','));
  for (const row of cat.rows) {
    const m = recompute(row);
    ALL.push({ cat, row, m });
    const id = `${cat.key}/${row.name}`;
    eq(`${id} cells 수`, row.cells.length, N);
    eq(`${id} total.mentions = Σmentions`, row.total.mentions, m.totalM);
    eq(`${id} total.trials = Σtrials`, row.total.trials, m.trials);
    row.cells.forEach((c, i) => {
      checks++;
      if (!Number.isInteger(c.mentions) || !Number.isInteger(c.trials) || c.mentions < 0 || c.trials < 0 || c.mentions > c.trials)
        mismatches.push(`${id} cells[${i}](${MODELS[i].name}): mentions/trials 범위 이상 ${c.mentions}/${c.trials}`);
    });
    // 동반자 그늘 지수의 원시값: 파트너 동시언급 ≤ 브랜드 등장 답변 수
    for (const p of row.partners || []) {
      checks++;
      if (row.answers == null || p.answers > row.answers)
        mismatches.push(`${id} partners/${p.name}: 동시언급 ${p.answers} > 답변 ${row.answers}`);
    }
  }
}
// 합의 보정 순위(adjRank): 카테고리 안에서 adjScore 내림차순 (동점이면 평균 언급률)
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key)
    .sort((a, b) => b.m.adjScore - a.m.adjScore || b.m.mean - a.m.mean);
  items.forEach((x, i) => { x.adjRank = i + 1; });
}

// ── 2) 화면값 대조: 카테고리 정적 페이지 표 (전 브랜드) ────────────────────
const unesc = s => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>')
  .replace(/&lt;/g, '<').replace(/&amp;/g, '&');
const catRowRe = /<tr><td>(\d+)<\/td><td>(.*?)<\/td><td class="bname"><a href="\.\.\/\.\.\/b\/[^"]*">(.*?)<\/a><\/td><td><span class="badge [^"]*">(.*?)<\/span><\/td><td>(\d+)<\/td><td>(\d+)<\/td><td>(\d+)\/6<\/td><td>(\d+)<\/td><td>([^<]+)<\/td><td>(\d+)<\/td><td>([\d.]+)<\/td><td>(\d+)\/4<\/td><td>(\d+)%<\/td><td class="rates">([^<]+)<\/td><\/tr>/g;
let catPageRows = 0;
for (const cat of DATA.categories) {
  const file = join(root, 'c', cat.key, 'index.html');
  if (!existsSync(file)) { mismatches.push(`${cat.key}: 정적 페이지 없음 (npm run build 필요)`); continue; }
  const html = readFileSync(file, 'utf8');
  const found = [...html.matchAll(catRowRe)];
  eq(`${cat.key} 화면 표 행 수`, found.length, cat.rows.length);
  for (const f of found) {
    catPageRows++;
    const [, rank, , name, verdict, consensus, bias, support, robust, expiry, fragility, eff, famSup, meanPct, rates] = f;
    const item = ALL.find(x => x.cat.key === cat.key && x.row.rank === Number(rank));
    if (!item) { mismatches.push(`${cat.key} 화면 ${rank}위: 원본에 없는 순위`); continue; }
    const id = `화면 c/${cat.key} ${rank}위 ${item.row.name}`;
    eq(`${id} 이름`, unesc(name), item.row.name);
    eq(`${id} 판정`, unesc(verdict), item.m.verdict);
    eq(`${id} 합의도`, consensus, item.m.consensus);
    eq(`${id} 편향도`, bias, item.m.bias);
    eq(`${id} 지지`, support, item.m.support);
    eq(`${id} 버팀 점수`, robust, item.m.robustScore);
    eq(`${id} 유효기간`, expiry, guideLevelOfV(item.m) === 'go' ? '다음 주 측정까지' : guideLevelOfV(item.m) === 'hold' ? '이미 만료에 가까움' : '다음 측정 전까지만');
    eq(`${id} 무너짐 지수`, fragility, item.m.fragility);
    eq(`${id} 실효 AI 수`, eff, item.m.effectiveAIs.toFixed(1));
    eq(`${id} 가족 지지`, famSup, item.m.familySupport);
    eq(`${id} 평균 언급률`, meanPct + '%', pct(item.m.mean));
    eq(`${id} AI별 언급률`, rates, item.m.rates.map(pct).join(' · '));
  }
  // 카테고리 페이지 AI별 1위 픽 표: AI별 언급률 최대 브랜드를 재계산해 대조한다.
  const pickRows = [...html.matchAll(/<tr data-pick-model="([^"]*)" data-pick-brand="([^"]*)">/g)];
  eq(`${cat.key} 1위 픽 표 행 수`, pickRows.length, N);
  // 카테고리 위치: 반올림 평균 합의도 기준 전체·분야 내 경쟁 순위를 재계산
  const catAvgV = new Map(DATA.categories.map(c => {
    const items = ALL.filter(x => x.cat.key === c.key);
    return [c.key, Math.round(items.reduce((a, x) => a + x.m.consensus, 0) / items.length)];
  }));
  const mineAvgV = catAvgV.get(cat.key);
  const posAttr = name => html.match(new RegExp(`data-${name}="(\\d+)"`))?.[1];
  eq(`${cat.key} 전체 평균 합의도 순위`, posAttr('cat-avg-rank'),
    1 + DATA.categories.filter(o => catAvgV.get(o.key) > mineAvgV).length);
  const sameRootV = DATA.categories.filter(o => o.rootName === cat.rootName);
  eq(`${cat.key} 분야 내 평균 합의도 순위`, posAttr('cat-root-rank'),
    1 + sameRootV.filter(o => catAvgV.get(o.key) > mineAvgV).length);
  checks++;
  if (!html.includes(`전체 ${DATA.categories.length}개 카테고리 중 <strong>${posAttr('cat-avg-rank')}위</strong>`))
    mismatches.push(`${cat.key}: 카테고리 위치 문구 없음`);
  // 카테고리 페이지 재현 경로: 실제 key가 대입된 API 엔드포인트 5종 대조
  for (const ep of ['matrix', 'rankings', 'graph', 'citations', 'questions']) {
    checks++;
    if (!html.includes(`GET /categories/${cat.key}/${ep}`))
      mismatches.push(`${cat.key}: 재현 경로에 ${ep} 엔드포인트 없음`);
  }
  checks++;
  if (!html.includes('href="../../data/manifest.json"'))
    mismatches.push(`${cat.key}: 매니페스트 링크 없음`);
  // 카테고리 핵심발견 유효기간 카드: 분포를 원본 재계산으로 대조한다.
  {
    const itemsV = ALL.filter(x => x.cat.key === cat.key);
    const holdV = itemsV.filter(x => guideLevelOfV(x.m) === 'hold').length;
    const goV = itemsV.filter(x => guideLevelOfV(x.m) === 'go').length;
    const midV = itemsV.length - holdV - goV;
    const card = html.match(/data-finding="expiry" data-expiry-hold="(\d+)" data-expiry-mid="(\d+)" data-expiry-go="(\d+)"/);
    eq(`${cat.key} 유효기간 카드 존재`, !!card, true);
    if (card) {
      eq(`${cat.key} 유효기간 만료 임박`, card[1], holdV);
      eq(`${cat.key} 유효기간 다음 측정 전`, card[2], midV);
      eq(`${cat.key} 유효기간 다음 주까지`, card[3], goV);
    }
    checks++;
    if (!html.includes(`유효기간: 상위 ${itemsV.length}개 중 ${holdV}개가 이미 만료에 가까움`))
      mismatches.push(`${cat.key}: 유효기간 카드 제목 어긋남`);
  }
  pickRows.forEach((f, i) => {
    const items = ALL.filter(x => x.cat.key === cat.key);
    const best = Math.max(...items.map(x => x.m.rates[i]));
    const pick = items.filter(x => x.m.rates[i] === best).sort((a, b) => a.row.rank - b.row.rank)[0];
    eq(`${cat.key} 픽[${i}] 모델`, unesc(f[1]), MODELS[i].id);
    eq(`${cat.key} 픽[${i}] 브랜드`, unesc(f[2]), pick.row.name);
  });
}


// ── 2b) 화면값 대조: 브랜드 착지 페이지 1,440개 전수 ──────────────────────
// data-* 지표와 AI별 mentions/trials 행을 원본 cells 재계산과 대조한다.
// 검색 착지 페이지 숫자가 영수증·카테고리 표와 어긋나면 여기서 잡힌다.
let brandPages = 0;
for (const item of ALL) {
  const file = join(root, 'b', item.cat.key, item.row.slug, 'index.html');
  if (!existsSync(file)) { mismatches.push(`${item.cat.key}/${item.row.name}: 브랜드 페이지 없음 (npm run build 필요)`); continue; }
  brandPages++;
  const html = readFileSync(file, 'utf8');
  const id = `화면 b/${item.cat.key}/${item.row.slug}`;
  const attr = name => html.match(new RegExp(`data-${name}="([^"]*)"`))?.[1];
  eq(`${id} 이름`, unesc(attr('brand') ?? ''), item.row.name);
  eq(`${id} 순위`, attr('rank'), item.row.rank);
  eq(`${id} 합의도`, attr('consensus'), item.m.consensus);
  eq(`${id} 편향도`, attr('bias'), item.m.bias);
  eq(`${id} 지지`, attr('support'), item.m.support);
  eq(`${id} 버팀 점수`, attr('robust'), item.m.robustScore);
  eq(`${id} 무너짐 지수`, attr('fragility'), item.m.fragility);
  eq(`${id} 카테고리 내 버팀 위치`, attr('robust-cat-rank'),
    1 + ALL.filter(y => y.cat.key === item.cat.key && y.m.robustScore > item.m.robustScore).length);
  eq(`${id} 실효 AI 수`, attr('effective'), item.m.effectiveAIs.toFixed(1));
  eq(`${id} 가족 지지`, attr('family-support'), item.m.familySupport);
  eq(`${id} 가족 합의도`, attr('family-consensus'), item.m.familyConsensus);
  eq(`${id} 합의 보정 순위`, attr('adj-rank'), item.adjRank);
  eq(`${id} 총 언급`, attr('total-mentions'), item.m.totalM);
  eq(`${id} 총 시행`, attr('total-trials'), item.m.trials);
  const catItems = ALL.filter(y => y.cat.key === item.cat.key);
  const pickersV = MODELS.filter((model, i) => {
    const best = Math.max(...catItems.map(y => y.m.rates[i]));
    return catItems.filter(y => y.m.rates[i] === best).sort((a, b) => a.row.rank - b.row.rank)[0] === item;
  }).length;
  eq(`${id} 1위 픽 AI 수`, attr('pickers'), pickersV);
  const catMeanV = catItems.reduce((a, y) => a + y.m.mean, 0) / catItems.length;
  eq(`${id} 상대 지지`, attr('rel-support'), item.m.rates.filter(r => r >= catMeanV).length);
  checks++;
  if (!html.includes(`상대 지지 ${item.m.rates.filter(r => r >= catMeanV).length}/6:`))
    mismatches.push(`${id}: 상대 지지 문구 없음`);
  // 행동 가이드 단계·추천 유효기간 스탬프: app.js decisionGuide 임계값을
  // 원본 재계산 지표로 다시 적용해 착지 페이지 표시와 대조한다.
  const failsV = (item.m.support <= 2) + (item.m.familySupport <= 1)
    + (item.m.fragility >= 30 || item.m.topShare >= 0.5);
  const levelV = (item.m.support <= 1 || (item.m.topShare >= 0.5 && item.m.support <= 2) || failsV >= 2) ? 'hold'
    : (item.m.support >= 5 && item.m.familySupport >= 3 && item.m.fragility < 25 && item.m.robustScore >= 65 && failsV === 0) ? 'go'
    : (item.m.support >= 4 && item.m.familySupport >= 2 && item.m.fragility < 30) ? 'compare' : 'check';
  eq(`${id} 가이드 단계`, attr('guide-level'), levelV);
  const expiryV = levelV === 'go'
    ? '다음 주 측정까지 — 지지 5곳 이상이라 한 주 뒤에도 남아 있을 가능성이 큽니다. 보관함에 넣고 새 측정에서 다시 찍으세요.'
    : levelV === 'hold'
      ? '이미 만료에 가깝습니다 — 지지가 약해 다음 측정에서 사라질 수 있는 추천입니다. 지금 결제 근거로 쓰지 마세요.'
      : '다음 측정 전까지만 — 판정이 경계에 있어 한 주 뒤 순위가 흔들릴 수 있습니다. 급하지 않다면 보관함에서 재검사하세요.';
  checks++;
  if (!html.includes(`<p class="expiry-stamp"><strong>추천 유효기간:</strong> ${expiryV}</p>`))
    mismatches.push(`${id}: 추천 유효기간 스탬프 어긋남`);
  checks++;
  const promptV = [
    item.cat.questionTexts?.[0] ? `먼저 이 질문에 답해 주세요: ${item.cat.questionTexts[0]}` : '먼저, 제가 사려는 종류에서 추천할 만한 브랜드를 순위 없이 몇 개만 꼽아 주세요.',
    `그다음, "${item.row.name}"라는 브랜드를 아는지, 위 추천에 넣을 만한지, 넣지 않는다면 이유가 무엇인지 알려 주세요.`,
    '장점과 단점을 각각 근거와 함께 적고, 비슷한 가격대의 대안도 하나만 꼽아 주세요.',
    '확실하지 않은 내용은 확실하지 않다고 표시해 주세요.',
  ].join('\n');
  const promptShown = html.match(/<pre class="cross-prompt" id="crossPrompt">([\s\S]*?)<\/pre>/)?.[1];
  if (promptShown == null || unesc(promptShown) !== promptV)
    mismatches.push(`${id}: 교차검증 질문 문구 어긋남`);
  checks++;
  if (!html.includes('id="crossCopy"')) mismatches.push(`${id}: 교차검증 질문 복사 버튼 없음`);
  const p1V = r => (r * 100).toFixed(1) + '%';
  const maxV = Math.max(...item.m.rates), minV = Math.min(...item.m.rates);
  checks++;
  const consLineV = maxV + minV === 0 ? '합의도 = 0 (여섯 AI 모두 언급 0회)'
    : `합의도 = 100 × (1 − (최고 ${p1V(maxV)}(${MODELS[item.m.rates.indexOf(maxV)].name}) − 최저 ${p1V(minV)}(${MODELS[item.m.rates.indexOf(minV)].name})) ÷ (${p1V(maxV)} + ${p1V(minV)})) = ${item.m.consensus}`;
  if (!html.includes(consLineV)) mismatches.push(`${id}: 워크시트 합의도 대입 줄 어긋남`);
  checks++;
  const robustLineV = `버팀 점수 = 0.4×합의도 ${item.m.consensus} + 0.3×(지지 ${item.m.support}/6×100) + 0.2×(100−편향도 ${item.m.bias}) + 0.1×(100−무너짐 ${item.m.fragility}) = ${item.m.robustScore}`;
  if (!html.includes(robustLineV)) mismatches.push(`${id}: 워크시트 버팀 대입 줄 어긋남`);
  const cellRows = [...html.matchAll(/<tr data-model="([^"]*)" data-mentions="(\d+)" data-trials="(\d+)">/g)];
  eq(`${id} AI 행 수`, cellRows.length, N);
  cellRows.forEach((f, i) => {
    eq(`${id} cells[${i}] 모델`, unesc(f[1]), MODELS[i].id);
    eq(`${id} cells[${i}] mentions`, f[2], item.row.cells[i].mentions);
    eq(`${id} cells[${i}] trials`, f[3], item.row.cells[i].trials);
  });
}
eq('브랜드 착지 페이지 수', brandPages, ALL.length);

// ── 3) 화면값 대조: 루트 index.html 카드 + 머리말 집계 ─────────────────────
const indexHTML = readFileSync(join(root, 'index.html'), 'utf8');
const cardRe = /<article class="solo"><div class="name">(.*?)<\/div>\n<div class="cat">[^<]*· <a href="c\/([^"]+)\/">[^<]*<\/a> (\d+)위 ·[\s\S]*?<span class="badge [^"]*">(.*?)<\/span> <span class="badge">합의도 (\d+)<\/span> <span class="badge">편향도 (\d+)<\/span> <span class="badge">지지 (\d+)\/6<\/span><\/div>\n<div class="bars" role="img" aria-label="AI별 언급률: ([^"]*)">/g;
let cards = 0;
const EXPECTED_MIN_CARDS = 18; // solo+consensus 상위 카드가 사라지면 무음 통과하지 않게
for (const f of indexHTML.matchAll(cardRe)) {
  cards++;
  const [, name, key, rank, verdict, consensus, bias, support, aria] = f;
  const item = ALL.find(x => x.cat.key === key && x.row.rank === Number(rank));
  if (!item) { mismatches.push(`화면 index 카드 ${key} ${rank}위: 원본에 없는 순위`); continue; }
  const id = `화면 index 카드 ${key}/${item.row.name}`;
  eq(`${id} 이름`, unesc(name), item.row.name);
  eq(`${id} 판정`, unesc(verdict), item.m.verdict);
  eq(`${id} 합의도`, consensus, item.m.consensus);
  eq(`${id} 편향도`, bias, item.m.bias);
  eq(`${id} 지지`, support, item.m.support);
  eq(`${id} AI별 언급률(aria)`, unesc(aria),
    MODELS.map((model, i) => `${model.name} ${pct(item.m.rates[i])}`).join(', '));
}
const avgConsensus = Math.round(ALL.reduce((a, x) => a + x.m.consensus, 0) / ALL.length);
const solo = ALL.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8);
const consensusList = ALL.filter(x => x.m.consensus >= 80 && x.m.support === N && Math.min(...x.m.rates) >= 0.3);
const gauges = [...indexHTML.matchAll(/<div class="gauge"><div class="num">([\d.]+)<\/div>/g)].map(g => g[1]);
eq('화면 index 계기: 전체 평균 합의도', gauges[0], avgConsensus);
eq('화면 index 계기: 한 AI만 미는 브랜드', gauges[1], solo.length);
eq('화면 index 계기: 여섯 AI 합의 브랜드', gauges[2], consensusList.length);
eq('화면 index 계기: 잰 카테고리', gauges[3], DATA.categories.length);
// 첫 화면·검색 미리보기 차별점 문구: 반품 가능성 재정의와 유효기간이
// 제목·설명·히어로에 살아 있는지 고정한다(조용히 옛 문구로 돌아가지 않게).
for (const [label, needle] of [
  ['제목 반품 가능성', '<title>AI 추천 편향 계기판 — 순위표가 아닙니다, AI 추천 반품 가능성 검사</title>'],
  ['설명 반품 가능성·유효기간', '순위표가 아닙니다. AI 추천의 반품 가능성 검사'],
  ['설명 유효기간', '추천 유효기간을 찍어줍니다'],
  ['히어로 재정의', '순위표가 아닙니다. AI 추천의 반품 가능성 검사입니다.'],
  ['히어로 상황 카드', '결제 직전'],
  ['히어로 유효기간 카드', '발견 1 · 추천 유효기간'],
  ['히어로 유효기간 분포', `이미 만료에 가까움 ${ALL.filter(x => guideLevelOfV(x.m) === 'hold').length}개 · 다음 측정 전까지만 ${ALL.length - ALL.filter(x => guideLevelOfV(x.m) === 'hold').length - ALL.filter(x => guideLevelOfV(x.m) === 'go').length}개 · 다음 주 측정까지 ${ALL.filter(x => guideLevelOfV(x.m) === 'go').length}개`],
  ['GenRank 연결 흐름', 'GenRank가 재고, 계기판이 감사하고, 원본으로 돌아갑니다.'],
  ['og 대체텍스트 반품 가능성', 'og:image:alt" content="AI 추천 편향 계기판 — 순위표가 아닙니다, AI 추천 반품 가능성 검사.'],
  ['og 대체텍스트 유효기간 분포', `이미 만료에 가까운 브랜드 ${ALL.filter(x => guideLevelOfV(x.m) === 'hold').length}개, 다음 주 측정까지 버티는 브랜드 ${ALL.filter(x => guideLevelOfV(x.m) === 'go').length}개`],
]) {
  checks++;
  if (!indexHTML.includes(needle)) mismatches.push(`화면 index ${label} 문구 없음`);
}
// 본문 집계 문장 몇 개도 원시값에서 다시 세어 대조한다.
const rerankTop1Changed = DATA.categories.filter(cat =>
  ALL.find(x => x.cat.key === cat.key && x.adjRank === 1)?.row.rank !== 1).length;
const rerankGap5 = ALL.filter(x => Math.abs(x.adjRank - x.row.rank) >= 5).length;
const tieZ = (a, b) => {
  const se = Math.sqrt(a.m.pooledRate * (1 - a.m.pooledRate) / a.m.trials
    + b.m.pooledRate * (1 - b.m.pooledRate) / b.m.trials);
  return se ? Math.abs(a.m.pooledRate - b.m.pooledRate) / se : 0;
};
let tiePairs = 0, tieTied = 0, tie12 = 0;
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
  for (let i = 0; i + 1 < items.length; i++) { tiePairs++; if (tieZ(items[i], items[i + 1]) < 1.96) tieTied++; }
  if (tieZ(items[0], items[1]) < 1.96) tie12++;
}
// 독주·킹메이커 + 합의도 0/절사 합의도: 원시 cells에서 독립 재계산해 표 행까지 대조한다.
const avgOf = a => a.reduce((p, c) => p + c, 0) / a.length;
const trimOf = rates => {
  const s = [...rates].sort((a, b) => a - b).slice(1, -1);
  const mx = Math.max(...s), mn = Math.min(...s);
  return mx + mn === 0 ? 0 : Math.round(100 * (1 - (mx - mn) / (mx + mn)));
};
for (const x of ALL) x.trimConsensus = trimOf(x.m.rates);
const consZero = ALL.filter(x => x.m.consensus === 0);
const consZeroSup4 = consZero.filter(x => x.m.support >= 4).length;
const trialBandRows = [[0, 16], [17, 32], [33, Infinity]].map(([lo, hi]) => {
  const items = ALL.filter(x => x.row.cells[0].trials >= lo && x.row.cells[0].trials <= hi);
  const cats = [...new Set(items.map(x => x.cat))];
  const zero = items.filter(x => x.m.consensus === 0).length;
  return `<tr><th scope="row">질문 ${Math.min(...cats.map(c => c.questions))}~${Math.max(...cats.map(c => c.questions))}개 (${Math.min(...items.map(x => x.row.cells[0].trials))}~${Math.max(...items.map(x => x.row.cells[0].trials))}회)</th><td>${cats.length}개</td><td>${items.length}개</td><td>${avgOf(items.map(x => x.m.consensus)).toFixed(1)}</td><td>${Math.round(zero / items.length * 100)}% (${zero}개)</td><td>${avgOf(items.map(x => x.trimConsensus)).toFixed(1)}</td></tr>`;
});
const kingmakerRows = MODELS.map((model, i) => {
  let top1Changed = 0, top5Out = 0; const shifts = [];
  for (const cat of DATA.categories) {
    const items = ALL.filter(x => x.cat.key === cat.key);
    const base = [...items].sort((a, b) => b.m.mean - a.m.mean || b.m.totalM - a.m.totalM || a.row.rank - b.row.rank);
    const loo = [...items].sort((a, b) =>
      avgOf(b.m.rates.filter((_, j) => j !== i)) - avgOf(a.m.rates.filter((_, j) => j !== i))
      || (b.m.totalM - b.m.mentions[i]) - (a.m.totalM - a.m.mentions[i]) || a.row.rank - b.row.rank);
    const baseRank = new Map(base.map((x, j) => [x, j + 1]));
    const looRank = new Map(loo.map((x, j) => [x, j + 1]));
    if (base[0] !== loo[0]) top1Changed++;
    top5Out += base.slice(0, 5).filter(x => looRank.get(x) > 5).length;
    for (const x of items) shifts.push(Math.abs(looRank.get(x) - baseRank.get(x)));
  }
  const soloPush = ALL.filter(x => x.m.topIdx === i && x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8).length;
  const soleSupport = ALL.filter(x => x.m.rates[i] >= 0.10 && x.m.rates.every((r, j) => j === i || r < 0.10)).length;
  const excess = avgOf(ALL.map(x => Math.max(0, x.m.rates[i] - avgOf(x.m.rates.filter((_, j) => j !== i))))) * 100;
  return `<tr><th scope="row">${model.name}</th><td>${soloPush}개</td><td>${soleSupport}개</td><td>${excess.toFixed(2)}%p</td><td>${top1Changed}곳</td><td>${top5Out}개</td><td>${avgOf(shifts).toFixed(2)}계단</td></tr>`;
});
// 공식 점수 감사: score 순서·언급 역전·언급 순위·언급 1회당 점수·점수 역산
// 회귀를 원시 cells(mentions)와 row.score만으로 독립 재계산한다. 회귀는
// build.mjs의 가우스 소거와 다른 촐레스키 분해로 풀어 구현 오류를 가른다.
// 중앙값은 화면 표기 규칙대로 정렬 후 가운데 위쪽 값(floor(n/2))을 쓴다.
const medianUp = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const corrOf = (xs, ys) => {
  const mx = avgOf(xs), my = avgOf(ys);
  let num = 0, dx = 0, dy = 0;
  xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); dx += (x - mx) ** 2; dy += (ys[i] - my) ** 2; });
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
};
let scorePairN = 0, scoreViol = 0, mentionInv = 0, mentionEq = 0;
const inversionCatKeys = new Set();
const mentionRankDiffs = [];
const top1NotMax = [];
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
  for (let i = 0; i + 1 < items.length; i++) {
    scorePairN++;
    if (items[i].row.score < items[i + 1].row.score) scoreViol++;
    if (items[i].m.totalM < items[i + 1].m.totalM) { mentionInv++; inversionCatKeys.add(cat.key); }
    if (items[i].m.totalM === items[i + 1].m.totalM) mentionEq++;
  }
  for (const x of items)
    mentionRankDiffs.push(Math.abs(1 + items.filter(o => o.m.totalM > x.m.totalM).length - x.row.rank));
  const mentionMax = [...items].sort((a, b) => b.m.totalM - a.m.totalM || a.row.rank - b.row.rank)[0];
  if (mentionMax.row.rank !== 1)
    top1NotMax.push({ cat, top1: items[0], mentionMax, gap: mentionMax.m.totalM - items[0].m.totalM });
}
top1NotMax.sort((a, b) => b.gap - a.gap);
const spmRows = ALL.filter(x => x.m.totalM >= 8).map(x => ({ x,
  spm: x.row.score / x.m.totalM,
  weightedShare: x.m.mentions.reduce((a, m, i) => a + m * MODELS[i].weight, 0) / x.m.totalM }));
const spmRatios = DATA.categories.map(cat => {
  const vals = spmRows.filter(r => r.x.cat.key === cat.key).map(r => r.spm);
  return vals.length ? Math.max(...vals) / Math.min(...vals) : 1;
});
const demeanedOf = get => DATA.categories.flatMap(cat => {
  const rows = spmRows.filter(r => r.x.cat.key === cat.key);
  const mean = avgOf(rows.map(get));
  return rows.map(r => get(r) - mean);
});
function olsCholesky(items) {
  const k = N;
  const xtx = Array.from({ length: k }, () => new Array(k).fill(0));
  const xty = new Array(k).fill(0);
  for (const x of items) for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) xtx[i][j] += x.m.mentions[i] * x.m.mentions[j];
    xty[i] += x.m.mentions[i] * x.row.score;
  }
  const L = Array.from({ length: k }, () => new Array(k).fill(0));
  for (let i = 0; i < k; i++) for (let j = 0; j <= i; j++) {
    let sum = xtx[i][j];
    for (let t = 0; t < j; t++) sum -= L[i][t] * L[j][t];
    L[i][j] = i === j ? Math.sqrt(Math.max(sum, 0)) : (L[j][j] ? sum / L[j][j] : 0);
  }
  const z = new Array(k).fill(0), coef = new Array(k).fill(0);
  for (let i = 0; i < k; i++) {
    let sum = xty[i];
    for (let t = 0; t < i; t++) sum -= L[i][t] * z[t];
    z[i] = L[i][i] ? sum / L[i][i] : 0;
  }
  for (let i = k - 1; i >= 0; i--) {
    let sum = z[i];
    for (let t = i + 1; t < k; t++) sum -= L[t][i] * coef[t];
    coef[i] = L[i][i] ? sum / L[i][i] : 0;
  }
  const meanY = avgOf(items.map(x => x.row.score));
  let ssRes = 0, ssTot = 0; const relErrs = [];
  for (const x of items) {
    const pred = coef.reduce((sum, c, i) => sum + c * x.m.mentions[i], 0);
    ssRes += (x.row.score - pred) ** 2; ssTot += (x.row.score - meanY) ** 2;
    if (x.row.score > 0) relErrs.push(Math.abs(x.row.score - pred) / x.row.score);
  }
  return { coef, r2: ssTot ? 1 - ssRes / ssTot : 0, medianRelErr: medianUp(relErrs), n: items.length };
}
const auditOls = olsCholesky(ALL);
const auditOls20 = olsCholesky(ALL.filter(x => x.m.totalM >= 20));
const auditCoefMax = Math.max(...auditOls.coef), auditCoefMin = Math.min(...auditOls.coef);
const auditPerWeight = auditOls.coef.map((c, i) => c / MODELS[i].weight);
const auditPerWeightSorted = [...auditPerWeight].sort((a, b) => a - b);
const auditPerWeightOrder = MODELS.map((_, i) => i).sort((a, b) => auditPerWeight[a] - auditPerWeight[b]);
const auditExampleRows = top1NotMax.slice(0, 4).map(({ cat, top1, mentionMax }) =>
  `<tr><th scope="row">${escHtml(cat.name)}</th><td><a href="?brand=${encodeURIComponent(top1.row.name)}&cat=${encodeURIComponent(cat.key)}">${escHtml(top1.row.name)}</a> (${top1.m.totalM}회 · ${top1.row.score.toFixed(1)}점)</td><td><a href="?brand=${encodeURIComponent(mentionMax.row.name)}&cat=${encodeURIComponent(cat.key)}">${escHtml(mentionMax.row.name)}</a> (${mentionMax.row.rank}위 · ${mentionMax.m.totalM}회 · ${mentionMax.row.score.toFixed(1)}점)</td></tr>`);
const auditCoefRows = MODELS.map((model, i) =>
  `<tr><th scope="row">${model.name}</th><td>${model.weight}</td><td>${auditOls.coef[i].toFixed(2)}점</td><td>${auditPerWeight[i].toFixed(1)}</td></tr>`);

// 순위 변동 폭별 합의도(역방향 검증): prevRank와 재계산 합의도로 다시 센다.
const moveOf = x => x.row.prevRank == null ? null : x.row.prevRank - x.row.rank;
const moveGroupRows = [
  ['순위 유지', x => moveOf(x) === 0],
  ['1~2계단 변동', x => moveOf(x) != null && Math.abs(moveOf(x)) >= 1 && Math.abs(moveOf(x)) <= 2],
  ['3계단 이상 변동', x => moveOf(x) != null && Math.abs(moveOf(x)) >= 3],
].map(([label, f]) => {
  const items = ALL.filter(f);
  return `<tr><th scope="row">${label}</th><td>${items.length}개</td><td>${avgOf(items.map(x => x.m.consensus)).toFixed(1)}</td><td>${avgOf(items.map(x => x.m.support)).toFixed(2)}/6</td><td>${pct(avgOf(items.map(x => x.m.mean)))}</td></tr>`;
});
const moveBandText = [[1, 5], [6, 10], [11, 20]].map(([lo, hi]) => {
  const kept = ALL.filter(x => x.row.rank >= lo && x.row.rank <= hi && moveOf(x) === 0);
  const moved = ALL.filter(x => x.row.rank >= lo && x.row.rank <= hi && moveOf(x) != null && Math.abs(moveOf(x)) >= 3);
  return `${lo}~${hi}위 유지 ${avgOf(kept.map(x => x.m.consensus)).toFixed(1)} 대 3계단 이상 변동 ${avgOf(moved.map(x => x.m.consensus)).toFixed(1)}`;
}).join(' · ');

// 이름 표기별 합의도: 표기 분류와 카테고리 평균 편차를 독립 재계산한다.
const scriptOf = name => /[가-힣]/.test(name) && /[A-Za-z]/.test(name) ? '한글+영문 혼합'
  : /[가-힣]/.test(name) ? '한글만' : /[A-Za-z]/.test(name) ? '영문만' : '기타';
const catAvgOf = get => new Map(DATA.categories.map(c => [c.key,
  avgOf(ALL.filter(x => x.cat.key === c.key).map(get))]));
const catConsAvgV = catAvgOf(x => x.m.consensus), catSupAvgV = catAvgOf(x => x.m.support);
const scriptRows = ['한글만', '영문만', '한글+영문 혼합'].map(label => {
  const items = ALL.filter(x => scriptOf(x.row.name) === label);
  const consDev = avgOf(items.map(x => x.m.consensus - catConsAvgV.get(x.cat.key)));
  const supDev = avgOf(items.map(x => x.m.support - catSupAvgV.get(x.cat.key)));
  return `<tr><th scope="row">${label}</th><td>${items.length}개</td><td>${avgOf(items.map(x => x.m.consensus)).toFixed(1)}</td><td>${consDev >= 0 ? '+' : ''}${consDev.toFixed(1)}</td><td>${avgOf(items.map(x => x.m.support)).toFixed(2)}/6</td><td>${supDev >= 0 ? '+' : ''}${supDev.toFixed(2)}</td><td>${pct(avgOf(items.map(x => x.m.mean)))}</td></tr>`;
});

// 언급 집중도: 카테고리별 1~5위 총 언급 비중과 합의도 상관을 재계산한다.
const concCatsV = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
  const total = items.reduce((a, x) => a + x.m.totalM, 0);
  return { cat, top5: total ? items.slice(0, 5).reduce((a, x) => a + x.m.totalM, 0) / total : 0,
    cons: avgOf(items.map(x => x.m.consensus)) };
}).sort((a, b) => b.top5 - a.top5);
const concMedianV = concCatsV[Math.floor(concCatsV.length / 2)].top5;
const concCorrV = corrOf(concCatsV.map(x => x.top5), concCatsV.map(x => x.cons));

// 이웃 순위 상대 점수차: score 원시값에서 재계산한다.
const scoreGapsV = [];
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
  for (let i = 0; i + 1 < items.length; i++)
    scoreGapsV.push(items[i].row.score ? (items[i].row.score - items[i + 1].row.score) / items[i].row.score : 0);
}

// AI별 1위 픽: 카테고리마다 AI별 언급률 최대 브랜드를 독립 재계산한다.
const pickCatsV = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const picks = MODELS.map((model, i) => {
    const best = Math.max(...items.map(x => x.m.rates[i]));
    const tied = items.filter(x => x.m.rates[i] === best).sort((a, b) => a.row.rank - b.row.rank);
    return { pick: tied[0], tied: tied.length };
  });
  return { picks, distinct: new Set(picks.map(p2 => p2.pick.row.name)).size };
});
const pickUnanimousV = pickCatsV.filter(c => c.distinct === 1).length;
const pickRowsV = MODELS.map((model, i) => `<tr><th scope="row">${model.name}</th><td>${pickCatsV.filter(c => c.picks[i].pick.row.rank === 1).length}/${DATA.categories.length}곳</td><td>${avgOf(pickCatsV.map(c => c.picks[i].pick.m.consensus)).toFixed(1)}</td><td>${pickCatsV.filter(c => c.picks[i].tied > 1).length}곳</td></tr>`);

// 침묵의 정체: AI별 언급 0회 브랜드 수를 원시 cells에서 재계산한다.
const silenceRowsV = MODELS.map((model, i) => {
  const silent = ALL.filter(x => x.row.cells[i].mentions === 0);
  const sup4 = silent.filter(x => x.m.support >= 4).length;
  const sole = silent.filter(x => x.row.cells.every((c, j) => j === i || c.mentions > 0)).length;
  return `<tr><th scope="row">${model.name}</th><td>${silent.length}개</td><td>${sup4}개</td><td>${sole}개</td></tr>`;
});
const silenceCellsV = ALL.reduce((a, x) => a + x.row.cells.filter(c => c.mentions === 0).length, 0);

// TOP20 경계 교체: prevRank 원시값에서 진입자/기존자를 재계산한다.
const entrantsV = ALL.filter(x => x.row.prevRank == null || x.row.prevRank > 20);
const incumbentsV = ALL.filter(x => x.row.prevRank != null && x.row.prevRank <= 20);
const boundaryRowsV = [
  `<tr><th scope="row">순위권 밖에서 진입</th><td>${entrantsV.length}개</td><td>${avgOf(entrantsV.map(x => x.row.rank)).toFixed(1)}위</td><td>${avgOf(entrantsV.map(x => x.m.consensus)).toFixed(1)}</td><td>${avgOf(entrantsV.map(x => x.m.support)).toFixed(2)}/6</td></tr>`,
  `<tr><th scope="row">지난주에도 순위권 안</th><td>${incumbentsV.length}개</td><td>${avgOf(incumbentsV.map(x => x.row.rank)).toFixed(1)}위</td><td>${avgOf(incumbentsV.map(x => x.m.consensus)).toFixed(1)}</td><td>${avgOf(incumbentsV.map(x => x.m.support)).toFixed(2)}/6</td></tr>`,
];

// 판정 경계 불안정: 지지 기준선 ±1회 칸을 바꿔 독립 재계산으로 판정 뒤집힘을 센다.
let borderCellsV = 0, borderFlipCellsV = 0;
const borderBrandsV = new Set(), borderFlipBrandsV = new Set();
for (const x of ALL) {
  x.row.cells.forEach((c, i) => {
    const th = Math.ceil(0.10 * c.trials - 1e-9);
    const d = c.mentions === th - 1 ? 1 : c.mentions === th ? -1 : 0;
    if (!d) return;
    borderCellsV++; borderBrandsV.add(x);
    const cloned = { ...x.row, cells: x.row.cells.map((y, j) =>
      j === i ? { ...y, mentions: y.mentions + d } : y) };
    if (recompute(cloned).verdict !== x.m.verdict) {
      borderFlipCellsV++; borderFlipBrandsV.add(x);
    }
  });
}

// 동시언급 허브: partners 목록 진입 차수를 원시 graph 데이터에서 재계산한다.
const hubCountV = new Map();
for (const x of ALL) for (const pp of x.row.partners || [])
  hubCountV.set(x.cat.key + '/' + pp.slug, (hubCountV.get(x.cat.key + '/' + pp.slug) || 0) + 1);
for (const x of ALL) x.hubIndegree = hubCountV.get(x.cat.key + '/' + x.row.slug) || 0;
const hubTopV = [...ALL].sort((a, b) => b.hubIndegree - a.hubIndegree || a.row.rank - b.row.rank).slice(0, 8);
const hubZeroV = ALL.filter(x => x.hubIndegree === 0).length;
const hubRowsV = hubTopV.map(x => `<tr><th scope="row"><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}">${escHtml(x.row.name)}</a></th><td><a href="c/${x.cat.key}/">${escHtml(x.cat.name)}</a></td><td>${x.row.rank}위</td><td>${x.hubIndegree}회</td><td>${x.m.consensus}</td></tr>`);

// AI 쌍별 TOP5 겹침: 언급률 상위 5개 집합의 교집합을 독립 재계산한다.
const top5RowsV = [];
for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
  const overlaps = DATA.categories.map(cat => {
    const items = ALL.filter(x => x.cat.key === cat.key);
    const setOf = k => new Set([...items].sort((a, b) => b.m.rates[k] - a.m.rates[k] || a.row.rank - b.row.rank).slice(0, 5).map(x => x.row.name));
    const A = setOf(i), B = setOf(j);
    return [...A].filter(n => B.has(n)).length;
  });
  top5RowsV.push({ a: MODELS[i], b: MODELS[j], family: MODELS[i].provider === MODELS[j].provider,
    avgOverlap: avgOf(overlaps), identical: overlaps.filter(v => v === 5).length });
}
const top5OverallV = avgOf(top5RowsV.map(x => x.avgOverlap));
const top5TableRowsV = [...top5RowsV].sort((a, b) => b.avgOverlap - a.avgOverlap)
  .map(x => `<tr><th scope="row">${x.a.name} – ${x.b.name}</th><td>${x.family ? '예' : '아니오'}</td><td>${x.avgOverlap.toFixed(2)}개</td><td>${x.identical}곳</td></tr>`);

// 순위 지속성: 지난주 구간별 분모(카테고리 수 × 구간 폭)와 잔류 수를 재계산한다.
const persistRowsV = [[1, 1], [2, 3], [4, 5], [6, 10], [11, 15], [16, 20]].map(([lo, hi]) => {
  const observed = ALL.filter(x => x.row.prevRank != null && x.row.prevRank >= lo && x.row.prevRank <= hi);
  const denom = DATA.categories.length * (hi - lo + 1);
  const label = lo === hi ? `지난주 ${lo}위` : `지난주 ${lo}~${hi}위`;
  return `<tr><th scope="row">${label}</th><td>${denom}개</td><td>${observed.length}개 (${Math.round(observed.length / denom * 100)}%)</td><td>${avgOf(observed.map(x => x.row.rank)).toFixed(1)}위</td><td>${observed.filter(x => x.row.rank >= lo && x.row.rank <= hi).length}개</td></tr>`;
});
const top1KeptV = ALL.filter(x => x.row.prevRank === 1 && x.row.rank === 1).length;

// 인용 습관: citations answers 원시값에서 AI별 인용률·카테고리 상관을 재계산한다.
const citeRowsV = MODELS.map((model, i) => {
  let asked = 0, cited = 0, zeroCats = 0;
  for (const cat of DATA.categories) {
    const a = (cat.citations?.answers || [])[i];
    if (!a) continue;
    asked += a.asked; cited += a.cited; if (a.cited === 0) zeroCats++;
  }
  return `<tr><th scope="row">${model.name}</th><td>${cited.toLocaleString()}/${asked.toLocaleString()}</td><td>${Math.round(cited / asked * 100)}%</td><td>${zeroCats}개</td></tr>`;
});
const catCiteV = DATA.categories.map(cat => {
  const answers = cat.citations?.answers || [];
  const asked = answers.reduce((a, x) => a + x.asked, 0);
  const cited = answers.reduce((a, x) => a + x.cited, 0);
  return { rate: asked ? cited / asked : 0,
    cons: avgOf(ALL.filter(x => x.cat.key === cat.key).map(x => x.m.consensus)) };
});
const citeCorrV = corrOf(catCiteV.map(x => x.rate), catCiteV.map(x => x.cons));
// 파트너 상호성: partners 원시 목록에서 상호/일방 지목과 방향을 재계산한다.
const pEdgesV = []; let pOutsideV = 0;
for (const cat of DATA.categories) {
  const bySlug = new Map(cat.rows.map(r => [r.slug, r]));
  for (const row of cat.rows) for (const p of row.partners || []) {
    const other = bySlug.get(p.slug);
    if (!other) { pOutsideV++; continue; }
    pEdgesV.push({ from: row, to: other,
      reciprocal: (other.partners || []).some(q => q.slug === row.slug),
      share: row.answers ? p.answers / row.answers : 0 });
  }
}
const recipV = pEdgesV.filter(e => e.reciprocal);
const onewayV = pEdgesV.filter(e => !e.reciprocal);
const onewayUpV = onewayV.filter(e => e.to.rank < e.from.rank);


// 합의 프리미엄: 카테고리 평균 제거 후 상관·부분상관을 원시값에서 재계산한다.
const demeanedV = pick => DATA.categories.flatMap(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const mu = avgOf(items.map(pick));
  return items.map(x => pick(x) - mu);
});
const rSM = corrOf(demeanedV(x => x.row.score), demeanedV(x => x.m.mean));
const rSC = corrOf(demeanedV(x => x.row.score), demeanedV(x => x.m.consensus));
const rMC = corrOf(demeanedV(x => x.m.mean), demeanedV(x => x.m.consensus));
const partialV = (rSC - rSM * rMC) / Math.sqrt((1 - rSM ** 2) * (1 - rMC ** 2));
const consBandRowsV = [[0, 19], [20, 39], [40, 59], [60, 79], [80, 100]].map(([lo, hi]) => {
  const g = ALL.filter(x => x.m.consensus >= lo && x.m.consensus <= hi);
  return `<tr><th scope="row">${lo}~${hi}</th><td>${g.length}개</td><td>${avgOf(g.map(x => x.row.rank)).toFixed(1)}위</td><td>${(avgOf(g.map(x => x.m.mean)) * 100).toFixed(1)}%</td></tr>`;
});


// 자기인용 루프: 도메인 합산과 genrank.com 순위를 citations 원시값에서 재계산한다.
const domAggV = new Map();
for (const cat of DATA.categories) for (const d of cat.citations?.domains || []) {
  const cur = domAggV.get(d.domain) || { domain: d.domain, type: d.type, responses: 0, cats: 0 };
  cur.responses += d.responses; cur.cats++; domAggV.set(d.domain, cur);
}
const domRankV = [...domAggV.values()].sort((a, b) => b.responses - a.responses);
const selfCiteV = domAggV.get('genrank.com') || { responses: 0, cats: 0 };
const selfRankV = domRankV.findIndex(d => d.domain === 'genrank.com') + 1;
const selfTopCatsV = DATA.categories.filter(cat => (cat.citations?.domains || [])[0]?.domain === 'genrank.com');
const selfCatRowsV = DATA.categories.map(cat => {
  const doms = cat.citations?.domains || [];
  const self = doms.find(d => d.domain === 'genrank.com');
  const total = doms.reduce((a, d) => a + d.responses, 0);
  return { share: self && total ? self.responses / total : 0,
    cons: avgOf(ALL.filter(x => x.cat.key === cat.key).map(x => x.m.consensus)) };
});
const selfCorrV = corrOf(selfCatRowsV.map(c => c.share), selfCatRowsV.map(c => c.cons));


// 지지 기준선 왜곡: 카테고리 평균 지지·상대 지지를 원시 rates에서 재계산한다.
const relSupV = new Map();
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const cm = avgOf(items.map(x => x.m.mean));
  for (const x of items) relSupV.set(x, x.m.rates.filter(r => r >= cm).length);
}
const supCatsV = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key);
  return { cat, avgSup: avgOf(items.map(x => x.m.support)) };
});
const supZeroCatsV = supCatsV.filter(c => c.avgSup === 0);
const supLowCatsV = supCatsV.filter(c => c.avgSup < 1);
const supPoolCorrV = corrOf(supCatsV.map(c => Math.log(c.cat.brands)), supCatsV.map(c => c.avgSup));
const supQCorrV = corrOf(supCatsV.map(c => c.cat.questions), supCatsV.map(c => c.avgSup));
const supRootRowsV = [...new Set(DATA.categories.map(c => c.rootName))].map(rn => {
  const items = ALL.filter(x => x.cat.rootName === rn);
  return { rn, cats: DATA.categories.filter(c => c.rootName === rn).length,
    sup: avgOf(items.map(x => x.m.support)), rel: avgOf(items.map(x => relSupV.get(x))) };
}).sort((a, b) => a.sup - b.sup)
  .map(r => `<tr><th scope="row">${escHtml(r.rn)}</th><td>${r.cats}개</td><td>${r.sup.toFixed(2)}/6</td><td>${r.rel.toFixed(2)}/6</td></tr>`);


// 가중치 역설: 단독 최고/최저 AI 수와 가중 재정렬을 원시 rates에서 재계산한다.
const weightRowsV = MODELS.map((model, i) => `<tr><th scope="row">${model.name}</th><td>${model.weight}</td><td>${(avgOf(ALL.map(x => x.m.rates[i])) * 100).toFixed(1)}%</td><td>${ALL.filter(x => x.m.rates[i] === Math.max(...x.m.rates) && x.m.rates.filter(r => r === x.m.rates[i]).length === 1).length}개</td><td>${ALL.filter(x => x.m.rates[i] === Math.min(...x.m.rates) && x.m.rates.filter(r => r === x.m.rates[i]).length === 1).length}개</td></tr>`);
let wTopMeanV = 0, wTopOffV = 0, wGap5V = 0; const wGapsV = [];
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const byW = [...items].sort((a, b) => b.m.weightedMean - a.m.weightedMean || b.m.mean - a.m.mean);
  const byM = [...items].sort((a, b) => b.m.mean - a.m.mean);
  if (byW[0] !== byM[0]) wTopMeanV++;
  if (byW[0].row.rank !== 1) wTopOffV++;
  byW.forEach((x, i) => { const g = Math.abs(i - byM.indexOf(x)); wGapsV.push(g); if (g >= 5) wGap5V++; });
}




// AI 답변 목록 길이: 카테고리별 (상위 20개 언급 합 ÷ 답변 수)를 원시 cells에서 재계산한다.
const listLenRowsV = MODELS.map((model, i) => {
  const perCat = DATA.categories.map(cat => {
    const items = ALL.filter(x => x.cat.key === cat.key);
    const trials = items[0].row.cells[i].trials;
    return trials ? items.reduce((a, x) => a + x.row.cells[i].mentions, 0) / trials : 0;
  });
  return { model, mean: avgOf(perCat), median: medianUp(perCat) };
}).sort((a, b) => b.mean - a.mean);
const listLenTableV = listLenRowsV.map(x => `<tr><th scope="row">${x.model.name}</th><td>${x.mean.toFixed(2)}개</td><td>${x.median.toFixed(2)}개</td></tr>`);


// 숨은 합의 후보: 순위·합의도 조건을 원시 재계산값으로 다시 세어 표와 대조한다.
const hiddenV = ALL.filter(x => x.row.rank >= 11 && x.m.consensus >= 80)
  .sort((a, b) => b.m.consensus - a.m.consensus || b.m.support - a.m.support || a.row.rank - b.row.rank);
const topLowV = ALL.filter(x => x.row.rank <= 3 && x.m.consensus < 30);
const hiddenRowsV = hiddenV.slice(0, 10).map(x => `<tr><th scope="row"><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}#checker">${escHtml(x.row.name)}</a></th><td><a href="c/${x.cat.key}/">${escHtml(x.cat.name)}</a></td><td>${x.row.rank}위</td><td>${x.m.consensus}</td><td>${x.m.support}/6</td><td>${pct(x.m.mean)}</td></tr>`);


// 지지-안정성: 지지 단계별 순위 변동을 prevRank 원시값에서 재계산한다.
const supportMoveRowsV = [0, 1, 2, 3, 4, 5, 6].map(k => {
  const g = ALL.filter(x => x.row.prevRank != null && x.m.support === k);
  return { k, n: g.length, move: avgOf(g.map(x => Math.abs(x.row.prevRank - x.row.rank))),
    big: g.length ? g.filter(x => Math.abs(x.row.prevRank - x.row.rank) >= 3).length / g.length : 0,
    cons: avgOf(g.map(x => x.m.consensus)) };
});
const supportMoveTableV = supportMoveRowsV.map(r => `<tr><th scope="row">${r.k}/6</th><td>${r.n}개</td><td>${r.move.toFixed(2)}계단</td><td>${Math.round(r.big * 100)}%</td><td>${r.cons.toFixed(1)}</td></tr>`);


// 가족 내 갈림: 같은 제공자 쌍의 언급률 차이를 원시 rates에서 재계산한다.
const familyPairsV = [];
for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++)
  if (MODELS[i].provider === MODELS[j].provider) familyPairsV.push([i, j]);
const familyGapRowsV = familyPairsV.map(([i, j]) => {
  const gaps = ALL.map(x => Math.abs(x.m.rates[i] - x.m.rates[j]));
  return { a: MODELS[i], b: MODELS[j], mean: avgOf(gaps), median: medianUp(gaps),
    over30: gaps.filter(g => g >= 0.30).length, over50: gaps.filter(g => g >= 0.50).length };
});
const nonFamilyGapsV = [];
for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++)
  if (MODELS[i].provider !== MODELS[j].provider)
    for (const x of ALL) nonFamilyGapsV.push(Math.abs(x.m.rates[i] - x.m.rates[j]));
const familyGapTableV = familyGapRowsV.map(r => `<tr><th scope="row">${r.a.name} – ${r.b.name}</th><td>${(r.mean * 100).toFixed(1)}%p</td><td>${(r.median * 100).toFixed(1)}%p</td><td>${r.over30}개</td><td>${r.over50}개</td></tr>`);


// 점수 집중도: 카테고리별 1~5위 점수·언급 비중을 원시 score/totalM에서 재계산한다.
const scoreConcRowsV = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
  const scoreTotal = items.reduce((a, x) => a + x.row.score, 0);
  const mentionTotal = items.reduce((a, x) => a + x.m.totalM, 0);
  return { cat,
    scoreTop5: scoreTotal ? items.slice(0, 5).reduce((a, x) => a + x.row.score, 0) / scoreTotal : 0,
    mentionTop5: mentionTotal ? items.slice(0, 5).reduce((a, x) => a + x.m.totalM, 0) / mentionTotal : 0 };
});
const scoreConcTopV = [...scoreConcRowsV].sort((a, b) => (b.scoreTop5 - b.mentionTop5) - (a.scoreTop5 - a.mentionTop5)).slice(0, 5);
const scoreConcTableV = scoreConcTopV.map(r => `<tr><th scope="row"><a href="c/${r.cat.key}/">${escHtml(r.cat.name)}</a></th><td>${pct(r.scoreTop5)}</td><td>${pct(r.mentionTop5)}</td><td>+${((r.scoreTop5 - r.mentionTop5) * 100).toFixed(1)}%p</td></tr>`);

// 언급 격차: 최고−최저 언급률 절대 차이 분포를 원시 rates에서 재계산한다.
const gapRowsV = ALL.map(x => ({ x, gap: Math.max(...x.m.rates) - Math.min(...x.m.rates) }));
const gapBandsV = [[0, 0.05, '5%p 미만'], [0.05, 0.10, '5~10%p'], [0.10, 0.20, '10~20%p'], [0.20, 0.35, '20~35%p'], [0.35, 1.01, '35%p 이상']]
  .map(([lo, hi, label]) => { const g = gapRowsV.filter(r => r.gap >= lo && r.gap < hi);
    return `<tr><th scope="row">${label}</th><td>${g.length.toLocaleString()}개</td><td>${avgOf(g.map(r => r.x.m.consensus)).toFixed(1)}</td></tr>`; });
const gapTopV = [...gapRowsV].sort((a, b) => b.gap - a.gap).slice(0, 5);

// 카테고리 양극화: 카테고리별 합의도 평균·표준편차·80+/0 개수를 재계산한다.
const polarRowsV = DATA.categories.map(cat => {
  const g = ALL.filter(x => x.cat.key === cat.key);
  const mean = avgOf(g.map(x => x.m.consensus));
  const sd = Math.sqrt(avgOf(g.map(x => (x.m.consensus - mean) ** 2)));
  return { cat, mean, sd, high: g.filter(x => x.m.consensus >= 80).length,
    zero: g.filter(x => x.m.consensus === 0).length };
});
const polarTopV = [...polarRowsV].sort((a, b) => b.sd - a.sd).slice(0, 5);
const polarLowV = [...polarRowsV].sort((a, b) => a.sd - b.sd).slice(0, 3);

// 언급 지니계수: 카테고리별 총 언급 분포에서 독립 재계산한다.
const giniOfV = values => {
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  const total = sorted.reduce((a, v) => a + v, 0);
  return total ? (2 * sorted.reduce((a, v, i) => a + (i + 1) * v, 0)) / (n * total) - (n + 1) / n : 0;
};
const giniRowsV = DATA.categories.map(cat => {
  const g = ALL.filter(x => x.cat.key === cat.key);
  return { cat, gini: giniOfV(g.map(x => x.m.totalM)), cons: avgOf(g.map(x => x.m.consensus)) };
});
const giniTopV = [...giniRowsV].sort((a, b) => b.gini - a.gini).slice(0, 5);
const giniLowV = [...giniRowsV].sort((a, b) => a.gini - b.gini)[0];

// 순위 이동 비대칭: prevRank가 있는 브랜드의 부호 있는 이동을 재계산한다.
const moveSignedV = ALL.filter(x => x.row.prevRank != null)
  .map(x => x.row.prevRank - x.row.rank);
const moveUpV = moveSignedV.filter(m => m > 0);
const moveDownV = moveSignedV.filter(m => m < 0);

// 인용 유형별 단독 인용: citations domains의 type/models에서 재계산한다.
const citeTypeLabelsV = { portal: '포털', social: '소셜', shopping: '쇼핑', community: '커뮤니티', directory: '디렉터리', reference: '레퍼런스', media: '언론', public: '공공', other: '기타' };
const citeTypeRowsV = Object.entries(citeTypeLabelsV).map(([type, label]) => {
  const domains = DATA.categories.flatMap(c => (c.citations?.domains || []).filter(d => d.type === type));
  return { type, label, n: domains.length,
    single: domains.filter(d => d.models === 1).length,
    responses: domains.reduce((a, d) => a + d.responses, 0) };
}).filter(r => r.n > 0).sort((a, b) => (b.single / b.n) - (a.single / a.n));

// 이름 길이: 공백 제외 길이 구간별 합의도와 카테고리 평균 대비 편차를 재계산한다.
const catConsAvgLen2V = new Map(DATA.categories.map(c => [c.key,
  avgOf(ALL.filter(x => x.cat.key === c.key).map(x => x.m.consensus))]));
const nameLenRowsV = [[1, 3, '1~3자'], [4, 6, '4~6자'], [7, 10, '7~10자'], [11, Infinity, '11자 이상']]
  .map(([lo, hi, label]) => {
    const g = ALL.filter(x => { const len = [...x.row.name.replace(/\s/g, '')].length; return len >= lo && len <= hi; });
    return { label, n: g.length, cons: avgOf(g.map(x => x.m.consensus)),
      dev: avgOf(g.map(x => x.m.consensus - catConsAvgLen2V.get(x.cat.key))) };
  });

// 강한 추천 희소성: AI별 언급률 50% 이상 브랜드 수를 재계산한다.
const strongRowsV = MODELS.map((model, i) => ({ model,
  n: ALL.filter(x => x.m.rates[i] >= 0.5).length }));
const strongAllV = ALL.filter(x => Math.min(...x.m.rates) >= 0.5);

// 지지·합의 괴리: 지지/합의도 조합별 개수와 평균 언급률을 재계산한다.
const supConsRowsV = [
  { label: '지지 6/6 · 합의도 50 미만', g: ALL.filter(x => x.m.support === 6 && x.m.consensus < 50) },
  { label: '지지 6/6 · 합의도 80 이상', g: ALL.filter(x => x.m.support === 6 && x.m.consensus >= 80) },
  { label: '지지 2곳 이하 · 합의도 80 이상', g: ALL.filter(x => x.m.support <= 2 && x.m.consensus >= 80) },
  { label: '지지 2곳 이하 · 합의도 30 미만', g: ALL.filter(x => x.m.support <= 2 && x.m.consensus < 30) },
].map(r => ({ ...r, meanRate: avgOf(r.g.map(x => x.m.mean)) }));

// 전체 브랜드 탐색기 정적 상위 20행: 버팀 점수 내림차순(동점 평균 언급률)으로
// 다시 줄 세워 행 문자열을 그대로 대조한다.
const explorerTopV = [...ALL].sort((a, b) => b.m.robustScore - a.m.robustScore || b.m.mean - a.m.mean).slice(0, 20);
// 버팀 점수 5분위 사후 검증 재계산
const robustQuintilesV = (() => {
  const sorted = ALL.filter(x => x.row.prevRank != null)
    .map(x => ({ ...x, move: x.row.prevRank - x.row.rank }))
    .sort((a, b) => a.m.robustScore - b.m.robustScore);
  return [0, 1, 2, 3, 4].map(q => {
    const g = sorted.slice(Math.floor(q * sorted.length / 5), Math.floor((q + 1) * sorted.length / 5));
    return { q, lo: g[0]?.m.robustScore ?? 0, hi: g.at(-1)?.m.robustScore ?? 0, n: g.length,
      move: avgOf(g.map(x => Math.abs(x.move))),
      big: g.length ? g.filter(x => Math.abs(x.move) >= 3).length / g.length : 0 };
  });
})();

// 파레토 경계 재계산
const paretoByCatV = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const front = items.filter(x => !items.some(y => y !== x
    && y.m.mean >= x.m.mean && y.m.consensus >= x.m.consensus
    && (y.m.mean > x.m.mean || y.m.consensus > x.m.consensus)));
  return { cat, front };
});
const paretoAllV = paretoByCatV.flatMap(r => r.front);
const paretoWidestV = [...paretoByCatV].sort((a, b) => b.front.length - a.front.length)[0];

// 합의도 잭나이프 재계산 (rates에서 AI 하나씩 제외)
const jackOfV = x => {
  const cs = x.m.rates.map((_, i) => {
    const rest = x.m.rates.filter((_, j) => j !== i);
    const rMax = Math.max(...rest), rMin = Math.min(...rest);
    return rMax + rMin === 0 ? 0 : Math.round(100 * (1 - (rMax - rMin) / (rMax + rMin)));
  });
  return { cs, min: Math.min(...cs), max: Math.max(...cs), range: Math.max(...cs) - Math.min(...cs),
    maxIdx: cs.indexOf(Math.max(...cs)) };
};
const jackAllV = ALL.map(x => ({ x, ...jackOfV(x) }));
const jackRangesV = jackAllV.map(r => r.range).sort((a, b) => a - b);
const jackTopV = [...jackAllV].sort((a, b) => b.range - a.range).slice(0, 6);

// 인용 집중도-합의도 상관 재계산
const citeConcRowsV = DATA.categories.map(cat => {
  const domains = cat.citations?.domains || [];
  const tot = domains.reduce((a, d) => a + d.responses, 0);
  const hhi = tot ? domains.reduce((a, d) => a + (d.responses / tot) ** 2, 0) : 0;
  const items = ALL.filter(x => x.cat.key === cat.key);
  return { cat, hhi, cons: avgOf(items.map(x => x.m.consensus)),
    topShare: tot && domains.length ? domains[0].responses / tot : 0 };
});
const citeConcCorrV = corrOf(citeConcRowsV.map(r => r.hhi), citeConcRowsV.map(r => r.cons));
const citeConcSortedV = [...citeConcRowsV].sort((a, b) => a.hhi - b.hhi);
const citeConcLowV = citeConcSortedV.slice(0, Math.floor(citeConcSortedV.length / 2));
const citeConcHighV = citeConcSortedV.slice(Math.floor(citeConcSortedV.length / 2));
const citeConcTopV = [...citeConcRowsV].sort((a, b) => b.hhi - a.hhi).slice(0, 5);

// 한 AI만 믿으면: AI별 1위 픽의 공식 순위 분포 재계산
const singleTrustRowsV = MODELS.map((model, i) => {
  const picks = DATA.categories.map(cat =>
    ALL.filter(x => x.cat.key === cat.key)
      .sort((a, b) => b.m.rates[i] - a.m.rates[i] || a.row.rank - b.row.rank)[0]);
  const ranks = picks.map(x => x.row.rank).sort((a, b) => a - b);
  return { model, medianRank: ranks[Math.floor(ranks.length / 2)],
    meanRank: avgOf(ranks), outside5: picks.filter(x => x.row.rank > 5).length,
    cons: avgOf(picks.map(x => x.m.consensus)), sup: avgOf(picks.map(x => x.m.support)) };
});

// 지표 판별력 AUC: build의 평균 순위 방식과 달리 흔들린/안 흔들린
// 모든 쌍을 직접 세어(이기면 1, 동점이면 0.5) 독립 재계산한다.
const aucPairwiseV = scoreOf => {
  const pos = ALL.filter(x => x.row.prevRank != null && Math.abs(x.row.prevRank - x.row.rank) >= 3);
  const neg = ALL.filter(x => x.row.prevRank != null && Math.abs(x.row.prevRank - x.row.rank) < 3);
  let wins = 0;
  for (const p of pos) for (const n of neg)
    wins += scoreOf(p) > scoreOf(n) ? 1 : scoreOf(p) === scoreOf(n) ? 0.5 : 0;
  return { auc: wins / (pos.length * neg.length), pos: pos.length, neg: neg.length };
};
const aucRowsV = [
  { label: '버팀 점수 (낮을수록 흔들림)', ...aucPairwiseV(x => -x.m.robustScore) },
  { label: '무너짐 지수 (높을수록 흔들림)', ...aucPairwiseV(x => x.m.fragility) },
  { label: '편향도 (높을수록 흔들림)', ...aucPairwiseV(x => x.m.bias) },
  { label: '평균 언급률 (낮을수록 흔들림)', ...aucPairwiseV(x => -x.m.mean) },
  { label: '합의도 (낮을수록 흔들림)', ...aucPairwiseV(x => -x.m.consensus) },
  { label: '지지 AI 수 (적을수록 흔들림)', ...aucPairwiseV(x => -x.m.support) },
].sort((a, b) => b.auc - a.auc);

// 순위-지표 스피어만: build의 정렬 방식과 달리 "나보다 작은 값 수 +
// 동점의 절반"으로 순위를 매겨 독립 재계산한다. 합의 역전 쌍도 다시 센다.
const rankCountV = values => values.map(v =>
  values.filter(o => o < v).length + (values.filter(o => o === v).length + 1) / 2);
const spearmanRowsV = [
  { label: '평균 언급률', get: x => x.m.mean },
  { label: '버팀 점수', get: x => x.m.robustScore },
  { label: '지지 AI 수', get: x => x.m.support },
  { label: '합의도', get: x => x.m.consensus },
].map(({ label, get }) => {
  const perCat = DATA.categories.map(cat => {
    const items = ALL.filter(x => x.cat.key === cat.key);
    return corrOf(rankCountV(items.map(x => x.row.rank)), rankCountV(items.map(get)));
  });
  const sorted = [...perCat].sort((a, b) => a - b);
  return { label, mean: avgOf(perCat), median: sorted[Math.floor(sorted.length / 2)],
    negCats: perCat.filter(v => v < 0).length, posCats: perCat.filter(v => v > 0).length };
});
let consInvV = 0, consTieV = 0, consAllV = 0;
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    consAllV++;
    if (items[i].m.consensus < items[j].m.consensus) consInvV++;
    else if (items[i].m.consensus === items[j].m.consensus) consTieV++;
  }
}

// 인용 유형 다양성: 유형별 비중에서 엔트로피를 독립 재계산한다.
const citeEntropyRowsV = DATA.categories.map(cat => {
  const domains = cat.citations?.domains || [];
  const tot = domains.reduce((a, d) => a + d.responses, 0);
  const byType = {};
  for (const d of domains) byType[d.type] = (byType[d.type] || 0) + d.responses;
  const entropy = tot ? Object.values(byType).reduce((a, v) => {
    const p = v / tot; return a - p * Math.log(p);
  }, 0) : 0;
  const items = ALL.filter(x => x.cat.key === cat.key);
  return { cat, types: Object.keys(byType).length, norm: entropy / Math.log(9),
    effTypes: Math.exp(entropy), cons: avgOf(items.map(x => x.m.consensus)) };
});
const citeEntropySortedV = [...citeEntropyRowsV].sort((a, b) => a.norm - b.norm);
const citeEntropyMedianV = citeEntropySortedV[Math.floor(citeEntropySortedV.length / 2)];
const citeEffMedianV = [...citeEntropyRowsV].map(r => r.effTypes).sort((a, b) => a - b)[Math.floor(citeEntropyRowsV.length / 2)];
const citeEntropyCorrV = corrOf(citeEntropyRowsV.map(r => r.norm), citeEntropyRowsV.map(r => r.cons));

// 분야별 한눈에 표: 분야 집계 전 행을 독립 재계산한다.
const fieldRowsV = [...new Set(DATA.categories.map(c => c.rootName))].map(rn => {
  const items = ALL.filter(x => x.cat.rootName === rn);
  const cats = DATA.categories.filter(c => c.rootName === rn).length;
  return { rn, cats, n: items.length,
    avg: Math.round(avgOf(items.map(x => x.m.consensus))),
    robust: Math.round(avgOf(items.map(x => x.m.robustScore))),
    cons80: items.filter(x => x.m.consensus >= 80).length,
    zero: items.filter(x => x.m.consensus === 0).length,
    solo: items.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8).length,
    weakTop1: items.filter(x => x.row.rank === 1 && x.m.support < 5).length };
}).sort((a, b) => b.avg - a.avg);

for (const [label, needle] of [
  ...fieldRowsV.map(f => [`분야 표 ${f.rn} 행`,
    `<tr><th scope="row">${escHtml(f.rn)}</th><td>${f.cats}개</td><td>${f.n}개</td><td>${f.avg}</td><td>${f.robust}</td><td>${f.cons80}개</td><td>${f.zero}개</td><td>${f.solo}개</td><td>${f.weakTop1}/${f.cats}곳</td></tr>`]),
  ['탐색기 조건 주소 복사 버튼', '<button type="button" class="alt-btn" id="explorerShare">이 조건 주소 복사</button>'],
  ['인용 유형 다양성 중앙값·상관', `정규화 다양성의 중앙값은 <strong>${citeEntropyMedianV.norm.toFixed(2)}</strong>입니다. 실효 유형 수(exp(엔트로피))로 바꾸면 중앙값 <strong>${citeEffMedianV.toFixed(1)}가지</strong>`],
  ['인용 유형 다양성 상관', `다양성과 카테고리 평균 합의도의 상관은 <strong>${citeEntropyCorrV.toFixed(2)}</strong>로 사실상 무관합니다`],
  ...citeEntropySortedV.slice(0, 5).map(r => [`인용 유형 다양성 표 ${r.cat.name} 행`,
    `<tr><th scope="row"><a href="c/${r.cat.key}/">${escHtml(r.cat.name)}</a></th><td>${r.types}종</td><td>${r.norm.toFixed(2)}</td><td>${r.effTypes.toFixed(1)}가지</td><td>${r.cons.toFixed(1)}</td></tr>`]),
  ['합의 역전 쌍', `위 순위의 합의도가 아래 순위보다 낮은 쌍이 <strong>${consInvV.toLocaleString()}/${consAllV.toLocaleString()}쌍(${Math.round(consInvV / consAllV * 100)}%)</strong>이고, 합의도 동점 쌍 ${consTieV.toLocaleString()}쌍을 빼면 ${Math.round(consInvV / (consAllV - consTieV) * 100)}%입니다`],
  ...spearmanRowsV.map(r => [`스피어만 표 ${r.label} 행`,
    `<tr><th scope="row">${r.label}</th><td>${r.mean.toFixed(2)}</td><td>${r.median.toFixed(2)}</td><td>${r.negCats}/${DATA.categories.length}곳</td><td>${r.posCats}곳</td></tr>`]),
  ['AUC 표본 수', `3계단 이상 흔들린 브랜드 ${aucRowsV[0].pos}개와 그렇지 않은 ${aucRowsV[0].neg.toLocaleString()}개를`],
  ...aucRowsV.map(r => [`AUC 표 ${r.label} 행`,
    `<tr><th scope="row">${r.label}</th><td>${r.auc.toFixed(3)}</td><td>+${((r.auc - 0.5) * 100).toFixed(1)}%p</td></tr>`]),
  ...singleTrustRowsV.map(r => [`한 AI만 믿으면 표 ${r.model.name} 행`,
    `<tr><th scope="row">${r.model.name}</th><td>${r.meanRank.toFixed(1)}위</td><td>${r.medianRank}위</td><td>${r.outside5}/${DATA.categories.length}곳</td><td>${r.cons.toFixed(1)}</td><td>${r.sup.toFixed(2)}/6</td></tr>`]),
  ['인용 집중도 상관·절반 비교', `집중도와 카테고리 평균 합의도의 상관은 <strong>${citeConcCorrV.toFixed(2)}</strong>입니다. 집중도가 낮은 절반(카테고리 ${citeConcLowV.length}개)의 평균 합의도는 ${avgOf(citeConcLowV.map(r => r.cons)).toFixed(1)}, 높은 절반(${citeConcHighV.length}개)은 ${avgOf(citeConcHighV.map(r => r.cons)).toFixed(1)}로`],
  ...citeConcTopV.map(r => [`인용 집중도 상위 행 ${r.cat.name}`,
    `<td>${r.hhi.toFixed(3)}</td><td>${pct(r.topShare)}</td><td>${r.cons.toFixed(1)}</td>`]),
  ['잭나이프 중앙값·50 이상·0 범위', `범위(최대−최소) 중앙값은 <strong>${jackRangesV[Math.floor(jackRangesV.length / 2)]}</strong>, 평균 ${avgOf(jackRangesV).toFixed(1)}이고, 범위가 50 이상인 브랜드가 <strong>${jackAllV.filter(r => r.range >= 50).length}개</strong>입니다. 반대로 어느 AI를 빼도 합의도가 그대로인 브랜드는 ${jackAllV.filter(r => r.range === 0).length}개뿐입니다`],
  ...jackTopV.map(r => [`잭나이프 상위 행 ${r.x.row.name}`,
    `<td>${escHtml(r.x.cat.name)}</td><td>${r.x.m.consensus}</td><td>${r.min}~${r.max} (폭 ${r.range})</td><td>${MODELS[r.maxIdx].name} 제외 시 ${r.max}</td>`]),
  ['파레토 경계 총수·지배 수', `전체 ${ALL.length.toLocaleString('ko-KR')}개 중 <strong>${paretoAllV.length}개</strong>만 남고, 나머지 ${ALL.length - paretoAllV.length}개는`],
  ['파레토 1위·6위 아래 수', `공식 1위 ${DATA.categories.length}개 중 ${paretoAllV.filter(x => x.row.rank === 1).length}개는 이 경계 위에 있지만, 경계 후보 중 <strong>${paretoAllV.filter(x => x.row.rank > 5).length}개는 공식 6위 아래</strong>`],
  ...paretoWidestV.front.map(x => [`파레토 최광 카테고리 행 ${x.row.name}`,
    `<td>${x.row.rank}위</td><td>${pct(x.m.mean)}</td><td>${x.m.consensus}</td><td>${x.m.support}/6</td>`]),
  ['버팀 5분위 양끝', `하위 20%(버팀 ${robustQuintilesV[0].lo}~${robustQuintilesV[0].hi})는 평균 <strong>${robustQuintilesV[0].move.toFixed(2)}계단</strong> 움직였고 3계단 이상 변동이 ${pct(robustQuintilesV[0].big)}였지만, 상위 20%(버팀 ${robustQuintilesV[4].lo}~${robustQuintilesV[4].hi})는 평균 <strong>${robustQuintilesV[4].move.toFixed(2)}계단</strong>, 3계단 이상은 ${pct(robustQuintilesV[4].big)}뿐이었습니다`],
  ...robustQuintilesV.map(r => [`버팀 5분위 표 ${r.q + 1}행`, `<tr><th scope="row">${r.q === 0 ? '하위 20%' : r.q === 4 ? '상위 20%' : `중간 ${r.q + 1}/5`} (버팀 ${r.lo}~${r.hi})</th><td>${r.n}개</td><td>${r.move.toFixed(2)}계단</td><td>${pct(r.big)}</td></tr>`]),
  ...[['safe', '안전 후보', ALL.filter(x => x.m.support >= 5 && x.m.fragility <= 10 && x.m.consensus >= 50).length],
    ['hidden', '숨은 합의', ALL.filter(x => x.row.rank >= 11 && x.m.consensus >= 80).length],
    ['risk', '흔들릴 위험', ALL.filter(x => x.m.fragility >= 40).length]]
    .map(([key, label, n]) => [`탐색기 프리셋 ${label} 개수`,
      `data-explorer-preset="${key}" aria-pressed="false" title="`, ]),
  ...[['safe', '안전 후보', ALL.filter(x => x.m.support >= 5 && x.m.fragility <= 10 && x.m.consensus >= 50).length],
    ['hidden', '숨은 합의', ALL.filter(x => x.row.rank >= 11 && x.m.consensus >= 80).length],
    ['risk', '흔들릴 위험', ALL.filter(x => x.m.fragility >= 40).length]]
    .map(([key, label, n]) => [`탐색기 프리셋 ${label} 표기`, `>${label} ${n}개</button>`]),
  ['탐색기 CSV 버튼', '<button type="button" class="alt-btn" id="explorerCsv">필터 결과 전체 CSV</button>'],
  ['탐색기 전체 수 문구', `전체 ${ALL.length.toLocaleString('ko-KR')}개 중 버팀 점수 상위 20개입니다`],
  ...explorerTopV.map((x, i) => [`탐색기 정적 ${i + 1}행 ${x.row.name}`,
    `<td>${escHtml(x.cat.rootName)} · ${escHtml(x.cat.name)}</td><td>${x.row.rank}위</td><td>${x.m.verdict}</td><td>${x.m.consensus}</td><td>${x.m.support}/6</td><td>${pct(x.m.mean)}</td><td>${x.m.robustScore}</td><td>${guideLevelOfV(x.m) === 'go' ? '다음 주 측정까지' : guideLevelOfV(x.m) === 'hold' ? '이미 만료에 가까움' : '다음 측정 전까지만'}</td><td class="rates">${x.m.mentions.join('·')}/${x.row.cells[0].trials}</td>`]),
  ['합의 보정 1위 변경 카테고리 수', `1위가 ${rerankTop1Changed}곳에서 바뀝니다`],
  ['합의 보정 5계단 이상 벌어진 브랜드 수', `${ALL.length.toLocaleString()}개 브랜드 중 ${rerankGap5}개는`],
  ['통계적 동률 이웃 쌍', `이웃 순위 ${tiePairs.toLocaleString()}쌍 중 <strong>${tieTied.toLocaleString()}쌍(${Math.round(tieTied / tiePairs * 100)}%)`],
  ['1·2위 동률 카테고리 수', `카테고리 ${DATA.categories.length}개 중 ${tie12}개(${Math.round(tie12 / DATA.categories.length * 100)}%)가 동률`],
  ['측정 구간', `측정 구간 ${DATA.window.from_week} ~ ${DATA.window.to_week}`],
  ['합의도 0 브랜드 수', `전체 ${ALL.length.toLocaleString()}개 중 <strong>${consZero.length}개(${Math.round(consZero.length / ALL.length * 100)}%)</strong>`],
  ['합의도 0 중 지지 4곳 이상', `그중 ${consZeroSup4}개는 지지 AI가 4곳 이상`],
  ['절사 합의도 전체 평균', `절사 합의도 ${avgOf(ALL.map(x => x.trimConsensus)).toFixed(1)}이고`],
  ...trialBandRows.map((row, i) => [`표본 해상도 구간 표 ${i + 1}행`, row]),
  ...kingmakerRows.map((row, i) => [`킹메이커 표 ${MODELS[i].name} 행`, row]),
  ['점수 감사 이웃 쌍·어긋남', `이웃 순위 ${scorePairN.toLocaleString()}쌍 전부 일치합니다(어긋난 쌍 ${scoreViol}쌍)`],
  ['점수 감사 언급 역전 쌍', `총 언급 횟수가 적은 쌍이 ${mentionInv}쌍(${Math.round(mentionInv / scorePairN * 100)}%)`],
  ['점수 감사 언급 동률 쌍·역전 카테고리', `언급 횟수가 같은 쌍도 ${mentionEq}쌍입니다. 이런 역전은 카테고리 ${DATA.categories.length}개 중 ${inversionCatKeys.size}개 전부`],
  ['점수 감사 언급 순위 차이', `평균 ${avgOf(mentionRankDiffs).toFixed(2)}계단 벌어지고, ${mentionRankDiffs.filter(d => d >= 5).length}개 브랜드는 5계단 이상 차이 나며, 정확히 일치하는 브랜드는 전체 ${ALL.length.toLocaleString()}개 중 ${mentionRankDiffs.filter(d => d === 0).length}개뿐`],
  ['점수 감사 언급 최다≠1위 카테고리 수', `언급 횟수가 가장 많은 브랜드가 1위가 아닌 카테고리도 ${top1NotMax.length}개`],
  ...auditExampleRows.map((row, i) => [`점수 감사 예시 표 ${i + 1}행`, row]),
  ['점수 감사 언급 1회당 점수 중앙값', `총 언급 8회 이상인 브랜드 ${spmRows.length.toLocaleString()}개의 중앙값은 ${medianUp(spmRows.map(r => r.spm)).toFixed(2)}점`],
  ['점수 감사 카테고리 안 비율', `최대·최소 비율의 중앙값이 ${medianUp(spmRatios).toFixed(2)}배이고 카테고리 ${DATA.categories.length}개 중 ${spmRatios.filter(r => r >= 1.5).length}개는 1.5배 이상`],
  ['점수 감사 가중 비중 상관', `가중치 큰 AI의 언급 비중과 상관 ${corrOf(demeanedOf(r => r.spm), demeanedOf(r => r.weightedShare)).toFixed(2)}로`],
  ['점수 역산 결정계수·상대오차', `브랜드 ${auditOls.n.toLocaleString()}개, 결정계수 R² ${auditOls.r2.toFixed(3)}, 중앙값 상대오차 ${(auditOls.medianRelErr * 100).toFixed(1)}%`],
  ['점수 역산 최고·최저 AI', `언급 1회의 추정 점수는 ${MODELS[auditOls.coef.indexOf(auditCoefMax)].name} ${auditCoefMax.toFixed(2)}점으로 가장 높고 ${MODELS[auditOls.coef.indexOf(auditCoefMin)].name} ${auditCoefMin.toFixed(2)}점으로 가장 낮아 ${(auditCoefMax / auditCoefMin).toFixed(2)}배 차이`],
  ['점수 역산 가중치당 값', `높은 네 AI가 ${auditPerWeightSorted[2].toFixed(1)}~${auditPerWeightSorted[5].toFixed(1)}로 비슷하지만 ${MODELS[auditPerWeightOrder[0]].name} ${auditPerWeight[auditPerWeightOrder[0]].toFixed(1)}, ${MODELS[auditPerWeightOrder[1]].name} ${auditPerWeight[auditPerWeightOrder[1]].toFixed(1)}로 낮아`],
  ...auditCoefRows.map((row, i) => [`점수 역산 표 ${MODELS[i].name} 행`, row]),
  ['점수 역산 민감도(언급 20회 이상)', `총 언급 20회 이상 브랜드 ${auditOls20.n.toLocaleString()}개만으로 다시 역산해도 R² ${auditOls20.r2.toFixed(3)}, 최고·최저 AI의 언급 1회 추정 점수 비율은 ${(Math.max(...auditOls20.coef) / Math.min(...auditOls20.coef)).toFixed(2)}배`],
  ...moveGroupRows.map((row, i) => [`순위 변동 폭별 합의도 표 ${i + 1}행`, row]),
  ['순위 구간 안 변동·합의도', moveBandText],
  ...scriptRows.map((row, i) => [`이름 표기별 합의도 표 ${i + 1}행`, row]),
  ['언급 집중도 중앙값·극단', `공식 순위 1~5위가 차지하는 총 언급 비중의 중앙값은 ${pct(concMedianV)}인데, 가장 몰린 <a href="c/${concCatsV[0].cat.key}/">${escHtml(concCatsV[0].cat.name)}</a>은 ${pct(concCatsV[0].top5)}, 가장 퍼진 <a href="c/${concCatsV.at(-1).cat.key}/">${escHtml(concCatsV.at(-1).cat.name)}</a>은 ${pct(concCatsV.at(-1).top5)}입니다`],
  ['언급 집중도·합의도 상관', `평균 합의도가 높은 것은 아니었습니다(상관 ${concCorrV.toFixed(2)})`],
  ['API 수집 호출 총수', `전체 수집 한 번은 API 호출 ${2 + DATA.categories.length * 6}건입니다(모델·카테고리 각 1건 + 카테고리 ${DATA.categories.length}개 × 매트릭스·순위·순위 재확인·동시언급·인용·질문 6종)`],
  ['AI별 1위 픽 만장일치', `같은 답은 ${pickUnanimousV}곳뿐입니다`],
  ['AI별 1위 픽 평균 개수', `서로 다른 1위 픽이 평균 ${avgOf(pickCatsV.map(c => c.distinct)).toFixed(2)}개 나옵니다`],
  ...pickRowsV.map((row, i) => [`1위 픽 표 ${MODELS[i].name} 행`, row]),
  ['침묵 셀 총수', `언급 0회인 칸은 ${silenceCellsV}칸`],
  ...silenceRowsV.map((row, i) => [`침묵 표 ${MODELS[i].name} 행`, row]),
  ['TOP20 진입자 수', `순위권 밖에서 들어온 브랜드는 <strong>${entrantsV.length}개(${Math.round(entrantsV.length / ALL.length * 100)}%)</strong>`],
  ...boundaryRowsV.map((row, i) => [`TOP20 경계 표 ${i + 1}행`, row]),
  ['판정 뒤집힘 브랜드', `언급 한 번 차이로 판정이 뒤집히는 브랜드가 ${borderFlipBrandsV.size}개입니다`],
  ['판정 경계 칸·브랜드', `<strong>${borderCellsV.toLocaleString()}칸(${Math.round(borderCellsV / (ALL.length * N) * 100)}%)</strong>`],
  ['판정 경계 브랜드 수', `경계 칸을 가진 브랜드 자체는 ${borderBrandsV.size}개`],
  ['허브 1위 지목', `남들의 답변에 가장 자주 끼어드는 이름, ${escHtml(hubTopV[0].row.name)} ${hubTopV[0].hubIndegree}회 지목`],
  ['허브 지목 0 브랜드', `누구의 목록에도 없는 브랜드가 <strong>${hubZeroV}개(${Math.round(hubZeroV / ALL.length * 100)}%)</strong>`],
  ...hubRowsV.map((row, i) => [`허브 표 ${i + 1}행`, row]),
  ['TOP5 평균 겹침', `다섯 중 ${top5OverallV.toFixed(2)}개 겹침`],
  ...top5TableRowsV.map((row, i) => [`TOP5 겹침 표 ${i + 1}행`, row]),
  ['1위 수성 수', `지난주 1위는 ${top1KeptV}/${DATA.categories.length}곳이 그대로 1위입니다`],
  ...persistRowsV.map((row, i) => [`순위 지속성 표 ${i + 1}행`, row]),
  ['인용률·합의도 상관', `평균 합의도의 상관은 ${citeCorrV.toFixed(2)}로 사실상 무관합니다`],
  ...citeRowsV.map((row, i) => [`인용 습관 표 ${MODELS[i].name} 행`, row]),
  ...weightRowsV.map((row, i) => [`가중치 역설 표 ${MODELS[i].name} 행`, row]),
  ['가중 재정렬 1위 갈림', `단순 평균 언급률 기준과 1위가 ${wTopMeanV}곳, 공식 1위와는 ${wTopOffV}/${DATA.categories.length}곳 갈리고, 브랜드별 순위는 평균 ${avgOf(wGapsV).toFixed(2)}계단 움직입니다(5계단 이상 ${wGap5V}개)`],
  ['지지 0 카테고리 수', `지지 0/6인데 1위인 카테고리가 ${supZeroCatsV.length}곳 있습니다`],
  ['지지 왜곡 상관', `브랜드 풀 크기의 상관은 ${supPoolCorrV.toFixed(2)}, 질문 수와의 상관은 ${supQCorrV.toFixed(2)}`],
  ['지지 1곳 미만 카테고리', `평균 지지가 1곳 미만인 카테고리가 ${supLowCatsV.length}곳입니다`],
  ...supRootRowsV.map((row, i) => [`지지 왜곡 분야 표 ${i + 1}행`, row]),
  ['자기인용 순위·횟수', `genrank.com 자체가 ${selfRankV}위(${selfCiteV.responses.toLocaleString()}회, ${selfCiteV.cats}/${DATA.categories.length}개 카테고리에서 인용)`],
  ['자기인용 1위 카테고리', `인용 1위 도메인이 genrank.com인 곳도 ${selfTopCatsV.length}곳`],
  ['자기인용 합의 상관', `평균 합의도의 상관은 ${selfCorrV.toFixed(2)}로`],
  ['인용 도메인 총수', `고유 도메인은 ${domRankV.length}개이고`],
  ['합의 프리미엄 부분상관', `부분상관은 ${partialV.toFixed(2)}로 사실상 0`],
  ['합의 프리미엄 상관 쌍', `평균 언급률의 상관은 ${rSM.toFixed(2)}, 합의도와의 상관은 ${rSC.toFixed(2)}입니다`],
  ...consBandRowsV.map((row, i) => [`합의도 구간 순위 표 ${i + 1}행`, row]),
  ['파트너 상호 지목', `상호 지목은 ${recipV.length.toLocaleString()}건(${Math.round(recipV.length / pEdgesV.length * 100)}%)`],
  ['파트너 일방 상향', `${Math.round(onewayUpV.length / onewayV.length * 100)}%(${onewayUpV.length.toLocaleString()}건)는 하위권 브랜드가 상위권 브랜드를 지목`],
  ['파트너 순위 차이', `평균 순위 차이는 ${avgOf(onewayV.map(e => e.from.rank - e.to.rank)).toFixed(1)}계단입니다`],
  ['파트너 외부 지목', `나머지 ${pOutsideV.toLocaleString()}건은 상위 20개 밖`],
  ['목록 길이 최장·최단', `가장 길게 나열하는 AI는 <strong>${listLenRowsV[0].model.name}(답변당 ${listLenRowsV[0].mean.toFixed(2)}개)</strong>, 가장 짧게 추리는 AI는 <strong>${listLenRowsV.at(-1).model.name}(${listLenRowsV.at(-1).mean.toFixed(2)}개)</strong>로 약 ${(listLenRowsV[0].mean / listLenRowsV.at(-1).mean).toFixed(2)}배 차이입니다`],
  ...listLenTableV.map((row, i) => [`목록 길이 표 ${i + 1}행`, row]),
  ['숨은 합의 후보 수', `순위 아래에 숨은 합의 후보 ${hiddenV.length}개`],
  ['숨은 합의 평균', `평균 공식 순위 ${avgOf(hiddenV.map(x => x.row.rank)).toFixed(1)}위, 평균 합의도 ${avgOf(hiddenV.map(x => x.m.consensus)).toFixed(1)}, 그중 지지 6/6인 브랜드 ${hiddenV.filter(x => x.m.support === 6).length}개`],
  ['상위권 저합의 수', `합의도가 30 미만인 브랜드도 ${topLowV.length}개라`],
  ...hiddenRowsV.map((row, i) => [`숨은 합의 표 ${i + 1}행`, row]),
  ['지지 안정성 양끝', `지지 0/6인 브랜드는 평균 <strong>${supportMoveRowsV[0].move.toFixed(2)}계단</strong> 움직이고 ${Math.round(supportMoveRowsV[0].big * 100)}%가 3계단 이상 흔들린 반면, 지지 6/6인 브랜드는 평균 <strong>${supportMoveRowsV[6].move.toFixed(2)}계단</strong>, 3계단 이상 변동은 ${Math.round(supportMoveRowsV[6].big * 100)}%뿐입니다`],
  ...supportMoveTableV.map((row, i) => [`지지 안정성 표 ${i + 1}행`, row]),
  ['가족 내 갈림 평균', `평균 <strong>${(avgOf(familyGapRowsV.map(r => r.mean)) * 100).toFixed(1)}%p</strong>로 다른 가족 쌍 평균 ${(avgOf(nonFamilyGapsV) * 100).toFixed(1)}%p보다 작지만, 차이가 30%p 이상 벌어지는 경우가 두 가족 쌍을 합쳐 <strong>${familyGapRowsV.reduce((a, r) => a + r.over30, 0)}건</strong>`],
  ...familyGapTableV.map((row, i) => [`가족 내 갈림 표 ${i + 1}행`, row]),
  ['점수 집중도 중앙값', `점수 기준 중앙값은 <strong>${pct(medianUp(scoreConcRowsV.map(r => r.scoreTop5)))}</strong>, 언급 횟수 기준 중앙값은 <strong>${pct(medianUp(scoreConcRowsV.map(r => r.mentionTop5)))}</strong>입니다. 카테고리 ${DATA.categories.length}곳 중 <strong>${scoreConcRowsV.filter(r => r.scoreTop5 > r.mentionTop5).length}곳</strong>에서 점수 집중도가 언급 집중도보다 높아`],
  ['점수 집중도 상관', `두 집중도의 상관은 ${corrOf(scoreConcRowsV.map(r => r.scoreTop5), scoreConcRowsV.map(r => r.mentionTop5)).toFixed(2)}로`],
  ...scoreConcTableV.map((row, i) => [`점수 집중도 표 ${i + 1}행`, row]),
  ['언급 격차 중앙값·분포', `중앙값은 <strong>${(medianUp(gapRowsV.map(r => r.gap)) * 100).toFixed(1)}%p</strong>이고, <strong>${gapRowsV.filter(r => r.gap < 0.10).length.toLocaleString()}개(${Math.round(gapRowsV.filter(r => r.gap < 0.10).length / ALL.length * 100)}%)는 10%p 미만</strong>`],
  ['언급 격차 50%p 이상', `50%p 이상 벌어지는 브랜드는 <strong>${gapRowsV.filter(r => r.gap >= 0.50).length}개</strong>뿐`],
  ...gapBandsV.map((row, i) => [`언급 격차 구간 표 ${i + 1}행`, row]),
  ['언급 격차 최대 사례', `격차가 가장 큰 사례: ${gapTopV.map(r => `${escHtml(r.x.row.name)}(${escHtml(r.x.cat.name)}, ${(r.gap * 100).toFixed(0)}%p)`).join(' · ')}`],
  ['양극화 중앙값·공존 카테고리', `표준편차의 중앙값은 <strong>${medianUp(polarRowsV.map(r => r.sd)).toFixed(1)}</strong>입니다. 카테고리 ${DATA.categories.length}곳 중 <strong>${polarRowsV.filter(r => r.high > 0 && r.zero > 0).length}곳</strong>은`],
  ...polarTopV.map((r, i) => [`양극화 표 ${i + 1}행`, `<tr><th scope="row"><a href="c/${r.cat.key}/">${escHtml(r.cat.name)}</a></th><td>${r.mean.toFixed(1)}</td><td>${r.sd.toFixed(1)}</td><td>${r.high}개</td><td>${r.zero}개</td></tr>`]),
  ['양극화 최소 카테고리', `가장 고른 카테고리는 ${polarLowV.map(r => `${escHtml(r.cat.name)}(표준편차 ${r.sd.toFixed(1)})`).join(' · ')}입니다`],
  ['지니계수 중앙값·극단', `카테고리 중앙값은 <strong>${medianUp(giniRowsV.map(r => r.gini)).toFixed(2)}</strong>입니다. 가장 몰린 <a href="c/${giniTopV[0].cat.key}/">${escHtml(giniTopV[0].cat.name)}</a>은 <strong>${giniTopV[0].gini.toFixed(2)}</strong>, 가장 고른 <a href="c/${giniLowV.cat.key}/">${escHtml(giniLowV.cat.name)}</a>은 <strong>${giniLowV.gini.toFixed(2)}</strong>`],
  ['지니계수·합의도 상관', `지니계수와 평균 합의도의 상관은 ${corrOf(giniRowsV.map(r => r.gini), giniRowsV.map(r => r.cons)).toFixed(2)}로`],
  ...giniTopV.map((r, i) => [`지니계수 표 ${i + 1}행`, `<tr><th scope="row"><a href="c/${r.cat.key}/">${escHtml(r.cat.name)}</a></th><td>${r.gini.toFixed(2)}</td><td>${r.cons.toFixed(1)}</td></tr>`]),
  ['이동 비대칭 상승·하락', `브랜드 ${moveSignedV.length.toLocaleString()}개 중 상승은 <strong>${moveUpV.length}개(평균 ${avgOf(moveUpV).toFixed(2)}계단)</strong>, 하락은 <strong>${moveDownV.length}개(평균 ${avgOf(moveDownV.map(m => -m)).toFixed(2)}계단)</strong>, 제자리는 ${moveSignedV.filter(m => m === 0).length}개입니다`],
  ['이동 비대칭 진입자', `그 빈자리를 채운 진입자는 ${ALL.filter(x => x.row.prevRank == null || x.row.prevRank > 20).length}개입니다`],
  ['이동 비대칭 표 상승 행', `<tr><th scope="row">상승</th><td>${moveUpV.length}개</td><td>${avgOf(moveUpV).toFixed(2)}계단</td></tr>`],
  ['이동 비대칭 표 하락 행', `<tr><th scope="row">하락</th><td>${moveDownV.length}개</td><td>${avgOf(moveDownV.map(m => -m)).toFixed(2)}계단</td></tr>`],
  ['인용 유형 단독 최다·포털', `<strong>${citeTypeRowsV[0].label}</strong> 유형이 ${citeTypeRowsV[0].n}개 중 ${citeTypeRowsV[0].single}개(<strong>${Math.round(citeTypeRowsV[0].single / citeTypeRowsV[0].n * 100)}%</strong>)로 가장 단독 인용이 잦고, 포털은 ${citeTypeRowsV.find(r => r.type === 'portal').n}개 중 ${citeTypeRowsV.find(r => r.type === 'portal').single}개(${Math.round(citeTypeRowsV.find(r => r.type === 'portal').single / citeTypeRowsV.find(r => r.type === 'portal').n * 100)}%)뿐입니다`],
  ...citeTypeRowsV.map((r, i) => [`인용 유형 표 ${i + 1}행`, `<tr><th scope="row">${r.label}</th><td>${r.n}개</td><td>${r.single}개</td><td>${Math.round(r.single / r.n * 100)}%</td><td>${r.responses.toLocaleString()}회</td></tr>`]),
  ['이름 길이 구간 비교', `4~6자 브랜드 ${nameLenRowsV[1].n}개의 평균 합의도는 ${nameLenRowsV[1].cons.toFixed(1)}인데, 11자 이상 브랜드 ${nameLenRowsV[3].n}개는 <strong>${nameLenRowsV[3].cons.toFixed(1)}</strong>입니다. 카테고리 평균을 빼도 11자 이상 구간은 <strong>편차 ${nameLenRowsV[3].dev.toFixed(1)}</strong>`],
  ...nameLenRowsV.map((r, i) => [`이름 길이 표 ${i + 1}행`, `<tr><th scope="row">${r.label}</th><td>${r.n}개</td><td>${r.cons.toFixed(1)}</td><td>${r.dev >= 0 ? '+' : ''}${r.dev.toFixed(1)}</td></tr>`]),
  ['강한 추천 희소성', `어느 한 AI에서라도 언급률 50% 이상인 브랜드는 <strong>${ALL.filter(x => Math.max(...x.m.rates) >= 0.5).length}개(${Math.round(ALL.filter(x => Math.max(...x.m.rates) >= 0.5).length / ALL.length * 100)}%)</strong>, 여섯 AI 모두 50% 이상인 브랜드는 <strong>${strongAllV.length}개</strong>뿐입니다. 카테고리 1위 ${DATA.categories.length}개 중에서도 한 AI 이상이 절반 넘게 언급하는 경우는 ${ALL.filter(x => x.row.rank === 1 && Math.max(...x.m.rates) >= 0.5).length}개라`],
  ...strongRowsV.map((r, i) => [`강한 추천 표 ${MODELS[i].name} 행`, `<tr><th scope="row">${r.model.name}</th><td>${r.n}개</td></tr>`]),
  ['강한 추천 전원 목록', `여섯 AI 모두 50% 이상인 브랜드: ${strongAllV.map(x => `${escHtml(x.row.name)}(${escHtml(x.cat.name)})`).join(' · ')}.`],
  ['지지·합의 괴리 양쪽', `지지 6/6인데 합의도 50 미만인 브랜드가 <strong>${supConsRowsV[0].g.length}개</strong>(전부 언급은 하지만 세기가 갈림), 지지 2곳 이하인데 합의도 80 이상인 브랜드가 <strong>${supConsRowsV[2].g.length}개</strong>(전부 드물게만 언급해 고르게 낮음, 평균 언급률 ${pct(supConsRowsV[2].meanRate)}) 있습니다`],
  ...supConsRowsV.map((r, i) => [`지지·합의 괴리 표 ${i + 1}행`, `<tr><th scope="row">${r.label}</th><td>${r.g.length}개</td><td>${pct(r.meanRate)}</td></tr>`]),
  ['이웃 순위 점수 간격', `이웃 순위의 상대 점수차 중앙값은 ${(medianUp(scoreGapsV) * 100).toFixed(1)}%이고, <strong>${scoreGapsV.length.toLocaleString()}쌍 중 ${scoreGapsV.filter(g => g < 0.05).length}쌍(${Math.round(scoreGapsV.filter(g => g < 0.05).length / scoreGapsV.length * 100)}%)은 5% 미만, ${scoreGapsV.filter(g => g < 0.01).length}쌍은 1% 미만</strong>`],
]) {
  checks++;
  if (!indexHTML.includes(needle)) mismatches.push(`화면 index ${label}: 본문에 "${needle}" 없음 (빌드가 원본과 어긋남)`);
}

// ── 3a1) 화면값 대조: 영어 랜딩 핵심 수치 ───────────────────────────────
{
  const enFile = join(root, 'en/index.html');
  if (!existsSync(enFile)) mismatches.push('en/index.html 없음 (npm run build 필요)');
  else {
    const enHTML = readFileSync(enFile, 'utf8');
    for (const [label, needle] of [
      ['EN 1위 픽 만장일치', `All six top picks match in only ${pickUnanimousV} of ${DATA.categories.length} categories`],
      ['EN TOP5 겹침', `two AIs share only ${top5OverallV.toFixed(2)} of 5 brands`],
      ['EN 1위 수성', `${top1KeptV} of ${DATA.categories.length} previous #1 brands kept #1`],
      ['EN 판정 뒤집힘', `For ${borderFlipBrandsV.size} of ${ALL.length.toLocaleString()} brands, one more or one fewer mention`],
      ['EN 가중치 역설', `sole lowest-mentioning AI for ${ALL.filter(x => x.m.rates[0] === Math.min(...x.m.rates) && x.m.rates.filter(r => r === x.m.rates[0]).length === 1).length} of ${ALL.length.toLocaleString()} brands`],
      ['EN 자기인용', `genrank.com is the #${selfRankV} most-cited domain (${selfCiteV.responses.toLocaleString()} citations across ${selfCiteV.cats} of ${DATA.categories.length} categories)`],
      ['EN AUC', `the robustness score reaches AUC ${aucRowsV[0].auc.toFixed(3)} (0.5 is a coin flip)`],
      ['EN 스피어만', `averages ${spearmanRowsV[0].mean.toFixed(2)}, but only ${spearmanRowsV[3].mean.toFixed(2)} for consensus`],
      ['EN 합의 역전 비율', `in ${Math.round(consInvV / consAllV * 100)}% of same-category brand pairs`],
      ['EN 인용 유형 다양성', `median of ${citeEntropyMedianV.norm.toFixed(2)} (normalized), an effective ${citeEffMedianV.toFixed(1)} source types`],
      ['EN 유효기간 분포', `${ALL.filter(x => guideLevelOfV(x.m) === 'hold').length} are already near expiry, ${ALL.length - ALL.filter(x => guideLevelOfV(x.m) === 'hold').length - ALL.filter(x => guideLevelOfV(x.m) === 'go').length} last only until the next measurement, and just ${ALL.filter(x => guideLevelOfV(x.m) === 'go').length}`],
      ['EN 유효기간 제목', 'Most recommendations expire within a week.'],
      ['EN FAQ 구조화 데이터', '"@type":"FAQPage"'],
      ['EN 데이터셋 링크', 'href="../data/categories.json"'],
    ]) {
      checks++;
      if (!enHTML.includes(needle)) mismatches.push(`화면 en ${label}: 본문에 "${needle}" 없음`);
    }
  }
}

// ── 3a2) 화면값 대조: 히트맵 행 정렬용 data 속성 (카테고리 평균 합의도) ──
{
  const heatRowsV = [...indexHTML.matchAll(/<tr data-heat-cat="([^"]+)" data-avg-consensus="(\d+)" data-root="([^"]*)" data-name="([^"]*)">/g)];
  eq('히트맵 행 수', heatRowsV.length, DATA.categories.length);
  for (const f of heatRowsV) {
    const cat = DATA.categories.find(c => c.key === f[1]);
    if (!cat) { mismatches.push(`히트맵 행 ${f[1]}: 원본에 없는 카테고리`); continue; }
    const items = ALL.filter(x => x.cat.key === cat.key);
    eq(`히트맵 ${cat.key} 평균 합의도`, f[2], Math.round(avgOf(items.map(x => x.m.consensus))));
    eq(`히트맵 ${cat.key} 분야`, unesc(f[3]), cat.rootName);
    eq(`히트맵 ${cat.key} 이름`, unesc(f[4]), cat.name);
  }
  for (const mode of ['avg-desc', 'avg-asc', 'root-name']) {
    checks++;
    if (!indexHTML.includes(`data-heat-sort="${mode}"`))
      mismatches.push(`히트맵 정렬 버튼 ${mode} 없음`);
  }
}

// ── 3b) 화면값 대조: 전체 지표 CSV 전 행 ────────────────────────────────
{
  const csvFile = join(root, 'data/brands.csv');
  if (!existsSync(csvFile)) mismatches.push('data/brands.csv 없음 (npm run build 필요)');
  else {
    const parseCSV = text => {
      const rows = []; let row = [], cell = '', quoted = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
          if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
          else if (ch === '"') quoted = false;
          else cell += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { row.push(cell); cell = ''; }
        else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
        else if (ch !== '\r') cell += ch;
      }
      if (cell || row.length) { row.push(cell); rows.push(row); }
      return rows;
    };
    const rows = parseCSV(readFileSync(csvFile, 'utf8'));
    eq('CSV 행 수(머리글+브랜드)', rows.length, ALL.length + 1);
    const head = rows[0] || [];
    const col = name => head.indexOf(name);
    for (const name of ['category_key', 'rank', 'brand', 'consensus', 'bias', 'support', 'robust',
      'fragility', 'adj_rank', 'total_mentions', 'total_trials', 'jack_min', 'jack_max', 'jack_range', 'pareto', 'guide_level', 'expiry'])
      eq(`CSV 열 ${name} 있음`, col(name) >= 0, true);
    rows.slice(1).forEach((r, i) => {
      const item = ALL[i];
      if (!item) return;
      const id = `CSV ${item.cat.key}/${item.row.name}`;
      eq(`${id} 카테고리`, r[col('category_key')], item.cat.key);
      eq(`${id} 순위`, r[col('rank')], item.row.rank);
      eq(`${id} 이름`, r[col('brand')], item.row.name);
      eq(`${id} 합의도`, r[col('consensus')], item.m.consensus);
      eq(`${id} 편향도`, r[col('bias')], item.m.bias);
      eq(`${id} 지지`, r[col('support')], item.m.support);
      eq(`${id} 버팀`, r[col('robust')], item.m.robustScore);
      eq(`${id} 무너짐`, r[col('fragility')], item.m.fragility);
      eq(`${id} 보정 순위`, r[col('adj_rank')], item.adjRank);
      eq(`${id} 총 언급`, r[col('total_mentions')], item.m.totalM);
      eq(`${id} 총 시행`, r[col('total_trials')], item.m.trials);
      const jackV = jackOfV(item);
      eq(`${id} 잭나이프 최소`, r[col('jack_min')], jackV.min);
      eq(`${id} 잭나이프 최대`, r[col('jack_max')], jackV.max);
      eq(`${id} 잭나이프 범위`, r[col('jack_range')], jackV.range);
      eq(`${id} 파레토`, r[col('pareto')], paretoAllV.includes(item) ? 1 : 0);
      eq(`${id} 가이드 단계`, r[col('guide_level')], guideLevelOfV(item.m));
      eq(`${id} 유효기간`, r[col('expiry')], guideLevelOfV(item.m) === 'go' ? '다음 주 측정까지' : guideLevelOfV(item.m) === 'hold' ? '이미 만료에 가까움' : '다음 측정 전까지만');
    });
  }
}

// ── 3c) 화면값 대조: 전체 지표 JSON 전 행 ────────────────────────────────
{
  const jsonFile = join(root, 'data/brands.json');
  if (!existsSync(jsonFile)) mismatches.push('data/brands.json 없음 (npm run build 필요)');
  else {
    const parsed = JSON.parse(readFileSync(jsonFile, 'utf8'));
    eq('JSON 출처', parsed.source, 'GenRank.com');
    eq('JSON 측정 구간', `${parsed.window.from_week}~${parsed.window.to_week}`,
      `${DATA.window.from_week}~${DATA.window.to_week}`);
    eq('JSON 행 수', parsed.brands.length, ALL.length);
    parsed.brands.forEach((r, i) => {
      const item = ALL[i];
      if (!item) return;
      const id = `JSON ${item.cat.key}/${item.row.name}`;
      eq(`${id} 카테고리`, r.categoryKey, item.cat.key);
      eq(`${id} 순위`, r.rank, item.row.rank);
      eq(`${id} 이름`, r.brand, item.row.name);
      eq(`${id} 합의도`, r.consensus, item.m.consensus);
      eq(`${id} 편향도`, r.bias, item.m.bias);
      eq(`${id} 지지`, r.support, item.m.support);
      eq(`${id} 버팀`, r.robust, item.m.robustScore);
      eq(`${id} 무너짐`, r.fragility, item.m.fragility);
      eq(`${id} 보정 순위`, r.adjRank, item.adjRank);
      eq(`${id} 총 언급`, r.totalMentions, item.m.totalM);
      eq(`${id} 총 시행`, r.totalTrials, item.m.trials);
      eq(`${id} 셀 합계`, r.cells.reduce((a, c) => a + c.mentions, 0), item.m.totalM);
      const jackV = jackOfV(item);
      eq(`${id} 잭나이프 최소`, r.jackMin, jackV.min);
      eq(`${id} 잭나이프 최대`, r.jackMax, jackV.max);
      eq(`${id} 잭나이프 범위`, r.jackRange, jackV.range);
      eq(`${id} 파레토`, r.pareto, paretoAllV.includes(item));
      eq(`${id} 가이드 단계`, r.guideLevel, guideLevelOfV(item.m));
      eq(`${id} 유효기간`, r.expiry, guideLevelOfV(item.m) === 'go' ? '다음 주 측정까지' : guideLevelOfV(item.m) === 'hold' ? '이미 만료에 가까움' : '다음 측정 전까지만');
    });
  }
}

// ── 3d) 화면값 대조: 카테고리 집계 JSON 전 행 ───────────────────────────
{
  const jsonFile = join(root, 'data/categories.json');
  if (!existsSync(jsonFile)) mismatches.push('data/categories.json 없음 (npm run build 필요)');
  else {
    const parsed = JSON.parse(readFileSync(jsonFile, 'utf8'));
    eq('카테고리 JSON 출처', parsed.source, 'GenRank.com');
    eq('카테고리 JSON 행 수', parsed.categories.length, DATA.categories.length);
    parsed.categories.forEach((r, i) => {
      const cat = DATA.categories[i];
      if (!cat) return;
      const items = ALL.filter(x => x.cat.key === cat.key);
      const id = `카테고리 JSON ${cat.key}`;
      eq(`${id} 키`, r.categoryKey, cat.key);
      eq(`${id} 평균 합의도`, r.avgConsensus, Number(avgOf(items.map(x => x.m.consensus)).toFixed(1)));
      eq(`${id} 평균 편향도`, r.avgBias, Number(avgOf(items.map(x => x.m.bias)).toFixed(1)));
      eq(`${id} 평균 지지`, r.avgSupport, Number(avgOf(items.map(x => x.m.support)).toFixed(2)));
      eq(`${id} 독주 수`, r.soloCount,
        items.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8).length);
      eq(`${id} 합의도 0 수`, r.consensusZeroCount, items.filter(x => x.m.consensus === 0).length);
      eq(`${id} 진입자 수`, r.entrantCount,
        items.filter(x => x.row.prevRank == null || x.row.prevRank > 20).length);
      eq(`${id} 유효기간 만료 임박`, r.expiryHold, items.filter(x => guideLevelOfV(x.m) === 'hold').length);
      eq(`${id} 유효기간 다음 주까지`, r.expiryGo, items.filter(x => guideLevelOfV(x.m) === 'go').length);
      eq(`${id} 유효기간 합`, r.expiryHold + r.expiryMid + r.expiryGo, items.length);
      eq(`${id} 1위 브랜드`, r.top1Brand, items[0].row.name);
      eq(`${id} 1위 합의도`, r.top1Consensus, items[0].m.consensus);
    });
  }
}


// ── 3e) 화면값 대조: 인용 출처 CSV 전 행 ────────────────────────────────
{
  const csvFile = join(root, 'data/citations.csv');
  if (!existsSync(csvFile)) mismatches.push('data/citations.csv 없음 (npm run build 필요)');
  else {
    const lines = readFileSync(csvFile, 'utf8').trimEnd().split('\n');
    const expected = DATA.categories.flatMap(cat => {
      const doms = cat.citations?.domains || [];
      const total = doms.reduce((a, d) => a + d.responses, 0);
      return doms.map(d => ({ cat, d, share: total ? (d.responses / total).toFixed(4) : '0' }));
    });
    eq('인용 CSV 행 수(머리글+도메인)', lines.length, expected.length + 1);
    eq('인용 CSV 머리글', lines[0],
      'category_key,category,root,domain,type,responses,models_citing,share_in_top_domains');
    lines.slice(1).forEach((line, i) => {
      const e = expected[i];
      if (!e) return;
      const cells = line.split(',');
      const id = `인용 CSV ${e.cat.key}/${e.d.domain}`;
      eq(`${id} 카테고리`, cells[0], e.cat.key);
      eq(`${id} 도메인`, cells[3], e.d.domain);
      eq(`${id} 유형`, cells[4], e.d.type);
      eq(`${id} 인용 응답`, cells[5], e.d.responses);
      eq(`${id} 인용한 AI 수`, cells[6], e.d.models);
      eq(`${id} 비중`, cells[7], e.share);
    });
    checks++;
    if (!indexHTML.includes('href="data/citations.csv"'))
      mismatches.push('루트 본문에 인용 출처 CSV 다운로드 링크 없음');
  }
}


// ── 3f) 화면값 대조: 측정 질문 CSV 전 행 ────────────────────────────────
{
  const csvFile = join(root, 'data/questions.csv');
  if (!existsSync(csvFile)) mismatches.push('data/questions.csv 없음 (npm run build 필요)');
  else {
    const cell = v => { const t = String(v ?? ''); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const expected = [
      'category_key,category,root,questions_total,question_index,question',
      ...DATA.categories.flatMap(cat => (cat.questionTexts || []).map((q, i) =>
        [cat.key, cat.name, cat.rootName, cat.questions, i + 1, q].map(cell).join(','))),
    ].join('\n') + '\n';
    const actual = readFileSync(csvFile, 'utf8');
    eq('질문 CSV 전체 내용', actual, expected);
    for (const cat of DATA.categories) {
      checks++;
      const n = actual.split('\n').filter(line => line.startsWith(cat.key + ',')).length;
      if (n !== (cat.questionTexts || []).length)
        mismatches.push(`질문 CSV ${cat.key}: 행 ${n} vs 공개 질문 ${(cat.questionTexts || []).length}`);
    }
    checks++;
    if (!indexHTML.includes('href="data/questions.csv"'))
      mismatches.push('루트 본문에 측정 질문 CSV 다운로드 링크 없음');
    checks++;
    if (!indexHTML.includes('data/questions.csv'))
      mismatches.push('Dataset 구조화 데이터에 질문 CSV 배포 주소 없음');
  }
}

// ── 3g) 데이터 무결성 매니페스트: 파일 해시를 다시 계산해 대조 ──────────
{
  const manFile = join(root, 'data/manifest.json');
  if (!existsSync(manFile)) mismatches.push('data/manifest.json 없음 (npm run build 필요)');
  else {
    const man = JSON.parse(readFileSync(manFile, 'utf8'));
    eq('매니페스트 측정 구간', JSON.stringify(man.window), JSON.stringify(DATA.window));
    eq('매니페스트 카테고리 수', man.categories, DATA.categories.length);
    eq('매니페스트 브랜드 수', man.brands, ALL.length);
    for (const [rel, info] of Object.entries(man.files || {})) {
      const bytes = readFileSync(join(root, rel));
      eq(`매니페스트 해시 ${rel}`, info.sha256, createHash('sha256').update(bytes).digest('hex'));
    }
    checks++;
    const dataHash = createHash('sha256').update(readFileSync(join(root, 'data/data.json'))).digest('hex');
    if (!indexHTML.includes(dataHash.slice(0, 16) + '…'))
      mismatches.push('루트 본문에 data.json 해시 앞자리 없음');
    checks++;
    if (!indexHTML.includes('href="data/manifest.json"'))
      mismatches.push('루트 본문에 매니페스트 링크 없음');
  }
}

// ── 3h) 접근성 감사: scope 없는 th·중복 id·제목 단계 건너뜀·alt 없는 img ──
{
  const audit = (label, html) => {
    checks++;
    const bareTh = (html.match(/<th>/g) || []).length;
    if (bareTh) mismatches.push(`${label}: scope 없는 th ${bareTh}개`);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
    checks++;
    if (new Set(ids).size !== ids.length)
      mismatches.push(`${label}: 중복 id ${ids.length - new Set(ids).size}개`);
    const heads = [...html.matchAll(/<h([1-6])[\s>]/g)].map(m => Number(m[1]));
    checks++;
    if (heads.filter(h => h === 1).length !== 1)
      mismatches.push(`${label}: h1이 ${heads.filter(h => h === 1).length}개`);
    checks++;
    const skips = heads.filter((h, i) => i > 0 && h > heads[i - 1] + 1).length;
    if (skips) mismatches.push(`${label}: 제목 단계 건너뜀 ${skips}곳`);
    checks++;
    const noAlt = [...html.matchAll(/<img(?![^>]*\salt=)[^>]*>/g)].length;
    if (noAlt) mismatches.push(`${label}: alt 없는 img ${noAlt}개`);
    checks++;
    const tables = (html.match(/<table[\s>]/g) || []).length;
    const captions = (html.match(/<caption[\s>]/g) || []).length;
    if (tables !== captions)
      mismatches.push(`${label}: 표 ${tables}개인데 캡션 ${captions}개`);
    checks++;
    const bareButtons = [...html.matchAll(/<button(?![^>]*\stype=)[^>]*>/g)].length;
    if (bareButtons) mismatches.push(`${label}: type 없는 button ${bareButtons}개`);
    checks++;
    const unsafeBlank = [...html.matchAll(/<a [^>]*target="_blank"[^>]*>/g)]
      .filter(m => !m[0].includes('rel="noopener"')).length;
    if (unsafeBlank) mismatches.push(`${label}: rel=noopener 없는 target=_blank 링크 ${unsafeBlank}개`);
  };
  audit('루트 index.html', indexHTML);
  audit('영어 en/index.html', readFileSync(join(root, 'en/index.html'), 'utf8'));
  for (const cat of DATA.categories)
    audit(`c/${cat.key}`, readFileSync(join(root, 'c', cat.key, 'index.html'), 'utf8'));
  // 브랜드 1,440페이지는 th scope만 전수 (id·제목은 같은 템플릿이라 표본으로 충분하지 않아 함께 본다)
  for (const item of ALL)
    audit(`b/${item.cat.key}/${item.row.slug}`,
      readFileSync(join(root, 'b', item.cat.key, item.row.slug, 'index.html'), 'utf8'));
}

// ── 3i) 성능·접근성 CSS 규칙 존재 확인 ───────────────────────────────────
{
  const css = readFileSync(join(root, 'style.css'), 'utf8');
  for (const [label, needle] of [
    ['화면 밖 섹션 렌더링 건너뜀', 'main>section:not(.checker){content-visibility:auto'],
    ['인쇄 시 섹션 전부 펼침', '@media print{main>section:not(.checker){content-visibility:visible}}'],
    ['키보드 포커스 표시', ':focus-visible{outline:'],
    ['모션 줄이기 존중', 'prefers-reduced-motion'],
  ]) {
    checks++;
    if (!css.includes(needle)) mismatches.push(`style.css에 ${label} 규칙 없음`);
  }
}


// ── 3j) 화면값 대조: 판정×순위 구간 교차표 (라운드134) ──────────────────
{
  const order = ['여섯 AI 합의', '대체로 합의', '의견 갈림', '한쪽으로 쏠림', '한 AI만 밉니다'];
  for (const [lo, hi, label] of [[1, 1, '1위'], [2, 5, '2~5위'], [6, 10, '6~10위'], [11, 20, '11~20위']]) {
    const items = ALL.filter(x => x.row.rank >= lo && x.row.rank <= hi);
    const avgCons = (items.reduce((a, x) => a + x.m.consensus, 0) / items.length).toFixed(1);
    const row = `<tr><th scope="row">${label}</th><td>${items.length}개</td>` +
      order.map(vd => { const n = items.filter(x => x.m.verdict === vd).length;
        return `<td>${n}개 (${Math.round(n / items.length * 100)}%)</td>`; }).join('') +
      `<td>${avgCons}</td></tr>`;
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`판정×순위 교차표 ${label} 행이 재계산과 다름`);
  }
}


// ── 3k) 화면값 대조: 합의도 구간 캘리브레이션 (라운드135) ───────────────
{
  const prev = ALL.filter(x => x.row.prevRank != null);
  for (const [lo, hi, label] of [[0, 0, '합의도 0'], [1, 29, '1~29'], [30, 49, '30~49'], [50, 69, '50~69'], [70, 79, '70~79'], [80, 100, '80~100']]) {
    const items = prev.filter(x => x.m.consensus >= lo && x.m.consensus <= hi);
    const move = items.reduce((a, x) => a + Math.abs(x.row.prevRank - x.row.rank), 0) / items.length;
    const big = Math.round(items.filter(x => Math.abs(x.row.prevRank - x.row.rank) >= 3).length / items.length * 100);
    const stay = Math.round(items.filter(x => x.row.prevRank === x.row.rank).length / items.length * 100);
    const row = `<tr><th scope="row">${label}</th><td>${items.length}개</td><td>${move.toFixed(2)}계단</td><td>${big}%</td><td>${stay}%</td></tr>`;
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`합의도 캘리브레이션 ${label} 행이 재계산과 다름`);
  }
}


// ── 3l) 화면값 대조: 언급×합의 산점도 사분면·점 수 (라운드136) ──────────
{
  const quads = [
    ['자주·고르게 (평균 언급률 5% 이상·합의도 50 이상)', ALL.filter(x => x.m.mean >= 0.05 && x.m.consensus >= 50).length],
    ['자주·갈림 (5% 이상·합의도 50 미만)', ALL.filter(x => x.m.mean >= 0.05 && x.m.consensus < 50).length],
    ['드물게·고르게 (5% 미만·합의도 50 이상)', ALL.filter(x => x.m.mean < 0.05 && x.m.consensus >= 50).length],
    ['드물게·갈림 (5% 미만·합의도 50 미만)', ALL.filter(x => x.m.mean < 0.05 && x.m.consensus < 50).length],
  ];
  for (const [label, n] of quads) {
    const row = `<tr><th scope="row">${label}</th><td>${n}개</td><td>${Math.round(n / ALL.length * 100)}%</td></tr>`;
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`산점도 사분면 ${label} 행이 재계산과 다름`);
  }
  checks++;
  const points = (indexHTML.match(/class="sc-[gar]"/g) || []).length;
  if (points !== ALL.length) mismatches.push(`산점도 점 ${points}개 vs 브랜드 ${ALL.length}개`);
}


// ── 3m) 화면값 대조: AI별 후회 지수 (라운드137) ─────────────────────────
{
  const med = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  MODELS.forEach((model, i) => {
    const gaps = DATA.categories.map(cat => {
      const items = ALL.filter(x => x.cat.key === cat.key);
      const best = items.reduce((a, x) => x.m.robustScore > a.m.robustScore ? x : a);
      const pick = [...items].sort((a, b) => b.m.rates[i] - a.m.rates[i] || a.row.rank - b.row.rank)[0];
      return { gap: best.m.robustScore - pick.m.robustScore, same: pick === best,
        consGap: best.m.consensus - pick.m.consensus };
    });
    const mean = gaps.reduce((a, g) => a + g.gap, 0) / gaps.length;
    const row = `<tr><th scope="row">${model.name}</th><td>${mean.toFixed(1)}점</td><td>${med(gaps.map(g => g.gap))}점</td>` +
      `<td>${gaps.filter(g => g.same).length}/${DATA.categories.length}곳</td>` +
      `<td>${gaps.filter(g => g.gap >= 20).length}곳</td>` +
      `<td>${(gaps.reduce((a, g) => a + g.consGap, 0) / gaps.length).toFixed(1)}</td></tr>`;
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`후회 지수 ${model.name} 행이 재계산과 다름`);
  });
}


// ── 3n) 화면값 대조: 측정 설계 감사 (라운드138) ─────────────────────────
{
  const rows = DATA.categories.map(cat => ({ cat, trials: cat.rows[0].cells[0].trials,
    deficit: cat.questions * 4 - cat.rows[0].cells[0].trials,
    uniform: cat.rows.every(r => r.cells.every(c => c.trials === cat.rows[0].cells[0].trials)) }));
  const exact = rows.filter(r => r.deficit === 0).length;
  const short = rows.filter(r => r.deficit !== 0);
  const checksList = [
    `AI당 답변 수는 질문 수의 4배입니다 — ${exact}/${DATA.categories.length}곳에서 정확히 맞습니다`,
    `${short.length}곳 (${short.map(r => `${r.cat.name} ${r.deficit}회 부족`).join(' · ')})`,
    `${rows.filter(r => r.uniform).length}/${DATA.categories.length}곳 균일`,
  ];
  for (const needle of checksList) {
    checks++;
    if (!indexHTML.includes(needle)) mismatches.push(`측정 설계 감사 문구 없음: ${needle.slice(0, 40)}`);
  }
}


// ── 3o) 화면값 대조: 지표 중복 감사 상관 행렬 (라운드139) ───────────────
{
  const ent = x => x.m.totalM
    ? -x.m.shares.reduce((a, p) => p > 0 ? a + p * Math.log(p) : a, 0) / Math.log(N) : 0;
  const series = {
    '합의도': ALL.map(x => x.m.consensus), '편향도': ALL.map(x => x.m.bias),
    '지지 AI': ALL.map(x => x.m.support), '평균 언급률': ALL.map(x => x.m.mean),
    '실효 AI 수': ALL.map(x => x.m.effectiveAIs), '언급 엔트로피(후보)': ALL.map(ent),
  };
  const corr2 = (xs, ys) => {
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
    return xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) /
      Math.sqrt(xs.reduce((a, x) => a + (x - mx) ** 2, 0) * ys.reduce((a, y) => a + (y - my) ** 2, 0));
  };
  const names = Object.keys(series);
  for (const a of names) {
    const row = `<tr><th scope="row">${a}</th>` +
      names.map(b => `<td>${a === b ? '1.00' : corr2(series[a], series[b]).toFixed(2)}</td>`).join('') + '</tr>';
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`지표 중복 감사 ${a} 행이 재계산과 다름`);
  }
}


// ── 3p) 화면값 대조: 카테고리 제외 안정성 (라운드140) ───────────────────
{
  const prev = ALL.filter(x => x.row.prevRank != null);
  const solo = prev.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8);
  const cons = prev.filter(x => x.m.consensus >= 80 && x.m.support === 6);
  const ratioOf = (s2, c2) => (s2.reduce((a, x) => a + Math.abs(x.row.prevRank - x.row.rank), 0) / s2.length) /
    (c2.reduce((a, x) => a + Math.abs(x.row.prevRank - x.row.rank), 0) / c2.length);
  const base = ratioOf(solo, cons);
  const loco = DATA.categories.map(cat => ({ cat,
    ratio: ratioOf(solo.filter(x => x.cat.key !== cat.key), cons.filter(x => x.cat.key !== cat.key)) }));
  const mn = loco.reduce((a, r) => r.ratio < a.ratio ? r : a);
  const mx = loco.reduce((a, r) => r.ratio > a.ratio ? r : a);
  const row = `<tr><th scope="row">카테고리 1개 제외 (${loco.length}번)</th>` +
    `<td>${mn.ratio.toFixed(1)}배 (${mn.cat.name} 제외)</td>` +
    `<td>${mx.ratio.toFixed(1)}배 (${mx.cat.name} 제외)</td><td>${base.toFixed(1)}배</td></tr>`;
  checks++;
  if (!indexHTML.includes(row)) mismatches.push('카테고리 제외 안정성 행이 재계산과 다름');
}



// ── 3r) 화면값 대조: 설계 층화 (라운드143) ─────────────────────────────
{
  const strata = [
    ['질문 적은 카테고리 (8개 이하)', DATA.categories.filter(c => c.questions <= 8)],
    ['질문 많은 카테고리 (24개 이상)', DATA.categories.filter(c => c.questions >= 24)],
  ];
  checks++;
  if (DATA.categories.some(c => c.questions > 8 && c.questions < 24))
    mismatches.push('설계 층화: 중간 질문 수 카테고리가 생김 — 구간 재정의 필요');
  for (const [label, cats] of strata) {
    const items = ALL.filter(x => cats.includes(x.cat));
    const prev = items.filter(x => x.row.prevRank != null);
    const soloG = prev.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8);
    const consG = prev.filter(x => x.m.consensus >= 80 && x.m.support === 6);
    const meanOf = (a, f) => a.reduce((s2, x) => s2 + f(x), 0) / a.length;
    const row = `<tr><th scope="row">${label}</th><td>${cats.length}곳</td><td>${items.length}개</td>` +
      `<td>${meanOf(items, x => x.m.consensus).toFixed(1)}</td>` +
      `<td>${Math.round(items.filter(x => x.m.consensus === 0).length / items.length * 100)}%</td>` +
      `<td>${meanOf(items, x => x.m.support).toFixed(2)}곳</td><td>${pct(meanOf(items, x => x.m.mean))}</td>` +
      `<td>${meanOf(soloG, x => Math.abs(x.row.prevRank - x.row.rank)).toFixed(2)}계단 (${soloG.length}개)</td>` +
      `<td>${meanOf(consG, x => Math.abs(x.row.prevRank - x.row.rank)).toFixed(2)}계단 (${consG.length}개)</td></tr>`;
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`설계 층화 ${label} 행이 재계산과 다름`);
  }
}


// ── 3s) 화면값 대조: 1위 점수 간격과 수성 (라운드144) ──────────────────
{
  const gaps = DATA.categories.map(cat => {
    const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
    return { gap: (items[0].row.score - items[1].row.score) / items[0].row.score,
      kept: items[0].row.prevRank === 1, cons: items[0].m.consensus };
  }).sort((a, b) => a.gap - b.gap);
  for (let q = 0; q < 4; q++) {
    const g = gaps.slice(Math.floor(q * gaps.length / 4), Math.floor((q + 1) * gaps.length / 4));
    const row = `<tr><th scope="row">${q + 1}구간 (간격 ${(g[0].gap * 100).toFixed(1)}~${(g.at(-1).gap * 100).toFixed(1)}%)</th>` +
      `<td>${g.length}곳</td><td>${g.filter(x => x.kept).length}/${g.length}곳</td>` +
      `<td>${(g.reduce((a, x) => a + x.cons, 0) / g.length).toFixed(1)}</td></tr>`;
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`1위 점수 간격 ${q + 1}구간 행이 재계산과 다름`);
  }
}


// ── 3t) 화면값 대조: 질문당 브랜드 풀 (라운드145) ──────────────────────
{
  const sorted = [...DATA.categories].sort((a, b) => a.brands / a.questions - b.brands / b.questions);
  for (let q = 0; q < 4; q++) {
    const cats = sorted.slice(Math.floor(q * sorted.length / 4), Math.floor((q + 1) * sorted.length / 4));
    const items = ALL.filter(x => cats.includes(x.cat));
    const meanOf = f => items.reduce((a, x) => a + f(x), 0) / items.length;
    const row = `<tr><th scope="row">${q + 1}구간 (질문당 ${(cats[0].brands / cats[0].questions).toFixed(1)}~${(cats.at(-1).brands / cats.at(-1).questions).toFixed(1)}개)</th>` +
      `<td>${cats.length}곳</td><td>${items.length}개</td><td>${meanOf(x => x.m.consensus).toFixed(1)}</td>` +
      `<td>${Math.round(items.filter(x => x.m.consensus === 0).length / items.length * 100)}%</td>` +
      `<td>${meanOf(x => x.m.support).toFixed(2)}곳</td></tr>`;
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`질문당 브랜드 풀 ${q + 1}구간 행이 재계산과 다름`);
  }
}


// ── 3u) 화면값 대조: answers 필드 감사 (라운드146) ─────────────────────
{
  const ratios = ALL.filter(x => x.m.totalM > 0).map(x => x.row.answers / x.m.totalM).sort((a, b) => a - b);
  const rows = [
    `<tr><th scope="row">answers &gt; 언급 합계</th><td>${ALL.filter(x => x.row.answers > x.m.totalM).length.toLocaleString('ko-KR')}개</td>`,
    `<tr><th scope="row">answers = 언급 합계</th><td>${ALL.filter(x => x.row.answers === x.m.totalM).length}개</td>`,
    `<tr><th scope="row">answers &lt; 언급 합계</th><td>${ALL.filter(x => x.row.answers < x.m.totalM).length}개</td>`,
    `<tr><th scope="row">비율 중앙값 / 상위 10% 경계</th><td>${ratios[Math.floor(ratios.length / 2)].toFixed(2)}배 / ${ratios[Math.floor(ratios.length * 0.9)].toFixed(2)}배</td>`,
  ];
  for (const row of rows) {
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`answers 감사 행이 재계산과 다름: ${row.slice(0, 50)}`);
  }
}


// ── 3v) 화면값 대조: 중복 질문 카테고리 쌍 (라운드147) ─────────────────
{
  const byQ = new Map();
  for (const cat of DATA.categories) for (const q of cat.questionTexts || []) {
    if (!byQ.has(q)) byQ.set(q, []);
    byQ.get(q).push(cat);
  }
  const pairMap = new Map();
  for (const cats of byQ.values()) if (cats.length > 1)
    for (let i = 0; i < cats.length; i++) for (let j = i + 1; j < cats.length; j++) {
      const key = cats[i].key + '|' + cats[j].key;
      if (!pairMap.has(key)) pairMap.set(key, { a: cats[i], b: cats[j], n: 0 });
      pairMap.get(key).n++;
    }
  for (const p of pairMap.values()) {
    const slugsA = new Set(p.a.rows.map(r => r.slug));
    const overlap = p.b.rows.filter(r => slugsA.has(r.slug)).length;
    const row = `<tr><th scope="row">${p.a.name} × ${p.b.name}</th><td>${p.n}개</td><td>${overlap}개</td></tr>`;
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`중복 질문 쌍 행이 재계산과 다름: ${p.a.name}×${p.b.name}`);
  }
}


// ── 3w) 화면값 대조: 인용 출처 겹침 (라운드148) ────────────────────────
{
  const sets = DATA.categories.map(c => new Set((c.citations?.domains || []).map(d => d.domain)));
  const groups = { '같은 분야': [], '다른 분야': [] };
  DATA.categories.forEach((a, i) => DATA.categories.forEach((b, j) => {
    if (j <= i) return;
    const shared = [...sets[i]].filter(x => sets[j].has(x)).length;
    const union = new Set([...sets[i], ...sets[j]]).size;
    groups[a.rootName === b.rootName ? '같은 분야' : '다른 분야'].push({ shared, j: union ? shared / union : 0 });
  }));
  for (const [label, g] of Object.entries(groups)) {
    const meanOf = f => g.reduce((a, x) => a + f(x), 0) / g.length;
    const row = `<tr><th scope="row">${label}</th><td>${g.length.toLocaleString('ko-KR')}쌍</td>` +
      `<td>${meanOf(x => x.shared).toFixed(2)}개</td><td>${meanOf(x => x.j).toFixed(2)}</td></tr>`;
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`인용 출처 겹침 ${label} 행이 재계산과 다름`);
  }
}


// ── 3x) 화면값 대조: 인용 측정 기간 (라운드149) ────────────────────────
{
  const askedExact = DATA.categories.filter(c => (c.citations?.answers || []).every(a => a.asked === c.questions)).length;
  const trialsExact = DATA.categories.filter(c => c.rows[0].cells[0].trials === c.questions * 4).length;
  const rows = [
    `<tr><th scope="row">인용 출처 (citations)</th><td>질문 수와 일치 ${askedExact}/${DATA.categories.length}곳</td>`,
    `<tr><th scope="row">언급 매트릭스 (matrix)</th><td>질문 수 × 4와 일치 ${trialsExact}/${DATA.categories.length}곳</td>`,
  ];
  for (const row of rows) {
    checks++;
    if (!indexHTML.includes(row)) mismatches.push(`인용 측정 기간 행이 재계산과 다름: ${row.slice(0, 50)}`);
  }
}


// ── 3y) 화면값 대조: 카테고리 페이지 설계 맥락 (라운드150) ─────────────
for (const cat of DATA.categories) {
  const html = readFileSync(join(root, 'c', cat.key, 'index.html'), 'utf8');
  const needle = `측정 설계 맥락: 이 카테고리는 질문 ${cat.questions}개(${cat.questions <= 8 ? '질문 적은 설계' : '질문 많은 설계'}) · 전체 브랜드 ${cat.brands.toLocaleString('ko-KR')}개 · 질문당 브랜드 풀 ${(cat.brands / cat.questions).toFixed(1)}개입니다.`;
  checks++;
  if (!html.includes(needle)) mismatches.push(`카테고리 설계 맥락 없음: ${cat.key}`);
}

// ── 3q) 접근성·성능 예산: 강제 색상 규칙 + 파일 용량 상한 (라운드141) ──
{
  const css = readFileSync(join(root, 'style.css'), 'utf8');
  for (const [label, needle] of [
    ['강제 색상 산점도', '@media(forced-colors:active){'],
    ['강제 색상 점 색', '.sc-g,.sc-a,.sc-r{fill:CanvasText'],
    ['대비 선호 존중', 'prefers-contrast:more'],
  ]) {
    checks++;
    if (!css.includes(needle)) mismatches.push(`style.css에 ${label} 규칙 없음`);
  }
  // 예산: 본문이 커져도 첫 화면 전송량이 무한히 늘지 않게 상한을 고정한다.
  const budgets = [['index.html', 900_000, 160_000], ['app.js', 160_000, 48_000], ['style.css', 70_000, 20_000]];
  for (const [rel, cap, gzCap] of budgets) {
    const size = statSync(join(root, rel)).size;
    checks++;
    if (size > cap) mismatches.push(`성능 예산 초과: ${rel} ${size}바이트 > 상한 ${cap}바이트`);
    const gz = gzipSync(readFileSync(join(root, rel))).length;
    checks++;
    if (gz > gzCap) mismatches.push(`성능 예산 초과(gzip): ${rel} ${gz}바이트 > 상한 ${gzCap}바이트`);
  }
}

// ── 4) 대표 브랜드 3개 수기 계산 과정 (원시값 → 지표, 나란히 출력) ─────────
const byMean = [...consensusList].sort((a, b) => b.m.mean - a.m.mean)[0];
const bySolo = [...solo].sort((a, b) => b.m.topShare - a.m.topShare)[0];
const robustSorted = [...ALL].sort((a, b) => a.m.robustScore - b.m.robustScore);
const medianRobust = robustSorted[Math.floor(robustSorted.length / 2)].m.robustScore;
const byMedian = [...ALL].filter(x => x.m.totalM >= 8)
  .sort((a, b) => Math.abs(a.m.robustScore - medianRobust) - Math.abs(b.m.robustScore - medianRobust)
    || b.m.totalM - a.m.totalM)[0];
const f4 = x => x.toFixed(4);
function showWork(title, { cat, row, m }) {
  console.log(`\n[${title}] ${row.name} — ${cat.rootName} · ${cat.name} (${cat.key}) 공식 ${row.rank}위, 지난주 ${row.prevRank ?? '없음(신규)'}`);
  console.log('  AI (제공자, 가중치)        mentions/trials = 언급률   언급 비중');
  MODELS.forEach((model, i) => {
    const c = row.cells[i];
    console.log(`  ${model.name.padEnd(24)} (${model.provider}, ${model.weight})  ${String(c.mentions).padStart(3)}/${c.trials} = ${f4(m.rates[i])} (${pct(m.rates[i])})   ${f4(m.shares[i])}`);
  });
  console.log(`  합계 mentions=${m.totalM}, trials=${m.trials} (저장된 total ${row.total.mentions}/${row.total.trials}와 대조 완료)`);
  console.log(`  합의도 = round(100×(1−(최고 ${f4(m.max)}−최저 ${f4(m.min)})÷(최고+최저 ${f4(m.max + m.min)}))) = ${m.consensus}`);
  console.log(`  허핀달 HHI = Σ(언급 비중²) = ${f4(m.hhi)} → 편향도 = round(100×(HHI−1/6)÷(1−1/6)) = ${m.bias}, 실효 AI 수 = 1/HHI = ${m.effectiveAIs.toFixed(2)}곳`);
  console.log(`  지지 AI = 언급률 10% 이상인 AI 수 = ${m.support}/6, 가장 많이 민 AI = ${MODELS[m.topIdx].name} (비중 ${pct(m.topShare)})`);
  console.log(`  평균 언급률 = ${f4(m.mean)} (${pct(m.mean)}), 패널 가중 언급률 = Σ(언급률×가중치) = ${f4(m.weightedMean)} (${pct(m.weightedMean)})`);
  console.log(`  무너짐 지수 = round(100×(평균 ${f4(m.mean)}−${MODELS[m.topIdx].name} 제외 평균 ${f4(m.restMean)})÷평균) = ${m.fragility} (제외 후 지지 ${m.restSupport}/5, 합의도 ${m.restConsensus})`);
  console.log(`  버팀 점수 = round(0.4×합의도 ${m.consensus} + 0.3×(지지 ${m.support}/${N}×100) + 0.2×(100−편향도 ${m.bias}) + 0.1×(100−무너짐 ${m.fragility})) = ${m.robustScore}`);
  console.log(`  가족 언급률 = ${m.familyNames.map((f, i) => `${f} ${f4(m.familyRates[i])}`).join(' · ')} → 가족 합의도 ${m.familyConsensus}, 가족 지지 ${m.familySupport}/4`);
  console.log(`  통합 언급률 = ${m.totalM}/${m.trials} = ${f4(m.pooledRate)} (${pct(m.pooledRate)}), Wilson 95% 구간 ${pct(m.ciLow)}~${pct(m.ciHigh)}`);
  console.log(`  합의 보정 점수 = 평균 언급률×버팀/100 = ${f4(m.adjScore)} → 카테고리 내 보정 순위 ${ALL.find(x => x.cat.key === cat.key && x.row.name === row.name && x.row.rank === row.rank).adjRank}위 (공식 ${row.rank}위)`);
  console.log(`  판정 = ${m.verdict}`);
}
console.log(`재현성 검증: 카테고리 ${DATA.categories.length}개 · 브랜드 ${ALL.length}개 · 측정 ${DATA.window.from_week}~${DATA.window.to_week} · 수집 ${DATA.collectedAt}`);
console.log('원시값(data/data.json cells의 mentions/trials)만으로 지표를 독립 재계산해 저장값·화면값과 대조합니다.');
showWork('대표 1 · 여섯 AI 합의 (평균 언급률 최고)', byMean);
showWork('대표 2 · 한 AI만 미는 브랜드 (최다 AI 비중 최고)', bySolo);
showWork('대표 3 · 중간값 브랜드 (버팀 점수 중앙값에 가장 가까움)', byMedian);

console.log(`\n대조 결과: 총 ${checks.toLocaleString()}건 검사 ` +
  `(저장 합계·순서·범위 + 카테고리 화면 표 ${catPageRows}행 + 브랜드 착지 ${brandPages}페이지 + 루트 카드 ${cards}개 + 머리말·본문 집계), 불일치 ${mismatches.length}건`);
if (mismatches.length) {
  for (const s of mismatches.slice(0, 50)) console.log('  ✗ ' + s);
  if (mismatches.length > 50) console.log(`  … 외 ${mismatches.length - 50}건`);
  console.log('실패: 화면/저장값이 원본 재계산과 어긋납니다. npm run build 후 다시 실행해 보세요.');
  process.exit(1);
}
console.log('통과: 모든 지표가 원본 mentions/trials에서 그대로 재현됩니다 (불일치 0건).');
