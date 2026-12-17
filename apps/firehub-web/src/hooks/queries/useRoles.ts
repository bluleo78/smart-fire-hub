import { useQuery } from '@tanstack/react-query';

import { ROLE_LIST_KEY, rolesApi } from '../../api/roles';
import { hasVisibleRows } from '../useListRetryFocus';

/** 역할 관리 목록이 다른 세션의 생성·삭제를 반영하는 재조회 주기(WD-1611) — 다른 목록 화면과 같은 60초. */
export const ROLE_LIST_POLL_MS = 60_000;

/**
 * 워크스페이스 역할 목록(GET /roles) 조회 훅 (WD-1350).
 * 역할 관리 목록이 직접 axios 를 불러 상태를 들고 있을 때는 조회 실패를 「없음」과 구분하지 못했다 —
 * 다른 관리 목록처럼 TanStack Query 의 isError·error·refetch 를 쓰게 해 오류 행과 「다시 시도」를 붙일 수 있게 한다.
 * 키는 프로젝트 공용 ROLE_LIST_KEY 를 쓴다 — 상세 404 뒤 목록 무효화(useInvalidateListsOnEntryNotFound, WD-646)와
 * 멤버 추가 창(AddMemberDialog)이 같은 키라, 다른 이름으로 두면 그쪽 무효화가 이 목록에 닿지 않아 낡은 행이 남는다.
 * 생성·삭제·저장 뒤 갱신은 호출처가 이 키를 invalidate 한다.
 *
 * 선택 옵션(WD-1611) — 역할 관리 목록을 오래 열어 둔 화면이 다른 세션의 생성·삭제를 반영하게 한다.
 * - refetchInterval(ms): 그 주기로 목록을 다시 불러온다. 주지 않으면 폴링하지 않아 다른 호출처는 그대로다.
 * - pauseOnError: true 면 보여 줄 행 없이 실패한 동안(오류 행·「다시 시도」) 주기 재조회를 멈춘다 — 같은 실패를
 *   주기마다 되풀이해 오류 행·초점이 흔들리지 않게 하려는 것. 성공하면(수동 재시도 포함) 다시 주기를 따른다.
 *   받아 둔 행이 보이는 채 배경 재조회가 한 번 실패한 경우(낡은 목록 배너)에는 멈추지 않는다 — 배포 중 502·잠깐의
 *   끊김 한 번으로 남은 체류 내내 동기화가 꺼지지 않고 다음 주기에 스스로 회복하게(WD-1611 리뷰).
 * 옵션은 조회 결과를 바꾸지 않으므로 쿼리 키에 넣지 않는다(ROLE_LIST_KEY 무효화가 계속 걸려야 한다).
 */
export function useRoles(options?: { refetchInterval?: number; pauseOnError?: boolean }) {
  return useQuery({
    queryKey: ROLE_LIST_KEY,
    queryFn: () => rolesApi.getRoles().then((r) => r.data),
    // 예전에는 목록을 열 때마다 서버에서 읽었다 — 다른 세션이 지운 역할이 30초 남지 않게 그 동작을 지킨다.
    // 같은 키를 쓰는 AddMemberDialog 의 observer 는 별도라 영향 없다.
    refetchOnMount: 'always',
    // 「보이는 행이 있는가」는 목록 오류 행 판단과 같은 hasVisibleRows 로 본다 — 주기 멈춤과 오류 행 표시가 어긋나지 않게
    refetchInterval: (query) =>
      options?.pauseOnError && query.state.status === 'error' && !hasVisibleRows(query.state.data)
        ? false
        : options?.refetchInterval,
  });
}
