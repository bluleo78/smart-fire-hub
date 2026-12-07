import { onlineManager, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { authApi } from '../../api/auth';
import { useAuth } from '../useAuth';

/**
 * 내 권한 코드(현재 워크스페이스). 웹은 지금까지 역할 이름(isAdmin)만 봤는데, 멤버 추가는 스펙상
 * user:write·role:assign 권한 기준이라 권한 코드를 직접 읽는다. 최종 판정은 서버 — 여기는 노출 결정용.
 *
 * 쿼리 키에 사용자·워크스페이스를 넣는다(WD-121). 로그아웃·재로그인은 페이지를 다시 읽지 않아 react-query 캐시가 남는데,
 * 키가 사용자와 무관하면 B 가 로그인해도 staleTime 동안 A 의 권한으로 메뉴·화면이 판정됐다. 로그아웃 시 캐시를 지우는
 * 방식은 세션이 바뀌는 경로(로그인·로그아웃·다른 탭 로그아웃·비밀번호 변경 완료)마다 빠짐없이 지워야 해서 한 곳만 놓쳐도
 * 다시 새지만, 키에 신원을 넣으면 어느 경로로 바뀌든 A 의 항목은 B 에게 닿지 않는다.
 * 로그인 전(user 없음)에는 조회하지 않는다 — 누구의 권한인지 정할 수 없는 요청이다.
 */
export function useMyPermissions() {
  const { user, activeTenantId } = useAuth();
  const userId = user?.id ?? null;
  const enabled = userId !== null;
  const query = useQuery({
    queryKey: ['auth', 'me', 'permissions', userId, activeTenantId],
    queryFn: () => authApi.myPermissions().then((r) => r.data),
    staleTime: 60_000,
    enabled,
  });
  const permissions = useMemo(() => new Set(query.data ?? []), [query.data]);
  // isLoading = 「권한을 아직 모름(가져오는 중 또는 멈춤)」. v5 의 query.isLoading(= isPending && isFetching)은
  // 오프라인으로 재시도가 멈춘(paused) 동안 false 라, 권한을 모르는데도 「없음」으로 단정해 쓰기 권한자에게
  // 조회 전용 안내가 떴다(WD-1234). 그래서 isPending 을 쓴다. enabled 를 곱하는 까닭: 로그인 전의 비활성 쿼리도
  // pending 이라 곱하지 않으면 영원히 로딩으로 남는다.
  // isOfflinePaused = 「권한을 모르는 채 실제 오프라인으로 멈춤」. isLoading 은 멈춤 동안 계속 참이라 골격만 그리면 끝없이 기다리게 되므로,
  // 소비 화면이 이 값으로 골격 대신 연결 대기 안내(또는 ADMIN 진입)로 갈라지게 한다. isPaused 는 탭 숨김으로도 참이라
  // onlineManager 로 실제 오프라인만 가른다(탭 숨김은 곧 이어질 조회라 골격 그대로). 구독(useOnlineStatus)하지 않고 읽기만 한다 —
  // 이 훅은 화면 수십 곳이 쓰는데, 멈춤에 들고 나는 순간은 쿼리 상태(fetchStatus)도 함께 바뀌어 어차피 다시 그려지므로
  // 연결 변화마다 모든 소비처를 다시 그리는 구독이 필요 없다.
  const isPausedUnknown = enabled && query.isPending && query.isPaused;
  return {
    permissions,
    isLoading: enabled && query.isPending,
    isOfflinePaused: isPausedUnknown && !onlineManager.isOnline(),
    isError: query.isError,
    // isFailedUnknown = 「권한을 한 번도 받지 못한 채 조회가 실패한 적이 있음」(WD-1238). 받은 적 없는 쿼리는 다시 부르면
    // isPending 으로 돌아가 isLoading·isError 만으로는 「처음 기다림」과 「실패 뒤 다시 부르는 중」을 가를 수 없다.
    // 가드는 이 값으로 ADMIN 을 골격으로 내리지 않고, 관리 상세는 빈 권한으로 그리지 않고 실패 안내를 유지한다.
    isFailedUnknown: enabled && query.data === undefined && query.errorUpdatedAt > 0,
    refetch: query.refetch,
  };
}
