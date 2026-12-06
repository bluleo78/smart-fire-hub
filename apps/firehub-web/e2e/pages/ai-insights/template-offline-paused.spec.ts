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

/**
 * WD-1209: 단건 조회 없이 목록 캐시 요약(sections [], style null)으로 그린 동안 편집·복제를 열어 두면
 * 빈 섹션·스타일이 저장·복제된다. 요약 폴백 동안은 둘을 끄고, 못 받았다는 안내를 보이며, 빈 섹션 영역을 숨긴다.
 */
test.describe('리포트 양식 상세 — 요약 폴백 (WD-1209)', () => {
  /**
   * 목록 탭으로 캐시를 채운 뒤 오프라인으로 상세에 클라이언트 이동한다.
   * 단건 mock 과 이후 검증이 같은 양식 객체를 쓰도록 template 을 넘길 수 있다(WD-1209).
   */
  async function openSummaryFallback(
    page: Page,
    {
      template = createTemplate({ id: 2, name: '주간 분석 리포트', builtin: false }),
      canWrite = true,
    }: { template?: ReturnType<typeof createTemplate>; canWrite?: boolean } = {},
  ) {
    await mockProactivePermissions(page, { canWrite });
    await setupTemplateDetailMocks(page, 2, template);
    await page.goto('/ai-insights/reports?tab=templates');
    await expect(page.getByText('주간 분석 리포트').first()).toBeVisible();
    await setBrowserOnline(page, false);
    await clientNavigate(page, '/ai-insights/templates/2');
    await expect(page.getByText('주간 분석 리포트').first()).toBeVisible();
  }

  test('목록 캐시만 있고 오프라인이면 편집·복제를 끄고 섹션·스타일을 아직 못 받았다고 알린다', async ({
    authenticatedPage: page,
  }) => {
    await openSummaryFallback(page);

    await expect(page.getByTestId('template-summary-only')).toBeVisible();
    await expect(
      page.getByRole('status').filter({ hasText: '인터넷 연결이 없어 섹션·스타일을 아직 불러오지 못했습니다' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: '편집' })).toBeDisabled();
    await expect(page.getByRole('button', { name: '복제' })).toBeDisabled();
    await expect(page.getByRole('button', { name: '삭제' })).toBeEnabled();
    await page.getByRole('button', { name: '편집' }).click({ force: true });
    await expect(page.locator('#tpl-name')).toHaveCount(0);
    // 빈 섹션으로 오인하게 하는 영역은 그리지 않는다
    await expect(page.getByText('섹션이 없습니다')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '섹션 구조 미리보기' })).toHaveCount(0);
  });

  test('연결되어 단건이 오면 편집이 켜지고 저장은 실제 섹션을 보낸다', async ({ authenticatedPage: page }) => {
    // 복구 회귀 고정(WD-1209): 단건 수신 뒤에는 요약이 아니라 실제 sections·style 이 저장 payload 로 나가야 한다
    // 스타일이 비어 있으면 동기화되지 않아도 통과하므로, 비어 있지 않은 스타일을 줘 단건에서 실제로 채워지는지 본다
    const template = createTemplate({ id: 2, name: '주간 분석 리포트', builtin: false, style: '간결한 보고서 어조' });
    await openSummaryFallback(page, { template });
    await expect(page.getByTestId('template-summary-only')).toBeVisible();

    let captured: { sections?: unknown; style?: unknown } | undefined;
    // 재연결 뒤 단건 응답을 붙잡아 두어, 받는 동안의 화면을 볼 수 있게 한다
    let releaseDetail!: () => void;
    const detailGate = new Promise<void>((resolve) => {
      releaseDetail = resolve;
    });
    await page.route('**/api/v1/proactive/templates/2', async (route) => {
      if (route.request().method() === 'PUT') {
        captured = route.request().postDataJSON();
        return route.fulfill({ json: { ...template, updatedAt: new Date().toISOString() } });
      }
      await detailGate;
      return route.fallback();
    });

    await setBrowserOnline(page, true);
    // 멈춘 채 요약을 이미 그렸으니 재연결 뒤 단건을 받는 동안에도 골격으로 갈아 끼우지 않는다(WD-1209)
    await expect(page.getByTestId('template-summary-only')).toBeVisible();
    await expect(page.getByTestId('template-detail-skeleton')).toHaveCount(0);
    releaseDetail();
    await expect(page.getByTestId('template-summary-only')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '편집' })).toBeEnabled();

    await page.getByRole('button', { name: '편집' }).click();
    const nameInput = page.locator('#tpl-name');
    await nameInput.fill(`${template.name} 수정`);
    await page.getByRole('button', { name: '저장' }).click();

    await expect.poll(() => captured).toBeDefined();
    expect(captured?.sections).toEqual(template.sections);
    expect(captured?.style).toBe('간결한 보고서 어조');
  });

  test('온라인으로 목록에서 들어가 단건을 받는 동안에는 요약 안내가 아니라 골격을 보인다', async ({
    authenticatedPage: page,
  }) => {
    // 리뷰 반려 회귀(WD-1209): 골격 건너뛰기는 멈춘 채 요약을 그린 뒤 재연결할 때만이다 — 온라인 첫 진입은 단건 응답 전까지 골격
    const template = createTemplate({ id: 2, name: '주간 분석 리포트', builtin: false });
    await mockProactivePermissions(page);
    await setupTemplateDetailMocks(page, 2, template);
    let releaseDetail!: () => void;
    const detailGate = new Promise<void>((resolve) => {
      releaseDetail = resolve;
    });
    await page.route('**/api/v1/proactive/templates/2', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      await detailGate;
      return route.fallback();
    });
    await page.goto('/ai-insights/reports?tab=templates');
    await expect(page.getByText('주간 분석 리포트').first()).toBeVisible();
    await clientNavigate(page, '/ai-insights/templates/2');

    await expect(page.getByTestId('template-detail-skeleton')).toBeVisible();
    await expect(page.getByTestId('template-summary-only')).toHaveCount(0);
    releaseDetail();
    await expect(page.getByTestId('template-detail-skeleton')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '편집' })).toBeEnabled();
    await expect(page.getByTestId('template-summary-only')).toHaveCount(0);
  });

  test('기본 양식도 요약 폴백이면 복제를 끈다', async ({ authenticatedPage: page }) => {
    await openSummaryFallback(page, { template: createTemplate({ id: 2, name: '주간 분석 리포트', builtin: true }) });

    await expect(page.getByTestId('template-summary-only')).toBeVisible();
    await expect(page.getByRole('button', { name: '복제' })).toBeDisabled();
    // 기본 양식은 원래 편집이 없어 안내도 복제만 말한다(WD-1209)
    await expect(page.getByTestId('template-summary-only')).toHaveText(
      '인터넷 연결이 없어 섹션·스타일을 아직 불러오지 못했습니다. 연결되면 자동으로 다시 불러오며, 그 전에는 복제할 수 없습니다.',
    );
  });

  test('조회 전용 사용자에게는 편집·복제를 말하지 않고 못 받았다는 사실만 알린다', async ({ authenticatedPage: page }) => {
    // 쓸 권한이 없으면 「다 불러온 뒤 편집·복제할 수 있다」는 말이 옆 권한 안내와 어긋난다(WD-1209)
    await openSummaryFallback(page, { canWrite: false });

    await expect(page.getByTestId('template-readonly-notice')).toBeVisible();
    await expect(page.getByTestId('template-summary-only')).toHaveText(
      '인터넷 연결이 없어 섹션·스타일을 아직 불러오지 못했습니다. 연결되면 자동으로 다시 불러옵니다.',
    );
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
