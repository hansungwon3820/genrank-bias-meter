'use strict';
// AI 추천 편향 계기판 프론트엔드.
// 데이터 원자료는 GenRank.com API v2 응답이다. API 호출 코드는 src/genrank-api.mjs와
// scripts/collect.mjs에 있고, 키를 브라우저에 넣지 않기 위해 여기서는 수집된
// data/data.json만 읽는다. (API 문서: 키는 서버에만 둘 것)
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = r => Math.round(r * 100) + '%';

let DATA = null, MODELS = [], ALL = [];

function metrics(row) {
  const rates = row.cells.map(c => c.trials ? c.mentions / c.trials : 0);
  const mentions = row.cells.map(c => c.mentions);
  const totalM = mentions.reduce((a, b) => a + b, 0);
  const max = Math.max(...rates), min = Math.min(...rates);
  const consensus = (max + min) === 0 ? 0 : Math.round(100 * (1 - (max - min) / (max + min)));
  const shares = mentions.map(m => totalM ? m / totalM : 0);
  const hhi = shares.reduce((a, p) => a + p * p, 0);
  const n = rates.length;
  const bias = Math.round(100 * Math.max(0, (hhi - 1 / n) / (1 - 1 / n)));
  const support = rates.filter(r => r >= 0.10).length;
  const topIdx = shares.indexOf(Math.max(...shares));
  const mean = rates.reduce((a, b) => a + b, 0) / n;
  // 가장 많이 민 AI를 빼는 반사실 검사: 한 AI가 사라져도 지지가 남는가.
  const restRates = rates.filter((_, i) => i !== topIdx);
  const restMean = restRates.reduce((a, b) => a + b, 0) / restRates.length;
  const restSupport = restRates.filter(r => r >= 0.10).length;
  const restMax = Math.max(...restRates), restMin = Math.min(...restRates);
  const restConsensus = (restMax + restMin) === 0 ? 0 : Math.round(100 * (1 - (restMax - restMin) / (restMax + restMin)));
  const fragility = mean > 0 ? Math.round(100 * Math.max(0, (mean - restMean) / mean)) : 0;
  const trials = row.cells.reduce((a, c) => a + c.trials, 0);
  const pooledRate = trials ? totalM / trials : 0;
  // Wilson 95% 구간: 언급 횟수가 적을수록 판정을 덜 단정하게 보이도록 폭을 함께 표시한다.
  const z = 1.96, denom = 1 + z * z / Math.max(trials, 1);
  const centre = (pooledRate + z * z / (2 * Math.max(trials, 1))) / denom;
  const half = trials ? z * Math.sqrt((pooledRate * (1 - pooledRate) + z * z / (4 * trials)) / trials) / denom : 0;
  const robustScore = Math.round(0.4 * consensus + 0.3 * (support / n * 100) + 0.2 * (100 - bias) + 0.1 * (100 - fragility));
  // 독립 목소리 검사: 여섯 화면이지만 제공자는 네 가족(Google·Naver가 각 2곳)이다.
  // 같은 가족을 평균으로 접어 가족 합의도·가족 지지를 따로 재고, 언급 비중 허핀달의
  // 역수인 실효 AI 수(실제로 몇 곳만큼의 목소리인가)와 패널 가중 언급률도 함께 낸다.
  const familyNames = [...new Set(MODELS.map(m => m.provider))];
  const familyRates = familyNames.map(f => {
    const idx = MODELS.map((m, i) => m.provider === f ? i : -1).filter(i => i >= 0);
    return idx.reduce((a, i) => a + rates[i], 0) / idx.length;
  });
  const famMax = Math.max(...familyRates), famMin = Math.min(...familyRates);
  const familyConsensus = (famMax + famMin) === 0 ? 0 : Math.round(100 * (1 - (famMax - famMin) / (famMax + famMin)));
  const familySupport = familyRates.filter(r => r >= 0.10).length;
  const effectiveAIs = hhi > 0 ? 1 / hhi : 0;
  const weightedMean = rates.reduce((a, r, i) => a + r * (MODELS[i].weight || 0), 0);
  const adjScore = mean * robustScore / 100; // 합의 보정 점수 (build.mjs와 동일 정의)
  return { rates, mentions, cellTrials: row.cells.map(c => c.trials), totalM, trials, pooledRate, ciLow: Math.max(0, centre - half), ciHigh: Math.min(1, centre + half),
    consensus, bias, support, topIdx, topShare: shares[topIdx], mean, restMean, restSupport, restConsensus, fragility, robustScore,
    familyNames, familyRates, familyConsensus, familySupport, effectiveAIs, weightedMean, adjScore };
}

function verdict(m) {
  if (m.topShare >= 0.5 && m.support <= 2) return ['한 AI만 밉니다', 'b-red'];
  if (m.consensus >= 80 && m.support === 6) return ['여섯 AI 합의', 'b-green'];
  if (m.support >= 5) return ['대체로 합의', 'b-green'];
  if (m.bias >= 35) return ['한쪽으로 쏠림', 'b-amber'];
  return ['의견 갈림', 'b-amber'];
}
function verdictSentence(item) {
  const m = item.m, [v] = verdict(m);
  if (v === '한 AI만 밉니다') return `한 AI만 밉니다 — 전체 언급의 ${pct(m.topShare)}가 ${MODELS[m.topIdx].name}에서 나왔습니다. 사기 전에 한 번 더 확인하세요.`;
  if (v === '여섯 AI 합의') return '여섯 AI가 다 밉니다 — 그래도 품질 보증은 아닙니다.';
  if (v === '대체로 합의') return `대체로 합의합니다 — 여섯 AI 중 ${m.support}곳이 실제로 꺼냅니다.`;
  if (v === '한쪽으로 쏠림') return '한쪽으로 쏠려 있습니다 — 다른 AI 의견도 같이 보세요.';
  return 'AI들 의견이 갈립니다 — 한 답변만 보고 정하지 마세요.';
}

function gaugeSVG(value, color) {
  const angle = Math.PI * (1 - Math.min(100, value) / 100);
  const x = 60 + 44 * Math.cos(angle), y = 56 - 44 * Math.sin(angle);
  return `<svg width="120" height="64" viewBox="0 0 120 64" role="img" aria-label="${value}">
    <path d="M12 56 A48 48 0 0 1 108 56" fill="none" stroke="#e3d9c3" stroke-width="9"/>
    <line x1="60" y1="56" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${color}" stroke-width="3"/>
    <circle cx="60" cy="56" r="5" fill="#1c1a15"/></svg>`;
}

function barsHTML(m, mode) {
  const summary = 'AI별 언급률: ' + MODELS.map((model, i) => `${model.name} ${pct(m.rates[i])}`).join(', ');
  return `<div class="bars" role="img" aria-label="${esc(summary)}">` + MODELS.map((model, i) => {
    const r = m.rates[i];
    const cls = mode === 'solo' && i === m.topIdx ? 'hot' : (mode === 'consensus' ? 'calm' : '');
    return `<div class="bar-row"><span class="m">${esc(model.name)}</span>
      <span class="bar-track"><span class="bar-fill ${cls}" style="width:${Math.min(100, r * 100)}%"></span></span>
      <span class="v">${m.mentions[i]}/${m.cellTrials[i]} · ${pct(r)}</span></div>`;
  }).join('') + '</div>';
}

function cardHTML(item, mode) {
  const m = item.m, [vText, vCls] = verdict(m);
  return `<article class="solo">
    <div class="name">${esc(item.row.name)}</div>
    <div class="cat">${esc(item.cat.rootName)} · <a href="c/${esc(item.cat.key)}/">${esc(item.cat.name)}</a> ${item.row.rank}위 ·
      <a href="${esc(item.cat.url)}" target="_blank" rel="noopener">GenRank.com에서 보기</a></div>
    <div class="verdict"><span class="badge ${vCls}">${vText}</span>
      <span class="badge">합의도 ${m.consensus}</span><span class="badge">편향도 ${m.bias}</span>
      <span class="badge">지지 ${m.support}/6</span></div>
    ${barsHTML(m, mode)}
  </article>`;
}

function corr(xs, ys) {
  const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); dx += (xs[i] - mx) ** 2; dy += (ys[i] - my) ** 2; }
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
}

const normalizeName = s => String(s).toLowerCase().replace(/[\s\-_/()·.]/g, '');
const CHOSEONG = ['ㄱ','ㄲ','ㄴ','ㄷ','ㄸ','ㄹ','ㅁ','ㅂ','ㅃ','ㅅ','ㅆ','ㅇ','ㅈ','ㅉ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
const choseongOf = s => [...String(s)].map(ch => {
  const code = ch.charCodeAt(0) - 0xac00;
  return code >= 0 && code < 11172 ? CHOSEONG[Math.floor(code / 588)] : ch.toLowerCase();
}).join('').replace(/\s/g, '');
function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    dp[i][j] = Math.min(dp[i-1][j] + 1, dp[i][j-1] + 1, dp[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
  return dp[a.length][b.length];
}
function brandScore(name, q) {
  const raw = name.toLowerCase(), norm = normalizeName(name), query = normalizeName(q);
  if (raw === q.trim().toLowerCase() || norm === query) return 100;
  if (norm.startsWith(query)) return 90;
  if (norm.includes(query)) return 80;
  if (/^[ㄱ-ㅎ]+$/.test(query) && choseongOf(name).includes(query)) return 70;
  const distance = editDistance(norm, query);
  if (distance <= Math.max(1, Math.floor(query.length / 3))) return 60 - distance * 5;
  return 0;
}
function findBrand(q) {
  if (!q.trim()) return [];
  return ALL.map(x => ({ x, score: brandScore(x.row.name, q) }))
    .filter(({ score }) => score >= 70)
    .sort((a, b) => b.score - a.score || b.x.m.totalM - a.x.m.totalM)
    .map(({ x }) => x);
}
function suggestBrands(q) {
  const seen = new Set();
  return ALL.map(x => ({ x, score: brandScore(x.row.name, q) }))
    .filter(({ x, score }) => score > 0 && !seen.has(x.row.name) && seen.add(x.row.name))
    .sort((a, b) => b.score - a.score || b.x.m.totalM - a.x.m.totalM)
    .slice(0, 5).map(({ x }) => x);
}

function receiptText(item) {
  const m = item.m, w = DATA.window;
  return [
    `[구매 전 검증 영수증] ${item.row.name} (${item.cat.name} ${item.row.rank}위)`,
    `판정: ${verdictSentence(item)}`,
    `합의도 ${m.consensus} · 편향도 ${m.bias} · 지지 AI ${m.support}/6 · 버팀 점수 ${m.robustScore} · 무너짐 지수 ${m.fragility}`,
    `독립 목소리: 가족 지지 ${m.familySupport}/4 · 가족 합의도 ${m.familyConsensus} · 실효 AI 수 ${m.effectiveAIs.toFixed(1)}곳`,
    `합의 보정 순위 ${item.adjRank}위 (공식 ${item.row.rank}위와 ${Math.abs(item.adjGap)}계단 차이)`,
    MODELS.map((model, i) => `${model.name} ${pct(m.rates[i])}`).join(' / '),
    `측정 ${w.from_week}~${w.to_week} · 출처: GenRank.com`,
    `${location.origin}${location.pathname}?brand=${encodeURIComponent(item.row.name)}`,
  ].join('\n');
}

async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch {} ta.remove();
  }
  if (btn) { const old = btn.textContent; btn.textContent = '복사됨 ✓'; setTimeout(() => btn.textContent = old, 1600); }
}

function rankMoveHTML(item) {
  const prev = item.row.prevRank, cur = item.row.rank;
  if (prev == null) return `<p class="rank-move">순위 변동: 지난주 순위권 밖 → 이번 주 <strong>${cur}위</strong> 신규 진입 <span class="cat">(GenRank rankings API)</span></p>`;
  const d = prev - cur;
  const label = d > 0 ? `▲ ${d}계단 상승` : d < 0 ? `▼ ${-d}계단 하락` : '변동 없음';
  const cls = d > 0 ? 'b-green' : d < 0 ? 'b-red' : '';
  return `<p class="rank-move">순위 변동: 지난주 ${prev}위 → 이번 주 <strong>${cur}위</strong> <span class="badge ${cls}">${label}</span></p>`;
}

// 검사 보관함 (localStorage) — 다음 주 측정에서 다시 확인하는 재방문 동선
const WATCH_KEY = 'bias-meter-watchlist';
function storageGet(key, fallback) { try { return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback)); } catch { return fallback; } }
function storageSet(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }
function watchlist() { const list = storageGet(WATCH_KEY, []); return Array.isArray(list) ? list : []; }
function isSaved(name) { return watchlist().includes(name); }
function toggleSave(name) {
  const list = watchlist();
  const next = list.includes(name) ? list.filter(x => x !== name) : [...list, name];
  storageSet(WATCH_KEY, next);
  renderWatchlist();
  return next.includes(name);
}
function renderWatchlist() {
  const box = $('#watchList'); if (!box || !DATA) return;
  const list = watchlist();
  if (!list.length) {
    box.innerHTML = '<p class="empty">아직 저장한 브랜드가 없습니다. 브랜드를 검사하고 "검사 보관함에 저장"을 누르면, 다음 주 측정이 나올 때 여기서 합의도와 순위 변동을 다시 확인할 수 있습니다.</p>';
    return;
  }
  box.innerHTML = list.map(name => {
    const item = findBrand(name)[0];
    if (!item) return `<article class="solo"><div class="name">${esc(name)}</div><div class="cat">이번 측정 상위 브랜드에서 못 찾음</div></article>`;
    const m = item.m;
    return `<article class="solo"><div class="name">${esc(item.row.name)}</div>
      <div class="cat">${esc(item.cat.name)} ${item.row.rank}위${item.row.prevRank != null ? ` (지난주 ${item.row.prevRank}위)` : ' (신규 진입)'}</div>
      <div class="verdict"><span class="badge ${verdict(m)[1]}">${verdict(m)[0]}</span> 합의도 ${m.consensus} · 편향도 ${m.bias}</div>
      <div class="receipt-actions">
        <button type="button" class="share-btn" data-share="recheck" data-brand="${esc(item.row.name)}">다시 검사</button>
        <button type="button" class="share-btn" data-share="save" data-brand="${esc(item.row.name)}">보관함에서 빼기</button>
      </div></article>`;
  }).join('');
}

function conditionalStats(modelIdx) {
  const hits = ALL.filter(x => x.m.rates[modelIdx] >= 0.10);
  const corroborated = hits.filter(x => x.m.rates.filter((r, j) => j !== modelIdx && r >= 0.10).length >= 3).length;
  return { n: hits.length, corroborated, rate: hits.length ? corroborated / hits.length : 0 };
}
function sourceConcentration(cat) {
  const domains = cat.citations?.domains || [];
  const total = domains.reduce((a, d) => a + d.responses, 0);
  if (!domains.length || !total) return null;
  const top = [...domains].sort((a, b) => b.responses - a.responses)[0];
  return { top, total, share: top.responses / total, hhi: domains.reduce((a, d) => a + (d.responses / total) ** 2, 0) };
}

function evidenceGrade(item) {
  const trials = item.m.trials, questions = item.cat.questions || 0;
  if (trials >= 400 && questions >= 20) return ['높음', '답변과 질문이 모두 넉넉합니다'];
  if (trials < 120 || questions <= 6) return ['낮음', '질문·답변 표본이 적어 판정이 쉽게 흔들릴 수 있습니다'];
  return ['보통', '표본은 중간 수준입니다'];
}
function simulateExclusion(item, excluded) {
  const rates = item.m.rates.filter((_, i) => !excluded.includes(i));
  if (rates.length < 2) return null;
  const max = Math.max(...rates), min = Math.min(...rates);
  return {
    n: rates.length,
    consensus: (max + min) === 0 ? 0 : Math.round(100 * (1 - (max - min) / (max + min))),
    support: rates.filter(r => r >= 0.10).length,
    mean: rates.reduce((a, b) => a + b, 0) / rates.length,
  };
}

function receiptHTML(item, seenIdx = -1) {
  const m = item.m, [vText, vCls] = verdict(m), w = DATA.window;
  const alts = ALL.filter(x => x.cat.key === item.cat.key && x.row.name !== item.row.name && x.m.robustScore > m.robustScore)
    .sort((a, b) => b.m.robustScore - a.m.robustScore || b.m.mean - a.m.mean).slice(0, 3);
  return `<article class="receipt" aria-label="구매 전 검증 영수증">
    <div class="receipt-head"><span>구매 전 검증 영수증</span><span>${w.from_week} ~ ${w.to_week}</span></div>
    <div class="receipt-name">${esc(item.row.name)}</div>
    <div class="cat">${esc(item.cat.rootName)} · <a href="c/${esc(item.cat.key)}/">${esc(item.cat.name)}</a> ${item.row.rank}위 ·
      <a href="${esc(item.cat.url)}" target="_blank" rel="noopener">GenRank.com 원본 순위</a></div>
    <p class="receipt-verdict"><span class="badge ${vCls}">${vText}</span> ${esc(verdictSentence(item))}</p>
    ${rankMoveHTML(item)}
    ${barsHTML(m, m.topShare >= 0.5 ? 'solo' : 'consensus')}
    <div class="meters">
      <div class="meter">${gaugeSVG(m.consensus, '#2e7d4f')}<div class="val">${m.consensus}</div><div class="lab">합의도</div></div>
      <div class="meter">${gaugeSVG(m.bias, '#b3372a')}<div class="val">${m.bias}</div><div class="lab">편향도</div></div>
      <div class="meter"><div class="val" style="margin-top:34px">${m.support}/6</div><div class="lab">지지 AI</div></div>
      <div class="meter"><div class="val" style="margin-top:34px">${pct(m.mean)}</div><div class="lab">평균 언급률</div></div>
      <div class="meter">${gaugeSVG(m.robustScore, '#1c1a15')}<div class="val">${m.robustScore}</div><div class="lab">버팀 점수</div></div>
    </div>
    <div class="counterfactual">
      <strong>가장 많이 민 ${esc(MODELS[m.topIdx].name)}를 빼면?</strong>
      나머지 다섯 AI의 평균 언급률은 ${pct(m.restMean)}, 지지 AI는 ${m.restSupport}/5, 합의도는 ${m.restConsensus}입니다.
      한 AI를 뺐을 때 평균 언급률이 줄어드는 비율인 <strong>무너짐 지수 ${m.fragility}</strong>가 높을수록 한 AI에 기대는 추천입니다.
      <span class="evidence">증거량: 언급 ${m.totalM}회 / 답변 ${m.trials.toLocaleString()}회, 통합 언급률 ${pct(m.pooledRate)} (95% 구간 ${pct(m.ciLow)}~${pct(m.ciHigh)})</span>
    </div>
    <div class="counterfactual simulator">
      <strong>AI 제외 시뮬레이터</strong> — 믿지 않는 AI를 꺼보세요. 남은 AI만으로 판정을 다시 계산합니다.
      <div class="sim-controls">${MODELS.map((model, i) => `<label class="sim-label"><input type="checkbox" class="sim-toggle" data-brand="${esc(item.row.name)}" data-idx="${i}" checked> ${esc(model.name)}</label>`).join('')}</div>
      <p class="sim-result" role="status">여섯 AI 전부 포함: 합의도 ${m.consensus} · 지지 ${m.support}/6 · 평균 언급률 ${pct(m.mean)}</p>
      <span class="evidence">증거 등급 <strong>${evidenceGrade(item)[0]}</strong> — ${evidenceGrade(item)[1]} (답변 ${m.trials.toLocaleString()}회 · 카테고리 질문 ${item.cat.questions}개)</span>
    </div>
    <div class="counterfactual family-check">
      <strong>독립 목소리 검사 — 여섯 화면, 사실은 네 가족</strong>
      Google(Gemini·AI 개요)과 Naver(AI 브리핑·AI탭)가 각각 두 화면을 차지합니다. 같은 가족을 접으면
      가족 지지 <strong>${m.familySupport}/4</strong>, 가족 합의도 <strong>${m.familyConsensus}</strong>입니다
      (${m.familyNames.map((f, i) => `${esc(f)} ${pct(m.familyRates[i])}`).join(' · ')}).
      언급이 실제로 몇 곳만큼 퍼졌는지를 재는 <strong>실효 AI 수 ${m.effectiveAIs.toFixed(1)}곳</strong>${m.effectiveAIs < 3 ? ' — 여섯 곳 중 세 곳도 안 되는 목소리에 기대고 있습니다.' : ''},
      패널 가중치를 반영한 언급률은 ${pct(m.weightedMean)}입니다.
    </div>
    ${(() => { const others = ALL.filter(x => x.row.name === item.row.name && x.cat.key !== item.cat.key);
      return others.length ? `<div class="alts"><strong>다른 카테고리에서도 검사됨</strong><ul>${others.map(o => `<li>${esc(o.cat.name)} ${o.row.rank}위 · 합의도 ${o.m.consensus} · ${verdict(o.m)[0]}</li>`).join('')}</ul></div>` : ''; })()}
    ${item.cat.questionTexts?.length ? `<div class="alts"><strong>어떤 질문에 답하다 나온 추천인가</strong> (${esc(item.cat.name)} 질문 ${item.cat.questions}개 중)
      <ul>${item.cat.questionTexts.slice(0,4).map(q => `<li>${esc(q)}</li>`).join('')}</ul></div>` : ''}
    ${(() => { const pctile = (arr, v) => Math.round(100 * arr.filter(x => x <= v).length / arr.length);
      const overall = pctile(ALL.map(x => x.m.consensus), m.consensus);
      const inCat = pctile(ALL.filter(x => x.cat.key === item.cat.key).map(x => x.m.robustScore), m.robustScore);
      return `<p class="rank-move">합의 보정 순위 <strong>${item.adjRank}위</strong>: 평균 언급률에 버팀 점수를 곱해 다시 줄 세우면 공식 ${item.row.rank}위와 ${Math.abs(item.adjGap)}계단 ${item.adjGap > 0 ? '밀립니다. 언급 총량으로 올라온 순위에 가깝습니다' : item.adjGap < 0 ? '오릅니다. 고른 합의가 순위보다 강합니다' : '같습니다. 언급량과 합의가 같은 이야기를 합니다'}.</p>
      <p class="rank-move">상대 위치: 합의도 ${m.consensus}은 전체 ${ALL.length.toLocaleString()}개 브랜드 중 상위 ${100 - overall}% 수준이고, 버팀 점수 ${m.robustScore}은 ${esc(item.cat.name)} 안에서 상위 ${100 - inCat}% 수준입니다. 순위 ${item.row.rank}위와 합의 순위는 다를 수 있습니다.</p>`; })()}
    ${(() => { const tieZ = (a, b) => { const pa = a.m.pooledRate, pb = b.m.pooledRate;
        const se = Math.sqrt(pa * (1 - pa) / a.m.trials + pb * (1 - pb) / b.m.trials);
        return se ? Math.abs(pa - pb) / se : 0; };
      const ties = ALL.filter(x => x.cat.key === item.cat.key && x.row.name !== item.row.name && tieZ(item, x) < 1.96)
        .sort((a, b) => a.row.rank - b.row.rank);
      return ties.length ? `<p class="rank-move">통계적 동률 그룹 <strong>${ties.length}개</strong>: ${ties.slice(0, 5).map(x => `${esc(x.row.name)}(${x.row.rank}위)`).join(', ')}${ties.length > 5 ? ' 등' : ''}은(는) 언급률 차이만으로는 이 브랜드와 95% 수준에서 구분되지 않습니다. 순위 한두 칸 차이를 실력 차이로 읽지 마세요.</p>` : ''; })()}
    ${(() => { const top = item.row.partners?.[0];
      if (!top || !item.row.answers) return '';
      const shadow = top.answers / item.row.answers;
      return `<p class="rank-move">동반자 그늘 지수 <strong>${Math.round(shadow * 100)}</strong>: 이 브랜드가 나온 답변 ${item.row.answers}개 중 ${top.answers}개에 ${esc(top.name)}도 같이 나왔습니다.${shadow >= 0.9 ? ' 거의 항상 더 큰 이름 옆에 끼어 등장합니다. 단독으로 미는 추천인지, 목록의 빈칸을 채우는 이름인지 구분하세요.' : ''}</p>`; })()}
    ${item.row.partners?.length ? `<div class="alts"><strong>같이 언급되는 브랜드</strong> (같은 답변에 함께 나온 횟수, graph API)
      <ul>${item.row.partners.map(p => `<li><button type="button" class="alt-btn" data-brand="${esc(p.name)}">${esc(p.name)}</button> ${p.answers}개 답변에서 동시 언급</li>`).join('')}</ul></div>` : ''}
    ${(() => { const sc = sourceConcentration(item.cat); return sc ? `<div class="alts"><strong>근거 출처 한 우물 지수 ${Math.round(sc.share * 100)}</strong> (citations API, ${esc(item.cat.citations.weekStart)} 주)
      <p class="source-note">상위 출처 ${item.cat.citations.domains.length}곳의 인용 중 ${esc(sc.top.domain)}가 ${pct(sc.share)}를 차지합니다.${sc.share >= 0.5 ? ' 여섯 AI가 합의해 보여도 같은 출처를 보고 있을 가능성을 같이 의심하세요.' : ' 한 출처로 과하게 몰리지는 않았습니다.'}</p>
      <ul>${item.cat.citations.domains.slice(0,3).map(d => `<li>${esc(d.domain)} — 인용 ${d.responses}회 · AI ${d.models}곳</li>`).join('')}</ul></div>` : ''; })()}
    ${seenIdx >= 0 ? (() => { const cs = conditionalStats(seenIdx);
      const otherSupport = m.rates.filter((r, j) => j !== seenIdx && r >= 0.10).length;
      const otherMean = m.rates.filter((_, j) => j !== seenIdx).reduce((a, b) => a + b, 0) / 5;
      return `<div class="counterfactual seen-context"><strong>${esc(MODELS[seenIdx].name)}에서 본 추천이라면</strong>
        이 브랜드는 그 AI에서 ${pct(m.rates[seenIdx])} 언급됐고, 나머지 AI 중 ${otherSupport}/5곳이 지지합니다(평균 언급률 ${pct(otherMean)}).
        전체 ${ALL.length.toLocaleString()}개 중 ${esc(MODELS[seenIdx].name)}가 10% 이상 언급한 브랜드 ${cs.n.toLocaleString()}개에서는 ${pct(cs.rate)}가 다른 AI 3곳 이상의 지지도 받았습니다.
        이 비율이 낮을수록 그 AI 한 곳의 추천을 그대로 믿기 어렵습니다.</div>`; })() : ''}
    ${alts.length ? `<div class="alts"><strong>여섯 AI가 더 합의한 대안</strong> (${esc(item.cat.name)} 안)
      <ul>${alts.map(a => `<li><button type="button" class="alt-btn" data-brand="${esc(a.row.name)}">${esc(a.row.name)}</button>
        버팀 ${a.m.robustScore} · 합의도 ${a.m.consensus} · 지지 ${a.m.support}/6 · 무너짐 ${a.m.fragility} · ${a.row.rank}위</li>`).join('')}</ul></div>` : ''}
    <div class="decision-check">
      <strong>사기 전 10초 체크</strong>
      <ol>
        <li>${m.support >= 5 ? '여섯 AI 중 다섯 이상이 지지합니다.' : `지지 AI가 ${m.support}/6곳이라 다른 AI 답변도 확인하세요.`}</li>
        <li>${m.fragility >= 25 ? `무너짐 지수 ${m.fragility}: 가장 많이 민 AI를 빼면 지지가 크게 줄어듭니다.` : `무너짐 지수 ${m.fragility}: 한 AI를 빼도 비교적 버팁니다.`}</li>
        <li>${alts.length ? `더 버티는 대안 ${esc(alts[0].row.name)}(버팀 ${alts[0].m.robustScore})와 비교해 보세요.` : '같은 카테고리에서 더 버티는 대안은 찾지 못했습니다.'}</li>
      </ol>
    </div>
    <div class="receipt-actions">
      <button type="button" class="share-btn" data-share="save" data-brand="${esc(item.row.name)}">${isSaved(item.row.name) ? '보관함에 있음 ✓' : '검사 보관함에 저장'}</button>
      ${alts.length ? `<button type="button" class="share-btn" data-share="vs-alt" data-brand="${esc(item.row.name)}" data-alt="${esc(alts[0].row.name)}">대안 1위와 비교</button>` : ''}
      <button type="button" class="share-btn" data-share="native" data-brand="${esc(item.row.name)}">공유하기</button>
      <button type="button" class="share-btn" data-share="link" data-brand="${esc(item.row.name)}">영수증 주소 복사</button>
      <button type="button" class="share-btn" data-share="text" data-brand="${esc(item.row.name)}">영수증 텍스트 복사</button>
      <button type="button" class="share-btn" data-share="csv" data-brand="${esc(item.row.name)}">CSV 저장</button>
      <button type="button" class="share-btn" data-share="print">인쇄</button>
    </div>
    <p class="receipt-foot">출처: GenRank.com · 합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI들이 같은 말을 하는지만 잽니다.</p>
  </article>`;
}

const RECENT_KEY = 'bias-meter-recent';
function renderRecent() {
  const box = $('#recentRow'); if (!box) return;
  const stored = storageGet(RECENT_KEY, []); const list = Array.isArray(stored) ? stored : [];
  box.innerHTML = list.length ? '최근 검사: ' + list.map(n =>
    `<button type="button" class="alt-btn" data-brand="${esc(n)}">${esc(n)}</button>`).join(' · ') : '';
}
function checkBrand(query, seenIdx) {
  const q = (query ?? $('#brandInput').value).trim();
  const seen = seenIdx ?? Number($('#seenModel')?.value ?? -1);
  const box = $('#brandResult');
  if (!q) { box.hidden = true; return; }
  const hits = findBrand(q).slice(0, 6);
  box.hidden = false;
  if (!hits.length) {
    const suggestions = suggestBrands(q);
    box.innerHTML = `<p class="empty">수집한 ${DATA.categories.length}개 카테고리 상위 브랜드에서는 정확히 못 찾았습니다.${suggestions.length ? ' 혹시 이 브랜드인가요?' : ' 이름 표기나 초성으로 다시 넣어보세요.'}</p>` +
      (suggestions.length ? `<p class="suggestions">${suggestions.map(x => `<button type="button" class="alt-btn" data-brand="${esc(x.row.name)}">${esc(x.row.name)}</button>`).join(' · ')}</p>` : '');
    return;
  }
  try { history.replaceState(null, '', '?brand=' + encodeURIComponent(hits[0].row.name) + (seen >= 0 ? '&seen=' + seen : '')); } catch {}
  const prev = storageGet(RECENT_KEY, []);
  storageSet(RECENT_KEY, [hits[0].row.name, ...(Array.isArray(prev) ? prev : []).filter(x => x !== hits[0].row.name)].slice(0, 5));
  renderRecent();
  box.innerHTML = receiptHTML(hits[0], seen) +
    (hits.length > 1 ? `<p class="hint" style="margin-top:16px">같은 이름이 다른 카테고리에도 있습니다.</p>
      <div class="solo-list">${hits.slice(1).map(x => cardHTML(x, x.m.topShare >= 0.5 ? 'solo' : 'consensus')).join('')}</div>` : '');
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function compareBrands() {
  const a = findBrand($('#cmpA').value)[0], b = findBrand($('#cmpB').value)[0];
  const box = $('#cmpResult');
  box.hidden = false;
  if (!a || !b) {
    box.innerHTML = `<p class="empty">${!a ? 'A' : 'B'} 브랜드를 수집한 카테고리에서 못 찾았습니다. 표기를 확인해 주세요.</p>`;
    return;
  }
  try { history.replaceState(null, '', `?a=${encodeURIComponent(a.row.name)}&b=${encodeURIComponent(b.row.name)}`); } catch {}
  const line = (label, va, vb, unit = '') => {
    const win = va === vb ? '' : (va > vb ? 'a' : 'b');
    return `<tr><th>${label}</th><td class="${win === 'a' ? 'win' : ''}">${va}${unit}</td><td class="${win === 'b' ? 'win' : ''}">${vb}${unit}</td></tr>`;
  };
  const score = x => x.m.robustScore;
  const winner = score(a) === score(b) ? null : (score(a) > score(b) ? a : b);
  box.innerHTML = `<article class="receipt">
    <div class="receipt-head"><span>두 브랜드 비교 영수증</span><span>${DATA.window.from_week} ~ ${DATA.window.to_week}</span></div>
    <div class="table-scroll"><table class="corr cmp-table">
      <tr><th></th><th>${esc(a.row.name)}<br><small>${esc(a.cat.name)} ${a.row.rank}위 · ${verdict(a.m)[0]}</small></th>
      <th>${esc(b.row.name)}<br><small>${esc(b.cat.name)} ${b.row.rank}위 · ${verdict(b.m)[0]}</small></th></tr>
      ${line('합의도', a.m.consensus, b.m.consensus)}
      ${line('지지 AI', a.m.support, b.m.support, '/6')}
      ${line('평균 언급률', Math.round(a.m.mean * 100), Math.round(b.m.mean * 100), '%')}
      <tr><th>편향도 (낮을수록 고름)</th><td class="${a.m.bias < b.m.bias ? 'win' : ''}">${a.m.bias}</td><td class="${b.m.bias < a.m.bias ? 'win' : ''}">${b.m.bias}</td></tr>
      ${line('버팀 점수', a.m.robustScore, b.m.robustScore)}
      <tr><th>무너짐 지수 (낮을수록 버팀)</th><td class="${a.m.fragility < b.m.fragility ? 'win' : ''}">${a.m.fragility}</td><td class="${b.m.fragility < a.m.fragility ? 'win' : ''}">${b.m.fragility}</td></tr>
      ${line('가장 많이 민 AI를 뺀 지지', a.m.restSupport, b.m.restSupport, '/5')}
      ${MODELS.map((model, i) => `<tr><th>${esc(model.name)} 언급률</th><td>${pct(a.m.rates[i])}</td><td>${pct(b.m.rates[i])}</td></tr>`).join('')}
    </table></div>
    <p class="receipt-verdict">${winner
      ? `<strong>${esc(winner.row.name)}</strong> 쪽이 여섯 AI 사이에서 더 고르게 지지받습니다. 그래도 품질 보증은 아닙니다.`
      : '두 브랜드의 지지 양상이 비슷합니다.'}</p>
    <div class="receipt-actions">
      <button type="button" class="share-btn" data-share="cmp-link">비교 주소 복사</button>
      <button type="button" class="share-btn" data-share="cmp-text" data-a="${esc(a.row.name)}" data-b="${esc(b.row.name)}">비교 텍스트 복사</button>
    </div>
    <p class="receipt-foot">출처: GenRank.com · <a href="${esc(a.cat.url)}" target="_blank" rel="noopener">${esc(a.cat.name)} 원본</a> · <a href="${esc(b.cat.url)}" target="_blank" rel="noopener">${esc(b.cat.name)} 원본</a></p>
  </article>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

document.addEventListener('change', e => {
  const toggle = e.target.closest('.sim-toggle');
  if (!toggle || !DATA) return;
  const box = toggle.closest('.simulator');
  const item = findBrand(toggle.dataset.brand)[0];
  if (!box || !item) return;
  const excluded = [...box.querySelectorAll('.sim-toggle')].filter(t => !t.checked).map(t => Number(t.dataset.idx));
  const result = simulateExclusion(item, excluded);
  const out = box.querySelector('.sim-result');
  out.textContent = result
    ? `남은 AI ${result.n}곳만으로: 합의도 ${result.consensus} · 지지 ${result.support}/${result.n} · 평균 언급률 ${pct(result.mean)}${excluded.length ? ` (제외: ${excluded.map(i => MODELS[i].name).join(', ')})` : ''}`
    : 'AI를 두 곳 이상 남겨야 다시 계산할 수 있습니다.';
});
document.addEventListener('click', e => {
  const alt = e.target.closest('.alt-btn');
  if (alt) { $('#brandInput').value = alt.dataset.brand; checkBrand(alt.dataset.brand); return; }
  const btn = e.target.closest('.share-btn');
  if (!btn || !DATA) return;
  const kind = btn.dataset.share;
  if (kind === 'save') { const saved = toggleSave(btn.dataset.brand); btn.textContent = saved ? '보관함에 있음 ✓' : '검사 보관함에 저장'; }
  if (kind === 'recheck') { $('#brandInput').value = btn.dataset.brand; checkBrand(btn.dataset.brand); window.scrollTo({ top: 0, behavior: 'smooth' }); }
  if (kind === 'vs-alt') {
    $('#cmpA').value = btn.dataset.brand; $('#cmpB').value = btn.dataset.alt; compareBrands();
    $('#cmpResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (kind === 'native') {
    const item = findBrand(btn.dataset.brand)[0];
    const url = `${location.origin}${location.pathname}?brand=${encodeURIComponent(btn.dataset.brand)}`;
    if (navigator.share && item) navigator.share({ title: '구매 전 검증 영수증', text: receiptText(item), url }).catch(() => {});
    else copyText(url, btn);
  }
  if (kind === 'link') copyText(`${location.origin}${location.pathname}?brand=${encodeURIComponent(btn.dataset.brand)}`, btn);
  if (kind === 'text') { const item = findBrand(btn.dataset.brand)[0]; if (item) copyText(receiptText(item), btn); }
  if (kind === 'print') window.print();
  if (kind === 'csv') {
    const item = findBrand(btn.dataset.brand)[0];
    if (item) {
      const rows = [['brand','category','rank','adjRank','consensus','bias','support','robustScore','fragility','familySupport','familyConsensus','effectiveAIs','model','mentionRate'],
        ...MODELS.map((model, i) => [item.row.name, item.cat.name, item.row.rank, item.adjRank, item.m.consensus, item.m.bias, item.m.support, item.m.robustScore, item.m.fragility, item.m.familySupport, item.m.familyConsensus, item.m.effectiveAIs.toFixed(2), model.name, item.m.rates[i].toFixed(4)])];
      const csv = '\ufeff' + rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      a.download = `genrank-receipt-${item.row.name}.csv`; a.click(); URL.revokeObjectURL(a.href);
    }
  }
  if (kind === 'cmp-link') copyText(location.href, btn);
  if (kind === 'cmp-text') {
    const a = findBrand(btn.dataset.a)[0], b = findBrand(btn.dataset.b)[0];
    if (a && b) copyText(`[두 브랜드 비교] ${a.row.name} vs ${b.row.name}\n합의도 ${a.m.consensus} vs ${b.m.consensus} · 지지 AI ${a.m.support}/6 vs ${b.m.support}/6 · 편향도 ${a.m.bias} vs ${b.m.bias}\n측정 ${DATA.window.from_week}~${DATA.window.to_week} · 출처: GenRank.com\n${location.href}`, btn);
  }
});

function render() {
  const w = DATA.window;
  $('#metaLine').textContent =
    `측정 구간 ${w.from_week} ~ ${w.to_week} (최근 4주) · 카테고리 ${DATA.categories.length}개 · 브랜드 ${ALL.length}개 · 방법론 v${DATA.methodology}`;
  $('#footMeta').textContent = `수집: ${new Date(DATA.collectedAt).toLocaleString('ko-KR')} · AI 패널: ${MODELS.map(m => m.name).join(', ')}`;

  const solo = ALL.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8)
    .sort((a, b) => b.m.topShare - a.m.topShare);
  const consensus = ALL.filter(x => x.m.consensus >= 80 && x.m.support === 6 && Math.min(...x.m.rates) >= 0.3)
    .sort((a, b) => b.m.mean - a.m.mean);
  const avgConsensus = Math.round(ALL.reduce((a, x) => a + x.m.consensus, 0) / ALL.length);

  $('#gauges').innerHTML = [
    [avgConsensus, '전체 평균 합의도', '#c47b12'],
    [solo.length, '한 AI만 미는 브랜드', '#b3372a'],
    [consensus.length, '여섯 AI 합의 브랜드', '#2e7d4f'],
    [DATA.categories.length, '잰 카테고리', '#1c1a15'],
  ].map(([v, lab, color]) => `<div class="gauge"><div class="num">${v}</div>${gaugeSVG(v, color)}<div class="lab">${lab}</div></div>`).join('');

  $('#soloList').innerHTML = solo.slice(0, 9).map(x => cardHTML(x, 'solo')).join('') ||
    '<p class="empty">조건에 맞는 브랜드가 없습니다.</p>';
  $('#consensusList').innerHTML = consensus.slice(0, 9).map(x => cardHTML(x, 'consensus')).join('') ||
    '<p class="empty">조건에 맞는 브랜드가 없습니다.</p>';

  const series = MODELS.map((_, i) => ALL.map(x => x.m.rates[i]));
  let table = '<tr><th></th>' + MODELS.map(m => `<th>${esc(m.name)}</th>`).join('') + '</tr>';
  MODELS.forEach((m, i) => {
    table += `<tr><th>${esc(m.name)}</th>` + MODELS.map((_, j) => {
      if (i === j) return '<td>—</td>';
      const c = corr(series[i], series[j]);
      const bg = c >= 0.7 ? '#dcead9' : c >= 0.45 ? '#f3e8c8' : '#f2d7d2';
      return `<td style="background:${bg}">${c.toFixed(2)}</td>`;
    }).join('') + '</tr>';
  });
  $('#corrTable').innerHTML = table;

  $('#modelCards').innerHTML = MODELS.map((model, i) => {
    const avgRate = series[i].reduce((a, b) => a + b, 0) / series[i].length;
    const soloPush = ALL.filter(x => x.m.topIdx === i && x.m.topShare >= 0.5 && x.m.totalM >= 8).length;
    const others = MODELS.map((_, j) => j).filter(j => j !== i);
    const closest = others.reduce((best, j) => corr(series[i], series[j]) > corr(series[i], series[best]) ? j : best, others[0]);
    return `<article class="solo"><div class="name">${esc(model.name)}</div>
      <div class="cat">${esc(model.provider)} · 패널 가중치 ${model.weight}</div>
      <div class="verdict">평균 언급률 <strong>${pct(avgRate)}</strong> · 혼자 미는 브랜드 <strong>${soloPush}개</strong><br>
      가장 닮은 AI: <strong>${esc(MODELS[closest].name)}</strong> (상관 ${corr(series[i], series[closest]).toFixed(2)})</div></article>`;
  }).join('');

  const sel = $('#catSelect');
  const fromHash = decodeURIComponent(location.hash.replace('#/c/', ''));
  if (DATA.categories.some(c => c.key === fromHash)) sel.value = fromHash;
  renderCategory();
  sel.addEventListener('change', () => { location.hash = '/c/' + encodeURIComponent(sel.value); renderCategory(); });
  window.addEventListener('hashchange', () => {
    const key = decodeURIComponent(location.hash.replace('#/c/', ''));
    if (DATA.categories.some(c => c.key === key) && sel.value !== key) { sel.value = key; renderCategory(); }
  });
  $('#sortSelect').addEventListener('change', renderCategory);
  $('#supportFilter')?.addEventListener('change', renderCategory);
  $('#fragilityFilter')?.addEventListener('change', renderCategory);

  renderWatchlist();
  const dl = document.createElement('datalist'); dl.id = 'brandNames';
  dl.innerHTML = [...new Set(ALL.map(x => x.row.name))].map(n => `<option value="${esc(n)}">`).join('');
  document.body.appendChild(dl);
  ['#brandInput', '#cmpA', '#cmpB'].forEach(sel => $(sel).setAttribute('list', 'brandNames'));
  renderRecent();
  const seenSel = $('#seenModel');
  if (seenSel && seenSel.options.length === 1) {
    MODELS.forEach((model, i) => seenSel.insertAdjacentHTML('beforeend', `<option value="${i}">${esc(model.name)}에서 봤어요</option>`));
    seenSel.addEventListener('change', () => { if ($('#brandInput').value.trim()) checkBrand(); });
  }
  const params = new URLSearchParams(location.search);
  if (params.get('brand')) {
    $('#brandInput').value = params.get('brand');
    const seen = Number(params.get('seen') ?? -1);
    if ($('#seenModel') && seen >= 0 && seen < MODELS.length) $('#seenModel').value = String(seen);
    checkBrand(params.get('brand'), seen >= 0 && seen < MODELS.length ? seen : -1);
  }
  if (params.get('a') && params.get('b')) {
    $('#cmpA').value = params.get('a'); $('#cmpB').value = params.get('b'); compareBrands();
  }
}

function renderCategory() {
  const key = $('#catSelect').value;
  const cat = DATA.categories.find(c => c.key === key);
  if (!cat) return;
  const sort = $('#sortSelect').value;
  let items = ALL.filter(x => x.cat.key === key);
  if (sort === 'consensus') items = [...items].sort((a, b) => b.m.consensus - a.m.consensus);
  if (sort === 'bias') items = [...items].sort((a, b) => b.m.bias - a.m.bias);
  if (sort === 'robust') items = [...items].sort((a, b) => b.m.robustScore - a.m.robustScore);
  if (sort === 'fragility') items = [...items].sort((a, b) => b.m.fragility - a.m.fragility);
  const allItems = items;
  const minSupport = Number($('#supportFilter')?.value ?? 0);
  const maxFragility = Number($('#fragilityFilter')?.value ?? 100);
  items = items.filter(x => x.m.support >= minSupport && x.m.fragility <= maxFragility);
  const catConsensus = Math.round(allItems.reduce((a, x) => a + x.m.consensus, 0) / allItems.length);
  $('#catMeta').innerHTML =
    `${esc(cat.name)} · 질문 ${cat.questions}개 · 브랜드 ${cat.brands}개 중 상위 ${allItems.length}개 · 조건에 맞는 후보 ${items.length}개 · 이 카테고리 평균 합의도 ${catConsensus} · ` +
    `<a href="c/${esc(cat.key)}/">이 카테고리 개별 페이지</a> · ` +
    `<a href="${esc(cat.url)}" target="_blank" rel="noopener">GenRank.com 원본 순위</a> · 측정 ${DATA.window.from_week}~${DATA.window.to_week}`;
  $('#catRows').innerHTML = items.length ? items.map(x => {
    const m = x.m, [vText, vCls] = verdict(m);
    return `<article class="brand-row">
      <div class="head"><span class="name">${x.row.rank}위 ${esc(x.row.name)}</span>
      <span class="badge ${vCls}">${vText}</span></div>
      ${barsHTML(m)}
      <div class="meters">
        <div class="meter">${gaugeSVG(m.consensus, '#2e7d4f')}<div class="val">${m.consensus}</div><div class="lab">합의도</div></div>
        <div class="meter">${gaugeSVG(m.bias, '#b3372a')}<div class="val">${m.bias}</div><div class="lab">편향도</div></div>
        <div class="meter"><div class="val" style="margin-top:34px">${m.support}/6</div><div class="lab">지지 AI</div></div>
        <div class="meter"><div class="val" style="margin-top:34px">${pct(m.mean)}</div><div class="lab">평균 언급률</div></div>
        <div class="meter"><div class="val" style="margin-top:34px">${m.robustScore}</div><div class="lab">버팀 점수</div></div>
        <div class="meter"><div class="val" style="margin-top:34px">${m.fragility}</div><div class="lab">무너짐 지수</div></div>
      </div></article>`;
  }).join('') : '<p class="empty">조건에 맞는 후보가 없습니다. 지지 AI 최소값을 낮추거나 무너짐 지수 최대값을 높여보세요.</p>';
}

$('#brandBtn').addEventListener('click', () => checkBrand());
$('#brandInput').addEventListener('keydown', e => { if (e.key === 'Enter') checkBrand(); });
$('#cmpBtn').addEventListener('click', compareBrands);
[$('#cmpA'), $('#cmpB')].forEach(el => el.addEventListener('keydown', e => { if (e.key === 'Enter') compareBrands(); }));

function loadData() {
  const status = $('#dataStatus');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  fetch('data/data.json', { signal: controller.signal })
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(d => {
      clearTimeout(timer);
      if (!Array.isArray(d.models) || d.models.length !== 6 || !Array.isArray(d.categories) || !d.categories.length)
        throw new Error('unexpected data shape');
      DATA = d; MODELS = d.models;
      ALL = d.categories.flatMap(cat => cat.rows.map(row => ({ cat, row, m: metrics(row) })));
      for (const cat of d.categories) {
        const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => b.m.adjScore - a.m.adjScore || b.m.mean - a.m.mean);
        items.forEach((x, i) => { x.adjRank = i + 1; x.adjGap = x.adjRank - x.row.rank; });
      }
      if (status) status.textContent = '';
      render();
    })
    .catch(() => {
      clearTimeout(timer);
      if (status) status.innerHTML = '브랜드 검사 데이터를 불러오지 못했습니다. 아래 정적 분석은 그대로 볼 수 있습니다. <button type="button" class="alt-btn" id="retryLoad">다시 불러오기</button>';
      $('#retryLoad')?.addEventListener('click', loadData);
    });
}
loadData();
// "/" 키로 검사 입력으로 바로 이동 (입력 중일 때는 제외)
document.addEventListener('keydown', e => {
  if (e.key === '/' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '')) {
    e.preventDefault(); $('#brandInput')?.focus();
  }
});
