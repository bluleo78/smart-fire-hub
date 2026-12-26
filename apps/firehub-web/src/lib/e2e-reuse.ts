/**
 * E2E 앱 이어 쓰기(WD-1431) — 앱을 다시 띄울 때 모듈에 남은 싱글턴 상태를 새 문서처럼 비운다.
 *
 * 왜 따로 모으나: 테스트마다 page.goto 로 문서를 새로 열면 번들 해석·첫 렌더 비용이 드는데, 이어 쓰기는 React 트리만
 * 내렸다 다시 올린다. 이때 모듈 수준 변수(토큰·갱신 큐·이동 기록·스크롤 위치·가드 등)는 그대로 남아 앞 테스트의
 * 상태가 새므로 여기서 한 번에 비운다. main.tsx 가 `__E2E__ && window.__E2E_REUSE_APP__` 블록 안에서만 동적 import 하므로
 * 운영 번들에는 이 파일도, 리셋 export 도 실리지 않는다(원본: WP df37ba913·d6bce8ee6).
 */
import type { QueryClient } from '@tanstack/react-query';
import { focusManager, onlineManager } from '@tanstack/react-query';

/**
 * 모듈 싱글턴과 브라우저 판정 값을 처음 상태로 돌린다.
 * - queryClient 캐시 비움
 * - 테스트가 덮어쓴 navigator.onLine·document.visibilityState·document.hidden own-prop 을 지워 기본 getter 로 되돌린 뒤,
 *   onlineManager·focusManager 의 수동 고정값을 푼다(안 풀면 다음 테스트의 쿼리가 paused 로 남는다).
 * - E2E 전용 window 카운터(__schemaRowRenders)를 지운다.
 * - 각 모듈의 reset…ForTest 는 동적 import — 이미 떠 있는 같은 모듈이라 새 비용이 없고 메인 번들에 싣지 않는다.
 */
export async function resetAppStateForE2E(queryClient: QueryClient): Promise<void> {
  queryClient.clear();

  Reflect.deleteProperty(navigator, 'onLine');
  Reflect.deleteProperty(document, 'visibilityState');
  Reflect.deleteProperty(document, 'hidden');
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);

  // E2E 빌드가 window 에 쌓는 줄별 커밋 카운터(SchemaExplorer, WD-1395)도 문서와 함께 사는 전역이라 비운다 — 안 비우면 앞 테스트가
  // 그린 테이블 이름(test_table 등)이 다음 테스트의 카운터에 남아 「150줄」 같은 개수 단언이 어긋난다(WD-1431).
  // __ontologyCy·__ontologySchemaCy 는 그래프가 언마운트 때 스스로 지운다.
  Reflect.deleteProperty(window, '__schemaRowRenders');

  const [client, authContext, appHistory, scroll, guardRegistry, widgetQueue, dialogFocus, modalInert, announce, schemaChange, importTracking, retryableLazy, listPosition, replayKey] =
    await Promise.all([
      import('../api/client'),
      import('../hooks/AuthContext'),
      import('./app-history'),
      import('../hooks/useScrollRestoration'),
      import('./unsaved-changes-guard-registry'),
      import('./widget-render-queue'),
      import('../components/ui/use-dialog-focus-restore'),
      import('../components/ui/use-modal-backdrop-inert'),
      // 그래프 탐색 결과 안내의 마지막 판정값(WD-1682) — 모듈 스코프 상태라 문서와 함께 사는 전역이다.
      // 이어 쓰기 모드에서 비워 두지 않으면 앞 테스트의 이력이 남아 «마운트 직후 안내 없음» 단언이
      // 테스트 순서에 의존한다(앱 CLAUDE.md 「E2E 앱 이어 쓰기」 — 새 모듈 상태는 여기에 연결한다).
      import('../pages/admin/components/instance-graph-announce'),
      // 온톨로지별 스키마 버전 기억(WD-1741) — QueryClient 가 키인데 이어 쓰기는 클라이언트를 바꾸지 않아 남는다.
      import('../pages/admin/schemaChangeMemory'),
      // 창 밖 임포트 추적(WD-1893) — 화면을 내려도 도는 타이머라 다음 테스트로 요청·토스트가 샌다.
      import('./import-job-tracking'),
      // 지연 AI 화면을 받아 두었는지(WD-2007) — 못 받았을 때 돌아갈 화면을 가르는 모듈 상태다.
      import('./retryable-lazy'),
      // 목록의 「더 보기」 건수·스크롤 자리(WD-2060)
      import('./list-position'),
      // 갱신 재전송 키(WD-2055) — 문서마다 메모리에 쥐는 값이라 다음 테스트가 앞 테스트의 키를 보낸다.
      import('../api/refresh-replay-key'),
    ]);
  client.resetClientStateForTest();
  authContext.resetPendingRefreshForTest();
  appHistory.resetAppHistoryForTest();
  scroll.resetScrollPositionsForTest();
  guardRegistry.resetGuardRegistryForTest();
  widgetQueue.__widgetRenderQueueTestApi?.reset();
  dialogFocus.resetDialogFocusRestoreForTest();
  modalInert.resetModalBackdropInertForTest();
  announce.resetJudgementForTest();
  schemaChange.resetSchemaChangeMemoryForTest();
  importTracking.resetImportJobTrackingForTest();
  retryableLazy.resetRetryableLazyForTest();
  listPosition.resetListPositionsForTest();
  replayKey.resetRefreshReplayKeyForTest();
}
