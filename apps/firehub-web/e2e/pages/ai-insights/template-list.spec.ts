import { createTemplate } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupTemplateListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 리포트 양식(Template) 목록 페이지 E2E 테스트
 * - 기본/커스텀 리포트 양식 구분, 빈 상태, 새 템플릿 버튼을 검증한다.
 */

// 생성·편집·삭제·복제·실행 버튼은 proactive:write 가 있어야 보인다(WD-133) — 이 spec 은 쓰기 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('리포트 양식 목록 페이지', () => {
  test('템플릿 목록이 기본/커스텀으로 구분되어 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 기본(builtin: true) + 커스텀(builtin: false) 템플릿 각 1개씩 모킹
    // createTemplates() → [{id:1, name:'일일 현황 리포트', builtin:true}, {id:2, name:'주간 통계 리포트', builtin:false}]
    await setupTemplateListMocks(page);

    await page.goto('/ai-insights/templates');

    // 리다이렉트 후 리포트 화면의 h1 + 양식 탭 활성 상태를 확인한다
    await expect(page.getByRole('heading', { name: '리포트', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '리포트 양식' })).toHaveAttribute(
      'data-state',
      'active',
    );

    // 기본 리포트 양식 섹션 확인
    await expect(page.getByText('기본 리포트 양식', { exact: true })).toBeVisible();

    // 커스텀 리포트 양식 섹션 확인
    await expect(page.getByText('커스텀 리포트 양식', { exact: true })).toBeVisible();

    // 기본 리포트 양식에 "기본" 뱃지 확인 (createTemplates()의 첫 번째 항목: builtin: true)
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: '기본' })).toBeVisible();

    // createTemplates() 팩토리 실제 이름 확인 — 기본 리포트 양식 이름
    await expect(page.getByText('일일 현황 리포트')).toBeVisible();

    // createTemplates() 팩토리 실제 이름 확인 — 커스텀 리포트 양식 이름
    await expect(page.getByText('주간 통계 리포트')).toBeVisible();
  });

  test('키보드만으로 기본·커스텀 양식을 열 수 있다 — 이름이 링크라 Tab 으로 닿고 Enter 로 열린다 (WD-335)', async ({
    authenticatedPage: page,
  }) => {
    await setupTemplateListMocks(page);
    await page.goto('/ai-insights/templates');

    const builtin = page.getByRole('link', { name: '일일 현황 리포트' });
    const custom = page.getByRole('link', { name: '주간 통계 리포트' });
    await expect(builtin).toHaveAttribute('href', '/ai-insights/templates/1');
    await expect(custom).toHaveAttribute('href', '/ai-insights/templates/2');

    // 「리포트 양식」 탭에서 Tab 을 눌러 가며 기본 양식 이름 링크에 닿는다(예전엔 카드를 건너뛰었다)
    await page.getByRole('tab', { name: '리포트 양식' }).focus();
    let reached = false;
    for (let i = 0; i < 6 && !reached; i++) {
      await page.keyboard.press('Tab');
      reached = await builtin.evaluate((el) => el === document.activeElement);
    }
    expect(reached).toBe(true);

    await custom.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/ai-insights\/templates\/2$/);
  });

  test('커스텀 리포트 양식이 없을 때 빈 상태 메시지와 생성 버튼 하나만 표시한다 (WD-1251)', async ({ authenticatedPage: page }) => {
    // 기본 리포트 양식만 있고 커스텀 없는 상태로 모킹
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [
      createTemplate({ id: 1, name: '일일 현황 리포트', builtin: true }),
    ]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates');

    // 빈 상태 메시지 확인
    await expect(page.getByText('커스텀 리포트 양식 없음')).toBeVisible();

    // 생성 CTA 는 빈 상태 카드 안의 「새 템플릿」 하나뿐 (머리글 버튼 중복 제거, WD-1251)
    await expect(page.getByRole('button', { name: '새 리포트 양식' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: '첫 템플릿 만들기' })).toHaveCount(0);
    const card = page.getByTestId('templates-empty');
    await expect(card.getByRole('button', { name: '새 리포트 양식' })).toHaveCount(1);

    await card.getByRole('button', { name: '새 리포트 양식' }).click();
    await expect(page).toHaveURL('/ai-insights/templates/new');
  });

  test('커스텀 리포트 양식이 있으면 머리글에 「새 템플릿」이 하나 보인다 (WD-1251)', async ({ authenticatedPage: page }) => {
    await setupTemplateListMocks(page);
    await page.goto('/ai-insights/templates');

    await expect(page.getByRole('button', { name: '새 리포트 양식' })).toHaveCount(1);
  });

  // 20px·h3 없음 = h1 다음 h2 위계 사다리 회복 확인 (WD-892)
  test('섹션 제목은 h1 아래 h2(20px)다 (WD-892)', async ({ authenticatedPage: page }) => {
    await setupTemplateListMocks(page);
    await page.goto('/ai-insights/templates');

    for (const name of ['기본 리포트 양식', '커스텀 리포트 양식']) {
      const h2 = page.getByRole('heading', { level: 2, name });
      await expect(h2).toBeVisible();
      expect(await h2.evaluate((el) => getComputedStyle(el).fontSize)).toBe('20px');
      await expect(page.getByRole('heading', { level: 3, name })).toHaveCount(0);
    }
  });

  // 빈 커스텀 목록에서도 섹션 제목이 h2 로 남는지 확인 — 빈 상태 분기 누락 방지 (WD-892)
  test('커스텀 목록이 비어도 「커스텀 리포트 양식」 h2 가 보인다 (WD-892)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [
      createTemplate({ id: 1, name: '일일 현황 리포트', builtin: true }),
    ]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await page.goto('/ai-insights/templates');

    await expect(page.getByRole('heading', { level: 2, name: '커스텀 리포트 양식' })).toBeVisible();
  });

  // 20px 로 커진 h2 가 좁은 화면에서 「새 템플릿」 버튼과 겹치거나 화면 밖으로 밀리지 않는지 확인 (WD-892)
  test('375px 에서도 h2 제목 때문에 가로 스크롤이 생기지 않는다 (WD-892)', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await setupTemplateListMocks(page);
    await page.goto('/ai-insights/templates');

    const heading = page.getByRole('heading', { level: 2, name: '커스텀 리포트 양식' });
    await expect(heading).toBeVisible();
    const h2 = await heading.boundingBox();
    const btn = await page.getByRole('button', { name: '새 리포트 양식' }).boundingBox();
    expect(h2).not.toBeNull();
    expect(btn).not.toBeNull();
    // 제목이 뷰포트 안에 온전히 들어온다
    expect(h2!.x).toBeGreaterThanOrEqual(0);
    expect(h2!.x + h2!.width).toBeLessThanOrEqual(375);
    // 제목과 버튼 사각형이 겹치지 않는다(가로로 떨어지거나 세로로 떨어짐)
    const disjoint =
      h2!.x + h2!.width <= btn!.x || btn!.x + btn!.width <= h2!.x ||
      h2!.y + h2!.height <= btn!.y || btn!.y + btn!.height <= h2!.y;
    expect(disjoint).toBe(true);
    // 시험 이름대로 실제 가로 스크롤이 없음을 단언한다(WD-892 리뷰 후속).
    // 앱 셸이 문서 루트를 잘라(h-dvh overflow-hidden) 페이지는 <main overflow-auto> 안에서 스크롤되므로 main 의 넘침을 잰다.
    const overflow = await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('템플릿 추가 버튼 클릭 시 새 템플릿 페이지로 이동한다', async ({ authenticatedPage: page }) => {
    await setupTemplateListMocks(page);
    // 새 템플릿 페이지에서 필요한 API 모킹
    await mockApi(page, 'GET', '/api/v1/proactive/templates', []);

    await page.goto('/ai-insights/templates');

    // "템플릿 추가" 버튼 클릭
    await page.getByRole('button', { name: '새 리포트 양식' }).click();

    // 새 템플릿 페이지로 이동 확인
    await expect(page).toHaveURL('/ai-insights/templates/new');
  });

  test('긴 설명을 가진 커스텀 리포트 양식 카드가 같은 행의 다른 카드와 동일한 높이를 가진다', async ({ authenticatedPage: page }) => {
    // 긴 설명(line-clamp-2 적용)과 짧은 설명을 가진 카드가 같은 행에 표시될 때 높이 균일 검증
    // Card에 flex flex-col, CardContent에 flex-1 적용으로 CSS Grid stretch 동작 보장
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [
      createTemplate({
        id: 2,
        name: '긴 설명 템플릿',
        description:
          '이것은 매우 긴 설명입니다. '.repeat(10) + '설명이 끝납니다.',
        builtin: false,
      }),
      createTemplate({ id: 3, name: '짧은 설명 템플릿', description: '짧은 설명', builtin: false }),
      createTemplate({ id: 4, name: '설명 없는 템플릿', description: undefined, builtin: false }),
    ]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates');

    // 세 카드 모두 렌더링 확인
    await expect(page.getByText('긴 설명 템플릿')).toBeVisible();
    await expect(page.getByText('짧은 설명 템플릿')).toBeVisible();
    await expect(page.getByText('설명 없는 템플릿')).toBeVisible();

    // 각 카드의 높이를 측정하여 동일한지 검증
    // CSS Grid의 기본 items-stretch 동작 + Card의 flex flex-col로 높이 균일이 보장됨
    const cards = page.locator('.card-hover');
    const cardCount = await cards.count();
    expect(cardCount).toBeGreaterThanOrEqual(3);

    const heights: number[] = [];
    for (let i = 0; i < Math.min(cardCount, 3); i++) {
      const box = await cards.nth(i).boundingBox();
      if (box) heights.push(Math.round(box.height));
    }

    // 같은 행의 모든 카드 높이가 동일해야 함 (CSS Grid stretch 보장)
    const maxHeight = Math.max(...heights);
    const minHeight = Math.min(...heights);
    expect(maxHeight).toBe(minHeight);
  });

  test('검색어로 커스텀 리포트 양식 목록을 필터링한다 (#547)', async ({ authenticatedPage: page }) => {
    // 이름이 겹치는 케이스를 포함해 커스텀 리포트 양식 3개를 모킹한다.
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [
      createTemplate({ id: 1, name: '기본 리포트 템플릿', builtin: true }),
      createTemplate({ id: 2, name: '일간 요약 리포트', builtin: false }),
      createTemplate({ id: 3, name: '일간 요약 리포트 (사본)', builtin: false }),
      createTemplate({ id: 4, name: '주간 통계 리포트', builtin: false }),
    ]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates');

    // 초기 상태: 커스텀 리포트 양식 3개 모두 노출
    await expect(page.getByText('일간 요약 리포트', { exact: true })).toBeVisible();
    await expect(page.getByText('일간 요약 리포트 (사본)')).toBeVisible();
    await expect(page.getByText('주간 통계 리포트')).toBeVisible();

    // 검색어 입력 → "주간"과 일치하는 항목만 남고 나머지는 사라짐
    const searchInput = page.getByPlaceholder('리포트 양식 이름으로 검색...');
    await searchInput.fill('주간');

    await expect(page.getByText('주간 통계 리포트')).toBeVisible();
    await expect(page.getByText('일간 요약 리포트', { exact: true })).not.toBeVisible();
    await expect(page.getByText('일간 요약 리포트 (사본)')).not.toBeVisible();

    // 기본 리포트 양식 섹션은 검색과 무관하게 항상 노출되어야 함
    await expect(page.getByText('기본 리포트 템플릿', { exact: true })).toBeVisible();

    // 일치하는 항목이 없는 검색어 → 빈 결과 메시지 노출
    await searchInput.fill('존재하지않는템플릿');
    await expect(page.getByText('검색 결과 없음')).toBeVisible();
  });

  test('검색어 입력은 멈춘 뒤에 목록에 반영된다 (WD-1402)', async ({ authenticatedPage: page }) => {
    // 커스텀 3건 — 글자마다 즉시 거르지 않고 디바운스(300ms) 뒤 한 번에 반영하는지 본다
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [
      createTemplate({ id: 2, name: '일간 요약 리포트', builtin: false }),
      createTemplate({ id: 3, name: '월간 요약 리포트', builtin: false }),
      createTemplate({ id: 4, name: '주간 통계 리포트', builtin: false }),
    ]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    // 가짜 시계 — 디바운스 타이머를 실제 시간과 무관하게 정확히 300ms 로 흘려 보낸다(타이밍에 기대는 불안정한 단언을 피한다)
    await page.clock.install();
    await page.goto('/ai-insights/templates');
    await expect(page.getByText('일간 요약 리포트')).toBeVisible();
    await page.clock.pauseAt(Date.now() + 60_000);

    // 글자 단위로 입력 — 아직 300ms 가 지나지 않았으므로 목록은 그대로 3건이다(글자마다 거르지 않는다)
    const searchInput = page.getByPlaceholder('리포트 양식 이름으로 검색...');
    await searchInput.pressSequentially('주간');
    await expect(searchInput).toHaveValue('주간');
    await expect(page.getByText('일간 요약 리포트')).toBeVisible();
    await expect(page.getByText('월간 요약 리포트')).toBeVisible();

    // 300ms 가 지나면 한 번에 반영돼 「주간 통계 리포트」 만 남는다
    await page.clock.runFor(300);
    await expect(page.getByText('주간 통계 리포트')).toBeVisible();
    await expect(page.getByText('일간 요약 리포트')).toHaveCount(0);
    await expect(page.getByText('월간 요약 리포트')).toHaveCount(0);

    // 「검색어 지우기」(X) 버튼은 디바운스를 기다리지 않고 바로 전달한다 — 가짜 시계를 흘리지 않았는데도 3건이 돌아온다.
    // (입력칸을 fill('') 로 비우는 것은 일반 입력이라 디바운스를 거친다)
    await page.getByRole('button', { name: '검색어 지우기' }).click();
    await expect(searchInput).toHaveValue('');
    await expect(page.getByText('일간 요약 리포트')).toBeVisible();
    await expect(page.getByText('월간 요약 리포트')).toBeVisible();
    await expect(page.getByText('주간 통계 리포트')).toBeVisible();
  });

  test('커스텀 리포트 양식 카드 클릭 시 템플릿 상세 페이지로 이동한다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 커스텀 리포트 양식 포함 목록 모킹
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [
      createTemplate({ id: 2, name: '주간 통계 리포트', builtin: false }),
    ]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    // 상세 페이지 API 모킹
    await mockApi(
      page,
      'GET',
      '/api/v1/proactive/templates/2',
      createTemplate({ id: 2, name: '주간 통계 리포트', builtin: false }),
    );

    await page.goto('/ai-insights/templates');

    // 커스텀 리포트 양식 카드 클릭
    await page.getByText('주간 통계 리포트').click();

    // 상세 페이지로 이동 확인
    await expect(page).toHaveURL('/ai-insights/templates/2');
  });

  // WD-1250: 양식 조회 실패 안내에 서버 사유와 「다시 시도」를 보인다. 응답을 테스트 중에 바꿀 수 있게 가로챈다.
  async function enterWithTemplatesError(page: import('@playwright/test').Page) {
    let current: { status: number; body: unknown } = {
      status: 500,
      body: { message: '요청을 처리하지 못했습니다' },
    };
    let calls = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/templates',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        calls += 1;
        return route.fulfill({
          status: current.status,
          contentType: 'application/json',
          body: JSON.stringify(current.body),
        });
      },
    );
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await page.goto('/ai-insights/reports?tab=templates');
    await expect(page.getByTestId('templates-error')).toBeVisible();
    return {
      setOutcome: (next: { status: number; body: unknown }) => {
        current = next;
      },
      calls: () => calls,
    };
  }

  test('양식 조회가 500 이면 서버 사유와 「다시 시도」를 보인다 (WD-1250)', async ({
    authenticatedPage: page,
  }) => {
    await enterWithTemplatesError(page);
    const box = page.getByTestId('templates-error');
    await expect(box).toContainText('리포트 양식을 불러오지 못했습니다');
    await expect(box).toContainText('요청을 처리하지 못했습니다');
    await expect(box.getByRole('alert')).toContainText('요청을 처리하지 못했습니다');
    await expect(box.getByRole('button', { name: '다시 시도' })).toBeVisible();
    // 빈 상태로 오인되지 않는다 — 실패 안내가 보이는 것을 확인한 뒤이므로 경합이 없다
    await expect(page.getByText('커스텀 리포트 양식 없음')).toHaveCount(0);
  });

  test('양식 조회 500 → 다시 시도 → 성공하면 양식 목록이 보인다 (WD-1250)', async ({
    authenticatedPage: page,
  }) => {
    const list = await enterWithTemplatesError(page);
    list.setOutcome({
      status: 200,
      body: [createTemplate({ id: 1, name: '복구된 기본 양식', builtin: true })],
    });
    await page.getByRole('button', { name: '다시 시도' }).click();

    await expect(page.getByText('복구된 기본 양식')).toBeVisible();
    await expect(page.getByTestId('templates-error')).toHaveCount(0);
    // 누른 버튼이 사라져도 초점이 body 로 떨어지지 않고 첫 섹션 제목으로 옮겨진다
    await expect(page.getByRole('heading', { name: '기본 리포트 양식' })).toBeFocused();
  });

  test('양식 조회 500 → 다시 시도 → 또 500 이면 초점이 「다시 시도」 버튼에 남는다 (WD-1250)', async ({
    authenticatedPage: page,
  }) => {
    const list = await enterWithTemplatesError(page);
    const before = list.calls();
    const retry = page.getByRole('button', { name: '다시 시도' });
    await retry.click();
    // 재조회 요청이 실제로 나갔는지 먼저 확인한다
    await expect.poll(() => list.calls()).toBeGreaterThan(before);
    // 재조회(와 앱의 1회 재시도)가 끝나 잠금이 풀리고 사유가 다시 보인 뒤에도 초점이 같은 버튼에 있다
    await expect(retry).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
    await expect(page.getByTestId('templates-error')).toContainText('요청을 처리하지 못했습니다');
    await expect(retry).toBeFocused();
  });

  test('양식을 받은 뒤 재조회만 실패하면 받아 둔 목록을 유지한다 (WD-1250)', async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    let failing = false;
    let calls = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/templates',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        calls += 1;
        return failing
          ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '서버 오류' }) })
          : route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify([createTemplate({ id: 2, name: '유지 양식', builtin: false })]),
            });
      },
    );
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await page.goto('/ai-insights/reports?tab=templates');
    await expect(page.getByText('유지 양식', { exact: true })).toBeVisible();

    // staleTime(30초)을 넘긴 뒤 탭을 떠났다 돌아오면 목록 쿼리가 재조회된다 — 그 재조회만 실패시킨다
    await page.clock.fastForward(31_000);
    const before = calls;
    failing = true;
    await page.getByRole('tab', { name: '생성된 리포트' }).click();
    await page.getByRole('tab', { name: '리포트 양식' }).click();
    // 재조회 + 앱의 1회 재시도까지 모두 실패 응답을 받은 뒤에 확인한다
    await expect.poll(() => calls, { timeout: 15_000 }).toBeGreaterThanOrEqual(before + 2);
    await page.clock.runFor(5_000);

    await expect(page.getByText('유지 양식', { exact: true })).toBeVisible();
    await expect(page.getByTestId('templates-error')).toHaveCount(0);
  });
  // WD-1443: 받아 둔 커스텀 목록이 비어 있어도(캐시된 []) 재조회 실패는 「없음」이 아니라 오류 상자 + 다시 시도로 알린다.
  // staleTime(30초)을 넘긴 뒤 탭을 떠났다 돌아오는 앱 안 이동으로, 캐시 [] 를 둔 채 재조회를 일으킨다.
  async function enterWithCachedEmptyTemplates(page: import('@playwright/test').Page, firstBody: unknown[] = []) {
    await page.clock.install();
    let failing = false;
    let failStatus = 500;
    let calls = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/templates',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        calls += 1;
        return failing
          ? route.fulfill({ status: failStatus, contentType: 'application/json', body: JSON.stringify({ message: '양식 저장소 점검 중' }) })
          : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(firstBody) });
      },
    );
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await page.goto('/ai-insights/reports?tab=templates');
    await expect(page.getByText('커스텀 리포트 양식 없음')).toBeVisible();

    await page.clock.fastForward(31_000);
    const before = calls;
    failing = true;
    await page.getByRole('tab', { name: '생성된 리포트' }).click();
    await page.getByRole('tab', { name: '리포트 양식' }).click();
    // 재조회 + 앱의 1회 재시도까지 모두 실패 응답을 받은 뒤에 확인한다
    await expect.poll(() => calls, { timeout: 15_000 }).toBeGreaterThanOrEqual(before + 2);
    await page.clock.runFor(5_000);
    // status: 실패 응답 코드(기본 500) — 403·4xx 분기 시험용
    return { setFailing: (v: boolean, status = 500) => { failing = v; failStatus = status; } };
  }

  test('캐시된 빈 양식 목록 위 재조회가 500 이면 오류 상자와 「다시 시도」를 보이고 「없음」은 보이지 않는다 (WD-1443)', async ({
    authenticatedPage: page,
  }) => {
    await enterWithCachedEmptyTemplates(page);
    const box = page.getByTestId('templates-error');
    await expect(box).toContainText('양식 저장소 점검 중');
    await expect(box.getByRole('button', { name: '다시 시도' })).toBeVisible();
    await expect(page.getByText('커스텀 리포트 양식 없음')).toHaveCount(0);
  });

  test('캐시된 빈 양식 목록 위 재조회 실패 → 다시 시도 → 성공(여전히 빈)이면 빈 상태로 돌아오고 오류 상자가 사라진다 (WD-1443)', async ({
    authenticatedPage: page,
  }) => {
    const ctl = await enterWithCachedEmptyTemplates(page);
    await expect(page.getByTestId('templates-error')).toBeVisible();
    ctl.setFailing(false);
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByText('커스텀 리포트 양식 없음')).toBeVisible();
    await expect(page.getByTestId('templates-error')).toHaveCount(0);
    // 눌렀던 버튼이 사라져도 초점이 body 로 떨어지지 않고 첫 섹션 제목으로 옮겨진다
    await expect(page.getByRole('heading', { name: '기본 리포트 양식' })).toBeFocused();
  });

  // 운영에서는 기본 리포트 양식이 항상 응답에 섞여 오므로 실제 경로는 「기본 리포트 양식 있음 + 커스텀 0건 + 재조회 실패」다 —
  // 기본 리포트 양식 목록은 그대로 두고 커스텀 자리에만 오류와 「다시 시도」를 보인다.
  test('기본 리포트 양식만 받아 둔 채 재조회가 500 이면 기본 리포트 양식은 유지하고 커스텀 자리에 오류와 「다시 시도」를 보인다 (WD-1443)', async ({
    authenticatedPage: page,
  }) => {
    const ctl = await enterWithCachedEmptyTemplates(page, [createTemplate({ id: 1, name: '유지 기본 양식', builtin: true })]);
    const box = page.getByTestId('templates-custom-error');
    await expect(box).toContainText('양식 저장소 점검 중');
    await expect(page.getByText('유지 기본 양식', { exact: true })).toBeVisible();
    await expect(page.getByText('커스텀 리포트 양식 없음')).toHaveCount(0);
    await expect(page.getByTestId('templates-error')).toHaveCount(0);
    // 리뷰 후속: 쓰기 권한자는 커스텀 자리가 오류 상자여도 머리글의 「새 템플릿」으로 만들 수 있다
    await expect(page.getByRole('button', { name: '새 리포트 양식' })).toBeVisible();
    ctl.setFailing(false);
    await box.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByText('커스텀 리포트 양식 없음')).toBeVisible();
    await expect(box).toHaveCount(0);
    await expect(page.getByText('유지 기본 양식', { exact: true })).toBeVisible();
  });

  // 리뷰 후속(WD-1443): 커스텀 자리 오류 상자도 눌린 재시도가 4xx 로 끝나 버튼이 사라지면 초점을 받는다
  test('기본 리포트 양식만 받아 둔 채 재조회 실패 → 다시 시도 → 400 이면 「다시 시도」가 사라지고 초점이 오류 상자로 옮겨진다 (WD-1443)', async ({
    authenticatedPage: page,
  }) => {
    const ctl = await enterWithCachedEmptyTemplates(page, [createTemplate({ id: 1, name: '유지 기본 양식', builtin: true })]);
    const box = page.getByTestId('templates-custom-error');
    await expect(box).toBeVisible();
    ctl.setFailing(true, 400);
    await box.getByRole('button', { name: '다시 시도' }).click();
    await expect(box.getByRole('button', { name: '다시 시도' })).toHaveCount(0, { timeout: 15_000 });
    await expect(box).toBeFocused();
  });

  // 리뷰 후속(WD-1443): 같은 분기의 403 은 서버 문구가 아니라 권한 안내로 알린다
  test('기본 리포트 양식만 받아 둔 채 재조회가 403 이면 커스텀 자리에 권한 안내를 보이고 오류 상자·다시 시도는 없다 (WD-1443)', async ({
    authenticatedPage: page,
  }) => {
    const ctl = await enterWithCachedEmptyTemplates(page, [createTemplate({ id: 1, name: '유지 기본 양식', builtin: true })]);
    await expect(page.getByTestId('templates-custom-error')).toBeVisible();
    ctl.setFailing(true, 403);
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByTestId('templates-custom-forbidden')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('templates-custom-error')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    await expect(page.getByText('유지 기본 양식', { exact: true })).toBeVisible();
  });

  test('양식 조회 500 → 다시 시도 → 403 이면 권한 안내로 바뀌고 초점이 안내에 있다 (WD-1250)', async ({
    authenticatedPage: page,
  }) => {
    const list = await enterWithTemplatesError(page);
    list.setOutcome({ status: 403, body: { message: '권한 없음' } });
    await page.getByRole('button', { name: '다시 시도' }).click();

    const notice = page.getByTestId('templates-forbidden');
    await expect(notice).toBeVisible({ timeout: 15_000 });
    // 눌렀던 버튼이 사라져도 초점이 body 로 떨어지지 않고 안내(래퍼)로 옮겨진다
    await expect(notice.locator('xpath=..')).toBeFocused();
  });

  test('누르지 않은 재조회가 진행되는 동안에도 실패 상자와 「다시 시도」가 유지된다 (WD-1250)', async ({
    authenticatedPage: page,
  }) => {
    let calls = 0;
    let gate: (() => void) | null = null;
    let gated = false;
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/templates',
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        calls += 1;
        // 탭을 다시 열어 일어나는 재조회는 풀어 줄 때까지 붙잡아 「불러오는 중」 전환이 있었는지 볼 수 있게 한다
        if (gated) await new Promise<void>((resolve) => { gate = resolve; });
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: '요청을 처리하지 못했습니다' }),
        });
      },
    );
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await page.goto('/ai-insights/reports?tab=templates');
    await expect(page.getByTestId('templates-error')).toBeVisible({ timeout: 15_000 });

    const before = calls;
    gated = true;
    // 연결이 끊겼다 돌아오면(refetchOnReconnect) 마운트된 채 데이터 없는 실패 쿼리가 (누른 적 없이) 다시 조회된다
    await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
    await expect.poll(() => calls, { timeout: 15_000 }).toBeGreaterThan(before);

    // 응답이 붙잡힌 재조회 중 — 상자가 로딩 문구로 바뀌지 않고 버튼이 그대로 있다
    await expect(page.getByTestId('templates-error')).toBeVisible();
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
    await expect(page.getByText('불러오는 중...')).toHaveCount(0);

    gated = false;
    (gate as (() => void) | null)?.();
    await expect(page.getByTestId('templates-error')).toContainText('요청을 처리하지 못했습니다');
  });

  // WD-1250 리뷰: 403 뒤 다시 연결로 재조회돼도 권한 안내가 실패 상자·로딩 문구로 바뀌지 않는다
  test('403 뒤 다시 연결 재조회 중에도 권한 안내가 유지된다 (WD-1250)', async ({
    authenticatedPage: page,
  }) => {
    let calls = 0;
    let gate: (() => void) | null = null;
    let gated = false;
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/templates',
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        calls += 1;
        if (gated) await new Promise<void>((resolve) => { gate = resolve; });
        return route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ message: '권한 없음' }),
        });
      },
    );
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await page.goto('/ai-insights/reports?tab=templates');
    await expect(page.getByTestId('templates-forbidden')).toBeVisible({ timeout: 15_000 });

    const before = calls;
    gated = true;
    await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
    await expect.poll(() => calls, { timeout: 15_000 }).toBeGreaterThan(before);

    // 응답이 붙잡힌 재조회 중
    await expect(page.getByTestId('templates-error')).toHaveCount(0);
    await expect(page.getByTestId('templates-forbidden')).toBeVisible();

    gated = false;
    (gate as (() => void) | null)?.();
    await expect(page.getByTestId('templates-error')).toHaveCount(0);
    await expect(page.getByTestId('templates-forbidden')).toBeVisible();
  });

  test('오프라인에서 다시 시도해도 실패 상자와 버튼이 남는다 (WD-1250)', async ({
    authenticatedPage: page,
    context,
  }) => {
    await enterWithTemplatesError(page);
    await context.setOffline(true);
    const retry = page.getByRole('button', { name: '다시 시도' });
    await retry.click();

    // 오프라인이라 재조회가 멈춰도(paused) 로딩 문구로 바뀌지 않고 상자·버튼·초점이 남는다
    await expect(page.getByText('불러오는 중...')).toHaveCount(0);
    await expect(page.getByTestId('templates-error')).toBeVisible();
    await expect(retry).toBeVisible();
    await expect(retry).toBeFocused();
    await context.setOffline(false);
  });

  // WD-1250 최종 리뷰: 오프라인에서 누른 재시도는 paused 동안 끝난 것이 아니다 — 다시 연결돼 성공하면 제목으로 초점이 가야 한다
  test('오프라인에서 다시 시도 → 다시 연결돼 200 이면 첫 섹션 제목에 초점이 간다 (WD-1250)', async ({
    authenticatedPage: page,
    context,
  }) => {
    const list = await enterWithTemplatesError(page);
    await context.setOffline(true);
    const retry = page.getByRole('button', { name: '다시 시도' });
    await retry.click();
    await expect(retry).toBeFocused();

    list.setOutcome({
      status: 200,
      body: [createTemplate({ id: 1, name: '복구된 기본 양식', builtin: true })],
    });
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    await expect(page.getByText('복구된 기본 양식')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('heading', { name: '기본 리포트 양식' })).toBeFocused();
  });

  test('오프라인에서 다시 시도 → 다시 연결돼 403 이면 권한 안내에 초점이 간다 (WD-1250)', async ({
    authenticatedPage: page,
    context,
  }) => {
    const list = await enterWithTemplatesError(page);
    await context.setOffline(true);
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();

    list.setOutcome({ status: 403, body: { message: '권한 없음' } });
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    const notice = page.getByTestId('templates-forbidden');
    await expect(notice).toBeVisible({ timeout: 15_000 });
    await expect(notice.locator('xpath=..')).toBeFocused();
  });

  test('양식 조회 500 → 다시 시도 → 400 이면 버튼이 사라져도 초점이 실패 상자에 남는다 (WD-1250)', async ({
    authenticatedPage: page,
  }) => {
    const list = await enterWithTemplatesError(page);
    list.setOutcome({ status: 400, body: { message: '잘못된 요청입니다' } });
    await page.getByRole('button', { name: '다시 시도' }).click();

    const box = page.getByTestId('templates-error');
    await expect(box).toContainText('잘못된 요청입니다', { timeout: 15_000 });
    await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    await expect(box).toBeFocused();
  });

  test('400 실패에는 다시 시도가 없다 (WD-1250)', async ({ authenticatedPage: page }) => {
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/templates',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ message: '잘못된 요청입니다' }),
        });
      },
    );
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await page.goto('/ai-insights/reports?tab=templates');
    await expect(page.getByTestId('templates-error')).toContainText('잘못된 요청입니다');
    await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });
});
