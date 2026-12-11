import { createAuditLog } from '../../factories/admin.factory';
import { createUser } from '../../factories/auth.factory';
import { setupAdminAuth, setupAuditLogMocks } from '../../fixtures/admin.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { simulateOverlongCompositionEnd } from '../../fixtures/base.fixture';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';
import { enterWithListError } from '../../fixtures/list-retry';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

/**
 * 감사 로그 페이지 E2E 테스트
 * - 목록 렌더링, 필터, 검색, 페이지네이션을 검증한다.
 * - 날짜 범위 필터(startDate/endDate) 파라미터 전달을 검증한다.
 * - 행 클릭 시 상세 보기 다이얼로그에서 description 전문을 표시하는지 검증한다.
 * - 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 users/me를 오버라이드한다.
 */
test.describe('감사 로그 페이지', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 오버라이드
    await setupAdminAuth(page);
  });

  test('감사 로그 목록이 올바르게 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page, 5);
    await page.goto('/admin/audit-logs');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '감사 로그' })).toBeVisible();

    // 테이블 헤더 확인
    await expect(page.getByRole('columnheader', { name: '시간' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '사용자' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '액션' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '리소스' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '결과' })).toBeVisible();

    // 첫 번째 데이터 행 내용 검증 — createAuditLogs(5): username='testuser', description='감사 로그 1'~'감사 로그 5'
    // 사용자명 'testuser'가 렌더링되는지 확인
    await expect(page.getByRole('cell', { name: 'testuser' }).first()).toBeVisible();
    // 첫 번째 로그의 description '감사 로그 1'이 렌더링되는지 확인
    await expect(page.getByText('감사 로그 1')).toBeVisible();
  });

  test('감사 로그 행이 5개 렌더링된다', async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page, 5);
    await page.goto('/admin/audit-logs');

    // 헤더 행 제외하고 데이터 행 5개 확인 (nth(0)은 헤더 행)
    await expect(page.getByRole('row')).toHaveCount(6); // 헤더 1 + 데이터 5
  });

  test('빈 목록일 때 빈 상태 메시지를 표시한다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/admin/audit-logs', createPageResponse([]));
    await page.goto('/admin/audit-logs');

    await expect(page.getByText('감사 로그가 없습니다.')).toBeVisible();
  });

  test('검색어 없이 날짜만 건 빈 결과에도 "필터 초기화" 가 있다 (WD-15)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/admin/audit-logs', createPageResponse([]));
    await page.goto('/admin/audit-logs');
    await expect(page.getByText('감사 로그가 없습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '필터 초기화' })).toHaveCount(0);

    // 날짜만 건 경우 — 예전에는 검색어가 없으면 되돌릴 버튼이 아예 없었다.
    await page.getByLabel('시작 날짜').fill('2026-09-01');
    await expect(page.getByText('조건에 맞는 감사 로그가 없습니다.')).toBeVisible();
    await page.getByRole('button', { name: '필터 초기화' }).click();
    await expect(page.getByLabel('시작 날짜')).toHaveValue('');
    await expect(page.getByText('감사 로그가 없습니다.')).toBeVisible();

    // 검색어를 넣은 경우에도 같은 문구·같은 버튼 — "검색 초기화" 로 갈리지 않는다(admin 과 통일).
    await page.getByPlaceholder('설명으로 검색...').fill('없는설명');
    await expect(page.getByRole('button', { name: '필터 초기화' })).toBeVisible();
    await expect(page.getByText('조건에 맞는 감사 로그가 없습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '검색 초기화' })).toHaveCount(0);
  });

  test('액션 유형 필터 셀렉트가 렌더링된다', async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page);
    await page.goto('/admin/audit-logs');

    // 액션 유형 필터 SelectTrigger 확인 (placeholder 텍스트로 구분)
    await expect(page.getByText('전체 액션')).toBeVisible();
  });

  test('결과 필터 셀렉트가 렌더링된다', async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page);
    await page.goto('/admin/audit-logs');

    // 결과 필터 SelectTrigger 확인
    await expect(page.getByText('전체 결과')).toBeVisible();
  });

  test('검색 입력 시 필드에 값이 반영된다', async ({ authenticatedPage: page }) => {
    // 검색 요청 캡처를 위해 goto 이전에 mockApi capture 설정
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([createAuditLog({ id: 1, username: 'testuser', description: '감사 로그 1' })]),
      { capture: true },
    );

    await page.goto('/admin/audit-logs');

    // 검색 필드에 텍스트 입력
    const searchInput = page.getByPlaceholder('설명으로 검색...');
    await expect(searchInput).toBeVisible();
    await searchInput.fill('testuser');

    // 디바운스 뒤 검색 파라미터로 재호출될 때까지 기다린다 — 고정 대기 후 한 번 읽기는 부하에서
    // 첫 화면 요청을 읽어 실패하고, if 가드는 요청이 없으면 아무것도 확인하지 않았다(WD-257)
    await expect.poll(() => capture.lastRequest()?.searchParams.get('search')).toBe('testuser');

    // 입력값 유지 확인
    await expect(searchInput).toHaveValue('testuser');
  });

  test('결과 SUCCESS 배지가 렌더링된다', async ({ authenticatedPage: page }) => {
    // SUCCESS 결과의 로그만 포함
    await mockApi(page, 'GET', '/api/v1/admin/audit-logs', createPageResponse([
      createAuditLog({ id: 1, result: 'SUCCESS', username: 'testuser' }),
    ]));
    await page.goto('/admin/audit-logs');

    // 성공 배지 확인
    await expect(page.getByText('성공')).toBeVisible();

    // 같은 행에 username 'testuser'도 표시되는지 확인
    await expect(page.getByRole('cell', { name: 'testuser' })).toBeVisible();
  });

  test('페이지네이션이 여러 페이지일 때 렌더링된다', async ({ authenticatedPage: page }) => {
    // 50개 항목 → 3페이지 (size=20)
    const logs = Array.from({ length: 20 }, (_, i) => createAuditLog({ id: i + 1 }));
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse(logs, { totalElements: 50, totalPages: 3 }),
    );
    await page.goto('/admin/audit-logs');

    // 행 개수 확인: 헤더 1행 + 데이터 20행 = 21행
    await expect(page.getByRole('row')).toHaveCount(21);

    // 페이지네이션 네비게이션이 렌더링되는지 확인 (사이드바 nav 와 구분하기 위해 aria-label 지정)
    await expect(page.getByRole('navigation', { name: '페이지네이션' })).toBeVisible();
  });

  /**
   * 날짜 범위 필터 테스트
   * - 시작일/종료일 입력 필드가 렌더링되는지 확인
   * - 날짜 입력 시 startDate/endDate 파라미터가 API에 전달되는지 검증
   */
  test('날짜 범위 필터 입력 필드가 렌더링된다', async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page);
    await page.goto('/admin/audit-logs');

    // 시작/종료 날짜 입력 필드 존재 확인
    await expect(page.getByLabel('시작 날짜')).toBeVisible();
    await expect(page.getByLabel('종료 날짜')).toBeVisible();
  });

  test('시작 날짜 입력 시 startDate 파라미터가 API에 전달된다', async ({ authenticatedPage: page }) => {
    // 날짜 필터 요청 캡처
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([createAuditLog({ id: 1 })]),
      { capture: true },
    );
    await page.goto('/admin/audit-logs');

    // 첫 화면 요청이 나간 뒤에 날짜를 입력한다(고정 대기 대신 요청 도착을 기다린다 — WD-257)
    await capture.waitForRequest();

    const startInput = page.getByLabel('시작 날짜');
    await startInput.fill('2026-04-01');

    // API에 startDate 파라미터가 전달됐는지 검증 — 재호출될 때까지 기다린다(WD-257)
    // #164: toIsoDateTime이 UTC ISO 8601(Z suffix)으로 변환하므로 KST 환경에서는 날짜가 달라질 수 있다.
    // 따라서 ISO 8601 형식 자체(Z suffix)를 검증한다.
    await expect
      .poll(() => capture.lastRequest()?.searchParams.get('startDate'))
      .toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/);
  });

  test('종료 날짜 입력 시 endDate 파라미터가 API에 전달된다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([createAuditLog({ id: 1 })]),
      { capture: true },
    );
    await page.goto('/admin/audit-logs');

    await capture.waitForRequest();

    const endInput = page.getByLabel('종료 날짜');
    await endInput.fill('2026-04-30');

    // #164: UTC ISO 8601 형식(Z suffix)이어야 한다 — 재호출될 때까지 기다린다(WD-257)
    await expect
      .poll(() => capture.lastRequest()?.searchParams.get('endDate'))
      .toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/);
  });

  /**
   * 이슈 #164: toIsoDateTime() 타임존 suffix 누락 회귀 방지.
   * - KST(UTC+9) 환경에서 'YYYY-MM-DDTHH:mm:ss' 형식으로 생성하면 백엔드가 UTC로 해석 시 9시간 오프셋 오류 발생.
   * - 수정 후: Date.toISOString() 로 UTC Z-suffix 문자열을 생성해야 한다.
   */
  test('날짜 필터가 UTC ISO 8601 형식(Z suffix)으로 API에 전달된다 (#164)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([createAuditLog({ id: 1 })]),
      { capture: true },
    );
    await page.goto('/admin/audit-logs');
    await capture.waitForRequest();

    await page.getByLabel('시작 날짜').fill('2026-04-01');

    // UTC ISO 8601 형식이어야 한다: 'Z' suffix 포함, 타임존 offset 없는 로컬 형식 불허.
    // KST(UTC+9) 환경에서는 날짜 부분이 하루 앞으로 변환될 수 있으므로 형식만 검증한다.
    // 재호출될 때까지 기다린 뒤 읽는다(WD-257).
    await expect
      .poll(() => capture.lastRequest()?.searchParams.get('startDate'))
      .toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/);
    const startDate = capture.lastRequest()?.searchParams.get('startDate');
    // 'T' 없이 순수 날짜 문자열인 경우(버그 상태)가 아님을 보장
    expect(startDate).not.toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
  });

  /**
   * 이슈 #541: 날짜 범위가 역전(시작일 > 종료일)되면 "감사 로그가 없습니다"와
   * 구분되는 안내를 노출하고, API 호출은 보류해야 한다.
   */
  test('날짜 범위가 역전되면 API 호출을 보류하고 전용 안내를 표시한다 (#541)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([createAuditLog({ id: 1 })]),
      { capture: true },
    );
    await page.goto('/admin/audit-logs');
    await capture.waitForRequest();

    // 종료일을 먼저 이른 날짜로 설정 (이 시점엔 시작일이 비어있어 유효한 조회 — 정상적으로 API 호출됨)
    await page.getByLabel('종료 날짜').fill('2026-09-01');
    // 그 요청이 실제로 도착한 뒤에 기준 개수를 잡는다 — 늦게 온 요청이 「역전 뒤 추가 호출」로 오인되지 않게(WD-257)
    await expect.poll(() => capture.lastRequest()?.searchParams.get('endDate')).toBeTruthy();

    // 역전 직전 요청 카운트 기록 — 역전 이후에는 추가 호출이 없어야 함
    const requestsBeforeInvert = capture.requests.length;

    // 시작일을 종료일보다 늦은 날짜로 설정하여 역전 상태를 만든다
    await page.getByLabel('시작 날짜').fill('2026-09-08');
    await page.waitForTimeout(300);

    // 인라인 경고 메시지 노출 확인 — "감사 로그가 없습니다"와 구분되는 문구
    await expect(page.getByRole('alert')).toContainText('날짜 범위가 올바르지 않습니다');
    // 테이블에도 전용 빈 상태 메시지가 노출된다 (일반 "감사 로그가 없습니다"가 아님)
    await expect(page.getByText('날짜 범위가 올바르지 않아 조회할 수 없습니다.')).toBeVisible();
    await expect(page.getByText('감사 로그가 없습니다.')).toHaveCount(0);

    // 역전 상태에서는 API가 추가 호출되지 않아야 한다 (요청 보류)
    expect(capture.requests.length).toBe(requestsBeforeInvert);

    // 시작일을 다시 종료일 이전으로 되돌리면 경고가 사라지고 정상 조회로 복귀한다
    await page.getByLabel('시작 날짜').fill('2026-08-01');
    await page.waitForTimeout(300);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByText('날짜 범위가 올바르지 않아 조회할 수 없습니다.')).toHaveCount(0);
  });

  /**
   * 행 클릭 상세 보기 테스트
   * - 테이블 행 클릭 시 다이얼로그가 열리는지 확인
   * - 다이얼로그에 description 전문이 표시되는지 검증 (truncate 해소)
   * - IP 주소, 사용자명 등 추가 필드도 표시되는지 확인
   */
  test('행 클릭 시 상세 보기 다이얼로그가 열린다', async ({ authenticatedPage: page }) => {
    const longDescription = '파이프라인 실행: 데이터 수집 → 전처리 → 분석 → 저장 단계가 모두 완료되었습니다. 처리된 레코드 수: 100,000건. 소요 시간: 3분 45초.';
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({
          id: 1,
          username: 'admin',
          description: longDescription,
          ipAddress: '192.168.1.100',
          result: 'SUCCESS',
        }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    // 데이터 행이 렌더링될 때까지 대기
    await expect(page.getByRole('cell', { name: 'admin' })).toBeVisible();

    // 행 클릭
    const row = page.getByRole('row').nth(1); // 헤더 제외 첫 번째 데이터 행
    await row.click();

    // 다이얼로그가 열리는지 확인
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText('감사 로그 상세')).toBeVisible();
  });

  test('상세 보기 다이얼로그에 description 전문이 표시된다', async ({ authenticatedPage: page }) => {
    // truncate되어 잘리는 긴 description
    const longDescription = '파이프라인 실행: 데이터 수집 → 전처리 → 분석 → 저장 단계가 모두 완료되었습니다. 처리된 레코드 수: 100,000건. 소요 시간: 3분 45초.';
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({ id: 1, description: longDescription, username: 'admin' }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    await expect(page.getByRole('cell', { name: 'admin' })).toBeVisible();

    // 행 클릭 → 다이얼로그 열기
    await page.getByRole('row').nth(1).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // 다이얼로그 안에서 description 전문이 표시되는지 확인 (dialog 범위로 제한)
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(longDescription)).toBeVisible();
  });

  test('상세 보기 다이얼로그에 IP 주소가 표시된다', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({ id: 1, ipAddress: '192.168.1.100', username: 'admin' }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    await expect(page.getByRole('cell', { name: 'admin' })).toBeVisible();
    await page.getByRole('row').nth(1).click();

    // IP 주소가 다이얼로그 안에 표시되는지 검증 (dialog 범위로 제한)
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('192.168.1.100')).toBeVisible();
  });

  /**
   * WD-1110: 설명이 길어도 대화상자가 뷰포트 안에 머물러 안쪽에서 스크롤된다.
   * - 설명 10,000 자 → 대화상자 높이 6,372px 로 뷰포트(900px)를 벗어나 제목·닫기 X 가 화면 밖으로 밀렸다.
   * - 공용 DialogContent 의 max-h + overflow-y-auto 가 실제 브라우저에서 렌더·스크롤까지 되는지 고정한다
   *   (단위 테스트는 클래스 문자열만 본다 — 여기서는 좌표·스크롤·초점을 직접 잰다).
   */
  test('긴 설명에서도 대화상자가 뷰포트 안에서 스크롤된다 (WD-1110)', async ({ authenticatedPage: page }) => {
    // 이슈 실측과 같은 900px 높이 뷰포트에서 재한다 — 기본 뷰포트(720px)로는 오차가 생긴다.
    await page.setViewportSize({ width: 1440, height: 900 });

    // 설명 10,000 자(공백 없음 · break-words 로 줄바꿈) — 수정 전 대화상자 높이가 6,372px 까지 늘어난 값.
    // metadata 도 조금 넣는다 — 없으면 탭 대상이 닫기 X 하나뿐이라, 이슈가 겪은
    // 「설명 아래 폴드의 metadata <pre> 에서 초점이 시작한다」 시나리오가 재현되지 않는다(수정 전 테스트의 빈틈).
    // 값은 항목 두 개로 작게 둔다 — 아래 3) 의 설명 끝 단언이 <p> 다음에 오는 내용이 짧음을 전제로 하기 때문.
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({
          id: 1,
          description: 'A'.repeat(10000),
          username: 'admin',
          metadata: { before: { name: 'old' }, after: { name: 'new' } },
        }),
      ]),
    );
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('cell', { name: 'admin' })).toBeVisible();

    // 행 클릭 → 상세 다이얼로그 열기
    await page.getByRole('row').nth(1).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // 0) 열자마자 맨 위( scrollTop = 0 )여야 한다 — 열 때 맨 위에서 시작해야 제목·닫기 버튼이 보인다.
    //    첫 탭 대상인 폴드 아래 metadata <pre> 에 초점이 가도(위 mock) 컨테이너가 같이 스크롤되지 않아야 한다는 뜻이고,
    //    아래 1) 박스 좌표 단언으로는 이 스크롤 여부를 알 수 없다(박스는 스크롤과 무관한 컨테이너 기하라 항상 통과한다).
    await expect.poll(() => dialog.evaluate((el) => el.scrollTop)).toBe(0);

    // 1) 뷰포트 안 정렬 — 열린 직후 대화상자 박스가 0~900 안에 들어온다(수정 전: y = -2,736).
    const box = await dialog.boundingBox();
    expect(box, '대화상자가 그려지지 않았다').not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(900);

    // 2) 대화상자 자체가 세로 스크롤 컨테이너다 — 내용(설명 10,000 자)이 높이 제한보다 커야 한다.
    //    scrollHeight === clientHeight 면 스크롤이 없어 긴 내용을 읽을 수 없다(수정 전 상태).
    const scroll = await dialog.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);

    // 3) 끝까지 내리면 설명 마지막 글자가 화면 안에 들어온다.
    const description = dialog.locator('p', { hasText: 'A'.repeat(50) });
    const scrolled = await dialog.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return { scrollTop: el.scrollTop, max: el.scrollHeight - el.clientHeight };
    });
    expect(scrolled.max).toBeGreaterThan(0);
    // 소수점 반올림 오차 1px 허용 — 끝까지 내려갔다는 뜻이면 충분하다.
    expect(scrolled.scrollTop).toBeGreaterThanOrEqual(scrolled.max - 1);
    const descriptionBox = await description.boundingBox();
    expect(descriptionBox, '설명 문단이 그려지지 않았다').not.toBeNull();
    // 설명의 끝(마지막 글자)이 뷰포트 아래로 새지 않는다 — 박스 아래 끝이 900 안에 있고 화면 밖 위도 아니다.
    expect(descriptionBox!.y + descriptionBox!.height).toBeLessThanOrEqual(900);
    expect(descriptionBox!.y + descriptionBox!.height).toBeGreaterThan(0);

    // 4) 「되돌아오면 다시 보인다」 — 바닥(설명 끝)까지 내려간 상태에서 위로 되돌아오면 닫기 버튼이 다시 화면에 나온다.
    //    스크롤 중에도 제목·닫기 버튼을 화면에 고정해 두는 것은 별도 구조 변경 범위라 이번 이슈에선 하지 않는다
    //    (DialogContent 안에 스크롤 컨테이너를 하나 더 두는 일이라 공용 38개 호출처가 미침 — WD-1110 이슈 챗 결정).
    //    그래서 바닥에서 X 가 화면에 있는지는 고정하지 않고, 위 3) 단계에서 바닥을 밟은 뒤 되돌아오면
    //    다시 보인다는 것만 고정한다 — 되돌아오는 경로가 깨져 X 에 다시 못 닿으면 이 단계에서 걸린다.
    await dialog.evaluate((el) => {
      el.scrollTop = 0;
    });
    // 되돌아오기가 끝난 상태에서 재야 한다 — 되돌리기가 반영되지 않으면 이 대기에서 멈춘다.
    await expect.poll(() => dialog.evaluate((el) => el.scrollTop)).toBe(0);
    const closeButton = dialog.getByRole('button', { name: '닫기' });
    const closeButtonBox = await closeButton.boundingBox();
    expect(closeButtonBox, '닫기 버튼이 그려지지 않았다').not.toBeNull();
    expect(closeButtonBox!.y).toBeGreaterThanOrEqual(0);
    expect(closeButtonBox!.y + closeButtonBox!.height).toBeLessThanOrEqual(900);

    // 5) Tab 으로 초점을 옮긴 뒤에도 (5-1) 초점이 대화상자 **안**에 있고, (5-2) 화면 안에 있어야 한다
    //    (수정 전: 초점이 화면 밖 요소에 고정돼 Tab 해도 화면 안으로 들어오지 않았다).
    // 5-0) 재현의 출발점 — 열자마자 초점이 폴드 아래(뷰포트 900px 바깥) metadata <pre> 에 있어야 한다.
    //      metadata 가 없으면 탭 대상이 닫기 X 하나뿐이라 Tab 이 맨 위에서만 돌고,
    //      이슈 본문의 「y=3,539 아래에서 Tab 시작」 경로가 한 번도 겪어지지 않는다(수정 전 테스트의 빈틈).
    const startFocus = await dialog.evaluate((dialogEl) => {
      const active = document.activeElement;
      const pre = dialogEl.querySelector('pre[role="region"]');
      const rect = active && active !== document.body ? active.getBoundingClientRect() : null;
      return { isMetadataPre: !!active && !!pre && active === pre, top: rect?.top ?? null };
    });
    expect(startFocus.isMetadataPre, '초점이 폴드 아래 metadata <pre> 에서 시작하지 않았다').toBe(true);
    expect(startFocus.top, '초점 요소가 그려지지 않았다').not.toBeNull();
    // 900px 뷰포트 바깥(아래)에서 시작해야 「Tab 으면 화면 안으로 들어와야 한다」가 의미를 가진다.
    // 고의로 고정한 동작이다 — 열 때 초점을 화면 안에 두는 것은 WD-1120(후속)에서 바꿀 일이라,
    // 그 이슈가 랜드되면 이 단언도 함께 바꾼다(지금은 여기가 막히지 않으면 후속 수정을 놓친다).
    expect(startFocus.top!).toBeGreaterThanOrEqual(900);

    await page.keyboard.press('Tab');
    const focusInfo = await dialog.evaluate((dialogEl) => {
      const active = document.activeElement;
      const pre = dialogEl.querySelector('pre[role="region"]');
      const inside = !!active && active !== document.body && dialogEl.contains(active);
      const rect = active && active !== document.body ? active.getBoundingClientRect() : null;
      return {
        inside,
        isMetadataPre: !!active && !!pre && active === pre,
        top: rect?.top ?? null,
        bottom: rect?.bottom ?? null,
      };
    });
    // 5-1) page.getByRole('dialog') 요소의 후손이어야 한다 — 뒤에 깔린 배경 요소(테이블 행 등)에 초점이 나가도
    //      「화면 안에 있다」는 단언만으로는 통과해 버려서 초점 이탈 회귀를 놓친다.
    expect(focusInfo.inside, '초점이 대화상자 밖으로 나갔다').toBe(true);
    // 5-1-2) 5-0 의 <pre> 가 그대로면 Tab 이 움직이지 않은 것 — 출발점과 도착점이 달라야 재현 경로다.
    expect(focusInfo.isMetadataPre, 'Tab 후에도 초점이 metadata <pre> 에 머물렀다').toBe(false);
    expect(focusInfo.top, '초점 요소가 그려지지 않았다').not.toBeNull();
    // 5-2) 초점 요소의 좌표가 뷰포트(0~900) 안에 있어야 한다.
    expect(focusInfo.top!).toBeGreaterThanOrEqual(0);
    expect(focusInfo.bottom!).toBeLessThanOrEqual(900);
  });

  /**
   * 이슈 #71: metadata(JSON payload) 필드 표시 검증
   * - metadata 가 있는 경우 JSON.stringify(..., null, 2) 형태로 들여쓰기 렌더되는지 확인
   */
  test('상세 보기 다이얼로그에 metadata JSON 이 표시된다', async ({ authenticatedPage: page }) => {
    const metadata = { before: { name: 'old' }, after: { name: 'new' }, changedFields: ['name'] };
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({ id: 1, username: 'admin', metadata }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    await expect(page.getByRole('cell', { name: 'admin' })).toBeVisible();
    await page.getByRole('row').nth(1).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // Metadata 섹션 라벨이 보이는지
    await expect(dialog.getByText('Metadata')).toBeVisible();
    // JSON.stringify(metadata, null, 2) 결과 문자열이 그대로 렌더되는지 검증
    const expectedJson = JSON.stringify(metadata, null, 2);
    const pre = dialog.locator('pre');
    await expect(pre).toBeVisible();
    await expect(pre).toHaveText(expectedJson);
  });

  /**
   * WD-416: 높이가 잘려 스크롤되는 Metadata 상자는 키보드로도 닿는다.
   * - Tab 으로 상자(이름 「변경 내용(Metadata)」)에 포커스가 가고, ↓·PageDown 으로 잘린 아래쪽이 보인다.
   * - 창의 aria-describedby 는 존재하지 않는 id 를 가리키지 않는다(설명이 없으면 속성 자체가 없다).
   */
  test('상세 창의 Metadata 상자가 Tab 으로 포커스를 받아 키보드로 스크롤된다 (WD-416)', async ({ authenticatedPage: page }) => {
    // 상자 높이(max-h-64 = 256px)를 넘기도록 항목을 길게 만든다.
    const metadata = {
      changedFields: Array.from({ length: 30 }, (_, i) => `field${i}`),
      credentialsChanged: true,
    };
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([createAuditLog({ id: 1, username: 'admin', metadata })]),
    );
    await page.goto('/admin/audit-logs');
    await page.getByRole('row').nth(1).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // 설명이 없는 창이 존재하지 않는 요소를 aria-describedby 로 가리키지 않는다.
    await expect(dialog).not.toHaveAttribute('aria-describedby', /.+/);

    const region = dialog.getByRole('region', { name: '변경 내용(Metadata)' });
    await expect(region).toBeVisible();
    // 잘려 있어야 이 테스트가 의미가 있다.
    expect(await region.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    // Tab 을 눌러 창 안을 돌면 상자에 포커스가 닿는다.
    for (let i = 0; i < 4 && !(await region.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(region).toBeFocused();

    // 화살표·PageDown 으로 내려 잘린 끝(credentialsChanged)을 본다.
    await page.keyboard.press('PageDown');
    await page.keyboard.press('End');
    await expect.poll(() => region.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  });

  /**
   * WD-1031: RLO·ZWSP 같은 숨은 글자는 Metadata 에서 \uXXXX 텍스트로 보인다(저장 값은 원문 그대로).
   */
  test('상세 창 Metadata 의 숨은 글자(RLO·ZWSP)를 \\uXXXX 로 보인다 (WD-1031)', async ({ authenticatedPage: page }) => {
    const metadata = {
      name: '연결\u200B이름',
      baseUrl: 'https://evil.example.com/a\u202Emoc.knab',
    };
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([createAuditLog({ id: 1, username: 'admin', metadata })]),
    );
    await page.goto('/admin/audit-logs');
    await page.getByRole('row').nth(1).click();

    const region = page.getByRole('dialog').getByRole('region', { name: '변경 내용(Metadata)' });
    await expect(region).toBeVisible();
    const text = (await region.textContent()) ?? '';
    // 숨은 글자는 \\uXXXX 텍스트로 바뀌어 보이고, 실제 제어 글자는 남지 않는다.
    expect(text).toContain('\\u202E');
    expect(text).toContain('\\u200B');
    expect(text).not.toContain('\u202E');
    expect(text).not.toContain('\u200B');
    expect(text).toContain('https://evil.example.com/a');
    expect(text).toContain('moc.knab');
  });

  /**
   * WD-1031 code-review: Metadata 에서 만든 「변경 요약」·「접근 요약」 줄도 같은 값을 그리므로 숨은 글자를 \uXXXX 로 보인다 —
   * Metadata 상자만 고치면 바로 위 요약 줄에서 역할 이름이 뒤집혀 보였다.
   */
  test('상세 창 변경 요약·접근 요약의 숨은 글자를 \\uXXXX 로 보인다 (WD-1031)', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({
          id: 1,
          username: 'updater',
          actionType: 'ROLE_UPDATE',
          resource: 'role',
          metadata: { before: { name: 'ANALYST' }, after: { name: 'admin‮resu' } },
        }),
        createAuditLog({
          id: 2,
          username: 'reader',
          actionType: 'DATASET_ACCESS_DENIED',
          resource: 'dataset',
          metadata: { action: 'EXPORT', tableName: 'sales​data' },
        }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    await page.getByRole('row').filter({ hasText: 'updater' }).click();
    const change = page.getByRole('dialog').getByTestId('audit-change-summary');
    await expect(change).toContainText('admin\\u202Eresu');
    expect((await change.textContent()) ?? '').not.toContain('‮');
    await page.keyboard.press('Escape');

    await page.getByRole('row').filter({ hasText: 'reader' }).click();
    const access = page.getByRole('dialog').getByTestId('audit-access-summary');
    await expect(access).toContainText('sales\\u200Bdata');
    expect((await access.textContent()) ?? '').not.toContain('​');
  });

  /**
   * WD-1056: 목록·상세의 사용자 입력 문자열 칸(사용자·설명·리소스 ID·에러·User Agent)도
   * RLO·ZWSP 를 \uXXXX 텍스트로 보여 표시 순서가 뒤집히지 않게 한다(저장 값은 원문 그대로).
   */
  test('목록·상세의 사용자·설명·리소스 ID·에러·User Agent 도 숨은 글자를 \\uXXXX 로 보인다 (WD-1056)', async ({ authenticatedPage: page }) => {
    const rlo = '\u202E';
    const zwsp = '\u200B';
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({
          id: 1,
          username: `ad${zwsp}min`,
          description: `API 연결 생성: 숨은${zwsp}글자${rlo}연결`,
          resourceId: `12${rlo}34`,
          errorMessage: `실패${rlo}원인\n\tat Foo.bar`,
          userAgent: `Mozilla${zwsp}/5.0`,
          result: 'FAILURE',
        }),
        createAuditLog({ id: 2, username: 'plain', description: null }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    // 목록 1행: 이스케이프된 텍스트만 있고 실제 제어 글자는 없다.
    const row1 = page.getByRole('row').nth(1);
    await expect(row1).toContainText('ad\\u200Bmin');
    const rowText = (await row1.textContent()) ?? '';
    expect(rowText).toContain('API 연결 생성: 숨은\\u200B글자\\u202E연결');
    expect(rowText).not.toContain(rlo);
    expect(rowText).not.toContain(zwsp);

    // 목록 2행: 숨은 글자가 없는 값과 null 설명(-)은 그대로.
    const row2 = page.getByRole('row').nth(2);
    await expect(row2).toContainText('plain');
    await expect(row2.getByRole('cell').nth(4)).toHaveText('-');

    // 상세 창: 다섯 칸 모두 이스케이프, 리소스 ID 의 RLO 도 괄호 안에 텍스트로 갇힌다.
    await row1.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const text = (await dialog.textContent()) ?? '';
    expect(text).toContain('ad\\u200Bmin');
    expect(text).toContain('(12\\u202E34)');
    expect(text).toContain('API 연결 생성: 숨은\\u200B글자\\u202E연결');
    expect(text).toContain('실패\\u202E원인\n\tat Foo.bar');
    expect(text).toContain('Mozilla\\u200B/5.0');
    expect(text).not.toContain(rlo);
    expect(text).not.toContain(zwsp);
  });

  /**
   * 이슈 #71: metadata 가 null/empty 인 경우 섹션 자체가 숨겨지는지 검증
   */
  test('metadata 가 null 인 경우 Metadata 섹션이 표시되지 않는다', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({ id: 1, username: 'admin', metadata: null }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    await expect(page.getByRole('cell', { name: 'admin' })).toBeVisible();
    await page.getByRole('row').nth(1).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // Metadata 라벨이 표시되지 않아야 함 (조건부 렌더링)
    await expect(dialog.getByText('Metadata')).toHaveCount(0);
  });

  /**
   * 이슈 #71: userAgent 필드 표시 검증
   */
  test('상세 보기 다이얼로그에 User Agent 가 표시된다', async ({ authenticatedPage: page }) => {
    const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0 Safari/537.36';
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({ id: 1, username: 'admin', userAgent: ua }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    await expect(page.getByRole('cell', { name: 'admin' })).toBeVisible();
    await page.getByRole('row').nth(1).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('User Agent')).toBeVisible();
    await expect(dialog.getByText(ua)).toBeVisible();
  });

  /**
   * 이슈 #71: userAgent 가 null 인 경우 섹션 자체가 숨겨지는지 검증
   */
  test('userAgent 가 null 인 경우 User Agent 섹션이 표시되지 않는다', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({ id: 1, username: 'admin', userAgent: null }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    await expect(page.getByRole('cell', { name: 'admin' })).toBeVisible();
    await page.getByRole('row').nth(1).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('User Agent')).toHaveCount(0);
  });

  /**
   * 이슈 #89: 사용자별 dropdown 필터
   * - free-text 검색만으로는 동명이인/오타 노이즈가 발생 → user_id 정확 일치 필터 추가.
   * - dropdown 옵션은 GET /api/v1/users 결과로 채워진다.
   * - 사용자 선택 시 GET /api/v1/admin/audit-logs?userId=<id> 로 API 재호출.
   */
  test('사용자 필터 dropdown이 렌더링된다 (#89)', async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page);
    await page.goto('/admin/audit-logs');

    // dropdown placeholder "전체 사용자" 가 보여야 함
    await expect(page.getByLabel('사용자 필터')).toBeVisible();
    await expect(page.getByText('전체 사용자')).toBeVisible();
  });

  test('사용자 dropdown 선택 시 userId 파라미터가 API에 전달된다 (#89)', async ({ authenticatedPage: page }) => {
    // /users 모킹: id=2, username='testuser'
    await setupAuditLogMocks(page);
    // 캡처용 audit-logs 모킹은 setupAuditLogMocks 이후 추가하여 우선순위 확보
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([createAuditLog({ id: 1, username: 'testuser' })]),
      { capture: true },
    );

    await page.goto('/admin/audit-logs');

    // 첫 화면 요청 도착을 기다린다(WD-257)
    await capture.waitForRequest();

    // dropdown 열기 — aria-label 로 정확히 지정
    await page.getByLabel('사용자 필터').click();

    // 옵션 클릭 — '테스트 사용자 (testuser)' (setupAuditLogMocks 의 두 번째 사용자, id=2)
    await page.getByRole('option', { name: /테스트 사용자/ }).click();

    // dropdown 변경 후 재호출된 마지막 요청에 userId=2 가 포함되어야 함 — 도착할 때까지 기다린다(WD-257)
    await expect.poll(() => capture.lastRequest()?.searchParams.get('userId')).toBe('2');
  });

  test('초기 진입 시 userId 파라미터가 전송되지 않는다 (#89)', async ({ authenticatedPage: page }) => {
    // 사용자 필터 기본값 = "전체 사용자" → API 요청에 userId 파라미터가 포함되지 않아야 함
    await setupAuditLogMocks(page);
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([createAuditLog({ id: 1 })]),
      { capture: true },
    );

    await page.goto('/admin/audit-logs');
    const req = await capture.waitForRequest();
    expect(req.searchParams.get('userId')).toBeNull();
  });

  /**
   * WD-1056: 사용자 필터 드롭다운 항목의 이름·아이디도 숨은 글자를 \uXXXX 로 보인다.
   */
  test('사용자 필터 항목도 숨은 글자를 \\uXXXX 로 보인다 (WD-1056)', async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page);
    // setupAuditLogMocks 이후 등록해 우선순위를 가져간다.
    await mockApi(
      page,
      'GET',
      '/api/v1/users',
      createPageResponse([createUser({ id: 7, name: '홍\u202E길동 \u2764\uFE0F', username: 'ho\u200Bng' })]),
    );
    await page.goto('/admin/audit-logs');
    await page.getByLabel('사용자 필터').click();

    const option = page.getByRole('option', { name: /길동/ });
    await expect(option).toHaveText('홍\\u202E길동 \u2764\uFE0F (ho\\u200Bng)');
    const optionText = (await option.textContent()) ?? '';
    expect(optionText).not.toContain('\u202E');
    expect(optionText).not.toContain('\u200B');
  });

  /**
   * WD-1404: 사용자 필터는 검색형 선택 — 옵션 수에 비례해 열기·선택이 멈추지 않도록 목록을 걸러 보인다.
   */
  test.describe('사용자 필터 검색형 선택 (WD-1404)', () => {
    /** 사용자 필터 트리거 — 팝업 이름(「사용자 필터 검색」)과 겹치지 않게 정확히 일치로 찾는다 */
    const userFilter = (page: import('@playwright/test').Page) =>
      page.getByRole('combobox', { name: '사용자 필터', exact: true });
    /** 팝업 안 검색 칸 */
    const userSearch = (page: import('@playwright/test').Page) => page.getByPlaceholder('이름·아이디로 검색...');

    /** 사용자 100명 + 동명이인 2명을 모킹하고, 감사 로그 요청을 캡처한다 */
    async function setup(page: import('@playwright/test').Page) {
      await setupAuditLogMocks(page);
      const users = Array.from({ length: 100 }, (_, k) => {
        const i = k + 1;
        const n = String(i).padStart(3, '0');
        return createUser({ id: 100 + i, name: `사용자${n}`, username: `user${n}` });
      });
      users.push(createUser({ id: 301, name: '김동명', username: 'kim1' }));
      users.push(createUser({ id: 302, name: '김동명', username: 'kim2' }));
      await mockApi(page, 'GET', '/api/v1/users', createPageResponse(users));
      return mockApi(
        page,
        'GET',
        '/api/v1/admin/audit-logs',
        createPageResponse([createAuditLog({ id: 1 })]),
        { capture: true },
      );
    }

    test('검색어로 좁혀 목록 뒤쪽 사용자를 고르면 userId 로 다시 조회한다', async ({ authenticatedPage: page }) => {
      const capture = await setup(page);
      await page.goto('/admin/audit-logs');
      await capture.waitForRequest();

      const trigger = userFilter(page);
      await trigger.click();
      await userSearch(page).fill('user097');
      // cmdk 는 부분 일치(퍼지)라 비슷한 글자의 사용자 몇 명이 함께 남을 수 있다 — 개수 1 을 고집하지 않고 목록이 좁혀졌는지·첫 항목이 검색어 그대로인지 본다
      await expect(page.getByRole('option', { name: '사용자050 (user050)' })).toHaveCount(0);
      await expect(page.getByRole('option').first()).toHaveText('사용자097 (user097)');
      await page.getByRole('option', { name: '사용자097 (user097)' }).click();

      await expect.poll(() => capture.lastRequest()?.searchParams.get('userId')).toBe('197');
      await expect(page).toHaveURL(/[?&]userId=197(&|$)/);
      await expect(trigger).toHaveText('사용자097 (user097)');
    });

    test('「전체 사용자」를 다시 고르면 userId 가 빠진다', async ({ authenticatedPage: page }) => {
      const capture = await setup(page);
      await page.goto('/admin/audit-logs?userId=105');
      await capture.waitForRequest();

      const trigger = userFilter(page);
      await expect(trigger).toHaveText('사용자005 (user005)');
      await trigger.click();
      await page.getByRole('option', { name: '전체 사용자' }).click();

      await expect(page).not.toHaveURL(/userId=/);
      await expect.poll(() => capture.lastRequest()?.searchParams.get('userId')).toBeNull();
    });

    test('이름이 같은 두 사용자를 아이디로 구분해 고른다', async ({ authenticatedPage: page }) => {
      const capture = await setup(page);
      await page.goto('/admin/audit-logs');
      await capture.waitForRequest();

      await userFilter(page).click();
      await userSearch(page).fill('김동명');
      await expect(page.getByRole('option')).toHaveCount(2);
      await page.getByRole('option', { name: '김동명 (kim2)' }).click();

      await expect.poll(() => capture.lastRequest()?.searchParams.get('userId')).toBe('302');
    });

    test('일치하는 사용자가 없으면 안내를 보인다', async ({ authenticatedPage: page }) => {
      await setup(page);
      await page.goto('/admin/audit-logs');

      await userFilter(page).click();
      await userSearch(page).fill('없는사람');
      await expect(page.getByText('일치하는 사용자가 없습니다.')).toBeVisible();
    });

    // 리뷰 후속(WD-1404): 사용자 목록을 못 받아도(실패·로딩) 주소의 userId 필터가 「전체 사용자」로 보이지 않는다
    test('사용자 목록을 못 받으면 주소의 userId 를 「사용자 #id」로 보인다', async ({ authenticatedPage: page }) => {
      await setupAuditLogMocks(page);
      await mockApi(page, 'GET', '/api/v1/users', { message: '서버 오류' }, { status: 500 });
      await page.goto('/admin/audit-logs?userId=105');

      await expect(userFilter(page)).toHaveText('사용자 #105');
    });

    // 리뷰 후속(WD-1404): 이미 고른 사용자를 다시 골라도 보던 쪽을 잃지 않는다(Radix Select 는 같은 값이면 바꾸지 않았다)
    test('이미 고른 사용자를 다시 고르면 쪽이 그대로다', async ({ authenticatedPage: page }) => {
      await setup(page);
      // 여러 쪽(총 200건 → 4쪽)으로 응답해 page=2 가 범위 밖으로 되돌려지지 않게 한다(setup 뒤 등록해 우선)
      await mockApi(
        page,
        'GET',
        '/api/v1/admin/audit-logs',
        createPageResponse([createAuditLog({ id: 1 })], { page: 2, totalElements: 200, totalPages: 4 }),
      );
      await page.goto('/admin/audit-logs?userId=105&page=2');

      const trigger = userFilter(page);
      await expect(trigger).toHaveText('사용자005 (user005)');
      await trigger.click();
      await page.getByRole('option', { name: '사용자005 (user005)' }).click();

      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page).toHaveURL(/[?&]page=2(&|$)/);
      await expect(page).toHaveURL(/[?&]userId=105(&|$)/);
    });

    // 리뷰 후속(WD-1404): 숨은 글자가 든 아이디도 보이는 글자 그대로 검색해 찾는다(라벨은 \uXXXX 로 보임)
    test('숨은 글자가 든 아이디도 원래 글자로 검색된다', async ({ authenticatedPage: page }) => {
      await setupAuditLogMocks(page);
      await mockApi(
        page,
        'GET',
        '/api/v1/users',
        createPageResponse([createUser({ id: 7, name: '홍길동', username: 'ho\u200Bng' })]),
      );
      await page.goto('/admin/audit-logs');

      await userFilter(page).click();
      await userSearch(page).fill('ho\u200Bng');
      await expect(page.getByRole('option', { name: /홍길동/ })).toHaveText('홍길동 (ho\\u200Bng)');
    });
  });

  /**
   * WD-1413: 사용자 필터가 검색어를 서버(GET /users?search=)로 보내 첫 100명 밖 사용자도 고를 수 있다.
   * 로딩·빈 결과·실패·닫으면 초기화·라벨 유지 같은 상태·문구 확인은 vitest(AuditLogListPage.userSearch.test.tsx)로 옮겼고,
   * 여기에는 브라우저 배선(서버 검색 → 고르기 → userId 쿼리) 1건만 남긴다.
   * 모킹은 search 쿼리에 따라 다른 응답을 준다 — 기본(검색어 없음)은 첫 100명, 검색은 101번째 이후 사용자 1명.
   */
  test.describe('사용자 필터 서버 검색 (WD-1413)', () => {
    test('첫 100명 밖 사용자를 검색해 고르면 userId 로 다시 조회한다', { tag: ['@wiring'] }, async ({ authenticatedPage: page }) => {
      await setupAuditLogMocks(page);
      const firstUsers = Array.from({ length: 100 }, (_, k) => {
        const n = String(k + 1).padStart(3, '0');
        return createUser({ id: 100 + k + 1, name: `사용자${n}`, username: `user${n}` });
      });
      const outside = createUser({ id: 500, name: '밖의사용자', username: 'outside500', email: 'outside500@example.com' });
      const userRequests: (string | null)[] = [];
      await page.route(
        (url) => url.pathname === '/api/v1/users',
        async (route) => {
          if (route.request().method() !== 'GET') return route.fallback();
          const search = new URL(route.request().url()).searchParams.get('search');
          userRequests.push(search);
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(createPageResponse(search === null ? firstUsers : [outside])),
          });
        },
      );
      const logs = await mockApi(
        page,
        'GET',
        '/api/v1/admin/audit-logs',
        createPageResponse([createAuditLog({ id: 1 })]),
        { capture: true },
      );
      await page.goto('/admin/audit-logs');
      await logs.waitForRequest();

      await page.getByRole('combobox', { name: '사용자 필터', exact: true }).click();
      await page.getByPlaceholder('이름·아이디로 검색...').fill('밖의');
      // 입력이 멈춘 뒤 서버에 검색어가 간다
      await expect.poll(() => userRequests.includes('밖의')).toBe(true);
      const option = page.getByRole('option', { name: '밖의사용자 (outside500)' });
      await expect(option).toBeVisible();
      await option.click();

      await expect.poll(() => logs.lastRequest()?.searchParams.get('userId')).toBe('500');
      await expect(page).toHaveURL(/[?&]userId=500(&|$)/);
      await expect(page.getByRole('combobox', { name: '사용자 필터', exact: true })).toHaveText('밖의사용자 (outside500)');
    });
  });

  test('검색창 placeholder가 "설명으로 검색..."으로 변경되었다 (#89)', async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page);
    await page.goto('/admin/audit-logs');

    // 사용자 필터가 별도 dropdown 으로 분리되었으므로 placeholder 는 "설명으로 검색..." 로 좁혀짐
    await expect(page.getByPlaceholder('설명으로 검색...')).toBeVisible();
  });

  /**
   * 이슈 #109: 액션/리소스 컬럼이 영문 enum 값을 그대로 표시하던 문제 회귀 방지.
   * - actionType 'LOGIN' → '로그인', resource 'dataset' → '데이터셋' 으로 한글화되어야 함.
   * - 알 수 없는 enum은 raw 값 fallback (콘솔 경고 포함).
   */
  test('액션/리소스 컬럼이 한글 라벨로 표시된다 (#109)', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({ id: 1, username: 'admin', actionType: 'LOGIN', resource: 'user', description: '로그인 성공' }),
        createAuditLog({ id: 2, username: 'admin', actionType: 'CREATE', resource: 'dataset', description: '데이터셋 생성' }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    // 첫 행: LOGIN → '로그인', user → '사용자'
    const row1 = page.getByRole('row').nth(1);
    await expect(row1.getByRole('cell', { name: '로그인', exact: true })).toBeVisible();
    await expect(row1.getByRole('cell', { name: '사용자', exact: true })).toBeVisible();

    // 둘째 행: CREATE → '생성', dataset → '데이터셋'
    const row2 = page.getByRole('row').nth(2);
    await expect(row2.getByRole('cell', { name: '생성', exact: true })).toBeVisible();
    await expect(row2.getByRole('cell', { name: '데이터셋', exact: true })).toBeVisible();
  });

  /**
   * 이슈 #109 회귀 (524eaae): RESOURCES 상수에 'auth' 누락으로 로그인/로그아웃 행의 리소스 컬럼이
   * 영문 'auth' 그대로 노출되었다. 백엔드(AuthService/ApiConnectionNotifier 등)가 실제 사용 중인
   * 모든 resource enum(auth/api_connection)이 한글 라벨로 매핑되는지 검증. system 은 서버가 resource 로 남기지 않아
   * 목록에서 뺐으므로(WD-465) 실제 기록되는 ai_credential 로 바꿔 검증한다.
   * - 액션 enum 측은 DATA_EXPORT/STATUS_CHANGE 보강분도 함께 검증.
   */
  test('백엔드에서 사용하는 모든 리소스/액션 enum이 한글 라벨로 매핑된다 (#109 회귀)', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({ id: 1, username: 'admin', actionType: 'LOGIN', resource: 'auth', description: 'desc-row1' }),
        createAuditLog({ id: 2, username: 'admin', actionType: 'STATUS_CHANGE', resource: 'ai_credential', description: 'desc-row2' }),
        createAuditLog({ id: 3, username: 'admin', actionType: 'CREATE', resource: 'api_connection', description: 'desc-row3' }),
        createAuditLog({ id: 4, username: 'admin', actionType: 'DATA_EXPORT', resource: 'dataset', description: 'desc-row4' }),
        createAuditLog({ id: 5, username: 'admin', actionType: 'ONTOLOGY_STATUS_CHANGE', resource: 'ontology', description: 'desc-row5' }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    // 행 1: auth → '인증'
    const row1 = page.getByRole('row').nth(1);
    await expect(row1.getByRole('cell', { name: '로그인', exact: true })).toBeVisible();
    await expect(row1.getByRole('cell', { name: '인증', exact: true })).toBeVisible();

    // 행 2: STATUS_CHANGE → '상태 변경', ai_credential → 'AI 자격증명'
    const row2 = page.getByRole('row').nth(2);
    await expect(row2.getByRole('cell', { name: '상태 변경', exact: true })).toBeVisible();
    await expect(row2.getByRole('cell', { name: 'AI 자격증명', exact: true })).toBeVisible();

    // 행 3: api_connection → 'API 연결'
    const row3 = page.getByRole('row').nth(3);
    await expect(row3.getByRole('cell', { name: 'API 연결', exact: true })).toBeVisible();

    // 행 4: DATA_EXPORT → '데이터 내보내기'
    const row4 = page.getByRole('row').nth(4);
    await expect(row4.getByRole('cell', { name: '데이터 내보내기', exact: true })).toBeVisible();

    // 행 5: ONTOLOGY_STATUS_CHANGE → '지식 모델 상태 변경', ontology → '지식 모델'.
    // 온톨로지 액션·리소스는 백엔드가 처음부터 기록했지만 매핑이 없어 영문 raw로 노출되고 있었다.
    const row5 = page.getByRole('row').nth(5);
    await expect(row5.getByRole('cell', { name: '지식 모델 상태 변경', exact: true })).toBeVisible();
    await expect(row5.getByRole('cell', { name: '지식 모델', exact: true })).toBeVisible();
  });

  /**
   * 이슈 #637: "지식 모델 요소 단위 편집" 이니셔티브에서 백엔드(OntologyElementService)가
   * 기록하기 시작한 타입/관계/속성/도메인 세분화 actionType 10종이 매핑에서 누락돼
   * 영문 raw 값이 그대로 노출되던 문제 회귀 방지.
   */
  test('온톨로지 요소 단위 편집 actionType 10종이 한글 라벨로 표시된다 (#637)', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({ id: 1, actionType: 'ONTOLOGY_TYPE_ADD', resource: 'ontology', description: 'desc-row1' }),
        createAuditLog({ id: 2, actionType: 'ONTOLOGY_TYPE_UPDATE', resource: 'ontology', description: 'desc-row2' }),
        createAuditLog({ id: 3, actionType: 'ONTOLOGY_TYPE_DELETE', resource: 'ontology', description: 'desc-row3' }),
        createAuditLog({ id: 4, actionType: 'ONTOLOGY_RELATION_ADD', resource: 'ontology', description: 'desc-row4' }),
        createAuditLog({ id: 5, actionType: 'ONTOLOGY_RELATION_UPDATE', resource: 'ontology', description: 'desc-row5' }),
        createAuditLog({ id: 6, actionType: 'ONTOLOGY_RELATION_DELETE', resource: 'ontology', description: 'desc-row6' }),
        createAuditLog({ id: 7, actionType: 'ONTOLOGY_PROPERTY_ADD', resource: 'ontology', description: 'desc-row7' }),
        createAuditLog({ id: 8, actionType: 'ONTOLOGY_PROPERTY_UPDATE', resource: 'ontology', description: 'desc-row8' }),
        createAuditLog({ id: 9, actionType: 'ONTOLOGY_PROPERTY_DELETE', resource: 'ontology', description: 'desc-row9' }),
        createAuditLog({ id: 10, actionType: 'ONTOLOGY_DOMAIN_UPDATE', resource: 'ontology', description: 'desc-row10' }),
      ]),
    );

    // 브라우저 콘솔 경고 수집 — "Unknown actionType" 경고가 더 이상 발생하지 않아야 함
    const consoleWarnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') consoleWarnings.push(msg.text());
    });

    await page.goto('/admin/audit-logs');

    const expectedLabels = [
      '엔티티 타입 추가',
      '엔티티 타입 수정',
      '엔티티 타입 삭제',
      '관계 추가',
      '관계 수정',
      '관계 삭제',
      '속성 추가',
      '속성 수정',
      '속성 삭제',
      '도메인 수정',
    ];

    for (let i = 0; i < expectedLabels.length; i++) {
      const row = page.getByRole('row').nth(i + 1);
      await expect(row.getByRole('cell', { name: expectedLabels[i], exact: true })).toBeVisible();
    }

    // "Unknown actionType" 경고가 이 10종에 대해 발생하지 않아야 함
    const unknownActionWarnings = consoleWarnings.filter((w) => w.includes('Unknown actionType'));
    expect(unknownActionWarnings).toHaveLength(0);
  });

  test('알 수 없는 액션/리소스 enum은 raw 값 fallback으로 표시된다 (#109)', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([
        createAuditLog({ id: 1, username: 'admin', actionType: 'UNKNOWN_ACTION', resource: 'unknown_resource' }),
      ]),
    );
    await page.goto('/admin/audit-logs');

    const row = page.getByRole('row').nth(1);
    // 매핑 없는 값은 raw 그대로 노출 (정상 표시 유지 + 콘솔 경고만)
    await expect(row.getByRole('cell', { name: 'UNKNOWN_ACTION', exact: true })).toBeVisible();
    await expect(row.getByRole('cell', { name: 'unknown_resource', exact: true })).toBeVisible();
  });

  /**
   * 이슈 #110: 액션 유형/리소스/결과 SelectTrigger의 aria-label 누락 회귀 방지.
   * - 사용자 필터만 aria-label이 있고 나머지 3개는 placeholder만 있어 스크린리더 컨텍스트 모호.
   */
  test('액션/리소스/결과 필터 SelectTrigger에 aria-label이 부착된다 (#110)', async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page);
    await page.goto('/admin/audit-logs');

    // 4개 필터 모두 aria-label로 식별 가능해야 함
    await expect(page.getByLabel('사용자 필터')).toBeVisible();
    await expect(page.getByLabel('액션 유형 필터')).toBeVisible();
    await expect(page.getByLabel('리소스 필터')).toBeVisible();
    await expect(page.getByLabel('결과 필터')).toBeVisible();
  });

  test('다이얼로그 닫기 버튼 클릭 시 다이얼로그가 닫힌다', async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page, 1);
    await page.goto('/admin/audit-logs');

    await expect(page.getByRole('cell', { name: 'testuser' })).toBeVisible();
    await page.getByRole('row').nth(1).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // X 버튼 클릭
    await page.getByRole('dialog').getByRole('button').click();

    // 다이얼로그가 닫히는지 확인
    await expect(page.getByRole('dialog')).not.toBeVisible();
  });

  /**
   * 닫기 버튼 sr-only 텍스트 한국어 검증
   * - DialogContent의 X 버튼 sr-only 텍스트가 '닫기'(한국어)인지 확인 (이슈 #53)
   * - 스크린리더 사용자에게 한국어 앱과 일관된 언어 제공
   */
  test('상세 보기 다이얼로그 닫기 버튼 sr-only 텍스트가 한국어 "닫기"이다', async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page, 1);
    await page.goto('/admin/audit-logs');

    await expect(page.getByRole('cell', { name: 'testuser' })).toBeVisible();
    await page.getByRole('row').nth(1).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // sr-only span 텍스트가 '닫기'인지 검증 — 영문 'Close'가 아닌지 확인 (이슈 #53)
    const closeButton = page.getByRole('dialog').getByRole('button');
    await expect(closeButton).toBeVisible();
    const srOnlyText = await closeButton.locator('span.sr-only').textContent();
    expect(srOnlyText).toBe('닫기');
  });
});

/**
 * 조회 실패 안내 role=alert 회귀 (WD-930)
 * - 감사 로그 목록 조회가 500 이면 표 안 실패 문구를 alert 라이브 리전으로 알려 스크린리더가 실패를 알게 한다.
 * - 문구가 든 셀은 td 의 cell 역할을 그대로 유지한다(표 구조 보존).
 */
test.describe('감사 로그 조회 실패 안내 (WD-930)', () => {
  test('감사 로그 목록 500 안내에서 다시 시도하면 조회가 복구된다 (WD-1349)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    const { setOutcome } = await enterWithListError(page, {
      apiPath: '/api/v1/admin/audit-logs',
      pagePath: '/admin/audit-logs',
    });
    const table = page.getByRole('table', { name: '감사 로그' });
    await expect(table.getByRole('button', { name: '필터 초기화' })).toHaveCount(0);

    // 자동 재시도까지 실패한 뒤 응답을 바꿔 버튼으로 복구되는지 확인한다.
    setOutcome({
      status: 200,
      body: createPageResponse([createAuditLog({ id: 1, description: '재시도로 복구한 감사 로그' })]),
    });
    await table.getByRole('button', { name: '다시 시도' }).press('Enter');

    await expect(table.getByRole('cell', { name: '재시도로 복구한 감사 로그' })).toBeVisible();
    await expect(table.getByRole('alert')).toHaveCount(0);
    await expect(table).toBeFocused();
  });

  test('캐시가 남은 감사 로그 재조회가 500이면 다시 시도해 최신 목록을 받는다 (WD-1349)', async ({ authenticatedPage: page }) => {
    await page.clock.install();
    await setupAdminAuth(page);
    const apiPath = '/api/v1/admin/audit-logs';
    await mockApi(page, 'GET', apiPath, createPageResponse([
      createAuditLog({ id: 1, description: '캐시에 남은 감사 로그' }),
    ]));
    await page.goto('/admin/audit-logs');
    const table = page.getByRole('table', { name: '감사 로그' });
    await expect(table.getByRole('cell', { name: '캐시에 남은 감사 로그' })).toBeVisible();

    // 전체 새로고침 없이 홈으로 이동해 쿼리 캐시를 남긴 채, 30초가 지난 목록을 다시 연다.
    await page.getByRole('link', { name: '홈', exact: true }).click();
    await expect(table).toHaveCount(0);
    await page.clock.fastForward(31_000);
    await mockApi(page, 'GET', apiPath, { message: '감사 로그 재조회 서버 오류' }, { status: 500 });
    await page.getByRole('link', { name: '감사 로그', exact: true }).click();

    await expectTableErrorAlert(page, '감사 로그 재조회 서버 오류', { action: '다시 시도' });
    await expect(table.getByRole('cell', { name: '캐시에 남은 감사 로그' })).toHaveCount(0);

    const retryButton = table.getByRole('button', { name: '다시 시도' });
    await retryButton.focus();
    await expect(retryButton).toBeFocused();

    // 캐시가 있는 쿼리는 자동 재조회 중에도 오류 행을 그린다. 응답을 보류해 그 사이의 초점과 중복 실행을 확인한다.
    const automaticRefetch = await holdApi(page, 'GET', apiPath, 500, { message: '재연결 후에도 감사 로그 조회 실패' });
    try {
      await page.context().setOffline(true);
      await page.context().setOffline(false);
      await expect(retryButton).toBeDisabled();
      await expect(retryButton).toBeFocused();
      await expect(retryButton).toHaveAttribute('aria-disabled', 'true');
      // Playwright의 disabled 검사 없이 실제 키 입력을 보내 중복 실행을 확인한다.
      await page.keyboard.press('Enter');
      await expect(retryButton).toBeFocused();
      await expectSingleHeldRequest(() => automaticRefetch.requests.length);
    } finally {
      automaticRefetch.release();
    }
    await expectTableErrorAlert(page, '재연결 후에도 감사 로그 조회 실패', { action: '다시 시도' });
    await expect(retryButton).toBeEnabled();
    await expect(retryButton).toBeFocused();

    const recovery = await holdApi(page, 'GET', apiPath, 200, createPageResponse([
      createAuditLog({ id: 2, description: '재조회로 받은 최신 감사 로그' }),
    ]));
    try {
      // React Query가 조회 중 상태를 알리기 전에 같은 버튼에 들어온 연속 입력도 한 번만 처리한다.
      await retryButton.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
      await expect(retryButton).toBeFocused();
      await expectSingleHeldRequest(() => recovery.requests.length);
    } finally {
      recovery.release();
    }

    await expect(table.getByRole('cell', { name: '재조회로 받은 최신 감사 로그' })).toBeVisible();
    await expect(table.getByRole('alert')).toHaveCount(0);
    await expect(table).toBeFocused();
  });

  test('필터가 적용된 조회 실패에서 조건을 초기화하면 첫 페이지를 다시 조회한다 (WD-1349)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await page.clock.install();
    const failed = await mockApi(
      page, 'GET', '/api/v1/admin/audit-logs', { message: '서버 오류 테스트' }, { status: 500, capture: true },
    );
    await page.goto('/admin/audit-logs?q=needle&action=LOGIN&from=2026-09-01&page=2');

    // 실패한 조회에는 주소에서 읽은 필터와 쪽 번호가 모두 적용되어 있다.
    const failedParams = (await failed.waitForRequest()).searchParams;
    expect(failedParams.get('actionType')).toBe('LOGIN');
    expect(failedParams.get('search')).toBe('needle');
    expect(failedParams.get('startDate')).toMatch(/T.*Z$/);
    expect(failedParams.get('page')).toBe('2');
    await expectTableErrorAlert(page, '서버 오류 테스트', { action: '필터 초기화' });

    const recovered = await mockApi(
      page, 'GET', '/api/v1/admin/audit-logs', createPageResponse([]), { capture: true },
    );
    const table = page.getByRole('table', { name: '감사 로그' });
    await expect(table.getByRole('button', { name: '다시 시도' })).toBeVisible();
    await table.getByRole('button', { name: '필터 초기화' }).press('Enter');

    expect(Object.fromEntries((await recovered.waitForRequest()).searchParams)).toEqual({ page: '0', size: '20' });
    await expect(page).toHaveURL(/\/admin\/audit-logs$/);
    await expect(page.getByLabel('시작 날짜')).toHaveValue('');
    await expect(table.getByRole('cell').getByRole('status')).toHaveText('감사 로그가 없습니다.');
    await expect(table.getByRole('alert')).toHaveCount(0);
    await expect(table).toBeFocused();

    // 초기화 직후 새 검색어를 입력해도 초기 검색어의 디바운스 값이 다시 조회되지 않는다.
    const requestsBefore = recovered.requests.length;
    await page.clock.pauseAt(Date.now() + 1_000); // 디바운스가 실제 시간으로 흐르지 않게 멈춘다
    await page.getByPlaceholder('설명으로 검색...').fill('fresh');
    // 디바운스 동안은 직전 결과(빈 상태)를 그대로 두고, 오류·스켈레톤 없이 옛 검색어(needle)도 다시 조회하지 않는다.
    await expect(table.getByRole('cell').getByRole('status')).toHaveText('감사 로그가 없습니다.');
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    expect(recovered.requests.length).toBe(requestsBefore);
    expect(recovered.requests.some((r) => r.searchParams.get('search') === 'needle')).toBe(false);
    await page.clock.fastForward(300);
    await expect.poll(() => recovered.requests.length).toBe(requestsBefore + 1);
    expect(recovered.lastRequest()?.searchParams.get('search')).toBe('fresh');
  });

  test('검색어 입력 중에는 직전 목록과 전체 건수를 그대로 둔다 (WD-1349)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await page.clock.install();
    const list = await mockApi(
      page, 'GET', '/api/v1/admin/audit-logs',
      createPageResponse([1, 2, 3].map((id) => createAuditLog({ id, description: `감사 로그 ${id}` })), { size: 20 }),
      { capture: true },
    );
    await page.goto('/admin/audit-logs');
    const table = page.getByRole('table', { name: '감사 로그' });
    await expect(table.getByRole('cell', { name: '감사 로그 3', exact: true })).toBeVisible();
    await expect(page.getByText(/총 3건/)).toBeVisible();
    const before = list.requests.length;
    await page.clock.pauseAt(Date.now() + 1_000); // 디바운스가 실제 시간으로 흐르지 않게 멈춘다

    await page.getByPlaceholder('설명으로 검색...').fill('abc');
    // 디바운스가 끝나기 전에는 직전 목록과 건수 문구가 그대로이고 새 요청도 없다.
    await expect(table.getByRole('cell', { name: '감사 로그 3', exact: true })).toBeVisible();
    await expect(table.locator('tbody tr')).toHaveCount(3);
    await expect(page.getByText(/총 3건/)).toBeVisible();
    expect(list.requests.length).toBe(before);

    await page.clock.fastForward(300);
    await expect.poll(() => list.requests.length).toBe(before + 1);
    expect(list.lastRequest()?.searchParams.get('search')).toBe('abc');
  });

  test('오류가 보이는 중 검색어를 입력하면 디바운스 동안 낡은 오류를 숨긴다 (WD-1349)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await page.clock.install();
    await mockApi(page, 'GET', '/api/v1/admin/audit-logs', { message: '서버 오류 테스트' }, { status: 500 });
    await page.goto('/admin/audit-logs');
    await expectTableErrorAlert(page, '서버 오류 테스트', { action: '다시 시도' });
    const table = page.getByRole('table', { name: '감사 로그' });

    await mockApi(page, 'GET', '/api/v1/admin/audit-logs', createPageResponse([
      createAuditLog({ id: 1, description: '검색으로 받은 감사 로그' }),
    ]));
    await page.clock.pauseAt(Date.now() + 1_000); // 디바운스가 실제 시간으로 흐르지 않게 멈춘다
    await page.getByPlaceholder('설명으로 검색...').fill('abc');
    await expect(table.getByRole('alert')).toHaveCount(0);
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);

    await page.clock.fastForward(300);
    // 디바운스가 끝났으니 시간을 다시 흐르게 해 응답 처리 타이머가 돌게 한다.
    await page.clock.resume();
    await expect(table.getByRole('cell', { name: '검색으로 받은 감사 로그' })).toBeVisible();
    await expect(table.getByRole('alert')).toHaveCount(0);
  });

  test('필터 초기화 뒤 초기화 조회도 실패하면 새 다시 시도에 초점이 간다 (WD-1349)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/admin/audit-logs', { message: '서버 오류 테스트' }, { status: 500 });
    await page.goto('/admin/audit-logs?result=FAILURE');
    await expectTableErrorAlert(page, '서버 오류 테스트', { action: '필터 초기화' });
    const table = page.getByRole('table', { name: '감사 로그' });

    // 초기화 조회도 500 이면 초기화 버튼이 사라지므로 새로 생긴 「다시 시도」 로 초점이 가야 한다.
    await table.getByRole('button', { name: '필터 초기화' }).press('Enter');
    await expect(page).toHaveURL(/\/admin\/audit-logs$/);
    await expect(table.getByRole('button', { name: '다시 시도' })).toBeFocused();
  });

  test('필터가 적용된 감사 로그 목록 403 은 권한 안내만 표시한다 (WD-1349)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/admin/audit-logs', { message: 'Access denied' }, { status: 403 });
    await page.goto('/admin/audit-logs?action=LOGIN&page=1&size=50');

    const table = page.getByRole('table', { name: '감사 로그' });
    await expect(table.getByRole('status')).toBeVisible();
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    await expect(table.getByRole('button', { name: '필터 초기화' })).toHaveCount(0);
    await expectTableErrorAlert(page, '감사 로그 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.', { tone: 'muted' });
  });

  test('재연결로 초점이 있던 필터 초기화 버튼이 사라지면 표에 초점이 남는다 (WD-1349)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    const { setOutcome } = await enterWithListError(page, {
      apiPath: '/api/v1/admin/audit-logs',
      pagePath: '/admin/audit-logs?action=LOGIN',
    });
    const table = page.getByRole('table', { name: '감사 로그' });
    const resetButton = table.getByRole('button', { name: '필터 초기화' });
    await table.getByRole('button', { name: '다시 시도' }).press('Tab');
    await expect(resetButton).toBeFocused();

    setOutcome({
      status: 200,
      body: createPageResponse([createAuditLog({ id: 1, description: '재연결로 복구한 감사 로그' })]),
    });
    await page.context().setOffline(true);
    await page.context().setOffline(false);

    await expect(table.getByRole('cell', { name: '재연결로 복구한 감사 로그' })).toBeVisible();
    await expect(resetButton).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/audit-logs\?action=LOGIN$/);
    await expect(table).toBeFocused();
  });

  test('재연결로 오류 행이 0건 빈 행으로 바뀌면 초점이 빈 행의 필터 초기화로 옮겨 간다 (WD-1349 리뷰 후속)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    const { setOutcome } = await enterWithListError(page, {
      apiPath: '/api/v1/admin/audit-logs',
      pagePath: '/admin/audit-logs?action=LOGIN',
    });
    const table = page.getByRole('table', { name: '감사 로그' });
    const resetButton = table.getByRole('button', { name: '필터 초기화' });
    await table.getByRole('button', { name: '다시 시도' }).press('Tab');
    await expect(resetButton).toBeFocused();

    // 다시 연결되면 저절로 재조회되고, 필터에 맞는 결과가 0건이면 같은 「필터 초기화」 가 빈 행에 새로 그려진다.
    setOutcome({ status: 200, body: createPageResponse([]) });
    await page.context().setOffline(true);
    await page.context().setOffline(false);

    await expect(table.getByText('조건에 맞는 감사 로그가 없습니다.')).toBeVisible();
    await expect(table.getByRole('alert')).toHaveCount(0);
    await expect(resetButton).toHaveCount(1);
    await expect(resetButton).toBeFocused();
    await expect(page).toHaveURL(/\/admin\/audit-logs\?action=LOGIN$/);
  });

  test('필터가 적용된 감사 로그 목록 400 은 필터 초기화만 표시한다 (WD-1349)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    const message = '감사 로그 조회 조건이 올바르지 않습니다.';
    await mockApi(page, 'GET', '/api/v1/admin/audit-logs', { message }, { status: 400 });
    await page.goto('/admin/audit-logs?action=LOGIN');

    await expectTableErrorAlert(page, message, { action: '필터 초기화' });
    const table = page.getByRole('table', { name: '감사 로그' });
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });

  for (const { query, requestedPage, requestedSize } of [
    { query: 'page=1', requestedPage: '1', requestedSize: '20' },
    { query: 'size=50', requestedPage: '0', requestedSize: '50' },
    { query: 'page=1&size=50', requestedPage: '1', requestedSize: '50' },
  ]) {
    test(`감사 로그 목록 ${query} 조회가 400 이면 기본 페이지와 크기로 복구한다 (WD-1349)`, async ({ authenticatedPage: page }) => {
      await setupAdminAuth(page);
      const apiPath = '/api/v1/admin/audit-logs';
      const message = '감사 로그 조회 조건이 올바르지 않습니다.';
      const failed = await mockApi(page, 'GET', apiPath, { message }, { status: 400, capture: true });
      await page.goto(`/admin/audit-logs?${query}`);
      expect(Object.fromEntries((await failed.waitForRequest()).searchParams)).toEqual({
        page: requestedPage,
        size: requestedSize,
      });

      const table = page.getByRole('table', { name: '감사 로그' });
      await expectTableErrorAlert(page, message, { action: '필터 초기화' });
      await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);

      const reset = await holdApi(page, 'GET', apiPath, 200, createPageResponse([
        createAuditLog({ description: '기본 페이지의 감사 로그' }),
      ], { size: 20 }));
      try {
        const recovered = page.waitForRequest((request) => new URL(request.url()).pathname === apiPath);
        await table.getByRole('button', { name: '필터 초기화' }).press('Enter');
        expect(Object.fromEntries(new URL((await recovered).url()).searchParams)).toEqual({ page: '0', size: '20' });
        await expect(page).toHaveURL(/\/admin\/audit-logs$/);
        await expect(table).toBeFocused();
      } finally {
        reset.release();
      }

      await expect(table.getByRole('cell', { name: '기본 페이지의 감사 로그' })).toBeVisible();
      await expect(table.getByRole('alert')).toHaveCount(0);
      await expect(table).toBeFocused();
    });
  }
});

/**
 * 검색어 길이 상한 (WD-1111)
 * - 검색 칸은 1,000자까지만 받고(maxLength), 그 길이로 요청한다 — 서버 상한(400)을 화면에서 먼저 막는다.
 * - 서버가 400 을 주면 표 오류 행이 서버 사유(errors.search)를 보인다(listLoadErrorProps → pickBestMessage).
 */
test.describe('감사 로그 검색어 길이 상한 (WD-1111)', () => {
  test('검색 입력은 1,000자까지만 받고 그 길이로 요청한다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([createAuditLog({ id: 1 })]),
      { capture: true },
    );
    await page.goto('/admin/audit-logs');
    await capture.waitForRequest();

    const searchInput = page.getByPlaceholder('설명으로 검색...');
    await expect(searchInput).toHaveAttribute('maxlength', '1000');

    // 1,200자를 한 번에 넣어도 브라우저가 1,000자로 잘라 받는다.
    await searchInput.fill('가'.repeat(1200));
    await expect(searchInput).toHaveValue('가'.repeat(1000));
    await expect
      .poll(() => capture.lastRequest()?.searchParams.get('search')?.length)
      .toBe(1000);
  });

  test('한글 조합이 maxLength 를 넘겨 끝나도 1,000자로 잘라 요청한다 (WD-1131)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      createPageResponse([createAuditLog({ id: 1 })]),
      { capture: true },
    );
    await page.goto('/admin/audit-logs');
    await capture.waitForRequest();

    const searchInput = page.getByPlaceholder('설명으로 검색...');
    // 조합이 끝날 때 maxlength 를 지키지 않는 브라우저를 흉내 낸다.
    await simulateOverlongCompositionEnd(searchInput, '가'.repeat(1200));

    await expect(searchInput).toHaveValue('가'.repeat(1000));
    await expect
      .poll(() => capture.lastRequest()?.searchParams.get('search')?.length)
      .toBe(1000);
    // 표 조회 실패 행(TableErrorRow)의 alert 이 없어야 한다 — 서버가 400 으로 거절하지 않았다는 뜻
    await expect(page.getByRole('cell').filter({ has: page.getByRole('alert') })).toHaveCount(0);
    await expect(page.getByText('검색어는 최대 1,000자까지 입력할 수 있습니다.')).toHaveCount(0);
  });

  test('서버가 검색어 길이로 400 을 주면 표에 그 사유가 보인다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/admin/audit-logs',
      {
        status: 400,
        error: 'Bad Request',
        message: '입력값이 올바르지 않습니다.',
        errors: { search: '검색어는 최대 1,000자까지 입력할 수 있습니다.' },
      },
      { status: 400 },
    );
    await page.goto('/admin/audit-logs');

    await expectTableErrorAlert(page, '검색어는 최대 1,000자까지 입력할 수 있습니다.');
  });
});

/**
 * 감사 로그 필터 열기 가볍게(WD-1414) — Radix Select(모달)는 열 때 body 에 pointer-events:none 을 걸어
 * 문서 전체 스타일을 다시 계산해 저사양에서 200ms 를 넘겼다. 비모달 FilterSelect 로 바꾼 뒤에도 같은 의미(접근성·키보드)를 지키는지 본다.
 */
test.describe('감사 로그 필터 — 가벼운 선택 (WD-1414)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupAuditLogMocks(page, 5);
  });

  test('필터를 열어도 body 에 pointer-events:none 을 걸지 않고, 고르면 결과 쿼리가 실린다', async ({ authenticatedPage: page }) => {
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('row').nth(1)).toBeVisible();

    const trigger = page.getByRole('combobox', { name: '결과 필터' });
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.click();
    await expect(page.getByRole('listbox', { name: '결과 필터' })).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    // 문서 전체 스타일 무효화(상속 속성)를 일으키는 전역 잠금이 없어야 한다
    expect(await page.evaluate(() => document.body.style.pointerEvents)).not.toBe('none');
    // 전체 결과가 고른 상태로 표시된다
    await expect(page.getByRole('option', { name: '전체 결과' })).toHaveAttribute('aria-selected', 'true');

    const req = page.waitForRequest(
      (r) =>
        new URL(r.url()).pathname === '/api/v1/admin/audit-logs' &&
        new URL(r.url()).searchParams.get('result') === 'FAILURE',
    );
    await page.getByRole('option', { name: '실패' }).click();
    await req;
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(trigger).toHaveText('실패');
  });

  test('URL 의 리소스·결과 값이 옵션에 없으면 전체 항목이 보이고 빈 칸이 아니다', async ({ authenticatedPage: page }) => {
    // 알 수 없는 값은 페이지가 '전체'로 정규화하므로 트리거는 빈 칸이 아니라 전체 라벨을 보여야 한다
    await page.goto('/admin/audit-logs?resource=zzz&result=zzz');
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    await expect(page.getByRole('combobox', { name: '리소스 필터' })).toHaveText('전체 리소스');
    await expect(page.getByRole('combobox', { name: '결과 필터' })).toHaveText('전체 결과');
  });

  test('키보드: 열면 고른 항목에 초점, ↓·Enter 로 고르고 Esc 는 트리거로 초점을 돌려준다', async ({ authenticatedPage: page }) => {
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('row').nth(1)).toBeVisible();

    const trigger = page.getByRole('combobox', { name: '결과 필터' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    // 열릴 때 고른 항목(전체 결과)에 초점이 있다
    await expect(page.getByRole('option', { name: '전체 결과' })).toBeFocused();

    // Esc — 닫히고 초점이 트리거로 돌아온다
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // ↓ 로 다음 항목으로 이동해 Enter 로 고른다
    await page.keyboard.press('Enter');
    await expect(page.getByRole('option', { name: '전체 결과' })).toBeFocused();
    const req = page.waitForRequest(
      (r) =>
        new URL(r.url()).pathname === '/api/v1/admin/audit-logs' &&
        new URL(r.url()).searchParams.get('result') !== null,
    );
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await req;
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(trigger).not.toHaveText('전체 결과');
  });

  test('같은 값을 다시 고르면 조회를 다시 하지 않고 닫기만 한다(쪽 유지) — Select 와 같게', async ({ authenticatedPage: page }) => {
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('row').nth(1)).toBeVisible();

    let calls = 0;
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/v1/admin/audit-logs') calls++;
    });
    const trigger = page.getByRole('combobox', { name: '결과 필터' });
    await trigger.click();
    await page.getByRole('option', { name: '전체 결과' }).click(); // 이미 고른 값
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(calls).toBe(0);
  });

  test('접근성: 트리거 aria-controls 가 목록을 가리키고 이름 없는 대화상자가 없으며, Tab 은 옵션을 돌지 않고 목록을 벗어나며 닫는다', async ({ authenticatedPage: page }) => {
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('row').nth(1)).toBeVisible();

    const trigger = page.getByRole('combobox', { name: '결과 필터' });
    await trigger.click();
    const listbox = page.getByRole('listbox', { name: '결과 필터' });
    await expect(listbox).toBeVisible();
    const listId = await listbox.getAttribute('id');
    await expect(trigger).toHaveAttribute('aria-controls', listId!);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 탭 정지는 한 칸(고른 항목)뿐이다
    await expect(page.locator('[role="option"][tabindex="0"]')).toHaveCount(1);
    await expect(page.getByRole('option', { name: '전체 결과' })).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    // 옵션 사이를 돌지 않고 닫히며 초점은 트리거로 돌아온다
    await expect(trigger).toBeFocused();
  });

  test('첫 글자로 이동한다(typeahead) — 「a」→「AI 호스팅 위치 변경」', async ({ authenticatedPage: page }) => {
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('row').nth(1)).toBeVisible();

    await page.getByRole('combobox', { name: '액션 유형 필터' }).click();
    await expect(page.getByRole('option', { name: '전체 액션' })).toBeFocused();
    // 한글 글자는 keyboard.press 가 못 보내 영문 첫 글자로 확인한다 — 「AI 호스팅 위치 변경」 이 A 로 시작하는 유일한 항목
    await page.keyboard.press('a');
    await expect(page.getByRole('option', { name: 'AI 호스팅 위치 변경' })).toBeFocused();
  });
  test('main 을 끝까지 내린 채 필터를 열어도 main 스크롤 위치가 그대로다 (WD-1414 리뷰 후속)', async ({ authenticatedPage: page }) => {
    // 앱 셸은 h-dvh overflow-hidden 이라 window 가 아니라 <main> 이 스크롤 상자다 — 낮은 뷰포트에서 main 을 내린 뒤
    // 필터를 열기 전후 main.scrollTop 이 같은지 본다(window.scrollY 는 항상 0 이라 검증이 안 된다).
    // 참고: 이 목(mock) 레이아웃에선 preventScroll 을 빼도 튀지 않아 회귀 방지용은 아니고, 스크롤 상자를 올바르게 재는 안전망이다
    await page.setViewportSize({ width: 1280, height: 300 });
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('row').nth(1)).toBeVisible();

    const trigger = page.getByRole('combobox', { name: '결과 필터' });
    const main = page.locator('main').first();
    const max = await main.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(max).toBeGreaterThan(40); // main 이 실제로 스크롤 가능해야 이 테스트가 의미가 있다
    await main.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const before = await main.evaluate((el) => el.scrollTop);
    expect(before).toBeGreaterThan(0);
    // click() 은 Playwright 가 트리거를 화면 안으로 스크롤해 버려 측정이 흐려지므로, 스크롤 없이 초점만 주고 키보드로 연다
    await trigger.evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('option', { name: '전체 결과' })).toBeFocused();
    // 초점 이동 뒤 rAF 보정까지 지나게 두 프레임 기다린다
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await main.evaluate((el) => el.scrollTop)).toBe(before);
  });

  test('닫았다 다시 열면 typeahead 글자가 이어지지 않는다 (WD-1414 리뷰 후속)', async ({ authenticatedPage: page }) => {
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('row').nth(1)).toBeVisible();

    const trigger = page.getByRole('combobox', { name: '리소스 필터' });
    await trigger.click();
    await expect(page.getByRole('option', { name: '전체 리소스' })).toBeFocused();
    await page.keyboard.press('a');
    await expect(page.getByRole('option', { name: 'API 연결' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);

    // 0.5초 안에 다시 연다 — 버퍼가 남아 있으면 'as' 로 찾아 어디에도 가지 못한다. 비워졌다면 's' 로 SMTP 설정에 간다
    await trigger.click();
    await expect(page.getByRole('option', { name: '전체 리소스' })).toBeFocused();
    await page.keyboard.press('s');
    await expect(page.getByRole('option', { name: 'SMTP 설정' })).toBeFocused();
  });
});
