import type { Locator, Page } from '@playwright/test';

import { createJob,createTemplate, createTemplateSection } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupTemplateDetailMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 리포트 템플릿 상세 페이지 E2E 테스트
 * - 템플릿 로드, 빌트인/커스텀 구분, 새 템플릿 생성 폼을 검증한다.
 * - TemplateJsonEditor(CodeMirror) 비동기 렌더링으로 인해 데이터 로딩 대기가 필요하다.
 */

// 생성·편집·삭제·복제·실행 버튼은 proactive:write 가 있어야 보인다(WD-133) — 이 spec 은 쓰기 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('리포트 템플릿 상세 페이지', () => {
  test('커스텀 템플릿 상세가 올바르게 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 커스텀 템플릿(builtin: false)으로 모킹
    // createTemplate 기본값 sections: [{key:'summary', label:'요약'}, {key:'details', label:'상세 내용'}]
    const template = createTemplate({ id: 1, name: '기본 리포트 템플릿', builtin: false });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/1', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/1');

    // 템플릿 이름이 헤더에 표시되는지 확인 — 네트워크 요청 완료 후 데이터가 렌더링된다
    await expect(page.getByRole('heading', { name: '기본 리포트 템플릿' })).toBeVisible({ timeout: 10000 });

    // "커스텀" 뱃지 확인 (builtin: false)
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: '커스텀' })).toBeVisible();

    // 팩토리 sections의 레이블 '요약', '상세 내용'이 JSON 구조 뷰 또는 섹션 미리보기에 표시되는지 확인
    // TemplateJsonEditor(CodeMirror)가 JSON을 렌더링하면 section label이 텍스트로 포함된다
    // 여러 요소에 매칭될 수 있으므로 .first()를 사용해 strict mode 위반을 방지한다
    await expect(page.getByText('요약').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('상세 내용').first()).toBeVisible({ timeout: 10000 });
  });

  test('#633 회귀 — 목록 캐시가 warm한 상태에서 단건 조회가 지연되어도 무한 리렌더 없이 정상 렌더된다', async ({
    authenticatedPage: page,
  }) => {
    // #632에서 추가된 toFallbackTemplate()이 매 렌더 새 객체를 반환해, 참조 동일성(!==) 기반
    // state 조정과 만나 무한 리렌더로 크래시하던 회귀(#633)의 실제 재현 조건을 그대로 구성한다:
    // 1) 목록 탭에서 이동해 templates 목록 쿼리가 이미 캐시에 적재된(warm) 상태를 만들고
    // 2) 단건 조회(getTemplate) 응답을 지연시켜, fallback 경로가 여러 렌더에 걸쳐 활성화되게 한다.
    const template = createTemplate({ id: 3, name: '지연조회 템플릿', builtin: false });
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', []);

    // 단건 조회만 별도로 지연 응답 처리 (fallback 경로가 여러 렌더 동안 유지되도록)
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/templates/3',
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(template) });
      },
    );

    // 콘솔 에러 수집 — "Too many re-renders"가 발생하면 즉시 잡아낸다
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    // 목록 탭에서 진입해 templates 쿼리를 warm 시킨 뒤 카드 클릭으로 상세 진입 (SPA 네비게이션)
    await page.goto('/ai-insights/reports?tab=templates');
    await expect(page.getByText('지연조회 템플릿', { exact: true })).toBeVisible();
    await page.getByText('지연조회 템플릿', { exact: true }).click();

    // 크래시 화면(PageErrorBoundary)이 아니라 정상 상세 화면이 렌더되는지 확인
    await expect(page.getByRole('heading', { name: '지연조회 템플릿' })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('페이지를 불러오는 중 문제가 발생했습니다')).toHaveCount(0);

    expect(consoleErrors.some((e) => e.includes('Too many re-renders'))).toBe(false);
  });

  test('빌트인 템플릿에는 "기본" 뱃지가 표시되고 편집/삭제 버튼이 없다', async ({ authenticatedPage: page }) => {
    // setupTemplateDetailMocks는 createTemplate({ id: 1 }) 기본값(builtin: true)을 사용한다
    await setupTemplateDetailMocks(page, 1);

    await page.goto('/ai-insights/templates/1');

    // 템플릿 이름이 렌더링될 때까지 대기 (팩토리 기본값: "기본 리포트 템플릿")
    await expect(page.getByRole('heading', { name: '기본 리포트 템플릿' })).toBeVisible({ timeout: 10000 });

    // "기본" 뱃지 확인 (builtin: true)
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: '기본' })).toBeVisible();

    // 빌트인 템플릿에는 편집/삭제 버튼이 없어야 한다 (isBuiltin 조건으로 숨겨짐)
    await expect(page.getByRole('button', { name: '편집' })).not.toBeVisible();
    await expect(page.getByRole('button', { name: '삭제' })).not.toBeVisible();
  });

  test('커스텀 템플릿에는 편집 버튼이 표시된다', async ({ authenticatedPage: page }) => {
    // builtin: false 커스텀 템플릿으로 모킹
    const template = createTemplate({ id: 2, name: '커스텀 리포트', builtin: false });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/2', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/2');

    // 템플릿 이름이 렌더링될 때까지 대기
    await expect(page.getByRole('heading', { name: '커스텀 리포트' })).toBeVisible({ timeout: 10000 });

    // 커스텀 템플릿에는 편집 버튼이 표시된다
    await expect(page.getByRole('button', { name: '편집' })).toBeVisible();

    // 삭제 버튼도 표시된다
    await expect(page.getByRole('button', { name: '삭제' })).toBeVisible();
  });

  test('새 템플릿 페이지에서 생성 폼이 표시된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 새 템플릿 페이지 API 모킹 (템플릿 목록만 필요)
    await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/new');

    // "새 템플릿" 헤더 확인
    await expect(page.getByRole('heading', { name: '새 리포트 양식' })).toBeVisible();

    // 이름 입력 필드 확인
    await expect(page.locator('#tpl-name')).toBeVisible();

    // 설명 입력 필드 확인 (id="tpl-desc")
    await expect(page.locator('#tpl-desc')).toBeVisible();

    // 작성 스타일 입력 필드 확인 (id="tpl-style")
    await expect(page.locator('#tpl-style')).toBeVisible();

    // "생성" 버튼 확인
    await expect(page.getByRole('button', { name: '만들기' })).toBeVisible();
  });

  test('읽기 모드에서 섹션 구조 미리보기에 섹션 개수가 표시된다', async ({ authenticatedPage: page }) => {
    // setupTemplateDetailMocks: createTemplate 기본값 — sections 2개 (summary, details)
    await setupTemplateDetailMocks(page, 1);

    await page.goto('/ai-insights/templates/1');

    // 템플릿 이름이 렌더링될 때까지 대기
    await expect(page.getByRole('heading', { name: '기본 리포트 템플릿' })).toBeVisible({ timeout: 10000 });

    // 읽기 모드의 SectionPreview 컴포넌트에서 "개 섹션" 텍스트 확인
    // createTemplate 기본값 sections 2개 → "2개 섹션"
    await expect(page.getByText(/개 섹션/)).toBeVisible({ timeout: 10000 });
  });

  // WD-1364: 읽기 모드 좌우 카드의 섹션 제목은 같은 높이에 있어야 한다.
  // 우측 카드 제목도 CardHeader 로 감싸 좌측 카드와 같은 구조를 쓰는지 확인한다.
  test('읽기 모드 좌우 카드 섹션 제목이 같은 높이에 있다 (WD-1364)', async ({ authenticatedPage: page }) => {
    await setupTemplateDetailMocks(page, 1);

    await page.goto('/ai-insights/templates/1');
    await expect(page.getByRole('heading', { name: '기본 리포트 템플릿' })).toBeVisible({ timeout: 10000 });

    // 2열 레이아웃(lg 이상)이 유지되는 두 폭에서 같은 기준으로 검증한다
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 });

      const leftTitle = page.getByRole('heading', { name: '섹션 구조', exact: true });
      const rightTitle = page.getByRole('heading', { name: '섹션 구조 미리보기' });
      await expect(leftTitle).toBeVisible();
      await expect(rightTitle).toBeVisible();

      // 두 제목 모두 CardHeader 바로 안에 있어야 같은 위쪽 여백 기준을 쓴다
      // (data-slot 은 JSX 에 직접 적혀 있어 구조가 되돌아가도 남으므로 부모 슬롯으로 확인한다)
      await expect(leftTitle.locator('xpath=..')).toHaveAttribute('data-slot', 'card-header');
      await expect(rightTitle.locator('xpath=..')).toHaveAttribute('data-slot', 'card-header');

      // 좌우 제목의 세로 위치 차이가 1px 이내여야 같은 높이로 본다
      const leftBox = await leftTitle.boundingBox();
      const rightBox = await rightTitle.boundingBox();
      expect(leftBox).not.toBeNull();
      expect(rightBox).not.toBeNull();
      expect(Math.abs((leftBox?.y ?? 0) - (rightBox?.y ?? 0))).toBeLessThanOrEqual(1);

      // 우측 카드의 본문(CardContent)이 카드 아래 여백(py-6, 24px) 안에서 끝나 카드 밖으로 넘치지 않는지 확인한다
      // 제목에서 가장 가까운 카드를 잡아 바깥 카드가 생겨도 이 카드만 본다
      const rightCard = rightTitle.locator('xpath=ancestor::*[@data-slot="card"][1]');
      const cardBox = await rightCard.boundingBox();
      const contentBox = await rightCard.locator('[data-slot="card-content"]').boundingBox();
      expect(cardBox).not.toBeNull();
      expect(contentBox).not.toBeNull();
      expect((contentBox?.y ?? 0) + (contentBox?.height ?? 0)).toBeLessThanOrEqual(
        (cardBox?.y ?? 0) + (cardBox?.height ?? 0) - 24 + 1,
      );
    }
  });

  test('미리보기 타입별 플레이스홀더 렌더링', async ({ authenticatedPage: page }) => {
    // 다양한 타입의 섹션을 포함한 템플릿 생성
    // SectionPreview 컴포넌트가 타입별로 다른 플레이스홀더를 렌더링하는지 검증한다
    const template = createTemplate({
      id: 1,
      name: '타입별 섹션 템플릿',
      builtin: true,
      sections: [
        createTemplateSection({ key: 'summary', type: 'text', label: '텍스트 요약', instruction: '현황을 요약하세요.' }),
        createTemplateSection({ key: 'kpi', type: 'cards', label: 'KPI 지표' }),
        createTemplateSection({ key: 'data_table', type: 'table', label: '데이터 테이블' }),
      ],
    });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/1', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/1');

    // 템플릿 이름이 렌더링될 때까지 대기
    await expect(page.getByRole('heading', { name: '타입별 섹션 템플릿' })).toBeVisible({ timeout: 10000 });

    // 섹션 구조 미리보기에 섹션 레이블이 표시된다
    await expect(page.getByText('텍스트 요약').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('KPI 지표').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('데이터 테이블').first()).toBeVisible({ timeout: 10000 });

    // cards 타입 — KPI 카드 플레이스홀더('지표 1', '지표 2', '지표 3')가 렌더링된다
    await expect(page.getByText('지표 1')).toBeVisible();
    await expect(page.getByText('지표 2')).toBeVisible();
    await expect(page.getByText('지표 3')).toBeVisible();

    // table 타입 — 컬럼 헤더 플레이스홀더('열 1', '열 2', '열 3')가 렌더링된다
    await expect(page.getByText('열 1')).toBeVisible();
    await expect(page.getByText('열 2')).toBeVisible();
    await expect(page.getByText('열 3')).toBeVisible();

    // instruction이 있는 섹션 — "AI 지시:" 텍스트가 표시된다
    // 텍스트 요약 섹션의 instruction: '현황을 요약하세요.'
    // 여러 섹션에 AI 지시 텍스트가 있을 수 있으므로 .first()로 strict mode 위반을 방지한다
    await expect(page.getByText(/AI 지시:/).first()).toBeVisible();
    await expect(page.getByText('AI 지시: 현황을 요약하세요.', { exact: true })).toBeVisible();

    // 섹션 수 요약 텍스트 확인 — 3개 섹션
    await expect(page.getByText('3개 섹션')).toBeVisible({ timeout: 10000 });
  });

  test('편집 모드에서 빌더 섹션 구조가 표시된다', async ({ authenticatedPage: page }) => {
    // builtin: false 커스텀 템플릿으로 모킹 — 편집 버튼이 표시되어야 한다
    // 섹션 2개(summary: text, details: list)를 포함한다
    const template = createTemplate({
      id: 4,
      name: '편집용 템플릿',
      builtin: false,
      sections: [
        createTemplateSection({ key: 'summary', type: 'text', label: '요약 섹션' }),
        createTemplateSection({ key: 'details', type: 'list', label: '상세 목록' }),
      ],
    });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/4', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/4');

    // 템플릿 이름이 렌더링될 때까지 대기
    await expect(page.getByRole('heading', { name: '편집용 템플릿' })).toBeVisible({ timeout: 10000 });

    // 읽기 모드에서 섹션 수 확인 — 2개 섹션
    await expect(page.getByText('2개 섹션')).toBeVisible({ timeout: 10000 });

    // 편집 버튼 클릭으로 편집 모드 진입
    await page.getByRole('button', { name: '편집' }).click();

    // 편집 모드에서 빌더 탭이 표시되는지 확인 (builder/json 탭 전환)
    await expect(page.getByRole('tab', { name: '빌더' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'JSON' })).toBeVisible();

    // 빌더 탭이 기본으로 활성화되어 있는지 확인
    await expect(page.getByRole('tab', { name: '빌더' })).toHaveAttribute('data-state', 'active');

    // 편집 모드에서 섹션 트리 빌더 내 섹션 레이블이 표시된다
    // SectionTreeBuilder가 섹션 목록을 트리로 렌더링한다
    await expect(page.getByText('요약 섹션').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('상세 목록').first()).toBeVisible({ timeout: 10000 });

    // 취소 버튼으로 편집 모드 종료
    await page.getByRole('button', { name: '취소' }).click();

    // 읽기 모드로 돌아간 후 미리보기에서 섹션 수 재확인
    await expect(page.getByText('2개 섹션')).toBeVisible({ timeout: 10000 });
  });

  test('편집 모드 → JSON 탭으로 전환 시 CodeMirror 에디터가 렌더링된다', async ({ authenticatedPage: page }) => {
    // builtin: false 커스텀 템플릿으로 모킹 — 편집 버튼이 표시되어야 한다
    const template = createTemplate({ id: 5, name: 'JSON 탭 테스트 템플릿', builtin: false });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/5', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/5');
    await expect(page.getByRole('heading', { name: 'JSON 탭 테스트 템플릿' })).toBeVisible({ timeout: 10000 });

    // 편집 모드 진입
    await page.getByRole('button', { name: '편집' }).click();

    // JSON 탭 클릭
    await expect(page.getByRole('tab', { name: 'JSON' })).toBeVisible();
    await page.getByRole('tab', { name: 'JSON' }).click();

    // TemplateJsonEditor(CodeMirror)가 렌더링되어야 한다 — cm-editor 클래스 확인
    await expect(page.locator('.cm-editor').first()).toBeVisible({ timeout: 5000 });
  });

  test('편집 모드 JSON 탭 → 빌더 탭 전환 시 섹션이 동기화된다', async ({ authenticatedPage: page }) => {
    // 섹션이 있는 커스텀 템플릿 모킹
    const template = createTemplate({
      id: 6,
      name: '빌더-JSON 동기화 테스트',
      builtin: false,
      sections: [
        createTemplateSection({ key: 'summary', label: '요약 섹션' }),
      ],
    });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/6', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/6');
    await expect(page.getByRole('heading', { name: '빌더-JSON 동기화 테스트' })).toBeVisible({ timeout: 10000 });

    // 편집 모드 진입
    await page.getByRole('button', { name: '편집' }).click();

    // JSON 탭으로 전환
    await page.getByRole('tab', { name: 'JSON' }).click();
    await expect(page.locator('.cm-editor').first()).toBeVisible({ timeout: 5000 });

    // 빌더 탭으로 돌아가기 — handleTabChange에서 JSON→builder 동기화 로직 실행
    await page.getByRole('tab', { name: '빌더' }).click();

    // 빌더 탭이 활성화되어야 한다
    await expect(page.getByRole('tab', { name: '빌더' })).toHaveAttribute('data-state', 'active');
    // 섹션 이름이 여전히 표시되어야 한다
    await expect(page.getByText('요약 섹션').first()).toBeVisible({ timeout: 5000 });
  });

  test('JSON 탭에서 섹션 추가 버튼이 표시된다', async ({ authenticatedPage: page }) => {
    // 커스텀 템플릿으로 모킹
    const template = createTemplate({ id: 7, name: '섹션 추가 테스트', builtin: false });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/7', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/7');
    await expect(page.getByRole('heading', { name: '섹션 추가 테스트' })).toBeVisible({ timeout: 10000 });

    // 편집 모드 진입 → JSON 탭 이동
    await page.getByRole('button', { name: '편집' }).click();
    await page.getByRole('tab', { name: 'JSON' }).click();
    await expect(page.locator('.cm-editor').first()).toBeVisible({ timeout: 5000 });

    // TemplateJsonEditor 에디터 헤더에 "섹션 추가:" 텍스트와 섹션 타입 버튼이 표시된다
    await expect(page.getByText('섹션 추가:')).toBeVisible();
    // SECTION_TYPES 버튼 레이블은 영문 — Text, Cards, List, Table 등
    // 최소 하나 이상의 섹션 추가 버튼이 있어야 한다
    const sectionAddBtns = page.locator('button').filter({ hasText: /Text|Cards|List|Table/ });
    await expect(sectionAddBtns.first()).toBeVisible({ timeout: 3000 });
  });

  test('복제 버튼 클릭 시 새 템플릿이 생성된다', async ({ authenticatedPage: page }) => {
    // builtin: true 빌트인 템플릿 — 복제 버튼은 빌트인도 표시된다
    await setupTemplateDetailMocks(page, 1);

    // POST /api/v1/proactive/templates 복제 호출 모킹 (사본 반환)
    const cloneCapture = await mockApi(
      page,
      'POST',
      '/api/v1/proactive/templates',
      createTemplate({ id: 10, name: '기본 리포트 템플릿 (복사본)', builtin: false }),
      { capture: true },
    );
    // 복제 후 이동할 새 템플릿 상세 페이지 모킹
    await mockApi(page, 'GET', '/api/v1/proactive/templates/10', createTemplate({ id: 10, name: '기본 리포트 템플릿 (복사본)', builtin: false }));

    await page.goto('/ai-insights/templates/1');
    await expect(page.getByRole('heading', { name: '기본 리포트 템플릿' })).toBeVisible({ timeout: 10000 });

    // 복제 버튼 클릭
    await page.getByRole('button', { name: '복제' }).click();

    // POST API 호출 확인 — 이름에 "(복사본)" 포함
    const req = await cloneCapture.waitForRequest();
    expect(req.payload).toMatchObject({ name: '기본 리포트 템플릿 (복사본)' });
  });

  // WD-430: 200자에 가까운 이름은 「 (복사본)」을 붙이면 한도를 넘어 복제가 「예기치 않은 오류」로 실패했다
  test('이름이 200자인 양식을 복제하면 원래 이름을 잘라 200자 안의 「(복사본)」 이름으로 보낸다', async ({
    authenticatedPage: page,
  }) => {
    await setupTemplateDetailMocks(page, 1);
    const longName = '가'.repeat(200);
    // 나중에 등록한 목업이 먼저 쓰인다 — 상세를 긴 이름 양식으로 바꾼다
    await mockApi(page, 'GET', '/api/v1/proactive/templates/1', createTemplate({ id: 1, name: longName, builtin: false }));
    const cloneCapture = await mockApi(
      page,
      'POST',
      '/api/v1/proactive/templates',
      createTemplate({ id: 11, name: `${'가'.repeat(194)} (복사본)`, builtin: false }),
      { capture: true },
    );
    await mockApi(page, 'GET', '/api/v1/proactive/templates/11', createTemplate({ id: 11, name: `${'가'.repeat(194)} (복사본)`, builtin: false }));

    await page.goto('/ai-insights/templates/1');
    await page.getByRole('button', { name: '복제' }).click();

    const req = await cloneCapture.waitForRequest();
    const sentName = (req.payload as { name: string }).name;
    expect(Array.from(sentName)).toHaveLength(200);
    expect(sentName).toBe(`${'가'.repeat(194)} (복사본)`);
    await expect(page).toHaveURL(/\/ai-insights\/templates\/11/);
  });

  test('존재하지 않는 템플릿 ID 접근 시 toast.error 후 목록으로 이동한다', async ({ authenticatedPage: page }) => {
    // 존재하지 않는 템플릿 — 단건 API 404 반환, 목록도 비어 있음 (#38)
    await mockApi(page, 'GET', '/api/v1/proactive/templates/99999', { message: 'Not Found' }, { status: 404 });
    await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    // 목록 페이지 렌더링을 위한 모킹
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/99999');

    // toast.error 메시지 확인 — Sonner toast는 [data-sonner-toast] 속성으로 렌더링된다
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '리포트 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.' })).toBeVisible({ timeout: 10000 });

    // 목록 페이지(/ai-insights/templates)는 이제 /ai-insights/reports?tab=templates로 리다이렉트된다
    await expect(page).toHaveURL(/\/ai-insights\/reports\?tab=templates$/, { timeout: 5000 });
  });

  // 회귀 가드(WD-661): 불러오기 실패(500)도 404 처럼 replace 로 목록에 가야 한다. push 면 뒤로 가기가 실패한 상세로 돌아가
  // 다시 실패 → 다시 목록으로 push 하는 고리에 빠져, 사용자가 상세 이전 화면으로 영영 돌아갈 수 없었다.
  test('템플릿 불러오기가 500 으로 실패하면 목록으로 replace 이동해 뒤로 가기가 실패한 상세로 돌아가지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/templates/7', { message: '서버 오류' }, { status: 500 });
    await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', []);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    // 상세 이전 화면 — 뒤로 가기로 돌아와야 할 곳
    await page.goto('/ai-insights/jobs');
    await page.goto('/ai-insights/templates/7');

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '리포트 양식 정보를 불러오는 데 실패했습니다.' })).toHaveCount(1, {
      timeout: 10000,
    });
    await expect(page).toHaveURL(/\/ai-insights\/reports\?tab=templates$/, { timeout: 5000 });

    // 기록은 [작업 목록, 양식 목록(실패한 상세를 replace)] — 뒤로 가면 작업 목록이다(실패한 상세 → 다시 양식 목록 고리가 아니다)
    await page.goBack();
    await expect(page).toHaveURL(/\/ai-insights\/jobs$/);
  });

  /**
   * 회귀 테스트 — 이슈 #58
   * 템플릿 작성/수정 중 뒤로가기 클릭 시 저장 확인 다이얼로그 없이 변경사항이 소실되는 문제.
   * isDirty 상태 + 뒤로가기/취소 버튼 onClick 인터셉트 + AlertDialog로 이탈 전 사용자 확인.
   */
  test.describe('이슈 #58 — 미저장 변경 이탈 가드', () => {
    test('변경 사항이 없으면 뒤로가기 클릭 시 즉시 목록으로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      // 새 템플릿 페이지 — 입력 없는 상태
      await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      await page.goto('/ai-insights/templates/new');
      await expect(page.getByRole('heading', { name: '새 리포트 양식' })).toBeVisible();

      // 미저장 표시는 없어야 한다
      await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

      // 뒤로가기 클릭 → 다이얼로그 없이 즉시 이동
      // 목록 경로(/ai-insights/templates)는 이제 /ai-insights/reports?tab=templates로 리다이렉트된다
      await page.getByRole('button', { name: '목록으로' }).click();
      await expect(page).toHaveURL(/\/ai-insights\/reports\?tab=templates$/);
    });

    test('이름 입력 후 뒤로가기 클릭 시 이탈 확인 다이얼로그가 표시된다', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      await page.goto('/ai-insights/templates/new');
      await expect(page.getByRole('heading', { name: '새 리포트 양식' })).toBeVisible();

      // 이름 입력 → isDirty=true 트리거
      await page.locator('#tpl-name').fill('테스트 템플릿');

      // 미저장 변경사항 인디케이터 표시
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      // 뒤로가기 클릭 → AlertDialog 표시
      await page.getByRole('button', { name: '목록으로' }).click();

      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expect(
        page.getByRole('heading', { name: '저장하지 않은 변경사항' }),
      ).toBeVisible();
      await expect(
        page.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?'),
      ).toBeVisible();

      // URL은 아직 변경되지 않아야 함
      await expect(page).toHaveURL(/\/ai-insights\/templates\/new$/);
    });

    test('이탈 확인 다이얼로그에서 취소를 누르면 페이지에 머무르고 입력값이 보존된다', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      await page.goto('/ai-insights/templates/new');
      await page.locator('#tpl-name').fill('테스트 템플릿');
      await page.getByRole('button', { name: '목록으로' }).click();

      // AlertDialog 내 '취소' 버튼 클릭
      await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click();

      // 다이얼로그 닫힘 + 페이지 유지 + 입력값 보존 + dirty 표시 유지
      await expect(page.getByRole('alertdialog')).not.toBeVisible();
      await expect(page).toHaveURL(/\/ai-insights\/templates\/new$/);
      await expect(page.locator('#tpl-name')).toHaveValue('테스트 템플릿');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();
    });

    test('이탈 확인 다이얼로그에서 이탈을 누르면 목록으로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      await page.goto('/ai-insights/templates/new');
      await page.locator('#tpl-name').fill('테스트 템플릿');
      await page.getByRole('button', { name: '목록으로' }).click();

      // '이탈' 버튼 클릭 → 변경사항 버리고 목록으로 이동
      await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();

      // 목록 경로(/ai-insights/templates)는 이제 /ai-insights/reports?tab=templates로 리다이렉트된다
      await expect(page).toHaveURL(/\/ai-insights\/reports\?tab=templates$/);
    });

    test('템플릿 저장 성공 후 미저장 표시가 사라진다', async ({ authenticatedPage: page }) => {
      // 새 템플릿 생성 모킹 — 저장 후 상세 페이지로 이동한다
      const created = createTemplate({ id: 100, name: '신규 템플릿', builtin: false });
      await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
      await mockApi(page, 'POST', '/api/v1/proactive/templates', created);
      await mockApi(page, 'GET', '/api/v1/proactive/templates/100', created);

      await page.goto('/ai-insights/templates/new');
      await page.locator('#tpl-name').fill('신규 템플릿');

      // 저장 전 dirty 표시 확인
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      // 생성 버튼 클릭 + POST 응답을 명시적으로 대기 — 8 workers 환경에서
      // Vite dev 서버 동시 요청 부하로 5s 기본 timeout이 종종 초과되는 race를 제거한다.
      const [postResponse] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().endsWith('/api/v1/proactive/templates') &&
            res.request().method() === 'POST',
        ),
        page.getByRole('button', { name: '만들기' }).click(),
      ]);
      expect(postResponse.status()).toBe(200);

      // 저장 후 신규 템플릿 상세로 이동 — 모킹 응답 처리 + navigate 마진 확보
      await expect(page).toHaveURL(/\/ai-insights\/templates\/100$/, { timeout: 15_000 });

      // 저장 성공 → dirty 해제 → 미저장 표시 사라짐
      await expect(page.getByText('미저장 변경사항')).not.toBeVisible();
    });

    test('편집 모드에서 변경 후 취소 버튼 클릭 시 이탈 확인 다이얼로그가 표시된다', async ({
      authenticatedPage: page,
    }) => {
      // 커스텀 템플릿 모킹 — 편집 모드 진입 가능
      const template = createTemplate({ id: 50, name: '편집 대상 템플릿', builtin: false });
      await mockApi(page, 'GET', '/api/v1/proactive/templates/50', template);
      await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      await page.goto('/ai-insights/templates/50');
      await expect(page.getByRole('heading', { name: '편집 대상 템플릿' })).toBeVisible({ timeout: 10000 });

      // 편집 모드 진입
      await page.getByRole('button', { name: '편집' }).click();

      // 이름 변경 → dirty 트리거
      await page.locator('#tpl-name').fill('수정된 이름');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      // 취소 버튼 클릭 → AlertDialog 표시 (페이지 이탈이 아닌 편집 취소도 가드)
      await page.getByRole('button', { name: '취소' }).click();

      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expect(
        page.getByRole('heading', { name: '저장하지 않은 변경사항' }),
      ).toBeVisible();
    });
  });

  /**
   * 회귀 테스트 — 이슈 #552
   * 이슈 #58의 가드는 beforeunload(탭 닫기)와 페이지 내 "뒤로가기"/"취소" 버튼 onClick만 커버해,
   * 사이드바 메뉴 클릭 같은 React Router SPA 내부 네비게이션은 무경고로 통과시켰다.
   * 공용 useUnsavedChangesGuard(document click capture)를 배선해 사이드바 링크 클릭도 가로채는지 검증한다.
   */
  test.describe('이슈 #552 — 사이드바 SPA 네비게이션 이탈 가드', () => {
    test('이름 입력 후 사이드바 "쿼리" 링크 클릭 시 이탈 확인 다이얼로그가 표시되고 URL이 유지된다', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      await page.goto('/ai-insights/templates/new');
      await expect(page.getByRole('heading', { name: '새 리포트 양식' })).toBeVisible();

      // 이름 입력 → isDirty=true 트리거 (뒤로가기 버튼은 건드리지 않는다 — SPA 링크 클릭만으로 재현)
      await page.locator('#tpl-name').fill('PE-TEST-template');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      // 사이드바 "쿼리" 링크 클릭 — useUnsavedChangesGuard의 document click capture가 가로채야 한다
      await page.getByRole('navigation').getByRole('link', { name: '쿼리' }).click();

      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expect(
        page.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?'),
      ).toBeVisible();
      // 가로챘으므로 URL은 그대로 템플릿 작성 화면에 머문다.
      expect(new URL(page.url()).pathname).toBe('/ai-insights/templates/new');
    });

    test('이탈 다이얼로그에서 취소하면 사이드바 이동이 취소되고 입력값이 보존된다', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      await page.goto('/ai-insights/templates/new');
      await page.locator('#tpl-name').fill('PE-TEST-template');

      await page.getByRole('navigation').getByRole('link', { name: '쿼리' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();

      await page.getByRole('button', { name: '취소' }).click();
      await expect(page.getByRole('alertdialog')).not.toBeVisible();

      expect(new URL(page.url()).pathname).toBe('/ai-insights/templates/new');
      await expect(page.locator('#tpl-name')).toHaveValue('PE-TEST-template');
    });

    test('이탈 다이얼로그에서 이탈을 확정하면 사이드바가 가리키는 페이지로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      await page.goto('/ai-insights/templates/new');
      await page.locator('#tpl-name').fill('PE-TEST-template');

      await page.getByRole('navigation').getByRole('link', { name: '쿼리' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();

      await page.getByRole('button', { name: '이탈' }).click();

      await expect(page).toHaveURL(/\/analytics\/queries$/);
    });

    test('변경 사항이 없으면 사이드바 링크 클릭 시 다이얼로그 없이 즉시 이동한다', async ({
      authenticatedPage: page,
    }) => {
      // dirty가 아닐 때는 가드가 개입하지 않아야 한다는 대비군(contrast) 테스트.
      await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      await page.goto('/ai-insights/templates/new');
      await expect(page.getByText('미저장 변경사항')).not.toBeVisible();

      await page.getByRole('navigation').getByRole('link', { name: '쿼리' }).click();

      await expect(page.getByRole('alertdialog')).not.toBeVisible();
      await expect(page).toHaveURL(/\/analytics\/queries$/);
    });
  });

  /**
   * 회귀 테스트 — 이슈 #200
   * 편집 모드에서 이름 필드를 비우면 저장 버튼이 비활성화되어야 하며,
   * 이름을 다시 입력하면 활성화되어야 한다.
   * 또한 서버가 400을 반환할 때 에러 토스트가 표시되어야 한다.
   */
  test.describe('이슈 #200 — 이름 삭제 시 저장 버튼 비활성화', () => {
    test('편집 모드에서 이름 필드를 비우면 저장 버튼이 비활성화된다', async ({
      authenticatedPage: page,
    }) => {
      // 커스텀 템플릿 모킹 — 편집 버튼이 표시되어야 한다
      const template = createTemplate({ id: 200, name: '유효성 테스트 템플릿', builtin: false });
      await mockApi(page, 'GET', '/api/v1/proactive/templates/200', template);
      await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      await page.goto('/ai-insights/templates/200');
      await expect(page.getByRole('heading', { name: '유효성 테스트 템플릿' })).toBeVisible({ timeout: 10000 });

      // 편집 모드 진입
      await page.getByRole('button', { name: '편집' }).click();

      // 이름 필드가 렌더링되어야 한다
      await expect(page.locator('#tpl-name')).toBeVisible();

      // 이름 필드를 비운다 — clear()로 전체 삭제
      await page.locator('#tpl-name').clear();

      // 저장 버튼이 비활성화되어야 한다 (mode: 'all' 수정 후 isValid가 즉시 false로 갱신)
      await expect(page.getByRole('button', { name: '저장' })).toBeDisabled();

      // 이름 에러 메시지가 표시되어야 한다
      await expect(page.getByText('이름을 입력해주세요.')).toBeVisible();
    });

    test('이름 필드를 비웠다가 다시 입력하면 저장 버튼이 활성화된다', async ({
      authenticatedPage: page,
    }) => {
      const template = createTemplate({ id: 201, name: '버튼 활성화 테스트', builtin: false });
      await mockApi(page, 'GET', '/api/v1/proactive/templates/201', template);
      await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      await page.goto('/ai-insights/templates/201');
      await expect(page.getByRole('heading', { name: '버튼 활성화 테스트' })).toBeVisible({ timeout: 10000 });

      await page.getByRole('button', { name: '편집' }).click();
      await expect(page.locator('#tpl-name')).toBeVisible();

      // 이름 필드 비우기 → 저장 버튼 비활성화 확인
      await page.locator('#tpl-name').clear();
      await expect(page.getByRole('button', { name: '저장' })).toBeDisabled();

      // 이름 재입력 → 저장 버튼 활성화 확인
      await page.locator('#tpl-name').fill('수정된 템플릿 이름');
      await expect(page.getByRole('button', { name: '저장' })).toBeEnabled();
    });

    test('서버가 400을 반환하면 에러 토스트가 표시된다', async ({ authenticatedPage: page }) => {
      // 서버 측 @NotBlank 검증 실패를 재현하기 위해 PUT 엔드포인트를 400으로 모킹한다.
      // 이 케이스는 프론트엔드 유효성 검사를 우회하는 직접 API 호출 또는 레이스 컨디션 상황을 커버한다.
      const template = createTemplate({ id: 202, name: '서버 검증 테스트', builtin: false });
      await mockApi(page, 'GET', '/api/v1/proactive/templates/202', template);
      await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

      // PUT API를 400으로 모킹 — 서버 측 @NotBlank 검증 실패 시나리오
      await mockApi(
        page,
        'PUT',
        '/api/v1/proactive/templates/202',
        { message: '템플릿 이름은 필수입니다.' },
        { status: 400 },
      );
      // 모킹한 PUT 응답을 받은 후 다시 조회될 때를 위한 모킹
      await mockApi(page, 'GET', '/api/v1/proactive/templates/202', template);

      await page.goto('/ai-insights/templates/202');
      await expect(page.getByRole('heading', { name: '서버 검증 테스트' })).toBeVisible({ timeout: 10000 });

      // 편집 모드 진입 후 유효한 이름으로 저장 시도
      // (유효한 이름이지만 서버가 400을 반환하는 시나리오)
      await page.getByRole('button', { name: '편집' }).click();
      await expect(page.locator('#tpl-name')).toBeVisible();

      // 기존 이름 변경 → 저장 버튼 활성화 상태로 클릭
      await page.locator('#tpl-name').fill('서버에서 거부될 이름');
      await page.getByRole('button', { name: '저장' }).click();

      // 서버 400 응답 → 에러 토스트 표시
      await expect(page.locator('[data-sonner-toast]')).toBeVisible({ timeout: 5000 });
    });
  });

  test('설명·작성 스타일을 비우고 저장하면 빈 값으로 보내 지워진다 (WD-135)', async ({ authenticatedPage: page }) => {
    // 예전에는 비운 필드를 아예 빼고 보내 서버가 "바꾸지 않음"으로 받아 옛 값이 남았다
    const template = createTemplate({
      id: 210,
      name: '비우기 양식',
      builtin: false,
      description: '테스트 설명',
      style: '간결하게',
    });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/210', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    let putBody: Record<string, unknown> | undefined;
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/templates/210',
      (route) => {
        if (route.request().method() === 'PUT') {
          putBody = route.request().postDataJSON();
          return route.fulfill({ status: 204 });
        }
        return route.fallback();
      },
    );

    await page.goto('/ai-insights/templates/210');
    await expect(page.getByRole('heading', { name: '비우기 양식' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.locator('#tpl-desc')).toHaveValue('테스트 설명');
    await expect(page.locator('#tpl-style')).toHaveValue('간결하게');

    await page.locator('#tpl-desc').fill('');
    await page.locator('#tpl-style').fill('');
    await page.getByRole('button', { name: '저장' }).click();

    await expect.poll(() => putBody).toBeDefined();
    expect(putBody).toMatchObject({ name: '비우기 양식', description: '', style: '' });
    await expect(page.getByText('리포트 양식이 수정되었습니다.')).toBeVisible();
  });

  test('삭제 버튼 클릭 시 삭제 확인 다이얼로그가 열린다', async ({ authenticatedPage: page }) => {
    // builtin: false 커스텀 템플릿으로 모킹
    const template = createTemplate({ id: 3, name: '삭제 대상 템플릿', builtin: false });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/3', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    // DELETE API 캡처 — 다이얼로그 확인 버튼 클릭 시 호출되는지 검증
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', []);

    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/proactive/templates/3', {}, { capture: true });

    await page.goto('/ai-insights/templates/3');

    // 삭제 버튼이 나타날 때까지 대기 (템플릿 데이터 로드 후 표시)
    await expect(page.getByRole('button', { name: '삭제' })).toBeVisible({ timeout: 10000 });

    // 삭제 버튼 클릭
    await page.getByRole('button', { name: '삭제' }).click();

    // 삭제 확인 다이얼로그 확인
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText('리포트 양식 삭제')).toBeVisible();

    // 다이얼로그 내 확인(삭제) 버튼 클릭 — 역할/텍스트 기반으로 탐색
    const confirmButton = page.getByRole('dialog').getByRole('button', { name: /삭제|확인/ }).last();
    await confirmButton.click();

    // DELETE /api/v1/proactive/templates/3 가 실제로 호출되었는지 확인
    const deletedReq = await deleteCapture.waitForRequest();
    expect(deletedReq).toBeDefined();
  });
});

/**
 * 섹션 Key 트리 전역 검증 + 경로 기반 삭제 회귀 테스트 (#361)
 *
 * 이전 결함: 검증이 최상위 배열만 순회해 그룹 하위의 불량/중복 key가 그대로 저장되고,
 * 중복 key 섹션을 삭제하면 같은 key를 가진 무관한 최상위 섹션까지 함께 사라졌다
 * (트리에는 남아 보여 유실이 드러나지도 않았다).
 */
test.describe('리포트 템플릿 — 그룹 하위 섹션 Key 검증 및 삭제 (#361)', () => {
  test('그룹 하위의 불량 key는 저장을 차단한다', async ({ authenticatedPage: page }) => {
    const template = createTemplate({ id: 61, name: '중첩키 검증 템플릿', builtin: false, sections: [] });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/61', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', []);
    // 저장(PUT)이 호출되면 안 된다 — 호출 여부를 캡처로 확인
    const putCapture = await mockApi(page, 'PUT', '/api/v1/proactive/templates/61', template, { capture: true });

    await page.goto('/ai-insights/templates/61');
    await expect(page.getByRole('heading', { name: '중첩키 검증 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // JSON 탭에서 그룹 하위에 불량 key를 넣는다
    await page.getByRole('tab', { name: 'JSON' }).click();
    const editor = page.locator('.cm-content');
    await expect(editor).toBeVisible({ timeout: 10000 });
    // WD-420: 코드 편집 칸에 접근 가능한 이름이 있다.
    await expect(editor).toHaveAttribute('aria-label', '양식 JSON 편집');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Delete');
    await page.keyboard.insertText(
      '{"sections":[{"key":"grp","type":"group","label":"그룹","children":[{"key":"BAD KEY!","type":"text","label":"불량키"}]}],"output_format":"markdown"}',
    );

    await page.getByRole('button', { name: '저장' }).click();

    // 형식 오류 토스트가 뜨고 저장이 차단된다
    await expect(page.getByText(/섹션 Key "BAD KEY!"가 올바르지 않습니다/)).toBeVisible({ timeout: 10000 });
    expect(putCapture.requests).toHaveLength(0);
  });

  test('그룹 하위와 최상위에 걸친 중복 key는 저장을 차단한다', async ({ authenticatedPage: page }) => {
    const template = createTemplate({ id: 62, name: '중복키 검증 템플릿', builtin: false, sections: [] });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/62', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', []);
    const putCapture = await mockApi(page, 'PUT', '/api/v1/proactive/templates/62', template, { capture: true });

    await page.goto('/ai-insights/templates/62');
    await expect(page.getByRole('heading', { name: '중복키 검증 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    await page.getByRole('tab', { name: 'JSON' }).click();
    const editor = page.locator('.cm-content');
    await expect(editor).toBeVisible({ timeout: 10000 });
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Delete');
    await page.keyboard.insertText(
      '{"sections":[{"key":"summary","type":"text","label":"요약"},{"key":"grp","type":"group","label":"그룹","children":[{"key":"summary","type":"text","label":"중복키"}]}],"output_format":"markdown"}',
    );

    await page.getByRole('button', { name: '저장' }).click();

    await expect(page.getByText(/섹션 Key가 중복되었습니다: "summary"/)).toBeVisible({ timeout: 10000 });
    expect(putCapture.requests).toHaveLength(0);
  });

  test('중복 key가 이미 저장된 템플릿에서 그룹 하위 섹션만 삭제된다', async ({ authenticatedPage: page }) => {
    // 서버에 이미 중복 key가 들어있는 상태를 모킹한다 (검증 도입 이전에 저장된 데이터)
    const template = createTemplate({
      id: 63,
      name: '중복키 잔존 템플릿',
      builtin: false,
      sections: [
        createTemplateSection({ key: 'summary', type: 'text', label: '최상위 요약' }),
        {
          ...createTemplateSection({ key: 'grp', type: 'group', label: '그룹' }),
          children: [createTemplateSection({ key: 'summary', type: 'text', label: '그룹 하위 중복키' })],
        },
      ],
    });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/63', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', []);

    await page.goto('/ai-insights/templates/63');
    await expect(page.getByRole('heading', { name: '중복키 잔존 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    const rows = page.getByTestId('section-tree-item');
    await expect(rows).toHaveCount(3);

    // 그룹 하위 중복키 행의 삭제 버튼만 클릭
    await page.getByTestId('section-delete').and(page.getByRole('button', { name: '그룹 하위 중복키 섹션 삭제', exact: true })).click();
    // WD-1382: 삭제는 확인 창을 거친다
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click();

    // 트리에서 해당 행만 사라지고 최상위 '최상위 요약'은 유지되어야 한다
    await expect(rows).toHaveCount(2);
    await expect(page.getByTestId('section-tree-item').filter({ hasText: '최상위 요약' })).toHaveCount(1);
    await expect(page.getByTestId('section-tree-item').filter({ hasText: '그룹 하위 중복키' })).toHaveCount(0);

    // 실제 데이터(JSON 탭)에서도 최상위 요약이 살아 있어야 한다 — 여기가 무음 유실 지점이었다
    await page.getByRole('tab', { name: 'JSON' }).click();
    const editorText = await page.locator('.cm-content').innerText();
    const parsed = JSON.parse(editorText);
    expect(parsed.sections).toHaveLength(2);
    expect(parsed.sections[0].label).toBe('최상위 요약');
    expect(parsed.sections[1].children ?? []).toHaveLength(0);
  });
});

/**
 * WD-1365 — 읽기 모드 좌우 카드(「섹션 구조」 | 「섹션 구조 미리보기」)의 아래 변을 맞춘다.
 * 우측 카드만 h-full 이라 우측이 더 높으면 좌측 카드가 짧게 끝나 아래 변이 어긋났다.
 */
test.describe('WD-1365 — 읽기 모드 좌우 카드 아래 변', () => {
  /** 제목(h2) 텍스트로 그 제목이 속한 가장 가까운 카드를 찾는다. */
  const cardOf = (page: Page, title: string) =>
    page.getByRole('heading', { name: title, exact: true }).locator('xpath=ancestor::*[@data-slot="card"][1]');

  /** 요소의 아래 변(y+height)을 잰다. */
  async function bottomOf(locator: Locator) {
    const box = await locator.boundingBox();
    expect(box).not.toBeNull();
    return box!.y + box!.height;
  }

  /** 1440 폭(lg 이상 = 두 열 배치)으로 상세를 열고 JSON 편집기 내용이 그려질 때까지 기다린다. */
  async function openReadMode(page: Page, sections: ReturnType<typeof createTemplateSection>[]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupTemplateDetailMocks(
      page,
      1,
      createTemplate({ id: 1, name: '카드 높이 템플릿', builtin: false, sections }),
    );
    await page.goto('/ai-insights/templates/1');
    await expect(cardOf(page, '섹션 구조 미리보기')).toBeVisible({ timeout: 10000 });
    // CodeMirror 는 비동기로 그려지므로 내용이 보인 뒤에 잰다 — 렌더 전 높이로 비교하면 흔들린다
    await expect(page.locator('.cm-content')).toContainText('sections', { timeout: 10000 });
  }

  /** 두 카드의 아래 변이 1px 이내로 같다. */
  async function expectBottomsAligned(page: Page) {
    const left = await bottomOf(cardOf(page, '섹션 구조'));
    const right = await bottomOf(cardOf(page, '섹션 구조 미리보기'));
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
  }

  test('읽기 모드 1440 폭 — 우측 미리보기가 더 높아도 좌우 카드 아래 변이 같다 (WD-1365)', async ({
    authenticatedPage: page,
  }) => {
    // 설명 없는 표 타입 섹션 6개라 미리보기 카드(플레이스홀더)가 JSON 카드보다 높아진다
    const sections = Array.from({ length: 6 }, (_, i) =>
      createTemplateSection({ key: `tbl_${i}`, type: 'table', label: `표 ${i}`, description: '', instruction: '' }),
    );
    await openReadMode(page, sections);

    // 전제 확인 — 미리보기 마지막 섹션 라벨이 JSON 편집기 아래 변보다 아래여야 「우측이 더 높은」 구성이라 고치기 전에 어긋난다
    const lastLabel = cardOf(page, '섹션 구조 미리보기').getByText('표 5').last();
    expect(await bottomOf(lastLabel)).toBeGreaterThan(await bottomOf(page.locator('.cm-editor')));

    await expectBottomsAligned(page);
  });

  test('읽기 모드 1440 폭 — 좌측 JSON 이 더 길어도 좌우 카드 아래 변이 같다 (WD-1365)', async ({
    authenticatedPage: page,
  }) => {
    // 섹션이 적어 미리보기는 낮고 JSON 편집기는 상한(약 500px)까지 길어 좌측이 더 길다 — 우측은 이미 h-full 이라
    // 고치기 전에도 통과하며, 반대 방향 회귀를 막는 용도다
    const sections = Array.from({ length: 3 }, (_, i) =>
      createTemplateSection({ key: `txt_${i}`, type: 'text', label: `텍스트 ${i}`, description: '', instruction: '' }),
    );
    await openReadMode(page, sections);

    // 전제 확인 — 좌측 JSON 편집기 아래 변이 미리보기 마지막 섹션 라벨 아래 변보다 아래여야 「좌측이 더 높은」 구성이다
    const lastLabel = cardOf(page, '섹션 구조 미리보기').getByText('텍스트 2').last();
    expect(await bottomOf(page.locator('.cm-editor'))).toBeGreaterThan(await bottomOf(lastLabel));

    await expectBottomsAligned(page);
  });
});

/**
 * 템플릿 삭제 시 사용처(스마트 작업) 고지 회귀 테스트 (#364)
 * FK가 ON DELETE SET NULL이라 삭제는 허용하되, 영향받는 작업을 다이얼로그에서 알린다.
 */
test.describe('리포트 템플릿 삭제 영향 고지 (#364)', () => {
  test('이 템플릿을 사용하는 작업이 있으면 다이얼로그가 개수와 이름을 알린다', async ({ authenticatedPage: page }) => {
    const template = createTemplate({ id: 64, name: '사용 중 템플릿', builtin: false });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/64', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', [
      createJob({ id: 101, templateId: 64, templateName: '사용 중 템플릿', name: '일일 화재 리포트' }),
      createJob({ id: 102, templateId: 64, templateName: '사용 중 템플릿', name: '주간 요약 리포트' }),
      // 다른 템플릿을 쓰는 작업은 집계에서 제외되어야 한다
      createJob({ id: 103, templateId: 99, templateName: '다른 템플릿', name: '무관한 작업' }),
    ]);

    await page.goto('/ai-insights/templates/64');
    await expect(page.getByRole('heading', { name: '사용 중 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '삭제' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // 어떤 템플릿인지 이름을 명시한다
    await expect(dialog.getByText(/"사용 중 템플릿" 리포트 양식을 삭제하시겠습니까/)).toBeVisible();
    // 영향 범위 — 참조 작업 2개(무관한 작업 제외)
    const impact = page.getByTestId('template-delete-impact');
    await expect(impact).toBeVisible();
    await expect(impact.getByText('이 양식을 사용하는 스마트 작업 2개가 기본 형식으로 전환됩니다.')).toBeVisible();
    await expect(impact.getByRole('button', { name: '일일 화재 리포트' })).toBeVisible();
    await expect(impact.getByRole('button', { name: '주간 요약 리포트' })).toBeVisible();
    await expect(impact.getByRole('button', { name: '무관한 작업' })).toHaveCount(0);
  });

  test('공백 없는 200자 작업명도 영향 안내 상자 밖으로 넘치지 않는다 (WD-558)', async ({ authenticatedPage: page }) => {
    // 서버 상한(200자)을 꽉 채운 공백 없는 이름 — 줄바꿈 지점이 없어 그대로 두면 다이얼로그 밖으로 뻗는다
    const longName = 'A'.repeat(200);
    const template = createTemplate({ id: 66, name: '긴 이름 사용 템플릿', builtin: false });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/66', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', [
      createJob({ id: 105, templateId: 66, templateName: '긴 이름 사용 템플릿', name: longName }),
    ]);

    await page.goto('/ai-insights/templates/66');
    await expect(page.getByRole('heading', { name: '긴 이름 사용 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '삭제' }).click();

    const impact = page.getByTestId('template-delete-impact');
    const jobButton = impact.getByRole('button', { name: longName });
    // 이름은 잘리지 않고 전부 읽힌다(줄바꿈) — 영향 안내 상자도, 버튼도 다이얼로그 오른쪽 끝을 넘지 않는다.
    // 상자는 다이얼로그(grid)의 자식이라 내용에 맞춰 함께 늘어나므로, 상자가 아니라 다이얼로그 기준으로 잰다.
    await expect(jobButton).toHaveText(longName);
    const buttonBox = await jobButton.boundingBox();
    const impactBox = await impact.boundingBox();
    const dialogBox = await page.getByRole('dialog').boundingBox();
    expect(buttonBox).not.toBeNull();
    expect(impactBox).not.toBeNull();
    expect(dialogBox).not.toBeNull();
    const dialogRight = dialogBox!.x + dialogBox!.width;
    expect(impactBox!.x + impactBox!.width).toBeLessThanOrEqual(dialogRight);
    expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(dialogRight);
  });

  test('사용 중인 작업이 없으면 영향 안내가 표시되지 않는다', async ({ authenticatedPage: page }) => {
    const template = createTemplate({ id: 65, name: '미사용 템플릿', builtin: false });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/65', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', [
      createJob({ id: 104, templateId: null, templateName: null, name: '기본 형식 작업' }),
    ]);

    await page.goto('/ai-insights/templates/65');
    await expect(page.getByRole('heading', { name: '미사용 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '삭제' }).click();

    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByTestId('template-delete-impact')).toHaveCount(0);
  });
});

/**
 * WD-501 — 공백만 있는 이름은 비어 있는 것으로 본다.
 * 예전에는 zod `.min(1)` 만 있어 "   " 가 통과해 생성/저장 버튼이 켜지고, 서버의 영어 기본 문구("must not be blank")가 토스트로 보였다.
 */
test.describe('WD-501 — 이름 공백 검증', () => {
  /** 커스텀 양식 상세를 모킹하고 편집 모드까지 연다 — 아래 편집 시나리오들이 함께 쓴다. */
  async function openCustomTemplateEditor(page: Page, id: number, name: string) {
    const template = createTemplate({ id, name, builtin: false });
    await mockApi(page, 'GET', `/api/v1/proactive/templates/${id}`, template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await page.goto(`/ai-insights/templates/${id}`);
    await expect(page.getByRole('heading', { name })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.locator('#tpl-name')).toBeVisible();
    return template;
  }

  test('새 양식에 공백만 입력하면 안내가 보이고 생성 버튼이 꺼지며 요청이 나가지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/proactive/templates', []);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    // 생성 요청이 나가는지 지켜본다 — 나가면 안 된다
    const post = await mockApi(page, 'POST', '/api/v1/proactive/templates', {}, { capture: true });

    await page.goto('/ai-insights/templates/new');
    await expect(page.getByRole('heading', { name: '새 리포트 양식' })).toBeVisible();
    await page.locator('#tpl-name').fill('   ');

    await expect(page.getByText('이름을 입력해주세요.')).toBeVisible();
    await expect(page.getByRole('button', { name: '만들기', exact: true })).toBeDisabled();
    // 늦게 나가는 요청도 잡도록 잠시 더 기다린 뒤 확인한다
    await page.waitForTimeout(300);
    expect(post.requests).toHaveLength(0);
  });

  test('기존 양식 이름을 공백으로 바꾸면 안내가 보이고 저장 버튼이 꺼지며 요청이 나가지 않는다', async ({
    authenticatedPage: page,
  }) => {
    const put = await mockApi(page, 'PUT', '/api/v1/proactive/templates/501', {}, { capture: true });
    await openCustomTemplateEditor(page, 501, '공백 검증 양식');

    await page.locator('#tpl-name').fill('   ');

    await expect(page.getByText('이름을 입력해주세요.')).toBeVisible();
    await expect(page.getByRole('button', { name: '저장', exact: true })).toBeDisabled();
    await page.waitForTimeout(300);
    expect(put.requests).toHaveLength(0);
  });

  test('서버가 이름 필드 오류(400 errors.name)를 주면 이름 칸 아래에 문구가 보인다', async ({
    authenticatedPage: page,
  }) => {
    // 클라이언트 검증을 지난 뒤 서버가 @NotBlank 로 거부한 상황 — 필드 오류가 errors 에 담겨 온다
    await mockApi(
      page,
      'PUT',
      '/api/v1/proactive/templates/502',
      { status: 400, message: '입력값 검증에 실패했습니다.', errors: { name: '템플릿 이름은 필수입니다.' } },
      { status: 400 },
    );
    await openCustomTemplateEditor(page, 502, '서버 필드 오류 양식');

    await page.locator('#tpl-name').fill('서버가 거부할 이름');
    await page.getByRole('button', { name: '저장', exact: true }).click();

    // 이름 칸과 같은 묶음 안에 서버 문구가 보인다 — 토스트로 흘려보내지 않는다
    const nameField = page.locator('div.space-y-2').filter({ has: page.locator('#tpl-name') });
    await expect(nameField.getByText('템플릿 이름은 필수입니다.')).toBeVisible();
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
  });

  test('이름 앞뒤 공백은 잘라서 저장 요청에 보낸다', async ({ authenticatedPage: page }) => {
    const template = createTemplate({ id: 503, name: '공백 정리 양식', builtin: false });
    const put = await mockApi(page, 'PUT', '/api/v1/proactive/templates/503', template, { capture: true });
    await openCustomTemplateEditor(page, 503, '공백 정리 양식');

    await page.locator('#tpl-name').fill('  새 이름 양식  ');
    await page.getByRole('button', { name: '저장', exact: true }).click();

    // 입력값이 아니라 검증(trim)을 거친 값이 나가야 한다
    const req = await put.waitForRequest();
    expect(req.payload).toMatchObject({ name: '새 이름 양식' });
  });
});
