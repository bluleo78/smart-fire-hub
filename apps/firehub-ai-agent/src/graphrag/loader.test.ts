// loader 단위 테스트 — Neo4j 세션을 모킹해 MERGE 쿼리·파라미터 형태를 검증한다.
// 실제 DB 대상 멱등성 검증은 loader.integration.test.ts(별도) 담당.
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// 관계 MERGE 는 `RETURN count(x) AS merged` 로 실제 반영 건수를 돌려받는다(무음 유실 방지) —
// 목도 집계 행을 내놓아야 한다. 값은 이 테스트들이 단언하지 않으므로 0 으로 충분하다.
// 병합 표 읽기(WD-1909)는 「AS aliases」로 가른다 — 합친 적이 없으면 빈 결과다.
const COUNT_ROW = { records: [{ get: () => 0 }] };
const NO_MERGE = { records: [] };
const respond = (cypher: string) => Promise.resolve(cypher.includes('AS aliases') ? NO_MERGE : COUNT_ROW);
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 목 호출 인자를 자유롭게 들여다본다.
const runMock = vi.fn(respond as (cypher: string, params: Record<string, any>) => Promise<unknown>);
const closeMock = vi.fn().mockResolvedValue(undefined);

// executeWrite 는 콜백에 같은 run 을 가진 트랜잭션을 건넨다 — 교착 재시도를 받는 경로인지도 이 호출로 확인한다(WD-1832).
const executeWriteMock = vi.fn((work: (tx: { run: typeof runMock }) => unknown) => work({ run: runMock }));

vi.mock('./neo4j-client.js', () => ({
  getSession: () => ({ run: runMock, executeWrite: executeWriteMock, close: closeMock }),
}));

import neo4j from 'neo4j-driver';
import { loadGraph, loadTableGraph } from './loader.js';
import { entityKey } from './resolver.js';
import { CORE_ONTOLOGY, entityTypeId } from './ontology.js';

// 5-6: entityKey는 typeId(entity_type_id) 기반 — CORE_ONTOLOGY의 고정 id를 조회해 사용한다.
const incidentId = entityTypeId(CORE_ONTOLOGY, 'Incident');
const causeId = entityTypeId(CORE_ONTOLOGY, 'Cause');

describe('loadGraph', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runMock.mockReset();
    runMock.mockImplementation(respond);
  });

  it('노드에 속성 맵을 SET n += 로 저장', async () => {
    const graph = {
      entities: [
        { key: entityKey(incidentId, '2024 서울 창고 화재'), type: 'Incident' as const, name: '2024 서울 창고 화재', properties: { 피해액: 120_000_000 } },
      ],
      relations: [],
    };
    await loadGraph(graph, { datasetId: 1, chunkId: 1, datasetChunkIds: [1] }, 3, 5 as VerifiedOntologyId);

    // 두 번째 run 호출 = 노드 MERGE(첫 번째는 병합 표 읽기). Cypher에 속성 병합(coalesce)이 포함되어야 한다.
    const [nodeCypher, nodeParams] = runMock.mock.calls[1];
    expect(nodeCypher).toContain('SET n += coalesce(e.properties, {})');
    // WD-1832: 정정 값을 담고 되돌리는 절(kept)은 표 적재 전용이다 — 문서 적재는 last-write-wins 그대로.
    expect(nodeCypher).not.toContain('kept');
    expect(nodeParams.entities[0].properties).toEqual({ 피해액: 120_000_000 });
  });

  // WD-1832: 두 질의 사이에 병합이 끼어 관계가 빠지지 않도록 한 트랜잭션으로 돌린다.
  it('노드·관계 MERGE 를 executeWrite 하나로 돌린다', async () => {
    await loadGraph({ entities: [], relations: [] }, { datasetId: 1, chunkId: 1, datasetChunkIds: [1] }, 1, 5 as VerifiedOntologyId);
    expect(executeWriteMock).toHaveBeenCalledTimes(1);
    // 표 읽기 → 노드 → 관계 → 표 다시 읽기.
    expect(runMock).toHaveBeenCalledTimes(4);
  });

  it('쓰던 관계가 지워졌으면 노드부터 다시 한다 (WD-1832)', async () => {
    const counts = (gone: number) => ({ records: [{ get: (k: string) => (k === 'gone' ? gone : 1) }] });
    runMock.mockResolvedValueOnce(NO_MERGE).mockResolvedValueOnce(counts(0)).mockResolvedValueOnce(counts(1))
      .mockResolvedValueOnce(NO_MERGE).mockResolvedValueOnce(counts(0)).mockResolvedValueOnce(counts(0))
      .mockResolvedValueOnce(NO_MERGE);
    await loadGraph({ entities: [], relations: [] }, { datasetId: 1, chunkId: 1, datasetChunkIds: [1] }, 1, 5 as VerifiedOntologyId);
    expect(executeWriteMock).toHaveBeenCalledTimes(2);
    expect(runMock).toHaveBeenCalledTimes(7);
  });

  // 5-2: 속성 CRUD로 예약어(key/type/name/sourceChunkIds/schemaVersion)와 겹치는 속성명이 편집 시점
  // 검증을 우회해 들어와도, 적재 직전 sanitizeProperties가 걸러내 노드 정체성 필드를 덮어쓰지 않아야 한다.
  it('예약 노드 필드와 겹치는 속성명은 Cypher params에서 제거된다', async () => {
    const graph = {
      entities: [
        {
          key: entityKey(incidentId, '2024 서울 창고 화재'),
          type: 'Incident' as const,
          name: '2024 서울 창고 화재',
          properties: {
            피해액: 120_000_000,
            type: '가짜타입',
            name: '가짜이름',
            sourceChunkIds: '깨진값',
            schemaVersion: 999,
            ontologyId: 999,
          },
        },
      ],
      relations: [],
    };
    await loadGraph(graph, { datasetId: 1, chunkId: 1, datasetChunkIds: [1] }, 3, 5 as VerifiedOntologyId);

    const [, nodeParams] = runMock.mock.calls[1];
    expect(nodeParams.entities[0].properties).toEqual({ 피해액: 120_000_000 });
  });

  // 5-4: 노드/관계 MERGE 모두 적재 당시 온톨로지 schema_version을 파라미터로 받아 스탬프한다.
  it('노드와 관계 MERGE 모두 schemaVersion을 Cypher params로 전달한다', async () => {
    const graph = {
      entities: [
        { key: entityKey(incidentId, '사건'), type: 'Incident' as const, name: '사건' },
        { key: entityKey(causeId, '원인'), type: 'Cause' as const, name: '원인' },
      ],
      relations: [
        { subjectKey: entityKey(incidentId, '사건'), type: 'CAUSED_BY', objectKey: entityKey(causeId, '원인') },
      ],
    };
    await loadGraph(graph, { datasetId: 1, chunkId: 1, datasetChunkIds: [1] }, 5, 7 as VerifiedOntologyId);

    const [nodeCypher, nodeParams] = runMock.mock.calls[1];
    const [relCypher, relParams] = runMock.mock.calls[2];
    expect(nodeCypher).toContain('n.schemaVersion = $schemaVersion');
    expect(relCypher).toContain('x.schemaVersion = $schemaVersion');
    // #308 회귀 가드: plain JS number를 바인딩하면 드라이버가 Cypher FLOAT(5.0)로 직렬화해
    // 읽기측 Integer 가정이 깨진다. 값뿐 아니라 "Integer 타입으로 넘겼는지"를 검증한다.
    expect(neo4j.isInt(nodeParams.schemaVersion)).toBe(true);
    expect(nodeParams.schemaVersion.toNumber()).toBe(5);
    expect(neo4j.isInt(relParams.schemaVersion)).toBe(true);
    expect(relParams.schemaVersion.toNumber()).toBe(5);
  });

  // #678: schema_version은 온톨로지마다 독립적으로 매겨지는 숫자라, 어느 온톨로지의 버전인지
  // 함께 남기지 않으면 "구버전" 판정이 불가능하다 — 노드/관계 MERGE 모두 ontologyId를 스탬프해야 한다.
  it('노드와 관계 MERGE 모두 ontologyId를 Cypher params로 전달한다', async () => {
    const graph = {
      entities: [
        { key: entityKey(incidentId, '사건'), type: 'Incident' as const, name: '사건' },
        { key: entityKey(causeId, '원인'), type: 'Cause' as const, name: '원인' },
      ],
      relations: [
        { subjectKey: entityKey(incidentId, '사건'), type: 'CAUSED_BY', objectKey: entityKey(causeId, '원인') },
      ],
    };
    await loadGraph(graph, { datasetId: 1, chunkId: 1, datasetChunkIds: [1] }, 5, 7 as VerifiedOntologyId);

    const [nodeCypher, nodeParams] = runMock.mock.calls[1];
    const [relCypher, relParams] = runMock.mock.calls[2];
    expect(nodeCypher).toContain('n.ontologyId = $ontologyId');
    expect(relCypher).toContain('x.ontologyId = $ontologyId');
    expect(neo4j.isInt(nodeParams.ontologyId)).toBe(true);
    expect(nodeParams.ontologyId.toNumber()).toBe(7);
    expect(neo4j.isInt(relParams.ontologyId)).toBe(true);
    expect(relParams.ontologyId.toNumber()).toBe(7);
  });

  // WD-1672: 간선에 relationId 를 SET 한다 — INTEGER 바인딩(#308), 기존 값은 coalesce 로 지키고, 없으면 null.
  it('관계 MERGE 가 relationId 를 neo4j INTEGER 로 바인딩하고 coalesce 로 SET 한다', async () => {
    const graph = {
      entities: [
        { key: entityKey(incidentId, '사건'), type: 'Incident' as const, name: '사건' },
        { key: entityKey(causeId, '원인'), type: 'Cause' as const, name: '원인' },
      ],
      relations: [
        { subjectKey: entityKey(incidentId, '사건'), type: 'CAUSED_BY', objectKey: entityKey(causeId, '원인'), relationId: 2 },
        { subjectKey: entityKey(causeId, '원인'), type: 'X', objectKey: entityKey(incidentId, '사건') },
      ],
    };
    await loadGraph(graph, { datasetId: 1, chunkId: 1, datasetChunkIds: [1] }, 5, 7 as VerifiedOntologyId);

    const [relCypher, relParams] = runMock.mock.calls[2];
    expect(relCypher).toContain('x.relationId = coalesce(r.relationId, x.relationId)');
    expect(neo4j.isInt(relParams.rels[0].relationId)).toBe(true);
    expect(relParams.rels[0].relationId.toNumber()).toBe(2);
    expect(relParams.rels[1].relationId).toBeNull();
  });

  // WD-1909: 적재 도중 승인된 병합 — 「누전」을 「전기 누전」으로 합친 표.
  const oldKey = entityKey(causeId, '누전');
  const keptKey = entityKey(causeId, '전기 누전');
  const incidentKey = entityKey(incidentId, '사건');
  const row = (values: Record<string, unknown>) => ({ records: [{ get: (k: string) => values[k] }] });
  const MERGED = row({ key: keptKey, name: '전기 누전', aliases: ['누전'] });
  const chunkGraph = () => ({
    entities: [
      { key: oldKey, type: 'Cause' as const, name: '누전' },
      { key: keptKey, type: 'Cause' as const, name: '전기 누전' },
      { key: incidentKey, type: 'Incident' as const, name: '사건' },
    ],
    relations: [
      { subjectKey: incidentKey, type: 'CAUSED_BY', objectKey: oldKey },
      { subjectKey: incidentKey, type: 'CAUSED_BY', objectKey: keptKey, relationId: 2 },
    ],
  });
  const written = () => row({ gone: 0, merged: 1 });

  it.each([
    ['첫 시도에서 노드가 지워지면', [NO_MERGE, row({ gone: 1 })]],
    ['읽기와 쓰기 사이에 병합이 커밋되면', [NO_MERGE, written(), written(), MERGED]],
  ])('%s 새 표로 원본 그래프를 다시 돌려 존치 key 에 쓴다 (WD-1909)', async (_label, firstAttempt) => {
    for (const result of [...firstAttempt, MERGED, written(), written(), MERGED]) runMock.mockResolvedValueOnce(result);
    const graph = chunkGraph();

    await expect(loadGraph(graph, { datasetId: 1, chunkId: 1, datasetChunkIds: [1] }, 1, 5 as VerifiedOntologyId)).resolves.toEqual({ nodes: 2, relations: 1 });

    expect(executeWriteMock).toHaveBeenCalledTimes(2);
    const [nodeParams, relParams] = [runMock.mock.calls.at(-3)![1], runMock.mock.calls.at(-2)![1]];
    expect(nodeParams.entities.map((e: { key: string }) => e.key)).toEqual([keptKey, incidentKey]);
    expect(relParams.rels).toEqual([
      { subjectKey: incidentKey, type: 'CAUSED_BY', objectKey: keptKey, relationId: neo4j.int(2) },
    ]);
    expect(graph).toEqual(chunkGraph());
  });

  it('표 적재는 병합 표를 읽지 않고 받은 그래프를 그대로 쓴다 (WD-1909)', async () => {
    await loadTableGraph(chunkGraph(), 1, 1, 5 as VerifiedOntologyId);
    expect(runMock).toHaveBeenCalledTimes(2);
    expect(runMock.mock.calls[0][1].entities).toHaveLength(3);
    expect(runMock.mock.calls[1][1].rels).toHaveLength(2);
  });
});
