import type { Page, Route } from '@playwright/test';

import { createChart, createDashboard, createSavedQuery, createSavedQueryList, createSchemaInfo } from '../factories/analytics.factory';
import { createPipelineDetail } from '../factories/pipeline.factory';
import { setupDashboardEditorMocks } from '../fixtures/analytics.fixture';
import { createPageResponse, mockApi } from '../fixtures/api-mock';
import { expect, test } from '../fixtures/auth.fixture';
import { grantPipelinePermissions, setupPipelineEditorMocks } from '../fixtures/pipeline.fixture';

/**
 * 상세 조회 실패 — 404(와 잘못된 id)만 「찾을 수 없음」, 그 밖은 다시 시도할 수 있는 「불러오지 못함」 (WD-1228)
 *
 * 예전엔 쿼리·차트 상세가 조회 실패를 모두 「<대상>를 찾을 수 없습니다.」로 보였다 — 서버 오류·권한 없음·네트워크 끊김도
 * 「없음」으로 오해하게 하고 다시 시도할 길이 없었다. 화면 쿼리 재시도(전역 1회, 403 제외)가 끝난 뒤의 최종 상태를 본다.
 */

interface Target {
  /** 화면 대상 이름 — 제목 문구에 들어간다 */
  noun: string;
  /** 「<noun>를 찾을 수 없습니다.」 — 받침 없는 조사 그대로(기존 문구) */
  notFound: string;
  detailPath: string;
  pagePath: string;
  listPath: string;
  /** 대상 화면에 필요한 나머지 API 를 모킹한다 */
  setup: (page: Page) => Promise<void>;
  /** 복구된 데이터를 200 으로 돌려준다 */
  recovered: (route: Route) => Promise<void>;
  /** 편집 화면에 복구된 이름이 보이는지 확인한다 */
  expectRecovered: (page: Page) => Promise<void>;
  /** 정상 상세 — 저장 뒤 재조회 실패 시험의 처음 진입에 쓴다(없으면 이 시험 대상이 아님) */
  loaded?: () => object;
  /** 편집기 h1 이름(정상 진입 시) */
  loadedHeading?: string;
  /** 이름을 바꿔 저장 버튼까지 누른다 */
  editAndSave?: (page: Page, newName: string) => Promise<void>;
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const TARGETS: Target[] = [
  {
    noun: '쿼리',
    notFound: '쿼리를 찾을 수 없습니다.',
    detailPath: '/api/v1/analytics/queries/1',
    pagePath: '/analytics/queries/1',
    listPath: '/analytics/queries',
    setup: async (page) => {
      await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', createSchemaInfo());
      await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);
      await mockApi(page, 'GET', '/api/v1/analytics/queries', createPageResponse(createSavedQueryList(3)));
    },
    loaded: () => createSavedQuery({ id: 1 }),
    loadedHeading: '테스트 쿼리',
    editAndSave: async (page, newName) => {
      await page.getByRole('button', { name: '저장' }).click();
      const nameInput = page.getByRole('textbox', { name: '이름', exact: true });
      await nameInput.clear();
      await nameInput.fill(newName);
      await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();
    },
    recovered: (route) => json(route, 200, createSavedQuery({ id: 1, name: '복구된 쿼리' })),
    expectRecovered: async (page) => {
      await expect(page.getByRole('heading', { level: 1, name: '복구된 쿼리' })).toBeVisible();
    },
  },
  {
    noun: '차트',
    notFound: '차트를 찾을 수 없습니다.',
    detailPath: '/api/v1/analytics/charts/1',
    pagePath: '/analytics/charts/1',
    listPath: '/analytics/charts',
    setup: async (page) => {
      await mockApi(page, 'GET', '/api/v1/analytics/queries', createPageResponse(createSavedQueryList(3)));
    },
    loaded: () => createChart({ id: 1 }),
    loadedHeading: '테스트 차트',
    editAndSave: async (page, newName) => {
      await page.getByRole('button', { name: '저장' }).click();
      const nameInput = page.getByRole('dialog').getByLabel('이름');
      await nameInput.clear();
      await nameInput.fill(newName);
      await page.getByRole('dialog').getByRole('button', { name: '저장' }).click();
    },
    recovered: (route) => json(route, 200, createChart({ id: 1, name: '복구된 차트' })),
    expectRecovered: async (page) => {
      await expect(page.getByRole('heading', { level: 1, name: '복구된 차트' })).toBeVisible();
    },
  },
  {
    noun: '파이프라인',
    notFound: '파이프라인을 찾을 수 없습니다.',
    detailPath: '/api/v1/pipelines/1',
    pagePath: '/pipelines/1',
    listPath: '/pipelines',
    // 화면이 함께 읽는 실행 목록·트리거·데이터셋 등은 fixture 로 모킹하고, 이후 test 에서 상세만 실패로 덮는다(나중 등록이 이긴다)
    setup: async (page) => {
      await grantPipelinePermissions(page);
      await setupPipelineEditorMocks(page, 1);
    },
    loaded: () => createPipelineDetail({ id: 1 }),
    loadedHeading: createPipelineDetail({ id: 1 }).name,
    editAndSave: async (page, newName) => {
      // 읽기 모드에서 「수정」을 눌러야 이름 칸이 열린다
      await page.getByRole('button', { name: '수정' }).click();
      const nameInput = page.getByRole('textbox', { name: '파이프라인 이름' });
      await nameInput.clear();
      await nameInput.fill(newName);
      await page.getByRole('button', { name: '저장', exact: true }).click();
    },
    recovered: (route) => json(route, 200, createPipelineDetail({ id: 1, name: '복구된 파이프라인' })),
    expectRecovered: async (page) => {
      await expect(page.getByRole('heading', { level: 1, name: '복구된 파이프라인' })).toBeVisible();
    },
  },
  {
    noun: '대시보드',
    notFound: '대시보드를 찾을 수 없습니다.',
    detailPath: '/api/v1/analytics/dashboards/1',
    pagePath: '/analytics/dashboards/1',
    listPath: '/analytics/dashboards',
    setup: async (page) => {
      await setupDashboardEditorMocks(page, 1);
    },
    recovered: (route) => json(route, 200, createDashboard({ id: 1, name: '복구된 대시보드' })),
    expectRecovered: async (page) => {
      await expect(page.getByRole('heading', { name: '복구된 대시보드' })).toBeVisible();
    },
  },
];

test.describe('상세 조회 실패 — 404 만 「찾을 수 없음」 (WD-1228)', () => {
  for (const t of TARGETS) {
    test.describe(`${t.noun} 상세`, () => {
      test(`500 이면 「${t.noun} 정보를 불러오지 못했습니다」와 다시 시도가 보이고 「찾을 수 없음」은 없다`, async ({
        authenticatedPage: page,
      }) => {
        await t.setup(page);
        await mockApi(page, 'GET', t.detailPath, { message: '서버 오류' }, { status: 500 });
        await page.goto(t.pagePath);

        await expect(page.getByRole('heading', { name: `${t.noun} 정보를 불러오지 못했습니다.` })).toBeVisible();
        // 사유는 제목이 있는 본문 블록 안에서 확인한다 — 토스트의 같은 문구와 섞이지 않게
        await expect(page.getByRole('heading', { name: `${t.noun} 정보를 불러오지 못했습니다.` }).locator('..').getByText('서버 오류')).toBeVisible();
        // 모든 화면이 사유를 본문에 보이므로 첫 조회 실패 토스트는 띄우지 않는다(WD-1233 — 데이터가 있는 재조회 실패만 토스트).
        // 토스트는 effect 뒤 한 박자 늦게 그려지므로, 제목이 보이자마자 0개를 한 번 보고 통과하지 않게 잠시 기다린 뒤 센다
        await page.waitForTimeout(500);
        await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
        await expect(page.getByRole('heading', { name: t.notFound })).toHaveCount(0);
        await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
        await expect(page.getByRole('button', { name: '목록으로' })).toBeVisible();
      });

      test('다시 시도가 성공하면 편집 화면으로 돌아온다', async ({ authenticatedPage: page }) => {
        await t.setup(page);
        let recovered = false;
        await page.route(
          (url) => url.pathname === t.detailPath,
          (route) => {
            if (route.request().method() !== 'GET') return route.fallback();
            // 처음 조회(전역 재시도 포함)는 계속 500, 「다시 시도」를 누른 뒤부터 200
            return recovered ? t.recovered(route) : json(route, 500, { message: '서버 오류' });
          },
        );
        await page.goto(t.pagePath);

        await expect(page.getByRole('heading', { name: `${t.noun} 정보를 불러오지 못했습니다.` })).toBeVisible();
        recovered = true;
        await page.getByRole('button', { name: '다시 시도' }).click();

        await expect(page.getByRole('heading', { name: `${t.noun} 정보를 불러오지 못했습니다.` })).toHaveCount(0);
        await t.expectRecovered(page);
      });

      test('403 이면 열람 권한 안내만 있고 다시 시도는 없다', async ({ authenticatedPage: page }) => {
        await t.setup(page);
        await mockApi(page, 'GET', t.detailPath, { message: '권한 없음' }, { status: 403 });
        await page.goto(t.pagePath);

        await expect(page.getByRole('heading', { name: `${t.noun} 열람 권한이 없습니다.` })).toBeVisible();
        await expect(page.getByText('관리자에게 권한을 요청하세요.')).toBeVisible();
        await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);

        await page.getByRole('button', { name: '목록으로' }).click();
        await expect(page).toHaveURL(new RegExp(`${t.listPath}$`));
      });

      test('404 는 그대로 「찾을 수 없음」이고 다시 시도가 없다', async ({ authenticatedPage: page }) => {
        await t.setup(page);
        await mockApi(page, 'GET', t.detailPath, { message: 'Not found' }, { status: 404 });
        await page.goto(t.pagePath);

        await expect(page.getByRole('heading', { name: t.notFound })).toBeVisible();
        await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
      });
    });
  }

  // 아래 두 시험은 쿼리 상세 하나로 충분하다 — 네 화면이 같은 ResourceEntryFailure 를 쓴다
  const query = TARGETS[0];

  test('쿼리 — 다시 시도도 실패하면 오류 제목으로 포커스가 돌아온다', async ({ authenticatedPage: page }) => {
    await query.setup(page);
    await mockApi(page, 'GET', query.detailPath, { message: '서버 오류' }, { status: 500 });
    await page.goto(query.pagePath);

    const heading = page.getByRole('heading', { name: `${query.noun} 정보를 불러오지 못했습니다.` });
    await expect(heading).toBeVisible();
    await page.getByRole('button', { name: '다시 시도' }).click();

    // 재시도 중 스켈레톤으로 바뀌어 옛 제목이 사라졌다가(클릭 직후 옛 제목으로 통과하지 않게 먼저 확인),
    // 다시 실패하면 새로 뜬 제목이 포커스를 받는다
    await expect(heading).toHaveCount(0);
    await expect(heading).toBeVisible();
    await expect(heading).toBeFocused();
  });

  // 이미 불러온 상세의 재조회가 실패한 경우(WD-1233) — 저장 뒤 상세 재조회가 실패해도 편집기 전체를 실패 화면으로 바꾸지 않는다.
  // 바꾸면 저장 안 한 편집을 잃고 방금 저장한 사실도 사라진다. 화면은 그대로 두고 토스트로만 알린다.
  for (const t of TARGETS.filter((x) => x.editAndSave)) {
    test(`${t.noun} — 저장 뒤 재조회가 실패해도 편집기가 남고 토스트로 알린다`, async ({ authenticatedPage: page }) => {
      await t.setup(page);
      let failDetail = false;
      const puts: unknown[] = [];
      await page.route(
        (url) => url.pathname === t.detailPath,
        (route) => {
          const method = route.request().method();
          if (method === 'PUT') {
            puts.push(route.request().postDataJSON());
            // 저장 응답은 고친 이름을 담는다 — 재조회가 실패해도 화면이 저장 응답(새 이름)을 따르는지 본다
            return json(route, 200, { ...t.loaded!(), name: '고친 이름' });
          }
          if (method !== 'GET') return route.fallback();
          // 본문에 message 가 없어야 토스트가 화면 고정 문구(「<대상> 정보를 불러오지 못했습니다.」)를 쓴다 — 있으면 서버 문구가 우선한다
          return failDetail ? json(route, 500, {}) : json(route, 200, t.loaded!());
        },
      );
      await page.goto(t.pagePath);
      await expect(page.getByRole('heading', { level: 1, name: t.loadedHeading })).toBeVisible();

      // 저장하면 상세 캐시를 무효화해 다시 불러온다 — 그 재조회가 실패하도록 바꾼다
      failDetail = true;
      await t.editAndSave!(page, '고친 이름');

      // 입력 → API: 고친 이름이 저장 요청에 실렸다
      await expect.poll(() => puts.length).toBe(1);
      expect(puts[0]).toMatchObject({ name: '고친 이름' });
      // 재조회 실패는 토스트로만 — 실패 제목은 없고 편집기(h1·저장/수정 버튼)가 그대로다
      await expect(page.locator('[data-sonner-toast]').filter({ hasText: `${t.noun} 정보를 불러오지 못했습니다.` })).toBeVisible({
        timeout: 10_000,
      });
      await expect(page.getByRole('heading', { name: `${t.noun} 정보를 불러오지 못했습니다.` })).toHaveCount(0);
      // 편집기는 옛 캐시가 아니라 방금 저장한 이름을 보인다 — 옛 이름으로 다시 저장해 되돌리지 않게(쿼리·차트는 저장 응답을 캐시에 넣는다)
      await expect(page.getByRole('heading', { level: 1, name: '고친 이름' })).toBeVisible();
      await expect(page.getByRole('button', { name: /^(저장|수정)$/ })).toBeVisible();
    });
  }

  test('쿼리 — 네트워크가 끊겨도 불러오지 못함 화면이다', async ({ authenticatedPage: page }) => {
    await query.setup(page);
    await page.route(
      (url) => url.pathname === query.detailPath,
      (route) => (route.request().method() === 'GET' ? route.abort() : route.fallback()),
    );
    await page.goto(query.pagePath);

    await expect(page.getByRole('heading', { name: `${query.noun} 정보를 불러오지 못했습니다.` })).toBeVisible();
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
  });
});
