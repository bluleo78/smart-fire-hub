import type { OntologySummary } from '@/types/ontology';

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

  // WD-1495: 도메인명은 타입·속성·관계 이름과 같은 100자 상한 — 생성 다이얼로그 칸이 maxlength=100 이라 150자를 넣어도 100자만 들어가
  // 만들기 요청에 100자가 실린다(500자 이름이 그대로 저장돼 콤보박스·표에서 잘려 보이던 결함).
  test(
    '생성 다이얼로그 도메인 칸은 150자를 넣어도 100자에서 멈추고 요청에도 100자만 실린다 (WD-1495)',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      const capture = await mockApi(page, 'POST', '/api/v1/ontologies', 5, { status: 201, capture: true });
      await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '새 지식 모델' }));

      await page.getByRole('button', { name: '새 지식 모델' }).click();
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
  test('빈 도메인 제출 시 오류가 알림되고 포커스가 도메인 칸으로 간다 (WD-818) @input', async ({
    authenticatedPage: page,
  }) => {
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '새 지식 모델' }));
    await page.getByRole('button', { name: '새 지식 모델' }).click();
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

  test('도메인 중복(409) 오류가 나도 포커스가 도메인 칸으로 돌아간다 (WD-818) @input', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(
      page,
      'POST',
      '/api/v1/ontologies',
      { message: '이미 같은 도메인의 지식 모델이 있습니다: 화재조사 보고서' },
      { status: 409 },
    );
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '새 지식 모델' }));
    await page.getByRole('button', { name: '새 지식 모델' }).click();
    const dialog = page.getByTestId('ontology-create-dialog');
    const input = dialog.locator('#ontology-domain');
    await input.fill('화재조사 보고서');
    await dialog.getByRole('button', { name: '만들기' }).click();

    await expect(dialog.getByRole('alert')).toHaveText('이미 같은 도메인의 지식 모델이 있습니다: 화재조사 보고서');
    await expect(input).toBeFocused();
  });

  // 회귀 방지(#416) — 도메인명이 매우 긴 온톨로지가 관리 다이얼로그 테이블에 있으면 도메인 셀이
  // 줄바꿈 없이 한 줄로 truncate 돼야 한다. TableCell에 max-width가 없으면 텍스트가 그대로 렌더돼
  // 다이얼로그(sm:max-w-3xl) 전체 레이아웃이 무너진다(원본 결함, #409와 동일 패턴이나 다른 컴포넌트).
  // scrollWidth > clientWidth로 "잘려서 넘치는 텍스트가 있다"는 사실을, height로 "그 셀이 한 줄
  // 높이만 차지한다"는 사실을 각각 확인해야 truncate가 실제로 적용됐다는 증거가 된다.
  test('도메인명이 매우 긴 온톨로지도 관리 다이얼로그에서 한 줄로 truncate 된다(회귀, #416) @layout', async ({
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
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '지식 모델 선택' }));
    await page.getByRole('combobox', { name: '지식 모델 선택' }).click();
    await page.getByRole('option', { name: /지식 모델 관리/ }).click();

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

  // 보호 테스트 — 관리 창의 행은 삭제 칸에서 click 을 멈춰 이 결함이 없었다. 부품으로 옮긴 뒤에도 그대로임을 지킨다.
  test('삭제 확인 창의 배경을 눌러도 관리 창이 닫히거나 선택이 바뀌지 않는다 (WD-943) @input', async ({
    authenticatedPage: page,
  }) => {
    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/ontology/2', null, { status: 204, capture: true });
    const schemaCapture = await mockApi(page, 'GET', '/api/v1/ontology/2', createOntologySchema(), { capture: true });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '지식 모델 선택' }));
    const select = page.getByRole('combobox', { name: '지식 모델 선택' });
    const selectedLabel = await select.innerText();
    await select.click();
    await page.getByRole('option', { name: /지식 모델 관리/ }).click();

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

  // 이전에는 전역 PUT /ontology가 아니라 id 스코프 PUT인지를 검증했다(#id=1을 실수로 덮어쓰는 회귀
  // 가드). 요소 단위 편집(S2)으로 바뀐 뒤에도 같은 위험이 남는다 — useOntologyElementMutations가
  // 기본 온톨로지(defaultOntologyId)가 아니라 실제 선택된 온톨로지(effectiveOntologyId)로 바인딩돼야
  // 한다. 그래서 기본이 아닌 온톨로지(id=2)를 선택한 채로 편집해 PATCH가 /ontology/2/entity-types/…로
  // 나가는지 확인한다 — 실수로 defaultOntologyId(id=1)에 바인딩됐다면 이 요청은 /ontology/1/…로
  // 나가 이 테스트가 잡아낸다.
  // 회귀 방지(#454) — 온톨로지가 많고 뷰포트가 낮으면 다이얼로그에 스크롤 컨테이너가 없어
  // 제목/닫기 버튼(위)과 마지막 행의 액션(아래)이 모두 뷰포트 밖으로 잘려 도달 불가능했다.
  // 표만 스크롤되는 별도 컨테이너로 감쌌는지, DialogHeader는 항상 뷰포트 안에 남는지 확인한다.
  test('온톨로지가 많고 뷰포트가 낮아도 표만 스크롤되고 헤더는 항상 보인다(회귀, #454) @layout', async ({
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
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '지식 모델 선택' }));

    await page.getByRole('combobox', { name: '지식 모델 선택' }).click();
    await page.getByRole('option', { name: /지식 모델 관리/ }).click();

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
    await expect(page.getByRole('heading', { name: '지식 모델 관리' })).toBeVisible();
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

  // WD-1140: 바깥 overflow-hidden 을 걷은 뒤에도 보통 높이에서는 바깥 DialogContent 가 스크롤하지 않는다.
  test('관리 다이얼로그는 보통 높이(1440×900)에서 바깥이 스크롤하지 않는다 (WD-1140) @layout', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '지식 모델 선택' }));
    await page.getByRole('combobox', { name: '지식 모델 선택' }).click();
    await page.getByRole('option', { name: /지식 모델 관리/ }).click();

    const dialog = page.getByTestId('ontology-manage-dialog');
    await expect(dialog).toBeVisible();
    await expectNoOuterScroll(dialog);
  });

  // WD-1652: 관리 창은 첫 탭 대상이 파괴 버튼 「은퇴」라, 기본 첫 포커스가 거기 놓였다.
  // 키보드로 「지식 모델 관리…」 옵션을 Enter 로 고르면 같은 Enter 가 「은퇴」를 눌러 은퇴 확인 창이 열렸다.
  // 첫 초점을 대화상자 자체에 두고, 닫으면 열게 한 콤보박스(옵션은 목록과 함께 사라짐)로 돌아가는지 지킨다.
  test('관리 창을 키보드로 열어도 Enter 가 창 안 버튼을 누르지 않고 Esc 로 닫으면 콤보박스로 돌아간다 (WD-1652) @input', async ({
    authenticatedPage: page,
  }) => {
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '지식 모델 선택' }));
    const combobox = page.getByRole('combobox', { name: '지식 모델 선택' });
    await combobox.focus();
    await page.keyboard.press('Enter');
    const option = page.getByRole('option', { name: /지식 모델 관리/ });
    await option.focus();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', { name: '지식 모델 관리' });
    await expect(dialog).toBeFocused();
    // 같은 Enter 가 첫 탭 대상 「은퇴」를 눌러 은퇴 확인 창(alertdialog)이 열리면 안 된다.
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(combobox).toBeFocused();
  });

  test('관리 창에서 행을 눌러 고르면 닫히고 콤보박스로 돌아간다 (WD-1652) @input', async ({
    authenticatedPage: page,
  }) => {
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '지식 모델 선택' }));
    const combobox = page.getByRole('combobox', { name: '지식 모델 선택' });
    await combobox.click();
    await page.getByRole('option', { name: /지식 모델 관리/ }).click();

    const dialog = page.getByRole('dialog', { name: '지식 모델 관리' });
    await expect(dialog).toBeVisible();
    // 첫 행(도메인 셀)을 누르면 그 온톨로지가 선택되고 창이 닫힌다.
    await dialog.locator('td[title]').first().click();
    await expect(dialog).toBeHidden();
    await expect(combobox).toBeFocused();
  });

  // 마우스로 열면 열릴 때 트리거를 캡처하지 못한다 — 열기 전에 다른 요소가 초점을 받았어도(포커스 이력) 닫으면 콤보박스로 돌아가야 한다.
  test('관리 창을 마우스로 열면 첫 초점이 대화상자이고, 다른 요소에 초점이 있었어도 닫기 X 로 닫으면 콤보박스로 돌아간다 (WD-1652) @input', async ({
    authenticatedPage: page,
  }) => {
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('combobox', { name: '지식 모델 선택' }));
    // 이력에 남을 다른 컨트롤에 먼저 초점을 둔다(「새 지식 모델」 버튼 — 이 창을 연 것이 아니다).
    await page.getByRole('button', { name: '새 지식 모델' }).focus();

    const combobox = page.getByRole('combobox', { name: '지식 모델 선택' });
    await combobox.click();
    await page.getByRole('option', { name: /지식 모델 관리/ }).click();

    const dialog = page.getByRole('dialog', { name: '지식 모델 관리' });
    await expect(dialog).toBeFocused();
    // 「닫기」 이름의 요소가 여럿일 수 있어 data-slot 으로 닫기 X 만 집는다.
    await dialog.locator('[data-slot=dialog-close]').click();
    await expect(dialog).toBeHidden();
    await expect(combobox).toBeFocused();
  });
});
