// GenRank API GET /categories/{key}/rankings 로 72개 카테고리의 이번 주 순위와
// 지난주 순위(previous_rank)를 수집해 data/data.json 각 브랜드 행에 합친다.
// 순위 변동(흔들림)과 합의도·편향도의 관계를 재기 위한 데이터다.
// 실행: node scripts/collect-rankings.mjs   (.env에 GENRANK_API_KEY 필요)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GenRankApi, sleep } from '../src/genrank-api.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataPath = join(root, 'data/data.json');
const data = JSON.parse(readFileSync(dataPath, 'utf8'));
const api = new GenRankApi();

let matched = 0, total = 0;
for (const [i, cat] of data.categories.entries()) {
  const r = await api.rankings(cat.key); // GET /categories/{key}/rankings?language=ko&limit=20
  cat.weekStart = r.week_start;
  cat.previousWeek = r.previous_week;
  const bySlug = new Map(r.rankings.map(x => [x.slug, x]));
  for (const row of cat.rows) {
    total++;
    const hit = bySlug.get(row.slug);
    if (hit) { row.prevRank = hit.previous_rank; row.score = hit.score; matched++; }
    else { row.prevRank = null; }
  }
  console.log(`${i + 1}/${data.categories.length} ${cat.name} week=${r.week_start} prev=${r.previous_week}`);
  await sleep(2100); // 분당 30건 한도 준수
}
data.rankingsCollectedAt = new Date().toISOString();
writeFileSync(dataPath, JSON.stringify(data));
console.log(`완료: 브랜드 ${matched}/${total} 매칭, API 호출 ${api.calls}건`);
