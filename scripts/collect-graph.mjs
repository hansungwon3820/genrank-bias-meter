// GenRank API GET /categories/{key}/graph (브랜드 동시언급) 와
// GET /categories/{key}/citations (답변 인용 출처)를 수집해 data/data.json에 합친다.
// 영수증의 "같이 언급되는 브랜드"와 "근거 출처" 섹션의 원자료다.
// 실행: node scripts/collect-graph.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GenRankApi, sleep } from '../src/genrank-api.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataPath = join(root, 'data/data.json');
const data = JSON.parse(readFileSync(dataPath, 'utf8'));
const api = new GenRankApi();

for (const [i, cat] of data.categories.entries()) {
  const g = await api.graph(cat.key); // GET /categories/{key}/graph?language=ko
  await sleep(2100);
  const nodeById = new Map(g.nodes.map(n => [n.id, n]));
  const partners = new Map();
  for (const e of g.edges) {
    for (const [from, to] of [[e.a, e.b], [e.b, e.a]]) {
      if (!partners.has(from)) partners.set(from, []);
      partners.get(from).push({ slug: nodeById.get(to)?.slug, name: nodeById.get(to)?.name, answers: e.answers });
    }
  }
  const nodeBySlug = new Map(g.nodes.map(n => [n.slug, n]));
  for (const row of cat.rows) {
    const node = nodeBySlug.get(row.slug);
    row.answers = node?.answers ?? null;
    row.partners = node ? (partners.get(node.id) || []).sort((a, b) => b.answers - a.answers).slice(0, 3) : [];
  }
  const c = await api.citations(cat.key); // GET /categories/{key}/citations?language=ko
  cat.citations = {
    weekStart: c.week_start,
    answers: c.answers.map(a => ({ model: a.model_id, asked: a.asked, cited: a.cited_answers })),
    domains: c.domains.slice(0, 5).map(d => ({ domain: d.domain, type: d.type, responses: d.responses, models: d.models })),
  };
  console.log(`${i + 1}/${data.categories.length} ${cat.name} nodes=${g.nodes.length} edges=${g.edges.length} domains=${c.domains.length}`);
  await sleep(2100);
}
data.graphCollectedAt = new Date().toISOString();
writeFileSync(dataPath, JSON.stringify(data));
console.log(`완료: API 호출 ${api.calls}건`);
