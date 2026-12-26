/**
 * 목록의 「더 보기」 건수와 표 안 스크롤 위치 저장소 (WD-2060).
 *
 * 무엇: 기록 칸별 키(`location.key` + 목록 이름)에 불러온 건수·스크롤 위치를 둔다.
 * 왜: 상세를 보고 「뒤로」 오면 목록이 새로 마운트돼 20건 맨 위로 돌아갔다. 앱의 `useScrollRestoration` 과
 *     같은 규칙으로 탭 세션 동안만 메모리에 두고, URL 에는 건수를 넣지 않는다.
 */
export interface ListPosition {
  /** 화면에 행이 보인 건수 — 스크롤 위치와 짝이 맞는다 */
  limit?: number;
  /** 조회에 성공한 건수 — 낡은 캐시로 보이기만 한 limit 의 재조회가 돌아온 뒤 실패하면 되돌릴 곳. 없으면 limit 과 같다 */
  successLimit?: number;
  scrollTop?: number;
}

const positions = new Map<string, ListPosition>();

/** 저장해 둔 자리 — 없으면 undefined */
export function readListPosition(key: string): ListPosition | undefined {
  return positions.get(key);
}

/** 있는 값에 합쳐 저장한다 — 건수와 스크롤은 서로 다른 훅이 따로 저장한다 */
export function saveListPosition(key: string, patch: ListPosition): void {
  positions.set(key, { ...positions.get(key), ...patch });
}

/** 테스트 전용 — 저장소를 비운다(E2E 앱 이어 쓰기 WD-1431 도 다시 띄울 때 부른다). */
export function resetListPositionsForTest(): void {
  positions.clear();
}
