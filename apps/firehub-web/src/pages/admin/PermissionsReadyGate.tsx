import type { ReactNode } from 'react';

import { ConnectionWaitingNotice } from '@/components/ConnectionWaitingNotice';
import { Skeleton } from '@/components/ui/skeleton';
import { useMyPermissions } from '@/hooks/queries/useMyPermissions';
import { PERMISSIONS_OFFLINE_MESSAGE } from '@/hooks/useOnlineStatus';

/**
 * 관리 상세 화면을 내 권한을 안 뒤에만 그리는 문 (WD-1238).
 *
 * 라우트 가드는 권한을 모르는 채로도 ADMIN 을 들인다(오프라인 멈춤 WD-1234). 조회 실패는 가드가 화면 대신 안내한다(WD-1240). 상세는 첫 렌더 권한으로
 * 역할 할당·권한 편집 여부를 고정하므로, 그 상태로 그리면 권한을 받은 뒤에도 이유 없는 읽기 전용에 남는다.
 */
export function PermissionsReadyGate({ children }: { children: ReactNode }) {
  const { isLoading, isOfflinePaused } = useMyPermissions();
  // 처음부터 오프라인으로 멈춘 ADMIN — 가드가 들였으니 골격 대신 연결 대기 안내(WD-1234). 조회 실패는 가드가 먼저 받는다(WD-1240)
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
