import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantPipelinePermissions, setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';

/**
 * WD-812 — 파이프라인 에디터에서 이름이 비어 있을 때 이름 칸 아래 안내를 보이고 칸에 잇는다.
 * 머리글(56px)이 넘치지 않게 한 줄에 그린다 — 편집 중이면 「미저장 변경사항」 뒤에 안내를 함께, 아니면 해당하는 것만 보인다.
 *
 * WD-1439: 안내 문구·필수 표시·저장 버튼 꺼짐·「저장 후 실행」은 vitest 로 옮겼다(src/pages/pipeline/PipelineEditorPage.basics.test.tsx).
 * 남긴 것은 머리글 높이·이름 칸 정렬·화면 안 위치 등 기하를 재는 시험(@layout)뿐이다.
 */
const HINT = '파이프라인 이름을 입력하세요.';

test.describe('파이프라인 에디터 이름 안내 (WD-812)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  async function mockNewEditor(page: import('@playwright/test').Page) {
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [],
      page: 0,
      size: 1000,
      totalElements: 0,
      totalPages: 0,
    });
  }

  test('좁은 화면(375px)에서 가장 긴 상태여도 머리글은 56px 이고 저장 버튼이 화면 안에 있다', async ({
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
    expect(Math.round(box!.height)).toBe(56);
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

    // 이름을 넣어 안내가 사라지면(미저장만) 점이 잘리지 않고 다 보이며, 이름 칸이 쓸 만한 폭(64px 이상)을 얻는다(WD-1224 후속)
    await nameInput.fill('확인 이름');
    await expect(page.getByText(HINT)).toBeHidden();
    const dot = page.getByTestId('pipeline-dirty-dot');
    const dotBox = (await dot.boundingBox())!;
    const statusBox = (await dot.locator('xpath=../..').boundingBox())!;
    expect(dotBox.x + dotBox.width).toBeLessThanOrEqual(statusBox.x + statusBox.width + 0.5);
    expect((await nameInput.boundingBox())!.width).toBeGreaterThanOrEqual(64);
  });

  // WD-1224 — 이름 칸이 같은 줄 버튼과 높이(36px)·세로 위치까지 맞는지 본다. 리뷰 후속: 예전엔 상태 줄(미저장·안내)이
  // 보이는 동안 이름 열이 통째로 가운데 정렬돼 이름 칸이 버튼보다 약 8px 위에 놓였다 — 높이만 보면 못 잡아 y 도 단언한다.
  async function expectNameAlignedWithSave(page: import('@playwright/test').Page) {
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

  for (const width of [1440, 375]) {
    test(`편집 머리글(${width}px): 가장 긴 상태에서도 이름 칸이 버튼과 맞고 상태 줄이 56px 머리글 안에 있다 (WD-1224)`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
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
      expect(saveBox.x + saveBox.width).toBeLessThanOrEqual(width);
    });
  }
});
