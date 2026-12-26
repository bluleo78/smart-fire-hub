import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

import { isEditableTarget } from '@/lib/editable-target';

/**
 * 앱의 스크롤 컨테이너(`<main>`)에 대한 스크롤 위치 관리.
 *
 * 무엇: 새 화면으로 이동(PUSH/REPLACE)하면 맨 위로 리셋하고, 뒤로/앞으로(POP)면 이전 위치를 복원한다.
 *       본문이 숨은 동안(AI 전체 화면·네이티브, WD-1786)은 기록·복원을 멈추고, 같은 화면으로 다시 보이면 숨기 전 위치를 되살린다.
 * 왜:   실제 스크롤 컨테이너가 `window`가 아니라 `<main>`(`AppLayout`)이라
 *       브라우저의 기본 스크롤 복원이 전혀 동작하지 않는다. 그 결과 목록을 아래까지 스크롤한 뒤
 *       상세로 이동하면 `main.scrollTop`이 그대로 이월돼 **새 페이지가 중간/맨 아래부터 보였다.**
 *       (실측: 홈에서 400 → /data/datasets 도착 시 240 = maxScroll로 클램프된 최하단)
 *
 * `react-router`의 `ScrollRestoration`을 쓰지 않는 이유: 그것은 data router(`createBrowserRouter`)
 * 전용이고 window 스크롤만 다룬다. 이 앱은 `BrowserRouter` + 커스텀 스크롤 컨테이너다.
 */

/** 위치별 스크롤 오프셋 저장소. 탭 세션 동안만 유효하면 되므로 메모리에 둔다. */
const positions = new Map<string, number>();

/**
 * 복원 재시도 시간 예산.
 *
 * 뒤로가기 대상 페이지는 lazy 청크 로딩 + TanStack Query 페치가 끝나야 원래 높이가 된다.
 * 몇 프레임(≈80ms)만 시도하면 스켈레톤 높이에 클램프된 채 끝난다(실측: 120 목표에 82에서 멈춤).
 * 반대로 무한 재시도는 사용자가 직접 스크롤하는 것과 싸우므로 시간 상한을 둔다.
 */
const RESTORE_BUDGET_MS = 1200;

/** 본문을 스크롤하는 키 — 복원을 멈출 사용자 입력으로 본다. 전체 화면을 닫은 Esc·Ctrl+K 는 넣지 않는다(WD-1786) */
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ']);

/**
 * @param ref 스크롤 컨테이너
 * @param hidden 컨테이너가 숨은 상태인지(WD-1786) — 숨은 요소는 scrollTop 이 0 으로 읽히고 쓰기도 먹지 않는다
 */
export function useScrollRestoration(ref: React.RefObject<HTMLElement | null>, hidden = false) {
  const location = useLocation();
  const navigationType = useNavigationType();
  /** 마지막으로 보이는 상태에서 처리한 위치 — 같은 값이면 「새 이동」이 아니라 숨었다 다시 보인 것이다(WD-1786) */
  const shownKeyRef = useRef<string | null>(null);

  // 스크롤할 때마다 현재 위치의 오프셋을 기록해 둔다 — 뒤로가기 시 복원 재료.
  // 위치가 바뀔 때마다 리스너를 다시 건다(핸들러가 자기 location.key를 클로저로 갖게 하기 위함).
  // 리스너 하나뿐이라 재등록 비용은 무시할 수준이고, ref를 렌더 중에 쓰는 것보다 안전하다.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const key = location.key;
    // 숨은 동안의 scroll 은 0 을 읽으므로 기록하지 않는다 — 저장해 둔 위치를 덮어쓴다(WD-1786)
    const onScroll = () => {
      if (!el.hidden) positions.set(key, el.scrollTop);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [ref, location.key]);

  // 페인트 전에 적용해야 이전 위치가 한 프레임 노출되는 깜빡임이 없다.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || hidden) return;

    // 같은 위치를 다시 처리하는 것(숨었다 보임)은 이동 종류와 무관하게 저장한 위치를 되살린다(WD-1786)
    const sameLocation = shownKeyRef.current === location.key;
    shownKeyRef.current = location.key;

    if (!sameLocation && navigationType !== 'POP') {
      // 새 화면 — 항상 맨 위. 저장된 값이 있어도 무시한다(같은 URL 재방문도 새 시작으로 본다).
      el.scrollTop = 0;
      return;
    }

    const saved = positions.get(location.key) ?? 0;
    if (saved === 0) {
      el.scrollTop = 0;
      return;
    }

    // 뒤로가기 대상 페이지는 lazy 로딩·데이터 페치 때문에 아직 짧다. 콘텐츠가 자라 목표 위치에
    // 도달할 수 있을 때까지 프레임마다 다시 시도하되, 시간 예산을 넘기면 포기한다.
    // 사용자가 그 사이 직접 스크롤하면 즉시 중단한다 — 입력과 싸우지 않기 위함.
    let raf = 0;
    const deadline = performance.now() + RESTORE_BUDGET_MS;
    // 예약한 시도까지 바로 거둔다 — 사용자가 옮긴 위치를 한 번 더 덮어쓰지 않게
    const onUserScroll = () => {
      cancelAnimationFrame(raf);
      stopListening();
    };
    // 글을 쓰는 칸(AI 입력창·검색)의 띄어쓰기·화살표는 본문을 스크롤하지 않으므로 복원을 멈추지 않는다(WD-1786 리뷰 후속).
    // PageUp·PageDown 은 한 줄 입력칸이 쓰지 않아 본문이 스크롤되므로 멈춘다.
    const onKeyDown = (e: KeyboardEvent) => {
      if (!SCROLL_KEYS.has(e.key)) return;
      const pageKeyInInput = e.key.startsWith('Page') && e.target instanceof HTMLInputElement;
      if (pageKeyInInput || !isEditableTarget(e.target)) onUserScroll();
    };
    // 키보드·스크롤바(pointerdown)도 듣는다 — 돌아온 본문이 짧아져 저장 위치에 닿지 못하면 시간 예산 내내 끌어당긴다(WD-1786)
    const stopListening = () => {
      el.removeEventListener('wheel', onUserScroll);
      el.removeEventListener('touchstart', onUserScroll);
      el.removeEventListener('pointerdown', onUserScroll);
      document.removeEventListener('keydown', onKeyDown);
    };

    const attempt = () => {
      el.scrollTop = saved;
      if (el.scrollTop >= saved || performance.now() > deadline) {
        stopListening();
        return;
      }
      raf = requestAnimationFrame(attempt);
    };

    el.addEventListener('wheel', onUserScroll, { passive: true });
    el.addEventListener('touchstart', onUserScroll, { passive: true });
    el.addEventListener('pointerdown', onUserScroll);
    document.addEventListener('keydown', onKeyDown);
    attempt();

    return () => {
      cancelAnimationFrame(raf);
      stopListening();
    };
  }, [ref, location.key, navigationType, hidden]);
}

/**
 * 지금 화면이 뒤로/앞으로 이동으로 열려 저장한 위치를 되살리는 중인지 (WD-2054 리뷰 후속).
 *
 * 왜: 복원은 RESTORE_BUDGET_MS 안에 본문이 원래 높이가 돼야 된다. 응답을 기다리며 본문을 짧은 골격으로 바꾸는 화면은
 *     이 값이 참이면 감추지 않아야 위치를 잃지 않는다. 첫 진입·새로고침도 POP 이지만 저장한 위치가 없어 거짓이다.
 * 마운트 첫 렌더의 값을 쓴다 — 그 뒤에는 복원 도중의 scroll 이 저장 위치를 바꿀 수 있다.
 */
export function useWillRestoreScroll(): boolean {
  const { key } = useLocation();
  const navigationType = useNavigationType();
  return navigationType === 'POP' && (positions.get(key) ?? 0) > 0;
}

/** 테스트 전용 — 위치 저장소를 비운다(E2E 앱 이어 쓰기 WD-1431 도 다시 띄울 때 부른다). */
export function resetScrollPositionsForTest() {
  positions.clear();
}
