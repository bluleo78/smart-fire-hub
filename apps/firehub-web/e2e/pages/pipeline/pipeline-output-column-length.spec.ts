import type { Page } from "@playwright/test";

import { mockApi } from "../../fixtures/api-mock";
import { expect, test } from "../../fixtures/auth.fixture";
import { expectTrashHitTarget } from '../../fixtures/hit-target';
import { clickToolbarAddStep, grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

/**
 * 파이프라인 스텝 출력 컬럼 추가 버튼·휴지통 크기 E2E (@layout, WD-1018·WD-1023)
 *
 * 출력 컬럼명 63자 상한(WD-95)·Python stdout 안내(WD-210)는 vitest 로 옮겼다(WD-1439) —
 * src/pages/pipeline/PipelineEditorPage.step-config.test.tsx. 여기에는 happy-dom 이 재지 못하는
 * computed style·클릭 영역 크기(기하)만 남는다.
 */

/** 새 파이프라인 편집기를 열고 스텝 하나를 추가한 뒤 스텝 타입을 고른다. */
async function openNewStep(page: Page, stepTypeLabel: string) {
  await mockApi(page, "GET", "/api/v1/datasets", {
    content: [],
    page: 0,
    size: 1000,
    totalElements: 0,
    totalPages: 0,
  });
  await mockApi(page, "GET", "/api/v1/api-connections/selectable", []);

  await page.goto("/pipelines/new");
  await clickToolbarAddStep(page);
  await expect(page.locator("#step-name")).toBeVisible({ timeout: 10000 });

  const typeSelect = page.getByRole("combobox").first();
  await typeSelect.click();
  await page.getByRole("option", { name: stepTypeLabel, exact: true }).click();
}

test.describe("파이프라인 출력 컬럼 영역 크기", { tag: "@layout" }, () => {
  // 추가·삭제·생성 경로·실행·수정 버튼은 권한이 있을 때만 보인다(WD-219) — 기본 인증 fixture 는 권한이 비어 있어 모든 파이프라인 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  /**
   * WD-1018: Python 스텝 「출력 컬럼 추가」 버튼은 size="sm" 기본 높이(h-8=32px)를 따른다.
   * 예전엔 h-7 덮어쓰기로 28px 였다 — 다시 덮어쓰면 이 시험이 28 로 실패한다.
   */
  test("Python 출력 컬럼 추가 버튼 높이가 32px 이다 (WD-1018)", async ({
    authenticatedPage: page,
  }) => {
    await openNewStep(page, "Python");
    const btn = page.getByRole("button", { name: "출력 컬럼 추가" });
    // 다시 시도하는 단언으로 잰다 — 첫 렌더 직후 한 번 읽은 boundingBox 가 흔들리지 않게(내보내기 시험과 같은 방식)
    await expect(btn).toHaveCSS("height", "32px");
  });

  test("Python 출력 컬럼 줄 삭제 휴지통이 32×32 이상이다 (WD-1023)", async ({
    authenticatedPage: page,
  }) => {
    await openNewStep(page, "Python");
    await page.getByRole("button", { name: "출력 컬럼 추가" }).click();
    await expectTrashHitTarget(page.locator("#python-col-name-0").locator("xpath=../.."));
  });

  test("AI 분류 출력 컬럼 줄 삭제 휴지통이 32×32 이상이다 (WD-1023)", async ({
    authenticatedPage: page,
  }) => {
    await openNewStep(page, "AI 분류");
    await page.getByRole("button", { name: "컬럼 추가", exact: true }).click();
    await expectTrashHitTarget(page.getByPlaceholder("column_name").first().locator("xpath=../.."));
  });
});
