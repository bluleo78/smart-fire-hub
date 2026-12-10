import { createAdminJobRow, createJob, createJobExecution } from '../../factories/ai-insight.factory';
import { mockProactiveAdminPermissions, setupJobListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 스마트 작업 탭 마운트 유지 E2E (WD-1401).
 *
 * 「내 작업」 ↔ 「워크스페이스 전체」 탭을 오갈 때마다 목록 표를 처음부터 다시 그리면(수십~수백 행) 전환이 느리다.
 * 한 번 연 탭은 마운트를 유지하고 숨기기만 해 돌아올 때 DOM 을 다시 만들지 않게 한다.
 */

/** 워크스페이스 전체 목록 모킹 — 행이 보이는지로 탭 전환 완료를 확인한다 */
async function mockWorkspaceRows(page: Parameters<typeof mockApi>[0]) {
  await mockApi(page, 'GET', '/api/v1/proactive/admin/jobs', [
    createAdminJobRow({ id: 10, name: '남의 작업 A', ownerName: '홍길동' }),
    createAdminJobRow({ id: 11, name: '남의 작업 B', ownerName: '김철수' }),
  ]);
}

test.describe('스마트 작업 탭 마운트 유지 (WD-1401)', () => {
  test('한 번 연 탭으로 돌아오면 목록을 새로 그리지 않는다', async ({ authenticatedPage: page }) => {
    await setupJobListMocks(page, 30);
    await mockWorkspaceRows(page);
    await mockProactiveAdminPermissions(page);

    await page.goto('/ai-insights/jobs');
    // 권한 조회 전에는 탭 없이 목록만 그리다 권한이 오면 탭 안으로 옮겨 다시 마운트된다 — 탭이 뜬 뒤에 표식을 단다
    await expect(page.getByRole('tab', { name: '워크스페이스 전체' })).toBeVisible();
    const myLink = page.getByRole('link', { name: '잡 1', exact: true });
    await expect(myLink).toBeVisible();
    // DOM 요소에 표식을 달아 두고, 다시 그려지면(요소가 새로 만들어지면) 표식이 사라지는 것으로 잡는다
    await myLink.evaluate((el) => {
      (el as HTMLElement).dataset.wd1401 = 'kept';
    });

    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    await expect(page.getByTestId('workspace-job-10')).toBeVisible();
    // 숨은 내 작업 패널은 접근성 트리에서 빠진다
    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toHaveCount(0);

    await page.getByRole('tab', { name: '내 작업' }).click();
    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toHaveAttribute('data-wd1401', 'kept');
  });

  test('주소로 워크스페이스 탭에 바로 들어오면 내 작업 패널은 마운트를 유지하지 않는다', async ({ authenticatedPage: page }) => {
    await setupJobListMocks(page, 3);
    await mockWorkspaceRows(page);
    await mockProactiveAdminPermissions(page);
    let myListCalls = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/jobs',
      (route) => {
        myListCalls += 1;
        return route.fallback();
      },
    );
    await page.goto('/ai-insights/jobs?view=workspace');
    await expect(page.getByTestId('workspace-job-10')).toBeVisible();
    // 권한이 아직 로딩 중(canAdmin=false)인 첫 렌더에는 탭 없는 분기가 내 작업 목록을 마운트해 /proactive/jobs 를 부를 수 있다
    // (권한이 캐시돼 있으면 부르지 않는다) — 그래서 첫 진입 요청 횟수는 단언하지 않는다. 대신 아직 안 연 내 작업 패널이
    // forceMount 로 DOM 에 남지 않는 것을 확인한다 — 숨긴 패널은 접근성 트리에서 빠져 getByRole 로는 못 보므로
    // 비활성 tabpanel 이 비어 있는지로 본다 — Radix 는 안 연 패널을 빈 껍데기(hidden)로만 둔다
    // (두 패널을 진입부터 마운트하는 회귀도 여기서 잡힌다).
    await expect(page.getByRole('tab', { name: '워크스페이스 전체' })).toHaveAttribute('data-state', 'active');
    const inactivePanel = page.locator('[role="tabpanel"][data-state="inactive"]');
    await expect(inactivePanel).toHaveCount(1);
    await expect(inactivePanel).toBeEmpty();
    // 탭이 뜬 뒤(권한 확정 뒤)에는 아직 안 연 내 작업 목록을 더 요청하지 않는다
    const callsAfterTabs = myListCalls;
    await page.waitForTimeout(500);
    expect(myListCalls).toBe(callsAfterTabs);

    await page.getByRole('tab', { name: '내 작업' }).click();
    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toBeVisible();
  });

  test('숨은 탭에서 바뀐 목록이 돌아오면 보인다', async ({ authenticatedPage: page }) => {
    await setupJobListMocks(page, 3);
    await mockWorkspaceRows(page);
    const disableCapture = await mockApi(page, 'POST', '/api/v1/proactive/admin/jobs/10/disable', {}, { capture: true });
    await mockProactiveAdminPermissions(page);

    await page.goto('/ai-insights/jobs');
    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toBeVisible();

    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    await expect(page.getByTestId('workspace-job-10')).toBeVisible();

    // 관리자 끄기는 내 작업 목록(jobs 접두사)을 무효화한다 — 숨은 패널이 재조회해 새 목록을 받아야 한다
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', [
      createJob({ id: 1, name: '잡 1 바뀜' }),
      createJob({ id: 2, name: '잡 2' }),
    ]);
    await page.getByRole('button', { name: '남의 작업 A 끄기' }).click();

    // 관리자 「비활성화」는 POST /proactive/admin/jobs/10/disable 한 번 — 본문 없음(mockApi 가 메서드·경로로 매칭)
    await expect.poll(() => disableCapture.requests.length).toBe(1);
    expect(disableCapture.requests[0].url.pathname).toBe('/api/v1/proactive/admin/jobs/10/disable');
    expect(disableCapture.requests[0].payload).toBeNull();

    await page.getByRole('tab', { name: '내 작업' }).click();
    await expect(page.getByRole('link', { name: '잡 1 바뀜', exact: true })).toBeVisible();
  });

  test('staleTime 이 지난 뒤 탭으로 돌아오면 그 목록을 다시 요청하고, 신선하면 요청하지 않는다', async ({ authenticatedPage: page }) => {
    // 시계를 설치해 staleTime(30초) 경과를 흉내 낸다(react-query 는 Date.now 로 신선도를 판정)
    await page.clock.install({ time: 1_775_865_600_000 }); // 2026-04-11T00:00:00Z (epoch ms)
    await setupJobListMocks(page, 3);
    await mockWorkspaceRows(page);
    await mockProactiveAdminPermissions(page);
    let myListCalls = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/jobs',
      (route) => {
        myListCalls += 1;
        return route.fallback();
      },
    );

    await page.goto('/ai-insights/jobs');
    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    await expect(page.getByTestId('workspace-job-10')).toBeVisible();

    // 신선할 때 복귀 — 다시 요청하지 않는다(성능 이득 유지)
    const before = myListCalls;
    await page.getByRole('tab', { name: '내 작업' }).click();
    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toBeVisible();
    // 캐시로 링크가 바로 보이므로, 잘못된 재요청이 route 에 닿을 시간을 준 뒤 센다
    await page.waitForTimeout(500);
    expect(myListCalls).toBe(before);

    // staleTime 경과 뒤 복귀 — 예전 재마운트처럼 다시 요청한다
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    await expect(page.getByTestId('workspace-job-10')).toBeVisible();
    await page.clock.fastForward(35_000);
    await page.getByRole('tab', { name: '내 작업' }).click();
    await expect.poll(() => myListCalls).toBe(before + 1);
  });

  test('숨긴 동안 내 작업 5초 폴링을 멈추고, 실행 중 작업이 있으면 복귀 때 다시 요청한 뒤 폴링을 이어 간다 (WD-1401 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    // 시계를 설치해 5초 폴링 간격을 흉내 낸다 — 모두 staleTime(30초) 안이라 stale 재조회와 섞이지 않는다
    await page.clock.install({ time: 1_775_865_600_000 }); // 2026-04-11T00:00:00Z (epoch ms)
    await setupJobListMocks(page, [
      createJob({ id: 1, name: '잡 1', lastExecution: createJobExecution({ id: 501, jobId: 1, status: 'RUNNING' }) }),
      createJob({ id: 2, name: '잡 2' }),
    ]);
    await mockWorkspaceRows(page);
    await mockProactiveAdminPermissions(page);
    let myListCalls = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/jobs',
      (route) => {
        myListCalls += 1;
        return route.fallback();
      },
    );

    await page.goto('/ai-insights/jobs');
    await expect(page.getByRole('tab', { name: '워크스페이스 전체' })).toBeVisible();
    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toBeVisible();

    // 보이는 동안에는 실행 중 작업 때문에 5초마다 다시 부른다(폴링이 켜져 있다는 기준선)
    const visibleBase = myListCalls;
    await page.clock.fastForward(5_500);
    await expect.poll(() => myListCalls).toBeGreaterThan(visibleBase);

    // 워크스페이스 탭으로 옮기면 숨은 내 작업 패널은 5초가 지나도 다시 부르지 않는다
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    await expect(page.getByTestId('workspace-job-10')).toBeVisible();
    await page.waitForTimeout(300);
    const hiddenBase = myListCalls;
    await page.clock.fastForward(6_000);
    await page.waitForTimeout(500);
    expect(myListCalls).toBe(hiddenBase);

    // 복귀하면 신선해도 실행 중 작업이 있어 바로 한 번 다시 부르고(숨긴 사이 끝났을 수 있다), 그 뒤 폴링도 다시 돈다.
    // install 한 시계는 실제 시간도 흐르므로, 다시 켜진 5초 폴링이 아니라 복귀 재조회임을 가르려고 1.5초 안에 와야 한다고 본다.
    await page.getByRole('tab', { name: '내 작업' }).click();
    await expect.poll(() => myListCalls, { timeout: 1_500 }).toBe(hiddenBase + 1);
    await page.clock.fastForward(5_500);
    await expect.poll(() => myListCalls).toBeGreaterThan(hiddenBase + 1);
  });
});
