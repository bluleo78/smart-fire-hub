// synonym-merge.integration.test.ts — 실 Neo4j 통합. VITEST_INTEGRATION=1에서만.
//
// 왜 통합이 필요한가: mergeEntities 의 단위 테스트는 getSession 을 모킹하므로 Cypher 문자열에
// 술어가 들어 있는지까지만 본다. 이 경로는 DETACH DELETE 로 노드를 **지우므로**, 술어가 실제
// 저장 형태(ontologyId 가 INTEGER 로 스탬프됨, #308)와 맞물려 진짜로 거르는지는 실 DB로만 증명된다.
//
// ⚠️ 공유 dev Neo4j 를 쓴다 — 이름이 'ZZTEST_'로 시작하는 노드만 만들고 그 접두사로만 정리한다.
// `MATCH (n:Entity) DETACH DELETE n` 같은 전체 삭제는 dev 그래프를 날리므로 절대 금지.
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { getSession, bootstrapConstraints, closeDriver } from './neo4j-client.js';
import { cleanupMarked, makeNode, nodeExists } from './__fixtures__/neo4j.js';
import { mergeEntities } from './synonym-merge.js';
import { GraphTargetMissingError } from './graph-mutation-guard.js';
import { entityKey } from './resolver.js';
import { pickCanonicalName } from './semantic-resolver.js';
import { CORE_ONTOLOGY, entityTypeId } from './ontology.js';

const OID = 9 as VerifiedOntologyId;
// 남의 온톨로지 역할 — 같은 키 공간을 쓰지만 mergeEntities(…, OID, …) 에는 보이지 않아야 한다.
const OTHER_OID = 900024 as VerifiedOntologyId;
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

  // WD-1668: 지워지는 쪽 표기(이름·aliases)가 keeper aliases 로 남는다. 기준선 테스트가 loser 삭제만 보므로 따로 둔다.
  async function setAliases(key: string, aliases: string[]): Promise<void> {
    const session = getSession();
    try { await session.run('MATCH (n:Entity {key:$key}) SET n.aliases = $aliases', { key, aliases }); }
    finally { await session.close(); }
  }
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
});
