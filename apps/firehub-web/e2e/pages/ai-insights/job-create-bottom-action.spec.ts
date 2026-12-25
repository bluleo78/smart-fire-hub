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

import type { Page } from '@playwright/test';

import { createJob } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupJobDetailMocks, setupNewJobMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectUnsavedChangesDialogOpen, unsavedChangesDialog } from '../../fixtures/dialog.fixture';
import { scrollMainTo } from '../../fixtures/main-scroll';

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

// 외부 이메일 칸의 오류는 blur 순간에 생긴다. 버튼을 누르는 mousedown 이 blur 를 일으키므로, 안내가 버튼을 옆으로 밀면
// mouseup 이 빗나가 클릭이 사라진다(WD-1934). 새 작업의 하단 바는 칸 아래에 있어, 오류 때문에 칸의 높이가 바뀌어도 안 된다.
test.describe('스마트 작업 — 외부 이메일 안내와 버튼 위치 (WD-1934)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockProactivePermissions(page);
  });

  /** 버튼의 화면 위치 */
  const boxOf = async (page: Page, name: string) => {
    const box = await page.getByRole('button', { name, exact: true }).boundingBox();
    if (!box) throw new Error(`${name} 버튼이 화면에 없다`);
    return box;
  };

  test(
    '편집: 받지 못한 외부 이메일을 친 채 취소를 한 번 누르면 이탈 확인이 뜬다',
    { tag: ['@layout'] },
    async ({ authenticatedPage: page }) => {
      await setupJobDetailMocks(page, 1);
      await page.goto('/ai-insights/jobs/1');
      await page.getByRole('button', { name: '편집' }).click();
      await page.getByRole('checkbox', { name: '이메일' }).click();
      // Enter·blur 없이 칸에 남겨 둔다 — blur 는 아래 마우스 누름이 일으킨다
      await page.getByPlaceholder('이메일 입력 후 Enter').fill('boss@example');
      // fill 이 칸을 보이려고 main 을 스크롤해 머리글이 화면 밖일 수 있다 — 포커스는 둔 채 맨 위로 올려야 마우스가 닿는다
      await scrollMainTo(page, 0);
      await expect(page.getByRole('button', { name: '취소', exact: true })).toBeInViewport();

      const cancel = await boxOf(page, '취소');
      const save = await boxOf(page, '저장');
      await page.mouse.move(cancel.x + cancel.width / 2, cancel.y + cancel.height / 2);
      await page.mouse.down();
      await page.mouse.up();

      await expectUnsavedChangesDialogOpen(page);
      await expect(page.locator('#job-email-invalid-hint')).toHaveCount(1);
      // 대화상자가 떠 있으면 배경 버튼은 접근성 트리에서 빠지므로 닫고 잰다
      await unsavedChangesDialog(page).getByRole('button', { name: '취소', exact: true }).click();
      await expect(unsavedChangesDialog(page)).toHaveCount(0);
      expect(Math.abs((await boxOf(page, '취소')).x - cancel.x)).toBeLessThanOrEqual(1);
      expect(Math.abs((await boxOf(page, '저장')).x - save.x)).toBeLessThanOrEqual(1);
    },
  );

  // 머리글은 flex-wrap 이라 버튼 줄이 제목 아래로 내려가면 왼쪽 정렬이 되고, 중간 폭에서는 안내의 폭 때문에 비로소 줄이
  // 바뀔 수 있다 — 좁은 폭·중간 폭·넓은 폭에서 x·y 를 모두 잰다. 긴 이름은 1280px 에서 버튼 줄과 자리를 다투는 길이다.
  for (const width of [390, 768, 1280]) {
    test(
      `편집 ${width}px: 안내가 나타나도 취소·저장이 그 자리에 있고 안내는 탭 위에 다 보인다`,
      { tag: ['@layout'] },
      async ({ authenticatedPage: page }) => {
        const name = '매일 오전 운영 현황과 이상 징후를 정리해 담당자에게 보내는 리포트';
        await page.setViewportSize({ width, height: 800 });
        await setupJobDetailMocks(page, 1);
        await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({ id: 1, name }));
        await page.goto('/ai-insights/jobs/1');
        await expect(page.getByRole('heading', { name })).toBeVisible();
        await page.getByRole('button', { name: '편집' }).click();
        await page.getByRole('checkbox', { name: '이메일' }).click();
        const emailBox = page.getByPlaceholder('이메일 입력 후 Enter');
        await emailBox.fill('boss@example');
        await scrollMainTo(page, 0);

        const cancel = await boxOf(page, '취소');
        const save = await boxOf(page, '저장');
        await emailBox.blur();
        const hint = page.locator('#job-email-invalid-hint');
        await expect(hint).toBeInViewport({ ratio: 1 });

        for (const [label, before] of [['취소', cancel], ['저장', save]] as const) {
          const after = await boxOf(page, label);
          expect(Math.abs(after.x - before.x), `${label} x`).toBeLessThanOrEqual(1);
          expect(Math.abs(after.y - before.y), `${label} y`).toBeLessThanOrEqual(1);
        }
        const hintBox = await hint.boundingBox();
        const tabs = await page.getByRole('tablist').boundingBox();
        expect(hintBox!.y + hintBox!.height).toBeLessThanOrEqual(tabs!.y);
      },
    );
  }

  test(
    '새 작업: 받지 못한 외부 이메일을 친 채 하단 취소를 한 번 누르면 이탈 확인이 뜬다',
    { tag: ['@layout'] },
    async ({ authenticatedPage: page }) => {
      await setupNewJobMocks(page);
      await page.goto('/ai-insights/jobs/new');
      await page.getByRole('checkbox', { name: '이메일' }).click();
      await page.getByPlaceholder('이메일 입력 후 Enter').fill('boss@example');
      const button = page.getByRole('button', { name: '취소', exact: true });
      await button.scrollIntoViewIfNeeded();

      // 버튼 위쪽 가장자리를 누른다 — 오류 줄 하나만큼만 내려가도 mouseup 이 버튼 밖에 떨어진다
      const cancel = await boxOf(page, '취소');
      await page.mouse.move(cancel.x + cancel.width / 2, cancel.y + 3);
      await page.mouse.down();
      // 누르고 있는 사이 오류가 그려진 것을 본 뒤에 뗀다
      await expect(page.getByText('올바른 이메일 형식이 아닙니다')).toBeVisible();
      await page.mouse.up();

      await expectUnsavedChangesDialogOpen(page);
    },
  );

  // 가장 긴 문구(등록 사용자 중복)가 좁은 폭에서도 한 줄이어야 높이가 그대로다
  for (const [label, typed, message] of [
    ['형식 오류', 'boss@example', '올바른 이메일 형식이 아닙니다'],
    ['등록 사용자 중복', 'hana@example.com', '등록 사용자로 이미 선택된 주소입니다'],
  ] as const) {
    test(
      `390px: ${label} 문구가 나타나도 그 아래 칸이 밀리지 않는다`,
      { tag: ['@layout'] },
      async ({ authenticatedPage: page }) => {
        await page.setViewportSize({ width: 390, height: 800 });
        await setupJobDetailMocks(page, 1);
        const channels = [{ type: 'EMAIL', recipientUserIds: [28], recipientEmails: [] }];
        await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({ id: 1, config: { channels } }));
        await mockApi(page, 'GET', '/api/v1/proactive/jobs/recipients', [
          { userId: 28, name: '김하나', email: 'hana@example.com' },
        ]);
        await page.goto('/ai-insights/jobs/1');
        await page.getByRole('button', { name: '편집' }).click();
        await expect(page.getByText('김하나')).toBeVisible();
        const emailBox = page.getByPlaceholder('이메일 입력 후 Enter');
        await emailBox.fill(typed);

        const pdf = page.getByRole('checkbox', { name: '리포트를 PDF로 첨부' });
        // 스크롤에 흔들리지 않게 칸과의 간격으로 잰다
        const gap = async () => (await pdf.boundingBox())!.y - (await emailBox.boundingBox())!.y;
        const before = await gap();
        await emailBox.blur();
        await expect(page.getByText(message)).toBeVisible();
        expect(Math.abs((await gap()) - before)).toBeLessThanOrEqual(1);
      },
    );
  }

  test(
    '새 작업: 안내가 나타나도 만들기·취소의 x 좌표가 그대로다',
    { tag: ['@layout'] },
    async ({ authenticatedPage: page }) => {
      await setupNewJobMocks(page);
      await page.goto('/ai-insights/jobs/new');
      await page.getByRole('checkbox', { name: '이메일' }).click();
      const emailBox = page.getByPlaceholder('이메일 입력 후 Enter');
      await emailBox.fill('boss@example');

      const create = await boxOf(page, '만들기');
      const cancel = await boxOf(page, '취소');
      await emailBox.blur();

      const bottomBar = page.getByTestId('job-create-bottom-action');
      await expect(bottomBar.locator('#job-email-invalid-hint')).toHaveCount(1);
      expect(Math.abs((await boxOf(page, '만들기')).x - create.x)).toBeLessThanOrEqual(1);
      expect(Math.abs((await boxOf(page, '취소')).x - cancel.x)).toBeLessThanOrEqual(1);
    },
  );
});
