// 표 투영 실행 끝점(WD-1833) — 인증·헤더·본문 검증과 상태 코드. 실행 동작은 table-projection-run.test.ts 가 본다.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

vi.mock('../graphrag/neo4j-client.js', async (orig) => ({
  ...(await orig<typeof import('../graphrag/neo4j-client.js')>()), bootstrapConstraints: vi.fn(),
}));
vi.mock('../graphrag/merge-redirects.js', async (orig) => ({
  ...(await orig<typeof import('../graphrag/merge-redirects.js')>()), loadMergeRedirects: vi.fn(async () => new Map()),
}));

// 정정값 이름 옮기기(WD-1912)는 Neo4j 접근이라 목 — 실동작은 corrected-rename.integration.test.ts 가 본다.
vi.mock('../graphrag/corrected-rename.js', () => ({ moveRenamedCorrections: vi.fn().mockResolvedValue(0) }));
vi.mock('../graphrag/loader.js', async (orig) => ({
  ...(await orig<typeof import('../graphrag/loader.js')>()), loadTableGraph: vi.fn(async () => ({ nodes: 0, relations: 0 })),
}));
// 사라진 것이 하나 있다고 답해, 삭제 직전의 매핑 확인까지 거치게 한다.
vi.mock('../graphrag/table-cleanup.js', async (orig) => ({
  ...(await orig<typeof import('../graphrag/table-cleanup.js')>()),
  findStale: vi.fn(async () => ({ nodes: [{ key: 'k', revision: '' }], edges: [], properties: [] })),
  removeStale: vi.fn(async () => ({
    nodesDeleted: 1, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0,
  })),
}));

import { createApp } from '../app.js';
import { ON_BEHALF_OF_TENANT_HEADER } from '../constants.js';
import { CORE_ONTOLOGY, serializeOntology } from '../graphrag/ontology.js';
import { tableProjectionRuns } from '../graphrag/table-projection-run.js';

const TOKEN = 'projection-test-token';
const BASE = '/agent/graph/table-projections';
const body = {
  datasetId: 70,
  mapping: {
    status: 'active', ontologyId: 5,
    spec: { entities: [{ entityType: 'Cause', nameColumn: 'cause', properties: [] }], relations: [] },
  },
  ontology: { id: 5, ...serializeOntology(CORE_ONTOLOGY) },
};
const app = createApp();

// 인증·테넌트 헤더를 실은 요청.
const call = (method: 'post' | 'delete', path: string, tenant: number | null = 3) => {
  const req = request(app)[method](path).set('Authorization', `Internal ${TOKEN}`);
  return tenant === null ? req : req.set(ON_BEHALF_OF_TENANT_HEADER, String(tenant));
};

describe('표 투영 실행 끝점', () => {
  let previous: string | undefined;
  beforeEach(() => { previous = process.env.INTERNAL_SERVICE_TOKEN; process.env.INTERNAL_SERVICE_TOKEN = TOKEN; });
  afterEach(() => { process.env.INTERNAL_SERVICE_TOKEN = previous; });

  it('내부 토큰이 없으면 401', async () => {
    await request(app).post(BASE).send(body).expect(401);
    await request(app).post(`${BASE}/x/next`).send({}).expect(401);
    await request(app).delete(`${BASE}/x`).expect(401);
  });

  it('테넌트 헤더가 없으면 400', async () => {
    await call('post', BASE, null).send(body).expect(400);
    await call('post', `${BASE}/x/next`, null).send({}).expect(400);
    await call('delete', `${BASE}/x`, null).expect(400);
  });

  it('본문이 모자라거나 문서 id 가 다르거나 매핑이 active 가 아니면 400', async () => {
    await call('post', BASE).send({ datasetId: 70 }).expect(400);
    await call('post', BASE).send({ ...body, ontology: { ...body.ontology, id: 6 } }).expect(400);
    await call('post', BASE).send({ ...body, ontology: serializeOntology(CORE_ONTOLOGY) }).expect(400);
    await call('post', BASE).send({ ...body, mapping: { ...body.mapping, status: 'draft' } }).expect(400);
  });

  // 연결했던 온톨로지 목록(WD-1880) — 선택 필드다.
  it('graphOntologyIds 를 실행에 넘기고, 양의 정수가 아니면 400', async () => {
    const start = vi.spyOn(tableProjectionRuns, 'start');
    const { body: started } = await call('post', BASE).send({ ...body, graphOntologyIds: [5, 7] }).expect(200);
    expect(start.mock.calls[0]).toMatchObject([3, { graphOntologyIds: [5, 7] }]);
    await call('delete', `${BASE}/${started.runId}`).expect(204);
    for (const bad of [[0], [-1], [1.5], ['7'], 7]) {
      await call('post', BASE).send({ ...body, graphOntologyIds: bad }).expect(400);
    }
    start.mockRestore();
  });

  it('시작 → 다음 → 취소, 모르는 runId·다른 테넌트 404, 순서가 틀린 answer 409', async () => {
    const started = await call('post', BASE).send(body).expect(200);
    const { runId, reply } = started.body;
    expect(reply).toEqual({ progress: 0, rowsDone: 0, state: 'need', need: 'rows', page: 0 });
    await call('post', `${BASE}/nope/next`).send({}).expect(404);
    await call('post', `${BASE}/${runId}/next`, 4).send({}).expect(404);
    await call('post', `${BASE}/${runId}/next`).send({ answer: { kind: 'mapping', mapping: null } }).expect(409);
    await call('post', `${BASE}/${runId}/next`).send({ answer: { kind: 'bogus' } }).expect(400);
    const again = await call('post', `${BASE}/${runId}/next`).send({}).expect(200);
    expect(again.body).toEqual(reply);
    await call('delete', `${BASE}/${runId}`).expect(204);
    await call('delete', `${BASE}/${runId}`).expect(204);
    await call('post', `${BASE}/${runId}/next`).send({}).expect(404);
  });

  // api 는 relations 가 null 인 매핑도 활성화해 저장한 그대로 보낸다.
  it('relations 가 null 인 매핑도 시작해 SUCCESS 까지 간다', async () => {
    const mapping = { ...body.mapping, spec: { ...body.mapping.spec, relations: null } };
    const { body: started } = await call('post', BASE).send({ ...body, mapping }).expect(200);
    const answer = async (a: object) =>
      (await call('post', `${BASE}/${started.runId}/next`).send({ answer: a }).expect(200)).body;
    const rows = { kind: 'rows', page: 0, rows: [{ id: 1, cause: 'a' }], hasMore: false };
    expect(await answer(rows)).toMatchObject({ need: 'ontology' });
    expect(await answer({ kind: 'ontology', ontology: body.ontology })).toMatchObject({ need: 'rows', page: 0 });
    expect(await answer(rows)).toMatchObject({ need: 'mapping' });
    expect(await answer({ kind: 'mapping', mapping })).toMatchObject({ need: 'ontology' });
    expect(await answer({ kind: 'ontology', ontology: body.ontology })).toMatchObject({
      state: 'done', outcome: 'SUCCESS', summary: { cleanup: { nodesDeleted: 1 } },
    });
    await call('delete', `${BASE}/${started.runId}`).expect(204);
  });

  it('본문 한도는 32mb — 기본 1mb 를 넘는 행 쪽도 받고, 넘으면 413', async () => {
    const { body: started } = await call('post', BASE).send(body).expect(200);
    const big = { answer: { kind: 'rows', page: 9, rows: [{ id: 1, cause: 'a'.repeat(3 * 1024 * 1024) }], hasMore: false } };
    await call('post', `${BASE}/${started.runId}/next`).send(big).expect(409);
    const huge = JSON.stringify({ answer: { kind: 'x', pad: 'a'.repeat(33 * 1024 * 1024) } });
    await call('post', `${BASE}/${started.runId}/next`).set('Content-Type', 'application/json').send(huge).expect(413);
    await call('delete', `${BASE}/${started.runId}`).expect(204);
  });
});
