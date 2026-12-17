/**
 * 목록 체류 중 주기 재조회 공용 정의(WD-1600·WD-1606).
 * 데이터셋·카테고리·파이프라인 등 관리 목록 훅이 함께 쓴다 — 훅 파일끼리 서로 import 하지 않도록 한 곳에 둔다.
 */

/** 관리 목록 체류 중 재조회 주기(WD-1600) — 홈 건강 폴링과 같은 60초 */
export const LIST_SYNC_INTERVAL_MS = 60_000;

/**
 * 목록 훅의 선택 옵션(WD-1600). refetchInterval 을 주면 그 주기(ms)마다 배경 재조회해
 * 다른 세션의 생성·삭제를 반영한다. 넘기지 않으면 폴링하지 않는다(홈·생성 폼 등 기존 호출 그대로).
 * 숨은 탭은 React Query 기본(refetchIntervalInBackground=false)대로 조회하지 않는다.
 */
export interface ListSyncOptions {
  refetchInterval?: number;
}
