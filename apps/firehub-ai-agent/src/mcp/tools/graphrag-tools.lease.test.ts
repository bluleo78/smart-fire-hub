// graphrag_project_table 의 그래프 반영 임대(WD-1833) — 자동 반영과 겹치지 않게 임대를 얻고, 도는 동안 유지하고, 끝에 한 번 닫는다.
// apiClient·Neo4j 는 목, 시간은 가짜 타이머. 투영은 기본이 실물이고 타이밍을 잡아야 하는 시험만 바꿔 낀다.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Neo4jError } from 'neo4j-driver';
import nock from 'nock';

vi.mock('../../graphrag/neo4j-client.js', () => ({ bootstrapConstraints: vi.fn().mockResolvedValue(undefined) }));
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
vi.mock('../../graphrag/relation-reconcile.js', () => ({
  reconcileIngestedEdges: vi.fn().mockResolvedValue({ edgesDeleted: 0, edgesRenamed: 0 }),
}));
vi.mock('../../graphrag/merge-redirects.js', async (importActual) => ({
  ...(await importActual<typeof import('../../graphrag/merge-redirects.js')>()),
  loadMergeRedirects: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock('../../graphrag/table-cleanup.js', async (importActual) => ({
  ...(await importActual<typeof import('../../graphrag/table-cleanup.js')>()),
  findStale: vi.fn(),
  removeStale: vi.fn(),
}));

import { findStale, removeStale } from '../../graphrag/table-cleanup.js';
import { loadTableGraph } from '../../graphrag/loader.js';
import { projectTableDataset, type ProjectTableDeps, type ProjectionSummary } from '../../graphrag/table-projection.js';
import { tableProjectionRuns } from '../../graphrag/table-projection-run.js';
import { registerGraphragTools } from './graphrag-tools.js';
import { FireHubApiClient } from '../api-client.js';

const CLEAN = { nodesDeleted: 0, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0 };
const STALE = { nodes: [{ key: '10:zztest_old', revision: '' }], edges: [], properties: [] };
const BLANKS = { nodes: [], edges: [], properties: [{ key: '10:a', revision: '', type: 'Cause', names: ['p'] }] };
const FIXED_FAILURE = '그래프에 반영하지 못했습니다.';
const ontologyWire = {
  domain: 'd', schemaVersion: 1,
  entities: [{ type: 'Incident', description: '', naming: '', resolution: 'exact', properties: [], id: 10 }],
  relations: [],
};
const mapping = {
  spec: { entities: [{ entityType: 'Incident', nameColumn: 'c', properties: [] }], relations: [] },
  status: 'active', ontologyId: 5,
};
const httpError = (status: number) => Object.assign(new Error(`API 오류 (${status}): x`), { status });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeClient(overrides: Record<string, any> = {}) {
  const client = {
    getDatasetMapping: vi.fn().mockResolvedValue(mapping),
    getOntologyById: vi.fn().mockResolvedValue(ontologyWire),
    queryDatasetData: vi.fn().mockResolvedValue({ rows: [{ c: 'A' }], totalPages: 1 }),
    recordGraphIngest: vi.fn().mockResolvedValue(undefined),
    acquireGraphSyncLease: vi.fn().mockResolvedValue({ token: 'tok' }),
    heartbeatGraphSyncLease: vi.fn().mockResolvedValue(undefined),
    finishGraphSyncLease: vi.fn().mockResolvedValue(undefined),
    withPurpose: vi.fn(function (this: unknown) { return this; }),
    ...overrides,
  };
  return client;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function run(client: any): Promise<any> {
  const safe = (name: string, _d: string, _s: unknown, handler: unknown) => ({ name, handler });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools = registerGraphragTools(client, safe as any, ((d: unknown) => d) as any) as any[];
  return tools.find((t) => t.name === 'graphrag_project_table')!.handler({ datasetId: 900 });
}

const summaryOf = (cleanup: Partial<ProjectionSummary['cleanup']> = {}): ProjectionSummary => ({
  datasetId: 900, rowCount: 1, nodeCount: 1, edgeCount: 0, pageCount: 1,
  reconciled: { deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 },
  cleanup: { ...CLEAN, ...cleanup },
});

/** 투영을 시험이 쥔다 — deps 를 받아 두고 release() 할 때까지 멈춘 뒤 body 를 이어 돌린다. */
function holdProjection(body: (deps: ProjectTableDeps) => Promise<unknown> = async () => {}) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const held: { deps?: ProjectTableDeps } = {};
  vi.mocked(projectTableDataset).mockImplementationOnce(async (deps) => {
    held.deps = deps;
    await gate;
    await body(deps);
    return summaryOf();
  });
  return { held, release: () => release() };
}

const loadOnce = (deps: ProjectTableDeps) =>
  deps.load({ entities: [], relations: [] }, 900, 1, 5 as never);

const sec = (s: number) => vi.advanceTimersByTimeAsync(s * 1000);

describe('graphrag_project_table 그래프 반영 임대 (WD-1833)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.mocked(findStale).mockResolvedValue({ nodes: [], edges: [], properties: [] });
    vi.mocked(removeStale).mockResolvedValue(CLEAN);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('임대를 얻은 뒤에 매핑·온톨로지를 다시 읽어 투영하고, 성공으로 한 번 닫고, 타이머를 남기지 않는다', async () => {
    const client = makeClient();
    await run(client);

    expect(client.acquireGraphSyncLease).toHaveBeenCalledWith(900);
    const leased = client.acquireGraphSyncLease.mock.invocationCallOrder[0];
    expect(client.getDatasetMapping.mock.invocationCallOrder[0]).toBeLessThan(leased);
    expect(client.getDatasetMapping.mock.invocationCallOrder[1]).toBeGreaterThan(leased);
    expect(client.getOntologyById.mock.invocationCallOrder[0]).toBeGreaterThan(leased);
    expect(client.finishGraphSyncLease.mock.calls).toEqual([[900, 'tok', { outcome: 'SUCCESS' }]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  // 연결을 바꾸기 전 온톨로지(WD-1880) — 임대 응답의 목록에서 지금 것을 뺀 나머지를 정리한다.
  it('임대 응답의 graphOntologyIds 중 앞 온톨로지만 정리한다', async () => {
    vi.mocked(findStale).mockImplementation(async (id) => (id === 7 ? STALE : { nodes: [], edges: [], properties: [] }));
    const client = makeClient({
      acquireGraphSyncLease: vi.fn().mockResolvedValue({ token: 'tok', graphOntologyIds: [5, 7] }),
    });
    await run(client);
    expect(vi.mocked(findStale).mock.calls.map((c) => c[0])).toEqual([5, 7]);
    expect(vi.mocked(removeStale).mock.calls.map((c) => c[0])).toEqual([7]);
    expect(client.finishGraphSyncLease.mock.calls).toEqual([[900, 'tok', { outcome: 'SUCCESS' }]]);
  });

  it('임대 뒤 다시 읽은 매핑의 spec 으로 투영한다', async () => {
    const newer = { ...mapping, spec: { entities: [{ entityType: 'Incident', nameColumn: 'd', properties: [] }], relations: [] } };
    const client = makeClient({ getDatasetMapping: vi.fn().mockResolvedValueOnce(mapping).mockResolvedValue(newer) });
    await run(client);
    expect(vi.mocked(projectTableDataset).mock.calls[0][4]).toEqual(newer.spec);
  });

  it('임대 뒤 매핑이 active 가 아니면 투영하지 않고 RETRY 로 닫는다', async () => {
    const client = makeClient({
      getDatasetMapping: vi.fn().mockResolvedValueOnce(mapping).mockResolvedValue({ ...mapping, status: 'draft' }),
    });
    await expect(run(client)).rejects.toThrow('매핑이 active 상태가 아닙니다');
    expect(projectTableDataset).not.toHaveBeenCalled();
    expect(client.finishGraphSyncLease.mock.calls).toEqual([[900, 'tok', { outcome: 'RETRY' }]]);
  });

  it('정리를 미루면 RETRY, 정리에 실패하면 FAILED 와 정해진 문구로 닫는다', async () => {
    vi.mocked(projectTableDataset).mockResolvedValueOnce(summaryOf({ skipped: 'rows_changed' }));
    const retried = makeClient();
    await run(retried);
    expect(retried.finishGraphSyncLease.mock.calls).toEqual([[900, 'tok', { outcome: 'RETRY' }]]);

    vi.mocked(projectTableDataset).mockResolvedValueOnce(summaryOf({ failed: true }));
    const failed = makeClient();
    await run(failed);
    expect(failed.finishGraphSyncLease.mock.calls).toEqual([
      [900, 'tok', { outcome: 'FAILED', error: '사라진 노드·관계나 비운 칸의 옛 값을 정리하지 못했습니다.' }],
    ]);
  });

  it.each([
    ['일반 오류', new Error('secret internal detail'), FIXED_FAILURE],
    ['그래프 저장소 오류', new Neo4jError('secret', 'Neo.X', '50N42', 'secret'), '그래프 저장소 오류로 반영하지 못했습니다.'],
  ])('투영이 %s로 던지면 원문 없이 FAILED 로 한 번 닫는다', async (_n, err, message) => {
    vi.mocked(projectTableDataset).mockRejectedValueOnce(err);
    const client = makeClient();
    await expect(run(client)).rejects.toBe(err);
    expect(client.finishGraphSyncLease.mock.calls).toEqual([[900, 'tok', { outcome: 'FAILED', error: message }]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('온톨로지를 못 읽어도 FAILED 로 한 번 닫는다', async () => {
    const err = new Error('api down');
    const client = makeClient({ getOntologyById: vi.fn().mockRejectedValue(err) });
    await expect(run(client)).rejects.toBe(err);
    expect(client.finishGraphSyncLease.mock.calls).toEqual([[900, 'tok', { outcome: 'FAILED', error: FIXED_FAILURE }]]);
  });

  it('끝내기가 실패해도 결과와 원래 오류는 그대로다', async () => {
    const client = makeClient({ finishGraphSyncLease: vi.fn().mockRejectedValue(new Error('down')) });
    await expect(run(client)).resolves.toMatchObject({ rowCount: 1 });

    const err = new Error('boom');
    vi.mocked(projectTableDataset).mockRejectedValueOnce(err);
    await expect(run(client)).rejects.toBe(err);
  });

  it('409 면 3초 간격으로 다시 얻는다', async () => {
    const client = makeClient({
      acquireGraphSyncLease: vi.fn().mockRejectedValueOnce(httpError(409)).mockRejectedValueOnce(httpError(409))
        .mockResolvedValue({ token: 'tok' }),
    });
    const result = run(client);
    await sec(2);
    expect(client.acquireGraphSyncLease).toHaveBeenCalledTimes(1);
    await sec(4);
    await expect(result).resolves.toMatchObject({ rowCount: 1 });
    expect(client.acquireGraphSyncLease).toHaveBeenCalledTimes(3);
  });

  it('409 가 60초 이어지면 투영하지 않고 already_running 을 돌려주며 이력·끝내기가 없다', async () => {
    const client = makeClient({ acquireGraphSyncLease: vi.fn().mockRejectedValue(httpError(409)) });
    const result = run(client);
    await sec(60);
    await expect(result).resolves.toEqual({
      status: 'already_running', message: '자동 반영이 진행 중입니다. 끝나면 그래프가 최신 상태가 됩니다.',
    });
    expect(client.acquireGraphSyncLease).toHaveBeenCalledTimes(21);
    expect(projectTableDataset).not.toHaveBeenCalled();
    expect(client.recordGraphIngest).not.toHaveBeenCalled();
    expect(client.finishGraphSyncLease).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([404, 403, 500])('임대가 %i 면 기다리지 않고 그 오류를 던진다', async (status) => {
    const err = httpError(status);
    const client = makeClient({ acquireGraphSyncLease: vi.fn().mockRejectedValue(err) });
    await expect(run(client)).rejects.toBe(err);
    expect(client.acquireGraphSyncLease).toHaveBeenCalledTimes(1);
    expect(projectTableDataset).not.toHaveBeenCalled();
    expect(client.finishGraphSyncLease).not.toHaveBeenCalled();
  });

  it('20초마다 처리한 행 수를 실어 심장박동하고 끝나면 멈춘다', async () => {
    const hold = holdProjection();
    const client = makeClient();
    const result = run(client);
    await sec(19);
    expect(client.heartbeatGraphSyncLease).not.toHaveBeenCalled();
    hold.held.deps!.onPageProjected!(200);
    await sec(1);
    expect(client.heartbeatGraphSyncLease).toHaveBeenLastCalledWith(900, 'tok', 200);
    await sec(20);
    expect(client.heartbeatGraphSyncLease).toHaveBeenCalledTimes(2);
    hold.release();
    await result;
    await sec(60);
    expect(client.heartbeatGraphSyncLease).toHaveBeenCalledTimes(2);
  });

  it('앞 심장박동이 끝나지 않으면 겹쳐 보내지 않는다', async () => {
    const hold = holdProjection();
    const client = makeClient({ heartbeatGraphSyncLease: vi.fn().mockReturnValue(new Promise(() => {})) });
    const result = run(client);
    await sec(100);
    expect(client.heartbeatGraphSyncLease).toHaveBeenCalledTimes(1);
    hold.release();
    await result;
  });

  // WD-1833 최종 리뷰 B9: 까닭마다 맞는 문구 — 403·404 는 자동 반영이 이어 간다고 말하지 않는다.
  it.each([
    [409, '임대를 잃어 투영을 멈췄습니다. 자동 반영이 이어서 처리합니다.'],
    [403, '정책'],
    [404, '없어'],
  ])('심장박동 %i 의 중단 문구', async (status, expected) => {
    const hold = holdProjection(loadOnce);
    const client = makeClient({ heartbeatGraphSyncLease: vi.fn().mockRejectedValue(httpError(status)) });
    const result = run(client).catch((e: unknown) => e);
    await sec(20);
    hold.release();
    const err = await result as Error;
    expect(err.message).toContain(expected);
    if (status !== 409) expect(err.message).not.toContain('자동 반영');
  });

  it('임대를 잃은 뒤에는 마무리 맞추기의 온톨로지 재조회도 거부해 그래프에 쓰지 않는다', async () => {
    const hold = holdProjection(async (deps) => { await deps.reconcile!.refetchOntology(); });
    const client = makeClient({ heartbeatGraphSyncLease: vi.fn().mockRejectedValue(httpError(409)) });
    const result = run(client).catch((e: unknown) => e);
    await sec(20);
    hold.release();
    await expect(result).resolves.toMatchObject({ message: expect.stringContaining('임대를 잃') });
    expect(client.getOntologyById).toHaveBeenCalledTimes(1); // 임대 직후의 읽기뿐
  });

  it('임대 뒤 매핑 재조회가 404 면 FAILED 가 아니라 RETRY 로 닫는다', async () => {
    const gone = httpError(404);
    const client = makeClient({ getDatasetMapping: vi.fn().mockResolvedValueOnce(mapping).mockRejectedValue(gone) });
    await expect(run(client)).rejects.toBe(gone);
    expect(projectTableDataset).not.toHaveBeenCalled();
    expect(client.finishGraphSyncLease.mock.calls).toEqual([[900, 'tok', { outcome: 'RETRY' }]]);
  });

  it.each([409, 404, 403])('심장박동이 %i 면 다음 쓰기에서 투영이 멈추고 SUCCESS 로 닫지 않는다', async (status) => {
    const hold = holdProjection(loadOnce);
    const client = makeClient({ heartbeatGraphSyncLease: vi.fn().mockRejectedValue(httpError(status)) });
    const result = run(client).catch((e: unknown) => e);
    await sec(20);
    hold.release();
    await expect(result).resolves.toMatchObject({ message: expect.stringContaining('투영을 멈췄습니다') });
    expect(loadTableGraph).not.toHaveBeenCalled();
    expect(client.finishGraphSyncLease.mock.calls).toEqual([[900, 'tok', { outcome: 'FAILED', error: FIXED_FAILURE }]]);
    expect(client.recordGraphIngest).toHaveBeenCalledWith(900, expect.objectContaining({ status: 'FAILED' }));
  });

  it('잃은 뒤에는 병합 표도 읽지 않는다', async () => {
    const hold = holdProjection(async (deps) => { await deps.loadRedirects!(); });
    const client = makeClient({ heartbeatGraphSyncLease: vi.fn().mockRejectedValue(httpError(409)) });
    const result = run(client).catch((e: unknown) => e);
    await sec(20);
    hold.release();
    await expect(result).resolves.toMatchObject({ message: expect.stringContaining('임대를 잃') });
  });

  it('일시적인 심장박동 실패는 계속하지만, 3분 넘게 성공이 없으면 잃은 것으로 본다', async () => {
    let early!: Promise<unknown>;
    const hold = holdProjection(async (deps) => {
      early = loadOnce(deps);
      await early;
      await new Promise((r) => setTimeout(r, 30_000));
      deps.onPageProjected!(1);
      await loadOnce(deps);
    });
    const client = makeClient({ heartbeatGraphSyncLease: vi.fn().mockRejectedValue(httpError(502)) });
    const result = run(client).catch((e: unknown) => e);
    await sec(160);
    hold.release();
    await sec(30);
    await expect(result).resolves.toMatchObject({ message: expect.stringContaining('임대를 잃') });
    expect(loadTableGraph).toHaveBeenCalledTimes(1);
  });

  it('진행이 5분 없으면 멈추고 그 까닭으로 FAILED 를 남긴다', async () => {
    const hold = holdProjection(loadOnce);
    const client = makeClient();
    const result = run(client).catch((e: unknown) => e);
    await sec(320);
    const beats = client.heartbeatGraphSyncLease.mock.calls.length;
    await sec(60);
    expect(client.heartbeatGraphSyncLease).toHaveBeenCalledTimes(beats); // 멈춘 실행은 임대를 붙들지 않는다
    hold.release();
    await expect(result).resolves.toMatchObject({ message: expect.stringContaining('진행되지') });
    expect(loadTableGraph).not.toHaveBeenCalled();
    expect(client.finishGraphSyncLease.mock.calls).toEqual([
      [900, 'tok', { outcome: 'FAILED', error: '그래프 반영이 오랫동안 진행되지 않아 중단했습니다.' }],
    ]);
  });

  it('삭제 직전에 심장박동으로 임대를 확인한다', async () => {
    vi.mocked(findStale).mockResolvedValue(STALE);
    const client = makeClient();
    await run(client);
    expect(client.heartbeatGraphSyncLease).toHaveBeenCalledTimes(1);
    expect(client.heartbeatGraphSyncLease.mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(removeStale).mock.invocationCallOrder[0]);
  });

  it.each([
    [409, '사라진 노드', STALE], [500, '사라진 노드', STALE], [409, '비운 칸', BLANKS],
  ])('삭제 직전 확인이 %i 면 지우지 않는다(%s)', async (status, _name, found) => {
    vi.mocked(findStale).mockResolvedValue(found);
    const client = makeClient({ heartbeatGraphSyncLease: vi.fn().mockRejectedValue(httpError(status)) });
    const summary = await run(client);
    expect(removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup.failed).toBe(true);
    expect(client.finishGraphSyncLease).toHaveBeenCalledTimes(1);
    expect(client.finishGraphSyncLease.mock.calls[0][2].outcome).toBe('FAILED');
  });

  it('비운 칸을 지우기 직전에 온톨로지를 캐시 없이 다시 읽고, 바뀌었으면 지우지 않고 RETRY 로 닫는다', async () => {
    vi.mocked(findStale).mockResolvedValue(BLANKS);
    const getOntologyById = vi.fn().mockResolvedValueOnce(ontologyWire).mockResolvedValueOnce(ontologyWire)
      .mockResolvedValue({ ...ontologyWire, schemaVersion: 2 });
    const client = makeClient({ getOntologyById });
    const summary = await run(client);
    expect(getOntologyById).toHaveBeenCalledTimes(3);
    expect(getOntologyById).toHaveBeenLastCalledWith(5, { bypassCache: true });
    expect(removeStale).not.toHaveBeenCalled();
    expect(summary.cleanup.skipped).toBe('ontology_changed');
    expect(client.finishGraphSyncLease.mock.calls[0][2].outcome).toBe('RETRY');
    expect(client.recordGraphIngest).toHaveBeenCalledWith(900, expect.objectContaining({ status: 'PARTIAL' }));
  });

  it('비운 칸 후보를 찾는 묶음도 진행으로 치고, 임대를 잃으면 다음 묶음을 조회하지 않는다', async () => {
    let batches = 0;
    vi.mocked(findStale).mockImplementation(async (_o, _d, _w, _u, _b, onBatch) => {
      for (let i = 0; i < 3; i++) {
        batches += 1;
        await new Promise((r) => setTimeout(r, 200_000));
        onBatch!();
      }
      return { nodes: [], edges: [], properties: [] };
    });
    const client = makeClient();
    const result = run(client);
    await sec(390); // 5분이 넘었지만 묶음마다 진행했다
    client.heartbeatGraphSyncLease.mockRejectedValue(httpError(409));
    await sec(30);
    await expect(result).resolves.toMatchObject({ cleanup: { failed: true } });
    expect(batches).toBe(2);
    expect(client.finishGraphSyncLease.mock.calls).toEqual([[900, 'tok', { outcome: 'FAILED', error: FIXED_FAILURE }]]);
  });

  it('정리 묶음 사이에 임대를 잃으면 다음 묶음을 지우지 않는다', async () => {
    vi.mocked(findStale).mockResolvedValue(STALE);
    let batches = 0;
    vi.mocked(removeStale).mockImplementation(async (_o, _d, _s, _b, onBatch) => {
      batches += 1;
      onBatch!();
      await new Promise((r) => setTimeout(r, 20_000));
      onBatch!(); // 둘째 묶음 커밋 — 잃었으면 던져 셋째를 막는다
      batches += 1;
      return CLEAN;
    });
    const client = makeClient({
      heartbeatGraphSyncLease: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(httpError(409)),
    });
    const result = run(client);
    await sec(21);
    await expect(result).resolves.toMatchObject({ cleanup: { failed: true } });
    expect(batches).toBe(1);
  });

  // WD-1880 리뷰 후속 — 멈춘 것은 정리 실패가 아니다.
  it('앞 온톨로지를 찾다 임대를 잃으면 다음 앞 온톨로지를 조회하지 않고 정리 실패 로그도 남기지 않는다', async () => {
    vi.mocked(findStale).mockImplementation(async (id, _d, _w, _u, _b, onBatch) => {
      if (id === 7) await new Promise((r) => setTimeout(r, 20_000));
      onBatch!();
      return { nodes: [], edges: [], properties: [] };
    });
    const client = makeClient({
      acquireGraphSyncLease: vi.fn().mockResolvedValue({ token: 'tok', graphOntologyIds: [5, 7, 8] }),
      heartbeatGraphSyncLease: vi.fn().mockRejectedValue(httpError(409)),
    });
    const result = run(client);
    await sec(21);
    await expect(result).resolves.toMatchObject({ cleanup: { failed: true } });
    expect(vi.mocked(findStale).mock.calls.map((c) => c[0])).toEqual([5, 7]);
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('정리 실패'), expect.anything());
  });
});

// 임대가 넘어왔어도 이 프로세스의 자동 실행이 Neo4j 쓰기에 걸려 있다가 뒤늦게 옛 값을 덮을 수 있다(리뷰 D9).
describe('graphrag_project_table 남은 자동 실행 멈추기 (WD-1833)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.mocked(findStale).mockResolvedValue({ nodes: [], edges: [], properties: [] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('임대를 얻은 뒤 멈출 때까지 기다렸다가 투영하고, 그동안에도 심장박동한다', async () => {
    let stopped!: () => void;
    const stop = vi.spyOn(tableProjectionRuns, 'stopDataset').mockReturnValue(new Promise((r) => { stopped = r; }));
    const client = makeClient({ tenantId: 3 });
    const result = run(client);
    await sec(280);
    expect(stop.mock.calls).toEqual([[3, 900]]);
    expect(stop.mock.invocationCallOrder[0]).toBeGreaterThan(client.acquireGraphSyncLease.mock.invocationCallOrder[0]);
    expect(client.heartbeatGraphSyncLease).toHaveBeenCalledTimes(14);
    expect(client.getDatasetMapping).toHaveBeenCalledTimes(1); // 멈춘 뒤에 다시 읽는다
    expect(projectTableDataset).not.toHaveBeenCalled();
    stopped();
    await expect(result).resolves.toMatchObject({ rowCount: 1 });
    expect(client.finishGraphSyncLease.mock.calls).toEqual([[900, 'tok', { outcome: 'SUCCESS' }]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('5분이 지나도 멈추지 않으면 투영하지 않고 진행 없음으로 닫는다', async () => {
    vi.spyOn(tableProjectionRuns, 'stopDataset').mockReturnValue(new Promise(() => {}));
    const client = makeClient({ tenantId: 3 });
    const result = run(client).catch((e: unknown) => e);
    await sec(320);
    await expect(result).resolves.toMatchObject({ message: expect.stringContaining('진행되지') });
    expect(projectTableDataset).not.toHaveBeenCalled();
    expect(client.finishGraphSyncLease.mock.calls).toEqual([
      [900, 'tok', { outcome: 'FAILED', error: '그래프 반영이 오랫동안 진행되지 않아 중단했습니다.' }],
    ]);
  });

  it('임대를 얻지 못하면 자동 실행을 멈추지 않는다', async () => {
    const stop = vi.spyOn(tableProjectionRuns, 'stopDataset');
    const client = makeClient({ tenantId: 3, acquireGraphSyncLease: vi.fn().mockRejectedValue(httpError(409)) });
    const result = run(client);
    await sec(60);
    await expect(result).resolves.toMatchObject({ status: 'already_running' });
    expect(stop).not.toHaveBeenCalled();
  });

  it('share 클라이언트도 요청의 테넌트를 안다', () => {
    expect(new FireHubApiClient('http://localhost:8080', 'token', 1, 7).withPurpose('share').tenantId).toBe(7);
  });
});

// 임대 뒤 온톨로지 읽기(최종 리뷰 B3) — 실제 클라이언트의 5분 캐시에 옛 문서가 있어도 지금 것을 읽어야 한다.
describe('graphrag_project_table 온톨로지 캐시 우회 (WD-1833)', () => {
  const BASE = 'http://localhost:8080/api/v1';

  beforeEach(() => { vi.clearAllMocks(); nock.cleanAll(); });
  afterEach(() => nock.cleanAll());

  it('같은 도구를 다시 부르면 캐시가 아니라 새로 읽은 온톨로지로 투영한다', async () => {
    const api = nock(BASE)
      .get('/datasets/900/mapping').times(4).reply(200, mapping)
      .post('/datasets/900/graph-sync/lease').times(2).reply(200, { token: 'tok' })
      .post('/datasets/900/graph-sync/lease/tok/finish').times(2).reply(204)
      .post('/datasets/900/graph-ingests').times(2).reply(201)
      .get('/ontology/5').reply(200, ontologyWire)
      .get('/ontology/5').reply(200, { ...ontologyWire, schemaVersion: 2 });
    const versions: number[] = [];
    vi.mocked(projectTableDataset).mockImplementationOnce(async (_d, _id, ontology) => {
      versions.push(ontology.schemaVersion);
      return summaryOf();
    }).mockImplementationOnce(async (_d, _id, ontology) => {
      versions.push(ontology.schemaVersion);
      return summaryOf();
    });
    const safe = (name: string, _d: string, _s: unknown, handler: unknown) => ({ name, handler });
    const client = new FireHubApiClient(BASE, 'token', 1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools = registerGraphragTools(client, safe as any, ((d: unknown) => d) as any) as any[];
    const tool = tools.find((t) => t.name === 'graphrag_project_table')!;

    await tool.handler({ datasetId: 900 });
    await tool.handler({ datasetId: 900 });

    expect(versions).toEqual([1, 2]);
    expect(api.pendingMocks().filter((m) => m.includes('/ontology/'))).toEqual([]);
  });
});

