import type { Page } from '@playwright/test';

import { createPipeline, createPipelines } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectBackdropClickStaysOnList } from '../../fixtures/dialog.fixture';
import { grantPipelinePermissions, setupPipelineEditorMocks, setupPipelineMocks } from '../../fixtures/pipeline.fixture';
import {
  expectBadgesFitDeclaredWidth,
  expectKMatchesDeclaredWidths,
  expectLongValueTruncated,
  expectTableFits,
  expectValueNotTruncated,
  TABLE_LAYOUT_WIDTHS,
} from '../../fixtures/table-layout';

/**
 * 파이프라인 목록 페이지 E2E 테스트
 * - API 모킹 기반으로 백엔드 없이 목록 페이지 UI를 검증한다.
 * - WD-1439: 렌더링·빈 상태·삭제 확인 창·오류·권한 검증은 src/pages/pipeline/PipelineListPage.test.tsx 로 옮겼고,
 *   라우트 → 페이지 → API → 화면의 대표 흐름(@wiring), 폭·넘침 기하(@layout), 실제 포인터 좌표로 누르는 배경 클릭(@input)만 남겼다.
 *   배경 클릭 번짐 막기(delete-confirm-dialog 의 stopPropagation)를 없애도 happy-dom 시험이 통과해 E2E 로 되돌렸다.
 */
test.describe('파이프라인 목록 페이지', () => {
  // 추가·삭제·생성 경로·실행·수정 버튼은 권한이 있을 때만 보인다(WD-219) — 기본 인증 fixture 는 권한이 비어 있어 모든 파이프라인 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  test('파이프라인 목록이 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // 5개 파이프라인 목록을 모킹한 후 목록 페이지 접근
    await setupPipelineMocks(page, 5);
    await page.goto('/pipelines');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '파이프라인 관리' })).toBeVisible();

    // 테이블 헤더 컬럼 확인
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '상태' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '스텝 수' })).toBeVisible();

    // 파이프라인 행이 5개 렌더링되는지 확인 (팩토리에서 생성한 이름 패턴)
    await expect(page.getByRole('cell', { name: '파이프라인 1', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '파이프라인 5', exact: true })).toBeVisible();

    // 헤더 1행 + 데이터 5행 = 총 6행 확인
    await expect(page.getByRole('row')).toHaveCount(6);

    // 첫 번째 데이터 행에 '활성' 뱃지와 스텝 수 '2'가 표시되는지 확인
    // createPipelines() 팩토리의 기본값: isActive:true, stepCount:2
    const firstDataRow = page.getByRole('row').nth(1);
    await expect(firstDataRow.locator('[data-slot="badge"]').filter({ hasText: /^활성$/ })).toBeVisible();
    await expect(firstDataRow.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  });

  test('삭제 확인 창의 배경을 눌러도 상세로 이동하지 않는다 (WD-943)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupPipelineMocks(page, 2);
    await page.goto('/pipelines');
    // 요청 캡처는 누르기 전에 건다 — 늦게 걸면 번진 요청을 놓쳐 통과할 수 있다(WD-943).
    const { requests: deleteRequests } = await mockApi(page, 'DELETE', '/api/v1/pipelines/1', null, { capture: true });

    await page.getByRole('button', { name: / 삭제$/ }).first().click();
    await expectBackdropClickStaysOnList(page, deleteRequests);
  });
});

/**
 * 파이프라인 목록 — 띄어쓰기 없는 긴 이름 (WD-559, WD-634)
 * - 100자 이름·60자 생성자 아이디가 칸을 늘려 상태·삭제 칸이 화면 밖으로 밀렸다. 1280·1024 두 폭에서 표가 들어맞고 말줄임된다.
 */
test.describe('파이프라인 목록 긴 이름 말줄임 (WD-559)', { tag: '@layout' }, () => {
  const LONG_NAME = '가'.repeat(100);
  const LONG_CREATOR = 'c'.repeat(60);
  const NAME = '일일 매출 집계 파이프라인 운영용 v2';
  const CREATOR = 'firstname.lastname';

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  /** 평범한 길이의 이름·생성자 한 행으로 목록을 연다 */
  async function openNormal(page: Page, width: number) {
    await page.setViewportSize({ width, height: 800 });
    await setupPipelineMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/pipelines', createPageResponse([createPipeline({ id: 1, name: NAME, createdBy: CREATOR })]));
    await page.goto('/pipelines');
    const link = page.getByRole('link', { name: NAME });
    const row = page.getByRole('row').filter({ has: link });
    return { link, row, creator: row.getByText(CREATOR, { exact: true }) };
  }

  for (const width of TABLE_LAYOUT_WIDTHS) {
    test(`${width}px 에서 100자 이름이 있어도 표가 넘치지 않고 삭제 버튼까지 보인다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width, height: 800 });
      await setupPipelineMocks(page, 3);
      const [first, ...rest] = createPipelines(3);
      await mockApi(
        page,
        'GET',
        '/api/v1/pipelines',
        // WD-650: 비활성 배지(「비활성」)는 상태 칸의 가장 넓은 값이다 — 긴 값 칸이 모두 상한까지 찬 행에서도 표가 넘치지 않아야 한다
        createPageResponse([{ ...first, name: LONG_NAME, createdBy: LONG_CREATOR, isActive: false }, ...rest]),
      );
      await page.goto('/pipelines');

      const link = page.getByRole('link', { name: LONG_NAME });
      const row = page.getByRole('row').filter({ has: link });
      // 상태 칸 배지가 선언 폭(--k 에 들어간 값) 안이어야 다른 칸의 여유와 상관없이 표가 들어맞는다
      await expectBadgesFitDeclaredWidth(row.getByRole('cell').filter({ has: page.getByText('비활성', { exact: true }) }));
      await expectTableFits(row.getByRole('button', { name: / 삭제$/ }));
      await expectLongValueTruncated(link, LONG_NAME);
      // WD-650: --k(짧은 칸 선언 폭의 합)가 헤더 w-[..] 와 어긋나면 긴 값 상한이 틀어진다
      await expectKMatchesDeclaredWidths(row.getByRole('button', { name: / 삭제$/ }));
      await expectLongValueTruncated(row.getByText(LONG_CREATOR, { exact: true }), LONG_CREATOR);
    });
  }

  test('1280px 에서 평범한 길이의 이름·생성자는 잘리지 않는다', async ({ authenticatedPage: page }) => {
    const { link, row, creator } = await openNormal(page, 1280);
    await expectTableFits(row.getByRole('button', { name: / 삭제$/ }));
    await expectValueNotTruncated(link);
    await expectValueNotTruncated(creator);
  });

  // 1024px 은 짧은 칸(상태·스텝 수·트리거·생성일·삭제)을 빼고 남는 폭이 평범한 이름과 생성자의 합보다 좁다 —
  // 이름을 우선해 이름은 다 보이고 생성자만 말줄임(전체 값은 title)된다.
  test('1024px 에서 평범한 길이의 이름은 잘리지 않고 생성자는 title 로 남는다', async ({ authenticatedPage: page }) => {
    const { link, row, creator } = await openNormal(page, 1024);
    await expectTableFits(row.getByRole('button', { name: / 삭제$/ }));
    await expectValueNotTruncated(link);
    await expect(creator).toHaveAttribute('title', CREATOR);
  });

  // WD-2078: 표가 --k 보다 좁으면 비례 상한이 0 이 되어 이름·생성자가 사라졌다. 바닥(8rem·4rem)까지는 보이고 넘치면 가로 스크롤한다.
  // 375 는 비례식이 0, 480 은 조금 남는(이름 약 7px) 구간이다.
  for (const width of [375, 480]) {
    test(`${width}px 휴대폰 폭에서도 이름과 생성자가 최소 폭으로 보인다 (WD-2078)`, async ({ authenticatedPage: page }) => {
      const SHORT_NAME = '화재 수집';
      await page.setViewportSize({ width, height: 800 });
      await setupPipelineMocks(page, 2);
      await mockApi(
        page,
        'GET',
        '/api/v1/pipelines',
        createPageResponse([
          createPipeline({ id: 1, name: LONG_NAME, createdBy: LONG_CREATOR }),
          createPipeline({ id: 2, name: SHORT_NAME }),
        ]),
      );
      await page.goto('/pipelines');

      const link = page.getByRole('link', { name: LONG_NAME });
      const creator = page.getByText(LONG_CREATOR, { exact: true });
      // 글꼴·레이아웃이 자리 잡을 때까지 폴링한다. 바닥 8rem=128px·4rem=64px 에서 반올림 1px 를 뺀 값.
      await expect.poll(async () => (await link.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(127);
      await expect.poll(async () => (await creator.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(63);
      await expectLongValueTruncated(link, LONG_NAME);
      // 바닥은 상한일 뿐이라 짧은 이름은 잘리지 않는다
      await expectValueNotTruncated(page.getByRole('link', { name: SHORT_NAME }));

      // 바닥 때문에 밀려난 오른쪽 칸은 가로로 스크롤하면 닿는다
      const deleteButton = page.getByRole('button', { name: `${LONG_NAME} 삭제` });
      await page.locator('[data-slot="table-container"]').first().evaluate((el) => el.scrollTo(el.scrollWidth, 0));
      await expect(deleteButton).toBeInViewport({ ratio: 1 });

      // 가장 좁은 폭에서는 이름 링크를 실제로 눌러 상세로 가는지까지 확인한다
      if (width === 375) {
        await setupPipelineEditorMocks(page, 1);
        await link.click();
        await expect(page).toHaveURL(/\/pipelines\/1$/);
      }
    });
  }
});
