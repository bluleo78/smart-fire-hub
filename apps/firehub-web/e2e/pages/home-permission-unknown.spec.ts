import type { Page } from "@playwright/test";

import { expect, test } from "../fixtures/auth.fixture";

/**
 * 홈 — 권한 조회가 실패해 권한을 「모름」일 때의 건강 상태줄 키보드 초점 (WD-1375).
 * 최근 실행 카드·권한 안내·다시 시도 결과 문구는 vitest(src/pages/HomePage.test.tsx 의 「권한 조회 실패 + 최근 실행·건강 상태줄」)로
 * 옮겼다(WD-1440). 「다시 시도」 뒤 초점 이동·복원은 happy-dom 이 못 재 여기에 남긴다(@input).
 */
const FAIL = { message: "서버 오류" };
/** 건강 상태줄의 권한 실패 안내 문구 */
const PERM_FAIL_TEXT = "권한을 불러오지 못했습니다.";

/** 권한 요청을 직접 가로채 호출 횟수를 세고, 횟수별로 응답을 정한다(mockApi 는 응답이 고정이라 못 쓴다) */
async function routePermissions(
  page: Page,
  // gate — 시험이 정한 순간까지 응답을 붙잡아 둔다(고정 지연 대신, 느린 CI 에서도 순서가 흔들리지 않게)
  respond: (count: number) => { status: number; body: unknown; gate?: Promise<void> },
) {
  const state = { count: 0 };
  await page.route(
    (url) => url.pathname === "/api/v1/auth/me/permissions",
    async (route) => {
      state.count += 1;
      const { status, body, gate } = respond(state.count);
      if (gate) await gate;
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

test.describe("홈 — 권한 조회 실패 뒤 다시 시도의 초점 (WD-1375)", { tag: "@input" }, () => {
  test("다시 시도로 권한을 받으면 눌렀던 버튼 자리의 파이프라인 요약으로 초점이 옮겨간다", async ({
    authenticatedPage: page,
  }) => {
    let retried = false;
    await routePermissions(page, () =>
      retried
        ? { status: 200, body: ["pipeline:read"] }
        : { status: 500, body: FAIL },
    );
    await page.goto("/");

    const health = healthSection(page);
    await expect(health.getByText(PERM_FAIL_TEXT)).toBeVisible();
    retried = true;
    await health.getByRole("button", { name: "다시 시도" }).click();

    const summary = health.getByRole("button", { name: /파이프라인/ });
    await expect(summary).toBeVisible();
    // 눌렀던 「다시 시도」 버튼이 사라져도 키보드 초점이 body 로 떨어지지 않고 그 자리의 파이프라인 요약으로 옮겨간다
    await expect(summary).toBeFocused();
  });

  test("다시 시도로 받은 권한에 pipeline:read 가 없으면 초점이 건강 상태 영역으로 간다", async ({
    authenticatedPage: page,
  }) => {
    // 요약 버튼이 생기지 않는 경우에도 사라진 버튼 때문에 초점이 body 로 떨어지지 않아야 한다
    let retried = false;
    await routePermissions(page, () =>
      retried ? { status: 200, body: ["dataset:read"] } : { status: 500, body: FAIL },
    );
    await page.goto("/");

    const health = healthSection(page);
    await expect(health.getByText(PERM_FAIL_TEXT)).toBeVisible();
    retried = true;
    await health.getByRole("button", { name: "다시 시도" }).click();

    await expect(health.getByText(PERM_FAIL_TEXT)).toHaveCount(0);
    await expect(health).toBeFocused();
  });

  test("다시 시도 중 사용자가 다른 곳으로 초점을 옮기면 성공해도 초점을 가져가지 않는다", async ({
    authenticatedPage: page,
  }) => {
    // 느린 재조회 — 그사이 사용자가 다른 컨트롤로 옮긴 경우
    let retried = false;
    // 재조회 응답은 초점을 옮긴 뒤에 풀어 준다
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await routePermissions(page, () =>
      retried ? { status: 200, body: ["pipeline:read"], gate } : { status: 500, body: FAIL },
    );
    await page.goto("/");

    const health = healthSection(page);
    await expect(health.getByText(PERM_FAIL_TEXT)).toBeVisible();
    retried = true;
    await health.getByRole("button", { name: "다시 시도" }).click();
    await expect(health.getByRole("button", { name: "다시 시도 중…" })).toBeVisible();

    // 건강 상태 영역 밖의 컨트롤로 초점을 옮긴다(영역 바로 뒤에 시험용 버튼을 붙여 그리로 옮긴다)
    await health.evaluate((el) => {
      const outside = document.createElement("button");
      outside.textContent = "바깥 버튼";
      outside.id = "e2e-outside-focus";
      el.parentElement?.appendChild(outside);
      outside.focus();
    });
    const outside = page.locator("#e2e-outside-focus");
    await expect(outside).toBeFocused();
    release();

    const summary = health.getByRole("button", { name: /파이프라인/ });
    await expect(summary).toBeVisible();
    await expect(outside).toBeFocused();
  });
});
