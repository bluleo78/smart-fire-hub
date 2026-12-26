/**
 * 데이터셋 목록 화면(DatasetListPage) 시험 (WD-1422) — E2E dataset-list-empty-refetch.spec.ts 와
 * list-stale-banner.spec.ts 의 「오류 행 초기화」 블록을 happy-dom + MSW 로 옮긴 것.
 * 캐시된 빈 쪽 응답 위 재조회 실패 → 오류 행(「다시 시도」·초기화 버튼), 초기화 클릭 → 실제 재조회까지 화면에서 본다.
 *
 * 재조회 일으키기: E2E 는 staleTime(30초) 경과 → 오프라인 전환 → 재연결(refetchOnReconnect)으로 같은 쿼리를 다시 불렀다.
 * happy-dom 에서는 시계·연결 조작을 그대로 재현할 수 없으므로, 같은 목록 쿼리를 무효화(invalidateQueries)해 재조회를
 * 일으킨다 — 캐시({content:[]})를 그대로 둔 채 같은 쿼리를 다시 부른다는 「캐시된 빈 목록 위 재조회」 조건은 같다.
 * 접근성 트리 낭독(aria 스냅샷)·오프라인 전환 같은 브라우저 조작은 E2E 에 남는다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DATASET_LIST_KEY } from '@/hooks/queries/useDatasets';
import { REVIEW_ITEMS_QUERY_KEY } from '@/hooks/queries/useReviewItems';
import { renderScreen } from '@/test/renderScreen';

import { createDataset, createDatasetReferences, createDatasets } from '../../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { DATASET_WRITE_PERMISSIONS } from '../../../e2e/fixtures/dataset.fixture';
import { createGate } from '../admin/adminShared.test-helpers';
import { expectNoRequest } from '../analytics/analyticsTest.test-helpers';
import DatasetListPage from './DatasetListPage';
import { API,captureRequests, dataBaseHandlers, expectErrorRow, renderDatasetList } from './dataTest.test-helpers';


/** 500 실패 본문 — 오류 행 alert 에 서버 사유(「서버 오류」)로 그대로 노출된다(E2E 와 같은 본문) */
const SERVER_ERROR_BODY = { status: 500, error: 'Internal Server Error', message: '서버 오류' };

/** 복구 응답 — 초기화 클릭 뒤 나가는 조회가 이걸 받으면 오류 행 대신 행이 그려진다(E2E 와 같은 데이터) */
const RECOVERED = createPageResponse([
  createDataset({ id: 1, name: '복구 데이터셋', tableName: 'recovered_dataset' }),
]);

/** 목록 GET 이 돌려줄 결과 — 상태·본문. set() 으로 도중에 바꿔 첫 조회와 재조회를 나눈다 */
type Outcome = { status: number; body: unknown };

/**
 * GET /api/v1/datasets — 요청 주소를 urls 에 쌓아 「조회가 실제로 나갔는지」를 셀 수 있게 한다.
 * 첫 조회·재조회를 한 핸들러에서 갈라 쓰는 건 E2E mockEmptyDatasetList 와 같은 의도다.
 */
function mockDatasetList(initial: Outcome) {
  const urls: URL[] = [];
  let current = initial;
  const handler = http.get(`${API}/datasets`, ({ request }) => {
    urls.push(new URL(request.url));
    return HttpResponse.json(current.body as Record<string, unknown>, { status: current.status });
  });
  return {
    handler,
    urls,
    set: (next: Outcome) => {
      current = next;
    },
  };
}

describe('데이터셋 목록 — 캐시된 빈 쪽 응답 재조회 실패 (WD-1422)', () => {
  it('필터 없이 재조회가 500 이면 빈 상태 대신 오류 행과 「다시 시도」가 보인다', async () => {
    const list = mockDatasetList({ status: 200, body: createPageResponse([]) });
    const { queryClient } = renderDatasetList('/data/datasets', [list.handler]);

    // 입력 ①: 첫 조회 200 · {content: []} → 「데이터셋이 없습니다」 빈 상태
    expect(await screen.findByText(/데이터셋이 없습니다/)).toBeInTheDocument();

    // 입력 ②: 같은 쿼리의 재조회만 500 으로 바꾼다
    list.set({ status: 500, body: SERVER_ERROR_BODY });
    const before = list.urls.length;
    await queryClient.invalidateQueries({ queryKey: DATASET_LIST_KEY });

    // 처리·출력: 쪽 응답의 빈 content 도 「보이는 행 없음」이라 오류 행·「다시 시도」로 바뀐다 — 0건 안내는 감춘다
    await expectErrorRow('서버 오류', '다시 시도');
    expect(screen.queryByText(/데이터셋이 없습니다/)).not.toBeInTheDocument();
    // 필터·검색이 걸린 게 아니므로 초기화 버튼은 나오지 않는다 — 오류 행에서 쓸 일이 없는 버튼을 내주면 오해다
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).not.toBeInTheDocument();
    // 입력 증명: 재조회(=첫 조회 이후의 GET)가 실제로 발생해야 위 출력이 무의미하지 않다
    expect(list.urls.length).toBeGreaterThan(before);
  });

  it('필터가 걸린 채 재조회가 500 이면 오류 행에 「다시 시도」와 「필터 초기화」가 함께 보인다', async () => {
    const list = mockDatasetList({ status: 200, body: createPageResponse([]) });
    const { queryClient } = renderDatasetList('/data/datasets?categoryId=2', [list.handler]);

    // 입력 ①: 필터가 걸린 첫 조회 200 · {content: []} → 「조건에 맞는 데이터셋이 없습니다」 빈 상태
    expect(await screen.findByText(/조건에 맞는 데이터셋이 없습니다/)).toBeInTheDocument();

    // 입력 ②: 같은 쿼리(같은 필터)의 재조회만 500 으로 바꾼다
    list.set({ status: 500, body: SERVER_ERROR_BODY });
    const before = list.urls.length;
    await queryClient.invalidateQueries({ queryKey: DATASET_LIST_KEY });

    // 처리·출력: 오류 행과 「다시 시도」 — 필터로 걸러진 0건으로 오해되지 않게 빈 상태는 감춘다
    const cell = await expectErrorRow('서버 오류', '다시 시도');
    expect(screen.queryByText(/조건에 맞는 데이터셋이 없습니다/)).not.toBeInTheDocument();
    // 필터가 걸려 있으므로 오류 행에도 초기화 버튼이 나온다 — 목록에서 갇히지 않게(WD-1422 반려 지적 ④)
    expect(within(cell).getByRole('button', { name: '필터 초기화' })).toBeInTheDocument();
    // 검색은 걸리지 않았으므로 검색 초기화는 없다(오류 행 초기화 표의 조건)
    expect(within(cell).queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    // 입력 증명: 재조회가 실제로 일어났다
    expect(list.urls.length).toBeGreaterThan(before);
  });
});

/**
 * 오류 행 초기화 (WD-1422 반려 지적 ④) — 필터·검색이 걸린 채 첫 조회가 실패하면 오류 행만 남아
 * 목록에서 갇힌다. 초기화를 누르면 조건이 풀리고 실제로 다시 조회되는지, 그리고 빈 행의 초기화와
 * 같은 동작(검색 초기화 = 검색어·쪽만, 필터 초기화 = 여섯 필터·쪽만)인지 본다.
 */
describe('데이터셋 목록 — 오류 행 초기화 (WD-1422)', () => {
  /** 목록 GET 을 500 으로 두고 쿼리 주소로 렌더한 뒤, 오류 행이 뜰 때까지 기다려 오류 행 셀을 돌려준다 */
  async function enterDatasetLoadError(path: string) {
    const list = mockDatasetList({ status: 500, body: SERVER_ERROR_BODY });
    const view = renderDatasetList(path, [list.handler]);
    const cell = await expectErrorRow('서버 오류', '다시 시도');
    return { list, cell, ...view };
  }

  it('검색이 걸린 오류 행의 「검색 초기화」를 누르면 검색이 풀리고 목록이 다시 조회된다', async () => {
    const { list, cell, user } = await enterDatasetLoadError('/data/datasets?q=찾을것');
    const reset = within(cell).getByRole('button', { name: '검색 초기화' });

    // 초기화 클릭 뒤 나가는 조회는 성공으로 받는다 — 초기화가 실제 재조회를 일으키는지 증명하는 데 쓴다
    list.set({ status: 200, body: RECOVERED });
    const before = list.urls.length;
    await user.click(reset);

    // 검색이 주소에서 풀렸다(검색 초기화는 검색어·쪽만 지운다, WD-879)
    await waitFor(() => expect(window.location.search).not.toMatch(/[?&]q=/));
    // 성공 응답을 받아 오류 행 대신 행이 보인다 — 재조회 없이는 나올 수 없다
    expect(await screen.findByText('복구 데이터셋', { exact: true })).toBeInTheDocument();
    // 입력칸도 주소와 함께 비었다
    expect(screen.getByPlaceholderText('데이터셋 검색...')).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // 입력 증명: 초기화가 실제 조회를 일으켰다
    expect(list.urls.length).toBeGreaterThan(before);
  });

  it('필터와 검색이 함께 걸린 오류 행의 「필터 초기화」를 누르면 필터만 풀리고 검색어는 남는다', async () => {
    const { list, cell, user } = await enterDatasetLoadError('/data/datasets?q=찾을것&categoryId=2');
    const reset = within(cell).getByRole('button', { name: '필터 초기화' });

    list.set({ status: 200, body: RECOVERED });
    const before = list.urls.length;
    await user.click(reset);

    // 이름과 동작을 빈 행과 1:1 로 맞춘다 — 「필터 초기화」는 여섯 필터·쪽만 풀고 검색어는 남긴다(검색어는 「검색 초기화」가 맡는다)
    await waitFor(() => expect(window.location.search).not.toMatch(/categoryId=/));
    expect(window.location.search).toMatch(/[?&]q=/);
    // 성공 응답을 받아 오류 행 대신 행이 보인다
    expect(await screen.findByText('복구 데이터셋', { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // 입력 증명: 초기화가 실제 조회를 일으켰다
    expect(list.urls.length).toBeGreaterThan(before);
  });
});

describe('데이터셋 목록 — 행 삭제 버튼 이름 (WD-1639)', () => {
  it('행 삭제 버튼 이름에 데이터셋 이름이 들어가고 맨 「삭제」 이름 버튼은 없다', async () => {
    renderDatasetList(
      '/data/datasets',
      [http.get(API + '/datasets', () => HttpResponse.json(createPageResponse(createDatasets(3))))],
      { permissions: DATASET_WRITE_PERMISSIONS },
    );
    expect(await screen.findByRole('button', { name: '데이터셋 1 삭제' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '데이터셋 2 삭제' })).toBeInTheDocument();
    // 확인 창이 없으면 전체 일치 「삭제」 버튼이 하나도 없어야 한다
    expect(screen.queryAllByRole('button', { name: '삭제' })).toHaveLength(0);
  });
});

/**
 * 데이터셋 삭제 확인 창의 「쓰는 곳」 안내(WD-143) — E2E dataset-delete-references.spec.ts 의 4건을 옮겼다.
 * 확인 창이 열릴 때 GET /datasets/{id}/references 를 불러 종류별 목록·링크를 보이고, 막지 않고 DELETE 를 보낸다.
 * 남긴 것: 창 안 링크 이동 뒤 body 에 pointer-events 가 남지 않는 것(@flow), 낮은 뷰포트에서 창이 뷰포트 안에 머무는 것(@layout).
 */
describe('데이터셋 삭제 — 쓰는 곳 안내 (WD-143)', () => {
  /** 쓰기·삭제 권한이 있는 사용자로 목록을 올리고 '데이터셋 1' 행의 휴지통을 눌러 확인 창을 연다 */
  async function openDeleteDialog(handlers: RequestHandler[], permissions: string[] = DATASET_WRITE_PERMISSIONS) {
    const view = renderDatasetList(
      '/data/datasets',
      [...handlers, http.get(API + '/datasets', () => HttpResponse.json(createPageResponse(createDatasets(5))))],
      { permissions },
    );
    expect(await screen.findByRole('heading', { name: '데이터셋 관리' })).toBeInTheDocument();
    const row = await screen.findByRole('row', { name: /데이터셋 1/ });
    await view.user.click(within(row).getByRole('button', { name: / 삭제$/ }));
    const dialog = await screen.findByRole('alertdialog');
    return { ...view, dialog };
  }
  const refs = (body = createDatasetReferences(), status = 200) =>
    http.get(API + '/datasets/1/references', () => HttpResponse.json(body, { status }));

  it('쓰는 곳이 있으면 종류별 목록·링크를 보이고, 확인하면 DELETE 를 보낸다', async () => {
    const del = captureRequests('delete', '/datasets/1');
    const refCalls = captureRequests('get', '/datasets/1/references', () =>
      HttpResponse.json(
        createDatasetReferences({
          // 파이프라인 4개 → 앞 3개만 링크, 나머지는 "외 1개"
          pipelines: [
            { id: 10, name: '일일 적재' }, { id: 11, name: '주간 집계' }, { id: 12, name: '월간 보고' }, { id: 13, name: '연간 정산' },
          ],
          dashboards: [{ id: 20, name: '영업 현황' }],
          // 조회자가 볼 수 없는(남의 비공개) 대시보드 — 이름 없이 개수만 온다. 총계에는 든다.
          hiddenDashboardCount: 2,
          proactiveJobs: [{ id: 30, name: '아침 브리핑' }],
          triggers: [{ id: 40, name: '변경 감지', pipelineId: 10, pipelineName: '일일 적재' }],
          savedQueries: [{ id: 50, name: '시설별 건수' }],
          hiddenSavedQueryCount: 1,
          charts: [{ id: 60, name: '시설 막대' }],
        }),
      ),
    );
    const { user, dialog } = await openDeleteDialog([del.handler, refCalls.handler]);
    // 삭제 대상 데이터셋의 참조를 부른다
    await waitFor(() => expect(refCalls.calls).toHaveLength(1));
    expect(refCalls.calls[0].url.pathname).toBe('/api/v1/datasets/1/references');

    const box = await within(dialog).findByTestId('dataset-references');
    expect(within(box).getByText('이 데이터셋을 쓰는 곳 12곳', { exact: true })).toBeInTheDocument();
    expect(box).toHaveTextContent('삭제하면 아래 항목이 동작하지 않거나 입력 연결이 빠질 수 있습니다.');
    const lines = within(box).getAllByRole('listitem');
    expect(lines).toHaveLength(6);
    expect(lines[0]).toHaveTextContent('파이프라인 4개: 일일 적재, 주간 집계, 월간 보고 외 1개');
    expect(lines[1]).toHaveTextContent('저장 쿼리 2개: 시설별 건수, 볼 수 없는 저장 쿼리 1개');
    expect(lines[2]).toHaveTextContent('차트 1개: 시설 막대');
    expect(lines[3]).toHaveTextContent('대시보드 3개: 영업 현황, 볼 수 없는 대시보드 2개');
    expect(lines[4]).toHaveTextContent('스마트 작업 1개: 아침 브리핑');
    expect(lines[5]).toHaveTextContent('트리거 1개: 변경 감지 (일일 적재)');
    expect(within(box).getByRole('link', { name: '시설별 건수' })).toHaveAttribute('href', '/analytics/queries/50');
    expect(within(box).getByRole('link', { name: '시설 막대' })).toHaveAttribute('href', '/analytics/charts/60');

    // 이름은 해당 화면 링크 — 4번째 파이프라인은 줄여서 링크가 없다
    expect(within(box).getByRole('link', { name: '주간 집계' })).toHaveAttribute('href', '/pipelines/11');
    expect(within(box).queryByRole('link', { name: '연간 정산' })).not.toBeInTheDocument();
    expect(within(box).getByRole('link', { name: '영업 현황' })).toHaveAttribute('href', '/analytics/dashboards/20');
    // 볼 수 없는 대시보드는 링크가 없다 — 대시보드 링크는 볼 수 있는 1개뿐
    expect(within(box).queryByRole('link', { name: /볼 수 없는/ })).not.toBeInTheDocument();
    expect(box.querySelectorAll('a[href^="/analytics/dashboards/"]')).toHaveLength(1);
    expect(within(box).getByRole('link', { name: '아침 브리핑' })).toHaveAttribute('href', '/ai-insights/jobs/30');
    // 트리거는 자기 화면이 없어 소속 파이프라인으로 보낸다
    expect(within(box).getByRole('link', { name: '변경 감지 (일일 적재)' })).toHaveAttribute('href', '/pipelines/10');

    // 막지 않는다 — 확인하면 실제 삭제 요청이 나간다
    const confirm = within(dialog).getByRole('button', { name: '삭제' });
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/datasets/1');
    expect(await screen.findByText('데이터셋 "데이터셋 1"이 삭제되었습니다.')).toBeInTheDocument();
  });

  it('볼 수 없는 저장 쿼리·차트만 있어도 쓰는 곳으로 알린다 (WD-2081)', async () => {
    const { dialog } = await openDeleteDialog([
      refs(createDatasetReferences({ hiddenSavedQueryCount: 1, hiddenChartCount: 1 })),
    ]);
    const box = await within(dialog).findByTestId('dataset-references');
    expect(within(box).getByText('이 데이터셋을 쓰는 곳 2곳', { exact: true })).toBeInTheDocument();
    const lines = within(box).getAllByRole('listitem');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toHaveTextContent('저장 쿼리 1개: 볼 수 없는 저장 쿼리 1개');
    expect(lines[1]).toHaveTextContent('차트 1개: 볼 수 없는 차트 1개');
    expect(within(box).queryByRole('link')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('dataset-references-none')).not.toBeInTheDocument();
  });

  it('참조를 불러오는 동안에는 삭제 버튼이 꺼져 있고, 응답이 오면 켜진다', async () => {
    // 응답을 붙잡아 두었다가 단언 뒤에 풀어 준다 — 시간 지연이 아니라 명시적 해제로 로딩 상태를 고정한다
    const gate = createGate();
    const held = http.get(API + '/datasets/1/references', async () => {
      await gate.promise;
      return HttpResponse.json(createDatasetReferences({ pipelines: [{ id: 10, name: '일일 적재' }] }));
    });
    const { dialog } = await openDeleteDialog([held]);
    expect(within(dialog).getByRole('status')).toHaveTextContent('이 데이터셋을 쓰는 곳을 확인하는 중…');
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();

    gate.release();
    expect(await within(dialog).findByTestId('dataset-references')).toHaveTextContent('파이프라인 1개: 일일 적재');
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled();
  });

  it('쓰는 곳이 없으면 경고 상자 없이 "확인되지 않았습니다" 한 줄만 보인다', async () => {
    const del = captureRequests('delete', '/datasets/1');
    const { user, dialog } = await openDeleteDialog([del.handler, refs()]);
    expect(await within(dialog).findByTestId('dataset-references-none')).toHaveTextContent('이 데이터셋을 쓰는 곳이 확인되지 않았습니다.');
    expect(within(dialog).queryByTestId('dataset-references')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('dataset-pending-review')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/datasets/1');
  });

  it('참조 조회가 실패하면 안내를 보이고 삭제는 그대로 할 수 있다', async () => {
    const del = captureRequests('delete', '/datasets/1');
    const { user, dialog } = await openDeleteDialog([del.handler, refs(createDatasetReferences(), 500)]);
    const box = await within(dialog).findByTestId('dataset-references');
    expect(within(box).getByText('참조 정보를 불러오지 못했습니다')).toBeInTheDocument();
    expect(box).toHaveTextContent(
      '이 데이터셋을 쓰는 파이프라인·저장 쿼리·차트·대시보드가 있다면 삭제 후 동작하지 않거나 입력 연결이 빠질 수 있습니다.',
    );
    expect(box).toHaveTextContent('AI 검수 대기 항목이 있으면 함께 삭제됩니다.');

    // 서버가 최종 판단한다 — 조회 장애가 삭제를 막지 않는다
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/datasets/1');
  });

  /** 대기 배너의 제목·본문·링크 — WD-1819 */
  function expectPendingReviewBanner(dialog: HTMLElement) {
    const banner = within(dialog).getByTestId('dataset-pending-review');
    expect(within(banner).getByText('AI 검수 대기 항목 3건도 삭제됩니다', { exact: true })).toBeInTheDocument();
    expect(banner).toHaveTextContent('아직 승인·거부하지 않은 항목입니다. 필요하면 삭제 전에 AI 검수에서 처리하세요.');
    expect(within(banner).getByRole('link', { name: 'AI 검수' })).toHaveAttribute('href', '/knowledge-graph/review');
  }

  it('쓰는 곳이 없어도 AI 검수 대기 항목이 있으면 알리고, 삭제는 막지 않으며, 삭제 뒤 검수 목록 캐시를 무효화한다 (WD-1819)', async () => {
    const del = captureRequests('delete', '/datasets/1');
    const { user, dialog, queryClient } = await openDeleteDialog([
      del.handler,
      refs(createDatasetReferences({ pendingReviewItemCount: 3 })),
    ]);
    // AI 검수 화면에서 받아 둔 목록이 있는 상태
    const reviewKey = [REVIEW_ITEMS_QUERY_KEY, 'pending', 'all'];
    queryClient.setQueryData(reviewKey, []);

    expect(await within(dialog).findByTestId('dataset-references-none')).toHaveTextContent('이 데이터셋을 쓰는 곳이 확인되지 않았습니다.');
    expectPendingReviewBanner(dialog);
    expect(queryClient.getQueryState(reviewKey)?.isInvalidated).toBe(false);

    const confirm = within(dialog).getByRole('button', { name: '삭제' });
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(del.calls).toHaveLength(1));
    await waitFor(() => expect(queryClient.getQueryState(reviewKey)?.isInvalidated).toBe(true));
  });

  it('승인·거부 권한(dataset:write)이 없으면 처리하라고 권하지 않고 링크만 보인다 (WD-1819)', async () => {
    const { dialog } = await openDeleteDialog(
      [refs(createDatasetReferences({ pendingReviewItemCount: 3 }))],
      ['dataset:read', 'dataset:delete'],
    );
    const banner = await within(dialog).findByTestId('dataset-pending-review');
    expect(within(banner).getByText('AI 검수 대기 항목 3건도 삭제됩니다', { exact: true })).toBeInTheDocument();
    expect(banner).toHaveTextContent('아직 승인·거부하지 않은 항목입니다. AI 검수에서 볼 수 있습니다.');
    expect(banner).not.toHaveTextContent('처리하세요');
    expect(within(banner).getByRole('link', { name: 'AI 검수' })).toHaveAttribute('href', '/knowledge-graph/review');
  });

  it('쓰는 곳과 AI 검수 대기 항목이 함께 있으면 두 안내를 따로 보인다 (WD-1819)', async () => {
    const { dialog } = await openDeleteDialog([
      refs(
        createDatasetReferences({
          pipelines: [{ id: 10, name: '일일 적재' }],
          dashboards: [{ id: 20, name: '영업 현황' }],
          pendingReviewItemCount: 3,
        }),
      ),
    ]);
    const box = await within(dialog).findByTestId('dataset-references');
    // 대기 항목은 「쓰는 곳」 수에 더하지 않는다
    expect(within(box).getByText('이 데이터셋을 쓰는 곳 2곳', { exact: true })).toBeInTheDocument();
    expectPendingReviewBanner(dialog);
  });
});

/**
 * 생성 유형 선택 모달(DatasetTypeModal) — E2E dataset-create-modal-flow.spec.ts 의 모달 단계 시험을 옮긴 것(WD-1436).
 * 「새 데이터셋」 → 1단계(저장 방식) → 테이블이면 2단계(출처) → 선택 결과가 URL 쿼리로 생성 폼에 전달되는지, 단계마다 접근 가능한 설명이 연결되는지,
 * 2단계 카드가 이모지 대신 SVG 아이콘을 쓰는지 본다.
 * 남긴 것: 목록 → 모달 → 생성 폼 → 상세까지 이어지는 흐름(@flow), 닫힘 애니메이션 동안 제목이 1단계 문구로 비치지 않는 것(WD-1379, @platform — happy-dom 은 애니메이션이 없다).
 */
describe('데이터셋 목록 — 생성 유형 선택 모달', () => {
  /** 쓰기 권한이 있는 사용자로 목록을 올리고 「새 데이터셋」 버튼으로 1단계 모달을 연다 */
  async function openTypeModal() {
    const view = renderScreen(<DatasetListPage />, {
      path: '/data/datasets',
      handlers: [
        http.get(API + '/datasets', () => HttpResponse.json(createPageResponse(createDatasets(2)))),
        ...dataBaseHandlers(),
      ],
    });
    expect(await screen.findByRole('heading', { name: '데이터셋 관리' })).toBeInTheDocument();
    await view.user.click(await screen.findByRole('button', { name: '새 데이터셋' }));
    const dialog = await screen.findByRole('dialog');
    return { ...view, dialog };
  }
  const STEP1 = '만들 데이터셋의 저장 방식을 테이블·문서·파일 중에서 고릅니다.';
  const STEP2 = '테이블 데이터셋이 직접 수집한 원본인지, 다른 데이터를 가공한 파생인지 고릅니다.';

  it('테이블 → 원본을 고르면 유형이 URL 쿼리로 담겨 생성 폼 주소로 이동한다', async () => {
    const { user, dialog, location } = await openTypeModal();
    expect(within(dialog).getByText('어떤 데이터셋을 만드시나요?')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /^테이블/ }));
    expect(within(dialog).getByText('출처를 선택하세요')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /^원본/ }));
    await waitFor(() => expect(location()).toBe('/data/datasets/new?storageType=TABLE&originType=SOURCE'));
  });

  it('문서를 고르면 출처 단계를 건너뛰고 DOCUMENT 유형 쿼리로 이동한다', async () => {
    const { user, dialog, location } = await openTypeModal();
    await user.click(within(dialog).getByRole('button', { name: /^문서/ }));
    await waitFor(() => expect(location()).toBe('/data/datasets/new?storageType=DOCUMENT&originType=SOURCE'));
  });

  it('2단계 출처 카드는 이모지 대신 1단계와 같은 SVG 아이콘을 쓰고 버튼 이름에 이모지가 없다 (WD-881)', async () => {
    const { user, dialog } = await openTypeModal();
    await user.click(within(dialog).getByRole('button', { name: /^테이블/ }));
    expect(within(dialog).getByText('출처를 선택하세요')).toBeInTheDocument();

    // 이모지가 이름에 섞이면 exact 매칭이 실패한다 — 스크린리더가 읽는 이름이 깨끗한지 확인
    const source = within(dialog).getByRole('button', { name: '원본 직접 수집' });
    const derived = within(dialog).getByRole('button', { name: '파생 가공/집계' });
    // 1단계 카드와 같은 lucide SVG(text-primary) 1개씩, 이모지 글리프는 없다
    for (const card of [source, derived]) {
      expect(card.querySelectorAll('svg.text-primary')).toHaveLength(1);
      expect(card).not.toHaveTextContent('🗃️');
      expect(card).not.toHaveTextContent('🔀');
    }
  });

  it('단계마다 설명이 접근 가능한 설명으로 연결되고 Missing Description 경고가 없다 (WD-1368)', async () => {
    // Radix 는 설명이 없으면 콘솔에 경고를 낸다 — 시험 동안 경고를 모은다
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { user, dialog } = await openTypeModal();
      expect(dialog).toHaveAccessibleDescription(STEP1);

      await user.click(within(dialog).getByRole('button', { name: /테이블/ }));
      expect(dialog).toHaveAccessibleDescription(STEP2);

      await user.click(within(dialog).getByRole('button', { name: /이전/ }));
      expect(dialog).toHaveAccessibleDescription(STEP1);

      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await user.click(screen.getByRole('button', { name: '새 데이터셋' }));
      expect(await screen.findByRole('dialog')).toHaveAccessibleDescription(STEP1);

      const warnings = [...warn.mock.calls, ...error.mock.calls].map((c) => c.join(' ')).filter((m) => m.includes('Missing `Description`'));
      expect(warnings).toEqual([]);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it('2단계에서 Esc 로 닫았다가 다시 열면 1단계부터 시작한다 (WD-1379)', async () => {
    const { user, dialog } = await openTypeModal();
    await user.click(within(dialog).getByRole('button', { name: /^테이블/ }));
    expect(within(dialog).getByText('출처를 선택하세요')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 다시 열면 1단계부터 시작한다 (초기화 위치를 열 때로 옮겨도 동작 유지)
    await user.click(screen.getByRole('button', { name: '새 데이터셋' }));
    expect(within(await screen.findByRole('dialog')).getByText('어떤 데이터셋을 만드시나요?')).toBeInTheDocument();
  });
});

/** 목록 행 렌더링 — E2E dataset-create-extended.spec.ts 의 「목록 날짜·여러 항목」 시험을 옮긴 것(WD-1436). */
describe('데이터셋 목록 — 행 렌더링', () => {
  it('createdAt 날짜가 행에 보인다', async () => {
    renderScreen(<DatasetListPage />, {
      path: '/data/datasets',
      handlers: [
        http.get(API + '/datasets', () =>
          HttpResponse.json(
            createPageResponse([
              createDataset({ id: 1, name: '소방 출동 데이터', tableName: 'fire_dispatch', createdAt: '2026-04-12T09:30:00Z' }),
            ]),
          ),
        ),
        ...dataBaseHandlers(),
      ],
    });
    const row = await screen.findByRole('row', { name: /소방 출동 데이터/ });
    // 정확한 표기·시간대 변환은 환경 의존적이라 연도 포함 여부로 본다
    expect(within(row).getByText(/^2026-04-1[23]$/)).toBeInTheDocument();
  });

  it('여러 항목이 모두 렌더링된다', async () => {
    renderScreen(<DatasetListPage />, {
      path: '/data/datasets',
      handlers: [
        http.get(API + '/datasets', () =>
          HttpResponse.json(
            createPageResponse([
              createDataset({ id: 1, name: '데이터셋 A', tableName: 'dataset_a', storageType: 'TABLE', originType: 'SOURCE' }),
              createDataset({ id: 2, name: '데이터셋 B', tableName: 'dataset_b', storageType: 'TABLE', originType: 'DERIVED' }),
            ]),
          ),
        ),
        ...dataBaseHandlers(),
      ],
    });
    expect(await screen.findByText('데이터셋 A')).toBeInTheDocument();
    expect(await screen.findByText('데이터셋 B')).toBeInTheDocument();
  });
});

describe('데이터셋 목록 검색 debounce (WD-513 → WD-1437)', () => {
  // E2E list-search-debounce.spec.ts 의 「데이터셋 목록」 한 건. 쿼리·차트·대시보드 세 건은 analyticsListShared.test.tsx 에 있다.
  const TERM = 'abcdefghij';

  it('타이핑이 멈춘 뒤 최종 검색어로 한 번만 요청하고 중간 접두사 요청은 없다', async () => {
    const searches: string[] = [];
    // 키 사이 40ms 간격으로 친다 — debounce(300ms)가 짧아지면 중간 접두사 요청이 실제로 나가 아래에서 잡힌다
    const slowTyper = userEvent.setup({ delay: 40 });
    renderDatasetList('/data/datasets', [
      http.get(`${API}/datasets`, ({ request }) => {
        const search = new URL(request.url).searchParams.get('search') ?? '';
        searches.push(search);
        // 검색어가 있으면 그 검색어를 이름에 담은 결과를, 없으면 초기 목록을 준다
        return HttpResponse.json(
          createPageResponse([
            search ? createDataset({ id: 99, name: `검색결과 ${search}` }) : createDataset({ id: 1, name: '초기 항목' }),
          ]),
        );
      }),
    ]);
    await screen.findByText('초기 항목', { exact: true });

    await slowTyper.type(screen.getByRole('textbox', { name: '데이터셋 검색...' }), TERM);

    expect(await screen.findByText(`검색결과 ${TERM}`, { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('초기 항목', { exact: true })).not.toBeInTheDocument();
    // 늦게 나가는 중간 요청까지 본 뒤 센다 — 최종 검색어 요청은 정확히 1회, 중간 접두사 요청은 0회
    await expectNoRequest(searches);
    const withSearch = searches.filter((s) => s !== '');
    expect(withSearch.filter((s) => s === TERM)).toHaveLength(1);
    expect(withSearch.filter((s) => s !== TERM)).toEqual([]);
  });
});

/**
 * 머무는 동안의 동기화(WD-1600) — 다른 세션이 만든 데이터셋이 화면을 떠나지 않고도 60초 안팎에 보여야 한다.
 * fake timers 는 이 describe 안에서만 켜고 끝나면 되돌린다.
 */
describe('데이터셋 관리 — 다른 세션 변경 반영 (WD-1600)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('머무는 동안 60초가 지나면 다른 세션이 만든 데이터셋이 보인다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const list = mockDatasetList({ status: 200, body: createPageResponse([]) });
    renderDatasetList('/data/datasets?sort=name', [list.handler]);

    expect(await screen.findByText(/데이터셋이 없습니다/)).toBeInTheDocument();
    const before = list.urls.length;

    // 다른 세션이 데이터셋 3건을 만든 상태로 바꾸고 60초를 흘린다
    list.set({ status: 200, body: createPageResponse(createDatasets(3)) });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(await screen.findByText('데이터셋 1', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('데이터셋 2', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('데이터셋 3', { exact: true })).toBeInTheDocument();
    expect(screen.getByText(/총 3건/)).toBeInTheDocument();
    // 재조회 요청의 쿼리 조건이 첫 요청과 같다
    expect(list.urls.length).toBeGreaterThan(before);
    expect(list.urls[list.urls.length - 1].search).toBe(list.urls[0].search);
  });
});
