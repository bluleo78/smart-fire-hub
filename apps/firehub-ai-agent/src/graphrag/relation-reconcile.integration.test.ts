// 관계 하나 맞추기·이번 적재 간선 맞추기를 실 Neo4j 로 검증한다(WD-1672) — 목킹은 Cypher 결함(술어·INTEGER 바인딩)을 놓친다.
// __fixtures__/neo4j.ts 규약: 노드 name·key 에 ZZTEST_ 표지를 달고 정리도 그 접두사로만 한정한다. key 는 '<타입id>:' 접두어를 지킨다.
import neo4j from 'neo4j-driver';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSession, closeDriver } from './neo4j-client.js';
import { reconcileRelation, reconcileIngestedEdges, RELATION_RECONCILE_BATCH, type WrittenEdge } from './relation-reconcile.js';
import { reconcileAfterWrite, type ReconcileDeps } from './ingest-reconcile.js';
import { reconcileIngestedNodes } from './entity-type-nodes.js';
import type { Ontology } from './ontology.js';
import type { VerifiedOntologyId } from './verified-ontology-id.js';
import { TEST_NAME_PREFIX, cleanupMarked, makeNode } from './__fixtures__/neo4j.js';

const A = 900072 as VerifiedOntologyId;
const B = 900073 as VerifiedOntologyId;
const P = TEST_NAME_PREFIX;

// 타입 1(주체)·2(객체)는 관계 10 의 끝점, 타입 3·4 는 같은 이름의 다른 관계 11 의 끝점이다.
const s = (n: number) => `1:${P}s${n}`;
const o = (n: number) => `2:${P}o${n}`;
const p = `3:${P}p`;
const q = `4:${P}q`;

/** 지금 온톨로지 — relations 로 지금 살아 있는 관계(id·이름)만 준다. 엔티티 정의는 맞추기에 필요 없다. */
const ontology = (...relations: { id: number; relation: string }[]): Ontology => ({
  domain: 't', schemaVersion: 1, entities: [],
  relations: relations.map((r) => ({ ...r, subject: 'S', object: 'O', description: '' })),
} as unknown as Ontology);

/** 노드 쌍과 REL 간선을 심는다. relationId 가 없으면 옛 적재가 남긴 id 없는 간선이다. */
async function edge(from: string, to: string, type: string, relationId?: number, oid: VerifiedOntologyId = A) {
  const sess = getSession();
  try {
    await sess.run(
      'MATCH (a:Entity {key:$from}), (b:Entity {key:$to}) MERGE (a)-[x:REL {type:$type}]->(b) SET x.ontologyId = $oid '
        + 'FOREACH (_ IN CASE WHEN $rid IS NULL THEN [] ELSE [1] END | SET x.relationId = $rid)',
      { from, to, type, oid: neo4j.int(oid), rid: relationId === undefined ? null : neo4j.int(relationId) },
    );
  } finally { await sess.close(); }
}

/** from→to 간선의 (type, relationId) 목록 — relationId 는 INTEGER 로 저장됐는지까지 보려고 isInteger 도 돌려준다. */
async function edgesOf(from: string, to: string): Promise<{ type: string; relationId: number | null; isInt: boolean }[]> {
  const sess = getSession();
  try {
    const r = await sess.run(
      'MATCH (:Entity {key:$from})-[x:REL]->(:Entity {key:$to}) RETURN x.type AS t, x.relationId AS rid ORDER BY x.type',
      { from, to },
    );
    return r.records.map((rec) => {
      const rid = rec.get('rid');
      return { type: rec.get('t'), relationId: rid === null ? null : neo4j.integer.toNumber(rid), isInt: rid === null || neo4j.isInt(rid) };
    });
  } finally { await sess.close(); }
}

/** 표지 노드 전체를 한 번에 심는다 — 타입 1 주체 s1~s5(A), 타입 2 객체 o1~o5(A), 타입 3·4 끝점. */
async function seedNodes() {
  for (let i = 1; i <= 5; i++) {
    await makeNode(s(i), `${P}s${i}`, 'S', A);
    await makeNode(o(i), `${P}o${i}`, 'O', A);
  }
  await makeNode(p, `${P}p`, 'S2', A);
  await makeNode(q, `${P}q`, 'O2', A);
}

const TARGET = { relationId: 10, oldName: '담당', subjectTypeId: 1, objectTypeId: 2 };

describe('reconcileRelation (integration)', () => {
  beforeAll(async () => { await cleanupMarked(); });
  beforeEach(async () => { await cleanupMarked(); await seedNodes(); });
  afterAll(async () => { await cleanupMarked(); await closeDriver(); });

  // 응답이 relation id 를 떨군 경우(구버전 api) — 살아 있는 관계를 삭제로 오해해 간선을 지우면 되돌릴 수 없다.
  it('지금 온톨로지에 relation id 가 하나도 없으면 간선을 지우지 않고 failed 로 알린다', async () => {
    for (let i = 1; i <= 3; i++) await edge(s(i), o(i), '담당', 10);
    const noIds = { domain: 't', schemaVersion: 1, entities: [],
      relations: [{ relation: '담당', subject: 'S', object: 'O', description: '' }] } as unknown as Ontology;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await reconcileRelation(A, TARGET, noIds)).toEqual({ deleted: 0, renamed: 0, failed: true });
    } finally { warn.mockRestore(); }
    for (let i = 1; i <= 3; i++) expect(await edgesOf(s(i), o(i))).toHaveLength(1);
  });

  it('정의가 사라진 relationId 의 간선만 지우고, 이름이 같아도 다른 relationId(다른 타입 쌍) 간선은 남긴다 (Review Focus 1)', async () => {
    for (let i = 1; i <= 3; i++) await edge(s(i), o(i), '담당', 10);
    await edge(p, q, '담당', 11); // 같은 이름, 다른 관계 — 남아야 한다.
    const out = await reconcileRelation(A, TARGET, ontology({ id: 11, relation: '담당' }));
    expect(out).toEqual({ deleted: 3, renamed: 0 });
    for (let i = 1; i <= 3; i++) expect(await edgesOf(s(i), o(i))).toEqual([]);
    expect(await edgesOf(p, q)).toEqual([{ type: '담당', relationId: 11, isInt: true }]);
  });

  it('이름이 바뀐 관계는 간선 type 을 새 이름으로 바꾸고 relationId 를 유지한다', async () => {
    await edge(s(1), o(1), '담당', 10);
    await edge(s(2), o(2), '담당', 10);
    const out = await reconcileRelation(A, TARGET, ontology({ id: 10, relation: '관리' }));
    expect(out).toEqual({ deleted: 0, renamed: 2 });
    expect(await edgesOf(s(1), o(1))).toEqual([{ type: '관리', relationId: 10, isInt: true }]);
    expect(await edgesOf(s(2), o(2))).toEqual([{ type: '관리', relationId: 10, isInt: true }]);
  });

  it('같은 (a,b) 에 새 이름 간선이 이미 있으면 옛 간선만 지워 간선이 하나로 남는다 (Review Focus 2)', async () => {
    await edge(s(1), o(1), '담당', 10);
    await edge(s(1), o(1), '관리', 10); // 이미 새 이름 간선이 있다.
    await edge(s(2), o(2), '담당', 10); // 충돌 없는 간선 — 그냥 이름이 바뀐다.
    const out = await reconcileRelation(A, TARGET, ontology({ id: 10, relation: '관리' }));
    expect(out).toEqual({ deleted: 1, renamed: 1 });
    expect(await edgesOf(s(1), o(1))).toEqual([{ type: '관리', relationId: 10, isInt: true }]);
    expect(await edgesOf(s(2), o(2))).toEqual([{ type: '관리', relationId: 10, isInt: true }]);
  });

  it('relationId 없는 옛 간선은 옛 이름 + 양 끝 접두 일치일 때만 맞추고, 이름을 바꿀 때 relationId 도 채운다 (Review Focus 3)', async () => {
    await edge(s(1), o(1), '담당'); // 접두 일치 — 맞춘다.
    await edge(p, o(2), '담당'); // 시작 노드 접두 불일치(타입 3) — 그대로.
    await edge(s(3), q, '담당'); // 끝 노드 접두 불일치(타입 4) — 그대로.
    await edge(s(4), o(4), '다른이름'); // 이름 불일치 — 그대로.
    const out = await reconcileRelation(A, TARGET, ontology({ id: 10, relation: '관리' }));
    expect(out).toEqual({ deleted: 0, renamed: 1 });
    expect(await edgesOf(s(1), o(1))).toEqual([{ type: '관리', relationId: 10, isInt: true }]);
    expect(await edgesOf(p, o(2))).toEqual([{ type: '담당', relationId: null, isInt: true }]);
    expect(await edgesOf(s(3), q)).toEqual([{ type: '담당', relationId: null, isInt: true }]);
    expect(await edgesOf(s(4), o(4))).toEqual([{ type: '다른이름', relationId: null, isInt: true }]);
  });

  it('한 (a,b) 에 옛 이름 둘이 같은 새 이름으로 모여도 간선은 하나만 남는다 (MERGE 키 (a,b,type) 유지)', async () => {
    await edge(s(1), o(1), 'A', 10);
    await edge(s(1), o(1), 'B', 10); // 실패한 맞추기 뒤 또 이름을 바꾼 경우 — 한 쌍에 옛 이름이 둘.
    await edge(s(2), o(2), 'A', 10);
    await edge(s(2), o(2), 'B', 10);
    await edge(s(2), o(2), 'C', 10); // 새 이름 간선도 이미 있다 — 옛 둘 다 지워진다.
    const out = await reconcileRelation(A, TARGET, ontology({ id: 10, relation: 'C' }), 1);
    expect(out).toEqual({ deleted: 3, renamed: 1 });
    expect(await edgesOf(s(1), o(1))).toEqual([{ type: 'C', relationId: 10, isInt: true }]);
    expect(await edgesOf(s(2), o(2))).toEqual([{ type: 'C', relationId: 10, isInt: true }]);
    expect(await reconcileRelation(A, TARGET, ontology({ id: 10, relation: 'C' }))).toEqual({ deleted: 0, renamed: 0 });
  });

  it('폴백 접두는 콜론까지 본다 — 타입 id 1 의 접두 `1:` 가 11:·21: key 에 걸리지 않는다 (Review Focus 3)', async () => {
    await makeNode(`11:${P}x`, `${P}x`, 'S', A);
    await makeNode(`22:${P}y`, `${P}y`, 'O', A);
    await edge(`11:${P}x`, o(1), '담당'); // 시작 key 가 11: — 타입 1 이 아니다.
    await edge(s(2), `22:${P}y`, '담당'); // 끝 key 가 22: — 타입 2 가 아니다.
    await edge(s(3), o(3), '담당'); // 정상 대상.
    const out = await reconcileRelation(A, TARGET, ontology({ id: 10, relation: '관리' }));
    expect(out).toEqual({ deleted: 0, renamed: 1 });
    expect(await edgesOf(`11:${P}x`, o(1))).toEqual([{ type: '담당', relationId: null, isInt: true }]);
    expect(await edgesOf(s(2), `22:${P}y`)).toEqual([{ type: '담당', relationId: null, isInt: true }]);
  });

  it('정의의 이름이 옛 이름 그대로여도 relationId 가 박힌 낡은 type 간선은 바로잡고, id 없는 옛 이름 간선은 그대로 둔다', async () => {
    await edge(s(1), o(1), '옛', 10); // id 는 있는데 type 이 낡았다 — 지금 이름(담당)으로 바로잡는다.
    await edge(s(2), o(2), '담당'); // id 없음 + 이름이 이미 지금 이름 — 이름 바꾸기가 아니므로 그대로.
    const out = await reconcileRelation(A, TARGET, ontology({ id: 10, relation: '담당' }));
    expect(out).toEqual({ deleted: 0, renamed: 1 });
    expect(await edgesOf(s(1), o(1))).toEqual([{ type: '담당', relationId: 10, isInt: true }]);
    expect(await edgesOf(s(2), o(2))).toEqual([{ type: '담당', relationId: null, isInt: true }]);
  });

  it('정의가 사라지면 relationId 없는 옛 간선도 접두가 맞을 때만 지운다 (폴백 삭제)', async () => {
    await edge(s(1), o(1), '담당');
    await edge(p, q, '담당');
    const out = await reconcileRelation(A, TARGET, ontology());
    expect(out).toEqual({ deleted: 1, renamed: 0 });
    expect(await edgesOf(s(1), o(1))).toEqual([]);
    expect(await edgesOf(p, q)).toEqual([{ type: '담당', relationId: null, isInt: true }]);
  });

  it('batchSize 가 작아도 모든 간선을 처리한다 — 삭제 (Review Focus 4)', async () => {
    for (let i = 1; i <= 5; i++) await edge(s(i), o(i), '담당', 10);
    const out = await reconcileRelation(A, TARGET, ontology(), 2);
    expect(out).toEqual({ deleted: 5, renamed: 0 });
    for (let i = 1; i <= 5; i++) expect(await edgesOf(s(i), o(i))).toEqual([]);
  });

  it('batchSize 가 작아도 모든 간선을 처리한다 — 이름 바꾸기(충돌 포함) (Review Focus 4)', async () => {
    for (let i = 1; i <= 5; i++) await edge(s(i), o(i), '담당', 10);
    await edge(s(1), o(1), '관리', 10);
    await edge(s(2), o(2), '관리', 10);
    await edge(s(3), o(3), '관리', 10);
    const out = await reconcileRelation(A, TARGET, ontology({ id: 10, relation: '관리' }), 2);
    expect(out).toEqual({ deleted: 3, renamed: 2 });
    for (let i = 1; i <= 5; i++) expect(await edgesOf(s(i), o(i))).toEqual([{ type: '관리', relationId: 10, isInt: true }]);
  });

  it('멱등이다 — 두 번째 실행은 {0,0}', async () => {
    await edge(s(1), o(1), '담당', 10);
    await edge(s(2), o(2), '담당');
    const now = ontology({ id: 10, relation: '관리' });
    expect(await reconcileRelation(A, TARGET, now)).toEqual({ deleted: 0, renamed: 2 });
    expect(await reconcileRelation(A, TARGET, now)).toEqual({ deleted: 0, renamed: 0 });
    expect(await reconcileRelation(A, TARGET, ontology())).toEqual({ deleted: 2, renamed: 0 });
    expect(await reconcileRelation(A, TARGET, ontology())).toEqual({ deleted: 0, renamed: 0 });
  });

  it('다른 ontologyId 의 간선은 건드리지 않는다', async () => {
    await edge(s(1), o(1), '담당', 10);
    await edge(s(2), o(2), '담당', 10, B); // 같은 key 형식이지만 B 의 간선이다.
    expect(await reconcileRelation(A, TARGET, ontology())).toEqual({ deleted: 1, renamed: 0 });
    expect(await edgesOf(s(2), o(2))).toEqual([{ type: '담당', relationId: 10, isInt: true }]);
    expect(await reconcileRelation(A, TARGET, ontology({ id: 10, relation: '관리' }))).toEqual({ deleted: 0, renamed: 0 });
    expect(await edgesOf(s(2), o(2))).toEqual([{ type: '담당', relationId: 10, isInt: true }]);
  });

  it('상한 기본값은 1000 이다', () => {
    expect(RELATION_RECONCILE_BATCH).toBe(1000);
  });
});

describe('reconcileIngestedEdges (integration)', () => {
  beforeAll(async () => { await cleanupMarked(); });
  beforeEach(async () => { await cleanupMarked(); await seedNodes(); });
  afterAll(async () => { await cleanupMarked(); await closeDriver(); });

  it('정의가 사라진 relationId 의 이번 적재 간선을 지운다 — 다른 간선·남의 온톨로지는 남긴다', async () => {
    await edge(s(1), o(1), '담당', 10);
    await edge(s(2), o(2), '담당', 10); // 이번 적재 목록에 없는 간선 — 남는다.
    await edge(s(3), o(3), '담당', 10, B); // 남의 온톨로지.
    const out = await reconcileIngestedEdges(A, [
      { subjectKey: s(1), type: '담당', objectKey: o(1), relationId: 10 },
      { subjectKey: s(3), type: '담당', objectKey: o(3), relationId: 10 },
    ], ontology());
    expect(out).toEqual({ edgesDeleted: 1, edgesRenamed: 0 });
    expect(await edgesOf(s(1), o(1))).toEqual([]);
    expect(await edgesOf(s(2), o(2))).toHaveLength(1);
    expect(await edgesOf(s(3), o(3))).toHaveLength(1);
  });

  it('이름이 바뀐 관계의 간선은 새 이름으로 바꾸고, 새 이름 간선이 이미 있으면 옛 간선을 지운다', async () => {
    await edge(s(1), o(1), '담당', 10);
    await edge(s(2), o(2), '담당', 10);
    await edge(s(2), o(2), '관리', 10);
    const out = await reconcileIngestedEdges(A, [
      { subjectKey: s(1), type: '담당', objectKey: o(1), relationId: 10 },
      { subjectKey: s(2), type: '담당', objectKey: o(2), relationId: 10 },
    ], ontology({ id: 10, relation: '관리' }));
    expect(out).toEqual({ edgesDeleted: 1, edgesRenamed: 1 });
    expect(await edgesOf(s(1), o(1))).toEqual([{ type: '관리', relationId: 10, isInt: true }]);
    expect(await edgesOf(s(2), o(2))).toEqual([{ type: '관리', relationId: 10, isInt: true }]);
  });

  it('한 (s,o) 의 옛 이름 둘이 같은 새 이름으로 모이면 간선이 하나만 남는다', async () => {
    await edge(s(1), o(1), 'A', 10);
    await edge(s(1), o(1), 'B', 10);
    const out = await reconcileIngestedEdges(A, [
      { subjectKey: s(1), type: 'A', objectKey: o(1), relationId: 10 },
      { subjectKey: s(1), type: 'B', objectKey: o(1), relationId: 10 },
    ], ontology({ id: 10, relation: 'C' }));
    expect(out).toEqual({ edgesDeleted: 1, edgesRenamed: 1 });
    expect(await edgesOf(s(1), o(1))).toEqual([{ type: 'C', relationId: 10, isInt: true }]);
  });

  it('이름이 그대로인 관계의 간선과 relationId 없는 항목은 건드리지 않는다', async () => {
    await edge(s(1), o(1), '담당', 10);
    await edge(s(2), o(2), '담당'); // id 없는 간선 — 항목에도 relationId 가 없으니 무시.
    const out = await reconcileIngestedEdges(A, [
      { subjectKey: s(1), type: '담당', objectKey: o(1), relationId: 10 },
      { subjectKey: s(2), type: '담당', objectKey: o(2) },
    ], ontology({ id: 10, relation: '담당' }));
    expect(out).toEqual({ edgesDeleted: 0, edgesRenamed: 0 });
    // 정의가 없어도 relationId 없는 항목은 지우지 않는다.
    expect(await reconcileIngestedEdges(A, [{ subjectKey: s(2), type: '담당', objectKey: o(2) }], ontology()))
      .toEqual({ edgesDeleted: 0, edgesRenamed: 0 });
    expect(await edgesOf(s(2), o(2))).toEqual([{ type: '담당', relationId: null, isInt: true }]);
  });
});

// WD-1672 완료 기준 4 — 적재·표 투영 마무리(reconcileAfterWrite)가 실 Neo4j 로 이번 적재 간선을 지금 온톨로지에 맞춘다.
// 노드 맞추기까지 실제로 돌려, 간선 맞추기와 함께 돌아도 노드가 살아 있는지(타입 1·2 가 지금 온톨로지에 있음)도 본다.
describe('reconcileAfterWrite — 이번 적재 간선 맞추기 (integration)', () => {
  beforeAll(async () => { await cleanupMarked(); });
  beforeEach(async () => { await cleanupMarked(); await seedNodes(); });
  afterAll(async () => { await cleanupMarked(); await closeDriver(); });

  /** 지금 온톨로지(버전 2) — 타입 1·2 는 그대로 있고 관계만 relations 로 준다. 적재는 버전 1 로 시작했다. */
  const currentOf = (...relations: { id: number; relation: string }[]): Ontology => ({
    ...ontology(...relations), schemaVersion: 2,
    entities: [
      { id: 1, type: 'S', description: '', naming: '', resolution: 'exact' },
      { id: 2, type: 'O', description: '', naming: '', resolution: 'exact' },
    ],
  } as unknown as Ontology);
  const depsFor = (current: Ontology): ReconcileDeps => ({
    refetchOntology: async () => current,
    reconcile: (keys, cur) => reconcileIngestedNodes(A, keys, cur),
    reconcileEdges: (edges, cur) => reconcileIngestedEdges(A, edges, cur),
  });
  const keysOf = (edges: WrittenEdge[]) => edges.flatMap((e) => [e.subjectKey, e.objectKey]);

  it('적재 도중 관계가 지워졌으면 이번 적재 간선만 지우고 노드·이번 적재 밖 간선은 남긴다', async () => {
    const written: WrittenEdge[] = [1, 2, 3].map((i) => ({ subjectKey: s(i), type: '담당', objectKey: o(i), relationId: 10 }));
    for (const e of written) await edge(e.subjectKey, e.objectKey, e.type, 10);
    await edge(s(4), o(4), '담당', 10); // 옛 적재가 남긴 간선 — 이번 적재 목록에 없으니 이 단계의 대상이 아니다.
    const out = await reconcileAfterWrite(depsFor(currentOf()), keysOf(written), written, 1, 'ingest');
    expect(out).toEqual({ deleted: 0, renamed: 0, edgesDeleted: 3, edgesRenamed: 0 });
    for (let i = 1; i <= 3; i++) expect(await edgesOf(s(i), o(i))).toEqual([]);
    expect(await edgesOf(s(4), o(4))).toHaveLength(1);
  });

  it('적재 도중 관계 이름이 바뀌었으면 이번 적재 간선이 새 이름을 가진다', async () => {
    const written: WrittenEdge[] = [1, 2].map((i) => ({ subjectKey: s(i), type: '담당', objectKey: o(i), relationId: 10 }));
    for (const e of written) await edge(e.subjectKey, e.objectKey, e.type, 10);
    const out = await reconcileAfterWrite(depsFor(currentOf({ id: 10, relation: '관리' })), keysOf(written), written, 1, 'ingest');
    expect(out).toEqual({ deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 2 });
    for (let i = 1; i <= 2; i++) expect(await edgesOf(s(i), o(i))).toEqual([{ type: '관리', relationId: 10, isInt: true }]);
  });

  it('온톨로지 버전이 같으면 관계가 없어도 간선을 건드리지 않는다', async () => {
    const written: WrittenEdge[] = [{ subjectKey: s(1), type: '담당', objectKey: o(1), relationId: 10 }];
    await edge(s(1), o(1), '담당', 10);
    const same = { ...currentOf(), schemaVersion: 1 } as Ontology;
    const out = await reconcileAfterWrite(depsFor(same), keysOf(written), written, 1, 'ingest');
    expect(out).toEqual({ deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 });
    expect(await edgesOf(s(1), o(1))).toHaveLength(1);
  });
});
