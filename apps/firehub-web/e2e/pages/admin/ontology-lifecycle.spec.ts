import type { CreateOntologyRequest, OntologySummary } from '@/types/ontology';

import {
  createArchivedOntologySummary,
  createDraftOntologySummary,
  createOntologySummaries,
  MAPPING_ONTOLOGY_ID,
} from '../../factories/mapping.factory';
import { createOntologyGraph, createOntologySchema } from '../../factories/ontology.factory';
import { mockOntologyGraph, setupAdminAuth } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { clickDialogBackdrop, expectNoOuterScroll } from '../../fixtures/dialog.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit'; // WD-903: 첫 진입 직후 클릭은 대상이 보일 때까지 먼저 기다린다

// 지식 모델 탭의 온톨로지 생명주기 — 선택·생성·활성화·은퇴·삭제.
test.describe('온톨로지 생명주기', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/ontology', createOntologySchema());
    await mockOntologyGraph(page, createOntologyGraph());
    await mockApi(page, 'GET', '/api/v1/ontologies', [
      ...createOntologySummaries(),
      createDraftOntologySummary(),
      createArchivedOntologySummary(),
    ]);
    await mockApi(page, 'GET', '/api/v1/ontology/1', createOntologySchema());
  });

  test(
    '선택기에서 온톨로지를 고르면 해당 스키마를 조회한다',
    { tag: '@smoke' },
    async ({ authenticatedPage: page }) => {
      const otherSchema = createOntologySchema({ domain: '건축물 대장', schemaVersion: 3 });
      const capture = await mockApi(page, 'GET', '/api/v1/ontology/2', otherSchema, { capture: true });
      await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));

      await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
      await page.getByRole('option', { name: '건축물 대장' }).click();

      // 선택 → by-id 조회가 실제로 발생해야 한다(선택기가 표시만 바꾸는 것이 아님을 검증).
      await capture.waitForRequest();
      await expect(page.getByRole('combobox', { name: '온톨로지 선택' })).toContainText('건축물 대장');
    },
  );

  test('새 온톨로지는 도메인명만 받아 draft로 생성된다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'POST', '/api/v1/ontologies', 5, { status: 201, capture: true });
    await mockApi(page, 'GET', '/api/v1/ontology/5', createOntologySchema({ domain: '신규 도메인', entities: [], relations: [] }));
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '새 온톨로지' }));

    await page.getByRole('button', { name: '새 온톨로지' }).click();
    await page.getByLabel('도메인').fill('신규 도메인');
    await page.getByRole('button', { name: '만들기' }).click();

    // 입력 → API payload 검증. status가 draft가 아니면 사람 검토 없이 운영에 들어간다.
    const req = await capture.waitForRequest();
    const payload = req.payload as CreateOntologyRequest;
    expect(payload).toMatchObject({ domain: '신규 도메인', status: 'draft', entities: [], relations: [] });
  });

  // WD-817: 「만들기」는 늘 켜져 있어 비우고 누르기 전에는 도메인이 필수인지 알 수 없었다 — 라벨에 FormField 와 같은
  // 필수 표시(*)를 달고, 칸은 aria-required 다. 비운 채 만들면 오류가 칸 아래에 나고 aria-describedby 로 칸에 이어진다.
  test('생성 다이얼로그의 도메인은 필수 표시가 있고 빈 값 오류가 칸에 이어진다 (WD-817)', async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(page, 'POST', '/api/v1/ontologies', 5, { status: 201, capture: true });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '새 온톨로지' }));

    await page.getByRole('button', { name: '새 온톨로지' }).click();
    const dialog = page.getByTestId('ontology-create-dialog');
    const label = dialog.locator('label[for="ontology-domain"]');
    await expect(label).toHaveText('도메인*');
    await expect(label.locator('span.text-destructive')).toHaveText('*');
    const input = dialog.locator('#ontology-domain');
    await expect(input).toHaveAttribute('aria-required', 'true');

    // 비운 채 만들기 → 요청 없이 칸 아래 오류, 칸에 이어짐(기존 제출 시 오류 동작 유지)
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(dialog.locator('#ontology-domain-error')).toHaveText('도메인명을 입력하세요.');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(input).toHaveAccessibleDescription('도메인명을 입력하세요.');
    expect(capture.requests).toHaveLength(0);
  });

  // WD-1495: 도메인명은 타입·속성·관계 이름과 같은 100자 상한 — 생성 다이얼로그 칸이 maxlength=100 이라 150자를 넣어도 100자만 들어가
  // 만들기 요청에 100자가 실린다(500자 이름이 그대로 저장돼 콤보박스·표에서 잘려 보이던 결함).
  test(
    '생성 다이얼로그 도메인 칸은 150자를 넣어도 100자에서 멈추고 요청에도 100자만 실린다 (WD-1495)',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      const capture = await mockApi(page, 'POST', '/api/v1/ontologies', 5, { status: 201, capture: true });
      await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '새 온톨로지' }));

      await page.getByRole('button', { name: '새 온톨로지' }).click();
      const dialog = page.getByTestId('ontology-create-dialog');
      const input = dialog.locator('#ontology-domain');
      await expect(input).toHaveAttribute('maxlength', '100');
      await input.fill('가'.repeat(150));
      await expect(input).toHaveValue('가'.repeat(100));

      await dialog.getByRole('button', { name: '만들기' }).click();
      const req = await capture.waitForRequest();
      expect((req.payload as { domain: string }).domain).toBe('가'.repeat(100));
    },
  );

  // WD-818: 빈 값·서버 오류가 나면 스크린리더가 바로 읽도록 오류 문구가 role=alert 이고, 포커스는 「만들기」 버튼에
  // 남지 않고 고칠 도메인 칸으로 돌아간다(로그인·프로필 폼과 같은 동작).
  test('빈 도메인 제출 시 오류가 알림되고 포커스가 도메인 칸으로 간다 (WD-818)', async ({
    authenticatedPage: page,
  }) => {
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '새 온톨로지' }));
    await page.getByRole('button', { name: '새 온톨로지' }).click();
    const dialog = page.getByTestId('ontology-create-dialog');
    const input = dialog.locator('#ontology-domain');
    const createButton = dialog.getByRole('button', { name: '만들기' });

    await createButton.focus();
    await page.keyboard.press('Enter');
    const alert = dialog.getByRole('alert');
    await expect(alert).toHaveText('도메인명을 입력하세요.');
    await expect(alert).toHaveAttribute('id', 'ontology-domain-error');
    await expect(input).toHaveAttribute('aria-describedby', /ontology-domain-error/);
    await expect(input).toBeFocused();
  });

  test('도메인 중복(409) 오류가 나도 포커스가 도메인 칸으로 돌아간다 (WD-818)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(
      page,
      'POST',
      '/api/v1/ontologies',
      { message: '이미 같은 도메인의 온톨로지가 있습니다: 화재조사 보고서' },
      { status: 409 },
    );
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '새 온톨로지' }));
    await page.getByRole('button', { name: '새 온톨로지' }).click();
    const dialog = page.getByTestId('ontology-create-dialog');
    const input = dialog.locator('#ontology-domain');
    await input.fill('화재조사 보고서');
    await dialog.getByRole('button', { name: '만들기' }).click();

    await expect(dialog.getByRole('alert')).toHaveText('이미 같은 도메인의 온톨로지가 있습니다: 화재조사 보고서');
    await expect(input).toBeFocused();
  });

  test('도메인명 중복(409)은 필드 에러로 표시된다', async ({ authenticatedPage: page }) => {
    // 실제 백엔드 페이로드(GlobalExceptionHandler.handleIllegalState → ErrorResponse.message = ex.getMessage())를
    // 그대로 목킹한다 — 코드리뷰 결함 #1: 친절한 한국어를 임의로 목킹하면 실제 도메인 중복 사전 검사가
    // 없어도(또는 DataIntegrityViolationException의 영문 문구로 새도) 이 테스트가 눈치채지 못한다.
    await mockApi(
      page,
      'POST',
      '/api/v1/ontologies',
      { message: '이미 같은 도메인의 온톨로지가 있습니다: 화재조사 보고서' },
      { status: 409 },
    );
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '새 온톨로지' }));

    await page.getByRole('button', { name: '새 온톨로지' }).click();
    await page.getByLabel('도메인').fill('화재조사 보고서');
    await page.getByRole('button', { name: '만들기' }).click();

    await expect(page.getByText('이미 같은 도메인의 온톨로지가 있습니다: 화재조사 보고서')).toBeVisible();
    // 다이얼로그가 닫히지 않아야 사용자가 이름을 고칠 수 있다.
    await expect(page.getByLabel('도메인')).toBeVisible();
  });

  test('비-ADMIN에게는 생성·편집 컨트롤이 보이지 않는다', async ({ authenticatedPage: page }) => {
    // setupAdminAuth를 덮어써 일반 사용자로 만든다.
    await mockApi(page, 'GET', '/api/v1/users/me', {
      id: 2, username: 'user', email: 'user@test.com', roles: [{ id: 2, name: 'USER' }], enabled: true,
    });
    await mockApi(
      page,
      'GET',
      '/api/v1/ontology/3',
      createOntologySchema({ domain: '소방시설 점검', entities: [], relations: [] }),
    );
    // WD-961: toBeHidden 은 요소가 없어도 통과하므로, 숨김을 판정하는 두 조건이 갖춰진 뒤에 단언한다.
    // ① 선택 온톨로지 스키마(「수정 모드」 조건) — schema-graph 로 본다. 기본 선택(첫 active, id 1)의 beforeEach 스키마에
    //    타입이 있어 그래프가 그려진다(위 id 3 빈 스키마는 뒤에 고르는 초안 것 — 빈 스키마면 OntologyEmptyState).
    // ② 권한(useCanWriteOntology = isAdmin || ontology:write) — 응답이 도착해도 React Query 가 저장하고 React 가 다시 그리기
    //    전에는 useCanWriteOntology 가 옛 값(권한 없음 = false)을 보므로 두 버튼이 이미 숨어 있어 toBeHidden 이 틈에서 헛통과한다.
    //    그래서 네트워크 응답이 아니라 **같은 권한 쿼리가 반영돼야만 그려지는 보이는 신호**를 기다린다:
    //    권한 목록에 user:read 를 주고 사이드바 「사용자 관리」(permission: 'user:read' 로 갈리는 항목, AppLayout)를 기다린다.
    //    이 항목은 ontology:write 가 없는 같은 권한 목록에서만 나타나므로, 보이는 순간 useMyPermissions 결과가 화면에 반영된 것이다.
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['dataset:read', 'user:read']);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByTestId('schema-graph'));
    await expect(page.getByRole('link', { name: '사용자 관리' })).toBeVisible();

    await expect(page.getByRole('button', { name: '새 온톨로지' })).toBeHidden();
    // 전체 문서 모달과 그 "편집" 버튼은 Task 6에서 제거됐다 — 유일한 편집 진입점인 "수정 모드"
    // 토글의 비-ADMIN 숨김을 대신 확인한다.
    await expect(page.getByRole('button', { name: '수정 모드' })).toBeHidden();

    // draft 온톨로지를 선택해도 배너의 안내 문구는 보이되(비-ADMIN에게도 유용한 정보) 활성화 액션은 숨겨야 한다(스펙 271행).
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: '소방시설 점검' }).click();
    await expect(page.getByTestId('ontology-status-banner')).toContainText('이 온톨로지는 초안입니다.');
    await expect(page.getByRole('button', { name: '활성화' })).toBeHidden();
  });

  // WD-128: 편집 진입점은 역할 이름(ADMIN)이 아니라 서버와 같은 ontology:write 권한으로 연다.
  test('비-ADMIN이라도 ontology:write 권한이 있으면 생성·수정 모드·활성화를 쓸 수 있다 (WD-128)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/users/me', {
      id: 2, username: 'kgedit', email: 'kgedit@test.com', roles: [{ id: 5, name: 'KG_EDITOR' }], enabled: true,
    });
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['dataset:read', 'ontology:write']);
    await mockApi(
      page,
      'GET',
      '/api/v1/ontology/3',
      createOntologySchema({ domain: '소방시설 점검', entities: [], relations: [] }),
    );
    const transition = await mockApi(page, 'PATCH', '/api/v1/ontology/3/status', {}, { capture: true });
    await page.goto('/knowledge-graph/model');

    await expect(page.getByRole('button', { name: '새 온톨로지' })).toBeVisible();
    await expect(page.getByRole('button', { name: '수정 모드' })).toBeVisible();

    // draft 온톨로지 배너의 활성화 액션도 열리고, 누르면 상태 전이 요청이 나간다.
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: '소방시설 점검' }).click();
    await page.getByTestId('ontology-status-banner').getByRole('button', { name: '활성화' }).click();
    await expect.poll(() => transition.requests.length).toBe(1);
    expect(transition.requests[0].payload).toEqual({ status: 'active' });
  });

  test('관리 다이얼로그가 카운트와 수정일을 셀 단위로 보여준다', async ({ authenticatedPage: page }) => {
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /온톨로지 관리/ }).click();

    const dialog = page.getByTestId('ontology-manage-dialog');
    await expect(dialog).toBeVisible();

    const fireRow = dialog.getByRole('row', { name: /화재조사 보고서/ });
    // exact: true — 수정일 셀(예: "오후 6:00:00")이 시각 표기에 우연히 "6"을 포함해 서브스트링 매칭 시 충돌한다.
    await expect(fireRow.getByRole('cell', { name: '6', exact: true })).toBeVisible();
    await expect(fireRow.getByRole('cell', { name: '3개 데이터셋', exact: true })).toBeVisible();
    // "기본 온톨로지" 개념은 #678에서 제거됐다 — 참조 데이터셋(3개)이 있어 삭제 불가 사유가
    // 버튼 대신 표시된다(모든 온톨로지가 동일한 참조 기반 규칙을 따른다).
    await expect(fireRow.getByText('3개 데이터셋이 사용 중')).toBeVisible();
    await expect(fireRow.getByRole('button', { name: '삭제' })).toBeHidden();
  });

  // 회귀 방지(#417) — 관리 다이얼로그 테이블이 헤더의 OntologySelect(활성/초안·은퇴 그룹핑)와
  // 다른 정보 구조(그룹핑 없음)를 갖던 불일치. 활성 → 초안 → 은퇴 순 섹션 헤더가 나타나고,
  // 각 그룹 아래에 해당 상태의 온톨로지만 놓이는지 순서까지 확인한다(단순 존재 확인이 아님).
  test('관리 다이얼로그가 활성/초안/은퇴 섹션으로 그룹핑된다(회귀, #417)', async ({ authenticatedPage: page }) => {
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /온톨로지 관리/ }).click();

    const dialog = page.getByTestId('ontology-manage-dialog');
    await expect(dialog).toBeVisible();

    // beforeEach 목킹: 활성 2건(화재조사 보고서, 건축물 대장) + 초안 1건(소방시설 점검) +
    // 은퇴 1건(구 화재조사(2024)) — 원래 순서(활성→활성→초안→은퇴)와 그룹 순서가 우연히
    // 같지 않도록, 그룹 헤더가 실제로 상태별 경계를 나누고 있는지 행 텍스트 순서로 검증한다.
    const rowTexts = await dialog.locator('table tbody tr').allTextContents();
    const trimmed = rowTexts.map((t) => t.trim());

    const activeHeaderIdx = trimmed.findIndex((t) => t.startsWith('활성 '));
    const draftHeaderIdx = trimmed.findIndex((t) => t.startsWith('초안 '));
    const archivedHeaderIdx = trimmed.findIndex((t) => t.startsWith('은퇴 '));
    expect(activeHeaderIdx).toBeGreaterThanOrEqual(0);
    expect(draftHeaderIdx).toBeGreaterThan(activeHeaderIdx);
    expect(archivedHeaderIdx).toBeGreaterThan(draftHeaderIdx);

    const fireIdx = trimmed.findIndex((t) => t.includes('화재조사 보고서'));
    const buildingIdx = trimmed.findIndex((t) => t.includes('건축물 대장'));
    const inspectionIdx = trimmed.findIndex((t) => t.includes('소방시설 점검'));
    const oldFireIdx = trimmed.findIndex((t) => t.includes('구 화재조사(2024)'));

    // 활성 항목들은 활성 헤더 다음 & 초안 헤더 이전에 놓인다.
    expect(fireIdx).toBeGreaterThan(activeHeaderIdx);
    expect(fireIdx).toBeLessThan(draftHeaderIdx);
    expect(buildingIdx).toBeGreaterThan(activeHeaderIdx);
    expect(buildingIdx).toBeLessThan(draftHeaderIdx);
    // 초안 항목은 초안 헤더와 은퇴 헤더 사이.
    expect(inspectionIdx).toBeGreaterThan(draftHeaderIdx);
    expect(inspectionIdx).toBeLessThan(archivedHeaderIdx);
    // 은퇴 항목은 은퇴 헤더 다음.
    expect(oldFireIdx).toBeGreaterThan(archivedHeaderIdx);
  });

  // 회귀 방지(#416) — 도메인명이 매우 긴 온톨로지가 관리 다이얼로그 테이블에 있으면 도메인 셀이
  // 줄바꿈 없이 한 줄로 truncate 돼야 한다. TableCell에 max-width가 없으면 텍스트가 그대로 렌더돼
  // 다이얼로그(sm:max-w-3xl) 전체 레이아웃이 무너진다(원본 결함, #409와 동일 패턴이나 다른 컴포넌트).
  // scrollWidth > clientWidth로 "잘려서 넘치는 텍스트가 있다"는 사실을, height로 "그 셀이 한 줄
  // 높이만 차지한다"는 사실을 각각 확인해야 truncate가 실제로 적용됐다는 증거가 된다.
  test('도메인명이 매우 긴 온톨로지도 관리 다이얼로그에서 한 줄로 truncate 된다(회귀, #416)', async ({
    authenticatedPage: page,
  }) => {
    const longDomain = '가나다라마바사아자차'.repeat(50);
    await mockApi(
      page,
      'GET',
      '/api/v1/ontologies',
      createOntologySummaries([
        {
          id: MAPPING_ONTOLOGY_ID,
          domain: '화재조사 보고서',
          schemaVersion: 1,
          status: 'active',
          entityCount: 6,
          datasetCount: 3,
          updatedAt: '2026-04-12T09:00:00Z',
        },
        {
          id: 99,
          domain: longDomain,
          schemaVersion: 1,
          status: 'draft',
          entityCount: 0,
          datasetCount: 0,
          updatedAt: '2026-08-01T09:00:00Z',
        },
      ]),
    );
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /온톨로지 관리/ }).click();

    const dialog = page.getByTestId('ontology-manage-dialog');
    const longRow = dialog.getByRole('row', { name: new RegExp(longDomain.slice(0, 20)) });
    // truncate 대상은 title 속성이 붙은 도메인 셀이다 — hover로 잘린 전체 이름을 확인할 수 있어야 한다.
    const domainCell = longRow.locator('td[title]').first();
    await expect(domainCell).toHaveAttribute('title', longDomain);

    const { scrollWidth, clientWidth, height } = await domainCell.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, height: rect.height };
    });
    // 텍스트가 잘려 넘친다(= truncate 대상이 실제로 존재) + 셀은 한 줄 높이만 차지한다(= 줄바꿈되지
    // 않았다). 둘 다 참이어야 max-width+truncate가 실제로 동작한 것이다.
    expect(scrollWidth).toBeGreaterThan(clientWidth);
    // 셀 패딩(p-2)을 감안해도 두 줄 이상으로 줄바꿈되면 60px를 넘긴다 — 한 줄임을 넉넉히 보장한다.
    expect(height).toBeLessThan(60);
  });

  test('참조가 없는 온톨로지는 삭제할 수 있다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'DELETE', '/api/v1/ontology/2', null, { status: 204, capture: true });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /온톨로지 관리/ }).click();

    const dialog = page.getByTestId('ontology-manage-dialog');
    await dialog.getByRole('row', { name: /건축물 대장/ }).getByRole('button', { name: '삭제' }).click();
    await page.getByRole('button', { name: '삭제', exact: true }).last().click();

    await capture.waitForRequest();
  });

  // 보호 테스트 — 관리 창의 행은 삭제 칸에서 click 을 멈춰 이 결함이 없었다. 부품으로 옮긴 뒤에도 그대로임을 지킨다.
  test('삭제 확인 창의 배경을 눌러도 관리 창이 닫히거나 선택이 바뀌지 않는다 (WD-943)', async ({
    authenticatedPage: page,
  }) => {
    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/ontology/2', null, { status: 204, capture: true });
    const schemaCapture = await mockApi(page, 'GET', '/api/v1/ontology/2', createOntologySchema(), { capture: true });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));
    const select = page.getByRole('combobox', { name: '온톨로지 선택' });
    const selectedLabel = await select.innerText();
    await select.click();
    await page.getByRole('option', { name: /온톨로지 관리/ }).click();

    const manage = page.getByTestId('ontology-manage-dialog');
    await manage.getByRole('row', { name: /건축물 대장/ }).getByRole('button', { name: '삭제' }).click();
    const dialog = page.getByRole('alertdialog');

    await clickDialogBackdrop(page);
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toBeHidden();

    await expect(manage).toBeVisible();
    expect(deleteCapture.requests).toHaveLength(0);
    // 행 선택(onSelect)이 일어났다면 그 온톨로지 스키마를 조회한다.
    expect(schemaCapture.requests).toHaveLength(0);
    // 선택 표시도 그대로다 — 관리 창을 닫은 뒤 선택기를 본다.
    await page.keyboard.press('Escape');
    await expect(manage).toBeHidden();
    await expect(select).toHaveText(selectedLabel);
  });

  test('은퇴는 확인 다이얼로그를 거친 뒤 전용 PATCH로 status=archived만 보낸다 (#399)', async ({
    authenticatedPage: page,
  }) => {
    // 전이는 스키마 편집(PUT)이 아니라 PATCH /ontology/{id}/status 전용 경로다 — PUT으로 가면
    // schema_version이 올라가 적재 노드가 전부 "구버전"으로 뒤집힌다.
    const capture = await mockApi(page, 'PATCH', '/api/v1/ontology/2/status', null, { status: 204, capture: true });
    // PUT이 호출되면 실패해야 한다 — 낡은 경로로 되돌아가는 회귀를 잡는 가드.
    const putCapture = await mockApi(page, 'PUT', '/api/v1/ontology/2', createOntologySchema(), { capture: true });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /온톨로지 관리/ }).click();

    const row = page.getByTestId('ontology-manage-dialog').getByRole('row', { name: /건축물 대장/ });
    await row.getByRole('button', { name: '은퇴' }).click();

    // 삭제와 마찬가지로 확인 다이얼로그가 뜨고, 버튼 클릭만으로는 아직 요청이 나가지 않아야 한다(#399).
    const confirmDialog = page.getByRole('alertdialog');
    await expect(confirmDialog).toBeVisible();
    expect(capture.requests).toHaveLength(0);

    await confirmDialog.getByRole('button', { name: '은퇴', exact: true }).click();

    const req = await capture.waitForRequest();
    expect(req.payload).toEqual({ status: 'archived' });
    expect(putCapture.requests).toHaveLength(0);
  });

  test('은퇴 확인 다이얼로그는 참조 중인 데이터셋 수를 고지한다 (#399)', async ({ authenticatedPage: page }) => {
    // 참조가 있어도 은퇴 자체는 항상 허용된다(백엔드는 기본 온톨로지 여부만 검사) — 프론트가
    // 확인 다이얼로그에서 영향 범위(참조 데이터셋 수)를 보여줘 실수 클릭을 막는지만 검증한다.
    await mockApi(page, 'GET', '/api/v1/ontologies', [
      {
        id: 7,
        domain: '설비 점검',
        schemaVersion: 2,
        status: 'active',
        entityCount: 5,
        datasetCount: 4,
        updatedAt: '2026-07-01T09:00:00Z',
      },
    ]);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /온톨로지 관리/ }).click();

    await page
      .getByTestId('ontology-manage-dialog')
      .getByRole('row', { name: /설비 점검/ })
      .getByRole('button', { name: '은퇴' })
      .click();

    await expect(page.getByRole('alertdialog')).toContainText('4개 데이터셋이 이 온톨로지를 사용 중입니다');
  });

  test('참조 중 삭제 시도(409)는 사유를 토스트로 보여준다', async ({ authenticatedPage: page }) => {
    // 관리 다이얼로그는 사유를 미리 보여주지만, 동시 바인딩 상황에서는 409가 올 수 있다.
    await mockApi(page, 'DELETE', '/api/v1/ontology/2', { message: '2개 데이터셋이 사용 중입니다. 은퇴(archived)를 사용하세요.' }, { status: 409 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /온톨로지 관리/ }).click();

    await page
      .getByTestId('ontology-manage-dialog')
      .getByRole('row', { name: /건축물 대장/ })
      .getByRole('button', { name: '삭제' })
      .click();
    await page.getByRole('button', { name: '삭제', exact: true }).last().click();

    await expect(page.getByText(/2개 데이터셋이 사용 중입니다/)).toBeVisible();
  });

  test('초안 온톨로지는 warning 배너와 활성화 버튼을 보여준다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/ontology/3', createOntologySchema({ domain: '소방시설 점검', entities: [], relations: [] }));
    const capture = await mockApi(page, 'PATCH', '/api/v1/ontology/3/status', null, { status: 204, capture: true });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));

    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /소방시설 점검/ }).click();

    const banner = page.getByTestId('ontology-status-banner');
    await expect(banner).toHaveAttribute('data-variant', 'warning');
    await expect(banner).toContainText('초안입니다');

    await banner.getByRole('button', { name: '활성화' }).click();
    const req = await capture.waitForRequest();
    // 본문은 status 하나뿐이어야 한다 — 스키마를 실어 보내면 전이 경로가 다시 본문 조회에 묶인다.
    expect(req.payload).toEqual({ status: 'active' });
  });

  test('빈 초안 활성화가 400이면 서버 사유를 토스트로 보여준다', async ({ authenticatedPage: page }) => {
    // 완전성 게이트는 서버에만 있다 — 프론트가 본문을 안 보내게 된 뒤로는 더더욱 서버 메시지가 유일한 안내다.
    await mockApi(page, 'GET', '/api/v1/ontology/3', createOntologySchema({ domain: '소방시설 점검', entities: [], relations: [] }));
    await mockApi(
      page,
      'PATCH',
      '/api/v1/ontology/3/status',
      { message: '엔티티 타입은 최소 1개 이상이어야 합니다.' },
      { status: 400 },
    );
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));

    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /소방시설 점검/ }).click();
    await page.getByTestId('ontology-status-banner').getByRole('button', { name: '활성화' }).click();

    await expect(page.getByText('엔티티 타입은 최소 1개 이상이어야 합니다.')).toBeVisible();
  });

  test('은퇴 온톨로지는 info 배너를 보여주고 편집 버튼을 숨긴다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/ontology/4', createOntologySchema({ domain: '구 화재조사(2024)' }));
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));

    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /구 화재조사/ }).click();

    const banner = page.getByTestId('ontology-status-banner');
    await expect(banner).toHaveAttribute('data-variant', 'info');
    await expect(banner).toContainText('은퇴한 온톨로지');
    // 은퇴 상태는 편집 불가 — 서버도 409로 거부하므로 버튼 자체를 숨긴다. 전체 문서 모달의 "편집"
    // 버튼은 Task 6에서 제거됐으므로 그 자리를 대체한 "수정 모드" 토글로 같은 게이팅을 확인한다.
    await expect(page.getByRole('button', { name: '수정 모드' })).toBeHidden();
    await expect(banner.getByRole('button', { name: '복귀' })).toBeVisible();
  });

  // Task 6 이전에는 이 CTA가 전체 문서 모달(OntologyEditDialog)을 열었다 — 모달이 사라지면서
  // "편집기를 연다"는 이제 수정 모드를 켜는 것을 뜻한다. S3 Task 4부터는 수정 모드와 함께 생성 폼도
  // 곧바로 열려("첫 타입 만들기") 아웃라인의 "타입 추가"를 다시 찾지 않고 바로 입력할 수 있는지까지
  // 입력→API→UI로 검증한다(빈 상태였던 캔버스가 SchemaGraph로 바뀌는 것까지 — CTA 클릭만으로는
  // 아무것도 증명하지 않는다). CTA 문구·예시 트리플 자체의 상세 검증은 ontology-canvas.spec.ts의
  // 빈 상태 테스트가 맡는다 — 여기는 이 도메인(생명주기 전환에 따른 온톨로지 선택)과 결합된 시나리오다.
  test('엔티티가 없으면 빈 상태 CTA가 수정 모드와 생성 폼을 함께 열고, 첫 타입을 만들면 캔버스가 나타난다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/ontology/3', createOntologySchema({ domain: '소방시설 점검', entities: [], relations: [] }));
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));

    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /소방시설 점검/ }).click();

    await expect(page.getByText('아직 엔티티 타입이 없습니다')).toBeVisible();
    await page.getByRole('button', { name: '첫 타입 만들기' }).click();

    // 수정 모드가 켜지고 생성 폼이 곧바로 열린다 — 엔티티가 0개라 캔버스 자리는 빈 상태 그대로지만,
    // 인스펙터 pane에는 이미 "새 타입 만들기" 폼이 떠 있다(아웃라인의 "타입 추가"를 다시 누를 필요가 없다).
    await expect(page.getByRole('button', { name: '수정 모드' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();

    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/ontology/3/entity-types',
      { schemaVersion: 2, entityType: { id: 1, type: 'Building', description: '', naming: '', resolution: 'embedding', properties: [] } },
      { capture: true },
    );
    await page.getByLabel('타입 이름').fill('Building');
    // exact: true — 엔티티가 여전히 0개인 동안(POST 응답 전) 빈 상태 CTA("첫 타입 만들기")도 함께
    // 떠 있어 부분 일치로는 strict mode 충돌이 난다.
    await page.getByRole('button', { name: '타입 만들기', exact: true }).click();

    const req = await capture.waitForRequest();
    expect(req.payload).toEqual({ type: 'Building', description: '', naming: '', resolution: 'embedding' });
    // 엔티티가 생겼으니 빈 상태 대신 스키마 캔버스가 그려진다.
    await expect(page.getByText('아직 엔티티 타입이 없습니다')).toHaveCount(0);
    await expect(page.getByTestId('schema-graph')).toBeVisible();
  });

  // 이전에는 전역 PUT /ontology가 아니라 id 스코프 PUT인지를 검증했다(#id=1을 실수로 덮어쓰는 회귀
  // 가드). 요소 단위 편집(S2)으로 바뀐 뒤에도 같은 위험이 남는다 — useOntologyElementMutations가
  // 기본 온톨로지(defaultOntologyId)가 아니라 실제 선택된 온톨로지(effectiveOntologyId)로 바인딩돼야
  // 한다. 그래서 기본이 아닌 온톨로지(id=2)를 선택한 채로 편집해 PATCH가 /ontology/2/entity-types/…로
  // 나가는지 확인한다 — 실수로 defaultOntologyId(id=1)에 바인딩됐다면 이 요청은 /ontology/1/…로
  // 나가 이 테스트가 잡아낸다.
  // 회귀 방지(#454) — 온톨로지가 많고 뷰포트가 낮으면 다이얼로그에 스크롤 컨테이너가 없어
  // 제목/닫기 버튼(위)과 마지막 행의 액션(아래)이 모두 뷰포트 밖으로 잘려 도달 불가능했다.
  // 표만 스크롤되는 별도 컨테이너로 감쌌는지, DialogHeader는 항상 뷰포트 안에 남는지 확인한다.
  test('온톨로지가 많고 뷰포트가 낮아도 표만 스크롤되고 헤더는 항상 보인다(회귀, #454)', async ({
    authenticatedPage: page,
  }) => {
    // 활성 1 + 초안 다수 + 은퇴 1 — 낮은 뷰포트(1000x480)에서 확실히 넘치도록 초안을 10개로 늘린다.
    const many: OntologySummary[] = [
      {
        id: MAPPING_ONTOLOGY_ID,
        domain: '화재조사 보고서',
        schemaVersion: 1,
        status: 'active',
        entityCount: 6,
        datasetCount: 3,
        updatedAt: '2026-04-12T09:00:00Z',
      },
      ...Array.from({ length: 10 }, (_, i) => ({
        id: 100 + i,
        domain: `초안 온톨로지 ${i}`,
        schemaVersion: 1,
        status: 'draft' as const,
        entityCount: 0,
        datasetCount: 0,
        updatedAt: '2026-08-01T09:00:00Z',
      })),
      {
        id: 200,
        domain: '마지막 은퇴 온톨로지',
        schemaVersion: 2,
        status: 'archived',
        entityCount: 1,
        datasetCount: 0,
        updatedAt: '2026-01-01T09:00:00Z',
      },
    ];
    await mockApi(page, 'GET', '/api/v1/ontologies', many);
    await page.setViewportSize({ width: 1000, height: 480 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));

    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /온톨로지 관리/ }).click();

    const dialog = page.getByTestId('ontology-manage-dialog');
    await expect(dialog).toBeVisible();

    // 다이얼로그 자체는 뷰포트 높이 이하로 제한돼 있어야 한다 — 원본 결함은 이 상한이 아예 없어
    // 콘텐츠가 뷰포트를 넘어 잘렸다.
    const dialogBox = await dialog.boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(dialogBox!.height).toBeLessThanOrEqual(480);

    // 표 스크롤 컨테이너가 실제로 넘쳐서 스크롤 가능해야 한다(= 콘텐츠가 갇혀있지 않고 접근 가능).
    const scrollContainer = page.getByTestId('ontology-manage-dialog-scroll');
    const { scrollHeight, clientHeight } = await scrollContainer.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(scrollHeight).toBeGreaterThan(clientHeight);

    // 제목과 닫기 버튼은 스크롤과 무관하게 항상 뷰포트 안에 있어야 한다(헤더가 스크롤 컨테이너 밖).
    await expect(page.getByRole('heading', { name: '온톨로지 관리' })).toBeVisible();
    const closeButton = dialog.getByRole('button', { name: '닫기' });
    const closeBox = await closeButton.boundingBox();
    expect(closeBox).not.toBeNull();
    expect(closeBox!.y).toBeGreaterThanOrEqual(0);
    expect(closeBox!.y + closeBox!.height).toBeLessThanOrEqual(480);

    // 마지막 행(은퇴된 온톨로지의 "복귀" 액션)까지 스크롤해 클릭 가능한지 확인한다 — 이 버튼이
    // scrollIntoViewIfNeeded 없이 이미 뷰포트 안에 있다면 스크롤 컨테이너가 잘못 잡힌 것이다.
    const lastRow = dialog.getByRole('row', { name: /마지막 은퇴 온톨로지/ });
    await lastRow.getByRole('button', { name: '복귀' }).scrollIntoViewIfNeeded();
    await expect(lastRow.getByRole('button', { name: '복귀' })).toBeVisible();
  });

  test('요소 편집이 선택된 온톨로지 id로 전송된다(기본 온톨로지가 아니어도)', async ({ authenticatedPage: page }) => {
    const schema = createOntologySchema({ domain: '건축물 대장', schemaVersion: 3 });
    await mockApi(page, 'GET', '/api/v1/ontology/2', schema);
    const capture = await mockApi(
      page,
      'PATCH',
      '/api/v1/ontology/2/entity-types/1',
      { schemaVersion: 4, entityType: { ...schema.entities[0], description: '수정됨' } },
      { capture: true },
    );
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));

    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: '건축물 대장' }).click();
    await page.getByRole('button', { name: '수정 모드' }).click();
    await page.getByTestId('outline-entity-1').click();

    await page.getByLabel('설명', { exact: true }).fill('수정됨');
    await page.getByLabel('설명', { exact: true }).blur();

    const req = await capture.waitForRequest();
    expect(req.payload).toEqual({ description: '수정됨' });
  });

  // WD-1140: 바깥 overflow-hidden 을 걷은 뒤에도 보통 높이에서는 바깥 DialogContent 가 스크롤하지 않는다.
  test('관리 다이얼로그는 보통 높이(1440×900)에서 바깥이 스크롤하지 않는다 (WD-1140)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '온톨로지 선택' }));
    await page.getByRole('combobox', { name: '온톨로지 선택' }).click();
    await page.getByRole('option', { name: /온톨로지 관리/ }).click();

    const dialog = page.getByTestId('ontology-manage-dialog');
    await expect(dialog).toBeVisible();
    await expectNoOuterScroll(dialog);
  });
});
