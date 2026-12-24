// 속성값마다 출처를 남기는 쓰기 경로(적재·투영·승인·정정)를 실 Neo4j 로 검증한다 (WD-1864).
// 공유 dev/test Neo4j 보호: ZZTEST_ 접두 노드만 생성·정리하고, 이 이슈만 쓰는 ontologyId·datasetId(1864, 186401~)를 쓴다.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import neo4j from 'neo4j-driver';
import { CAUSE_PROPERTIES_ONTOLOGY } from './__fixtures__/ontology.js';
import { cleanupMarked, nodeProps, waitUntilBlocked } from './__fixtures__/neo4j.js';
import { addEntity } from './entity-add.js';
import { loadGraph, loadTableGraph } from './loader.js';
import { bootstrapConstraints, closeDriver, getSession } from './neo4j-client.js';
import { CORE_ONTOLOGY, entityTypeId } from './ontology.js';
import { setEntityProperty } from './property-mutation.js';
import { entityKey, ResolvedGraph } from './resolver.js';
import { VerifiedOntologyId } from './verified-ontology-id.js';

const OID = 1864 as VerifiedOntologyId;
const DS = 186401;
const OTHER_DS = 186402;
const NAME = 'ZZTEST_출처원인';
const KEY = entityKey(entityTypeId(CORE_ONTOLOGY, 'Cause'), NAME);

type Props = Record<string, number | string>;
const graph = (properties?: Props): ResolvedGraph => ({
  entities: [{ key: KEY, type: 'Cause', name: NAME, ...(properties ? { properties } : {}) }],
  relations: [],
});
// 문서 묶음 적재 — datasetChunkIds 는 그 데이터셋의 지금 묶음 전체다.
const loadDoc = (chunkId: number, properties?: Props, datasetId = DS, datasetChunkIds = [1, 2, 3]) =>
  loadGraph(graph(properties), { datasetId, chunkId, datasetChunkIds }, 1, OID);
const loadTable = (properties: Props, datasetId = DS) => loadTableGraph(graph(properties), datasetId, 1, OID);
const approve = (sourceChunkIds: number[], properties: Props) => addEntity(CAUSE_PROPERTIES_ONTOLOGY, OID, {
  entityType: 'Cause', name: NAME, properties, sourceChunkIds, datasetId: DS, relations: [],
});

const sources = async (): Promise<string[]> => [...((await nodeProps(KEY)).propertySources as string[] ?? [])].sort();

// 출처를 남기기 전에 적재된 노드를 흉내 낸다(값은 있고 propertySources 는 없음).
async function seed(props: Record<string, unknown>): Promise<void> {
  const s = getSession();
  try {
    await s.run('MERGE (n:Entity {key: $key}) SET n.name = $name, n.type = "Cause", n.ontologyId = $oid SET n += $props',
      { key: KEY, name: NAME, oid: neo4j.int(OID), props });
  } finally { await s.close(); }
}

beforeAll(async () => { await bootstrapConstraints(); });
beforeEach(async () => { await cleanupMarked(); });
afterAll(async () => { await cleanupMarked(); await closeDriver(); });

describe('문서·표 적재의 출처 기록 (WD-1864)', () => {
  it('새 노드에 문서를 적재하면 그 묶음이 적힌다', async () => {
    await loadDoc(1, { 피해액: 100 });
    expect(await sources()).toEqual(['c:186401:1:피해액']);
  });

  it('다른 묶음이 같은 값이면 더하고, 다른 값이면 새 항목만 남긴다', async () => {
    await loadDoc(1, { 피해액: 100 });
    await loadDoc(2, { 피해액: 100 });
    expect(await sources()).toEqual(['c:186401:1:피해액', 'c:186401:2:피해액']);
    await loadDoc(2, { 피해액: 100 });
    expect(await sources()).toHaveLength(2);
    await loadDoc(3, { 피해액: 200 });
    expect(await sources()).toEqual(['c:186401:3:피해액']);
  });

  it('다른 데이터셋·표가 같은 값이면 항목이 더해진다', async () => {
    await loadDoc(1, { 피해액: 100 });
    await loadDoc(9, { 피해액: 100 }, OTHER_DS, [9]);
    await loadTable({ 피해액: 100 }, OTHER_DS);
    expect(await sources()).toEqual(['c:186401:1:피해액', 'c:186402:9:피해액', 't:186402::피해액']);
  });

  it('INTEGER 로 저장된 3500 에 3500.0 을 적재하면 같은 값으로 본다', async () => {
    await seed({ 피해액: neo4j.int(3500), sourceChunkIds: [1], propertySources: ['c:186401:1:피해액'] });
    await loadDoc(2, { 피해액: 3500 });
    expect(await sources()).toEqual(['c:186401:1:피해액', 'c:186401:2:피해액']);
  });

  it('속성명에 : 가 있어도 다른 속성의 항목을 건드리지 않는다', async () => {
    await loadDoc(1, { '비고:기타': '가', 기타: '나' });
    await loadDoc(2, { 기타: '다' });
    expect(await sources()).toEqual(['c:186401:1:비고:기타', 'c:186401:2:기타']);
  });

  it('기록 없는 같은 값 — 노드 청크 출처가 모두 이 데이터셋의 지금 묶음이면 문서 항목만 적는다', async () => {
    await seed({ 피해액: 100, sourceChunkIds: [1, 2] });
    await loadDoc(3, { 피해액: 100 });
    expect(await sources()).toEqual(['c:186401:3:피해액']);
  });

  it.each([
    ['청크 출처에 밖의 것', { sourceChunkIds: [1, 99] }],
    ['표 출처', { sourceChunkIds: [1], sourceDatasetIds: [DS] }],
    ['청크 출처 없음', {}],
  ])('기록 없는 같은 값 — %s 이 있으면 알 수 없음도 적는다', async (_label, provenance) => {
    await seed({ 피해액: 100, ...provenance });
    await loadDoc(3, { 피해액: 100 });
    expect(await sources()).toEqual(['c:186401:3:피해액', 'u:::피해액']);
  });

  it('기록 없는 같은 값의 표 투영 — 출처가 이 표뿐이면 표 항목만, 문서 출처가 있으면 알 수 없음도', async () => {
    await seed({ 피해액: 100, sourceDatasetIds: [DS] });
    await loadTable({ 피해액: 100 });
    expect(await sources()).toEqual(['t:186401::피해액']);

    await cleanupMarked();
    await seed({ 피해액: 100, sourceDatasetIds: [DS], sourceChunkIds: [] });
    await loadTable({ 피해액: 100 });
    expect(await sources()).toEqual(['t:186401::피해액', 'u:::피해액']);
  });

  it('기록 없고 정정된 값을 문서가 같은 값으로 적재하면 알 수 없음을 적지 않는다', async () => {
    // 노드 출처가 이 데이터셋의 것이 아니라, 정정 표시가 없었다면 알 수 없음이 붙는 상태다.
    await seed({ 피해액: 100, correctedProperties: ['피해액'] });
    await loadDoc(1, { 피해액: 100 });
    expect(await sources()).toEqual(['c:186401:1:피해액']);
  });

  it('표 투영은 정정값과 다르면 값·항목을 두고, 같으면 표 항목을 더한다', async () => {
    await loadDoc(1, { 피해액: 100 });
    await setEntityProperty(OID, KEY, '피해액', 'number', '100');
    await loadTable({ 피해액: 999 });
    expect((await nodeProps(KEY)).피해액).toBe(100);
    expect(await sources()).toEqual(['c:186401:1:피해액']);
    await loadTable({ 피해액: 100 });
    expect(await sources()).toEqual(['c:186401:1:피해액', 't:186401::피해액']);
  });

  it('문서 적재가 정정값을 다른 값으로 덮으면 새 항목만 남고 정정 표시가 빠진다', async () => {
    await loadDoc(1, { 피해액: 100 });
    await setEntityProperty(OID, KEY, '피해액', 'number', '100');
    await loadDoc(2, { 피해액: 200 });
    expect(await sources()).toEqual(['c:186401:2:피해액']);
    expect(await nodeProps(KEY)).not.toHaveProperty('correctedProperties');
  });

  // 문서 적재는 쓰기 전에 같은 key 를 하나로 합치므로(WD-1909) 합치지 않는 표 적재로 본다.
  it('한 배치에 같은 노드가 두 번 나와도 마지막 값의 항목만 남는다', async () => {
    await loadDoc(1, { 피해액: 100 });
    const twice = [200, 300].map((피해액) => graph({ 피해액 }).entities[0]);
    await loadTableGraph({ entities: twice, relations: [] }, DS, 1, OID);
    expect((await nodeProps(KEY)).피해액).toBe(300);
    expect(await sources()).toEqual(['t:186401::피해액']);
  });

  it('속성이 없는 적재는 propertySources 를 만들지 않고, 문자열 옛 값이 있어도 실패하지 않는다', async () => {
    await loadDoc(1);
    expect(await nodeProps(KEY)).not.toHaveProperty('propertySources');
    await seed({ propertySources: '메모' });
    await loadDoc(1);
    await loadDoc(2, { 피해액: 100 });
    expect(await sources()).toEqual(['c:186401:2:피해액']);
  });
});

describe('엔티티 승인·검수 정정의 출처 기록 (WD-1864)', () => {
  it('승인은 속성마다 요청의 묶음을 모두 적는다', async () => {
    await approve([1, 2], { 피해액: 100, 설명: '가' });
    expect(await sources()).toEqual([
      'c:186401:1:설명', 'c:186401:1:피해액', 'c:186401:2:설명', 'c:186401:2:피해액',
    ]);
  });

  it('묶음 없는 승인은 알 수 없음을 적는다', async () => {
    await approve([], { 피해액: 100 });
    expect(await sources()).toEqual(['u:::피해액']);
  });

  it('기록 없는 같은 값을 승인하면 알 수 없음도 적는다', async () => {
    await seed({ 피해액: 100, sourceChunkIds: [1] });
    await approve([1], { 피해액: 100 });
    expect(await sources()).toEqual(['c:186401:1:피해액', 'u:::피해액']);
  });

  it('검수 정정은 다른 트랜잭션의 출처 추가를 기다린 뒤 판단한다', async () => {
    await loadDoc(1, { 피해액: 100 });
    const session = getSession();
    try {
      const tx = session.beginTransaction();
      await tx.run('MATCH (n:Entity {key: $key}) SET n.propertySources = n.propertySources + "c:186402:9:피해액"', { key: KEY });
      const pending = setEntityProperty(OID, KEY, '피해액', 'number', '100');
      await waitUntilBlocked("currentQuery CONTAINS 'n.correctedProperties'");
      await tx.commit();
      await pending;
    } finally { await session.close(); }
    expect(await sources()).toEqual(['c:186401:1:피해액', 'c:186402:9:피해액']);
  });

  it('검수 정정은 값이 바뀌면 그 속성의 항목만 빼고, 같으면 둔다', async () => {
    await loadDoc(1, { 피해액: 100, 설명: '가' });
    await setEntityProperty(OID, KEY, '피해액', 'number', '100');
    expect(await sources()).toEqual(['c:186401:1:설명', 'c:186401:1:피해액']);
    await setEntityProperty(OID, KEY, '피해액', 'number', '200');
    expect(await sources()).toEqual(['c:186401:1:설명']);
    await setEntityProperty(OID, KEY, '설명', 'text', '나');
    expect(await nodeProps(KEY)).not.toHaveProperty('propertySources');
  });
});
