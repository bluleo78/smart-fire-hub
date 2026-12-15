import type { Page } from '@playwright/test';

/**
 * 화면이 rAF 프레임을 `frames` 번 그릴 때까지 기다린다 — 「그 사이 아무 일도 일어나지 않음」 을 보기 위한 창이다.
 * 고정 시간 대기 대신 프레임 수로 재서 느린 기기에서도 같은 만큼의 렌더를 지켜본다.
 * @param page - 대상 페이지
 * @param frames - 기다릴 프레임 수
 */
export async function waitFrames(page: Page, frames: number): Promise<void> {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        let left = n;
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    frames,
  );
}

/**
 * 브라우저 두 프레임(requestAnimationFrame 두 번)이 지나길 기다린다
 * 고정 시간 대기 대신, 렌더 직후 한 프레임 뒤에 도는 복원 코드·퇴장 애니메이션 뒤 포커스 복귀까지 덮을 때 쓴다.
 * @param page - 대상 페이지
 */
export async function waitTwoFrames(page: Page): Promise<void> {
  await waitFrames(page, 2);
}

/**
 * 대시보드 격자 카드(.react-grid-item)의 배치·폭 전환이 끝나 자리가 멈추기를 기다린다 (WD-1396)
 * 대시보드는 처음에 폭 1280 으로 배치한 뒤 실제 폭을 재는데, 위젯 카드에 width 200ms CSS 전환이 걸려 있어 카드가 그동안 줄어든다.
 * 프레임마다 차트가 다시 그려지며 내부 요소를 통째로 갈아 끼우므로, 그 사이에 위치를 읽으면 떨어져 나간 요소라
 * boundingBox 가 null 이 되거나 움직이는 값을 읽는다. 위치·크기를 읽기 전에 부르면 그 경합을 피한다.
 * 「돌고 있는 전환 없음」만 보면 폭을 재기 전(전환이 아직 시작되지 않은 때)에도 참이라 너무 일찍 끝난다(WD-1396 리뷰 후속).
 * 카드가 처음부터 컨테이너 안에 들어가는 화면에서는 「컨테이너 안」도 측정 전부터 참이라, 측정했다는 표시(data-grid-measured)를 함께 본다.
 * 그래서 네 조건이 함께 stableFrames 프레임 내리 이어질 때 끝낸다 —
 *  ⓪ 격자가 실제 폭을 쟀다 ① 돌고 있는 애니메이션이 없다 ② 모든 카드가 격자 컨테이너 안에 들어온다 ③ 카드 위치·크기가 직전 프레임과 같다.
 * 카드가 하나도 없는 화면(좁은 폭 등)에서는 끝나지 않으므로 격자를 그리는 화면에서만 쓴다.
 * @param page - 대상 페이지
 * 프레임 사이 상태(직전 자리·이어진 프레임 수)는 window 에 두고 waitForFunction 으로 매 프레임 확인해, 제한 시간이 지나면 이유를 붙여 실패한다.
 * @param stableFrames - 조건이 내리 이어져야 하는 프레임 수
 * @param timeout - 제한 시간(ms)
 */
export async function waitForGridSettled(page: Page, stableFrames = 5, timeout = 15_000): Promise<void> {
  // 앞선 호출이 남긴 상태를 지운다 — 이어진 프레임 수를 0 부터 센다
  await page.evaluate(() => {
    delete (window as unknown as { __gridSettle?: unknown }).__gridSettle;
  });
  try {
    await page.waitForFunction(
      (needed) => {
        const w = window as unknown as { __gridSettle?: { last: string; stable: number } };
        const st = (w.__gridSettle ??= { last: '', stable: 0 });
        const items = [...document.querySelectorAll<HTMLElement>('.react-grid-item')];
        const layout = document.querySelector('.react-grid-layout');
        const right = layout ? layout.getBoundingClientRect().right : 0;
        const rects = items.map((el) => el.getBoundingClientRect());
        const sig = rects.map((r) => `${r.x},${r.y},${r.width},${r.height}`).join('|');
        const settled =
          document.querySelector('[data-grid-measured]') !== null &&
          items.length > 0 &&
          items.every((el) => el.getAnimations().length === 0) &&
          rects.every((r) => r.right <= right + 1) &&
          sig === st.last;
        st.stable = settled ? st.stable + 1 : 0;
        st.last = sig;
        return st.stable >= needed;
      },
      stableFrames,
      { polling: 'raf', timeout },
    );
  } catch (e) {
    throw new Error(`대시보드 격자 자리가 ${timeout}ms 안에 멈추지 않았다(측정 표시·전환 종료·컨테이너 안·${stableFrames}프레임 고정)`, {
      cause: e,
    });
  }
}
