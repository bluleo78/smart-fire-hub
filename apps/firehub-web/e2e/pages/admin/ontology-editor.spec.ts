import type { Locator, Page } from '@playwright/test';

import { createOntologySummaries } from '../../factories/mapping.factory';
import {
  createEntityTypeMutation,
  createOntologyGraph,
  createOntologySchema,
  createPropertyMutation,
  createRelationMutation,
  createVersionOnly,
} from '../../factories/ontology.factory';
import { mockOntologyGraph, setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit'; // WD-903: 첫 진입 직후 클릭은 대상이 보일 때까지 먼저 기다린다
import { waitTwoFrames } from '../../fixtures/frames';
import { expectMinHitTarget } from '../../fixtures/hit-target';
import { expectSingleHeldRequest, holdApi, holdRequests, submitAndRetryWhilePending } from '../../fixtures/hold-api';
import { expectWrapped } from '../../fixtures/long-name-layout';
import { waitForSchemaCanvas } from '../../fixtures/schema-canvas';

/**
 * 지식 모델 화면을 열고 「지식 모델 선택」 콤보박스(목록이 도착해야 그려진다)를 기다린다.
 * 비관리자도 콤보박스는 보인다. 목록을 붙잡거나 비우는 테스트는 상자가 끝내 안 뜨므로 쓰지 않는다.
 */
async function openModel(page: Page): Promise<void> {
  await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '지식 모델 선택' }));
}

/**
 * 지식 모델 화면을 열고 「수정 모드」를 눌러 편집 모드로 들어간다. 이 버튼은 목록과 스키마 응답이 모두 있어야
 * 그려지므로 콤보박스가 아니라 버튼 자체를 기다린다. 끄기 등에 다시 쓰도록 토글 locator 를 돌려준다.
 */
async function openEditMode(page: Page): Promise<Locator> {
  const toggle = page.getByRole('button', { name: '수정 모드' });
  await gotoUntilReady(page, '/knowledge-graph/model', toggle);
  await toggle.click();
  return toggle;
}

/**
 * 캔버스 노드를 마우스로 누른 것과 같게 만든다 — cytoscape 는 누를 때 지금 초점을 blur 하고(blurActiveDomElement) 노드는
 * 초점을 받지 않으므로 초점이 body 에 남는다. tap 이벤트만 흘리면 blur 가 빠져 실제 누름과 달라진다(WD-1988).
 */
async function pressCanvasNode(page: Page, label: string): Promise<void> {
  await page.evaluate((name) => {
    (document.activeElement as HTMLElement | null)?.blur();
    (window as unknown as { __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
      .nodes(`[label = "${name}"]`)
      .emit('tap');
  }, label);
}

/**
 * 온톨로지 1의 타입 하나를 공백 없는 100자 영문 이름(서버 상한)으로 바꿔 돌려준다(나중 등록이 앞선다). 한글은 글자 사이에서
 * 저절로 꺾여 회귀를 못 잡는다. 관계의 주어·목적어도 같은 이름으로 맞춰 관계 목록·삭제 영향 목록의 넘침까지 볼 수 있다.
 */
async function mockLongTypeName(page: Page, entityId: number): Promise<string> {
  const longName = 'A'.repeat(100);
  const schema = createOntologySchema();
  const oldName = schema.entities.find((e) => e.id === entityId)!.type;
  const rename = (n: string) => (n === oldName ? longName : n);
  await mockApi(page, 'GET', '/api/v1/ontology/1', {
    ...schema,
    entities: schema.entities.map((e) => (e.id === entityId ? { ...e, type: longName } : e)),
    relations: schema.relations.map((r) => ({ ...r, subject: rename(r.subject), object: rename(r.object) })),
  });
  return longName;
}

/**
 * 요소 단위 지식 모델 편집기(S2) — 편집 모드 셸(모드 토글 + 아웃라인 + 캔버스 + 인스펙터 자리) E2E.
 * 전체 문서를 왕복시키던 모달(OntologyEditDialog, "편집" 버튼)은 Task 6에서 제거됐다 — "수정 모드"
 * 버튼이 유일한 편집 진입점이다(라벨은 "편집"을 포함하지 않는다 — Playwright getByRole 이름 매칭이
 * 부분 일치라, 과거 모달의 "편집" 버튼과 공존하던 시절 strict mode 충돌을 피하려고 붙인 이름을
 * 하위 호환을 위해 유지한다).
 * 인스펙터(EntityInspector/RelationInspector)는 Task 4/5가 채운다 — 여기서는 껍데기(3-pane 등장,
 * 선택 동기화)만 검증한다.
 */
test.describe('지식 모델 요소 편집기 — 모드 셸', () => {
  test('편집 모드에서 캔버스 노드 선택이 아웃라인 선택과 동기화된다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await waitForSchemaCanvas(page);

    // 아웃라인 클릭(Building, entity id=2) → 캔버스가 같은 노드를 :selected로 표시한다.
    // (리뷰 IMP-6) click() 직후 바로 page.evaluate로 읽으면 React 리렌더 + 선택 effect 완료를 기다리지
    // 않는 한 번짜리 읽기라 flake가 난다 — 재시도하는 expect(...).toContainText로 먼저 상태 반영을
    // 게이트한 다음에 evaluate한다.
    await page.getByTestId('outline-entity-2').click();
    // (Task 4) EntityInspector가 채워지면서 "타입 #2 선택됨" 플레이스홀더가 실제 편집 폼으로
    // 바뀌었다 — 인스펙터가 올바른 엔티티(Building)를 로드했는지는 타입 이름 필드값으로 확인한다.
    await expect(page.getByLabel('타입 이름')).toHaveValue('Building');
    // 캔버스 노드 id는 이제 타입 이름이 아니라 entityTypeId다(S3 Task 1) — 그 id 값 자체는 fixture의
    // 엔티티 배열 순서에 우연히 결합된 구현 디테일이라, 여기서 검증하려는 건 "선택 동기화가 되는가"이지
    // "id가 몇인가"가 아니다. 그래서 id 대신 사람이 읽는 label(타입 이름)로 단언한다 — id 스킴이 다시
    // 바뀌어도 이 단언은 그대로 살아남는다.
    const selectedNodeLabels = await page.evaluate(() => {
      const cy = (window as unknown as { __ontologySchemaCy?: { $(sel: string): { map<T>(fn: (e: { data(k: string): unknown }) => T): T[] } } })
        .__ontologySchemaCy;
      return cy ? cy.$(':selected').map((e) => e.data('label')) : [];
    });
    expect(selectedNodeLabels).toEqual(['Building']);

    // 반대 방향: 캔버스에서 다른 타입(Cause, id=3)을 탭 → 아웃라인의 선택 표시가 그쪽으로 옮겨간다.
    // 셀렉터도 id가 아니라 label 속성으로 노드를 찾는다 — 같은 이유(fixture id 결합 회피).
    await page.evaluate(() => {
      (window as unknown as { __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
        .nodes('[label = "Cause"]')
        .emit('tap');
    });
    await expect(page.getByTestId('outline-entity-3')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('outline-entity-2')).not.toHaveAttribute('aria-current', 'true');
    await expect(page.getByLabel('타입 이름')).toHaveValue('Cause');
  });

  // WD-1355: 인스펙터는 선택의 지연 값(useDeferredValue)으로 그려진다. 인스펙터가 다 그려지기 전에 다음 클릭이 겹쳐도
  // 마지막 선택(C)만 남아야 한다. Playwright click() 은 클릭마다 실행 가능 여부를 기다려 사실상 순차가 되므로,
  // B·C 클릭을 페이지 안 한 작업에서 연달아 보내 B 의 인스펙터 렌더가 끝나기 전에 C 가 겹치게 한다.
  // 클릭 직후(마이크로태스크만 흘린 때) 인스펙터가 아직 A 를 보이며 대기 중(aria-busy)인지도 함께 단언해, 지연 경로를 탄
  // 채로 마지막 선택이 이기는지를 확인한다(지연 렌더가 없으면 중간 단언이 실패한다 — WD-1355 리뷰 후속).
  test('수정 모드에서 인스펙터가 그려지기 전에 타입 B·C 를 겹쳐 클릭하면 인스펙터가 C 의 이름을 보인다 (WD-1355)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);

    await page.getByTestId('outline-entity-1').click();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Incident');

    // 한 작업 안에서 B(Building)·C(Cause)를 연달아 클릭한다 — 그 사이에 지연 렌더가 끼어들 틈이 없다.
    const midway = await page.evaluate(async () => {
      document.querySelector<HTMLElement>('[data-testid="outline-entity-2"]')?.click();
      document.querySelector<HTMLElement>('[data-testid="outline-entity-3"]')?.click();
      await Promise.resolve();
      await Promise.resolve();
      const inspector = document.querySelector('[data-testid="model-inspector-content"]');
      return {
        inspectorBusy: inspector?.getAttribute('aria-busy') ?? null,
        inspectorName: inspector?.querySelector<HTMLInputElement>('input[id^="entity-type-"]')?.value ?? null,
      };
    });
    // 중간 상태: 선택은 이미 C 로 갔지만 인스펙터는 아직 A(Incident)를 보이며 대기 중이다.
    expect(midway).toEqual({ inspectorBusy: 'true', inspectorName: 'Incident' });

    await expect(page.getByLabel('타입 이름')).toHaveValue('Cause');
    await expect(page.getByTestId('outline-entity-3')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('outline-entity-2')).not.toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
  });

  // WD-1355 리뷰 후속: 대기 중 inert 가 인스펙터 안 초점을 body 로 떨어뜨린다. 인스펙터 안에서 선택이 바뀌는 경로
  // (새 타입 폼에서 Enter 로 만들기 → 새 타입 선택)라면 따라잡은 뒤 새 인스펙터의 첫 입력으로 초점이 옮겨 가야 한다.
  test('수정 모드에서 새 타입 폼을 Enter 로 만들면 초점이 새 타입 인스펙터의 이름 칸으로 옮겨 간다 (WD-1355)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '타입 추가' }).click();
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    await mockApi(
      page,
      'POST',
      '/api/v1/ontology/1/entity-types',
      createEntityTypeMutation({ id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }),
    );

    const nameInput = page.getByLabel('타입 이름');
    await nameInput.fill('Sensor');
    await nameInput.press('Enter');

    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await expect(nameInput).toHaveValue('Sensor');
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
    // 초점이 body 에 남지 않고 새 타입 인스펙터의 이름 칸에 있다.
    await expect(nameInput).toBeFocused();
  });

  // WD-1384: 「타입 만들기」 버튼으로 제출해도(버튼은 폼과 함께 사라진다) 초점이 새 인스펙터로 이어진다.
  test('수정 모드에서 「타입 만들기」 버튼으로 만들면 초점이 새 타입 인스펙터의 이름 칸으로 옮겨 간다 (WD-1384)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '타입 추가' }).click();
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    await mockApi(
      page,
      'POST',
      '/api/v1/ontology/1/entity-types',
      createEntityTypeMutation({ id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }),
    );

    await page.getByLabel('타입 이름').fill('Sensor');
    const submit = page.getByRole('button', { name: '타입 만들기' });
    await submit.focus();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('entity-inspector')).toBeVisible();
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.getByLabel('타입 이름')).toBeFocused();
  });

  // WD-1384: 관계 폼의 「관계 만들기」 버튼도 같은 경로다.
  test('수정 모드에서 「관계 만들기」 버튼으로 만들면 초점이 새 관계 인스펙터의 관계명 칸으로 옮겨 간다 (WD-1384)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '관계 추가' }).click();
    await expect(page.getByTestId('relation-inspector-create')).toBeVisible();
    await mockApi(
      page,
      'POST',
      '/api/v1/ontology/1/relations',
      createRelationMutation({ id: 7, subject: 'Damage', relation: 'REQUIRES', object: 'Regulation', description: '', subjectTypeId: 4, objectTypeId: 6 }),
    );

    await page.getByLabel('주어 타입').click();
    await page.getByRole('option', { name: 'Damage' }).click();
    await page.getByLabel('목적어 타입').click();
    await page.getByRole('option', { name: 'Regulation' }).click();
    await page.getByLabel('관계명').fill('REQUIRES');
    const submit = page.getByRole('button', { name: '관계 만들기' });
    await submit.focus();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('relation-inspector')).toBeVisible();
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
    // 관계 편집 폼의 첫 포커스 대상 — 끝점은 읽기 전용 <p> 라 첫 칸은 관계명이다.
    await expect(page.getByLabel('관계명')).toBeFocused();
  });

  // WD-1988 리뷰 후속: 만드는 동안 버튼을 disabled 로 잠그면 누른 초점이 body 로 떨어지고, 실패해도 돌아오지 않았다.
  // 입력칸 Enter 와 같은 제출(requestSubmit)도 요청을 더 보내지 않아야 한다.
  test('「타입 만들기」를 Enter 로 눌러도 초점이 남고 요청은 한 번만 가며, 실패해도 초점이 남는다 (WD-1988)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '타입 추가' }).click();
    const held = await holdApi(page, 'POST', '/api/v1/ontology/1/entity-types', 500, { status: 500, message: '타입 서버 오류' });

    await page.getByLabel('타입 이름').fill('Sensor');
    const submit = page.getByRole('button', { name: '타입 만들기' });
    await submitAndRetryWhilePending(page, submit, submit, held);

    held.release();
    await expect(page.getByText('타입 서버 오류')).toBeVisible();
    await expect(submit).not.toHaveAttribute('aria-disabled');
    await expect(submit).toBeFocused();
  });

  test('「관계 만들기」를 Enter 로 눌러도 초점이 남고 요청은 한 번만 가며, 실패해도 초점이 남는다 (WD-1988)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '관계 추가' }).click();
    const held = await holdApi(page, 'POST', '/api/v1/ontology/1/relations', 500, { status: 500, message: '관계 서버 오류' });

    await page.getByLabel('주어 타입').click();
    await page.getByRole('option', { name: 'Damage' }).click();
    await page.getByLabel('목적어 타입').click();
    await page.getByRole('option', { name: 'Regulation' }).click();
    await page.getByLabel('관계명').fill('REQUIRES');
    const submit = page.getByRole('button', { name: '관계 만들기' });
    await submitAndRetryWhilePending(page, submit, submit, held);

    held.release();
    await expect(page.getByText('관계 서버 오류')).toBeVisible();
    await expect(submit).not.toHaveAttribute('aria-disabled');
    await expect(submit).toBeFocused();
  });

  // 폼은 지연 값으로 뒤따라 그려지므로, 연 뒤 초점이 버튼에 남지 않고 첫 칸으로 가야 한다(WD-2051).
  test('수정 모드에서 키보드로 「타입 추가」를 누르면 초점이 「타입 이름」 칸으로 간다 (WD-2051)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '타입 추가' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    await expect(page.getByLabel('타입 이름')).toBeFocused();
  });

  test('키보드로 「관계 추가」를 누르면 초점이 「주어 타입」으로 간다 (WD-2051)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '관계 추가' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('relation-inspector-create')).toBeVisible();
    await expect(page.getByLabel('주어 타입')).toBeFocused();
    // 초점만 옮긴다 — 콤보박스 목록이 저절로 열리면 안 된다.
    await waitTwoFrames(page);
    await expect(page.getByRole('listbox')).toHaveCount(0);
  });

  // 이미 열린 폼은 다시 그려지지 않으므로, 재클릭도 초점 요청이 처리되는지 따로 고정한다(WD-2051).
  test('열린 폼에서 「타입 추가」를 다시 눌러도 「타입 이름」으로 가고 입력값이 남는다 (WD-2051)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '타입 추가' }).click();
    await page.getByLabel('타입 이름').fill('Sensor');
    await page.getByRole('button', { name: '타입 추가' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('타입 이름')).toBeFocused();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Sensor');
  });

  // 클릭과 초점 이동을 한 작업에서 해야 지연 렌더 전에 사용자가 옮긴 상황이 된다(WD-2051).
  test('폼이 그려지기 전에 검색 칸으로 옮긴 초점은 빼앗지 않는다 (WD-2051)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.evaluate(() => {
      const add = document.querySelector<HTMLElement>('button[aria-label="타입 추가"]')!;
      add.focus();
      add.click();
      document.querySelector<HTMLElement>('input[aria-label="타입 검색"]')!.focus();
    });
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
    await waitTwoFrames(page);
    await expect(page.getByLabel('타입 검색')).toBeFocused();
  });

  // 초점을 받지 않는 클릭(.click())이라 초점은 버튼에 남는다 — 요청한 폼이 아니면 편집 칸으로 옮기지 않아야 한다(WD-2051).
  test('폼을 열자마자 다른 타입을 고르면 초점을 편집 칸으로 옮기지 않는다 (WD-2051)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.evaluate(() => {
      const add = document.querySelector<HTMLElement>('button[aria-label="타입 추가"]')!;
      add.focus();
      add.click();
      document.querySelector<HTMLElement>('[data-testid="outline-entity-2"]')!.click();
    });
    await expect(page.getByLabel('타입 이름')).toHaveValue('Building');
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
    await waitTwoFrames(page);
    await expect(page.getByRole('button', { name: '타입 추가' })).toBeFocused();
  });

  // Enter 를 누르고 있으면 자동 반복이 방금 초점을 받은 칸으로 들어가, 채워 둔 폼이 저절로 제출됐다(WD-2051).
  test('채운 폼에서 「타입 추가」를 Enter 로 누르고 있어도 타입이 저절로 만들어지지 않는다 (WD-2051)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    let created = 0;
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes('/entity-types')) created += 1;
    });
    await page.getByRole('button', { name: '타입 추가' }).click();
    const nameInput = page.getByLabel('타입 이름');
    await nameInput.fill('Sensor');
    await page.getByRole('button', { name: '타입 추가' }).focus();
    await page.keyboard.down('Enter');
    await expect(nameInput).toBeFocused();
    // 떼지 않고 다시 누르면 브라우저가 자동 반복(repeat)으로 보낸다.
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await waitTwoFrames(page);
    expect(created).toBe(0);
    await expect(nameInput).toHaveValue('Sensor');

    // 떼었다가 새로 누른 Enter 는 그대로 제출된다.
    await page.keyboard.press('Enter');
    await expect.poll(() => created).toBe(1);
  });

  test('「관계 추가」를 Enter 로 누르고 있어도 「주어 타입」 목록이 저절로 열리지 않는다 (WD-2051)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '관계 추가' }).focus();
    await page.keyboard.down('Enter');
    const subject = page.getByLabel('주어 타입');
    await expect(subject).toBeFocused();
    const before = await subject.innerText();
    await page.keyboard.down('Enter');
    await waitTwoFrames(page);
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await waitTwoFrames(page);
    await expect(page.getByRole('listbox')).toHaveCount(0);
    expect(await subject.innerText()).toBe(before);
  });

  // WD-1384: 취소하면 폼이 사라지며 초점이 갈 곳 없이 body 로 떨어진다 — 폼을 연 트리거로 돌아가야 한다.
  test('수정 모드에서 새 타입 폼을 취소하면 초점이 「타입 추가」 버튼으로 돌아간다 (WD-1384)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '타입 추가' }).click();
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();

    const cancel = page.getByRole('button', { name: '취소' });
    await cancel.focus();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('entity-inspector-create')).toBeHidden();
    await expect(page.getByRole('button', { name: '타입 추가' })).toBeFocused();
  });

  test('수정 모드에서 새 관계 폼을 취소하면 초점이 「관계 추가」 버튼으로 돌아간다 (WD-1384)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '관계 추가' }).click();
    await expect(page.getByTestId('relation-inspector-create')).toBeVisible();

    const cancel = page.getByRole('button', { name: '취소' });
    await cancel.focus();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('relation-inspector-create')).toBeHidden();
    await expect(page.getByRole('button', { name: '관계 추가' })).toBeFocused();
  });

  // WD-1384: 생성 POST 가 400 으로 실패하면 성공 경로의 대기→소비 사이클이 돌지 않아, 제출 순간
  // rememberInspectorFocus 가 남긴 복구 표식이 다음 대기 사이클까지 살아남을 수 있다(수정은 실패 때
  // 표식을 지우는 onCreateFailed — 리뷰 지적 1). 이 테스트는 그 결과로 다음 선택에서 초점이 인스펙터로
  // 빼앗기지 않는 것을 고정한다 — 초점을 받지 않는 캔버스 노드 경로는 아래 테스트가 따로 잡는다.
  test('수정 모드에서 타입 만들기가 실패해도 다음 선택에서 초점이 인스펙터로 빼앗기지 않는다 (WD-1384)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '타입 추가' }).click();
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    // 실패 응답 — mockApi 는 상태 코드를 options 로 받으므로 ErrorResponse 모양의 본문과 함께 400 으로 모킹한다.
    await mockApi(
      page,
      'POST',
      '/api/v1/ontology/1/entity-types',
      { status: 400, error: 'Bad Request', message: '이미 존재하는 타입 이름입니다.', code: 'ENTITY_TYPE_DUPLICATE' },
      { status: 400 },
    );

    await page.getByLabel('타입 이름').fill('Sensor');
    const submit = page.getByRole('button', { name: '타입 만들기' });
    await submit.focus();
    await page.keyboard.press('Enter');

    // POST 실패가 처리됐다는 신호(실패 토스트)를 먼저 기다려, 그 뒤 단언이 실패 응답 이전 상태를 읽지 않게 한다.
    await expect(page.getByText('이미 존재하는 타입 이름입니다.')).toBeVisible();
    // 실패해도 생성 폼은 그대로이고 새(편집) 인스펙터는 뜨지 않는다 — 모킹한 id=7 타입은 화면에 추가되지 않았다.
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    await expect(page.getByTestId('entity-inspector')).toHaveCount(0);

    // 다음 선택 — 남은 복구 표식이 이때 인스펙터로 초점을 빼앗으면 안 된다.
    await page.getByTestId('outline-entity-1').click();
    await expect(page.getByTestId('outline-entity-1')).toBeFocused();
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
  });

  // WD-1384 리뷰 지적 1: 위 테스트는 아웃라인 행(초점을 받는 버튼)을 눌러 다음 선택을 만들기 때문에
  // 복구 표식이 남아 있어도 isFocusLost() 게이트가 빼앗기를 막는다 — 이 경로는 회귀를 잡지 못한다.
  // 초점을 받지 않는 캔버스 노드를 눌러야, 남은 표식이 인스펙터로 초점을 빼앗는 실제 경로가 드러난다.
  test('수정 모드에서 타입 만들기가 실패한 뒤 캔버스 노드를 눌러도 초점이 인스펙터로 빼앗기지 않는다 (WD-1384)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await waitForSchemaCanvas(page);
    await page.getByRole('button', { name: '타입 추가' }).click();
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    await mockApi(
      page,
      'POST',
      '/api/v1/ontology/1/entity-types',
      { status: 400, error: 'Bad Request', message: '이미 존재하는 타입 이름입니다.', code: 'ENTITY_TYPE_DUPLICATE' },
      { status: 400 },
    );

    await page.getByLabel('타입 이름').fill('Sensor');
    const submit = page.getByRole('button', { name: '타입 만들기' });
    await submit.focus();
    await page.keyboard.press('Enter');
    // 실패 응답이 처리됐다는 신호 — 그 뒤 단언이 실패 이전 상태를 읽지 않게 한다.
    await expect(page.getByText('이미 존재하는 타입 이름입니다.')).toBeVisible();

    // 캔버스 노드 누름(Building) — 초점은 body 에 남는다(노드 자체는 초점을 받지 않는다). 선택이 바뀌며 인스펙터 대기 사이클이 돌고, 표식이 남아 있으면
    // 이 사이클의 소비 effect 가 초점을 인스펙터 첫 편집 칸으로 빼앗는다.
    await pressCanvasNode(page, 'Building');
    // 선택이 실제로 바뀌었다 — 대기 사이클이 돌았다는 뜻이다(인스펙터가 Building 편집 폼으로 갈아치워짐).
    await expect(page.getByTestId('outline-entity-2')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
    // 소비 effect(포커스 복구)는 커밋 뒤 패시브 단계에서 돌므로 두 프레임을 흘려 보낸 뒤 단언한다.
    await waitTwoFrames(page);

    // 초점이 인스펙터(방금 그려진 타입 편집 폼)로 빼앗기지 않았다 — 표식이 남아 있으면 여기서 실패한다.
    await expect(page.getByLabel('타입 이름')).not.toBeFocused();
    const focusInInspector = await page.evaluate(() => {
      const content = document.querySelector('[data-testid="model-inspector-content"]');
      return !!content && content.contains(document.activeElement);
    });
    expect(focusInInspector).toBe(false);
  });

  // 같은 회귀를 관계 생성 폼 쪽에도 고정한다 — onCreateFailed 는 두 폼에 똑같이 물려 있어야 하고,
  // 어느 한쪽의 배선이 빠지면 이 테스트가 막는다(타입 폼만으로는 관계 쪽 plumbing 을 확인할 수 없다).
  test('수정 모드에서 관계 만들기가 실패한 뒤 캔버스 노드를 눌러도 초점이 인스펙터로 빼앗기지 않는다 (WD-1384)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByRole('button', { name: '관계 추가' }).click();
    await expect(page.getByTestId('relation-inspector-create')).toBeVisible();
    await mockApi(
      page,
      'POST',
      '/api/v1/ontology/1/relations',
      { status: 400, error: 'Bad Request', message: '이미 존재하는 관계입니다.', code: 'RELATION_DUPLICATE' },
      { status: 400 },
    );

    await page.getByLabel('주어 타입').click();
    await page.getByRole('option', { name: 'Damage' }).click();
    await page.getByLabel('목적어 타입').click();
    await page.getByRole('option', { name: 'Regulation' }).click();
    await page.getByLabel('관계명').fill('REQUIRES');
    const submit = page.getByRole('button', { name: '관계 만들기' });
    await submit.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('이미 존재하는 관계입니다.')).toBeVisible();

    await pressCanvasNode(page, 'Building');
    await expect(page.getByTestId('outline-entity-2')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
    await waitTwoFrames(page);

    await expect(page.getByLabel('타입 이름')).not.toBeFocused();
    const focusInInspector = await page.evaluate(() => {
      const content = document.querySelector('[data-testid="model-inspector-content"]');
      return !!content && content.contains(document.activeElement);
    });
    expect(focusInInspector).toBe(false);
  });

  // WD-1384 리뷰 후속: 생성 POST 가 응답을 기다리는 동안 캔버스 노드를 누르면, 제출 순간에 남긴 복구
  // 표식이 그 선택의 대기 사이클에서 소비돼 초점을 인스펙터로 빼앗았다(표식을 생성 요청 토큰에 묶어 고침).
  // 위 실패 두 테스트는 응답이 이미 끝난 뒤에 선택하므로 이 경로를 잡지 못한다 — 응답이 붙잡힌 "진행 중"에
  // 선택해야 표식이 남아 있는 순간이 드러난다.
  // WD-1420 뒤로는 진행 중에 고른 선택을 성공 응답이 덮지 않는다 — 응답 뒤에도 Building 선택이 남고
  // 초점도 인스펙터로 빼앗기지 않아야 한다(아웃라인 경로는 아래 WD-1420 테스트가 지킨다).
  test('수정 모드에서 타입 만들기 POST가 진행 중인 동안 캔버스 노드를 눌러도 초점이 인스펙터로 빼앗기지 않는다 (WD-1384)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await waitForSchemaCanvas(page);
    await page.getByRole('button', { name: '타입 추가' }).click();
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    // 성공 응답을 먼저 등록하고 그 위에 요청을 붙잡는다 — 나중에 등록한 route 가 먼저 받으므로
    // release() 시 아래 mockApi 성공 응답으로 흘러간다.
    await mockApi(
      page,
      'POST',
      '/api/v1/ontology/1/entity-types',
      createEntityTypeMutation({
        id: 7,
        type: 'Sensor',
        description: '',
        naming: '',
        resolution: 'embedding',
        properties: [],
      }),
    );
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types', 'POST');

    await page.getByLabel('타입 이름').fill('Sensor');
    const submit = page.getByRole('button', { name: '타입 만들기' });
    await submit.focus();
    await page.keyboard.press('Enter');
    // 응답이 붙잡혀 POST 가 진행 중인 동안임을 먼저 확인한다(즉시 단언은 응답이 먼저 풀릴 수 있다).
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();

    // POST 진행 중 캔버스 노드 탭(Building) — 초점을 받지 않는 노드라 표식이 남아 있으면 이 선택의
    // 대기 사이클이 소비해 초점을 인스펙터 첫 편집 칸으로 빼앗는다.
    await pressCanvasNode(page, 'Building');
    // 선택이 실제로 바뀌었다 — 대기 사이클이 돌았다는 뜻이다(인스펙터가 Building 편집 폼으로 갈아치워짐).
    await expect(page.getByTestId('outline-entity-2')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
    // 소비 effect(포커스 복구)는 커밋 뒤 패시브 단계에서 돌므로 두 프레임을 흘려 보낸 뒤 단언한다.
    await waitTwoFrames(page);

    await expect(page.getByLabel('타입 이름')).not.toBeFocused();
    const focusInInspector = await page.evaluate(() => {
      const content = document.querySelector('[data-testid="model-inspector-content"]');
      return !!content && content.contains(document.activeElement);
    });
    expect(focusInInspector).toBe(false);

    // 응답을 풀어 성공으로 끝낸다 — 진행 중에 사용자가 Building 을 골랐으므로 성공 응답이 그 선택과
    // 초점을 덮지 않는다(WD-1420).
    held.release();
    // 응답 처리 완료 게이트 — 저장 상태 칩이 saved 로 바뀌는 커밋에 onCreated 의 선택 처리까지 함께 실린다
    // (WD-1420 테스트 주석 참고). 이 게이트 없이 단언하면 응답 처리 전을 읽어 우연히 통과할 수 있다.
    await expect(page.getByTestId('save-status-chip')).toHaveAttribute('data-state', 'saved');
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
    // 초점도 인스펙터로 빼앗기지 않는다 — 무시된 응답이 표식을 지워 소비 effect 가 복구를 시도하지 않는다.
    // 소비 effect(포커스 복구)는 커밋 뒤 패시브 단계에서 돌므로 두 프레임을 흘려 보낸 뒤 단언한다.
    await waitTwoFrames(page);
    await expect(page.getByTestId('outline-entity-2')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByLabel('타입 이름')).toHaveValue('Building');
    const focusInInspectorAfter = await page.evaluate(() => {
      const content = document.querySelector('[data-testid="model-inspector-content"]');
      return !!content && content.contains(document.activeElement);
    });
    expect(focusInInspectorAfter).toBe(false);
  });

  // WD-1355 리뷰 후속: 사용자가 아웃라인 항목을 눌러 초점을 옮긴 경우에는 따라잡은 뒤에도 초점을 빼앗지 않는다.
  test('수정 모드에서 아웃라인 항목을 눌러 타입을 바꾸면 초점은 누른 항목에 남는다 (WD-1355)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);

    await page.getByTestId('outline-entity-1').click();
    const nameInput = page.getByLabel('타입 이름');
    await expect(nameInput).toHaveValue('Incident');
    await nameInput.focus();

    await page.getByTestId('outline-entity-2').click();
    await expect(nameInput).toHaveValue('Building');
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.getByTestId('outline-entity-2')).toBeFocused();
  });

  // WD-1355: 클릭한 행의 선택 표시(aria-current)는 인스펙터를 기다리지 않고 클릭 직후 첫 커밋에 나와야 한다.
  // 긴급 갱신(클릭 처리)은 마이크로태스크 안에 커밋되고 지연 렌더는 스케줄러의 다음 매크로태스크에서야 돈다 —
  // 그래서 클릭과 같은 작업에서 마이크로태스크 몇 개만 흘린 뒤 읽으면 「강조는 새 행, 인스펙터는 아직 이전 타입(대기 중)」이
  // 결정적으로 관찰된다.
  test('수정 모드에서 타입을 클릭하면 인스펙터보다 먼저 아웃라인 행에 선택 표시가 붙는다 (WD-1355)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);

    await page.getByTestId('outline-entity-1').click();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Incident');

    const snapshot = await page.evaluate(async () => {
      document.querySelector<HTMLElement>('[data-testid="outline-entity-2"]')?.click();
      await Promise.resolve();
      await Promise.resolve();
      const inspector = document.querySelector('[data-testid="model-inspector-content"]');
      return {
        rowCurrent: document.querySelector('[data-testid="outline-entity-2"]')?.getAttribute('aria-current') ?? null,
        prevRowCurrent: document.querySelector('[data-testid="outline-entity-1"]')?.getAttribute('aria-current') ?? null,
        inspectorBusy: inspector?.getAttribute('aria-busy') ?? null,
        // 「타입 이름」 칸은 id 가 entity-type-<id> 다(EntityInspector) — 필수 칸 순서 같은 가정에 기대지 않는다.
        inspectorName: inspector?.querySelector<HTMLInputElement>('input[id^="entity-type-"]')?.value ?? null,
      };
    });
    // 선택 표시는 이미 새 행(Building)으로 옮겨 갔고, 인스펙터는 아직 이전 타입을 보이며 대기 중(aria-busy)이다.
    expect(snapshot).toEqual({ rowCurrent: 'true', prevRowCurrent: null, inspectorBusy: 'true', inspectorName: 'Incident' });

    // 지연 렌더가 끝나면 인스펙터가 새 타입을 보이고 대기 표시가 풀린다.
    await expect(page.getByLabel('타입 이름')).toHaveValue('Building');
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
  });

  // WD-1355: 인스펙터가 아직 이전 타입(A)을 보이는 대기 구간에는 A 의 폼이 편집되면 안 된다 — 입력이 A 에 자동 저장되거나,
  // 지연 렌더가 B 인스펙터로 갈아끼울 때 blur 저장 없이 사라지기 때문이다. 대기 중 래퍼는 inert 이고 끝나면 풀린다.
  test('수정 모드에서 타입을 바꾸는 대기 중에는 이전 인스펙터가 inert 로 막히고, 끝나면 B 가 보이며 A 로는 저장 요청이 없다 (WD-1355)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);

    await page.getByTestId('outline-entity-1').click();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Incident');
    const patchA = await mockApi(
      page,
      'PATCH',
      '/api/v1/ontology/1/entity-types/1',
      createEntityTypeMutation({ id: 1, type: 'X', description: '', naming: '본문 표기 보존', resolution: 'embedding', properties: [] }),
      { capture: true },
    );

    // 클릭과 같은 작업에서 마이크로태스크만 흘린 시점 = 인스펙터는 아직 A, 래퍼는 대기 중.
    const pending = await page.evaluate(async () => {
      document.querySelector<HTMLElement>('[data-testid="outline-entity-2"]')?.click();
      await Promise.resolve();
      await Promise.resolve();
      const wrapper = document.querySelector('[data-testid="model-inspector-content"]');
      return {
        inert: wrapper?.hasAttribute('inert') ?? null,
        busy: wrapper?.getAttribute('aria-busy') ?? null,
        name: wrapper?.querySelector<HTMLInputElement>('input[id^="entity-type-"]')?.value ?? null,
      };
    });
    expect(pending).toEqual({ inert: true, busy: 'true', name: 'Incident' });

    await expect(page.getByLabel('타입 이름')).toHaveValue('Building');
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('inert');
    expect(patchA.requests).toHaveLength(0);
  });

  // WD-1420: 생성 POST 응답이 대기 중인 사이 다른 타입을 골랐으면, 응답이 그 선택과 초점을 덮지 않는다.
  test('수정 모드에서 새 타입 POST가 진행 중 다른 타입을 선택하면 응답 뒤에도 그 선택이 유지되고 초점도 빼앗기지 않는다 (WD-1420)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    // POST /entity-types 응답을 등록 후 붙잡는다
    await mockApi(page, 'POST', '/api/v1/ontology/1/entity-types',
      createEntityTypeMutation({ id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }));
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types', 'POST');
    // 생성 폼 열고 제출(응답 대기)
    await page.getByRole('button', { name: '타입 추가' }).click();
    await page.getByLabel('타입 이름').fill('Sensor');
    await page.getByLabel('타입 이름').press('Enter');
    // 요청이 실제로 붙잡혔을 때만 "응답 대기 중" 시나리오가 성립한다 — 이 확인이 없으면 아직 요청이
    // 안 나간 사이에 진행 중 흐름을 밟아 테스트가 의미 없이 지나갈 수 있다.
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);
    // 진행 중 아웃라인의 Building 선택 → Building 인스펙터로, 그 이름 칸에 초점
    await page.getByTestId('outline-entity-2').click();
    const nameInput = page.getByLabel('타입 이름');
    await expect(nameInput).toHaveValue('Building');
    await nameInput.focus();
    // 응답 해제
    held.release();
    // 응답 처리 완료 게이트 — 처리 전에 단언을 읽으면 셋 다 즉시 통과해 결함을 놓치는 희박한 패스가
    // 생긴다. 저장 상태 칩이 saving→saved로 바뀌는 커밋에는, finish() 다음 마이크로태스크에서 실행된
    // onCreated의 선택 갱신까지 함께 실린다(React 렌더는 매크로태스크라 그 사이에 끼지 못한다) —
    // 그래서 칩이 saved로 확인된 시점은 선택·초점 덮어쓰기가 끝난 시점이다.
    await expect(page.getByTestId('save-status-chip')).toHaveAttribute('data-state', 'saved');
    // 가드: 선택·초점이 그대로 Building 에 남는다
    await expect(page.getByTestId('outline-entity-2')).toHaveAttribute('aria-current', 'true');
    await expect(nameInput).toHaveValue('Building');
    await expect(nameInput).toBeFocused();
  });

  // WD-1420: 생성 POST가 대기 중인 사이 온톨로지를 바꿨으면, 응답이 이전 온톨로지의 선택을 되살려
  // 새 화면의 인스펙터에 「선택한 요소를 찾을 수 없습니다」를 띄우거나 초점을 빼앗지 않는다.
  test('수정 모드에서 새 타입 POST가 진행 중 온톨로지를 바꾸면 응답이 이전 온톨로지의 선택을 되살리지 않는다 (WD-1420)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    // 온톨로지 1·2 모킹 — 「온톨로지를 전환하면 편집 모드가 꺼지고 선택이 초기화된다」 테스트와 같은 4줄 패턴
    const otherSchema = createOntologySchema({ domain: '건축물 대장', schemaVersion: 3 });
    await mockApi(page, 'GET', '/api/v1/ontology', createOntologySchema());
    await mockApi(page, 'GET', '/api/v1/ontology/1', createOntologySchema());
    await mockApi(page, 'GET', '/api/v1/ontology/2', otherSchema);
    await mockApi(page, 'GET', '/api/v1/ontologies', createOntologySummaries());
    const toggle = await openEditMode(page);
    // POST /entity-types 응답을 등록 후 붙잡는다(시나리오 1과 같은 방식)
    await mockApi(page, 'POST', '/api/v1/ontology/1/entity-types',
      createEntityTypeMutation({ id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }));
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types', 'POST');
    // 생성 폼 열고 'Sensor' 입력 후 Enter 제출 — 응답은 붙잡힌 채 진행 중
    await page.getByRole('button', { name: '타입 추가' }).click();
    await page.getByLabel('타입 이름').fill('Sensor');
    await page.getByLabel('타입 이름').press('Enter');
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);
    // 다른 온톨로지(건축물 대장, id=2)로 전환 — 편집 모드는 자동으로 꺼지고 선택이 초기화된다.
    // 전환이 실제로 반영됐는지(토글이 꺼짐) 확인한 뒤에 응답을 푼다 — 전환 적용 전에 응답이 먼저
    // 처리되면 "전환 후 도착하는 응답"이라는 시나리오 자체가 성립하지 않는다.
    await page.getByRole('combobox', { name: '지식 모델 선택' }).click();
    await page.getByRole('option', { name: '건축물 대장' }).click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    // 수정 모드 토글 다시 켬 — 사용자의 변경(전환 + 모드 재켜기)이 모두 끝난 뒤 응답이 도착해야
    // "사용자가 바꾼 선택을 응답이 덮어쓴다"는 결함이 드러난다(응답이 재켜기 전에 오면 토글이
    // 그때마다 선택을 비워 결함이 가려진다 — OntologyPage 토글 onClick의 초기화 경로).
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    // 응답 해제
    held.release();
    // 응답 처리 완료 게이트 — 칩이 saved로 바뀌는 커밋에 onCreated의 선택 복원까지 함께 실린다(시나리오 1 주석 참고)
    await expect(page.getByTestId('save-status-chip')).toHaveAttribute('data-state', 'saved');
    // 지연 렌더(useDeferredValue)가 따라잡을 때까지 기다린다 — 인스펙터는 deferred 값으로 그려지므로
    // 칩이 saved인 커밋에서는 아직 이전(빈 안내) 내용을 보이고 한 프레임 뒤에 「찾을 수 없음」이 교체된다.
    // 이 게이트가 없으면 단언 셋이 모두 교체 전을 읽어 우연히 통과하는 희박한 패스가 생긴다.
    // (고정 코드에서는 선택이 바뀌지 않아 지연이 생기지 않으므로 즉시 통과한다.)
    await expect(page.getByTestId('model-inspector-content')).not.toHaveAttribute('aria-busy', 'true');
    // 가드: 이전 온톨로지의 선택이 되살아나 「찾을 수 없음」 패널이 뜨지 않는다(고른 것이 없으면 패널은 숨는다)
    const inspector = page.getByTestId('model-inspector');
    await expect(inspector).toBeHidden();
    await expect(inspector).not.toContainText('선택한 요소를 찾을 수 없습니다');
    // 복구 표식 소거·초점 미탈환 검증 — document.activeElement가 인스펙터 본문 안에 없어야 한다
    const focusInInspector = await page.evaluate(() => {
      const active = document.activeElement;
      const root = document.querySelector('[data-testid="model-inspector-content"]');
      return active != null && root != null && root.contains(active);
    });
    expect(focusInInspector).toBe(false);
  });

  // WD-1420 리뷰 후속 2: 진행 중 생성 POST가 있는 사이 스키마 탭을 :view 변경으로 떠났다가 돌아오면
  // 응답이 무시된다(이전에는 setTab 클릭에만 걸려 브라우저 뒤로/앞으로는 새지 않았다).
  // 떠나기를 「탭 클릭」이 아니라 브라우저 뒤로가기(popstate)로 만드는 게 이 테스트의 존재 이유다 —
  // 클릭만으로는 setTab 안의 무효화가 되살아나도 그대로 통과해, 리뷰 지적의 실제 트리거를 못 잡는다.
  // 탭 여러 개를 넘나드는 흐름이라 @flow, 실제 히스토리 이동이라 happy-dom 으로 옮길 수 없다.
  // 떠날 때 폼도 함께 닫는다 — 무효화로 응답이 무시될텐데 폼이 남으면 제출한 이름을 담은 채 남아
  // 재제출 때 중복 오류가 난다.
  test('POST 대기 중 스키마 탭을 브라우저 뒤로가기로 떠났다가 돌아오면 응답이 무시된다 (WD-1420)', { tag: '@flow' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    // 뒤로가기로 올 수 있는 항목을 먼저 남긴다 — 스키마 탭 위에 다른 :view 를 한 번 얹고 다시 온다
    await page.getByRole('tab', { name: '그래프 탐색' }).click();
    await expect(page).toHaveURL(/\/knowledge-graph\/explore/);
    await page.getByRole('tab', { name: '지식 모델' }).click();
    await expect(page).toHaveURL(/\/knowledge-graph\/model/);
    await mockApi(page, 'POST', '/api/v1/ontology/1/entity-types',
      createEntityTypeMutation({ id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }));
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types', 'POST');
    await page.getByRole('button', { name: '타입 추가' }).click();
    const createForm = page.getByTestId('entity-inspector-create');
    await expect(createForm).toBeVisible();
    await page.getByLabel('타입 이름').fill('Sensor');
    await page.getByLabel('타입 이름').press('Enter');
    await expect.poll(() => held.count()).toBeGreaterThanOrEqual(1);
    // 뒤로가기(popstate)로 :view 를 떠난다 — 무효화에 걸리는지가 이 테스트의 존재 이유다.
    // 탭 클릭은 히스토리 항목을 하나만 남기므로 한 번이면 떠난다(WD-1749).
    await page.goBack();
    await expect(page).toHaveURL(/\/knowledge-graph\/explore/);
    // 주소만 바뀌고 화면이 그려지기 전에 앞으로 가면 스키마 탭을 떠난 적이 없는 것이 된다 — 화면까지 기다린다(WD-1757)
    await expect(page.getByRole('tab', { name: '그래프 탐색' })).toHaveAttribute('aria-selected', 'true');
    // 다시 앞으로 가 스키마 탭으로 돌아온다(뒤로/앞으로 어느 쪽이든 같은 :view 변경이라 무효화해야 한다)
    await page.goForward();
    await expect(page).toHaveURL(/\/knowledge-graph\/model/);
    // 응답 해제 — 칩 saved 로 그 응답의 처리(토큰 비교 → 무시)가 끝난 시점을 잡는다
    held.release();
    await expect(page.getByTestId('save-status-chip')).toHaveAttribute('data-state', 'saved');
    // 가드: 이탈로 무효화됐으므로 늦은 응답이 선택을 되살리지 않는다 — 아웃라인에 선택 표시가 없어야
    // 하고(없는 행에 aria-current 가 붙지 않았다는 뜻), 생성 폼도 남아 있지 않다.
    await expect(page.locator('[data-testid^="outline-entity-"][aria-current="true"]')).toHaveCount(0);
    await expect(createForm).toHaveCount(0);
  });

  test('편집 모드에서 관계 선택도 아웃라인 선택과 양방향으로 동기화된다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await waitForSchemaCanvas(page);

    // 아웃라인에서 관계 클릭(OCCURRED_AT, relation id=1) → 캔버스가 같은 엣지를 :selected로 표시한다.
    // (Task 5) "관계 #1 선택됨" 플레이스홀더가 실제 RelationInspector 편집 폼으로 바뀌었다 — 인스펙터가
    // 올바른 관계(OCCURRED_AT: Incident→Building)를 로드했는지는 끝점 표시값으로 확인한다.
    await page.getByTestId('outline-relation-1').click();
    await expect(page.getByTestId('relation-endpoint-object')).toHaveText('Building');
    const selectedEdgeIds = await page.evaluate(() => {
      const cy = (window as unknown as { __ontologySchemaCy?: { $(sel: string): { map<T>(fn: (e: { id(): string }) => T): T[] } } })
        .__ontologySchemaCy;
      return cy ? cy.$(':selected').map((e) => e.id()) : [];
    });
    expect(selectedEdgeIds).toEqual(['r1']); // OCCURRED_AT 의 관계 id 는 1 (캔버스 엣지 id 는 r<관계 id>)

    // 반대 방향: 캔버스에서 다른 관계(CAUSED_BY, relation id=2) 엣지를 탭 → 아웃라인 선택이 옮겨간다.
    await page.evaluate(() => {
      (window as unknown as { __ontologySchemaCy: { $(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
        .$('#r2')
        .emit('tap');
    });
    await expect(page.getByTestId('outline-relation-2')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('outline-relation-1')).not.toHaveAttribute('aria-current', 'true');
    // CAUSED_BY(id=2)는 Incident→Cause.
    await expect(page.getByTestId('relation-endpoint-object')).toHaveText('Cause');
  });

  test('읽기 모드에서는 노드 클릭이 읽기 패널을 열고 「그래프 탐색에서 보기」가 인스턴스 탭 드릴다운이다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openModel(page);

    // 수정 모드를 켜지 않은 채(기본 read 모드) 캔버스 노드를 탭한다 — 기존 드릴다운 브리지가 그대로 살아 있어야 한다.
    // 캔버스 노드 id는 이제 타입 이름이 아니라 entityTypeId다(S3 Task 1) — id 값은 fixture 배정에 우연히
    // 결합된 디테일이라 label(타입 이름) 속성으로 노드를 찾는다.
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');
    await waitForSchemaCanvas(page);
    await page.evaluate(() => {
      (window as unknown as { __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
        .nodes('[label = "Incident"]')
        .emit('tap');
    });

    // WD-1680: tap 은 읽기 전용 상세 패널을 열고, 패널 버튼이 드릴다운 브리지를 탄다.
    await expect(page.getByTestId('type-detail-panel')).toBeVisible();
    await page.getByTestId('type-detail-panel').getByRole('button', { name: '그래프 탐색에서 보기' }).click();
    await expect(page.getByRole('tab', { name: '그래프 탐색' })).toHaveAttribute('aria-selected', 'true');
    // 편집기 pane은 아예 나타나지 않는다(read 모드 그대로).
    await expect(page.getByTestId('model-outline')).toHaveCount(0);
    await expect(page.getByTestId('model-inspector')).toHaveCount(0);
  });

  // Task 4 리뷰 N-3 이관(task-5-brief.md "추가 범위") — 관계의 subject/object가 어떤 이유로든(캐시
  // 낙관적 갱신의 remap 누락 등, C-2와 같은 부류) 실제 엔티티 타입을 가리키지 못하면, cytoscape는
  // 존재하지 않는 노드를 잇는 엣지를 add()하는 즉시 예외를 던져 PageErrorBoundary까지 크래시가
  // 번진다. RelationInspector(Task 5)가 관계 편집을 열어 이 표면을 다시 노출시키므로, SchemaGraph의
  // elements 구성 단계에 걸러내는 방어망을 두었다(SchemaGraph.tsx) — 이 테스트는 그 방어망을 겨냥한다.
  test('끝점이 없는 관계가 섞여도 캔버스가 크래시하지 않고 방어망이 걸러낸다(N-3 회귀 가드)', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    const base = createOntologySchema();
    // 존재하지 않는 타입('유령타입')을 목적어로 가리키는 관계 — 실서버에서는 절대 나오면 안 되지만
    // (참조 무결성은 서버가 보장), 클라이언트 낙관적 캐시 경로만의 결함으로 생길 수 있다(C-2 참고).
    const orphanRelation = {
      id: 99,
      subject: 'Incident',
      relation: 'GHOST',
      object: '유령타입',
      description: '',
      subjectTypeId: 1,
      objectTypeId: 999,
    };
    const schemaWithOrphan = createOntologySchema({ relations: [...base.relations, orphanRelation] });
    await mockApi(page, 'GET', '/api/v1/ontology', schemaWithOrphan);
    await mockApi(page, 'GET', '/api/v1/ontology/1', schemaWithOrphan);
    await mockOntologyGraph(page, createOntologyGraph());
    await mockApi(page, 'GET', '/api/v1/ontologies', createOntologySummaries());

    const warnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text());
    });

    await openEditMode(page);

    // 크래시하지 않는다 — 에러 바운더리가 뜨지 않고 캔버스가 정상 렌더된다.
    await expect(page.getByRole('heading', { name: '페이지를 불러오는 중 문제가 발생했습니다' })).toHaveCount(0);
    await expect(page.getByTestId('schema-graph')).toBeVisible();
    // 걸러진 엣지가 조용히 사라지지 않는다 — console.warn으로 흔적이 남는다(SchemaGraph.tsx는 노드를
    // id로 비교해 거르지만, 경고 문구에는 사람이 읽을 수 있게 소스/타깃 노드 "이름"을 담는다 —
    // 존재하지 않는 목적어 이름 자체가 원인 추적의 단서다).
    await expect.poll(() => warnings.some((w) => w.includes('유령타입'))).toBe(true);
    // (리뷰 I-2) "정상 관계 6개는 그대로 보인다"는 주장은 위 단언만으로는 확인되지 않는다 — 필터가
    // 걸러낸 엣지 1건만 셀 뿐, 나머지 6건이 실제로 캔버스에 남아 있는지는 별도로 단언해야 한다.
    // (필터가 모든 엣지를 떨어뜨리는 결함이 있어도 위 단언들은 그대로 통과한다.) 선택 동기화
    // 테스트가 이미 쓰는 cy 핸들로 실제 엣지 개수를 확인한다 — 정상 6개 + 오염 1개 제외 = 6개.
    // (리뷰 N-4) 단발 evaluate가 아니라 poll을 쓴다 — console.warn은 렌더(useMemo) 중에 찍히지만
    // cytoscape 인스턴스 생성·요소 주입은 별도 effect에서 한 박자 늦게 일어난다. warn 폴이 먼저
    // 통과한 직후 곧바로 읽으면 아직 cy.add()가 끝나지 않아 엣지가 0으로 보일 수 있다(간헐적 실패).
    await expect
      .poll(() =>
        page.evaluate(() => {
          const cy = (window as unknown as { __ontologySchemaCy?: { edges(): { length: number } } })
            .__ontologySchemaCy;
          return cy?.edges().length ?? -1;
        }),
      )
      .toBe(6);
  });
});

/**
 * ModelOutline — 타입/관계 검색(#415).
 * 읽기 모드 TypeFilterPanel에는 있던 "타입 검색"이 수정 모드 아웃라인에는 없어, 온톨로지가 커지면
 * 스크롤로만 탐색해야 했다. TypeFilterPanel과 동일한 패턴(SearchInput + 클라이언트 부분일치)으로
 * 타입/관계 섹션 각각에 검색 입력을 추가했다 — 검색어 입력 → 목록이 즉시 걸러지는지 검증한다.
 */
test.describe('ModelOutline — 타입/관계 검색', () => {
  // WD-1519: 개요의 검색칸은 h-7(28px)이라 최소 클릭 타겟(32px)에 못 미쳤다 — 실제 렌더 높이를 잰다.
  test('타입·관계 검색칸 높이가 최소 클릭 타겟 32px 이상이다 (WD-1519)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);

    for (const label of ['타입 검색', '관계 검색']) {
      // 검색칸은 타입·관계가 하나 이상 있어야 그려진다 — 없으면 높이 재기 전에 분명한 실패로 알린다
      const input = page.getByLabel(label);
      await expect(input).toBeVisible();
      // className 은 SearchInput 의 바깥 래퍼에만 걸려, 안쪽 Input(h-9=36px)이 래퍼 밖으로 넘쳤다 — 입력칸·래퍼를 모두 잰다
      const wrapper = input.locator('..');
      await expectMinHitTarget(input, label);
      await expectMinHitTarget(wrapper, `${label} 래퍼`);
      // 입력칸이 래퍼보다 크면 래퍼 밖으로 넘친 것이다
      expect((await input.boundingBox())!.height).toBeLessThanOrEqual((await wrapper.boundingBox())!.height);
    }
  });

  // WD-1520: 지우기 버튼을 32×32 로 넓힌 뒤에도 h-8(32px) 검색칸 밖으로 세로로 삐져나오지 않는지 재기로 고정한다(WD-1519 로 32px 로 만든 자리).
  test('지우기 버튼이 32px 검색칸 안에서 넘치지 않는 클릭 영역이다 (WD-1520)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);

    // 개요 「타입 검색」에 글자 입력 → X 출현 → 박스·버튼 rect 를 잰다
    const input = page.getByLabel('타입 검색');
    await input.fill('build');
    const clearBtn = page.getByRole('button', { name: '검색어 지우기' });
    await expect(clearBtn).toBeVisible();
    // 검색칸은 SearchInput 안에서 포지셔닝 기준이 되는 바깥 래퍼(h-8) — 지우기 버튼은 그 안의 절대 위치 자식이다
    const box = await input.locator('..').boundingBox();
    const btn = await clearBtn.boundingBox();
    expect(box).not.toBeNull();
    expect(btn).not.toBeNull();
    // assert: 32×32 최소 타깃(MIN_HIT 헬퍼) + 칸 안 세로 경계
    await expectMinHitTarget(clearBtn, '지우기 버튼');
    expect(btn!.y).toBeGreaterThanOrEqual(box!.y - 0.5);
    expect(btn!.y + btn!.height).toBeLessThanOrEqual(box!.y + box!.height + 0.5);
  });

  // WD-1178: 0건 안내를 공용 SearchNoResult 로 — 검색어 인용 + 「검색 초기화」 + 초점 복귀.
  test('타입 검색 0건이면 검색어를 인용하고 검색 초기화로 되돌린 뒤 초점이 타입 검색에 간다 (WD-1178)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);

    await page.getByLabel('타입 검색').fill('없는타입');
    const group = page.getByTestId('model-outline-entities').getByRole('group', { name: '타입 검색 결과' });
    await expect(group).toContainText("'없는타입'에 대한 결과가 없습니다.");
    await group.getByRole('button', { name: '검색 초기화' }).click();

    await expect(page.getByTestId('model-outline-entities').getByRole('button')).toHaveCount(6);
    await expect(page.getByLabel('타입 검색')).toHaveValue('');
    await expect(page.getByLabel('타입 검색')).toBeFocused();
  });

  // 타입·관계가 둘 다 0건이면 「검색 초기화」 가 둘 — 각 버튼은 자기 섹션만 비우고 초점도 자기 입력으로 간다.
  test('관계 검색 0건도 같은 안내이고 검색 초기화는 관계 검색만 비운다 (WD-1178)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);

    await page.getByLabel('타입 검색').fill('build');
    await page.getByLabel('관계 검색').fill('없는관계');
    const group = page.getByTestId('model-outline-relations').getByRole('group', { name: '관계 검색 결과' });
    await expect(group).toContainText("'없는관계'에 대한 결과가 없습니다.");
    await group.getByRole('button', { name: '검색 초기화' }).click();

    await expect(page.getByTestId('model-outline-relations').getByRole('button')).toHaveCount(6);
    await expect(page.getByLabel('관계 검색')).toHaveValue('');
    await expect(page.getByLabel('관계 검색')).toBeFocused();
    await expect(page.getByLabel('타입 검색')).toHaveValue('build');
    await expect(page.getByTestId('model-outline-entities').getByRole('button')).toHaveCount(1);
  });

});

/**
 * ModelOutline — 클릭 타겟(WD-1509). 관계 행이 text-xs 로 28px(최소 32×32px 클릭 타겟 미달)이라
 * 같은 패널의 타입 행(32px)과 높이가 어긋났다. 관계 행은 도착 타입까지 보이도록 긴 글을 줄바꿈하므로(WD-1962)
 * 타입 행과 높이가 같아야 하는 것은 한 줄짜리 관계 행뿐이다. 행 높이는 실제 브라우저 기하라 happy-dom 이 재지 못해
 * E2E 에 남기고 @layout 태그를 단다(「테스트 종류 판정」).
 */
test.describe('ModelOutline — 클릭 타겟 (WD-1509)', () => {
  // 관계 행 6개 전부가 32px 이상이고 한 줄 관계 행은 타입 행과 높이가 같다는 것을 기하로 고정한다 —
  // 첫 행만 재고 나머지를 놓치면 부분 회귀가 통과하고, 두 목록 높이가 어긋나도 잡히지 않는다.
  test('수정 모드 개요의 관계 행은 32px 이상이고 한 줄 관계 행은 타입 행과 같은 높이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    // 기본 목의 관계는 글이 길어 줄바꿈될 수 있어, 글꼴과 무관하게 한 줄인 짧은 관계를 하나 둔다(나중 등록이 앞선다).
    const schema = createOntologySchema();
    await mockApi(page, 'GET', '/api/v1/ontology/1', {
      ...schema,
      relations: schema.relations.map((r) => (r.id === 1 ? { ...r, subject: 'Cause', subjectTypeId: 3, relation: 'IN', object: 'Damage', objectTypeId: 4 } : r)),
    });
    await openEditMode(page);
    // 수정 모드 토글 직후 바로 evaluate 하면 행이 아직 그려지지 않은 채 잴 수 있어(오패일)
    // 관계 행이 6개 다 뜬 것을 expect 게이트로 먼저 확인한다(기존 시험과 같은 관례).
    await expect(page.getByTestId('model-outline-relations').getByRole('button')).toHaveCount(6);
    const sizes = await page.evaluate(() => {
      const rel = [...document.querySelectorAll('[data-testid^="outline-relation-"]')].map((e) => e.getBoundingClientRect().height);
      const ent = [...document.querySelectorAll('[data-testid^="outline-entity-"]')].map((e) => e.getBoundingClientRect().height);
      return { rel, ent };
    });
    expect(sizes.rel).toHaveLength(6);
    expect(sizes.rel.every((h) => h >= 32)).toBe(true);
    // 타입 행 높이는 전부 같고, 가장 낮은(한 줄) 관계 행이 그 높이와 같아야 한다.
    expect(sizes.ent.length).toBeGreaterThan(0);
    expect(new Set(sizes.ent).size).toBe(1);
    expect(Math.min(...sizes.rel)).toBe(sizes.ent[0]);
  });

  test('관계 행은 긴 이름도 출발·이름·도착이 잘리지 않고 모두 보인다 (WD-1962)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    // 줄바꿈 기회가 없는 긴 이름을 관계 끝점에 둬, 그런 글도 패널 밖으로 넘치지 않는지 본다.
    const longName = await mockLongTypeName(page, 3);
    await openEditMode(page);
    const rows = page.getByTestId('model-outline-relations').getByRole('button');
    await expect(rows).toHaveCount(6);
    await expect(rows.filter({ hasText: longName })).toHaveCount(1);
    for (const row of await rows.all()) {
      const label = row.locator('span');
      await expectWrapped(label);
      await expectWrapped(row);
      // 줄 수 제한(line-clamp)이나 고정 높이로 아랫줄이 가려져도 도착 타입을 못 읽는다 — 세로 잘림도 본다.
      expect(await label.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    }
    const label = rows.filter({ hasText: 'HAS_EQUIPMENT' }).locator('span');
    await expect(label).toHaveText('Building → HAS_EQUIPMENT → Equipment');
    await expect(label).not.toHaveCSS('text-overflow', 'ellipsis');
  });
});

/**
 * ModelOutline — 도메인명 칸(WD-1495). 자동 저장·빈 값 시험은 브라우저가 필요 없어 vitest(ontology-editor-shell.test.tsx)로 옮겼다(WD-1435).
 */
test.describe('ModelOutline — 도메인명', () => {
  // WD-1495: 도메인명은 타입·속성·관계 이름과 같은 100자 상한 — 수정 칸은 maxlength=100 이라 더 길게 붙여 넣어도 100자에서 잘린다.
  test(
    '수정 모드 도메인 칸은 maxlength=100 이라 150자를 넣어도 100자에서 멈춘다 (WD-1495)',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      await setupAdminAuth(page);
      await setupOntologyMocks(page);
      await openEditMode(page);

      const domainInput = page.getByLabel('도메인');
      await expect(domainInput).toHaveAttribute('maxlength', '100');
      await domainInput.fill('가'.repeat(150));
      await expect(domainInput).toHaveValue('가'.repeat(100));
    },
  );
});

/**
 * EntityInspector(Task 4) — 타입 필드 + 속성 CRUD + 자동 저장 E2E.
 * factory 엔티티: Building(id=2, 속성 없음, HAS_EQUIPMENT 관계 1개의 끝점),
 * Damage(id=4, 속성 피해액 id=1 unit='원', exact 해상도).
 */
test.describe('EntityInspector — 타입 필드 · 속성 CRUD · 자동 저장', () => {
  // 편집 모드를 켜고 지정한 엔티티(outline-entity-{id})를 선택해 인스펙터를 연 상태까지 준비한다.
  async function openInspector(page: Page, entityId: number) {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByTestId(`outline-entity-${entityId}`).click();
  }

  // I-1(S2 최종 리뷰) — 관계 삭제와 같은 계열: PropertyRow가 언마운트되는데 포커스를 옮기는 코드가
  // 전혀 없었다. 이 삭제 대화상자는 restoreFocusRef 를 넘기지 않아, 대화상자의 포커스 자기 치유
  // (use-dialog-focus-restore — 트리거나 살아남은 조상 컨테이너)는 「속성 추가」 버튼으로 갈 수 없다.
  // 그래서 그 버튼으로 옮기는 것은 앱 코드(.then 의 focus)뿐이고, toBeFocused() 의 자동 재시도로도
  // 포커스 유실을 가리지 않는다. 예전 단발 page.evaluate() 는 행 제거 렌더와 .then(focus) 사이 틈을
  // 부하에서 밟아 플래키였다(WD-921). 응답 300ms 지연은 「지연 응답」 경로를 밟기 위한 것이다.
  test('속성 삭제 성공 시 포커스가 "속성 추가" 버튼으로 복귀한다(지연 응답에서도 body 유실 없음)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openInspector(page, 4); // Damage.피해액(id=1)

    await page.route(
      (url) => url.pathname === '/api/v1/ontology/1/entity-types/4/properties/1',
      async (route) => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        await new Promise((resolve) => setTimeout(resolve, 300));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createVersionOnly()),
        });
      },
    );

    await page.getByTestId('property-row-1').getByLabel('Damage.피해액 속성 삭제').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
    await expect(page.getByTestId('property-row-1')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Damage 속성 추가' })).toBeFocused();
  });

  // WD-1988 리뷰 후속: 삭제 응답이 오면 무조건 「속성 추가」로 옮겨, 그사이 다른 칸에 입력하던 사용자의 초점을 빼앗았다.
  test('속성 삭제 중 다른 칸으로 옮기면 응답이 와도 초점을 빼앗지 않는다 (WD-1988)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openInspector(page, 4); // Damage.피해액(id=1)
    const held = await holdApi(page, 'DELETE', '/api/v1/ontology/1/entity-types/4/properties/1', 200, createVersionOnly());

    const deleteButton = page.getByTestId('property-row-1').getByLabel('Damage.피해액 속성 삭제');
    await deleteButton.click();
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
    await expect.poll(() => held.requests.length).toBe(1);
    await expect(deleteButton).toBeFocused(); // 확인 창이 다 닫혀 초점이 행으로 돌아온 뒤에 옮긴다
    const description = page.getByLabel('새 속성 설명');
    await description.focus();
    held.release();

    await expect(page.getByTestId('property-row-1')).toHaveCount(0);
    await waitTwoFrames(page);
    await expect(description).toBeFocused();
  });

  // WD-1988: 추가 요청 동안 버튼을 네이티브 disabled 로 잠그면 누른 버튼의 초점이 body 로 떨어지고 끝나도 돌아오지 않았다.
  // 아래 셋은 요청을 붙잡아 「추가 중」을 시간에 기대지 않고 확인한다.
  const addPropertyPath = '/api/v1/ontology/1/entity-types/4/properties';
  const addedProperty = () =>
    createPropertyMutation({ id: 2, name: '진화시간', description: '', dataType: 'text', unit: null });

  // 새 속성 이름을 채우고 「속성 추가」에 초점을 둔 채 Enter 로 눌러, 요청이 붙잡힌 상태까지 만든다.
  async function pressAddProperty(page: Page) {
    await page.getByLabel('새 속성 이름').fill('진화시간');
    const addButton = page.getByRole('button', { name: 'Damage 속성 추가' });
    await addButton.focus();
    await page.keyboard.press('Enter');
    return addButton;
  }

  test('「속성 추가」를 Enter 로 눌러도 초점이 그 버튼에 남고 요청은 한 번만 간다 (WD-1988)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openInspector(page, 4); // Damage.피해액(id=1)
    const held = await holdApi(page, 'POST', addPropertyPath, 200, addedProperty());

    const addButton = await pressAddProperty(page);
    // 초점을 먼저 본다 — disabled 로 되돌아가면 「body 로 떨어짐」으로 실패해 결함이 바로 드러난다
    await expect(addButton).toBeFocused();
    await expect(addButton).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter'); // 추가 중 다시 누름
    await expectSingleHeldRequest(() => held.requests.length);

    held.release();
    await expect(page.getByTestId('property-row-2')).toBeVisible();
    await expect(addButton).not.toHaveAttribute('aria-disabled');
    await expect(addButton).toBeFocused();
  });

  test('속성 추가가 서버 오류로 실패해도 초점이 「속성 추가」에 남는다 (WD-1988)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openInspector(page, 4);
    const held = await holdApi(page, 'POST', addPropertyPath, 500, { status: 500, message: '속성 서버 오류' });

    const addButton = await pressAddProperty(page);
    await expect(addButton).toHaveAttribute('aria-disabled', 'true');
    held.release();

    await expect(page.getByTestId('add-property-form').getByRole('alert')).toHaveText('속성 서버 오류');
    await expect(addButton).not.toHaveAttribute('aria-disabled');
    await expect(addButton).toBeFocused();
  });

  test('추가 중 다른 칸으로 옮기면 응답이 와도 초점을 빼앗지 않는다 (WD-1988)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openInspector(page, 4);
    const held = await holdApi(page, 'POST', addPropertyPath, 200, addedProperty());

    const addButton = await pressAddProperty(page);
    await expect.poll(() => held.requests.length).toBe(1);
    const description = page.getByLabel('새 속성 설명');
    await description.focus();
    held.release();

    await expect(page.getByTestId('property-row-2')).toBeVisible();
    await expect(addButton).not.toHaveAttribute('aria-disabled'); // 추가가 끝까지 끝난 뒤에 초점을 본다
    await expect(description).toBeFocused();
  });

  // WD-1742: 삭제 창은 처음 누를 때 만들어 트리거 없이 연다 — 닫힘 초점 복귀를 실제 브라우저에서 지킨다.
  test('속성 삭제 창을 Esc 로 닫으면 초점이 그 삭제 버튼으로 돌아온다(WD-1742)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openInspector(page, 4); // Damage.피해액(id=1)

    const button = page.getByTestId('property-row-1').getByRole('button', { name: 'Damage.피해액 속성 삭제' });
    // 처음 열 때(창을 새로 만든다)와 다시 열 때 모두 돌아와야 한다
    for (let i = 0; i < 2; i += 1) {
      await button.click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(button).toBeFocused();
    }
  });

  // WD-1742: 자료형 목록은 초점을 받을 때 만든다 — 닫힌 채 글자로 고르는 키보드 조작이 그대로인지 지킨다.
  test('닫힌 자료형 칸에 초점을 두고 글자를 치면 값이 바뀐다(WD-1742)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openInspector(page, 4); // Damage.피해액(id=1, number)

    let payload: unknown;
    await page.route(
      (url) => url.pathname === '/api/v1/ontology/1/entity-types/4/properties/1',
      async (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback();
        payload = route.request().postDataJSON();
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createPropertyMutation({ id: 1, name: '피해액', dataType: 'date', unit: '원', description: '' })),
        });
      },
    );

    const row = page.getByTestId('property-row-1');
    await row.getByRole('button', { name: 'Damage.피해액 속성 삭제' }).focus();
    await page.keyboard.press('Tab');
    await expect(row.getByRole('combobox', { name: 'Damage.피해액 속성 타입' })).toBeFocused();
    await page.keyboard.press('d');
    await expect.poll(() => payload).toEqual({ dataType: 'date', expected: { dataType: 'number' } });
  });

  // N-1(S2 최종 리뷰) — I-1(포커스 복귀)과 I-2(이중 제출 가드)가 같은 대상(addPropertyButtonRef)을
  // 공유한다. 속성 추가가 진행 중이어도 그 버튼은 aria-disabled 로만 잠겨 초점을 받을 수 있으므로(WD-1988),
  // 그 사이 다른 속성의 삭제가 성공하면 초점이 <body> 가 아니라 「속성 추가」 버튼으로 가야 한다.
  test('속성 추가가 진행 중일 때 다른 속성 삭제가 성공해도 포커스가 "속성 추가" 버튼으로 복귀한다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openInspector(page, 4); // Damage.피해액(id=1)

    // "속성 추가" 응답을 손으로 붙잡아 addingProperty=true 상태를 삭제가 끝날 때까지 유지한다(WD-467).
    // 예전에는 500ms 지연에 기대어, 부하가 높아 삭제 확인까지 500ms 를 넘기면 추가가 먼저 끝나 버튼이 다시
    // 켜지고 포커스가 정상적으로 그 버튼으로 가 테스트가 가끔 실패했다.
    const held = await holdApi(page, 'POST', addPropertyPath, 200, addedProperty());
    await page.getByLabel('새 속성 이름').fill('진화시간');
    const addButton = page.getByRole('button', { name: 'Damage 속성 추가' });
    await addButton.click();
    await expect(addButton).toHaveAttribute('aria-disabled', 'true');

    // 그 사이 기존 속성(id=1)을 즉시 응답으로 삭제한다.
    await mockApi(page, 'DELETE', '/api/v1/ontology/1/entity-types/4/properties/1', createVersionOnly());
    await page.getByTestId('property-row-1').getByLabel('Damage.피해액 속성 삭제').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
    await expect(page.getByTestId('property-row-1')).toHaveCount(0);

    // 포커스 복귀는 삭제 응답 처리 뒤에 일어난다 — toBeFocused 가 맞을 때까지 다시 본다.
    await expect(addButton).toBeFocused();
    // 삭제가 끝날 때까지 추가가 진행 중이었음을 확인한 뒤에 추가 응답을 보낸다.
    await expect(addButton).toHaveAttribute('aria-disabled', 'true');

    held.release();
    await expect(addButton).not.toHaveAttribute('aria-disabled');
  });

  test('긴 타입 이름도 삭제 확인 대화상자 안에서 줄바꿈된다 (WD-1187)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    // 줄바꿈 기회가 없는 긴 이름이라 줄바꿈 처리가 없으면 대화상자 밖으로 넘친다. 「함께 삭제되는 관계」 목록까지 본다.
    const longName = await mockLongTypeName(page, 2);
    await openEditMode(page);
    await page.getByTestId('outline-entity-2').click();
    await page.getByTestId('entity-delete-trigger').click();

    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByRole('heading')).toContainText(longName);
    // 요소 상자는 글자가 넘쳐도 줄지 않는다 — 공용 확인(expectWrapped)이 scrollWidth 로 넘침을 본다.
    for (const target of [
      dialog.getByRole('heading'),
      dialog.getByText('타입을 삭제하면 되돌릴 수 없습니다.'),
      dialog.getByTestId('delete-type-affected-relations'),
      dialog,
    ]) {
      await expectWrapped(target);
    }
  });

  test('긴 속성·관계 이름도 속성·관계 삭제 확인 대화상자 안에서 줄바꿈된다 (WD-1187)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    // 공용 DeleteConfirmDialog 가 「타입.속성」(최대 200자)·「주어 → 관계 → 목적어」를 담는다 — 공백 없는 100자 영문 이름으로 넘침을 본다.
    const longType = 'D'.repeat(100);
    const longProp = 'P'.repeat(100);
    const longRel = 'R'.repeat(100);
    const longSubject = 'B'.repeat(100);
    const schema = createOntologySchema();
    await mockApi(page, 'GET', '/api/v1/ontology/1', {
      ...schema,
      entities: schema.entities.map((e) => {
        if (e.id === 4) return { ...e, type: longType, properties: e.properties.map((pr) => ({ ...pr, name: longProp })) };
        if (e.id === 2) return { ...e, type: longSubject };
        return e;
      }),
      relations: schema.relations.map((r) => ({
        ...r,
        subject: r.subject === 'Building' ? longSubject : r.subject,
        object: r.object === 'Building' ? longSubject : r.object,
        relation: r.id === 4 ? longRel : r.relation,
      })),
    });
    await openEditMode(page);

    // 제목·본문·대화상자 모두 공용 확인(expectWrapped — scrollWidth 기준, 그려지지 않은 0폭도 실패)으로 넘침을 본다.
    const expectNoOverflow = async () => {
      const dialog = page.getByRole('alertdialog');
      for (const target of [dialog.getByRole('heading'), dialog.locator('[data-slot="alert-dialog-description"]'), dialog]) {
        await expectWrapped(target);
      }
    };

    await page.getByTestId('outline-entity-4').click();
    await page.getByTestId('property-row-1').getByLabel(`${longType}.${longProp} 속성 삭제`).click();
    await expect(page.getByRole('alertdialog')).toContainText(longProp);
    await expectNoOverflow();
    await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click();

    await page.getByTestId('outline-relation-4').click();
    await page.getByTestId('relation-delete-trigger').click();
    await expect(page.getByRole('alertdialog')).toContainText(longRel);
    await expectNoOverflow();
  });

  // 옛 모달의 "타입을 삭제하면 그 타입과 참조 관계가 저장 payload에서 함께 제거된다"를 이식한다 —
  // 다만 요소 단위 API는 payload를 조립하는 대신 DELETE 한 번을 보내고 서버가 deletedRelationIds로
  // 무엇이 CASCADE로 함께 사라졌는지 알려준다(useOntologyElement.ts). 확인 다이얼로그의 안내 문구만
  // 검증하던 기존 테스트에 실제 삭제 요청·아웃라인 반영까지 더한다 — 문구가 맞아도 삭제 자체가
  // 안 나가거나 관계가 화면에 남아 있으면 안 된다.
  test('타입 삭제 확인 후 DELETE가 나가고 그 타입과 참조 관계가 아웃라인에서 함께 사라진다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // Building(id=2)은 두 관계의 끝점이다 — OCCURRED_AT(id=1, object=Building)과 HAS_EQUIPMENT(id=4, subject=Building).
    await openInspector(page, 2);

    await page.getByTestId('entity-delete-trigger').click();

    const affected = page.getByTestId('delete-type-affected-relations');
    await expect(affected).toContainText('함께 삭제되는 관계 2개');
    await expect(affected).toContainText('Incident → OCCURRED_AT → Building');
    await expect(affected).toContainText('Building → HAS_EQUIPMENT → Equipment');

    // 응답을 즉시(mockApi 기본값) 준다 — NEW-1(Task 6 리뷰 라운드2)이 겨냥하는 실패 조건이 바로
    // 이 "빠른 응답" 경로다. 검증해 보니(직접 소스에서 아래 focus() 호출을 지워보고 확인) 다이얼로그가
    // 닫히는 시점에 트리거가 아직 DOM에 남아 있으면 공유 dialog.tsx의 자동 복귀가 일단 트리거로
    // 성공하지만, 뮤테이션이 곧바로 성공해 인스펙터가 갈아치워지며 트리거가 사라지면 포커스가
    // 순간적으로 <body>로 떨어진다 — 그 뒤 dialog.tsx의 restoreFocusRef 안전망(M-2)이 지연 끝에
    // 스스로 복구하긴 하지만(관측상 최대 ~1초), 그 사이의 <body> 유실 구간 자체가 회귀다(#328류,
    // 스크린리더 사용자에게는 그 순간 컨텍스트를 잃은 것으로 들린다). 그래서 이 단언은 Playwright의
    // 자동 재시도(toBeFocused)가 아니라 단발 page.evaluate()로 "그 즉시"의 activeElement를 확인한다
    // — 재시도형 단언은 안전망이 뒤늦게 복구하는 순간까지 기다렸다 통과해 버려 이 회귀를 가린다.
    const capture = await mockApi(
      page,
      'DELETE',
      '/api/v1/ontology/1/entity-types/2',
      { schemaVersion: 2, deletedRelationIds: [1, 4] },
      { capture: true },
    );
    await expect(page.getByTestId('entity-delete-confirm')).toHaveAttribute('data-variant', 'destructive'); // WD-13
    await page.getByTestId('entity-delete-confirm').click();

    // 삭제 성공 → 선택이 비워지고 편집 패널이 닫힌다(RelationInspector 삭제와 동일한 패턴, WD-1961).
    await expect(page.getByTestId('model-inspector')).toBeHidden();
    // 포커스 복귀(M-2/NEW-1, Task 6 리뷰) — 단발 확인이라 재시도로 뒤늦게 성공하는 걸 놓치지 않는다.
    const activeElement = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      label: document.activeElement?.getAttribute('aria-label'),
    }));
    expect(activeElement).toEqual({ tag: 'BUTTON', label: '타입 추가' });

    await capture.waitForRequest();
    // 타입 자신과, CASCADE로 함께 사라진 관계 2건이 모두 아웃라인에서 사라진다.
    await expect(page.getByTestId('outline-entity-2')).toHaveCount(0);
    await expect(page.getByTestId('outline-relation-1')).toHaveCount(0);
    await expect(page.getByTestId('outline-relation-4')).toHaveCount(0);
    // 삭제와 무관한 관계(id=2, Incident→Cause)는 그대로 남는다 — 필터가 과도하게 지우지 않았는지 확인.
    await expect(page.getByTestId('outline-relation-2')).toBeVisible();
  });

});

/**
 * RelationInspector(Task 5) — 관계 생성·편집·삭제 E2E.
 * factory 트리플: OCCURRED_AT(id=1, Incident→Building) 등 6개(ontology.factory.ts 참고).
 * Damage(id=4)→Regulation(id=6)은 기존 트리플에 없는 조합이라 생성 테스트에 쓴다.
 */
test.describe('RelationInspector — 관계 생성·편집·삭제', () => {
  // 편집 모드를 켜고 지정한 관계(outline-relation-{id})를 선택해 인스펙터를 연 상태까지 준비한다.
  async function openRelationInspector(page: Page, relationId: number) {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await openEditMode(page);
    await page.getByTestId(`outline-relation-${relationId}`).click();
  }

  // I-1(S2 최종 리뷰) — 엔티티 타입 삭제(#328류)와 같은 계열의 결함: 삭제 트리거가 onDeleted로
  // 인스펙터와 함께 언마운트되는데, 포커스를 옮기는 코드가 아예 없어 <body>로 떨어졌다.
  // toBeFocused() 를 쓰는 이유는 속성 삭제 포커스 시험 주석과 같다 — 이 대화상자도 restoreFocusRef 를
  // 넘기지 않아 「타입 추가」로 옮기는 것은 앱 코드뿐이다(WD-921). 엔티티 타입 삭제 시험은 restoreFocusRef 를
  // 넘기므로 단발 evaluate 를 유지한다.
  test('관계 삭제 성공 시 포커스가 "타입 추가" 버튼으로 복귀한다(지연 응답에서도 body 유실 없음)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openRelationInspector(page, 4); // HAS_EQUIPMENT(Building→Equipment)

    await page.route(
      (url) => url.pathname === '/api/v1/ontology/1/relations/4',
      async (route) => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        await new Promise((resolve) => setTimeout(resolve, 300));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createVersionOnly()),
        });
      },
    );

    await page.getByTestId('relation-delete-trigger').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
    await expect(page.getByTestId('model-inspector')).toBeHidden();
    await expect(page.getByRole('button', { name: '타입 추가' })).toBeFocused();
  });

});

test.describe('EntityInspector — 속성 행 폭(WD-188)', () => {
  // 편집 패널(320px 고정)에 이름·자료형·단위·삭제를 한 줄로 몰아 이름 칸 글자 영역이 17px 만 남던 결함의 회귀 가드.
  // 입력 요소의 scrollWidth 는 브라우저마다 글자 넘침을 반영하는지 보장되지 않으므로, 값의 실제 글자 폭을
  // 같은 글꼴로 canvas 에 재서 칸의 글자 영역(clientWidth - 좌우 padding)과 직접 비교한다.
  async function textFits(locator: Locator) {
    return locator.evaluate((el) => {
      const style = getComputedStyle(el);
      const text = el instanceof HTMLInputElement ? el.value : (el.textContent ?? '');
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = style.font;
      const textWidth = ctx.measureText(text).width;
      const contentWidth = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return { text, textWidth, contentWidth, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    });
  }

  test('1440×900 에서 기존 속성·새 속성 폼의 이름과 자료형이 잘리지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    // Damage(4)의 속성 이름을 결함 재현에 쓰인 정도 길이의 영문 이름으로 바꾼다 — page.route 는 나중 등록이 앞선다.
    const schema = createOntologySchema();
    await mockApi(page, 'GET', '/api/v1/ontology/1', {
      ...schema,
      entities: schema.entities.map((e) =>
        e.id === 4 ? { ...e, properties: e.properties.map((p) => ({ ...p, name: 'construction_year' })) } : e,
      ),
    });
    await openEditMode(page);
    await page.getByTestId('outline-entity-4').click();

    // 기존 속성 행 — 이름 전체가 글자 영역 안에 들어가고, 자료형 「number」가 잘리지 않는다.
    const row = page.getByTestId('property-row-1');
    const nameInput = row.getByLabel('Damage.construction_year 속성 이름');
    await expect(nameInput).toHaveValue('construction_year');
    const name = await textFits(nameInput);
    expect(name.textWidth).toBeLessThanOrEqual(name.contentWidth);
    expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);

    const typeValue = row.getByLabel('Damage.construction_year 속성 타입').locator('[data-slot="select-value"]');
    await expect(typeValue).toHaveText('number');
    const type = await textFits(typeValue);
    expect(type.textWidth).toBeLessThanOrEqual(type.contentWidth);
    expect(type.scrollWidth).toBeLessThanOrEqual(type.clientWidth);

    // 새 속성 추가 폼 — 같은 길이의 이름과 자료형 number 를 넣어도 잘리지 않는다.
    const form = page.getByTestId('add-property-form');
    await form.getByLabel('새 속성 이름').fill('construction_year');
    await form.getByLabel('새 속성 타입').click();
    await page.getByRole('option', { name: 'number' }).click();
    const newName = await textFits(form.getByLabel('새 속성 이름'));
    expect(newName.textWidth).toBeLessThanOrEqual(newName.contentWidth);
    expect(newName.scrollWidth).toBeLessThanOrEqual(newName.clientWidth);

    const newTypeValue = form.getByLabel('새 속성 타입').locator('[data-slot="select-value"]');
    await expect(newTypeValue).toHaveText('number');
    const newType = await textFits(newTypeValue);
    expect(newType.textWidth).toBeLessThanOrEqual(newType.contentWidth);
    expect(newType.scrollWidth).toBeLessThanOrEqual(newType.clientWidth);
  });
});
