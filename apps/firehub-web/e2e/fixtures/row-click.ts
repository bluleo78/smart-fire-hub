import { expect, type Locator, type Page } from '@playwright/test';

/**
 * 목록 행 클릭 E2E 공용 도우미 (WD-1290)
 * 데이터·파이프라인·분석 목록 행 클릭 spec 이 같은 스파이·끌어 고르기 도우미를 쓰도록 한 곳에 둔다.
 */

/**
 * window.open 호출을 기록하는 스파이를 심는다(새 탭이 실제로 열리는지와 별개로 인자를 검증하기 위함).
 * auxclick 이 앱 핸들러까지 다 돈 횟수도 센다 — 「새 탭을 열지 않는다」 단언이 클릭 처리 전에 확인되지 않게 waitForAuxClick 이 기다린다.
 */
export async function spyWindowOpen(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __opened: unknown[][]; __auxclicks: number };
    w.__opened = [];
    w.__auxclicks = 0;
    // 캡처 단계 click 횟수 — 「이동도 새 탭도 없음」 단언 전에 click 처리가 끝났는지 조건으로 기다리게 한다(고정 대기 대신)
    (w as unknown as { __clicks: number }).__clicks = 0;
    window.addEventListener(
      'click',
      () => {
        (w as unknown as { __clicks: number }).__clicks += 1;
      },
      true,
    );
    // 캡처 단계에서 센다 — 칸이 stopPropagation 으로 막아도 빠지지 않는다. 앱 핸들러는 같은 이벤트 처리 안에서 동기로 돌므로,
    // 나중 page.evaluate 가 이 카운터를 읽었을 때는 그 auxclick 의 행 처리(window.open 여부)가 이미 끝나 있다.
    window.addEventListener(
      'auxclick',
      () => {
        w.__auxclicks += 1;
      },
      true,
    );
    const orig = window.open.bind(window);
    window.open = (...args: Parameters<typeof window.open>) => {
      w.__opened.push(args);
      // 팝업 이벤트는 실제로 일으키되 앱을 불러오지 않도록 about:blank 로 연다(모킹 없는 탭의 401 이 교차 탭 로그아웃을 일으키는 경합 방지).
      return orig('about:blank', args[1], args[2]);
    };
  });
}

/** 스파이가 기록한 window.open 호출 인자 목록을 읽는다(호출이 없으면 빈 배열). spyWindowOpen 을 먼저 심어야 한다. */
export async function readOpened(page: Page) {
  return page.evaluate(() => (window as unknown as { __opened: unknown[][] }).__opened);
}

/** auxclick 이 count 번 앱 핸들러까지 처리될 때까지 기다린다(가운데 클릭 뒤 「열리지 않음」 단언 전에 쓴다). */
export async function waitForAuxClick(page: Page, count = 1) {
  await expect
    .poll(
      () => page.evaluate(() => (window as unknown as { __auxclicks?: number }).__auxclicks ?? -1),
      { message: 'auxclick 횟수(-1 이면 spyWindowOpen 을 먼저 심지 않은 것)' },
    )
    .toBe(count);
}

/** click 이 count 번 처리될 때까지 기다린다(드래그·Shift 클릭 뒤 「이동 없음」 단언 전에 쓴다). spyWindowOpen 을 먼저 심어야 한다. */
export async function waitForClick(page: Page, count = 1) {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __clicks?: number }).__clicks ?? -1), {
      message: 'click 횟수(-1 이면 spyWindowOpen 을 먼저 심지 않은 것)',
    })
    .toBe(count);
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
