// 정적 빌드: data/data.json 실제 데이터만으로 루트 index.html(본문 포함),
// 카테고리 72개(c/{key}/)·브랜드 1,440개(b/{cat}/{slug}/) 개별 페이지, sitemap.xml, robots.txt를 생성한다.
// 검색엔진·심사위원이 첫 HTML에서 바로 내용을 읽을 수 있게 하는 것이 목적.
// 실행: node scripts/build.mjs
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://hansungwon3820.github.io/genrank-bias-meter/';
// 캐시 버스팅: 배포 직후 구 app.js/style.css + 신 index 조합을 막는다.
const ASSET_V = (() => { try {
  return createHash('sha256')
    .update(readFileSync(join(root, 'app.js'))).update(readFileSync(join(root, 'style.css')))
    .digest('hex').slice(0, 8);
} catch { return 'dev'; } })();

// ── 데이터 사전 검증 ──────────────────────────────────────────────────────
// 부분 수집·깨진 JSON·빈 카테고리가 조용히 게시되거나, 검증 도중 TypeError로
// 죽어 원인을 알 수 없게 되는 것을 막는다. 어떤 형태의 입력이 와도 이 함수는
// 예외를 던지지 않고 오류 목록만 돌려주며, 오류가 있으면 산출물(index.html,
// c/, sitemap.xml, robots.txt)을 하나도 건드리기 전에 빌드를 멈춘다.
// 검사 항목은 본문·지표 코드가 실제로 전제하는 것만 담는다: 예) cells[i]는
// models[i]의 값(surfaces 순서), 행은 순위순 20개(items[0]이 1위), 카테고리
// 안 trials 균일(침묵 예시가 cellTrials[0]을 분모로 씀), 파트너·인용 도메인은
// 내림차순(첫 항목이 1위), 제공자 네 가족·최근 4주 구간(본문 문구와 일치),
// key는 경로에 그대로 들어가므로 슬러그 형식만 허용(../ 탈출 차단).
const CITATION_TYPES = new Set(['portal', 'social', 'shopping', 'community', 'directory', 'reference', 'media', 'public', 'other']);
function validateData(data) {
  const errs = [];
  let suppressed = 0;
  const add = msg => { if (errs.length < 200) errs.push(msg); else suppressed++; };
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const isStr = v => typeof v === 'string' && v.length > 0 && v.trim() === v;
  const isInt = v => Number.isSafeInteger(v);
  const isPosInt = v => isInt(v) && v > 0;
  const isNonNegInt = v => isInt(v) && v >= 0;
  const dayMs = 864e5;
  const parseDay = v => {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const t = Date.parse(v + 'T00:00:00Z');
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v ? t : null;
  };
  const parseStamp = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v))
    ? Date.parse(v) : null);

  if (!isObj(data)) return ['최상위 값이 객체가 아님'];
  // 비밀키·스크립트 탈출 문자열이 데이터에 섞이면 게시 전에 멈춘다(값은 찍지 않음).
  const serialized = JSON.stringify(data);
  if (serialized.includes('grk_')) add('데이터에 API 키로 보이는 문자열(grk_) 포함');
  if (serialized.toLowerCase().includes('</script')) add('데이터에 </script> 문자열 포함(JSON-LD 탈출 위험)');
  if (data.source !== 'GenRank.com') add(`source가 GenRank.com이 아님 (${typeof data.source})`);
  if (!((typeof data.methodology === 'number' && Number.isFinite(data.methodology) && data.methodology > 0) || isStr(data.methodology)))
    add('methodology 없음/이상');

  const fromMs = isObj(data.window) ? parseDay(data.window.from_week) : null;
  const toMs = isObj(data.window) ? parseDay(data.window.to_week) : null;
  if (fromMs === null || toMs === null) add('window.from_week/to_week 날짜 이상');
  else if (toMs - fromMs !== 21 * dayMs) add(`window 구간이 최근 4주(21일 간격)가 아님 (${data.window.from_week}~${data.window.to_week})`);

  const stampFields = ['collectedAt', 'rankingsCollectedAt', 'graphCollectedAt', 'questionsCollectedAt'];
  const stamps = stampFields.map(f => parseStamp(data[f]));
  stampFields.forEach((f, i) => {
    if (stamps[i] === null) add(`${f} 수집 시각 없음/이상`);
    else if (stamps[i] > Date.now() + dayMs) add(`${f} 수집 시각이 미래임`);
    else if (fromMs !== null && stamps[i] < fromMs) add(`${f} 수집 시각이 측정 구간 시작보다 앞섬`);
  });
  if (toMs !== null && stamps.every(t => t !== null) && Math.max(...stamps) < toMs)
    add('최종 수집 시각이 측정 구간 종료보다 앞섬(부분 수집 의심)');

  // AI 패널: 여섯 곳·네 가족·가중치 합 1이 본문과 지표의 전제다.
  const models = Array.isArray(data.models) ? data.models : [];
  if (!Array.isArray(data.models) || models.length !== 6) add(`모델 수 != 6 (${Array.isArray(data.models) ? models.length : typeof data.models})`);
  const modelIds = [];
  const modelNames = new Set();
  let weightSum = 0;
  models.forEach((m, i) => {
    if (!isObj(m)) { add(`models[${i}] 객체 아님`); return; }
    if (!isStr(m.id) || /\s/.test(m.id)) add(`models[${i}].id 이상`);
    else if (modelIds.includes(m.id)) add(`모델 id 중복 ${m.id}`);
    else modelIds.push(m.id);
    if (!isStr(m.name)) add(`models[${i}].name 이상`);
    else if (modelNames.has(m.name)) add(`모델 이름 중복 ${m.name}`);
    else modelNames.add(m.name);
    if (!isStr(m.provider)) add(`models[${i}].provider 이상`);
    if (typeof m.weight !== 'number' || !Number.isFinite(m.weight) || m.weight <= 0 || m.weight > 1)
      add(`models[${i}].weight 이상 (${m.weight})`);
    else weightSum += m.weight;
  });
  if (models.length === 6 && Math.abs(weightSum - 1) > 1e-6) add(`패널 가중치 합 != 1 (${weightSum})`);
  if (models.length === 6 && new Set(models.map(m => isObj(m) ? m.provider : null)).size !== 4)
    add('제공자 가족 수 != 4 (본문의 네 가족 전제와 다름)');

  const categories = Array.isArray(data.categories) ? data.categories : null;
  if (!categories) { add('categories 배열 아님'); return errs; }
  if (categories.length < 70) add(`카테고리 수 < 70 (${categories.length}, 부분 수집 의심)`);
  const keys = new Set(), catNames = new Set(), rootNames = new Map(), rootByName = new Map();
  let totalRows = 0, rowsWithPrev = 0;

  categories.forEach((cat, ci) => {
    if (!isObj(cat)) { add(`categories[${ci}] 객체 아님`); return; }
    const label = isStr(cat.key) ? cat.key : `categories[${ci}]`;
    if (!isStr(cat.key) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(cat.key)) add(`${label} key 슬러그 형식 아님`);
    else if (keys.has(cat.key)) add(`카테고리 중복 ${cat.key}`);
    else keys.add(cat.key);
    if (!isStr(cat.name)) add(`${label} name 이상`);
    else if (catNames.has(cat.name)) add(`카테고리 이름 중복 ${cat.name}`);
    else catNames.add(cat.name);
    if (!isStr(cat.root) || !isStr(cat.rootName)) add(`${label} root/rootName 이상`);
    else {
      if (rootNames.has(cat.root) && rootNames.get(cat.root) !== cat.rootName) add(`${label} root→rootName 매핑 불일치`);
      if (rootByName.has(cat.rootName) && rootByName.get(cat.rootName) !== cat.root) add(`${label} rootName→root 매핑 불일치`);
      rootNames.set(cat.root, cat.rootName); rootByName.set(cat.rootName, cat.root);
    }
    if (!isPosInt(cat.questions)) add(`${label} questions 이상 (${cat.questions})`);
    if (!isPosInt(cat.brands) || cat.brands < 20) add(`${label} brands 이상 (${cat.brands})`);
    try {
      const u = new URL(cat.url);
      if (u.protocol !== 'https:' || !['www.genrank.com', 'genrank.com'].includes(u.hostname)
        || (isStr(cat.key) && !u.pathname.endsWith('/c/' + cat.key))) add(`${label} url 이상`);
    } catch { add(`${label} url 파싱 불가`); }
    if (modelIds.length === 6
      && (!Array.isArray(cat.surfaces) || cat.surfaces.join(',') !== modelIds.join(',')))
      add(`${label} surfaces 순서가 모델 순서와 다름(cells 매핑 전제 깨짐)`);
    const weekMs = parseDay(cat.weekStart), prevMs = parseDay(cat.previousWeek);
    if (weekMs === null || prevMs === null) add(`${label} weekStart/previousWeek 날짜 이상`);
    else {
      if (toMs !== null && weekMs !== toMs) add(`${label} weekStart가 window.to_week와 다름(부분 수집 의심)`);
      if (weekMs - prevMs !== 7 * dayMs) add(`${label} previousWeek가 weekStart 7일 전이 아님`);
    }
    if (!Array.isArray(cat.questionTexts) || cat.questionTexts.length === 0
      || !cat.questionTexts.every(isStr) || new Set(cat.questionTexts).size !== cat.questionTexts.length)
      add(`${label} questionTexts 비었거나 이상/중복`);

    const cit = isObj(cat.citations) ? cat.citations : null;
    if (!cit) add(`${label} citations 없음`);
    else {
      if (parseDay(cit.weekStart) === null || (weekMs !== null && parseDay(cit.weekStart) !== weekMs))
        add(`${label} citations.weekStart가 weekStart와 다름`);
      if (!Array.isArray(cit.answers) || cit.answers.length !== 6) add(`${label} citations.answers 수 != 6`);
      else cit.answers.forEach((a, i) => {
        if (!isObj(a) || (modelIds.length === 6 && a.model !== modelIds[i])
          || !isPosInt(a.asked) || !isNonNegInt(a.cited) || a.cited > a.asked)
          add(`${label} citations.answers[${i}] 이상 (model/asked/cited)`);
      });
      if (!Array.isArray(cit.domains) || cit.domains.length === 0) add(`${label} citations.domains 비어 있음`);
      else {
        const seen = new Set();
        cit.domains.forEach((d, i) => {
          if (!isObj(d) || !isStr(d.domain) || /[\s/:]/.test(d.domain) || !CITATION_TYPES.has(d.type)
            || !isPosInt(d.responses) || !isInt(d.models) || d.models < 1 || d.models > 6)
            add(`${label} citations.domains[${i}] 이상`);
          else {
            if (seen.has(d.domain)) add(`${label} 인용 도메인 중복 ${d.domain}`);
            seen.add(d.domain);
            if (i > 0 && isObj(cit.domains[i - 1]) && isPosInt(cit.domains[i - 1].responses)
              && d.responses > cit.domains[i - 1].responses)
              add(`${label} citations.domains 내림차순 아님(1위 출처 전제 깨짐)`);
          }
        });
      }
    }

    const rows = Array.isArray(cat.rows) ? cat.rows : null;
    if (!rows || rows.length !== 20) { add(`${label} 행 수 != 20 (${rows ? rows.length : typeof cat.rows})`); return; }
    const rowNames = new Set(), rowSlugs = new Set();
    let catTrials = null;
    rows.forEach((row, ri) => {
      if (!isObj(row)) { add(`${label} rows[${ri}] 객체 아님`); return; }
      const id = `${label}/${isStr(row.name) ? row.name : `rows[${ri}]`}`;
      if (!isStr(row.name)) add(`${id} name 이상`);
      else if (rowNames.has(row.name)) add(`${label} 브랜드 이름 중복 ${row.name}`);
      else rowNames.add(row.name);
      // slug는 브랜드 페이지 경로(b/{cat}/{slug}/)에 그대로 들어가므로
      // 문자·숫자·하이픈만 허용해 경로 탈출(../)을 막는다.
      if (!isStr(row.slug) || !/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(row.slug)) add(`${id} slug 이상(경로 형식 아님)`);
      else if (rowSlugs.has(row.slug)) add(`${label} 브랜드 slug 중복 ${row.slug}`);
      else rowSlugs.add(row.slug);
      if (row.rank !== ri + 1) add(`${id} rank가 행 순서와 다름 (${row.rank} != ${ri + 1}, 1위 전제 깨짐)`);
      totalRows++;
      if (isPosInt(row.prevRank)) rowsWithPrev++;
      if (!('prevRank' in row) || !(row.prevRank === null || isPosInt(row.prevRank)))
        add(`${id} prevRank 이상 (${row.prevRank})`);
      if (typeof row.score !== 'number' || !Number.isFinite(row.score) || row.score < 0)
        add(`${id} score 이상 (${row.score})`);
      if (!isNonNegInt(row.answers)) add(`${id} answers 이상 (${row.answers})`);

      const cells = Array.isArray(row.cells) ? row.cells : null;
      if (!cells || cells.length !== 6) { add(`${id} cells 수 != 6`); return; }
      let sumM = 0, sumT = 0, cellsOk = true;
      cells.forEach((c, i) => {
        if (!isObj(c) || !isNonNegInt(c.mentions) || !isPosInt(c.trials) || c.mentions > c.trials) {
          add(`${id} cells[${i}] mentions/trials 이상 (${isObj(c) ? `${c.mentions}/${c.trials}` : typeof c})`);
          cellsOk = false; return;
        }
        sumM += c.mentions; sumT += c.trials;
        if (catTrials === null) catTrials = c.trials;
        else if (c.trials !== catTrials) add(`${id} cells[${i}] trials가 카테고리 공통값과 다름 (${c.trials} != ${catTrials})`);
      });
      if (cellsOk) {
        if (!isObj(row.total) || row.total.mentions !== sumM || row.total.trials !== sumT)
          add(`${id} total 불일치 (저장 ${isObj(row.total) ? `${row.total.mentions}/${row.total.trials}` : typeof row.total} vs 합계 ${sumM}/${sumT})`);
        if (isNonNegInt(row.answers) && row.answers > sumT) add(`${id} answers > total.trials`);
      }
      if (!Array.isArray(row.partners)) add(`${id} partners 배열 아님`);
      else {
        const seen = new Set();
        row.partners.forEach((p, i) => {
          if (!isObj(p) || !isStr(p.name) || !isStr(p.slug) || !isNonNegInt(p.answers)
            || (isNonNegInt(row.answers) && p.answers > row.answers))
            add(`${id} partners[${i}] 이상`);
          else {
            if (p.name === row.name) add(`${id} partners에 자기 자신 포함`);
            if (seen.has(p.name)) add(`${id} partners 중복 ${p.name}`);
            seen.add(p.name);
            if (i > 0 && isObj(row.partners[i - 1]) && isNonNegInt(row.partners[i - 1].answers)
              && p.answers > row.partners[i - 1].answers)
              add(`${id} partners 내림차순 아님(동반자 그늘 1위 전제 깨짐)`);
          }
        });
      }
    });
  });
  // 지난주 순위가 대부분 비어 있으면 신규 진입이 아니라 rankings 수집 실패다.
  // 그대로 빌드하면 흔들림 검증이 빈 그룹으로 NaN을 찍으므로 여기서 막는다.
  if (totalRows > 0 && rowsWithPrev < totalRows / 2)
    add(`prevRank 있는 브랜드가 절반 미만 (${rowsWithPrev}/${totalRows}, rankings 부분 수집 의심)`);
  if (suppressed) errs.push(`… 외 ${suppressed}건 생략`);
  return errs;
}

let DATA;
try {
  DATA = JSON.parse(readFileSync(join(root, 'data/data.json'), 'utf8'));
} catch (e) {
  console.error(`데이터 검증 실패: data/data.json 읽기/파싱 불가 (${e.message})\n기존 산출물은 건드리지 않았습니다.`);
  process.exit(1);
}
{
  const errs = validateData(DATA);
  if (errs.length) {
    console.error('데이터 검증 실패:\n' + errs.slice(0, 20).join('\n')
      + (errs.length > 20 ? `\n… 외 ${errs.length - 20}건` : '')
      + '\n기존 산출물은 건드리지 않았습니다.');
    process.exit(1);
  }
}
const MODELS = DATA.models;
// 데이터 무결성: 수집 원본 파일의 SHA-256을 본문과 data/manifest.json에 실어,
// 내려받은 파일이 화면 숫자를 만든 그 파일인지 누구나 대조할 수 있게 한다.
const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const dataFileHash = sha256(readFileSync(join(root, 'data/data.json')));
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
  // 합의 보정 점수: 평균 언급률에 버팀 점수를 곱한다. 많이 언급돼도 한 AI 독주면 깎이고,
  // 고르게 언급될수록 공식 순위와 가까워진다. 카테고리 안에서 다시 줄 세우는 데 쓴다.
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
  const adjScore = mean * robustScore / 100;
  return { rates, mentions, cellTrials: row.cells.map(c=>c.trials), totalM, trials, pooledRate, ciLow: Math.max(0, centre - half), ciHigh: Math.min(1, centre + half),
    consensus, bias, support, topIdx, topShare: shares[topIdx], shares, hhi, mean, restMean, restSupport, restConsensus, fragility, robustScore,
    familyNames, familyRates, familyConsensus, familySupport, effectiveAIs, weightedMean, adjScore, jackCons, jackMin, jackMax, jackRange, jackMaxIdx };
}
function verdict(m) {
  if (m.topShare >= 0.5 && m.support <= 2) return ['한 AI만 밉니다', 'b-red'];
  if (m.consensus >= 80 && m.support === 6) return ['여섯 AI 합의', 'b-green'];
  if (m.support >= 5) return ['대체로 합의', 'b-green'];
  if (m.bias >= 35) return ['한쪽으로 쏠림', 'b-amber'];
  return ['의견 갈림', 'b-amber'];
}

// 데이터 스탬프: 사전 검증을 통과한 데이터만 여기까지 온다. 오래된 데이터는
// 막지 않되 경고해, 조용히 낡은 영수증이 게시되지 않게 한다.
const collectedTimes = [DATA.collectedAt, DATA.rankingsCollectedAt, DATA.graphCollectedAt, DATA.questionsCollectedAt];
const lastCollected = [...collectedTimes].sort().at(-1);
const stampText = `측정 구간 ${DATA.window.from_week} ~ ${DATA.window.to_week} (최근 4주) · 수집 ${String(DATA.collectedAt).slice(0,10)}~${String(lastCollected).slice(0,10)} · 방법론 v${DATA.methodology} · 출처: GenRank.com`;
{
  const ageDays = (Date.now() - new Date(lastCollected)) / 864e5;
  if (ageDays > 14) console.warn(`경고: 최종 수집 ${lastCollected} (${ageDays.toFixed(0)}일 전) — 재수집 검토`);
}

const ALL = DATA.categories.flatMap(cat => cat.rows.map(row => ({ cat, row, m: metrics(row) })));
// 행동 가이드 단계: app.js decisionGuide와 같은 임계값(신호 위험은 지지·가족·
// 한 AI 의존 세 신호만 fail이라 m 필드만으로 재현). 브랜드 착지·카테고리
// 핵심발견·og 대체텍스트가 같은 유효기간 분포를 쓰게 한곳에서 계산한다.
const guideLevelOf = m => {
  const fails = (m.support <= 2) + (m.familySupport <= 1) + (m.fragility >= 30 || m.topShare >= 0.5);
  return (m.support <= 1 || (m.topShare >= 0.5 && m.support <= 2) || fails >= 2) ? 'hold'
    : (m.support >= 5 && m.familySupport >= 3 && m.fragility < 25 && m.robustScore >= 65 && fails === 0) ? 'go'
    : (m.support >= 4 && m.familySupport >= 2 && m.fragility < 30) ? 'compare' : 'check';
};
const expiryShortOf = m => { const l = guideLevelOf(m);
  return l === 'go' ? '다음 주 측정까지' : l === 'hold' ? '이미 만료에 가까움' : '다음 측정 전까지만'; };
const expiryDistOf = items => ({ hold: items.filter(x => guideLevelOf(x.m) === 'hold').length,
  go: items.filter(x => guideLevelOf(x.m) === 'go').length,
  get mid() { return items.length - this.hold - this.go; } });
// 합의 보정 재순위: 공식 순위(공식 점수 순서)를 합의 보정 점수로 다시 줄 세우면
// 카테고리 1위가 몇 곳에서 바뀌고, 몇 개 브랜드가 크게 밀려나는지 잰다.
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => b.m.adjScore - a.m.adjScore || b.m.mean - a.m.mean);
  items.forEach((x, i) => { x.adjRank = i + 1; x.adjGap = x.adjRank - x.row.rank; });
}
const rerankTop1Changed = DATA.categories.filter(cat =>
  ALL.find(x => x.cat.key === cat.key && x.adjRank === 1)?.row.rank !== 1).length;
const rerankGap5 = ALL.filter(x => Math.abs(x.adjGap) >= 5).length;
const rerankMeanGap = ALL.reduce((a, x) => a + Math.abs(x.adjGap), 0) / ALL.length;
const rerankDemoted = ALL.filter(x => x.row.rank <= 10 && x.m.totalM >= 8)
  .sort((a, b) => b.adjGap - a.adjGap).slice(0, 6);
const rerankPromoted = ALL.filter(x => x.row.rank >= 11 && x.m.totalM >= 8)
  .sort((a, b) => a.adjGap - b.adjGap).slice(0, 6);
// 순위의 해상도: 인접 순위 두 브랜드의 통합 언급률 차이를 이항 표준오차로 나눈 z값.
// z<1.96이면 95% 수준에서 차이를 입증할 수 없는 통계적 동률로 본다. 시행 간 독립을
// 가정하므로 실제 오차는 더 크고, 동률 비율은 하한이다.
const tieZ = (a, b) => {
  const pa = a.m.pooledRate, pb = b.m.pooledRate;
  const se = Math.sqrt(pa * (1 - pa) / a.m.trials + pb * (1 - pb) / b.m.trials);
  return se ? Math.abs(pa - pb) / se : 0;
};
const tiePairs = [], tieBands = [[1, 2, '1~3위 경계'], [3, 4, '3~5위 경계'], [5, 9, '5~10위 경계'], [10, 19, '10~20위 경계']]
  .map(([lo, hi, label]) => ({ lo, hi, label, n: 0, tied: 0 }));
let tie12 = 0, exact12 = 0; const tieWithFirst = [];
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
  for (let i = 0; i + 1 < items.length; i++) {
    const tied = tieZ(items[i], items[i + 1]) < 1.96;
    tiePairs.push(tied);
    const band = tieBands.find(b => items[i].row.rank >= b.lo && items[i].row.rank <= b.hi);
    if (band) { band.n++; if (tied) band.tied++; }
  }
  if (tieZ(items[0], items[1]) < 1.96) tie12++;
  if (items[0].m.totalM === items[1].m.totalM) exact12++;
  tieWithFirst.push(items.slice(1).filter(x => tieZ(items[0], x) < 1.96).length);
}
const tiePairCount = tiePairs.filter(Boolean).length;
const tieFirstMedian = [...tieWithFirst].sort((a, b) => a - b)[Math.floor(tieWithFirst.length / 2)];
const solo = ALL.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8)
  .sort((a, b) => b.m.topShare - a.m.topShare);
const consensusList = ALL.filter(x => x.m.consensus >= 80 && x.m.support === 6 && Math.min(...x.m.rates) >= 0.3)
  .sort((a, b) => b.m.mean - a.m.mean);
const avgConsensus = Math.round(ALL.reduce((a, x) => a + x.m.consensus, 0) / ALL.length);
const W = DATA.window;
// 순위 흔들림 분석: rankings API의 previous_rank와 매트릭스 합의도·편향도를 결합한다.
const withPrev = ALL.filter(x => x.row.prevRank != null)
  .map(x => ({ ...x, move: x.row.prevRank - x.row.rank }));
const avg = a => a.length ? a.reduce((p, c) => p + c, 0) / a.length : 0;
const soloPrev = withPrev.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8);
const consPrev = withPrev.filter(x => x.m.consensus >= 80 && x.m.support === 6);
const soloAbs = avg(soloPrev.map(x => Math.abs(x.move)));
const consAbs = avg(consPrev.map(x => Math.abs(x.move)));
const byBias = [...withPrev].sort((a, b) => a.m.bias - b.m.bias);
const biasQuartiles = [0,1,2,3].map(q => {
  const g = byBias.slice(Math.floor(q*byBias.length/4), Math.floor((q+1)*byBias.length/4));
  return { lo: g[0]?.m.bias ?? 0, hi: g.at(-1)?.m.bias ?? 0, abs: avg(g.map(x => Math.abs(x.move))) };
});
const median = a => { const sorted=[...a].sort((x,y)=>x-y); return sorted.length ? sorted[Math.floor(sorted.length/2)] : 0; };
const shakeStats = group => ({
  n: group.length,
  mean: avg(group.map(x => Math.abs(x.move))),
  median: median(group.map(x => Math.abs(x.move))),
  bigMoveRate: group.length ? group.filter(x => Math.abs(x.move) >= 3).length / group.length : 0,
});
const soloShake = shakeStats(soloPrev), consShake = shakeStats(consPrev);
// 결정적 부트스트랩(고정 시드): 평균 차이의 95% 구간을 빌드마다 같은 값으로 재현한다.
let bootSeed = 42;
const bootRand = () => { bootSeed = (bootSeed * 1664525 + 1013904223) >>> 0; return bootSeed / 4294967296; };
const bootDiffs = [];
if (soloPrev.length && consPrev.length) {
  for (let i = 0; i < 5000; i++) {
    const a = soloPrev.reduce((sum) => sum + Math.abs(soloPrev[Math.floor(bootRand()*soloPrev.length)].move), 0) / soloPrev.length;
    const b = consPrev.reduce((sum) => sum + Math.abs(consPrev[Math.floor(bootRand()*consPrev.length)].move), 0) / consPrev.length;
    bootDiffs.push(a - b);
  }
  bootDiffs.sort((a,b)=>a-b);
}
// 한쪽 그룹이 비면 구간을 잴 수 없다: NaN을 찍는 대신 0~0으로 둔다.
const shakeDiffCI = bootDiffs.length
  ? [bootDiffs[Math.floor(bootDiffs.length*0.025)], bootDiffs[Math.floor(bootDiffs.length*0.975)]]
  : [0, 0];
// 민감도 분석: 지난주 30위 밖 극단값과 언급 8회 미만 표본을 빼도 결론이 유지되는지 본다.
const robustPrev = withPrev.filter(x => x.row.prevRank <= 30 && x.m.totalM >= 8);
const robustSolo = shakeStats(robustPrev.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2));
const robustCons = shakeStats(robustPrev.filter(x => x.m.consensus >= 80 && x.m.support === 6));
const fragilePrev = robustPrev.filter(x => x.m.fragility >= 25);
const sturdyPrev = robustPrev.filter(x => x.m.fragility < 10);
const fragileShake = shakeStats(fragilePrev), sturdyShake = shakeStats(sturdyPrev);
// TOP20 경계 교체: 지난주 20위 밖(prevRank>20)이거나 신규인 브랜드가 이번 주
// TOP20에 몇 개 들어왔고, 그 자리가 어디인지 잰다. 경계 아래쪽은 매주
// 갈리지만 위쪽은 닫혀 있는지를 보는 분석.
const entrants = ALL.filter(x => x.row.prevRank == null || x.row.prevRank > 20);
const incumbents = ALL.filter(x => x.row.prevRank != null && x.row.prevRank <= 20);
const entrantTop5 = entrants.filter(x => x.row.rank <= 5).length;
const entrantTop10 = entrants.filter(x => x.row.rank <= 10).length;

// 순위 지속성: 지난주 순위 구간별로 이번 주에도 TOP20에 남아 있는지 잰다.
// 분모는 카테고리 수 × 구간 폭으로, 순위권 밖으로 떨어진 브랜드는 이번 주
// 데이터에 없어도 분모에 남는다(생존 편향 방지). 위쪽은 굳고 아래쪽은
// 갈리는지를 경계 교체와 반대 방향(지난주 → 이번 주)에서 확인한다.
const persistBands = [[1, 1], [2, 3], [4, 5], [6, 10], [11, 15], [16, 20]].map(([lo, hi]) => {
  const observed = ALL.filter(x => x.row.prevRank != null && x.row.prevRank >= lo && x.row.prevRank <= hi);
  const denom = DATA.categories.length * (hi - lo + 1);
  return { lo, hi, denom, observed,
    label: lo === hi ? `지난주 ${lo}위` : `지난주 ${lo}~${hi}위`,
    still: observed.length, avgNow: avg(observed.map(x => x.row.rank)),
    sameBand: observed.filter(x => x.row.rank >= lo && x.row.rank <= hi).length };
});
const top1Kept = persistBands[0].observed.filter(x => x.row.rank === 1).length;
const persistLow = persistBands.at(-1);
const moversUp = [...withPrev].sort((a,b) => b.move - a.move).slice(0,6);
const moversDown = [...withPrev].sort((a,b) => a.move - b.move).slice(0,6);
const newEntries = ALL.filter(x => x.row.prevRank == null);
// 역방향 검증: 흔들림 검증이 "판정 → 다음 주 변동"이라면, 여기서는 실제
// 변동 폭으로 나눈 그룹의 현재 합의도를 본다. 순위를 지킨 브랜드일수록
// 합의가 높으면 판정이 사후에도 일관된다. 순위 구간 안에서도 같은지 함께 잰다.
const moveGroups = [
  { label: '순위 유지', items: withPrev.filter(x => x.move === 0) },
  { label: '1~2계단 변동', items: withPrev.filter(x => Math.abs(x.move) >= 1 && Math.abs(x.move) <= 2) },
  { label: '3계단 이상 변동', items: withPrev.filter(x => Math.abs(x.move) >= 3) },
].map(g => ({ ...g, cons: avg(g.items.map(x => x.m.consensus)),
  sup: avg(g.items.map(x => x.m.support)), mean: avg(g.items.map(x => x.m.mean)) }));
const moveBandCons = [[1, 5], [6, 10], [11, 20]].map(([lo, hi]) => ({
  label: `${lo}~${hi}위`,
  kept: avg(withPrev.filter(x => x.row.rank >= lo && x.row.rank <= hi && x.move === 0).map(x => x.m.consensus)),
  moved: avg(withPrev.filter(x => x.row.rank >= lo && x.row.rank <= hi && Math.abs(x.move) >= 3).map(x => x.m.consensus)),
}));
const domainAgg = new Map();
for (const cat of DATA.categories) for (const d of cat.citations?.domains || []) {
  const cur = domainAgg.get(d.domain) || { domain: d.domain, type: d.type, responses: 0, cats: 0 };
  cur.responses += d.responses; cur.cats++; domainAgg.set(d.domain, cur);
}
const topDomains = [...domainAgg.values()].sort((a,b)=>b.responses-a.responses).slice(0,10);
const citedByModel = MODELS.map(model => {
  let asked=0, cited=0;
  for (const cat of DATA.categories) for (const a of cat.citations?.answers || [])
    if (a.model === model.id) { asked += a.asked; cited += a.cited; }
  return { model, asked, cited, rate: asked ? cited/asked : 0 };
});
const weekStart = DATA.categories[0]?.weekStart || W.to_week;
const prevWeek = DATA.categories[0]?.previousWeek || '';
function moverCard(x) {
  const d = x.move;
  const label = d > 0 ? `▲ ${d}계단` : d < 0 ? `▼ ${-d}계단` : '변동 없음';
  const cls = d > 0 ? 'b-green' : 'b-red';
  return `<article class="solo"><div class="name"><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}">${esc(x.row.name)}</a></div>
<div class="cat">${esc(x.cat.rootName)} · <a href="c/${esc(x.cat.key)}/">${esc(x.cat.name)}</a></div>
<div class="verdict">지난주 ${x.row.prevRank}위 → 이번 주 <strong>${x.row.rank}위</strong> <span class="badge ${cls}">${label}</span><br>
합의도 ${x.m.consensus} · 편향도 ${x.m.bias} · 지지 ${x.m.support}/6 · ${verdict(x.m)[0]}</div></article>`;
}
// AI 편향 지문: 다른 AI 평균과의 괴리 + 분야별 쏠림
const rootsList = [...new Set(DATA.categories.map(c => c.rootName))];
const fingerprints = MODELS.map((model, i) => {
  const div = avg(ALL.map(x => Math.abs(x.m.rates[i] - x.m.rates.filter((_,j)=>j!==i).reduce((a,b)=>a+b,0)/5)));
  const rootDev = rootsList.map(rn => {
    const items = ALL.filter(x => x.cat.rootName === rn);
    return { rn, dev: avg(items.map(x => x.m.rates[i] - x.m.rates.filter((_,j)=>j!==i).reduce((a,b)=>a+b,0)/5)) };
  }).sort((a,b) => b.dev - a.dev);
  const soloBrands = ALL.filter(x => x.m.topIdx === i && x.m.topShare >= 0.5 && x.m.totalM >= 8)
    .sort((a,b) => b.m.topShare - a.m.topShare).slice(0,3);
  return { model, div, hot: rootDev[0], cold: rootDev.at(-1), soloBrands };
});


const conditional = MODELS.map((model, i) => {
  const hits = ALL.filter(x => x.m.rates[i] >= 0.10);
  const corroborated = hits.filter(x => x.m.rates.filter((r, j) => j !== i && r >= 0.10).length >= 3).length;
  return { model, n: hits.length, corroborated, rate: hits.length ? corroborated / hits.length : 0 };
});
// 독립 목소리: 여섯 화면, 네 제공자 가족. 같은 가족 상관이 가장 높은지 실측한다.
const familyNamesAll = [...new Set(MODELS.map(m => m.provider))];
const avgFamilyConsensus = Math.round(avg(ALL.map(x => x.m.familyConsensus)));
const effSorted = ALL.map(x => x.m.effectiveAIs).sort((a, b) => a - b);
const effMedian = effSorted[Math.floor(effSorted.length / 2)];
const effUnder3 = ALL.filter(x => x.m.effectiveAIs < 3).length;
const famSupportDist = [0,1,2,3,4].map(k => ALL.filter(x => x.m.familySupport === k).length);
// 1위 착시: 순위와 합의는 다르다. 순위 구간별 합의도·지지를 실측한다.
const rankBands = [[1,1],[2,5],[6,10],[11,20]].map(([lo,hi]) => {
  const items = ALL.filter(x => x.row.rank >= lo && x.row.rank <= hi);
  return { label: lo === hi ? `${lo}위` : `${lo}~${hi}위`, n: items.length,
    cons: avg(items.map(x => x.m.consensus)), sup5: items.filter(x => x.m.support >= 5).length / items.length,
    eff: avg(items.map(x => x.m.effectiveAIs)) };
});
const rank1Weak = ALL.filter(x => x.row.rank === 1 && x.m.support < 5);
// 맥락 의존성: 같은 이름이 카테고리마다 다른 판정을 받는 정도.
const byName = new Map();
for (const x of ALL) { if (!byName.has(x.row.name)) byName.set(x.row.name, []); byName.get(x.row.name).push(x); }
const dupBrands = [...byName.entries()].filter(([, v]) => v.length > 1)
  .map(([name, v]) => ({ name, v, spread: Math.max(...v.map(x => x.m.consensus)) - Math.min(...v.map(x => x.m.consensus)) }))
  .sort((a, b) => b.spread - a.spread);
const dupSpread50 = dupBrands.filter(x => x.spread >= 50).length;
// 동반자 그늘: 동시언급 1위 파트너와 같이 나온 답변 비율.
const shadowRows = ALL.filter(x => x.row.partners?.length && x.row.answers)
  .map(x => ({ x, shadow: x.row.partners[0].answers / x.row.answers }));
const shadow90 = shadowRows.filter(r => r.shadow >= 0.9).length;
// 이름 표기: 영문 이름 브랜드의 합의도가 높아 보여도, 카테고리 구성이 다르면
// 착시다. 카테고리 평균을 뺀 편차로 다시 재면 한글·영문 차이는 사라지고
// 한글+영문 혼합 표기만 낮게 남는지 확인한다(표기 자체의 인과로 단정하지 않음).
const nameScript = name => /[가-힣]/.test(name) && /[A-Za-z]/.test(name) ? '한글+영문 혼합'
  : /[가-힣]/.test(name) ? '한글만' : /[A-Za-z]/.test(name) ? '영문만' : '기타';
const catConsAvg = new Map(DATA.categories.map(c => [c.key,
  avg(ALL.filter(x => x.cat.key === c.key).map(x => x.m.consensus))]));
const catSupAvg = new Map(DATA.categories.map(c => [c.key,
  avg(ALL.filter(x => x.cat.key === c.key).map(x => x.m.support))]));
const scriptGroups = ['한글만', '영문만', '한글+영문 혼합'].map(label => {
  const items = ALL.filter(x => nameScript(x.row.name) === label);
  return { label, n: items.length, cons: avg(items.map(x => x.m.consensus)),
    consDev: avg(items.map(x => x.m.consensus - catConsAvg.get(x.cat.key))),
    sup: avg(items.map(x => x.m.support)),
    supDev: avg(items.map(x => x.m.support - catSupAvg.get(x.cat.key))),
    mean: avg(items.map(x => x.m.mean)) };
});
// 출처 유형: 인용이 포털·소셜·쇼핑에 얼마나 몰리고 공공·레퍼런스는 얼마나 적은가.
const typeLabels = { portal: '포털', social: '소셜', shopping: '쇼핑', community: '커뮤니티', directory: '디렉터리', reference: '레퍼런스', media: '언론', public: '공공', other: '기타' };
const typeAgg = new Map();
for (const cat of DATA.categories) for (const d of cat.citations?.domains || []) {
  const cur = typeAgg.get(d.type) || { type: d.type, responses: 0, domains: 0 };
  cur.responses += d.responses; cur.domains++; typeAgg.set(d.type, cur);
}
const typeRows = [...typeAgg.values()].sort((a, b) => b.responses - a.responses);
const typeTotal = typeRows.reduce((a, t) => a + t.responses, 0);
const singleModelDomains = DATA.categories.flatMap(c => c.citations?.domains || []).filter(d => d.models === 1).length;
const allModelDomains = DATA.categories.flatMap(c => c.citations?.domains || []).filter(d => d.models === 6).length;
const sourceConcentrations = DATA.categories.map(cat => {
  const domains = cat.citations?.domains || [];
  const total = domains.reduce((a, d) => a + d.responses, 0);
  const top = [...domains].sort((a, b) => b.responses - a.responses)[0];
  return { cat, top, share: total && top ? top.responses / total : 0 };
}).filter(x => x.top);
const avgSourceShare = avg(sourceConcentrations.map(x => x.share));
const concentratedCats = sourceConcentrations.filter(x => x.share >= 0.5).sort((a,b)=>b.share-a.share);

function gaugeSVG(value, color) {
  const angle = Math.PI * (1 - Math.min(100, value) / 100);
  const x = 60 + 44 * Math.cos(angle), y = 56 - 44 * Math.sin(angle);
  return `<svg width="120" height="64" viewBox="0 0 120 64" role="img" aria-label="${value}"><path d="M12 56 A48 48 0 0 1 108 56" fill="none" stroke="#e3d9c3" stroke-width="9"/><line x1="60" y1="56" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${color}" stroke-width="3"/><circle cx="60" cy="56" r="5" fill="#1c1a15"/></svg>`;
}
function barsHTML(m, mode) {
  const summary = 'AI별 언급률: ' + MODELS.map((model, i) => `${model.name} ${pct(m.rates[i])}`).join(', ');
  return `<div class="bars" role="img" aria-label="${esc(summary)}">` + MODELS.map((model, i) => {
    const r = m.rates[i];
    const cls = mode === 'solo' && i === m.topIdx ? 'hot' : (mode === 'consensus' ? 'calm' : '');
    return `<div class="bar-row"><span class="m">${esc(model.name)}</span><span class="bar-track"><span class="bar-fill ${cls}" style="width:${Math.min(100, r * 100)}%"></span></span><span class="v">${m.mentions[i]}/${m.cellTrials[i]} · ${pct(r)}</span></div>`;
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


// 독주·킹메이커 지수: AI마다 (1) 혼자 미는 브랜드 수, (2) 단독 지지 수,
// (3) 독주 강도(브랜드마다 나머지 다섯 평균을 넘는 만큼만 평균한 %p),
// (4) 그 AI를 패널에서 빼고 평균 언급률로 다시 줄 세웠을 때 바뀌는
// 카테고리 1위 수·5위권 이탈 수·평균 순위 이동을 잰다. 공식 점수 순위가
// 아니라 평균 언급률 순위의 반사실이라, "세게 미는 AI"와 "순위판을 흔드는
// AI"가 같은지 분리해서 볼 수 있다.
const kingmaker = MODELS.map((model, i) => {
  let top1Changed = 0, top5Out = 0, newTopLower = 0; const shifts = [];
  for (const cat of DATA.categories) {
    const items = ALL.filter(x => x.cat.key === cat.key);
    const base = [...items].sort((a, b) => b.m.mean - a.m.mean || b.m.totalM - a.m.totalM || a.row.rank - b.row.rank);
    const loo = [...items].sort((a, b) =>
      avg(b.m.rates.filter((_, j) => j !== i)) - avg(a.m.rates.filter((_, j) => j !== i))
      || (b.m.totalM - b.m.mentions[i]) - (a.m.totalM - a.m.mentions[i]) || a.row.rank - b.row.rank);
    const baseRank = new Map(base.map((x, j) => [x, j + 1]));
    const looRank = new Map(loo.map((x, j) => [x, j + 1]));
    if (base[0] !== loo[0]) { top1Changed++; if (loo[0].m.rates[i] < base[0].m.rates[i]) newTopLower++; }
    top5Out += base.slice(0, 5).filter(x => looRank.get(x) > 5).length;
    for (const x of items) shifts.push(Math.abs(looRank.get(x) - baseRank.get(x)));
  }
  return { model,
    soloPush: ALL.filter(x => x.m.topIdx === i && x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8).length,
    soleSupport: ALL.filter(x => x.m.rates[i] >= 0.10 && x.m.rates.every((r, j) => j === i || r < 0.10)).length,
    excess: avg(ALL.map(x => Math.max(0, x.m.rates[i] - avg(x.m.rates.filter((_, j) => j !== i))))) * 100,
    top1Changed, top5Out, newTopLower, avgShift: avg(shifts) };
}).sort((a, b) => b.excess - a.excess);
const kingByTop1 = [...kingmaker].sort((a, b) => b.top1Changed - a.top1Changed)[0];
const kingBySolo = [...kingmaker].sort((a, b) => b.soloPush - a.soloPush)[0];
const kingBySole = [...kingmaker].sort((a, b) => b.soleSupport - a.soleSupport)[0];

// AI별 1위 픽: 카테고리마다 각 AI가 언급률로 가장 세게 미는 브랜드(그 AI의
// 1위 픽)가 여섯 AI 사이에서 얼마나 갈리는지 잰다. 합의도가 브랜드 단위
// 고름이라면, 이건 "1위를 물으면 같은 답이 나오는가"라는 카테고리 단위 질문.
// 언급률 동률이면 공식 순위가 앞선 브랜드를 픽으로 세고, 동률 픽 수도 센다.
const topPickCats = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const picks = MODELS.map((model, i) => {
    const best = Math.max(...items.map(x => x.m.rates[i]));
    const tied = items.filter(x => x.m.rates[i] === best);
    return { model, i, pick: tied.sort((a, b) => a.row.rank - b.row.rank)[0], tied: tied.length };
  });
  return { cat, picks, distinct: new Set(picks.map(p2 => p2.pick.row.name)).size };
});
const pickUnanimous = topPickCats.filter(c => c.distinct === 1).length;
const pickDistinctAvg = avg(topPickCats.map(c => c.distinct));
const pickDistinctDist = [1,2,3,4,5,6].map(k => topPickCats.filter(c => c.distinct === k).length);
const pickByModel = MODELS.map((model, i) => ({
  model,
  agreeOfficial: topPickCats.filter(c => c.picks[i].pick.row.rank === 1).length,
  tiedPicks: topPickCats.filter(c => c.picks[i].tied > 1).length,
  avgPickConsensus: avg(topPickCats.map(c => c.picks[i].pick.m.consensus)),
}));
const pickBest = [...pickByModel].sort((a, b) => b.agreeOfficial - a.agreeOfficial)[0];
const pickWorst = [...pickByModel].sort((a, b) => a.agreeOfficial - b.agreeOfficial)[0];
const pickSplitExample = [...topPickCats].sort((a, b) => b.distinct - a.distinct)[0];

// AI 쌍별 TOP5 겹침: 1위 픽이 한 브랜드의 일치라면, 이건 후보 목록 전체의
// 일치다. 카테고리마다 AI별 언급률 상위 5개 집합을 뽑아 두 AI 사이 겹치는
// 개수를 평균낸다. 다른 AI에게 물으면 후보 다섯 중 몇 개가 바뀌는지,
// 같은 가족 쌍이 실제로 더 닮았는지를 사용자 눈높이로 보여준다.
const top5Sets = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key);
  return MODELS.map((_, i) => new Set([...items]
    .sort((a, b) => b.m.rates[i] - a.m.rates[i] || a.row.rank - b.row.rank)
    .slice(0, 5).map(x => x.row.name)));
});
const top5Pairs = [];
for (let i = 0; i < MODELS.length; i++) for (let j = i + 1; j < MODELS.length; j++) {
  const overlaps = top5Sets.map(sets => [...sets[i]].filter(n => sets[j].has(n)).length);
  top5Pairs.push({ a: MODELS[i], b: MODELS[j], family: MODELS[i].provider === MODELS[j].provider,
    avgOverlap: avg(overlaps), identical: overlaps.filter(v => v === 5).length });
}
const top5Overall = avg(top5Pairs.map(x => x.avgOverlap));
const top5Family = avg(top5Pairs.filter(x => x.family).map(x => x.avgOverlap));
const top5NonFamily = avg(top5Pairs.filter(x => !x.family).map(x => x.avgOverlap));
const top5BestPair = [...top5Pairs].sort((a, b) => b.avgOverlap - a.avgOverlap)[0];
const top5WorstPair = [...top5Pairs].sort((a, b) => a.avgOverlap - b.avgOverlap)[0];

// 인용 습관: citations answers의 asked/cited로 AI마다 답변에 출처를 다는
// 비율을 재고, 카테고리 인용률이 합의도와 관계있는지 본다. 출처를 많이
// 단다고 여섯 AI가 더 합의하는 것은 아니라는 분리가 목적이다.
const citeHabit = MODELS.map((model, i) => {
  let asked = 0, cited = 0, zeroCats = 0;
  for (const cat of DATA.categories) {
    const a = (cat.citations?.answers || [])[i];
    if (!a) continue;
    asked += a.asked; cited += a.cited; if (a.cited === 0) zeroCats++;
  }
  return { model, asked, cited, rate: asked ? cited / asked : 0, zeroCats };
});
const citeMost = [...citeHabit].sort((a, b) => b.rate - a.rate)[0];
const citeLeast = [...citeHabit].sort((a, b) => a.rate - b.rate)[0];
const catCiteRates = DATA.categories.map(cat => {
  const answers = cat.citations?.answers || [];
  const asked = answers.reduce((a, x) => a + x.asked, 0);
  const cited = answers.reduce((a, x) => a + x.cited, 0);
  return { cat, rate: asked ? cited / asked : 0,
    cons: avg(ALL.filter(x => x.cat.key === cat.key).map(x => x.m.consensus)) };
}).sort((a, b) => a.rate - b.rate);
const citeConsCorr = corr(catCiteRates.map(x => x.rate), catCiteRates.map(x => x.cons));

// 카테고리 밀도: 모든 카테고리가 TOP20을 보여주지만 전체 브랜드 풀은
// 극단적으로 다르다. 좁은 카테고리의 20위는 전체의 대부분이고, 넓은
// 카테고리의 20위는 빙산의 일각이라 같은 순위를 같은 무게로 읽으면 안 된다.
const densityCats = [...DATA.categories].sort((a, b) => a.brands - b.brands);
const densityMin = densityCats[0], densityMax = densityCats.at(-1);
const densityRatio = densityMax.brands / densityMin.brands;
const densityMedian = densityCats[Math.floor(densityCats.length / 2)].brands;
const densityQuartiles = [0, 1, 2, 3].map(q => {
  const group = densityCats.slice(q * 18, (q + 1) * 18);
  const items = ALL.filter(x => group.includes(x.cat));
  return { lo: group[0].brands, hi: group.at(-1).brands, cons: avg(items.map(x => x.m.consensus)) };
});
// 언급 집중도: TOP20 안에서도 언급이 상위권에 몰린 카테고리와 고르게
// 퍼진 카테고리가 다르다. 공식 순위 1~5위의 총 언급 비중으로 잰다.
const concentrationCats = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
  const total = items.reduce((a, x) => a + x.m.totalM, 0);
  return { cat, top5: total ? items.slice(0, 5).reduce((a, x) => a + x.m.totalM, 0) / total : 0,
    cons: avg(items.map(x => x.m.consensus)) };
}).sort((a, b) => b.top5 - a.top5);
const concentrationMedian = concentrationCats[Math.floor(concentrationCats.length / 2)].top5;
const concentrationCorr = corr(concentrationCats.map(x => x.top5), concentrationCats.map(x => x.cons));

// 위성 브랜드: 동반 언급(partners) 네트워크의 비대칭. 하위권은 상위권을
// 동반자로 올리지만 역방향은 절반뿐이고, 누구의 목록에도 없는 브랜드가
// 하위권에 몰린다. answers/partners 정의가 수집 데이터에 없어 비율로만 적는다.
const partnerRows = ALL.filter(x => x.row.partners?.length && x.row.answers);
const reciprocity = band => {
  const items = partnerRows.filter(x => band(x.row.rank));
  const inTop = items.filter(x => items.length && ALL.some(y => y.cat.key === x.cat.key && y.row.slug === x.row.partners[0].slug));
  const mutual = inTop.filter(x => {
    const partner = ALL.find(y => y.cat.key === x.cat.key && y.row.slug === x.row.partners[0].slug);
    return partner?.row.partners?.some(pp => pp.slug === x.row.slug);
  });
  return { n: inTop.length, mutual: mutual.length, rate: inTop.length ? mutual.length / inTop.length : 0 };
};
const recipTop = reciprocity(r => r <= 5), recipLow = reciprocity(r => r >= 11);
const orphanRate = band => {
  const items = ALL.filter(x => band(x.row.rank));
  const listed = new Set(ALL.flatMap(x => (x.row.partners || []).map(pp => x.cat.key + '/' + pp.slug)));
  const orphans = items.filter(x => !listed.has(x.cat.key + '/' + x.row.slug));
  return { n: items.length, orphans: orphans.length, rate: items.length ? orphans.length / items.length : 0 };
};
const orphanTop = orphanRate(r => r <= 5), orphanLow = orphanRate(r => r >= 11);
const concSorted = partnerRows.map(x => x.row.partners[0].answers / x.row.answers).sort((a, b) => a - b);
const concMedian = concSorted[Math.floor(concSorted.length / 2)];
const conc90 = partnerRows.filter(x => x.row.partners[0].answers / x.row.answers >= 0.9).length;
const conc100 = partnerRows.filter(x => x.row.partners[0].answers >= x.row.answers).length;

// 동시언급 허브: 위성 분석이 "누구 옆에 끼어 등장하나"라면, 이건 반대
// 방향인 "누가 남들의 동반자 목록에 가장 자주 지목되나"(진입 차수)다.
// 카테고리 안에서 다른 브랜드의 partners 목록에 오른 횟수를 세어, 순위·
// 합의도와 얼마나 겹치고 어디서 갈리는지 본다. 목록은 상위 3개만 수집돼
// 지목 횟수는 하한이다.
const hubCount = new Map();
for (const x of ALL) for (const pp of x.row.partners || [])
  hubCount.set(x.cat.key + '/' + pp.slug, (hubCount.get(x.cat.key + '/' + pp.slug) || 0) + 1);
for (const x of ALL) x.hubIndegree = hubCount.get(x.cat.key + '/' + x.row.slug) || 0;
const hubTop = [...ALL].sort((a, b) => b.hubIndegree - a.hubIndegree || a.row.rank - b.row.rank).slice(0, 8);
const hubZero = ALL.filter(x => x.hubIndegree === 0).length;
const hubCorrRank = corr(ALL.map(x => x.hubIndegree), ALL.map(x => x.row.rank));
const hubCorrCons = corr(ALL.map(x => x.hubIndegree), ALL.map(x => x.m.consensus));
const hubLowRank = ALL.filter(x => x.row.rank >= 11 && x.hubIndegree >= 5)
  .sort((a, b) => b.hubIndegree - a.hubIndegree || a.row.rank - b.row.rank);

// 중복 개체: 1,440개 슬롯이 실제 고유 개체 몇 개인지 slug 기준으로 센다.
const bySlug = new Map();
for (const x of ALL) { if (!bySlug.has(x.row.slug)) bySlug.set(x.row.slug, []); bySlug.get(x.row.slug).push(x); }
const uniqueEntities = bySlug.size;
const dupEntities = [...bySlug.values()].filter(v => v.length > 1).sort((a, b) => b.length - a.length);
const dupRows = dupEntities.flat();
const singleRows = ALL.filter(x => bySlug.get(x.row.slug).length === 1);
let maxOverlap = { a: null, b: null, n: 0 };
for (let i = 0; i < DATA.categories.length; i++) for (let j = i + 1; j < DATA.categories.length; j++) {
  const a = DATA.categories[i], b = DATA.categories[j];
  const slugsB = new Set(b.rows.map(r => r.slug));
  const n = a.rows.filter(r => slugsB.has(r.slug)).length;
  if (n > maxOverlap.n) maxOverlap = { a, b, n };
}

// 내 AI 프로필: 사용자가 실제로 쓰는 AI 하나를 고르면, 그 AI의 추천을
// 얼마나 의심해야 하는지를 개인 기준으로 보여준다. 교차 확인율(그 AI가
// 민 브랜드 중 다른 AI 3곳 이상도 미는 비율), 혼자 미는 브랜드, 단독
// 지지, 뜨거운/차가운 분야, 대표 독주 사례를 한 카드로 묶는다.
const myAIProfiles = MODELS.map((model, i) => {
  const cond = conditional[i], fp = fingerprints[i];
  const king = kingmaker.find(k => k.model === model);
  const soloTop = ALL.filter(x => x.m.topIdx === i && x.m.topShare >= 0.5 && x.m.totalM >= 8)
    .sort((a, b) => b.m.topShare - a.m.topShare).slice(0, 3);
  const caution = cond.rate >= 0.8 ? '대체로 다른 AI도 함께 밉니다. 그래도 영수증의 지지 AI 수는 확인하세요.'
    : cond.rate >= 0.65 ? '가끔 혼자 밉니다. 이 AI에서 본 추천은 영수증으로 한 번 더 확인하세요.'
    : '혼자 미는 경우가 잦습니다. 이 AI에서 본 추천은 다른 AI 합의부터 확인하세요.';
  return { model, i, cond, fp, king, soloTop, caution };
});
const myAIHTML = `<div class="myai-tabs" role="tablist" aria-label="내가 쓰는 AI 선택">
${myAIProfiles.map((p, j) => `<button type="button" role="tab" class="myai-tab" data-myai="${p.i}" aria-selected="${j === 0}" aria-controls="myai-panel-${p.i}" id="myai-tab-${p.i}">${esc(p.model.name)}</button>`).join('')}
</div>
${myAIProfiles.map((p, j) => `<article class="myai-panel" role="tabpanel" id="myai-panel-${p.i}" aria-labelledby="myai-tab-${p.i}"${j === 0 ? '' : ' hidden'}>
  <p class="myai-verdict"><strong>${esc(p.model.name)}</strong>에서 본 추천, ${esc(p.caution)}</p>
  <div class="myai-stats">
    <div><span class="myai-num">${Math.round(p.cond.rate * 100)}%</span><span class="myai-lab">교차 확인율<br>민 브랜드 ${p.cond.n}개 중 ${p.cond.corroborated}개는 다른 AI 3곳 이상도 밈</span></div>
    <div><span class="myai-num">${p.king.soloPush}개</span><span class="myai-lab">혼자 미는 브랜드<br>언급 절반 이상이 이 AI</span></div>
    <div><span class="myai-num">${p.king.soleSupport}개</span><span class="myai-lab">단독 지지<br>다른 AI는 외면하는데 혼자 지지</span></div>
    <div><span class="myai-num">${p.king.top1Changed}/72</span><span class="myai-lab">킹메이커<br>빼면 1위가 바뀌는 카테고리</span></div>
  </div>
  <p class="hint">다른 AI보다 세게 미는 분야는 <strong>${esc(p.fp.hot.rn)}</strong>(${(p.fp.hot.dev * 100).toFixed(1)}%p), 차갑게 보는 분야는 <strong>${esc(p.fp.cold.rn)}</strong>(${(p.fp.cold.dev * 100).toFixed(1)}%p)입니다. 평균 괴리는 ${(p.fp.div * 100).toFixed(1)}%p입니다.</p>
  ${p.soloTop.length ? `<p class="hint">대표 독주 사례: ${p.soloTop.map(x => `<a href="?brand=${encodeURIComponent(x.row.name)}&amp;cat=${encodeURIComponent(x.cat.key)}&amp;seen=${p.i}#checker">${esc(x.row.name)}</a>(${esc(x.cat.name)}, 언급의 ${Math.round(x.m.topShare * 100)}%)`).join(' · ')}</p>` : '<p class="hint">언급 절반 이상을 혼자 차지한 대표 독주 사례는 없습니다.</p>'}
</article>`).join('\n')}`;

// 합의도 0의 함정: 합의도 공식은 최저 언급률이 0이면 무조건 0이다. 즉 0은
// "완전 불일치"가 아니라 "한 곳의 침묵"일 수 있고, 질문이 적은 카테고리일수록
// 침묵이 잦다. 최고·최저를 뺀 절사 합의도와 질문 수 구간별 분포로 이를 분리하고,
// 절사 합의도가 지난주 순위 흔들림을 원래 합의도보다 잘 가르는지 검증한다.
const trimOf = rates => {
  const s = [...rates].sort((a, b) => a - b).slice(1, -1);
  const mx = Math.max(...s), mn = Math.min(...s);
  return (mx + mn) === 0 ? 0 : Math.round(100 * (1 - (mx - mn) / (mx + mn)));
};
for (const x of ALL) x.trimConsensus = trimOf(x.m.rates);
for (const x of withPrev) x.trimConsensus = trimOf(x.m.rates);
const consZero = ALL.filter(x => x.m.consensus === 0);
const consZeroSilent = consZero.filter(x => Math.min(...x.m.rates) === 0).length;
const consZeroSup4 = consZero.filter(x => x.m.support >= 4).length;
const consZeroTrim80 = consZero.filter(x => x.trimConsensus >= 80).length;
const avgTrim = avg(ALL.map(x => x.trimConsensus));
const consZeroTrimAvg = avg(consZero.map(x => x.trimConsensus));
// 침묵의 정체: 합의도 0을 만드는 침묵(언급 0회)이 어느 AI에서 오는지 센다.
// AI마다 언급 성향이 달라 침묵 빈도가 크게 다르고, 지지 4곳 이상인데 한 곳만
// 침묵한 브랜드는 그 AI가 누구인지에 따라 해석이 달라진다.
const silenceByModel = MODELS.map((model, i) => ({
  model,
  silent: ALL.filter(x => x.row.cells[i].mentions === 0).length,
  silentSup4: ALL.filter(x => x.row.cells[i].mentions === 0 && x.m.support >= 4).length,
  soleSilent: ALL.filter(x => x.row.cells[i].mentions === 0
    && x.row.cells.every((c, j) => j === i || c.mentions > 0)).length,
}));
const silenceMost = [...silenceByModel].sort((a, b) => b.silent - a.silent)[0];
const silenceLeast = [...silenceByModel].sort((a, b) => a.silent - b.silent)[0];
const silenceCells = silenceByModel.reduce((a, x) => a + x.silent, 0);

// 판정 경계 불안정: 지지 기준(언급률 10%) 바로 아래/위에 있는 칸은 언급
// 한 번 차이로 지지가 갈린다. 그런 칸을 실제로 ±1회 바꿔 지표를 다시
// 계산해, 판정 문구까지 뒤집히는 브랜드가 몇 개인지 센다. 판정을 단정으로
// 읽지 말고 경계 근처에서는 원본 mentions/trials를 같이 봐야 한다는 근거.
let borderCells = 0, borderFlipCells = 0;
const borderBrands = new Set(), borderFlipBrands = new Set();
for (const x of ALL) {
  x.row.cells.forEach((c, i) => {
    const th = Math.ceil(0.10 * c.trials - 1e-9);
    const d = c.mentions === th - 1 ? 1 : c.mentions === th ? -1 : 0;
    if (!d) return;
    borderCells++; borderBrands.add(x);
    const cloned = { ...x.row, cells: x.row.cells.map((y, j) =>
      j === i ? { ...y, mentions: y.mentions + d } : y) };
    if (verdict(metrics(cloned))[0] !== verdict(x.m)[0]) {
      borderFlipCells++; borderFlipBrands.add(x);
    }
  });
}
const silenceExamples = consZero.filter(x => x.m.support >= 5)
  .sort((a, b) => b.trimConsensus - a.trimConsensus || b.m.mean - a.m.mean).slice(0, 3);
const trialBands = [[0, 16], [17, 32], [33, Infinity]].map(([lo, hi]) => {
  const items = ALL.filter(x => x.m.cellTrials[0] >= lo && x.m.cellTrials[0] <= hi);
  const cats = [...new Set(items.map(x => x.cat))];
  return { items, cats: cats.length,
    qLo: cats.length ? Math.min(...cats.map(c => c.questions)) : 0,
    qHi: cats.length ? Math.max(...cats.map(c => c.questions)) : 0,
    tLo: items.length ? Math.min(...items.map(x => x.m.cellTrials[0])) : 0,
    tHi: items.length ? Math.max(...items.map(x => x.m.cellTrials[0])) : 0,
    cons: avg(items.map(x => x.m.consensus)), trim: avg(items.map(x => x.trimConsensus)),
    zero: items.filter(x => x.m.consensus === 0).length };
});
const minCellTrials = Math.min(...ALL.map(x => x.m.cellTrials[0]));
const maxCellTrials = Math.max(...ALL.map(x => x.m.cellTrials[0]));
const shakeQuartiles = get => {
  const s = [...withPrev].sort((a, b) => get(a) - get(b));
  return [0, 1, 2, 3].map(q => avg(s.slice(Math.floor(q * s.length / 4), Math.floor((q + 1) * s.length / 4))
    .map(x => Math.abs(x.move))));
};
const consQuartiles = shakeQuartiles(x => x.m.consensus);
const trimQuartiles = shakeQuartiles(x => x.trimConsensus);
const consShakeCorr = corr(withPrev.map(x => x.m.consensus), withPrev.map(x => Math.abs(x.move)));
const trimShakeCorr = corr(withPrev.map(x => x.trimConsensus), withPrev.map(x => Math.abs(x.move)));

// 공식 점수 감사: 공식 순위는 rankings API의 score 내림차순이지만, 언급 횟수
// 순서와는 다르다. 이웃 순위 역전(위 순위가 아래보다 총 언급이 적은 쌍),
// 언급 순위(동률은 같은 순위)와의 차이, 언급 1회당 점수(score/총 언급)의
// 카테고리 안 편차를 재고, score를 AI별 언급 횟수 여섯 개로 선형 회귀(절편
// 없음)해 "어느 AI의 언급 1회가 몇 점으로 환산되는가"를 역산한다. 실제 점수
// 공식은 수집 데이터에 없으므로 회귀 계수는 근사로만 제시하고, 상대오차와
// 언급 20회 이상 부분집합 민감도를 함께 찍어 과장하지 않는다.
const scorePairs = DATA.categories.flatMap(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
  return items.slice(0, -1).map((x, i) => ({ cat, upper: x, lower: items[i + 1] }));
});
const scoreOrderViolations = scorePairs.filter(p => p.upper.row.score < p.lower.row.score).length;
// 점수 간격 해상도: 이웃 순위의 상대 점수차가 작으면 순위 한 칸이 실력
// 차이가 아니라 소수점 차이다. 통계적 동률(언급률)과 나란히 읽는다.
const scoreGaps = scorePairs.map(p => p.upper.row.score ? (p.upper.row.score - p.lower.row.score) / p.upper.row.score : 0);
const scoreGapMedian = median(scoreGaps);
const scoreGapUnder1 = scoreGaps.filter(g => g < 0.01).length;
const scoreGapUnder5 = scoreGaps.filter(g => g < 0.05).length;
const mentionInversions = scorePairs.filter(p => p.upper.m.totalM < p.lower.m.totalM);
const mentionEqualPairs = scorePairs.filter(p => p.upper.m.totalM === p.lower.m.totalM).length;
const inversionCats = new Set(mentionInversions.map(p => p.cat.key)).size;
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key);
  for (const x of items)
    x.mentionRank = 1 + items.filter(o => o.m.totalM > x.m.totalM).length;
}
const mentionRankDiffs = ALL.map(x => Math.abs(x.mentionRank - x.row.rank));
const mentionRankMeanDiff = avg(mentionRankDiffs);
const mentionRankGap5 = mentionRankDiffs.filter(d => d >= 5).length;
const mentionRankExact = mentionRankDiffs.filter(d => d === 0).length;
const top1NotMentionMax = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const top1 = items.find(x => x.row.rank === 1);
  const mentionMax = [...items].sort((a, b) => b.m.totalM - a.m.totalM || a.row.rank - b.row.rank)[0];
  return { cat, top1, mentionMax, gap: mentionMax.m.totalM - top1.m.totalM };
}).filter(x => x.mentionMax.row.rank !== 1).sort((a, b) => b.gap - a.gap);
const spmItems = ALL.filter(x => x.m.totalM >= 8)
  .map(x => ({ x, spm: x.row.score / x.m.totalM,
    weightedShare: x.m.mentions.reduce((a, m, i) => a + m * MODELS[i].weight, 0) / x.m.totalM }));
const spmMedian = median(spmItems.map(r => r.spm));
const spmCatRatios = DATA.categories.map(cat => {
  const vals = spmItems.filter(r => r.x.cat.key === cat.key).map(r => r.spm);
  return vals.length ? Math.max(...vals) / Math.min(...vals) : 1;
});
const spmRatioMedian = median(spmCatRatios);
const spmRatio15Cats = spmCatRatios.filter(r => r >= 1.5).length;
// 카테고리 평균을 뺀 뒤의 상관: 카테고리 규모 차이를 걷어내고 같은 카테고리
// 안에서 "가중치 큰 AI가 민 브랜드일수록 언급 1회당 점수가 높은가"만 본다.
const demeaned = get => DATA.categories.flatMap(cat => {
  const rows = spmItems.filter(r => r.x.cat.key === cat.key);
  const mean = avg(rows.map(get));
  return rows.map(r => get(r) - mean);
});
const spmWeightedCorr = corr(demeaned(r => r.spm), demeaned(r => r.weightedShare));
// 정규방정식 (XᵀX)β = Xᵀy 를 부분 피벗 가우스 소거로 푼다. 피벗이 사실상
// 0이면 그 계수는 0으로 두어 NaN이 화면에 찍히지 않게 한다.
function olsMentions(items) {
  const k = MODELS.length;
  const a = Array.from({ length: k }, () => new Array(k + 1).fill(0));
  for (const x of items) for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) a[i][j] += x.m.mentions[i] * x.m.mentions[j];
    a[i][k] += x.m.mentions[i] * x.row.score;
  }
  for (let col = 0; col < k; col++) {
    let pivot = col;
    for (let r = col + 1; r < k; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    if (Math.abs(a[col][col]) < 1e-9) continue;
    for (let r = 0; r < k; r++) {
      if (r === col) continue;
      const factor = a[r][col] / a[col][col];
      for (let c = col; c <= k; c++) a[r][c] -= factor * a[col][c];
    }
  }
  const coef = a.map((row, i) => Math.abs(row[i]) < 1e-9 ? 0 : row[k] / row[i]);
  const meanY = avg(items.map(x => x.row.score));
  let ssRes = 0, ssTot = 0; const relErrs = [];
  for (const x of items) {
    const pred = coef.reduce((s, c, i) => s + c * x.m.mentions[i], 0);
    ssRes += (x.row.score - pred) ** 2; ssTot += (x.row.score - meanY) ** 2;
    if (x.row.score > 0) relErrs.push(Math.abs(x.row.score - pred) / x.row.score);
  }
  return { coef, r2: ssTot ? 1 - ssRes / ssTot : 0, medianRelErr: median(relErrs), n: items.length };
}
const scoreOls = olsMentions(ALL);
const scoreOls20 = olsMentions(ALL.filter(x => x.m.totalM >= 20));
const coefMaxIdx = scoreOls.coef.indexOf(Math.max(...scoreOls.coef));
const coefMinIdx = scoreOls.coef.indexOf(Math.min(...scoreOls.coef));
const coefPerWeight = scoreOls.coef.map((c, i) => c / MODELS[i].weight);
const coefPerWeightSorted = [...coefPerWeight].sort((a, b) => a - b);
const perWeightOrder = MODELS.map((_, i) => i).sort((a, b) => coefPerWeight[a] - coefPerWeight[b]);

// 전체 조망: 카테고리별로 흩어진 1,440개를 한 화면에서 본다. 판정 분포,
// 합의도 구간 분포, 72×20 합의도 히트맵(행=카테고리, 열=공식 순위).
const verdictCounts = {};
for (const x of ALL) { const [v] = verdict(x.m); verdictCounts[v] = (verdictCounts[v] || 0) + 1; }
const consensusBands = Array.from({length:10},(_,i)=>({lo:i*10,hi:i*10+9,n:ALL.filter(x=>x.m.consensus>=i*10&&x.m.consensus<=(i===9?100:i*10+9)).length}));
const bandMax = Math.max(...consensusBands.map(b=>b.n));
const heatCats = DATA.categories.map(cat=>{
  const items = ALL.filter(x=>x.cat.key===cat.key).sort((a,b)=>a.row.rank-b.row.rank);
  return {cat, items, avgC: Math.round(avg(items.map(x=>x.m.consensus)))};
}).sort((a,b)=>b.avgC-a.avgC);
const heatColor = c => c>=80?'#2e7d4f':c>=60?'#7fb069':c>=40?'#e0b34c':c>=20?'#d97b4f':'#b3372a';
const heatRows = heatCats.map(({cat,items,avgC})=>`<tr data-heat-cat="${esc(cat.key)}" data-avg-consensus="${avgC}" data-root="${esc(cat.rootName)}" data-name="${esc(cat.name)}"><th scope="row"><a href="c/${esc(cat.key)}/">${esc(cat.name)}</a> <span class="cat-avg">${avgC}</span></th>${items.map(x=>`<td data-verdict="${esc(verdict(x.m)[0])}" style="background:${heatColor(x.m.consensus)}"><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(cat.key)}#checker" title="${esc(x.row.name)} (${esc(cat.name)} ${x.row.rank}위) 합의도 ${x.m.consensus} · 지지 ${x.m.support}/6 · 유효기간 ${expiryShortOf(x.m)}" aria-label="${esc(x.row.name)} 합의도 ${x.m.consensus} 검사하기">${x.m.consensus}</a></td>`).join('')}</tr>`).join('\n');
const overviewHTML = `<p>판정 분포: ${Object.entries(verdictCounts).sort((a,b)=>b[1]-a[1]).map(([v,n])=>`<strong>${esc(v)} ${n}개</strong> (${Math.round(n/ALL.length*100)}%)`).join(' · ')}. 합의도 중앙값은 ${[...ALL].sort((a,b)=>a.m.consensus-b.m.consensus)[Math.floor(ALL.length/2)].m.consensus}, 합의도 80 이상은 ${ALL.filter(x=>x.m.consensus>=80).length}개, 20 미만은 ${ALL.filter(x=>x.m.consensus<20).length}개입니다.</p>
<div class="bars" role="img" aria-label="합의도 구간별 브랜드 수: ${consensusBands.map(b=>`${b.lo}~${b.hi} ${b.n}개`).join(', ')}">${consensusBands.map(b=>`<div class="bar-row"><span class="m">합의도 ${b.lo}~${b.hi}</span><span class="bar-track"><span class="bar-fill calm" style="width:${Math.round(b.n/bandMax*100)}%"></span></span><span class="v">${b.n}개</span></div>`).join('')}</div>
<p class="hint">아래 히트맵은 72개 카테고리(행, 평균 합의도 높은 순) × 공식 순위 1~20위(열) 전체 ${ALL.length}개 브랜드입니다. 칸 숫자는 합의도, 색이 초록일수록 여섯 AI가 고르게, 빨갈수록 갈립니다. 칸을 누르면 그 브랜드 영수증으로 갑니다. 행 정렬 버튼으로 합의가 낮은 카테고리부터, 또는 분야·이름 순으로 다시 줄 세울 수 있습니다.</p>
<div class="heat-filters" role="group" aria-label="히트맵 행 정렬"><span class="hint">행 정렬</span>${[['avg-desc','합의 높은 순'],['avg-asc','합의 낮은 순'],['root-name','분야·이름 순']].map(([v,label],i)=>`<button type="button" class="alt-btn heat-sort" data-heat-sort="${v}" aria-pressed="${i===0}">${label}</button>`).join('')}<span class="hint" id="heatSortStatus" role="status"></span></div>
<div class="heat-filters" role="group" aria-label="히트맵 판정 필터">${['전체', ...Object.entries(verdictCounts).sort((a,b)=>b[1]-a[1]).map(([v])=>v)].map((v,i)=>`<button type="button" class="alt-btn heat-filter" data-heat-filter="${esc(v)}" aria-pressed="${i===0}">${esc(v)}${v==='전체' ? ` ${ALL.length}` : ` ${verdictCounts[v]}`}</button>`).join('')}<span class="hint" id="heatFilterStatus" role="status"></span></div>
<div class="table-scroll" tabindex="0" role="region" aria-label="전체 브랜드 합의도 히트맵 (좌우 스크롤 가능)"><table class="corr heatmap"><tr><th>카테고리 (평균)</th>${Array.from({length:20},(_,i)=>`<th>${i+1}위</th>`).join('')}</tr>${heatRows}</table></div>`;

// 전체 브랜드 탐색기: 히트맵이 "어디가 갈리나"의 조망이라면, 탐색기는
// 1,440개를 이름·분야·판정·지지로 걸러 정렬해 후보를 좁히는 도구다.
// 정적 HTML에는 버팀 점수 상위 20개를 박아 스크립트 없이도 읽히고,
// app.js가 데이터 도착 후 같은 표를 조건대로 다시 그린다.
const explorerTop = [...ALL].sort((a, b) => b.m.robustScore - a.m.robustScore || b.m.mean - a.m.mean).slice(0, 20);
const explorerRowHTML = x => `<tr><td class="bname"><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}#checker">${esc(x.row.name)}</a></td><td>${esc(x.cat.rootName)} · ${esc(x.cat.name)}</td><td>${x.row.rank}위</td><td>${esc(verdict(x.m)[0])}</td><td>${x.m.consensus}</td><td>${x.m.support}/6</td><td>${pct(x.m.mean)}</td><td>${x.m.robustScore}</td><td>${expiryShortOf(x.m)}</td><td class="rates">${x.m.mentions.join('·')}/${x.m.cellTrials[0]}</td></tr>`;
// 결정 프리셋: 조건 조합을 몰라도 구매 판단에 바로 쓰는 세 묶음을 한 번에 건다.
// 안전 후보(지지 5곳 이상·무너짐 10 이하·합의도 50 이상), 숨은 합의(공식 11위
// 아래인데 합의도 80 이상), 흔들릴 위험(가장 많이 민 AI를 빼면 평균 언급률이
// 40% 이상 무너짐). 개수는 전부 실측 재계산값이다.
const explorerPresets = [
  ['safe', '안전 후보', '지지 5곳 이상 · 무너짐 10 이하 · 합의도 50 이상', x => x.m.support >= 5 && x.m.fragility <= 10 && x.m.consensus >= 50],
  ['hidden', '숨은 합의', '공식 11위 아래인데 합의도 80 이상', x => x.row.rank >= 11 && x.m.consensus >= 80],
  ['risk', '흔들릴 위험', '무너짐 지수 40 이상', x => x.m.fragility >= 40],
].map(([key, label, desc, test]) => ({ key, label, desc, n: ALL.filter(test).length }));
const explorerHTML = `<div class="heat-filters" role="group" aria-label="탐색기 결정 프리셋"><span class="hint">바로 좁히기</span>${explorerPresets.map(p => `<button type="button" class="alt-btn" data-explorer-preset="${p.key}" aria-pressed="false" title="${esc(p.desc)}">${p.label} ${p.n}개</button>`).join('')}<span class="hint">${explorerPresets.map(p => `${p.label}: ${esc(p.desc)}`).join(' · ')}</span></div>
    <div class="explorer-controls">
      <label>이름 <input id="explorerQ" type="search" placeholder="브랜드 이름 일부" autocomplete="off"></label>
      <label>분야 <select id="explorerRoot"><option value="">전체 분야</option>${rootsList.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}</select></label>
      <label>판정 <select id="explorerVerdict"><option value="">전체 판정</option>${Object.keys(verdictCounts).map(v => `<option value="${esc(v)}">${esc(v)} ${verdictCounts[v]}개</option>`).join('')}</select></label>
      <label>지지 AI <select id="explorerSupport"><option value="0">제한 없음</option><option value="4">4곳 이상</option><option value="5">5곳 이상</option><option value="6">6곳 전부</option></select></label>
      <button type="button" class="alt-btn" id="explorerCsv">필터 결과 전체 CSV</button>
      <button type="button" class="alt-btn" id="explorerShare">이 조건 주소 복사</button>
      <label>정렬 <select id="explorerSort"><option value="robust">버팀 점수 높은 순</option><option value="consensus">합의도 높은 순</option><option value="mean">평균 언급률 높은 순</option><option value="support">지지 AI 많은 순</option><option value="fragility">무너짐 낮은 순</option><option value="rank">공식 순위 높은 순</option></select></label>
    </div>
    <p class="hint" id="explorerStatus" role="status">전체 ${ALL.length.toLocaleString('ko-KR')}개 중 버팀 점수 상위 20개입니다. 조건을 바꾸면 주소에도 함께 담겨, 그 주소를 열면 같은 조건으로 복원됩니다. 원본 칸은 AI별 mentions 여섯 개와 AI당 trials입니다.</p>
    <div class="table-scroll" tabindex="0" role="region" aria-label="전체 브랜드 탐색 표 (좌우 스크롤 가능)"><table class="corr explorer-table">
      <tr><th scope="col">브랜드</th><th scope="col">분야 · 카테고리</th><th scope="col">공식 순위</th><th scope="col">판정</th><th scope="col">합의도</th><th scope="col">지지 AI</th><th scope="col">평균 언급률</th><th scope="col">버팀 점수</th><th scope="col">추천 유효기간</th><th scope="col">원본 mentions/trials</th></tr>
      <tbody id="explorerBody">
${explorerTop.map(explorerRowHTML).join('\n')}
      </tbody>
    </table></div>`;

const gauges = [
  [avgConsensus, '전체 평균 합의도', '#c47b12'],
  [solo.length, '한 AI만 미는 브랜드', '#b3372a'],
  [consensusList.length, '여섯 AI 합의 브랜드', '#2e7d4f'],
  [DATA.categories.length, '잰 카테고리', '#1c1a15'],
].map(([v, lab, color]) => `<div class="gauge"><div class="num">${v}</div>${gaugeSVG(v, color)}<div class="lab">${lab}</div></div>`).join('\n');

// 히어로 핵심 발견 4개: 심사위원이 스크롤 전에 가치를 읽도록, 서로 다른
// 질문에 답하는 실측만 골랐다 — (1) 추천은 언제까지 믿을 수 있는가(유효기간,
// 이 작품의 차별점이라 첫 카드), (2) 판정이 실제로 예측하는가(흔들림),
// (3) 1위를 믿을 수 있는가(통계적 동률), (4) 공식 순위는 무엇을 재는가
// (점수 감사). 숫자는 전부 위 분석 변수에서 오며 카드 전체가 근거 섹션
// 링크다. 게이지(평균 합의도 등 원시 개수)와 겹치지 않게 발견 중심으로 둔다.
const heroExpiryDist = expiryDistOf(ALL);
const heroFindings = [
  { href: '#checker', tone: 'red', eyebrow: '발견 1 · 추천 유효기간',
    num: Math.round((heroExpiryDist.hold + heroExpiryDist.mid) / ALL.length * 100), unit: '%',
    claim: '순위권 추천 대부분은 한 주를 온전히 못 버팁니다',
    evidence: `브랜드 ${ALL.length.toLocaleString('ko-KR')}개 중 이미 만료에 가까움 ${heroExpiryDist.hold}개 · 다음 측정 전까지만 ${heroExpiryDist.mid}개 · 다음 주 측정까지 ${heroExpiryDist.go}개 — 영수증마다 유효기간 스탬프` },
  { href: '#shake', tone: 'red', eyebrow: '발견 2 · 흔들림 검증',
    num: (soloAbs / Math.max(consAbs, 0.01)).toFixed(0), unit: '배',
    claim: '한 AI만 미는 브랜드는 합의 브랜드보다 다음 주 순위가 더 흔들립니다',
    evidence: `평균 ${soloAbs.toFixed(1)}계단 vs ${consAbs.toFixed(2)}계단 · 차이의 부트스트랩 95% 구간 ${shakeDiffCI[0].toFixed(1)}~${shakeDiffCI[1].toFixed(1)}계단` },
  { href: '#rank-illusion', tone: 'amber', eyebrow: '발견 3 · 1위 착시',
    num: Math.round(tie12 / DATA.categories.length * 100), unit: '%',
    claim: '대부분의 카테고리에서 1위와 2위는 통계적으로 동률입니다',
    evidence: `카테고리 ${DATA.categories.length}곳 중 ${tie12}곳 · 언급률 차이가 측정 오차 안` },
  { href: '#score-audit', tone: 'ink', eyebrow: '발견 4 · 공식 점수 감사',
    num: Math.round(mentionInversions.length / scorePairs.length * 100), unit: '%',
    claim: '공식 순위는 언급 횟수와 자주 거꾸로입니다',
    evidence: `이웃 순위 ${scorePairs.length.toLocaleString('ko-KR')}쌍 중 ${mentionInversions.length}쌍 역전 · 최다 언급 브랜드가 1위가 아닌 곳 ${top1NotMentionMax.length}/${DATA.categories.length}곳` },
].map(f => `<li><a class="hero-card tone-${f.tone}" href="${f.href}">
<span class="hero-eyebrow">${f.eyebrow}</span>
<span class="hero-num">${f.num}<small>${f.unit}</small></span>
<span class="hero-claim">${f.claim}</span>
<span class="hero-evidence">${f.evidence}</span>
<span class="hero-more">근거 보기 →</span></a></li>`).join('\n');

// 브랜드 착지 페이지 경로: 검색에서 브랜드 이름으로 바로 들어오는 길.
// 카테고리 페이지(72개)만으로는 브랜드 1,440개가 ?brand= 쿼리 뒤에 숨어
// 검색 착지가 안 되므로, 브랜드마다 정적 페이지(b/{cat}/{slug}/)를 만든다.
const brandPath = x => `b/${x.cat.key}/${encodeURIComponent(x.row.slug)}/`;
const receiptPath = x => `?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}#checker`;
// 검사기 예시 칩: 빈 검색창에서 시작하지 않게, 판정이 서로 다른 실측
// 사례 세 개(독주·합의·1위 착시)를 한 번 눌러 영수증으로 보게 한다.
const rank1WeakExample = ALL.filter(x => x.row.rank === 1 && x.m.support < 5)
  .sort((a, b) => a.m.support - b.m.support || a.m.consensus - b.m.consensus)[0];
const exampleChips = [
  solo[0] && { x: solo[0], label: '한 AI만 미는 사례', tone: 'red',
    note: `${MODELS[solo[0].m.topIdx].name} 비중 ${pct(solo[0].m.topShare)}` },
  consensusList[0] && { x: consensusList[0], label: '여섯 AI 합의 사례', tone: 'green',
    note: `합의도 ${consensusList[0].m.consensus} · 지지 6/6` },
  rank1WeakExample && { x: rank1WeakExample, label: '1위 착시 사례', tone: 'amber',
    note: `${rank1WeakExample.cat.name} 1위인데 지지 ${rank1WeakExample.m.support}/6` },
].filter(Boolean).map(c => `<a class="example-chip tone-${c.tone}" href="${receiptPath(c.x)}"><span class="chip-label">${c.label}</span><strong>${esc(c.x.row.name)}</strong><span class="chip-note">${esc(c.note)} →</span></a>`).join('\n');

const fieldConsensus = rootsList.map(rn => {
  const items = ALL.filter(x => x.cat.rootName === rn);
  return { rn, avg: Math.round(avg(items.map(x => x.m.consensus))), n: items.length,
           cats: DATA.categories.filter(c => c.rootName === rn).length,
           solo: items.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8).length,
           cons80: items.filter(x => x.m.consensus >= 80).length,
           zero: items.filter(x => x.m.consensus === 0).length,
           robust: Math.round(avg(items.map(x => x.m.robustScore))),
           weakTop1: items.filter(x => x.row.rank === 1 && x.m.support < 5).length };
}).sort((a,b) => b.avg - a.avg);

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
const desc = `순위표가 아닙니다. AI 추천의 반품 가능성 검사 — 결제 직전, 여섯 AI의 합의인지 한 AI의 독주인지 재서 구매 전 검증 영수증·다음 행동·추천 유효기간을 찍어줍니다. GenRank.com 실측 카테고리 ${DATA.categories.length}개·브랜드 ${ALL.length.toLocaleString('ko-KR')}개, 평균 합의도 ${avgConsensus}, 한 AI만 미는 브랜드 ${solo.length}개.`;
// 검색·공유 메타 공통 조각: og 이미지 크기·대체 텍스트, twitter 카드, 파비콘까지
// 루트와 카테고리 72개 페이지가 같은 규칙으로 찍히게 한곳에서 만든다.
const ogAlt = `AI 추천 편향 계기판 — 순위표가 아닙니다, AI 추천 반품 가능성 검사. 브랜드 ${ALL.length.toLocaleString('ko-KR')}개 중 추천 유효기간이 이미 만료에 가까운 브랜드 ${expiryDistOf(ALL).hold}개, 다음 주 측정까지 버티는 브랜드 ${expiryDistOf(ALL).go}개. 카테고리 ${DATA.categories.length}개, 출처 GenRank.com`;
const favicon = `<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%231c1a15'/%3E%3Cpath d='M10 44 A24 24 0 0 1 54 44' fill='none' stroke='%23f7f3ea' stroke-width='7'/%3E%3Cline x1='32' y1='44' x2='44' y2='28' stroke='%23c47b12' stroke-width='6'/%3E%3C/svg%3E">`;
const socialMeta = (title, description, url, type = 'website', extra = '', opts = {}) => `<meta name="robots" content="index, follow, max-image-preview:large">
<meta name="theme-color" content="#f7f3ea">
<meta property="og:site_name" content="${esc(opts.siteName || 'AI 추천 편향 계기판')}">
<meta property="og:locale" content="${opts.locale || 'ko_KR'}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="${type}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${BASE}og.png">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(opts.alt || ogAlt)}">${extra}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${BASE}og.png">
<meta name="twitter:image:alt" content="${esc(opts.alt || ogAlt)}">
${favicon}`;
// 루트 FAQ: JSON-LD와 화면 본문이 같은 배열에서 나오게 해 구조화데이터가
// 화면에 없는 내용을 주장하지 않게 한다. 수치는 전부 위에서 실측한 값이다.
const condSorted = [...conditional].sort((a, b) => a.rate - b.rate);
const faqItems = [
  { q: 'AI 추천 편향 계기판은 무엇을 검사하나요?', href: '#checker', link: '브랜드 검사하기',
    a: `여섯 AI(${MODELS.map(m => m.name).join(', ')})가 같은 브랜드를 고르게 미는지, 한 AI만 미는지를 GenRank.com API 데이터로 검사해 구매 전 검증 영수증으로 보여줍니다. 지금 측정 구간은 ${W.from_week}부터 ${W.to_week}까지 최근 4주이고, 카테고리 ${DATA.categories.length}개·브랜드 ${ALL.length.toLocaleString('ko-KR')}개를 잽니다.` },
  { q: '합의도가 높으면 좋은 제품인가요?', href: '#overview', link: '전체 조망 보기',
    a: `아닙니다. 합의도는 AI들이 같은 말을 하는 정도만 재며 품질이나 판매 순위를 뜻하지 않습니다. 전체 평균 합의도는 ${avgConsensus}이고, 합의도 80 이상에 여섯 AI가 모두 언급률 30% 이상으로 미는 브랜드는 ${consensusList.length}개뿐입니다. 같은 출처를 본 결과일 수도 있어 근거 출처의 한 우물 지수도 함께 표시합니다.` },
  { q: '한 AI만 미는 브랜드는 왜 조심해야 하나요?', href: '#shake', link: '흔들림 검증 보기',
    a: `전체 언급의 절반 이상이 한 AI에서 나오고 지지 AI가 2곳 이하인 브랜드가 ${solo.length}개 있습니다. 이런 브랜드는 지난주에서 이번 주로 순위가 평균 ${soloAbs.toFixed(1)}계단 흔들렸고, 여섯 AI가 합의한 브랜드는 평균 ${consAbs.toFixed(2)}계단만 움직였습니다. 평균 차이의 부트스트랩 95% 구간은 ${shakeDiffCI[0].toFixed(1)}~${shakeDiffCI[1].toFixed(1)}계단입니다. 한 AI 답변만 보고 샀다면 다른 AI들은 동의하지 않았을 수 있습니다.` },
  { q: '카테고리 1위면 여섯 AI가 합의한 건가요?', href: '#rank-illusion', link: '1위 착시 분석 보기',
    a: `아닙니다. 카테고리 1위 ${rankBands[0].n}개 중 지지 AI가 5곳에 못 미치는 브랜드가 ${rank1Weak.length}개이고, 1위와 2위는 카테고리 ${DATA.categories.length}개 중 ${tie12}개에서 언급률 차이가 측정 오차 안이라 통계적으로 동률입니다. 순위는 공식 점수, 합의는 AI들 사이의 고름이라 서로 다른 질문에 답합니다.` },
  { q: '공식 1위는 가장 많이 언급된 브랜드인가요?', href: '#score-audit', link: '공식 점수 감사 보기',
    a: `아닙니다. 공식 순위는 rankings API의 점수(score) 순서와 이웃 순위 ${scorePairs.length.toLocaleString('ko-KR')}쌍 전부 일치하지만, 위 순위가 아래 순위보다 총 언급 횟수가 적은 쌍이 ${mentionInversions.length}쌍(${Math.round(mentionInversions.length / scorePairs.length * 100)}%)이고, 언급 횟수가 가장 많은 브랜드가 1위가 아닌 카테고리가 ${DATA.categories.length}개 중 ${top1NotMentionMax.length}개입니다. AI별 언급 횟수로 점수를 역산하면 언급 1회의 추정 점수가 ${MODELS[coefMaxIdx].name} ${scoreOls.coef[coefMaxIdx].toFixed(2)}점 대 ${MODELS[coefMinIdx].name} ${scoreOls.coef[coefMinIdx].toFixed(2)}점으로 어느 AI가 밀었는지에 따라 달라집니다.` },
  { q: '여섯 AI 합의는 독립된 여섯 곳의 합의인가요?', href: '#families', link: '독립 목소리 검사 보기',
    a: `아닙니다. 여섯 화면의 제공자는 ${familyNamesAll.join('·')} 네 가족뿐이라, Google과 Naver가 각각 두 화면을 차지합니다. 가족 지지 4/4인 브랜드는 ${famSupportDist[4].toLocaleString('ko-KR')}개이고, 언급 비중으로 잰 실효 AI 수의 중앙값은 ${effMedian.toFixed(1)}곳입니다. 영수증에 가족 합의도와 실효 AI 수를 따로 찍는 이유입니다.` },
  { q: '합의도 0인 브랜드는 버려야 하나요?', href: '#silence', link: '합의도 0의 함정 보기',
    a: `합의도 0인 브랜드는 전체 ${ALL.length.toLocaleString('ko-KR')}개 중 ${consZero.length}개인데, 그중 ${consZeroSup4}개는 지지 AI가 4곳 이상입니다. 최저 언급률이 0이면 합의도가 무조건 0이 되는 공식이라, 한 곳의 침묵이 점수를 0으로 만든 경우가 많습니다. 최고·최저를 뺀 절사 합의도와 지지 AI 수를 함께 읽어야 합니다.` },
  { q: '어느 AI의 추천을 가장 의심해야 하나요?', href: '#corroboration', link: '교차 확인율 보기',
    a: `각 AI가 언급률 10% 이상으로 민 브랜드 중 다른 AI 3곳 이상도 지지한 교차 확인율은 ${condSorted[0].model.name}가 ${Math.round(condSorted[0].rate * 100)}%로 가장 낮고, ${condSorted.at(-1).model.name}가 ${Math.round(condSorted.at(-1).rate * 100)}%로 가장 높습니다. 브랜드 검사에서 어느 AI에서 본 추천인지 고르면 이 기준을 영수증에 같이 찍어줍니다.` },
  { q: '무너짐 지수는 무엇인가요?', href: '#checker', link: '브랜드 검사하기',
    a: '가장 많이 민 AI 한 곳을 빼는 반사실 검사입니다. 뺐을 때 나머지 다섯 AI의 평균 언급률이 원래 평균보다 얼마나 줄어드는지를 비율로 나타내며, 높을수록 그 한 AI가 사라지면 같이 무너지는 추천입니다.' },
  { q: '데이터는 어디서 오고 얼마나 자주 갱신되나요?', href: '#categories', link: '카테고리별 계기판 보기',
    a: `모든 숫자는 GenRank.com API v2 응답입니다. 모델·카테고리·매트릭스·순위·동시언급·인용 출처·실제 질문 엔드포인트를 수집해 정적 데이터로 저장하고, 수집 시각은 ${DATA.collectedAt.slice(0, 10)}입니다. GenRank.com 측정이 새 주로 넘어가면 다시 수집해 영수증을 새로 찍습니다.` },
  { q: 'AI가 준 답변을 통째로 검사할 수 있나요?', href: '#paste-audit', link: 'AI 답변 붙여넣기 검사',
    a: `네. ChatGPT·Claude·Gemini·네이버 AI가 준 추천 답변을 붙여넣으면 그 안에 등장한 브랜드(카테고리 ${DATA.categories.length}개·브랜드 ${ALL.length.toLocaleString('ko-KR')}개 안에서)를 찾아 평균 합의도, 한 AI만 미는 브랜드가 몇 개인지, 가장 버티는 브랜드와 가장 약한 브랜드를 한 번에 판정합니다. 붙여넣은 글은 브라우저 안에서만 처리되고 전송·저장되지 않습니다.` },
  { q: '검사하려는 브랜드가 없으면 어떻게 하나요?', href: '#categories', link: '카테고리별 계기판 보기',
    a: `이 계기판은 카테고리마다 상위 ${ALL.length / DATA.categories.length}개 브랜드만 검사합니다. 순위권 밖 브랜드는 없다고 단정하지 않고 못 찾음으로 표시하니, 띄어쓰기나 이름 표기를 바꿔 다시 검색해 보세요. 같은 이름이 여러 카테고리에 있으면 카테고리를 골라 각각 검사할 수 있습니다.` },
];
const faqHTML = faqItems.map(f => `<dt>${esc(f.q)}</dt><dd>${esc(f.a)} <a href="${f.href}">${esc(f.link)}</a></dd>`).join('\n');


// 가중치 역설: 패널 가중치(models API)가 가장 큰 AI가 실제로는 가장 차갑게
// 미는지 잰다. 브랜드마다 언급률이 단독 최고/최저인 AI를 세고(동률은 제외),
// 가중 언급률로 다시 줄 세우면 단순 평균·공식 순위와 1위가 몇 곳 갈리는지 본다.
// 가중치는 "얼마나 믿을지"의 선언인데, 그 AI의 추천 성향과 어긋나면 순위판의
// 무게중심이 어디에 있는지 사용자가 알아야 한다.
const weightRows = MODELS.map((model, i) => ({
  model,
  meanRate: avg(ALL.map(x => x.m.rates[i])),
  soleMax: ALL.filter(x => x.m.rates[i] === Math.max(...x.m.rates)
    && x.m.rates.filter(r => r === x.m.rates[i]).length === 1).length,
  soleMin: ALL.filter(x => x.m.rates[i] === Math.min(...x.m.rates)
    && x.m.rates.filter(r => r === x.m.rates[i]).length === 1).length,
}));
const weightHeaviest = [...weightRows].sort((a, b) => b.model.weight - a.model.weight)[0];
const weightColdest = [...weightRows].sort((a, b) => b.soleMin - a.soleMin)[0];
const weightWarmest = [...weightRows].sort((a, b) => b.soleMax - a.soleMax)[0];
let weightedTopVsMean = 0, weightedTopVsOfficial = 0, weightedGap5 = 0;
const weightedGaps = [];
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const byW = [...items].sort((a, b) => b.m.weightedMean - a.m.weightedMean || b.m.mean - a.m.mean);
  const byM = [...items].sort((a, b) => b.m.mean - a.m.mean);
  if (byW[0] !== byM[0]) weightedTopVsMean++;
  if (byW[0].row.rank !== 1) weightedTopVsOfficial++;
  byW.forEach((x, i) => { const g = Math.abs(i - byM.indexOf(x)); weightedGaps.push(g); if (g >= 5) weightedGap5++; });
}
const weightedMeanGap = avg(weightedGaps);
const weightedAbsDiff = avg(ALL.map(x => Math.abs(x.m.weightedMean - x.m.mean)));


// 지지 기준선의 카테고리 왜곡: 지지 AI(언급률 10% 이상)는 고정 기준선이라,
// 브랜드 풀이 넓어 언급률이 전반적으로 낮은 카테고리에서는 상위 20개 전부
// 지지가 0이 될 수 있다. 같은 "지지 0/6"이 카테고리마다 다른 뜻이 되는 문제를
// 재고, 카테고리 평균 언급률을 기준선으로 삼는 상대 지지와 나란히 놓는다.
const relSupportOf = new Map();
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const catMeanRate = avg(items.map(x => x.m.mean));
  for (const x of items) relSupportOf.set(x, x.m.rates.filter(r => r >= catMeanRate).length);
}
const supportCats = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key);
  return { cat, avgSup: avg(items.map(x => x.m.support)),
    avgRel: avg(items.map(x => relSupportOf.get(x))), meanRate: avg(items.map(x => x.m.mean)) };
});
const supportZeroCats = supportCats.filter(c => c.avgSup === 0);
const supportLowCats = supportCats.filter(c => c.avgSup < 1);
const supportPoolCorr = corr(supportCats.map(c => Math.log(c.cat.brands)), supportCats.map(c => c.avgSup));
const supportQuestionCorr = corr(supportCats.map(c => c.cat.questions), supportCats.map(c => c.avgSup));
const relSupportDist = [0,1,2,3,4,5,6].map(k => ALL.filter(x => relSupportOf.get(x) === k).length);
const supportDist = [0,1,2,3,4,5,6].map(k => ALL.filter(x => x.m.support === k).length);
const supportRootRows = [...new Set(DATA.categories.map(c => c.rootName))].map(rn => {
  const items = ALL.filter(x => x.cat.rootName === rn);
  return { rn, cats: DATA.categories.filter(c => c.rootName === rn).length,
    sup: avg(items.map(x => x.m.support)), rel: avg(items.map(x => relSupportOf.get(x))) };
}).sort((a, b) => a.sup - b.sup);
const supportWorstRoot = supportRootRows[0];


// 자기인용 루프: 인용 출처(citations) 상위 도메인에 순위 측정 사이트 자체인
// genrank.com이 들어 있는지 잰다. AI가 순위를 근거로 답하고, 그 답이 다시
// 순위를 만드는 측정이라면 합의의 일부는 메아리일 수 있어 분리해 표시한다.
const domainRankRows = [...domainAgg.values()].sort((a, b) => b.responses - a.responses);
const domainTotalResponses = domainRankRows.reduce((a, d) => a + d.responses, 0);
const selfCite = domainAgg.get('genrank.com') || { domain: 'genrank.com', responses: 0, cats: 0 };
const selfCiteRank = domainRankRows.findIndex(d => d.domain === 'genrank.com') + 1;
const selfCiteTopCats = DATA.categories.filter(cat =>
  (cat.citations?.domains || [])[0]?.domain === 'genrank.com');
const selfCiteCatRows = DATA.categories.map(cat => {
  const doms = cat.citations?.domains || [];
  const self = doms.find(d => d.domain === 'genrank.com');
  const total = doms.reduce((a, d) => a + d.responses, 0);
  const items = ALL.filter(x => x.cat.key === cat.key);
  return { cat, share: self && total ? self.responses / total : 0,
    cons: avg(items.map(x => x.m.consensus)) };
});
const selfCiteConsCorr = corr(selfCiteCatRows.map(c => c.share), selfCiteCatRows.map(c => c.cons));
const selfCiteModelsMax = Math.max(0, ...DATA.categories.flatMap(cat =>
  (cat.citations?.domains || []).filter(d => d.domain === 'genrank.com').map(d => d.models || 0)));


// 합의 프리미엄 검사: 공식 점수가 언급량만이 아니라 "고르게 미는 정도"에도
// 점수를 주는지 잰다. 카테고리 평균을 뺀(같은 카테고리 안 비교) 점수·평균
// 언급률·합의도의 상관과, 언급량을 통제한 부분상관을 계산한다. 부분상관이
// 0에 가까우면 공식 순위는 합의와 무관하게 언급량만으로 정해진다는 뜻이다.
const demeanedPremium = pick => DATA.categories.flatMap(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const mu = avg(items.map(pick));
  return items.map(x => pick(x) - mu);
});
const dmScore = demeanedPremium(x => x.row.score);
const dmMean = demeanedPremium(x => x.m.mean);
const dmCons = demeanedPremium(x => x.m.consensus);
const corrScoreMean = corr(dmScore, dmMean);
const corrScoreCons = corr(dmScore, dmCons);
const corrMeanCons = corr(dmMean, dmCons);
const partialScoreCons = (corrScoreCons - corrScoreMean * corrMeanCons)
  / Math.sqrt((1 - corrScoreMean ** 2) * (1 - corrMeanCons ** 2));
// 합의도 구간별 평균 공식 순위(카테고리 안 순위라 그대로 비교 가능)
const consBandRank = [[0, 19], [20, 39], [40, 59], [60, 79], [80, 100]].map(([lo, hi]) => {
  const g = ALL.filter(x => x.m.consensus >= lo && x.m.consensus <= hi);
  return { lo, hi, n: g.length, rank: avg(g.map(x => x.row.rank)), mean: avg(g.map(x => x.m.mean)) };
});


// 파트너 상호성: 동시언급 목록(partners 상위 3개)이 서로를 지목하는 쌍과
// 한쪽만 지목하는 쌍을 가른다. 일방 지목이 주로 하위권→상위권 방향이면,
// "같이 언급된다"는 말이 동등한 동반이 아니라 큰 이름에 기대는 등장이라는
// 뜻이 된다. 상위 20개 밖 파트너는 순위 비교에서 제외하고 따로 센다.
const partnerEdges = [];
let partnerOutside = 0;
for (const cat of DATA.categories) {
  const bySlug = new Map(cat.rows.map(r => [r.slug, r]));
  for (const row of cat.rows) for (const p of row.partners || []) {
    const other = bySlug.get(p.slug);
    if (!other) { partnerOutside++; continue; }
    partnerEdges.push({ cat, from: row, to: other,
      reciprocal: (other.partners || []).some(q => q.slug === row.slug),
      share: row.answers ? p.answers / row.answers : 0 });
  }
}
const recipEdges = partnerEdges.filter(e => e.reciprocal);
const onewayEdges = partnerEdges.filter(e => !e.reciprocal);
const onewayUp = onewayEdges.filter(e => e.to.rank < e.from.rank);
const onewayGap = avg(onewayEdges.map(e => e.from.rank - e.to.rank));
const recipShare = avg(recipEdges.map(e => e.share));
const onewayShare = avg(onewayEdges.map(e => e.share));
const partnerTotalEdges = partnerEdges.length + partnerOutside;


// AI 답변 목록 길이: 카테고리마다 (상위 20개 브랜드 언급 합 ÷ 그 AI의 답변
// 수)는 답변 한 개에 상위 브랜드가 평균 몇 개 등장하는지다. 상위 20개만
// 수집돼 실제 목록 길이의 하한이지만, 같은 카테고리·같은 브랜드 풀에서
// AI끼리 비교하면 "길게 나열하는 AI"와 "짧게 추리는 AI"가 갈린다. 목록이
// 긴 AI의 추천은 그만큼 덜 골라낸 추천일 수 있어, 교차 확인 때 감안한다.
const listLenRows = MODELS.map((model, i) => {
  const perCat = DATA.categories.map(cat => {
    const items = ALL.filter(x => x.cat.key === cat.key);
    const trials = items[0].m.cellTrials[i];
    return trials ? items.reduce((a, x) => a + x.m.mentions[i], 0) / trials : 0;
  });
  return { model, mean: avg(perCat), median: median(perCat) };
}).sort((a, b) => b.mean - a.mean);
const listLenLong = listLenRows[0], listLenShort = listLenRows.at(-1);
const listLenRatio = listLenShort.mean ? listLenLong.mean / listLenShort.mean : 0;


// 숨은 합의 후보: 공식 순위 11위 아래인데 합의도가 80 이상인 브랜드.
// 순위표만 훑으면 놓치지만 여섯 AI가 고르게 미는 이름이라, 사기 전에
// 후보에 올려볼 가치가 있다. 반대쪽(상위 3위인데 합의도 30 미만)과
// 나란히 세어 순위와 합의가 어긋나는 양방향을 보여준다.
const hiddenConsensus = ALL.filter(x => x.row.rank >= 11 && x.m.consensus >= 80)
  .sort((a, b) => b.m.consensus - a.m.consensus || b.m.support - a.m.support || a.row.rank - b.row.rank);
const hiddenAvgRank = avg(hiddenConsensus.map(x => x.row.rank));
const hiddenAvgCons = avg(hiddenConsensus.map(x => x.m.consensus));
const hiddenSupport6 = hiddenConsensus.filter(x => x.m.support === 6).length;
const topLowConsensus = ALL.filter(x => x.row.rank <= 3 && x.m.consensus < 30)
  .sort((a, b) => a.m.consensus - b.m.consensus || a.row.rank - b.row.rank);


// 지지 개수와 흔들림의 용량반응: 흔들림 검증이 판정 두 그룹 비교라면,
// 여기서는 지지 AI 수 0~6 단계마다 지난주 순위 변동을 잰다. 지지가
// 늘수록 변동이 줄어드는 단조 경향이 있으면, 영수증의 지지 숫자가
// "다음 주에도 남아 있을 추천인가"의 눈금으로 읽힌다.
const supportMoveRows = [0, 1, 2, 3, 4, 5, 6].map(k => {
  const g = withPrev.filter(x => x.m.support === k);
  return { k, n: g.length, move: avg(g.map(x => Math.abs(x.move))),
    big: g.length ? g.filter(x => Math.abs(x.move) >= 3).length / g.length : 0,
    cons: avg(g.map(x => x.m.consensus)) };
});
const supportMove0 = supportMoveRows[0], supportMove6 = supportMoveRows[6];


// 가족 내 갈림: 같은 제공자 가족(Google·Naver 각 2화면)은 상관이 높지만,
// 브랜드 단위로는 언급률 차이가 30%p 이상 벌어지는 경우가 있다. 가족
// 평균으로 접으면 이 갈림이 숨으므로, 가족 쌍의 언급률 차이 분포와
// 다른 가족 쌍 평균을 나란히 재어 "같은 회사 화면끼리도 갈린다"를 보인다.
const familyPairs = [];
for (let i = 0; i < MODELS.length; i++) for (let j = i + 1; j < MODELS.length; j++)
  if (MODELS[i].provider === MODELS[j].provider) familyPairs.push([i, j]);
const familyGapRows = familyPairs.map(([i, j]) => {
  const gaps = ALL.map(x => Math.abs(x.m.rates[i] - x.m.rates[j]));
  return { a: MODELS[i], b: MODELS[j], mean: avg(gaps), median: median(gaps),
    over30: gaps.filter(g => g >= 0.30).length, over50: gaps.filter(g => g >= 0.50).length };
});
const nonFamilyGaps = [];
for (let i = 0; i < MODELS.length; i++) for (let j = i + 1; j < MODELS.length; j++)
  if (MODELS[i].provider !== MODELS[j].provider)
    for (const x of ALL) nonFamilyGaps.push(Math.abs(x.m.rates[i] - x.m.rates[j]));
const familyGapMean = avg(familyGapRows.map(r => r.mean));
const nonFamilyGapMean = avg(nonFamilyGaps);
const familyOver30 = familyGapRows.reduce((a, r) => a + r.over30, 0);


// 점수 집중도: 카테고리마다 공식 순위 1~5위의 점수 합이 상위 20개 점수
// 합에서 차지하는 비중을, 같은 구간의 언급 비중과 비교한다. 점수가
// 언급보다 더 몰려 있으면 공식 순위표는 실제 언급 격차보다 상위권을
// 더 크게 벌려 보여주는 셈이다.
const scoreConcRows = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
  const scoreTotal = items.reduce((a, x) => a + x.row.score, 0);
  const mentionTotal = items.reduce((a, x) => a + x.m.totalM, 0);
  return { cat,
    scoreTop5: scoreTotal ? items.slice(0, 5).reduce((a, x) => a + x.row.score, 0) / scoreTotal : 0,
    mentionTop5: mentionTotal ? items.slice(0, 5).reduce((a, x) => a + x.m.totalM, 0) / mentionTotal : 0 };
});
const scoreConcMedian = median(scoreConcRows.map(r => r.scoreTop5));
const mentionConcMedian2 = median(scoreConcRows.map(r => r.mentionTop5));
const scoreConcCorr = corr(scoreConcRows.map(r => r.scoreTop5), scoreConcRows.map(r => r.mentionTop5));
const scoreConcHigher = scoreConcRows.filter(r => r.scoreTop5 > r.mentionTop5).length;
const scoreConcTop = [...scoreConcRows].sort((a, b) => (b.scoreTop5 - b.mentionTop5) - (a.scoreTop5 - a.mentionTop5)).slice(0, 5);

// 언급 격차(절대 차이): 합의도는 최고·최저의 상대 차이로 재는 비율 지표라,
// 언급률이 전반적으로 낮은 브랜드는 작은 절대 차이에도 합의도가 크게 흔들린다.
// 최고−최저 언급률(%p) 자체의 분포를 함께 재어, "비율로는 갈리지만 절대
// 차이로는 몇 %p"인 브랜드와 실제로 50%p 넘게 갈리는 브랜드를 가른다.
const gapRows = ALL.map(x => ({ x, gap: Math.max(...x.m.rates) - Math.min(...x.m.rates) }));
const gapMedian = median(gapRows.map(r => r.gap));
const gapUnder10 = gapRows.filter(r => r.gap < 0.10).length;
const gapOver50 = gapRows.filter(r => r.gap >= 0.50);
const gapTop = [...gapRows].sort((a, b) => b.gap - a.gap).slice(0, 5);
const gapBands = [[0, 0.05, '5%p 미만'], [0.05, 0.10, '5~10%p'], [0.10, 0.20, '10~20%p'], [0.20, 0.35, '20~35%p'], [0.35, 1.01, '35%p 이상']]
  .map(([lo, hi, label]) => { const g = gapRows.filter(r => r.gap >= lo && r.gap < hi);
    return { label, n: g.length, cons: avg(g.map(r => r.x.m.consensus)) }; });

// 카테고리 양극화: 분야별 평균 합의도만 보면 카테고리 안에서 합의 브랜드와
// 갈리는 브랜드가 섞여 있는지가 숨는다. 카테고리별 합의도 표준편차와
// 합의도 80 이상·0인 브랜드 수를 함께 재어, 평균이 같은 카테고리라도
// "고르게 중간"인지 "양극단"인지 가른다.
const polarRows = DATA.categories.map(cat => {
  const g = ALL.filter(x => x.cat.key === cat.key);
  const mean = avg(g.map(x => x.m.consensus));
  const sd = Math.sqrt(avg(g.map(x => (x.m.consensus - mean) ** 2)));
  return { cat, mean, sd, high: g.filter(x => x.m.consensus >= 80).length,
    zero: g.filter(x => x.m.consensus === 0).length };
});
const polarMedian = median(polarRows.map(r => r.sd));
const polarTop = [...polarRows].sort((a, b) => b.sd - a.sd).slice(0, 5);
const polarLow = [...polarRows].sort((a, b) => a.sd - b.sd).slice(0, 3);
const polarBoth = polarRows.filter(r => r.high > 0 && r.zero > 0).length;

// 언급 지니계수: 1~5위 비중(집중도)이 상위 구간만 본다면, 지니계수는
// 상위 20개 전체 언급 분포의 불평등을 한 숫자로 잰다(0=완전 균등).
// 언급이 한 이름에 몰린 카테고리에서는 하위권 순위가 적은 언급으로
// 갈리므로, 같은 15위라도 카테고리마다 무게가 다르다.
const giniOf = values => {
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  const total = sorted.reduce((a, v) => a + v, 0);
  return total ? (2 * sorted.reduce((a, v, i) => a + (i + 1) * v, 0)) / (n * total) - (n + 1) / n : 0;
};
const giniRows = DATA.categories.map(cat => {
  const g = ALL.filter(x => x.cat.key === cat.key);
  return { cat, gini: giniOf(g.map(x => x.m.totalM)), cons: avg(g.map(x => x.m.consensus)) };
});
const giniMedian = median(giniRows.map(r => r.gini));
const giniCorr = corr(giniRows.map(r => r.gini), giniRows.map(r => r.cons));
const giniTop = [...giniRows].sort((a, b) => b.gini - a.gini).slice(0, 5);
const giniLow = [...giniRows].sort((a, b) => a.gini - b.gini)[0];

// 순위 이동 비대칭: 지난주 순위가 있는 브랜드만 보면 상승한 브랜드 수와
// 평균 상승 폭이 하락보다 크다. 순위권 밖으로 떨어진 브랜드는 이번 주
// 데이터에 없어 하락이 잘려 보이는 생존 편향이므로, 그 잘림 자체를
// 숫자로 보여줘 "전반적으로 오르는 시장"으로 오독하지 않게 한다.
const moveSigned = ALL.filter(x => x.row.prevRank != null)
  .map(x => ({ x, move: x.row.prevRank - x.row.rank }));
const moveUp = moveSigned.filter(r => r.move > 0);
const moveDown = moveSigned.filter(r => r.move < 0);
const moveSame = moveSigned.filter(r => r.move === 0);
const moveUpAvg = avg(moveUp.map(r => r.move));
const moveDownAvg = avg(moveDown.map(r => -r.move));
const moveEntrantN = ALL.filter(x => x.row.prevRank == null || x.row.prevRank > 20).length;

// 인용 유형별 단독 인용: 출처 유형 비중만 보면 어느 유형이 한 AI의
// 취향인지 알 수 없다. 유형마다 상위 인용 도메인 중 한 AI만 인용한
// 비율을 재어, 쇼핑처럼 단독 인용이 잦은 유형과 포털처럼 여럿이
// 공유하는 유형을 가른다. 도메인 수는 카테고리별 상위 목록 기준이다.
const citeTypeRows = Object.entries(typeLabels).map(([type, label]) => {
  const domains = DATA.categories.flatMap(c => (c.citations?.domains || []).filter(d => d.type === type));
  return { type, label, n: domains.length,
    single: domains.filter(d => d.models === 1).length,
    responses: domains.reduce((a, d) => a + d.responses, 0) };
}).filter(r => r.n > 0).sort((a, b) => (b.single / b.n) - (a.single / a.n));
const citeTypeMostSingle = citeTypeRows[0];
const citeTypePortal = citeTypeRows.find(r => r.type === 'portal');

// 이름 길이: 이름 표기(한글·영문)와 별개로, 공백을 뺀 이름 길이가 길수록
// 합의도가 낮은지 본다. 카테고리 구성이 다르면 착시가 되므로 카테고리
// 평균을 뺀 편차도 함께 재어, 긴 이름 구간만 실제로 낮게 남는지 가른다.
// 이름이 길어서가 아니라 설명형 이름이 몰린 맥락일 수 있어 인과로 읽지 않는다.
const nameLenOf = name => [...name.replace(/\s/g, '')].length;
const nameLenRows = [[1, 3, '1~3자'], [4, 6, '4~6자'], [7, 10, '7~10자'], [11, Infinity, '11자 이상']]
  .map(([lo, hi, label]) => {
    const g = ALL.filter(x => nameLenOf(x.row.name) >= lo && nameLenOf(x.row.name) <= hi);
    return { label, n: g.length, cons: avg(g.map(x => x.m.consensus)),
      dev: avg(g.map(x => x.m.consensus - catConsAvg.get(x.cat.key))) };
  });
const nameLenLong = nameLenRows.at(-1);
const nameLenMid = nameLenRows[1];

// 강한 추천의 희소성: 순위 1위라도 답변의 절반 이상에서 언급되는 경우는
// 드물다. AI별 언급률 50% 이상인 브랜드 수와 여섯 AI 모두 50% 이상인
// 브랜드 수를 세어, "AI가 추천했다"가 보통은 소수 답변의 등장임을 보인다.
const strongRows = MODELS.map((model, i) => ({ model,
  n: ALL.filter(x => x.m.rates[i] >= 0.5).length }));
const strongAny = ALL.filter(x => Math.max(...x.m.rates) >= 0.5).length;
const strongAll = ALL.filter(x => Math.min(...x.m.rates) >= 0.5);
const strongTop1 = ALL.filter(x => x.row.rank === 1 && Math.max(...x.m.rates) >= 0.5).length;

// 지지·합의 괴리: 지지 AI 수(10% 기준선을 넘은 개수)와 합의도(고른 정도)는
// 같은 말이 아니다. 지지 6/6인데 합의도가 낮은 브랜드는 "전부 언급은
// 하지만 세기가 갈리는" 경우이고, 지지 2곳 이하인데 합의도가 높은
// 브랜드는 "전부 드물게만 언급해 고르게 낮은" 경우다. 두 괴리를 세어
// 영수증에서 두 숫자를 따로 읽어야 하는 이유를 보인다.
const supConsRows = [
  { label: '지지 6/6 · 합의도 50 미만', g: ALL.filter(x => x.m.support === 6 && x.m.consensus < 50) },
  { label: '지지 6/6 · 합의도 80 이상', g: ALL.filter(x => x.m.support === 6 && x.m.consensus >= 80) },
  { label: '지지 2곳 이하 · 합의도 80 이상', g: ALL.filter(x => x.m.support <= 2 && x.m.consensus >= 80) },
  { label: '지지 2곳 이하 · 합의도 30 미만', g: ALL.filter(x => x.m.support <= 2 && x.m.consensus < 30) },
].map(r => ({ ...r, meanRate: avg(r.g.map(x => x.m.mean)) }));
const supFullLow = supConsRows[0], supLowHigh = supConsRows[2];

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
const worksheetHTML = x => `<h2>계산 과정 그대로 보기</h2>
<p class="hint">아래는 이 브랜드의 원본 mentions/trials를 지표 공식에 그대로 대입한 것입니다. 표시 비율은 소수 1자리 반올림, 계산은 반올림 전 원본으로 합니다.</p>
<ol class="worksheet-lines">${worksheetLines(x).map(l => `<li>${esc(l)}</li>`).join('')}</ol>`;

// 버팀 점수 사후 검증: 합성 점수가 장식이 아닌지, 지난주 순위가 있는
// 브랜드를 버팀 점수 5분위로 나눠 실제 순위 변동 폭과 나란히 본다.
// 같은 측정 주의 지표와 지난주 대비 변동이라 인과나 미래 예측이 아니라
// 판정의 일관성 검증임을 화면에 명시한다.
const robustQuintiles = (() => {
  const sorted = [...withPrev].sort((a, b) => a.m.robustScore - b.m.robustScore);
  return [0, 1, 2, 3, 4].map(q => {
    const g = sorted.slice(Math.floor(q * sorted.length / 5), Math.floor((q + 1) * sorted.length / 5));
    return { q, lo: g[0]?.m.robustScore ?? 0, hi: g.at(-1)?.m.robustScore ?? 0, n: g.length,
      move: avg(g.map(x => Math.abs(x.move))),
      big: g.length ? g.filter(x => Math.abs(x.move) >= 3).length / g.length : 0 };
  });
})();
const robustQ1 = robustQuintiles[0], robustQ5 = robustQuintiles[4];

// 판별력(AUC): 5분위 평균 비교를 넘어, 지표 하나만으로 "3계단 이상
// 흔들린 브랜드"와 그렇지 않은 브랜드를 얼마나 가르는지 잰다.
// AUC 0.5는 동전 던지기, 1.0은 완전 분리다. 방향은 흔들릴 쪽이
// 높은 점수가 되도록 맞췄고(버팀·합의도·지지·평균 언급률은 뒤집음),
// 동점은 평균 순위로 처리하는 Mann-Whitney 방식으로 계산한다.
const aucOf = scoreOf => {
  const pos = withPrev.filter(x => Math.abs(x.move) >= 3);
  const neg = withPrev.filter(x => Math.abs(x.move) < 3);
  if (!pos.length || !neg.length) return 0.5;
  const sorted = [...withPrev].sort((a, b) => scoreOf(a) - scoreOf(b));
  const rankOf = new Map();
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && scoreOf(sorted[j + 1]) === scoreOf(sorted[i])) j++;
    for (let k = i; k <= j; k++) rankOf.set(sorted[k], (i + j) / 2 + 1);
    i = j + 1;
  }
  const rankSum = pos.reduce((a, x) => a + rankOf.get(x), 0);
  return (rankSum - pos.length * (pos.length + 1) / 2) / (pos.length * neg.length);
};
const aucRows = [
  { label: '버팀 점수 (낮을수록 흔들림)', auc: aucOf(x => -x.m.robustScore) },
  { label: '무너짐 지수 (높을수록 흔들림)', auc: aucOf(x => x.m.fragility) },
  { label: '편향도 (높을수록 흔들림)', auc: aucOf(x => x.m.bias) },
  { label: '평균 언급률 (낮을수록 흔들림)', auc: aucOf(x => -x.m.mean) },
  { label: '합의도 (낮을수록 흔들림)', auc: aucOf(x => -x.m.consensus) },
  { label: '지지 AI 수 (적을수록 흔들림)', auc: aucOf(x => -x.m.support) },
].sort((a, b) => b.auc - a.auc);
const aucPos = withPrev.filter(x => Math.abs(x.move) >= 3).length;
const aucNeg = withPrev.length - aucPos;

// 순위와 지표의 스피어만 상관: 카테고리 안에서 공식 순위(숫자가 클수록
// 하위)와 각 지표의 순위 상관을 재서 72개 카테고리 평균을 낸다.
// 순위가 언급량의 순위인지 합의의 순위인지를 한 숫자로 가른다.
// 합의 역전 쌍: 같은 카테고리 두 브랜드 중 위 순위의 합의도가 아래보다
// 낮은 쌍의 비율(동점 제외 분모도 함께 공개).
const rankAvg = values => {
  const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const ranks = new Array(values.length);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    for (let k = i; k <= j; k++) ranks[order[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return ranks;
};
const pearsonOf = (xs, ys) => {
  const mx = avg(xs), my = avg(ys);
  let num = 0, dx = 0, dy = 0;
  xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); dx += (x - mx) ** 2; dy += (ys[i] - my) ** 2; });
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
};
const spearmanRows = [
  { label: '평균 언급률', get: x => x.m.mean },
  { label: '버팀 점수', get: x => x.m.robustScore },
  { label: '지지 AI 수', get: x => x.m.support },
  { label: '합의도', get: x => x.m.consensus },
].map(({ label, get }) => {
  const perCat = DATA.categories.map(cat => {
    const items = ALL.filter(x => x.cat.key === cat.key);
    return pearsonOf(rankAvg(items.map(x => x.row.rank)), rankAvg(items.map(get)));
  });
  const sorted = [...perCat].sort((a, b) => a - b);
  return { label, mean: avg(perCat), median: sorted[Math.floor(sorted.length / 2)],
    negCats: perCat.filter(v => v < 0).length, posCats: perCat.filter(v => v > 0).length };
});
let consInvPairs = 0, consTiePairs = 0, consAllPairs = 0;
for (const cat of DATA.categories) {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b) => a.row.rank - b.row.rank);
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    consAllPairs++;
    if (items[i].m.consensus < items[j].m.consensus) consInvPairs++;
    else if (items[i].m.consensus === items[j].m.consensus) consTiePairs++;
  }
}

// 파레토 경계: 카테고리 안에서 평균 언급량과 합의도를 동시에 이기는
// 다른 브랜드가 없는 후보만 남긴다. 순위표 20개를 다 읽지 않아도
// "더 자주, 더 고르게 미는 대안이 없는" 후보로 좁혀지는지 잰다.
// 합의도는 화면 표기대로 반올림한 값 기준이다.
const paretoByCat = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const front = items.filter(x => !items.some(y => y !== x
    && y.m.mean >= x.m.mean && y.m.consensus >= x.m.consensus
    && (y.m.mean > x.m.mean || y.m.consensus > x.m.consensus)));
  return { cat, front };
});
const paretoAll = paretoByCat.flatMap(r => r.front);
const paretoCounts = paretoByCat.map(r => r.front.length).sort((a, b) => a - b);
const paretoMedian = paretoCounts[Math.floor(paretoCounts.length / 2)];
const paretoRank1 = paretoAll.filter(x => x.row.rank === 1).length;
const paretoBelow5 = paretoAll.filter(x => x.row.rank > 5);
const paretoWidest = [...paretoByCat].sort((a, b) => b.front.length - a.front.length)[0];
const paretoSet = new Set(paretoAll);

// 합의도 잭나이프: AI 하나를 빼는 것만으로 합의도가 얼마나 움직이는지.
// 합의도 0의 함정(침묵 한 곳이 0을 만듦)을 브랜드마다 범위로 일반화한다.
const jackRanges = ALL.map(x => x.m.jackRange).sort((a, b) => a - b);
const jackMedian = jackRanges[Math.floor(jackRanges.length / 2)];
const jackMean = avg(jackRanges);
const jack50 = ALL.filter(x => x.m.jackRange >= 50);
const jack0 = ALL.filter(x => x.m.jackRange === 0).length;
const jackTop = [...ALL].sort((a, b) => b.m.jackRange - a.m.jackRange).slice(0, 6);

// 인용 집중도와 합의: 카테고리 상위 5개 인용 도메인의 응답 비중 허핀달
// (한 우물 지수의 분포 전체 버전)과 카테고리 평균 합의도의 상관.
// 출처가 몰릴수록 합의가 높다면, 합의 일부가 같은 출처의 메아리일 수 있다.
// 상위 5개 도메인만 수집된 값이라 전체 인용 분포가 아님을 명시한다.
const citeConcRows = DATA.categories.map(cat => {
  const domains = cat.citations?.domains || [];
  const tot = domains.reduce((a, d) => a + d.responses, 0);
  const hhi = tot ? domains.reduce((a, d) => a + (d.responses / tot) ** 2, 0) : 0;
  const items = ALL.filter(x => x.cat.key === cat.key);
  return { cat, hhi, cons: avg(items.map(x => x.m.consensus)),
    topShare: tot && domains.length ? domains[0].responses / tot : 0 };
});
const citeConcCorr = corr(citeConcRows.map(r => r.hhi), citeConcRows.map(r => r.cons));
const citeConcSorted = [...citeConcRows].sort((a, b) => a.hhi - b.hhi);
const citeConcLow = citeConcSorted.slice(0, Math.floor(citeConcSorted.length / 2));
const citeConcHigh = citeConcSorted.slice(Math.floor(citeConcSorted.length / 2));
const citeConcTop = [...citeConcRows].sort((a, b) => b.hhi - a.hhi).slice(0, 5);

// 인용 유형 다양성: 상위 도메인의 응답을 유형(포털·소셜·쇼핑 등 9종)
// 비중으로 접어 섀넌 엔트로피를 재고, 유형 수 상한 ln(9)으로 나눠
// 0~1로 정규화한다. exp(H)는 "실효 유형 수"로, 근거가 몇 가지
// 종류의 출처에서 오는지를 한 숫자로 보여준다.
const citeEntropyRows = DATA.categories.map(cat => {
  const domains = cat.citations?.domains || [];
  const tot = domains.reduce((a, d) => a + d.responses, 0);
  const byType = new Map();
  for (const d of domains) byType.set(d.type, (byType.get(d.type) || 0) + d.responses);
  const entropy = tot ? [...byType.values()].reduce((a, v) => {
    const p = v / tot; return a - p * Math.log(p);
  }, 0) : 0;
  const items = ALL.filter(x => x.cat.key === cat.key);
  return { cat, types: byType.size, entropy, norm: entropy / Math.log(9),
    effTypes: Math.exp(entropy), cons: avg(items.map(x => x.m.consensus)) };
});
const citeEntropySorted = [...citeEntropyRows].sort((a, b) => a.norm - b.norm);
const citeEntropyMedian = citeEntropySorted[Math.floor(citeEntropySorted.length / 2)];
const citeEffMedian = [...citeEntropyRows].map(r => r.effTypes).sort((a, b) => a - b)[Math.floor(citeEntropyRows.length / 2)];
const citeEntropyCorr = corr(citeEntropyRows.map(r => r.norm), citeEntropyRows.map(r => r.cons));

// 한 AI만 믿으면: 각 AI가 카테고리마다 언급률 1위로 미는 브랜드가
// 공식 순위 몇 위인지, 그 픽의 합의도·지지는 얼마인지 잰다.
// 평소 쓰는 AI 하나만 보고 사는 사용자의 실제 위험을 숫자로 바꾼다.
const singleTrustRows = MODELS.map((model, i) => {
  const picks = DATA.categories.map(cat =>
    ALL.filter(x => x.cat.key === cat.key)
      .sort((a, b) => b.m.rates[i] - a.m.rates[i] || a.row.rank - b.row.rank)[0]);
  const ranks = picks.map(x => x.row.rank).sort((a, b) => a - b);
  return { model, picks, medianRank: ranks[Math.floor(ranks.length / 2)],
    meanRank: avg(ranks), outside5: picks.filter(x => x.row.rank > 5).length,
    cons: avg(picks.map(x => x.m.consensus)), sup: avg(picks.map(x => x.m.support)) };
});
const singleTrustWorst = [...singleTrustRows].sort((a, b) => b.outside5 - a.outside5)[0];
const singleTrustBest = [...singleTrustRows].sort((a, b) => a.outside5 - b.outside5)[0];


// 판정×순위 구간 교차표: 판정 분포와 순위 분포를 따로 보면 놓치는 것 —
// 1위 중 실제로 여섯 AI 합의인 비율, 독주 판정이 어느 순위에 몰리는지.
// 판정은 verdict() 기준 그대로(totalM 하한 없음)라 solo 목록(18개)과 다를 수 있다.
const verdictOrder = ['여섯 AI 합의', '대체로 합의', '의견 갈림', '한쪽으로 쏠림', '한 AI만 밉니다'];
const verdictRankBands = [[1, 1, '1위'], [2, 5, '2~5위'], [6, 10, '6~10위'], [11, 20, '11~20위']].map(([lo, hi, label]) => {
  const items = ALL.filter(x => x.row.rank >= lo && x.row.rank <= hi);
  const counts = Object.fromEntries(verdictOrder.map(v => [v, items.filter(x => verdict(x.m)[0] === v).length]));
  return { lo, hi, label, items, counts, avgCons: avg(items.map(x => x.m.consensus)) };
});
const top1Band = verdictRankBands[0], lowBand = verdictRankBands[3];


// 합의도 구간 캘리브레이션: 합의도 숫자 자체가 실제 흔들림과 단조롭게
// 맞는지 구간별로 본다. 버팀 5분위 검증과 달리 합의도 단독의 눈금이다.
const consCalibBands = [[0, 0, '합의도 0'], [1, 29, '1~29'], [30, 49, '30~49'], [50, 69, '50~69'], [70, 79, '70~79'], [80, 100, '80~100']].map(([lo, hi, label]) => {
  const items = withPrev.filter(x => x.m.consensus >= lo && x.m.consensus <= hi);
  return { lo, hi, label, items,
    move: avg(items.map(x => Math.abs(x.move))),
    big: items.length ? items.filter(x => Math.abs(x.move) >= 3).length / items.length : 0,
    stay: items.length ? items.filter(x => x.move === 0).length / items.length : 0 };
});
const consCalibMonotone = consCalibBands.every((b, i) => i === 0 || b.move <= consCalibBands[i - 1].move);


// 산점도: 평균 언급률(얼마나 자주) × 합의도(얼마나 고르게) 1,440점 전부.
// 두 축이 다른 질문임을 한 그림으로 보인다. x축은 60%에서 자르고
// 그 이상은 오른쪽 끝에 붙이며 개수를 명시한다.
const scatterCap = 0.6;
const scatterOver = ALL.filter(x => x.m.mean > scatterCap).length;
const scatterCorr = corr(ALL.map(x => x.m.mean), ALL.map(x => x.m.consensus));
const scatterQuad = [
  { label: '자주·고르게 (평균 언급률 5% 이상·합의도 50 이상)', n: ALL.filter(x => x.m.mean >= 0.05 && x.m.consensus >= 50).length },
  { label: '자주·갈림 (5% 이상·합의도 50 미만)', n: ALL.filter(x => x.m.mean >= 0.05 && x.m.consensus < 50).length },
  { label: '드물게·고르게 (5% 미만·합의도 50 이상)', n: ALL.filter(x => x.m.mean < 0.05 && x.m.consensus >= 50).length },
  { label: '드물게·갈림 (5% 미만·합의도 50 미만)', n: ALL.filter(x => x.m.mean < 0.05 && x.m.consensus < 50).length },
];
const scatterClass = x => verdict(x.m)[1] === 'b-red' ? 'sc-r' : verdict(x.m)[1] === 'b-green' ? 'sc-g' : 'sc-a';
const scatterPoints = ALL.map(x => {
  const cx = (46 + Math.min(x.m.mean, scatterCap) / scatterCap * 640).toFixed(1);
  const cy = (330 - x.m.consensus / 100 * 300).toFixed(1);
  return `<circle cx="${cx}" cy="${cy}" r="2.4" class="${scatterClass(x)}"/>`;
}).join('');


// 후회 지수: 카테고리마다 버팀 점수가 가장 높은 브랜드를 기준으로,
// 한 AI의 1위 픽(언급률 최고)만 보고 골랐을 때 버팀 점수를 얼마나
// 놓치는지 잰다. singleTrust(공식 순위 기준)와 달리 기준이 버팀 최고다.
const regretRows = MODELS.map((model, i) => {
  const gaps = DATA.categories.map(cat => {
    const items = ALL.filter(x => x.cat.key === cat.key);
    const best = items.reduce((a, x) => x.m.robustScore > a.m.robustScore ? x : a);
    const pick = [...items].sort((a, b) => b.m.rates[i] - a.m.rates[i] || a.row.rank - b.row.rank)[0];
    return { gap: best.m.robustScore - pick.m.robustScore, same: pick === best,
      consGap: best.m.consensus - pick.m.consensus };
  });
  return { model, mean: avg(gaps.map(g => g.gap)), median: median(gaps.map(g => g.gap)),
    same: gaps.filter(g => g.same).length, consGap: avg(gaps.map(g => g.consGap)),
    big: gaps.filter(g => g.gap >= 20).length };
});
const regretAll = { mean: avg(regretRows.map(r => r.mean)), same: regretRows.reduce((a, r) => a + r.same, 0),
  total: regretRows.length * DATA.categories.length, big: regretRows.reduce((a, r) => a + r.big, 0) };
const regretWorst = [...regretRows].sort((a, b) => b.mean - a.mean)[0];
const regretBest = [...regretRows].sort((a, b) => a.mean - b.mean)[0];
const rank1Regret = avg(DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const best = Math.max(...items.map(x => x.m.robustScore));
  return best - items.find(x => x.row.rank === 1).m.robustScore;
}));


// 측정 설계 감사: GenRank 원본 필드끼리 맞물리는지 본다. AI당 trials가
// 질문 수×4(최근 4주)와 같은지, weekStart가 전 카테고리에서 같은지.
// 어긋난 카테고리는 결측으로 명시해 해상도 차이를 숨기지 않는다.
const designRows = DATA.categories.map(cat => {
  const trials = cat.rows[0].cells[0].trials;
  const uniform = cat.rows.every(r => r.cells.every(c => c.trials === trials));
  return { cat, trials, expected: cat.questions * 4, deficit: cat.questions * 4 - trials, uniform };
});
const designExact = designRows.filter(r => r.deficit === 0);
const designShort = designRows.filter(r => r.deficit !== 0);
const designUniform = designRows.filter(r => r.uniform).length;
const weekStarts = [...new Set(DATA.categories.map(c => c.weekStart))];
const citeWeeks = [...new Set(DATA.categories.map(c => c.citations?.weekStart))];
const prevWeeks = [...new Set(DATA.categories.map(c => c.previousWeek))];


// 지표 중복 감사: 지표가 많다고 정보가 많은 것은 아니다. 언급 엔트로피
// 같은 새 후보가 기존 지표와 얼마나 겹치는지 상관으로 재고, 겹치면
// 만들지 않는다는 판단을 공개한다.
const mentionEntropy = x => x.m.totalM
  ? -x.m.shares.reduce((a, p) => p > 0 ? a + p * Math.log(p) : a, 0) / Math.log(6) : 0;
const metricSeries = {
  '합의도': ALL.map(x => x.m.consensus), '편향도': ALL.map(x => x.m.bias),
  '지지 AI': ALL.map(x => x.m.support), '평균 언급률': ALL.map(x => x.m.mean),
  '실효 AI 수': ALL.map(x => x.m.effectiveAIs), '언급 엔트로피(후보)': ALL.map(mentionEntropy),
};
const metricNames = Object.keys(metricSeries);
const metricCorr = (a, b) => corr(metricSeries[a], metricSeries[b]);
const entropyBiasCorr = metricCorr('언급 엔트로피(후보)', '편향도');
const entropyEffCorr = metricCorr('언급 엔트로피(후보)', '실효 AI 수');
const consEffCorr = metricCorr('합의도', '실효 AI 수');
const consBiasCorr = metricCorr('합의도', '편향도');
const supportMeanCorr = metricCorr('지지 AI', '평균 언급률');
const entropyMedian = median(ALL.map(mentionEntropy));


// 카테고리 제외 안정성(LOCO): 핵심 결론(한 AI만 미는 브랜드가 합의
// 브랜드보다 몇 배 흔들리는가)이 특정 카테고리 하나에 기대는지,
// 카테고리를 하나씩 빼고 비율을 다시 잰다.
const locoRows = DATA.categories.map(cat => {
  const solo = soloPrev.filter(x => x.cat.key !== cat.key);
  const cons = consPrev.filter(x => x.cat.key !== cat.key);
  const ratio = solo.length && cons.length
    ? avg(solo.map(x => Math.abs(x.move))) / avg(cons.map(x => Math.abs(x.move))) : 0;
  return { cat, ratio, soloN: solo.length, consN: cons.length };
}).filter(r => r.ratio > 0);
const locoMin = locoRows.reduce((a, r) => r.ratio < a.ratio ? r : a);
const locoMax = locoRows.reduce((a, r) => r.ratio > a.ratio ? r : a);
const locoBaseRatio = soloAbs / consAbs;
// 분야 제외도 같은 방식으로 본다.
const locoRoots = [...new Set(DATA.categories.map(c => c.rootName))].map(rootName => {
  const solo = soloPrev.filter(x => x.cat.rootName !== rootName);
  const cons = consPrev.filter(x => x.cat.rootName !== rootName);
  return { rootName, ratio: solo.length && cons.length
    ? avg(solo.map(x => Math.abs(x.move))) / avg(cons.map(x => Math.abs(x.move))) : 0,
    soloN: solo.length };
}).filter(r => r.ratio > 0);
const locoRootMin = locoRoots.reduce((a, r) => r.ratio < a.ratio ? r : a);
const locoRootMax = locoRoots.reduce((a, r) => r.ratio > a.ratio ? r : a);


// 설계 층화: 카테고리 질문 수는 8개 이하와 24개 이상으로 갈리고 중간이 없다.
// 두 설계에서 지지·합의도 0 비율이 크게 다르므로, 전체 평균만 보면 설계
// 차이가 브랜드 차이로 오독된다. 흔들림 결론이 두 층 모두에서 유지되는지도 잰다.
const designStrata = [
  { label: '질문 적은 카테고리 (8개 이하)', cats: DATA.categories.filter(c => c.questions <= 8) },
  { label: '질문 많은 카테고리 (24개 이상)', cats: DATA.categories.filter(c => c.questions >= 24) },
].map(g => {
  const items = ALL.filter(x => g.cats.includes(x.cat));
  const prev = items.filter(x => x.row.prevRank != null);
  const soloG = prev.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8);
  const consG = prev.filter(x => x.m.consensus >= 80 && x.m.support === 6);
  const move = a => avg(a.map(x => Math.abs(x.row.prevRank - x.row.rank)));
  return { ...g, items, cons: avg(items.map(x => x.m.consensus)),
    cons0: items.filter(x => x.m.consensus === 0).length / items.length,
    support: avg(items.map(x => x.m.support)), meanRate: avg(items.map(x => x.m.mean)),
    soloN: soloG.length, soloMove: move(soloG), consN: consG.length, consMove: move(consG) };
});
const designMidCats = DATA.categories.filter(c => c.questions > 8 && c.questions < 24).length;


// 1위 점수 간격과 수성: 공식 1위와 2위의 상대 점수차가 클수록 지난주에도
// 1위였던 비율이 높은지 잰다. 현재 1위 기준이라 지난주 1위가 떨어진 경우는
// 분모에 없다는 한계를 본문에 명시한다.
const top1Gaps = DATA.categories.map(cat => {
  const items = ALL.filter(x => x.cat.key === cat.key).sort((a, b2) => a.row.rank - b2.row.rank);
  return { cat, gap: (items[0].row.score - items[1].row.score) / items[0].row.score,
    kept: items[0].row.prevRank === 1, cons: items[0].m.consensus };
}).sort((a, b2) => a.gap - b2.gap);
const top1GapQuartiles = [0, 1, 2, 3].map(q => {
  const g = top1Gaps.slice(Math.floor(q * top1Gaps.length / 4), Math.floor((q + 1) * top1Gaps.length / 4));
  return { label: `${q + 1}구간 (간격 ${(g[0].gap * 100).toFixed(1)}~${(g.at(-1).gap * 100).toFixed(1)}%)`,
    n: g.length, kept: g.filter(x => x.kept).length, cons: avg(g.map(x => x.cons)) };
});
const top1GapWide = top1Gaps.filter(x => x.gap >= 0.2);
const top1GapNarrow = top1Gaps.filter(x => x.gap < 0.05);


// 질문당 브랜드 풀: 전체 브랜드 수 ÷ 질문 수. 질문 하나가 감당해야 하는
// 후보가 많을수록 상위 브랜드 합의도가 낮은지 구간별로 잰다.
const poolPerQ = [...DATA.categories].sort((a, b2) => a.brands / a.questions - b2.brands / b2.questions);
const poolPerQQuartiles = [0, 1, 2, 3].map(q => {
  const cats = poolPerQ.slice(Math.floor(q * poolPerQ.length / 4), Math.floor((q + 1) * poolPerQ.length / 4));
  const items = ALL.filter(x => cats.includes(x.cat));
  return { label: `${q + 1}구간 (질문당 ${(cats[0].brands / cats[0].questions).toFixed(1)}~${(cats.at(-1).brands / cats.at(-1).questions).toFixed(1)}개)`,
    cats, items, cons: avg(items.map(x => x.m.consensus)),
    cons0: items.filter(x => x.m.consensus === 0).length / items.length,
    support: avg(items.map(x => x.m.support)) };
});
const poolPerQCorr = corr(DATA.categories.map(c => c.brands / c.questions),
  DATA.categories.map(c => avg(ALL.filter(x => x.cat.key === c.key).map(x => x.m.consensus))));


// answers 필드 감사: graph API의 answers(등장 답변 수)가 matrix 언급 합계보다
// 큰 브랜드가 대부분이라, 두 필드를 같은 분모로 섞으면 안 된다. 비율 분포를
// 공개해 동반자 그늘 지수(answers 분모)의 해석 한계를 고정한다.
const answersAudit = (() => {
  const ratios = ALL.filter(x => x.m.totalM > 0).map(x => x.row.answers / x.m.totalM).sort((a, b2) => a - b2);
  return { greater: ALL.filter(x => x.row.answers > x.m.totalM).length,
    equal: ALL.filter(x => x.row.answers === x.m.totalM).length,
    less: ALL.filter(x => x.row.answers < x.m.totalM).length,
    medianRatio: ratios[Math.floor(ratios.length / 2)],
    p90Ratio: ratios[Math.floor(ratios.length * 0.9)] };
})();


// 중복 질문: 같은 질문 문장이 두 카테고리에 들어가면 두 순위표는 독립이 아니다.
// 공개 질문 텍스트에서 중복을 찾고, 그 카테고리 쌍의 상위 20개 겹침을
// 전체 카테고리 쌍 평균과 비교한다.
const dupQuestionPairs = (() => {
  const byQ = new Map();
  for (const cat of DATA.categories) for (const q of cat.questionTexts || []) {
    if (!byQ.has(q)) byQ.set(q, []);
    byQ.get(q).push(cat);
  }
  const dupQs = [...byQ.entries()].filter(([, v]) => v.length > 1);
  const pairMap = new Map();
  for (const [q, cats] of dupQs) for (let i = 0; i < cats.length; i++) for (let j = i + 1; j < cats.length; j++) {
    const key = cats[i].key + '|' + cats[j].key;
    if (!pairMap.has(key)) pairMap.set(key, { a: cats[i], b: cats[j], qs: [] });
    pairMap.get(key).qs.push(q);
  }
  const pairs = [...pairMap.values()].map(p => {
    const slugsA = new Set(p.a.rows.map(r => r.slug));
    return { ...p, overlap: p.b.rows.filter(r => slugsA.has(r.slug)).length };
  }).sort((x, y) => y.overlap - x.overlap);
  let pairTotal = 0, pairCount = 0;
  DATA.categories.forEach((a, i) => DATA.categories.forEach((b2, j) => {
    if (j <= i) return;
    const slugsA = new Set(a.rows.map(r => r.slug));
    pairTotal += b2.rows.filter(r => slugsA.has(r.slug)).length; pairCount++;
  }));
  return { dupQs, pairs, avgOverlap: pairCount ? pairTotal / pairCount : 0, pairCount };
})();


// 인용 출처 겹침: 카테고리별 상위 인용 도메인 집합이 같은 분야 쌍과 다른
// 분야 쌍에서 얼마나 겹치는지 자카드 유사도로 잰다. 전 쌍이 최소 하나는
// 공유하는지도 함께 본다(공통 출처가 합의의 메아리일 수 있다).
const citationOverlap = (() => {
  const sets = DATA.categories.map(c => new Set((c.citations?.domains || []).map(d => d.domain)));
  const same = [], diff = [];
  DATA.categories.forEach((a, i) => DATA.categories.forEach((b2, j) => {
    if (j <= i) return;
    const shared = [...sets[i]].filter(x => sets[j].has(x)).length;
    const union = new Set([...sets[i], ...sets[j]]).size;
    (a.rootName === b2.rootName ? same : diff).push({ shared, jaccard: union ? shared / union : 0 });
  }));
  const sum = (a, f) => a.reduce((x, y) => x + f(y), 0) / a.length;
  return { same, diff, sameShared: sum(same, x => x.shared), diffShared: sum(diff, x => x.shared),
    sameJ: sum(same, x => x.jaccard), diffJ: sum(diff, x => x.jaccard),
    zeroPairs: [...same, ...diff].filter(x => x.shared === 0).length,
    totalPairs: same.length + diff.length };
})();


// 인용 측정 기간 감사: citations의 AI별 asked가 질문 수와 정확히 같으면
// 인용은 최근 1주, matrix(trials=질문 수×4)는 최근 4주 측정이다. 두 기간을
// 섞어 읽지 않도록 전 카테고리에서 대조해 공개한다.
const citationWindow = {
  askedExact: DATA.categories.filter(c => (c.citations?.answers || []).every(a => a.asked === c.questions)).length,
  trialsExact: DATA.categories.filter(c => c.rows[0].cells[0].trials === c.questions * 4).length,
  askedTotal: DATA.categories.reduce((a, c) => a + (c.citations?.answers || []).reduce((x, y) => x + y.asked, 0), 0),
  trialsTotal: DATA.categories.reduce((a, c) => a + c.rows[0].cells.reduce((x, y) => x + y.trials, 0), 0),
};

// 정보구조: 주제 27개를 6개 장으로 묶는다. 빠른 이동 17개 알약을 한 줄로
// 흘리던 것을, 상단 고정 장(章) 내비 6개 + 접힌 전체 목차로 바꿔 심사위원이
// "지금 어디쯤인지, 무엇을 건너뛰어도 되는지"를 항상 알 수 있게 한다.
// 섹션 순서는 바꾸지 않고, 장 구분선에 그 장의 질문과 핵심 수치를 요약한다.
const CHAPTERS = [
  { id: 'checker', no: '01', title: '검사·둘러보기',
    links: [['#checker', '브랜드 검사'], ['#paste-audit', 'AI 답변 붙여넣기 검사'], ['#my-ai', '내 AI 프로필'], ['#compare', '후보 비교'], ['#overview', '전체 조망'], ['#explorer', '전체 브랜드 탐색기'], ['#verdict-rank', '판정×순위 교차표'], ['#scatter', '언급×합의 산점도'], ['#solo-brands', '한 AI만 미는 브랜드'], ['#consensus-brands', '여섯 AI 합의'], ['#similarity', 'AI끼리 닮은 정도'], ['#categories', '카테고리별 계기판']] },
  { id: 'chapter-shake', no: '02', title: '흔들림 검증',
    summary: `판정이 장식이 아닌지 봅니다. 한 AI만 미는 브랜드는 다음 주 순위가 평균 ${soloAbs.toFixed(1)}계단, 합의 브랜드는 ${consAbs.toFixed(2)}계단 움직였습니다.`,
    links: [['#shake', '흔들림 검증'], ['#movers', '급등·급락'], ['#boundary', 'TOP20 경계'], ['#persistence', '순위 지속성'], ['#support-stability', '지지와 안정성'], ['#robust-validation', '버팀 점수 검증'], ['#auc', '지표 판별력 AUC'], ['#consensus-calibration', '합의도 구간 캘리브레이션'], ['#loco', '카테고리 제외 안정성'], ['#design-strata', '설계 층화 검증'], ['#move-asymmetry', '이동 비대칭']] },
  { id: 'chapter-ai', no: '03', title: 'AI별 편향',
    summary: '어느 AI의 추천을 가장 의심해야 하는지, 그리고 여섯 AI 합의가 사실은 네 가족의 합의인지 봅니다.',
    links: [['#fingerprint', 'AI 편향 지문'], ['#corroboration', '교차 확인율'], ['#kingmaker', '독주·킹메이커'], ['#top-picks', 'AI별 1위 픽'], ['#single-trust', '한 AI만 믿으면'], ['#regret', '후회 지수'], ['#top5-overlap', 'TOP5 겹침'], ['#list-length', '답변 목록 길이'], ['#weight-paradox', '가중치 역설'], ['#families', '독립 목소리'], ['#family-gap', '가족 내 갈림'], ['#strong-rec', '강한 추천의 희소성']] },
  { id: 'chapter-rank', no: '04', title: '순위의 착시',
    summary: `1위와 2위는 카테고리 ${DATA.categories.length}곳 중 ${tie12}곳에서 통계적 동률이고, 공식 순위는 언급 횟수와 ${Math.round(mentionInversions.length / scorePairs.length * 100)}% 거꾸로입니다. 순위가 무엇을 뜻하는지 하나씩 분리합니다.`,
    links: [['#rank-illusion', '1위 착시'], ['#spearman', '순위-지표 상관'], ['#rerank', '합의 보정 재순위'], ['#hidden-consensus', '숨은 합의 후보'], ['#pareto', '파레토 경계'], ['#tie', '통계적 동률'], ['#top1-gap', '1위 점수 간격과 수성'], ['#score-audit', '공식 점수 감사'], ['#consensus-premium', '합의 프리미엄'], ['#score-concentration', '점수 집중도'], ['#silence', '합의도 0의 함정'], ['#silence-who', '침묵하는 AI'], ['#jackknife', '합의도 잭나이프'], ['#borderline', '판정 경계'], ['#support-bias', '지지 기준선 왜곡'], ['#mention-gap', '언급 격차'], ['#support-consensus', '지지·합의 괴리']] },
  { id: 'chapter-context', no: '05', title: '맥락·출처',
    summary: '같은 브랜드도 묻는 맥락·분야·근거 출처가 바뀌면 판정이 바뀝니다.',
    links: [['#context', '같은 브랜드 다른 판정'], ['#name-script', '이름 표기의 착시'], ['#name-length', '이름 길이'], ['#density', '카테고리 밀도 305배'], ['#pool-per-question', '질문당 브랜드 풀'], ['#satellite', '위성 브랜드'], ['#hub', '동시언급 허브'], ['#reciprocity', '파트너 상호성'], ['#entities', '중복 개체 1,351개'], ['#dup-questions', '중복 질문'], ['#fields', '분야별 합의 지도'], ['#polarization', '카테고리 양극화'], ['#gini', '언급 지니계수'], ['#sources', '근거 출처'], ['#self-citation', '자기인용 루프'], ['#citation-types', '인용 유형별 단독 인용'], ['#citation-concentration', '인용 집중도와 합의'], ['#citation-entropy', '인용 유형 다양성'], ['#citation-overlap', '인용 출처 겹침']] },
  { id: 'chapter-method', no: '06', title: '보관·방법',
    summary: '검사 보관함, 갱신 주기, API 출처와 한계, 자주 묻는 질문과 지표 사전입니다. 숫자를 의심할 때 여기부터 보세요.',
    links: [['#watch', '검사 보관함'], ['#weekly', '매주 갱신'], ['#api-source', '숫자는 어디서 왔나'], ['#design-audit', '측정 설계 감사'], ['#answers-audit', 'answers 필드 감사'], ['#citation-window', '인용 측정 기간'], ['#sensitivity', '기준 민감도 검증'], ['#metric-redundancy', '지표 중복 감사'], ['#limits', '한계와 재현'], ['#faq', '자주 묻는 질문'], ['#glossary', '바늘 읽는 법']] },
];
const chapterNavHTML = CHAPTERS.map(c =>
  `<a href="#${c.id}"><span class="chapter-no">${c.no}</span>${c.title}</a>`).join('');
const tocHTML = `<details class="toc" id="toc">
  <summary><span class="toc-title">전체 목차</span><span class="toc-note">주제 ${CHAPTERS.reduce((a, c) => a + c.links.length, 0)}개 · 6개 장 — 30초면 검사, 3분이면 핵심 발견 세 가지, 나머지는 근거입니다</span></summary>
  <p class="toc-guide"><strong>30초 동선</strong> 브랜드 검사 → 영수증 판정 · <strong>3분 동선</strong> 흔들림 검증 → 1위 착시 → 공식 점수 감사 · <strong>전부 보기</strong> 아래 장 순서대로. 각 섹션 제목만 읽어도 결론이 되고, 표와 카드는 그 근거입니다.</p>
  <div class="toc-grid">
${CHAPTERS.map(c => `    <div class="toc-chapter"><a class="toc-chapter-title" href="#${c.id}"><span class="chapter-no">${c.no}</span>${c.title}</a>
      <ul>${c.links.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join('')}</ul></div>`).join('\n')}
  </div>
</details>`;
const chapterDivider = id => {
  const c = CHAPTERS.find(x => x.id === id);
  return `<div class="chapter" id="${c.id}">
    <span class="chapter-big-no" aria-hidden="true">${c.no}</span>
    <div class="chapter-body">
      <p class="chapter-title">${c.title}</p>
      <p class="chapter-summary">${c.summary}</p>
    </div>
    <a class="chapter-toc-link" href="#toc">목차 ↑</a>
  </div>`;
};
// 예시 카드는 첫 줄(3개)만 펴고 나머지는 접는다. 내용은 DOM에 그대로 있어
// 검색·검증·인쇄 대상에서 빠지지 않고, 화면 길이만 줄인다.
// soloList·consensusList는 app.js가 카드 9개를 다시 그려 넣으므로, 그 안에 둔
// details는 사라진다. 목록 밖에 둔 체크박스+CSS로 접어야 재렌더 뒤에도 남는다.
const foldToggleList = (id, items, render, label) => `<div class="fold-wrap">
    <input class="fold-toggle" type="checkbox" id="${id}-fold" aria-label="${label} 펼치기">
    <div id="${id}" class="solo-list">
${items.map(render).join('\n')}
    </div>
    <label class="fold-btn" for="${id}-fold"><span class="fold-more">${label} ${Math.max(items.length - 3, 0)}개 더 보기</span><span class="fold-less">접기</span></label>
    </div>`;
const foldCards = (items, render, label) => items.length <= 3
  ? `<div class="solo-list">${items.map(render).join('\n')}</div>`
  : `<div class="solo-list">${items.slice(0, 3).map(render).join('\n')}</div>
    <details class="fold"><summary>${label} ${items.length - 3}개 더 보기</summary>
    <div class="solo-list">${items.slice(3).map(render).join('\n')}</div></details>`;

// 판정 기준 민감도: 지지 10%·독주 50%·버팀 가중치가 임의의 선택이 아니냐는
// 질문에 답한다. 기준을 바꿔도 흔들림 결론(약 8배)과 버팀 상위권이 유지되는지 잰다.
const supportAt = (x, th) => x.m.rates.filter(r => r >= th).length;
const soloAt = share => ALL.filter(x => x.m.topShare >= share && supportAt(x, 0.10) <= 2 && x.m.totalM >= 8 && x.row.prevRank != null);
const consShakeBase = ALL.filter(x => x.m.consensus >= 80 && supportAt(x, 0.10) === 6 && x.row.prevRank != null);
const consMoveBase = avg(consShakeBase.map(x => Math.abs(x.row.prevRank - x.row.rank)));
const sensitivityRows = [0.40, 0.45, 0.50, 0.55].map(share => {
  const g = soloAt(share);
  const move = avg(g.map(x => Math.abs(x.row.prevRank - x.row.rank)));
  return { share, n: g.length, move, ratio: consMoveBase ? move / consMoveBase : 0 };
});
const robustWith = (x, w) => w[0] * x.m.consensus + w[1] * (x.m.support / 6 * 100) + w[2] * (100 - x.m.bias) + w[3] * (100 - x.m.fragility);
const robustTopBase = new Set([...ALL].sort((a, b) => robustWith(b, [0.4, 0.3, 0.2, 0.1]) - robustWith(a, [0.4, 0.3, 0.2, 0.1])).slice(0, 360));
const weightSensitivity = [
  { label: '균등 25/25/25/25', w: [0.25, 0.25, 0.25, 0.25] },
  { label: '합의도 중심 60/20/10/10', w: [0.6, 0.2, 0.1, 0.1] },
  { label: '지지 중심 20/50/20/10', w: [0.2, 0.5, 0.2, 0.1] },
  { label: '무너짐 제외 40/30/30/0', w: [0.4, 0.3, 0.3, 0] },
].map(({ label, w }) => ({ label,
  overlap: [...ALL].sort((a, b) => robustWith(b, w) - robustWith(a, w)).slice(0, 360).filter(x => robustTopBase.has(x)).length }));
const supportSensitivity = [0.05, 0.10, 0.15].map(th => ({ th,
  solo: ALL.filter(x => x.m.topShare >= 0.5 && supportAt(x, th) <= 2 && x.m.totalM >= 8).length,
  consensus: ALL.filter(x => x.m.consensus >= 80 && supportAt(x, th) === 6).length }));

// 질문 프레이밍: 공개된 질문 텍스트가 전체 질문의 몇 %이고, 어떤 말로
// 묻는지가 순위의 성격을 정한다. 가격 질문이 없으면 가성비 순위가 아니다.
const allQuestionTexts = DATA.categories.flatMap(c => c.questionTexts || []);
const totalQuestions = DATA.categories.reduce((a, c) => a + c.questions, 0);
const questionCoverage = totalQuestions ? allQuestionTexts.length / totalQuestions : 0;
const kwCount = kw => allQuestionTexts.filter(q => q.includes(kw)).length;
const questionFraming = {
  total: totalQuestions, shown: allQuestionTexts.length, coverage: questionCoverage,
  recommend: kwCount('추천'), best: kwCount('가장'), good: kwCount('좋은'),
  price: kwCount('가격'), cheap: kwCount('저렴'), howMuch: kwCount('얼마'),
};

const indexHTML = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI 추천 편향 계기판 — 순위표가 아닙니다, AI 추천 반품 가능성 검사</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${BASE}">
<link rel="alternate" hreflang="ko" href="${BASE}">
<link rel="alternate" hreflang="en" href="${BASE}en/">
<link rel="alternate" hreflang="x-default" href="${BASE}">
${socialMeta('AI 추천 편향 계기판 — AI 추천 반품 가능성 검사', desc, BASE)}
<link rel="stylesheet" href="style.css?v=${ASSET_V}">
<link rel="manifest" href="manifest.webmanifest">
<link rel="apple-touch-icon" href="icon-512.png">
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'WebApplication',
  name: 'AI 추천 편향 계기판', url: BASE, applicationCategory: 'UtilitiesApplication',
  description: desc, inLanguage: 'ko', image: BASE + 'og.png',
  isAccessibleForFree: true, dateModified: DATA.collectedAt,
  creator: { '@type': 'Person', name: '한승원' },
  keywords: 'AI 추천, 브랜드 추천, 합의도, 편향도, ChatGPT, Claude, Gemini, 네이버 AI, GenRank',
  featureList: ['구매 전 검증 영수증(다음 행동·추천 유효기간 스탬프)', 'AI 답변 붙여넣기 검사(답변 속 브랜드 일괄 판정, 브라우저 내 처리)', '내 AI 프로필(쓰는 AI별 교차 확인율·독주·킹메이커 개인 카드)', '순위권 밖 브랜드 교차검증 질문 생성기(다른 AI에 붙여넣을 중립 질문)', '브랜드 1440개 개별 착지 페이지', '한 AI를 빼는 반사실 검사', 'AI별 교차 확인율', 'AI별 독주·킹메이커 지수(한 AI 제외 재정렬)', '합의도 0의 함정·절사 합의도·표본 해상도 분석', '출처 한 우물 지수', '순위 흔들림 검증', '독립 목소리 검사(네 가족·실효 AI 수)', '1위 착시 분석', '같은 브랜드 다른 판정', '동반자 그늘 지수', 'AI 제외 시뮬레이터', '증거 등급', '합의 보정 재순위', '통계적 동률 그룹', '공식 점수 감사(언급 역전·AI별 언급 1회 점수 역산)', '전체 1440개 브랜드 히트맵 조망', '전체 브랜드 탐색기(분야·판정·지지 필터와 정렬)', '원본 mentions/trials 병기·재현 검증'],
})}</script>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'WebSite',
  name: 'AI 추천 편향 계기판', url: BASE, inLanguage: 'ko',
  potentialAction: { '@type': 'SearchAction',
    target: { '@type': 'EntryPoint', urlTemplate: BASE + '?brand={search_term_string}#checker' },
    'query-input': 'required name=search_term_string' },
})}</script>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'Dataset',
  name: `여섯 AI 브랜드 추천 합의도·편향도 측정 (${W.from_week}~${W.to_week})`,
  description: `GenRank.com API로 수집한 카테고리 ${DATA.categories.length}개·브랜드 ${ALL.length.toLocaleString('ko-KR')}개의 AI별 mentions/trials 원본과 합의도·편향도·지지 AI·무너짐 지수 지표. 전체 평균 합의도 ${avgConsensus}, 한 AI만 미는 브랜드 ${solo.length}개.`,
  url: BASE, inLanguage: 'ko', dateModified: DATA.collectedAt,
  temporalCoverage: `${W.from_week}/${W.to_week}`,
  creator: { '@type': 'Person', name: '한승원' },
  variableMeasured: ['합의도', '편향도', '지지 AI 수', '무너짐 지수', '버팀 점수', '실효 AI 수', '가족 합의도', '언급 1회당 점수'],
  distribution: [{ '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: BASE + 'data/data.json' }, { '@type': 'DataDownload', encodingFormat: 'text/csv', contentUrl: BASE + 'data/brands.csv' }, { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: BASE + 'data/brands.json' }, { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: BASE + 'data/categories.json' }, { '@type': 'DataDownload', encodingFormat: 'text/csv', contentUrl: BASE + 'data/citations.csv' }, { '@type': 'DataDownload', encodingFormat: 'text/csv', contentUrl: BASE + 'data/questions.csv' }, { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: BASE + 'data/manifest.json' }],
})}</script>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'ItemList',
  name: '카테고리별 AI 추천 합의도 계기판',
  numberOfItems: DATA.categories.length,
  itemListElement: DATA.categories.map((c, i) => ({
    '@type': 'ListItem', position: i + 1, name: `${c.rootName} · ${c.name}`, url: `${BASE}c/${c.key}/`,
  })),
})}</script>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'FAQPage',
  mainEntity: faqItems.map(f => ({
    '@type': 'Question', name: f.q,
    acceptedAnswer: { '@type': 'Answer', text: f.a },
  })),
})}</script>
</head>
<body>
<a class="skip-link" href="#checker">브랜드 검사로 바로가기</a>
<header class="top">
  <div class="wrap">
    <p class="kicker">GENRANK.COM 개발 트랙 · 출처: GenRank.com</p>
    <h1>AI 추천 편향 계기판</h1>
    <p class="lede"><strong>순위표가 아닙니다. AI 추천의 반품 가능성 검사입니다.</strong> 결제 직전, AI가 권한 그 브랜드가 여섯 AI의 합의인지 한 AI의 독주인지, 같은 회사 화면의 메아리인지를 카테고리 ${DATA.categories.length}개·브랜드 ${ALL.length.toLocaleString('ko-KR')}개 실측으로 재서 <strong>구매 전 검증 영수증</strong> 한 장과 <strong>다음 행동</strong>으로 답합니다.</p>
    <ul class="moment-row" aria-label="이럴 때 쓰세요">
      <li><a href="#checker"><span class="moment-when">결제 직전</span><strong>“이거 사도 돼?”</strong><span>브랜드 하나로 영수증·위험 신호·대안까지</span></a></li>
      <li><a href="#paste-audit"><span class="moment-when">답변을 받았을 때</span><strong>“이 추천, 믿어도 돼?”</strong><span>받은 답변을 통째로 붙여넣어 일괄 판정</span></a></li>
      <li><a href="#compare"><span class="moment-when">후보가 좁혀졌을 때</span><strong>“둘 중 뭘 골라?”</strong><span>최대 네 후보를 맞붙여 결론까지</span></a></li>
    </ul>
    <form class="hero-check" id="heroCheck" action="./" method="get" role="search">
      <label class="sr-only" for="heroBrand">검사할 브랜드 이름</label>
      <input id="heroBrand" name="brand" type="search" placeholder="브랜드 이름 입력 — 예: 맘스터치, 레고" autocomplete="off" enterkeyhint="search">
      <button type="submit">10초 검사</button>
    </form>
    <p class="hero-check-note">가입·결제 없이 바로 판정합니다. <a href="#paste-audit">AI 답변 통째로 붙여넣기</a> · <button type="button" class="hero-tour-link" id="tourBtn">60초로 보기</button></p>
    <ul class="hero-findings" aria-label="핵심 발견 네 가지">
${heroFindings}
    </ul>
    <p class="genrank-loop"><strong>GenRank가 재고, 계기판이 감사하고, 원본으로 돌아갑니다.</strong> GenRank.com API의 matrix·rankings·graph·citations·questions·models 여섯 응답을 맞물려 원본에 없는 검사(반사실 무너짐·킹메이커·독립 목소리·통계적 동률)를 만들고, 영수증마다 <a href="https://www.genrank.com/ko-kr" target="_blank" rel="noopener">GenRank.com 원본 순위</a>로 되돌아가는 링크를 붙입니다. 측정이 새 주로 넘어가면 다시 수집해 영수증을 새로 찍습니다.</p>
    <p class="meta" id="metaLine">${stampText} · 카테고리 ${DATA.categories.length}개 · 브랜드 ${ALL.length}개</p>
  </div>
</header>

<nav class="wrap quicknav chapternav" aria-label="장 바로가기">
  ${chapterNavHTML}
</nav>
<main class="wrap">
  <section class="checker" id="checker" tabindex="-1" aria-label="브랜드 검사">
    <h2>내가 본 그 브랜드, 검사하기</h2>
    <p class="hint" id="checkerHint">브랜드 이름을 넣으면 (/ 키로 바로 이동) 여섯 AI의 언급률과 판정을 영수증 카드로 찍어줍니다. 띄어쓰기·초성·한 글자 오타도 찾아보고, 영수증 주소와 텍스트를 복사해 공유할 수 있습니다.</p>
    <div class="searchrow">
      <input id="brandInput" type="search" placeholder="예: 푸들, 맘스터치, 레고" autocomplete="off" enterkeyhint="search" aria-label="검사할 브랜드 이름" aria-describedby="checkerHint">
      <select id="seenModel" aria-label="어느 AI에서 본 추천인지 선택"><option value="-1">어느 AI에서 봤는지 선택(선택)</option></select>
      <button id="brandBtn" type="button">검사</button>
    </div>
    <p id="recentRow" class="hint" style="margin-top:10px"></p>
    <p id="dataStatus" class="hint" role="status" aria-live="polite"></p>
    <div id="brandResult" class="brand-result" aria-live="polite" hidden></div>
    <div class="example-chips" aria-label="예시로 바로 검사하기">
      <span class="chips-title">예시로 바로 보기</span>
${exampleChips}
    </div>
    <p class="verdict-legend"><span class="badge b-red">한 AI만 밉니다</span> 한 AI 비중 50% 이상·지지 2곳 이하
      <span class="badge b-amber">의견 갈림</span> AI마다 다름
      <span class="badge b-green">여섯 AI 합의</span> 합의도 80 이상·지지 6/6 — 판정 색은 이 세 단계로 읽으면 됩니다.</p>
  </section>
  <section class="checker paste-audit" id="paste-audit" aria-label="AI 답변 붙여넣기 검사">
    <h2>AI 답변을 통째로 붙여넣어 검사하기</h2>
    <p class="hint" id="pasteHint">ChatGPT·Claude·Gemini·네이버 AI가 준 추천 답변을 그대로 붙여넣으면, 그 안에 등장한 브랜드를 찾아 여섯 AI 합의인지 한 AI 독주인지 한 번에 판정합니다. 붙여넣은 글은 이 브라우저 안에서만 처리되고 어디에도 전송·저장되지 않습니다.</p>
    <label class="sr-only" for="pasteInput">검사할 AI 답변</label>
    <textarea id="pasteInput" rows="6" maxlength="20000" placeholder="예: 강아지 사료로는 A, B, C를 추천합니다…" aria-label="AI 답변 붙여넣기" aria-describedby="pasteHint"></textarea>
    <div class="paste-actions">
      <button id="pasteBtn" type="button">답변 속 브랜드 검사</button>
      <button id="pasteExample" type="button" class="alt-btn">예시 답변 넣어보기</button>
      <button id="pasteClear" type="button" class="alt-btn">지우기</button>
    </div>
    <div id="pasteResult" class="brand-result" hidden></div>
  </section>
  <section class="checker my-ai" id="my-ai" aria-label="내 AI 프로필">
    <h2>내가 쓰는 AI, 얼마나 의심해야 하나</h2>
    <p class="hint">평소 쓰는 AI를 고르면 그 AI의 교차 확인율·독주·단독 지지·킹메이커 지수를 한 장으로 보여줍니다. 고른 AI는 이 브라우저에만 기억됩니다.</p>
${myAIHTML}
  </section>
${tocHTML}

  <section class="compare" id="compare" aria-label="후보 브랜드 비교">
    <h2>뭘 살까 — 후보 비교</h2>
    <p class="hint">후보 두 개를 넣으면 합의도·지지 AI·편향도를 맞붙여 보여줍니다. 후보가 더 있으면 C·D 칸까지 채워 최대 네 개를 한 표에서 비교하세요.</p>
    <div class="searchrow compare-row">
      <input id="cmpA" type="search" placeholder="브랜드 A" autocomplete="off" aria-label="비교할 첫 번째 브랜드">
      <span class="vs">VS</span>
      <input id="cmpB" type="search" placeholder="브랜드 B" autocomplete="off" aria-label="비교할 두 번째 브랜드">
      <input id="cmpC" type="search" placeholder="브랜드 C (선택)" autocomplete="off" aria-label="비교할 세 번째 브랜드 (선택)">
      <input id="cmpD" type="search" placeholder="브랜드 D (선택)" autocomplete="off" aria-label="비교할 네 번째 브랜드 (선택)">
      <button id="cmpBtn" type="button">비교</button>
    </div>
    <div id="cmpResult" class="brand-result" aria-live="polite" hidden></div>
  </section>

  <section aria-label="전체 계기">
    <div class="gauges" id="gauges">
${gauges}
    </div>
    <p class="hint" style="margin-top:14px">여섯 AI의 전체 평균 합의도는 <strong>${avgConsensus}</strong>입니다. 생각보다 자주 갈립니다. 한 AI만 미는 브랜드는 ${solo.length}개(예: ${esc(topSoloNames)}), 여섯 AI가 합의한 브랜드는 ${consensusList.length}개(예: ${esc(topConsNames)})입니다.</p>
  </section>


  <section id="overview" aria-label="전체 브랜드 조망">
    <div class="sec-head">
      <h2>전체 ${ALL.length}개 브랜드, 한눈에</h2>
      <p>카테고리마다 따로 보지 않아도 됩니다. 판정 분포부터 72×20 히트맵까지, 수집한 전부를 한 화면에 폈습니다.</p>
    </div>
${overviewHTML}
  </section>

  <section id="explorer" aria-label="전체 브랜드 탐색기">
    <div class="sec-head">
      <h2>전체 ${ALL.length.toLocaleString('ko-KR')}개 브랜드, 조건으로 좁혀 보기</h2>
      <p>히트맵이 조망이라면 여기는 후보를 좁히는 자리입니다. 분야·판정·지지 AI로 걸러 버팀 점수나 합의도 순으로 줄 세우면, 카테고리를 하나씩 열지 않아도 "여섯 AI가 고르게 미는 브랜드"만 모아 볼 수 있습니다. 브랜드 이름을 누르면 그 영수증으로 갑니다.</p>
    </div>
${explorerHTML}
  </section>


  <section id="verdict-rank" aria-label="판정과 공식 순위 구간 교차표">
    <div class="sec-head">
      <h2>1위 ${top1Band.items.length}개 중 여섯 AI 합의는 ${top1Band.counts['여섯 AI 합의']}개뿐입니다</h2>
      <p>판정 분포와 순위 분포를 따로 보면 놓치는 그림을 교차표로 폈습니다. 공식 1위 ${top1Band.items.length}개 중 판정이 "여섯 AI 합의"인 것은 <strong>${top1Band.counts['여섯 AI 합의']}개(${Math.round(top1Band.counts['여섯 AI 합의'] / top1Band.items.length * 100)}%)</strong>뿐이고, "의견 갈림"이 ${top1Band.counts['의견 갈림']}개입니다. 반대로 "한 AI만 밉니다" 판정 ${verdictRankBands.reduce((a, b) => a + b.counts['한 AI만 밉니다'], 0)}개 중 ${lowBand.counts['한 AI만 밉니다']}개는 11~20위에 몰려 있어, 독주 추천은 순위표 아래쪽에서 주로 나타납니다. 평균 합의도는 1위 ${top1Band.avgCons.toFixed(1)}에서 11~20위 ${lowBand.avgCons.toFixed(1)}로 단조롭게 내려갑니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="판정×순위 구간 교차표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>공식 순위 구간</th><th>브랜드</th>${verdictOrder.map(v => `<th>${v}</th>`).join('')}<th>평균 합의도</th></tr>
      ${verdictRankBands.map(b => `<tr><th>${b.label}</th><td>${b.items.length}개</td>${verdictOrder.map(v => `<td>${b.counts[v]}개 (${Math.round(b.counts[v] / b.items.length * 100)}%)</td>`).join('')}<td>${b.avgCons.toFixed(1)}</td></tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:12px">판정은 영수증과 같은 기준(독주 비중 50% 이상·지지 2곳 이하 등) 그대로이며, 언급 총량 하한을 두지 않아 "한 AI만 미는 브랜드" 목록(총 언급 8회 이상 ${solo.length}개)보다 많게 셉니다. 순위가 높을수록 합의 판정이 잦은 것은 사실이지만, 1위라는 자리 자체가 합의를 보장하지는 않습니다.</p>
  </section>


  <section id="scatter" aria-label="평균 언급률과 합의도 산점도">
    <div class="sec-head">
      <h2>자주 추천되는 것과 고르게 추천되는 것은 다른 질문입니다 (상관 ${scatterCorr.toFixed(2)})</h2>
      <p>브랜드 ${ALL.length.toLocaleString('ko-KR')}개 전부를 평균 언급률(가로, 얼마나 자주 추천되나)과 합의도(세로, 얼마나 고르게 미나) 평면에 찍었습니다. 두 값의 상관은 <strong>${scatterCorr.toFixed(2)}</strong>로 약해, 오른쪽(자주 등장)이라고 위쪽(고르게 합의)인 것은 아닙니다. 평균 언급률 5% 이상인데 합의도 50 미만인 "자주·갈림" 브랜드가 ${scatterQuad[1].n}개로 가장 많고, "자주·고르게"는 ${scatterQuad[0].n}개입니다. 점 색은 영수증 판정과 같습니다(초록 합의·노랑 갈림·빨강 한 AI만).</p>
    </div>
    <figure class="scatter-fig">
      <svg viewBox="0 0 720 370" role="img" aria-labelledby="scatterTitle scatterDesc" class="scatter-svg">
        <title id="scatterTitle">평균 언급률과 합의도 산점도, 브랜드 ${ALL.length}개</title>
        <desc id="scatterDesc">가로축 평균 언급률 0~60%, 세로축 합의도 0~100. 상관 ${scatterCorr.toFixed(2)}. 자주·고르게 ${scatterQuad[0].n}개, 자주·갈림 ${scatterQuad[1].n}개, 드물게·고르게 ${scatterQuad[2].n}개, 드물게·갈림 ${scatterQuad[3].n}개. 아래 표가 같은 수치입니다.</desc>
        <line x1="46" y1="330" x2="686" y2="330" class="sc-axis"/><line x1="46" y1="30" x2="46" y2="330" class="sc-axis"/>
        <line x1="46" y1="180" x2="686" y2="180" class="sc-grid"/><line x1="${(46 + 0.05 / scatterCap * 640).toFixed(1)}" y1="30" x2="${(46 + 0.05 / scatterCap * 640).toFixed(1)}" y2="330" class="sc-grid"/>
        <text x="46" y="352" class="sc-lab">평균 언급률 0%</text><text x="640" y="352" class="sc-lab">60%+</text>
        <text x="6" y="34" class="sc-lab">합의도 100</text><text x="6" y="184" class="sc-lab">50</text><text x="6" y="334" class="sc-lab">0</text>
        ${scatterPoints}
      </svg>
      <figcaption class="hint">평균 언급률 60%를 넘는 브랜드 ${scatterOver}개는 오른쪽 끝에 붙여 찍었습니다. 점 하나가 브랜드 하나이며, 같은 위치에 겹친 점은 하나로 보일 수 있습니다.</figcaption>
    </figure>
    <div class="table-scroll" tabindex="0" role="region" aria-label="산점도 사분면 수치 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>사분면 (평균 언급률 5%·합의도 50 기준)</th><th>브랜드</th><th>비율</th></tr>
      ${scatterQuad.map(q => `<tr><th>${q.label}</th><td>${q.n}개</td><td>${Math.round(q.n / ALL.length * 100)}%</td></tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:12px">합의도만 높고 언급이 드문 브랜드(왼쪽 위 ${scatterQuad[2].n}개)를 강한 추천으로 읽으면 안 되는 이유가 이 그림입니다. 영수증 맨 위 2축 요약이 같은 구분을 브랜드마다 찍어줍니다.</p>
  </section>

  <section id="solo-brands" aria-label="한 AI만 미는 브랜드">
    <div class="sec-head">
      <h2>한 AI만 미는 브랜드</h2>
      <p>전체 언급의 절반 이상이 한 AI에서 나온 브랜드입니다. 그 AI 답변만 보고 샀다면, 다른 AI들은 동의하지 않았을 수 있습니다.</p>
    </div>
    ${foldToggleList('soloList', solo.slice(0, 9), x => cardHTML(x, 'solo'), '한 AI만 미는 브랜드 예시')}
  </section>

  <section id="consensus-brands" aria-label="여섯 AI가 합의한 브랜드">
    <div class="sec-head">
      <h2>여섯 AI가 합의한 브랜드</h2>
      <p>합의도 80 이상, 여섯 AI 모두 언급률 30% 이상인 브랜드입니다.</p>
    </div>
    ${foldToggleList('consensusList', consensusList.slice(0, 9), x => cardHTML(x, 'consensus'), '여섯 AI 합의 브랜드 예시')}
  </section>

  <section id="similarity" aria-label="AI끼리 얼마나 닮았나">
    <div class="sec-head">
      <h2>AI끼리 얼마나 닮았나</h2>
      <p>모든 브랜드의 AI별 언급률을 놓고 두 AI의 상관계수를 계산했습니다. 1에 가까울수록 같은 브랜드를 밉니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table id="corrTable" class="corr">${corrTable}</table></div>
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
        <option value="robust">버팀 점수 높은순</option>
        <option value="fragility">무너짐 지수 높은순</option>
      </select>
      <label class="filter-label">지지 AI 최소
        <select id="supportFilter" aria-label="지지 AI 최소 개수">
          <option value="0">제한 없음</option><option value="3">3곳 이상</option>
          <option value="5">5곳 이상</option><option value="6">6곳 모두</option>
        </select>
      </label>
      <label class="filter-label">무너짐 지수 최대
        <select id="fragilityFilter" aria-label="무너짐 지수 최대값">
          <option value="100">제한 없음</option><option value="25">25 이하</option>
          <option value="10">10 이하</option><option value="5">5 이하</option>
        </select>
      </label>
    </div>
    <p class="hint">안전한 후보를 찾으려면 정렬을 "버팀 점수 높은순"으로 두고 지지 AI와 무너짐 지수 조건을 좁혀보세요.</p>
    <p class="cat-meta" id="catMeta"></p>
    <div id="catRows"></div>
    <details class="fold"><summary>카테고리 ${DATA.categories.length}개 전체 목록 (분야별 평균 합의도)</summary>
    <div class="cat-index">
${catIndex}
    </div></details>
  </section>


${chapterDivider('chapter-shake')}

  <section id="shake" aria-label="흔들림 검증">
    <div class="sec-head">
      <h2>한 AI만 미는 브랜드는, 다음 주에 순위가 흔들립니다</h2>
      <p>순위 API(rankings)의 지난주 순위와 매트릭스 API의 합의도를 결합해 ${withPrev.length.toLocaleString('ko-KR')}개 브랜드의 실제 순위 변동을 쟀습니다(${prevWeek} 주 → ${weekStart} 주). <strong>한 AI만 미는 브랜드 ${soloPrev.length}개는 평균 ${soloAbs.toFixed(1)}계단</strong> 움직였고, <strong>여섯 AI가 합의한 브랜드 ${consPrev.length}개는 평균 ${consAbs.toFixed(2)}계단</strong>만 움직였습니다. 편향도가 높은 구간일수록 변동 폭이 커집니다: ${biasQuartiles.map((q,i)=>`편향도 ${q.lo}~${q.hi} 구간 평균 ${q.abs.toFixed(1)}계단`).join(' → ')}.</p>
      <p>그래서 영수증 판정은 장식이 아닙니다. "한 AI만 밉니다"가 뜨면, 그 추천은 다음 주 측정에서 사라질 수 있는 추천입니다. 사기 전에 다른 AI 의견과 대안을 같이 보세요.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>그룹</th><th>브랜드</th><th>평균 변동</th><th>중앙값</th><th>3계단 이상 변동</th></tr>
        <tr><th>한 AI만 미는 브랜드</th><td>${soloShake.n}개</td><td>${soloShake.mean.toFixed(1)}계단</td><td>${soloShake.median}계단</td><td>${Math.round(soloShake.bigMoveRate*100)}%</td></tr>
        <tr><th>여섯 AI 합의 브랜드</th><td>${consShake.n}개</td><td>${consShake.mean.toFixed(2)}계단</td><td>${consShake.median}계단</td><td>${Math.round(consShake.bigMoveRate*100)}%</td></tr>
        <tr><th>무너짐 지수 25 이상</th><td>${fragileShake.n}개</td><td>${fragileShake.mean.toFixed(1)}계단</td><td>${fragileShake.median}계단</td><td>${Math.round(fragileShake.bigMoveRate*100)}%</td></tr>
        <tr><th>무너짐 지수 10 미만</th><td>${sturdyShake.n}개</td><td>${sturdyShake.mean.toFixed(1)}계단</td><td>${sturdyShake.median}계단</td><td>${Math.round(sturdyShake.bigMoveRate*100)}%</td></tr>
      </table></div>
      <p class="hint" style="margin-top:12px">평균 차이의 부트스트랩 95% 구간은 ${shakeDiffCI[0].toFixed(1)}~${shakeDiffCI[1].toFixed(1)}계단입니다. 지난주 30위 밖 극단값과 언급 8회 미만 브랜드를 뺀 민감도 분석(${robustPrev.length.toLocaleString('ko-KR')}개)에서도 한 AI만 미는 브랜드 ${robustSolo.mean.toFixed(1)}계단 vs 합의 브랜드 ${robustCons.mean.toFixed(2)}계단으로 결론이 유지됐습니다. 한 주치 관찰이라 인과를 단정하지는 않습니다.</p>
    </div>
    <div class="gauges">
      <div class="gauge"><div class="num">${soloAbs.toFixed(1)}</div><div class="lab">한 AI만 미는 브랜드 평균 순위 변동(계단)</div></div>
      <div class="gauge"><div class="num">${consAbs.toFixed(2)}</div><div class="lab">여섯 AI 합의 브랜드 평균 순위 변동(계단)</div></div>
      <div class="gauge"><div class="num">${(soloAbs/Math.max(consAbs,0.01)).toFixed(0)}배</div><div class="lab">흔들림 차이</div></div>
    </div>
  </section>

  <section id="movers" aria-label="이번 주 흔들린 브랜드">
    <div class="sec-head">
      <h2>이번 주 가장 흔들린 브랜드</h2>
      <p>${prevWeek} 주 순위에서 ${weekStart} 주 순위로 가장 크게 오르내린 브랜드입니다. 이름을 누르면 검증 영수증을 찍어줍니다. 신규 진입은 ${newEntries.length}개입니다${newEntries.length ? ` (${newEntries.map(x=>esc(x.row.name)).join(', ')})` : ''}.</p>
    </div>
    <p>변동 폭으로 나눠 보면 판정이 사후에도 일관됩니다. <strong>순위를 지킨 브랜드 ${moveGroups[0].items.length}개의 평균 합의도는 ${moveGroups[0].cons.toFixed(1)}</strong>인데, <strong>3계단 이상 움직인 브랜드 ${moveGroups[2].items.length}개는 ${moveGroups[2].cons.toFixed(1)}</strong>입니다. 순위 구간 안에서도 마찬가지입니다(${moveBandCons.map(b => `${b.label} 유지 ${b.kept.toFixed(1)} 대 3계단 이상 변동 ${b.moved.toFixed(1)}`).join(' · ')}). 즉 크게 흔들린 브랜드는 원래부터 AI들이 갈리던 브랜드였습니다.</p>
    <div class="table-scroll" tabindex="0" role="region" aria-label="순위 변동 폭별 합의도 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>지난주 대비 변동</th><th>브랜드</th><th>평균 합의도</th><th>평균 지지 AI</th><th>평균 언급률</th></tr>
      ${moveGroups.map(g => `<tr><th>${g.label}</th><td>${g.items.length}개</td><td>${g.cons.toFixed(1)}</td><td>${g.sup.toFixed(2)}/6</td><td>${pct(g.mean)}</td></tr>`).join('\n')}
    </table></div>
    <h3 class="mover-head">급등</h3>
    ${foldCards(moversUp, moverCard, '급등 브랜드')}
    <h3 class="mover-head">급락</h3>
    ${foldCards(moversDown, moverCard, '급락 브랜드')}
  </section>

  <section id="boundary" aria-label="TOP20 경계 교체">
    <div class="sec-head">
      <h2>TOP20 아래쪽은 매주 갈리고, 위쪽은 닫혀 있습니다</h2>
      <p>이번 주 상위 ${ALL.length / DATA.categories.length}개 중 지난주 순위권 밖에서 들어온 브랜드는 <strong>${entrants.length}개(${Math.round(entrants.length / ALL.length * 100)}%)</strong>입니다(지난주 21위 아래 ${entrants.length - newEntries.length}개 + 신규 ${newEntries.length}개). 그런데 이들의 평균 현재 순위는 ${avg(entrants.map(x => x.row.rank)).toFixed(1)}위이고, 10위권에 든 것은 ${entrantTop10}개, 5위권에 든 것은 ${entrantTop5}개입니다. 경계 교체는 전부 아래쪽에서 일어납니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>구분</th><th>브랜드</th><th>평균 현재 순위</th><th>평균 합의도</th><th>평균 지지 AI</th></tr>
        <tr><th>순위권 밖에서 진입</th><td>${entrants.length}개</td><td>${avg(entrants.map(x => x.row.rank)).toFixed(1)}위</td><td>${avg(entrants.map(x => x.m.consensus)).toFixed(1)}</td><td>${avg(entrants.map(x => x.m.support)).toFixed(2)}/6</td></tr>
        <tr><th>지난주에도 순위권 안</th><td>${incumbents.length}개</td><td>${avg(incumbents.map(x => x.row.rank)).toFixed(1)}위</td><td>${avg(incumbents.map(x => x.m.consensus)).toFixed(1)}</td><td>${avg(incumbents.map(x => x.m.support)).toFixed(2)}/6</td></tr>
      </table></div>
      <p class="hint" style="margin-top:12px">밖에서 들어온 브랜드는 합의도와 지지가 모두 낮아, 다음 주에 다시 밀려날 가능성이 큰 자리입니다. 하위권 브랜드를 살 때는 "이번 주 TOP20에 들었다"는 사실보다 영수증의 지지 AI 수와 무너짐 지수를 보세요. 반대로 5위권은 지난주에도 순위권 안에 있던 브랜드들로만 채워져 있어, 상위권 추천은 그만큼 굳어 있습니다.</p>
    </div>
  </section>


  <section id="persistence" aria-label="순위 지속성">
    <div class="sec-head">
      <h2>지난주 1위는 ${top1Kept}/${DATA.categories.length}곳이 그대로 1위입니다</h2>
      <p>경계 교체가 "이번 주 명단에 새로 들어온 브랜드"를 봤다면, 이번에는 반대 방향으로 지난주 순위 구간마다 이번 주에도 TOP20에 남아 있는지를 쟀습니다. 분모는 카테고리 ${DATA.categories.length}개 × 구간 폭이라, 순위권 밖으로 떨어져 이번 주 데이터에 없는 브랜드도 분모에 남습니다. 지난주 1위 ${persistBands[0].denom}개는 전부 이번 주에도 TOP20 안에 있고 그중 <strong>${top1Kept}개(${Math.round(top1Kept / persistBands[0].denom * 100)}%)가 1위를 지켰으며</strong>, 나머지 ${persistBands[0].denom - top1Kept}개도 평균 ${persistBands[0].avgNow.toFixed(1)}위에 머물렀습니다. 반대로 지난주 16~20위 ${persistLow.denom}개 중 이번 주에도 남아 있는 것은 <strong>${persistLow.still}개(${Math.round(persistLow.still / persistLow.denom * 100)}%)</strong>뿐입니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>지난주 순위</th><th>전체</th><th>이번 주도 TOP20</th><th>남은 브랜드 평균 현재 순위</th><th>같은 구간 유지</th></tr>
        ${persistBands.map(b => `<tr><th>${b.label}</th><td>${b.denom}개</td><td>${b.still}개 (${Math.round(b.still / b.denom * 100)}%)</td><td>${b.avgNow.toFixed(1)}위</td><td>${b.sameBand}개</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">순위의 무게는 자리에 따라 다릅니다. 1~5위 추천은 한 주가 지나도 대체로 같은 이름이라 "지금 1위"라는 말에 지속성이 있지만, 16~20위는 네 개 중 하나꼴로 다음 주 명단에서 사라지는 자리라 순위 숫자보다 영수증의 지지 AI 수와 합의도를 먼저 봐야 합니다. 한 주치 관찰이라 장기 지속성으로 단정하지는 않습니다.</p>
    </div>
  </section>


  <section id="move-asymmetry" aria-label="순위 이동의 비대칭">
    <div class="sec-head">
      <h2>상승이 하락보다 커 보이는 것은 떨어진 브랜드가 안 보이기 때문입니다</h2>
      <p>지난주 순위가 있는 브랜드 ${moveSigned.length.toLocaleString()}개 중 상승은 <strong>${moveUp.length}개(평균 ${moveUpAvg.toFixed(2)}계단)</strong>, 하락은 <strong>${moveDown.length}개(평균 ${moveDownAvg.toFixed(2)}계단)</strong>, 제자리는 ${moveSame.length}개입니다. 상승이 더 많고 더 크게 보이는 이유는 순위권 밖으로 떨어진 브랜드가 이번 주 상위 20개 데이터에 없어 하락 쪽이 잘려 보이기 때문이며, 그 빈자리를 채운 진입자는 ${moveEntrantN}개입니다. 급등 목록만 보고 시장 전체가 오르는 것으로 읽으면 안 됩니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>이동 방향</th><th>브랜드 수</th><th>평균 이동 폭</th></tr>
        <tr><th>상승</th><td>${moveUp.length}개</td><td>${moveUpAvg.toFixed(2)}계단</td></tr>
        <tr><th>제자리</th><td>${moveSame.length}개</td><td>0계단</td></tr>
        <tr><th>하락</th><td>${moveDown.length}개</td><td>${moveDownAvg.toFixed(2)}계단</td></tr>
      </table></div>
      <p class="hint" style="margin-top:12px">이 표는 이번 주 상위 20개에 남은 브랜드만 셉니다. 지난주 순위권에서 사라진 브랜드까지 분모에 넣은 지속성 분석과 함께 읽으세요.</p>
    </div>
  </section>

${chapterDivider('chapter-ai')}


  <section id="support-stability" aria-label="지지 AI 수와 순위 안정성">
    <div class="sec-head">
      <h2>지지하는 AI가 많을수록, 다음 주에도 그 자리에 있습니다</h2>
      <p>지난주 순위가 있는 브랜드를 지지 AI 수(언급률 10% 이상)별로 나눠 순위 변동을 재면, 지지 0/6인 브랜드는 평균 <strong>${supportMove0.move.toFixed(2)}계단</strong> 움직이고 ${Math.round(supportMove0.big * 100)}%가 3계단 이상 흔들린 반면, 지지 6/6인 브랜드는 평균 <strong>${supportMove6.move.toFixed(2)}계단</strong>, 3계단 이상 변동은 ${Math.round(supportMove6.big * 100)}%뿐입니다. 중간 단계는 표본이 작아 오르내리지만, 양끝의 차이는 분명합니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>지지 AI</th><th>브랜드</th><th>평균 순위 변동</th><th>3계단 이상 변동</th><th>평균 합의도</th></tr>
        ${supportMoveRows.map(r => `<tr><th>${r.k}/6</th><td>${r.n}개</td><td>${r.move.toFixed(2)}계단</td><td>${Math.round(r.big * 100)}%</td><td>${r.cons.toFixed(1)}</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">한 주 관찰이라 인과는 아니고, 지지 1~2/6 구간은 브랜드 수가 적어 평균이 출렁입니다. 그래도 영수증에서 지지 AI 수를 볼 때 "지금 몇 곳이 미는가"를 넘어 "다음 측정에서도 남아 있을 추천인가"의 눈금으로 읽을 근거가 됩니다. 지지 0/6인데 순위권에 있는 브랜드는 상대 지지와 함께 보세요.</p>
    </div>
  </section>

  <section id="robust-validation" aria-label="버팀 점수 5분위 사후 검증">
    <div class="sec-head">
      <h2>버팀 점수 하위 20%는 상위 20%보다 ${(robustQ1.move / Math.max(robustQ5.move, 0.01)).toFixed(1)}배 더 흔들렸습니다</h2>
      <p>영수증의 버팀 점수(합의도·지지·편향도·무너짐 합성)가 실제 순위 변동과 맞는지, 지난주 순위가 있는 브랜드 ${withPrev.length.toLocaleString('ko-KR')}개를 버팀 점수 5분위로 나눠 확인했습니다. 하위 20%(버팀 ${robustQ1.lo}~${robustQ1.hi})는 평균 <strong>${robustQ1.move.toFixed(2)}계단</strong> 움직였고 3계단 이상 변동이 ${pct(robustQ1.big)}였지만, 상위 20%(버팀 ${robustQ5.lo}~${robustQ5.hi})는 평균 <strong>${robustQ5.move.toFixed(2)}계단</strong>, 3계단 이상은 ${pct(robustQ5.big)}뿐이었습니다. 다섯 구간이 단조롭게 줄어, 버팀 점수가 높을수록 순위가 덜 흔들리는 방향이 일관됩니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>버팀 점수 구간</th><th>브랜드 수</th><th>평균 순위 변동</th><th>3계단 이상 변동</th></tr>
        ${robustQuintiles.map(r => `<tr><th>${r.q === 0 ? '하위 20%' : r.q === 4 ? '상위 20%' : `중간 ${r.q + 1}/5`} (버팀 ${r.lo}~${r.hi})</th><td>${r.n}개</td><td>${r.move.toFixed(2)}계단</td><td>${pct(r.big)}</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">같은 측정 주의 버팀 점수와 지난주 대비 변동을 나란히 본 일관성 검증이라, 버팀 점수가 변동을 일으켰다는 인과나 다음 주 예측으로 읽으면 안 됩니다. 순위권 밖으로 떨어진 브랜드는 이번 주 데이터에 없어 변동 폭이 잘려 보이는 한계도 있습니다.</p>
    </div>
  </section>

  <section id="auc" aria-label="지표 판별력 AUC">
    <div class="sec-head">
      <h2>버팀 점수는 흔들린 브랜드를 동전 던지기보다 ${Math.round((aucRows[0].auc - 0.5) * 100)}%p 더 잘 가릅니다 (AUC ${aucRows[0].auc.toFixed(3)})</h2>
      <p>지난주 순위가 있는 브랜드 ${withPrev.length.toLocaleString('ko-KR')}개 중 3계단 이상 흔들린 브랜드 ${aucPos}개와 그렇지 않은 ${aucNeg.toLocaleString('ko-KR')}개를, 지표 하나로 얼마나 가를 수 있는지 AUC로 쟀습니다. AUC는 흔들린 브랜드와 안 흔들린 브랜드를 무작위로 한 쌍 뽑았을 때 지표가 흔들린 쪽을 더 위험하게 찍을 확률입니다(0.5면 동전 던지기, 1.0이면 완전 분리). 합성 점수인 버팀 점수가 <strong>${aucRows[0].auc.toFixed(3)}</strong>으로 가장 높고, 단일 지표 중에서는 ${esc(aucRows[1].label.split(' (')[0])} ${aucRows[1].auc.toFixed(3)}이 뒤를 잇습니다. 합의도 하나만으로는 ${aucRows.find(r => r.label.startsWith('합의도')).auc.toFixed(3)}이라, 영수증에서 합의도만 보고 판단하면 흔들릴 브랜드를 놓칩니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>지표 (흔들릴 방향)</th><th>AUC</th><th>동전 던지기(0.5) 대비</th></tr>
        ${aucRows.map(r => `<tr><th>${esc(r.label)}</th><td>${r.auc.toFixed(3)}</td><td>+${((r.auc - 0.5) * 100).toFixed(1)}%p</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">같은 측정 주의 지표로 지난주 대비 변동을 가른 사후 일관성 검사라, 다음 주 변동을 이 확률로 예측한다는 뜻은 아닙니다. 순위권 밖으로 떨어진 브랜드는 이번 주 데이터에 없어 가장 크게 흔들린 경우가 빠져 있고, 그래서 AUC는 실제보다 낮게 나올 수 있습니다. 그래도 버팀 점수가 단일 지표보다 낫다는 순서 자체는 합성 점수를 쓰는 근거가 됩니다.</p>
    </div>
  </section>


  <section id="consensus-calibration" aria-label="합의도 구간별 실제 순위 흔들림">
    <div class="sec-head">
      <h2>합의도 0은 평균 ${consCalibBands[0].move.toFixed(2)}계단, 80 이상은 ${consCalibBands.at(-1).move.toFixed(2)}계단 흔들렸습니다</h2>
      <p>합의도 숫자가 장식이 아닌지, 지난주 순위가 있는 브랜드 ${withPrev.length.toLocaleString('ko-KR')}개를 합의도 구간으로 나눠 실제 순위 변동을 나란히 놓았습니다. 합의도 0인 ${consCalibBands[0].items.length}개는 평균 <strong>${consCalibBands[0].move.toFixed(2)}계단</strong> 움직이고 ${Math.round(consCalibBands[0].big * 100)}%가 3계단 이상 흔들린 반면, 합의도 80 이상 ${consCalibBands.at(-1).items.length}개는 평균 <strong>${consCalibBands.at(-1).move.toFixed(2)}계단</strong>, 3계단 이상은 ${Math.round(consCalibBands.at(-1).big * 100)}%뿐입니다. 여섯 구간이 ${consCalibMonotone ? '예외 없이 단조롭게' : '대체로'} 줄어, 합의도가 높을수록 순위가 덜 흔들리는 눈금이 실제 변동과 맞습니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="합의도 구간별 흔들림 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>합의도 구간</th><th>브랜드</th><th>평균 순위 변동</th><th>3계단 이상 변동</th><th>순위 유지</th></tr>
      ${consCalibBands.map(b => `<tr><th>${b.label}</th><td>${b.items.length}개</td><td>${b.move.toFixed(2)}계단</td><td>${Math.round(b.big * 100)}%</td><td>${Math.round(b.stay * 100)}%</td></tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:12px">한 주 관찰이라 인과가 아니고, 순위권 밖으로 떨어진 브랜드는 이번 주 데이터에 없어 변동이 잘려 보입니다. 합의도 0 구간에는 한 곳의 침묵으로 0이 된 브랜드가 섞여 있어, 절사 합의도와 지지 AI 수를 함께 봐야 합니다. 그래도 영수증의 합의도를 "다음 측정에서도 남아 있을 추천인가"의 눈금으로 읽을 근거는 됩니다.</p>
  </section>


  <section id="loco" aria-label="카테고리를 하나씩 빼는 안정성 검사">
    <div class="sec-head">
      <h2>카테고리 하나를 빼도 흔들림 결론은 ${locoMin.ratio.toFixed(1)}~${locoMax.ratio.toFixed(1)}배로 유지됩니다</h2>
      <p>핵심 발견인 "한 AI만 미는 브랜드(${soloPrev.length}개)는 여섯 AI 합의 브랜드(${consPrev.length}개)보다 평균 ${locoBaseRatio.toFixed(1)}배 흔들린다"가 특정 카테고리 하나에 기댄 결론인지, 카테고리 ${DATA.categories.length}개를 하나씩 빼고 비율을 다시 쟀습니다. 가장 낮아지는 경우는 <a href="c/${esc(locoMin.cat.key)}/">${esc(locoMin.cat.name)}</a>을 뺐을 때 ${locoMin.ratio.toFixed(1)}배, 가장 높아지는 경우는 <a href="c/${esc(locoMax.cat.key)}/">${esc(locoMax.cat.name)}</a>을 뺐을 때 ${locoMax.ratio.toFixed(1)}배로, 어느 하나를 빼도 결론의 방향과 크기가 유지됩니다. 분야 단위로 빼도 ${locoRootMin.ratio.toFixed(1)}배(${esc(locoRootMin.rootName)} 제외)~${locoRootMax.ratio.toFixed(1)}배(${esc(locoRootMax.rootName)} 제외)입니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="카테고리·분야 제외 안정성 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>제외 범위</th><th>가장 낮은 비율</th><th>가장 높은 비율</th><th>전체 기준</th></tr>
      <tr><th>카테고리 1개 제외 (${locoRows.length}번)</th><td>${locoMin.ratio.toFixed(1)}배 (${esc(locoMin.cat.name)} 제외)</td><td>${locoMax.ratio.toFixed(1)}배 (${esc(locoMax.cat.name)} 제외)</td><td>${locoBaseRatio.toFixed(1)}배</td></tr>
      <tr><th>분야 1개 제외 (${locoRoots.length}번)</th><td>${locoRootMin.ratio.toFixed(1)}배 (${esc(locoRootMin.rootName)} 제외)</td><td>${locoRootMax.ratio.toFixed(1)}배 (${esc(locoRootMax.rootName)} 제외)</td><td>${locoBaseRatio.toFixed(1)}배</td></tr>
    </table></div>
    <p class="hint" style="margin-top:12px">한 AI만 미는 브랜드가 ${soloPrev.length}개로 표본이 작아 비율 자체는 출렁일 수 있습니다. 이 검사는 그 출렁임이 특정 카테고리·분야 하나의 이상값 때문은 아님을 보이는 것이며, 다음 주 측정에서도 같은 배수가 나온다는 보장은 아닙니다.</p>
  </section>


  <section id="design-strata" aria-label="질문 수 설계 층화 검증">
    <div class="sec-head">
      <h2>카테고리는 두 종류입니다 — 질문 ${designStrata[0].cats.length}곳은 8개 이하, ${designStrata[1].cats.length}곳은 24개 이상, 중간은 ${designMidCats}곳</h2>
      <p>질문 수가 적은 카테고리와 많은 카테고리는 측정 해상도 자체가 다릅니다. 질문 적은 쪽 브랜드는 평균 지지 AI가 <strong>${designStrata[0].support.toFixed(2)}곳</strong>인데 질문 많은 쪽은 <strong>${designStrata[1].support.toFixed(2)}곳</strong>이고, 합의도 0 비율은 ${Math.round(designStrata[0].cons0 * 100)}% 대 ${Math.round(designStrata[1].cons0 * 100)}%로 갈립니다. 전체 평균 합의도 하나로 분야를 비교하면 이 설계 차이가 브랜드 차이처럼 보입니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="설계 층화 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>설계 층</th><th>카테고리</th><th>브랜드</th><th>평균 합의도</th><th>합의도 0</th><th>평균 지지 AI</th><th>평균 언급률</th><th>독주 흔들림</th><th>합의 흔들림</th></tr>
      ${designStrata.map(g => `<tr><th>${g.label}</th><td>${g.cats.length}곳</td><td>${g.items.length}개</td><td>${g.cons.toFixed(1)}</td><td>${Math.round(g.cons0 * 100)}%</td><td>${g.support.toFixed(2)}곳</td><td>${pct(g.meanRate)}</td><td>${g.soloMove.toFixed(2)}계단 (${g.soloN}개)</td><td>${g.consMove.toFixed(2)}계단 (${g.consN}개)</td></tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:12px">그래도 핵심 결론은 두 층 모두에서 유지됩니다. 한 AI만 미는 브랜드의 평균 순위 변동은 질문 적은 층 ${designStrata[0].soloMove.toFixed(2)}계단·질문 많은 층 ${designStrata[1].soloMove.toFixed(2)}계단으로, 여섯 AI 합의 브랜드(${designStrata[0].consMove.toFixed(2)}·${designStrata[1].consMove.toFixed(2)}계단)보다 두 층 모두 큽니다. 다만 층별 독주 표본은 ${designStrata[0].soloN}개·${designStrata[1].soloN}개로 작고, 질문 수 구간 경계(8/24)는 이 데이터의 빈 구간을 보고 정한 것이라 다음 수집에서 중간 카테고리가 생기면 다시 나눠야 합니다.</p>
  </section>

  <section id="fingerprint" aria-label="AI 편향 지문">
    <div class="sec-head">
      <h2>AI 편향 지문</h2>
      <p>AI마다 미는 방식이 다릅니다. 다른 다섯 AI 평균과 얼마나 다르게 언급하는지(평균 괴리), 어느 분야에서 남들보다 더 밀고 덜 미는지, 혼자 미는 브랜드가 무엇인지를 지문으로 찍었습니다.</p>
    </div>
    <div class="model-cards">
${fingerprints.map(f => `<article class="solo fingerprint"><div class="name">${esc(f.model.name)}</div>
<div class="cat">${esc(f.model.provider)} · 평균 괴리 ${(f.div*100).toFixed(1)}%p</div>
<div class="verdict">남들보다 더 미는 분야: <strong>${esc(f.hot.rn)}</strong> (${f.hot.dev>=0?'+':''}${(f.hot.dev*100).toFixed(1)}%p)<br>
남들보다 덜 미는 분야: <strong>${esc(f.cold.rn)}</strong> (${(f.cold.dev*100).toFixed(1)}%p)<br>
${f.soloBrands.length ? `혼자 미는 브랜드: ${f.soloBrands.map(x=>`<a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}">${esc(x.row.name)}</a>`).join(', ')}` : '혼자 미는 브랜드 없음'}</div></article>`).join('\n')}
    </div>
  </section>



  <section id="corroboration" aria-label="AI별 교차 확인율">
    <div class="sec-head">
      <h2>어느 AI의 추천을 가장 의심해야 하나</h2>
      <p>각 AI가 언급률 10% 이상으로 민 브랜드 중, 다른 AI 3곳 이상도 지지한 비율입니다. 낮을수록 그 AI 혼자 미는 경우가 많다는 뜻입니다. 브랜드 검사에서 "어느 AI에서 봤는지"를 고르면 이 기준을 영수증에 같이 찍어줍니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>추천을 본 AI</th><th>10% 이상 언급한 브랜드</th><th>다른 AI 3곳 이상도 지지</th><th>교차 확인율</th></tr>
      ${[...conditional].sort((a,b)=>a.rate-b.rate).map(x=>`<tr><th>${esc(x.model.name)}</th><td>${x.n.toLocaleString('ko-KR')}개</td><td>${x.corroborated.toLocaleString('ko-KR')}개</td><td><strong>${Math.round(x.rate*100)}%</strong></td></tr>`).join('\n')}
    </table></div>
  </section>

  <section id="kingmaker" aria-label="AI별 독주·킹메이커 지수">
    <div class="sec-head">
      <h2>가장 세게 미는 AI와, 순위판을 가장 흔드는 AI는 다릅니다</h2>
      <p>AI마다 <strong>독주 강도</strong>(브랜드마다 나머지 다섯 AI 평균을 넘는 만큼만 모아 ${ALL.length.toLocaleString('ko-KR')}개로 평균한 %p)와, 그 AI를 패널에서 빼고 평균 언급률로 다시 줄 세웠을 때 바뀌는 카테고리 1위를 쟀습니다. 혼자 미는 브랜드는 ${esc(kingBySolo.model.name)}가 ${kingBySolo.soloPush}개로 가장 많고, 다른 AI는 다 외면하는데 혼자 지지하는 브랜드는 ${esc(kingBySole.model.name)}가 ${kingBySole.soleSupport}개로 가장 많습니다. 그런데 빼면 1위가 가장 많이 바뀌는 AI는 ${esc(kingByTop1.model.name)}(${DATA.categories.length}개 카테고리 중 ${kingByTop1.top1Changed}곳)입니다. 빼는 AI가 외면하던 브랜드가 상대적으로 올라오기 때문으로, 실제로 ${kingByTop1.top1Changed}곳 모두 새 1위의 ${esc(kingByTop1.model.name)} 언급률이 옛 1위보다 낮았습니다(${kingByTop1.newTopLower}/${kingByTop1.top1Changed}곳).</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>AI</th><th>혼자 미는 브랜드</th><th>단독 지지 브랜드</th><th>독주 강도</th><th>빼면 바뀌는 카테고리 1위</th><th>5위권 이탈</th><th>평균 순위 이동</th></tr>
        ${kingmaker.map(k=>`<tr><th>${esc(k.model.name)}</th><td>${k.soloPush}개</td><td>${k.soleSupport}개</td><td>${k.excess.toFixed(2)}%p</td><td>${k.top1Changed}곳</td><td>${k.top5Out}개</td><td>${k.avgShift.toFixed(2)}계단</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">재정렬은 공식 점수가 아니라 평균 언급률 기준 반사실입니다. 추천을 본 AI의 독주 강도가 높으면 그 추천이 그 AI 특유의 취향일 가능성을, 킹메이커 영향이 크면 그 AI를 빼는 것만으로 순위판이 달라진다는 점을 같이 보세요. 영수증의 AI 제외 시뮬레이터로 브랜드별로도 확인할 수 있습니다.</p>
    </div>
  </section>

  <section id="top-picks" aria-label="AI별 1위 픽 불일치">
    <div class="sec-head">
      <h2>여섯 AI에게 1위를 물으면, 같은 답은 ${pickUnanimous}곳뿐입니다</h2>
      <p>합의도가 브랜드 하나를 여섯 AI가 고르게 미는지 잰다면, 이번에는 카테고리마다 각 AI가 언급률로 가장 세게 미는 브랜드(그 AI의 <strong>1위 픽</strong>)를 뽑아 서로 비교했습니다. 여섯 AI의 1위 픽이 전부 같은 카테고리는 ${DATA.categories.length}개 중 <strong>${pickUnanimous}개(${Math.round(pickUnanimous / DATA.categories.length * 100)}%)</strong>뿐이고, 카테고리마다 서로 다른 1위 픽이 평균 ${pickDistinctAvg.toFixed(2)}개 나옵니다(1개 ${pickDistinctDist[0]}곳 · 2개 ${pickDistinctDist[1]}곳 · 3개 ${pickDistinctDist[2]}곳 · 4개 이상 ${pickDistinctDist[3] + pickDistinctDist[4] + pickDistinctDist[5]}곳). 가장 갈린 곳은 <a href="c/${esc(pickSplitExample.cat.key)}/">${esc(pickSplitExample.cat.name)}</a>으로, 여섯 AI가 ${pickSplitExample.distinct}개의 서로 다른 1위를 밀었습니다(${pickSplitExample.picks.map(p2 => `${esc(p2.model.name)} → ${esc(p2.pick.row.name)}`).join(' · ')}).</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>AI</th><th>1위 픽이 공식 1위와 일치</th><th>픽 브랜드 평균 합의도</th><th>언급률 동률 픽</th></tr>
        ${pickByModel.map(p2 => `<tr><th>${esc(p2.model.name)}</th><td>${p2.agreeOfficial}/${DATA.categories.length}곳</td><td>${p2.avgPickConsensus.toFixed(1)}</td><td>${p2.tiedPicks}곳</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">공식 1위와 가장 자주 같은 답을 내는 AI는 ${esc(pickBest.model.name)}(${pickBest.agreeOfficial}/${DATA.categories.length}곳), 가장 다른 답을 내는 AI는 ${esc(pickWorst.model.name)}(${pickWorst.agreeOfficial}/${DATA.categories.length}곳)입니다. 언급률이 동률이면 공식 순위가 앞선 브랜드를 픽으로 셌고, 동률 픽이 있던 카테고리 수도 표에 함께 적었습니다. "AI가 1위로 추천했다"는 말은 어느 AI에게 물었는지를 빼면 성립하지 않습니다.</p>
    </div>
  </section>


  <section id="single-trust" aria-label="한 AI만 믿을 때 그 AI 1위 픽의 공식 순위">
    <div class="sec-head">
      <h2>${esc(singleTrustWorst.model.name)}만 믿으면, 그 AI의 1위 픽이 공식 5위권 밖인 카테고리가 ${singleTrustWorst.outside5}/${DATA.categories.length}곳입니다</h2>
      <p>평소 쓰는 AI 하나만 보고 산다면 그 AI가 가장 세게 미는 브랜드를 고르게 됩니다. 카테고리마다 각 AI의 언급률 1위 픽을 뽑아 공식 순위와 대조하면, ${esc(singleTrustBest.model.name)}의 픽은 5위권 밖이 ${singleTrustBest.outside5}곳뿐이지만 ${esc(singleTrustWorst.model.name)}의 픽은 <strong>${singleTrustWorst.outside5}곳</strong>에서 공식 5위권 밖이고 평균 공식 순위는 ${singleTrustWorst.meanRank.toFixed(1)}위입니다. 어느 AI를 쓰느냐가 후보 자체를 바꾸므로, 사기 전에 다른 가족 AI로 한 번 더 확인하는 것이 이 표의 결론입니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>믿는 AI</th><th>그 AI 1위 픽의 평균 공식 순위</th><th>중앙값</th><th>공식 5위권 밖 픽</th><th>픽 평균 합의도</th><th>픽 평균 지지</th></tr>
        ${singleTrustRows.map(r => `<tr><th>${esc(r.model.name)}</th><td>${r.meanRank.toFixed(1)}위</td><td>${r.medianRank}위</td><td>${r.outside5}/${DATA.categories.length}곳</td><td>${r.cons.toFixed(1)}</td><td>${r.sup.toFixed(2)}/6</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">공식 순위가 정답이라는 뜻은 아닙니다. 공식 순위는 점수 순위이고, 이 표는 "한 AI의 1위 픽이 나머지 AI들과 얼마나 어긋나는지"를 공식 순위를 자로 써서 잰 것입니다. 픽 평균 합의도와 지지를 함께 보세요.</p>
    </div>
  </section>


  <section id="regret" aria-label="한 AI만 보고 골랐을 때 후회 지수">
    <div class="sec-head">
      <h2>AI 하나의 1위 픽만 보고 사면 버팀 점수를 평균 ${regretAll.mean.toFixed(1)}점 놓칩니다</h2>
      <p>카테고리마다 버팀 점수가 가장 높은 브랜드를 기준으로, 평소 쓰는 AI 하나의 1위 픽(그 AI 언급률 최고)만 보고 골랐을 때의 차이를 "후회 지수"로 쟀습니다. AI 6곳 × 카테고리 ${DATA.categories.length}곳 = ${regretAll.total}번 중 픽이 버팀 최고와 같은 경우는 <strong>${regretAll.same}번(${Math.round(regretAll.same / regretAll.total * 100)}%)</strong>뿐이고, 평균 후회는 <strong>${regretAll.mean.toFixed(1)}점</strong>, 20점 이상 놓치는 경우가 ${regretAll.big}번입니다. 가장 후회가 큰 AI는 ${esc(regretWorst.model.name)}(평균 ${regretWorst.mean.toFixed(1)}점), 가장 작은 AI는 ${esc(regretBest.model.name)}(${regretBest.mean.toFixed(1)}점)입니다. 공식 1위만 보고 골라도 평균 후회는 ${rank1Regret.toFixed(1)}점이라, 순위표 맨 위와 가장 버티는 후보는 다릅니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="AI별 후회 지수 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>이 AI만 보고 고르면</th><th>평균 후회 (버팀 점수 차)</th><th>중앙값</th><th>버팀 최고와 일치</th><th>20점 이상 놓침</th><th>평균 합의도 차</th></tr>
      ${regretRows.map(r => `<tr><th>${esc(r.model.name)}</th><td>${r.mean.toFixed(1)}점</td><td>${r.median}점</td><td>${r.same}/${DATA.categories.length}곳</td><td>${r.big}곳</td><td>${r.consGap.toFixed(1)}</td></tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:12px">버팀 점수는 이 작품의 합성 점수라 후회 지수도 그 기준 안의 값입니다. 품질·가격 후회가 아니라 "고르게 미는 후보를 놓치는 정도"로 읽어 주세요. 영수증의 더 버티는 대안 3개가 이 후회를 줄이는 장치입니다.</p>
  </section>

  <section id="top5-overlap" aria-label="AI 쌍별 TOP5 겹침">
    <div class="sec-head">
      <h2>다른 AI에게 물으면, 후보 다섯 중 평균 ${(5 - top5Overall).toFixed(1)}개가 바뀝니다</h2>
      <p>1위 픽이 "같은 답 하나"를 봤다면, 이번에는 후보 목록 전체를 봤습니다. 카테고리마다 AI별 언급률 상위 5개 브랜드 집합을 뽑아 두 AI 사이 겹치는 개수를 ${DATA.categories.length}개 카테고리에서 평균냈습니다. 열다섯 쌍 전체 평균은 <strong>다섯 중 ${top5Overall.toFixed(2)}개 겹침</strong>이라, 어느 AI에게 묻느냐에 따라 후보의 약 ${Math.round((5 - top5Overall) / 5 * 100)}%가 갈립니다. 가장 닮은 쌍은 ${esc(top5BestPair.a.name)}–${esc(top5BestPair.b.name)}(${top5BestPair.avgOverlap.toFixed(2)}개), 가장 다른 쌍은 ${esc(top5WorstPair.a.name)}–${esc(top5WorstPair.b.name)}(${top5WorstPair.avgOverlap.toFixed(2)}개)입니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>AI 쌍</th><th>같은 가족</th><th>평균 겹침(5개 중)</th><th>다섯 전부 일치한 카테고리</th></tr>
        ${[...top5Pairs].sort((a, b) => b.avgOverlap - a.avgOverlap).map(x => `<tr><th>${esc(x.a.name)} – ${esc(x.b.name)}</th><td>${x.family ? '예' : '아니오'}</td><td>${x.avgOverlap.toFixed(2)}개</td><td>${x.identical}곳</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">같은 제공자 가족 쌍(Google·Naver 각 한 쌍)의 평균 겹침은 ${top5Family.toFixed(2)}개로, 다른 가족 쌍 평균 ${top5NonFamily.toFixed(2)}개보다 높습니다. 가족이 같으면 후보 목록까지 닮는다는 뜻이라, 교차 확인은 같은 가족의 다른 화면이 아니라 다른 가족 AI로 해야 독립적인 확인이 됩니다. 언급률 동률이면 공식 순위가 앞선 브랜드를 상위 5개에 넣었습니다.</p>
    </div>
  </section>



  <section id="list-length" aria-label="AI 답변 목록 길이">
    <div class="sec-head">
      <h2>길게 나열하는 AI와, 짧게 추리는 AI가 다릅니다</h2>
      <p>카테고리마다 상위 20개 브랜드의 언급 합을 그 AI의 답변 수로 나누면, 답변 한 개에 상위 브랜드가 평균 몇 개 등장하는지 나옵니다. 가장 길게 나열하는 AI는 <strong>${esc(listLenLong.model.name)}(답변당 ${listLenLong.mean.toFixed(2)}개)</strong>, 가장 짧게 추리는 AI는 <strong>${esc(listLenShort.model.name)}(${listLenShort.mean.toFixed(2)}개)</strong>로 약 ${listLenRatio.toFixed(2)}배 차이입니다. 같은 질문을 던져도 어느 AI는 후보를 길게 늘어놓고, 어느 AI는 짧은 목록으로 추립니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>AI</th><th>답변당 상위 브랜드 수(카테고리 평균)</th><th>카테고리 중앙값</th></tr>
        ${listLenRows.map(x => `<tr><th>${esc(x.model.name)}</th><td>${x.mean.toFixed(2)}개</td><td>${x.median.toFixed(2)}개</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">상위 20개 브랜드만 수집돼 실제 답변의 목록 길이보다는 작은 하한값입니다. 그래도 같은 카테고리·같은 브랜드 풀에서 잰 값이라 AI끼리의 상대 비교는 유효합니다. 목록이 긴 AI에서 본 추천은 그만큼 덜 골라낸 추천일 수 있으니, 짧게 추리는 AI에서도 같은 이름이 나오는지 교차 확인하세요. 카테고리마다 질문 수가 달라 카테고리 평균으로 계산했습니다.</p>
    </div>
  </section>

  <section id="weight-paradox" aria-label="패널 가중치 역설">
    <div class="sec-head">
      <h2>가장 무거운 AI가, 가장 차갑게 밉니다</h2>
      <p>GenRank.com 패널 가중치(models API)는 AI마다 다른 무게를 줍니다. 가장 무거운 AI는 ${esc(weightHeaviest.model.name)}(가중치 ${weightHeaviest.model.weight})인데, 브랜드 ${ALL.length.toLocaleString('ko-KR')}개에서 이 AI의 언급률이 단독 최저인 경우가 <strong>${weightHeaviest.soleMin}개</strong>로 여섯 AI 중 ${weightColdest === weightHeaviest ? '가장 많고' : `${esc(weightColdest.model.name)}(${weightColdest.soleMin}개) 다음으로 많고`}, 단독 최고인 경우는 ${weightHeaviest.soleMax}개뿐입니다. 반대로 가장 자주 단독 최고로 미는 AI는 ${esc(weightWarmest.model.name)}(${weightWarmest.soleMax}개, 가중치 ${weightWarmest.model.weight})입니다. 즉 순위판에서 가장 큰 목소리를 가진 AI가, 정작 브랜드를 가장 덜 미는 AI입니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>AI</th><th>패널 가중치</th><th>평균 언급률</th><th>단독 최고인 브랜드</th><th>단독 최저인 브랜드</th></tr>
        ${weightRows.map(w => `<tr><th>${esc(w.model.name)}</th><td>${w.model.weight}</td><td>${(w.meanRate * 100).toFixed(1)}%</td><td>${w.soleMax}개</td><td>${w.soleMin}개</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">가중 언급률로 카테고리를 다시 줄 세우면 단순 평균 언급률 기준과 1위가 ${weightedTopVsMean}곳, 공식 1위와는 ${weightedTopVsOfficial}/${DATA.categories.length}곳 갈리고, 브랜드별 순위는 평균 ${weightedMeanGap.toFixed(2)}계단 움직입니다(5계단 이상 ${weightedGap5}개). 가중·단순 언급률의 평균 차이는 ${(weightedAbsDiff * 100).toFixed(2)}%p로 작아 보여도, 그 차이가 1위를 바꾸는 카테고리가 그만큼 있다는 뜻입니다. 영수증의 패널 가중 언급률이 단순 평균보다 낮으면, 무거운 AI들이 그 브랜드를 차갑게 본다는 신호로 읽으세요. 단독 최고·최저는 언급률 동률인 브랜드를 뺀 수입니다.</p>
    </div>
  </section>

  <section id="families" aria-label="독립 목소리 검사">
    <div class="sec-head">
      <h2>여섯 AI 합의, 사실은 네 가족의 합의일 수 있습니다</h2>
      <p>패널 여섯 화면의 제공자는 ${familyNamesAll.join('·')} 네 곳뿐입니다. Google은 Gemini와 AI 개요, Naver는 AI 브리핑과 AI탭으로 각각 두 화면을 차지하고, 실제로 같은 가족끼리의 언급률 상관이 가장 높습니다(Gemini–Google AI 개요 ${corr(series[3], series[4]).toFixed(2)}, Naver AI 브리핑–Naver AI Tab ${corr(series[1], series[5]).toFixed(2)}). 그래서 이 계기판은 같은 가족을 평균으로 접은 <strong>가족 합의도</strong>(전체 평균 ${avgFamilyConsensus})와 <strong>가족 지지</strong>를 영수증에 따로 찍습니다. 가족 지지가 4/4인 브랜드는 ${famSupportDist[4].toLocaleString('ko-KR')}개, 1곳 이하인 브랜드는 ${(famSupportDist[0] + famSupportDist[1]).toLocaleString('ko-KR')}개입니다.</p>
      <p>또 언급 비중의 허핀달 역수인 <strong>실효 AI 수</strong>는 "여섯 곳이라지만 실제로는 몇 곳만큼의 목소리인가"를 보여줍니다. 중앙값은 ${effMedian.toFixed(1)}곳이고, ${effUnder3}개 브랜드는 3곳도 안 되는 목소리에 기대고 있습니다. 합의 숫자만 보지 말고 독립된 목소리가 몇 개인지 같이 보세요.</p>
    </div>
  </section>


  <section id="family-gap" aria-label="같은 가족 AI끼리의 갈림">
    <div class="sec-head">
      <h2>같은 회사 화면끼리도, 브랜드마다는 갈립니다</h2>
      <p>같은 제공자 가족 쌍의 브랜드별 언급률 차이는 평균 <strong>${(familyGapMean * 100).toFixed(1)}%p</strong>로 다른 가족 쌍 평균 ${(nonFamilyGapMean * 100).toFixed(1)}%p보다 작지만, 차이가 30%p 이상 벌어지는 경우가 두 가족 쌍을 합쳐 <strong>${familyOver30}건</strong> 있습니다. 가족 평균으로 접은 가족 합의도만 보면 이 갈림이 숨습니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>같은 가족 쌍</th><th>평균 언급률 차이</th><th>중앙값</th><th>30%p 이상 갈린 브랜드</th><th>50%p 이상</th></tr>
        ${familyGapRows.map(r => `<tr><th>${esc(r.a.name)} – ${esc(r.b.name)}</th><td>${(r.mean * 100).toFixed(1)}%p</td><td>${(r.median * 100).toFixed(1)}%p</td><td>${r.over30}개</td><td>${r.over50}개</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">같은 가족의 다른 화면으로 교차 확인하면 평균적으로는 닮은 답이 오지만, 특정 브랜드에서는 정반대일 수 있습니다. 영수증의 AI별 언급률 막대에서 가족 안 두 화면이 갈리는지 직접 확인하고, 독립적인 확인은 다른 가족 AI로 하세요.</p>
    </div>
  </section>


  <section id="strong-rec" aria-label="강한 추천의 희소성">
    <div class="sec-head">
      <h2>답변 절반 이상에서 언급되는 브랜드는 ${strongAny}개뿐입니다</h2>
      <p>브랜드 ${ALL.length.toLocaleString()}개 중 어느 한 AI에서라도 언급률 50% 이상인 브랜드는 <strong>${strongAny}개(${Math.round(strongAny / ALL.length * 100)}%)</strong>, 여섯 AI 모두 50% 이상인 브랜드는 <strong>${strongAll.length}개</strong>뿐입니다. 카테고리 1위 ${DATA.categories.length}개 중에서도 한 AI 이상이 절반 넘게 언급하는 경우는 ${strongTop1}개라, "AI가 1위로 추천했다"는 보통 소수 답변에 등장했다는 뜻에 가깝습니다. 영수증의 언급률 자체를 먼저 보세요.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>AI</th><th>언급률 50% 이상 브랜드</th></tr>
        ${strongRows.map(r => `<tr><th>${esc(r.model.name)}</th><td>${r.n}개</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">여섯 AI 모두 50% 이상인 브랜드: ${strongAll.map(x => `${esc(x.row.name)}(${esc(x.cat.name)})`).join(' · ')}.</p>
    </div>
  </section>

${chapterDivider('chapter-rank')}

  <section id="rank-illusion" aria-label="1위 착시 분석">
    <div class="sec-head">
      <h2>1위라고 여섯 AI가 합의한 건 아닙니다</h2>
      <p>카테고리 1위 ${rankBands[0].n}개 중 지지 AI가 5곳에 못 미치는 브랜드가 ${rank1Weak.length}개입니다${rank1Weak.length ? ` (예: ${rank1Weak.slice(0,3).map(x=>`${esc(x.row.name)} — ${esc(x.cat.name)} 1위, 지지 ${x.m.support}/6`).join('; ')})` : ''}. 순위는 공식 점수, 합의는 AI들 사이의 고름이라 서로 다른 질문에 답합니다. "AI가 1위로 추천했다"와 "여섯 AI가 다 민다"를 같은 말로 듣지 마세요.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>순위 구간</th><th>브랜드</th><th>평균 합의도</th><th>지지 5곳 이상 비율</th><th>평균 실효 AI 수</th></tr>
        ${rankBands.map(b=>`<tr><th>${b.label}</th><td>${b.n}개</td><td>${b.cons.toFixed(0)}</td><td>${Math.round(b.sup5*100)}%</td><td>${b.eff.toFixed(1)}곳</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">영수증에는 순위와 별도로 합의도의 전체 백분위와 카테고리 안 버팀 점수 백분위를 함께 찍습니다.</p>
    </div>
  </section>


  <section id="spearman" aria-label="공식 순위와 지표의 스피어만 상관">
    <div class="sec-head">
      <h2>공식 순위는 언급량의 순위입니다 (스피어만 ${spearmanRows[0].mean.toFixed(2)}), 합의의 순위가 아닙니다 (${spearmanRows[3].mean.toFixed(2)})</h2>
      <p>카테고리 안에서 공식 순위와 각 지표의 순위 상관(스피어만, -1이면 순위가 오를수록 지표가 완벽히 함께 오름)을 재서 카테고리 ${DATA.categories.length}개 평균을 냈습니다. 평균 언급률은 <strong>${spearmanRows[0].mean.toFixed(2)}</strong>로 순위와 거의 한 몸이지만, 합의도는 <strong>${spearmanRows[3].mean.toFixed(2)}</strong>에 그치고 카테고리 ${spearmanRows[3].posCats}곳에서는 오히려 순위가 높을수록 합의도가 낮은 방향입니다. 같은 카테고리 두 브랜드를 무작위로 뽑으면 위 순위의 합의도가 아래 순위보다 낮은 쌍이 <strong>${consInvPairs.toLocaleString('ko-KR')}/${consAllPairs.toLocaleString('ko-KR')}쌍(${Math.round(consInvPairs / consAllPairs * 100)}%)</strong>이고, 합의도 동점 쌍 ${consTiePairs.toLocaleString('ko-KR')}쌍을 빼면 ${Math.round(consInvPairs / (consAllPairs - consTiePairs) * 100)}%입니다. 순위표에서 위에 있다는 것만으로 여섯 AI가 더 고르게 민다고 읽으면 네 쌍 중 한 쌍꼴로 틀립니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>공식 순위와의 스피어만 상관</th><th>카테고리 평균</th><th>중앙값</th><th>기대 방향 카테고리</th><th>반대 방향 카테고리</th></tr>
        ${spearmanRows.map(r => `<tr><th>${esc(r.label)}</th><td>${r.mean.toFixed(2)}</td><td>${r.median.toFixed(2)}</td><td>${r.negCats}/${DATA.categories.length}곳</td><td>${r.posCats}곳</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">상관은 카테고리 안 순위 기준이라 분야 간 규모 차이는 섞이지 않습니다. 지지 AI 수처럼 동점이 많은 지표는 상관이 눌려 나올 수 있고, 합의도는 반올림한 화면 값 기준입니다. 순위가 나쁘다는 뜻이 아니라, 순위가 답하는 질문(얼마나 자주 언급되나)과 합의도가 답하는 질문(얼마나 고르게 미나)이 다르다는 뜻입니다.</p>
    </div>
  </section>

  <section id="rerank" aria-label="합의 보정 재순위">
    <div class="sec-head">
      <h2>합의로 다시 줄 세우면, 1위가 ${rerankTop1Changed}곳에서 바뀝니다</h2>
      <p>공식 순위는 언급 횟수가 아니라 공식 점수 순서입니다(<a href="#score-audit">점수 감사</a>). 평균 언급률에 버팀 점수(합의도·지지·편향·무너짐)를 곱한 <strong>합의 보정 점수</strong>로 카테고리마다 다시 줄 세우면, 카테고리 ${DATA.categories.length}개 중 <strong>${rerankTop1Changed}개(${Math.round(rerankTop1Changed / DATA.categories.length * 100)}%)에서 1위가 바뀝니다</strong>. 전체 ${ALL.length.toLocaleString('ko-KR')}개 브랜드 중 ${rerankGap5}개는 공식 순위와 보정 순위가 5계단 이상 벌어지고, 평균 이동 폭은 ${rerankMeanGap.toFixed(1)}계단입니다. 순위표 맨 위 이름이 "여섯 AI가 가장 고르게 미는 이름"은 아니라는 뜻입니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>구분</th><th>브랜드 (카테고리)</th><th>공식 순위</th><th>합의 보정 순위</th><th>합의도·지지</th></tr>
        ${rerankDemoted.map(x=>`<tr><th>보정하면 밀림</th><td><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}">${esc(x.row.name)}</a> (${esc(x.cat.name)})</td><td>${x.row.rank}위</td><td>${x.adjRank}위</td><td>${x.m.consensus} · ${x.m.support}/6</td></tr>`).join('\n')}
        ${rerankPromoted.map(x=>`<tr><th>보정하면 오름</th><td><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}">${esc(x.row.name)}</a> (${esc(x.cat.name)})</td><td>${x.row.rank}위</td><td>${x.adjRank}위</td><td>${x.m.consensus} · ${x.m.support}/6</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">영수증에도 공식 순위와 합의 보정 순위를 나란히 찍습니다. 둘이 크게 벌어지면, 그 추천은 언급량으로 올라온 것인지 고른 합의로 올라온 것인지 구분해서 보세요. 보정 순위는 품질 순위가 아니라 합의까지 반영한 참고 순위입니다.</p>
    </div>
  </section>



  <section id="hidden-consensus" aria-label="숨은 합의 후보">
    <div class="sec-head">
      <h2>순위 아래에 숨은 합의 후보 ${hiddenConsensus.length}개</h2>
      <p>공식 순위 11위 아래인데 합의도가 80 이상인 브랜드가 <strong>${hiddenConsensus.length}개</strong> 있습니다(평균 공식 순위 ${hiddenAvgRank.toFixed(1)}위, 평균 합의도 ${hiddenAvgCons.toFixed(1)}, 그중 지지 6/6인 브랜드 ${hiddenSupport6}개). 순위표 맨 위만 보면 놓치는 이름이지만, 여섯 AI가 고르게 미는 쪽이라 후보에 올려볼 가치가 있습니다. 반대로 공식 3위 안에 들었는데 합의도가 30 미만인 브랜드도 ${topLowConsensus.length}개라, 순위가 높다고 합의가 높은 것은 아닙니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>브랜드</th><th>카테고리</th><th>공식 순위</th><th>합의도</th><th>지지</th><th>평균 언급률</th></tr>
        ${hiddenConsensus.slice(0, 10).map(x => `<tr><th><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}#checker">${esc(x.row.name)}</a></th><td><a href="c/${esc(x.cat.key)}/">${esc(x.cat.name)}</a></td><td>${x.row.rank}위</td><td>${x.m.consensus}</td><td>${x.m.support}/6</td><td>${pct(x.m.mean)}</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">합의도가 높아도 평균 언급률이 낮으면 "고르게, 그러나 드물게" 미는 브랜드일 수 있어 평균 언급률을 함께 찍었습니다. 후보를 눌러 영수증의 두 축(언급 수준·합의 수준)과 행동 가이드를 확인하세요. 합의는 품질이 아니므로 가격·후기는 따로 봐야 합니다.</p>
    </div>
  </section>

  <section id="pareto" aria-label="평균 언급량과 합의도의 파레토 경계">
    <div class="sec-head">
      <h2>순위표 20개 중, 더 자주·더 고르게 미는 대안이 없는 후보는 카테고리당 중앙값 ${paretoMedian}개입니다</h2>
      <p>평균 언급량(얼마나 자주 추천되나)과 합의도(얼마나 고르게 미나)를 동시에 이기는 다른 브랜드가 없는 후보를 카테고리마다 남기면 전체 ${ALL.length.toLocaleString('ko-KR')}개 중 <strong>${paretoAll.length}개</strong>만 남고, 나머지 ${ALL.length - paretoAll.length}개는 두 축 모두에서 앞선 대안이 같은 카테고리에 있습니다. 공식 1위 ${DATA.categories.length}개 중 ${paretoRank1}개는 이 경계 위에 있지만, 경계 후보 중 <strong>${paretoBelow5.length}개는 공식 6위 아래</strong>에 있어 순위표 위쪽만 보면 놓치는 후보입니다. 경계가 가장 넓은 ${esc(paretoWidest.cat.name)} 카테고리는 후보가 ${paretoWidest.front.length}개로, 언급량을 택할지 합의를 택할지가 실제로 갈립니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>${esc(paretoWidest.cat.name)} 경계 후보</th><th>공식 순위</th><th>평균 언급률</th><th>합의도</th><th>지지 AI</th></tr>
        ${paretoWidest.front.map(x => `<tr><th><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}#checker">${esc(x.row.name)}</a></th><td>${x.row.rank}위</td><td>${pct(x.m.mean)}</td><td>${x.m.consensus}</td><td>${x.m.support}/6</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">경계 밖이라고 나쁜 브랜드는 아닙니다. 가격·용도처럼 AI 언급에 없는 조건이 순위를 뒤집을 수 있고, 합의도는 반올림한 화면 값 기준이라 경계 근처 후보는 동률로 봐야 합니다. 후보를 좁힌 뒤에는 영수증의 지지 AI·무너짐 지수와 결제 전 체크리스트로 정하세요.</p>
    </div>
  </section>

  <section id="tie" aria-label="순위의 해상도">
    <div class="sec-head">
      <h2>1위와 2위, 대부분은 통계적 동률입니다</h2>
      <p>순위는 한 칸 차이로 보이지만 언급률로 재면 이웃 순위 ${tiePairs.length.toLocaleString('ko-KR')}쌍 중 <strong>${tiePairCount.toLocaleString('ko-KR')}쌍(${Math.round(tiePairCount / tiePairs.length * 100)}%)은 측정 오차 안에서 구분되지 않습니다</strong>(통합 언급률 차이의 z값 1.96 미만). 1위와 2위도 카테고리 ${DATA.categories.length}개 중 ${tie12}개(${Math.round(tie12 / DATA.categories.length * 100)}%)가 동률이고, ${exact12}개 카테고리는 언급 횟수가 완전히 같은데도 순위가 갈렸습니다. 카테고리마다 1위와 동률인 브랜드가 중앙값 ${tieFirstMedian}개씩 있습니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>순위 경계</th><th>이웃 쌍</th><th>통계적 동률 비율</th></tr>
        ${tieBands.map(b=>`<tr><th>${b.label}</th><td>${b.n}쌍</td><td>${Math.round(b.tied / b.n * 100)}%</td></tr>`).join('\n')}
      </table></div>
      <p>공식 점수 자체의 간격도 좁습니다. 이웃 순위의 상대 점수차 중앙값은 ${(scoreGapMedian * 100).toFixed(1)}%이고, <strong>${scorePairs.length.toLocaleString('ko-KR')}쌍 중 ${scoreGapUnder5}쌍(${Math.round(scoreGapUnder5 / scorePairs.length * 100)}%)은 5% 미만, ${scoreGapUnder1}쌍은 1% 미만</strong> 차이로 순위가 갈렸습니다. 언급률로 봐도 동률이고 점수로 봐도 소수점 차이인 이웃이 대부분이라, 순위 한 칸을 실력 차이로 읽으면 안 됩니다.</p>
      <p class="hint" style="margin-top:12px">"AI가 1위로 추천했다"는 말은 "동률 그룹 중 앞에 적혔다"로 읽는 게 정확합니다. 영수증에는 이 브랜드와 통계적으로 구분되지 않는 동률 그룹을 함께 찍으니, 1위만 보지 말고 동률 그룹 전체를 후보로 놓고 비교하세요. 순위는 GenRank 점수 기준이라 이 판정은 언급률 기준이며, 시행 간 독립을 가정해 실제 오차는 더 큽니다. 즉 동률 비율은 하한입니다.</p>
    </div>
  </section>


  <section id="top1-gap" aria-label="1위 점수 간격과 수성">
    <div class="sec-head">
      <h2>1위 점수 간격이 20% 이상이면 전부 지난주 1위였습니다 — ${top1GapWide.filter(x => x.kept).length}/${top1GapWide.length}곳</h2>
      <p>공식 1위와 2위의 상대 점수차((1위 점수−2위 점수)÷1위 점수)를 네 구간으로 나누면, 간격이 가장 좁은 구간에서는 현재 1위 중 지난주에도 1위였던 곳이 <strong>${top1GapQuartiles[0].kept}/${top1GapQuartiles[0].n}곳</strong>뿐인데 가장 넓은 구간에서는 <strong>${top1GapQuartiles[3].kept}/${top1GapQuartiles[3].n}곳</strong> 전부입니다. 간격 5% 미만인 ${top1GapNarrow.length}곳에서는 ${top1GapNarrow.filter(x => x.kept).length}곳만 수성했습니다. 점수 간격은 "이번 주 1위가 얼마나 굳었는가"의 눈금으로 읽을 수 있습니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="1위 점수 간격 구간 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>1·2위 상대 점수차 구간</th><th>카테고리</th><th>현재 1위가 지난주 1위</th><th>현재 1위 평균 합의도</th></tr>
      ${top1GapQuartiles.map(g => `<tr><th>${g.label}</th><td>${g.n}곳</td><td>${g.kept}/${g.n}곳</td><td>${g.cons.toFixed(1)}</td></tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:12px">한계: 현재 1위를 기준으로 세므로, 지난주 1위가 이번 주에 떨어진 카테고리는 "수성 실패"가 아니라 새 1위의 간격 구간에 들어갑니다. 즉 이 표는 수성 확률이 아니라 "간격이 넓은 1위는 대개 오래된 1위"라는 관찰입니다. 점수 자체의 공식은 수집 데이터에 없어 간격의 원인(언급량인지 AI 구성인지)은 단정하지 않습니다.</p>
  </section>

  <section id="score-audit" aria-label="공식 점수 감사">
    <div class="sec-head">
      <h2>1위는 가장 많이 언급된 브랜드가 아닙니다 — 공식 점수 감사</h2>
      <p>공식 순위는 rankings API의 점수(score) 내림차순과 이웃 순위 ${scorePairs.length.toLocaleString('ko-KR')}쌍 전부 일치합니다(어긋난 쌍 ${scoreOrderViolations}쌍). 그런데 <strong>위 순위가 아래 순위보다 총 언급 횟수가 적은 쌍이 ${mentionInversions.length}쌍(${Math.round(mentionInversions.length / scorePairs.length * 100)}%)</strong>이고, 언급 횟수가 같은 쌍도 ${mentionEqualPairs}쌍입니다. 이런 역전은 카테고리 ${DATA.categories.length}개 중 ${inversionCats}개 전부에서 최소 한 번 일어납니다. 언급 횟수만으로 다시 줄 세운 순위(동률은 같은 순위)와 공식 순위는 평균 ${mentionRankMeanDiff.toFixed(2)}계단 벌어지고, ${mentionRankGap5}개 브랜드는 5계단 이상 차이 나며, 정확히 일치하는 브랜드는 전체 ${ALL.length.toLocaleString('ko-KR')}개 중 ${mentionRankExact}개뿐입니다. <strong>언급 횟수가 가장 많은 브랜드가 1위가 아닌 카테고리도 ${top1NotMentionMax.length}개</strong>입니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>카테고리</th><th>공식 1위 (총 언급 · 점수)</th><th>언급 최다 브랜드 (순위 · 총 언급 · 점수)</th></tr>
        ${top1NotMentionMax.slice(0, 4).map(x=>`<tr><th>${esc(x.cat.name)}</th><td><a href="?brand=${encodeURIComponent(x.top1.row.name)}&cat=${encodeURIComponent(x.cat.key)}">${esc(x.top1.row.name)}</a> (${x.top1.m.totalM}회 · ${x.top1.row.score.toFixed(1)}점)</td><td><a href="?brand=${encodeURIComponent(x.mentionMax.row.name)}&cat=${encodeURIComponent(x.cat.key)}">${esc(x.mentionMax.row.name)}</a> (${x.mentionMax.row.rank}위 · ${x.mentionMax.m.totalM}회 · ${x.mentionMax.row.score.toFixed(1)}점)</td></tr>`).join('\n')}
      </table></div>
      <p style="margin-top:14px">이유는 <strong>언급 1회당 점수</strong>(점수 ÷ 총 언급 횟수)가 브랜드마다 다르기 때문입니다. 총 언급 8회 이상인 브랜드 ${spmItems.length.toLocaleString('ko-KR')}개의 중앙값은 ${spmMedian.toFixed(2)}점이지만, 같은 카테고리 안에서도 최대·최소 비율의 중앙값이 ${spmRatioMedian.toFixed(2)}배이고 카테고리 ${DATA.categories.length}개 중 ${spmRatio15Cats}개는 1.5배 이상 벌어집니다. 카테고리 평균을 걷어낸 뒤에도 언급 1회당 점수는 가중치 큰 AI의 언급 비중과 상관 ${spmWeightedCorr.toFixed(2)}로 함께 움직입니다. 즉 몇 번 언급됐는지만이 아니라 <strong>어느 AI가 밀었는지</strong>가 순위를 바꿉니다.</p>
      <p>그래서 점수를 AI별 언급 횟수 여섯 개로 선형 회귀해 <strong>점수 역산</strong>을 했습니다(절편 없음, 브랜드 ${scoreOls.n.toLocaleString('ko-KR')}개, 결정계수 R² ${scoreOls.r2.toFixed(3)}, 중앙값 상대오차 ${(scoreOls.medianRelErr * 100).toFixed(1)}%). 언급 1회의 추정 점수는 ${esc(MODELS[coefMaxIdx].name)} ${scoreOls.coef[coefMaxIdx].toFixed(2)}점으로 가장 높고 ${esc(MODELS[coefMinIdx].name)} ${scoreOls.coef[coefMinIdx].toFixed(2)}점으로 가장 낮아 ${(scoreOls.coef[coefMaxIdx] / scoreOls.coef[coefMinIdx]).toFixed(2)}배 차이입니다. 패널 가중치로 나눈 값은 높은 네 AI가 ${coefPerWeightSorted[2].toFixed(1)}~${coefPerWeightSorted[5].toFixed(1)}로 비슷하지만 ${esc(MODELS[perWeightOrder[0]].name)} ${coefPerWeight[perWeightOrder[0]].toFixed(1)}, ${esc(MODELS[perWeightOrder[1]].name)} ${coefPerWeight[perWeightOrder[1]].toFixed(1)}로 낮아, 가중치만으로는 설명되지 않습니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>AI</th><th>패널 가중치</th><th>언급 1회 추정 점수</th><th>가중치로 나눈 값</th></tr>
        ${MODELS.map((model, i)=>`<tr><th>${esc(model.name)}</th><td>${model.weight}</td><td>${scoreOls.coef[i].toFixed(2)}점</td><td>${coefPerWeight[i].toFixed(1)}</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">회귀는 근사입니다. 실제 점수 공식은 수집한 데이터에 없고, 답변 안에서 브랜드가 등장한 순서처럼 data.json에 없는 요소가 남은 오차를 설명할 수 있어 계수를 공식으로 단정하지 않습니다. 총 언급 20회 이상 브랜드 ${scoreOls20.n.toLocaleString('ko-KR')}개만으로 다시 역산해도 R² ${scoreOls20.r2.toFixed(3)}, 최고·최저 AI의 언급 1회 추정 점수 비율은 ${(Math.max(...scoreOls20.coef) / Math.min(...scoreOls20.coef)).toFixed(2)}배로 결론이 유지됐습니다. "AI가 1위로 추천했다"는 말은 언급량 1위도 합의 1위도 아닌 점수 1위라는 뜻이니, 영수증의 총 언급 횟수와 합의도를 순위와 나란히 보세요.</p>
    </div>
  </section>


  <section id="consensus-premium" aria-label="합의 프리미엄 검사">
    <div class="sec-head">
      <h2>공식 점수는 합의를 보상하지 않습니다</h2>
      <p>점수 감사가 "어느 AI의 언급이 몇 점인가"를 봤다면, 이번에는 공식 점수가 고르게 미는 브랜드에 따로 점수를 주는지 봤습니다. 같은 카테고리 안에서만 비교하려고 카테고리 평균을 뺀 값으로 상관을 재면, 공식 점수와 평균 언급률의 상관은 ${corrScoreMean.toFixed(2)}, 합의도와의 상관은 ${corrScoreCons.toFixed(2)}입니다. 그런데 언급량을 통제하면 합의도와의 <strong>부분상관은 ${partialScoreCons.toFixed(2)}로 사실상 0</strong>입니다. 합의도가 점수와 함께 움직여 보이는 것은 합의한 브랜드가 언급도 많기 때문이지, 점수 공식이 합의를 따로 보상해서가 아닙니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>합의도 구간</th><th>브랜드</th><th>평균 공식 순위</th><th>평균 언급률</th></tr>
        ${consBandRank.map(b => `<tr><th>${b.lo}~${b.hi}</th><td>${b.n}개</td><td>${b.rank.toFixed(1)}위</td><td>${(b.mean * 100).toFixed(1)}%</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">합의도 80 이상 브랜드의 평균 공식 순위가 높은 것도 평균 언급률이 함께 높기 때문입니다. 그래서 이 작품은 공식 순위 옆에 합의 보정 순위를 따로 찍습니다. "1위"는 언급량의 1위이지 합의의 1위가 아니며, 사기 전에는 두 순위를 나란히 봐야 합니다. 부분상관은 카테고리 평균 제거 후의 선형 관계만 재므로, 비선형 보상까지 없다고 단정하지는 않습니다.</p>
    </div>
  </section>


  <section id="score-concentration" aria-label="공식 점수 집중도">
    <div class="sec-head">
      <h2>공식 점수는 언급보다 상위권에 더 몰립니다</h2>
      <p>카테고리마다 공식 순위 1~5위가 차지하는 비중을 재면, 점수 기준 중앙값은 <strong>${pct(scoreConcMedian)}</strong>, 언급 횟수 기준 중앙값은 <strong>${pct(mentionConcMedian2)}</strong>입니다. 카테고리 ${DATA.categories.length}곳 중 <strong>${scoreConcHigher}곳</strong>에서 점수 집중도가 언급 집중도보다 높아, 공식 순위표는 실제 언급 격차보다 상위권을 조금 더 벌려 보여줍니다. 두 집중도의 상관은 ${scoreConcCorr.toFixed(2)}로 방향은 같지만, 점수가 격차를 키우는 쪽입니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>점수가 가장 더 몰린 카테고리</th><th>1~5위 점수 비중</th><th>1~5위 언급 비중</th><th>차이</th></tr>
        ${scoreConcTop.map(r => `<tr><th><a href="c/${esc(r.cat.key)}/">${esc(r.cat.name)}</a></th><td>${pct(r.scoreTop5)}</td><td>${pct(r.mentionTop5)}</td><td>+${((r.scoreTop5 - r.mentionTop5) * 100).toFixed(1)}%p</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">상위 20개 안에서의 비중이라 카테고리 전체 브랜드 풀 기준 집중도는 아닙니다. 점수 격차가 크다고 언급 격차까지 그만큼 큰 것은 아니니, 영수증의 원본 mentions/trials와 통계적 동률 그룹을 함께 보세요.</p>
    </div>
  </section>

  <section id="silence" aria-label="합의도 0의 함정과 표본 해상도">
    <div class="sec-head">
      <h2>합의도 0은 "완전 불일치"가 아니라 "한 곳의 침묵"일 수 있습니다</h2>
      <p>합의도 공식은 최저 언급률이 0이면 무조건 0이 됩니다. 실제로 합의도 0인 브랜드는 전체 ${ALL.length.toLocaleString('ko-KR')}개 중 <strong>${consZero.length}개(${Math.round(consZero.length / ALL.length * 100)}%)</strong>이고, 그 전부가 여섯 AI 중 한 곳 이상이 한 번도 언급하지 않은 브랜드입니다(${consZeroSilent}/${consZero.length}개). 그중 ${consZeroSup4}개는 지지 AI가 4곳 이상이라, 나머지 AI들은 대체로 동의하는데 한 곳의 침묵이 점수를 0으로 만든 경우입니다. 예를 들어 ${silenceExamples.map(x=>`${esc(x.row.name)}(${esc(x.cat.name)}, AI별 언급 ${x.m.mentions.join('·')}회/${x.m.cellTrials[0]}회, 지지 ${x.m.support}/6)`).join(', ')}처럼 다섯 AI가 비슷하게 밀어도 합의도는 0입니다.</p>
      <p>침묵은 질문이 적은 카테고리에서 잦습니다. AI당 답변이 ${minCellTrials}회인 카테고리에서는 한 번의 언급이 ${(100 / minCellTrials).toFixed(2)}%p를 움직이지만, ${maxCellTrials}회인 카테고리에서는 ${(100 / maxCellTrials).toFixed(2)}%p에 불과합니다. 측정 해상도가 다른 카테고리의 합의도를 같은 자로 비교하면 안 되는 이유입니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>카테고리 질문 수 (AI당 답변)</th><th>카테고리</th><th>브랜드</th><th>평균 합의도</th><th>합의도 0 비율</th><th>평균 절사 합의도</th></tr>
        ${trialBands.map(b=>`<tr><th>질문 ${b.qLo}~${b.qHi}개 (${b.tLo}~${b.tHi}회)</th><td>${b.cats}개</td><td>${b.items.length}개</td><td>${b.cons.toFixed(1)}</td><td>${b.items.length ? Math.round(b.zero / b.items.length * 100) : 0}% (${b.zero}개)</td><td>${b.trim.toFixed(1)}</td></tr>`).join('\n')}
      </table></div>
      <p style="margin-top:14px">그래서 최고·최저 언급률을 뺀 네 AI로 다시 잰 <strong>절사 합의도</strong>를 함께 계산했습니다. 전체 평균은 합의도 ${avgConsensus} 대 절사 합의도 ${avgTrim.toFixed(1)}이고, 합의도 0인 브랜드의 절사 합의도 평균은 ${consZeroTrimAvg.toFixed(1)}, 그중 ${consZeroTrim80}개는 절사 합의도 80 이상입니다. 지난주 순위 흔들림(${withPrev.length.toLocaleString('ko-KR')}개)으로 검증하면, 절사 합의도 하위 25%의 평균 변동 ${trimQuartiles[0].toFixed(2)}계단 대 상위 25% ${trimQuartiles[3].toFixed(2)}계단으로 원래 합의도(${consQuartiles[0].toFixed(2)} 대 ${consQuartiles[3].toFixed(2)}계단)보다 조금 더 잘 갈랐고, 변동과의 상관도 ${trimShakeCorr.toFixed(3)} 대 ${consShakeCorr.toFixed(3)}이었습니다. 큰 카테고리는 분야 자체가 넓다는 차이도 있어 해상도만의 효과로 단정하지는 않지만, <strong>합의도 0만 보고 버리지 말고 지지 AI 수와 함께 읽어야</strong> 한다는 결론은 분명합니다.</p>
    </div>
  </section>

  <section id="silence-who" aria-label="침묵하는 AI는 누구인가">
    <div class="sec-head">
      <h2>침묵하는 AI는 정해져 있습니다 — ${esc(silenceMost.model.name)} ${silenceMost.silent}개, ${esc(silenceLeast.model.name)} ${silenceLeast.silent}개</h2>
      <p>합의도 0의 침묵이 무작위가 아닙니다. 브랜드×AI ${ (ALL.length * MODELS.length).toLocaleString('ko-KR') }칸 중 언급 0회인 칸은 ${silenceCells}칸인데, AI마다 크게 다릅니다. ${esc(silenceMost.model.name)}는 ${ALL.length.toLocaleString('ko-KR')}개 중 ${silenceMost.silent}개 브랜드를 한 번도 언급하지 않았고, ${esc(silenceLeast.model.name)}는 ${silenceLeast.silent}개뿐입니다. 나머지 AI 네 곳 이상이 지지하는데 한 곳만 침묵해 합의도가 0이 된 브랜드도 AI마다 갈립니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>AI</th><th>한 번도 언급 안 한 브랜드</th><th>그중 지지 4곳 이상</th><th>혼자만 침묵한 브랜드</th></tr>
        ${silenceByModel.map(x => `<tr><th>${esc(x.model.name)}</th><td>${x.silent}개</td><td>${x.silentSup4}개</td><td>${x.soleSilent}개</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">침묵이 잦은 AI가 외면했다는 사실은, 침묵이 드문 AI가 외면했다는 사실보다 약한 신호입니다. 영수증에서 합의도 0을 보면 어느 AI가 침묵했는지, 그 AI가 원래 말을 아끼는 AI인지 함께 보세요. 절사 합의도는 이 침묵 한 칸의 영향을 걷어낸 값입니다.</p>
    </div>
  </section>


  <section id="jackknife" aria-label="합의도 잭나이프 범위">
    <div class="sec-head">
      <h2>AI 하나를 빼면 합의도는 중앙값 ${jackMedian}만큼 움직입니다</h2>
      <p>합의도 숫자가 특정 AI 한 곳에 얼마나 기대는지, 여섯 AI를 하나씩 빼고 합의도를 다시 쟀습니다(잭나이프). 브랜드 ${ALL.length.toLocaleString('ko-KR')}개의 범위(최대−최소) 중앙값은 <strong>${jackMedian}</strong>, 평균 ${jackMean.toFixed(1)}이고, 범위가 50 이상인 브랜드가 <strong>${jack50.length}개</strong>입니다. 반대로 어느 AI를 빼도 합의도가 그대로인 브랜드는 ${jack0}개뿐입니다. 영수증마다 이 범위를 함께 찍어, 합의도 한 숫자 뒤에 숨은 한 곳 의존을 보이게 했습니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>범위가 가장 큰 브랜드</th><th>카테고리</th><th>합의도</th><th>잭나이프 범위</th><th>빼면 가장 오르는 AI</th></tr>
        ${jackTop.map(x => `<tr><th><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}#checker">${esc(x.row.name)}</a></th><td>${esc(x.cat.name)}</td><td>${x.m.consensus}</td><td>${x.m.jackMin}~${x.m.jackMax} (폭 ${x.m.jackRange})</td><td>${esc(MODELS[x.m.jackMaxIdx].name)} 제외 시 ${x.m.jackMax}</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">범위가 크다고 나쁜 브랜드는 아닙니다. 한 AI만 침묵해 합의도가 0이 된 경우처럼, 범위 자체가 "어느 AI를 더 확인해야 하는지"를 알려주는 신호입니다. AI 제외 시뮬레이터로 직접 꺼보며 확인하세요.</p>
    </div>
  </section>

  <section id="borderline" aria-label="판정 경계 불안정">
    <div class="sec-head">
      <h2>언급 한 번 차이로 판정이 뒤집히는 브랜드가 ${borderFlipBrands.size}개입니다</h2>
      <p>지지 AI는 언급률 10% 이상인 AI 수로 셉니다. 그런데 브랜드×AI ${(ALL.length * MODELS.length).toLocaleString('ko-KR')}칸 중 <strong>${borderCells.toLocaleString('ko-KR')}칸(${Math.round(borderCells / (ALL.length * MODELS.length) * 100)}%)</strong>은 지지 기준선 바로 아래나 위에 있어, 언급이 한 번만 늘거나 줄어도 지지가 갈립니다. 그런 칸을 실제로 한 번 바꿔 전 지표를 다시 계산하면, 브랜드 ${ALL.length.toLocaleString('ko-KR')}개 중 <strong>${borderFlipBrands.size}개(${Math.round(borderFlipBrands.size / ALL.length * 100)}%)는 판정 문구까지 뒤집힙니다</strong>(뒤집는 칸 ${borderFlipCells}칸). 경계 칸을 가진 브랜드 자체는 ${borderBrands.size}개로 전체의 절반이 넘습니다.</p>
      <p class="hint" style="margin-top:12px">그래서 영수증은 판정 한 줄만 찍지 않고 AI별 원본 mentions/trials와 Wilson 구간, 증거 등급을 함께 찍습니다. 판정이 경계 근처 브랜드에서는 문구보다 "몇 회 중 몇 회 언급됐나"를 먼저 읽고, 한 번의 언급으로 갈리는 지지라면 다음 측정에서 다시 확인하세요. 이 검사는 다른 칸을 고정하고 한 칸만 ±1회 바꾼 반사실입니다.</p>
    </div>
  </section>

${chapterDivider('chapter-context')}


  <section id="support-bias" aria-label="지지 기준선의 카테고리 왜곡">
    <div class="sec-head">
      <h2>지지 0/6인데 1위인 카테고리가 ${supportZeroCats.length}곳 있습니다</h2>
      <p>지지 AI 수는 언급률 10% 이상인 AI를 세는 고정 기준선입니다. 그런데 브랜드 풀이 넓은 카테고리는 언급률이 전반적으로 낮아, <strong>${DATA.categories.length}개 중 ${supportZeroCats.length}개 카테고리(${supportZeroCats.map(c => esc(c.cat.name)).join(', ')})에서는 상위 20개 브랜드 전부 지지 AI가 0곳</strong>이고, 평균 지지가 1곳 미만인 카테고리가 ${supportLowCats.length}곳입니다. 카테고리 평균 지지와 브랜드 풀 크기의 상관은 ${supportPoolCorr.toFixed(2)}, 질문 수와의 상관은 ${supportQuestionCorr.toFixed(2)}로, 지지가 낮은 이유가 AI들의 외면이 아니라 카테고리의 넓이인 경우가 많습니다. 전체 브랜드 중 지지 0/6은 ${supportDist[0]}개인데, 이 숫자를 카테고리 구분 없이 읽으면 넓은 카테고리의 1위까지 "아무도 안 미는 브랜드"로 오독합니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>분야</th><th>카테고리</th><th>평균 지지 AI (고정 10%)</th><th>평균 상대 지지 (카테고리 평균 기준)</th></tr>
        ${supportRootRows.map(r => `<tr><th>${esc(r.rn)}</th><td>${r.cats}개</td><td>${r.sup.toFixed(2)}/6</td><td>${r.rel.toFixed(2)}/6</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">그래서 카테고리 평균 언급률을 기준선으로 삼는 <strong>상대 지지</strong>(그 카테고리 평균 이상으로 미는 AI 수)를 함께 계산했습니다. 가장 왜곡이 큰 ${esc(supportWorstRoot.rn)} 분야는 고정 지지 평균 ${supportWorstRoot.sup.toFixed(2)}/6이 상대 지지로는 ${supportWorstRoot.rel.toFixed(2)}/6이 됩니다. 상대 지지 분포는 0곳 ${relSupportDist[0]}개부터 6곳 ${relSupportDist[6]}개까지 고르게 퍼져, 고정 기준선의 지지 0곳 ${supportDist[0]}개 쏠림이 사라집니다. 영수증의 지지 AI 수는 같은 카테고리 안에서 비교하고, 카테고리를 넘나들 때는 합의도와 상대 지지를 같이 보세요.</p>
    </div>
  </section>


  <section id="mention-gap" aria-label="언급률 절대 격차">
    <div class="sec-head">
      <h2>합의도가 갈려도 실제 언급 격차는 중앙값 ${(gapMedian * 100).toFixed(1)}%p입니다</h2>
      <p>합의도는 최고·최저 언급률의 상대 차이로 재는 비율 지표입니다. 절대 차이(최고−최저)로 다시 재면 브랜드 ${ALL.length.toLocaleString()}개의 중앙값은 <strong>${(gapMedian * 100).toFixed(1)}%p</strong>이고, <strong>${gapUnder10.toLocaleString()}개(${Math.round(gapUnder10 / ALL.length * 100)}%)는 10%p 미만</strong> 차이로 갈립니다. 반대로 50%p 이상 벌어지는 브랜드는 <strong>${gapOver50.length}개</strong>뿐이라, 합의도 숫자만으로 "크게 갈린다"고 읽기 전에 영수증의 AI별 언급률 자체를 봐야 합니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>언급 격차 구간</th><th>브랜드 수</th><th>평균 합의도</th></tr>
        ${gapBands.map(r => `<tr><th>${r.label}</th><td>${r.n.toLocaleString()}개</td><td>${r.cons.toFixed(1)}</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">격차가 가장 큰 사례: ${gapTop.map(r => `${esc(r.x.row.name)}(${esc(r.x.cat.name)}, ${(r.gap * 100).toFixed(0)}%p)`).join(' · ')}. 언급률이 낮은 브랜드는 1~2회 차이로도 합의도가 크게 움직이므로, 절대 격차와 원본 mentions/trials를 함께 읽으세요.</p>
    </div>
  </section>


  <section id="support-consensus" aria-label="지지 AI 수와 합의도의 괴리">
    <div class="sec-head">
      <h2>지지 6/6이어도 세기는 갈리고, 합의도가 높아도 전부 드물 수 있습니다</h2>
      <p>지지 AI 수는 언급률 10% 기준선을 넘은 개수, 합의도는 언급 세기가 고른 정도라 서로 다른 질문입니다. 지지 6/6인데 합의도 50 미만인 브랜드가 <strong>${supFullLow.g.length}개</strong>(전부 언급은 하지만 세기가 갈림), 지지 2곳 이하인데 합의도 80 이상인 브랜드가 <strong>${supLowHigh.g.length}개</strong>(전부 드물게만 언급해 고르게 낮음, 평균 언급률 ${pct(supLowHigh.meanRate)}) 있습니다. 영수증에서 지지와 합의도를 한 숫자로 뭉개지 말고 따로 읽으세요.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>조합</th><th>브랜드 수</th><th>평균 언급률</th></tr>
        ${supConsRows.map(r => `<tr><th>${r.label}</th><td>${r.g.length}개</td><td>${pct(r.meanRate)}</td></tr>`).join('\n')}
      </table></div>
    </div>
  </section>

  <section id="context" aria-label="같은 브랜드 다른 판정">
    <div class="sec-head">
      <h2>같은 브랜드도, 묻는 맥락이 바뀌면 판정이 바뀝니다</h2>
      <p>전체 ${ALL.length.toLocaleString('ko-KR')}개 중 ${dupBrands.length}개 이름은 두 개 이상 카테고리에 등장합니다. 그중 ${dupSpread50}개는 카테고리 사이 합의도 차이가 50 이상 벌어집니다. 브랜드 자체가 아니라 "어떤 질문에 답하다 나온 이름인가"가 판정을 정한다는 뜻입니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>브랜드</th><th>카테고리별 합의도</th><th>차이</th></tr>
        ${dupBrands.slice(0,6).map(d=>`<tr><th><a href="?brand=${encodeURIComponent(d.name)}">${esc(d.name)}</a></th><td>${d.v.map(x=>`${esc(x.cat.name)} ${x.m.consensus}`).join(' · ')}</td><td>${d.spread}</td></tr>`).join('\n')}
      </table></div>
      <p>비슷한 착시가 동시언급에도 있습니다. <strong>동반자 그늘 지수</strong>는 브랜드가 나온 답변 중 가장 자주 같이 나온 파트너도 함께 나온 비율인데, ${shadowRows.length.toLocaleString('ko-KR')}개 중 ${shadow90}개 브랜드가 90 이상입니다. 거의 항상 더 큰 이름 옆에 끼어 등장하는 이름은, 단독 추천이 아니라 목록의 빈칸일 수 있습니다. 영수증에서 이 지수를 같이 확인하세요.</p>
    </div>
  </section>


  <section id="name-script" aria-label="이름 표기와 합의도">
    <div class="sec-head">
      <h2>영문 이름이 유리해 보이지만, 대부분 카테고리 구성의 착시입니다</h2>
      <p>이름 표기만으로 나누면 영문만인 브랜드의 평균 합의도가 한글만인 브랜드보다 높습니다. 그런데 영문 이름은 소프트웨어처럼 원래 합의가 높은 카테고리에 몰려 있습니다. 그래서 <strong>같은 카테고리 평균을 뺀 편차</strong>로 다시 쟀습니다. 한글만 ${scriptGroups[0].consDev >= 0 ? '+' : ''}${scriptGroups[0].consDev.toFixed(1)}, 영문만 ${scriptGroups[1].consDev >= 0 ? '+' : ''}${scriptGroups[1].consDev.toFixed(1)}로 차이는 사실상 사라집니다. 남는 건 <strong>한글+영문 혼합 표기 ${scriptGroups[2].n}개</strong>뿐으로, 합의도 편차 ${scriptGroups[2].consDev.toFixed(1)}, 지지 AI 편차 ${scriptGroups[2].supDev.toFixed(2)}곳입니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="이름 표기별 합의도 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>이름 표기</th><th>브랜드</th><th>평균 합의도</th><th>카테고리 평균 대비 합의도</th><th>평균 지지 AI</th><th>카테고리 평균 대비 지지</th><th>평균 언급률</th></tr>
      ${scriptGroups.map(g => `<tr><th>${g.label}</th><td>${g.n}개</td><td>${g.cons.toFixed(1)}</td><td>${g.consDev >= 0 ? '+' : ''}${g.consDev.toFixed(1)}</td><td>${g.sup.toFixed(2)}/6</td><td>${g.supDev >= 0 ? '+' : ''}${g.supDev.toFixed(2)}</td><td>${pct(g.mean)}</td></tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:12px">혼합 표기가 낮은 이유를 표기 자체로 단정할 수는 없습니다. 한글 이름과 영문 이름을 함께 적는 브랜드는 해외 브랜드의 한국 표기처럼 맥락이 갈리는 경우가 섞여 있을 수 있습니다. 다만 "영문 이름이라 AI가 더 민다"는 식의 단순한 해석은 이 데이터에서 성립하지 않습니다.</p>
  </section>


  <section id="name-length" aria-label="브랜드 이름 길이와 합의도">
    <div class="sec-head">
      <h2>긴 이름 브랜드는 카테고리 평균을 빼도 합의도가 낮게 남습니다</h2>
      <p>공백을 뺀 이름 길이로 나누면 4~6자 브랜드 ${nameLenMid.n}개의 평균 합의도는 ${nameLenMid.cons.toFixed(1)}인데, 11자 이상 브랜드 ${nameLenLong.n}개는 <strong>${nameLenLong.cons.toFixed(1)}</strong>입니다. 카테고리 평균을 빼도 11자 이상 구간은 <strong>편차 ${nameLenLong.dev.toFixed(1)}</strong>로 낮게 남아, 카테고리 구성만으로는 설명되지 않습니다. 이름이 길어서 갈린다는 뜻이 아니라, 설명형·수식형 이름이 몰린 맥락에서는 AI마다 부르는 이름과 범위가 달라질 수 있다는 신호로만 읽으세요.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>이름 길이(공백 제외)</th><th>브랜드 수</th><th>평균 합의도</th><th>카테고리 평균 대비 편차</th></tr>
        ${nameLenRows.map(r => `<tr><th>${r.label}</th><td>${r.n}개</td><td>${r.cons.toFixed(1)}</td><td>${r.dev >= 0 ? '+' : ''}${r.dev.toFixed(1)}</td></tr>`).join('\n')}
      </table></div>
    </div>
  </section>

  <section id="density" aria-label="카테고리 밀도">
    <div class="sec-head">
      <h2>같은 TOP20, 다른 우주 — 카테고리 밀도 ${Math.round(densityRatio)}배 차이</h2>
      <p>모든 카테고리가 상위 20개를 보여주지만, 그 20개가 차지하는 비중은 전혀 다릅니다. <strong>${esc(densityMin.name)}</strong>은 전체 브랜드가 ${densityMin.brands}개라 TOP20이 ${Math.round(20 / densityMin.brands * 100)}%이고, <strong>${esc(densityMax.name)}</strong>은 ${densityMax.brands.toLocaleString('ko-KR')}개 중 20개(${((20 / densityMax.brands) * 100).toFixed(1)}%)만 보입니다. 전체 브랜드 풀 중앙값은 ${densityMedian.toLocaleString('ko-KR')}개입니다.</p>
    </div>
    <p>좁은 카테고리에서는 순위권 밖 브랜드가 거의 없어 "못 찾음"이 드물고, 넓은 카테고리에서는 순위권 밖이 대부분이라 못 찾음이 정상입니다. 그래서 이 계기판은 못 찾은 브랜드에 교차검증 질문을 만들어 줍니다. 밀도 구간별 평균 합의도는 ${densityQuartiles.map((q, i) => `${i + 1}구간(${q.lo.toLocaleString('ko-KR')}~${q.hi.toLocaleString('ko-KR')}개) ${q.cons.toFixed(1)}`).join(' · ')}로, 넓은 카테고리일수록 상위 브랜드 합의도가 조금 높습니다. 경쟁이 치열한 곳의 상위권일수록 AI들이 같은 이름을 꼽는다는 뜻으로 읽을 수 있지만, 인과는 아닙니다.</p>
    <div class="table-scroll" tabindex="0" role="region" aria-label="카테고리 밀도 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>가장 좁은 카테고리</th><th>전체 브랜드</th><th>TOP20 비중</th><th>가장 넓은 카테고리</th><th>전체 브랜드</th><th>TOP20 비중</th></tr>
      ${[0,1,2,3,4].map(i => { const a = densityCats[i], b = densityCats.at(-1 - i); return `<tr><td><a href="c/${esc(a.key)}/">${esc(a.name)}</a></td><td>${a.brands.toLocaleString('ko-KR')}</td><td>${(20 / a.brands * 100).toFixed(1)}%</td><td><a href="c/${esc(b.key)}/">${esc(b.name)}</a></td><td>${b.brands.toLocaleString('ko-KR')}</td><td>${(20 / b.brands * 100).toFixed(1)}%</td></tr>`; }).join('')}
    </table></div>
    <p style="margin-top:14px">TOP20 안의 <strong>언급 집중도</strong>도 카테고리마다 다릅니다. 공식 순위 1~5위가 차지하는 총 언급 비중의 중앙값은 ${pct(concentrationMedian)}인데, 가장 몰린 <a href="c/${esc(concentrationCats[0].cat.key)}/">${esc(concentrationCats[0].cat.name)}</a>은 ${pct(concentrationCats[0].top5)}, 가장 퍼진 <a href="c/${esc(concentrationCats.at(-1).cat.key)}/">${esc(concentrationCats.at(-1).cat.name)}</a>은 ${pct(concentrationCats.at(-1).top5)}입니다. 집중도가 높은 카테고리일수록 평균 합의도가 높은 것은 아니었습니다(상관 ${concentrationCorr.toFixed(2)}). 언급이 몰리는 것과 여섯 AI가 고르게 미는 것은 다른 질문이라, 집중된 카테고리에서도 영수증의 지지 AI 수를 따로 봐야 합니다.</p>
    <div class="table-scroll" tabindex="0" role="region" aria-label="언급 집중도 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>언급이 몰린 카테고리</th><th>1~5위 언급 비중</th><th>언급이 퍼진 카테고리</th><th>1~5위 언급 비중</th></tr>
      ${[0,1,2,3,4].map(i => { const a = concentrationCats[i], b = concentrationCats.at(-1 - i); return `<tr><td><a href="c/${esc(a.cat.key)}/">${esc(a.cat.name)}</a></td><td>${pct(a.top5)}</td><td><a href="c/${esc(b.cat.key)}/">${esc(b.cat.name)}</a></td><td>${pct(b.top5)}</td></tr>`; }).join('')}
    </table></div>
  </section>


  <section id="pool-per-question" aria-label="질문당 브랜드 풀과 합의도">
    <div class="sec-head">
      <h2>질문 하나가 감당할 브랜드가 많을수록 합의도가 낮습니다 — ${poolPerQQuartiles[0].cons.toFixed(1)}에서 ${poolPerQQuartiles[3].cons.toFixed(1)}로</h2>
      <p>카테고리 밀도(전체 브랜드 수)와 별도로, <strong>질문당 브랜드 풀</strong>(전체 브랜드 수 ÷ 질문 수)을 쟀습니다. 질문당 풀이 가장 작은 구간은 평균 합의도 ${poolPerQQuartiles[0].cons.toFixed(1)}·합의도 0 비율 ${Math.round(poolPerQQuartiles[0].cons0 * 100)}%인데, 가장 큰 구간은 합의도 ${poolPerQQuartiles[3].cons.toFixed(1)}·합의도 0 ${Math.round(poolPerQQuartiles[3].cons0 * 100)}%입니다. 카테고리 단위 상관도 ${poolPerQCorr.toFixed(2)}로, 질문이 후보 풀에 비해 적을수록 AI들이 같은 이름을 꼽기 어렵습니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="질문당 브랜드 풀 구간 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>질문당 브랜드 풀 구간</th><th>카테고리</th><th>브랜드</th><th>평균 합의도</th><th>합의도 0</th><th>평균 지지 AI</th></tr>
      ${poolPerQQuartiles.map(g => `<tr><th>${g.label}</th><td>${g.cats.length}곳</td><td>${g.items.length}개</td><td>${g.cons.toFixed(1)}</td><td>${Math.round(g.cons0 * 100)}%</td><td>${g.support.toFixed(2)}곳</td></tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:12px">읽는 법: 넓은 카테고리의 낮은 합의도는 AI가 나빠서가 아니라 질문 대비 후보가 많아 답이 퍼지는 구조일 수 있습니다. 그래서 영수증은 합의도를 카테고리 평균과 나란히 봐야 합니다. 전체 브랜드 수는 GenRank가 센 풀 크기이며, 질문당 풀과 합의도의 관계는 관찰이지 인과가 아닙니다.</p>
  </section>

  <section id="satellite" aria-label="위성 브랜드">
    <div class="sec-head">
      <h2>위성 브랜드 — 하위권은 상위권을 쳐다보지만, 역방향은 절반뿐</h2>
      <p>같이 언급되는 브랜드(동반자) 목록을 보면 방향이 비대칭입니다. 1~5위 브랜드의 1순위 동반자가 그 브랜드를 동반자로 되올린 비율은 <strong>${Math.round(recipTop.rate * 100)}%</strong>(${recipTop.mutual}/${recipTop.n})인데, 11~20위는 <strong>${Math.round(recipLow.rate * 100)}%</strong>(${recipLow.mutual}/${recipLow.n})뿐입니다. 누구의 동반자 목록에도 등장하지 않는 브랜드도 1~5위 ${orphanTop.orphans}/${orphanTop.n}개(${Math.round(orphanTop.rate * 100)}%) 대 11~20위 ${orphanLow.orphans}/${orphanLow.n}개(${Math.round(orphanLow.rate * 100)}%)로 하위권에 몰립니다.</p>
    </div>
    <p>동반 집중도(1순위 동반자 answers ÷ 자기 answers)의 중앙값은 ${Math.round(concMedian * 100)}%이고, 90% 이상인 브랜드가 ${conc90}개, 정확히 100%인 브랜드도 ${conc100}개입니다. 이런 브랜드는 혼자 추천받기보다 큰 이름 옆에 끼어 등장하는 "위성"에 가깝습니다. 영수증의 동반자 그늘 지수가 이 값을 브랜드마다 보여줍니다. answers의 정확한 정의는 수집 데이터에 없어, 비율 그 자체로만 읽어 주세요.</p>
  </section>

  <section id="hub" aria-label="동시언급 허브">
    <div class="sec-head">
      <h2>남들의 답변에 가장 자주 끼어드는 이름, ${esc(hubTop[0].row.name)} ${hubTop[0].hubIndegree}회 지목</h2>
      <p>위성 브랜드가 "누구 옆에 등장하나"를 봤다면, 이번에는 반대 방향으로 카테고리 안에서 다른 브랜드의 동반자 목록(상위 3개)에 오른 횟수를 셌습니다. 가장 많이 지목된 브랜드는 <a href="?brand=${encodeURIComponent(hubTop[0].row.name)}&cat=${encodeURIComponent(hubTop[0].cat.key)}">${esc(hubTop[0].row.name)}</a>(${esc(hubTop[0].cat.name)} ${hubTop[0].row.rank}위)로, 같은 카테고리 다른 브랜드 ${hubTop[0].hubIndegree}개의 동반자 목록에 등장합니다. 반대로 누구의 목록에도 없는 브랜드가 <strong>${hubZero}개(${Math.round(hubZero / ALL.length * 100)}%)</strong>입니다. 지목 횟수와 공식 순위의 상관은 ${hubCorrRank.toFixed(2)}로 상위권일수록 자주 지목되지만, 합의도와는 ${hubCorrCons.toFixed(2)}로 약하게만 겹칩니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>브랜드</th><th>카테고리</th><th>공식 순위</th><th>지목 횟수</th><th>합의도</th></tr>
        ${hubTop.map(x => `<tr><th><a href="?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(x.cat.key)}">${esc(x.row.name)}</a></th><td><a href="c/${esc(x.cat.key)}/">${esc(x.cat.name)}</a></td><td>${x.row.rank}위</td><td>${x.hubIndegree}회</td><td>${x.m.consensus}</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">순위가 낮아도 허브인 브랜드도 있습니다. 11위 아래인데 다섯 번 이상 지목된 브랜드가 ${hubLowRank.length}개${hubLowRank.length ? `(${hubLowRank.slice(0, 3).map(x => `${esc(x.row.name)} ${x.row.rank}위·${x.hubIndegree}회`).join(', ')})` : ''}라, AI 답변에서는 순위표보다 자주 얼굴을 비추는 이름이 따로 있습니다. 동반자 목록은 브랜드마다 상위 3개만 수집돼 지목 횟수는 하한이며, 자주 등장한다는 사실이 합의나 품질을 뜻하지는 않습니다.</p>
    </div>
  </section>


  <section id="reciprocity" aria-label="동시언급 파트너 상호성">
    <div class="sec-head">
      <h2>같이 언급된다고, 동등한 동반은 아닙니다</h2>
      <p>브랜드마다 동시언급 파트너 상위 3개가 수집돼 있어 전체 지목은 ${partnerTotalEdges.toLocaleString('ko-KR')}건입니다. 이 중 상대도 상위 20개 안에 있는 ${partnerEdges.length.toLocaleString('ko-KR')}건을 보면, 서로의 목록에 오른 <strong>상호 지목은 ${recipEdges.length.toLocaleString('ko-KR')}건(${Math.round(recipEdges.length / partnerEdges.length * 100)}%)</strong>이고 한쪽만 지목한 일방 지목이 ${onewayEdges.length.toLocaleString('ko-KR')}건입니다. 일방 지목의 <strong>${Math.round(onewayUp.length / onewayEdges.length * 100)}%(${onewayUp.length.toLocaleString('ko-KR')}건)는 하위권 브랜드가 상위권 브랜드를 지목</strong>한 것으로, 평균 순위 차이는 ${onewayGap.toFixed(1)}계단입니다. 나머지 ${partnerOutside.toLocaleString('ko-KR')}건은 상위 20개 밖 브랜드를 지목해 순위 비교에서 제외했습니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>지목 방향</th><th>건수</th><th>상대와 함께 나온 답변 비율(평균)</th></tr>
        <tr><th>상호 지목</th><td>${recipEdges.length.toLocaleString('ko-KR')}건</td><td>${(recipShare * 100).toFixed(1)}%</td></tr>
        <tr><th>일방 지목</th><td>${onewayEdges.length.toLocaleString('ko-KR')}건</td><td>${(onewayShare * 100).toFixed(1)}%</td></tr>
      </table></div>
      <p class="hint" style="margin-top:12px">함께 나오는 비율 자체는 상호·일방이 비슷하지만, 방향이 다릅니다. 일방 지목은 작은 이름이 큰 이름 옆에 붙어 등장하는 구조라, 영수증의 "같이 언급되는 브랜드"에 큰 이름이 있다고 그 브랜드와 동급으로 추천받는 것은 아닙니다. 파트너 목록은 상위 3개만 수집돼, 목록 밖 지목은 상호성 판정에서 일방으로 셀 수 있는 하한 분석입니다.</p>
    </div>
  </section>

  <section id="entities" aria-label="중복 개체">
    <div class="sec-head">
      <h2>1,440개 슬롯, 실제 개체는 ${uniqueEntities.toLocaleString('ko-KR')}개</h2>
      <p>카테고리 ${DATA.categories.length}개 × 상위 20개 = ${ALL.length.toLocaleString('ko-KR')}행이지만, slug 기준 고유 개체는 ${uniqueEntities.toLocaleString('ko-KR')}개로 ${(ALL.length - uniqueEntities)}개 슬롯(${Math.round((ALL.length - uniqueEntities) / ALL.length * 100)}%)이 중복입니다. 두 개 이상 카테고리에 등장하는 개체는 ${dupEntities.length}개(${dupRows.length}행)이고, 가장 많이 겹치는 개체는 ${esc(dupEntities[0][0].row.name)}(${dupEntities[0].length}개 카테고리: ${dupEntities[0].map(x => `${esc(x.cat.name)} ${x.row.rank}위`).join(' · ')})입니다.</p>
    </div>
    <p>중복 개체의 행은 평균 순위 ${(dupRows.reduce((a, x) => a + x.row.rank, 0) / dupRows.length).toFixed(1)}위로, 한 번만 등장하는 개체(${(singleRows.reduce((a, x) => a + x.row.rank, 0) / singleRows.length).toFixed(1)}위)보다 상위에 몰립니다. 카테고리 쌍 중 겹침이 가장 큰 곳은 ${esc(maxOverlap.a.name)}와 ${esc(maxOverlap.b.name)}로 상위 20개 중 ${maxOverlap.n}개가 같습니다. 전체를 한눈에 볼 때는 1,440행이 아니라 중복을 뺀 ${uniqueEntities.toLocaleString('ko-KR')}개로 세는 게 맞습니다.</p>
  </section>

  <section id="dup-questions" aria-label="카테고리 간 중복 질문">
    <div class="sec-head">
      <h2>같은 질문이 두 카테고리에 들어간 경우가 ${dupQuestionPairs.dupQs.length}개 — 순위표는 완전히 독립이 아닙니다</h2>
      <p>공개된 측정 질문 문장을 대조하면, 두 카테고리에 똑같이 들어간 질문이 <strong>${dupQuestionPairs.dupQs.length}개</strong>이고 이를 공유하는 카테고리 쌍은 ${dupQuestionPairs.pairs.length}쌍입니다. 가장 겹치는 쌍은 <a href="c/${esc(dupQuestionPairs.pairs[0].a.key)}/">${esc(dupQuestionPairs.pairs[0].a.name)}</a>와 <a href="c/${esc(dupQuestionPairs.pairs[0].b.key)}/">${esc(dupQuestionPairs.pairs[0].b.name)}</a>로 상위 20개 중 <strong>${dupQuestionPairs.pairs[0].overlap}개</strong>가 같은 브랜드입니다. 전체 카테고리 쌍 ${dupQuestionPairs.pairCount.toLocaleString('ko-KR')}쌍의 평균 겹침은 ${dupQuestionPairs.avgOverlap.toFixed(2)}개라, 질문을 공유하는 쌍의 겹침이 유독 큽니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="중복 질문 카테고리 쌍 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>질문을 공유하는 카테고리 쌍</th><th>공유 질문</th><th>상위 20개 겹침</th></tr>
      ${dupQuestionPairs.pairs.map(p => `<tr><th>${esc(p.a.name)} × ${esc(p.b.name)}</th><td>${p.qs.length}개</td><td>${p.overlap}개</td></tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:12px">읽는 법: 같은 브랜드가 두 카테고리에서 모두 상위권이면 독립적인 두 번의 확인이 아니라 같은 질문에 대한 답이 두 번 세어진 것일 수 있습니다. 공개 질문은 전체 질문의 일부라 실제 중복은 이보다 많을 수 있고, 겹침은 slug 기준입니다.</p>
  </section>

  <section id="fields" aria-label="분야별 합의 지도">
    <div class="sec-head">
      <h2>어느 분야에서 AI들이 가장 갈리나</h2>
      <p>분야별 평균 합의도입니다. 소프트웨어처럼 답이 정해진 분야는 AI들이 모이고, 개념·이벤트처럼 취향과 시점이 섞인 분야는 갈립니다. 갈리는 분야일수록 한 AI 답변만 보고 정하면 안 됩니다.</p>
    </div>
    <div class="field-bars">
${fieldConsensus.map(f=>`<div class="bar-row field-row"><span class="m">${esc(f.rn)}</span><span class="bar-track"><span class="bar-fill ${f.avg>=45?'calm':f.avg<=31?'hot':''}" style="width:${f.avg}%"></span></span><span class="v">${f.avg}</span></div>`).join('\n')}
    </div>
    <p class="hint" style="margin-top:12px">가장 합의하는 분야는 ${esc(fieldConsensus[0].rn)}(평균 합의도 ${fieldConsensus[0].avg}), 가장 갈리는 분야는 ${esc(fieldConsensus.at(-1).rn)}(${fieldConsensus.at(-1).avg})입니다. 아래 표는 분야 ${fieldConsensus.length}개를 한눈에 비교한 것입니다. 카테고리가 1개뿐인 분야는 그 카테고리 하나의 값이라 분야 전체로 일반화하면 안 됩니다.</p>
    <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>분야</th><th>카테고리</th><th>브랜드</th><th>평균 합의도</th><th>평균 버팀</th><th>합의도 80+</th><th>합의도 0</th><th>한 AI만 밉니다</th><th>지지 5곳 미만 1위</th></tr>
      ${fieldConsensus.map(f => `<tr><th>${esc(f.rn)}</th><td>${f.cats}개</td><td>${f.n}개</td><td>${f.avg}</td><td>${f.robust}</td><td>${f.cons80}개</td><td>${f.zero}개</td><td>${f.solo}개</td><td>${f.weakTop1}/${f.cats}곳</td></tr>`).join('\n')}
    </table></div>
  </section>


  <section id="polarization" aria-label="카테고리 안 합의도 양극화">
    <div class="sec-head">
      <h2>평균 합의도가 같아도 카테고리 안은 양극단일 수 있습니다</h2>
      <p>카테고리별 합의도 표준편차의 중앙값은 <strong>${polarMedian.toFixed(1)}</strong>입니다. 카테고리 ${DATA.categories.length}곳 중 <strong>${polarBoth}곳</strong>은 합의도 80 이상 브랜드와 합의도 0 브랜드가 같은 카테고리 안에 함께 있어, 분야 평균 하나로는 그 카테고리에서 무엇을 사도 되는지가 정해지지 않습니다. 브랜드 단위 영수증이 필요한 이유입니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>양극화가 큰 카테고리</th><th>평균 합의도</th><th>표준편차</th><th>합의도 80+</th><th>합의도 0</th></tr>
        ${polarTop.map(r => `<tr><th><a href="c/${esc(r.cat.key)}/">${esc(r.cat.name)}</a></th><td>${r.mean.toFixed(1)}</td><td>${r.sd.toFixed(1)}</td><td>${r.high}개</td><td>${r.zero}개</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">반대로 가장 고른 카테고리는 ${polarLow.map(r => `${esc(r.cat.name)}(표준편차 ${r.sd.toFixed(1)})`).join(' · ')}입니다. 표준편차는 상위 20개 브랜드 기준이며, 합의도 0은 한 곳의 침묵일 수 있어 절사 합의도와 함께 읽으세요.</p>
    </div>
  </section>


  <section id="gini" aria-label="카테고리별 언급 지니계수">
    <div class="sec-head">
      <h2>언급이 몰린 카테고리에서는 하위권 순위가 더 가볍습니다</h2>
      <p>상위 20개 브랜드의 총 언급 분포로 지니계수(0이면 완전 균등)를 재면 카테고리 중앙값은 <strong>${giniMedian.toFixed(2)}</strong>입니다. 가장 몰린 <a href="c/${esc(giniTop[0].cat.key)}/">${esc(giniTop[0].cat.name)}</a>은 <strong>${giniTop[0].gini.toFixed(2)}</strong>, 가장 고른 <a href="c/${esc(giniLow.cat.key)}/">${esc(giniLow.cat.name)}</a>은 <strong>${giniLow.gini.toFixed(2)}</strong>로, 같은 순위라도 카테고리마다 언급의 무게가 다릅니다. 지니계수와 평균 합의도의 상관은 ${giniCorr.toFixed(2)}로, 언급이 몰리는 것과 고르게 미는 것은 역시 다른 질문입니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>언급이 가장 몰린 카테고리</th><th>지니계수</th><th>평균 합의도</th></tr>
        ${giniTop.map(r => `<tr><th><a href="c/${esc(r.cat.key)}/">${esc(r.cat.name)}</a></th><td>${r.gini.toFixed(2)}</td><td>${r.cons.toFixed(1)}</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">상위 20개 안의 분포만 잰 값이라 전체 브랜드 풀 기준 불평등은 아닙니다. 지니계수가 높은 카테고리의 하위권 브랜드는 적은 언급으로 순위가 갈리니 증거 등급과 원본 횟수를 함께 보세요.</p>
    </div>
  </section>

  <section id="sources" aria-label="답변의 근거 출처">
    <div class="sec-head">
      <h2>AI 답변의 근거는 어디서 오나</h2>
      <p>인용 API(citations)로 ${DATA.categories.length}개 카테고리 답변에 실제로 인용된 출처를 모았습니다. 여섯 AI가 같은 출처를 보면 합의도가 높아 보여도 사실은 한 우물일 수 있습니다. 영수증을 볼 때 근거 출처까지 같이 확인하세요.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>인용 도메인</th><th>종류</th><th>인용 횟수(상위 출처 합산)</th><th>등장 카테고리</th></tr>
      ${topDomains.map(d=>`<tr><th>${esc(d.domain)}</th><td>${esc(d.type||'')}</td><td>${d.responses}</td><td>${d.cats}개</td></tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:14px"><strong>한 우물 지수</strong>는 카테고리별 상위 출처 인용 중 1위 도메인이 차지하는 비중입니다. 평균 ${Math.round(avgSourceShare*100)}이고, ${concentratedCats.length}개 카테고리는 50 이상입니다${concentratedCats.length ? ` (예: ${concentratedCats.slice(0,3).map(x=>`${esc(x.cat.name)} ${Math.round(x.share*100)}`).join(', ')})` : ''}. 합의와 출처 집중을 같이 봐야 하는 이유입니다.</p>
    <div class="table-scroll" style="margin-top:14px"><table class="corr">
      <tr><th>출처 유형</th><th>인용 비중</th><th>도메인 수</th></tr>
      ${typeRows.map(t=>`<tr><th>${esc(typeLabels[t.type] || t.type)}</th><td>${Math.round(t.responses/typeTotal*100)}%</td><td>${t.domains}곳</td></tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:12px">상위 출처 도메인 중 한 AI만 인용한 곳이 ${singleModelDomains}곳, 여섯 AI가 모두 인용한 곳은 ${allModelDomains}곳뿐입니다. 합의의 근거가 공유된 출처인지, 각자 다른 곳을 본 결과인지 구분해야 하는 이유입니다.</p>
    <p class="hint" style="margin-top:14px"><strong>질문 프레이밍도 순위를 정합니다.</strong> 공개된 질문 텍스트는 전체 질문 ${questionFraming.total.toLocaleString('ko-KR')}개 중 ${questionFraming.shown}개(${Math.round(questionFraming.coverage * 100)}%)뿐이라 방법론을 질문만으로 재현할 수는 없습니다. 공개 질문 ${questionFraming.shown}개 중 "추천"이 ${questionFraming.recommend}개, "가장"이 ${questionFraming.best}개, "좋은"이 ${questionFraming.good}개인데 "가격"은 ${questionFraming.price}개, "저렴"은 ${questionFraming.cheap}개, "얼마"는 ${questionFraming.howMuch}개입니다. 즉 이 순위는 가성비 순위가 아니라 "추천·최고"로 물었을 때의 답입니다. 가격 판단은 영수증의 결제 전 체크리스트에서 따로 하세요.</p>
    <h3 class="mover-head">AI별 인용 습관 — 출처를 다는 AI와 안 다는 AI</h3>
    <p>답변에 출처 인용이 붙은 비율은 AI마다 다릅니다. ${esc(citeMost.model.name)}는 질문 ${citeMost.asked.toLocaleString('ko-KR')}개 중 ${citeMost.cited.toLocaleString('ko-KR')}개(${Math.round(citeMost.rate * 100)}%)에 출처를 달았지만, ${esc(citeLeast.model.name)}는 ${Math.round(citeLeast.rate * 100)}%(${citeLeast.cited.toLocaleString('ko-KR')}/${citeLeast.asked.toLocaleString('ko-KR')})뿐입니다. 카테고리 단위로 봐도 인용률이 가장 낮은 <a href="c/${esc(catCiteRates[0].cat.key)}/">${esc(catCiteRates[0].cat.name)}</a>은 ${Math.round(catCiteRates[0].rate * 100)}%, 가장 높은 카테고리는 ${Math.round(catCiteRates.at(-1).rate * 100)}%입니다. 그런데 카테고리 인용률과 평균 합의도의 상관은 ${citeConsCorr.toFixed(2)}로 사실상 무관합니다 — <strong>출처를 많이 단다고 여섯 AI가 더 합의하는 것은 아니고, 합의가 높다고 근거가 탄탄한 것도 아닙니다.</strong></p>
    <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>AI</th><th>출처 인용 답변</th><th>인용률</th><th>인용 0회 카테고리</th></tr>
      ${citeHabit.map(x => `<tr><th>${esc(x.model.name)}</th><td>${x.cited.toLocaleString('ko-KR')}/${x.asked.toLocaleString('ko-KR')}</td><td>${Math.round(x.rate * 100)}%</td><td>${x.zeroCats}개</td></tr>`).join('\n')}
    </table></div>
  </section>


  <section id="citation-types" aria-label="인용 출처 유형별 단독 인용">
    <div class="sec-head">
      <h2>쇼핑 출처는 한 AI의 취향이고, 포털 출처는 여럿의 공통 근거입니다</h2>
      <p>카테고리별 상위 인용 도메인을 유형으로 묶어 한 AI만 인용한 비율을 재면, <strong>${esc(citeTypeMostSingle.label)}</strong> 유형이 ${citeTypeMostSingle.n}개 중 ${citeTypeMostSingle.single}개(<strong>${Math.round(citeTypeMostSingle.single / citeTypeMostSingle.n * 100)}%</strong>)로 가장 단독 인용이 잦고, 포털은 ${citeTypePortal.n}개 중 ${citeTypePortal.single}개(${Math.round(citeTypePortal.single / citeTypePortal.n * 100)}%)뿐입니다. 같은 "출처가 있다"라도 유형에 따라 여섯 AI의 공통 근거인지 한 AI의 선택인지가 다릅니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>출처 유형</th><th>상위 도메인 수</th><th>한 AI만 인용</th><th>단독 비율</th><th>인용 응답 합</th></tr>
        ${citeTypeRows.map(r => `<tr><th>${esc(r.label)}</th><td>${r.n}개</td><td>${r.single}개</td><td>${Math.round(r.single / r.n * 100)}%</td><td>${r.responses.toLocaleString()}회</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">카테고리마다 수집된 상위 인용 도메인만 셉니다. 단독 인용이 나쁘다는 뜻은 아니며, 합의의 근거가 공유되는지 확인할 때 유형을 함께 보라는 뜻입니다.</p>
    </div>
  </section>

${chapterDivider('chapter-method')}


  <section id="self-citation" aria-label="자기인용 루프">
    <div class="sec-head">
      <h2>AI들은 순위 사이트 자체를 근거로 인용합니다</h2>
      <p>인용 출처를 도메인별로 합치면 고유 도메인은 ${domainRankRows.length}개이고, 1위는 ${esc(domainRankRows[0].domain)}(${domainRankRows[0].responses.toLocaleString('ko-KR')}회, ${domainRankRows[0].cats}/${DATA.categories.length}개 카테고리)입니다. 그런데 <strong>genrank.com 자체가 ${selfCiteRank}위(${selfCite.responses.toLocaleString('ko-KR')}회, ${selfCite.cats}/${DATA.categories.length}개 카테고리에서 인용)</strong>로, 상위 도메인 인용 전체의 ${(selfCite.responses / domainTotalResponses * 100).toFixed(1)}%를 차지합니다. 카테고리 안에서 인용 1위 도메인이 genrank.com인 곳도 ${selfCiteTopCats.length}곳${selfCiteTopCats.length ? `(${selfCiteTopCats.slice(0, 5).map(c => esc(c.name)).join(', ')}${selfCiteTopCats.length > 5 ? ' 등' : ''})` : ''}이고, 한 카테고리에서 최대 ${selfCiteModelsMax}개 AI가 이 도메인을 인용했습니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>순위</th><th>인용 도메인</th><th>유형</th><th>인용 응답</th><th>등장 카테고리</th></tr>
        ${domainRankRows.slice(0, 5).map((d, i) => `<tr><th>${i + 1}위</th><td>${esc(d.domain)}</td><td>${esc(typeLabels[d.type] || d.type || '')}</td><td>${d.responses.toLocaleString('ko-KR')}회</td><td>${d.cats}개</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">순위를 재는 사이트를 AI가 근거로 인용하면, 그 순위가 다시 다음 답변에 실리는 되먹임이 생길 수 있습니다. 다만 카테고리별 genrank.com 인용 비중과 평균 합의도의 상관은 ${selfCiteConsCorr.toFixed(2)}로, 자기인용이 많은 카테고리일수록 합의가 높다고 말할 근거는 이번 측정에서 약합니다. 인용 도메인은 카테고리별 상위 목록만 수집돼 비중은 그 목록 안에서의 값입니다. 합의가 높아도 근거가 순위 사이트 자체라면, 영수증의 출처 분석에서 한 번 더 의심하세요.</p>
    </div>
  </section>

  <section id="citation-concentration" aria-label="인용 출처 집중도와 합의도의 상관">
    <div class="sec-head">
      <h2>출처가 한곳에 몰린 카테고리일수록 합의도가 높습니다 (상관 ${citeConcCorr.toFixed(2)})</h2>
      <p>카테고리마다 상위 5개 인용 도메인의 응답 비중으로 허핀달 집중도를 재면, 집중도와 카테고리 평균 합의도의 상관은 <strong>${citeConcCorr.toFixed(2)}</strong>입니다. 집중도가 낮은 절반(카테고리 ${citeConcLow.length}개)의 평균 합의도는 ${avg(citeConcLow.map(r => r.cons)).toFixed(1)}, 높은 절반(${citeConcHigh.length}개)은 ${avg(citeConcHigh.map(r => r.cons)).toFixed(1)}로, 출처가 몰릴수록 여섯 AI가 같은 말을 하는 경향이 있습니다. 합의가 독립된 여섯 번의 확인이 아니라 같은 출처를 읽은 메아리일 수 있다는 뜻이라, 영수증의 한 우물 지수와 함께 봐야 합니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>인용이 가장 몰린 카테고리</th><th>상위 5개 집중도</th><th>1위 도메인 비중</th><th>평균 합의도</th></tr>
        ${citeConcTop.map(r => `<tr><th><a href="c/${esc(r.cat.key)}/">${esc(r.cat.name)}</a></th><td>${r.hhi.toFixed(3)}</td><td>${pct(r.topShare)}</td><td>${r.cons.toFixed(1)}</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">상위 5개 도메인만 수집된 데이터라 전체 인용 분포의 집중도가 아니고, 상관은 인과가 아닙니다. 카테고리 성격(정답이 하나로 굳은 분야)이 출처 집중과 합의를 동시에 만들 수도 있습니다.</p>
    </div>
  </section>

  <section id="citation-entropy" aria-label="인용 출처 유형 다양성">
    <div class="sec-head">
      <h2>근거 출처의 종류는 실효 ${citeEffMedian.toFixed(1)}가지뿐입니다 (유형 다양성 중앙값 ${citeEntropyMedian.norm.toFixed(2)})</h2>
      <p>카테고리마다 상위 인용 도메인의 응답을 출처 유형(포털·소셜·쇼핑·커뮤니티 등 9종) 비중으로 접어 섀넌 엔트로피를 재면, 9종에 고르게 퍼졌을 때를 1로 본 정규화 다양성의 중앙값은 <strong>${citeEntropyMedian.norm.toFixed(2)}</strong>입니다. 실효 유형 수(exp(엔트로피))로 바꾸면 중앙값 <strong>${citeEffMedian.toFixed(1)}가지</strong>라, 전형적인 카테고리의 근거는 두세 종류 출처에서 옵니다. 가장 좁은 <a href="c/${esc(citeEntropySorted[0].cat.key)}/">${esc(citeEntropySorted[0].cat.name)}</a>은 유형 ${citeEntropySorted[0].types}종·다양성 ${citeEntropySorted[0].norm.toFixed(2)}, 가장 넓은 <a href="c/${esc(citeEntropySorted.at(-1).cat.key)}/">${esc(citeEntropySorted.at(-1).cat.name)}</a>도 유형 ${citeEntropySorted.at(-1).types}종·${citeEntropySorted.at(-1).norm.toFixed(2)}에 그칩니다. 그런데 다양성과 카테고리 평균 합의도의 상관은 <strong>${citeEntropyCorr.toFixed(2)}</strong>로 사실상 무관합니다 — 근거 종류가 넓다고 여섯 AI가 더 합의하지도, 좁다고 덜 합의하지도 않습니다.</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
        <tr><th>근거 유형이 가장 좁은 카테고리</th><th>유형 수</th><th>정규화 다양성</th><th>실효 유형 수</th><th>평균 합의도</th></tr>
        ${citeEntropySorted.slice(0, 5).map(r => `<tr><th><a href="c/${esc(r.cat.key)}/">${esc(r.cat.name)}</a></th><td>${r.types}종</td><td>${r.norm.toFixed(2)}</td><td>${r.effTypes.toFixed(1)}가지</td><td>${r.cons.toFixed(1)}</td></tr>`).join('\n')}
      </table></div>
      <p class="hint" style="margin-top:12px">카테고리별 상위 인용 도메인(최대 5개)만 수집된 데이터라 전체 인용의 다양성이 아니고, 유형 분류는 GenRank API의 type 필드 그대로입니다. 다양성이 낮으면 합의의 근거가 한 종류 출처(예: 포털 블로그)에 기대고 있을 수 있으니, 영수증의 출처 분석과 한 우물 지수를 함께 보세요.</p>
    </div>
  </section>


  <section id="citation-overlap" aria-label="카테고리 간 인용 출처 겹침">
    <div class="sec-head">
      <h2>어느 두 카테고리를 골라도 인용 출처가 최소 하나는 겹칩니다 — 겹침 0인 쌍 ${citationOverlap.zeroPairs}/${citationOverlap.totalPairs.toLocaleString('ko-KR')}쌍</h2>
      <p>카테고리마다 공개된 상위 인용 도메인 집합을 서로 비교했습니다. 같은 분야 쌍은 평균 <strong>${citationOverlap.sameShared.toFixed(2)}개</strong>(자카드 ${citationOverlap.sameJ.toFixed(2)}), 다른 분야 쌍도 평균 <strong>${citationOverlap.diffShared.toFixed(2)}개</strong>(자카드 ${citationOverlap.diffJ.toFixed(2)})를 공유합니다. 분야가 달라도 근거 출처의 풀이 상당 부분 같다는 뜻이라, 분야를 바꿔 교차 확인해도 같은 출처를 다시 볼 수 있습니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="인용 출처 겹침 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>카테고리 쌍</th><th>쌍 수</th><th>평균 공유 도메인</th><th>평균 자카드 유사도</th></tr>
      <tr><th>같은 분야</th><td>${citationOverlap.same.length}쌍</td><td>${citationOverlap.sameShared.toFixed(2)}개</td><td>${citationOverlap.sameJ.toFixed(2)}</td></tr>
      <tr><th>다른 분야</th><td>${citationOverlap.diff.length.toLocaleString('ko-KR')}쌍</td><td>${citationOverlap.diffShared.toFixed(2)}개</td><td>${citationOverlap.diffJ.toFixed(2)}</td></tr>
    </table></div>
    <p class="hint" style="margin-top:12px">한계: 비교 대상은 카테고리별 상위 인용 도메인만이라 전체 출처 겹침은 이보다 클 수 있습니다. 공유 도메인이 많다는 사실만으로 합의가 출처 때문이라고 단정하지 않으며, 한 우물 지수·인용 집중도와 함께 보세요.</p>
  </section>

  <section id="watch" aria-label="검사 보관함">
    <div class="sec-head">
      <h2>내 검사 보관함</h2>
      <p>검사한 브랜드를 저장해 두면 다음 주 측정이 나올 때 여기서 합의도와 순위 변동을 다시 확인할 수 있습니다. 저장은 이 브라우저에만 됩니다.</p>
    </div>
    <div class="receipt-actions">
      <button type="button" class="share-btn" data-share="watch-export">보관함 내보내기 (JSON)</button>
      <button type="button" class="share-btn" data-share="watch-import">보관함 가져오기</button>
      <input type="file" id="watchImportFile" accept="application/json,.json" hidden aria-label="보관함 JSON 파일 선택">
      <span class="hint" id="watchTransferStatus" role="status"></span>
    </div>
    <p class="hint">기기를 바꾸거나 브라우저를 지우기 전에 내보내 두면, 가져오기로 저장 시점 스냅샷까지 그대로 옮길 수 있습니다. 파일은 이 브라우저에서만 읽고 어디에도 전송하지 않습니다.</p>
    <div id="watchList" class="solo-list"><p class="empty">브랜드를 검사하고 "검사 보관함에 저장"을 누르면 여기에 쌓입니다.</p></div>
  </section>

  <section id="weekly" aria-label="매주 갱신">
    <div class="sec-head">
      <h2>측정은 매주 갱신됩니다</h2>
      <p>지금 영수증의 측정 구간은 ${W.from_week} ~ ${W.to_week}입니다. GenRank.com 측정이 새 주로 넘어가면 데이터를 다시 수집해 영수증을 새로 찍습니다. 순위 변동은 이미 위 "이번 주 가장 흔들린 브랜드"에 표시하고 있고, 보관함에 저장한 브랜드는 새 측정에서 다시 확인할 수 있습니다. 사기 직전에 다시 검사하면 그때의 바늘을 볼 수 있습니다.</p>
    </div>
  </section>


  <section id="api-source" aria-label="데이터 출처와 API">
    <div class="sec-head">
      <h2>숫자는 어디서 왔나</h2>
      <p>모든 숫자는 GenRank.com API v2 응답입니다. 수집 코드는 공개 저장소에 있습니다: <a href="https://github.com/hansungwon3820/genrank-bias-meter/blob/main/src/genrank-api.mjs" target="_blank" rel="noopener">src/genrank-api.mjs</a>(API 클라이언트), <a href="https://github.com/hansungwon3820/genrank-bias-meter/blob/main/scripts/collect.mjs" target="_blank" rel="noopener">scripts/collect.mjs</a>(전체 수집). 쓰는 엔드포인트는 <code>GET /models</code>, <code>GET /categories</code>, <code>GET /categories/{key}/matrix</code>(브랜드×AI 언급 매트릭스), <code>GET /categories/{key}/rankings</code>(이번 주·지난주 순위), <code>GET /categories/{key}/graph</code>(동시언급), <code>GET /categories/{key}/citations</code>(인용 출처), <code>GET /categories/{key}/questions</code>(실제 질문)입니다. API 키는 브라우저에 넣지 않는 것이 API 문서의 지침이라, 수집한 결과를 정적 데이터로 저장해 보여줍니다. 출처: GenRank.com</p>
      <p>직접 분석하고 싶으면 <a href="data/brands.csv" download>브랜드 ${ALL.length.toLocaleString('ko-KR')}개 지표 CSV</a>(카테고리·순위·합의도·편향도·지지·버팀·무너짐·실효 AI 수·합의 보정 순위·AI별 mentions/trials 원본 포함)나 <a href="data/brands.json" download>같은 지표의 JSON</a>, <a href="data/categories.json" download>카테고리 ${DATA.categories.length}개 집계 JSON</a>(평균 합의도·독주 수·AI별 1위 픽 갈림·경계 진입자 수), <a href="data/citations.csv" download>인용 출처 CSV</a>(카테고리별 상위 인용 도메인·유형·인용 응답·인용한 AI 수·상위 도메인 안 비중), <a href="data/questions.csv" download>측정 질문 CSV</a>(공개된 실제 질문 문장 전체와 카테고리별 전체 질문 수 — 질문 프레이밍을 직접 재현할 수 있습니다), <a href="data/data.json">수집 원본 JSON</a>을 내려받아 같은 숫자를 재현할 수 있습니다. CSV·JSON도 빌드 때마다 원본에서 다시 만들고, 검증 스크립트가 전 행을 대조합니다. 수집 원본 <code>data/data.json</code>의 SHA-256은 <code>${dataFileHash.slice(0, 16)}…</code>이고, 배포 데이터셋 전부의 해시·행 수·측정 구간은 <a href="data/manifest.json">data/manifest.json</a>에 있습니다. 내려받은 파일의 해시가 다르면 화면 숫자를 만든 파일이 아닙니다.</p>
      <p>엔드포인트별로 무엇을 받아 어떤 분석으로 바꿨는지 한 표로 정리했습니다. 전체 수집 한 번은 API 호출 ${2 + DATA.categories.length * 6}건입니다(모델·카테고리 각 1건 + 카테고리 ${DATA.categories.length}개 × 매트릭스·순위·순위 재확인·동시언급·인용·질문 6종).</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="GenRank API 엔드포인트별 수집·분석 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>엔드포인트</th><th>호출</th><th>저장 필드</th><th>이 작품에서 만든 분석</th></tr>
      <tr><th><code>GET /models</code></th><td>1건</td><td>models (제공자·가중치)</td><td><a href="#families">독립 목소리 검사</a> · 패널 가중 언급률 · <a href="#score-audit">점수 역산의 가중치 대조</a></td></tr>
      <tr><th><code>GET /categories</code></th><td>1건</td><td>categories (분야·질문 수·브랜드 풀)</td><td><a href="#density">카테고리 밀도·언급 집중도</a> · <a href="#fields">분야별 합의 지도</a></td></tr>
      <tr><th><code>GET /categories/{key}/matrix</code></th><td>${DATA.categories.length}건</td><td>rows[].cells (AI별 mentions/trials)</td><td>합의도·편향도·지지·무너짐·버팀 등 전 지표의 원본 · <a href="#kingmaker">킹메이커</a> · <a href="#silence">절사 합의도</a></td></tr>
      <tr><th><code>GET /categories/{key}/rankings</code></th><td>${DATA.categories.length * 2}건</td><td>rows[].rank·prevRank·score</td><td><a href="#shake">흔들림 검증</a> · <a href="#movers">변동 폭별 합의도</a> · <a href="#score-audit">공식 점수 감사</a></td></tr>
      <tr><th><code>GET /categories/{key}/graph</code></th><td>${DATA.categories.length}건</td><td>rows[].answers·partners</td><td>동반자 그늘 지수 · <a href="#satellite">위성 브랜드</a></td></tr>
      <tr><th><code>GET /categories/{key}/citations</code></th><td>${DATA.categories.length}건</td><td>citations (도메인·유형·AI별 인용)</td><td><a href="#sources">근거 출처·한 우물 지수·AI별 인용률</a></td></tr>
      <tr><th><code>GET /categories/{key}/questions</code></th><td>${DATA.categories.length}건</td><td>questionTexts (실제 질문 문장)</td><td>영수증의 질문 맥락 · 질문 프레이밍 분석 · 교차검증 질문 생성</td></tr>
    </table></div>
    <div class="sec-head">
    </div>
  </section>



  <section id="design-audit" aria-label="GenRank 측정 설계 감사">
    <div class="sec-head">
      <h2>AI당 답변 수는 질문 수의 4배입니다 — ${designExact.length}/${DATA.categories.length}곳에서 정확히 맞습니다</h2>
      <p>GenRank 원본 필드끼리 맞물리는지 감사했습니다. 카테고리마다 AI당 trials(답변 수)는 질문 수 × 4(최근 4주 측정)와 비교하면 <strong>${designExact.length}/${DATA.categories.length}곳에서 정확히 일치</strong>하고, 브랜드×AI 전 칸의 trials가 카테고리 안에서 균일한 곳은 ${designUniform}/${DATA.categories.length}곳입니다. 측정 주(weekStart)는 전 카테고리가 ${weekStarts.join(', ')} 하나로 같고, 인용 출처의 주도 ${citeWeeks.join(', ')}, 지난주 순위의 주도 ${prevWeeks.join(', ')}로 통일돼 있어 카테고리끼리 같은 자로 비교할 수 있습니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="측정 설계 감사 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>점검</th><th>결과</th><th>읽는 법</th></tr>
      <tr><th>AI당 trials = 질문 수 × 4</th><td>${designExact.length}/${DATA.categories.length}곳 일치</td><td>최근 4주 × 질문마다 1회 측정 구조로 읽힙니다</td></tr>
      <tr><th>부족한 카테고리</th><td>${designShort.length}곳 (${designShort.map(r => `${esc(r.cat.name)} ${r.deficit}회 부족`).join(' · ')})</td><td>답변 결측으로 보이며, 그만큼 해상도가 낮습니다</td></tr>
      <tr><th>칸별 trials 균일성</th><td>${designUniform}/${DATA.categories.length}곳 균일</td><td>여섯 AI가 같은 질문 수로 측정됐습니다</td></tr>
      <tr><th>측정 주 통일</th><td>weekStart ${weekStarts.join(', ')} · 인용 ${citeWeeks.join(', ')} · 지난주 ${prevWeeks.join(', ')}</td><td>카테고리 간 비교가 같은 주 기준입니다</td></tr>
    </table></div>
    <p class="hint" style="margin-top:12px">이 구조는 수집 데이터에서 역추적한 것으로, GenRank 방법론 문서가 보장하는 값은 아닙니다. 부족분 ${designShort.reduce((a, r) => a + r.deficit, 0)}회는 전체 답변 ${designRows.reduce((a, r) => a + r.expected, 0).toLocaleString('ko-KR')}회 중 일부라 결론을 바꾸지는 않지만, 해당 카테고리의 언급률 한 칸이 더 크게 움직인다는 점은 영수증의 Wilson 구간과 함께 보세요. 출처: GenRank.com</p>
  </section>


  <section id="answers-audit" aria-label="answers 필드 감사">
    <div class="sec-head">
      <h2>등장 답변 수(answers)는 언급 합계보다 큽니다 — ${answersAudit.greater.toLocaleString('ko-KR')}/${ALL.length.toLocaleString('ko-KR')}개 브랜드에서</h2>
      <p>graph API의 <code>answers</code>(브랜드가 등장한 답변 수)와 matrix의 AI별 언급 합계를 대조했습니다. answers가 더 큰 브랜드가 <strong>${answersAudit.greater.toLocaleString('ko-KR')}개</strong>, 같은 브랜드가 ${answersAudit.equal}개, 더 작은 브랜드는 ${answersAudit.less}개입니다. 비율(answers ÷ 언급 합계) 중앙값은 ${answersAudit.medianRatio.toFixed(2)}배, 상위 10% 경계는 ${answersAudit.p90Ratio.toFixed(2)}배입니다. 두 필드는 같은 기간·같은 셈법이 아니므로, 이 계기판은 answers를 언급률 분모로 쓰지 않고 동반자 그늘 지수처럼 answers끼리의 비율로만 씁니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="answers 감사 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>대조</th><th>브랜드</th><th>읽는 법</th></tr>
      <tr><th>answers &gt; 언급 합계</th><td>${answersAudit.greater.toLocaleString('ko-KR')}개</td><td>대부분의 브랜드에서 answers 쪽이 큽니다</td></tr>
      <tr><th>answers = 언급 합계</th><td>${answersAudit.equal}개</td><td>우연히 일치하는 경우입니다</td></tr>
      <tr><th>answers &lt; 언급 합계</th><td>${answersAudit.less}개</td><td>한 번도 나타나지 않았습니다</td></tr>
      <tr><th>비율 중앙값 / 상위 10% 경계</th><td>${answersAudit.medianRatio.toFixed(2)}배 / ${answersAudit.p90Ratio.toFixed(2)}배</td><td>answers는 언급 합계의 약 1.1배 규모입니다</td></tr>
    </table></div>
    <p class="hint" style="margin-top:12px">한계: answers의 정확한 정의(측정 기간·표면 범위)는 수집 데이터에 없습니다. 그래서 "답변 ${'${}'}회에 등장" 같은 절대 해석 대신 비율로만 읽고, 정의가 확인되면 이 감사를 다시 해야 합니다. 출처: GenRank.com</p>
  </section>


  <section id="citation-window" aria-label="인용 측정 기간 감사">
    <div class="sec-head">
      <h2>인용 출처는 최근 1주, 언급률은 최근 4주 측정입니다</h2>
      <p>citations 응답의 AI별 <code>asked</code>(질문한 답변 수)는 카테고리 <strong>${citationWindow.askedExact}/${DATA.categories.length}곳 전부</strong>에서 질문 수와 정확히 같습니다. 반면 matrix의 AI당 trials는 ${citationWindow.trialsExact}/${DATA.categories.length}곳에서 질문 수의 4배입니다. 즉 인용 출처 분석은 최근 1주(${weekStarts.join(', ')} 주) 답변 기준이고, 합의도·언급률은 최근 4주 누적 기준이라 기간이 다릅니다. 전체로 보면 인용 asked 합계 ${citationWindow.askedTotal.toLocaleString('ko-KR')}회 대 matrix trials 합계(카테고리 대표 행 기준) ${citationWindow.trialsTotal.toLocaleString('ko-KR')}회입니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="인용 측정 기간 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>데이터</th><th>AI당 답변 수</th><th>읽는 법</th></tr>
      <tr><th>인용 출처 (citations)</th><td>질문 수와 일치 ${citationWindow.askedExact}/${DATA.categories.length}곳</td><td>최근 1주 답변의 출처입니다</td></tr>
      <tr><th>언급 매트릭스 (matrix)</th><td>질문 수 × 4와 일치 ${citationWindow.trialsExact}/${DATA.categories.length}곳</td><td>최근 4주 누적 언급률입니다</td></tr>
    </table></div>
    <p class="hint" style="margin-top:12px">그래서 "합의도가 높은데 출처가 한 우물" 같은 결합 해석은 4주 합의와 1주 출처를 나란히 보는 것임을 감안해야 합니다. 기간 차이는 수집 데이터에서 역추적한 구조이며, GenRank 방법론 문서가 보장하는 값은 아닙니다. 출처: GenRank.com</p>
  </section>

  <section id="sensitivity" aria-label="판정 기준 민감도 검증">
    <div class="sec-head">
      <h2>기준을 바꿔도 결론이 유지되나 — 민감도 검증</h2>
      <p>지지 AI 기준(언급률 10%), 한 AI 독주 기준(언급 비중 50%), 버팀 점수 가중치(40/30/20/10)는 이 작품이 정한 값입니다. 그래서 기준을 흔들어 봐도 핵심 결론이 무너지지 않는지 직접 쟀습니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="독주 기준 민감도 표"><table>
      <tr><th>독주 기준(가장 많이 민 AI 비중)</th><th>해당 브랜드</th><th>다음 주 평균 순위 변동</th><th>합의 브랜드(${consMoveBase.toFixed(2)}계단) 대비</th></tr>
      ${sensitivityRows.map(r => `<tr><td>${Math.round(r.share * 100)}% 이상</td><td>${r.n}개</td><td>${r.move.toFixed(2)}계단</td><td>약 ${r.ratio.toFixed(1)}배</td></tr>`).join('')}
    </table></div>
    <p>독주 기준을 40%부터 55%까지 바꿔도 한 AI만 미는 브랜드는 합의 브랜드보다 <strong>8배 안팎</strong> 더 흔들립니다. 다만 기준 50%에서 표본은 ${sensitivityRows[2].n}개로 작고, 흔들림 검증 자체가 한 주(${prevWeek} → ${weekStart}) 관찰이라 인과가 아닙니다. 그래서 영수증 판정은 이 수치 하나로 단정하지 않고 신호 여섯 개를 함께 봅니다.</p>
    <p>버팀 점수 가중치를 바꿔도 상위 25%(360개)의 구성은 대부분 유지됩니다: ${weightSensitivity.map(w => `${w.label} ${w.overlap}/360개 겹침`).join(' · ')}. 지지 기준을 ${supportSensitivity.map(r => `${Math.round(r.th * 100)}%로 두면 독주 ${r.solo}개·합의 ${r.consensus}개`).join(', ')}로 개수는 달라지지만, 어느 쪽이 더 흔들리는지의 방향은 바뀌지 않습니다.</p>
  </section>
  <section id="limits" aria-label="한계와 재현 방법">
    <div class="sec-head">
      <h2>한계와 재현 방법</h2>
      <p>이 계기판은 카테고리별 상위 ${ALL.length / DATA.categories.length}개 브랜드만 검사합니다. 순위권 밖 브랜드는 없다고 단정하지 않고 "못 찾음"으로 표시합니다. 언급률은 추천의 품질이나 구매 만족도가 아니며, 합의가 높아도 같은 출처를 본 결과일 수 있어 한 우물 지수를 함께 표시합니다. 흔들림 검증은 한 주 구간(${prevWeek} → ${weekStart})의 관찰이라 인과를 증명하지 않습니다.</p>
      <p>재현 명령은 <code>node scripts/collect.mjs</code>, <code>node scripts/collect-rankings.mjs</code>, <code>node scripts/collect-graph.mjs</code>, <code>node scripts/collect-questions.mjs</code>, <code>node scripts/build.mjs</code>, <code>node scripts/test.mjs</code>, <code>node scripts/verify.mjs</code>(원본 mentions/trials에서 전 지표 독립 재계산·화면 대조)입니다. API 키는 <code>.env</code>에서만 읽고 브라우저와 저장소에 넣지 않습니다. 수집 시각은 ${esc(DATA.collectedAt)}입니다.</p>
    </div>
  </section>


  <section id="metric-redundancy" aria-label="지표 중복 감사">
    <div class="sec-head">
      <h2>새 지표를 안 늘린 이유 — 언급 엔트로피는 편향도와 상관 ${entropyBiasCorr.toFixed(2)}로 같은 정보입니다</h2>
      <p>지표가 많다고 정보가 많은 것은 아닙니다. 언급 비중의 섀넌 엔트로피(0~1, 중앙값 ${entropyMedian.toFixed(2)})를 새 지표 후보로 계산해 기존 지표와 겹치는지 감사했더니, 편향도와 상관 <strong>${entropyBiasCorr.toFixed(2)}</strong>, 실효 AI 수와 <strong>${entropyEffCorr.toFixed(2)}</strong>로 사실상 같은 정보를 다른 이름으로 반복합니다. 그래서 이 작품은 엔트로피를 영수증에 추가하지 않았습니다. 기존 지표끼리도 합의도–실효 AI 수 ${consEffCorr.toFixed(2)}, 합의도–편향도 ${consBiasCorr.toFixed(2)}, 지지 AI–평균 언급률 ${supportMeanCorr.toFixed(2)}로 일부 겹치며, 버팀 점수는 이 겹침을 감안한 합성이라 단일 지표보다 판별력(AUC)이 높았던 것으로 읽습니다.</p>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="지표 상관 행렬 표 (좌우 스크롤 가능)"><table class="corr">
      <tr><th>지표 상관</th>${metricNames.map(n => `<th>${n}</th>`).join('')}</tr>
      ${metricNames.map(a => `<tr><th>${a}</th>${metricNames.map(b => `<td>${a === b ? '1.00' : metricCorr(a, b).toFixed(2)}</td>`).join('')}</tr>`).join('\n')}
    </table></div>
    <p class="hint" style="margin-top:12px">상관은 브랜드 ${ALL.length.toLocaleString('ko-KR')}개 전체에서 계산한 피어슨 상관입니다. 상관이 높다고 두 지표가 완전히 같다는 뜻은 아니지만, 영수증에 나란히 찍을 만큼 다른 질문에 답하지 않으면 독자의 주의만 나눕니다. 새 분석을 추가할 때마다 이 감사를 먼저 거칩니다.</p>
  </section>

  <section class="method" id="faq" aria-label="자주 묻는 질문">
    <h2>자주 묻는 질문</h2>
    <dl>
${faqHTML}
    </dl>
  </section>

  <section class="method" id="glossary" aria-label="지표 설명">
    <h2>바늘 읽는 법</h2>
    <p class="hint">영수증과 표에 나오는 지표 23개의 정의입니다. 필요할 때만 펼쳐 보세요.</p>
    <details class="fold"><summary>지표 23개 설명 펼치기</summary>
    <dl>
      <dt>언급률</dt><dd>최근 4주, 그 카테고리 질문에 그 AI가 답한 횟수 중 브랜드가 나온 비율입니다. GenRank.com API의 카테고리 매트릭스(mentions/trials)에서 가져왔습니다.</dd>
      <dt>합의도 (0~100)</dt><dd>100 × (1 − (최고 언급률 − 최저 언급률) ÷ (최고 + 최저)). 여섯 AI의 언급률이 고를수록 100에 가깝습니다.</dd>
      <dt>편향도 (0~100)</dt><dd>언급이 한 AI에 몰린 정도입니다. AI별 언급 비중의 허핀달 지수를 정규화했습니다. 한 AI가 전부 밀면 100, 여섯이 똑같이 밀면 0입니다.</dd>
      <dt>지지 AI</dt><dd>언급률 10% 이상인 AI 수입니다. 6곳 중 몇 곳이 이 브랜드를 실제로 꺼내는지 봅니다.</dd>
      <dt>무너짐 지수 (0~100)</dt><dd>가장 많이 민 AI 한 곳을 빼는 반사실 검사입니다. 뺐을 때 나머지 다섯 AI의 평균 언급률이 원래 평균보다 얼마나 줄어드는지를 비율로 표시합니다. 높을수록 한 AI가 사라지면 같이 무너지는 추천입니다.</dd>
      <dt>버팀 점수 (0~100)</dt><dd>합의도 40%, 지지 AI 비율 30%, 편향도 역방향 20%, 무너짐 지수 역방향 10%를 합친 비교용 점수입니다. 품질 점수가 아니라 여섯 AI 사이에서 얼마나 고르게 버티는지를 한 줄로 보기 위한 값입니다.</dd>
      <dt>가족 합의도·가족 지지</dt><dd>여섯 화면을 제공자 네 가족(Google·Naver·OpenAI·Anthropic)으로 접어 다시 잰 합의도와, 가족 평균 언급률 10% 이상인 가족 수(/4)입니다. 같은 회사의 두 화면이 같은 말을 하는 것을 독립된 합의로 세지 않기 위한 값입니다.</dd>
      <dt>실효 AI 수</dt><dd>언급 비중 허핀달 지수의 역수입니다. 여섯 AI가 똑같이 밀면 6.0, 한 AI가 전부 밀면 1.0입니다. "몇 곳만큼의 목소리에 기대는 추천인가"를 한 숫자로 보여줍니다.</dd>
      <dt>패널 가중 언급률</dt><dd>GenRank.com이 공개한 AI별 패널 가중치(models API)를 반영한 평균 언급률입니다. 단순 평균과 크게 다르면 가중치가 큰 AI 쪽으로 쏠린 추천입니다.</dd>
      <dt>동반자 그늘 지수</dt><dd>브랜드가 등장한 답변 중 동시언급 1위 파트너도 함께 등장한 비율(graph API)입니다. 90 이상이면 거의 항상 다른 이름 옆에 끼어 나오는 브랜드라 단독 추천인지 구분해야 합니다.</dd>
      <dt>합의 보정 순위</dt><dd>평균 언급률에 버팀 점수를 곱한 합의 보정 점수로 같은 카테고리 안에서 다시 줄 세운 순위입니다. 공식 순위와 크게 벌어지면 공식 점수와 고른 합의가 서로 다른 이야기를 하고 있다는 뜻입니다.</dd>
      <dt>통계적 동률 그룹</dt><dd>같은 카테고리에서 통합 언급률 차이가 이항 표준오차 기준 z값 1.96 미만이라 95% 수준에서 구분할 수 없는 브랜드들입니다. 순위가 갈려 있어도 측정으로는 동률이라는 뜻입니다.</dd>
      <dt>백분위</dt><dd>합의도가 전체 브랜드 중, 버팀 점수가 같은 카테고리 안에서 어느 위치인지입니다. 순위(공식 점수)와 합의(고름)가 다르다는 것을 보여줍니다.</dd>
      <dt>증거 등급</dt><dd>답변 횟수와 카테고리 질문 수로 나눈 높음·보통·낮음입니다. 질문이 6개 이하이거나 답변이 120회 미만이면 낮음으로 표시해, 표본이 적은 판정을 과장하지 않습니다.</dd>
      <dt>AI 제외 시뮬레이터</dt><dd>영수증에서 특정 AI를 끄면 남은 AI만으로 합의도·지지·평균 언급률을 즉시 다시 계산합니다. 한 AI를 믿지 않을 때 판정이 유지되는지 직접 확인할 수 있습니다.</dd>
      <dt>교차 확인율</dt><dd>특정 AI가 언급률 10% 이상으로 민 브랜드 중 다른 AI 3곳 이상도 지지한 비율입니다. 어느 AI에서 본 추천인지에 따라 의심 정도를 달리하기 위한 값입니다.</dd>
      <dt>독주 강도·킹메이커 지수</dt><dd>독주 강도는 브랜드마다 특정 AI 언급률이 나머지 다섯 평균을 넘는 만큼만 모아 전체 브랜드로 평균한 %p입니다. 킹메이커 지수는 그 AI를 빼고 평균 언급률로 카테고리를 다시 줄 세웠을 때 바뀌는 1위 수·5위권 이탈 수·평균 순위 이동으로, 세게 미는 AI와 순위판을 흔드는 AI를 구분합니다.</dd>
      <dt>절사 합의도</dt><dd>최고·최저 언급률을 뺀 네 AI로 다시 계산한 합의도입니다. 한 곳의 침묵(언급 0회)이 합의도를 무조건 0으로 만드는 효과를 분리해 보기 위한 값이며, 질문이 적은 카테고리일수록 원래 합의도와 차이가 큽니다.</dd>
      <dt>언급 1회당 점수·점수 역산</dt><dd>언급 1회당 점수는 공식 점수(score)를 총 언급 횟수로 나눈 값입니다. 점수 역산은 공식 점수를 AI별 언급 횟수 여섯 개로 선형 회귀(절편 없음)해 어느 AI의 언급 1회가 몇 점으로 환산되는지 추정한 것으로, 실제 점수 공식이 아니라 근사입니다. 공식 순위가 언급 횟수 순서와 왜 다른지 보기 위한 값입니다.</dd>
      <dt>한 우물 지수</dt><dd>카테고리 상위 출처 인용 중 1위 도메인의 비중입니다. 50 이상이면 여섯 AI의 합의가 같은 출처에서 왔을 가능성을 함께 봐야 합니다.</dd>
      <dt>증거량</dt><dd>영수증에는 언급 횟수, 답변 횟수, 통합 언급률의 Wilson 95% 구간을 함께 표시합니다. 구간이 넓으면 표본이 적어 판정을 덜 단정해야 합니다.</dd>
      <dt>순위 흔들림</dt><dd>rankings API의 지난주 순위(previous_rank)와 이번 주 순위의 차이입니다. 한 AI만 미는 브랜드일수록 크게 움직이는 것을 실측으로 확인했습니다.</dd>
      <dt>주의</dt><dd>합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI 추천 순위는 품질·판매 순위가 아닙니다. 이 계기판은 "AI들이 같은 말을 하는가"만 잽니다.</dd>
    </dl></details>
  </section>
</main>

<footer class="wrap foot">
  <p>출처: <a href="https://www.genrank.com/ko-kr/contest" target="_blank" rel="noopener">GenRank.com</a> · 데이터는 빌드 시점에 API로 수집해 저장했고, 새 주 측정이 나오면 다시 수집합니다.</p>
  <p id="footMeta">${stampText}<br>AI 패널: ${MODELS.map(m => esc(m.name)).join(', ')}</p>
</footer>
<script src="app.js?v=${ASSET_V}"></script>
</body>
</html>
`;

// 카테고리 개별 페이지. 모든 산출물을 메모리에서 다 만든 뒤에야 디스크에 쓴다:
// 렌더링 도중 죽어도 기존 index.html·c/가 반쯤 덮인 상태로 남지 않게.
const catAvg = new Map(DATA.categories.map(c => {
  const items = ALL.filter(x => x.cat.key === c.key);
  return [c.key, Math.round(items.reduce((a, x) => a + x.m.consensus, 0) / items.length)];
}));
// 카테고리 위치: 검색으로 착지한 방문자가 이 카테고리의 평균 합의도가
// 전체 72개와 같은 분야 안에서 어디쯤인지 바로 알 수 있게 순위를 찍는다.
// 순위는 화면에 표시되는 반올림 평균 기준, 동점은 같은 순위(경쟁 순위)다.
const catPosition = new Map(DATA.categories.map(c => {
  const mine = catAvg.get(c.key);
  const sameRoot = DATA.categories.filter(o => o.rootName === c.rootName);
  return [c.key, {
    overall: 1 + DATA.categories.filter(o => catAvg.get(o.key) > mine).length,
    rootRank: 1 + sameRoot.filter(o => catAvg.get(o.key) > mine).length,
    rootCount: sameRoot.length,
  }];
}));
// 카테고리 핵심 발견 카드: 표 전체를 읽기 전에 독주·합의·1위 착시를
// 카테고리 실측값으로 요약한다. 기준을 넘는 사례가 없는 카테고리(독주·
// 여섯 AI 합의 모두 다수)에서는 없다고 단정하지 않고, 가장 가까운 사례와
// 기준을 나란히 적어 카드가 과장하지 않게 한다.
function catFindingsHTML(cat, items, avg, soloInCat) {
  const receipt = x => `../../?brand=${encodeURIComponent(x.row.name)}&cat=${encodeURIComponent(cat.key)}`;
  const soloExample = [...soloInCat].sort((a, b) => b.m.topShare - a.m.topShare || b.m.totalM - a.m.totalM)[0]
    || items.filter(x => x.m.totalM >= 8).sort((a, b) => b.m.topShare - a.m.topShare || b.m.bias - a.m.bias)[0]
    || [...items].sort((a, b) => b.m.bias - a.m.bias)[0];
  const strictConsensus = items.filter(x => x.m.consensus >= 80 && x.m.support === 6 && Math.min(...x.m.rates) >= 0.3);
  // 기준 통과가 없으면 합의도만으로 고르지 않는다: 다 같이 거의 안 미는
  // 브랜드도 합의도는 높을 수 있어, 지지·합의도·최저 언급률 세 기준에
  // 얼마나 가까운지로 가장 가까운 사례를 고른다.
  const closeness = x => x.m.support / 6 + x.m.consensus / 100 + Math.min(Math.min(...x.m.rates) / 0.3, 1);
  const consensusExample = [...strictConsensus].sort((a, b) => b.m.mean - a.m.mean)[0]
    || [...items].sort((a, b) => closeness(b) - closeness(a) || b.m.mean - a.m.mean)[0];
  const minIdx = consensusExample.m.rates.indexOf(Math.min(...consensusExample.m.rates));
  const top1 = items[0], second = items[1];
  const z12 = tieZ(top1, second), tied12 = z12 < 1.96;
  const mentionMax = [...items].sort((a, b) => b.m.totalM - a.m.totalM || a.row.rank - b.row.rank)[0];
  const adjTop = items.find(x => x.adjRank === 1);
  const rankHeadline = top1.m.support < 5 ? `1위인데 지지 AI는 ${top1.m.support}/6뿐`
    : top1.m.consensus < 50 ? `1위인데 합의도는 ${top1.m.consensus}`
    : mentionMax.row.rank !== 1 ? '1위가 언급 최다는 아닙니다'
    : tied12 ? '1·2위는 통계적 동률'
    : top1.adjRank !== 1 ? `합의로 다시 세우면 ${top1.adjRank}위`
    : '이 1위는 비교적 단단합니다';
  const rankSolid = rankHeadline === '이 1위는 비교적 단단합니다';
  const expDist = expiryDistOf(items);
  const expShortPct = Math.round((expDist.hold + expDist.mid) / items.length * 100);
  const rankChecks = [
    tied12
      ? `2위 <a href="${receipt(second)}">${esc(second.row.name)}</a>와는 언급률 차이가 측정 오차 안이라 통계적 동률(z=${z12.toFixed(2)})입니다`
      : `2위 <a href="${receipt(second)}">${esc(second.row.name)}</a>와는 언급률 차이가 측정 오차 밖(z=${z12.toFixed(2)})입니다`,
    mentionMax.row.rank === 1
      ? `총 언급도 ${top1.m.totalM}회로 가장 많습니다`
      : `총 언급 최다는 <a href="${receipt(mentionMax)}">${esc(mentionMax.row.name)}</a> ${mentionMax.m.totalM}회(${mentionMax.row.rank}위)로 1위의 ${top1.m.totalM}회보다 많습니다`,
    top1.adjRank === 1
      ? '합의 보정 순위도 1위입니다'
      : `합의로 다시 세우면 ${top1.adjRank}위이고 보정 1위는 <a href="${receipt(adjTop)}">${esc(adjTop.row.name)}</a>입니다`,
  ].join('. ') + '.';
  return `<section id="key-findings" aria-label="${esc(cat.name)} 핵심 발견">
<h2>이 카테고리 핵심 발견</h2>
<p class="hint">표 전체를 읽기 전에 독주·합의·1위 착시·추천 유효기간 네 가지만 먼저 봅니다. 브랜드 이름을 누르면 검증 영수증으로 갑니다.</p>
<div class="solo-list">
<article class="solo" data-finding="solo"><div class="name">독주: ${soloInCat.length ? `${soloInCat.length}개 브랜드` : '기준을 넘는 브랜드 없음'}</div>
<div class="cat">기준: 한 AI 비중 50% 이상 · 지지 AI 2/6 이하 · 총 언급 8회 이상</div>
<div class="verdict"><span class="badge ${soloInCat.length ? 'b-red' : 'b-green'}">${soloInCat.length ? '한 AI만 밉니다' : '독주 아님'}</span> <a href="${receipt(soloExample)}">${esc(soloExample.row.name)}</a>(${soloExample.row.rank}위)는 전체 언급의 ${pct(soloExample.m.topShare)}(${soloExample.m.mentions[soloExample.m.topIdx]}/${soloExample.m.totalM}회)를 ${esc(MODELS[soloExample.m.topIdx].name)} 한 곳이 차지하고 지지 AI는 ${soloExample.m.support}/6, 무너짐 지수는 ${soloExample.m.fragility}입니다. ${soloInCat.length ? '그 AI 답변만 보고 정하면 다른 AI들은 동의하지 않았을 수 있습니다.' : '가장 쏠린 사례도 독주 기준에는 못 미칩니다.'}</div></article>
<article class="solo" data-finding="consensus"><div class="name">합의: ${strictConsensus.length ? `여섯 AI 합의 ${strictConsensus.length}개` : '여섯 AI 합의 없음'}</div>
<div class="cat">기준: 합의도 80 이상 · 지지 AI 6/6 · 최저 언급률 30% 이상 · 카테고리 평균 합의도 ${avg}(전체 ${avgConsensus})</div>
<div class="verdict"><span class="badge ${strictConsensus.length ? 'b-green' : 'b-amber'}">${strictConsensus.length ? '기준 통과' : '가장 가까운 사례'}</span> <a href="${receipt(consensusExample)}">${esc(consensusExample.row.name)}</a>(${consensusExample.row.rank}위)는 합의도 ${consensusExample.m.consensus}, 지지 AI ${consensusExample.m.support}/6, 평균 언급률 ${pct(consensusExample.m.mean)}이고 가장 덜 미는 AI(${esc(MODELS[minIdx].name)})는 ${pct(consensusExample.m.rates[minIdx])}입니다. ${strictConsensus.length ? '여섯 AI가 모두 실제로 꺼내는 브랜드입니다.' : consensusExample.m.consensus >= 80 && consensusExample.m.support < 6 ? '합의도만 높을 뿐 지지 AI가 적어, 다 같이 고르게 적게 미는 경우일 수 있습니다.' : '가장 가까운 사례도 여섯 AI 합의 기준에는 못 미칩니다.'}</div></article>
<article class="solo" data-finding="rank1"><div class="name">1위 착시: ${rankHeadline}</div>
<div class="cat">공식 1위 <a href="${receipt(top1)}">${esc(top1.row.name)}</a> · 합의도 ${top1.m.consensus} · 지지 AI ${top1.m.support}/6 · 편향도 ${top1.m.bias}</div>
<div class="verdict"><span class="badge ${rankSolid ? 'b-green' : 'b-amber'}">${rankSolid ? '비교적 단단' : '착시 주의'}</span> ${rankChecks}</div></article>
<article class="solo" data-finding="expiry" data-expiry-hold="${expDist.hold}" data-expiry-mid="${expDist.mid}" data-expiry-go="${expDist.go}"><div class="name">유효기간: 상위 ${items.length}개 중 ${expDist.hold}개가 이미 만료에 가까움</div>
<div class="cat">추천 유효기간 분포 — 이미 만료에 가까움 ${expDist.hold}개 · 다음 측정 전까지만 ${expDist.mid}개 · 다음 주 측정까지 ${expDist.go}개</div>
<div class="verdict"><span class="badge ${expDist.hold >= items.length / 2 ? 'b-red' : expDist.go >= items.length / 2 ? 'b-green' : 'b-amber'}">${expShortPct}%는 한 주를 온전히 못 버팀</span> 공식 1위 <a href="${receipt(top1)}">${esc(top1.row.name)}</a>의 유효기간은 ${expiryShortOf(top1.m)}입니다. 순위표에 올랐다는 것과 다음 주 측정에도 남아 있을 추천이라는 것은 다릅니다 — 결제 근거로 쓰기 전에 영수증의 유효기간 스탬프부터 보세요.</div></article>
</div>
</section>`;
}
const catPages = [];
for (const [catIdx, cat] of DATA.categories.entries()) {
  const items = ALL.filter(x => x.cat.key === cat.key);
  const avg = catAvg.get(cat.key);
  const soloInCat = items.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8);
  const mostConsensus = [...items].sort((a, b) => b.m.consensus - a.m.consensus || b.m.mean - a.m.mean)[0];
  const mostBiased = [...items].sort((a, b) => b.m.bias - a.m.bias)[0];
  const top1 = items[0];
  const top3 = items.slice(0, 3).map(x => x.row.name).join(', ');
  // 검색 결과에서 잘리지 않게 170자 안쪽으로: 상위 브랜드 이름이 길면 1위만 남긴다.
  let cdesc = `${cat.name} AI 추천 합의도: 상위 ${top3} 등 ${items.length}개 브랜드를 여섯 AI 언급률로 검사. 평균 합의도 ${avg}, 한 AI만 미는 브랜드 ${soloInCat.length}개. 출처 GenRank.com`;
  if (cdesc.length > 170)
    cdesc = `${cat.name} AI 추천 합의도: 1위 ${top1.row.name} 등 상위 ${items.length}개 브랜드를 여섯 AI 언급률로 검사. 평균 합의도 ${avg}, 한 AI만 미는 브랜드 ${soloInCat.length}개. 출처 GenRank.com`;
  // 카테고리 FAQ도 JSON-LD와 화면이 같은 배열에서 나온다(실측 수치 포함).
  const catFaq = [
    { q: `${cat.name}에서 여섯 AI가 가장 합의한 브랜드는 무엇인가요?`,
      a: `${mostConsensus.row.name}입니다. 합의도 ${mostConsensus.m.consensus}, 지지 AI ${mostConsensus.m.support}/6, 공식 순위 ${mostConsensus.row.rank}위입니다. 이 카테고리 평균 합의도는 ${avg}로 전체 평균 ${avgConsensus}와 ${avg >= avgConsensus ? '같거나 높습니다' : '비교하면 낮습니다'}.` },
    { q: `${cat.name} 1위는 여섯 AI가 다 미는 브랜드인가요?`,
      a: `공식 1위는 ${top1.row.name}이고 합의도 ${top1.m.consensus}, 지지 AI ${top1.m.support}/6, 편향도 ${top1.m.bias}입니다. 순위는 공식 점수, 합의는 AI들 사이의 고름이라, 1위라고 여섯 AI가 합의한 것은 아닙니다.` },
    { q: `${cat.name}에서 한 AI만 미는 브랜드가 있나요?`,
      a: soloInCat.length
        ? `${soloInCat.length}개 있습니다: ${soloInCat.map(x => `${x.row.name}(${MODELS[x.m.topIdx].name} 비중 ${pct(x.m.topShare)})`).join(', ')}. 이런 브랜드는 다음 주 순위가 크게 흔들릴 수 있어 사기 전에 다른 AI 의견과 대안을 같이 보세요.`
        : `상위 ${items.length}개 중 전체 언급의 절반 이상이 한 AI에서 나오고 지지 AI가 2곳 이하인 브랜드는 없습니다. 가장 쏠린 브랜드는 ${mostBiased.row.name}로 편향도 ${mostBiased.m.bias}입니다.` },
    { q: `${cat.name}에서 AI마다 1위로 미는 브랜드가 같은가요?`,
      a: (() => { const pc = topPickCats.find(c => c.cat.key === cat.key);
        return `여섯 AI의 1위 픽은 서로 다른 브랜드가 ${pc.distinct}개입니다(${pc.picks.map(p2 => `${p2.model.name} → ${p2.pick.row.name}`).join(', ')}). 공식 1위와 같은 픽을 낸 AI는 ${pc.picks.filter(p2 => p2.pick.row.rank === 1).length}/6곳입니다.`; })() },
    { q: `${cat.name} 합의도는 어떤 데이터로 재나요?`,
      a: `GenRank.com API의 카테고리 매트릭스에서 가져온 AI별 mentions/trials로 계산합니다. 측정 구간은 ${W.from_week}부터 ${W.to_week}까지 최근 4주, 질문 ${cat.questions}개에 여섯 AI가 답한 결과이며 브랜드 ${cat.brands}개 중 상위 ${items.length}개를 검사합니다.` },
  ];
  const rows = items.map(x => {
    const m = x.m, [vText, vCls] = verdict(m);
    const mv = x.row.prevRank == null ? '신규' : (x.row.prevRank - x.row.rank > 0 ? `▲${x.row.prevRank - x.row.rank}` : x.row.prevRank - x.row.rank < 0 ? `▼${x.row.rank - x.row.prevRank}` : '—');
    return `<tr><td>${x.row.rank}</td><td>${mv}</td><td class="bname"><a href="../../${brandPath(x)}">${esc(x.row.name)}</a></td><td><span class="badge ${vCls}">${vText}</span></td><td>${m.consensus}</td><td>${m.bias}</td><td>${m.support}/6</td><td>${m.robustScore}</td><td>${expiryShortOf(m)}</td><td>${m.fragility}</td><td>${m.effectiveAIs.toFixed(1)}</td><td>${m.familySupport}/4</td><td>${pct(m.mean)}</td><td class="rates">${m.rates.map(pct).join(' · ')}</td></tr>`;
  }).join('\n');
  const related = DATA.categories.filter(c => c.rootName === cat.rootName && c.key !== cat.key);
  // 내부링크: 같은 분야만이 아니라 평균 합의도가 비슷한 다른 분야 카테고리와
  // 이전·다음 카테고리까지 이어, 어느 페이지에서 들어와도 전체를 돌 수 있게 한다.
  const similar = DATA.categories.filter(c => c.rootName !== cat.rootName)
    .sort((a, b) => Math.abs(catAvg.get(a.key) - avg) - Math.abs(catAvg.get(b.key) - avg)).slice(0, 4);
  const prevCat = DATA.categories[(catIdx + DATA.categories.length - 1) % DATA.categories.length];
  const nextCat = DATA.categories[(catIdx + 1) % DATA.categories.length];
  const catTitle = `${cat.name} AI 추천 합의도 | AI 추천 편향 계기판`;
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(cat.name)} AI 추천 합의도 — 여섯 AI는 같은 브랜드를 미는가 | AI 추천 편향 계기판</title>
<meta name="description" content="${esc(cdesc)}">
<link rel="canonical" href="${BASE}c/${esc(cat.key)}/">
${socialMeta(catTitle, cdesc, `${BASE}c/${cat.key}/`, 'article',
  `\n<meta property="article:published_time" content="${DATA.collectedAt}">` +
  `\n<meta property="article:modified_time" content="${DATA.collectedAt}">` +
  `\n<meta property="article:section" content="${esc(cat.rootName)}">` +
  `\n<meta property="article:tag" content="${esc(cat.name)}">`)}
<link rel="stylesheet" href="../../style.css?v=${ASSET_V}">
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'BreadcrumbList',
  itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'AI 추천 편향 계기판', item: BASE },
    { '@type': 'ListItem', position: 2, name: cat.rootName, item: BASE + '#categories' },
    { '@type': 'ListItem', position: 3, name: cat.name, item: BASE + 'c/' + cat.key + '/' },
  ],
})}</script>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'ItemList',
  name: `${cat.name} 상위 브랜드 AI 추천 합의도`,
  numberOfItems: items.length,
  itemListOrder: 'https://schema.org/ItemListOrderAscending',
  itemListElement: items.map(x => ({
    '@type': 'ListItem', position: x.row.rank, name: x.row.name,
    url: BASE + brandPath(x),
    description: `공식 ${x.row.rank}위 · 합의도 ${x.m.consensus} · 편향도 ${x.m.bias} · 지지 AI ${x.m.support}/6 · ${verdict(x.m)[0]}`,
  })),
})}</script>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'FAQPage',
  mainEntity: catFaq.map(f => ({
    '@type': 'Question', name: f.q,
    acceptedAnswer: { '@type': 'Answer', text: f.a },
  })),
})}</script>
</head>
<body>
<a class="skip-link" href="#category-main">카테고리 표로 바로가기</a>
<header class="top"><div class="wrap">
<p class="kicker"><a href="../../">AI 추천 편향 계기판</a> · ${esc(cat.rootName)} · 출처: GenRank.com</p>
<h1>${esc(cat.name)}, 여섯 AI는 같은 브랜드를 미는가</h1>
<p class="lede" data-cat-avg-rank="${catPosition.get(cat.key).overall}" data-cat-root-rank="${catPosition.get(cat.key).rootRank}">AI가 ${esc(cat.name)}에서 추천한 브랜드, 사기 전에 검사하세요. 이 카테고리 평균 합의도는 <strong>${avg}</strong>로 전체 ${DATA.categories.length}개 카테고리 중 <strong>${catPosition.get(cat.key).overall}위</strong>, ${esc(cat.rootName)} 분야 ${catPosition.get(cat.key).rootCount}개 중 <strong>${catPosition.get(cat.key).rootRank}위</strong>입니다. 한 AI만 미는 브랜드는 <strong>${soloInCat.length}개</strong>이고, 가장 합의된 브랜드는 ${esc(mostConsensus.row.name)}(합의도 ${mostConsensus.m.consensus}), 가장 쏠린 브랜드는 ${esc(mostBiased.row.name)}(편향도 ${mostBiased.m.bias})입니다.</p>
<p class="meta">${stampText} · 질문 ${cat.questions}개 · 브랜드 ${cat.brands}개 중 상위 ${items.length}개 · <a href="${esc(cat.url)}" target="_blank" rel="noopener">GenRank.com 원본 순위</a></p>
<p class="hint" data-design-context>측정 설계 맥락: 이 카테고리는 질문 ${cat.questions}개(${cat.questions <= 8 ? '질문 적은 설계' : '질문 많은 설계'}) · 전체 브랜드 ${cat.brands.toLocaleString('ko-KR')}개 · 질문당 브랜드 풀 ${(cat.brands / cat.questions).toFixed(1)}개입니다. 질문당 풀이 클수록 평균 합의도가 낮게 나오는 경향이 있어, 다른 카테고리와 비교할 때는 <a href="../../#design-strata">설계 층화</a>와 <a href="../../#pool-per-question">질문당 브랜드 풀</a>을 함께 보세요.</p>
</div></header>
<main class="wrap" id="category-main">
${catFindingsHTML(cat, items, avg, soloInCat)}
<section aria-label="${esc(cat.name)} 브랜드 표">
<h2>${esc(cat.name)} 상위 브랜드 합의도·편향도</h2>
<p class="hint">브랜드 이름을 누르면 그 브랜드의 합의도 착지 페이지로 갑니다(영수증 검사·대안 비교 링크 포함). AI별 언급률은 ${MODELS.map(m => esc(m.name)).join(' · ')} 순서입니다.</p>
<div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr cat-table">
<tr><th>순위</th><th>지난주 대비</th><th>브랜드</th><th>판정</th><th>합의도</th><th>편향도</th><th>지지 AI</th><th>버팀 점수</th><th>추천 유효기간</th><th>무너짐 지수</th><th>실효 AI 수</th><th>가족 지지</th><th>평균 언급률</th><th>AI별 언급률</th></tr>
${rows}
</table></div>
${(() => { const pc = topPickCats.find(c => c.cat.key === cat.key); return `<h2 style="margin-top:26px">AI마다 1위로 미는 브랜드</h2>
<p class="hint">각 AI가 이 카테고리에서 언급률로 가장 세게 미는 브랜드입니다. 여섯 AI의 1위 픽은 서로 다른 브랜드가 <strong>${pc.distinct}개</strong>이고, 공식 1위와 같은 픽을 낸 AI는 ${pc.picks.filter(p2 => p2.pick.row.rank === 1).length}/6곳입니다. 전체 카테고리 비교는 <a href="../../#top-picks">AI별 1위 픽 불일치</a>에서 볼 수 있습니다.</p>
<div class="table-scroll" tabindex="0" role="region" aria-label="표 (좌우 스크롤 가능)"><table class="corr">
<tr><th>AI</th><th>1위 픽 브랜드</th><th>언급률(원본)</th><th>공식 1위와</th></tr>
${pc.picks.map(p2 => `<tr data-pick-model="${esc(p2.model.id)}" data-pick-brand="${esc(p2.pick.row.name)}"><th>${esc(p2.model.name)}</th><td><a href="../../${brandPath(p2.pick)}">${esc(p2.pick.row.name)}</a> (${p2.pick.row.rank}위)</td><td>${pct(p2.pick.m.rates[p2.i])} (${p2.pick.row.cells[p2.i].mentions}/${p2.pick.row.cells[p2.i].trials})</td><td>${p2.pick.row.rank === 1 ? '일치' : '다름'}</td></tr>`).join('\n')}
</table></div>`; })()}
${cat.questionTexts?.length ? `<h2 style="margin-top:26px">어떤 질문에 답하다 나온 추천인가</h2>
<p class="hint">questions API 기준 이 카테고리의 실제 질문입니다.</p>
<ul>${cat.questionTexts.map(q=>`<li>${esc(q)}</li>`).join('')}</ul>` : ''}
${cat.citations?.domains?.length ? `<h2 style="margin-top:26px">이 카테고리 답변의 근거 출처</h2>
<p class="hint">인용 API(citations) 기준 ${esc(cat.citations.weekStart)} 주, 가장 많이 인용된 도메인입니다.</p>
<ul>${cat.citations.domains.map(d=>`<li>${esc(d.domain)} — 인용 ${d.responses}회 · AI ${d.models}곳</li>`).join('')}</ul>` : ''}
<p class="hint" style="margin-top:14px">합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI 추천 순위는 품질·판매 순위가 아니며, 이 계기판은 "AI들이 같은 말을 하는가"만 잽니다.</p>
</section>
<section class="method" aria-label="${esc(cat.name)} 자주 묻는 질문">
<h2>${esc(cat.name)} 자주 묻는 질문</h2>
<dl>${catFaq.map(f => `<dt>${esc(f.q)}</dt><dd>${esc(f.a)}</dd>`).join('\n')}</dl>
<p class="hint">지표 읽는 법은 <a href="../../#faq">자주 묻는 질문</a>과 <a href="../../#shake">흔들림 검증</a>, <a href="../../#kingmaker">킹메이커 지수</a>, <a href="../../#silence">합의도 0의 함정</a>에서 실측 수치로 설명합니다.</p>
</section>
<section aria-label="${esc(cat.name)} 데이터 재현 경로">
<h2>이 페이지 숫자는 어디서 왔나</h2>
<p>전부 GenRank.com API v2 응답입니다. 이 카테고리(<code>${esc(cat.key)}</code>)에서는 <code>GET /categories/${esc(cat.key)}/matrix</code>(브랜드×AI mentions/trials — 합의도·편향도·지지·버팀의 원본), <code>GET /categories/${esc(cat.key)}/rankings</code>(공식 순위·지난주 순위·점수), <code>GET /categories/${esc(cat.key)}/graph</code>(동시언급), <code>GET /categories/${esc(cat.key)}/citations</code>(인용 출처), <code>GET /categories/${esc(cat.key)}/questions</code>(실제 질문 ${cat.questions}개)를 수집했습니다. 측정 구간은 ${W.from_week} ~ ${W.to_week}, 방법론 v${DATA.methodology}입니다. 원본 순위는 <a href="${esc(cat.url)}" target="_blank" rel="noopener">GenRank.com ${esc(cat.name)} 페이지</a>에서, 수집 파일 해시는 <a href="../../data/manifest.json">data/manifest.json</a>에서 대조할 수 있습니다. API 키는 브라우저에 넣지 않는 것이 API 문서 지침이라 수집 결과를 정적 데이터로 보여줍니다.</p>
</section>
<section aria-label="관련 카테고리">
${related.length ? `<h2>${esc(cat.rootName)}의 다른 카테고리</h2>
<div class="cat-group"><ul>${related.map(c => `<li><a href="../${esc(c.key)}/">${esc(c.name)}</a> <span class="cat-avg">평균 합의도 ${catAvg.get(c.key)}</span></li>`).join('')}</ul></div>` : ''}
<h2 style="margin-top:26px">평균 합의도가 비슷한 다른 분야 카테고리</h2>
<div class="cat-group"><ul>${similar.map(c => `<li><a href="../${esc(c.key)}/">${esc(c.rootName)} · ${esc(c.name)}</a> <span class="cat-avg">평균 합의도 ${catAvg.get(c.key)}</span></li>`).join('')}</ul></div>
<p><a href="../../#categories">전체 ${DATA.categories.length}개 카테고리 보기</a> · <a href="../../#overview">전체 ${ALL.length.toLocaleString('ko-KR')}개 브랜드 조망</a> · <a href="../../">브랜드 검사하기</a></p>
<nav aria-label="카테고리 이동"><p>이전 카테고리: <a href="../${esc(prevCat.key)}/">${esc(prevCat.name)}</a> · 다음 카테고리: <a href="../${esc(nextCat.key)}/">${esc(nextCat.name)}</a></p></nav>
</section>
</main>
<footer class="wrap foot">
<p>출처: <a href="https://www.genrank.com/ko-kr/contest" target="_blank" rel="noopener">GenRank.com</a> · 측정 ${W.from_week}~${W.to_week} · AI 패널: ${MODELS.map(m => esc(m.name)).join(', ')}</p>
</footer>
</body>
</html>
`;
  catPages.push([cat.key, html]);
}


// 브랜드 착지 페이지 1,440개: "{브랜드} AI 추천 합의도" 검색으로 바로
// 들어와 판정·원본 mentions/trials·대안을 읽고, 영수증 검사로 이어지는 길.
// 얇은 복제 페이지가 되지 않게 브랜드마다 실측 표·반사실·대안·질문을
// 그 브랜드 수치로 채우고, 지표는 data-* 속성으로도 찍어 verify.mjs가
// 원본 cells에서 독립 재계산해 전수 대조한다.
const brandPages = [];
for (const x of ALL) {
  const { cat, row, m } = x;
  const [vText, vCls] = verdict(m);
  const url = BASE + brandPath(x);
  const receipt = `../../../${receiptPath(x)}`;
  const catUrl = `../../../c/${cat.key}/`;
  const items = ALL.filter(y => y.cat.key === cat.key);
  const alts = items.filter(y => y !== x && y.m.robustScore > m.robustScore && y.m.support >= m.support)
    .sort((a, b) => b.m.robustScore - a.m.robustScore || b.m.mean - a.m.mean).slice(0, 3);
  // 내부링크: 동시언급 파트너·이웃 순위·같은 이름 다른 카테고리로 이어,
  // 검색으로 들어온 방문자가 한 페이지에서 끝나지 않게 한다. 파트너는
  // 같은 카테고리 상위 20개 안에 있을 때만 링크한다(없는 페이지로 보내지 않음).
  const partnerLinks = (row.partners || []).map(p2 => {
    const target = items.find(y => y.row.slug === p2.slug);
    return target ? `<a href="../${encodeURIComponent(target.row.slug)}/">${esc(p2.name)}</a>(${p2.answers}회)` : `${esc(p2.name)}(${p2.answers}회)`;
  });
  const neighbors = items.filter(y => y !== x && Math.abs(y.row.rank - row.rank) <= 2)
    .sort((a, b) => a.row.rank - b.row.rank);
  const sameName = ALL.filter(y => y !== x && y.row.name === row.name);
  // 이 브랜드를 카테고리 1위 픽으로 미는 AI: AI별 언급률 최대 브랜드가
  // 이 브랜드인 AI 목록(동률이면 공식 순위 앞선 쪽, 루트 1위 픽 분석과 동일 기준).
  const pickers = MODELS.filter((model, i) => {
    const best = Math.max(...items.map(y => y.m.rates[i]));
    return items.filter(y => y.m.rates[i] === best).sort((a, b) => a.row.rank - b.row.rank)[0] === x;
  });
  // 카테고리 안 버팀 위치: 공식 순위와 나란히 놓아 "순위는 높은데 버팀은
  // 아래" 같은 어긋남을 막대 하나로 보이게 한다(동점은 같은 위치).
  const robustCatRank = 1 + items.filter(y => y.m.robustScore > m.robustScore).length;
  const robustBarPct = Math.round((items.length - robustCatRank + 1) / items.length * 100);
  const prevText = row.prevRank == null ? '지난주 순위권 밖(신규 진입)' : `지난주 ${row.prevRank}위 → 이번 주 ${row.rank}위`;
  // 행동 가이드 단계·추천 유효기간: 검색으로 착지한 방문자도 영수증까지
  // 가지 않고 "언제까지 믿을 추천인가"를 먼저 보게 한다. 단계 판정은
  // app.js decisionGuide와 같은 임계값이며(신호 위험은 지지·가족·한 AI
  // 의존 세 신호만 fail이 될 수 있어 m 필드만으로 재현된다), 문구도
  // app.js guide.expiry와 동일하게 유지하고 verify.mjs가 전수 대조한다.
  const guideLevel = guideLevelOf(m);
  const guideExpiry = guideLevel === 'go'
    ? '다음 주 측정까지 — 지지 5곳 이상이라 한 주 뒤에도 남아 있을 가능성이 큽니다. 보관함에 넣고 새 측정에서 다시 찍으세요.'
    : guideLevel === 'hold'
      ? '이미 만료에 가깝습니다 — 지지가 약해 다음 측정에서 사라질 수 있는 추천입니다. 지금 결제 근거로 쓰지 마세요.'
      : '다음 측정 전까지만 — 판정이 경계에 있어 한 주 뒤 순위가 흔들릴 수 있습니다. 급하지 않다면 보관함에서 재검사하세요.';
  let bdesc = `${row.name} AI 추천 합의도 ${m.consensus} · ${vText}. ${cat.name} 공식 ${row.rank}위, 지지 AI ${m.support}/6, 편향도 ${m.bias}, 가장 많이 민 AI는 ${MODELS[m.topIdx].name}(비중 ${pct(m.topShare)}). GenRank.com 실측 ${m.totalM}/${m.trials}회.`;
  if (bdesc.length > 170) bdesc = `${row.name} AI 추천 합의도 ${m.consensus} · ${vText}. ${cat.name} ${row.rank}위, 지지 AI ${m.support}/6, 편향도 ${m.bias}. 출처 GenRank.com`;
  const brandFaq = [
    { q: `${row.name}은 여섯 AI가 합의한 추천인가요?`,
      a: `판정은 "${vText}"입니다. 합의도 ${m.consensus}, 지지 AI ${m.support}/6, 가족 지지 ${m.familySupport}/4, 실효 AI 수 ${m.effectiveAIs.toFixed(1)}곳입니다. ${cat.name} 공식 순위는 ${row.rank}위(합의 보정 순위 ${x.adjRank}위)이며, 순위는 공식 점수, 합의는 AI들 사이의 고름이라 서로 다른 질문입니다.` },
    { q: `${row.name}을 가장 많이 미는 AI는 어디인가요?`,
      a: `${MODELS[m.topIdx].name}로 전체 언급 ${m.totalM}회 중 ${m.mentions[m.topIdx]}회(${pct(m.topShare)})를 차지합니다. 이 AI를 빼면 나머지 다섯의 평균 언급률은 ${pct(m.mean)}에서 ${pct(m.restMean)}로 줄고(무너짐 지수 ${m.fragility}), 지지 AI는 ${m.restSupport}/5가 남습니다.` },
    { q: `${row.name} 합의도는 어떤 데이터로 재나요?`,
      a: `GenRank.com API 매트릭스의 AI별 mentions/trials(${m.totalM}/${m.trials}회)로 계산합니다. 측정 구간은 ${W.from_week}부터 ${W.to_week}까지 최근 4주, ${cat.name} 질문 ${cat.questions}개에 여섯 AI가 답한 결과입니다. 합의도가 높다고 좋은 제품이라는 뜻은 아닙니다.` },
  ];
  // 교차검증 질문: 검색으로 들어온 방문자가 영수증까지 가지 않아도 다른
  // AI에 붙여넣을 중립 질문을 바로 복사하게 한다(app.js crossCheckPrompt와 동일 문구).
  const crossPrompt = [
    cat.questionTexts?.[0] ? `먼저 이 질문에 답해 주세요: ${cat.questionTexts[0]}` : '먼저, 제가 사려는 종류에서 추천할 만한 브랜드를 순위 없이 몇 개만 꼽아 주세요.',
    `그다음, "${row.name}"라는 브랜드를 아는지, 위 추천에 넣을 만한지, 넣지 않는다면 이유가 무엇인지 알려 주세요.`,
    '장점과 단점을 각각 근거와 함께 적고, 비슷한 가격대의 대안도 하나만 꼽아 주세요.',
    '확실하지 않은 내용은 확실하지 않다고 표시해 주세요.',
  ].join('\n');
  const aiRows = MODELS.map((model, i) =>
    `<tr data-model="${esc(model.id)}" data-mentions="${row.cells[i].mentions}" data-trials="${row.cells[i].trials}"><td>${esc(model.name)}</td><td>${esc(model.provider)}</td><td>${row.cells[i].mentions}/${row.cells[i].trials}</td><td>${pct(m.rates[i])}</td><td>${m.rates[i] >= 0.10 ? '지지' : '—'}</td></tr>`).join('\n');
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(row.name)} AI 추천 합의도 ${m.consensus} — ${esc(cat.name)} ${row.rank}위, ${vText} | AI 추천 편향 계기판</title>
<meta name="description" content="${esc(bdesc)}">
<link rel="canonical" href="${url}">
${socialMeta(`${row.name} AI 추천 합의도 ${m.consensus} | AI 추천 편향 계기판`, bdesc, url, 'article',
  `\n<meta property="article:published_time" content="${DATA.collectedAt}">` +
  `\n<meta property="article:modified_time" content="${DATA.collectedAt}">` +
  `\n<meta property="article:section" content="${esc(cat.rootName)} · ${esc(cat.name)}">` +
  `\n<meta property="article:tag" content="${esc(row.name)}">`)}
<link rel="stylesheet" href="../../../style.css?v=${ASSET_V}">
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'BreadcrumbList',
  itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'AI 추천 편향 계기판', item: BASE },
    { '@type': 'ListItem', position: 2, name: cat.name, item: BASE + 'c/' + cat.key + '/' },
    { '@type': 'ListItem', position: 3, name: row.name, item: url },
  ],
})}</script>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'FAQPage',
  mainEntity: brandFaq.map(f => ({
    '@type': 'Question', name: f.q,
    acceptedAnswer: { '@type': 'Answer', text: f.a },
  })),
})}</script>
</head>
<body>
<a class="skip-link" href="#brand-main">브랜드 판정으로 바로가기</a>
<header class="top"><div class="wrap">
<p class="kicker"><a href="../../../">AI 추천 편향 계기판</a> · <a href="${catUrl}">${esc(cat.rootName)} · ${esc(cat.name)}</a> · 출처: GenRank.com</p>
<h1>${esc(row.name)}, 여섯 AI는 같은 말을 하는가</h1>
<p class="lede"><span class="badge ${vCls}">${vText}</span> <strong>합의도 ${m.consensus}</strong> · 지지 AI ${m.support}/6 · 편향도 ${m.bias} · ${esc(cat.name)} 공식 ${row.rank}위(합의 보정 ${x.adjRank}위). 가장 많이 민 AI는 ${esc(MODELS[m.topIdx].name)}로 전체 언급의 ${pct(m.topShare)}를 차지합니다.</p>
<p class="meta">${stampText} · ${prevText} · 원본 언급 ${m.totalM}/${m.trials}회 · <a href="${esc(cat.url)}" target="_blank" rel="noopener">GenRank.com 원본 순위</a></p>
<p class="expiry-stamp"><strong>추천 유효기간:</strong> ${guideExpiry}</p>
<p class="hero-cta"><a class="hero-btn" href="${receipt}">구매 전 검증 영수증 찍기 →</a><span class="hero-cta-note">다음 행동·위험 신호·대안 비교·AI 제외 시뮬레이터까지 한 장으로</span></p>
</div></header>
<main class="wrap" id="brand-main">
<section aria-label="${esc(row.name)} 판정 근거">
<article class="receipt brand-landing" data-brand="${esc(row.name)}" data-cat="${esc(cat.key)}" data-rank="${row.rank}" data-consensus="${m.consensus}" data-bias="${m.bias}" data-support="${m.support}" data-robust="${m.robustScore}" data-fragility="${m.fragility}" data-effective="${m.effectiveAIs.toFixed(1)}" data-family-support="${m.familySupport}" data-family-consensus="${m.familyConsensus}" data-adj-rank="${x.adjRank}" data-total-mentions="${m.totalM}" data-total-trials="${m.trials}" data-pickers="${pickers.length}" data-rel-support="${relSupportOf.get(x)}" data-robust-cat-rank="${robustCatRank}" data-guide-level="${guideLevel}">
<h2>판정 근거 — 원본 mentions/trials</h2>
<div class="table-scroll" tabindex="0" role="region" aria-label="AI별 언급 표 (좌우 스크롤 가능)"><table class="corr">
<tr><th>AI</th><th>제공자</th><th>mentions/trials</th><th>언급률</th><th>지지(10% 이상)</th></tr>
${aiRows}
</table></div>
<div class="pos-bar-wrap"><p class="pos-bar-label">카테고리 안 버팀 위치 <strong>${robustCatRank}/${items.length}번째</strong> (공식 순위 ${row.rank}위와 나란히 보세요 — 어긋날수록 순위가 합의보다 앞선 경우입니다)</p><div class="pos-bar" role="img" aria-label="${esc(cat.name)} 상위 ${items.length}개 중 버팀 점수 ${robustCatRank}번째"><span style="width:${robustBarPct}%"></span></div></div>
<ul class="brand-facts">
<li>평균 언급률 ${pct(m.mean)} · 통합 언급률 ${pct(m.pooledRate)}(Wilson 95% 구간 ${pct(m.ciLow)}~${pct(m.ciHigh)}) · 답변 ${row.answers}회에 등장</li>
<li>버팀 점수 ${m.robustScore} · 무너짐 지수 ${m.fragility}(${esc(MODELS[m.topIdx].name)}를 빼면 평균 언급률 ${pct(m.mean)} → ${pct(m.restMean)}, 지지 ${m.restSupport}/5)</li>
<li>1위 픽: ${pickers.length ? `여섯 AI 중 ${pickers.length}곳(${pickers.map(mm => esc(mm.name)).join(', ')})이 이 카테고리에서 이 브랜드를 언급률 1위로 밉니다` : '이 카테고리에서 이 브랜드를 언급률 1위로 미는 AI는 없습니다'}</li>
<li>상대 지지 ${relSupportOf.get(x)}/6: ${esc(cat.name)} 카테고리 평균 언급률 이상으로 미는 AI 수입니다. 고정 기준선 지지 ${m.support}/6과 다르면, 카테고리 넓이 때문에 지지 숫자가 왜곡된 경우이니 상대 지지를 함께 보세요</li>
<li>독립 목소리: 가족 합의도 ${m.familyConsensus} · 가족 지지 ${m.familySupport}/4 · 실효 AI 수 ${m.effectiveAIs.toFixed(1)}곳 (여섯 화면, 네 가족)</li>
${partnerLinks.length ? `<li>같이 언급되는 브랜드: ${partnerLinks.join(' · ')}</li>` : ''}
</ul>
${worksheetHTML(x)}
${alts.length ? `<h2>같은 카테고리에서 더 버티는 대안</h2>
<ul>${alts.map(y => `<li><a href="../${encodeURIComponent(y.row.slug)}/">${esc(y.row.name)}</a> — 합의도 ${y.m.consensus} · 지지 ${y.m.support}/6 · 버팀 ${y.m.robustScore} (공식 ${y.row.rank}위)</li>`).join('\n')}</ul>` : `<p class="hint">같은 카테고리 상위 ${items.length}개 중 버팀 점수와 지지가 모두 이 브랜드보다 높은 대안은 없습니다. 그래도 가격·실사용 후기는 AI 합의와 별개로 확인하세요.</p>`}
${neighbors.length ? `<h2>이웃 순위 브랜드</h2>
<ul>${neighbors.map(y => `<li><a href="../${encodeURIComponent(y.row.slug)}/">${esc(y.row.name)}</a> — 공식 ${y.row.rank}위 · 합의도 ${y.m.consensus} · 지지 ${y.m.support}/6 · ${verdict(y.m)[0]}</li>`).join('\n')}</ul>` : ''}
${sameName.length ? `<h2>같은 이름, 다른 카테고리</h2>
<p class="hint">같은 이름도 묻는 맥락이 바뀌면 판정이 바뀝니다.</p>
<ul>${sameName.map(y => `<li><a href="../../${esc(y.cat.key)}/${encodeURIComponent(y.row.slug)}/">${esc(y.cat.name)}의 ${esc(y.row.name)}</a> — 공식 ${y.row.rank}위 · 합의도 ${y.m.consensus} · 지지 ${y.m.support}/6</li>`).join('\n')}</ul>` : ''}
<h2>다른 AI에게 직접 물어보기</h2>
<p class="hint">아래 중립 교차검증 질문을 복사해 평소 쓰는 AI에 붙여넣으세요. 돌아온 답변은 <a href="../../../#paste-audit">AI 답변 붙여넣기 검사</a>로 다시 판정할 수 있습니다.</p>
<pre class="cross-prompt" id="crossPrompt">${esc(crossPrompt)}</pre>
<p><button type="button" class="share-btn" id="crossCopy">교차검증 질문 복사</button> <span class="hint" id="crossCopyStatus" role="status"></span></p>
<script>document.getElementById('crossCopy')?.addEventListener('click', async e => { const t = document.getElementById('crossPrompt')?.textContent || ''; const st = document.getElementById('crossCopyStatus'); try { await navigator.clipboard.writeText(t); e.target.textContent = '복사됨 ✓'; if (st) st.textContent = '다른 AI에 붙여넣으세요.'; } catch { if (st) st.textContent = '복사 실패 — 위 질문을 직접 선택해 복사해 주세요.'; } });</script>
<p><a href="${catUrl}">${esc(cat.name)} 전체 ${items.length}개 브랜드 표</a> · <a href="../../../#overview">전체 ${ALL.length.toLocaleString('ko-KR')}개 브랜드 조망</a> · <a href="../../../">다른 브랜드 검사하기</a></p>
</article>
</section>
<section class="method" aria-label="${esc(row.name)} 자주 묻는 질문">
<h2>${esc(row.name)} 자주 묻는 질문</h2>
<dl>${brandFaq.map(f => `<dt>${esc(f.q)}</dt><dd>${esc(f.a)}</dd>`).join('\n')}</dl>
<p class="hint">합의도가 높다고 좋은 제품이라는 뜻은 아닙니다. AI 추천 순위는 품질·판매 순위가 아니며, 이 계기판은 "AI들이 같은 말을 하는가"만 잽니다. 지표 읽는 법은 <a href="../../../#faq">자주 묻는 질문</a>과 <a href="../../../#glossary">바늘 읽는 법</a>에 있습니다.</p>
</section>
</main>
<footer class="wrap foot">
<p>출처: <a href="https://www.genrank.com/ko-kr/contest" target="_blank" rel="noopener">GenRank.com</a> · 측정 ${W.from_week}~${W.to_week} · AI 패널: ${MODELS.map(mm => esc(mm.name)).join(', ')}</p>
</footer>
</body>
</html>
`;
  brandPages.push([cat.key, row.slug, html]);
}

// 영어 랜딩: GenRank는 글로벌 서비스라 영어 검색·공유 진입점을 만든다.
// 숫자는 한국어 본문과 같은 실측 변수를 그대로 쓴다(번역본이 따로 놀지 않게).
const enDesc = `Not a ranking — a return-window check for AI recommendations. Before you pay, see whether six AIs agree or one AI is pushing alone, with a pre-purchase receipt, next action, and recommendation expiry. Measured on ${ALL.length.toLocaleString('ko-KR')} brands in ${DATA.categories.length} categories from GenRank.com API data. ${Math.round((expiryDistOf(ALL).hold + expiryDistOf(ALL).mid) / ALL.length * 100)}% of ranked recommendations do not survive a full week (expiry: ${expiryDistOf(ALL).hold} near expiry, ${expiryDistOf(ALL).mid} until next measurement, ${expiryDistOf(ALL).go} until next week).`;
const enHTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI Recommendation Bias Meter — check before you buy</title>
<meta name="description" content="${esc(enDesc)}">
<link rel="canonical" href="${BASE}en/">
<link rel="alternate" hreflang="ko" href="${BASE}">
<link rel="alternate" hreflang="en" href="${BASE}en/">
<link rel="alternate" hreflang="x-default" href="${BASE}">
${socialMeta('AI Recommendation Bias Meter — check before you buy', enDesc, BASE + 'en/', 'website', '', { locale: 'en_US', siteName: 'AI Recommendation Bias Meter', alt: `AI Recommendation Bias Meter — not a ranking, a return-window check. ${Math.round((expiryDistOf(ALL).hold + expiryDistOf(ALL).mid) / ALL.length * 100)}% of ${ALL.length.toLocaleString('ko-KR')} brands do not survive a full week; source GenRank.com` })}
<link rel="stylesheet" href="../style.css?v=${ASSET_V}">
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'FAQPage',
  mainEntity: [
    { '@type': 'Question', name: 'Does high consensus mean a good product?',
      acceptedAnswer: { '@type': 'Answer', text: `No. Consensus only measures whether the six AIs say the same thing; it is not a quality or sales ranking. Average consensus is ${avgConsensus}, and only ${consensusList.length} brands are pushed by all six AIs at 30% or more.` } },
    { '@type': 'Question', name: 'Where does the data come from?',
      acceptedAnswer: { '@type': 'Answer', text: `Every number comes from the GenRank.com API v2 (models, categories, matrix, rankings, graph, citations, questions), collected into static data so no API key reaches the browser. Measurement window ${W.from_week} to ${W.to_week}, methodology v${DATA.methodology}.` } },
  ],
})}</script>
</head>
<body>
<header class="top"><div class="wrap">
<p class="kicker">GENRANK.COM · Source: GenRank.com · <a href="../">한국어</a></p>
<h1>AI Recommendation Bias Meter</h1>
<p class="lede"><strong>Not a ranking. A return-window check for AI recommendations.</strong> An AI recommended a brand — do the other five agree, is it one AI pushing alone, or an echo from the same company? We measure agreement and bias across six AIs (${MODELS.map(m => esc(m.name)).join(', ')}) for ${ALL.length.toLocaleString('ko-KR')} brands in ${DATA.categories.length} categories, using GenRank.com API data (${W.from_week} to ${W.to_week}), and answer with a pre-purchase receipt, a next action, and a recommendation expiry.</p>
<form class="hero-check" action="../" method="get" role="search">
<label class="sr-only" for="enBrand">Brand name to check</label>
<input id="enBrand" name="brand" type="search" placeholder="Brand name — e.g. Lego" autocomplete="off" enterkeyhint="search">
<button type="submit">Check in 10s</button>
</form>
<p class="hero-cta"><a class="hero-btn" href="../#checker">Check a brand (Korean UI) →</a><a class="hero-btn hero-btn-alt" href="../#paste-audit">Paste an AI answer</a></p>
<p class="meta">${Math.round((expiryDistOf(ALL).hold + expiryDistOf(ALL).mid) / ALL.length * 100)}% of recommendations expire within a week · average consensus ${avgConsensus} · ${solo.length} brands pushed by a single AI · measurement ${W.from_week} ~ ${W.to_week} · methodology v${DATA.methodology}</p>
</div></header>
<main class="wrap">
<section aria-label="Key findings">
<h2>Key findings (measured, not invented)</h2>
<ul class="brand-facts">
<li><strong>Most recommendations expire within a week.</strong> Of ${ALL.length.toLocaleString('ko-KR')} ranked brands, ${expiryDistOf(ALL).hold} are already near expiry, ${expiryDistOf(ALL).mid} last only until the next measurement, and just ${expiryDistOf(ALL).go} (${Math.round(expiryDistOf(ALL).go / ALL.length * 100)}%) hold until next week's measurement. Every receipt stamps this expiry next to the next action — a ranking never tells you that.</li>
<li><strong>Single-AI pushes wobble about 8x more.</strong> Brands pushed by one AI moved ${soloAbs.toFixed(1)} ranks on average the next week, versus ${consAbs.toFixed(2)} ranks for six-AI consensus brands.</li>
<li><strong>#1 and #2 are usually a statistical tie.</strong> In ${tie12} of ${DATA.categories.length} categories, the top two brands are indistinguishable within measurement error.</li>
<li><strong>The official rank is not a mention count.</strong> In ${mentionInversions.length} of ${scorePairs.length.toLocaleString('ko-KR')} adjacent pairs (${Math.round(mentionInversions.length / scorePairs.length * 100)}%), the higher-ranked brand was mentioned fewer times. Which AI pushes a brand changes its score.</li>
<li><strong>Six screens, four families.</strong> Google and Naver each appear twice, so "six AIs agree" can be four independent voices agreeing.</li>
<li><strong>Removing one AI reshuffles the board.</strong> Dropping ${esc(kingByTop1.model.name)} changes the #1 brand in ${kingByTop1.top1Changed} of ${DATA.categories.length} categories.</li>
<li><strong>Ask six AIs for #1, get about three answers.</strong> All six top picks match in only ${pickUnanimous} of ${DATA.categories.length} categories, with ${pickDistinctAvg.toFixed(2)} distinct #1 picks per category on average. Comparing each AI's top-5 list, two AIs share only ${top5Overall.toFixed(2)} of 5 brands on average.</li>
<li><strong>The top is sticky, the bottom churns.</strong> ${top1Kept} of ${DATA.categories.length} previous #1 brands kept #1 this week, while only ${persistLow.still} of ${persistLow.denom} brands ranked 16-20 last week are still in the top 20.</li>
<li><strong>Verdicts can hinge on a single mention.</strong> For ${borderFlipBrands.size} of ${ALL.length.toLocaleString('ko-KR')} brands, one more or one fewer mention in a borderline cell would flip the verdict wording — which is why every receipt shows raw mentions/trials.</li>
<li><strong>The heaviest AI pushes the coldest.</strong> ${esc(weightHeaviest.model.name)} carries the largest panel weight (${weightHeaviest.model.weight}) yet is the sole lowest-mentioning AI for ${weightHeaviest.soleMin} of ${ALL.length.toLocaleString('ko-KR')} brands; ranking by weighted mention rate disagrees with the official #1 in ${weightedTopVsOfficial} of ${DATA.categories.length} categories.</li>
<li><strong>AIs cite the ranking site itself.</strong> genrank.com is the #${selfCiteRank} most-cited domain (${selfCite.responses.toLocaleString('ko-KR')} citations across ${selfCite.cats} of ${DATA.categories.length} categories), so part of the measured consensus may be an echo of the ranking itself.</li>
<li><strong>Our composite score actually discriminates.</strong> Asked to separate the ${aucPos} brands that moved 3+ ranks from the ${aucNeg.toLocaleString('ko-KR')} that did not, the robustness score reaches AUC ${aucRows[0].auc.toFixed(3)} (0.5 is a coin flip), ahead of every single indicator — consensus alone manages only ${aucRows.find(r => r.label.startsWith('합의도')).auc.toFixed(3)}.</li>
<li><strong>The official rank is a mention-volume rank, not a consensus rank.</strong> Within categories, the Spearman correlation between official rank and mean mention rate averages ${spearmanRows[0].mean.toFixed(2)}, but only ${spearmanRows[3].mean.toFixed(2)} for consensus; in ${Math.round(consInvPairs / consAllPairs * 100)}% of same-category brand pairs, the higher-ranked brand has the lower consensus.</li>
<li><strong>Evidence comes from few kinds of sources.</strong> The Shannon diversity of citation source types has a median of ${citeEntropyMedian.norm.toFixed(2)} (normalized), an effective ${citeEffMedian.toFixed(1)} source types per category, and it is essentially uncorrelated with consensus (r = ${citeEntropyCorr.toFixed(2)}).</li>
</ul>
<p>Every brand gets a "pre-purchase verification receipt": per-AI mention rates with raw mentions/trials, consensus, bias, supporting AIs, a counterfactual fragility index (what happens if the loudest AI is removed), stronger alternatives, a plain-language next action, and a recommendation expiry stamp. Consensus is not quality — this meter only checks whether AIs say the same thing.</p>
<h2>Frequently asked questions</h2>
<dl>
<dt>Does high consensus mean a good product?</dt>
<dd>No. Consensus only measures whether the six AIs say the same thing; it is not a quality or sales ranking. Average consensus is ${avgConsensus}, and only ${consensusList.length} brands are pushed by all six AIs at 30% or more.</dd>
<dt>Where does the data come from?</dt>
<dd>Every number comes from the GenRank.com API v2 (models, categories, matrix, rankings, graph, citations, questions), collected into static data so no API key reaches the browser. Measurement window ${W.from_week} to ${W.to_week}, methodology v${DATA.methodology}.</dd>
<dt>Can I download the data?</dt>
<dd>Yes: <a href="../data/brands.csv" download>brand metrics CSV</a>, <a href="../data/brands.json" download>brand metrics JSON</a>, and <a href="../data/categories.json" download>category aggregates JSON</a> are regenerated on every build and cross-checked row by row against the raw mentions/trials.</dd>
</dl>
<p><a href="../">Open the meter</a> · <a href="../#overview">All ${ALL.length.toLocaleString('ko-KR')} brands at a glance</a> · <a href="https://www.genrank.com" target="_blank" rel="noopener">GenRank.com</a></p>
</section>
</main>
<footer class="wrap foot"><p>Source: GenRank.com · Panel: ${MODELS.map(m => esc(m.name)).join(', ')}</p></footer>
</body>
</html>
`;

// 전체 지표 CSV: 심사·재현용 다운로드. 화면 지표와 AI별 원본 mentions/trials를
// 한 행에 담아, 스프레드시트만으로 합의도 공식을 다시 계산할 수 있게 한다.
const csvCell = v => { const t = String(v ?? ''); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
const brandsCSV = [
  ['category_key', 'category', 'root', 'rank', 'prev_rank', 'brand', 'slug', 'score', 'verdict',
   'consensus', 'bias', 'support', 'robust', 'fragility', 'effective_ais', 'family_support',
   'family_consensus', 'adj_rank', 'total_mentions', 'total_trials', 'mean_rate', 'jack_min', 'jack_max', 'jack_range', 'pareto', 'guide_level', 'expiry',
   ...MODELS.flatMap(m => [`${m.id}_mentions`, `${m.id}_trials`])].join(','),
  ...ALL.map(x => [x.cat.key, x.cat.name, x.cat.rootName, x.row.rank, x.row.prevRank ?? '', x.row.name,
    x.row.slug, x.row.score, verdict(x.m)[0], x.m.consensus, x.m.bias, x.m.support, x.m.robustScore,
    x.m.fragility, x.m.effectiveAIs.toFixed(2), x.m.familySupport, x.m.familyConsensus, x.adjRank,
    x.m.totalM, x.m.trials, x.m.mean.toFixed(4), x.m.jackMin, x.m.jackMax, x.m.jackRange, paretoSet.has(x) ? 1 : 0, guideLevelOf(x.m), expiryShortOf(x.m),
    ...x.row.cells.flatMap(c => [c.mentions, c.trials])].map(csvCell).join(',')),
].join('\n') + '\n';

// 전체 지표 JSON: CSV와 같은 행을 기계가 읽기 쉬운 형태로. 메타데이터에
// 측정 구간·수집 시각·출처를 넣어 파일만 받아도 맥락이 따라간다.
const brandsJSON = JSON.stringify({
  source: 'GenRank.com',
  title: 'AI 추천 편향 계기판 — 브랜드 지표',
  window: DATA.window, collectedAt: DATA.collectedAt, methodology: DATA.methodology,
  models: MODELS.map(m => ({ id: m.id, name: m.name, provider: m.provider, weight: m.weight })),
  brands: ALL.map(x => ({
    categoryKey: x.cat.key, category: x.cat.name, root: x.cat.rootName,
    rank: x.row.rank, prevRank: x.row.prevRank, brand: x.row.name, slug: x.row.slug,
    score: x.row.score, verdict: verdict(x.m)[0],
    consensus: x.m.consensus, bias: x.m.bias, support: x.m.support,
    robust: x.m.robustScore, fragility: x.m.fragility,
    effectiveAIs: Number(x.m.effectiveAIs.toFixed(2)),
    familySupport: x.m.familySupport, familyConsensus: x.m.familyConsensus,
    adjRank: x.adjRank, totalMentions: x.m.totalM, totalTrials: x.m.trials,
    meanRate: Number(x.m.mean.toFixed(4)),
    jackMin: x.m.jackMin, jackMax: x.m.jackMax, jackRange: x.m.jackRange, pareto: paretoSet.has(x),
    guideLevel: guideLevelOf(x.m), expiry: expiryShortOf(x.m),
    cells: x.row.cells.map(c => ({ mentions: c.mentions, trials: c.trials })),
  })),
}, null, 1) + '\n';

// 카테고리 집계 JSON: 브랜드 행(1,440개)과 별도로 카테고리 단위 질문
// (어느 분야가 갈리나, 1위 픽이 얼마나 갈리나)에 바로 답하는 요약 파일.
const categoriesJSON = JSON.stringify({
  source: 'GenRank.com',
  title: 'AI 추천 편향 계기판 — 카테고리 집계',
  window: DATA.window, collectedAt: DATA.collectedAt, methodology: DATA.methodology,
  models: MODELS.map(m => ({ id: m.id, name: m.name, provider: m.provider, weight: m.weight })),
  categories: DATA.categories.map(cat => {
    const items = ALL.filter(x => x.cat.key === cat.key);
    const pc = topPickCats.find(c => c.cat.key === cat.key);
    return {
      categoryKey: cat.key, category: cat.name, root: cat.rootName,
      questions: cat.questions, brandsTotal: cat.brands, brandsMeasured: items.length,
      avgConsensus: Number(avg(items.map(x => x.m.consensus)).toFixed(1)),
      avgBias: Number(avg(items.map(x => x.m.bias)).toFixed(1)),
      avgSupport: Number(avg(items.map(x => x.m.support)).toFixed(2)),
      soloCount: items.filter(x => x.m.topShare >= 0.5 && x.m.support <= 2 && x.m.totalM >= 8).length,
      consensusZeroCount: items.filter(x => x.m.consensus === 0).length,
      distinctTopPicks: pc.distinct,
      picksAgreeOfficial: pc.picks.filter(p2 => p2.pick.row.rank === 1).length,
      entrantCount: items.filter(x => x.row.prevRank == null || x.row.prevRank > 20).length,
      expiryHold: expiryDistOf(items).hold, expiryMid: expiryDistOf(items).mid, expiryGo: expiryDistOf(items).go,
      top1Brand: items[0].row.name, top1Consensus: items[0].m.consensus,
      top1Support: items[0].m.support,
      genrankUrl: cat.url,
    };
  }),
}, null, 1) + '\n';


// 인용 출처 CSV: 카테고리별 상위 인용 도메인을 한 행씩 내려받아, 자기인용
// 루프·한 우물 지수를 스프레드시트에서 그대로 재현할 수 있게 한다.
const citationsCSV = [
  ['category_key', 'category', 'root', 'domain', 'type', 'responses', 'models_citing', 'share_in_top_domains'].join(','),
  ...DATA.categories.flatMap(cat => {
    const doms = cat.citations?.domains || [];
    const total = doms.reduce((a, d) => a + d.responses, 0);
    return doms.map(d => [cat.key, cat.name, cat.rootName, d.domain, d.type, d.responses,
      d.models, total ? (d.responses / total).toFixed(4) : '0'].map(csvCell).join(','));
  }),
].join('\n') + '\n';


// 측정 질문 CSV: 공개된 실제 질문 문장(questionTexts)을 카테고리·전체
// 질문 수와 함께 한 행씩 내려받아, 질문 프레이밍 분석을 재현하게 한다.
const questionsCSV = [
  ['category_key', 'category', 'root', 'questions_total', 'question_index', 'question'].join(','),
  ...DATA.categories.flatMap(cat => (cat.questionTexts || []).map((q, i) =>
    [cat.key, cat.name, cat.rootName, cat.questions, i + 1, q].map(csvCell).join(','))),
].join('\n') + '\n';

// sitemap + robots. lastmod는 실제 수집일 그대로 둔다(오늘 날짜로 속이지 않는다).
// 측정은 주 단위 갱신이라 changefreq는 weekly, 루트에만 og 이미지를 이미지 확장으로 단다.
const lastmod = DATA.collectedAt.slice(0, 10);
const urls = [BASE, BASE + 'en/', ...DATA.categories.map(c => `${BASE}c/${c.key}/`), ...ALL.map(x => BASE + brandPath(x))];
const sitemapXML =
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n` +
  urls.map((u, i) => `<url><loc>${u}</loc><lastmod>${lastmod}</lastmod><changefreq>weekly</changefreq><priority>${i === 0 ? '1.0' : '0.8'}</priority>` +
    (i === 0 ? `<image:image><image:loc>${BASE}og.png</image:loc><image:title>${esc(ogAlt)}</image:title></image:image>` : '') +
    `</url>`).join('\n') + '\n</urlset>\n';
const robotsTXT = `User-agent: *\nAllow: /\nSitemap: ${BASE}sitemap.xml\n`;

// 접근성: 스크린리더가 표를 읽을 때 머리글 방향을 알 수 있게, scope 없는
// th에 첫 행은 col, 이후 행은 row를 붙인다. 표마다 바로 앞 제목을 캡션으로
// 붙여(화면에는 숨김) 표 목록 탐색에서도 어느 표인지 알 수 있게 한다.
// 템플릿 수백 곳을 고치는 대신 완성된 HTML 한 번을 변환하고,
// verify가 전 페이지에서 캡션·scope 잔여를 검사한다.
const scopeTables = html => {
  let heading = '데이터', tableNo = 0;
  return html.replace(/<h([23])[^>]*>([\s\S]*?)<\/h\1>|<table[^>]*>[\s\S]*?<\/table>/g, token => {
    if (!token.startsWith('<table')) {
      heading = token.replace(/<[^>]+>/g, '').trim() || '데이터';
      tableNo = 0;
      return token;
    }
    tableNo++;
    let rowIdx = -1;
    const scoped = token.replace(/<tr[\s>][\s\S]*?<\/tr>/g, row => {
      rowIdx++;
      return row.replace(/<th>/g, `<th scope="${rowIdx === 0 ? 'col' : 'row'}">`);
    });
    if (scoped.includes('<caption')) return scoped;
    const caption = `<caption class="sr-only">${heading} 표${tableNo > 1 ? ' ' + tableNo : ''}</caption>`;
    return scoped.replace(/^(<table[^>]*>)/, `$1${caption}`);
  });
};

// 쓰기는 여기서 한 번에: 검증·렌더링을 모두 통과한 뒤에만 기존 산출물을 교체한다.
writeFileSync(join(root, 'index.html'), scopeTables(indexHTML));
rmSync(join(root, 'c'), { recursive: true, force: true });
for (const [key, html] of catPages) {
  mkdirSync(join(root, 'c', key), { recursive: true });
  writeFileSync(join(root, 'c', key, 'index.html'), scopeTables(html));
}
rmSync(join(root, 'b'), { recursive: true, force: true });
for (const [key, slug, html] of brandPages) {
  mkdirSync(join(root, 'b', key, slug), { recursive: true });
  writeFileSync(join(root, 'b', key, slug, 'index.html'), scopeTables(html));
}
mkdirSync(join(root, 'en'), { recursive: true });
writeFileSync(join(root, 'en', 'index.html'), scopeTables(enHTML));
writeFileSync(join(root, 'sitemap.xml'), sitemapXML);
writeFileSync(join(root, 'robots.txt'), robotsTXT);
writeFileSync(join(root, 'data/brands.csv'), brandsCSV);
writeFileSync(join(root, 'data/brands.json'), brandsJSON);
writeFileSync(join(root, 'data/categories.json'), categoriesJSON);
writeFileSync(join(root, 'data/citations.csv'), citationsCSV);
writeFileSync(join(root, 'data/questions.csv'), questionsCSV);
writeFileSync(join(root, 'data/manifest.json'), JSON.stringify({
  source: DATA.source, window: DATA.window, methodology: DATA.methodology,
  collectedAt: DATA.collectedAt, categories: DATA.categories.length, brands: ALL.length,
  files: {
    'data/data.json': { sha256: dataFileHash, bytes: readFileSync(join(root, 'data/data.json')).length },
    'data/brands.csv': { sha256: sha256(brandsCSV), rows: ALL.length },
    'data/brands.json': { sha256: sha256(brandsJSON), rows: ALL.length },
    'data/categories.json': { sha256: sha256(categoriesJSON), rows: DATA.categories.length },
    'data/citations.csv': { sha256: sha256(citationsCSV), rows: citationsCSV.trimEnd().split('\n').length - 1 },
    'data/questions.csv': { sha256: sha256(questionsCSV), rows: questionsCSV.trimEnd().split('\n').length - 1 },
  },
  verify: 'npm run verify — 원본 mentions/trials에서 전 지표 독립 재계산·해시 대조',
}, null, 2) + '\n');
// PWA: 매니페스트+서비스워커로 홈 화면 설치와 오프라인 재방문을 연다.
// 화면·데이터는 네트워크 우선이라 낡은 영수증이 고정되지 않고, 오프라인일
// 때만 마지막으로 받은 본문·데이터로 검사할 수 있다.
writeFileSync(join(root, 'manifest.webmanifest'), JSON.stringify({
  name: 'AI 추천 편향 계기판', short_name: '편향 계기판', lang: 'ko',
  description: desc, start_url: '.', scope: '.', display: 'standalone',
  background_color: '#f7f3ea', theme_color: '#f7f3ea',
  icons: [{ src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }],
}, null, 2) + '\n');
writeFileSync(join(root, 'sw.js'), `// 오프라인 캐시: 화면·데이터는 네트워크 우선, 자산은 캐시 우선.
// 버전은 자산 해시라 app.js/style.css가 바뀌면 캐시가 새로 만들어진다.
const CACHE = 'bias-meter-${ASSET_V}';
const CORE = ['./', './style.css?v=${ASSET_V}', './app.js?v=${ASSET_V}', './data/data.json', './manifest.webmanifest', './icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const networkFirst = e.request.mode === 'navigate' || url.pathname.endsWith('/data/data.json');
  if (networkFirst) {
    e.respondWith(fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request.mode === 'navigate' ? './' : e.request, copy));
      return res;
    }).catch(() => caches.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true })));
  } else {
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return res;
    })));
  }
});
`);
writeFileSync(join(root, '404.html'), `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>페이지를 찾을 수 없습니다 — AI 추천 편향 계기판</title><meta name="robots" content="noindex">
<link rel="stylesheet" href="/genrank-bias-meter/style.css?v=${ASSET_V}"></head>
<body><header class="top"><div class="wrap">
<p class="kicker">AI 추천 편향 계기판 · 출처: GenRank.com</p>
<h1>페이지를 찾을 수 없습니다</h1>
<p class="lede">주소가 바뀌었거나, 순위권 밖 브랜드일 수 있습니다. 브랜드 이름으로 바로 검사해 보세요.</p>
<form class="hero-check" action="/genrank-bias-meter/" method="get" role="search">
<label class="sr-only" for="nfBrand">검사할 브랜드 이름</label>
<input id="nfBrand" name="brand" type="search" placeholder="브랜드 이름 입력" autocomplete="off">
<button type="submit">10초 검사</button></form>
<p><a href="/genrank-bias-meter/">계기판으로 돌아가기</a> · <a href="/genrank-bias-meter/#overview">전체 브랜드 조망</a></p>
</div></header></body></html>
`);

console.log(`built: index.html, c/ x${DATA.categories.length}, b/ x${brandPages.length}, sitemap(${urls.length} urls), robots.txt`);
console.log(`avgConsensus=${avgConsensus} solo=${solo.length} consensus=${consensusList.length} brands=${ALL.length}`);
