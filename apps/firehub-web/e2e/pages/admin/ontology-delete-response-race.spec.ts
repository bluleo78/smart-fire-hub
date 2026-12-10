import type { Page } from '@playwright/test';

import { createEntityTypeDeletion, createVersionOnly } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdRequests } from '../../fixtures/hold-api';

/**
 * WD-1376 삭제 응답 대기 — 삭제 응답이 올 때 "그 시점의 현재 선택"으로 판정해야 한다.
 *
 * 결함은 두 갈래다.
 * 1) 캔버스 경로(테스트 1·2): 응답 핸들러가 확인 누른 렌더에 잡힌 modelSelected 클로저(값 A)와
 *    비교해 늘 참이 되어, 응답 대기 중 다른 요소(B)를 골랐어도 그 선택까지 지웠다(WD-1355가
 *    인스펙터 삭제에 이미 막은 것과 같은 원인, 캔버스 경로는 그대로 노출).
 * 2) 인스펙터 경로(테스트 3·4): 인스펙터 성공 핸들러의 무조건 restoreFocusRef.focus() 가
 *    응답 대기 중 골라 입력 중인 B 의 초점을 「타입 추가」로 빼앗았다.
 * 이 스펙은 네 삭제 경로 각각을, 응답을 시험이 풀어 줄 때까지 붙잡아 "대기 중 다른 요소 고르기"를
 * 실제로 재현한 뒤 선택과 초점이 남는지 증명한다.
 *
 * 공통 준비는 ontology-canvas.spec.ts와 같은 헬퍼를 이 파일 안에 둔다(브리프 Step 1). 노드·엣지
 * 선택은 cytoscape emit('tap')으로 label을 지목한다 — 숫자 id 하드코딩 금지(원칙).
 */

// "수정 모드"를 켜고 3-pane 편집기가 뜨는지 확인한다 — ontology-canvas.spec.ts의 enterEditMode와
// 같은 순서(캔버스 렌더 확인 → 토글 클릭 → 인스펙터 확인). 이 파일은 마우스 좌표를 쓰지 않으므로
// 거기의 waitForCanvasIdle(뷰포트 안정 대기)은 필요 없다.
async function enterEditMode(page: Page) {
  await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');
  await page.getByRole('button', { name: '수정 모드' }).click();
  await expect(page.getByTestId('model-inspector')).toBeVisible();
}

// cy 노드의 label(타입 이름)로 tap 이벤트를 쏜다 — 실제 마우스 클릭 대신 emit으로 선택을 만든다.
async function selectNodeByLabel(page: Page, label: string) {
  await page.evaluate((lbl) => {
    (window as unknown as { __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
      .nodes(`[label = "${lbl}"]`)
      .emit('tap');
  }, label);
}

// 위와 대칭 — 엣지 label로 tap 이벤트를 쏜다.
async function selectEdgeByLabel(page: Page, label: string) {
  await page.evaluate((lbl) => {
    (window as unknown as { __ontologySchemaCy: { edges(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
      .edges(`[label = "${lbl}"]`)
      .emit('tap');
  }, label);
}

// 관계 id를 label로 파생한다 — DELETE URL에 숫자 id를 하드코딩하지 않는다는 원칙(ontology-canvas.spec.ts와 동일).
async function edgeRelationId(page: Page, label: string): Promise<number> {
  return page.evaluate(
    (lbl) =>
      Number(
        (window as unknown as { __ontologySchemaCy: { edges(sel: string): { data(k: string): unknown } } })
          .__ontologySchemaCy.edges(`[label = "${lbl}"]`).data('relationId'),
      ),
    label,
  );
}

// 캔버스 엣지 수 — 응답 처리가 실제로 끝났는지(스키마 캐시가 갱신돼 엣지가 지워졌는지)를 관측하는 데 쓴다.
const getEdgeCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { __ontologySchemaCy: { edges(): { length: number } } }).__ontologySchemaCy.edges().length);

test.describe('캔버스 삭제 응답 대기 — 응답 시점의 현재 선택(WD-1376)', () => {
  test('캔버스 타입 삭제 응답을 기다리는 사이 다른 타입을 고르면 응답 후에도 그 선택이 남는다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await enterEditMode(page);

    // Building(id=2)을 캔버스에서 골라 Delete → 확인 다이얼로그까지 연다(브리프 Step 1~2).
    await selectNodeByLabel(page, 'Building');
    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('entity-delete-confirm')).toBeVisible();

    // 응답을 먼저 등록한 뒤 같은 pathname 을 나중에 붙잡기 등록 — 나중에 등록한 route가 먼저 받으므로
    // release() 시 fallback으로 아래 mockApi 응답이 흘러간다(브리프 Step 3).
    await mockApi(page, 'DELETE', '/api/v1/ontology/1/entity-types/2', createEntityTypeDeletion([1, 4]));
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types/2', 'DELETE');

    await page.getByTestId('entity-delete-confirm').click();
    // 요청이 실제로 붙잡혔는지 확인한 뒤에 다음 조작을 한다(즉시 단언은 응답이 먼저 풀릴 수 있다).
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);

    // 응답 대기 중 outline에서 다른 타입(Incident)을 고른다 — 이 선택이 응답 후에도 남아야 한다(브리프 Step 5).
    await page.getByTestId('outline-entity-1').click();

    held.release();

    // 응답 "처리"가 끝났는지 스키마 캐시 갱신(엔티티 제거 → 노드 수 6→5)으로 관측한 뒤 단언한다 —
    // 응답 도착 직후·처리 전의 순간에 단언하면 결함이 반영되기 전 상태로 통과해 버릴 수 있다.
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');
    // 단언(브리프 Step 7): 선택이 Incident에 남아 인스펙터가 그대로 떠 있어야 한다. 고치기 전에는
    // Building 선택이 지워져 entity-inspector가 사라지고 「왼쪽에서 타입 또는 관계를 선택하세요.」가 뜬다.
    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Incident');
  });

  test('캔버스 관계 삭제 응답을 기다리는 사이 다른 요소를 고르면 응답 후에도 그 선택이 남는다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await enterEditMode(page);

    // OCCURRED_AT 엣지를 골라 Delete → 확인(alertdialog)까지 연다(브리프 Step 1~2).
    await selectEdgeByLabel(page, 'OCCURRED_AT');
    await expect(page.getByTestId('relation-inspector')).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(page.getByRole('alertdialog')).toBeVisible();

    // 관계 id는 label로 파생한다 — 하드코딩 금지(브리프 Step 3). mockApi 먼저, holdRequests 나중 등록.
    const relationId = await edgeRelationId(page, 'OCCURRED_AT');
    await mockApi(page, 'DELETE', `/api/v1/ontology/1/relations/${relationId}`, createVersionOnly());
    const held = await holdRequests(page, `/api/v1/ontology/1/relations/${relationId}`, 'DELETE');

    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);

    // 응답 대기 중 outline의 다른 요소(Cause)를 고른다(브리프 Step 5).
    await page.getByTestId('outline-entity-3').click();

    held.release();

    // 위 테스트와 같은 이유로 응답 처리(엣지 제거 → 엣지 수 6→5)가 끝난 뒤에 단언한다.
    await expect.poll(() => getEdgeCount(page)).toBe(5);
    // 단언(브리프 Step 7): relation-inspector가 아니고 entity-inspector가 Cause를 보여야 한다.
    // 고치기 전에는 선택이 풀려 인스펙터가 빈 안내 문구로 돌아간다.
    await expect(page.getByTestId('relation-inspector')).toHaveCount(0);
    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Cause');
  });
});

test.describe('인스펙터 삭제 응답 대기 — 응답 시점의 초점(WD-1376)', () => {
  test('인스펙터 타입 삭제 응답을 기다리는 사이 다른 타입을 골라 입력하면 초점이 그 입력에 남는다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await enterEditMode(page);

    // Building(id=2)을 선택한 뒤 인스펙터의 "타입 삭제" 트리거로 확인 창을 연다(브리프 Step 1 —
    // 준비 상태는 테스트 1과 같으나, 이 테스트가 겨냥하는 결함은 EntityInspector의 성공 핸들러라
    // 캔버스 Delete 키 경로(부모의 조건부 복귀, Task 1에서 수정됨)가 아니라 트리거 기반 인스턴스의
    // onConfirm을 밟아야 한다). 확인 창을 연 뒤에 응답 모킹·붙잡기를 등록한다(브리프 Step 2).
    await selectNodeByLabel(page, 'Building');
    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await page.getByTestId('entity-delete-trigger').click();
    await expect(page.getByTestId('entity-delete-confirm')).toBeVisible();

    await mockApi(page, 'DELETE', '/api/v1/ontology/1/entity-types/2', createEntityTypeDeletion([1, 4]));
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types/2', 'DELETE');

    await page.getByTestId('entity-delete-confirm').click();
    // 요청이 실제로 붙잡혔는지 확인한 뒤에 다음 조작을 한다(테스트 1과 같은 이유).
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);

    // 응답 대기 중 outline에서 다른 타입(Incident)을 고르고 그 타입 이름 입력에 초점을 준 뒤 입력한다
    // (브리프 Step 4).
    await page.getByTestId('outline-entity-1').click();
    const nameInput = page.getByLabel('타입 이름');
    // 지연 렌더(useDeferredValue)로 새 인스펙터(Incident)가 그려진 뒤에 초점을 준다 — 인스펙터
    // 본문의 일시 inert(inspectorPending)가 아직 켜 있는 동안의 focus()는 조용히 실패한다.
    await expect(nameInput).toHaveValue('Incident');
    await nameInput.focus();
    await page.keyboard.type('임시');
    await expect(nameInput).toBeFocused();

    held.release();

    // 응답 처리(엔티티 제거 → 노드 수 6→5)가 끝난 뒤에 단언한다 — 처리 전 단언이면 결함이
    // 드러나기 전 상태로 통과해 버린다(테스트 1과 같은 이유, 브리프 Step 6).
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');
    // 단언: 고치기 전에는 응답 핸들러가 무조건 restoreFocusRef.focus() 를 불러 「타입 추가」로
    // 초점이 빠져 toBeFocused() 가 FAIL 이어야 한다.
    await expect(nameInput).toBeFocused();
    await expect(nameInput).toHaveValue('Incident임시');
  });

  test('인스펙터 관계 삭제 응답을 기다리는 사이 다른 요소를 고르면 초점이 그 입력에 남는다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await enterEditMode(page);

    // OCCURRED_AT 엣지를 고른 뒤 인스펙터의 "관계 삭제" 트리거로 확인(alertdialog)을 연다
    // (브리프 Step 1 — RelationInspector의 성공 핸들러를 밟기 위한 트리거 기반 인스턴스).
    await selectEdgeByLabel(page, 'OCCURRED_AT');
    await expect(page.getByTestId('relation-inspector')).toBeVisible();
    await page.getByTestId('relation-delete-trigger').click();
    await expect(page.getByRole('alertdialog')).toBeVisible();

    // 관계 id는 label로 파생한다 — 하드코딩 금지(테스트 2와 동일). mockApi 먼저, holdRequests 나중 등록.
    const relationId = await edgeRelationId(page, 'OCCURRED_AT');
    await mockApi(page, 'DELETE', `/api/v1/ontology/1/relations/${relationId}`, createVersionOnly());
    const held = await holdRequests(page, `/api/v1/ontology/1/relations/${relationId}`, 'DELETE');

    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);

    // 응답 대기 중 outline의 다른 요소(Equipment)를 고르고 타입 이름 입력에 초점을 준 뒤 입력한다
    // (브리프 Step 4).
    await page.getByTestId('outline-entity-5').click();
    const nameInput = page.getByLabel('타입 이름');
    // 위 테스트와 같은 이유로 지연 렌더가 새 인스펙터를 그린 뒤에 초점을 준다.
    await expect(nameInput).toHaveValue('Equipment');
    await nameInput.focus();
    await page.keyboard.type('임시');
    await expect(nameInput).toBeFocused();

    held.release();

    // 위 테스트와 같은 이유로 응답 처리(엣지 제거 → 엣지 수 6→5)가 끝난 뒤에 단언한다(브리프 Step 6).
    await expect.poll(() => getEdgeCount(page)).toBe(5);
    // 단언: 고치기 전에는 RelationInspector 의 무조건 focus() 로 초점이 빠져 FAIL 이어야 한다.
    await expect(nameInput).toBeFocused();
    await expect(nameInput).toHaveValue('Equipment임시');
  });
});
