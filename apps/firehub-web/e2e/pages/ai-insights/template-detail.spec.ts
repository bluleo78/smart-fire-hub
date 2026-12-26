import type { Locator, Page } from '@playwright/test';

import { createJob, createTemplate, createTemplateSection } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupTemplateDetailMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdApi } from '../../fixtures/hold-api';

/**
 * 리포트 템플릿 상세 페이지 E2E 테스트
 * - 상세 화면의 입력·검증·저장·삭제·복제·미리보기·JSON 탭은 ReportTemplateDetailPage(.more).test.tsx 로 옮겼다(WD-1438).
 * - 여기에는 앱 셸까지 올린 대표 렌더(@wiring)·사이드바 이탈 가드 배선(@flow)·카드 기하(@layout)만 남긴다.
 * - TemplateJsonEditor(CodeMirror) 비동기 렌더링으로 인해 데이터 로딩 대기가 필요하다.
 */

// 생성·편집·삭제·복제·실행 버튼은 proactive:write 가 있어야 보인다(WD-133) — 이 spec 은 쓰기 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('리포트 템플릿 상세 페이지', () => {
  test('커스텀 템플릿 상세가 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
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

  // WD-1364: 읽기 모드 좌우 카드의 섹션 제목은 같은 높이에 있어야 한다.
  // 우측 카드 제목도 CardHeader 로 감싸 좌측 카드와 같은 구조를 쓰는지 확인한다.
  test('읽기 모드 좌우 카드 섹션 제목이 같은 높이에 있다 (WD-1364)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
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

});

/**
 * WD-1932 — 저장을 기다리는 동안의 잠금. 입력 readOnly·취소 잠금은 vitest(ReportTemplateDetailPage.more.test.tsx)가 보고,
 * 여기는 happy-dom 이 흉내 내지 못하는 inert 의 클릭 차단·Tab 건너뛰기와 초점 유지만 본다.
 */
test.describe('WD-1932 — 저장 중 섹션 영역 잠금', () => {
  test('저장을 기다리는 동안 섹션 영역은 눌리지 않고 초점은 저장 버튼에 남으며, 실패하면 이어서 고칠 수 있다 (WD-1932)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const template = createTemplate({ id: 62, name: '저장 잠금 템플릿', builtin: false });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/62', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', []);
    // 저장(PUT)은 release() 를 부를 때까지 붙잡았다가 500 으로 돌려준다
    const { release } = await holdApi(page, 'PUT', '/api/v1/proactive/templates/62', 500, { status: 500, message: '저장 실패' });

    await page.goto('/ai-insights/templates/62');
    await page.getByRole('button', { name: '편집' }).click();
    const builderTab = page.getByRole('tab', { name: '빌더' });
    const jsonTab = page.getByRole('tab', { name: 'JSON' });
    await expect(jsonTab).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: '저장' }).click();
    const saving = page.getByRole('button', { name: '저장 중...' });
    await expect(saving).toBeFocused();

    // 잠긴 JSON 탭의 가운데를 실제 마우스로 눌러도 탭이 눌리지 않는다(locator.click 은 잠긴 요소를 기다려 쓰지 않는다)
    await jsonTab.scrollIntoViewIfNeeded();
    const box = await jsonTab.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    // 눌렸다면 mousedown 에서 탭이 초점을 받는다 — 탭 전환은 전환(transition)이라 data-state 만 바로 보면 놓칠 수 있다
    await expect(jsonTab).not.toBeFocused();
    await expect(builderTab).toHaveAttribute('data-state', 'active');

    // Tab 으로도 잠긴 섹션 영역에는 들어가지 않는다
    // inert 속성이 아니라 섹션 영역(탭을 품은 두 열 격자) 자체로 본다 — 잠금이 빠져도 잡힌다
    const sectionArea = builderTab.locator('xpath=ancestor::div[contains(@class, "lg:grid-cols-5")][1]');
    await saving.focus();
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press('Tab');
      expect(await sectionArea.evaluate((el) => el.contains(document.activeElement))).toBe(false);
    }

    release();
    await expect(page.getByRole('button', { name: '저장', exact: true })).toBeVisible();
    await jsonTab.click();
    await expect(jsonTab).toHaveAttribute('data-state', 'active');
  });
});

/**
 * 회귀 테스트 — 이슈 #552
 * 사이드바 메뉴 클릭 같은 React Router SPA 내부 네비게이션이 미저장 가드에 걸리는지.
 * 가드 로직(취소·확정·변경 없음 대조)은 vitest(ReportTemplateDetailPage.more.test.tsx)가 화면 옆 일반 링크로 보고,
 * 실제 사이드바 배선은 앱 셸이 있는 이 E2E 한 건만 지킨다(WD-1438).
 */
test.describe('이슈 #552 — 사이드바 SPA 네비게이션 이탈 가드', () => {
  test('이름 입력 후 사이드바 "쿼리" 링크 클릭 시 이탈 확인 다이얼로그가 표시되고 URL이 유지된다', { tag: '@flow' }, async ({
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
});

/**
 * WD-1365 — 읽기 모드 좌우 카드(「섹션 구조」 | 「섹션 구조 미리보기」)의 아래 변을 맞춘다.
 * 우측 카드만 h-full 이라 우측이 더 높으면 좌측 카드가 짧게 끝나 아래 변이 어긋났다.
 */
test.describe('WD-1365 — 읽기 모드 좌우 카드 아래 변', { tag: '@layout' }, () => {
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
 * 템플릿 삭제 시 사용처(스마트 작업) 고지 — 안내 상자 넘침 (WD-558)
 * 개수·이름 안내와 사용처 없음은 ReportTemplateDetailPage.more.test.tsx 가 지킨다. 여기는 긴 작업명이 다이얼로그 밖으로 넘치지 않는지(기하)만 남긴다.
 */
test.describe('리포트 템플릿 삭제 영향 고지 — 넘침 (WD-558)', { tag: '@layout' }, () => {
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

});

/**
 * 섹션 Key 트리 전역 검증 (#361) — 실제 CodeMirror 키 입력으로 그룹 하위 불량 key 를 넣어 저장이 막히는지.
 * 저장 차단 로직 자체는 ReportTemplateDetailPage.more.test.tsx 가 문서 변경으로 보고, 실제 입력은 이 E2E 한 건이 지킨다(WD-1438).
 */
test.describe('리포트 템플릿 — 그룹 하위 섹션 Key 검증 (#361)', () => {
  test('그룹 하위의 불량 key는 저장을 차단한다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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
      '{"sections":[{"key":"grp","type":"group","label":"그룹","children":[{"key":"BAD KEY!","type":"text","label":"불량키"}]}]}',
    );

    await page.getByRole('button', { name: '저장' }).click();

    // 형식 오류 토스트가 뜨고 저장이 차단된다 — 같은 문구가 편집기 아래 안내(role=alert)에도 남는다(WD-1626)
    await expect(page.locator('[data-sonner-toast]').getByText(/섹션 Key "BAD KEY!"가 올바르지 않습니다/)).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#template-json-error-message')).toHaveText(/섹션 Key "BAD KEY!"가 올바르지 않습니다/);
    expect(putCapture.requests).toHaveLength(0);
  });
});

/**
 * WD-2063 — 충돌 창에서 삭제(404)를 알게 되면 충돌 창이 닫히며 이탈 확인 창이 열린다. 확인 창을 연 버튼은 충돌 창과 함께
 * 사라지므로 「취소」 뒤 초점이 body 로 떨어지지 않는지 본다. 닫힘 애니메이션 중의 초점이 판정이라 happy-dom 으로 재지 못한다.
 */
test.describe('WD-2063 — 지워진 양식의 충돌 창', { tag: '@input' }, () => {
  test('덮어쓰기가 404 면 충돌 창이 닫히고, 이탈 확인을 취소하면 초점이 삭제 배너의 「목록으로」에 있다', async ({
    authenticatedPage: page,
  }) => {
    await setupTemplateDetailMocks(page, 2063, createTemplate({ id: 2063, name: '지워질 양식', builtin: false }));
    let puts = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/templates/2063',
      (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        puts += 1;
        return puts === 1
          ? route.fulfill({ status: 409, json: { status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' } })
          : route.fulfill({ status: 404, json: { status: 404, message: '리포트 양식을 찾을 수 없습니다.' } });
      },
    );
    await page.goto('/ai-insights/templates/2063');
    await page.getByRole('button', { name: '편집' }).click();
    await page.locator('#tpl-name').fill('고친 이름');
    await page.getByRole('button', { name: '저장', exact: true }).click();

    const conflict = page.getByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await conflict.getByRole('button', { name: '내 변경으로 덮어쓰기' }).press('Enter');
    const leave = page.getByRole('alertdialog', { name: '저장하지 않은 변경사항' });
    await expect(leave).toBeVisible();
    await expect(page.getByText('다른 곳에서 먼저 변경되었습니다')).toHaveCount(0);

    await leave.getByRole('button', { name: '취소' }).press('Enter');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    // 헤더의 뒤로 가기 버튼도 이름이 「목록으로」라 배너 안으로 좁힌다
    const banner = page.getByRole('status').filter({ hasText: '삭제되었거나 볼 수 없게 되었습니다' });
    await expect(banner.getByRole('button', { name: '목록으로' })).toBeFocused();
    await expect(page.locator('#tpl-name')).toHaveValue('고친 이름');
  });
});
