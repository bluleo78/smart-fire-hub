import { mockApi } from "../fixtures/api-mock";
import { expect, test } from "../fixtures/auth.fixture";
import { grantPipelinePermissions } from "../fixtures/pipeline.fixture";

/**
 * 홈 — 조회 실패를 빈 상태로 보이지 않는다(WD-333).
 * 실패 안내 문구·다시 시도 동작·권한 조건은 vitest(src/pages/HomePage.test.tsx 의 「조회 실패를 빈 상태로 보이지 않는다」)로 옮겼다(WD-1440).
 * 여기에는 버튼 크기 측정(@layout)과 오프라인 전환(@platform)처럼 happy-dom 이 못 하는 것만 남는다.
 */
const FAIL = { message: "서버 오류" };
const FAILING_PATHS = [
  "/api/v1/dashboard/health",
  "/api/v1/dashboard/attention",
  "/api/v1/dashboard/activity",
  "/api/v1/analytics/dashboards",
  "/api/v1/datasets",
  "/api/v1/dashboard/stats",
] as const;

test.describe("홈 — 조회 실패 안내 (WD-333)", () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page, ["pipeline:read", "pipeline:execute"]);
  });

  test("카드마다 「다시 시도」가 32×32px 이상이다 (WD-914)", { tag: "@layout" }, async ({
    authenticatedPage: page,
  }) => {
    for (const path of FAILING_PATHS) {
      await mockApi(page, "GET", path, FAIL, { status: 500 });
    }
    await page.goto("/");

    // 실패 안내(role=alert) 안의 「다시 시도」만 잰다
    const retryButtons = page
      .getByRole("alert")
      .filter({ hasText: "불러오지 못했습니다" })
      .getByRole("button", { name: "다시 시도" });
    await expect(retryButtons).toHaveCount(6);

    // 여섯 버튼을 모두 잰 뒤 한 번에 단언한다 — 실패하면 모든 버튼의 크기가 메시지에 남는다 (최소 32px = sm 규칙 h-8)
    const boxes = await Promise.all(
      (await retryButtons.all()).map((button) => button.boundingBox()),
    );
    const sizes = boxes.map((box, i) => `${i}: ${box?.width}x${box?.height}`).join(", ");
    for (const box of boxes) {
      expect(box?.height ?? 0, `버튼 크기 (${sizes})`).toBeGreaterThanOrEqual(32);
      expect(box?.width ?? 0, `버튼 크기 (${sizes})`).toBeGreaterThanOrEqual(32);
    }
  });

  test("오프라인에서 다시 시도해도 실패 카드가 사라지지 않고 버튼이 진행 중으로 남는다 (WD-1337)", { tag: "@platform" }, async ({
    authenticatedPage: page,
    context,
  }) => {
    await mockApi(page, "GET", "/api/v1/dashboard/stats", FAIL, { status: 500 });
    await page.goto("/");
    const alert = page
      .getByRole("alert")
      .filter({ hasText: "최근 임포트·실행을 불러오지 못했습니다." });
    await expect(alert).toHaveCount(1);

    // 연결이 끊긴 채 누르면 재조회가 멈춰(paused) 기다린다 — isFetching 은 거짓이어도 카드·진행 표시는 유지돼야 한다
    await context.setOffline(true);
    await alert.getByRole("button", { name: "다시 시도" }).click();
    const pendingButton = alert.getByRole("button", { name: "다시 시도 중…" });
    await expect(pendingButton).toBeVisible();
    await expect(pendingButton).toHaveAttribute("aria-disabled", "true");
    await expect(alert).toHaveCount(1);
    await context.setOffline(false);
  });
});
