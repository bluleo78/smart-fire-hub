import type { EulerLayoutRequest, EulerLayoutResult } from './eulerLayoutCompute';
import type { GroupedLayoutRequest, GroupedLayoutResult } from './groupedLayoutCompute';
import type { WorkerRequest, WorkerRequestBody, WorkerResponse, WorkerResult } from './layoutWorkerProtocol';

/** 워커 배치 클라이언트 — run 은 요청마다 Promise 를 돌려주고, terminate 는 워커를 끝내며 대기 요청을 거절한다. */
export type EulerLayoutClient = {
  run(req: EulerLayoutRequest): Promise<EulerLayoutResult>;
  /** 타입 묶기 fcose 배치 — 같은 워커·요청 번호·취소 규칙을 쓴다(WD-1698). */
  runGrouped(req: GroupedLayoutRequest): Promise<GroupedLayoutResult>;
  terminate(): void;
  /** 대기 중인 계산을 모두 버린다 — 워커를 끝내고 다음 run 때 새로 만든다(취소된 요청이 4초 상한까지 돌며 뒤 요청을 막지 않게). */
  abort(): void;
};

type Pending = {
  resolve: (r: WorkerResult) => void;
  reject: (e: Error) => void;
};

/**
 * 배치 워커 클라이언트를 만든다. Worker 를 쓸 수 없거나 생성에 실패하면 null — 호출자는 동기 배치로 대체한다.
 * 왜 요청 번호: 필터가 연달아 바뀌면 요청이 겹치므로 id 로 응답을 짝지어 낡은 결과가 섞이지 않게 한다.
 */
export function createEulerLayoutClient(): EulerLayoutClient | null {
  if (typeof Worker === 'undefined') return null;
  // 워커 생성 — 첫 생성이 실패하면 클라이언트 자체를 만들지 않는다(null). abort 뒤 재생성이 실패하면 run 이 거절돼 동기 배치로 이어진다.
  const spawn = (): Worker =>
    new Worker(new URL('./eulerLayout.worker.ts', import.meta.url), {
      type: 'module',
    });
  let worker: Worker | null;
  try {
    worker = spawn();
  } catch {
    return null;
  }
  const pending = new Map<number, Pending>();
  let nextId = 1;

  // 워커 자체 오류(로드 실패 등)는 대기 중인 모든 요청을 거절해 동기 배치로 이어지게 한다.
  const rejectAll = (err: Error) => {
    const all = [...pending.values()];
    pending.clear();
    all.forEach((p) => p.reject(err));
  };

  const attach = (w: Worker) => {
    w.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const { id, result, error } = ev.data;
      const p = pending.get(id);
      if (!p) return; // terminate·거절 뒤 늦게 온 응답은 무시
      pending.delete(id);
      if (error !== undefined || !result) {
        p.reject(new Error(error ?? 'euler worker: empty result'));
        return;
      }
      // E2E/DEV 에서만 워커가 실제로 결과를 낸 횟수를 노출한다(운영 번들에서는 제거).
      // (WD-1698) 성공 응답만 센다 — 오류 응답까지 세면 워커 계산이 실패해 동기 배치로 대체돼도 E2E 의 「워커에서 돌았다」 단언이 통과한다.
      if (import.meta.env.DEV || __E2E__) {
        const w = window as unknown as { __ontologyEulerWorkerRuns?: number };
        w.__ontologyEulerWorkerRuns = (w.__ontologyEulerWorkerRuns ?? 0) + 1;
      }
      p.resolve(result);
    };
    w.onerror = (ev) => {
      // 오류 난 워커는 이후 요청에 응답하지 못할 수 있으므로 끊고 버린다 — 다음 run 이 새 워커를 만들고, 그것도 실패하면 거절돼 동기 배치로 이어진다.
      w.terminate();
      if (worker === w) worker = null;
      rejectAll(new Error(ev.message || 'euler worker error'));
    };
  };
  attach(worker);

  // run·runGrouped 공통 — 메시지 본문(kind·req)만 다르다. 워커가 없으면 새로 만든다.
  // 종류별 결과는 모양이 같아(positions) WorkerResult 로 받아 각 메서드의 결과 타입으로 그대로 넘긴다.
  const send = (body: WorkerRequestBody): Promise<WorkerResult> =>
    new Promise<WorkerResult>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      try {
        if (!worker) {
          worker = spawn();
          attach(worker);
        }
        const msg: WorkerRequest = { id, ...body };
        worker.postMessage(msg);
      } catch (e) {
        pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });

  return {
    run(req: EulerLayoutRequest): Promise<EulerLayoutResult> {
      return send({ kind: 'euler', req });
    },
    runGrouped(req: GroupedLayoutRequest): Promise<GroupedLayoutResult> {
      return send({ kind: 'grouped', req });
    },
    terminate() {
      worker?.terminate();
      worker = null;
      rejectAll(new Error('euler worker terminated'));
    },
    abort() {
      worker?.terminate();
      worker = null;
      rejectAll(new Error('euler worker aborted'));
    },
  };
}
