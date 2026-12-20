// synonym-merge.integration.test.ts — 실 Neo4j 통합. VITEST_INTEGRATION=1에서만.
//
// 왜 통합이 필요한가: mergeEntities 의 단위 테스트는 getSession 을 모킹하므로 Cypher 문자열에
// 술어가 들어 있는지까지만 본다. 이 경로는 DETACH DELETE 로 노드를 **지우므로**, 술어가 실제
// 저장 형태(ontologyId 가 INTEGER 로 스탬프됨, #308)와 맞물려 진짜로 거르는지는 실 DB로만 증명된다.
//
// ⚠️ 공유 dev Neo4j 를 쓴다 — 이름이 'ZZTEST_'로 시작하는 노드만 만들고 그 접두사로만 정리한다.
// `MATCH (n:Entity) DETACH DELETE n` 같은 전체 삭제는 dev 그래프를 날리므로 절대 금지.
import neo4j from 'neo4j-driver';
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { getSession, bootstrapConstraints, closeDriver } from './neo4j-client.js';
import { cleanupMarked, edgeCount, makeNode, nodeExists } from './__fixtures__/neo4j.js';
import { mergeEntities } from './synonym-merge.js';
import { addEntity } from './entity-add.js';
import { reconcileRelation } from './relation-reconcile.js';
import { GraphTargetMissingError } from './graph-mutation-guard.js';
import { entityKey } from './resolver.js';
import { CORE_ONTOLOGY, entityTypeId } from './ontology.js';

const OID = 9 as VerifiedOntologyId;
// 남의 온톨로지 역할 — 같은 키 공간을 쓰지만 mergeEntities(…, OID, …) 에는 보이지 않아야 한다.
const OTHER_OID = 900024 as VerifiedOntologyId;
const RECON_OID = 900026 as VerifiedOntologyId;
const causeId = entityTypeId(CORE_ONTOLOGY, 'Cause');

// 이 파일의 노드는 전부 Cause 타입이라 이름만 받는 얇은 래퍼를 둔다.
const cause = (name: string, ontologyId: number) => makeNode(entityKey(causeId, name), name, 'Cause', ontologyId);

describe('mergeEntities (실 Neo4j)', () => {
  beforeAll(async () => { await bootstrapConstraints(); await cleanupMarked(); });
  afterEach(async () => { await cleanupMarked(); });
  afterAll(async () => { await closeDriver(); });

  // 기준선 — 같은 온톨로지 안에서는 병합이 실제로 일어난다. 이게 없으면 아래 차단 테스트가
  // "술어가 항상 거짓"인 경우에도 통과해 버린다.
  it('같은 온톨로지의 두 노드는 병합되어 loser가 삭제된다', async () => {
    const shortKey = await cause('ZZTEST_누전', OID);
    const longKey = await cause('ZZTEST_분전반 누전', OID); // 더 긴 이름 = keeper

    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

    expect(await nodeExists(longKey)).toBe(true);
    expect(await nodeExists(shortKey)).toBe(false);
  });

  // 핵심 — 추측 가능한 키 하나로 남의 온톨로지 노드를 지울 수 있으면 안 된다.
  it('한쪽이 다른 온톨로지면 병합하지 않고, 남의 노드를 지우지 않는다', async () => {
    const mine = await cause('ZZTEST_누전', OID);
    const foreign = await cause('ZZTEST_분전반 누전', OTHER_OID);

    await expect(mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전'))
      .rejects.toThrow(GraphTargetMissingError);

    // 양쪽 모두 그대로 살아 있어야 한다 — 남의 노드는 물론, 내 노드도 병합되지 않았다.
    expect(await nodeExists(foreign)).toBe(true);
    expect(await nodeExists(mine)).toBe(true);
  });

  // 사유 문구가 갈리면 그 자체가 "그 이름의 노드가 남의 그래프에 있다"를 알려주는 읽기 오라클이 된다.
  it('남의 노드와 없는 노드의 실패 사유가 구별되지 않는다(읽기 오라클 방지)', async () => {
    await cause('ZZTEST_누전', OID);
    await cause('ZZTEST_분전반 누전', OTHER_OID);
    const foreignErr = await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전')
      .catch((e: Error) => e);
    await cleanupMarked();

    await cause('ZZTEST_누전', OID); // 상대는 아예 없는 상태
    const absentErr = await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전')
      .catch((e: Error) => e);

    expect((foreignErr as Error).constructor).toBe((absentErr as Error).constructor);
    expect((foreignErr as Error).message).toBe((absentErr as Error).message);
  });

  // 재배선 누수 — loser 가 남의 온톨로지 노드와 엣지로 이어져 있어도, 그 상대는 keeper 로 끌려오면
  // 안 된다(끌려오면 두 그래프가 이어지고, 남의 노드 key 가 이쪽 그래프에 박힌다).
  it('loser의 관계 중 상대가 다른 온톨로지면 keeper로 재배선하지 않는다', async () => {
    const loser = await cause('ZZTEST_누전', OID);
    await cause('ZZTEST_분전반 누전', OID); // keeper(더 긴 이름)
    const foreignNeighbor = await cause('ZZTEST_남의이웃', OTHER_OID);
    const mineNeighbor = await cause('ZZTEST_내이웃', OID);

    const s = getSession();
    try {
      await s.run(
        `MATCH (l:Entity {key:$loser}), (f:Entity {key:$foreign}), (m:Entity {key:$mine})
         CREATE (l)-[:REL {type:'CAUSED_BY'}]->(f)
         CREATE (l)-[:REL {type:'CAUSED_BY'}]->(m)`,
        { loser, foreign: foreignNeighbor, mine: mineNeighbor },
      );
    } finally { await s.close(); }

    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

    const keeper = entityKey(causeId, 'ZZTEST_분전반 누전');
    const s2 = getSession();
    try {
      const r = await s2.run('MATCH (k:Entity {key:$k})-[:REL]->(o:Entity) RETURN o.key AS key', { k: keeper });
      const neighbors = r.records.map((rec) => rec.get('key'));
      expect(neighbors).toContain(mineNeighbor);      // 내 이웃은 끌려온다
      expect(neighbors).not.toContain(foreignNeighbor); // 남의 이웃은 끌려오지 않는다
    } finally { await s2.close(); }
  });

  // WD-1672 — 재배선된 간선은 원래 간선의 relationId 를 이어받고, 이미 relationId 가 있는 대상 간선은 덮지 않는다.
  describe('relationId 복사', () => {
    // from -> to REL 간선의 relationId(없으면 null, 간선 없으면 undefined)와 저장 타입.
    async function relInfo(from: string, to: string) {
      const s = getSession();
      try {
        const r = await s.run(
          'MATCH (a:Entity {key:$a})-[x:REL]->(b:Entity {key:$b}) RETURN x.relationId AS id, valueType(x.relationId) AS t',
          { a: from, b: to },
        );
        if (r.records.length === 0) return undefined;
        const id = r.records[0].get('id');
        return { id: id === null ? null : id.toNumber(), t: r.records[0].get('t') as string };
      } finally { await s.close(); }
    }
    // loser 쪽 간선을 relationId 와 함께 심는다(out: loser→o, in: o→loser).
    async function link(from: string, to: string, relationId: number | null) {
      const s = getSession();
      try {
        await s.run(
          `MATCH (a:Entity {key:$a}), (b:Entity {key:$b})
           CREATE (a)-[x:REL {type:'CAUSED_BY'}]->(b)
           FOREACH (_ IN CASE WHEN $rid IS NULL THEN [] ELSE [1] END | SET x.relationId = $rid)`,
          { a: from, b: to, rid: relationId === null ? null : neo4j.int(relationId) },
        );
      } finally { await s.close(); }
    }

    it('재배선된 간선(out·in)이 원래 relationId 를 INTEGER 로 갖는다', async () => {
      const loser = await cause('ZZTEST_누전', OID);
      const keeper = await cause('ZZTEST_분전반 누전', OID);
      const outNeighbor = await cause('ZZTEST_나가는이웃', OID);
      const inNeighbor = await cause('ZZTEST_들어오는이웃', OID);
      await link(loser, outNeighbor, 7);
      await link(inNeighbor, loser, 8);

      await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

      const out = await relInfo(keeper, outNeighbor);
      const inn = await relInfo(inNeighbor, keeper);
      expect(out?.id).toBe(7);
      expect(out?.t).toMatch(/^INTEGER/);
      expect(inn?.id).toBe(8);
    });

    it('relationId 가 없는 옛 간선은 null 인 채 재배선된다', async () => {
      const loser = await cause('ZZTEST_누전', OID);
      const keeper = await cause('ZZTEST_분전반 누전', OID);
      const neighbor = await cause('ZZTEST_이웃', OID);
      await link(loser, neighbor, null);

      await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

      expect((await relInfo(keeper, neighbor))?.id).toBeNull();
    });

    // Review Focus 6 — keeper 쪽에 같은 (이웃, 타입) 간선이 이미 relationId 를 가졌으면 loser 값으로 덮지 않는다.
    it('keeper 쪽 간선에 이미 relationId 가 있으면 덮어쓰지 않는다', async () => {
      const loser = await cause('ZZTEST_누전', OID);
      const keeper = await cause('ZZTEST_분전반 누전', OID);
      const neighbor = await cause('ZZTEST_이웃', OID);
      await link(loser, neighbor, 7);
      await link(keeper, neighbor, 3);

      await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

      expect((await relInfo(keeper, neighbor))?.id).toBe(3);
    });

    it('keeper 쪽 간선에 relationId 가 없으면 loser 값을 채운다', async () => {
      const loser = await cause('ZZTEST_누전', OID);
      const keeper = await cause('ZZTEST_분전반 누전', OID);
      const neighbor = await cause('ZZTEST_이웃', OID);
      await link(loser, neighbor, 7);
      await link(keeper, neighbor, null);

      await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

      expect((await relInfo(keeper, neighbor))?.id).toBe(7);
    });

    // 재배선 간선이 ontologyId 를 갖지 않으면 맞추기(relation-reconcile)가 전부 `x.ontologyId = $ontologyId` 로 걸러 그 간선에
    // 닿지 못한다 — 그래프 읽기는 끝점 노드의 ontologyId 로 걸러 계속 보여 주므로, 지워진 관계의 간선이 영영 남는다.
    // 간선을 CREATE 로 만들지 않고 실제 승인 적재(addEntity)→병합 경로로 만들어 그 경로의 스탬프를 그대로 본다.
    // 다른 통합 테스트(ontologyId 9 공유)의 간선이 맞추기 건수에 섞이지 않게 전용 온톨로지 id 를 쓴다.
    it('승인 적재한 간선이 동의어 병합으로 재배선돼도 ontologyId 를 갖고, 관계 삭제 맞추기가 그 간선을 지운다', async () => {
      const incidentTypeId = entityTypeId(CORE_ONTOLOGY, 'Incident');
      await addEntity(CORE_ONTOLOGY, RECON_OID, { entityType: 'Cause', name: 'ZZTEST_누전', sourceChunkIds: [1], relations: [] });
      await addEntity(CORE_ONTOLOGY, RECON_OID, { entityType: 'Cause', name: 'ZZTEST_분전반 누전', sourceChunkIds: [1], relations: [] });
      const loserKey = entityKey(causeId, 'ZZTEST_누전');
      const keeperKey = entityKey(causeId, 'ZZTEST_분전반 누전');
      await addEntity(CORE_ONTOLOGY, RECON_OID, {
        entityType: 'Incident', name: 'ZZTEST_사건', sourceChunkIds: [2],
        relations: [{ relType: 'CAUSED_BY', direction: 'out', otherKey: loserKey }],
      });
      const incidentKey = entityKey(incidentTypeId, 'ZZTEST_사건');

      await mergeEntities(CORE_ONTOLOGY, RECON_OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

      // 재배선된 간선: relationId 는 이어받고, ontologyId 는 INTEGER 로 스탬프된다.
      const s = getSession();
      try {
        const r = await s.run(
          'MATCH (:Entity {key:$a})-[x:REL]->(:Entity {key:$b}) RETURN x.relationId AS rid, x.ontologyId AS oid, valueType(x.ontologyId) AS t',
          { a: incidentKey, b: keeperKey },
        );
        expect(r.records).toHaveLength(1);
        expect(r.records[0].get('rid').toNumber()).toBe(2);
        expect(r.records[0].get('oid').toNumber()).toBe(900026);
        expect(r.records[0].get('t')).toMatch(/^INTEGER/);
      } finally { await s.close(); }

      // 관계 2 가 지워진 온톨로지로 맞추면 재배선 간선도 지워진다.
      const without = { ...CORE_ONTOLOGY, relations: CORE_ONTOLOGY.relations.filter((rel) => rel.id !== 2) };
      const out = await reconcileRelation(
        RECON_OID, { relationId: 2, oldName: 'CAUSED_BY', subjectTypeId: incidentTypeId, objectTypeId: causeId }, without,
      );
      expect(out).toEqual({ deleted: 1, renamed: 0 });
      expect(await edgeCount(incidentKey, keeperKey)).toBe(0);
    });
  });
});
