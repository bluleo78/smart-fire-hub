// 출처가 없어진 옛 속성값 지우기를 실 Neo4j 로 검증한다 (WD-1864). 되돌릴 수 없는 삭제라 「남아야 할 값이 남는가」를 함께 본다.
// 공유 dev/test Neo4j 보호: ZZTEST_ 접두 노드만 생성·정리하고, 이 이슈만 쓰는 ontologyId·datasetId(1864, 186431~)를 쓴다.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import neo4j from 'neo4j-driver';
import { CAUSE_PROPERTIES_ONTOLOGY } from './__fixtures__/ontology.js';
import { cleanupMarked, edgeCount, nodeExists, nodeProps, setAliases, waitUntilBlocked } from './__fixtures__/neo4j.js';
import { addEntity } from './entity-add.js';
import { ingestDataset, type IngestDeps } from './ingest.js';
import { loadGraph, loadTableGraph } from './loader.js';
import { bootstrapConstraints, closeDriver, getSession } from './neo4j-client.js';
import { CORE_ONTOLOGY, entityTypeId, type ExtractionResult } from './ontology.js';
import { PropertyPruneError, pruneProperties, removeUnreadProperties, removeVanishedProperties, type UnreadProperty } from './property-cleanup.js';
import { setEntityProperty } from './property-mutation.js';
import { entityKey, ResolvedGraph } from './resolver.js';
import { mergeEntities } from './synonym-merge.js';
import { VerifiedOntologyId } from './verified-ontology-id.js';

const OID = 1864 as VerifiedOntologyId;
const OTHER_OID = 1865 as VerifiedOntologyId;
const DS = 186431;
const OTHER_DS = 186432;

const keyOf = (name: string) => entityKey(entityTypeId(CORE_ONTOLOGY, 'Cause'), name);
const NAME = 'ZZTEST_정리원인';
const KEY = keyOf(NAME);
const NAME2 = 'ZZTEST_정리원인둘';
const KEY2 = keyOf(NAME2);

type Props = Record<string, number | string>;
const graph = (properties: Props, name = NAME): ResolvedGraph => ({
  entities: [{ key: keyOf(name), type: 'Cause', name, properties }],
  relations: [],
});
const loadDoc = (chunkId: number, properties: Props, opts: { datasetId?: number; name?: string; oid?: VerifiedOntologyId } = {}) =>
  loadGraph(graph(properties, opts.name), { datasetId: opts.datasetId ?? DS, chunkId, datasetChunkIds: [1, 2, 3] }, 1, opts.oid ?? OID);

const unread = (propertyName: string, chunkId = 1, dataType: UnreadProperty['dataType'] = 'date', entityKeyValue = KEY) =>
  ({ entityKey: entityKeyValue, propertyName, chunkId, dataType });

const sources = async (key = KEY): Promise<string[]> => [...((await nodeProps(key)).propertySources as string[] ?? [])].sort();

async function run(cypher: string, params: Record<string, unknown> = {}): Promise<void> {
  const s = getSession();
  try { await s.run(cypher, params); } finally { await s.close(); }
}
// 출처를 남기기 전에 적재된 노드를 흉내 낸다(값은 있고 propertySources 는 없음).
const seed = (props: Record<string, unknown>) =>
  run('MERGE (n:Entity {key: $key}) SET n.name = $name, n.type = "Cause", n.ontologyId = $oid SET n += $props',
    { key: KEY, name: NAME, oid: neo4j.int(OID), props });

beforeAll(async () => { await bootstrapConstraints(); });
beforeEach(async () => { await cleanupMarked(); });
afterAll(async () => { await cleanupMarked(); await closeDriver(); });

describe('읽지 못한 값 지우기 (WD-1864)', () => {
  it('그 묶음만 말한 값은 항목과 함께 지우고, 다른 속성·노드·관계는 남긴다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05', 설명: '가' });
    await loadDoc(1, { 설명: '나' }, { name: NAME2 });
    await run('MATCH (a:Entity {key: $a}), (b:Entity {key: $b}) CREATE (a)-[:REL {type: "관련"}]->(b)', { a: KEY, b: KEY2 });

    expect(await removeUnreadProperties(OID, DS, [unread('발생일')])).toBe(1);

    const props = await nodeProps(KEY);
    expect(props).not.toHaveProperty('발생일');
    expect(props.설명).toBe('가');
    expect(props.sourceChunkIds).toEqual([1]);
    expect(await sources()).toEqual(['c:186431:1:설명']);
    expect(await edgeCount(KEY, KEY2)).toBe(1);
  });

  it('다른 묶음이 같은 값을 말했으면 남기고 그 묶음 항목만 뺀다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05' });
    await loadDoc(2, { 발생일: '2024-01-05' });
    expect(await removeUnreadProperties(OID, DS, [unread('발생일')])).toBe(0);
    expect((await nodeProps(KEY)).발생일).toBe('2024-01-05');
    expect(await sources()).toEqual(['c:186431:2:발생일']);
  });

  it('표·다른 데이터셋이 말한 값은 남긴다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05', 신고일: '2024-01-06' });
    await loadTableGraph(graph({ 발생일: '2024-01-05' }), DS, 1, OID);
    await loadDoc(1, { 신고일: '2024-01-06' }, { datasetId: OTHER_DS });
    expect(await removeUnreadProperties(OID, DS, [unread('발생일'), unread('신고일')])).toBe(0);
    expect(await nodeProps(KEY)).toMatchObject({ 발생일: '2024-01-05', 신고일: '2024-01-06' });
    expect(await sources()).toEqual(['c:186432:1:신고일', 't:186431::발생일']);
  });

  it('정정한 값과 알 수 없음이 있는 값은 남긴다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05', 신고일: '2024-01-06' });
    await setEntityProperty(OID, KEY, '발생일', 'date', '2024-01-05');
    await run('MATCH (n:Entity {key: $key}) SET n.propertySources = n.propertySources + "u:::신고일"', { key: KEY });
    expect(await removeUnreadProperties(OID, DS, [unread('발생일'), unread('신고일')])).toBe(0);
    expect(await nodeProps(KEY)).toMatchObject({ 발생일: '2024-01-05', 신고일: '2024-01-06' });
    expect(await sources()).toEqual(['u:::신고일']);
  });

  it('마지막 항목을 빼면 propertySources 도 없앤다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05' });
    await removeUnreadProperties(OID, DS, [unread('발생일')]);
    expect(await nodeProps(KEY)).not.toHaveProperty('propertySources');
  });

  it('속성명에 : 가 있어도 다른 속성의 항목과 값은 남긴다', async () => {
    await loadDoc(1, { '비고:기타': '가', 기타: '나' });
    expect(await removeUnreadProperties(OID, DS, [unread('비고:기타', 1, 'text')])).toBe(1);
    const props = await nodeProps(KEY);
    expect(props).not.toHaveProperty(['비고:기타']);
    expect(props.기타).toBe('나');
    expect(await sources()).toEqual(['c:186431:1:기타']);
  });

  it('다른 온톨로지의 노드는 건드리지 않는다', async () => {
    await loadDoc(1, { 발생일: '2024-13-45' }, { oid: OTHER_OID });
    expect(await removeUnreadProperties(OID, DS, [unread('발생일')])).toBe(0);
    expect((await nodeProps(KEY)).발생일).toBe('2024-13-45');
    expect(await sources()).toEqual(['c:186431:1:발생일']);
  });

  it('기록 없는 없는 날짜는 date 속성이면 지운다', async () => {
    await seed({ 발생일: '2024-13-45', 설명: '가', sourceChunkIds: [1] });
    expect(await removeUnreadProperties(OID, DS, [unread('발생일')])).toBe(1);
    const props = await nodeProps(KEY);
    expect(props).not.toHaveProperty('발생일');
    expect(props.설명).toBe('가');
  });

  it.each<[string, Record<string, unknown>, UnreadProperty['dataType']]>([
    ['표 출처가 있는 노드', { 발생일: '2024-13-45', sourceDatasetIds: [DS] }, 'date'],
    ['있는 날짜', { 발생일: '2024-01-05' }, 'date'],
    ['text 속성', { 발생일: '2024-13-45' }, 'text'],
    ['정정한 속성', { 발생일: '2024-13-45', correctedProperties: ['발생일'] }, 'date'],
    ['알 수 없음 기록이 있는 값', { 발생일: '2024-13-45', propertySources: ['u:::발생일'] }, 'date'],
  ])('기록 없는 값이라도 %s 은 남긴다', async (_label, props, dataType) => {
    await seed(props);
    expect(await removeUnreadProperties(OID, DS, [unread('발생일', 1, dataType)])).toBe(0);
    expect((await nodeProps(KEY)).발생일).toBe(props.발생일);
  });

  it('빈 목록이면 아무것도 하지 않는다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05' });
    expect(await removeUnreadProperties(OID, DS, [])).toBe(0);
    expect(await sources()).toEqual(['c:186431:1:발생일']);
  });
});

describe('문서에서 빠진 값 지우기 (WD-1864)', () => {
  it('이번에 나오지 않은 노드에서도 사라진 묶음의 속성을 지우고, 지금 묶음의 것은 둔다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05' });
    await loadDoc(2, { 설명: '가' });
    await loadDoc(1, { 피해액: 100 }, { name: NAME2 });
    expect(await removeVanishedProperties(OID, DS, [2, 3])).toBe(2);
    expect(await nodeProps(KEY)).not.toHaveProperty('발생일');
    expect((await nodeProps(KEY)).설명).toBe('가');
    expect(await sources()).toEqual(['c:186431:2:설명']);
    expect(await nodeProps(KEY2)).not.toHaveProperty('피해액');
    expect(await nodeExists(KEY2)).toBe(true);
    expect((await nodeProps(KEY2)).sourceDatasetIds).toBeUndefined();
  });

  it('다른 데이터셋·다른 온톨로지의 항목은 건드리지 않는다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05' }, { datasetId: OTHER_DS });
    await loadDoc(1, { 발생일: '2024-01-05' }, { name: NAME2, oid: OTHER_OID });
    expect(await removeVanishedProperties(OID, DS, [])).toBe(0);
    expect(await sources()).toEqual(['c:186432:1:발생일']);
    expect(await sources(KEY2)).toEqual(['c:186431:1:발생일']);
  });

  it('묶음 목록이 비면 이 데이터셋에서만 온 속성을 모두 지운다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05', 설명: '가' });
    await loadDoc(2, { 발생일: '2024-01-05' });
    await loadTableGraph(graph({ 설명: '가' }), DS, 1, OID);
    expect(await removeVanishedProperties(OID, DS, [])).toBe(1);
    expect(await nodeProps(KEY)).not.toHaveProperty('발생일');
    expect((await nodeProps(KEY)).설명).toBe('가');
    expect(await sources()).toEqual(['t:186431::설명']);
  });

  it('정정한 값은 남기고, 승인으로 넣은 값은 지운다', async () => {
    await addEntity(CAUSE_PROPERTIES_ONTOLOGY, OID, {
      entityType: 'Cause', name: NAME, properties: { 피해액: 100, 설명: '가' }, sourceChunkIds: [1], datasetId: DS, relations: [],
    });
    await setEntityProperty(OID, KEY, '설명', 'text', '가');
    expect(await removeVanishedProperties(OID, DS, [2])).toBe(1);
    const props = await nodeProps(KEY);
    expect(props).not.toHaveProperty('피해액');
    expect(props.설명).toBe('가');
    expect(props).not.toHaveProperty('propertySources');
  });

  it('기록 없는 값은 없는 날짜여도 건드리지 않는다', async () => {
    await seed({ 발생일: '2024-13-45', sourceChunkIds: [1] });
    expect(await removeVanishedProperties(OID, DS, [])).toBe(0);
    expect((await nodeProps(KEY)).발생일).toBe('2024-13-45');
  });
});

describe('겹친 쓰기 (WD-1864)', () => {
  // 다른 트랜잭션이 노드를 잡고 write 를 한 채로 정리를 시작해, 정리가 락을 기다리는 것을 확인한 뒤 커밋한다.
  async function whileLocked(write: string, cleanup: () => Promise<number>): Promise<number> {
    const session = getSession();
    try {
      const tx = session.beginTransaction();
      await tx.run(`MATCH (n:Entity {key: $key}) ${write}`, { key: KEY });
      const pending = cleanup();
      await waitUntilBlocked("currentQuery CONTAINS 'UNWIND $keys'");
      await tx.commit();
      return await pending;
    } finally { await session.close(); }
  }

  it.each<[string, () => Promise<number>]>([
    ['읽지 못한 값', () => removeUnreadProperties(OID, DS, [unread('발생일')])],
    ['빠진 값', () => removeVanishedProperties(OID, DS, [])],
  ])('%s 정리는 락을 기다린 뒤 새로 더해진 출처를 보고 값을 남긴다', async (_label, cleanup) => {
    await loadDoc(1, { 발생일: '2024-01-05' });
    const removed = await whileLocked('SET n.propertySources = n.propertySources + "c:186432:1:발생일"', cleanup);
    expect(removed).toBe(0);
    expect((await nodeProps(KEY)).발생일).toBe('2024-01-05');
    expect(await sources()).toEqual(['c:186432:1:발생일']);
  });

  it('기다리는 사이 다른 노드로 합쳐지면 다시 읽어 존치 노드에서 지운다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05' });
    await loadDoc(1, { 발생일: '2024-01-05' }, { name: NAME2 });
    await loadDoc(2, { 설명: '나' }, { name: NAME2 });
    // 병합이 하는 일 중 여기서 보는 것(없앤 이름을 별칭으로 남기고 노드를 지움)을 락을 쥔 트랜잭션에서 한다.
    const merge = `MATCH (k:Entity {key: '${KEY2}'}) SET k.aliases = ['${NAME}'] DETACH DELETE n`;
    expect(await whileLocked(merge, () => removeUnreadProperties(OID, DS, [unread('발생일')]))).toBe(1);
    expect(await nodeProps(KEY2)).not.toHaveProperty('발생일');
    expect(await sources(KEY2)).toEqual(['c:186431:2:설명']);
  });

  it('기다리는 사이 읽은 상대가 이 노드로 합쳐지면 읽은 값을 남긴다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05' });
    await loadDoc(1, { 발생일: '2024-01-05' }, { name: NAME2 });
    const merge = `MATCH (l:Entity {key: '${KEY2}'}) SET n.aliases = ['${NAME2}'] DETACH DELETE l`;
    const item = { ...unread('발생일'), readers: [{ entityKey: KEY2, value: '2024-01-05' }] };
    expect(await whileLocked(merge, () => removeUnreadProperties(OID, DS, [item]))).toBe(0);
    expect((await nodeProps(KEY)).발생일).toBe('2024-01-05');
  });

  it('기다리던 노드가 지워져도 실패하지 않는다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05' });
    expect(await whileLocked('DETACH DELETE n', () => removeVanishedProperties(OID, DS, []))).toBe(0);
    expect(await nodeExists(KEY)).toBe(false);
  });
});

describe('pruneProperties (WD-1864)', () => {
  it('묶음으로 나눠도 모두 지우고, 사용자 속성만 decide 에 넘긴다', async () => {
    await loadDoc(1, { 설명: '가' });
    await loadDoc(1, { 설명: '나' }, { name: NAME2 });
    await loadTableGraph(graph({ 설명: '나' }, NAME2), DS, 1, OID);
    const seen: Record<string, unknown> = {};
    const removed = await pruneProperties(OID, [KEY2, KEY, KEY], (node) => {
      seen[node.key] = { type: node.type, props: node.props, hasTableSource: node.hasTableSource, corrected: node.corrected };
      return { dropSources: () => false, dropProperties: ['설명', 'name', '없는속성'] };
    }, 1);
    expect(removed).toBe(2);
    expect(seen).toEqual({
      [KEY]: { type: 'Cause', props: { 설명: '가' }, hasTableSource: false, corrected: [] },
      [KEY2]: { type: 'Cause', props: { 설명: '나' }, hasTableSource: true, corrected: [] },
    });
    expect(await nodeProps(KEY)).toMatchObject({ name: NAME });
    expect(await nodeProps(KEY)).not.toHaveProperty('설명');
    expect(await nodeProps(KEY)).not.toHaveProperty('propertySources');
    expect(await nodeProps(KEY2)).not.toHaveProperty('propertySources');
  });
});

describe('뒤 묶음에서 실패 (WD-1864)', () => {
  it('앞 묶음에서 이미 지운 수와 원인을 오류에 싣고, 실패한 묶음의 값은 남긴다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05', 설명: '가' });
    await loadDoc(1, { 설명: '나' }, { name: NAME2 });
    const boom = new Error('neo4j down');
    // key 순서(KEY → KEY2)로 한 노드씩 커밋하므로 두 번째 묶음에서 실패한다.
    const err = await pruneProperties(OID, [KEY2, KEY], (node) => {
      if (node.key === KEY2) throw boom;
      return { dropSources: () => false, dropProperties: ['발생일', '설명'] };
    }, 1).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(PropertyPruneError);
    expect(err).toMatchObject({ removed: 2, cause: boom });
    expect(await nodeProps(KEY)).not.toHaveProperty('설명');
    expect((await nodeProps(KEY2)).설명).toBe('나');
  });
});

describe('적재하는 사이 합친 노드 (WD-1864)', () => {
  // 검수에서 두 원인을 합친 상태를 만든다. 이름이 긴 KEY2 가 남고 KEY 는 없어진다.
  const mergeNodes = async () => {
    await mergeEntities(CORE_ONTOLOGY, OID, 'Cause', NAME, NAME2);
    expect(await nodeExists(KEY)).toBe(false);
    expect(await nodeExists(KEY2)).toBe(true);
  };

  it('없앤 key 로 넘어온 읽지 못한 값은 존치 노드에서 지운다', async () => {
    // 두 이름이 같은 묶음에서 같은 날짜로 저장돼 있었다 — 병합은 존치 노드의 값과 두 노드의 출처를 남긴다.
    await loadDoc(1, { 발생일: '2024-01-05' });
    await loadDoc(1, { 발생일: '2024-01-05' }, { name: NAME2 });
    await loadDoc(2, { 설명: '나' }, { name: NAME2 });
    await mergeNodes();
    expect((await nodeProps(KEY2)).발생일).toBe('2024-01-05');

    expect(await removeUnreadProperties(OID, DS, [unread('발생일')])).toBe(1);

    expect(await nodeProps(KEY2)).not.toHaveProperty('발생일');
    expect((await nodeProps(KEY2)).설명).toBe('나');
    expect(await sources(KEY2)).toEqual(['c:186431:2:설명']);
  });

  const readBy2 = (value: string) => ({ ...unread('발생일'), readers: [{ entityKey: KEY2, value }] });

  it('합친 상대를 같은 묶음에서 읽었고 그 값이 존치 노드에 있으면 남긴다', async () => {
    await loadDoc(1, {});
    await loadDoc(1, { 발생일: '2024-01-05' }, { name: NAME2 });
    await mergeNodes();
    expect(await removeUnreadProperties(OID, DS, [readBy2('2024-01-05')])).toBe(0);
    expect((await nodeProps(KEY2)).발생일).toBe('2024-01-05');
    expect(await sources(KEY2)).toEqual(['c:186431:1:발생일']);
  });

  // 병합은 존치 노드의 값을 두고 상대의 값을 버린다 — 읽은 값이 버려졌으면 남은 것은 문서가 더는 말하지 않는 옛 값이다.
  it('합친 상대가 읽은 값이 존치 노드의 값과 다르면 옛 값을 지운다', async () => {
    await loadDoc(1, {});
    await loadDoc(1, { 발생일: '2024-01-05' }, { name: NAME2 });
    await mergeNodes();
    expect(await removeUnreadProperties(OID, DS, [readBy2('2024-02-02')])).toBe(1);
    expect(await nodeProps(KEY2)).not.toHaveProperty('발생일');
  });

  it('합치지 않은 다른 노드가 읽은 것은 지우기를 막지 않는다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05' });
    await loadDoc(1, { 발생일: '2024-01-05' }, { name: NAME2 });
    expect(await removeUnreadProperties(OID, DS, [readBy2('2024-01-05')])).toBe(1);
    expect((await nodeProps(KEY2)).발생일).toBe('2024-01-05');
  });

  it('존치 노드가 읽었어도 되살아난 옛 노드의 옛 값은 지운다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05' });
    await loadDoc(1, { 발생일: '2024-01-05' }, { name: NAME2 });
    await setAliases(KEY2, [NAME]);
    expect(await removeUnreadProperties(OID, DS, [readBy2('2024-01-05')])).toBe(1);
    expect(await nodeProps(KEY)).not.toHaveProperty('발생일');
    expect((await nodeProps(KEY2)).발생일).toBe('2024-01-05');
  });

  it('병합 뒤 되살아난 옛 노드와 존치 노드에서 모두 지운다', async () => {
    await loadDoc(1, { 발생일: '2024-01-05' });
    await loadDoc(1, { 발생일: '2024-01-05' }, { name: NAME2 });
    await setAliases(KEY2, [NAME]);
    expect(await removeUnreadProperties(OID, DS, [unread('발생일')])).toBe(2);
    expect(await nodeProps(KEY)).not.toHaveProperty('발생일');
    expect(await nodeProps(KEY2)).not.toHaveProperty('발생일');
  });
});

describe('정정값 보호 (WD-1864)', () => {
  it('decide 가 정정한 속성을 지우라고 해도 값과 항목을 남긴다', async () => {
    await seed({ 발생일: '2024-01-05', 설명: '가', correctedProperties: ['발생일'], propertySources: ['u:::발생일'] });
    const removed = await pruneProperties(OID, [KEY], () => ({ dropSources: () => false, dropProperties: ['발생일', '설명'] }));
    expect(removed).toBe(1);
    expect((await nodeProps(KEY)).발생일).toBe('2024-01-05');
    expect(await nodeProps(KEY)).not.toHaveProperty('설명');
    expect(await sources()).toEqual(['u:::발생일']);
  });
});

describe('다시 적재 — 문서가 말하는 값은 남는다 (WD-1864)', () => {
  const incidentKey = entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), NAME);
  const silent: ExtractionResult = { entities: [{ type: 'Incident', name: NAME }], relations: [] };
  const said: ExtractionResult = {
    entities: [{ type: 'Incident', name: NAME, properties: { 발생일: '2024-01-05' } }], relations: [],
  };
  const failed: ExtractionResult = {
    ...silent,
    propertyReviewCandidates: [
      { entityType: 'Incident', entityName: NAME, propertyName: '발생일', dataType: 'date', rawText: '작년겨울' },
    ],
  };

  // 묶음 id 별 추출 결과로 실제 그래프에 적재·정리한다. LLM·임베딩·api 만 가짜다.
  const ingest = (chunks: [number, ExtractionResult][]) => {
    const results = new Map(chunks.map(([chunkId, result]) => [String(chunkId), result]));
    const deps: IngestDeps = {
      listChunks: async () => chunks.map(([chunkId]) => ({ chunkId, content: String(chunkId) })),
      extract: async (text) => results.get(text)!,
      load: (g, source, schemaVersion) => loadGraph(g, source, schemaVersion, OID),
      embed: async (texts) => texts.map(() => [1, 0, 0]),
      recordPropertyReview: async () => {},
      cleanupLostEvidence: async () => ({ removed: 0 }),
      propertyCleanup: {
        removeUnread: (items) => removeUnreadProperties(OID, DS, items),
        removeVanished: (ids) => removeVanishedProperties(OID, DS, ids),
      },
    };
    return ingestDataset(deps, DS, CORE_ONTOLOGY, OID);
  };

  it('옛 묶음이 사라져도 새 문서의 뒤 묶음이 말하는 값은 남는다', async () => {
    await ingest([[1, said]]);
    const summary = await ingest([[5, silent], [6, said]]);
    expect(summary.propertyCleanup).toEqual({ removed: 0 });
    expect((await nodeProps(incidentKey)).발생일).toBe('2024-01-05');
    expect(await sources(incidentKey)).toEqual(['c:186431:6:발생일']);
  });

  it('묶음마다 같은 속성의 값이 다르면 나중에 적재한 묶음의 값과 출처만 남는다', async () => {
    const later: ExtractionResult = {
      entities: [{ type: 'Incident', name: NAME, properties: { 발생일: '2024-02-06' } }], relations: [],
    };
    await ingest([[1, said], [2, later]]);
    expect((await nodeProps(incidentKey)).발생일).toBe('2024-02-06');
    expect(await sources(incidentKey)).toEqual(['c:186431:2:발생일']);
  });

  it('묶음 1 은 못 읽고 묶음 2 가 읽은 값은 남는다', async () => {
    await ingest([[1, said]]);
    const summary = await ingest([[1, failed], [2, said]]);
    expect(summary.propertyCleanup).toEqual({ removed: 0 });
    expect((await nodeProps(incidentKey)).발생일).toBe('2024-01-05');
    expect(await sources(incidentKey)).toEqual(['c:186431:2:발생일']);
  });
});
