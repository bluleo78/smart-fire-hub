import type { Locator, Page } from '@playwright/test';

import { createPlatformUser, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, loginAs, test } from './fixtures/auth.fixture';
import { shadowLayerColor } from './fixtures/focus-ring';

/**
 * 요소의 CSS 전환(transition)이 모두 끝날 때까지 기다린다 (WD-1645 리뷰 후속).
 * transition-all 인 스위치는 상태가 바뀐 직후 계산값이 전환 중간값이라, 그 값으로 단언하면 회귀를 놓친다.
 */
async function waitTransitionsDone(locator: Locator): Promise<void> {
  // finished 를 기다리지 않고 남은 애니메이션 수를 폴링한다 — 전환이 취소(AbortError)·교체돼도 깨지지 않는다
  // (web dialog.fixture.ts 와 같은 방식).
  await expect.poll(() => locator.evaluate((el) => el.getAnimations().length)).toBe(0);
}

/** 필드 단위 검증 400 본문(WD-1200) — 서버가 주는 모양 그대로. */
function validation400(errors: Record<string, string>) {
  return {
    status: 400,
    error: 'Bad Request',
    message: '입력값이 올바르지 않습니다.',
    errors,
    code: 'VALIDATION_FAILED',
  };
}

/** 생성 POST 를 필드 단위 400 으로 막는다. */
async function mockCreate400(page: Page, { errors }: { errors: Record<string, string> }) {
  await mockApi(page, 'POST', '/api/platform/tenants', validation400(errors), { status: 400 });
}

/**
 * 생성 POST 를 붙잡아 둔다 — 제출이 걸린 사이에 다른 칸을 바꿀 시간을 준다.
 * 반환한 함수를 부르면 늦은 400 이 흘러가고, 중간 단계가 실패해도 `finally` 에서 부르면 라우트가 멈추지 않는다.
 */
async function holdCreate400(page: Page, errors: Record<string, string>) {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/platform/tenants', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await held;
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify(validation400(errors)),
    });
  });
  return release;
}

/** Owner 검색 → 옵션 선택 → 제출. 옵션은 Playwright 자동 대기에 맡긴다(디바운스 후 나타남). */
async function pickOwnerAndSubmit(page: Page) {
  await page.getByLabel('초기 Owner').fill('박소');
  await page.getByRole('option', { name: /박소유/ }).click();
  await page.getByRole('button', { name: '테넌트 생성' }).click();
}

/** 사용자 검색 목을 깔고 생성 폼에 이름·식별자를 채운 뒤 Owner 를 골라 제출한다. */
async function submitWithOwner(page: Page) {
  await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
  await page.goto('/tenants/new');
  await page.getByLabel('이름').fill('한빛소방서');
  await page.getByLabel('식별자').fill('hanbit');
  await pickOwnerAndSubmit(page);
}

test.describe('테넌트 생성', () => {
  test('폼과 도움말이 렌더된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await page.goto('/tenants/new');

    await expect(page.getByRole('heading', { name: '테넌트 생성' })).toBeVisible();
    await expect(page.getByLabel('이름')).toBeVisible();
    await expect(page.getByText('조직에 표시될 이름입니다.')).toBeVisible();
    await expect(page.getByLabel('식별자')).toBeVisible();
    await expect(page.getByText('테넌트를 구분하는 고유한 영문 이름입니다. 소문자·숫자·하이픈만 사용합니다.')).toBeVisible();
    await expect(page.getByText('생성 후에는 변경할 수 없습니다.')).toBeVisible();
    await expect(page.getByLabel('초기 Owner')).toBeVisible();
    await expect(
      page.getByText(
        '이 테넌트의 첫 소유자가 될 사용자입니다. 소유자 없이는 아무도 이 테넌트에 로그인할 수 없습니다.',
      ),
    ).toBeVisible();
    // Task 5 검색 엔드포인트는 20건 상한을 넘겨도 잘렸다는 신호를 안 준다 — 정적 안내로 보완한다.
    await expect(
      page.getByText('검색 결과는 최대 20건까지 표시됩니다. 찾는 사용자가 없으면 검색어를 더 좁혀보세요.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: '테넌트 생성' })).toBeVisible();
    await expect(page.getByRole('button', { name: '취소' })).toBeVisible();
  });

  // 세 칸 모두 zod 가 비면 거절하는 필수 칸이라 라벨에 별표가 보여야 한다(WD-1253).
  test('필수 칸 세 개 라벨에 별표가 보인다 (WD-1253)', async ({ authenticatedPage: page }) => {
    await page.goto('/tenants/new');

    for (const name of ['이름', '식별자', '초기 Owner']) {
      await expect(page.locator('label', { hasText: name })).toContainText('*');
    }
  });

  // Owner 를 고른 뒤의 라벨(group 의 Label)에도 별표가 남되, 별표는 aria-hidden 이라 접근 가능 이름은 「초기 Owner」 그대로여야 한다.
  test('Owner 를 고른 뒤에도 별표가 보이고 group 이름은 그대로다 (WD-1253)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    await page.goto('/tenants/new');
    await page.getByLabel('초기 Owner').fill('박소');
    await page.getByRole('option', { name: /박소유/ }).click();

    await expect(page.getByRole('group', { name: '초기 Owner', exact: true })).toBeVisible();
    await expect(page.locator('label', { hasText: '초기 Owner' })).toContainText('*');
  });

  // 검색 입력은 FormField 를 쓰지 않아 별도로 aria-required 를 단다. 별표는 aria-hidden 이라 이름은 「초기 Owner」 그대로.
  test('초기 Owner 검색 입력은 aria-required 이고 이름에 별표가 없다 (WD-1254)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    await page.goto('/tenants/new');

    const search = page.getByRole('combobox', { name: '초기 Owner', exact: true });
    await expect(search).toHaveAttribute('aria-required', 'true');

    await search.fill('박소');
    await page.getByRole('option', { name: /박소유/ }).click();
    await expect(page.getByRole('group', { name: '초기 Owner', exact: true })).toBeVisible();
  });

  test('이름·식별자는 별표 없이 라벨 그대로 불리고 aria-required 가 있다 (WD-1254)', async ({ authenticatedPage: page }) => {
    await page.goto('/tenants/new');

    await expect(page.getByRole('textbox', { name: '이름', exact: true })).toHaveAttribute('aria-required', 'true');
    await expect(page.getByRole('textbox', { name: '식별자', exact: true })).toHaveAttribute('aria-required', 'true');
  });

  test('빈 폼 제출은 클라이언트 검증에서 막힌다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant(), { capture: true });
    await page.goto('/tenants/new');

    await page.getByRole('button', { name: '테넌트 생성' }).click();

    // 세 문구가 **동시에** 떠야 한다. Owner 검증이 zod 밖(제출 콜백 안)에 있으면
    // handleSubmit 이 name/slug 실패 때문에 콜백을 부르지 않아 두 번째 문구가 안 뜬다.
    await expect(page.getByText('이름을 입력하세요.')).toBeVisible();
    await expect(page.getByText('Owner 사용자를 선택하세요.')).toBeVisible();
    await expect(page.getByText('식별자를 입력하세요.')).toBeVisible();
    await page.waitForTimeout(300);
    expect(capture.lastRequest()).toBeUndefined();
  });

  // 세 칸 모두 오류 문구가 칸의 마지막 자식이어야 한다 — Owner 만 도움말 위에 끼면 칸마다 오류 자리가 달라진다(WD-1545).
  test('빈 값 제출 시 세 칸의 오류 문구가 모두 도움말 아래(칸 맨 아래)에 붙는다 (WD-1545)', async ({ authenticatedPage: page }) => {
    await page.goto('/tenants/new');
    await page.getByRole('button', { name: '테넌트 생성' }).click();

    const errors = ['이름을 입력하세요.', '식별자를 입력하세요.', 'Owner 사용자를 선택하세요.'].map((text) =>
      page.getByText(text, { exact: true }),
    );
    for (const error of errors) {
      await expect(error).toBeVisible();
      // 칸 컨테이너의 마지막 자식 = 뒤에 형제가 없다.
      expect(await error.evaluate((el) => el.nextElementSibling === null)).toBe(true);
    }

    const help = await page
      .getByText('이 테넌트의 첫 소유자가 될 사용자입니다.', { exact: false })
      .first()
      .boundingBox();
    const ownerError = await errors[2].boundingBox();
    expect(help).not.toBeNull();
    expect(ownerError).not.toBeNull();
    expect(help!.y).toBeLessThan(ownerError!.y);
  });

  // 이미 떠 있는 Owner 오류는 다시 제출해도 alert 가 반복되지 않는다 — 초점을 옮겨 알린다(WD-1976).
  test('Owner 만 남은 채 다시 제출하면 초기 Owner 검색 입력으로 초점이 간다 (WD-1976)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.goto('/tenants/new');
    const submit = page.getByRole('button', { name: '테넌트 생성' });
    await submit.click();
    await expect(page.getByText('Owner 사용자를 선택하세요.')).toBeVisible();

    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    await submit.click();

    await expect(page.getByRole('combobox', { name: '초기 Owner', exact: true })).toBeFocused();
  });

  // 오류 초점은 화면 순서를 따른다 — 아래쪽 저장소 칸도 틀렸어도 위에 있는 초기 Owner 가 먼저 받는다(WD-1976).
  test('Owner 와 저장소 칸이 함께 틀리면 초기 Owner 검색 입력으로 초점이 간다 (WD-1976)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', [{ backend: 'TIBERO', available: true }]);
    await page.goto('/tenants/new');
    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    await page.getByRole('combobox', { name: '저장소 종류' }).click();
    await page.getByRole('option', { name: 'Tibero' }).click();

    const submit = page.getByRole('button', { name: '테넌트 생성' });
    await submit.click();
    await expect(page.getByText('호스트를 올바르게 입력하세요.')).toBeVisible();
    await submit.click();

    await expect(page.getByRole('combobox', { name: '초기 Owner', exact: true })).toBeFocused();
  });

  test('Owner 를 골랐다가 해제하면 제출이 다시 막힌다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant(), { capture: true });
    await page.goto('/tenants/new');

    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    await page.getByLabel('초기 Owner').fill('박소');
    await page.waitForTimeout(400);
    await page.getByRole('option', { name: /박소유/ }).click();
    // 선택 상태는 접근 가능 이름으로 도달할 수 있어야 한다(div 에 htmlFor 를 걸면 이름이 안 생긴다).
    await expect(page.getByRole('group', { name: '초기 Owner' })).toContainText(
      '박소유 · owner@example.com',
    );

    await page.getByRole('button', { name: 'Owner 선택 해제' }).click();
    await page.getByRole('button', { name: '테넌트 생성' }).click();

    // 해제가 폼 값을 실제로 비우지 않으면 낡은 id 로 POST 가 나간다 — 조용한 오기록이다.
    // 화면 읽기 프로그램에도 알려야 하므로 alert 역할로 잡혀야 한다(WD-1976).
    await expect(page.getByRole('alert').filter({ hasText: 'Owner 사용자를 선택하세요.' })).toBeVisible();
    await page.waitForTimeout(300);
    expect(capture.lastRequest()).toBeUndefined();
  });

  test('잘못된 slug 형식은 서버로 가지 않는다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant(), { capture: true });
    await page.goto('/tenants/new');

    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('-Bad_Slug');
    await page.getByRole('button', { name: '테넌트 생성' }).click();

    await expect(
      page.getByText('식별자는 소문자·숫자·하이픈만 사용할 수 있으며 소문자 또는 숫자로 시작해야 합니다.'),
    ).toBeVisible();
    await page.waitForTimeout(300);
    expect(capture.lastRequest()).toBeUndefined();
  });

  test('Owner 검색은 2자부터 호출하고 고르면 선택 상태가 된다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(
      page,
      'GET',
      '/api/platform/users',
      [createPlatformUser({ id: 42, name: '박소유', email: 'owner@example.com' })],
      { capture: true },
    );
    await page.goto('/tenants/new');

    const owner = page.getByLabel('초기 Owner');
    await owner.fill('박');
    await page.waitForTimeout(400);
    // 1자는 서버 하한(2자) 미만이라 호출하지 않는다.
    expect(capture.lastRequest()).toBeUndefined();

    await owner.fill('박소');
    await page.waitForTimeout(400);
    const req = await capture.waitForRequest();
    expect(req.searchParams.get('q')).toBe('박소');

    await page.getByRole('option', { name: /박소유/ }).click();
    await expect(page.getByText('박소유 · owner@example.com')).toBeVisible();
  });

  test('Owner 검색어는 100자에서 막혀 서버 상한(400)을 넘기지 않는다 (WD-317)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/users', [], { capture: true });
    await page.goto('/tenants/new');

    const owner = page.getByLabel('초기 Owner');
    await owner.fill('가'.repeat(101));
    // 입력란이 서버 상한(100자)에서 잘라 101자째는 들어가지 않는다.
    await expect(owner).toHaveValue('가'.repeat(100));
    const req = await capture.waitForRequest();
    expect(req.searchParams.get('q')).toBe('가'.repeat(100));
    await expect(page.getByText('검색 결과를 불러오지 못했습니다.')).toHaveCount(0);
  });

  test('검색 결과가 없으면 안내 문구를 보여준다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', []);
    await page.goto('/tenants/new');

    await page.getByLabel('초기 Owner').fill('없는사람');
    await page.waitForTimeout(400);
    await expect(page.getByText('검색 결과가 없습니다.')).toBeVisible();
  });

  test('검색 조회 실패는 빈 결과와 다른 문구를 보여준다', async ({ authenticatedPage: page }) => {
    // 양성 대조군: 같은 화면·같은 입력에서 성공 응답이면 "없습니다" 가 뜨는지 먼저 확인한다.
    // 이 없이는 아래 실패 단언이 "그냥 항상 안 보이는" 죽은 로케이터를 통과시킬 수 있다.
    await mockApi(page, 'GET', '/api/platform/users', []);
    await page.goto('/tenants/new');
    const owner = page.getByLabel('초기 Owner');
    await owner.fill('없는사람');
    await page.waitForTimeout(400);
    await expect(page.getByText('검색 결과가 없습니다.')).toBeVisible();
    await expect(page.getByText('검색 결과를 불러오지 못했습니다.')).not.toBeVisible();

    // 이제 같은 화면에서 서버가 500 을 주면: "없습니다" 가 아니라 별도 실패 문구여야 한다.
    // 불러오지 못한 것을 0건이라고 말하면 조작자가 "그런 사람 없음"으로 오해한다.
    await mockApi(page, 'GET', '/api/platform/users', {}, { status: 500 });
    await owner.fill('다시검색');
    await expect(page.getByText('검색 결과를 불러오지 못했습니다.')).toBeVisible();
    await expect(page.getByText('검색 결과가 없습니다.')).not.toBeVisible();
  });

  test('생성 후 목록으로 돌아가면 새 테넌트가 즉시 보인다(캐시 무효화)', async ({
    authenticatedPage: page,
  }) => {
    // 목록 응답이 생성 전후로 달라야 이 단언이 공허하지 않다 — 항상 같은 목록을 주면
    // 무효화가 있든 없든 통과해 버린다. 1회차는 새 테넌트가 없는 목록, 2회차부터는
    // 있는 목록을 준다. 무효화가 없으면 staleTime(30_000) 때문에 재조회가 안 일어나
    // 1회차 응답이 그대로 남아 이 테스트가 빨개진다.
    const beforeList = [createTenant({ id: 1, name: '기존테넌트', slug: 'existing' })];
    const afterList = [
      ...beforeList,
      createTenant({ id: 7, name: '한빛소방서', slug: 'hanbit' }),
    ];
    let listCallCount = 0;
    await page.route(
      (url) => url.pathname === '/api/platform/tenants',
      (route) => {
        if (route.request().method() !== 'GET') {
          return route.fallback();
        }
        listCallCount += 1;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(listCallCount === 1 ? beforeList : afterList),
        });
      },
    );
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    await mockApi(
      page,
      'POST',
      '/api/platform/tenants',
      createTenant({ id: 7, name: '한빛소방서', slug: 'hanbit' }),
      { status: 201 },
    );
    await mockApi(
      page,
      'GET',
      '/api/platform/tenants/7',
      createTenant({ id: 7, name: '한빛소방서', slug: 'hanbit' }),
    );
    await mockApi(page, 'GET', '/api/platform/tenants/7/members', []);

    // 먼저 목록을 방문해 1회차(기존 테넌트만 있는) 응답을 캐시에 채운다.
    // 이후 이동은 반드시 앱 내부 링크/버튼 클릭이어야 한다 — `page.goto()` 로 경로를 바꾸면
    // 브라우저가 실제로 다시 로드되어(SPA 클라이언트 라우팅이 아니라 서버 왕복) QueryClient
    // 인메모리 캐시가 통째로 사라진다. 그러면 무효화가 있든 없든 재방문 시 무조건 새로
    // 조회하게 되어 이 테스트가 아무것도 증명하지 못한다.
    await page.goto('/tenants');
    await expect(page.getByRole('cell', { name: '기존테넌트', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '한빛소방서', exact: true })).not.toBeVisible();

    await page.getByRole('link', { name: '테넌트 생성' }).click();
    // 지연 로딩된 페이지가 완전히 마운트되기 전에 입력하면 react-hook-form 의 register
    // ref 가 아직 붙지 않은 엔드포인트에 값을 채우는 꼴이 되어 조용히 빈 채로 남는다
    // (실측: heading 대기 없이 곧장 fill 하면 제출 시 이름·slug 가 비어 있었다).
    await expect(page.getByRole('heading', { name: '테넌트 생성' })).toBeVisible();
    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    await page.getByLabel('초기 Owner').fill('박소');
    await page.waitForTimeout(400);
    await page.getByRole('option', { name: /박소유/ }).click();
    await page.getByRole('button', { name: '테넌트 생성' }).click();
    await expect(page).toHaveURL('/tenants/7');

    await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
    await expect(page).toHaveURL('/tenants');
    await expect(page.getByRole('cell', { name: '한빛소방서', exact: true })).toBeVisible();
  });

  test('생성에 성공하면 상세로 이동하고 토스트를 띄운다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    const created = createTenant({ id: 7, name: '한빛소방서', slug: 'hanbit' });
    const capture = await mockApi(page, 'POST', '/api/platform/tenants', created, { status: 201, capture: true });
    await mockApi(page, 'GET', '/api/platform/tenants/7', created);
    await mockApi(page, 'GET', '/api/platform/tenants/7/members', []);
    await page.goto('/tenants/new');

    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    await page.getByLabel('초기 Owner').fill('박소');
    await page.waitForTimeout(400);
    await page.getByRole('option', { name: /박소유/ }).click();
    await page.getByRole('button', { name: '테넌트 생성' }).click();

    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({ name: '한빛소방서', slug: 'hanbit', ownerUserId: 42 });
    await expect(page).toHaveURL('/tenants/7');
    await expect(page.getByText('테넌트가 생성되었습니다.')).toBeVisible();
  });

  test('중복 식별자는 식별자 칸 아래에 보이고 칸이 aria-invalid 다 (WD-1200)', async ({ authenticatedPage: page }) => {
    await mockCreate400(page, { errors: { slug: '이미 사용 중인 식별자입니다: hanbit' } });
    await submitWithOwner(page);

    // 프런트가 문구를 다시 쓰지 않는다 — 서버가 유일한 판정자다. 칸 아래 한 곳에만 보이고 일반 문구는 보이지 않는다.
    await expect(page.getByLabel('식별자')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#tenant-slug-error')).toHaveText('이미 사용 중인 식별자입니다: hanbit');
    await expect(page.getByLabel('식별자')).toHaveAttribute('aria-describedby', 'tenant-slug-error');
    await expect(page.getByText('이미 사용 중인 식별자입니다: hanbit')).toHaveCount(1);
    await expect(page.getByText('입력값이 올바르지 않습니다.')).toHaveCount(0);
    await expect(page).toHaveURL('/tenants/new');
  });

  for (const message of ['존재하지 않는 사용자입니다: 42', '비활성화된 계정은 초기 Owner 로 지정할 수 없습니다']) {
    test(`Owner 거부 「${message}」는 Owner 칸 아래에 보인다 (WD-1200)`, async ({ authenticatedPage: page }) => {
      await mockCreate400(page, { errors: { ownerUserId: message } });
      await submitWithOwner(page);

      const owner = page.getByLabel('초기 Owner');
      await expect(owner).toHaveAttribute('aria-invalid', 'true');
      // 거부된 Owner 는 선택이 풀려 칩이 사라지고, 검색어는 비워지며, 초점은 Owner 입력에 있다.
      await expect(page.getByRole('group', { name: '초기 Owner' })).toHaveCount(0);
      await expect(owner).toHaveValue('');
      await expect(owner).toBeFocused();
      await expect(page.getByText(message)).toHaveCount(1);
      await expect(page.getByText('입력값이 올바르지 않습니다.')).toHaveCount(0);
      // 입력의 aria-describedby 가 가리키는 요소가 바로 그 오류 문구다.
      const describedBy = await owner.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      await expect(page.locator(`[id="${describedBy}"]`)).toHaveText(message);
    });
  }

  test('칸 없는 키의 서버 오류는 폼 아래 한 줄로 보인다 (WD-1200)', async ({ authenticatedPage: page }) => {
    await mockCreate400(page, { errors: { 'dataStore.host': '호스트를 입력하세요.' } });
    await submitWithOwner(page);

    await expect(page.getByText('호스트를 입력하세요.')).toHaveCount(1);
    await expect(page.getByText('입력값이 올바르지 않습니다.')).toHaveCount(0);
  });

  test('이전 Owner 오류가 있어도 slug 만 거부된 다음 응답은 새로 고른 Owner 를 지우지 않는다 (WD-1200)', async ({
    authenticatedPage: page,
  }) => {
    let calls = 0;
    await page.route('**/api/platform/tenants', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      calls += 1;
      const errors: Record<string, string> =
        calls === 1
          ? { ownerUserId: '존재하지 않는 사용자입니다: 42' }
          : { slug: '이미 사용 중인 식별자입니다: hanbit' };
      await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify(validation400(errors)) });
    });
    await submitWithOwner(page);
    await expect(page.getByText('존재하지 않는 사용자입니다: 42')).toHaveCount(1);

    // 같은 사용자를 다시 고르고 재제출 — 이번 응답은 slug 만 거부한다.
    await pickOwnerAndSubmit(page);

    await expect(page.getByText('이미 사용 중인 식별자입니다: hanbit')).toHaveCount(1);
    await expect(page.getByRole('group', { name: '초기 Owner' })).toContainText('박소유');
  });

  // 리뷰 후속(#1503): 제출 중에도 픽커가 열려 있어 Owner 를 바꿀 수 있다 — 늦게 온 거부는 보낸 Owner 에 대한 것이라 새 Owner 를 지우면 안 된다.
  test('제출 중 Owner 를 바꾸면 늦게 온 Owner 거부가 새로 고른 Owner 를 지우지 않는다 (WD-1200)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/platform/users', [
      createPlatformUser({ id: 42 }),
      createPlatformUser({ id: 43, name: '김새주', email: 'new@example.com' }),
    ]);
    // 첫 POST 를 붙잡아 두었다가 Owner 를 바꾼 뒤 거부로 풀어 준다.
    const release = await holdCreate400(page, { ownerUserId: '존재하지 않는 사용자입니다: 42' });
    await page.goto('/tenants/new');
    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    await pickOwnerAndSubmit(page);

    // 요청이 도는 동안 Owner 를 김새주로 바꾼다. 중간 단계가 실패해도 붙잡은 POST 는 풀어 정리가 걸리지 않게 한다.
    try {
      await page.getByRole('button', { name: 'Owner 선택 해제' }).click();
      await page.getByLabel('초기 Owner').fill('김새');
      await page.getByRole('option', { name: /김새주/ }).click();
      await expect(page.getByRole('group', { name: '초기 Owner' })).toContainText('김새주');
    } finally {
      release();
    }

    // 거부가 와도 새 Owner 칩은 그대로이고, 옛 Owner 에 대한 문구는 새 Owner 에 붙어 보이지 않는다.
    await expect(page.getByRole('button', { name: '테넌트 생성' })).toBeEnabled();
    await expect(page.getByRole('group', { name: '초기 Owner' })).toContainText('김새주');
    await expect(page.getByText('존재하지 않는 사용자입니다: 42')).toHaveCount(0);
  });

  // WD-1217: 제출 중 식별자를 바꾸면 늦게 온 slug 400 이 지금 입력한 값에 붙지 않는다.
  test('제출 중 식별자를 바꾸면 늦게 온 400 이 지금 값에 붙지 않는다 (WD-1217)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    const release = await holdCreate400(page, { slug: '이미 사용 중인 식별자입니다: hanbit' });
    await page.goto('/tenants/new');
    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    try {
      await pickOwnerAndSubmit(page);
      await page.getByLabel('식별자').fill('hanbit2');
      await expect(page.getByLabel('식별자')).toHaveValue('hanbit2');
    } finally { release(); }

    await expect(page.getByRole('button', { name: '테넌트 생성' })).toBeEnabled();
    // 보낸 hanbit 에 대한 문구는 hanbit2 칸에도 폼 아래 줄에도 붙지 않는다.
    await expect(page.getByText('이미 사용 중인 식별자입니다: hanbit')).toHaveCount(0);
    await expect(page.getByLabel('식별자')).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel('식별자')).toHaveValue('hanbit2');
  });

  // WD-1217: 제출 중 값을 안 건드렸다면 늦게 온 name 400 은 칸에 붙어야 한다 —
  // 비교에 `.trim()` 이 빠지면 원시값('한빛소방서 ')이 보낸 값('한빛소방서')과 달라져 drop 되어 이 테스트가 깨진다.
  test('제출 중 건드리지 않은 이름은 trim 후에도 늦은 400 이 칸에 붙는다 (WD-1217)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    const release = await holdCreate400(page, { name: '공백일 수 없습니다' });
    await page.goto('/tenants/new');
    // zod 가 trim 하므로 서버로는 '한빛소방서' 로 가지만 getValues('name') 은 뒤 공백이 든 원시값을 준다.
    await page.getByLabel('이름').fill('한빛소방서 ');
    await page.getByLabel('식별자').fill('hanbit');
    // 제출 중에는 어떤 입력도 건드리지 않는다 — 이름 칸은 원시값 그대로 남아 있어야 한다.
    try {
      await pickOwnerAndSubmit(page);
      await expect(page.getByRole('button', { name: '테넌트 생성' })).toBeDisabled();
    } finally { release(); }

    // 건드리지 않았으므로 늦은 400 은 지금 칸에 그대로 붙는다(drop 되지 않는다).
    await expect(page.getByText('공백일 수 없습니다')).toBeVisible();
    await expect(page.getByText('공백일 수 없습니다')).toHaveCount(1);
    await expect(page.locator('#tenant-name-error')).toHaveText('공백일 수 없습니다');
    await expect(page.getByLabel('이름')).toHaveAttribute('aria-invalid', 'true');
    // 폼 아래 한 줄(serverFieldError, test id 로 찾음 — 스타일 클래스에 매달리지 않는다)로는 중복해 나오지 않는다.
    await expect(
      page.getByTestId('server-field-error').filter({ hasText: '공백일 수 없습니다' }),
    ).toHaveCount(0);
  });

  // 리뷰 후속(#1548 1번): 제출 중 이름을 바꾸면 늦게 온 name 400 은 전부 버려져 칸에도 폼 아래 줄에도 남지 않는다 —
  // 그런데 생성은 실패한다. 흔적이 하나도 없으면 "결과가 아직 안 나왔다"와 섞이므로 폼 아래에 일반 안내가 떠야 한다.
  test('늦은 400 이 전부 버려지면 폼 아래에 일반 안내가 뜬다 (WD-1217)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    const release = await holdCreate400(page, { name: '이미 사용 중인 이름입니다: 한빛소방서' });
    await page.goto('/tenants/new');
    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    try {
      await pickOwnerAndSubmit(page);
      await page.getByLabel('이름').fill('한빛소방서2');
      await expect(page.getByLabel('이름')).toHaveValue('한빛소방서2');
    } finally { release(); }

    await expect(page.getByRole('button', { name: '테넌트 생성' })).toBeEnabled();
    // 버려진 문구는 칸에도 붙지 않는다.
    await expect(page.getByLabel('이름')).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#tenant-name-error')).toHaveCount(0);
    // 대신 폼 아래 한 줄로 일반 안내가 남는다 — 실패 흔적이 사라지지 않게.
    await expect(page.getByTestId('server-field-error')).toHaveText(
      '보낸 값이 거절됐습니다 — 고친 값으로 다시 제출해 주세요',
    );
  });

  // 리뷰 후속(#1548 2번): 이름을 바꾼 사이에 slug 만 거부됐으면 slug 오류는 칸에 붙되 커서를 빼앗지 않는다.
  // shouldFocus 를 true 로 되돌리면 여기서 이름 칸이 포커스를 잃는다 — 이 테스트가 회귀를 잡는다.
  test('제출 중 이름을 바꾸면 늦은 slug 400 은 칸에 붙이되 커서를 옮기지 않는다 (WD-1217)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    const release = await holdCreate400(page, { slug: '이미 사용 중인 식별자입니다: hanbit' });
    await page.goto('/tenants/new');
    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    try {
      await pickOwnerAndSubmit(page);
      await page.getByLabel('이름').fill('한빛소방서2');
      await expect(page.getByLabel('이름')).toHaveValue('한빛소방서2');
    } finally { release(); }

    await expect(page.getByRole('button', { name: '테넌트 생성' })).toBeEnabled();
    // 버려진 게 아니라 남은 slug 오류는 식별자 칸에 그대로 붙는다(일부만 버리는 경우).
    await expect(page.getByLabel('식별자')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#tenant-slug-error')).toHaveText('이미 사용 중인 식별자입니다: hanbit');
    // 커서는 입력하던 이름 칸에 그대로 — 늦은 오류가 타이핑을 가로채지 않는다.
    await expect(page.getByLabel('이름')).toBeFocused();
    // 버려진 게 아니라 남은 오류가 있으므로 일반 안내는 뜨지 않는다 — 칸 문구가 실제로 보이고 있으면 중복이 아니다.
    await expect(page.getByTestId('server-field-error')).toHaveCount(0);
  });

  // 리뷰 후속(#1503): 거부 뒤의 자동 초점은 한 번만 — 그 뒤 고르고 지우는 초점은 사용자의 조작을 따른다(WD-1976).
  test('Owner 거부 뒤 자동 초점은 한 번만 주고, 다시 고르면 해제 버튼·지우면 입력에 초점이 간다 (WD-1200·WD-1976)', async ({
    authenticatedPage: page,
  }) => {
    await mockCreate400(page, { errors: { ownerUserId: '존재하지 않는 사용자입니다: 42' } });
    await submitWithOwner(page);
    const owner = page.getByLabel('초기 Owner');
    await expect(owner).toBeFocused();

    await owner.fill('박소');
    await page.getByRole('option', { name: /박소유/ }).click();
    const clear = page.getByRole('button', { name: 'Owner 선택 해제' });
    await expect(clear).toBeFocused();
    // 다른 칸으로 옮겨 입력해도 초점을 되가져오지 않는다.
    await page.getByLabel('이름').fill('한빛소방서2');
    await expect(page.getByLabel('이름')).toBeFocused();

    await clear.click();
    await expect(owner).toBeFocused();
  });

  // WD-1976: 고르거나 지우면 누른 버튼이 사라진다 — 키보드 초점이 화면 처음(body)으로 빠지지 않아야 한다.
  for (const key of ['Enter', 'Space']) {
    test(`키보드(${key})로 Owner 를 고르고 지워도 초점이 칸에 남는다 (WD-1976)`, async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42, name: '박소유' })]);
      await page.goto('/tenants/new');
      const owner = page.getByLabel('초기 Owner');
      await owner.fill('박소');
      await page.getByRole('option', { name: /박소유/ }).focus();
      await page.keyboard.press(key);
      const clear = page.getByRole('button', { name: 'Owner 선택 해제' });
      await expect(clear).toBeFocused();
      await expect(clear).toHaveAccessibleDescription(/박소유/);

      await page.keyboard.press(key);
      await expect(owner).toBeFocused();
    });
  }

  // Enter 를 누르고 있으면 반복 keydown 이 옮겨 간 초점에서 다시 눌린다 — 바로 해제되거나 폼이 제출되면 안 된다.
  test('Enter 를 누르고 있어도 고른 Owner 가 바로 풀리거나 폼이 제출되지 않는다 (WD-1976)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42, name: '박소유' })]);
    await page.goto('/tenants/new');
    // 제출 검증은 비동기라 오류 표시로는 「제출하지 않았다」를 볼 수 없다 — submit 이벤트를 직접 센다.
    await page.evaluate(() => {
      document.addEventListener('submit', () => document.body.setAttribute('data-submitted', 'true'), true);
    });
    const owner = page.getByLabel('초기 Owner');
    await owner.fill('박소');
    await page.getByRole('option', { name: /박소유/ }).focus();
    const clear = page.getByRole('button', { name: 'Owner 선택 해제' });
    await page.keyboard.down('Enter');
    await expect(clear).toBeFocused();
    await page.keyboard.down('Enter'); // 두 번째 down 은 repeat
    await page.keyboard.up('Enter');
    await expect(clear).toBeFocused();

    await page.keyboard.down('Enter');
    await expect(owner).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(owner).toBeFocused();
    await expect(page.locator('body')).not.toHaveAttribute('data-submitted', 'true');
  });

  test('메시지만 있는 400 은 폼 아래 한 줄로 보인다 (WD-1200)', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'POST',
      '/api/platform/tenants',
      { status: 400, error: 'Bad Request', message: '데이터셋 저장소 연결 정보가 올바르지 않습니다.' },
      { status: 400 },
    );
    await submitWithOwner(page);

    await expect(page.getByText('데이터셋 저장소 연결 정보가 올바르지 않습니다.')).toHaveCount(1);
  });

  test('이름에 공백만 넣으면 이름 칸에 안내하고 요청을 보내지 않는다(WD-311)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant(), { capture: true });
    await page.goto('/tenants/new');

    await page.getByLabel('이름').fill('   ');
    await page.getByLabel('식별자').fill('hanbit');
    await page.getByLabel('초기 Owner').fill('박소');
    await page.waitForTimeout(400);
    await page.getByRole('option', { name: /박소유/ }).click();
    await page.getByRole('button', { name: '테넌트 생성' }).click();

    await expect(page.getByText('이름을 입력하세요.')).toBeVisible();
    await expect(page.getByText('Validation failed')).toHaveCount(0);
    expect(capture.requests).toHaveLength(0);
  });

  test('이름에 폭 없는 문자만 넣으면 이름 칸에 안내하고 요청을 보내지 않는다 (WD-2074)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant(), { capture: true });
    await page.goto('/tenants/new');

    await page.getByLabel('이름').fill('\u200B');
    await page.getByLabel('식별자').fill('hanbit');
    await pickOwnerAndSubmit(page);

    await expect(page.getByText('이름을 입력하세요.')).toBeVisible();
    await expect(page.getByLabel('이름')).toHaveAttribute('aria-invalid', 'true');
    expect(capture.requests).toHaveLength(0);
  });

  test('서버 필드 오류는 영어 message 대신 해당 칸에 한국어로 보인다(WD-311)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    await mockApi(
      page,
      'POST',
      '/api/platform/tenants',
      { status: 400, error: 'Bad Request', message: 'Validation failed', errors: { name: '공백일 수 없습니다' } },
      { status: 400 },
    );
    await page.goto('/tenants/new');

    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    await page.getByLabel('초기 Owner').fill('박소');
    await page.waitForTimeout(400);
    await page.getByRole('option', { name: /박소유/ }).click();
    await page.getByRole('button', { name: '테넌트 생성' }).click();

    await expect(page.getByText('공백일 수 없습니다')).toBeVisible();
    await expect(page.getByLabel('이름')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel('이름')).toHaveAttribute('aria-describedby', 'tenant-name-error');
    await expect(page.locator('#tenant-name-error')).toHaveText('공백일 수 없습니다');
    await expect(page.getByText('Validation failed')).toHaveCount(0);
  });

  test('서버 오류 문구는 입력을 고치면 사라진다(WD-311)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    await mockApi(
      page,
      'POST',
      '/api/platform/tenants',
      {
        status: 400,
        error: 'Bad Request',
        message: '입력값이 올바르지 않습니다.',
        errors: { slug: '이미 사용 중인 식별자입니다: hanbit' },
        code: 'VALIDATION_FAILED',
      },
      { status: 400 },
    );
    await page.goto('/tenants/new');

    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    await page.getByLabel('초기 Owner').fill('박소');
    await page.waitForTimeout(400);
    await page.getByRole('option', { name: /박소유/ }).click();
    await page.getByRole('button', { name: '테넌트 생성' }).click();
    await expect(page.getByText('이미 사용 중인 식별자입니다: hanbit')).toBeVisible();

    await page.getByLabel('식별자').fill('hanbit-2');
    await expect(page.getByText('이미 사용 중인 식별자입니다: hanbit')).toHaveCount(0);
    await expect(page.getByLabel('식별자')).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('생성 권한이 없으면 폼 대신 권한 배너를 보여준다(M-1)', async ({ page }) => {
    await loginAs(page, ['platform:tenant:read']);
    const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant(), { capture: true });
    await page.goto('/tenants/new');

    await expect(page.getByRole('heading', { name: '테넌트 생성' })).toBeVisible();
    // role 까지 고정한다 — TenantListPage 의 403 테스트와 같은 근거.
    await expect(
      page.getByRole('status').filter({ hasText: '이 작업을 수행할 권한이 없습니다.' }),
    ).toBeVisible();
    // 양성 대조군: 배너만 얹히고 폼은 여전히 그려지는 변이를 잡는다 — 폼 필드/제출 버튼이
    // 실제로 없어야 한다.
    await expect(page.getByLabel('이름')).not.toBeVisible();
    await expect(page.getByRole('button', { name: '테넌트 생성' })).not.toBeVisible();
    expect(capture.requests.length).toBe(0);
  });

  test('제출 후 서버가 403 을 주면 일반 실패가 아니라 권한 메시지를 보여준다(M-1)', async ({
    authenticatedPage: page,
  }) => {
    // 라우트 게이트를 통과한 뒤(전 권한 보유) 서버가 그래도 403 을 주는 경합 상황을 대비한
    // 심층방어 분기. 위 '기타 실패는 토스트로 알린다'(500) 테스트가 양성 대조군이다 —
    // 같은 화면에서 500 은 일반 문구, 403 은 권한 문구여야 한다.
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    await mockApi(page, 'POST', '/api/platform/tenants', {}, { status: 403 });
    await page.goto('/tenants/new');

    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    await page.getByLabel('초기 Owner').fill('박소');
    await page.waitForTimeout(400);
    await page.getByRole('option', { name: /박소유/ }).click();
    await page.getByRole('button', { name: '테넌트 생성' }).click();

    await expect(page.getByText('이 작업을 수행할 권한이 없습니다.')).toBeVisible();
    await expect(page.getByText('테넌트 생성에 실패했습니다.')).not.toBeVisible();
  });

  test('기타 실패는 토스트로 알린다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
    await mockApi(page, 'POST', '/api/platform/tenants', {}, { status: 500 });
    await page.goto('/tenants/new');

    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    await page.getByLabel('초기 Owner').fill('박소');
    await page.waitForTimeout(400);
    await page.getByRole('option', { name: /박소유/ }).click();
    await page.getByRole('button', { name: '테넌트 생성' }).click();

    await expect(page.getByText('테넌트 생성에 실패했습니다.')).toBeVisible();
  });

  test.describe('데이터셋 저장소 선택 (WD-73)', () => {
    const BACKENDS_ALL = [
      { backend: 'POSTGRESQL', available: true },
      { backend: 'TIBERO', available: true },
      { backend: 'MYSQL', available: false },
    ];

    /** 이름·식별자·Owner 를 채운다(저장소 입력 전 공통 단계). */
    async function fillBasics(page: Page) {
      await expect(page.getByRole('heading', { name: '테넌트 생성' })).toBeVisible();
      await page.getByLabel('이름').fill('한빛소방서');
      await page.getByLabel('식별자').fill('hanbit');
      await page.getByLabel('초기 Owner').fill('박소');
      await page.waitForTimeout(400);
      await page.getByRole('option', { name: /박소유/ }).click();
    }

    async function chooseTibero(page: Page) {
      await page.getByRole('combobox', { name: '저장소 종류' }).click();
      await page.getByRole('option', { name: 'Tibero' }).click();
    }

    /** 생성 성공 후 상세 화면이 요구하는 모킹 묶음. */
    async function mockDetail(page: Page) {
      await mockApi(page, 'GET', '/api/platform/tenants/7', createTenant({ id: 7 }));
      await mockApi(page, 'GET', '/api/platform/tenants/7/members', []);
      await mockApi(page, 'GET', '/api/platform/tenants/7/data-store', {
        backend: 'POSTGRESQL',
        accountUsernames: [],
      });
    }

    test('기본은 PostgreSQL 이고 기존 페이로드 그대로 보낸다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant({ id: 7 }), {
        status: 201,
        capture: true,
      });
      await mockDetail(page);
      await page.goto('/tenants/new');

      await expect(page.getByRole('combobox', { name: '저장소 종류' })).toContainText('PostgreSQL (기본)');
      await fillBasics(page);
      await page.getByRole('button', { name: '테넌트 생성' }).click();

      const req = await capture.waitForRequest();
      expect(req.payload).toEqual({ name: '한빛소방서', slug: 'hanbit', ownerUserId: 42 });
      expect(Object.keys(req.payload as object)).not.toContain('dataStore');
    });

    test('사용 불가 백엔드는 선택지에서 비활성으로 보인다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await page.goto('/tenants/new');

      await page.getByRole('combobox', { name: '저장소 종류' }).click();
      const mysql = page.getByRole('option', { name: /MySQL/ });
      await expect(mysql).toContainText('준비 중');
      await expect(mysql).toHaveAttribute('aria-disabled', 'true');
      await expect(page.getByRole('option', { name: 'Tibero' })).not.toHaveAttribute('aria-disabled', 'true');
    });

    test('Tibero DBA 자동 생성 — 연결 정보와 DBA 계정을 보낸다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant({ id: 7 }), {
        status: 201,
        capture: true,
      });
      await mockDetail(page);
      await page.goto('/tenants/new');

      await fillBasics(page);
      await chooseTibero(page);
      // 기본값: 포트 8629, 테이블스페이스 USR, 모드 DBA 자동.
      await expect(page.getByLabel('포트')).toHaveValue('8629');
      await expect(page.getByLabel('테이블스페이스')).toHaveValue('USR');
      await page.getByLabel('호스트').fill('192.168.179.80');
      await page.getByLabel('SID').fill('tibero');
      await page.getByLabel('DBA 계정', { exact: true }).fill('sys');
      await page.getByLabel('DBA 비밀번호').fill('tibero-pw');
      await page.getByRole('button', { name: '테넌트 생성' }).click();

      const req = await capture.waitForRequest();
      expect(req.payload).toEqual({
        name: '한빛소방서',
        slug: 'hanbit',
        ownerUserId: 42,
        dataStore: {
          backend: 'TIBERO',
          host: '192.168.179.80',
          port: 8629,
          database: 'tibero',
          tablespace: 'USR',
          mode: 'DBA_AUTO',
          dba: { username: 'sys', password: 'tibero-pw' },
        },
      });
      await expect(page).toHaveURL('/tenants/7');
    });

    test('연결 테스트 성공·실패 결과를 보여 준다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      const okCapture = await mockApi(
        page,
        'POST',
        '/api/platform/tenants/data-store/test',
        { ok: true, serverVersion: 'Tibero 7 (FS02)', missingPrivileges: [], message: '연결 성공' },
        { capture: true },
      );
      await page.goto('/tenants/new');
      await chooseTibero(page);
      await page.getByLabel('호스트').fill('192.168.179.80');
      await page.getByLabel('SID').fill('tibero');
      await page.getByLabel('DBA 계정', { exact: true }).fill('sys');
      await page.getByLabel('DBA 비밀번호').fill('tibero-pw');

      await page.getByRole('button', { name: '연결 테스트' }).click();
      await expect(page.getByText('Tibero 7 (FS02)')).toBeVisible();
      // 권한까지 확인된 성공은 성공 배너다.
      await expect(page.locator('[data-slot="inline-banner"][data-variant="success"]')).toContainText(
        'Tibero 7 (FS02)',
      );
      const req = await okCapture.waitForRequest();
      expect(req.payload).toEqual({
        backend: 'TIBERO',
        host: '192.168.179.80',
        port: 8629,
        database: 'tibero',
        credentials: { username: 'sys', password: 'tibero-pw' },
      });

      await mockApi(page, 'POST', '/api/platform/tenants/data-store/test', {
        ok: false,
        serverVersion: null,
        missingPrivileges: ['CREATE USER', 'ALTER USER'],
        message: '권한이 부족합니다.',
      });
      await page.getByRole('button', { name: '연결 테스트' }).click();
      await expect(page.getByText('권한이 부족합니다.')).toBeVisible();
      await expect(page.getByText('CREATE USER')).toBeVisible();
      await expect(page.getByText('ALTER USER')).toBeVisible();
      await expect(page.getByText('Tibero 7 (FS02)')).not.toBeVisible();
    });

    test('연결은 됐지만 권한을 확인하지 못하면 경고 배너로 서버 메시지와 버전을 보인다', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await mockApi(page, 'POST', '/api/platform/tenants/data-store/test', {
        ok: true,
        serverVersion: '7.2.6',
        missingPrivileges: null,
        message: '접속은 됐지만 권한을 확인하지 못했습니다: ORA-00942 table or view does not exist',
      });
      await page.goto('/tenants/new');
      await chooseTibero(page);
      await page.getByLabel('호스트').fill('192.168.179.80');
      await page.getByLabel('SID').fill('tibero');
      await page.getByLabel('DBA 계정', { exact: true }).fill('sys');
      await page.getByLabel('DBA 비밀번호').fill('tibero-pw');

      await page.getByRole('button', { name: '연결 테스트' }).click();

      const warning = page.locator('[data-slot="inline-banner"][data-variant="warning"]');
      await expect(warning).toContainText('접속은 됐지만 권한을 확인하지 못했습니다: ORA-00942');
      await expect(warning).toContainText('7.2.6');
      // 순수 성공 배너로 보이면 안 된다.
      await expect(page.locator('[data-slot="inline-banner"][data-variant="success"]')).toHaveCount(0);
    });

    test('연결 테스트 422 는 서버 메시지를 배너로 보인다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await mockApi(
        page,
        'POST',
        '/api/platform/tenants/data-store/test',
        {
          status: 422,
          error: 'Unprocessable Entity',
          code: 'DATA_STORE_PROVISIONING_FAILED',
          message: '연결 테스트를 할 수 없습니다: 드라이버 오류',
        },
        { status: 422 },
      );
      await page.goto('/tenants/new');
      await chooseTibero(page);
      await page.getByLabel('호스트').fill('192.168.179.80');
      await page.getByLabel('SID').fill('tibero');
      await page.getByLabel('DBA 계정', { exact: true }).fill('sys');
      await page.getByLabel('DBA 비밀번호').fill('tibero-pw');

      await page.getByRole('button', { name: '연결 테스트' }).click();

      await expect(page.locator('[data-slot="inline-banner"][data-variant="caution"]')).toContainText(
        '연결 테스트를 할 수 없습니다: 드라이버 오류',
      );
    });

    test('백엔드·방식을 바꾸면 이전 연결 테스트 결과가 사라진다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await mockApi(page, 'POST', '/api/platform/tenants/data-store/test', {
        ok: true,
        serverVersion: 'Tibero 7 (FS02)',
        missingPrivileges: [],
        message: '연결 성공',
      });
      await page.goto('/tenants/new');
      await chooseTibero(page);
      await page.getByLabel('호스트').fill('192.168.179.80');
      await page.getByLabel('SID').fill('tibero');
      await page.getByLabel('DBA 계정', { exact: true }).fill('sys');
      await page.getByLabel('DBA 비밀번호').fill('tibero-pw');
      await page.getByRole('button', { name: '연결 테스트' }).click();
      await expect(page.getByText('Tibero 7 (FS02)')).toBeVisible();

      await page.getByRole('combobox', { name: '프로비저닝 방식' }).click();
      await page.getByRole('option', { name: 'DBA가 스크립트로 생성' }).click();
      await page.getByRole('combobox', { name: '프로비저닝 방식' }).click();
      await page.getByRole('option', { name: 'DBA 계정으로 자동 생성' }).click();

      await expect(page.getByRole('button', { name: '연결 테스트' })).toBeVisible();
      await expect(page.getByText('Tibero 7 (FS02)')).toHaveCount(0);
    });

    test('테이블스페이스를 비우면 페이로드에서 뺀다(서버가 USR 을 쓴다)', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant({ id: 7 }), {
        status: 201,
        capture: true,
      });
      await mockDetail(page);
      await page.goto('/tenants/new');

      await fillBasics(page);
      await chooseTibero(page);
      await page.getByLabel('호스트').fill('192.168.179.80');
      await page.getByLabel('SID').fill('tibero');
      await page.getByLabel('테이블스페이스').fill('   ');
      await page.getByLabel('DBA 계정', { exact: true }).fill('sys');
      await page.getByLabel('DBA 비밀번호').fill('tibero-pw');
      await page.getByRole('button', { name: '테넌트 생성' }).click();

      const req = await capture.waitForRequest();
      const dataStore = (req.payload as { dataStore: Record<string, unknown> }).dataStore;
      expect(Object.keys(dataStore)).not.toContain('tablespace');
      expect(dataStore).toEqual({
        backend: 'TIBERO',
        host: '192.168.179.80',
        port: 8629,
        database: 'tibero',
        mode: 'DBA_AUTO',
        dba: { username: 'sys', password: 'tibero-pw' },
      });
    });

    test('규칙 밖 테이블스페이스·포트는 필드 오류를 보이고 요청을 보내지 않는다', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant(), { capture: true });
      await page.goto('/tenants/new');

      await fillBasics(page);
      await chooseTibero(page);
      await page.getByLabel('호스트').fill('192.168.179.80');
      await page.getByLabel('SID').fill('tibero');
      await page.getByLabel('테이블스페이스').fill('USR" QUOTA');
      // Number('1e3') 는 1000 이지만 숫자만 허용한다.
      await page.getByLabel('포트').fill('1e3');
      await page.getByLabel('DBA 계정', { exact: true }).fill('sys');
      await page.getByLabel('DBA 비밀번호').fill('tibero-pw');
      await page.getByRole('button', { name: '테넌트 생성' }).click();

      await expect(page.getByText('테이블스페이스를 올바르게 입력하세요.')).toBeVisible();
      await expect(page.getByText('포트는 1~65535 범위여야 합니다.')).toBeVisible();
      await page.waitForTimeout(300);
      expect(capture.lastRequest()).toBeUndefined();
    });

    test('스크립트 모드 — 생성 후 스크립트 대화상자를 보여 주고 닫으면 상세로 이동', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      const created = {
        ...createTenant({ id: 7 }),
        dataStoreSetupScript: 'CREATE USER "GENIA_T7" IDENTIFIED BY "abc";',
      };
      const capture = await mockApi(page, 'POST', '/api/platform/tenants', created, {
        status: 201,
        capture: true,
      });
      await mockDetail(page);
      await page.goto('/tenants/new');

      await fillBasics(page);
      await chooseTibero(page);
      await page.getByRole('combobox', { name: '프로비저닝 방식' }).click();
      await page.getByRole('option', { name: 'DBA가 스크립트로 생성' }).click();
      // 스크립트 모드에서는 DBA 입력·연결 테스트가 없다.
      await expect(page.getByLabel('DBA 계정', { exact: true })).toHaveCount(0);
      await expect(page.getByLabel('DBA 비밀번호')).toHaveCount(0);
      await expect(page.getByRole('button', { name: '연결 테스트' })).toHaveCount(0);
      await page.getByLabel('호스트').fill('192.168.179.80');
      await page.getByLabel('SID').fill('tibero');
      await page.getByRole('button', { name: '테넌트 생성' }).click();

      const req = await capture.waitForRequest();
      expect((req.payload as { dataStore: Record<string, unknown> }).dataStore).toEqual({
        backend: 'TIBERO',
        host: '192.168.179.80',
        port: 8629,
        database: 'tibero',
        tablespace: 'USR',
        mode: 'SCRIPT',
      });

      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('CREATE USER "GENIA_T7" IDENTIFIED BY "abc";');
      await expect(dialog).toContainText(
        '이 스크립트는 다시 표시되지 않습니다. 잃어버리면 테넌트 상세에서 재발급하세요.',
      );
      await expect(dialog.getByRole('button', { name: '복사' })).toBeVisible();
      await expect(dialog.getByRole('region', { name: '스크립트 본문' })).toContainText('GENIA_T7');
      // 바깥 클릭·ESC 로는 닫히지 않는다 — 운영자가 확인해야 한다.
      await page.mouse.click(5, 5);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();
      await expect(page).toHaveURL('/tenants/new');

      await dialog.getByRole('button', { name: '확인' }).click();
      await expect(page).toHaveURL('/tenants/7');
    });

    test('MySQL 스크립트 방식 — database·테이블스페이스 없이 보내고 스크립트 대화상자를 보여 준다 (WD-1514)', async ({
      authenticatedPage: page,
    }) => {
      // MySQL 이 켜진(available: true) 설치.
      await mockApi(
        page,
        'GET',
        '/api/platform/tenants/data-store/backends',
        BACKENDS_ALL.map((b) => (b.backend === 'MYSQL' ? { ...b, available: true } : b)),
      );
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      const created = {
        ...createTenant({ id: 7 }),
        dataStoreSetupScript: 'CREATE USER \'GENIA_T7\'@\'%\' IDENTIFIED BY \'abc\';',
      };
      const capture = await mockApi(page, 'POST', '/api/platform/tenants', created, {
        status: 201,
        capture: true,
      });
      await mockDetail(page);
      await page.goto('/tenants/new');

      await fillBasics(page);
      await page.getByRole('combobox', { name: '저장소 종류' }).click();
      await page.getByRole('option', { name: 'MySQL' }).click();
      // MySQL 은 SID·테이블스페이스 칸이 없고 포트는 3306 으로 바뀐다.
      await expect(page.getByLabel('포트')).toHaveValue('3306');
      await expect(page.getByLabel('SID')).toHaveCount(0);
      await expect(page.getByLabel('테이블스페이스')).toHaveCount(0);
      await page.getByRole('combobox', { name: '프로비저닝 방식' }).click();
      await page.getByRole('option', { name: 'DBA가 스크립트로 생성' }).click();
      await page.getByLabel('호스트').fill('192.168.179.81');
      await page.getByRole('button', { name: '테넌트 생성' }).click();

      const req = await capture.waitForRequest();
      const dataStore = (req.payload as { dataStore: Record<string, unknown> }).dataStore;
      expect(dataStore).toEqual({
        backend: 'MYSQL',
        host: '192.168.179.81',
        port: 3306,
        mode: 'SCRIPT',
      });
      expect(Object.keys(dataStore)).not.toContain('database');
      expect(Object.keys(dataStore)).not.toContain('tablespace');

      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('CREATE USER');
      await expect(dialog.getByRole('region', { name: '스크립트 본문' })).toContainText('GENIA_T7');
      await dialog.getByRole('button', { name: '확인' }).click();
      await expect(page).toHaveURL('/tenants/7');
    });

    test('Tibero 필수값 검증', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant(), { capture: true });
      await page.goto('/tenants/new');

      await fillBasics(page);
      await chooseTibero(page);
      await page.getByLabel('포트').fill('0');
      await page.getByLabel('SID').fill('   ');
      await page.getByLabel('DBA 계정', { exact: true }).fill('sys');
      await page.getByRole('button', { name: '테넌트 생성' }).click();

      await expect(page.getByText('호스트를 올바르게 입력하세요.')).toBeVisible();
      await expect(page.getByText('포트는 1~65535 범위여야 합니다.')).toBeVisible();
      await expect(page.getByText('SID 를 올바르게 입력하세요.')).toBeVisible();
      await expect(page.getByText('DBA 비밀번호를 입력하세요.')).toBeVisible();
      await page.waitForTimeout(300);
      expect(capture.lastRequest()).toBeUndefined();
    });

    test('프로비저닝 실패 422 메시지를 그대로 보여 준다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      await mockApi(
        page,
        'POST',
        '/api/platform/tenants',
        {
          status: 422,
          error: 'Unprocessable Entity',
          code: 'DATA_STORE_PROVISIONING_FAILED',
          message: '저장소에 접속하지 못했습니다: 연결 시간 초과',
        },
        { status: 422 },
      );
      await page.goto('/tenants/new');

      await fillBasics(page);
      await chooseTibero(page);
      await page.getByLabel('호스트').fill('192.168.179.80');
      await page.getByLabel('SID').fill('tibero');
      await page.getByLabel('DBA 계정', { exact: true }).fill('sys');
      await page.getByLabel('DBA 비밀번호').fill('tibero-pw');
      await page.getByRole('button', { name: '테넌트 생성' }).click();

      await expect(page.getByText('저장소에 접속하지 못했습니다: 연결 시간 초과')).toBeVisible();
      await expect(page).toHaveURL('/tenants/new');
    });

    /**
     * Tibero 설정으로 제출하고 응답을 붙든 사이 mutate 로 칸을 바꾼 뒤 풀어 준다 — 늦게 온 응답 경합 시험의 공통 단계(WD-1235·WD-1237).
     */
    async function submitHeld(
      page: Page,
      response: { status: number; body: unknown },
      mutate: () => Promise<void>,
      typedName?: string,
    ) {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', BACKENDS_ALL);
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      await page.route('**/api/platform/tenants', async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await held;
        await route.fulfill({
          status: response.status,
          contentType: 'application/json',
          body: JSON.stringify(response.body),
        });
      });
      await page.goto('/tenants/new');
      await fillBasics(page);
      // 이름 끝 공백처럼 fillBasics 의 기본 이름과 다르게 입력해야 하는 경우(WD-1237).
      if (typedName !== undefined) await page.getByLabel('이름').fill(typedName);
      await chooseTibero(page);
      await page.getByLabel('호스트').fill('10.0.0.1');
      await page.getByLabel('SID').fill('tibero');
      await page.getByLabel('DBA 계정', { exact: true }).fill('sys');
      await page.getByLabel('DBA 비밀번호').fill('pw');
      try {
        await page.getByRole('button', { name: '테넌트 생성' }).click();
        await expect(page.getByRole('button', { name: '테넌트 생성' })).toBeDisabled();
        await mutate();
      } finally { release(); }
      await expect(page.getByRole('button', { name: '테넌트 생성' })).toBeEnabled();
    }

    // WD-1235: 제출 중 데이터 저장소 칸을 바꾸면 늦게 온 그 칸의 400 은 낡은 값에 대한 답이라 폼 아래 줄에 남기지 않는다.
    async function submitTiberoHeld(page: Page, errors: Record<string, string>) {
      await submitHeld(page, { status: 400, body: validation400(errors) }, async () => {
        await page.getByLabel('호스트').fill('10.0.0.2');
        await expect(page.getByLabel('호스트')).toHaveValue('10.0.0.2');
      });
    }

    test('제출 중 데이터 저장소 호스트를 바꾸면 늦게 온 그 칸의 400 이 폼 아래 줄에 남지 않는다 (WD-1235)', async ({ authenticatedPage: page }) => {
      await submitTiberoHeld(page, { 'dataStore.host': '호스트에 연결할 수 없습니다: 10.0.0.1' });
      await expect(page.getByText('호스트에 연결할 수 없습니다: 10.0.0.1')).toHaveCount(0);
      await expect(page.getByLabel('호스트')).toHaveValue('10.0.0.2');
    });

    test('제출 중 바꾸지 않은 칸의 늦은 400 은 폼 아래 줄에 남는다 (WD-1235)', async ({ authenticatedPage: page }) => {
      await submitTiberoHeld(page, {
        'dataStore.host': '호스트 오류: 10.0.0.1',
        'dataStore.database': 'SID 오류: tibero',
      });
      await expect(page.getByText('SID 오류: tibero')).toHaveCount(1);
      await expect(page.getByText('SID 오류: tibero')).toBeVisible();
      await expect(page.getByText('호스트 오류: 10.0.0.1')).toHaveCount(0);
    });

    // WD-1237: 제출 중 값을 바꾸면 늦게 온 422·메시지만 있는 400 도 낡은 값에 대한 답이라 폼 아래 줄 대신 토스트로 알린다.
    test.describe('늦게 온 422·메시지만 있는 400 (WD-1237)', () => {
      const PROVISION_422 = {
        status: 422,
        error: 'Unprocessable Entity',
        code: 'DATA_STORE_PROVISIONING_FAILED',
        message: '저장소에 접속하지 못했습니다: 연결 시간 초과',
      };
      const NAME_400 = { status: 400, error: 'Bad Request', message: '이미 같은 이름의 테넌트가 있습니다.' };

      test('제출 중 호스트를 바꾸면 늦은 422 는 폼 아래 줄 대신 토스트로 알린다', async ({ authenticatedPage: page }) => {
        await submitHeld(page, { status: 422, body: PROVISION_422 }, async () => {
          await page.getByLabel('호스트').fill('10.0.0.2');
        });
        const toast = page.locator('[data-sonner-toast]');
        await expect(toast).toContainText('제출한 저장소 설정으로 만들지 못했습니다');
        await expect(toast).toContainText('저장소에 접속하지 못했습니다: 연결 시간 초과');
        await expect(page.locator('form').getByText('저장소에 접속하지 못했습니다: 연결 시간 초과')).toHaveCount(0);
      });

      test('제출 중 저장소를 고쳤다가 되돌리면 늦은 422 는 폼 아래 줄에 남는다', async ({ authenticatedPage: page }) => {
        await submitHeld(page, { status: 422, body: PROVISION_422 }, async () => {
          await page.getByLabel('호스트').fill('10.0.0.2');
          await page.getByLabel('호스트').fill('10.0.0.1');
        });
        await expect(page.getByText('저장소에 접속하지 못했습니다: 연결 시간 초과')).toBeVisible();
        await expect(page.locator('[data-sonner-toast]').getByText('제출한 저장소 설정으로')).toHaveCount(0);
      });

      test('제출 중 이름만 바꾸면 늦은 422 는 폼 아래 줄에 남는다', async ({ authenticatedPage: page }) => {
        await submitHeld(page, { status: 422, body: PROVISION_422 }, async () => {
          await page.getByLabel('이름').fill('한빛소방서2');
        });
        await expect(page.getByText('저장소에 접속하지 못했습니다: 연결 시간 초과')).toBeVisible();
        await expect(page.locator('[data-sonner-toast]').getByText('제출한 저장소 설정으로')).toHaveCount(0);
      });

      test('저장소 접속 실패가 아닌 422 는 이름만 바꿔도 「제출한 값으로」 토스트로 알린다 (리뷰 후속)', async ({ authenticatedPage: page }) => {
        // 422 를 모두 저장소 실패로 보면 이름만 바꾼 폼에 낡은 문구가 폼 아래 줄로 남는다 — 코드로 가른다.
        const OTHER_422 = {
          status: 422,
          error: 'Unprocessable Entity',
          code: 'PLATFORM_DB_FEATURE_UNSUPPORTED',
          message: '플랫폼 DB 가 지원하지 않는 기능입니다: TABLESPACE',
        };
        await submitHeld(page, { status: 422, body: OTHER_422 }, async () => {
          await page.getByLabel('이름').fill('한빛소방서2');
        });
        const toast = page.locator('[data-sonner-toast]');
        await expect(toast).toContainText('제출한 값으로 만들지 못했습니다');
        await expect(toast).toContainText('플랫폼 DB 가 지원하지 않는 기능입니다: TABLESPACE');
        await expect(page.locator('form').getByText('플랫폼 DB 가 지원하지 않는 기능입니다')).toHaveCount(0);
      });

      test('제출 중 이름을 바꾸면 메시지만 있는 400 은 토스트로 알린다', async ({ authenticatedPage: page }) => {
        await submitHeld(page, { status: 400, body: NAME_400 }, async () => {
          await page.getByLabel('이름').fill('한빛소방서2');
        });
        const toast = page.locator('[data-sonner-toast]');
        await expect(toast).toContainText('제출한 값으로 만들지 못했습니다');
        await expect(toast).toContainText('이미 같은 이름의 테넌트가 있습니다.');
        await expect(page.locator('form').getByText('이미 같은 이름의 테넌트가 있습니다.')).toHaveCount(0);
      });

      test('제출 중 아무것도 바꾸지 않으면 메시지만 있는 400 은 폼 아래 줄에 남는다 (이름 끝 공백 포함)', async ({ authenticatedPage: page }) => {
        // 제출 요청의 이름은 trim 되어 있으므로, 지금 폼 값(끝 공백 그대로)도 같은 기준으로 비교해야 낡은 응답으로 오판하지 않는다(WD-1237).
        await submitHeld(page, { status: 400, body: NAME_400 }, async () => {}, '한빛소방서 ');
        await expect(page.locator('form').getByText('이미 같은 이름의 테넌트가 있습니다.')).toBeVisible();
        await expect(page.locator('[data-sonner-toast]').getByText('제출한 값으로 만들지 못했습니다')).toHaveCount(0);
      });
    });
  });

  test.describe('전용 벡터 저장소 선택 (WD-742)', () => {
    const OPTIONS_PATH = '/api/platform/tenants/vector-store/options';
    const TEST_PATH = '/api/platform/tenants/vector-store/test';

    /** 이름·식별자·Owner 를 채운다. */
    async function fillBasics(page: Page) {
      await expect(page.getByRole('heading', { name: '테넌트 생성' })).toBeVisible();
      await page.getByLabel('이름').fill('한빛소방서');
      await page.getByLabel('식별자').fill('hanbit');
      await page.getByLabel('초기 Owner').fill('박소');
      await page.waitForTimeout(400);
      await page.getByRole('option', { name: /박소유/ }).click();
    }

    /** 전용 Qdrant 를 켜고 접속 정보를 채운다(포트는 기본 6334 를 그대로 둔다). */
    async function fillDedicated(page: Page) {
      await page.getByRole('switch', { name: '전용 Qdrant 사용' }).click();
      await expect(page.getByLabel('gRPC 포트')).toHaveValue('6334');
      await page.getByLabel('Qdrant 호스트').fill('qdrant.tenant-a.internal');
      await page.getByLabel('Qdrant API 키').fill('qdrant-secret');
    }

    test('Qdrant 를 쓰지 않는 설치에서는 섹션이 보이지 않는다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', OPTIONS_PATH, { dedicatedSupported: false });
      await page.goto('/tenants/new');

      // 데이터셋 저장소 섹션이 그려진 뒤에도 벡터 저장소 섹션은 없어야 한다.
      await expect(page.getByTestId('data-store-fields')).toBeVisible();
      await page.waitForTimeout(300);
      await expect(page.getByTestId('vector-store-fields')).toHaveCount(0);
      await expect(page.getByRole('switch', { name: '전용 Qdrant 사용' })).toHaveCount(0);
    });

    test('기본은 공유 Qdrant — 켜기 전에는 입력란이 없고 vectorStore 를 보내지 않는다', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', OPTIONS_PATH, { dedicatedSupported: true });
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant({ id: 7 }), {
        status: 201,
        capture: true,
      });
      await page.goto('/tenants/new');

      await expect(page.getByRole('switch', { name: '전용 Qdrant 사용' })).not.toBeChecked();
      await expect(page.getByLabel('Qdrant 호스트')).toHaveCount(0);
      await expect(
        page.getByText('서버에 API 키와 JWT RBAC(QDRANT__SERVICE__JWT_RBAC=true)가 켜져 있어야 합니다.', {
          exact: false,
        }),
      ).toHaveCount(0);
      await fillBasics(page);
      await page.getByRole('button', { name: '테넌트 생성' }).click();

      const req = await capture.waitForRequest();
      expect(req.payload).toEqual({ name: '한빛소방서', slug: 'hanbit', ownerUserId: 42 });
    });

    test('연결 확인 성공·실패 결과를 보여 준다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', OPTIONS_PATH, { dedicatedSupported: true });
      const okCapture = await mockApi(
        page,
        'POST',
        TEST_PATH,
        { ok: true, serverVersion: '1.13.4', message: '연결되었습니다.' },
        { capture: true },
      );
      await page.goto('/tenants/new');
      await fillDedicated(page);
      await expect(page.getByText('QDRANT__SERVICE__JWT_RBAC=true', { exact: false })).toBeVisible();

      await page.getByRole('button', { name: '연결 확인' }).click();
      const okBanner = page.locator('[data-slot="inline-banner"][data-variant="success"]');
      await expect(okBanner).toContainText('1.13.4');
      const req = await okCapture.waitForRequest();
      expect(req.payload).toEqual({
        host: 'qdrant.tenant-a.internal',
        grpcPort: 6334,
        tls: false,
        apiKey: 'qdrant-secret',
      });

      await mockApi(page, 'POST', TEST_PATH, {
        ok: false,
        serverVersion: null,
        message: 'API 키가 거부되었습니다.',
      });
      await page.getByRole('button', { name: '연결 확인' }).click();
      await expect(page.getByText('API 키가 거부되었습니다.')).toBeVisible();
      await expect(page.getByText('1.13.4')).toHaveCount(0);
    });

    test('규칙 밖 호스트·포트·빈 API 키는 필드 오류를 보이고 연결 확인을 부르지 않는다', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', OPTIONS_PATH, { dedicatedSupported: true });
      const capture = await mockApi(page, 'POST', TEST_PATH, { ok: true, serverVersion: '1', message: '' }, {
        capture: true,
      });
      await page.goto('/tenants/new');
      await page.getByRole('switch', { name: '전용 Qdrant 사용' }).click();
      await page.getByLabel('Qdrant 호스트').fill('bad host!');
      await page.getByLabel('gRPC 포트').fill('70000');

      await page.getByRole('button', { name: '연결 확인' }).click();
      await expect(page.getByText('호스트를 올바르게 입력하세요.')).toBeVisible();
      await expect(page.getByText('포트는 1~65535 범위여야 합니다.')).toBeVisible();
      await expect(page.getByText('API 키를 입력하세요.')).toBeVisible();
      await page.waitForTimeout(300);
      expect(capture.lastRequest()).toBeUndefined();
    });

    test('전용 Qdrant 를 켜고 만들면 vectorStore 를 보낸다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', OPTIONS_PATH, { dedicatedSupported: true });
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      const capture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant({ id: 7 }), {
        status: 201,
        capture: true,
      });
      await mockApi(page, 'GET', '/api/platform/tenants/7', createTenant({ id: 7 }));
      await mockApi(page, 'GET', '/api/platform/tenants/7/members', []);
      await mockApi(page, 'GET', '/api/platform/tenants/7/data-store', { backend: 'POSTGRESQL', accountUsernames: [] });
      await mockApi(page, 'GET', '/api/platform/tenants/7/vector-store', {
        dedicated: true,
        host: 'qdrant.tenant-a.internal',
        grpcPort: 6334,
        tls: true,
      });
      await page.goto('/tenants/new');

      await fillBasics(page);
      await fillDedicated(page);
      await page.getByRole('switch', { name: 'TLS 사용' }).click();
      await page.getByRole('button', { name: '테넌트 생성' }).click();

      const req = await capture.waitForRequest();
      expect(req.payload).toEqual({
        name: '한빛소방서',
        slug: 'hanbit',
        ownerUserId: 42,
        vectorStore: { host: 'qdrant.tenant-a.internal', grpcPort: 6334, tls: true, apiKey: 'qdrant-secret' },
      });
      await expect(page).toHaveURL('/tenants/7');
      await expect(page.getByTestId('vector-store-card')).toContainText('qdrant.tenant-a.internal:6334');
    });

    // WD-1645: 켜진 스위치 알약은 링과 같은 인디고라 간격이 없으면 링이 알약과 한 덩이로 보인다 —
    // ring-offset-2(배경색 2px 층) 바깥에 ring 3px 이 그려져 box-shadow 에 5px 층이 생겨야 한다.
    test(
      '켜진·꺼진 스위치 모두 키보드 포커스 링이 배경색 간격으로 알약과 떨어져 보인다 (WD-1645)',
      { tag: '@input' },
      async ({ authenticatedPage: page }) => {
        await mockApi(page, 'GET', OPTIONS_PATH, { dedicatedSupported: true });
        await page.goto('/tenants/new');
        const sw = page.getByRole('switch', { name: '전용 Qdrant 사용' });
        await expect(sw).not.toBeChecked();

        // 키보드 포커스(:focus-visible)를 만든다 — 앞 요소로 갔다가 Tab 으로 돌아온다. 클릭하지 않는다.
        await sw.focus();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        await expect(sw).toBeFocused();

        /** 5px 층(간격 2px + 링 3px)이 나타날 때까지 기다린 뒤 간격·링 색을 단언한다. */
        async function expectGapRing(state: string) {
          let shadow = '';
          await expect
            .poll(async () => (shadow = await sw.evaluate((el) => getComputedStyle(el).boxShadow)), {
              message: `${state} 스위치에 간격 2px + 링 3px(5px 층)이 없다 (WD-1645)`,
            })
            .toContain('0px 0px 0px 5px');
          // transition-all 이라 켠 직후 배경색·그림자가 전환 중일 수 있다 — 전환이 끝난 뒤 값을 다시 읽는다.
          await waitTransitionsDone(sw);
          shadow = await sw.evaluate((el) => getComputedStyle(el).boxShadow);
          const pillColor = await sw.evaluate((el) => getComputedStyle(el).backgroundColor);
          const gapColor = shadowLayerColor(shadow, '2px');
          const ringColor = shadowLayerColor(shadow, '5px');
          expect(gapColor, `${state} 스위치 포커스 링과 알약 사이에 배경색 간격 층이 없다`).not.toBeNull();
          expect(gapColor, `${state} 스위치 포커스 간격 색이 링 색과 같아 간격이 보이지 않는다`).not.toBe(ringColor);
          expect(gapColor, `${state} 스위치 포커스 간격 색이 투명해 아래 링 층이 비친다`).not.toMatch(
            /^(transparent|rgba\(0, 0, 0, 0\))$/,
          );
          // 간격 층이 알약 배경색과 같으면 링이 알약에 붙어 보인다 — 켜진(인디고) 알약에서 특히 본다.
          expect(gapColor, `${state} 스위치 포커스 간격 색이 알약 배경색과 같아 링이 알약에 붙어 보인다`).not.toBe(
            pillColor,
          );
        }

        await expectGapRing('꺼진');
        await page.keyboard.press('Space');
        await expect(sw).toBeChecked();
        await expectGapRing('켜진');
      },
    );

    test('마우스로 누른 스위치에는 포커스 링 간격 층이 생기지 않는다 (WD-1645)', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', OPTIONS_PATH, { dedicatedSupported: true });
      await page.goto('/tenants/new');
      const sw = page.getByRole('switch', { name: '전용 Qdrant 사용' });
      await sw.click();
      await expect(sw).toBeChecked();
      // 마우스 포커스는 :focus-visible 이 아니어야 한다 — focus: 로 바뀌는 회귀를 직접 잡는다.
      expect(await sw.evaluate((el) => el.matches(':focus-visible'))).toBe(false);
      // transition-all 전환 중 값으로 통과하지 않게 전환이 끝난 뒤 그림자를 읽는다.
      await waitTransitionsDone(sw);
      const shadow = await sw.evaluate((el) => getComputedStyle(el).boxShadow);
      expect(shadow).not.toContain('0px 0px 0px 5px');
    });
  });

  // WD-1578: 오류가 뜬 칸만 aria-invalid·aria-describedby 로 낭독기와 오류 문구를 잇고, 오류 없는 칸에는 속성이 없다.
  test.describe('폼 오류 aria 연결 (WD-1578)', () => {
    test('데이터 저장소 오류 칸이 aria 로 연결된다 (WD-1578)', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/data-store/backends', [
        { backend: 'POSTGRESQL', available: true },
        { backend: 'TIBERO', available: true },
      ]);
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      await page.goto('/tenants/new');

      await expect(page.getByRole('heading', { name: '테넌트 생성' })).toBeVisible();
      await page.getByLabel('이름').fill('한빛소방서');
      await page.getByLabel('식별자').fill('hanbit');
      // 저장소 종류 → TIBERO — HOST_PATTERN 검증이 걸리는 조건부 렌더라 호스트 칸이 그려진다.
      await page.getByRole('combobox', { name: '저장소 종류' }).click();
      await page.getByRole('option', { name: 'Tibero' }).click();
      // HOST_PATTERN 위반 값 — 서버 400 전에 클라이언트 zod 가 먼저 막아 오류 문구가 뜬다.
      await page.getByLabel('호스트').fill('잘못된_호스트!');
      await pickOwnerAndSubmit(page);

      const host = page.getByLabel('호스트');
      await expect(host).toHaveAttribute('aria-invalid', 'true');
      await expect(host).toHaveAttribute('aria-describedby', 'data-store-host-error');
      await expect(page.locator('#data-store-host-error')).toBeVisible();
      // 오류 없는 칸(포트)은 속성이 없다 — 두 속성 모두 붙지 않아야 끊긴 참조가 생기지 않는다.
      await expect(page.getByLabel('포트')).not.toHaveAttribute('aria-invalid');
      await expect(page.getByLabel('포트')).not.toHaveAttribute('aria-describedby');
    });

    test('전용 Qdrant 오류 칸이 aria 로 연결된다 (WD-1578)', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/platform/tenants/vector-store/options', { dedicatedSupported: true });
      await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser({ id: 42 })]);
      await page.goto('/tenants/new');

      await expect(page.getByRole('heading', { name: '테넌트 생성' })).toBeVisible();
      await page.getByLabel('이름').fill('한빛소방서');
      await page.getByLabel('식별자').fill('hanbit');
      // 「전용 Qdrant 사용」을 켜고 호스트는 비운다 — HOST_PATTERN({1,255}) 이 빈 문자열을 거절한다.
      await page.getByRole('switch', { name: '전용 Qdrant 사용' }).click();
      await pickOwnerAndSubmit(page);

      const host = page.getByLabel('Qdrant 호스트');
      await expect(host).toHaveAttribute('aria-invalid', 'true');
      await expect(host).toHaveAttribute('aria-describedby', 'vector-store-host-error');
      // 가리키는 오류 노드가 실제로 그려져야 끊긴 참조가 아니다.
      await expect(page.locator('#vector-store-host-error')).toBeVisible();
    });
  });
});
