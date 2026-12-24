// addEntity 단위 테스트 — Neo4j 세션을 모킹해 노드·관계를 한 트랜잭션에 쓰고, 쓴 것이 지워졌으면 처음부터 다시 하는지 본다(WD-1832).
// 실제 락 대기는 synonym-merge.integration.test.ts 의 「겹친 쓰기」가 본다.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerifiedOntologyId } from './verified-ontology-id.js';

const runMock = vi.fn();
const executeWriteMock = vi.fn((work: (tx: { run: typeof runMock }) => unknown) => work({ run: runMock }));
vi.mock('./neo4j-client.js', () => ({
  getSession: () => ({ executeWrite: executeWriteMock, close: vi.fn() }),
}));

import { addEntity } from './entity-add.js';
import { entityKey } from './resolver.js';
import { CORE_ONTOLOGY, entityTypeId } from './ontology.js';
import { withCauseProperties } from './__fixtures__/ontology.js';

const incidentKey = entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), '사건');
const row = (values: Record<string, unknown>) => ({ records: [{ get: (k: string) => values[k] }] });
const NODE = row({ gone: 0, name: '누전' });
const EDGE = row({ gone: 0 });
// 시도마다 첫 질의와 마지막 질의는 병합 표 읽기다(WD-1909) — 합친 적이 없으면 빈 결과.
const NO_MERGE = { records: [] };
const add = () => addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, {
  entityType: 'Cause', name: '누전', sourceChunkIds: [1], datasetId: 1,
  relations: [{ relType: 'CAUSED_BY', direction: 'in', otherKey: incidentKey }],
});

describe('addEntity', () => {
  beforeEach(() => { runMock.mockReset(); executeWriteMock.mockClear(); });

  it('노드와 관계를 한 트랜잭션에 쓴다', async () => {
    runMock.mockResolvedValueOnce(NO_MERGE).mockResolvedValueOnce(NODE).mockResolvedValueOnce(EDGE)
      .mockResolvedValueOnce(NO_MERGE);
    await expect(add()).resolves.toEqual({ mergedIntoName: null, skippedRelations: 0 });
    expect(executeWriteMock).toHaveBeenCalledTimes(1);
    expect(runMock).toHaveBeenCalledTimes(4);
  });

  it('쓰던 노드가 지워졌으면 관계를 쓰지 않고 처음부터 다시 한다', async () => {
    runMock.mockResolvedValueOnce(NO_MERGE).mockResolvedValueOnce(row({ gone: 1, name: null }))
      .mockResolvedValueOnce(NO_MERGE).mockResolvedValueOnce(NODE).mockResolvedValueOnce(EDGE).mockResolvedValueOnce(NO_MERGE);
    await expect(add()).resolves.toEqual({ mergedIntoName: null, skippedRelations: 0 });
    expect(executeWriteMock).toHaveBeenCalledTimes(2);
    expect(runMock).toHaveBeenCalledTimes(6);
  });

  it('쓰던 관계가 지워졌으면 노드부터 다시 한다', async () => {
    runMock.mockResolvedValueOnce(NO_MERGE).mockResolvedValueOnce(NODE).mockResolvedValueOnce(row({ gone: 1 }))
      .mockResolvedValueOnce(NO_MERGE).mockResolvedValueOnce(NODE).mockResolvedValueOnce(EDGE).mockResolvedValueOnce(NO_MERGE);
    await add();
    expect(executeWriteMock).toHaveBeenCalledTimes(2);
    expect(runMock).toHaveBeenCalledTimes(7);
  });

  it('이름이 없는 옛 노드는 지워진 것으로 보지 않는다', async () => {
    runMock.mockResolvedValueOnce(NO_MERGE).mockResolvedValueOnce(row({ gone: 0, name: null })).mockResolvedValueOnce(EDGE)
      .mockResolvedValueOnce(NO_MERGE);
    await expect(add()).resolves.toEqual({ mergedIntoName: null, skippedRelations: 0 });
    expect(executeWriteMock).toHaveBeenCalledTimes(1);
  });

  it('지워진 노드 때문에 다시 하면 병합 표를 다시 읽어 존치 key 로 쓰고, 건너뛴 관계는 중복해 세지 않는다 (WD-1909)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const causeTypeId = entityTypeId(CORE_ONTOLOGY, 'Cause');
    const oldKey = entityKey(causeTypeId, '누전');
    const keptKey = entityKey(causeTypeId, '전기 누전');
    // 첫 시도 뒤에 병합이 커밋된 상황 — 두 번째 표에는 존치 노드가 없앤 이름을 alias 로 가진다.
    const merged = row({ key: keptKey, name: '전기 누전', aliases: ['누전'] });
    runMock
      .mockResolvedValueOnce(NO_MERGE).mockResolvedValueOnce(row({ gone: 1, name: null }))
      .mockResolvedValueOnce(merged).mockResolvedValueOnce(row({ gone: 0, name: '전기 누전' })).mockResolvedValueOnce(EDGE)
      .mockResolvedValueOnce(merged);

    await expect(addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, {
      entityType: 'Cause', name: '누전', sourceChunkIds: [1], datasetId: 1,
      relations: [
        { relType: 'CAUSED_BY', direction: 'in', otherKey: incidentKey },
        { relType: 'CAUSED_BY', direction: 'in', otherKey: 'Incident:옛형식' },
      ],
    })).resolves.toEqual({ mergedIntoName: '전기 누전', skippedRelations: 1 });

    expect(runMock.mock.calls[1][1]).toMatchObject({ key: oldKey });
    expect(runMock.mock.calls[3][1]).toMatchObject({ key: keptKey, createName: '전기 누전', alias: '누전' });
    expect(runMock.mock.calls[4][1]).toMatchObject({ key: keptKey, otherKey: incidentKey });
    warn.mockRestore();
  });

  it('표를 읽은 뒤 쓰기 전에 병합이 커밋되면 다시 해 존치 key 로 쓴다 (WD-1909)', async () => {
    const causeTypeId = entityTypeId(CORE_ONTOLOGY, 'Cause');
    const keptKey = entityKey(causeTypeId, '전기 누전');
    const merged = row({ key: keptKey, name: '전기 누전', aliases: ['누전'] });
    runMock
      .mockResolvedValueOnce(NO_MERGE).mockResolvedValueOnce(NODE).mockResolvedValueOnce(EDGE).mockResolvedValueOnce(merged)
      .mockResolvedValueOnce(merged).mockResolvedValueOnce(row({ gone: 0, name: '전기 누전' })).mockResolvedValueOnce(EDGE)
      .mockResolvedValueOnce(merged);

    await expect(add()).resolves.toEqual({ mergedIntoName: '전기 누전', skippedRelations: 0 });

    expect(executeWriteMock).toHaveBeenCalledTimes(2);
    expect(runMock.mock.calls[5][1]).toMatchObject({ key: keptKey, createName: '전기 누전' });
    expect(runMock.mock.calls[6][1]).toMatchObject({ key: keptKey, otherKey: incidentKey });
  });

  // WD-1922: 검수 대기 중 지운 속성의 옛 이름이 노드에 되살아나지 않게, 지금 타입 정의에 있는 속성만 쓴다.
  it.each([
    ['정의에 있는 속성만', [{ name: '손해액', description: '', dataType: 'number' as const }], { 손해액: 1 }],
    ['속성 정의가 없는 타입은 아무것도', undefined, {}],
  ])('%s 노드에 쓴다 (WD-1922)', async (_label, properties, expected) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ontology = withCauseProperties(properties);
    runMock.mockResolvedValueOnce(NO_MERGE).mockResolvedValueOnce(NODE).mockResolvedValueOnce(NO_MERGE);

    await expect(addEntity(ontology, 9 as VerifiedOntologyId, {
      entityType: 'Cause', name: '누전', properties: { 손해액: 1, 피해액: 2 }, sourceChunkIds: [1], datasetId: 1, relations: [],
    })).resolves.toEqual({ mergedIntoName: null, skippedRelations: 0 });

    expect(runMock.mock.calls[1][1].props).toEqual(expected);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('피해액'));
    warn.mockRestore();
  });
});
