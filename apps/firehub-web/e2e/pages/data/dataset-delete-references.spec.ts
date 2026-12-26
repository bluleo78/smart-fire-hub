import { createDatasetReferences } from '../../factories/dataset.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, mockDatasetReferences, setupDatasetMocks } from '../../fixtures/dataset.fixture';
import { expectDialogWithinViewportHeight } from '../../fixtures/dialog.fixture';

// 생성·수정·삭제 진입점은 권한이 있을 때만 보인다(WD-144) — 기본 인증 fixture 는 권한이 비어 있으므로 쓰기 흐름을 검증하는 이 spec 은
// 데이터셋 쓰기 권한(dataset:write·dataset:delete 포함)을 준다. 조회 전용 노출은 dataset-list-permissions.spec.ts 가 검증한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * WD-143: 데이터셋 삭제 확인 창이 "이 데이터셋을 쓰는 곳"을 보여 준다.
 * 파이프라인 입력으로 쓰이는 데이터셋을 지우면 입력 연결(pipeline_step_input)이 CASCADE 로 조용히 빠지고, 대시보드 위젯은 원본을 잃는다.
 * 창을 열 때 GET /datasets/{id}/references 를 불러 쓰는 곳을 알리고 확인받는다 — 막지는 않는다(출력 데이터셋은 서버가 409 로 막는다).
 * WD-1436: 종류별 목록·링크, 로딩 중 삭제 버튼 꺼짐, 없음·조회 실패 안내 4건은 vitest(DatasetListPage.test.tsx)로 옮겼다.
 * 여기에는 링크 이동 뒤 body 잠금 해제(@flow)와 낮은 뷰포트 스크롤(@layout)만 남는다.
 */
test.describe('데이터셋 삭제 — 쓰는 곳 안내 (WD-143)', () => {
  /** 목록에서 '데이터셋 1' 행의 휴지통을 눌러 확인 창을 연다. */
  async function openDeleteDialog(page: import('@playwright/test').Page) {
    await page.goto('/data/datasets');
    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();
    await page.getByRole('row', { name: /데이터셋 1/ }).getByRole('button', { name: '삭제' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test('창 안의 이름 링크를 누르면 그 화면으로 이동하고 창·오버레이가 남지 않는다', { tag: '@flow' }, async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await mockDatasetReferences(page, createDatasetReferences({ pipelines: [{ id: 10, name: '일일 적재' }] }));

    const dialog = await openDeleteDialog(page);
    await dialog.getByRole('link', { name: '일일 적재' }).click();

    await expect(page).toHaveURL(/\/pipelines\/10$/);
    // 열린 채 라우트가 바뀌어 창이 언마운트돼도 Radix 의 스크롤 잠금·포인터 차단이 body 에 남지 않아야 한다
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).not.toBe('none');
  });

  /**
   * WD-1123: 낮은 뷰포트(360px)에서도 확인 창이 뷰포트 안에 머물고, 안쪽에서 스크롤해 「삭제」 버튼에 닿는다.
   * - 참조 목록이 길어 AlertDialogContent 높이가 뷰포트를 넘으면 위·아래가 잘려 삭제 버튼에 닿을 수 없었다.
   * - 클래스 존재는 단위 테스트(src/components/ui/alert-dialog.test.tsx)가 고정한다 — 여기서는 좌표·스크롤·클릭을 실제 브라우저에서 직접 잰다.
   */
  test('낮은 뷰포트에서도 확인 창이 뷰포트 안에 머물고 스크롤해 삭제 버튼에 닿는다 (WD-1123)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 375, height: 360 });
    await setupDatasetMocks(page);
    await mockDatasetReferences(
      page,
      createDatasetReferences({
        pipelines: [
          { id: 10, name: '일일 적재' },
          { id: 11, name: '주간 집계' },
          { id: 12, name: '월간 보고' },
          { id: 13, name: '연간 정산' },
        ],
        dashboards: [{ id: 20, name: '영업 현황' }],
        hiddenDashboardCount: 2,
        proactiveJobs: [{ id: 30, name: '아침 브리핑' }],
        triggers: [{ id: 40, name: '변경 감지', pipelineId: 10, pipelineName: '일일 적재' }],
        savedQueries: [{ id: 50, name: '시설별 건수' }],
        hiddenSavedQueryCount: 1,
        charts: [{ id: 60, name: '시설 막대' }],
        hiddenChartCount: 1,
      }),
    );
    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/datasets/1', {}, { capture: true });

    const dialog = await openDeleteDialog(page);
    await expect(dialog.getByTestId('dataset-references')).toBeVisible();

    // 1) 뷰포트 안 정렬 — 열림 애니메이션(zoom-in-95)이 끝난 뒤 잰다(진행 중엔 95% 로 줄어든 박스라 단언이 느슨해진다).
    await expectDialogWithinViewportHeight(page, dialog);

    // 2) 대화상자 자체가 세로 스크롤 컨테이너다 — 내용이 높이 제한보다 커야 한다.
    const scroll = await dialog.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);

    // 3) 끝까지 내리면 「삭제」 버튼이 뷰포트 안에 들어오고, 눌러 DELETE 가 나간다.
    await dialog.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const confirm = dialog.getByRole('button', { name: '삭제' });
    // WD-1140: 좌표 산수 대신 버튼이 뷰포트 안에 온전히 보이는지 직접 단언한다.
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await confirm.click();
    const req = await deleteCapture.waitForRequest();
    expect(req.url.pathname).toBe('/api/v1/datasets/1');
  });

  /**
   * WD-1819: 좁은 화면(390px)에서 「쓰는 곳」·AI 검수 대기 두 상자가 함께 떠도 창이 가로로 넘치지 않는다.
   * 문구·링크·삭제 동작은 vitest(DatasetListPage.test.tsx)가 본다.
   */
  test('좁은 화면에서 두 안내 상자가 가로로 넘치지 않는다 (WD-1819)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupDatasetMocks(page);
    await mockDatasetReferences(
      page,
      createDatasetReferences({ pipelines: [{ id: 10, name: '일일 적재' }], pendingReviewItemCount: 3 }),
    );

    const dialog = await openDeleteDialog(page);
    const banners = [dialog.getByTestId('dataset-references'), dialog.getByTestId('dataset-pending-review')];
    for (const box of banners) await expect(box).toBeVisible();

    await expectDialogWithinViewportHeight(page, dialog);
    for (const target of [dialog, ...banners]) {
      const { scrollWidth, clientWidth } = await target.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    }
    const rect = await dialog.boundingBox();
    expect(rect!.x).toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
  });
});
