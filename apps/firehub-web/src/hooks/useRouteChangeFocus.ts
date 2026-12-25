import { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

import { focusMainContent, isFocusLost, isKeyRepeat } from '../lib/focus-lost';

/** 화면 이동 뒤 새 화면 제목(h1)을 기다리는 최대 시간(ms) — 지연 로딩·데이터 로딩 뒤에 그려지는 제목까지 잡는다 */
export const ROUTE_FOCUS_DEADLINE_MS = 2000;

/** 사용자 입력 — 이 입력이 오면 루프를 끝내고(사용자 행동과 다투지 않기), 첫 진입 리다이렉트 판정에도 쓴다 */
const USER_INPUT_EVENTS = ['pointerdown', 'keydown'] as const;

/**
 * h1 에 포커스를 주고(붙었으면 true), 임시로 붙인 속성은 포커스가 떠날 때 뗀다.
 * 왜: tabindex=-1 이 남으면 제목 글자를 마우스로 누를 때마다 제목이 포커스를 가져가 입력칸 blur(검증·자동 저장)가 일어난다.
 *     원래 tabindex 가 있던 제목(ResourceLoadError 등)은 건드리지 않는다.
 */
function focusHeading(h1: HTMLElement): boolean {
  const addedTabIndex = !h1.hasAttribute('tabindex');
  if (addedTabIndex) h1.setAttribute('tabindex', '-1');
  // 윤곽선 제거는 index.css 의 [data-route-focus] 규칙이 맡는다
  h1.setAttribute('data-route-focus', '');
  h1.addEventListener(
    'blur',
    () => {
      h1.removeAttribute('data-route-focus');
      if (addedTabIndex) h1.removeAttribute('tabindex');
    },
    { once: true },
  );
  h1.focus({ preventScroll: true });
  return document.activeElement === h1;
}

/**
 * 경로(pathname)가 바뀌면 포커스를 새 화면의 제목(h1)으로 옮긴다 (WD-1542, WCAG 2.4.3 포커스 순서).
 *
 * 왜: 링크·버튼으로 화면을 옮기면 누른 요소가 사라져 포커스가 body 로 떨어진다. 키보드·스크린리더 사용자는
 *     새 화면이 열렸는지 알 수 없고 Tab 이 문서 맨 앞부터 다시 시작된다.
 * 어떻게: 이동 직후부터 기한(ROUTE_FOCUS_DEADLINE_MS)까지 매 프레임 본문(main) 안의 h1 을 찾아 옮긴다.
 *     제목이 늦게 그려지거나 로딩 제목이 다른 요소로 교체돼도 따라가고, 기한까지 h1 이 없으면 main 으로 돌려 둔다.
 *     useLocation 은 라우터의 이동(전환) 렌더와 함께 바뀌므로 이 effect 가 돌 때 본문은 이미 새 화면이다.
 * 빼앗지 않기: 포커스가 이미 잃음(body·main)이 아니면 새 화면이 자동 포커스를 줬거나 사용자가 옮긴 것이라 멈춘다.
 *     이동 뒤 사용자가 누르거나 키를 치면(어디서든) 루프를 끝낸다 — 빈 곳을 눌러 포커스가 body 로 가도 되끌지 않는다.
 * preventScroll: 스크롤 위치는 useScrollRestoration 이 맡으므로 포커스 이동이 스크롤을 흔들지 않게 한다.
 * 첫 마운트·쿼리/해시만 바뀐 경우는 pathname 이 같아 건너뛴다(StrictMode 재실행 포함).
 * 첫 진입 리다이렉트: 마운트 뒤 사용자 입력이 한 번도 없는데 일어난 replace 이동(<Navigate replace>·없는 id 의 목록 되돌림 등)은
 *     사용자가 화면을 옮긴 게 아니라 첫 진입의 일부라 건너뛴다. 새로고침 뒤에도 같다(location.key 는 history.state 에서 되살아나 쓸 수 없다).
 *
 * 숨은 본문(AI 전체 화면·네이티브, WD-1786)에서 일어난 이동은 건너뛴다 — 보이지 않는 제목으로 초점을 옮기면 AI 입력창에서 빼앗게 된다.
 * 다시 보일 때 뒤늦게 옮기지도 않는다.
 *
 * @param mainRef 앱 셸 본문(main) 참조
 */
export function useRouteChangeFocus(mainRef: React.RefObject<HTMLElement | null>): void {
  const { pathname } = useLocation();
  const navType = useNavigationType();
  const prevPathRef = useRef(pathname);
  /**
   * 마지막 사용자 입력 시각(performance.now, 없으면 0) — 리스너 하나로 두 가지를 판정한다.
   *  - 0 이면 마운트 뒤 입력이 없었다: 첫 진입 리다이렉트와 사용자가 일으킨 replace 이동(새로 만들기 저장 뒤 상세 등)을 가른다.
   *  - 이동 시작 뒤의 입력이면 사용자가 무언가를 하고 있다: 루프를 끝내 사용자 행동과 다투지 않는다.
   * 누르고 있는 키의 반복은 세지 않는다 — 이동 전에 시작된 입력의 연장이라, 새 입력으로 세면
   * 「복제」를 Enter 로 누른 채일 때 루프가 끝나 초점이 body 에 남는다(WD-2018).
   */
  const lastInputAtRef = useRef(0);

  // 입력 시각을 늘 기록한다(캡처 단계 — 전파를 막는 요소가 있어도 놓치지 않게)
  useEffect(() => {
    const mark = (e: Event) => {
      if (!isKeyRepeat(e)) lastInputAtRef.current = performance.now();
    };
    for (const type of USER_INPUT_EVENTS) document.addEventListener(type, mark, { capture: true, passive: true });
    return () => {
      for (const type of USER_INPUT_EVENTS) document.removeEventListener(type, mark, { capture: true });
    };
  }, []);

  useEffect(() => {
    // 쿼리만 바뀌어 navType 만 바뀐 재실행도 여기서 걸러진다
    if (prevPathRef.current === pathname) return;
    prevPathRef.current = pathname;
    if (navType === 'REPLACE' && lastInputAtRef.current === 0) return;
    const main = mainRef.current;
    // 숨은 본문이면 그만둔다 — 경로는 위에서 이미 갱신했으므로 다시 보여도 뒤늦게 옮기지 않는다(WD-1786)
    if (!main || main.hidden) return;

    const startedAt = performance.now();
    const deadline = startedAt + ROUTE_FOCUS_DEADLINE_MS;
    /** 우리가 옮겨 둔 h1 — 아직 포커스가 거기 있으면 계속 둔다(사라지면 새 h1 을 다시 찾는다) */
    let moved: HTMLElement | null = null;
    let raf = 0;

    const attempt = () => {
      // 이동 뒤 사용자가 누르거나 키를 쳤다 — 끝낸다
      if (lastInputAtRef.current > startedAt) return;
      const active = document.activeElement;
      const holdingOurs = moved !== null && active === moved;
      // 잃음이 아니면 다른 누가 가져간 것 — 빼앗지 않고 끝낸다
      if (!holdingOurs && !isFocusLost(active)) return;
      if (!holdingOurs) {
        const h1 = main.querySelector<HTMLElement>('h1');
        if (h1) moved = focusHeading(h1) ? h1 : null;
      }
      if (performance.now() < deadline) {
        raf = requestAnimationFrame(attempt);
        return;
      }
      // 기한까지 h1 이 없었다 — 최소한 본문으로 돌려 Tab 이 본문부터 이어지게 한다
      if (isFocusLost()) focusMainContent(main, { preventScroll: true });
    };
    raf = requestAnimationFrame(attempt);
    // 다음 이동·언마운트 때 앞 루프를 취소한다
    return () => cancelAnimationFrame(raf);
  }, [pathname, navType, mainRef]);
}
