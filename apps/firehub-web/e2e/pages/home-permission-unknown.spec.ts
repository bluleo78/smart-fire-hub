import type { Page } from "@playwright/test";

import { mockApi } from "../fixtures/api-mock";
import { expect, test } from "../fixtures/auth.fixture";

/**
 * 홈 — 권한 조회가 실패해 권한을 「모름」일 때의 최근 실행 카드 (WD-1375).
 * 서버는 pipeline:read 가 없으면 /dashboard/stats 에서 실행을 빼고 보낸다(WD-272).
 * 따라서 권한을 몰라도 실행 데이터가 왔다면 권한이 있다는 뜻이므로 카드를 숨기지 않아야 한다.
 */
const FAIL = { message: "서버 오류" };
/** 건강 상태줄의 권한 실패 안내 문구 */
const PERM_FAIL_TEXT = "권한을 불러오지 못했습니다.";

/** 통계 응답 — 실행 목록만 테스트마다 바꾼다 */
function statsWith(recentExecutions: unknown[]) {
  return {
    totalDatasets: 10,
    sourceDatasets: 6,
    derivedDatasets: 4,
    totalPipelines: 5,
    activePipelines: 3,
    recentImports: [
      {
        id: 1,
        datasetName: "임포트 대상 데이터셋",
        fileName: "a.csv",
        status: "COMPLETED",
        createdAt: "2026-12-09T00:00:00Z",
      },
    ],
    recentExecutions,
  };
}

test.describe("홈 — 권한 조회 실패 + 최근 실행 (WD-1375)", () => {
  test("권한 조회 실패 + 통계에 실행이 있으면 최근 실행 카드가 보인다", async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, "GET", "/api/v1/auth/me/permissions", FAIL, { status: 500 });
    await mockApi(
      page,
      "GET",
      "/api/v1/dashboard/stats",
      statsWith([
        {
          id: 1,
          pipelineName: "권한모름 파이프라인",
          status: "COMPLETED",
          createdAt: "2026-12-09T00:00:00Z",
        },
      ]),
    );
    await page.goto("/");

    await expect(page.getByRole("heading", { name: "최근 실행" })).toBeVisible();
    await expect(page.getByText("권한모름 파이프라인")).toBeVisible();
  });

  test("권한 조회 실패 + 실행 없음이면 실행 카드가 없다", async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, "GET", "/api/v1/auth/me/permissions", FAIL, { status: 500 });
    await mockApi(page, "GET", "/api/v1/dashboard/stats", statsWith([]));
    await page.goto("/");

    await expect(page.getByRole("heading", { name: "최근 임포트" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "최근 실행" })).toHaveCount(0);
  });

  /** 권한 요청을 직접 가로채 호출 횟수를 세고, 횟수별로 응답을 정한다(mockApi 는 응답이 고정이라 못 쓴다) */
  async function routePermissions(
    page: Page,
    respond: (count: number) => { status: number; body: unknown; delayMs?: number },
  ) {
    const state = { count: 0 };
    await page.route(
      (url) => url.pathname === "/api/v1/auth/me/permissions",
      async (route) => {
        state.count += 1;
        const { status, body, delayMs } = respond(state.count);
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        await route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify(body),
        });
      },
    );
    return state;
  }

  const healthSection = (page: Page) =>
    page.getByRole("region", { name: "시스템 건강 상태" });

  test("권한 조회 실패면 건강 상태줄에 권한 안내와 다시 시도가 보인다", async ({
    authenticatedPage: page,
  }) => {
    // 권한 요청이 실제로 실패했음을 요청 횟수로도 확인한다
    const perm = await routePermissions(page, () => ({ status: 500, body: FAIL }));
    await page.goto("/");

    const health = healthSection(page);
    await expect(health.getByText(PERM_FAIL_TEXT)).toBeVisible();
    await expect(health.getByRole("button", { name: "다시 시도" })).toBeVisible();
    expect(perm.count).toBeGreaterThan(0);
  });

  test("다시 시도로 권한을 받으면 안내 대신 파이프라인 요약이 보인다", async ({
    authenticatedPage: page,
  }) => {
    // 첫 요청(들)은 실패, 재시도 클릭 이후의 요청부터 pipeline:read 포함 200
    let retried = false;
    const perm = await routePermissions(page, () =>
      retried
        ? { status: 200, body: ["pipeline:read"] }
        : { status: 500, body: FAIL },
    );
    await page.goto("/");

    const health = healthSection(page);
    await expect(health.getByText(PERM_FAIL_TEXT)).toBeVisible();
    const before = perm.count;
    retried = true;
    await health.getByRole("button", { name: "다시 시도" }).click();

    await expect(health.getByText(PERM_FAIL_TEXT)).toHaveCount(0);
    await expect(health.getByRole("button", { name: /파이프라인/ })).toBeVisible();
    expect(perm.count).toBeGreaterThan(before);
  });

  test("다시 시도가 또 실패하면 안내가 남는다", async ({ authenticatedPage: page }) => {
    let retried = false;
    await routePermissions(page, () =>
      retried ? { status: 500, body: FAIL, delayMs: 1500 } : { status: 500, body: FAIL },
    );
    await page.goto("/");

    const health = healthSection(page);
    await expect(health.getByText(PERM_FAIL_TEXT)).toBeVisible();
    retried = true;
    await health.getByRole("button", { name: "다시 시도" }).click();

    // 재조회 중에도 골격이 아니라 줄이 유지된다 — 다른 지표가 계속 보이고 버튼은 「다시 시도 중…」
    await expect(health.getByRole("button", { name: "다시 시도 중…" })).toBeVisible();
    await expect(health.getByRole("button", { name: /데이터셋/ })).toBeVisible();

    await expect(health.getByRole("button", { name: "다시 시도", exact: true })).toBeVisible();
    await expect(health.getByText(PERM_FAIL_TEXT)).toBeVisible();
  });

  test("권한 정상·pipeline:read 없음이면 안내가 없다", async ({ authenticatedPage: page }) => {
    await routePermissions(page, () => ({ status: 200, body: ["dataset:read"] }));
    await page.goto("/");

    const health = healthSection(page);
    await expect(health.getByRole("button", { name: /데이터셋/ })).toBeVisible();
    await expect(health.getByText(PERM_FAIL_TEXT)).toHaveCount(0);
    await expect(health.getByRole("button", { name: /파이프라인/ })).toHaveCount(0);
  });

  test("건강 상태 조회도 실패하면 시스템 상태 실패 안내만 보인다", async ({
    authenticatedPage: page,
  }) => {
    await routePermissions(page, () => ({ status: 500, body: FAIL }));
    await mockApi(page, "GET", "/api/v1/dashboard/health", FAIL, { status: 500 });
    await page.goto("/");

    const health = healthSection(page);
    await expect(health.getByText("시스템 상태를 불러오지 못했습니다.")).toBeVisible();
    await expect(health.getByText(PERM_FAIL_TEXT)).toHaveCount(0);
  });
});
