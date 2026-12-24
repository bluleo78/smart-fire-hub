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

const incidentKey = entityKey(entityTypeId(CORE_ONTOLOGY, 'Incident'), '사건');
const row = (values: Record<string, unknown>) => ({ records: [{ get: (k: string) => values[k] }] });
const NODE = row({ gone: 0, name: '누전' });
const EDGE = row({ gone: 0 });
const add = () => addEntity(CORE_ONTOLOGY, 9 as VerifiedOntologyId, {
  entityType: 'Cause', name: '누전', sourceChunkIds: [1],
  relations: [{ relType: 'CAUSED_BY', direction: 'in', otherKey: incidentKey }],
});

describe('addEntity', () => {
  beforeEach(() => { runMock.mockReset(); executeWriteMock.mockClear(); });

  it('노드와 관계를 한 트랜잭션에 쓴다', async () => {
    runMock.mockResolvedValueOnce(NODE).mockResolvedValueOnce(EDGE);
    await expect(add()).resolves.toEqual({ mergedIntoName: null, skippedRelations: 0 });
    expect(executeWriteMock).toHaveBeenCalledTimes(1);
    expect(runMock).toHaveBeenCalledTimes(2);
  });

  it('쓰던 노드가 지워졌으면 관계를 쓰지 않고 처음부터 다시 한다', async () => {
    runMock.mockResolvedValueOnce(row({ gone: 1, name: null })).mockResolvedValueOnce(NODE).mockResolvedValueOnce(EDGE);
    await expect(add()).resolves.toEqual({ mergedIntoName: null, skippedRelations: 0 });
    expect(executeWriteMock).toHaveBeenCalledTimes(2);
    expect(runMock).toHaveBeenCalledTimes(3);
  });

  it('쓰던 관계가 지워졌으면 노드부터 다시 한다', async () => {
    runMock.mockResolvedValueOnce(NODE).mockResolvedValueOnce(row({ gone: 1 })).mockResolvedValueOnce(NODE).mockResolvedValueOnce(EDGE);
    await add();
    expect(executeWriteMock).toHaveBeenCalledTimes(2);
    expect(runMock).toHaveBeenCalledTimes(4);
  });

  it('이름이 없는 옛 노드는 지워진 것으로 보지 않는다', async () => {
    runMock.mockResolvedValueOnce(row({ gone: 0, name: null })).mockResolvedValueOnce(EDGE);
    await expect(add()).resolves.toEqual({ mergedIntoName: null, skippedRelations: 0 });
    expect(executeWriteMock).toHaveBeenCalledTimes(1);
  });
});
