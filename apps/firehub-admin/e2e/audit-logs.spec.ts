import type { Locator, Page } from '@playwright/test';

import { ALL_PLATFORM_PERMISSIONS, createAuditLog, createAuditPage } from './factories/platform.factory';
import { mockApi, mockApiFailable, revisitWithStaleCache } from './fixtures/api-mock';
import { expect, loginAs, test } from './fixtures/auth.fixture';
import { expectNoOverflow } from './fixtures/layout';

const PATH = '/api/platform/audit-logs';

test.describe('플랫폼 감사 로그 (WD-4)', () => {
  // WD-11: 기간·표시는 브라우저 로컬 하루 기준 — KST 로 고정해 경계 값을 결정적으로 단언한다.
  test.use({ timezoneId: 'Asia/Seoul' });

  test('KST 운영자: UTC 15:30 기록은 다음 날 00:30 으로 보이고, 하루 필터는 KST 자정 경계를 보낸다 (WD-11)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([createAuditLog({ actionTime: '2026-09-30T15:30:00Z' })]), { capture: true });
    await page.goto('/audit-logs');

    const table = page.getByRole('table', { name: '플랫폼 감사 로그' });
    await expect(table.getByRole('cell', { name: '2026-10-01 00:30:00' })).toBeVisible();

    await page.getByLabel('시작일').fill('2026-10-01');
    await page.getByLabel('종료일').fill('2026-10-01');
    await expect.poll(() => {
      const p = capture.requests.at(-1)?.searchParams;
      return p && `${p.get('from')}|${p.get('to')}`;
    }).toBe('2026-09-30T15:00:00.000Z|2026-10-01T15:00:00.000Z');
  });

  test('목록: 시간·행위자·액션·대상·설명·결과를 그리고 내비가 활성이다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog(),
      createAuditLog({ id: 502, actionType: 'LOGIN', username: 'lee@example.com', resource: 'auth', resourceId: null, description: '로그인 성공', metadata: null, actionTime: '2026-09-30T23:00:05Z' }),
    ]));
    await page.goto('/audit-logs');

    await expect(page.getByRole('link', { name: '감사 로그' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { name: '감사 로그' })).toBeVisible();
    const table = page.getByRole('table', { name: '플랫폼 감사 로그' });
    const row = table.getByRole('row').filter({ hasText: '계정 비활성화' });
    await expect(row.getByRole('cell', { name: '2026-10-01 09:15:30' })).toBeVisible();
    await expect(row.getByRole('cell', { name: 'ops@example.com' })).toBeVisible();
    await expect(row.getByRole('cell', { name: 'kim@example.com' })).toBeVisible();
    await expect(row.getByText('성공', { exact: true })).toHaveAttribute('data-status', 'success');
    // 대상 metadata 가 없는 로그인 행은 대상 '-' — 행위자 셀로 모호하지 않게 행을 고른다.
    const login = table.getByRole('row').filter({ has: page.getByRole('cell', { name: 'lee@example.com', exact: true }) });
    await expect(login.getByRole('cell', { name: '-', exact: true })).toBeVisible();
  });

  test('결과 배지는 성공·실패 무게가 같다(둘 다 옅은 틴트) (WD-15)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, createAuditPage([createAuditLog(), createAuditLog({ id: 502, result: 'FAILURE' })]));
    await page.goto('/audit-logs');
    const table = page.getByRole('table', { name: '플랫폼 감사 로그' });
    const fail = table.getByText('실패', { exact: true });
    await expect(fail).toHaveAttribute('data-status', 'error');
    // 꽉 찬 빨강(bg-destructive + 흰 글자)이 아니라 성공과 같은 /10 틴트다
    await expect(fail).not.toHaveClass(/(^|\s)bg-destructive(\s|$)/);
    await expect(fail).toHaveClass(/bg-destructive\/10/);
    await expect(table.getByText('성공', { exact: true })).toHaveClass(/bg-success\/10/);
  });

  test('필터 결과가 비면 "필터 초기화" 로 모든 필터를 지운다 (WD-15)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, createAuditPage([]));
    await page.goto('/audit-logs');
    await expect(page.getByText('감사 로그가 없습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '필터 초기화' })).toHaveCount(0);

    await page.getByLabel('시작일').fill('2026-09-01');
    await page.getByLabel('행위자').fill('ops');
    await expect(page.getByText('조건에 맞는 감사 로그가 없습니다.')).toBeVisible();
    await page.getByRole('button', { name: '필터 초기화' }).click();
    // 화면 상태로 단언한다 — 초기화 후 params 가 최초 조회와 같아져 staleTime(30s) 안에서는 캐시 적중으로 새 요청이
    // 나가지 않으므로 "마지막 요청에 from 이 없다" 는 단언은 성립하지 않는다(이 파일의 page=0 테스트 주석 참고).
    await expect(page.getByLabel('시작일')).toHaveValue('');
    await expect(page.getByLabel('행위자')).toHaveValue('');
    await expect(page.getByText('감사 로그가 없습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '필터 초기화' })).toHaveCount(0);
    // WD-1272: 누른 버튼이 사라져도 초점이 body 로 떨어지지 않고 첫 필터(행위자)로 돌아온다.
    await expect(page.getByLabel('행위자')).toBeFocused();
  });

  test('대상 입력 안내는 slug 대신 "식별자" 라고 말하고 잘리지 않는 폭이다 (WD-15)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, createAuditPage([]));
    await page.goto('/audit-logs');
    const target = page.getByLabel('대상');
    await expect(target).toHaveAttribute('placeholder', '아이디·테넌트 이름·식별자 일부');
    // 안내 문구 전체가 보이는지: 빈 입력의 scrollWidth 는 placeholder 를 재지 않으므로(w-48 에서도 통과 — 실측),
    // 입력의 실제 글꼴로 placeholder 폭을 재서 패딩을 뺀 글자 영역과 비교한다.
    const fits = await target.evaluate(async (el: HTMLInputElement) => {
      await document.fonts.ready;
      const cs = getComputedStyle(el);
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = cs.font;
      const box = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      return ctx.measureText(el.placeholder).width <= box;
    });
    expect(fits).toBe(true);
  });

  // WD-1130: 서버가 actor·target 을 1,000자로 막는다(초과 시 400) — 입력란이 같은 길이에서 막혀 400 이 나지 않게 한다.
  test('행위자·대상 입력은 서버 상한(1,000자)에서 막힌다 (WD-1130)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, createAuditPage([]));
    await page.goto('/audit-logs');
    await expect(page.getByLabel('행위자')).toHaveAttribute('maxlength', '1000');
    await expect(page.getByLabel('대상')).toHaveAttribute('maxlength', '1000');
    await page.getByLabel('행위자').fill('a'.repeat(1001));
    await expect(page.getByLabel('행위자')).toHaveValue('a'.repeat(1000));
    await page.getByLabel('대상').fill('b'.repeat(1001));
    await expect(page.getByLabel('대상')).toHaveValue('b'.repeat(1000));
  });

  test('필터: 행위자·대상·액션·기간(로컬 자정 순간)을 쿼리로 보내고 페이지를 0 으로 되돌린다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([createAuditLog()], { totalPages: 3, totalElements: 50 }), { capture: true });
    await page.goto('/audit-logs');
    await capture.waitForRequest();

    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('page')).toBe('1');

    await page.getByLabel('행위자').fill('ops');
    await page.getByLabel('대상').fill('kim@');
    await page.getByRole('combobox', { name: '액션' }).click();
    await page.getByRole('option', { name: '계정 비활성화' }).click();
    await page.getByLabel('시작일').fill('2026-09-01');
    await page.getByLabel('종료일').fill('2026-09-30');

    await expect.poll(() => {
      const p = capture.requests.at(-1)?.searchParams;
      return p && [p.get('actor'), p.get('target'), p.get('actionType'), p.get('from'), p.get('to'), p.get('page'), p.get('size')].join('|');
    }).toBe('ops|kim@|ACCOUNT_DEACTIVATE|2026-08-31T15:00:00.000Z|2026-09-30T15:00:00.000Z|0|20');
  });

  test('2페이지에서 행위자를 입력해도 이전 필터로 page=0 요청이 나가지 않는다', async ({ authenticatedPage: page }) => {
    // 전역 staleTime(30s) 안에서는 "이전 필터 + page 0" 이 캐시 적중이라 요청이 안 나가 결함이 가려진다 —
    // 시계를 앞당겨 캐시를 낡게 만든 뒤 입력한다.
    await page.clock.install();
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([createAuditLog()], { totalPages: 3, totalElements: 50 }), { capture: true });
    await page.goto('/audit-logs');
    await capture.waitForRequest();
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('page')).toBe('1');
    await page.clock.fastForward(31_000);

    await page.getByLabel('행위자').fill('ops');
    await expect.poll(() => {
      const p = capture.requests.at(-1)?.searchParams;
      return p && `${p.get('actor')}|${p.get('page')}`;
    }).toBe('ops|0');
    // 디바운스 전에 "이전 필터(actor 없음) + page=0" 요청이 한 번 더 나가면 안 된다(page=0 은 새 필터로만).
    // 첫 요청(초기 로드)도 actor 없음+page=0 이므로 제외한다.
    const stale = capture.requests.slice(1).filter((r) => r.searchParams.get('page') === '0' && !r.searchParams.get('actor'));
    expect(stale).toHaveLength(0);
  });

  test('시작일이 종료일보다 늦으면 조회하지 않고 안내한다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([]), { capture: true });
    await page.goto('/audit-logs');
    await capture.waitForRequest();

    // 종료일만 있는 상태는 정상 필터라 요청이 나간다 — 그 요청을 확인한 뒤에 기준 개수를 잡는다(고정 대기 금지).
    await page.getByLabel('종료일').fill('2026-10-01');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('to')).toBe('2026-10-01T15:00:00.000Z');
    await page.getByLabel('시작일').fill('2026-10-02');

    await expect(page.getByRole('alert').filter({ hasText: '시작일이 종료일보다 늦습니다. 기간을 다시 고르세요.' })).toBeVisible();
    await expect(page.getByLabel('시작일')).toHaveAttribute('max', '2026-10-01');
    await expect(page.getByLabel('종료일')).toHaveAttribute('min', '2026-10-02');
    await expect(page.getByText('기간을 고치면 결과가 표시됩니다.')).toBeVisible();
    // "결과 없음" 과 섞이지 않는다(웹 #541 과 같은 구분)
    await expect(page.getByText('감사 로그가 없습니다.')).toHaveCount(0);

    // 양성 대조: 역전을 풀면 새 요청이 실제로 나간다. 요청은 발생 순서대로 기록되므로, 역전 상태에서
    // 요청이 나갔다면(enabled 가드가 없다면) 이 대조 요청보다 앞에 from > to 로 남는다.
    await page.getByLabel('종료일').fill('2026-10-03');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('to')).toBe('2026-10-03T15:00:00.000Z');
    const inverted = capture.requests.filter((r) => {
      const p = r.searchParams;
      return p.get('from') && p.get('to') && p.get('from')! >= p.get('to')!;
    });
    expect(inverted).toHaveLength(0);
  });

  // WD-1577: 기간 역전 오류를 낭독기가 날짜 칸에서 읽도록 aria-invalid·aria-describedby 로 연결한다.
  test('기간이 역전되면 두 날짜 칸이 aria-invalid 이고 오류 문구를 aria-describedby 로 가리키며, 풀면 뗀다 (WD-1577)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([]), { capture: true });
    await page.goto('/audit-logs');
    await capture.waitForRequest();

    const startInput = page.getByLabel('시작일');
    const endInput = page.getByLabel('종료일');
    const errorAlert = page.getByRole('alert').filter({ hasText: '시작일이 종료일보다 늦습니다' });

    // 한쪽 날짜만 입력(역전 아님)이면 두 속성 모두 DOM 에 없어야 한다.
    await endInput.fill('2026-10-01');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('to')).toBe('2026-10-01T15:00:00.000Z');
    for (const input of [startInput, endInput]) {
      await expect(input).not.toHaveAttribute('aria-invalid');
      await expect(input).not.toHaveAttribute('aria-describedby');
    }

    // 역전: 두 칸이 오류 상태이고 오류 문구 id 를 가리킨다.
    await startInput.fill('2026-10-02');
    await expect(errorAlert).toBeVisible();
    const errorId = await errorAlert.getAttribute('id');
    expect(errorId).toBeTruthy();
    for (const input of [startInput, endInput]) {
      await expect(input).toHaveAttribute('aria-invalid', 'true');
      await expect(input).toHaveAttribute('aria-describedby', errorId!);
    }

    // 역전 해소: 오류 문구와 두 속성이 모두 사라진다.
    await endInput.fill('2026-10-03');
    await expect(errorAlert).toHaveCount(0);
    for (const input of [startInput, endInput]) {
      await expect(input).not.toHaveAttribute('aria-invalid');
      await expect(input).not.toHaveAttribute('aria-describedby');
    }
  });

  test('목록 조회가 403 이 아닌 오류로 실패하면 표에 서버 사유와 다시 시도를 보이고, 누르면 회복한다 (WD-1351)', async ({ authenticatedPage: page }) => {
    const mock = await mockApiFailable(page, 'GET', PATH, createAuditPage([createAuditLog()]), { message: '감사 저장소 점검 중' });
    await page.goto('/audit-logs');
    const table = page.getByRole('table', { name: '플랫폼 감사 로그' });
    await expect(table.getByText('감사 저장소 점검 중')).toBeVisible();
    await expect(page.getByText('이 작업을 수행할 권한이 없습니다.')).toHaveCount(0);

    mock.setFailing(false);
    await table.getByRole('button', { name: '다시 시도' }).click();
    await expect(table.getByRole('cell', { name: 'ops@example.com' })).toBeVisible();
    await expect(table.getByText('감사 저장소 점검 중')).toHaveCount(0);
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });

  test('0건을 받아 둔 목록의 재조회가 실패하면 결과 없음 대신 서버 사유와 다시 시도를 보인다 (WD-1351)', async ({ authenticatedPage: page }) => {
    const mock = await mockApiFailable(page, 'GET', PATH, createAuditPage([]), { message: '감사 재조회 실패', failing: false });
    await page.clock.install({ time: new Date() });
    await page.goto('/audit-logs');
    const table = page.getByRole('table', { name: '플랫폼 감사 로그' });
    await expect(table.getByText('감사 로그가 없습니다.')).toBeVisible();

    await revisitWithStaleCache(page, '계정', '감사 로그', () => mock.setFailing(true));
    await expect(table.getByText('감사 재조회 실패')).toBeVisible();
    await expect(table.getByText('감사 로그가 없습니다.')).toHaveCount(0);

    mock.setFailing(false);
    await table.getByRole('button', { name: '다시 시도' }).click();
    await expect(table.getByText('감사 로그가 없습니다.')).toBeVisible();
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });

  test('서버 사유가 없는 500 은 고정 문구를 보인다 (WD-1351)', async ({ authenticatedPage: page }) => {
    await mockApiFailable(page, 'GET', PATH, createAuditPage([createAuditLog()]));
    await page.goto('/audit-logs');
    await expect(page.getByRole('table', { name: '플랫폼 감사 로그' }).getByText('감사 로그 목록을 불러오지 못했습니다.')).toBeVisible();
  });

  test('다시 시도가 또 실패하면 초점이 새 다시 시도 버튼으로 돌아온다 (WD-1351)', async ({ authenticatedPage: page }) => {
    await mockApiFailable(page, 'GET', PATH, createAuditPage([createAuditLog()]), { message: '계속 실패' });
    await page.goto('/audit-logs');
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();
  });

  test('필터를 건 채 실패해도 다시 시도는 같은 필터로 조회한다 (WD-1351)', async ({ authenticatedPage: page }) => {
    const mock = await mockApiFailable(page, 'GET', PATH, createAuditPage([createAuditLog()]), { message: '일시 오류' });
    await page.goto('/audit-logs');
    await page.getByLabel('행위자').fill('ops');
    // 디바운스가 끝나 actor=ops 요청이 실제로 나가 실패할 때까지 기다린다 — 초기 실패의 버튼이 남아 있어도 통과하지 않게 한다.
    await expect.poll(() => mock.requests.at(-1)?.searchParams.get('actor')).toBe('ops');
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeEnabled();

    mock.setFailing(false);
    const before = mock.requests.length;
    await page.getByRole('button', { name: '다시 시도' }).click();
    // 클릭 뒤에 나간 요청이 같은 필터를 싣고, 행이 그려진다
    await expect.poll(() => mock.requests.length).toBeGreaterThan(before);
    expect(mock.requests.slice(before).every((u) => u.searchParams.get('actor') === 'ops')).toBe(true);
    await expect(page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('cell', { name: 'ops@example.com' })).toBeVisible();
  });

  test('테넌트 생명주기 행: 액션 라벨·대상(이름·slug)·액션 필터 (WD-12)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({
        id: 601,
        actionType: 'TENANT_SUSPEND',
        resource: 'tenant',
        resourceId: '42',
        description: '테넌트 정지 처리',
        metadata: { plane: 'platform', tenantSlug: 'seoul', tenantName: '서울소방청' },
      }),
      createAuditLog({
        id: 602,
        actionType: 'TENANT_CREATE',
        resource: 'tenant',
        resourceId: '43',
        description: '테넌트 생성 처리',
        metadata: { plane: 'platform', tenantSlug: 'busan', tenantName: '부산소방청' },
      }),
      createAuditLog({
        id: 603,
        actionType: 'TENANT_ACTIVATE',
        resource: 'tenant',
        resourceId: '44',
        description: '테넌트 활성화 처리',
        metadata: { plane: 'platform', tenantSlug: 'daegu', tenantName: '대구소방청' },
      }),
    ]), { capture: true });
    await page.goto('/audit-logs');

    // 행은 대상 셀로 찾고, 액션 칸(시간·행위자·액션·대상 → 3번째)을 열 위치로 단언한다 — 설명 칸 문구와 섞이지 않게.
    const row = page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('row').filter({ hasText: '서울소방청 (seoul)' });
    await expect(row.getByRole('cell').nth(2)).toHaveText('테넌트 정지');
    const rowOf = (target: string) =>
      page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('row').filter({ hasText: target });
    await expect(rowOf('부산소방청 (busan)').getByRole('cell').nth(2)).toHaveText('테넌트 생성');
    await expect(rowOf('대구소방청 (daegu)').getByRole('cell').nth(2)).toHaveText('테넌트 활성화');
    // 숫자 id(42)가 아니라 이름·slug 로 보인다
    await expect(row.getByRole('cell', { name: '서울소방청 (seoul)' })).toBeVisible();

    await page.getByRole('combobox', { name: '액션' }).click();
    await page.getByRole('option', { name: '테넌트 생성' }).click();
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actionType')).toBe('TENANT_CREATE');
  });

  test('계정 생성 행: "계정 생성" 라벨·대상 username·액션 필터 (WD-46)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({
        id: 701,
        actionType: 'ACCOUNT_CREATE',
        resourceId: '77',
        description: '소속 없는 계정 생성(임시 비밀번호, 첫 로그인 시 변경 강제)',
        metadata: { plane: 'platform', targetUsername: 'new@example.com' },
      }),
    ]), { capture: true });
    await page.goto('/audit-logs');

    const row = page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('row').filter({ hasText: 'new@example.com' });
    await expect(row.getByRole('cell').nth(2)).toHaveText('계정 생성');

    await page.getByRole('combobox', { name: '액션' }).click();
    await page.getByRole('option', { name: '계정 생성', exact: true }).click();
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actionType')).toBe('ACCOUNT_CREATE');
  });

  test('모르는 액션은 원문 그대로, 빈 결과는 빈 상태 문구', async ({ authenticatedPage: page }) => {
    // WD-12 로 TENANT_SUSPEND 는 라벨이 생겼다 — 매핑에 없을 값으로 원문 폴백을 지킨다.
    await mockApi(page, 'GET', PATH, createAuditPage([createAuditLog({ actionType: 'PLATFORM_UNMAPPED_ACTION' })]));
    await page.goto('/audit-logs');
    await expect(page.getByRole('cell', { name: 'PLATFORM_UNMAPPED_ACTION' })).toBeVisible();

    await mockApi(page, 'GET', PATH, createAuditPage([]));
    await page.getByLabel('행위자').fill('nobody');
    await expect(page.getByText('감사 로그가 없습니다.')).toBeVisible();
  });

  test('403 이면 권한 없음 배너로 본문을 바꾼다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, { status: 403, error: 'Forbidden', message: 'Forbidden' }, { status: 403 });
    await page.goto('/audit-logs');
    await expect(page.getByText('이 작업을 수행할 권한이 없습니다.')).toBeVisible();
    // 서버 403 으로 본문이 권한 안내면 탭 제목도 같다 (WD-1553)
    await expect(page).toHaveTitle('접근 권한 없음 · 운영자 콘솔 · Smart Fire Hub');
  });

  test('platform:member:read 가 없으면 내비에 감사 로그가 없고 직접 진입은 권한 안내', async ({ page }) => {
    await loginAs(page, ALL_PLATFORM_PERMISSIONS.filter((p) => p !== 'platform:member:read'));
    await page.goto('/tenants');
    // 셸이 실제로 그려진 뒤에만 "없음" 이 의미를 갖는다.
    await expect(page.getByRole('navigation', { name: '주요 메뉴' })).toBeVisible();
    await expect(page.getByRole('link', { name: '테넌트' })).toBeVisible();
    await expect(page.getByRole('link', { name: '감사 로그' })).toHaveCount(0);

    await page.goto('/audit-logs');
    await expect(page.getByRole('heading', { name: '감사 로그' })).toBeVisible(); // ProtectedRoute deniedTitle
    await expect(page.getByText('이 작업을 수행할 권한이 없습니다.')).toBeVisible();
  });
  test('계정 사건 행(WD-290): 로그인 실패·계정 잠금·비밀번호 변경이 한글 라벨로 보이고 필터로 조회된다', async ({ authenticatedPage: page }) => {
    // 워크스페이스가 하나로 정해지지 않는 계정(없는 아이디 포함)의 사건은 테넌트 없는 행이라 운영자 콘솔에 남는다.
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({
        id: 801,
        username: 'ghost@example.com',
        actionType: 'LOGIN',
        resource: 'auth',
        description: '로그인 실패 — 없는 아이디',
        result: 'FAILURE',
        metadata: { reason: 'UNKNOWN_USER' },
      }),
      createAuditLog({
        id: 802,
        username: 'multi@example.com',
        actionType: 'ACCOUNT_LOCKED',
        resource: 'auth',
        description: '로그인 5회 연속 실패로 계정 잠금',
      }),
      createAuditLog({
        id: 803,
        username: 'changer@example.com',
        actionType: 'PASSWORD_CHANGE',
        resource: 'user',
        description: '비밀번호 변경',
      }),
    ]), { capture: true });
    await page.goto('/audit-logs');

    const rowOf = (text: string) =>
      page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('row').filter({ hasText: text });
    await expect(rowOf('로그인 실패 — 없는 아이디').getByRole('cell').nth(2)).toHaveText('로그인');
    await expect(rowOf('계정 잠금').getByRole('cell').nth(2)).toHaveText('계정 잠금');
    await expect(rowOf('changer@example.com').getByRole('cell').nth(2)).toHaveText('비밀번호 변경');
    await expect(page.getByText('ACCOUNT_LOCKED')).toHaveCount(0);
    await expect(page.getByText('PASSWORD_CHANGE')).toHaveCount(0);

    await page.getByRole('combobox', { name: '액션' }).click();
    await page.getByRole('option', { name: '계정 잠금' }).click();
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actionType')).toBe('ACCOUNT_LOCKED');
  });

  test('소유자 지정 행(WD-1132): 소유권 이전·역할 부여가 한글 라벨로 보이고 필터로 조회된다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({
        id: 811,
        username: 'ops-owner@example.com',
        actionType: 'OWNER_TRANSFER',
        resource: 'tenant',
        resourceId: '1',
        description: '운영자가 테넌트 소유자를 지정',
        metadata: { plane: 'platform', tenantSlug: 'hanbit', tenantName: '한빛소방서' },
      }),
      createAuditLog({
        id: 812,
        username: 'ops-role@example.com',
        actionType: 'ROLE_ASSIGN',
        resource: 'tenant',
        resourceId: '1',
        description: '소유권 이전으로 ADMIN 역할 부여',
        metadata: { plane: 'platform', tenantSlug: 'hanbit', tenantName: '한빛소방서' },
      }),
    ]), { capture: true });
    await page.goto('/audit-logs');

    const rowOf = (text: string) =>
      page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('row').filter({ hasText: text });
    await expect(rowOf('ops-owner@example.com').getByRole('cell').nth(2)).toHaveText('소유권 이전');
    await expect(rowOf('ops-role@example.com').getByRole('cell').nth(2)).toHaveText('역할 부여');
    await expect(page.getByText('OWNER_TRANSFER')).toHaveCount(0);
    await expect(page.getByText('ROLE_ASSIGN')).toHaveCount(0);

    await page.getByRole('combobox', { name: '액션' }).click();
    await page.getByRole('option', { name: '소유권 이전' }).click();
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actionType')).toBe('OWNER_TRANSFER');
    await page.getByRole('combobox', { name: '액션' }).click();
    await page.getByRole('option', { name: '역할 부여' }).click();
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actionType')).toBe('ROLE_ASSIGN');
  });

  // WD-1157: 서버가 플랫폼 감사로 쓰는 멤버 추가·저장소 연결 확인/스크립트 재발급·최초 운영자 가입도 원문 코드가 아니라 라벨로 보여야 한다.
  test('테넌트 멤버·저장소·최초 가입 행(WD-1157): 한글 라벨로 보이고 필터로 조회된다', async ({ authenticatedPage: page }) => {
    // 목 행의 resource·resourceId·description·metadata 는 서버가 실제로 기록하는 값이다(PlatformTenantMemberService.addMember·TenantDataStoreSetupService.verify/reissueScript·PlatformAuthService.afterBootstrapSignup).
    // 멤버 추가·저장소 감사 details 는 둘 다 tenantId·slug·tenantName 을 싣는다(WD-1180).
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({
        id: 821, username: 'member-ops@example.com', actionType: 'MEMBER_ADD', resource: 'tenant', resourceId: '1',
        description: '새 계정을 만들어 테넌트 멤버로 추가',
        metadata: { plane: 'platform', tenantId: 1, tenantSlug: 'acme', tenantName: '에이씨엠이', userId: 31, username: 'kim@example.com', created: true, roles: ['USER'] },
      }),
      createAuditLog({
        id: 822, username: 'verify-ops@example.com', actionType: 'TENANT_DATA_STORE_VERIFY', resource: 'tenant', resourceId: '1',
        description: '테넌트 데이터셋 저장소 계정 검증',
        metadata: { plane: 'platform', tenantId: 1, tenantSlug: 'acme', tenantName: '에이씨엠이', result: 'READY', failedAccounts: [] },
      }),
      createAuditLog({
        id: 823, username: 'reissue-ops@example.com', actionType: 'TENANT_DATA_STORE_SCRIPT_REISSUE', resource: 'tenant', resourceId: '1',
        description: '테넌트 데이터셋 저장소 스크립트 재발급',
        metadata: { plane: 'platform', tenantId: 1, tenantSlug: 'acme', tenantName: '에이씨엠이', dataStoreBackend: 'TIBERO' },
      }),
      createAuditLog({
        id: 824, username: 'first-ops@example.com', actionType: 'BOOTSTRAP_SIGNUP', resource: 'user', resourceId: '1',
        description: '첫 운영자 계정 가입(부트스트랩)',
        metadata: { plane: 'platform', username: 'first-ops@example.com', ip: '10.0.0.5', roles: ['SUPER_ADMIN', 'ADMIN', 'USER'] },
      }),
    ]), { capture: true });
    await page.goto('/audit-logs');

    const rowOf = (text: string) =>
      page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('row').filter({ hasText: text });
    await expect(rowOf('member-ops@example.com').getByRole('cell').nth(2)).toHaveText('멤버 추가');
    await expect(rowOf('verify-ops@example.com').getByRole('cell').nth(2)).toHaveText('저장소 연결 확인');
    await expect(rowOf('reissue-ops@example.com').getByRole('cell').nth(2)).toHaveText('저장소 스크립트 재발급');
    await expect(rowOf('first-ops@example.com').getByRole('cell').nth(2)).toHaveText('최초 운영자 가입');
    // WD-1180: 대상 칸 — 멤버 추가는 「멤버 · 이름 (slug)」, 저장소 확인·재발급은 「이름 (slug)」, 최초 가입은 가입 아이디(resourceId 숫자 아님).
    await expect(rowOf('member-ops@example.com').getByRole('cell', { name: 'kim@example.com · 에이씨엠이 (acme)', exact: true })).toBeVisible();
    await expect(rowOf('verify-ops@example.com').getByRole('cell', { name: '에이씨엠이 (acme)', exact: true })).toBeVisible();
    await expect(rowOf('reissue-ops@example.com').getByRole('cell', { name: '에이씨엠이 (acme)', exact: true })).toBeVisible();
    await expect(rowOf('first-ops@example.com').getByRole('cell').nth(3)).toHaveText('first-ops@example.com');
    for (const code of ['MEMBER_ADD', 'TENANT_DATA_STORE_VERIFY', 'TENANT_DATA_STORE_SCRIPT_REISSUE', 'BOOTSTRAP_SIGNUP']) {
      await expect(page.getByText(code, { exact: true })).toHaveCount(0);
    }

    await page.getByRole('combobox', { name: '액션' }).click();
    for (const label of ['멤버 추가', '저장소 연결 확인', '저장소 스크립트 재발급', '최초 운영자 가입']) {
      await expect(page.getByRole('option', { name: label })).toBeVisible();
    }
    await page.getByRole('option', { name: '멤버 추가' }).click();
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actionType')).toBe('MEMBER_ADD');
    await page.getByRole('combobox', { name: '액션' }).click();
    await page.getByRole('option', { name: '저장소 스크립트 재발급' }).click();
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actionType')).toBe('TENANT_DATA_STORE_SCRIPT_REISSUE');
  });

  // WD-1158: 소유권 이전 행은 숫자 id 가 아니라 옛 소유자 → 새 소유자 이름으로 보인다. 이름 없는 옛 행은 기존 표기 그대로.
  test('소유권 이전 행(WD-1158): 대상 칸에 옛 소유자 → 새 소유자 이름, 이름 없는 옛 행은 기존 표기', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({
        id: 821,
        username: 'ops-new@example.com',
        actionType: 'OWNER_TRANSFER',
        resource: 'tenant',
        resourceId: '1',
        description: '운영자가 테넌트 소유자를 지정',
        metadata: { plane: 'platform', tenantSlug: 'hanbit', tenantName: '한빛소방서', toUsername: 'new@x', fromUsernames: ['old@x', 'old2@x'] },
      }),
      createAuditLog({
        id: 822,
        username: 'ops-legacy@example.com',
        actionType: 'OWNER_TRANSFER',
        resource: 'tenant',
        resourceId: '1',
        description: '운영자가 테넌트 소유자를 지정',
        metadata: { plane: 'platform', tenantSlug: 'hanbit', tenantName: '한빛소방서' },
      }),
    ]));
    await page.goto('/audit-logs');

    const rowOf = (text: string) =>
      page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('row').filter({ hasText: text });
    await expect(rowOf('ops-new@example.com').getByRole('cell', { name: /old@x, old2@x → new@x/ })).toBeVisible();
    await expect(rowOf('ops-new@example.com').getByRole('cell', { name: /한빛소방서 \(hanbit\)/ })).toBeVisible();
    await expect(rowOf('ops-legacy@example.com').getByRole('cell', { name: '한빛소방서 (hanbit)', exact: true })).toBeVisible();
    await expect(rowOf('ops-legacy@example.com').getByText('→')).toHaveCount(0);
  });
  // WD-1158: 옛 소유자가 없던 테넌트의 복구 지정 — fromUsernames 가 비어도 새 소유자 이름은 대상 칸에 보인다.
  test('소유권 이전 행(WD-1158): 옛 소유자가 없으면 → 새 소유자 · 테넌트', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({
        id: 823,
        username: 'ops-recover@example.com',
        actionType: 'OWNER_TRANSFER',
        resource: 'tenant',
        resourceId: '1',
        description: '운영자가 테넌트 소유자를 지정',
        metadata: { plane: 'platform', tenantSlug: 'hanbit', tenantName: '한빛소방서', toUsername: 'new@x', fromUsernames: [] },
      }),
    ]));
    await page.goto('/audit-logs');

    const cell = page
      .getByRole('table', { name: '플랫폼 감사 로그' })
      .getByRole('row')
      .filter({ hasText: 'ops-recover@example.com' })
      .getByRole('cell', { name: '→ new@x · 한빛소방서 (hanbit)', exact: true });
    await expect(cell).toBeVisible();
  });
  // WD-1180: 숫자 id 만 보이던 대상 칸 — 저장소 확인·재발급은 "이름 (slug)", 최초 운영자 가입은 username,
  // 멤버 추가·역할 부여는 "멤버 · 테넌트"(소유권 이전과 같은 모양). 키가 없는 옛 행은 resourceId 폴백.
  test('대상 칸(WD-1180): 저장소 확인·재발급·최초 가입·멤버 추가·역할 부여가 사람이 읽는 이름으로 보인다', async ({ authenticatedPage: page }) => {
    const tenantMeta = { plane: 'platform', tenantId: 7, tenantSlug: 'acme', tenantName: '에이콤' };
    await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({ id: 901, username: 'ops-verify@example.com', actionType: 'TENANT_DATA_STORE_VERIFY', resource: 'tenant', resourceId: '7', description: '검증', metadata: { ...tenantMeta, result: 'READY' } }),
      createAuditLog({ id: 902, username: 'ops-reissue@example.com', actionType: 'TENANT_DATA_STORE_SCRIPT_REISSUE', resource: 'tenant', resourceId: '7', description: '재발급', metadata: { ...tenantMeta, dataStoreBackend: 'TIBERO' } }),
      createAuditLog({ id: 903, username: 'ops-signup@example.com', actionType: 'BOOTSTRAP_SIGNUP', resource: 'user', resourceId: '55', description: '가입', metadata: { plane: 'platform', username: 'first-admin' } }),
      createAuditLog({ id: 904, username: 'ops-member@example.com', actionType: 'MEMBER_ADD', resource: 'tenant', resourceId: '7', description: '멤버 추가', metadata: { plane: 'platform', tenantId: 7, tenantSlug: 'acme', tenantName: '에이콤', userId: 3, username: 'kim@x' } }),
      createAuditLog({ id: 905, username: 'ops-role@example.com', actionType: 'ROLE_ASSIGN', resource: 'tenant', resourceId: '7', description: '역할 부여', metadata: { plane: 'platform', tenantId: 7, tenantSlug: 'acme', tenantName: '에이콤', userId: 3, username: 'kim@x', added: ['ADMIN'] } }),
      createAuditLog({ id: 907, username: 'ops-old-member@example.com', actionType: 'MEMBER_ADD', resource: 'tenant', resourceId: '7', description: '옛 행', metadata: { plane: 'platform', tenantId: 7, tenantSlug: 'acme', userId: 3, username: 'old@x' } }),
      createAuditLog({ id: 906, username: 'ops-old-verify@example.com', actionType: 'TENANT_DATA_STORE_VERIFY', resource: 'tenant', resourceId: '9', description: '옛 행', metadata: { plane: 'platform', result: 'READY' } }),
    ]));
    await page.goto('/audit-logs');

    const targetOf = (actor: string) =>
      page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('row').filter({ hasText: actor }).getByRole('cell').nth(3);
    await expect(targetOf('ops-verify@example.com')).toHaveText('에이콤 (acme)');
    await expect(targetOf('ops-reissue@example.com')).toHaveText('에이콤 (acme)');
    await expect(targetOf('ops-signup@example.com')).toHaveText('first-admin');
    await expect(targetOf('ops-member@example.com')).toHaveText('kim@x · 에이콤 (acme)');
    await expect(targetOf('ops-role@example.com')).toHaveText('kim@x · 에이콤 (acme)');
    // tenantName 이 없는 옛 멤버 추가 행은 slug 만.
    await expect(targetOf('ops-old-member@example.com')).toHaveText('old@x · acme');
    await expect(targetOf('ops-old-verify@example.com')).toHaveText('9');
  });
  // WD-1158: 옛 소유자 여럿의 긴 대상 칸이 줄바꿈되어 1280px 화면에서 결과 배지가 표 밖(가로 스크롤)으로 밀리지 않는다.
  test('소유권 이전 행(WD-1158): 긴 대상 칸에도 결과 배지가 화면 안에 있다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({
        id: 824,
        username: 'ops-long@example.com',
        actionType: 'OWNER_TRANSFER',
        resource: 'tenant',
        resourceId: '1',
        description: '운영자가 테넌트 소유자를 지정',
        metadata: {
          plane: 'platform',
          tenantSlug: 'hanbit-fire-station',
          tenantName: '한빛소방서 본부',
          toUsername: 'new-owner-account@example.com',
          fromUsernames: ['old-owner-one@example.com', 'old-owner-two@example.com'],
        },
      }),
    ]));
    await page.goto('/audit-logs');

    const row = page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('row').filter({ hasText: 'ops-long@example.com' });
    await expect(row.getByText('성공')).toBeInViewport({ ratio: 1 });
  });

  // WD-1158: 공백 없는 긴 이메일 하나(~90자)도 대상 칸 안에서 꺾여야 한다 — 칸의 max-width 는 열 폭을 못 묶어 배지가 밀렸다.
  test('소유권 이전 행(WD-1158): 공백 없는 긴 단일 이메일도 결과 배지가 화면 안, 가로 넘침 없음', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const longEmail = 'averyveryveryverylongownername.with.no.spaces.at.all@some-very-long-domain-example.com';
    await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({
        id: 825,
        username: 'ops-nobreak@example.com',
        actionType: 'OWNER_TRANSFER',
        resource: 'tenant',
        resourceId: '1',
        description: '운영자가 테넌트 소유자를 지정',
        metadata: {
          plane: 'platform',
          tenantSlug: 'hanbit-fire-station',
          tenantName: '한빛소방서 본부',
          toUsername: longEmail,
          fromUsernames: [longEmail],
        },
      }),
    ]));
    await page.goto('/audit-logs');

    const row = page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('row').filter({ hasText: 'ops-nobreak@example.com' });
    await expect(row.getByText('성공')).toBeInViewport({ ratio: 1 });
    await expectBadgeInsideScrollBox(page, row.getByText('성공'));
  });

  // WD-1158: 행위자·설명 칸도 폭이 묶여야 한다 — 긴 단일 이메일 행위자, 공백 없는 긴 대상, 300자 설명이 열을 밀어 배지가 잘리면 안 된다.
  test('일반 행(WD-1158): 긴 행위자·대상·설명에도 결과 배지가 표 스크롤 상자 안, 넘침 없음', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const longEmail = 'averyveryveryverylongactorname.with.no.spaces.at.all@some-very-long-domain-example.com';
    const longTarget = 'targetaccountwithaveryveryverylongname.and.no.spaces.anywhere.at.all@another-long-domain-example.com';
    await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({
        id: 826,
        username: longEmail,
        actionType: 'ACCOUNT_STATUS_CHANGE',
        resource: 'user',
        resourceId: '9',
        description: '긴설명'.repeat(100),
        metadata: { plane: 'platform', targetUsername: longTarget },
      }),
    ]));
    await page.goto('/audit-logs');

    const row = page.getByRole('table', { name: '플랫폼 감사 로그' }).getByRole('row').filter({ hasText: longTarget });
    await expectBadgeInsideScrollBox(page, row.getByText('성공'));
  });

  // WD-2089: 안쪽 div 의 anywhere 때문에 휴대폰 폭에서 행위자·대상 칸이 글자 하나 폭까지 눌려 여러 줄로 쪼개졌다.
  test('좁은 화면(WD-2089): 행위자·대상이 글자 중간에서 쪼개지지 않고 표만 가로로 밀린다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const longEmail = 'averyveryveryverylongactorname.with.no.spaces.at.all@some-very-long-domain-example.com';
    await mockApi(page, 'GET', PATH, createAuditPage([
      createAuditLog({ id: 827, actionType: 'LOGIN', username: 'workloop@example.com', resource: 'auth', resourceId: null, description: '로그인 성공', metadata: null }),
      createAuditLog({
        id: 828,
        username: 'ops-long@example.com',
        actionType: 'OWNER_TRANSFER',
        resource: 'tenant',
        resourceId: '1',
        description: '운영자가 테넌트 소유자를 지정',
        metadata: {
          plane: 'platform',
          tenantSlug: 'hanbit-fire-station',
          tenantName: '한빛소방서 본부',
          toUsername: 'new-owner-account@example.com',
          fromUsernames: ['old-owner-one@example.com', 'old-owner-two@example.com'],
        },
      }),
      createAuditLog({ id: 829, actionType: 'LOGIN', username: longEmail, resource: 'auth', resourceId: null, description: '로그인 성공', metadata: null }),
    ]));
    await page.goto('/audit-logs');

    const table = page.getByRole('table', { name: '플랫폼 감사 로그' });
    /** 행위자(1번)·대상(3번) 칸 안쪽 div 의 폭과 줄 수(높이 ÷ line-height)를 잰다. */
    const measure = async (actor: string, column: 1 | 3) => {
      const div = table.getByRole('row').filter({ hasText: actor }).getByRole('cell').nth(column).locator('div');
      await expect(div).toBeVisible();
      return div.evaluate(async (el) => {
        await document.fonts.ready;
        const { width, height } = el.getBoundingClientRect();
        return { width, lines: Math.round(height / parseFloat(getComputedStyle(el).lineHeight)) };
      });
    };

    expect((await measure('workloop@example.com', 1)).lines).toBe(1);
    // 대상은 상한(320px)까지 넓어진 뒤에야 줄바꿈한다
    const target = await measure('ops-long@example.com', 3);
    expect(target.width).toBeGreaterThan(300);
    expect(target.width).toBeLessThanOrEqual(320);
    expect(target.lines).toBeLessThanOrEqual(5);
    // 상한(240px)보다 긴 이메일은 칸을 더 넓히지 않고 안에서 줄바꿈한다
    const long = await measure(longEmail, 1);
    expect(long.width).toBeLessThanOrEqual(240);
    expect(long.lines).toBeLessThanOrEqual(4);
    // 표는 스크롤 상자 안에서만 넘치고 페이지는 넘치지 않는다
    const wrap = await table.evaluate((el) => {
      const box = el.parentElement as HTMLElement;
      return { scrollWidth: box.scrollWidth, clientWidth: box.clientWidth };
    });
    expect(wrap.scrollWidth).toBeGreaterThan(wrap.clientWidth);
    await expectNoOverflow(page.locator('html'));

    // lg 바로 아래(1023px)까지 같은 배치다 — 경계를 더 좁은 쪽으로 옮기면 태블릿에서 다시 쪼개진다
    await page.setViewportSize({ width: 1023, height: 800 });
    expect((await measure('workloop@example.com', 1)).lines).toBe(1);
    expect((await measure('ops-long@example.com', 3)).width).toBeGreaterThan(300);
  });
});

/** 결과 배지가 화면 안이고, 표 스크롤 상자(overflow-x-auto 부모)가 가로로 넘치지 않으며 배지 오른쪽 끝이 상자 안인지 단언한다. */
async function expectBadgeInsideScrollBox(page: Page, badge: Locator) {
  await expect(badge).toBeInViewport({ ratio: 1 });
  const box = await page.getByRole('table', { name: '플랫폼 감사 로그' }).evaluate((table) => {
    const wrap = table.parentElement as HTMLElement;
    return { scrollWidth: wrap.scrollWidth, clientWidth: wrap.clientWidth, right: wrap.getBoundingClientRect().right };
  });
  expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
  const badgeRight = await badge.evaluate((el) => el.getBoundingClientRect().right);
  expect(badgeRight).toBeLessThanOrEqual(box.right);
}

test.describe('감사 로그 — 필터를 주소에 (WD-1352)', () => {
  test.use({ timezoneId: 'Asia/Seoul' });
  const MANY = () => createAuditPage([createAuditLog()], { totalPages: 3, totalElements: 50 });

  test('액션 필터를 고르면 주소에 action 이 담기고 새로고침해도 유지된다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs');

    await page.getByRole('combobox', { name: '액션' }).click();
    await page.getByRole('option', { name: '테넌트 정지' }).click();
    await expect(page).toHaveURL(/action=TENANT_SUSPEND/);

    await page.reload();
    await expect(page.getByRole('combobox', { name: '액션' })).toHaveText('테넌트 정지');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actionType')).toBe('TENANT_SUSPEND');
  });

  test('행위자·대상·기간이 주소로 왕복한다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs?actor=관리자&target=t1&from=2026-12-01&to=2026-12-05&page=1');

    await expect(page.getByLabel('행위자')).toHaveValue('관리자');
    await expect(page.getByLabel('대상')).toHaveValue('t1');
    await expect(page.getByLabel('시작일')).toHaveValue('2026-12-01');
    await expect(page.getByLabel('종료일')).toHaveValue('2026-12-05');
    const first = await capture.waitForRequest();
    expect(first.searchParams.get('actor')).toBe('관리자');
    expect(first.searchParams.get('target')).toBe('t1');
    expect(first.searchParams.get('page')).toBe('1');
    expect(first.searchParams.get('from')).toBe('2026-11-30T15:00:00.000Z');
    expect(first.searchParams.get('to')).toBe('2026-12-05T15:00:00.000Z');
  });

  test('한글 행위자 입력이 깨지지 않고 주소에 담긴다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, MANY());
    await page.goto('/audit-logs');
    const actor = page.getByLabel('행위자');
    await actor.pressSequentially('관리자');
    await expect(actor).toHaveValue('관리자');
    await expect(page).toHaveURL(/actor=%EA%B4%80%EB%A6%AC%EC%9E%90/);
  });

  test('IME 조합 중에는 주소에 쓰지 않고 조합이 끝나면 쓴다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, MANY());
    await page.goto('/audit-logs');
    const actor = page.getByLabel('행위자');
    await actor.focus();
    // 조합 이벤트를 직접 흉내 낸다: start → 중간 글자 입력 → (주소 불변 확인) → end.
    // 실제 IME 처럼 이벤트마다 렌더가 끼도록 evaluate 를 나눠 보낸다.
    await actor.evaluate((el: HTMLInputElement) => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    await actor.evaluate((el: HTMLInputElement) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(el, '관');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(actor).toHaveValue('관');
    // 디바운스·렌더가 지나도록 잠시 기다린 뒤에도 조합 중에는 주소에 actor 가 없어야 한다(즉시 확인만으로는 의미가 없다).
    await page.waitForTimeout(500);
    expect(page.url()).not.toContain('actor=');
    await actor.evaluate((el: HTMLInputElement) => {
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '관' }));
    });
    await expect(page).toHaveURL(/actor=%EA%B4%80/);
  });

  test('주소로 들어온 역전 기간은 빈 기간으로 읽는다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs?from=2026-12-05&to=2026-12-01');
    const first = await capture.waitForRequest();
    expect(first.searchParams.get('from')).toBeNull();
    expect(first.searchParams.get('to')).toBeNull();
    await expect(page.getByLabel('시작일')).toHaveValue('');
    await expect(page.getByLabel('종료일')).toHaveValue('');
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('날짜 칸에서 역전시키면 경고만 보이고 주소에는 역전 범위를 쓰지 않는다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs');
    await capture.waitForRequest();
    await page.getByLabel('시작일').fill('2026-12-05');
    await expect(page).toHaveURL(/from=2026-12-05/);
    await page.getByLabel('종료일').fill('2026-12-01');

    await expect(page.getByRole('alert').filter({ hasText: '시작일이 종료일보다 늦습니다' })).toBeVisible();
    expect(page.url()).not.toContain('to=2026-12-01');

    // 역전을 풀면 그때 주소에 쓴다.
    await page.getByLabel('종료일').fill('2026-12-09');
    await expect(page).toHaveURL(/to=2026-12-09/);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('형식이 틀린 날짜는 빈 값으로 읽는다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, MANY());
    await page.goto('/audit-logs?from=abc');
    await expect(page.getByLabel('시작일')).toHaveValue('');
  });

  test('필터 초기화 뒤 주소가 비워지고 초점이 행위자 칸으로 간다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, createAuditPage([]));
    await page.goto('/audit-logs?actor=zzz&target=x&action=LOGIN&from=2026-12-01&to=2026-12-05&page=2');
    await page.getByRole('button', { name: '필터 초기화' }).click();
    await expect(page).toHaveURL(/\/audit-logs$/);
    await expect(page.getByLabel('행위자')).toBeFocused();
  });

  test('다른 화면 갔다 뒤로가기면 필터가 남는다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, MANY());
    await page.goto('/audit-logs');
    await page.getByLabel('행위자').fill('ops');
    await expect(page).toHaveURL(/actor=ops/);

    await page.getByRole('link', { name: '계정', exact: true }).click();
    await expect(page).toHaveURL(/\/accounts/);
    await page.goBack();
    await expect(page.getByLabel('행위자')).toHaveValue('ops');
  });

  test('화면 안에서 주소가 바뀌면 필터와 조회가 따라온다 (상단 「감사 로그」 링크)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs?actor=ops&target=t1&action=LOGIN&from=2026-12-01&to=2026-12-05');
    await expect(page.getByLabel('행위자')).toHaveValue('ops');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actor')).toBe('ops');

    await page.getByRole('link', { name: '감사 로그', exact: true }).click();
    await expect(page).toHaveURL(/\/audit-logs$/);
    await expect(page.getByLabel('행위자')).toHaveValue('');
    await expect(page.getByLabel('대상')).toHaveValue('');
    await expect(page.getByLabel('시작일')).toHaveValue('');
    await expect(page.getByLabel('종료일')).toHaveValue('');
    await expect(page.getByRole('combobox', { name: '액션' })).toHaveText('전체');
    await expect.poll(() => {
      const p = capture.requests.at(-1)?.searchParams;
      return p && [p.get('actor'), p.get('target'), p.get('actionType'), p.get('from'), p.get('to')].join('|');
    }).toBe('||||');
  });

  test('필터를 바꾸면 page 가 주소에서 사라지고 옛 필터로 page 0 을 요청하지 않는다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs?actor=a&page=2');
    await expect(page.getByText('총 50건')).toBeVisible();

    await page.getByLabel('행위자').fill('b');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actor')).toBe('b');
    await expect(page).toHaveURL(/actor=b/);
    await expect(page).not.toHaveURL(/page=/);
    expect(capture.requests.some((r) => r.searchParams.get('actor') === 'a' && r.searchParams.get('page') === '0')).toBe(false);
    expect(capture.requests.some((r) => r.searchParams.get('actor') === 'b' && r.searchParams.get('page') === '2')).toBe(false);
  });

  test('다음 페이지로 가면 주소에 page=1 이 담기고, 잘못된 page 는 0 으로 읽는다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs');
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expect(page).toHaveURL(/page=1/);

    await page.goto('/audit-logs?page=x&action=NOPE');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('page')).toBe('0');
    expect(capture.requests.at(-1)?.searchParams.get('actionType')).toBeNull();
  });

  test('시작일·종료일을 연달아 바꿔도 둘 다 조회에 실린다 (WD-1352)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs');
    await page.getByLabel('시작일').fill('2026-12-01');
    await page.getByLabel('종료일').fill('2026-12-05');
    await expect.poll(() => {
      const p = capture.requests.at(-1)?.searchParams;
      return p && `${p.get('from')}|${p.get('to')}`;
    }).toBe('2026-11-30T15:00:00.000Z|2026-12-05T15:00:00.000Z');
    await expect(page).toHaveURL(/from=2026-12-01/);
    await expect(page).toHaveURL(/to=2026-12-05/);
  });

  test('주소의 긴 행위자·대상은 1000자로 잘라 조회한다 (WD-1352)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto(`/audit-logs?actor=${'a'.repeat(1500)}&target=${'b'.repeat(1200)}`);
    await expect(page.getByLabel('행위자')).toHaveValue('a'.repeat(1000));
    const req = await capture.waitForRequest();
    expect(req.searchParams.get('actor')).toBe('a'.repeat(1000));
    expect(req.searchParams.get('target')).toBe('b'.repeat(1000));
  });

  test('주소의 page 가 마지막 쪽을 넘으면 마지막 쪽으로 고치고 빈 상태 문구를 보이지 않는다 (WD-1352)', async ({ authenticatedPage: page }) => {
    const requested: string[] = [];
    await page.route(
      (url) => url.pathname === PATH,
      (route) => {
        const p = new URL(route.request().url()).searchParams.get('page') ?? '0';
        requested.push(p);
        const body = Number(p) >= 3 ? createAuditPage([], { totalPages: 3, totalElements: 50 }) : MANY();
        return route.fulfill({ json: body });
      },
    );
    await page.goto('/audit-logs?page=5');

    await expect(page).toHaveURL(/page=2/);
    await expect.poll(() => requested.includes('2')).toBe(true);
    await expect(page.getByText('감사 로그가 없습니다.')).toHaveCount(0);
  });

  test('주소가 밖에서 행위자와 page 를 함께 바꾸면(뒤로가기·링크) page 를 지우지 않는다 (WD-1352)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs?actor=a');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actor')).toBe('a');

    await page.evaluate(() => {
      window.history.pushState({}, '', '/audit-logs?actor=b&page=2');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.getByLabel('행위자')).toHaveValue('b');
    await expect
      .poll(() => capture.requests.some((r) => r.searchParams.get('actor') === 'b' && r.searchParams.get('page') === '2'))
      .toBe(true);
    await page.waitForTimeout(600);
    await expect(page).toHaveURL(/actor=b&page=2/);
  });

  test('행위자를 바꾸면 page 가 0 으로 돌아가고 옛 행위자로 page 0 을 요청하지 않는다 (WD-1352)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs?actor=a&page=2');
    await expect.poll(() => capture.requests.some((r) => r.searchParams.get('page') === '2')).toBe(true);
    await page.getByLabel('행위자').fill('b');

    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actor')).toBe('b');
    await expect(page).not.toHaveURL(/page=/);
    expect(capture.requests.some((r) => r.searchParams.get('actor') === 'a' && r.searchParams.get('page') === '0')).toBe(false);
    expect(capture.requests.some((r) => r.searchParams.get('actor') === 'b' && r.searchParams.get('page') === '2')).toBe(false);
  });

  test('필터 초기화(검색어만 걸린 경우)는 옛 검색어로 page 0 을 요청하지 않는다 (WD-1352)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([]), { capture: true });
    await page.goto('/audit-logs?actor=zzz&page=1');
    await expect.poll(() => capture.requests.some((r) => r.searchParams.get('actor') === 'zzz')).toBe(true);
    await page.getByRole('button', { name: '필터 초기화' }).click();

    await expect(page).toHaveURL(/\/audit-logs$/);
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actor')).toBeNull();
    expect(capture.requests.some((r) => r.searchParams.get('actor') === 'zzz' && r.searchParams.get('page') === '0')).toBe(false);
  });

  test('시작일 뒤 곧바로 더 이른 종료일을 고르면 역전 경고가 남는다 (WD-1352)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, MANY());
    await page.goto('/audit-logs');
    await page.getByLabel('시작일').fill('2026-12-05');
    await page.getByLabel('종료일').fill('2026-12-01');

    await expect(page.getByRole('alert')).toContainText('시작일이 종료일보다 늦습니다');
    await page.waitForTimeout(500);
    await expect(page.getByRole('alert')).toContainText('시작일이 종료일보다 늦습니다');
  });

  test('행위자를 빠르게 이어 쳐도 입력이 되돌려지지 않는다 (WD-1352)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, MANY());
    await page.goto('/audit-logs');
    const actor = page.getByLabel('행위자');
    await actor.pressSequentially('abcdefghij', { delay: 5 });
    await expect(actor).toHaveValue('abcdefghij');
    await page.waitForTimeout(500);
    await expect(actor).toHaveValue('abcdefghij');
    await expect(page).toHaveURL(/actor=abcdefghij/);
  });

  test('시작일을 바꾼 직후 곧바로 이른 종료일을 같은 틱에 고르면 역전 경고가 남는다 (WD-1352 후속)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, MANY());
    await page.goto('/audit-logs');
    await expect(page.getByLabel('종료일')).toBeVisible();
    // 두 변경을 한 틱에 넣어 주소 반영 transition 이 끝나기 전에 종료일을 고르게 한다.
    await page.evaluate(() => {
      const set = (label: string, value: string) => {
        const labelEl = Array.from(document.querySelectorAll('label')).find((l) => l.textContent === label)!;
        const input = document.getElementById(labelEl.htmlFor) as HTMLInputElement;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set('시작일', '2026-12-05');
      set('종료일', '2026-12-01');
    });

    await expect(page.getByRole('alert')).toContainText('시작일이 종료일보다 늦습니다');
    await page.waitForTimeout(500);
    await expect(page.getByRole('alert')).toContainText('시작일이 종료일보다 늦습니다');
    await expect(page.getByLabel('종료일')).toHaveValue('2026-12-01');
  });

  test('입력을 되돌린 뒤 뒤로가기로 같은 행위자가 와도 page 를 지우지 않는다 (WD-1352 후속)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs?actor=a');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actor')).toBe('a');

    const actor = page.getByLabel('행위자');
    await actor.pressSequentially('b');
    await actor.press('Backspace');
    await page.waitForTimeout(600);

    await page.evaluate(() => {
      window.history.pushState({}, '', '/audit-logs?actor=b');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(actor).toHaveValue('b');
    await page.waitForTimeout(600);
    await page.evaluate(() => {
      window.history.pushState({}, '', '/audit-logs?actor=a&page=2');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(actor).toHaveValue('a');
    await page.waitForTimeout(600);
    await expect(page).toHaveURL(/actor=a&page=2/);
  });

  test('주소가 밖에서 행위자와 page 를 바꾸면 옛 행위자와 새 page 의 요청이 나가지 않는다 (WD-1352 후속)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, MANY(), { capture: true });
    await page.goto('/audit-logs?actor=a&target=x');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actor')).toBe('a');

    await page.evaluate(() => {
      window.history.pushState({}, '', '/audit-logs?actor=b&target=y&page=2');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect
      .poll(() =>
        capture.requests.some(
          (r) => r.searchParams.get('actor') === 'b' && r.searchParams.get('target') === 'y' && r.searchParams.get('page') === '2',
        ),
      )
      .toBe(true);
    await page.waitForTimeout(600);
    expect(capture.requests.some((r) => r.searchParams.get('page') === '2' && r.searchParams.get('actor') === 'a')).toBe(false);
    expect(capture.requests.some((r) => r.searchParams.get('page') === '2' && r.searchParams.get('target') === 'x')).toBe(false);
  });

  test('범위 밖 page 를 고친 직후 고친 쪽 응답이 오기 전에도 빈 상태 문구를 보이지 않는다 (WD-1352 후속)', async ({ authenticatedPage: page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requested: string[] = [];
    await page.route(
      (url) => url.pathname === PATH,
      async (route) => {
        const p = new URL(route.request().url()).searchParams.get('page') ?? '0';
        requested.push(p);
        if (p === '2') await gate;
        const body = Number(p) >= 3 ? createAuditPage([], { totalPages: 3, totalElements: 50 }) : MANY();
        return route.fulfill({ json: body });
      },
    );
    await page.goto('/audit-logs?page=5');

    await expect.poll(() => requested.includes('2')).toBe(true);
    await page.waitForTimeout(300);
    await expect(page.getByText('감사 로그가 없습니다.')).toHaveCount(0);
    release();
    await expect(page.getByRole('cell', { name: createAuditLog().username }).first()).toBeVisible();
  });
});

// WD-1559: 액션 필터는 비모달 FilterSelect(Radix Popover) — 열 때 문서 전체 잠금(body pointer-events:none, main aria-hidden)이 걸리지 않아야 저사양에서 열기가 가볍다.
test.describe('감사 로그 — 비모달 액션 필터 (WD-1559)', () => {
  test('필터를 열어도 문서 전체 잠금(body pointer-events·aria-hidden)이 걸리지 않는다 (WD-1559)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, createAuditPage([createAuditLog()]));
    await page.goto('/audit-logs');

    await page.getByRole('combobox', { name: '액션' }).click();
    await expect(page.getByRole('listbox', { name: '액션' })).toBeVisible();
    expect(await page.evaluate(() => document.body.style.pointerEvents)).not.toBe('none');
    await expect(page.locator('main')).not.toHaveAttribute('aria-hidden', /.+/);
  });

  test('키보드: ↓ 로 열고 ↓ 로 옮겨 Enter 로 고르면 액션 쿼리가 바뀌고, Esc 로 닫으면 초점이 트리거로 돌아온다 (WD-1559)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([createAuditLog()]), { capture: true });
    await page.goto('/audit-logs');
    await capture.waitForRequest();

    const trigger = page.getByRole('combobox', { name: '액션' });
    await trigger.focus();
    await page.keyboard.press('ArrowDown');
    const listbox = page.getByRole('listbox', { name: '액션' });
    await expect(listbox).toBeVisible();
    // 열릴 때 고른 항목(전체)에 초점이 있고, ↓ 로 다음 항목으로 옮긴다
    await expect(listbox.getByRole('option').first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(listbox.getByRole('option').nth(1)).toBeFocused();
    const label = (await listbox.getByRole('option').nth(1).textContent())?.trim() ?? '';
    // 두 번째 옵션은 첫 액션(계정 생성 = ACCOUNT_CREATE)이다 — 조회가 정확히 그 값으로 나가는지 본다.
    expect(label).toBe('계정 생성');
    await page.keyboard.press('Enter');
    await expect(listbox).toHaveCount(0);
    await expect(trigger).toHaveText(label);
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actionType')).toBe('ACCOUNT_CREATE');
    await expect(trigger).toBeFocused();

    // Esc 는 고르지 않고 닫으며 초점이 트리거에 남는다
    await page.keyboard.press('ArrowDown');
    await expect(listbox).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(listbox).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('이미 고른 값을 다시 고르면 조회·주소가 바뀌지 않는다 (WD-1559)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', PATH, createAuditPage([createAuditLog()], { totalPages: 3, totalElements: 50 }), { capture: true });
    await page.goto('/audit-logs');
    await capture.waitForRequest();

    await page.getByRole('combobox', { name: '액션' }).click();
    await page.getByRole('option', { name: '테넌트 정지' }).click();
    await expect(page).toHaveURL(/action=TENANT_SUSPEND/);
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('actionType')).toBe('TENANT_SUSPEND');

    // 2쪽으로 간 뒤 같은 값을 다시 고르면 쪽이 1쪽으로 돌아가지 않는다(알리면 page=0 으로 되돌아간다)
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expect(page).toHaveURL(/page=1/);
    // 2쪽 조회가 나간 뒤 기준을 잡는다(주소만 먼저 바뀌고 요청은 조금 뒤에 나간다)
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('page')).toBe('1');
    const before = capture.requests.length;
    await page.getByRole('combobox', { name: '액션' }).click();
    await page.getByRole('option', { name: '테넌트 정지' }).click();
    await expect(page.getByRole('listbox', { name: '액션' })).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(capture.requests.length).toBe(before);
    await expect(page).toHaveURL(/page=1/);
  });

  test('필터를 연 채 Tab 을 누르면 목록이 닫히고 초점이 트리거에 남는다 (WD-1559)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', PATH, createAuditPage([createAuditLog()]));
    await page.goto('/audit-logs');

    const trigger = page.getByRole('combobox', { name: '액션' });
    await trigger.click();
    await expect(page.getByRole('listbox', { name: '액션' })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('listbox', { name: '액션' })).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});
