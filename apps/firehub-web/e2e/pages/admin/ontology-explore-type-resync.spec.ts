import type { Page } from '@playwright/test';

import type { GraphData, OntologySchema } from '../../../src/types/ontology';
import { createOntologyGraph, createOntologySchema } from '../../factories/ontology.factory';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * (WD-1700) 다른 세션이 타입 이름을 바꾸면 칩(60초 폴링하는 스키마)과 노드 타입(폴링하지 않는 그래프)이 갈라진다.
 * 여기서는 화면당 1건의 대표 정상 흐름(@wiring)만 본다 — 실제 60초 폴링 타이머에서 칩 건수·캔버스 필터까지의 연결.
 * 오류·권한·노드 상세·다시 받지 않는 경우는 src/pages/admin/ontology-explore.test.tsx, 다시 받는 조건(시점·횟수·고아 타입)은
 * useGraphSchemaResync.test.tsx 가 맡는다.
 */
const OLD_TYPE = 'Incident';
const NEW_TYPE = 'IncidentREN';
/** 기본 그래프의 Incident 노드 수 */
const TYPE_NODE_COUNT = 2;

/** OLD_TYPE 의 이름만 바꾼 스키마 — id 는 그대로라 「같은 타입의 이름 변경」이 된다. */
function renamedSchema(): OntologySchema {
  const base = createOntologySchema();
  const rename = (t: string) => (t === OLD_TYPE ? NEW_TYPE : t);
  return {
    ...base,
    entities: base.entities.map((e) => ({ ...e, type: rename(e.type) })),
    relations: base.relations.map((r) => ({ ...r, subject: rename(r.subject), object: rename(r.object) })),
  };
}

/** 새 타입 이름이 반영된 그래프 — 서버는 읽는 시점에 노드 타입을 지금 온톨로지 이름으로 맞춘다(WD-1669). */
function renamedGraph(): GraphData {
  const base = createOntologyGraph();
  return { ...base, nodes: base.nodes.map((n) => (n.type === OLD_TYPE ? { ...n, type: NEW_TYPE } : n)) };
}

/** 스키마·그래프 응답을 중간에 바꿀 수 있게 덮고 그래프 요청 수를 센 뒤 그래프 탐색을 연다. */
async function openExplore(page: Page) {
  await setupOntologyMocks(page);
  const server = { schema: createOntologySchema(), graph: createOntologyGraph() as GraphData, graphRequests: 0 };
  await page.route(
    (url) => url.pathname === '/api/v1/ontology/1',
    (route) => route.fulfill({ json: server.schema }),
  );
  await page.route(
    (url) => url.pathname === '/api/v1/ontology/1/graph',
    (route) => {
      server.graphRequests += 1;
      return route.fulfill({ json: server.graph });
    },
  );
  // 60초 폴링을 기다리지 않고 넘기기 위해 goto 전에 시계를 가로챈다.
  await page.clock.install();
  await page.goto('/knowledge-graph/explore');
  await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', '7', { timeout: 20_000 });
  return server;
}

test.describe('그래프 탐색 타입 이름 재동기화 (WD-1700)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('다른 세션의 이름 변경 뒤 칩 건수와 노드가 맞는다', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
    const server = await openExplore(page);
    // 다른 세션의 이름 변경 — 스키마와 그래프 읽기가 모두 새 이름을 준다. 화면의 캐시만 옛 이름이다.
    server.schema = renamedSchema();
    server.graph = renamedGraph();
    // 60초 폴링이 새 스키마를 받고, 어긋남을 본 화면이 그래프를 다시 받는다.
    await page.clock.fastForward(60_000);
    await expect.poll(() => server.graphRequests).toBe(2);

    const panel = page.getByTestId('type-filter-panel');
    const chip = panel.getByRole('button', { name: new RegExp(`^${NEW_TYPE}\\s*${TYPE_NODE_COUNT}$`) });
    await expect(chip).toBeVisible();

    // 새 이름 칩만 남기면 그 타입 노드만 캔버스에 남는다.
    const others = renamedSchema()
      .entities.map((e) => e.type)
      .filter((t) => t !== NEW_TYPE);
    for (const type of others) await panel.getByRole('button', { name: new RegExp(`^${type}\\s*\\d+$`) }).click();
    await expect(page.getByTestId('instance-graph')).toHaveAttribute('data-node-count', String(TYPE_NODE_COUNT));
  });
});
