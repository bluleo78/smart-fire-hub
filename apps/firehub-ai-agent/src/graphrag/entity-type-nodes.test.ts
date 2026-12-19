// entity-type-nodes 단위 테스트 — Neo4j 트랜잭션 timeout 을 api timeout 보다 짧게 거는지 본다(WD-1646 리뷰 후속).
// Cypher 동작 자체는 entity-type-nodes.integration.test.ts(실 Neo4j)가 본다. 여기서는 세션을 목으로 두고 run 인자만 확인한다.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const run = vi.fn();
const close = vi.fn();
vi.mock('./neo4j-client.js', () => ({ getSession: () => ({ run, close }) }));

const {
  deleteEntityTypeNodes, renameEntityTypeNodes, reconcileIngestedNodes, syncEntityTypeNodes,
  RECONCILE_BATCH, TYPE_SYNC_BATCH, TYPE_EDIT_TX_TIMEOUT_MS,
} = await import('./entity-type-nodes.js');
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';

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

// WD-1657: 큰 적재의 key 를 한 UNWIND 로 보내지 않고 RECONCILE_BATCH 개씩 나눠 보내며, 영향 수를 더한다.
describe('reconcileIngestedNodes 나눠 보내기', () => {
  beforeEach(() => { run.mockReset(); close.mockReset(); });

  it('지울 key 가 묶음 크기를 넘으면 나눠 보내고 지운 수를 더한다', async () => {
    run.mockImplementation((_q: string, p: { keys: string[] }) => Promise.resolve(counted('deleted', p.keys.length)));
    // 타입 id 1 은 지금 온톨로지에 없다 → 모두 지울 key.
    const keys = Array.from({ length: RECONCILE_BATCH * 2 + 1 }, (_, i) => `1:n${i}`);
    const out = await reconcileIngestedNodes(OID, keys, { entities: [] } as never);
    expect(run).toHaveBeenCalledTimes(3);
    expect(run.mock.calls.map((c) => (c[1] as { keys: string[] }).keys.length)).toEqual([RECONCILE_BATCH, RECONCILE_BATCH, 1]);
    expect(out).toEqual({ deleted: RECONCILE_BATCH * 2 + 1, renamed: 0 });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('이름 맞추기도 나눠 보내고 바꾼 수를 더한다', async () => {
    run.mockImplementation((_q: string, p: { items: unknown[] }) => Promise.resolve(counted('renamed', p.items.length)));
    const keys = Array.from({ length: RECONCILE_BATCH + 5 }, (_, i) => `2:n${i}`);
    const out = await reconcileIngestedNodes(OID, keys, { entities: [{ id: 2, type: 'New' }] } as never);
    expect(run.mock.calls.map((c) => (c[1] as { items: unknown[] }).items.length)).toEqual([RECONCILE_BATCH, 5]);
    expect(out).toEqual({ deleted: 0, renamed: RECONCILE_BATCH + 5 });
  });

  it('뒤 묶음이 실패하면 던지지 않고 앞 묶음에서 실제로 맞춘 수에 failed 를 실어 돌려준다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    run
      .mockImplementationOnce((_q: string, p: { keys: string[] }) => Promise.resolve(counted('deleted', p.keys.length)))
      .mockRejectedValueOnce(new Error('neo4j timeout'));
    const keys = Array.from({ length: RECONCILE_BATCH + 3 }, (_, i) => `1:n${i}`);
    const out = await reconcileIngestedNodes(OID, keys, { entities: [] } as never);
    expect(out).toEqual({ deleted: RECONCILE_BATCH, renamed: 0, failed: true });
    expect(close).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

// WD-1669: 타입 삭제·이름 바꾸기를 PG 트랜잭션 밖 워커가 맞출 때 쓰는 묶음 처리 — 건수가 묶음보다 작아질 때까지 반복한다.
describe('syncEntityTypeNodes 나눠 처리', () => {
  beforeEach(() => { run.mockReset(); close.mockReset(); });

  it('타입이 current 에 없으면 1000개씩 지우고 마지막 묶음(<1000)에서 멈춘다', async () => {
    run
      .mockResolvedValueOnce(counted('deleted', TYPE_SYNC_BATCH))
      .mockResolvedValueOnce(counted('deleted', TYPE_SYNC_BATCH))
      .mockResolvedValueOnce(counted('deleted', 5));
    const out = await syncEntityTypeNodes(OID, 3, { entities: [] } as never);
    expect(out).toEqual({ deleted: 2005, renamed: 0 });
    expect(run).toHaveBeenCalledTimes(3);
    for (const call of run.mock.calls) {
      expect(call[0]).toContain('DETACH DELETE');
      expect(call[0]).toContain('LIMIT');
      expect(call[0]).toContain('n.ontologyId = $ontologyId');
      expect(call[0]).toContain('n.key STARTS WITH $prefix');
      expect(call[1]).toMatchObject({ ontologyId: ontologyIdParam(OID), prefix: '3:' });
      expect(call[2]).toBeUndefined(); // 트랜잭션 timeout 을 걸지 않는다 — 묶음이 작아 짧고, 워커가 시간을 제한하지 않는다.
    }
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('타입이 있으면 type 이 다른 노드만 새 이름으로 바꾸고 0 이 나올 때까지 반복한다', async () => {
    run
      .mockResolvedValueOnce(counted('renamed', TYPE_SYNC_BATCH))
      .mockResolvedValueOnce(counted('renamed', 0));
    const out = await syncEntityTypeNodes(OID, 3, { entities: [{ id: 3, type: 'New' }] } as never);
    expect(out).toEqual({ deleted: 0, renamed: TYPE_SYNC_BATCH });
    expect(run).toHaveBeenCalledTimes(2);
    for (const call of run.mock.calls) {
      expect(call[0]).toContain('n.type <> $type');
      expect(call[0]).toContain('SET n.type = $type');
      expect(call[0]).toContain('n.ontologyId = $ontologyId');
      expect(call[0]).toContain('n.key STARTS WITH $prefix');
      expect(call[1]).toMatchObject({ ontologyId: ontologyIdParam(OID), prefix: '3:', type: 'New' });
    }
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('대상이 0개면 한 번만 돌고 {0,0}', async () => {
    run.mockResolvedValueOnce(counted('deleted', 0));
    expect(await syncEntityTypeNodes(OID, 3, { entities: [] } as never)).toEqual({ deleted: 0, renamed: 0 });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('정확히 1000개면 한 번 더 돌아 0 을 확인한다', async () => {
    run
      .mockResolvedValueOnce(counted('deleted', TYPE_SYNC_BATCH))
      .mockResolvedValueOnce(counted('deleted', 0));
    expect(await syncEntityTypeNodes(OID, 3, { entities: [] } as never)).toEqual({ deleted: TYPE_SYNC_BATCH, renamed: 0 });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('도중 실패는 그대로 던지고 세션은 닫는다', async () => {
    run
      .mockResolvedValueOnce(counted('deleted', TYPE_SYNC_BATCH))
      .mockRejectedValueOnce(new Error('neo4j down'));
    await expect(syncEntityTypeNodes(OID, 3, { entities: [] } as never)).rejects.toThrow('neo4j down');
    expect(close).toHaveBeenCalledTimes(1);
  });
});
