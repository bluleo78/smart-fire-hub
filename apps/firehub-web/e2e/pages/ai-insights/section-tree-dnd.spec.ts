/**
 * 섹션 트리 포인터 끌어 놓기 E2E — dnd-kit PointerSensor 가 실제 마우스 좌표로 움직이는 것은 happy-dom 이 재지 못해
 * 전부 `@input` 으로 남긴다(WD-1438). 섹션 추가·삭제·이름 바꾸기·접기는 vitest(SectionTreeBuilder.test.tsx)로 옮겼다.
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

  test('ST-DND-06: 위 섹션을 아래로 끌면 순서가 바뀐다 (WD-1257)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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

  test('ST-DND-07: 아래 섹션을 위로 끌면 순서가 바뀐다 (WD-1257)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openEditor(page, ['첫째', '둘째']);

    await dragItem(page, 1, 0);

    await expect.poll(() => readOrder(page)).toEqual(['둘째', '첫째']);
  });

  test('ST-DND-08: 손잡이 클릭만으로는 고른 섹션이 바뀌지 않는다 (WD-1260)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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

  test('ST-DND-WD1262: 펼친 그룹을 자기 하위 섹션 위로 끌어 놓아도 그룹과 하위가 남고 저장 payload 도 그대로다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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

  test('ST-DND-WD1262b: 대조 — 다른 그룹의 자식을 메인 그룹 자식 위로 끌면 메인 그룹 안으로 들어간다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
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

/**
 * 끌어 놓을 자리 고르기 — 그룹 앞·안·뒤 (WD-1261).
 * 대상 행 높이의 위치(0.12 앞 / 0.5 안 / 0.88 뒤)로 놓을 자리가 정해지고, 놓기 전에 표시가 보이며, 저장 본문이 그 자리를 따른다.
 */
test.describe('섹션 트리 — 놓을 자리 고르기 (WD-1261)', () => {
  type Saved = { sections: Array<{ key: string; children?: Array<{ key: string }> }> };

  /** 저장 PUT 본문을 잡는다. */
  async function capture(page: Page): Promise<() => Saved | undefined> {
    let captured: Saved | undefined;
    await page.route('**/api/v1/proactive/templates/20', async (route) => {
      if (route.request().method() === 'PUT') {
        captured = route.request().postDataJSON();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 20 }) });
      }
      return route.fallback();
    });
    return () => captured;
  }

  /** [요약, 지표 분석(핵심 지표, 상세 표), 권고 사항] 템플릿을 열어 편집 모드로 들어간다. */
  async function openMetricsTemplate(page: Page) {
    await setupTemplate(page, {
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
    await openEdit(page, 5);
  }

  async function openEdit(page: Page, count: number) {
    await page.goto('/ai-insights/templates/20');
    await expect(page.getByRole('heading', { name: '드래그 테스트 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.getByTestId('section-tree-item')).toHaveCount(count);
  }

  /** 라벨로 실제 행을 찾는다(끌기 오버레이 사본은 role=button 이 없어 제외된다). */
  function row(page: Page, label: string) {
    return page.locator('[data-testid="section-tree-item"][role="button"]').filter({ hasText: label });
  }

  /** 라벨 행 높이 위치의 y 좌표 */
  async function yAt(page: Page, label: string, fraction: number) {
    const box = await row(page, label).boundingBox();
    if (!box) throw new Error(`${label} 행 좌표를 구하지 못했다`);
    return box.y + box.height * fraction;
  }

  /** 손잡이를 잡고 대상 행 높이 × fraction 지점까지 끌되 놓지는 않는다(놓기 전 표시 단언용). */
  async function hold(page: Page, fromLabel: string, toLabel: string, fraction: number) {
    await row(page, fromLabel).hover();
    const hb = await row(page, fromLabel).getByTestId('section-tree-handle').boundingBox();
    if (!hb) throw new Error('손잡이 좌표를 구하지 못했다');
    const ty = await yAt(page, toLabel, fraction);
    const sx = hb.x + hb.width / 2;
    const sy = hb.y + hb.height / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx, sy + (ty > sy ? 10 : -10), { steps: 3 });
    await page.mouse.move(sx, ty, { steps: 12 });
    await expect(page.getByTestId('section-drop-announce')).not.toHaveText('');
  }

  /** 놓고 저장해 PUT 본문을 돌려준다. */
  async function releaseAndSave(page: Page, getSaved: () => Saved | undefined, released = false) {
    if (!released) await page.mouse.up();
    await expect(page.getByTestId('section-drop-announce')).toHaveText('');
    // dnd-kit PointerSensor 는 놓은 뒤 약 50ms 동안 캡처 단계 click 리스너(stopPropagation)를 남겨 둔다(handleEnd 의 setTimeout 50).
    // 그 안에 누른 「저장」 클릭은 삼켜지므로, 그 시간이 지날 때까지 확정적으로 기다린 뒤 한 번만 누른다.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect.poll(getSaved).toBeTruthy();
    return getSaved() as Saved;
  }

  /** 저장 본문을 key·children key 로 줄여 비교하기 쉽게 한다. */
  function shape(saved: Saved) {
    return saved.sections.map((s) => (s.children ? { key: s.key, children: s.children.map((c) => c.key) } : { key: s.key }));
  }

  test('요약을 지표 행 가운데로 끌면 지표 안 끝에 들어간다 (WD-1261)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openMetricsTemplate(page);
    const getSaved = await capture(page);

    await hold(page, '요약', '지표 분석', 0.5);
    await expect(row(page, '지표 분석')).toHaveAttribute('data-drop', 'inside');
    await expect(page.getByTestId('section-drop-line')).toHaveCount(0);

    const saved = await releaseAndSave(page, getSaved);
    expect(shape(saved)).toEqual([
      { key: 'metrics', children: ['kpi', 'table', 'summary'] },
      { key: 'reco' },
    ]);
  });

  test('요약을 지표 행 아래쪽으로 끌면 마지막 자식 뒤 루트 자리에 놓인다 (WD-1261)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openMetricsTemplate(page);
    const getSaved = await capture(page);

    await hold(page, '요약', '지표 분석', 0.88);
    const line = page.getByTestId('section-drop-line');
    await expect(line).toHaveCount(1);
    await expect(line).toHaveAttribute('data-depth', '0');
    await expect(line).toHaveAttribute('data-edge', 'bottom');
    // 줄은 그룹 행이 아니라 마지막 자식 「상세 표」 행 안에 그려진다
    await expect(row(page, '상세 표').getByTestId('section-drop-line')).toHaveCount(1);

    const saved = await releaseAndSave(page, getSaved);
    expect(shape(saved)).toEqual([
      { key: 'metrics', children: ['kpi', 'table'] },
      { key: 'summary' },
      { key: 'reco' },
    ]);
  });

  test('권고 사항을 지표 행 위쪽으로 끌면 지표 앞에 놓인다 (WD-1261)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openMetricsTemplate(page);
    const getSaved = await capture(page);

    await hold(page, '권고 사항', '지표 분석', 0.12);
    const line = page.getByTestId('section-drop-line');
    await expect(line).toHaveCount(1);
    await expect(line).toHaveAttribute('data-edge', 'top');
    await expect(line).toHaveAttribute('data-depth', '0');
    await expect(row(page, '지표 분석').getByTestId('section-drop-line')).toHaveCount(1);

    const saved = await releaseAndSave(page, getSaved);
    expect(shape(saved)).toEqual([
      { key: 'summary' },
      { key: 'reco' },
      { key: 'metrics', children: ['kpi', 'table'] },
    ]);
  });

  test('끄는 중에는 다른 행이 밀리지 않는다 (WD-1261)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openMetricsTemplate(page);
    const labels = ['핵심 지표', '상세 표', '권고 사항'];
    const before: number[] = [];
    for (const l of labels) before.push((await row(page, l).boundingBox())!.y);

    // 요약을 끌면서 지표 행 가운데(안)와 아래쪽(뒤)을 오가며 표시가 바뀌어도 행은 제자리다
    await hold(page, '요약', '지표 분석', 0.5);
    for (let i = 0; i < labels.length; i += 1) {
      const now = (await row(page, labels[i]).boundingBox())!.y;
      expect(Math.abs(now - before[i])).toBeLessThanOrEqual(1);
    }
    await page.mouse.up();
  });

  test('접힌 지표로 끌어 넣으면 접힌 채 끝에 들어가고, 빈 그룹에도 들어간다 (WD-1261)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openMetricsTemplate(page);
    const getSaved = await capture(page);

    await row(page, '지표 분석').getByRole('button', { name: '지표 분석 접기' }).click({ force: true });
    await expect(page.getByTestId('section-tree-item')).toHaveCount(3);

    await hold(page, '요약', '지표 분석', 0.5);
    await expect(row(page, '지표 분석')).toHaveAttribute('data-drop', 'inside');
    await page.mouse.up();

    // 접힌 채 유지되고(저장하면 편집이 끝나므로 저장 전에 본다) 요약은 지표 안으로 들어가 목록에서 사라진다
    await expect(page.getByRole('button', { name: '지표 분석 펼치기', exact: true })).toBeVisible();
    await expect(page.getByTestId('section-tree-item')).toHaveCount(2);
    const saved = await releaseAndSave(page, getSaved, true);
    expect(shape(saved)).toEqual([
      { key: 'metrics', children: ['kpi', 'table', 'summary'] },
      { key: 'reco' },
    ]);
  });

  test('빈 그룹 행 가운데로 끌면 그룹 안에 들어간다 (WD-1261)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      sections: [
        createTemplateSection({ key: 'a', type: 'text', label: '섹션 에이' }),
        createTemplateSection({ key: 'g', type: 'group', label: '빈 그룹', children: [] }),
        createTemplateSection({ key: 'b', type: 'text', label: '섹션 비' }),
      ],
    });
    await openEdit(page, 3);
    const getSaved = await capture(page);

    await hold(page, '섹션 에이', '빈 그룹', 0.5);
    await expect(row(page, '빈 그룹')).toHaveAttribute('data-drop', 'inside');
    const saved = await releaseAndSave(page, getSaved);
    expect(shape(saved)).toEqual([{ key: 'g', children: ['a'] }, { key: 'b' }]);
  });

  test('그룹을 다른 그룹 행으로 끌면 안으로는 못 들어가고 루트 앞뒤로만 놓인다 (WD-1261)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupTemplate(page, {
      sections: [
        createTemplateSection({
          key: 'g1',
          type: 'group',
          label: '그룹 하나',
          children: [createTemplateSection({ key: 'x', type: 'text', label: '엑스 섹션' })],
        }),
        createTemplateSection({
          key: 'g2',
          type: 'group',
          label: '그룹 둘',
          children: [createTemplateSection({ key: 'y', type: 'text', label: '와이 섹션' })],
        }),
      ],
    });
    await openEdit(page, 4);
    const getSaved = await capture(page);

    await hold(page, '그룹 하나', '그룹 둘', 0.5);
    await expect(page.locator('[data-drop="inside"]')).toHaveCount(0);
    await expect(page.getByTestId('section-drop-line')).toHaveAttribute('data-depth', '0');

    // 자식 「와이 섹션」 행 위쪽으로 옮겨도 그룹은 깊이 1 에 둘 수 없다
    const ty = await yAt(page, '와이 섹션', 0.12);
    const box = await row(page, '그룹 둘').boundingBox();
    await page.mouse.move(box!.x + 60, ty, { steps: 6 });
    await expect(page.locator('[data-testid="section-drop-line"][data-depth="1"]')).toHaveCount(0);

    // 그룹 둘 행 뒤쪽 자리로 옮겨 놓는다
    await page.mouse.move(box!.x + 60, await yAt(page, '와이 섹션', 0.88), { steps: 6 });
    const saved = await releaseAndSave(page, getSaved);
    expect(saved.sections.map((s) => s.key)).toEqual(['g2', 'g1']);
    expect(shape(saved)).toEqual([
      { key: 'g2', children: ['y'] },
      { key: 'g1', children: ['x'] },
    ]);
  });
});
