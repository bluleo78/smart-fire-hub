// 저장된 없는 날짜를 찾아 지우는 스크립트의 함수를 실 Neo4j 로 검증한다 (WD-1864). 되돌릴 수 없는 삭제라 「남아야 할 값」을 함께 본다.
// 공유 dev/test Neo4j 보호: ZZTEST_ 접두 노드만 생성·정리하고, 이 파일만 쓰는 ontologyId(1866, 1867)를 쓴다.
import neo4j from 'neo4j-driver';
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { cleanupMarked, nodeProps } from './__fixtures__/neo4j.js';
import { cleanImpossibleDates, findImpossibleDates, runCleanup } from './clean-impossible-dates.js';
import { bootstrapConstraints, closeDriver, getSession } from './neo4j-client.js';
import type { Ontology } from './ontology.js';
import { entityKey } from './resolver.js';
import { VerifiedOntologyId } from './verified-ontology-id.js';

const OID = 1866 as VerifiedOntologyId;
const OTHER_OID = 1867 as VerifiedOntologyId;

const ONTOLOGY: Ontology = {
  domain: '시험',
  schemaVersion: 1,
  entities: [
    {
      id: 1, type: 'Incident', description: '사건', naming: '표기', resolution: 'exact',
      properties: [
        { name: '발생일', description: '날짜', dataType: 'date' },
        { name: '설명', description: '글자', dataType: 'text' },
      ],
    },
    // 같은 이름의 속성이 이 타입에서는 글자다 — 날짜 여부는 노드의 타입 기준이다.
    {
      id: 2, type: 'Cause', description: '원인', naming: '표기', resolution: 'exact',
      properties: [{ name: '발생일', description: '글자', dataType: 'text' }],
    },
  ],
  relations: [],
};

const keyOf = (name: string) => `1:${name}`;
const BAD = 'ZZTEST_없는날짜';

// 노드를 바로 심는다 — 검증(WD-1860) 전에 저장된 값은 지금의 적재 경로로는 만들 수 없다.
async function seed(
  name: string, props: Record<string, unknown>, { type = 'Incident', oid = OID } = {},
): Promise<void> {
  const session = getSession();
  try {
    await session.run(
      'MERGE (n:Entity {key: $key}) SET n.name = $name, n.type = $type, n.ontologyId = $oid SET n += $props',
      { key: keyOf(name), name, type, oid: neo4j.int(oid), props },
    );
  } finally { await session.close(); }
}

const found = (name: string, value = '2024-13-45') => ({ key: keyOf(name), name, property: '발생일', value });

beforeAll(async () => { await bootstrapConstraints(); });
beforeEach(async () => { await cleanupMarked(); });
afterAll(async () => { await cleanupMarked(); await closeDriver(); });

describe('저장된 없는 날짜 정리 (WD-1864)', () => {
  it('날짜 속성의 없는 날짜만 찾는다', async () => {
    await seed(BAD, { 발생일: '2024-13-45', 설명: '2024-13-45' });
    await seed('ZZTEST_있는날짜', { 발생일: '2024-01-05' });
    await seed('ZZTEST_표출처', { 발생일: '2024-13-45', sourceDatasetIds: [1] });
    await seed('ZZTEST_정정', { 발생일: '2024-13-45', correctedProperties: ['발생일'] });
    await seed('ZZTEST_글자타입', { 발생일: '2024-13-45' }, { type: 'Cause' });
    await seed('ZZTEST_다른온톨로지', { 발생일: '2024-13-45' }, { oid: OTHER_OID });

    expect(await findImpossibleDates(ONTOLOGY, OID)).toEqual([found(BAD)]);
  });

  it('찾기만 하면 그래프는 그대로다', async () => {
    const props = { 발생일: '2024-13-45', propertySources: ['c:1:1:발생일'] };
    await seed(BAD, props);
    const before = await nodeProps(keyOf(BAD));
    await findImpossibleDates(ONTOLOGY, OID);
    expect(await nodeProps(keyOf(BAD))).toEqual(before);
  });

  it('지우면 그 값과 출처 항목만 없어지고, 다시 찾으면 0건이다', async () => {
    await seed(BAD, { 발생일: '2024-13-45', 설명: '가', propertySources: ['c:1:1:발생일', 'c:1:1:설명'] });
    await seed('ZZTEST_없는날짜둘', { 발생일: '2023-02-29' });

    expect(await cleanImpossibleDates(OID, await findImpossibleDates(ONTOLOGY, OID))).toBe(2);

    const props = await nodeProps(keyOf(BAD));
    expect(props).not.toHaveProperty('발생일');
    expect(props.설명).toBe('가');
    expect(props.propertySources).toEqual(['c:1:1:설명']);
    expect(await findImpossibleDates(ONTOLOGY, OID)).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['값이 있는 날짜로 바뀌었으면', { 발생일: '2024-01-05' }],
    ['사람이 정정했으면', { correctedProperties: ['발생일'] }],
    ['표 출처가 붙었으면', { sourceDatasetIds: [1] }],
  ])('찾은 뒤 %s 지우지 않는다', async (_label, change) => {
    await seed(BAD, { 발생일: '2024-13-45' });
    const list = await findImpossibleDates(ONTOLOGY, OID);
    await seed(BAD, change);

    expect(await cleanImpossibleDates(OID, list)).toBe(0);
    expect((await nodeProps(keyOf(BAD))).발생일).toBe(change.발생일 ?? '2024-13-45');
  });

  it('찾은 뒤 다른 노드로 합쳐졌으면 존치 노드에서 지운다', async () => {
    // 찾을 때 있던 노드는 병합으로 없어졌고, 존치 노드의 별칭에 그 이름이 남아 있다.
    const goneName = 'ZZTEST_합칠날짜';
    await seed(BAD, { 발생일: '2024-13-45', aliases: [goneName] });
    const list = [{ ...found(goneName), key: entityKey(1, goneName) }];

    expect(await cleanImpossibleDates(OID, list)).toBe(1);
    expect(await nodeProps(keyOf(BAD))).not.toHaveProperty('발생일');
  });

  it('--apply 가 없으면 지우지 않고 건수와 실행 방법만 알린다', async () => {
    await seed(BAD, { 발생일: '2024-13-45' });
    const lines = await runCleanup(OID, await findImpossibleDates(ONTOLOGY, OID), false);
    expect(lines).toEqual(['지울 속성 1건 — 지우려면 --apply 를 붙여 다시 실행하세요']);
    expect((await nodeProps(keyOf(BAD))).발생일).toBe('2024-13-45');
  });

  it.each([false, true])('지울 것이 없으면 실행 방법 대신 없다고만 알린다 (--apply=%s)', async (apply) => {
    await seed(BAD, { 발생일: '2024-01-05' });
    const lines = await runCleanup(OID, await findImpossibleDates(ONTOLOGY, OID), apply);
    expect(lines).toEqual(['지울 날짜가 없습니다']);
  });

  it('--apply 면 지우고, 찾은 만큼 지웠으면 한 줄만 낸다', async () => {
    await seed(BAD, { 발생일: '2024-13-45' });
    const lines = await runCleanup(OID, await findImpossibleDates(ONTOLOGY, OID), true);
    expect(lines).toEqual(['속성 1건을 지웠습니다']);
    expect(await nodeProps(keyOf(BAD))).not.toHaveProperty('발생일');
  });

  it('--apply 때 지운 수가 찾은 수와 다르면 남긴 것이 있다고 알린다', async () => {
    await seed(BAD, { 발생일: '2024-13-45' });
    await seed('ZZTEST_없는날짜둘', { 발생일: '2023-02-29' });
    const list = await findImpossibleDates(ONTOLOGY, OID);
    await seed(BAD, { correctedProperties: ['발생일'] });
    expect(await runCleanup(OID, list, true)).toEqual([
      '속성 1건을 지웠습니다',
      '찾은 2건과 수가 다릅니다 — 그사이 값이 바뀌었거나 노드가 합쳐졌을 수 있으니 다시 미리보기로 확인하세요',
    ]);
  });
});
