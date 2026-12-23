import { useEffect, useState } from 'react';

interface RevealState {
  /** 지금 공개한 개수 */
  visible: number;
  /** 이 상태를 만들 때의 전체 개수 — total 이 바뀌었는지 렌더 중에 알아내는 데 쓴다 */
  total: number;
}

/** 점진 공개 묶음 크기 기본값 — 파이프라인 캔버스의 첫 화면 맞추기(InitialFit)와 스마트 작업 목록이 같은 값을 쓴다 */
export const REVEAL_BATCH = 25;

/**
 * 많은 항목을 한 번에 그리지 않고 batch 개씩 나눠 공개할 개수를 돌려준다(WD-1293).
 * 목록 행 점진 공개에도 쓴다(WD-1298).
 *
 * 항목 수에 비례하는 렌더(파이프라인 스텝, 목록 행)가 한 덩어리 긴 작업이 되어 화면 진입이 멈춰 보였다. 공개를 setTimeout(0)
 * 마다 batch 씩 나누면 사이사이 브라우저가 입력·그리기를 처리할 틈이 생긴다. 목록 자체는 다루지 않고 개수만 돌려준다.
 *
 * 규칙:
 * - 처음 또는 total 이 (지금 공개 수 + batch) 를 넘게 늘면 batch 개부터 시작해 total 까지 늘린다.
 *   공개 도중이든 끝난 뒤든 total 이 그만큼 늘면 이미 보이는 항목을 도로 숨기지 않고 지금 개수에서 이어간다.
 * - 줄거나 batch 이하로 조금 늘면(편집 추가·삭제) 즉시 total 로 맞춘다 — 사용자가 한 편집이 지연되면 안 된다.
 * - paused 인 동안에는 다음 묶음을 공개하지 않고, 풀리면 이어서 공개한다 — 곧 버릴 목록을 채우느라 다음 화면이 늦지 않게(WD-1742).
 * - unmount 시 예약된 타이머를 정리한다.
 */
export function useProgressiveReveal(
  total: number,
  batch = REVEAL_BATCH,
  { paused = false }: { paused?: boolean } = {},
): { visibleCount: number; done: boolean } {
  const [state, setState] = useState<RevealState>({ visible: Math.min(total, batch), total });

  // total 이 바뀐 렌더에서 바로 공개 수를 다시 정한다(효과로 미루면 한 프레임 어긋난 목록이 그려진다)
  if (state.total !== total) {
    // 이미 보이는 항목은 공개 도중이든 끝난 뒤든 도로 숨기지 않고 지금 개수에서 이어간다(포커스·사용자가 옮긴 화면 유지).
    // 아직 batch 도 못 채웠다면(처음 불러오기) 최소 batch 개부터 보인다.
    const visible =
      total > state.visible + batch ? Math.min(total, Math.max(state.visible, batch)) : total;
    setState({ visible, total });
  }

  const visibleCount = Math.min(state.visible, total);
  const done = visibleCount >= total;

  useEffect(() => {
    if (done || paused) return;
    // 다음 묶음은 다음 매크로태스크에 공개 — 그 사이 브라우저가 그리기·입력을 처리한다
    const timer = setTimeout(() => {
      setState((prev) => ({ ...prev, visible: Math.min(prev.visible + batch, prev.total) }));
    }, 0);
    return () => clearTimeout(timer);
  }, [done, paused, visibleCount, batch]);

  return { visibleCount, done };
}
