/**
 * useSectionTree — moveSection / divider / 중첩 group 커버리지 E2E 테스트
 *
 * 커버 대상:
 * - addSection: type='divider' 경로 (static: true)
 * - addSection: parentKey 있음 → addToParent 헬퍼
 * - removeSection: group children 내 섹션 제거 (removeFromTree 재귀)
 * - updateSection: group children 내 섹션 업데이트 (updateInTree 재귀)
 * - moveSection: drag & drop (dnd-kit SortableContext)
 * - toggleCollapsed: 여러 그룹 중첩
 */

import type { Page } from '@playwright/test';

import { createTemplate, createTemplateSection } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/** 공통 모킹 헬퍼 */
async function setupTemplate(
  page: Page,
  overrides: Parameters<typeof createTemplate>[0] = {},
) {
  const template = createTemplate({
    id: 20,
    name: '드래그 테스트 템플릿',
    builtin: false,
    ...overrides,
  });
  await mockApi(page, 'GET', '/api/v1/proactive/templates/20', template);
  await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
  await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
  await mockApi(page, 'PUT', '/api/v1/proactive/templates/20', { ...template });
  return template;
}

// 생성·편집·삭제·복제·실행 버튼은 proactive:write 가 있어야 보인다(WD-133) — 이 spec 은 쓰기 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('useSectionTree — divider / 중첩 섹션 추가', () => {
  /**
   * ST-DND-01: "구분선" 섹션 타입 추가 → label='구분선', static: true 경로
   * addSection type='divider' → TOOL_LABELS fallback 아님
   */
  test('ST-DND-01: Divider 섹션 추가 → "구분선" 레이블이 트리에 표시된다', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      sections: [
        createTemplateSection({ key: 'summary', type: 'text', label: '요약' }),
      ],
    });

    await page.goto('/ai-insights/templates/20');
    await expect(page.getByRole('heading', { name: '드래그 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // "섹션 추가" 드롭다운 열기 → Divider 선택
    await page.getByRole('button', { name: /섹션 추가/ }).click();
    await page.getByRole('menuitem', { name: /Divider/ }).click();

    // "구분선" 레이블이 트리에 표시된다
    await expect(page.getByText('구분선').first()).toBeVisible({ timeout: 5000 });

    // 카운트 2개 (summary + divider)
    await expect(page.getByText('2개', { exact: true }).first()).toBeVisible();
  });

  /**
   * ST-DND-02: 그룹이 있는 상태에서 그룹 선택 후 자식 추가 → addToParent 헬퍼 호출
   * addSection(type, parentKey) 경로
   */
  test('ST-DND-02: 그룹 선택 → 자식 섹션 추가 → addToParent 헬퍼 호출', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      sections: [
        createTemplateSection({
          key: 'grp1',
          type: 'group',
          label: '메인 그룹',
          children: [
            createTemplateSection({ key: 'child1', type: 'text', label: '자식 1' }),
          ],
        }),
      ],
    });

    await page.goto('/ai-insights/templates/20');
    await expect(page.getByRole('heading', { name: '드래그 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // 초기 2개 (그룹 + 자식1)
    await expect(page.getByText('2개', { exact: true }).first()).toBeVisible({ timeout: 10000 });

    // 그룹 행의 + 버튼 클릭 → Text 자식 추가
    const groupRow = page.getByText('메인 그룹').first()
      .locator('xpath=ancestor::div[contains(@class,"group")]').first();
    // WD-1260: 행 안 버튼 순서(손잡이·접기·추가·삭제)에 기대지 않고 이름으로 찾는다
    await groupRow.getByRole('button', { name: '하위 섹션 추가' }).click({ force: true });
    await page.getByRole('menuitem', { name: /Text/ }).click();

    // 3개로 증가 (그룹 + 자식1 + 자식2)
    await expect(page.getByText('3개', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('새 text 섹션').first()).toBeVisible();
  });

  /**
   * ST-DND-03: 그룹 내 자식 섹션 삭제 → removeFromTree 재귀 경로
   */
  test('ST-DND-03: 그룹 내 자식 섹션 삭제 → removeFromTree 재귀', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      sections: [
        createTemplateSection({
          key: 'grp1',
          type: 'group',
          label: '메인 그룹',
          children: [
            createTemplateSection({ key: 'child1', type: 'text', label: '삭제할 자식' }),
            createTemplateSection({ key: 'child2', type: 'text', label: '남을 자식' }),
          ],
        }),
      ],
    });

    await page.goto('/ai-insights/templates/20');
    await expect(page.getByRole('heading', { name: '드래그 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // 초기 3개 (그룹 + 자식1 + 자식2)
    await expect(page.getByText('3개', { exact: true }).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('삭제할 자식').first()).toBeVisible();

    // 자식1 행의 삭제 버튼 클릭
    const childRow = page.getByText('삭제할 자식').first()
      .locator('xpath=ancestor::div[contains(@class,"group")]').first();
    await childRow.hover();
    await childRow.getByRole('button').last().click({ force: true });

    // 2개로 감소, 자식1 사라짐
    await expect(page.getByText('2개', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('삭제할 자식', { exact: true })).toHaveCount(0);
    await expect(page.getByText('남을 자식').first()).toBeVisible();
  });

  /**
   * ST-DND-04: 그룹 내 자식 섹션 라벨 수정 → updateInTree 재귀 경로
   */
  test('ST-DND-04: 그룹 내 자식 섹션 라벨 수정 → updateInTree 재귀', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      sections: [
        createTemplateSection({
          key: 'grp1',
          type: 'group',
          label: '메인 그룹',
          children: [
            createTemplateSection({ key: 'child1', type: 'text', label: '수정 전 라벨' }),
          ],
        }),
      ],
    });

    await page.goto('/ai-insights/templates/20');
    await expect(page.getByRole('heading', { name: '드래그 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // 자식 섹션 클릭 → 선택
    await page.getByText('수정 전 라벨', { exact: true }).first().click();

    // SectionPropertyEditor 에 key 표시 확인
    await expect(page.getByText(/key:\s*child1/)).toBeVisible();

    // Label 입력 수정
    const labelInput = page.locator('input[value="수정 전 라벨"]').first();
    await expect(labelInput).toBeVisible();
    await labelInput.fill('수정 후 라벨');

    // 트리에 수정된 라벨이 반영된다
    await expect(page.getByText('수정 후 라벨').first()).toBeVisible();
    await expect(page.getByText('수정 전 라벨', { exact: true })).toHaveCount(0);
  });

  /**
   * ST-DND-05: 여러 그룹의 접기/펴기 상태를 독립적으로 관리한다
   * toggleCollapsed: 여러 그룹 중첩 케이스
   */
  test('ST-DND-05: 여러 그룹 독립 접기 → collapsedRowIds 관리', async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      sections: [
        createTemplateSection({
          key: 'grp1',
          type: 'group',
          label: '그룹 A',
          children: [
            createTemplateSection({ key: 'a1', type: 'text', label: '그룹A 자식' }),
          ],
        }),
        createTemplateSection({
          key: 'grp2',
          type: 'group',
          label: '그룹 B',
          children: [
            createTemplateSection({ key: 'b1', type: 'text', label: '그룹B 자식' }),
          ],
        }),
      ],
    });

    await page.goto('/ai-insights/templates/20');
    await expect(page.getByRole('heading', { name: '드래그 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // 초기 4개 (그룹A + A자식 + 그룹B + B자식)
    await expect(page.getByText('4개', { exact: true }).first()).toBeVisible({ timeout: 10000 });

    // 그룹 A만 접기
    const groupARow = page.getByText('그룹 A').first()
      .locator('xpath=ancestor::div[contains(@class,"group")]').first();
    await groupARow.getByRole('button', { name: / (접기|펼치기)$/ }).click({ force: true });

    // 그룹A 자식 사라짐, 그룹B 자식은 유지
    await expect(page.getByText('그룹A 자식', { exact: true })).toHaveCount(0);
    await expect(page.getByText('그룹B 자식').first()).toBeVisible();
    // 3개로 줄어듦 (그룹A + 그룹B + B자식)
    await expect(page.getByText('3개', { exact: true }).first()).toBeVisible();

    // 그룹 A 다시 펼치기
    await groupARow.getByRole('button', { name: / (접기|펼치기)$/ }).click({ force: true });
    await expect(page.getByText('4개', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('그룹A 자식').first()).toBeVisible();
  });
});

/**
 * 같은 부모 안에서 섹션을 실제 포인터로 끌어 순서를 바꾸는 E2E (WD-1257).
 * 아래로 끌면 제자리로 되돌아가던 결함을 막기 위해, 가짜 이벤트가 아닌 mouse down/move/up 으로 검증한다.
 */
test.describe('섹션 트리 — 포인터 드래그 순서 변경 (WD-1257)', () => {
  /** 템플릿을 열고 편집 모드로 들어간다. */
  async function openEditor(page: Page, labels: string[]) {
    await setupTemplate(page, {
      sections: labels.map((label, i) =>
        createTemplateSection({ key: `s${i}`, type: 'text', label }),
      ),
    });
    await page.goto('/ai-insights/templates/20');
    await expect(page.getByRole('heading', { name: '드래그 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.getByTestId('section-tree-item')).toHaveCount(labels.length);
  }

  /** 트리 항목의 라벨을 화면 순서대로 읽는다 (라벨 span 의 testid). */
  async function readOrder(page: Page) {
    return page.getByTestId('section-tree-item').getByTestId('section-tree-label').allInnerTexts();
  }

  /**
   * from 항목의 손잡이를 잡아 to 항목 높이의 75% 지점까지 끌어 놓는다.
   * PointerSensor 는 5px 넘게 움직여야 시작되므로 여러 단계로 나눠 이동한다.
   */
  async function dragItem(page: Page, from: number, to: number) {
    const items = page.getByTestId('section-tree-item');
    await items.nth(from).hover();
    const handle = items.nth(from).getByTestId('section-tree-handle');
    const hb = await handle.boundingBox();
    const tb = await items.nth(to).boundingBox();
    if (!hb || !tb) throw new Error('드래그 대상 좌표를 구하지 못했다');
    const sx = hb.x + hb.width / 2;
    const sy = hb.y + hb.height / 2;
    // 위로 끌 때는 대상 높이의 25%, 아래로 끌 때는 75% 지점까지 이동
    const ty = tb.y + tb.height * (to > from ? 0.75 : 0.25);
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx, ty, { steps: 12 });
    await page.mouse.up();
  }

  test('ST-DND-06: 위 섹션을 아래로 끌면 순서가 바뀐다 (WD-1257)', async ({ authenticatedPage: page }) => {
    await openEditor(page, ['첫째', '둘째']);
    expect(await readOrder(page)).toEqual(['첫째', '둘째']);

    await dragItem(page, 0, 1);

    await expect.poll(() => readOrder(page)).toEqual(['둘째', '첫째']);

    // 저장 → PUT 본문의 sections 키 순서가 끈 뒤 순서인지 검증 (API payload)
    const putReq = page.waitForRequest(
      (req) => req.method() === 'PUT' && new URL(req.url()).pathname === '/api/v1/proactive/templates/20',
    );
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const body = (await putReq).postDataJSON() as { sections: { key: string }[] };
    expect(body.sections.map((s) => s.key)).toEqual(['s1', 's0']);
  });

  test('ST-DND-07: 아래 섹션을 위로 끌면 순서가 바뀐다 (WD-1257)', async ({ authenticatedPage: page }) => {
    await openEditor(page, ['첫째', '둘째']);

    await dragItem(page, 1, 0);

    await expect.poll(() => readOrder(page)).toEqual(['둘째', '첫째']);
  });

  test('ST-DND-08: 손잡이 클릭만으로는 고른 섹션이 바뀌지 않는다 (WD-1260)', async ({ authenticatedPage: page }) => {
    await openEditor(page, ['첫 섹션', '둘째 섹션']);
    const items = page.getByTestId('section-tree-item');

    // 첫 섹션 행을 눌러 고른다
    await items.nth(0).click();
    await expect(page.locator('input[value="첫 섹션"]').first()).toBeVisible();

    // 둘째 섹션 손잡이만 눌러도 고르기로 번지지 않는다
    await items.nth(1).hover();
    await items.nth(1).getByTestId('section-tree-handle').click();

    await expect(page.locator('input[value="첫 섹션"]').first()).toBeVisible();
    await expect(page.locator('input[value="둘째 섹션"]')).toHaveCount(0);
  });
});

/**
 * 펼친 그룹을 자기 하위 섹션 위로 끌어 놓기 (WD-1262).
 * 예전에는 그룹과 하위가 통째로 사라졌다 — 트리와 저장 payload 가 그대로인지, 대조로 정상 이동도 확인한다.
 */
test.describe('섹션 트리 — 자기 하위로 끌어 놓기 (WD-1262)', () => {
  type SavedTemplate = { sections: Array<{ key: string; children?: Array<{ key: string }> }> };

  /** 템플릿 저장(PUT) 본문을 잡는다 — setupTemplate 의 PUT 모킹보다 나중에 등록해 우선 적용된다. */
  async function capturePut(page: Page): Promise<() => SavedTemplate | undefined> {
    let captured: SavedTemplate | undefined;
    await page.route('**/api/v1/proactive/templates/20', async (route) => {
      if (route.request().method() === 'PUT') {
        captured = route.request().postDataJSON();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 20 }) });
      }
      return route.fallback();
    });
    return () => captured;
  }

  /**
   * [메인 그룹(자식 1, 자식 2), 다른 그룹(다른 자식)] 템플릿을 열어 편집 모드로 들어간다.
   * 바로 뒤가 그룹이어야 가드가 없을 때 메인 그룹이 다른 그룹 안으로 잘못 들어가 결함이 드러난다
   * (뒤가 일반 섹션이면 깊이 검증이 먼저 막는다).
   */
  async function openGroupTemplate(page: Page) {
    await setupTemplate(page, {
      sections: [
        createTemplateSection({
          key: 'grp1',
          type: 'group',
          label: '메인 그룹',
          children: [
            createTemplateSection({ key: 'child1', type: 'text', label: '자식 1' }),
            createTemplateSection({ key: 'child2', type: 'text', label: '자식 2' }),
          ],
        }),
        createTemplateSection({
          key: 'grp2',
          type: 'group',
          label: '다른 그룹',
          children: [createTemplateSection({ key: 'ochild', type: 'text', label: '다른 자식' })],
        }),
      ],
    });
    await page.goto('/ai-insights/templates/20');
    await expect(page.getByRole('heading', { name: '드래그 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.getByTestId('section-tree-item')).toHaveCount(5);
  }

  /**
   * fromLabel 행의 손잡이를 잡아 toLabel 행 위로 끌어 놓는다.
   * 놓기 전에 끌기 오버레이(끄는 행의 사본)가 떠 있는지 확인해, 끌기가 시작되지 않은 채 통과하지 않게 한다.
   */
  async function dragOnto(page: Page, fromLabel: string, toLabel: string) {
    const rows = page.getByTestId('section-tree-item');
    const from = rows.filter({ hasText: fromLabel }).first();
    const to = rows.filter({ hasText: toLabel }).first();
    await from.hover();
    const hb = await from.getByTestId('section-tree-handle').boundingBox();
    const tb = await to.boundingBox();
    if (!hb || !tb) throw new Error('드래그 대상 좌표를 구하지 못했다');
    const sx = hb.x + hb.width / 2;
    const sy = hb.y + hb.height / 2;
    const ty = tb.y + tb.height / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx, sy + (ty > sy ? 10 : -10), { steps: 3 });
    await page.mouse.move(sx, ty, { steps: 12 });
    // 끄는 중에는 오버레이 사본까지 같은 라벨의 행이 둘이다
    await expect(rows.filter({ hasText: fromLabel })).toHaveCount(2);
    await page.mouse.up();
  }

  test('ST-DND-WD1262: 펼친 그룹을 자기 하위 섹션 위로 끌어 놓아도 그룹과 하위가 남고 저장 payload 도 그대로다', async ({ authenticatedPage: page }) => {
    await openGroupTemplate(page);
    const getSaved = await capturePut(page);

    await dragOnto(page, '메인 그룹', '자식 1');

    await expect(page.getByTestId('section-tree-item')).toHaveCount(5);
    await expect(page.getByText('5개', { exact: true }).first()).toBeVisible();

    await page.getByRole('button', { name: '저장' }).click();
    await expect.poll(getSaved).toBeTruthy();
    expect(getSaved()).toMatchObject({
      sections: [
        { key: 'grp1', children: [{ key: 'child1' }, { key: 'child2' }] },
        { key: 'grp2', children: [{ key: 'ochild' }] },
      ],
    });
    expect(getSaved()?.sections).toHaveLength(2);
  });

  test('ST-DND-WD1262b: 대조 — 다른 그룹의 자식을 메인 그룹 자식 위로 끌면 메인 그룹 안으로 들어간다', async ({ authenticatedPage: page }) => {
    await openGroupTemplate(page);
    const getSaved = await capturePut(page);

    await dragOnto(page, '다른 자식', '자식 1');
    await expect(page.getByTestId('section-tree-item')).toHaveCount(5);

    await page.getByRole('button', { name: '저장' }).click();
    await expect.poll(getSaved).toBeTruthy();
    expect(getSaved()?.sections.map((s) => s.key)).toEqual(['grp1', 'grp2']);
    expect(getSaved()?.sections[0].children?.map((c) => c.key).sort()).toEqual(['child1', 'child2', 'ochild']);
    expect(getSaved()?.sections[1].children ?? []).toHaveLength(0);
  });
});
