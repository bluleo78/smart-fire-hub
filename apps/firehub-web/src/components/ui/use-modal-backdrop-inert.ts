import { useLayoutEffect } from 'react';

/**
 * 모달(Dialog·AlertDialog)이 열린 동안 앱 본문(#root 의 직계 자식)을 inert 로 만든다 (WD-1387).
 *
 * 왜: Radix 는 모달을 열면 aria-hidden 패키지(hideOthers)로 배경을 접근성 트리에서 숨기지만,
 * 이 패키지는 `[aria-live]` 라이브 리전이 있는 가지는 낭독이 끊기지 않게 숨기지 않고 안으로 들어간다.
 * 그래서 `main` 안에 InlineBanner(role=status + aria-live) 같은 라이브 리전이 하나라도 있으면
 * `main` 전체가 접근성 트리에 남아 스크린리더가 모달 위에서 배경을 먼저 읽는다.
 * inert 는 라이브 리전과 무관하게 서브트리 전체를 접근성 트리·포커스·클릭에서 뺀다.
 *
 * 토스트(Sonner 의 aria-live 섹션)는 모달 위에서도 낭독돼야 하므로 라이브 리전인 직계 자식은 건드리지 않는다.
 * 모달이 겹쳐 열릴 수 있어 요소별 참조 수를 세고, 이 훅이 직접 inert 를 건 요소만 마지막 모달이 닫힐 때 푼다
 * (다른 곳에서 이미 건 inert 는 그대로 둔다).
 */
// 요소별 보유 상태 — n: 이 훅을 쓰는 열린 모달 수, prevHidden: 처음 걸기 전 aria-hidden 값(null 이면 없었다).
// ownsInert: 이 훅이 inert 를 실제로 걸었는가(WD-1561 — inert 는 다음 페인트 뒤에 걸리므로 그 전엔 false).
const holds = new Map<Element, { n: number; prevHidden: string | null; ownsInert: boolean }>();

/** 아직 돌지 않은 inert 예약의 취소 함수들 — reset 이 한꺼번에 취소한다(WD-1561). */
const pendingCancels = new Set<() => void>();

/**
 * 콜백을 "다음 페인트 뒤"에 돌리고 취소 함수를 돌려준다 (WD-1561).
 * requestAnimationFrame(다음 페인트 직전) 안에서 setTimeout 0 을 걸면 그 페인트가 끝난 뒤에 돈다.
 * rAF 가 없는 환경에서는 setTimeout 만 쓴다.
 * 숨은 탭에서는 브라우저가 rAF 를 멈추므로(타이머로 뜬 모달이 배경 탭에서 열리는 경우) FALLBACK_MS 타이머와 겨뤄
 * 먼저 오는 쪽이 한 번만 돌린다 — 그렇지 않으면 탭으로 돌아올 때까지 inert 가 걸리지 않는다(자체 리뷰).
 */
const FALLBACK_MS = 100;
function afterNextPaint(cb: () => void): () => void {
  let raf: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const cancel = () => {
    pendingCancels.delete(cancel);
    if (raf !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
    clearTimeout(timer);
    clearTimeout(fallback);
  };
  // rAF 경로와 대체 타이머 중 먼저 온 쪽만 돌린다
  const fire = () => {
    if (done) return;
    done = true;
    cancel();
    cb();
  };
  const fallback = setTimeout(fire, FALLBACK_MS);
  pendingCancels.add(cancel);
  if (typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(() => (timer = setTimeout(fire, 0)));
  else timer = setTimeout(fire, 0);
  return cancel;
}

/**
 * 마지막 모달이 닫힐 때 inert 를 풀고 aria-hidden 을 정리한다.
 * 처음 값이 "false" 였으면 그것만 되돌리고, 없었거나 "true" 였으면 지운다 — "true" 는 퇴장 중인 다른 Radix 레이어(DropdownMenu 등)가
 * 남긴 것일 수 있어 그 레이어의 정리가 먼저 지운 뒤에 우리가 되살리면 본문이 영영 숨겨진다(리뷰 지적).
 */
function release(el: Element, prevHidden: string | null, ownsInert: boolean): void {
  // 풀기는 동기 — 닫는 렌더와 같은 구간에서 풀려야 한다. inert 를 아직 못 걸었거나 남이 건 것이면 건드리지 않는다.
  if (ownsInert) el.removeAttribute('inert');
  if (prevHidden === 'false') el.setAttribute('aria-hidden', 'false');
  else el.removeAttribute('aria-hidden');
}

/** 이 훅이 건 inert 를 모두 되돌린다 — E2E 앱 이어 쓰기(resetAppStateForE2E)와 시험 정리용. */
export function resetModalBackdropInertForTest(): void {
  // 예약된 inert 가 reset 뒤에 걸리지 않게 먼저 취소한다(WD-1561).
  for (const cancel of Array.from(pendingCancels)) cancel();
  for (const [el, h] of holds) release(el, h.prevHidden, h.ownsInert);
  holds.clear();
}

function useModalBackdropInert(): void {
  // useLayoutEffect: 해제가 커밋과 같은 동기 구간에서 일어나야 한다 — 모달을 닫는 같은 렌더에서 본문 라이브 영역의 상태 문구가
  // 갱신될 때 아직 aria-hidden 인 조상 아래에 쓰여 보조기기가 놓치지 않게 한다(passive effect 는 페인트 뒤에 돈다).
  useLayoutEffect(() => {
    const root = document.getElementById('root');
    if (!root) return;
    const targets = Array.from(root.children).filter(
      (el) => !el.hasAttribute('aria-live') && !el.hasAttribute('data-sonner-toaster'),
    );
    const mine: Element[] = [];
    for (const el of targets) {
      const held = holds.get(el);
      if (held) {
        held.n += 1;
      } else {
        // 처음 거는 쪽이 inert 의 주인 — 이미 다른 곳에서 inert 를 건 요소는 건드리지도 세지도 않는다.
        // aria-hidden 은 판정에 쓰지 않는다: 퇴장 중인 다른 Radix 레이어가 남긴 aria-hidden="true"(또는 "false")가 있어도
        // 그 레이어가 풀린 뒤 배경이 다시 노출되지 않게 inert 를 건다. 걸기 전 값은 기억해 풀 때 되돌린다.
        if (el.hasAttribute('inert')) continue;
        const prevHidden = el.getAttribute('aria-hidden');
        // Playwright ariaSnapshot·일부 보조기기는 inert 만으로는 접근성 트리에서 빼지 않으므로 aria-hidden 도 함께 건다(포커스는 inert 가 막는다).
        el.setAttribute('aria-hidden', 'true');
        holds.set(el, { n: 1, prevHidden, ownsInert: false });
      }
      mine.push(el);
    }
    // WD-1561: inert 는 Blink 에서 계산 스타일이라 클릭 프레임에 걸면 본문 전체 재계산(~180ms@4x)이 첫 페인트 앞에 끼어든다.
    // aria-hidden·참조 수는 위처럼 동기로 걸어 접근성 트리에서는 바로 숨기고, inert 만 다음 페인트 뒤로 미룬다.
    // 포커스는 Radix FocusScope 가 이미 가두므로 한 프레임 늦어도 새지 않는다.
    // 미룬 사이 다른 곳이 먼저 inert 를 걸었으면(ownsInert=false 로 둔다) 그 요소는 건드리지도 풀지도 않는다.
    const cancel = afterNextPaint(() => {
      for (const el of mine) {
        const held = holds.get(el);
        if (!held || held.ownsInert) continue; // 이미 풀렸거나 다른 모달 예약이 먼저 걸었다
        if (el.hasAttribute('inert')) continue;
        el.setAttribute('inert', '');
        held.ownsInert = true;
      }
    });
    return () => {
      cancel(); // 걸리기 전에 닫히면 예약을 취소해 inert 가 뒤늦게 남지 않게 한다(WD-1561)
      for (const el of mine) {
        const held = holds.get(el);
        if (!held) continue; // reset 이 먼저 비운 경우
        held.n -= 1;
        if (held.n === 0) {
          holds.delete(el);
          release(el, held.prevHidden, held.ownsInert);
        }
      }
    };
  }, []);
}

/**
 * 훅을 Portal 안쪽에서 돌리기 위한 렌더 없는 컴포넌트.
 * DialogContent 래퍼는 닫힌 동안에도 마운트돼 있으므로(Radix Portal 만 열릴 때 자식을 마운트한다) 훅을 래퍼에서 부르면 안 된다.
 */
export function ModalBackdropInert(): null {
  useModalBackdropInert();
  return null;
}
