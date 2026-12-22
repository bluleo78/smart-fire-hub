import type { Page } from '@playwright/test';

import { createEntityTypeDeletion, createVersionOnly } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdRequests } from '../../fixtures/hold-api';
import { waitForSchemaCanvas } from '../../fixtures/schema-canvas';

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
 * 리뷰 후속(PR #1765 머지 후 지적 5건 중 ②·③)도 같은 재현으로 증명한다.
 * ② 타입 삭제는 서버가 그 타입의 관계(FK CASCADE)도 함께 지운다 — 기다리는 사이 그 관계를 골랐으면
 *    선택이 남아 「선택한 요소를 찾을 수 없습니다」 와 <body> 초점으로 남는다(테스트 5).
 * ③ 지운 요소가 그대로 선택돼 있어도 기다리는 사이 초점을 인스펙터 밖으로 옮겼으면 「타입 추가」로
 *    빼앗지 않는다(테스트 6).
 * 그 뒤 자체 리뷰(3단계)가 같은 재현 방식으로 더 잡은 두 갈래:
 * C-1 초점이 "곧 지워질 아웃라인 줄" 처럼 아직 살아 있고 인스펙터 밖에 있으면 위 ③ 의 프리 체크가
 *     놓쳐, 선택이 풀리며 줄이 사라질 때 초점이 <body>로 떨어진다 → 복구 가드(테스트 7).
 *     같은 유실이 "지운 요소가 지금 선택이 아님"(조기 return) 경로에서도 난다 — 그 경로에선 선택을
 *     풀지도 않으니 줄만 스키마 캐시에서 빠진다 → 감시를 조기 return 앞으로 옮긴 까닭(테스트 9).
 * I-② ② 의 재현은 캔버스 Delete 키 경로뿐이었다 — 인스펙터의 「타입 삭제」 트리거 경로(트리거 자신의
 *     성공 핸들러가 관계 id 를 넘기는지도 함께)는 무검증이었다(테스트 8).
 *
 * 공통 준비는 ontology-canvas.spec.ts와 같은 헬퍼를 이 파일 안에 둔다(브리프 Step 1). 노드·엣지
 * 선택은 cytoscape emit('tap')으로 label을 지목한다 — 숫자 id 하드코딩 금지(원칙).
 */

// "수정 모드"를 켜고 3-pane 편집기가 뜨는지 확인한다 — ontology-canvas.spec.ts의 enterEditMode와
// 같은 순서(캔버스 렌더 확인 → 토글 클릭 → 인스펙터 확인). 이 파일은 마우스 좌표를 쓰지 않으므로
// 거기의 waitForCanvasIdle(뷰포트 안정 대기)은 필요 없다.
async function enterEditMode(page: Page) {
  await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');
  await waitForSchemaCanvas(page);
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

test.describe('캔버스 삭제 응답 대기 — 응답 시점의 현재 선택(WD-1376) @input', () => {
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

test.describe('인스펙터 삭제 응답 대기 — 응답 시점의 초점(WD-1376) @input', () => {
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

// PR #1765 리뷰 후속 ②·③ — 머지한 뒤 같은 이슈에서 고치는 경계 상황(위 네 테스트와 같은 재현 방법).
test.describe('리뷰 후속 — 함께 지워진 관계와 인스펙터 밖 초점(WD-1376) @input', () => {
  test('캔버스 타입 삭제 응답을 기다리는 사이 함께 지워질 관계를 고르면 응답 후 그 선택도 풀린다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await enterEditMode(page);

    // Building(id=2) 삭제를 캔버스에서 요청한다 — 서버는 Building 과 걸린 관계(OCCURRED_AT id=1,
    // HAS_EQUIPMENT id=4)도 함께 지운다(DELETE 응답의 deletedRelationIds).
    await selectNodeByLabel(page, 'Building');
    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('entity-delete-confirm')).toBeVisible();

    await mockApi(page, 'DELETE', '/api/v1/ontology/1/entity-types/2', createEntityTypeDeletion([1, 4]));
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types/2', 'DELETE');

    await page.getByTestId('entity-delete-confirm').click();
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);

    // 응답 대기 중 Building 과 걸린 관계(OCCURRED_AT — deletedRelationIds 에 들어 있다)를 고른다.
    await selectEdgeByLabel(page, 'OCCURRED_AT');
    await expect(page.getByTestId('relation-inspector')).toBeVisible();

    held.release();

    // 응답 처리(타입 1개 + 관계 2개 제거 → 노드 6→5, 엣지 6→4)가 끝난 뒤에 단언한다(테스트 1과 같은 이유).
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');
    await expect.poll(() => getEdgeCount(page)).toBe(4);
    // 단언: 고치기 전에는 선택이 남아 「선택한 요소를 찾을 수 없습니다」 가 뜬다.
    await expect(page.getByText('선택한 요소를 찾을 수 없습니다.')).toHaveCount(0);
    await expect(page.getByTestId('relation-inspector')).toHaveCount(0);
  });

  test('인스펙터 타입 삭제 응답을 기다리는 사이 초점을 인스펙터 밖으로 옮기면 그 자리에 남는다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await enterEditMode(page);

    await selectNodeByLabel(page, 'Building');
    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await page.getByTestId('entity-delete-trigger').click();
    await expect(page.getByTestId('entity-delete-confirm')).toBeVisible();

    await mockApi(page, 'DELETE', '/api/v1/ontology/1/entity-types/2', createEntityTypeDeletion([1, 4]));
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types/2', 'DELETE');

    await page.getByTestId('entity-delete-confirm').click();
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);

    // 확인 창이 닫히고(닫힘 애니메이션 끝 — Radix 의 트리거 복귀가 끝난 뒤) 아웃라인 검색 입력으로
    // 초점을 옮긴다 — 인스펙터 밖의 다른 자리로 옮긴 경우다(리뷰 후속 ③).
    await expect(page.getByTestId('entity-delete-confirm')).toHaveCount(0);
    const outsideInput = page.getByTestId('model-outline').getByLabel('타입 검색');
    await outsideInput.focus();
    await expect(outsideInput).toBeFocused();

    held.release();

    // 응답 처리가 끝난 뒤 단언한다(테스트 1과 같은 이유).
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');
    // 단언: 고치기 전에는 clearModelSelection 이 무조건 「타입 추가」로 초점을 옮겨 FAIL 이어야 한다.
    // 선택은 지워지되(인스펙터가 물러나도) 사용자가 옮겨 둔 초점은 그대로 남아야 한다.
    await expect(outsideInput).toBeFocused();
    // 선택까지 함께 풀렸는지(리뷰 후속 N-2) — 지운 Building 이 그대로 선택으로 남아 있으면
    // 인스펙터가 「선택한 요소를 찾을 수 없습니다」 를 보인다. 초점만 뺏지 않고 선택도 정리돼야 한다.
    await expect(page.getByTestId('entity-inspector')).toHaveCount(0);
    await expect(page.getByText('선택한 요소를 찾을 수 없습니다.')).toHaveCount(0);
    await expect(page.getByText('왼쪽에서 타입 또는 관계를 선택하세요.')).toBeVisible();
  });

  test('삭제 응답을 기다리는 사이 지워질 타입 자신의 아웃라인 줄에 초점을 두면 응답 후 초점이 몸통으로 떨어지지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await enterEditMode(page);

    // Building(id=2) 삭제를 캔버스 Delete 키로 요청한다(테스트 1과 같은 준비).
    await selectNodeByLabel(page, 'Building');
    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('entity-delete-confirm')).toBeVisible();

    await mockApi(page, 'DELETE', '/api/v1/ontology/1/entity-types/2', createEntityTypeDeletion([1, 4]));
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types/2', 'DELETE');

    await page.getByTestId('entity-delete-confirm').click();
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);

    // 확인 창이 완전히 닫힌 뒤(Radix 의 트리거 초점 복귀가 끝난 뒤) 지워질 타입 자신의 아웃라인 줄을
    // 클릭해 초점을 둔다 — 리뷰 후속 C-1: 이 자리는 인스펙터 밖이면서(프리 체크가 놓친다) 응답이 오면
    // 스키마에서 같이 사라지는 "곧 지워질 자리"다. 고치기 전에는 줄이 빠지며 초점이 <body>로 떨어진다.
    await expect(page.getByTestId('entity-delete-confirm')).toHaveCount(0);
    await page.getByTestId('outline-entity-2').click();
    await expect(page.getByTestId('outline-entity-2')).toBeFocused();

    held.release();

    // 응답 처리(노드 6→5)가 끝나며 아웃라인 줄도 함께 사라진 뒤에 단언한다(테스트 1과 같은 이유).
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');
    await expect(page.getByTestId('outline-entity-2')).toHaveCount(0);
    // 단언: 떨어진 초점을 복구 가드가 편집기 복귀 대상(「타입 추가」)으로 되돌렸어야 한다.
    // 몸통(document.body)에 남아 있으면 FAIL — #328 류 키보드 사용자 초점 유실 그대로다.
    await expect(page.getByRole('button', { name: '타입 추가' })).toBeFocused();
  });

  test('인스펙터 「타입 삭제」 트리거로 요청하고 기다리는 사이 함께 지워질 관계를 고르면 응답 후 그 선택도 풀린다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await enterEditMode(page);

    // 테스트 5와 같은 재현이나, 요청이 인스펙터의 트리거 경로(EntityInspector 성공 핸들러 →
    // onDeleted(…, deletedRelationIds))를 밟도록 한다(리뷰 후속 I-② — 캔버스 Delete 키 경로만
    // 검증돼 있어 트리거 경로의 관계 id 전달은 무검증이었다).
    await selectNodeByLabel(page, 'Building');
    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await page.getByTestId('entity-delete-trigger').click();
    await expect(page.getByTestId('entity-delete-confirm')).toBeVisible();

    await mockApi(page, 'DELETE', '/api/v1/ontology/1/entity-types/2', createEntityTypeDeletion([1, 4]));
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types/2', 'DELETE');

    await page.getByTestId('entity-delete-confirm').click();
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);

    // 응답 대기 중 Building 과 걸린 관계(OCCURRED_AT — deletedRelationIds 에 들어 있다)를 고른다.
    await selectEdgeByLabel(page, 'OCCURRED_AT');
    await expect(page.getByTestId('relation-inspector')).toBeVisible();

    held.release();

    // 응답 처리(노드 6→5, 엣지 6→4)가 끝난 뒤에 단언한다(테스트 1과 같은 이유).
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');
    await expect.poll(() => getEdgeCount(page)).toBe(4);
    // 단언: 고치기 전에는 트리거 경로가 관계 id 를 넘기지 않아(또는 선택을 비교하지 않아) 선택이 남아
    // 「선택한 요소를 찾을 수 없습니다」 가 뜬다. 관계·타입 둘 다 선택이 풀려야 한다.
    await expect(page.getByText('선택한 요소를 찾을 수 없습니다.')).toHaveCount(0);
    await expect(page.getByTestId('relation-inspector')).toHaveCount(0);
    await expect(page.getByTestId('entity-inspector')).toHaveCount(0);
    await expect(page.getByText('왼쪽에서 타입 또는 관계를 선택하세요.')).toBeVisible();
  });

  test('지운 요소가 지금 선택이 아닐 때 초점만 그 요소의 아웃라인 줄에 있어도 응답 후 초점이 몸통으로 떨어지지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await enterEditMode(page);

    // Building(id=2) 삭제를 캔버스 Delete 키로 요청한다(테스트 1과 같은 준비).
    await selectNodeByLabel(page, 'Building');
    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('entity-delete-confirm')).toBeVisible();

    await mockApi(page, 'DELETE', '/api/v1/ontology/1/entity-types/2', createEntityTypeDeletion([1, 4]));
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types/2', 'DELETE');

    await page.getByTestId('entity-delete-confirm').click();
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);

    // 응답 대기 중 선택을 다른 타입(Incident)으로 옮긴다 — 지운 Building 은 "지금 선택"이 아니게 되어
    // 성공 핸들러가 조기 return 하는 경로다(선택 해제·프리 체크 초점 복귀 둘 다 건너뛴다).
    await page.getByTestId('outline-entity-1').click();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Incident');

    // 그 뒤 초점만 지워질 Building 의 아웃라인 줄로 옮긴다 — 클릭이 아니라 focus() 라서 선택은 옮겨가지
    // 않는다(키보드 사용자가 Tab 으로 표만 건너뛴 상황). 줄은 응답과 함께 스키마 캐시에서 빠져 사라진다.
    await page.getByTestId('outline-entity-2').focus();
    await expect(page.getByTestId('outline-entity-2')).toBeFocused();

    held.release();

    // 응답 처리(노드 6→5)와 아웃라인 줄 제거가 끝난 뒤에 단언한다(테스트 1과 같은 이유).
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');
    await expect(page.getByTestId('outline-entity-2')).toHaveCount(0);
    // 단언 1: 조기 return 경로에서도 초점 유실은 복구돼야 한다 — 감시를 return 앞으로 옮기기 전에는
    // 여기서 <body>에 남아 FAIL 이다(테스트 7과 다른 경로의 같은 결함).
    await expect(page.getByRole('button', { name: '타입 추가' })).toBeFocused();
    // 단언 2: 지운 요소가 선택이 아니었으므로 Incident 선택은 그대로 남아야 한다(본문 기대 그대로).
    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Incident');
  });
});

// PR #1777 검토 반려(수정 요청 1건) — 복구 가드(restoreEditorFocusIfDropped)가 감시를 거는 순간
// 이미 떨어진 초점까지 「타입 추가」로 되돌려선 안 된다(WD-1376 리뷰 지적 1). 캔버스 tap 은 DOM 초점을
// 옮기지 않아 캔버스 작업 중 초점은 거의 늘 <body> 이고, 그 상태에서 감시가 되돌리면 방금 고른 요소를
// 방해한다 — Space·Enter 는 새 타입 폼을 연다. 살아 있는 초점이 떨어진 때(테스트 7·9)에만 개입해야 한다.
test.describe('리뷰 반려 — 초점 감시는 살아 있는 초점에서만 개입한다(WD-1376) @input', () => {
  test('초점 <body> 상태에서 다른 요소를 탭하고 응답이 오면 초점이 「타입 추가」로 옮겨지지 않고 그 요소의 Delete 가 듣는다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await enterEditMode(page);

    // 관계 OCCURRED_AT 를 캔버스에서 골라 Delete → 확인(alertdialog)까지 연다(테스트 2와 같은 준비).
    await selectEdgeByLabel(page, 'OCCURRED_AT');
    await expect(page.getByTestId('relation-inspector')).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(page.getByRole('alertdialog')).toBeVisible();

    // 관계 id 는 label 로 파생한다 — 하드코딩 금지(테스트 2와 같음).
    const relationId = await edgeRelationId(page, 'OCCURRED_AT');
    await mockApi(page, 'DELETE', `/api/v1/ontology/1/relations/${relationId}`, createVersionOnly());
    const held = await holdRequests(page, `/api/v1/ontology/1/relations/${relationId}`, 'DELETE');

    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);

    // 확인 창이 닫히며 Radix 가 초점을 열기 전 자리(「수정 모드」 토글, 없으면 복귀 대상 「타입 추가」)로
    // 되돌린다 — 그 복귀가 끝난 것을 초점이 그 자리에 오는 것으로 기다린 뒤에 비운다. 복귀가 끝나기 전에
    // 비우면 뒤에 오는 복귀가 덮어써 초점이 <body> 가 아닌 채 남아 이 테스트의 전제가 깨진다(실측 흔들림).
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return false;
          const name = (el.getAttribute('aria-label') || el.textContent || '').trim();
          return name === '수정 모드' || name === '타입 추가';
        }),
      )
      .toBe(true);
    // 캔버스를 눌러도 DOM 초점은 옮겨지지 않는다 — 초점을 비워 그 상태(리뷰 지적 1 의 전제)를 만든다.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    // 응답 대기 중 캔버스에서 타입 Incident 를 탭한다 — 선택만 Incident 로 바뀌고 초점은 그대로 <body>.
    await selectNodeByLabel(page, 'Incident');
    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);

    held.release();

    // 응답 처리(엣지 6→5)가 끝난 뒤 복구 가드의 rAF 가 돌 시간을 준다 — 자동 재시도가 그 사이를
    // 가리지 않게 하려는 것(ontology-canvas.spec.ts 와 같은 이유). 그 뒤 단정한다.
    await expect.poll(() => getEdgeCount(page)).toBe(5);
    await expect(page.getByLabel('타입 이름')).toHaveValue('Incident');
    await page.waitForTimeout(300);
    // 초점이 「타입 추가」 버튼으로 옮겨가지 않아야 한다 — 고치기 전에는 감시가 첫 프레임에
    // 「이미 떨어진 초점」으로 잡아 그 버튼으로 되돌린다. 존재 확인을 먼저 해 단정이 빈 목록으로
    // 통과하지 않게 한다.
    const addTypeButton = page.getByRole('button', { name: '타입 추가' });
    await expect(addTypeButton).toBeVisible();
    await expect(addTypeButton).not.toBeFocused();

    // 방금 고른 Incident 의 Delete 가 그대로 듣는다 — 위 단정과 함께 리뷰 지적 1이 만드는 결과
    // (초점이 「타입 추가」에 머물러 Space·Enter 가 새 타입 폼을 여는 자리)를 함께 잡는다.
    await page.keyboard.press('Delete');
    await expect(page.getByRole('alertdialog')).toContainText('Incident 타입 삭제');
  });
});
