import type { DatasetColumnResponse } from '../types/dataset';

/**
 * 필드 목록을 ids 순서로 다시 늘어놓고 columnOrder 도 새 자리로 맞춘다 (WD-1789) — 검색 탭처럼 columnOrder 로 정렬하는 화면이 있다.
 * ids 에 없는 필드(그사이 추가된 것)는 지금 순서대로 뒤에 남겨, 화면에서 사라지지 않게 한다.
 */
export function applyColumnOrder(columns: DatasetColumnResponse[], ids: number[]): DatasetColumnResponse[] {
  const rank = new Map(ids.map((id, index) => [id, index]));
  return [...columns]
    .sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length))
    .map((column, index) => ({ ...column, columnOrder: index }));
}
