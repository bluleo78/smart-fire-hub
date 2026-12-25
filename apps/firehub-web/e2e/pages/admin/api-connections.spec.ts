import type { Page } from '@playwright/test';

import type { TestConnectionResponse } from '../../../src/types/api-connection';
import { createApiConnection, createApiConnectionPage, createApiConnections } from '../../factories/admin.factory';
import { setupAdminAuth, setupApiConnectionDetailMocks, setupApiConnectionListMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { DUPLICATE_WINDOW_MS, expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';
import { enterWithListError } from '../../fixtures/list-retry';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';
import {
  expectBadgesFitDeclaredWidth,
  expectKMatchesDeclaredWidths,
  expectLongValueTruncated,
  expectTableFits,
  expectValueNotTruncated,
  TABLE_LAYOUT_WIDTHS,
} from '../../fixtures/table-layout';

/** 전체 갱신 Job 의 진행 SSE 스트림을 완료 이벤트 한 줄로 즉시 끝나게 모킹한다 (REST 폴백 없이 종결) */
async function mockRefreshJobCompleted(page: Page, jobId: string) {
  const event = { jobId, jobType: 'API_CONNECTION_REFRESH', stage: 'COMPLETED', progress: 100 };
  await page.route(
    (url) => url.pathname === `/api/v1/jobs/${jobId}/progress`,
    (route) => route.fulfill({ status: 200, contentType: 'text/event-stream', body: `data: ${JSON.stringify(event)}\n\n` }),
  );
}

/**
 * API 연결 페이지 E2E 테스트 (WD-1434 — 판정 질문 「happy-dom 에서 이 단언이 거짓 통과하거나 잴 수 없는가」를 통과한 것만 남김)
 *
 * 목록·생성 대화상자·상세 저장·재조회 병합 같은 값·문구·payload 시험은 vitest + MSW 로 옮겼다
 *  - 목록 화면: src/pages/admin/ApiConnectionListPage.test.tsx
 *  - 상세 화면: src/pages/admin/ApiConnectionDetailPage.test.tsx
 * 여기에는 happy-dom 이 재지 못하는 것(폭·말줄임·히트 영역 = @layout, 포커스 이동·호버·라벨 클릭 = @input,
 * 실제 SSE·시간대 = @platform)과 화면당 대표 정상 흐름 1건씩(목록 렌더·상세 기본 정보 저장 = @wiring)만 남긴다.
 * 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 users/me를 오버라이드한다.
 */
test.describe('API 연결 페이지', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 오버라이드
    await setupAdminAuth(page);
  });

  test('첫 조회 500 → 다시 시도 → 성공하면 목록 행이 보인다 (WD-987)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    const { setOutcome } = await enterWithListError(page, { apiPath: '/api/v1/api-connections', pagePath: '/admin/api-connections' });
    setOutcome({ status: 200, body: createApiConnectionPage([createApiConnection({ id: 1, name: '재시도 연결' })]) });
    await page.getByRole('button', { name: '다시 시도' }).click();

    await expect(page.getByText('재시도 연결', { exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    // 누른 버튼이 사라져도 초점이 body 로 떨어지지 않고 표에 남는다(WCAG 2.4.3)
    await expect(page.getByRole('table', { name: 'API 연결 목록' })).toBeFocused();
  });

  test('첫 조회 500 → 다시 시도 → 또 500 이면 초점이 새 「다시 시도」 버튼에 있다 (WD-987)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    await enterWithListError(page, { apiPath: '/api/v1/api-connections', pagePath: '/admin/api-connections' });
    await page.getByRole('button', { name: '다시 시도' }).click();

    // 재조회가 다시 실패해 새로 그려진 버튼으로 초점이 돌아와야 body 로 떨어지지 않는다(WCAG 2.4.3)
    await expectTableErrorAlert(page, '서버 오류', { action: '다시 시도' });
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();
  });

  test('API 연결 목록이 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    await page.goto('/admin/api-connections');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: 'API 연결 관리' })).toBeVisible();

    // 테이블 헤더 확인
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '인증 유형' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '설명' })).toBeVisible();

    // 팩토리로 생성된 연결 목록 확인
    await expect(page.getByRole('cell', { name: '공공 데이터 API', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '내부 서비스 API', exact: true })).toBeVisible();

    // 행 개수 확인: 헤더 1행 + 데이터 2행 = 3행
    await expect(page.getByRole('row')).toHaveCount(3);

    // 인증 유형 배지 확인 — UI에서 API_KEY는 'API Key', BEARER는 'Bearer'로 렌더링된다
    const rows = page.getByRole('row');
    await expect(rows.filter({ hasText: '공공 데이터 API' }).getByText('API Key')).toBeVisible();
    await expect(rows.filter({ hasText: '내부 서비스 API' }).getByText('Bearer')).toBeVisible();

    // WD-1523: 생성일 칸은 관리 영역 공통 표기(zero-pad YYYY-MM-DD) — 로케일 점 표기(2026. 12. 13.)로 나오면 실패
    const createdAtCell = rows.filter({ hasText: '공공 데이터 API' }).locator('td').nth(5);
    await expect(createdAtCell).toHaveText(/^\d{4}-\d{2}-\d{2}$/);
  });

  // 회귀 가드(WD-356): 375 폭에서 「전체 갱신」「새 연결」 버튼이 제목을 밀어 「API 연결 관 / 리」처럼 음절 중간에서 끊겼다.
  // 이제 제목은 한 줄(36px)로 남고, 자리가 모자라면 버튼 묶음이 제목 아래 줄로 내려간다.
  test('모바일 폭(375)에서 제목이 쪼개지지 않고 버튼이 다음 줄로 내려간다 (WD-356)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 375, height: 700 });
    await setupApiConnectionListMocks(page);
    await page.goto('/admin/api-connections');

    const heading = page.getByRole('heading', { name: 'API 연결 관리' });
    await expect(heading).toBeVisible();
    const h = (await heading.boundingBox())!;
    // line-height 36px — 두 줄이면 72px
    expect(h.height).toBeLessThanOrEqual(40);

    const newButton = page.getByRole('button', { name: '새 연결' });
    await expect(newButton).toBeVisible();
    const b = (await newButton.boundingBox())!;
    // 버튼이 화면 안에 있다(가로로 넘치지 않음)
    expect(b.x + b.width).toBeLessThanOrEqual(375);
  });

  test('기본 정보 저장 — 이름·설명 PUT payload 검증', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
    await setupApiConnectionDetailMocks(page, 1);

    const updateCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      { id: 1, name: '수정된 API 이름', authType: 'API_KEY' },
      { capture: true },
    );

    await page.goto('/admin/api-connections/1');
    await expect(page.getByRole('heading', { name: 'API 연결 상세' })).toBeVisible();

    // 연결 이름 수정 — 첫 번째 textbox가 이름 필드
    const nameInput = page.getByRole('textbox').first();
    await nameInput.clear();
    await nameInput.fill('수정된 API 이름');

    // 설명 수정 — placeholder="설명 (선택)" 필드
    const descInput = page.getByLabel('설명 (선택)', { exact: true });
    await descInput.clear();
    await descInput.fill('새 설명 텍스트');

    // 저장 버튼 클릭 → PUT /api/v1/api-connections/1 호출
    await page.getByRole('button', { name: '저장' }).click();

    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({
      name: '수정된 API 이름',
      description: '새 설명 텍스트',
    });
  });

  /**
   * 확인 시각 title 은 브라우저 시간대로 그려지므로 서울로 고정한다(WD-472) — 기대값 「7:00:00 확인」은 10:00Z 의 KST 표기라,
   * 고정하지 않으면 시간대가 KST 가 아닌 컴퓨터(UTC 등)에서 늘 실패했다.
   */
  test.describe('전체 갱신 확인 시각 (서울 시간대)', () => {
    test.use({ timezoneId: 'Asia/Seoul' });

    test('전체 갱신 완료 시 Job 진행 상태를 추적해 상태 배지가 자동 갱신된다 (#548)', { tag: '@platform' }, async ({
      authenticatedPage: page,
    }) => {
      // 이슈 #548 회귀 테스트:
      // 백엔드 refreshAllAsync는 jobId만 반환하는 비동기 Job이라, 트리거 응답 직후 1회
      // invalidate만으로는 실제 헬스체크 완료 결과가 반영되지 않는다. useApiConnectionsRefreshJob이
      // jobId를 추적하다가 COMPLETED 시점에 목록을 다시 불러오는지 검증한다.
      let listCallCount = 0;
      await page.route(
        (url) => url.pathname === '/api/v1/api-connections',
        (route) => {
          if (route.request().method() !== 'GET') return route.fallback();
          listCallCount += 1;
          // 첫 호출(페이지 진입) = 갱신 전 확인 시각, 두 번째 호출(Job 완료 후 invalidate) = 갱신된 확인 시각
          const checkedAt = listCallCount === 1 ? '2026-04-15T10:00:00Z' : '2026-04-15T10:05:00Z';
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(
              createApiConnectionPage([
                createApiConnection({ id: 1, name: '공공 데이터 API', lastStatus: 'UP', lastCheckedAt: checkedAt }),
              ]),
            ),
          });
        },
      );
      await mockApi(page, 'GET', '/api/v1/api-connections/selectable', []);
      await mockApi(page, 'POST', '/api/v1/api-connections/refresh-all', { jobId: 'job-548' });

      await mockRefreshJobCompleted(page, 'job-548');

      await page.goto('/admin/api-connections');
      await expect(page.getByRole('heading', { name: 'API 연결 관리' })).toBeVisible();

      const statusBadge = page
        .getByRole('row')
        .filter({ hasText: '공공 데이터 API' })
        .getByText('정상', { exact: true });

      // 갱신 전: 초기 확인 시각이 title(tooltip)로 노출된다.
      // Node(테스트 러너)의 ICU 로캘 포맷이 브라우저와 다를 수 있어(오후 vs PM) 값 자체를
      // 하드코딩하지 않고, "갱신 전후 title이 실제로 달라지는지"를 핵심으로 검증한다.
      const beforeTitle = await statusBadge.getAttribute('title');
      expect(beforeTitle).toContain('2026. 4. 15.');
      expect(beforeTitle).toContain('7:00:00 확인');

      await page.getByRole('button', { name: '전체 갱신' }).click();

      // Job COMPLETED → 목록이 재조회되어 확인 시각 title이 갱신돼야 한다
      await expect
        .poll(() => statusBadge.getAttribute('title'))
        .not.toBe(beforeTitle);
      const afterTitle = await statusBadge.getAttribute('title');
      expect(afterTitle).toContain('7:05:00 확인');

      // 완료 토스트도 노출되어야 한다
      await expect(page.getByText('전체 연결 상태 갱신이 완료되었습니다.')).toBeVisible();

      // 목록이 두 번(진입 시 + Job 완료 후 invalidate) 호출되었는지 확인
      expect(listCallCount).toBeGreaterThanOrEqual(2);
    });
  });

  // @input — 진행 중 잠금의 포커스 유지는 실제 브라우저에서만 잰다(happy-dom 은 disabled 가 된 버튼의 blur 를 재지 못한다)
  for (const { label, status, body, resultText } of [
    { label: '완료', status: 200, body: { jobId: 'job-1867' }, resultText: '전체 연결 상태 갱신이 완료되었습니다.' },
    {
      label: '500 실패',
      status: 500,
      body: { status: 500, error: 'Internal Server Error', message: '서버 오류가 발생했습니다.' },
      resultText: '서버 오류가 발생했습니다.',
    },
  ]) {
    test(`「전체 갱신」을 Enter 로 눌러도 갱신 중과 ${label} 뒤에 초점이 그 버튼에 남고 요청은 한 번이다 (WD-1867)`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await setupApiConnectionListMocks(page);
      const held = await holdApi(page, 'POST', '/api/v1/api-connections/refresh-all', status, body);
      await mockRefreshJobCompleted(page, 'job-1867');
      await page.goto('/admin/api-connections');

      const refreshButton = page.getByRole('button', { name: '전체 갱신' });
      await refreshButton.focus();
      // up 없이 눌러 둔다 — 결과가 온 뒤의 자동 반복이 갱신을 또 시작하지 않는지 함께 본다
      await page.keyboard.down('Enter');
      const pendingButton = page.getByRole('button', { name: '갱신 중...' });
      await expect(pendingButton).toBeFocused();
      await expect(pendingButton).toHaveAttribute('aria-disabled', 'true');
      // 갱신 중에 새로 누른 Enter 도 두 번째 요청을 만들지 않아야 한다
      await page.keyboard.up('Enter');
      await page.keyboard.down('Enter');
      await expectSingleHeldRequest(() => held.requests.length);
      held.release();

      await expect(page.getByText(resultText)).toBeVisible();
      await expect(refreshButton).toBeFocused();
      await expect(refreshButton).not.toHaveAttribute('aria-disabled', 'true');
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      await expectSingleHeldRequest(() => held.requests.length, '반복은 갱신을 또 시작하지 않아야 한다');
    });
  }

  test('전체 갱신 Job 진행 조회가 403 이면 재시도를 멈추고 버튼을 되돌리며 한국어 문구를 보인다 (WD-203)', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    // WD-203 회귀 테스트: 진행 SSE·상태 조회가 403 을 주면 예전엔 오류를 삼키고 영원히 재시도해
    // 버튼이 「갱신 중...」에 멈췄다. 이제는 즉시 멈추고 서버 문구를 토스트로 보여야 한다.
    await mockApi(
      page,
      'GET',
      '/api/v1/api-connections',
      createApiConnectionPage([createApiConnection({ id: 1, name: '공공 데이터 API', lastStatus: 'UP' })]),
    );
    await mockApi(page, 'GET', '/api/v1/api-connections/selectable', []);
    await mockApi(page, 'POST', '/api/v1/api-connections/refresh-all', { jobId: 'job-203' });
    // 재연결 백오프(3초)를 실제로 기다리지 않도록 시계를 설치해 앞당긴다
    await page.clock.install();

    let jobRequests = 0;
    const forbidden = JSON.stringify({
      status: 403,
      error: 'Forbidden',
      message: '이 작업을 시작한 사용자만 진행 상황을 볼 수 있습니다.',
    });
    await page.route(
      (url) => url.pathname.startsWith('/api/v1/jobs/job-203/'),
      (route) => {
        jobRequests += 1;
        return route.fulfill({ status: 403, contentType: 'application/json', body: forbidden });
      },
    );

    await page.goto('/admin/api-connections');
    await page.getByRole('button', { name: '전체 갱신' }).click();

    await expect(page.getByText('이 작업을 시작한 사용자만 진행 상황을 볼 수 있습니다.')).toBeVisible();
    // 「갱신 중...」이 풀리고 다시 누를 수 있어야 한다
    await expect(page.getByRole('button', { name: '전체 갱신' })).toBeEnabled();

    // 재연결 백오프 첫 주기(3초)를 넘겨도 추가 요청이 없어야 한다(요청 1회로 끝)
    await page.clock.fastForward(4000);
    // 앞당긴 시계로 재시도가 나갔다면 이미 같은 라우트를 지났다 — 같은 라우터를 지나는 요청 하나로 앞선 요청이 모두 처리됐음을 보장한다
    await page.evaluate(() => fetch('/api/v1/api-connections/selectable'));
    expect(jobRequests).toBe(1);
  });

  // (#92) 마스킹 키 옆 도움말 아이콘 — 보안 정책 안내 tooltip 노출 검증
  test('마스킹된 키 값 옆 도움말 아이콘에 보안 정책 tooltip이 노출된다 (#92)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await page.goto('/admin/api-connections/1');

    // 마스킹 뷰 + 도움말 버튼 노출 확인
    const helpButton = page.getByTestId('masked-key-help');
    await expect(helpButton).toBeVisible();
    await expect(helpButton).toHaveAttribute('aria-label', '키 값 마스킹 정책 안내');

    // hover 시 tooltip 콘텐츠 노출
    await helpButton.hover();
    await expect(
      page.getByText('보안 정책상 마지막 4자리만 표시됩니다.', { exact: false }),
    ).toBeVisible();
  });

  test('폼 라벨이 입력 요소와 연결돼 있다 — 접근 가능한 이름 + 라벨 클릭 포커스 (#432)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // 이슈 #432 회귀 테스트:
    // 이전에는 <Label> 이 입력과 형제로만 놓여 있어(htmlFor/id 부재) 스크린리더가
    // 필드 이름을 읽지 못했고 라벨을 클릭해도 포커스가 가지 않았다.
    // 정적 게이트(src/styles/design-guideline-gate.test.ts)가 소스 형태를 막고,
    // 이 테스트는 **실제 브라우저에서 연결이 성립하는지**를 확인한다 —
    // htmlFor 가 있어도 가리키는 id 가 없으면 게이트는 통과하지만 접근성은 여전히 깨진다.
    await setupApiConnectionListMocks(page);
    await page.goto('/admin/api-connections');

    await page.getByRole('button', { name: '새 연결' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // 1) 접근 가능한 이름으로 입력을 찾을 수 있어야 한다 (연결 전에는 매칭 자체가 불가능했다).
    // 필수 칸 라벨은 FormField 가 「*」를 덧붙이므로(WD-561) 접두로 찾는다
    const nameInput = page.getByLabel(/^연결 이름/);
    await nameInput.fill('접근성 검증용 연결');
    await expect(nameInput).toHaveValue('접근성 검증용 연결');

    // 2) 라벨을 클릭하면 그 입력이 포커스를 받아야 한다.
    //    Select 트리거가 아니라 일반 <Input> 으로 검증한다 — Select 는 클릭이
    //    드롭다운을 여는 부수효과가 있어 포커스 단언이 흐려진다.
    const baseUrlInput = page.getByLabel(/^Base URL/);
    await dialog.locator('label', { hasText: 'Base URL' }).click();
    await expect(baseUrlInput).toBeFocused();

    // 3) 다이얼로그의 모든 <label> 이 실재하는 컨트롤을 가리켜야 한다 (dangling htmlFor 방지).
    //    id 중복도 함께 본다 — useId() 대신 하드코딩 id 로 되돌아가면 여기서 잡힌다.
    const associations = await dialog.evaluate((root) => {
      const labels = [...root.querySelectorAll('label')];
      const ids = [...root.querySelectorAll('[id]')].map((el) => el.id);
      return {
        unlinked: labels.filter((l) => !l.htmlFor).map((l) => l.textContent?.trim() ?? ''),
        dangling: labels
          .filter((l) => l.htmlFor && !root.querySelector(`#${CSS.escape(l.htmlFor)}`))
          .map((l) => l.htmlFor),
        duplicatedIds: [...new Set(ids.filter((v, i) => ids.indexOf(v) !== i))],
      };
    });
    expect(associations.unlinked).toEqual([]);
    expect(associations.dangling).toEqual([]);
    expect(associations.duplicatedIds).toEqual([]);
  });

  /** 새 연결 창을 openerName 버튼으로 열고 만들기·연결 테스트에 필요한 네 칸을 채운다 (WD-1867) */
  async function openFilledCreateDialog(page: Page, name: string, openerName = '새 연결') {
    await page.getByRole('button', { name: openerName }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^연결 이름/).fill(name);
    await dialog.getByLabel(/^Base URL/).fill('https://api.example.com');
    await dialog.getByLabel(/^헤더 이름/).fill('X-API-Key');
    await dialog.getByLabel(/^키 값/).fill('test-api-key-12345');
    return dialog;
  }

  // @input — 잠금이 풀린 뒤의 포커스 이동: happy-dom 은 disabled 칸의 focus() 무시를 실제 브라우저처럼 재지 못한다
  test('만드는 중 잠겼던 칸이 서버 400 뒤 풀리며 포커스를 받는다 (WD-1795)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    const message = '호스트 이름을 찾을 수 없습니다: api.example.com';
    const held = await holdApi(page, 'POST', '/api/v1/api-connections', 400, {
      status: 400,
      error: 'Bad Request',
      message,
      errors: { baseUrl: message },
    });
    await page.goto('/admin/api-connections');
    const dialog = await openFilledCreateDialog(page, '잠금 확인 연결');
    const nameInput = dialog.getByLabel(/^연결 이름/);
    const baseUrlInput = dialog.getByLabel(/^Base URL/);

    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(nameInput).toBeDisabled();
    await expect(baseUrlInput).toBeDisabled();
    // 인증 유형·위치 드롭다운은 disabled 로 보여도 pointerdown 에 열릴 수 있어(Radix 는 fieldset 의 잠금을 모른다) 실제 마우스로 눌러 본다
    const selects = dialog.getByRole('combobox');
    await expect(selects).toHaveCount(2);
    for (const select of await selects.all()) {
      await select.click({ force: true });
      await expect(select).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByRole('option')).toHaveCount(0);
    }
    held.release();

    await expect(baseUrlInput).toBeEnabled();
    await expect(baseUrlInput).toBeFocused();
    await expect(dialog.getByText(message)).toBeVisible();
  });

  // @input — 진행 중 잠금의 포커스 유지: happy-dom 은 disabled 가 된 버튼의 blur 를 실제 브라우저처럼 재지 못한다
  for (const { status, error, message } of [
    { status: 409, error: 'Conflict', message: '이미 있는 연결 이름입니다.' },
    { status: 500, error: 'Internal Server Error', message: '서버 오류가 발생했습니다.' },
  ]) {
    test(`칸을 지목하지 않은 ${status} 실패 뒤에도 「만들기」가 키보드 포커스를 지킨다 (WD-1855)`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await setupApiConnectionListMocks(page);
      const held = await holdApi(page, 'POST', '/api/v1/api-connections', status, { status, error, message });
      await page.goto('/admin/api-connections');
      const dialog = await openFilledCreateDialog(page, '포커스 확인 연결');

      const createButton = dialog.getByRole('button', { name: '만들기' });
      await createButton.focus();
      await page.keyboard.press('Enter');
      const pendingButton = dialog.getByRole('button', { name: '만드는 중...' });
      await expect(pendingButton).toBeFocused();
      await expect(pendingButton).toHaveAttribute('aria-disabled', 'true');
      // 잠긴 버튼에서의 Enter·Space 는 두 번째 요청을 만들지 않아야 한다 — 응답을 붙잡은 채로 센다
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
      await expectSingleHeldRequest(() => held.requests.length);
      held.release();

      // 라벨은 오류 처리보다 먼저 돌아오므로, 서버 메시지 알림이 뜬 뒤(처리 끝)에 포커스를 본다
      await expect(page.getByText(message)).toBeVisible();
      await expect(createButton).toBeFocused();
      await expect(dialog).toBeVisible();
      await expect(page.getByText('같은 이름의 연결을 만드는 중입니다')).toHaveCount(0);
      expect(held.requests.length).toBe(1);
    });
  }
  // @input — 키보드 자동 반복·닫힘 애니메이션 중 입력은 실제 브라우저에서만 재현된다
  test('「만들기」의 Enter 자동 반복은 실패 뒤 요청을 다시 보내지 않고, 성공해 닫히는 창의 Enter 는 오류를 남기지 않는다 (WD-1855)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    const failed = await mockApi(page, 'POST', '/api/v1/api-connections', { message: '서버 오류' }, { status: 500, capture: true });
    await page.goto('/admin/api-connections');
    // 닫힘 애니메이션을 늘려 「닫혔지만 아직 화면에 남은」 구간을 결정적으로 만든다
    await page.addStyleTag({ content: '[data-state="closed"] { animation-duration: 3s !important; }' });
    const dialog = await openFilledCreateDialog(page, '반복 확인 연결');
    const createButton = dialog.getByRole('button', { name: '만들기' });
    await createButton.focus();

    // 버리는 것은 Enter 반복뿐이다 — Tab 을 누르고 있으면 「만들기」를 지나 계속 옮겨 가야 한다
    await dialog.getByRole('button', { name: '연결 테스트' }).focus();
    await page.keyboard.down('Tab');
    await expect(createButton).toBeFocused();
    await page.keyboard.down('Tab');
    await expect(createButton).not.toBeFocused();
    await page.keyboard.up('Tab');
    await createButton.focus();

    // down 을 up 없이 거듭하면 두 번째부터 event.repeat 인 keydown 이 된다
    await page.keyboard.down('Enter');
    await expect(page.getByText('서버 오류')).toBeVisible();
    await expect(createButton).not.toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expectSingleHeldRequest(() => failed.requests.length, '자동 반복은 요청을 또 보내지 않아야 한다');

    const created = await mockApi(page, 'POST', '/api/v1/api-connections', { id: 99, name: '반복 확인 연결' }, { status: 201, capture: true });
    await page.keyboard.press('Enter');
    await expect(page.getByText('API 연결이 생성되었습니다.')).toBeVisible();
    await expect(dialog).toHaveAttribute('data-state', 'closed');
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await page.getByRole('button', { name: '새 연결' }).click();
    await expect(dialog.getByLabel(/^연결 이름/)).not.toHaveAttribute('aria-invalid', 'true');
    expect(created.requests.length).toBe(1);
  });

  const TEST_OK: TestConnectionResponse = {
    ok: true,
    status: 200,
    latencyMs: 12,
    errorMessage: null,
    requestUrl: 'https://api.example.com',
    responseBodyPreview: null,
    responseHeaders: {},
    responseContentType: null,
  };

  // @input — 진행 중 잠금의 포커스 유지는 실제 브라우저에서만 잰다(happy-dom 은 disabled 가 된 버튼의 blur 를 재지 못한다)
  for (const { label, status, body } of [
    { label: '성공', status: 200, body: TEST_OK },
    { label: '500 실패', status: 500, body: { status: 500, error: 'Internal Server Error', message: '서버 오류가 발생했습니다.' } },
  ]) {
    test(`「연결 테스트」를 Enter 로 눌러도 테스트 중과 ${label} 뒤에 초점이 그 버튼에 남고 요청은 한 번이다 (WD-1867)`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await setupApiConnectionListMocks(page);
      const held = await holdApi(page, 'POST', '/api/v1/api-connections/test', status, body);
      await page.goto('/admin/api-connections');
      const dialog = await openFilledCreateDialog(page, '테스트 초점 연결');

      const testButton = dialog.getByRole('button', { name: '연결 테스트' });
      await testButton.focus();
      await page.keyboard.press('Enter');
      const pendingButton = dialog.getByRole('button', { name: '테스트 중...' });
      await expect(pendingButton).toBeFocused();
      await expect(pendingButton).toHaveAttribute('aria-disabled', 'true');
      // 잠긴 버튼에서의 Enter·Space 는 두 번째 요청을 만들지 않아야 한다
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
      await expectSingleHeldRequest(() => held.requests.length);
      held.release();

      const outcome = status === 200 ? dialog.getByText('연결 성공') : page.getByText('서버 오류가 발생했습니다.');
      await expect(outcome).toBeVisible();
      await expect(testButton).toBeFocused();
      expect(held.requests.length).toBe(1);
    });
  }

  // @input — 키보드 자동 반복은 실제 브라우저에서만 재현된다
  test('「연결 테스트」의 Enter 자동 반복은 결과가 온 뒤 요청을 다시 보내지 않는다 (WD-1867)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    const tested = await mockApi(page, 'POST', '/api/v1/api-connections/test', TEST_OK, { capture: true });
    await page.goto('/admin/api-connections');
    const dialog = await openFilledCreateDialog(page, '반복 테스트 연결');
    const testButton = dialog.getByRole('button', { name: '연결 테스트' });
    await testButton.focus();

    // down 을 up 없이 거듭하면 두 번째부터 event.repeat 인 keydown 이 된다
    await page.keyboard.down('Enter');
    await expect(dialog.getByText('연결 성공')).toBeVisible();
    await expect(testButton).not.toHaveAttribute('aria-disabled', 'true');
    // 초점이 버튼에 남아야 반복이 그 버튼에 닿는다
    await expect(testButton).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expectSingleHeldRequest(() => tested.requests.length, '반복은 요청을 또 보내지 않아야 한다');
  });

  // @input — 닫힘 애니메이션 중의 입력은 실제 브라우저에서만 재현된다
  test('성공해 닫히는 창에서 「연결 테스트」를 눌러도 요청이 나가지 않고 다음 창에 오류가 없다 (WD-1867)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    await mockApi(page, 'POST', '/api/v1/api-connections', { id: 99, name: '닫힘 확인 연결' }, { status: 201 });
    const tested = await mockApi(page, 'POST', '/api/v1/api-connections/test', TEST_OK, { capture: true });
    await page.goto('/admin/api-connections');
    // 닫힘 애니메이션을 늘려 「닫혔지만 아직 화면에 남은」 구간을 결정적으로 만든다
    await page.addStyleTag({ content: '[data-state="closed"] { animation-duration: 3s !important; }' });
    const dialog = await openFilledCreateDialog(page, '닫힘 확인 연결');
    await dialog.getByRole('button', { name: '만들기' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveAttribute('data-state', 'closed');

    await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button', { name: '연결 테스트' })).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(dialog).toHaveCount(0);
    await page.getByRole('button', { name: '새 연결' }).click();
    await expect(dialog.getByLabel(/^연결 이름/)).toBeVisible();
    await expect(dialog.locator('[aria-invalid="true"]')).toHaveCount(0);
    expect(tested.requests.length).toBe(0);
  });

  // @input — 창이 닫혀 초점이 여는 버튼으로 돌아간 뒤의 자동 반복은 실제 브라우저에서만 재현된다
  for (const { openerName, rows } of [
    { openerName: '새 연결', rows: createApiConnections() },
    { openerName: '새 API 연결 만들기', rows: [] },
  ]) {
    test(`Enter 를 누른 채 만들기에 성공해도 「${openerName}」이 창을 다시 열지 않는다 (WD-1867)`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await setupApiConnectionListMocks(page);
      await mockApi(page, 'GET', '/api/v1/api-connections', createApiConnectionPage(rows));
      await mockApi(page, 'POST', '/api/v1/api-connections', { id: 99, name: '다시 열림 확인 연결' }, { status: 201 });
      await page.goto('/admin/api-connections');
      const dialog = await openFilledCreateDialog(page, '다시 열림 확인 연결', openerName);
      // 어느 버튼으로 열었든 닫힌 뒤 초점은 창의 트리거인 머리말 「새 연결」로 돌아간다(빈 목록 버튼은 DialogTrigger 가 아니다)
      const returnTarget = page.getByRole('button', { name: '새 연결' });
      await dialog.getByRole('button', { name: '만들기' }).focus();

      await page.keyboard.down('Enter');
      await expect(page.getByText('API 연결이 생성되었습니다.')).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await expect(returnTarget).toBeFocused();
      // up 없이 거듭하면 event.repeat 인 keydown 이 된다
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      // 창이 늦게 열리는 것까지 잡도록 틈을 준 뒤 센다
      await new Promise((resolve) => setTimeout(resolve, DUPLICATE_WINDOW_MS));
      await expect(dialog).toHaveCount(0);
      await page.keyboard.up('Enter');

      // 버리는 것은 반복뿐이다 — 새로 누르면 열린다
      await page.keyboard.press('Enter');
      await expect(dialog).toBeVisible();
    });
  }

  // @input — 삭제한 버튼이 사라진 뒤의 초점 이동과 키보드 자동 반복은 실제 브라우저에서만 재현된다
  test('추가 헤더 행을 Enter 로 지우면 초점이 이웃 삭제 버튼·「헤더 추가」에 남고, 자동 반복은 더 지우거나 만들지 않는다 (WD-1984)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    await page.goto('/admin/api-connections');
    const dialog = await openFilledCreateDialog(page, '헤더 초점 연결');
    const addButton = dialog.getByRole('button', { name: '헤더 추가' });
    await addButton.click();
    await addButton.click();
    const removeButtons = dialog.getByRole('button', { name: /^추가 헤더 \d+ 삭제$/ });
    const firstRemove = dialog.getByRole('button', { name: '추가 헤더 1 삭제' });
    await expect(removeButtons).toHaveCount(2);

    await firstRemove.focus();
    await page.keyboard.down('Enter');
    await expect(removeButtons).toHaveCount(1);
    await expect(firstRemove).toBeFocused();
    // up 없이 거듭하면 event.repeat 인 keydown 이 된다 — 옮겨 간 삭제 버튼이 남은 행을 지우면 안 된다
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await expect(removeButtons).toHaveCount(1);
    await expect(firstRemove).toBeFocused();
    await page.keyboard.up('Enter');

    // 마지막 행을 지운 Enter 를 누른 채여도 「헤더 추가」가 행을 다시 만들지 않는다
    await page.keyboard.down('Enter');
    await expect(removeButtons).toHaveCount(0);
    await expect(addButton).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(removeButtons).toHaveCount(0);
    await expect(addButton).toBeFocused();
  });
});

/**
 * API 연결 목록 — 띄어쓰기 없는 긴 이름·Base URL·설명 (WD-559, WD-634)
 * - 긴 값이 칸을 늘려 삭제 칸이 화면 밖으로 밀렸다. 1280·1024 두 폭에서 표가 들어맞고 말줄임된다.
 */
test.describe('API 연결 목록 긴 값 말줄임 (WD-559)', { tag: '@layout' }, () => {
  const LONG_NAME = 'A'.repeat(100);
  // 150자 URL — 'https://api.example.com/'(24자) + 126자
  const LONG_URL = `https://api.example.com/${'p'.repeat(126)}`;
  const LONG_DESC = '설'.repeat(100);
  const NAME = '기상청 단기예보 API 연결';
  const URL = 'https://apis.data.go.kr/1360000';
  const DESC = '기상 예보 조회용 키';

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  /** 평범한 길이의 이름·URL·설명 한 행으로 목록을 연다 */
  async function openNormal(page: Page, width: number) {
    await page.setViewportSize({ width, height: 800 });
    await setupApiConnectionListMocks(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/api-connections',
      createApiConnectionPage([createApiConnection({ id: 1, name: NAME, baseUrl: URL, description: DESC })]),
    );
    await page.goto('/admin/api-connections');
    const link = page.getByRole('link', { name: NAME });
    const row = page.getByRole('row').filter({ has: link });
    await expectTableFits(row.getByRole('button', { name: `${NAME} 삭제` }));
    return [link, row.getByText(URL, { exact: true }), row.getByText(DESC, { exact: true })] as const;
  }

  for (const width of TABLE_LAYOUT_WIDTHS) {
    test(`${width}px 에서 긴 이름·URL·설명이 있어도 표가 넘치지 않고 삭제 버튼까지 보인다`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await setupApiConnectionListMocks(page);
      await mockApi(
        page,
        'GET',
        '/api/v1/api-connections',
        createApiConnectionPage([
          // WD-650: 한 번도 확인하지 않은 연결(lastStatus null)은 상태 칸의 가장 넓은 값 「미확인」을 그린다
          createApiConnection({
            id: 1,
            name: LONG_NAME,
            baseUrl: LONG_URL,
            description: LONG_DESC,
            lastStatus: null,
            lastCheckedAt: null,
          }),
          createApiConnection({ id: 2, name: '짧은 연결' }),
        ]),
      );
      await page.goto('/admin/api-connections');

      const link = page.getByRole('link', { name: LONG_NAME });
      const row = page.getByRole('row').filter({ has: link });
      // 상태 칸 배지가 선언 폭(--k 에 들어간 값) 안이어야 다른 칸의 여유와 상관없이 표가 들어맞는다
      await expectBadgesFitDeclaredWidth(row.getByRole('cell').filter({ has: page.getByText('미확인', { exact: true }) }));
      await expectTableFits(row.getByRole('button', { name: `${LONG_NAME} 삭제` }));
      // WD-650: --k(짧은 칸 선언 폭의 합)가 헤더 w-[..] 와 어긋나면 긴 값 상한이 틀어진다
      await expectKMatchesDeclaredWidths(row.getByRole('button', { name: `${LONG_NAME} 삭제` }));
      await expectLongValueTruncated(link, LONG_NAME);
      await expectLongValueTruncated(row.getByText(LONG_URL, { exact: true }), LONG_URL);
      await expectLongValueTruncated(row.getByText(LONG_DESC, { exact: true }), LONG_DESC);
    });
  }

  test('1280px 에서 평범한 길이의 이름·URL·설명은 잘리지 않는다', async ({ authenticatedPage: page }) => {
    for (const el of await openNormal(page, 1280)) await expectValueNotTruncated(el);
  });

  // 1024px 은 짧은 칸(인증 유형·상태·생성일·삭제)을 빼고 남는 폭이 평범한 이름·URL·설명의 합보다 좁아 셋이 다 보일 수 없다 —
  // 표가 들어맞고 잘린 값의 전체가 title 로 남는지만 본다.
  test('1024px 에서 평범한 길이의 이름·URL·설명이 있어도 표가 들어맞고 전체 값은 title 로 남는다', async ({
    authenticatedPage: page,
  }) => {
    const [link, url, desc] = await openNormal(page, 1024);
    await expect(link).toHaveAttribute('title', NAME);
    await expect(url).toHaveAttribute('title', URL);
    await expect(desc).toHaveAttribute('title', DESC);
  });
});

test.describe('WD-886 마스킹 도움말 버튼 히트 영역', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 관리 화면 권한 가드 통과를 위해 ADMIN 으로 오버라이드한다
    await setupAdminAuth(page);
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test('키 값 도움말 버튼이 32×32 이상이고 행 높이는 늘지 않는다', async ({ authenticatedPage: page }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await page.goto('/admin/api-connections/1');

    const help = page.getByTestId('masked-key-help');
    await expect(help).toBeVisible();
    const box = await help.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(32);
    expect(box!.height).toBeGreaterThanOrEqual(32);
    // 히트 영역만 커지고 아이콘은 14px 그대로다
    const iconBox = await help.locator('svg').boundingBox();
    expect(iconBox!.width).toBeCloseTo(14, 0);

    // 음수 세로 여백 덕에 키 값 행 높이가 버튼 없는 「인증 유형」 행과 같다(1px 오차 허용)
    const valueBox = await page.getByText('***masked***', { exact: true }).boundingBox();
    const plainBox = await page.getByText('인증 유형', { exact: true }).boundingBox();
    expect(Math.abs(valueBox!.height - plainBox!.height)).toBeLessThanOrEqual(1);

    // 버튼 왼쪽 위 모서리 근처(아이콘 바깥 여백)에서도 툴팁이 열린다
    await help.hover({ position: { x: 2, y: 2 } });
    await expect(page.getByText('보안 정책상 마지막 4자리만 표시됩니다.', { exact: false })).toBeVisible();
  });

  test('토큰 도움말 버튼도 32×32 이상이고 행 높이는 늘지 않는다', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/api-connections/1',
      createApiConnection({ id: 1, authType: 'BEARER', maskedAuthConfig: { token: '***masked***' } }),
    );
    await page.goto('/admin/api-connections/1');

    const help = page.getByTestId('masked-token-help');
    await expect(help).toBeVisible();
    const box = await help.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(32);
    expect(box!.height).toBeGreaterThanOrEqual(32);

    // 토큰 행 높이도 버튼 없는 「인증 유형」 행과 같다(1px 오차 허용)
    const valueBox = await page.getByText('***masked***', { exact: true }).boundingBox();
    const plainBox = await page.getByText('인증 유형', { exact: true }).boundingBox();
    expect(Math.abs(valueBox!.height - plainBox!.height)).toBeLessThanOrEqual(1);
  });
});

/**
 * WD-920 — 상세 화면 「지금 확인」: 진행 중·끝난 뒤·실패 뒤에도 버튼이 초점을 잃지 않는다(PendingButton).
 * 결과 요약 라이브 영역·결과 카드 region·토스트 누적은 ApiConnectionDetailPage.test.tsx 로 옮겼다.
 */
test.describe('지금 확인 안내·초점 (WD-920)', () => {
  const TEST_PATH = '/api/v1/api-connections/1/test';
  const OK_BODY = { ok: true, status: 200, latencyMs: 48, errorMessage: null };

  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 쓰기 권한이 있어야 「지금 확인」 버튼이 보인다
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/api-connections/1', { ...createApiConnections()[0], id: 1 });
  });

  test('키보드로 지금 확인을 눌러도 진행 중·끝난 뒤 초점이 버튼에 남고, 연타해도 요청은 한 번만 나간다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const held = await holdApi(page, 'POST', TEST_PATH, 200, OK_BODY);
    await page.goto('/admin/api-connections/1');

    await page.getByRole('button', { name: '지금 확인' }).focus();
    // 빠른 Enter 두 번
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');

    const pending = page.getByRole('button', { name: '확인 중...' });
    await expect(pending).toBeFocused();
    await expect(pending).toHaveAttribute('aria-disabled', 'true');

    // 진행 중 다시 Enter — PendingButton 이 막아 요청은 1회로 유지
    await page.keyboard.press('Enter');
    await expect(pending).toBeFocused();
    await expectSingleHeldRequest(() => held.requests.length);

    held.release();
    const done = page.getByRole('button', { name: '지금 확인' });
    await expect(done).toBeFocused();
    expect(held.requests.length).toBe(1);
  });

  test('요청이 500 이면 초점이 버튼에 남고 오류가 읽히며 낡은 결과 카드는 사라진다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // 먼저 성공 결과를 만들어 카드를 띄운다
    await mockApi(page, 'POST', TEST_PATH, OK_BODY);
    await page.goto('/admin/api-connections/1');
    await page.getByRole('button', { name: '지금 확인' }).click();
    await expect(page.getByRole('region', { name: '최근 테스트 결과' })).toHaveCount(1);

    const failed = await mockApi(page, 'POST', TEST_PATH, { message: '서버 오류' }, { status: 500, capture: true });
    const button = page.getByRole('button', { name: '지금 확인' });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => failed.requests.length).toBe(1);

    await expect(page.locator('[aria-live="polite"]').getByText('서버 오류')).toBeVisible();
    // WD-920: 실패하면 낡은 결과가 남지 않는다
    await expect(page.getByRole('region', { name: '최근 테스트 결과' })).toHaveCount(0);
    await expect(button).toBeFocused();
  });
});

/**
 * WD-1048 — 상세 화면 「저장」·「인증 저장」: 저장 중에도 초점이 버튼에 남고(PendingButton, aria-disabled),
 * 같은 mutation 을 쓰는 두 버튼이 함께 잠기되 「저장 중...」 문구는 누른 쪽에만 보인다.
 */
test.describe('API 연결 상세 저장 중 초점 (WD-1048)', { tag: '@input' }, () => {
  const PATH = '/api/v1/api-connections/1';
  const SAVED = { id: 1, name: '공공 데이터 API', authType: 'BEARER' };

  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 쓰기 권한이 있어야 저장 버튼이 보인다
    await setupAdminAuth(page);
    await setupApiConnectionDetailMocks(page, 1);
  });

  /** 상세를 열고 「인증 정보 변경」으로 편집을 연다 — 두 저장 버튼이 함께 보인다 */
  async function openEdit(page: Page) {
    await page.goto('/admin/api-connections/1');
    await page.getByRole('button', { name: '인증 정보 변경' }).click();
  }

  /** 인증 유형을 Bearer 로 바꾸고 토큰을 채운다 — 목록이 닫힌 뒤 진행한다 */
  async function fillBearer(page: Page) {
    await page.getByLabel('인증 유형').click();
    await page.getByRole('option', { name: 'Bearer Token' }).click();
    await expect(page.getByRole('option')).toHaveCount(0);
    await page.getByPlaceholder('새 토큰을 입력하세요').fill('my-bearer-token-xyz');
  }

  test('「저장」을 키보드로 누르면 저장 중에도 초점이 남고 다시 눌러도 PUT 은 한 번이다 (WD-1048)', async ({
    authenticatedPage: page,
  }) => {
    await openEdit(page);
    const held = await holdApi(page, 'PUT', PATH, 200, SAVED);
    await page.getByLabel('연결 이름').fill('이름만 고침');

    await page.getByRole('button', { name: '저장', exact: true }).focus();
    await page.keyboard.press('Enter');

    const pending = page.getByRole('button', { name: '저장 중...' });
    await expect(pending).toBeFocused();
    await expect(pending).toHaveAttribute('aria-disabled', 'true');
    // 인증 저장 버튼도 함께 잠기지만 이름은 그대로다
    await expect(page.getByRole('button', { name: '인증 저장' })).toHaveAttribute('aria-disabled', 'true');

    await page.keyboard.press('Enter');
    await expectSingleHeldRequest(() => held.requests.length);

    // (WD-1048) 붙잡은 첫 PUT 은 기본 정보 필드만 싣는다 — authType 이 없다
    const infoBody = JSON.parse(held.requests[0] ?? '{}');
    expect(infoBody.name).toBe('이름만 고침');
    expect(infoBody.baseUrl).toBeTruthy();
    expect(infoBody.authType).toBeUndefined();

    held.release();
    const done = page.getByRole('button', { name: '저장', exact: true });
    await expect(done).toBeFocused();
    await expect(done).not.toHaveAttribute('aria-disabled', 'true');
    expect(held.requests.length).toBe(1);
  });

  test('「인증 저장」을 키보드로 누르면 저장 중에도 초점이 남는다 (WD-1048)', async ({
    authenticatedPage: page,
  }) => {
    await openEdit(page);
    const held = await holdApi(page, 'PUT', PATH, 200, SAVED);
    await fillBearer(page);
    const saveAuth = page.getByRole('button', { name: '인증 저장' });
    await saveAuth.focus();
    await expect(saveAuth).toBeFocused();
    await page.keyboard.press('Enter');

    const pending = page.getByRole('button', { name: '저장 중...' });
    await expect(pending).toBeFocused();
    await expect(pending).toHaveAttribute('aria-disabled', 'true');
    // 기본 정보 「저장」 버튼은 함께 잠기지만 이름은 그대로다
    const info = page.getByRole('button', { name: '저장', exact: true });
    await expect(info).toHaveAttribute('aria-disabled', 'true');

    await page.keyboard.press('Enter');
    await expectSingleHeldRequest(() => held.requests.length);
    // (WD-1048) 붙잡은 첫 PUT 은 인증 유형과 입력한 토큰을 싣는다
    const authBody = JSON.parse(held.requests[0] ?? '{}');
    expect(authBody.authType).toBe('BEARER');
    expect(authBody.authConfig.token).toBe('my-bearer-token-xyz');
    held.release();
    // 저장이 끝나면 편집이 닫히고 「인증 정보 변경」으로 돌아간다
    await expect(page.getByRole('button', { name: '인증 정보 변경' })).toBeVisible();
    expect(held.requests.length).toBe(1);
  });

  test('저장이 실패하면 버튼이 풀리고 초점이 남는다 (WD-1048)', async ({ authenticatedPage: page }) => {
    await openEdit(page);
    const failed = await mockApi(page, 'PUT', PATH, { message: '서버 오류' }, { status: 500, capture: true });
    await page.getByLabel('연결 이름').fill('이름만 고침');

    const save = page.getByRole('button', { name: '저장', exact: true });
    await save.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => failed.requests.length).toBe(1);

    await expect(save).toBeFocused();
    await expect(save).not.toHaveAttribute('aria-disabled', 'true');
  });

  test('「인증 저장」이 키보드로 성공하면 닫힌 편집 대신 「인증 정보 변경」에 초점이 간다 (WD-1048)', async ({
    authenticatedPage: page,
  }) => {
    await openEdit(page);
    const held = await holdApi(page, 'PUT', PATH, 200, SAVED);
    await fillBearer(page);

    await page.getByRole('button', { name: '인증 저장' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => held.requests.length).toBe(1);
    held.release();

    await expect(page.getByRole('button', { name: '인증 정보 변경' })).toBeFocused();
  });

  test('「취소」를 키보드로 누르면 「인증 정보 변경」에 초점이 간다 (WD-1048)', async ({ authenticatedPage: page }) => {
    await openEdit(page);
    await page.getByRole('button', { name: '취소' }).focus();
    await page.keyboard.press('Enter');

    await expect(page.getByRole('button', { name: '인증 정보 변경' })).toBeFocused();
  });

  test('저장을 기다리는 동안 다른 칸으로 옮기면 닫힌 뒤 초점을 끌어오지 않는다 (WD-1048)', async ({
    authenticatedPage: page,
  }) => {
    await openEdit(page);
    const held = await holdApi(page, 'PUT', PATH, 200, SAVED);
    await fillBearer(page);

    await page.getByRole('button', { name: '인증 저장' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => held.requests.length).toBe(1);
    const name = page.getByLabel('연결 이름');
    await name.click();
    held.release();

    await expect(page.getByRole('button', { name: '인증 정보 변경' })).toBeVisible();
    await expect(name).toBeFocused();
  });

  test('「인증 정보 변경」을 키보드로 누르면 편집 영역 첫 칸으로 초점이 간다 (WD-1048)', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/admin/api-connections/1');
    // (WD-1048) 공통 훅(useEditModeFocus)이 편집을 열 때 첫 칸(인증 유형)으로 초점을 옮긴다 — 사라진 버튼 자리의 body 로 떨어지지 않는다
    await page.getByRole('button', { name: '인증 정보 변경' }).focus();
    await page.keyboard.press('Enter');

    await expect(page.getByLabel('인증 유형')).toBeFocused();
  });
});

/**
 * API 연결 목록 쪽 나눔·이름 검색 (WD-1557) — 목록이 서버 쪽 나눔(?page=·?q=)으로 바뀐 뒤의 목록 ↔ 상세 왕복 흐름.
 * 주소 쿼리 단독 시험은 vitest(ApiConnectionListPage.test.tsx)가 맡고, 여기서는 실제 라우터로 두 화면을 오가는 것만 본다.
 */
test.describe('API 연결 목록 쪽 나눔·검색 (WD-1557)', { tag: '@flow' }, () => {
  const TOTAL = 45;
  const PAGE_SIZE = 20;

  /** 이름이 「연결 01」~「연결 45」인 연결 45건(접두 0 으로 자릿수를 맞춰 부분 일치 검색이 헷갈리지 않게 한다) */
  const allConnections = Array.from({ length: TOTAL }, (_, i) =>
    createApiConnection({ id: i + 1, name: `연결 ${String(i + 1).padStart(2, '0')}` }),
  );

  /**
   * 서버처럼 목록 요청의 page·size·search 쿼리로 allConnections 를 걸러 자른 페이지 응답을 돌려주고,
   * 받은 요청의 쿼리를 모아 돌려준다. setupApiConnectionListMocks 뒤에 등록해 목록만 덮어쓴다(나중에 등록한 route 가 우선).
   */
  async function mockPagedList(page: Page) {
    await setupApiConnectionListMocks(page);
    const queries: URLSearchParams[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/api-connections',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const params = new URL(route.request().url()).searchParams;
        queries.push(params);
        const pageIndex = Number(params.get('page') ?? '0');
        const size = Number(params.get('size') ?? String(PAGE_SIZE));
        const keyword = (params.get('search') ?? '').trim().toLowerCase();
        const matched = allConnections.filter((c) => c.name.toLowerCase().includes(keyword));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createApiConnectionPage(matched, pageIndex, size)),
        });
      },
    );
    return queries;
  }

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('쪽 나눔: 45건에서 20행과 쪽 이동', async ({ authenticatedPage: page }) => {
    const queries = await mockPagedList(page);
    await page.goto('/admin/api-connections');

    // 첫 쪽: 헤더 1행 + 데이터 20행, 21번째 이름은 아직 없다
    await expect(page.getByRole('link', { name: '연결 01' })).toBeVisible();
    await expect(page.getByRole('row')).toHaveCount(1 + PAGE_SIZE);
    await expect(page.getByRole('link', { name: '연결 21' })).toHaveCount(0);
    expect(queries[0].get('page')).toBe('0');
    expect(queries[0].get('size')).toBe(String(PAGE_SIZE));

    // 쪽 2 로 이동 → 주소에 page=1, 21번째 이름이 보이고 1번째는 사라진다
    await page.getByRole('button', { name: '2 페이지' }).click();
    await expect(page).toHaveURL(/[?&]page=1(&|$)/);
    await expect(page.getByRole('link', { name: '연결 21' })).toBeVisible();
    await expect(page.getByRole('link', { name: '연결 01' })).toHaveCount(0);
    await expect(page.getByRole('row')).toHaveCount(1 + PAGE_SIZE);
    expect(queries[queries.length - 1].get('page')).toBe('1');
  });

  test('검색: q 가 주소에 붙고 결과 없음 안내가 나온다', async ({ authenticatedPage: page }) => {
    const queries = await mockPagedList(page);
    await page.goto('/admin/api-connections');
    await expect(page.getByRole('link', { name: '연결 01' })).toBeVisible();

    const searchBox = page.getByPlaceholder('이름으로 검색...');

    // 부분 일치: 「연결 07」 한 건만 남고 주소에 q 가 붙는다(쪽은 0 이라 생략)
    await searchBox.fill('연결 07');
    await expect(page).toHaveURL(/[?&]q=/);
    await expect(page.getByRole('link', { name: '연결 07' })).toBeVisible();
    await expect(page.getByRole('row')).toHaveCount(2);
    await expect(page).not.toHaveURL(/page=/);
    expect(queries[queries.length - 1].get('search')).toBe('연결 07');

    // 일치하는 이름이 없으면 검색어를 담은 결과 없음 안내가 나온다
    await searchBox.fill('없는이름');
    await expect(page).toHaveURL(/[?&]q=/);
    await expect(page.getByText('에 대한 결과가 없습니다.')).toBeVisible();
    await expect(page.getByText("'없는이름'")).toBeVisible();
    await expect(page.getByRole('link', { name: '연결 07' })).toHaveCount(0);
  });

  test('상세에서 돌아가기 → 같은 쪽·검색어로 돌아온다', async ({ authenticatedPage: page }) => {
    await mockPagedList(page);
    // 쪽 2 의 첫 행(연결 21 = id 21)을 연다
    await setupApiConnectionDetailMocks(page, 21);
    await page.goto('/admin/api-connections?page=1');
    await page.getByRole('link', { name: '연결 21' }).click();
    await expect(page).toHaveURL(/\/admin\/api-connections\/21$/);

    await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
    await expect(page).toHaveURL(/\/admin\/api-connections\?page=1$/);
    await expect(page.getByRole('link', { name: '연결 21' })).toBeVisible();

    // 검색어가 있을 때도 그대로 돌아온다 — 「연결 3」 은 30~39 열 건(연결 30 이 첫 행)
    await page.goto('/admin/api-connections?q=%EC%97%B0%EA%B2%B0%203');
    await expect(page.getByRole('link', { name: '연결 30' })).toBeVisible();
    await setupApiConnectionDetailMocks(page, 30);
    await page.getByRole('link', { name: '연결 30' }).click();
    await expect(page).toHaveURL(/\/admin\/api-connections\/30$/);
    await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
    await expect(page).toHaveURL(/\/admin\/api-connections\?q=/);
    await expect(page.getByPlaceholder('이름으로 검색...')).toHaveValue('연결 3');
    await expect(page.getByRole('link', { name: '연결 30' })).toBeVisible();
  });
});
