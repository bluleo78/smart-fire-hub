// table-cleanup.integration.test.ts — 실 Neo4j 통합. VITEST_INTEGRATION=1에서만.
// ⚠️ 'ZZTEST_' 로 시작하는 노드만 만들고 지운다(__fixtures__/neo4j.ts 규약).
import neo4j from 'neo4j-driver';
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { getSession, bootstrapConstraints, closeDriver } from './neo4j-client.js';
import { cleanupMarked, makeNode, nodeExists, edgeCount, nodeProps, waitUntilBlocked } from './__fixtures__/neo4j.js';
import {
  edgeIdsOf, findStale, removeStale, type StaleItems, type StaleProperties, type WrittenItems,
} from './table-cleanup.js';
import { entityKey } from './resolver.js';
import { addEntity } from './entity-add.js';
import { addRelation } from './relation-add.js';
import { loadGraph, loadTableGraph } from './loader.js';
import { setEntityProperty } from './property-mutation.js';
import { CORE_ONTOLOGY, entityTypeId } from './ontology.js';
import { VerifiedOntologyId } from './verified-ontology-id.js';

const OID = 9 as VerifiedOntologyId;
const OTHER_OID = 900085 as VerifiedOntologyId;
const DATASET = 7;
const NOTHING: WrittenItems = { nodeKeys: new Set(), edgeIds: new Set() };

// 값을 바인딩해 한 문장을 실행한다.
async function run(cypher: string, params: Record<string, unknown>) {
  const session = getSession();
  try { return await session.run(cypher, params); } finally { await session.close(); }
}

// 노드를 심고 출처 속성을 주어진 값 그대로 적는다(수는 실제 적재처럼 FLOAT).
async function node(name: string, sources: Record<string, unknown>, ontologyId: VerifiedOntologyId = OID): Promise<string> {
  const key = await makeNode(entityKey(1, name), name, 'Cause', ontologyId);
  await run('MATCH (n:Entity {key:$key}) SET n += $sources', { key, sources });
  return key;
}

// 두 노드 사이에 출처를 가진 간선을 심는다.
async function edge(s: string, o: string, type: string, sources: Record<string, unknown>): Promise<void> {
  await run(
    'MATCH (a:Entity {key:$s}), (b:Entity {key:$o}) CREATE (a)-[x:REL {type:$type}]->(b) SET x += $sources',
    { s, o, type, sources },
  );
}

// s → o 간선(하나)의 속성 전체를 읽는다.
const edgeProps = async (s: string, o: string): Promise<Record<string, unknown>> =>
  (await run('MATCH (:Entity {key:$s})-[x:REL]->(:Entity {key:$o}) RETURN properties(x) AS p', { s, o })).records[0].get('p');

// 안전장치: 온톨로지 9 에 시험과 무관한 데이터가 있어도 지우지 않게 ZZTEST_ 것만 남긴다.
async function stale(written: WrittenItems = NOTHING): Promise<StaleItems> {
  const found = await findStale(OID, DATASET, written);
  const mine = (key: string) => key.includes('zztest_') || key.includes('ZZTEST_');
  return {
    nodes: found.nodes.filter((n) => mine(n.key)),
    edges: found.edges.filter((e) => mine(e.subjectKey) && mine(e.objectKey)),
    properties: found.properties.filter((n) => mine(n.key)),
  };
}

// 다른 트랜잭션이 변경을 커밋하지 않고 쥔 상태에서 정리를 시작한 뒤 커밋한다 — 「출처를 읽기 전에 락」을 확인한다.
async function removeWhileHeld(items: StaleItems, cypher: string, params: Record<string, unknown>) {
  const session = getSession();
  try {
    const tx = session.beginTransaction();
    await tx.run(cypher, params);
    const removing = removeStale(OID, DATASET, items);
    await waitUntilBlocked("currentQuery STARTS WITH 'UNWIND $items'");
    await tx.commit();
    return await removing;
  } finally { await session.close(); }
}

describe('findStale·removeStale (실 Neo4j)', () => {
  beforeAll(async () => { await bootstrapConstraints(); await cleanupMarked(); });
  afterEach(async () => { await cleanupMarked(); });
  afterAll(async () => { await closeDriver(); });

  it('이 온톨로지·데이터셋 출처이면서 이번에 쓰지 않은 것만 후보다', async () => {
    const written = await node('ZZTEST_쓴것', { sourceDatasetIds: [7] });
    const gone = await node('ZZTEST_사라진것', { sourceDatasetIds: [7] });
    await node('ZZTEST_남의데이터셋', { sourceDatasetIds: [8] });
    await node('ZZTEST_출처없음', {});
    await node('ZZTEST_옛스칼라', { sourceDatasetIds: 7 });
    await node('ZZTEST_남의온톨로지', { sourceDatasetIds: [7] }, OTHER_OID);
    await edge(written, gone, '쓴관계', { sourceDatasetIds: [7] });
    await edge(written, gone, '사라진관계', { sourceDatasetIds: [7] });
    await edge(written, gone, '남의관계', { sourceDatasetIds: [8] });
    await edge(written, gone, '문서관계', { sourceChunkIds: [1] });

    const found = await stale({
      nodeKeys: new Set([written]),
      edgeIds: new Set(edgeIdsOf({ subjectKey: written, type: '쓴관계', objectKey: gone })),
    });

    expect(found).toEqual({
      nodes: [{ key: gone, revision: '' }],
      edges: [{ subjectKey: written, type: '사라진관계', objectKey: gone, subjectRevision: '', objectRevision: '' }],
      properties: [],
    });
  });

  it('타입 이름만 다르고 relationId 가 같은 간선은 후보가 아니다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7] });
    const b = await node('ZZTEST_b', { sourceDatasetIds: [7] });
    await edge(a, b, '옛이름', { sourceDatasetIds: [7], relationId: neo4j.int(5) });

    const found = await stale({
      nodeKeys: new Set([a, b]),
      edgeIds: new Set(edgeIdsOf({ subjectKey: a, type: '새이름', objectKey: b, relationId: 5 })),
    });

    expect(found.edges).toEqual([]);
  });

  it('출처가 이 데이터셋뿐인 간선·노드는 지운다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7] });
    const b = await node('ZZTEST_b', { sourceDatasetIds: [7] });
    await edge(a, b, '관계', { sourceDatasetIds: [7] });

    const counts = await removeStale(OID, DATASET, await stale());

    expect(counts).toEqual({ nodesDeleted: 2, nodesDetached: 0, nodesKept: 0, edgesDeleted: 1, edgesDetached: 0 });
    expect(await nodeExists(a)).toBe(false);
    expect(await nodeExists(b)).toBe(false);
  });

  it('다른 출처가 있으면 남기고 이 데이터셋만 뺀다 — 비면 속성을 없앤다', async () => {
    const shared = await node('ZZTEST_공유', { sourceDatasetIds: [7, 8] });
    const doc = await node('ZZTEST_문서', { sourceDatasetIds: [7], sourceChunkIds: [3] });
    await edge(shared, doc, '관계', { sourceDatasetIds: [7], sourceChunkIds: [3] });

    const counts = await removeStale(OID, DATASET, await stale());

    expect(counts).toEqual({ nodesDeleted: 0, nodesDetached: 2, nodesKept: 0, edgesDeleted: 0, edgesDetached: 1 });
    expect((await nodeProps(shared)).sourceDatasetIds).toEqual([8]);
    expect(await nodeProps(doc)).not.toHaveProperty('sourceDatasetIds');
    expect(await edgeProps(shared, doc)).not.toHaveProperty('sourceDatasetIds');
    expect(await nodeProps(shared)).not.toHaveProperty('_cleanupLock');
    expect(await edgeProps(shared, doc)).not.toHaveProperty('_cleanupLock');
  });

  it('청크 없이 승인한 엔티티·관계는 남기고 표 출처만 뺀다', async () => {
    const incident = { key: entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), 'ZZTEST_사건'), type: 'Incident', name: 'ZZTEST_사건' };
    const cause = { key: entityKey(entityTypeId(CORE_ONTOLOGY, 'Cause'), 'ZZTEST_누전'), type: 'Cause', name: 'ZZTEST_누전' };
    for (const e of [incident, cause]) {
      await addEntity(CORE_ONTOLOGY, OID, { entityType: e.type, name: e.name, sourceChunkIds: [], datasetId: 1, relations: [] });
    }
    await addRelation(CORE_ONTOLOGY, OID, incident.key, 'CAUSED_BY', cause.key, []);
    await loadTableGraph(
      { entities: [incident, cause], relations: [{ subjectKey: incident.key, type: 'CAUSED_BY', objectKey: cause.key }] },
      DATASET, 1, OID,
    );

    const counts = await removeStale(OID, DATASET, await stale());

    expect(counts).toEqual({ nodesDeleted: 0, nodesDetached: 2, nodesKept: 0, edgesDeleted: 0, edgesDetached: 1 });
    for (const props of [await nodeProps(incident.key), await nodeProps(cause.key), await edgeProps(incident.key, cause.key)]) {
      expect(props).not.toHaveProperty('sourceDatasetIds');
      expect(props.sourceChunkIds).toEqual([]);
    }
  });

  it('다른 출처의 관계가 붙은 노드는 출처까지 그대로 둔다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7] });
    const b = await node('ZZTEST_b', { sourceChunkIds: [1] });
    await edge(a, b, '승인관계', { sourceChunkIds: [1] });

    const counts = await removeStale(OID, DATASET, await stale());

    expect(counts).toEqual({ nodesDeleted: 0, nodesDetached: 0, nodesKept: 1, edgesDeleted: 0, edgesDetached: 0 });
    expect((await nodeProps(a)).sourceDatasetIds).toEqual([7]);
    expect(await edgeCount(a, b)).toBe(1);
    expect(await nodeProps(a)).not.toHaveProperty('_cleanupLock');
  });

  it('찾은 뒤 다른 데이터셋 출처를 얻은 노드는 지우지 않고 이 데이터셋만 뺀다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7] });
    const items = await stale();
    await run('MATCH (n:Entity {key:$a}) SET n.sourceDatasetIds = [7.0, 8.0]', { a });

    const counts = await removeStale(OID, DATASET, items);

    expect(counts).toMatchObject({ nodesDeleted: 0, nodesDetached: 1 });
    expect((await nodeProps(a)).sourceDatasetIds).toEqual([8]);
  });

  it('출처를 더하는 트랜잭션이 커밋되기 전에 시작해도 그 출처를 보고 남긴다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7] });
    const b = await node('ZZTEST_b', { sourceDatasetIds: [7] });
    await edge(a, b, '관계', { sourceDatasetIds: [7] });

    const counts = await removeWhileHeld(
      await stale(),
      'MATCH (a:Entity {key:$a})-[x:REL]->(b) SET x.sourceDatasetIds = [7.0, 8.0], '
        + 'a.sourceDatasetIds = [7.0, 8.0], b.sourceDatasetIds = [7.0, 8.0]',
      { a },
    );

    expect(counts).toEqual({ nodesDeleted: 0, nodesDetached: 2, nodesKept: 0, edgesDeleted: 0, edgesDetached: 1 });
    expect((await edgeProps(a, b)).sourceDatasetIds).toEqual([8]);
  });

  // 병합 표시 비교는 락을 잡은 뒤의 값으로 해야 한다 — 병합이 커밋하기 전에 정리가 시작돼도 건너뛴다.
  it('병합하는 트랜잭션이 커밋되기 전에 시작해도 그 노드와 간선을 건드리지 않는다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7] });
    const b = await node('ZZTEST_b', { sourceDatasetIds: [7] });
    await edge(a, b, '관계', { sourceDatasetIds: [7] });

    // 병합처럼 존치 노드의 병합 표시와 그 간선을 한 트랜잭션에서 쓴다.
    const counts = await removeWhileHeld(
      await stale(),
      "MATCH (a:Entity {key:$a})-[x:REL]->(b) SET a.mergeRevision = 'r1', x.sourceDatasetIds = [7.0]",
      { a },
    );

    // a 와 그 간선은 병합 표시가 달라져 건너뛰고, b 는 남은 간선 때문에 그대로 둔다.
    expect(counts).toEqual({
      nodesDeleted: 0, nodesDetached: 0, nodesKept: 1, edgesDeleted: 0, edgesDetached: 0, mergeSkipped: 2,
    });
    expect((await nodeProps(a)).sourceDatasetIds).toEqual([7]);
    expect(await edgeCount(a, b)).toBe(1);
  });

  it('관계를 붙이는 트랜잭션이 커밋되기 전에 시작해도 노드와 관계를 남긴다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7] });
    const b = await node('ZZTEST_b', { sourceChunkIds: [1] });

    const counts = await removeWhileHeld(
      await stale(),
      'MATCH (a:Entity {key:$a}), (b:Entity {key:$b}) CREATE (a)-[:REL {type:"승인", sourceChunkIds:[1]}]->(b)',
      { a, b },
    );

    expect(counts).toMatchObject({ nodesDeleted: 0 });
    expect(await edgeCount(a, b)).toBe(1);
  });

  it('batchSize 1 로도 모두 처리하고 수가 맞는다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7] });
    const b = await node('ZZTEST_b', { sourceDatasetIds: [7] });
    const c = await node('ZZTEST_c', { sourceDatasetIds: [7, 8] });
    await edge(a, b, '관계1', { sourceDatasetIds: [7] });
    await edge(a, b, '관계2', { sourceDatasetIds: [7, 8] });
    await edge(a, c, '관계3', { sourceDatasetIds: [7] });

    const counts = await removeStale(OID, DATASET, await stale(), 1);

    // a·b 는 남는 관계2 때문에 지우지 않는다.
    expect(counts).toEqual({ nodesDeleted: 0, nodesDetached: 1, nodesKept: 2, edgesDeleted: 2, edgesDetached: 1 });
    expect(await nodeExists(a)).toBe(true);
    expect((await nodeProps(c)).sourceDatasetIds).toEqual([8]);
  });
});

describe('비운 칸의 옛 값 찾기·지우기 (실 Neo4j, WD-1833)', () => {
  beforeAll(async () => { await bootstrapConstraints(); await cleanupMarked(); });
  afterEach(async () => { await cleanupMarked(); });
  afterAll(async () => { await closeDriver(); });

  // 주어진 노드들에서 이번에 쓰지 않은 속성(p·q) 중 지울 것을 찾는다.
  const find = async (keys: string[], batchSize?: number): Promise<StaleProperties[]> =>
    (await findStale(OID, DATASET, NOTHING, keys.map((key) => ({ key, names: ['p', 'q'] })), batchSize)).properties;
  const clear = (properties: StaleProperties[], batchSize?: number, onBatch?: () => void) =>
    removeStale(OID, DATASET, { nodes: [], edges: [], properties }, batchSize, onBatch);
  const NONE = { nodesDeleted: 0, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0 };

  it('이 데이터셋만의 노드에서 값이 있는 속성만 찾아 지우고, 노드·관계와 다른 속성은 남긴다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7], p: 1, 온톨로지밖: 'x' });
    const b = await node('ZZTEST_b', { sourceDatasetIds: [7] });
    await edge(a, b, '관계', { sourceDatasetIds: [7] });

    const found = await find([a, b]);
    expect(found).toEqual([{ key: a, revision: '', type: 'Cause', names: ['p'] }]);

    expect(await clear(found)).toEqual({ ...NONE, propertiesCleared: 1 });
    const props = await nodeProps(a);
    expect(props).not.toHaveProperty('p');
    expect(props).not.toHaveProperty('_cleanupLock');
    expect(props).toMatchObject({ key: a, name: 'ZZTEST_a', type: 'Cause', sourceDatasetIds: [7], 온톨로지밖: 'x' });
    expect(await edgeCount(a, b)).toBe(1);
  });

  // 속성 이름을 바꾼 뒤의 옛 이름(WD-1833) — 타입의 온톨로지 속성에도 예약 속성에도 없는 이름.
  it('타입 표를 주면 온톨로지에 없는 이름도 비운 칸과 합쳐 찾아 지운다. 표에 없는 타입과 정정한 이름은 남긴다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7], p: 1, 옛이름: 'x', 정정: 'y', correctedProperties: ['정정'], aliases: ['z'] });
    const b = await node('ZZTEST_b', { sourceDatasetIds: [7], 옛이름: 'x' });
    const shared = await node('ZZTEST_c', { sourceDatasetIds: [7], sourceChunkIds: [1], 옛이름: 'x' });
    const items = [{ key: a, names: ['p'] }, { key: b, names: [] }, { key: shared, names: [] }];
    const findWith = async (byType: Map<string, ReadonlySet<string>>) =>
      (await findStale(OID, DATASET, NOTHING, items, undefined, undefined, byType)).properties;

    expect(await findWith(new Map([['Other', new Set<string>()]]))).toEqual([{ key: a, revision: '', type: 'Cause', names: ['p'] }]);

    // 속성이 하나도 없는 타입도 표에 있으면 옛 이름을 지운다.
    const found = await findWith(new Map([['Cause', new Set<string>()]]));
    expect(found).toEqual([
      { key: a, revision: '', type: 'Cause', names: ['p', '옛이름'] },
      { key: b, revision: '', type: 'Cause', names: ['옛이름'] },
    ]);
    expect(await clear(found)).toEqual({ ...NONE, propertiesCleared: 3 });
    expect(await nodeProps(a)).toEqual(expect.objectContaining({ 정정: 'y', aliases: ['z'], name: 'ZZTEST_a', sourceDatasetIds: [7] }));
    expect(await nodeProps(a)).not.toHaveProperty('옛이름');
    expect((await nodeProps(shared)).옛이름).toBe('x');
  });

  // 다 채운 노드는 온톨로지에 없는 이름이 있을 때만 속성을 다시 묻는다 — onBatch 는 노드·간선 조회 둘과 속성 묶음마다 부른다.
  it('다 채운 노드만 있고 옛 이름이 없으면 속성 조회를 하지 않고, 있으면 그 노드만 묻는다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7], p: 1 });
    const b = await node('ZZTEST_b', { sourceDatasetIds: [7] });
    const items = [{ key: a, names: [] }, { key: b, names: [] }];
    const byType = new Map([['Cause', new Set(['p'])]]);
    let batches = 0;
    const findOnce = async () => {
      batches = 0;
      return (await findStale(OID, DATASET, NOTHING, items, 1, () => { batches += 1; }, byType)).properties;
    };

    expect(await findOnce()).toEqual([]);
    expect(batches).toBe(2);

    await run("MATCH (n:Entity {key:$b}) SET n.옛이름 = 'x'", { b });
    expect(await findOnce()).toEqual([{ key: b, revision: '', type: 'Cause', names: ['옛이름'] }]);
    expect(batches).toBe(3);
  });

  it('찾은 뒤 노드 타입이 바뀌었거나 이름을 정정했으면 지우지 않는다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7], 옛이름: 'x' });
    const b = await node('ZZTEST_b', { sourceDatasetIds: [7], 옛이름: 'x' });
    const found = (await findStale(
      OID, DATASET, NOTHING, [{ key: a, names: [] }, { key: b, names: [] }], undefined, undefined,
      new Map([['Cause', new Set<string>()]]),
    )).properties;
    await run("MATCH (n:Entity {key:$a}) SET n.type = 'Other'", { a });
    await run("MATCH (n:Entity {key:$b}) SET n.correctedProperties = ['옛이름']", { b });
    expect(await clear(found)).toEqual(NONE);
    expect((await nodeProps(a)).옛이름).toBe('x');
    expect((await nodeProps(b)).옛이름).toBe('x');
  });

  it.each<[string, Record<string, unknown>]>([
    ['다른 데이터셋 출처', { sourceDatasetIds: [7, 8] }],
    ['청크 출처', { sourceDatasetIds: [7], sourceChunkIds: [3] }],
    ['빈 청크 출처', { sourceDatasetIds: [7], sourceChunkIds: [] }],
    ['이 데이터셋 출처가 아님', { sourceDatasetIds: [8] }],
    ['옛 스칼라 출처', { sourceDatasetIds: 7 }],
    ['정정한 속성', { sourceDatasetIds: [7], correctedProperties: ['p'] }],
  ])('%s 이면 찾지 않고, 찾은 뒤 그렇게 바뀌었어도 지우지 않는다', async (_name, sources) => {
    const before = await node('ZZTEST_before', { ...sources, p: 1 });
    expect(await find([before])).toEqual([]);

    const after = await node('ZZTEST_after', { sourceDatasetIds: [7], p: 1 });
    const found = await find([after]);
    expect(found).toHaveLength(1);
    await run('MATCH (n:Entity {key:$after}) SET n += $sources', { after, sources });
    expect(await clear(found)).toEqual(NONE);
    expect((await nodeProps(after)).p).toBe(1);
  });

  it('남의 온톨로지 노드는 찾지도 지우지도 않는다', async () => {
    const other = await node('ZZTEST_남', { sourceDatasetIds: [7], p: 1 }, OTHER_OID);
    expect(await find([other])).toEqual([]);
    expect(await clear([{ key: other, revision: '', type: 'Cause', names: ['p'] }])).toEqual(NONE);
    expect((await nodeProps(other)).p).toBe(1);
  });

  it('찾은 뒤 실제 정정·문서 적재가 끼면 그 값을 남긴다', async () => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7], p: 'old', q: 'old' });
    const b = await node('ZZTEST_b', { sourceDatasetIds: [7], p: 'old' });
    const found = await find([a, b]);
    await setEntityProperty(OID, a, 'p', 'text', '정정');
    await loadGraph({ entities: [{ key: b, type: 'Cause', name: 'ZZTEST_b', properties: { p: '문서' } }], relations: [] }, { datasetId: 1, chunkId: 31, datasetChunkIds: [31] }, 1, OID);

    expect(await clear(found)).toEqual({ ...NONE, propertiesCleared: 1 });
    expect((await nodeProps(a)).p).toBe('정정');
    expect(await nodeProps(a)).not.toHaveProperty('q');
    expect((await nodeProps(b)).p).toBe('문서');
  });

  // 조건은 락을 잡은 뒤의 값으로 봐야 한다 — 커밋 전의 정정·출처·병합도 놓치지 않는다.
  it.each([
    ['정정', "SET n.p = 2, n.correctedProperties = ['p']", {}],
    ['다른 출처', 'SET n.sourceDatasetIds = [7.0, 8.0]', {}],
    ['병합', "SET n.mergeRevision = 'r1'", { mergeSkipped: 1 }],
  ])('%s 트랜잭션이 커밋되기 전에 시작해도 값을 남긴다', async (_name, change, counts) => {
    const a = await node('ZZTEST_a', { sourceDatasetIds: [7], p: 1 });
    const properties = await find([a]);
    expect(await removeWhileHeld({ nodes: [], edges: [], properties }, `MATCH (n:Entity {key:$a}) ${change}`, { a }))
      .toEqual({ ...NONE, ...counts });
    expect((await nodeProps(a)).p).toBeDefined();
  });

  it('묶음 크기 1 로도 모두 찾아 지우고, 묶음마다 onBatch 를 부르며 던지면 멈춘다', async () => {
    const keys = [];
    for (const n of ['a', 'b', 'c']) keys.push(await node(`ZZTEST_${n}`, { sourceDatasetIds: [7], p: 1, q: 'x' }));
    const found = await find(keys, 1);
    expect(found.map((f) => f.key)).toEqual(keys);

    let batches = 0;
    await expect(clear(found, 1, () => { batches += 1; throw new Error('멈춤'); })).rejects.toThrow('멈춤');
    expect(batches).toBe(1);
    expect(await find(keys, 1)).toHaveLength(2);

    expect(await clear(found, 1, () => { batches += 1; })).toEqual({ ...NONE, propertiesCleared: 4 });
    expect(batches).toBe(4);
    expect(await find(keys, 1)).toEqual([]);
  });

  it('후보를 찾는 묶음마다 onBatch 를 부르고, 던지면 다음 묶음을 조회하지 않는다', async () => {
    const keys: string[] = [];
    for (const n of ['a', 'b', 'c']) keys.push(await node(`ZZTEST_${n}`, { sourceDatasetIds: [7], p: 1 }));
    let asked = 0;
    const items = function* () { for (const key of keys) { asked += 1; yield { key, names: ['p'] }; } };
    let batches = 0;
    await findStale(OID, DATASET, NOTHING, items(), 1, () => { batches += 1; });
    // 노드 조회 + 간선 조회 + 속성 묶음 셋.
    expect(batches).toBe(5);

    asked = 0;
    batches = 0;
    const stopAtFirstItems = () => { batches += 1; if (batches === 3) throw new Error('멈춤'); };
    await expect(findStale(OID, DATASET, NOTHING, items(), 1, stopAtFirstItems)).rejects.toThrow('멈춤');
    expect(asked).toBe(1);
  });
});
