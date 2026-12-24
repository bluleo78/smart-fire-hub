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
import { cleanupMarked, edgeCount, makeNode, nodeExists, nodeProps, setAliases, waitUntilBlocked } from './__fixtures__/neo4j.js';
import { mergeEntities } from './synonym-merge.js';
import { loadTableGraph } from './loader.js';
import { PropertyAlreadyCorrectedError, setEntityProperty } from './property-mutation.js';
import { addEntity } from './entity-add.js';
import { addRelation } from './relation-add.js';
import { reconcileRelation } from './relation-reconcile.js';
import { GraphTargetMissingError, RelationCollapsedError } from './graph-mutation-guard.js';
import { findStale, removeStale } from './table-cleanup.js';
import { entityKey } from './resolver.js';
import { pickCanonicalName } from './semantic-resolver.js';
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

  // 세션 하나로 질의 하나를 돌린다.
  async function run(cypher: string, params: Record<string, unknown>) {
    const s = getSession();
    try { return await s.run(cypher, params); } finally { await s.close(); }
  }

  // 기준선 — 같은 온톨로지 안에서는 병합이 실제로 일어난다. 이게 없으면 아래 차단 테스트가
  // "술어가 항상 거짓"인 경우에도 통과해 버린다.
  it('같은 온톨로지의 두 노드는 병합되어 loser가 삭제된다', async () => {
    const shortKey = await cause('ZZTEST_누전', OID);
    const longKey = await cause('ZZTEST_분전반 누전', OID); // 더 긴 이름 = keeper

    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

    expect(await nodeExists(longKey)).toBe(true);
    expect(await nodeExists(shortKey)).toBe(false);
  });

  // WD-1668: 지워지는 쪽 표기(이름·aliases)가 keeper aliases 로 남는다. 기준선 테스트가 loser 삭제만 보므로 따로 둔다.
  async function readAliases(key: string): Promise<string[] | null> {
    const session = getSession();
    try {
      const r = await session.run('MATCH (n:Entity {key:$key}) RETURN n.aliases AS a', { key });
      return r.records[0].get('a');
    } finally { await session.close(); }
  }

  it('B 를 A 에 합치면 A 의 aliases 에 B 이름과 B 의 aliases 가 들어간다 (WD-1668)', async () => {
    const nameA = 'ZZTEST_화재원인';
    const nameB = 'ZZTEST_발화원인';
    const keyA = await cause(nameA, OID);
    const keyB = await cause(nameB, OID);
    await setAliases(keyB, ['ZZTEST_발화 원인']);
    // keeper 는 pickCanonicalName 이 고른 쪽 — 실제 결과로 기대값을 계산한다.
    const keeperName = pickCanonicalName([nameA, nameB]);
    const loserName = keeperName === nameA ? nameB : nameA;
    const keeperKey = entityKey(causeId, keeperName);
    const loserKey = keeperKey === keyA ? keyB : keyA;

    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', nameA, nameB);

    const aliases = await readAliases(keeperKey);
    expect(aliases).toEqual(expect.arrayContaining([loserName, 'ZZTEST_발화 원인']));
    expect(aliases).not.toContain(keeperName);
    expect(await nodeExists(loserKey)).toBe(false);
  });

  it('loser 표기가 이미 keeper aliases 에 있으면 중복되지 않는다 (WD-1668)', async () => {
    await cause('ZZTEST_누전', OID);
    const longKey = await cause('ZZTEST_분전반 누전', OID); // keeper
    await setAliases(longKey, ['ZZTEST_누전']);

    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

    expect(await readAliases(longKey)).toEqual(['ZZTEST_누전']);
  });

  it('모을 표기가 없으면 aliases 속성을 만들지 않는다 (WD-1668)', async () => {
    // 이름이 같고 key 만 다른 상황은 만들 수 없어, loser 이름이 keeper 이름과 같아지도록 loser 이름을 직접 바꾼다.
    const shortKey = await cause('ZZTEST_누전', OID);
    const longKey = await cause('ZZTEST_분전반 누전', OID);
    const session = getSession();
    try { await session.run('MATCH (n:Entity {key:$key}) SET n.name = $name', { key: shortKey, name: 'ZZTEST_분전반 누전' }); }
    finally { await session.close(); }

    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

    expect(await readAliases(longKey)).toBeNull();
  });

  it('병합 전에 등록된 관계·속성 검수를 승인하면 존치 노드에 근거와 정정값이 남는다 (WD-1913)', async () => {
    const shortKey = await cause('ZZTEST_누전', OID);
    const longKey = await cause('ZZTEST_분전반 누전', OID); // 존치
    const incident = await makeNode(entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), 'ZZTEST_사건'), 'ZZTEST_사건', 'Incident', OID);
    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

    await addRelation(CORE_ONTOLOGY, OID, incident, 'CAUSED_BY', shortKey, [7]);
    await setEntityProperty(OID, shortKey, '설명', 'text', '고친 값');

    expect(await nodeExists(shortKey)).toBe(false);
    const edge = await run('MATCH (:Entity {key:$a})-[x:REL]->(:Entity {key:$b}) RETURN x.sourceChunkIds AS ids', { a: incident, b: longKey });
    expect(edge.records.map((r) => r.get('ids').map(Number))).toEqual([[7]]);
    expect((await nodeProps(longKey)).설명).toBe('고친 값');
    expect((await nodeProps(longKey)).correctedProperties).toEqual(['설명']);
  });

  it('존치 노드에서 이미 정정한 속성은 합쳐 없앤 이름의 옛 검수로 덮어쓰지 않는다 (WD-1913)', async () => {
    const shortKey = await cause('ZZTEST_누전', OID);
    const longKey = await cause('ZZTEST_분전반 누전', OID);
    await setEntityProperty(OID, longKey, '피해액', 'number', '500');
    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

    await expect(setEntityProperty(OID, shortKey, '피해액', 'number', '100')).rejects.toThrow(PropertyAlreadyCorrectedError);
    expect(Number((await nodeProps(longKey)).피해액)).toBe(500);
    // 같은 값이면 바꿀 것이 없어 성공한다.
    await expect(setEntityProperty(OID, shortKey, '피해액', 'number', '500')).resolves.toBeUndefined();
  });

  it('병합 전에 등록된 두 이름 사이의 관계를 승인하면 자기 관계를 만들지 않고 거절한다 (WD-1913)', async () => {
    const shortKey = await cause('ZZTEST_누전', OID);
    const longKey = await cause('ZZTEST_분전반 누전', OID);
    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

    await expect(addRelation(CORE_ONTOLOGY, OID, shortKey, 'CAUSED_BY', longKey, [7])).rejects.toThrow(RelationCollapsedError);
    expect(await edgeCount(longKey, longKey)).toBe(0);
  });

  it('이미 합쳐진 두 이름을 다시 병합하면 그래프를 바꾸지 않고 성공한다 (WD-1888)', async () => {
    await cause('ZZTEST_누전', OID);
    const longKey = await cause('ZZTEST_분전반 누전', OID);
    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');
    const aliases = await readAliases(longKey);
    const revision = (await nodeProps(longKey)).mergeRevision;

    await expect(mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_분전반 누전', 'ZZTEST_누전')).resolves.toBeUndefined();

    expect(await readAliases(longKey)).toEqual(aliases);
    expect((await nodeProps(longKey)).mergeRevision).toBe(revision);
  });

  it('세 이름이 이어 합쳐져 둘 다 없어도 같은 노드에 합쳐졌으면 성공한다 (WD-1888)', async () => {
    const a = await cause('ZZTEST_누전', OID);
    const b = await cause('ZZTEST_합선', OID);
    const c = await cause('ZZTEST_분전반 전기 누전', OID); // 가장 긴 이름 = 존치
    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 전기 누전');
    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_합선', 'ZZTEST_분전반 전기 누전');

    await expect(mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_합선')).resolves.toBeUndefined();

    expect(await nodeExists(a)).toBe(false);
    expect(await nodeExists(b)).toBe(false);
    expect(await nodeExists(c)).toBe(true);
  });

  // 적재·엔티티 승인은 병합 표를 보지 않아 합쳐 없앤 이름이 다시 자기 노드가 될 수 있다 — 성공이라 하면 그 노드가 조용히 따로 남는다.
  it.each([['앞', 'ZZTEST_누전'], ['뒤', 'ZZTEST_합선']])(
    '둘 다 같은 노드로 합쳐진 뒤 %s 이름이 다시 생겼으면 대상 없음으로 실패한다 (WD-1888)', async (_label, revived) => {
      await cause('ZZTEST_누전', OID);
      await cause('ZZTEST_합선', OID);
      await cause('ZZTEST_분전반 전기 누전', OID);
      await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 전기 누전');
      await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_합선', 'ZZTEST_분전반 전기 누전');
      const again = await cause(revived, OID);

      await expect(mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_합선'))
        .rejects.toThrow(GraphTargetMissingError);

      expect(await nodeExists(again)).toBe(true);
    },
  );

  it('한쪽만 다른 노드에 합쳐졌으면 대상 없음으로 실패한다 (WD-1888)', async () => {
    await cause('ZZTEST_누전', OID);
    await cause('ZZTEST_분전반 누전', OID);
    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

    await expect(mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_합선'))
      .rejects.toThrow(GraphTargetMissingError);
  });

  it('요청을 받은 지 25초가 넘었으면 커밋하지 않고 되돌린다 (WD-1888)', async () => {
    const shortKey = await cause('ZZTEST_누전', OID);
    const longKey = await cause('ZZTEST_분전반 누전', OID);

    await expect(mergeEntities(
      CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전', Date.now() - 26_000,
    )).rejects.toThrow('시간이 넘어');

    expect(await nodeExists(shortKey)).toBe(true);
    expect(await nodeExists(longKey)).toBe(true);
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
  // 옛 데이터: aliases 가 문자열이면 글자 단위로 쪼개 합치지 말고 빈 목록으로 보고 loser 이름만 남긴다.
  it('keeper 의 옛 aliases 가 리스트가 아니면 빈 목록으로 보고 병합한다 (WD-1668)', async () => {
    const nameA = 'ZZTEST_누전';
    const nameB = 'ZZTEST_분전반 누전';
    const keeperName = pickCanonicalName([nameA, nameB]);
    const loserName = keeperName === nameA ? nameB : nameA;
    await cause(nameA, OID);
    await cause(nameB, OID);
    const keeperKey = entityKey(causeId, keeperName);
    const session = getSession();
    try { await session.run("MATCH (n:Entity {key:$key}) SET n.aliases = 'xyz'", { key: keeperKey }); }
    finally { await session.close(); }

    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', nameA, nameB);

    expect(await readAliases(keeperKey)).toEqual([loserName]);
  });

  // WD-1832 — 표 투영의 「사라진 것 정리」가 출처를 보고 지우므로, 병합이 출처를 잃으면 안 된다.
  describe('sourceDatasetIds 보존', () => {
    // 간선 from -> to 의 sourceDatasetIds 와 속성 존재 여부.
    async function edgeDatasets(from: string, to: string) {
      const s = getSession();
      try {
        const r = await s.run(
          'MATCH (:Entity {key:$a})-[x:REL]->(:Entity {key:$b}) '
            + "RETURN x.sourceDatasetIds AS ids, 'sourceDatasetIds' IN keys(x) AS has",
          { a: from, b: to },
        );
        return { ids: r.records[0].get('ids') as number[] | null, has: r.records[0].get('has') as boolean };
      } finally { await s.close(); }
    }
    // 출처 값은 실 적재(loadTableGraph)가 저장하는 형태(FLOAT)로 심는다.
    it('노드와 재배선 간선(out·in)의 sourceDatasetIds 가 합쳐진다', async () => {
      const loser = await cause('ZZTEST_누전', OID);
      const keeper = await cause('ZZTEST_분전반 누전', OID);
      const outNeighbor = await cause('ZZTEST_나가는이웃', OID);
      const inNeighbor = await cause('ZZTEST_들어오는이웃', OID);
      await run('MATCH (n:Entity {key:$key}) SET n.sourceDatasetIds = [2.0]', { key: loser });
      await run('MATCH (n:Entity {key:$key}) SET n.sourceDatasetIds = [1.0]', { key: keeper });
      await run(
        `MATCH (l:Entity {key:$l}), (k:Entity {key:$k}), (o:Entity {key:$o}), (i:Entity {key:$i})
         CREATE (l)-[:REL {type:'CAUSED_BY', sourceDatasetIds:[2.0]}]->(o)
         CREATE (k)-[:REL {type:'CAUSED_BY', sourceDatasetIds:[1.0]}]->(o)
         CREATE (i)-[:REL {type:'CAUSED_BY', sourceDatasetIds:[2.0]}]->(l)`,
        { l: loser, k: keeper, o: outNeighbor, i: inNeighbor },
      );

      await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

      const node = await run('MATCH (n:Entity {key:$key}) RETURN n.sourceDatasetIds AS ids', { key: keeper });
      expect([...node.records[0].get('ids')].sort()).toEqual([1, 2]);
      expect((await edgeDatasets(keeper, outNeighbor)).ids?.sort()).toEqual([1, 2]);
      expect((await edgeDatasets(inNeighbor, keeper)).ids).toEqual([2]);
    });

    // 다른 표의 투영이 존치 노드에 출처를 더하고 아직 커밋하지 않은 사이에 병합이 노드를 읽은 경우.
    it('병합 도중 다른 투영이 더한 출처를 지우지 않는다', async () => {
      const loser = await cause('ZZTEST_누전', OID);
      const keeper = await cause('ZZTEST_분전반 누전', OID);
      await run('MATCH (n:Entity {key:$key}) SET n.sourceDatasetIds = [2.0]', { key: loser });
      await run('MATCH (n:Entity {key:$key}) SET n.sourceDatasetIds = [1.0], n.sourceChunkIds = [11.0]', { key: keeper });

      const session = getSession();
      try {
        const tx = session.beginTransaction();
        await tx.run(
          'MATCH (n:Entity {key:$key}) SET n.sourceDatasetIds = [1.0, 3.0], n.sourceChunkIds = [11.0, 12.0]', { key: keeper },
        );
        const merging = mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');
        // 병합이 이 락을 기다리기 시작한 뒤에 커밋한다 — 먼저 커밋하면 확인하려는 순서가 아니다.
        await waitUntilBlocked("currentQuery CONTAINS '_mergeLock'");
        await tx.commit();
        await merging;
      } finally { await session.close(); }

      const node = await run(
        'MATCH (n:Entity {key:$key}) RETURN n.sourceDatasetIds AS datasets, n.sourceChunkIds AS chunks', { key: keeper },
      );
      expect([...node.records[0].get('datasets')].sort()).toEqual([1, 2, 3]);
      expect([...node.records[0].get('chunks')].sort()).toEqual([11, 12]);
    });

    it('출처가 없으면 노드·간선에 sourceDatasetIds 속성을 만들지 않는다', async () => {
      const loser = await cause('ZZTEST_누전', OID);
      const keeper = await cause('ZZTEST_분전반 누전', OID);
      const neighbor = await cause('ZZTEST_이웃', OID);
      await run(
        "MATCH (l:Entity {key:$l}), (o:Entity {key:$o}) CREATE (l)-[:REL {type:'CAUSED_BY'}]->(o)",
        { l: loser, o: neighbor },
      );

      await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

      const node = await run("MATCH (n:Entity {key:$key}) RETURN 'sourceDatasetIds' IN keys(n) AS has", { key: keeper });
      expect(node.records[0].get('has')).toBe(false);
      expect((await edgeDatasets(keeper, neighbor)).has).toBe(false);
    });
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
      await addEntity(CORE_ONTOLOGY, RECON_OID, { entityType: 'Cause', name: 'ZZTEST_누전', sourceChunkIds: [1], datasetId: 1, relations: [] });
      await addEntity(CORE_ONTOLOGY, RECON_OID, { entityType: 'Cause', name: 'ZZTEST_분전반 누전', sourceChunkIds: [1], datasetId: 1, relations: [] });
      const loserKey = entityKey(causeId, 'ZZTEST_누전');
      const keeperKey = entityKey(causeId, 'ZZTEST_분전반 누전');
      await addEntity(CORE_ONTOLOGY, RECON_OID, {
        entityType: 'Incident', name: 'ZZTEST_사건', sourceChunkIds: [2], datasetId: 1,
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

  describe('자기 자신을 가리키는 관계 (WD-1888)', () => {
    // from -> to 관계를 출처·관계 id 와 함께 심는다.
    const linkFromTable = (from: string, to: string, type: string, datasetId: number) => run(
      `MATCH (a:Entity {key:$a}), (b:Entity {key:$b})
       CREATE (a)-[:REL {type:$type, relationId:$rid, sourceDatasetIds:[$datasetId]}]->(b)`,
      { a: from, b: to, type, rid: neo4j.int(7), datasetId: neo4j.int(datasetId) },
    );
    // key 의 자기 관계 전부 — 타입·관계 id·표 출처.
    async function selfRelations(key: string) {
      const r = await run(
        'MATCH (n:Entity {key:$key})-[x:REL]->(n) RETURN x.type AS type, x.relationId AS id, x.sourceDatasetIds AS ds ORDER BY type',
        { key },
      );
      return r.records.map((rec) => ({
        type: rec.get('type') as string, relationId: rec.get('id').toNumber() as number,
        datasets: (rec.get('ds') as { toNumber(): number }[]).map((d) => d.toNumber()).sort(),
      }));
    }

    it('지워지는 노드의 자기 관계는 존치 노드의 자기 관계로 옮기고, 두 이름 사이의 관계는 뺀다', async () => {
      const loser = await cause('ZZTEST_누전', OID);
      const keeper = await cause('ZZTEST_분전반 누전', OID);
      await linkFromTable(loser, loser, 'CAUSED_BY', 5);
      await linkFromTable(loser, keeper, 'BETWEEN_OUT', 5);
      await linkFromTable(keeper, loser, 'BETWEEN_IN', 5);

      await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

      expect(await selfRelations(keeper)).toEqual([{ type: 'CAUSED_BY', relationId: 7, datasets: [5] }]);
      expect(await nodeExists(loser)).toBe(false);
    });

    it('존치 노드에 같은 자기 관계가 있으면 하나로 합치고 출처를 모은다', async () => {
      const loser = await cause('ZZTEST_누전', OID);
      const keeper = await cause('ZZTEST_분전반 누전', OID);
      await linkFromTable(loser, loser, 'CAUSED_BY', 5);
      await linkFromTable(keeper, keeper, 'CAUSED_BY', 6);

      await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전');

      expect(await selfRelations(keeper)).toEqual([{ type: 'CAUSED_BY', relationId: 7, datasets: [5, 6] }]);
    });
  });

  // WD-1832 — 지워지는 이름의 표 행은 이후 존치 노드에 적재되므로, 병합이 검수 정정을 옮기지 않으면 표 값으로 되돌아간다.
  describe('검수 정정 옮기기', () => {
    const LOSER = 'ZZTEST_누전';
    const KEEPER = 'ZZTEST_분전반 누전'; // 더 긴 이름 = 존치
    const merge = () => mergeEntities(CORE_ONTOLOGY, OID, 'Cause', LOSER, KEEPER);

    async function setProps(key: string, props: Record<string, unknown>): Promise<void> {
      const s = getSession();
      try { await s.run('MATCH (n:Entity {key:$key}) SET n += $props', { key, props }); }
      finally { await s.close(); }
    }
    const correct = (key: string, name: string, value: string) => setEntityProperty(OID, key, name, 'text', value);
    const loadKeeperRow = (key: string, properties: Record<string, string>) => loadTableGraph(
      { entities: [{ key, type: 'Cause', name: KEEPER, properties }], relations: [] }, 901, 1, OID,
    );

    it('지워지는 쪽의 정정값만 옮긴다 — 정정하지 않은 속성은 옮기지 않고, 정정값은 존치 노드의 미정정 값을 이긴다', async () => {
      const loser = await cause(LOSER, OID);
      const keeper = await cause(KEEPER, OID);
      await setProps(loser, { 미정정: '지워지는 값' });
      await setProps(keeper, { 설명: '표 값' });
      await correct(loser, '설명', '사람이 고친 값');
      await correct(loser, '위치', '2층');

      await merge();

      const p = await nodeProps(keeper);
      expect(p.설명).toBe('사람이 고친 값');
      expect(p.위치).toBe('2층');
      expect(p).not.toHaveProperty('미정정');
      expect(p.correctedProperties).toEqual(['설명', '위치']);
    });

    it('양쪽이 같은 속성을 정정했으면 존치 노드의 값이 이기고, 목록은 중복 없는 합집합이다', async () => {
      const loser = await cause(LOSER, OID);
      const keeper = await cause(KEEPER, OID);
      await correct(loser, '설명', '지워지는 쪽 정정');
      await correct(loser, '위치', '2층');
      await correct(keeper, '설명', '존치 쪽 정정');
      await correct(keeper, '등급', '상');

      await merge();

      const p = await nodeProps(keeper);
      expect(p.설명).toBe('존치 쪽 정정');
      expect(p.위치).toBe('2층');
      expect(p.등급).toBe('상');
      expect(p.correctedProperties).toEqual(['설명', '등급', '위치']);
    });

    it('정정이 없으면 correctedProperties 를 만들지 않고 속성도 옮기지 않는다', async () => {
      const loser = await cause(LOSER, OID);
      const keeper = await cause(KEEPER, OID);
      await setProps(loser, { 설명: '지워지는 값' });

      await merge();

      const p = await nodeProps(keeper);
      expect(p).not.toHaveProperty('correctedProperties');
      expect(p).not.toHaveProperty('correctedPropertyIds');
      expect(p).not.toHaveProperty('설명');
    });

    it('정정 속성 id 항목도 옮긴다 — 같은 이름은 존치 쪽 항목이 남는다 (WD-1912)', async () => {
      const loser = await cause(LOSER, OID);
      const keeper = await cause(KEEPER, OID);
      await setEntityProperty(OID, keeper, '설명', 'text', '존치 쪽 정정', 5);
      await setEntityProperty(OID, loser, '설명', 'text', '지워지는 쪽 정정', 7);
      await setEntityProperty(OID, loser, '위치', 'text', '2층', 6);

      await merge();

      expect((await nodeProps(keeper)).correctedPropertyIds).toEqual(['5:설명', '6:위치']);
    });

    it('존치 쪽 정정에 속성 id 가 없으면 지워지는 쪽의 id 를 이어받는다 (WD-1912)', async () => {
      const loser = await cause(LOSER, OID);
      const keeper = await cause(KEEPER, OID);
      // id 를 남기기 전에 정정한 노드 — 하나뿐인 id 를 버리면 이름을 바꿀 때 정정이 따라가지 못한다.
      await correct(keeper, '설명', '존치 쪽 정정');
      await setEntityProperty(OID, loser, '설명', 'text', '지워지는 쪽 정정', 5);

      await merge();

      const p = await nodeProps(keeper);
      expect(p.설명).toBe('존치 쪽 정정');
      expect(p.correctedPropertyIds).toEqual(['5:설명']);
    });

    it('병합 뒤 표를 다른 값으로 적재해도 옮긴 정정값이 유지된다', async () => {
      const loser = await cause(LOSER, OID);
      const keeper = await cause(KEEPER, OID);
      await correct(loser, '설명', '사람이 고친 값');

      await merge();
      await loadKeeperRow(keeper, { 설명: '표 값' });

      expect((await nodeProps(keeper)).설명).toBe('사람이 고친 값');
    });

    it('예약 속성명·값 없는 이름이 섞여 있으면 걸러내고 병합한다', async () => {
      const loser = await cause(LOSER, OID);
      const keeper = await cause(KEEPER, OID);
      await setProps(loser, { correctedProperties: ['name', 'key', '없는속성', '설명'], 설명: '고친 값' });
      await setProps(keeper, { correctedProperties: ['type'] });

      await merge();

      const p = await nodeProps(keeper);
      expect(p.name).toBe(KEEPER);
      expect(p.key).toBe(keeper);
      expect(p.correctedProperties).toEqual(['설명']);
    });

    it('correctedProperties 가 배열이 아닌 옛 값이어도 병합·표 적재·정정이 깨지지 않는다', async () => {
      const loser = await cause(LOSER, OID);
      const keeper = await cause(KEEPER, OID);
      await setProps(loser, { correctedProperties: '옛 값' });
      await setProps(keeper, { correctedProperties: '옛 값' });

      await merge();
      expect(await nodeProps(keeper)).not.toHaveProperty('correctedProperties');

      await setProps(keeper, { correctedProperties: '옛 값' });
      await loadKeeperRow(keeper, { 설명: '표 값' });
      await correct(keeper, '설명', '고친 값');
      expect((await nodeProps(keeper)).correctedProperties).toEqual(['설명']);
    });
  });

  // WD-1832 — 겹친 병합·정리가 노드와 별칭을 잃지 않는다. 끼어드는 순서는 다른 트랜잭션의 락과 호출 순서로 고정한다.
  describe('겹친 쓰기', () => {
    // 정리가 「이 온톨로지·데이터셋」 전부를 대상으로 하므로 다른 시험과 겹치지 않는 번호를 쓴다.
    const RACE_OID = 900087 as VerifiedOntologyId;
    const DATASET = 901834;
    const LOSER = 'ZZTEST_누전';
    const KEEPER = 'ZZTEST_분전반 누전 합선'; // 가장 긴 이름 = 존치
    const merge = (loserName = LOSER) => mergeEntities(CORE_ONTOLOGY, RACE_OID, 'Cause', loserName, KEEPER);

    const incidentKey = entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), 'ZZTEST_사건');
    // 사건 -CAUSED_BY-> L 관계가 딸린 L 엔티티를 검수에서 승인한다.
    const approve = () => addEntity(CORE_ONTOLOGY, RACE_OID, {
      entityType: 'Cause', name: LOSER, sourceChunkIds: [3], datasetId: 1,
      relations: [{ relType: 'CAUSED_BY', direction: 'in', otherKey: incidentKey }],
    });

    // 기다리게 할 병합·적재·정정 질의를 알아보는 조건.
    const WRITES = ['_mergeLock', '$keeperKey', 'UNWIND $entities', '$propertyName']
      .map((part) => `currentQuery CONTAINS '${part}'`).join(' OR ');

    // 다른 트랜잭션이 cypher 를 커밋하지 않고 쥔 상태에서 start 를 시작하고, 모두 락에서 멈추면 (then 을 돌린 뒤) 커밋한다.
    async function whileHeld<T>(
      cypher: string, params: Record<string, unknown>, start: () => Promise<T>[],
      { blocked = WRITES, then }: { blocked?: string; then?: string } = {},
    ) {
      const s = getSession();
      try {
        const tx = s.beginTransaction();
        await tx.run(cypher, params);
        const started = start();
        const settled = Promise.allSettled(started);
        await waitUntilBlocked(blocked, started.length);
        if (then) await tx.run(then, params);
        await tx.commit();
        return await settled;
      } finally { await s.close(); }
    }

    it.each([['존치', KEEPER], ['지워질', LOSER]])(
      '병합이 락을 기다리는 동안 %s 노드가 지워지면 실패하고 상대 노드·관계·정정값은 남는다', async (_label, deleted) => {
        const loser = await cause(LOSER, RACE_OID);
        const keeper = await cause(KEEPER, RACE_OID);
        const neighbor = await cause('ZZTEST_이웃', RACE_OID);
        const survivor = deleted === KEEPER ? loser : keeper;
        await run("MATCH (a:Entity {key:$a}), (b:Entity {key:$b}) CREATE (a)-[:REL {type:'CAUSED_BY'}]->(b)",
          { a: survivor, b: neighbor });
        await setEntityProperty(RACE_OID, survivor, '설명', 'text', '고친 값');

        const [result] = await whileHeld(
          'MATCH (n:Entity {key:$key}) DETACH DELETE n', { key: entityKey(causeId, deleted) }, () => [merge()],
        );

        expect(result.status).toBe('rejected');
        const reason = (result as PromiseRejectedResult).reason;
        expect(reason).toBeInstanceOf(GraphTargetMissingError);
        expect(reason.message).toContain('병합할 엔티티가 그래프에 없어 동의어를 병합할 수 없습니다(');
        expect(await edgeCount(survivor, neighbor)).toBe(1);
        expect((await nodeProps(survivor)).설명).toBe('고친 값');
        expect((await nodeProps(survivor)).correctedProperties).toEqual(['설명']);
      },
    );

    it('같은 존치 노드로 가는 두 병합이 겹쳐도 두 이름이 모두 aliases 에 남는다', async () => {
      const other = 'ZZTEST_합선';
      await cause(LOSER, RACE_OID);
      await cause(other, RACE_OID);
      const keeper = await cause(KEEPER, RACE_OID);

      const results = await whileHeld(
        'MATCH (n:Entity {key:$key}) SET n.name = n.name', { key: keeper }, () => [merge(), merge(other)],
      );

      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      expect([...((await nodeProps(keeper)).aliases as string[])].sort()).toEqual([LOSER, other].sort());
    });

    // Neo4j 는 지워진 노드에 SET 해도 오류 없이 넘어가 적재가 조용히 사라진다 — 알아채고 다시 해 노드를 새로 만들어야 한다.
    it('적재가 기다리던 노드를 병합이 지워도 그 노드와 관계가 적재된다', async () => {
      const loser = await cause(LOSER, RACE_OID);
      const incident = await cause('ZZTEST_사건', RACE_OID);

      const [result] = await whileHeld('MATCH (n:Entity {key:$key}) DETACH DELETE n', { key: loser }, () => [
        loadTableGraph({
          entities: [{ key: loser, type: 'Cause', name: LOSER }],
          relations: [{ subjectKey: incident, type: 'CAUSED_BY', objectKey: loser }],
        }, DATASET, 1, RACE_OID),
      ]);

      expect(result.status).toBe('fulfilled');
      expect((await nodeProps(loser)).sourceDatasetIds).toEqual([DATASET]);
      expect(await edgeCount(incident, loser)).toBe(1);
    });

    it('승인 엔티티가 기다리던 노드를 병합이 지워도 그 노드와 딸린 관계가 적재된다', async () => {
      const loser = await cause(LOSER, RACE_OID);
      const incident = await makeNode(incidentKey, 'ZZTEST_사건', 'Incident', RACE_OID);

      const [result] = await whileHeld(
        'MATCH (n:Entity {key:$key}) DETACH DELETE n', { key: loser }, () => [approve()],
        { blocked: "currentQuery CONTAINS 'MERGE (n:Entity'" },
      );

      expect(result).toEqual({ status: 'fulfilled', value: { mergedIntoName: null, skippedRelations: 0 } });
      expect((await nodeProps(loser)).sourceChunkIds).toEqual([3]);
      expect(await edgeCount(incident, loser)).toBe(1);
    });

    // 두 노드를 관계가 많은 노드로 만든다 — 관계가 적으면 Neo4j 가 관계 속성 커밋에도 노드 락을 요구해, 병합이 노드 락을
    // 쥔 동안에는 끼어든 쓰기가 커밋되지 못하고 교착이 된다. 겹쳐서 근거를 잃는 것은 관계가 많은 노드에서다.
    const makeDense = (a: string, b: string) => run(
      "MATCH (a:Entity {key:$a}), (b:Entity {key:$b}) UNWIND range(1, 100) AS i "
        + "CREATE (f:Entity {key: 'zztest_채움' + i, name: 'ZZTEST_채움' + i}) CREATE (a)-[:REL {type:'채움'}]->(f), (b)-[:REL {type:'채움'}]->(f)",
      { a, b },
    );

    // 정리는 관계를 잠근 뒤 지운다. 관계가 많은 노드면 지울 때 노드 락이 필요 없어 교착으로 실패하지 않고, 기다리던 쓰기가 조용히 사라진다.
    it.each([
      ['적재', 'UNWIND $rels', LOSER, () => loadTableGraph({
        entities: [{ key: entityKey(causeId, LOSER), type: 'Cause', name: LOSER }],
        relations: [{ subjectKey: incidentKey, type: 'CAUSED_BY', objectKey: entityKey(causeId, LOSER) }],
      }, DATASET, 1, RACE_OID)],
      ['승인 엔티티', '$otherKey', LOSER, () => approve()],
      ['승인 관계', '$objectKey', LOSER, () => addRelation(CORE_ONTOLOGY, RACE_OID, incidentKey, 'CAUSED_BY', entityKey(causeId, LOSER), [3])],
      ['병합', 'UNWIND $rels', KEEPER, () => merge()],
    ])('%s: 기다리던 관계가 지워져도 그 관계가 남는다', async (_label, query, target, write) => {
      const loser = await cause(LOSER, RACE_OID);
      const incident = await makeNode(incidentKey, 'ZZTEST_사건', 'Incident', RACE_OID);
      const goal = target === LOSER ? loser : await cause(target, RACE_OID);
      if (goal !== loser) await run("MATCH (a:Entity {key:$a}), (b:Entity {key:$b}) CREATE (a)-[:REL {type:'CAUSED_BY'}]->(b)", { a: incident, b: loser });
      await run("MATCH (a:Entity {key:$a}), (b:Entity {key:$b}) CREATE (a)-[:REL {type:'CAUSED_BY'}]->(b)", { a: incident, b: goal });
      await makeDense(incident, goal);
      const edge = "MATCH (:Entity {key:$a})-[x:REL {type:'CAUSED_BY'}]->(:Entity {key:$b})";

      const [result] = await whileHeld<unknown>(
        `${edge} SET x._cleanupLock = true`, { a: incident, b: goal }, () => [write()],
        { blocked: `currentQuery CONTAINS '${query}'`, then: `${edge} DELETE x` },
      );

      expect(result.status).toBe('fulfilled');
      expect(await edgeCount(incident, goal)).toBe(1);
    });

    // 승인은 관계 속성만 쓰므로 두 노드의 락과 겹치지 않는다 — 병합이 근거를 읽기 전에 관계 락을 잡아야 한다.
    // 병합이 옮겨 쓰는 곳(존치 쪽 관계)도 다른 트랜잭션이 쥐게 해, 근거를 먼저 읽는 코드라면 읽은 뒤·쓰기 전에 승인이 커밋되게 한다.
    it.each([['나가는', 'out'], ['들어오는', 'in']])(
      '커밋 전인 승인이 %s 관계에 더한 근거를 병합이 잃지 않는다 (WD-1888)', async (_label, direction) => {
        const loser = await cause(LOSER, RACE_OID);
        const keeper = await cause(KEEPER, RACE_OID);
        const neighbor = await cause('ZZTEST_이웃', RACE_OID);
        const ends = (node: string) => (direction === 'out' ? { a: node, b: neighbor } : { a: neighbor, b: node });
        const edge = "MATCH (:Entity {key:$a})-[x:REL {type:'CAUSED_BY'}]->(:Entity {key:$b})";
        const create = "MATCH (a:Entity {key:$a}), (b:Entity {key:$b}) CREATE (a)-[:REL {type:'CAUSED_BY', sourceChunkIds:$ids}]->(b)";
        await run(create, { ...ends(loser), ids: [1] });
        await run(create, { ...ends(keeper), ids: [3] });
        await makeDense(loser, neighbor);

        const keeperSession = getSession();
        const approvalSession = getSession();
        try {
          const keeperHold = keeperSession.beginTransaction();
          await keeperHold.run(`${edge} SET x._hold = true REMOVE x._hold`, ends(keeper));
          const approval = approvalSession.beginTransaction();
          await approval.run(`${edge} SET x.sourceChunkIds = [1, 2]`, ends(loser));
          const merging = Promise.allSettled([merge()]);
          await waitUntilBlocked("currentQuery CONTAINS '_mergeLock' OR currentQuery CONTAINS 'UNWIND $rels'");
          await approval.commit();
          await keeperHold.commit();

          expect((await merging)[0].status).toBe('fulfilled');
        } finally {
          await approvalSession.close();
          await keeperSession.close();
        }
        const moved = await run(`${edge} RETURN x.sourceChunkIds AS ids`, ends(keeper));
        expect(moved.records).toHaveLength(1);
        expect(moved.records[0].get('ids').map(Number).sort()).toEqual([1, 2, 3]);
      },
    );

    it('관계 락을 기다리는 사이 그 관계가 지워지면 옮기지 않고 병합은 성공한다 (WD-1888)', async () => {
      const loser = await cause(LOSER, RACE_OID);
      const keeper = await cause(KEEPER, RACE_OID);
      const neighbor = await cause('ZZTEST_이웃', RACE_OID);
      await run("MATCH (a:Entity {key:$a}), (b:Entity {key:$b}) CREATE (a)-[:REL {type:'CAUSED_BY'}]->(b)", { a: loser, b: neighbor });
      // 병합이 노드 락을 쥔 채로도 그 관계를 지울 수 있어야 한다.
      await makeDense(loser, neighbor);
      const edge = "MATCH (:Entity {key:$a})-[x:REL {type:'CAUSED_BY'}]->(:Entity {key:$b})";

      const [result] = await whileHeld(
        `${edge} SET x._cleanupLock = true`, { a: loser, b: neighbor }, () => [merge()],
        { blocked: "currentQuery CONTAINS '_mergeLock'", then: `${edge} DELETE x` },
      );

      expect(result.status).toBe('fulfilled');
      expect(await nodeExists(loser)).toBe(false);
      expect(await edgeCount(keeper, neighbor)).toBe(0);
      const untyped = await run('MATCH (:Entity {key:$k})-[x:REL]-() WHERE x.type IS NULL RETURN count(x) AS c', { k: keeper });
      expect(untyped.records[0].get('c').toNumber()).toBe(0);
    });

    // 판정이 락을 잡기 전 값을 읽으면, 읽은 뒤 커밋된 다른 검수자의 정정을 옛 항목이 말없이 덮는다.
    it('옛 항목을 승인하는 사이 존치 노드의 같은 속성이 정정되면 덮어쓰지 않고 거절한다 (WD-1913)', async () => {
      const loser = await cause(LOSER, RACE_OID);
      const keeper = await cause(KEEPER, RACE_OID);
      await merge();

      const [result] = await whileHeld(
        "MATCH (n:Entity {key:$key}) SET n.설명 = '먼저 고친 값', n.correctedProperties = ['설명']", { key: keeper },
        () => [setEntityProperty(RACE_OID, loser, '설명', 'text', '옛 항목의 값')],
      );

      expect((result as PromiseRejectedResult).reason).toBeInstanceOf(PropertyAlreadyCorrectedError);
      const props = await nodeProps(keeper);
      expect(props.설명).toBe('먼저 고친 값');
      expect(props).not.toHaveProperty('_mergeLock');
    });

    it('정정이 기다리던 노드를 병합이 지우면 실패로 알린다', async () => {
      const loser = await cause(LOSER, RACE_OID);

      const [result] = await whileHeld('MATCH (n:Entity {key:$key}) DETACH DELETE n', { key: loser }, () => [
        setEntityProperty(RACE_OID, loser, '설명', 'text', '고친 값'),
      ]);

      expect((result as PromiseRejectedResult).reason).toBeInstanceOf(GraphTargetMissingError);
    });

    // 살아 있는 행의 L 이 사라진 행의 K 로 합쳐지면, K 와 K 의 간선은 이 데이터셋 출처만 있어도 살아 있는 것이다.
    // 전에도 합친 적이 있으면 다시 합쳐도 별칭은 그대로라, 별칭이 아니라 병합마다 바뀌는 표시로 알아봐야 한다.
    it.each([
      ['처음', false],
      ['다시', true],
    ])('findStale 뒤에 살아 있는 노드가 후보로 %s 병합되면 그 노드·간선을 지우지 않는다', async (_label, mergedBefore) => {
      const loser = { key: entityKey(causeId, LOSER), type: 'Cause', name: LOSER };
      const keeper = { key: entityKey(causeId, KEEPER), type: 'Cause', name: KEEPER };
      const incident = {
        key: entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), 'ZZTEST_사건'), type: 'Incident', name: 'ZZTEST_사건',
      };
      const causedBy = (objectKey: string) => ({ subjectKey: incident.key, type: 'CAUSED_BY', objectKey });
      await loadTableGraph(
        { entities: [incident, loser, keeper], relations: [causedBy(loser.key), causedBy(keeper.key)] }, DATASET, 1, RACE_OID,
      );
      await setEntityProperty(RACE_OID, keeper.key, '설명', 'text', '고친 값');
      if (mergedBefore) {
        await merge();
        await loadTableGraph({ entities: [incident, loser], relations: [causedBy(loser.key)] }, DATASET, 1, RACE_OID);
      }
      // 사건과 L 의 행은 살아 있고 K 의 행만 사라졌다.
      const stale = await findStale(RACE_OID, DATASET, {
        nodeKeys: new Set([incident.key, loser.key]),
        edgeIds: new Set([`${incident.key}|CAUSED_BY|${loser.key}`]),
      });

      await merge();
      const counts = await removeStale(RACE_OID, DATASET, stale);

      // 존치 노드와 그 간선을 건너뛰고 그 수를 알린다.
      expect(counts).toEqual({
        nodesDeleted: 0, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0, mergeSkipped: 2,
      });
      const props = await nodeProps(keeper.key);
      expect(props.설명).toBe('고친 값');
      expect(props.aliases).toEqual([LOSER]);
      expect(props.sourceDatasetIds).toEqual([DATASET]);
      expect(await edgeCount(incident.key, keeper.key)).toBe(1);
    });
  });

  // WD-1832 — 「청크 출처 속성이 있다」가 곧 승인·문서 출처다. 병합이 표 전용 항목에 빈 목록을 만들면 영영 정리되지 않는다.
  describe('청크 출처 속성과 정리', () => {
    const LOSER = 'ZZTEST_누전';
    const KEEPER = 'ZZTEST_분전반 누전'; // 더 긴 이름 = 존치
    const DATASET = 7;
    const loser = { key: entityKey(causeId, LOSER), type: 'Cause', name: LOSER };
    const keeper = { key: entityKey(causeId, KEEPER), type: 'Cause', name: KEEPER };
    const incidentName = 'ZZTEST_사건';
    const incident = {
      key: entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), incidentName), type: 'Incident', name: incidentName,
    };
    const causedBy = (objectKey: string) => ({ subjectKey: incident.key, type: 'CAUSED_BY', objectKey });
    const merge = () => mergeEntities(CORE_ONTOLOGY, OID, 'Cause', LOSER, KEEPER);
    // 표 한 번 적재 — 사건에서 주어진 원인들로 관계를 긋는다.
    const load = (...causes: (typeof loser)[]) => loadTableGraph(
      { entities: [incident, ...causes], relations: causes.map((c) => causedBy(c.key)) }, DATASET, 1, OID,
    );
    // 청크 없이 승인한 것처럼 빈 sourceChunkIds 를 가진 간선으로 만든다(addRelation 이 실제로 남기는 형태).
    const approveEdge = (objectKey: string) => addRelation(CORE_ONTOLOGY, OID, incident.key, 'CAUSED_BY', objectKey, []);

    // 존치 노드와 (재배선된) 간선의 속성.
    async function read(): Promise<{ node: Record<string, unknown>; edge: Record<string, unknown> }> {
      const s = getSession();
      try {
        const r = await s.run(
          'MATCH (:Entity {key:$i})-[x:REL]->(k:Entity {key:$k}) RETURN properties(k) AS node, properties(x) AS edge',
          { i: incident.key, k: keeper.key },
        );
        return { node: r.records[0].get('node'), edge: r.records[0].get('edge') };
      } finally { await s.close(); }
    }

    // 표의 행이 모두 사라진 뒤의 정리. 온톨로지 9 의 시험과 무관한 데이터는 건드리지 않게 ZZTEST_ 것만 남긴다.
    async function cleanup() {
      const found = await findStale(OID, DATASET, { nodeKeys: new Set(), edgeIds: new Set() });
      const mine = (key: string) => key.toLowerCase().includes('zztest_');
      return removeStale(OID, DATASET, {
        nodes: found.nodes.filter((n) => mine(n.key)),
        edges: found.edges.filter((e) => mine(e.subjectKey) && mine(e.objectKey)),
        properties: [],
      });
    }

    it('표 전용 두 노드를 합치면 sourceChunkIds 를 만들지 않아 정리에서 지워진다', async () => {
      await load(loser, keeper);
      // 존치 쪽에 간선이 없던 경우(새 재배선 간선)도 보려면 따로 지운다.
      const s = getSession();
      try { await s.run('MATCH (:Entity {key:$i})-[x:REL]->(:Entity {key:$k}) DELETE x', { i: incident.key, k: keeper.key }); }
      finally { await s.close(); }

      await merge();

      const after = await read();
      expect(after.node).not.toHaveProperty('sourceChunkIds');
      expect(after.edge).not.toHaveProperty('sourceChunkIds');
      expect(await cleanup()).toEqual({ nodesDeleted: 2, nodesDetached: 0, nodesKept: 0, edgesDeleted: 1, edgesDetached: 0 });
      expect(await nodeExists(keeper.key)).toBe(false);
    });

    it('존치 쪽에 이미 있던 간선과 합쳐도 sourceChunkIds 를 만들지 않는다', async () => {
      await load(loser, keeper);

      await merge();

      expect((await read()).edge).not.toHaveProperty('sourceChunkIds');
    });

    it.each([
      ['지워지는 쪽', LOSER],
      ['존치 쪽', KEEPER],
    ])('%s이 청크 없이 승인됐으면 병합 뒤에도 속성이 남아 지워지지 않는다', async (_label, approved) => {
      await load(loser, keeper);
      await addEntity(CORE_ONTOLOGY, OID, { entityType: 'Cause', name: approved, sourceChunkIds: [], datasetId: 1, relations: [] });
      await approveEdge(entityKey(causeId, approved));

      await merge();

      const after = await read();
      expect(after.node.sourceChunkIds).toEqual([]);
      expect(after.edge.sourceChunkIds).toEqual([]);
      // 사건 노드는 승인된 간선이 남아 있어 그대로 둔다.
      expect(await cleanup()).toEqual({ nodesDeleted: 0, nodesDetached: 1, nodesKept: 1, edgesDeleted: 0, edgesDetached: 1 });
      expect(await nodeExists(keeper.key)).toBe(true);
      expect(await edgeCount(incident.key, keeper.key)).toBe(1);
    });
  });

  // WD-1864 — 병합은 속성 출처도 값에 맞게 합쳐야 한다. 값을 말한 출처가 빠지면 다른 문서를 다시 적재할 때 살아 있는 값이 지워진다.
  describe('속성 출처 합치기', () => {
    const PROV_OID = 1864 as VerifiedOntologyId;
    const LOSER = 'ZZTEST_1864_누전';
    const KEEPER = 'ZZTEST_1864_분전반 누전'; // 더 긴 이름 = 존치
    const loserKey = entityKey(causeId, LOSER);
    const keeperKey = entityKey(causeId, KEEPER);
    // 표 한 번 적재 — 원인 노드 하나에 피해액을 넣는다.
    const load = (name: string, damage: number, datasetId: number) => loadTableGraph(
      { entities: [{ key: entityKey(causeId, name), type: 'Cause', name, properties: { 피해액: damage } }], relations: [] },
      datasetId, 1, PROV_OID,
    );
    const merge = () => mergeEntities(CORE_ONTOLOGY, PROV_OID, 'Cause', LOSER, KEEPER);

    it('두 데이터셋이 같은 피해액을 넣은 두 노드를 합치면 존치 노드에 두 항목이 있다', async () => {
      await load(LOSER, 3500, 186411);
      await load(KEEPER, 3500, 186412);

      await merge();

      expect(await nodeExists(loserKey)).toBe(false);
      expect([...(await nodeProps(keeperKey)).propertySources as string[]].sort())
        .toEqual(['t:186411::피해액', 't:186412::피해액']);
    });

    it('옮겨진 정정값에 기록이 없으면 존치 노드의 옛 값 항목과 함께 속성이 없어진다', async () => {
      await load(LOSER, 100, 186411);
      await load(KEEPER, 3500, 186412);
      // 값이 바뀌는 정정은 그 속성의 항목을 모두 뺀다.
      await setEntityProperty(PROV_OID, loserKey, '피해액', 'number', '200');

      await merge();

      const props = await nodeProps(keeperKey);
      expect(props.피해액).toBe(200);
      expect(props).not.toHaveProperty('propertySources');
    });
  });
});
