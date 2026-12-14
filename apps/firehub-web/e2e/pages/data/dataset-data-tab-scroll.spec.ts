import { createCategories, createColumn, createDatasetDetail } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';

// 쓰기 진입점은 서버 권한이 있을 때만 보인다(WD-139) — 이 파일은 편집·적재 흐름을 검증하므로 데이터셋 쓰기 권한을 준다.
// 개별 테스트가 다른 권한을 주면 그쪽이 나중에 등록돼 이긴다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * 데이터 탭 이중 스크롤 회귀 가드.
 *
 * 배경: 테이블 스크롤러 높이를 `calc(100vh - 300px)` 매직넘버로 잡았는데, 위쪽 크롬
 * (브레드크럼+타이틀+파이프라인 칩+탭바+툴바)의 실제 높이보다 88px 작았다. 그 결과
 * `main`(88px)과 테이블(1636px)이 **동시에 스크롤**됐고, 테이블 끝에 닿으면 페이지가
 * 딸려 움직여 헤더가 흔들렸다.
 *
 * 핵심 단언은 "스크롤 가능한 세로 컨테이너가 정확히 하나"다. `main`이 조금이라도 넘치면
 * 그 순간 이중 스크롤이므로, 오버플로 0을 직접 확인한다.
 */
test.describe('데이터 탭 스크롤 구조', { tag: '@layout' }, () => {
  const datasetDetail = createDatasetDetail({
    id: 1,
    rowCount: 200,
    columns: [
      createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
      createColumn({
        id: 2,
        columnName: 'name',
        displayName: '이름',
        dataType: 'TEXT',
        isPrimaryKey: false,
        columnOrder: 1,
      }),
    ],
  });

  /** 테이블이 확실히 넘치도록 충분한 행을 준다. */
  const rows = Array.from({ length: 200 }, (_, i) => ({
    _id: 1000 + i,
    id: i + 1,
    name: `행 ${i + 1}`,
  }));

  async function setupMocks(page: import('@playwright/test').Page) {
    await mockApi(page, 'GET', '/api/v1/datasets/1', datasetDetail);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets/1/stats', []);
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/1/data',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            columns: datasetDetail.columns,
            rows,
            page: 0,
            size: 200,
            totalElements: 200,
            totalPages: 1,
          }),
        })
    );
  }

  /** main 안(사이드바 제외)의 세로 스크롤 가능 컨테이너를 전부 센다. */
  async function countVerticalScrollers(page: import('@playwright/test').Page) {
    return page.evaluate(() => {
      const main = document.querySelector('main');
      if (!main) return { mainOverflow: -1, inner: [] as string[] };
      const inner = [...main.querySelectorAll('*')]
        .filter((el) => {
          const s = getComputedStyle(el);
          return /auto|scroll/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1;
        })
        .map((el) => (typeof el.className === 'string' ? el.className : el.tagName));
      return { mainOverflow: main.scrollHeight - main.clientHeight, inner };
    });
  }

  test('세로 스크롤러가 테이블 하나뿐이고 main은 넘치지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await setupMocks(page);

    await page.goto('/data/datasets/1?tab=data');
    await expect(page.getByRole('tab', { name: '데이터' })).toHaveAttribute('data-state', 'active');
    await expect(page.getByRole('heading', { name: /데이터 \(200행\)/ })).toBeVisible();
    await expect(page.getByText('행 1', { exact: true })).toBeVisible();

    const result = await expect
      .poll(async () => {
        const r = await countVerticalScrollers(page);
        // 테이블이 실제로 넘치는 상태가 될 때까지 기다린다 — 아니면 단언이 공허해진다
        return r.inner.length > 0 ? r : null;
      })
      .not.toBeNull()
      .then(() => countVerticalScrollers(page));

    // 테이블만 스크롤한다
    expect(result.inner).toHaveLength(1);
    // main은 한 픽셀도 넘치지 않는다 — 넘치는 순간 이중 스크롤이다
    expect(result.mainOverflow).toBe(0);
  });

  test('테이블 스크롤러 높이가 뷰포트 단위 매직넘버로 계산되지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 위 오버플로 단언만으로는 `calc(100vh - 300px)`를 되돌려도 통과한다(뮤테이션으로 확인).
    // E2E 모킹 화면은 상단 크롬이 실제보다 짧아(파이프라인 칩 행 등이 없다) 300px 가정이
    // 우연히 들어맞기 때문이다. 결함이 재현되는 조건은 크롬 높이 > 236px인데 그건 실제 데이터에서만
    // 나온다. 따라서 **원인 자체**(뷰포트 단위로 남는 높이를 추정하는 것)를 직접 금지한다.
    await page.setViewportSize({ width: 1280, height: 700 });
    await setupMocks(page);
    await page.goto('/data/datasets/1?tab=data');
    await expect(page.getByText('행 1', { exact: true })).toBeVisible();

    const offenders = await page.evaluate(() => {
      const main = document.querySelector('main');
      if (!main) return ['main 없음'];
      return [...main.querySelectorAll<HTMLElement>('*')]
        .filter((el) => {
          const s = getComputedStyle(el);
          if (!/auto|scroll/.test(s.overflowY)) return false;
          // 인라인 스타일 원문에 vh/dvh가 남아 있으면 매직넘버 계산이다
          return /\d(?:d|s|l)?vh/.test(el.style.height + el.style.maxHeight);
        })
        .map((el) => `${el.tagName}: ${el.style.height} / ${el.style.maxHeight}`);
    });
    expect(offenders).toEqual([]);
  });

  test('가로축은 스크롤 컨테이너가 중첩되지 않는다', async ({ authenticatedPage: page }) => {
    // 바깥 래퍼의 overflow-x-auto는 안쪽이 100% 폭 블록이라 절대 발동하지 않는 죽은 코드였다.
    // 제거했으므로 가로 스크롤은 안쪽 하나만 담당해야 한다.
    await page.setViewportSize({ width: 1280, height: 700 });
    await setupMocks(page);
    await page.goto('/data/datasets/1?tab=data');
    await expect(page.getByText('행 1', { exact: true })).toBeVisible();

    const outerOverflowX = await page.evaluate(() => {
      // 테이블을 감싼 바깥 래퍼 = 테이블의 조상 중 `rounded-md border`를 가진 첫 엘리먼트
      const table = document.querySelector('main table');
      if (!table) return -1;
      const outer = table.closest('.rounded-md.border');
      if (!outer) return -1;
      // 테이블을 강제로 넓혀도 바깥은 넘치면 안 된다(안쪽이 스크롤을 흡수)
      const el = table as HTMLElement;
      const prev = el.style.width;
      el.style.width = '3000px';
      const v = outer.scrollWidth - outer.clientWidth;
      el.style.width = prev;
      return v;
    });
    expect(outerOverflowX).toBe(0);
  });

  /**
   * sticky thead + scroll-padding 계약.
   *
   * 스크롤 컨테이너 안에서 scrollIntoView(가상 스크롤의 scrollToIndex, 브라우저 찾기, 포커스 이동)로
   * 행을 이동시키면, scroll-padding이 없거나 헤더보다 작으면 대상 행이 sticky thead 뒤에 가려진다.
   * 픽셀 값을 직접 단언하지 않고 **가려지지 않는다**는 결과를 단언한다 — 헤더 높이가 바뀌어도
   * (정렬 버튼·분포 바 추가 등) 계약이 유지되는지 그대로 드러난다.
   */
  test('행을 scrollIntoView하면 sticky thead 뒤에 가려지지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await setupMocks(page);
    await page.goto('/data/datasets/1?tab=data');
    await expect(page.getByText('행 1', { exact: true })).toBeVisible();

    const result = await page.evaluate(() => {
      const thead = document.querySelector<HTMLElement>('main thead');
      const scroller = thead?.closest('table')?.parentElement;
      if (!thead || !scroller) return null;

      // 화면 밖에 있는 행 하나를 스크롤 컨테이너 안으로 끌어온다
      const rows = [...scroller.querySelectorAll<HTMLElement>('tbody tr')];
      const target = rows[rows.length - 1];
      if (!target) return null;
      target.scrollIntoView({ block: 'start', behavior: 'auto' });

      return {
        theadHeight: thead.offsetHeight,
        theadBottom: thead.getBoundingClientRect().bottom,
        rowTop: target.getBoundingClientRect().top,
      };
    });

    expect(result).not.toBeNull();
    // 대상 행의 상단이 헤더 하단보다 아래여야 한다(1px 여유는 서브픽셀 반올림)
    expect(
      result!.rowTop,
      `thead 높이=${result!.theadHeight}px — scroll-pt 값이 이보다 작으면 행이 가려진다`
    ).toBeGreaterThanOrEqual(result!.theadBottom - 1);
  });

  /**
   * 모바일 회귀 가드(WD-336).
   *
   * 표가 「남는 높이」만 받는 구조라, 모바일에서 머리 영역(제목·배지·버튼 줄바꿈·두 줄 탭·툴바)이 화면을 거의
   * 차지하면 표 스크롤 영역이 49px(375×667)·226px(390×844)까지 줄어 행이 보이지 않았다. 표에 최소 높이를 둬서
   * 공간이 모자라면 main 이 스크롤돼 머리 영역이 위로 지나가고, 표는 늘 몇 줄 이상을 보여야 한다.
   * 모킹 화면은 실제보다 머리 영역이 짧으므로, 머리 영역을 실제 측정값(약 590px)만큼 늘려 재현한다.
   */
  for (const vp of [
    { width: 375, height: 667 },
    { width: 390, height: 844 },
  ]) {
    test(`모바일 ${vp.width}×${vp.height} — 머리 영역이 커도 표가 행 여러 줄 높이를 지키고, 페이지를 내리면 표 전체가 화면에 들어온다 (WD-336)`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize(vp);
      await setupMocks(page);
      await page.goto('/data/datasets/1?tab=data');
      await expect(page.getByText('행 1', { exact: true })).toBeVisible();

      const measured = await page.evaluate(() => {
        const main = document.querySelector('main')!;
        const scroller = document.querySelector('main thead')!.closest('table')!.parentElement!;
        // 실제 데이터셋 화면의 머리 영역 높이(약 590px)를 재현 — 표가 들어 있지 않은 첫 덩어리(브레드크럼·제목)를 늘린다
        const head = main.querySelector<HTMLElement>('nav[aria-label]')?.parentElement;
        if (head) head.style.minHeight = '560px';
        return new Promise<{ scrollerHeight: number; mainOverflow: number; bottomAfterScroll: number; vh: number }>(
          (resolve) =>
            requestAnimationFrame(() => {
              const scrollerHeight = scroller.clientHeight;
              const mainOverflow = main.scrollHeight - main.clientHeight;
              main.scrollTop = main.scrollHeight;
              requestAnimationFrame(() =>
                resolve({
                  scrollerHeight,
                  mainOverflow,
                  bottomAfterScroll: scroller.getBoundingClientRect().bottom,
                  vh: window.innerHeight,
                }),
              );
            }),
        );
      });

      // 표 스크롤 영역이 최소 높이(20rem=320px, 테두리 제외)를 지킨다 — 수정 전에는 49px·226px
      expect(measured.scrollerHeight).toBeGreaterThanOrEqual(300);
      // 공간이 모자라므로 main 이 스크롤된다(머리 영역이 위로 지나갈 수 있다)
      expect(measured.mainOverflow).toBeGreaterThan(0);
      // 끝까지 내리면 표 아래 끝이 화면 안에 들어온다
      expect(measured.bottomAfterScroll).toBeLessThanOrEqual(measured.vh);
    });
  }
});
