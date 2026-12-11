import type { Locator, Page } from '@playwright/test';

/**
 * 목록 행 클릭 E2E 공용 도우미 (WD-1290)
 * 데이터·파이프라인·분석 목록 행 클릭 spec 이 같은 스파이·끌어 고르기 도우미를 쓰도록 한 곳에 둔다.
 */

/** window.open 호출을 기록하는 스파이를 심는다(새 탭이 실제로 열리는지와 별개로 인자를 검증하기 위함). */
export async function spyWindowOpen(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __opened: unknown[][] };
    w.__opened = [];
    const orig = window.open.bind(window);
    window.open = (...args: Parameters<typeof window.open>) => {
      w.__opened.push(args);
      // 팝업 이벤트는 실제로 일으키되 앱을 불러오지 않도록 about:blank 로 연다(모킹 없는 탭의 401 이 교차 탭 로그아웃을 일으키는 경합 방지).
      return orig('about:blank', args[1], args[2]);
    };
  });
}

export async function readOpened(page: Page) {
  return page.evaluate(() => (window as unknown as { __opened: unknown[][] }).__opened);
}

/** 같은 칸 안에서 왼쪽 끝 → 오른쪽 끝으로 끌어 글자를 고른다. */
export async function dragSelect(page: Page, cell: Locator) {
  const box = await cell.boundingBox();
  if (!box) throw new Error('칸 위치를 알 수 없다');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 4, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4, y, { steps: 5 });
  await page.mouse.up();
}

/** 칸 글자를 Range 로 골라 둔다(Shift 클릭 시험용). */
export async function selectCellText(cell: Locator) {
  await cell.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    const s = window.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
  });
}
