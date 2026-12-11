import type { Page } from '@playwright/test';

import { createJob } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 스마트 작업 100행 목록 — 토글 중첩 요청 회귀 E2E (WD-1400)
 * - 행을 memo(JobRow)로 나눈 뒤에도, 앞 요청이 끝나기 전에 다른 행을 눌렀을 때
 *   각 행이 자기 요청·잠금만 갖고 다른 행은 그대로인지 실제 요청 수로 검증한다.
 * - 끄기·더블클릭·행 이동은 job-toggle-double-click / job-list 스펙이 이미 다루므로 여기서는 중복하지 않는다.
 */

const ROW_COUNT = 100;

/**
 * 100건 목록·켜기(PUT) API 를 모킹한다.
 * 서버 상태(enabled)를 들고 있어 성공 뒤 재조회가 바뀐 값을 돌려준다 — 안 그러면 재조회가 낡은 값으로 되돌린다.
 * @param holdPutIds - 이 작업들의 켜기(PUT) 응답을 release(id) 전까지 붙잡는다 — 요청이 실제로 겹치고 요청 중 상태를 볼 수 있게 한다
 */
async function mockJobList(page: Page, holdPutIds: number[]) {
  const enabled = new Set<number>();
  // 작업별로 따로 풀 수 있는 보류 약속 — 한 요청만 먼저 끝나는 순서를 만든다
  const releasers = new Map<number, () => void>();
  const holds = new Map<number, Promise<void>>();
  for (const id of holdPutIds) {
    holds.set(
      id,
      new Promise<void>((r) => {
        releasers.set(id, r);
      }),
    );
  }
  const release = (id: number) => releasers.get(id)?.();
  const releaseAll = () => releasers.forEach((r) => r());
  const puts: Record<number, unknown[]> = {};
  const build = (id: number) => createJob({ id, name: `잡 ${id}`, enabled: enabled.has(id) });

  await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
  await page.route(
    (url) => url.pathname === '/api/v1/proactive/jobs',
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(Array.from({ length: ROW_COUNT }, (_, i) => build(i + 1))),
      });
    },
  );
  await page.route(/\/api\/v1\/proactive\/jobs\/\d+$/, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    const id = Number(new URL(route.request().url()).pathname.split('/').pop());
    (puts[id] ??= []).push(route.request().postDataJSON());
    await holds.get(id);
    enabled.add(id);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(build(id)) });
  });
  return { puts, release, releaseAll };
}

test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('스마트 작업 100행 목록 토글 (WD-1400)', () => {
  test('100행 목록에서 두 행을 잇달아 켜면 각 행에 한 번씩 요청이 가고 두 행만 켜진다 (WD-1400)', async ({
    authenticatedPage: page,
  }) => {
    // 1·2번 켜기 응답을 붙잡아 두 요청이 동시에 진행 중인 상태를 만든다
    const { puts, release, releaseAll } = await mockJobList(page, [1, 2]);
    try {
      await page.goto('/ai-insights/jobs');

      const rows = page.getByRole('table', { name: '스마트 작업 목록' }).locator('tbody tr');
      await expect(rows).toHaveCount(ROW_COUNT);

      const first = page.getByRole('switch', { name: '잡 1 활성화' });
      const second = page.getByRole('switch', { name: '잡 2 활성화' });
      const third = page.getByRole('switch', { name: '잡 3 활성화' });
      await expect(first).not.toBeChecked();

      // 첫 요청이 끝나기 전에 다음 행을 눌러도 서로 영향이 없어야 한다
      await first.click();
      await expect(first).toHaveAttribute('aria-busy', 'true');
      await second.click();
      // 두 PUT 이 모두 실제로 나가 겹쳐 있고, 두 행 모두 요청 중 잠금(aria-busy)이어야 한다
      await expect.poll(() => puts[1]?.length).toBe(1);
      await expect.poll(() => puts[2]?.length).toBe(1);
      await expect(second).toHaveAttribute('aria-busy', 'true');
      await expect(first).toHaveAttribute('aria-busy', 'true');
      await expect(third).toHaveAttribute('aria-busy', 'false');
      // 2번만 응답하면 2번 잠금만 풀리고, 1번은 아직 응답 전이라 잠긴 채 요청한 값을 보인다
      release(2);
      await expect(second).toHaveAttribute('aria-busy', 'false');
      await expect(second).toBeChecked();
      await expect(first).toHaveAttribute('aria-busy', 'true');
      await expect(first).toBeChecked();
      release(1);

      await expect(first).toBeChecked();
      await expect(second).toBeChecked();
      await expect(third).not.toBeChecked();
      // 요청이 끝나 잠금(aria-busy)이 풀린다
      await expect(first).toHaveAttribute('aria-busy', 'false');
      await expect(second).toHaveAttribute('aria-busy', 'false');

      expect(puts[1]).toHaveLength(1);
      expect(puts[1][0]).toMatchObject({ enabled: true });
      expect(puts[2]).toHaveLength(1);
      expect(puts[2][0]).toMatchObject({ enabled: true });
      expect(puts[3]).toBeUndefined();
    } finally {
      // 중간 단언이 실패해도 붙잡힌 route 핸들러를 풀어, 원래 실패가 시간 초과에 가려지지 않게 한다
      releaseAll();
    }
  });
});
