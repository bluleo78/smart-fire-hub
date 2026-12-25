/**
 * 파이프라인 트리거 탭 E2E 테스트 — 브라우저가 필요한 것만 남긴다(WD-1439).
 *
 * payload·검증 문구·aria 연결·목록·메뉴·충돌·서버 미리보기는 vitest(src/pages/pipeline/components/TriggerTab.test.tsx·TriggerTab.forms.test.tsx)로, 편집기 h1 → h2 → h3 헤딩 단계(WD-1226)는 PipelineEditorPage.basics.test.tsx 로 옮겼다.
 * 남긴 것: 포커스 이동·복원·키보드 탐색(@input), 폭·글자 크기(@layout), 편집기를 거치는 대표 흐름(@flow).
 */

import type { Page } from '@playwright/test';

import type { TriggerEventResponse } from '@/types/pipeline';

import { createPipelineDetail, createTrigger } from '../../factories/pipeline.factory';
import { createPageResponse,mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { mockCronPreview, TRIGGER_CRON_PREVIEW_PATH } from '../../fixtures/cron-preview.fixture';
import { holdRequests } from '../../fixtures/hold-api';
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
  test('섹션 제목 「트리거」가 머리글 파이프라인 이름보다 작다 (WD-1223)', { tag: '@layout' }, async ({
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

  test('스케줄 트리거 추가 — cron + concurrencyPolicy 가 POST payload 로 전송된다', { tag: ['@flow', '@smoke'] }, async ({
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

  // WD-1225: 제출 실패 시 첫 오류 칸(이름)으로 포커스가 간다 — 오류 표시·문구 연결·요청 없음은 TriggerTab.forms.test.tsx 로 옮겼다
  test('트리거 생성 — 이름 비우고 만들면 포커스가 이름 칸으로 간다 (WD-1225)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);
    await gotoTriggerTab(page);
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /웹훅/ }).click();

    await page.getByRole('button', { name: '만들기' }).click();

    await expect(page.locator('#trigger-name')).toBeFocused();
  });

  test('트리거 생성 — 같은 빈 이름으로 다시 만들면 포커스가 다시 이름 칸으로 간다 (WD-1225)', { tag: '@input' }, async ({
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

  // 오류 칸(aria-invalid)은 TriggerTab.forms.test.tsx 로 옮겼고, 여기서는 첫 오류 칸(Cron)으로의 포커스 이동만 본다
  test('트리거 생성 — 이름을 채우고 cron 만 틀리면 포커스가 Cron 칸으로 간다 (WD-1225)', { tag: '@input' }, async ({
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

    await expect(cronInput).toBeFocused();
  });

  // 오류 표시·문구 연결·PUT 없음은 TriggerTab.forms.test.tsx 로 옮겼고, 여기서는 이름 칸으로의 포커스 이동만 본다
  test('트리거 편집 — 이름을 지우고 저장하면 포커스가 이름 칸으로 간다 (WD-1225)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const existing = createTrigger({
      id: 5,
      name: '기존 스케줄',
      triggerType: 'SCHEDULE',
      config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
    });
    await setupTriggerTabMocks(page, { triggers: [existing] });
    await gotoTriggerTab(page);

    await expect(page.getByText('기존 스케줄')).toBeVisible();
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();
    await expect(page.getByRole('dialog').getByText('트리거 편집')).toBeVisible();

    const nameInput = page.locator('#edit-trigger-name');
    await nameInput.fill('');
    await page.getByRole('button', { name: '저장' }).click();

    await expect(nameInput).toBeFocused();
  });

  // 칸 오류 표시·낭독 연결·고르면 풀림은 TriggerTab.forms.test.tsx 로 옮겼고, 여기서는 첫 오류 칸(감시 대상)으로의 포커스 이동만 본다
  test('DATASET_CHANGE 트리거 추가 — 데이터셋 없이 만들면 포커스가 감시 대상 칸으로 간다 (WD-1229)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupTriggerTabMocks(page);
    await gotoTriggerTab(page);
    await page.getByRole('button', { name: /새 트리거/ }).click();
    await page.getByRole('button', { name: /데이터셋 변경/ }).click();
    await page.getByLabel(/^이름/).fill('변경 감지 트리거');

    const watch = page.getByRole('dialog').getByRole('combobox', { name: '감시 대상 데이터셋', exact: true });
    await page.getByRole('button', { name: '만들기' }).click();

    await expect(watch).toBeFocused();
  });

  // 칸 오류 표시·낭독 연결·PUT 없음은 TriggerTab.forms.test.tsx 로 옮겼고, 여기서는 첫 오류 칸(감시 대상)으로의 포커스 이동만 본다
  test('DATASET_CHANGE 트리거 편집 — 감시 데이터셋을 모두 빼고 저장하면 포커스가 감시 대상 칸으로 간다 (WD-1229)', { tag: '@input' }, async ({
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

    await gotoTriggerTab(page);
    await page.getByRole('button').filter({ has: page.locator('.lucide-ellipsis') }).first().click();
    await page.getByRole('menuitem', { name: '편집' }).click();

    const dialog = page.getByRole('dialog');
    const watch = dialog.getByRole('combobox', { name: '감시 대상 데이터셋', exact: true });
    await expect(dialog.getByRole('list', { name: '선택한 데이터셋' })).toContainText('화재 이력');
    await dialog.getByRole('button', { name: '화재 이력 선택 해제' }).click();
    await page.getByRole('button', { name: '저장' }).click();

    await expect(watch).toBeFocused();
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

    // 콤보박스 요약·칩 목록·개수·접근 가능한 설명은 TriggerTab.forms.test.tsx 로 옮겼고, 여기서는 Tab 으로 첫 칩 해제 버튼에 닿는지만 본다
    test('감시 데이터셋 칩의 선택 해제가 콤보박스에서 Tab 한 번에 닿는다 (WD-1231)', { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      const { dialog, watch } = await openWatchEdit(page, [42, 43], [42, 43]);

      await watch.focus();
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: '화재 이력 선택 해제' })).toBeFocused();
    });

    test('키보드로 닿은 칩 해제 버튼은 초점 링이 보인다 (WD-1231 리뷰 후속, WCAG 2.4.7)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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

    test('키보드로 칩을 지우면 초점이 다음 칩, 마지막이면 콤보박스로 가고 저장 payload 에서 빠진다 (WD-1231)', { tag: '@input' }, async ({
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

    test('숨김 감시 대상이 섞여도 보이는 칩을 지우면 숨김 id 는 남는다 (WD-1231)', { tag: '@input' }, async ({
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

  // 칸 오류 표시(`정수를 입력하세요`)·원문 유지·저장 차단·고친 값 payload 는 TriggerTab.forms.test.tsx 로 옮겼고, 여기서는 막힌 저장 뒤 오류 칸으로의 포커스 이동만 본다
  test('데이터셋 변경 트리거 — 덜 된 폴링 주기로 만들면 포커스가 오류 칸으로 간다 (WD-906)', { tag: '@input' }, async ({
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
    await page.getByLabel(/^이름/).fill('덜 된 숫자 트리거');
    await page.getByRole('combobox').click();
    await page.getByRole('option', { name: '화재 이력' }).click();

    const pollingInput = page.getByLabel(/^폴링 주기/);
    // 커서 이동 키 대신 fill — macOS 의 End 는 스크롤 여지가 있으면 커서를 옮기지 않아 `e120` 이 된다(WD-910)
    await pollingInput.fill('120e');
    await page.getByRole('button', { name: '만들기' }).click();

    // 창은 이름으로 찾는다 — 닫히는 중인 데이터셋 팝오버도 role=dialog 라 이름 없이는 둘이 잡힌다(WD-911)
    await expect(page.getByRole('dialog', { name: '새 트리거 - 데이터셋 변경' })).toBeVisible();
    await expect(pollingInput).toBeFocused();
  });

  /**
   * 회귀 테스트 (WD-406): 모바일 폭(375px)에서 트리거 카드가 화면 밖으로 넘쳐 오른쪽 ⋯ 메뉴가 잘리면 편집·삭제를 할 수 없다.
   * 긴 이름·cron 설명이 있어도 ⋯ 버튼이 화면 안에 있고 눌러서 메뉴를 열 수 있는지 확인한다.
   */
  test('모바일 폭 — 긴 이름 트리거도 ⋯ 메뉴가 화면 안에 보이고 열린다 (WD-406)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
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
  test('⋯ 메뉴로 연 편집·삭제 창을 Esc 로 닫으면 포커스가 ⋯ 버튼으로 돌아온다 (WD-407)', { tag: '@input' }, async ({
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

  /**
   * WD-1982: 트리거를 지운 뒤 초점이 body 로 빠지지 않고 이웃 트리거·「새 트리거」·섹션 제목으로 간다(WCAG 2.4.3).
   */
  const menuOf = (page: Page, name: string) => page.getByRole('button', { name: `트리거 "${name}" 작업` });

  /** 지운 것이 목록 조회에서 빠지는 모킹 — id 는 이름 순서대로 1부터. status 는 DELETE 응답 코드(기본 204). */
  async function setupDeletableTriggers(page: Page, names: string[], status = 204) {
    let triggers = names.map((name, i) => createTrigger({ id: i + 1, name }));
    await setupTriggerTabMocks(page);
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/triggers',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(triggers) });
      },
    );
    await page.route(
      (url) => /^\/api\/v1\/pipelines\/1\/triggers\/\d+$/.test(url.pathname),
      (route) => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        if (status >= 400) {
          return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ message: '삭제할 수 없습니다.' }) });
        }
        const id = Number(new URL(route.request().url()).pathname.split('/').pop());
        triggers = triggers.filter((t) => t.id !== id);
        return route.fulfill({ status });
      },
    );
  }

  /** ⋯ 메뉴 → 삭제 → 확인 창의 「삭제」까지 키보드로만 누른다. */
  async function deleteByKeyboard(page: Page, name: string) {
    await menuOf(page, name).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: '삭제' }).press('Enter');
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).press('Enter');
  }

  /** 첫 트리거(id 1)의 DELETE 를 붙잡는다 — 시간 대기 없이 「창이 먼저 닫힘」 순서를 만든다. setupDeletableTriggers 뒤에 부른다. */
  const holdFirstDelete = (page: Page) => holdRequests(page, '/api/v1/pipelines/1/triggers/1', 'DELETE');

  test('트리거를 키보드로 지우면 초점이 이웃 트리거로, 마지막 하나를 지우면 「새 트리거」로 간다 (WD-1982)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDeletableTriggers(page, ['가', '나', '다']);
    await gotoTriggerTab(page);

    // 첫 행을 지우면 그 자리로 올라온 다음 트리거
    await deleteByKeyboard(page, '가');
    await expect(menuOf(page, '가')).toHaveCount(0);
    await expect(menuOf(page, '나')).toBeFocused();

    // 마지막 행을 지우면 새 마지막 행
    await deleteByKeyboard(page, '다');
    await expect(menuOf(page, '다')).toHaveCount(0);
    await expect(menuOf(page, '나')).toBeFocused();

    // 남은 것이 없으면 「새 트리거」
    await deleteByKeyboard(page, '나');
    await expect(menuOf(page, '나')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '새 트리거' })).toBeFocused();
  });

  test('삭제 응답이 늦어 확인 창이 먼저 닫혀도 행이 사라질 때 초점이 이웃으로 간다 (WD-1982)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDeletableTriggers(page, ['가', '나']);
    const held = await holdFirstDelete(page);
    await gotoTriggerTab(page);

    await deleteByKeyboard(page, '가');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(menuOf(page, '가')).toBeFocused();
    held.release();
    await expect(menuOf(page, '가')).toHaveCount(0);
    await expect(menuOf(page, '나')).toBeFocused();
  });

  // 목록 자체가 함께 사라지는 늦은 응답 — 이웃이 없으니 행을 지켜보던 쪽(useRemovedItemFocus)의 대체 자리로 간다.
  test('마지막 하나를 지운 응답이 늦어도 초점이 「새 트리거」로 간다 (WD-1982)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDeletableTriggers(page, ['가']);
    const held = await holdFirstDelete(page);
    await gotoTriggerTab(page);

    await deleteByKeyboard(page, '가');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(menuOf(page, '가')).toBeFocused();
    held.release();
    await expect(menuOf(page, '가')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '새 트리거' })).toBeFocused();
  });

  test('쓰기 권한이 없으면 마지막 트리거를 지운 뒤 초점이 섹션 제목으로 간다 (WD-1982)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await grantPipelinePermissions(page, ['pipeline:read', 'trigger:read', 'trigger:delete']);
    await setupDeletableTriggers(page, ['가']);
    // 「새 트리거」가 없는 권한이라 gotoTriggerTab 을 쓰지 않는다
    await page.goto('/pipelines/1');
    await page.getByRole('tab', { name: '트리거' }).click();
    await expect(menuOf(page, '가')).toBeVisible();

    await deleteByKeyboard(page, '가');
    await expect(menuOf(page, '가')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '새 트리거' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '트리거', level: 2, exact: true })).toBeFocused();
  });

  test('삭제 응답을 기다리는 사이 옮긴 초점은 그대로 둔다 (WD-1982)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDeletableTriggers(page, ['가', '나']);
    const held = await holdFirstDelete(page);
    await gotoTriggerTab(page);

    await deleteByKeyboard(page, '가');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(menuOf(page, '가')).toBeFocused();
    const addButton = page.getByRole('button', { name: '새 트리거' });
    await addButton.focus();
    held.release();
    await expect(menuOf(page, '가')).toHaveCount(0);
    await expect(addButton).toBeFocused();
  });

  test('삭제가 실패하면 초점이 그 트리거의 ⋯ 버튼에 남는다 (WD-1982)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDeletableTriggers(page, ['가', '나'], 500);
    await gotoTriggerTab(page);

    await deleteByKeyboard(page, '가');
    await expect(page.getByText('삭제할 수 없습니다.')).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(menuOf(page, '가')).toBeFocused();
  });
});

/**
 * WD-576: 트리거 수정에 편집 충돌 보호가 없어 다른 사람의 변경이 경고 없이 사라졌다. 충돌 창의 문구·덮어쓰기·다시 불러오기·기준 버전(expectedUpdatedAt)은
 * TriggerTab.test.tsx 로 옮겼고, 여기에는 충돌 창이 닫힐 때의 포커스 이동(첫 오류 칸으로)만 남긴다.
 */
test.describe('트리거 편집 — 편집 충돌 창이 닫힐 때의 포커스 (WD-576)', () => {
  const BASE_VERSION = '2026-11-07T09:00:00.123456';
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

  // WD-1225 리뷰 후속: 덮어쓰기가 입력 검증에 막혀 충돌 창이 닫힐 때, 닫히는 경고창이 포커스를 「저장」으로 되돌려
  // 첫 오류 칸 포커스를 덮었다. 이제 닫힘 포커스가 첫 오류 칸(이름)으로 간다.
  test('「내 변경으로 덮어쓰기」가 입력 검증에 막히면 충돌 창이 닫히고 포커스가 첫 오류 칸으로 간다 (WD-1225)', { tag: '@input' }, async ({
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
});
