import type { Page } from '@playwright/test';

import {
  createBinding,
  createMappingDataset,
  createMappingResponse,
  createOntologySummaries,
  MAPPING_DATASET_ID,
  MAPPING_ONTOLOGY_ID,
} from '../../factories/mapping.factory';
import { createOntologySchema } from '../../factories/ontology.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 데이터셋 매핑 탭(슬라이스 E) E2E.
 * WD-1436: 브라우저가 필요 없는 시험은 src/pages/data/tabs/DatasetMappingTab.test.tsx(vitest)로 옮겼다.
 *   여기에는 대표 정상 흐름(@wiring), 폭(@layout), 초점(@input)만 남는다.
 * - 백엔드 없이 page.route()로 매핑·바인딩·온톨로지 API를 모킹한다.
 * - mockApi의 경로는 url.pathname 매칭이므로 /api/v1 프리픽스를 포함한다.
 */

const MAPPING_URL = `/data/datasets/${MAPPING_DATASET_ID}?tab=mapping`;

/**
 * 매핑 탭 렌더에 필요한 공통 목. bound=false면 미바인딩 상태를 만든다.
 * canWrite=false면 조회 전용 사용자(dataset:read 만) — 편집 진입점이 숨는다(WD-131).
 */
async function setupMappingMocks(page: Page, opts: { bound?: boolean; canWrite?: boolean } = {}) {
  const { bound = true, canWrite = true } = opts;
  await mockApi(page, 'GET', '/api/v1/auth/me/permissions', canWrite ? ['dataset:read', 'dataset:write'] : ['dataset:read']);
  await mockApi(page, 'GET', '/api/v1/categories', []);
  await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}`, createMappingDataset());
  await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/ontology`, createBinding(bound ? MAPPING_ONTOLOGY_ID : null));
  await mockApi(page, 'GET', '/api/v1/ontologies', createOntologySummaries());
  await mockApi(page, 'GET', `/api/v1/ontology/${MAPPING_ONTOLOGY_ID}`, createOntologySchema());
}

test.describe('데이터셋 매핑 탭', () => {
  test('저장된 매핑이 있으면 상태 배지와 요약을 보여준다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupMappingMocks(page);
    await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/mapping`, createMappingResponse({ status: 'active' }));
    await page.goto(MAPPING_URL);

    await expect(page.getByTestId('mapping-tab')).toBeVisible();
    await expect(page.getByTestId('mapping-status')).toHaveText('활성');
    await expect(page.getByTestId('mapping-summary')).toHaveText('엔티티 2개 · 관계 1개');
    await expect(page.getByTestId('mapping-empty')).toHaveCount(0);
  });

  // 회귀(#506): 375px 모바일 뷰포트에서 헤더의 온톨로지/테이블 설명 span이 배지·버튼 그룹과
  // 한 줄에서 공간을 다투다 ~129px로 짓눌려 한국어 단어 중간에서 줄바꿈됐다.
  // flex-col(모바일)/flex-row(sm 이상) 전환 + break-keep으로 고쳤는지 검증한다.
  test('375px 뷰포트에서 헤더 설명 텍스트가 단어 중간에서 잘리지 않는다 (#506)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await setupMappingMocks(page);
    await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/mapping`, createMappingResponse({ status: 'active' }));
    await page.goto(MAPPING_URL);

    // WD-1694 로 이름 뒤에 「변경」 링크 버튼이 끼어 문구가 「지식 모델: … 변경 · 테이블:」 로 이어지므로 정규식으로 찾는다.
    const description = page.getByText(/지식 모델: 화재조사 보고서.*테이블:/);
    await expect(description).toBeVisible();

    const box = await description.boundingBox();
    expect(box).not.toBeNull();
    // 단어 중간 줄바꿈이 벌어지던 실측치(~129px)보다 충분히 넓어야 한다 — 최소한
    // "지식 모델: 화재조사" 정도는 한 줄에 들어갈 폭(뷰포트 375px에서 여유 있게 250px 이상).
    expect(box!.width).toBeGreaterThan(250);

    // 원인이었던 word-break 강제 절단이 아니라 break-keep(word-break: keep-all)으로
    // 단어 단위 줄바꿈이 유지되는지 계산된 스타일로도 확인한다.
    const wordBreak = await description.evaluate((el) => getComputedStyle(el).wordBreak);
    expect(wordBreak).toBe('keep-all');
  });

  // 회귀(#501): 이미 있는 트리플을 다시 추가하면 인라인 에러 뒤 포커스가 관계 선택으로 돌아와야 한다.
  // 에러 문구·대화상자 유지·관계 수는 vitest(DatasetMappingTab.test.tsx)가 보고, 여기서는 포커스만 본다.
  test('이미 존재하는 트리플을 추가하려 하면 인라인 에러 뒤 포커스가 관계 선택으로 돌아온다 (#501)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupMappingMocks(page);
    await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/mapping`, createMappingResponse({
      spec: {
        entities: [
          { entityType: 'Incident', nameColumn: 'incident_name', properties: [] },
          { entityType: 'Building', nameColumn: 'building_name', properties: [] },
        ],
        relations: [{ subjectRef: 0, relation: 'OCCURRED_AT', objectRef: 1 }],
      },
    }));
    await page.goto(MAPPING_URL);

    await page.getByRole('button', { name: '관계 매핑 추가' }).click();
    const dialog = page.getByTestId('relation-mapping-dialog');
    await expect(dialog).toBeVisible();

    await dialog.getByTestId('relation-subject-select').click();
    await page.getByRole('option', { name: 'Incident (incident_name)' }).click();
    await dialog.getByTestId('relation-object-select').click();
    await page.getByRole('option', { name: 'Building (building_name)' }).click();
    await dialog.getByTestId('relation-type-select').click();
    await page.getByRole('option', { name: 'OCCURRED_AT' }).click();

    await dialog.getByRole('button', { name: '확인' }).click();

    await expect(dialog.getByText('이미 동일한 관계 매핑이 있습니다.')).toBeVisible();
    await expect(dialog.getByTestId('relation-type-select')).toBeFocused();
  });

  /**
   * #328 회귀: 다이얼로그를 닫으면 포커스가 트리거로 복귀해야 한다(WCAG SC 2.4.3).
   *
   * 원인: Radix modal Content 는 onCloseAutoFocus 에서 preventDefault() 후
   * `<Dialog.Trigger>` 가 채운 triggerRef 로만 복귀한다. 이 앱의 다이얼로그는 모두
   * 외부 `open` prop 으로 제어되어 Trigger 가 없으므로 복귀가 no-op 이 되고,
   * preventDefault 때문에 FocusScope 의 기본 복귀까지 막혀 포커스가 <body> 로 유실됐다.
   */
  test.describe('#328 다이얼로그 닫힘 포커스 복귀', { tag: '@input' }, () => {
    test('엔티티 매핑 다이얼로그를 Escape로 닫으면 포커스가 추가 버튼으로 복귀한다', async ({
      authenticatedPage: page,
    }) => {
      await setupMappingMocks(page);
      await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/mapping`, createMappingResponse());
      await page.goto(MAPPING_URL);

      // 키보드 사용자와 동일하게 트리거에 포커스를 준 뒤 Enter 로 연다.
      const trigger = page.getByRole('button', { name: '엔티티 매핑 추가' });
      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('entity-mapping-dialog')).toBeVisible();

      await page.keyboard.press('Escape');
      await expect(page.getByTestId('entity-mapping-dialog')).toBeHidden();
      await expect(trigger).toBeFocused();
    });

    test('엔티티 수정 다이얼로그를 취소로 닫으면 포커스가 해당 행의 수정 버튼으로 복귀한다', async ({
      authenticatedPage: page,
    }) => {
      await setupMappingMocks(page);
      await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/mapping`, createMappingResponse());
      await page.goto(MAPPING_URL);

      const trigger = page.getByTestId('entity-row-Incident').getByRole('button', { name: '수정' });
      await trigger.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByTestId('entity-mapping-dialog');
      await expect(dialog).toBeVisible();

      await dialog.getByRole('button', { name: '취소' }).click();
      await expect(dialog).toBeHidden();
      // 트리거가 살아 있으므로 대체 지점이 아니라 트리거 자신으로 돌아가야 한다.
      await expect(trigger).toBeFocused();
    });

    test('삭제 확인을 취소하면 살아남은 행의 삭제 버튼으로 복귀한다', async ({
      authenticatedPage: page,
    }) => {
      await setupMappingMocks(page);
      await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/mapping`, createMappingResponse());
      await page.goto(MAPPING_URL);

      const trigger = page.getByTestId('entity-row-Incident').getByRole('button', { name: '삭제' });
      await trigger.focus();
      await page.keyboard.press('Enter');
      const confirm = page.getByTestId('entity-delete-confirm');
      await expect(confirm).toBeVisible();

      await confirm.getByRole('button', { name: '취소' }).click();
      await expect(confirm).toBeHidden();
      await expect(trigger).toBeFocused();
    });

    test('삭제를 확인해 트리거 행이 사라지면 포커스가 표의 추가 버튼으로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupMappingMocks(page);
      await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/mapping`, createMappingResponse());
      await page.goto(MAPPING_URL);

      const trigger = page.getByTestId('relation-row-OCCURRED_AT').getByRole('button', { name: '삭제' });
      await trigger.focus();
      await page.keyboard.press('Enter');
      const confirm = page.getByTestId('relation-delete-confirm');
      await expect(confirm).toBeVisible();

      await confirm.getByRole('button', { name: '삭제' }).click();
      await expect(page.getByTestId('relation-row-OCCURRED_AT')).toHaveCount(0);
      // 트리거가 언마운트됐으므로 restoreFocusRef 로 지정한 '관계 매핑 추가' 로 복귀한다.
      await expect(page.getByRole('button', { name: '관계 매핑 추가' })).toBeFocused();
    });

    // WD-980: 「본문으로 건너뛰기」 뒤 main 에 tabindex=-1 이 남아, 트리거에 포커스 없이 열린 대화상자가 닫힐 때
    // 포커스가 본문(main)에 떨어진다. main 은 「잃음」이므로 대체 지점(추가 버튼)으로 가야 한다.
    test('건너뛰기 뒤 삭제를 확인해 행이 사라지면 포커스가 본문(main)이 아니라 표의 추가 버튼으로 이동한다 (WD-980)', async ({
      authenticatedPage: page,
    }) => {
      await setupMappingMocks(page);
      await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/mapping`, createMappingResponse());
      await page.goto(MAPPING_URL);
      await expect(page.getByTestId('relation-row-OCCURRED_AT')).toBeVisible();

      // 건너뛰기 링크로 본문에 포커스를 보낸다 — main 에 tabindex=-1 이 남는다
      const main = page.locator('main#main-content');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await expect(main).toBeFocused();

      // 클릭해도 버튼에 포커스가 가지 않는 환경(Safari 등)을 흉내 낸다 — 포커스가 본문(main)에 남은 채 대화상자가 열린다
      await page
        .getByTestId('relation-row-OCCURRED_AT')
        .getByRole('button', { name: '삭제' })
        .evaluate((el) => (el as HTMLElement).click());
      const confirm = page.getByTestId('relation-delete-confirm');
      await expect(confirm).toBeVisible();

      await confirm.getByRole('button', { name: '삭제' }).click();
      await expect(page.getByTestId('relation-row-OCCURRED_AT')).toHaveCount(0);
      await expect(page.getByRole('button', { name: '관계 매핑 추가' })).toBeFocused();
      await expect(main).not.toBeFocused();
    });
  });
});

/**
 * #330 회귀: 제출 실패가 스크린리더에 전달되어야 한다.
 * 오류 배선(aria-invalid/aria-describedby)은 #300에서 붙었지만 포커스가 `확인` 버튼에 남아
 * 그 설명이 읽히는 시점이 오지 않았다 — 실패 시 첫 오류 필드로 포커스를 옮긴다.
 */
test.describe('#330 매핑 다이얼로그 제출 실패 포커스', { tag: '@input' }, () => {
  test('엔티티 매핑을 빈 값으로 제출하면 첫 오류 필드(엔티티 타입)로 포커스가 이동한다', async ({
    authenticatedPage: page,
  }) => {
    await setupMappingMocks(page);
    await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/mapping`, { message: '매핑이 없습니다' }, { status: 404 });
    await page.goto(MAPPING_URL);

    await page.getByRole('button', { name: '엔티티 매핑 추가' }).click();
    const dialog = page.getByTestId('entity-mapping-dialog');
    await dialog.getByRole('button', { name: '확인' }).click();

    // 포커스가 첫 오류 필드로 이동해야 연결된 오류 문구가 낭독된다.
    await expect(dialog.getByTestId('entity-type-select')).toBeFocused();
  });

  test('엔티티 타입만 고르고 제출하면 다음 오류 필드(이름 컬럼)로 포커스가 이동한다', async ({
    authenticatedPage: page,
  }) => {
    await setupMappingMocks(page);
    await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/mapping`, { message: '매핑이 없습니다' }, { status: 404 });
    await page.goto(MAPPING_URL);

    await page.getByRole('button', { name: '엔티티 매핑 추가' }).click();
    const dialog = page.getByTestId('entity-mapping-dialog');
    await dialog.getByTestId('entity-type-select').click();
    await page.getByRole('option', { name: 'Damage' }).click();

    await dialog.getByRole('button', { name: '확인' }).click();

    // 앞 필드가 채워졌으므로 화면 순서상 다음 오류 필드로 간다(errors 키 순서가 아니라 화면 순서).
    await expect(dialog.getByTestId('entity-name-column-select')).toBeFocused();
  });

  test('관계 매핑을 빈 값으로 제출하면 첫 오류 필드(주어 엔티티)로 포커스가 이동한다', async ({
    authenticatedPage: page,
  }) => {
    await setupMappingMocks(page);
    await mockApi(page, 'GET', `/api/v1/datasets/${MAPPING_DATASET_ID}/mapping`, createMappingResponse({
      spec: {
        entities: [
          { entityType: 'Incident', nameColumn: 'incident_name', properties: [] },
          { entityType: 'Building', nameColumn: 'building_name', properties: [] },
        ],
        relations: [],
      },
    }));
    await page.goto(MAPPING_URL);

    await page.getByRole('button', { name: '관계 매핑 추가' }).click();
    const dialog = page.getByTestId('relation-mapping-dialog');
    await dialog.getByRole('button', { name: '확인' }).click();

    await expect(dialog.getByTestId('relation-subject-select')).toBeFocused();
  });
});
