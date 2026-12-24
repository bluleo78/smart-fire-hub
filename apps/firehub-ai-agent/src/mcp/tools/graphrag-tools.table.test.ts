// graphrag_project_table 툴 단위 테스트 — apiClient·Neo4j를 모킹해 흐름(active 게이트, 투영, 기록)을 검증.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../graphrag/neo4j-client.js', () => ({ bootstrapConstraints: vi.fn().mockResolvedValue(undefined) }));
// projectTableDataset 는 기본적으로 실물을 쓰되(importActual), 실패 테스트에서만 mockImplementationOnce 로 바꾼다.
vi.mock('../../graphrag/table-projection.js', async (importActual) => {
  const actual = await importActual<typeof import('../../graphrag/table-projection.js')>();
  return { ...actual, projectTableDataset: vi.fn(actual.projectTableDataset) };
});
// 정정값 이름 옮기기(WD-1912)는 Neo4j 접근이라 목 — 실동작은 corrected-rename.integration.test.ts 가 본다.
vi.mock('../../graphrag/corrected-rename.js', () => ({ moveRenamedCorrections: vi.fn().mockResolvedValue(0) }));
vi.mock('../../graphrag/loader.js', () => ({
  loadGraph: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
  loadTableGraph: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
}));

vi.mock('../../graphrag/entity-type-nodes.js', () => ({
  reconcileIngestedNodes: vi.fn().mockResolvedValue({ deleted: 0, renamed: 0 }),
}));
// 간선 맞추기(WD-1672)는 스텁 — Neo4j 를 건드리지 않고 배선만 본다.
vi.mock('../../graphrag/relation-reconcile.js', () => ({
  reconcileIngestedEdges: vi.fn().mockResolvedValue({ edgesDeleted: 0, edgesRenamed: 0 }),
}));

// 정리(WD-1832)의 Neo4j 질의는 스텁 — edgeIdsOf 는 투영이 쓰므로 실물을 둔다.
vi.mock('../../graphrag/merge-redirects.js', async (importActual) => ({
  ...(await importActual<typeof import('../../graphrag/merge-redirects.js')>()),
  loadMergeRedirects: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock('../../graphrag/table-cleanup.js', async (importActual) => ({
  ...(await importActual<typeof import('../../graphrag/table-cleanup.js')>()),
  findStale: vi.fn().mockResolvedValue({ nodes: [], edges: [], properties: [] }),
  removeStale: vi.fn().mockResolvedValue({ nodesDeleted: 0, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0 }),
}));

import { findStale, removeStale } from '../../graphrag/table-cleanup.js';
import { loadMergeRedirects } from '../../graphrag/merge-redirects.js';
import { entityKey } from '../../graphrag/resolver.js';
import { reconcileIngestedNodes } from '../../graphrag/entity-type-nodes.js';
import { reconcileIngestedEdges } from '../../graphrag/relation-reconcile.js';
import { loadTableGraph } from '../../graphrag/loader.js';
import { registerGraphragTools } from './graphrag-tools.js';
import { projectTableDataset } from '../../graphrag/table-projection.js';

// 최소 safeTool/jsonResult 스텁 — safeTool은 핸들러를 그대로 노출, jsonResult는 data를 반환.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const safeTool = (name: string, _d: string, _s: unknown, handler: (a: any) => Promise<any>) => ({ name, handler });
const jsonResult = (data: unknown) => data;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function findTool(apiClient: any) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools = registerGraphragTools(apiClient, safeTool as any, jsonResult as any) as any[];
  return tools.find((t) => t.name === 'graphrag_project_table')!;
}

// deserializeOntology가 통과하도록 최소 온톨로지 wire(엔티티 id 필수).
const ontologyWire = {
  domain: 'd', schemaVersion: 1,
  entities: [{ type: 'Incident', description: '', naming: '', resolution: 'exact', properties: [], id: 10 }],
  relations: [],
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function baseClient(overrides: Partial<any> = {}) {
  return {
    getDatasetMapping: vi.fn().mockResolvedValue({
      spec: { entities: [{ entityType: 'Incident', nameColumn: 'c', properties: [] }], relations: [] },
      status: 'active', ontologyId: 5,
    }),
    getOntologyById: vi.fn().mockResolvedValue(ontologyWire),
    queryDatasetData: vi.fn().mockResolvedValue({ rows: [{ c: 'A' }], totalPages: 1 }),
    recordGraphIngest: vi.fn().mockResolvedValue(undefined),
    // WD-1833: 투영은 그래프 반영 임대를 얻고 돈다(임대 동작은 graphrag-tools.lease.test.ts).
    acquireGraphSyncLease: vi.fn().mockResolvedValue({ token: 'tok' }),
    heartbeatGraphSyncLease: vi.fn().mockResolvedValue(undefined),
    finishGraphSyncLease: vi.fn().mockResolvedValue(undefined),
    // S3: 적재·추론 도구는 등록 시 withPurpose('share') 클라이언트를 만든다 — 목은 자기 자신을 돌려준다.
    withPurpose: vi.fn(function (this: unknown) {
      return this;
    }),
    ...overrides,
  };
}

describe('graphrag_project_table', () => {
  beforeEach(() => vi.clearAllMocks());

  it('active 매핑을 바인딩 온톨로지로 투영하고 이력을 기록한다', async () => {
    const client = baseClient();
    const summary = await findTool(client).handler({ datasetId: 900 });
    expect(client.getOntologyById).toHaveBeenCalledWith(5, { bypassCache: true }); // 바인딩 온톨로지(id=1 아님)
    expect(summary.rowCount).toBe(1);
    expect(client.recordGraphIngest).toHaveBeenCalledTimes(1);
  });

  it('매핑이 active가 아니면 투영하지 않고 에러', async () => {
    const client = baseClient({
      getDatasetMapping: vi.fn().mockResolvedValue({ spec: { entities: [], relations: [] }, status: 'draft', ontologyId: 5 }),
    });
    await expect(findTool(client).handler({ datasetId: 900 })).rejects.toThrow();
    expect(client.queryDatasetData).not.toHaveBeenCalled();
    // 사전 조건 실패는 투영 시도가 아니므로 FAILED 이력을 남기지 않는다.
    expect(client.recordGraphIngest).not.toHaveBeenCalled();
  });

  it('표 투영이 도중에 던지면 FAILED 이력을 share 클라이언트로 남기고 원래 오류를 다시 던진다', async () => {
    const err = new Error('neo4j down');
    // 3행 페이지를 읽고 load 1회(엔티티 키 2개·관계 1개)를 성공해 그 쪽을 마친 뒤 던진다.
    vi.mocked(projectTableDataset).mockImplementationOnce(async (deps, datasetId, ontology, ontologyId) => {
      await deps.fetchRows(datasetId, 0, 200);
      await deps.load(
        { entities: [{ key: 'a' }, { key: 'b' }], relations: [{ subjectKey: 'a', type: 'R', objectKey: 'b' }] } as never,
        datasetId, ontology.schemaVersion, ontologyId,
      );
      deps.onPageProjected?.(3);
      throw err;
    });
    const share = baseClient({
      queryDatasetData: vi.fn().mockResolvedValue({ rows: [{ c: 'A' }, { c: 'B' }, { c: 'C' }], totalPages: 1 }),
    });
    const chatReject = () => vi.fn().mockRejectedValue(new Error('채팅 클라이언트로 쓰면 안 된다'));
    const client = baseClient({ recordGraphIngest: chatReject(), withPurpose: vi.fn().mockReturnValue(share) });

    await expect(findTool(client).handler({ datasetId: 900 })).rejects.toBe(err);
    expect(share.recordGraphIngest).toHaveBeenCalledTimes(1);
    expect(share.recordGraphIngest).toHaveBeenCalledWith(900, {
      schemaVersionAtIngest: 1, chunkCount: 3, nodeCount: 2, edgeCount: 1,
      extractionFailures: 0, status: 'FAILED',
    });
    expect(client.recordGraphIngest).not.toHaveBeenCalled();
  });

  // WD-1664 리뷰 후속: 읽었지만 load 가 실패한 쪽의 행은 FAILED 이력 행 수(chunkCount)에 넣지 않는다.
  it('둘째 쪽 load 가 실패하면 첫 쪽의 행만 FAILED 이력 행 수로 센다', async () => {
    const err = new Error('neo4j down');
    vi.mocked(loadTableGraph).mockResolvedValueOnce({ nodes: 2, relations: 0 }).mockRejectedValueOnce(err);
    const client = baseClient({
      queryDatasetData: vi.fn()
        .mockResolvedValueOnce({ rows: [{ c: 'A' }, { c: 'B' }], totalPages: 2 })
        .mockResolvedValueOnce({ rows: [{ c: 'C' }, { c: 'D' }, { c: 'E' }], totalPages: 2 }),
    });

    await expect(findTool(client).handler({ datasetId: 900 })).rejects.toBe(err);
    expect(client.recordGraphIngest).toHaveBeenCalledWith(900, expect.objectContaining({
      chunkCount: 2, nodeCount: 2, status: 'FAILED',
    }));
  });

  it('엔티티가 없어 load 를 건너뛴 쪽의 행은 투영을 마친 것으로 센다', async () => {
    const err = new Error('neo4j down');
    vi.mocked(loadTableGraph).mockRejectedValueOnce(err);
    const client = baseClient({
      queryDatasetData: vi.fn()
        // 첫 쪽: 이름 컬럼(c)이 비어 엔티티가 없다 → load 를 부르지 않는다.
        .mockResolvedValueOnce({ rows: [{ c: '' }, { c: null }], totalPages: 2 })
        .mockResolvedValueOnce({ rows: [{ c: 'A' }], totalPages: 2 }),
    });

    await expect(findTool(client).handler({ datasetId: 900 })).rejects.toBe(err);
    expect(vi.mocked(loadTableGraph)).toHaveBeenCalledTimes(1);
    expect(client.recordGraphIngest).toHaveBeenCalledWith(900, expect.objectContaining({
      chunkCount: 2, nodeCount: 0, edgeCount: 0, status: 'FAILED',
    }));
  });

  it('FAILED 이력 기록이 실패해도 원래 투영 오류를 던진다', async () => {
    const err = new Error('neo4j down');
    vi.mocked(projectTableDataset).mockRejectedValueOnce(err);
    const client = baseClient({ recordGraphIngest: vi.fn().mockRejectedValue(new Error('api down')) });
    // 기록 실패 경고는 남되 테스트 출력을 어지럽히지 않게 가로채 확인한다.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(findTool(client).handler({ datasetId: 900 })).rejects.toBe(err);
    expect(client.recordGraphIngest).toHaveBeenCalledTimes(1); // 기록을 시도했지만 실패는 삼켜졌다
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  // S3(WD-39) §4.3: 투영 결과는 공유 그래프로 간다 — 매핑·온톨로지·행 읽기와 이력 기록이 전부 share 목적 클라이언트로
  // 가야 api 가 SHARE 판정을 더한다. 채팅 클라이언트로 되돌리면(SHARE 판정 누락 = fail-open) 아래 reject 목이 잡는다.
  it('매핑·온톨로지·행 읽기와 이력 기록을 share 목적 클라이언트로만 한다', async () => {
    const share = baseClient();
    const chatReject = () => vi.fn().mockRejectedValue(new Error('채팅 클라이언트로 읽으면 안 된다'));
    const client = baseClient({
      getDatasetMapping: chatReject(),
      getOntologyById: chatReject(),
      queryDatasetData: chatReject(),
      recordGraphIngest: chatReject(),
      withPurpose: vi.fn().mockReturnValue(share),
    });
    const summary = await findTool(client).handler({ datasetId: 900 });
    expect(client.withPurpose).toHaveBeenCalledWith('share');
    expect(share.getDatasetMapping).toHaveBeenCalledWith(900);
    expect(share.getOntologyById).toHaveBeenCalledWith(5, { bypassCache: true });
    expect(share.queryDatasetData).toHaveBeenCalledWith(900, expect.objectContaining({ includeTotalCount: true }));
    expect(share.recordGraphIngest).toHaveBeenCalledTimes(1);
    expect(summary.rowCount).toBe(1);
    expect(client.getDatasetMapping).not.toHaveBeenCalled();
    expect(client.getOntologyById).not.toHaveBeenCalled();
    expect(client.queryDatasetData).not.toHaveBeenCalled();
    expect(client.recordGraphIngest).not.toHaveBeenCalled();
  });

  it('이력 기록 실패는 무시하고 summary를 반환한다', async () => {
    const client = baseClient({ recordGraphIngest: vi.fn().mockRejectedValue(new Error('down')) });
    const summary = await findTool(client).handler({ datasetId: 900 });
    expect(summary.rowCount).toBe(1);
  });

  // WD-1657: 투영이 끝나면 온톨로지를 캐시 없이 다시 읽고, 스키마 버전이 바뀌었으면 투영한 노드를 맞춘다.
  it('투영 뒤 온톨로지를 캐시 우회로 다시 읽고, 버전이 올랐으면 투영 노드 key 로 맞춘다', async () => {
    const bumpedWire = {
      ...ontologyWire, schemaVersion: 2,
      entities: [{ ...ontologyWire.entities[0], type: 'Event' }],
    };
    vi.mocked(reconcileIngestedNodes).mockResolvedValueOnce({ deleted: 1, renamed: 4 });
    vi.mocked(reconcileIngestedEdges).mockResolvedValueOnce({ edgesDeleted: 2, edgesRenamed: 3 });
    const client = baseClient({
      getOntologyById: vi.fn().mockResolvedValueOnce(ontologyWire).mockResolvedValueOnce(bumpedWire),
    });
    const summary = await findTool(client).handler({ datasetId: 900 });

    expect(client.getOntologyById).toHaveBeenNthCalledWith(2, 5, { bypassCache: true });
    expect(reconcileIngestedNodes).toHaveBeenCalledTimes(1);
    const [id, keys, current] = vi.mocked(reconcileIngestedNodes).mock.calls[0];
    expect(id).toBe(5);
    expect(keys).toEqual([entityKey(10, 'A')]);
    expect(current.entities[0].type).toBe('Event');
    // WD-1672: 간선 맞추기도 같은 검증된 온톨로지 id·지금 온톨로지로 불린다.
    expect(reconcileIngestedEdges).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reconcileIngestedEdges).mock.calls[0][0]).toBe(5);
    expect(summary.reconciled).toEqual({ deleted: 1, renamed: 4, edgesDeleted: 2, edgesRenamed: 3 });
  });

  it('버전이 그대로면 맞추지 않고 reconciled 는 모두 0', async () => {
    const client = baseClient();
    const summary = await findTool(client).handler({ datasetId: 900 });
    expect(reconcileIngestedNodes).not.toHaveBeenCalled();
    expect(reconcileIngestedEdges).not.toHaveBeenCalled();
    expect(summary.reconciled).toEqual({ deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 });
  });

  // WD-1657: 맞추기가 실패하면 결과에 failed 가 실리고 투영 이력은 PARTIAL 이다.
  it('맞추기가 실패하면 reconciled.failed 를 싣고 이력을 PARTIAL 로 남긴다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(reconcileIngestedNodes).mockRejectedValueOnce(new Error('neo4j down'));
    const client = baseClient({
      getOntologyById: vi.fn().mockResolvedValueOnce(ontologyWire).mockResolvedValueOnce({ ...ontologyWire, schemaVersion: 2 }),
    });
    const summary = await findTool(client).handler({ datasetId: 900 });
    expect(summary.reconciled).toEqual({ deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0, failed: true });
    expect(client.recordGraphIngest).toHaveBeenCalledWith(900, expect.objectContaining({ status: 'PARTIAL' }));
    warn.mockRestore();
  });

  // WD-1832: 정리까지 끝나면 SUCCESS, 도구는 검증된 온톨로지 id·데이터셋 id 로 정리한다.
  it('사라진 것을 정리하고 정리 수를 싣고 이력을 SUCCESS 로 남긴다', async () => {
    const counts = { nodesDeleted: 1, nodesDetached: 0, nodesKept: 0, edgesDeleted: 2, edgesDetached: 0 };
    const stale = { nodes: [{ key: '10:zztest_old', revision: '' }], edges: [], properties: [] };
    vi.mocked(findStale).mockResolvedValueOnce(stale);
    vi.mocked(removeStale).mockResolvedValueOnce(counts);
    const client = baseClient();
    const summary = await findTool(client).handler({ datasetId: 900 });

    expect(loadMergeRedirects).toHaveBeenCalledWith(5);
    expect(findStale).toHaveBeenCalledWith(
      5, 900, expect.anything(), expect.anything(), undefined, expect.any(Function), expect.any(Map),
    );
    // 찾고 지우는 묶음마다 임대를 확인하는 콜백을 넘긴다(WD-1833).
    expect(removeStale).toHaveBeenCalledWith(5, 900, stale, undefined, expect.any(Function));
    expect(summary.cleanup).toEqual(counts);
    expect(client.recordGraphIngest).toHaveBeenCalledWith(900, expect.objectContaining({ status: 'SUCCESS' }));
  });

  it('정리하는 동안 병합이 끼어 건너뛴 것이 있으면 이력을 PARTIAL 로 남긴다', async () => {
    vi.mocked(findStale).mockResolvedValueOnce({ nodes: [{ key: '10:zztest_old', revision: '' }], edges: [], properties: [] });
    vi.mocked(removeStale).mockResolvedValueOnce({
      nodesDeleted: 0, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0, mergeSkipped: 1,
    });
    const client = baseClient();
    const summary = await findTool(client).handler({ datasetId: 900 });

    expect(summary.cleanup.mergeSkipped).toBe(1);
    expect(client.recordGraphIngest).toHaveBeenCalledWith(900, expect.objectContaining({ status: 'PARTIAL' }));
  });

  it('정리가 실패하면 cleanup.failed 를 싣고 이력을 PARTIAL 로 남긴다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(findStale).mockRejectedValueOnce(new Error('neo4j down'));
    const client = baseClient();
    const summary = await findTool(client).handler({ datasetId: 900 });

    expect(summary.cleanup.failed).toBe(true);
    expect(client.recordGraphIngest).toHaveBeenCalledWith(900, expect.objectContaining({ status: 'PARTIAL' }));
    warn.mockRestore();
  });

  it('투영 도중 표가 바뀌면 cleanup.skipped 를 싣고 이력을 PARTIAL 로 남긴다', async () => {
    vi.mocked(findStale).mockResolvedValueOnce({ nodes: [{ key: '10:zztest_old', revision: '' }], edges: [], properties: [] });
    const client = baseClient({
      queryDatasetData: vi.fn()
        .mockResolvedValueOnce({ rows: [{ c: 'A' }], totalPages: 1 })
        .mockResolvedValueOnce({ rows: [{ c: 'B' }], totalPages: 1 }),
    });
    const summary = await findTool(client).handler({ datasetId: 900 });

    expect(summary.cleanup.skipped).toBe('rows_changed');
    expect(removeStale).not.toHaveBeenCalled();
    expect(client.recordGraphIngest).toHaveBeenCalledWith(900, expect.objectContaining({ status: 'PARTIAL' }));
  });

  // 투영하는 동안 매핑이 바뀌거나 없어지면(404) 옛 매핑 기준으로 지우지 않는다.
  it.each([
    ['바뀌면', () => Promise.resolve({ spec: { entities: [], relations: [] }, status: 'active', ontologyId: 5 })],
    ['없어지면', () => Promise.reject(Object.assign(new Error('not found'), { status: 404 }))],
  ])('투영 도중 매핑이 %s cleanup.skipped=mapping_changed 로 이력을 PARTIAL 로 남긴다', async (_name, latest) => {
    vi.mocked(findStale).mockResolvedValueOnce({ nodes: [{ key: '10:zztest_old', revision: '' }], edges: [], properties: [] });
    const client = baseClient();
    const first = await client.getDatasetMapping();
    client.getDatasetMapping = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(first).mockImplementationOnce(latest);
    const summary = await findTool(client).handler({ datasetId: 900 });

    expect(summary.cleanup.skipped).toBe('mapping_changed');
    expect(removeStale).not.toHaveBeenCalled();
    expect(client.recordGraphIngest).toHaveBeenCalledWith(900, expect.objectContaining({ status: 'PARTIAL' }));
  });
});
