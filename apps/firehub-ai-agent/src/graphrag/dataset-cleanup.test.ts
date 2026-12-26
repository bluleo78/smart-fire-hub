// 삭제한 표 데이터셋 정리(WD-2041)의 순서·판정 — 그래프 접근은 목이고, 실동작은 dataset-cleanup.integration.test.ts 가 본다.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./table-cleanup.js', () => ({ findStale: vi.fn(), removeStale: vi.fn() }));
vi.mock('./property-cleanup.js', async (orig) => ({
  ...(await orig<typeof import('./property-cleanup.js')>()), removeTableSourcedProperties: vi.fn(),
}));
vi.mock('./table-projection-run.js', async (orig) => ({
  ...(await orig<typeof import('./table-projection-run.js')>()), tableProjectionRuns: { stopDataset: vi.fn() },
}));

import { Neo4jError } from 'neo4j-driver';
import { cleanupDeletedDataset } from './dataset-cleanup.js';
import { PropertyPruneError, removeTableSourcedProperties } from './property-cleanup.js';
import { findStale, removeStale } from './table-cleanup.js';
import { tableProjectionRuns } from './table-projection-run.js';

const nothing = { nodes: [], edges: [], properties: [] };
const leftNode = { nodes: [{ key: 'k', revision: '' }], edges: [], properties: [] };
const counts = { nodesDeleted: 0, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0 };
const leftEdge = {
  nodes: [], properties: [],
  edges: [{ subjectKey: 'a', type: 'CAUSED_BY', objectKey: 'b', subjectRevision: '', objectRevision: '' }],
};

// removeStale 이 받은 온톨로지·데이터셋·후보.
const removedFrom = () => vi.mocked(removeStale).mock.calls.map((args) => args.slice(0, 3));

describe('삭제한 표 데이터셋 정리', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(findStale).mockResolvedValue(nothing);
    vi.mocked(removeStale).mockResolvedValue(counts);
    vi.mocked(removeTableSourcedProperties).mockResolvedValue(0);
    vi.mocked(tableProjectionRuns.stopDataset).mockResolvedValue(undefined);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('자동 실행을 멈춘 뒤에 정리한다', async () => {
    await cleanupDeletedDataset(7, 42, [1]);

    expect(tableProjectionRuns.stopDataset).toHaveBeenCalledWith(7, 42);
    expect(vi.mocked(tableProjectionRuns.stopDataset).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(findStale).mock.invocationCallOrder[0]);
  });

  it('온톨로지마다 쓴 것 없음으로 찾아 지우고 속성 출처를 뺀 뒤 다시 찾아 비면 clean', async () => {
    const results = await cleanupDeletedDataset(7, 42, [1, 2, 1]);

    expect(results).toEqual([{ ontologyId: 1, clean: true }, { ontologyId: 2, clean: true }]);
    expect(findStale).toHaveBeenCalledTimes(4);
    for (const [, datasetId, written] of vi.mocked(findStale).mock.calls) {
      expect(datasetId).toBe(42);
      expect(written).toEqual({ nodeKeys: new Set(), edgeIds: new Set() });
    }
    expect(removedFrom()).toEqual([[1, 42, nothing], [2, 42, nothing]]);
    expect(vi.mocked(removeTableSourcedProperties).mock.calls).toEqual([[1, 42], [2, 42]]);
    // 지우기 → 속성 출처 빼기 → 다시 찾기 순서.
    const [remove] = vi.mocked(removeStale).mock.invocationCallOrder;
    const [prune] = vi.mocked(removeTableSourcedProperties).mock.invocationCallOrder;
    expect(remove).toBeLessThan(prune);
    expect(prune).toBeLessThan(vi.mocked(findStale).mock.invocationCallOrder[1]);
  });

  it.each([['노드', leftNode], ['간선', leftEdge]])('다시 찾아 남은 %s가 있으면 clean 이 false', async (_name, left) => {
    vi.mocked(findStale).mockResolvedValueOnce(nothing).mockResolvedValueOnce(left);

    expect(await cleanupDeletedDataset(7, 42, [1])).toEqual([{ ontologyId: 1, clean: false }]);
  });

  it('예외 없이 clean 이 false 면 남은 수만 경고로 남기고 key·값은 싣지 않는다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(removeStale).mockResolvedValueOnce({ ...counts, nodesKept: 3, mergeSkipped: 4, nodesHeld: 5 });
    vi.mocked(findStale).mockResolvedValueOnce(nothing).mockResolvedValueOnce({
      nodes: [{ key: '비밀-노드', revision: '비밀-표시' }, { key: '비밀-노드2', revision: '' }],
      edges: [{ subjectKey: '비밀-주어', type: '비밀-관계', objectKey: '비밀-목적어', subjectRevision: '', objectRevision: '' }],
      properties: [],
    });

    expect(await cleanupDeletedDataset(7, 42, [5])).toEqual([{ ontologyId: 5, clean: false }]);
    expect(warn.mock.calls).toEqual([[
      '[dataset-cleanup] 정리 미완료(datasetId=42, ontologyId=5): 남은 노드=2, 남은 간선=1, nodesKept=3, mergeSkipped=4, 출처를 가릴 수 없는 노드=5',
    ]]);
  });

  it('함께 삭제한 데이터셋을 지우기에 넘긴다 — 없어도 빈 목록을 넘겨 삭제한 데이터셋의 정리임을 알린다', async () => {
    await cleanupDeletedDataset(7, 42, [1], [43]);
    await cleanupDeletedDataset(7, 42, [1]);

    expect(vi.mocked(removeStale).mock.calls).toEqual([
      [1, 42, nothing, undefined, undefined, [43]], [1, 42, nothing, undefined, undefined, []],
    ]);
  });

  it('같은 데이터셋의 정리가 돌고 있으면 새로 시작하지 않고 그 결과를 함께 받는다', async () => {
    let release!: () => void;
    vi.mocked(tableProjectionRuns.stopDataset).mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
    const first = cleanupDeletedDataset(7, 42, [1]);
    const second = cleanupDeletedDataset(7, 42, [1]);
    const otherTenant = cleanupDeletedDataset(8, 42, [1]);
    release();

    expect(await Promise.all([first, second, otherTenant])).toEqual(Array(3).fill([{ ontologyId: 1, clean: true }]));
    expect(vi.mocked(tableProjectionRuns.stopDataset).mock.calls).toEqual([[7, 42], [8, 42]]);
    // 끝난 뒤에는 다시 시작한다.
    await cleanupDeletedDataset(7, 42, [1]);
    expect(tableProjectionRuns.stopDataset).toHaveBeenCalledTimes(3);
  });

  it('clean 이면 로그를 남기지 않는다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await cleanupDeletedDataset(7, 42, [1]);

    expect(warn).not.toHaveBeenCalled();
  });

  it('속성 출처 빼기가 실패하면 그 온톨로지만 clean 이 false 이고 나머지를 이어 정리한다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(removeTableSourcedProperties).mockRejectedValueOnce(new Error('실패'));

    expect(await cleanupDeletedDataset(7, 42, [1, 2]))
      .toEqual([{ ontologyId: 1, clean: false }, { ontologyId: 2, clean: true }]);
    expect(vi.mocked(removeTableSourcedProperties).mock.calls).toEqual([[1, 42], [2, 42]]);
    expect(removedFrom()).toEqual([[1, 42, nothing], [2, 42, nothing]]);
  });

  it('한 온톨로지가 실패해도 나머지를 이어 하고, 로그에 오류 원문을 싣지 않는다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(removeStale).mockRejectedValueOnce(new Error('행값-비밀'));

    expect(await cleanupDeletedDataset(7, 42, [1, 2]))
      .toEqual([{ ontologyId: 1, clean: false }, { ontologyId: 2, clean: true }]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('행값-비밀');
  });

  it('감싼 오류는 안쪽 원인의 종류·코드·위치도 남기고, 원문은 싣지 않는다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const inner = new Neo4jError('행값-비밀', 'Neo.TransientError.Transaction.DeadlockDetected', '50N05', '');
    vi.mocked(removeTableSourcedProperties).mockRejectedValueOnce(new PropertyPruneError(3, inner));

    await cleanupDeletedDataset(7, 42, [1]);

    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toContain('PropertyPruneError');
    expect(logged).toMatch(/cause: Neo4jError code=Neo\.TransientError\.Transaction\.DeadlockDetected\n\s+at /);
    expect(logged).not.toContain('행값-비밀');
  });
});
