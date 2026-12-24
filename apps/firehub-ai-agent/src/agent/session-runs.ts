/**
 * 세션별 진행 중 채팅 실행 레지스트리 (WD-57).
 *
 * <p><b>무엇을 하는가.</b> (테넌트, 세션) 마다 지금 돌고 있는 채팅 실행 하나를 기억한다. 두 가지에 쓴다.
 *  1. 세션 가드 — 같은 세션에 새 요청이 오면 이전 실행이 끝날 때까지 잠깐 기다리고, 그래도 남아 있으면 거절한다.
 *     opencode·CLI 경로는 시작 시 트랜스크립트 파일을 통째로 읽고 끝날 때 통째로 덮어쓰므로, 두 실행이 겹치면
 *     나중에 끝난 쪽이 먼저 끝난 쪽의 턴을 지운다(턴 유실). 겹치지 않게 하는 것이 유일한 정공법이다.
 *  2. 명시적 취소 — 사용자가 "응답 중단"을 누르면 그 실행의 AbortController 를 abort 해 공급자가 자식
 *     프로세스를 kill(SDK 는 abort)하게 한다. 클라이언트 연결 끊김만으로는 취소하지 않는다(의도된 설계).
 *
 * <p><b>왜 프로세스 메모리인가.</b> ai-agent 는 단일 인스턴스로 배포된다(docker-compose 단일 서비스, 볼륨 없음).
 * 트랜스크립트·세션 표식도 이미 컨테이너 로컬 디스크에 살아서(session-owner.ts 의 "알려진 한계" 참고) 레플리카를
 * 늘리면 이력부터 깨진다 — 이 가드도 같은 가정 위에 있다.
 *
 * <p><b>실행 상태 조회(WD-1876).</b> 연결이 끊긴 화면이 실행의 끝을 알 수 있게, 끝난 결과도 잠시 메모리에 둔다.
 * 프로세스가 다시 시작되면 사라지고, 그때의 조회는 unknown 이다.
 */

import type { SSEEvent } from '../providers/types.js';

/**
 * WD-1876: 끝난 실행의 결과를 남겨 두는 시간. 연결이 끊긴 화면이 돌아와 끝을 물을 수 있을 만큼만 두고, 메모리가
 * 계속 쌓이지 않게 지운다.
 */
export const FINISHED_RUN_TTL_MS = 60 * 60 * 1000;

/** WD-1876: 까닭을 밝힐 수 없는 실패의 고정 사용자 문구 — 라우트의 오류 이벤트와 상태 조회가 함께 쓴다. */
export const UNKNOWN_FAILURE_MESSAGE = 'Agent 처리 중 오류가 발생했습니다';

/** WD-1876: 끝난 실행의 상태. */
export type FinishedStatus = 'succeeded' | 'failed' | 'cancelled';

/** WD-1876: 실행이 부른 도구. 화면이 다시 읽을 대상을 고르는 데 쓰는 id 만 싣는다. */
export interface RunToolCall {
  name: string;
  input: { datasetId?: unknown; id?: unknown };
}

/** WD-1876: 상태 조회의 응답. unknown 은 실행이 없거나 요청자의 것이 아니라는 뜻이다(둘을 구분해 알리지 않는다). */
export type SessionRunStatus =
  | { status: 'unknown' }
  | { status: 'running'; startedAt: string; elapsedMs: number }
  | { status: FinishedStatus; startedAt: string; elapsedMs: number; toolCalls: RunToolCall[]; message?: string };

/** 같은 세션의 이전 실행이 끝나기를 기다리는 최대 시간. 취소 직후 정리(트랜스크립트 저장)는 보통 1초 안에 끝난다. */
export const SESSION_BUSY_WAIT_MS = 5_000;

/** 진행 중 실행 하나. done 은 release 될 때 resolve 된다(대기자가 깨어나는 신호). */
export interface SessionRun {
  readonly tenantId: number;
  readonly sessionId: string;
  readonly userId: number;
  readonly controller: AbortController;
  readonly done: Promise<void>;
  /** done 을 resolve 한다 — release 전용. */
  readonly resolveDone: () => void;
  /** WD-1876: 실행 시작 시각(ms). */
  readonly startedAt: number;
  /** WD-1876: 취소되기 전에 done 이벤트를 받았는가. */
  succeeded: boolean;
  /** WD-1876: error 이벤트·예외의 사용자 문구. 있으면 done 이 뒤따라도 실패다. */
  failureMessage?: string;
  /** WD-1876: 부른 도구. 키(이름+id)가 같은 호출은 하나로 합친다. */
  readonly toolCalls: Map<string, RunToolCall>;
}

/** WD-1876: 끝난 실행의 보관본. userId 는 조회 권한 확인용이다. */
interface FinishedRun {
  readonly userId: number;
  readonly result: Extract<SessionRunStatus, { status: FinishedStatus }>;
  readonly expiry: NodeJS.Timeout;
}

const runs = new Map<string, SessionRun>();
const finishedRuns = new Map<string, FinishedRun>();

function keyOf(tenantId: number, sessionId: string): string {
  return `${tenantId}:${sessionId}`;
}

/** 확인 직후 같은 틱 안에서 등록한다 — 사이에 await 가 없으므로 두 요청이 동시에 통과할 수 없다. */
function register(
  tenantId: number,
  sessionId: string,
  userId: number,
  controller: AbortController = new AbortController(),
  startedAt: number = Date.now(),
): SessionRun {
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const run: SessionRun = {
    tenantId,
    sessionId,
    userId,
    controller,
    done,
    resolveDone,
    startedAt,
    succeeded: false,
    toolCalls: new Map(),
  };
  const key = keyOf(tenantId, sessionId);
  // WD-1876: 새 실행이 앞 결과를 대신한다 — 타이머도 함께 지워야 새 결과를 일찍 지우지 않는다.
  forgetFinished(key);
  runs.set(key, run);
  return run;
}

/**
 * 세션의 실행 슬롯을 얻는다. 이전 실행이 있으면 최대 waitMs 동안 끝나기를 기다리고, 그래도 남아 있으면 null.
 *
 * <p>대기자가 여럿이면 깨어난 순서대로 다시 확인하므로 하나만 들어가고 나머지는 계속 기다린다(동시 통과 없음).
 */
export async function acquireSessionRun(
  tenantId: number,
  sessionId: string,
  userId: number,
  waitMs: number = SESSION_BUSY_WAIT_MS,
): Promise<SessionRun | null> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const existing = runs.get(keyOf(tenantId, sessionId));
    if (!existing) return register(tenantId, sessionId, userId);
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      existing.done,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, remaining);
      }),
    ]);
    clearTimeout(timer);
  }
}

/**
 * 새 세션(요청에 sessionId 가 없던 실행)을 init 이벤트에서 받은 id 로 등록한다 — 그래야 첫 턴도 취소할 수 있고,
 * 첫 턴이 끝나기 전에 같은 세션으로 들어온 후속 요청이 가드에 걸린다. 실행은 init 전에 이미 시작됐으므로 그때
 * 공급자에 넘긴 controller 를 그대로 받는다. 이미 같은 id 가 등록돼 있으면(이론상 없음) 덮어쓰지 않고 null.
 * startedAt 은 공급자를 실행하기 직전 시각이다(WD-1876) — init 까지 걸린 시간도 지난 시간에 든다.
 */
export function registerNewSessionRun(
  tenantId: number,
  sessionId: string,
  userId: number,
  controller: AbortController,
  startedAt?: number,
): SessionRun | null {
  if (runs.has(keyOf(tenantId, sessionId))) return null;
  return register(tenantId, sessionId, userId, controller, startedAt);
}

/** 실행 슬롯을 놓는다. 이미 다른 실행이 자리를 차지했으면(정체성 불일치) 건드리지 않는다. */
export function releaseSessionRun(run: SessionRun): void {
  const key = keyOf(run.tenantId, run.sessionId);
  if (runs.get(key) === run) {
    runs.delete(key);
    // WD-1876: 슬롯을 놓는 시점(트랜스크립트 저장 뒤)에야 끝난 것으로 알린다 — 그래야 조회한 화면이 곧바로 읽는
    // 기록에 이번 답변이 들어 있다.
    keepFinished(key, run);
  }
  run.resolveDone();
}

/**
 * WD-1876: 실행이 낸 이벤트에서 결과 판정과 도구 호출을 모은다. 클라이언트 연결과 상관없이 모든 이벤트를 넘겨야 한다.
 */
export function recordRunEvent(run: SessionRun, event: SSEEvent): void {
  if (event.type === 'done') {
    // 취소된 뒤의 done 은 성공이 아니다 — 중단된 답변도 done 으로 닫는 공급자가 있을 수 있다
    if (!run.controller.signal.aborted) run.succeeded = true;
  } else if (event.type === 'error') {
    recordRunFailure(run, typeof event.message === 'string' ? event.message : UNKNOWN_FAILURE_MESSAGE);
  } else if (event.type === 'tool_use' && typeof event.toolName === 'string') {
    // 입력 원본(행 데이터 등)은 커서 버리고 id 만 남긴다.
    const raw = (event.input ?? {}) as RunToolCall['input'];
    const input: RunToolCall['input'] = {};
    if (raw.datasetId !== undefined) input.datasetId = raw.datasetId;
    if (raw.id !== undefined) input.id = raw.id;
    const call: RunToolCall = { name: event.toolName, input };
    run.toolCalls.set(JSON.stringify(call), call);
  }
}

/** WD-1876: 실행이 실패했음을 사용자 문구와 함께 남긴다. 내부 오류 원문을 넘기지 않는다. */
export function recordRunFailure(run: SessionRun, message: string): void {
  run.failureMessage = message;
}

/**
 * WD-1876: 세션의 실행 상태. 진행 중 실행이 먼저고, 없으면 보관 중인 끝난 결과를 준다. 테넌트·사용자가 다르면
 * 있다는 사실도 드러내지 않고 unknown.
 */
export function getSessionRunStatus(tenantId: number, sessionId: string, userId: number): SessionRunStatus {
  const key = keyOf(tenantId, sessionId);
  const run = runs.get(key);
  if (run) {
    if (run.userId !== userId) return { status: 'unknown' };
    return {
      status: 'running',
      startedAt: new Date(run.startedAt).toISOString(),
      elapsedMs: Date.now() - run.startedAt,
    };
  }
  const finished = finishedRuns.get(key);
  return finished && finished.userId === userId ? finished.result : { status: 'unknown' };
}

/** 끝난 실행을 판정해 보관한다. 다 끝난(done) 뒤의 취소는 성공이고, 그 밖에는 취소 > 실패 순이다. 아무 신호도 없으면 실패다. */
function keepFinished(key: string, run: SessionRun): void {
  const status: FinishedStatus =
    run.succeeded && run.failureMessage === undefined
      ? 'succeeded'
      : run.controller.signal.aborted
        ? 'cancelled'
        : 'failed';
  const result: FinishedRun['result'] = {
    status,
    startedAt: new Date(run.startedAt).toISOString(),
    elapsedMs: Date.now() - run.startedAt,
    toolCalls: [...run.toolCalls.values()],
    ...(status === 'failed' ? { message: run.failureMessage ?? UNKNOWN_FAILURE_MESSAGE } : {}),
  };
  const expiry = setTimeout(() => finishedRuns.delete(key), FINISHED_RUN_TTL_MS);
  // 보관 타이머 때문에 프로세스 종료가 늦어지지 않게 한다.
  expiry.unref();
  finishedRuns.set(key, { userId: run.userId, result, expiry });
}

/** 보관본과 그 삭제 타이머를 함께 지운다. */
function forgetFinished(key: string): void {
  clearTimeout(finishedRuns.get(key)?.expiry);
  finishedRuns.delete(key);
}

/**
 * 진행 중 실행을 취소한다. 같은 테넌트·같은 사용자의 실행만 취소한다 — 아니면 존재 여부도 알리지 않고 false.
 * 슬롯은 여기서 놓지 않는다: 실행이 트랜스크립트 저장까지 마치고 라우트의 finally 에서 놓아야 다음 실행이
 * 최신 기록을 읽는다.
 */
export function cancelSessionRun(tenantId: number, sessionId: string, userId: number): boolean {
  const run = runs.get(keyOf(tenantId, sessionId));
  if (!run || run.userId !== userId) return false;
  run.controller.abort();
  return true;
}
