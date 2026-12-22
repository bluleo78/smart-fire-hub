import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { formatElapsedTime } from '@/lib/formatters';
import { cn } from '@/lib/utils';

interface GraphFreshnessControlProps {
  /** TanStack Query 의 dataUpdatedAt(ms) — 그래프를 마지막으로 받은 시각 */
  dataUpdatedAt: number;
  isFetching: boolean;
  /** 마지막 다시 받기가 실패했는지(받아 둔 그래프는 유지된다) */
  isError: boolean;
  onRefresh: () => void;
}

/**
 * 컨트롤과 빈 자리가 함께 쓰는 고정 폭(WD-1691) — 문구(「방금 기준」·「갱신 중」·「새로고침 실패」)가 바뀌어도,
 * 컨트롤이 없을 때도 툴바 폭이 같아 1280px 에서 툴바가 줄바꿈되지 않는다(WD-840). 112px 은 가장 긴 고정 문구
 * 「새로고침 실패」+버튼(32px)이 들어가는 폭이다. 「12시간 전 기준」처럼 더 긴 경과 문구는 말줄임하고 title 로 전체를 보인다.
 */
export const GRAPH_FRESHNESS_SLOT_CLASS = 'w-28 h-8 shrink-0';

/**
 * 그래프 탐색 툴바의 「기준 시각 + 새로고침」 (WD-1691).
 * 왜: 화면에 떠 있는 그래프가 언제 받은 것인지 알 수 없으면 낡은 그래프를 최신으로 오인한다.
 * WidgetFreshnessBar 와 같은 패턴 — 10초마다 now 를 갱신해 「N분 전 기준」이 흐르게 한다.
 * 문구 span 에는 role=status/aria-live 를 달지 않는다(10초마다 낭독되는 것을 막기 위해).
 */
export function GraphFreshnessControl({ dataUpdatedAt, isFetching, isError, onRefresh }: GraphFreshnessControlProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);

  // 우선순위: 받는 중 > 실패 > 기준 시각. 실패여도 보던 그래프는 그대로라 문구만 바꾼다.
  const failed = isError && !isFetching;
  const text = isFetching ? '갱신 중' : failed ? '새로고침 실패' : `${formatElapsedTime(Math.max(0, now - dataUpdatedAt))} 기준`;

  return (
    <div className={cn('flex items-center justify-end gap-1 whitespace-nowrap', GRAPH_FRESHNESS_SLOT_CLASS)}>
      <span title={text} className={cn('min-w-0 truncate text-xs', failed ? 'text-destructive' : 'text-muted-foreground')}>{text}</span>
      <Button
        variant="ghost"
        size="icon"
        aria-label="그래프 새로고침"
        // disabled 대신 aria-disabled — 받는 중에도 초점이 버튼에 남아 body 로 떨어지지 않게 한다(WD-1691 리뷰)
        aria-disabled={isFetching}
        className={cn('size-8 shrink-0', isFetching && 'opacity-50 cursor-not-allowed')}
        onClick={() => {
          // 받는 중 클릭은 무시한다(요청이 겹치지 않게)
          if (isFetching) return;
          onRefresh();
        }}
      >
        <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />
      </Button>
      {/* 실패로 바뀔 때만 스크린리더에 알린다 — 10초마다 바뀌는 경과 문구는 알리지 않는다 */}
      <span role="status" className="sr-only">
        {failed ? '그래프 새로고침 실패' : ''}
      </span>
    </div>
  );
}
