import { AlertTriangle } from 'lucide-react';
import { Outlet } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { InlineBanner } from '@/components/ui/inline-banner';
import { RestrictedNotice } from '@/components/ui/restricted-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { FORBIDDEN_TITLE } from '@/lib/page-title';

import { useMyPermissions } from '../hooks/queries/useMyPermissions';
import { useAuth } from '../hooks/useAuth';
import { PERMISSIONS_OFFLINE_MESSAGE } from '../hooks/useOnlineStatus';
import { ConnectionWaitingNotice } from './ConnectionWaitingNotice';
import { PageTitleOverride } from './PageTitleSync';

/** 화면 권한이 없을 때 보이는 안내 — 관리 화면 전체가 같은 문구를 쓴다(WD-121, WD-126 문구 선례). */
const SCREEN_FORBIDDEN_MESSAGE = '이 화면을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';

/**
 * 권한 조회 실패 안내 — 「권한 없음」이 아니라 불러오기 실패로 알리고 다시 시도를 준다.
 * 라우트 가드(비 ADMIN)와 관리 상세의 PermissionsReadyGate(ADMIN, WD-1238)가 같은 문구·모양을 쓰도록 한곳에 둔다.
 */
export function PermissionsLoadErrorBanner({
  onRetry,
  retrying = false,
  'data-testid': testId,
}: {
  onRetry: () => void;
  /** 다시 부르는 중 — 버튼을 끄고 문구를 바꿔 도는지 보이게 하고, 연타로 요청을 취소·재시작하지 않게 한다(WD-1238 리뷰 후속) */
  retrying?: boolean;
  'data-testid': string;
}) {
  return (
    <div className="flex justify-center py-12">
      <InlineBanner
        variant="warning"
        icon={<AlertTriangle />}
        className="max-w-md"
        data-testid={testId}
        actions={
          <Button size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
            {retrying ? '다시 불러오는 중…' : '다시 시도'}
          </Button>
        }
      >
        권한 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
      </InlineBanner>
    </div>
  );
}

/**
 * ADMIN 이거나 지정 권한 보유자만 화면을 연다(스펙 §5-1, WD-121).
 *
 * 관리 화면은 예전에 역할 이름(ADMIN)만 봐서, 역할에 user:read·role:read 등을 줘도 웹에서는 아무 효과가 없었다.
 * 서버가 화면별 권한 코드로 인가하므로 화면 진입도 같은 코드로 판정한다.
 *
 * - 권한이 없으면 홈으로 튕기지 않고 레이아웃 안에서 권한 안내를 보인다 — 말없이 홈으로 보내면 사용자는 왜 안 열리는지 모른다.
 * - 권한 조회가 끝나기 전에는 판단하지 않는다(로딩 중 안내가 깜빡이는 것 방지). ADMIN 도 기다린다 — 화면 안 버튼이
 *   권한 코드로 노출되므로, 기다리지 않으면 빈 권한으로 먼저 그려졌다가 버튼이 뒤늦게 나타난다. 이 기다림은 짧은 깜빡임 방지용일 뿐
 *   끝이 없는 대기가 아니다 — 오프라인으로 조회가 멈추면(WD-1234) ADMIN 은 진입에 권한 코드가 필요 없으므로 그대로 연다(예전 동작).
 * - 오프라인으로 멈춘 비 ADMIN 은 끝없는 골격 대신 연결 대기 안내를 보인다. 연결되면 자동 재조회로 저절로 풀린다.
 * - 권한 조회 자체가 실패하면 「권한 없음」이 아니라 불러오기 실패로 알린다 — 권한이 있는 사람에게 권한 요청을 하라고 하면 틀린 안내다.
 *   ADMIN 은 진입 판정에 권한 코드가 필요 없으므로 그대로 연다(예전과 같다).
 *   비 ADMIN 은 다시 시도하는 동안에도 실패 안내와 진행 상태를 유지한다(WD-1247).
 */
export function AdminOrPermissionRoute({ permission }: { permission: string }) {
  const { isAdmin, isLoading } = useAuth();
  const {
    permissions,
    isLoading: permLoading,
    isOfflinePaused,
    isError: permError,
    isFailedUnknown,
    isFetchPending,
    refetch,
  } = useMyPermissions();
  // 권한 조회가 오프라인으로 멈춘 동안(WD-1234): ADMIN 은 진입 판정에 권한 코드가 필요 없어 열고, 그 밖은 연결 대기 안내를 보인다.
  // 인증(isLoading) 로딩 중에는 신원을 모르므로 이 분기를 타지 않고 골격으로 둔다.
  if (!isLoading && permLoading && isOfflinePaused) {
    if (isAdmin) return <Outlet />;
    return (
      <div className="flex justify-center py-12">
        <ConnectionWaitingNotice
          message={PERMISSIONS_OFFLINE_MESSAGE}
          className="max-w-md"
          data-testid="screen-permission-offline"
        />
      </div>
    );
  }
  // 권한을 한 번도 받지 못한 채 실패했으면 다시 부르는 동안(pending)에도 골격으로 내리지 않는다 — 오프라인 분기 뒤에 둔다(PermissionsReadyGate 와 같은 순서).
  // ADMIN 은 진입에 권한 코드가 필요 없어 연다 — 내리면 마운트마다 다시 부른 조회로 골격 ↔ 화면이 번갈아 그려지며 요청이 끝없이 이어졌다(WD-1238).
  // 그 밖은 실패 안내를 유지해 「다시 불러오는 중…」을 보인다 — 골격으로 내리면 누른 시도가 보이지 않았다(WD-1247).
  // 받은 뒤 갱신이 실패한 경우(permError)도 같은 안내지만, 그때는 첫 기다림이 아니므로 로딩 중엔 아래 골격이 받는다.
  if (!isLoading && isFailedUnknown && isAdmin) return <Outlet />;
  if (!isLoading && !isAdmin && (isFailedUnknown || (!permLoading && permError))) {
    return (
      <PermissionsLoadErrorBanner
        onRetry={() => void refetch()}
        retrying={isFetchPending}
        data-testid="screen-permission-error"
      />
    );
  }
  if (isLoading || permLoading) {
    // 레이아웃 안 로딩 — 다른 화면의 Suspense 폴백(PageSkeleton, 06-feedback-states §A-1)과 같은 모양이다.
    return (
      <div className="space-y-6" aria-busy="true" data-testid="screen-permission-loading">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }
  if (!isAdmin && !permissions.has(permission)) {
    return (
      <div className="flex justify-center py-12">
        {/* URL 은 관리 화면 그대로지만 화면은 권한 안내다 — 탭 제목이 「사용자 관리」처럼 열린 척하지 않게 덮어쓴다(WD-580) */}
        <PageTitleOverride label={FORBIDDEN_TITLE} />
        <RestrictedNotice message={SCREEN_FORBIDDEN_MESSAGE} className="max-w-md" data-testid="screen-forbidden" />
      </div>
    );
  }
  return <Outlet />;
}
