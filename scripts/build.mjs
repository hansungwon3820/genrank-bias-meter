// 정적 빌드: data/data.json 실제 데이터만으로 루트 index.html(본문 포함),
// 카테고리 72개 개별 페이지(c/{key}/), sitemap.xml, robots.txt를 생성한다.
// 검색엔진·심사위원이 첫 HTML에서 바로 내용을 읽을 수 있게 하는 것이 목적.
// 실행: node scripts/build.mjs
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://hansungwon3820.github.io/genrank-bias-meter/';
const DATA = JSON.parse(readFileSync(join(root, 'data/data.json'), 'utf8'));
const MODELS = DATA.models;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = r => Math.round(r * 100) + '%';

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
  return { rates, mentions, totalM, consensus, bias, support, topIdx, topShare: shares[topIdx], mean: rates.reduce((a, b) => a + b, 0) / n };
}
function verdict(m) {
  if (m.topShare >= 0.5 && m.support <= 2) return ['한 AI만 밉니다', 'b-red'];
  if (m.consensus >= 80 && m.support === 6) return ['여섯 AI 합의', 'b-green'];
  if (m.support >= 5) return ['대체로 합의', 'b-green'];
  if (m.bias >= 35) return ['한쪽으로 쏠림', 'b-amber'];
  return ['의견 갈림', 'b-amber'];
}
const ALL = DATA.categories.flatMap(cat => cat.rows.map(row => ({ cat, row, m: metrics(row) })));
const solo = ALL.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8)
  .sort((a, b) => b.m.topShare - a.m.topShare);
const consensusList = ALL.filter(x => x.m.consensus >= 80 && x.m.support === 6 && Math.min(...x.m.rates) >= 0.3)
  .sort((a, b) => b.m.mean - a.m.mean);
const avgConsensus = Math.round(ALL.reduce((a, x) => a + x.m.consensus, 0) / ALL.length);
const W = DATA.window;

function gaugeSVG(value, color) {
  const angle = Math.PI * (1 - Math.min(100, value) / 100);
  const x = 60 + 44 * Math.cos(angle), y = 56 - 44 * Math.sin(angle);
  return `<svg width="120" height="64" viewBox="0 0 120 64" role="img" aria-label="${value}"><path d="M12 56 A48 48 0 0 1 108 56" fill="none" stroke="#e3d9c3" stroke-width="9"/><line x1="60" y1="56" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${color}" stroke-width="3"/><circle cx="60" cy="56" r="5" fill="#1c1a15"/></svg>`;
}
function barsHTML(m, mode) {
  return '<div class="bars">' + MODELS.map((model, i) => {
    const r = m.rates[i];
    const cls = mode === 'solo' && i === m.topIdx ? 'hot' : (mode === 'consensus' ? 'calm' : '');
    return `<div class="bar-row"><span class="m">${esc(model.name)}</span><span class="bar-track"><span class="bar-fill ${cls}" style="width:${Math.min(100, r * 100)}%"></span></span><span class="v">${pct(r)}</span></div>`;
  }).join('') + '</div>';
}
function cardHTML(item, mode, prefix = '') {
  const m = item.m, [vText, vCls] = verdict(m);
  return `<article class="solo"><div class="name">${esc(item.row.name)}</div>
<div class="cat">${esc(item.cat.rootName)} · <a href="${prefix}c/${esc(item.cat.key)}/">${esc(item.cat.name)}</a> ${item.row.rank}위 · <a href="${esc(item.cat.url)}" target="_blank" rel="noopener">GenRank.com에서 보기</a></div>
<div class="verdict"><span class="badge ${vCls}">${vText}</span> <span class="badge">합의도 ${m.consensus}</span> <span class="badge">편향도 ${m.bias}</span> <span class="badge">지지 ${m.support}/6</span></div>
${barsHTML(m, mode)}</article>`;
}
function corr(xs, ys) {
  const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); dx += (xs[i] - mx) ** 2; dy += (ys[i] - my) ** 2; }
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
}
const series = MODELS.map((_, i) => ALL.map(x => x.m.rates[i]));
let corrTable = '<tr><th></th>' + MODELS.map(m => `<th>${esc(m.name)}</th>`).join('') + '</tr>';
MODELS.forEach((m, i) => {
  corrTable += `<tr><th>${esc(m.name)}</th>` + MODELS.map((_, j) => {
    if (i === j) return '<td>—</td>';
    const c = corr(series[i], series[j]);
    const bg = c >= 0.7 ? '#dcead9' : c >= 0.45 ? '#f3e8c8' : '#f2d7d2';
    return `<td style="background:${bg}">${c.toFixed(2)}</td>`;
  }).join('') + '</tr>';
});
const modelCards = MODELS.map((model, i) => {
  const avgRate = series[i].reduce((a, b) => a + b, 0) / series[i].length;
  const soloPush = ALL.filter(x => x.m.topIdx === i && x.m.topShare >= 0.5 && x.m.totalM >= 8).length;
  const others = MODELS.map((_, j) => j).filter(j => j !== i);
  const closest = others.reduce((best, j) => corr(series[i], series[j]) > corr(series[i], series[best]) ? j : best, others[0]);
  return `<article class="solo"><div class="name">${esc(model.name)}</div><div class="cat">${esc(model.provider)} · 패널 가중치 ${model.weight}</div>
<div class="verdict">평균 언급률 <strong>${pct(avgRate)}</strong> · 혼자 미는 브랜드 <strong>${soloPush}개</strong><br>가장 닮은 AI: <strong>${esc(MODELS[closest].name)}</strong> (상관 ${corr(series[i], series[closest]).toFixed(2)})</div></article>`;
}).join('\n');

const gauges = [
  [avgConsensus, '전체 평균 합의도', '#c47b12'],
  [solo.length, '한 AI만 미는 브랜드', '#b3372a'],
  [consensusList.length, '여섯 AI 합의 브랜드', '#2e7d4f'],
  [DATA.categories.length, '잰 카테고리', '#1c1a15'],
].map(([v, lab, color]) => `<div class="gauge"><div class="num">${v}</div>${gaugeSVG(v, color)}<div class="lab">${lab}</div></div>`).join('\n');

// 카테고리 색인 (분야별 그룹)
const roots = [...new Map(DATA.categories.map(c => [c.rootName, DATA.categories.filter(x => x.rootName === c.rootName)])).entries()];
const catIndex = roots.map(([rootName, cats]) =>
  `<div class="cat-group"><h3>${esc(rootName)}</h3><ul>${cats.map(c => {
    const items = ALL.filter(x => x.cat.key === c.key);
    const avg = Math.round(items.reduce((a, x) => a + x.m.consensus, 0) / items.length);
    return `<li><a href="c/${esc(c.key)}/">${esc(c.name)}</a> <span class="cat-avg">평균 합의도 ${avg}</span></li>`;
  }).join('')}</ul></div>`).join('\n');

const topSoloNames = solo.slice(0, 3).map(x => `${x.row.name}(${MODELS[x.m.topIdx].name} ${pct(x.m.topShare)})`).join(', ');
const topConsNames = consensusList.slice(0, 3).map(x => x.row.name).join(', ');
const desc = `AI가 추천한 브랜드, 사기 전에 10초 검사. 여섯 AI(ChatGPT·네이버 AI 브리핑·Claude·Gemini·구글 AI 개요·네이버 AI탭)의 브랜드 추천 합의도·편향도를 GenRank.com 데이터로 잽니다. 카테고리 ${DATA.categories.length}개·브랜드 ${ALL.length}개, 전체 평균 합의도 ${avgConsensus}, 한 AI만 미는 브랜드 ${solo.length}개. 출처: GenRank.com`;

const indexHTML = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI 추천 편향 계기판 — AI가 추천한 브랜드, 사기 전에 10초 검사</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${BASE}">
<meta property="og:title" content="AI 추천 편향 계기판 — 사기 전에 10초 검사">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${BASE}">
<meta property="og:image" content="${BASE}og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="stylesheet" href="style.css">
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'WebApplication',
  name: 'AI 추천 편향 계기판', url: BASE, applicationCategory: 'UtilitiesApplication',
  description: desc, inLanguage: 'ko',
  creator: { '@type': 'Person', name: '한승원' },
})}</script>
</head>
<body>
<header class="top">
  <div class="wrap">
    <p class="kicker">GENRANK.COM 개발 트랙 · 출처: GenRank.com</p>
    <h1>AI 추천 편향 계기판</h1>
    <p class="lede"><strong>AI가 추천한 그 브랜드, 사기 전에 10초 검사.</strong> ChatGPT·네이버 AI 브리핑·Claude·Gemini·구글 AI 개요·네이버 AI탭, 여섯 AI가 같은 브랜드를 다 미는지, 한 AI만 미는지를 재서 <strong>구매 전 검증 영수증</strong>으로 보여줍니다. AI 답변 보고 사려는 사람을 위한 검사입니다.</p>
    <p class="meta" id="metaLine">측정 구간 ${W.from_week} ~ ${W.to_week} (최근 4주) · 카테고리 ${DATA.categories.length}개 · 브랜드 ${ALL.length}개 · 방법론 v${DATA.methodology}</p>
  </div>
</header>

<main class="wrap">
  <section class="checker" aria-label="브랜드 검사">
    <h2>내가 본 그 브랜드, 검사하기</h2>
    <p class="hint">브랜드 이름을 넣으면 여섯 AI의 언급률과 판정을 영수증 카드로 찍어줍니다. 영수증 주소와 텍스트를 복사해 공유할 수 있습니다.</p>
    <div class="searchrow">
      <input id="brandInput" type="search" placeholder="예: 푸들, 맘스터치, 레고" autocomplete="off">
      <button id="brandBtn" type="button">검사</button>
    </div>
    <div id="brandResult" class="brand-result" hidden></div>
  </section>

  <section class="compare" aria-label="두 브랜드 비교">
    <h2>뭘 살까 — 두 브랜드 비교</h2>
    <p class="hint">후보 두 개를 넣으면 합의도·지지 AI·편향도를 맞붙여 보여줍니다.</p>
    <div class="searchrow compare-row">
      <input id="cmpA" type="search" placeholder="브랜드 A" autocomplete="off">
      <span class="vs">VS</span>
      <input id="cmpB" type="search" placeholder="브랜드 B" autocomplete="off">
      <button id="cmpBtn" type="button">비교</button>
    </div>
    <div id="cmpResult" class="brand-result" hidden></div>
  </section>

  <section aria-label="전체 계기">
    <div class="gauges" id="gauges">
${gauges}
    </div>
    <p class="hint" style="margin-top:14px">여섯 AI의 전체 평균 합의도는 <strong>${avgConsensus}</strong>입니다. 생각보다 자주 갈립니다. 한 AI만 미는 브랜드는 ${solo.length}개(예: ${esc(topSoloNames)}), 여섯 AI가 합의한 브랜드는 ${consensusList.length}개(예: ${esc(topConsNames)})입니다.</p>
  </section>

  <section aria-label="한 AI만 미는 브랜드">
    <div class="sec-head">
      <h2>한 AI만 미는 브랜드</h2>
      <p>전체 언급의 절반 이상이 한 AI에서 나온 브랜드입니다. 그 AI 답변만 보고 샀다면, 다른 AI들은 동의하지 않았을 수 있습니다.</p>
    </div>
    <div id="soloList" class="solo-list">
${solo.slice(0, 9).map(x => cardHTML(x, 'solo')).join('\n')}
    </div>
  </section>

  <section aria-label="여섯 AI가 합의한 브랜드">
    <div class="sec-head">
      <h2>여섯 AI가 합의한 브랜드</h2>
      <p>합의도 80 이상, 여섯 AI 모두 언급률 30% 이상인 브랜드입니다.</p>
    </div>
    <div id="consensusList" class="solo-list">
${consensusList.slice(0, 9).map(x => cardHTML(x, 'consensus')).join('\n')}
    </div>
  </section>

  <section aria-label="AI끼리 얼마나 닮았나">
    <div class="sec-head">
      <h2>AI끼리 얼마나 닮았나</h2>
      <p>모든 브랜드의 AI별 언급률을 놓고 두 AI의 상관계수를 계산했습니다. 1에 가까울수록 같은 브랜드를 밉니다.</p>
    </div>
    <div class="table-scroll"><table id="corrTable" class="corr">${corrTable}</table></div>
    <div id="modelCards" class="model-cards">
${modelCards}
    </div>
  </section>

  <section aria-label="카테고리별 계기판" id="categories">
    <div class="sec-head">
      <h2>카테고리별 계기판</h2>
      <p>${roots.length}개 분야 ${DATA.categories.length}개 카테고리마다 개별 페이지가 있습니다. 카테고리를 고르면 상위 브랜드마다 AI별 언급률과 합의도·편향도가 나옵니다.</p>
    </div>
    <div class="cat-controls">
      <select id="catSelect" aria-label="카테고리 선택">${DATA.categories.map(c => `<option value="${esc(c.key)}">${esc(c.rootName)} · ${esc(c.name)}</option>`).join('')}</select>
      <select id="sortSelect" aria-label="정렬">
        <option value="rank">순위순</option>
        <option value="consensus">합의도 높은순</option>
        <option value="bias">편향도 높은순</option>
      </select>
    </div>
    <p class="cat-meta" id="catMeta"></p>
    <div id="catRows"></div>
    <div class="cat-index">
${catIndex}
    </div>
  </section>

  <section aria-label="매주 갱신">
    <div class="sec-head">
      <h2>측정은 매주 갱신됩니다</h2>
      <p>지금 영수증의 측정 구간은 ${W.from_week} ~ ${W.to_week}입니다. GenRank.com 측정이 새 주로 넘어가면 데이터를 다시 수집해 영수증을 새로 찍습니다. 지난주와 합의도가 바뀐 브랜드는 데이터가 두 주치 쌓이는 대로 이 자리에 변동으로 표시합니다. 사기 직전에 다시 검사하면 그때의 바늘을 볼 수 있습니다.</p>
    </div>
  </section>

  <section class="method" aria-label="지표 설명">
    <h2>바늘 읽는 법</h2>
    <dl>
      <dt>언급률</dt><dd>최근 4주, 그 카테고리 질문에 그 AI가 답한 횟수 중 브랜드가 나온 비율입니다. GenRank.com API의 카테고리 매트릭스(mentions/trials)에서 가져왔습니다.</dd>
      <dt>합의도 (0~100)</dt><dd>100 × (1 − (최고 언급률 − 최저 언급률) ÷ (최고 + 최저)). 여섯 AI의 언급률이 고를수록 100에 가깝습니다.</dd>
      <dt>편향도 (0~100)</dt><dd>언급이 한 AI에 몰린 정도입니다. AI별 언급 비중의 허핀달 지수를 정규화했습니다. 한 AI가 전부 밀면 100, 여섯이 똑같이 밀면 0입니다.</dd>
      <dt>지지 AI</dt><dd>언급률 10% 이상인 AI 수입니다. 6곳 중 몇 곳이 이 브랜드를 실제로 꺼내는지 봅니다.</dd>
      <dt>주의</dt><dd>합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI 추천 순위는 품질·판매 순위가 아닙니다. 이 계기판은 "AI들이 같은 말을 하는가"만 잽니다.</dd>
    </dl>
  </section>
</main>

<footer class="wrap foot">
  <p>출처: <a href="https://www.genrank.com/ko-kr/contest" target="_blank" rel="noopener">GenRank.com</a> · 데이터는 빌드 시점에 API로 수집해 저장했고, 새 주 측정이 나오면 다시 수집합니다.</p>
  <p id="footMeta">AI 패널: ${MODELS.map(m => esc(m.name)).join(', ')}</p>
</footer>
<script src="app.js"></script>
</body>
</html>
`;
writeFileSync(join(root, 'index.html'), indexHTML);

// 카테고리 개별 페이지
rmSync(join(root, 'c'), { recursive: true, force: true });
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const avg = Math.round(items.reduce((a, x) => a + x.m.consensus, 0) / items.length);
  const soloInCat = items.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8);
  const mostConsensus = [...items].sort((a, b) => b.m.consensus - a.m.consensus || b.m.mean - a.m.mean)[0];
  const mostBiased = [...items].sort((a, b) => b.m.bias - a.m.bias)[0];
  const top3 = items.slice(0, 3).map(x => x.row.name).join(', ');
  const cdesc = `${cat.name} 카테고리에서 여섯 AI(ChatGPT·네이버 AI 브리핑·Claude·Gemini·구글 AI 개요·네이버 AI탭)는 같은 브랜드를 미는가. 상위 브랜드 ${top3} 등 ${items.length}개의 합의도·편향도·지지 AI. 이 카테고리 평균 합의도 ${avg}, 한 AI만 미는 브랜드 ${soloInCat.length}개. 측정 ${W.from_week}~${W.to_week}, 출처: GenRank.com`;
  const rows = items.map(x => {
    const m = x.m, [vText, vCls] = verdict(m);
    return `<tr><td>${x.row.rank}</td><td class="bname"><a href="../../?brand=${encodeURIComponent(x.row.name)}">${esc(x.row.name)}</a></td><td><span class="badge ${vCls}">${vText}</span></td><td>${m.consensus}</td><td>${m.bias}</td><td>${m.support}/6</td><td>${pct(m.mean)}</td><td class="rates">${m.rates.map(pct).join(' · ')}</td></tr>`;
  }).join('\n');
  const related = DATA.categories.filter(c => c.rootName === cat.rootName && c.key !== cat.key);
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(cat.name)} AI 추천 합의도 — 여섯 AI는 같은 브랜드를 미는가 | AI 추천 편향 계기판</title>
<meta name="description" content="${esc(cdesc)}">
<link rel="canonical" href="${BASE}c/${esc(cat.key)}/">
<meta property="og:title" content="${esc(cat.name)} AI 추천 합의도 | AI 추천 편향 계기판">
<meta property="og:description" content="${esc(cdesc)}">
<meta property="og:type" content="article">
<meta property="og:url" content="${BASE}c/${esc(cat.key)}/">
<meta property="og:image" content="${BASE}og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="stylesheet" href="../../style.css">
</head>
<body>
<header class="top"><div class="wrap">
<p class="kicker"><a href="../../">AI 추천 편향 계기판</a> · ${esc(cat.rootName)} · 출처: GenRank.com</p>
<h1>${esc(cat.name)}, 여섯 AI는 같은 브랜드를 미는가</h1>
<p class="lede">AI가 ${esc(cat.name)}에서 추천한 브랜드, 사기 전에 검사하세요. 이 카테고리 평균 합의도는 <strong>${avg}</strong>, 한 AI만 미는 브랜드는 <strong>${soloInCat.length}개</strong>입니다. 가장 합의된 브랜드는 ${esc(mostConsensus.row.name)}(합의도 ${mostConsensus.m.consensus}), 가장 쏠린 브랜드는 ${esc(mostBiased.row.name)}(편향도 ${mostBiased.m.bias})입니다.</p>
<p class="meta">측정 구간 ${W.from_week} ~ ${W.to_week} (최근 4주) · 질문 ${cat.questions}개 · 브랜드 ${cat.brands}개 중 상위 ${items.length}개 · <a href="${esc(cat.url)}" target="_blank" rel="noopener">GenRank.com 원본 순위</a></p>
</div></header>
<main class="wrap">
<section aria-label="${esc(cat.name)} 브랜드 표">
<h2>${esc(cat.name)} 상위 브랜드 합의도·편향도</h2>
<p class="hint">브랜드 이름을 누르면 구매 전 검증 영수증을 바로 찍어줍니다. AI별 언급률은 ${MODELS.map(m => esc(m.name)).join(' · ')} 순서입니다.</p>
<div class="table-scroll"><table class="corr cat-table">
<tr><th>순위</th><th>브랜드</th><th>판정</th><th>합의도</th><th>편향도</th><th>지지 AI</th><th>평균 언급률</th><th>AI별 언급률</th></tr>
${rows}
</table></div>
<p class="hint" style="margin-top:14px">합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI 추천 순위는 품질·판매 순위가 아니며, 이 계기판은 "AI들이 같은 말을 하는가"만 잽니다.</p>
</section>
<section aria-label="관련 카테고리">
<h2>${esc(cat.rootName)}의 다른 카테고리</h2>
<div class="cat-group"><ul>${related.map(c => `<li><a href="../${esc(c.key)}/">${esc(c.name)}</a></li>`).join('')}</ul></div>
<p><a href="../../#categories">전체 ${DATA.categories.length}개 카테고리 보기</a> · <a href="../../">브랜드 검사하기</a></p>
</section>
</main>
<footer class="wrap foot">
<p>출처: <a href="https://www.genrank.com/ko-kr/contest" target="_blank" rel="noopener">GenRank.com</a> · 측정 ${W.from_week}~${W.to_week} · AI 패널: ${MODELS.map(m => esc(m.name)).join(', ')}</p>
</footer>
</body>
</html>
`;
  mkdirSync(join(root, 'c', cat.key), { recursive: true });
  writeFileSync(join(root, 'c', cat.key, 'index.html'), html);
}

// sitemap + robots
const lastmod = DATA.collectedAt.slice(0, 10);
const urls = [BASE, ...DATA.categories.map(c => `${BASE}c/${c.key}/`)];
writeFileSync(join(root, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  urls.map(u => `<url><loc>${u}</loc><lastmod>${lastmod}</lastmod></url>`).join('\n') + '\n</urlset>\n');
writeFileSync(join(root, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${BASE}sitemap.xml\n`);

console.log(`built: index.html, c/ x${DATA.categories.length}, sitemap(${urls.length} urls), robots.txt`);
console.log(`avgConsensus=${avgConsensus} solo=${solo.length} consensus=${consensusList.length} brands=${ALL.length}`);
