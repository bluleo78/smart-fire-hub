import { useQuery } from '@tanstack/react-query';

import { ROLE_LIST_KEY, rolesApi } from '../../api/roles';

/**
 * 워크스페이스 역할 목록(GET /roles) 조회 훅 (WD-1350).
 * 역할 관리 목록이 직접 axios 를 불러 상태를 들고 있을 때는 조회 실패를 「없음」과 구분하지 못했다 —
 * 다른 관리 목록처럼 TanStack Query 의 isError·error·refetch 를 쓰게 해 오류 행과 「다시 시도」를 붙일 수 있게 한다.
 * 키는 프로젝트 공용 ROLE_LIST_KEY 를 쓴다 — 상세 404 뒤 목록 무효화(useInvalidateListsOnEntryNotFound, WD-646)와
 * 멤버 추가 창(AddMemberDialog)이 같은 키라, 다른 이름으로 두면 그쪽 무효화가 이 목록에 닿지 않아 낡은 행이 남는다.
 * 생성·삭제·저장 뒤 갱신은 호출처가 이 키를 invalidate 한다.
 */
export function useRoles() {
  return useQuery({
    queryKey: ROLE_LIST_KEY,
    queryFn: () => rolesApi.getRoles().then((r) => r.data),
    // 예전에는 목록을 열 때마다 서버에서 읽었다 — 다른 세션이 지운 역할이 30초 남지 않게 그 동작을 지킨다.
    // 같은 키를 쓰는 AddMemberDialog 의 observer 는 별도라 영향 없다.
    refetchOnMount: 'always',
  });
}
