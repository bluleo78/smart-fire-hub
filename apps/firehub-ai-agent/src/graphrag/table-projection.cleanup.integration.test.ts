// 표를 다시 투영했을 때 사라진 것 정리(WD-1832) 완료 기준 (1)~(8) — 실 Neo4j 통합. VITEST_INTEGRATION=1에서만.
// 행은 메모리 배열이고 적재·병합 표·정리는 실물이다.
// ⚠️ 'ZZTEST_' 로 시작하는 노드만 만들고 지운다(__fixtures__/neo4j.ts 규약).
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { bootstrapConstraints, closeDriver, getSession } from './neo4j-client.js';
import { cleanupMarked, nodeExists, edgeCount, nodeProps } from './__fixtures__/neo4j.js';
import { projectTableDataset, type MappingSpec, type ProjectTableDeps } from './table-projection.js';
import { findStale, removeStale } from './table-cleanup.js';
import { tableProjectionDeps } from './table-projection-deps.js';
import { loadMergeRedirects } from './merge-redirects.js';
import { loadGraph, loadTableGraph } from './loader.js';
import { addEntity } from './entity-add.js';
import { addRelation } from './relation-add.js';
import { mergeEntities } from './synonym-merge.js';
import { setEntityProperty } from './property-mutation.js';
import { moveRenamedCorrections } from './corrected-rename.js';
import { entityKey } from './resolver.js';
import { CORE_ONTOLOGY, entityTypeId, type EntityType } from './ontology.js';
import { VerifiedOntologyId } from './verified-ontology-id.js';

// 다른 통합 시험·개발 데이터와 겹치지 않는 번호를 쓴다 — 정리는 「이 온톨로지의 이 데이터셋 출처」 전부를 대상으로 한다.
const OID = 900086 as VerifiedOntologyId;
const DATASET = 901832;
const OTHER_DATASET = 901833;
// 연결을 바꾼 뒤의 온톨로지(WD-1880). 노드 key 는 타입 id 를 담고 전역에서 유일하므로 타입 id 를 다르게 준다.
const NEXT_OID = 900088 as VerifiedOntologyId;
const NEXT_ONTOLOGY = {
  ...CORE_ONTOLOGY,
  entities: CORE_ONTOLOGY.entities.map((e) => ({ ...e, id: entityTypeId(CORE_ONTOLOGY, e.type) + 900_000 })),
};

const mapping: MappingSpec = {
  entities: [
    { entityType: 'Incident', nameColumn: 'inc', properties: [{ column: 'loss', propertyName: '피해액' }] },
    { entityType: 'Cause', nameColumn: 'cause', properties: [] },
  ],
  relations: [{ subjectRef: 0, relation: 'CAUSED_BY', objectRef: 1 }],
};

type Row = Record<string, unknown>;
const row = (id: number, inc: string, cause: string, loss = ''): Row =>
  ({ id, inc: `ZZTEST_${inc}`, cause: `ZZTEST_${cause}`, loss });
const keyOf = (type: EntityType, name: string) => entityKey(entityTypeId(CORE_ONTOLOGY, type), `ZZTEST_${name}`);
const incident = (name: string) => keyOf('Incident', name);
const cause = (name: string) => keyOf('Cause', name);
const entity = (type: EntityType, name: string) => ({ key: keyOf(type, name), type, name: `ZZTEST_${name}` });

// 행 배열을 api 처럼 id 순 OFFSET 으로 잘라 주는 조회.
const rowsOf = (rows: () => Row[]): ProjectTableDeps['fetchRows'] => async (_id, page, size) =>
  ({ rows: rows().slice(page * size, (page + 1) * size), totalPages: Math.ceil(rows().length / size) });

// 도구가 잇는 것과 같은 의존성으로 투영한다.
const projectWith = (fetchRows: ProjectTableDeps['fetchRows'], spec = mapping, ontology = CORE_ONTOLOGY) => projectTableDataset(
  {
    fetchRows,
    load: loadTableGraph,
    moveRenamedCorrections: async (current) => { await moveRenamedCorrections(OID, current); },
    loadRedirects: () => loadMergeRedirects(OID),
    cleanup: {
      findStale: (written, unwritten, byType) => findStale(OID, DATASET, written, unwritten, undefined, undefined, byType),
      removeStale: (stale) => removeStale(OID, DATASET, stale),
      readMapping: async () => ({ spec, status: 'active', ontologyId: OID }),
    },
  },
  DATASET, ontology, OID, spec,
);
const project = (rows: Row[], spec = mapping, ontology = CORE_ONTOLOGY) => projectWith(rowsOf(() => rows), spec, ontology);

describe('표 재투영 정리 완료 기준 (실 Neo4j)', () => {
  beforeAll(async () => { await bootstrapConstraints(); await cleanupMarked(); });
  afterEach(async () => { await cleanupMarked(); });
  afterAll(async () => { await closeDriver(); });

  it('(1) 행을 지우고 투영하면 그 행에서만 나온 노드·관계가 사라진다', async () => {
    await project([row(1, '화재A', '누전'), row(2, '화재B', '방화')]);
    const summary = await project([row(1, '화재A', '누전')]);

    expect(summary.cleanup).toEqual({ nodesDeleted: 2, nodesDetached: 0, nodesKept: 0, edgesDeleted: 1, edgesDetached: 0 });
    expect(await nodeExists(incident('화재B'))).toBe(false);
    expect(await nodeExists(cause('방화'))).toBe(false);
    expect(await edgeCount(incident('화재A'), cause('누전'))).toBe(1);
  });

  it('(2) 이름 칸을 고치면 옛 노드가 사라지고 새 노드가 생긴다', async () => {
    await project([row(1, '화재A', '누전')]);
    await project([row(1, '화재A', '합선')]);

    expect(await nodeExists(cause('누전'))).toBe(false);
    expect(await edgeCount(incident('화재A'), cause('합선'))).toBe(1);
  });

  it('(3) 다른 데이터셋·문서에서도 나온 것은 남고 이 데이터셋 출처만 빠진다', async () => {
    const rows = [row(1, '화재A', '누전')];
    await project(rows);
    await loadTableGraph({ entities: [entity('Incident', '화재A')], relations: [] }, OTHER_DATASET, 1, OID);
    await loadGraph(
      {
        entities: [entity('Cause', '누전'), entity('Incident', '화재A')],
        relations: [{ subjectKey: incident('화재A'), type: 'CAUSED_BY', objectKey: cause('누전') }],
      },
      { datasetId: 1, chunkId: 31, datasetChunkIds: [31] }, 1, OID,
    );

    const summary = await project([]);

    expect(summary.cleanup).toEqual({ nodesDeleted: 0, nodesDetached: 2, nodesKept: 0, edgesDeleted: 0, edgesDetached: 1 });
    expect((await nodeProps(incident('화재A'))).sourceDatasetIds).toEqual([OTHER_DATASET]);
    expect(await nodeProps(cause('누전'))).not.toHaveProperty('sourceDatasetIds');
    expect(await edgeCount(incident('화재A'), cause('누전'))).toBe(1);
  });

  it.each([['청크 근거를 달고', [5]], ['청크 없이', []]])('(4) %s 검수 승인한 엔티티·관계는 남는다', async (_name, chunkIds) => {
    for (const e of [entity('Incident', '화재A'), entity('Cause', '누전')]) {
      await addEntity(CORE_ONTOLOGY, OID, { entityType: e.type, name: e.name, sourceChunkIds: chunkIds, datasetId: 1, relations: [] });
    }
    await addRelation(CORE_ONTOLOGY, OID, incident('화재A'), 'CAUSED_BY', cause('누전'), chunkIds);
    await project([row(1, '화재A', '누전')]);

    const summary = await project([]);

    expect(summary.cleanup).toMatchObject({ nodesDeleted: 0, edgesDeleted: 0 });
    expect(await nodeExists(incident('화재A'))).toBe(true);
    expect(await nodeExists(cause('누전'))).toBe(true);
    expect(await edgeCount(incident('화재A'), cause('누전'))).toBe(1);
  });

  it('(5) 검수로 합친 노드는 다시 나뉘지 않고, 지워진 쪽에 한 정정값도 표 값으로 되돌아가지 않는다', async () => {
    // 긴 이름이 존치 노드가 된다 — '화재' 가 지워지는 쪽이다.
    const rows = [row(1, '화재', '누전', '100'), row(2, '화재 (창고)', '누전', '200')];
    await project(rows);
    await setEntityProperty(OID, incident('화재'), '피해액', 'number', '999');
    await mergeEntities(CORE_ONTOLOGY, OID, 'Incident', 'ZZTEST_화재', 'ZZTEST_화재 (창고)');

    for (let i = 0; i < 2; i += 1) {
      const summary = await project(rows);
      expect(summary).toMatchObject({ nodeCount: 2, edgeCount: 1 });
      expect(await nodeExists(incident('화재'))).toBe(false);
      expect((await nodeProps(incident('화재 (창고)'))).피해액).toBe(999);
      expect(await edgeCount(incident('화재 (창고)'), cause('누전'))).toBe(1);
    }
  });

  it('(6) 행을 모두 지우면 이 데이터셋에서만 나온 노드가 모두 사라진다', async () => {
    await project([row(1, '화재A', '누전'), row(2, '화재B', '방화')]);
    const summary = await project([]);

    expect(summary.cleanup).toEqual({ nodesDeleted: 4, nodesDetached: 0, nodesKept: 0, edgesDeleted: 2, edgesDetached: 0 });
    for (const key of [incident('화재A'), incident('화재B'), cause('누전'), cause('방화')]) {
      expect(await nodeExists(key)).toBe(false);
    }
  });

  it('(7) 투영이 도중에 실패하면 아무것도 정리하지 않는다', async () => {
    await project([row(1, '화재A', '누전')]);
    const boom = new Error('읽기 실패');

    await expect(projectWith(async (_id, page) => {
      if (page === 1) throw boom;
      return { rows: [row(2, '화재B', '방화')], totalPages: 2 };
    })).rejects.toBe(boom);

    expect(await nodeExists(incident('화재A'))).toBe(true);
    expect(await edgeCount(incident('화재A'), cause('누전'))).toBe(1);
  });

  it('(8) 쪽을 나눠 읽는 도중 행이 바뀌어 건너뛴 행의 노드는 지우지 않는다', async () => {
    let rows = Array.from({ length: 250 }, (_, i) => row(i + 1, `화재${i + 1}`, '누전'));
    await project(rows);
    const read = rowsOf(() => rows);

    // 첫 쪽을 읽은 직후 앞 행 하나를 지운다 → 201번째 행이 앞 쪽으로 밀려 건너뛰어진다.
    let changed = false;
    const summary = await projectWith(async (id, page, size) => {
      const result = await read(id, page, size);
      if (!changed) { changed = true; rows = rows.slice(1); }
      return result;
    });

    expect(summary.cleanup.skipped).toBe('rows_changed');
    expect(await nodeExists(incident('화재201'))).toBe(true);
    expect(await nodeExists(incident('화재1'))).toBe(true);
  });

  it('(9) 칸을 비우면 옛 값만 사라지고, 매핑에서 뺀 속성도 사라진다', async () => {
    await project([row(1, '화재A', '누전', '100'), row(2, '화재B', '누전', '200')]);

    const summary = await project([row(1, '화재A', '누전'), row(2, '화재B', '누전', '200')]);
    expect(summary.cleanup).toEqual({
      nodesDeleted: 0, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0, propertiesCleared: 1,
    });
    expect(await nodeProps(incident('화재A'))).not.toHaveProperty('피해액');
    expect(await edgeCount(incident('화재A'), cause('누전'))).toBe(1);
    expect((await nodeProps(incident('화재B'))).피해액).toBe(200);

    const without = { ...mapping, entities: [{ ...mapping.entities[0], properties: [] }, mapping.entities[1]] };
    expect((await project([row(1, '화재A', '누전'), row(2, '화재B', '누전', '200')], without)).cleanup.propertiesCleared).toBe(1);
    expect(await nodeProps(incident('화재B'))).not.toHaveProperty('피해액');
  });

  it('(10) 칸을 비워도 정정한 값과 다른 출처가 있는 노드의 값은 남는다', async () => {
    await project([row(1, '화재A', '누전', '100'), row(2, '화재B', '누전', '200')]);
    await setEntityProperty(OID, incident('화재A'), '피해액', 'number', '999');
    await loadGraph({ entities: [entity('Incident', '화재B')], relations: [] }, { datasetId: 1, chunkId: 31, datasetChunkIds: [31] }, 1, OID);

    const summary = await project([row(1, '화재A', '누전'), row(2, '화재B', '누전')]);
    expect(summary.cleanup).not.toHaveProperty('propertiesCleared');
    expect((await nodeProps(incident('화재A'))).피해액).toBe(999);
    expect((await nodeProps(incident('화재B'))).피해액).toBe(200);
  });

  // 병합된 두 이름의 행이 함께 존치 노드를 쓴다 — 값이 있는 행이 하나라도 있으면 남고, 모두 비우면 지운다.
  it('(11) 합친 노드는 두 이름의 행을 함께 본다', async () => {
    const rows = [row(1, '화재', '누전', '100'), row(2, '화재 (창고)', '누전', '200')];
    await project(rows);
    await mergeEntities(CORE_ONTOLOGY, OID, 'Incident', 'ZZTEST_화재', 'ZZTEST_화재 (창고)');

    await project([rows[0], row(2, '화재 (창고)', '누전')]);
    expect((await nodeProps(incident('화재 (창고)'))).피해액).toBe(100);
    expect((await project([row(1, '화재', '누전'), row(2, '화재 (창고)', '누전')])).cleanup.propertiesCleared).toBe(1);
    expect(await nodeProps(incident('화재 (창고)'))).not.toHaveProperty('피해액');
  });

  it('(12) 예약 속성이 온톨로지 속성으로 들어와도 지우지 않는다', async () => {
    const ontology = {
      ...CORE_ONTOLOGY,
      entities: CORE_ONTOLOGY.entities.map((e) => (e.type !== 'Incident' ? e : {
        ...e, properties: [...e.properties!, { name: 'aliases', description: '', dataType: 'text' as const }],
      })),
    };
    const key = incident('화재A');
    await project([row(1, '화재A', '누전', '100')], mapping, ontology);
    const session = getSession();
    try {
      await session.run("MATCH (n:Entity {key:$key}) SET n.aliases = ['ZZTEST_다른이름']", { key });
    } finally { await session.close(); }

    // 피해액 칸을 비워 정리는 실제로 돈다.
    const summary = await project([row(1, '화재A', '누전')], mapping, ontology);
    expect(summary.cleanup.propertiesCleared).toBe(1);
    const props = await nodeProps(key);
    expect(props).not.toHaveProperty('피해액');
    expect(props.aliases).toContain('ZZTEST_다른이름');
  });

  // api 호출이 시간 초과되면 검수 항목은 대기로 남지만 그래프에는 병합이 커밋돼 있다.
  it('(13) 승인이 실패로 남았어도 그래프에 반영된 병합의 존치 노드는 표 정리가 지우지 않는다 (WD-1888)', async () => {
    const short = row(1, '화재', '누전');
    // 존치가 될 긴 이름은 전에 이 표에서 나왔고 지금은 행이 없다.
    await project([short, row(2, '화재 (창고)', '누전')]);
    await mergeEntities(CORE_ONTOLOGY, OID, 'Incident', 'ZZTEST_화재', 'ZZTEST_화재 (창고)');

    await project([short]);

    expect(await nodeExists(incident('화재 (창고)'))).toBe(true);
    expect(await nodeExists(incident('화재'))).toBe(false);
    expect(await edgeCount(incident('화재 (창고)'), cause('누전'))).toBe(1);
  });

  it('(14) 속성 이름을 바꿔 다시 투영하면 새 이름에 값이 있고 옛 이름은 없다. 문서와 함께 쓰는 노드·정정한 값·예약 속성·다른 데이터셋 노드는 남는다', async () => {
    await project([row(1, '화재A', '누전', '100'), row(2, '화재B', '누전', '200'), row(3, '화재C', '누전', '300')]);
    await loadGraph({ entities: [entity('Incident', '화재B')], relations: [] }, { datasetId: 1, chunkId: 31, datasetChunkIds: [31] }, 1, OID);
    await setEntityProperty(OID, incident('화재C'), '피해액', 'number', '999');
    await loadTableGraph(
      { entities: [{ ...entity('Incident', '화재D'), properties: { 피해액: 400 } }], relations: [] }, OTHER_DATASET, 1, OID,
    );
    const renamed = {
      ...CORE_ONTOLOGY,
      schemaVersion: CORE_ONTOLOGY.schemaVersion + 1,
      entities: CORE_ONTOLOGY.entities.map((e) => (e.type !== 'Incident' ? e : {
        ...e, properties: e.properties!.map((p) => (p.name === '피해액' ? { ...p, name: '손해액' } : p)),
      })),
    };
    const spec = {
      ...mapping,
      entities: [{ ...mapping.entities[0], properties: [{ column: 'loss', propertyName: '손해액' }] }, mapping.entities[1]],
    };

    const summary = await project(
      [row(1, '화재A', '누전', '100'), row(2, '화재B', '누전', '200'), row(3, '화재C', '누전', '300')], spec, renamed,
    );

    expect(summary.cleanup.propertiesCleared).toBe(1);
    const a = await nodeProps(incident('화재A'));
    expect(a.손해액).toBe(100);
    expect(a).not.toHaveProperty('피해액');
    expect(a).toMatchObject({ name: 'ZZTEST_화재A', sourceDatasetIds: [DATASET] });
    expect((await nodeProps(incident('화재B'))).피해액).toBe(200);
    expect((await nodeProps(incident('화재C'))).피해액).toBe(999);
    expect((await nodeProps(incident('화재D'))).피해액).toBe(400);
  });

  // (15)·(16) 의 온톨로지: Incident 의 속성에 id 를 매기고 이름을 준다(번들 온톨로지에는 id 가 없다).
  const incidentProps = (version: number, loss: string, place: string) => ({
    ...CORE_ONTOLOGY,
    schemaVersion: CORE_ONTOLOGY.schemaVersion + version,
    entities: CORE_ONTOLOGY.entities.map((e) => (e.type !== 'Incident' ? e : {
      ...e, properties: [
        { id: 5, name: loss, description: '', dataType: 'number' as const },
        { id: 6, name: place, description: '', dataType: 'text' as const },
      ],
    })),
  });
  const specOf = (loss: string, place: string): MappingSpec => ({
    ...mapping,
    entities: [{
      ...mapping.entities[0],
      properties: [{ column: 'loss', propertyName: loss }, { column: 'place', propertyName: place }],
    }, mapping.entities[1]],
  });
  const placed = [{ ...row(1, '화재A', '누전', '100'), place: '창고' }];

  it('(15) 속성 이름을 바꿔 다시 투영하면 새 이름에 정정값이 있다. 정정하지 않은 속성은 표 값이다 (WD-1912)', async () => {
    const key = incident('화재A');
    await project(placed, specOf('피해액', '장소'), incidentProps(0, '피해액', '장소'));
    await setEntityProperty(OID, key, '피해액', 'number', '999', 5);

    await project(placed, specOf('손해액', '위치'), incidentProps(1, '손해액', '위치'));

    const props = await nodeProps(key);
    expect(props).toMatchObject({ 손해액: 999, 위치: '창고', correctedProperties: ['손해액'], correctedPropertyIds: ['5:손해액'] });
    expect(props).not.toHaveProperty('피해액');
    expect(props).not.toHaveProperty('장소');
  });

  it('(16) 항목 없는 옛 정정은 첫 투영이 항목을 채우고 그 뒤 이름 변경을 따라간다 (WD-1912)', async () => {
    const key = incident('화재A');
    const before = incidentProps(0, '피해액', '장소');
    await project(placed, specOf('피해액', '장소'), before);
    await setEntityProperty(OID, key, '피해액', 'number', '999');
    expect(await nodeProps(key)).not.toHaveProperty('correctedPropertyIds');

    await project(placed, specOf('피해액', '장소'), before);
    expect((await nodeProps(key)).correctedPropertyIds).toEqual(['5:피해액']);

    await project(placed, specOf('손해액', '장소'), incidentProps(1, '손해액', '장소'));
    expect(await nodeProps(key)).toMatchObject({ 손해액: 999, correctedProperties: ['손해액'] });
    expect(await nodeProps(key)).not.toHaveProperty('피해액');
  });

  it('(17) 온톨로지를 바꿔 투영하면 앞 온톨로지에서 이 데이터셋만의 것이 사라지고 다른 출처의 것은 남는다 (WD-1880)', async () => {
    await project([row(1, '화재A', '누전'), row(2, '화재B', '방화'), row(3, '화재C', '합선'), row(4, '화재D', '과열')]);
    // B 는 다른 데이터셋도 냈고, C 는 문서가, D 는 청크 없는 검수 승인이 근거다.
    await loadTableGraph(
      {
        entities: [entity('Incident', '화재B'), entity('Cause', '방화'), entity('Incident', '다른것')],
        relations: [{ subjectKey: incident('화재B'), type: 'CAUSED_BY', objectKey: cause('방화') }],
      },
      OTHER_DATASET, 1, OID,
    );
    await loadGraph(
      {
        entities: [entity('Incident', '화재C'), entity('Cause', '합선')],
        relations: [{ subjectKey: incident('화재C'), type: 'CAUSED_BY', objectKey: cause('합선') }],
      },
      { datasetId: 1, chunkId: 31, datasetChunkIds: [31] }, 1, OID,
    );
    for (const e of [entity('Incident', '화재D'), entity('Cause', '과열')]) {
      await addEntity(CORE_ONTOLOGY, OID, { entityType: e.type, name: e.name, sourceChunkIds: [], datasetId: 1, relations: [] });
    }
    await addRelation(CORE_ONTOLOGY, OID, incident('화재D'), 'CAUSED_BY', cause('과열'), []);

    // 채팅·자동 반영과 같은 조립으로 새 온톨로지에 투영한다.
    const deps = tableProjectionDeps(NEXT_OID, DATASET, {
      fetchRows: rowsOf(() => [row(1, '화재A', '누전')]),
      refetchOntology: async () => NEXT_ONTOLOGY,
      readMapping: async () => ({ spec: mapping, status: 'active', ontologyId: NEXT_OID }),
    }, { assertActive: () => {}, beforeDelete: () => {}, progressed: () => {} }, [OID]);
    const summary = await projectTableDataset(deps, DATASET, NEXT_ONTOLOGY, NEXT_OID, mapping);

    expect(summary.cleanup).toEqual({ nodesDeleted: 2, nodesDetached: 6, nodesKept: 0, edgesDeleted: 1, edgesDetached: 3 });
    expect(await nodeExists(incident('화재A'))).toBe(false);
    expect(await nodeExists(cause('누전'))).toBe(false);
    for (const [from, to] of [['화재B', '방화'], ['화재C', '합선'], ['화재D', '과열']]) {
      expect(await edgeCount(incident(from), cause(to))).toBe(1);
      for (const key of [incident(from), cause(to)]) {
        expect((await nodeProps(key)).sourceDatasetIds ?? []).not.toContain(DATASET);
      }
    }
    expect((await nodeProps(incident('화재B'))).sourceDatasetIds).toEqual([OTHER_DATASET]);
    expect((await nodeProps(incident('다른것'))).sourceDatasetIds).toEqual([OTHER_DATASET]);

    const nextKey = (type: EntityType, name: string) => entityKey(entityTypeId(NEXT_ONTOLOGY, type), `ZZTEST_${name}`);
    expect(await edgeCount(nextKey('Incident', '화재A'), nextKey('Cause', '누전'))).toBe(1);
    expect((await nodeProps(nextKey('Incident', '화재A'))).sourceDatasetIds).toEqual([DATASET]);
  });
});
