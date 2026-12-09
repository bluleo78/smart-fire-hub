import { mockApi } from "../fixtures/api-mock";
import { expect, test } from "../fixtures/auth.fixture";
import { grantPipelinePermissions } from "../fixtures/pipeline.fixture";

/**
 * 홈 — 조회 실패를 빈 상태로 보이지 않는다(WD-333).
 * 건강 상태·주의 필요·최근 대시보드·최근 데이터셋·활동 피드 조회가 서버 오류로 실패하면
 * 「0개」「없습니다. 만들기」 대신 카드마다 「…을 불러오지 못했습니다」와 「다시 시도」를 보이고,
 * 다시 시도하면 해당 조회를 다시 불러 정상 내용을 그리는지 확인한다.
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

  test("조회가 모두 실패하면 빈 상태·0개 대신 카드마다 실패 안내를 보이고 「모든 시스템 정상」을 말하지 않는다", async ({
    authenticatedPage: page,
  }) => {
    for (const path of FAILING_PATHS) {
      await mockApi(page, "GET", path, FAIL, { status: 500 });
    }
    await page.goto("/");

    await expect(
      page.getByText("시스템 상태를 불러오지 못했습니다."),
    ).toBeVisible();
    await expect(
      page.getByText("주의 필요 항목을 불러오지 못했습니다."),
    ).toBeVisible();
    await expect(
      page.getByText("대시보드를 불러오지 못했습니다."),
    ).toBeVisible();
    await expect(
      page.getByText("데이터셋을 불러오지 못했습니다."),
    ).toBeVisible();
    await expect(
      page.getByText("활동 내역을 불러오지 못했습니다."),
    ).toBeVisible();
    // WD-1337: 대시보드 통계 실패도 「최근 임포트·실행」 카드로 알린다
    await expect(
      page.getByText("최근 임포트·실행을 불러오지 못했습니다."),
    ).toBeVisible();

    // 비어 있다는 문구·0개·정상 표시는 없다
    await expect(page.getByText("대시보드가 없습니다.")).toHaveCount(0);
    await expect(page.getByText("데이터셋이 없습니다.")).toHaveCount(0);
    await expect(page.getByText("활동 내역이 없습니다.")).toHaveCount(0);
    await expect(page.getByText("모든 시스템 정상")).toHaveCount(0);
    await expect(
      page.getByRole("alert").filter({ hasText: "불러오지 못했습니다" }),
    ).toHaveCount(6);
  });

  test("실패한 최근 데이터셋 카드에서 「다시 시도」를 누르면 다시 불러와 목록을 보인다", async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, "GET", "/api/v1/datasets", FAIL, { status: 500 });
    await page.goto("/");

    const alert = page
      .getByRole("alert")
      .filter({ hasText: "데이터셋을 불러오지 못했습니다." });
    await expect(alert).toBeVisible();

    // 서버가 회복된 뒤 다시 시도 → 목록이 그려진다
    const retryCapture = await mockApi(
      page,
      "GET",
      "/api/v1/datasets",
      {
        content: [
          {
            id: 7,
            name: "복구된 데이터셋",
            tableName: "recovered",
            description: null,
            category: null,
            datasetType: "SOURCE",
            storageType: "TABLE",
            originType: "UPLOAD",
            createdAt: "2026-10-30T00:00:00Z",
            isFavorite: false,
            tags: [],
            status: "NONE",
            statusNote: null,
          },
        ],
        page: 0,
        size: 5,
        totalElements: 1,
        totalPages: 1,
      },
      { capture: true },
    );
    await alert.getByRole("button", { name: "다시 시도" }).click();
    await retryCapture.waitForRequest();
    await expect(page.getByText("복구된 데이터셋")).toBeVisible();
    await expect(alert).toHaveCount(0);
  });

  test("카드마다 「다시 시도」가 32×32px 이상이다 (WD-914)", async ({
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

  test("대시보드 통계만 실패하면 「최근 임포트·실행」 실패 카드 하나를 보이고, 다시 시도하면 최근 실행 카드를 그린다 (WD-1337)", async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, "GET", "/api/v1/dashboard/stats", FAIL, { status: 500 });
    await page.goto("/");

    // 실패 안내는 하나뿐이고 제목은 유지된다
    const alerts = page
      .getByRole("alert")
      .filter({ hasText: "불러오지 못했습니다" });
    await expect(alerts).toHaveCount(1);
    await expect(alerts).toHaveText(/최근 임포트·실행을 불러오지 못했습니다\./);
    await expect(
      page.getByRole("heading", { name: "최근 임포트·실행" }),
    ).toBeVisible();

    // 서버가 회복된 뒤 다시 시도 → 최근 실행 카드가 그려진다
    const retryCapture = await mockApi(
      page,
      "GET",
      "/api/v1/dashboard/stats",
      {
        totalDatasets: 10,
        sourceDatasets: 6,
        derivedDatasets: 4,
        totalPipelines: 5,
        activePipelines: 3,
        recentImports: [],
        recentExecutions: [
          {
            id: 1,
            pipelineName: "복구된 파이프라인",
            status: "COMPLETED",
            createdAt: "2026-12-09T00:00:00Z",
          },
        ],
      },
      { capture: true },
    );
    await alerts.getByRole("button", { name: "다시 시도" }).click();
    await retryCapture.waitForRequest();
    await expect(page.getByRole("heading", { name: "최근 실행" })).toBeVisible();
    await expect(page.getByText("복구된 파이프라인")).toBeVisible();
    await expect(alerts).toHaveCount(0);
  });
  test("권한을 늦게 받아도 권한 있는 사용자에게 「최근 임포트」만 말하는 실패 안내가 먼저 뜨지 않는다 (WD-1337)", async ({
    authenticatedPage: page,
  }) => {
    // 통계는 바로 실패하고 권한 응답은 테스트가 풀어 줄 때까지 붙잡는다 —
    // 권한을 모르는 동안 실패 카드를 그리면 문구가 바뀌며 낭독이 틀린다(고정 대기 대신 상태로 기다린다)
    let releasePermissions: () => void = () => {};
    const permissionsGate = new Promise<void>((resolve) => {
      releasePermissions = resolve;
    });
    await page.route("**/api/v1/auth/me/permissions", async (route) => {
      await permissionsGate;
      await route.fulfill({ json: ["pipeline:read", "pipeline:execute"] });
    });
    // 전역 재시도 정책(main.tsx — 1회 재시도)으로 통계는 두 번째 응답 뒤에야 실패 상태가 된다
    let statsCalls = 0;
    const statsFailedTwice = page.waitForResponse((res) => {
      if (!res.url().includes("/api/v1/dashboard/stats")) return false;
      statsCalls += 1;
      return statsCalls >= 2;
    });
    await mockApi(page, "GET", "/api/v1/dashboard/stats", FAIL, { status: 500 });
    await page.goto("/");

    // 권한을 받기 전 구간 — 통계가 실패 상태가 된 뒤에도 실패 카드가 없어야 한다.
    // 실패 상태는 화면에 다른 흔적이 없어, 두 번째 응답 뒤 그릴 틈(300ms)만 둔다
    await statsFailedTwice;
    await page.waitForTimeout(300);
    await expect(page.getByText("최근 임포트를 불러오지 못했습니다.")).toHaveCount(0);
    releasePermissions();

    // 권한을 받은 뒤 — 실행까지 말하는 안내 하나
    await expect(page.getByText("최근 임포트·실행을 불러오지 못했습니다.")).toBeVisible();
    await expect(page.getByText("최근 임포트를 불러오지 못했습니다.")).toHaveCount(0);
  });
});

// pipeline:read 권한이 없는 사용자 — 기본 fixture 는 권한이 비어 있으므로 grant 를 하지 않는다
test.describe("홈 — 통계 실패 안내, 파이프라인 권한 없음 (WD-1337)", () => {
  test("pipeline:read 가 없으면 실패 안내가 「최근 임포트」만 말한다 (WD-1337)", async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, "GET", "/api/v1/dashboard/stats", FAIL, { status: 500 });
    await page.goto("/");

    // 실패 카드는 권한을 안 뒤에만 그려지므로, 보이면 권한 판정이 끝난 상태다
    await expect(
      page.getByText("최근 임포트를 불러오지 못했습니다."),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "최근 임포트", exact: true })).toBeVisible();
    await expect(
      page.getByRole("alert").filter({ hasText: "불러오지 못했습니다" }),
    ).toHaveCount(1);
    await expect(
      page.getByText("최근 임포트·실행을 불러오지 못했습니다."),
    ).toHaveCount(0);
  });
});
