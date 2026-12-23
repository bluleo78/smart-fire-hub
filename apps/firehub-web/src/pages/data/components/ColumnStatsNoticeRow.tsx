import { type RefObject, useCallback } from 'react';

import { Button } from '../../../components/ui/button';
import { TableErrorRow } from '../../../components/ui/table-empty';
import type { useColumnStats } from '../../../hooks/queries/useDatasets';
import { offlineMessage, useOnlineStatus } from '../../../hooks/useOnlineStatus';
import { isForbiddenError, isRetryableLoadError } from '../../../lib/api-error';

interface ColumnStatsNoticeRowProps {
  /** 통계 조회 상태 */
  query: Pick<
    ReturnType<typeof useColumnStats>,
    'isPending' | 'isFetching' | 'isPaused' | 'isError' | 'error' | 'refetch'
  >;
  colSpan: number;
  /** 이 행을 연 펼치기 버튼 — 「다시 시도」가 초점을 쥔 채 사라지면 여기로 돌려준다 */
  toggleRef: RefObject<HTMLButtonElement | null>;
}

/**
 * 펼친 필드에 보일 통계가 없을 때 그 까닭을 알리는 행 (WD-1837) — 눌러도 아무것도 안 보여 고장처럼 느껴지지 않게 한다.
 * 분기 순서가 중요하다: 연결·진행 중을 먼저 봐야 재조회 중인 옛 응답이나 실패 뒤 재시도를 「없음」·「실패」로 잘못 알리지 않는다.
 */
export function ColumnStatsNoticeRow({ query, colSpan, toggleRef }: ColumnStatsNoticeRowProps) {
  const { isPending, isFetching, isPaused, isError, error, refetch } = query;
  const isOnline = useOnlineStatus();
  // 「다시 시도」는 눌렀을 때뿐 아니라 저절로 재조회(다시 연결·캐시 무효화)될 때도 사라진다 — 초점이 body 로 떨어지지 않게
  // 사라지는 순간 초점이 여기 있었으면 펼치기 버튼으로 옮긴다. 참조를 고정하지 않으면 렌더마다 cleanup 이 돌아 초점을 빼앗는다.
  // preventScroll: 표를 오른쪽으로 민 채 눌러도 첫 열의 펼치기 버튼을 보이려고 표가 왼쪽으로 튀지 않게 한다.
  const retryRef = useCallback(
    (button: HTMLButtonElement) => () => {
      if (document.activeElement === button) toggleRef.current?.focus({ preventScroll: true });
    },
    [toggleRef],
  );
  // 모든 분기가 같은 여백의 한 행이다 — TableErrorRow 가 tone 을 key 로 쓰므로 톤이 같은 분기끼리는 같은 라이브 리전의 변화로 낭독된다
  const rowProps = { colSpan, className: 'py-4' };

  if (isPaused && !isOnline) {
    return <TableErrorRow {...rowProps} tone="muted" message={offlineMessage('통계를')} />;
  }
  if (isFetching || isPaused || isPending) {
    return <TableErrorRow {...rowProps} tone="muted" message="통계를 불러오는 중입니다." />;
  }
  if (isError && isForbiddenError(error)) {
    // 권한 문제는 다시 해도 같아 재시도를 주지 않는다
    return (
      <TableErrorRow {...rowProps} tone="muted" message="통계를 볼 권한이 없습니다. 관리자에게 권한을 요청하세요." />
    );
  }
  if (isError) {
    return (
      <TableErrorRow
        {...rowProps}
        message="통계를 불러오지 못했습니다."
        // 404 처럼 다시 해도 같은 실패에는 재시도를 주지 않는다
        action={
          isRetryableLoadError(error) && (
            <Button ref={retryRef} variant="outline" size="sm" className="mt-2" onClick={() => void refetch()}>
              다시 시도
            </Button>
          )
        }
      />
    );
  }
  return <TableErrorRow {...rowProps} tone="muted" message="이 필드의 통계가 없습니다." />;
}
