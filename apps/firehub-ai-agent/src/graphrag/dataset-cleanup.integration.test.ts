// 삭제한 표 데이터셋의 그래프 정리(WD-2041) — 실 Neo4j 통합. VITEST_INTEGRATION=1에서만.
// ⚠️ 'ZZTEST_' 로 시작하는 노드만 만들고 지운다(__fixtures__/neo4j.ts 규약).
import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest';
import { bootstrapConstraints, closeDriver, getSession } from './neo4j-client.js';
import { cleanupMarked, nodeExists, edgeCount, nodeProps, setAliases, waitUntilBlocked } from './__fixtures__/neo4j.js';
import { cleanupDeletedDataset } from './dataset-cleanup.js';
import { loadTableGraph } from './loader.js';
import { setEntityProperty } from './property-mutation.js';
import { entityKey } from './resolver.js';
import { CORE_ONTOLOGY, entityTypeId, type EntityType } from './ontology.js';
import { mergeEntities } from './synonym-merge.js';
import { findStale } from './table-cleanup.js';
import type { VerifiedOntologyId } from './verified-ontology-id.js';

// 실제 함수를 그대로 부르되, 정리 중간에 다른 쓰기를 끼워 넣을 수 있게 감싼다.
vi.mock('./table-cleanup.js', async (orig) => {
  const actual = await orig<typeof import('./table-cleanup.js')>();
  return { ...actual, findStale: vi.fn(actual.findStale) };
});

// 다른 통합 시험·개발 데이터와 겹치지 않는 번호 — 정리는 「이 온톨로지의 이 데이터셋 출처」 전부를 대상으로 한다.
const OID = 902041 as VerifiedOntologyId;
const EMPTY_OID = 902042;
const DATASET = 902041;
const OTHER_DATASET = 902042;
const TENANT = 1;

const keyOf = (type: EntityType, name: string) => entityKey(entityTypeId(CORE_ONTOLOGY, type), `ZZTEST_${name}`);
const incident = keyOf('Incident', '삭제화재');
const cause = keyOf('Cause', '삭제누전');
const entity = (type: EntityType, name: string, properties?: Record<string, number | string>) =>
  ({ key: keyOf(type, name), type, name: `ZZTEST_${name}`, ...(properties ? { properties } : {}) });
const load = (datasetId: number, incidentProps?: Record<string, number | string>) => loadTableGraph(
  {
    entities: [entity('Incident', '삭제화재', incidentProps), entity('Cause', '삭제누전')],
    relations: [{ subjectKey: incident, type: 'CAUSED_BY', objectKey: cause }],
  },
  datasetId, 1, OID,
);

describe('삭제한 표 데이터셋의 그래프 정리 (실 Neo4j)', () => {
  beforeAll(async () => { await bootstrapConstraints(); await cleanupMarked(); });
  afterEach(async () => { await cleanupMarked(); });
  afterAll(async () => { await closeDriver(); });

  it('이 데이터셋에서만 나온 노드·관계는 모두 사라진다', async () => {
    await load(DATASET, { 피해액: 100 });

    expect(await cleanupDeletedDataset(TENANT, DATASET, [OID])).toEqual([{ ontologyId: OID, clean: true }]);
    expect(await nodeExists(incident)).toBe(false);
    expect(await nodeExists(cause)).toBe(false);
  });

  it('다른 데이터셋도 말한 노드는 남고, 이 데이터셋만 말한 속성값은 사라진다', async () => {
    await load(DATASET, { 피해액: 100 });
    await load(OTHER_DATASET, { 발생일자: '2026-01-05' });

    expect(await cleanupDeletedDataset(TENANT, DATASET, [OID])).toEqual([{ ontologyId: OID, clean: true }]);
    const props = await nodeProps(incident);
    expect(props.sourceDatasetIds).toEqual([OTHER_DATASET]);
    expect(props).not.toHaveProperty('피해액');
    expect(props.발생일자).toBe('2026-01-05');
    expect(props.propertySources).toEqual([`t:${OTHER_DATASET}::발생일자`]);
    expect(await edgeCount(incident, cause)).toBe(1);
  });

  it('사람이 정정한 속성값은 함께 쓰는 노드에 남는다', async () => {
    await load(DATASET, { 피해액: 100 });
    await load(OTHER_DATASET);
    await setEntityProperty(OID, incident, '피해액', 'number', '999');

    expect(await cleanupDeletedDataset(TENANT, DATASET, [OID])).toEqual([{ ontologyId: OID, clean: true }]);
    expect((await nodeProps(incident)).피해액).toBe(999);
  });

  it('함께 쓰는 노드에 별칭이 있으면 이름이 남았는지 가릴 수 없어 출처를 두고, 다시 해도 clean 이 아니다', async () => {
    await load(DATASET);
    await load(OTHER_DATASET);
    await setAliases(incident, ['ZZTEST_지운표의이름']);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await cleanupDeletedDataset(TENANT, DATASET, [OID])).toEqual([{ ontologyId: OID, clean: false }]);
    }
    expect((await nodeProps(incident)).sourceDatasetIds).toEqual([DATASET, OTHER_DATASET]);
    // 가릴 수 있는 노드는 정리된다.
    expect((await nodeProps(cause)).sourceDatasetIds).toEqual([OTHER_DATASET]);
  });

  it('함께 쓰는 노드에 기록 없는 옛 값이 있으면 출처를 두고, 이 데이터셋만의 노드면 그대로 지운다', async () => {
    await load(DATASET, { 피해액: 100 });
    await load(OTHER_DATASET);
    const session = getSession();
    try {
      await session.run('MATCH (n:Entity {key: $key}) REMOVE n.propertySources', { key: incident });
    } finally { await session.close(); }

    expect(await cleanupDeletedDataset(TENANT, DATASET, [OID])).toEqual([{ ontologyId: OID, clean: false }]);
    expect((await nodeProps(incident)).피해액).toBe(100);
    expect((await nodeProps(incident)).sourceDatasetIds).toEqual([DATASET, OTHER_DATASET]);

    expect(await cleanupDeletedDataset(TENANT, OTHER_DATASET, [OID])).toEqual([{ ontologyId: OID, clean: false }]);
  });

  it('이 데이터셋만의 노드는 별칭이 있어도 지운다', async () => {
    await load(DATASET);
    await setAliases(incident, ['ZZTEST_다른표기']);

    expect(await cleanupDeletedDataset(TENANT, DATASET, [OID])).toEqual([{ ontologyId: OID, clean: true }]);
    expect(await nodeExists(incident)).toBe(false);
  });

  // 정리의 첫 후보 찾기 앞이나 뒤에 다른 쓰기를 한 번 끼워 넣는다.
  async function interleave(when: 'before' | 'after', write: () => Promise<unknown>) {
    const { findStale: actual } = await vi.importActual<typeof import('./table-cleanup.js')>('./table-cleanup.js');
    vi.mocked(findStale).mockImplementationOnce(async (...args) => {
      if (when === 'before') await write();
      const found = await actual(...args);
      if (when === 'after') await write();
      return found;
    });
  }

  it('후보를 찾은 뒤 다른 표의 반영이 별칭 있는 노드에 출처를 더하면 출처를 떼지 않는다', async () => {
    await load(DATASET);
    await setAliases(incident, ['ZZTEST_지운표의이름']);
    await interleave('after', () => load(OTHER_DATASET));

    expect(await cleanupDeletedDataset(TENANT, DATASET, [OID])).toEqual([{ ontologyId: OID, clean: false }]);
    expect((await nodeProps(incident)).sourceDatasetIds).toEqual([DATASET, OTHER_DATASET]);
    expect((await nodeProps(incident)).aliases).toEqual(['ZZTEST_지운표의이름']);
  });

  it.each(['before', 'after'] as const)('후보 찾기 %s 에 병합이 끼어들어 지운 표의 이름이 별칭으로 남으면 출처를 떼지 않는다', async (when) => {
    const table = (datasetId: number, name: string) =>
      loadTableGraph({ entities: [entity('Cause', name)], relations: [] }, datasetId, 1, OID);
    await table(DATASET, '누전');
    await table(OTHER_DATASET, '분전반 누전'); // 더 긴 이름 = 존치
    await interleave(when, () => mergeEntities(CORE_ONTOLOGY, OID, 'Cause', 'ZZTEST_누전', 'ZZTEST_분전반 누전'));

    expect(await cleanupDeletedDataset(TENANT, DATASET, [OID])).toEqual([{ ontologyId: OID, clean: false }]);
    const kept = await nodeProps(keyOf('Cause', '분전반 누전'));
    expect(kept.aliases).toEqual(['ZZTEST_누전']);
    expect(kept.sourceDatasetIds).toContain(DATASET);
  });

  // 판단이 락보다 앞서면, 커밋 전인 다른 반영의 출처를 못 보고 「이 데이터셋만의 노드」로 판단한다.
  it('다른 표의 출처를 더하는 트랜잭션이 커밋되기 전에 정리가 시작돼도 그 출처를 보고 판단한다', async () => {
    // 관계가 없는 노드로 본다 — 관계를 지우는 락은 커밋 때 잡혀 기다리는 질의로 보이지 않는다.
    await loadTableGraph({ entities: [entity('Incident', '삭제화재')], relations: [] }, DATASET, 1, OID);
    await setAliases(incident, ['ZZTEST_지운표의이름']);
    const session = getSession();
    try {
      const tx = session.beginTransaction();
      await tx.run('MATCH (n:Entity {key: $key}) SET n.sourceDatasetIds = $ids', { key: incident, ids: [DATASET, OTHER_DATASET] });
      const cleaning = cleanupDeletedDataset(TENANT, DATASET, [OID]);
      await waitUntilBlocked("currentQuery CONTAINS '_writeLock'");
      await tx.commit();
      expect(await cleaning).toEqual([{ ontologyId: OID, clean: false }]);
    } finally { await session.close(); }
    expect((await nodeProps(incident)).sourceDatasetIds).toEqual([DATASET, OTHER_DATASET]);
  });

  it('함께 쓰던 표를 모두 지우면 별칭이 있는 노드와 그 관계도 지운다', async () => {
    await load(DATASET);
    await load(OTHER_DATASET);
    await setAliases(incident, ['ZZTEST_지운표의이름']);

    expect(await cleanupDeletedDataset(TENANT, DATASET, [OID], [OTHER_DATASET])).toEqual([{ ontologyId: OID, clean: true }]);
    expect(await nodeExists(incident)).toBe(false);
    expect(await nodeExists(cause)).toBe(false);
    expect(await cleanupDeletedDataset(TENANT, OTHER_DATASET, [OID], [DATASET])).toEqual([{ ontologyId: OID, clean: true }]);
  });

  it('살아 있는 표가 하나라도 함께 쓰면 다른 표를 지웠어도 별칭 있는 노드는 막아 둔다', async () => {
    const live = 902043;
    for (const id of [DATASET, OTHER_DATASET, live]) await load(id);
    await setAliases(incident, ['ZZTEST_지운표의이름']);

    expect(await cleanupDeletedDataset(TENANT, DATASET, [OID], [OTHER_DATASET])).toEqual([{ ontologyId: OID, clean: false }]);
    expect((await nodeProps(incident)).sourceDatasetIds).toEqual([DATASET, OTHER_DATASET, live]);
  });

  it('이 데이터셋 출처가 하나도 없는 온톨로지도 clean 이다', async () => {
    expect(await cleanupDeletedDataset(TENANT, DATASET, [EMPTY_OID])).toEqual([{ ontologyId: EMPTY_OID, clean: true }]);
  });
});
