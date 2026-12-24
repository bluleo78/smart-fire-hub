import type { FrameLocator, Locator, Page } from '@playwright/test';

import { createJob, createJobExecution } from '../../factories/ai-insight.factory';
import { setupExecutionDetailMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { mainScroller, scrollMainTo } from '../../fixtures/main-scroll';

/**
 * 실행 상세(ExecutionDetail) 페이지 E2E 테스트
 * - 상태별 카드·오류 문구·제목 위계·본문 상태 등 화면 판정은 vitest(ExecutionDetailPage.test.tsx)로 옮겼다(WD-1438).
 * - 여기에는 라우트 → 페이지 → API → 화면 대표 흐름(@wiring)과 실제 레이아웃이 필요한 넘침 검사(@layout)만 남긴다.
 */
test.describe('실행 상세 페이지', () => {
  test('완료된 실행의 메타 정보가 올바르게 표시된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // COMPLETED 상태 실행 모킹
    // 팩토리 기본값: deliveredChannels:['email'], startedAt:'2024-01-01T09:00:00Z'
    await setupExecutionDetailMocks(page, 1, 1, 'COMPLETED');

    await page.goto('/ai-insights/jobs/1/executions/1');

    // 실행 번호 헤더 확인
    await expect(page.getByRole('heading', { name: '실행 #1' })).toBeVisible();

    // 메타 카드의 "상태" 레이블 확인
    await expect(page.getByText('상태')).toBeVisible();

    // "완료" 뱃지 확인 (COMPLETED → 완료)
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: '완료' })).toBeVisible();

    // 실행 시각 카드 확인
    await expect(page.getByText('실행 시각')).toBeVisible();

    // 실행 시각 값이 렌더링되는지 확인 — startedAt '2024-01-01T09:00:00Z' 기반으로 날짜 텍스트가 표시되어야 한다
    // UI에서 날짜 포맷이 다양할 수 있으므로 연도 '2024' 또는 '01' 등 날짜 관련 텍스트 존재 여부로 검증
    const timeText = page.getByText(/2024|1월|Jan/);
    await expect(timeText.first()).toBeVisible();

    // deliveredChannels 'email' 채널 정보가 어딘가에 표시되는지 확인
    // UI에 따라 'email', '이메일', 또는 관련 아이콘 레이블로 표시될 수 있다
    const emailChannel = page.getByText(/email|이메일/i);
    const hasEmailInfo = (await emailChannel.count()) > 0;
    expect(hasEmailInfo).toBe(true);
  });

  // WD-1807: 펼치고 접으면 내용 높이가 바뀌므로 내용 높이 iframe 도 다시 재야 안쪽 스크롤이 생기지 않는다
  const foldedReport =
    '<html><body style="margin:0;box-sizing:border-box;min-height:100vh">' +
    '<div style="height:600px"></div><a href="#deep">깊은 절로</a>' +
    '<details><summary>상세 표</summary><div style="height:1500px"></div>' +
    '<h2 id="deep">깊은 절</h2><div style="height:600px"></div></details><p>리포트 끝</p></body></html>';

  /** 실행 상세의 리포트를 html 로 모킹하고 iframe 을 가리키는 로케이터를 돌려준다 */
  async function mockReport(page: Page, html: string) {
    await setupExecutionDetailMocks(page, 1, 1, 'COMPLETED');
    // 뒤에 등록한 모킹이 우선한다 — 픽스처의 HTML 404 를 덮는다
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions/1/html', html);
    const selector = 'iframe[title="리포트"]';
    return { iframe: page.locator(selector), frame: page.frameLocator(selector) };
  }

  /** 리포트의 실행 상세를 열고, 첫 높이 맞추기가 끝난 뒤의 iframe 을 돌려준다 */
  async function openReport(page: Page, html = foldedReport) {
    const report = await mockReport(page, html);
    await page.goto('/ai-insights/jobs/1/executions/1');
    await expect(report.iframe).toHaveAttribute('style', /height: \d+px/);
    return report;
  }

  /** 리포트 문서 안쪽에 남은 세로 스크롤 길이 */
  const innerOverflow = (frame: FrameLocator) =>
    frame.locator('html').evaluate((el) => el.scrollHeight - el.clientHeight);

  // WD-1775: 내용 높이 iframe(autoHeight)은 자체 스크롤이 없어, 목차 이동이 바깥 화면을 스크롤해야 보인다
  test('긴 HTML 리포트의 목차 링크를 누르면 바깥 화면이 그 자리로 스크롤한다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { frame } = await openReport(
      page,
      '<html><body><a href="#detail">상세로</a><div style="height:3000px"></div>' +
        '<h2 id="detail">상세 내역</h2><div style="height:1000px"></div></body></html>',
    );
    const detail = frame.getByRole('heading', { name: '상세 내역' });
    await expect(frame.getByRole('link', { name: '상세로' })).toBeVisible();
    await expect(detail).not.toBeInViewport();

    await frame.getByRole('link', { name: '상세로' }).click();

    await expect(detail).toBeInViewport();
  });

  test('리포트의 접힌 부분을 펼치고 접으면 iframe 높이가 따라 바뀐다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe, frame } = await openReport(page);
    const height = async () => (await iframe.boundingBox())!.height;
    const summary = frame.getByText('상세 표');
    const summaryY = async () => (await summary.boundingBox())!.y;
    const h0 = await height();
    // 바깥 화면을 아래로 스크롤한 채 누른다 — 재는 동안 스크롤 위치가 잘리면 누른 자리가 튄다
    await summary.evaluate((el) => el.scrollIntoView());
    const y0 = await summaryY();

    await summary.click();
    await expect.poll(height).toBeGreaterThan(h0 + 2000);
    await expect.poll(() => innerOverflow(frame)).toBe(0);
    expect(Math.abs((await summaryY()) - y0)).toBeLessThanOrEqual(1);

    await summary.click();
    await expect.poll(height).toBe(h0);
    expect(Math.abs((await summaryY()) - y0)).toBeLessThanOrEqual(1);

    // 100vh 리포트가 잴 때마다 자라지 않는지 두 번 더 펼치고 접는다
    for (let i = 0; i < 2; i += 1) {
      await summary.click();
      await expect.poll(height).toBeGreaterThan(h0 + 2000);
      await summary.click();
      await expect.poll(height).toBe(h0);
    }
  });

  // 리포트마다 스크롤을 맡는 상자와 높이 기준이 달라, 한쪽만 재면 내용이 가려지거나 빈 자리가 남는다
  for (const { name, html, min, max } of [
    {
      name: 'body 가 스크롤 상자인 리포트도 내용 전체 높이가 된다',
      html: '<style>html,body{height:100%;margin:0;overflow-x:hidden}</style><body><p>본문</p><div style="height:900px"></div></body>',
      min: 900,
      max: 1000,
    },
    {
      name: '한 줄짜리 리포트에는 빈 자리를 남기지 않는다',
      html: '<body>본문</body>',
      min: 40,
      max: 100,
    },
  ]) {
    test(name, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const { iframe, frame } = await openReport(page, html);

      const { height } = (await iframe.boundingBox())!;
      expect(height).toBeGreaterThanOrEqual(min);
      expect(height).toBeLessThanOrEqual(max);
      await expect(frame.getByText('본문')).toBeInViewport();
    });
  }

  /** iframe 상자 높이 */
  const boxHeight = async (iframe: Locator) => (await iframe.boundingBox())!.height;

  /** iframe 높이에서 리포트 내용 높이를 뺀 값 — 빈 자리 없이 맞으면 여유 32px 다 */
  const spare = async (iframe: Locator, frame: FrameLocator) =>
    (await boxHeight(iframe)) - (await frame.locator('html').evaluate((el: HTMLElement) => el.offsetHeight));

  /** 안쪽 스크롤도 빈 자리도 없이 내용 높이가 될 때까지 기다린다 (WD-1824) */
  async function expectFitted(iframe: Locator, frame: FrameLocator) {
    await expect.poll(() => innerOverflow(frame)).toBe(0);
    await expect.poll(async () => Math.abs((await spare(iframe, frame)) - 32)).toBeLessThanOrEqual(2);
  }

  /** 높이가 기대값(±2px)이 될 때까지 기다린다 */
  async function expectHeight(iframe: Locator, expected: number) {
    await expect.poll(async () => Math.abs((await boxHeight(iframe)) - expected)).toBeLessThanOrEqual(2);
  }

  /** 체크박스를 거듭 눌러 여러 번 다시 재게 한다 — 전환이 끝날 때까지 매번 기다린다 */
  async function remeasureRepeatedly(page: Page, frame: FrameLocator) {
    for (let i = 0; i < 4; i += 1) {
      await frame.locator('#c').click();
      await page.waitForTimeout(400);
    }
  }

  /** 시험 브라우저의 막대는 자리를 차지하지 않는다 — 높이가 경계를 넘으면 폭을 15px 줄여 흉내 낸다 */
  const narrowWhenTallerThan = (iframe: Locator, limit: number) =>
    iframe.evaluate((el: HTMLIFrameElement, edge) => {
      const parent = el.parentElement!;
      new ResizeObserver(() => {
        parent.style.paddingRight = el.offsetHeight > edge ? '15px' : '0px';
      }).observe(el);
    }, limit);

  const longText = `<p>${'긴 글입니다 '.repeat(400)}</p>`;
  const coverReport = `<style>.cover{height:100vh;background:#eee}</style><body style="margin:0"><div class="cover">표지</div>${longText}</body>`;

  test('100vh 상자 안에서 스크롤하는 리포트는 창 높이로 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { iframe, frame } = await openReport(
      page,
      '<body style="margin:0"><div style="height:100vh;overflow:auto"><p>본문</p><div style="height:900px"></div></div></body>',
    );

    await expectHeight(iframe, page.viewportSize()!.height + 32);
    await expect(frame.getByText('본문')).toBeInViewport();
  });

  // WD-1824: 폭이 바뀌면 글의 줄 수가 달라지므로 다시 재야 한다
  test('창 폭을 바꾸면 리포트 높이가 따라간다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { iframe, frame } = await openReport(page, `<body>${longText}</body>`);
    await expectFitted(iframe, frame);
    const wide = await boxHeight(iframe);

    await page.setViewportSize({ width: 800, height: 900 });
    await expect.poll(() => boxHeight(iframe)).toBeGreaterThan(wide + 50);
    await expectFitted(iframe, frame);

    await page.setViewportSize({ width: 1440, height: 900 });
    await expectHeight(iframe, wide);
    await expectFitted(iframe, frame);
  });

  // WD-1824: vh 가 iframe 높이에 기대면 늘린 만큼 내용이 다시 늘어 안쪽 스크롤이 남는다
  test('min-height:100vh 와 여백을 가진 짧은 리포트는 빈 자리도 안쪽 스크롤도 없다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe, frame } = await openReport(
      page,
      '<style>body{min-height:100vh;padding:24px;margin:0}</style><body>짧은 글</body>',
    );

    await expectFitted(iframe, frame);
    expect(await boxHeight(iframe)).toBeLessThan(200);
  });

  test('100vh 표지는 창 높이가 되고 뒤의 글과 겹치지 않으며 인쇄에서는 원래 vh 다', { tag: ['@layout', '@platform'] }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe, frame } = await openReport(page, coverReport);
    await expectFitted(iframe, frame);
    const windowHeight = await page.evaluate(() => window.innerHeight);
    const cover = (await frame.locator('.cover').boundingBox())!;
    expect(Math.abs(cover.height - windowHeight)).toBeLessThanOrEqual(1);
    expect((await frame.locator('p').boundingBox())!.y).toBeGreaterThanOrEqual(cover.y + cover.height);

    await page.emulateMedia({ media: 'print' });
    await expect
      .poll(() =>
        frame.locator('.cover').evaluate((el: HTMLElement) => Math.abs(el.offsetHeight - el.ownerDocument.defaultView!.innerHeight)),
      )
      .toBeLessThanOrEqual(1);
    await page.emulateMedia({ media: null });
  });

  test('폭을 여러 번 바꿨다 되돌려도 표지 리포트는 자라지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { iframe, frame } = await openReport(page, coverReport);
    await expectFitted(iframe, frame);
    const first = await boxHeight(iframe);

    for (const width of [1200, 900, 1300, 800, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFitted(iframe, frame);
    }

    await expectHeight(iframe, first);
  });

  // WD-1824: 선언을 바꿔 쓰다가 var() 축약 속성을 잃으면 리포트의 여백이 사라진다
  test('vh 를 바꿔도 같은 규칙의 var() 여백은 그대로다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { iframe, frame } = await openReport(
      page,
      '<style>.cover{--p:24px;padding:var(--p);padding-top:4px;height:100vh}</style>' +
        '<style>.mix{--m:8px;padding:10vh var(--m);height:5vh}</style>' +
        '<style>.both{--p:24px;--m:8px;padding:var(--p);padding-top:4px;margin:10vh var(--m)}</style>' +
        '<body style="margin:0"><div class="cover">표지</div><div class="mix">섞음</div><div class="both">둘 다</div></body>',
    );
    await expectFitted(iframe, frame);
    const sidesOf = (selector: string, prop: 'padding' | 'margin') =>
      frame.locator(selector).evaluate((el, name) => {
        const style = getComputedStyle(el);
        return ['top', 'right', 'bottom', 'left'].map((side) => style.getPropertyValue(`${name}-${side}`));
      }, prop);

    expect(await sidesOf('.cover', 'padding')).toEqual(['4px', '24px', '24px', '24px']);
    // 축약 속성 하나에 vh 와 var() 가 함께 있어도 창 높이 기준으로 바뀐다
    const tenth = `${page.viewportSize()!.height / 10}px`;
    expect(await sidesOf('.mix', 'padding')).toEqual([tenth, '8px', tenth, '8px']);
    // 덮인 var() 축약(padding)과 vh+var() 축약(margin)이 한 블록에 있어도 여백을 잃지 않는다
    expect(await sidesOf('.both', 'padding')).toEqual(['4px', '24px', '24px', '24px']);
    expect(await sidesOf('.both', 'margin')).toEqual([tenth, '8px', tenth, '8px']);
  });

  // WD-1824: 열고 닫는 순간에는 아직 높이가 다 바뀌지 않았으므로 전환·애니메이션이 끝날 때 다시 잰다
  for (const { name, html, toggler, grow } of [
    {
      name: 'transition 으로 열리는 체크박스',
      html:
        '<style>.box{max-height:0;overflow:hidden;transition:max-height .3s}input:checked~.box{max-height:900px}</style>' +
        '<body><input type="checkbox" id="c"><label for="c">열기</label><div class="box"><div style="height:900px"></div></div></body>',
      toggler: '열기',
      grow: 900,
    },
    {
      name: 'transition 없는 체크박스',
      html:
        '<style>.box{display:none}input:checked~.box{display:block}</style>' +
        '<body><input type="checkbox" id="c"><label for="c">열기</label><div class="box"><div style="height:900px"></div></div></body>',
      toggler: '열기',
      grow: 900,
    },
    {
      name: '애니메이션으로 늘어나는 접힌 내용',
      html:
        '<style>@keyframes grow{from{height:0}to{height:600px}}.box{animation:grow .3s forwards}</style>' +
        '<body><details><summary>열기</summary><div class="box"></div></details></body>',
      toggler: '열기',
      grow: 600,
    },
  ]) {
    test(`${name}: 켜면 늘고 끄면 처음 높이가 된다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const { iframe, frame } = await openReport(page, html);
      await expectFitted(iframe, frame);
      const closed = await boxHeight(iframe);

      await frame.getByText(toggler).click();
      await expectHeight(iframe, closed + grow);
      await expect.poll(() => innerOverflow(frame)).toBe(0);

      await frame.getByText(toggler).click();
      await expectHeight(iframe, closed);

      // 되풀이해도 같다
      await frame.getByText(toggler).click();
      await expectHeight(iframe, closed + grow);
      await frame.getByText(toggler).click();
      await expectHeight(iframe, closed);
    });
  }

  /** 잠시 동안 리포트 문서에서 난 이벤트 수 — sandbox 문서는 스크립트가 막혀 있어 바깥 문서에서 듣고 기다린다 */
  const countEvents = (iframe: Locator, type: string) =>
    iframe.evaluate(async (el: HTMLIFrameElement, name) => {
      let count = 0;
      const listener = () => (count += 1);
      el.contentDocument!.addEventListener(name, listener, true);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      el.contentDocument!.removeEventListener(name, listener, true);
      return count;
    }, type);

  // WD-1824: 재느라 iframe 을 줄이면 높이 미디어 쿼리가 꺼졌다 켜져 애니메이션이 되살아나고, 그 끝에서 또 잰다
  test('높이 미디어 쿼리 안의 애니메이션을 재기가 되살리지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><style>@keyframes f{from{opacity:0}to{opacity:1}}@media(min-height:600px){.h{animation:f .3s}}</style>' +
        `<body><div class="h">제목</div>${longText.repeat(3)}</body>`,
    );
    await expectFitted(iframe, frame);

    expect(await countEvents(iframe, 'animationstart')).toBeLessThanOrEqual(1);
  });

  // WD-1824: 높이에 따라 내용이 줄었다 늘었다 하는 리포트는 큰 높이에서 멈춘다
  test('전환으로 두 높이를 오가는 리포트는 큰 높이에서 멈춘다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { iframe } = await openReport(
      page,
      '<!doctype html><style>body{margin:0}.b{height:1200px;transition:height .3s}@media(min-height:1001px){.b{height:500px}}</style>' +
        '<body><div class="b">상자</div></body>',
    );
    // 오간다면 전환이 여러 번 지났을 시간을 두고 본다
    await page.waitForTimeout(2000);

    await expectHeight(iframe, 1232);
    expect(await countEvents(iframe, 'transitionrun')).toBe(0);
    await expectHeight(iframe, 1232);
  });

  // WD-1824: 떼지 못한 높이 의존이 남은 리포트를 지금 높이에서 되풀이해 재면 잴 때마다 자란다
  for (const { name, css } of [
    { name: 'vmax', css: '.v{height:100vmax}' },
    { name: '@import 한 시트의 vh', css: '@import url("data:text/css,.v%7Bheight:100vh%7D");' },
    { name: 'absolute body', css: 'body{position:absolute;inset:0;margin:0}' },
  ]) {
    test(`${name} 리포트는 여러 번 다시 재도 자라지 않는다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const { iframe, frame } = await openReport(
        page,
        `<!doctype html><style>${css}*{transition:all .3s}</style><body><input type="checkbox" id="c"><div class="v">상자</div>${longText}</body>`,
      );
      // load 때 걸린 전환이 끝날 때까지 기다린다
      await page.waitForTimeout(1000);
      const first = await boxHeight(iframe);

      await remeasureRepeatedly(page, frame);

      expect(await boxHeight(iframe)).toBe(first);
    });
  }

  // WD-1824: 접힌 곳에 숨은 높이 의존은 load 때 드러나지 않아, 펼친 뒤에야 알아볼 수 있다
  test('접힌 곳에 숨은 vmax 도 펼친 뒤 여러 번 다시 재어 자라지 않는다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><style>.v{height:100vmax}*{transition:all .3s}</style><body><input type="checkbox" id="c">' +
        '<details><summary>열기</summary><div class="v">상자</div><div style="height:600px"></div></details></body>',
    );
    await frame.getByText('열기').click();
    await page.waitForTimeout(1000);
    const first = await boxHeight(iframe);

    await remeasureRepeatedly(page, frame);

    expect(await boxHeight(iframe)).toBe(first);
  });

  // WD-1824: 높이를 푼 body 가 0 이 되면 그것을 채우던 absolute 내용이 사라진다
  test('화면 높이 body 를 absolute 로 채운 리포트는 창 높이로 보인다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><style>body{margin:0;height:100vh;position:relative}.s{position:absolute;inset:0;overflow:auto}</style>' +
        '<body><div class="s"><p>본문</p></div></body>',
    );

    await expectHeight(iframe, page.viewportSize()!.height + 32);
    await expect(frame.getByText('본문')).toBeInViewport();
  });

  // WD-1824: 머리글이나 여백이 있으면 높이를 푼 body 가 0 은 아니지만, 남은 자리를 채우던 absolute 본문은 줄어 사라진다
  for (const { name, css, header, extra } of [
    { name: '머리글', css: 'body{margin:0}.s{top:40px}', header: '<header style="height:40px">머리글</header>', extra: 0 },
    { name: '여백', css: 'body{margin:0;padding:20px}.s{top:0}', header: '', extra: 40 },
  ]) {
    for (const height of ['height', 'min-height']) {
      test(`${name} 있는 ${height}:100vh body 를 absolute 본문으로 채운 리포트도 창 높이로 보인다`, { tag: '@layout' }, async ({
        authenticatedPage: page,
      }) => {
        const { iframe, frame } = await openReport(
          page,
          `<!doctype html><style>body{${height}:100vh;position:relative}.s{position:absolute;left:0;right:0;bottom:0;overflow:auto}${css}</style>` +
            `<body>${header}<div class="s"><p>본문</p><div style="height:3000px"></div></div></body>`,
        );

        await expectHeight(iframe, page.viewportSize()!.height + extra + 32);
        await expect(frame.getByText('본문')).toBeInViewport();
      });
    }
  }

  // WD-1824: body 가 position 을 주지 않으면 absolute 본문은 iframe 에 맞춰지고 body 만 0 이 된다
  test('position 없는 화면 높이 body 를 absolute 로 채운 리포트도 창 높이로 보인다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><style>body{margin:0;height:100vh}.s{position:absolute;inset:0;overflow:auto}</style><body><div class="s"><p>본문</p></div></body>',
    );

    await expectHeight(iframe, page.viewportSize()!.height + 32);
    await expect(frame.getByText('본문')).toBeInViewport();
  });

  // WD-1824: 창보다 큰 화면 높이 body 는 창 높이만 남겨도 본문이 줄어, 맞는 높이가 없다고 보고 다 풀면 본문이 사라진다
  for (const { name, css, wrap, fill } of [
    { name: 'height:150vh body', css: 'body{height:150vh;position:relative}', wrap: false, fill: 1.5 },
    { name: 'min-height:150vh body', css: 'body{min-height:150vh;position:relative}', wrap: false, fill: 1.5 },
    { name: '150vh body 안의 %높이 상자', css: 'body{height:150vh}.w{height:100%;position:relative}', wrap: true, fill: 1.5 },
    { name: 'html 이 100% 인 150vh body', css: 'html{height:100%}body{height:150vh;position:relative}', wrap: false, fill: 1.5 },
    // % 는 iframe 높이를 따라가 창 높이 하나로 보인다
    { name: 'height:150% body', css: 'html{height:100%}body{height:150%;position:relative}', wrap: false, fill: 1 },
  ]) {
    test(`${name} 를 absolute 스크롤 상자로 채운 리포트도 본문이 보인다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const box = '<div class="s"><p>본문</p><div style="height:3000px"></div></div>';
      const { iframe, frame } = await openReport(
        page,
        `<!doctype html><style>body{margin:0}${css}.s{position:absolute;inset:0;overflow:auto}</style>` +
          `<body>${wrap ? `<div class="w">${box}</div>` : box}</body>`,
      );

      await expectHeight(iframe, page.viewportSize()!.height * fill + 32);
      await expect(frame.getByText('본문')).toBeInViewport();
    });
  }

  // WD-1824: 화면에 고정한 목차나 빈 장식이 줄어든 것을 본문이 사라진 것으로 보면 창 높이만큼 빈 자리가 남는다
  for (const { name, html } of [
    {
      name: '긴 고정 목차',
      html:
        '<style>body{margin:0;min-height:100vh}nav{position:fixed;top:0;bottom:0;right:0;overflow:auto}</style>' +
        '<body><nav><div style="height:2000px">목차</div></nav><p>짧은 글</p></body>',
    },
    {
      name: '%높이 빈 장식',
      html:
        '<style>body{margin:0;height:100vh}</style>' +
        '<body><div style="float:left;width:4px;height:100%;background:red"></div><p>짧은 글</p></body>',
    },
  ]) {
    test(`${name}이 있는 짧은 리포트에 빈 자리가 남지 않는다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const { iframe, frame } = await openReport(page, `<!doctype html>${html}`);

      await expect.poll(() => boxHeight(iframe)).toBeLessThan(150);
      await expect(frame.getByText('짧은 글')).toBeInViewport();
    });
  }

  // WD-1824: 먼저 끝난 전환에서 전환을 끄고 재면 아직 도는 전환이 끝으로 건너뛴다
  test('길이가 다른 전환이 섞여도 펼침을 끊지 않고 끝난 뒤 맞는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><style>.box{opacity:0;max-height:0;overflow:hidden;transition:opacity .2s,max-height .6s}' +
        'input:checked~.box{opacity:1;max-height:900px}</style>' +
        '<body><input type="checkbox" id="c"><div class="box"><div style="height:900px"></div></div></body>',
    );
    const closed = await boxHeight(iframe);
    await iframe.evaluate((el: HTMLIFrameElement) => {
      el.contentDocument!.addEventListener('transitioncancel', () => (el.dataset.cancelled = 'true'));
    });

    await frame.locator('#c').click();

    await expectHeight(iframe, closed + 900);
    await expect(iframe).not.toHaveAttribute('data-cancelled');
  });

  // WD-1824: 자리를 차지하는 스크롤 막대가 생겼다 없어지는 경계에서는 큰 높이로 멈춘다 — 그동안 펼친 내용도 잘리지 않아야 한다
  test('폭이 오가 멈춘 동안 전환으로 펼친 내용도 다 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><style>body{margin:0}.box{max-height:0;overflow:hidden;transition:max-height .5s}input:checked~.box{max-height:900px}</style>' +
        '<body><input type="checkbox" id="c"><div style="aspect-ratio:1"></div><div class="box"><div style="height:900px"></div></div></body>',
    );
    const closed = await boxHeight(iframe);
    await narrowWhenTallerThan(iframe, closed - 5);
    await page.waitForTimeout(500);

    await frame.locator('#c').click();

    await expect.poll(() => boxHeight(iframe)).toBeGreaterThan(closed + 850);
    await expect.poll(() => innerOverflow(frame)).toBe(0);
  });

  test('폭이 오가 멈춘 동안 마우스를 올려 펼친 것이 닫히면 멈춘 높이로 돌아온다', { tag: ['@layout', '@input'] }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><style>body{margin:0}.box{max-height:0;overflow:hidden;transition:max-height .3s}.h:hover .box{max-height:900px}</style>' +
        '<body><div class="h"><div>펼치기</div><div class="box"><div style="height:900px"></div></div></div><div style="aspect-ratio:1"></div></body>',
    );
    const closed = await boxHeight(iframe);
    await narrowWhenTallerThan(iframe, closed - 5);
    await page.waitForTimeout(500);

    for (let i = 0; i < 2; i += 1) {
      await frame.getByText('펼치기').hover();
      await expect.poll(() => boxHeight(iframe)).toBeGreaterThan(closed + 850);
      await page.mouse.move(0, 0);
      await expectHeight(iframe, closed);
    }
  });

  // WD-1824: 폭에 따른 전환이 있으면 폭이 돌아온 순간의 높이는 앞 폭의 것이다 — 그것을 기억과 견주면 끝없이 오간다
  test('폭에 따라 전환하는 리포트도 폭이 오가지 않고 큰 높이에서 멈춘다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><style>body{margin:0}.b{height:100vw;transition:height .3s}</style><body><div class="b">상자</div></body>',
    );
    const wide = await boxHeight(iframe);
    await narrowWhenTallerThan(iframe, wide - 5);
    // 오간다면 여러 번 오갔을 시간을 두고 본다
    await page.waitForTimeout(2000);

    expect(await countEvents(iframe, 'transitionrun')).toBe(0);
    await expectHeight(iframe, wide);
    expect(await innerOverflow(frame)).toBe(0);
  });

  // WD-1824: 펼친 높이 때문에 생긴 스크롤 막대가 닫으며 없어지면 폭이 앞 폭으로 돌아온다 — 펼쳤을 때 잰 높이로 멈추면 빈 자리가 남는다
  test('마우스를 올려 펼치는 리포트는 막대가 자리를 차지해도 닫으면 처음 높이가 된다', { tag: ['@layout', '@input'] }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><style>body{margin:0}.box{max-height:0;overflow:hidden;transition:max-height .3s}.h:hover .box{max-height:900px}</style>' +
        '<body><p>글</p><div class="h"><div>펼치기</div><div class="box"><div style="height:900px"></div></div></div></body>',
    );
    const closed = await boxHeight(iframe);
    await narrowWhenTallerThan(iframe, closed + 300);

    // 두 번째부터는 앞 폭에서 닫혀 있던 때의 높이도 기억에 남아 있다
    for (let i = 0; i < 3; i += 1) {
      await frame.getByText('펼치기').hover();
      await expectHeight(iframe, closed + 900);
      await page.mouse.move(0, 0);
      await expectHeight(iframe, closed);
    }
  });

  // WD-1824: 화면 높이를 풀 때 리포트가 px 로 정한 최소 높이까지 버리면 내용이 겹친다
  test('html·body 가 화면을 채워도 px 로 정한 최소 높이는 남는다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe } = await openReport(
      page,
      '<!doctype html><style>html,body{height:100%;margin:0}body{min-height:600px}</style><body>짧은 글</body>',
    );

    await expectHeight(iframe, 632);
  });

  // WD-1824: 그림이 느리면 load 전에 글부터 읽는다 — load 때 높이를 맞춰도 읽던 자리가 남아야 한다
  test('load 전에 안쪽을 스크롤해 두면 높이를 맞춘 뒤에도 그 자리가 화면에 남는다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('https://slow.example/a.png', async (route) => {
      await held;
      await route.fulfill({ status: 404 });
    });
    const { iframe, frame } = await mockReport(
      page,
      '<!doctype html><body><div style="height:3000px"></div><h2>읽던 절</h2><div style="height:2000px"></div>' +
        '<img src="https://slow.example/a.png" width="10" height="10" alt=""></body>',
    );
    await page.goto('/ai-insights/jobs/1/executions/1', { waitUntil: 'domcontentloaded' });
    const heading = frame.getByRole('heading', { name: '읽던 절' });
    await heading.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    expect(await heading.evaluate((el) => el.ownerDocument.documentElement.scrollTop)).toBeGreaterThan(1000);

    release();

    await expect.poll(() => boxHeight(iframe)).toBeGreaterThan(5000);
    await expect(heading).toBeInViewport();
  });

  // WD-1824: %높이를 쓰는 리포트도 지금 높이에서 다시 재며 접으면 줄어야 한다 (srcdoc 문서는 doctype 이 없어도 quirks 가 아니다)
  for (const { mode, doctype } of [
    { mode: 'doctype 있는', doctype: '<!doctype html>' },
    { mode: 'doctype 없는', doctype: '' },
  ]) {
    test(`${mode} 리포트는 펼치면 늘고 접으면 처음 높이가 된다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const { iframe, frame } = await openReport(
        page,
        `${doctype}<style>html,body{height:100%}.fill{height:100%}</style><body><div class="fill">` +
          '<details><summary>열기</summary><div style="height:900px"></div></details></div></body>',
      );
      const closed = await boxHeight(iframe);
      expect(closed).toBeLessThan(150);

      for (let i = 0; i < 2; i += 1) {
        await frame.getByText('열기').click();
        await expectHeight(iframe, closed + 900);
        await frame.getByText('열기').click();
        await expectHeight(iframe, closed);
      }
    });
  }

  // WD-1824: 화면 높이 의존을 끊는 동안 리포트의 전환이 걸리면 덜 바뀐 높이를 재게 된다
  test('모든 요소에 전환을 건 리포트도 빈 자리 없이 맞는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><style>*{transition:all .3s}body{min-height:100vh;margin:0;padding:24px}</style><body>짧은 글</body>',
    );

    await expectFitted(iframe, frame);
    expect(await boxHeight(iframe)).toBeLessThan(200);
  });

  // WD-1824: load 때 화면 높이 의존을 알아보느라 iframe 을 줄여도 바깥 스크롤은 그대로여야 한다
  test('리포트를 다시 불러도 바깥 화면의 스크롤 위치가 그대로다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const lines = `<body>${'<p>줄</p>'.repeat(200)}</body>`;
    const { iframe, frame } = await openReport(page, lines);
    const main = mainScroller(page);
    await scrollMainTo(page, 3000);
    expect(await main.evaluate((el) => el.scrollTop)).toBe(3000);

    await iframe.evaluate((el: HTMLIFrameElement, html) => {
      return new Promise<void>((resolve) => {
        el.addEventListener('load', () => resolve(), { once: true });
        el.srcdoc = html;
      });
    }, lines.replace('줄', '새'));
    await expect(frame.getByText('새')).toBeAttached();

    expect(await main.evaluate((el) => el.scrollTop)).toBe(3000);
  });

  // WD-1824: 재느라 html 의 overflow 를 바꾸면 body 여백 겹침이 풀려 그만큼 빈 자리가 남는다
  test('body 가 overflow-x:hidden 인 리포트도 빈 자리가 남지 않는다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><style>body{overflow-x:hidden}</style><body><h1>제목</h1><p>글</p></body>',
    );

    await expectFitted(iframe, frame);
  });

  // 화면 높이 의존을 끊어도 고정 높이 body 는 그대로라, 안이 absolute 뿐이어도 높이가 0 으로 줄지 않는다
  test('body 가 고정 높이이고 안이 absolute 인 리포트는 그 높이로 보인다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe } = await openReport(
      page,
      '<body style="height:700px;position:relative;margin:0"><div style="position:absolute;top:0;height:100px">상자</div></body>',
    );

    await expectHeight(iframe, 732);
  });

  test('접힌 부분을 가리키는 목차 링크도 안쪽 스크롤 없이 그 자리로 간다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { frame } = await openReport(page);

    await frame.getByRole('link', { name: '깊은 절로' }).click();

    await expect(frame.getByRole('heading', { name: '깊은 절' })).toBeInViewport();
    await expect.poll(() => innerOverflow(frame)).toBe(0);
    expect(await frame.locator('html').evaluate((el) => el.scrollTop)).toBe(0);
  });

  // 안쪽 스크롤을 html 이 맡는 리포트와 body 가 맡는 리포트를 모두 본다
  for (const { scroller, html } of [
    { scroller: 'html', html: foldedReport },
    { scroller: 'body', html: `<style>html,body{height:100%;overflow-x:hidden}</style>${foldedReport}` },
  ]) {
    test(`브라우저 찾기가 접힌 부분을 펼쳐도 찾은 자리가 화면에 남는다 (${scroller} 스크롤)`, { tag: '@layout' }, async ({
      authenticatedPage: page,
    }) => {
      const { iframe, frame } = await openReport(page, html);
      const deep = frame.getByRole('heading', { name: '깊은 절' });
      const h0 = (await iframe.boundingBox())!.height;

      // Ctrl+F 의 「다음 찾기」는 시험에서 누를 수 없어 브라우저가 하는 순서를 그대로 한다 —
      // 접힌 곳을 펼치고, 높이를 맞추기(toggle) 전에 안쪽을 찾은 자리로 스크롤한다
      const innerTop = await frame.locator('details').evaluate((el: HTMLDetailsElement) => {
        el.open = true;
        el.querySelector('#deep')!.scrollIntoView({ block: 'center' });
        const root = el.ownerDocument.documentElement;
        return { html: root.scrollTop, body: el.ownerDocument.body.scrollTop };
      });
      // 높이를 재며 스크롤을 맡는 쪽이 body 에서 html 로 바뀐 리포트도 있어 둘을 합쳐 본다 (WD-1824)
      expect(innerTop.html + innerTop.body).toBeGreaterThan(1000);

      await expect.poll(async () => (await iframe.boundingBox())!.height).toBeGreaterThan(h0 + 2000);
      await expect(deep).toBeInViewport();
      expect(await innerOverflow(frame)).toBe(0);
    });
  }

  // WD-1824: 찾은 자리 위의 100vh 구역이 iframe 높이를 따라 자라면 바깥 스크롤을 보정해도 찾은 글자가 밀린다
  test('100vh 표지 아래 접힌 곳을 브라우저 찾기가 펼쳐도 찾은 제목이 화면에 남는다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe, frame } = await openReport(
      page,
      '<!doctype html><body style="margin:0"><div style="height:100vh">표지</div><details><summary>상세 표</summary>' +
        '<div style="height:1500px"></div><h2 id="deep">깊은 절</h2><div style="height:600px"></div></details></body>',
    );
    const h0 = await boxHeight(iframe);

    // 브라우저가 하는 순서 — 펼치고, 높이를 맞추기(toggle) 전에 안쪽을 찾은 자리로 스크롤한다
    const innerTop = await frame.locator('details').evaluate((el: HTMLDetailsElement) => {
      el.open = true;
      el.querySelector('#deep')!.scrollIntoView({ block: 'center' });
      return el.ownerDocument.documentElement.scrollTop;
    });
    expect(innerTop).toBeGreaterThan(1000);

    await expect.poll(() => boxHeight(iframe)).toBeGreaterThan(h0 + 2000);
    await expect(frame.getByRole('heading', { name: '깊은 절' })).toBeInViewport();
    expect(await innerOverflow(frame)).toBe(0);
  });

  test('에러 메시지에 긴 URL이 포함되어도 카드 너비를 초과하지 않는다 (break-words 회귀)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 긴 URL이 포함된 에러 메시지로 overflow 발생 여부를 검증한다
    // break-words 클래스가 없으면 p 요소의 scrollWidth > clientWidth 가 되어 수평 오버플로가 발생한다
    const longErrorMessage =
      'Connection error: https://very-long-url.example.com/api/v1/endpoint?param=value&another=longlonglonglonglonglonglonglongvalue&yet=another_very_long_parameter_that_exceeds_card_width';

    const failedExecution = createJobExecution({
      id: 4,
      jobId: 1,
      status: 'FAILED',
      errorMessage: longErrorMessage,
      completedAt: null,
    });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions/4', failedExecution);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    // 실행 상세가 시각 시간대 때문에 작업도 읽는다 (WD-1175)
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({ id: 1 }));
    await page.goto('/ai-insights/jobs/1/executions/4');

    // 에러 메시지 요소가 렌더링되었는지 확인
    const errorParagraph = page.locator('.font-mono.whitespace-pre-wrap');
    await expect(errorParagraph).toBeVisible();

    // overflow 검증: scrollWidth <= clientWidth 이면 텍스트가 카드 내에서 줄바꿈됨
    const isOverflowing = await errorParagraph.evaluate(
      (el) => el.scrollWidth > el.clientWidth,
    );
    expect(isOverflowing).toBe(false);
  });
});
