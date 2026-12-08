import { createTemplate } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupTemplateListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 리포트 양식(Template) 목록 페이지 E2E 테스트
 * - 기본/커스텀 템플릿 구분, 빈 상태, 새 템플릿 버튼을 검증한다.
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
    await expect(page.getByRole('heading', { name: '리포트' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '리포트 양식' })).toHaveAttribute(
      'data-state',
      'active',
    );

    // 기본 템플릿 섹션 확인
    await expect(page.getByText('기본 템플릿')).toBeVisible();

    // 커스텀 템플릿 섹션 확인
    await expect(page.getByText('커스텀 템플릿')).toBeVisible();

    // 기본 템플릿에 "기본" 뱃지 확인 (createTemplates()의 첫 번째 항목: builtin: true)
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: '기본' })).toBeVisible();

    // createTemplates() 팩토리 실제 이름 확인 — 기본 템플릿 이름
    await expect(page.getByText('일일 현황 리포트')).toBeVisible();

    // createTemplates() 팩토리 실제 이름 확인 — 커스텀 템플릿 이름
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

  test('커스텀 템플릿이 없을 때 빈 상태 메시지와 생성 버튼 하나만 표시한다 (WD-1251)', async ({ authenticatedPage: page }) => {
    // 기본 템플릿만 있고 커스텀 없는 상태로 모킹
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [
      createTemplate({ id: 1, name: '일일 현황 리포트', builtin: true }),
    ]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates');

    // 빈 상태 메시지 확인
    await expect(page.getByText('커스텀 템플릿 없음')).toBeVisible();

    // 생성 CTA 는 빈 상태 카드 안의 「새 템플릿」 하나뿐 (머리글 버튼 중복 제거, WD-1251)
    await expect(page.getByRole('button', { name: '새 템플릿' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: '첫 템플릿 만들기' })).toHaveCount(0);
    const card = page.getByTestId('templates-empty');
    await expect(card.getByRole('button', { name: '새 템플릿' })).toHaveCount(1);

    await card.getByRole('button', { name: '새 템플릿' }).click();
    await expect(page).toHaveURL('/ai-insights/templates/new');
  });

  test('커스텀 템플릿이 있으면 머리글에 「새 템플릿」이 하나 보인다 (WD-1251)', async ({ authenticatedPage: page }) => {
    await setupTemplateListMocks(page);
    await page.goto('/ai-insights/templates');

    await expect(page.getByRole('button', { name: '새 템플릿' })).toHaveCount(1);
  });

  // 20px·h3 없음 = h1 다음 h2 위계 사다리 회복 확인 (WD-892)
  test('섹션 제목은 h1 아래 h2(20px)다 (WD-892)', async ({ authenticatedPage: page }) => {
    await setupTemplateListMocks(page);
    await page.goto('/ai-insights/templates');

    for (const name of ['기본 템플릿', '커스텀 템플릿']) {
      const h2 = page.getByRole('heading', { level: 2, name });
      await expect(h2).toBeVisible();
      expect(await h2.evaluate((el) => getComputedStyle(el).fontSize)).toBe('20px');
      await expect(page.getByRole('heading', { level: 3, name })).toHaveCount(0);
    }
  });

  // 빈 커스텀 목록에서도 섹션 제목이 h2 로 남는지 확인 — 빈 상태 분기 누락 방지 (WD-892)
  test('커스텀 목록이 비어도 「커스텀 템플릿」 h2 가 보인다 (WD-892)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [
      createTemplate({ id: 1, name: '일일 현황 리포트', builtin: true }),
    ]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await page.goto('/ai-insights/templates');

    await expect(page.getByRole('heading', { level: 2, name: '커스텀 템플릿' })).toBeVisible();
  });

  // 20px 로 커진 h2 가 좁은 화면에서 「새 템플릿」 버튼과 겹치거나 화면 밖으로 밀리지 않는지 확인 (WD-892)
  test('375px 에서도 h2 제목 때문에 가로 스크롤이 생기지 않는다 (WD-892)', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await setupTemplateListMocks(page);
    await page.goto('/ai-insights/templates');

    const heading = page.getByRole('heading', { level: 2, name: '커스텀 템플릿' });
    await expect(heading).toBeVisible();
    const h2 = await heading.boundingBox();
    const btn = await page.getByRole('button', { name: '새 템플릿' }).boundingBox();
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
    await page.getByRole('button', { name: '새 템플릿' }).click();

    // 새 템플릿 페이지로 이동 확인
    await expect(page).toHaveURL('/ai-insights/templates/new');
  });

  test('긴 설명을 가진 커스텀 템플릿 카드가 같은 행의 다른 카드와 동일한 높이를 가진다', async ({ authenticatedPage: page }) => {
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

  test('검색어로 커스텀 템플릿 목록을 필터링한다 (#547)', async ({ authenticatedPage: page }) => {
    // 이름이 겹치는 케이스를 포함해 커스텀 템플릿 3개를 모킹한다.
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [
      createTemplate({ id: 1, name: '기본 리포트 템플릿', builtin: true }),
      createTemplate({ id: 2, name: '일간 요약 리포트', builtin: false }),
      createTemplate({ id: 3, name: '일간 요약 리포트 (사본)', builtin: false }),
      createTemplate({ id: 4, name: '주간 통계 리포트', builtin: false }),
    ]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates');

    // 초기 상태: 커스텀 템플릿 3개 모두 노출
    await expect(page.getByText('일간 요약 리포트', { exact: true })).toBeVisible();
    await expect(page.getByText('일간 요약 리포트 (사본)')).toBeVisible();
    await expect(page.getByText('주간 통계 리포트')).toBeVisible();

    // 검색어 입력 → "주간"과 일치하는 항목만 남고 나머지는 사라짐
    const searchInput = page.getByPlaceholder('템플릿 이름으로 검색...');
    await searchInput.fill('주간');

    await expect(page.getByText('주간 통계 리포트')).toBeVisible();
    await expect(page.getByText('일간 요약 리포트', { exact: true })).not.toBeVisible();
    await expect(page.getByText('일간 요약 리포트 (사본)')).not.toBeVisible();

    // 기본 템플릿 섹션은 검색과 무관하게 항상 노출되어야 함
    await expect(page.getByText('기본 리포트 템플릿', { exact: true })).toBeVisible();

    // 일치하는 항목이 없는 검색어 → 빈 결과 메시지 노출
    await searchInput.fill('존재하지않는템플릿');
    await expect(page.getByText('검색 결과 없음')).toBeVisible();
  });

  test('커스텀 템플릿 카드 클릭 시 템플릿 상세 페이지로 이동한다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 커스텀 템플릿 포함 목록 모킹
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

    // 커스텀 템플릿 카드 클릭
    await page.getByText('주간 통계 리포트').click();

    // 상세 페이지로 이동 확인
    await expect(page).toHaveURL('/ai-insights/templates/2');
  });
});
