// GenRank API에서 카테고리별 AI 언급 매트릭스를 수집해 정적 JSON으로 저장한다.
// API 키는 .env에서만 읽고, 결과 JSON에는 절대 포함하지 않는다.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = Object.fromEntries(
  readFileSync(join(root, '.env'), 'utf8').split('\n')
    .filter(l => l.includes('=')).map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);
const KEY = env.GENRANK_API_KEY;
if (!KEY) { console.error('.env에 GENRANK_API_KEY가 없습니다'); process.exit(1); }

const BASE = 'https://www.genrank.com/api/v2';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let calls = 0;
async function get(path) {
  for (let attempt = 0; attempt < 4; attempt++) {
    calls++;
    const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${KEY}` } });
    if (res.status === 429) { console.log('429, 65초 대기'); await sleep(65000); continue; }
    if (!res.ok) throw new Error(`${path} -> ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.json();
  }
  throw new Error(`${path} 재시도 초과`);
}

// 수집 대상: 질문이 있고 브랜드가 충분한 하위 카테고리 중, 최상위 분야별로 고르게
const MAX_CATEGORIES = Number(process.env.MAX_CATEGORIES || 72);

const modelsRes = await get('/models?language=ko');
const models = modelsRes.models.map(m => ({ id: m.model_id, name: m.name, provider: m.provider, weight: m.weight }));

const catsRes = await get('/categories?language=ko&limit=1000');
const all = catsRes.categories;
const byKey = new Map(all.map(c => [c.key, c]));
function rootOf(c) { let cur = c; while (cur.parent_key && byKey.has(cur.parent_key)) cur = byKey.get(cur.parent_key); return cur.key; }

const leaves = all.filter(c => c.level >= 2 && c.questions >= 3 && c.brands >= 8 && c.leaders?.length);
const groups = new Map();
for (const c of leaves) {
  const r = rootOf(c);
  if (!groups.has(r)) groups.set(r, []);
  groups.get(r).push(c);
}
for (const g of groups.values()) g.sort((a, b) => b.questions - a.questions);

// 라운드로빈으로 분야 균형 있게 선택
const picked = [];
let round = 0;
while (picked.length < MAX_CATEGORIES) {
  let added = false;
  for (const g of groups.values()) {
    if (g[round] && picked.length < MAX_CATEGORIES) { picked.push(g[round]); added = true; }
  }
  if (!added) break;
  round++;
}
console.log(`카테고리 ${all.length}개 중 ${picked.length}개 선택, 분야 ${groups.size}개`);

const categories = [];
let windowInfo = null;
for (const [i, c] of picked.entries()) {
  const m = await get(`/categories/${encodeURIComponent(c.key)}/matrix?language=ko&limit=20`);
  windowInfo = m.window;
  categories.push({
    key: c.key,
    name: c.name_ko,
    root: rootOf(c),
    rootName: byKey.get(rootOf(c))?.name_ko || '',
    questions: c.questions,
    brands: c.brands,
    url: `https://www.genrank.com/ko-kr/c/${c.key}`,
    surfaces: m.surfaces.map(s => s.model_id),
    rows: m.rows.filter(r => r.total.mentions > 0).map(r => ({
      name: r.name, slug: r.slug, rank: r.rank,
      cells: r.cells.map(cell => ({ trials: cell.trials, mentions: cell.mentions })),
      total: r.total,
    })),
  });
  console.log(`${i + 1}/${picked.length} ${c.name_ko} rows=${categories.at(-1).rows.length}`);
  await sleep(2100); // 분당 30건 한도 준수
}

const out = {
  source: 'GenRank.com',
  collectedAt: new Date().toISOString(),
  window: windowInfo,
  methodology: modelsRes.meta?.methodology_version || null,
  models,
  categories: categories.filter(c => c.rows.length >= 3),
};
mkdirSync(join(root, 'public/data'), { recursive: true });
writeFileSync(join(root, 'public/data/data.json'), JSON.stringify(out));
console.log(`완료: 카테고리 ${out.categories.length}개, API 호출 ${calls}건, window=${JSON.stringify(windowInfo)}`);
