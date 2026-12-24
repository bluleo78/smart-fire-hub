// table-cleanup.integration.test.ts — 실 Neo4j 통합. VITEST_INTEGRATION=1에서만.
// ⚠️ 'ZZTEST_' 로 시작하는 노드만 만들고 지운다(__fixtures__/neo4j.ts 규약).
import neo4j from 'neo4j-driver';
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { getSession, bootstrapConstraints, closeDriver } from './neo4j-client.js';
import { cleanupMarked, makeNode, nodeExists, edgeCount, nodeProps, waitUntilBlocked } from './__fixtures__/neo4j.js';
import { edgeIdsOf, findStale, removeStale, type StaleItems, type WrittenItems } from './table-cleanup.js';
import { entityKey } from './resolver.js';
import { addEntity } from './entity-add.js';
import { addRelation } from './relation-add.js';
import { loadTableGraph } from './loader.js';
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
      await addEntity(CORE_ONTOLOGY, OID, { entityType: e.type, name: e.name, sourceChunkIds: [], relations: [] });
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
