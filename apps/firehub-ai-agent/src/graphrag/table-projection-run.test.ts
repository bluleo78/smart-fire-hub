// 표 투영 실행(WD-1833) 단위 테스트 — Neo4j 접근은 목, 투영 로직(projectTableDataset)은 실물이다.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./neo4j-client.js', () => ({ bootstrapConstraints: vi.fn(), getSession: vi.fn() }));
// 정정값 이름 옮기기(WD-1912)는 Neo4j 접근이라 목 — 실동작은 corrected-rename.integration.test.ts 가 본다.
vi.mock('./corrected-rename.js', () => ({ moveRenamedCorrections: vi.fn().mockResolvedValue(0) }));
vi.mock('./loader.js', () => ({ loadTableGraph: vi.fn() }));
vi.mock('./merge-redirects.js', async (orig) => ({
  ...(await orig<typeof import('./merge-redirects.js')>()), loadMergeRedirects: vi.fn(),
}));
vi.mock('./table-cleanup.js', async (orig) => ({
  ...(await orig<typeof import('./table-cleanup.js')>()), findStale: vi.fn(), removeStale: vi.fn(),
}));

import { Neo4jError } from 'neo4j-driver';
import { loadTableGraph } from './loader.js';
import { loadMergeRedirects } from './merge-redirects.js';
import { findStale, removeStale, type CleanupCounts } from './table-cleanup.js';
import { CORE_ONTOLOGY, serializeOntology } from './ontology.js';
import { SystemOntologyRejectedError } from './ontology-source.js';
import type { DatasetMapping } from './table-projection.js';
import {
  AnswerMismatchError, judgeProjection, RunNotFoundError, TableProjectionRuns, type ProjectionAnswer, type ProjectionReply,
} from './table-projection-run.js';

const TENANT = 3;
const OID = 5;
const mapping: DatasetMapping = {
  status: 'active', ontologyId: OID,
  spec: { entities: [{ entityType: 'Cause', nameColumn: 'cause', properties: [] }], relations: [] },
};
const ontology = { id: OID, ...serializeOntology(CORE_ONTOLOGY) };
const input = { datasetId: 70, mapping, ontology };

const COUNTS: CleanupCounts = { nodesDeleted: 1, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0 };
const NO_STALE = { nodes: [], edges: [], properties: [] };
const STALE = { nodes: [{ key: 'k', revision: '' }], edges: [], properties: [] };
const BLANKS = { nodes: [], edges: [], properties: [{ key: 'k', revision: '', type: 'Cause', names: ['p'] }] };

const rows = (page: number, names: string[], hasMore: boolean): ProjectionAnswer =>
  ({ kind: 'rows', page, rows: names.map((n, i) => ({ id: page * 100 + i + 1, cause: n })), hasMore });

let runs: TableProjectionRuns;

beforeEach(() => {
  vi.mocked(loadTableGraph).mockReset().mockResolvedValue({ nodes: 0, relations: 0 });
  vi.mocked(loadMergeRedirects).mockReset().mockResolvedValue(new Map());
  vi.mocked(findStale).mockReset().mockResolvedValue(NO_STALE);
  vi.mocked(removeStale).mockReset().mockResolvedValue(COUNTS);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  runs = new TableProjectionRuns();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const start = () => runs.start(TENANT, input);
const next = (runId: string, answer?: ProjectionAnswer) => runs.next(TENANT, runId, answer);
// 뒤에서 도는 실행이 다음 await 지점까지 가게 한다.
const settle = () => new Promise((r) => setImmediate(r));

describe('TableProjectionRuns', () => {
  it('시작하면 rows page 0 을 요청하고, 두 쪽을 답하면 done·SUCCESS', async () => {
    const { runId, reply } = await start();
    expect(reply).toEqual({ progress: 0, rowsDone: 0, state: 'need', need: 'rows', page: 0 });
    expect(await next(runId, rows(0, ['a', 'b'], true)))
      .toEqual({ progress: 1, rowsDone: 2, state: 'need', need: 'rows', page: 1 });
    // 마무리 맞추기의 온톨로지 재조회
    expect(await next(runId, rows(1, ['c'], false))).toMatchObject({ progress: 2, rowsDone: 3, need: 'ontology' });
    // 정리할 것이 없어도 매핑과 온톨로지 버전을 확인하고 끝낸다.
    expect(await next(runId, { kind: 'ontology', ontology })).toMatchObject({ need: 'mapping' });
    const done = await confirm(runId);
    expect(done).toMatchObject({ state: 'done', outcome: 'SUCCESS', summary: { datasetId: 70, rowCount: 3, nodeCount: 3 } });
    expect(loadTableGraph).toHaveBeenCalledTimes(2);
    // 끝난 결과는 다시 물어도 읽힌다(응답을 잃은 api 가 다시 부를 수 있다).
    expect(await next(runId)).toEqual(done);
  });

  // 정리 전 확인 둘(매핑 → 온톨로지)에 답한다.
  async function confirm(runId: string, latest: DatasetMapping = mapping) {
    expect(await next(runId, { kind: 'mapping', mapping: latest })).toMatchObject({ need: 'ontology' });
    return next(runId, { kind: 'ontology', ontology });
  }

  // 첫 쪽(한 쪽짜리 표)과 온톨로지 재조회까지 답한다.
  async function toCleanup(first: string[] = ['a']) {
    const { runId } = await start();
    await next(runId, rows(0, first, false));
    const reply = await next(runId, { kind: 'ontology', ontology });
    return { runId, reply };
  }

  it('사라진 것이 있으면 확인 읽기로 rows page 0 을 다시 요청하고 매핑을 확인한 뒤 정리한다', async () => {
    vi.mocked(findStale).mockResolvedValue(STALE);
    vi.mocked(removeStale).mockImplementation(async (_o, _d, _s, _b, onBatch) => { onBatch?.(); return COUNTS; });
    const { runId, reply } = await toCleanup();
    expect(reply).toEqual({ progress: 1, rowsDone: 1, state: 'need', need: 'rows', page: 0 });
    expect(await next(runId, rows(0, ['a'], false))).toEqual({ progress: 2, rowsDone: 1, state: 'need', need: 'mapping' });
    const done = await confirm(runId);
    // 정리 묶음 하나를 지웠으므로 progress 가 하나 더 는다.
    expect(done).toMatchObject({ progress: 3, state: 'done', outcome: 'SUCCESS', summary: { cleanup: COUNTS } });
  });

  it('relations 가 null 인 매핑도 끝까지 가고, 삭제 직전의 비교에서 같다고 본다', async () => {
    vi.mocked(findStale).mockResolvedValue(STALE);
    const nullMapping = { ...mapping, spec: { ...mapping.spec, relations: null } } as unknown as DatasetMapping;
    const { runId } = await runs.start(TENANT, { ...input, mapping: nullMapping });
    await next(runId, rows(0, ['a'], false));
    await next(runId, { kind: 'ontology', ontology });
    await next(runId, rows(0, ['a'], false));
    expect(await confirm(runId, nullMapping))
      .toMatchObject({ state: 'done', outcome: 'SUCCESS' });
    expect(removeStale).toHaveBeenCalled();
  });

  it('확인 읽기가 다르면 지우지 않고 RETRY', async () => {
    vi.mocked(findStale).mockResolvedValue(STALE);
    const { runId } = await toCleanup();
    const done = await next(runId, rows(0, ['z'], false));
    expect(done).toMatchObject({ state: 'done', outcome: 'RETRY', summary: { cleanup: { skipped: 'rows_changed' } } });
    expect((done as { reason?: string }).reason).toBeTruthy();
    expect(removeStale).not.toHaveBeenCalled();
  });

  it.each([
    ['바뀜', { ...mapping, spec: { ...mapping.spec, entities: [] } }],
    ['없어짐', null],
  ])('매핑이 %s 이면 RETRY', async (_label, latest) => {
    vi.mocked(findStale).mockResolvedValue(STALE);
    const { runId } = await toCleanup();
    await next(runId, rows(0, ['a'], false));
    const done = await next(runId, { kind: 'mapping', mapping: latest });
    expect(done).toMatchObject({ state: 'done', outcome: 'RETRY', summary: { cleanup: { skipped: 'mapping_changed' } } });
    expect(removeStale).not.toHaveBeenCalled();
  });

  it('병합으로 건너뛴 것이 있으면 RETRY, 정리가 실패하면 FAILED', async () => {
    vi.mocked(findStale).mockResolvedValue(STALE);
    for (const [impl, outcome] of [
      [() => Promise.resolve({ ...COUNTS, mergeSkipped: 1 }), 'RETRY'],
      [() => Promise.reject(new Error('x')), 'FAILED'],
    ] as const) {
      vi.mocked(removeStale).mockImplementation(impl);
      const { runId } = await toCleanup();
      await next(runId, rows(0, ['a'], false));
      expect(await confirm(runId)).toMatchObject({ state: 'done', outcome });
    }
  });

  it('비운 칸만 있어도 행·매핑·온톨로지를 차례로 확인하고, 온톨로지가 바뀌었으면 지우지 않고 RETRY', async () => {
    vi.mocked(findStale).mockResolvedValue(BLANKS);
    for (const [schemaVersion, outcome] of [[ontology.schemaVersion, 'SUCCESS'], [ontology.schemaVersion + 1, 'RETRY']] as const) {
      vi.mocked(removeStale).mockClear();
      const { runId } = await toCleanup();
      expect(await next(runId, rows(0, ['a'], false))).toMatchObject({ need: 'mapping' });
      expect(await next(runId, { kind: 'mapping', mapping })).toMatchObject({ need: 'ontology' });
      expect(await next(runId, { kind: 'ontology', ontology: { ...ontology, schemaVersion } })).toMatchObject({ state: 'done', outcome });
      expect(removeStale).toHaveBeenCalledTimes(outcome === 'SUCCESS' ? 1 : 0);
    }
  });

  it('비운 칸을 지우기 직전에 취소되면 지우지 않는다', async () => {
    vi.mocked(findStale).mockResolvedValue(BLANKS);
    const { runId } = await toCleanup();
    await next(runId, rows(0, ['a'], false));
    await next(runId, { kind: 'mapping', mapping });
    runs.cancel(TENANT, runId);
    await settle();
    expect(removeStale).not.toHaveBeenCalled();
  });

  // 연결을 바꾸기 전 온톨로지(WD-1880) — 목록의 지금 온톨로지는 빼고 앞 것만 정리한다.
  it('graphOntologyIds 의 앞 온톨로지만 정리한다', async () => {
    vi.mocked(findStale).mockImplementation(async (id) => (id === 7 ? STALE : NO_STALE));
    const { runId } = await runs.start(TENANT, { ...input, graphOntologyIds: [OID, 7] });
    await next(runId, rows(0, ['a'], false));
    await next(runId, { kind: 'ontology', ontology });
    // 앞 온톨로지에만 지울 것이 있으면 표를 다시 묻지 않고 매핑 확인으로 넘어간다.
    expect(await confirm(runId)).toMatchObject({ state: 'done', outcome: 'SUCCESS', summary: { cleanup: COUNTS } });
    expect(vi.mocked(findStale).mock.calls.map((c) => c[0])).toEqual([OID, 7]);
    expect(vi.mocked(removeStale).mock.calls.map((c) => c[0])).toEqual([7]);
  });

  it('앞 온톨로지를 찾다 취소되면 다음 앞 온톨로지를 조회하지 않고 정리 실패 로그도 남기지 않는다', async () => {
    let runId = '';
    vi.mocked(findStale).mockImplementation(async (id, _d, _w, _u, _b, onBatch) => {
      if (id === 7) runs.cancel(TENANT, runId);
      onBatch?.();
      return NO_STALE;
    });
    ({ runId } = await runs.start(TENANT, { ...input, graphOntologyIds: [OID, 7, 8] }));
    await next(runId, rows(0, ['a'], false));
    await next(runId, { kind: 'ontology', ontology });
    await confirm(runId).catch(() => {});
    await settle();
    expect(vi.mocked(findStale).mock.calls.map((c) => c[0])).toEqual([OID, 7]);
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('정리 실패'), expect.anything());
  });

  it('0행 표는 적재하지 않고 모두 정리한다', async () => {
    vi.mocked(findStale).mockResolvedValue(STALE);
    const { runId } = await toCleanup([]);
    await next(runId, rows(0, [], false));
    const done = await confirm(runId);
    expect(done).toMatchObject({ state: 'done', outcome: 'SUCCESS', rowsDone: 0, summary: { rowCount: 0 } });
    expect(loadTableGraph).not.toHaveBeenCalled();
    expect(vi.mocked(findStale).mock.calls[0][2].nodeKeys.size).toBe(0);
    expect(removeStale).toHaveBeenCalled();
  });

  it('Neo4j 오류면 failed — 내부 메시지는 싣지 않는다', async () => {
    vi.mocked(loadTableGraph).mockRejectedValue(new Neo4jError('bolt secret', 'x', 'x', 'x'));
    const { runId } = await start();
    // 오류 경로의 마무리 맞추기가 온톨로지를 다시 요청한다.
    expect(await next(runId, rows(0, ['a'], false))).toMatchObject({ need: 'ontology' });
    const failed = await next(runId, { kind: 'ontology', ontology });
    expect(failed).toMatchObject({ state: 'failed', message: expect.stringContaining('그래프') });
    expect(JSON.stringify(failed)).not.toContain('secret');
  });

  it('그래프 저장소 밖의 오류는 고정 문구만 남기고, 원인은 메시지(행 값) 없이 서버 로그에 남긴다', async () => {
    vi.mocked(loadTableGraph).mockRejectedValue(new TypeError('행 값 SECRET-ROW'));
    const { runId } = await start();
    await next(runId, rows(0, ['a'], false));
    const failed = await next(runId, { kind: 'ontology', ontology });
    expect(failed).toMatchObject({ state: 'failed', message: '그래프에 반영하지 못했습니다.' });
    const logged = vi.mocked(console.error).mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).toContain('datasetId=70');
    expect(logged).toContain('TypeError');
    expect(logged).toMatch(/\n\s+at /);
    expect(logged).not.toContain('SECRET-ROW');
  });

  it('바뀐 온톨로지에 맞추지 못하면 FAILED', () => {
    const summary = { reconciled: { failed: true }, cleanup: COUNTS } as unknown as Parameters<typeof judgeProjection>[0];
    expect(judgeProjection(summary)).toEqual({ outcome: 'FAILED', reason: '바뀐 지식 모델에 그래프를 맞추지 못했습니다.' });
  });

  it('답이 없으면 15초 뒤 working', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    vi.mocked(loadTableGraph).mockReturnValue(new Promise((r) => { release = () => r({ nodes: 0, relations: 0 }); }));
    const { runId } = await start();
    const waiting = next(runId, rows(0, ['a'], false));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await waiting).toEqual({ progress: 0, rowsDone: 0, state: 'working' });
    release();
    expect(await next(runId)).toMatchObject({ need: 'ontology' });
  });

  it('유휴 90초 뒤에는 버린다 — 끝난 실행도 같다', async () => {
    vi.useFakeTimers();
    const { runId } = await start();
    await vi.advanceTimersByTimeAsync(89_000);
    expect(await next(runId)).toMatchObject({ need: 'rows' }); // 부르면 다시 90초
    await vi.advanceTimersByTimeAsync(89_000);
    expect(await next(runId)).toMatchObject({ need: 'rows' });
    await vi.advanceTimersByTimeAsync(90_000);
    await expect(next(runId)).rejects.toBeInstanceOf(RunNotFoundError);
    expect(runs.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('행을 기다리는 중에 버려도 실행이 끝나고 같은 데이터셋의 새 실행이 시작된다', async () => {
    const first = await start();
    await next(first.runId, rows(0, ['a'], true));
    runs.cancel(TENANT, first.runId);
    await expect(next(first.runId)).rejects.toBeInstanceOf(RunNotFoundError);
    // 옛 실행의 오류 경로가 온톨로지를 다시 요청해도 즉시 거부되어 끝난다 — 안 그러면 새 실행이 영원히 기다린다.
    const second = await start();
    expect(second.reply).toMatchObject({ state: 'need', need: 'rows', page: 0 });
    await settle();
    expect(runs.activeDatasets).toBe(1);
  });

  it('같은 데이터셋의 새 실행은 옛 실행을 끝낸다', async () => {
    const first = await start();
    const second = await start();
    expect(second.reply).toMatchObject({ need: 'rows', page: 0 });
    expect(await next(first.runId, rows(0, ['a'], false))).toMatchObject({ state: 'failed' });
    expect(loadTableGraph).not.toHaveBeenCalled();
  });

  it('새 실행은 옛 실행이 멈춘 뒤에 시작하고, 취소된 옛 실행은 정리하지 않는다', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    vi.mocked(loadTableGraph).mockReturnValueOnce(new Promise((r) => { release = () => r({ nodes: 0, relations: 0 }); }));
    vi.mocked(findStale).mockResolvedValue(STALE);
    const first = await start();
    void next(first.runId, rows(0, ['a'], false));
    await vi.advanceTimersByTimeAsync(0); // 옛 실행이 load 에 들어간 뒤에 새 실행이 온다
    expect(loadTableGraph).toHaveBeenCalledTimes(1);
    const starting = start();
    await vi.advanceTimersByTimeAsync(15_000);
    const second = await starting;
    expect(second.reply).toMatchObject({ state: 'working' });
    release();
    expect(await next(second.runId)).toMatchObject({ need: 'rows', page: 0 });
    expect(removeStale).not.toHaveBeenCalled();
    expect(loadTableGraph).toHaveBeenCalledTimes(1);
  });

  it('취소 뒤에는 load 를 부르지 않는다', async () => {
    let release!: () => void;
    vi.mocked(loadMergeRedirects).mockReturnValue(new Promise((r) => { release = () => r(new Map()); }));
    const starting = start();
    await settle();
    // 병합 표를 읽는 동안 새 실행이 와서 옛 실행을 취소한다.
    const other = start();
    release();
    await Promise.all([starting, other]);
    expect(loadTableGraph).not.toHaveBeenCalled();
  });

  it('정리 도중 취소되면 removeStale 을 부르지 않거나 다음 묶음에서 멈춘다', async () => {
    vi.mocked(findStale).mockResolvedValue(STALE);
    let batches = 0;
    let runId = '';
    vi.mocked(removeStale).mockImplementation(async (_o, _d, _s, _b, onBatch) => {
      for (let i = 0; i < 3; i++) {
        batches += 1;
        runs.cancel(TENANT, runId);
        onBatch?.();
      }
      return COUNTS;
    });
    ({ runId } = await toCleanup());
    await next(runId, rows(0, ['a'], false));
    await confirm(runId).catch(() => {});
    await settle();
    expect(batches).toBe(1);
  });

  it('비운 칸 후보를 찾는 묶음마다 progress 가 늘고, 취소하면 다음 묶음을 조회하지 않는다', async () => {
    let batches = 0;
    let step!: () => void;
    vi.mocked(findStale).mockImplementation(async (_o, _d, _w, _u, _b, onBatch) => {
      for (let i = 0; i < 3; i++) {
        batches += 1;
        await new Promise<void>((r) => { step = r; });
        onBatch?.();
      }
      return NO_STALE;
    });
    vi.useFakeTimers();
    const { runId } = await start();
    await next(runId, rows(0, ['a'], false));
    const waiting = next(runId, { kind: 'ontology', ontology });
    await vi.advanceTimersByTimeAsync(0);
    step();
    await vi.advanceTimersByTimeAsync(15_000);
    // 쪽 하나(1) + 후보 찾기 묶음 하나(1)
    expect(await waiting).toMatchObject({ state: 'working', progress: 2 });
    expect(batches).toBe(2);
    runs.cancel(TENANT, runId);
    step();
    await vi.advanceTimersByTimeAsync(0);
    expect(batches).toBe(2);
    expect(runs.activeDatasets).toBe(0);
  });

  // 채팅 투영(D9) — 임대를 넘겨받은 뒤에도 옛 자동 실행이 Neo4j 쓰기에 걸려 있을 수 있다.
  it('stopDataset 은 그 데이터셋의 실행을 취소하고 쓰던 것이 끝날 때까지 기다린다', async () => {
    let release!: () => void;
    vi.mocked(loadTableGraph).mockReturnValueOnce(new Promise((r) => { release = () => r({ nodes: 0, relations: 0 }); }));
    const { runId } = await start();
    void next(runId, rows(0, ['a'], true));
    await settle();
    expect(loadTableGraph).toHaveBeenCalledTimes(1);

    let stopped = false;
    const stopping = runs.stopDataset(TENANT, input.datasetId).then(() => { stopped = true; });
    await settle();
    expect(stopped).toBe(false);
    expect(await next(runId)).toMatchObject({ state: 'failed' });
    release();
    await stopping;
    expect(runs.activeDatasets).toBe(0);
    expect(loadTableGraph).toHaveBeenCalledTimes(1);
  });

  it('stopDataset 은 다른 테넌트·데이터셋의 실행은 건드리지 않고 바로 끝난다', async () => {
    const { runId } = await start();
    await runs.stopDataset(TENANT + 1, input.datasetId);
    await runs.stopDataset(TENANT, input.datasetId + 1);
    expect(await next(runId)).toMatchObject({ need: 'rows', page: 0 });
  });

  it('다른 테넌트·모르는 runId 는 없다고 하고, 남의 취소는 아무것도 하지 않는다', async () => {
    const { runId } = await start();
    await expect(runs.next(TENANT + 1, runId)).rejects.toBeInstanceOf(RunNotFoundError);
    await expect(runs.next(TENANT, 'nope')).rejects.toBeInstanceOf(RunNotFoundError);
    runs.cancel(TENANT + 1, runId);
    expect(await next(runId)).toMatchObject({ need: 'rows' });
  });

  it('순서가 틀린 답은 거절하고 요청은 그대로 남는다', async () => {
    const { runId } = await start();
    await expect(next(runId, { kind: 'mapping', mapping })).rejects.toBeInstanceOf(AnswerMismatchError);
    await expect(next(runId, rows(1, ['a'], false))).rejects.toBeInstanceOf(AnswerMismatchError);
    expect(await next(runId)).toMatchObject({ need: 'rows', page: 0 } satisfies Partial<ProjectionReply>);
  });

  it('문서 id 가 매핑 온톨로지와 다르면 시작도 답도 거절한다', async () => {
    await expect(runs.start(TENANT, { ...input, ontology: { ...ontology, id: OID + 1 } }))
      .rejects.toBeInstanceOf(SystemOntologyRejectedError);
    await expect(runs.start(TENANT, { ...input, ontology: { ...ontology, id: undefined } }))
      .rejects.toBeInstanceOf(SystemOntologyRejectedError);
    expect(runs.size).toBe(0);
    const { runId } = await start();
    await next(runId, rows(0, ['a'], false));
    await expect(next(runId, { kind: 'ontology', ontology: { ...ontology, id: OID + 1 } }))
      .rejects.toBeInstanceOf(SystemOntologyRejectedError);
    expect(await next(runId, { kind: 'ontology', ontology })).toMatchObject({ need: 'mapping' });
  });
});
