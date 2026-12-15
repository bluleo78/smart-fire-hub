import type { Page } from '@playwright/test';

import { createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { waitFrames, waitTwoFrames } from '../../fixtures/frames';
import { grantPipelinePermissions, setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';
import { markReusedPageDirty } from '../../fixtures/reuse-app';

/**
 * 연결선 가운데 아이콘 버튼(「+」·「연결 끊기」) 키보드 회귀 (WD-1009).
 * 버튼에서 누른 Enter/Space 가 EdgeWrapper.onKeyDown 까지 번져 다른 연결선 선택을 바꾸던 문제를 막는다.
 */

// 3 스텝 체인: 추출 -> 변환 -> 적재 (연결선 2개)
async function openEditor(page: Page) {
  await setupPipelineEditorMocks(page, 1);
  await mockApi(
    page,
    'GET',
    '/api/v1/pipelines/1',
    createPipelineDetail({
      steps: [
        createStep(),
        createStep({ id: 2, name: '데이터 변환', stepOrder: 1, dependsOnStepNames: ['데이터 추출'] }),
        createStep({ id: 3, name: '데이터 적재', stepOrder: 2, dependsOnStepNames: ['데이터 변환'] }),
      ],
    }),
  );
  await page.goto('/pipelines/1');
  await page.getByRole('button', { name: '수정' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
}

// 설정 패널이 새로 고른 스텝을 따라잡을 때까지 기다린다(WD-1374) — 지연 렌더(WD-1292)가 끝나면 패널 영역의 aria-busy 가 풀리고
// 선택된 새 스텝의 이름 입력이 보인다(새 스텝의 이름은 비어 있어 값으로는 가를 수 없다 — aria-busy 해제가 「패널이 선택 스텝을 그렸다」는 신호다).
// 따라잡은 뒤에는 그 커밋의 이름 입력 초점 효과(passive effect)가 비워지도록 두 프레임을 더 둔다 — 시간 추측이 아니라 이미 따라잡은 뒤의 여유다.
async function waitForPanelCaughtUp(page: Page) {
  await expect(page.getByTestId('step-config-panel-region')).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('#step-name')).toBeVisible();
  await waitTwoFrames(page);
}

const edge = (page: Page, i: number) => page.locator('.react-flow__edge').nth(i);
const plus = (page: Page, i: number) => edge(page, i).getByRole('button', { name: '스텝 삽입' });
const cut = (page: Page, i: number) => edge(page, i).getByRole('button', { name: '연결 끊기' });

// xyflow 기본 multiSelectionKeyCode: 맥은 Meta, 그 밖은 Control
async function multiKey(page: Page): Promise<'Meta' | 'Control'> {
  const isMac = await page.evaluate(() => /Mac|iPhone|iPad/i.test(navigator.userAgent));
  return isMac ? 'Meta' : 'Control';
}

// 다중 선택 키를 누른 채 연결선 i 를 클릭해 선택에 더한다.
// 맥 호스트에서 Control+마우스는 click 대신 contextmenu 가 되므로 click 이벤트를 직접 보낸다
// (xyflow 의 다중 선택 상태는 키 눌림만 보고, 이벤트의 ctrlKey 는 보지 않는다).
async function addEdgeToSelection(page: Page, i: number) {
  const key = await multiKey(page);
  await page.keyboard.down(key);
  await edge(page, i).locator('.react-flow__edge-path').dispatchEvent('click');
  await page.keyboard.up(key);
}

// 연결선을 키보드(Enter)로 선택한다
async function selectEdge(page: Page, i: number) {
  await edge(page, i).focus();
  await page.keyboard.press('Enter');
  await expect(edge(page, i)).toHaveClass(/selected/);
}

/** 지금 그려진 노드들의 data-id 목록을 그대로 읽는다 — 전/후를 비교해 새로 생긴 노드를 확정하는 데 쓴다(WD-1034) */
async function nodeDataIds(page: Page): Promise<string[]> {
  return page
    .locator('.react-flow__node')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-id') ?? ''));
}

/**
 * 연결선 data-id(`${sourceTempId}-${targetTempId}`)에서 source tempId 를 뽑는다(WD-1034).
 * tempId 는 팩토리가 아니라 편집기의 generateId() — `crypto.randomUUID()`(하이픈 포함)로 만들어지므로
 * `split('-')[0]` 은 UUID 첫 조각만 남겨 source 가 아니다. DOM 에 있는 노드 id 중
 * data-id 를 앞뒤로 나눠 둘 다 실제 노드인 쌍을 찾아 source 를 확정한다.
 */
async function edgeSourceId(page: Page, i: number): Promise<string> {
  const edgeId = (await edge(page, i).getAttribute('data-id')) ?? '';
  const nodeIds = await nodeDataIds(page);
  return (
    nodeIds.find((id) => edgeId.startsWith(`${id}-`) && nodeIds.includes(edgeId.slice(id.length + 1))) ?? ''
  );
}

/**
 * 키의 브라우저 기본 동작(버튼 click 합성)만 막는다 — 전파는 막지 않는다.
 * 삽입·끊기가 일어나면 선택이 비워져 최종 상태로 전/후를 가를 수 없으므로, 동작을 없애고 선택 처리만 남긴다.
 * Enter 는 keydown, Space 는 keyup 에서 click 이 합성된다 — 두 단계 모두 막는다(Space keydown 의 스크롤도 함께 막힌다).
 */
async function blockDefault(page: Page, key: 'Enter' | 'Space') {
  await page.evaluate((k) => {
    const target = k === 'Enter' ? 'Enter' : ' ';
    for (const type of ['keydown', 'keyup']) {
      document.addEventListener(
        type,
        (e) => {
          if ((e as KeyboardEvent).key === target) e.preventDefault();
        },
        true,
      );
    }
  }, key);
}

test.describe('연결선 아이콘 버튼 키보드 (WD-1009)', { tag: ['@input'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  for (const key of ['Enter', 'Space'] as const) {
    test(`「+」 ${key} 가 다른 연결선 선택을 바꾸지 않는다`, async ({ authenticatedPage: page }) => {
      await openEditor(page);
      await selectEdge(page, 1);
      await blockDefault(page, key);
      await plus(page, 0).focus();
      await page.keyboard.press(key);

      await expect(edge(page, 1)).toHaveClass(/selected/);
      await expect(page.locator('.react-flow__edge.selected')).toHaveCount(1);
      await expect(page.locator('.react-flow__node')).toHaveCount(3);
    });

    test(`「연결 끊기」 ${key} 도 선택 처리로 번지지 않는다`, async ({ authenticatedPage: page }) => {
      await openEditor(page);
      await selectEdge(page, 0);
      // 끊기 버튼은 자기 연결선이 선택돼야 보인다. 키가 번져도 edge 0 선택은 같으므로,
      // 번지면 풀려 버리는 두 번째 선택(edge 1)을 다중 선택 키 클릭으로 더해 둔다.
      await addEdgeToSelection(page, 1);
      await expect(edge(page, 1)).toHaveClass(/selected/);
      await expect(edge(page, 0)).toHaveClass(/selected/);
      await blockDefault(page, key);
      await cut(page, 0).focus();
      await page.keyboard.press(key);

      await expect(edge(page, 0)).toHaveClass(/selected/);
      await expect(edge(page, 1)).toHaveClass(/selected/);
      await expect(page.locator('.react-flow__edge')).toHaveCount(2);
    });
  }

  test('실제 Enter 는 스텝을 삽입한다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await plus(page, 0).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
  });

  test('실제 Space 는 연결을 끊는다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await selectEdge(page, 0);
    await cut(page, 0).focus();
    await page.keyboard.press('Space');
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  });

  test('연결선 자체 Enter 는 그대로 선택한다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await edge(page, 0).focus();
    await page.keyboard.press('Enter');
    await expect(edge(page, 0)).toHaveClass(/selected/);
  });

  test('「+」 Escape 는 다른 선택을 바꾸지 않는다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await selectEdge(page, 1);
    await plus(page, 0).focus();
    await page.keyboard.press('Escape');
    await expect(edge(page, 1)).toHaveClass(/selected/);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
  });

  test('「연결 끊기」 Escape 는 그 연결선의 선택을 푼다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await selectEdge(page, 0);
    await cut(page, 0).focus();
    await page.keyboard.press('Escape');
    await expect(edge(page, 0)).not.toHaveClass(/selected/);
    await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  });

  test('「연결 끊기」 Escape 는 초점을 그 연결선으로 옮긴다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await selectEdge(page, 0);
    // 누르기 전에 이 연결선의 data-id 를 읽어 둔다 — 나중에 어떤 연결선이든 통과하는 느슨한 단언을 막기 위해(WD-1034)
    const edgeId = (await edge(page, 0).getAttribute('data-id')) ?? '';
    await cut(page, 0).focus();
    await page.keyboard.press('Escape');
    await expect(edge(page, 0)).not.toHaveClass(/selected/);
    const activeId = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el?.closest('.react-flow__edge')?.getAttribute('data-id') ?? null;
    });
    expect(edgeId).not.toBe('');
    expect(activeId).toBe(edgeId);
  });

  test('「+」 로 스텝을 삽입하면 초점이 새 스텝 노드로 간다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    // 삽입 전 노드 id 집합 — 삽입 후 새로 생긴 id 와 비교해 "어느 노드든" 을 막는다(WD-1034)
    const beforeIds = await nodeDataIds(page);
    await plus(page, 0).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    const newId = (await nodeDataIds(page)).find((id) => !beforeIds.includes(id));
    expect(newId).toBeDefined();
    const focusedNodeId = () =>
      page.evaluate(() => document.activeElement?.closest('.react-flow__node')?.getAttribute('data-id') ?? null);
    await expect.poll(focusedNodeId).toBe(newId);
    // WD-1374: 지연 설정 패널(WD-1292)이 따라잡은 뒤 WD-545 이름 입력 초점 효과가 늦게 초점을 빼앗던 문제 —
    // 위 poll 은 노드가 초점을 잠깐 쥔 순간만 잡으면 통과하므로, 패널이 새 스텝을 그려 따라잡을 때까지(aria-busy 해제,
    // 이름 입력에 새 스텝 이름이 보임) 기다린 뒤에도 초점이 새 노드에 머무는지 다시 확인한다(고정 대기 대신 상태를 기다려 부하와 무관하게)
    await waitForPanelCaughtUp(page);
    expect(await focusedNodeId()).toBe(newId);
    // 삽입 후 바로 다음 동작(계획 Review Focus) — Tab 은 캔버스 밖 body 로 빠지지 않고 다음 초점 가능 요소로 가야 한다
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.tagName ?? '')).not.toBe('BODY');
  });

  // WD-1374 리뷰 후속: 효과가 돌 때의 초점 위치로 건너뛸지 가르면, 패널이 따라잡기 전에 사용자가 Tab 으로 초점을 옮겼을 때
  // 판정이 거짓이 되어 이름 입력이 초점을 다시 뺏는다. CPU 를 늦춰 패널이 확실히 뒤따르게 한 채, 노드에 초점이 간 직후
  // (패널이 아직 따라오는 중 — aria-busy) 다른 노드로 옮기고, 패널이 따라잡은 뒤에도 초점이 옮긴 자리에 남는지 본다.
  test('「+」 삽입 직후 패널이 따라오는 중 다른 노드로 옮긴 초점을 이름 입력이 뺏지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 전제(초점을 옮기는 순간 패널이 아직 aria-busy)는 이 문서에서 설정 패널을 처음 그릴 때의 비용에 기댄다 — 앞 테스트들이 패널과
    // 그 지연 청크(스크립트 편집기 등)를 이미 받아 둔 이어 쓰는 문서에서는 CPU 를 늦춰도 패널이 먼저 따라잡아 전제가 깨진다(WD-1431).
    // 모듈 캐시는 되돌릴 수 없으니 새 문서에서 연다.
    markReusedPageDirty(page);
    await openEditor(page);
    const beforeIds = await nodeDataIds(page);
    await plus(page, 0).focus();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 8 });
    await page.keyboard.press('Enter');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    const newId = (await nodeDataIds(page)).find((id) => !beforeIds.includes(id));
    expect(newId).toBeDefined();
    // 새 노드에 초점이 가는 프레임에 같은 동기 구간에서 사용자가 다른 노드로 초점을 옮긴다(방향키·Tab 으로 캔버스를 둘러보는 것과 같다 —
    // Tab 은 새 노드 안의 버튼으로 가 새 노드 판정이 유지되므로 직접 옮긴다). 초점 이동과 「패널이 아직 따라오는 중(aria-busy)」 확인을
    // 한 번에 해, 둘 사이의 왕복 동안 패널이 먼저 따라잡아 이 테스트가 그 경로를 못 덮는 일을 줄인다.
    const busyWhenMoved = await page.evaluate(
      ([newNodeId, otherNodeId]) =>
        new Promise<string | null>((resolve) => {
          // 프레임 상한 — 초점이 새 노드에 끝내 안 가면(회귀) 30초 시간 초과 대신 값 'never-focused' 로 바로 실패한다
          let frames = 0;
          const tick = () => {
            if (++frames > 600) {
              resolve('never-focused');
              return;
            }
            const focusedId = document.activeElement?.closest('.react-flow__node')?.getAttribute('data-id');
            if (focusedId === newNodeId) {
              document.querySelector<HTMLElement>(`.react-flow__node[data-id="${otherNodeId}"]`)?.focus();
              resolve(document.querySelector('[data-testid="step-config-panel-region"]')?.getAttribute('aria-busy') ?? null);
              return;
            }
            requestAnimationFrame(tick);
          };
          tick();
        }),
      [newId!, beforeIds[0]],
    );
    // 이 시점에 패널이 아직 따라오는 중이어야 이 테스트가 그 경로를 덮는다
    expect(busyWhenMoved).toBe('true');
    await page.evaluate(() => {
      (window as unknown as { __movedTo: Element | null }).__movedTo = document.activeElement;
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await waitForPanelCaughtUp(page);
    await expect(page.locator('#step-name')).not.toBeFocused();
    expect(
      await page.evaluate(
        () => document.activeElement === (window as unknown as { __movedTo: Element | null }).__movedTo,
      ),
    ).toBe(true);
  });

  // WD-1374 리뷰 후속: 정상 키보드 삽입에서 지연 패널(WD-1292)이 캔버스 체인보다 먼저 따라잡아도 이름 입력(#step-name)이 중간에
  // 초점을 받았다 놓치면 안 된다 — 「+」 가 사라진 뒤 새 노드가 xyflow 측정을 마치기 전의 초점은 body 라, 그 사이 패널이 따라잡으면
  // 이름 입력이 초점을 받고 다음 프레임에 체인이 노드로 다시 옮겨 초점이 깜빡이고(스크린리더가 둘을 잇달아 읽음) 좁은 화면에서는 패널로 스크롤된다.
  // 최종 위치만 보면 못 잡으므로 focusin 을 전부 기록한다. 노드를 숨겨 두었다가(visibility: hidden — 새 노드가 측정 전인 상태를 재현)
  // 패널이 따라잡은 프레임에 드러내, 「패널이 먼저·초점은 아직 body」 순서를 부하와 무관하게 만든다(체인 상한 30프레임 안에서).
  test('「+」 키보드 삽입에서 패널이 먼저 따라잡아도 이름 입력은 초점을 받지 않고 새 노드가 초점을 갖는다', async ({
    authenticatedPage: page,
  }) => {
    await openEditor(page);
    const beforeIds = await nodeDataIds(page);
    await plus(page, 0).focus();
    await page.evaluate(() => {
      const w = window as unknown as { __focusIn: string[] };
      w.__focusIn = [];
      document.addEventListener('focusin', (e) => {
        const t = e.target as HTMLElement;
        w.__focusIn.push(t.id === 'step-name' ? 'step-name' : (t.closest('.react-flow__node')?.getAttribute('data-id') ?? t.tagName));
      });
      const style = document.createElement('style');
      style.id = '__hide-nodes';
      style.textContent = '.react-flow__node { visibility: hidden !important; }';
      document.head.appendChild(style);
    });
    await page.keyboard.press('Enter');
    // 패널이 새 스텝을 그려 따라잡는 프레임(aria-busy 해제 + 이름 입력 보임)에 노드를 드러낸다 — 프레임 상한으로 회귀 때 바로 실패
    const revealed = await page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          let frames = 0;
          const tick = () => {
            if (++frames > 600) return resolve(false);
            const busy = document.querySelector('[data-testid="step-config-panel-region"]')?.getAttribute('aria-busy');
            if (document.querySelector('#step-name') && busy !== 'true') {
              document.getElementById('__hide-nodes')?.remove();
              return resolve(true);
            }
            requestAnimationFrame(tick);
          };
          tick();
        }),
    );
    expect(revealed).toBe(true);
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    const newId = (await nodeDataIds(page)).find((id) => !beforeIds.includes(id));
    expect(newId).toBeDefined();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.closest('.react-flow__node')?.getAttribute('data-id') ?? null))
      .toBe(newId);
    await waitForPanelCaughtUp(page);
    expect(
      await page.evaluate(() => document.activeElement?.closest('.react-flow__node')?.getAttribute('data-id') ?? null),
    ).toBe(newId);
    expect(await page.evaluate(() => (window as unknown as { __focusIn: string[] }).__focusIn)).not.toContain('step-name');
  });

  // WD-1374 리뷰 후속: 캔버스 체인이 새 노드에 초점을 끝내 못 옮기면(노드가 계속 숨겨진 경우) 키보드 사용자가 자리를 잃지 않게
  // 지연 패널이 따라잡은 뒤 이름 입력이 초점을 넘겨받는다. 새 노드를 계속 숨겨(visibility: hidden) 체인이 30프레임을 다 쓰고 포기하게 만든다.
  test('「+」 삽입 뒤 캔버스가 새 노드에 초점을 못 옮기고 포기하면 이름 입력이 초점을 받는다', async ({
    authenticatedPage: page,
  }) => {
    await openEditor(page);
    await plus(page, 0).focus();
    await page.addStyleTag({ content: '.react-flow__node { visibility: hidden !important; }' });
    await page.keyboard.press('Enter');
    await expect(page.locator('#step-name')).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.closest('.react-flow__node') ?? null)).toBeNull();
  });

  test('마우스로 「+」 를 눌러도 초점 이동 예약이 생기지 않는다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await plus(page, 0).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    // 마우스 경로(설계 비목표)에서는 초점 이동 예약이 없어야 한다 — WD-545 효과가 준 이름 입력 초점이 남는다
    await expect(page.locator('#step-name')).toBeFocused();
    // 예약이 있었다면 초점 재시도 상한(30프레임 ≈0.5초) 안에 초점이 새 노드로 옮겨 이 초점을 빼앗았을 것 —
    // 창을 두고 다시 확인해 "아직 안 옮겨간 것뿐" 인 경우와 가른다(WD-1034)
    await waitFrames(page, 45);
    await expect(page.locator('#step-name')).toBeFocused();
    const activeSide = await page.evaluate(() => {
      const owner = document.activeElement?.closest('.react-flow__node, .react-flow__edge');
      return owner?.getAttribute('data-id') ?? null;
    });
    expect(activeSide).toBe(null);
  });

  test('「연결 끊기」 로 끊으면 초점이 앞 노드로 간다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await selectEdge(page, 0);
    const sourceId = await edgeSourceId(page, 0);
    await cut(page, 0).focus();
    await page.keyboard.press('Space');
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.closest('.react-flow__node')?.getAttribute('data-id') ?? null))
      .toBe(sourceId);
  });

  test('키보드 Delete 로 연결선을 끊어도 초점이 앞 노드로 간다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await selectEdge(page, 0);
    const sourceId = await edgeSourceId(page, 0);
    await page.keyboard.press('Delete');
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.closest('.react-flow__node')?.getAttribute('data-id') ?? null))
      .toBe(sourceId);
  });
});

test.describe('「다음 스텝 추가」 버튼 키보드 (WD-1030)', { tag: ['@input'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  // 나가는 연결이 없는 「데이터 적재」 노드의 「다음 스텝 추가」 버튼
  const addAfter = (page: Page) =>
    page
      .locator('.react-flow__node')
      .filter({ has: page.getByText('데이터 적재', { exact: true }) })
      .getByRole('button', { name: '다음 스텝 추가' });

  for (const key of ['Enter', 'Space'] as const) {
    test(`「다음 스텝 추가」 ${key} 가 선택된 연결선을 풀지 않는다`, async ({ authenticatedPage: page }) => {
      await openEditor(page);
      await selectEdge(page, 0);
      await blockDefault(page, key);
      await addAfter(page).focus();
      await page.keyboard.press(key);
      await expect(edge(page, 0)).toHaveClass(/selected/);
      await expect(page.locator('.react-flow__edge.selected')).toHaveCount(1);
      await expect(page.locator('.react-flow__node')).toHaveCount(3);
    });
  }

  test('「다음 스텝 추가」 Enter 는 여전히 스텝을 추가한다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await addAfter(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
  });
});
