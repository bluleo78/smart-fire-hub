import type { Page } from '@playwright/test';

import type { OntologySchema } from '../../../src/types/ontology';
import { createOntologySummaries } from '../../factories/mapping.factory';
import { createEntityTypeDeletion, createEntityTypeMutation, createOntologySchema } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit';
import { holdApi, holdRequests } from '../../fixtures/hold-api';
import { evalCy, waitForSchemaCanvas } from '../../fixtures/schema-canvas';

/**
 * 지식 모델 캔버스 옆에 상세·편집 패널이 붙을 때의 화면 맞춤 (WD-1829).
 * 결함: 패널이 붙어 좁아진 폭에 그대로 맞춰 타입 이름(12px × 배율)이 읽을 수 없게 줄었다.
 * 기본 6타입 모델은 1280px 에서 열기 전 배율이 10/12 보다 크고, 패널을 열면 전체 맞춤 배율이 그 아래가 된다.
 */

/** 타입 이름이 읽히는 크기(px) — 부동소수 오차만 봐준다. */
const READABLE_NAME = 10 - 1e-6;
const SCHEMA = createOntologySchema();
/** 기본 모델의 배치에서 가장 왼쪽·가장 오른쪽에 놓이는 타입 */
const LEFTMOST = 'Building';
const RIGHTMOST = 'Regulation';
/** 가운데 줄에서 열기 전 화면 왼쪽에 놓여, 패널이 붙어도 보이는 타입 */
const MIDDLE = 'Cause';

const idOf = (type: string) => SCHEMA.entities.find((e) => e.type === type)!.id;

/** 첫 타입 하나에 나머지가 모두 이어진 두 줄 모델 — 타입이 많아 열기 전부터 이름이 10px 보다 작다. */
function wideSchema(childCount: number): OntologySchema {
  const root = SCHEMA.entities[0];
  const children = Array.from({ length: childCount }, (_, i) => ({ ...root, id: 7000 + i, type: `하위타입${i}` }));
  return {
    ...SCHEMA,
    entities: [root, ...children],
    relations: children.map((e, i) => ({
      ...SCHEMA.relations[0],
      id: 8000 + i,
      subject: root.type,
      object: e.type,
      subjectTypeId: root.id,
      objectTypeId: e.id,
    })),
  };
}

interface View {
  zoom: number;
  x: number;
  y: number;
}

const view = (page: Page) =>
  evalCy<View>(page, (cy) => ({ zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y }));

/** 타입 이름의 화면 크기(px) */
const nameSize = async (page: Page) => 12 * (await view(page)).zoom;

/** 배율은 같고 위치는 반 픽셀 안에서 같다. */
function expectSameView(actual: View, expected: View) {
  expect(actual.zoom).toBeCloseTo(expected.zoom, 6);
  expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(0.5);
}

/**
 * 캔버스 크기 반영(크기 관찰 → 150ms)과 이동 애니메이션이 모두 끝날 때까지 기다린다.
 * cytoscape 가 아는 크기가 컨테이너와 같아진 뒤, 디바운스보다 긴 400ms 동안 화면이 그대로여야 한다.
 */
async function settle(page: Page) {
  await expect
    .poll(() => evalCy<boolean>(page, (cy) => cy.width() === cy.container().clientWidth))
    .toBe(true);
  await expect
    .poll(async () => {
      const before = await view(page);
      await page.waitForTimeout(400);
      const after = await view(page);
      return !(await evalCy<boolean>(page, (cy) => cy.animated())) && JSON.stringify(before) === JSON.stringify(after);
    })
    .toBe(true);
}

/** 저절로 옮기는 이동이 시작된 때까지 기다린다. */
const waitMoving = (page: Page) =>
  page.waitForFunction(
    () => (window as unknown as { __ontologySchemaCy: { animated(): boolean } }).__ontologySchemaCy.animated(),
    undefined,
    { polling: 'raf' },
  );

/** 노드 상자(라벨 포함)가 캔버스를 벗어난 길이(px) — 0 이하면 다 보인다. 타입을 안 주면 보이는 요소 전체. */
const overflow = (page: Page, type?: string) =>
  page.evaluate((label) => {
    const cy = (window as unknown as {
      __ontologySchemaCy: {
        width(): number;
        height(): number;
        nodes(sel: string): { renderedBoundingBox(): Box };
        elements(): { not(sel: string): { renderedBoundingBox(): Box } };
      };
    }).__ontologySchemaCy;
    type Box = { x1: number; x2: number; y1: number; y2: number };
    const target = label ? cy.nodes(`[label = "${label}"]`) : cy.elements().not('.filtered-out');
    const box = target.renderedBoundingBox();
    return Math.max(-box.x1, -box.y1, box.x2 - cy.width(), box.y2 - cy.height());
  }, type ?? null);

async function expectInside(page: Page, type?: string) {
  await expect.poll(() => overflow(page, type)).toBeLessThanOrEqual(0.5);
}

/** 노드 중심의 화면(뷰포트) 좌표 */
const nodeCenter = (page: Page, type: string) =>
  page.evaluate((label) => {
    const cy = (window as unknown as {
      __ontologySchemaCy: {
        container(): HTMLElement;
        nodes(sel: string): { renderedPosition(): { x: number; y: number } };
      };
    }).__ontologySchemaCy;
    const rect = cy.container().getBoundingClientRect();
    const pos = cy.nodes(`[label = "${label}"]`).renderedPosition();
    return { x: rect.left + pos.x, y: rect.top + pos.y };
  }, type);

/** 지식 모델 탭을 주어진 창 크기·모델로 열고 첫 화면 맞춤까지 기다린다. */
async function openModel(page: Page, width: number, height: number, schema: OntologySchema = SCHEMA) {
  await page.setViewportSize({ width, height });
  await setupOntologyMocks(page);
  await mockApi(page, 'GET', '/api/v1/ontology/1', schema);
  await mockApi(page, 'GET', '/api/v1/ontologies', createOntologySummaries());
  await page.goto('/knowledge-graph/model');
  await waitForSchemaCanvas(page);
  await settle(page);
}

/** 타입 목록에서 그 타입을 골라 상세를 연다(이미 열려 있으면 다시 고른다). */
async function choose(page: Page, type: string) {
  await page
    .getByRole('group', { name: /^지식 모델 타입/ })
    .getByRole('button', { name: `${type} — ` })
    .focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('type-detail-panel')).toBeVisible();
}

async function pick(page: Page, type: string) {
  await choose(page, type);
  await settle(page);
}

async function closePanel(page: Page) {
  await page.getByRole('button', { name: '상세 패널 닫기' }).click();
  await expect(page.getByTestId('type-detail-panel')).toHaveCount(0);
  await settle(page);
}

const panBy = (page: Page, x: number, y: number) =>
  page.evaluate(
    (delta) => {
      (window as unknown as { __ontologySchemaCy: { panBy(d: { x: number; y: number }): void } }).__ontologySchemaCy.panBy(
        delta,
      );
    },
    { x, y },
  );

/** 사용자가 화면을 조금 확대하고 끌어 둔 것처럼 만든다. */
const nudgeView = (page: Page) =>
  evalCy(page, (cy) => {
    cy.zoom(cy.zoom() * 1.02);
    cy.panBy({ x: -20, y: 10 });
  });

/**
 * 캔버스의 타입을 누른 것과 같게 고른다(여럿이면 이어서). 목록에 초점을 주면 스크롤이 나 cytoscape 가 250ms 동안 휠을 무시하므로 쓰지 않는다.
 */
const tapType = (page: Page, ...types: string[]) =>
  page.evaluate((labels) => {
    const cy = (window as unknown as { __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void } } })
      .__ontologySchemaCy;
    for (const label of labels) cy.nodes(`[label = "${label}"]`).emit('tap');
  }, types);

test.describe('지식 모델 — 옆 패널이 붙어도 타입 이름이 읽힌다 (WD-1829)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  for (const type of [LEFTMOST, RIGHTMOST]) {
    test(`1280px: 끝 타입(${type})을 열면 이름이 10px 이상이고 다 보이며, 닫으면 열기 전 화면이다`, async ({
      authenticatedPage: page,
    }) => {
      await openModel(page, 1280, 800);
      const before = await view(page);
      expect(before.zoom).toBeGreaterThan(10 / 12);

      await pick(page, type);
      expect(await nameSize(page)).toBeGreaterThanOrEqual(READABLE_NAME);
      await expectInside(page, type);

      await closePanel(page);
      expectSameView(await view(page), before);
    });
  }

  test('1440px 에서는 10px 이상으로 6개가 모두 보이고, 1920px 에서는 전체 맞춤 그대로다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1440, 900);
    await pick(page, SCHEMA.entities[0].type);
    expect(await nameSize(page)).toBeGreaterThanOrEqual(READABLE_NAME);
    await expectInside(page);

    await closePanel(page);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await settle(page);
    await pick(page, SCHEMA.entities[0].type);
    expect(await nameSize(page)).toBeGreaterThanOrEqual(READABLE_NAME);
    await expectInside(page);
  });

  test('열린 채 화면 밖 타입을 고르면 들어오고, 보이는 타입을 고르면 화면이 그대로이며, 닫으면 처음 화면이다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800);
    const before = await view(page);
    await pick(page, LEFTMOST);
    expect(await overflow(page, RIGHTMOST)).toBeGreaterThan(0.5);

    await pick(page, RIGHTMOST);
    await expectInside(page, RIGHTMOST);
    expect(await nameSize(page)).toBeGreaterThanOrEqual(READABLE_NAME);

    await expectInside(page, MIDDLE);
    const shown = await view(page);
    await pick(page, MIDDLE);
    expectSameView(await view(page), shown);

    await closePanel(page);
    expectSameView(await view(page), before);
  });

  test('열기 전부터 이름이 10px 보다 작은 그래프(타입 20개)는 열어도 더 작아지지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800, wideSchema(19));
    const before = await view(page);
    expect(12 * before.zoom).toBeLessThan(10);

    await pick(page, SCHEMA.entities[0].type);
    expect((await view(page)).zoom).toBeGreaterThanOrEqual(before.zoom - 1e-6);
    await expectInside(page, SCHEMA.entities[0].type);
  });

  test('열린 채 창 폭·타입 필터를 바꿔도 한계를 지키고, 고른 타입이 숨으면 남은 타입을 가운데에 둔다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800);
    await pick(page, RIGHTMOST);

    await page.setViewportSize({ width: 1240, height: 800 });
    await settle(page);
    expect(await nameSize(page)).toBeGreaterThanOrEqual(READABLE_NAME);
    await expectInside(page, RIGHTMOST);

    const chip = (type: string) =>
      page.getByTestId('type-filter-list').getByRole('button', { name: new RegExp(`^${type}`) });
    await chip('Equipment').click();
    await expect.poll(() => evalCy<number>(page, (cy) => cy.nodes('.filtered-out').length)).toBe(1);
    await settle(page);
    expect(await nameSize(page)).toBeGreaterThanOrEqual(READABLE_NAME);
    await expectInside(page, RIGHTMOST);

    await chip(RIGHTMOST).click();
    await expect.poll(() => evalCy<number>(page, (cy) => cy.nodes('.filtered-out').length)).toBe(2);
    await settle(page);
    const off = await evalCy<number>(page, (cy) => {
      const box = cy.elements().not('.filtered-out').renderedBoundingBox({ includeOverlays: false });
      return Math.abs((box.x1 + box.x2) / 2 - cy.width() / 2);
    });
    expect(off).toBeLessThanOrEqual(1);
  });

  test('움직여 둔 화면에서는 배율을 지키고 가려질 때만 옮기며, 닫으면 움직여 둔 화면이다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800);
    await nudgeView(page);
    const moved = await view(page);

    // 보이는 타입 — 배율·위치 그대로
    await pick(page, MIDDLE);
    expectSameView(await view(page), moved);
    await closePanel(page);
    expectSameView(await view(page), moved);

    // 가려질 타입 — 배율 그대로 옮기고, 닫으면 되돌린다
    await pick(page, RIGHTMOST);
    const shifted = await view(page);
    expect(shifted.zoom).toBeCloseTo(moved.zoom, 6);
    expect(shifted.x).toBeLessThan(moved.x);
    await expectInside(page, RIGHTMOST);
    await closePanel(page);
    expectSameView(await view(page), moved);

    // 열린 동안 움직이면 저절로 되돌아가지 않고 닫아도 그대로다
    await pick(page, MIDDLE);
    await panBy(page, 15, 5);
    const own = await view(page);
    await page.waitForTimeout(400);
    expectSameView(await view(page), own);
    await closePanel(page);
    expectSameView(await view(page), own);
  });

  test('창 크기가 바뀐 직후 확대하고 오른쪽 끝 타입을 열어도 그 타입이 다 보이고, 닫으면 확대해 둔 화면이다 (WD-1851)', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1320, 840);
    // 크기 알림 뒤 맞춤(150ms)이 돌기 전에 조작한다 — cytoscape 가 새 크기를 읽는 순간 확대하고 타입을 고른다.
    await page.evaluate((type) => {
      const win = window as unknown as {
        __acted?: { zoom: number; x: number; y: number };
        __ontologySchemaCy: {
          one(event: string, fn: () => void): void;
          zoom(level?: number): number;
          pan(): { x: number; y: number };
        };
      };
      const cy = win.__ontologySchemaCy;
      cy.one('resize', () => {
        cy.zoom(cy.zoom() * 1.05);
        win.__acted = { zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y };
        Array.from(document.querySelectorAll<HTMLElement>('[role="group"][aria-label^="지식 모델 타입"] button'))
          .find((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').startsWith(`${type} — `))!
          .click();
      });
    }, RIGHTMOST);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByTestId('type-detail-panel')).toBeVisible();
    await settle(page);
    const acted = await page.evaluate(() => (window as unknown as { __acted: View }).__acted);
    const shown = await view(page);
    expect(shown.zoom).toBeCloseTo(acted.zoom, 6);
    expect(shown.x).toBeLessThan(acted.x); // 옮기지 않으면 옆 패널에 밀려 보이지 않는 자리다
    await expectInside(page, RIGHTMOST);

    await closePanel(page);
    expectSameView(await view(page), acted);
  });

  test('타입을 연 직후 옮긴 화면은 옆 패널이 붙은 뒤에도 그대로고, 그 타입이 화면 밖이어도 되돌리지 않는다 (WD-1851)', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800);
    // 패널이 붙어 줄어든 폭을 cytoscape 가 읽는 순간(미뤄 둔 타입 옮기기가 돌기 전) 그 타입이 벗어나게 끈다.
    await evalCy(page, (cy, win) => {
      cy.one('resize', () => {
        cy.panBy({ x: 150, y: 0 });
        win.__acted = { zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y };
      });
    });
    await pick(page, RIGHTMOST);
    const acted = await evalCy<View>(page, (_cy, win) => win.__acted);
    expectSameView(await view(page), acted);
    expect(await overflow(page, RIGHTMOST)).toBeGreaterThan(0); // 보였다면 옮길 까닭이 없어 덮는 결함을 재지 못한다

    await closePanel(page);
    expectSameView(await view(page), acted);
  });

  test('열자마자 바로 닫으면 처음 화면 그대로다', async ({ authenticatedPage: page }) => {
    await openModel(page, 1280, 800);
    const before = await view(page);
    await choose(page, RIGHTMOST);
    await closePanel(page);
    expectSameView(await view(page), before);
  });

  for (const [width, height] of [
    [1280, 800],
    [1440, 900],
  ]) {
    test(`수정 모드 ${width}px: 편집 패널에도 같은 한계가 걸리고 고른 타입이 다 보인다`, async ({
      authenticatedPage: page,
    }) => {
      await openModel(page, width, height);
      const before = await view(page);
      await page.getByRole('button', { name: '수정 모드' }).click();
      await expect(page.getByTestId('model-outline')).toBeVisible();
      await settle(page);
      const limit = Math.min(10 / 12, before.zoom) - 1e-6;
      expect((await view(page)).zoom).toBeGreaterThanOrEqual(limit);

      for (const type of [LEFTMOST, RIGHTMOST, LEFTMOST]) {
        await page.getByTestId(`outline-entity-${idOf(type)}`).click();
        await expectInside(page, type);
        await settle(page);
        expect((await view(page)).zoom).toBeGreaterThanOrEqual(limit);
      }

      // 관계를 고르면 그 관계의 양 끝 타입이 다 보인다 — 왼쪽 끝과 오른쪽 끝의 관계를 이어서 고른다
      for (const relation of [SCHEMA.relations[0], SCHEMA.relations[4], SCHEMA.relations[0]]) {
        await page.getByTestId(`outline-relation-${relation.id}`).click();
        await expectInside(page, relation.subject);
        await expectInside(page, relation.object);
        await settle(page);
        expect((await view(page)).zoom).toBeGreaterThanOrEqual(limit);
      }
    });
  }

  test('패널을 닫고 크기가 다시 맞춰지기 전에 다른 타입을 열어도 그 타입이 다 보인다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800);
    await pick(page, LEFTMOST);
    const narrow = await evalCy<number>(page, (cy) => cy.width());
    // 재맞춤(크기 반영 150ms 뒤)보다 먼저 열도록 화면 안에서 이어 누른다
    await page.evaluate(
      async ({ type, width }) => {
        const cy = (window as unknown as { __ontologySchemaCy: { width(): number } }).__ontologySchemaCy;
        document.querySelector<HTMLElement>('[aria-label="상세 패널 닫기"]')!.click();
        while (cy.width() === width) await new Promise((resolve) => requestAnimationFrame(resolve));
        const item = Array.from(
          document.querySelectorAll<HTMLElement>('[role="group"][aria-label^="지식 모델 타입"] button'),
        ).find((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').startsWith(`${type} — `));
        item!.click();
      },
      { type: RIGHTMOST, width: narrow },
    );
    await expect(page.getByTestId('type-detail-panel')).toBeVisible();
    await settle(page);
    await expectInside(page, RIGHTMOST);
    expect(await nameSize(page)).toBeGreaterThanOrEqual(READABLE_NAME);
  });

  test('수정 모드: 고른 타입으로 옮기는 도중에 캔버스를 누르면 그 자리에서 멈춘다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800);
    await page.getByRole('button', { name: '수정 모드' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await settle(page);
    await page.getByTestId(`outline-entity-${idOf(LEFTMOST)}`).click();
    await settle(page);
    const box = (await page.getByTestId('schema-graph').boundingBox())!;

    await page.getByTestId(`outline-entity-${idOf(RIGHTMOST)}`).click();
    await page.mouse.move(box.x + box.width / 2, box.y + 10); // 타입이 없는 위쪽 빈 곳
    await waitMoving(page);
    await page.mouse.down();
    const stopped = await view(page);
    await page.waitForTimeout(400);
    expectSameView(await view(page), stopped);
    await page.mouse.up();
  });

  /** 상세를 연 채 화면 밖의 오른쪽 끝 타입을 골라, 그쪽으로 옮기는 이동이 막 시작된 때까지 기다린다. 마우스는 빈 곳에 둔다. */
  async function startReveal(page: Page) {
    await openModel(page, 1280, 800);
    await pick(page, LEFTMOST);
    const box = (await page.getByTestId('schema-graph').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 10); // 타입이 없는 위쪽 빈 곳
    await tapType(page, RIGHTMOST);
    await waitMoving(page);
  }

  test('읽기 모드: 옮기는 도중에 누르면 멈추고, 그대로 떼면 마저 옮긴다', async ({ authenticatedPage: page }) => {
    await startReveal(page);
    await page.mouse.down();
    const stopped = await view(page);
    await page.waitForTimeout(400);
    expectSameView(await view(page), stopped);
    expect(await overflow(page, RIGHTMOST)).toBeGreaterThan(0.5);

    // 캔버스를 누른 손가락이 남은 채 다른 손가락만 떼면 아직 누르고 있는 것이다
    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="schema-graph"] canvas')!;
      window.dispatchEvent(new TouchEvent('touchend', { touches: [new Touch({ identifier: 1, target })] }));
    });
    await page.waitForTimeout(500);
    expectSameView(await view(page), stopped);

    await page.mouse.up();
    await expectInside(page, RIGHTMOST);
  });

  test('읽기 모드: 옮기는 도중에 휠을 옆으로만 굴리면 확대되지 않으므로 이동을 마저 한다', async ({
    authenticatedPage: page,
  }) => {
    await startReveal(page);
    const { zoom } = await view(page);
    await page.mouse.wheel(80, 0);
    await expectInside(page, RIGHTMOST);
    expect((await view(page)).zoom).toBeCloseTo(zoom, 6);
  });

  test('수정 모드: 앞선 이동이 끝나기 전에 다른 타입을 골라도 그 타입이 보인다', async ({ authenticatedPage: page }) => {
    await openModel(page, 1280, 800);
    await page.getByRole('button', { name: '수정 모드' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await page.getByTestId(`outline-entity-${idOf(LEFTMOST)}`).click();
    await settle(page);
    await page.getByTestId(`outline-entity-${idOf(RIGHTMOST)}`).click();
    await waitMoving(page);
    await page.getByTestId(`outline-entity-${idOf(LEFTMOST)}`).click();
    await settle(page);
    await expectInside(page, LEFTMOST);
  });

  test('수정 모드: 타입을 두 번 눌러 연 이름 입력 중에 확대하면, 입력을 닫아도 그 화면이 남는다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800);
    await page.getByRole('button', { name: '수정 모드' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await page.getByTestId(`outline-entity-${idOf(LEFTMOST)}`).click();
    await settle(page);
    const at = await evalCy<{ x: number; y: number }>(page, (cy) => {
      const rect = cy.container().getBoundingClientRect();
      const pos = cy.nodes('[label = "Building"]').renderedPosition();
      return { x: rect.left + pos.x, y: rect.top + pos.y };
    });
    await page.mouse.dblclick(at.x, at.y);
    await expect(page.getByTestId('canvas-rename-input')).toBeVisible();
    // 입력이 떠 있는 채 화면을 움직여 그 타입이 잘리게 한다(휠 확대와 같은 결과를 한 번에 만든다)
    await panBy(page, -150, 0);
    const own = await view(page);
    expect(await overflow(page, LEFTMOST)).toBeGreaterThan(0.5);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('canvas-rename-input')).toHaveCount(0);
    await page.waitForTimeout(700);
    expectSameView(await view(page), own);
  });

  test('수정 모드: 이동을 끊고 연 이름 입력 중에 확대하면, 입력을 닫아도 그 화면이 남는다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800);
    await page.getByRole('button', { name: '수정 모드' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await page.getByTestId(`outline-entity-${idOf(LEFTMOST)}`).click();
    await settle(page);
    const box = (await page.getByTestId('schema-graph').boundingBox())!;
    await page.getByTestId(`outline-entity-${idOf(RIGHTMOST)}`).click();
    await page.mouse.move(box.x + box.width / 2, box.y + 10); // 타입이 없는 위쪽 빈 곳
    await waitMoving(page);
    await page.mouse.dblclick(box.x + box.width / 2, box.y + 10);
    await expect(page.getByTestId('canvas-create-input')).toBeVisible();
    await page.waitForTimeout(500); // 손을 뗀 뒤의 이동 예약이 지나가게

    const start = await view(page);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20);
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await view(page)).zoom).toBeGreaterThan(start.zoom);
    const zoomed = await view(page);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('canvas-create-input')).toHaveCount(0);
    await page.waitForTimeout(700);
    expectSameView(await view(page), zoomed);
  });

  test('읽기 모드: 옮기는 도중에 끌거나 휠로 확대하면 그 화면이 남고, 닫아도 그대로다', async ({
    authenticatedPage: page,
  }) => {
    await startReveal(page);
    const start = await view(page);
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await view(page)).zoom).toBeGreaterThan(start.zoom);
    const zoomed = await view(page);
    await page.waitForTimeout(400);
    expectSameView(await view(page), zoomed);

    // 왼쪽 끝 타입을 화면 밖에 두고, 그쪽으로 옮기는 도중에 끈다
    await panBy(page, -400, 0);
    await tapType(page, LEFTMOST);
    await waitMoving(page);
    const box = (await page.getByTestId('schema-graph').boundingBox())!;
    await page.mouse.down();
    const held = await view(page);
    await page.mouse.move(box.x + box.width / 2 - 60, box.y + 40, { steps: 4 });
    await page.mouse.up();
    const dragged = await view(page);
    expect(dragged.x).toBeLessThan(held.x - 30);
    await page.waitForTimeout(700);
    expectSameView(await view(page), dragged);

    await closePanel(page);
    expectSameView(await view(page), dragged);
  });

  for (const drag of [false, true]) {
    test(`수정 모드: 누르고 있는 동안 고른 타입은 손을 뗄 때 ${drag ? '화면을 끌었으면 옮기지 않는다' : '보이게 옮긴다'}`, async ({
      authenticatedPage: page,
    }) => {
      await openModel(page, 1280, 800);
      await page.getByRole('button', { name: '수정 모드' }).click();
      await expect(page.getByTestId('model-outline')).toBeVisible();
      await page.getByTestId(`outline-entity-${idOf(LEFTMOST)}`).click();
      await settle(page);
      const box = (await page.getByTestId('schema-graph').boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 10); // 타입이 없는 위쪽 빈 곳
      await page.mouse.down();
      const pressed = await view(page);
      // 마우스를 누른 채 목록에서 고른다(키보드·다른 손가락) — 옮기기 예약(300ms)이 지나도 화면은 그대로다
      await page.getByTestId(`outline-entity-${idOf(RIGHTMOST)}`).evaluate((el) => (el as HTMLElement).click());
      await page.waitForTimeout(500);
      expectSameView(await view(page), pressed);

      if (drag) await page.mouse.move(box.x + box.width / 2 + 40, box.y + 30, { steps: 4 });
      await page.mouse.up();
      if (!drag) {
        await expectInside(page, RIGHTMOST);
        return;
      }
      const dragged = await view(page);
      expect(dragged.x).toBeGreaterThan(pressed.x);
      await page.waitForTimeout(700);
      expectSameView(await view(page), dragged);
    });
  }

  test('움직여 둔 화면에서 수정 모드에 들어가면 배율을 지키고, 고른 타입이 가려질 때만 옮기며, 나오면 움직여 둔 화면이다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800);
    await nudgeView(page);
    const moved = await view(page);

    const toggle = page.getByRole('button', { name: '수정 모드' });
    await toggle.click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await settle(page);
    expectSameView(await view(page), moved);

    await page.getByTestId(`outline-entity-${idOf(RIGHTMOST)}`).click();
    await expectInside(page, RIGHTMOST);
    await settle(page);
    const shifted = await view(page);
    expect(shifted.zoom).toBeCloseTo(moved.zoom, 6);
    expect(shifted.x).toBeLessThan(moved.x);

    await toggle.click();
    await expect(page.getByTestId('model-inspector')).toHaveCount(0);
    await settle(page);
    expectSameView(await view(page), moved);
  });

  test('수정 모드: 고른 타입을 화면 밖으로 밀어 둔 뒤 다른 자리의 입력을 취소해도 화면이 되돌아가지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800);
    await page.getByRole('button', { name: '수정 모드' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await page.getByTestId(`outline-entity-${idOf(LEFTMOST)}`).click();
    await settle(page);
    // 이동 예약(300ms)이 끝난 뒤, 고른 타입이 왼쪽으로 벗어나게 민다
    await panBy(page, -150, 0);
    const own = await view(page);
    expect(await overflow(page, LEFTMOST)).toBeGreaterThan(0.5);

    const box = (await page.getByTestId('schema-graph').boundingBox())!;
    await page.mouse.dblclick(box.x + box.width - 20, box.y + 20); // 타입이 없는 빈 곳
    await expect(page.getByTestId('canvas-create-input')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('canvas-create-input')).toHaveCount(0);
    await page.waitForTimeout(500);
    expectSameView(await view(page), own);
  });

  test('수정 모드: 가장자리에 걸친 타입을 두 번 누르면 이름 입력이 뜨고 타입 추가 입력은 뜨지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 800);
    await page.getByRole('button', { name: '수정 모드' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await settle(page);
    // 가장 왼쪽 타입의 중심이 왼쪽 끝에서 23px 에 오게 밀어, 라벨을 포함한 상자(반폭 약 30px)가 살짝 걸치게 둔다.
    // 상자 왼쪽 가장자리 가까이를 누른다 — 첫 누름에 화면이 바로 옮겨지면 두 번째 누름이 상자를 벗어나는 자리다.
    const clip = () =>
      evalCy<{ x: number; y: number }>(page, (cy) => {
        const node = cy.nodes('[label = "Building"]');
        cy.panBy({ x: 23 - node.renderedPosition().x, y: 0 });
        const rect = cy.container().getBoundingClientRect();
        return { x: rect.left + 3, y: rect.top + node.renderedPosition().y };
      });

    // 한 번 누르면 두 번 누르기 간격(250ms)이 지난 뒤에야 옮긴다 — 부하에 흔들리지 않게 브라우저 안에서 잰다.
    const once = await clip();
    await page.evaluate(() => {
      const w = window as unknown as {
        __ontologySchemaCy: { one(event: string, handler: () => void): void };
        __revealDelay?: number;
      };
      w.__ontologySchemaCy.one('tapend', () => {
        const pressed = performance.now();
        w.__ontologySchemaCy.one('pan', () => {
          w.__revealDelay = performance.now() - pressed;
        });
      });
    });
    await page.mouse.click(once.x, once.y);
    await expectInside(page, LEFTMOST);
    const delay = await page.evaluate(() => (window as unknown as { __revealDelay?: number }).__revealDelay);
    expect(delay).toBeGreaterThanOrEqual(250);
    await settle(page);

    const twice = await clip();
    await page.mouse.dblclick(twice.x, twice.y);
    await expect(page.getByTestId('canvas-rename-input')).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByTestId('canvas-rename-input')).toBeVisible();
    await expect(page.getByTestId('canvas-create-input')).toHaveCount(0);

    // 입력을 닫으면 잘려 있던 타입이 보이게 들어온다
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('canvas-rename-input')).toHaveCount(0);
    await expectInside(page, LEFTMOST);
  });

  test('본문이 좁아 편집 패널이 캔버스 자리를 대신했다가 닫히면 캔버스가 그대로 돌아온다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/ai/sessions', []);
    await page.setViewportSize({ width: 1024, height: 800 });
    await setupOntologyMocks(page);
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await page.getByRole('button', { name: '수정 모드' }).click();
    await page.getByText('AI 어시스턴트').first().click();
    await expect(page.getByTestId('ai-side-panel')).toBeVisible();
    await waitForSchemaCanvas(page);
    await expect.poll(async () => (await page.locator('main').boundingBox())!.width).toBeLessThan(500);
    await settle(page);
    const before = await view(page);

    await page.evaluate(() => {
      (window as unknown as { __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void } } }).__ontologySchemaCy
        .nodes('[label = "Building"]')
        .emit('tap');
    });
    await expect(page.getByTestId('schema-graph')).toBeHidden();
    await page.waitForTimeout(500); // 숨은 동안의 크기 반영·이동 예약이 지나가게
    await page.getByRole('button', { name: '편집 패널 닫기' }).click();
    await expect(page.getByTestId('schema-graph')).toBeVisible();
    await settle(page);
    expectSameView(await view(page), before);
    await expectInside(page);
  });
});

test.describe('지식 모델 — 좁은 본문의 수정 모드 (WD-1869)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  /**
   * 본문 800px(창 1088px)에서 수정 모드에 들어간다. 이 대역(640~856px)에서는 목록이 접기 막대로 줄고,
   * 펼치거나 고르면 캔버스 영역 폭이 바뀐다 — 본문 폭이 정말 그 대역인지 재어 본다.
   */
  async function openNarrowEditing(page: Page) {
    await openModel(page, 1088, 800);
    await page.getByRole('button', { name: '수정 모드' }).click();
    await expect(page.getByRole('button', { name: '목록 펼치기' })).toBeVisible();
    await settle(page);
    const body = await page.evaluate(
      () => document.querySelector('[class~="@container/kg-body"]')!.getBoundingClientRect().width,
    );
    expect(body).toBeGreaterThanOrEqual(640);
    expect(body).toBeLessThan(856);
  }

  /** 캔버스 빈 자리를 누르고 있는다 — 그동안 늦춘 선택은 알리지 않으므로 「늦추는 사이 응답이 옴」을 시간에 기대지 않고 만든다. */
  async function pressEmptyCanvas(page: Page) {
    const canvas = (await page.getByTestId('schema-graph').boundingBox())!;
    await page.mouse.move(canvas.x + 5, canvas.y + 5);
    await page.mouse.down();
  }

  /** 목록을 펼쳐 만들기 폼을 열고 Sensor 타입을 제출한다. */
  async function submitSensor(page: Page) {
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await page.getByRole('button', { name: '타입 추가' }).first().click();
    await page.locator('#new-entity-type-name').fill('Sensor');
    await page.keyboard.press('Enter');
  }

  /** 타입 이름 입력을 열어 두고 목록 검색칸으로 옮긴 뒤 목록을 접는다 — 늦춘 선택이 버려진다. */
  async function leaveRenameForSearch(page: Page, type: string) {
    const at = await nodeCenter(page, type);
    await page.mouse.dblclick(at.x, at.y);
    await expect(page.getByTestId('canvas-rename-input')).toBeVisible();
    await page.getByRole('textbox', { name: '타입 검색' }).click();
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: '목록 접기' }).click();
    await expect(page.getByRole('button', { name: '목록 펼치기' })).toBeVisible();
  }

  /** 가장 오른쪽 타입에 이어진 관계 선의 가운데(화면 좌표)와 그 관계 id */
  const rightmostEdge = (page: Page) =>
    evalCy<{ id: number; x: number; y: number }>(page, (cy) => {
      const edge = cy.nodes('[label = "Regulation"]').connectedEdges().first();
      const rect = cy.container().getBoundingClientRect();
      const mid = edge.renderedMidpoint();
      return { id: edge.data('relationId'), x: rect.left + mid.x, y: rect.top + mid.y };
    });

  test('확대해 둔 화면은 펼친 목록에서 타입을 골라도 배율을 지킨다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await settle(page);
    await nudgeView(page);
    const own = await view(page);

    // 고르면 목록이 접히고 편집 패널이 붙는다 — 캔버스 영역 폭은 바뀌지만 창은 그대로다
    await page.getByTestId(`outline-entity-${idOf(RIGHTMOST)}`).click();
    await expect(page.getByTestId('model-inspector')).toBeVisible();
    await settle(page);
    expect((await view(page)).zoom).toBeCloseTo(own.zoom, 6);
    await expectInside(page, RIGHTMOST);
  });

  test('확대해 둔 화면도 창 폭을 바꾸면 다시 맞춘다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    await nudgeView(page);
    const own = await view(page);

    await page.setViewportSize({ width: 1040, height: 800 });
    await settle(page);
    expect((await view(page)).zoom).not.toBeCloseTo(own.zoom, 6);
    await expectInside(page);
  });

  /** 편집 패널의 타입 이름 칸 */
  const inspectorName = (page: Page, type: string) => page.locator(`#entity-type-${idOf(type)}`);

  for (const type of [LEFTMOST, RIGHTMOST]) {
    test(`처음 고르는 타입(${type})을 두 번 누르면 이름 입력이 그 타입 위에 뜬다`, async ({ authenticatedPage: page }) => {
      await openNarrowEditing(page);
      const at = await nodeCenter(page, type);
      await page.mouse.click(at.x, at.y);
      // cytoscape 는 250ms 안의 두 번째 누름만 두 번 누르기로 본다 — 부하로 늦어져도 그 안에 들게 여유를 둔다.
      await page.waitForTimeout(120);
      await page.mouse.click(at.x, at.y);

      const input = page.getByTestId('canvas-rename-input');
      await expect(input).toBeVisible();
      await expect(input).toHaveValue(type);
      await expect(page.getByTestId('canvas-create-input')).toHaveCount(0);
      // 입력 상자 중심과 노드 중심의 거리 — 입력하는 동안 타입에서 떨어지지 않아야 한다
      const gap = async () => {
        const box = (await input.boundingBox())!;
        const node = await nodeCenter(page, type);
        return Math.hypot(box.x + box.width / 2 - node.x, box.y + box.height / 2 - node.y);
      };
      const first = await gap();
      await page.waitForTimeout(500);
      expect(Math.abs((await gap()) - first)).toBeLessThanOrEqual(1);

      // 입력을 닫으면 미뤄 둔 선택이 이어진다
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('model-inspector')).toBeVisible();
      await expect(inspectorName(page, type)).toHaveValue(type);
      await expectInside(page, type);
    });
  }

  test('한 번 누르면 잠시 뒤 편집 패널이 붙고 그 타입이 보인다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    const at = await nodeCenter(page, RIGHTMOST);
    await page.mouse.click(at.x, at.y);
    await expect(page.getByTestId('model-inspector')).toBeVisible();
    await expect(inspectorName(page, RIGHTMOST)).toHaveValue(RIGHTMOST);
    await expectInside(page, RIGHTMOST);
  });

  test('늦추는 사이 다른 타입을 고르면 그것만 선택된다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    // 마우스로 이어 누르지 않고 캔버스 누름을 직접 낸다 — cytoscape 는 자리가 달라도 250ms 안의 두 번째 누름을 두 번 누르기로 본다.
    await tapType(page, LEFTMOST, RIGHTMOST);
    await page.waitForTimeout(600);
    await expect(inspectorName(page, RIGHTMOST)).toHaveValue(RIGHTMOST);
    await expect(inspectorName(page, LEFTMOST)).toHaveCount(0);
  });

  // 아래 두 시험의 두 번째 조작은 DOM click 으로 바로 보낸다 — Playwright 의 조작 가능 확인이 늦추는 시간(300ms)을 넘기지 않게.
  test('늦추는 사이 목록에서 고른 타입을 덮지 않는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await settle(page);
    const left = await nodeCenter(page, LEFTMOST);
    await page.mouse.click(left.x, left.y);
    await page.getByTestId(`outline-entity-${idOf(RIGHTMOST)}`).evaluate((el) => (el as HTMLElement).click());
    await page.waitForTimeout(600);
    await expect(inspectorName(page, RIGHTMOST)).toHaveValue(RIGHTMOST);
    await expect(inspectorName(page, LEFTMOST)).toHaveCount(0);
  });

  test('늦추는 사이 수정 모드를 끄면 선택하지 않는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    const toggle = page.getByRole('button', { name: '수정 모드' });
    const left = await nodeCenter(page, LEFTMOST);
    await page.mouse.click(left.x, left.y);
    await toggle.evaluate((el) => (el as HTMLElement).click());
    await page.waitForTimeout(600);
    await expect(page.getByTestId('model-inspector')).toHaveCount(0);
    // 알리지 못한 누름의 선택 표시도 남지 않는다
    expect(await evalCy<number>(page, (cy) => cy.$(':selected').length)).toBe(0);

    await toggle.click();
    await expect(page.getByRole('button', { name: '목록 펼치기' })).toBeVisible();
    await page.waitForTimeout(600);
    // 좁은 본문에서는 고른 것이 없으면 편집 패널이 DOM 에만 있고 보이지 않는다
    await expect(page.getByTestId('model-inspector')).toBeHidden();
  });

  test('늦추는 사이 관계를 고르면 타입을 고르지 않는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    await page.evaluate((label) => {
      const cy = (window as unknown as {
        __ontologySchemaCy: { nodes(sel: string): { emit(e: string): void }; edges(sel: string): { first(): { emit(e: string): void } } };
      }).__ontologySchemaCy;
      cy.nodes(`[label = "${label}"]`).emit('tap');
      cy.edges('[relationId]').first().emit('tap');
    }, LEFTMOST);
    await page.waitForTimeout(600);
    await expect(page.getByTestId('model-inspector')).toBeVisible();
    await expect(inspectorName(page, LEFTMOST)).toHaveCount(0);
  });

  test('알릴 때 캔버스를 누르고 있으면 손을 뗀 뒤에 선택한다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    // 누름은 직접 내고, 마우스로는 빈 자리를 누르고 있는다 — 마우스로 두 번 누르면 두 번 누르기가 된다.
    await pressEmptyCanvas(page);
    await tapType(page, LEFTMOST);
    await page.waitForTimeout(600);
    await expect(page.getByTestId('model-inspector')).toBeHidden();
    await page.mouse.up();
    await expect(inspectorName(page, LEFTMOST)).toHaveValue(LEFTMOST);
  });

  test('이름 입력을 두고 「타입 추가」를 누르면 늦은 선택이 폼을 닫지 않는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await settle(page);
    const at = await nodeCenter(page, LEFTMOST);
    await page.mouse.dblclick(at.x, at.y);
    await expect(page.getByTestId('canvas-rename-input')).toBeVisible();

    await page.getByRole('button', { name: '타입 추가' }).first().click();
    await expect(page.getByTestId('canvas-rename-input')).toHaveCount(0);
    await page.waitForTimeout(600);
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    await expect(inspectorName(page, LEFTMOST)).toHaveCount(0);
  });

  test('이름 입력을 두고 「목록 펼치기」를 누르면 목록이 도로 접히지 않는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    const at = await nodeCenter(page, LEFTMOST);
    await page.mouse.dblclick(at.x, at.y);
    await expect(page.getByTestId('canvas-rename-input')).toBeVisible();

    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await page.waitForTimeout(600);
    await expect(page.getByTestId(`outline-entity-${idOf(LEFTMOST)}`)).toBeVisible();
    // 버린 누름의 선택 표시도 남지 않는다
    expect(await evalCy<number>(page, (cy) => cy.$(':selected').length)).toBe(0);
  });

  test('누르고 곧바로 Delete 를 누르면 방금 누른 타입을 지울지 묻는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    // 먼저 다른 타입을 고르고 목록을 펼친다 — 고른 것이 있어도 편집 패널이 숨어 선택을 늦추는 상태다.
    const right = await nodeCenter(page, RIGHTMOST);
    await page.mouse.click(right.x, right.y);
    await expect(inspectorName(page, RIGHTMOST)).toBeVisible();
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await settle(page);

    const left = await nodeCenter(page, LEFTMOST);
    await page.mouse.click(left.x, left.y);
    await page.keyboard.press('Delete');
    await expect(page.getByRole('alertdialog')).toContainText(LEFTMOST);
  });

  test('버린 누름의 표시는 지우고 고른 타입의 표시를 되돌린다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    const right = await nodeCenter(page, RIGHTMOST);
    await page.mouse.click(right.x, right.y);
    await expect(inspectorName(page, RIGHTMOST)).toBeVisible();
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await settle(page);

    // 다른 타입의 이름 입력을 두고 목록을 접는다 — 고른 타입은 그대로다
    const left = await nodeCenter(page, LEFTMOST);
    await page.mouse.dblclick(left.x, left.y);
    await expect(page.getByTestId('canvas-rename-input')).toBeVisible();
    await page.getByRole('button', { name: '목록 접기' }).click();
    await page.waitForTimeout(600);
    await expect(inspectorName(page, RIGHTMOST)).toHaveValue(RIGHTMOST);
    expect(await evalCy<string>(page, (cy) => cy.$(':selected').data('label'))).toBe(RIGHTMOST);
  });

  test('이름 입력을 두고 목록 검색칸에서 치면 목록이 접히지 않고 친 글자가 남는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await settle(page);
    const at = await nodeCenter(page, LEFTMOST);
    await page.mouse.dblclick(at.x, at.y);
    await expect(page.getByTestId('canvas-rename-input')).toBeVisible();

    const search = page.getByRole('textbox', { name: '타입 검색' });
    await search.click();
    await page.keyboard.type('Bui');
    await page.waitForTimeout(600);
    await expect(search).toHaveValue('Bui');
    await expect(search).toBeFocused();
    await expect(inspectorName(page, LEFTMOST)).toHaveCount(0);
  });

  test('늦추는 사이 앞서 고른 타입의 삭제 응답이 와도 방금 누른 타입을 고른다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    const path = `/api/v1/ontology/1/entity-types/${idOf(RIGHTMOST)}`;
    await mockApi(page, 'DELETE', path, createEntityTypeDeletion());
    const held = await holdRequests(page, path, 'DELETE');
    await tapType(page, RIGHTMOST);
    await expect(inspectorName(page, RIGHTMOST)).toBeVisible();
    await page.keyboard.press('Delete');
    await page.getByTestId('entity-delete-confirm').click();
    await expect.poll(() => held.count()).toBe(1);
    // 목록을 펼치면 고른 것이 있어도 편집 패널이 숨어 다음 누름이 늦춰진다
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await settle(page);

    await pressEmptyCanvas(page);
    await tapType(page, LEFTMOST);
    held.release();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '5');
    await page.mouse.up();
    await expect(inspectorName(page, LEFTMOST)).toHaveValue(LEFTMOST);
  });

  test('늦추는 사이 온 만들기 응답이 방금 누른 타입을 덮지 않는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    const path = '/api/v1/ontology/1/entity-types';
    const created = { id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] } as const;
    await mockApi(page, 'POST', path, createEntityTypeMutation({ ...created, properties: [] }));
    const held = await holdRequests(page, path, 'POST');
    await submitSensor(page);
    await expect.poll(() => held.count()).toBe(1);
    await page.getByRole('button', { name: '편집 패널 닫기' }).click();
    await settle(page);

    await pressEmptyCanvas(page);
    await tapType(page, LEFTMOST);
    held.release();
    await expect(page.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '7');
    await page.mouse.up();
    await expect(inspectorName(page, LEFTMOST)).toHaveValue(LEFTMOST);
    await expect(page.locator('#entity-type-7')).toHaveCount(0);
  });

  test('만들기 응답을 기다리다 누른 타입의 선택이 버려져도 제출한 폼이 남지 않는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    const held = await holdRequests(page, '/api/v1/ontology/1/entity-types', 'POST');
    await submitSensor(page);
    await expect.poll(() => held.count()).toBe(1);
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await settle(page);

    await leaveRenameForSearch(page, LEFTMOST);
    await expect(page.getByTestId('entity-inspector-create')).toHaveCount(0);
  });

  test('만들기에 실패해 고치려고 남은 폼은 캔버스를 눌러도 적은 값과 함께 남는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    await mockApi(page, 'POST', '/api/v1/ontology/1/entity-types', { status: 400, message: '만들 수 없습니다' }, { status: 400 });
    await submitSensor(page);
    await expect(page.getByText('만들 수 없습니다').first()).toBeVisible();
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await settle(page);

    await leaveRenameForSearch(page, LEFTMOST);
    await expect(page.locator('#new-entity-type-name')).toHaveValue('Sensor');
  });

  test('타입을 누르고 곧바로 목록 검색칸으로 옮겨 치면 목록이 접히지 않는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    await page.getByRole('button', { name: '목록 펼치기' }).click();
    await settle(page);
    // 누름과 초점 이동을 한 번에 낸다 — 나눠 하면 느린 때 그사이 선택이 알려진다
    await evalCy(page, (cy) => {
      cy.nodes('[label = "Building"]').emit('tap');
      (document.querySelector('[aria-label="타입 검색"]') as HTMLElement).focus();
    });
    await page.keyboard.type('Bui');
    await page.waitForTimeout(600);
    await expect(page.getByRole('textbox', { name: '타입 검색' })).toHaveValue('Bui');
    await expect(inspectorName(page, LEFTMOST)).toHaveCount(0);
  });

  test('관계 선을 두 번 눌러도 두 번째 누름이 그 관계에 떨어진다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    // 편집 패널이 바로 붙으면 이 관계 선에서는 두 번째 누름이 패널이나 빈 곳에 떨어진다. 빈 곳에 떨어져 「타입 추가」 입력이
    // 뜨는지는 다시 맞추는 때에 달려 있어, 누름이 닿은 대상을 적어 본다.
    const edge = await rightmostEdge(page);
    await evalCy(page, (cy, win) => {
      win.__taps = [];
      cy.on('tap', (evt: { target: { data?(key: string): unknown } }) => win.__taps.push(evt.target.data?.('relationId') ?? null));
    });
    await page.mouse.click(edge.x, edge.y);
    await page.waitForTimeout(120);
    await page.mouse.click(edge.x, edge.y);
    await expect(page.getByTestId('relation-inspector')).toBeVisible();
    expect(await evalCy<unknown[]>(page, (_cy, win) => win.__taps)).toEqual([edge.id, edge.id]);
    await expect(page.getByTestId('canvas-create-input')).toHaveCount(0);
    expect(await evalCy<number>(page, (cy) => cy.$(':selected').data('relationId'))).toBe(edge.id);
  });

  test('이름을 저장하는 중에 관계 선을 눌러도 입력이 그 타입에 남는다', async ({ authenticatedPage: page }) => {
    await openNarrowEditing(page);
    const held = await holdRequests(page, `/api/v1/ontology/1/entity-types/${idOf(LEFTMOST)}`, 'PATCH');
    const at = await nodeCenter(page, LEFTMOST);
    await page.mouse.dblclick(at.x, at.y);
    const input = page.getByTestId('canvas-rename-input');
    await input.fill('Tower');
    await input.press('Enter');
    await expect.poll(() => held.count()).toBe(1);

    const edge = await rightmostEdge(page);
    await page.mouse.click(edge.x, edge.y);
    await page.waitForTimeout(600);
    await expect(input).toBeVisible();
    await expect(page.getByTestId('relation-inspector')).toHaveCount(0);
    // 고르지 않은 관계가 골라진 것처럼 보이지 않는다
    expect(await evalCy<string>(page, (cy) => cy.$(':selected').data('label'))).toBe(LEFTMOST);
  });
});

test.describe('수정 모드 — 고르기 전에는 편집 패널이 없다 (WD-1961)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  const item = (page: Page, type: string) => page.getByTestId(`outline-entity-${idOf(type)}`);
  const panel = (page: Page) => page.getByTestId('model-inspector');
  const closeButton = (page: Page) => page.getByRole('button', { name: '편집 패널 닫기' });
  const selectedCount = (page: Page) => evalCy<number>(page, (cy) => cy.$(':selected').length);

  /** 수정 모드를 켜고 목록이 뜬 뒤 화면이 멈출 때까지 기다린다 — 이때 편집 패널은 없어야 한다. */
  async function enterEditing(page: Page) {
    await page.getByRole('button', { name: '수정 모드' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await settle(page);
    await expect(panel(page)).toBeHidden();
  }

  /** ✕ 로 편집 패널을 닫고 화면이 멈출 때까지 기다린다. */
  async function closeEditPanel(page: Page) {
    await closeButton(page).click();
    await expect(panel(page)).toBeHidden();
    await settle(page);
  }

  test('1280px: 수정 모드를 켜도 도식 크기 그대로 다 보이고, 고르면 패널이 열리며 ✕ 로 닫으면 화면·초점이 돌아온다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 900);
    const before = await view(page);

    await enterEditing(page);
    const editing = await view(page);
    expect(editing.zoom).toBeCloseTo(before.zoom, 6);
    expect(await evalCy<number>(page, (cy) => cy.nodes().length)).toBe(6);
    await expectInside(page);
    await expect(page.getByText('왼쪽에서 타입 또는 관계를 선택하세요.')).toHaveCount(0);

    await item(page, LEFTMOST).click();
    await expect(panel(page)).toBeVisible();
    await expectInside(page, LEFTMOST);
    await settle(page);
    expect(await nameSize(page)).toBeGreaterThanOrEqual(READABLE_NAME);

    await closeEditPanel(page);
    expect(await selectedCount(page)).toBe(0);
    expectSameView(await view(page), editing);
    await expect(item(page, LEFTMOST)).toBeFocused();
  });

  test('1440px: 왼쪽·오른쪽 끝 타입을 각각 골라도 6개가 모두 보인다', async ({ authenticatedPage: page }) => {
    await openModel(page, 1440, 900);
    await enterEditing(page);

    for (const type of [LEFTMOST, RIGHTMOST]) {
      await item(page, type).click();
      await expect(panel(page)).toBeVisible();
      await settle(page);
      await expectInside(page);
      await closeEditPanel(page);
    }
  });

  test('1280px: 타입 20개도 수정 모드에서 모두 보인다', async ({ authenticatedPage: page }) => {
    await openModel(page, 1280, 900, wideSchema(19));
    await enterEditing(page);

    expect(await evalCy<number>(page, (cy) => cy.nodes().length)).toBe(20);
    await expectInside(page);
  });

  test('1280px: 직접 확대해 둔 화면은 골랐다 ✕ 로 닫아도 그대로다', async ({ authenticatedPage: page }) => {
    await openModel(page, 1280, 900);
    await enterEditing(page);
    await nudgeView(page);
    const own = await view(page);

    await item(page, RIGHTMOST).click();
    await expect(panel(page)).toBeVisible();
    await expectInside(page, RIGHTMOST);
    await settle(page);
    expect((await view(page)).zoom).toBeCloseTo(own.zoom, 6);

    await closeEditPanel(page);
    expectSameView(await view(page), own);
  });

  test('1280px: 패널이 닫힌 채 타입을 두 번 누르면 이름 입력이 그 타입 위에 뜬다', async ({ authenticatedPage: page }) => {
    await openModel(page, 1280, 900);
    await enterEditing(page);

    const at = await nodeCenter(page, RIGHTMOST);
    await page.mouse.dblclick(at.x, at.y);
    const input = page.getByTestId('canvas-rename-input');
    await expect(input).toHaveValue(RIGHTMOST);
    /** 입력 상자와 노드의 가로 중심 거리 */
    const gap = async () => {
      const box = (await input.boundingBox())!;
      return Math.abs(box.x + box.width / 2 - (await nodeCenter(page, RIGHTMOST)).x);
    };
    await expect.poll(gap).toBeLessThanOrEqual(2);
    await page.waitForTimeout(500); // 첫 누름의 선택이 뒤늦게 패널을 붙여 타입이 밀리지 않는지
    expect(await gap()).toBeLessThanOrEqual(2);
  });

  /** 타입을 두 번 눌러 새 이름을 저장하고, 응답이 붙잡힌 채로 둔다. 풀면 500 으로 실패한다. */
  async function saveNameHeld(page: Page, type: string) {
    const held = await holdApi(page, 'PATCH', `/api/v1/ontology/1/entity-types/${idOf(type)}`, 500, {
      status: 500,
      message: '저장하지 못했습니다',
    });
    const at = await nodeCenter(page, type);
    await page.mouse.dblclick(at.x, at.y);
    const input = page.getByTestId('canvas-rename-input');
    await input.fill('NewName');
    await input.press('Enter');
    await expect.poll(() => held.requests.length).toBe(1);
    return { input, held };
  }

  /** 입력 상자의 위쪽 가운데와 그 타입 중심의 거리(px) — 입력은 타입 중심에서 아래로 놓인다. */
  const distance = async (page: Page, type: string) => {
    const box = (await page.getByTestId('canvas-rename-input').boundingBox())!;
    const node = await nodeCenter(page, type);
    return Math.hypot(box.x + box.width / 2 - node.x, box.y - node.y);
  };

  test('1280px: 이름을 저장하는 중에 다른 타입을 골라 도식이 움직여도, 저장이 실패한 뒤에도 입력이 그 타입에 붙어 있다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 900);
    await enterEditing(page);
    const { input, held } = await saveNameHeld(page, MIDDLE);
    const before = await nodeCenter(page, MIDDLE);

    await item(page, LEFTMOST).click();
    await expect(panel(page)).toBeVisible();
    await settle(page);
    // 도식이 실제로 움직였을 때만 뜻이 있는 시험이다
    const after = await nodeCenter(page, MIDDLE);
    expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeGreaterThan(20);
    expect(await distance(page, MIDDLE)).toBeLessThanOrEqual(2);

    held.release();
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue('NewName');
    await settle(page);
    expect(await distance(page, MIDDLE)).toBeLessThanOrEqual(2);
  });

  test('1280px: 이름을 저장하는 중인 타입이 화면 밖으로 밀리면 입력은 가장자리에 온전히 보이고, ✕ 로 닫으면 그 타입으로 돌아온다', async ({
    authenticatedPage: page,
  }) => {
    await openModel(page, 1280, 900);
    await enterEditing(page);
    const { input } = await saveNameHeld(page, RIGHTMOST);

    await item(page, LEFTMOST).click();
    await expect(panel(page)).toBeVisible();
    await settle(page);
    expect(await overflow(page, RIGHTMOST)).toBeGreaterThan(0);
    const box = (await input.boundingBox())!;
    const canvas = (await page.getByTestId('schema-graph').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(canvas.x - 0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width + 0.5);

    await closeEditPanel(page);
    expect(await distance(page, RIGHTMOST)).toBeLessThanOrEqual(2);
  });
});

test.describe('지식 모델 — 관계 없는 타입이 많으면 여러 줄로 놓는다 (WD-2052)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  const typeName = (n: number) => `Type${String(n).padStart(2, '0')}`;

  /** Type01.. 타입 count 개와, links 의 [부모 번호, 자식 번호] 관계만 있는 모델 */
  function looseSchema(count: number, links: [number, number][] = []): OntologySchema {
    const entities = Array.from({ length: count }, (_, i) => ({ ...SCHEMA.entities[0], id: 7001 + i, type: typeName(i + 1) }));
    return {
      ...SCHEMA,
      entities,
      relations: links.map(([from, to], i) => ({
        ...SCHEMA.relations[0],
        id: 8000 + i,
        subject: typeName(from),
        object: typeName(to),
        subjectTypeId: 7000 + from,
        objectTypeId: 7000 + to,
      })),
    };
  }

  /** 타입 이름 → 노드의 세로 좌표(줄) */
  const rowOf = async (page: Page) =>
    new Map(
      await evalCy<[string, number][]>(page, (cy) =>
        cy.nodes().map((n: { data(key: string): string; position(): { y: number } }) => [
          n.data('label'),
          Math.round(n.position().y),
        ]),
      ),
    );

  /** 이름이 읽히는 크기이고 모든 타입이 캔버스 안에 있다. */
  async function expectReadableAndInside(page: Page) {
    expect(await nameSize(page)).toBeGreaterThanOrEqual(READABLE_NAME);
    await expectInside(page);
  }

  test('1440px: 타입 30개가 여러 줄로 읽히고, 상세 패널을 열고 닫아도 모두 보인다', async ({ authenticatedPage: page }) => {
    await openModel(page, 1440, 900, looseSchema(30));
    expect(new Set((await rowOf(page)).values()).size).toBeGreaterThanOrEqual(2);
    await expectReadableAndInside(page);
    const before = await view(page);

    // 패널을 열 때는 다시 배치하지 않으므로, 처음 배치가 패널 자리를 비워 뒀어야 한다.
    await pick(page, typeName(1));
    await expectReadableAndInside(page);

    await closePanel(page);
    expectSameView(await view(page), before);
  });

  test('한 줄로도 읽히던 타입 10개도 상세 패널을 열 때 양 끝이 잘리지 않는다', async ({ authenticatedPage: page }) => {
    await openModel(page, 1440, 900, looseSchema(10));
    await expectReadableAndInside(page);
    await pick(page, typeName(1));
    await expectReadableAndInside(page);
  });

  test('수정 모드에서 편집 패널을 열어도 30개가 모두 보인다', async ({ authenticatedPage: page }) => {
    await openModel(page, 1440, 900, looseSchema(30));
    await page.getByRole('button', { name: '수정 모드' }).click();
    await expect(page.getByTestId('model-outline')).toBeVisible();
    await settle(page);

    await page.getByRole('button', { name: '타입 추가' }).first().click();
    await expect(page.getByTestId('entity-inspector-create')).toBeVisible();
    await settle(page);
    await expectReadableAndInside(page);
  });

  test('이어진 타입은 위에 계층으로, 관계 없는 타입은 그 아래에 놓인다', async ({ authenticatedPage: page }) => {
    await openModel(page, 1440, 900, looseSchema(31, [[1, 2], [1, 3], [2, 4], [3, 5], [3, 6]]));
    const rows = await rowOf(page);
    const y = (n: number) => rows.get(typeName(n))!;
    expect(y(1)).toBeLessThan(y(2));
    expect(y(2)).toBeLessThan(y(4));
    const linkedBottom = Math.max(...[1, 2, 3, 4, 5, 6].map(y));
    const looseTop = Math.min(...Array.from({ length: 25 }, (_, i) => y(i + 7)));
    expect(looseTop).toBeGreaterThan(linkedBottom);
    await expectReadableAndInside(page);

    await pick(page, typeName(1));
    await expectReadableAndInside(page);
  });
});
