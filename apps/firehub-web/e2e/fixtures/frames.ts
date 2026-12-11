import type { Page } from '@playwright/test';

/**
 * 브라우저 두 프레임(requestAnimationFrame 두 번)이 지나길 기다린다
 * 고정 시간 대기 대신, 렌더 직후 한 프레임 뒤에 도는 복원 코드·퇴장 애니메이션 뒤 포커스 복귀까지 덮을 때 쓴다.
 * @param page - 대상 페이지
 */
export async function waitTwoFrames(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

/**
 * 대시보드 격자 카드(.react-grid-item)의 폭 전환(CSS transition)이 모두 끝나기를 기다린다 (WD-1396)
 * 대시보드는 처음에 폭 1280 으로 배치한 뒤 실제 폭을 재는데, 위젯 카드에 width 200ms CSS 전환이 걸려 있어 카드가 그동안 줄어든다.
 * 프레임마다 차트가 다시 그려지며 내부 요소를 통째로 갈아 끼우므로, 그 사이에 위치를 읽으면 떨어져 나간 요소라
 * boundingBox 가 null 이 되거나 움직이는 값을 읽는다. 위치·크기를 읽기 전에 부르면 그 경합을 피한다.
 * 카드가 하나도 없는 화면(좁은 폭 등)에서는 끝나지 않으므로 격자를 그리는 화면에서만 쓴다.
 * @param page - 대상 페이지
 */
export async function waitForGridSettled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const items = document.querySelectorAll('.react-grid-item');
    return items.length > 0 && [...items].every((el) => el.getAnimations().length === 0);
  });
}
