import { AlertTriangle } from 'lucide-react';
import { type ReactNode, useId } from 'react';

import { PendingButton } from '../../../components/PendingButton';
import { InlineBanner } from '../../../components/ui/inline-banner';
import type { useRemovedItemFocus } from '../../../hooks/useRemovedItemFocus';
import { extractApiError } from '../../../lib/api-error';
import type { LoadProblem } from './useLoadProblem';

interface LoadProblemBannerProps {
  problem: LoadProblem;
  title: string;
  /** 오프라인일 때 보일 연결 대기 안내 */
  offlineText: string;
  /** 다시 해도 같은 실패이고 서버 메시지가 없을 때의 문구 */
  deniedText: string;
  /** 탭에서 부른 useRemovedItemFocus 의 반환값 — 훅은 배너가 사라진 뒤에도 살아 있어야 초점을 옮긴다 */
  focusProps: ReturnType<typeof useRemovedItemFocus>;
  'data-testid': string;
  /** 「다시 시도」 옆에 둘 다른 동작 — 「다시 시도」가 없는 실패·오프라인에도 보인다 */
  extraActions?: ReactNode;
  /** 까닭 문단 뒤에 덧붙일 안내 */
  children?: ReactNode;
}

/** 조회 실패·오프라인 안내 배너 — 문서 탭(온톨로지 연결·문서 목록)과 데이터 탭(행 조회)이 함께 쓴다 (WD-1886·WD-1897·WD-1908). */
export function LoadProblemBanner({
  problem,
  title,
  offlineText,
  deniedText,
  focusProps,
  'data-testid': testId,
  extraActions,
  children,
}: LoadProblemBannerProps) {
  // 배너가 둘이면 「다시 시도」 버튼 이름이 같으므로, 제목을 버튼 설명으로 이어 구분한다 (WD-1897)
  const titleId = useId();
  return (
    <InlineBanner
      variant="warning"
      icon={<AlertTriangle />}
      title={<span id={titleId}>{title}</span>}
      data-testid={testId}
      {...focusProps}
      actions={
        problem.canRetry || extraActions ? (
          <>
            {problem.canRetry && (
              <PendingButton variant="outline" size="sm" pending={problem.retrying} onClick={problem.retry} aria-describedby={titleId}>
                {problem.retrying ? '다시 시도 중…' : '다시 시도'}
              </PendingButton>
            )}
            {extraActions}
          </>
        ) : undefined
      }
    >
      <p>{problem.offline ? offlineText : extractApiError(problem.error, problem.canRetry ? '잠시 후 다시 시도해 주세요.' : deniedText)}</p>
      {children}
    </InlineBanner>
  );
}
