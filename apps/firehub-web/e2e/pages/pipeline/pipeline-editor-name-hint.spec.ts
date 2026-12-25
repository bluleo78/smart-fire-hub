import type { Page } from '@playwright/test';

import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantPipelinePermissions, setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';
import { expectValueNotTruncated } from '../../fixtures/table-layout';

/**
 * WD-812 — 파이프라인 에디터에서 이름이 비어 있을 때 이름 칸 아래 안내를 보이고 칸에 잇는다.
 * 640px 이상과 조회 모드의 머리글은 56px 한 줄이고, 640px 미만 편집 모드는 두 줄이다(WD-1966) — 첫 줄은 뒤로 가기·이름 칸,
 * 둘째 줄은 상태 줄(「미저장 변경사항」·안내)과 버튼.
 *
 * WD-1439: 안내 문구·필수 표시·저장 버튼 꺼짐·「저장 후 실행」은 vitest 로 옮겼다(src/pages/pipeline/PipelineEditorPage.basics.test.tsx).
 * 남긴 것은 머리글 높이·이름 칸 정렬·화면 안 위치 등 기하를 재는 시험(@layout)뿐이다.
 */
const HINT = '파이프라인 이름을 입력하세요.';

test.describe('파이프라인 에디터 이름 안내 (WD-812)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  async function mockNewEditor(page: Page) {
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [],
      page: 0,
      size: 1000,
      totalElements: 0,
      totalPages: 0,
    });
  }

  test('좁은 화면(375px)에서 가장 긴 상태여도 안내·버튼이 머리글 안에 있고 저장 버튼이 화면 안에 있다', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await mockNewEditor(page);
    await page.goto('/pipelines/new');

    // 공백만 넣어 「미저장 변경사항 · 안내」가 필수 표시와 함께 보이는 가장 긴 상태를 만든다
    const nameInput = page.getByRole('textbox', { name: '파이프라인 이름' });
    await nameInput.fill('   ');
    await expect(page.getByText(HINT)).toBeVisible();
    await expect(page.getByTestId('pipeline-name-required')).toBeVisible();

    const header = page.locator('header').filter({ has: nameInput });
    const box = await header.boundingBox();
    // 두 줄 머리글(WD-1966) — 높이는 고정이 아니므로 안내·버튼이 머리글 안쪽에 있는지로 넘침을 본다
    for (const name of ['취소', '저장']) {
      const buttonBox = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(buttonBox.y).toBeGreaterThanOrEqual(box!.y);
      expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(box!.y + box!.height - 1);
    }
    // 상태 줄(미저장 표시·안내)이 여러 줄로 접혀 머리글 밖으로 넘치지 않는다 — 한 줄로 말줄임한다
    const hintBox = await page.locator('#pipeline-name-hint').boundingBox();
    // 좁은 화면에서는 미저장 표시가 점(●)만 보이고 전체 문구는 sr-only 로 남는다 — 이름 칸 폭을 지키기 위해(WD-1224 후속)
    await expect(page.getByTestId('pipeline-dirty-dot')).toBeVisible();
    await expect(page.getByText('미저장 변경사항')).toHaveClass(/max-sm:sr-only/);
    // 안내는 최소 폭(3rem)을 지켜 0 폭으로 사라지지 않는다 — 이름이 빈 상태라 좁은 폭은 안내에 먼저 준다
    expect(hintBox!.width).toBeGreaterThanOrEqual(47);
    expect(hintBox!.height).toBeLessThanOrEqual(20);
    expect(hintBox!.y + hintBox!.height).toBeLessThanOrEqual(box!.y + box!.height);
    const saveBox = await page.getByRole('button', { name: '저장', exact: true }).boundingBox();
    expect(saveBox!.x + saveBox!.width).toBeLessThanOrEqual(375);

    // 이름을 넣어 안내가 사라지면(미저장만) 점이 잘리지 않고 다 보이며, 이름 칸은 첫 줄을 넉넉히(240px 이상) 쓴다(WD-1966)
    await nameInput.fill('확인 이름');
    await expect(page.getByText(HINT)).toBeHidden();
    const dot = page.getByTestId('pipeline-dirty-dot');
    const dotBox = (await dot.boundingBox())!;
    const statusBox = (await dot.locator('xpath=../..').boundingBox())!;
    expect(dotBox.x + dotBox.width).toBeLessThanOrEqual(statusBox.x + statusBox.width + 0.5);
    expect((await nameInput.boundingBox())!.width).toBeGreaterThanOrEqual(240);
  });

  // WD-1224 — 이름 칸이 같은 줄 버튼과 높이(36px)·세로 위치까지 맞는지 본다. 리뷰 후속: 예전엔 상태 줄(미저장·안내)이
  // 보이는 동안 이름 열이 통째로 가운데 정렬돼 이름 칸이 버튼보다 약 8px 위에 놓였다 — 높이만 보면 못 잡아 y 도 단언한다.
  async function expectNameAlignedWithSave(page: Page) {
    const nameInput = page.getByRole('textbox', { name: '파이프라인 이름' });
    const nameBox = (await nameInput.boundingBox())!;
    const saveBox = (await page.getByRole('button', { name: '저장', exact: true }).boundingBox())!;
    expect(Math.round(nameBox.height)).toBe(36);
    expect(Math.round(nameBox.height)).toBe(Math.round(saveBox.height));
    // 위쪽 선이 1px 안에서 같다 — 높이가 같으니 아래쪽 선·세로 가운데도 함께 맞는다
    expect(Math.abs(nameBox.y - saveBox.y)).toBeLessThanOrEqual(1);
    return { nameBox, saveBox };
  }

  test('편집 머리글: 저장된 파이프라인 수정 진입 직후 이름 칸이 저장 버튼과 높이·세로 위치가 같다 (WD-1224)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupPipelineEditorMocks(page, 1);
    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '파이프라인 이름' })).toBeVisible();
    // 손대지 않아 상태 줄이 없는 상태
    await expect(page.getByText('미저장 변경사항')).toHaveCount(0);
    await expectNameAlignedWithSave(page);
  });

  test('편집 머리글: 이름을 고쳐 「미저장 변경사항」이 보여도 이름 칸이 저장 버튼과 같은 줄에 맞는다 (WD-1224)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockNewEditor(page);
    await page.goto('/pipelines/new');
    await page.getByRole('textbox', { name: '파이프라인 이름' }).fill('새 파이프라인');
    await expect(page.getByText('미저장 변경사항')).toBeVisible();
    const { nameBox } = await expectNameAlignedWithSave(page);
    // 상태 줄은 이름 칸 오른쪽 같은 줄에 놓인다
    const dirtyBox = (await page.getByText('미저장 변경사항').boundingBox())!;
    expect(dirtyBox.x).toBeGreaterThanOrEqual(nameBox.x + nameBox.width);
    expect(dirtyBox.y).toBeGreaterThanOrEqual(nameBox.y);
    expect(dirtyBox.y + dirtyBox.height).toBeLessThanOrEqual(nameBox.y + nameBox.height);
  });

  test('편집 머리글(1440px): 가장 긴 상태에서도 이름 칸이 버튼과 맞고 상태 줄이 56px 머리글 안에 있다 (WD-1224)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockNewEditor(page);
    await page.goto('/pipelines/new');
    const nameInput = page.getByRole('textbox', { name: '파이프라인 이름' });
    // 공백만 넣어 「미저장 변경사항 · 안내」가 함께 보이는 가장 긴 상태를 만든다
    await nameInput.fill('   ');
    await expect(page.getByText(HINT)).toBeVisible();

    await expectNameAlignedWithSave(page);
    const header = page.locator('header').filter({ has: nameInput });
    const headerBox = (await header.boundingBox())!;
    const hintBox = (await page.locator('#pipeline-name-hint').boundingBox())!;
    // 머리글은 h-14 고정이라 높이 단언만으로는 넘침을 못 잡는다 — 아래 위치 단언이 실제 넘침 검사다
    expect(Math.round(headerBox.height)).toBe(56);
    // 상태 줄은 1px border-b 를 뺀 머리글 안쪽에 들어간다
    expect(hintBox.y).toBeGreaterThanOrEqual(headerBox.y);
    expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height - 1);
    // 저장 버튼은 화면 안에 남는다
    const saveBox = (await page.getByRole('button', { name: '저장', exact: true }).boundingBox())!;
    expect(saveBox.x + saveBox.width).toBeLessThanOrEqual(1440);
  });

  // WD-1966 — 640px 미만 편집 모드는 머리글이 두 줄이다. 첫 줄 = 뒤로 가기와 같은 높이 위치.
  const nameField = (page: Page) => page.getByRole('textbox', { name: '파이프라인 이름' });
  const headerOf = (page: Page) => page.locator('header').filter({ has: nameField(page) });
  const boxOfButton = async (page: Page, name: string) =>
    (await page.getByRole('button', { name, exact: true }).boundingBox())!;

  /** 이름 칸이 첫 줄(뒤로 가기 링크와 같은 y)에 있고 폭이 240px 이상인지 보고 그 상자를 돌려준다 */
  async function expectNameOnFirstRow(page: Page) {
    const back = (await page.getByRole('link', { name: '파이프라인 목록으로' }).boundingBox())!;
    const name = (await nameField(page).boundingBox())!;
    expect(Math.abs(name.y - back.y)).toBeLessThanOrEqual(1);
    expect(name.width).toBeGreaterThanOrEqual(240);
    return name;
  }

  /** 버튼들이 이름 칸 아래 같은 줄에 있고 화면 폭 안에 있는지 본다 */
  async function expectButtonsOnSecondRow(page: Page, names: string[], width: number) {
    const name = (await nameField(page).boundingBox())!;
    const boxes = [];
    for (const label of names) boxes.push(await boxOfButton(page, label));
    for (const box of boxes) {
      expect(box.y).toBeGreaterThanOrEqual(name.y + name.height);
      expect(Math.abs(box.y - boxes[0].y)).toBeLessThanOrEqual(1);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
  }

  for (const width of [390, 360]) {
    test(`새 파이프라인(${width}px): 이름 칸이 첫 줄을 쓰고 안내와 버튼은 둘째 줄에 놓인다 (WD-1966)`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockNewEditor(page);
      await page.goto('/pipelines/new');
      const nameInput = nameField(page);
      await expect(nameInput).toBeVisible();

      await expectNameOnFirstRow(page);
      // placeholder 가 잘리지 않는다 — 입력칸의 계산된 글꼴로 글자 폭을 재 안쪽 폭과 비교한다
      const placeholder = await nameInput.evaluate((el: HTMLInputElement) => {
        const style = getComputedStyle(el);
        const context = document.createElement('canvas').getContext('2d')!;
        context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        return {
          text: context.measureText(el.placeholder).width,
          inner: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        };
      });
      expect(placeholder.text).toBeLessThanOrEqual(placeholder.inner);

      await expectValueNotTruncated(page.locator('#pipeline-name-hint'));
      await expectButtonsOnSecondRow(page, ['취소', '저장'], width);
      const hintBox = (await page.locator('#pipeline-name-hint').boundingBox())!;
      const saveBox = await boxOfButton(page, '저장');
      expect(Math.abs(hintBox.y + hintBox.height / 2 - (saveBox.y + saveBox.height / 2))).toBeLessThanOrEqual(2);

      // 이름을 치거나 공백으로 바꿔도 머리글 높이가 그대로다
      const height = (await headerOf(page).boundingBox())!.height;
      await nameInput.fill('확인 이름');
      await expect(page.getByText(HINT)).toBeHidden();
      expect((await headerOf(page).boundingBox())!.height).toBe(height);
      await nameInput.fill('   ');
      await expect(page.getByText(HINT)).toBeVisible();
      expect((await headerOf(page).boundingBox())!.height).toBe(height);
      await expectValueNotTruncated(page.locator('#pipeline-name-hint'));
    });
  }

  test('저장된 파이프라인 수정(390px): 이름 칸이 첫 줄에서 포커스를 받고 실행·취소·저장이 둘째 줄에 놓인다 (WD-1966)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await setupPipelineEditorMocks(page, 1);
    await page.goto('/pipelines/1');
    await page.getByRole('button', { name: '수정', exact: true }).click();
    await expect(nameField(page)).toBeFocused();

    await expectNameOnFirstRow(page);
    await expectButtonsOnSecondRow(page, ['실행', '취소', '저장'], 390);

    // 가장 붐비는 상태 — 버튼 셋에 점(●)과 안내까지 함께 놓여도 안내가 잘리거나 버튼이 밀리지 않는다
    await nameField(page).fill('');
    await expectValueNotTruncated(page.locator('#pipeline-name-hint'));
    await expectButtonsOnSecondRow(page, ['실행', '취소', '저장'], 390);
  });

  test('가장 좁은 폭(320px): 안내는 말줄임돼도 버튼은 둘째 줄에 남는다 (WD-1966)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await mockNewEditor(page);
    await page.goto('/pipelines/new');
    await nameField(page).fill('   ');
    await expect(page.getByText(HINT)).toBeVisible();

    await expectButtonsOnSecondRow(page, ['취소', '저장'], 320);
    const hintBox = (await page.locator('#pipeline-name-hint').boundingBox())!;
    const headerBox = (await headerOf(page).boundingBox())!;
    expect(hintBox.width).toBeGreaterThanOrEqual(47);
    expect(hintBox.x + hintBox.width).toBeLessThanOrEqual((await boxOfButton(page, '취소')).x);
    expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height - 1);
  });

  test('한 줄 유지: 640px 편집 모드와 390px 조회 모드의 머리글은 56px 이다 (WD-1966)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 640, height: 800 });
    await mockNewEditor(page);
    await page.goto('/pipelines/new');
    await expect(nameField(page)).toBeVisible();
    expect(Math.round((await headerOf(page).boundingBox())!.height)).toBe(56);
    await expectNameAlignedWithSave(page);

    await page.setViewportSize({ width: 390, height: 800 });
    await setupPipelineEditorMocks(page, 1);
    await page.goto('/pipelines/1');
    const viewHeader = page.locator('header').filter({ has: page.getByRole('button', { name: '수정', exact: true }) });
    await expect(viewHeader).toBeVisible();
    expect(Math.round((await viewHeader.boundingBox())!.height)).toBe(56);
  });
});
