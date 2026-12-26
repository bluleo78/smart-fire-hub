/**
 * 홈 본체 화면 시험 — e2e/pages/home.spec.ts(WD-1440, WD-1430 하위 7/7)에서 브라우저가 필요 없는 검증을 옮겼다.
 * 옮긴 것: 건강 상태바 수치·총계·배지·스파크라인 값·라벨, 주의 필요, 퀵 액션 이동, 활동 피드(항목·필터·0건 안내),
 *   최근 대시보드/데이터셋 카드(요청 인자·출처 라벨), 헤딩 구조, 파이프라인 조회 권한 없는 홈.
 * 남긴 것(E2E 태그): 폭·높이·겹침·스크롤·computed style 측정(@layout), Enter 키·초기화 뒤 포커스(@input),
 *   IntersectionObserver 무한 스크롤(@platform), 대표 렌더 1건(@wiring).
 * WD-1440 홈 부가(마지막 네 describe): home-activity-filter-inp(홈 전체 재렌더 없음), home-load-error(조회 실패 안내),
 *   home-permission-unknown(권한 조회 실패), home-recent-name-title(말줄임 이름의 title)에서 옮겼다. 활동 피드 드리프트·필터 전환은
 *   ActivityFeedCard.test.tsx 로 갔다. 초점 이동·측정·오프라인 전환은 해당 E2E 에 남았다.
 * 기존 HomePage.*.test.tsx·ActivityFeedCard.test.tsx 는 건드리지 않는다. 시험 파일은 화면당 하나라 여기에 describe 로 더한다.
 */
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { useRef } from 'react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createDashboardListItem } from '../../e2e/factories/analytics.factory';
import { createActivityFeedResponse, createActivityItem, createDashboardStats } from '../../e2e/factories/dashboard.factory';
import { createDataset } from '../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../e2e/fixtures/api-mock';
import { useDashboardStats } from '../hooks/queries/useDashboard';
import { resetScrollPositionsForTest, useScrollRestoration } from '../hooks/useScrollRestoration';
import {
  API,
  captureRequests,
  chooseOption,
  createGate,
  errorResponse,
  expectQueriesSettled,
  homeHandlers,
  type HomeOverrides,
  renderCommon,
  sleep,
} from './commonTest.test-helpers';
import HomePage from './HomePage';

// 홈 본체가 렌더될 때마다 부르는 통계 조회 훅을 세어 「홈이 다시 렌더됐는가」를 잰다(동작은 그대로 통과시킨다) — 활동 피드 카드는 이 훅을 쓰지 않는다
vi.mock('../hooks/queries/useDashboard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/queries/useDashboard')>();
  return { ...actual, useDashboardStats: vi.fn(actual.useDashboardStats) };
});

/** 홈의 파이프라인 요약·바로가기·필터를 보는 권한(WD-272) — 조회 + 실행 */
const PIPELINE_PERMISSIONS = ['pipeline:read', 'pipeline:execute'];
/** 「새 데이터셋」 퀵 액션을 보는 권한(WD-144) */
const DATASET_WRITE = ['dataset:read', 'dataset:write'];

/** 홈을 올린다 — 기본 권한은 파이프라인 조회·실행. over 로 대시보드 조회 응답을, handlers 로 앞서 가릴 핸들러를 준다 */
function renderHome(opts: { permissions?: string[]; over?: HomeOverrides; handlers?: RequestHandler[] } = {}) {
  return renderCommon(<HomePage />, {
    path: '/',
    permissions: opts.permissions ?? PIPELINE_PERMISSIONS,
    handlers: [...(opts.handlers ?? []), ...homeHandlers(opts.over)],
  });
}

/** 실패 안내(role=alert) 중 이 문구를 가진 것 */
async function alertWith(text: string): Promise<HTMLElement> {
  return (await screen.findByText(text)).closest('[role="alert"]') as HTMLElement;
}

/** 건강 상태 영역 — 데이터셋 요약이 그려진 뒤(건강·권한 조회가 끝난 뒤)에 돌려준다 */
async function healthRegion(): Promise<HTMLElement> {
  const region = await screen.findByRole('region', { name: '시스템 건강 상태' });
  await within(region).findByRole('button', { name: /^데이터셋/ });
  return region;
}

/** 건강 상태 응답 — 파이프라인·데이터셋 두 지표 */
function health(pipelineHealth: object, datasetHealth: object) {
  return { pipelineHealth, datasetHealth };
}
const ZERO_TREND = [0, 0, 0, 0, 0, 0, 0];
/** 파이프라인이 모두 정상인 건강 지표 */
const PIPELINE_ALL_OK = { total: 5, healthy: 5, failing: 0, running: 0, disabled: 0, trend: [1, 1, 2, 1, 2, 1, 1] };

/** 「최근 데이터셋」·「최근 대시보드」 카드 — 제목 h3 를 품은 카드 */
function recentCard(title: string): HTMLElement {
  return screen.getByRole('heading', { level: 3, name: title }).closest('[data-slot="card"]') as HTMLElement;
}

describe('홈 — 건강 상태바 (E2E home.spec 이전)', () => {
  // 대표 렌더(E2E 에는 @wiring 으로 따로 남는다) — 제목·환영·요약·퀵 액션·옛 라벨 없음
  it('홈 기본 요소가 렌더링된다', async () => {
    renderHome({ permissions: [...DATASET_WRITE, ...PIPELINE_PERMISSIONS] });
    expect(await screen.findByRole('heading', { name: '홈' })).toBeVisible();
    expect(screen.getByText('환영합니다, 테스트 사용자님!')).toBeVisible();
    const region = await healthRegion();
    expect(within(region).getByRole('button', { name: /파이프라인 .* 실패/ })).toBeVisible();
    expect(within(region).getByRole('button', { name: /데이터셋 .* 최신/ })).toBeVisible();
    expect(await screen.findByRole('button', { name: /새 데이터셋/ })).toBeVisible();
    const quick = screen.getByRole('region', { name: '퀵 액션' });
    expect(within(quick).getByRole('button', { name: /파이프라인 목록/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /쿼리 목록/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /대시보드 목록/ })).toBeVisible();
    // WD-1339: 옛 라벨은 없다
    expect(screen.queryByRole('button', { name: /SQL 편집기|대시보드 관리/ })).toBeNull();
    expect(screen.getByText('활동 피드')).toBeVisible();
    expect(await within(region).findByRole('button', { name: '대시보드 0개' })).toBeVisible();
  });

  it('건강 상태바 대시보드 지표를 누르면 대시보드 목록으로 이동한다 (WD-898)', async () => {
    const { user, location } = renderHome();
    const region = await healthRegion();
    await user.click(await within(region).findByRole('button', { name: '대시보드 0개' }));
    expect(location()).toBe('/analytics/dashboards');
  });

  it('대시보드 목록 조회가 실패해도 지표는 「—」로 남고 눌러 이동한다 (WD-898)', async () => {
    const { user, location } = renderHome({
      handlers: [http.get(API + '/analytics/dashboards', () => errorResponse(500, '서버 오류'))],
    });
    const region = await healthRegion();
    const button = await within(region).findByRole('button', { name: '대시보드 — 불러오지 못함' });
    expect(button).toHaveTextContent('—');
    await user.click(button);
    expect(location()).toBe('/analytics/dashboards');
  });

  it('건강 상태바 대시보드 수치는 목록을 받기 전엔 0개 대신 로딩 표시다 (WD-898)', async () => {
    const gate = createGate();
    renderHome({
      handlers: [
        http.get(API + '/analytics/dashboards', async () => {
          await gate.promise;
          return HttpResponse.json(createPageResponse([], { totalElements: 12 }));
        }),
      ],
    });
    const region = await healthRegion();
    try {
      const loading = await within(region).findByRole('button', { name: '대시보드 — 불러오는 중' });
      expect(loading).toHaveAttribute('aria-busy', 'true');
      expect(within(loading).getByTestId('dashboard-count-skeleton')).toBeInTheDocument();
      // 응답을 붙잡아 둔 동안에는 「0개」 글자가 없다
      expect(loading).not.toHaveTextContent('0개');
    } finally {
      gate.release();
    }
    const loaded = await within(region).findByRole('button', { name: '대시보드 12개' });
    expect(loaded).toHaveTextContent(/12개/);
    expect(loaded).toHaveAttribute('aria-busy', 'false');
    expect(within(region).queryByTestId('dashboard-count-skeleton')).toBeNull();
  });

  it('시스템 건강 상태 수치가 표시된다', async () => {
    renderHome();
    await healthRegion();
    expect(screen.getByText('1 실패')).toBeVisible();
    expect(screen.getByText('3 정상')).toBeVisible();
    expect(screen.getByText('1 비활성')).toBeVisible();
    expect(screen.getByText('8 최신')).toBeVisible();
    expect(screen.getByText('1 오래됨')).toBeVisible();
    expect(screen.getByText('1 빈 데이터')).toBeVisible();
  });

  it('스파크라인이 health API의 trend 값을 그대로 반영한다', async () => {
    renderHome({
      over: {
        health: health(
          { total: 5, healthy: 3, failing: 1, running: 0, disabled: 1, trend: [1, 1, 1, 1, 1, 1, 10] },
          { total: 10, fresh: 8, stale: 1, empty: 1, trend: [5, 5, 5, 5, 5, 5, 5] },
        ),
      },
    });
    await healthRegion();
    const pipelineBars = Array.from(screen.getByTestId('pipeline-sparkline').children) as HTMLElement[];
    const datasetBars = Array.from(screen.getByTestId('dataset-sparkline').children) as HTMLElement[];
    // 막대 개수 = trend 길이, 최댓값 막대 100%, 첫 막대 (1/10)*100 = 10%
    expect(pipelineBars).toHaveLength(7);
    expect(datasetBars).toHaveLength(7);
    expect(pipelineBars.at(-1)!.style.height).toBe('100%');
    expect(pipelineBars[0].style.height).toBe('10%');
    expect(datasetBars.map((b) => b.style.height)).toEqual(new Array(7).fill('100%'));
  });

  it('스파크라인은 합계 0 이면 「최근 7일 없음」을 보이고 값이 있으면 라벨에 합계를 담는다 (WD-1533)', async () => {
    renderHome({
      over: {
        health: health(
          { total: 5, healthy: 3, failing: 1, running: 0, disabled: 1, trend: ZERO_TREND },
          { total: 10, fresh: 8, stale: 1, empty: 1, trend: [1, 0, 0, 2, 5, 1, 3] },
        ),
      },
    });
    await healthRegion();
    const pipeline = screen.getByTestId('pipeline-sparkline');
    const dataset = screen.getByTestId('dataset-sparkline');
    // 합계 0 — 막대 없이 문구만, 라벨은 「없음」으로 끝난다
    expect(within(pipeline).getByText('최근 7일 없음')).toBeVisible();
    expect(pipeline.querySelectorAll(':scope > div')).toHaveLength(0);
    expect(pipeline).toHaveAttribute('aria-label', '최근 7일 파이프라인 실행 추이 — 최근 7일 없음');
    // 값이 있음 — 막대 7개, 문구 없음, 합계 12 와 단위 「건」
    expect(dataset.querySelectorAll(':scope > div')).toHaveLength(7);
    expect(within(dataset).queryByText('최근 7일 없음')).toBeNull();
    expect(dataset).toHaveAttribute(
      'aria-label',
      '최근 7일 데이터셋 변경 추이 — 합계 12건, 일별(오래된 날부터) 1, 0, 0, 2, 5, 1, 3',
    );
  });

  it('건강 상태바 파이프라인 지표도 배지 앞에 총계를 보인다 (WD-1205)', async () => {
    renderHome();
    const region = await healthRegion();
    expect(within(region).getByRole('button', { name: /^파이프라인 5개\s?, 1 실패 3 정상 1 비활성/ })).toBeVisible();
  });

  it('건강 상태바 데이터셋 지표는 겹치는 배지 앞에 총계를 보인다 (WD-1205)', async () => {
    renderHome({
      over: {
        health: health(PIPELINE_ALL_OK, { total: 3, fresh: 2, stale: 0, empty: 2, trend: [0, 0, 0, 0, 0, 0, 3] }),
      },
    });
    const region = await healthRegion();
    const btn = within(region).getByRole('button', { name: /^데이터셋 3개\s?, 2 빈 데이터 2 최신/ });
    expect(within(btn).getByText('3개', { exact: true })).toBeVisible();
  });

  it('건강 상태바 데이터셋 지표는 0개일 때 총계 하나만 보인다 (WD-1205)', async () => {
    renderHome({ over: { health: health(PIPELINE_ALL_OK, { total: 0, fresh: 0, stale: 0, empty: 0, trend: ZERO_TREND }) } });
    const region = await healthRegion();
    const btn = within(region).getByRole('button', { name: /^데이터셋 0개/ });
    expect(within(btn).getAllByText('0개', { exact: true })).toHaveLength(1);
    // 0개면 배지·가운뎃점 없이 총계만
    expect(within(btn).queryByText(/빈 데이터|오래됨|최신|·/)).toBeNull();
  });

  it('건강 상태바 데이터셋 지표는 총계가 있어도 배지가 모두 0이면 구분점 없이 총계만 보인다 (WD-1205)', async () => {
    renderHome({
      over: { health: health(PIPELINE_ALL_OK, { total: 3, fresh: 0, stale: 0, empty: 0, trend: [0, 0, 0, 0, 0, 0, 3] }) },
    });
    const region = await healthRegion();
    const btn = within(region).getByRole('button', { name: /^데이터셋 3개 최근 7일/ });
    expect(within(btn).getByText('3개', { exact: true })).toBeVisible();
    expect(within(btn).queryByText(/빈 데이터|오래됨|최신|·|,/)).toBeNull();
  });

  it('건강 상태바 파이프라인 지표도 배지가 모두 0이면 구분점 없이 총계만 보인다 (WD-1205)', async () => {
    renderHome({
      over: {
        health: health(
          { total: 2, healthy: 0, failing: 0, running: 0, disabled: 0, trend: ZERO_TREND },
          { total: 3, fresh: 2, stale: 0, empty: 2, trend: [0, 0, 0, 0, 0, 0, 3] },
        ),
      },
    });
    const region = await healthRegion();
    const btn = within(region).getByRole('button', { name: /^파이프라인 2개 최근 7일/ });
    expect(within(btn).queryByText(/실패|실행중|정상|비활성|·|,/)).toBeNull();
  });
});

describe('홈 — 주의 필요·퀵 액션·최근 카드 (E2E home.spec 이전)', () => {
  it('주의 항목이 있으면 주의 필요 섹션이 표시된다', async () => {
    renderHome({
      over: {
        attention: [
          { entityType: 'PIPELINE', entityId: 10, severity: 'CRITICAL', title: '파이프라인 실행 실패', description: '3회 연속 실패하였습니다.' },
          { entityType: 'DATASET', entityId: 20, severity: 'WARNING', title: '데이터셋 데이터 없음', description: '마지막 업데이트로부터 7일이 지났습니다.' },
        ],
      },
    });
    expect(await screen.findByText('주의 필요')).toBeVisible();
    // 항목 개수 배지
    expect(screen.getByText('2')).toBeVisible();
    expect(screen.getByText('파이프라인 실행 실패')).toBeVisible();
    expect(screen.getByText('긴급')).toBeVisible();
    expect(screen.getByText('3회 연속 실패하였습니다.')).toBeVisible();
    expect(screen.getByText('데이터셋 데이터 없음')).toBeVisible();
    expect(screen.getByText('경고')).toBeVisible();
    expect(screen.getByText('마지막 업데이트로부터 7일이 지났습니다.')).toBeVisible();
  });

  it('주의 항목이 없으면 주의 필요 섹션이 숨겨지고 모든 시스템 정상이 보인다', async () => {
    renderHome({
      over: {
        health: health(PIPELINE_ALL_OK, { total: 10, fresh: 10, stale: 0, empty: 0, trend: [1, 2, 1, 1, 2, 1, 2] }),
        attention: [],
      },
    });
    expect(await screen.findByText('모든 시스템 정상')).toBeVisible();
    expect(screen.queryByText('주의 필요')).toBeNull();
  });

  it('퀵 액션 버튼 클릭 시 올바른 페이지로 이동한다', async () => {
    const { user, location } = renderHome({ permissions: [...DATASET_WRITE, ...PIPELINE_PERMISSIONS] });
    const quick = await screen.findByRole('region', { name: '퀵 액션' });
    await user.click(await within(quick).findByRole('button', { name: /새 데이터셋/ }));
    expect(location()).toBe('/data/datasets/new');
    await user.click(within(quick).getByRole('button', { name: /파이프라인 목록/ }));
    expect(location()).toBe('/pipelines');
    await user.click(within(quick).getByRole('button', { name: /쿼리 목록/ }));
    expect(location()).toBe('/analytics/queries');
    await user.click(within(quick).getByRole('button', { name: /대시보드 목록/ }));
    expect(location()).toBe('/analytics/dashboards');
  });

  // 감사 로그 id·실행 id 와 대상 id 를 서로 다르게 둬 뒤바뀜을 잡는다
  it('최근 임포트·최근 실행 행을 누르면 대상 화면으로 간다 (WD-1958)', async () => {
    const { user, location } = renderHome({
      over: {
        stats: {
          totalDatasets: 10,
          sourceDatasets: 6,
          derivedDatasets: 4,
          totalPipelines: 5,
          activePipelines: 3,
          recentImports: [
            { id: 31, datasetId: 3, datasetName: '임포트 데이터셋', fileName: 'a.csv', status: 'COMPLETED', createdAt: '2026-05-15T10:00:00' },
          ],
          recentExecutions: [
            { id: 41, pipelineId: 4, pipelineName: '실행 파이프라인', status: 'COMPLETED', createdAt: '2026-05-15T10:00:00' },
          ],
        },
      },
    });
    const importLink = await screen.findByRole('link', { name: /임포트 데이터셋/ });
    const execLink = await screen.findByRole('link', { name: /실행 파이프라인/ });
    expect(importLink).toHaveAttribute('href', '/data/datasets/3');
    expect(execLink).toHaveAttribute('href', '/pipelines/4/executions/41');
    // 키보드로 옮긴 초점이 보이도록 디자인 시스템 초점 링을 단다
    for (const link of [importLink, execLink]) expect(link).toHaveClass('focus-visible:ring-[3px]');

    await user.click(importLink);
    expect(location()).toBe('/data/datasets/3');
    // 홈은 라우트 밖에 그대로 있어 이동 뒤에도 다른 행을 누를 수 있다
    await user.click(execLink);
    expect(location()).toBe('/pipelines/4/executions/41');
  });

  // 통계를 다시 조회하면 초점을 둔 행이 상위 5건에서 밀려나거나(밀림) 카드째 사라진다(빔) — 두 카드가 같은 규칙이다
  it.each([
    { card: '최근 임포트', field: 'recentImports', name: (id: number) => `자료 ${id}` },
    { card: '최근 실행', field: 'recentExecutions', name: (id: number) => `흐름 ${id}` },
  ])('$card — 초점을 둔 행이 사라지면 이웃 행, 카드가 사라지면 「최근 데이터셋」 「전체 보기」로 초점이 간다 (WD-1958)', async ({ card, field, name }) => {
    /** ids 순서대로 행을 만든 통계 응답 — 행에 두 카드의 필드를 모두 채워 한 모양으로 쓴다 */
    const stats = (ids: number[]) => createDashboardStats({
      [field]: ids.map((id) => ({
        id,
        datasetId: id,
        datasetName: name(id),
        fileName: `${id}.csv`,
        pipelineId: id,
        pipelineName: name(id),
        status: 'COMPLETED',
        createdAt: '2026-12-09T00:00:00Z',
      })),
    });
    let body = stats([5, 4, 3, 2, 1]);
    const { queryClient } = renderHome({ handlers: [http.get(API + '/dashboard/stats', () => HttpResponse.json(body))] });
    const refetch = () => act(() => queryClient.invalidateQueries({ queryKey: ['dashboard', 'stats'] }));
    const row = (id: number) => screen.findByRole('link', { name: new RegExp(name(id)) });

    // 새 행이 앞에 끼어 마지막 행(1)이 밀려난다 → 그 자리에 온 행(2)
    const last = await row(1);
    act(() => last.focus());
    body = stats([6, 5, 4, 3, 2]);
    await refetch();
    await waitFor(() => expect(last).not.toBeInTheDocument());
    expect(await row(2)).toHaveFocus();

    // 기록이 모두 없어져 카드가 사라진다 → 늘 있는 앞 카드의 「전체 보기」
    body = stats([]);
    await refetch();
    await waitFor(() => expect(screen.queryByRole('heading', { level: 3, name: card })).toBeNull());
    expect(within(recentCard('최근 데이터셋')).getByRole('link', { name: '전체 보기' })).toHaveFocus();
  });

  it('최근 대시보드와 데이터셋이 카드에 표시된다', async () => {
    renderHome({
      over: {
        dashboards: createPageResponse(
          [
            { id: 1, name: '소방 현황 대시보드', widgetCount: 5 },
            { id: 2, name: '기상 분석 대시보드', widgetCount: 3 },
          ],
          { size: 5 },
        ),
        datasets: createPageResponse(
          [
            { id: 1, name: '소방서 위치 데이터', storageType: 'TABLE', originType: 'SOURCE', createdAt: '2026-04-01T00:00:00' },
            { id: 2, name: '화재 발생 통계', storageType: 'TABLE', originType: 'DERIVED', createdAt: '2026-04-02T00:00:00' },
          ],
          { size: 5 },
        ),
      },
    });
    expect(await screen.findByText('소방 현황 대시보드')).toBeVisible();
    expect(screen.getByText('기상 분석 대시보드')).toBeVisible();
    expect(screen.getByText('위젯 5개')).toBeVisible();
    expect(screen.getByText('위젯 3개')).toBeVisible();
    expect(await screen.findByText('소방서 위치 데이터')).toBeVisible();
    expect(screen.getByText('화재 발생 통계')).toBeVisible();
    expect(screen.getByText('원본')).toBeVisible();
    expect(screen.getByText('파생')).toBeVisible();
  });

  it('최근 데이터셋 카드는 최신 순으로 요청하고 응답 순서대로 그린다 (WD-874)', async () => {
    const names = ['가장 최신', '두 번째', '세 번째', '네 번째', '다섯 번째'];
    const cap = captureRequests('get', '/datasets', () =>
      createPageResponse(
        names.map((name, i) => ({
          id: 100 - i,
          name,
          storageType: 'TABLE',
          originType: 'SOURCE',
          createdAt: '2026-04-0' + (5 - i) + 'T00:00:00',
        })),
        { size: 5, totalElements: 9, totalPages: 2 },
      ),
    );
    renderHome({ handlers: [cap.handler] });
    expect(await screen.findByText('가장 최신')).toBeVisible();
    const card = recentCard('최근 데이터셋');
    expect(Array.from(card.querySelectorAll('button span.truncate')).map((e) => e.textContent)).toEqual(names);
    expect(cap.calls.length).toBeGreaterThan(0);
    const params = cap.calls[0].url.searchParams;
    expect(params.get('sortBy')).toBe('createdAt');
    expect(params.get('sortDir')).toBe('desc');
    expect(params.get('size')).toBe('5');
  });

  it('최근 데이터셋 — 임시 데이터셋은 「임시」, 원본·파생·문서는 각자 라벨로 보인다 (WD-296)', async () => {
    renderHome({
      over: {
        datasets: createPageResponse(
          [
            { id: 11, name: '급여 집계 > s1 (자동생성)', storageType: 'TABLE', originType: 'TEMP', createdAt: '2026-04-03T00:00:00' },
            { id: 12, name: '소방서 위치 데이터', storageType: 'TABLE', originType: 'SOURCE', createdAt: '2026-04-02T00:00:00' },
            { id: 13, name: '화재 발생 통계', storageType: 'TABLE', originType: 'DERIVED', createdAt: '2026-04-01T00:00:00' },
            { id: 14, name: '점검 보고서', storageType: 'DOCUMENT', originType: 'SOURCE', createdAt: '2026-03-31T00:00:00' },
          ],
          { size: 5 },
        ),
      },
    });
    await screen.findByText('점검 보고서');
    const row = (name: string) => screen.getAllByRole('button').find((b) => b.textContent?.includes(name)) as HTMLElement;
    expect(row('급여 집계 > s1 (자동생성)')).toHaveTextContent('임시');
    expect(row('급여 집계 > s1 (자동생성)')).not.toHaveTextContent('원본');
    expect(row('소방서 위치 데이터')).toHaveTextContent('원본');
    expect(row('화재 발생 통계')).toHaveTextContent('파생');
    expect(row('점검 보고서')).toHaveTextContent('문서');
  });

  it('최근 데이터셋 — 파일 데이터셋은 출처 대신 「파일」로 보인다 (WD-760)', async () => {
    renderHome({
      over: {
        datasets: createPageResponse(
          [
            { id: 31, name: '현장 사진 묶음', storageType: 'FILE', originType: 'SOURCE', createdAt: '2026-04-03T00:00:00' },
            { id: 32, name: '소방서 위치 데이터', storageType: 'TABLE', originType: 'SOURCE', createdAt: '2026-04-02T00:00:00' },
          ],
          { size: 5 },
        ),
      },
    });
    await screen.findByText('현장 사진 묶음');
    const row = (name: string) => screen.getAllByRole('button').find((b) => b.textContent?.includes(name)) as HTMLElement;
    expect(row('현장 사진 묶음')).toHaveTextContent('파일');
    expect(row('현장 사진 묶음')).not.toHaveTextContent('원본');
    expect(row('소방서 위치 데이터')).toHaveTextContent('원본');
  });

  it('각 섹션마다 시멘틱 헤딩(h2/h3)이 존재한다 (이슈 #62)', async () => {
    renderHome();
    expect(await screen.findByRole('heading', { level: 1, name: '홈' })).toBeVisible();
    // 아래 영역은 주의 항목 응답 뒤에 보인다(WD-2054) — 보인 뒤에 헤딩을 센다
    await screen.findByRole('region', { name: '퀵 액션' });
    for (const name of ['시스템 건강 상태', '퀵 액션', '최근 사용', '활동 피드']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
    }
    for (const name of ['최근 대시보드', '최근 데이터셋']) {
      expect(screen.getByRole('heading', { level: 3, name })).toBeInTheDocument();
    }
    expect(document.querySelectorAll('h1, h2, h3').length).toBeGreaterThanOrEqual(6);
  });

  it('최근 사용 영역은 자체 h2 아래에 카드 h3 를 둔다 (WD-1071)', async () => {
    renderHome();
    const expected = [
      { text: '퀵 액션', level: 'H2' },
      { text: '최근 사용', level: 'H2' },
      { text: '최근 대시보드', level: 'H3' },
      { text: '최근 데이터셋', level: 'H3' },
      { text: '활동 피드', level: 'H2' },
    ];
    for (const { text } of expected) {
      await screen.findByRole('heading', { name: text });
    }
    const names = expected.map((h) => h.text);
    const headings = Array.from(document.querySelectorAll('h1, h2, h3')).map((el) => ({
      text: (el.textContent ?? '').trim(),
      level: el.tagName,
    }));
    // 문서 순서대로 걸러 한 번에 비교 — 빠지거나 순서·단계가 다르면 실패한다
    expect(headings.filter((h) => names.includes(h.text))).toEqual(expected);
    expect(within(screen.getByRole('region', { name: '최근 사용' })).getByRole('heading', { level: 3, name: '최근 대시보드' })).toBeVisible();
  });
});

describe('홈 — 활동 피드 (E2E home.spec 이전)', () => {
  /** 활동 요청의 type·severity 를 기록하고 필터가 걸리면 0건, 없으면 1건을 돌려준다(WD-875) */
  function filteredEmptyHandler(captured: Array<{ type: string | null; severity: string | null }> = []) {
    return http.get(API + '/dashboard/activity', ({ request }) => {
      const url = new URL(request.url);
      const type = url.searchParams.get('type');
      const severity = url.searchParams.get('severity');
      captured.push({ type, severity });
      return HttpResponse.json(
        type || severity ? createActivityFeedResponse([]) : createActivityFeedResponse([createActivityItem()]),
      );
    });
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('활동 피드에 항목이 있으면 목록이 렌더링된다', async () => {
    renderHome({
      over: {
        activity: {
          items: [
            { id: 1, eventType: 'PIPELINE_SUCCESS', title: '파이프라인 실행 성공', description: '소방 데이터 수집 파이프라인이 완료됐습니다.', occurredAt: '2026-04-06T10:00:00', isResolved: true },
            { id: 2, eventType: 'PIPELINE_FAIL', title: '파이프라인 실행 실패', description: '기상 데이터 변환 파이프라인이 실패했습니다.', occurredAt: '2026-04-06T09:00:00', isResolved: false },
          ],
          totalCount: 2,
          hasMore: false,
        },
      },
    });
    expect(await screen.findByText('총 2건')).toBeVisible();
    expect(screen.getByText('파이프라인 실행 성공')).toBeVisible();
    expect(screen.getByText('소방 데이터 수집 파이프라인이 완료됐습니다.')).toBeVisible();
    expect(screen.getByText('파이프라인 실행 실패')).toBeVisible();
    expect(screen.getByText('미해결')).toBeVisible();
  });

  it('활동 내역이 없으면 빈 상태 메시지와 파이프라인 목록 버튼이 보인다 (WD-1506)', async () => {
    const { queryClient } = renderHome();
    expect(await screen.findByText('활동 내역이 없습니다.')).toBeVisible();
    await expectQueriesSettled(queryClient);
    // 같은 이름의 퀵 액션 버튼이 따로 있어 둘 — 빈 상태 쪽은 퀵 액션 밖의 버튼이다
    expect(screen.getAllByRole('button', { name: '파이프라인 목록' })).toHaveLength(2);
    expect(within(screen.getByRole('region', { name: '퀵 액션' })).getAllByRole('button', { name: '파이프라인 목록' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 실행하기' })).toBeNull();
  });

  it('활동 피드 필터 변경 시 page=0부터 다시 시작한다 (이슈 #226)', async () => {
    const captured: Array<{ page: number; type: string | null }> = [];
    const { user } = renderHome({
      handlers: [
        http.get(API + '/dashboard/activity', ({ request }) => {
          const url = new URL(request.url);
          const type = url.searchParams.get('type');
          captured.push({ page: Number(url.searchParams.get('page') ?? '0'), type });
          const label = type === 'PIPELINE' ? '파이프 항목' : '기본 항목';
          const items = Array.from({ length: 3 }, (_, i) => createActivityItem({ id: i + 1, title: label + ' ' + (i + 1), entityType: 'PIPELINE', entityId: i + 1 }));
          return HttpResponse.json({ items, totalCount: 3, hasMore: false });
        }),
      ],
    });
    expect(await screen.findByText('기본 항목 1')).toBeVisible();
    await user.click(await within(await screen.findByRole('group', { name: '유형' })).findByRole('button', { name: '파이프라인' }));
    expect(await screen.findByText('파이프 항목 1')).toBeVisible();
    const pipelineReqs = captured.filter((r) => r.type === 'PIPELINE');
    expect(pipelineReqs.length).toBeGreaterThan(0);
    // 필터를 바꾼 뒤의 첫 요청이 page=0 이어야 한다(나중에 0 이 한 번 섞이는 것으로는 부족)
    expect(pipelineReqs[0].page).toBe(0);
  });

  it('활동 피드 필터 — 「유형」 그룹의 선택 상태(aria-pressed)와 「상태」 콤보박스 이름이 노출된다 (WD-339)', async () => {
    const captured: Array<{ type: string | null; severity: string | null }> = [];
    const { user } = renderHome({
      handlers: [
        http.get(API + '/dashboard/activity', ({ request }) => {
          const url = new URL(request.url);
          captured.push({ type: url.searchParams.get('type'), severity: url.searchParams.get('severity') });
          return HttpResponse.json({ items: [], totalCount: 0, hasMore: false });
        }),
      ],
    });
    const group = await screen.findByRole('group', { name: '유형' });
    const all = within(group).getByRole('button', { name: '전체' });
    const pipeline = await within(group).findByRole('button', { name: '파이프라인' });
    const dataset = within(group).getByRole('button', { name: '데이터셋' });
    expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(pipeline).toHaveAttribute('aria-pressed', 'false');
    expect(dataset).toHaveAttribute('aria-pressed', 'false');

    await user.click(pipeline);
    expect(pipeline).toHaveAttribute('aria-pressed', 'true');
    expect(all).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(captured.some((r) => r.type === 'PIPELINE')).toBe(true));
    // 이미 눌린 버튼을 다시 눌러도 선택은 그대로
    await user.click(pipeline);
    expect(pipeline).toHaveAttribute('aria-pressed', 'true');
    await user.click(dataset);
    expect(dataset).toHaveAttribute('aria-pressed', 'true');
    expect(pipeline).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(captured.some((r) => r.type === 'DATASET')).toBe(true));

    const severity = screen.getByRole('combobox', { name: '상태' });
    expect(severity).toHaveTextContent('전체');
    await chooseOption(user, severity, '실패');
    expect(severity).toHaveTextContent('실패');
    await waitFor(() => expect(captured.some((r) => r.type === 'DATASET' && r.severity === 'CRITICAL')).toBe(true));
  });

  it('활동 피드 — 0건 필터 사이를 오가면(A→B) 빈 상태 status 노드가 새로 갈아 끼워져 다시 낭독된다 (WD-875)', async () => {
    const { user } = renderHome({ handlers: [filteredEmptyHandler()] });
    await screen.findByText('데이터셋 생성 항목');
    const group = screen.getByRole('group', { name: '유형' });
    const pipeline = await within(group).findByRole('button', { name: '파이프라인' });
    const dataset = within(group).getByRole('button', { name: '데이터셋' });
    /** 낭독용 노드 — 빈 상태 문구를 품은 status 의 바로 안쪽 div */
    const node = () => screen.getByText('조건에 맞는 활동이 없습니다.').closest('[role="status"]')!.firstElementChild as HTMLElement;

    // A·B 두 0건 쿼리를 먼저 모두 캐시에 올려, 복귀 때 로딩 재마운트가 키 변경을 가리지 않게 한다
    await user.click(pipeline);
    await screen.findByText('조건에 맞는 활동이 없습니다.');
    await user.click(dataset);
    await waitFor(() => expect(node()).not.toHaveAttribute('aria-hidden', 'true'));
    node().setAttribute('data-probe', 'old');

    // 캐시된 0건 필터 A 로 복귀 — 노드 교체는 announceKey 변경만으로 일어난다
    await user.click(pipeline);
    await waitFor(() => expect(node()).not.toHaveAttribute('aria-hidden', 'true'));
    expect(node()).not.toHaveAttribute('data-probe', 'old');
  });

  it('활동 피드 — 필터로 0건이면 「조건에 맞는 활동이 없습니다」와 「필터 초기화」가 보이고, 누르면 필터가 풀린다 (WD-875)', async () => {
    const captured: Array<{ type: string | null; severity: string | null }> = [];
    const { user } = renderHome({ handlers: [filteredEmptyHandler(captured)] });
    await screen.findByText('데이터셋 생성 항목');
    const group = screen.getByRole('group', { name: '유형' });
    await user.click(await within(group).findByRole('button', { name: '파이프라인' }));
    expect(await screen.findByText('조건에 맞는 활동이 없습니다.')).toBeVisible();
    expect(screen.queryByText('활동 내역이 없습니다.')).toBeNull();
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    // 빈 상태의 「파이프라인 목록」도 없어야 한다 — 같은 이름은 퀵 액션 1개뿐
    expect(screen.getAllByRole('button', { name: '파이프라인 목록' })).toHaveLength(1);

    // 무필터 캐시(staleTime 30초)를 stale 로 만든다 — Date 만 가짜로 두어 앱 캐시 설정은 건드리지 않는다
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 31_000);
    const before = captured.length;
    await user.click(screen.getByRole('button', { name: '필터 초기화' }));
    await waitFor(() => expect(captured.length).toBeGreaterThan(before));
    expect(captured.slice(before).every((r) => r.type === null && r.severity === null)).toBe(true);
    expect(await screen.findByText('데이터셋 생성 항목')).toBeVisible();
    expect(within(group).getByRole('button', { name: '전체' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('combobox', { name: '상태' })).toHaveTextContent('전체');
  });

  it('활동 피드 — 상태 필터만으로 0건이어도 「조건에 맞는 활동이 없습니다」가 보인다 (WD-875)', async () => {
    const { user } = renderHome({ handlers: [filteredEmptyHandler()] });
    await screen.findByText('데이터셋 생성 항목');
    await chooseOption(user, screen.getByRole('combobox', { name: '상태' }), '실패');
    expect(await screen.findByText('조건에 맞는 활동이 없습니다.')).toBeVisible();
    expect(screen.getByRole('button', { name: '필터 초기화' })).toBeVisible();
    expect(screen.queryByText('활동 내역이 없습니다.')).toBeNull();
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    expect(screen.getAllByRole('button', { name: '파이프라인 목록' })).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: '필터 초기화' }));
    expect(await screen.findByText('데이터셋 생성 항목')).toBeVisible();
    expect(screen.getByRole('combobox', { name: '상태' })).toHaveTextContent('전체');
  });
});

describe('홈 — 파이프라인 조회 권한 없음 (WD-272, E2E home.spec 이전)', () => {
  /** 데이터셋 조회만 있는 USER 와 같은 권한 묶음 */
  const DATASET_ONLY = ['dataset:read', 'data:read'];

  it('파이프라인 요약·「파이프라인 목록」·최근 실행 카드가 없고 데이터셋 요약은 남는다', async () => {
    const { queryClient } = renderHome({
      permissions: DATASET_ONLY,
      over: {
        stats: {
          totalDatasets: 10,
          sourceDatasets: 6,
          derivedDatasets: 4,
          totalPipelines: 1,
          activePipelines: 1,
          recentImports: [],
          recentExecutions: [
            { id: 1, pipelineId: 1, pipelineName: '인사 급여 비밀 집계 파이프라인', status: 'COMPLETED', createdAt: '2026-10-28T10:00:00' },
          ],
        },
      },
    });
    // 같은 상태바의 데이터셋 요약·같은 퀵 액션 묶음의 「쿼리 목록」이 그려진 뒤 판정
    expect(await screen.findByRole('button', { name: /데이터셋 .* 최신/ })).toBeVisible();
    expect(await screen.findByRole('button', { name: /쿼리 목록/ })).toBeVisible();
    await expectQueriesSettled(queryClient);
    expect(screen.queryByRole('button', { name: /파이프라인 .* 실패/ })).toBeNull();
    expect(screen.queryByTestId('pipeline-sparkline')).toBeNull();
    expect(screen.queryByRole('button', { name: /파이프라인 목록/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: '최근 실행' })).toBeNull();
    expect(screen.queryByText('인사 급여 비밀 집계 파이프라인')).toBeNull();
  });

  it('활동 피드 「유형」 필터에 「파이프라인」이 없고, 빈 상태에 파이프라인 버튼 2종이 없다', async () => {
    const { queryClient } = renderHome({ permissions: DATASET_ONLY });
    expect(await screen.findByText('활동 내역이 없습니다.')).toBeVisible();
    // 같은 필터 묶음의 「데이터셋」 버튼이 그려진 뒤 판정
    expect(await screen.findByRole('button', { name: '데이터셋' })).toBeVisible();
    await expectQueriesSettled(queryClient);
    expect(screen.queryByRole('button', { name: '파이프라인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 목록' })).toBeNull();
  });

  it('파이프라인을 볼 수 없으면 데이터셋이 모두 정상이어도 「모든 시스템 정상」을 띄우지 않는다', async () => {
    const { queryClient } = renderHome({
      permissions: DATASET_ONLY,
      over: {
        // 서버는 권한 없는 사용자에게 파이프라인 건강도를 0 으로 보낸다 — 「정상」 판단 근거가 될 수 없다
        health: health(
          { total: 0, healthy: 0, failing: 0, running: 0, disabled: 0, trend: ZERO_TREND },
          { total: 10, fresh: 10, stale: 0, empty: 0, trend: [1, 2, 1, 1, 2, 1, 2] },
        ),
        attention: [],
      },
    });
    expect(await screen.findByRole('button', { name: /데이터셋 .* 최신/ })).toBeVisible();
    await expectQueriesSettled(queryClient);
    expect(screen.queryByText('모든 시스템 정상')).toBeNull();
  });

  it('조회만 있으면 「파이프라인 목록」은 보이지만 「새 파이프라인」은 없다', async () => {
    const { queryClient } = renderHome({ permissions: [...DATASET_ONLY, 'pipeline:read'] });
    expect(await screen.findByText('활동 내역이 없습니다.')).toBeVisible();
    await expectQueriesSettled(queryClient);
    // 퀵 액션 + 빈 상태 버튼 두 개
    expect(screen.getAllByRole('button', { name: '파이프라인 목록' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: '파이프라인' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 실행하기' })).toBeNull();
  });
});

/* ───────────────────────────────────────────────────────────────────────────
 * WD-1440 홈 부가 이전
 * ─────────────────────────────────────────────────────────────────────────── */

describe('홈 — 활동 피드 필터는 홈 전체를 다시 렌더하지 않는다 (WD-1392, E2E home-activity-filter-inp 이전)', () => {
  /** type 이 걸리면 「데이터셋 활동 1」, severity 가 걸리면 「실패 활동 1」, 아니면 「전체 활동 1」 한 건 */
  const filteredFeed = http.get(API + '/dashboard/activity', ({ request }) => {
    const params = new URL(request.url).searchParams;
    const title = params.get('type') ? '데이터셋 활동 1' : params.get('severity') ? '실패 활동 1' : '전체 활동 1';
    return HttpResponse.json(createActivityFeedResponse([createActivityItem({ id: 1, entityId: 1, title })]));
  });

  /** 홈을 올려 첫 피드가 보이고 모든 조회가 끝나 가라앉은 뒤의 홈 렌더 횟수 계수기를 돌려준다 */
  async function openHome() {
    const view = renderHome({ handlers: [filteredFeed] });
    await screen.findByText('전체 활동 1');
    await healthRegion();
    await expectQueriesSettled(view.queryClient);
    await sleep(50);
    return { ...view, homeRenders: () => vi.mocked(useDashboardStats).mock.calls.length };
  }

  it('프로브 대조: 첫 진입 동안에는 홈 페이지 컴포넌트가 렌더한 횟수가 잡힌다', async () => {
    // 계수기가 실제로 동작함을 보인다 — 0 이면 아래 「렌더 0」 단언이 공허하다
    const { homeRenders } = await openHome();
    expect(homeRenders()).toBeGreaterThan(0);
  });

  it('유형 칩 클릭은 홈 페이지 컴포넌트를 다시 렌더하지 않는다', async () => {
    const { user, homeRenders, queryClient } = await openHome();
    const chip = screen.getByRole('button', { name: '데이터셋' });
    const before = homeRenders();

    await user.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText('데이터셋 활동 1')).toBeVisible();
    await expectQueriesSettled(queryClient);
    expect(homeRenders() - before).toBe(0);
  });

  it('상태 선택을 바꿔도 홈 페이지 컴포넌트를 다시 렌더하지 않는다', async () => {
    const { user, homeRenders, queryClient } = await openHome();
    const before = homeRenders();

    await chooseOption(user, screen.getByRole('combobox', { name: '상태' }), '실패');
    expect(screen.getByRole('combobox', { name: '상태' })).toHaveTextContent('실패');
    expect(await screen.findByText('실패 활동 1')).toBeVisible();
    await expectQueriesSettled(queryClient);
    expect(homeRenders() - before).toBe(0);
  });
});

describe('홈 — 조회 실패를 빈 상태로 보이지 않는다 (WD-333·WD-1337, E2E home-load-error 이전)', () => {
  const FAILING_PATHS = ['/dashboard/health', '/dashboard/attention', '/dashboard/activity', '/analytics/dashboards', '/datasets', '/dashboard/stats'];
  /** 실패 핸들러 — 서버 오류 */
  const failing = (path: string) => http.get(API + path, () => errorResponse(500, '서버 오류'));
  /** 「불러오지 못했습니다」를 말하는 안내들 */
  const failureAlerts = () => screen.queryAllByRole('alert').filter((el) => el.textContent?.includes('불러오지 못했습니다'));

  it('조회가 모두 실패하면 빈 상태·0개 대신 카드마다 실패 안내를 보이고 「모든 시스템 정상」을 말하지 않는다', async () => {
    renderHome({ handlers: FAILING_PATHS.map(failing) });

    expect(await screen.findByText('시스템 상태를 불러오지 못했습니다.')).toBeVisible();
    expect(await screen.findByText('주의 필요 항목을 불러오지 못했습니다.')).toBeVisible();
    expect(await screen.findByText('대시보드를 불러오지 못했습니다.')).toBeVisible();
    expect(await screen.findByText('데이터셋을 불러오지 못했습니다.')).toBeVisible();
    expect(await screen.findByText('활동 내역을 불러오지 못했습니다.')).toBeVisible();
    // WD-1337: 대시보드 통계 실패도 「최근 임포트·실행」 카드로 알린다
    expect(await screen.findByText('최근 임포트·실행을 불러오지 못했습니다.')).toBeVisible();

    // 비어 있다는 문구·0개·정상 표시는 없다
    expect(screen.queryByText('대시보드가 없습니다.')).toBeNull();
    expect(screen.queryByText('데이터셋이 없습니다.')).toBeNull();
    expect(screen.queryByText('활동 내역이 없습니다.')).toBeNull();
    expect(screen.queryByText('모든 시스템 정상')).toBeNull();
    expect(failureAlerts()).toHaveLength(6);
  });

  it('실패한 최근 데이터셋 카드에서 「다시 시도」를 누르면 다시 불러와 목록을 보인다', async () => {
    let recovered = false;
    const { user } = renderHome({
      handlers: [
        http.get(API + '/datasets', () =>
          recovered
            ? HttpResponse.json(createPageResponse([createDataset({ id: 7, name: '복구된 데이터셋' })], { size: 5 }))
            : errorResponse(500, '서버 오류'),
        ),
      ],
    });
    const alert = await alertWith('데이터셋을 불러오지 못했습니다.');

    // 서버가 회복된 뒤 다시 시도 → 목록이 그려진다
    recovered = true;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('복구된 데이터셋')).toBeVisible();
    await waitFor(() => expect(alert).not.toBeInTheDocument());
  });

  it('대시보드 통계만 실패하면 「최근 임포트·실행」 실패 카드 하나를 보이고, 다시 시도하면 최근 실행 카드를 그린다 (WD-1337)', async () => {
    let recovered = false;
    const { user } = renderHome({
      handlers: [
        http.get(API + '/dashboard/stats', () =>
          recovered
            ? HttpResponse.json({
                totalDatasets: 10,
                sourceDatasets: 6,
                derivedDatasets: 4,
                totalPipelines: 5,
                activePipelines: 3,
                recentImports: [],
                recentExecutions: [{ id: 1, pipelineId: 1, pipelineName: '복구된 파이프라인', status: 'COMPLETED', createdAt: '2026-12-09T00:00:00Z' }],
              })
            : errorResponse(500, '서버 오류'),
        ),
      ],
    });
    // 실패 안내는 하나뿐이고 제목은 유지된다
    const alert = await alertWith('최근 임포트·실행을 불러오지 못했습니다.');
    expect(failureAlerts()).toEqual([alert]);
    expect(screen.getByRole('heading', { name: '최근 임포트·실행' })).toBeVisible();

    recovered = true;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('heading', { name: '최근 실행' })).toBeVisible();
    expect(screen.getByText('복구된 파이프라인')).toBeVisible();
    await waitFor(() => expect(failureAlerts()).toHaveLength(0));
  });

  it('다시 시도를 누르면 재조회하는 동안 버튼이 진행 중으로 잠기고 응답 뒤 풀린다 (WD-1337)', async () => {
    const gate = createGate();
    // 첫 요청은 바로 실패, 재조회(둘째)는 시험이 풀 때까지 붙잡은 뒤 실패
    const stats = captureRequests('get', '/dashboard/stats', async () => {
      if (stats.calls.length >= 2) await gate.promise;
      return errorResponse(500, '서버 오류');
    });
    const calls = stats.calls;
    const { user } = renderHome({ handlers: [stats.handler] });
    const alert = await alertWith('최근 임포트·실행을 불러오지 못했습니다.');

    try {
      await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
      const pending = await within(alert).findByRole('button', { name: '다시 시도 중…' });
      expect(pending).toHaveAttribute('aria-disabled', 'true');
      await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2)); // 재조회 요청이 실제로 나갔다
    } finally {
      gate.release();
    }

    // 응답이 끝나면(실패 유지) 버튼이 돌아오고 다시 누를 수 있다
    const idle = await within(alert).findByRole('button', { name: '다시 시도' });
    expect(idle).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('권한 조회도 실패하면 권한을 모른다고 보고 임포트만 말하지 않는 중립 안내를 보인다 (WD-1337)', async () => {
    renderHome({
      handlers: [http.get(API + '/auth/me/permissions', () => errorResponse(500, '서버 오류')), failing('/dashboard/stats')],
    });

    expect(await screen.findByText('최근 활동을 불러오지 못했습니다.')).toBeVisible();
    expect(screen.getByRole('heading', { name: '최근 활동' })).toBeVisible();
    expect(screen.queryByText('최근 임포트를 불러오지 못했습니다.')).toBeNull();
    expect(screen.queryByText('최근 임포트·실행을 불러오지 못했습니다.')).toBeNull();
  });

  it('권한을 늦게 받아도 권한 있는 사용자에게 「최근 임포트」만 말하는 실패 안내가 먼저 뜨지 않는다 (WD-1337)', async () => {
    // 통계는 바로 실패하고 권한 응답은 시험이 풀 때까지 붙잡는다 — 권한을 모르는 동안 실패 카드를 그리면 문구가 바뀌며 낭독이 틀린다
    const permissionsGate = createGate();
    const { queryClient } = renderHome({
      handlers: [
        http.get(API + '/auth/me/permissions', async () => {
          await permissionsGate.promise;
          return HttpResponse.json(PIPELINE_PERMISSIONS);
        }),
        failing('/dashboard/stats'),
      ],
    });
    try {
      // 통계가 실패 상태가 된 뒤에도(화면에 다른 흔적이 없다 — 쿼리 상태로 안다) 권한 전에는 실패 카드가 없어야 한다
      await waitFor(() => expect(queryClient.getQueryState(['dashboard', 'stats'])?.status).toBe('error'));
      await sleep(50);
      expect(screen.queryByText('최근 임포트를 불러오지 못했습니다.')).toBeNull();
    } finally {
      permissionsGate.release();
    }

    // 권한을 받은 뒤 — 실행까지 말하는 안내 하나
    expect(await screen.findByText('최근 임포트·실행을 불러오지 못했습니다.')).toBeVisible();
    expect(screen.queryByText('최근 임포트를 불러오지 못했습니다.')).toBeNull();
  });

  it('pipeline:read 가 없으면 실패 안내가 「최근 임포트」만 말한다 (WD-1337)', async () => {
    renderHome({ permissions: [], handlers: [failing('/dashboard/stats')] });

    // 실패 카드는 권한을 안 뒤에만 그려지므로, 보이면 권한 판정이 끝난 상태다
    expect(await screen.findByText('최근 임포트를 불러오지 못했습니다.')).toBeVisible();
    expect(screen.getByRole('heading', { name: '최근 임포트' })).toBeVisible();
    expect(failureAlerts()).toHaveLength(1);
    expect(screen.queryByText('최근 임포트·실행을 불러오지 못했습니다.')).toBeNull();
  });
});

describe('홈 — 권한 조회 실패 + 최근 실행·건강 상태줄 (WD-1375, E2E home-permission-unknown 이전)', () => {
  /** 건강 상태줄의 권한 실패 안내 문구 */
  const PERM_FAIL_TEXT = '권한을 불러오지 못했습니다.';
  /** 통계 응답 — 실행 목록만 시험마다 바꾼다 */
  const statsWith = (recentExecutions: object[]) => ({
    totalDatasets: 10,
    sourceDatasets: 6,
    derivedDatasets: 4,
    totalPipelines: 5,
    activePipelines: 3,
    recentImports: [{ id: 1, datasetId: 1, datasetName: '임포트 대상 데이터셋', fileName: 'a.csv', status: 'COMPLETED', createdAt: '2026-12-09T00:00:00Z' }],
    recentExecutions,
  });
  /** 권한 요청 횟수를 세고 횟수별로 응답을 정하는 핸들러 */
  function permissionsBy(respond: (count: number) => Response | Promise<Response>) {
    const state = { count: 0 };
    const handler = http.get(API + '/auth/me/permissions', async () => {
      state.count += 1;
      return respond(state.count);
    });
    return { state, handler };
  }
  const permFail = () => errorResponse(500, '서버 오류');
  const healthSection = () => screen.findByRole('region', { name: '시스템 건강 상태' });

  it('권한 조회 실패 + 통계에 실행이 있으면 최근 실행 카드가 보인다', async () => {
    renderHome({
      handlers: [
        permissionsBy(permFail).handler,
        http.get(API + '/dashboard/stats', () =>
          HttpResponse.json(statsWith([{ id: 1, pipelineId: 1, pipelineName: '권한모름 파이프라인', status: 'COMPLETED', createdAt: '2026-12-09T00:00:00Z' }])),
        ),
      ],
    });
    expect(await screen.findByRole('heading', { name: '최근 실행' })).toBeVisible();
    expect(screen.getByText('권한모름 파이프라인')).toBeVisible();
  });

  it('권한 조회 실패 + 실행 없음이면 실행 카드가 없다', async () => {
    renderHome({
      handlers: [permissionsBy(permFail).handler, http.get(API + '/dashboard/stats', () => HttpResponse.json(statsWith([])))],
    });
    expect(await screen.findByRole('heading', { name: '최근 임포트' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: '최근 실행' })).toBeNull();
  });

  it('권한 조회 실패면 건강 상태줄에 권한 안내와 다시 시도가 보인다', async () => {
    const perm = permissionsBy(permFail);
    renderHome({ handlers: [perm.handler] });

    const health = await healthSection();
    expect(await within(health).findByText(PERM_FAIL_TEXT)).toBeVisible();
    expect(within(health).getByRole('button', { name: '다시 시도' })).toBeVisible();
    expect(perm.state.count).toBeGreaterThan(0); // 권한 요청이 실제로 실패했음을 요청 횟수로도 확인한다
  });

  it('다시 시도로 권한을 받으면 안내 대신 파이프라인 요약이 보인다 (초점 이동은 E2E)', async () => {
    let retried = false;
    const perm = permissionsBy(() => (retried ? HttpResponse.json(['pipeline:read']) : permFail()));
    const { user } = renderHome({ handlers: [perm.handler] });
    const health = await healthSection();
    await within(health).findByText(PERM_FAIL_TEXT);
    const before = perm.state.count;
    retried = true;

    await user.click(within(health).getByRole('button', { name: '다시 시도' }));
    expect(await within(health).findByRole('button', { name: /파이프라인/ })).toBeVisible();
    expect(within(health).queryByText(PERM_FAIL_TEXT)).toBeNull();
    expect(perm.state.count).toBeGreaterThan(before);
  });

  it('다시 시도로 받은 권한에 pipeline:read 가 없으면 안내가 사라지고 파이프라인 요약은 없다 (초점은 E2E)', async () => {
    let retried = false;
    const perm = permissionsBy(() => (retried ? HttpResponse.json(['dataset:read']) : permFail()));
    const { user } = renderHome({ handlers: [perm.handler] });
    const health = await healthSection();
    await within(health).findByText(PERM_FAIL_TEXT);
    retried = true;

    await user.click(within(health).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(within(health).queryByText(PERM_FAIL_TEXT)).toBeNull());
    expect(await within(health).findByRole('button', { name: /데이터셋/ })).toBeVisible();
    expect(within(health).queryByRole('button', { name: /파이프라인/ })).toBeNull();
  });

  it('다시 시도가 또 실패하면 안내가 남는다', async () => {
    const gate = createGate();
    let retried = false;
    const perm = permissionsBy(async () => {
      if (retried) await gate.promise;
      return permFail();
    });
    const { user } = renderHome({ handlers: [perm.handler] });
    const health = await healthSection();
    await within(health).findByText(PERM_FAIL_TEXT);
    retried = true;

    try {
      await user.click(within(health).getByRole('button', { name: '다시 시도' }));
      // 재조회 중에도 골격이 아니라 줄이 유지된다 — 다른 지표가 계속 보이고 버튼은 「다시 시도 중…」
      expect(await within(health).findByRole('button', { name: '다시 시도 중…' })).toBeVisible();
      expect(within(health).getByRole('button', { name: /데이터셋/ })).toBeVisible();
    } finally {
      gate.release();
    }
    expect(await within(health).findByRole('button', { name: '다시 시도' })).toBeVisible();
    expect(within(health).getByText(PERM_FAIL_TEXT)).toBeVisible();
  });

  it('권한 정상·pipeline:read 없음이면 안내가 없다', async () => {
    const { queryClient } = renderHome({ handlers: [permissionsBy(() => HttpResponse.json(['dataset:read'])).handler] });
    const health = await healthSection();
    expect(await within(health).findByRole('button', { name: /데이터셋/ })).toBeVisible();
    await expectQueriesSettled(queryClient);
    expect(within(health).queryByText(PERM_FAIL_TEXT)).toBeNull();
    expect(within(health).queryByRole('button', { name: /파이프라인/ })).toBeNull();
  });

  it('건강 상태 조회도 실패하면 시스템 상태 실패 안내만 보인다', async () => {
    const { queryClient } = renderHome({
      handlers: [permissionsBy(permFail).handler, http.get(API + '/dashboard/health', () => errorResponse(500, '서버 오류'))],
    });
    const health = await healthSection();
    expect(await within(health).findByText('시스템 상태를 불러오지 못했습니다.')).toBeVisible();
    await expectQueriesSettled(queryClient);
    expect(within(health).queryByText(PERM_FAIL_TEXT)).toBeNull();
  });
});

describe('홈 — 최근 사용 카드의 말줄임 이름은 전체 이름을 title 로 가진다 (WD-1338, E2E home-recent-name-title 이전)', () => {
  /** 한 줄에 담기지 않는 긴 이름 */
  const LONG = '긴이름데이터셋_abcdefghijklmnopqrstuvwxyz0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ_길이검증용_트런케이션_끝자락';

  // 실제로 잘리는지(scrollWidth > clientWidth)는 E2E(@layout)가 잰다 — 여기서는 title 이 전체 값으로 붙는지만 본다
  it('최근 대시보드·데이터셋·임포트(데이터셋명·파일명)·실행 행의 이름에 title 이 전체 값으로 붙는다', async () => {
    renderHome({
      over: {
        dashboards: createPageResponse([createDashboardListItem({ id: 1, name: LONG + '_대시보드' })], { size: 5 }),
        datasets: createPageResponse([createDataset({ id: 1, name: LONG })], { size: 5 }),
        stats: {
          totalDatasets: 10,
          sourceDatasets: 6,
          derivedDatasets: 4,
          totalPipelines: 5,
          activePipelines: 3,
          recentImports: [
            { id: 1, datasetId: 1, datasetName: LONG + '_임포트', fileName: LONG + '.csv', status: 'COMPLETED', createdAt: '2026-05-15T10:00:00' },
          ],
          recentExecutions: [{ id: 1, pipelineId: 1, pipelineName: LONG + '_실행', status: 'COMPLETED', createdAt: '2026-05-15T10:00:00' }],
        },
      },
    });
    for (const value of [LONG + '_대시보드', LONG, LONG + '_임포트', LONG + '.csv', LONG + '_실행']) {
      expect(await screen.findByText(value)).toHaveAttribute('title', value);
    }
  });
});

describe('홈 — 「전체 보기」·「만들기」 링크 초점 링 (WD-1588)', () => {
  const RING = ['outline-none', 'focus-visible:ring-[3px]', 'focus-visible:ring-ring', 'rounded-md'];

  it('「전체 보기」 링크에 3px 초점 링 클래스가 있다', async () => {
    renderHome({
      over: {
        dashboards: createPageResponse([createDashboardListItem({ id: 1, name: '대시보드A' })], { size: 5 }),
        datasets: createPageResponse([createDataset({ id: 1, name: '데이터셋A' })], { size: 5 }),
      },
    });
    const links = await screen.findAllByRole('link', { name: '전체 보기' });
    expect(links.length).toBeGreaterThan(0);
    for (const l of links) expect(l).toHaveClass(...RING);
  });

  it('빈 목록의 「만들기」 링크에도 3px 초점 링 클래스가 있다', async () => {
    renderHome({
      over: {
        dashboards: createPageResponse([], { size: 5 }),
        datasets: createPageResponse([], { size: 5 }),
      },
    });
    const links = await screen.findAllByRole('link', { name: '만들기' });
    for (const l of links) expect(l).toHaveClass(...RING);
  });
});

describe('홈 — 주의 항목을 기다리는 동안 (WD-2054)', () => {
  // 시험이 중간에 실패해도 다음 시험이 온라인·실제 타이머에서 시작하게 되돌린다
  afterEach(() => {
    onlineManager.setOnline(true);
    vi.useRealTimers();
  });

  /** 주의 항목 한 건 — 늦게 오면 아래 영역을 밀어내던 「주의 필요」 카드 */
  const ATTENTION = [
    { entityType: 'DATASET', entityId: 1, title: '갱신이 멈춘 데이터셋', description: '30일째 갱신 없음', severity: 'WARNING' },
  ];
  /** 주의 항목 응답을 released 가 풀릴 때까지 붙잡는 핸들러 */
  const heldAttention = (released: Promise<unknown>, items: object[] = ATTENTION) =>
    http.get(API + '/dashboard/attention', async () => {
      await released;
      return HttpResponse.json(items);
    });
  const lower = () => screen.getByTestId('home-lower');
  const skeleton = () => screen.queryByTestId('home-lower-skeleton');

  it('주의 항목 응답 전에는 아래 영역 대신 골격을 보이고, 그동안에도 활동 피드 조회는 나간다', async () => {
    const gate = createGate();
    const activity = captureRequests('get', '/dashboard/activity', () => ({ items: [], totalCount: 0, hasMore: false }));
    renderHome({
      handlers: [
        heldAttention(gate.promise),
        activity.handler,
      ],
    });
    try {
      expect(screen.getByTestId('home-lower-skeleton')).toHaveAttribute('aria-hidden', 'true');
      expect(lower()).toHaveAttribute('hidden');
      expect(screen.queryByRole('button', { name: '쿼리 목록' })).toBeNull();
      // 감춘 동안에도 자식은 마운트돼 조회가 나란히 나간다
      await waitFor(() => expect(activity.calls.length).toBeGreaterThanOrEqual(1));
    } finally {
      gate.release();
    }
    expect(await screen.findByRole('heading', { name: '주의 필요' })).toBeVisible();
    expect(screen.getByRole('button', { name: '쿼리 목록' })).toBeVisible();
    expect(skeleton()).toBeNull();
  });

  it('주의 항목 응답이 3초를 넘기면 기다리지 않고 아래 영역을 보이고, 늦게 온 항목도 그린다', async () => {
    const gate = createGate();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    renderHome({
      handlers: [
        heldAttention(gate.promise),
      ],
    });
    try {
      act(() => vi.advanceTimersByTime(2_999));
      expect(lower()).toHaveAttribute('hidden');
      act(() => vi.advanceTimersByTime(1));
      expect(lower()).not.toHaveAttribute('hidden');
      expect(skeleton()).toBeNull();
    } finally {
      vi.useRealTimers();
      gate.release();
    }
    expect(await screen.findByRole('heading', { name: '주의 필요' })).toBeVisible();
  });

  it('주의 항목이 0건이면 카드 없이 아래 영역을 보인다', async () => {
    const { queryClient } = renderHome();
    await waitFor(() => expect(lower()).not.toHaveAttribute('hidden'));
    await expectQueriesSettled(queryClient);
    expect(skeleton()).toBeNull();
    expect(screen.queryByRole('heading', { name: '주의 필요' })).toBeNull();
  });

  it('주의 항목 조회가 실패하면 아래 영역을 보이고, 다시 시도하는 동안에도 실패 카드와 아래 영역이 남는다', async () => {
    const gate = createGate();
    // 첫 요청은 바로 실패, 재조회(둘째)는 시험이 풀 때까지 붙잡은 뒤 성공
    const attention = captureRequests('get', '/dashboard/attention', async () => {
      if (attention.calls.length < 2) return errorResponse(500, '서버 오류');
      await gate.promise;
      return [];
    });
    const { user } = renderHome({ handlers: [attention.handler] });
    const alert = await alertWith('주의 필요 항목을 불러오지 못했습니다.');
    expect(lower()).not.toHaveAttribute('hidden');
    expect(skeleton()).toBeNull();

    try {
      await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
      expect(await within(alert).findByRole('button', { name: '다시 시도 중…' })).toBeVisible();
      expect(lower()).not.toHaveAttribute('hidden');
      expect(skeleton()).toBeNull();
    } finally {
      gate.release();
    }
    await waitFor(() => expect(alert).not.toBeInTheDocument());
    expect(lower()).not.toHaveAttribute('hidden');
  });

  it('오프라인으로 조회가 멈추면 아래 영역을 보이고, 다시 연결돼 조회하는 동안 골격으로 돌아가지 않는다', async () => {
    onlineManager.setOnline(false);
    const gate = createGate();
    const attention = captureRequests('get', '/dashboard/attention', async () => {
      await gate.promise;
      return ATTENTION;
    });
    renderHome({ handlers: [attention.handler] });
    expect(lower()).not.toHaveAttribute('hidden');
    expect(skeleton()).toBeNull();

    try {
      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(attention.calls.length).toBeGreaterThanOrEqual(1));
      expect(lower()).not.toHaveAttribute('hidden');
      expect(skeleton()).toBeNull();
    } finally {
      gate.release();
    }
    expect(await screen.findByRole('heading', { name: '주의 필요' })).toBeVisible();
  });

  it('뒤로 가기로 스크롤을 되살리는 중이면 응답 전에도 아래 영역을 감추지 않는다', async () => {
    onTestFinished(resetScrollPositionsForTest);
    const gate = createGate();
    /** 앱 셸처럼 본문 스크롤을 관리하고, 홈과 다른 화면을 오간다 */
    function Shell() {
      const ref = useRef<HTMLDivElement>(null);
      const navigate = useNavigate();
      useScrollRestoration(ref);
      return (
        <div data-testid="scroller" ref={ref}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="*" element={<button onClick={() => void navigate(-1)}>뒤로</button>} />
          </Routes>
        </div>
      );
    }
    const { user } = renderCommon(<Shell />, {
      path: '/',
      permissions: PIPELINE_PERMISSIONS,
      handlers: [heldAttention(gate.promise), ...homeHandlers()],
    });
    const leaveAndBack = async () => {
      await user.click(await within(await healthRegion()).findByRole('button', { name: /^대시보드 \d/ }));
      await user.click(await screen.findByRole('button', { name: '뒤로' }));
    };
    try {
      expect(lower()).toHaveAttribute('hidden');
      // 스크롤하지 않고 다녀오면 되살릴 위치가 없어 처음처럼 골격을 둔다
      await leaveAndBack();
      expect(lower()).toHaveAttribute('hidden');

      const scroller = screen.getByTestId('scroller');
      scroller.scrollTop = 300;
      fireEvent.scroll(scroller);
      await leaveAndBack();
      expect(lower()).not.toHaveAttribute('hidden');
      expect(skeleton()).toBeNull();
      expect(scroller.scrollTop).toBe(300);
    } finally {
      gate.release();
    }
    expect(await screen.findByRole('heading', { name: '주의 필요' })).toBeVisible();
  });

  it('저절로 나가는 재조회에는 실패 카드의 「다시 시도」 버튼이 바뀌지 않는다', async () => {
    const gate = createGate();
    const attention = captureRequests('get', '/dashboard/attention', async () => {
      if (attention.calls.length >= 2) await gate.promise;
      return errorResponse(500, '서버 오류');
    });
    const { queryClient } = renderHome({ handlers: [attention.handler] });
    const alert = await alertWith('주의 필요 항목을 불러오지 못했습니다.');
    try {
      // 60초 폴링처럼 사용자가 누르지 않은 재조회
      act(() => void queryClient.refetchQueries({ queryKey: ['dashboard', 'attention'] }));
      await waitFor(() => expect(attention.calls.length).toBe(2));
      expect(queryClient.isFetching({ queryKey: ['dashboard', 'attention'] })).toBe(1);
      expect(within(alert).getByRole('button', { name: '다시 시도' })).not.toHaveAttribute('aria-disabled', 'true');
      expect(within(alert).queryByText('다시 시도 중…')).toBeNull();
    } finally {
      gate.release();
    }
  });

  it.each([
    { label: '항목이 있으면 「주의 필요」 카드', items: ATTENTION, role: 'group', name: '주의 필요' },
    { label: '0건이면 퀵 액션', items: [], role: 'region', name: '퀵 액션' },
  ])('「다시 시도」가 성공하면 초점을 옮긴다 — $label', async ({ items, role, name }) => {
    const attention = captureRequests('get', '/dashboard/attention', () =>
      attention.calls.length < 2 ? errorResponse(500, '서버 오류') : items,
    );
    const { user } = renderHome({ handlers: [attention.handler] });
    const alert = await alertWith('주의 필요 항목을 불러오지 못했습니다.');
    const retry = within(alert).getByRole('button', { name: '다시 시도' });
    retry.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(alert).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole(role, { name })).toHaveFocus());
  });

  it('「다시 시도」가 또 실패한 뒤 저절로 나간 재조회가 성공하면 초점을 가져가지 않는다', async () => {
    const attention = captureRequests('get', '/dashboard/attention', () =>
      attention.calls.length < 3 ? errorResponse(500, '서버 오류') : ATTENTION,
    );
    const { user, queryClient } = renderHome({ handlers: [attention.handler] });
    const alert = within(await alertWith('주의 필요 항목을 불러오지 못했습니다.'));
    await user.click(alert.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(attention.calls.length).toBe(2));
    await alert.findByRole('button', { name: '다시 시도' });
    // 빈 곳을 눌러 초점을 버튼에서 뗀다
    await user.click(document.body);
    act(() => void queryClient.refetchQueries({ queryKey: ['dashboard', 'attention'] }));
    expect(await screen.findByRole('group', { name: '주의 필요' })).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });

  it('「다시 시도」 중 사용자가 초점을 옮겼으면 성공해도 가로채지 않는다', async () => {
    const gate = createGate();
    const attention = captureRequests('get', '/dashboard/attention', async () => {
      if (attention.calls.length < 2) return errorResponse(500, '서버 오류');
      await gate.promise;
      return ATTENTION;
    });
    const { user } = renderHome({ handlers: [attention.handler] });
    const alert = await alertWith('주의 필요 항목을 불러오지 못했습니다.');
    const quick = screen.getByRole('button', { name: '쿼리 목록' });
    try {
      await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
      quick.focus();
    } finally {
      gate.release();
    }
    expect(await screen.findByRole('group', { name: '주의 필요' })).toBeVisible();
    expect(quick).toHaveFocus();
  });

  it('주의 항목을 받기 전에는 「모든 시스템 정상」을 보이지 않고, 받아서 0건이면 보인다', async () => {
    const gate = createGate();
    renderHome({
      over: { health: health(PIPELINE_ALL_OK, { total: 10, fresh: 10, stale: 0, empty: 0, trend: ZERO_TREND }) },
      handlers: [heldAttention(gate.promise, [])],
    });
    try {
      // 파이프라인 요약까지 그려진 뒤에 본다 — 건강 상태를 받기 전이라 없는 것과 가른다
      expect(await within(await healthRegion()).findByRole('button', { name: /^파이프라인/ })).toBeVisible();
      expect(screen.queryByText('모든 시스템 정상')).toBeNull();
    } finally {
      gate.release();
    }
    expect(await screen.findByText('모든 시스템 정상')).toBeVisible();
  });
});
