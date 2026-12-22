import { createOntologySummaries } from '../../factories/mapping.factory';
import { createOntologyGraph, createOntologySchema } from '../../factories/ontology.factory';
import { mockOntologyGraph, setupAdminAuth } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { evalCy, waitForSchemaCanvas } from '../../fixtures/schema-canvas';

/**
 * WD-1703 그래프 라벨 배경색 회귀 테스트
 *
 * 무엇: 라이트 테마에서 `--background` 가 운영 빌드 CSS 압축 형식(`oklch(97.5% .003 264)`)일 때도
 *       cytoscape 라벨 배경(text-background-color)이 캔버스 배경과 같은 rgb 로 적용되는지 확인한다.
 * 왜:   압축기가 `oklch(0.975 0.003 264)` 를 퍼센트 L·앞자리 0 생략 형식으로 다시 써서 기존 변환이
 *       매칭에 실패했고, cytoscape 가 oklch 를 거부해 기본값 #000 — 라벨 뒤 검은 상자 — 가 그려졌다.
 *       dev 서버는 CSS 를 압축하지 않아 결함이 숨으므로, 압축 형식을 :root 에 직접 심어 dev·preview
 *       어느 서버로 돌려도 같은 조건을 재현한다.
 */
// 압축 형식(퍼센트 L·앞자리 0 생략). 기본 라이트 배경과 다른 색을 써야 「다시 읽어 바뀌었는지」가 갈린다 —
// 같은 색이면 심기 전 값으로도 통과해 결함을 놓친다.
const MINIFIED_LIGHT_BACKGROUND = 'oklch(90% .05 200)';
// oklch(0.9 0.05 200) 를 OKLab→sRGB 로 바꾼 값.
const EXPECTED_RGB = 'rgb(184,233,235)';

test.describe('WD-1703 그래프 라벨 배경 — 압축된 oklch 배경색 @layout', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/ontology', createOntologySchema());
    await mockApi(page, 'GET', '/api/v1/ontology/1', createOntologySchema());
    await mockOntologyGraph(page, createOntologyGraph());
    await mockApi(page, 'GET', '/api/v1/ontologies', createOntologySummaries());
  });

  test('라이트: 지식 모델 관계 라벨 배경이 검정이 아니라 캔버스 배경색이고 cytoscape 경고가 없다', async ({
    authenticatedPage: page,
  }) => {
    // next-themes 는 로드 전에 localStorage 를 읽으므로 테마는 페이지 스크립트보다 먼저 심는다.
    await page.addInitScript(() => localStorage.setItem('theme', 'light'));
    // cytoscape 는 못 읽는 스타일을 console.warn 으로 알린다 — 그 경고가 결함의 직접 신호다.
    const styleWarnings: string[] = [];
    page.on('console', (msg) => {
      if (msg.text().includes('text-background-color')) styleWarnings.push(msg.text());
    });

    await page.goto('/knowledge-graph/model');
    await expect(page.locator('html')).toHaveClass(/\blight\b/);
    await waitForSchemaCanvas(page);

    // 운영 빌드처럼 압축된 배경색을 스타일시트로 덮고, <html> class 를 바꿔 useCanvasBackground 가 다시 읽게 한다
    // (테마 전환과 같은 경로 — 훅은 documentElement class 변화를 구독한다).
    await page.addStyleTag({ content: `:root { --background: ${MINIFIED_LIGHT_BACKGROUND} !important; }` });
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--background').trim()))
      .toBe(MINIFIED_LIGHT_BACKGROUND);
    await page.evaluate(() => document.documentElement.classList.add('wd-1703-minified-bg'));

    // 캔버스 픽셀 대신 cytoscape 가 실제로 적용한 스타일 값을 읽는다(파싱 실패면 기본값 rgb(0,0,0)).
    // 스타일시트 교체는 리렌더 뒤라 값이 바뀔 때까지 다시 읽는다.
    await expect.poll(() => readEdgeLabelBackground(page)).toBe(EXPECTED_RGB);
    expect(styleWarnings).toEqual([]);
  });
});

/** 지식 모델 캔버스 첫 관계의 text-background-color 를 공백 없이 돌려준다(없으면 null). */
async function readEdgeLabelBackground(page: import('@playwright/test').Page): Promise<string | null> {
  // 라벨 배경은 관계(엣지) 라벨에만 있다(schema-graph-stylesheet.ts).
  const applied = await evalCy<string | null>(page, (cy) =>
    cy && cy.edges().length > 0 ? cy.edges().first().style('text-background-color') : null,
  );
  return applied ? applied.replace(/\s/g, '') : null;
}
