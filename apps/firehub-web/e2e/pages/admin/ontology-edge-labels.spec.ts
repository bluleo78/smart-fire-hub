import type { Page } from '@playwright/test';

import type { OntologySchema, Triple } from '@/types/ontology';

import { createOntologySchema } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { chip as aiChip, fullscreenMarker, mockSessions } from '../../fixtures/ai-fullscreen';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { evalCy, waitForSchemaCanvas } from '../../fixtures/schema-canvas';

/**
 * WD-1960 — 지식 모델 도식의 관계 이름이 서로 겹치지도 타입 상자에 가리지도 않는다.
 * cytoscape 는 이름을 선 한가운데에 두어, 한 타입에서 갈라지는 선들의 이름이 같은 높이에 몰려 겹쳤다.
 * 판정 근거(@layout): 실제 글자 폭과 캔버스 배치로 정해지는 기하라 happy-dom(캔버스 가짜)으로는 잴 수 없다.
 */

/** 같은 두 타입을 잇는 두 번째 관계(휜 선) */
const SPREAD_TO: Triple = {
  id: 7, subject: 'Incident', relation: 'SPREAD_TO', object: 'Building', description: '', subjectTypeId: 1, objectTypeId: 2,
};
/** 자기 자신을 잇는 관계 */
const ADJACENT_TO: Triple = {
  id: 8, subject: 'Building', relation: 'ADJACENT_TO', object: 'Building', description: '', subjectTypeId: 2, objectTypeId: 2,
};

/** 같은 타입의 두 번째·세 번째 자기 관계 */
const MORE_LOOPS: Triple[] = [
  { ...ADJACENT_TO, id: 9, relation: 'CONNECTED_TO' },
  { ...ADJACENT_TO, id: 10, relation: 'EVACUATES_TO' },
];

/** 기본 6타입에 관계를 더한 스키마 */
function extendedSchema(...extra: Triple[]): OntologySchema {
  return createOntologySchema({ relations: [...createOntologySchema().relations, ...extra] });
}

async function openSchema(page: Page, schema: OntologySchema) {
  await setupAdminAuth(page);
  await setupOntologyMocks(page);
  await mockApi(page, 'GET', '/api/v1/ontology/1', schema);
  await page.goto('/knowledge-graph/model');
  await waitForSchemaCanvas(page);
}

/* eslint-disable @typescript-eslint/no-explicit-any -- 브라우저에서 도는 cytoscape 요소라 타입 선언을 두지 않는다 */

/** 보이는 관계 이름끼리, 그리고 이름과 타입 상자가 겹치는 쌍(겹친 가로·세로 px 포함) */
function findOverlaps(page: Page): Promise<string[]> {
  return evalCy<string[]>(page, (cy) => {
    const visible = cy.elements().not('.filtered-out');
    const names = visible.edges().map((e: any) => ({
      name: e.data('label'),
      box: e.boundingBox({ includeNodes: false, includeEdges: false, includeLabels: true, includeOverlays: false }),
    }));
    const types = visible.nodes().map((n: any) => ({ name: n.data('label'), box: n.boundingBox({ includeLabels: false }) }));
    const found: string[] = [];
    names.forEach((a: any, i: number) => {
      for (const b of [...names.slice(i + 1), ...types]) {
        const w = Math.min(a.box.x2, b.box.x2) - Math.max(a.box.x1, b.box.x1);
        const h = Math.min(a.box.y2, b.box.y2) - Math.max(a.box.y1, b.box.y1);
        if (w > 0 && h > 0) found.push(`${a.name} × ${b.name} (${Math.round(w)}×${Math.round(h)})`);
      }
    });
    return found;
  });
}

/** 관계마다 이름을 옮긴 거리 — 저장한 값(data)이 아니라 실제로 그려지는 스타일 값을 읽는다 */
function readOffsets(page: Page) {
  return evalCy<Array<[string, number, number]>>(page, (cy) =>
    cy.edges().map((e: any) => [e.data('label'), Math.round(e.numericStyle('text-margin-x')), Math.round(e.numericStyle('text-margin-y'))]),
  );
}

/** 타입 필터의 Cause 를 끄거나 켜고, 캔버스에 반영될 때까지 기다린다 */
async function toggleCause(page: Page, hiddenCount: number) {
  await page.getByTestId('type-filter-list').getByRole('button', { name: /^Cause(\s|$)/ }).click();
  await expect.poll(() => evalCy<number>(page, (cy) => cy.nodes('.filtered-out').length)).toBe(hiddenCount);
}

test.describe('지식 모델 관계 이름이 겹치지 않는다 (WD-1960)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('갈라지는 선의 이름이 서로, 그리고 타입 상자와 겹치지 않는다', async ({ authenticatedPage: page }) => {
    await openSchema(page, createOntologySchema());

    expect(await findOverlaps(page)).toEqual([]);
  });

  test('타입을 껐다 켜면 남은 관계로 다시 정하고 옛 자리가 남지 않는다', async ({ authenticatedPage: page }) => {
    await openSchema(page, createOntologySchema());
    const before = await readOffsets(page);

    await toggleCause(page, 1);
    expect(await findOverlaps(page)).toEqual([]);

    await toggleCause(page, 0);
    expect(await findOverlaps(page)).toEqual([]);
    expect(await readOffsets(page)).toEqual(before);
  });

  test('겹칠 이름이 사라지면 옮겼던 이름이 선 한가운데로 돌아온다', async ({ authenticatedPage: page }) => {
    await openSchema(page, createOntologySchema());
    const isMoved = ([, dx, dy]: [string, number, number]) => dx !== 0 || dy !== 0;
    const moved = (await readOffsets(page)).filter(isMoved).map(([name]) => name);
    expect(moved.length).toBeGreaterThan(0);
    // 옮긴 이름 하나의 양 끝만 남기고 모두 끈다
    const kept = createOntologySchema().relations.find((r) => r.relation === moved[0])!;
    const others = createOntologySchema().entities.map((e) => e.type).filter((type) => type !== kept.subject && type !== kept.object);
    for (const type of others) {
      await page.getByTestId('type-filter-list').getByRole('button', { name: new RegExp(`^${type}(\\s|$)`) }).click();
    }
    await expect.poll(() => evalCy<number>(page, (cy) => cy.nodes('.filtered-out').length)).toBe(others.length);

    expect((await readOffsets(page)).find(([name]) => name === moved[0])).toEqual([moved[0], 0, 0]);
  });

  // 타입이 40개 이상이면 첫 채우기를 여러 작업에 나누고(WD-1722), 이름 자리는 배치·맞춤과 다른 작업에서 정한다.
  test('타입 40개 이상을 나눠 채워도 겹치는 이름을 비켜 놓는다', async ({ authenticatedPage: page }) => {
    const base = createOntologySchema();
    // 갈라지는 선은 기본 6타입 그대로 두고, 관계 없는 타입을 더해 40개를 넘긴다
    const extra = Array.from({ length: 36 }, (_, i) => ({ ...base.entities[1], id: 101 + i, type: `Extra${i}`, properties: [] }));
    await openSchema(page, createOntologySchema({ entities: [...base.entities, ...extra] }));

    const moved = (await readOffsets(page)).filter(([, dx, dy]) => dx !== 0 || dy !== 0);
    expect(moved.length).toBeGreaterThan(0);
    expect(await findOverlaps(page)).toEqual([]);
  });

  test('전체 화면에서 테마가 바뀌고 돌아와도 되돌린 좌표에 맞는 이름 자리다', async ({ authenticatedPage: page }) => {
    await mockSessions(page);
    await openSchema(page, createOntologySchema());
    // 좁은 사이드 패널 폭에서 견준다 — 전체 화면은 패널을 거쳐야 켜진다.
    await aiChip(page).click();
    await page.waitForTimeout(800);
    const before = await readOffsets(page);
    const textColor = () => evalCy<string>(page, (cy) => String(cy.nodes()[0].data('text')));
    const light = await textColor();

    await aiChip(page).click();
    await fullscreenMarker(page).waitFor({ state: 'visible' });
    await expect.poll(() => evalCy<number>(page, (cy) => cy.width())).toBe(0);
    // 색이 바뀌면 숨은 채(크기 0) 요소를 다시 만들어 배치한다.
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(textColor).not.toBe(light);
    await page.mouse.move(5, 500);
    await page.keyboard.press('Escape');
    await expect.poll(() => evalCy<number>(page, (cy) => cy.width())).toBeGreaterThan(0);

    await expect.poll(() => readOffsets(page)).toEqual(before);
  });
});

test.describe('지식 모델 관계 이름 — 휜 선·자기 관계 (WD-1960)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('자기 관계의 이름은 제자리에 두고 다른 이름이 피한다', async ({ authenticatedPage: page }) => {
    await openSchema(page, extendedSchema(ADJACENT_TO));

    expect(await findOverlaps(page)).toEqual([]);
    expect(await readOffsets(page)).toContainEqual(['ADJACENT_TO', 0, 0]);
  });

  test('한 타입에 자기 관계가 여럿이어도 이름이 서로 겹치지 않고, 다시 정해도 자리가 그대로다', async ({ authenticatedPage: page }) => {
    await openSchema(page, extendedSchema(ADJACENT_TO, ...MORE_LOOPS));

    expect(await findOverlaps(page)).toEqual([]);
    const before = await readOffsets(page);
    expect(before).toContainEqual(['ADJACENT_TO', 0, 0]);

    // 타입을 껐다 켜면 이미 옮긴 이름에서 다시 정한다 — 옮긴 거리가 쌓이면 안 된다
    await toggleCause(page, 1);
    await toggleCause(page, 0);
    expect(await findOverlaps(page)).toEqual([]);
    expect(await readOffsets(page)).toEqual(before);
  });

  // 나눠 채우는 경로(타입 40개 이상)는 이름 자리를 화면 맞춤 뒤에 정하므로, 바깥으로 옮긴 이름이 잘리지 않는지 본다.
  test('타입 40개 이상에서도 바깥으로 옮긴 자기 관계 이름까지 화면에 맞춘다', async ({ authenticatedPage: page }) => {
    const base = createOntologySchema();
    const extra = Array.from({ length: 36 }, (_, i) => ({ ...base.entities[1], id: 101 + i, type: `Extra${i}`, properties: [] }));
    // 맨 윗줄에 놓이는 타입에 자기 관계를 몰아 이름이 그래프 위쪽 끝을 넘게 한다
    const loops = Array.from({ length: 6 }, (_, i) => ({
      ...ADJACENT_TO, id: 20 + i, relation: `SELF_RELATION_${i}`, subject: 'Incident', object: 'Incident', subjectTypeId: 1, objectTypeId: 1,
    }));
    await openSchema(page, createOntologySchema({ entities: [...base.entities, ...extra], relations: [...base.relations, ...loops] }));

    // 이름을 모두 놓은 지금 다시 맞춰도 화면이 그대로여야 한다 — 옮기기 전 이름으로 맞췄으면 달라진다
    const [shown, refitted] = await evalCy<number[][]>(page, (cy) => {
      const view = () => [cy.zoom(), cy.pan().x, cy.pan().y];
      const before = view();
      cy.fit(cy.elements(), 40);
      return [before, view()];
    });
    refitted.forEach((value, i) => expect(shown[i]).toBeCloseTo(value, 1));
    expect(await findOverlaps(page)).toEqual([]);
  });

  test('휜 선과 자기 관계가 섞여도 겹치지 않는다', async ({ authenticatedPage: page }) => {
    await openSchema(page, extendedSchema(SPREAD_TO, ADJACENT_TO));

    expect(await findOverlaps(page)).toEqual([]);
  });
});

/** 자기 관계 고리 시험용 타입 — 긴 이름 둘(둘째는 말줄임 상한까지)과 짧은 이름 둘 */
const LOOP_TYPES = ['특정소방대상물_점검대상', '아주아주긴타입이름_특정소방대상물_점검대상_관리번호', '설비', '건물'];

/** 자기 관계(첫째 1·둘째 3·「설비」 1)와 타입 사이 관계를 섞은 스키마 */
function loopSchema(): OntologySchema {
  const base = createOntologySchema();
  const entities = LOOP_TYPES.map((type, i) => ({ ...base.entities[1], id: i + 1, type, properties: [] }));
  const link = (id: number, relation: string, from: number, to: number): Triple => ({
    id, relation, description: '',
    subject: LOOP_TYPES[from], object: LOOP_TYPES[to], subjectTypeId: from + 1, objectTypeId: to + 1,
  });
  return createOntologySchema({
    entities,
    relations: [
      link(1, 'PART_OF', 0, 0),
      link(2, 'ADJACENT_TO', 1, 1),
      link(3, 'CONNECTED_TO', 1, 1),
      link(4, 'EVACUATES_TO', 1, 1),
      link(5, 'BACKS_UP', 2, 2),
      link(6, 'INCLUDES', 0, 1),
      link(7, 'LOCATED_IN', 1, 3),
      link(8, 'HAS_EQUIPMENT', 3, 2),
    ],
  });
}

/**
 * 자기 관계마다 선이 그려지는지(drawn: 끝점·중점이 유한수)와 타입 상자 밖에 있는지(outside:
 * 두 끝점이 테두리 안쪽으로 2px 넘게 들어가지 않고 중점은 상자 밖)를 읽는다.
 */
function readLoops(page: Page) {
  return evalCy<Array<{ name: string; drawn: boolean; outside: boolean }>>(page, (cy) =>
    cy
      .edges()
      .filter((e: any) => e.isLoop())
      .map((e: any) => {
        const box = e.source().boundingBox({ includeLabels: false });
        const ends = [e.sourceEndpoint(), e.targetEndpoint()];
        const mid = e.midpoint();
        const inside = (p: any, inset: number) =>
          p.x > box.x1 + inset && p.x < box.x2 - inset && p.y > box.y1 + inset && p.y < box.y2 - inset;
        const drawn = [...ends, mid].every((p: any) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
        return { name: e.data('label'), drawn, outside: drawn && ends.every((p: any) => !inside(p, 2)) && !inside(mid, 0) };
      }),
  );
}

test.describe('지식 모델 자기 관계 고리 (WD-2086)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('타입 이름이 길어도 자기 관계의 고리가 상자 밖에 그려지고 이름이 겹치지 않는다', async ({ authenticatedPage: page }) => {
    await openSchema(page, loopSchema());

    const loops = await readLoops(page);
    expect(loops).toHaveLength(5);
    expect(loops.filter((l) => !l.drawn || !l.outside)).toEqual([]);
    expect(await findOverlaps(page)).toEqual([]);
  });
});
