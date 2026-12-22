'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pct = r => Math.round(r * 100) + '%';

let DATA = null, MODELS = [], ALL = []; // ALL: 브랜드-카테고리 행 + 지표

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
  return { rates, mentions, totalM, consensus, bias, support, topIdx, topShare: shares[topIdx], mean: rates.reduce((a,b)=>a+b,0)/n };
}

function verdict(m) {
  if (m.topShare >= 0.5 && m.support <= 2) return ['한 AI만 밉니다', 'b-red'];
  if (m.consensus >= 80 && m.support === 6) return ['여섯 AI 합의', 'b-green'];
  if (m.support >= 5) return ['대체로 합의', 'b-green'];
  if (m.bias >= 35) return ['한쪽으로 쏠림', 'b-amber'];
  return ['의견 갈림', 'b-amber'];
}

function gaugeSVG(value, color) {
  // 반원 계기: 0~100
  const angle = Math.PI * (1 - value / 100);
  const x = 60 + 44 * Math.cos(angle), y = 56 - 44 * Math.sin(angle);
  return `<svg width="120" height="64" viewBox="0 0 120 64" role="img" aria-label="${value}">
    <path d="M12 56 A48 48 0 0 1 108 56" fill="none" stroke="#e3d9c3" stroke-width="9"/>
    <line x1="60" y1="56" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${color}" stroke-width="3"/>
    <circle cx="60" cy="56" r="5" fill="#1c1a15"/></svg>`;
}

function barsHTML(m, mode) {
  return '<div class="bars">' + MODELS.map((model, i) => {
    const r = m.rates[i];
    const cls = mode === 'solo' && i === m.topIdx ? 'hot' : (mode === 'consensus' ? 'calm' : '');
    return `<div class="bar-row"><span class="m">${esc(model.name)}</span>
      <span class="bar-track"><span class="bar-fill ${cls}" style="width:${Math.min(100, r * 100)}%"></span></span>
      <span class="v">${pct(r)}</span></div>`;
  }).join('') + '</div>';
}

function cardHTML(item, mode) {
  const m = item.m, [vText, vCls] = verdict(m);
  return `<article class="solo">
    <div class="name">${esc(item.row.name)}</div>
    <div class="cat">${esc(item.cat.rootName)} · ${esc(item.cat.name)} ${item.row.rank}위 ·
      <a href="${esc(item.cat.url)}" target="_blank" rel="noopener">GenRank.com에서 보기</a></div>
    <div class="verdict"><span class="badge ${vCls}">${vText}</span>
      <span class="badge">합의도 ${m.consensus}</span><span class="badge">편향도 ${m.bias}</span>
      <span class="badge">지지 ${m.support}/6</span></div>
    ${barsHTML(m, mode)}
  </article>`;
}

function corr(xs, ys) {
  const n = xs.length, mx = xs.reduce((a,b)=>a+b,0)/n, my = ys.reduce((a,b)=>a+b,0)/n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { num += (xs[i]-mx)*(ys[i]-my); dx += (xs[i]-mx)**2; dy += (ys[i]-my)**2; }
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
}

function render() {
  const w = DATA.window;
  $('#metaLine').textContent =
    `측정 구간 ${w.from_week} ~ ${w.to_week} (최근 4주) · 카테고리 ${DATA.categories.length}개 · 브랜드 ${ALL.length}개 · 방법론 v${DATA.methodology}`;
  $('#footMeta').textContent = `수집: ${new Date(DATA.collectedAt).toLocaleString('ko-KR')} · AI 패널: ${MODELS.map(m=>m.name).join(', ')}`;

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
  ].map(([v, lab, color]) => `<div class="gauge"><div class="num">${v}</div>${gaugeSVG(Math.min(100, v), color)}<div class="lab">${lab}</div></div>`).join('');

  $('#soloList').innerHTML = solo.slice(0, 9).map(x => cardHTML(x, 'solo')).join('') ||
    '<p class="empty">조건에 맞는 브랜드가 없습니다.</p>';
  $('#consensusList').innerHTML = consensus.slice(0, 9).map(x => cardHTML(x, 'consensus')).join('') ||
    '<p class="empty">조건에 맞는 브랜드가 없습니다.</p>';

  // AI 쌍 상관계수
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

  // AI별 성향
  $('#modelCards').innerHTML = MODELS.map((model, i) => {
    const avgRate = series[i].reduce((a,b)=>a+b,0) / series[i].length;
    const soloPush = ALL.filter(x => x.m.topIdx === i && x.m.topShare >= 0.5 && x.m.totalM >= 8).length;
    const others = MODELS.map((_, j) => j).filter(j => j !== i);
    const closest = others.reduce((best, j) => corr(series[i], series[j]) > corr(series[i], series[best]) ? j : best, others[0]);
    return `<article class="solo"><div class="name">${esc(model.name)}</div>
      <div class="cat">${esc(model.provider)} · 패널 가중치 ${model.weight}</div>
      <div class="verdict">평균 언급률 <strong>${pct(avgRate)}</strong> · 혼자 미는 브랜드 <strong>${soloPush}개</strong><br>
      가장 닮은 AI: <strong>${esc(MODELS[closest].name)}</strong> (상관 ${corr(series[i], series[closest]).toFixed(2)})</div></article>`;
  }).join('');

  // 카테고리 선택
  const sel = $('#catSelect');
  sel.innerHTML = DATA.categories.map(c => `<option value="${esc(c.key)}">${esc(c.rootName)} · ${esc(c.name)}</option>`).join('');
  const fromHash = decodeURIComponent(location.hash.replace('#/c/', ''));
  if (DATA.categories.some(c => c.key === fromHash)) sel.value = fromHash;
  renderCategory();
  sel.addEventListener('change', () => { location.hash = '/c/' + encodeURIComponent(sel.value); renderCategory(); });
  $('#sortSelect').addEventListener('change', renderCategory);
}

function renderCategory() {
  const key = $('#catSelect').value;
  const cat = DATA.categories.find(c => c.key === key);
  if (!cat) return;
  const sort = $('#sortSelect').value;
  let items = ALL.filter(x => x.cat.key === key);
  if (sort === 'consensus') items = [...items].sort((a,b) => b.m.consensus - a.m.consensus);
  if (sort === 'bias') items = [...items].sort((a,b) => b.m.bias - a.m.bias);
  const catConsensus = Math.round(items.reduce((a,x)=>a+x.m.consensus,0) / items.length);
  $('#catMeta').innerHTML =
    `${esc(cat.name)} · 질문 ${cat.questions}개 · 브랜드 ${cat.brands}개 중 상위 ${items.length}개 · 이 카테고리 평균 합의도 ${catConsensus} · ` +
    `<a href="${esc(cat.url)}" target="_blank" rel="noopener">GenRank.com 원본 순위</a> · 측정 ${DATA.window.from_week}~${DATA.window.to_week}`;
  $('#catRows').innerHTML = items.map(x => {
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
      </div></article>`;
  }).join('');
}

function checkBrand() {
  const q = $('#brandInput').value.trim().toLowerCase();
  const box = $('#brandResult');
  if (!q) { box.hidden = true; return; }
  const hits = ALL.filter(x => x.row.name.toLowerCase().includes(q))
    .sort((a, b) => b.m.totalM - a.m.totalM).slice(0, 6);
  box.hidden = false;
  box.innerHTML = hits.length
    ? `<div class="solo-list">${hits.map(x => cardHTML(x, x.m.topShare >= 0.5 ? 'solo' : 'consensus')).join('')}</div>`
    : `<p class="empty">수집한 ${DATA.categories.length}개 카테고리 상위 브랜드에서는 못 찾았습니다. 이름 표기가 다를 수 있어요.</p>`;
}
$('#brandBtn').addEventListener('click', checkBrand);
$('#brandInput').addEventListener('keydown', e => { if (e.key === 'Enter') checkBrand(); });

fetch('data/data.json')
  .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then(d => {
    DATA = d; MODELS = d.models;
    ALL = d.categories.flatMap(cat => cat.rows.map(row => ({ cat, row, m: metrics(row) })));
    render();
  })
  .catch(() => { $('#metaLine').textContent = '데이터를 못 읽었습니다. scripts/collect.mjs로 먼저 수집해 주세요.'; });
