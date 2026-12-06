import type { Page } from '@playwright/test';

import { offlineListMessage } from '../../../src/hooks/useOnlineStatus';
import { createTemplate } from '../../factories/ai-insight.factory';
import {
  mockProactivePermissions,
  setupNewJobMocks,
  setupTemplateDetailMocks,
} from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1198: 리포트 양식 상세를 오프라인(캐시 없음)에서 열면 단건·목록 조회가 모두 멈춘 채 데이터가 없어
 * 화면이 「없는 템플릿」으로 판정해 토스트를 띄우고 목록으로 보내던 결함.
 * 이제는 연결 대기 안내(role=status)를 보이고, 연결되면 자동 재조회로 양식을 그린다.
 */

/**
 * 브라우저 오프라인을 흉내 낸다 — navigator.onLine 과 offline/online 이벤트만 바꾼다(TanStack Query onlineManager 가 이 이벤트를 따른다).
 * 실제 네트워크를 끊지 않으므로 lazy 라우트 청크는 dev·preview 서버 모두에서 그대로 받아진다(setOffline 은 /src 모듈 사전 로드가 필요해 preview 에서 깨진다).
 */
async function setBrowserOnline(page: Page, online: boolean) {
  await page.evaluate((value) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
    window.dispatchEvent(new Event(value ? 'online' : 'offline'));
  }, online);
}

/** 클라이언트 라우팅으로 이동한다 — page.goto 는 앱을 새로 띄워 캐시를 비우므로 history + popstate 로 클라이언트 이동한다 */
async function clientNavigate(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/**
 * 양식 캐시가 빈 채로 앱을 띄운다 — 시작 화면(리포트 목록 탭)은 양식 조회를 하지 않으므로, 여기서 요청이 나가면 시험 전제가 깨진 것이다.
 * 두 시험(양식 상세·새 작업)이 같은 준비를 쓴다.
 */
async function openWithoutTemplateCache(page: Page) {
  let templatesRequested = false;
  await page.route('**/api/v1/proactive/templates**', (route) => {
    templatesRequested = true;
    return route.fallback();
  });
  await mockApi(page, 'GET', '/api/v1/proactive/reports**', {
    content: [],
    page: 0,
    size: 20,
    totalElements: 0,
    totalPages: 0,
  });

  await page.goto('/ai-insights/reports?tab=list');
  await expect(page.getByRole('tab', { name: '리포트 양식' })).toBeVisible();
  expect(templatesRequested).toBe(false);
}

test.describe('리포트 양식 상세 — 오프라인 대기 (WD-1198)', () => {
  test('오프라인으로 상세에 들어가면 「없는 템플릿」 대신 연결 대기 안내, 연결되면 양식을 그린다', async ({
    authenticatedPage: page,
  }) => {
    const template = createTemplate({ id: 2, name: '주간 분석 리포트' });
    await setupTemplateDetailMocks(page, 2, template);

    await openWithoutTemplateCache(page);

    await setBrowserOnline(page, false);
    await clientNavigate(page, '/ai-insights/templates/2');

    await expect(page.getByTestId('template-offline')).toBeVisible();
    await expect(
      page.getByRole('status').filter({ hasText: '인터넷 연결이 없어 리포트 양식을 불러오지 못하고 있습니다' }),
    ).toBeVisible();
    await expect(page.getByText('존재하지 않는 템플릿입니다.')).toHaveCount(0);
    await expect(page).toHaveURL(/\/ai-insights\/templates\/2$/);
    await expect(page.getByRole('button', { name: '목록으로' })).toBeVisible();

    // 연결이 돌아오면 자동 재조회로 안내가 사라지고 양식 이름이 채워진다
    await setBrowserOnline(page, true);
    await expect(page.getByText('주간 분석 리포트').first()).toBeVisible();
    await expect(page.getByTestId('template-offline')).toHaveCount(0);
  });

  test('목록 캐시가 있으면 오프라인에서도 상세를 그린다', async ({ authenticatedPage: page }) => {
    const template = createTemplate({ id: 2, name: '주간 분석 리포트' });
    await setupTemplateDetailMocks(page, 2, template);

    // 양식 목록 탭을 온라인으로 열어 목록 캐시를 채운다
    await page.goto('/ai-insights/reports?tab=templates');
    await expect(page.getByText('주간 분석 리포트').first()).toBeVisible();

    await setBrowserOnline(page, false);
    await clientNavigate(page, '/ai-insights/templates/2');

    // 단건은 멈췄어도 목록 캐시 요약으로 본문을 그린다 — 안내로 바꾸지 않는다
    await expect(page.getByText('주간 분석 리포트').first()).toBeVisible();
    await expect(page.getByTestId('template-offline')).toHaveCount(0);
    await expect(page.getByText('존재하지 않는 템플릿입니다.')).toHaveCount(0);
    await expect(page).toHaveURL(/\/ai-insights\/templates\/2$/);
  });
});

test.describe('스마트 작업 양식 고르기 — 오프라인 대기 (WD-1198)', () => {
  test('오프라인으로 새 작업을 열면 양식 고르기가 비활성이고 연결 대기 안내, 연결되면 고를 수 있다', async ({
    authenticatedPage: page,
  }) => {
    await setupNewJobMocks(page);
    await mockProactivePermissions(page);

    await openWithoutTemplateCache(page);

    await setBrowserOnline(page, false);
    await clientNavigate(page, '/ai-insights/jobs/new');

    // 기본이 「직접 설정」 모드라 양식 고르기가 바로 보인다 — 목록 없이 멈췄으니 비활성 + 안내
    await expect(page.locator('#job-template')).toBeDisabled();
    await expect(page.getByTestId('job-template-offline')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: offlineListMessage('리포트 양식') })).toBeVisible();

    // 연결이 돌아오면 자동 재조회로 안내가 사라지고 양식을 고를 수 있다
    await setBrowserOnline(page, true);
    await expect(page.locator('#job-template')).toBeEnabled();
    await expect(page.getByTestId('job-template-offline')).toHaveCount(0);
    await page.locator('#job-template').click();
    await expect(page.getByRole('option', { name: '주간 통계 리포트' })).toBeVisible();
  });
});
