import type { Page } from '@playwright/test';

import type { EntityTypeDef, Triple } from '@/types/ontology';

import { createEntityTypeMutation, createOntologySchema } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { evalCy, waitForSchemaCanvas } from '../../fixtures/schema-canvas';

/**
 * WD-1281 — 지식 모델(스키마) 캔버스의 타입 필터 칩은 요소를 지우고 다시 만들지 않고,
 * cytoscape 숨김 클래스(filtered-out)만 바꾼다. 스타일시트·레이아웃 재계산도 칩 토글마다 돌지 않는다.
 * cy 인스턴스는 dev/E2E 빌드에서 window.__ontologySchemaCy 로 노출된다.
 */

/**
 * 타입 필터 칩(읽기 모드 TypeFilterPanel)을 이름으로 찾는다.
 * 칩의 접근 가능한 이름은 「타입명 + 개수 배지」라 뒤가 공백이거나 끝인 경우만 맞춘다 —
 * `^Event` 가 `EventLog` 칩까지 잡는 strict mode 충돌을 막는다(이름은 정규식 이스케이프).
 */
function chip(page: Page, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return page.getByTestId('type-filter-list').getByRole('button', { name: new RegExp(`^${escaped}(\\s|$)`) });
}

/** 편집 모드로 들어가 「Sensor」 타입 추가 폼을 채운다(만들기 버튼은 누르지 않는다). POST 는 id 7 로 모킹한다. */
async function addSensorType(page: Page) {
  await page.getByRole('button', { name: '수정 모드' }).click();
  await page.getByRole('button', { name: '타입 추가' }).click();
  await mockApi(
    page,
    'POST',
    '/api/v1/ontology/1/entity-types',
    createEntityTypeMutation({ id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }),
  );
  await page.getByLabel('타입 이름').fill('Sensor');
}

// 판정 근거(WD-1435): 실제 Cytoscape 의 요소 재생성·스타일시트 재적용·레이아웃 실행 횟수와 100타입 반응 시간을 재는 측정이라 happy-dom(캔버스 가짜)으로는 잴 수 없다 — E2E 유지.
test.describe('지식 모델 타입 필터 — 요소를 다시 만들지 않고 숨긴다 (WD-1281)', { tag: '@layout' }, () => {
  test('칩을 끄고 켜도 노드를 다시 만들지 않고 숨김 클래스만 바뀐다', async ({ authenticatedPage: page }) => {
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    const graph = page.getByTestId('schema-graph');
    await expect(graph).toHaveAttribute('data-node-count', '6');
    await waitForSchemaCanvas(page);

    // 재생성 여부를 객체 동일성으로 확인하려고 Incident 노드를 window 에 보관한다.
    await evalCy(page, (cy, win) => {
      win.__wd1281Incident = cy.nodes('[label = "Incident"]')[0];
    });

    await chip(page, 'Building').click();
    await expect(graph).toHaveAttribute('data-node-count', '5');
    // data-node-count(React 렌더)는 숨김 클래스를 붙이는 effect 보다 먼저 바뀔 수 있어 cy 상태는 poll 로 읽는다.
    await expect.poll(() => evalCy(page, (cy, win) => {
      const building = cy.nodes('[label = "Building"]');
      return {
        total: cy.nodes().length,
        buildingHidden: building.hasClass('filtered-out'),
        buildingEdges: building.connectedEdges().length,
        buildingEdgesHidden: building.connectedEdges().every((e: { hidden(): boolean }) => e.hidden()),
        visibleEdges: cy.edges(':visible').length,
        sameIncident: cy.nodes('[label = "Incident"]')[0] === win.__wd1281Incident,
      };
    })).toEqual({
      total: 6,
      buildingHidden: true,
      buildingEdges: 2,
      buildingEdgesHidden: true,
      visibleEdges: 4,
      sameIncident: true,
    });

    await chip(page, 'Building').click();
    await expect(graph).toHaveAttribute('data-node-count', '6');
    await expect.poll(() => evalCy(page, (cy, win) => {
      return {
        buildingHidden: cy.nodes('[label = "Building"]').hasClass('filtered-out'),
        visibleEdges: cy.edges(':visible').length,
        sameIncident: cy.nodes('[label = "Incident"]')[0] === win.__wd1281Incident,
      };
    })).toEqual({ buildingHidden: false, visibleEdges: 6, sameIncident: true });
  });

  test('칩을 눌러도 스타일시트를 다시 적용하지 않는다', async ({ authenticatedPage: page }) => {
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');

    // cy.style(...) 호출 횟수를 직접 센다 — cytoscape 스타일 경고 문구에는 식별 가능한 공통어가 없어
    // 콘솔 경고 단언은 공허해질 수 있으므로 쓰지 않는다.
    await evalCy(page, (cy, win) => {
      win.__wd1281StyleCalls = 0;
      const orig = cy.style.bind(cy);
      cy.style = (...args: unknown[]) => {
        // 인자 없는 호출은 cytoscape 내부의 getter 용도라 세지 않고, 스타일시트를 넘겨 다시 적용하는 호출만 센다.
        if (args.length > 0) win.__wd1281StyleCalls += 1;
        return orig(...args);
      };
    });

    await chip(page, 'Building').click();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');
    await chip(page, 'Building').click();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');

    expect(await evalCy(page, (_cy, win) => win.__wd1281StyleCalls)).toBe(0);
  });

  test('필터로 끈 타입도 편집 모드 아웃라인에서 선택할 수 있다', async ({ authenticatedPage: page }) => {
    // 편집 모드에서는 타입 필터 패널이 아웃라인으로 대체돼 칩을 만질 수 없고, 모드를 끄면 선택도 비워진다.
    // 그래서 읽기 모드에서 먼저 끈 뒤 편집 모드로 들어가, 숨은 노드를 선택해도 오류 없이 select 됨을 본다.
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (msg) => {
      // 목 서버에 없는 외부 리소스 로드 실패는 이 기능과 무관한 잡음이라 제외한다.
      if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) errors.push(msg.text());
    });
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');
    await chip(page, 'Building').click();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');

    await page.getByRole('button', { name: '수정 모드' }).click();
    await page.getByTestId('outline-entity-2').click();
    await expect(page.getByLabel('타입 이름')).toHaveValue('Building');

    await expect
      .poll(() =>
        evalCy(page, (cy) => {
          const n = cy.nodes('[label = "Building"]');
          return { selected: n.selected(), hidden: n.hasClass('filtered-out') };
        }),
      )
      .toEqual({ selected: true, hidden: true });
    expect(errors).toEqual([]);
  });

  test('칩을 하나만 남기고 모두 끄면 1개만 보이고, 마지막까지 끄면 0개가 되고 「전체」로 복구된다 (WD-1641)', async ({ authenticatedPage: page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    const graph = page.getByTestId('schema-graph');
    await expect(graph).toHaveAttribute('data-node-count', '6');
    await waitForSchemaCanvas(page);

    const chips = page.getByTestId('type-filter-list').getByRole('button');
    await expect(chips).toHaveCount(6);
    // WD-1641: 패널 규약이 「null = 전체, 빈 Set = 0개 선택」이라 마지막 칩까지 끄면 전체로 튀지 않고 0개로 남는다.
    // 5개를 끄면 1개만 남고, 마지막 1개까지 끄면 0개가 된다 — 그 경계에서 오류가 없는지 보고 「전체」로 복구한다.
    // 클릭하면 목록 순서가 바뀔 수 있어 처음에 이름을 확정해 두고 이름으로 누른다.
    const names = (await chips.allInnerTexts()).map((t) => t.split('\n')[0].trim());
    // 클릭마다 data-node-count 가 줄어드는 것을 기다려 요소 갱신·배치가 끝난 뒤 다음 칩을 누른다.
    let remaining = names.length;
    for (const name of names.slice(1)) {
      await chip(page, name).click();
      remaining -= 1;
      await expect(graph).toHaveAttribute('data-node-count', String(remaining));
    }
    await expect(graph).toHaveAttribute('data-node-count', '1');
    // 렌더(data-node-count)가 숨김 effect 보다 먼저 바뀔 수 있어 cy 상태는 poll 로 읽는다.
    await expect
      .poll(() => evalCy(page, (cy) => ({ total: cy.nodes().length, visible: cy.nodes(':visible').length })))
      .toEqual({ total: 6, visible: 1 });

    await chip(page, names[0]).click(); // 마지막 활성 칩까지 끔 → 0개 선택(전체로 튀지 않는다)
    await expect(graph).toHaveAttribute('data-node-count', '0');
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(0);
    // 「전체」로 전체 활성 복구
    await page.getByTestId('type-filter-panel').getByRole('button', { name: '전체' }).click();
    await expect(graph).toHaveAttribute('data-node-count', '6');
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(6);
    expect(pageErrors).toEqual([]);
  });

  test('수정 모드에서 0개 선택 안내는 캔버스 포인터를 가로채지 않고 「타입 필터 초기화」만 누를 수 있다 (WD-1641 리뷰 후속)', async ({ authenticatedPage: page }) => {
    // 수정 모드에는 타입 필터 패널이 없어 0개 선택 안내가 캔버스를 덮으면 캔버스 조작이 막혔다 — 안내판은 포인터를 통과시킨다.
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    const graph = page.getByTestId('schema-graph');
    await expect(graph).toHaveAttribute('data-node-count', '6');
    const chips = page.getByTestId('type-filter-list').getByRole('button');
    const names = (await chips.allInnerTexts()).map((t) => t.split('\n')[0].trim());
    for (const name of names) await chip(page, name).click();
    await expect(graph).toHaveAttribute('data-node-count', '0');

    await page.getByRole('button', { name: '수정 모드' }).click();
    const overlay = page.getByTestId('schema-graph-no-types');
    await expect(overlay).toBeVisible();
    const box = await overlay.boundingBox();
    if (!box) throw new Error('안내판 위치를 읽지 못했다');
    const hitOverlay = (x: number, y: number) =>
      page.evaluate(([px, py]) => !!document.elementFromPoint(px, py)?.closest('[data-testid="schema-graph-no-types"]'), [x, y]);
    // 안내판 왼쪽 위 안쪽 점 — 카드 밖 자리는 안내판이 받지 않고 캔버스로 간다
    expect(await hitOverlay(box.x + 8, box.y + 8)).toBe(false);
    // 카드 문구 위는 안내판이 받는다 — 문구를 더블클릭해도 보이지 않는 캔버스에 새 타입 입력이 뜨지 않게
    // 문구는 DelayedStatus 가 100ms 뒤 aria-hidden 노드를 새 노드로 갈아 끼운다 — 곧 떨어질 노드를 재지 않도록 역할로 찾아 기다린다(WD-1818)
    const message = overlay.getByRole('paragraph').filter({ hasText: '선택한 타입이 없습니다.' });
    await expect(message).toBeVisible();
    const text = await message.boundingBox();
    if (!text) throw new Error('안내 문구 위치를 읽지 못했다');
    expect(await hitOverlay(text.x + text.width / 2, text.y + text.height / 2)).toBe(true);

    await overlay.getByRole('button', { name: '타입 필터 초기화' }).click();
    await expect(overlay).toHaveCount(0);
    await expect(graph).toHaveAttribute('data-node-count', '6');
  });

  test('온톨로지를 바꾸면 엔티티 id 가 달라도 같은 이름 타입의 꺼짐을 이어받아 캔버스에서 숨긴 채다 (WD-1653 리뷰 후속)', async ({ authenticatedPage: page }) => {
    // 실제 DB 처럼 두 번째 온톨로지의 엔티티 id 를 다르게 준다 — id 로만 이어받으면 같은 이름 Building 이 「새 타입」으로 켜진다.
    await setupOntologyMocks(page);
    const base = createOntologySchema();
    await mockApi(page, 'GET', '/api/v1/ontology/2', createOntologySchema({ entities: base.entities.map((e) => ({ ...e, id: (e.id ?? 0) + 100 })) }));
    await page.goto('/knowledge-graph/model');
    const graph = page.getByTestId('schema-graph');
    await expect(graph).toHaveAttribute('data-node-count', '6');
    await chip(page, 'Building').click();
    await expect(graph).toHaveAttribute('data-node-count', '5');

    const selector = page.getByRole('combobox', { name: '지식 모델 선택' });
    await selector.click();
    await page.getByRole('option', { name: '건축물 대장' }).click();
    await expect(selector).toContainText('건축물 대장');

    await expect(graph).toHaveAttribute('data-node-count', '5');
    await expect(chip(page, 'Building')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => evalCy(page, (cy) => cy.nodes(':visible').length)).toBe(5);
  });

  test('칩 눌림은 클릭 태스크 안에서 바로 반영되고, 캔버스 숨김·재배치는 그 뒤로 미뤄진다', async ({ authenticatedPage: page }) => {
    // React 19 는 클릭의 passive effect 를 클릭 태스크 안에서 동기로 비운다 — 숨김·재배치를 effect 에서 바로 돌리면
    // 그 비용이 칩 눌림 표시(다음 페인트)를 막는다. 클릭 직후 같은 태스크에서 칩은 이미 꺼졌고 캔버스는 아직 그대로여야 한다.
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    const graph = page.getByTestId('schema-graph');
    await expect(graph).toHaveAttribute('data-node-count', '6');
    await waitForSchemaCanvas(page); // 빈 캔버스를 읽어 아무것도 확인하지 않은 채 통과하지 않게 한다(WD-1699)

    const sync = await page.evaluate(async () => {
      const w = window as unknown as { __ontologySchemaCy: { nodes(s: string): { length: number } } };
      const btn = Array.from(document.querySelectorAll('[data-testid="type-filter-list"] button')).find((b) =>
        b.querySelector('span.truncate')?.textContent === 'Building',
      ) as HTMLButtonElement;
      btn.click();
      // React 는 클릭의 렌더·커밋·passive effect 를 마이크로태스크에서 한 번에 비운다 — 그 뒤(같은 태스크, 페인트 전)에 읽는다.
      await Promise.resolve();
      await Promise.resolve();
      return { pressed: btn.getAttribute('aria-pressed'), hiddenNow: w.__ontologySchemaCy.nodes('.filtered-out').length };
    });
    expect(sync).toEqual({ pressed: 'false', hiddenNow: 0 });
    // 다음 페인트 뒤에는 캔버스에도 반영된다.
    await expect.poll(() => evalCy(page, (cy) => cy.nodes('[label = "Building"]').hasClass('filtered-out'))).toBe(true);
    await expect(graph).toHaveAttribute('data-node-count', '5');
  });

  test('칩을 연달아 두 번 누르면 캔버스 숨김·재배치는 마지막 필터로 한 번만 돈다', async ({ authenticatedPage: page }) => {
    // 숨김·재배치는 칩 클릭의 다음 페인트 뒤로 미뤄진다 — 그 사이 필터가 다시 바뀌면 대기 작업을 취소하고
    // 마지막 필터로 한 번만 돌아야 한다(끔→켬을 한 프레임 안에 누르면 결과는 전체 표시, 레이아웃 1회).
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    const graph = page.getByTestId('schema-graph');
    await expect(graph).toHaveAttribute('data-node-count', '6');
    await waitForSchemaCanvas(page);
    await evalCy(page, (cy, win) => {
      win.__wd1281Layouts = 0;
      cy.on('layoutstart', () => {
        win.__wd1281Layouts += 1;
      });
    });

    // 같은 태스크 안에서 두 번 눌러 첫 클릭의 대기 작업이 실행되기 전에 두 번째 클릭이 오게 한다.
    // 사이에 마이크로태스크를 비워 첫 클릭이 따로 렌더·커밋(대기 작업 예약)되게 한다 — 안 그러면 두 클릭이 한 렌더로 합쳐진다.
    await page.evaluate(async () => {
      const btn = Array.from(document.querySelectorAll('[data-testid="type-filter-list"] button')).find((b) =>
        b.querySelector('span.truncate')?.textContent === 'Building',
      ) as HTMLButtonElement;
      btn.click();
      await Promise.resolve();
      await Promise.resolve();
      if (btn.getAttribute('aria-pressed') !== 'false') throw new Error('첫 클릭이 따로 커밋되지 않았다');
      btn.click();
    });
    await expect(graph).toHaveAttribute('data-node-count', '6');
    // 대기 작업(rAF → setTimeout)이 끝날 시간을 준 뒤 확인한다 — 첫 클릭의 작업이 취소되지 않았다면
    // 이 사이 Building 이 숨었다 다시 보이며 레이아웃이 두 번 돈다(마지막 필터 「전체」 적용분 1회만 남아야 한다).
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50)))));
    expect(
      await evalCy(page, (cy, win) => ({
        hidden: cy.nodes('.filtered-out').length,
        layouts: win.__wd1281Layouts,
      })),
    ).toEqual({ hidden: 0, layouts: 1 });

    // 끔 한 번은 다음 페인트 뒤에 반영되어 Building 만 숨고 레이아웃은 정확히 1회 더 돈다.
    await chip(page, 'Building').click();
    await expect(graph).toHaveAttribute('data-node-count', '5');
    await expect
      .poll(() => evalCy(page, (cy, win) => ({ building: cy.nodes('[label = "Building"]').hasClass('filtered-out'), layouts: win.__wd1281Layouts })))
      .toEqual({ building: true, layouts: 2 });
  });

  test('필터가 걸린 채 타입을 추가해도 새 타입은 보이고 끈 타입은 숨은 채다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');
    await chip(page, 'Building').click();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');

    await addSensorType(page);
    await page.getByRole('button', { name: '타입 만들기' }).click();
    await expect(page.getByTestId('outline-entity-7')).toBeVisible();

    await expect
      .poll(() =>
        evalCy(page, (cy) => ({
          sensor: cy.nodes('[label = "Sensor"]').hasClass('filtered-out'),
          building: cy.nodes('[label = "Building"]').hasClass('filtered-out'),
          total: cy.nodes().length,
        })),
      )
      .toEqual({ sensor: false, building: true, total: 7 });
  });

  test('필터가 걸린 채 타입을 추가해 스키마·필터가 같은 렌더에 바뀌어도 레이아웃은 한 번만 돈다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6');
    await chip(page, 'Building').click();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');
    await addSensorType(page);

    // 타입을 만들기 직전부터 cy 의 레이아웃 시작 횟수를 센다.
    await evalCy(page, (cy, win) => {
      win.__wd1281Layouts = 0;
      cy.on('layoutstart', () => {
        win.__wd1281Layouts += 1;
      });
    });
    await page.getByRole('button', { name: '타입 만들기' }).click();
    await expect(page.getByTestId('outline-entity-7')).toBeVisible();

    // 렌더(data-node-count)는 effect 보다 먼저 바뀔 수 있어 cy 에 노드가 반영될 때까지 poll 로 기다린다.
    await expect.poll(() => evalCy(page, (cy) => cy.nodes().length)).toBe(7);
    await expect
      .poll(() => evalCy(page, (cy) => cy.nodes('[label = "Building"]').hasClass('filtered-out')))
      .toBe(true);
    // 요소 effect 와 필터 effect 가 같은 커밋에서 돌므로 이 시점엔 둘 다 끝났다 — 레이아웃은 정확히 1회여야 한다.
    expect(await evalCy(page, (_cy, win) => win.__wd1281Layouts)).toBe(1);
  });
});

/** 타입 100개·속성 5개씩·관계 200개짜리 스키마 — 운영 규모 모델에서 칩 한 번의 반응 시간을 재기 위한 합성 데이터. */
function createHundredTypeSchema() {
  const entities: EntityTypeDef[] = Array.from({ length: 100 }, (_, k) => {
    const n = k + 1;
    return {
      id: 1000 + n,
      type: `PerfType${String(n).padStart(3, '0')}`,
      description: `성능 측정용 타입 ${n}`,
      naming: '본문 표기 보존',
      resolution: 'embedding' as const,
      properties: Array.from({ length: 5 }, (_, j) => ({
        id: n * 10 + j,
        name: `prop${j + 1}`,
        description: `속성 ${j + 1}`,
        dataType: 'text' as const,
        unit: null,
      })),
    };
  });
  const name = (n: number) => `PerfType${String(n).padStart(3, '0')}`;
  // 관계는 타입을 가로질러 흩어지게(i%100, i*7+3 mod 100) 걸어 레이아웃이 실제로 일하게 한다.
  const relations: Triple[] = Array.from({ length: 200 }, (_, k) => {
    const i = k + 1;
    const s = (i % 100) + 1;
    const o = ((i * 7 + 3) % 100) + 1;
    return {
      id: 5000 + i,
      subject: name(s),
      relation: `REL_${i}`,
      object: name(o),
      description: `성능 측정용 관계 ${i}`,
      subjectTypeId: 1000 + s,
      objectTypeId: 1000 + o,
    };
  });
  return createOntologySchema({ entities, relations });
}

/**
 * 칩 하나를 눌러 캔버스 반영이 끝날 때까지 걸린 시간(ms)을 잰다.
 * Playwright 왕복 지연을 빼려고 클릭부터 측정까지 한 번의 page.evaluate 안에서 끝낸다:
 * 버튼 .click() → data-node-count 가 기대값 + cy 의 filtered-out 개수가 기대값이 될 때까지 대기
 * (data-node-count 는 숨김·레이아웃 effect 보다 먼저 바뀌므로 둘 다 본다) → rAF 2번(페인트 반영) 뒤 시각.
 */
async function measureChipToggle(page: Page, chipName: string, expectedVisible: number, expectedHidden: number) {
  return page.evaluate(
    ({ chipName, expectedVisible, expectedHidden }) =>
      new Promise<number>((resolve, reject) => {
        const w = window as unknown as { __ontologySchemaCy: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
        const graph = document.querySelector('[data-testid="schema-graph"]');
        const btn = Array.from(document.querySelectorAll('[data-testid="type-filter-list"] button')).find(
          (b) => b.querySelector('span.truncate')?.textContent === chipName, // 이름 span 이 정확히 같은 칩(접두 일치 금지)
        ) as HTMLButtonElement | undefined;
        if (!btn || !graph) return reject(new Error(`칩 또는 그래프를 찾지 못했다: ${chipName}`));
        const t0 = performance.now();
        btn.click();
        const deadline = t0 + 10_000;
        const wait = () => {
          const done =
            graph.getAttribute('data-node-count') === String(expectedVisible) &&
            w.__ontologySchemaCy.nodes('.filtered-out').length === expectedHidden;
          if (done) {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - t0)));
          } else if (performance.now() > deadline) {
            reject(new Error('칩 반영 대기 시간 초과'));
          } else {
            requestAnimationFrame(wait);
          }
        };
        wait();
      }),
    { chipName, expectedVisible, expectedHidden },
  );
}

test.describe('지식 모델 타입 필터 — 100타입 반응 시간 (WD-1281)', { tag: '@layout' }, () => {
  test('타입 100개·관계 200개 모델에서 칩 끔·켬이 각각 요소 재생성 없이 레이아웃 1회로 반영된다', async ({ authenticatedPage: page }) => {
    // 벽시계 임계값은 병렬 E2E 부하에 흔들리므로 작업량(레이아웃·요소 추가·삭제 횟수)으로 회귀를 잡는다.
    // 고치기 전에는 칩마다 요소를 통째로 지우고 다시 만들어 add/remove 가 100개 단위로 일어났다.
    // 실제 반응 시간(INP)은 라이브 검증에서 확인한다.
    await setupOntologyMocks(page);
    const big = createHundredTypeSchema();
    await mockApi(page, 'GET', '/api/v1/ontology/1', big);
    await mockApi(page, 'GET', '/api/v1/ontology', big);
    await page.goto('/knowledge-graph/model');
    const graph = page.getByTestId('schema-graph');
    await expect(graph).toHaveAttribute('data-node-count', '100');
    await waitForSchemaCanvas(page);

    await evalCy(page, (cy, win) => {
      win.__wd1281Work = { layouts: 0, adds: 0, removes: 0 };
      cy.on('layoutstart', () => (win.__wd1281Work.layouts += 1));
      cy.on('add', () => (win.__wd1281Work.adds += 1));
      cy.on('remove', () => (win.__wd1281Work.removes += 1));
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

    const offMs = await measureChipToggle(page, 'PerfType001', 99, 1);
    const afterOff = await evalCy(page, (_cy, win) => ({ ...win.__wd1281Work }));
    const onMs = await measureChipToggle(page, 'PerfType001', 100, 0);
    const afterOn = await evalCy(page, (_cy, win) => ({ ...win.__wd1281Work }));
    test.info().annotations.push(
      { type: '칩 끔(ms)', description: offMs.toFixed(1) },
      { type: '칩 켬(ms)', description: onMs.toFixed(1) },
    );

    await expect(graph).toHaveAttribute('data-node-count', '100');
    expect(afterOff).toEqual({ layouts: 1, adds: 0, removes: 0 });
    expect(afterOn).toEqual({ layouts: 2, adds: 0, removes: 0 });
  });
});
