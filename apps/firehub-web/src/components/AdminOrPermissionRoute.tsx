import { AlertTriangle } from 'lucide-react';
import { type ComponentProps, type ReactNode, useState } from 'react';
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
 * 권한 조회 실패 안내의 알맹이(InlineBanner) — 전체 화면 변형과 얇은 배너 변형(WD-1246)이 함께 쓴다.
 * 「권한 없음」이 아니라 불러오기 실패로 알리고 다시 시도를 준다.
 */
function PermissionsLoadErrorInline({
  onRetry,
  retrying = false,
  className,
  'data-testid': testId,
}: {
  onRetry: () => void;
  /** 다시 부르는 중 — 버튼을 끄고 문구를 바꿔 도는지 보이게 하고, 연타로 요청을 취소·재시작하지 않게 한다(WD-1238 리뷰 후속) */
  retrying?: boolean;
  className?: string;
  'data-testid': string;
}) {
  return (
    <InlineBanner
      variant="warning"
      icon={<AlertTriangle />}
      className={className}
      data-testid={testId}
      actions={
        <Button size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
          {retrying ? '다시 불러오는 중…' : '다시 시도'}
        </Button>
      }
    >
      권한 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
    </InlineBanner>
  );
}

/**
 * 권한 조회 실패 전체 화면 안내 — 라우트 가드가 비 ADMIN 과 권한을 받은 적 없는 ADMIN(WD-1240) 모두에게
 * 같은 문구·모양으로 보인다.
 */
function PermissionsLoadErrorBanner(props: Omit<ComponentProps<typeof PermissionsLoadErrorInline>, 'className'>) {
  return (
    <div className="flex justify-center py-12">
      <PermissionsLoadErrorInline {...props} className="max-w-md" />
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
 *   끝이 없는 대기가 아니다 — 오프라인으로 조회가 멈추면(WD-1234) 실패한 적 없는 ADMIN 은 진입에 권한 코드가 필요 없으므로 그대로 연다.
 * - 오프라인으로 멈춘 비 ADMIN 은 끝없는 골격 대신 연결 대기 안내를 보인다. 연결되면 자동 재조회로 저절로 풀린다.
 * - 권한 조회 자체가 실패하면 「권한 없음」이 아니라 불러오기 실패로 알린다 — 권한이 있는 사람에게 권한 요청을 하라고 하면 틀린 안내다.
 *   ADMIN 도 한 번도 권한을 받지 못한 채 실패했으면(isFailedUnknown) 화면을 열지 않고 같은 실패 안내·다시 시도를 보인다(WD-1240) —
 *   열면 화면 안 버튼·편집이 빈 권한으로 그려져 이유 없이 읽기 전용에 갇힌다. 실패 뒤 오프라인에서 다시 부르면 연결 대기 안내를 보인다.
 *   안내를 유지한 채 다시 부르므로 골격 ↔ 화면이 번갈아 그려지며 요청이 끝없이 이어지지 않는다(WD-1238).
 *   비 ADMIN 도 받은 적 없이 실패했으면 다시 시도하는 동안 실패 안내와 진행 상태를 유지한다(WD-1247).
 * - 오프라인으로 권한을 모른 채 들인 ADMIN 은 연결 뒤 재조회가 시작돼도 골격으로 내리지 않고 열린 화면을 유지한다(WD-1246) —
 *   골격으로 바꾸면 Outlet 이 언마운트되어 화면 안 입력값이 사라진다. 권한을 받거나 다른 권한 코드의 가드로 옮겨 가면 래치를 푼다(라우터가 형제 가드를 리마운트하지 않으므로 permission 변경으로 푼다).
 */
export function AdminOrPermissionRoute({ permission }: { permission: string }) {
  const { isAdmin, isLoading, user, activeTenantId } = useAuth();
  const {
    permissions,
    isLoading: permLoading,
    isOfflinePaused,
    isError: permError,
    isFailedUnknown,
    isFetchPending,
    refetch,
  } = useMyPermissions();
  // WD-1246 래치: 오프라인으로 권한을 모른 채 ADMIN 을 들였는지 — 켜져 있으면 재조회·실패·재오프라인 동안에도 화면을 유지한다.
  // 들인 때의 「권한 코드·사용자·워크스페이스」 키를 기억해, 키가 바뀌면 저절로 꺼진 것으로 본다 — React Router 는 형제 라우트의
  // 다른 가드로 옮겨도 가드를 리마운트하지 않고, 사용자·워크스페이스가 바뀌면 권한을 새로 조회하므로(실패하면 WD-1240 전체 안내).
  // 켜고 끄기는 useMyPermissions 의 offlineLatched 처럼 렌더 중 조건부 setState 다(effect 를 거치면 한 프레임 골격이 보인다).
  const latchKey = `${permission}|${user?.id ?? ''}|${activeTenantId ?? ''}`;
  const [admittedKey, setAdmittedKey] = useState<string | null>(null);
  const admittedUnknown = admittedKey === latchKey;
  // 항상 같은 모양(<>{배너}<Outlet /></>)으로 그려 분기가 바뀌어도 페이지가 리마운트되지 않게 한다 — 입력값 보존.
  const withBanner = (banner: ReactNode) => (
    <>
      {banner}
      <Outlet />
    </>
  );
  // 래치를 푸는 때: 권한을 받았을 때(실패·재오프라인 동안에는 유지), 또는 키가 바뀌었을 때(남겨 두면 같은 키로 돌아올 때 되살아난다)
  if (admittedKey !== null && (admittedKey !== latchKey || (!permLoading && !isFailedUnknown))) setAdmittedKey(null);
  // 실패 안내 — 비 ADMIN 의 조회 실패와 권한을 받은 적 없는 ADMIN 의 실패(WD-1240)가 함께 쓴다.
  const loadErrorBanner = (
    <PermissionsLoadErrorBanner
      onRetry={() => void refetch()}
      retrying={isFetchPending}
      data-testid="screen-permission-error"
    />
  );
  // 들인 ADMIN 은 다른 분기보다 먼저 화면을 유지한다. 재조회가 실패했으면 얇은 배너로 알리고(다시 시도),
  // 실패 뒤 오프라인으로 다시 부르면 연결 대기 배너. 인증을 다시 불러오는 중(isLoading)에는 신원을 모르므로 아래 골격으로 둔다.
  if (admittedUnknown && isAdmin && !isLoading) {
    let banner: ReactNode = null;
    if (isFailedUnknown && isOfflinePaused) {
      banner = (
        <ConnectionWaitingNotice
          message={PERMISSIONS_OFFLINE_MESSAGE}
          className="mb-4"
          data-testid="screen-permission-offline-banner"
        />
      );
    } else if (isFailedUnknown) {
      banner = (
        <PermissionsLoadErrorInline
          onRetry={() => void refetch()}
          retrying={isFetchPending}
          className="mb-4"
          data-testid="screen-permission-error-banner"
        />
      );
    }
    return withBanner(banner);
  }
  // 권한 조회가 오프라인으로 멈춘 동안(WD-1234): 실패한 적 없는 ADMIN 은 진입 판정에 권한 코드가 필요 없어 열고(이때 래치를 켠다),
  // 그 밖(비 ADMIN, 실패 뒤 다시 부르는 ADMIN)은 연결 대기 안내를 보인다 — 실패 이력이 있으면 열어도 빈 권한으로 그려진다(WD-1240).
  // 인증(isLoading) 로딩 중에는 신원을 모르므로 이 분기를 타지 않고 골격으로 둔다.
  if (!isLoading && permLoading && isOfflinePaused) {
    if (isAdmin && !isFailedUnknown) {
      if (!admittedUnknown) setAdmittedKey(latchKey);
      return withBanner(null);
    }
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
  // 권한을 받은 적 없이 실패했으면 다시 부르는 동안(permLoading)에도 골격으로 내리지 않고 안내를 유지한다 — 오프라인 분기 뒤에 둔다.
  // ADMIN: 내리면 마운트마다 다시 부른 조회로 골격 ↔ 화면이 번갈아 그려지며 요청이 끝없이 이어졌다(WD-1238).
  // 비 ADMIN: 골격으로 내리면 「다시 불러오는 중…」이 보이지 않아 누른 시도가 있었는지 알 수 없었다(WD-1247).
  if (!isLoading && isFailedUnknown) return loadErrorBanner;
  if (isLoading || permLoading) {
    // 레이아웃 안 로딩 — 다른 화면의 Suspense 폴백(PageSkeleton, 06-feedback-states §A-1)과 같은 모양이다.
    return (
      <div className="space-y-6" aria-busy="true" data-testid="screen-permission-loading">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }
  if (!isAdmin && permError) return loadErrorBanner;
  if (!isAdmin && !permissions.has(permission)) {
    return (
      <div className="flex justify-center py-12">
        {/* URL 은 관리 화면 그대로지만 화면은 권한 안내다 — 탭 제목이 「사용자 관리」처럼 열린 척하지 않게 덮어쓴다(WD-580) */}
        <PageTitleOverride label={FORBIDDEN_TITLE} />
        <RestrictedNotice message={SCREEN_FORBIDDEN_MESSAGE} className="max-w-md" data-testid="screen-forbidden" />
      </div>
    );
  }
  return withBanner(null);
}
