import { AlertTriangle, RefreshCw } from 'lucide-react';
import { type RefObject, useLayoutEffect, useRef } from 'react';

import { PendingButton } from '@/components/PendingButton';
import { InlineBanner } from '@/components/ui/inline-banner';
import { returnFocusWhenLost } from '@/lib/focus-lost';
import { formatMonthDayTime, parseUtcDate } from '@/lib/formatters';
import type { GraphSyncStatus } from '@/types/ontology';

interface GraphSyncBannerProps {
  /** 온톨로지의 표 데이터셋별 반영 상태 — 아직 받기 전이면 undefined */
  syncs: GraphSyncStatus[] | undefined;
  /** 「다시 시도」 요청이 나가 있는 중인지 */
  retrying: boolean;
  onRetry: (datasetIds: number[]) => void;
  /** 초점을 쥔 「다시 시도」가 사라질 때 초점을 돌려줄 자리 */
  focusFallbackRef: RefObject<HTMLElement | null>;
}

/** 마지막 반영 시각(ms) — 한 번도 반영하지 못했으면 가장 오래된 것으로 친다 */
function syncedTime(sync: GraphSyncStatus): number {
  return sync.lastSyncedAt ? parseUtcDate(sync.lastSyncedAt).getTime() : 0;
}

/** 대표 이름 뒤에 나머지 건수를 붙인다 — 배너 한 줄에 이름을 다 늘어놓지 않기 위해 */
function namesLabel(sorted: GraphSyncStatus[]): string {
  const [first, ...rest] = sorted;
  return rest.length > 0 ? `${first.datasetName} 외 ${rest.length}개` : first.datasetName;
}

/**
 * 「다시 시도」 단추. 따로 뗀 이유: 권한·상태가 바뀌어 단추가 사라지는 순간을 정리(cleanup)에서 잡아,
 * 초점을 쥐고 있었다면 body 로 떨어지지 않게 돌려주기 위해서다.
 */
function RetryButton({
  retrying,
  onClick,
  focusFallbackRef,
}: {
  retrying: boolean;
  onClick: () => void;
  focusFallbackRef: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLButtonElement>(null);

  // layout effect 의 정리는 DOM 노드가 떨어지기 전에 돌아, 이때만 「단추가 초점을 쥐고 있었는지」를 알 수 있다
  useLayoutEffect(() => {
    const button = ref.current;
    // 별칭을 두는 까닭: 정리에서 ref.current 를 직접 읽으면 exhaustive-deps 가 경고한다(여기서는 늦게 읽는 것이 의도다)
    const fallbackRef = focusFallbackRef;
    return () => {
      if (document.activeElement !== button) return;
      // 돌아갈 자리의 ref 가 합성 ref(Radix 탭 등)면 같은 커밋에서 잠시 떼였다 다시 붙는다 — 커밋이 끝난 뒤에 읽는다
      queueMicrotask(() => {
        const target = fallbackRef.current;
        // 다른 탭으로 옮기며 사라진 것이면 돌려주지 않는다 — 선택되지 않은 탭은 초점만 받아도 선택돼(Radix) 도로 끌려온다
        if (target && target.getAttribute('aria-selected') !== 'false') returnFocusWhenLost(target);
      });
    };
  }, [focusFallbackRef]);

  return (
    <PendingButton ref={ref} pending={retrying} variant="outline" size="sm" onClick={onClick}>
      다시 시도
    </PendingButton>
  );
}

/**
 * 그래프 탐색 위의 「원본 데이터 변경 반영」 배너 (WD-1834).
 * 왜: 표 데이터를 바꾼 직후나 반영에 실패한 뒤의 그래프는 낡았는데, 알려 주지 않으면 최신으로 오인한다.
 * 실패(위)와 반영 중(아래)을 따로 보이고, 둘 다 없으면 아무것도 그리지 않는다.
 */
export function GraphSyncBanner({ syncs, retrying, onRetry, focusFallbackRef }: GraphSyncBannerProps) {
  // 실패는 가장 오래 낡은 것이, 반영 중은 datasetId 순이 대표다 — 폴링마다 대표가 뒤바뀌지 않게 순서를 고정한다
  const failed = (syncs ?? [])
    .filter((s) => s.state === 'FAILED')
    .sort((a, b) => syncedTime(a) - syncedTime(b) || a.datasetId - b.datasetId);
  const syncing = (syncs ?? []).filter((s) => s.state === 'SYNCING').sort((a, b) => a.datasetId - b.datasetId);
  if (failed.length === 0 && syncing.length === 0) return null;

  // 권한이 있는 실패만 다시 시도한다
  const retryIds = failed.filter((s) => s.canRetry).map((s) => s.datasetId);

  return (
    // 띄어쓰기 없는 긴 이름도 좁은 화면에서 넘치지 않게 어디서든 줄바꿈한다
    <div className="space-y-2 px-3 pt-2 [overflow-wrap:anywhere]" data-testid="graph-sync-banner">
      {failed.length > 0 && (
        <InlineBanner
          data-testid="graph-sync-failed"
          variant="warning"
          icon={<AlertTriangle />}
          actions={
            retryIds.length > 0 ? (
              <RetryButton retrying={retrying} onClick={() => onRetry(retryIds)} focusFallbackRef={focusFallbackRef} />
            ) : undefined
          }
        >
          {`원본 데이터 변경 반영 실패 — ${namesLabel(failed)} (${
            failed[0].lastSyncedAt ? `마지막 반영 ${formatMonthDayTime(failed[0].lastSyncedAt)}` : '아직 반영한 적 없음'
          })`}
        </InlineBanner>
      )}
      {syncing.length > 0 && (
        <InlineBanner
          data-testid="graph-sync-syncing"
          variant="info"
          icon={<RefreshCw className="animate-spin motion-reduce:animate-none" />}
        >
          {`원본 데이터 변경 반영 중 — ${namesLabel(syncing)}`}
        </InlineBanner>
      )}
    </div>
  );
}
