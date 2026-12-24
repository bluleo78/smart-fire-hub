import { useRef } from 'react';

import { PendingButton } from '@/components/PendingButton';
import { DelayedStatus } from '@/components/ui/table-empty';
import { offlineListMessage, useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useRemovedItemFocus } from '@/hooks/useRemovedItemFocus';
import { extractApiError, isRetryableLoadError, listLoadErrorProps } from '@/lib/api-error';

interface LoadMoreFailureProps {
  /** 「더 보기」 조회 오류 — 문구·역할·「다시 시도」 유무를 정한다 */
  error: unknown;
  /** 목록 이름 — 403 권한 안내에 들어간다(예: 리포트, 실행 이력) */
  noun: string;
  /** 실패할 때마다 바뀌는 값 — 같은 문구도 다시 낭독하게 한다 */
  announceKey: string | number;
  /** 「다시 시도」 클릭 처리 */
  onRetry: () => void;
  /**
   * 「다시 시도」 진행 중 여부 — 눌러도 이 블록이 남는 화면(예: 무한 쿼리)만 넘긴다.
   * 누르면 블록이 바로 사라지는 화면은 생략한다(잠그지 않는다).
   */
  pending?: boolean;
}

/** 다시 시도할 만한 실패가 아닐 때 서버 사유가 없으면 쓰는 문구 */
const FALLBACK_MESSAGE = '다음 목록을 불러오지 못했습니다.';

/**
 * 목록 「더 보기」 조회 실패 안내 + 「다시 시도」 (WD-956).
 *
 * 왜 공용인가: 리포트·실행 이력·알림·AI 검수·활동 피드가 같은 문구·구조를 써야 해서 한 곳에 둔다.
 * 다시 하면 나아질 수 있는 실패(5xx·네트워크 등)에만 「다시 시도」를 주고, 403 은 권한 안내, 그 밖은 서버 사유만 보인다 (WD-1878).
 * 「다시 시도」는 alert 밖 바로 뒤 형제로 둔다 — DelayedStatus 가 내용을 갈아 끼워 안에 두면 초점이 끊긴다.
 * 잠금은 disabled 가 아닌 PendingButton(aria-disabled)이 맡아, 폴링·재조회 중에도 키보드 초점이 body 로 빠지지 않는다.
 * 바깥 상자(data-load-failure)는 버튼이 없을 때만 초점을 받는 자리다 — Tab 순서에는 넣지 않는다.
 * 버튼이 있을 때도 tabindex 를 두면 Safari 가 마우스로 누른 버튼 대신 상자에 초점을 줘, 키보드로 누른 것처럼 초점을 옮기게 된다.
 */
export function LoadMoreFailure({ error, noun, announceKey, onRetry, pending = false }: LoadMoreFailureProps) {
  const retryable = isRetryableLoadError(error);
  // 403 판정·문구는 다른 목록의 실패 안내와 같은 곳에서 정한다
  const { tone, message: loadErrorMessage } = listLoadErrorProps(error, noun);
  const forbidden = tone === 'muted';
  const role = forbidden ? 'status' : 'alert';
  let message = '다음 목록을 불러오지 못했습니다. 다시 시도하세요.';
  if (forbidden) message = loadErrorMessage;
  else if (!retryable) message = extractApiError(error, FALLBACK_MESSAGE);

  const boxRef = useRef<HTMLDivElement>(null);
  // 다시 시도한 결과가 재시도 불가 오류면 초점을 가진 버튼이 사라져 body 로 빠지므로 안내 상자가 받는다 (WD-1878)
  // 스크롤은 옮기지 않는다 — 기다리는 사이 사용자가 목록의 다른 곳을 보고 있을 수 있다
  const retryFocus = useRemovedItemFocus({ selector: 'button', fallbackFocusRef: boxRef, preventScroll: true });

  return (
    <div
      ref={boxRef}
      {...retryFocus}
      data-load-failure
      tabIndex={retryable ? undefined : -1}
      className="py-2 flex flex-col items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {/* 역할이 바뀌면 라이브 리전을 새로 만들고, announceKey 가 바뀌면 같은 문구도 다시 낭독한다 */}
      <DelayedStatus
        key={role}
        role={role}
        announceKey={String(announceKey)}
        className={`px-2 text-center text-sm [overflow-wrap:anywhere] ${forbidden ? 'text-muted-foreground' : 'text-destructive'}`}
      >
        {message}
      </DelayedStatus>
      {retryable && (
        <PendingButton
          pending={pending}
          variant="outline"
          size="sm"
          onClick={onRetry}
        >
          다시 시도
        </PendingButton>
      )}
    </div>
  );
}

interface LoadMoreOfflineNoticeProps {
  /** 「더 보기」·「다시 시도」 응답을 기다리는 중인지 — 화면이 버튼을 잠그는 조건과 같은 값을 넘긴다 */
  waiting: boolean;
  /** 쿼리 isPaused — 오프라인뿐 아니라 탭 숨김으로 재시도가 멈춰도 참이라, 안에서 실제 온라인 여부와 함께 본다 */
  isPaused: boolean;
  /** 목록 이름(offlineListMessage 의 label) — 예: 실행 이력, 리포트 */
  label: string;
}

/**
 * 「더 보기」 기다림이 오프라인으로 멈췄을 때 버튼 자리 아래에 보이는 연결 대기 안내 (WD-1035).
 *
 * 왜 표 분기(useOfflinePaused)가 아닌가: 「더 보기」는 조건 변경이 아니라 이어 받기라 보던 행을 지워 표를 안내로 바꾸지 않는다.
 * 버튼(또는 실패 블록의 「다시 시도」)은 잠긴 채 남아 초점을 지키고, 연결되면 재조회와 함께 안내가 사라진다.
 * 버튼 보임 조건과 상관없이 그리도록 버튼 분기 밖에 둔다. DelayedStatus 로 그려 마운트와 함께 낭독되게 한다(WD-815).
 */
export function LoadMoreOfflineNotice({ waiting, isPaused, label }: LoadMoreOfflineNoticeProps) {
  const isOnline = useOnlineStatus();
  if (!(waiting && isPaused && !isOnline)) return null;
  return <DelayedStatus className="text-center text-sm text-muted-foreground">{offlineListMessage(label)}</DelayedStatus>;
}
