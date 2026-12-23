// rowToGraph / projectTableDataset 단위 테스트(Neo4j·API mock).
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { rowToGraph, projectTableDataset } from './table-projection.js';
import type { MappingSpec } from './table-projection.js';
import { CORE_ONTOLOGY, entityTypeId } from './ontology.js';
import { entityKey } from './resolver.js';

// CORE_ONTOLOGY에 존재하는 타입/속성/트리플로 매핑 구성(Incident.피해액 number, Incident-OCCURRED_AT->Building).
const mapping: MappingSpec = {
  entities: [
    { entityType: 'Incident', nameColumn: 'inc', properties: [{ column: 'loss', propertyName: '피해액' }] },
    { entityType: 'Building', nameColumn: 'bld', properties: [] },
  ],
  relations: [{ subjectRef: 0, relation: 'OCCURRED_AT', objectRef: 1 }],
};

describe('rowToGraph', () => {
  it('행을 엔티티·속성·관계로 변환한다', () => {
    const g = rowToGraph({ inc: '사건1', bld: '건물1', loss: '120000000' }, CORE_ONTOLOGY, mapping);
    expect(g.entities).toHaveLength(2);
    const inc = g.entities.find((e) => e.type === 'Incident')!;
    expect(inc.properties).toEqual({ 피해액: 120000000 }); // number 타입은 숫자로 강제
    expect(g.relations).toHaveLength(1);
    expect(g.relations[0].type).toBe('OCCURRED_AT');
  });

  // WD-1672: 표 투영 간선에도 온톨로지 관계 id 를 싣는다(매핑의 subjectRef/objectRef 엔티티 타입으로 트리플을 찾는다).
  it('관계에 relationId 를 싣고, id 없는 온톨로지면 키 자체가 없다', () => {
    const withId = { ...CORE_ONTOLOGY, relations: CORE_ONTOLOGY.relations.map((r) => (r.relation === 'OCCURRED_AT' ? { ...r, id: 88 } : r)) };
    const g = rowToGraph({ inc: '사건1', bld: '건물1', loss: '' }, withId, mapping);
    expect(g.relations[0].relationId).toBe(88);
    const noId = { ...CORE_ONTOLOGY, relations: CORE_ONTOLOGY.relations.map(({ id: _id, ...r }) => r) };
    const g2 = rowToGraph({ inc: '사건1', bld: '건물1', loss: '' }, noId, mapping);
    expect('relationId' in g2.relations[0]).toBe(false);
  });

  it('빈 nameColumn 엔티티와 그에 의존하는 관계는 skip', () => {
    const g = rowToGraph({ inc: '사건2', bld: '', loss: '' }, CORE_ONTOLOGY, mapping);
    expect(g.entities).toHaveLength(1); // Building skip
    expect(g.relations).toHaveLength(0); // objectRef 없음 → 관계 skip
    expect(g.entities[0].properties).toBeUndefined(); // 빈 속성값 제외
  });

  it('number 속성이 숫자로 파싱 불가하면 문자열로 저장', () => {
    const g = rowToGraph({ inc: '사건3', bld: 'b', loss: 'N/A' }, CORE_ONTOLOGY, mapping);
    const inc = g.entities.find((e) => e.type === 'Incident')!;
    expect(inc.properties).toEqual({ 피해액: 'N/A' });
  });
});

describe('projectTableDataset', () => {
  it('페이지를 순회하며 적재하고 distinct 노드/엣지를 센다', async () => {
    const load = vi.fn().mockResolvedValue({ nodes: 0, relations: 0 });
    const pages: Record<number, { rows: Record<string, unknown>[]; totalPages: number }> = {
      0: { rows: [{ inc: 'A', bld: 'X', loss: '1' }, { inc: 'A', bld: 'X', loss: '1' }], totalPages: 2 },
      1: { rows: [{ inc: 'B', bld: 'X', loss: '2' }], totalPages: 2 },
    };
    const deps = { fetchRows: vi.fn(async (_id: number, page: number) => pages[page]), load };
    const summary = await projectTableDataset(deps, 900, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping);

    expect(summary.rowCount).toBe(3);
    expect(summary.pageCount).toBe(2);
    // 노드 키: A(Incident), X(Building), B(Incident) → 같은 A·X는 병합돼 distinct 3.
    expect(summary.nodeCount).toBe(3);
    expect(load).toHaveBeenCalledTimes(2); // 페이지당 1회
  });

  it('행이 없으면 load를 호출하지 않는다', async () => {
    const load = vi.fn().mockResolvedValue({ nodes: 0, relations: 0 });
    const deps = { fetchRows: vi.fn(async () => ({ rows: [], totalPages: 1 })), load };
    const summary = await projectTableDataset(deps, 901, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping);
    expect(summary.rowCount).toBe(0);
    expect(load).not.toHaveBeenCalled();
  });

  // #678: mergeGraph가 ontologyId를 SET하려면 projectTableDataset이 deps.load에 4번째 인자로 전달해야 한다.
  it('load에 ontologyId를 전달한다', async () => {
    const load = vi.fn().mockResolvedValue({ nodes: 0, relations: 0 });
    const deps = {
      fetchRows: vi.fn(async () => ({ rows: [{ inc: 'A', bld: 'X', loss: '1' }], totalPages: 1 })),
      load,
    };
    await projectTableDataset(deps, 902, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping);
    expect(load).toHaveBeenCalledWith(expect.anything(), 902, CORE_ONTOLOGY.schemaVersion, 5);
  });

  // WD-1664 리뷰 후속: 쪽을 마친 때(load 성공·건너뜀)만 onPageProjected 를 부르고, load 가 실패한 쪽은 부르지 않는다.
  it('투영을 마친 쪽만 onPageProjected 로 행 수를 알린다', async () => {
    const err = new Error('neo4j down');
    const load = vi.fn().mockRejectedValueOnce(err);
    const pages: Record<number, { rows: Record<string, unknown>[]; totalPages: number }> = {
      0: { rows: [{ inc: '', bld: '', loss: '' }, { inc: '', bld: '', loss: '' }], totalPages: 2 }, // 그래프 없음 → load 건너뜀
      1: { rows: [{ inc: 'A', bld: 'X', loss: '1' }], totalPages: 2 }, // load 실패
    };
    const onPageProjected = vi.fn();
    const deps = { fetchRows: vi.fn(async (_id: number, page: number) => pages[page]), load, onPageProjected };
    await expect(projectTableDataset(deps, 903, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping)).rejects.toBe(err);
    expect(onPageProjected.mock.calls).toEqual([[2]]);
  });
});

describe('projectTableDataset 적재 마무리 맞추기(WD-1657)', () => {
  it('버전이 올라가면 투영한 노드 key 집합으로 맞추고 요약에 reconciled 를 싣는다', async () => {
    const load = vi.fn().mockResolvedValue({ nodes: 0, relations: 0 });
    const bumped = { ...CORE_ONTOLOGY, schemaVersion: CORE_ONTOLOGY.schemaVersion + 1 };
    const reconcile = vi.fn().mockResolvedValue({ deleted: 3, renamed: 0 });
    const reconcileEdges = vi.fn().mockResolvedValue({ edgesDeleted: 2, edgesRenamed: 1 });
    const deps = {
      fetchRows: vi.fn(async () => ({ rows: [{ inc: 'A', bld: 'X', loss: '1' }, { inc: 'A', bld: 'X', loss: '1' }], totalPages: 1 })),
      load,
      reconcile: { refetchOntology: vi.fn().mockResolvedValue(bumped), reconcile, reconcileEdges },
    };
    const summary = await projectTableDataset(deps, 903, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping);

    expect(reconcile).toHaveBeenCalledTimes(1);
    const [keys, current] = reconcile.mock.calls[0];
    expect([...keys].sort()).toEqual([
      entityKey(entityTypeId(CORE_ONTOLOGY, 'Building'), 'X'),
      entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), 'A'),
    ].sort());
    expect(current).toBe(bumped);
    // WD-1672: 쓴 간선(두 행이 같은 간선이면 한 번)이 relationId 와 함께 간선 맞추기로 간다.
    expect(reconcileEdges).toHaveBeenCalledTimes(1);
    expect(reconcileEdges).toHaveBeenCalledWith([{
      subjectKey: entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), 'A'), type: 'OCCURRED_AT',
      objectKey: entityKey(entityTypeId(CORE_ONTOLOGY, 'Building'), 'X'), relationId: expect.any(Number),
    }], bumped);
    expect(summary.edgeCount).toBe(1);
    expect(summary.reconciled).toEqual({ deleted: 3, renamed: 0, edgesDeleted: 2, edgesRenamed: 1 });
  });

  it('reconcile 을 안 주면 reconciled 는 모두 0', async () => {
    const deps = { fetchRows: vi.fn(async () => ({ rows: [], totalPages: 1 })), load: vi.fn() };
    const summary = await projectTableDataset(deps, 904, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping);
    expect(summary.reconciled).toEqual({ deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 });
  });

  // WD-1657: 페이지 쓰기가 도중에 실패해도 이미 쓴 노드를 맞춘 뒤 원래 오류를 던진다.
  it('load 가 실패하면 그 페이지 key 까지 맞춘 뒤 원래 오류를 던진다', async () => {
    const boom = new Error('neo4j write failed');
    const bumped = { ...CORE_ONTOLOGY, schemaVersion: CORE_ONTOLOGY.schemaVersion + 1 };
    const reconcile = vi.fn().mockResolvedValue({ deleted: 0, renamed: 1 });
    const reconcileEdges = vi.fn().mockResolvedValue({ edgesDeleted: 0, edgesRenamed: 0 });
    const deps = {
      fetchRows: vi.fn(async () => ({ rows: [{ inc: 'A', bld: 'X', loss: '1' }], totalPages: 1 })),
      load: vi.fn().mockRejectedValue(boom),
      reconcile: { refetchOntology: vi.fn().mockResolvedValue(bumped), reconcile, reconcileEdges },
    };
    await expect(projectTableDataset(deps, 905, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping)).rejects.toBe(boom);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect([...reconcile.mock.calls[0][0]].sort()).toEqual([
      entityKey(entityTypeId(CORE_ONTOLOGY, 'Building'), 'X'),
      entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), 'A'),
    ].sort());
    // WD-1672: load 가 실패한 페이지가 쓰려던 간선도 load 전에 모아 맞춘다.
    expect(reconcileEdges).toHaveBeenCalledTimes(1);
    expect(reconcileEdges.mock.calls[0][0]).toHaveLength(1);
  });
});

describe('projectTableDataset 긴 이름 건너뛰기(WD-1726)', () => {
  // 단언이 실패해도 console spy 가 다음 테스트로 새지 않게 되돌린다.
  afterEach(() => vi.restoreAllMocks());

  const long = '가'.repeat(501);

  it('긴 이름 엔티티와 그 관계만 건너뛰고 수를 요약에 싣는다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const load = vi.fn().mockResolvedValue({ nodes: 0, relations: 0 });
    const rows = [{ inc: 'A', bld: long }, { inc: 'A', bld: long }, { inc: 'B', bld: 'X' }];
    const deps = { fetchRows: vi.fn(async () => ({ rows, totalPages: 1 })), load };
    const summary = await projectTableDataset(deps, 906, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping);

    const graph = load.mock.calls[0][0];
    expect(graph.entities.map((e: { name: string }) => e.name)).not.toContain(long);
    expect(graph.relations).toHaveLength(1);
    expect(summary).toMatchObject({
      rowCount: 3, nodeCount: 3, edgeCount: 1, skippedLongNames: { entities: 1, relations: 1 },
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('건너뛴 것이 없으면 요약에 skippedLongNames 키가 없다', async () => {
    const deps = { fetchRows: vi.fn(async () => ({ rows: [{ inc: 'A', bld: 'X' }], totalPages: 1 })), load: vi.fn() };
    const summary = await projectTableDataset(deps, 907, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping);
    expect('skippedLongNames' in summary).toBe(false);
  });

  it('한 쪽의 엔티티가 모두 긴 이름이면 load 를 부르지 않고 그 쪽 행 수는 알린다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const load = vi.fn().mockResolvedValue({ nodes: 0, relations: 0 });
    const pages: Record<number, { rows: Record<string, unknown>[]; totalPages: number }> = {
      0: { rows: [{ inc: long, bld: `${long}나` }, { inc: long, bld: `${long}나` }], totalPages: 2 }, // 전부 긴 이름
      1: { rows: [{ inc: 'A', bld: 'X' }], totalPages: 2 },
    };
    const onPageProjected = vi.fn();
    const deps = { fetchRows: vi.fn(async (_id: number, page: number) => pages[page]), load, onPageProjected };
    const summary = await projectTableDataset(deps, 909, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping);

    expect(load).toHaveBeenCalledTimes(1); // 둘째 쪽만
    expect(onPageProjected.mock.calls).toEqual([[2], [1]]);
    expect(summary).toMatchObject({
      rowCount: 3, nodeCount: 2, edgeCount: 1, skippedLongNames: { entities: 2, relations: 1 },
    });
  });

  it('load 가 실패해도 건너뛴 수는 경고로 남긴다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const boom = new Error('neo4j write failed');
    const deps = {
      fetchRows: vi.fn(async () => ({ rows: [{ inc: 'A', bld: long }], totalPages: 1 })),
      load: vi.fn().mockRejectedValue(boom),
    };
    await expect(projectTableDataset(deps, 908, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping)).rejects.toBe(boom);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
