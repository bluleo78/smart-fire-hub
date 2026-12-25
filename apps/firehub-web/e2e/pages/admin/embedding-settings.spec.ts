import {
  createEmbeddingStatus,
  UNCONFIGURED_EMBEDDING,
} from '../../factories/admin.factory';
import { setupAdminAuth, setupEmbeddingMocks, setupSettingsMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 설정 > 임베딩 탭(#713): 테넌트가 provider·모델·Base URL·키를 직접 저장한다. 저장 전 연결 테스트로 차원을
 * 재고, 영향도가 0 보다 크면 재임베딩 확인 창을 띄운다. 서버 PUT 은 다시 probe 하므로 화면의 측정값은 안내용이다.
 */
async function openTab(page: import('@playwright/test').Page) {
  await page.goto('/admin/settings');
  await page.getByRole('tab', { name: '임베딩' }).click();
  await expect(page.getByText('임베딩 provider 설정')).toBeVisible();
}

// WD-1435: 저장·연결 테스트·늦은 응답 폐기·필수 입력·재임베딩 카드 시험은 src/pages/admin/settings-embedding.test.tsx(vitest)로 옮겼다.
// 화면당 @wiring 1건과 계산된 스타일을 재는 @layout 1건만 남긴다.
test.describe('임베딩 설정 탭', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupSettingsMocks(page);
  });

  test('미설정 테넌트가 Ollama 를 저장한다(영향 0 이면 확인 창 없이 PUT)', { tag: ['@wiring', '@smoke'] }, async ({
    authenticatedPage: page,
  }) => {
    const { save, impact } = await setupEmbeddingMocks(page, {
      config: UNCONFIGURED_EMBEDDING,
      status: createEmbeddingStatus({ configured: false, model: null, dimension: null }),
      probe: { body: { dimension: 1024 } },
    });
    await openTab(page);

    // 미설정 배너: 무엇이 멈췄는지 알린다. 검색이 멈춘 상태라 가장 강한 주의(caution) 변형이다(스펙 §6.1).
    await expect(page.getByText('임베딩이 설정되지 않았습니다')).toBeVisible();
    await expect(
      page.locator('[data-variant="caution"]', { hasText: '임베딩이 설정되지 않았습니다' }),
    ).toBeVisible();
    await expect(page.getByText(/문서 검색·데이터셋 탐색·행 검색이 동작하지 않습니다/)).toBeVisible();
    await expect(page.getByRole('button', { name: '전체 재임베딩 실행' })).toBeDisabled();

    await page.getByLabel('모델').fill('bge-m3');
    await page.getByLabel('Base URL').fill('http://host.docker.internal:11434');
    await page.getByRole('button', { name: '저장', exact: true }).click();

    const imp = await impact.waitForRequest();
    expect(imp.searchParams.get('model')).toBe('bge-m3');
    expect(imp.searchParams.get('dimension')).toBe('1024');
    const req = await save.waitForRequest();
    expect(req.payload).toEqual({
      provider: 'OLLAMA',
      model: 'bge-m3',
      baseUrl: 'http://host.docker.internal:11434',
      // S3 §5-5 — 화면은 호스팅 위치를 항상 명시한다(생략 시 서버가 대상 변경 여부로 강등하는 규칙과 어긋나지 않게).
      hosting: 'EXTERNAL',
      // WD-2011 — 저장된 설정이 없던 화면도 빈 기준을 보낸다(빼면 서버가 비교 없이 덮어쓴다).
      expectedUpdatedAt: {},
    });
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByText('임베딩 설정을 저장했습니다')).toBeVisible();
  });

  // 판정 태그: WD-862 — 필수 칸을 비운 채 검증 실패하면 첫 오류 칸으로 포커스가 이동한다. happy-dom 은 실제 포커스 이동을 재지 못한다
  // (오류 문구·aria 속성·요청 0건은 settings-embedding.test.tsx 가 본다).
  test('비운 채 저장하면 첫 오류 칸(모델)으로, Base URL 만 비면 Base URL 칸으로 포커스가 옮겨 간다 (WD-862)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupEmbeddingMocks(page, {
      config: UNCONFIGURED_EMBEDDING,
      status: createEmbeddingStatus({ configured: false, model: null, dimension: null }),
      probe: { body: { dimension: 1024 } },
    });
    await openTab(page);

    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.locator('#embedding-model-error')).toHaveText('모델을 입력하세요');
    await expect(page.getByLabel('모델')).toBeFocused();

    // 모델만 채우고 Base URL 을 공백으로 두면 포커스가 Base URL 로 간다.
    await page.getByLabel('모델').fill('bge-m3');
    await page.getByLabel('Base URL').fill('   ');
    await page.getByRole('button', { name: '연결 테스트', exact: true }).click();
    await expect(page.locator('#embedding-base-url-error')).toHaveText('Base URL 을 입력하세요');
    await expect(page.getByLabel('Base URL')).toBeFocused();
  });

  test('설정 탭 스트립에 유령 세로 스크롤바가 없다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 회귀: TabsList 에 overflow-x-auto 만 주면 overflow-y 가 auto 로 승격돼 유령 세로 스크롤바가 생긴다.
    await setupEmbeddingMocks(page);
    await page.goto('/admin/settings');
    const tablist = page.getByRole('tablist');
    await expect(tablist).toBeVisible();
    expect(await tablist.evaluate((el) => getComputedStyle(el).overflowY)).toBe('hidden');
  });
});
