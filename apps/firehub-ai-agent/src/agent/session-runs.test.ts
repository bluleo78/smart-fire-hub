import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  acquireSessionRun,
  cancelSessionRun,
  FINISHED_RUN_TTL_MS,
  getSessionRunStatus,
  recordRunEvent,
  recordRunFailure,
  registerNewSessionRun,
  releaseSessionRun,
} from './session-runs.js';

// 테스트마다 다른 세션 id 를 써서 모듈 전역 Map 상태가 서로 섞이지 않게 한다.
let seq = 0;
const sid = () => `sess-runs-${++seq}`;

describe('session-runs — 세션별 진행 중 실행 가드(WD-57)', () => {
  it('비어 있는 세션은 즉시 슬롯을 얻는다', async () => {
    const s = sid();
    const run = await acquireSessionRun(1, s, 10, 0);
    expect(run).not.toBeNull();
    releaseSessionRun(run!);
  });

  it('이전 실행이 대기 시간 안에 끝나면 이어서 들어간다', async () => {
    const s = sid();
    const first = (await acquireSessionRun(1, s, 10, 0))!;
    setTimeout(() => releaseSessionRun(first), 20);
    const second = await acquireSessionRun(1, s, 10, 1_000);
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    releaseSessionRun(second!);
  });

  it('대기 시간이 지나도 이전 실행이 남아 있으면 null(=409)', async () => {
    const s = sid();
    const first = (await acquireSessionRun(1, s, 10, 0))!;
    const started = Date.now();
    const second = await acquireSessionRun(1, s, 10, 50);
    expect(second).toBeNull();
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    releaseSessionRun(first);
  });

  it('대기자가 둘이면 하나만 들어가고 나머지는 계속 기다린다(동시 통과 없음)', async () => {
    const s = sid();
    const first = (await acquireSessionRun(1, s, 10, 0))!;
    const a = acquireSessionRun(1, s, 10, 200);
    const b = acquireSessionRun(1, s, 10, 200);
    releaseSessionRun(first);
    const [ra, rb] = await Promise.all([a, b]);
    // 하나는 슬롯을 얻고, 다른 하나는 그 슬롯이 계속 잡혀 있어 시간 초과로 null
    expect([ra, rb].filter(Boolean)).toHaveLength(1);
    releaseSessionRun((ra ?? rb)!);
  });

  it('테넌트가 다르면 같은 세션 id 라도 서로 막지 않는다', async () => {
    const s = sid();
    const t1 = (await acquireSessionRun(1, s, 10, 0))!;
    const t2 = await acquireSessionRun(2, s, 10, 0);
    expect(t2).not.toBeNull();
    releaseSessionRun(t1);
    releaseSessionRun(t2!);
  });

  it('이미 다른 실행이 차지한 슬롯은 옛 실행의 release 로 지워지지 않는다', async () => {
    const s = sid();
    const old = (await acquireSessionRun(1, s, 10, 0))!;
    releaseSessionRun(old);
    const current = (await acquireSessionRun(1, s, 10, 0))!;
    releaseSessionRun(old); // 중복 release
    expect(await acquireSessionRun(1, s, 10, 0)).toBeNull();
    releaseSessionRun(current);
  });

  it('취소는 같은 테넌트·같은 사용자의 실행만 abort 하고 슬롯은 놓지 않는다', async () => {
    const s = sid();
    const run = (await acquireSessionRun(1, s, 10, 0))!;
    expect(cancelSessionRun(2, s, 10)).toBe(false); // 다른 테넌트
    expect(cancelSessionRun(1, s, 99)).toBe(false); // 다른 사용자
    expect(run.controller.signal.aborted).toBe(false);
    expect(cancelSessionRun(1, s, 10)).toBe(true);
    expect(run.controller.signal.aborted).toBe(true);
    // 정리(트랜스크립트 저장)가 끝나 release 되기 전까지 새 실행은 들어올 수 없다
    expect(await acquireSessionRun(1, s, 10, 0)).toBeNull();
    releaseSessionRun(run);
  });

  it('진행 중 실행이 없으면 취소는 false', () => {
    expect(cancelSessionRun(1, sid(), 10)).toBe(false);
  });

  it('새 세션은 init 에서 받은 id 로 등록되고, 이미 있으면 덮어쓰지 않는다', async () => {
    const s = sid();
    const controller = new AbortController();
    const run = registerNewSessionRun(1, s, 10, controller)!;
    expect(run.controller).toBe(controller);
    expect(run).not.toBeNull();
    expect(registerNewSessionRun(1, s, 10, new AbortController())).toBeNull();
    expect(await acquireSessionRun(1, s, 10, 0)).toBeNull();
    releaseSessionRun(run);
  });
});

// WD-1876: 연결이 끊긴 화면이 실행의 끝을 알 수 있게 상태와 끝난 결과를 조회한다.
describe('session-runs — 실행 상태 조회(WD-1876)', () => {
  const T0 = new Date('2026-12-24T00:00:00.000Z');
  const FIXED = 'Agent 처리 중 오류가 발생했습니다';

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const start = async () => {
    const s = sid();
    const run = (await acquireSessionRun(1, s, 10, 0))!;
    return { s, run, status: () => getSessionRunStatus(1, s, 10) };
  };

  it('실행이 없으면 unknown', () => {
    expect(getSessionRunStatus(1, sid(), 10)).toEqual({ status: 'unknown' });
  });

  it('다른 테넌트·다른 사용자에게는 실행 중에도 끝난 뒤에도 unknown', async () => {
    const { s, run, status } = await start();
    const others = () => [getSessionRunStatus(2, s, 10), getSessionRunStatus(1, s, 99)];
    expect(others()).toEqual([{ status: 'unknown' }, { status: 'unknown' }]);
    releaseSessionRun(run);
    expect(others()).toEqual([{ status: 'unknown' }, { status: 'unknown' }]);
    expect(status().status).toBe('failed');
  });

  it('실행 중이면 running 과 시작 시각·지난 시간을 주고 도구 목록은 싣지 않는다', async () => {
    const { run, status } = await start();
    recordRunEvent(run, { type: 'tool_use', toolName: 'get_dataset', input: { id: 1 } });
    vi.advanceTimersByTime(7_000);
    expect(status()).toEqual({ status: 'running', startedAt: T0.toISOString(), elapsedMs: 7_000 });
    releaseSessionRun(run);
  });

  it('새 세션은 넘긴 시작 시각을 쓴다', () => {
    const s = sid();
    const run = registerNewSessionRun(1, s, 10, new AbortController(), T0.getTime() - 3_000)!;
    expect(getSessionRunStatus(1, s, 10)).toMatchObject({ status: 'running', elapsedMs: 3_000 });
    releaseSessionRun(run);
  });

  it('done 을 받아도 release 전에는 running, 뒤에는 succeeded 이고 지난 시간은 걸린 시간이다', async () => {
    const { run, status } = await start();
    vi.advanceTimersByTime(2_000);
    recordRunEvent(run, { type: 'done' });
    expect(status().status).toBe('running');
    releaseSessionRun(run);
    vi.advanceTimersByTime(60_000);
    expect(status()).toEqual({ status: 'succeeded', startedAt: T0.toISOString(), elapsedMs: 2_000, toolCalls: [] });
  });

  it('error 이벤트는 뒤에 done 이 와도 failed 와 그 문구', async () => {
    const { run, status } = await start();
    recordRunEvent(run, { type: 'error', message: '한도 초과' });
    recordRunEvent(run, { type: 'done' });
    releaseSessionRun(run);
    expect(status()).toMatchObject({ status: 'failed', message: '한도 초과' });
  });

  it('recordRunFailure 도 failed 와 그 문구', async () => {
    const { run, status } = await start();
    recordRunFailure(run, '설정을 확인하세요');
    releaseSessionRun(run);
    expect(status()).toMatchObject({ status: 'failed', message: '설정을 확인하세요' });
  });

  it('abort 되면 error 가 있었어도 cancelled 이고 message 는 없다', async () => {
    const { run, status } = await start();
    recordRunEvent(run, { type: 'error', message: 'terminated' });
    run.controller.abort();
    releaseSessionRun(run);
    expect(status().status).toBe('cancelled');
    expect(status()).not.toHaveProperty('message');
  });

  it('다 끝난(done) 뒤 정리 중에 abort 되면 succeeded, abort 뒤에 온 done 은 cancelled', async () => {
    const finished = await start();
    recordRunEvent(finished.run, { type: 'done' });
    finished.run.controller.abort();
    releaseSessionRun(finished.run);
    expect(finished.status().status).toBe('succeeded');

    const aborted = await start();
    aborted.run.controller.abort();
    recordRunEvent(aborted.run, { type: 'done' });
    releaseSessionRun(aborted.run);
    expect(aborted.status().status).toBe('cancelled');
  });

  it('done·error 없이 끝나면 고정 문구로 failed', async () => {
    const { run, status } = await start();
    releaseSessionRun(run);
    expect(status()).toMatchObject({ status: 'failed', message: FIXED });
  });

  it('도구 호출은 id 만 남기고 같은 것은 하나로 싣는다', async () => {
    const { run, status } = await start();
    const big = 'x'.repeat(1_000);
    recordRunEvent(run, { type: 'tool_use', toolName: 'add_row', input: { datasetId: 5, big } });
    recordRunEvent(run, { type: 'tool_use', toolName: 'add_row', input: { datasetId: 5, big: 'y' } });
    recordRunEvent(run, { type: 'tool_use', toolName: 'update_pipeline', input: { id: 3 } });
    releaseSessionRun(run);
    expect(status()).toMatchObject({
      toolCalls: [
        { name: 'add_row', input: { datasetId: 5 } },
        { name: 'update_pipeline', input: { id: 3 } },
      ],
    });
    expect(JSON.stringify(status())).not.toContain('big');
  });

  it('새 등록은 앞 결과를 지우고, 앞 실행의 늦은 release 는 새 실행을 덮지 않는다', async () => {
    const { s, run: old, status } = await start();
    recordRunEvent(old, { type: 'done' });
    releaseSessionRun(old);
    const current = (await acquireSessionRun(1, s, 10, 0))!;
    releaseSessionRun(old);
    expect(status().status).toBe('running');
    releaseSessionRun(current);
    expect(status().status).toBe('failed');
  });

  it('앞 결과의 삭제 타이머는 새 결과를 지우지 않는다', async () => {
    const { s, run: old, status } = await start();
    releaseSessionRun(old);
    vi.advanceTimersByTime(FINISHED_RUN_TTL_MS - 1_000);
    const current = (await acquireSessionRun(1, s, 10, 0))!;
    recordRunEvent(current, { type: 'done' });
    releaseSessionRun(current);
    vi.advanceTimersByTime(2_000);
    expect(status().status).toBe('succeeded');
  });

  it('끝난 결과는 보관 시간이 지나면 unknown', async () => {
    const { run, status } = await start();
    releaseSessionRun(run);
    vi.advanceTimersByTime(FINISHED_RUN_TTL_MS - 1);
    expect(status().status).toBe('failed');
    vi.advanceTimersByTime(1);
    expect(status()).toEqual({ status: 'unknown' });
  });
});
