import type { Page } from '@playwright/test';

import {
  createChartListItem,
  createDashboardListItem,
  createSavedQueryListItem,
} from '../../factories/analytics.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 목록 검색 「검색 초기화」 키보드 초점 회귀 (WD-597·WD-985)
 *
 * WD-1437: 검색 debounce 요청 파라미터(WD-513)·2쪽 검색 한 번 요청(WD-597)·탭 전환·지우기(X) 반영은 vitest 로 옮겼다
 * (analyticsListShared.test.tsx 쿼리·차트·대시보드, data/DatasetListPage.test.tsx 데이터셋).
 * 여기에는 키보드 초점만 남긴다(@input — happy-dom 으로 옮기지 않는다):
 * 결과 없는 검색의 「검색 초기화」를 키보드(Enter)로 눌러도 초점이 body 로 떨어지지 않고 검색 입력으로 간다(WD-985).
 */

const TERM = 'zzz';

interface ListCase {
  title: string;
  url: string;
  apiPath: string;
  placeholder: string;
  /** 페이지가 함께 부르는 부가 API 모킹 (폴더 등) */
  extraMocks?: (page: Page) => Promise<void>;
  /** 응답 항목 하나를 이름으로 만든다 */
  item: (id: number, name: string) => unknown;
}

const cases: ListCase[] = [
  {
    title: '쿼리 목록',
    url: '/analytics/queries',
    apiPath: '/api/v1/analytics/queries',
    placeholder: '쿼리 검색...',
    extraMocks: async (page) => {
      await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);
    },
    item: (id, name) => createSavedQueryListItem({ id, name }),
  },
  {
    title: '차트 목록',
    url: '/analytics/charts',
    apiPath: '/api/v1/analytics/charts',
    placeholder: '차트 검색...',
    item: (id, name) => createChartListItem({ id, name }),
  },
  {
    title: '대시보드 목록',
    url: '/analytics/dashboards',
    apiPath: '/api/v1/analytics/dashboards',
    placeholder: '대시보드 검색...',
    item: (id, name) => createDashboardListItem({ id, name }),
  },
];

test.describe('목록 검색 초기화 키보드 초점 (WD-985)', { tag: '@input' }, () => {
  for (const c of cases) {
    test(`${c.title} — 결과 없는 검색의 「검색 초기화」를 Enter 로 누르면 초점이 검색 입력으로 간다`, async ({
      authenticatedPage: page,
    }) => {
      await c.extraMocks?.(page);
      // 'zzz' 로 시작하는 검색어는 결과 없음, 그 밖에는 초기 목록
      await page.route(
        (url) => url.pathname === c.apiPath,
        (route) => {
          if (route.request().method() !== 'GET') return route.fallback();
          const search = new URL(route.request().url()).searchParams.get('search') ?? '';
          const body = search.startsWith('zzz') ? createPageResponse([]) : createPageResponse([c.item(1, '초기 항목')]);
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        },
      );

      await page.goto(c.url);
      await expect(page.getByText('초기 항목', { exact: true })).toBeVisible();

      // 결과 없는 검색어 → 빈 상태에 검색어 표시(debounce 뒤 반영되므로 문구가 뜰 때까지 조건으로 기다린다)
      const input = page.getByRole('textbox', { name: c.placeholder });
      await input.pressSequentially(TERM, { delay: 40 });
      await expect(page.getByText("'zzz'", { exact: true })).toBeVisible();
      await expect(page.getByText('에 대한 결과가 없습니다.')).toBeVisible();

      // 「검색 초기화」: debounce 를 기다리지 않고 바로 입력 칸을 비운다 — 키보드(Enter)로 눌러도 초점이 검색 입력으로 간다
      const resetBtn = page.getByRole('button', { name: '검색 초기화' });
      await resetBtn.focus();
      await page.keyboard.press('Enter');
      await expect(input).toHaveValue('', { timeout: 250 });
      await expect(input).toBeFocused();
      await expect(page.getByText('초기 항목', { exact: true })).toBeVisible();
    });
  }
});
