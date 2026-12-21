import type { EulerLayoutRequest, EulerLayoutResult } from './eulerLayoutCompute';

/** 워커 배치 클라이언트 — run 은 요청마다 Promise 를 돌려주고, terminate 는 워커를 끝내며 대기 요청을 거절한다. */
export type EulerLayoutClient = {
  run(req: EulerLayoutRequest): Promise<EulerLayoutResult>;
  terminate(): void;
  /** 대기 중인 계산을 모두 버린다 — 워커를 끝내고 다음 run 때 새로 만든다(취소된 요청이 4초 상한까지 돌며 뒤 요청을 막지 않게). */
  abort(): void;
};

type Pending = {
  resolve: (r: EulerLayoutResult) => void;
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
    w.onmessage = (
      ev: MessageEvent<{
        id: number;
        result?: EulerLayoutResult;
        error?: string;
      }>,
    ) => {
      const { id, result, error } = ev.data;
      const p = pending.get(id);
      if (!p) return; // terminate·거절 뒤 늦게 온 응답은 무시
      pending.delete(id);
      // E2E/DEV 에서만 워커가 실제로 결과를 낸 횟수를 노출한다(운영 번들에서는 제거).
      if (import.meta.env.DEV || __E2E__) {
        const w = window as unknown as { __ontologyEulerWorkerRuns?: number };
        w.__ontologyEulerWorkerRuns = (w.__ontologyEulerWorkerRuns ?? 0) + 1;
      }
      if (error !== undefined || !result) p.reject(new Error(error ?? 'euler worker: empty result'));
      else p.resolve(result);
    };
    w.onerror = (ev) => {
      // 오류 난 워커는 이후 요청에 응답하지 못할 수 있으므로 끊고 버린다 — 다음 run 이 새 워커를 만들고, 그것도 실패하면 거절돼 동기 배치로 이어진다.
      w.terminate();
      if (worker === w) worker = null;
      rejectAll(new Error(ev.message || 'euler worker error'));
    };
  };
  attach(worker);

  return {
    run(req) {
      return new Promise<EulerLayoutResult>((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        try {
          if (!worker) {
            worker = spawn();
            attach(worker);
          }
          worker.postMessage({ id, req });
        } catch (e) {
          pending.delete(id);
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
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
