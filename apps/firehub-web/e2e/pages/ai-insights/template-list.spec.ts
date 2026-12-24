import { createTemplate } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupTemplateListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 리포트 양식(Template) 목록 페이지 E2E 테스트
 * - 기본/커스텀 구분·빈 상태·검색·카드 클릭·조회 실패 안내 문구는 ReportTemplatesTab.test.tsx 로 옮겼다(WD-1438).
 * - 여기에는 대표 렌더(@wiring)·키보드 Tab(@input)·「다시 시도」 뒤 초점 이동(@input)·오프라인 재시도(@platform)·기하(@layout)만 남긴다.
 */

// 생성·편집·삭제·복제·실행 버튼은 proactive:write 가 있어야 보인다(WD-133) — 이 spec 은 쓰기 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('리포트 양식 목록 페이지', () => {
  test('템플릿 목록이 기본/커스텀으로 구분되어 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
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

  test('키보드만으로 기본·커스텀 양식을 열 수 있다 — 이름이 링크라 Tab 으로 닿고 Enter 로 열린다 (WD-335)', { tag: '@input' }, async ({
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

  // 20px·h3 없음 = h1 다음 h2 위계 사다리 회복 확인 (WD-892)
  test('섹션 제목은 h1 아래 h2(20px)다 (WD-892)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupTemplateListMocks(page);
    await page.goto('/ai-insights/templates');

    for (const name of ['기본 리포트 양식', '커스텀 리포트 양식']) {
      const h2 = page.getByRole('heading', { level: 2, name });
      await expect(h2).toBeVisible();
      expect(await h2.evaluate((el) => getComputedStyle(el).fontSize)).toBe('20px');
      await expect(page.getByRole('heading', { level: 3, name })).toHaveCount(0);
    }
  });

  // 20px 로 커진 h2 가 좁은 화면에서 「새 템플릿」 버튼과 겹치거나 화면 밖으로 밀리지 않는지 확인 (WD-892)
  test('375px 에서도 h2 제목 때문에 가로 스크롤이 생기지 않는다 (WD-892)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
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

  test('긴 설명을 가진 커스텀 리포트 양식 카드가 같은 행의 다른 카드와 동일한 높이를 가진다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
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

  test('양식 조회 500 → 다시 시도 → 성공하면 양식 목록이 보인다 (WD-1250)', { tag: '@input' }, async ({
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

  test('양식 조회 500 → 다시 시도 → 또 500 이면 초점이 「다시 시도」 버튼에 남는다 (WD-1250)', { tag: '@input' }, async ({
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
    // 탭은 주소가 바뀐 뒤 라우터 전환으로 늦게 그려진다. 그려지기 전에 돌아오면 마지막 누름이 이겨(WD-1823)
    // 양식 탭이 내려가지 않고 재조회도 없다 — 떠난 것을 확인한 뒤 돌아온다(WD-1890).
    await expect(page.getByRole('tab', { name: '생성된 리포트' })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: '리포트 양식' }).click();
    // 재조회 + 앱의 1회 재시도까지 모두 실패 응답을 받은 뒤에 확인한다
    await expect.poll(() => calls, { timeout: 15_000 }).toBeGreaterThanOrEqual(before + 2);
    await page.clock.runFor(5_000);
    // status: 실패 응답 코드(기본 500) — 403·4xx 분기 시험용
    return { setFailing: (v: boolean, status = 500) => { failing = v; failStatus = status; } };
  }

  test('캐시된 빈 양식 목록 위 재조회 실패 → 다시 시도 → 성공(여전히 빈)이면 빈 상태로 돌아오고 오류 상자가 사라진다 (WD-1443)', { tag: '@input' }, async ({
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

  // 리뷰 후속(WD-1443): 커스텀 자리 오류 상자도 눌린 재시도가 4xx 로 끝나 버튼이 사라지면 초점을 받는다
  test('기본 리포트 양식만 받아 둔 채 재조회 실패 → 다시 시도 → 400 이면 「다시 시도」가 사라지고 초점이 오류 상자로 옮겨진다 (WD-1443)', { tag: '@input' }, async ({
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

  test('양식 조회 500 → 다시 시도 → 403 이면 권한 안내로 바뀌고 초점이 안내에 있다 (WD-1250)', { tag: '@input' }, async ({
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

  test('오프라인에서 다시 시도해도 실패 상자와 버튼이 남는다 (WD-1250)', { tag: '@platform' }, async ({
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
  test('오프라인에서 다시 시도 → 다시 연결돼 200 이면 첫 섹션 제목에 초점이 간다 (WD-1250)', { tag: '@platform' }, async ({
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

  test('오프라인에서 다시 시도 → 다시 연결돼 403 이면 권한 안내에 초점이 간다 (WD-1250)', { tag: '@platform' }, async ({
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

  test('양식 조회 500 → 다시 시도 → 400 이면 버튼이 사라져도 초점이 실패 상자에 남는다 (WD-1250)', { tag: '@input' }, async ({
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

  // 연결이 끊겼다 돌아오는 실제 online 이벤트(refetchOnReconnect)가 재조회를 일으키는 경로 — vitest 는 invalidateQueries 로 같은 상태만 본다(WD-1438)
  test('누르지 않은 재조회가 진행되는 동안에도 실패 상자와 「다시 시도」가 유지된다 (WD-1250)', { tag: '@platform' }, async ({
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
});
