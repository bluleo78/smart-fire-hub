// 사이드바 접기·펼치기 전환 동안 본문이 다시 배치되지 않는지(WD-1555).
// 왜: aside 가 lg:static 이면 폭 전환(200ms) 매 프레임 본문이 재배치돼 저사양에서 긴 프레임이 생겼다.
// 그래서 aside 는 fixed 로 두고 자리 칸 폭을 전환 끝에 한 번만 맞춘다 — 본문 left 는 전환 동안 그대로여야 한다.
// 판정 태그 @layout — 실제 레이아웃 기하(getBoundingClientRect)를 프레임마다 재므로 happy-dom 으로 잴 수 없다.
import type { Page } from '@playwright/test';

import { MAIN_CONTENT_ID } from '../../../src/lib/focus-lost';
import { expect, test } from '../../fixtures/auth.fixture';

/** 접기·펼치기 한 번의 프레임별 기하 샘플 */
interface Sample {
  mainLeft: number;
  mainWidth: number;
  asideWidth: number;
}

/** 접힌 상태로 시작하도록 localStorage 를 미리 심는다 */
async function startCollapsed(page: Page) {
  await page.addInitScript(() => localStorage.setItem('sidebar-collapsed', 'true'));
}

/**
 * 버튼을 누르고 450ms 동안 매 rAF 마다 본문·사이드바 기하를 모은다.
 * 왜 evaluate 안에서 하나: Playwright 왕복이 끼면 200ms 전환의 중간 프레임을 놓친다.
 */
async function clickAndSample(page: Page, buttonName: string, mainId: string): Promise<Sample[]> {
  return page.evaluate(
    async ({ buttonName, mainId }) => {
      const main = document.getElementById(mainId) as HTMLElement;
      const aside = document.querySelector('aside') as HTMLElement;
      const button = document.querySelector<HTMLElement>(`button[aria-label="${buttonName}"]`);
      if (!button) throw new Error(`버튼 없음: ${buttonName}`);
      const samples: Sample[] = [];
      const snap = () => {
        const m = main.getBoundingClientRect();
        samples.push({
          mainLeft: Math.round(m.left),
          mainWidth: Math.round(m.width),
          asideWidth: Math.round(aside.getBoundingClientRect().width),
        });
      };
      button.click();
      const start = performance.now();
      await new Promise<void>((resolve) => {
        const tick = () => {
          snap();
          if (performance.now() - start >= 450) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      return samples;
    },
    { buttonName, mainId },
  );
}

/** 샘플에서 처음 나타난 순서대로 서로 다른 값만 남긴다 */
function distinctInOrder(values: number[]): number[] {
  return values.filter((v, i) => values.indexOf(v) === i);
}

test.describe('사이드바 접기·펼치기 본문 재배치 (WD-1555)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  // 접기·펼치기는 시작 상태·버튼·값만 다르고 단언이 같다 — 한 표로 돈다
  for (const c of [
    { name: '접기', startCollapsedState: false, button: '사이드바 접기', from: 240, to: 52 },
    { name: '펼치기', startCollapsedState: true, button: '메뉴 펼치기', from: 52, to: 240 },
  ]) {
    test(`${c.name}: 전환 동안 본문 left·폭이 그대로이고 끝에 ${c.to}px 로 한 번 옮겨진다`, { tag: '@layout' }, async ({
      authenticatedPage: page,
    }) => {
      if (c.startCollapsedState) await startCollapsed(page);
      await page.goto('/');
      await expect(page.getByRole('button', { name: c.button })).toBeVisible();

      const samples = await clickAndSample(page, c.button, MAIN_CONTENT_ID);

      // 본문 left 는 from → to 로 딱 한 번만 바뀐다(중간 값 없음, from 이 먼저)
      expect(distinctInOrder(samples.map((s) => s.mainLeft))).toEqual([c.from, c.to]);
      // 본문 폭도 전·후 두 값뿐이다(전환 동안 폭이 매 프레임 변하지 않는다)
      expect(distinctInOrder(samples.map((s) => s.mainWidth))).toHaveLength(2);
      // 사이드바는 실제로 애니메이션된다 — 52 와 240 사이 중간 폭 프레임이 있다
      expect(samples.some((s) => s.asideWidth > 52 && s.asideWidth < 240)).toBe(true);
      expect(samples[samples.length - 1].mainLeft).toBe(c.to);
    });
  }

  test('전환이 끝나면 본문 왼쪽 끝이 사이드바 오른쪽 끝과 맞닿는다(접힘·펼침)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/');
    const main = page.locator(`#${MAIN_CONTENT_ID}`);
    const aside = page.locator('aside');
    // 본문 왼쪽 끝과 사이드바 오른쪽 끝의 차이(틈·겹침)가 0 이어야 한다
    const gap = async () => {
      const m = await main.boundingBox();
      const a = await aside.boundingBox();
      return Math.round(m!.x) - Math.round(a!.x + a!.width);
    };

    // 펼친 상태
    await expect.poll(gap).toBe(0);

    // 접은 뒤
    await page.getByRole('button', { name: '사이드바 접기' }).click();
    await expect(page.getByRole('button', { name: '메뉴 펼치기' })).toBeVisible();
    await expect.poll(gap).toBe(0);

    // 다시 펼친 뒤
    await page.getByRole('button', { name: '메뉴 펼치기' }).click();
    await expect(page.getByRole('button', { name: '사이드바 접기' })).toBeVisible();
    await expect.poll(gap).toBe(0);
  });

  test('접힌 상태로 새로고침하면 본문이 처음부터 52px 에서 시작한다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await startCollapsed(page);
    await page.goto('/');

    // 첫 rAF 부터 300ms 동안 본문 left 를 모은다 — 초기 렌더에서 240 → 52 전환이 보이면 안 된다
    const lefts = await page.evaluate(async (mainId) => {
      const out: number[] = [];
      const start = performance.now();
      await new Promise<void>((resolve) => {
        const tick = () => {
          const main = document.getElementById(mainId);
          if (main) out.push(Math.round(main.getBoundingClientRect().left));
          if (performance.now() - start >= 300) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      return out;
    }, MAIN_CONTENT_ID);

    expect(lefts.length).toBeGreaterThan(0);
    expect(distinctInOrder(lefts)).toEqual([52]);
  });

  test('동작 줄이기: 접기·펼치기가 한 프레임에 끝난다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.getByRole('button', { name: '사이드바 접기' })).toBeVisible();

    // 클릭 뒤 다음 2 rAF 안에 사이드바 폭과 본문 left 를 잰다 — 전환이 없어야 그 안에 끝난다
    const measureAfterTwoFrames = (buttonName: string) =>
      page.evaluate(
        async ({ buttonName, mainId }) => {
          document.querySelector<HTMLElement>(`button[aria-label="${buttonName}"]`)!.click();
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
          return {
            asideWidth: Math.round(document.querySelector('aside')!.getBoundingClientRect().width),
            mainLeft: Math.round(document.getElementById(mainId)!.getBoundingClientRect().left),
          };
        },
        { buttonName, mainId: MAIN_CONTENT_ID },
      );

    expect(await measureAfterTwoFrames('사이드바 접기')).toEqual({ asideWidth: 52, mainLeft: 52 });
    expect(await measureAfterTwoFrames('메뉴 펼치기')).toEqual({ asideWidth: 240, mainLeft: 240 });
  });

  test('연타해도 끝 상태로 맞는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: '사이드바 접기' })).toBeVisible();

    // 접기 → 50ms 뒤 펼치기(전환 중간에 되돌림)
    await page.evaluate(async () => {
      document.querySelector<HTMLElement>('button[aria-label="사이드바 접기"]')!.click();
      await new Promise((r) => setTimeout(r, 50));
      document.querySelector<HTMLElement>('button[aria-label="메뉴 펼치기"]')!.click();
      await new Promise((r) => setTimeout(r, 600));
    });

    const state = await page.evaluate((mainId) => {
      const spacer = document.querySelector('[data-testid="sidebar-spacer"]') as HTMLElement;
      return {
        mainLeft: Math.round(document.getElementById(mainId)!.getBoundingClientRect().left),
        asideWidth: Math.round(document.querySelector('aside')!.getBoundingClientRect().width),
        spacerWidth: Math.round(spacer.getBoundingClientRect().width),
      };
    }, MAIN_CONTENT_ID);

    expect(state).toEqual({ mainLeft: 240, asideWidth: 240, spacerWidth: 240 });
  });

  for (const width of [390, 768]) {
    test(`lg 미만(${width})에서 서랍이 본문을 덮고 닫히면 사라진다`, { tag: '@layout' }, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/');
      const main = page.locator(`#${MAIN_CONTENT_ID}`);
      const aside = page.locator('aside');
      const spacer = page.getByTestId('sidebar-spacer');
      const menuButton = page.getByRole('button', { name: '메뉴 열기' });
      await expect(menuButton).toBeVisible();

      const mainLeftBefore = (await main.boundingBox())!.x;
      await menuButton.click();

      // 서랍이 열리면 화면 왼쪽 끝에 붙어 본문을 덮는다 — 본문은 밀리지 않고 자리 칸은 없다
      await expect(aside).toBeVisible();
      await expect.poll(async () => (await aside.boundingBox())!.x).toBe(0);
      expect((await main.boundingBox())!.x).toBe(mainLeftBefore);
      await expect(spacer).toBeHidden();

      // Esc 로 닫으면 서랍이 화면 밖(오른쪽 끝 ≤ 0)으로 빠진다
      await page.keyboard.press('Escape');
      await expect
        .poll(async () => {
          const box = (await aside.boundingBox())!;
          return box.x + box.width;
        })
        .toBeLessThanOrEqual(0);
    });
  }

  test('키보드로 접기 버튼을 누르면 초점이 토글에 남고 사이드바 링크 탭 순서가 같다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/');
    const toggle = page.getByRole('button', { name: '사이드바 접기' });
    await expect(toggle).toBeVisible();

    // 사이드바 링크의 탭 순서 = DOM 순서(href 배열)
    const hrefs = () => page.locator('aside nav a').evaluateAll((els) => els.map((el) => el.getAttribute('href')));
    const before = await hrefs();
    expect(before.length).toBeGreaterThan(0);

    await toggle.focus();
    await page.keyboard.press('Enter');

    // 토글 버튼이 교체돼도 초점은 새 토글(data-sidebar-toggle)에 남는다(WD-1541)
    await expect(page.getByRole('button', { name: '메뉴 펼치기' })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.hasAttribute('data-sidebar-toggle') ?? false))
      .toBe(true);
    expect(await hrefs()).toEqual(before);
  });
});
