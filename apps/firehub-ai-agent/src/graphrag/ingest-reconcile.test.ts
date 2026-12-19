// reconcileAfterWrite 단위 테스트 — 적재 끝에 온톨로지를 다시 읽어 스키마 버전이 바뀐 경우에만 맞추는지 검증한다.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { reconcileAfterWrite, ReconcileDeps } from './ingest-reconcile.js';
import type { Ontology } from './ontology.js';

// 다시 읽은 온톨로지 — schemaVersion 만 의미 있다.
function ontologyOf(schemaVersion: number): Ontology {
  return { domain: 'd', schemaVersion, entities: [], relations: [] };
}

function mkDeps(over: Partial<ReconcileDeps> = {}): ReconcileDeps {
  return {
    refetchOntology: vi.fn().mockResolvedValue(ontologyOf(3)),
    reconcile: vi.fn().mockResolvedValue({ deleted: 2, renamed: 1 }),
    ...over,
  };
}

describe('reconcileAfterWrite', () => {
  afterEach(() => vi.restoreAllMocks());

  it('스키마 버전이 같으면 맞추지 않고 {0,0} 을 돌려준다', async () => {
    const deps = mkDeps();
    const out = await reconcileAfterWrite(deps, ['1:가'], 3, 'ingest');
    expect(out).toEqual({ deleted: 0, renamed: 0 });
    expect(deps.refetchOntology).toHaveBeenCalledTimes(1);
    expect(deps.reconcile).not.toHaveBeenCalled();
  });

  it('스키마 버전이 다르면 적재한 key 와 새 온톨로지로 한 번 맞추고 결과를 그대로 돌려준다', async () => {
    const fresh = ontologyOf(4);
    const deps = mkDeps({ refetchOntology: vi.fn().mockResolvedValue(fresh) });
    const out = await reconcileAfterWrite(deps, new Set(['1:가', '12:나']), 3, 'ingest');
    expect(out).toEqual({ deleted: 2, renamed: 1 });
    expect(deps.reconcile).toHaveBeenCalledTimes(1);
    expect(deps.reconcile).toHaveBeenCalledWith(['1:가', '12:나'], fresh);
  });

  it('온톨로지 재조회가 실패하면 경고를 남기고 failed 를 표시한다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = new Error('api down');
    const deps = mkDeps({ refetchOntology: vi.fn().mockRejectedValue(err) });
    const out = await reconcileAfterWrite(deps, ['1:가'], 3, 'ingest');
    expect(out).toEqual({ deleted: 0, renamed: 0, failed: true });
    expect(deps.reconcile).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[ingest] 적재 마무리 맞추기 — 온톨로지 재조회 실패(무시하고 계속):', err);
  });

  it('맞추기가 실패하면 경고를 남기고 failed 를 표시한다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = mkDeps({
      refetchOntology: vi.fn().mockResolvedValue(ontologyOf(9)),
      reconcile: vi.fn().mockRejectedValue(new Error('neo4j down')),
    });
    const out = await reconcileAfterWrite(deps, ['1:가'], 3, 'project-table');
    expect(out).toEqual({ deleted: 0, renamed: 0, failed: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('[project-table]');
  });

  it('deps 가 없으면 아무것도 하지 않고 {0,0}', async () => {
    expect(await reconcileAfterWrite(undefined, ['1:가'], 3, 'ingest')).toEqual({ deleted: 0, renamed: 0 });
  });
});
