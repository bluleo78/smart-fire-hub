/**
 * 파이프라인 트리거 탭 E2E 테스트
 *
 * AddTriggerDialog / EditTriggerDialog / TriggerTab / 각 Form(Schedule/Webhook)
 * 라인 커버리지를 끌어올리기 위한 상호작용 시나리오.
 * - API 모킹 기반으로 POST/PUT/DELETE/PATCH payload 를 검증한다.
 */

import type { Page } from '@playwright/test';

import type { TriggerEventResponse } from '@/types/pipeline';

import { createDataset } from '../../factories/dataset.factory';
import { createPipelineDetail, createTrigger } from '../../factories/pipeline.factory';
import { createPageResponse,mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { mockCronPreview, TRIGGER_CRON_PREVIEW_PATH } from '../../fixtures/cron-preview.fixture';
import { grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

/** 파이프라인 상세 + 트리거 리스트 공통 모킹 */
async function setupTriggerTabMocks(
  page: Page,
  options?: { triggers?: ReturnType<typeof createTrigger>[]; events?: TriggerEventResponse[] },
) {
  const pipelineId = 1;
  const triggers = options?.triggers ?? [];
  const events = options?.events ?? [];

  await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}`, createPipelineDetail({ id: pipelineId }));
  await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}/executions`, createPageResponse([]));
  await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}/triggers`, triggers);
  await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}/trigger-events`, events);
  // 「다음 5회」 미리보기 기본 응답(WD-391) — 테스트가 다시 불러 덮어쓸 수 있다
  await mockCronPreview(page, TRIGGER_CRON_PREVIEW_PATH);
  await mockApi(page, 'GET', '/api/v1/datasets', {
    content: [],
    page: 0,
    size: 1000,
    totalElements: 0,
    totalPages: 0,
  });
}

/** 트리거 탭으로 이동하는 공통 헬퍼 */
async function gotoTriggerTab(page: Page) {
  await page.goto('/pipelines/1');
  await page.getByRole('tab', { name: '트리거' }).click();
  await expect(page.getByRole('button', { name: /새 트리거/ })).toBeVisible();
}

test.describe('파이프라인 트리거 탭', () => {
  // 실행·수정·트리거 편집 버튼은 권한이 있을 때만 보인다(WD-219) — 기본 인증 fixture 는 권한이 비어 있어 모든 쓰기 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  // WD-1223: 섹션 제목(WD-1226 뒤 h2)이 머리글 파이프라인 이름(18px)보다 커서 위계가 뒤집혔던 결함 회귀 방지
  test('섹션 제목 「트리거」가 머리글 파이프라인 이름보다 작다 (WD-1223)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);
    await gotoTriggerTab(page);

    const sectionFontSize = await page
      .getByRole('heading', { name: '트리거', level: 2 })
      .evaluate((el) => getComputedStyle(el).fontSize);
    expect(sectionFontSize).toBe('16px');

    // 같은 이름 텍스트가 sr-only h1·브레드크럼에도 있으므로 머리글 요소(text-lg)로 좁힌다
    const { name } = createPipelineDetail({ id: 1 });
    const headerFontSize = await page
      .locator('.text-lg', { hasText: name })
      .first()
      .evaluate((el) => getComputedStyle(el).fontSize);
    expect(headerFontSize).toBe('18px');

    expect(parseFloat(sectionFontSize)).toBeLessThan(parseFloat(headerFontSize));
  });

  test('스케줄 트리거 추가 — cron + concurrencyPolicy 가 POST payload 로 전송된다', { tag: '@smoke' }, async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    // 트리거 생성 API — payload 캡처
    const created = createTrigger({
      id: 10,
      name: '매일 아침 9시',
      triggerType: 'SCHEDULE',
      config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
    });
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines/1/triggers',
      created,
      { capture: true },
    );

    await gotoTriggerTab(page);

    // 추가 버튼 클릭 → 타입 선택 화면
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: '새 트리거' })).toBeVisible();

    // 스케줄 선택
    await page.getByRole('button', { name: /스케줄.*Cron/ }).click();

    // 이름 입력
    await page.getByLabel(/^이름/).fill('매일 아침 9시');
    await page.getByLabel('설명').fill('오전 배치 실행');

    // 생성
    await page.getByRole('button', { name: '만들기' }).click();

    // POST payload 검증
    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({
      name: '매일 아침 9시',
      triggerType: 'SCHEDULE',
      description: '오전 배치 실행',
      config: {
        cron: '0 9 * * *',
        timezone: 'Asia/Seoul',
        concurrencyPolicy: 'SKIP',
      },
    });
  });

  test('웹훅 트리거 추가 — secret 을 POST payload 로 전송한다', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    const created = createTrigger({
      id: 11,
      name: 'GitHub webhook',
      triggerType: 'WEBHOOK',
      config: { webhookId: 'abc-123', secret: 'my-secret-key' },
    });
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines/1/triggers',
      created,
      { capture: true },
    );

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /웹훅.*HTTP POST/ }).click();

    await page.getByLabel(/^이름/).fill('GitHub webhook');

    // 시크릿 입력 (password 타입 input)
    await page
      .getByPlaceholder('HMAC-SHA256 서명 검증에 사용할 시크릿 키')
      .fill('my-secret-key');

    await page.getByRole('button', { name: '만들기' }).click();

    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({
      name: 'GitHub webhook',
      triggerType: 'WEBHOOK',
      config: { secret: 'my-secret-key' },
    });

    // WD-1192: 만든 뒤에는 입력한 평문 시크릿을 화면 상태에서 지운다 — 비활성 칸에 남지 않는다
    await expect(page.getByRole('dialog').getByText('웹훅 URL')).toBeVisible();
    await expect(page.getByLabel('시크릿 키 (선택)')).toHaveValue('');
  });

  // WD-1192: 보이는 글자 없는 시크릿은 서버가 「시크릿 없음」(hasSecret false)으로 저장한다 — 화면은 그 응답대로 안내하고 칸을 비운다.
  test('웹훅 트리거 추가 — 공백만 넣은 시크릿은 서버 응답대로 「시크릿 없음」을 안내한다 (WD-1192)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    const created = createTrigger({
      id: 12,
      name: 'Blank secret webhook',
      triggerType: 'WEBHOOK',
      config: { webhookId: 'abc-123', hasSecret: false },
    });
    await mockApi(page, 'POST', '/api/v1/pipelines/1/triggers', created);

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /웹훅.*HTTP POST/ }).click();
    await page.getByLabel(/^이름/).fill('Blank secret webhook');

    const secretInput = page.getByPlaceholder('HMAC-SHA256 서명 검증에 사용할 시크릿 키');
    await secretInput.fill('   ');
    await page.getByRole('button', { name: '만들기' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('시크릿 없음 — 서명 없이 수신합니다.')).toBeVisible();
    await expect(
      dialog.getByText('시크릿 설정됨 — 수신 시 서명을 검증합니다.'),
    ).toHaveCount(0);
    // 비활성 칸에 ••• 가 남지 않는다.
    await expect(secretInput).toHaveValue('');
  });

  test('웹훅 트리거 추가 — 생성 후 다이얼로그가 유지되고 웹훅 URL이 표시된다 (refs #28)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    // 생성 응답에 webhookId 포함 — WebhookTriggerForm의 URL 표시 UI 활성화 조건
    const created = createTrigger({
      id: 13,
      name: '슬랙 알림 웹훅',
      triggerType: 'WEBHOOK',
      config: { webhookId: 'wh-test-uuid-1234', secret: '' },
    });
    await mockApi(page, 'POST', '/api/v1/pipelines/1/triggers', created);

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /웹훅.*HTTP POST/ }).click();

    await page.getByLabel(/^이름/).fill('슬랙 알림 웹훅');
    await page.getByRole('button', { name: '만들기' }).click();

    // 생성 후 다이얼로그가 닫히지 않고 유지되어야 함 (버그 #28 회귀 방지)
    await expect(page.getByRole('dialog')).toBeVisible();

    // 웹훅 URL이 다이얼로그 내에 표시되어야 함
    await expect(page.getByText('웹훅 URL')).toBeVisible();
    await expect(page.getByText(/wh-test-uuid-1234/)).toBeVisible();

    // 생성 완료 후에는 이름/설명뿐 아니라 시크릿 키 입력란도 비활성화되어야 함 (#656 회귀 방지)
    // — isEditMode 미전달로 시크릿 필드만 활성 상태로 남아 편집 가능한 것처럼 보이던 버그
    await expect(page.getByLabel(/^이름/)).toBeDisabled();
    await expect(page.getByPlaceholder('HMAC-SHA256 서명 검증에 사용할 시크릿 키')).toBeDisabled();
    await expect(page.getByText('시크릿 키는 수정할 수 없습니다')).toBeVisible();

    // "닫기" 버튼이 표시되어 수동으로 닫을 수 있어야 함
    // 푸터의 텍스트 닫기 버튼 (X 아이콘 sr-only 버튼과 구분하기 위해 data-slot="button" 사용)
    const closeBtn = page.locator('[data-slot="button"]:has-text("닫기")');
    await expect(closeBtn).toBeVisible();

    // 닫기 후 다이얼로그가 사라져야 함
    await closeBtn.click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
  });

  /**
   * 회귀 방지 테스트 (WD-113)
   * 설명을 모두 지우고 저장하면 PUT 에 빈 문자열 description 이 실려야 서버가 "지움"으로 처리한다.
   * 예전엔 `trim() || undefined` 로 키가 빠져 "바꾸지 않음"이 되고, 「수정되었습니다」 후에도 옛 설명이 남았다.
   */
  test('트리거 편집 — 설명을 지우고 저장하면 빈 description 이 PUT 에 실린다 (WD-113)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 6,
      name: '설명 있는 스케줄',
      description: '지울 설명',
      triggerType: 'SCHEDULE',
      config: { cron: '0 0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    const updateCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1/triggers/6', '', { capture: true });

    await gotoTriggerTab(page);
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();

    const dialog = page.getByRole('dialog');
    const desc = dialog.getByLabel('설명');
    await expect(desc).toHaveValue('지울 설명');
    await desc.fill('');
    await dialog.getByRole('button', { name: '저장' }).click();

    const req = await updateCapture.waitForRequest();
    expect(req.payload).toHaveProperty('description', '');
    expect(req.payload).toMatchObject({ name: '설명 있는 스케줄' });
  });

  /**
   * 회귀 방지 테스트 (WD-220)
   * 서버는 웹훅 시크릿 암호문 대신 hasSecret 만 내려준다. 편집 창은 그 값으로 「시크릿 설정됨」을 보이고,
   * 저장 PUT 에 암호문을 싣지 않아야 한다(서버가 DB 값을 유지한다).
   */
  test('트리거 편집 — 웹훅은 hasSecret 으로 시크릿 설정 상태를 보이고 PUT 에 암호문을 싣지 않는다 (WD-220)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 7,
      name: '서명 웹훅',
      triggerType: 'WEBHOOK',
      config: { webhookId: 'wh-wd220', hasSecret: true },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    const updateCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1/triggers/7', '', { capture: true });

    await gotoTriggerTab(page);
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('시크릿 설정됨 — 수신 시 서명을 검증합니다.')).toBeVisible();
    await expect(dialog.getByPlaceholder('설정됨 (보안상 표시하지 않습니다)')).toBeDisabled();

    await dialog.getByLabel(/^이름/).fill('서명 웹훅 (수정)');
    await dialog.getByRole('button', { name: '저장' }).click();

    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: '서명 웹훅 (수정)', config: { webhookId: 'wh-wd220' } });
    expect((req.payload as { config: Record<string, unknown> }).config).not.toHaveProperty('secretEncrypted');
  });

  test('트리거 편집 — 웹훅 시크릿이 없으면 「시크릿 없음」을 보인다 (WD-220)', async ({ authenticatedPage: page }) => {
    const existing = createTrigger({
      id: 8,
      name: '서명 없는 웹훅',
      triggerType: 'WEBHOOK',
      config: { webhookId: 'wh-wd220-none', hasSecret: false },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });

    await gotoTriggerTab(page);
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();

    await expect(page.getByRole('dialog').getByText('시크릿 없음 — 서명 없이 수신합니다.')).toBeVisible();
  });

  test('트리거 편집 — 이름 변경 후 PUT payload 검증', async ({ authenticatedPage: page }) => {
    const existing = createTrigger({
      id: 5,
      name: '기존 스케줄',
      triggerType: 'SCHEDULE',
      config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });

    const updateCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/pipelines/1/triggers/5',
      { ...existing, name: '수정된 스케줄' },
      { capture: true },
    );

    await gotoTriggerTab(page);

    // 드롭다운 → 편집
    await expect(page.getByText('기존 스케줄')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();

    await expect(page.getByRole('dialog').getByText('트리거 편집')).toBeVisible();

    // 이름 변경
    const nameInput = page.getByLabel(/^이름/);
    await nameInput.fill('수정된 스케줄');

    await page.getByRole('button', { name: '저장' }).click();

    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: '수정된 스케줄' });
  });

  /**
   * 회귀 방지 테스트 (#641)
   * EditTriggerDialog의 validate()가 빈 값만 체크하고 cronstrue 형식 검증이 없어,
   * 문법적으로 잘못된 Cron이 오류 없이 그대로 PUT 저장되던 결함.
   */
  test('트리거 편집 — 유효하지 않은 cron 표현식 입력 시 에러가 표시되고 저장이 차단된다 (refs #641)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 5,
      name: '기존 스케줄',
      triggerType: 'SCHEDULE',
      config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });

    let apiCalled = false;
    await page.route('/api/v1/pipelines/1/triggers/5', (route) => {
      if (route.request().method() === 'PUT') {
        apiCalled = true;
        return route.fulfill({ status: 200, body: JSON.stringify(existing) });
      }
      return route.continue();
    });

    await gotoTriggerTab(page);

    await expect(page.getByText('기존 스케줄')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    await expect(page.getByRole('dialog').getByText('트리거 편집')).toBeVisible();

    // 유효하지 않은 cron 직접 입력
    const cronInput = page.locator('input[placeholder*="* * *"]').first();
    await cronInput.fill('invalid-cron');

    await page.getByRole('button', { name: '저장' }).click();

    // 에러 메시지 표시, API 미호출 — 잘못된 값이 저장되면 안 된다
    await expect(page.getByText('유효하지 않은 Cron 표현식입니다')).toBeVisible();
    expect(apiCalled).toBe(false);
  });

  /**
   * WD-366: 매초(`* * * * * *`)처럼 1분보다 잦은 cron 은 입력 중 안내되고 저장(PUT)이 막힌다.
   * 형식은 맞아 예전엔 「1초마다」로 풀어 보여 주고 그대로 저장돼 파이프라인이 끊임없이 재실행됐다. 매분으로 고치면 저장된다.
   */
  test('트리거 편집 — 1분보다 잦은 cron 은 안내되고 저장이 차단된다 (WD-366)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 5,
      name: '기존 스케줄',
      triggerType: 'SCHEDULE',
      config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    const updateCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1/triggers/5', existing, {
      capture: true,
    });

    await gotoTriggerTab(page);
    await expect(page.getByText('기존 스케줄')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    await expect(page.getByRole('dialog').getByText('트리거 편집')).toBeVisible();

    const message = /실행 주기는 1분보다 짧게 할 수 없습니다/;
    const cronInput = page.locator('input[placeholder*="* * *"]').first();
    await cronInput.fill('* * * * * *');

    // 입력 중 바로 안내, 저장 시도해도 PUT 없음
    await expect(page.getByRole('dialog').getByText(message)).toBeVisible();
    await expect(cronInput).toHaveAttribute('aria-invalid', 'true');
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('dialog').getByText(message)).toBeVisible();
    await page.waitForTimeout(300);
    expect(updateCapture.requests).toHaveLength(0);

    // 매분(초 칸 숫자 하나)으로 고치면 안내가 사라지고 그 값으로 저장된다
    await cronInput.fill('0 * * * * *');
    await expect(page.getByRole('dialog').getByText(message)).toHaveCount(0);
    await page.getByRole('button', { name: '저장' }).click();
    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({ config: { cron: '0 * * * * *' } });
  });

  /**
   * 회귀 방지 테스트 (#638의 stale-error 처리가 EditTriggerDialog에서도 동작하는지 확인)
   * 잘못된 cron으로 1차 저장 실패 후 값을 올바르게 고치면, 재제출 없이도
   * stale하게 남아있던 오류 문구가 즉시 사라져야 한다.
   */
  test('트리거 편집 — 잘못된 cron 저장 실패 후 값을 고치면 오류 문구가 즉시 사라진다 (refs #638, #641)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 5,
      name: '기존 스케줄',
      triggerType: 'SCHEDULE',
      config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });

    let apiCalled = false;
    await page.route('/api/v1/pipelines/1/triggers/5', (route) => {
      if (route.request().method() === 'PUT') {
        apiCalled = true;
        return route.fulfill({ status: 200, body: JSON.stringify(existing) });
      }
      return route.continue();
    });

    await gotoTriggerTab(page);

    await expect(page.getByText('기존 스케줄')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    await expect(page.getByRole('dialog').getByText('트리거 편집')).toBeVisible();

    const cronInput = page.locator('input[placeholder*="* * *"]').first();

    // 1차: 잘못된 cron으로 저장 시도 → 오류 표시 확인
    await cronInput.fill('invalid cron here');
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByText('유효하지 않은 Cron 표현식입니다')).toBeVisible();
    expect(apiCalled).toBe(false);

    // 값을 유효한 cron으로 고침 — 재제출 없이도 stale 오류 문구가 사라져야 함
    await cronInput.fill('0 9 * * *');
    await expect(page.getByText('유효하지 않은 Cron 표현식입니다')).not.toBeVisible();

    // 재제출 시 정상적으로 저장됨
    await page.getByRole('button', { name: '저장' }).click();
    await expect.poll(() => apiCalled).toBe(true);
  });

  /**
   * 회귀 방지 테스트 (WD-107)
   * 스케줄 트리거를 편집해 프리셋("매일 09:00", 5필드)으로 바꿔 저장하면 서버가 6필드로 정규화·재등록하고
   * 다음 실행 시각을 새 cron 기준으로 갱신한다. 화면은 저장 후 목록을 다시 읽어 새 "다음 실행"을 보여야 한다
   * (결함 당시엔 스케줄이 사라진 채 옛 03:00 이 그대로 남았다).
   * 목록 GET 모킹은 PUT 전후로 응답이 바뀌는 상태형이다 — 고정 응답이면 재조회 여부를 증명하지 못한다.
   */
  test('트리거 편집 — 프리셋으로 cron 을 바꿔 저장하면 "다음 실행"이 새 시각으로 갱신된다 (WD-107)', async ({
    authenticatedPage: page,
  }) => {
    // 서버가 생성 시 정규화해 돌려주는 형태(6필드)와 trigger_state 에서 꺼낸 UTC nextFireTime 을 그대로 흉내 낸다.
    const OLD_NEXT = '2026-10-20T18:00:00Z'; // 03:00 Asia/Seoul
    const NEW_NEXT = '2026-10-21T00:00:00Z'; // 09:00 Asia/Seoul
    const existing = createTrigger({
      id: 5,
      name: '매일새벽',
      description: '',
      triggerType: 'SCHEDULE',
      config: { cron: '0 0 3 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
      nextFireTime: OLD_NEXT,
    });
    const updated = {
      ...existing,
      config: { cron: '0 0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
      nextFireTime: NEW_NEXT,
    };
    await setupTriggerTabMocks(page, { triggers: [existing] });

    // 목록 GET: PUT 이 성공한 뒤부터는 갱신된 트리거를 돌려준다(나중에 등록한 route 가 우선한다).
    let saved = false;
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([saved ? updated : existing]),
        });
      },
    );
    let putPayload: unknown = null;
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers/5',
      (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        putPayload = route.request().postDataJSON();
        saved = true;
        // 실제 API 는 204 No Content 를 돌려준다.
        return route.fulfill({ status: 204, body: '' });
      },
    );

    // 화면과 같은 방식(ko-KR 로케일, 브라우저 시간대)으로 기대 문구를 만든다 — 실행 환경 시간대에 묶이지 않게.
    // 문자열 파싱 시간대 함정(#691)을 피하려고 UTC epoch 숫자로 넘긴다.
    await gotoTriggerTab(page);
    const [oldText, newText] = await page.evaluate(
      ([a, b]) =>
        // eslint-disable-next-line no-restricted-syntax -- 서버 문자열이 아니라 UTC epoch 숫자다
        [new Date(a).toLocaleString('ko-KR'), new Date(b).toLocaleString('ko-KR')],
      [Date.UTC(2026, 9, 20, 18), Date.UTC(2026, 9, 21, 0)],
    );
    await expect(page.getByText(`다음 실행: ${oldText}`)).toBeVisible();

    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('트리거 편집')).toBeVisible();

    await dialog.getByRole('button', { name: '매일 09:00' }).click();
    await dialog.getByRole('button', { name: '저장' }).click();

    // 웹 프리셋은 5필드를 보낸다 — 정규화는 서버 책임이다.
    await expect.poll(() => putPayload).toMatchObject({ config: { cron: '0 9 * * *' } });
    await expect(page.getByText('트리거 "매일새벽"이 수정되었습니다.')).toBeVisible();
    await expect(dialog).toBeHidden();

    // 저장 후 재조회로 "다음 실행"이 새 시각으로 바뀌고 옛 시각은 사라져야 한다.
    await expect(page.getByText(`다음 실행: ${newText}`)).toBeVisible();
    await expect(page.getByText(`다음 실행: ${oldText}`)).toHaveCount(0);
  });

  /**
   * 회귀 방지 테스트 (WD-107)
   * 서버가 수정 요청의 cron 을 거부(400)하면 서버 문구를 그대로 보여 주고 다이얼로그를 닫지 않아야 한다 —
   * "수정되었습니다"처럼 성공으로 보이면 안 된다.
   */
  test('트리거 편집 — 서버가 cron 을 거부하면(400) 서버 오류 문구를 보여 주고 다이얼로그를 유지한다 (WD-107)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 5,
      name: '매일새벽',
      triggerType: 'SCHEDULE',
      config: { cron: '0 0 3 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    // 실제 GlobalExceptionHandler(IllegalArgumentException → 400) 응답 형태를 흉내 낸다.
    await mockApi(
      page,
      'PUT',
      '/api/v1/pipelines/1/triggers/5',
      { status: 400, error: 'Bad Request', message: '유효하지 않은 cron 표현식입니다: 0 9 * * *' },
      { status: 400 },
    );

    await gotoTriggerTab(page);
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('트리거 편집')).toBeVisible();

    await dialog.getByRole('button', { name: '매일 09:00' }).click();
    await dialog.getByRole('button', { name: '저장' }).click();

    await expect(page.getByText('유효하지 않은 cron 표현식입니다: 0 9 * * *')).toBeVisible();
    await expect(page.getByText('트리거 "매일새벽"이 수정되었습니다.')).toHaveCount(0);
    await expect(dialog.getByText('트리거 편집')).toBeVisible();
  });

  test('트리거 삭제 — 확인 다이얼로그 후 DELETE 호출', async ({ authenticatedPage: page }) => {
    const existing = createTrigger({ id: 7, name: '삭제 대상 트리거' });
    await setupTriggerTabMocks(page, { triggers: [existing] });

    let deleteCalled = false;
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers/7',
      (route) => {
        if (route.request().method() === 'DELETE') {
          deleteCalled = true;
          return route.fulfill({ status: 204, body: '' });
        }
        return route.fallback();
      },
    );

    await gotoTriggerTab(page);

    await expect(page.getByText('삭제 대상 트리거')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '삭제' }).click();

    // AlertDialog 확인
    await expect(page.getByRole('alertdialog').getByText(/트리거 삭제/)).toBeVisible();
    // WD-13: 삭제 확인은 destructive
    await expect(page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true })).toHaveAttribute('data-variant', 'destructive');
    await page.getByRole('button', { name: '삭제', exact: true }).click();

    // 짧은 대기 후 호출 여부 확인
    await expect.poll(() => deleteCalled).toBe(true);
  });

  test('트리거 활성/비활성 토글 — PATCH 호출 검증', async ({ authenticatedPage: page }) => {
    const existing = createTrigger({ id: 8, name: '토글 대상', isEnabled: true });
    await setupTriggerTabMocks(page, { triggers: [existing] });

    let toggleCalled = false;
    let togglePayload: unknown;
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers/8/toggle',
      (route) => {
        if (route.request().method() === 'PATCH') {
          toggleCalled = true;
          togglePayload = route.request().postDataJSON();
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ...existing, isEnabled: false }),
          });
        }
        return route.fallback();
      },
    );

    await gotoTriggerTab(page);

    await expect(page.getByText('토글 대상')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: /비활성화|활성화/ }).click();

    await expect.poll(() => toggleCalled).toBe(true);
    // WD-435: 켜진 트리거의 「비활성화」는 원하는 상태(enabled=false)를 실어 보낸다.
    expect(togglePayload).toEqual({ enabled: false });
  });

  test('옛 화면에서 꺼진 것으로 보이는 트리거를 「활성화」하면 enabled=true 를 보내고 활성화 토스트가 뜬다 (WD-435)', async ({ authenticatedPage: page }) => {
    // 화면은 「비활성」을 보고 있다 — 그사이 서버에서 이미 켜졌어도 요청은 「켜라」여야 한다(예전엔 서버가 값을 뒤집어 꺼졌다).
    const existing = createTrigger({ id: 8, name: '켤 대상', isEnabled: false });
    await setupTriggerTabMocks(page, { triggers: [existing] });

    let togglePayload: unknown;
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers/8/toggle',
      (route) => {
        if (route.request().method() === 'PATCH') {
          togglePayload = route.request().postDataJSON();
          return route.fulfill({ status: 204 });
        }
        return route.fallback();
      },
    );

    await gotoTriggerTab(page);

    await expect(page.getByText('켤 대상')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '활성화', exact: true }).click();

    await expect.poll(() => togglePayload).toEqual({ enabled: true });
    await expect(page.getByText('트리거 "켤 대상"이 활성화되었습니다.')).toBeVisible();
  });

  test('트리거 이름 미입력 시 유효성 에러가 표시된다', async ({ authenticatedPage: page }) => {
    await setupTriggerTabMocks(page);

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /스케줄/ }).click();

    // 이름 비운 채로 생성 시도
    await page.getByRole('button', { name: '만들기' }).click();

    await expect(page.getByText('트리거 이름을 입력하세요')).toBeVisible();
  });

  // WD-1225: 이름 오류가 입력칸·스크린리더에 연결되고 제출 실패 시 첫 오류 칸으로 포커스가 간다
  test('트리거 생성 — 이름 비우고 만들면 이름 칸이 오류로 표시되고 문구와 연결되며 포커스가 간다 (WD-1225)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);
    await gotoTriggerTab(page);
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /웹훅/ }).click();

    // 검증에 막히면 생성 요청이 나가지 않는다 — 나중에 등록한 라우트가 먼저 잡으므로 fallback 으로 위 모킹에 넘긴다
    let postCount = 0;
    await page.route('**/api/v1/pipelines/1/triggers', async (route) => {
      if (route.request().method() === 'POST') postCount += 1;
      await route.fallback();
    });

    await page.getByRole('button', { name: '만들기' }).click();

    const nameInput = page.locator('#trigger-name');
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    // 연결 id 값 자체를 고정한다(재시도 단언) — 문구 요소와 id 가 어긋나면 잡는다
    await expect(nameInput).toHaveAttribute('aria-describedby', 'trigger-name-error');
    await expect(page.locator('#trigger-name-error')).toHaveText('트리거 이름을 입력하세요');
    await expect(nameInput).toBeFocused();
    expect(postCount).toBe(0);
  });

  test('트리거 생성 — 같은 빈 이름으로 다시 만들면 포커스가 다시 이름 칸으로 간다 (WD-1225)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);
    await gotoTriggerTab(page);
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /스케줄/ }).click();

    const submit = page.getByRole('button', { name: '만들기' });
    await submit.click();
    await expect(page.locator('#trigger-name')).toBeFocused();

    await submit.focus();
    await expect(page.locator('#trigger-name')).not.toBeFocused();
    await submit.click();
    await expect(page.locator('#trigger-name')).toBeFocused();
  });

  test('트리거 생성 — 이름을 채우고 cron 만 틀리면 포커스가 Cron 칸으로 간다 (WD-1225)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);
    await gotoTriggerTab(page);
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /스케줄/ }).click();

    await page.locator('#trigger-name').fill('야간');
    const cronInput = page.locator('input[placeholder*="* * *"]').first();
    await cronInput.fill('not a cron');
    await page.getByRole('button', { name: '만들기' }).click();

    await expect(cronInput).toHaveAttribute('aria-invalid', 'true');
    await expect(cronInput).toBeFocused();
    await expect(page.locator('#trigger-name')).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('트리거 생성 — 이름 오류 뒤 이름을 입력하면 오류 연결이 풀린다 (WD-1225)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);
    await gotoTriggerTab(page);
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /웹훅/ }).click();

    await page.getByRole('button', { name: '만들기' }).click();
    const nameInput = page.locator('#trigger-name');
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');

    await nameInput.fill('웹훅1');
    await expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(nameInput).not.toHaveAttribute('aria-describedby');
  });

  test('트리거 편집 — 이름을 지우고 저장하면 PUT 없이 이름 칸이 오류로 표시되고 포커스가 간다 (WD-1225)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 5,
      name: '기존 스케줄',
      triggerType: 'SCHEDULE',
      config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    // PUT 이 한 번이라도 나가면 센다 — 검증 오류인데 저장 요청이 나가면 안 된다
    let putCount = 0;
    await page.route('**/api/v1/pipelines/1/triggers/5', async (route) => {
      if (route.request().method() === 'PUT') putCount += 1;
      await route.fallback();
    });
    await gotoTriggerTab(page);

    await expect(page.getByText('기존 스케줄')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    await expect(page.getByRole('dialog').getByText('트리거 편집')).toBeVisible();

    const nameInput = page.locator('#edit-trigger-name');
    await nameInput.fill('');
    await page.getByRole('button', { name: '저장' }).click();

    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    // 연결 id 값 자체를 고정한다(재시도 단언) — 문구 요소와 id 가 어긋나면 잡는다
    await expect(nameInput).toHaveAttribute('aria-describedby', 'edit-trigger-name-error');
    await expect(page.locator('#edit-trigger-name-error')).toHaveText('트리거 이름을 입력하세요');
    await expect(nameInput).toBeFocused();
    expect(putCount).toBe(0);

    await nameInput.fill('다시');
    await expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(nameInput).not.toHaveAttribute('aria-describedby');
  });

  test('API 트리거 추가 — 생성 후 one-time 토큰이 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    // API 트리거 생성 응답 — config.rawToken에 one-time 토큰 포함
    const created = createTrigger({
      id: 12,
      name: '외부 시스템 API 트리거',
      triggerType: 'API',
      config: { allowedIps: ['10.0.0.1/24'], rawToken: 'api-token-abc123' },
    });
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines/1/triggers',
      created,
      { capture: true },
    );

    await gotoTriggerTab(page);

    // 트리거 추가 → API 유형 선택
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /API.*외부 API/ }).click();

    // 이름 입력
    await page.getByLabel(/^이름/).fill('외부 시스템 API 트리거');

    // IP 제한 추가
    await page.getByPlaceholder('192.168.1.0/24').fill('10.0.0.1/24');
    await page.getByRole('button', { name: '추가' }).click();

    // IP 배지가 표시되어야 함
    await expect(page.getByText('10.0.0.1/24')).toBeVisible();

    // 트리거 생성
    await page.getByRole('button', { name: '만들기' }).click();

    // POST payload 검증
    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({
      name: '외부 시스템 API 트리거',
      triggerType: 'API',
      config: { allowedIps: ['10.0.0.1/24'] },
    });

    // API 타입은 창을 닫지 않고 one-time 토큰을 표시해야 함
    await expect(page.getByText('이 토큰은 다시 볼 수 없습니다')).toBeVisible();
    await expect(page.getByText('api-token-abc123', { exact: true })).toBeVisible();
  });

  /**
   * 회귀 방지 테스트 (WD-1201)
   * 트리거 생성 직후 토큰 화면에서 IP 제한이 편집 가능하면, 바뀐 값은 서버에 저장되지 않는데
   * 사용자는 저장된 것으로 착각한다. 생성 완료(createdTrigger) 상태에서
   * IP 입력 칸·「추가」 버튼·칩 삭제가 모두 잠기는지 검증한다.
   */
  test('API 트리거 추가 — 생성 후 IP 제한 칸·추가·칩 삭제가 잠긴다 (WD-1201)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    // API 트리거 생성 응답 — one-time 토큰과 이미 설정된 IP 를 함께 돌려준다
    const created = createTrigger({
      id: 13,
      name: 'IP 잠금 API 트리거',
      triggerType: 'API',
      config: { allowedIps: ['10.0.0.0/8'], rawToken: 'api-token-lock' },
    });
    const createCapture = await mockApi(page, 'POST', '/api/v1/pipelines/1/triggers', created, { capture: true });

    await gotoTriggerTab(page);

    // 새 트리거 → API 유형 선택 → 이름 입력 → IP 추가 → 만들기
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /API.*외부 API/ }).click();
    await page.getByLabel(/^이름/).fill('IP 잠금 API 트리거');
    await page.getByPlaceholder('192.168.1.0/24').fill('10.0.0.0/8');
    await page.getByRole('button', { name: '추가' }).click();
    await expect(page.getByText('10.0.0.0/8')).toBeVisible();
    await page.getByRole('button', { name: '만들기' }).click();

    // 토큰 화면에 진입했는지 먼저 확인한다 — 잠금 단언이 뜻하지 않은 화면에서 돌지 않게
    await expect(page.getByText('이 토큰은 다시 볼 수 없습니다')).toBeVisible();

    // 잠금 1·2: 생성 후에는 IP 입력 칸과 「추가」 버튼이 비활성화되어야 한다
    await expect(page.getByPlaceholder('192.168.1.0/24')).toBeDisabled();
    await expect(page.getByRole('button', { name: '추가' })).toBeDisabled();

    // 잠금 3: 이미 붙은 칩은 삭제 표시(×)가 없는 읽기 전용 문구여야 한다 — 잠금이 풀려 있으면 「10.0.0.0/8 ×」 로 보인다
    await expect(page.getByText('10.0.0.0/8', { exact: true })).toBeVisible();
    await expect(page.getByText('10.0.0.0/8 ×')).toHaveCount(0);

    // 클릭해도 칩이 그대로 남는다(삭제 핸들러 없음)
    await page.getByText('10.0.0.0/8', { exact: true }).click();
    await expect(page.getByText('10.0.0.0/8', { exact: true })).toBeVisible();
    expect(createCapture.requests).toHaveLength(1);
  });

  /**
   * 회귀 방지 테스트 (WD-1201 리뷰 후속)
   * 「추가」 로 낸 지역 오류(중복 IP)가 남은 채 만들면, 잠긴 토큰 화면 칸 아래에 빨간 오류가 남아 있었다.
   * 이제 고칠 수 없는 칸이라 오류 줄과 aria-invalid 가 사라져야 한다.
   */
  test('API 트리거 추가 — 「추가」 오류를 낸 채 만들어도 잠긴 토큰 화면에는 오류가 남지 않는다 (WD-1201)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);
    const created = createTrigger({
      id: 13,
      name: '오류 잔존 API 트리거',
      triggerType: 'API',
      config: { allowedIps: ['10.0.0.0/8'], rawToken: 'api-token-err' },
    });
    await mockApi(page, 'POST', '/api/v1/pipelines/1/triggers', created, { capture: true });

    await gotoTriggerTab(page);
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /API.*외부 API/ }).click();
    await page.getByLabel(/^이름/).fill('오류 잔존 API 트리거');
    const ipInput = page.getByPlaceholder('192.168.1.0/24');
    await ipInput.fill('10.0.0.0/8');
    await page.getByRole('button', { name: '추가' }).click();
    // 같은 IP 를 다시 「추가」 → 지역 오류
    await ipInput.fill('10.0.0.0/8');
    await page.getByRole('button', { name: '추가' }).click();
    await expect(page.getByText('이미 추가된 IP입니다')).toBeVisible();
    await page.getByRole('button', { name: '만들기' }).click();

    await expect(page.getByText('이 토큰은 다시 볼 수 없습니다')).toBeVisible();
    await expect(page.getByPlaceholder('192.168.1.0/24')).toBeDisabled();
    await expect(page.getByText('이미 추가된 IP입니다')).toHaveCount(0);
    await expect(page.getByPlaceholder('192.168.1.0/24')).not.toHaveAttribute('aria-invalid', 'true');
  });

  /**
   * 회귀 방지 테스트 (WD-109)
   * IP 제한 없이 API·AI 로 만든 API 트리거는 저장된 config 에 allowedIps 키가 없다.
   * ApiTriggerForm 이 config.allowedIps.length 를 바로 읽어, 편집을 누르는 순간 페이지 전체가 오류 화면이 되던 결함.
   */
  test('API 트리거 편집 — allowedIps 가 없는 트리거도 편집 창이 열리고 IP 를 추가해 저장할 수 있다 (WD-109)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 13,
      name: 'IP 제한 없는 API 트리거',
      triggerType: 'API',
      config: {},
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    const updateCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1/triggers/13', '', { capture: true });

    await gotoTriggerTab(page);
    await expect(page.getByText('IP 제한 없는 API 트리거')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();

    // 오류 화면 대신 편집 창이 열리고 IP 제한 입력이 보인다
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('트리거 편집')).toBeVisible();
    await expect(dialog.getByLabel('IP 제한 (선택)')).toBeVisible();
    expect(errors).toEqual([]);

    // 빈 목록에서 IP 를 추가하면 배지가 보이고 PUT 에 실린다
    await dialog.getByLabel('IP 제한 (선택)').fill('10.0.0.0/24');
    await dialog.getByRole('button', { name: '추가' }).click();
    await expect(dialog.getByText('10.0.0.0/24')).toBeVisible();
    await dialog.getByRole('button', { name: '저장' }).click();

    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: 'IP 제한 없는 API 트리거', config: { allowedIps: ['10.0.0.0/24'] } });
  });

  /**
   * 회귀 방지 테스트 (WD-882)
   * 서버는 공백뿐인 allowedIps 원소를 무시한다(TriggerService.isBlankEntry, WD-868).
   * 편집 창이 그 원소를 그대로 보이면 빈 칩이 생기고, 저장 때 그대로 되돌려 보내던 결함.
   */
  test('API 트리거 편집 — 공백뿐인 allowedIps 는 칩 없이 제한 없음으로 보이고 저장 때 빠진다 (WD-882)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 14,
      name: '공백 IP API 트리거',
      triggerType: 'API',
      config: { allowedIps: [' '] },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    const updateCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1/triggers/14', '', { capture: true });

    await gotoTriggerTab(page);
    await expect(page.getByText('공백 IP API 트리거')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('IP 제한 (선택)')).toBeVisible();
    // IP 칩(× 가 붙은 Badge)이 하나도 없어야 한다 — 트리거 유형 Badge 는 세지 않는다
    await expect(dialog.locator('[data-slot="badge"]', { hasText: '×' })).toHaveCount(0);

    await dialog.getByRole('button', { name: '저장' }).click();
    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({ config: { allowedIps: [] } });
  });

  test('API 트리거 편집 — 공백 원소가 섞인 allowedIps 는 유효한 칩만 보이고 저장 때 빠진다 (WD-882)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 15,
      name: '공백 섞인 IP API 트리거',
      triggerType: 'API',
      config: { allowedIps: ['', '\t', '10.0.0.0/8'] },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    const updateCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1/triggers/15', '', { capture: true });

    await gotoTriggerTab(page);
    await expect(page.getByText('공백 섞인 IP API 트리거')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('10.0.0.0/8')).toBeVisible();
    await expect(dialog.locator('[data-slot="badge"]', { hasText: '×' })).toHaveCount(1);

    await dialog.getByRole('button', { name: '저장' }).click();
    const req = await updateCapture.waitForRequest();
    expect((req.payload as { config: { allowedIps: string[] } }).config.allowedIps).toEqual(['10.0.0.0/8']);
  });

  /**
   * 회귀 방지 테스트 (WD-1193)
   * 편집 창의 IP 칸에 「추가」 없이 입력만 한 값도 PUT config.allowedIps 에 실려야 하고,
   * 형식에 맞지 않는 값은 저장이 막혀 같은 오류 문구가 보여야 하고, 막힌 뒤 값을 고쳐 다시
   * 저장하면 오류가 사라지고 새 값이 PUT 에 실린다(차단 → 수정 → 통과).
   * 예전엔 EditTriggerDialog.validate() 에 API 분기가 없어 잘못된 값도 그대로 PUT 으로 넘어갔고,
   * 입력만 한 값은 config 에 반영되지 않아 저장 후 칸과 목록이 어긋났다.
   */
  test('API 트리거 편집 — 입력만 한 값은 PUT 에 실리고, 형식 오류는 저장을 막는다 (WD-1193)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 16,
      name: 'IP 제한 없는 API 트리거',
      triggerType: 'API',
      config: {},
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });

    // PUT capture — ① 입력만 한 값이 payload 에 실리는지 검증한다
    const updateCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1/triggers/16', '', { capture: true });
    // PUT 호출 횟수 — ② 차단 검증용. 나중에 등록한 라우트가 먼저 잡으므로 fallback 으로 위 capture 로 흘려보낸다
    let puts = 0;
    await page.route('**/api/v1/pipelines/1/triggers/16', async (route) => {
      if (route.request().method() === 'PUT') puts += 1;
      return route.fallback();
    });

    await gotoTriggerTab(page);
    await expect(page.getByText('IP 제한 없는 API 트리거')).toBeVisible();

    // ① 입력만 한 값이 PUT 에 실린다 — allowedIps 없는(빈 config) 트리거를 편집
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('IP 제한 (선택)').fill('10.0.0.0/8'); // 「추가」 누르지 않고 칸에만 입력
    await dialog.getByRole('button', { name: '저장' }).click();

    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: 'IP 제한 없는 API 트리거', config: { allowedIps: ['10.0.0.0/8'] } });
    // 저장에 성공하면 편집 창이 닫힌다
    await expect(dialog).not.toBeVisible();

    // ② 다시 열어 잘못된 형식을 입력하면 오류가 보이고 저장(PUT)이 막힌다
    const putsAfterFirstSave = puts;
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    const dialog2 = page.getByRole('dialog');
    await dialog2.getByLabel('IP 제한 (선택)').fill('999.1.1.1');
    await dialog2.getByRole('button', { name: '저장' }).click();

    // 형식 오류 문구(IP_INPUT_ERROR 와 같은 문자열)가 보이고
    await expect(
      dialog2.getByText('올바른 IPv4 주소 또는 CIDR 표기법을 입력하세요 (예: 192.168.1.1 또는 10.0.0.0/24)'),
    ).toBeVisible();
    // PUT 은 한 건도 추가로 나가지 않았으며 편집 창도 그대로 열려 있어야 한다
    expect(puts).toBe(putsAfterFirstSave);
    await expect(dialog2.getByRole('button', { name: '저장' })).toBeVisible();

    // ③ 막힌 뒤 값을 고쳐 다시 저장하면 오류가 사라지고 새 값이 PUT 에 실린다(차단 → 수정 → 통과) —
    // 차단돼도 pendingIp 가 남아 재시도가 되는지, stale 오류가 입력 즉시 지워지는지(#638)를 함께 고정한다
    await dialog2.getByLabel('IP 제한 (선택)').fill('10.0.0.0/8');
    await expect(
      dialog2.getByText('올바른 IPv4 주소 또는 CIDR 표기법을 입력하세요 (예: 192.168.1.1 또는 10.0.0.0/24)'),
    ).not.toBeVisible(); // 고친 입력만으로 stale 오류가 즉시 사라진다
    await dialog2.getByRole('button', { name: '저장' }).click();

    // 재저장은 PUT 정확히 한 건으로 갈리고 payload 에 고친 값이 실린다
    await expect.poll(() => updateCapture.requests.length).toBe(2);
    expect(updateCapture.requests[1].payload).toMatchObject({ config: { allowedIps: ['10.0.0.0/8'] } });
    expect(puts).toBe(putsAfterFirstSave + 1);
    await expect(dialog2).not.toBeVisible();
  });

  test('DATASET_CHANGE 트리거 추가 — 데이터셋 선택 없이 생성 시 에러가 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /데이터셋 변경/ }).click();

    await page.getByLabel(/^이름/).fill('데이터셋 변경 트리거');

    // 데이터셋 선택 없이 생성 시도
    await page.getByRole('button', { name: '만들기' }).click();

    await expect(page.getByText('감시 대상 데이터셋을 선택하세요')).toBeVisible();
  });

  /**
   * 회귀 방지 테스트 (WD-1229)
   * 감시 대상 데이터셋 칸이 오류일 때 aria-invalid·aria-describedby 로 칸과 문구가 이어져야 한다.
   * 제출 실패 때 첫 오류 칸 포커스(WD-1225)도 이 칸에 닿아야 한다.
   */
  test('DATASET_CHANGE 트리거 추가 — 데이터셋 없이 만들면 감시 대상 칸이 오류로 표시되고 낭독이 연결된다 (WD-1229)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [{ id: 42, name: '화재 이력', tableName: 'fire_history' }],
      page: 0,
      size: 1000,
      totalElements: 1,
      totalPages: 1,
    });

    await gotoTriggerTab(page);
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /데이터셋 변경/ }).click();
    await page.getByLabel(/^이름/).fill('변경 감지 트리거');

    const dialog = page.getByRole('dialog');
    const watch = dialog.getByRole('combobox', { name: '감시 대상 데이터셋', exact: true });

    // (a) 데이터셋 없이 만들기 → 칸 오류 표시 + 오류 문구 연결 + 첫 오류 칸(감시 대상)으로 포커스(WD-1225)
    await page.getByRole('button', { name: '만들기' }).click();
    await expect(watch).toHaveAttribute('aria-invalid', 'true');
    await expect(watch).toBeFocused();
    const describedBy = await watch.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    await expect(page.locator(`[id="${describedBy}"]`)).toHaveText('감시 대상 데이터셋을 선택하세요');

    // (b) 폴링 주기도 잘못(29)이면 두 오류가 함께 보인다
    await dialog.getByLabel(/^폴링 주기/).fill('29');
    await page.getByRole('button', { name: '만들기' }).click();
    await expect(page.getByText('폴링 주기는 30~3600초 사이여야 합니다')).toBeVisible();
    await expect(watch).toHaveAttribute('aria-invalid', 'true');

    // (c) 데이터셋을 고르면 저장 전이라도 데이터셋 칸 오류가 바로 풀리고, 다시 만들기 → 폴링 오류로 대화상자는 남지만 데이터셋 칸 오류는 없다
    await watch.click();
    // WD-1256: 팝업·검색 칸 이름이 칸 라벨을 따른다
    await expect(page.getByRole('dialog', { name: '감시 대상 데이터셋 검색' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: '감시 대상 데이터셋 검색' })).toBeVisible();
    await page.getByRole('option', { name: '화재 이력' }).click();
    await page.keyboard.press('Escape');
    await expect(watch).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('감시 대상 데이터셋을 선택하세요')).toHaveCount(0);
    await page.getByRole('button', { name: '만들기' }).click();
    await expect(page.getByText('폴링 주기는 30~3600초 사이여야 합니다')).toBeVisible();
    await expect(watch).not.toHaveAttribute('aria-invalid', 'true');
    // 오류 문구 연결은 풀리고, 남은 설명은 고른 데이터셋 이름뿐이다(WD-1231 리뷰 후속 — 무엇을 골랐는지 함께 읽힘)
    await expect(watch).toHaveAccessibleDescription('화재 이력');
  });

  /**
   * 회귀 방지 테스트 (WD-1229): 편집 창도 같은 폼을 쓴다 — 감시 데이터셋을 모두 빼고 저장하면 PUT 없이
   * 감시 대상 칸이 오류로 표시되고 오류 문구와 이어진다.
   */
  test('DATASET_CHANGE 트리거 편집 — 감시 데이터셋을 모두 빼고 저장하면 감시 대상 칸이 오류로 표시되고 낭독이 연결된다 (WD-1229)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 31,
      name: '감시 트리거',
      triggerType: 'DATASET_CHANGE',
      config: { datasetIds: [42], pollingIntervalSeconds: 60, debounceSeconds: 0 },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [{ id: 42, name: '화재 이력', tableName: 'fire_history' }],
      page: 0,
      size: 1000,
      totalElements: 1,
      totalPages: 1,
    });
    let putCount = 0;
    await page.route('/api/v1/pipelines/1/triggers/31', (route) => {
      if (route.request().method() === 'PUT') putCount += 1;
      return route.fulfill({ status: 200, body: JSON.stringify(existing) });
    });

    await gotoTriggerTab(page);
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();

    const dialog = page.getByRole('dialog');
    const watch = dialog.getByRole('combobox', { name: '감시 대상 데이터셋', exact: true });
    await expect(dialog.getByRole('list', { name: '선택한 데이터셋' })).toContainText('화재 이력');
    await dialog.getByRole('button', { name: '화재 이력 선택 해제' }).click();
    await page.getByRole('button', { name: '저장' }).click();

    // 저장 실패 → 칸 오류 표시 + 첫 오류 칸(감시 대상)으로 포커스(WD-1225)
    await expect(watch).toHaveAttribute('aria-invalid', 'true');
    await expect(watch).toBeFocused();
    const describedBy = await watch.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    await expect(page.locator(`[id="${describedBy}"]`)).toHaveText('감시 대상 데이터셋을 선택하세요');
    expect(putCount).toBe(0);
  });

  /**
   * 회귀 방지 테스트 (WD-1231): 다중 선택 칩과 「선택 해제」는 콤보박스 트리거 밖 목록에 있어야 한다.
   * 예전엔 role=combobox 버튼 안에 칩·span role=button 이 중첩돼 보조기기가 해제 버튼을 따로 내놓지 못하고
   * 콤보박스 값에 칩 글이 뭉쳐 읽혔다.
   */
  test.describe('감시 데이터셋 칩 (WD-1229 리뷰 후속 WD-1231)', () => {
    /** 감시 대상 편집 창을 연다. 값 순서·목록 순서 모두 화재 이력이 첫 칩이 되게 잡는다. */
    async function openWatchEdit(page: Page, datasetIds: number[], visibleIds: number[]) {
      const existing = createTrigger({
        id: 31,
        name: '감시 트리거',
        triggerType: 'DATASET_CHANGE',
        config: { datasetIds, pollingIntervalSeconds: 60, debounceSeconds: 0 },
      });
      await setupTriggerTabMocks(page, { triggers: [existing] });
      const all = [
        { id: 42, name: '화재 이력', tableName: 'fire_history' },
        { id: 43, name: '출동 기록', tableName: 'dispatch_log' },
      ];
      await mockApi(page, 'GET', '/api/v1/datasets', {
        content: all.filter((d) => visibleIds.includes(d.id)),
        page: 0,
        size: 1000,
        totalElements: visibleIds.length,
        totalPages: 1,
      });
      const updateCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1/triggers/31', {}, { capture: true });
      await gotoTriggerTab(page);
      await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
      await page.getByRole('menuitem', { name: '편집' }).click();
      const dialog = page.getByRole('dialog');
      return { dialog, watch: dialog.getByRole('combobox', { name: '감시 대상 데이터셋', exact: true }), updateCapture };
    }

    test('감시 데이터셋 칩의 선택 해제가 Tab 으로 닿고 콤보박스 이름·글에 칩이 섞이지 않는다 (WD-1231)', async ({
      authenticatedPage: page,
    }) => {
      const { dialog, watch } = await openWatchEdit(page, [42, 43], [42, 43]);

      // 콤보박스는 요약만 — 칩 이름·「선택 해제」가 섞이지 않는다
      await expect(watch).toHaveText('데이터셋 2개 선택됨');
      await expect(watch).not.toContainText('선택 해제');
      // 칩은 이름 붙은 목록 안에 있다
      const list = dialog.getByRole('list', { name: '선택한 데이터셋' });
      await expect(list.getByRole('listitem')).toHaveCount(2);
      // 해제 버튼은 콤보박스의 자손이 아니다
      await expect(watch.getByRole('button')).toHaveCount(0);

      // 콤보박스에서 Tab 한 번이면 첫 칩의 해제 버튼
      await watch.focus();
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: '화재 이력 선택 해제' })).toBeFocused();
    });

    test('선택 목록 이름은 칸 라벨을 담고, 콤보박스 설명이 목록을 가리키며, 개수는 중복 없는 id 로 센다 (WD-1231 리뷰 후속)', async ({
      authenticatedPage: page,
    }) => {
      // 같은 id 가 두 번 들어온 값 — 요약이 「3개」로 부풀지 않아야 한다
      const { dialog, watch } = await openWatchEdit(page, [42, 42, 43], [42, 43]);
      await expect(watch).toHaveText('데이터셋 2개 선택됨');
      // 목록 이름에 칸 라벨이 붙는다 — 한 화면의 다중 칸 둘이 같은 이름으로 읽히지 않게
      const list = dialog.getByRole('list', { name: '선택한 데이터셋 — 감시 대상 데이터셋', exact: true });
      await expect(list).toBeVisible();
      // 보조기기가 실제로 읽는 콤보박스 설명에 고른 데이터셋 이름이 들어간다(중복 id 는 한 번) —
      // 「N개 선택됨」만으로는 무엇을 골랐는지 알 수 없다. 목록 aria-label 이 설명으로 읽히면 안 된다.
      await expect(watch).toHaveAccessibleDescription('화재 이력 출동 기록');
    });

    test('같은 숨김 id 가 두 번 들어와도 요약과 잠금 칩 개수가 같고 설명에 잠금 개수가 들어간다 (WD-1231 리뷰 후속)', async ({
      authenticatedPage: page,
    }) => {
      // 99 는 볼 수 없는 데이터셋(목록에 없음), 두 번 들어옴
      const { dialog, watch } = await openWatchEdit(page, [99, 99, 42], [42, 43]);
      await expect(watch).toHaveText('데이터셋 2개 선택됨');
      // 잠금 칩은 1개 — 개수 접미사 없이 「열람 권한 없음」
      await expect(dialog.getByTestId('dataset-restricted')).toHaveText('열람 권한 없음');
      await expect(watch).toHaveAccessibleDescription('화재 이력 열람 권한 없음');
    });

    test('키보드로 닿은 칩 해제 버튼은 초점 링이 보인다 (WD-1231 리뷰 후속, WCAG 2.4.7)', async ({ authenticatedPage: page }) => {
      const { dialog, watch } = await openWatchEdit(page, [42, 43], [42, 43]);
      const removeBtn = dialog.getByRole('button', { name: '화재 이력 선택 해제' });
      // 초점 전에는 링이 없다 — 아래 비교가 늘 참인 단언이 되지 않게
      expect(await removeBtn.evaluate((el) => getComputedStyle(el).boxShadow)).toBe('none');
      await watch.focus();
      await page.keyboard.press('Tab');
      await expect(removeBtn).toBeFocused();
      // focus-visible 링(box-shadow)이 그려진다
      await expect.poll(() => removeBtn.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none');
    });

    test('키보드로 칩을 지우면 초점이 다음 칩, 마지막이면 콤보박스로 가고 저장 payload 에서 빠진다 (WD-1231)', async ({
      authenticatedPage: page,
    }) => {
      const { dialog, watch, updateCapture } = await openWatchEdit(page, [42, 43], [42, 43]);
      const list = dialog.getByRole('list', { name: '선택한 데이터셋' });

      const first = dialog.getByRole('button', { name: '화재 이력 선택 해제' });
      await first.focus();
      await page.keyboard.press('Enter');
      // 다음 칩(출동 기록)의 해제 버튼으로 초점
      const second = dialog.getByRole('button', { name: '출동 기록 선택 해제' });
      await expect(second).toBeFocused();
      await expect(watch).toHaveText('데이터셋 1개 선택됨');

      await page.keyboard.press('Enter');
      // 마지막 칩이면 콤보박스로 — body 로 떨어지지 않는다
      await expect(watch).toBeFocused();
      await expect(watch).toHaveText('데이터셋 선택');
      await expect(list).toHaveCount(0);

      // 하나를 다시 골라 저장하면 payload 는 그 하나뿐
      await watch.click();
      await page.getByRole('option', { name: /출동 기록/ }).click();
      await page.keyboard.press('Escape');
      await expect(watch).toHaveText('데이터셋 1개 선택됨');
      await dialog.getByRole('button', { name: '저장' }).click();
      const req = await updateCapture.waitForRequest();
      const payload = req.payload as { config: { datasetIds: number[] } };
      expect(payload.config.datasetIds).toEqual([43]);
    });

    test('숨김 감시 대상이 섞여도 보이는 칩을 지우면 숨김 id 는 남는다 (WD-1231)', async ({
      authenticatedPage: page,
    }) => {
      const { dialog, watch, updateCapture } = await openWatchEdit(page, [42, 77], [42]);
      const list = dialog.getByRole('list', { name: '선택한 데이터셋' });

      // 요약은 숨김을 포함한 전체 수, 잠금 칩은 목록 안에 있고 해제 버튼이 없다
      await expect(watch).toHaveText('데이터셋 2개 선택됨');
      const lockChip = list.getByTestId('dataset-restricted');
      await expect(lockChip).toHaveText('열람 권한 없음');
      await expect(lockChip.getByRole('button')).toHaveCount(0);

      await dialog.getByRole('button', { name: '화재 이력 선택 해제' }).click();
      // 보이는 칩이 없어도 잠금 칩이 남아 초점은 콤보박스로
      await expect(watch).toBeFocused();
      await expect(lockChip).toBeVisible();
      await dialog.getByRole('button', { name: '저장' }).click();
      const req = await updateCapture.waitForRequest();
      const payload = req.payload as { config: { datasetIds: number[] } };
      expect(payload.config.datasetIds).toEqual([77]);
    });
  });

  test('스케줄 트리거 — 유효하지 않은 cron 표현식 입력 시 에러가 표시되고 생성이 차단된다', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    let apiCalled = false;
    await page.route('/api/v1/pipelines/1/triggers', (route) => {
      if (route.request().method() === 'POST') {
        apiCalled = true;
        return route.fulfill({ status: 201, body: JSON.stringify(createTrigger({ id: 99 })) });
      }
      return route.continue();
    });

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /스케줄.*Cron/ }).click();

    await page.getByLabel(/^이름/).fill('잘못된 크론 테스트');

    // 유효하지 않은 cron 직접 입력
    const cronInput = page.locator('input[placeholder*="* * *"]').first();
    await cronInput.fill('invalid-cron');

    await page.getByRole('button', { name: '만들기' }).click();

    // 에러 메시지 표시, API 미호출
    await expect(page.getByText('유효하지 않은 Cron 표현식입니다')).toBeVisible();
    expect(apiCalled).toBe(false);
  });

  /**
   * 회귀 방지 테스트 (#638)
   * 잘못된 cron으로 1차 제출 실패 후 값을 올바르게 고치면, 부모(AddTriggerDialog)가
   * 제출 시점에만 계산해 stale하게 남아있던 validationErrors.cron이 즉시 지워져야 한다.
   * 이전에는 CronExpressionInput의 displayError가 stale한 부모 error를 우선해
   * 유효한 값인데도 오류 문구가 정상 설명·다음 실행 예정 목록과 함께 계속 표시됐다.
   */
  test('스케줄 트리거 — 잘못된 cron 제출 실패 후 값을 고치면 오류 문구가 즉시 사라진다 (refs #638)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    let apiCalled = false;
    await page.route('/api/v1/pipelines/1/triggers', (route) => {
      if (route.request().method() === 'POST') {
        apiCalled = true;
        return route.fulfill({ status: 201, body: JSON.stringify(createTrigger({ id: 99 })) });
      }
      return route.continue();
    });

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /스케줄.*Cron/ }).click();

    await page.getByLabel(/^이름/).fill('cron stale 테스트');

    const cronInput = page.locator('input[placeholder*="* * *"]').first();

    // 1차: 잘못된 cron으로 제출 → 오류 표시 확인
    await cronInput.fill('invalid cron here');
    await page.getByRole('button', { name: '만들기' }).click();
    await expect(page.getByText('유효하지 않은 Cron 표현식입니다')).toBeVisible();
    expect(apiCalled).toBe(false);

    // 값을 유효한 cron으로 고침 — 재제출 없이도 stale 오류 문구가 사라져야 함
    await cronInput.fill('0 9 * * *');
    await expect(page.getByText('유효하지 않은 Cron 표현식입니다')).not.toBeVisible();
    // 정상 해석 문구가 표시됨
    await expect(page.getByText('시간 09:00')).toBeVisible();

    // 재제출 시 정상적으로 생성됨
    await page.getByRole('button', { name: '만들기' }).click();
    await expect.poll(() => apiCalled).toBe(true);
  });

  test('API 트리거 — 잘못된 IP 형식 입력 시 추가 차단 + 에러 메시지가 표시된다', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    let apiCalled = false;
    await page.route('/api/v1/pipelines/1/triggers', (route) => {
      if (route.request().method() === 'POST') {
        apiCalled = true;
        return route.fulfill({ status: 201, body: JSON.stringify(createTrigger({ id: 99 })) });
      }
      return route.continue();
    });

    await gotoTriggerTab(page);

    // API 트리거 유형 선택
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /API.*외부 API/ }).click();

    // 잘못된 IP 형식 입력 → 추가 버튼 클릭
    await page.getByPlaceholder('192.168.1.0/24').fill('invalid-ip');
    await page.getByRole('button', { name: '추가' }).click();

    // 에러 메시지가 표시되어야 하며 목록에 추가되지 않음
    await expect(page.getByText(/올바른 IPv4 주소 또는 CIDR/)).toBeVisible();
    await expect(page.getByText('invalid-ip')).not.toBeVisible();

    // 잘못된 옥텟값 (999.999.999.999) 입력
    await page.getByPlaceholder('192.168.1.0/24').fill('999.999.999.999');
    await page.getByRole('button', { name: '추가' }).click();
    await expect(page.getByText(/올바른 IPv4 주소 또는 CIDR/)).toBeVisible();
    await expect(page.getByText('999.999.999.999')).not.toBeVisible();

    // 유효한 CIDR 입력은 정상 추가됨
    await page.getByPlaceholder('192.168.1.0/24').fill('10.0.0.0/24');
    await page.getByRole('button', { name: '추가' }).click();
    await expect(page.getByText('10.0.0.0/24')).toBeVisible();
    // 에러 메시지 사라짐
    await expect(page.getByText(/올바른 IPv4 주소 또는 CIDR/)).not.toBeVisible();

    // API는 아직 호출되지 않아야 함 (트리거 생성 버튼 미클릭)
    expect(apiCalled).toBe(false);
  });

  test('API 트리거 — 잘못된 CIDR 프리픽스 입력 시 추가 차단된다', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /API.*외부 API/ }).click();

    // 프리픽스가 범위 초과 (0~32만 허용)
    await page.getByPlaceholder('192.168.1.0/24').fill('192.168.1.0/33');
    await page.getByRole('button', { name: '추가' }).click();
    await expect(page.getByText(/올바른 IPv4 주소 또는 CIDR/)).toBeVisible();
    await expect(page.getByText('192.168.1.0/33')).not.toBeVisible();
  });

  /**
   * 회귀 방지 테스트 (WD-1193)
   * IP 칸에 입력만 하고 「추가」를 누르지 않은 채 만들기를 누르면, 입력값이 제출에서 빠져
   * allowedIps: [] 로 저장되던 결함. 생성 뒤에는 칸이 비고 칩이 남아야 한다.
   */
  test('API 트리거 추가 — 입력만 하고 만들면 입력값이 allowedIps 에 실려 저장된다 (WD-1193)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    // 트리거 생성 API — payload 캡처 (응답 config 는 빈 목록이어도 클라이언트가 보낸 값을 검증한다)
    const created = createTrigger({
      id: 11,
      name: 'IP미반영',
      triggerType: 'API',
      config: { allowedIps: [] },
    });
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines/1/triggers',
      created,
      { capture: true },
    );

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /API.*외부 API/ }).click();
    await page.getByLabel(/^이름/).fill('IP미반영');
    // 「추가」 누르지 않고 칸에만 입력 — 제출 시 반영되어야 한다 (WD-1193)
    await page.getByLabel('IP 제한 (선택)').fill('10.0.0.0/8');
    await page.getByRole('button', { name: '만들기' }).click();

    // POST payload 검증 — 입력만 한 값이 allowedIps 에 실려야 한다
    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({ config: { allowedIps: ['10.0.0.0/8'] } });

    // 생성 뒤 칸이 비고 칩이 남는다
    await expect(page.getByRole('dialog').getByText('10.0.0.0/8')).toBeVisible();
    await expect(page.getByLabel('IP 제한 (선택)')).toHaveValue('');
  });

  /**
   * 회귀 방지 테스트 (WD-1193)
   * 칸에만 있는 IP 가 형식에 맞지 않으면 만들기가 막히고 같은 오류 문구가 보여야 한다.
   * 예전엔 validate() 에 API 분기가 없어 잘못된 값도 그대로 POST 로 넘어갔다.
   */
  test('API 트리거 추가 — 잘못된 형식은 만들기가 차단되고 오류가 보인다 (WD-1193)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    // POST 호출 횟수 카운트 — 검증이 새면 POST 가 한 번이라도 나가면 0건 단언이 깨진다
    let posts = 0;
    await page.route('**/api/v1/pipelines/1/triggers', async (route) => {
      if (route.request().method() === 'POST') {
        posts += 1;
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify(createTrigger({ id: 99 })),
        });
      }
      // GET 등 나머지는 먼저 등록된 모킹(mockApi)으로 흘려보낸다
      return route.fallback();
    });

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /API.*외부 API/ }).click();
    await page.getByLabel(/^이름/).fill('잘못된IP');
    await page.getByLabel('IP 제한 (선택)').fill('999.1.1.1');
    await page.getByRole('button', { name: '만들기' }).click();

    // 형식 오류 문구(IP_INPUT_ERROR 와 같은 문자열)가 보이고
    await expect(
      page.getByText('올바른 IPv4 주소 또는 CIDR 표기법을 입력하세요 (예: 192.168.1.1 또는 10.0.0.0/24)'),
    ).toBeVisible();
    // POST 가 한 번도 나가지 않았고
    expect(posts).toBe(0);
    // 다이얼로그는 그대로 열려 있어야 한다
    await expect(page.getByRole('dialog').getByRole('heading', { name: '새 트리거' })).toBeVisible();
  });

  /**
   * 회귀 방지 테스트 (#196)
   * DATASET_CHANGE 트리거 생성 시 폴링 주기가 30초 미만이면 유효성 에러가 표시되고 API 호출이 차단되어야 한다.
   */
  test('DATASET_CHANGE 트리거 추가 — 폴링 주기 29초 입력 시 유효성 에러가 표시되고 API 호출이 차단된다 (refs #196)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    let apiCalled = false;
    await page.route('/api/v1/pipelines/1/triggers', (route) => {
      if (route.request().method() === 'POST') {
        apiCalled = true;
        return route.fulfill({ status: 201, body: JSON.stringify(createTrigger({ id: 99 })) });
      }
      return route.continue();
    });

    // 데이터셋 목록 모킹 (콤보박스가 데이터셋을 로드할 수 있도록)
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [{ id: 1, name: '센서 데이터', tableName: 'sensor_data' }],
      page: 0,
      size: 1000,
      totalElements: 1,
      totalPages: 1,
    });

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /데이터셋 변경/ }).click();

    await page.getByLabel(/^이름/).fill('변경 감지 트리거');

    // 폴링 주기를 30초 미만(29초)으로 설정
    const pollingInput = page.getByLabel(/^폴링 주기/);
    await pollingInput.fill('29');

    await page.getByRole('button', { name: '만들기' }).click();

    // 폴링 주기 유효성 에러가 표시되어야 함
    await expect(page.getByText('폴링 주기는 30~3600초 사이여야 합니다')).toBeVisible();
    // API가 호출되지 않아야 함 (클라이언트 측 차단 확인)
    expect(apiCalled).toBe(false);
  });

  /**
   * 회귀 방지 테스트 (#196)
   * DATASET_CHANGE 트리거 생성 시 폴링 주기가 3600초를 초과하면 유효성 에러가 표시되어야 한다.
   */
  test('DATASET_CHANGE 트리거 추가 — 폴링 주기 3601초 입력 시 유효성 에러가 표시된다 (refs #196)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);

    let apiCalled = false;
    await page.route('/api/v1/pipelines/1/triggers', (route) => {
      if (route.request().method() === 'POST') {
        apiCalled = true;
        return route.fulfill({ status: 201, body: JSON.stringify(createTrigger({ id: 99 })) });
      }
      return route.continue();
    });

    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /데이터셋 변경/ }).click();

    await page.getByLabel(/^이름/).fill('변경 감지 트리거');

    // 폴링 주기를 3600초 초과(3601초)로 설정
    const pollingInput = page.getByLabel(/^폴링 주기/);
    await pollingInput.fill('3601');

    await page.getByRole('button', { name: '만들기' }).click();

    // 유효성 에러가 표시되어야 함
    await expect(page.getByText('폴링 주기는 30~3600초 사이여야 합니다')).toBeVisible();
    expect(apiCalled).toBe(false);
  });

  /**
   * 회귀 방지 테스트 (#196)
   * DATASET_CHANGE 트리거 생성 시 폴링 주기가 유효한 범위(30~3600초)이면 정상 생성된다.
   */
  test('DATASET_CHANGE 트리거 추가 — 폴링 주기 30초·데이터셋 선택 시 정상 생성되고 payload 가 전송된다 (refs #196)', async ({
    authenticatedPage: page,
  }) => {
    // 데이터셋이 있는 경우로 별도 모킹 (setupTriggerTabMocks는 빈 목록으로 설정)
    const pipelineId = 1;
    await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}`, createPipelineDetail({ id: pipelineId }));
    await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}/executions`, createPageResponse([]));
    await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}/trigger-events`, []);
    await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}/triggers`, []);
    // 데이터셋 목록에 항목 포함 (DatasetCombobox가 선택할 수 있도록)
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [{ id: 42, name: '화재 이력', tableName: 'fire_history' }],
      page: 0,
      size: 1000,
      totalElements: 1,
      totalPages: 1,
    });

    const created = createTrigger({
      id: 20,
      name: '화재 이력 변경 감지',
      triggerType: 'DATASET_CHANGE',
      config: { datasetIds: [42], pollingIntervalSeconds: 30, debounceSeconds: 0 },
    });
    const createCapture = await mockApi(
      page,
      'POST',
      '/api/v1/pipelines/1/triggers',
      created,
      { capture: true },
    );

    await page.goto('/pipelines/1');
    await page.getByRole('tab', { name: '트리거' }).click();
    await expect(page.getByRole('button', { name: /새 트리거/ })).toBeVisible();

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /데이터셋 변경/ }).click();

    await page.getByLabel(/^이름/).fill('화재 이력 변경 감지');

    // DatasetCombobox에서 데이터셋 선택 (콤보박스 버튼 클릭 → 항목 선택)
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '화재 이력' }).click();

    // 폴링 주기를 30초(최솟값)로 설정
    const pollingInput = page.getByLabel(/^폴링 주기/);
    await pollingInput.fill('30');

    await page.getByRole('button', { name: '만들기' }).click();

    // POST payload 검증: pollingIntervalSeconds가 30으로 전송되어야 함
    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({
      name: '화재 이력 변경 감지',
      triggerType: 'DATASET_CHANGE',
      config: expect.objectContaining({
        pollingIntervalSeconds: 30,
      }),
    });
  });

  /**
   * 회귀 테스트 (WD-906): type="number" 칸은 `1e` 같은 덜 된 숫자를 ""로 보고해
   * `Number(v) || 60` 이 칸을 말없이 기본값으로 바꿨다. 공용 정수 칸은 원문을 두고 오류를 보인다.
   */
  test('데이터셋 변경 트리거 — 폴링 주기·디바운스에 덜 된 숫자를 치면 기본값으로 바뀌지 않고 칸 오류가 보인다 (WD-906)', async ({
    authenticatedPage: page,
  }) => {
    const pipelineId = 1;
    await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}`, createPipelineDetail({ id: pipelineId }));
    await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}/executions`, createPageResponse([]));
    await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}/trigger-events`, []);
    await mockApi(page, 'GET', `/api/v1/pipelines/${pipelineId}/triggers`, []);
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [{ id: 42, name: '화재 이력', tableName: 'fire_history' }],
      page: 0,
      size: 1000,
      totalElements: 1,
      totalPages: 1,
    });
    const created = createTrigger({
      id: 21,
      name: '덜 된 숫자 트리거',
      triggerType: 'DATASET_CHANGE',
      config: { datasetIds: [42], pollingIntervalSeconds: 120, debounceSeconds: 5 },
    });
    const createCapture = await mockApi(page, 'POST', '/api/v1/pipelines/1/triggers', created, {
      capture: true,
    });

    await page.goto('/pipelines/1');
    await page.getByRole('tab', { name: '트리거' }).click();
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /데이터셋 변경/ }).click();
    await page.getByLabel(/^이름/).fill('덜 된 숫자 트리거');
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '화재 이력' }).click();

    const pollingInput = page.getByLabel(/^폴링 주기/);
    const debounceInput = page.getByLabel(/^디바운스 시간/);

    // 폴링 주기를 비우고 `1e` — 60 으로 튀지 않고 원문이 남으며 칸 오류가 보인다
    await pollingInput.fill('');
    await pollingInput.pressSequentially('1e');
    await expect(pollingInput).toHaveValue('1e');
    await expect(pollingInput).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('정수를 입력하세요')).toHaveCount(1);

    // 디바운스도 `-` 면 같은 오류
    await debounceInput.fill('');
    await debounceInput.pressSequentially('-');
    await expect(debounceInput).toHaveValue('-');
    await expect(debounceInput).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('정수를 입력하세요')).toHaveCount(2);

    // 고쳐 쓰면 오류가 사라지고 요청 본문에 그 값이 실린다
    await pollingInput.fill('120');
    await debounceInput.fill('5');
    await expect(page.getByText('정수를 입력하세요')).toHaveCount(0);

    // 오류가 보이는 채로는 저장이 막힌다 — 마지막 올바른 값(120)이 말없이 저장되지 않는다 (WD-906 후속)
    // 커서 이동 키 대신 fill — macOS 의 End 는 스크롤 여지가 있으면 커서를 옮기지 않아 `e120` 이 된다(WD-910)
    await pollingInput.fill('120e');
    await expect(pollingInput).toHaveValue('120e');
    await expect(page.getByText('정수를 입력하세요')).toHaveCount(1);
    await page.getByRole('button', { name: '만들기' }).click();
    // 요청이 가지 않고, 창이 닫히지 않으며, 오류가 보이는 칸으로 초점이 간다
    // 창은 이름으로 찾는다 — 닫히는 중인 데이터셋 팝오버도 role=dialog 라 이름 없이는 둘이 잡힌다(WD-911)
    await expect(page.getByRole('dialog', { name: '새 트리거 - 데이터셋 변경' })).toBeVisible();
    await expect(pollingInput).toBeFocused();
    expect(createCapture.requests).toHaveLength(0);

    // 칸을 고치면 저장이 풀려 고친 값이 실린다
    await pollingInput.fill('120');
    await expect(page.getByText('정수를 입력하세요')).toHaveCount(0);
    await page.getByRole('button', { name: '만들기' }).click();

    const req = await createCapture.waitForRequest();
    expect(req.payload).toMatchObject({
      config: expect.objectContaining({ pollingIntervalSeconds: 120, debounceSeconds: 5 }),
    });
  });

  /**
   * 회귀 테스트 (#676): 백엔드가 SCHEDULE 트리거의 nextFireTime을 쓰는 경로가 없어
   * "다음 실행" 줄이 한 번도 표시된 적이 없었다. GET /triggers 응답에 nextFireTime이
   * 채워지면 트리거 카드에 "다음 실행" 문구가 나타나고, 없으면 나타나지 않아야 한다.
   */
  test('스케줄 트리거 — nextFireTime이 있으면 "다음 실행" 문구가 표시된다 (refs #676)', async ({
    authenticatedPage: page,
  }) => {
    const withNextFire = createTrigger({
      id: 20,
      name: '다음 실행 표시 트리거',
      triggerType: 'SCHEDULE',
      nextFireTime: '2026-09-13T09:00:00Z',
    });
    const withoutNextFire = createTrigger({
      id: 21,
      name: '다음 실행 미등록 트리거',
      triggerType: 'SCHEDULE',
      nextFireTime: null,
    });

    await setupTriggerTabMocks(page, { triggers: [withNextFire, withoutNextFire] });
    await gotoTriggerTab(page);

    const withCard = page.getByText('다음 실행 표시 트리거').locator('..').locator('..');
    await expect(withCard.getByText(/다음 실행:/)).toBeVisible();

    const withoutCard = page.getByText('다음 실행 미등록 트리거').locator('..').locator('..');
    await expect(withoutCard.getByText(/다음 실행:/)).toHaveCount(0);
  });

  /**
   * 회귀 테스트 (WD-114): 비활성 트리거는 실행되지 않으므로 「다음 실행」을 보이지 않아야 한다. 서버가 옛 응답처럼 nextFireTime 을
   * 실어 보내도(배포 순서·옛 캐시) 화면이 「비활성」 배지와 다음 실행 시각을 함께 보여 주지 않는지 확인한다.
   */
  test('스케줄 트리거 — 비활성 트리거에는 "다음 실행"이 표시되지 않는다 (WD-114)', async ({
    authenticatedPage: page,
  }) => {
    const enabled = createTrigger({
      id: 22,
      name: '켜진 스케줄',
      triggerType: 'SCHEDULE',
      isEnabled: true,
      nextFireTime: '2026-09-13T09:00:00Z',
    });
    const disabled = createTrigger({
      id: 23,
      name: '꺼진 스케줄',
      triggerType: 'SCHEDULE',
      isEnabled: false,
      nextFireTime: '2026-09-13T09:00:00Z',
    });

    await setupTriggerTabMocks(page, { triggers: [enabled, disabled] });
    await gotoTriggerTab(page);

    const enabledCard = page.locator('[data-slot="card"]').filter({ hasText: '켜진 스케줄' });
    await expect(enabledCard.getByText('활성', { exact: true })).toBeVisible();
    await expect(enabledCard.getByText(/다음 실행:/)).toBeVisible();

    const disabledCard = page.locator('[data-slot="card"]').filter({ hasText: '꺼진 스케줄' });
    await expect(disabledCard.getByText('비활성', { exact: true })).toBeVisible();
    await expect(disabledCard.getByText(/다음 실행:/)).toHaveCount(0);
  });
  /**
   * 보안 등급(Task 3 D1, 디자인 검토 3절): 볼 수 없는 감시 대상은 이름 대신 잠금 칩("열람 권한 없음", X 없음)으로 보이고,
   * 주기만 바꿔 저장해도 PUT config.datasetIds 에 그대로 남는다(서버는 새로 추가된 id 만 판정).
   */
  test('DATASET_CHANGE 트리거 편집 — 볼 수 없는 감시 대상은 잠금 칩, 주기만 바꿔 저장해도 id 유지', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 21,
      name: '숨김 감시 트리거',
      triggerType: 'DATASET_CHANGE',
      config: { datasetIds: [42, 77], pollingIntervalSeconds: 60, debounceSeconds: 0 },
    });
    await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1 }));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
    await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', [existing]);
    // 볼 수 있는 목록에는 42 만 — 77 은 숨김
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [{ id: 42, name: '화재 이력', tableName: 'fire_history' }],
      page: 0,
      size: 1000,
      totalElements: 1,
      totalPages: 1,
    });
    const updateCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1/triggers/21', {}, { capture: true });

    await gotoTriggerTab(page);
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();

    // 칩·잠금 칩은 콤보박스가 아니라 그 아래 선택 목록에 있다 (WD-1231)
    const chipList = page.getByRole('dialog').getByRole('list', { name: '선택한 데이터셋' });
    await expect(chipList).toContainText('화재 이력');
    const lockChip = chipList.getByTestId('dataset-restricted');
    await expect(lockChip).toHaveText('열람 권한 없음');
    await expect(lockChip.getByRole('button')).toHaveCount(0);

    await page.getByRole('dialog').getByLabel('폴링 주기 (초)').fill('120');
    await page.getByRole('button', { name: '저장' }).click();

    const req = await updateCapture.waitForRequest();
    const payload = req.payload as { config: { datasetIds: number[]; pollingIntervalSeconds: number } };
    expect(payload.config.pollingIntervalSeconds).toBe(120);
    expect(payload.config.datasetIds).toEqual([42, 77]);
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
  });

  /**
   * 회귀 테스트 (WD-221): 감시 데이터셋이 모두 삭제되면 서버가 감시 목록을 비우고 트리거를 끈 뒤 watchedDatasetsMissing 을 내려 준다.
   * 예전엔 이유 없는 「비활성」만 보였고 「활성화」도 눌렸다. 목록에 꺼진 이유가 보이고 「활성화」가 막히는지, 끄기는 막지 않는지 본다.
   */
  test('DATASET_CHANGE 트리거 — 감시 데이터셋이 모두 삭제되어 꺼진 이유가 보이고 활성화가 막힌다 (WD-221)', async ({
    authenticatedPage: page,
  }) => {
    const orphan = createTrigger({
      id: 31,
      name: '감시 대상 없는 트리거',
      triggerType: 'DATASET_CHANGE',
      isEnabled: false,
      config: { datasetIds: [], pollingIntervalSeconds: 60, debounceSeconds: 0 },
      watchedDatasetsMissing: true,
    });
    const healthy = createTrigger({
      id: 32,
      name: '정상 감시 트리거',
      triggerType: 'DATASET_CHANGE',
      isEnabled: false,
      config: { datasetIds: [42], pollingIntervalSeconds: 60, debounceSeconds: 0 },
      watchedDatasetsMissing: false,
    });
    await setupTriggerTabMocks(page, { triggers: [orphan, healthy] });

    await gotoTriggerTab(page);
    const reason = '감시하던 데이터셋이 모두 삭제되어 꺼졌습니다. 편집에서 감시할 데이터셋을 고르세요.';
    const orphanCard = page.locator('[data-slot="card"]').filter({ hasText: '감시 대상 없는 트리거' });
    const healthyCard = page.locator('[data-slot="card"]').filter({ hasText: '정상 감시 트리거' });
    await expect(orphanCard.getByText(reason)).toBeVisible();
    // 대조: 감시 대상이 남은 꺼진 트리거에는 이유 문구가 없고 「활성화」가 가능하다
    await expect(healthyCard.getByText(reason)).toHaveCount(0);

    await orphanCard.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).click();
    await expect(page.getByRole('menuitem', { name: '활성화' })).toBeDisabled();
    await page.keyboard.press('Escape');

    await healthyCard.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).click();
    await expect(page.getByRole('menuitem', { name: '활성화' })).toBeEnabled();
  });

  /**
   * 회귀 테스트 (WD-152): 트리거 이벤트 로그가 건너뜀·오류 이벤트의 사유(detail.reason)를 배지 아래에 보여 준다. 예전엔 「건너뜀」 배지만
   * 보여 왜 실행되지 않았는지 알 수 없었다. 예외 원문(detail.error)은 보이지 않아야 하고, 사유가 없는 발화 이벤트에는 사유 문구가 없다.
   */
  test('트리거 이벤트 로그 — 건너뜀·오류 이벤트의 사유를 배지 아래에 보여 준다 (WD-152)', async ({
    authenticatedPage: page,
  }) => {
    const base = { triggerId: 30, triggerName: 'API 호출', createdAt: '2026-10-22T09:00:00' };
    const events: TriggerEventResponse[] = [
      {
        ...base,
        id: 1,
        eventType: 'SKIPPED',
        executionId: null,
        detail: { reason: '파이프라인이 비활성 상태라 실행하지 않았습니다', sourceIp: '10.0.0.1' },
      },
      {
        ...base,
        id: 2,
        eventType: 'ERROR',
        executionId: null,
        detail: { reason: '파이프라인 실행을 시작하지 못했습니다', error: 'ERROR: relation "x" does not exist' },
      },
      { ...base, id: 3, eventType: 'FIRED', executionId: 77, detail: { sourceIp: '10.0.0.1' } },
    ];

    await setupTriggerTabMocks(page, { events });
    await gotoTriggerTab(page);

    const rows = page.getByRole('row');
    const skippedRow = rows.filter({ hasText: '건너뜀' });
    await expect(skippedRow.getByText('파이프라인이 비활성 상태라 실행하지 않았습니다')).toBeVisible();

    const errorRow = rows.filter({ hasText: '오류' });
    await expect(errorRow.getByText('파이프라인 실행을 시작하지 못했습니다')).toBeVisible();
    // 예외 원문은 내부 구조를 드러낼 수 있어 화면에 보이지 않는다
    await expect(page.getByText('relation "x" does not exist')).toHaveCount(0);

    // 사유가 없는 발화 이벤트는 실행 링크만 있고 사유 문구가 없다
    const firedRow = rows.filter({ hasText: '발화' });
    await expect(firedRow.getByRole('link', { name: '#77' })).toBeVisible();
    await expect(firedRow.locator('p')).toHaveCount(0);
  });

  test('삭제된 파이프라인 — 트리거 목록이 404 면 「트리거가 없습니다」 대신 파이프라인 없음 안내를 보인다 (WD-244)', async ({
    authenticatedPage: page,
  }) => {
    const notFound = {
      status: 404,
      error: 'Not Found',
      message: '파이프라인을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.',
    };
    await setupTriggerTabMocks(page);
    // 나중에 등록한 route 가 먼저 매칭된다 — 상세는 열린 채(캐시) 트리거·이벤트 조회만 404. 재시도(1회)에도 계속 404 다.
    await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', notFound, { status: 404 });
    await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', notFound, { status: 404 });

    await page.goto('/pipelines/1');
    await page.getByRole('tab', { name: '트리거' }).click();

    await expect(page.getByRole('alert').filter({ hasText: notFound.message })).toBeVisible();
    await expect(page.getByText('트리거가 없습니다.')).toHaveCount(0);
    // 없는 파이프라인에 트리거를 추가할 수 없으므로 추가 버튼과 이벤트 목록을 숨긴다
    await expect(page.getByRole('button', { name: /새 트리거/ })).toHaveCount(0);
    await expect(page.getByText('최근 트리거 이벤트')).toHaveCount(0);
  });

  test('트리거 이벤트 조회 실패 — 「이벤트가 없습니다」 대신 서버 문구를 보인다 (WD-244)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/pipelines/1/trigger-events',
      { status: 400, error: 'Bad Request', message: 'limit 은 1~200 사이여야 합니다.' },
      { status: 400 },
    );
    await gotoTriggerTab(page);

    await expect(page.getByRole('alert').filter({ hasText: 'limit 은 1~200 사이여야 합니다.' })).toBeVisible();
    await expect(page.getByText('트리거 이벤트가 없습니다.')).toHaveCount(0);
  });

  /**
   * 회귀 테스트 (WD-406): 모바일 폭(375px)에서 트리거 카드가 화면 밖으로 넘쳐 오른쪽 ⋯ 메뉴가 잘리면 편집·삭제를 할 수 없다.
   * 긴 이름·cron 설명이 있어도 ⋯ 버튼이 화면 안에 있고 눌러서 메뉴를 열 수 있는지 확인한다.
   */
  test('모바일 폭 — 긴 이름 트리거도 ⋯ 메뉴가 화면 안에 보이고 열린다 (WD-406)', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    const longName = '매일 아침 운영 데이터 적재 후 집계 파이프라인을 다시 돌리는 아주 긴 이름의 스케줄 트리거';
    await setupTriggerTabMocks(page, {
      triggers: [createTrigger({ id: 30, name: longName, triggerType: 'SCHEDULE', nextFireTime: '2026-09-13T09:00:00Z' })],
    });
    await gotoTriggerTab(page);

    const menuButton = page.getByRole('button', { name: `트리거 "${longName}" 작업` });
    await expect(menuButton).toBeInViewport({ ratio: 1 });
    const box = await menuButton.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);

    await menuButton.click();
    await expect(page.getByRole('menuitem', { name: '편집' })).toBeVisible();
  });

  /**
   * WD-407: ⋯ 메뉴의 「편집」·「삭제」로 연 창을 키보드(Esc)로 닫으면 포커스가 ⋯ 버튼으로 돌아온다.
   * 예전에는 메뉴 항목이 닫히며 사라져 Radix 가 돌려줄 요소를 잃고 포커스가 body 로 떨어졌다.
   */
  test('⋯ 메뉴로 연 편집·삭제 창을 Esc 로 닫으면 포커스가 ⋯ 버튼으로 돌아온다 (WD-407)', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page, {
      triggers: [
        createTrigger({ id: 21, name: '아침 실행', triggerType: 'SCHEDULE', config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' } }),
      ],
    });
    await gotoTriggerTab(page);

    const menuButton = page.getByRole('button', { name: '트리거 "아침 실행" 작업' });
    // 편집은 dialog, 삭제 확인은 alertdialog 역할이다.
    const anyDialog = page.getByRole('dialog').or(page.getByRole('alertdialog'));
    for (const item of ['편집', '삭제']) {
      await menuButton.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('menuitem', { name: item }).press('Enter');
      await expect(anyDialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(anyDialog).toBeHidden();
      await expect(menuButton).toBeFocused();
    }
  });
});

/**
 * 회귀 가드(WD-385): 트리거 시간대를 내 시간대와 다르게 두면, 같은 다음 실행이 목록(내 시간대 오후 2:30)과 편집 창 미리보기
 * (트리거 시간대 오전 1:30)에서 시간대 표기 없이 달라 보였다. 이제 각 시각 뒤에 그 기준 시간대 이름을 붙인다.
 */
test.describe('파이프라인 트리거 — 다음 실행 시간대 표기 (WD-385)', () => {
  test.use({ timezoneId: 'Asia/Seoul' });

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  test('목록은 내 시간대(KST), 편집 창 미리보기는 트리거 시간대(EDT)를 붙여 보인다', async ({ authenticatedPage: page }) => {
    // 미리보기는 지금 시각 기준으로 계산하므로 시각을 고정한다 — UTC 2026-10-28 12:00(뉴욕 서머타임 기간)
    await page.clock.setFixedTime(Date.UTC(2026, 9, 28, 12));
    const trigger = createTrigger({
      id: 7,
      name: '뉴욕새벽',
      description: '',
      triggerType: 'SCHEDULE',
      config: { cron: '0 30 1 * * *', timezone: 'America/New_York', concurrencyPolicy: 'SKIP' },
      nextFireTime: '2026-10-29T05:30:00Z', // 뉴욕 01:30 EDT = 서울 14:30 KST
    });
    await setupTriggerTabMocks(page, { triggers: [trigger] });
    // 편집 창 미리보기는 서버 계산 값을 보인다(WD-391) — 뉴욕 01:30 EDT 부터 5일치
    await mockCronPreview(page, TRIGGER_CRON_PREVIEW_PATH, [
      '2026-10-29T05:30:00Z',
      '2026-10-30T05:30:00Z',
      '2026-10-31T05:30:00Z',
      '2026-11-01T05:30:00Z',
      '2026-11-02T06:30:00Z',
    ]);
    await gotoTriggerTab(page);

    await expect(page.getByText('다음 실행: 2026. 10. 29. 오후 2:30:00 (KST)')).toBeVisible();

    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('1. 2026. 10. 29. 오전 1:30:00 (EDT)')).toBeVisible();
  });
});

/**
 * WD-404: 웹훅 편집 창이 「X-Hub-Signature 헤더로 HMAC-SHA256」으로만 안내해 접두어·서명 대상을 알 수 없었다.
 * 헤더 이름 둘, 값 형식(sha256= + hex, 접두어 생략 가능), GitHub 동작을 안내해야 한다.
 */
test.describe('WD-404 웹훅 서명 안내', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  test('웹훅 트리거 추가 창이 서명 헤더·값 형식·GitHub 동작을 안내한다', async ({ authenticatedPage: page }) => {
    await setupTriggerTabMocks(page);
    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /웹훅.*HTTP POST/ }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('X-Hub-Signature-256', { exact: true })).toBeVisible();
    await expect(dialog.getByText('X-Hub-Signature', { exact: true })).toBeVisible();
    await expect(dialog.getByText(/요청 본문 원문을 시크릿으로 HMAC-SHA256 한 16진수/)).toBeVisible();
    await expect(dialog.getByText(/sha256=5d41402abc4b2a76/)).toBeVisible();
    await expect(dialog.getByText('GitHub 웹훅은 시크릿만 같게 넣으면 그대로 동작합니다.')).toBeVisible();
  });
});

/**
 * WD-391: 편집 창 「다음 5회」가 화면(cron-parser) 계산이라 서머타임 전환일에 서버 실제 실행과 달랐다 — 해제일엔 두 번 도는 작업이
 * 한 번으로, 시작일엔 건너뛰는 3:30 이 그대로 보였다. 이제 서버 미리보기 API(스케줄러와 같은 규칙)의 값을 디바운스해 받아 보인다.
 */
test.describe('파이프라인 트리거 — 다음 5회 서버 미리보기 (WD-391)', () => {
  test.use({ timezoneId: 'Asia/Seoul' });

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await setupTriggerTabMocks(page);
  });

  /** 트리거 추가 창을 열고 스케줄(Cron) 유형을 고른다. */
  async function openScheduleForm(page: Page) {
    await gotoTriggerTab(page);
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /스케줄.*Cron/ }).click();
    return page.getByRole('dialog');
  }

  test('서머타임 시작일 — 서버가 준 3:30 EDT 를 그대로 보이고, cron·시간대·개수를 쿼리로 보낸다', async ({
    authenticatedPage: page,
  }) => {
    // 뉴욕 시작일(2027-03-14) 매일 2:30 → 그날 3:30 EDT(07:30Z), 다음 날부터 2:30 EDT
    const preview = await mockCronPreview(page, TRIGGER_CRON_PREVIEW_PATH, [
      '2027-03-14T07:30:00Z',
      '2027-03-15T06:30:00Z',
      '2027-03-16T06:30:00Z',
      '2027-03-17T06:30:00Z',
      '2027-03-18T06:30:00Z',
    ]);
    const dialog = await openScheduleForm(page);

    await dialog.getByLabel('타임존').click();
    await page.getByRole('option', { name: 'America/New_York' }).click();
    await dialog.locator('input[placeholder*="* * *"]').first().fill('30 2 * * *');

    await expect(dialog.getByText('1. 2027. 3. 14. 오전 3:30:00 (EDT)')).toBeVisible();
    await expect(dialog.getByText('2. 2027. 3. 15. 오전 2:30:00 (EDT)')).toBeVisible();
    await expect(dialog.getByRole('list', { name: '다음 5회 실행 예정' }).getByRole('listitem')).toHaveCount(5);

    await expect.poll(() => preview.lastRequest()?.searchParams.get('cron')).toBe('30 2 * * *');
    const last = preview.lastRequest();
    expect(last?.searchParams.get('timezone')).toBe('America/New_York');
    expect(last?.searchParams.get('count')).toBe('5');
  });

  test('입력 중에는 디바운스되어 마지막 값으로 한 번만 묻는다', async ({ authenticatedPage: page }) => {
    const preview = await mockCronPreview(page, TRIGGER_CRON_PREVIEW_PATH);
    const dialog = await openScheduleForm(page);
    // 기본값(0 9 * * *) 미리보기 요청이 끝난 뒤부터 센다
    await expect(dialog.getByText(/^1\. /)).toBeVisible();
    const before = preview.requests.length;

    const input = dialog.locator('input[placeholder*="* * *"]').first();
    await input.fill('');
    // 디바운스(300ms)보다 짧은 간격으로 한 글자씩 친다
    await input.pressSequentially('15 10 * * 1', { delay: 40 });

    await expect.poll(() => preview.requests.length).toBeGreaterThan(before);
    // 디바운스가 끝날 시간을 충분히 지나도 추가 요청이 없어야 한다
    await page.waitForTimeout(800);
    const typed = preview.requests.slice(before);
    expect(typed).toHaveLength(1);
    expect(typed[0].searchParams.get('cron')).toBe('15 10 * * 1');
  });

  test('서버가 거부하면(400) 그 문구를 목록 자리에 보인다', async ({ authenticatedPage: page }) => {
    await mockCronPreview(page, TRIGGER_CRON_PREVIEW_PATH, [], {
      status: 400,
      message: '유효하지 않은 시간대입니다: Asia/Seoul',
    });
    const dialog = await openScheduleForm(page);

    await expect(dialog.getByRole('alert').filter({ hasText: '유효하지 않은 시간대입니다: Asia/Seoul' })).toBeVisible();
    await expect(dialog.getByRole('list', { name: '다음 5회 실행 예정' })).toHaveCount(0);
  });

  test('형식 오류는 기존 입력 검사 문구만 보이고 서버에 묻지 않는다', async ({ authenticatedPage: page }) => {
    const preview = await mockCronPreview(page, TRIGGER_CRON_PREVIEW_PATH);
    const dialog = await openScheduleForm(page);
    await expect(dialog.getByText(/^1\. /)).toBeVisible();
    const before = preview.requests.length;

    await dialog.locator('input[placeholder*="* * *"]').first().fill('invalid cron here');

    await expect(dialog.getByText('유효하지 않은 cron 표현식입니다')).toBeVisible();
    await page.waitForTimeout(600);
    expect(preview.requests.length).toBe(before);
    await expect(dialog.getByText('다음 5회 실행 예정')).toHaveCount(0);
  });
});

/**
 * WD-576: 트리거 수정에 편집 충돌 보호가 없어, A 가 cron 을 바꾼 뒤 옛 화면의 B 가 이름만 바꿔 저장하면(옛 cron 포함) A 의 변경이 경고 없이 사라졌다.
 * 이제 편집 창이 열 때 읽은 updatedAt 을 expectedUpdatedAt 으로 보내고, 409 EDIT_CONFLICT 면 공통 충돌 창(다시 불러오기 / 덮어쓰기)을 띄운다.
 */
test.describe('트리거 편집 — 편집 충돌(WD-576)', () => {
  const BASE_VERSION = '2026-11-07T09:00:00.123456';
  const OTHER_VERSION = '2026-11-07T09:05:00.654321';
  const EDIT_CONFLICT_BODY = {
    status: 409,
    error: 'Conflict',
    code: 'EDIT_CONFLICT',
    message: '이 트리거는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.',
  };

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  /** ⋯ 메뉴로 첫 트리거의 편집 창을 연다. */
  async function openEditDialog(page: Page) {
    await gotoTriggerTab(page);
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: '트리거 편집' });
    await expect(dialog.getByText('트리거 편집')).toBeVisible();
    return dialog;
  }

  test('저장 요청에 편집 창을 열 때의 updatedAt 이 expectedUpdatedAt 으로 실린다', async ({ authenticatedPage: page }) => {
    const existing = createTrigger({
      id: 5,
      name: '매일새벽',
      triggerType: 'SCHEDULE',
      config: { cron: '0 0 3 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
      updatedAt: BASE_VERSION,
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    const updateCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1/triggers/5', null, {
      status: 204,
      capture: true,
    });

    const dialog = await openEditDialog(page);
    await dialog.getByLabel(/^이름/).fill('이름만 바꿈');
    await dialog.getByRole('button', { name: '저장' }).click();

    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({
      name: '이름만 바꿈',
      config: { cron: '0 0 3 * * *' },
      expectedUpdatedAt: BASE_VERSION,
    });
    await expect(page.getByText('트리거 "이름만 바꿈"이 수정되었습니다.')).toBeVisible();
  });

  test('409 EDIT_CONFLICT 면 충돌 창을 띄우고, 「내 변경으로 덮어쓰기」는 기준 버전 없이 다시 저장한다', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 5,
      name: '매일새벽',
      triggerType: 'SCHEDULE',
      config: { cron: '0 0 3 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
      updatedAt: BASE_VERSION,
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });

    // 첫 저장은 충돌(409), 덮어쓰기 저장은 성공(204) — 보낸 본문을 차례로 모은다.
    const putPayloads: Record<string, unknown>[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers/5',
      (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        putPayloads.push(route.request().postDataJSON() as Record<string, unknown>);
        if (putPayloads.length === 1) {
          return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(EDIT_CONFLICT_BODY) });
        }
        return route.fulfill({ status: 204 });
      },
    );

    const dialog = await openEditDialog(page);
    await dialog.getByLabel(/^이름/).fill('B 가 바꾼 이름');
    await dialog.getByRole('button', { name: '저장' }).click();

    const conflict = page.getByRole('alertdialog');
    await expect(conflict.getByText('다른 곳에서 먼저 변경되었습니다')).toBeVisible();
    await expect(conflict.getByText(/이 트리거은\(는\) 편집을 시작한 뒤/)).toBeVisible();
    // 충돌은 토스트(서버 문구)가 아니라 안내 창으로 알린다
    await expect(page.getByText(EDIT_CONFLICT_BODY.message)).toHaveCount(0);
    expect(putPayloads[0]).toMatchObject({ expectedUpdatedAt: BASE_VERSION });

    await conflict.getByRole('button', { name: '내 변경으로 덮어쓰기' }).click();

    await expect(page.getByText('트리거 "B 가 바꾼 이름"이 수정되었습니다.')).toBeVisible();
    expect(putPayloads).toHaveLength(2);
    expect(putPayloads[1]).toMatchObject({ name: 'B 가 바꾼 이름', config: { cron: '0 0 3 * * *' } });
    expect(putPayloads[1]).not.toHaveProperty('expectedUpdatedAt');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('「다시 불러오기」는 그 트리거 한 건을 다시 받아 최신 값과 새 기준 버전으로 편집 창을 바꾼다', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 5,
      name: '매일새벽',
      triggerType: 'SCHEDULE',
      config: { cron: '0 0 3 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
      updatedAt: BASE_VERSION,
    });
    // 다른 사람이 먼저 저장한 최신 상태 — cron 이 09:00 으로 바뀌었다.
    const latest = {
      ...existing,
      name: '다른 사람이 고친 이름',
      config: { cron: '0 0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
      updatedAt: OTHER_VERSION,
    };
    await setupTriggerTabMocks(page, { triggers: [existing] });

    // 목록 응답: 충돌 전까지는 옛 값, 충돌 뒤(서버가 이미 바뀐 상태)에는 최신 값.
    let serverChanged = false;
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([serverChanged ? latest : existing]),
        });
      },
    );
    // 단건 조회(「다시 불러오기」)는 최신 값 — 부른 횟수를 센다. PUT 은 첫 번은 충돌, 다음은 성공.
    let singleGetCalls = 0;
    const putPayloads: Record<string, unknown>[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers/5',
      (route) => {
        if (route.request().method() === 'GET') {
          singleGetCalls += 1;
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(latest) });
        }
        if (route.request().method() !== 'PUT') return route.fallback();
        putPayloads.push(route.request().postDataJSON() as Record<string, unknown>);
        if (putPayloads.length === 1) {
          serverChanged = true;
          return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(EDIT_CONFLICT_BODY) });
        }
        return route.fulfill({ status: 204 });
      },
    );

    const dialog = await openEditDialog(page);
    await dialog.getByLabel(/^이름/).fill('B 가 바꾼 이름');
    await dialog.getByRole('button', { name: '저장' }).click();

    const conflict = page.getByRole('alertdialog');
    await expect(conflict.getByText('다른 곳에서 먼저 변경되었습니다')).toBeVisible();
    await conflict.getByRole('button', { name: '다시 불러오기' }).click();

    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(singleGetCalls).toBe(1);
    // 편집 창은 열린 채로 최신 값(내 변경은 버림)을 보인다
    await expect(dialog.getByLabel(/^이름/)).toHaveValue('다른 사람이 고친 이름');
    await expect(page.getByText('최신 내용을 불러왔습니다.')).toBeVisible();

    // 이어서 저장하면 새 기준 버전과 최신 cron 이 실린다
    await dialog.getByRole('button', { name: '저장' }).click();
    await expect(page.getByText('트리거 "다른 사람이 고친 이름"이 수정되었습니다.')).toBeVisible();
    expect(putPayloads).toHaveLength(2);
    expect(putPayloads[1]).toMatchObject({
      name: '다른 사람이 고친 이름',
      config: { cron: '0 0 9 * * *' },
      expectedUpdatedAt: OTHER_VERSION,
    });
  });

  // WD-1225 리뷰 후속: 덮어쓰기가 입력 검증에 막혀 충돌 창이 닫힐 때, 닫히는 경고창이 포커스를 「저장」으로 되돌려
  // 첫 오류 칸 포커스를 덮었다. 이제 닫힘 포커스가 첫 오류 칸(이름)으로 간다.
  test('「내 변경으로 덮어쓰기」가 입력 검증에 막히면 충돌 창이 닫히고 포커스가 첫 오류 칸으로 간다 (WD-1225)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 5,
      name: '매일새벽',
      triggerType: 'SCHEDULE',
      config: { cron: '0 0 3 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
      updatedAt: BASE_VERSION,
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    let putCount = 0;
    // 충돌 응답을 붙잡아 두고, 그 사이 사용자가 다른 칸으로 옮겨 간 상황을 만든 뒤 푼다(시간 대기 없이 순서를 정확히)
    let releaseConflict!: () => void;
    const conflictGate = new Promise<void>((resolve) => {
      releaseConflict = resolve;
    });
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers/5',
      async (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        putCount += 1;
        await conflictGate;
        return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(EDIT_CONFLICT_BODY) });
      },
    );

    const dialog = await openEditDialog(page);
    await dialog.getByRole('button', { name: '저장' }).click();
    // 충돌 창은 열릴 때 포커스가 있던 칸(설명)을 기억했다가 닫힐 때 되돌린다 — 이 복귀가 첫 오류 칸 포커스를 덮던 결함을 드러낸다
    await page.locator('#edit-trigger-desc').focus();
    releaseConflict();
    const conflict = page.getByRole('alertdialog');
    await expect(conflict.getByText('다른 곳에서 먼저 변경되었습니다')).toBeVisible();

    // 충돌 창이 떠 있는 동안 편집 값이 검증에 걸리게 바뀐 상황을 만든다 — 모달 밖 칸은 fill 이 포커스 가둠에 막혀 React 입력 이벤트로 직접 비운다
    await page.locator('#edit-trigger-name').evaluate((el) => {
      const input = el as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await conflict.getByRole('button', { name: '내 변경으로 덮어쓰기' }).click();

    // 저장 요청 없이 충돌 창이 닫히고, 기억해 둔 칸(설명)이 아니라 오류가 표시된 이름 칸이 포커스를 받는다
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    const nameInput = page.locator('#edit-trigger-name');
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(nameInput).toBeFocused();
    expect(putCount).toBe(1);
  });

  test('「다시 불러오기」 때 트리거가 이미 삭제됐으면(404) 안내하고 편집 창을 닫는다', async ({ authenticatedPage: page }) => {
    const existing = createTrigger({
      id: 5,
      name: '매일새벽',
      triggerType: 'SCHEDULE',
      config: { cron: '0 0 3 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
      updatedAt: BASE_VERSION,
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers/5',
      (route) => {
        if (route.request().method() === 'GET') {
          return route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({ status: 404, error: 'Not Found', message: '트리거를 찾을 수 없습니다.' }),
          });
        }
        if (route.request().method() !== 'PUT') return route.fallback();
        return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(EDIT_CONFLICT_BODY) });
      },
    );

    const dialog = await openEditDialog(page);
    await dialog.getByRole('button', { name: '저장' }).click();
    const conflict = page.getByRole('alertdialog');
    await expect(conflict.getByText('다른 곳에서 먼저 변경되었습니다')).toBeVisible();
    await conflict.getByRole('button', { name: '다시 불러오기' }).click();

    await expect(page.getByText('트리거를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('켜기/끄기 직후 연 편집 창은 다시 받은 목록의 새 updatedAt 을 기준으로 보낸다(자기 변경과 충돌하지 않음)', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 5,
      name: '매일새벽',
      triggerType: 'SCHEDULE',
      isEnabled: true,
      config: { cron: '0 0 3 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
      updatedAt: BASE_VERSION,
    });
    // 끈 뒤의 서버 상태 — 켜기/끄기는 updatedAt 을 바꾼다.
    const toggled = { ...existing, isEnabled: false, nextFireTime: null, updatedAt: OTHER_VERSION };
    await setupTriggerTabMocks(page, { triggers: [existing] });

    let toggledOnServer = false;
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers',
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        if (!toggledOnServer) {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([existing]) });
        }
        // 재조회가 늦게 도착한다 — 켜기/끄기가 이 재조회를 기다리지 않으면 그 사이 연 편집 창이 옛 updatedAt 을 든다.
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([toggled]) });
      },
    );
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers/5/toggle',
      (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback();
        toggledOnServer = true;
        return route.fulfill({ status: 204 });
      },
    );
    const updateCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1/triggers/5', null, {
      status: 204,
      capture: true,
    });

    await gotoTriggerTab(page);
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '비활성화' }).click();
    await expect(page.getByText('트리거 "매일새벽"이 비활성화되었습니다.')).toBeVisible();

    // 완료 안내가 뜨자마자 편집 창을 연다
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: '트리거 편집' });
    await dialog.getByRole('button', { name: '저장' }).click();

    const req = await updateCapture.waitForRequest();
    expect(req.payload).toMatchObject({ expectedUpdatedAt: OTHER_VERSION });
  });
});

test.describe('파이프라인 트리거 — 제목 단계 (WD-1226)', () => {
  // 트리거 탭은 쓰기 권한이 있어야 모든 UI 가 보인다 — 기본 인증 fixture 는 권한이 비어 있어 모두 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  // 왜: 페이지에 sr-only h1 이 있는데 탭 제목이 h3 이면 h1 → h3 로 단계를 건너뛴다(WCAG 1.3.1).
  test('트리거 탭의 main 헤딩이 h1 → h2 → h3 순서로 단계를 건너뛰지 않는다', async ({ authenticatedPage: page }) => {
    await setupTriggerTabMocks(page);
    await gotoTriggerTab(page);

    // 섹션 제목이 그려진 뒤에 헤딩 목록을 읽는다(렌더 전 빈 목록으로 비교하는 것을 방지)
    await expect(page.getByRole('heading', { name: '최근 트리거 이벤트', exact: true })).toBeVisible();
    const tags = await page
      .locator('main')
      .locator('h1,h2,h3,h4,h5,h6')
      .evaluateAll((els) => els.map((e) => e.tagName));
    expect(tags).toEqual(['H1', 'H2', 'H3']);
  });

  test('섹션 제목 「트리거」는 h2, 「최근 트리거 이벤트」는 h3 이다', async ({ authenticatedPage: page }) => {
    await setupTriggerTabMocks(page);
    await gotoTriggerTab(page);

    await expect(page.getByRole('heading', { level: 2, name: '트리거', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: '최근 트리거 이벤트', exact: true })).toBeVisible();
  });
});

// WD-1232: 설정 칸 하나를 고쳐도 다른 칸의 검증 오류까지 지워지던 결함 — 바뀐 칸의 오류만 지워야 한다
test.describe('트리거 config 오류는 바뀐 칸만 지운다 (WD-1232)', () => {
  const DATASET_ERROR = '감시 대상 데이터셋을 선택하세요';

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  /** 고를 수 있는 데이터셋 1건을 모킹한다 (setupTriggerTabMocks 의 빈 목록을 덮어쓴다) */
  async function mockSelectableDataset(page: Page) {
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [createDataset({ id: 7, name: '감시용 데이터셋', tableName: 'watch_ds' })],
      page: 0,
      size: 1000,
      totalElements: 1,
      totalPages: 1,
    });
  }

  test('추가 — 데이터셋 오류가 난 뒤 폴링 간격만 고치면 데이터셋 오류는 남고, 데이터셋을 고르면 사라진다', async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);
    await mockSelectableDataset(page);
    await gotoTriggerTab(page);

    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /데이터셋 변경/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^이름/).fill('데이터셋 변경');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(dialog.getByText(DATASET_ERROR)).toBeVisible();

    // 다른 칸(폴링 간격)만 고친다 — 데이터셋 오류는 그대로여야 한다
    await dialog.getByLabel('폴링 주기 (초)').fill('61');
    await expect(dialog.getByText(DATASET_ERROR)).toBeVisible();

    // 데이터셋을 고르면 그 칸 오류가 사라진다
    await dialog.getByRole('combobox', { name: '감시 대상 데이터셋', exact: true }).click();
    await page.getByRole('option', { name: /감시용 데이터셋/ }).click();
    await expect(dialog.getByText(DATASET_ERROR)).toHaveCount(0);
  });

  test('편집 — 데이터셋 오류가 난 뒤 폴링 간격만 고치면 데이터셋 오류는 남고, 데이터셋을 고르면 사라진다', async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 5,
      name: '기존 데이터셋 변경',
      triggerType: 'DATASET_CHANGE',
      config: { datasetIds: [], pollingIntervalSeconds: 60, debounceSeconds: 60 },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    await mockSelectableDataset(page);
    await gotoTriggerTab(page);

    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('트리거 편집')).toBeVisible();
    await dialog.getByRole('button', { name: '저장' }).click();
    await expect(dialog.getByText(DATASET_ERROR)).toBeVisible();

    await dialog.getByLabel('폴링 주기 (초)').fill('61');
    await expect(dialog.getByText(DATASET_ERROR)).toBeVisible();

    await dialog.getByRole('combobox', { name: '감시 대상 데이터셋', exact: true }).click();
    await page.getByRole('option', { name: /감시용 데이터셋/ }).click();
    await expect(dialog.getByText(DATASET_ERROR)).toHaveCount(0);
  });
});
