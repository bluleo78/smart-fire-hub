import type { ReactNode } from 'react';

import { PermissionsLoadErrorBanner } from '@/components/AdminOrPermissionRoute';
import { ConnectionWaitingNotice } from '@/components/ConnectionWaitingNotice';
import { Skeleton } from '@/components/ui/skeleton';
import { useMyPermissions } from '@/hooks/queries/useMyPermissions';
import { PERMISSIONS_OFFLINE_MESSAGE } from '@/hooks/useOnlineStatus';

/**
 * 관리 상세 화면을 내 권한을 안 뒤에만 그리는 문 (WD-1238).
 *
 * 라우트 가드는 권한을 모르는 채로도 ADMIN 을 들인다(오프라인 멈춤 WD-1234, 조회 실패). 상세는 첫 렌더 권한으로
 * 역할 할당·권한 편집 여부를 고정하므로, 그 상태로 그리면 권한을 받은 뒤에도 이유 없는 읽기 전용에 남는다.
 */
export function PermissionsReadyGate({ children }: { children: ReactNode }) {
  const { isLoading, isOfflinePaused, isFailedUnknown, isFetchPending, refetch } = useMyPermissions();
  // 오프라인 멈춤을 먼저 본다 — 실패 뒤 오프라인에서 다시 부르면 실패 안내가 아니라 연결 대기 안내(WD-1234)가 맞다
  if (isLoading && isOfflinePaused) {
    return (
      <div className="flex justify-center py-12">
        <ConnectionWaitingNotice
          message={PERMISSIONS_OFFLINE_MESSAGE}
          className="max-w-md"
          data-testid="detail-permission-offline"
        />
      </div>
    );
  }
  // 한 번도 받지 못한 채 실패: 다시 부르는 동안에도 안내를 유지한다(받으면 상세가 처음 마운트된다)
  if (isFailedUnknown) {
    return (
      <PermissionsLoadErrorBanner
        onRetry={() => void refetch()}
        retrying={isFetchPending}
        data-testid="detail-permission-error"
      />
    );
  }
  // 온라인 로딩은 가드 골격이 먼저 받는다 — 가드 밖에서 쓰일 때의 방어선
  if (isLoading) {
    return (
      <div className="space-y-6" aria-busy="true" data-testid="detail-permission-loading">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }
  return <>{children}</>;
}
