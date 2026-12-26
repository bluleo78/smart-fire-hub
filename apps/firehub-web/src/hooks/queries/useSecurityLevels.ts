import { useQuery } from '@tanstack/react-query';

import { securityLevelsApi } from '../../api/security-levels';

/** 등급 목록 조회의 키·함수 — 훅과, 저장 흐름에서 캐시를 거치지 않고 다시 읽는 곳(WD-2111)이 함께 쓴다. */
export const securityLevelsQuery = {
  queryKey: ['security-levels'],
  queryFn: () => securityLevelsApi.list().then((r) => r.data),
};

/** 등급 목록(rank 오름차순) — 배지·선택 UI 공용. 등급은 자주 바뀌지 않아 1분 캐시. */
export function useSecurityLevels() {
  return useQuery({ ...securityLevelsQuery, staleTime: 60_000 });
}

/** 등급별 사용량(개수만) — security:settings 보유자만 호출(enabled). */
export function useSecurityLevelUsage(enabled: boolean) {
  return useQuery({
    queryKey: ['security-levels', 'usage'],
    queryFn: () => securityLevelsApi.usage().then((r) => r.data),
    enabled,
  });
}

/** 본인 열람 자격 — 등급 변경 다이얼로그가 상위 등급을 비활성화하는 데 쓴다. */
export function useMyClearance() {
  return useQuery({
    queryKey: ['security-levels', 'my-clearance'],
    queryFn: () => securityLevelsApi.myClearance().then((r) => r.data),
  });
}

/** 데이터셋 접근 허용 목록. */
export function useAccessGrants(datasetId: number, enabled = true) {
  return useQuery({
    queryKey: ['datasets', datasetId, 'access-grants'],
    queryFn: () => securityLevelsApi.listGrants(datasetId).then((r) => r.data),
    enabled: enabled && !!datasetId,
  });
}

/** 역할 열람 자격 조회의 키·함수 — 훅과 저장 흐름(WD-2111)이 함께 쓴다. */
export const roleClearanceQuery = (roleId: number) => ({
  queryKey: ['roles', roleId, 'clearance'],
  queryFn: () => securityLevelsApi.getRoleClearance(roleId).then((r) => r.data),
});

/**
 * 역할의 열람 자격(등급)과 이 역할 사용자 수.
 * options: 역할 삭제 확인 창(WD-123)처럼 열 때만·늘 새로 물어야 하는 곳이 enabled·staleTime 을 넘긴다.
 */
export function useRoleClearance(roleId: number, options?: { enabled?: boolean; staleTime?: number }) {
  return useQuery({
    ...roleClearanceQuery(roleId),
    enabled: !!roleId && (options?.enabled ?? true),
    // 넘겼을 때만 덮는다 — staleTime: undefined 를 그대로 두면 전역 기본(30초)이 아니라 0 으로 바뀐다.
    ...(options?.staleTime !== undefined && { staleTime: options.staleTime }),
  });
}
