import type { Page } from '@playwright/test';

import { createChart, createQueryResult } from '../../factories/analytics.factory';
import {
  setupChartBuilderMocks,
  setupNewChartBuilderMocks,
} from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 차트 빌더 「미저장 변경사항」 회귀 (WD-1191)
 * - 타입을 왔다 갔다 해 설정이 그대로면 표시가 남았다 — 저장할 게 없는 화면에서 사용자가 막힌다.
 * - 깨끗한 상태에서는 브라우저 떠나기 확인도 뜨지 않고, 실제 축 설정을 바꾸면 표시가 다시 떠야 한다.
 * - 모킹·셀렉터는 chart-builder.spec · dashboard-chart-unsaved-guard.spec 의 것을 그대로 재사용한다.
 */

/** 떠나기 확인(beforeunload) 이벤트를 직접 발생시켜, 가드가 브라우저 확인창을 막는지(=dirty 인지) 돌려준다 */
async function beforeUnloadPrevented(page: Page) {
  return page.evaluate(() => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
}

test('차트 타입을 왔다 갔다 해도 미저장 표시가 남지 않는다 (WD-1191)', async ({ authenticatedPage: page }) => {
  await setupChartBuilderMocks(page, 1);
  // 브라우저 이동 확인용 차트 목록 · 축 설정 변경용 쿼리 실행 결과
  await mockApi(page, 'GET', '/api/v1/analytics/charts', {
    content: [],
    page: 0,
    size: 20,
    totalElements: 0,
    totalPages: 0,
  });
  await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());

  // 브라우저 떠나기 확인(네이티브) 창을 세 둔다 — 뜨면 실패로 잡는다
  const nativeDialogs: string[] = [];
  page.on('dialog', (dialog) => {
    nativeDialogs.push(dialog.message());
    // 떠나기를 거부하면 이동 자체가 취소되므로 진행시킨다(위 목록이 먼저 걸린다)
    void dialog.accept();
  });

  await page.goto('/analytics/charts/1');
  await expect(page.getByText('테스트 차트')).toBeVisible();
  await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

  // 타입 왕복 — 쿼리를 실행하지 않아 축 설정은 그대로다. 왕복 뒤에는 표시가 남지 않아야 한다(WD-1191)
  await page.getByRole('button', { name: '히스토그램' }).click();
  await expect(page.getByText('미저장 변경사항')).toBeVisible();
  await page.getByRole('button', { name: '막대 차트' }).click();
  await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

  // 깨끗한 상태라 브라우저 떠나기 확인(새로고침·탭 닫기)도 막지 않는다
  expect(await beforeUnloadPrevented(page)).toBe(false);

  // 브라우저 이동 — 확인 창 없이 목록으로 간다(앱 안 이탈 다이얼로그 문구 단언은 page.goto 후라 애초에 0 이라 무의미 — 리뷰 Minor 1, 네이티브 수집이 실질 판정)
  await page.goto('/analytics/charts');
  await expect(page).toHaveURL('/analytics/charts');
  expect(nativeDialogs).toEqual([]);

  // 다시 편집으로 들어가 축 설정을 바꾸면 표시가 다시 뜬다 — 끄는 방식이 표시 자체를 막는 게 아니라 기준과 비교할 뿐임을 본다
  await page.goto('/analytics/charts/1');
  await expect(page.getByText('테스트 차트')).toBeVisible();
  await page.getByRole('button', { name: '쿼리 실행' }).click();
  await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
  await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

  await page.getByRole('combobox', { name: 'X축' }).click();
  await page.getByRole('option', { name: 'id', exact: true }).click();
  await expect(page.getByText('미저장 변경사항')).toBeVisible();
});

test('신규 차트 쿼리 실행(자동 추천) 뒤 타입을 왔다 갔다 해도 미저장 표시가 남지 않는다 (WD-1191)', async ({
  authenticatedPage: page,
}) => {
  await setupNewChartBuilderMocks(page);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', {
    content: [],
    page: 0,
    size: 20,
    totalElements: 0,
    totalPages: 0,
  });
  // 실행 결과 — 수치 2개·범주 1개라 recommendChartType 이 SCATTER 를 추천한다
  await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());

  // 쿼리를 미리 골라 둔 상태(?queryId=1)에서 실행한다 — 쿼리 선택 자체는 별도의 미저장 변경이라
  // 표시가 뜨는 것이 옳고, 이 테스트가 보는 것은 자동 추천이 만든 chartType·config 의 기준 여부다.
  await page.goto('/analytics/charts/new?queryId=1');
  await page.getByRole('button', { name: '쿼리 실행' }).click();
  await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
  // 자동 추천은 표시를 켜지 않고 그 상태를 기준으로 잡는다
  await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

  // 추천(SCATTER) → 막대 → 다시 추천으로 왕복 — 추천 상태가 기준이라 표시가 남지 않는다(리뷰 지적 1)
  await page.getByRole('button', { name: '막대 차트' }).click();
  await expect(page.getByText('미저장 변경사항')).toBeVisible();
  await page.getByRole('button', { name: '산점도' }).click();
  await expect(page.getByText('미저장 변경사항')).not.toBeVisible();
  expect(await beforeUnloadPrevented(page)).toBe(false);
});

test('저장 창에서 이름을 고치고 취소해도 타입 왕복 후 미저장 표시가 남지 않는다 (WD-1191)', async ({
  authenticatedPage: page,
}) => {
  await setupChartBuilderMocks(page, 1);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', {
    content: [],
    page: 0,
    size: 20,
    totalElements: 0,
    totalPages: 0,
  });

  await page.goto('/analytics/charts/1');
  await expect(page.getByText('테스트 차트')).toBeVisible();
  await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

  // 저장 창에서 이름을 바꾼 뒤 취소 — 저장하지 않았으므로 기준은 그대로여야 한다(리뷰 지적 2)
  await page.getByRole('button', { name: '저장', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('이름').fill('바꾼 이름');
  await dialog.getByRole('button', { name: '취소' }).click();
  await expect(dialog).not.toBeVisible();

  // 타입 왕복 — 취소로 바꾼 이름이 기준을 어긋나게 하지 않아 표시가 사라진다
  await page.getByRole('button', { name: '히스토그램' }).click();
  await expect(page.getByText('미저장 변경사항')).toBeVisible();
  await page.getByRole('button', { name: '막대 차트' }).click();
  await expect(page.getByText('미저장 변경사항')).not.toBeVisible();
  expect(await beforeUnloadPrevented(page)).toBe(false);

  // 다시 저장 창을 열면 취소한 이름이 아니라 저장된 이름으로 채워지고, 저장하면 저장된 내용 그대로 보낸다
  let putBody: unknown;
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts/1',
    (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      putBody = route.request().postDataJSON();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(createChart({ updatedAt: '2024-01-02T00:00:00Z' })),
      });
    },
  );
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await expect(dialog.getByLabel('이름')).toHaveValue('테스트 차트');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(putBody).toMatchObject({
    name: '테스트 차트',
    chartType: 'BAR',
    config: { xAxis: 'name', yAxis: ['value'] },
  });
});

test('신규 차트에서 저장 창에 쓴 이름은 취소해도 다음에 열 때 남는다 (WD-1191 리뷰)', async ({
  authenticatedPage: page,
}) => {
  await setupNewChartBuilderMocks(page);
  await page.goto('/analytics/charts/new?queryId=1');

  // 실수로 창을 닫아도 쓰던 이름·설명을 잃지 않는다 — 미저장 판정에서 저장 창 입력을 빼 되돌릴 필요가 없다
  await page.getByRole('button', { name: '저장', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('이름')).toHaveValue('새 차트');
  await dialog.getByLabel('이름').fill('지역별 매출');
  await dialog.getByRole('button', { name: '취소' }).click();
  await expect(dialog).not.toBeVisible();

  await page.getByRole('button', { name: '저장', exact: true }).click();
  await expect(dialog.getByLabel('이름')).toHaveValue('지역별 매출');
});

test('dirty 상태에서 같은 경로·다른 검색 링크를 누르면 이탈 확인이 뜨고, 취소하면 편집이 남는다 (WD-1377 리뷰 1)', async ({
  authenticatedPage: page,
}) => {
  await setupNewChartBuilderMocks(page);
  await page.goto('/analytics/charts/new?queryId=1');
  await expect(page.getByRole('combobox', { name: '저장된 쿼리' })).toHaveText('저장 쿼리 1');

  // 차트 타입을 기본값(BAR)에서 바꿔 「미저장 변경사항」 표시를 띄운다 — 같은 타입 재클릭은
  // markDirty(if (type !== chartType))에 안 걸려 표시 자체가 안 뜬다(WD-1377 리뷰 1).
  await page.getByRole('button', { name: '히스토그램' }).click();
  await expect(page.getByText('미저장 변경사항')).toBeVisible();

  // 앱 안에는 아직 같은 경로 링크가 없어 문서 capture 핸들러를 그대로 태우기 어렵다 —
  // body 에 직접 주입한다(WD-1377 리뷰 1 · 지적 1 + 5-②: <a> 클릭 경로로만 검증 가능).
  await page.evaluate(() => {
    const a = document.createElement('a');
    a.href = '/analytics/charts/new?queryId=2';
    a.id = 'wd1377-same-path';
    a.textContent = '쿼리 2';
    document.body.appendChild(a);
  });

  // 같은 pathname·다른 search 링크 → 이탈 확인이 뜨고 주소는 그대로여야 한다
  await page.locator('#wd1377-same-path').click();
  const alert = page.getByRole('alertdialog');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('저장하지 않은 변경사항');
  await expect(page).toHaveURL('/analytics/charts/new?queryId=1');

  // 취소하면 편집이 남는다 — 주소 유지 + 미저장 표시 그대로
  await alert.getByRole('button', { name: '취소' }).click();
  await expect(page).toHaveURL('/analytics/charts/new?queryId=1');
  await expect(page.getByText('미저장 변경사항')).toBeVisible();

  // 다시 클릭해 이탈을 확정하면 검색이 바뀌고(래퍼가 다시 마운트) 편집은 버려진다
  await page.locator('#wd1377-same-path').click();
  await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();
  await expect(page).toHaveURL('/analytics/charts/new?queryId=2');
  await expect(page.getByText('미저장 변경사항')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '저장된 쿼리' })).toHaveText('저장 쿼리 2');
});
