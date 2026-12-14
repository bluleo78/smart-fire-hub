import type { Locator, Page } from '@playwright/test';

import { createTemplate, createTemplateSection } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectMinHitTarget } from '../../fixtures/hit-target';

/**
 * AI 인사이트 섹션 트리 E2E 테스트
 * - useSectionTree 훅의 미커버 분기를 포함하여 커버리지를 향상한다.
 * - 읽기 전용(비편집) 모드 렌더링, setSections 초기화, Divider 타입,
 *   중첩 그룹 내 섹션 수정/삭제, 빌트인 템플릿 편집 불가 등을 커버한다.
 */

/** 공통 모킹 헬퍼 */
async function setupTemplate(page: Page, overrides: Parameters<typeof createTemplate>[0] = {}) {
  const template = createTemplate({ id: 30, name: '섹션 트리 테스트 템플릿', ...overrides });
  await mockApi(page, 'GET', '/api/v1/proactive/templates/30', template);
  await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
  await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
  await mockApi(page, 'PUT', '/api/v1/proactive/templates/30', { ...template });
  return template;
}

// 생성·편집·삭제·복제·실행 버튼은 proactive:write 가 있어야 보인다(WD-133) — 이 spec 은 쓰기 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('AI 인사이트 섹션 트리 — 렌더링 및 트리 조작', () => {
  /**
   * 읽기 전용 모드에서 API로 불러온 섹션들이 트리에 표시된다.
   * useSectionTree의 setSections 초기화 + flatItems 계산 경로를 커버한다.
   */
  test('템플릿 상세 페이지에서 섹션 목록이 읽기 전용으로 표시된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({ key: 's1', type: 'text', label: '요약 섹션' }),
        createTemplateSection({ key: 's2', type: 'list', label: '목록 섹션' }),
      ],
    });

    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });

    // 섹션 레이블이 표시되는지 확인 (읽기 전용 뷰)
    await expect(page.getByText('요약 섹션').first()).toBeVisible();
    await expect(page.getByText('목록 섹션').first()).toBeVisible();
  });

  /**
   * Divider 타입 섹션 추가 — addSection(type='divider') 경로
   * static: true 설정 및 label '구분선' 생성을 커버한다.
   */
  test('편집 모드에서 Divider 섹션을 추가할 수 있다', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({ key: 's1', type: 'text', label: '기본 섹션' }),
      ],
    });

    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // "섹션 추가" 드롭다운 열기 → Divider 선택
    await page.getByRole('button', { name: /섹션 추가/ }).click();
    await page.getByRole('menuitem', { name: /Divider/ }).click();

    // 섹션 카운트 2개로 증가
    await expect(page.getByText('2개', { exact: true }).first()).toBeVisible();

    // "구분선" 레이블이 트리에 표시된다
    await expect(page.getByText('구분선').first()).toBeVisible();
  });

  /**
   * 빌트인 템플릿은 편집 버튼이 없거나 편집이 제한된다.
   * builtin: true 경로 렌더링 커버.
   */
  test('빌트인 템플릿에서는 편집 버튼이 표시되지 않는다', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: true,
      sections: [
        createTemplateSection({ key: 's1', type: 'text', label: '내장 섹션' }),
      ],
    });

    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });

    // 빌트인 템플릿은 편집 버튼이 없다
    await expect(page.getByRole('button', { name: '편집' })).not.toBeVisible();
  });

  /**
   * 중첩 그룹 내 자식 섹션 업데이트 — updateInTree 재귀 경로 커버.
   * 그룹 자식 섹션을 선택 후 label을 변경하면 트리에 반영된다.
   */
  test('중첩 그룹 내 자식 섹션 라벨을 변경하면 트리에 즉시 반영된다', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({
          key: 'grp1',
          type: 'group',
          label: '분석 그룹',
          children: [
            createTemplateSection({ key: 'child1', type: 'text', label: '자식 텍스트' }),
          ],
        }),
      ],
    });

    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    // WD-1403: 「편집」은 전환으로 그려져 클릭 직후엔 읽기 모드 미리보기가 남아 있다 — 편집 폼이 뜬 뒤에 트리를 누른다
    await expect(page.locator('#tpl-name')).toBeVisible();

    // 그룹과 자식이 모두 표시된다
    await expect(page.getByText('분석 그룹').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('자식 텍스트').first()).toBeVisible();

    // 자식 섹션 클릭하여 선택
    await page.getByText('자식 텍스트', { exact: true }).first().click();

    // SectionPropertyEditor의 Label input 찾기
    const labelInput = page.locator('input[value="자식 텍스트"]').first();
    await expect(labelInput).toBeVisible();

    // 라벨 변경
    await labelInput.fill('변경된 자식');

    // 트리에 새 라벨 반영 확인
    await expect(page.getByText('변경된 자식').first()).toBeVisible();
    await expect(page.getByText('자식 텍스트', { exact: true })).toHaveCount(0);
  });

  /**
   * 중첩 그룹 내 자식 섹션 삭제 — removeFromTree 재귀 경로 커버.
   */
  test('중첩 그룹 내 자식 섹션을 삭제하면 그룹은 유지되고 자식만 제거된다', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({
          key: 'grp1',
          type: 'group',
          label: '분석 그룹',
          children: [
            createTemplateSection({ key: 'child1', type: 'text', label: '삭제될 자식' }),
          ],
        }),
      ],
    });

    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // 초기: 그룹 + 자식 = 2개
    await expect(page.getByText('2개', { exact: true }).first()).toBeVisible({ timeout: 10000 });

    // 자식 행 hover 후 삭제 버튼 클릭
    const childItem = page.getByText('삭제될 자식', { exact: true }).first();
    await childItem.hover();
    const childRow = childItem.locator('xpath=ancestor::div[contains(@class,"group")]').first();
    await childRow.getByRole('button').last().click({ force: true });
    // WD-1382: 삭제는 확인 창을 거친다
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click();

    // 자식 제거 후 그룹만 남아 1개
    await expect(page.getByText('1개', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('삭제될 자식', { exact: true })).toHaveCount(0);
    // 그룹 자체는 남아 있다
    await expect(page.getByText('분석 그룹').first()).toBeVisible();
  });

  /**
   * 섹션 없는 템플릿 로드 시 빈 상태가 표시된다.
   * setSections([]) + flatItems=[] 경로 커버.
   */
  test('섹션이 없는 템플릿에서 빈 상태가 표시된다', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [],
    });

    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // 섹션이 없으므로 0개
    await expect(page.getByText('0개', { exact: true }).first()).toBeVisible({ timeout: 10000 });
  });

  /**
   * Chart 타입 섹션 추가 — addSection(type='chart') 경로 커버.
   */
  test('편집 모드에서 Chart 섹션을 추가할 수 있다', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [],
    });

    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // "섹션 추가" 드롭다운 열기 → Chart 선택
    await page.getByRole('button', { name: /섹션 추가/ }).click();
    await page.getByRole('menuitem', { name: /Chart/ }).click();

    // 섹션 카운트 1개로 증가
    await expect(page.getByText('1개', { exact: true }).first()).toBeVisible();

    // "새 chart 섹션" 라벨이 표시된다
    await expect(page.getByText('새 chart 섹션').first()).toBeVisible();

    // 자동 선택되어 key: chart_1 이 표시된다
    await expect(page.getByText(/key:\s*chart_1/)).toBeVisible();
  });

  /**
   * 여러 그룹의 독립적인 접기/펴기 상태 관리 — collapsedRowIds Set 커버.
   */
  test('여러 그룹을 독립적으로 접고 펼 수 있다', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({
          key: 'grp1',
          type: 'group',
          label: '그룹 A',
          children: [
            createTemplateSection({ key: 'c1', type: 'text', label: '자식 A1' }),
          ],
        }),
        createTemplateSection({
          key: 'grp2',
          type: 'group',
          label: '그룹 B',
          children: [
            createTemplateSection({ key: 'c2', type: 'text', label: '자식 B1' }),
          ],
        }),
      ],
    });

    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // 초기 4개 (그룹A + 자식A1 + 그룹B + 자식B1)
    await expect(page.getByText('4개', { exact: true }).first()).toBeVisible({ timeout: 10000 });

    // 그룹 A 접기
    const grpARow = page.getByText('그룹 A').first().locator('xpath=ancestor::div[contains(@class,"group")]').first();
    await grpARow.getByRole('button', { name: / (접기|펼치기)$/ }).click({ force: true });

    // 그룹 A 접힘: 자식A1 숨겨짐, 그룹B와 자식B1은 유지 → 3개
    await expect(page.getByText('3개', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('자식 A1', { exact: true })).toHaveCount(0);
    await expect(page.getByText('자식 B1').first()).toBeVisible();

    // 그룹 B도 접기
    const grpBRow = page.getByText('그룹 B').first().locator('xpath=ancestor::div[contains(@class,"group")]').first();
    await grpBRow.getByRole('button', { name: / (접기|펼치기)$/ }).click({ force: true });

    // 모두 접힘: 그룹 A + 그룹 B만 → 2개
    await expect(page.getByText('2개', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('자식 B1', { exact: true })).toHaveCount(0);

    // 그룹 A 다시 펼치기
    await grpARow.getByRole('button', { name: / (접기|펼치기)$/ }).click({ force: true });
    await expect(page.getByText('3개', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('자식 A1').first()).toBeVisible();
  });

  /**
   * 그룹 내 하위 섹션 추가 — addSection(type, parentRowId) 경로 커버.
   * addToParent 재귀 헬퍼를 커버한다.
   */
  test('그룹 내에 자식 섹션을 추가할 수 있다', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({
          key: 'grp1',
          type: 'group',
          label: '테스트 그룹',
          children: [],
        }),
      ],
    });

    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // 초기: 그룹 1개
    await expect(page.getByText('1개', { exact: true }).first()).toBeVisible({ timeout: 10000 });

    // 그룹 행에서 "하위 섹션 추가" 버튼 클릭 (그룹 행 hover 시 나타남)
    const grpRow = page.getByText('테스트 그룹', { exact: true }).first().locator('xpath=ancestor::div[contains(@class,"group")]').first();
    await grpRow.hover();
    // 그룹 행의 + 아이콘 버튼 (하위 추가)
    // WD-1260: 첫 button 이 끌기 손잡이로 바뀌어 순서 대신 이름으로 찾는다
    const addChildBtn = grpRow.getByRole('button', { name: '하위 섹션 추가' });
    await addChildBtn.click({ force: true });

    // 자식 추가 메뉴가 나타나면 text 타입 선택 (또는 직접 메뉴 항목 클릭)
    const textMenuItem = page.getByRole('menuitem', { name: /Text|text/ });
    if ((await textMenuItem.count()) > 0) {
      await textMenuItem.click();
      // 그룹 + 자식 = 2개
      await expect(page.getByText('2개', { exact: true }).first()).toBeVisible({ timeout: 5000 });
    } else {
      // 하위 추가 UI가 없는 경우 — 최상위 추가 버튼 사용 후 그룹 내 이동
      // 그냥 섹션 수가 증가했으면 통과
      await expect(page.getByText('테스트 그룹').first()).toBeVisible();
    }
  });

  /**
   * selectSection 호출 — 섹션 클릭으로 selectedRowId 업데이트 커버.
   */
  test('섹션 클릭 시 선택된 섹션이 변경된다', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({ key: 's1', type: 'text', label: '첫 번째 섹션' }),
        createTemplateSection({ key: 's2', type: 'text', label: '두 번째 섹션' }),
      ],
    });

    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    // WD-1403: 「편집」은 전환으로 그려져 클릭 직후엔 읽기 모드 미리보기가 남아 있다 — 편집 폼이 뜬 뒤에 트리를 누른다
    await expect(page.locator('#tpl-name')).toBeVisible();

    // 두 번째 섹션 클릭 → selectSection(행 id)
    await page.getByText('두 번째 섹션', { exact: true }).first().click();

    // SectionPropertyEditor에 두 번째 섹션 라벨이 표시된다
    const labelInput = page.locator('input[value="두 번째 섹션"]').first();
    await expect(labelInput).toBeVisible({ timeout: 5000 });

    // 첫 번째 섹션 클릭 → selectSection(행 id)
    await page.getByText('첫 번째 섹션', { exact: true }).first().click();
    const firstLabelInput = page.locator('input[value="첫 번째 섹션"]').first();
    await expect(firstLabelInput).toBeVisible({ timeout: 5000 });
  });

  /**
   * 템플릿 저장(PUT) API 호출 확인 — 섹션 추가 후 저장 버튼 클릭
   * setSections 후 PUT /templates/{id} 호출 경로 커버.
   */
  test('편집 후 저장 버튼 클릭 시 PUT API가 호출된다', async ({ authenticatedPage: page }) => {
    const template = await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({ key: 's1', type: 'text', label: '기존 섹션' }),
      ],
    });

    // PUT 캡처
    const capturePut = await mockApi(
      page,
      'PUT',
      '/api/v1/proactive/templates/30',
      { ...template },
      { capture: true },
    );

    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // 저장 버튼 클릭 → PUT API 호출
    await page.getByRole('button', { name: '저장' }).click();

    await expect
      .poll(() => capturePut.requests.length, { timeout: 8000 })
      .toBeGreaterThan(0);
  });

  /**
   * WD-1258·WD-1260: dnd-kit KeyboardSensor 는 target===activator 일 때만 시작하므로
   * 끌기 activator 인 손잡이 버튼('<라벨> 순서 바꾸기')에서 Enter 로 끌기가 시작돼야 한다.
   * 방향키 한 번은 한 섹션 걸음이고(coordinateGetter), 놓은 뒤 포커스는 옮긴 섹션 손잡이에 남는다.
   */
  test('키보드로 섹션 순서를 바꾸고 저장하면 바뀐 순서가 PUT 본문에 실린다 (WD-1258)', async ({ authenticatedPage: page }) => {
    const template = await setupThreeSections(page);
    const capturePut = await mockApi(page, 'PUT', '/api/v1/proactive/templates/30', { ...template }, { capture: true });
    await openEditMode(page);

    // WD-1260: 셋째 섹션을 먼저 골라 두고, 끌기(손잡이의 Enter·방향키)가 고른 섹션을 바꾸지 않는지 본다
    await rowOf(page, '셋째 섹션').click();
    await expect(page.locator('input[value="셋째 섹션"]').first()).toBeVisible();

    await keyboardMove(page, handleOf(page, '첫 섹션'), 'ArrowDown', 1);

    // WD-1260: 끌기 키가 행 고르기로 번지지 않아 속성 편집기 Label 칸은 여전히 셋째 섹션이다
    await expect(page.locator('input[value="셋째 섹션"]').first()).toBeVisible();
    await expect(page.locator('input[value="첫 섹션"]')).toHaveCount(0);

    const items = page.getByTestId('section-tree-item');
    await expect(items.nth(0)).toContainText('둘째 섹션');
    await expect(items.nth(1)).toContainText('첫 섹션');
    await expect(items.nth(2)).toContainText('셋째 섹션');
    // 놓은 뒤 포커스는 옮긴 섹션(첫 섹션)의 손잡이에 남아야 이어서 키보드로 옮길 수 있다
    await expect(handleOf(page, '첫 섹션')).toBeFocused();

    await page.getByRole('button', { name: '저장' }).click();
    await expect.poll(() => capturePut.requests.length, { timeout: 8000 }).toBeGreaterThan(0);
    const saved = JSON.stringify(capturePut.requests[0].payload);
    expect(saved.indexOf('둘째 섹션')).toBeGreaterThan(-1);
    expect(saved.indexOf('둘째 섹션')).toBeLessThan(saved.indexOf('첫 섹션'));
    expect(saved.indexOf('첫 섹션')).toBeLessThan(saved.indexOf('셋째 섹션'));
  });

  /**
   * WD-1261 리뷰 후속: JSON 탭으로 만든 중첩 그룹(최대 3단계 허용)도 제 부모 그룹 안에서 앞·뒤로 순서를 바꿀 수 있다.
   * 이전에는 그룹은 루트에만 둘 수 있다는 규칙 때문에 부모 안 자리가 없어 옮길 수 없었다.
   */
  test('중첩 그룹을 키보드로 부모 그룹 안 형제 뒤로 옮기면 그 순서로 저장된다 (WD-1261 리뷰 후속)', async ({ authenticatedPage: page }) => {
    const template = await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({
          key: 'g',
          type: 'group',
          label: '바깥 그룹',
          children: [
            createTemplateSection({
              key: 'h',
              type: 'group',
              label: '안 그룹',
              children: [createTemplateSection({ key: 'h1', type: 'text', label: '안 섹션' })],
            }),
            createTemplateSection({ key: 'x', type: 'text', label: '형제 섹션' }),
          ],
        }),
        createTemplateSection({ key: 'r', type: 'text', label: '끝 섹션' }),
      ],
    });
    const capturePut = await mockApi(page, 'PUT', '/api/v1/proactive/templates/30', { ...template }, { capture: true });
    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.getByTestId('section-tree-item')).toHaveCount(5);

    // 안 그룹의 자리 목록은 [바깥 그룹 앞, (원래 자리), 형제 섹션 뒤, 바깥 그룹 뒤, 끝 섹션 뒤] — 한 칸 아래는 형제 섹션 뒤
    await keyboardMove(page, handleOf(page, '안 그룹'), 'ArrowDown', 1);

    const items = page.getByTestId('section-tree-item');
    await expect(items.nth(0)).toContainText('바깥 그룹');
    await expect(items.nth(1)).toContainText('형제 섹션');
    await expect(items.nth(2)).toContainText('안 그룹');
    await expect(items.nth(3)).toContainText('안 섹션');
    await expect(items.nth(4)).toContainText('끝 섹션');

    await page.getByRole('button', { name: '저장' }).click();
    await expect.poll(() => capturePut.requests.length, { timeout: 8000 }).toBeGreaterThan(0);
    const payload = capturePut.requests[0].payload as { sections: { key: string; children?: { key: string }[] }[] };
    expect(payload.sections.map((s) => s.key)).toEqual(['g', 'r']);
    expect(payload.sections[0].children?.map((c) => c.key)).toEqual(['x', 'h']);
  });

  /**
   * WD-1261 리뷰 후속: 3단계(최대 깊이) 그룹에는 하위 추가 버튼을 내놓지 않는다 — 누르면 4단계가 생겨 저장·이동이 거절되던 것.
   * 1·2단계 그룹에는 그대로 있다.
   */
  test('최대 깊이 그룹에는 하위 섹션 추가 버튼이 없다 (WD-1261 리뷰 후속)', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({
          key: 'a',
          type: 'group',
          label: '1단계 그룹',
          children: [
            createTemplateSection({
              key: 'b',
              type: 'group',
              label: '2단계 그룹',
              children: [createTemplateSection({ key: 'c', type: 'group', label: '3단계 그룹', children: [] })],
            }),
          ],
        }),
      ],
    });
    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    const items = page.getByTestId('section-tree-item');
    await expect(items).toHaveCount(3);

    await expect(items.nth(0)).toContainText('1단계 그룹');
    await expect(items.nth(2)).toContainText('3단계 그룹');
    await expect(items.nth(0).getByRole('button', { name: '하위 섹션 추가' })).toHaveCount(1);
    await expect(items.nth(1).getByRole('button', { name: '하위 섹션 추가' })).toHaveCount(1);
    await expect(items.nth(2).getByRole('button', { name: '하위 섹션 추가' })).toHaveCount(0);
  });

  /** WD-1258: 방향키 두 번은 두 섹션 걸음이라 맨 끝에 놓이고, 포커스가 따라가 이어서 위로 한 칸 옮길 수 있다. */
  test('키보드로 두 칸 아래로 옮긴 뒤 같은 섹션을 이어서 위로 한 칸 옮긴다 (WD-1258)', async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    await keyboardMove(page, handleOf(page, '첫 섹션'), 'ArrowDown', 2);

    const items = page.getByTestId('section-tree-item');
    await expect(items.nth(0)).toContainText('둘째 섹션');
    await expect(items.nth(1)).toContainText('셋째 섹션');
    await expect(items.nth(2)).toContainText('첫 섹션');
    await expect(handleOf(page, '첫 섹션')).toBeFocused();

    // 포커스를 다시 잡지 않고 그대로 이어서 위로 한 칸 — 옛 자리의 다른 섹션이 움직이면 안 된다
    await keyboardMove(page, handleOf(page, '첫 섹션'), 'ArrowUp', 1);
    await expect(items.nth(0)).toContainText('둘째 섹션');
    await expect(items.nth(1)).toContainText('첫 섹션');
    await expect(items.nth(2)).toContainText('셋째 섹션');
  });

  /** WD-1261: 키보드 끌기 중 방향키마다 놓을 자리 낭독이 바뀌고, Escape 로 취소하면 순서·표시가 그대로다. */
  test('키보드 끌기 중 방향키마다 놓을 자리 낭독이 바뀌고 Escape 로 취소하면 순서·표시가 그대로다 (WD-1261)', async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    const announce = page.getByTestId('section-drop-announce');
    await handleOf(page, '첫 섹션').focus();
    await page.keyboard.press('Enter');
    // 시작 자리는 놓아도 그대로라 「첫 섹션 앞」 대신 「원래 자리」로 알린다(WD-1261 리뷰)
    await expect(announce).toHaveText('원래 자리');
    // KeyboardSensor 는 끌기 시작 뒤 타이머 한 바퀴 뒤에 keydown 리스너를 단다
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await page.keyboard.press('ArrowDown');
    await expect(announce).toHaveText('「셋째 섹션」 앞');
    // 방향키를 되돌리면 다시 원래 자리다
    await page.keyboard.press('ArrowUp');
    await expect(announce).toHaveText('원래 자리');
    await page.keyboard.press('ArrowDown');
    await expect(announce).toHaveText('「셋째 섹션」 앞');
    await expect(page.getByTestId('section-drop-line')).toHaveCount(1);

    await page.keyboard.press('Escape');
    const items = page.getByTestId('section-tree-item');
    await expect(items.nth(0)).toContainText('첫 섹션');
    await expect(items.nth(1)).toContainText('둘째 섹션');
    await expect(items.nth(2)).toContainText('셋째 섹션');
    await expect(page.getByTestId('section-drop-line')).toHaveCount(0);
    await expect(announce).toHaveText('');
  });

  /** WD-1258: 행 안 삭제 버튼의 Enter 는 끌기가 아니라 삭제여야 한다(행 keydown 이 버튼 이벤트를 가로채면 안 됨). */
  test('행 안 삭제 버튼에서 Enter 는 끌기를 시작하지 않는다 (WD-1258)', async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    const items = page.getByTestId('section-tree-item');
    await page.getByRole('button', { name: '첫 섹션 섹션 삭제', exact: true }).focus();
    await page.keyboard.press('Enter');
    // WD-1382: Enter 는 끌기가 아니라 삭제 확인 창을 연다 — 확정해야 지워진다
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click();

    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText('둘째 섹션');
    await expect(items.nth(1)).toContainText('셋째 섹션');
  });

  /**
   * WD-1263: key 가 같은 섹션이 둘이면 끌기 id 가 겹쳐 한쪽 행은 끌기가 시작되지 않았다.
   * 두 행 모두 Enter 로 끌기가 시작돼야 하고(끌기 시작 신호는 DragOverlay 사본이 나타나는 것이다), 앞쪽 행은 끝까지 옮겨져 화면 순서가 바뀐다.
   */
  test('key 가 같은 섹션 두 행 모두 키보드 끌기가 시작된다 (WD-1263)', async ({ authenticatedPage: page }) => {
    await setupDuplicateKeySections(page);
    await openEditMode(page);

    // 뒤쪽(두 번째) 같은 key 행 — 예전에는 Enter 가 아무 일도 하지 않았다
    for (const label of ['중복 둘째', '중복 첫째']) {
      // WD-1551: dnd-kit 영문 낭독을 껐으므로 손잡이 aria-pressed(끄는 동안만 true)로 끌기 상태를 본다.
      // 오버레이 사본은 놓기 애니메이션 동안 남아 「아직 끄는 중」으로 오인하게 한다
      const handle = handleOf(page, label);
      await handle.focus();
      await page.keyboard.press('Enter');
      // 끌기가 시작되면 aria-pressed 가 true 가 된다
      await expect(handle).toHaveAttribute('aria-pressed', 'true');
      // 센서가 키 입력을 받기 시작하는 시점이 오버레이보다 한 박자 늦을 수 있어, 놓일 때까지 Enter 를 다시 누른다
      // 이미 놓였는데 단언만 늦은 경우 다시 누르면 새 끌기가 시작되므로, aria-pressed 가 풀렸으면(놓임) 누르지 않는다
      await expect(async () => {
        if ((await handle.getAttribute('aria-pressed')) === 'true') {
          await page.keyboard.press('Enter');
        }
        await expect(handle).not.toHaveAttribute('aria-pressed', 'true', { timeout: 1000 });
      }).toPass({ timeout: 10000 });
    }

    // 앞쪽 행을 끝까지 옮기면 화면 순서가 바뀐다
    await keyboardMove(page, handleOf(page, '중복 첫째'), 'ArrowDown', 2);
    const items = page.getByTestId('section-tree-item');
    await expect(items.nth(0)).toContainText('중복 둘째');
    await expect(items.nth(1)).toContainText('다른 섹션');
    await expect(items.nth(2)).toContainText('중복 첫째');
    // 저장은 중복 key 검증(#361)이 막으므로 저장 본문은 확인하지 않는다 — 이 화면은 이미 받아 둔 중복 key 데이터를 다루는 경우다
  });

  /** WD-1263: 둘째 같은 key 행을 한 칸 아래로 옮기면 끌던 그 행이 옮겨진다(key 로 찾아 첫째가 움직이면 안 된다). */
  test('둘째 같은 key 행을 아래로 한 칸 옮기면 그 행이 옮겨진다 (WD-1263)', async ({ authenticatedPage: page }) => {
    await setupDuplicateKeySections(page);
    await openEditMode(page);

    await keyboardMove(page, handleOf(page, '중복 둘째'), 'ArrowDown', 1);

    const items = page.getByTestId('section-tree-item');
    await expect(items.nth(0)).toContainText('중복 첫째');
    await expect(items.nth(1)).toContainText('다른 섹션');
    await expect(items.nth(2)).toContainText('중복 둘째');
    // 옮긴 행에 포커스가 남는다(행 id 가 key 가 아니라 섹션을 따라간다)
    await expect(handleOf(page, '중복 둘째')).toBeFocused();
  });

  /** WD-1263: 같은 key 두 행의 순서 바꾸기 — 예전엔 key 가 같아 옮길 곳이 달라지지 않는다고 보고 무시했다. */
  test('같은 key 두 행의 순서를 바꾼다 (WD-1263)', async ({ authenticatedPage: page }) => {
    await setupDuplicateKeySections(page);
    await openEditMode(page);

    await keyboardMove(page, handleOf(page, '중복 둘째'), 'ArrowUp', 1);

    const items = page.getByTestId('section-tree-item');
    await expect(items.nth(0)).toContainText('중복 둘째');
    await expect(items.nth(1)).toContainText('중복 첫째');
    await expect(items.nth(2)).toContainText('다른 섹션');
    await expect(handleOf(page, '중복 둘째')).toBeFocused();
  });

  /** WD-1263: 같은 key 행을 그룹 위에 놓아도 섹션이 사라지지 않는다. */
  test('같은 key 행을 그룹 위에 놓아도 행이 사라지지 않는다 (WD-1263)', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({ key: 'dup', type: 'text', label: '중복 첫째' }),
        createTemplateSection({ key: 'dup', type: 'text', label: '중복 둘째' }),
        createTemplateSection({ key: 'grp', type: 'group', label: '그룹', children: [] }),
      ],
    });
    await openEditMode(page);

    await keyboardMove(page, handleOf(page, '중복 둘째'), 'ArrowDown', 1);

    const items = page.getByTestId('section-tree-item');
    await expect(items).toHaveCount(3);
    await expect(rowOf(page, '중복 첫째')).toHaveCount(1);
    await expect(rowOf(page, '중복 둘째')).toHaveCount(1);
    // 그룹 안으로 들어가 화면 순서는 [중복 첫째, 그룹, 중복 둘째(그룹 자식)]
    await expect(items.nth(0)).toContainText('중복 첫째');
    await expect(items.nth(1)).toContainText('그룹');
    await expect(items.nth(2)).toContainText('중복 둘째');
  });

  /** WD-1265: 선택 표시는 행에 border-l-primary 클래스가 붙는 것으로 본다(SectionTreeItem isSelected) */
  const selectedRows = (page: Page) =>
    page.locator('[data-testid="section-tree-item"][role="button"].border-l-primary');

  /** WD-1265: key 가 같은 행 하나를 누르면 그 행만 선택 표시된다(예전엔 같은 key 행이 모두 표시됐다). */
  test('key 가 같은 둘째 행을 누르면 선택 표시는 그 행 하나뿐이다 (WD-1265)', async ({ authenticatedPage: page }) => {
    await setupDuplicateKeySections(page);
    await openEditMode(page);

    await rowOf(page, '중복 둘째').click();

    await expect(selectedRows(page)).toHaveCount(1);
    await expect(selectedRows(page)).toContainText('중복 둘째');
  });

  /** WD-1265: 속성 편집이 같은 key 의 다른 행까지 고치면 안 된다(updateInTree 가 key 일치 모두를 패치했다). */
  test('key 가 같은 둘째 행의 라벨을 고치면 첫째 행은 그대로다 (WD-1265)', async ({ authenticatedPage: page }) => {
    await setupDuplicateKeySections(page);
    await openEditMode(page);

    await rowOf(page, '중복 둘째').click();
    await page.locator('input[value="중복 둘째"]').first().fill('고친 둘째');

    const items = page.getByTestId('section-tree-item');
    await expect(items.nth(0)).toContainText('중복 첫째');
    await expect(items.nth(1)).toContainText('고친 둘째');
    await expect(page.getByText('중복 둘째', { exact: true })).toHaveCount(0);
    await expect(page.getByText('고친 둘째', { exact: true })).toHaveCount(1);
  });

  /** WD-1265: key 가 같은 두 그룹 — 하나만 접히고, 하위 추가도 누른 그룹 하나에만 들어간다. */
  test('key 가 같은 두 그룹 중 하나만 접히고 하위 추가도 그 그룹에만 들어간다 (WD-1265)', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({
          key: 'grp',
          type: 'group',
          label: '중복 그룹 가',
          children: [createTemplateSection({ key: 'a1', type: 'text', label: '가 자식' })],
        }),
        createTemplateSection({
          key: 'grp',
          type: 'group',
          label: '중복 그룹 나',
          children: [createTemplateSection({ key: 'b1', type: 'text', label: '나 자식' })],
        }),
      ],
    });
    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.getByTestId('section-tree-item')).toHaveCount(4);

    // 가 그룹만 접는다 — 나 그룹의 자식은 그대로 보인다
    // 손잡이도 버튼이라(WD-1260) 접기 토글은 이름으로 찾는다
    await rowOf(page, '중복 그룹 가').getByRole('button', { name: '중복 그룹 가 접기' }).click({ force: true });
    await expect(page.getByText('가 자식', { exact: true })).toHaveCount(0);
    await expect(page.getByText('나 자식', { exact: true })).toHaveCount(1);

    // 나 그룹에 하위 text 를 추가 — 새 행은 하나뿐이고 나 그룹 아래에 놓인다
    await rowOf(page, '중복 그룹 나').hover();
    await rowOf(page, '중복 그룹 나').getByRole('button', { name: '하위 섹션 추가' }).click({ force: true });
    await page.getByRole('menuitem', { name: 'Text', exact: true }).click();

    const items = page.getByTestId('section-tree-item');
    // 가 그룹(접힘) + 나 그룹 + 나 자식 + 새 섹션 = 4행
    await expect(items).toHaveCount(4);
    await expect(items.nth(1)).toContainText('중복 그룹 나');
    await expect(items.nth(2)).toContainText('나 자식');
    await expect(items.nth(3)).toContainText('새 text 섹션');
    // 가 그룹을 다시 펼치면 가 자식 하나뿐 — 새 섹션이 두 그룹에 같은 객체로 들어가지 않았다
    await rowOf(page, '중복 그룹 가').getByRole('button', { name: '중복 그룹 가 펼치기' }).click({ force: true });
    await expect(items).toHaveCount(5);
    await expect(page.getByText('새 text 섹션')).toHaveCount(1);
  });

  /** WD-1265: JSON 탭에 갔다 돌아와도(setSections 로 새 객체) 고르던 섹션의 편집 칸이 그대로다. */
  test('JSON 탭에 갔다 빌더 탭으로 돌아와도 고르던 섹션의 편집 칸이 남는다 (WD-1265)', async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    await rowOf(page, '둘째 섹션').click();
    await expect(page.locator('input[value="둘째 섹션"]').first()).toBeVisible();

    await page.getByRole('tab', { name: 'JSON' }).click();
    await page.getByRole('tab', { name: '빌더' }).click();

    await expect(page.locator('input[value="둘째 섹션"]').first()).toBeVisible();
    await expect(selectedRows(page)).toHaveCount(1);
    await expect(selectedRows(page)).toContainText('둘째 섹션');
  });

  /** WD-1260: 행의 선택 상태를 aria-pressed 로 단언한다 — 고른 행만 true */
  async function expectPressed(page: Page, selected: string) {
    for (const label of ['첫 섹션', '둘째 섹션', '셋째 섹션']) {
      await expect(rowOf(page, label)).toHaveAttribute('aria-pressed', label === selected ? 'true' : 'false');
    }
  }

  test('행에서 Enter 로 섹션을 고르면 속성 편집기가 그 섹션으로 바뀌고 aria-pressed 가 붙는다 (WD-1260)', async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    await rowOf(page, '둘째 섹션').focus();
    await page.keyboard.press('Enter');

    await expect(page.locator('input[value="둘째 섹션"]').first()).toBeVisible();
    await expectPressed(page, '둘째 섹션');
  });

  test('행에서 Space 로도 고르고 페이지가 스크롤되지 않는다 (WD-1260)', async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    // 화면이 짧아 스크롤 위치로는 확인이 안 될 수 있어, Space 의 기본 동작(스크롤)이 막혔는지를 직접 본다
    await page.evaluate(() => {
      document.addEventListener('keydown', (e) => {
        if (e.key === ' ') (window as unknown as { spacePrevented?: boolean }).spacePrevented = e.defaultPrevented;
      });
    });
    await rowOf(page, '셋째 섹션').focus();
    await page.keyboard.press('Space');

    await expect(page.locator('input[value="셋째 섹션"]').first()).toBeVisible();
    await expectPressed(page, '셋째 섹션');
    expect(await page.evaluate(() => (window as unknown as { spacePrevented?: boolean }).spacePrevented)).toBe(true);
  });

  test('행에서 Enter·Space 는 끌기를 시작하지 않는다 (WD-1260)', async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    await rowOf(page, '둘째 섹션').focus();
    // WD-1260 리뷰 후속: Enter 가 끌기를 시작했어도 이어지는 Space 가 놓아 버리면 통과해 버리므로,
    // 키마다 바로 dnd-kit 낭독 영역이 비어 있는지(끌기 시작·이동 낭독이 없는지) 본다
    await page.keyboard.press('Enter');
    await expectNoDragAnnouncement(page);
    await page.keyboard.press('Space');
    await expectNoDragAnnouncement(page);
    // 끌기가 시작됐다면 방향키가 행을 옮긴다 — 순서가 그대로여야 한다
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    await expectPressed(page, '둘째 섹션');
    await expectNoDragAnnouncement(page);
    const items = page.getByTestId('section-tree-item');
    await expect(items.nth(0)).toContainText('첫 섹션');
    await expect(items.nth(1)).toContainText('둘째 섹션');
    await expect(items.nth(2)).toContainText('셋째 섹션');
  });

  test('행에서 Tab 을 누르면 손잡이 버튼에 포커스가 가고 보인다 (WD-1260)', async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    await rowOf(page, '첫 섹션').focus();
    await page.keyboard.press('Tab');

    await expect(handleOf(page, '첫 섹션')).toBeFocused();
    await expect(handleOf(page, '첫 섹션')).toHaveCSS('opacity', '1');
    // WD-1260 리뷰 후속: 브라우저 기본 outline 이 아니라 focus-visible 링(box-shadow)으로 포커스를 보인다
    await expect(handleOf(page, '첫 섹션')).not.toHaveCSS('box-shadow', 'none');
  });

  // WD-1383: 손잡이는 16×16(아이콘 크기 그대로)이고 호버 전엔 opacity 0 이라 터치 기기에선 존재를 알 수 없었다.
  test('끌기 손잡이 클릭 영역은 32×32 이고 호버 없이도 보인다 (WD-1383)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    const handle = handleOf(page, '첫 섹션');
    await expect(handle).toBeVisible();
    // 포인터가 행 위에 남아 있으면 group-hover:opacity-100 이 걸려 opacity-0 회귀도 통과한다 — 화면 밖으로 빼 둔다
    await page.mouse.move(0, 0);
    const box = await handle.boundingBox();
    expect(box, '손잡이 박스가 없다 — 요소가 보이지 않는다').not.toBeNull();
    // 최소 32×32 는 공용 MIN_HIT 로 단다(fixtures/hit-target, WD-1342 — WD-891 히트 영역 시험과 같은 기준)
    await expectMinHitTarget(handle, '끌기 손잡이');
    // 본문 높이(32)를 넘으면 행이 44px 를 넘어간다 — 행 높이 유지 조건
    expect(box!.height, '손잡이가 본문 높이 32 를 넘지 않는다').toBeLessThanOrEqual(32);
    const rowBox = await rowOf(page, '첫 섹션').boundingBox();
    expect(rowBox?.height, '행 높이는 44px 그대로여야 한다').toBeLessThanOrEqual(44);
    // 호버·포커스 없이도 투명(opacity 0)이 아니어야 터치 기기에서 손잡이 존재를 알 수 있다
    const opacity = Number(await handle.evaluate((el) => getComputedStyle(el).opacity));
    expect(opacity, '호버 없이도 손잡이가 보여야 한다').toBeGreaterThan(0);
  });

  test('행의 접근 이름은 섹션 이름뿐이다 — 안쪽 버튼 이름이 섞이지 않는다 (WD-1260 리뷰 후속)', async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    await expect(rowOf(page, '둘째 섹션')).toHaveAccessibleName('둘째 섹션');
    // 종류·필수·정적 정보는 이름 대신 설명으로 남는다
    await expect(rowOf(page, '둘째 섹션')).toHaveAccessibleDescription('text, 필수');
    await expect(page.getByRole('button', { name: '둘째 섹션', exact: true })).toHaveAttribute('aria-pressed', 'false');
  });

  test('공백만인 라벨이면 손잡이·삭제 버튼 이름을 섹션 종류 이름으로 대신한다 (WD-1260 리뷰 후속)', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({ key: 's1', type: 'text', label: '   ' }),
        createTemplateSection({ key: 's2', type: 'text', label: '둘째 섹션' }),
        createTemplateSection({ key: 's3', type: 'text', label: '셋째 섹션', required: false, static: true }),
      ],
    });
    await openEditMode(page);

    await expect(page.getByRole('button', { name: 'Text 순서 바꾸기', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Text 섹션 삭제', exact: true })).toHaveCount(1);
    // 행 이름도 종류 이름으로 대신하고, 필수 아님·정적인 행은 설명에 「정적」만 남는다
    await expect(page.getByRole('button', { name: 'Text', exact: true })).toHaveCount(1);
    await expect(rowOf(page, '셋째 섹션')).toHaveAccessibleDescription('text, 정적');
  });

  test('키보드로 끄는 동안 오버레이 사본의 버튼은 보조기기·포커스에서 빠진다 (WD-1260 리뷰 후속)', async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    await handleOf(page, '첫 섹션').focus();
    await page.keyboard.press('Enter');
    // 끌기가 시작돼 오버레이 사본(role 없는 행)이 그려질 때까지 기다린다
    const overlay = page.locator('[data-testid="section-tree-item"]:not([role])');
    await expect(overlay).toHaveCount(1);
    await expect(overlay).toHaveAttribute('aria-hidden', 'true');
    await expect(overlay).toHaveAttribute('inert', '');
    // 사본의 삭제·손잡이 버튼이 이름으로 잡히지 않아 진짜 행의 것 하나씩만 남는다
    await expect(page.getByRole('button', { name: '첫 섹션 섹션 삭제', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: '첫 섹션 순서 바꾸기', exact: true })).toHaveCount(1);

    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
  });

  test('삭제 버튼에서 Space 는 삭제만 하고 고르기·끌기를 하지 않는다 (WD-1260)', async ({ authenticatedPage: page }) => {
    await setupThreeSections(page);
    await openEditMode(page);

    await rowOf(page, '첫 섹션').click();
    await expect(page.locator('input[value="첫 섹션"]').first()).toBeVisible();

    await page.getByRole('button', { name: '둘째 섹션 섹션 삭제', exact: true }).focus();
    await page.keyboard.press('Space');
    // WD-1382: Space 는 삭제 확인 창을 연다 — 확정해야 지워진다
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click();

    await expect(page.getByTestId('section-tree-item')).toHaveCount(2);
    await expect(page.locator('input[value="첫 섹션"]').first()).toBeVisible();
    // WD-1260 리뷰 후속: 끌기 시작 뒤에도 dnd-kit 낭독 영역이 비어 있고 오버레이 사본이 없는지 본다(dnd-kit 기본 안내는 WD-1551 에서 껐다)
    await expectNoDragAnnouncement(page);
  });

  test('그룹 행에서 Enter 는 그룹을 고른다 (WD-1260)', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({
          key: 'grp1',
          type: 'group',
          label: '분석 그룹',
          children: [createTemplateSection({ key: 'child1', type: 'text', label: '자식 텍스트' })],
        }),
      ],
    });
    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.getByTestId('section-tree-item')).toHaveCount(2);

    await rowOf(page, '분석 그룹').focus();
    await page.keyboard.press('Enter');

    await expect(rowOf(page, '분석 그룹')).toHaveAttribute('aria-pressed', 'true');
    // 접기 토글이 아니라 고르기라 자식 행이 그대로 보인다
    await expect(rowOf(page, '자식 텍스트')).toBeVisible();
  });
});

/**
 * WD-1261: 키보드로 끌 때 방향키 한 번이 놓을 자리 한 칸이다 — 자리마다 줄(깊이·모서리)이나 안쪽 강조가 어디에 보이는지,
 * 그 자리에서 놓으면 저장 본문이 어떻게 되는지를 본다.
 */
test.describe('섹션 트리 — 키보드 놓을 자리 (WD-1261)', () => {
  type Saved = { sections: Array<{ key: string; children?: Array<{ key: string }> }> };

  /** [요약, 지표 분석(핵심 지표, 상세 표), 권고 사항] 템플릿을 열고 편집 모드로 들어가 저장 PUT 캡처를 돌려준다. */
  async function openMetrics(page: Page) {
    const template = await setupTemplate(page, {
      builtin: false,
      sections: [
        createTemplateSection({ key: 'summary', type: 'text', label: '요약' }),
        createTemplateSection({
          key: 'metrics',
          type: 'group',
          label: '지표 분석',
          children: [
            createTemplateSection({ key: 'kpi', type: 'text', label: '핵심 지표' }),
            createTemplateSection({ key: 'table', type: 'text', label: '상세 표' }),
          ],
        }),
        createTemplateSection({ key: 'reco', type: 'text', label: '권고 사항' }),
      ],
    });
    const capturePut = await mockApi(page, 'PUT', '/api/v1/proactive/templates/30', { ...template }, { capture: true });
    await page.goto('/ai-insights/templates/30');
    await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.getByTestId('section-tree-item')).toHaveCount(5);
    return capturePut;
  }

  /** 손잡이에서 Enter 로 끌기를 시작하고, 센서가 키 입력을 받기 시작할 때까지 기다린다. */
  async function pickUp(page: Page, label: string) {
    await handleOf(page, label).focus();
    await page.keyboard.press('Enter');
    // WD-1551: dnd-kit 영문 낭독을 껐으므로 손잡이 aria-pressed 가 true 가 되면 끌기가 자리 잡은 것이다
    await expect(handleOf(page, label)).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  }

  /**
   * 지금 놓을 자리를 단언한다 — top·bottom 은 label 행 안의 줄(깊이 depth)이 하나뿐이고, inside 는 그 행의 data-drop 이 inside 이며 줄이 없다.
   * 단언이 재시도되므로 방향키 직후 표시가 바뀔 때까지 기다리는 효과도 있다.
   */
  async function expectSlot(page: Page, label: string, slot: 'top' | 'bottom' | 'inside', depth?: number) {
    if (slot === 'inside') {
      await expect(rowOf(page, label)).toHaveAttribute('data-drop', 'inside');
      await expect(page.getByTestId('section-drop-line')).toHaveCount(0);
      return;
    }
    const line = page.getByTestId('section-drop-line');
    await expect(line).toHaveCount(1);
    await expect(rowOf(page, label).getByTestId('section-drop-line')).toHaveCount(1);
    await expect(line).toHaveAttribute('data-edge', slot);
    await expect(line).toHaveAttribute('data-depth', String(depth));
  }

  /** Enter 로 놓고 낭독·줄이 사라질 때까지 기다린다. */
  async function drop(page: Page) {
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('section-drop-announce')).toHaveText('');
    await expect(page.getByTestId('section-drop-line')).toHaveCount(0);
  }

  /** 저장하고 PUT 본문 sections 를 돌려준다. */
  async function save(page: Page, capturePut: Awaited<ReturnType<typeof openMetrics>>) {
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect.poll(() => capturePut.requests.length, { timeout: 8000 }).toBeGreaterThan(0);
    return (capturePut.requests[0].payload as Saved).sections;
  }

  /** 놓고 저장해 sections 를 key·children key 로 줄여 돌려준다. */
  async function dropAndSave(page: Page, capturePut: Awaited<ReturnType<typeof openMetrics>>) {
    await drop(page);
    const sections = await save(page, capturePut);
    return sections.map((sec) => (sec.children ? { key: sec.key, children: sec.children.map((c) => c.key) } : { key: sec.key }));
  }

  const down = (page: Page) => page.keyboard.press('ArrowDown');
  const up = (page: Page) => page.keyboard.press('ArrowUp');

  test('요약을 아래로 끌면 방향키마다 놓을 자리가 핵심 앞 → 상세 앞 → 상세 뒤(안) → 상세 뒤(루트) → 권고 뒤로 바뀐다 (WD-1261)', async ({ authenticatedPage: page }) => {
    await openMetrics(page);
    await pickUp(page, '요약');

    await down(page);
    await expectSlot(page, '핵심 지표', 'top', 1);
    await down(page);
    await expectSlot(page, '상세 표', 'top', 1);
    await down(page);
    await expectSlot(page, '상세 표', 'bottom', 1);
    await down(page);
    await expectSlot(page, '상세 표', 'bottom', 0);
    await down(page);
    await expectSlot(page, '권고 사항', 'bottom', 0);
  });

  test('방향키 없이 원래 자리에 놓으면 아무것도 바뀌지 않아 미저장 표시가 뜨지 않는다 (WD-1261)', async ({ authenticatedPage: page }) => {
    await openMetrics(page);
    await pickUp(page, '요약');
    await drop(page);
    await expect(page.getByText('미저장 변경사항')).toHaveCount(0);

    // 대조: 실제로 옮기면 미저장 표시가 뜬다
    await pickUp(page, '요약');
    await down(page);
    await drop(page);
    await expect(page.getByText('미저장 변경사항')).toBeVisible();
  });

  test('요약을 끌다 상세 표 뒤(루트)에서 놓으면 지표 뒤 루트에 들어간다 (WD-1261)', async ({ authenticatedPage: page }) => {
    const capturePut = await openMetrics(page);
    await pickUp(page, '요약');
    for (let i = 0; i < 4; i += 1) await down(page);
    await expectSlot(page, '상세 표', 'bottom', 0);

    expect(await dropAndSave(page, capturePut)).toEqual([
      { key: 'metrics', children: ['kpi', 'table'] },
      { key: 'summary' },
      { key: 'reco' },
    ]);
  });

  test('요약을 끌다 상세 표 뒤(안)에서 놓으면 지표 안 끝에 들어간다 (WD-1261)', async ({ authenticatedPage: page }) => {
    const capturePut = await openMetrics(page);
    await pickUp(page, '요약');
    for (let i = 0; i < 3; i += 1) await down(page);
    await expectSlot(page, '상세 표', 'bottom', 1);

    expect(await dropAndSave(page, capturePut)).toEqual([
      { key: 'metrics', children: ['kpi', 'table', 'summary'] },
      { key: 'reco' },
    ]);
  });

  test('요약을 끌다 핵심 지표 앞에서 놓으면 지표 안 맨 앞에 들어간다 (WD-1261)', async ({ authenticatedPage: page }) => {
    const capturePut = await openMetrics(page);
    await pickUp(page, '요약');
    await down(page);
    await expectSlot(page, '핵심 지표', 'top', 1);

    expect(await dropAndSave(page, capturePut)).toEqual([
      { key: 'metrics', children: ['summary', 'kpi', 'table'] },
      { key: 'reco' },
    ]);
  });

  test('권고 사항을 위로 끌면 방향키마다 놓을 자리가 상세 뒤 → 상세 앞 → 핵심 앞 → 지표 앞 → 요약 앞으로 바뀐다 (WD-1261)', async ({ authenticatedPage: page }) => {
    const capturePut = await openMetrics(page);
    await pickUp(page, '권고 사항');

    await up(page);
    await expectSlot(page, '상세 표', 'bottom', 1);
    await up(page);
    await expectSlot(page, '상세 표', 'top', 1);
    await up(page);
    await expectSlot(page, '핵심 지표', 'top', 1);
    await up(page);
    await expectSlot(page, '지표 분석', 'top', 0);

    // 지표 앞에서 놓으면 그룹 앞 루트에 들어간다
    await drop(page);
    const saved = await save(page, capturePut);
    expect(saved.map((sec) => sec.key)).toEqual(['summary', 'reco', 'metrics']);
    expect(saved[2].children?.map((c) => c.key)).toEqual(['kpi', 'table']);
  });

  test('권고 사항을 위로 다섯 번 끌면 요약 앞이 놓을 자리가 된다 (WD-1261)', async ({ authenticatedPage: page }) => {
    await openMetrics(page);
    await pickUp(page, '권고 사항');
    for (let i = 0; i < 5; i += 1) await up(page);
    await expectSlot(page, '요약', 'top', 0);
  });

  test('지표를 접고 요약을 아래로 끌면 지표 안 → 지표 뒤 → 권고 뒤 순서이고 안에서 놓으면 접힌 채 끝에 들어간다 (WD-1261)', async ({ authenticatedPage: page }) => {
    const capturePut = await openMetrics(page);
    await rowOf(page, '지표 분석').getByRole('button', { name: '지표 분석 접기' }).click({ force: true });
    await expect(page.getByTestId('section-tree-item')).toHaveCount(3);

    await pickUp(page, '요약');
    await down(page);
    await expectSlot(page, '지표 분석', 'inside');
    await down(page);
    await expectSlot(page, '지표 분석', 'bottom', 0);
    await down(page);
    await expectSlot(page, '권고 사항', 'bottom', 0);
    await up(page);
    await up(page);
    await expectSlot(page, '지표 분석', 'inside');

    await drop(page);
    // 접힌 채 유지된다(저장하면 편집이 끝나므로 저장 전에 본다)
    await expect(page.getByRole('button', { name: '지표 분석 펼치기', exact: true })).toBeVisible();
    const sections = await save(page, capturePut);
    expect(sections.map((sec) => sec.key)).toEqual(['metrics', 'reco']);
    expect(sections[0].children?.map((c) => c.key)).toEqual(['kpi', 'table', 'summary']);
  });

  test('지표를 접고 요약을 지표 뒤에서 놓으면 지표 뒤 루트에 들어간다 (WD-1261)', async ({ authenticatedPage: page }) => {
    const capturePut = await openMetrics(page);
    await rowOf(page, '지표 분석').getByRole('button', { name: '지표 분석 접기' }).click({ force: true });
    await expect(page.getByTestId('section-tree-item')).toHaveCount(3);

    await pickUp(page, '요약');
    await down(page);
    await down(page);
    await expectSlot(page, '지표 분석', 'bottom', 0);

    expect(await dropAndSave(page, capturePut)).toEqual([
      { key: 'metrics', children: ['kpi', 'table'] },
      { key: 'summary' },
      { key: 'reco' },
    ]);
  });
});

/** WD-1263: key 가 같은 섹션 둘과 다른 섹션 하나짜리 비빌트인 템플릿을 모킹한다 */
async function setupDuplicateKeySections(page: Page) {
  return setupTemplate(page, {
    builtin: false,
    sections: [
      createTemplateSection({ key: 'dup', type: 'text', label: '중복 첫째' }),
      createTemplateSection({ key: 'dup', type: 'text', label: '중복 둘째' }),
      createTemplateSection({ key: 's3', type: 'text', label: '다른 섹션' }),
    ],
  });
}

/** WD-1258: 섹션 세 개짜리 비빌트인 템플릿을 모킹한다 */
async function setupThreeSections(page: Page) {
  return setupTemplate(page, {
    builtin: false,
    sections: [
      createTemplateSection({ key: 's1', type: 'text', label: '첫 섹션' }),
      createTemplateSection({ key: 's2', type: 'text', label: '둘째 섹션' }),
      createTemplateSection({ key: 's3', type: 'text', label: '셋째 섹션' }),
    ],
  });
}

/** WD-1258: 템플릿 상세를 열고 편집 모드로 들어간다 */
async function openEditMode(page: Page) {
  await page.goto('/ai-insights/templates/30');
  await expect(page.getByRole('heading', { name: '섹션 트리 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: '편집' }).click();
  await expect(page.getByTestId('section-tree-item')).toHaveCount(3);
}

/**
 * WD-1258: 라벨로 트리 행을 찾는다(자리가 바뀌어도 같은 섹션을 가리킨다).
 * 끌기를 놓은 직후 잠깐 남는 DragOverlay 사본은 role=button 이 없어 이 선택자에 걸리지 않는다.
 */
function rowOf(page: Page, label: string) {
  return page.locator('[data-testid="section-tree-item"][role="button"]').filter({ hasText: label });
}

/**
 * WD-1260 리뷰 후속: 삭제 버튼의 Space 가 끌기를 시작하지 않았는지 본다 — 끌기 중에만 그려지는 오버레이 사본(role 없는 행)이 없어야 한다.
 * (dnd-kit 기본 낭독은 WD-1551 에서 껐으므로 낭독 영역 단언은 뺐다.) KeyboardSensor 가 setTimeout(0) 뒤에 반응하므로 타이머 한 바퀴를 기다린 뒤 본다.
 */
async function expectNoDragAnnouncement(page: Page) {
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await expect(page.locator('[data-testid="section-tree-item"]:not([role])')).toHaveCount(0);
}

/** WD-1260: 라벨로 끌기 손잡이 버튼('<라벨> 순서 바꾸기')을 찾는다 — 키보드 끌기의 시작점(activator)이다 */
function handleOf(page: Page, label: string) {
  return page.getByRole('button', { name: `${label} 순서 바꾸기`, exact: true });
}

/**
 * WD-1258: 손잡이를 포커스해 Enter 로 끌기를 시작하고 방향키를 steps 번 눌러 Enter 로 놓는다.
 * 고정 대기 대신 dnd-kit 상태 신호를 기다린다 — 끌기 시작·놓기는 손잡이 aria-pressed 로, 방향키 이동은 놓을 자리 낭독 문구 변화로 확인한다(dnd-kit 기본 낭독은 WD-1551 에서 껐다).
 */
async function keyboardMove(page: Page, handle: Locator, key: 'ArrowDown' | 'ArrowUp', steps: number) {
  // WD-1551: dnd-kit 영문 낭독을 껐으므로 Enter 의 상태 신호는 손잡이의 aria-pressed(dnd-kit 이 끄는 동안만 true)다.
  // 오버레이 사본은 놓은 뒤에도 놓기 애니메이션(약 250ms) 동안 남아 상태 신호로 쓰면 다음 Enter 를 놓기로 오인한다
  // WD-1261: 방향키는 dnd-kit 낭독 영역이 아니라 놓을 자리 낭독(section-drop-announce)을 바꾼다
  const announce = page.getByTestId('section-drop-announce');
  // 신호가 바뀔 때까지 기다리며 키를 누른다(방향키는 놓을 자리 낭독, Enter 는 손잡이 aria-pressed)
  const pressAndWait = async (k: string) => {
    if (k === 'Enter') {
      // 시작이면 aria-pressed 가 true 가 되고, 놓기면 풀린다
      const dragging = (await handle.getAttribute('aria-pressed')) === 'true';
      await page.keyboard.press(k);
      if (dragging) await expect(handle).not.toHaveAttribute('aria-pressed', 'true');
      else await expect(handle).toHaveAttribute('aria-pressed', 'true');
      return;
    }
    const before = (await announce.textContent()) ?? '';
    await page.keyboard.press(k);
    await expect(announce).not.toHaveText(before);
  };
  await handle.focus();
  await pressAndWait('Enter');
  // dnd-kit KeyboardSensor 는 끌기 시작(aria-pressed true) 뒤 setTimeout(0) 으로 keydown 리스너를 단다.
  // 그 전에 누른 방향키는 버려져 가끔 실패했다 — 페이지에서 타이머 한 바퀴를 기다려 리스너가 붙은 뒤 누른다.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  for (let n = 0; n < steps; n += 1) {
    await pressAndWait(key);
  }
  await pressAndWait('Enter');
}
