import { useState } from 'react';

/**
 * 「통계 없이 펼쳐 기다리던 필드」의 통계가 도착했음을 알리는 문구를 만든다 (WD-1852).
 * 왜: 불러오는 중 안내 행이 통계 패널로 바뀌어도 스크린 리더는 아무것도 읽지 않는다.
 * 기다린 적이 있는 필드만 알린다 — 통계가 이미 있던 필드를 펼치는 것은 도착이 아니다.
 * 끝남 안내 공용 훅(useTerminalAnnounceWith)을 쓰지 않는 까닭: 그 훅은 한 번 만든 문구를 그대로 들고 있어,
 * 펼친 채 필드 이름이 바뀌거나 통계가 사라지면 옛 문구가 남는다. 여기서는 지금 필드·통계에서 늘 다시 만든다.
 * @param column 지금 펼친 필드(없으면 undefined)
 * @param hasStats 그 필드의 통계가 있는지
 * @returns 도착 문구. 알릴 것이 없으면 빈 문자열
 */
export function useStatsArrivalMessage(
  column: { id: number; columnName: string } | undefined,
  hasStats: boolean,
): string {
  const [waitedId, setWaitedId] = useState<number | null>(null);
  // 통계 없이 펼쳐져 있으면 그 필드를 기억하고, 펼친 필드가 바뀌거나 접히면 잊는다.
  // effect 가 아니라 렌더 중에 맞춘다(useColumnManager 의 expandedColumnId 와 같은 방식) — 접었다 다시 펼칠 때 옛 문구가 한 번 비치지 않는다.
  const next = column && (!hasStats || waitedId === column.id) ? column.id : null;
  if (next !== waitedId) setWaitedId(next);
  return column && hasStats && next !== null ? `${column.columnName} 통계를 불러왔습니다.` : '';
}
