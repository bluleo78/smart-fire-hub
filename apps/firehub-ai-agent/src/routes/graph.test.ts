// graph 라우터 테스트 — /graph(기존)와 /graph/merge-entities(신규) 엔드포인트를 검증한다.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import nock from 'nock';
import type { FireHubApiClient } from '../mcp/api-client.js';

// merge-entities/add-entity/add-relation 핸들러가 entityType→typeId 변환용 온톨로지를 fetch한다 —
// 실제 HTTP 호출 없이 고정 온톨로지로 대체. datasetId 는 이제 필수 필드라(#678) "기본 온톨로지" 폴백은 없다.
// vi.mock 팩토리는 호이스팅되므로, 팩토리 안에서 참조하는 값도 vi.hoisted로 함께 끌어올려야 한다.
const { mergeEntitiesMock, setEntityPropertyMock, addEntityMock, addRelationMock, syncTypeNodesMock, reconcileRelationMock, boundOntology } = vi.hoisted(() => ({
  mergeEntitiesMock: vi.fn(), setEntityPropertyMock: vi.fn(), addEntityMock: vi.fn(),
  syncTypeNodesMock: vi.fn(), reconcileRelationMock: vi.fn(),
  addRelationMock: vi.fn().mockResolvedValue(undefined),
  boundOntology: { domain: 'bound', schemaVersion: 2, entities: [], relations: [] },
}));
const { checkTargetsMock } = vi.hoisted(() => ({ checkTargetsMock: vi.fn() }));
vi.mock('../graphrag/target-check.js', () => ({ checkTargets: checkTargetsMock }));
vi.mock('../graphrag/synonym-merge.js', () => ({ mergeEntities: mergeEntitiesMock }));
vi.mock('../graphrag/property-mutation.js', () => ({ setEntityProperty: setEntityPropertyMock }));
vi.mock('../graphrag/entity-type-nodes.js', () => ({ syncEntityTypeNodes: syncTypeNodesMock }));
vi.mock('../graphrag/relation-reconcile.js', () => ({ reconcileRelation: reconcileRelationMock }));
vi.mock('../graphrag/entity-add.js', () => ({ addEntity: addEntityMock }));
vi.mock('../graphrag/relation-add.js', () => ({ addRelation: addRelationMock }));
vi.mock('../graphrag/neo4j-client.js', () => ({ readWholeGraph: vi.fn() }));
vi.mock('../graphrag/ontology-source.js', async (importOriginal) => ({
  // 라우트가 instanceof 로 고르는 실제 오류 클래스는 그대로 쓴다(WD-807).
  OntologyNotBoundError: (await importOriginal<typeof import('../graphrag/ontology-source.js')>()).OntologyNotBoundError,
  // 쓰기 라우트용 해소 — 테넌트 경계만, 그래프 읽기 판정 없음(WD-28).
  resolveDatasetOntology: vi.fn().mockResolvedValue({ ontology: boundOntology, ontologyId: 42 }),
  // 타입 노드 맞추기 라우트(sync-type-nodes, WD-1669)는 ontologyId 직접 해소 — 읽기 판정 없음.
  resolveOntologyById: vi.fn().mockResolvedValue({ ontology: boundOntology, ontologyId: 42 }),
  // GET /graph 는 읽기 지점 전용 해소(=RLS 경계 + 읽기 판정)를 거친다 — 읽기 전용이라고 예외를 두지 않는다.
  resolveReadableOntologyById: vi.fn().mockResolvedValue({ ontology: boundOntology, ontologyId: 42, readable: 42 }),
}));

process.env.INTERNAL_SERVICE_TOKEN = 'test-internal-token';

import { readWholeGraph } from '../graphrag/neo4j-client.js';
import { OntologyNotBoundError, resolveDatasetOntology, resolveOntologyById, resolveReadableOntologyById } from '../graphrag/ontology-source.js';
import { EntityNameTooLongError, GraphTargetMissingError, OntologyConformanceError } from '../graphrag/graph-mutation-guard.js';
import graphRouter from './graph.js';

const app = express();
app.use(express.json());
app.use('/agent', graphRouter);

// 유효한 내부 호출의 헤더 집합. firehub-api(GraphMutationClient)는 Internal 토큰과 함께 승인
// 요청을 낸 사용자·테넌트를 대행 헤더로 싣는다 — 라우트가 api 를 역호출할 때 쓸 주체다.
const authHeader = {
  Authorization: 'Internal test-internal-token',
  'X-On-Behalf-Of': '42',
  'X-On-Behalf-Of-Tenant': '7',
};

describe('GET /agent/graph', () => {
  beforeEach(() => vi.clearAllMocks());

  it('ontologyId 소유권을 되확인한 뒤 스코프된 그래프를 반환한다', async () => {
    vi.mocked(readWholeGraph).mockResolvedValue({ nodes: [{ key: 'a', type: 'Incident', name: 'x', sourceChunkCount: 1 }], edges: [] });
    const res = await request(app).get('/agent/graph?ontologyId=5').set(authHeader);
    expect(res.status).toBe(200);
    expect(res.body.nodes).toHaveLength(1);
    // 클라이언트가 준 5 를 그대로 쓰지 않고, RLS 왕복이 돌려준 값을 쓴다.
    expect(resolveReadableOntologyById).toHaveBeenCalledWith(expect.anything(), 5);
    expect(readWholeGraph).toHaveBeenCalledWith(42);
  });

  // WD-1669: 타입 삭제·이름 변경은 PG 가 먼저고 Neo4j 는 워커가 뒤에서 맞춘다 — 그 사이 읽기 응답이
  // 지운 타입 노드를 빼고 뒤처진 이름을 지금 이름으로 보여야 한다.
  it('온톨로지에 없는 타입 노드는 빼고 뒤처진 타입 이름은 지금 이름으로 돌려준다', async () => {
    vi.mocked(resolveReadableOntologyById).mockResolvedValueOnce(
      { ontology: { ...boundOntology, entities: [{ id: 2, type: 'B' }] }, ontologyId: 42, readable: 42 } as never,
    );
    vi.mocked(readWholeGraph).mockResolvedValue({
      nodes: [
        { key: '1:x', type: 'A', name: 'x', sourceChunkCount: 0 },
        { key: '2:y', type: 'Old', name: 'y', sourceChunkCount: 0 },
      ],
      edges: [{ subjectKey: '1:x', type: 'r', objectKey: '2:y' }],
    });
    const res = await request(app).get('/agent/graph?ontologyId=5').set(authHeader);
    expect(res.status).toBe(200);
    expect(res.body.nodes).toEqual([{ key: '2:y', type: 'B', name: 'y', sourceChunkCount: 0 }]);
    expect(res.body.edges).toEqual([]);
  });

  // 내부 토큰은 만능 자격증명이라, 대행 주체가 없으면 어느 테넌트를 대신해 소유권을 확인할지
  // 알 수 없다 — 읽기도 변형 라우트와 똑같이 거절해야 한다(예전에는 이 라우트만 통과시켰다).
  it('대행 헤더가 없으면 400 이고 Neo4j 를 조회하지 않는다', async () => {
    const res = await request(app)
      .get('/agent/graph?ontologyId=5')
      .set('Authorization', 'Internal test-internal-token');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('missing delegation headers');
    expect(resolveReadableOntologyById).not.toHaveBeenCalled();
    expect(readWholeGraph).not.toHaveBeenCalled();
  });

  // 남의 온톨로지는 RLS 때문에 "없는 것"과 같아져 해소 단계에서 예외가 난다 — 그 전에 Neo4j 를
  // 건드리면 이미 남의 데이터를 읽은 것이다.
  it('온톨로지 해소가 실패하면 Neo4j 를 조회하지 않는다', async () => {
    vi.mocked(resolveReadableOntologyById).mockRejectedValueOnce(new Error('존재하지 않는 지식 모델입니다: 5'));
    const res = await request(app).get('/agent/graph?ontologyId=5').set(authHeader);
    expect(res.status).toBe(502);
    expect(readWholeGraph).not.toHaveBeenCalled();
  });

  // ontologyId 가 선택 인자면 무스코프 전체 조회 경로가 그대로 살아남는다 — 누락은 400 으로 막고,
  // readWholeGraph 를 아예 호출하지 않는다(호출 후 걸러내면 이미 남의 데이터를 읽은 것이다).
  it('ontologyId 가 없으면 400 이고 Neo4j 를 조회하지 않는다', async () => {
    const res = await request(app).get('/agent/graph').set(authHeader);
    expect(res.status).toBe(400);
    expect(readWholeGraph).not.toHaveBeenCalled();
  });

  it('ontologyId 가 숫자가 아니면 400 이다', async () => {
    const res = await request(app).get('/agent/graph?ontologyId=abc').set(authHeader);
    expect(res.status).toBe(400);
    expect(readWholeGraph).not.toHaveBeenCalled();
  });

  // WD-28: api 의 시각화 프록시는 403 본문에 GRAPH_READ_RESTRICTED 문자열이 있는지로 경합 상황을 판별해
  // web 에 같은 403 을 넘긴다 — 그래서 code 필드가 본문에 반드시 있어야 한다.
  it('읽기 판정이 restricted 면 403 GRAPH_READ_RESTRICTED 이고 Neo4j 를 조회하지 않는다', async () => {
    vi.mocked(resolveReadableOntologyById).mockResolvedValueOnce(
      { ontology: boundOntology, ontologyId: 42, readable: 'restricted' } as never,
    );
    const res = await request(app).get('/agent/graph?ontologyId=5').set(authHeader);
    expect(res.status).toBe(403);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body.code).toBe('GRAPH_READ_RESTRICTED');
    expect(res.text).toContain('GRAPH_READ_RESTRICTED');
    expect(res.body.message).toBe('이 지식그래프에는 열람 권한이 없는 데이터가 포함되어 있어 조회할 수 없습니다.');
    expect(readWholeGraph).not.toHaveBeenCalled();
  });

  // 판정 조회 자체가 실패하면(네트워크·5xx·타임아웃·404) 권한 없음(403)이 아니라 502 GRAPH_READ_CHECK_FAILED 다 —
  // api 프록시가 이를 일반 장애로 전달해야 web 이 자물쇠 안내 대신 재시도 가능한 오류를 보여 준다.
  it('판정 조회 실패(unavailable)면 502 GRAPH_READ_CHECK_FAILED 이고 Neo4j 를 조회하지 않는다', async () => {
    vi.mocked(resolveReadableOntologyById).mockResolvedValueOnce(
      { ontology: boundOntology, ontologyId: 42, readable: 'unavailable' } as never,
    );
    const res = await request(app).get('/agent/graph?ontologyId=5').set(authHeader);
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('GRAPH_READ_CHECK_FAILED');
    expect(res.text).not.toContain('GRAPH_READ_RESTRICTED');
    expect(res.body.message).toBe('지식그래프 열람 권한을 확인하지 못했습니다. 잠시 후 다시 시도하세요.');
    expect(readWholeGraph).not.toHaveBeenCalled();
  });

  it('읽기 실패 시 502를 반환한다', async () => {
    vi.mocked(readWholeGraph).mockRejectedValue(new Error('neo4j down'));
    const res = await request(app).get('/agent/graph?ontologyId=5').set(authHeader);
    expect(res.status).toBe(502);
  });
});

describe('POST /agent/graph/merge-entities', () => {
  beforeEach(() => vi.clearAllMocks());

  it('유효한 body로 mergeEntities를 호출하고 204를 반환한다', async () => {
    mergeEntitiesMock.mockResolvedValue(undefined);
    const res = await request(app)
      .post('/agent/graph/merge-entities')
      .set(authHeader)
      .send({ entityType: 'Cause', nameA: '전기적 요인', nameB: '분전반의 누전', datasetId: 900 });

    expect(res.status).toBe(204);
    expect(mergeEntitiesMock).toHaveBeenCalledWith(
      boundOntology, 42,
      'Cause', '전기적 요인', '분전반의 누전', expect.any(Number),
    );
  });

  it('요청을 받은 때(온톨로지 해소 전)의 시각을 mergeEntities 에 넘긴다 (WD-1888)', async () => {
    mergeEntitiesMock.mockResolvedValue(undefined);
    let resolvedAt = 0;
    vi.mocked(resolveDatasetOntology).mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 30));
      resolvedAt = Date.now();
      return { ontology: boundOntology as never, ontologyId: 42 as never };
    });

    await request(app)
      .post('/agent/graph/merge-entities')
      .set(authHeader)
      .send({ entityType: 'Cause', nameA: 'a', nameB: 'b', datasetId: 900 });

    const startedAt = mergeEntitiesMock.mock.calls[0][5] as number;
    expect(startedAt).toBeLessThanOrEqual(resolvedAt - 20);
  });

  it('내부 토큰 없이 호출하면 401', async () => {
    const res = await request(app)
      .post('/agent/graph/merge-entities')
      .send({ entityType: 'Cause', nameA: 'a', nameB: 'b', datasetId: 900 });
    expect(res.status).toBe(401);
    expect(mergeEntitiesMock).not.toHaveBeenCalled();
  });

  it('필수 필드 누락 시 400', async () => {
    const res = await request(app)
      .post('/agent/graph/merge-entities')
      .set(authHeader)
      .send({ entityType: 'Cause' });
    expect(res.status).toBe(400);
    expect(mergeEntitiesMock).not.toHaveBeenCalled();
  });

  it('mergeEntities 실패 시 502', async () => {
    mergeEntitiesMock.mockRejectedValue(new Error('neo4j down'));
    const res = await request(app)
      .post('/agent/graph/merge-entities')
      .set(authHeader)
      .send({ entityType: 'Cause', nameA: 'a', nameB: 'b', datasetId: 900 });
    expect(res.status).toBe(502);
  });

  // 5-6: 엔티티 타입 리네임이 entity_type_id 보존 기반의 순수 DB 연산이 되어 Neo4j 마이그레이션
  // 라우트(5-5의 POST /agent/graph/rename-type)가 불필요해져 제거했다 — 관련 테스트도 함께 제거.

  // #1(review): 기본이 아닌 온톨로지에 바인딩된 데이터셋의 검수 승인은 datasetId 없이는 typeId 가
  // 어긋난다 — datasetId 를 받으면 그 데이터셋의 바인딩 온톨로지로 변환해야 한다.
  it('datasetId를 resolveDatasetOntology로 바인딩된 온톨로지 변환에 쓴다', async () => {
    mergeEntitiesMock.mockResolvedValue(undefined);
    const res = await request(app)
      .post('/agent/graph/merge-entities')
      .set(authHeader)
      .send({ entityType: 'Cause', nameA: 'a', nameB: 'b', datasetId: 900 });

    expect(res.status).toBe(204);
    expect(resolveDatasetOntology).toHaveBeenCalledWith(expect.anything(), 900);
    // ontologyId 도 함께 넘겨야 한다 — mergeEntities 의 모든 MATCH/DETACH DELETE 가 이 값으로 스코프된다.
    expect(mergeEntitiesMock).toHaveBeenCalledWith(boundOntology, 42, 'Cause', 'a', 'b', expect.any(Number));
  });

  // 대행 헤더가 없으면 라우트는 api 역호출의 주체를 알 수 없다. 예전처럼 userId=1 로 폴백하면
  // 그 사용자가 요청 테넌트의 멤버가 아닐 때 역호출이 403 나고, 원인은 로그에만 남는다.
  it('대행 헤더가 없으면 400을 반환한다(userId 하드코딩 폴백 없음)', async () => {
    const res = await request(app)
      .post('/agent/graph/merge-entities')
      .set('Authorization', 'Internal test-internal-token')
      .send({ entityType: 'Cause', nameA: 'a', nameB: 'b', datasetId: 900 });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('missing delegation headers');
    expect(mergeEntitiesMock).not.toHaveBeenCalled();
  });

  // #678: datasetId 미바인딩 시 "기본 온톨로지"로 조용히 폴백하던 동작 제거 — 이제 datasetId 는
  // 필수 zod 필드라 빠지면 다른 필수 필드 누락과 마찬가지로 400을 반환한다(폴백 경로 자체가 없다).
  it('datasetId가 없으면 400을 반환한다(폴백 없음)', async () => {
    const res = await request(app)
      .post('/agent/graph/merge-entities')
      .set(authHeader)
      .send({ entityType: 'Cause', nameA: 'a', nameB: 'b' });

    expect(res.status).toBe(400);
    expect(resolveDatasetOntology).not.toHaveBeenCalled();
    expect(mergeEntitiesMock).not.toHaveBeenCalled();
  });
});

describe('POST /agent/graph/add-entity', () => {
  beforeEach(() => vi.clearAllMocks());

  // merge-entities와 동일한 이유(#1) — datasetId 로 바인딩된 온톨로지를 해소한다.
  it('resolveDatasetOntology 가 돌려준 온톨로지(요청마다 새로 읽은 지금 것)를 addEntity 에 넘기고 200 + skippedRelations 를 돌려준다', async () => {
    addEntityMock.mockResolvedValue({ mergedIntoName: '2026년 정기 점검', skippedRelations: 1 });
    vi.mocked(resolveDatasetOntology).mockResolvedValueOnce({
      ontology: { domain: 'fresh', schemaVersion: 5, entities: [], relations: [] }, ontologyId: 42,
    } as never);
    const res = await request(app)
      .post('/agent/graph/add-entity')
      .set(authHeader)
      .send({ entityType: 'Inspection', name: '2026년 정기점검', datasetId: 900 });

    // WD-1668: 204 → 200 + 합쳐진 처음 이름(없으면 null), WD-1672: 건너뛴 관계 수
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mergedIntoName: '2026년 정기 점검', skippedRelations: 1 });
    expect(resolveDatasetOntology).toHaveBeenCalledWith(expect.anything(), 900);
    // addEntity 는 해소가 돌려준 그 온톨로지를 받는다(별도 재조회 없음).
    expect(addEntityMock).toHaveBeenCalledWith(
      expect.objectContaining({ domain: 'fresh', schemaVersion: 5 }),
      42,
      expect.objectContaining({ entityType: 'Inspection', name: '2026년 정기점검', datasetId: 900 }), // datasetId 는 속성 출처에 적힌다(WD-1864)
    );
  });

  it('딸린 관계의 relationId 를 addEntity 에 그대로 넘긴다 (WD-1922)', async () => {
    addEntityMock.mockResolvedValue({ mergedIntoName: null, skippedRelations: 0 });
    vi.mocked(resolveDatasetOntology).mockResolvedValueOnce({
      ontology: { domain: 'fresh', schemaVersion: 5, entities: [], relations: [] }, ontologyId: 42,
    } as never);
    const relations = [{ relType: 'CAUSED_BY', direction: 'out', otherKey: '3:과부하', relationId: 11 }];

    await request(app)
      .post('/agent/graph/add-entity')
      .set(authHeader)
      .send({ entityType: 'Inspection', name: '점검', datasetId: 900, relations });

    expect(addEntityMock).toHaveBeenCalledWith(expect.anything(), 42, expect.objectContaining({ relations }));
  });

  it('resolvedPropertyIds 를 addEntity 에 그대로 넘긴다 (WD-1922)', async () => {
    addEntityMock.mockResolvedValue({ mergedIntoName: null, skippedRelations: 0 });
    vi.mocked(resolveDatasetOntology).mockResolvedValueOnce({
      ontology: { domain: 'fresh', schemaVersion: 5, entities: [], relations: [] }, ontologyId: 42,
    } as never);

    await request(app)
      .post('/agent/graph/add-entity')
      .set(authHeader)
      .send({ entityType: 'Inspection', name: '점검', datasetId: 900, properties: { 손해액: 1 }, resolvedPropertyIds: { 손해액: 7 } });

    expect(addEntityMock).toHaveBeenCalledWith(
      expect.anything(), 42, expect.objectContaining({ resolvedPropertyIds: { 손해액: 7 } }),
    );
  });

  // #678: datasetId 필수화 — 없으면 폴백하지 않고 400.
  it('datasetId가 없으면 400을 반환한다(폴백 없음)', async () => {
    const res = await request(app)
      .post('/agent/graph/add-entity')
      .set(authHeader)
      .send({ entityType: 'Inspection', name: '2026년 정기점검' });

    expect(res.status).toBe(400);
    expect(resolveDatasetOntology).not.toHaveBeenCalled();
    expect(addEntityMock).not.toHaveBeenCalled();
  });
});

describe('POST /agent/graph/set-property', () => {
  beforeEach(() => vi.clearAllMocks());

  it('datasetId로 해소한 온톨로지로 스코프해 setEntityProperty를 호출하고 204를 반환한다', async () => {
    const res = await request(app)
      .post('/agent/graph/set-property')
      .set(authHeader)
      .send({ entityKey: '3:화재', propertyName: '피해액', dataType: 'number', value: '30000000', datasetId: 900 });
    expect(res.status).toBe(204);
    expect(resolveDatasetOntology).toHaveBeenCalledWith(expect.anything(), 900);
    expect(setEntityPropertyMock).toHaveBeenCalledWith(42, '3:화재', '피해액', 'number', '30000000', undefined, boundOntology);
  });

  it('온톨로지에 그 타입·속성의 id 가 있으면 setEntityProperty 에 넘긴다 (WD-1912)', async () => {
    vi.mocked(resolveDatasetOntology).mockResolvedValueOnce({
      ontology: { ...boundOntology, entities: [{ id: 3, type: 'Incident', properties: [{ id: 5, name: '피해액' }] }] },
      ontologyId: 42,
    } as never);
    const res = await request(app)
      .post('/agent/graph/set-property')
      .set(authHeader)
      .send({ entityKey: '3:화재', propertyName: '피해액', dataType: 'number', value: '1', datasetId: 900 });
    expect(res.status).toBe(204);
    expect(setEntityPropertyMock).toHaveBeenCalledWith(42, '3:화재', '피해액', 'number', '1', 5, expect.objectContaining({ entities: expect.any(Array) }));
  });

  // WD-1920: 검수 항목의 이름이 낡아 타입에 없는 속성이면 노드에 옛 이름을 만들지 않는다.
  it.each([
    ['지금 없는 속성 이름이면 409 이고 write하지 않는다', '피해액', 409],
    ['지금 있는 속성 이름이면 204', '손해액', 204],
  ])('%s (WD-1920)', async (_label, propertyName, status) => {
    vi.mocked(resolveDatasetOntology).mockResolvedValueOnce({
      ontology: { ...boundOntology, entities: [{ id: 3, type: 'Incident', properties: [{ id: 5, name: '손해액' }] }] },
      ontologyId: 42,
    } as never);
    const res = await request(app)
      .post('/agent/graph/set-property')
      .set(authHeader)
      .send({ entityKey: '3:화재', propertyName, dataType: 'number', value: '1', datasetId: 900 });
    expect(res.status).toBe(status);
    if (status === 409) {
      expect(res.body.message).toBe('지식 모델에 「피해액」 속성이 없어 정정할 수 없습니다. 잠시 후 다시 승인해 주세요.');
      expect(setEntityPropertyMock).not.toHaveBeenCalled();
    } else {
      expect(setEntityPropertyMock).toHaveBeenCalledTimes(1);
    }
  });

  it('POST /agent/graph/set-property는 잘못된 body에 400', async () => {
    const res = await request(app)
      .post('/agent/graph/set-property')
      .set(authHeader)
      .send({ entityKey: '', propertyName: '피해액', dataType: 'number', value: '1', datasetId: 900 });
    expect(res.status).toBe(400);
  });

  // 이 라우트만 스코프 식별자가 없던 구멍의 회귀 가드 — datasetId 가 없으면 온톨로지를 해소할 수
  // 없으므로 write 자체가 일어나면 안 된다(예전에는 entityKey 만으로 그대로 write 했다).
  it('datasetId가 없으면 400이고 write하지 않는다', async () => {
    const res = await request(app)
      .post('/agent/graph/set-property')
      .set(authHeader)
      .send({ entityKey: '3:화재', propertyName: '피해액', dataType: 'number', value: '30000000' });
    expect(res.status).toBe(400);
    expect(resolveDatasetOntology).not.toHaveBeenCalled();
    expect(setEntityPropertyMock).not.toHaveBeenCalled();
  });

  // 대행 헤더가 없으면 api 역호출의 주체를 알 수 없어 온톨로지 소유권(RLS 경계)을 확인할 수 없다.
  it('대행 헤더가 없으면 400이고 write하지 않는다', async () => {
    const res = await request(app)
      .post('/agent/graph/set-property')
      .set('Authorization', 'Internal test-internal-token')
      .send({ entityKey: '3:화재', propertyName: '피해액', dataType: 'number', value: '30000000', datasetId: 900 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('missing delegation headers');
    expect(setEntityPropertyMock).not.toHaveBeenCalled();
  });
});

// WD-1669: 타입 노드 맞추기 — api 아웃박스 워커가 커밋 뒤 부르는 멱등 끝점.
describe('POST /agent/graph/sync-type-nodes (WD-1669)', () => {
  const path = '/agent/graph/sync-type-nodes';
  beforeEach(() => { vi.clearAllMocks(); syncTypeNodesMock.mockResolvedValue({ deleted: 0, renamed: 4 }); });

  it('해소한 온톨로지로 맞추고 {deleted, renamed} 를 200 으로 그대로 돌려준다', async () => {
    const res = await request(app).post(path).set(authHeader).send({ ontologyId: 5, entityTypeId: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: 0, renamed: 4 });
    expect(resolveOntologyById).toHaveBeenCalledWith(expect.anything(), 5);
    expect(syncTypeNodesMock).toHaveBeenCalledWith(42, 1, boundOntology);
  });

  it.each([
    [{ ontologyId: 5 }],
    [{ ontologyId: 5, entityTypeId: 0 }],
    [{ ontologyId: 5, entityTypeId: '1' }],
  ])('entityTypeId 누락·오류(%j)는 400 이고 호출하지 않는다', async (body) => {
    const res = await request(app).post(path).set(authHeader).send(body);
    expect(res.status).toBe(400);
    expect(resolveOntologyById).not.toHaveBeenCalled();
    expect(syncTypeNodesMock).not.toHaveBeenCalled();
  });

  it('온톨로지 해소가 거절되면 502 이고 맞추지 않는다', async () => {
    vi.mocked(resolveOntologyById).mockRejectedValueOnce(new Error('forbidden'));
    const res = await request(app).post(path).set(authHeader).send({ ontologyId: 5, entityTypeId: 1 });
    expect(res.status).toBe(502);
    expect(syncTypeNodesMock).not.toHaveBeenCalled();
  });

  it('맞추기가 GraphMutationRejectedError 계열을 던지면 409 + 사유다', async () => {
    syncTypeNodesMock.mockRejectedValueOnce(new OntologyConformanceError('지식 모델에 없는 타입'));
    const res = await request(app).post(path).set(authHeader).send({ ontologyId: 5, entityTypeId: 1 });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('지식 모델에 없는 타입');
  });

  it('온톨로지가 없거나 안 보여 api 가 404 를 주면 404 로 구분해 돌려준다 — 워커가 끝없이 재시도하지 않게', async () => {
    vi.mocked(resolveOntologyById).mockRejectedValueOnce(Object.assign(new Error('Not Found'), { response: { status: 404 } }));
    const res = await request(app).post(path).set(authHeader).send({ ontologyId: 5, entityTypeId: 1 });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'ontology not found' });
    expect(syncTypeNodesMock).not.toHaveBeenCalled();
  });

  it('맞추기 장애는 502 다', async () => {
    syncTypeNodesMock.mockRejectedValueOnce(new Error('neo4j down'));
    const res = await request(app).post(path).set(authHeader).send({ ontologyId: 5, entityTypeId: 1 });
    expect(res.status).toBe(502);
  });
});

// WD-1672: 관계 삭제·이름 바꾸기 시 그 관계의 간선을 지금 온톨로지에 맞춘다 — firehub-api 가 호출.
describe('POST /agent/graph/reconcile-relation', () => {
  const body = { ontologyId: 5, relationId: 10, oldName: '담당', subjectTypeId: 1, objectTypeId: 2 };
  beforeEach(() => {
    vi.clearAllMocks();
    reconcileRelationMock.mockResolvedValue({ deleted: 3, renamed: 2 });
  });

  it('해소한 ontologyId 와 해소가 돌려준 지금 온톨로지로 맞추고 {deleted, renamed} 를 200 으로 돌려준다', async () => {
    vi.mocked(resolveOntologyById).mockResolvedValueOnce({
      ontology: { domain: 'fresh', schemaVersion: 5, entities: [], relations: [] }, ontologyId: 42,
    } as never);
    const res = await request(app).post('/agent/graph/reconcile-relation').set(authHeader).send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: 3, renamed: 2 });
    expect(resolveOntologyById).toHaveBeenCalledWith(expect.anything(), 5);
    expect(reconcileRelationMock).toHaveBeenCalledWith(
      42,
      { relationId: 10, oldName: '담당', subjectTypeId: 1, objectTypeId: 2 },
      expect.objectContaining({ domain: 'fresh' }),
    );
    expect(resolveReadableOntologyById).not.toHaveBeenCalled();
  });

  it('묶음 실패(failed)는 응답에 그대로 싣는다', async () => {
    reconcileRelationMock.mockResolvedValueOnce({ deleted: 1, renamed: 0, failed: true });
    const res = await request(app).post('/agent/graph/reconcile-relation').set(authHeader).send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: 1, renamed: 0, failed: true });
  });

  it.each([
    [{ ...body, ontologyId: 0 }],
    [{ ...body, oldName: '' }],
    [{ ontologyId: 5, relationId: 10, oldName: '담당', subjectTypeId: 1 }],
    [{ ...body, relationId: 'x' }],
  ])('본문 오류는 400 이고 아무것도 호출하지 않는다', async (bad) => {
    const res = await request(app).post('/agent/graph/reconcile-relation').set(authHeader).send(bad);
    expect(res.status).toBe(400);
    expect(resolveOntologyById).not.toHaveBeenCalled();
    expect(reconcileRelationMock).not.toHaveBeenCalled();
  });

  it('대행 헤더가 없으면 400 이다', async () => {
    const res = await request(app).post('/agent/graph/reconcile-relation').set('Authorization', 'Internal test-internal-token').send(body);
    expect(res.status).toBe(400);
    expect(reconcileRelationMock).not.toHaveBeenCalled();
  });

  it('해소 실패 시 맞추지 않고, 맞추기 예외는 502 다', async () => {
    vi.mocked(resolveOntologyById).mockRejectedValueOnce(new Error('forbidden'));
    expect((await request(app).post('/agent/graph/reconcile-relation').set(authHeader).send(body)).status).toBe(502);
    expect(reconcileRelationMock).not.toHaveBeenCalled();
    reconcileRelationMock.mockRejectedValueOnce(new Error('neo4j down'));
    expect((await request(app).post('/agent/graph/reconcile-relation').set(authHeader).send(body)).status).toBe(502);
  });
});

// WD-28: 판정은 읽기 지점에서만 한다 — 쓰기 라우트(검수 반영)는 읽기 판정 해소를 타지 않아야 한다.
// 탔다면 판정 장애·읽기 제한이 승인 반영을 막고, 쓰지도 않을 왕복이 생긴다(스펙 §6).
describe('쓰기 라우트는 그래프 읽기 판정을 하지 않는다', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['/agent/graph/merge-entities', { entityType: 'Cause', nameA: 'a', nameB: 'b', datasetId: 900 }],
    ['/agent/graph/set-property', { entityKey: '3:화재', propertyName: '피해액', dataType: 'number', value: '1', datasetId: 900 }],
    ['/agent/graph/add-entity', { entityType: 'Inspection', name: '점검', datasetId: 900 }],
    ['/agent/graph/add-relation', { subjectKey: 'a', relType: 'R', objectKey: 'b', datasetId: 900 }],
  ])('%s 는 resolveDatasetOntology 만 쓰고 resolveReadableOntologyById 를 부르지 않는다', async (path, body) => {
    await request(app).post(path).set(authHeader).send(body);
    expect(resolveDatasetOntology).toHaveBeenCalledWith(expect.anything(), 900);
    expect(resolveReadableOntologyById).not.toHaveBeenCalled();
  });

  it('POST /agent/graph/sync-type-nodes 는 resolveOntologyById 만 쓰고 resolveReadableOntologyById 를 부르지 않는다 (WD-1669)', async () => {
    syncTypeNodesMock.mockResolvedValue({ deleted: 0, renamed: 0 });
    await request(app).post('/agent/graph/sync-type-nodes').set(authHeader).send({ ontologyId: 5, entityTypeId: 1 });
    expect(resolveOntologyById).toHaveBeenCalledWith(expect.anything(), 5);
    expect(resolveReadableOntologyById).not.toHaveBeenCalled();
  });
});

// S3: 그래프 뷰어·HITL 승인은 사람이 직접 보는 경로라 api 를 purpose 'none' 으로 역호출해야 한다.
// 빠뜨리면 api 가 AI 경로로 판정해, 외부 호스팅 테넌트에서 민감 등급 데이터셋이 뷰어·승인에서 막힌다.
describe('그래프 라우트의 대행 목적(S3)', () => {
  beforeEach(() => vi.clearAllMocks());

  /**
   * 해소 함수가 받은 클라이언트로 api 를 한 번 실제로 부르게 하고, 그 요청이 X-AI-Purpose: none 을 싣는지 nock 으로 확인할 범위.
   * 내부 필드가 아니라 실제로 나가는 헤더를 본다. 기준 주소는 라우트(delegationClient)와 같은 규칙으로 정한다.
   */
  function expectNonePurposeCall(): nock.Scope {
    const base = new URL(process.env.API_BASE_URL || 'http://localhost:8080/api/v1');
    return nock(base.origin, { reqheaders: { 'x-ai-purpose': 'none' } })
      .get(`${base.pathname.replace(/\/$/, '')}/dataset-categories`)
      .reply(200, []);
  }

  it("GET /graph 는 purpose 'none' 클라이언트로 읽기 판정을 한다", async () => {
    vi.mocked(readWholeGraph).mockResolvedValue({ nodes: [], edges: [] });
    const scope = expectNonePurposeCall();
    vi.mocked(resolveReadableOntologyById).mockImplementationOnce(async (client) => {
      // 라우트가 넘긴 것은 실제 FireHubApiClient 다(해소 함수 시그니처는 좁은 인터페이스).
      await (client as unknown as FireHubApiClient).listCategories();
      return { ontology: boundOntology, ontologyId: 42, readable: 42 } as never;
    });
    const res = await request(app).get('/agent/graph?ontologyId=5').set(authHeader);
    expect(res.status).toBe(200);
    expect(scope.isDone()).toBe(true);
  });

  it("HITL 승인(merge-entities)도 purpose 'none' 클라이언트로 온톨로지를 해소한다", async () => {
    mergeEntitiesMock.mockResolvedValue(undefined);
    const scope = expectNonePurposeCall();
    vi.mocked(resolveDatasetOntology).mockImplementationOnce(async (client) => {
      // 라우트가 넘긴 것은 실제 FireHubApiClient 다(해소 함수 시그니처는 좁은 인터페이스).
      await (client as unknown as FireHubApiClient).listCategories();
      return { ontology: boundOntology, ontologyId: 42 } as never;
    });
    const res = await request(app)
      .post('/agent/graph/merge-entities')
      .set(authHeader)
      .send({ entityType: 'Cause', nameA: 'a', nameB: 'b', datasetId: 900 });
    expect(res.status).toBe(204);
    expect(scope.isDone()).toBe(true);
  });
});

// WD-807: 데이터셋이 온톨로지에 연결되지 않았으면 승인 계열 변경(적재·동의어 병합·속성 정정·관계 적재)이 모두
// 502 가 아니라 409 + 한국어 조치 안내로 끝나야 한다 — api 의 GraphMutationClient 는 409 사유만 검수 UI 까지 올리고,
// 502 는 「잠시 후 다시 시도」로 바꿔 원인을 지운다.
describe('온톨로지 미연결 데이터셋의 그래프 변경 (WD-807)', () => {
  beforeEach(() => vi.clearAllMocks());

  const unboundMessage = '데이터셋 900은(는) 지식 모델에 연결되어 있지 않습니다. 먼저 지식 모델을 연결하세요.';

  it.each([
    ['/agent/graph/add-entity', { entityType: 'Inspection', name: '점검', datasetId: 900 }],
    ['/agent/graph/merge-entities', { entityType: 'Cause', nameA: 'a', nameB: 'b', datasetId: 900 }],
    ['/agent/graph/set-property', { entityKey: '1:점검', propertyName: 'p', dataType: 'text', value: 'v', datasetId: 900 }],
    ['/agent/graph/add-relation', { subjectKey: '1:a', relType: 'CAUSES', objectKey: '2:b', datasetId: 900 }],
  ])('%s 는 409 와 미연결 사유를 돌려준다', async (path, body) => {
    vi.mocked(resolveDatasetOntology).mockRejectedValueOnce(new OntologyNotBoundError(unboundMessage));
    const res = await request(app).post(path).set(authHeader).send(body);

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'graph mutation rejected', message: unboundMessage });
    expect(addEntityMock).not.toHaveBeenCalled();
    expect(mergeEntitiesMock).not.toHaveBeenCalled();
    expect(setEntityPropertyMock).not.toHaveBeenCalled();
    expect(addRelationMock).not.toHaveBeenCalled();
  });

  // add-entity 도 다른 변경 라우트와 같은 매핑을 쓴다 — 타입 없음(WD-429) 거절도 409 사유로 올라가야 한다.
  it('add-entity 의 온톨로지 위반 거절도 409 + 사유다', async () => {
    addEntityMock.mockRejectedValueOnce(new OntologyConformanceError("지식 모델에 'X' 타입이 없습니다"));
    const res = await request(app)
      .post('/agent/graph/add-entity')
      .set(authHeader)
      .send({ entityType: 'X', name: '점검', datasetId: 900 });

    expect(res.status).toBe(409);
    expect(res.body.message).toBe("지식 모델에 'X' 타입이 없습니다");
  });

  // 이름 상한 거절(WD-1724)도 400 이 아니라 409 + 사유다 — 400 은 api 가 「서비스 버전 불일치」로 바꾼다.
  it('add-entity 의 긴 이름 거절도 409 + 사유다', async () => {
    const error = new EntityNameTooLongError(501);
    addEntityMock.mockRejectedValueOnce(error);
    const res = await request(app)
      .post('/agent/graph/add-entity')
      .set(authHeader)
      .send({ entityType: 'Inspection', name: '가'.repeat(501), datasetId: 900 });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'graph mutation rejected', message: error.message });
  });

  // 진짜 장애는 여전히 502 다 — 사유를 노출하지 않고 api 가 재시도 안내로 바꾼다.
  it('add-entity 의 일반 장애는 여전히 502 다', async () => {
    addEntityMock.mockRejectedValueOnce(new Error('neo4j down'));
    const res = await request(app)
      .post('/agent/graph/add-entity')
      .set(authHeader)
      .send({ entityType: 'Inspection', name: '점검', datasetId: 900 });

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'add entity failed' });
  });
});

// WD-1695: 검수 목록 「처리 불가」 판정용 일괄 대상 확인 라우트.
describe('POST /agent/graph/check-targets (WD-1695)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('정상 요청은 200 과 results 를 돌려주고 데이터셋 해소를 대행 클라이언트로 넘긴다', async () => {
    checkTargetsMock.mockResolvedValueOnce([{ ref: 'r1', missingKeys: ['1:a'], missingNames: [], missingTypes: [] }]);
    const res = await request(app).post('/agent/graph/check-targets').set(authHeader)
      .send({ items: [{ ref: 'r1', datasetId: 900, keys: ['1:a'] }] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ results: [{ ref: 'r1', missingKeys: ['1:a'], missingNames: [], missingTypes: [] }] });
    // 라우트가 넘긴 resolve 콜백이 resolveDatasetOntology 로 이어진다.
    const resolve = checkTargetsMock.mock.calls[0][1] as (id: number) => Promise<unknown>;
    await resolve(900);
    expect(resolveDatasetOntology).toHaveBeenCalledWith(expect.anything(), 900);
  });

  it('51개 items 는 400 이고 확인하지 않는다', async () => {
    const items = Array.from({ length: 51 }, (_, i) => ({ ref: 'r' + i, datasetId: 900 }));
    const res = await request(app).post('/agent/graph/check-targets').set(authHeader).send({ items });
    expect(res.status).toBe(400);
    expect(checkTargetsMock).not.toHaveBeenCalled();
  });

  it('대행 헤더가 없으면 400 이다', async () => {
    const res = await request(app).post('/agent/graph/check-targets')
      .set({ Authorization: 'Internal test-internal-token' }).send({ items: [] });
    expect(res.status).toBe(400);
    expect(checkTargetsMock).not.toHaveBeenCalled();
  });

  it('확인 중 예외는 502 target check failed 다', async () => {
    checkTargetsMock.mockRejectedValueOnce(new Error('neo4j down'));
    const res = await request(app).post('/agent/graph/check-targets').set(authHeader)
      .send({ items: [{ ref: 'r', datasetId: 900 }] });
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'target check failed' });
  });

  // 노드 키는 "<타입 id>:<정규화 이름>" 이라 이름 상한과 같은 상한을 쓰면 긴 이름의 키가 400 이 된다(WD-1727).
  it('이름이 500자인 엔티티의 키(타입 id 접두어 포함)를 받는다 (WD-1727)', async () => {
    checkTargetsMock.mockResolvedValueOnce([]);
    const key = `12345:${'가'.repeat(500)}`;
    const res = await request(app).post('/agent/graph/check-targets').set(authHeader)
      .send({ items: [{ ref: 'r1', datasetId: 900, keys: [key] }] });
    expect(res.status).toBe(200);
    expect(checkTargetsMock.mock.calls[0][0][0].keys).toEqual([key]);
  });

  // zod 는 모르는 칸을 버리므로, 스키마에 relation 이 빠지면 조합 판정이 조용히 꺼진다(WD-1797).
  it('relation 을 checkTargets 에 그대로 넘긴다', async () => {
    checkTargetsMock.mockResolvedValueOnce([]);
    const relation = { subjectKey: '1:a', relType: 'NEAR', objectKey: '2:b' };
    const res = await request(app).post('/agent/graph/check-targets').set(authHeader)
      .send({ items: [{ ref: 'r1', datasetId: 900, relation }] });
    expect(res.status).toBe(200);
    expect(checkTargetsMock.mock.calls[0][0][0].relation).toEqual(relation);
  });

  it.each([[4096, 200], [4097, 400]])('relType %i자는 %i 이다', async (length, status) => {
    checkTargetsMock.mockResolvedValue([]);
    const res = await request(app).post('/agent/graph/check-targets').set(authHeader)
      .send({ items: [{ ref: 'r1', datasetId: 900, relation: { subjectKey: '1:a', relType: 'R'.repeat(length), objectKey: '2:b' } }] });
    expect(res.status).toBe(status);
  });

  // 확인 상한은 적재 상한(500)과 다르다 — 500자를 넘는 옛 노드도 확인할 수 있어야 한다(WD-1731).
  it.each([[4096, 200], [4097, 400]])('%d자 키는 %d 이다 (WD-1731)', async (length, status) => {
    checkTargetsMock.mockResolvedValue([]);
    const res = await request(app).post('/agent/graph/check-targets').set(authHeader)
      .send({ items: [{ ref: 'r1', datasetId: 900, keys: ['a'.repeat(length)] }] });
    expect(res.status).toBe(status);
  });

  it.each([[501, 200], [4096, 200], [4097, 400]])('%d자 이름은 %d 이다 (WD-1731)', async (length, status) => {
    checkTargetsMock.mockResolvedValue([]);
    const res = await request(app).post('/agent/graph/check-targets').set(authHeader)
      .send({ items: [{ ref: 'r1', datasetId: 900, typedNames: [{ entityType: 'Cause', name: '가'.repeat(length) }] }] });
    expect(res.status).toBe(status);
  });

  // 긴 이름 하나 때문에 묶음 전체가 400 이 되면 같은 요청의 다른 항목 판정까지 사라진다.
  it('501자 이름과 보통 이름이 한 요청이면 둘 다 확인에 전달한다 (WD-1731)', async () => {
    checkTargetsMock.mockReset();
    checkTargetsMock.mockResolvedValueOnce([]);
    const items = [
      { ref: 'r1', datasetId: 900, typedNames: [{ entityType: 'Cause', name: '가'.repeat(501) }] },
      { ref: 'r2', datasetId: 900, typedNames: [{ entityType: 'Cause', name: '누전' }] },
    ];
    const res = await request(app).post('/agent/graph/check-targets').set(authHeader).send({ items });
    expect(res.status).toBe(200);
    expect(checkTargetsMock.mock.calls[0][0]).toEqual(items);
  });
});

describe('대상 노드 부재 409 의 code (WD-1695)', () => {
  it('merge-entities 가 GraphTargetMissingError 를 던지면 409 + code GRAPH_TARGET_MISSING', async () => {
    mergeEntitiesMock.mockRejectedValueOnce(new GraphTargetMissingError('병합할 엔티티가 그래프에 없습니다'));
    const res = await request(app).post('/agent/graph/merge-entities').set(authHeader)
      .send({ entityType: 'Cause', nameA: 'a', nameB: 'b', datasetId: 900 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('GRAPH_TARGET_MISSING');
    expect(res.body.message).toBe('병합할 엔티티가 그래프에 없습니다');
  });
});

// WD-1814: 온톨로지 위반 거절에도 code 를 붙인다 — api 가 이 code 로 목록 「처리 불가」와 같은 사유를 다시 만든다.
describe('온톨로지 위반 409 의 code (WD-1814)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('add-relation 의 온톨로지 위반은 ONTOLOGY_CONFORMANCE code 를 싣는다', async () => {
    addRelationMock.mockRejectedValueOnce(new OntologyConformanceError('지식 모델이 허용하지 않는 관계'));
    const res = await request(app)
      .post('/agent/graph/add-relation')
      .set(authHeader)
      .send({ subjectKey: '1:a', relType: 'CAUSES', objectKey: '2:b', datasetId: 900 });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: 'graph mutation rejected', message: '지식 모델이 허용하지 않는 관계', code: 'ONTOLOGY_CONFORMANCE',
    });
  });
});
