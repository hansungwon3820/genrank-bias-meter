// GenRank API GET /categories/{key}/questions 로 카테고리별 실제 질문 문장을 수집한다.
// "어떤 질문에 답하다 나온 추천인지"를 영수증·카테고리 페이지에 보여주기 위한 원자료다.
// 실행: node scripts/collect-questions.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GenRankApi, sleep } from '../src/genrank-api.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataPath = join(root, 'data/data.json');
const data = JSON.parse(readFileSync(dataPath, 'utf8'));
const api = new GenRankApi();

for (const [i, cat] of data.categories.entries()) {
  if (cat.questionTexts?.length) continue; // 재실행 시 이어받기
  const q = await api.get(`/categories/${encodeURIComponent(cat.key)}/questions?language=ko`);
  cat.questionTexts = (q.questions || []).map(x => x.text).filter(Boolean).slice(0, 8);
  writeFileSync(dataPath, JSON.stringify(data)); // 중간 저장
  console.log(`${i + 1}/${data.categories.length} ${cat.name} questions=${cat.questionTexts.length}`);
  await sleep(2100);
}
data.questionsCollectedAt = new Date().toISOString();
writeFileSync(dataPath, JSON.stringify(data));
console.log(`완료: API 호출 ${api.calls}건`);
