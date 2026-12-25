import { TriangleAlert } from 'lucide-react';
import { type RefObject, useState } from 'react';

import { PendingButton } from '@/components/PendingButton';
import { InlineBanner } from '@/components/ui/inline-banner';
import { useRemovedItemFocus } from '@/hooks/useRemovedItemFocus';

interface StaleExecutionBannerProps {
  /** 읽은 상세가 있는데 재조회가 실패한 상태인지 — 참일 때만 배너를 보인다 */
  stale: boolean;
  /** 상세를 다시 읽는다 — 성공·실패와 상관없이 요청이 끝나면 이행한다 */
  onRetry: () => Promise<unknown>;
  /** 재조회가 성공해 「다시 시도」가 사라질 때 초점을 받을 화면 제목 */
  headingRef: RefObject<HTMLElement | null>;
}

/**
 * 실행 상세 위의 「최신이 아닐 수 있음」 안내(WD-2037 리뷰 후속) — 실행 이력 목록의 갱신 실패 배너(WD-1203)와 같은 모양이다.
 * 재조회가 계속 실패하면 옛 상태(「실행 중」)와 「실행 취소」가 그대로 남으므로 그 사실과 다시 받을 길을 알린다.
 * 폴링(3초)마다 되풀이되지 않게 토스트가 아니라 실패한 동안 남아 있는 배너로 보인다.
 *
 * 「다시 시도」는 사용자가 누른 재시도 중에만 잠근다 — 백그라운드 폴링 중에 잠기면 눌러도 반응이 없어 보인다.
 * 실행이 바뀌면 재시도 상태를 이어받지 않도록 호출자가 실행 id 를 key 로 준다.
 */
export function StaleExecutionBanner({ stale, onRetry, headingRef }: StaleExecutionBannerProps) {
  const [isRetrying, setIsRetrying] = useState(false);
  const removedFocus = useRemovedItemFocus({ selector: '[data-retry-execution]', fallbackFocusRef: headingRef, preventScroll: true });

  const retry = () => {
    setIsRetrying(true);
    void onRetry().finally(() => setIsRetrying(false));
  };

  return (
    // 배너가 사라져도 남아 초점을 지켜보는 상자 — contents 라 배치에는 끼어들지 않는다
    <div className="contents" {...removedFocus}>
      {stale && (
        <InlineBanner
          variant="warning"
          className="m-2"
          icon={<TriangleAlert />}
          actions={
            <PendingButton data-retry-execution variant="outline" size="sm" pending={isRetrying} onClick={retry}>
              다시 시도
            </PendingButton>
          }
        >
          실행 정보를 새로 받지 못했습니다. 표시된 실행 상태가 최신이 아닐 수 있습니다.
        </InlineBanner>
      )}
    </div>
  );
}
