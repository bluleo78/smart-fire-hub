// rowToGraph / projectTableDataset 단위 테스트(Neo4j·API mock).
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { rowToGraph, projectTableDataset, RunStoppedError } from './table-projection.js';
import type { DatasetMapping, MappingSpec } from './table-projection.js';
import { CORE_ONTOLOGY, entityTypeId } from './ontology.js';
import { entityKey } from './resolver.js';
import {
  edgeIdsOf, type CleanupCounts, type StaleItems, type UnwrittenProperties, type WrittenItems,
} from './table-cleanup.js';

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

describe('projectTableDataset 정정값 이름 옮기기(WD-1912)', () => {
  const rows = { rows: [{ inc: 'A', bld: 'X', loss: '1' }], totalPages: 1 };

  it('첫 적재 전에 투영이 쓰는 온톨로지로 한 번 부른다', async () => {
    const order: string[] = [];
    const moveRenamedCorrections = vi.fn(async () => { order.push('move'); });
    const deps = {
      fetchRows: vi.fn(async () => { order.push('fetch'); return rows; }),
      load: vi.fn(async () => { order.push('load'); return { nodes: 0, relations: 0 }; }),
      moveRenamedCorrections,
    };
    await projectTableDataset(deps, 904, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping);
    expect(order).toEqual(['move', 'fetch', 'load']);
    expect(moveRenamedCorrections).toHaveBeenCalledWith(CORE_ONTOLOGY);
  });

  it('옮기기가 실패하면 적재하지 않고 투영이 실패한다', async () => {
    const err = new Error('neo4j down');
    const load = vi.fn();
    const deps = {
      fetchRows: vi.fn(async () => rows), load,
      moveRenamedCorrections: vi.fn(async () => { throw err; }),
    };
    await expect(projectTableDataset(deps, 905, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping)).rejects.toBe(err);
    expect(load).not.toHaveBeenCalled();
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

describe('projectTableDataset 사라진 것 정리(WD-1832)', () => {
  afterEach(() => vi.restoreAllMocks());

  type Row = Record<string, unknown>;
  const NO_COUNTS = { nodesDeleted: 0, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0 };
  const COUNTS: CleanupCounts = { nodesDeleted: 1, nodesDetached: 2, nodesKept: 5, edgesDeleted: 3, edgesDetached: 4 };
  const STALE: StaleItems = { nodes: [{ key: '1:zztest_옛것', revision: '' }], edges: [], properties: [] };
  const incidentKey = (name: string) => entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), name);
  const buildingKey = (name: string) => entityKey(entityTypeId(CORE_ONTOLOGY, 'Building'), name);
  // id 순 행 n 개.
  const makeRows = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ id: i + 1, inc: `사건${i + 1}`, bld: '건물' }));

  // api 처럼 지금의 행 배열을 id 순 OFFSET 으로 잘라 준다. afterRead 는 n 번째(1부터) 조회 직후 표를 바꾼다.
  function table(initial: Row[], afterRead: Record<number, (rows: Row[]) => Row[]> = {}) {
    let rows = initial;
    let reads = 0;
    return vi.fn(async (_id: number, page: number, size: number) => {
      const result = { rows: rows.slice(page * size, (page + 1) * size), totalPages: Math.ceil(rows.length / size) };
      reads += 1;
      rows = afterRead[reads]?.(rows) ?? rows;
      return result;
    });
  }

  // 정리 의존성까지 갖춘 deps.
  function depsWith(fetchRows: ReturnType<typeof table>, stale: StaleItems = STALE) {
    return {
      fetchRows,
      load: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
      cleanup: {
        findStale: vi.fn(async (_written: WrittenItems) => stale),
        removeStale: vi.fn(async (_stale: StaleItems) => COUNTS),
        readMapping: vi.fn(async (): Promise<DatasetMapping | null> => ({ spec: mapping, status: 'active', ontologyId: 5 })),
      },
    };
  }
  const project = (deps: Parameters<typeof projectTableDataset>[0]) =>
    projectTableDataset(deps, 910, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping);

  it('후보가 없으면 표를 한 번만 읽고 removeStale 을 부르지 않는다', async () => {
    const deps = depsWith(table(makeRows(2)), { nodes: [], edges: [], properties: [] });
    const summary = await project(deps);
    expect(deps.fetchRows).toHaveBeenCalledTimes(1);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual(NO_COUNTS);
  });

  it('후보가 있고 두 읽기가 같으면 후보 그대로 한 번 지우고 수를 요약에 싣는다', async () => {
    const onPageProjected = vi.fn();
    const deps = { ...depsWith(table(makeRows(250))), onPageProjected };
    const summary = await project(deps);
    expect(deps.fetchRows).toHaveBeenCalledTimes(4);
    expect(deps.cleanup.removeStale).toHaveBeenCalledTimes(1);
    expect(deps.cleanup.removeStale).toHaveBeenCalledWith(STALE);
    expect(summary.cleanup).toEqual(COUNTS);
    // 확인용 두 번째 읽기는 투영한 행으로 세지 않는다.
    expect(onPageProjected.mock.calls).toEqual([[200], [50]]);
    expect(deps.load).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['앞 행 하나가 지워져 201번째 행을 건너뜀', (rows: Row[]) => rows.slice(1)],
    ['하나 지우고 하나 더해 총수가 같음', (rows: Row[]) => [...rows.slice(1), { id: 251, inc: '새 사건', bld: '건물' }]],
    ['표 전체 교체로 id 가 1부터 다시 매겨짐', (rows: Row[]) => rows.slice(1).map((r, i) => ({ ...r, id: i + 1 }))],
  ])('읽는 도중 %s: 지우지 않고 rows_changed', async (_name, change) => {
    const deps = depsWith(table(makeRows(250), { 1: change }));
    const summary = await project(deps);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, skipped: 'rows_changed' });
  });

  it.each(['fetchRows', 'load'])('둘째 쪽 %s 가 던지면 정리하지 않고 원래 오류를 던진다', async (failing) => {
    const boom = new Error('boom');
    const deps = depsWith(table(makeRows(250)));
    if (failing === 'load') deps.load.mockResolvedValueOnce({ nodes: 0, relations: 0 }).mockRejectedValueOnce(boom);
    else {
      const read = deps.fetchRows.getMockImplementation()!;
      deps.fetchRows.mockImplementation(async (id, page, size) => {
        if (page === 1) throw boom;
        return read(id, page, size);
      });
    }
    await expect(project(deps)).rejects.toBe(boom);
    expect(deps.cleanup.findStale).not.toHaveBeenCalled();
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
  });

  it('행이 0개면 쓴 것이 없는 채로 후보를 찾는다', async () => {
    const deps = depsWith(table([]));
    const summary = await project(deps);
    expect(deps.cleanup.findStale).toHaveBeenCalledWith(
      { nodeKeys: new Set(), edgeIds: new Set() }, expect.anything(), expect.any(Map),
    );
    expect(summary.cleanup).toEqual(COUNTS);
  });

  it('긴 이름으로 건너뛴 노드·간선도 쓴 것으로 쳐서 예전에 적재한 것을 지우지 않는다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const long = '가'.repeat(501);
    const deps = depsWith(table([{ id: 1, inc: 'A', bld: long }]));
    await project(deps);
    const written = deps.cleanup.findStale.mock.calls[0][0];
    expect(written.nodeKeys).toContain(buildingKey(long));
    expect(written.edgeIds).toContain(
      edgeIdsOf({ subjectKey: incidentKey('A'), type: 'OCCURRED_AT', objectKey: buildingKey(long) })[0],
    );
  });

  it('병합된 이름은 존치 key 로 적재하고, 중복 없이 센다', async () => {
    const redirects = new Map([[incidentKey('옛이름'), incidentKey('존치이름')]]);
    const rows = [{ id: 1, inc: '옛이름', bld: 'X' }, { id: 2, inc: '존치이름', bld: 'X' }];
    const deps = { ...depsWith(table(rows)), loadRedirects: vi.fn(async () => redirects) };
    const summary = await project(deps);
    const graph = deps.load.mock.calls[0][0];
    expect(graph.entities.map((e: { key: string }) => e.key)).not.toContain(incidentKey('옛이름'));
    expect(summary).toMatchObject({ nodeCount: 2, edgeCount: 1 });
  });

  // 투영과 확인 읽기는 오래 걸린다 — 그동안 승인된 병합의 존치 노드는 표에 남은 행이 옮겨 간 곳이라 지우면 안 된다.
  it('투영을 시작한 뒤 병합이 승인되면 존치 노드·간선을 후보에서 뺀다', async () => {
    const keeper = incidentKey('A 존치');
    const keeperEdge = {
      subjectKey: keeper, type: 'OCCURRED_AT', objectKey: buildingKey('X'), subjectRevision: '', objectRevision: '',
    };
    const loadRedirects = vi.fn()
      .mockResolvedValueOnce(new Map())
      .mockResolvedValue(new Map([[incidentKey('A'), keeper]]));
    const stale: StaleItems = { nodes: [{ key: keeper, revision: '' }, ...STALE.nodes], edges: [keeperEdge], properties: [] };
    const deps = { ...depsWith(table([{ id: 1, inc: 'A', bld: 'X' }]), stale), loadRedirects };
    const summary = await project(deps);
    expect(deps.cleanup.removeStale).toHaveBeenCalledWith(STALE);
    expect(summary.cleanup).toEqual(COUNTS);
  });

  // 삭제 직전에 매핑을 다시 읽는다 — 옛 매핑 기준의 「쓰지 않은 것」으로 지우면 안 된다.
  const current: DatasetMapping = { spec: mapping, status: 'active', ontologyId: 5 };

  it.each<[string, DatasetMapping | null]>([
    ['매핑 spec 이 바뀜', { ...current, spec: { ...mapping, relations: [] } }],
    ['이름 칸이 바뀜', { ...current, spec: { ...mapping, entities: [{ ...mapping.entities[0], nameColumn: 'inc2' }, mapping.entities[1]] } }],
    ['매핑이 삭제됨', null],
    ['매핑이 비활성이 됨', { ...current, status: 'draft' }],
    ['다른 온톨로지로 바뀜', { ...current, ontologyId: 6 }],
  ])('투영 도중 %s: 지우지 않고 mapping_changed', async (_name, latest) => {
    const deps = depsWith(table(makeRows(2)));
    deps.cleanup.readMapping.mockResolvedValue(latest);
    const summary = await project(deps);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, skipped: 'mapping_changed' });
  });

  // 이름 칸을 rename 하면 모든 행에서 이름이 비어 두 읽기가 같다 — 행 비교로는 잡히지 않는 경우다.
  it('이름 칸 rename 으로 모든 행의 이름이 비어 두 읽기가 같아도 지우지 않는다', async () => {
    const renamed = [{ id: 1, inc2: '사건1', bld2: '건물' }];
    const deps = depsWith(table(renamed));
    deps.cleanup.readMapping.mockResolvedValue({
      ...current,
      spec: { ...mapping, entities: mapping.entities.map((e) => ({ ...e, nameColumn: `${e.nameColumn}2` })) },
    });
    const summary = await project(deps);
    expect(deps.fetchRows).toHaveBeenCalledTimes(2);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, skipped: 'mapping_changed' });
  });

  it('매핑이 그대로면(키 순서만 달라도) 지운다', async () => {
    const reordered: MappingSpec = {
      relations: mapping.relations.map((r) => ({ objectRef: r.objectRef, relation: r.relation, subjectRef: r.subjectRef })),
      entities: mapping.entities.map((e) => ({ properties: e.properties, nameColumn: e.nameColumn, entityType: e.entityType })),
    };
    const deps = depsWith(table(makeRows(2)));
    deps.cleanup.readMapping.mockResolvedValue({ ...current, spec: reordered });
    const summary = await project(deps);
    expect(deps.cleanup.removeStale).toHaveBeenCalledWith(STALE);
    expect(summary.cleanup).toEqual(COUNTS);
  });

  it.each(['readMapping', '확인 읽기'])('%s 가 던지면 failed 이고 지우지 않는다', async (failing) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = depsWith(table(makeRows(2)));
    if (failing === 'readMapping') deps.cleanup.readMapping.mockRejectedValue(new Error('api down'));
    else {
      const read = deps.fetchRows.getMockImplementation()!;
      deps.fetchRows.mockImplementationOnce(read).mockRejectedValueOnce(new Error('api down'));
    }
    const summary = await project(deps);
    expect(deps.fetchRows).toHaveBeenCalledTimes(2);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, failed: true });
  });

  it.each([undefined, null, -1, 1.5, '2', NaN])('totalPages 가 %s 면 던지고 정리하지 않는다', async (bad) => {
    const deps = depsWith(table(makeRows(2)));
    deps.fetchRows.mockImplementation(async () => ({ rows: makeRows(2), totalPages: bad as number }));
    await expect(project(deps)).rejects.toThrow('전체 쪽 수');
    expect(deps.cleanup.findStale).not.toHaveBeenCalled();
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
  });

  it('removeStale 이 던지면 failed 로 표시하고 투영 요약은 돌려준다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = depsWith(table(makeRows(2)));
    deps.cleanup.removeStale.mockRejectedValueOnce(new Error('neo4j down'));
    const summary = await project(deps);
    expect(summary.rowCount).toBe(2);
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, failed: true });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

// 비운 칸(WD-1833): 이번 실행의 어느 행도 값을 쓰지 않은 온톨로지 속성만 지울 후보로 넘기고, 정리와 같은 조건에서만 지운다.
describe('projectTableDataset 비운 칸의 옛 값 지우기(WD-1833)', () => {
  afterEach(() => vi.restoreAllMocks());

  type Row = Record<string, unknown>;
  const NO_COUNTS = { nodesDeleted: 0, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0 };
  const CLEARED: CleanupCounts = { ...NO_COUNTS, propertiesCleared: 1 };
  const key = (name: string) => entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), name);
  const current: DatasetMapping = { spec: mapping, status: 'active', ontologyId: 5 };
  const blank = (name: string) => ({ key: key(name), revision: 'r', type: 'Incident', names: ['피해액'] });

  // 후보는 그대로 「그래프에 옛 값이 있다」고 답하는 정리 의존성. unwritten 에 넘어온 후보를 모은다.
  function depsWith(rows: Row[], found: StaleItems = { nodes: [], edges: [], properties: [blank('A')] }) {
    const unwritten: UnwrittenProperties[] = [];
    return {
      unwritten,
      fetchRows: vi.fn(async () => ({ rows, totalPages: 1 })),
      load: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
      reconcile: {
        refetchOntology: vi.fn(async () => CORE_ONTOLOGY),
        reconcile: vi.fn(async () => ({ deleted: 0, renamed: 0 })),
      },
      loadRedirects: vi.fn(async (): Promise<Map<string, string>> => new Map()),
      cleanup: {
        findStale: vi.fn(async (_written: WrittenItems, items: Iterable<UnwrittenProperties>) => {
          // 넘어오는 것은 이번에 쓴 노드 전부다 — 비운 칸 판단은 이름이 있는 항목만 본다.
          unwritten.push(...[...items].filter((item) => item.names.length > 0));
          return found;
        }),
        removeStale: vi.fn(async (_stale: StaleItems) => CLEARED),
        readMapping: vi.fn(async (): Promise<DatasetMapping | null> => current),
      },
    };
  }
  const project = (deps: Parameters<typeof projectTableDataset>[0], spec = mapping, ontology = CORE_ONTOLOGY) =>
    projectTableDataset(deps, 911, ontology, 5 as VerifiedOntologyId, spec);
  const row = (inc: string, loss?: unknown): Row => ({ id: 1, inc, bld: 'X', loss });

  it('비운 칸의 속성만 후보로 넘긴다 — 온톨로지 속성이 없는 타입의 노드는 넘기지 않는다', async () => {
    const deps = depsWith([row('A', ' '), row('B', '10'), row('C', 0)]);
    await project(deps);
    expect(deps.unwritten).toEqual([{ key: key('A'), names: ['피해액'] }]);
  });

  it.each([['먼저', ['5', '']], ['나중에', ['', '5']]])('같은 노드를 쓰는 다른 행이 값을 %s 쓰면 후보가 아니다', async (_n, [first, second]) => {
    const deps = depsWith([row('A', first), row('A', second)]);
    await project(deps);
    expect(deps.unwritten).toEqual([]);
  });

  // 다 쓴 노드는 지도에서 빠지고, 아무것도 쓰지 않은 노드는 타입 공용 값을 함께 쓴다(리뷰 D6) — 그래도 뜻은 같다.
  it('여러 행이 속성을 나눠 써서 다 채운 노드는 뒤의 빈 행 때문에 다시 후보가 되지 않고, 다른 노드에 영향이 없다', async () => {
    const spec: MappingSpec = {
      ...mapping,
      entities: [
        { ...mapping.entities[0], properties: [...mapping.entities[0].properties, { column: 'memo', propertyName: '비고' }] },
        mapping.entities[1],
      ],
    };
    const ontology = {
      ...CORE_ONTOLOGY,
      entities: CORE_ONTOLOGY.entities.map((e) => (e.type !== 'Incident' ? e : {
        ...e, properties: [...e.properties!, { name: '비고', description: '', dataType: 'text' as const }],
      })),
    };
    const full = (inc: string, loss: string, memo: string): Row => ({ ...row(inc, loss), memo });
    const deps = depsWith([
      full('A', '5', ''), full('B', '', ''), full('A', '', 'm'), full('A', '', ''), full('C', '', 'm'), full('B', '', ''), full('D', '', ''),
    ]);
    await project(deps, spec, ontology);
    expect(deps.unwritten).toEqual([
      { key: key('B'), names: ['피해액', '비고'] },
      { key: key('C'), names: ['피해액'] },
      { key: key('D'), names: ['피해액', '비고'] },
    ]);
  });

  it('한 행의 두 엔티티가 같은 노드를 가리키면 한쪽만 값을 써도 후보가 아니다', async () => {
    const spec: MappingSpec = {
      entities: [mapping.entities[0], { entityType: 'Incident', nameColumn: 'inc2', properties: [] }], relations: [],
    };
    const deps = depsWith([{ id: 1, inc: 'A', inc2: 'A', loss: '5' }, { id: 2, inc2: 'B' }]);
    await project(deps, spec);
    expect(deps.unwritten.map((u) => u.key)).toEqual([key('B')]);
  });

  it('매핑에서 뺀 속성도 후보다. 예약 속성명은 온톨로지에 있어도 후보가 아니다', async () => {
    const spec: MappingSpec = { ...mapping, entities: [{ ...mapping.entities[0], properties: [] }, mapping.entities[1]] };
    const ontology = {
      ...CORE_ONTOLOGY,
      entities: CORE_ONTOLOGY.entities.map((e) => (e.type !== 'Incident' ? e : {
        ...e, properties: [...e.properties!, { name: 'aliases', description: '', dataType: 'text' as const }],
      })),
    };
    const deps = depsWith([row('A', '5')]);
    await project(deps, spec, ontology);
    expect(deps.unwritten).toEqual([{ key: key('A'), names: ['피해액'] }]);
  });

  it('병합으로 돌려 쓴 노드는 존치 key 로 모아 판단한다', async () => {
    const redirects = new Map([[key('옛이름'), key('존치')], [key('옛이름2'), key('존치2')]]);
    const deps = depsWith([row('옛이름', '5'), row('존치', ''), row('옛이름2', '')]);
    deps.loadRedirects.mockResolvedValue(redirects);
    await project(deps);
    expect(deps.unwritten).toEqual([{ key: key('존치2'), names: ['피해액'] }]);
  });

  it('긴 이름으로 건너뛴 노드는 쓰지 않았으므로 후보가 아니다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = depsWith([row('가'.repeat(501), '')]);
    await project(deps);
    expect(deps.unwritten).toEqual([]);
  });

  it('사라진 노드가 없어도 비운 칸이 있으면 확인 읽기·매핑·온톨로지 확인을 거쳐 지운다', async () => {
    const deps = depsWith([row('A', '')]);
    const summary = await project(deps);
    expect(deps.fetchRows).toHaveBeenCalledTimes(2);
    expect(deps.cleanup.readMapping).toHaveBeenCalledTimes(1);
    expect(deps.reconcile.refetchOntology).toHaveBeenCalledTimes(2); // 마무리 맞추기 + 지우기 직전
    expect(deps.cleanup.removeStale).toHaveBeenCalledWith({ nodes: [], edges: [], properties: [blank('A')] });
    expect(summary.cleanup).toEqual(CLEARED);
  });

  it('정리할 것이 없으면 확인 읽기와 지우기는 하지 않고, 매핑과 온톨로지 버전은 확인한다', async () => {
    const deps = depsWith([row('A', '')], { nodes: [], edges: [], properties: [] });
    const summary = await project(deps);
    expect(deps.fetchRows).toHaveBeenCalledTimes(1);
    expect(deps.cleanup.readMapping).toHaveBeenCalledTimes(1);
    expect(deps.reconcile.refetchOntology).toHaveBeenCalledTimes(2);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual(NO_COUNTS);
  });

  // 정리할 것이 없어도 옛 매핑·옛 온톨로지로 쓴 결과는 성공이 아니다 — 다시 돌게 알린다.
  it.each([
    ['매핑', 'mapping_changed'], ['온톨로지', 'ontology_changed'],
  ])('정리할 것이 없어도 %s이 바뀌었으면 %s', async (what, skipped) => {
    const deps = depsWith([row('A', '5')], { nodes: [], edges: [], properties: [] });
    if (what === '매핑') deps.cleanup.readMapping.mockResolvedValue({ ...current, status: 'draft' });
    else {
      deps.reconcile.refetchOntology.mockResolvedValueOnce(CORE_ONTOLOGY)
        .mockResolvedValue({ ...CORE_ONTOLOGY, schemaVersion: CORE_ONTOLOGY.schemaVersion + 1 });
    }
    const summary = await project(deps);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, skipped });
  });

  it('사라진 노드만 있어도 온톨로지가 바뀌었으면 지우지 않는다', async () => {
    const deps = depsWith([row('A', '5')], { nodes: [{ key: key('옛것'), revision: '' }], edges: [], properties: [] });
    deps.reconcile.refetchOntology.mockResolvedValueOnce(CORE_ONTOLOGY)
      .mockResolvedValue({ ...CORE_ONTOLOGY, schemaVersion: CORE_ONTOLOGY.schemaVersion + 1 });
    expect((await project(deps)).cleanup).toEqual({ ...NO_COUNTS, skipped: 'ontology_changed' });
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
  });

  it('정리할 것이 없어도 매핑 확인이 던지면 failed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = depsWith([row('A', '5')], { nodes: [], edges: [], properties: [] });
    deps.cleanup.readMapping.mockRejectedValue(new Error('api down'));
    expect((await project(deps)).cleanup).toEqual({ ...NO_COUNTS, failed: true });
  });

  // 옛 이름의 값을 찾을 수 있게: 이번에 쓴 노드 전부와, 타입마다의 온톨로지 속성 이름(속성 없는 타입 포함)을 넘긴다.
  it('이번에 쓴 노드 전부와 타입별 속성 이름을 findStale 에 넘긴다', async () => {
    const deps = depsWith([row('A', '5')]);
    let keys: string[] = [];
    deps.cleanup.findStale.mockImplementation(async (...args: unknown[]) => {
      keys = [...args[1] as Iterable<UnwrittenProperties>].map((item) => item.key);
      return { nodes: [], edges: [], properties: [] };
    });
    await project(deps);
    expect(keys).toEqual([key('A'), entityKey(entityTypeId(CORE_ONTOLOGY, 'Building'), 'X')]);
    const byType = (deps.cleanup.findStale.mock.calls[0] as unknown[])[2] as Map<string, ReadonlySet<string>>;
    expect([...byType.keys()].sort()).toEqual(CORE_ONTOLOGY.entities.map((e) => e.type).sort());
    expect(byType.get('Incident')).toContain('피해액');
  });

  it('확인 읽기에서 비었던 칸이 채워져 있으면 지우지 않고 rows_changed', async () => {
    const deps = depsWith([row('A', '')]);
    deps.fetchRows.mockResolvedValueOnce({ rows: [row('A', '')], totalPages: 1 })
      .mockResolvedValueOnce({ rows: [row('A', '7')], totalPages: 1 });
    const summary = await project(deps);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, skipped: 'rows_changed' });
  });

  it('매핑이 바뀌었으면 지우지 않고 mapping_changed', async () => {
    const deps = depsWith([row('A', '')]);
    deps.cleanup.readMapping.mockResolvedValue({ ...current, status: 'draft' });
    const summary = await project(deps);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, skipped: 'mapping_changed' });
  });

  it.each([['투영 도중', 1], ['확인 읽기 도중', 2]])('온톨로지가 %s 바뀌었으면 지우지 않고 ontology_changed', async (_n, changedAt) => {
    const deps = depsWith([row('A', '')]);
    let reads = 0;
    deps.reconcile.refetchOntology.mockImplementation(async () => {
      reads += 1;
      return reads >= changedAt ? { ...CORE_ONTOLOGY, schemaVersion: CORE_ONTOLOGY.schemaVersion + 1 } : CORE_ONTOLOGY;
    });
    const summary = await project(deps);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, skipped: 'ontology_changed' });
  });

  it('지우기 직전 온톨로지를 읽지 못하면 failed 이고 지우지 않는다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = depsWith([row('A', '')]);
    deps.reconcile.refetchOntology.mockResolvedValueOnce(CORE_ONTOLOGY).mockRejectedValueOnce(new Error('api down'));
    const summary = await project(deps);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, failed: true });
  });

  // 존치 노드(K)에 이제 돌려 쓰일 행(L)이 값을 가질 수 있다 — 이번 실행이 모은 것으로는 K 를 판단할 수 없다.
  it('도중에 승인된 병합이 걸린 노드는 건너뛰고 mergeSkipped 로 센다', async () => {
    const found: StaleItems = { nodes: [], edges: [], properties: [blank('K'), blank('A')] };
    const deps = depsWith([row('K', ''), row('L', '5'), row('A', '')], found);
    deps.loadRedirects.mockResolvedValueOnce(new Map()).mockResolvedValue(new Map([[key('L'), key('K')]]));
    deps.cleanup.removeStale.mockResolvedValue({ ...CLEARED, mergeSkipped: 2 });
    const summary = await project(deps);
    expect(deps.cleanup.removeStale).toHaveBeenCalledWith({ nodes: [], edges: [], properties: [blank('A')] });
    expect(summary.cleanup).toEqual({ ...CLEARED, mergeSkipped: 3 });
  });
});

// 연결을 바꾸기 전 온톨로지(WD-1880): 이 데이터셋의 것을 「이번에 쓴 것 없음」으로 정리하되 지금 온톨로지와 같은 보호를 거친다.
describe('projectTableDataset 앞 온톨로지 정리(WD-1880)', () => {
  afterEach(() => vi.restoreAllMocks());

  const NO_COUNTS = { nodesDeleted: 0, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0 };
  const COUNTS: CleanupCounts = { nodesDeleted: 1, nodesDetached: 2, nodesKept: 5, edgesDeleted: 3, edgesDetached: 4 };
  const NOTHING: StaleItems = { nodes: [], edges: [], properties: [] };
  const OLD: StaleItems = { nodes: [{ key: '1:zztest_앞', revision: '' }], edges: [], properties: [] };
  const current: DatasetMapping = { spec: mapping, status: 'active', ontologyId: 5 };

  // 앞 온톨로지 하나의 정리 의존성.
  const previousOf = (found: StaleItems, counts: CleanupCounts = COUNTS) => ({
    findStale: vi.fn(async () => found),
    removeStale: vi.fn(async (_stale: StaleItems) => counts),
  });

  function depsWith(previous: ReturnType<typeof previousOf>[], stale: StaleItems = NOTHING) {
    return {
      fetchRows: vi.fn(async () => ({ rows: [{ id: 1, inc: 'A', bld: 'X' }], totalPages: 1 })),
      load: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
      cleanup: {
        findStale: vi.fn(async () => stale),
        removeStale: vi.fn(async (_stale: StaleItems) => COUNTS),
        readMapping: vi.fn(async (): Promise<DatasetMapping | null> => current),
        previous,
      },
    };
  }
  const project = (deps: Parameters<typeof projectTableDataset>[0]) =>
    projectTableDataset(deps, 912, CORE_ONTOLOGY, 5 as VerifiedOntologyId, mapping);

  it('지금 온톨로지에 지울 것이 없으면 표를 다시 읽지 않고, 매핑 확인을 거쳐 앞 온톨로지를 지우고 수를 더한다', async () => {
    const previous = previousOf(OLD);
    const deps = depsWith([previous]);
    const summary = await project(deps);
    expect(deps.fetchRows).toHaveBeenCalledTimes(1);
    expect(deps.cleanup.readMapping).toHaveBeenCalledTimes(1);
    expect(previous.removeStale.mock.calls).toEqual([[OLD]]);
    expect(deps.cleanup.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual(COUNTS);
  });

  it('지금 것과 앞 것 모두 있으면 지금 것을 먼저 지우고 수를 합친다', async () => {
    const previous = previousOf(OLD);
    const deps = depsWith([previous], { nodes: [{ key: '1:zztest_지금', revision: '' }], edges: [], properties: [] });
    const summary = await project(deps);
    expect(deps.cleanup.removeStale.mock.invocationCallOrder[0])
      .toBeLessThan(previous.removeStale.mock.invocationCallOrder[0]);
    expect(summary.cleanup).toEqual({ nodesDeleted: 2, nodesDetached: 4, nodesKept: 10, edgesDeleted: 6, edgesDetached: 8 });
  });

  it('매핑이 바뀌었으면 앞 온톨로지도 지우지 않는다', async () => {
    const previous = previousOf(OLD);
    const deps = depsWith([previous]);
    deps.cleanup.readMapping.mockResolvedValue({ ...current, status: 'draft' });
    const summary = await project(deps);
    expect(previous.removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, skipped: 'mapping_changed' });
  });

  it('앞 온톨로지 지우기가 던지면 failed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const previous = previousOf(OLD);
    previous.removeStale.mockRejectedValue(new Error('neo4j down'));
    expect((await project(depsWith([previous]))).cleanup).toEqual({ ...NO_COUNTS, failed: true });
  });

  it('앞 온톨로지에서 건너뛴 병합·비운 속성 수도 합계에 더한다', async () => {
    const previous = previousOf(OLD, { ...NO_COUNTS, mergeSkipped: 1, propertiesCleared: 2 });
    expect((await project(depsWith([previous]))).cleanup).toEqual({ ...NO_COUNTS, mergeSkipped: 1, propertiesCleared: 2 });
  });

  it('지금 것을 지우려는데 읽는 도중 행이 바뀌었으면 앞 온톨로지도 지우지 않고 rows_changed', async () => {
    const previous = previousOf(OLD);
    const deps = depsWith([previous], { nodes: [{ key: '1:zztest_지금', revision: '' }], edges: [], properties: [] });
    deps.fetchRows
      .mockResolvedValueOnce({ rows: [{ id: 1, inc: 'A', bld: 'X' }], totalPages: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 1, inc: 'B', bld: 'X' }], totalPages: 1 });
    expect((await project(deps)).cleanup).toEqual({ ...NO_COUNTS, skipped: 'rows_changed' });
    expect(previous.removeStale).not.toHaveBeenCalled();
  });

  it('앞 온톨로지 하나를 읽지 못해도 지금 온톨로지와 나머지는 정리하고 failed 로 알린다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const previous = previousOf(OLD);
    previous.findStale.mockRejectedValue(new Error('neo4j down'));
    const other = previousOf(OLD);
    const deps = depsWith([previous, other], { nodes: [{ key: '1:zztest_지금', revision: '' }], edges: [], properties: [] });
    expect((await project(deps)).cleanup)
      .toEqual({ nodesDeleted: 2, nodesDetached: 4, nodesKept: 10, edgesDeleted: 6, edgesDetached: 8, failed: true });
    expect(deps.cleanup.removeStale).toHaveBeenCalledTimes(1);
    expect(other.removeStale).toHaveBeenCalledWith(OLD);
  });

  // 취소·임대 상실은 정리 실패가 아니다 — 남은 앞 온톨로지를 조회하지도, 실패 로그를 남기지도 않는다.
  it.each([
    ['조회', 'findStale'],
    ['지우기', 'removeStale'],
  ] as const)('앞 온톨로지 %s 도중 멈추면 다음 것을 조회하지 않고 로그 없이 failed 로 끝낸다', async (_name, step) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let stopped = false;
    const previous = previousOf(OLD);
    previous[step].mockImplementation(async () => {
      stopped = true;
      throw new RunStoppedError('취소');
    });
    const next = previousOf(OLD);
    const deps = depsWith([previous, next]);
    const assertActive = () => { if (stopped) throw new RunStoppedError('취소'); };
    const summary = await project({ ...deps, cleanup: { ...deps.cleanup, assertActive } });
    expect(next.findStale).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, failed: true });
  });

  it('멈춘 뒤에 드러난 저장소 오류는 로그에 남긴다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let stopped = false;
    const previous = previousOf(OLD);
    const down = new Error('neo4j down');
    previous.findStale.mockImplementation(async () => { stopped = true; throw down; });
    const deps = depsWith([previous]);
    const assertActive = () => { if (stopped) throw new RunStoppedError('취소'); };
    await project({ ...deps, cleanup: { ...deps.cleanup, assertActive } });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('앞 온톨로지 정리 실패'), down);
  });

  it('첫 앞 온톨로지 전에 이미 멈췄으면 하나도 조회하지 않는다', async () => {
    const previous = previousOf(OLD);
    const deps = depsWith([previous]);
    const assertActive = () => { throw new RunStoppedError('취소'); };
    const summary = await project({ ...deps, cleanup: { ...deps.cleanup, assertActive } });
    expect(previous.findStale).not.toHaveBeenCalled();
    expect(summary.cleanup).toEqual({ ...NO_COUNTS, failed: true });
  });

  it('후보가 없는 앞 온톨로지의 removeStale 은 부르지 않는다', async () => {
    const empty = previousOf(NOTHING);
    const old = previousOf(OLD);
    await project(depsWith([empty, old]));
    expect(empty.removeStale).not.toHaveBeenCalled();
    expect(old.removeStale).toHaveBeenCalledWith(OLD);
  });

  it('이번에 쓴 노드와 key 가 같은 앞 온톨로지 후보도 지운다(온톨로지가 다르면 다른 노드다)', async () => {
    const sameKey: StaleItems = {
      nodes: [{ key: entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), 'A'), revision: '' }], edges: [], properties: [],
    };
    const previous = previousOf(sameKey);
    await project(depsWith([previous]));
    expect(previous.removeStale).toHaveBeenCalledWith(sameKey);
  });
});
