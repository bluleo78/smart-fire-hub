import { createQueryResult } from '../../factories/analytics.factory';
import { setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { waitTwoFrames } from '../../fixtures/frames';

/**
 * 차트 빌더 미리보기 memo E2E (WD-821·WD-826)
 *
 * 미리보기는 같은 입력이면 다시 그리지 않는 MemoChartRenderer 를 쓴다.
 * WD-1437: 「저장 대화상자를 열고 닫아도 미리보기가 남는다」·「차트 종류·Y축을 바꾸면 새 설정으로 갱신된다」는 vitest
 * (ChartBuilderPage.run.test.tsx)로 옮겼다(memo 가 과해 갱신을 놓치는 결함 주입으로 깨짐을 확인).
 * 이 파일에는 「저장 대화상자에서 이름을 입력해도 미리보기 DOM 이 한 번도 바뀌지 않는다」만 남는다 — memo 를 빼는 결함을 주입해도
 * vitest(happy-dom)에서는 깨지지 않아(페이지가 다시 그려지지 않는 구조라 거짓 통과) 실제 브라우저의 DOM 변경 관찰(@layout)로 지킨다.
 */

/** 숫자 컬럼이 둘(매출·비용)인 결과로 쿼리 실행 모킹 후 미리보기가 그려질 때까지 진행한다 */
async function renderBarPreview(page: import('@playwright/test').Page) {
  await setupNewChartBuilderMocks(page);
  await mockApi(
    page,
    'POST',
    '/api/v1/analytics/queries/1/execute',
    createQueryResult({
      columns: ['지역', '매출', '비용'],
      rows: [
        { 지역: '서울지역', 매출: 100, 비용: 30 },
        { 지역: '부산지역', 매출: 200, 비용: 60 },
      ],
      totalRows: 2,
    }),
  );
  await page.goto('/analytics/charts/new');
  await page.getByRole('combobox', { name: '저장된 쿼리' }).click();
  await page.getByRole('option', { name: '저장 쿼리 1' }).click();
  await page.getByRole('button', { name: '쿼리 실행' }).click();
  await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
  // 실행하면 컬럼 구성에 맞춰 차트 종류가 자동 추천된다(여기서는 산점도) — 막대로 못박아 시작점을 고정한다
  await page.getByRole('group', { name: '차트 타입' }).getByRole('button', { name: '막대 차트' }).click();
  // 자동 추천 축은 결과 컬럼 구성에 따라 달라지므로 X축을 지역으로 못박는다 — 막대·눈금이 항상 같은 모양으로 그려지게 한다
  await page.getByRole('combobox', { name: 'X축' }).click();
  await page.getByRole('option', { name: '지역', exact: true }).click();
  // 막대가 실제로 그려진 뒤부터 비교한다
  await expect(page.locator('.recharts-surface').first()).toBeVisible();
  await expect(page.locator('.recharts-bar-rectangle').first()).toBeVisible();
}

test.describe('차트 빌더 미리보기 — 저장 대화상자 입력 (WD-826)', () => {
  test('저장 대화상자에서 이름을 입력해도 미리보기가 다시 그려지지 않는다 (WD-826)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await renderBarPreview(page);
    const preview = page.getByTestId('chart-builder-preview');
    await expect(preview.locator('.recharts-bar-rectangle').first()).toBeVisible();
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // 진입 애니메이션 등이 가라앉을 때까지 — 미리보기 하위 트리의 모든 변경(속성·자식·글자)을 세다가 300ms 동안 늘지 않으면 가라앉은 것으로 보고 0 으로 되돌린다
    await preview.evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          const w = window as unknown as { __previewMutations: number };
          w.__previewMutations = 0;
          let timer = setTimeout(() => resolve(), 300);
          new MutationObserver((records) => {
            w.__previewMutations += records.length;
            clearTimeout(timer);
            timer = setTimeout(() => {
              w.__previewMutations = 0;
              resolve();
            }, 300);
          }).observe(el, { subtree: true, attributes: true, childList: true, characterData: true });
        }),
    );
    await page.evaluate(() => {
      (window as unknown as { __previewMutations: number }).__previewMutations = 0;
    });

    // 이름 입력은 saveForm.name 을 글자마다 바꾼다 — 접근 이름(figure aria-label)과 차트가 그대로여야 한다
    await dialog.getByLabel('이름').fill('입력 중인 이름');
    // 입력이 렌더로 반영될 두 프레임을 기다린 뒤 변경이 없었음을 본다
    await waitTwoFrames(page);
    expect(await page.evaluate(() => (window as unknown as { __previewMutations: number }).__previewMutations)).toBe(0);
  });
});
