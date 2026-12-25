/**
 * ActivityFeedCard 빈 상태 버튼 분기 시험 (WD-1506)
 *
 * 활동이 없을 때 버튼은 「파이프라인이 있는가」로 갈린다 — 0개면 「새 파이프라인」(쓰기 권한 필요),
 * 있으면 「파이프라인 목록」, 조회 권한이 없으면 버튼 없음. 옛 「파이프라인 실행하기」는 어디에도 없어야 한다.
 *
 * WD-1440: e2e/pages/home-activity-feed-drift.spec.ts(WD-1312·WD-1391)와 home-activity-filter-inp.spec.ts(WD-1392)에서
 * 브라우저가 필요 없는 검증을 아래 두 describe 로 옮겼다. 무한 스크롤의 IntersectionObserver 는 가짜로 대신하고(시야 안 여부를 시험이 정한다),
 * 렌더 횟수는 행이 렌더 때마다 부르는 timeAgo 호출 수로 센다. 휠·스크롤 위치·오프라인·렌더 직후 한 틱의 화면은 E2E 에 남았다.
 */
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANNOUNCE_DELAY_MS } from '@/components/ui/table-empty';
import { renderScreen } from '@/test/renderScreen';

import { createActivityFeedResponse, createActivityItem } from '../../../e2e/factories/dashboard.factory';
import { timeAgo } from '../../lib/formatters';
import type { ActivityFeedResponse, ActivityItem } from '../../types/dashboard';
import { API, chooseOption, createGate, errorResponse, expectNoRequest, expectQueriesSettled, sleep } from '../commonTest.test-helpers';
import { ActivityFeedCard } from './ActivityFeedCard';

// 행(ActivityRow)이 렌더될 때마다 부르는 timeAgo 를 세어 「행이 다시 렌더됐는가」를 잰다(동작은 그대로 통과시킨다)
vi.mock('../../lib/formatters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/formatters')>();
  return { ...actual, timeAgo: vi.fn(actual.timeAgo) };
});

type Props = Parameters<typeof ActivityFeedCard>[0];

/** 활동 0건 응답 */
const emptyActivity = http.get('/api/v1/dashboard/activity', () => HttpResponse.json({ items: [], totalCount: 0, hasMore: false }));

/** 활동 0건 핸들러(emptyActivity)를 얹어 렌더하고 빈 상태 문구가 뜰 때까지 기다린다 */
async function renderEmpty(props: Props) {
  const view = renderScreen(<ActivityFeedCard {...props} />, { handlers: [emptyActivity] });
  await screen.findByText('활동 내역이 없습니다.');
  return view;
}

describe('ActivityFeedCard 빈 상태 버튼 (WD-1506)', () => {
  it('파이프라인 0개 + 조회·쓰기 권한이면 「새 파이프라인」이 /pipelines/new 로 이동한다', async () => {
    const { user, location } = await renderEmpty({ canReadPipeline: true, canWritePipeline: true, pipelineTotal: 0 });
    await user.click(screen.getByRole('button', { name: '새 파이프라인' }));
    await waitFor(() => expect(location()).toBe('/pipelines/new'));
    // 카드는 라우트 밖에 그대로 있어 이동해도 다시 그려지지 않는다 — 기다릴 새 화면이 없다(waitFor 로 감쌀 이유도 없어 동기로 본다).
    // 빈 상태 카드가 그대로임을 먼저 확인하고 부재를 본다 (WD-1659·WD-1663)
    expect(screen.getByText('활동 내역이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '파이프라인 실행하기' })).toBeNull();
  });

  it('파이프라인 0개 + 조회만이면 버튼이 없다', async () => {
    await renderEmpty({ canReadPipeline: true, canWritePipeline: false, pipelineTotal: 0 });
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 목록' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 실행하기' })).toBeNull();
  });

  it('파이프라인이 있으면 「파이프라인 목록」이 /pipelines 로 이동한다', async () => {
    const { user, location } = await renderEmpty({ canReadPipeline: true, canWritePipeline: true, pipelineTotal: 3 });
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '파이프라인 목록' }));
    await waitFor(() => expect(location()).toBe('/pipelines'));
  });

  it('개수를 아직 모르면(undefined) 「파이프라인 목록」을 보인다', async () => {
    await renderEmpty({ canReadPipeline: true, canWritePipeline: true, pipelineTotal: undefined });
    expect(screen.getByRole('button', { name: '파이프라인 목록' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
  });

  it('조회 권한이 없으면 버튼이 없다', async () => {
    await renderEmpty({ canReadPipeline: false, canWritePipeline: true, pipelineTotal: 0 });
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 목록' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 실행하기' })).toBeNull();
  });

  it('필터 때문에 비면 「필터 초기화」가 보이고 파이프라인 버튼은 없다', async () => {
    const { user } = renderScreen(
      <ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={0} />,
      { handlers: [emptyActivity] },
    );
    await screen.findByText('활동 내역이 없습니다.');
    await user.click(screen.getByRole('button', { name: '파이프라인' }));
    await screen.findByRole('button', { name: '필터 초기화' });
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 목록' })).toBeNull();
  });
});

/**
 * 활동 행 제목 줄 수 제한 시험 (WD-1534)
 *
 * 긴 제목이 3줄 이상으로 늘어나 행 높이가 들쭉날쭉해지던 문제 — 제목은 2줄로 자르고(line-clamp-2)
 * 잘린 전체 제목은 title(hover)로 보인다. 설명은 기존대로 한 줄 truncate + title 을 유지한다.
 */
describe('ActivityFeedCard 행 제목 (WD-1534)', () => {
  const longTitle = '데이터셋 「' + '아주긴이름'.repeat(20) + '」 가져오기 완료';
  const shortTitle = '파이프라인 실행 성공';

  /** 긴 제목·짧은 제목 두 항목을 돌려주는 활동 응답 */
  const twoItems = http.get('/api/v1/dashboard/activity', () =>
    HttpResponse.json({
      items: [
        { id: 1, eventType: 'DATASET_CREATED', title: longTitle, description: '설명', occurredAt: '2026-04-06T10:00:00', isResolved: true },
        { id: 2, eventType: 'DATASET_CREATED', title: shortTitle, description: '짧은 설명', occurredAt: '2026-04-06T09:00:00', isResolved: true },
      ],
      totalCount: 2,
      hasMore: false,
      listVersion: 'v1',
    }),
  );

  it('긴 제목은 2줄로 제한(line-clamp-2)되고 전체 제목이 title 로 붙는다', async () => {
    renderScreen(<ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={1} />, { handlers: [twoItems] });
    const title = await screen.findByText(longTitle);
    expect(title).toHaveAttribute('title', longTitle);
    expect(title).toHaveClass('line-clamp-2');
    // 공백 없는 긴 단어도 칸 밖으로 넘치지 않게 break-words 는 유지
    expect(title).toHaveClass('break-words');
  });

  it('짧은 제목에도 title 이 붙는다', async () => {
    renderScreen(<ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={1} />, { handlers: [twoItems] });
    const title = await screen.findByText(shortTitle);
    expect(title).toHaveAttribute('title', shortTitle);
  });

  it('설명은 한 줄 말줄임(truncate)과 title 을 그대로 유지한다', async () => {
    renderScreen(<ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={1} />, { handlers: [twoItems] });
    const description = await screen.findByText('설명');
    expect(description).toHaveClass('truncate');
    expect(description).toHaveAttribute('title', '설명');
  });
});

/**
 * 활동 행 링크 시험 (WD-1958)
 *
 * 행을 누르면 그 활동의 대상 화면으로 간다. PIPELINE 활동은 id 가 실행 id, entityId 가 파이프라인 id 라
 * 두 값을 다르게 둬 뒤바뀜을 잡는다.
 */
describe('ActivityFeedCard 행 링크 (WD-1958)', () => {
  it('행을 누르면 대상 화면으로 간다 (WD-1958)', async () => {
    const items = [
      createActivityItem({ id: 70, eventType: 'PIPELINE_COMPLETED', entityType: 'PIPELINE', entityId: 7, title: '실행 활동' }),
      createActivityItem({ id: 90, entityType: 'DATASET', entityId: 9, title: '데이터셋 활동' }),
    ];
    const { user, location } = renderScreen(<ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={1} />, {
      handlers: [http.get('/api/v1/dashboard/activity', () => HttpResponse.json(createActivityFeedResponse(items)))],
    });
    const execLink = await screen.findByRole('link', { name: /실행 활동/ });
    const datasetLink = screen.getByRole('link', { name: /데이터셋 활동/ });
    expect(execLink).toHaveAttribute('href', '/pipelines/7/executions/70');
    expect(datasetLink).toHaveAttribute('href', '/data/datasets/9');
    // 스크롤 상자가 바깥 링을 자르므로 안쪽 초점 링
    expect(execLink).toHaveClass('focus-visible:ring-inset');

    // 마우스 클릭
    await user.click(execLink);
    expect(location()).toBe('/pipelines/7/executions/70');
    // 키보드 Enter
    datasetLink.focus();
    await user.keyboard('{Enter}');
    expect(location()).toBe('/data/datasets/9');
  });

  it('초점을 가진 행이 배경 재조회로 사라지면 초점이 같은 자리의 이웃 행으로 간다 (WD-1958)', async () => {
    // 첫 응답은 활동 1·2, 다시 조회하면 새 활동(0)이 앞에 끼어 활동 2 가 받은 범위 밖으로 밀린다
    const api = activityApi((q) =>
      createActivityFeedResponse(q.pageCall === 0 ? items(1, 2) : items(0, 1), { totalCount: 2, hasMore: false }),
    );
    const { queryClient } = renderFeed(api);
    const last = await screen.findByRole('link', { name: /활동 2/ });
    act(() => last.focus());
    await act(() => queryClient.invalidateQueries({ queryKey: ['dashboard', 'activity'] }));

    expect(await screen.findByRole('link', { name: /활동 0/ })).toBeInTheDocument();
    expect(last).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /활동 1/ })).toHaveFocus();
  });

  it('초점을 가진 행이 사라지며 목록이 비면 초점이 유형 「전체」 버튼으로 간다 (WD-1958)', async () => {
    const api = activityApi((q) => createActivityFeedResponse(q.pageCall === 0 ? items(1, 1) : [], { hasMore: false }));
    const { queryClient } = renderFeed(api);
    const row = await screen.findByRole('link', { name: /활동 1/ });
    act(() => row.focus());
    await act(() => queryClient.invalidateQueries({ queryKey: ['dashboard', 'activity'] }));

    expect(await screen.findByText('활동 내역이 없습니다.')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: '유형' })).getByRole('button', { name: '전체' })).toHaveFocus();
  });
});

/* ───────────────────────────────────────────────────────────────────────────
 * WD-1440 이전: 활동 피드 드리프트·필터 (E2E home-activity-feed-drift·home-activity-filter-inp)
 * ─────────────────────────────────────────────────────────────────────────── */

/** 활동 피드 요청 한 건 — pageCall 은 같은 page 의 몇 번째 요청인지(0 부터) */
interface ActivityQuery {
  type: string | null;
  severity: string | null;
  page: number;
  pageCall: number;
}

/**
 * 활동 피드 API 핸들러 — respond 가 null 을 주면 500. gateFor 가 약속을 주면 풀릴 때까지 응답을 붙잡는다(고정 지연 대신 시험이 푼다).
 * requests 는 나간 요청, answered 는 응답까지 끝낸 요청이다.
 */
function activityApi(respond: (q: ActivityQuery) => ActivityFeedResponse | null, gateFor?: (q: ActivityQuery) => Promise<void> | undefined) {
  const requests: ActivityQuery[] = [];
  const answered: ActivityQuery[] = [];
  const handler = http.get(API + '/dashboard/activity', async ({ request }) => {
    const params = new URL(request.url).searchParams;
    const page = Number(params.get('page') ?? 0);
    const q: ActivityQuery = {
      type: params.get('type'),
      severity: params.get('severity'),
      page,
      pageCall: requests.filter((r) => r.page === page).length,
    };
    requests.push(q);
    await gateFor?.(q);
    const body = respond(q);
    answered.push(q);
    return body ? HttpResponse.json(body) : errorResponse(500, '서버 오류');
  });
  return { handler, requests, answered };
}
type ActivityApi = ReturnType<typeof activityApi>;

/** 피드 카드를 올린다(파이프라인 조회·쓰기 권한 있음 — E2E 홈과 같다) */
function renderFeed(api: ActivityApi) {
  return renderScreen(<ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={5} />, { handlers: [api.handler] });
}

/** page 번호의 요청 수 */
const pageCalls = (api: ActivityApi, page: number) => api.requests.filter((r) => r.page === page).length;

/* 가짜 IntersectionObserver — 무한 스크롤 sentinel 이 시야에 있는지를 시험이 정한다(실제 스크롤·교차 계산은 E2E @platform). */
const sentinelObservers = new Set<FakeSentinelObserver>();
let sentinelVisible = false;

class FakeSentinelObserver {
  private target: Element | null = null;
  private readonly callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }
  observe(el: Element) {
    this.target = el;
    sentinelObservers.add(this);
    // 이미 시야에 있으면(바닥에 머문 사용자) 관찰을 시작한 뒤 교차를 알린다 — 실제 IntersectionObserver 도 처음에 한 번, 렌더 뒤 다른 작업(타이머)에서 알린다.
    // 같은 커밋의 다른 effect(다시 불러오기 시작)가 반영돼 관찰이 풀릴 틈을 주려고 한 박자 늦추고, 그 사이 풀렸으면(disconnect) 알리지 않는다.
    if (sentinelVisible) setTimeout(() => this.fire(), 10);
  }
  unobserve() {}
  disconnect() {
    sentinelObservers.delete(this);
  }
  takeRecords() {
    return [];
  }
  fire() {
    if (!sentinelObservers.has(this) || !this.target) return;
    act(() => {
      this.callback([{ isIntersecting: true, target: this.target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    });
  }
}

/** sentinel 이 시야에 들어왔다/나갔다 — 들어오면 지금 관찰 중인 것에 즉시 알린다 */
function setSentinelVisible(visible: boolean) {
  sentinelVisible = visible;
  if (visible) for (const io of [...sentinelObservers]) io.fire();
}

/** 제목이 「활동 N」인 항목 from~to */
function items(from: number, to: number): ActivityItem[] {
  return Array.from({ length: to - from + 1 }, (_, i) =>
    createActivityItem({ id: from + i, entityId: from + i, title: '활동 ' + (from + i) }),
  );
}

/** page=0 응답 — 첫 호출은 옛 목록, 이후(다시 불러오기)는 「새 활동」이 맨 앞에 끼어 총 건수가 1 늘어난다 */
function page0WithNewActivity(callIndex: number, oldTotal: number) {
  return callIndex === 0
    ? createActivityFeedResponse(items(1, 20), { totalCount: oldTotal, hasMore: true })
    : createActivityFeedResponse([createActivityItem({ id: 0, entityId: 0, title: '새 활동' }), ...items(1, 19)], {
        totalCount: oldTotal + 1,
        hasMore: true,
      });
}

/** 가짜 관찰자를 심고 시험 뒤 걷는다 */
function useFakeSentinel() {
  beforeEach(() => {
    sentinelObservers.clear();
    sentinelVisible = false;
    vi.stubGlobal('IntersectionObserver', FakeSentinelObserver);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
}

describe('ActivityFeedCard — 페이지 사이 목록이 바뀌는 드리프트 (WD-1312·WD-1391, E2E home-activity-feed-drift 이전)', () => {
  useFakeSentinel();

  it('페이지 사이 새 활동이 끼면 경계 항목이 한 번만 보이고 다시 불러와 총 건수가 맞는다 (WD-1312)', async () => {
    const errorSpy = vi.spyOn(console, 'error');
    const api = activityApi((q) =>
      q.page === 0
        ? page0WithNewActivity(q.pageCall, 25)
        : // 첫 호출은 새 활동 때문에 한 칸 밀려 경계(활동 20)가 다시 온다
          createActivityFeedResponse(items(20, 24), { totalCount: 26, hasMore: false }),
    );
    renderFeed(api);
    await screen.findByText('활동 1');
    setSentinelVisible(true);

    expect(await screen.findByText('새 활동')).toBeVisible();
    expect(await screen.findByText('총 26건')).toBeVisible();
    expect(screen.getAllByText('활동 20')).toHaveLength(1);
    expect(pageCalls(api, 0)).toBeLessThanOrEqual(2);
    expect(errorSpy.mock.calls.filter((c) => String(c[0]).includes('same key'))).toHaveLength(0);
  });

  it('다음 페이지가 더 남은 채 드리프트가 나도 바닥의 무한 스크롤이 다시 불러오기를 취소하지 않는다 (WD-1312)', async () => {
    // page=1 이 드리프트이면서 hasMore=true — 사용자가 바닥에 있어 다음 페이지 감지가 곧바로 다시 걸리는 상황.
    // 다시 불러오기(page 0·1 재요청)가 끝나기 전에 page=2 를 부르면 refetch 가 취소돼 새 활동이 끝내 보이지 않았다.
    const gate = createGate();
    const api = activityApi(
      (q) => {
        if (q.page === 0) return page0WithNewActivity(q.pageCall, 45);
        if (q.page === 1) return createActivityFeedResponse(items(20, 39), { totalCount: 46, hasMore: true });
        return createActivityFeedResponse(items(40, 45), { totalCount: 46, hasMore: false });
      },
      (q) => (q.page === 0 && q.pageCall === 1 ? gate.promise : undefined),
    );
    renderFeed(api);
    await screen.findByText('활동 1');
    setSentinelVisible(true); // 바닥에 머문 채
    try {
      await screen.findByText('활동 39');
      await waitFor(() => expect(pageCalls(api, 0)).toBe(2)); // 다시 불러오기가 시작돼 응답 대기 중
      await expectNoRequest(() => api.requests.filter((r) => r.page === 2), 300);
    } finally {
      gate.release();
    }
    expect(await screen.findByText('새 활동')).toBeVisible();
    expect(await screen.findByText('총 46건')).toBeVisible();
    expect(screen.getAllByText('활동 20')).toHaveLength(1);
    expect(pageCalls(api, 0)).toBe(2);
  });

  it('총 건수가 같아도 경계 항목이 겹치면 다시 불러와 빠진 항목까지 한 번씩 보인다 (WD-1312)', async () => {
    // 옛 목록 1~25 → 새 목록 0~21·23~25(활동 0 추가, 활동 22 삭제 — 총 25건 그대로)
    const newPage1 = [...items(20, 21), ...items(23, 25)];
    const api = activityApi((q) => {
      if (q.page === 0) {
        return q.pageCall === 0
          ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true })
          : createActivityFeedResponse(items(0, 19), { totalCount: 25, hasMore: true });
      }
      return createActivityFeedResponse(newPage1, { totalCount: 25, hasMore: false });
    });
    renderFeed(api);
    await screen.findByText('활동 1');
    setSentinelVisible(true);

    // 겹침(활동 20)을 드리프트로 보고 다시 불러와, 빠졌던 활동 0 이 나타난다
    expect(await screen.findByText('활동 0')).toBeVisible();
    expect(screen.getByText('활동 25')).toBeVisible();
    expect(screen.getAllByText('활동 20')).toHaveLength(1);
    expect(screen.queryByText('활동 22')).toBeNull();
    expect(screen.getByText('총 25건')).toBeVisible();
    expect(pageCalls(api, 0)).toBeGreaterThanOrEqual(2);
  });

  it('페이지 사이에 파이프라인 실행 상태가 바뀌어도 같은 실행은 한 줄만 보이고 다시 불러온다 (WD-1312)', async () => {
    // 파이프라인 항목은 실행 상태에 따라 eventType 이 바뀐다(RUNNING → COMPLETED) — 같은 실행의 겹침으로 보아야 한다
    const run = (eventType: string, title: string) =>
      createActivityItem({ id: 500, entityType: 'PIPELINE', entityId: 9, eventType, title });
    const api = activityApi((q) => {
      if (q.page === 0) {
        // 첫 호출: 실행 500 이 맨 끝에 「실행 중」. 다시 불러오면 새 활동(활동 0)이 앞에 끼고 실행 500 은 「완료」로 다음 페이지에 있다.
        return q.pageCall === 0
          ? createActivityFeedResponse([...items(1, 19), run('PIPELINE_RUNNING', '파이프라인 실행 중')], { totalCount: 25, hasMore: true })
          : createActivityFeedResponse(items(0, 19), { totalCount: 25, hasMore: true });
      }
      return createActivityFeedResponse([run('PIPELINE_COMPLETED', '파이프라인 실행 완료'), ...items(21, 24)], {
        totalCount: 25,
        hasMore: false,
      });
    });
    renderFeed(api);
    await screen.findByText('활동 1');
    setSentinelVisible(true);

    expect(await screen.findByText('활동 0')).toBeVisible();
    expect(screen.getAllByText('파이프라인 실행 완료')).toHaveLength(1);
    expect(screen.queryByText('파이프라인 실행 중')).toBeNull();
    expect(pageCalls(api, 0)).toBeGreaterThanOrEqual(2);
  });

  it('드리프트 다시 불러오기가 실패해도 다음 페이지를 더 불러오면 다시 시도해 총 건수가 맞는다 (WD-1312)', async () => {
    // page=0: 첫 호출 총 40, 그 뒤는 failPage0 동안 500, 회복 뒤에는 총 41. page=1·2: 늘 총 41 — page=1 을 받으면 드리프트가 생긴다
    // (시험 QueryClient 는 재시도가 꺼져 있어 실패한 다시 불러오기는 1회로 끝난다 — 재시도 정책은 이 시험의 대상이 아니다)
    let failPage0 = true;
    const api = activityApi((q) => {
      if (q.page === 0) {
        if (q.pageCall === 0) return createActivityFeedResponse(items(1, 20), { totalCount: 40, hasMore: true });
        return failPage0 ? null : createActivityFeedResponse(items(1, 20), { totalCount: 41, hasMore: true });
      }
      if (q.page === 1) {
        setSentinelVisible(false); // 20행이 붙어 sentinel 이 시야 밖으로 밀린다
        return createActivityFeedResponse(items(21, 40), { totalCount: 41, hasMore: true });
      }
      return createActivityFeedResponse(items(41, 41), { totalCount: 41, hasMore: false });
    });
    const { queryClient } = renderFeed(api);
    await screen.findByText('활동 1');
    setSentinelVisible(true);
    expect(await screen.findByText('활동 40')).toBeVisible();
    // 드리프트 다시 불러오기가 실패한다 — 그 뒤 같은 페이지 수에서는 더 시도하지 않는다
    await waitFor(() => expect(pageCalls(api, 0)).toBeGreaterThanOrEqual(2));
    await expectQueriesSettled(queryClient);
    const failedCount = pageCalls(api, 0);
    await expectNoRequest(() => api.requests.filter((r) => r.page === 0), 300, { from: failedCount });

    // 서버가 회복된 뒤 사용자가 다음 페이지를 더 불러오면 다시 시도해 총 건수가 맞춰진다
    failPage0 = false;
    setSentinelVisible(true);
    expect(await screen.findByText('활동 41')).toBeVisible();
    await waitFor(() => expect(pageCalls(api, 0)).toBeGreaterThan(failedCount));
    expect(await screen.findByText('총 41건')).toBeVisible();
  });

  it('드리프트가 계속되거나 다시 불러오기가 실패해도 무한 반복하지 않는다 (WD-1312)', async () => {
    // page=1 은 항상 totalCount 가 달라 드리프트가 풀리지 않고, 두 번째 이후 page=0 호출은 500 이다
    const api = activityApi((q) => {
      if (q.page === 0 && q.pageCall > 0) return null;
      return q.page === 0
        ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true })
        : createActivityFeedResponse(items(20, 24), { totalCount: 26, hasMore: false });
    });
    const { queryClient } = renderFeed(api);
    await screen.findByText('활동 1');
    // 실제 앱(lib/query-client.ts 기본값)처럼 실패한 조회를 1회 재시도하게 켠다 — 재시도로 isFetching 이 다시 오르내려야 무한 반복 결함이 드러난다(시험용 짧은 간격)
    queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: 1, retryDelay: 20 } });
    setSentinelVisible(true);
    expect(await screen.findByText('활동 24')).toBeVisible();
    await waitFor(() => expect(pageCalls(api, 0)).toBeGreaterThanOrEqual(2));
    await expectQueriesSettled(queryClient);
    // 최초 1회 + 드리프트 다시 불러오기 1회 + 실패한 다시 불러오기의 재시도 1회 = 3회까지 — 그 뒤로는 늘어나지 않아야 한다
    const count = pageCalls(api, 0);
    expect(count).toBeLessThanOrEqual(3);
    await expectNoRequest(() => api.requests.filter((r) => r.page === 0), 300, { from: count });
  });

  it('총 건수가 같아도 목록 버전이 다르면 다시 불러와 새 활동이 보이고 지운 활동이 사라진다 (WD-1391)', async () => {
    // 활동 하나가 생기고 다른 하나가 지워져 총 건수는 25 로 그대로지만 목록은 바뀐 상황
    const api = activityApi((q) => {
      if (q.page === 0) {
        return q.pageCall === 0
          ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true, listVersion: 'a' })
          : createActivityFeedResponse([createActivityItem({ id: 0, entityId: 0, title: '새 활동' }), ...items(1, 4), ...items(6, 20)], {
              totalCount: 25,
              hasMore: true,
              listVersion: 'c',
            });
      }
      return createActivityFeedResponse(items(21, 25), { totalCount: 25, hasMore: false, listVersion: q.pageCall === 0 ? 'b' : 'c' });
    });
    renderFeed(api);
    await screen.findByText('활동 1');
    setSentinelVisible(true);

    expect(await screen.findByText('새 활동')).toBeVisible();
    expect(screen.queryByText('활동 5')).toBeNull();
    expect(screen.getByText('활동 25')).toBeVisible();
    expect(pageCalls(api, 0)).toBe(2);
  });

  it('모든 쪽 목록 버전이 같으면 다시 불러오지 않는다 (WD-1391)', async () => {
    const api = activityApi((q) =>
      q.page === 0
        ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true, listVersion: 'a' })
        : createActivityFeedResponse(items(21, 25), { totalCount: 25, hasMore: false, listVersion: 'a' }),
    );
    renderFeed(api);
    await screen.findByText('활동 1');
    setSentinelVisible(true);

    expect(await screen.findByText('활동 25')).toBeVisible();
    expect(pageCalls(api, 1)).toBeGreaterThanOrEqual(1);
    await expectNoRequest(() => api.requests.filter((r) => r.page === 0).slice(1), 300);
  });

  it('listVersion 없는 응답(옛 서버)은 총 건수로만 판정한다 (WD-1391)', async () => {
    // 팩토리 기본 listVersion 을 undefined 로 덮어써 JSON 에서 빠지게 한다
    const api = activityApi((q) =>
      q.page === 0
        ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true, listVersion: undefined })
        : createActivityFeedResponse(items(21, 25), { totalCount: 25, hasMore: false, listVersion: undefined }),
    );
    renderFeed(api);
    await screen.findByText('활동 1');
    setSentinelVisible(true);

    expect(await screen.findByText('활동 25')).toBeVisible();
    await expectNoRequest(() => api.requests.filter((r) => r.page === 0).slice(1), 300);
  });

  it('목록 버전이 계속 어긋나도 다시 불러오기는 한 번만 한다 (WD-1391)', async () => {
    // 실행 중→완료처럼 지속되는 변화 — page 0 은 항상 'a', page 1 은 항상 'b'. 오류 응답이 없어 재시도도 없다.
    const api = activityApi((q) =>
      q.page === 0
        ? createActivityFeedResponse(items(1, 20), { totalCount: 25, hasMore: true, listVersion: 'a' })
        : createActivityFeedResponse(items(21, 25), { totalCount: 25, hasMore: false, listVersion: 'b' }),
    );
    renderFeed(api);
    await screen.findByText('활동 1');
    setSentinelVisible(true);

    await waitFor(() => expect(pageCalls(api, 1)).toBe(2));
    expect(await screen.findByText('활동 25')).toBeVisible();
    expect(pageCalls(api, 0)).toBe(2);
    await expectNoRequest(() => api.requests, 300, { from: 4 });
  });
});

/* ── 필터 전환·렌더 횟수 (WD-1392) ── */

/** 두 조건에 공통으로 들어가는 항목(같은 키 DATASET-7) — 필터를 바꿔도 행 DOM 이 살아남는지 본다 */
const commonItem = () => createActivityItem({ id: 7, entityId: 7, entityType: 'DATASET', title: '공통 활동' });

/** 제목이 「접두 N」이고 id 가 base+N 인 항목 count 개 */
function itemsOf(prefix: string, base: number, count: number): ActivityItem[] {
  return Array.from({ length: count }, (_, i) =>
    createActivityItem({ id: base + i + 1, entityId: base + i + 1, title: prefix + ' ' + (i + 1) }),
  );
}

/** 기본 응답: 전체=공통+전체 활동 1, 데이터셋=공통+데이터셋 활동 1, 실패(CRITICAL)=실패 활동 1 */
function defaultRespond(q: ActivityQuery): ActivityFeedResponse {
  if (q.type === 'DATASET') return createActivityFeedResponse([commonItem(), ...itemsOf('데이터셋 활동', 200, 1)]);
  if (q.severity === 'CRITICAL') return createActivityFeedResponse(itemsOf('실패 활동', 300, 1));
  return createActivityFeedResponse([commonItem(), ...itemsOf('전체 활동', 100, 1)]);
}

/** 페이지별로 다른 발생 시각 — 어느 쪽 행이 다시 렌더됐는지 timeAgo 인자로 가린다 */
const pageTime = (page: number) => '2026-05-15T1' + page + ':00:00';

/** 전체=3페이지(20건씩, 마지막에서 끝), 데이터셋=1페이지 응답. 제목은 「접두 순번」 */
function multiPageRespond(q: ActivityQuery): ActivityFeedResponse {
  const isDataset = q.type === 'DATASET';
  const prefix = isDataset ? '데이터셋 활동' : '전체 활동';
  const base = (isDataset ? 5000 : 1000) + q.page * 20;
  const list = Array.from({ length: 20 }, (_, i) =>
    createActivityItem({
      id: base + i + 1,
      entityId: base + i + 1,
      title: prefix + ' ' + (q.page * 20 + i + 1),
      occurredAt: pageTime(q.page),
    }),
  );
  return createActivityFeedResponse(list, { hasMore: isDataset ? false : q.page < 2, totalCount: isDataset ? 20 : 60 });
}

/** timeAgo 를 지금까지 부른 횟수(발생 시각을 주면 그 시각의 행만) */
function rowRenders(occurredAt?: string): number {
  const calls = vi.mocked(timeAgo).mock.calls;
  return occurredAt === undefined ? calls.length : calls.filter((c) => c[0] === occurredAt).length;
}

/** 카드 안에 새로 붙는 Skeleton(.animate-pulse) 수를 세는 관찰자 — 클릭 전에 건다 */
function watchSkeletons(root: HTMLElement) {
  let adds = 0;
  const count = (records: MutationRecord[]) => {
    for (const r of records) {
      r.addedNodes.forEach((n) => {
        if (n instanceof Element && (n.matches('.animate-pulse') || n.querySelector('.animate-pulse'))) adds += 1;
      });
    }
  };
  const observer = new MutationObserver(count);
  observer.observe(root, { childList: true, subtree: true });
  return {
    adds: () => {
      count(observer.takeRecords());
      return adds;
    },
    stop: () => observer.disconnect(),
  };
}

/** 「전체」에서 3페이지(60행)를 끝까지 불러온다 — sentinel 이 시야에 있는 채로 두면 다음 쪽이 이어 붙는다 */
async function loadThreePages(api: ActivityApi) {
  await screen.findByText('전체 활동 1');
  setSentinelVisible(true);
  await waitFor(() => expect(api.requests.filter((r) => r.type === null && r.page === 2)).toHaveLength(1));
  expect(await screen.findByText('전체 활동 60')).toBeInTheDocument();
  expect(await screen.findByText('더 이상 항목이 없습니다.')).toBeVisible();
  setSentinelVisible(false);
}

describe('ActivityFeedCard — 필터 전환 중 이전 행 유지·렌더 횟수 (WD-1392, E2E home-activity-filter-inp 이전)', () => {
  useFakeSentinel();

  const typeButton = (name: string) => screen.getByRole('button', { name });
  const allButton = () => within(screen.getByRole('group', { name: '유형' })).getByRole('button', { name: '전체' });

  it('칩 클릭 뒤 새 조건을 불러오는 동안 Skeleton 없이 이전 행이 흐리게 남는다', async () => {
    const gate = createGate();
    const api = activityApi(defaultRespond, (q) => (q.type === 'DATASET' ? gate.promise : undefined));
    const { user, container } = renderFeed(api);
    await screen.findByText('전체 활동 1');
    const feedScroll = screen.getByTestId('activity-feed-scroll');
    const watch = watchSkeletons(container);
    try {
      await user.click(typeButton('데이터셋'));
      await waitFor(() => expect(feedScroll).toHaveAttribute('aria-busy', 'true'));
      expect(screen.getByText('전체 활동 1')).toBeVisible(); // 이전 행 유지
      expect(screen.queryByText(/^총 \d+건$/)).toBeNull(); // 이전 조건의 총 건수는 숨긴다
    } finally {
      gate.release();
    }
    expect(await screen.findByText('데이터셋 활동 1')).toBeVisible();
    await waitFor(() => expect(feedScroll).not.toHaveAttribute('aria-busy', 'true'));
    expect(watch.adds()).toBe(0);
    watch.stop();
  });

  it('두 조건에 공통인 행은 필터를 바꿔도 DOM 노드가 다시 만들어지지 않는다', async () => {
    const gate = createGate();
    const api = activityApi(defaultRespond, (q) => (q.type === 'DATASET' ? gate.promise : undefined));
    const { user } = renderFeed(api);
    const common = await screen.findByText('공통 활동');
    try {
      await user.click(typeButton('데이터셋'));
      await waitFor(() => expect(screen.getByTestId('activity-feed-scroll')).toHaveAttribute('aria-busy', 'true'));
    } finally {
      gate.release();
    }
    expect(await screen.findByText('데이터셋 활동 1')).toBeVisible();
    // 같은 노드가 그대로 살아 있다 — 갈아 끼워졌다면 다른 요소다
    expect(screen.getByText('공통 활동')).toBe(common);
  });

  it('느린 데이터셋 응답 도중 전체로 돌아가면 전체 행이 바로 보이고 늦게 온 데이터셋 응답이 덮지 않는다', async () => {
    const gate = createGate();
    const api = activityApi(defaultRespond, (q) => (q.type === 'DATASET' ? gate.promise : undefined));
    const { user, container, queryClient } = renderFeed(api);
    await screen.findByText('전체 활동 1');
    const watch = watchSkeletons(container);
    try {
      await user.click(typeButton('데이터셋'));
      await user.click(allButton());
      expect(await screen.findByText('전체 활동 1')).toBeVisible();
      expect(allButton()).toHaveAttribute('aria-pressed', 'true');
      expect(watch.adds()).toBe(0);
    } finally {
      gate.release();
    }
    // 늦게 온 데이터셋 응답이 도착해 화면에 반영될 기회가 지난 뒤에도
    await waitFor(() => expect(api.answered.some((q) => q.type === 'DATASET')).toBe(true));
    await expectQueriesSettled(queryClient);
    expect(screen.queryByText('데이터셋 활동 1')).toBeNull();
    expect(allButton()).toHaveAttribute('aria-pressed', 'true');
    watch.stop();
  });

  it('전체→데이터셋→전체 빠른 연타 뒤 마지막 조건의 행과 눌림만 남는다', async () => {
    const gate = createGate();
    const api = activityApi(defaultRespond, (q) => (q.type === 'DATASET' ? gate.promise : undefined));
    const { user, queryClient } = renderFeed(api);
    await screen.findByText('전체 활동 1');
    try {
      await user.click(allButton());
      await user.click(typeButton('데이터셋'));
      await user.click(allButton());
      expect(allButton()).toHaveAttribute('aria-pressed', 'true');
      expect(typeButton('데이터셋')).toHaveAttribute('aria-pressed', 'false');
      expect(await screen.findByText('전체 활동 1')).toBeVisible();
      await waitFor(() => expect(screen.getByTestId('activity-feed-scroll')).not.toHaveAttribute('aria-busy', 'true'));
    } finally {
      gate.release();
    }
    await waitFor(() => expect(api.answered.some((q) => q.type === 'DATASET')).toBe(true));
    await expectQueriesSettled(queryClient);
    expect(screen.queryByText('데이터셋 활동 1')).toBeNull();
  });

  it('이전 조건이 0건이면 새 조건 응답 전에 빈 상태 대신 로딩을 보인다', async () => {
    const gate = createGate();
    const api = activityApi(
      (q) => {
        if (q.type === 'DATASET' && q.severity === 'CRITICAL') return createActivityFeedResponse(itemsOf('데이터셋 실패 활동', 400, 1));
        if (q.type === 'DATASET') return createActivityFeedResponse([]);
        return defaultRespond(q);
      },
      (q) => (q.type === 'DATASET' && q.severity === 'CRITICAL' ? gate.promise : undefined),
    );
    const { user, container } = renderFeed(api);
    await screen.findByText('전체 활동 1');
    await user.click(typeButton('데이터셋'));
    expect(await screen.findByText('조건에 맞는 활동이 없습니다.')).toBeVisible();

    try {
      await chooseOption(user, screen.getByRole('combobox', { name: '상태' }), '실패');
      expect(screen.getByRole('combobox', { name: '상태' })).toHaveTextContent('실패');
      expect(screen.queryByText('조건에 맞는 활동이 없습니다.')).toBeNull();
      expect(container.querySelector('.animate-pulse')).not.toBeNull();
    } finally {
      gate.release();
    }
    expect(await screen.findByText('데이터셋 실패 활동 1')).toBeVisible();
  });

  it('새 조건 첫 조회가 실패하면 이전 조건 행 대신 실패 안내와 다시 시도가 보인다', async () => {
    let datasetFails = true;
    const api = activityApi((q) => (q.type === 'DATASET' && datasetFails ? null : defaultRespond(q)));
    const { user } = renderFeed(api);
    await screen.findByText('전체 활동 1');

    await user.click(typeButton('데이터셋'));
    expect(await screen.findByText('활동 내역을 불러오지 못했습니다.')).toBeVisible();
    expect(screen.queryByText('전체 활동 1')).toBeNull();
    expect(typeButton('데이터셋')).toHaveAttribute('aria-pressed', 'true');

    datasetFails = false;
    await user.click(screen.getAllByRole('button', { name: '다시 시도' })[0]);
    expect(await screen.findByText('데이터셋 활동 1')).toBeVisible();
  });

  it('끝까지 불러온 뒤 필터를 바꾸면 새 조건 page=0 전에 page=1 을 부르지 않고, 맨 위에서 시작한 뒤 내려야 page=1 을 부른다', async () => {
    // 맨 위로 되돌아가는 scrollTop 자체는 E2E(@layout)가 잰다 — 여기서는 되돌림을 「sentinel 이 시야 밖」으로 흉내 낸다
    const gate = createGate();
    const api = activityApi(
      (q) => {
        const isDataset = q.type === 'DATASET';
        const prefix = isDataset ? '데이터셋 활동' : '전체 활동';
        const base = (isDataset ? 2000 : 1000) + q.page * 20;
        const list = Array.from({ length: 20 }, (_, i) =>
          createActivityItem({ id: base + i + 1, entityId: base + i + 1, title: prefix + ' ' + (q.page * 20 + i + 1) }),
        );
        return createActivityFeedResponse(list, { hasMore: q.page === 0, totalCount: 40 });
      },
      (q) => (q.type === 'DATASET' && q.page === 0 ? gate.promise : undefined),
    );
    const { user } = renderFeed(api);
    await screen.findByText('전체 활동 1');
    setSentinelVisible(true);
    await waitFor(() => expect(api.requests.filter((r) => r.type === null && r.page === 1)).toHaveLength(1));
    expect(await screen.findByText('전체 활동 40')).toBeInTheDocument();

    const datasetPage = (page: number) => api.requests.filter((r) => r.type === 'DATASET' && r.page === page);
    try {
      await user.click(typeButton('데이터셋'));
      setSentinelVisible(false); // 필터 변경은 목록을 맨 위로 되돌린다
      // 새 조건 page=0 요청이 나간 뒤(응답은 붙잡힌 중)에 확인한다
      await waitFor(() => expect(datasetPage(0)).toHaveLength(1));
      expect(datasetPage(1)).toHaveLength(0);
      expect(screen.queryByTestId('activity-feed-sentinel')).toBeNull();
      expect(screen.queryByText('더 이상 항목이 없습니다.')).toBeNull();
    } finally {
      gate.release();
    }
    expect(await screen.findByText('데이터셋 활동 1')).toBeVisible();
    await waitFor(() => expect(screen.getByTestId('activity-feed-scroll')).not.toHaveAttribute('aria-busy', 'true'));
    await expectNoRequest(() => datasetPage(1), 300);

    setSentinelVisible(true);
    await waitFor(() => expect(datasetPage(1)).toHaveLength(1));
  });

  it('상태 선택지는 피드에 있는 전체·실패·정보만 둔다', async () => {
    // 서버 피드는 CRITICAL·INFO 만 내므로 고르면 늘 0건인 「경고」가 선택지에 남지 않아야 한다 (WD-1938)
    const api = activityApi(defaultRespond);
    const { user } = renderFeed(api);
    await screen.findByText('전체 활동 1');
    await user.click(screen.getByRole('combobox', { name: '상태' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['전체', '실패', '정보']);
  });

  it('상태 필터 변경도 이전 행을 유지하고 page=0 부터 새 severity 로 요청한다', async () => {
    const gate = createGate();
    const api = activityApi(defaultRespond, (q) => (q.severity === 'CRITICAL' ? gate.promise : undefined));
    const { user } = renderFeed(api);
    await screen.findByText('전체 활동 1');
    const feedScroll = screen.getByTestId('activity-feed-scroll');
    try {
      await chooseOption(user, screen.getByRole('combobox', { name: '상태' }), '실패');
      await waitFor(() => expect(feedScroll).toHaveAttribute('aria-busy', 'true'));
      expect(screen.getByText('전체 활동 1')).toBeVisible();
      await waitFor(() => expect(api.requests.some((r) => r.severity === 'CRITICAL' && r.page === 0)).toBe(true));
    } finally {
      gate.release();
    }
    expect(await screen.findByText('실패 활동 1')).toBeVisible();
    await waitFor(() => expect(feedScroll).not.toHaveAttribute('aria-busy', 'true'));
  });

  it('3페이지(60행)를 불러온 뒤 필터 칩을 눌러도 기존 행은 다시 렌더되지 않는다', async () => {
    const gate = createGate();
    const api = activityApi(multiPageRespond, (q) => (q.type === 'DATASET' ? gate.promise : undefined));
    const { user, queryClient } = renderFeed(api);
    await loadThreePages(api);
    await expectQueriesSettled(queryClient);
    const feedScroll = screen.getByTestId('activity-feed-scroll');
    const chip = typeButton('데이터셋');

    const before = rowRenders();
    expect(before).toBeGreaterThanOrEqual(60); // 계수기가 실제로 행 렌더를 센다
    try {
      await user.click(chip);
      // 새 조건 응답(붙잡힌 중) 전, 클릭 commit 과 placeholder 전환 commit 까지만 본다
      expect(chip).toHaveAttribute('aria-pressed', 'true');
      await waitFor(() => expect(feedScroll).toHaveAttribute('aria-busy', 'true'));
      await sleep(50);
      expect(screen.getByText('전체 활동 60')).toBeInTheDocument(); // 이전 행은 아직 그대로
      expect(rowRenders() - before).toBe(0);
    } finally {
      gate.release();
    }
  });

  it('다음 쪽을 붙일 때 이미 그려진 행은 다시 렌더되지 않는다', async () => {
    const api = activityApi(multiPageRespond);
    const { queryClient } = renderFeed(api);
    await screen.findByText('전체 활동 1');
    await expectQueriesSettled(queryClient);

    const firstPageBefore = rowRenders(pageTime(0));
    expect(firstPageBefore).toBeGreaterThanOrEqual(20);
    setSentinelVisible(true);
    expect(await screen.findByText('전체 활동 40')).toBeInTheDocument();
    setSentinelVisible(false);
    await expectQueriesSettled(queryClient);

    expect(rowRenders(pageTime(1))).toBeGreaterThanOrEqual(20); // 새로 붙은 쪽은 그려졌다
    expect(rowRenders(pageTime(0)) - firstPageBefore).toBe(0); // 기존 20행은 건너뛴다
  });

  it('같은 응답을 다시 조회하면 행의 「방금 전」이 지난 시간만큼 갱신된다', async () => {
    // 행을 item 하나만 props 로 받는 memo 로 떼면, 같은 응답 재조회(structural sharing 으로 item 참조 유지)에서 행이 건너뛰어져 「방금 전」이 굳는다.
    // (E2E 는 오프라인→온라인 복귀로 재조회를 일으켰다 — 여기서는 재조회 자체를 직접 일으킨다)
    const t0 = Date.UTC(2026, 5, 1, 3, 0, 0);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(t0);
    const api = activityApi(() =>
      createActivityFeedResponse([createActivityItem({ id: 1, entityId: 1, title: '시간 행', occurredAt: '2026-06-01T03:00:00' })]),
    );
    const { queryClient } = renderFeed(api);
    expect(await screen.findByText('방금 전')).toBeVisible();

    vi.setSystemTime(t0 + 10 * 60_000);
    const before = api.requests.length;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['dashboard', 'activity'] });
    });
    expect(api.requests.length).toBeGreaterThan(before);
    expect(await screen.findByText('10분 전')).toBeVisible();
  });

  it('다음 쪽 조회가 실패하면 기존 행을 남긴 채 안내와 「다시 시도」가 보이고, 누르면 이어 받는다', async () => {
    let failPage1 = true;
    const api = activityApi((q) => (q.page === 1 && failPage1 ? null : multiPageRespond(q)));
    const { user } = renderFeed(api);
    await screen.findByText('전체 활동 1');
    setSentinelVisible(true);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('다음 목록을 불러오지 못했습니다');
    expect(screen.getByText('전체 활동 20')).toBeInTheDocument(); // 받은 행은 남는다
    expect(screen.queryByText('활동 내역을 불러오지 못했습니다.')).toBeNull(); // 목록 오류 화면으로 바뀌지 않는다

    // 자동 재시도가 없다 — sentinel 이 시야에 있어도 안내가 뜬 뒤 page=1 요청 수가 늘지 않는다
    const settled = pageCalls(api, 1);
    await expectNoRequest(() => api.requests.filter((r) => r.page === 1), 300, { from: settled });

    failPage1 = false;
    setSentinelVisible(false);
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('전체 활동 40')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('다음 쪽 실패 뒤 다른 조회가 도는 동안에는 page=1 을 부르지 않는다 — 회귀 가드', async () => {
    // 잠금 자체의 증명은 아니다(재조회가 시작되면 실패 표시가 꺼져 「다시 시도」가 사라진다) — 「재조회 중 page=1 호출 없음」만 고정한다.
    // (E2E 는 오프라인→온라인 복귀로 재조회를 일으켰다 — 여기서는 재조회 자체를 직접 일으킨다)
    const gate = createGate();
    const api = activityApi(
      (q) => (q.page === 1 ? null : multiPageRespond(q)),
      (q) => (q.page === 0 && q.pageCall >= 1 ? gate.promise : undefined),
    );
    const { queryClient } = renderFeed(api);
    await screen.findByText('전체 활동 1');
    setSentinelVisible(true); // 바닥에 머문 채
    await screen.findByRole('button', { name: '다시 시도' });

    const page0Before = pageCalls(api, 0);
    const page1Before = pageCalls(api, 1);
    let refetching: Promise<unknown> = Promise.resolve();
    try {
      refetching = queryClient.refetchQueries({ queryKey: ['dashboard', 'activity'] });
      await waitFor(() => expect(pageCalls(api, 0)).toBeGreaterThan(page0Before));
      // 재조회가 도는 동안 page=1 요청이 나가지 않는다
      await expectNoRequest(() => api.requests.filter((r) => r.page === 1), 300, { from: page1Before });
    } finally {
      gate.release();
    }
    await act(async () => {
      await refetching;
    });
  });
});

/**
 * 「더 보기」 실패 안내 — 403 권한 안내·재낭독·초점 (WD-1878).
 * 문구·버튼·초점 규칙은 공용 LoadMoreFailure 가 정하고, 여기서는 이 카드의 배선(오류·재낭독 키·sentinel 중지)을 본다.
 */
describe('ActivityFeedCard 다음 쪽 실패 안내 (WD-1878)', () => {
  useFakeSentinel();

  const MORE_FAILED = '다음 목록을 불러오지 못했습니다. 다시 시도하세요.';
  const MORE_FORBIDDEN = '활동 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';

  /** page=0 은 20건, page=1 은 status() 가 정한 상태 코드로 실패하는 카드를 올리고, sentinel 을 보여 page=1 을 부른다 */
  async function renderFailingFeed(status: () => number) {
    const requests: number[] = [];
    let hasMore = true;
    let empty = false;
    const handler = http.get(API + '/dashboard/activity', ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get('page') ?? 0);
      requests.push(page);
      if (empty) return HttpResponse.json(createActivityFeedResponse([], { hasMore: false }));
      return page === 0
        ? HttpResponse.json(createActivityFeedResponse(items(1, 20), { totalCount: hasMore ? 40 : 20, hasMore }))
        : errorResponse(status(), '조회 실패');
    });
    const view = renderScreen(<ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={5} />, { handlers: [handler] });
    await screen.findByText('활동 1');
    setSentinelVisible(true);
    const moreCalls = () => requests.filter((page) => page === 1);
    /** 더 받을 쪽이 없어진 것으로 만든다 */
    const endFeed = () => { hasMore = false; };
    /** 활동이 모두 없어진 것으로 만든다 */
    const clearFeed = () => { empty = true; };
    return { view, moreCalls, endFeed, clearFeed };
  }

  /** page=1 이 처음에는 500, 다시 시도에는 release 뒤 성공하는 카드 — 「다시 시도」가 보이는 상태로 돌려준다 */
  async function renderRetryableFeed() {
    const gate = createGate();
    let calls = 0;
    const handler = http.get(API + '/dashboard/activity', async ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get('page') ?? 0);
      if (page === 0) return HttpResponse.json(createActivityFeedResponse(items(1, 20), { totalCount: 40, hasMore: true }));
      calls += 1;
      if (calls === 1) return errorResponse(500, '조회 실패');
      await gate.promise;
      return HttpResponse.json(createActivityFeedResponse(items(21, 40), { totalCount: 40, hasMore: false }));
    });
    const view = renderScreen(<ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={5} />, { handlers: [handler] });
    await screen.findByText('활동 1');
    setSentinelVisible(true);
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    return { view, retry, release: gate.release };
  }

  it('「다시 시도」를 키보드로 눌러 성공하면 초점이 목록 상자로 가고, 벗어나면 tabindex 를 거둔다', async () => {
    const { view, retry, release } = await renderRetryableFeed();
    retry.focus();
    await view.user.keyboard('{Enter}');
    release();

    const box = screen.getByTestId('activity-feed-scroll');
    await waitFor(() => expect(box).toHaveFocus());
    expect(screen.getByText('활동 40')).toBeInTheDocument();
    // 평소의 Tab 순서는 바꾸지 않는다
    act(() => box.blur());
    expect(box).not.toHaveAttribute('tabindex');
  });

  it('받는 동안 다른 곳으로 옮긴 초점은 성공해도 빼앗지 않는다', async () => {
    const { view, retry, release } = await renderRetryableFeed();
    retry.focus();
    await view.user.keyboard('{Enter}');
    const other = screen.getByRole('button', { name: '데이터셋' });
    act(() => other.focus());
    release();

    expect(await screen.findByText('활동 40')).toBeInTheDocument();
    expect(other).toHaveFocus();
  });

  /** 배경 재조회(폴링·알림 무효화와 같다)를 일으키고 끝까지 기다린다 */
  const refetchInBackground = (queryClient: ReturnType<typeof renderScreen>['queryClient']) =>
    act(() => queryClient.invalidateQueries({ queryKey: ['dashboard', 'activity'] }));
  const failureBox = () => document.querySelector<HTMLElement>('[data-load-failure]');

  it.each([
    [500, () => screen.getByRole('button', { name: '다시 시도' })],
    [403, () => failureBox()!],
  ])('%i 안내와 그 초점은 배경 재조회에도 그대로이고, 다음 쪽을 저절로 부르지 않는다', async (status, target) => {
    const { view, moreCalls } = await renderFailingFeed(() => status);
    await waitFor(() => expect(failureBox()).not.toBeNull());
    const focused = target();
    act(() => focused.focus());

    await refetchInBackground(view.queryClient);

    expect(focused).toHaveFocus();
    // 재조회는 받아 둔 첫 쪽만 다시 받는다 — sentinel 이 시야에 있어도 page=1 은 늘지 않는다
    await expectNoRequest(moreCalls, 300, { from: 1 });
    expect(focused).toHaveFocus();
  });

  it.each([500, 403])('%i 안내에 초점이 있는데 배경 재조회로 더 받을 쪽이 없어지면 초점이 목록 상자로 간다', async (status) => {
    const { view, endFeed } = await renderFailingFeed(() => status);
    await waitFor(() => expect(failureBox()).not.toBeNull());
    act(() => (failureBox()!.querySelector('button') ?? failureBox()!).focus());
    endFeed();

    await refetchInBackground(view.queryClient);

    await waitFor(() => expect(failureBox()).toBeNull());
    expect(screen.getByTestId('activity-feed-scroll')).toHaveFocus();
  });

  it('안내에 초점이 있는데 배경 재조회로 목록이 비면 초점이 유형 「전체」 버튼으로 간다 (WD-1958)', async () => {
    const { view, clearFeed } = await renderFailingFeed(() => 500);
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    act(() => retry.focus());
    clearFeed();

    await refetchInBackground(view.queryClient);

    expect(await screen.findByText('활동 내역이 없습니다.')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: '유형' })).getByRole('button', { name: '전체' })).toHaveFocus();
  });

  it('배경 재조회 뒤 「다시 시도」가 성공하면 안내가 사라지고 초점이 목록 상자로 간다', async () => {
    const { view, retry, release } = await renderRetryableFeed();
    act(() => retry.focus());
    await refetchInBackground(view.queryClient);
    expect(retry).toHaveFocus();

    await view.user.keyboard('{Enter}');
    release();

    await waitFor(() => expect(screen.getByTestId('activity-feed-scroll')).toHaveFocus());
    expect(failureBox()).toBeNull();
  });

  it('필터를 바꿨다 돌아오면 안내가 사라진다', async () => {
    const { view } = await renderFailingFeed(() => 500);
    await waitFor(() => expect(failureBox()).not.toBeNull());
    await refetchInBackground(view.queryClient);
    setSentinelVisible(false);

    await view.user.click(screen.getByRole('button', { name: '데이터셋' }));
    await waitFor(() => expect(failureBox()).toBeNull());
    await view.user.click(screen.getByRole('button', { name: '전체' }));

    expect(await screen.findByTestId('activity-feed-sentinel')).toBeInTheDocument();
    expect(failureBox()).toBeNull();
  });

  it('창을 벗어나 생긴 blur 에는 목록 상자의 tabindex 를 남기고, 초점이 떠나면 거둔다', async () => {
    const { view, retry, release } = await renderRetryableFeed();
    act(() => retry.focus());
    await view.user.keyboard('{Enter}');
    release();
    const box = screen.getByTestId('activity-feed-scroll');
    await waitFor(() => expect(box).toHaveFocus());

    // 창을 벗어날 때의 blur 는 activeElement 가 그대로다
    fireEvent.focusOut(box);
    expect(box).toHaveAttribute('tabindex', '-1');

    act(() => box.blur());
    expect(box).not.toHaveAttribute('tabindex');
  });

  it('403 이면 받은 행을 남긴 채 권한 안내만 보이고, sentinel 이 보여도 다시 부르지 않으며 초점을 옮기지 않는다', async () => {
    const { moreCalls } = await renderFailingFeed(() => 403);

    expect(await screen.findByText(MORE_FORBIDDEN)).toBeInTheDocument();
    expect(screen.getByText('활동 20')).toBeInTheDocument();
    expect(screen.queryByText(MORE_FAILED)).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    const settled = moreCalls().length;
    expect(settled).toBe(1);
    await expectNoRequest(moreCalls, 300, { from: settled });
    expect(document.body).toHaveFocus();
  });

  it('「다시 시도」도 500 이면 안내를 새 노드로 다시 낭독하고, 403 이면 버튼이 사라지며 초점이 안내 상자로 간다', async () => {
    let status = 500;
    const { view } = await renderFailingFeed(() => status);
    await waitFor(() => expect(screen.getByText(MORE_FAILED)).not.toHaveAttribute('aria-hidden'));
    const first = screen.getByText(MORE_FAILED);
    const retry = screen.getByRole('button', { name: '다시 시도' });
    retry.focus();

    await view.user.keyboard('{Enter}');

    await waitFor(() => expect(screen.getByText(MORE_FAILED)).not.toBe(first));
    expect(retry).toHaveFocus();
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled'));

    status = 403;
    await view.user.keyboard('{Enter}');

    expect(await screen.findByText(MORE_FORBIDDEN)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    await waitFor(() => expect(document.querySelector('[data-load-failure]')).toHaveFocus());
  });
});

/**
 * 필터를 바꾼 뒤의 「총 N건」 낭독 (WD-1990).
 * 건수가 낭독 영역 밖의 일반 글자라 필터를 바꿔도 화면 낭독기에는 결과가 몇 건인지 들리지 않았다.
 */
describe('ActivityFeedCard 필터 결과 건수 낭독 (WD-1990)', () => {
  /** 낭독되는 노드 — role=status 리전 안에서 aria-hidden 이 아닌 노드(DelayedStatus 지연 뒤의 노드) */
  const announced = (text: string) =>
    Array.from(document.querySelectorAll('[role="status"] > :not([aria-hidden="true"])')).find(
      (el) => el.textContent === text,
    );

  /** 건수 노드가 낭독될 때까지 기다려 그 노드를 돌려준다 */
  const waitAnnounced = (text: string) =>
    waitFor(() => {
      const node = announced(text);
      expect(node).toBeDefined();
      return node!;
    });

  /** 화면에는 보이지만 낭독 영역 밖에 있다 */
  const expectSilent = (text: string) => expect(screen.getByText(text).closest('[role="status"]')).toBeNull();

  /** 낭독 지연이 지난 뒤에도 영역이 생기지 않는지 보려고 기다린다 */
  const passAnnounceDelay = () => act(() => sleep(ANNOUNCE_DELAY_MS * 2));

  /** 전체 6건 · 데이터셋 3건 · 파이프라인 3건 · 실패 2건 · 정보 0건 */
  const respond = (q: ActivityQuery) => {
    if (q.severity === 'CRITICAL') return createActivityFeedResponse(items(1, 2));
    if (q.severity === 'INFO') return createActivityFeedResponse([]);
    if (q.type === 'DATASET') return createActivityFeedResponse(items(1, 3));
    if (q.type === 'PIPELINE') return createActivityFeedResponse(items(4, 6));
    return createActivityFeedResponse(items(1, 6));
  };

  it('첫 로드의 건수는 낭독 영역에 두지 않는다', async () => {
    renderFeed(activityApi(respond));
    await screen.findByText('총 6건');
    await passAnnounceDelay();
    expectSilent('총 6건');
  });

  it('유형을 바꾸면 바뀐 건수가 낭독되고, 건수가 같은 다른 유형·캐시된 전체로 옮겨도 새 노드로 다시 낭독된다', async () => {
    const { user } = renderFeed(activityApi(respond));
    await screen.findByText('총 6건');

    /** 유형 버튼을 눌러 새 건수가 낭독되는지 본다 — 건수 글은 한 벌뿐이고 초점은 누른 버튼에 남는다 */
    const pick = async (name: string, text: string) => {
      const button = screen.getByRole('button', { name });
      await user.click(button);
      const node = await waitAnnounced(text);
      expect(screen.getAllByText(/^총 \d+건$/)).toHaveLength(1);
      expect(button).toHaveFocus();
      return node;
    };

    const dataset = await pick('데이터셋', '총 3건');
    const pipeline = await pick('파이프라인', '총 3건');
    expect(pipeline).not.toBe(dataset);
    expect(dataset).not.toBeInTheDocument();
    await pick('전체', '총 6건');
  });

  it('상태를 바꿔도 바뀐 건수가 낭독된다', async () => {
    const { user } = renderFeed(activityApi(respond));
    await screen.findByText('총 6건');

    await chooseOption(user, screen.getByRole('combobox', { name: '상태' }), '실패');

    await waitAnnounced('총 2건');
  });

  it('새 조건의 응답이 오기 전에는 이전 건수를 낭독하지 않는다', async () => {
    const gate = createGate();
    const api = activityApi(respond, (q) => (q.type === 'DATASET' ? gate.promise : undefined));
    const { user } = renderFeed(api);
    await screen.findByText('총 6건');

    try {
      await user.click(screen.getByRole('button', { name: '데이터셋' }));
      await waitFor(() => expect(api.requests.some((r) => r.type === 'DATASET')).toBe(true));
      await passAnnounceDelay();
      expect(screen.queryByText(/^총 \d+건$/)).toBeNull();
    } finally {
      gate.release();
    }

    await waitAnnounced('총 3건');
  });

  it('0건이면 빈 안내만 낭독하고 「총 0건」은 낭독 영역 밖에 둔다', async () => {
    const { user } = renderFeed(activityApi(respond));
    await screen.findByText('총 6건');

    await chooseOption(user, screen.getByRole('combobox', { name: '상태' }), '정보');

    await waitAnnounced('조건에 맞는 활동이 없습니다.');
    expectSilent('총 0건');
  });

  it('이미 고른 유형을 다시 누르면 낭독 영역이 생기지 않는다', async () => {
    const { user } = renderFeed(activityApi(respond));
    await screen.findByText('총 6건');

    await user.click(screen.getByRole('button', { name: '전체' }));
    await passAnnounceDelay();

    expectSilent('총 6건');
  });

  it('필터를 바꾼 뒤 같은 유형을 다시 누르면 다시 낭독하지 않는다', async () => {
    const { user } = renderFeed(activityApi(respond));
    await screen.findByText('총 6건');
    await user.click(screen.getByRole('button', { name: '데이터셋' }));
    const node = await waitAnnounced('총 3건');

    await user.click(screen.getByRole('button', { name: '데이터셋' }));
    await passAnnounceDelay();

    // 같은 노드가 남아 있다 — 새 노드가 들어오지 않아 낭독할 변화가 없다
    expect(announced('총 3건')).toBe(node);
  });

  it('필터를 바꾼 뒤 배경 갱신으로 건수가 달라지면 화면만 바뀌고 낭독하지 않는다', async () => {
    let datasetCount = 3;
    const { user, queryClient } = renderFeed(
      activityApi((q) => (q.type === 'DATASET' ? createActivityFeedResponse(items(1, datasetCount)) : respond(q))),
    );
    await screen.findByText('총 6건');
    await user.click(screen.getByRole('button', { name: '데이터셋' }));
    await waitAnnounced('총 3건');

    /** 배경 갱신 — 새 건수가 보이고, 낭독 지연이 지나도 낭독 영역 밖이다 */
    const refresh = async (count: number) => {
      datasetCount = count;
      await act(() => queryClient.invalidateQueries({ queryKey: ['dashboard', 'activity'] }));
      await screen.findByText(`총 ${count}건`);
      await passAnnounceDelay();
      expectSilent(`총 ${count}건`);
    };
    await refresh(4);
    // 처음 낭독한 건수로 되돌아와도 다시 읽지 않는다
    await refresh(3);
  });

  it('캐시된 조건으로 돌아가 다시 조회하는 동안에는 옛 건수를 낭독하지 않고, 끝난 뒤의 건수만 낭독한다', async () => {
    const gate = createGate();
    let revisited = false;
    const isAll = (q: ActivityQuery) => q.type === null && q.severity === null;
    const { user, queryClient } = renderFeed(
      activityApi(
        (q) => (isAll(q) && revisited ? createActivityFeedResponse(items(1, 7)) : respond(q)),
        (q) => (isAll(q) && revisited ? gate.promise : undefined),
      ),
    );
    await screen.findByText('총 6건');
    await user.click(screen.getByRole('button', { name: '데이터셋' }));
    await waitAnnounced('총 3건');
    // 보고 있지 않은 「전체」는 낡음 표시만 되고, 돌아갈 때 다시 조회된다
    await act(() => queryClient.invalidateQueries({ queryKey: ['dashboard', 'activity'] }));
    revisited = true;

    try {
      await user.click(screen.getByRole('button', { name: '전체' }));
      await screen.findByText('총 6건');
      await passAnnounceDelay();
      expectSilent('총 6건');
    } finally {
      gate.release();
    }

    await waitAnnounced('총 7건');
  });

  it('오프라인에서 앞서 본 조건으로 돌아가면 옛 건수를 낭독하지 않고, 연결된 뒤 받은 건수를 낭독한다 (리뷰 후속)', async () => {
    let revisited = false;
    const { user, queryClient } = renderFeed(
      activityApi((q) => (revisited && q.type === null && q.severity === null ? createActivityFeedResponse(items(1, 7)) : respond(q))),
    );
    await screen.findByText('총 6건');
    await user.click(screen.getByRole('button', { name: '데이터셋' }));
    await waitAnnounced('총 3건');

    try {
      act(() => onlineManager.setOnline(false));
      // 보고 있던 「데이터셋」을 뺀 나머지만 낡음 표시한다 — 「전체」로 돌아갈 때 재조회가 시작되지만 오프라인이라 멈춘다
      await act(() => queryClient.invalidateQueries({ queryKey: ['dashboard', 'activity'], type: 'inactive', refetchType: 'none' }));
      revisited = true;

      await user.click(screen.getByRole('button', { name: '전체' }));
      await screen.findByText('총 6건');
      await passAnnounceDelay();
      expectSilent('총 6건');
    } finally {
      act(() => onlineManager.setOnline(true));
    }

    await waitAnnounced('총 7건');
  });
});
