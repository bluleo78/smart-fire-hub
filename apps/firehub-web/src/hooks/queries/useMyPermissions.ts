import { useQuery } from '@tanstack/react-query';
import { useMemo, useState, useSyncExternalStore } from 'react';

import { authApi } from '../../api/auth';
import { useAuth } from '../useAuth';
import { readOnline, subscribeOnline } from '../useOnlineStatus';

/** 멈춤이 아닐 때 쓰는 빈 구독 — 연결이 바뀌어도 다시 그리지 않는다 */
const subscribeNone = () => () => {};
const readAlwaysOnline = () => true;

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
  // onlineManager 로 실제 오프라인만 가른다(탭 숨김은 곧 이어질 조회라 골격 그대로).
  // 연결 상태는 멈춘 동안에만 구독한다(WD-1234 리뷰 후속). 읽기만 하면 탭이 숨겨져 재시도가 이미 멈춘 뒤 연결이 끊길 때
  // 쿼리 상태(fetchStatus)가 그대로라 다시 그려지지 않아 골격에 머물렀다. 그렇다고 늘 구독하면 이 훅을 쓰는 화면 수십 곳이
  // 연결 변화마다 다시 그려지므로, 멈춤이 아닐 때는 빈 구독·고정값(true)으로 둔다 — 멈춤에 드는 순간 구독으로 바뀐다.
  const isPausedUnknown = enabled && query.isPending && query.isPaused;
  const isOnline = useSyncExternalStore(
    isPausedUnknown ? subscribeOnline : subscribeNone,
    isPausedUnknown ? readOnline : readAlwaysOnline,
    readAlwaysOnline,
  );
  // 한 번 오프라인 멈춤으로 판정하면 멈춤이 풀릴 때(쿼리가 다시 가져오거나 끝날 때)까지 유지한다. 탭이 숨겨진 채 연결이 돌아오면
  // 재시도는 여전히 멈춰 있어 isPending 그대로인데, 이 값만 거짓으로 돌면 ADMIN 의 관리 화면이 골격으로 내려가(작성 중 내용 유실)
  // 새 양식·새 작업은 안내에서 골격으로 뒤집힌다. 보이는 탭에서 연결되면 곧바로 재조회해 멈춤이 풀리므로 래치도 함께 풀린다.
  // 렌더 중 setState 는 React 가 권하는 「이전 렌더 값으로 상태 맞추기」 방식이다(같은 컴포넌트 안에서만, 조건부로).
  const offlineNow = isPausedUnknown && !isOnline;
  const [offlineLatched, setOfflineLatched] = useState(false);
  if (offlineNow && !offlineLatched) setOfflineLatched(true);
  if (!isPausedUnknown && offlineLatched) setOfflineLatched(false);
  return {
    permissions,
    isLoading: enabled && query.isPending,
    isOfflinePaused: isPausedUnknown && (offlineNow || offlineLatched),
    isError: query.isError,
    // 요청이 도는 중이거나 멈춰 기다리는 중(다시 시도 버튼의 진행 표시용, WD-1238 리뷰 후속).
    // 탭 숨김 등으로 멈춘(paused) 요청도 아직 끝나지 않았으므로 함께 본다 — 누르면 취소·재시작된다.
    isFetchPending: query.fetchStatus !== 'idle',
    // isFailedUnknown = 「권한을 한 번도 받지 못한 채 조회가 실패한 적이 있음」(WD-1238). 받은 적 없는 쿼리는 다시 부르면
    // isPending 으로 돌아가 isLoading·isError 만으로는 「처음 기다림」과 「실패 뒤 다시 부르는 중」을 가를 수 없다.
    // 가드는 이 값으로 ADMIN 을 골격으로 내리지 않고, 관리 상세는 빈 권한으로 그리지 않고 실패 안내를 유지한다.
    isFailedUnknown: enabled && query.data === undefined && query.errorUpdatedAt > 0,
    refetch: query.refetch,
  };
}
