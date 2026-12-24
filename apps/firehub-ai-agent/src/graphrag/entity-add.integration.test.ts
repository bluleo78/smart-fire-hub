// entity-add.integration.test.ts — 실 Neo4j 통합 테스트.
// ⚠️ 공유 dev Neo4j(localhost:7687)를 사용한다 — 격리된 테스트 DB가 없다.
// 반드시 이름이 'ZZTEST_'로 시작하는 노드만 생성하고, 정리도 그 접두사로만 한정한다
// (synonym-merge.test.ts류의 `MATCH (n:Entity) DETACH DELETE n` 전체 삭제는 dev 데이터를 날리므로 금지).
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSession, closeDriver } from './neo4j-client.js';
import { CAUSE_PROPERTIES_ONTOLOGY, withCauseProperties } from './__fixtures__/ontology.js';
import { cleanupMarked, edgeCount, makeNode, nodeExists, nodeProps } from './__fixtures__/neo4j.js';
import { addEntity } from './entity-add.js';
import { setEntityProperty } from './property-mutation.js';
import { entityKey } from './resolver.js';
import { CORE_ONTOLOGY, entityTypeId, type Ontology } from './ontology.js';



// from -> to REL 간선의 relationId 값과 저장 타입. 간선이 없으면 undefined.
async function edgeRelationId(from: string, to: string): Promise<{ id: number | null; t: string } | undefined> {
  const s = getSession();
  try {
    const r = await s.run(
      'MATCH (a:Entity {key:$a})-[x:REL]->(b:Entity {key:$b}) RETURN x.relationId AS id, valueType(x.relationId) AS t',
      { a: from, b: to },
    );
    if (r.records.length === 0) return undefined;
    const id = r.records[0].get('id');
    return { id: id === null ? null : id.toNumber(), t: r.records[0].get('t') };
  } finally { await s.close(); }
}

describe('addEntity (실 Neo4j)', () => {
  // ZZTEST_ 접두사 노드만 정리 — blanket delete 금지(공유 dev DB 보호).
  afterEach(async () => {
    await cleanupMarked();
    await closeDriver();
  });

  const typeId = entityTypeId(CORE_ONTOLOGY, 'Cause');

  it('as-extracted 타입/이름으로 노드를 MERGE한다', async () => {
    await addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, { entityType: 'Cause', name: 'ZZTEST_노후배선', sourceChunkIds: [9], datasetId: 1, relations: [] });
    expect(await nodeExists(entityKey(typeId, 'ZZTEST_노후배선'))).toBe(true);
  });

  // WD-1668: 같은 key(대소문자·공백만 다른 표기)가 다시 들어와도 처음 이름을 지키고 다른 표기만 aliases 에 남긴다.
  async function readNode(name: string): Promise<{ count: number; name?: string; aliases?: string[] }> {
    const s = getSession();
    try {
      const r = await s.run('MATCH (n:Entity {key:$key}) RETURN n.name AS name, n.aliases AS aliases', { key: entityKey(typeId, name) });
      if (r.records.length === 0) return { count: 0 };
      return { count: r.records.length, name: r.records[0].get('name'), aliases: r.records[0].get('aliases') ?? undefined };
    } finally { await s.close(); }
  }
  const add = async (name: string, properties?: Record<string, number | string>, ontology = CORE_ONTOLOGY) => {
    const { mergedIntoName } = await addEntity(ontology, 9 as VerifiedOntologyId, { entityType: 'Cause', name, properties, sourceChunkIds: [1], datasetId: 1, relations: [] });
    return { mergedIntoName };
  };

  it('처음 이름을 지키고 다른 표기를 aliases 에 남긴다 (WD-1668)', async () => {
    expect(await add('ZZTEST_동시적재A')).toEqual({ mergedIntoName: null });
    expect(await add('ZZTEST_동시적재a')).toEqual({ mergedIntoName: 'ZZTEST_동시적재A' });
    const node = await readNode('ZZTEST_동시적재A');
    expect(node.count).toBe(1);
    expect(node.name).toBe('ZZTEST_동시적재A');
    expect(node.aliases).toEqual(['ZZTEST_동시적재a']);
  });

  it('같은 표기·공백만 다른 표기는 aliases 에 한 번만 (WD-1668)', async () => {
    await add('ZZTEST_동시적재A');
    await add('ZZTEST_동시적재a');
    await add('ZZTEST_동시적재a');
    await add('  ZZTEST_동시적재a  ');
    expect((await readNode('ZZTEST_동시적재A')).aliases).toEqual(['ZZTEST_동시적재a']);
    expect(await add('ZZTEST_동시적재A')).toEqual({ mergedIntoName: null });
    const node = await readNode('ZZTEST_동시적재A');
    expect(node.name).toBe('ZZTEST_동시적재A');
    expect(node.aliases).toEqual(['ZZTEST_동시적재a']);
  });

  it('사용자 속성 aliases 는 노드 aliases 를 덮지 않는다 (WD-1668)', async () => {
    await add('ZZTEST_동시적재A');
    // 정의에 없는 속성은 어차피 버려지므로(WD-1922), 예약키 방어를 보려면 타입이 aliases 를 정의해야 한다.
    const aliasesDefined = withCauseProperties([{ name: 'aliases', description: '', dataType: 'text' }]);
    await add('ZZTEST_동시적재a', { aliases: 'X' }, aliasesDefined);
    expect((await readNode('ZZTEST_동시적재A')).aliases).toEqual(['ZZTEST_동시적재a']);
  });
  // CORE_ONTOLOGY 의 정의된 트리플은 Incident -CAUSED_BY-> Cause 다(Cause -> Cause 는 정의 없음 — 아래 건너뜀 테스트).
  const incidentTypeId = entityTypeId(CORE_ONTOLOGY, 'Incident');

  it('끝점이 존재하는 관계만 MERGE하고, 부재 끝점 관계는 스킵한다', async () => {
    // 상대 끝점(과부하)을 먼저 만들어 둔다.
    await addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, { entityType: 'Cause', name: 'ZZTEST_과부하', sourceChunkIds: [1], datasetId: 1, relations: [] });
    const otherKey = entityKey(typeId, 'ZZTEST_과부하');
    const missingKey = entityKey(typeId, 'ZZTEST_존재하지않음');
    const result = await addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, {
      entityType: 'Incident', name: 'ZZTEST_사건', sourceChunkIds: [9], datasetId: 1,
      relations: [
        { relType: 'CAUSED_BY', direction: 'out', otherKey },      // 끝점 존재 → 생성
        { relType: 'CAUSED_BY', direction: 'out', otherKey: missingKey }, // 끝점 부재 → 스킵(정의는 있으니 건너뜀 카운트 아님)
      ],
    });
    const selfKey = entityKey(incidentTypeId, 'ZZTEST_사건');
    expect(await edgeCount(selfKey, otherKey)).toBe(1);
    expect(await edgeCount(selfKey, missingKey)).toBe(0);
    expect(result.skippedRelations).toBe(0);
  });

  // WD-1672 — 정의된 관계는 간선에 relationId 를 INTEGER 로 박는다(완료 기준 8의 승인 경로).
  it('정의된 관계는 간선에 relationId 를 INTEGER 로 쓴다(out/in 모두)', async () => {
    await addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, { entityType: 'Cause', name: 'ZZTEST_과부하', sourceChunkIds: [1], datasetId: 1, relations: [] });
    const causeKey = entityKey(typeId, 'ZZTEST_과부하');
    // out: 사건 -CAUSED_BY-> 원인(id 2)
    await addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, {
      entityType: 'Incident', name: 'ZZTEST_사건', sourceChunkIds: [9], datasetId: 1,
      relations: [{ relType: 'CAUSED_BY', direction: 'out', otherKey: causeKey }],
    });
    const incidentKey = entityKey(incidentTypeId, 'ZZTEST_사건');
    expect(await edgeRelationId(incidentKey, causeKey)).toEqual({ id: 2, t: expect.stringMatching(/^INTEGER/) });
    // in: 원인 쪽에서 승인 — 같은 간선을 목적어 입장에서 연결해도 같은 정의(id 2)
    await addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, {
      entityType: 'Cause', name: 'ZZTEST_과부하', sourceChunkIds: [9], datasetId: 1,
      relations: [{ relType: 'CAUSED_BY', direction: 'in', otherKey: incidentKey }],
    });
    expect(await edgeCount(incidentKey, causeKey)).toBe(1);
    expect(await edgeRelationId(incidentKey, causeKey)).toEqual({ id: 2, t: expect.stringMatching(/^INTEGER/) });
  });

  // 완료 기준 7 — 보류 시점엔 있던 관계 정의가 승인 시점엔 지워졌다: 엔티티는 적재, 그 관계 간선만 없고 건수로 알린다.
  it('관계 정의가 지워진 온톨로지로 승인하면 엔티티는 적재하고 그 관계만 건너뛴다', async () => {
    await addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, { entityType: 'Cause', name: 'ZZTEST_과부하', sourceChunkIds: [1], datasetId: 1, relations: [] });
    const causeKey = entityKey(typeId, 'ZZTEST_과부하');
    const withoutRelation: Ontology = {
      ...CORE_ONTOLOGY, relations: CORE_ONTOLOGY.relations.filter((r) => r.relation !== 'CAUSED_BY'),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await addEntity(withoutRelation, 9 as VerifiedOntologyId, {
      entityType: 'Incident', name: 'ZZTEST_사건', sourceChunkIds: [9], datasetId: 1,
      relations: [{ relType: 'CAUSED_BY', direction: 'out', otherKey: causeKey }],
    });
    const incidentKey = entityKey(incidentTypeId, 'ZZTEST_사건');
    expect(await nodeExists(incidentKey)).toBe(true);
    expect(await edgeCount(incidentKey, causeKey)).toBe(0);
    expect(result.skippedRelations).toBe(1);
    // 어떤 관계가 왜 빠졌는지 로그로 남는다 — 건수만으론 추적할 수 없다.
    expect(warn).toHaveBeenCalledTimes(1);
    const msg = String(warn.mock.calls[0][0]);
    expect(msg).toContain(incidentKey);
    expect(msg).toContain('CAUSED_BY');
    expect(msg).toContain('out');
    expect(msg).toContain(causeKey);
    expect(msg).toContain('관계 정의 없음');
    warn.mockRestore();
  });

  // Review Focus 5 — 상대 key 의 타입 id 가 온톨로지에 없거나(타입 삭제) 옛 형식 key 면 정의를 세울 수 없어 건너뛴다.
  it('상대 key 의 타입 id 가 온톨로지에 없거나 옛 형식이면 그 관계만 건너뛴다', async () => {
    const orphanKey = entityKey(99999, 'ZZTEST_사라진타입'); // 온톨로지에 없는 타입 id
    const legacyKey = 'Cause:zztest_옛형식';               // 접두가 정수가 아닌 옛 형식
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, {
      entityType: 'Incident', name: 'ZZTEST_사건', sourceChunkIds: [9], datasetId: 1,
      relations: [
        { relType: 'CAUSED_BY', direction: 'out', otherKey: orphanKey },
        { relType: 'CAUSED_BY', direction: 'out', otherKey: legacyKey },
      ],
    });
    expect(await nodeExists(entityKey(incidentTypeId, 'ZZTEST_사건'))).toBe(true);
    expect(result.skippedRelations).toBe(2);
    // 사유가 구분돼 남는다: 타입 id 가 온톨로지에 없음 / key 형식을 읽을 수 없음.
    const msgs = warn.mock.calls.map((c) => String(c[0]));
    expect(msgs).toHaveLength(2);
    expect(msgs.find((m) => m.includes(orphanKey))).toContain('상대 타입이 온톨로지에 없음');
    expect(msgs.find((m) => m.includes(legacyKey))).toContain('상대 key 형식을 읽을 수 없음');
    warn.mockRestore();
  });

  it('ontologyId를 노드에 INTEGER로 스탬프한다(#678)', async () => {
    await addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, { entityType: 'Cause', name: 'ZZTEST_ontologyId스탬프', sourceChunkIds: [1], datasetId: 1, relations: [] });
    const s = getSession();
    try {
      const r = await s.run('MATCH (n:Entity {key:$key}) RETURN n.ontologyId AS id, valueType(n.ontologyId) AS t',
        { key: entityKey(typeId, 'ZZTEST_ontologyId스탬프') });
      expect(r.records[0].get('id').toNumber()).toBe(9);
      expect(r.records[0].get('t')).toMatch(/^INTEGER/);
    } finally { await s.close(); }
  });

  // 크로스 온톨로지 격리 — 보류 관계의 상대 끝점(otherKey)은 호출자가 준 문자열이라, 스코프가 없으면
  // 남의 온톨로지 노드로 엣지를 그어 두 그래프를 이어붙일 수 있었다(읽기측 양끝점 술어를 통과하지
  // 못해 조용히 사라지는 엣지가 된다).
  it('상대 끝점이 다른 온톨로지면 관계를 MERGE하지 않는다', async () => {
    // 남의 온톨로지(900023) 소속 상대 끝점을 실 적재 경로로 심는다.
    await addEntity(CORE_ONTOLOGY, 900023 as VerifiedOntologyId, { entityType: 'Cause', name: 'ZZTEST_남의과부하', sourceChunkIds: [1], datasetId: 1, relations: [] });
    const foreignKey = entityKey(typeId, 'ZZTEST_남의과부하');
    await addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, {
      entityType: 'Incident', name: 'ZZTEST_사건', sourceChunkIds: [9], datasetId: 1,
      relations: [{ relType: 'CAUSED_BY', direction: 'out', otherKey: foreignKey }],
    });
    expect(await edgeCount(entityKey(incidentTypeId, 'ZZTEST_사건'), foreignKey)).toBe(0);
    // 같은 스코프로 부르면 생성된다 — 술어가 스코프를 가르는 것이지 무조건 막는 게 아니다.
    await addEntity(CORE_ONTOLOGY, 900023 as VerifiedOntologyId, {
      entityType: 'Incident', name: 'ZZTEST_남의사건', sourceChunkIds: [9], datasetId: 1,
      relations: [{ relType: 'CAUSED_BY', direction: 'out', otherKey: foreignKey }],
    });
    expect(await edgeCount(entityKey(incidentTypeId, 'ZZTEST_남의사건'), foreignKey)).toBe(1);
  });
  // WD-1668: 앞뒤 공백이 붙은 이름은 정리해 저장하고, 공백만 다른 다음 입력은 합쳐진 것으로 보지 않는다.
  it('앞뒤 공백이 붙은 이름은 정리해 저장하고 공백만 다른 표기는 합쳐진 것으로 보지 않는다 (WD-1668)', async () => {
    expect(await add('ZZTEST_공백 ')).toEqual({ mergedIntoName: null });
    expect(await add('ZZTEST_공백')).toEqual({ mergedIntoName: null });
    const node = await readNode('ZZTEST_공백');
    expect(node.count).toBe(1);
    expect(node.name).toBe('ZZTEST_공백');
    expect(node.aliases).toBeUndefined();
  });

  // WD-1832: 승인한 값으로 덮인 속성은 더는 정정값이 아니다 — 표시가 남으면 표를 다시 투영해도 바뀌지 않는다.
  it('승인이 다른 값으로 덮은 속성은 정정 표시에서 빠지고, 비면 속성을 없앤다 (WD-1832)', async () => {
    const key = entityKey(typeId, 'ZZTEST_정정');
    const readCorrected = async () => {
      const s = getSession();
      try {
        return (await s.run('MATCH (n:Entity {key:$key}) RETURN n.correctedProperties AS c', { key })).records[0].get('c');
      } finally { await s.close(); }
    };
    await add('ZZTEST_정정');
    await setEntityProperty(9 as VerifiedOntologyId, key, '설명', 'text', '고친 값');
    await setEntityProperty(9 as VerifiedOntologyId, key, '위치', 'text', '2층');

    // 승인 적재는 타입 정의에 있는 속성만 쓰므로(WD-1922) 두 속성을 정의한 온톨로지로 승인한다.
    const defined = withCauseProperties([
      { name: '설명', description: '', dataType: 'text' },
      { name: '위치', description: '', dataType: 'text' },
    ]);
    await add('ZZTEST_정정', { 설명: '승인한 값' }, defined);
    expect(await readCorrected()).toEqual(['위치']);
    await add('ZZTEST_정정', { 위치: '3층' }, defined);
    expect(await readCorrected()).toBeNull();
  });

  // 옛 데이터: aliases 가 문자열인 노드에도 에러 없이 새 표기를 리스트로 남긴다.
  it('리스트가 아닌 옛 aliases 속성이 있어도 에러 없이 새 표기를 리스트로 남긴다 (WD-1668)', async () => {
    await add('ZZTEST_옛속성B');
    const s = getSession();
    try { await s.run("MATCH (n:Entity {key:$key}) SET n.aliases = 'x'", { key: entityKey(typeId, 'ZZTEST_옛속성B') }); }
    finally { await s.close(); }
    expect(await add('ZZTEST_옛속성b')).toEqual({ mergedIntoName: 'ZZTEST_옛속성B' });
    const node = await readNode('ZZTEST_옛속성B');
    expect(node.aliases).toEqual(['ZZTEST_옛속성b']);
  });

  // WD-1909: 검수에서 합쳐 없앤 이름을 승인해도 없앤 노드를 되살리지 않는다.
  describe('합친 이름의 승인 (WD-1909)', () => {
    const OID = 9 as VerifiedOntologyId;
    const OLD = 'ZZTEST_누전';
    const KEPT = 'ZZTEST_분전반 누전';
    const oldKey = entityKey(typeId, OLD);
    const keptKey = entityKey(typeId, KEPT);

    // 존치 노드를 심는다 — 병합이 남기는 모양(aliases 에 없앤 이름) 그대로.
    async function keeper(): Promise<void> {
      await makeNode(keptKey, KEPT, 'Cause', OID);
      const s = getSession();
      try { await s.run('MATCH (n:Entity {key:$key}) SET n.aliases = [$alias]', { key: keptKey, alias: OLD }); }
      finally { await s.close(); }
    }

    it('없앤 이름을 승인하면 새 노드 없이 속성·sourceChunkIds 가 존치 노드에 붙고 존치 이름을 알린다', async () => {
      await keeper();

      const result = await addEntity(CAUSE_PROPERTIES_ONTOLOGY, OID, {
        entityType: 'Cause', name: OLD, properties: { 설명: '승인한 값' }, sourceChunkIds: [7], datasetId: 1, relations: [],
      });

      expect(result).toEqual({ mergedIntoName: KEPT, skippedRelations: 0 });
      expect(await nodeExists(oldKey)).toBe(false);
      const props = await nodeProps(keptKey);
      expect(props.name).toBe(KEPT);
      expect(props.설명).toBe('승인한 값');
      expect(props.sourceChunkIds).toHaveLength(1);
      // 값의 출처도 존치 노드에 남는다(WD-1864).
      expect(props.propertySources).toEqual(['c:1:7:설명']);
      expect(props.aliases).toEqual([OLD]);
    });

    it('관계의 상대 key 가 없앤 key 면 존치 노드에 간선을 잇는다', async () => {
      await keeper();
      const incidentKey = entityKey(incidentTypeId, 'ZZTEST_사건');

      const result = await addEntity(CORE_ONTOLOGY, OID, {
        entityType: 'Incident', name: 'ZZTEST_사건', sourceChunkIds: [9], datasetId: 1,
        relations: [{ relType: 'CAUSED_BY', direction: 'out', otherKey: oldKey }],
      });

      expect(result.skippedRelations).toBe(0);
      expect(await nodeExists(oldKey)).toBe(false);
      expect(await edgeCount(incidentKey, keptKey)).toBe(1);
    });

    // Cause -> Cause 는 정의가 없으므로, 자기 참조를 먼저 거르지 않으면 건너뜀으로 센다.
    it('돌린 뒤에야 자기 참조가 되는 관계는 만들지 않고 세지 않는다 — 원래 자기 참조는 센다', async () => {
      await keeper();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const became = await addEntity(CORE_ONTOLOGY, OID, {
        entityType: 'Cause', name: OLD, sourceChunkIds: [1], datasetId: 1,
        relations: [{ relType: 'CAUSED_BY', direction: 'out', otherKey: keptKey }],
      });
      expect(became.skippedRelations).toBe(0);
      expect(warn).not.toHaveBeenCalled();
      expect(await edgeCount(keptKey, keptKey)).toBe(0);

      const original = await addEntity(CORE_ONTOLOGY, OID, {
        entityType: 'Cause', name: OLD, sourceChunkIds: [1], datasetId: 1,
        relations: [{ relType: 'CAUSED_BY', direction: 'out', otherKey: oldKey }],
      });
      expect(original.skippedRelations).toBe(1);
      warn.mockRestore();
    });

    it('합친 적 없는 이름은 새 노드를 만든다', async () => {
      await keeper();

      await addEntity(CORE_ONTOLOGY, OID, { entityType: 'Cause', name: 'ZZTEST_합선', sourceChunkIds: [1], datasetId: 1, relations: [] });

      expect(await nodeExists(entityKey(typeId, 'ZZTEST_합선'))).toBe(true);
    });
  });
});
