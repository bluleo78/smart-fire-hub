import { createAccountPage, createAuditPage, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';

// 붙든 응답 테스트가 요청이 나간 뒤 더 두는 시간 — 낭독 지연(ANNOUNCE_DELAY_MS=100)이 지나도 문구가 그대로인지 보려는 값이다.
const ANNOUNCE_WAIT_MS = 200;

// WD-1269: 목록의 0건 안내가 role="status" 라이브 리전 안에 있어 스크린리더가 낭독해야 한다(WCAG 4.1.3).
// 지연 낭독(WD-815) 뒤에는 낭독되는 노드가 aria-hidden 이 아니어야 하므로, status 안 aria-hidden 노드가 0개인지까지 본다.
test.describe('목록 검색 0건 빈 상태 낭독 (WD-1269)', () => {
  test('테넌트 목록 검색 0건 문구가 status 로 낭독된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', []);
    await page.goto('/tenants');

    await page.getByPlaceholder('이름 또는 식별자로 검색...').fill('없는이름');

    const status = page.getByRole('status').filter({ hasText: "'없는이름'에 대한 결과가 없습니다." });
    await expect(status).toBeVisible();
    await expect(status.locator('[aria-hidden="true"]')).toHaveCount(0);
  });

  test('테넌트 목록 0건인 채 검색어만 바꿔도 status 문구가 새 검색어로 바뀐다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', []);
    await page.goto('/tenants');

    const search = page.getByPlaceholder('이름 또는 식별자로 검색...');
    await search.fill('없는이름');
    await expect(page.getByRole('status').filter({ hasText: "'없는이름'에 대한 결과가 없습니다." })).toBeVisible();

    // 같은 0건 분기에서 검색어만 바뀌면 같은 status 영역의 문구가 바뀐다 — 새 문구가 보조기술에 노출돼야 한다
    await search.fill('다른이름');
    const status = page.getByRole('status').filter({ hasText: "'다른이름'에 대한 결과가 없습니다." });
    await expect(status).toBeVisible();
    await expect(status.locator('[aria-hidden="true"]')).toHaveCount(0);
  });

  test('계정 목록 검색 0건 문구가 status 로 낭독된다', async ({ authenticatedPage: page }) => {
    // 계정 검색은 서버 쿼리(q)라 빈 페이지를 돌려줘야 0건 UI 가 나온다
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await page.goto('/accounts');

    await page.getByRole('textbox', { name: '계정 검색' }).fill('없는이름');

    const status = page.getByRole('status').filter({ hasText: "'없는이름'에 대한 결과가 없습니다." });
    await expect(status).toBeVisible();
    await expect(status.locator('[aria-hidden="true"]')).toHaveCount(0);
  });

  test('감사 로그 0건 문구가 status 로 낭독된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/audit-logs', createAuditPage([]));
    await page.goto('/audit-logs');

    const status = page.getByRole('status').filter({ hasText: /^감사 로그가 없습니다\.$/ });
    await expect(status).toBeVisible();
    await expect(status.locator('[aria-hidden="true"]')).toHaveCount(0);
  });

  test('테넌트 목록: 상태 필터 0건에서 검색어만 바뀌고 문구가 같아도 낭독 노드가 새로 갈린다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', [createTenant({ id: 1, name: '한빛소방서', slug: 'hanbit', status: 'ACTIVE' })]);
    await page.goto('/tenants');

    await page.getByRole('combobox', { name: '상태 필터' }).click();
    await page.getByRole('option', { name: '정지됨' }).click();
    await page.getByPlaceholder('이름 또는 식별자로 검색...').fill('한빛');

    const status = page.getByRole('status').filter({ hasText: '조건에 맞는 테넌트가 없습니다.' });
    const announced = status.locator('> div');
    await expect(announced).toHaveCount(1);
    // 첫 검색어의 디바운스(300ms)와 낭독 지연(100ms)이 지나 키가 바뀐 뒤에 표식을 단다 — 그 전에 달면 첫 검색어 반영으로 표식이 사라져,
    // 두 번째 검색어에서 재낭독이 없어도 통과해 버린다
    await page.waitForTimeout(500);
    await expect(announced).not.toHaveAttribute('aria-hidden', 'true');
    // 낭독되는 노드에 표식을 달아 두고, 문구가 같은 채 조건만 바뀌었을 때 새 노드로 갈리는지 본다
    await announced.evaluate((el) => el.setAttribute('data-mark', 'old'));

    await page.getByPlaceholder('이름 또는 식별자로 검색...').fill('다른검색어');

    // 문구는 그대로인데 낭독 노드는 새로 붙는다(표식이 사라진다) — 같은 문구라도 다시 낭독된다
    await expect(status).toBeVisible();
    await expect(announced).not.toHaveAttribute('data-mark', 'old');
    await expect(announced).not.toHaveAttribute('aria-hidden', 'true');
  });

  test('테넌트 목록: 검색어 유무가 바뀌어도 status 영역은 같은 요소로 유지된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', []);
    await page.goto('/tenants');

    // 검색어가 없는 빈 상태 — 기본 문구
    const status = page.getByRole('status').filter({ hasText: '등록된 테넌트가 없습니다.' });
    await expect(status).toBeVisible();
    await status.evaluate((el) => el.setAttribute('data-mark', 'same-region'));

    await page.getByPlaceholder('이름 또는 식별자로 검색...').fill('없는이름');

    // 검색 0건 분기로 바뀌어도 새로 마운트되지 않고 같은 status 요소 안에서 문구만 바뀐다
    const searched = page.getByRole('status').filter({ hasText: "'없는이름'에 대한 결과가 없습니다." });
    await expect(searched).toBeVisible();
    await expect(searched).toHaveAttribute('data-mark', 'same-region');
  });
  test('감사 로그: 새 필터의 응답이 오기 전에는 이전 0건 결과를 다시 낭독하지 않는다', async ({ authenticatedPage: page }) => {
    // 행위자 b 의 응답만 붙들어 두고 풀어 준다 — keepPreviousData 로 이전(행위자 a) 0건 결과가 화면에 남는 구간을 만든다
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === '/api/platform/audit-logs',
      async (route) => {
        if (new URL(route.request().url()).searchParams.get('actor') === 'b') await gate;
        await route.fulfill({ json: createAuditPage([]) });
      },
    );
    await page.goto('/audit-logs');

    await page.getByPlaceholder('아이디 일부').fill('a');
    const status = page.getByRole('status').filter({ hasText: '조건에 맞는 감사 로그가 없습니다.' });
    const announced = status.locator('> div');
    await expect(announced).toHaveCount(1);
    // 행위자 a 의 응답이 온 뒤(디바운스 300ms + 낭독 지연 100ms)에 표식을 단다
    await page.waitForTimeout(500);
    await expect(announced).not.toHaveAttribute('aria-hidden', 'true');
    await announced.evaluate((el) => el.setAttribute('data-mark', 'a-result'));

    await page.getByPlaceholder('아이디 일부').fill('b');
    // 디바운스가 지나 b 의 요청이 나가 붙들린 채여도, 아직 b 의 응답이 아니므로 낭독 노드는 그대로다
    await page.waitForTimeout(600);
    await expect(announced).toHaveAttribute('data-mark', 'a-result');

    // b 의 응답이 오면 같은 문구라도 새 필터 결과로 다시 낭독된다(낭독 노드가 새로 갈린다)
    release();
    await expect(announced).not.toHaveAttribute('data-mark', 'a-result');
    await expect(announced).not.toHaveAttribute('aria-hidden', 'true');
  });

  // WD-1274: 문구도 「지금 조건의 응답이 온 뒤」에만 바뀐다 — 응답을 붙들어 두고 지연 중 문구가 이전 그대로인지 본다.
  test('감사 로그: 필터를 입력해도 응답이 오기 전에는 「조건에 맞는…」 문구로 바뀌지 않는다', async ({ authenticatedPage: page }) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === '/api/platform/audit-logs',
      async (route) => {
        if (new URL(route.request().url()).searchParams.get('actor') === 'a') await gate;
        await route.fulfill({ json: createAuditPage([]) });
      },
    );
    await page.goto('/audit-logs');
    await expect(page.getByRole('status').filter({ hasText: /^감사 로그가 없습니다\.$/ })).toBeVisible();

    // 디바운스된 요청이 실제로 나간 것을 기다린 뒤(고정 대기는 느린 CI 에서 요청 전에 단언해 통과해 버린다) 낭독 지연(100ms)만 더 둔다
    const sent = page.waitForRequest((r) => new URL(r.url()).searchParams.get('actor') === 'a');
    await page.getByPlaceholder('아이디 일부').fill('a');
    await sent;
    await page.waitForTimeout(ANNOUNCE_WAIT_MS);
    await expect(page.getByRole('status').filter({ hasText: /^감사 로그가 없습니다\.$/ })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: '조건에 맞는 감사 로그가 없습니다.' })).toHaveCount(0);

    release();
    await expect(page.getByRole('status').filter({ hasText: '조건에 맞는 감사 로그가 없습니다.' })).toBeVisible();
  });

  test('감사 로그: 필터 초기화 뒤에도 응답이 오기 전에는 이전 문구와 초기화 버튼이 유지된다', async ({ authenticatedPage: page }) => {
    let release: () => void = () => {};
    let hold = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === '/api/platform/audit-logs',
      async (route) => {
        // 필터 없는 요청: 초기 로드는 400 으로 실패시켜 캐시에 데이터가 남지 않게 하고(캐시된 결과가 있으면 초기화 즉시
        // 그 결과가 보여 응답 대기 구간이 생기지 않는다), 초기화 뒤의 요청은 게이트로 붙든다.
        if (!new URL(route.request().url()).searchParams.has('actor')) {
          if (!hold) return route.fulfill({ status: 400, json: { message: 'x' } });
          await gate;
        }
        await route.fulfill({ json: createAuditPage([]) });
      },
    );
    await page.goto('/audit-logs');
    await page.getByPlaceholder('아이디 일부').fill('a');
    await expect(page.getByRole('status').filter({ hasText: '조건에 맞는 감사 로그가 없습니다.' })).toBeVisible();
    await page.waitForTimeout(500);

    hold = true;
    // 초기화로 나가는 필터 없는 요청(붙들림)이 실제로 나간 것을 기다린 뒤 낭독 지연만 더 둔다
    const sent = page.waitForRequest(
      (r) => r.url().includes('/api/platform/audit-logs') && !new URL(r.url()).searchParams.has('actor'),
    );
    await page.getByRole('button', { name: '필터 초기화' }).click();
    await sent;
    await page.waitForTimeout(ANNOUNCE_WAIT_MS);
    await expect(page.getByRole('status').filter({ hasText: '조건에 맞는 감사 로그가 없습니다.' })).toBeVisible();
    await expect(page.getByRole('button', { name: '필터 초기화' })).toBeVisible();

    release();
    await expect(page.getByRole('status').filter({ hasText: /^감사 로그가 없습니다\.$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: '필터 초기화' })).toHaveCount(0);
  });

  test('계정: 새 검색어의 응답이 오기 전에는 이전 검색어 문구가 유지된다', async ({ authenticatedPage: page }) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === '/api/platform/accounts',
      async (route) => {
        if (new URL(route.request().url()).searchParams.get('q') === 'admin') await gate;
        await route.fulfill({ json: createAccountPage([]) });
      },
    );
    await page.goto('/accounts');

    const search = page.getByRole('textbox', { name: '계정 검색' });
    await search.fill('zzz');
    await expect(page.getByRole('status').filter({ hasText: "'zzz'에 대한 결과가 없습니다." })).toBeVisible();
    await page.waitForTimeout(500);

    // 디바운스된 q=admin 요청이 실제로 나간 것을 기다린 뒤 낭독 지연만 더 둔다
    const sent = page.waitForRequest((r) => new URL(r.url()).searchParams.get('q') === 'admin');
    await search.fill('admin');
    await sent;
    await page.waitForTimeout(ANNOUNCE_WAIT_MS);
    await expect(page.getByRole('status').filter({ hasText: "'zzz'에 대한 결과가 없습니다." })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: "'admin'에 대한 결과가 없습니다." })).toHaveCount(0);

    release();
    await expect(page.getByRole('status').filter({ hasText: "'admin'에 대한 결과가 없습니다." })).toBeVisible();
  });
});
