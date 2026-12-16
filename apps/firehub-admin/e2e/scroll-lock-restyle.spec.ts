import { createAccount, createAccountPage } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';

/**
 * 스크롤 잠금 변수 재계산 범위 가드 (WD-1597).
 *
 * Radix Dialog 의 react-remove-scroll-bar 는 열 때 body 에 `--removed-body-scroll-bar-size` 를 건다.
 * 상속 사용자 정의 속성이라 #root 아래 전체(약 300개 요소)의 스타일을 다시 계산한다.
 * 이 재계산은 Chromium 에서만 잴 수 있다(CDP 트레이스 UpdateLayoutTree 의 elementCount) —
 * happy-dom 은 스타일 재계산을 못 재므로 @layout E2E 다.
 */
test.describe('스크롤 잠금 변수 재계산 범위 (WD-1597)', { tag: '@layout' }, () => {
  test('body 에 거는 변수가 #root 서브트리를 다시 계산시키지 않고, 포털 자리는 값을 받는다', async ({
    authenticatedPage: page,
  }) => {
    const accounts = Array.from({ length: 20 }, (_, i) =>
      createAccount({ id: i + 1, username: `user${i}@example.com`, email: `user${i}@example.com`, name: `사용자 ${i}` }),
    );
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage(accounts));
    await page.goto('/accounts');
    await expect(page.getByRole('button', { name: '계정 생성' })).toBeVisible();
    await expect(page.getByText('사용자 19', { exact: true }).first()).toBeVisible();
    // 초기 렌더 뒤 스타일을 확정시켜 측정 구간 밖에서 끝내 둔다
    await page.evaluate(() => document.body.offsetHeight);

    const events: Array<{ name?: string; args?: { elementCount?: number } }> = [];
    const cdp = await page.context().newCDPSession(page);
    try {
      cdp.on('Tracing.dataCollected', (d) => events.push(...d.value));
      await cdp.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' });
      await page.evaluate(() => {
        document.body.style.setProperty('--removed-body-scroll-bar-size', '15px');
        // 스타일을 즉시 확정시켜 재계산이 트레이스 구간 안에서 일어나게 한다
        return document.body.offsetHeight;
      });
      const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
      await cdp.send('Tracing.end');
      await done;
    } finally {
      await cdp.detach();
    }
    const recalcs = events.filter((e) => e.name === 'UpdateLayoutTree');
    // 재계산 이벤트가 하나도 안 잡히면(이벤트 이름·범주가 바뀜 등) 아래 단언이 아무것도 재지 않고 통과한다 — 먼저 막는다
    expect(recalcs.length).toBeGreaterThan(0);
    const max = Math.max(0, ...recalcs.map((e) => e.args?.elementCount ?? 0));
    // 수정 전 실측 약 309개. #root 에서 변수를 끊으면 #root 와 body 쪽 몇 개만 남는다
    expect(max).toBeLessThanOrEqual(20);

    const values = await page.evaluate(() => {
      const portal = document.createElement('div');
      document.body.appendChild(portal);
      const inRoot = document.querySelector('#root > *') as Element;
      const read = (el: Element) => getComputedStyle(el).getPropertyValue('--removed-body-scroll-bar-size').trim();
      return { portal: read(portal), inRoot: read(inRoot) };
    });
    // 포털(대화상자) 자리는 body 직속이라 값을 그대로 받아야 한다
    expect(values.portal).toBe('15px');
    expect(values.inRoot).toBe('');
  });

  // 라이브러리가 변수 이름을 바꾸면 위 시험과 index.css 규칙이 함께 낡은 채 통과한다 — 실제 대화상자를 열어 이름을 붙잡는다
  test('실제 계정 생성 대화상자를 열면 body 가 이 변수를 받고 #root 안에서는 끊긴다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await page.goto('/accounts');
    await page.getByRole('button', { name: '계정 생성' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const values = await page.evaluate(() => {
      const read = (el: Element) => getComputedStyle(el).getPropertyValue('--removed-body-scroll-bar-size').trim();
      return { body: read(document.body), inRoot: read(document.querySelector('#root > *') as Element) };
    });
    expect(values.body).not.toBe('');
    expect(values.inRoot).toBe('');
  });
});
