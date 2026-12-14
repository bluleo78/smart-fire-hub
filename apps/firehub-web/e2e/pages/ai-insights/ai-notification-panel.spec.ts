import type { Page } from '@playwright/test';

import { createJobExecution, createMessage } from '../../factories/ai-insight.factory';
import { setupNotificationPanelMocks } from '../../fixtures/ai-insight.fixture';
import { setupJobListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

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
    async function openReportModal(page: Page) {
      await setupNotificationPanelMocks(page, [
        createMessage({ jobId: 1, executionId: 3, title: '마크다운 리포트', read: false }),
      ]);
      await setupJobListMocks(page);
      await mockApi(
        page,
        'GET',
        '/api/v1/proactive/jobs/1/executions/3',
        createJobExecution({ id: 3, jobId: 1, status: 'COMPLETED', result: { summary: '이번 주 화재 출동 12건' } }),
      );
      await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions/3/html', null);

      await page.goto('/ai-insights/jobs');
      await page.getByRole('button', { name: /AI 인사이트 알림/ }).click();
      await page.getByRole('button', { name: /마크다운 리포트/ }).click();
      await page.getByRole('button', { name: '리포트 보기' }).click();
      const modal = page.getByRole('dialog', { name: /리포트 #3/ });
      await expect(modal.getByText('이번 주 화재 출동 12건')).toBeVisible();
      return modal;
    }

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
