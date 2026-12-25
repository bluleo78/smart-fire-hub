/**
 * 파이프라인 캔버스 — 노드 키보드 조작 (WD-1046)
 *
 * 노드에 초점을 두고 Enter/Space 를 누르면 마우스 클릭과 같이 스텝 설정(수정 모드)·
 * 실행 결과(보기 모드) 패널이 열려야 한다. xyflow 는 Enter/Space 에서 내부 선택만 하고
 * onNodeClick 을 부르지 않아 키보드 사용자가 스텝 설정에 닿지 못했다.
 * 설정을 연 스텝은 화살표(5px)·Shift+화살표(20px)로 옮기고 한국어 이동 알림이 나온다.
 */
import type { Locator, Page } from '@playwright/test';

import {
  createExecutionDetail,
  createPipelineDetail,
  createStep,
  createStepExecution,
} from '../../factories/pipeline.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectWithin, expectWrapped } from '../../fixtures/long-name-layout';
import { expectNoHorizontalOverflow, LONG_UNBROKEN_NAME } from '../../fixtures/long-unbroken-name';
import {
  expectStepPanelSettled,
  grantPipelinePermissions,
  setupPipelineEditorMocks,
} from '../../fixtures/pipeline.fixture';

/** 이름으로 스텝 노드를 찾는다 */
function stepNode(page: Page, name: string) {
  return page.locator('.react-flow__node').filter({ hasText: name });
}

/** 노드의 현재 좌표 — style.transform 의 translate(Xpx, Ypx) 를 읽는다 */
async function nodeXY(node: Locator) {
  const transform = (await node.evaluate((el) => (el as HTMLElement).style.transform)) ?? '';
  const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(transform);
  if (!m) throw new Error(`translate 를 읽지 못함: ${transform}`);
  return { x: Number(m[1]), y: Number(m[2]) };
}

/** 픽스처 파이프라인(「데이터 추출」→「데이터 변환」)을 수정 모드로 연다 */
async function gotoEditMode(page: Page) {
  await page.goto('/pipelines/1');
  await page.getByRole('button', { name: '수정' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
}

test.describe('파이프라인 캔버스 — 노드 Enter/Space (WD-1046)', { tag: ['@input', '@layout'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await setupPipelineEditorMocks(page, 1);
  });

  test('수정 모드에서 노드에 초점을 두고 Enter 를 누르면 그 스텝 설정 패널이 열린다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    await expect(page.locator('#step-name')).toHaveCount(0);

    await stepNode(page, '데이터 변환').focus();
    await page.keyboard.press('Enter');

    await expect(page.locator('#step-name')).toHaveValue('데이터 변환');
  });

  test('Space 로도 열리고 페이지가 스크롤되지 않는다', async ({ authenticatedPage: page }) => {
    // 문서가 실제로 스크롤 가능해야 scrollY 비교가 의미 있다 — 뷰포트를 낮춰 먼저 확인한다
    await page.setViewportSize({ width: 1280, height: 400 });
    await gotoEditMode(page);
    await page.evaluate(() => {
      const spacer = document.createElement('div');
      spacer.style.height = '2000px';
      document.body.appendChild(spacer);
    });
    expect(
      await page.evaluate(() => document.scrollingElement!.scrollHeight > window.innerHeight),
    ).toBe(true);
    const before = await page.evaluate(() => window.scrollY);

    await stepNode(page, '데이터 변환').focus();
    await page.keyboard.press('Space');

    await expect(page.locator('#step-name')).toHaveValue('데이터 변환');
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  });

  test('보기 모드에서 Enter 를 누르면 실행 결과 패널이 열린다', async ({ authenticatedPage: page }) => {
    // 실행 결과 패널은 실행 상세(보기 모드)에서만 있다 — 마우스 클릭 때와 같이 「스텝: <이름>」 상세가 열린다
    await mockApi(
      page,
      'GET',
      '/api/v1/pipelines/1/executions/1',
      createExecutionDetail({
        id: 1,
        pipelineId: 1,
        status: 'COMPLETED',
        stepExecutions: [
          createStepExecution({ id: 1, stepName: '데이터 추출', status: 'COMPLETED', outputRows: 100 }),
          createStepExecution({ id: 2, stepId: 2, stepName: '데이터 변환', status: 'COMPLETED', outputRows: 95 }),
        ],
      }),
    );
    await page.goto('/pipelines/1/executions/1');
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    await expect(page.getByText('실행 정보')).toBeVisible();
    await expect(page.getByText('스텝: 데이터 변환')).toHaveCount(0);

    await stepNode(page, '데이터 변환').focus();
    await page.keyboard.press('Enter');

    await expect(page.getByText('스텝: 데이터 변환')).toBeVisible();
  });

  test('개요 보기 모드에서 Enter 를 누르면 읽기 전용 스텝 정보가 열린다', async ({ authenticatedPage: page }) => {
    // 「수정」 을 누르지 않은 개요 — 마우스로 노드를 누를 때와 같이 읽기 전용 설정 패널이 그 스텝을 보여 준다
    await page.goto('/pipelines/1');
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect(page.locator('#step-name')).toHaveCount(0);

    await stepNode(page, '데이터 변환').focus();
    await page.keyboard.press('Enter');

    await expect(page.locator('#step-name')).toHaveValue('데이터 변환');
    await expect(page.locator('#step-name')).toBeDisabled();
  });

  test('노드 안 「다음 스텝 추가」 버튼에서 Enter 는 패널을 열지 않고 스텝만 추가한다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    await expect(page.locator('.react-flow__node')).toHaveCount(2);

    await stepNode(page, '데이터 변환').getByRole('button', { name: '다음 스텝 추가' }).focus();
    await page.keyboard.press('Enter');

    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    // 새 스텝이 선택되어 패널이 열려도 그 패널은 「데이터 변환」 의 것이 아니다
    await expect(page.locator('#step-name')).not.toHaveValue('데이터 변환');
  });

  test('설정을 연 스텝은 화살표로 5px, Shift+화살표로 20px 움직이고 알림이 한국어로 나온다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    const node = stepNode(page, '데이터 변환');
    await node.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#step-name')).toHaveValue('데이터 변환');
    const p0 = await nodeXY(node);

    await page.keyboard.press('ArrowRight');
    await expect.poll(() => nodeXY(node)).toEqual({ x: p0.x + 5, y: p0.y });
    await expect(page.getByTestId('canvas-move-announcement')).toHaveText(
      `「데이터 변환」 스텝을 오른쪽(으)로 옮겼습니다 (가로 ${Math.round(p0.x + 5)}, 세로 ${Math.round(p0.y)})`,
    );

    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(() => nodeXY(node)).toEqual({ x: p0.x + 5, y: p0.y + 20 });
    await expect(page.getByTestId('canvas-move-announcement')).toContainText('아래(으)로');
  });

  test('이름 없는 스텝을 옮기면 「스텝 #3」 으로 알린다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    // 「데이터 변환」 뒤에 이름 없는 새 스텝(3번째)을 추가한다 — 추가된 스텝이 선택된다
    await stepNode(page, '데이터 변환').getByRole('button', { name: '다음 스텝 추가' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    const third = page.locator('.react-flow__node').nth(2);
    // 새 노드는 xyflow 가 크기를 재기 전까지 숨겨져(visibility: hidden) 있어 그 사이의 focus() 는 조용히 무시된다 —
    // 그러면 Enter·화살표가 노드에 가지 않으므로 보일 때까지 기다린다(WD-2019)
    await expect(third).toBeVisible();

    await third.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowRight');

    await expect(page.getByTestId('canvas-move-announcement')).toHaveText(
      /^「스텝 #3」 스텝을 오른쪽\(으\)로 옮겼습니다 \(가로 -?\d+, 세로 -?\d+\)$/,
    );
  });

  test('옮긴 위치는 다른 노드를 고른 뒤에도 유지된다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    const node = stepNode(page, '데이터 변환');
    await node.focus();
    await page.keyboard.press('Enter');
    const p0 = await nodeXY(node);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => nodeXY(node)).toEqual({ x: p0.x + 5, y: p0.y });

    // 「데이터 변환」 노드 설명에도 「데이터 추출」 이 들어 있어 이름 필터 대신 첫 노드(데이터 추출)를 쓴다
    await page.locator('.react-flow__node').first().click();
    await expect(page.locator('#step-name')).toHaveValue('데이터 추출');

    expect(await nodeXY(node)).toEqual({ x: p0.x + 5, y: p0.y });
  });

  test('설정 패널 입력칸에서 화살표를 눌러도 노드는 움직이지 않는다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    const node = stepNode(page, '데이터 변환');
    await node.focus();
    await page.keyboard.press('Enter');
    const p0 = await nodeXY(node);

    await page.locator('#step-name').click();
    await page.keyboard.press('ArrowLeft');

    expect(await nodeXY(node)).toEqual(p0);
    await expect(page.getByTestId('canvas-move-announcement')).toBeEmpty();
  });

  test('보기 모드에서는 화살표로 움직이지 않는다', async ({ authenticatedPage: page }) => {
    await page.goto('/pipelines/1');
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    const node = stepNode(page, '데이터 변환');
    const p0 = await nodeXY(node);

    await node.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#step-name')).toHaveValue('데이터 변환');
    await page.keyboard.press('ArrowRight');

    expect(await nodeXY(node)).toEqual(p0);
    await expect(page.getByTestId('canvas-move-announcement')).toBeEmpty();
  });

  test('설정을 연 스텝이 있을 때 다른 스텝을 끌면 끈 스텝만 움직인다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    const first = page.locator('.react-flow__node').nth(0);
    const second = page.locator('.react-flow__node').nth(1);
    // 첫 노드를 눌러 설정을 연다 — 그 스텝이 선택 상태가 된다
    await first.click();
    await expect(page.locator('#step-name')).toHaveValue('데이터 추출');
    const a0 = await nodeXY(first);
    const b0 = await nodeXY(second);

    const box = (await second.getByText('데이터 변환').first().boundingBox())!;
    const sx = box.x + box.width / 2;
    const sy = box.y + box.height / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + 60, sy + 40, { steps: 5 });
    await page.mouse.up();

    expect((await nodeXY(second)).x - b0.x).toBeGreaterThan(40);
    expect(await nodeXY(first)).toEqual(a0);
    // 다른 상태 변경(빈 곳 클릭) 뒤에도 첫 노드는 그대로
    await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
    expect(await nodeXY(first)).toEqual(a0);
  });

  test('마우스로 끌면 위치가 남고 이동 알림은 없다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    const node = stepNode(page, '데이터 변환');
    const p0 = await nodeXY(node);
    const box = (await node.getByText('데이터 변환').first().boundingBox())!;
    const sx = box.x + box.width / 2;
    const sy = box.y + box.height / 2;

    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + 60, sy + 40, { steps: 5 });
    await page.mouse.up();

    const p1 = await nodeXY(node);
    // 정확한 거리는 줌과, 누르는 순간 설정 패널이 열려 캔버스 폭이 줄어드는 영향을 받아 값을 못 박지 않는다 —
    // 끈 방향으로 눈에 띄게 움직여 남았는지를 본다
    expect(p1.x - p0.x).toBeGreaterThan(40);
    expect(p1.y - p0.y).toBeGreaterThan(25);
    await page.locator('.react-flow__node').first().click();
    expect(await nodeXY(node)).toEqual(p1);
    await expect(page.getByTestId('canvas-move-announcement')).toBeEmpty();
  });
});

/** 「데이터 변환」 글자 가운데를 눌러 (+80, +50) 만큼 끈다 — 마우스는 누른 채로 둔다(놓기는 호출한 쪽에서) */
async function pressAndDragBy80x50(page: Page, node: Locator) {
  const grab = (await node.getByText('데이터 변환').first().boundingBox())!;
  const sx = grab.x + grab.width / 2;
  const sy = grab.y + grab.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + 80, sy + 50, { steps: 5 });
}

test.describe('WD-1057 끄는 동안 노드가 포인터를 따라간다', { tag: ['@input', '@layout'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await setupPipelineEditorMocks(page, 1);
  });

  test('끄는 도중 노드가 포인터를 따라 움직이고 놓은 위치가 남는다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    const node = stepNode(page, '데이터 변환');
    const p0 = await nodeXY(node);
    const box0 = (await node.boundingBox())!;
    const edgePath = page.locator('.react-flow__edge path').first();
    const d0 = await edgePath.getAttribute('d');
    await pressAndDragBy80x50(page, node);

    // 놓기 전 — 연결선도 끈 노드를 따라 다시 그려져야 한다
    expect(await edgePath.getAttribute('d')).not.toBe(d0);
    // 놓기 전 — 화면상 노드가 이미 포인터를 따라와 있어야 한다
    const boxMid = (await node.boundingBox())!;
    expect(boxMid.x - box0.x).toBeGreaterThan(60);
    expect(boxMid.y - box0.y).toBeGreaterThan(30);

    await page.mouse.up();
    const boxEnd = (await node.boundingBox())!;
    expect(Math.abs(boxEnd.x - boxMid.x)).toBeLessThanOrEqual(5);
    expect(Math.abs(boxEnd.y - boxMid.y)).toBeLessThanOrEqual(5);
    // 놓은 위치가 편집 상태(steps)에 저장돼 다른 상태 변경 뒤에도 남는다.
    // (위치는 PUT 본문에 실리지 않는 화면 상태라 저장 요청 대신 재렌더 뒤 위치로 확인한다)
    const p1 = await nodeXY(node);
    expect(p1.x - p0.x).toBeGreaterThan(40);
    await page.locator('.react-flow__node').first().click();
    expect(await nodeXY(node)).toEqual(p1);
  });

  test('끈 노드는 놓은 뒤 화살표 이동이 그대로 반영된다(덮어쓰기 잔재 없음)', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    const node = stepNode(page, '데이터 변환');
    await pressAndDragBy80x50(page, node);
    await page.mouse.up();
    const p1 = await nodeXY(node);

    // 끈 노드에 설정을 열고 화살표 — 위치가 5px 움직여야 한다
    await node.click();
    await expect(page.locator('#step-name')).toHaveValue('데이터 변환');
    await node.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await nodeXY(node)).x).toBe(p1.x + 5);
  });

  test('설정을 연 스텝은 다른 스텝을 끄는 도중에도 움직이지 않는다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    // 「데이터 추출」을 눌러 설정을 연다(selected) — 이 스텝이 함께 끌리거나 덮어쓰기 잔재로 움직이면 안 된다
    const opened = page.locator('.react-flow__node').nth(0);
    await opened.click();
    await expect(page.locator('#step-name')).toHaveValue('데이터 추출');
    const a0 = (await opened.boundingBox())!;

    const other = page.locator('.react-flow__node').nth(1);
    const b0 = (await other.boundingBox())!;
    await pressAndDragBy80x50(page, other);

    const aMid = (await opened.boundingBox())!;
    const bMid = (await other.boundingBox())!;
    expect(bMid.x - b0.x).toBeGreaterThan(60);
    expect(Math.abs(aMid.x - a0.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(aMid.y - a0.y)).toBeLessThanOrEqual(1);

    await page.mouse.up();
    const aEnd = (await opened.boundingBox())!;
    expect(Math.abs(aEnd.x - a0.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(aEnd.y - a0.y)).toBeLessThanOrEqual(1);
  });
});

/** 「데이터 변환」 노드에 초점을 두고 Enter 로 설정 패널을 연다 — 선행 스텝 칸과 알림 자리를 돌려준다 */
async function openTransformPanelByKeyboard(page: Page) {
  await stepNode(page, '데이터 변환').focus();
  await page.keyboard.press('Enter');
  await expectStepPanelSettled(page);
  const panel = page.getByTestId('step-config-panel');
  return {
    addUpstream: panel.getByRole('combobox', { name: '선행 스텝 추가', exact: true }),
    notice: panel.getByRole('status'),
  };
}

test.describe('선행 스텝 추가 (WD-1950)', { tag: ['@input', '@layout'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await setupPipelineEditorMocks(page, 1);
  });

  test('키보드만으로 연결선을 끊고 설정 패널에서 다시 잇는다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    await page.locator('.react-flow__edge').first().focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.react-flow__edge.selected')).toHaveCount(1);
    await page.keyboard.press('Delete');
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);

    const { addUpstream, notice } = await openTransformPanelByKeyboard(page);
    await addUpstream.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('option', { name: '#1 데이터 추출' })).toBeVisible();
    await page.keyboard.press('Enter');

    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect(addUpstream).toBeFocused();
    await expect(notice).toHaveText('「데이터 추출」 연결됨');

    // 캔버스에서 그 연결을 다시 끊으면 「연결됨」이 사실과 달라지므로 알림이 비워진다
    await page.locator('.react-flow__edge').first().focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Delete');
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);
    await expect(notice).toBeEmpty();
  });

  test('키보드만으로 두 갈래를 한 스텝으로 모은다', async ({ authenticatedPage: page }) => {
    const base = createPipelineDetail({ id: 1 });
    // 연결되지 않은 스텝을 하나 더한다 — 뒤에 등록한 모킹이 앞선다
    await mockApi(page, 'GET', '/api/v1/pipelines/1', {
      ...base,
      steps: [...base.steps, createStep({ id: 3, name: '병렬 추출', stepOrder: 2 })],
    });
    await gotoEditMode(page);
    const { addUpstream, notice } = await openTransformPanelByKeyboard(page);

    // 이미 이어진 #1 을 끊고 #1·#3 을 잇달아 고른다 — 고른 뒤 초점이 칸에 남아 Enter 로 바로 다시 열린다
    await page.getByRole('button', { name: '데이터 추출 연결 끊기' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);
    for (const [option, name, edges] of [
      ['#1 데이터 추출', '데이터 추출', 1],
      ['#3 병렬 추출', '병렬 추출', 2],
    ] as const) {
      await expect(addUpstream).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('option', { name: option })).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(page.locator('.react-flow__edge')).toHaveCount(edges);
      await expect(notice).toHaveText(`「${name}」 연결됨`);
    }
  });

  test('패널의 연결 끊기 버튼을 Enter 로 누르면 초점이 칸으로 간다', async ({ authenticatedPage: page }) => {
    await gotoEditMode(page);
    const { addUpstream, notice } = await openTransformPanelByKeyboard(page);

    await page.getByRole('button', { name: '데이터 추출 연결 끊기' }).focus();
    await page.keyboard.press('Enter');

    await expect(page.locator('.react-flow__edge')).toHaveCount(0);
    await expect(addUpstream).toBeFocused();
    await expect(notice).toHaveText('「데이터 추출」 연결 끊김');
  });

  test('폭 390px 에서 긴 이름의 후보가 화면 밖으로 나가지 않는다', async ({ authenticatedPage: page }) => {
    const longName = LONG_UNBROKEN_NAME.slice(0, 60);
    const base = createPipelineDetail({ id: 1 });
    // 연결되지 않은 긴 이름 스텝을 하나 더해 「데이터 변환」 의 후보로 만든다 — 뒤에 등록한 모킹이 앞선다
    await mockApi(page, 'GET', '/api/v1/pipelines/1', {
      ...base,
      steps: [...base.steps, createStep({ id: 3, name: longName, stepOrder: 2 })],
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoEditMode(page);
    const { addUpstream } = await openTransformPanelByKeyboard(page);

    await addUpstream.focus();
    await page.keyboard.press('Enter');
    const popup = page.getByRole('dialog', { name: '선행 스텝 추가 검색' });
    const option = popup.getByRole('option', { name: `#3 ${longName}` });
    await expect(option).toBeVisible();
    // 열림 애니메이션(축소 상태)에서 재면 실제보다 좁게 나와 거짓 통과한다
    await popup.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

    for (const [target, label] of [
      [addUpstream, '선행 스텝 추가 칸'],
      [popup, '후보 팝업'],
    ] as const) {
      const box = (await target.boundingBox())!;
      expect(box.x, `${label} 왼쪽 끝`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${label} 오른쪽 끝`).toBeLessThanOrEqual(390);
    }
    await expectWrapped(popup.getByRole('listbox'));
    // 긴 이름은 항목에서 한 줄 말줄임(…) — 말줄임표는 넘친 글자를 직접 담은 block 상자에만 붙으므로 그 조건까지 본다
    const ellipsis = await option.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        display: style.display,
        whiteSpace: style.whiteSpace,
        overflowX: style.overflowX,
        textOverflow: style.textOverflow,
        ownsText: Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.length > 0),
        clipped: el.scrollWidth > el.clientWidth,
      };
    });
    expect(ellipsis).toEqual({
      display: 'block',
      whiteSpace: 'nowrap',
      overflowX: 'hidden',
      textOverflow: 'ellipsis',
      ownsText: true,
      clipped: true,
    });
    await expectWithin(option, popup);
    await expectNoHorizontalOverflow(page, { checkMain: false });
  });
});
