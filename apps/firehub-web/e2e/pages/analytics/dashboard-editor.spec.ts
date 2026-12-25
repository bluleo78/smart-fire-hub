import { createDashboard, createWidget } from '../../factories/analytics.factory';
import { setupDashboardEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { waitForGridSettled, waitTwoFrames } from '../../fixtures/frames';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';

/**
 * 대시보드 에디터 페이지 E2E 테스트 (WD-1437)
 * - 보기·편집 전환, 404·잘못된 id 안내, 「←」 이동은 vitest(DashboardEditorPage.test.tsx)로 옮기고,
 *   화면당 1건인 대표 정상 흐름(라우트 → 페이지 → API → 화면)만 남겼다.
 */
test.describe('대시보드 에디터 페이지', () => {
  test('대시보드 로드 시 이름이 툴바에 표시되고 위젯이 그려진다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // 대시보드 ID=1 관련 API 모킹
    await setupDashboardEditorMocks(page, 1);

    await page.goto('/analytics/dashboards/1');

    // 대시보드 이름이 툴바에 표시되는지 확인 (팩토리 기본값: '테스트 대시보드')
    await expect(page.getByRole('heading', { name: '테스트 대시보드' })).toBeVisible();

    // 위젯이 렌더링되는지 확인
    // createDashboard 기본값: widgets[0].chartName = '테스트 차트'
    // setupDashboardEditorMocks의 /data 응답에서 chartName: '테스트 차트'가 포함됨
    await expect(page.getByText('테스트 차트', { exact: true })).toBeVisible();
  });

  test('키보드로 「편집」·「완료」를 눌러도 초점이 바뀐 자리의 버튼에 남고, 누르고 있는 Enter 는 다시 실행되지 않는다 (WD-1978)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDashboardEditorMocks(page, 1);
    // 저장 응답을 풀어 줄 때까지 붙잡아 「저장 중」의 초점을 본다
    const held = await holdApi(page, 'PUT', '/api/v1/analytics/dashboards/1/widgets/1', 200, {});
    await page.goto('/analytics/dashboards/1');
    await expect(page.getByText('테스트 차트', { exact: true })).toBeVisible();

    const toolbar = page.getByTestId('dashboard-toolbar');
    const edit = toolbar.getByRole('button', { name: '편집', exact: true });
    const addChart = toolbar.getByRole('button', { name: '차트 추가' });
    const done = toolbar.getByRole('button', { name: '완료' });

    // up 없이 눌러 둔다 — 두 번째부터의 down 은 자동 반복(event.repeat)이다
    await edit.focus();
    await page.keyboard.down('Enter');
    await expect(addChart).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    // 반복 키의 결과가 그려질 틈 — 곧바로 보면 「열리지 않음」이 저절로 통과한다
    await waitTwoFrames(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.keyboard.up('Enter');

    // 위젯을 키보드로 옮겨 저장할 배치를 만든다
    await waitForGridSettled(page);
    await page.getByRole('button', { name: '「테스트 차트」 위젯 이동·크기 조절' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('dashboard-layout-announcement')).toContainText('위치 2열 1행');

    await done.focus();
    await page.keyboard.down('Enter');
    await expect(done).toHaveAttribute('aria-disabled', 'true');
    await expect(done).toBeFocused();
    await page.keyboard.down('Enter');
    await expectSingleHeldRequest(() => held.requests.length);
    held.release();

    await expect(edit).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await waitTwoFrames(page);
    await expect(done).toHaveCount(0);
    await expect(edit).toBeFocused();
    await page.keyboard.up('Enter');
    expect(held.requests).toHaveLength(1);
  });

  test('키보드로 위젯을 지우면 옆 위젯의 삭제 버튼, 남은 위젯이 없으면 「차트 추가」에 초점이 남는다 (WD-1978)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDashboardEditorMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({
      id: 1,
      widgets: [
        createWidget({ id: 1, chartName: '첫째 차트', positionX: 0 }),
        createWidget({ id: 2, chartName: '둘째 차트', positionX: 6 }),
      ],
    }));
    await mockApi(page, 'DELETE', '/api/v1/analytics/dashboards/1/widgets/1', null, { status: 204 });
    await mockApi(page, 'DELETE', '/api/v1/analytics/dashboards/1/widgets/2', null, { status: 204 });
    await page.goto('/analytics/dashboards/1');
    const toolbar = page.getByTestId('dashboard-toolbar');
    await toolbar.getByRole('button', { name: '편집', exact: true }).click();

    const removeOf = (name: string) =>
      page.locator('.react-grid-item', { hasText: name }).getByRole('button', { name: '위젯 제거' });
    const confirm = page.getByRole('alertdialog').getByRole('button', { name: '삭제' });

    await removeOf('첫째 차트').focus();
    await page.keyboard.press('Enter');
    await confirm.focus();
    // up 없이 눌러 둔다 — 이어지는 down 은 자동 반복이라, 옮겨 간 삭제 버튼이 다시 눌리면 안 된다
    await page.keyboard.down('Enter');
    await expect(removeOf('둘째 차트')).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await waitTwoFrames(page);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await page.keyboard.up('Enter');

    await page.keyboard.press('Enter');
    await confirm.focus();
    await page.keyboard.press('Enter');
    await expect(toolbar.getByRole('button', { name: '차트 추가' })).toBeFocused();
  });

  test('늦게 끝난 삭제의 옆 위젯도 이미 지워졌으면 「차트 추가」에 초점이 남는다 (WD-1978)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDashboardEditorMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({
      id: 1,
      widgets: [
        createWidget({ id: 1, chartName: '첫째 차트', positionX: 0 }),
        createWidget({ id: 2, chartName: '둘째 차트', positionX: 6 }),
      ],
    }));
    // 첫 삭제의 응답은 붙잡아, 그사이 옆 위젯(첫 삭제의 초점 후보)을 지운다
    const held = await holdApi(page, 'DELETE', '/api/v1/analytics/dashboards/1/widgets/1', 204, null);
    await mockApi(page, 'DELETE', '/api/v1/analytics/dashboards/1/widgets/2', null, { status: 204 });
    await page.goto('/analytics/dashboards/1');
    const toolbar = page.getByTestId('dashboard-toolbar');
    await toolbar.getByRole('button', { name: '편집', exact: true }).click();

    const confirm = page.getByRole('alertdialog').getByRole('button', { name: '삭제' });
    for (const name of ['첫째 차트', '둘째 차트']) {
      await page.locator('.react-grid-item', { hasText: name }).getByRole('button', { name: '위젯 제거' }).focus();
      await page.keyboard.press('Enter');
      await confirm.focus();
      await page.keyboard.press('Enter');
    }
    await expect(page.locator('.react-grid-item', { hasText: '둘째 차트' })).toHaveCount(0);
    held.release();
    await expect(page.locator('.react-grid-item')).toHaveCount(0);
    await expect(toolbar.getByRole('button', { name: '차트 추가' })).toBeFocused();
  });
});
