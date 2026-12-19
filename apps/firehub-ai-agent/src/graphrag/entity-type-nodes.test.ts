// entity-type-nodes 단위 테스트 — Neo4j 트랜잭션 timeout 을 api timeout 보다 짧게 거는지 본다(WD-1646 리뷰 후속).
// Cypher 동작 자체는 entity-type-nodes.integration.test.ts(실 Neo4j)가 본다. 여기서는 세션을 목으로 두고 run 인자만 확인한다.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const run = vi.fn();
const close = vi.fn();
vi.mock('./neo4j-client.js', () => ({ getSession: () => ({ run, close }) }));

const { deleteEntityTypeNodes, renameEntityTypeNodes, TYPE_EDIT_TX_TIMEOUT_MS } = await import('./entity-type-nodes.js');
import { VerifiedOntologyId } from './verified-ontology-id.js';

const OID = 7 as VerifiedOntologyId;
const counted = (field: string, n: number) => ({ records: [{ get: (k: string) => (k === field ? n : undefined) }] });

describe('entity-type-nodes 트랜잭션 timeout', () => {
  beforeEach(() => { run.mockReset(); close.mockReset(); });

  it('api 의 10초보다 짧다 — api 가 포기한 뒤 늦게 커밋되지 않게', () => {
    expect(TYPE_EDIT_TX_TIMEOUT_MS).toBeLessThan(10_000);
  });

  it('삭제는 timeout 을 걸고 돌리고 세션을 닫는다', async () => {
    run.mockResolvedValue(counted('deleted', 4));
    expect(await deleteEntityTypeNodes(OID, 3)).toBe(4);
    expect(run.mock.calls[0][2]).toEqual({ timeout: TYPE_EDIT_TX_TIMEOUT_MS });
    expect(close).toHaveBeenCalled();
  });

  it('이름 바꾸기도 timeout 을 걸고, expectedType 이 없으면 null 로 보내 type 조건을 푼다', async () => {
    run.mockResolvedValue(counted('updated', 2));
    expect(await renameEntityTypeNodes(OID, 3, 'New')).toBe(2);
    expect(run.mock.calls[0][1]).toMatchObject({ expectedType: null, newType: 'New' });
    expect(run.mock.calls[0][2]).toEqual({ timeout: TYPE_EDIT_TX_TIMEOUT_MS });
  });

  it('expectedType 이 있으면 그 값을 조건 인자로 보낸다', async () => {
    run.mockResolvedValue(counted('updated', 0));
    await renameEntityTypeNodes(OID, 3, 'Old', 'New');
    expect(run.mock.calls[0][1]).toMatchObject({ expectedType: 'New', newType: 'Old' });
  });
});
