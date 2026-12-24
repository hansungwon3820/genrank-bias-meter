'use strict';
// AI 추천 편향 계기판 프론트엔드.
// 데이터 원자료는 GenRank.com API v2 응답이다. API 호출 코드는 src/genrank-api.mjs와
// scripts/collect.mjs에 있고, 키를 브라우저에 넣지 않기 위해 여기서는 수집된
// data/data.json만 읽는다. (API 문서: 키는 서버에만 둘 것)
const $ = s => document.querySelector(s);
const ASSET_V = (() => { try { return new URL(document.currentScript?.src || location.href).searchParams.get('v'); } catch { return null; } })();
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = r => Math.round(r * 100) + '%';
const scrollBehavior = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
const safeDecode = s => { try { return decodeURIComponent(s); } catch { return ''; } };
// 결과 영역 전체를 aria-live로 읽으면 영수증이 통째로 쏟아진다. 요약 한 줄만 알린다.
function announce(msg) {
  let el = $('#srStatus');
  if (!el) {
    el = document.createElement('p');
    el.id = 'srStatus'; el.className = 'sr-only';
    el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = '';
  requestAnimationFrame(() => { el.textContent = msg; });
}

let DATA = null, MODELS = [], ALL = [];
let pendingAction = null; // 데이터 도착 전에 누른 검사는 버리지 않고 도착 즉시 실행한다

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
  // 잭나이프 합의도: AI를 하나씩 빼고 합의도를 다시 재서, 합의도 숫자가
  // 특정 AI 한 곳의 침묵·독주에 얼마나 기대는지 범위로 본다.
  const jackCons = rates.map((_, i) => {
    const rest = rates.filter((_, j) => j !== i);
    const rMax = Math.max(...rest), rMin = Math.min(...rest);
    return rMax + rMin === 0 ? 0 : Math.round(100 * (1 - (rMax - rMin) / (rMax + rMin)));
  });
  const jackMin = Math.min(...jackCons), jackMax = Math.max(...jackCons);
  const jackRange = jackMax - jackMin;
  const jackMaxIdx = jackCons.indexOf(jackMax);
  const adjScore = mean * robustScore / 100; // 합의 보정 점수 (build.mjs와 동일 정의)
  return { rates, mentions, cellTrials: row.cells.map(c => c.trials), totalM, trials, pooledRate, ciLow: Math.max(0, centre - half), ciHigh: Math.min(1, centre + half),
    consensus, bias, support, topIdx, topShare: shares[topIdx], shares, hhi, mean, restMean, restSupport, restConsensus, fragility, robustScore,
    familyNames, familyRates, familyConsensus, familySupport, effectiveAIs, weightedMean, adjScore, jackCons, jackMin, jackMax, jackRange, jackMaxIdx };
}


// 상대 지지: 고정 기준선(언급률 10%)은 넓은 카테고리에서 상위 20개 전부
// 지지 0이 될 수 있어, 카테고리 평균 언급률 이상으로 미는 AI 수를 함께 센다.
function relativeSupport(item) {
  const items = ALL.filter(x => x.cat.key === item.cat.key);
  if (!items.length) return 0;
  const catMean = items.reduce((a, x) => a + x.m.mean, 0) / items.length;
  return item.m.rates.filter(r => r >= catMean).length;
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
  // 숫자·이름이 옆 텍스트로 이미 있으므로 게이지는 장식으로 둔다(숫자만 읽히는 것 방지).
  const angle = Math.PI * (1 - Math.min(100, Math.max(0, value)) / 100);
  const x = 60 + 44 * Math.cos(angle), y = 56 - 44 * Math.sin(angle);
  return `<svg width="120" height="64" viewBox="0 0 120 64" aria-hidden="true" focusable="false">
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
      <a href="${esc(item.cat.url)}" target="_blank" rel="noopener">GenRank.com에서 보기</a> ·
      <button type="button" class="alt-btn" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}">영수증 검사</button></div>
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
  // "---"·"()"처럼 정규화하면 빈 문자열이 되는 검색은 startsWith('')로 전부 일치하면 안 된다.
  if (!query) return 0;
  if (raw === q.trim().toLowerCase() || norm === query) return 100;
  if (norm.startsWith(query)) return 90;
  if (norm.includes(query)) return 80;
  if (/^[ㄱ-ㅎ]+$/.test(query) && choseongOf(name).includes(query)) return 70;
  const distance = editDistance(norm, query);
  if (distance <= Math.max(1, Math.floor(query.length / 3))) return 60 - distance * 5;
  return 0;
}
function findBrand(q, catKey) {
  if (!q?.trim() || !normalizeName(q)) return [];
  const hits = ALL.map(x => ({ x, score: brandScore(x.row.name, q) }))
    .filter(({ score }) => score >= 70)
    .sort((a, b) => b.score - a.score || b.x.m.totalM - a.x.m.totalM)
    .map(({ x }) => x);
  // 같은 이름이 여러 카테고리에 있으면(71개 이름·160개 행) 클릭한 카테고리를 우선한다.
  if (catKey) {
    const i = hits.findIndex(x => x.cat.key === catKey && normalizeName(x.row.name) === normalizeName(q));
    if (i > 0) hits.unshift(hits.splice(i, 1)[0]);
  }
  return hits;
}
// 버튼·공유 주소가 가리키는 바로 그 (이름, 카테고리) 행. 없으면 이름 검색으로 폴백.
function findExact(name, catKey) {
  if (catKey) {
    const hit = ALL.find(x => x.cat.key === catKey && x.row.name === name);
    if (hit) return hit;
  }
  return findBrand(name, catKey)[0];
}
const receiptURL = (item, seen = -1) =>
  `${location.origin}${location.pathname}?brand=${encodeURIComponent(item.row.name)}&cat=${encodeURIComponent(item.cat.key)}${seen >= 0 ? '&seen=' + seen : ''}`;
function suggestBrands(q) {
  if (!q?.trim() || !normalizeName(q)) return [];
  const seen = new Set();
  return ALL.map(x => ({ x, score: brandScore(x.row.name, q) }))
    .filter(({ x, score }) => score > 0 && !seen.has(x.row.name) && seen.add(x.row.name))
    .sort((a, b) => b.score - a.score || b.x.m.totalM - a.x.m.totalM)
    .slice(0, 5).map(({ x }) => x);
}

// 복사·공유용 영수증 텍스트. 화면 영수증과 같은 결론을, 메신저에 붙여넣어도
// 한눈에 읽히는 순서(결론 → 근거 숫자 → 대안 → 남은 체크 → 출처·주소)로 줄인다.
function receiptText(item, { includeUrl = true } = {}) {
  const m = item.m, w = DATA.window;
  const altInfo = alternativesFor(item), guide = decisionGuide(item, altInfo);
  const alt = altInfo.alts[0];
  const tasks = decisionTasks(item, altInfo);
  const done = new Set(decisionChecks(item));
  const remaining = tasks.filter(t => !done.has(t.key));
  const compareURL = alt ? `${location.origin}${location.pathname}?a=${encodeURIComponent(item.row.name)}&acat=${encodeURIComponent(item.cat.key)}&b=${encodeURIComponent(alt.row.name)}&bcat=${encodeURIComponent(alt.cat.key)}` : null;
  const flagged = state => guide.signals.filter(x => x.state === state).map(x => x.label);
  const signalNote = [
    flagged('warn').length ? `주의: ${flagged('warn').join(', ')}` : '',
    flagged('fail').length ? `위험: ${flagged('fail').join(', ')}` : '',
  ].filter(Boolean).join(' · ');
  const adjNote = item.adjGap > 0 ? `공식 ${item.row.rank}위보다 ${item.adjGap}계단 아래 (언급 총량으로 올라온 순위에 가깝습니다)`
    : item.adjGap < 0 ? `공식 ${item.row.rank}위보다 ${-item.adjGap}계단 위 (고른 합의가 순위보다 강합니다)`
    : `공식 ${item.row.rank}위와 같습니다`;
  return [
    `[구매 전 검증 영수증] ${item.row.name}`,
    `${item.cat.name} ${item.row.rank}위 · 측정 ${w.from_week} ~ ${w.to_week}`,
    '',
    `${guide.question} → ${guide.label}`,
    `다음 행동: ${guide.next}`,
    `추천 유효기간: ${guide.expiry}`,
    '',
    `판정: ${verdictSentence(item)}`,
    `신호 6개: 통과 ${guide.passes} · 주의 ${guide.warns} · 위험 ${guide.fails}${signalNote ? ` (${signalNote})` : ''}`,
    `합의도 ${m.consensus} · 편향도 ${m.bias} · 지지 AI ${m.support}/6 · 버팀 점수 ${m.robustScore} · 무너짐 지수 ${m.fragility}`,
    `독립 목소리: 가족 지지 ${m.familySupport}/4 · 가족 합의도 ${m.familyConsensus} · 실효 AI 수 ${m.effectiveAIs.toFixed(1)}곳`,
    `합의 보정 순위 ${item.adjRank}위 — ${adjNote}`,
    ...(alt ? ['',
      `${altInfo.stronger ? '더 버티는 대안' : '같이 볼 대안'}: ${alt.row.name} (${alt.cat.name} ${alt.row.rank}위, 버팀 ${alt.m.robustScore} · 이 브랜드 ${m.robustScore})`,
      `1:1 비교: ${compareURL}`] : []),
    '',
    remaining.length
      ? `${guide.buy ? '결제 전' : '결정 전'} 체크 ${tasks.length - remaining.length}/${tasks.length} 완료 — 남은 것:\n${remaining.map(t => `☐ ${t.label}`).join('\n')}`
      : `☑ ${checkProgressText(tasks.length, tasks.length, guide.level)}`,
    '',
    `AI별 언급률: ${MODELS.map((model, i) => `${model.name} ${pct(m.rates[i])}`).join(' / ')}`,
    '합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI들이 같은 말을 하는지만 잽니다.',
    '출처: GenRank.com 데이터 · AI 추천 편향 계기판',
    ...(includeUrl ? [receiptURL(item)] : []),
  ].join('\n');
}
const compareURLFor = (a, b) =>
  `${location.origin}${location.pathname}?a=${encodeURIComponent(a.row.name)}&acat=${encodeURIComponent(a.cat.key)}&b=${encodeURIComponent(b.row.name)}&bcat=${encodeURIComponent(b.cat.key)}`;
function compareText(a, b, { includeUrl = true } = {}) {
  const guideA = decisionGuide(a), guideB = decisionGuide(b);
  const winner = a.m.robustScore === b.m.robustScore ? null : (a.m.robustScore > b.m.robustScore ? a : b);
  const conclusion = a.m.support <= 2 && b.m.support <= 2
    ? '둘 다 지지 AI가 2곳 이하입니다. 억지로 고르기보다 다른 후보를 보거나 다음 주 측정을 기다리세요.'
    : winner ? `${winner.row.name} 쪽이 여섯 AI 사이에서 더 고르게 지지받습니다 (버팀 ${winner.m.robustScore} vs ${winner === a ? b.m.robustScore : a.m.robustScore}). 그래도 품질 보증은 아닙니다.`
    : '두 브랜드의 지지 양상이 비슷합니다. 가격·용도 같은 AI 밖 조건으로 정하세요.';
  return [
    `[두 브랜드 비교 영수증] ${a.row.name} vs ${b.row.name}`,
    `${a.row.name}: ${a.cat.name} ${a.row.rank}위 · ${verdict(a.m)[0]} / ${b.row.name}: ${b.cat.name} ${b.row.rank}위 · ${verdict(b.m)[0]}`,
    `측정 ${DATA.window.from_week} ~ ${DATA.window.to_week}`,
    '',
    `결론: ${conclusion}`,
    `행동 가이드: ${a.row.name} — ${guideA.label} / ${b.row.name} — ${guideB.label}`,
    `추천 유효기간: ${a.row.name} — ${guideA.expiryShort} / ${b.row.name} — ${guideB.expiryShort}`,
    '',
    `합의도 ${a.m.consensus} vs ${b.m.consensus} · 지지 AI ${a.m.support}/6 vs ${b.m.support}/6 · 버팀 점수 ${a.m.robustScore} vs ${b.m.robustScore}`,
    `편향도 ${a.m.bias} vs ${b.m.bias} (낮을수록 고름) · 무너짐 지수 ${a.m.fragility} vs ${b.m.fragility} (낮을수록 버팀)`,
    `평균 언급률 ${pct(a.m.mean)} vs ${pct(b.m.mean)} · 독립 가족 지지 ${a.m.familySupport}/4 vs ${b.m.familySupport}/4`,
    '',
    'AI별 언급률 (앞이 ' + a.row.name + ', 뒤가 ' + b.row.name + '):',
    ...MODELS.map((model, i) => `${model.name}: ${pct(a.m.rates[i])} vs ${pct(b.m.rates[i])}`),
    '',
    '합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI들이 같은 말을 하는지만 잽니다.',
    '출처: GenRank.com 데이터 · AI 추천 편향 계기판',
    ...(includeUrl ? [compareURLFor(a, b)] : []),
  ].join('\n');
}

// 복사 피드백은 무엇을 복사했는지까지 알린다. 실패 안내도 종류에 맞춘다
// (텍스트 복사가 실패했는데 "주소창에서 복사"하라고 하면 안 된다).
async function copyText(text, btn, label = '내용', failHint = '다시 눌러 주세요') {
  let ok = false;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
    await navigator.clipboard.writeText(text); ok = true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.readOnly = true;
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
    document.body.appendChild(ta); ta.select();
    try { ta.setSelectionRange(0, text.length); } catch {}
    try { ok = document.execCommand('copy'); } catch {} ta.remove();
    btn?.focus?.();
  }
  if (btn) {
    // 연달아 눌러도 "복사됨 ✓"가 원래 문구로 굳지 않게 처음 문구만 기억한다.
    btn._copyOrig ??= btn.textContent;
    clearTimeout(btn._copyTimer);
    btn.textContent = ok ? '복사됨 ✓' : `복사 실패 — ${failHint}`;
    btn._copyTimer = setTimeout(() => { btn.textContent = btn._copyOrig; delete btn._copyOrig; }, 2200);
  }
  const last = label.charCodeAt(label.length - 1) - 0xac00;
  const obj = last >= 0 && last < 11172 && last % 28 ? '을' : '를';
  announce(ok ? `${label}${obj} 복사했습니다.` : `${label} 복사에 실패했습니다. ${failHint}.`);
  return ok;
}

// ---- 영수증 공유 이미지 (PNG 1080×1350, 4:5) ----
// 화면 캡처 대신 핵심만 다시 그린다: 결론·숫자·AI별 막대가 이미지 한 장에
// 들어가고, 긴 브랜드 이름도 줄바꿈·축소로 잘리지 않게 한다.
const IMG_FONT = '"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",system-ui,sans-serif';
const IMG_MONO = 'ui-monospace,Menlo,Consolas,monospace';
const CLS_COLOR = { 'b-red': '#b3372a', 'b-amber': '#c47b12', 'b-green': '#2e7d4f' };
// 폭에 맞춰 글자 단위로 접는다(한국어는 띄어쓰기만으로는 안 접힌다).
// maxLines를 넘으면 마지막 줄 끝을 …로 줄여 넘친 내용이 잘린 줄 모르게 하지 않는다.
function wrapLines(ctx, text, maxWidth, maxLines = 99) {
  const lines = [];
  let line = '';
  const push = () => { if (line) lines.push(line); line = ''; };
  for (const para of String(text).split('\n')) {
    // 띄어쓰기가 있으면 단어 단위로 접어 영문 이름이 단어 중간에서 끊기지 않게 하고,
    // 한 단어가 폭보다 길 때만 그 단어를 글자 단위로 나눈다.
    for (const word of para.split(/(?<=\s)/)) {
      if (!word) continue;
      if (ctx.measureText(word.trim()).width > maxWidth) {
        push();
        let chunk = '';
        for (const ch of word.trim()) {
          if (chunk && ctx.measureText(chunk + ch).width > maxWidth) { lines.push(chunk); chunk = ch; }
          else chunk += ch;
        }
        line = chunk;
      } else if (line && ctx.measureText(line + word).width > maxWidth) {
        push(); line = word.trimStart();
      } else line += word;
    }
    push();
  }
  if (!lines.length) lines.push('');
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
  kept[maxLines - 1] = last.trimEnd() + '…';
  return kept;
}
function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
const fileSlug = name => String(name).replace(/[\\/:*?"<>|]/g, '-').trim() || 'brand';

function receiptImageCanvas(item) {
  const m = item.m, w = DATA.window;
  const altInfo = alternativesFor(item), guide = decisionGuide(item, altInfo);
  const alt = altInfo.alts[0];
  const [vText, vCls] = verdict(m);
  const W = 1080, H = 1350, M = 84, CW = W - M * 2; // 좌우 여백·본문 폭
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const ink = '#1c1a15', muted = '#6b6455', line = '#ddd3bd';
  ctx.fillStyle = '#f7f3ea'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#e3d9c3'; ctx.fillRect(52, 52, W - 72, H - 72); // 화면 영수증의 그림자
  ctx.fillStyle = '#fffdf6'; ctx.fillRect(36, 36, W - 72, H - 72);
  ctx.strokeStyle = ink; ctx.lineWidth = 4; ctx.strokeRect(36, 36, W - 72, H - 72);
  ctx.textBaseline = 'alphabetic';

  let y = 112;
  ctx.fillStyle = muted; ctx.font = `700 25px ${IMG_MONO}`;
  try { ctx.letterSpacing = '3px'; } catch {}
  ctx.fillText('구매 전 검증 영수증', M, y);
  const period = `${w.from_week} ~ ${w.to_week}`;
  ctx.fillText(period, W - M - ctx.measureText(period).width, y);
  try { ctx.letterSpacing = '0px'; } catch {}
  y += 26;
  ctx.strokeStyle = line; ctx.lineWidth = 2; ctx.setLineDash([8, 7]);
  ctx.beginPath(); ctx.moveTo(M, y); ctx.lineTo(W - M, y); ctx.stroke(); ctx.setLineDash([]);

  // 브랜드 이름: 두 줄까지 접고, 그래도 넘치면 글자를 줄인다.
  let nameSize = 62, nameLines = [];
  for (; nameSize >= 40; nameSize -= 4) {
    ctx.font = `800 ${nameSize}px ${IMG_FONT}`;
    nameLines = wrapLines(ctx, item.row.name, CW, 99);
    if (nameLines.length <= 2) break;
  }
  ctx.font = `800 ${nameSize}px ${IMG_FONT}`;
  nameLines = wrapLines(ctx, item.row.name, CW, 2);
  ctx.fillStyle = ink;
  for (const l of nameLines) { y += nameSize * 1.18; ctx.fillText(l, M, y); }
  y += 32;
  ctx.fillStyle = muted; ctx.font = `500 29px ${IMG_FONT}`;
  ctx.fillText(wrapLines(ctx, `${item.cat.rootName} · ${item.cat.name} ${item.row.rank}위`, CW, 1)[0], M, y);

  // 판정 한 문장 (왼쪽 색 막대 = 판정 색)
  y += 22;
  ctx.font = `700 31px ${IMG_FONT}`;
  const verdictLines = wrapLines(ctx, `${vText} — ${verdictSentence(item).replace(/^[^—]+— /, '')}`, CW - 36, 2);
  ctx.fillStyle = CLS_COLOR[vCls] || ink;
  ctx.fillRect(M, y, 8, verdictLines.length * 42);
  ctx.fillStyle = ink;
  verdictLines.forEach((l, i) => ctx.fillText(l, M + 28, y + 36 + i * 42));
  y += verdictLines.length * 42;

  // 행동 가이드 상자: 다음 행동과 추천 유효기간 스탬프를 함께 넣어,
  // 이미지만 공유돼도 "언제까지 믿을 추천인가"가 남게 한다.
  y += 18;
  ctx.font = `500 27px ${IMG_FONT}`;
  const nextLines = wrapLines(ctx, guide.next, CW - 56, 3);
  const expiryLines = wrapLines(ctx, `추천 유효기간: ${guide.expiryShort}`, CW - 56, 1);
  const boxH = 70 + nextLines.length * 37 + expiryLines.length * 40 + 16;
  ctx.fillStyle = '#f1ead9'; roundRectPath(ctx, M, y, CW, boxH, 14); ctx.fill();
  ctx.fillStyle = CLS_COLOR[guide.cls] || ink; ctx.font = `800 37px ${IMG_FONT}`;
  ctx.fillText(`${guide.question} → ${guide.label}`, M + 28, y + 54);
  ctx.fillStyle = ink; ctx.font = `500 27px ${IMG_FONT}`;
  nextLines.forEach((l, i) => ctx.fillText(l, M + 28, y + 102 + i * 37));
  ctx.font = `700 27px ${IMG_FONT}`;
  expiryLines.forEach((l, i) => ctx.fillText(l, M + 28, y + 102 + nextLines.length * 37 + 40 + i * 40));
  y += boxH;

  // 핵심 숫자 4칸
  y += 20;
  const cells = [['합의도', m.consensus], ['편향도', m.bias], ['지지 AI', `${m.support}/6`], ['버팀 점수', m.robustScore]];
  const cellW = CW / cells.length;
  cells.forEach(([lab, val], i) => {
    const cx = M + cellW * i + cellW / 2;
    ctx.fillStyle = ink; ctx.font = `700 56px ${IMG_MONO}`; ctx.textAlign = 'center';
    ctx.fillText(String(val), cx, y + 56);
    ctx.fillStyle = muted; ctx.font = `500 25px ${IMG_FONT}`;
    ctx.fillText(lab, cx, y + 96);
    if (i) { ctx.strokeStyle = line; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(M + cellW * i, y + 8); ctx.lineTo(M + cellW * i, y + 92); ctx.stroke(); }
  });
  ctx.textAlign = 'left';
  y += 102;
  ctx.fillStyle = muted; ctx.font = `500 26px ${IMG_FONT}`;
  const flagged = guide.signals.filter(x => x.state !== 'pass').map(x => x.label).join(', ');
  const subLines = wrapLines(ctx,
    `무너짐 지수 ${m.fragility} · 가족 지지 ${m.familySupport}/4 · 실효 AI 수 ${m.effectiveAIs.toFixed(1)}곳 · 신호 통과 ${guide.passes} · 주의 ${guide.warns} · 위험 ${guide.fails}${flagged ? ` (${flagged})` : ''}`,
    CW, 2);
  subLines.forEach((l, i) => ctx.fillText(l, M, y + i * 32));
  y += (subLines.length - 1) * 32 + 8;

  // AI별 언급률 막대 (화면과 같은 색 규칙: 혼자 미는 AI는 빨강, 합의는 초록)
  const solo = m.topShare >= 0.5;
  MODELS.forEach((model, i) => {
    y += 37;
    ctx.fillStyle = muted; ctx.font = `500 25px ${IMG_FONT}`;
    ctx.fillText(wrapLines(ctx, model.name, 288, 1)[0], M, y);
    const bx = M + 306, bw = CW - 306 - 150;
    ctx.fillStyle = '#eee5d2'; ctx.fillRect(bx, y - 20, bw, 20);
    ctx.fillStyle = solo && i === m.topIdx ? '#b3372a' : solo ? ink : '#2e7d4f';
    ctx.fillRect(bx, y - 20, Math.max(3, bw * Math.min(1, m.rates[i])), 20);
    ctx.fillStyle = ink; ctx.font = `700 25px ${IMG_MONO}`;
    const v = `${m.mentions[i]}/${m.cellTrials[i]} · ${pct(m.rates[i])}`;
    ctx.fillText(v, W - M - ctx.measureText(v).width, y);
  });

  if (alt) {
    y += 42;
    ctx.fillStyle = ink; ctx.font = `600 28px ${IMG_FONT}`;
    const altLines = wrapLines(ctx,
      `${altInfo.stronger ? '더 버티는 대안' : '같이 볼 대안'}: ${alt.row.name} (${alt.cat.name} ${alt.row.rank}위, 버팀 ${alt.m.robustScore} · 이 브랜드 ${m.robustScore})`,
      CW, 2);
    altLines.forEach((l, i) => ctx.fillText(l, M, y + i * 38));
    y += (altLines.length - 1) * 38;
  }

  // 바닥글은 아래에 고정해 이름 길이에 따라 흔들리지 않게 한다.
  const footY = H - 204;
  ctx.strokeStyle = line; ctx.lineWidth = 2; ctx.setLineDash([8, 7]);
  ctx.beginPath(); ctx.moveTo(M, footY); ctx.lineTo(W - M, footY); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = muted; ctx.font = `500 25px ${IMG_FONT}`;
  wrapLines(ctx, '합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI들이 같은 말을 하는지만 잽니다.', CW, 2)
    .forEach((l, i) => ctx.fillText(l, M, footY + 44 + i * 36));
  ctx.font = `500 24px ${IMG_MONO}`;
  const src = `${location.host}${location.pathname} · 출처 GenRank.com`;
  ctx.fillText(wrapLines(ctx, src, CW, 1)[0], M, footY + 126);
  return canvas;
}

async function saveReceiptImage(item, btn) {
  const orig = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = '이미지 만드는 중…'; }
  try {
    await document.fonts?.ready;
    const canvas = receiptImageCanvas(item);
    const blob = await new Promise(res => canvas.toBlob ? canvas.toBlob(res, 'image/png') : res(null));
    const a = document.createElement('a');
    a.href = blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png');
    a.download = `genrank-receipt-${fileSlug(item.row.name)}.png`;
    document.body.appendChild(a); a.click(); a.remove();
    if (blob) setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    if (btn) btn.textContent = '이미지 저장됨 ✓';
    announce(`${item.row.name} 영수증 이미지를 PNG로 저장했습니다.`);
  } catch {
    if (btn) btn.textContent = '이미지 저장 실패 — 인쇄로 저장해 주세요';
    announce('영수증 이미지 저장에 실패했습니다. 인쇄 버튼으로 저장해 주세요.');
  } finally {
    if (btn) setTimeout(() => { btn.disabled = false; btn.textContent = orig; }, 2200);
  }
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
// 보관 항목은 {name, cat}. 옛 형식(문자열 이름만)도 읽되, 카테고리 미상으로 취급한다.
function watchlist() {
  const list = storageGet(WATCH_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.map(x => typeof x === 'string' ? { name: x, cat: null }
    : (x && typeof x.name === 'string' ? { name: x.name, cat: typeof x.cat === 'string' ? x.cat : null, snap: (x.snap && typeof x.snap === 'object') ? x.snap : null } : null))
    .filter(Boolean).slice(0, 100)
    // 옛 형식은 예전 동작(언급 최다 카테고리)으로 해석해, 다른 카테고리 영수증까지 "보관 중"이 되지 않게 한다.
    .map(x => x.cat || !ALL.length ? x : { ...x, cat: findBrand(x.name)[0]?.cat.key || null });
}

// 보관함 내보내기·가져오기: localStorage에만 있는 보관함을 JSON 파일로
// 옮긴다. 가져온 파일은 신뢰하지 않으므로 이름·카테고리·스냅샷 숫자를
// 검증해 통과한 항목만, 최대 100개까지 받는다.
function watchExportJSON(list, windowTo) {
  return JSON.stringify({ app: 'genrank-bias-meter-watchlist', version: 1,
    exportedWindow: windowTo || null,
    items: (list || []).map(x => ({ name: x.name, cat: x.cat || null, snap: x.snap || null })) }, null, 2);
}
function parseWatchImport(text) {
  let data; try { data = JSON.parse(text); } catch { return null; }
  const items = Array.isArray(data) ? data : data?.items;
  if (!Array.isArray(items)) return null;
  const clean = [];
  for (const x of items) {
    if (!x || typeof x.name !== 'string' || !x.name.trim() || x.name.length > 100) continue;
    const cat = typeof x.cat === 'string' && /^[a-z0-9-]+$/.test(x.cat) ? x.cat : null;
    let snap = null;
    if (x.snap && typeof x.snap === 'object'
      && Number.isFinite(x.snap.consensus) && Number.isFinite(x.snap.rank))
      snap = { consensus: x.snap.consensus, rank: x.snap.rank,
        verdict: typeof x.snap.verdict === 'string' ? x.snap.verdict.slice(0, 40) : '',
        window: typeof x.snap.window === 'string' ? x.snap.window.slice(0, 20) : '' };
    clean.push({ name: x.name.trim(), cat, snap });
    if (clean.length >= 100) break;
  }
  return clean;
}
function mergeWatchImport(existing, imported) {
  const out = [...existing];
  for (const x of imported || [])
    if (!out.some(y => y.name === x.name && (y.cat || null) === (x.cat || null))) out.push(x);
  return out.slice(0, 100);
}
const sameWatch = (entry, name, catKey) => entry.name === name && (!entry.cat || !catKey || entry.cat === catKey);
function isSaved(name, catKey) { return watchlist().some(x => sameWatch(x, name, catKey)); }
function toggleSave(name, catKey) {
  const list = watchlist();
  const exists = list.some(x => sameWatch(x, name, catKey));
  if (!exists && list.length >= 100) { announce('보관함이 가득 찼습니다. 먼저 몇 개를 빼 주세요.'); return false; }
  const item = !exists && DATA ? findExact(name, catKey) : null;
  const snap = item ? { consensus: item.m.consensus, rank: item.row.rank, verdict: verdict(item.m)[0], window: DATA.window.to_week } : null;
  const next = exists ? list.filter(x => !sameWatch(x, name, catKey)) : [...list, { name, cat: catKey || null, snap }];
  storageSet(WATCH_KEY, next);
  renderWatchlist();
  // 영수증 쪽 저장 버튼 문구도 함께 맞춘다(보관함에서 뺐는데 "있음"으로 남는 것 방지).
  document.querySelectorAll('[data-share="save"]').forEach(b => {
    if (b.closest('#watchList')) return;
    if (b.dataset.brand === name && (!b.dataset.cat || !catKey || b.dataset.cat === catKey))
      b.textContent = !exists ? '보관함에 있음 ✓' : '검사 보관함에 저장';
  });
  return !exists;
}
function renderWatchlist() {
  const box = $('#watchList'); if (!box || !DATA) return;
  const list = watchlist();
  if (!list.length) {
    box.innerHTML = '<p class="empty">아직 저장한 브랜드가 없습니다. 브랜드를 검사하고 "검사 보관함에 저장"을 누르면, 다음 주 측정이 나올 때 여기서 합의도와 순위 변동을 다시 확인할 수 있습니다.</p>';
    return;
  }
  box.innerHTML = list.map(entry => {
    const item = findExact(entry.name, entry.cat);
    if (!item) return `<article class="solo"><div class="name">${esc(entry.name)}</div><div class="cat">이번 측정 상위 브랜드에서 못 찾음</div>
      <div class="receipt-actions"><button type="button" class="share-btn" data-share="save" data-brand="${esc(entry.name)}" data-cat="${esc(entry.cat || '')}">보관함에서 빼기</button></div></article>`;
    const m = item.m, guide = decisionGuide(item);
    const tasks = decisionTasks(item), checked = decisionChecks(item).filter(k => tasks.some(t => t.key === k)).length;
    return `<article class="solo"><div class="name">${esc(item.row.name)}</div>
      <div class="cat">${esc(item.cat.name)} ${item.row.rank}위${item.row.prevRank != null ? ` (지난주 ${item.row.prevRank}위)` : ' (신규 진입)'}</div>
      ${entry.snap && Number.isFinite(entry.snap.consensus) ? `<div class="verdict">저장 시점(${esc(entry.snap.window || '')}) 합의도 ${entry.snap.consensus} · ${entry.snap.rank}위 · ${esc(entry.snap.verdict || '')} → 지금 합의도 ${m.consensus} (${m.consensus - entry.snap.consensus >= 0 ? '+' : ''}${m.consensus - entry.snap.consensus}) · ${item.row.rank}위${entry.snap.verdict && entry.snap.verdict !== verdict(m)[0] ? ` · 판정 변경: ${esc(entry.snap.verdict)} → ${verdict(m)[0]}` : ''}</div>` : ''}
      <div class="verdict"><span class="badge ${guide.cls}">${guide.question} ${guide.label}</span>
      <span class="badge ${verdict(m)[1]}">${verdict(m)[0]}</span> 합의도 ${m.consensus} · 편향도 ${m.bias} · 체크 ${checked}/${tasks.length}</div>
      ${expiryStampHTML([item])}
      <div class="receipt-actions">
        <button type="button" class="share-btn" data-share="recheck" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}">다시 검사</button>
        <button type="button" class="share-btn" data-share="save" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}">보관함에서 빼기</button>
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

// ---- 구매 결정 흐름: 분석을 "그래서 사도 되나, 다음에 뭘 하나"로 번역한다 ----
// 제품·서비스·소프트웨어·디지털 자산은 구매, 나머지는 선택으로 묻는다.
const BUY_ROOTS = new Set(['products', 'services', 'software', 'digital-assets']);
// 대안: 버팀 점수가 더 높은 후보가 있으면 그쪽을, 없으면(카테고리 1등이어도
// 비교 상대는 필요하므로) 바로 아래 후보를 "같이 볼 대안"으로 낸다.
function alternativesFor(item) {
  const peers = ALL.filter(x => x.cat.key === item.cat.key && x.row.name !== item.row.name)
    .sort((a, b) => b.m.robustScore - a.m.robustScore || b.m.mean - a.m.mean);
  const stronger = peers.filter(x => x.m.robustScore > item.m.robustScore);
  return stronger.length ? { alts: stronger.slice(0, 3), stronger: true }
    : { alts: peers.slice(0, 3), stronger: false };
}
const waParticle = name => { const ch = [...String(name)].filter(c => /[0-9A-Za-z\uac00-\ud7a3]/.test(c)).at(-1);
  const code = ch ? ch.charCodeAt(0) - 0xac00 : -1;
  return code >= 0 && code < 11172 ? (code % 28 ? '과' : '와') : '와(과)'; };
// 신호 6개를 통과/주의/위험으로 나눠 보여주고, 그 조합으로 행동 4단계 중 하나를 고른다.
// 새 점수를 만들지 않는다: 어떤 신호가 걸렸는지가 그대로 이유가 된다.
function decisionGuide(item, altInfo = alternativesFor(item), seenIdx = -1) {
  const m = item.m, buy = BUY_ROOTS.has(item.cat.root);
  const alt = altInfo.alts[0];
  const grade = evidenceGrade(item)[0];
  const sc = sourceConcentration(item.cat);
  const signals = [
    { label: '지지 AI', state: m.support >= 5 ? 'pass' : m.support >= 3 ? 'warn' : 'fail',
      detail: `여섯 중 ${m.support}곳이 10% 이상 언급합니다` },
    { label: '독립 목소리', state: m.familySupport >= 3 ? 'pass' : m.familySupport === 2 ? 'warn' : 'fail',
      detail: `제공자 가족 ${m.familySupport}/4곳 지지 · 실효 AI 수 ${m.effectiveAIs.toFixed(1)}곳` },
    { label: '한 AI 의존', state: (m.fragility >= 30 || m.topShare >= 0.5) ? 'fail' : m.fragility >= 15 ? 'warn' : 'pass',
      detail: `무너짐 지수 ${m.fragility} · 가장 많이 민 ${MODELS[m.topIdx].name} 비중 ${pct(m.topShare)}` },
    { label: '증거량', state: grade === '낮음' ? 'warn' : 'pass',
      detail: `증거 등급 ${grade} · 답변 ${m.trials.toLocaleString('ko-KR')}회 · 질문 ${item.cat.questions}개` },
    { label: '출처 집중', state: sc && sc.share >= 0.5 ? 'warn' : 'pass',
      detail: sc ? `상위 출처 중 ${sc.top.domain}가 ${pct(sc.share)}` : '인용 출처 정보 없음' },
    { label: '더 버티는 대안', state: altInfo.stronger && alt && alt.m.robustScore - m.robustScore >= 8 ? 'warn' : 'pass',
      detail: altInfo.stronger && alt ? `${alt.row.name} 버팀 ${alt.m.robustScore} (이 브랜드 ${m.robustScore})`
        : '같은 카테고리에서 크게 앞서는 대안은 없습니다' },
  ];
  const passes = signals.filter(s => s.state === 'pass').length;
  const warns = signals.filter(s => s.state === 'warn').length;
  const fails = signals.filter(s => s.state === 'fail').length;
  let level, label, cls, next;
  if (m.support <= 1 || (m.topShare >= 0.5 && m.support <= 2) || fails >= 2) {
    level = 'hold'; label = '지금은 보류하세요'; cls = 'b-red';
    next = `${buy ? '결제를' : '선택을'} 미루세요. ${alt ? `${alt.row.name} 같은 대안과 비교하거나, ` : ''}보관함에 저장해 다음 주 측정에서 지지가 늘었는지 다시 보는 쪽이 안전합니다.`;
  } else if (m.support >= 5 && m.familySupport >= 3 && m.fragility < 25 && m.robustScore >= 65 && fails === 0) {
    level = 'go'; label = '후보로 올려도 됩니다'; cls = 'b-green';
    next = 'AI 합의 쪽에서는 걸림이 적습니다. 남은 건 AI가 모르는 것뿐입니다 — 아래 체크리스트에서 가격·후기·조건만 확인하고 정하세요.';
  } else if (m.support >= 4 && m.familySupport >= 2 && m.fragility < 30) {
    level = 'compare'; label = '대안과 비교한 뒤 정하세요'; cls = 'b-amber';
    next = alt ? `바로 정하지 말고 ${alt.row.name}(버팀 ${alt.m.robustScore}, 이 브랜드 ${m.robustScore})${waParticle(alt.row.name)} 1:1로 비교한 뒤, 가격·용도가 맞는 쪽을 고르세요.`
      : '바로 정하지 말고 다른 후보 하나와 나란히 비교한 뒤 정하세요.';
  } else {
    level = 'check'; label = '한 번 더 확인하고 정하세요'; cls = 'b-amber';
    const otherSupport = seenIdx >= 0 ? m.rates.filter((r, j) => j !== seenIdx && r >= 0.10).length : null;
    next = seenIdx >= 0
      ? `${MODELS[seenIdx].name}에서 본 추천이라면, 그 AI를 뺀 나머지 지지 ${otherSupport}/5곳부터 보세요. 다른 AI 답변 2곳${alt ? `과 ${alt.row.name} 비교` : ''}까지 확인하고 정하세요.`
      : `가장 많이 민 ${MODELS[m.topIdx].name} 말고 다른 AI 답변 2곳을 확인하고${alt ? `, ${alt.row.name}${waParticle(alt.row.name)} 비교한 뒤` : ''} 정하세요.`;
  }
  // 추천 유효기간: 판정을 "언제까지 믿을 수 있나"로 번역한 스탬프.
  // 화면 영수증·공유 텍스트·공유 이미지·비교 영수증이 모두 이 한 원본을
  // 쓰게 해, 영수증이 화면을 떠나도 차별점(다음 행동+유효기간)이 남는다.
  // 브랜드 착지 페이지(scripts/build.mjs)도 같은 문구를 찍고 verify가 대조한다.
  const expiryShort = level === 'go' ? '다음 주 측정까지'
    : level === 'hold' ? '이미 만료에 가까움' : '다음 측정 전까지만';
  const expiry = level === 'go'
    ? '다음 주 측정까지 — 지지 5곳 이상이라 한 주 뒤에도 남아 있을 가능성이 큽니다. 보관함에 넣고 새 측정에서 다시 찍으세요.'
    : level === 'hold'
      ? '이미 만료에 가깝습니다 — 지지가 약해 다음 측정에서 사라질 수 있는 추천입니다. 지금 결제 근거로 쓰지 마세요.'
      : '다음 측정 전까지만 — 판정이 경계에 있어 한 주 뒤 순위가 흔들릴 수 있습니다. 급하지 않다면 보관함에서 재검사하세요.';
  return { level, label, cls, next, signals, passes, warns, fails, buy, expiry, expiryShort,
    question: buy ? '사도 되나?' : '선택해도 되나?' };
}
// 유효기간 스탬프 한 줄: 비교·붙여넣기·보관함이 영수증과 같은 문구를 쓰게 한다.
function expiryStampHTML(items) {
  return `<p class="expiry-stamp"><strong>추천 유효기간:</strong> ${items.map(x =>
    `${esc(x.row.name)} — ${decisionGuide(x).expiryShort}`).join(' · ')}</p>`;
}
function expiryCounts(items) {
  const c = { hold: 0, mid: 0, go: 0 };
  for (const x of items) { const l = decisionGuide(x).level; c[l === 'go' ? 'go' : l === 'hold' ? 'hold' : 'mid']++; }
  return c;
}
function decisionGuideHTML(item, altInfo, guide) {
  const alt = altInfo.alts[0];
  const stateBadge = { pass: ['통과', 'b-green'], warn: ['주의', 'b-amber'], fail: ['위험', 'b-red'] };
  return `<div class="counterfactual decision-guide">
    <strong>${guide.question} 행동 가이드</strong>
    <span class="badge ${guide.cls}">${guide.label}</span>
    <span class="evidence">신호 통과 ${guide.passes} · 주의 ${guide.warns} · 위험 ${guide.fails} — 아래 분석을 사기 전에 할 행동으로 줄인 것입니다.</span>
    <p style="margin:8px 0"><strong>다음 행동:</strong> ${esc(guide.next)}</p>
    <p class="expiry-stamp"><strong>추천 유효기간:</strong> ${esc(guide.expiry)}</p>
    <div>${guide.signals.map(s => `<div><span class="badge ${stateBadge[s.state][1]}">${stateBadge[s.state][0]}</span> <strong>${s.label}</strong> — ${esc(s.detail)}</div>`).join('')}</div>
    <div class="receipt-actions">
      ${alt ? `<button type="button" class="share-btn" data-share="vs-alt" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}" data-alt="${esc(alt.row.name)}" data-alt-cat="${esc(alt.cat.key)}">대안 ${esc(alt.row.name)}${waParticle(alt.row.name)} 1:1 비교</button>` : ''}
      <button type="button" class="share-btn" data-share="goto-check">${guide.buy ? '결제 전' : '결정 전'} 체크리스트로 ↓</button>
    </div>
  </div>`;
}
// AI 합의로 알 수 없는 것(가격·후기·조건)은 사용자가 직접 체크한다.
// 체크 상태는 브랜드별로 저장돼, 보관함에서 다시 열어도 이어서 확인할 수 있다.
const DECISION_KEY = 'bias-meter-decision-checks';
function decisionTasks(item, altInfo = alternativesFor(item), seenIdx = -1) {
  const alt = altInfo.alts[0], root = item.cat.root;
  const terms = root === 'products' ? '반품·교환·A/S 조건을 확인했다'
    : root === 'software' || root === 'services' ? '해지·환불·자동결제 조건을 확인했다'
    : root === 'digital-assets' ? '수수료·출금 조건과 손실 가능성을 확인했다'
    : '취소·변경 조건을 확인했다';
  return [
    { key: 'alt', label: alt ? `대안 ${alt.row.name}${waParticle(alt.row.name)} 가격·조건을 나란히 비교했다` : '다른 후보 1개와 가격·조건을 비교했다' },
    { key: 'review', label: '광고 아닌 실사용 후기·경험담을 2개 이상 봤다' },
    { key: 'price', label: BUY_ROOTS.has(root) ? '총가격(배송·구독·추가비용 포함)이 예산 안이다' : '비용·시간이 예산과 일정 안이다' },
    { key: 'terms', label: terms },
    { key: 'cross', label: seenIdx >= 0 ? `${MODELS[seenIdx].name} 말고 다른 AI 답변도 확인했다` : '한 AI 답변만 보지 않고 다른 AI 의견도 확인했다' },
  ];
}
function decisionChecks(item) {
  const all = storageGet(DECISION_KEY, {});
  const list = all && typeof all === 'object' && !Array.isArray(all) ? all[`${item.row.name}|${item.cat.key}`] : null;
  return Array.isArray(list) ? list.filter(k => typeof k === 'string') : [];
}
function saveDecisionCheck(item, key, checked) {
  const stored = storageGet(DECISION_KEY, {});
  const all = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const id = `${item.row.name}|${item.cat.key}`;
  const next = checked ? [...new Set([...decisionChecks(item), key])]
    : decisionChecks(item).filter(k => k !== key);
  delete all[id];
  if (next.length) all[id] = next;
  for (const old of Object.keys(all).slice(0, Math.max(0, Object.keys(all).length - 100))) delete all[old];
  storageSet(DECISION_KEY, all);
  return next;
}
function checkProgressText(done, total, level) {
  if (done < total) return `${total}개 중 ${done}개 확인 — 남은 ${total - done}개를 마저 확인하세요.`;
  if (level === 'hold') return '체크는 다 했지만 AI 지지는 여전히 약합니다. 그래도 고른다면 그 이유를 메모해 두세요.';
  if (level === 'go') return '체크 완료 — AI 합의와 직접 확인이 모두 갖춰졌습니다. 이제 정해도 됩니다.';
  return '체크 완료 — 대안 비교까지 마쳤다면 이제 정해도 됩니다.';
}
function decisionChecklistHTML(item, altInfo, guide, seenIdx) {
  const tasks = decisionTasks(item, altInfo, seenIdx);
  const done = new Set(decisionChecks(item));
  const doneCount = tasks.filter(t => done.has(t.key)).length;
  return `<div class="decision-check" id="decisionChecklist" data-level="${guide.level}">
    <strong>${guide.buy ? '결제 전' : '결정 전'} 마지막 체크 — AI가 모르는 것만 직접 확인</strong>
    <div style="display:grid;gap:8px;margin-top:10px">${tasks.map(t => `<label class="sim-label" style="align-items:flex-start">
      <input type="checkbox" class="decision-task" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}" data-key="${t.key}"${done.has(t.key) ? ' checked' : ''}> ${esc(t.label)}</label>`).join('')}
    </div>
    <p class="sim-result check-progress" role="status">${checkProgressText(doneCount, tasks.length, guide.level)}</p>
    <span class="evidence" style="display:block;color:var(--muted);font-size:13px">체크 상태는 이 브라우저에 브랜드별로 저장됩니다. 합의도가 높다고 좋은 제품이라는 뜻은 아니니, 위 항목은 합의와 별개로 확인하세요.</span>
  </div>`;
}
function altTradeoff(item, alt, stronger) {
  if (!stronger) return '이 브랜드가 버팀 점수는 앞섭니다. 가격·용도가 더 맞을 때만 갈아타세요.';
  if (alt.m.mean < item.m.mean) return '합의는 강하지만 언급 총량은 적습니다 — 덜 유명해도 여섯 AI가 고르게 미는 쪽입니다.';
  if (alt.m.fragility + 10 <= item.m.fragility) return '합의와 언급량 모두 앞섭고, 한 AI를 빼도 덜 무너집니다.';
  return '합의와 언급량 모두 이 브랜드보다 앞섭니다.';
}

// 영수증 2축 요약: "얼마나 자주 언급되나"와 "얼마나 고르게 미나"는 다른 질문이다.
// 합의도만 높고 언급이 드문 브랜드(지지 0/6인데 합의도 93 같은 경우)를
// 강한 추천으로 오독하지 않게, 두 축과 가장 큰 위험 이유 하나를 맨 위에 찍는다.
function twoAxisHTML(item, guide) {
  const m = item.m;
  const meanPctile = Math.round(100 * ALL.filter(x => x.m.mean <= m.mean).length / ALL.length);
  const mentionLevel = meanPctile >= 75 ? '자주 언급' : meanPctile >= 40 ? '보통 언급' : '드물게 언급';
  const agreeLevel = (m.consensus >= 70 && m.support >= 5) ? '고르게 합의'
    : m.support >= 4 ? '대체로 고름' : '쏠려 있음';
  const quadrant = mentionLevel === '자주 언급' && agreeLevel !== '쏠려 있음'
    ? '자주 나오고 고르게 밉니다. AI 합의 쪽에서는 강한 추천입니다.'
    : mentionLevel === '자주 언급'
    ? '자주 나오지만 특정 AI에 쏠려 있습니다. 어느 AI가 미는지부터 보세요.'
    : agreeLevel !== '쏠려 있음'
    ? '고르게 미는 것처럼 보여도 언급 자체가 드뭅니다. 합의도 숫자만 보고 강한 추천으로 읽지 마세요.'
    : '언급도 드물고 쏠려도 있습니다. 한 AI 답변만으로 정하기 약한 추천입니다.';
  const risk = guide.signals.find(s => s.state === 'fail') || guide.signals.find(s => s.state === 'warn');
  return `<div class="two-axis" aria-label="두 축 요약">
    <div class="axis"><span class="axis-lab">언급 수준</span><strong>${mentionLevel}</strong><span>평균 언급률 ${pct(m.mean)} · 전체 상위 ${100 - meanPctile}%</span></div>
    <div class="axis"><span class="axis-lab">합의 수준</span><strong>${agreeLevel}</strong><span>합의도 ${m.consensus} · 지지 ${m.support}/6</span></div>
    <div class="axis"><span class="axis-lab">가장 큰 위험</span><strong>${risk ? esc(risk.label) : '뚜렷한 위험 없음'}</strong><span>${risk ? esc(risk.detail) : '신호 여섯 개 모두 통과했습니다'}</span></div>
    <p class="axis-note">${quadrant}</p>
  </div>`;
}

// 계산 워크시트: 지표 공식에 이 브랜드의 원본 숫자를 그대로 대입해,
// 영수증 숫자를 계산기로 다시 재현할 수 있게 한다(반올림 전 비율 사용,
// 표시는 소수 1자리 %라 마지막 자리에서 1쯤 차이 날 수 있음을 명시).
function worksheetLines(item) {
  const m = item.m;
  const p1 = r => (r * 100).toFixed(1) + '%';
  const max = Math.max(...m.rates), min = Math.min(...m.rates);
  const maxIdx = m.rates.indexOf(max), minIdx = m.rates.indexOf(min);
  return [
    `AI별 언급률 = ${MODELS.map((model, i) => `${model.name} ${m.mentions[i]}/${item.row.cells[i].trials} = ${p1(m.rates[i])}`).join(' · ')}`,
    max + min === 0
      ? `합의도 = 0 (여섯 AI 모두 언급 0회)`
      : `합의도 = 100 × (1 − (최고 ${p1(max)}(${MODELS[maxIdx].name}) − 최저 ${p1(min)}(${MODELS[minIdx].name})) ÷ (${p1(max)} + ${p1(min)})) = ${m.consensus}`,
    `지지 AI = 언급률 10% 이상인 AI 수 = ${m.support}/6`,
    `편향도: 언급 비중 ${m.shares.map(s => p1(s)).join(' · ')}의 제곱합(허핀달) ${m.hhi.toFixed(3)} → 100 × (${m.hhi.toFixed(3)} − 1/6) ÷ (5/6) = ${m.bias}`,
    `무너짐 지수: 평균 언급률 ${p1(m.mean)}에서 가장 많이 민 ${MODELS[m.topIdx].name}를 빼면 ${p1(m.restMean)} → 감소율 ${m.fragility}`,
    `버팀 점수 = 0.4×합의도 ${m.consensus} + 0.3×(지지 ${m.support}/6×100) + 0.2×(100−편향도 ${m.bias}) + 0.1×(100−무너짐 ${m.fragility}) = ${m.robustScore}`,
  ];
}
function worksheetHTML(item) {
  return `<details class="worksheet"><summary>계산 과정 그대로 보기 — 원본 숫자를 공식에 대입</summary>
    <ol>${worksheetLines(item).map(l => `<li>${esc(l)}</li>`).join('')}</ol>
    <p class="hint">표시 비율은 소수 1자리로 반올림했지만 계산은 반올림 전 원본 mentions/trials로 합니다. 전체 공식은 <a href="#glossary">바늘 읽는 법</a>에 있습니다.</p></details>`;
}
function receiptHTML(item, seenIdx = -1) {
  const m = item.m, [vText, vCls] = verdict(m), w = DATA.window;
  const altInfo = alternativesFor(item), alts = altInfo.alts;
  const guide = decisionGuide(item, altInfo, seenIdx);
  return `<article class="receipt" aria-label="구매 전 검증 영수증">
    <div class="receipt-head"><span>구매 전 검증 영수증</span><span>${w.from_week} ~ ${w.to_week}</span></div>
    <div class="receipt-name">${esc(item.row.name)}</div>
    <div class="cat">${esc(item.cat.rootName)} · <a href="c/${esc(item.cat.key)}/">${esc(item.cat.name)}</a> ${item.row.rank}위 ·
      <a href="${esc(item.cat.url)}" target="_blank" rel="noopener">GenRank.com 원본 순위</a></div>
    <p class="receipt-verdict"><span class="badge ${vCls}">${vText}</span> ${esc(verdictSentence(item))}</p>
    ${twoAxisHTML(item, guide)}
    ${decisionGuideHTML(item, altInfo, guide)}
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
      <span class="evidence">증거량: 언급 ${m.totalM}회 / 답변 ${m.trials.toLocaleString('ko-KR')}회, 통합 언급률 ${pct(m.pooledRate)} (95% 구간 ${pct(m.ciLow)}~${pct(m.ciHigh)})</span>
    </div>
    <p class="rank-move">합의도 잭나이프 범위 <strong>${m.jackMin}~${m.jackMax}</strong>: AI를 하나씩 빼고 합의도를 다시 재면 이만큼 움직입니다.${m.jackRange >= 50 ? ` ${esc(MODELS[m.jackMaxIdx].name)}를 빼면 합의도가 ${m.jackMax}까지 올라, 지금 합의도 ${m.consensus}은 그 AI 한 곳에 크게 기대고 있습니다.` : m.jackRange <= 10 ? ' 어느 AI를 빼도 합의도가 크게 안 바뀌어, 판정이 한 곳에 기대지 않습니다.' : ''}</p>
    <div class="counterfactual simulator">
      <strong>AI 제외 시뮬레이터</strong> — 믿지 않는 AI를 꺼보세요. 남은 AI만으로 판정을 다시 계산합니다.
      <div class="sim-controls">${MODELS.map((model, i) => `<label class="sim-label"><input type="checkbox" class="sim-toggle" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}" data-idx="${i}" checked> ${esc(model.name)}</label>`).join('')}</div>
      <p class="sim-result" role="status">여섯 AI 전부 포함: 합의도 ${m.consensus} · 지지 ${m.support}/6 · 평균 언급률 ${pct(m.mean)}</p>
      <span class="evidence">증거 등급 <strong>${evidenceGrade(item)[0]}</strong> — ${evidenceGrade(item)[1]} (답변 ${m.trials.toLocaleString('ko-KR')}회 · 카테고리 질문 ${item.cat.questions}개)</span>
    </div>
    <div class="counterfactual family-check">
      <strong>독립 목소리 검사 — 여섯 화면, 사실은 네 가족</strong>
      Google(Gemini·AI 개요)과 Naver(AI 브리핑·AI탭)가 각각 두 화면을 차지합니다. 같은 가족을 접으면
      가족 지지 <strong>${m.familySupport}/4</strong>, 가족 합의도 <strong>${m.familyConsensus}</strong>입니다
      (${m.familyNames.map((f, i) => `${esc(f)} ${pct(m.familyRates[i])}`).join(' · ')}).
      언급이 실제로 몇 곳만큼 퍼졌는지를 재는 <strong>실효 AI 수 ${m.effectiveAIs.toFixed(1)}곳</strong>${m.effectiveAIs < 3 ? ' — 여섯 곳 중 세 곳도 안 되는 목소리에 기대고 있습니다.' : ''},
      패널 가중치를 반영한 언급률은 ${pct(m.weightedMean)}로 단순 평균 ${pct(m.mean)}보다 ${m.weightedMean >= m.mean ? '높아, 무거운 AI들이 이 브랜드를 더 밉니다' : '낮아, 무거운 AI들이 이 브랜드를 차갑게 봅니다'}.
      카테고리 평균 기준 <strong>상대 지지 ${relativeSupport(item)}/6</strong>도 함께 보세요. 고정 기준선 지지 ${m.support}/6과 크게 다르면 카테고리 넓이 때문에 지지 숫자가 왜곡된 경우입니다.
    </div>
    ${(() => { const others = ALL.filter(x => x.row.name === item.row.name && x.cat.key !== item.cat.key);
      return others.length ? `<div class="alts"><strong>다른 카테고리에서도 검사됨</strong><ul>${others.map(o => `<li><button type="button" class="alt-btn" data-brand="${esc(o.row.name)}" data-cat="${esc(o.cat.key)}">${esc(o.cat.name)} ${o.row.rank}위</button> · 합의도 ${o.m.consensus} · ${verdict(o.m)[0]}</li>`).join('')}</ul></div>` : ''; })()}
    ${item.cat.questionTexts?.length ? `<div class="alts"><strong>어떤 질문에 답하다 나온 추천인가</strong> (${esc(item.cat.name)} 질문 ${item.cat.questions}개 중)
      <ul>${item.cat.questionTexts.slice(0,4).map(q => `<li>${esc(q)}</li>`).join('')}</ul></div>` : ''}
    ${(() => { const pctile = (arr, v) => Math.round(100 * arr.filter(x => x <= v).length / arr.length);
      const overall = pctile(ALL.map(x => x.m.consensus), m.consensus);
      const inCat = pctile(ALL.filter(x => x.cat.key === item.cat.key).map(x => x.m.robustScore), m.robustScore);
      return `<p class="rank-move">합의 보정 순위 <strong>${item.adjRank}위</strong>: 평균 언급률에 버팀 점수를 곱해 다시 줄 세우면 공식 ${item.row.rank}위와 ${Math.abs(item.adjGap)}계단 ${item.adjGap > 0 ? '밀립니다. 언급 총량으로 올라온 순위에 가깝습니다' : item.adjGap < 0 ? '오릅니다. 고른 합의가 순위보다 강합니다' : '같습니다. 언급량과 합의가 같은 이야기를 합니다'}.</p>
      <p class="rank-move">상대 위치: 합의도 ${m.consensus}은 전체 ${ALL.length.toLocaleString('ko-KR')}개 브랜드 중 상위 ${100 - overall}% 수준이고, 버팀 점수 ${m.robustScore}은 ${esc(item.cat.name)} 안에서 상위 ${100 - inCat}% 수준입니다. 순위 ${item.row.rank}위와 합의 순위는 다를 수 있습니다.</p>`; })()}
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
      <ul>${item.row.partners.map(p => { const pi = ALL.find(x => x.row.name === p.name && x.cat.key === item.cat.key) || ALL.find(x => x.row.name === p.name);
        return `<li><button type="button" class="alt-btn" data-brand="${esc(p.name)}" data-cat="${esc(pi?.cat.key || '')}">${esc(p.name)}</button> ${p.answers}개 답변에서 동시 언급</li>`; }).join('')}</ul></div>` : ''}
    ${(() => { const sc = sourceConcentration(item.cat); return sc ? `<div class="alts"><strong>근거 출처 한 우물 지수 ${Math.round(sc.share * 100)}</strong> (citations API, ${esc(item.cat.citations.weekStart)} 주)
      <p class="source-note">상위 출처 ${item.cat.citations.domains.length}곳의 인용 중 ${esc(sc.top.domain)}가 ${pct(sc.share)}를 차지합니다.${sc.share >= 0.5 ? ' 여섯 AI가 합의해 보여도 같은 출처를 보고 있을 가능성을 같이 의심하세요.' : ' 한 출처로 과하게 몰리지는 않았습니다.'}</p>
      <ul>${item.cat.citations.domains.slice(0,3).map(d => `<li>${esc(d.domain)} — 인용 ${d.responses}회 · AI ${d.models}곳</li>`).join('')}</ul></div>` : ''; })()}
    ${seenIdx >= 0 ? (() => { const cs = conditionalStats(seenIdx);
      const otherSupport = m.rates.filter((r, j) => j !== seenIdx && r >= 0.10).length;
      const otherMean = m.rates.filter((_, j) => j !== seenIdx).reduce((a, b) => a + b, 0) / 5;
      return `<div class="counterfactual seen-context"><strong>${esc(MODELS[seenIdx].name)}에서 본 추천이라면</strong>
        이 브랜드는 그 AI에서 ${pct(m.rates[seenIdx])} 언급됐고, 나머지 AI 중 ${otherSupport}/5곳이 지지합니다(평균 언급률 ${pct(otherMean)}).
        전체 ${ALL.length.toLocaleString('ko-KR')}개 중 ${esc(MODELS[seenIdx].name)}가 10% 이상 언급한 브랜드 ${cs.n.toLocaleString('ko-KR')}개에서는 ${pct(cs.rate)}가 다른 AI 3곳 이상의 지지도 받았습니다.
        이 비율이 낮을수록 그 AI 한 곳의 추천을 그대로 믿기 어렵습니다.</div>`; })() : ''}
    ${alts.length ? `<div class="alts"><strong>${altInfo.stronger ? '여섯 AI가 더 합의한 대안' : '버팀 점수는 낮지만 같이 볼 대안'}</strong> (${esc(item.cat.name)} 안, 이 브랜드와 나란히)
      <p class="source-note">괄호는 이 브랜드와의 차이입니다. 숫자가 앞선다고 가격·용도까지 맞는 건 아니니, 1:1 비교에서 언급량과 합의를 같이 보세요.</p>
      <ul>${alts.map(a => { const dRobust = a.m.robustScore - m.robustScore, dSupport = a.m.support - m.support;
        const signed = d => d > 0 ? `+${d}` : `${d}`;
        return `<li><button type="button" class="alt-btn" data-brand="${esc(a.row.name)}" data-cat="${esc(a.cat.key)}">${esc(a.row.name)}</button>
        ${a.row.rank}위 · 버팀 ${a.m.robustScore} (${signed(dRobust)}) · 합의도 ${a.m.consensus} · 지지 ${a.m.support}/6 (${signed(dSupport)}곳) · 무너짐 ${a.m.fragility} · 평균 언급률 ${pct(a.m.mean)} (이 브랜드 ${pct(m.mean)})
        <br>${altTradeoff(item, a, altInfo.stronger)}
        <button type="button" class="alt-btn" data-share="vs-alt" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}" data-alt="${esc(a.row.name)}" data-alt-cat="${esc(a.cat.key)}">이 대안과 1:1 비교</button></li>`; }).join('')}</ul></div>` : ''}
    ${worksheetHTML(item)}
    ${decisionChecklistHTML(item, altInfo, guide, seenIdx)}
    <div class="receipt-actions">
      <button type="button" class="share-btn" data-share="save" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}">${isSaved(item.row.name, item.cat.key) ? '보관함에 있음 ✓' : '검사 보관함에 저장'}</button>
      <button type="button" class="share-btn" data-share="native" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}">공유하기</button>
      <button type="button" class="share-btn" data-share="image" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}" title="결론·숫자·AI별 막대를 담은 PNG 한 장으로 저장합니다">영수증 이미지 저장</button>
      <button type="button" class="share-btn" data-share="link" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}">영수증 주소 복사</button>
      <button type="button" class="share-btn" data-share="text" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}">영수증 텍스트 복사</button>
      <button type="button" class="share-btn" data-share="csv" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}">CSV 저장</button>
      <button type="button" class="share-btn" data-share="cross-brand" data-brand="${esc(item.row.name)}" data-cat="${esc(item.cat.key)}" title="다른 AI에 그대로 붙여넣을 중립 교차검증 질문을 복사합니다. 돌아온 답변은 붙여넣기 검사로 다시 받으세요">교차검증 질문 복사</button>
      <button type="button" class="share-btn" data-share="print">인쇄</button>
    </div>
    <p class="receipt-foot">출처: GenRank.com · 합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI들이 같은 말을 하는지만 잽니다.</p>
  </article>`;
}

const RECENT_KEY = 'bias-meter-recent';
function recentList() {
  const stored = storageGet(RECENT_KEY, []);
  if (!Array.isArray(stored)) return [];
  return stored.map(x => typeof x === 'string' ? { name: x, cat: null }
    : (x && typeof x.name === 'string' ? { name: x.name, cat: typeof x.cat === 'string' ? x.cat : null } : null))
    .filter(Boolean).slice(0, 5);
}
function renderRecent() {
  const box = $('#recentRow'); if (!box) return;
  const list = recentList();
  box.innerHTML = list.length ? '최근 검사: ' + list.map(x =>
    `<button type="button" class="alt-btn" data-brand="${esc(x.name)}" data-cat="${esc(x.cat || '')}">${esc(x.name)}</button>`).join(' · ') : '';
}
const validSeen = v => Number.isInteger(v) && v >= 0 && v < MODELS.length ? v : -1;

// 못 찾음 폐쇄루프: 순위권 밖 브랜드는 여기서 끝내지 않는다. 다른 AI들에
// 그대로 붙여넣을 중립 질문을 만들어 주고, 돌아온 답변을 붙여넣기 검사로
// 다시 받는 동선을 연다. 브랜드명을 먼저 말하지 않는 질문이라 유도되지 않는다.
let lastCrossPrompt = '';
function crossCheckPrompt(name, cat) {
  const q = cat?.questionTexts?.[0];
  return [
    q ? `먼저 이 질문에 답해 주세요: ${q}` : '먼저, 제가 사려는 종류에서 추천할 만한 브랜드를 순위 없이 몇 개만 꼽아 주세요.',
    `그다음, "${name}"라는 브랜드를 아는지, 위 추천에 넣을 만한지, 넣지 않는다면 이유가 무엇인지 알려 주세요.`,
    '장점과 단점을 각각 근거와 함께 적고, 비슷한 가격대의 대안도 하나만 꼽아 주세요.',
    '확실하지 않은 내용은 확실하지 않다고 표시해 주세요.',
  ].join('\n');
}
function crossCheckHTML(name, cat) {
  lastCrossPrompt = crossCheckPrompt(name, cat);
  return `<div class="counterfactual cross-check">
    <strong>순위권 밖이어도 검사할 수 있습니다.</strong>
    <p style="margin:8px 0">아래 질문을 다른 AI(ChatGPT·Claude·Gemini·네이버 AI)에 그대로 붙여넣어 보세요. 브랜드명을 먼저 말하지 않는 중립 질문이라, 그 AI가 스스로 꼽는지부터 볼 수 있습니다. 돌아온 답변은 <a href="#paste-audit">AI 답변 붙여넣기 검사</a>에 넣으면 아는 브랜드 판정과 함께 읽을 수 있습니다.</p>
    <pre class="cross-prompt">${esc(lastCrossPrompt)}</pre>
    <div class="receipt-actions"><button type="button" class="share-btn" data-share="cross-prompt">교차검증 질문 복사</button></div>
  </div>`;
}

function checkBrand(query, seenIdx, catKey, { silent = false } = {}) {
  const q = (query ?? $('#brandInput')?.value ?? '').trim();
  const seen = validSeen(seenIdx ?? Number($('#seenModel')?.value ?? -1));
  const box = $('#brandResult'); if (!box) return;
  box.hidden = false;
  if (!DATA) { // 데이터 도착 전에 눌러도 요청을 큐에 넣어 도착 즉시 실행
    pendingAction = () => checkBrand(q, seen, catKey, { silent });
    loadData();
    box.innerHTML = '<p class="empty">검사 데이터를 불러오는 중입니다. 도착하면 바로 검사합니다 — 다시 누르지 않아도 됩니다.</p>';
    announce('데이터를 불러오는 중입니다. 도착하면 바로 검사합니다.');
    return;
  }
  if (!q) {
    box.innerHTML = '<p class="empty">검사할 브랜드 이름을 입력해 주세요. 예: 푸들, 맘스터치, 레고</p>';
    announce('검사할 브랜드 이름을 입력해 주세요.');
    $('#brandInput')?.focus();
    return;
  }
  if (!normalizeName(q)) {
    box.innerHTML = '<p class="empty">기호만으로는 찾을 수 없습니다. 브랜드 이름의 글자나 초성을 넣어 주세요.</p>';
    announce('기호만으로는 찾을 수 없습니다. 브랜드 이름을 넣어 주세요.');
    return;
  }
  const hits = findBrand(q, catKey);
  if (!hits.length) {
    const suggestions = suggestBrands(q);
    box.innerHTML = `<p class="empty">수집한 ${DATA.categories.length}개 카테고리 상위 브랜드에서는 정확히 못 찾았습니다.${suggestions.length ? ' 혹시 이 브랜드인가요?' : ' 이름 표기나 초성으로 다시 넣어보세요.'}</p>` +
      (suggestions.length ? `<p class="suggestions">${suggestions.map(x => `<button type="button" class="alt-btn" data-brand="${esc(x.row.name)}" data-cat="${esc(x.cat.key)}">${esc(x.row.name)}</button>`).join(' · ')}</p>` : '') +
      crossCheckHTML(q, suggestions[0]?.cat);
    announce(`'${q}'를 찾지 못했습니다.${suggestions.length ? ' 비슷한 이름 후보를 보여줍니다.' : ''}`);
    return;
  }
  const hit = hits[0];
  try { history.replaceState(null, '', receiptURL(hit, seen).slice(location.origin.length) + location.hash); } catch {}
  storageSet(RECENT_KEY, [{ name: hit.row.name, cat: hit.cat.key },
    ...recentList().filter(x => !(x.name === hit.row.name && x.cat === hit.cat.key))].slice(0, 5));
  renderRecent();
  const dupOthers = ALL.filter(x => x.row.name === hit.row.name && x.cat.key !== hit.cat.key);
  const otherMatches = hits.filter(x => x.row.name !== hit.row.name).slice(0, 5);
  const fuzzyNote = normalizeName(q) !== normalizeName(hit.row.name)
    ? `<p class="hint">'${esc(q)}'와 가장 가까운 <strong>${esc(hit.row.name)}</strong> 결과입니다.</p>` : '';
  box.innerHTML = fuzzyNote + receiptHTML(hit, seen) +
    (dupOthers.length ? `<p class="hint" style="margin-top:16px">같은 이름 '${esc(hit.row.name)}'이 다른 카테고리에도 있습니다. 누르면 그 카테고리 영수증으로 바꿉니다.</p>
      <div class="solo-list">${dupOthers.map(x => cardHTML(x, x.m.topShare >= 0.5 ? 'solo' : 'consensus')).join('')}</div>` : '') +
    (otherMatches.length ? `<p class="hint" style="margin-top:16px">비슷한 이름도 있습니다: ${otherMatches.map(x =>
      `<button type="button" class="alt-btn" data-brand="${esc(x.row.name)}" data-cat="${esc(x.cat.key)}">${esc(x.row.name)}</button>`).join(' · ')}</p>` : '');
  if (!silent) { const guide = decisionGuide(hit, alternativesFor(hit), seen);
    announce(`${hit.row.name} (${hit.cat.name} ${hit.row.rank}위) 검사 완료. ${guide.question} ${guide.label}. ${verdict(hit.m)[0]}, 합의도 ${hit.m.consensus}, 편향도 ${hit.m.bias}, 지지 AI ${hit.m.support}/6.`); }
  box.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
}

// 후보 3~4개 동시 비교: 두 개 비교와 같은 지표·같은 버팀 점수 기준으로
// 한 표에 놓고, 가장 고르게 지지받는 후보와 지지 2곳 이하 후보를 가른다.
function multiCompareWinner(items) {
  const sorted = [...items].sort((x, y) => y.m.robustScore - x.m.robustScore || y.m.mean - x.m.mean);
  return sorted.length > 1 && sorted[0].m.robustScore === sorted[1].m.robustScore ? null : sorted[0];
}
function multiCompareHTML(items) {
  const winner = multiCompareWinner(items);
  const weak = items.filter(x => x.m.support <= 2);
  const row = (label, get, unit = '', lowerBetter = false) => {
    const vals = items.map(get);
    const best = lowerBetter ? Math.min(...vals) : Math.max(...vals);
    const unique = vals.filter(v => v === best).length === 1;
    return `<tr><th scope="row">${label}</th>${vals.map(v => `<td class="${unique && v === best ? 'win' : ''}">${v}${unit}</td>`).join('')}</tr>`;
  };
  return `<article class="receipt">
    <div class="receipt-head"><span>후보 ${items.length}개 비교 영수증</span><span>${DATA.window.from_week} ~ ${DATA.window.to_week}</span></div>
    <div class="table-scroll"><table class="corr cmp-table">
      <tr><th scope="col"></th>${items.map(x => `<th scope="col">${esc(x.row.name)}<br><small>${esc(x.cat.name)} ${x.row.rank}위 · ${verdict(x.m)[0]}</small></th>`).join('')}</tr>
      ${row('합의도', x => x.m.consensus)}
      ${row('지지 AI', x => x.m.support, '/6')}
      ${row('평균 언급률', x => Math.round(x.m.mean * 100), '%')}
      ${row('편향도 (낮을수록 고름)', x => x.m.bias, '', true)}
      ${row('버팀 점수', x => x.m.robustScore)}
      ${row('무너짐 지수 (낮을수록 버팀)', x => x.m.fragility, '', true)}
      ${row('독립 가족 지지', x => x.m.familySupport, '/4')}
      ${MODELS.map((model, i) => `<tr><th scope="row">${esc(model.name)} 언급률</th>${items.map(x => `<td>${pct(x.m.rates[i])}</td>`).join('')}</tr>`).join('')}
    </table></div>
    <div class="counterfactual decision-guide">
      <strong>그래서 어느 쪽?</strong>
      ${items.map(x => { const g = decisionGuide(x); return `<span class="badge ${g.cls}">${esc(x.row.name)}: ${g.label}</span>`; }).join(' ')}
      <p style="margin:8px 0">${winner
        ? `<strong>${esc(winner.row.name)}</strong> 쪽이 여섯 AI 사이에서 가장 고르게 지지받습니다(버팀 ${winner.m.robustScore}). 그래도 품질 보증은 아닙니다.`
        : '상위 후보들의 지지 양상이 비슷합니다. 가격·용도 같은 AI 밖 조건으로 정하세요.'}
      ${weak.length ? ` 지지 AI가 2곳 이하인 후보(${weak.map(x => esc(x.row.name)).join(', ')})는 한 AI의 취향일 수 있어 뒤로 미루세요.` : ''}</p>
      ${expiryStampHTML(items)}
      <div class="receipt-actions">
        ${items.map(x => `<button type="button" class="share-btn" data-share="open-receipt" data-brand="${esc(x.row.name)}" data-cat="${esc(x.cat.key)}">${esc(x.row.name)} 영수증 열기</button>`).join('')}
      </div>
    </div>
    <p class="receipt-foot">출처: GenRank.com</p>
  </article>`;
}
function compareBrands(catA, catB, { silent = false, catC, catD } = {}) {
  const box = $('#cmpResult'); if (!box) return;
  box.hidden = false;
  if (!DATA) {
    pendingAction = () => compareBrands(catA, catB, { silent, catC, catD });
    loadData();
    box.innerHTML = '<p class="empty">검사 데이터를 불러오는 중입니다. 도착하면 바로 비교합니다 — 다시 누르지 않아도 됩니다.</p>';
    announce('데이터를 불러오는 중입니다. 도착하면 바로 비교합니다.');
    return;
  }
  const qa = $('#cmpA').value.trim(), qb = $('#cmpB').value.trim();
  if (!qa || !qb) {
    box.innerHTML = `<p class="empty">비교할 브랜드 ${!qa && !qb ? '두 개를 모두' : (!qa ? 'A를' : 'B를')} 입력해 주세요.</p>`;
    announce('비교할 브랜드 두 개를 모두 입력해 주세요.');
    (!qa ? $('#cmpA') : $('#cmpB')).focus();
    return;
  }
  const a = findBrand(qa, catA)[0], b = findBrand(qb, catB)[0];
  if (!a || !b) {
    box.innerHTML = `<p class="empty">${!a ? 'A' : 'B'} 브랜드 '${esc(!a ? qa : qb)}'를 수집한 카테고리에서 못 찾았습니다. 표기나 초성을 확인해 주세요.</p>` + crossCheckHTML(!a ? qa : qb, null);
    announce(`${!a ? 'A' : 'B'} 브랜드를 찾지 못했습니다.`);
    return;
  }
  if (a.row.name === b.row.name && a.cat.key === b.cat.key) {
    box.innerHTML = `<p class="empty">같은 브랜드(${esc(a.row.name)} · ${esc(a.cat.name)})끼리는 비교할 수 없습니다. 다른 후보를 넣어 주세요.</p>`;
    announce('같은 브랜드끼리는 비교할 수 없습니다.');
    return;
  }
  const extraQueries = [['C', $('#cmpC')?.value.trim(), catC], ['D', $('#cmpD')?.value.trim(), catD]]
    .filter(([, q]) => q);
  if (extraQueries.length) {
    const items = [a, b];
    for (const [label, q, catKey] of extraQueries) {
      const found = findBrand(q, catKey)[0];
      if (!found) {
        box.innerHTML = `<p class="empty">${label} 브랜드 '${esc(q)}'를 수집한 카테고리에서 못 찾았습니다. 표기나 초성을 확인해 주세요.</p>` + crossCheckHTML(q, null);
        announce(`${label} 브랜드를 찾지 못했습니다.`);
        return;
      }
      if (items.some(x => x.row.name === found.row.name && x.cat.key === found.cat.key)) {
        box.innerHTML = `<p class="empty">같은 브랜드(${esc(found.row.name)} · ${esc(found.cat.name)})가 두 번 들어갔습니다. 다른 후보를 넣어 주세요.</p>`;
        announce('같은 브랜드가 두 번 들어갔습니다.');
        return;
      }
      items.push(found);
    }
    const keys = ['a', 'b', 'c', 'd'];
    try { history.replaceState(null, '', '?' + items.map((x, i) =>
      `${keys[i]}=${encodeURIComponent(x.row.name)}&${keys[i]}cat=${encodeURIComponent(x.cat.key)}`).join('&') + location.hash); } catch {}
    box.innerHTML = multiCompareHTML(items);
    const winner = multiCompareWinner(items);
    if (!silent) announce(`후보 ${items.length}개 비교 완료. ${winner ? winner.row.name + ' 쪽이 가장 고르게 지지받습니다.' : '상위 후보의 지지 양상이 비슷합니다.'}`);
    box.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
    return;
  }
  try { history.replaceState(null, '', `?a=${encodeURIComponent(a.row.name)}&acat=${encodeURIComponent(a.cat.key)}&b=${encodeURIComponent(b.row.name)}&bcat=${encodeURIComponent(b.cat.key)}` + location.hash); } catch {}
  const line = (label, va, vb, unit = '') => {
    const win = va === vb ? '' : (va > vb ? 'a' : 'b');
    return `<tr><th scope="row">${label}</th><td class="${win === 'a' ? 'win' : ''}">${va}${unit}</td><td class="${win === 'b' ? 'win' : ''}">${vb}${unit}</td></tr>`;
  };
  const score = x => x.m.robustScore;
  const winner = score(a) === score(b) ? null : (score(a) > score(b) ? a : b);
  box.innerHTML = `<article class="receipt">
    <div class="receipt-head"><span>두 브랜드 비교 영수증</span><span>${DATA.window.from_week} ~ ${DATA.window.to_week}</span></div>
    <div class="table-scroll"><table class="corr cmp-table">
      <tr><th scope="col"></th><th scope="col">${esc(a.row.name)}<br><small>${esc(a.cat.name)} ${a.row.rank}위 · ${verdict(a.m)[0]}</small></th>
      <th scope="col">${esc(b.row.name)}<br><small>${esc(b.cat.name)} ${b.row.rank}위 · ${verdict(b.m)[0]}</small></th></tr>
      ${line('합의도', a.m.consensus, b.m.consensus)}
      ${line('지지 AI', a.m.support, b.m.support, '/6')}
      ${line('평균 언급률', Math.round(a.m.mean * 100), Math.round(b.m.mean * 100), '%')}
      <tr><th scope="row">편향도 (낮을수록 고름)</th><td class="${a.m.bias < b.m.bias ? 'win' : ''}">${a.m.bias}</td><td class="${b.m.bias < a.m.bias ? 'win' : ''}">${b.m.bias}</td></tr>
      ${line('버팀 점수', a.m.robustScore, b.m.robustScore)}
      <tr><th scope="row">무너짐 지수 (낮을수록 버팀)</th><td class="${a.m.fragility < b.m.fragility ? 'win' : ''}">${a.m.fragility}</td><td class="${b.m.fragility < a.m.fragility ? 'win' : ''}">${b.m.fragility}</td></tr>
      ${line('가장 많이 민 AI를 뺀 지지', a.m.restSupport, b.m.restSupport, '/5')}
      ${line('독립 가족 지지', a.m.familySupport, b.m.familySupport, '/4')}
      ${MODELS.map((model, i) => `<tr><th scope="row">${esc(model.name)} 언급률</th><td>${pct(a.m.rates[i])}</td><td>${pct(b.m.rates[i])}</td></tr>`).join('')}
    </table></div>
    ${(() => { const bothWeak = a.m.support <= 2 && b.m.support <= 2;
      const meanWinner = a.m.mean === b.m.mean ? null : (a.m.mean > b.m.mean ? a : b);
      const steadyWinner = a.m.fragility === b.m.fragility ? null : (a.m.fragility < b.m.fragility ? a : b);
      const guideA = decisionGuide(a), guideB = decisionGuide(b);
      return `<div class="counterfactual decision-guide">
      <strong>그래서 어느 쪽?</strong>
      <span class="badge ${guideA.cls}">${esc(a.row.name)}: ${guideA.label}</span>
      <span class="badge ${guideB.cls}">${esc(b.row.name)}: ${guideB.label}</span>
      <p style="margin:8px 0">${bothWeak
        ? '둘 다 지지 AI가 2곳 이하입니다. 둘 중 하나를 억지로 고르기보다, 같은 카테고리의 다른 후보를 먼저 보거나 보관함에 저장해 다음 주 측정을 기다리세요.'
        : winner
          ? `<strong>${esc(winner.row.name)}</strong> 쪽이 여섯 AI 사이에서 더 고르게 지지받습니다(버팀 ${winner.m.robustScore} vs ${winner === a ? b.m.robustScore : a.m.robustScore}). 그래도 품질 보증은 아닙니다.`
          : '두 브랜드의 지지 양상이 비슷합니다. 가격·용도 같은 AI 밖 조건으로 정하세요.'}</p>
      <div>언급 총량은 ${meanWinner ? `<strong>${esc(meanWinner.row.name)}</strong>(${pct(meanWinner.m.mean)})` : '비슷하고'},
        한 AI를 빼도 버티는 쪽은 ${steadyWinner ? `<strong>${esc(steadyWinner.row.name)}</strong>(무너짐 ${steadyWinner.m.fragility})` : '비슷합니다'}.
        ${meanWinner && winner && meanWinner !== winner ? '많이 언급되는 쪽과 고르게 지지받는 쪽이 다르니, 유명세와 합의를 나눠 보세요.' : ''}</div>
      <p style="margin:8px 0"><strong>다음 행동:</strong> 고른 쪽 영수증을 열어 가격·후기·반품 조건 체크리스트까지 마치고 정하세요.</p>
      ${expiryStampHTML([a, b])}
      <div class="receipt-actions">
        <button type="button" class="share-btn" data-share="open-receipt" data-brand="${esc(a.row.name)}" data-cat="${esc(a.cat.key)}">${esc(a.row.name)} 영수증 열기</button>
        <button type="button" class="share-btn" data-share="open-receipt" data-brand="${esc(b.row.name)}" data-cat="${esc(b.cat.key)}">${esc(b.row.name)} 영수증 열기</button>
      </div></div>`; })()}
    <div class="receipt-actions">
      <button type="button" class="share-btn" data-share="cmp-link" data-a="${esc(a.row.name)}" data-a-cat="${esc(a.cat.key)}" data-b="${esc(b.row.name)}" data-b-cat="${esc(b.cat.key)}">비교 주소 복사</button>
      <button type="button" class="share-btn" data-share="cmp-text" data-a="${esc(a.row.name)}" data-a-cat="${esc(a.cat.key)}" data-b="${esc(b.row.name)}" data-b-cat="${esc(b.cat.key)}">비교 텍스트 복사</button>
    </div>
    <p class="receipt-foot">출처: GenRank.com · <a href="${esc(a.cat.url)}" target="_blank" rel="noopener">${esc(a.cat.name)} 원본</a> · <a href="${esc(b.cat.url)}" target="_blank" rel="noopener">${esc(b.cat.name)} 원본</a></p>
  </article>`;
  if (!silent) announce(`${a.row.name}와 ${b.row.name} 비교 완료. ${winner ? winner.row.name + ' 쪽이 더 고르게 지지받습니다.' : '지지 양상이 비슷합니다.'}`);
  box.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
}


// ── AI 답변 붙여넣기 검사 ─────────────────────────────────────────────
// 사용자가 실제로 받은 추천 답변 속 브랜드를 한 번에 판정한다. 글은 브라우저
// 안에서만 처리한다(전송·저장 없음). 이름이 긴 브랜드를 먼저 잡아 짧은 이름이
// 긴 이름 안에 겹쳐 잡히는 것을 막고, 같은 이름이 여러 카테고리에 있으면
// 언급이 가장 많은 쪽을 대표로 쓰되 그 사실을 결과에 적는다.
function extractBrandsFromText(text) {
  const raw = String(text || '').slice(0, 20000);
  // 공백·구두점을 뺀 문자열과 원본 위치 대응표: "맘스 터치"처럼 띄어 쓴 이름도 찾는다.
  let stripped = ''; const posMap = [];
  [...raw].forEach((ch, i) => {
    const n = normalizeName(ch);
    if (n) { stripped += n; for (let k = 0; k < n.length; k++) posMap.push(i); }
  });
  const byName = new Map();
  for (const x of ALL) {
    const key = normalizeName(x.row.name);
    if (key.length < 2) continue;
    const prev = byName.get(key);
    if (!prev || x.m.totalM > prev.item.m.totalM)
      byName.set(key, { item: x, dup: (prev?.dup || 0) + 1 });
    else prev.dup++;
  }
  const candidates = [];
  for (const [key, entry] of byName) {
    // T1·KT 같은 짧은 영문 이름은 alert(1)·KTX 속에서도 잡힌다. 영숫자 이름은
    // 앞뒤가 영숫자가 아닐 때만 인정하고, 아니면 다음 등장 위치를 본다.
    const asciiOnly = /^[a-z0-9]+$/.test(key);
    let at = stripped.indexOf(key);
    while (at >= 0 && asciiOnly && (/[a-z0-9]/.test(stripped[at - 1] || '') || /[a-z0-9]/.test(stripped[at + key.length] || '')))
      at = stripped.indexOf(key, at + 1);
    if (at >= 0) candidates.push({ ...entry, key, at, end: at + key.length, origAt: posMap[at] ?? at });
  }
  candidates.sort((a, b) => (b.end - b.at) - (a.end - a.at) || a.at - b.at);
  const claimed = [], picked = [];
  for (const c of candidates) {
    if (claimed.some(([a, b]) => c.at < b && a < c.end)) continue;
    claimed.push([c.at, c.end]); picked.push(c);
  }
  return picked.sort((a, b) => a.origAt - b.origAt);
}
let lastPasteHits = [];
function pasteAuditText(hits) {
  const avg = Math.round(hits.reduce((a, h) => a + h.item.m.consensus, 0) / hits.length);
  const ec = expiryCounts(hits.map(h => h.item));
  return [
    `[AI 답변 검사] 브랜드 ${hits.length}개 · 평균 합의도 ${avg}`,
    `추천 유효기간: 이미 만료에 가까움 ${ec.hold}개 · 다음 측정 전까지만 ${ec.mid}개 · 다음 주 측정까지 ${ec.go}개`,
    ...hits.map((h, i) => `${i + 1}. ${h.item.row.name} (${h.item.cat.name} ${h.item.row.rank}위) — ${verdict(h.item.m)[0]} · 합의도 ${h.item.m.consensus} · 지지 ${h.item.m.support}/6 · 버팀 ${h.item.m.robustScore} · 유효기간 ${decisionGuide(h.item).expiryShort}`),
    '',
    '합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI들이 같은 말을 하는지만 잽니다.',
    '출처: GenRank.com 데이터 · AI 추천 편향 계기판',
    location.origin + location.pathname + '#paste-audit',
  ].join('\n');
}
function runPasteAudit() {
  const box = $('#pasteResult'), input = $('#pasteInput');
  if (!box || !input) return;
  if (!DATA) { pendingAction = runPasteAudit; loadData(); box.hidden = false; box.innerHTML = '<p class="empty">데이터를 불러오는 중입니다. 도착하면 바로 검사합니다 — 다시 누르지 않아도 됩니다.</p>'; return; }
  const text = input.value.trim();
  box.hidden = false;
  if (text.length < 4) {
    box.innerHTML = '<p class="empty">AI 답변을 붙여넣어 주세요. 브랜드 이름이 들어간 추천 문장이면 됩니다.</p>';
    announce('붙여넣은 답변이 너무 짧습니다.'); return;
  }
  const hits = extractBrandsFromText(text);
  lastPasteHits = hits;
  if (!hits.length) {
    box.innerHTML = `<article class="receipt"><p class="verdict-line">아는 브랜드를 찾지 못했습니다.</p>
      <p>카테고리 ${DATA.categories.length}개·브랜드 ${ALL.length}개(각 카테고리 상위 20개) 안에서만 찾습니다. 브랜드 이름만 따로 넣어 <a href="#checker">브랜드 검사</a>를 해보거나, 답변에 브랜드명이 정확히 적혀 있는지 확인해 주세요.</p></article>` + crossCheckHTML('그 브랜드', null);
    announce('답변에서 아는 브랜드를 찾지 못했습니다.'); return;
  }
  const shown = hits.slice(0, 12);
  const avg = Math.round(hits.reduce((a, h) => a + h.item.m.consensus, 0) / hits.length);
  const soloN = hits.filter(h => verdict(h.item.m)[0] === '한 AI만 밉니다').length;
  const agreeN = hits.filter(h => h.item.m.support >= 5).length;
  const ec = expiryCounts(hits.map(h => h.item));
  const weakest = [...hits].sort((a, b) => a.item.m.robustScore - b.item.m.robustScore)[0].item;
  const strongest = [...hits].sort((a, b) => b.item.m.robustScore - a.item.m.robustScore)[0].item;
  const headline = soloN
    ? `이 답변 속 브랜드 ${hits.length}개 중 ${soloN}개는 한 AI만 미는 브랜드입니다. 그 추천부터 의심하세요.`
    : agreeN === hits.length
      ? `이 답변 속 브랜드 ${hits.length}개가 전부 지지 AI 5곳 이상입니다. 그래도 품질 보증은 아닙니다.`
      : `이 답변 속 브랜드 ${hits.length}개, 평균 합의도 ${avg}입니다. 브랜드마다 판정이 다르니 아래에서 갈라 보세요.`;
  box.innerHTML = `<article class="receipt" aria-label="AI 답변 검사 결과">
    <p class="verdict-line">${esc(headline)}</p>
    <p>가장 버티는 쪽: <strong>${esc(strongest.row.name)}</strong> (버팀 ${strongest.m.robustScore}) ·
       가장 약한 쪽: <strong>${esc(weakest.row.name)}</strong> (버팀 ${weakest.m.robustScore}) ·
       지지 5곳 이상 ${agreeN}/${hits.length}개</p>
    <p class="expiry-stamp"><strong>추천 유효기간:</strong> 이미 만료에 가까움 ${ec.hold}개 · 다음 측정 전까지만 ${ec.mid}개 · 다음 주 측정까지 ${ec.go}개${ec.hold ? ' — 만료에 가까운 추천부터 결제 근거에서 빼세요.' : ''}</p>
    <ol class="paste-list">${shown.map(h => { const x = h.item, [v, cls] = verdict(x.m); return `<li>
      <span class="paste-name">${esc(x.row.name)}</span>
      <span class="badge ${cls}">${v}</span>
      <span class="paste-meta">${esc(x.cat.name)} ${x.row.rank}위 · 합의도 ${x.m.consensus} · 지지 ${x.m.support}/6 · 버팀 ${x.m.robustScore} · 유효기간 ${decisionGuide(x).expiryShort}${h.dup > 1 ? ` · 같은 이름 ${h.dup}개 카테고리 중 언급 최다` : ''}</span>
      <button type="button" class="alt-btn" data-brand="${esc(x.row.name)}" data-cat="${esc(x.cat.key)}">영수증</button></li>`; }).join('')}</ol>
    ${hits.length > shown.length ? `<p class="hint">등장 순서 앞 ${shown.length}개만 표시했습니다 (전부 ${hits.length}개).</p>` : ''}
    <div class="receipt-actions">
      <button type="button" class="share-btn" data-share="paste-text">검사 결과 텍스트 복사</button>
    </div>
    <p class="receipt-foot">붙여넣은 글은 전송·저장되지 않았습니다. 판정은 GenRank.com 실측(측정 ${DATA.window.from_week} ~ ${DATA.window.to_week}) 기준입니다.</p>
  </article>`;
  announce(`답변 속 브랜드 ${hits.length}개를 검사했습니다. 평균 합의도 ${avg}, 한 AI만 미는 브랜드 ${soloN}개.`);
}
$('#pasteBtn')?.addEventListener('click', runPasteAudit);
$('#pasteClear')?.addEventListener('click', () => {
  const input = $('#pasteInput'), box = $('#pasteResult');
  if (input) input.value = ''; if (box) { box.hidden = true; box.innerHTML = ''; }
  lastPasteHits = []; input?.focus();
});
$('#watchImportFile')?.addEventListener('change', async e => {
  const file = e.target.files?.[0]; e.target.value = '';
  if (!file) return;
  const status = $('#watchTransferStatus');
  const imported = parseWatchImport(await file.text().catch(() => ''));
  if (!imported) { if (status) status.textContent = '가져오기 실패 — 보관함 JSON 파일이 아닙니다.'; announce('보관함 가져오기에 실패했습니다.'); return; }
  const before = watchlist().length;
  const merged = mergeWatchImport(watchlist(), imported);
  storageSet(WATCH_KEY, merged); renderWatchlist();
  const added = merged.length - before;
  if (status) status.textContent = `가져오기 완료 — 새 항목 ${added}개 추가, 보관함 ${merged.length}개.`;
  announce(`보관함을 가져왔습니다. 새 항목 ${added}개가 추가됐습니다.`);
});
$('#pasteExample')?.addEventListener('click', () => {
  const input = $('#pasteInput'); if (!input) return;
  // 예시는 실데이터에서 뽑는다: 합의 브랜드 1개 + 한 AI 독주 1개를 섞어 판정 차이를 보여준다.
  if (DATA) {
    const agree = [...ALL].filter(x => x.m.support === 6).sort((a, b) => b.m.robustScore - a.m.robustScore)[0];
    const solo = [...ALL].filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8)
      .sort((a, b) => b.m.topShare - a.m.topShare)[0];
    if (agree && solo) input.value = `추천드립니다. 먼저 ${agree.row.name}는 무난한 선택이고, 요즘은 ${solo.row.name}도 많이들 고릅니다. 둘 중에서는 ${solo.row.name}를 더 권합니다.`;
  }
  if (!input.value) input.value = '추천 브랜드를 여기에 붙여넣어 보세요.';
  runPasteAudit();
});

document.addEventListener('change', e => {
  const task = e.target.closest('.decision-task');
  if (task && DATA) {
    const item = findExact(task.dataset.brand, task.dataset.cat);
    const box = task.closest('.decision-check');
    if (item && box) {
      const saved = saveDecisionCheck(item, task.dataset.key, task.checked);
      const tasks = [...box.querySelectorAll('.decision-task')];
      const done = tasks.filter(t => saved.includes(t.dataset.key)).length;
      const out = box.querySelector('.check-progress');
      if (out) out.textContent = checkProgressText(done, tasks.length, box.dataset.level);
    }
    return;
  }
  const toggle = e.target.closest('.sim-toggle');
  if (!toggle || !DATA) return;
  const box = toggle.closest('.simulator');
  const item = findExact(toggle.dataset.brand, toggle.dataset.cat);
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
  if (alt?.dataset.brand && !alt.dataset.share) { $('#brandInput').value = alt.dataset.brand; checkBrand(alt.dataset.brand, undefined, alt.dataset.cat || undefined); return; }
  const btn = e.target.closest('.share-btn,[data-share]');
  if (!btn || !DATA) return;
  const kind = btn.dataset.share;
  if (kind === 'save') {
    const saved = toggleSave(btn.dataset.brand, btn.dataset.cat || undefined);
    if (!btn.closest('#watchList')) btn.textContent = saved ? '보관함에 있음 ✓' : '검사 보관함에 저장';
    announce(saved ? `${btn.dataset.brand}를 검사 보관함에 저장했습니다.` : `${btn.dataset.brand}를 검사 보관함에서 뺐습니다.`);
  }
  if (kind === 'recheck' || kind === 'open-receipt') { $('#brandInput').value = btn.dataset.brand; checkBrand(btn.dataset.brand, undefined, btn.dataset.cat || undefined); $('#checker')?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' }); }
  if (kind === 'goto-check') {
    const box = $('#decisionChecklist');
    box?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
    box?.querySelector('.decision-task:not(:checked)')?.focus({ preventScroll: true });
  }
  if (kind === 'vs-alt') {
    $('#cmpA').value = btn.dataset.brand; $('#cmpB').value = btn.dataset.alt;
    compareBrands(btn.dataset.cat || undefined, btn.dataset.altCat || undefined);
    $('#cmpResult').scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  }
  if (kind === 'native') {
    const item = findExact(btn.dataset.brand, btn.dataset.cat);
    const url = item ? receiptURL(item) : location.href;
    // url은 따로 실으므로 본문 끝 주소는 빼서 공유 앱에서 주소가 두 번 붙지 않게 한다.
    const guide = item ? decisionGuide(item) : null;
    if (navigator.share && item) navigator.share({
      title: `${item.row.name} — ${guide.question} ${guide.label}`,
      text: receiptText(item, { includeUrl: false }), url })
      .catch(err => { if (err?.name !== 'AbortError') copyText(url, btn, '영수증 주소', '주소창 주소를 복사해 주세요'); });
    else copyText(url, btn, '영수증 주소', '주소창 주소를 복사해 주세요');
  }
  if (kind === 'image') { const item = findExact(btn.dataset.brand, btn.dataset.cat); if (item) saveReceiptImage(item, btn); }
  if (kind === 'link') { const item = findExact(btn.dataset.brand, btn.dataset.cat); if (item) copyText(receiptURL(item), btn, '영수증 주소', '주소창 주소를 복사해 주세요'); }
  if (kind === 'text') { const item = findExact(btn.dataset.brand, btn.dataset.cat); if (item) copyText(receiptText(item), btn, '영수증 텍스트'); }
  if (kind === 'print') window.print();
  if (kind === 'csv') {
    const item = findExact(btn.dataset.brand, btn.dataset.cat);
    if (item) {
      const rows = [['brand','category','rank','adjRank','consensus','bias','support','robustScore','fragility','familySupport','familyConsensus','effectiveAIs','model','mentionRate'],
        ...MODELS.map((model, i) => [item.row.name, item.cat.name, item.row.rank, item.adjRank, item.m.consensus, item.m.bias, item.m.support, item.m.robustScore, item.m.fragility, item.m.familySupport, item.m.familyConsensus, item.m.effectiveAIs.toFixed(2), model.name, item.m.rates[i].toFixed(4)])];
      const csv = '\ufeff' + rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      a.download = `genrank-receipt-${fileSlug(item.row.name)}.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  }
  if (kind === 'cross-prompt' && lastCrossPrompt) copyText(lastCrossPrompt, btn, '교차검증 질문');
  if (kind === 'cross-brand') {
    const item = findExact(btn.dataset.brand, btn.dataset.cat);
    if (item) copyText(crossCheckPrompt(item.row.name, item.cat), btn, '교차검증 질문');
  }
  if (kind === 'paste-text' && lastPasteHits.length) copyText(pasteAuditText(lastPasteHits), btn, '답변 검사 결과');
  if (kind === 'watch-export') {
    const list = watchlist();
    const status = $('#watchTransferStatus');
    if (!list.length) { if (status) status.textContent = '내보낼 보관 항목이 없습니다.'; announce('내보낼 보관 항목이 없습니다.'); }
    else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([watchExportJSON(list, DATA.window.to_week)], { type: 'application/json;charset=utf-8' }));
      a.download = 'genrank-watchlist.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      if (status) status.textContent = `보관 항목 ${list.length}개를 내보냈습니다.`;
      announce(`보관 항목 ${list.length}개를 JSON 파일로 내보냈습니다.`);
    }
  }
  if (kind === 'watch-import') $('#watchImportFile')?.click();
  if (kind === 'cmp-link' || kind === 'cmp-text') {
    const a = findExact(btn.dataset.a, btn.dataset.aCat), b = findExact(btn.dataset.b, btn.dataset.bCat);
    if (a && b) copyText(kind === 'cmp-link' ? compareURLFor(a, b) : compareText(a, b), btn,
      kind === 'cmp-link' ? '비교 주소' : '비교 텍스트',
      kind === 'cmp-link' ? '주소창 주소를 복사해 주세요' : '다시 눌러 주세요');
  }
});

function render() {
  renderExplorer();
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
  let table = '<tr><th scope="col"></th>' + MODELS.map(m => `<th scope="col">${esc(m.name)}</th>`).join('') + '</tr>';
  MODELS.forEach((m, i) => {
    table += `<tr><th scope="row">${esc(m.name)}</th>` + MODELS.map((_, j) => {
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
  const categoryFromHash = () => location.hash.startsWith('#/c/') ? safeDecode(location.hash.slice(4)) : '';
  const fromHash = categoryFromHash();
  if (DATA.categories.some(c => c.key === fromHash)) sel.value = fromHash;
  renderCategory();
  if (!render.controlsBound) { // 재시도로 render가 다시 돌아도 리스너·datalist가 겹치지 않게
    render.controlsBound = true;
    sel.addEventListener('change', () => { location.hash = '/c/' + encodeURIComponent(sel.value); renderCategory(true); });
    window.addEventListener('hashchange', () => {
      const key = categoryFromHash(); // 깨진 % 인코딩 해시에서도 URIError로 죽지 않는다
      if (DATA.categories.some(c => c.key === key) && sel.value !== key) { sel.value = key; renderCategory(true); }
    });
    $('#sortSelect').addEventListener('change', () => renderCategory(true));
    $('#supportFilter')?.addEventListener('change', () => renderCategory(true));
    $('#fragilityFilter')?.addEventListener('change', () => renderCategory(true));
  }

  renderWatchlist();
  let dl = $('#brandNames');
  if (!dl) { dl = document.createElement('datalist'); dl.id = 'brandNames'; document.body.appendChild(dl); }
  dl.innerHTML = [...new Set(ALL.map(x => x.row.name))].map(n => `<option value="${esc(n)}">`).join('');
  ['#heroBrand', '#brandInput', '#cmpA', '#cmpB', '#cmpC', '#cmpD'].forEach(sel => $(sel)?.setAttribute('list', 'brandNames'));
  renderRecent();
  const seenSel = $('#seenModel');
  if (seenSel && seenSel.options.length === 1) {
    MODELS.forEach((model, i) => seenSel.insertAdjacentHTML('beforeend', `<option value="${i}">${esc(model.name)}에서 봤어요</option>`));
    seenSel.addEventListener('change', () => { if ($('#brandInput').value.trim()) checkBrand(); });
  }
  const params = new URLSearchParams(location.search);
  if (params.get('brand')) {
    $('#brandInput').value = params.get('brand');
    const seenRaw = params.get('seen');
    const seen = validSeen(seenRaw === null || seenRaw.trim() === '' ? -1 : Number(seenRaw));
    if ($('#seenModel') && seen >= 0) $('#seenModel').value = String(seen);
    checkBrand(params.get('brand'), seen, params.get('cat') || undefined, { silent: true });
  }
  if (params.get('a') && params.get('b')) {
    $('#cmpA').value = params.get('a'); $('#cmpB').value = params.get('b');
    if ($('#cmpC')) $('#cmpC').value = params.get('c') || '';
    if ($('#cmpD')) $('#cmpD').value = params.get('d') || '';
    compareBrands(params.get('acat') || undefined, params.get('bcat') || undefined,
      { silent: true, catC: params.get('ccat') || undefined, catD: params.get('dcat') || undefined });
  }
}

function renderCategory(announceChange = false) {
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
  const minSupport = Number.isFinite(Number($('#supportFilter')?.value)) ? Number($('#supportFilter')?.value ?? 0) : 0;
  const maxFragility = Number.isFinite(Number($('#fragilityFilter')?.value)) ? Number($('#fragilityFilter')?.value ?? 100) : 100;
  items = items.filter(x => x.m.support >= minSupport && x.m.fragility <= maxFragility);
  const catConsensus = allItems.length ? Math.round(allItems.reduce((a, x) => a + x.m.consensus, 0) / allItems.length) : 0;
  $('#catMeta').innerHTML =
    `${esc(cat.name)} · 질문 ${cat.questions}개 · 브랜드 ${cat.brands}개 중 상위 ${allItems.length}개 · 조건에 맞는 후보 ${items.length}개 · 이 카테고리 평균 합의도 ${catConsensus} · ` +
    `<a href="c/${esc(cat.key)}/">이 카테고리 개별 페이지</a> · ` +
    `<a href="${esc(cat.url)}" target="_blank" rel="noopener">GenRank.com 원본 순위</a> · 측정 ${DATA.window.from_week}~${DATA.window.to_week}`;
  $('#catRows').innerHTML = items.length ? items.map(x => {
    const m = x.m, [vText, vCls] = verdict(m);
    return `<article class="brand-row">
      <div class="head"><span class="name">${x.row.rank}위 ${esc(x.row.name)}</span>
      <span><span class="badge ${vCls}">${vText}</span>
      <button type="button" class="alt-btn" data-brand="${esc(x.row.name)}" data-cat="${esc(x.cat.key)}">영수증 검사</button></span></div>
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
  if (announceChange) announce(`${cat.name} 카테고리, 조건에 맞는 후보 ${items.length}개, 평균 합의도 ${catConsensus}.`);
}

$('#brandBtn')?.addEventListener('click', () => checkBrand());
$('#heroCheck')?.addEventListener('submit', e => {
  const q = $('#heroBrand')?.value.trim();
  if (!q) return; // 빈 입력은 기본 동작(새로고침 없이 검사기로 이동)에 맡긴다
  e.preventDefault();
  const input = $('#brandInput'); if (input) input.value = q;
  document.querySelector('#checker')?.scrollIntoView({ behavior: scrollBehavior() });
  checkBrand(q);
});
$('#brandInput')?.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) checkBrand(); });
$('#cmpBtn')?.addEventListener('click', () => compareBrands());
[$('#cmpA'), $('#cmpB'), $('#cmpC'), $('#cmpD')].forEach(el => el?.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) compareBrands(); }));
// 검색칸을 비우면(x·Esc) 옛 영수증이 입력과 어긋나게 남지 않도록 지운다.
$('#brandInput')?.addEventListener('search', e => {
  if (!e.target.value) { $('#brandResult').hidden = true; try { history.replaceState(null, '', location.pathname + location.hash); } catch {} }
});
[$('#cmpA'), $('#cmpB'), $('#cmpC'), $('#cmpD')].forEach(el => el?.addEventListener('search', () => {
  if (!$('#cmpA').value || !$('#cmpB').value) $('#cmpResult').hidden = true;
}));
// 결과 전체가 aria-live로 쏟아지지 않게 끄고, announce() 요약만 읽힌다.
['#brandResult', '#cmpResult'].forEach(sel => $(sel)?.setAttribute('aria-live', 'off'));

// 전체 브랜드 탐색기: 조건 필터+정렬은 순수 함수로 분리해 테스트가
// 전 브랜드에서 대조한다. 표시는 상위 50개까지만 그려 DOM을 가볍게 둔다.
const EXPLORER_PRESETS = {
  safe: x => x.m.support >= 5 && x.m.fragility <= 10 && x.m.consensus >= 50,
  hidden: x => x.row.rank >= 11 && x.m.consensus >= 80,
  risk: x => x.m.fragility >= 40,
};
function explorerRows(items, { q = '', root = '', verdictText = '', minSupport = 0, sort = 'robust', limit = 50, preset = '' } = {}) {
  const query = normalizeName(q);
  const filtered = items.filter(x =>
    (!query || normalizeName(x.row.name).includes(query))
    && (!root || x.cat.rootName === root)
    && (!verdictText || verdict(x.m)[0] === verdictText)
    && x.m.support >= minSupport
    && (!EXPLORER_PRESETS[preset] || EXPLORER_PRESETS[preset](x)));
  const by = {
    robust: (a, b) => b.m.robustScore - a.m.robustScore || b.m.mean - a.m.mean,
    consensus: (a, b) => b.m.consensus - a.m.consensus || b.m.mean - a.m.mean,
    mean: (a, b) => b.m.mean - a.m.mean || b.m.consensus - a.m.consensus,
    support: (a, b) => b.m.support - a.m.support || b.m.robustScore - a.m.robustScore,
    fragility: (a, b) => a.m.fragility - b.m.fragility || b.m.robustScore - a.m.robustScore,
    rank: (a, b) => a.row.rank - b.row.rank || b.m.robustScore - a.m.robustScore,
  }[sort] || (() => 0);
  return { total: filtered.length, rows: [...filtered].sort(by).slice(0, limit) };
}
// 필터 결과 전체(표시 상한 50개와 무관)를 스프레드시트용 CSV로 만든다.
// 쉼표 든 브랜드명이 실측에 있어 모든 칸을 따옴표로 감싸고 내부 따옴표는 겹친다.
function explorerCSV(items) {
  const head = ['brand', 'root', 'category', 'rank', 'verdict', 'consensus', 'bias', 'support', 'meanRate', 'robustScore', 'fragility', 'guideLevel', 'expiry', 'mentions', 'trialsPerAI'];
  const rows = items.map(x => [x.row.name, x.cat.rootName, x.cat.name, x.row.rank, verdict(x.m)[0],
    x.m.consensus, x.m.bias, x.m.support, x.m.mean.toFixed(4), x.m.robustScore, x.m.fragility,
    decisionGuide(x).level, decisionGuide(x).expiryShort,
    x.m.mentions.join('·'), x.row.cells[0].trials]);
  return '\ufeff' + [head, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
}
function explorerRowHTML(x) {
  return `<tr><td class="bname"><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}#checker">${esc(x.row.name)}</a></td><td>${esc(x.cat.rootName)} · ${esc(x.cat.name)}</td><td>${x.row.rank}위</td><td>${esc(verdict(x.m)[0])}</td><td>${x.m.consensus}</td><td>${x.m.support}/6</td><td>${pct(x.m.mean)}</td><td>${x.m.robustScore}</td><td>${decisionGuide(x).expiryShort}</td><td class="rates">${x.m.mentions.join('·')}/${x.row.cells[0].trials}</td></tr>`;
}
// 탐색기 조건을 주소(?exq=&exroot=&exverdict=&exsupport=&exsort=&expreset=)에
// 담아 공유·새로고침 복원이 되게 한다. 주소에서 온 값은 허용 목록으로
// 거르고 길이도 제한해, 깨진 주소가 화면을 망가뜨리지 않게 한다.
const EXPLORER_SORTS = ['robust', 'consensus', 'mean', 'support', 'fragility', 'rank'];
function explorerStateFromParams(params) {
  const get = k => String(params.get(k) || '').slice(0, 60);
  const support = Number(params.get('exsupport'));
  const sort = get('exsort'), preset = get('expreset');
  return {
    q: get('exq'), root: get('exroot'), verdictText: get('exverdict'),
    minSupport: [4, 5, 6].includes(support) ? support : 0,
    sort: EXPLORER_SORTS.includes(sort) ? sort : 'robust',
    preset: EXPLORER_PRESETS[preset] ? preset : '',
  };
}
function explorerParamsFromState(state) {
  const params = new URLSearchParams();
  if (state.q) params.set('exq', state.q);
  if (state.root) params.set('exroot', state.root);
  if (state.verdictText) params.set('exverdict', state.verdictText);
  if (state.minSupport) params.set('exsupport', String(state.minSupport));
  if (state.sort && state.sort !== 'robust') params.set('exsort', state.sort);
  if (state.preset) params.set('expreset', state.preset);
  return params;
}
function currentExplorerState() {
  return {
    q: $('#explorerQ')?.value || '', root: $('#explorerRoot')?.value || '',
    verdictText: $('#explorerVerdict')?.value || '',
    minSupport: Number($('#explorerSupport')?.value || 0),
    sort: $('#explorerSort')?.value || 'robust',
    preset: document.querySelector('[data-explorer-preset][aria-pressed="true"]')?.dataset.explorerPreset || '',
  };
}
function syncExplorerURL(state) {
  try {
    const params = new URLSearchParams(location.search);
    for (const k of ['exq', 'exroot', 'exverdict', 'exsupport', 'exsort', 'expreset']) params.delete(k);
    for (const [k, v] of explorerParamsFromState(state)) params.set(k, v);
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  } catch {}
}
function applyExplorerState(state) {
  const set = (sel, value) => {
    const el = $(sel); if (!el) return;
    if (el.tagName === 'SELECT' && ![...el.options].some(o => o.value === String(value))) return;
    el.value = value;
  };
  set('#explorerQ', state.q); set('#explorerRoot', state.root);
  set('#explorerVerdict', state.verdictText); set('#explorerSupport', state.minSupport);
  set('#explorerSort', state.sort);
  document.querySelectorAll('[data-explorer-preset]').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.explorerPreset === state.preset)));
}
function renderExplorer() {
  const body = $('#explorerBody'); if (!body || !ALL.length) return;
  const state = currentExplorerState();
  const { total, rows } = explorerRows(ALL, state);
  syncExplorerURL(state);
  body.innerHTML = rows.length ? rows.map(explorerRowHTML).join('')
    : '<tr><td colspan="9">조건에 맞는 브랜드가 없습니다. 지지 AI나 판정 조건을 풀어 보세요.</td></tr>';
  const status = $('#explorerStatus');
  if (status) status.textContent = `조건에 맞는 브랜드 ${total.toLocaleString('ko-KR')}개 중 상위 ${rows.length}개를 보여줍니다. 원본 칸은 AI별 mentions 여섯 개와 AI당 trials입니다.`;
}
['#explorerQ', '#explorerRoot', '#explorerVerdict', '#explorerSupport', '#explorerSort'].forEach(sel => {
  const el = $(sel); if (!el) return;
  el.addEventListener('input', () => { if (ALL.length) renderExplorer(); else loadData(); });
  el.addEventListener('change', () => { if (ALL.length) renderExplorer(); else loadData(); });
});

$('#explorerCsv')?.addEventListener('click', () => {
  if (!ALL.length) { loadData(); return; }
  const { total, rows } = explorerRows(ALL, { ...currentExplorerState(), limit: ALL.length });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([explorerCSV(rows)], { type: 'text/csv;charset=utf-8' }));
  a.download = 'genrank-explorer.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  announce(`필터 결과 ${total}개를 CSV 파일로 내보냈습니다.`);
});

$('#explorerShare')?.addEventListener('click', e => {
  syncExplorerURL(currentExplorerState());
  const url = location.origin + location.pathname
    + (location.search || '') + '#explorer';
  copyText(url, e.currentTarget, '탐색 조건 주소');
});
// 주소로 들어온 탐색 조건은 데이터 도착 전에도 컨트롤에 먼저 복원한다.
applyExplorerState(explorerStateFromParams(new URLSearchParams(location.search)));

// 탐색기 프리셋: 같은 버튼을 다시 누르면 풀리고, 다른 프리셋을 누르면 교체된다.
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-explorer-preset]');
  if (!btn) return;
  const was = btn.getAttribute('aria-pressed') === 'true';
  document.querySelectorAll('[data-explorer-preset]').forEach(b =>
    b.setAttribute('aria-pressed', String(b === btn && !was)));
  if (ALL.length) renderExplorer(); else loadData();
});

// 히트맵 판정 필터: 고른 판정의 칸만 남기고 나머지는 흐리게 해,
// 1,440칸에서 "한 AI만 미는 브랜드가 어디 몰렸나"를 눈으로 찾게 한다.
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-heat-filter]');
  if (!btn) return;
  const want = btn.dataset.heatFilter;
  document.querySelectorAll('[data-heat-filter]').forEach(b =>
    b.setAttribute('aria-pressed', String(b === btn)));
  let shown = 0;
  document.querySelectorAll('table.heatmap td[data-verdict]').forEach(td => {
    const on = want === '전체' || td.dataset.verdict === want;
    td.classList.toggle('heat-dim', !on);
    if (on) shown++;
  });
  const status = document.querySelector('#heatFilterStatus');
  if (status) status.textContent = want === '전체' ? '' : `${want} ${shown}개만 표시 중`;
});

// 히트맵 행 정렬: 기본은 평균 합의도 높은 순(정적 HTML 순서)이고, 낮은 순·
// 분야·이름 순으로 행만 재배열한다. 칸 링크와 판정 필터 상태는 그대로 남는다.
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-heat-sort]');
  if (!btn) return;
  const mode = btn.dataset.heatSort;
  document.querySelectorAll('[data-heat-sort]').forEach(b =>
    b.setAttribute('aria-pressed', String(b === btn)));
  const rows = [...document.querySelectorAll('table.heatmap tr[data-heat-cat]')];
  if (!rows.length) return;
  const byName = (a, b) => (a.dataset.root + a.dataset.name).localeCompare(b.dataset.root + b.dataset.name, 'ko-KR');
  rows.sort((a, b) => mode === 'avg-asc'
    ? Number(a.dataset.avgConsensus) - Number(b.dataset.avgConsensus) || byName(a, b)
    : mode === 'root-name' ? byName(a, b)
    : Number(b.dataset.avgConsensus) - Number(a.dataset.avgConsensus) || byName(a, b));
  const parent = rows[0].parentNode;
  rows.forEach(r => parent.appendChild(r));
  const status = document.querySelector('#heatSortStatus');
  if (status) status.textContent = `${btn.textContent}으로 정렬됨`;
});

// 히트맵 1,440개 칸이 전부 Tab 정지점이면 키보드로는 페이지를 못 지난다.
// 칸 하나만 Tab으로 닿고, 방향키·Home·End로 칸 사이를 움직인다(roving tabindex).
function setupHeatmapKeyboard() {
  const table = document.querySelector('table.heatmap');
  if (!table) return;
  table.querySelectorAll('tr:first-child th').forEach(th => th.setAttribute('scope', 'col'));
  const region = table.closest('.table-scroll');
  if (region) region.setAttribute('aria-label', '전체 브랜드 합의도 히트맵 (좌우 스크롤 가능, 칸 이동은 방향키)');
  // 칸 링크는 이름만 실어 와서 같은 이름의 다른 카테고리 영수증이 열릴 수 있다.
  // 행 머리글의 카테고리 키를 링크에 붙여 클릭한 칸 그대로 검사하게 한다.
  table.querySelectorAll('tr').forEach(row => {
    const key = row.querySelector('th[scope="row"] a')?.getAttribute('href')?.match(/^c\/([^/]+)\//)?.[1];
    if (!key) return;
    row.querySelectorAll('td a').forEach(a => {
      try { const u = new URL(a.href); u.searchParams.set('cat', key); a.href = u.pathname + u.search + u.hash; } catch {}
    });
  });
  const links = [...table.querySelectorAll('td a')];
  if (!links.length) return;
  links.forEach((a, i) => a.tabIndex = i === 0 ? 0 : -1);
  table.addEventListener('keydown', e => {
    const cur = links.indexOf(document.activeElement);
    if (cur < 0) return;
    const cols = document.activeElement.closest('tr')?.querySelectorAll('td').length || 20;
    const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
    let next = null;
    if (move !== undefined) {
      // 행 끝에서 다음 행으로 넘어가지 않게 좌우 이동은 같은 행 안에서만
      if (Math.abs(move) === 1 && Math.floor((cur + move) / cols) !== Math.floor(cur / cols)) return;
      next = cur + move;
    } else if (e.key === 'Home') next = cur - (cur % cols);
    else if (e.key === 'End') next = cur - (cur % cols) + cols - 1;
    if (next === null || next < 0 || next >= links.length) return;
    e.preventDefault();
    links[cur].tabIndex = -1; links[next].tabIndex = 0; links[next].focus();
  });
  table.addEventListener('focusin', e => {
    const i = links.indexOf(e.target);
    if (i >= 0) links.forEach((a, j) => a.tabIndex = j === i ? 0 : -1);
  });
}
setupHeatmapKeyboard();

// 장 내비 스크롤스파이: 지금 읽는 장을 표시하고, 가로로 밀리는 모바일
// 내비 안에서 활성 장이 화면 밖에 남지 않게 내비만 옆으로 민다.
// (페이지 스크롤은 건드리지 않는다. 내비가 없으면 아무 일도 하지 않는다.)
function setupChapterNav() {
  const nav = document.querySelector('.chapternav');
  if (!nav || !('IntersectionObserver' in window)) return;
  const links = [...nav.querySelectorAll('a[href^="#"]')];
  const byTarget = new Map();
  for (const a of links) {
    const target = document.getElementById(a.hash.slice(1));
    if (target) byTarget.set(target, a);
  }
  if (!byTarget.size) return;
  let current = null;
  const setActive = a => {
    if (!a || a === current) return;
    current?.classList.remove('is-active');
    current?.removeAttribute('aria-current');
    current = a;
    a.classList.add('is-active');
    a.setAttribute('aria-current', 'true');
    const left = a.offsetLeft - (nav.clientWidth - a.offsetWidth) / 2;
    nav.scrollTo({ left: Math.max(0, left), behavior: scrollBehavior() });
  };
  // 화면 위쪽 띠(고정 내비 아래~상위 30%)에 장 구분선이 들어오면 그 장으로 본다.
  // 구분선 사이는 직전 장이 유지되므로 긴 섹션에서도 표시가 흔들리지 않는다.
  const io = new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) setActive(byTarget.get(e.target));
  }, { rootMargin: '-70px 0px -70% 0px' });
  byTarget.forEach((a, target) => io.observe(target));
  setActive(links[0]);
}
setupChapterNav();

let loadingData = false;
function loadData() {
  if (loadingData) return;
  loadingData = true;
  const status = $('#dataStatus');
  if (status && !DATA) status.textContent = '브랜드 검사 데이터를 불러오는 중입니다…';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  fetch('data/data.json' + (ASSET_V ? '?v=' + ASSET_V : ''), { signal: controller.signal })
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(d => {
      clearTimeout(timer);
      const shapeOk = Array.isArray(d.models) && d.models.length === 6
        && Array.isArray(d.categories) && d.categories.length
        && d.window?.from_week && d.window?.to_week
        && d.categories.every(cat => Array.isArray(cat.rows) && cat.rows.every(row =>
          typeof row.name === 'string' && Array.isArray(row.cells) && row.cells.length === 6
          && row.cells.every(c => Number.isFinite(c.mentions) && Number.isFinite(c.trials))));
      if (!shapeOk) throw new Error('unexpected data shape');
      DATA = d; MODELS = d.models;
      ALL = d.categories.flatMap(cat => cat.rows.map(row => ({ cat, row, m: metrics(row) })));
      for (const cat of d.categories) {
        const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => b.m.adjScore - a.m.adjScore || b.m.mean - a.m.mean);
        items.forEach((x, i) => { x.adjRank = i + 1; x.adjGap = x.adjRank - x.row.rank; });
      }
      if (status) {
        const ageDays = Math.floor((Date.now() - new Date(d.collectedAt)) / 864e5);
        status.textContent = ageDays > 14
          ? `주의: 이 데이터는 ${ageDays}일 전에 수집됐습니다. 최신 추천과 다를 수 있으니 수집일을 확인하세요.`
          : '';
      }
      try { render(); }
      catch { if (status) status.textContent = '데이터는 불러왔지만 화면 일부를 그리지 못했습니다. 새로고침해 주세요.'; }
      if (pendingAction) { const run = pendingAction; pendingAction = null; run(); }
    })
    .catch(() => {
      clearTimeout(timer);
      if (status) status.innerHTML = '브랜드 검사 데이터를 불러오지 못했습니다. 아래 정적 분석은 그대로 볼 수 있습니다. <button type="button" class="alt-btn" id="retryLoad">다시 불러오기</button>';
      $('#retryLoad')?.addEventListener('click', loadData);
    })
    .finally(() => { loadingData = false; });
}
// 초기 로딩 경량화: 정적 본문만 읽는 방문자에게 839KB 데이터를 강제하지 않는다.
// 브랜드 주소로 들어왔거나 검사기를 만지면 즉시, 아니면 유휴 시점에 불러온다.
(function scheduleLoad() {
  const params = new URLSearchParams(location.search);
  if (params.get('brand') || params.get('a')
    || ['exq', 'exroot', 'exverdict', 'exsupport', 'exsort', 'expreset'].some(k => params.get(k))) { loadData(); return; }
  const kick = () => loadData();
  ['#heroBrand', '#brandInput', '#cmpA', '#cmpB', '#pasteInput', '#catSelect', '#brandBtn', '#cmpBtn', '#pasteBtn', '#pasteExample'].forEach(sel => {
    const el = $(sel);
    el?.addEventListener('focus', kick, { once: true });
    el?.addEventListener('pointerdown', kick, { once: true });
  });
  if ('requestIdleCallback' in window) requestIdleCallback(kick, { timeout: 3000 });
  else setTimeout(kick, 1200);
})();
// "/" 키로 검사 입력으로 바로 이동 (입력 중·조합 중·단축키 조합일 때는 제외)
document.addEventListener('keydown', e => {
  const active = document.activeElement;
  if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing
      && !/INPUT|SELECT|TEXTAREA/.test(active?.tagName || '') && !active?.isContentEditable) {
    e.preventDefault(); $('#brandInput')?.focus();
  }
});

// 내 AI 프로필 탭: 고른 AI를 이 브라우저에만 기억하고, 방향키로도 이동한다.
(function setupMyAI() {
  const tabs = [...document.querySelectorAll('.myai-tab')];
  if (!tabs.length) return;
  const select = (idx, focus = false) => {
    tabs.forEach((t, j) => {
      const on = j === idx;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    });
    storageSet('genrank-my-ai', idx);
    if (focus) tabs[idx].focus();
  };
  tabs.forEach((t, j) => {
    t.addEventListener('click', () => select(j));
    t.addEventListener('keydown', e => {
      const move = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (move === undefined) return;
      e.preventDefault();
      select((j + move + tabs.length) % tabs.length, true);
    });
  });
  const saved = Number(storageGet('genrank-my-ai', 0));
  select(Number.isInteger(saved) && saved >= 0 && saved < tabs.length ? saved : 0);
})();

// 60초 가이드 투어: 핵심 발견을 순서대로 짚어 준다. 심사자가 짧은 시간에
// 검사·흔들림·킹메이커·점수감사를 실제로 만져보게 하는 동선이다.
(function setupTour() {
  const btn = document.getElementById('tourBtn');
  if (!btn) return;
  const steps = [
    ['#checker', '1. 브랜드 검사', '브랜드 이름 하나를 넣으면 여섯 AI 합의인지 한 AI 독주인지 영수증으로 찍어줍니다. 예시 칩을 눌러 바로 볼 수도 있습니다.'],
    ['#my-ai', '2. 내 AI 프로필', '평소 쓰는 AI를 고르면 그 AI의 교차 확인율과 독주를 개인 기준으로 보여줍니다.'],
    ['#shake', '3. 흔들림 검증', '한 AI만 미는 브랜드는 다음 주 순위가 약 8배 더 흔들렸습니다. 판정이 장식이 아니라는 증거입니다.'],
    ['#kingmaker', '4. 킹메이커', 'AI 하나를 빼면 카테고리 1위가 몇 곳 바뀌는지 재는 반사실 검사입니다.'],
    ['#score-audit', '5. 공식 점수 감사', '1위는 가장 많이 언급된 브랜드가 아닙니다. 어느 AI가 밀었는지가 순위를 바꿉니다.'],
  ];
  let idx = -1, bar = null;
  const clearHi = () => document.querySelectorAll('.tour-highlight').forEach(el => el.classList.remove('tour-highlight'));
  const close = () => { clearHi(); bar?.remove(); bar = null; idx = -1; btn.focus(); };
  const show = next => {
    idx = next;
    if (idx < 0 || idx >= steps.length) { close(); return; }
    const [sel, title, body] = steps[idx];
    const target = document.querySelector(sel);
    clearHi(); target?.classList.add('tour-highlight');
    target?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'tour-bar'; bar.setAttribute('role', 'dialog'); bar.setAttribute('aria-label', '60초 가이드 투어');
      document.body.appendChild(bar);
    }
    bar.innerHTML = `<span class="tour-step">${idx + 1} / ${steps.length}</span><p><strong>${title}</strong> — ${body}</p>
      <div class="tour-actions">
        <button type="button" data-tour="close">닫기</button>
        ${idx > 0 ? '<button type="button" data-tour="prev">이전</button>' : ''}
        <button type="button" data-tour="next">${idx === steps.length - 1 ? '마치기' : '다음'}</button>
      </div>`;
    bar.querySelector('[data-tour="next"]')?.focus({ preventScroll: true });
    announce(`${title}. ${body}`);
  };
  btn.addEventListener('click', () => show(0));
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-tour]');
    if (!t || !bar) return;
    if (t.dataset.tour === 'next') show(idx + 1);
    else if (t.dataset.tour === 'prev') show(idx - 1);
    else close();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && bar) close(); });
})();

// 오프라인 재방문: 서비스워커가 본문·데이터를 캐시해, 연결이 끊겨도
// 마지막 측정으로 검사할 수 있게 한다. 실패해도 본 기능에는 영향 없다.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
