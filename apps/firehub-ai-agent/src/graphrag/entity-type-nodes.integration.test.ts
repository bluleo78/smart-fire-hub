// 타입 노드 삭제·이름 바꾸기를 실 Neo4j 로 검증한다(property-mutation 통합 테스트와 같은 이유 — 목킹은 Cypher 결함을 놓친다).
//
// 공유 dev Neo4j 위에서 돌므로 __fixtures__/neo4j.ts 규약을 따른다: 노드 name 은 모두 ZZTEST_ 로 시작시키고
// (정리도 그 접두사로만 한정), key 는 '<타입id>:' 접두어를 지키되 표지를 넣는다. 전체 삭제·전역 카운트는 쓰지 않는다.
import neo4j from 'neo4j-driver';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getSession, closeDriver } from './neo4j-client.js';
import { deleteEntityTypeNodes, renameEntityTypeNodes } from './entity-type-nodes.js';
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { TEST_NAME_PREFIX, cleanupMarked, edgeCount, makeNode, nodeExists } from './__fixtures__/neo4j.js';

const A = 900046 as VerifiedOntologyId;
const B = 900047 as VerifiedOntologyId;

// 키·이름은 한 곳에서 만든다 — key 의 '<id>:' 접두어는 코드가 타입 판별에 쓰는 형식이라 지키고, 이름에 표지를 단다.
const K = {
  a1: `1:${TEST_NAME_PREFIX}가`,
  a2: `1:${TEST_NAME_PREFIX}나`,
  a12: `12:${TEST_NAME_PREFIX}다`,
  b1: `1:${TEST_NAME_PREFIX}라`,
};

/** 표지 노드만 심는다 — 타입 1(A 2건·B 1건)과 타입 12(A 1건), A 안에서 1→12 REL 엣지 하나. */
async function seed() {
  await makeNode(K.a1, `${TEST_NAME_PREFIX}가`, 'Vehicle', A);
  await makeNode(K.a2, `${TEST_NAME_PREFIX}나`, 'Vehicle', A);
  await makeNode(K.a12, `${TEST_NAME_PREFIX}다`, 'Other', A);
  await makeNode(K.b1, `${TEST_NAME_PREFIX}라`, 'Vehicle', B);
  const s = getSession();
  try {
    await s.run(
      'MATCH (a:Entity {key:$a}), (b:Entity {key:$b}) WHERE a.ontologyId = $oid AND b.ontologyId = $oid CREATE (a)-[:REL]->(b)',
      { a: K.a1, b: K.a12, oid: neo4j.int(A) },
    );
  } finally { await s.close(); }
}

/** 키로 지목한 노드의 type 을 읽는다(없으면 undefined) — ontologyId 로도 거른다. */
async function typeOf(key: string, ontologyId: number): Promise<string | undefined> {
  const s = getSession();
  try {
    const r = await s.run('MATCH (n:Entity {key:$key}) WHERE n.ontologyId = $oid RETURN n.type AS t', { key, oid: neo4j.int(ontologyId) });
    return r.records[0]?.get('t');
  } finally { await s.close(); }
}

describe('entity-type-nodes (integration)', () => {
  beforeAll(async () => { await cleanupMarked(); });
  afterAll(async () => { await cleanupMarked(); await closeDriver(); });

  it('타입 id 1 삭제는 1: 노드만 지우고 12: 노드·남의 온톨로지 노드는 남긴다', async () => {
    await cleanupMarked(); await seed();
    expect(await edgeCount(K.a1, K.a12)).toBe(1);
    expect(await deleteEntityTypeNodes(A, 1)).toBe(2);
    expect(await nodeExists(K.a1)).toBe(false);
    expect(await nodeExists(K.a2)).toBe(false);
    expect(await nodeExists(K.a12)).toBe(true);
    // 남의 온톨로지(B)의 같은 타입 id 노드는 남는다.
    expect(await nodeExists(K.b1)).toBe(true);
    expect(await typeOf(K.b1, B)).toBe('Vehicle');
    // 지운 노드에 이어진 관계도 사라진다(DETACH).
    expect(await edgeCount(K.a1, K.a12)).toBe(0);
  });

  it('타입 id 12 이름 바꾸기는 type 만 바꾸고 key·남의 온톨로지는 그대로 둔다', async () => {
    await cleanupMarked(); await seed();
    expect(await renameEntityTypeNodes(A, 12, 'Renamed')).toBe(1);
    expect(await typeOf(K.a12, A)).toBe('Renamed'); // key 는 그대로 조회되므로 key 불변도 함께 확인된다.
    expect(await typeOf(K.a1, A)).toBe('Vehicle'); // '1:' 은 '12:' 접두어에 걸리지 않는다.
    expect(await typeOf(K.b1, B)).toBe('Vehicle');
  });

  it('expectedType 이 있으면 type 이 그 값인 노드만 바꾼다 (WD-1646 리뷰 후속 — 조건부 보상)', async () => {
    await cleanupMarked(); await seed();
    // 지금 type 과 다른 기대값이면 아무것도 바꾸지 않는다(늦게 온 보상이 다른 이름 바꾸기를 덮지 않음).
    expect(await renameEntityTypeNodes(A, 12, 'Old', 'NotCurrent')).toBe(0);
    const current = await typeOf(K.a12, A);
    expect(await renameEntityTypeNodes(A, 12, 'Renamed', current)).toBe(1);
    expect(await typeOf(K.a12, A)).toBe('Renamed');
  });

  it('노드 없는 타입은 삭제·이름 바꾸기 모두 0 을 돌려주고 예외가 없다', async () => {
    await cleanupMarked(); await seed();
    expect(await deleteEntityTypeNodes(A, 999)).toBe(0);
    expect(await renameEntityTypeNodes(A, 999, 'X')).toBe(0);
  });
});
