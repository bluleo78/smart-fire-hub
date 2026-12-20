// reconcileAfterWrite 단위 테스트 — 적재 끝에 온톨로지를 다시 읽어 스키마 버전이 바뀐 경우에만 맞추는지 검증한다.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { reconcileAfterWrite, ReconcileDeps } from './ingest-reconcile.js';
import type { Ontology } from './ontology.js';
import type { WrittenEdge } from './relation-reconcile.js';

// 이번 적재가 쓴 간선 — relationId 가 있는 간선과 없는(옛 정의) 간선.
const EDGES: WrittenEdge[] = [
  { subjectKey: '1:가', type: '담당', objectKey: '2:나', relationId: 10 },
  { subjectKey: '1:가', type: '관리', objectKey: '2:다' },
];

// 다시 읽은 온톨로지 — schemaVersion 만 의미 있다.
function ontologyOf(schemaVersion: number): Ontology {
  return { domain: 'd', schemaVersion, entities: [], relations: [] };
}

function mkDeps(over: Partial<ReconcileDeps> = {}): ReconcileDeps {
  return {
    refetchOntology: vi.fn().mockResolvedValue(ontologyOf(3)),
    reconcile: vi.fn().mockResolvedValue({ deleted: 2, renamed: 1 }),
    reconcileEdges: vi.fn().mockResolvedValue({ edgesDeleted: 4, edgesRenamed: 3 }),
    ...over,
  };
}

describe('reconcileAfterWrite', () => {
  afterEach(() => vi.restoreAllMocks());

  it('스키마 버전이 같으면 노드·간선 모두 맞추지 않고 0 을 돌려준다', async () => {
    const deps = mkDeps();
    const out = await reconcileAfterWrite(deps, ['1:가'], EDGES, 3, 'ingest');
    expect(out).toEqual({ deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 });
    expect(deps.refetchOntology).toHaveBeenCalledTimes(1);
    expect(deps.reconcile).not.toHaveBeenCalled();
    expect(deps.reconcileEdges).not.toHaveBeenCalled();
  });

  it('스키마 버전이 다르면 노드와 간선을 각각 한 번 맞추고 건수를 합쳐 돌려준다', async () => {
    const fresh = ontologyOf(4);
    const deps = mkDeps({ refetchOntology: vi.fn().mockResolvedValue(fresh) });
    const out = await reconcileAfterWrite(deps, new Set(['1:가', '12:나']), new Map(EDGES.map((e) => [e.objectKey, e])).values(), 3, 'ingest');
    expect(out).toEqual({ deleted: 2, renamed: 1, edgesDeleted: 4, edgesRenamed: 3 });
    expect(deps.reconcile).toHaveBeenCalledTimes(1);
    expect(deps.reconcile).toHaveBeenCalledWith(['1:가', '12:나'], fresh);
    expect(deps.reconcileEdges).toHaveBeenCalledTimes(1);
    expect(deps.reconcileEdges).toHaveBeenCalledWith(EDGES, fresh);
  });

  it('간선 맞추기가 던지면 failed 를 표시하되 노드 건수는 보존한다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = mkDeps({ reconcileEdges: vi.fn().mockRejectedValue(new Error('neo4j down')) });
    const out = await reconcileAfterWrite(deps, ['1:가'], EDGES, 2, 'ingest');
    expect(out).toEqual({ deleted: 2, renamed: 1, edgesDeleted: 0, edgesRenamed: 0, failed: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('[ingest]');
  });

  it('간선 맞추기가 failed 를 돌려주면(묶음 도중 실패) 그때까지의 건수와 함께 failed 를 싣는다', async () => {
    const deps = mkDeps({ reconcileEdges: vi.fn().mockResolvedValue({ edgesDeleted: 1, edgesRenamed: 0, failed: true }) });
    const out = await reconcileAfterWrite(deps, ['1:가'], EDGES, 2, 'ingest');
    expect(out).toEqual({ deleted: 2, renamed: 1, edgesDeleted: 1, edgesRenamed: 0, failed: true });
  });

  it('노드 맞추기가 던져도 간선 맞추기는 시도하고 건수를 살린다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = mkDeps({ reconcile: vi.fn().mockRejectedValue(new Error('neo4j down')) });
    const out = await reconcileAfterWrite(deps, ['1:가'], EDGES, 2, 'ingest');
    expect(deps.reconcileEdges).toHaveBeenCalledTimes(1);
    expect(out).toEqual({ deleted: 0, renamed: 0, edgesDeleted: 4, edgesRenamed: 3, failed: true });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('reconcileEdges 가 없는 deps(옛 호출부)는 간선 맞추기를 건너뛰고 노드만 맞춘다', async () => {
    const deps = mkDeps({ reconcileEdges: undefined });
    const out = await reconcileAfterWrite(deps, ['1:가'], EDGES, 2, 'ingest');
    expect(out).toEqual({ deleted: 2, renamed: 1, edgesDeleted: 0, edgesRenamed: 0 });
  });

  it('온톨로지 재조회가 실패하면 경고를 남기고 failed 를 표시한다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = new Error('api down');
    const deps = mkDeps({ refetchOntology: vi.fn().mockRejectedValue(err) });
    const out = await reconcileAfterWrite(deps, ['1:가'], EDGES, 3, 'ingest');
    expect(out).toEqual({ deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0, failed: true });
    expect(deps.reconcile).not.toHaveBeenCalled();
    expect(deps.reconcileEdges).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[ingest] 적재 마무리 맞추기 — 온톨로지 재조회 실패(무시하고 계속):', err);
  });

  it('맞추기가 실패하면 경고를 남기고 failed 를 표시한다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = mkDeps({
      refetchOntology: vi.fn().mockResolvedValue(ontologyOf(9)),
      reconcile: vi.fn().mockRejectedValue(new Error('neo4j down')),
    });
    const out = await reconcileAfterWrite(deps, ['1:가'], EDGES, 3, 'project-table');
    // 노드 맞추기가 실패해도 간선 맞추기는 돌아 그 건수는 살아 있다.
    expect(out).toEqual({ deleted: 0, renamed: 0, edgesDeleted: 4, edgesRenamed: 3, failed: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('[project-table]');
  });

  it('deps 가 없으면 아무것도 하지 않고 0', async () => {
    expect(await reconcileAfterWrite(undefined, ['1:가'], EDGES, 3, 'ingest'))
      .toEqual({ deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 });
  });
});
