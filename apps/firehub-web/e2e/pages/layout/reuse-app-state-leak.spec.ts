// 이어 쓰는 page 에서 evaluate 로 바꾼 전역 상태(navigator.onLine·visibilityState)가 다음 테스트로 새지 않는지(WD-1431).
// 왜: API 감싸기로는 evaluate 안의 defineProperty 를 잡지 못한다 — 그 헬퍼들이 markReusedPageDirty 로 직접 표시해
// 끝난 컨텍스트를 버리게 한다. 표시가 빠지면 다음 테스트의 TanStack Query 가 오프라인·숨김으로 멈춰(paused) 목록이 안 나온다.
// 순서가 곧 시나리오라 serial. 이어 쓰기를 끈 실행에서도 통과해야 한다.
// 판정 태그 @platform — 오프라인·탭 숨김·Web Lock·히스토리 뒤로 같은 브라우저 문서 상태를 보므로 happy-dom 으로 잴 수 없다(WD-1429).
import type { Page } from '@playwright/test';

import { createCategories, createDataset } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import { setBrowserOnline, setTabVisible } from '../../fixtures/permissions-offline.fixture';
import { isReusedPage, markReusedPageDirty } from '../../fixtures/reuse-app';

test.describe.configure({ mode: 'serial' });

/** 목록을 열어 조회가 끝나 행이 보이는지 본다 — 전역 상태가 새면 조회가 멈춰 행이 나오지 않는다. */
async function expectListLoads(page: Page) {
  await grantDatasetPermissions(page);
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
  await mockApi(
    page,
    'GET',
    '/api/v1/datasets',
    createPageResponse([createDataset({ id: 1, name: '새기 확인 행', tableName: 'leak_check' })]),
  );
  await page.goto('/data/datasets');
  await expect(page.getByText('새기 확인 행', { exact: true })).toBeVisible();
  await expect(page.getByText('인터넷 연결이 없어', { exact: false })).toHaveCount(0);
}

test.describe('이어 쓰는 page 의 전역 상태 새기', { tag: '@platform' }, () => {
  test('오프라인으로 흉내 낸 채 끝낸다', async ({ authenticatedPage: page }) => {
    await page.goto('/no-such-page');
    await expect(page.getByRole('heading', { name: '404' })).toBeVisible();
    await setBrowserOnline(page, false);
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  });

  test('오프라인 다음 테스트는 목록 조회가 끝나 행이 보인다', async ({ authenticatedPage: page }) => {
    await expectListLoads(page);
    expect(await page.evaluate(() => navigator.onLine)).toBe(true);
  });

  test('탭을 숨긴 채 끝낸다', async ({ authenticatedPage: page }) => {
    await page.goto('/no-such-page');
    await expect(page.getByRole('heading', { name: '404' })).toBeVisible();
    await setTabVisible(page, false);
    expect(await page.evaluate(() => document.visibilityState)).toBe('hidden');
  });

  test('탭 숨김 다음 테스트도 정상이다', async ({ authenticatedPage: page }) => {
    await expectListLoads(page);
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible');
  });
});

// 카나리(WD-1431 Task 4 리뷰 I2): evaluate 로 document 에 단 리스너를 테스트 끝에 떼는 장치는 「리스너를 단 호출 프레임이
// `eval at evaluate`」라는 V8·Playwright 스택 문구에 기댄다. 둘 중 하나가 바뀌면 떼기가 조용히 꺼져 앞 테스트의 키 막기 리스너가
// 다음 테스트의 Enter·Space 를 삼키는 flaky 가 돌아온다 — 여기서 먼저 크게 깨지게 한다.
type CanaryWindow = { __leakCanaryDoc?: string; __leakCanaryFired?: boolean };

test.describe('이어 쓰는 page 의 evaluate 리스너 떼기 (카나리)', { tag: '@platform' }, () => {
  test('evaluate 로 document 에 리스너를 단 채 끝낸다', async ({ authenticatedPage: page }) => {
    await page.goto('/no-such-page');
    await expect(page.getByRole('heading', { name: '404' })).toBeVisible();
    await page.evaluate(() => {
      const w = window as unknown as CanaryWindow;
      // 다음 테스트가 같은 문서를 이어 썼는지 가르는 표식 — window 는 다시 띄우기에도 그대로다
      w.__leakCanaryDoc = 'canary';
      document.addEventListener('e2e-leak-canary', () => {
        w.__leakCanaryFired = true;
      });
    });
    // 리스너가 실제로 붙었는지 먼저 본다(공허한 통과 방지)
    const fired = await page.evaluate(() => {
      const w = window as unknown as CanaryWindow;
      document.dispatchEvent(new Event('e2e-leak-canary'));
      const result = w.__leakCanaryFired === true;
      delete w.__leakCanaryFired;
      return result;
    });
    expect(fired).toBe(true);
  });

  test('다음 테스트에서는 그 리스너가 불리지 않는다', async ({ authenticatedPage: page }) => {
    await page.goto('/no-such-page');
    await expect(page.getByRole('heading', { name: '404' })).toBeVisible();
    const { sameDocument, fired } = await page.evaluate(() => {
      const w = window as unknown as CanaryWindow;
      document.dispatchEvent(new Event('e2e-leak-canary'));
      return { sameDocument: w.__leakCanaryDoc === 'canary', fired: w.__leakCanaryFired === true };
    });
    // 이어 쓰기를 켰으면 앞 테스트와 같은 문서여야 이 카나리가 뜻이 있다 — 아니면 이어 쓰기가 이 순서에서 꺼진 것이라 크게 알린다
    if (isReusedPage(page)) expect(sameDocument, '앞 테스트와 같은 문서를 이어 써야 한다(카나리 전제)').toBe(true);
    expect(fired, 'evaluate 가 단 document 리스너가 다음 테스트로 새었다 — reuse-app.ts 의 리스너 떼기(스택 판별)를 확인하라').toBe(false);
  });
});

// WD-1431 셀프 리뷰 3: 토큰 갱신 잠금(Web Lock 'firehub-auth-refresh')은 문서가 쥔다. 앞 테스트가 /auth/refresh 를 붙잡은 채 끝나면
// 같은 문서를 이어 쓰는 다음 테스트의 부팅 갱신이 그 잠금을 영원히 기다려 로그인이 끝나지 않는다 — endReusedTest 가 잠금을 보고
// 문서를 버려야 한다.
test.describe('토큰 갱신을 붙잡은 채 끝난 다음 테스트', { tag: '@platform' }, () => {
  test('부팅 갱신 응답을 붙잡은 채 끝낸다', async ({ authenticatedPage: page }) => {
    // 응답하지 않는 핸들러 — 갱신 요청이 끝나지 않아 잠금을 쥔 채로 남는다
    await page.route('**/api/v1/auth/refresh', () => {});
    const refresh = page.waitForRequest('**/api/v1/auth/refresh');
    await page.goto('/no-such-page');
    await refresh;
    // 전제: 갱신이 실제로 잠금을 쥐고 있다(공허한 통과 방지)
    await expect
      .poll(() => page.evaluate(async () => (await navigator.locks.query()).held?.some((lock) => lock.name === 'firehub-auth-refresh') ?? false))
      .toBe(true);
  });

  test('다음 테스트는 부팅 갱신이 끝나 로그인된 목록이 보인다', async ({ authenticatedPage: page }) => {
    await expectListLoads(page);
  });
});

// WD-1431 리뷰 후속 1: 앱이 연 팝업(window.open)이 끝난 뒤에도 남아 있으면 이어 쓰는 컨텍스트에 탭이 둘 이상 쌓여, 다음 테스트의
// 새 탭·팝업 대기에 섞인다 — endReusedTest 가 남은 탭을 보고 컨텍스트를 버려야 한다. context 에 단 이벤트 리스너(context.on('page'))도
// page 리스너처럼 끝에 떼어야 다음 테스트의 팝업에 앞 테스트의 콜백이 불리지 않는다.
test.describe('팝업·context 리스너를 남긴 채 끝난 다음 테스트', { tag: '@platform' }, () => {
  /** 앞 테스트가 context 에 단 'page' 리스너가 불린 횟수 — 다음 테스트에서 늘면 리스너가 새고 있다. */
  let contextPageEvents = 0;

  /** 앱 문서에서 팝업을 연다 — page.context().newPage 와 달리 API 감싸기가 더럽힘으로 보지 않는 길이다. */
  async function openPopup(page: Page) {
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.evaluate(() => {
        window.open('about:blank');
      }),
    ]);
    return popup;
  }

  test('context 리스너를 달고 팝업을 열었다 닫은 채 끝낸다', async ({ authenticatedPage: page }) => {
    // 재시도로 다시 돌아도 정확한 횟수를 보도록 첫 테스트에서 센다 — 앞 시도가 올려 둔 값을 비운다.
    contextPageEvents = 0;
    await page.goto('/no-such-page');
    page.context().on('page', () => {
      contextPageEvents += 1;
    });
    const popup = await openPopup(page);
    await popup.close();
    // 전제: 리스너가 실제로 불렸다(공허한 통과 방지)
    expect(contextPageEvents).toBe(1);
  });

  test('다음 테스트의 팝업에 앞 테스트의 context 리스너가 불리지 않는다', async ({ authenticatedPage: page }) => {
    await page.goto('/no-such-page');
    const popup = await openPopup(page);
    await popup.close();
    expect(contextPageEvents, '앞 테스트가 단 context 리스너가 불리면 늘어난다').toBe(1);
    // 팝업을 연 채 끝낸다 — 다음 테스트가 탭 하나로 시작하는지 본다
    await openPopup(page);
  });

  test('팝업을 연 채 끝난 다음 테스트는 탭 하나로 시작한다', async ({ authenticatedPage: page }) => {
    await page.goto('/no-such-page');
    expect(page.context().pages(), '앞 테스트의 팝업이 남아 있으면 탭이 둘이다').toHaveLength(1);
  });
});

// WD-1431 셀프 리뷰 2: 테스트의 첫 이동을 실제로 연(더럽힘) 같은 탭에는 앞 테스트들의 히스토리 항목이 남는다 — 첫 항목에서
// 「뒤로」가 앞 테스트의 화면이 아니라 새 탭처럼 about:blank 로 나가야 한다.
test.describe('더럽힘으로 새로 연 첫 항목에서 뒤로', { tag: '@platform' }, () => {
  test('앞 테스트가 화면 하나를 남긴다', async ({ authenticatedPage: page }) => {
    await page.goto('/no-such-page');
    await expect(page.getByRole('heading', { name: '404' })).toBeVisible();
  });

  test('새로 연 첫 항목에서 뒤로 가면 about:blank 로 나간다', async ({ authenticatedPage: page }) => {
    markReusedPageDirty(page);
    await page.goto('/no-such-page-2');
    await expect(page.getByRole('heading', { name: '404' })).toBeVisible();
    await page.goBack();
    expect(page.url()).toBe('about:blank');
  });
});
