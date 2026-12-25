import type { Page } from '@playwright/test';

import { createAuditLog } from '../../factories/admin.factory';
import { createUser } from '../../factories/auth.factory';
import { setupAdminAuth, setupAuditLogMocks } from '../../fixtures/admin.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { simulateOverlongCompositionEnd } from '../../fixtures/base.fixture';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';
import { enterWithListError } from '../../fixtures/list-retry';
import { expectWrapped } from '../../fixtures/long-name-layout';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

/**
 * WD-1110·WD-1120 용: 설명 10,000 자 + metadata 가 있는 감사 로그 한 건을 모킹하고 상세 대화상자를 연 뒤 그 locator 를 돌려준다.
 * metadata 가 있어야 첫 탭 대상이 설명 아래 폴드의 <pre> 가 되는 시나리오가 재현된다.
 */
async function openLongAuditDialog(page: Page) {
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
  await page.getByRole('row').nth(1).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * 감사 로그 페이지 E2E 테스트 (WD-1434 — happy-dom 으로 잴 수 있는 시험은 vitest 로 옮겼다)
 * - 목록 렌더링·필터·검색·날짜 범위·행 상세·한글 라벨·주소 상태·조회 실패 안내·페이지네이션의 요청 쿼리와 화면 반영은
 *   src/pages/admin/AuditLogListPage.test.tsx (MSW 화면 테스트) 가 맡는다.
 * - 여기에는 브라우저에서만 재는 것만 남긴다 — 라우트→페이지→API→화면 대표 흐름(@wiring), 대화상자 뷰포트·스크롤(@layout),
 *   키보드·포커스·IME(@input), 오프라인 전환(@platform).
 * - 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 users/me를 오버라이드한다.
 */
test.describe('감사 로그 페이지', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 오버라이드
    await setupAdminAuth(page);
  });

  test('감사 로그 목록이 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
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

  /**
   * WD-1544: 1440px · AI 패널 열림(필터 행 컨테이너 1,152px)에서 필터 5개·기간 2칸이 한 줄에 몰려
   * 검색 칸(`flex-1 max-w-sm`, basis 0)이 127px 로 줄고 placeholder 「설명으로 검색...」 이 잘렸다.
   * 좁은 폭(1280px)에선 필터가 줄바꿈되며 오히려 넓어지는 어긋난 반응형 동작이다.
   * 폭·겹침은 happy-dom 에서 못 재므로 E2E(@layout) 로 직접 잰다.
   */
  test('1440px·AI 패널 열림에서 검색 칸이 240px 아래로 줄지 않아 placeholder 가 잘리지 않는다 (WD-1544)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupAuditLogMocks(page, 5);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('columnheader', { name: '시간' })).toBeVisible();

    // 이슈 조건 재현: AI 패널을 열어 본문 폭을 좁힌다.
    // 패널은 폭 전환 애니메이션으로 열리므로 본문이 300px 이상 좁아질 때까지 기다린다 —
    // 도중에 재면 필터 행이 아직 줄지 않아 결함을 못 잡는다(수정 전 1차 작성에서 겪은 빈틈).
    const main = page.locator('main');
    const mainBefore = (await main.boundingBox())!.width;
    await page.getByText('AI 어시스턴트').first().click();
    await expect(page.getByTestId('ai-side-panel')).toBeVisible();
    await expect.poll(async () => (await main.boundingBox())!.width).toBeLessThan(mainBefore - 300);

    const input = page.getByPlaceholder('설명으로 검색...');
    // min-w-60(240px) — 수정 전 62~127px. placeholder 필요 폭 93px + padding-left 36px + padding-right 12px = 141px 이므로
    // 240px 를 지키면 잘림 여유가 있고, 모자라면 필터가 다음 줄로 내려가 검색 칸을 되찾는다.
    expect((await input.boundingBox())!.width).toBeGreaterThanOrEqual(240);

    // 좁은 폭(1280px)에서도 검색 칸은 240px 이상 — 폭이 좁아질수록 검색 칸이 더 가늘어지는 역전이 없어야 한다.
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect.poll(async () => (await input.boundingBox())!.width).toBeGreaterThanOrEqual(240);
  });

  /**
   * WD-1110: 설명이 길어도 대화상자가 뷰포트 안에 머물러 안쪽에서 스크롤된다.
   * - 설명 10,000 자 → 대화상자 높이 6,372px 로 뷰포트(900px)를 벗어나 제목·닫기 X 가 화면 밖으로 밀렸다.
   * - 공용 DialogContent 의 max-h + overflow-y-auto 가 실제 브라우저에서 렌더·스크롤까지 되는지 고정한다
   *   (단위 테스트는 클래스 문자열만 본다 — 여기서는 좌표·스크롤·초점을 직접 잰다).
   */
  test('긴 설명에서도 대화상자가 뷰포트 안에서 스크롤된다 (WD-1110, WD-1120)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 이슈 실측과 같은 900px 높이 뷰포트에서 재한다 — 기본 뷰포트(720px)로는 오차가 생긴다.
    await page.setViewportSize({ width: 1440, height: 900 });

    // 설명 10,000 자(공백 없음 · break-words 로 줄바꿈) — 수정 전 대화상자 높이가 6,372px 까지 늘어난 값.
    // metadata 도 조금 넣는다 — 없으면 탭 대상이 닫기 X 하나뿐이라, 이슈가 겪은
    // 「설명 아래 폴드의 metadata <pre> 에서 초점이 시작한다」 시나리오가 재현되지 않는다(수정 전 테스트의 빈틈).
    // 값은 항목 두 개로 작게 둔다 — 아래 3) 의 설명 끝 단언이 <p> 다음에 오는 내용이 짧음을 전제로 하기 때문.
    const dialog = await openLongAuditDialog(page);

    // 0) 열자마자 맨 위( scrollTop = 0 )여야 한다 — 열 때 맨 위에서 시작해야 제목·닫기 버튼이 보인다.
    //    첫 탭 대상인 폴드 아래 metadata <pre> 에 초점이 가도(위 mock) 컨테이너가 같이 스크롤되지 않아야 한다는 뜻이고,
    //    아래 1) 박스 좌표 단언으로는 이 스크롤 여부를 알 수 없다(박스는 스크롤과 무관한 컨테이너 기하라 항상 통과한다).
    await expect.poll(() => dialog.evaluate((el) => el.scrollTop)).toBe(0);
    // 0-2) WD-1120: 열자마자(보정 다음 프레임 이후) 초점이 대화상자 안이고 박스가 화면(0~900)과 겹치며 스크롤은 0 이다.
    //      (수정 전: 초점이 폴드 아래 metadata <pre> 에 있었다.)
    await expect.poll(() => dialog.evaluate((el) => document.activeElement === el)).toBe(true);
    await expect.poll(() => dialog.evaluate(() => {
      const r = (document.activeElement as HTMLElement).getBoundingClientRect();
      return r.bottom > 0 && r.top < 900;
    })).toBe(true);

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
    // WD-1120: grid → flex-col 로 바뀌어도 긴 내용이 대화상자를 가로로 넓히지 않는다(폭 방어 WD-632·648 유지).
    const widths = await dialog.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(widths.scrollWidth).toBeLessThanOrEqual(widths.clientWidth);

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

    // 4) WD-1120: 스크롤 중에도 제목·닫기 X 가 화면에 고정된다 — 바닥(설명 끝)까지 내려간 3) 직후에도
    //    닫기 버튼과 제목이 뷰포트(0~900) 안에 있고, 제목은 대화상자 박스 위쪽 안(y >= dialog.y)에 붙어 있다.
    //    (WD-1110 에선 바닥에서 X 가 화면 밖으로 밀렸다 — sticky 앵커·헤더 고정으로 해소.)
    const stuckClose = await dialog.getByRole('button', { name: '닫기' }).boundingBox();
    const stuckTitle = await dialog.getByRole('heading').boundingBox();
    const dialogBoxNow = await dialog.boundingBox();
    expect(stuckClose, '바닥에서 닫기 버튼이 그려지지 않았다').not.toBeNull();
    expect(stuckTitle, '바닥에서 제목이 그려지지 않았다').not.toBeNull();
    expect(stuckClose!.y).toBeGreaterThanOrEqual(0);
    expect(stuckClose!.y + stuckClose!.height).toBeLessThanOrEqual(900);
    expect(stuckTitle!.y).toBeGreaterThanOrEqual(0);
    expect(stuckTitle!.y + stuckTitle!.height).toBeLessThanOrEqual(900);
    expect(stuckTitle!.y).toBeGreaterThanOrEqual(dialogBoxNow!.y);
    // 짧은 헤더 + 긴 본문: 헤더가 flex-shrink 로 찌그러지지 않고 제목을 담을 높이를 유지한다(overflow 가진 헤더의 자동 최소 높이 0 회귀 방지).
    const headerBox = await dialog.locator('[data-slot="dialog-header"]').first().boundingBox();
    expect(headerBox, '헤더가 그려지지 않았다').not.toBeNull();
    expect(headerBox!.height).toBeGreaterThanOrEqual(stuckTitle!.height);
    // 되돌아오기 — scrollTop=0 으로 올려도 다시 보인다.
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
    await page.keyboard.press('Tab');
    const focusInfo = await dialog.evaluate((dialogEl) => {
      const active = document.activeElement;
      const inside = !!active && active !== document.body && dialogEl.contains(active);
      const rect = active && active !== document.body ? active.getBoundingClientRect() : null;
      return {
        inside,
        isDialog: active === dialogEl,
        top: rect?.top ?? null,
        bottom: rect?.bottom ?? null,
      };
    });
    // 5-1) page.getByRole('dialog') 요소의 후손이어야 한다 — 뒤에 깔린 배경 요소(테이블 행 등)에 초점이 나가도
    //      「화면 안에 있다」는 단언만으로는 통과해 버려서 초점 이탈 회귀를 놓친다.
    expect(focusInfo.inside, '초점이 대화상자 밖으로 나갔다').toBe(true);
    // 5-1-2) 대화상자 자체에서 출발했으니 Tab 은 안쪽 요소(첫 탭 대상, 폴드 아래여도 브라우저가 화면 안으로 스크롤)로 가야 한다.
    expect(focusInfo.isDialog, 'Tab 후에도 초점이 대화상자 자체에 머물렀다').toBe(false);
    expect(focusInfo.top, '초점 요소가 그려지지 않았다').not.toBeNull();
    // 5-2) 초점 요소의 좌표가 뷰포트(0~900) 안에 있어야 한다.
    expect(focusInfo.top!).toBeGreaterThanOrEqual(0);
    expect(focusInfo.bottom!).toBeLessThanOrEqual(900);
  });

  /**
   * WD-1120 코드 리뷰: 고정 헤더가 초점 요소를 가리지 않고, 대화상자 자체에서 Shift+Tab 이 순환한다.
   */
  test('스크롤한 뒤 Shift+Tab 초점이 고정 헤더에 가려지지 않고, 대화상자 자체의 Shift+Tab 은 닫기 버튼으로 간다 (WD-1120)', { tag: ['@layout', '@input'] }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openLongAuditDialog(page);
    // 열 때 보정(다음 프레임)으로 초점이 대화상자 자체에 올 때까지 기다린다.
    await expect.poll(() => dialog.evaluate((el) => document.activeElement === el)).toBe(true);

    // (b) 초점이 대화상자 자체일 때 Shift+Tab → 닫기 버튼.
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button', { name: '닫기' })).toBeFocused();

    // (a) 이 화면엔 설명 위쪽 탭 대상이 없어, 헤더 바로 아래(설명 앞)에 버튼 하나를 끼워 위쪽 탭 대상을 만든다.
    await dialog.evaluate((el) => {
      const header = el.querySelector('[data-slot="dialog-header"]')!;
      const b = document.createElement('button');
      b.id = 'wd1120-above';
      b.textContent = '위쪽 대상';
      header.after(b);
      el.scrollTop = el.scrollHeight;
    });
    // 바닥에서 닫기 → (Shift+Tab) metadata → (Shift+Tab) 끼운 버튼 — 브라우저가 이 버튼을 스크롤포트 맨 위에 맞춘다.
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#wd1120-above')).toBeFocused();
    await expect.poll(() => dialog.evaluate((el) => {
      const h = el.querySelector('[data-slot="dialog-header"]')!.getBoundingClientRect();
      const t = document.getElementById('wd1120-above')!.getBoundingClientRect();
      return t.top >= h.bottom;
    })).toBe(true);
  });

  /**
   * WD-1120 리뷰 후속 1: 고정 헤더 보정은 안쪽 스크롤 영역에 잘린(안쪽에서 안 보이는) 요소에는 하지 않는다.
   * 안쪽 스크롤 영역에 잘려 헤더 위 자리에 있는 요소에 초점이 가도 바깥 대화상자 스크롤은 그대로여야 한다(전에는 겹침만큼 위로 튀었다).
   * 안쪽 영역 안에서 보이는 요소가 헤더 밑에 깔린 경우는 여전히 보정한다(코드 리뷰 — 건너뛰기를 넓게 걸면 WCAG 2.4.11 회귀).
   */
  test('안쪽 스크롤 영역에 잘린 요소에 초점이 가도 바깥 대화상자가 튀지 않고, 안쪽에서 보이는 요소는 헤더 아래로 보정한다 (WD-1120)', { tag: ['@layout', '@input'] }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openLongAuditDialog(page);
    // 헤더 바로 아래에 높이 120px 짜리 안쪽 스크롤 영역을 끼우고, 맨 위에 버튼, 아래에 긴 여백을 둔다.
    // 바깥은 안쪽 영역 윗변이 헤더 아랫변에 오도록, 안쪽은 400px 내려 버튼이 안쪽 영역 위로 잘려 헤더 위 자리에 있게 한다.
    const before = await dialog.evaluate((el) => {
      const header = el.querySelector('[data-slot="dialog-header"]')!;
      const inner = document.createElement('div');
      inner.id = 'wd1120-inner';
      inner.style.cssText = 'height:120px;overflow-y:auto;flex-shrink:0';
      const b = document.createElement('button');
      b.id = 'wd1120-inner-btn';
      b.textContent = '안쪽 대상';
      const spacer = document.createElement('div');
      spacer.style.height = '1000px';
      inner.append(b, spacer);
      // 설명 앞이 아니라 설명 뒤에 둬 바깥을 아래로 스크롤한 상태에서 시험한다(헤더가 sticky 로 붙어 있어야 겹침이 생긴다).
      // 안쪽 영역 뒤에 바깥 여백을 둔다 — 대화상자 끝에 끼우면 바깥 스크롤이 끝에 막혀 안쪽 윗변을 헤더 아랫변까지 올릴 수 없다.
      const outerSpacer = document.createElement('div');
      outerSpacer.style.cssText = 'height:1000px;flex-shrink:0';
      el.lastElementChild!.before(inner, outerSpacer);
      const headerBottom = header.getBoundingClientRect().bottom;
      el.scrollTop += inner.getBoundingClientRect().top - headerBottom;
      inner.scrollTop = 400;
      return { outer: el.scrollTop, btnTop: b.getBoundingClientRect().top, headerBottom: header.getBoundingClientRect().bottom };
    });
    // 전제: 바깥이 실제로 스크롤됐고 버튼이 헤더 아랫변 위(겹침 자리)에 있다 — 고치기 전 코드는 여기서 바깥을 겹침만큼 올렸다.
    expect(before.outer).toBeGreaterThan(0);
    expect(before.btnTop).toBeLessThan(before.headerBottom);
    // 브라우저 초점 스크롤 없이 초점만 준다 — 보정 핸들러(focus 캡처 + 다음 프레임)만 남는 조건.
    await page.locator('#wd1120-inner-btn').evaluate((b) => (b as HTMLElement).focus({ preventScroll: true }));
    await expect(page.locator('#wd1120-inner-btn')).toBeFocused();
    // 보정이 도는 다음 프레임 뒤까지 기다린 뒤 바깥 스크롤이 그대로인지 본다.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await dialog.evaluate((el) => el.scrollTop)).toBe(before.outer);

    // 반대로 안쪽 영역 안에서 보이는 요소(안쪽 스크롤 0)가 헤더 밑에 깔리면 여전히 보정해 헤더 아래로 내려 보인다.
    await page.locator('#wd1120-inner-btn').evaluate((b) => (b as HTMLElement).blur());
    const under = await dialog.evaluate((el) => {
      const header = el.querySelector('[data-slot="dialog-header"]')!.getBoundingClientRect();
      const inner = document.getElementById('wd1120-inner')!;
      inner.scrollTop = 0;
      // 안쪽 영역 윗변을 헤더 높이 절반만큼 헤더 밑으로 넣는다 — 버튼이 안쪽에서는 보이지만 헤더에 가린다.
      el.scrollTop += inner.getBoundingClientRect().top - (header.bottom - header.height / 2);
      const b = document.getElementById('wd1120-inner-btn')!.getBoundingClientRect();
      return { btnTop: b.top, headerBottom: header.bottom };
    });
    expect(under.btnTop).toBeLessThan(under.headerBottom);
    await page.locator('#wd1120-inner-btn').evaluate((b) => (b as HTMLElement).focus({ preventScroll: true }));
    await expect.poll(() => dialog.evaluate((el) => {
      const h = el.querySelector('[data-slot="dialog-header"]')!.getBoundingClientRect();
      return document.getElementById('wd1120-inner-btn')!.getBoundingClientRect().top >= h.bottom;
    })).toBe(true);
  });

  /**
   * WD-1120 리뷰 후속 2: 열 때 보정으로 대화상자 자체에 초점이 가면, 키보드로 연 경우 초점 링이 보인다.
   * 마우스로 연 경우는 닫기 X(WD-901)와 같이 링을 그리지 않는다(:focus-visible 아님).
   */
  test('키보드로 열어 대화상자 자체에 초점이 가면 초점 링이 보이고, 마우스로 열면 그리지 않는다 (WD-1120)', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // 링은 Tailwind v4 의 --tw-ring-shadow 로 그려진다 — focus-visible 이 아니면 초기값(0 0 #0000)이다.
    // 고대비(forced-colors)용 투명 outline 은 계산된 outline-style·width 로 본다 — outline-none 과 함께 쓰면 style 이 none 으로 남아
    // 고대비에서 초점이 안 보인다(WD-1120 리뷰 지적 1).
    const ringOf = (el: Element) => ({
      self: document.activeElement === el,
      visible: el.matches(':focus-visible'),
      ring: getComputedStyle(el).getPropertyValue('--tw-ring-shadow'),
      outlineStyle: getComputedStyle(el).outlineStyle,
      outlineWidth: getComputedStyle(el).outlineWidth,
    });

    // 마우스로 연 경우를 먼저 본다 — Chromium 은 스크립트 초점의 :focus-visible 을 직전 초점 이동 방식으로 정한다.
    // 키보드(Escape)로 닫은 직후이거나, 초점을 받지 못하는 행(tr)을 눌러 열면(마우스 초점 이동이 기록되지 않는다) Radix 첫 초점부터
    // :focus-visible 이 되어 이 코드와 무관하게 링이 보인다(브라우저 휴리스틱). 그래서 초점을 받는 「상세 보기」 버튼을 마우스로 눌러 연다.
    await openLongAuditDialog(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await page.getByRole('row').nth(1).getByRole('button', { name: /상세 보기$/ }).click();
    const mouseDialog = page.getByRole('dialog');
    await expect(mouseDialog).toBeVisible();
    await expect.poll(() => mouseDialog.evaluate((el) => document.activeElement === el)).toBe(true);
    const mouse = await mouseDialog.evaluate(ringOf);
    expect(mouse.visible).toBe(false);
    expect(mouse.ring).not.toMatch(/2px/);
    expect(mouse.outlineStyle).toBe('none');

    // 마우스로 닫고 키보드로 다시 연다.
    await page.mouse.click(5, 5);
    await expect(mouseDialog).toBeHidden();

    await page.getByRole('row').nth(1).getByRole('button', { name: /상세 보기$/ }).focus();
    await page.keyboard.press('Enter');
    const kbDialog = page.getByRole('dialog');
    await expect(kbDialog).toBeVisible();
    await expect.poll(() => kbDialog.evaluate((el) => document.activeElement === el)).toBe(true);
    const kb = await kbDialog.evaluate(ringOf);
    expect(kb.visible, '키보드로 열었는데 대화상자 자체 초점이 :focus-visible 이 아니다').toBe(true);
    expect(kb.ring).toMatch(/2px/);
    expect(kb.outlineStyle, '고대비 모드용 outline 이 그려지지 않는다(outline-style)').toBe('solid');
    // DialogContent 의 duration-200 이 outline-width 도 전환한다(medium 3px → 2px) — 전환이 끝날 때까지 기다린다.
    await expect.poll(() => kbDialog.evaluate((el) => getComputedStyle(el).outlineWidth)).toBe('2px');
  });

  /**
   * WD-416: 높이가 잘려 스크롤되는 Metadata 상자는 키보드로도 닿는다.
   * - Tab 으로 상자(이름 「변경 내용(Metadata)」)에 포커스가 가고, ↓·PageDown 으로 잘린 아래쪽이 보인다.
   * - 창의 aria-describedby 는 존재하지 않는 id 를 가리키지 않는다(설명이 없으면 속성 자체가 없다).
   */
  test('상세 창의 Metadata 상자가 Tab 으로 포커스를 받아 키보드로 스크롤된다 (WD-416)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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
   * WD-1413: 사용자 필터가 검색어를 서버(GET /users?search=)로 보내 첫 100명 밖 사용자도 고를 수 있다.
   * 로딩·빈 결과·실패·닫으면 초기화·라벨 유지 같은 상태·문구 확인은 vitest(AuditLogListPage.userSearch.test.tsx)로 옮겼고,
   * 여기에는 브라우저 배선(서버 검색 → 고르기 → userId 쿼리) 1건만 남긴다 — 화면당 @wiring 1건(목록 렌더)은 위에 있어 이 시험은 @flow 로 단다.
   * 모킹은 search 쿼리에 따라 다른 응답을 준다 — 기본(검색어 없음)은 첫 100명, 검색은 101번째 이후 사용자 1명.
   */
  test.describe('사용자 필터 서버 검색 (WD-1413)', () => {
    test('첫 100명 밖 사용자를 검색해 고르면 userId 로 다시 조회한다', { tag: ['@flow'] }, async ({ authenticatedPage: page }) => {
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
});

/**
 * 조회 실패 안내 후 다시 시도·필터 초기화의 초점·재연결 동작 (WD-930·WD-1349)
 * - 오류 문구·403/400 분기·기본 페이지/크기 복구 요청·디바운스 중 목록 유지는 vitest 가 맡고,
 *   여기에는 초점(표·버튼)이 옮겨 가는 것과 오프라인→온라인 재연결 재조회만 남긴다.
 */
test.describe('감사 로그 조회 실패 안내 (WD-930)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('감사 로그 목록 500 안내에서 다시 시도하면 조회가 복구된다 (WD-1349)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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

  test('캐시가 남은 감사 로그 재조회가 500이면 다시 시도해 최신 목록을 받는다 (WD-1349)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await page.clock.install();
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

  test('필터가 적용된 조회 실패에서 조건을 초기화하면 첫 페이지를 다시 조회한다 (WD-1349)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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

  test('필터 초기화 뒤 초기화 조회도 실패하면 새 다시 시도에 초점이 간다 (WD-1349)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/admin/audit-logs', { message: '서버 오류 테스트' }, { status: 500 });
    await page.goto('/admin/audit-logs?result=FAILURE');
    await expectTableErrorAlert(page, '서버 오류 테스트', { action: '필터 초기화' });
    const table = page.getByRole('table', { name: '감사 로그' });

    // 초기화 조회도 500 이면 초기화 버튼이 사라지므로 새로 생긴 「다시 시도」 로 초점이 가야 한다.
    await table.getByRole('button', { name: '필터 초기화' }).press('Enter');
    await expect(page).toHaveURL(/\/admin\/audit-logs$/);
    await expect(table.getByRole('button', { name: '다시 시도' })).toBeFocused();
  });

  test('재연결로 초점이 있던 필터 초기화 버튼이 사라지면 표에 초점이 남는다 (WD-1349)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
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

  test('재연결로 오류 행이 0건 빈 행으로 바뀌면 초점이 빈 행의 필터 초기화로 옮겨 간다 (WD-1349 리뷰 후속)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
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
});

/**
 * 검색어 길이 상한 중 IME (WD-1111·WD-1131)
 * - 1,000자 상한(maxLength 속성·값 자르기)과 서버 400 사유는 vitest 가 맡고, 조합(IME) 종료 시 maxlength 를 지키지 않는 브라우저 동작만 남긴다.
 */
test.describe('감사 로그 검색어 길이 상한 (WD-1111)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('한글 조합이 maxLength 를 넘겨 끝나도 1,000자로 잘라 요청한다 (WD-1131)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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
});

/**
 * 감사 로그 필터 열기 가볍게(WD-1414) — 비모달 FilterSelect 의 키보드·초점·스크롤 의미를 지키는지 본다.
 * 열고 고르기·aria 상태·같은 값 재선택은 vitest 가 맡고, 키보드 이동·초점 복원·스크롤 위치만 남긴다.
 */
test.describe('감사 로그 필터 — 가벼운 선택 (WD-1414)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupAuditLogMocks(page, 5);
  });

  test('키보드: 열면 고른 항목에 초점, ↓·Enter 로 고르고 Esc 는 트리거로 초점을 돌려준다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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

  test('접근성: 트리거 aria-controls 가 목록을 가리키고 이름 없는 대화상자가 없으며, Tab 은 옵션을 돌지 않고 목록을 벗어나며 닫는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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

  test('첫 글자로 이동한다(typeahead) — 「a」→「AI 호스팅 위치 변경」', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('row').nth(1)).toBeVisible();

    await page.getByRole('combobox', { name: '액션 유형 필터' }).click();
    await expect(page.getByRole('option', { name: '전체 액션' })).toBeFocused();
    // 한글 글자는 keyboard.press 가 못 보내 영문 첫 글자로 확인한다 — 「AI 호스팅 위치 변경」 이 A 로 시작하는 유일한 항목
    await page.keyboard.press('a');
    await expect(page.getByRole('option', { name: 'AI 호스팅 위치 변경' })).toBeFocused();
  });

  test('main 을 끝까지 내린 채 필터를 열어도 main 스크롤 위치가 그대로다 (WD-1414 리뷰 후속)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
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

  test('닫았다 다시 열면 typeahead 글자가 이어지지 않는다 (WD-1414 리뷰 후속)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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

  test('사용자 필터의 공백 없는 긴 이름은 팝업 안에서 줄바꿈된다 (WD-1968)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const name = `Administrator_${'B'.repeat(36)}`;
    await setupAuditLogMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/users', createPageResponse([createUser({ id: 7, name, username: 'longname' })]));
    await page.goto('/admin/audit-logs');

    await page.getByRole('combobox', { name: '사용자 필터', exact: true }).click();

    await expectWrapped(page.getByRole('option', { name: `${name} (longname)` }));
  });
});
