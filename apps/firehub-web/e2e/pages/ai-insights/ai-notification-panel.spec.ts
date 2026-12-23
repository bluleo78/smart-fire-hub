import type { FrameLocator, Page } from '@playwright/test';

import { createJobExecution, createMessage } from '../../factories/ai-insight.factory';
import { setupNotificationPanelMocks } from '../../fixtures/ai-insight.fixture';
import { setupJobListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { markReusedPageDirty } from '../../fixtures/reuse-app';

/** 알림 벨 → 알림 항목 → 「리포트 보기」로 리포트 창을 연다. html 이 null 이면 본문은 마크다운 요약이다. */
async function openReportModal(page: Page, html: string | null = null) {
  await setupNotificationPanelMocks(page, [
    createMessage({ jobId: 1, executionId: 3, title: '주간 리포트', read: false }),
  ]);
  await setupJobListMocks(page);
  await mockApi(
    page,
    'GET',
    '/api/v1/proactive/jobs/1/executions/3',
    createJobExecution({ id: 3, jobId: 1, status: 'COMPLETED', result: { summary: '이번 주 화재 출동 12건' } }),
  );
  await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions/3/html', html);

  await page.goto('/ai-insights/jobs');
  await page.getByRole('button', { name: /AI 인사이트 알림/ }).click();
  await page.getByRole('button', { name: /주간 리포트/ }).click();
  await page.getByRole('button', { name: '리포트 보기' }).click();
  const modal = page.getByRole('dialog', { name: /리포트 #3/ });
  if (html === null) await expect(modal.getByText('이번 주 화재 출동 12건')).toBeVisible();
  return modal;
}

/**
 * AI 알림 패널(AINotificationPanel) E2E 테스트
 * - 알림 벨 클릭 → 패널 열기 → 메시지 선택 → DetailView 내 "리포트 보기" 버튼 노출 검증
 * - Bug #177: message.content.jobId 대신 message.jobId(최상위 필드)로 읽도록 수정된 동작 회귀 방지
 * - 여기에는 벨로 패널을 여는 대표 배선(@wiring)·PDF 내려받기·새 탭·인쇄(@platform)·휴대폰 폭 창 머리 기하(@layout)만 남긴다.
 *   목록·등급 안내·바깥 클릭·실행 상세 이동은 src/components/ai/AINotificationPanel.test.tsx 로 옮겼다(WD-1438).
 */

test.describe('AI 알림 패널', () => {
  /**
   * jobId + executionId가 있는 메시지를 선택하면 "리포트 보기" 버튼이 노출된다.
   * (Bug #177: message.content.jobId → message.jobId 수정 후 동작 검증)
   */
  test('jobId/executionId 있는 메시지 선택 시 "리포트 보기" 버튼이 표시된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // jobId=1, executionId=1 포함된 메시지 모킹
    await setupNotificationPanelMocks(page, [
      createMessage({ jobId: 1, executionId: 1, title: '현황 리포트 완료', read: false }),
    ]);
    await setupJobListMocks(page);

    await page.goto('/ai-insights/jobs');

    // 알림 벨 클릭하여 패널 열기
    await page.getByRole('button', { name: /AI 인사이트 알림/ }).click();

    // 패널이 열리고 메시지가 표시되는지 확인
    await expect(page.getByRole('dialog', { name: 'AI 인사이트 알림' })).toBeVisible();
    await expect(page.getByText('현황 리포트 완료')).toBeVisible();

    // 메시지 클릭하여 DetailView 진입
    await page.getByRole('button', { name: /현황 리포트 완료/ }).click();

    // "리포트 보기" 버튼이 표시되어야 한다
    await expect(page.getByRole('button', { name: '리포트 보기' })).toBeVisible();
  });

  /**
   * WD-350: 리포트 창은 포털로 패널 밖(body 아래)에 그려진다. 예전에는 창 안의 mousedown 을 패널 바깥 클릭으로 봐
   * 패널과 창이 함께 닫혀, 마우스로 누른 PDF·새 탭·실행 상세 보기가 실행되지 않았다(키보드 Enter 만 동작).
   */
  test.describe('알림 패널에서 연 리포트 창 — 마우스 조작 (WD-350)', () => {
    test('「PDF 다운로드」를 마우스로 누르면 PDF 를 요청하고 창은 열린 채다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
      const modal = await openReportModal(page);
      const pdf = await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions/3/pdf', '%PDF-1.4', {
        capture: true,
        headers: { 'Content-Type': 'application/pdf' },
      });
      const download = page.waitForEvent('download');

      await modal.getByRole('button', { name: 'PDF 다운로드' }).click();

      // 요청만이 아니라 실제 내려받기까지 일어난다
      expect((await download).suggestedFilename()).toBe('report-3.pdf');
      expect(pdf.requests).toHaveLength(1);
      await expect(modal).toBeVisible();
    });

    test('「새 탭에서 열기」를 마우스로 누르면 리포트 뷰어가 새 탭으로 열린다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
      const modal = await openReportModal(page);
      const popup = page.context().waitForEvent('page');

      await modal.getByRole('link', { name: '새 탭에서 열기' }).click();

      const tab = await popup;
      expect(new URL(tab.url()).pathname).toBe('/ai-insights/jobs/1/executions/3/report');
      await tab.close();
    });

    /**
     * WD-343: HTML 리포트가 없는 실행(마크다운 폴백)의 리포트 창에서 「인쇄」는 앱 화면 전체(window.print)가 아니라
     * 리포트 본문만 담은 임시 문서를 인쇄한다. WD-350 으로 창 안 마우스 클릭이 동작하므로 마우스로 누른다.
     */
    test('마크다운 폴백 리포트의 인쇄는 앱 화면이 아니라 본문만 인쇄한다 (WD-343)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
      // 모든 프레임의 print 를 가로채 기록한다(실제 인쇄 창은 띄우지 않는다) — 최상위 창이면 앱 화면 인쇄,
      // 하위 프레임(인쇄용 임시 iframe)이면 그 문서 본문을 최상위 창에 남긴다. addInitScript 는 srcdoc 프레임에도 실행된다.
      await page.addInitScript(() => {
        type Rec = Window & { __windowPrinted?: number; __printDocs?: string[] };
        const top = window.top as Rec;
        if (window === window.top) {
          top.__windowPrinted = 0;
          top.__printDocs = [];
        }
        window.print = () => {
          if (window === window.top) {
            top.__windowPrinted! += 1;
          } else {
            const el = window.frameElement;
            top.__printDocs?.push(`${el?.getAttribute('sandbox')}|${document.body?.innerHTML ?? ''}`);
          }
        };
      });
      const modal = await openReportModal(page);

      await modal.getByRole('button', { name: '인쇄' }).click();

      type PrintRec = Window & { __windowPrinted?: number; __printDocs?: string[] };
      await expect.poll(() => page.evaluate(() => (window as PrintRec).__printDocs ?? [])).toHaveLength(1);
      const { docs, windowPrinted } = await page.evaluate(() => {
        const w = window as PrintRec;
        return { docs: w.__printDocs ?? [], windowPrinted: w.__windowPrinted };
      });
      const [doc] = docs;
      // 스크립트 차단 sandbox + 리포트 본문만(사이드바·알림 패널 문구 없음)
      expect(doc.startsWith('allow-same-origin allow-modals|')).toBe(true);
      expect(doc).toContain('이번 주 화재 출동 12건');
      expect(doc).not.toContain('AI 인사이트 알림');
      expect(windowPrinted).toBe(0);
      await expect(modal).toBeVisible();
    });

    /**
     * 회귀: WD-351 — 휴대폰 폭에서 버튼 묶음은 줄지 않고 제목 쪽만 줄어, 머리의 「리포트 #3」과 시각 「… 전」이
     * 단어 중간에서 두 줄로 쪼개졌다. 제목·상태 배지·시각은 한 줄(한 줄 높이)이고 버튼 4개는 창 안에 다 보여야 한다.
     * 자리가 모자라면 덜 중요한 시각만 말줄임되고 제목은 잘리지 않는다.
     */
    for (const width of [375, 390]) {
      test(`휴대폰 폭(${width}px)에서 창 머리의 제목·상태·시각이 한 줄로 보이고 버튼이 창 안에 있다 (WD-351)`, { tag: '@layout' }, async ({
        authenticatedPage: page,
      }) => {
        await page.setViewportSize({ width, height: 800 });
        const modal = await openReportModal(page);
        const title = modal.getByRole('heading', { name: /리포트 #3/ });
        const badge = modal.getByText('완료', { exact: true });
        const time = modal.getByText(/^(\d+(분|시간|일)|방금) 전$/);

        // 한 줄인지 — 글자 범위의 줄 상자(top 이 다른 것) 수를 센다. 줄바꿈되면 2 이상이 된다
        for (const el of [title, badge, time]) {
          await expect(el).toBeVisible();
          const lines = await el.evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
          });
          expect(lines).toBe(1);
        }
        // 시각은 말줄임되더라도 사라지지 않는다(폭 > 0)
        expect((await time.boundingBox())!.width).toBeGreaterThan(0);
        // 제목은 한 줄 그대로(말줄임 없이) 「리포트 #3」 전체가 보인다
        expect(await title.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

        // 인쇄·PDF·새 탭·닫기 버튼이 모두 창 안(오른쪽 끝 이내)에 있다
        const modalBox = (await modal.boundingBox())!;
        const titleBox = (await title.boundingBox())!;
        for (const name of ['인쇄', 'PDF 다운로드', '새 탭에서 열기', '닫기']) {
          const button = modal.locator(`[title="${name}"]`);
          await expect(button).toBeVisible();
          const box = (await button.boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(modalBox.x + modalBox.width);
          // 버튼이 제목 위에 겹치지 않는다
          expect(box.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width);
        }
      });
    }
  });
});

/** HTML 본문을 가진 리포트 창을 열고 본문(h1)이 그려질 때까지 기다린다 */
async function openHtmlReportModal(page: Page, html = '<html><body><h1>HTML 리포트 본문</h1></body></html>') {
  const modal = await openReportModal(page, html);
  const frame = page.frameLocator('iframe[title="리포트"]');
  await expect(frame.getByRole('heading', { name: 'HTML 리포트 본문' })).toBeVisible();
  return { modal, frame };
}

/**
 * WD-1747: HTML 리포트 본문은 sandbox iframe 이라, 본문을 눌러 초점이 그 안에 가면 keydown 이 바깥 문서로 오지 않아
 * Esc 로 리포트 창이 닫히지 않았다. 실제 초점 이동·자동 반복·sandbox 는 happy-dom 이 재지 못해 E2E 로 지킨다.
 */
test.describe('알림 패널에서 연 HTML 리포트 창 — Esc (WD-1747)', () => {
  /** 본문 글자를 눌러 초점을 iframe 안으로 옮긴다 */
  async function clickReportBody(page: Page, frame: FrameLocator) {
    await frame.getByRole('heading', { name: 'HTML 리포트 본문' }).click();
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME');
  }

  test('본문을 누른 뒤 Esc 한 번에 리포트 창만 닫히고 초점이 「리포트 보기」로 돌아간다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const { modal, frame } = await openHtmlReportModal(page);
    await clickReportBody(page, frame);

    await page.keyboard.press('Escape');

    await expect(modal).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'AI 인사이트 알림' })).toBeVisible();
    await expect(page.getByRole('button', { name: '리포트 보기' })).toBeFocused();
  });

  test('본문을 누른 뒤 Esc 를 길게 눌러도 리포트 창 한 겹만 닫힌다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { modal, frame } = await openHtmlReportModal(page);
    await clickReportBody(page, frame);

    // 2번째부터의 keydown 은 자동 반복(repeat)이다
    for (let i = 0; i < 4; i += 1) await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');

    await expect(modal).toHaveCount(0);
    await expect(page.getByRole('button', { name: '리포트 보기' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'AI 인사이트 알림' })).toBeVisible();
  });

  test('리포트 안의 스크립트는 여전히 실행되지 않는다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    const { frame } = await openHtmlReportModal(
      page,
      `<html><body><h1>HTML 리포트 본문</h1><script>document.body.dataset.ran='1'</script>` +
        `<img src="data:image/png;base64,AAAA" alt="깨진 그림" onerror="document.body.dataset.ran='1'"></body></html>`,
    );
    // 그림 오류가 이미 난 뒤에 확인해야 onerror 가 막혔다고 말할 수 있다
    await expect
      .poll(() => frame.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 0))
      .toBe(true);

    await expect(frame.locator('body')).not.toHaveAttribute('data-ran');
  });
});

/**
 * WD-1775: srcdoc 문서의 기준 주소는 앱 주소라, 리포트 안 링크를 누르면 iframe 이 이동해 리포트가 사라졌다.
 * 실제 새 탭(팝업 허용·opener)·스크롤은 happy-dom 이 재지 못해 E2E 로 지킨다.
 */
test.describe('알림 패널에서 연 HTML 리포트 창 — 링크 (WD-1775)', () => {
  // 실제 외부 사이트에 가지 않게 가짜 응답을 준다
  test.beforeEach(async ({ context }) => {
    await context.route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<p>외부</p>' }));
  });

  test('외부 링크는 새 탭으로 열리고 리포트는 남는다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    const { modal, frame } = await openHtmlReportModal(
      page,
      '<html><body><h1>HTML 리포트 본문</h1><a href="https://example.com/">외부 문서</a></body></html>',
    );
    const popup = page.context().waitForEvent('page');

    await frame.getByRole('link', { name: '외부 문서' }).click();

    const tab = await popup;
    await expect(tab).toHaveURL('https://example.com/');
    expect(await tab.evaluate(() => window.opener)).toBeNull();
    await expect(frame.getByRole('heading', { name: 'HTML 리포트 본문' })).toBeVisible();
    await tab.close();
    // 링크를 누르며 초점이 본문에 있었어도 Esc 한 번에 리포트 창만 닫힌다
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'AI 인사이트 알림' })).toBeVisible();
  });

  test('그림을 아직 받는 중(load 전)에 눌러도 외부 링크는 새 탭으로 열리고 리포트는 남는다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    // 응답하지 않는 그림 — iframe 의 load 가 오지 않는다
    await page.context().route('https://slow.example/**', () => {});
    const { frame } = await openHtmlReportModal(
      page,
      '<html><body><h1>HTML 리포트 본문</h1><a href="https://example.com/">외부 문서</a><img src="https://slow.example/a.png" alt="느린 그림"></body></html>',
    );
    expect(await frame.locator('body').evaluate((b) => b.ownerDocument.readyState)).not.toBe('complete');
    const popup = page.context().waitForEvent('page');

    await frame.getByRole('link', { name: '외부 문서' }).click();

    await expect(await popup).toHaveURL('https://example.com/');
    await expect(frame.getByRole('heading', { name: 'HTML 리포트 본문' })).toBeVisible();
  });

  test('목차 링크는 리포트 안의 그 자리로 스크롤한다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { frame } = await openHtmlReportModal(
      page,
      '<html><body><h1>HTML 리포트 본문</h1><a href="#detail">상세로</a>' +
        '<div style="height:3000px"></div><h2 id="detail">상세 내역</h2><div style="height:1000px"></div></body></html>',
    );
    const detail = frame.getByRole('heading', { name: '상세 내역' });
    await expect(detail).not.toBeInViewport();
    const pages = page.context().pages().length;

    await frame.getByRole('link', { name: '상세로' }).click();

    await expect(detail).toBeInViewport();
    // iframe 이 다른 문서(앱 화면)로 바뀌지 않았다
    await expect(frame.getByRole('heading', { name: 'HTML 리포트 본문' })).toBeAttached();
    expect(page.context().pages()).toHaveLength(pages);
  });

  // 어떤 요소가 스스로 초점을 받는지는 happy-dom 이 실제와 다르게 답한다
  test('목차로 간 제목은 초점을 받고, 목차로 간 링크는 Tab 순서에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { frame } = await openHtmlReportModal(
      page,
      '<html><body><h1>HTML 리포트 본문</h1><a href="#detail">상세로</a> <a href="#ref">참고로</a>' +
        '<h2 id="detail">상세 내역</h2><button>앞 버튼</button><a id="ref" href="https://example.com/">참고 문헌</a></body></html>',
    );
    const ref = frame.getByRole('link', { name: '참고 문헌' });

    await frame.getByRole('link', { name: '상세로' }).click();
    await expect(frame.getByRole('heading', { name: '상세 내역' })).toBeFocused();

    await frame.getByRole('link', { name: '참고로' }).click();
    await expect(ref).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(frame.getByRole('button', { name: '앞 버튼' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(ref).toBeFocused();
  });

  test('저장하지 않은 편집이 있어도 메일 링크가 이탈 확인을 띄우지 않는다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    // window.open 을 바꾸므로 앱 이어 쓰기(E2E_REUSE_APP)에서 문서를 새로 열게 한다
    markReusedPageDirty(page);
    const { frame } = await openHtmlReportModal(
      page,
      '<html><body><h1>HTML 리포트 본문</h1><a href="mailto:a@example.com">메일</a></body></html>',
    );
    // 편집 화면의 미저장 가드를 흉내 낸다 — 이탈을 막고, 불린 횟수를 남긴다. 메일 앱이 없는 시험 브라우저는 새 탭 이벤트를
    // 내지 않으므로, 열기를 부른 것도 함께 남겨 기다린다(원래 window.open 은 그대로 부른다)
    await page.evaluate(() => {
      document.documentElement.dataset.unloads = '0';
      const open = window.open.bind(window);
      window.open = (...args) => {
        document.documentElement.dataset.opened = String(args[0]);
        return open(...args);
      };
      window.addEventListener('beforeunload', (e) => {
        document.documentElement.dataset.unloads = String(Number(document.documentElement.dataset.unloads) + 1);
        e.preventDefault();
      });
    });

    await frame.getByRole('link', { name: '메일' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-opened', 'mailto:a@example.com');
    // beforeunload 는 열기 뒤 비동기로 온다 — 올 틈을 준 뒤 센다
    await page.waitForTimeout(500);

    expect(await page.evaluate(() => document.documentElement.dataset.unloads)).toBe('0');
    await expect(frame.getByRole('heading', { name: 'HTML 리포트 본문' })).toBeVisible();
  });
});
