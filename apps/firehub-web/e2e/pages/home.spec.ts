import type { Page } from '@playwright/test';

import { createDashboardListItem } from '../factories/analytics.factory';
import {
  createActivityFeedResponse,
  createActivityItem,
  createDashboardHealth,
  createDashboardStats,
} from '../factories/dashboard.factory';
import { createDataset } from '../factories/dataset.factory';
import { createPageResponse, mockApi } from '../fixtures/api-mock';
import { expect, test } from '../fixtures/auth.fixture';
import { DATASET_WRITE_PERMISSIONS, grantDatasetPermissions } from '../fixtures/dataset.fixture';
import { expectNoOverflowWithin } from '../fixtures/long-unbroken-name';
import { grantPipelinePermissions } from '../fixtures/pipeline.fixture';

/** 홈의 파이프라인 요약·바로가기를 보는 권한(WD-272) — 조회 + 실행(WD-1506 뒤 빈 상태 버튼은 조회·쓰기로 갈린다) */
const HOME_PIPELINE_PERMISSIONS = ['pipeline:read', 'pipeline:execute'];

/**
 * 홈 페이지 E2E 테스트 — 브라우저가 필요한 검증만 남았다(WD-1440). 나머지는 src/pages/HomePage.test.tsx(vitest)로 옮겼다.
 * 남긴 것: 대표 렌더(@wiring), 폭·높이·겹침·스크롤·computed style 측정(@layout), Enter 키·포커스(@input), 무한 스크롤(@platform).
 * - authenticatedPage fixture: setupAuthMocks + setupHomeMocks(기본 대시보드 모킹) 포함
 * - 추가 모킹이 필요한 경우 goto('/') 전에 mockApi로 해당 엔드포인트를 오버라이드한다
 * - mockApi는 pathname 정확 매칭 — 동일 경로를 재모킹하면 마지막 모킹이 우선 적용된다
 */

test.describe('홈 페이지', () => {
  // 파이프라인 요약·바로가기·필터는 pipeline:read 가 있을 때만 보인다(WD-272) — 이 describe 는 그것들을 검증하므로 권한을 준다.
  // 권한이 없는 경우는 아래 「홈 — 파이프라인 조회 권한 없음」 describe 가 검증한다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page, HOME_PIPELINE_PERMISSIONS);
  });

  /**
   * 테스트 1: 기본 렌더링
   * - 로그인 후 홈('/')으로 이동하여 핵심 UI 요소가 표시되는지 확인한다
   */
  test('홈 페이지 기본 요소가 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // 「새 데이터셋」 퀵 액션은 생성 권한(dataset:write)이 있을 때만 보인다(WD-144)
    await grantDatasetPermissions(page, [...DATASET_WRITE_PERMISSIONS, ...HOME_PIPELINE_PERMISSIONS]);
    // authenticatedPage는 이미 로그인 + setupHomeMocks가 완료된 상태이므로
    // '/'로 이동하면 대시보드가 정상 로드된다
    await page.goto('/');

    // 페이지 헤더 — 제목과 환영 메시지 확인
    await expect(page.getByRole('heading', { name: '홈' })).toBeVisible();
    await expect(page.getByText('환영합니다, 테스트 사용자님!')).toBeVisible();

    // 시스템 건강 상태바 — 파이프라인 섹션 (건강 상태바 버튼의 레이블)
    await expect(page.getByRole('button', { name: /파이프라인 .* 실패/ })).toBeVisible();

    // 시스템 건강 상태바 — 데이터셋 섹션 (건강 상태바 버튼의 레이블)
    await expect(page.getByRole('button', { name: /데이터셋 .* 최신/ })).toBeVisible();

    // 퀵 액션 버튼 4개 존재 확인
    await expect(page.getByRole('button', { name: /새 데이터셋/ })).toBeVisible();
    await expect(page.getByLabel('퀵 액션').getByRole('button', { name: /파이프라인 목록/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /쿼리 목록/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /대시보드 목록/ })).toBeVisible();
    // WD-1339: 옛 라벨(「SQL 편집기」·「대시보드 관리」)은 더 이상 없다 — 사이드바 용어와 맞춘 새 라벨만 남는다
    await expect(page.getByRole('button', { name: /SQL 편집기|대시보드 관리/ })).toHaveCount(0);

    // 활동 피드 카드 제목 확인
    await expect(page.getByText('활동 피드')).toBeVisible();

    // 건강 상태바 대시보드 지표 버튼 — setupHomeMocks 기본값: analytics/dashboards totalElements=0 → '대시보드 0개'
    await expect(
      page.getByRole('region', { name: '시스템 건강 상태' }).getByRole('button', { name: '대시보드 0개', exact: true }),
    ).toBeVisible();
  });

  test('건강 상태바 대시보드 지표는 키보드 Enter 로도 이동하고 조회 실패여도 눌린다 (WD-898)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // 대시보드 목록 조회가 실패해도(수치 「—」) 이동 버튼은 살아 있어야 한다
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards', { message: '서버 오류' }, { status: 500 });
    await page.goto('/');
    const button = page
      .getByRole('region', { name: '시스템 건강 상태' })
      .getByRole('button', { name: '대시보드 — 불러오지 못함', exact: true });
    await expect(button).toContainText('—', { timeout: 10000 });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/analytics\/dashboards$/);
  });

  test('건강 상태바 세 지표는 아이콘 16px·높이 32 이상이다 (WD-898)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.goto('/');
    const region = page.getByRole('region', { name: '시스템 건강 상태' });
    // 대시보드 수치에도 다른 두 지표처럼 단위 「개」가 붙는다
    await expect(region.getByRole('button', { name: '대시보드 0개', exact: true })).toBeVisible();
    const names = [/^파이프라인/, /^데이터셋/, /^대시보드 \d+개$/];

    /** 세 지표 버튼의 높이(≥32)와 첫 아이콘 크기(16×16)를 단언한다 */
    const expectUniformMetrics = async () => {
      for (const name of names) {
        const button = region.getByRole('button', { name });
        await expect(button).toBeVisible();
        const box = await button.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(32);
        const iconSize = await button.locator('svg').first().evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { w: r.width, h: r.height };
        });
        expect(iconSize.w).toBeCloseTo(16, 0);
        expect(iconSize.h).toBeCloseTo(16, 0);
      }
    };

    await expectUniformMetrics();
    await page.setViewportSize({ width: 390, height: 844 });
    await expectUniformMetrics();
  });

  /**
   * WD-1533: 좁은 화면(320px)에서 스파크라인 문구(nowrap)가 막대(40px)보다 넓어 요약 줄·main 이 넘치지 않는지는
   * happy-dom 이 못 재므로 E2E(@layout)로 본다. 문구·라벨 단언은 vitest(src/pages/HomePage.test.tsx)로 옮겼다.
   */
  test('스파크라인이 「최근 7일 없음」 문구여도 320px 에서 main 이 가로로 넘치지 않는다 (WD-1533)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/dashboard/health', {
      pipelineHealth: { total: 5, healthy: 3, failing: 1, running: 0, disabled: 1, trend: [0, 0, 0, 0, 0, 0, 0] },
      datasetHealth: { total: 10, fresh: 8, stale: 1, empty: 1, trend: [1, 0, 0, 2, 5, 1, 3] },
    });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/');

    // 합계 0 문구가 그려진 뒤 잰다 — 가장 넓은 상태에서 넘침을 본다
    await expect(page.getByTestId('pipeline-sparkline').getByText('최근 7일 없음')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const size = await page.locator('main').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(size.scroll).toBeLessThanOrEqual(size.client);

    // 요약 줄은 overflow-x-clip 이라 안의 내용이 넘쳐 잘려도 main 은 넓어지지 않는다 — 줄 자체의 넘침을 따로 본다(WD-1964)
    await expectNoOverflowWithin(summaryRow(page), '요약 줄');
  });

  // WD-1205 반려: 총계와 구분점은 한 묶음 — 좁은 폭(320px)에서 점이 줄 머리에 혼자 오지 않고 총계와 같은 줄에 있다
  // 리뷰 후속: 작은 숫자로는 요약 줄이 줄을 바꾸지 않아 묶음이 없어도 통과했다 — 세 자리 숫자(WD-574 시험과 같은 목)로
  // 요약 줄이 꼭 줄을 바꾸게 한다. 다만 지금 배치는 배지가 모두 점 뒤에 와서 줄이 총계와 점 사이에서 끊기는 폭이 없다
  // (300~640px 를 4px 씩 재 봐도 묶음을 풀든 nowrap 을 빼든 점은 늘 총계 옆) — 그래서 배치 측정만으로는 묶음이 빠진 것을
  // 잡지 못하므로, 총계와 점이 nowrap 인 한 부모 안에 있는지 마크업으로도 본다(nowrap 을 빼거나 묶음을 풀면 실패한다).
  test('건강 상태바 좁은 폭에서도 구분점은 총계와 같은 줄에 붙어 있다 (WD-1205)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/dashboard/health', {
      pipelineHealth: { total: 480, healthy: 120, failing: 120, running: 120, disabled: 120, trend: [1, 2, 3, 4, 5, 6, 7] },
      datasetHealth: { total: 375, fresh: 124, stale: 124, empty: 127, trend: [1, 2, 3, 4, 5, 6, 7] },
    });
    await mockApi(page, 'GET', '/api/v1/dashboard/attention', []);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/');

    const region = page.getByRole('region', { name: '시스템 건강 상태' });
    // 줄이 끊기는 자리는 글자 폭에 달렸다 — 글꼴이 다 불러와진 뒤 잰다
    await expect(region.getByText('120 비활성', { exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const [metric, total, lastBadge] of [
      ['파이프라인', '480개', '120 비활성'],
      ['데이터셋', '375개', '124 최신'],
    ] as const) {
      const btn = region.getByRole('button', { name: new RegExp(`^${metric} ${total}`) });
      const totalEl = btn.getByText(total, { exact: true });
      const dotEl = btn.getByText('·', { exact: true });
      const totalBox = await totalEl.boundingBox();
      const dotBox = await dotEl.boundingBox();
      const lastBox = await btn.getByText(lastBadge, { exact: true }).boundingBox();
      expect(totalBox && dotBox && lastBox).toBeTruthy();
      // 요약 줄이 실제로 줄을 바꾼 상태에서 잰다 — 마지막 배지가 총계보다 아래 줄에 있다
      expect(lastBox!.y).toBeGreaterThan(totalBox!.y + totalBox!.height / 2);
      // 같은 줄 — 세로 위치가 겹치고 점이 총계 오른쪽에 있다
      expect(Math.abs(totalBox!.y - dotBox!.y)).toBeLessThan(totalBox!.height);
      expect(dotBox!.x).toBeGreaterThan(totalBox!.x);
      // 마크업 검사(위 배치 측정이 못 잡는 회귀를 막는다): 총계와 점은 줄을 바꾸지 않는 한 묶음 —
      // 총계의 부모 안에 점이 있고 그 부모의 white-space 가 nowrap 이다. 묶는 방법을 바꾸면 이 단언도 함께 고친다.
      const group = await totalEl.locator('..').evaluate((parent) => ({
        hasDot: Array.from(parent.children).some((c) => c.textContent === '·'),
        whiteSpace: getComputedStyle(parent).whiteSpace,
      }));
      expect(group).toEqual({ hasDot: true, whiteSpace: 'nowrap' });
    }
  });

  /**
   * 활동 피드 긴 제목 줄 수 제한 (WD-1534)
   * - 긴 제목이 3줄(53px)까지 커져 행 높이가 들쭉날쭉하던 문제 — 제목 <p> 는 2줄을 넘지 않고,
   *   잘린 전체 제목은 title 속성으로 보인다. 짧은 제목 행과의 높이 차도 한 줄 이하여야 한다.
   * - 줄 수·높이는 happy-dom 이 재지 못해 E2E 로 둔다.
   */
  test('활동 피드 긴 제목 행은 2줄 높이로 제한된다 (WD-1534)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const longTitle = '데이터셋 「소방청_전국_화재출동_이력_통합_시군구별_월간_집계_2020년부터_2026년까지_원본_정제_파생_테이블_최종본」 가져오기 완료';
    const shortTitle = '짧은 제목 항목';
    await mockApi(
      page,
      'GET',
      '/api/v1/dashboard/activity',
      createActivityFeedResponse([
        createActivityItem({ id: 1, title: longTitle }),
        createActivityItem({ id: 2, title: shortTitle }),
      ]),
    );

    await page.goto('/');

    // exact 로 제목 <p> 만 겨눈다(부분 일치면 같은 문구가 든 다른 요소까지 잡힐 수 있다)
    const longP = page.getByText(longTitle, { exact: true });
    const shortP = page.getByText(shortTitle, { exact: true });
    await expect(longP).toBeVisible();
    await expect(shortP).toBeVisible();

    const measure = (loc: typeof longP) =>
      loc.evaluate((el) => ({
        height: el.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(el).lineHeight),
      }));
    const long = await measure(longP);
    const short = await measure(shortP);

    // line-height 가 normal 이면 parseFloat 가 NaN 이라 아래 비교가 뜻 모를 실패가 된다 — 먼저 잰 값이 숫자인지 본다
    expect(Number.isFinite(long.lineHeight)).toBe(true);

    // 긴 제목은 2줄 이하(+1px 여유) — 3줄(53px)이 다시 나오면 실패
    expect(long.height).toBeLessThanOrEqual(long.lineHeight * 2 + 1);
    // 긴 제목과 짧은 제목 행의 제목 높이 차는 한 줄 이하(+1px 여유)
    expect(long.height - short.height).toBeLessThanOrEqual(long.lineHeight + 1);

    // 잘린 전체 제목은 hover 로 볼 수 있어야 한다
    await expect(longP).toHaveAttribute('title', longTitle);
  });

  /**
   * 테스트 9: 모바일(375px) 뷰포트에서 통계 카드 라벨이 글자 단위로 깨지지 않는다
   * - 이슈 #60: 한글 라벨이 글자 단위 wrap되어 "데이터 셋", "빈 데이 터" 처럼 깨짐
   * - 수정: 라벨 span에 whitespace-nowrap, 컨테이너에 word-break:keep-all 적용
   * - 검증: 라벨이 단일 행으로 표시되어야 함 (라벨의 height가 1줄 높이여야 함)
   */
  test('모바일 뷰포트(375px)에서 통계 카드 라벨이 단어 보존 wrap된다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 모바일 뷰포트로 변경
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto('/');

    // 핵심 라벨이 보이는지 확인 (한글 단어가 깨지면 부분 매치 실패)
    const labels = ['파이프라인', '데이터셋', '1 빈 데이터', '1 오래됨', '8 최신'];
    for (const label of labels) {
      const el = page.getByText(label, { exact: true }).first();
      await expect(el).toBeVisible();
    }

    // 단어 단위 wrap 검증: 각 라벨 span의 computed style이 nowrap 또는 keep-all
    // 컨테이너에 [word-break:keep-all]이 적용되어 라벨이 한 줄로 유지되어야 함
    const dataSetLabel = page.getByText('데이터셋', { exact: true }).first();
    const labelBox = await dataSetLabel.boundingBox();
    // 한글 4글자 라벨의 폰트 크기는 14px (text-sm), 한 줄 높이 ~20px 이내
    // 글자 단위로 깨지면 2줄 → 36px 이상이 되므로 30px 미만이어야 한 줄임을 보장
    expect(labelBox?.height).toBeLessThan(30);

    const emptyLabel = page.getByText('1 빈 데이터', { exact: true }).first();
    const emptyBox = await emptyLabel.boundingBox();
    expect(emptyBox?.height).toBeLessThan(30);
  });

  /**
   * WD-574: 320px 폭(브라우저 400% 확대, WCAG 1.4.10 Reflow)에서 상단 요약 줄이 main 밖으로 넘치지 않는다.
   * - 요약 버튼 안 항목이 모두 whitespace-nowrap 이고 버튼이 줄을 바꾸지 않아, 숫자가 크고 항목이 모두 보이면
   *   데이터셋 요약이 main 폭을 넘어 main 안에 가로 스크롤이 생겼다.
   * - 파이프라인 네 상태·데이터셋 세 상태를 모두 세 자리 수로 채워 가장 긴 요약을 만든다.
   */
  test('320px 폭에서 시스템 건강 요약 줄이 줄을 바꿔 main 에 가로 스크롤이 생기지 않는다 (WD-574)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dashboard/health', {
      pipelineHealth: { total: 480, healthy: 120, failing: 120, running: 120, disabled: 120, trend: [1, 2, 3, 4, 5, 6, 7] },
      datasetHealth: { total: 375, fresh: 124, stale: 124, empty: 127, trend: [1, 2, 3, 4, 5, 6, 7] },
    });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/');

    // 요약이 다 그려진 뒤 잰다 — 가장 긴 항목들이 보여야 넘침 조건이 만들어진다.
    await expect(page.getByText('127 빈 데이터', { exact: true })).toBeVisible();
    await expect(page.getByText('120 비활성', { exact: true })).toBeVisible();

    const size = await page.locator('main').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(size.scroll).toBeLessThanOrEqual(size.client);

    // 요약 줄은 overflow-x-clip 이라 안의 내용이 넘쳐 잘려도 main 은 넓어지지 않는다 — 줄 자체의 넘침을 따로 본다(WD-1964)
    await expectNoOverflowWithin(summaryRow(page), '요약 줄');

    // 낱말은 여전히 한 덩어리 — 「빈 데이터」가 글자 단위로 깨지지 않는다(이슈 #60 회귀 방지).
    const emptyBox = await page.getByText('127 빈 데이터', { exact: true }).boundingBox();
    expect(emptyBox!.height).toBeLessThan(30);
  });

  /** 요약 줄 컨테이너 — 구분선 → 항목(HealthMetricItem) → 줄. 가로로 넘친 것을 자르는 요소다 */
  const summaryRow = (page: Page) => page.getByTestId('health-metric-divider').first().locator('../..');

  /**
   * WD-1964: 요약 줄이 줄바꿈되면 따로 놓인 세로 구분선이 줄 끝·줄 첫머리에 홀로 남았다.
   * 구분선은 항목에 붙어 있어(항목 = 구분선의 부모) 「같은 줄에서 왼쪽에 다른 항목이 있을 때」만 화면에 보여야 한다.
   * toBeInViewport 는 IntersectionObserver 판정이라 overflow: clip 으로 잘린 선을 보이지 않는 것으로 본다.
   * 시험이 어떤 줄 배치를 지났는지 확인할 수 있게, 같은 줄 왼쪽에 이웃이 있는 항목 수와 줄이 바뀌었는지를 돌려준다.
   */
  const expectDividersBetweenItems = async (page: Page) => {
    const dividers = page.getByTestId('health-metric-divider');
    await expect(dividers.first()).toBeAttached();
    // 화면 밖이면 잘리지 않은 선도 「안 보임」이 되므로 재기 전에 요약 줄을 화면 안으로 옮긴다
    await summaryRow(page).scrollIntoViewIfNeeded();
    const boxes = await dividers.evaluateAll((els) =>
      els.map((el) => {
        const { top, bottom, left } = el.parentElement!.getBoundingClientRect();
        return { top, bottom, left };
      }),
    );
    expect(boxes.length).toBeGreaterThanOrEqual(1);
    let withLeftNeighbor = 0;
    for (const [i, box] of boxes.entries()) {
      // 같은 줄 = 세로 범위가 겹친다
      const hasLeftNeighbor = boxes.some(
        (other, j) => j !== i && other.top < box.bottom && other.bottom > box.top && other.left < box.left,
      );
      if (hasLeftNeighbor) {
        withLeftNeighbor += 1;
        await expect(dividers.nth(i)).toBeInViewport();
      } else {
        await expect(dividers.nth(i)).not.toBeInViewport();
      }
    }
    // items-center 라 한 줄에서도 높이가 다르면 top 이 달라진다 — 세로 범위가 겹치지 않는 쌍이 있어야 줄이 바뀐 것이다
    const wrapped = boxes.some((a) => boxes.some((b) => b.top >= a.bottom));
    return { withLeftNeighbor, wrapped };
  };

  /** 요약 줄의 마지막 항목(「최근 임포트 N건」)까지 나오게 통계를 덮어쓴다 — 기본 모킹은 임포트가 없어 그 항목이 빠진다 (WD-1964) */
  const mockStatsWithImport = (page: Page) =>
    mockApi(
      page,
      'GET',
      '/api/v1/dashboard/stats',
      createDashboardStats({
        recentImports: [
          { id: 1, datasetId: 1, datasetName: '데이터셋 1', fileName: 'file_1.csv', status: 'COMPLETED', createdAt: '2026-05-15T10:00:00' },
        ],
      }),
    );

  test('요약 줄 구분선은 줄바꿈돼도 같은 줄의 두 항목 사이에만 보인다 (WD-1964)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // 세 자리 수로 긴 요약(WD-574 와 같은 목) — 320px 에서는 버튼 안에서도 줄이 바뀐다
    await mockApi(page, 'GET', '/api/v1/dashboard/health', createDashboardHealth({
      pipelineHealth: { total: 480, healthy: 120, failing: 120, running: 120, disabled: 120, trend: [1, 2, 3, 4, 5, 6, 7] },
      datasetHealth: { total: 375, fresh: 124, stale: 124, empty: 127, trend: [1, 2, 3, 4, 5, 6, 7] },
    }));
    await mockStatsWithImport(page);
    await page.goto('/');
    const region = page.getByRole('region', { name: '시스템 건강 상태' });
    // 늦게 끼어드는 항목(대시보드 수치·최근 임포트)까지 그려진 뒤 잰다
    await expect(region.getByRole('button', { name: '대시보드 0개', exact: true })).toBeVisible();
    await expect(region.getByText(/최근 임포트/)).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const { withLeftNeighbor, wrapped } = await expectDividersBetweenItems(page);
      // 시험이 두 상황(여러 줄 · 한 줄에 나란히)을 실제로 지나는지 확인한다
      if (width === 390) expect(wrapped).toBe(true);
      if (width === 1440) expect(withLeftNeighbor).toBeGreaterThanOrEqual(1);
    }
  });

  test('파이프라인 조회 권한이 없으면 첫 항목인 데이터셋 앞에 구분선이 보이지 않는다 (WD-1964)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await grantPipelinePermissions(page, []);
    await mockStatsWithImport(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    const region = page.getByRole('region', { name: '시스템 건강 상태' });
    await expect(region.getByRole('button', { name: '대시보드 0개', exact: true })).toBeVisible();
    await expect(region.getByText(/최근 임포트/)).toBeVisible();
    await expect(region.getByRole('button', { name: /^파이프라인/ })).toHaveCount(0);

    await expectDividersBetweenItems(page);
    await expect(region.getByTestId('health-metric-divider').first()).not.toBeInViewport();
  });

  test('요약 줄 첫 지표의 초점 링이 잘리지 않는다 (WD-1964)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const region = page.getByRole('region', { name: '시스템 건강 상태' });
    const first = region.getByRole('button', { name: /^파이프라인/ });
    await expect(first).toBeVisible();

    // 요약 줄 컨테이너가 overflow 를 자르므로, 버튼 왼쪽에 링 3px 만큼의 여유가 있어야 한다
    const buttonBox = await first.boundingBox();
    const rowBox = await summaryRow(page).boundingBox();
    expect(buttonBox!.x - 3).toBeGreaterThanOrEqual(rowBox!.x);
  });

  /**
   * 회귀: WD-332 — 모바일(390px)에서 최근 데이터셋에 긴 이름이 있으면 그리드 칸이 내용 최소 너비만큼 늘어나,
   * 최근 대시보드·최근 데이터셋 카드가 화면보다 넓어지고 「전체 보기」·배지가 오른쪽에서 잘렸다.
   * 카드는 화면 폭 안에 있고, 긴 이름은 말줄임되며, 본문이 가로로 스크롤되지 않아야 한다.
   */
  test('모바일 — 긴 데이터셋 이름이 있어도 최근 사용 카드가 화면 폭을 넘지 않는다 (WD-332)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const longName = '인사 급여 비밀 집계 파이프라인 > s1 (자동생성) 아주 긴 이름이 계속 이어지는 데이터셋';
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [{ id: 21, name: longName, storageType: 'TABLE', originType: 'TEMP', createdAt: '2026-04-03T00:00:00' }],
      page: 0,
      size: 5,
      totalElements: 15,
      totalPages: 3,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    const viewportWidth = 390;
    const datasetsCard = page.locator('[data-slot="card"]').filter({ has: page.getByRole('heading', { name: '최근 데이터셋' }) });
    const dashboardsCard = page.locator('[data-slot="card"]').filter({ has: page.getByRole('heading', { name: '최근 대시보드' }) });
    await expect(datasetsCard.getByText(longName)).toBeVisible();

    // 두 카드의 오른쪽 끝이 화면 안에 있다(수정 전에는 약 38px 넘침)
    for (const card of [datasetsCard, dashboardsCard]) {
      const box = await card.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewportWidth);
    }
    // 「전체 보기」 링크와 「임시」 배지가 화면 안에 다 보인다
    for (const el of [datasetsCard.getByRole('link', { name: '전체 보기' }), datasetsCard.getByText('임시', { exact: true })]) {
      const box = await el.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewportWidth);
    }
    // 긴 이름은 말줄임돼 실제 글자 폭보다 좁게 그려진다
    const nameEl = datasetsCard.getByText(longName);
    const { scrollWidth, clientWidth } = await nameEl.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(scrollWidth).toBeGreaterThan(clientWidth);
    // 본문(main)과 문서 전체 모두 가로로 스크롤되지 않는다
    const overflow = await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewportWidth);
  });

  /**
   * 회귀: WD-1115 — 최근 사용 카드 머리줄의 「전체 보기」(×2)와 빈 상태 「만들기」(×2) 링크는 글자 크기 그대로
   * 클릭 영역이 16~17px 높이뿐이라 디자인 가이드의 최소 클릭 타깃(32×32)에 못 미쳤다.
   * 네 링크 모두 박스가 32×32 이상이고, 눌렀을 때 여전히 제 주소로 이동하며, 카드 머리줄 높이는 늘지 않아야 한다.
   */
  test('최근 사용 카드의 「전체 보기」·「만들기」 링크 클릭 영역이 32×32 이상이다 (WD-1115)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // 최근 데이터셋 카드의 「만들기」 링크는 생성 권한이 있고 목록이 비었을 때만 보인다 — 기본 모킹은 대시보드가 비어 있어 「대시보드 만들기」가 보인다
    await grantDatasetPermissions(page, [...DATASET_WRITE_PERMISSIONS, ...HOME_PIPELINE_PERMISSIONS]);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]));
    await page.goto('/');

    const dashboardsCard = page.locator('[data-slot="card"]').filter({ has: page.getByRole('heading', { name: '최근 대시보드' }) });
    const datasetsCard = page.locator('[data-slot="card"]').filter({ has: page.getByRole('heading', { name: '최근 데이터셋' }) });
    const targets = [
      { link: dashboardsCard.getByRole('link', { name: '전체 보기' }), href: '/analytics/dashboards' },
      // 대시보드 「만들기」는 ?new=1 로 가지만 목록이 대화상자를 연 뒤 new 를 지우므로 도착 주소는 목록이다 (WD-1505)
      { link: dashboardsCard.getByRole('link', { name: '만들기' }), href: '/analytics/dashboards' },
      { link: datasetsCard.getByRole('link', { name: '전체 보기' }), href: '/data/datasets' },
      { link: datasetsCard.getByRole('link', { name: '만들기' }), href: '/data/datasets/new' },
    ];
    for (const { link } of targets) {
      await expect(link).toBeVisible();
      const box = await link.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(32);
      expect(box!.width).toBeGreaterThanOrEqual(32);
    }
    // 클릭 영역을 넓혀도 머리줄(28px)은 커지지 않는다
    for (const card of [dashboardsCard, datasetsCard]) {
      const header = await card.locator('[data-slot="card-header"]').boundingBox();
      expect(header!.height).toBeLessThanOrEqual(30);
    }
    // 눌렀을 때 제 주소로 이동한다 — 가운데뿐 아니라 32px 박스의 위·아래 끝 가까이를 눌러도 이동해야
    // 「박스는 컸는데 끝은 안 눌린다」 회귀(글자 줄만 눌리는 경우)를 잡는다
    // (WD-1810) 문서는 처음 한 번만 연다 — 누를 때마다 `goto('/')` 하면 모두 17번 열려 부하에서 30초를 넘겼다.
    // 클릭 뒤에는 뒤로 가기로 홈에 돌아오고, 주소와 링크를 기다려 앞 화면이 남은 채 재거나 누르지 않는다.
    for (const { link, href } of targets) {
      await expect(link).toBeVisible();
      const box = (await link.boundingBox())!;
      const positions = [
        { x: box.width / 2, y: box.height / 2 },
        { x: box.width / 2, y: 2 },
        { x: box.width / 2, y: box.height - 2 },
      ];
      for (const position of positions) {
        await link.click({ position });
        await expect(page).toHaveURL(new RegExp(`${href}$`));
        await page.goBack();
        await expect(page).toHaveURL('/');
        await expect(link).toBeVisible();
      }
    }
  });

  /**
   * 회귀: WD-1115 후속 — 카드 머리줄이 줄바꿈(제목 아래로 「총 N개 · 전체 보기」가 내려옴)될 때
   * 늘린 클릭 영역(-my-1.5)이 윗줄 제목 위로 2px 겹쳤다(줄 사이 간격 4px < 늘어난 6px).
   * 두 칸 그리드가 좁아지는 폭을 훑어 줄바꿈이 실제로 일어난 폭에서 링크 박스가 제목 박스와 겹치지 않는지 본다.
   */
  test('머리줄이 줄바꿈돼도 「전체 보기」 클릭 영역이 제목과 겹치지 않는다 (WD-1115 후속)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    let wrappedSeen = 0;
    for (const width of [640, 700, 760, 820, 900, 1024, 1100]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/');
      for (const name of ['최근 대시보드', '최근 데이터셋']) {
        const card = page.locator('[data-slot="card"]').filter({ has: page.getByRole('heading', { name }) });
        const link = card.getByRole('link', { name: '전체 보기' });
        await expect(link).toBeVisible();
        const title = (await card.getByRole('heading', { name }).boundingBox())!;
        const box = (await link.boundingBox())!;
        // 링크가 제목보다 아래 줄로 내려갔으면 줄바꿈된 것
        if (box.y + box.height / 2 > title.y + title.height) {
          wrappedSeen += 1;
          // 링크 박스 윗변이 제목 아랫변 이상이어야 한다(겹침 0) — 소수 픽셀 반올림 오차로 흔들리지 않게 0.5px 여유
          expect(box.y).toBeGreaterThanOrEqual(title.y + title.height - 0.5);
        }
      }
    }
    // 줄바꿈 폭을 하나도 못 만났다면 이 시험이 아무것도 검사하지 않은 것이다
    expect(wrappedSeen).toBeGreaterThan(0);
  });

  /**
   * 회귀: 이슈 #225 — 홈 위젯 스크롤 영역 일괄 점검
   * - "최근 임포트" / "최근 실행" 위젯은 slice(0,5)로 5건 고정 표시이며 내부 스크롤이 발생하면 안된다.
   *   (max-h-[13rem] 안에 5건이 들어가지 않아 첫 항목 상단이 잘리는 회귀)
   * - 풀리스트/페이지네이션 위젯(최근 대시보드/데이터셋, 주의 필요, 활동 피드)은 스크롤이 발생하더라도
   *   스크롤바와 컨텐츠 사이 우측 패딩(pr-2 = 8px)이 있어야 한다.
   */
  test('5건 고정 위젯("최근 임포트", "최근 실행")은 내부 스크롤이 발생하지 않는다 (이슈 #225)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // dashboard/stats를 5건 임포트 + 5건 실행으로 오버라이드
    await mockApi(page, 'GET', '/api/v1/dashboard/stats', {
      totalDatasets: 10,
      sourceDatasets: 6,
      derivedDatasets: 4,
      totalPipelines: 5,
      activePipelines: 3,
      recentImports: Array.from({ length: 5 }, (_, i) => ({
        id: i + 1,
        datasetId: i + 1,
        datasetName: `데이터셋 ${i + 1}`,
        fileName: `file_${i + 1}.csv`,
        status: 'COMPLETED',
        createdAt: '2026-05-15T10:00:00',
      })),
      recentExecutions: Array.from({ length: 5 }, (_, i) => ({
        id: i + 1,
        pipelineId: i + 1,
        pipelineName: `파이프라인 ${i + 1}`,
        status: 'COMPLETED',
        createdAt: '2026-05-15T10:00:00',
      })),
    });

    await page.goto('/');

    // "최근 임포트" 위젯 컨테이너 — 카드 제목 다음 형제인 CardContent 안의 div를 잡는다
    // 카드 헤더 텍스트로 카드 루트를 찾고, 내부의 첫 번째 .py-1.5 항목의 부모 div를 평가한다
    const importItem = page.getByText('데이터셋 1', { exact: true });
    await expect(importItem).toBeVisible();
    // 5건 모두 표시 확인 (잘림 회귀 방지)
    await expect(page.getByText('데이터셋 5', { exact: true })).toBeVisible();

    // 컨테이너의 scrollHeight == clientHeight (스크롤 미발생)
    // 항목 div의 부모(스크롤 컨테이너)를 직접 평가
    const importScrollState = await importItem.evaluate((node) => {
      // node = <p class="truncate text-sm">데이터셋 1</p>
      // 부모 체인: p -> .min-w-0 -> .py-1.5 항목 -> 스크롤 컨테이너 div
      const itemRow = node.closest('.py-1\\.5');
      const scrollContainer = itemRow?.parentElement;
      return {
        scrollHeight: scrollContainer?.scrollHeight ?? 0,
        clientHeight: scrollContainer?.clientHeight ?? 0,
      };
    });
    // 스크롤이 발생하지 않으려면 scrollHeight <= clientHeight여야 한다
    expect(importScrollState.scrollHeight).toBeLessThanOrEqual(importScrollState.clientHeight);

    // "최근 실행" 위젯도 동일 검증
    const execItem = page.getByText('파이프라인 1', { exact: true });
    await expect(execItem).toBeVisible();
    await expect(page.getByText('파이프라인 5', { exact: true })).toBeVisible();

    const execScrollState = await execItem.evaluate((node) => {
      const itemRow = node.closest('.py-1\\.5');
      const scrollContainer = itemRow?.parentElement;
      return {
        scrollHeight: scrollContainer?.scrollHeight ?? 0,
        clientHeight: scrollContainer?.clientHeight ?? 0,
      };
    });
    expect(execScrollState.scrollHeight).toBeLessThanOrEqual(execScrollState.clientHeight);
  });

  /**
   * WD-1116: 「최근 사용」 카드가 정확히 3장이면 2열 그리드의 오른쪽 아래 칸이 비었다.
   * 이제 마지막 카드(임포트 또는 실행)가 두 칸을 채우고, 2장·4장일 때는 그대로 반 폭이다.
   */
  async function mockRecentCards(page: Page, opts: { imports: boolean; executions: boolean }) {
    await mockApi(page, 'GET', '/api/v1/dashboard/stats', {
      totalDatasets: 10,
      sourceDatasets: 6,
      derivedDatasets: 4,
      totalPipelines: 5,
      activePipelines: 3,
      recentImports: opts.imports
        ? [{ id: 1, datasetId: 1, datasetName: '임포트 데이터셋', fileName: 'a.csv', status: 'COMPLETED', createdAt: '2026-05-15T10:00:00' }]
        : [],
      recentExecutions: opts.executions
        ? [{ id: 1, pipelineId: 1, pipelineName: '실행 파이프라인', status: 'COMPLETED', createdAt: '2026-05-15T10:00:00' }]
        : [],
    });
  }

  /** 「최근 사용」 section 과 그 직계 카드들의 박스를 읽는다. */
  async function recentCardBoxes(page: Page) {
    const section = page.locator('section[aria-labelledby="home-recent-heading"]');
    const cards = section.locator(':scope > div');
    const sectionBox = (await section.boundingBox())!;
    const boxes = [];
    for (const card of await cards.all()) boxes.push((await card.boundingBox())!);
    return { sectionBox, boxes };
  }

  for (const [name, imports, executions, title] of [
    ['임포트 없음·실행 있음', false, true, '최근 실행'],
    ['임포트 있음·실행 없음', true, false, '최근 임포트'],
  ] as const) {
    test(`최근 사용 카드가 3장(${name})이면 마지막 카드가 두 칸을 채운다 (WD-1116)`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await mockRecentCards(page, { imports, executions });
      await page.goto('/');
      await expect(page.getByRole('heading', { name: title })).toBeVisible();

      const { sectionBox, boxes } = await recentCardBoxes(page);
      expect(boxes).toHaveLength(3);
      // 위 두 장은 나란히(같은 줄) 반 폭
      expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThanOrEqual(1);
      // 마지막 카드는 아래 줄에서 첫 카드 왼쪽 끝~둘째 카드 오른쪽 끝까지 — 빈 칸이 없다
      expect(boxes[2].y).toBeGreaterThan(boxes[0].y + 10);
      expect(Math.abs(boxes[2].x - boxes[0].x)).toBeLessThanOrEqual(1);
      expect(Math.abs(boxes[2].x + boxes[2].width - (boxes[1].x + boxes[1].width))).toBeLessThanOrEqual(1);
      expect(Math.abs(boxes[2].width - sectionBox.width)).toBeLessThanOrEqual(1);
    });
  }

  test('최근 사용 카드가 4장이면 모두 반 폭이다 (WD-1116)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockRecentCards(page, { imports: true, executions: true });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '최근 실행' })).toBeVisible();

    const { sectionBox, boxes } = await recentCardBoxes(page);
    expect(boxes).toHaveLength(4);
    for (const box of boxes) {
      expect(box.width).toBeLessThan(sectionBox.width * 0.55);
    }
  });

  /**
   * 이슈 #226 — 활동 피드 더보기 버튼 제거 후 무한 스크롤로 전환
   * - sentinel 진입 시 자동으로 page=1 요청이 발생하고 누적 렌더되는지 검증
   * - 1페이지/2페이지가 같은 컨테이너에 누적되어 스크롤 위치가 보존되는지 검증
   * - "더보기" 버튼이 더 이상 존재하지 않음을 검증
   */
  test('활동 피드는 sentinel 진입 시 다음 페이지를 자동 fetch하여 누적 렌더한다 (이슈 #226)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    // page 파라미터에 따라 다른 응답을 주는 동적 핸들러 등록.
    // setupHomeMocks가 이미 GET /api/v1/dashboard/activity를 빈 응답으로 모킹해놨으므로
    // 우리는 우선순위가 더 높은(나중에 등록되는) 핸들러로 덮어쓴다.
    const requestedPages: number[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/dashboard/activity',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const reqUrl = new URL(route.request().url());
        const pageParam = Number(reqUrl.searchParams.get('page') ?? '0');
        requestedPages.push(pageParam);

        // page=0 → 20개 + hasMore=true, page=1 → 10개 + hasMore=false
        if (pageParam === 0) {
          const items = Array.from({ length: 20 }, (_, i) => ({
            id: i + 1,
            eventType: 'PIPELINE_SUCCESS',
            title: `활동 ${i + 1}`,
            description: `desc ${i + 1}`,
            severity: 'INFO',
            entityType: 'PIPELINE',
            entityId: i + 1,
            occurredAt: '2026-05-15T10:00:00',
            isResolved: true,
          }));
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ items, totalCount: 30, hasMore: true }),
          });
        }
        const items = Array.from({ length: 10 }, (_, i) => ({
          id: 21 + i,
          eventType: 'PIPELINE_SUCCESS',
          title: `활동 ${21 + i}`,
          description: `desc ${21 + i}`,
          severity: 'INFO',
          entityType: 'PIPELINE',
          entityId: 21 + i,
          occurredAt: '2026-05-15T09:00:00',
          isResolved: true,
        }));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ items, totalCount: 30, hasMore: false }),
        });
      },
    );

    await page.goto('/');

    // 1페이지 로드 완료 — 첫/마지막 항목 확인
    await expect(page.getByText('활동 1', { exact: true })).toBeVisible();
    await expect(page.getByText('활동 20', { exact: true })).toBeVisible();

    // "더보기" 버튼은 더 이상 존재하지 않아야 한다 (이슈 #226의 핵심)
    await expect(page.getByRole('button', { name: '더보기' })).toHaveCount(0);

    // sentinel이 컨테이너 내부에 존재하나 화면 밖이므로, 스크롤 컨테이너를 끝까지 내려서 진입시킴
    const scrollContainer = page.getByTestId('activity-feed-scroll');
    await scrollContainer.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });

    // 2페이지 진입으로 page=1 호출이 발생 — 새 항목이 화면에 누적
    await expect(page.getByText('활동 21', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('활동 30', { exact: true })).toBeVisible();

    // 1페이지 항목은 사라지지 않고 함께 렌더 (스크롤 누적)
    await expect(page.getByText('활동 1', { exact: true })).toBeAttached();

    // API 호출 시퀀스 검증 — page=0, page=1이 정확히 호출되었어야 함
    expect(requestedPages).toContain(0);
    expect(requestedPages).toContain(1);

    // 끝 도달 후 sentinel은 사라지고 끝 안내 표시
    await expect(page.getByTestId('activity-feed-sentinel')).toHaveCount(0);
    await expect(page.getByText('더 이상 항목이 없습니다.')).toBeVisible();
  });

  /**
   * WD-897: 활동 피드 필터 칩(24px)과 상태 선택 상자(36px)가 서로 높이가 달라 줄이 들쭉날쭉했고
   * 칩은 최소 히트 영역(32px)에도 못 미쳤다. 데스크톱·모바일 모두 같은 높이(≥32px)여야 한다.
   */
  test('활동 피드 필터 칩과 상태 선택 상자 높이가 같고 32 이상이다 (WD-897)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.goto('/');

    // 유형 칩들과 상태 선택 상자의 높이를 재서 서로 같고 32px 이상인지 단언한다.
    // alignCenter: 넓은 화면(같은 줄)에서만 세로 가운데 정렬까지 본다 — 390px 에서는 줄이 감겨 칩과 선택 상자가
    // 다른 줄에 놓일 수 있으니 높이만 본다.
    const expectUniformHeights = async (alignCenter: boolean) => {
      const chips = page.getByRole('group', { name: '유형' }).getByRole('button');
      await expect(chips.first()).toBeVisible();
      const select = page.getByRole('combobox', { name: '상태' });
      await expect(select).toBeVisible();
      const chipRects = await chips.evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, height: r.height };
        }),
      );
      const box = await select.boundingBox();
      // 칩은 권한 없으면 「전체」·「데이터셋」 2개뿐이다 — beforeEach 의 파이프라인 권한에 기대지 않도록 2 이상만 요구한다.
      expect(chipRects.length).toBeGreaterThanOrEqual(2);
      expect(box).not.toBeNull();
      const selectHeight = box!.height;
      const selectCenter = box!.y + selectHeight / 2;
      expect(selectHeight).toBeGreaterThanOrEqual(32);
      for (const c of chipRects) {
        expect(c.height).toBeGreaterThanOrEqual(32);
        expect(Math.abs(c.height - selectHeight)).toBeLessThanOrEqual(1);
        // 이슈의 「top 305 vs 299 로 6px 어긋남」 고정 — 세로 가운데 차이 1px 이하
        if (alignCenter) expect(Math.abs(c.top + c.height / 2 - selectCenter)).toBeLessThanOrEqual(1);
      }
    };

    await page.setViewportSize({ width: 1440, height: 900 });
    await expectUniformHeights(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await expectUniformHeights(false);
  });

  /**
   * 회귀: WD-875 — 활동 피드에서 유형·상태 필터로 0건이 되어도 「활동 내역이 없습니다.」와 파이프라인 버튼만
   * 보여, 필터 때문에 비었다는 사실도 풀 방법도 알 수 없었다. 필터 0건이면 별도 문구와 「필터 초기화」를 준다.
   */
  async function mockActivityFilteredEmpty(
    page: import('@playwright/test').Page,
    captured?: Array<{ type: string | null; severity: string | null }>,
  ) {
    await page.route(
      (url) => url.pathname === '/api/v1/dashboard/activity',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const reqUrl = new URL(route.request().url());
        const type = reqUrl.searchParams.get('type');
        const severity = reqUrl.searchParams.get('severity');
        // 요청 파라미터를 기록해 테스트가 「어떤 쿼리로 호출됐는지」 검증할 수 있게 한다
        captured?.push({ type, severity });
        // 필터가 하나라도 걸리면 0건, 없으면 1건 (src/types 타입의 팩토리로 생성)
        const body = type || severity ? createActivityFeedResponse([]) : createActivityFeedResponse([createActivityItem()]);
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(body),
        });
      },
    );
  }

  /**
   * WD-875: 「필터 초기화」를 누르면 눌린 버튼이 사라지므로 포커스가 유형 「전체」 버튼으로 옮겨져야 한다.
   * 포커스 이동은 happy-dom 으로 믿을 수 없어 E2E(@input)로 둔다. 필터·문구·요청 인자 단언은 vitest 로 옮겼다.
   */
  test('활동 피드 — 「필터 초기화」 뒤 포커스는 유형 「전체」 버튼으로 옮겨진다 (WD-875)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockActivityFilteredEmpty(page);
    await page.goto('/');
    await expect(page.getByText('데이터셋 생성 항목')).toBeVisible();

    await page.getByRole('button', { name: '파이프라인', exact: true }).click();
    await expect(page.getByText('조건에 맞는 활동이 없습니다.')).toBeVisible();
    await page.getByRole('button', { name: '필터 초기화' }).click();
    await expect(page.getByText('데이터셋 생성 항목')).toBeVisible();
    const typeGroup = page.getByRole('group', { name: '유형' });
    await expect(typeGroup.getByRole('button', { name: '전체', exact: true })).toBeFocused();
  });

  test('풀리스트 위젯("최근 대시보드"/"최근 데이터셋")은 스크롤 컨테이너에 우측 패딩이 있다 (이슈 #225)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 다수 항목으로 오버라이드하여 스크롤 발생 조건 확보
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards', {
      content: Array.from({ length: 10 }, (_, i) => ({
        id: i + 1,
        name: `대시보드 ${i + 1}`,
        widgetCount: i + 1,
      })),
      page: 0,
      size: 10,
      totalElements: 10,
      totalPages: 1,
    });
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: Array.from({ length: 10 }, (_, i) => ({
        id: i + 1,
        name: `데이터셋 ${i + 1}`,
        storageType: 'TABLE',
        originType: 'SOURCE',
        createdAt: '2026-05-15T10:00:00',
      })),
      page: 0,
      size: 10,
      totalElements: 10,
      totalPages: 1,
    });

    await page.goto('/');

    // 첫 항목으로 스크롤 컨테이너 접근 → padding-right >= 6px 검증
    const dashItem = page.getByText('대시보드 1', { exact: true }).first();
    await expect(dashItem).toBeVisible();
    const dashPadding = await dashItem.evaluate((node) => {
      // 대시보드 항목은 button 요소. 가장 가까운 scroll container를 부모 체인에서 찾는다.
      let el: HTMLElement | null = node as HTMLElement;
      while (el && el.parentElement) {
        const style = getComputedStyle(el);
        if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
          return parseFloat(style.paddingRight);
        }
        el = el.parentElement;
      }
      return 0;
    });
    expect(dashPadding).toBeGreaterThanOrEqual(6);

    // "최근 데이터셋"도 동일 검증
    const dsItem = page.getByText('데이터셋 1', { exact: true }).first();
    const dsPadding = await dsItem.evaluate((node) => {
      let el: HTMLElement | null = node as HTMLElement;
      while (el && el.parentElement) {
        const style = getComputedStyle(el);
        if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
          return parseFloat(style.paddingRight);
        }
        el = el.parentElement;
      }
      return 0;
    });
    expect(dsPadding).toBeGreaterThanOrEqual(6);
  });

  test('「최근 대시보드」·「최근 데이터셋」 행의 초점 링이 보이고 스크롤 상자에 잘리지 않는다 (WD-1958)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards', createPageResponse([createDashboardListItem({ name: '대시보드 1' })]));
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([createDataset({ name: '데이터셋 1' })]));
    await page.goto('/');

    for (const name of [/^대시보드 1 위젯/, /^데이터셋 1/]) {
      const row = page.getByRole('region', { name: '최근 사용' }).getByRole('button', { name });
      // 키보드로 온 초점이어야 링이 보인다 — 바로 앞 「전체 보기」에서 Tab 으로 들어간다
      await row.evaluate((el) => el.closest<HTMLElement>('[data-slot="card"]')!.querySelector('a')!.focus());
      await page.keyboard.press('Tab');
      await expect(row).toBeFocused();
      await expect(row).toHaveCSS('box-shadow', /3px inset/);
      // 행이 스크롤 상자 밖으로 나가면 그쪽 링이 잘린다 — 네 변이 모두 상자 안이어야 한다
      const inside = await row.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const box = el.parentElement!.getBoundingClientRect();
        return r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom;
      });
      expect(inside).toBe(true);
    }
  });

  test('활동 피드 높이가 뷰포트에 연동된다 (고정 32rem 회귀 방지)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // `h-[32rem]`(512px)은 화면 크기와 무관한 고정값이라, 낮은 화면에서 피드 하나가
    // 뷰포트보다 커지는 구간이 생겼다. 홈은 main(457px)·피드(604px)·다른 카드(191px)가
    // 동시에 스크롤되던 화면이라 이 고정값이 체감을 가장 악화시켰다.
    // 내부 스크롤 자체는 #225에서 확정된 설계이므로 유지하고, 높이 산정만 검증한다.
    await page.setViewportSize({ width: 1280, height: 600 });
    // setupHomeMocks의 빈 활동 응답을 덮어써서 피드가 실제로 렌더되게 한다
    await page.route(
      (url) => url.pathname === '/api/v1/dashboard/activity',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            items: Array.from({ length: 30 }, (_, i) => ({
              id: i + 1,
              eventType: 'PIPELINE_SUCCESS',
              title: `활동 ${i + 1}`,
              description: `desc ${i + 1}`,
              severity: 'INFO',
              entityType: 'PIPELINE',
              entityId: i + 1,
              occurredAt: '2026-05-15T10:00:00',
              isResolved: true,
            })),
            hasMore: false,
          }),
        });
      }
    );
    await page.goto('/');

    const feed = page.getByTestId('activity-feed-scroll');
    await expect(feed).toBeVisible();

    const { height, viewport } = await feed.evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      viewport: window.innerHeight,
    }));

    // 뷰포트 절반을 넘지 않아야 한다 — 넘으면 고정 픽셀 높이로 되돌아간 것이다.
    expect(height).toBeLessThanOrEqual(viewport / 2 + 1);
  });

});

