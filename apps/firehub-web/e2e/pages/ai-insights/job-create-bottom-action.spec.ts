/**
 * 스마트 작업 신규 폼 — 하단 제출 액션 바 E2E (WD-1524)
 *
 * 결함: 「만들기」가 static 헤더 안에만 있어 본문(main, overflow-auto)을 아래로 스크롤하면 화면 밖으로 사라져
 *       제출 버튼을 누를 수 없었다. 이제 데이터셋 생성 화면과 같이 폼 끝에 「만들기」·「취소」 하단 바를 두고,
 *       신규 폼일 때 헤더의 제출 블록은 그리지 않아 버튼·힌트 id 가 중복 렌더되지 않는다.
 *       테스터가 이슈에 함께 보고한 리포트 양식 신규(/ai-insights/templates/new)도 같은 결함이라 같은 시험을 쓴다.
 *
 * 판정 태그 @layout — 스크롤 끝에서 뷰포트 안에 보이는지(뷰포트 기하)를 보는 시험이라 happy-dom 이 재지 못한다.
 */

import { mockProactivePermissions, setupJobDetailMocks, setupNewJobMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

test.describe('스마트 작업 신규 폼 — 하단 제출 액션 바 (WD-1524)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockProactivePermissions(page);
  });

  test(
    '새 작업: 폼을 끝까지 스크롤해도 만들기·취소가 화면에 남는다',
    { tag: ['@layout'] },
    async ({ authenticatedPage: page }) => {
      await setupNewJobMocks(page);
      await page.goto('/ai-insights/jobs/new');
      // 폼이 그려진 뒤에 스크롤해야 — 그 전에 재우면 렌더가 늘어나 스크롤 위치가 어긋난다
      await expect(page.locator('#job-name')).toBeVisible();

      // 스크롤 컨테이너는 main — 맨 끝까지 내려 헤더가 화면 밖으로 나간 상태를 만든다
      await page.locator('main').evaluate((el) => (el.scrollTop = el.scrollHeight));

      await expect(page.getByRole('button', { name: '만들기', exact: true })).toBeInViewport();
      await expect(page.getByRole('button', { name: '취소', exact: true })).toBeInViewport();
    },
  );

  test('새 작업: 제출 버튼은 하나뿐이다', { tag: ['@layout'] }, async ({ authenticatedPage: page }) => {
    await setupNewJobMocks(page);
    await page.goto('/ai-insights/jobs/new');

    // 헤더와 하단 바에 같은 블록을 그리면 2건이 되어 strict mode 단언이 수십 건 깨진다(WD-1524)
    await expect(page.getByRole('button', { name: '만들기', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: '취소', exact: true })).toHaveCount(1);
  });

  test('새 작업: 하단 취소도 떠나기 확인을 건넌다', { tag: ['@layout'] }, async ({ authenticatedPage: page }) => {
    await setupNewJobMocks(page);
    await page.goto('/ai-insights/jobs/new');

    await page.locator('#job-name').fill('일일 리포트');
    // 하단 취소는 헤더 뒤로가기와 같은 handleBackClick — dirty 일 때 이탈 확인을 띄운다
    await page.getByRole('button', { name: '취소', exact: true }).click();

    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();

    await expect(page).toHaveURL(/\/ai-insights\/jobs$/);
  });

  test(
    '기존 작업 상세·편집: 헤더에는 만들기가 없고 저장·취소는 그대로다',
    { tag: ['@layout'] },
    async ({ authenticatedPage: page }) => {
      await setupJobDetailMocks(page, 1);
      await page.goto('/ai-insights/jobs/1');
      await expect(page.getByRole('heading', { name: '매일 현황 리포트' })).toBeVisible();

      // 읽기 모드 — 제출 버튼은 하나도 없다(하단 바는 신규 폼에만)
      await expect(page.getByRole('button', { name: '만들기', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '저장', exact: true })).toHaveCount(0);

      // 편집 모드 — 헤더의 저장·취소 개수는 그대로이고 만들기는 없다
      await page.getByRole('button', { name: '편집' }).click();
      await expect(page.getByRole('button', { name: '만들기', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '저장', exact: true })).toHaveCount(1);
      await expect(page.getByRole('button', { name: '취소', exact: true })).toHaveCount(1);
    },
  );

  test(
    '새 작업: 모니터링 숫자 오류 안내가 하단 바에 있고 만들기에 이어진다',
    { tag: ['@layout'] },
    async ({ authenticatedPage: page }) => {
      await setupNewJobMocks(page);
      await page.goto('/ai-insights/jobs/new');

      // 신규 작업은 이상 탐지가 꺼진 채 시작한다 — 쿨다운 칸을 보려면 스위치를 켠다
      await page.getByRole('tab', { name: /모니터링/ }).click();
      await page.getByRole('switch', { name: '이상 탐지' }).click();
      await page.locator('#cooldown').fill('1e');

      const createButton = page.getByRole('button', { name: '만들기', exact: true });
      await expect(createButton).toBeDisabled();
      // 힌트 id 는 화면에 1개뿐이고 헤더가 아니라 하단 바에 있어야 한다 — 중복 렌더는 aria-describedby 를 갈라놓는다
      await expect(page.locator('#job-integer-invalid-hint')).toHaveCount(1);
      expect(
        await page
          .locator('#job-integer-invalid-hint')
          .evaluate((el) => el.closest('header') === null),
      ).toBe(true);
      // 포함 단언 — 하단 바 컨테이너 안에 힌트와 만들기·취소 버튼이 함께 있어야 한다(WD-1524 리뷰 지적)
      const bottomBar = page.getByTestId('job-create-bottom-action');
      await expect(bottomBar).toHaveCount(1);
      await expect(bottomBar.locator('#job-integer-invalid-hint')).toHaveCount(1);
      await expect(bottomBar.getByRole('button', { name: '만들기', exact: true })).toHaveCount(1);
      await expect(bottomBar.getByRole('button', { name: '취소', exact: true })).toHaveCount(1);
      await expect(createButton).toHaveAttribute('aria-describedby', 'job-integer-invalid-hint');
    },
  );
});

// 테스터가 WD-1524 에 함께 보고한 리포트 양식 신규(/ai-insights/templates/new) — 같은 결함(제출 버튼이 헤더에만)이라
// 같은 패턴으로 고치고 같은 시험을 쓴다.
test.describe('리포트 양식 신규 폼 — 하단 제출 액션 바 (WD-1524)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockProactivePermissions(page);
  });

  test(
    '새 양식: 폼을 끝까지 스크롤해도 만들기·취소가 화면에 남는다',
    { tag: ['@layout'] },
    async ({ authenticatedPage: page }) => {
      // 신규 양식 화면 모킹 — template-create-disabled-hint 의 openNew 와 같은 두 건(양식 목록·안 읽음 수)
      await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
      await page.goto('/ai-insights/templates/new');
      // 폼이 그려진 뒤에 스크롤해야 — 그 전에 재우면 렌더가 늘어나 스크롤 위치가 어긋난다
      await expect(page.locator('#tpl-name')).toBeVisible();

      // 스크롤 컨테이너는 main — 맨 끝까지 내려 헤더가 화면 밖으로 나간 상태를 만든다
      await page.locator('main').evaluate((el) => (el.scrollTop = el.scrollHeight));

      await expect(page.getByRole('button', { name: '만들기', exact: true })).toBeInViewport();
      await expect(page.getByRole('button', { name: '취소', exact: true })).toBeInViewport();

      // 헤더와 하단 바에 같은 블록을 그리면 2건이 되어 strict mode 단언이 깨진다(WD-1524)
      await expect(page.getByRole('button', { name: '만들기', exact: true })).toHaveCount(1);
      await expect(page.getByRole('button', { name: '취소', exact: true })).toHaveCount(1);
    },
  );
});
