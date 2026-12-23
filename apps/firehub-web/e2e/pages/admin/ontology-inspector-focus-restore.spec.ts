import type { Page } from '@playwright/test';

import { createOntologyGraph } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 공용 준비 단계(WD-1681·WD-1725) — 인스턴스 탭을 열고 키보드 대체 목록의 Building 항목에 초점을 둔다.
 * 인스펙터는 열지 않는다(여는 방식과 직전 초점 기록은 각 테스트의 몫).
 */
async function focusBuildingNodeItem(page: Page) {
  // 초점 복원·Esc 닫기는 docked(≥768px) 분기에서만 동작한다 — 기본 뷰포트가 바뀌어도
  // 좁은 화면 모달(Radix 경로)로 새는 것을 막으므로 폭을 명시해 둔다.
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupAdminAuth(page);
  await setupOntologyMocks(page);

  const graph = createOntologyGraph();
  const building = graph.nodes.find((n) => n.type === 'Building')!;
  const buildingIndex = graph.nodes.findIndex((n) => n.key === building.key);

  await page.goto('/knowledge-graph/explore');
  await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(graph.nodes.length));

  // 키보드 대체 목록에서 Building 항목까지 이동한다 — 필터가 없는 기본 상태라 목록 순서는
  // graph.nodes 와 같고(ontology.spec.ts 의 키보드 접근성 테스트와 같은 전제), roving tabIndex
  // 덕에 목록 안에서는 화살표로만 옮겨도 초점이 실제 버튼에 들어간다.
  const items = page.getByTestId('instance-graph-node-list').locator('[data-graph-item]');
  await items.first().focus();
  for (let i = 0; i < buildingIndex; i++) await page.keyboard.press('ArrowDown');
  const trigger = items.nth(buildingIndex);
  await expect(trigger).toBeFocused();

  return { drawer: page.getByTestId('node-detail-drawer'), trigger, building, firstNode: graph.nodes[0] };
}

/**
 * WD-1681 노드 인스펙터 닫기 — 초점 복원 회귀 시험.
 *
 * 결함: 넓은 화면의 도킹 인스펙터(docked aside)를 「닫기」로 닫으면 닫기 버튼 자신이 DOM에서
 * 사라지며 초점이 <body>로 떨어졌다 — 키보드 사용자는 열기 직전의 자리(노드 목록 항목)를 잃었다.
 * 수정(1586a8433): NodeDetailDrawer 는 인스펙터가 닫혀 있는 동안 focusin 으로 마지막 초점 요소를
 * 기억해 두고, 닫기 경로를 모은 handleClose 가 docked(≥768px)에서만 onClose() 뒤 그 요소로 초점을
 * 되돌린다(좁은 화면 모달은 Radix 자체 복원에 맡긴다 — 이중 이동 없음).
 *
 * 재현 경로(이슈 본문 그대로): 인스턴스 탭에서 키보드로 노드 항목에 진입 → Enter 로 인스펙터 열기 →
 * 「닫기」에 초점 → Enter → 초점이 열기 직전 항목으로 돌아와야 한다(실패 조건: activeElement = body).
 *
 * 포커스 이동·복원은 happy-dom 이 재지 못하는 영역이라 「테스트 종류 판정」 표에 따라 @input E2E 로 남긴다.
 * 모킹은 기존 admin fixture(page.route)로만 하고 백엔드는 쓰지 않는다.
 */
test.describe('노드 인스펙터 닫기 초점 복원 (WD-1681)', { tag: ['@input'] }, () => {
  test('도킹 인스펙터를 「닫기」 키보드로 닫으면 초점이 열기 직전의 노드 목록 항목으로 복원된다', async ({
    authenticatedPage: page,
  }) => {
    const { drawer, trigger, building } = await focusBuildingNodeItem(page);

    // 열기 "직전" 초점 요소의 흔적 — 닫은 뒤 이 값과 같아야 한다(브리프가 요구하는 열기 전 요소 단언).
    // body 로 떨어지면 tagName 은 BODY 가 되므로 이 비교만으로도 유실을 잡는다.
    const activeBefore = await page.evaluate(() => {
      const el = document.activeElement;
      return el ? `${el.tagName}:${(el.textContent ?? '').trim()}` : 'null';
    });

    // Enter 로 인스펙터를 연다 — 포커스가 든 버튼의 기본 동작(클릭)이라 초점은 그 항목에 남고,
    // 인스펙터가 닫혀 있던 동안의 focusin 기록(= 이 항목)이 트리거로 남는다.
    await page.keyboard.press('Enter');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText(building.name)).toBeVisible();

    // 「닫기」에 초점을 준 뒤 Enter — 이슈 재현 경로 그대로. 인스펙터가 열려 있는 동안에는 focusin
    // 리스너가 떼어져 있어, 이 순간의 초점 이동이 트리거 기록을 「닫기」로 덮어쓰지 않는다.
    const closeButton = drawer.getByRole('button', { name: '닫기' });
    await closeButton.focus();
    await expect(closeButton).toBeFocused();
    await page.keyboard.press('Enter');

    // 인스펙터가 실제로 닫힌 뒤에 초점을 단언한다 — 닫히기 전이면 아직 「닫기」가 초점이라 오해 소지.
    await expect(drawer).toHaveCount(0);

    // 단언 1(핵심): 초점이 열기 직전과 "같은 목록 요소"로 돌아와야 한다. 고치기 전에는 닫기 버튼이
    // DOM에서 빠지며 초점이 <body>로 떨어져 이 단언이 FAIL 이어야 한다.
    await expect(trigger).toBeFocused();

    // 단언 2(브리프 최소선): activeElement 가 document.body 가 아니어야 한다(#328 계열 키보드 초점 유실).
    const isBody = await page.evaluate(() => document.activeElement === document.body);
    expect(isBody, '닫기 후 초점이 body 로 떨어졌다').toBe(false);

    // 단언 3: 열기 전과 같은 요소임을 문자열로도 함께 본다 — identity 단언이 깨졌을 때 실제 자리가
    // 어딘지 실패 메시지에서 바로 보이게 하기 위함(브리프의 activeElement 문자열 단언 대응).
    const activeAfter = await page.evaluate(() => {
      const el = document.activeElement;
      return el ? `${el.tagName}:${(el.textContent ?? '').trim()}` : 'null';
    });
    expect(activeAfter).toBe(activeBefore);
  });
});

/**
 * WD-1725 노드 인스펙터 Esc 닫기 회귀 시험.
 *
 * 결함: 도움말은 「Esc — 다이얼로그/패널 닫기」를 약속하는데 도킹 인스펙터는 Esc 에 반응하지 않았다.
 * 실제 브라우저의 키 전달·초점 이동과 Radix 대화상자와의 Esc 순서는 happy-dom 이 재지 못해 @input E2E 로 남긴다.
 */
test.describe('노드 인스펙터 Esc 닫기 (WD-1725)', { tag: ['@input'] }, () => {
  test('노드 항목에 초점이 있는 채 Esc 로 닫히고 초점이 그 항목에 남는다', async ({
    authenticatedPage: page,
  }) => {
    const { drawer, trigger } = await focusBuildingNodeItem(page);
    await page.keyboard.press('Enter');
    await expect(drawer).toBeVisible();
    await expect(trigger).toBeFocused();

    await page.keyboard.press('Escape');

    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('「닫기」에 초점이 있는 채 Esc 로 닫히면 초점이 노드 항목으로 돌아간다', async ({
    authenticatedPage: page,
  }) => {
    const { drawer, trigger } = await focusBuildingNodeItem(page);
    await page.keyboard.press('Enter');
    await expect(drawer).toBeVisible();
    const closeButton = drawer.getByRole('button', { name: '닫기' });
    await closeButton.focus();
    await expect(closeButton).toBeFocused();

    await page.keyboard.press('Escape');

    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('다른 노드 항목으로 옮겨 연 뒤 Esc 로 닫으면 초점이 처음 항목으로 튀지 않고 지금 항목에 남는다', async ({
    authenticatedPage: page,
  }) => {
    const { drawer, trigger, building, firstNode } = await focusBuildingNodeItem(page);
    await page.keyboard.press('Enter');
    await expect(drawer.getByText(building.key, { exact: true })).toBeVisible();

    // 인스펙터를 연 채 목록의 다른 항목으로 옮겨 그 노드를 연다.
    await page.keyboard.press('Home');
    const other = page.getByTestId('instance-graph-node-list').locator('[data-graph-item]').first();
    await expect(other).toBeFocused();
    await expect(trigger).not.toBeFocused();
    await page.keyboard.press('Enter');
    // 둘째 Enter 로 인스펙터가 정말 첫 항목으로 바뀌었는지 본다. 첫 항목의 이름은 Building 의 관계 목록에도 나와
    // 바뀌지 않아도 보이므로, 지금 연 노드에만 나오는 키로 확인한다.
    await expect(drawer.getByText(firstNode.key, { exact: true })).toBeVisible();
    await expect(drawer.getByText(building.key, { exact: true })).toHaveCount(0);

    await page.keyboard.press('Escape');

    await expect(drawer).toHaveCount(0);
    await expect(other).toBeFocused();
  });

  test('단축키 도움말이 떠 있으면 Esc 는 도움말만 닫고, 다음 Esc 가 인스펙터를 닫는다', async ({
    authenticatedPage: page,
  }) => {
    const { drawer, trigger } = await focusBuildingNodeItem(page);
    await page.keyboard.press('Enter');
    await expect(drawer).toBeVisible();

    await page.keyboard.press('?');
    const help = page.getByRole('dialog', { name: '키보드 단축키' });
    await expect(help).toBeVisible();

    // 첫 Esc 는 위에 뜬 도움말의 몫 — 소비된 Esc 로 인스펙터까지 닫히면 안 된다.
    await page.keyboard.press('Escape');
    await expect(help).toHaveCount(0);
    await expect(drawer).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

/**
 * WD-1732 인스펙터를 연 채 목록에서 다른 노드를 연 뒤 닫기.
 *
 * 결함: 초점 복원 자리가 인스펙터가 닫혀 있는 동안에만 기록돼, 연 채 다른 노드를 열고 닫으면 초점이 처음 노드 항목으로 갔다.
 * 실제 키보드 이동·초점 복원을 재야 해 @input E2E 로 남긴다.
 */
test.describe('인스펙터를 연 채 노드를 바꾼 뒤 닫기 초점 (WD-1732)', { tag: ['@input'] }, () => {
  // Building 을 연 뒤, 연 채 목록 첫 항목의 노드로 바꿔 열고 「닫기」에 초점을 둔다.
  async function switchNodeAndFocusClose(page: Page) {
    const { drawer, trigger } = await focusBuildingNodeItem(page);
    await page.keyboard.press('Enter');
    await expect(drawer).toBeVisible();

    await page.keyboard.press('Home');
    const other = page.getByTestId('instance-graph-node-list').locator('[data-graph-item]').first();
    await expect(other).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(drawer.getByText('강남구 오피스텔 화재(2026-03-02)')).toBeVisible();

    const closeButton = drawer.getByRole('button', { name: '닫기' });
    await closeButton.focus();
    await expect(closeButton).toBeFocused();
    return { drawer, trigger, other };
  }

  // Building 을 연 뒤 패널 안 관계 버튼으로 스프링클러설비 노드로 옮긴다.
  async function openAndFollowRelation(page: Page) {
    const { drawer, trigger } = await focusBuildingNodeItem(page);
    await page.keyboard.press('Enter');
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: '스프링클러설비' }).focus();
    await page.keyboard.press('Enter');
    await expect(drawer.getByText('equipment-1', { exact: true })).toBeVisible();
    return { drawer, trigger };
  }

  for (const [label, key] of [
    ['「닫기」를 Enter 로 눌러', 'Enter'],
    ['Esc 로', 'Escape'],
  ] as const) {
    test(`${label} 닫으면 초점이 마지막으로 연 노드 항목으로 간다`, async ({ authenticatedPage: page }) => {
      const { drawer, trigger, other } = await switchNodeAndFocusClose(page);

      await page.keyboard.press(key);

      await expect(drawer).toHaveCount(0);
      await expect(other).toBeFocused();
      await expect(trigger).not.toBeFocused();
    });
  }

  test('관계 버튼으로 노드를 옮겨도 초점이 body 로 떨어지지 않고, 닫으면 처음 연 항목으로 간다', async ({
    authenticatedPage: page,
  }) => {
    const { drawer, trigger } = await openAndFollowRelation(page);
    await expect(drawer).toBeFocused();

    const closeButton = drawer.getByRole('button', { name: '닫기' });
    await closeButton.focus();
    await page.keyboard.press('Enter');

    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('관계 버튼으로 옮겨 온 노드를 목록에서 다시 열고 닫으면 초점이 그 항목에 있다', async ({
    authenticatedPage: page,
  }) => {
    const { drawer, trigger } = await openAndFollowRelation(page);

    // 인스펙터가 이미 보이는 노드의 목록 항목에서 Enter — 보이는 노드는 그대로지만 돌아갈 자리는 이 항목이 된다.
    const equipmentItem = page
      .getByTestId('instance-graph-node-list')
      .locator('[data-graph-item]')
      .filter({ hasText: '스프링클러설비' });
    await equipmentItem.focus();
    await page.keyboard.press('Enter');

    await drawer.getByRole('button', { name: '닫기' }).focus();
    await page.keyboard.press('Enter');

    await expect(drawer).toHaveCount(0);
    await expect(equipmentItem).toBeFocused();
    await expect(trigger).not.toBeFocused();
  });
});
