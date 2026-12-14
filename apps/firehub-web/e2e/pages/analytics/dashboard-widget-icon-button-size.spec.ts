import type { Locator, Page } from "@playwright/test";

import { setupDashboardEditorMocks } from "../../fixtures/analytics.fixture";
import { expect, test } from "../../fixtures/auth.fixture";

/** 보이는 버튼은 24x24 로 두고(배경·포커스 링), 누르는 영역만 사방 4px 넓힌 32x32 가이드 §2.12 값 */
const HIT = 32;
const PAD = 4;

/** 대시보드를 열어 첫 위젯과 두 버튼 로케이터를 돌려준다(edit 이면 편집 모드로 전환). */
async function openWidget(page: Page, edit = false) {
  await setupDashboardEditorMocks(page, 1);
  await page.goto("/analytics/dashboards/1");
  await expect(page.getByText("테스트 차트", { exact: true })).toBeVisible();
  if (edit) await page.getByRole("button", { name: "편집" }).click();
  const item = page.locator(".react-grid-item", { hasText: "테스트 차트" });
  const toggle = item.getByRole("button", { name: "표로 보기" });
  const refresh = item.getByRole("button", { name: /새로고침/ });
  await expect(toggle).toBeVisible();
  await expect(refresh).toBeVisible();
  return { item, toggle, refresh };
}

/** 상자가 멈출 때까지(격자 전환·레이아웃 이동 중 측정 방지) 기다렸다가 상자를 돌려준다. */
async function settledBox(loc: Locator) {
  let prev = "";
  await expect
    .poll(async () => {
      const b = await loc.boundingBox();
      const cur = b ? [b.x, b.y, b.width, b.height].map(Math.round).join(",") : "none";
      const same = cur === prev;
      prev = cur;
      return same && cur !== "none";
    })
    .toBe(true);
  return (await loc.boundingBox())!;
}

/**
 * 보이는 상자 사방 4px(=32x32) 가장자리 1px 안쪽 한가운데에서 그 버튼이 눌리는지 히트 테스트한다.
 * 상자 크기만으로는 눌리는 영역이 32x32 인지 알 수 없다.
 */
async function expectHitArea32(page: Page, btn: Locator, label: string) {
  const box = await settledBox(btn);
  expect(box.width + PAD * 2).toBe(HIT);
  expect(box.height + PAD * 2).toBe(HIT);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const points: [number, number][] = [
    [cx, box.y - PAD + 1],
    [cx, box.y + box.height + PAD - 1],
    [box.x - PAD + 1, cy],
    [box.x + box.width + PAD - 1, cy],
  ];
  for (const [x, y] of points) {
    const hit = await page.evaluate(
      ([px, py]) => {
        const el = document.elementFromPoint(px, py);
        // 버튼이 아니면 어떤 요소가 가로챘는지 실패 메시지에 남긴다
        return el?.closest("button")?.getAttribute("aria-label") ?? "없음:" + (el?.outerHTML.slice(0, 80) ?? "null");
      },
      [x, y],
    );
    expect(hit, label + " (" + Math.round(x) + "," + Math.round(y) + ")").toContain(label);
  }
}

/**
 * 대시보드 위젯 카드 아이콘 버튼 크기(WD-1218).
 * 「표로 보기」·「새로고침」 버튼이 24x24 라 가이드 §2.12(클릭 타깃 32x32)에 못 미쳤다.
 * 보이는 버튼(배경·포커스 링)은 24x24 그대로 두고 가상 요소로 누르는 영역만 32x32 로 키운다 —
 * 줄 높이는 그대로, 구분선·본문과 겹치지 않고, 카드(overflow-hidden)에 포커스 링이 잘리지 않아야 한다.
 */
test.describe("대시보드 위젯 카드 — 아이콘 버튼 크기 (WD-1218)", { tag: '@layout' }, () => {
  test("누르는 영역이 32x32 이고 줄 높이는 늘지 않으며 본문과 겹치지 않는다 (WD-1218)", async ({
    authenticatedPage: page,
  }) => {
    const { item, toggle, refresh } = await openWidget(page);

    await expectHitArea32(page, toggle, "표로 보기");
    await expectHitArea32(page, refresh, "새로고침");

    // 머리줄 높이는 제목 줄과 같아야 하고(음수 여백이 빠지면 24px), 바닥줄은 위 여백 4px + 버튼 줄 16px
    const title = await settledBox(item.getByRole("heading", { level: 2 }));
    const headerRow = await settledBox(toggle.locator(".."));
    expect(headerRow.height).toBeLessThanOrEqual(title.height + 0.5);
    const bar = await settledBox(refresh.locator(".."));
    expect(bar.height).toBeLessThanOrEqual(20.5);

    // 누르는 영역(보이는 상자 ±4px)이 본문(CardContent)과 겹치지 않는다 — 겹치면 본문 가장자리 클릭·호버를 가져간다
    const content = await settledBox(item.locator('[data-slot="card-content"]'));
    const tb = await settledBox(toggle);
    const rb = await settledBox(refresh);
    expect(tb.y + tb.height + PAD).toBeLessThanOrEqual(content.y + 0.5);
    expect(rb.y - PAD).toBeGreaterThanOrEqual(content.y + content.height - 0.5);
  });

  // 편집 모드: 머리줄이 이동·제거 버튼 때문에 32px 이고 우하단 크기 조절 핸들이 카드 안쪽을 덮는다 — 두 버튼이 여전히 눌려야 한다
  test("편집 모드에서도 누르는 영역이 32x32 이고 크기 조절 핸들과 겹치지 않는다 (WD-1218)", async ({
    authenticatedPage: page,
  }) => {
    const { item, toggle, refresh } = await openWidget(page, true);
    await expectHitArea32(page, toggle, "표로 보기");
    await expectHitArea32(page, refresh, "새로고침");

    const handle = await settledBox(item.locator(".react-resizable-handle-se"));
    const rb = await settledBox(refresh);
    // 새로고침의 누르는 영역 아래 끝이 핸들 윗선 위에 있다(핸들이 위에 그려져 가장자리를 가져가지 않게)
    expect(rb.y + rb.height + PAD).toBeLessThanOrEqual(handle.y + 0.5);
  });
});
