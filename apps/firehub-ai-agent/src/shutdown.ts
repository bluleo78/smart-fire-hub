// 종료 신호(SIGTERM·SIGINT) 처리 — 순서를 index.ts 밖으로 꺼내 테스트가 그대로 검증하게 한다(WD-1634 리뷰 후속).
//
// 순서: ① 기동 워밍업 루프를 멈춘다(끝나는 중에 Neo4j 재시도가 이어지지 않게)
//       ② HTTP 서버가 새 연결을 받지 않고 진행 중인 요청이 끝나기를 기다린다
//       ③ 그 뒤에 Neo4j 드라이버를 닫는다 — 먼저 닫으면 아직 도는 그래프 요청이 깨지고, 그 요청이 getSession() 으로
//          새 드라이버를 다시 만들어 닫히지 않은 채 남는다(리뷰 지적).
//       ④ 정상 종료. 어느 단계가 걸려도 forceExitMs 뒤에는 강제로 끝낸다.

/** 종료 처리에 필요한 것들 — 실제 값은 index.ts 가, 테스트는 가짜를 넣는다. */
export interface ShutdownDeps {
  /** 기동 워밍업을 멈추는 신호 */
  warmupAbort: AbortController;
  /** HTTP 서버 — close 콜백은 진행 중인 요청이 모두 끝난 뒤 불린다 */
  server: { close(callback: () => void): unknown };
  /** Neo4j 드라이버 닫기 */
  closeDriver: () => Promise<void>;
  exit: (code: number) => void;
  /** 강제 종료 타이머(기본 setTimeout) */
  setTimer?: (fn: () => void, ms: number) => unknown;
  forceExitMs?: number;
}

/** 종료 신호를 받았을 때 부를 함수를 만든다. */
export function createShutdown(deps: ShutdownDeps): (signal: string) => void {
  const { warmupAbort, server, closeDriver, exit, setTimer = setTimeout, forceExitMs = 5000 } = deps;
  return (signal: string) => {
    console.log(`${signal} received, shutting down gracefully...`);
    warmupAbort.abort();
    server.close(() => {
      // 요청이 모두 끝난 뒤에만 드라이버를 닫는다. 닫기 실패는 종료를 막지 않는다.
      void closeDriver()
        .catch(() => {})
        .finally(() => exit(0));
    });
    // 진행 중인 요청이나 워밍업 연결 timeout 이 끝나지 않아도 오래 붙잡지 않는다.
    setTimer(() => exit(1), forceExitMs);
  };
}
