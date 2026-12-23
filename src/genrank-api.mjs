// GenRank.com API v2 클라이언트 — 이 작품의 모든 숫자는 여기서 온다.
// 문서: https://www.genrank.com/api/v2/docs.md
// API 키는 .env의 GENRANK_API_KEY에서만 읽는다. 키를 코드·저장소·브라우저에 넣지 않는다.
// 사용 엔드포인트:
//   GET /models?language=ko                              AI 패널과 가중치
//   GET /categories?language=ko&limit=1000               카테고리 목록
//   GET /categories/{key}/matrix?language=ko&limit=20    브랜드×AI mentions/trials 매트릭스
//   GET /categories/{key}/rankings?language=ko&limit=20  이번 주 순위 + 지난주 순위(previous_rank)
//   GET /categories/{key}/graph?language=ko              브랜드 동시언급 그래프
//   GET /categories/{key}/citations?language=ko          답변에 인용된 출처
//   GET /runs?language=ko                                측정 실행 상태
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const GENRANK_API_BASE = 'https://www.genrank.com/api/v2';

export function loadApiKey() {
  if (process.env.GENRANK_API_KEY) return process.env.GENRANK_API_KEY;
  const env = Object.fromEntries(
    readFileSync(join(root, '.env'), 'utf8').split('\n')
      .filter(l => l.includes('='))
      .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
  );
  if (!env.GENRANK_API_KEY) throw new Error('.env에 GENRANK_API_KEY가 없습니다');
  return env.GENRANK_API_KEY;
}

export class GenRankApi {
  constructor(key = loadApiKey()) {
    this.key = key;
    this.calls = 0;
  }
  async get(path) {
    for (let attempt = 0; attempt < 4; attempt++) {
      this.calls++;
      const res = await fetch(`${GENRANK_API_BASE}${path}`, {
        headers: { Authorization: `Bearer ${this.key}` },
      });
      if (res.status === 429) { await new Promise(r => setTimeout(r, 65000)); continue; }
      if (!res.ok) throw new Error(`${path} -> ${res.status} ${(await res.text()).slice(0, 200)}`);
      return res.json();
    }
    throw new Error(`${path} 재시도 초과`);
  }
  models() { return this.get('/models?language=ko'); }
  categories() { return this.get('/categories?language=ko&limit=1000'); }
  matrix(key) { return this.get(`/categories/${encodeURIComponent(key)}/matrix?language=ko&limit=20`); }
  rankings(key) { return this.get(`/categories/${encodeURIComponent(key)}/rankings?language=ko&limit=20`); }
  graph(key) { return this.get(`/categories/${encodeURIComponent(key)}/graph?language=ko`); }
  citations(key) { return this.get(`/categories/${encodeURIComponent(key)}/citations?language=ko`); }
  runs() { return this.get('/runs?language=ko'); }
}
export const sleep = ms => new Promise(r => setTimeout(r, ms));
