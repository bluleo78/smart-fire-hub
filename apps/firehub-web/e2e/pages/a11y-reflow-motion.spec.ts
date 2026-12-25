import { createSavedQueryList } from '../factories/analytics.factory';
import { createPipelines } from '../factories/pipeline.factory';
import { createSynonymReviewItem } from '../factories/reviewItem.factory';
import { setupAdminAuth, setupAuditLogMocks, setupOntologyMocks } from '../fixtures/admin.fixture';
import { createPageResponse, mockApi } from '../fixtures/api-mock';
import { expect, test } from '../fixtures/auth.fixture';
import { gotoUntilReady } from '../fixtures/first-visit'; // WD-903: 첫 진입 직후 클릭은 대상이 보일 때까지 먼저 기다린다
import { grantPipelinePermissions } from '../fixtures/pipeline.fixture';

/**
 * 접근성 회귀 가드 — 리플로우(#345)와 동작 줄이기(#344).
 *
 * - #345 (WCAG SC 1.4.10 Reflow): 320 CSS px 폭에서 2차원 스크롤이 없어야 한다.
 *   데이터 표는 자체 overflow-x-auto 컨테이너를 가지므로 SC 예외에 해당 — 판정 기준은 <main> 자체의 가로 초과다.
 * 판정(WD-1440): 이 파일은 폭·겹침·넘침 등 기하(@layout)와 prefers-reduced-motion 미디어·computed style(@platform)을 재므로
 *   happy-dom 이 잴 수 없어 vitest 로 옮기지 않고 판정 태그만 단다(옮김 0).
 * - #344 (WCAG SC 2.3.3): prefers-reduced-motion: reduce 에서 키프레임 모션이 감쇠되어야 하되,
 *   포커스 가시성을 담당하는 transition 은 살아 있어야 한다.
 */

/** <main>이 가로로 넘치는 픽셀 수. 0이면 리플로우 만족. */
const mainOverflow = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const m = document.querySelector('main');
    return m ? m.scrollWidth - m.clientWidth : -1;
  });

test.describe('320px 리플로우 (#345)', { tag: '@layout' }, () => {
  test('AI 검수 인박스가 320px에서 가로 스크롤 없이 표시된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/knowledge-graph/review');
    await expect(page.getByText('전기적 요인')).toBeVisible();

    expect(await mainOverflow(page)).toBe(0);
    // 원인이 탭 목록이었으므로, 탭이 실제로 줄바꿈해 컨테이너 폭 안에 들어왔는지도 확인한다.
    const list = page.locator('[data-slot=tabs-list]');
    const fits = await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(fits).toBe(true);
  });

  test('지식 모델 페이지가 320px에서 가로 스크롤 없이 표시된다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/knowledge-graph/model');
    await expect(page.locator('[data-slot=tabs-list]')).toBeVisible();

    expect(await mainOverflow(page)).toBe(0);
  });

  // S2 Task 3 리뷰 IMP-4: 요소 편집기 모드(3-pane: 아웃라인 w-64 + 캔버스 + 인스펙터 w-80)는
  // 읽기 모드보다 고정폭 패널이 하나 더 많아 320px에서 새로 리플로우가 깨질 수 있다.
  // mainOverflow는 조상의 overflow-hidden에 가려 0을 보고하면서도 실제로는 캔버스가 폭 0으로
  // 밀려나고 인스펙터가 화면 밖으로 잘려 나가는 상태를 놓칠 수 있었다(구현 중 실측) — 그래서
  // mainOverflow 0인지 뿐 아니라 캔버스가 실제로 화면 안에서 양의 폭을 갖는지도 함께 확인한다.
  // `> 0`은 캔버스가 1px로 밀려나도 통과하는 반쪽짜리 단언이었다(M-3, S2 최종 리뷰) — 실제 구현
  // (본문 컨테이너 폭 기준 접기, WD-130 — 이전엔 창 폭 xl:flex/xl:block, #403)이 보장하는 것을 그대로 단언한다:
  // 선택 전에는 아웃라인(접기 막대만 남음)/인스펙터가 실제로 숨겨져 320px
  // 대부분을 캔버스가 차지하는지(실측 248px 안팎 — 컨테이너 padding 등을 뺀 값이라 320에 못
  // 미치지만 리플로우가 깨졌을 때의 0~수px과는 자릿수가 다르다) + 폭이 있는지 함께 확인한다.
  test('요소 편집기 모드(3-pane)도 320px에서 가로 스크롤 없이 표시된다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 320, height: 800 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await page.getByRole('button', { name: '수정 모드' }).click();

    expect(await mainOverflow(page)).toBe(0);
    // 좁은 화면에서는 아웃라인/인스펙터를 접어 캔버스에 폭을 몰아준다 — 캔버스가 뷰포트 안에서
    // 실제로 넓게 보여야 한다(1px로 밀려나 있으면 안 된다).
    const canvasBox = await page.getByTestId('schema-graph').boundingBox();
    expect(canvasBox!.width).toBeGreaterThan(200);
    await expect(page.getByTestId('model-outline')).toBeHidden();
    await expect(page.getByTestId('model-inspector')).toBeHidden();
  });

  test('데스크톱(1280px)에서는 탭이 기존대로 한 줄로 유지된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);
    await page.goto('/knowledge-graph/review');
    await expect(page.getByText('전기적 요인')).toBeVisible();

    // 줄바꿈 도입이 데스크톱 표현을 바꾸지 않아야 한다 — 탭 5개가 한 줄(높이 40px, WD-883 으로
    // 히트 영역 확보를 위해 36px→40px)에 그대로 있어야 한다. sm 이상은 h-10(40px) 고정 — 45 미만 단언은 줄바꿈·두 줄(48px 이상)로 늘어남을 잡는다(WD-924).
    const box = await page.locator('[data-slot=tabs-list]').boundingBox();
    expect(box?.height).toBeLessThan(45);
    expect(await mainOverflow(page)).toBe(0);
  });
});

/**
 * 지식그래프 툴바 — 태블릿 폭(~700px) 겹침 회귀 가드 (#402).
 *
 * 원인은 `<h1>지식그래프</h1>`에 whitespace-nowrap이 없던 것 — 당시 컨테이너의 sm:flex-nowrap은
 * 형제 요소 사이의 줄바꿈만 막을 뿐, 개별 자식의 텍스트 자체가 CJK 글자 단위로 줄어드는 것은
 * 막지 못해 h1이 12px로 찌그러지고 햄버거 아이콘·탭 레이블과 겹쳤다. 수정은 h1에
 * whitespace-nowrap shrink-0을 추가하고 한 줄 고정 경계를 sm→md 로 완화한 것이었다.
 * WD-840 부터는 한 줄 고정 자체를 없앴다 — 툴바는 모든 폭에서 줄바꿈을 허용하고(min-h-12 로 한 줄
 * 48px 보장), 자리가 모자라면 오른쪽 묶음이 둘째 줄로 내려간다. h1 nowrap·shrink-0 은 그대로 지킨다.
 */
test.describe('지식그래프 툴바 태블릿 폭 겹침 (#402)', { tag: '@layout' }, () => {
  /**
   * h1 제목의 실측값 + 툴바 자체가 뷰포트 폭 안에 들어왔는지.
   *
   * mainOverflow(<main> 전체 기준)는 이 페이지의 ReactFlow 캔버스가 초기 노드 배치→dagre
   * 레이아웃 정착 사이에 일시적으로 폭을 넓게 잡는 타이밍 특성이 있어(병렬 워커로 CPU가
   * 몰릴 때만 재현) 이 이슈와 무관한 이유로 플레이크가 난다 — 그래서 여기서는 캔버스를
   * 제외한 툴바 자체의 scrollWidth/clientWidth로 판정 범위를 좁힌다.
   */
  const titleFit = (page: import('@playwright/test').Page) =>
    page.locator('h1').evaluate((h1) => {
      const toolbar = h1.closest('div')!;
      return {
        text: h1.textContent,
        whiteSpace: getComputedStyle(h1).whiteSpace,
        width: Math.round(h1.getBoundingClientRect().width),
        toolbarFits: toolbar.scrollWidth <= toolbar.clientWidth + 1,
      };
    });

  test('700px(태블릿 폭)에서 제목이 줄바꿈되지 않고 찌그러지지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 700, height: 1000 });
    await page.goto('/knowledge-graph/model');
    await expect(page.locator('[data-slot=tabs-list]')).toBeVisible();

    const title = await titleFit(page);
    // 공허한 통과 방지 — 실제 텍스트가 렌더링된 상태에서 폭이 붕괴(≈12px)하지 않았는지 확인한다.
    expect(title.text).toBe('지식그래프');
    expect(title.whiteSpace).toBe('nowrap');
    expect(title.width).toBeGreaterThan(40);
    expect(title.toolbarFits).toBe(true);
  });

  test('데스크톱(1280px)에서는 자리가 있으면 툴바가 한 줄(높이 < 55)로 유지된다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    // 병렬 워커 간 기본 뷰포트 크기가 흔들리는 걸 피하려고 명시적으로 고정한다.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/knowledge-graph/model');
    await expect(page.locator('[data-slot=tabs-list]')).toBeVisible();

    // 툴바는 모든 폭에서 줄바꿈을 허용하므로(WD-840) 자리가 있는 1280px 에서 한 줄(높이 < 55)로
    // 남는지가 회귀 지표다. 지식 모델 탭은 1280px 에서 내용(약 830px)이 툴바(약 992px)보다 160px
    // 가량 좁아 글꼴 메트릭이 달라도 한 줄에 여유 있게 들어간다 — 줄바꿈 허용 뒤라 가로 넘침도 없어야 한다.
    const title = await titleFit(page);
    expect(title.toolbarFits).toBe(true);
    const toolbarHeight = await page
      .locator('h1')
      .evaluate((h1) => Math.round(h1.closest('div')!.getBoundingClientRect().height));
    expect(toolbarHeight).toBeLessThan(55);
  });
});

/**
 * 지식그래프 툴바 — 768~1279px 오른쪽 컨트롤 넘침 회귀 가드 (WD-840).
 *
 * md 이상에서 툴바를 flex-nowrap + h-12 로 강제해, 컨트롤이 많은 768~1279px 에서 오른쪽 묶음이
 * 툴바 밖으로 밀려 가려졌다. 자리가 모자라면 오른쪽 묶음이 둘째 줄로 내려가야 하므로,
 * 폭별로 보이는 모든 컨트롤이 툴바 사각형 안에 있는지 확인한다.
 */
test.describe('지식그래프 툴바 768~1279px 넘침 (WD-840)', { tag: '@layout' }, () => {
  for (const width of [768, 1024, 1280]) {
    for (const path of ['/knowledge-graph/explore', '/knowledge-graph/model']) {
      test(`${width}px ${path} 에서 툴바 컨트롤이 툴바 밖으로 넘치지 않는다`, async ({
        authenticatedPage: page,
      }) => {
        await setupAdminAuth(page);
        await setupOntologyMocks(page);
        await page.setViewportSize({ width, height: 900 });
        await page.goto(path);
        await expect(page.locator('[data-slot=tabs-list]')).toBeVisible();
        // WD-894: 그래프 탐색의 이름 검색·타입 묶기는 지식 모델 목록이 도착한 뒤에야 나타난다 — 측정 전에 기다린다.
        if (path.endsWith('/explore')) await expect(page.getByPlaceholder('이름 검색')).toBeVisible();

        const result = await page.locator('h1').evaluate((h1) => {
          const toolbar = h1.closest('div')!;
          const tb = toolbar.getBoundingClientRect();
          const controls = Array.from(
            toolbar.querySelectorAll<HTMLElement>('button, input, [role=combobox]'),
          )
            // 사각형은 컨트롤마다 한 번만 읽는다 — 보이는지 거르기와 넘침 판정에 같은 값을 쓴다
            .map((el) => ({ el, r: el.getBoundingClientRect() }))
            .filter(({ el, r }) => el.offsetParent !== null && r.width > 0 && r.height > 0)
            .map(({ el, r }) => {
              return {
                label:
                  el.getAttribute('aria-label') ||
                  el.getAttribute('placeholder') ||
                  el.textContent?.trim() ||
                  '',
                outLeft: r.left < tb.left - 1,
                outRight: r.right > tb.right + 1,
                // 툴바가 줄 수만큼 높아지지 못하면(높이 고정이 되살아나면) 둘째 줄 컨트롤이 툴바 아래로 삐져나와 캔버스에 가려진다 — 그 회귀를 잡는다
                outVertical: r.top < tb.top - 1 || r.bottom > tb.bottom + 1,
                // 툴바 자체가 뷰포트보다 넓어 화면 밖에 있는 경우(툴바 안에서는 다 들어와 보여도)를 잡는다
                outViewport: r.right > document.documentElement.clientWidth + 1,
              };
            });
          return {
            // 이 수정의 메커니즘 — 툴바와 오른쪽 묶음이 모든 폭에서 줄바꿈을 허용한다(md:flex-nowrap 회귀 방지)
            wrap: getComputedStyle(toolbar).flexWrap,
            groupWrap: getComputedStyle(toolbar.lastElementChild as HTMLElement).flexWrap,
            fits: toolbar.scrollWidth <= toolbar.clientWidth + 1,
            height: Math.round(tb.height),
            controls,
          };
        });

        // 공허한 통과 방지 — 탭별 대표 컨트롤이 실제로 보이는 목록에 있어야 한다.
        const labels = result.controls.map((c) => c.label).join('|');
        if (path.endsWith('/explore')) {
          expect(labels).toContain('이름 검색');
          expect(labels).toContain('타입 묶기');
        } else {
          expect(labels).toContain('수정 모드');
        }
        expect(result.wrap).toBe('wrap');
        expect(result.groupWrap).toBe('wrap');
        expect(result.fits).toBe(true);
        expect(
          result.controls.filter((c) => c.outLeft || c.outRight || c.outVertical || c.outViewport),
        ).toEqual([]);
        // 자리가 있는 1280px 탐색 탭은 여전히 한 줄이어야 한다 — 검색 칸 192px 로 내용 약 910px /
        // 툴바 약 992px, 글꼴이 넓은 환경(+30px)에서도 50px 안팎의 여유가 남는다.
        if (width === 1280 && path.endsWith('/explore')) {
          expect(result.height).toBeLessThan(55);
        }
      });
    }
  }
});

/**
 * 지식 모델 3-pane 편집기 — sm~lg 태블릿·좁은 데스크톱 폭 캔버스 압착 회귀 가드 (#403).
 *
 * 원인은 ModelOutline(w-64)·인스펙터(w-80, 합 576px)가 `sm:flex`/`sm:block`으로 640px부터 즉시
 * 나타난 것 — 640~1024px 사이(태블릿 세로 폭 포함)에서는 두 패널이 동시에 보이면서 가운데 캔버스가
 * 200px 안팎으로 짓눌려 스키마 그래프(타입 노드·관계 엣지)를 사실상 읽을 수 없었다. 수정은 두 패널의
 * 브레이크포인트를 `sm`(640px)에서 `xl`(1280px)로 완화해, 그 미만 폭에서는 320px 리플로우와 동일하게
 * 캔버스에 폭을 몰아준다. `lg`(1024px)가 아니라 `xl`을 택한 이유는 AppLayout 사이드바(펼침 시 240px)
 * 까지 겹치면 1024px 뷰포트에서도 아웃라인+인스펙터+사이드바가 이미 816px를 차지해 캔버스가 여전히
 * 짓눌리는 것을 실측했기 때문이다(수정 전 lg 시도에서 이 테스트가 실패하며 드러남). 캔버스 wrapper에는
 * 방어적으로 `min-w-[280px]`도 추가했다.
 * WD-130: 창 폭 xl로 통째로 숨기면 1024px에서 편집 수단 자체가 사라져(「첫 타입 만들기」가 아무것도 못 엶)
 * 기준을 본문 컨테이너 폭(856px)으로 바꾸고, 좁을 때는 목록을 접기 막대로·편집 패널은 선택/생성 폼이
 * 있을 때만 붙게 했다(WD-1961 부터 편집 패널의 이 규칙은 넓은 본문에도 같다). 아래 단언(선택 전 아웃라인·인스펙터 숨김, 캔버스 넓음)은 그 규칙에서도 그대로
 * 성립한다 — 좁은 본문에서 선택·펼치기 동작은 ontology-editor-narrow-layout.spec.ts가 검증한다.
 */
test.describe('지식 모델 3-pane 편집기 태블릿·좁은 데스크톱 폭 캔버스 압착 (#403)', { tag: '@layout' }, () => {
  test('834px(iPad Air 세로)에서 아웃라인/인스펙터가 숨고 캔버스가 넓게 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 834, height: 1112 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await page.getByRole('button', { name: '수정 모드' }).click();

    // 수정 전에는 이 폭에서 아웃라인/인스펙터가 sm:flex/sm:block으로 이미 나타나 캔버스가
    // 210px 안팎으로 압착됐다(#403 실측) — 지금은 본문(786px)이 856px 미만이라 선택 전엔 둘 다 숨고
    // (아웃라인은 40px 접기 막대만 남는다) 캔버스가 뷰포트 대부분을 차지한다(WD-130).
    await expect(page.getByTestId('model-outline')).toBeHidden();
    await expect(page.getByTestId('model-inspector')).toBeHidden();
    const canvasBox = await page.getByTestId('schema-graph').boundingBox();
    expect(canvasBox!.width).toBeGreaterThan(700);
  });

  // 1024px(구 lg 경계)에서는 AppLayout 사이드바(펼침 시 240px)까지 겹치면 3-pane을 보여줘도 캔버스가
  // 여전히 짓눌린다는 것을 실측으로 확인했다 — 그래서 이 폭(본문 736px < 856px)에서는 선택 전 계속
  // 숨겨져야 한다(WD-130: 선택·생성 폼이 생기면 편집 패널만 붙는다).
  test('1024px(구 lg 경계)에서는 사이드바까지 감안해 여전히 아웃라인/인스펙터가 숨는다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 1024, height: 900 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await page.getByRole('button', { name: '수정 모드' }).click();

    await expect(page.getByTestId('model-outline')).toBeHidden();
    await expect(page.getByTestId('model-inspector')).toBeHidden();
  });

  test('1280px(xl 경계) 이상에서는 사이드바를 포함해도 3-pane이 모두 넉넉하게 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByRole('button', { name: '수정 모드' }));
    await page.getByRole('button', { name: '수정 모드' }).click();

    await expect(page.getByTestId('model-outline')).toBeVisible();
    // 편집 패널은 고른 것이 있을 때만 붙는다(WD-1961) — 타입을 골라 3칸이 다 선 상태에서 잰다.
    await page.getByTestId('outline-entity-2').click();
    await expect(page.getByTestId('model-inspector')).toBeVisible();
    const canvasBox = await page.getByTestId('schema-graph').boundingBox();
    // 1280 - 사이드바(240, 펼침) - main 여백(48) = 본문 992px ≥ 856px(WD-130 접기 기준) → 3칸.
    // 992 - 아웃라인(256) - 인스펙터(320) ≈ 400px대 —
    // 최소 하한(280px)보다 충분히 넓어야 한다.
    expect(canvasBox!.width).toBeGreaterThan(280);
  });
});

/**
 * 지식그래프 읽기 모드 TypeFilterPanel — 모바일 폭(375px) 캔버스 압착 회귀 가드 (#414).
 *
 * 원인은 TypeFilterPanel(w-64, 256px)이 어떤 브레이크포인트에도 반응하지 않고 collapsed=false를
 * 기본값으로 펼쳐진 채 렌더링된 것 — 캔버스 최소폭(280px, OntologyPage.tsx min-w-[280px])과
 * 합쳐 536px가 되어 375px 뷰포트에서 캔버스가 슬리버로 압착되거나 밖으로 밀렸다. 수정은
 * ModelOutline/인스펙터가 이미 쓰는 xl 브레이크포인트 숨김 패턴(#403)과 같은 방식으로,
 * TypeFilterPanel을 sm(640px) 미만에서 collapsed 상태와 무관하게 항상 숨긴다(536px < 640px이므로
 * sm부터는 펼쳐져도 항상 들어간다). 패널을 여는 토글 버튼도 sm 미만에서는 죽은 컨트롤이 되지 않도록
 * 함께 숨긴다.
 */
test.describe('지식그래프 TypeFilterPanel 모바일 폭 캔버스 압착 (#414)', { tag: '@layout' }, () => {
  test('375px(모바일)에서는 지식 모델 탭의 TypeFilterPanel이 숨고 캔버스가 넓게 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 375, height: 812 });
    // WD-961: toBeHidden 은 요소가 아예 없어도 통과한다 — 느린 첫 진입에서 아직 안 그려진 채로 헛통과하지 않도록
    // 그래프가 그려진 뒤(긍정 신호)에 숨김을 단언한다.
    await gotoUntilReady(page, '/knowledge-graph/model', page.getByTestId('schema-graph'));

    await expect(page.getByTestId('type-filter-panel')).toBeHidden();
    // 패널을 열 수단(토글 버튼)도 이 폭에서는 죽은 컨트롤이 되지 않도록 함께 숨어야 한다.
    await expect(page.getByRole('button', { name: '타입 필터 접기' })).toBeHidden();
    const canvasBox = await page.getByTestId('schema-graph').boundingBox();
    expect(canvasBox!.width).toBeGreaterThan(300);
  });

  test('375px(모바일)에서는 그래프 탐색 탭의 TypeFilterPanel도 숨고 캔버스가 넓게 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/knowledge-graph/explore');

    // WD-894: 목록이 오기 전에는 패널이 아예 그려지지 않아 toBeHidden 이 공허하게 통과한다 —
    // 그래프가 그려진 뒤, 패널이 DOM 에 있으면서(sm:hidden 으로) 숨어 있는지 본다.
    await expect(page.getByTestId('instance-graph')).toBeVisible();
    await expect(page.getByTestId('type-filter-panel')).toHaveCount(1);
    await expect(page.getByTestId('type-filter-panel')).toBeHidden();
    const canvasBox = await page.getByTestId('instance-graph').boundingBox();
    expect(canvasBox!.width).toBeGreaterThan(300);
  });

  test('640px(sm 경계) 이상에서는 TypeFilterPanel이 기존대로 펼쳐진 채 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 640, height: 900 });
    await page.goto('/knowledge-graph/model');

    await expect(page.getByTestId('type-filter-panel')).toBeVisible();
    await expect(page.getByRole('button', { name: '타입 필터 접기' })).toBeVisible();
    const panelBox = await page.getByTestId('type-filter-panel').boundingBox();
    expect(panelBox!.width).toBeGreaterThan(200);
  });

  test('640px(sm 경계)에서도 토글 버튼으로 접기/펼치기가 기존대로 동작한다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.setViewportSize({ width: 640, height: 900 });
    await page.goto('/knowledge-graph/model');

    await expect(page.getByTestId('type-filter-panel')).toBeVisible();
    await page.getByRole('button', { name: '타입 필터 접기' }).click();
    await expect(page.getByTestId('type-filter-panel')).toBeHidden();
    await page.getByRole('button', { name: '타입 필터 펼치기' }).click();
    await expect(page.getByTestId('type-filter-panel')).toBeVisible();
  });
});

/**
 * 감사 로그 날짜 범위 필터 리플로우 회귀 가드 (#357).
 *
 * 원인은 `w-[150px]` date Input 2개 + `~` 구분자를 담은 묶음의 min-content 폭이 325px로 고정되어
 * 320px 뷰포트의 가용 폭(272px)을 넘긴 것. 표는 shadcn Table이 자체 overflow-x-auto 래퍼를
 * 렌더하므로 원인이 아니다(SC 1.4.10 예외).
 */
test.describe('320px 리플로우 — 감사 로그 날짜 필터 (#357)', { tag: '@layout' }, () => {
  /**
   * 날짜 범위 묶음(시작 날짜 Input의 부모)의 실측값.
   *
   * 넘치는 flex 자식은 스스로 늘어날 뿐 스크롤되지 않아 `scrollWidth === clientWidth`가 되므로,
   * 묶음 자체의 `scrollWidth` 비교는 수정 전후 모두 통과하는 공허한 단언이다.
   * 부모(필터 바) 폭과 직접 비교해야 초과를 잡을 수 있다.
   */
  const dateGroupFit = (page: import('@playwright/test').Page) =>
    page.getByLabel('시작 날짜').evaluate((input) => {
      const group = input.parentElement!;
      return {
        groupWidth: Math.round(group.getBoundingClientRect().width),
        parentWidth: group.parentElement!.clientWidth,
        wrap: getComputedStyle(group).flexWrap,
        inputWidth: Math.round(input.getBoundingClientRect().width),
      };
    });

  test('감사 로그가 320px에서 가로 스크롤 없이 표시된다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupAuditLogMocks(page);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/admin/audit-logs');
    // 모킹이 어긋나 필터 바 자체가 안 그려지면 overflow 단언이 공허하게 통과하므로 먼저 확인한다.
    await expect(page.getByLabel('시작 날짜')).toBeVisible();
    await expect(page.getByLabel('종료 날짜')).toBeVisible();

    const group = await dateGroupFit(page);
    // 수정 메커니즘 자체를 명시적으로 고정한다 — mainOverflow만 보면 컨테이너 폭이 넉넉해지는
    // 무관한 변경으로 가드가 조용히 공허해질 수 있다.
    expect(group.wrap).toBe('wrap');
    expect(group.groupWidth).toBeLessThanOrEqual(group.parentWidth + 1);
    // 좁은 폭에서 날짜를 실제로 읽고 고를 수 있어야 한다 — 폭 축소가 아닌 줄바꿈으로 해결한 이유.
    // flex-1로 줄이면 123px가 되어 date input 내부 텍스트가 잘린다.
    expect(group.inputWidth).toBe(150);
    expect(await mainOverflow(page)).toBe(0);
  });

  test('데스크톱(1280px)에서는 날짜 필터가 기존대로 한 줄 150px씩 유지된다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminAuth(page);
    await setupAuditLogMocks(page);
    await page.goto('/admin/audit-logs');
    await expect(page.getByLabel('시작 날짜')).toBeVisible();

    // 줄바꿈은 max-sm 한정이어야 한다 — 데스크톱 표현(150px 2개 + `~` 한 줄)은 그대로다.
    const group = await dateGroupFit(page);
    expect(group.wrap).toBe('nowrap');
    expect(group.inputWidth).toBe(150);
    const endWidth = await page
      .getByLabel('종료 날짜')
      .evaluate((el) => Math.round(el.getBoundingClientRect().width));
    expect(endWidth).toBe(150);
    expect(await mainOverflow(page)).toBe(0);
  });
});

/**
 * SimplePagination 리플로우 회귀 가드 (#356).
 *
 * 페이지네이션 nav 폭은 표시 페이지 버튼 수에 비례해 커진다(처음/이전/다음/마지막 4개 + 페이지 버튼).
 * 페이지 수가 적으면 320px 안에 우연히 들어가므로, 회귀 가드가 공허해지지 않도록
 * 테스트는 **총 12페이지**(생략 부호 분기까지 타는 크기)를 모킹해 최대 폭 상태를 만든다.
 */
test.describe('320px 리플로우 — 페이지네이션 (#356)', { tag: '@layout' }, () => {
  /** 페이지네이션 nav 자체가 컨테이너 폭 안에 들어왔는지 + 버튼이 몇 개인지 */
  const navFit = (page: import('@playwright/test').Page) =>
    page.locator('nav[aria-label="페이지네이션"]').evaluate((el) => ({
      fits: el.scrollWidth <= el.clientWidth + 1,
      buttons: el.children.length,
      wrap: getComputedStyle(el).flexWrap,
      height: Math.round(el.getBoundingClientRect().height),
    }));

  test('쿼리 목록(건수+사이즈 표시형)이 320px에서 페이지 버튼을 줄바꿈한다', async ({
    authenticatedPage: page,
  }) => {
    // 총 120건 / 페이지당 10건 = 12페이지 → 버튼이 최대치로 늘어난 상태
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries',
      createPageResponse(createSavedQueryList(10), { totalElements: 120, size: 10 }),
    );
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/analytics/queries');
    await expect(page.locator('nav[aria-label="페이지네이션"]')).toBeVisible();

    const nav = await navFit(page);
    // 공허한 통과 방지 — 버튼이 실제로 8개 이상인 상태에서만 의미 있는 단언이다.
    expect(nav.buttons).toBeGreaterThanOrEqual(8);
    expect(nav.wrap).toBe('wrap');
    expect(nav.fits).toBe(true);
    expect(await mainOverflow(page)).toBe(0);
  });

  test('파이프라인 목록(네비게이션만 표시형)이 320px에서 페이지 버튼을 줄바꿈한다', async ({
    authenticatedPage: page,
  }) => {
    // WD-1307 — /pipelines 는 pipeline:read 가드.
    await grantPipelinePermissions(page);
    // SimplePagination은 건수/사이즈 정보 유무에 따라 상위 레이아웃이 달라지므로 두 분기를 모두 검증한다.
    await mockApi(
      page,
      'GET',
      '/api/v1/pipelines',
      createPageResponse(createPipelines(10), { totalElements: 120, size: 10 }),
    );
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/pipelines');
    await expect(page.locator('nav[aria-label="페이지네이션"]')).toBeVisible();

    const nav = await navFit(page);
    expect(nav.buttons).toBeGreaterThanOrEqual(8);
    expect(nav.fits).toBe(true);
    expect(await mainOverflow(page)).toBe(0);
  });

  test('데스크톱(1280px)에서는 페이지네이션이 기존대로 한 줄로 유지된다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/queries',
      createPageResponse(createSavedQueryList(10), { totalElements: 120, size: 10 }),
    );
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);
    await page.goto('/analytics/queries');
    await expect(page.locator('nav[aria-label="페이지네이션"]')).toBeVisible();

    // 줄바꿈은 max-sm 한정이어야 한다 — 공용 컴포넌트라 7개 목록 페이지의 데스크톱 표현이 걸려 있다.
    const nav = await navFit(page);
    expect(nav.wrap).toBe('nowrap');
    expect(nav.height).toBeLessThan(45);
    expect(await mainOverflow(page)).toBe(0);
  });
});

test.describe('동작 줄이기 (#344)', { tag: '@platform' }, () => {
  // 조치 버튼은 dataset:write 가 있을 때만 그려진다(WD-127) — 다이얼로그를 열려면 쓰기 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['dataset:read', 'dataset:write']);
  });

  test('reduce 설정에서 확인 다이얼로그의 확대 애니메이션이 감쇠된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: /승인/ }));

    await page.getByRole('button', { name: /승인/ }).click();
    const dialog = page.getByTestId('review-decide-confirm');
    await expect(dialog).toBeVisible();

    const motion = await dialog.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { name: cs.animationName, duration: parseFloat(cs.animationDuration) };
    });
    // 애니메이션 자체는 걸려 있되(enter) 즉시 완료되어야 한다.
    expect(motion.name).not.toBe('none');
    expect(motion.duration).toBeLessThan(0.01);
  });

  test('reduce 설정에서도 포커스 가시성용 transition은 살아 있다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const tabTrigger = page.locator('[data-slot=tabs-trigger]').first();
    await gotoUntilReady(page, '/knowledge-graph/review', tabTrigger);

    // 탭 트리거의 transition을 함께 죽이면 활성 인디케이터/포커스 링 표현이 사라져
    // SC 2.4.7 쪽에 결함을 새로 심게 된다 — 의도적으로 남긴 부분의 회귀 가드.
    const trans = await tabTrigger.evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration));
    expect(trans).toBeGreaterThan(0);
  });

  test('기본(no-preference) 설정에서는 다이얼로그 모션이 그대로 재생된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: /승인/ }));

    await page.getByRole('button', { name: /승인/ }).click();
    const duration = await page.getByTestId('review-decide-confirm')
      .evaluate((el) => parseFloat(getComputedStyle(el).animationDuration));
    // 감쇠 규칙이 미디어 쿼리 밖으로 새어 나가 모든 사용자의 모션을 죽이지 않았는지 확인한다.
    expect(duration).toBeGreaterThan(0.05);
  });
});
