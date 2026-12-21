import { createOntologyGraph } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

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
    // handleClose 의 초점 복원은 docked(≥768px) 분기에서만 동작한다 — 기본 뷰포트가 바뀌어도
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

    // 열기 "직전" 초점 요소의 흔적 — 닫은 뒤 이 값과 같아야 한다(브리프가 요구하는 열기 전 요소 단언).
    // body 로 떨어지면 tagName 은 BODY 가 되므로 이 비교만으로도 유실을 잡는다.
    const activeBefore = await page.evaluate(() => {
      const el = document.activeElement;
      return el ? `${el.tagName}:${(el.textContent ?? '').trim()}` : 'null';
    });

    // Enter 로 인스펙터를 연다 — 포커스가 든 버튼의 기본 동작(클릭)이라 초점은 그 항목에 남고,
    // 인스펙터가 닫혀 있던 동안의 focusin 기록(= 이 항목)이 트리거로 남는다.
    await page.keyboard.press('Enter');
    const drawer = page.getByTestId('node-detail-drawer');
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
