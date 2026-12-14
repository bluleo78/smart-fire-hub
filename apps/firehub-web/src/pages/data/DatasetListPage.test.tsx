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
import { describe, expect, it } from 'vitest';

import { DATASET_LIST_KEY } from '@/hooks/queries/useDatasets';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';

import { createCategories, createDataset } from '../../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { permissionsHandler } from '../admin/adminShared.test-helpers';
import { expectNoRequest } from '../analytics/analyticsTest.test-helpers';
import DatasetListPage from './DatasetListPage';

const API = '/api/v1';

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

/**
 * 목록 화면만 올린다 — 화면이 늘 부르는 조회(내 권한·카테고리·보안 등급)와 E2E 가 함께 깔아 둔 태그 응답을 깔고,
 * 시험 핸들러를 맨 앞에 둔다(MSW 는 server.use 로 넣은 순서대로 본다).
 * 권한은 E2E 기본 인증 fixture 와 같게 빈 목록(조회 전용)으로 준다 — 이 시험은 진입점 버튼 권한을 다루지 않고,
 * 쓰기 권한이 있으면 행마다 뜨는 삭제 확인 창이 참조 집계를 추가 조회해 시험이 다루지 않는 요청을 만들기 때문이다.
 */
function renderDatasetList(path: string, handlers: RequestHandler[]): ScreenResult {
  return renderScreen(<DatasetListPage />, {
    path,
    handlers: [
      ...handlers,
      permissionsHandler([]),
      http.get(`${API}/dataset-categories`, () => HttpResponse.json(createCategories())),
      http.get(`${API}/security-levels`, () => HttpResponse.json([])),
      http.get(`${API}/datasets/tags`, () => HttpResponse.json([])),
    ],
  });
}

/**
 * 표 조회 실패 행 — 서버 사유가 드러난 alert(aria-live=assertive)와 같은 셀의 동작 버튼을 함께 본다.
 * E2E expectTableErrorAlert 의 화면 단언을 같은 뜻으로 옮긴 것: happy-dom 은 접근성 트리를 만들지 않아
 * aria 스냅샷 대신 role·aria-live·DOM 위치로 본다(UserListPage 시험과 같은 방식).
 * @returns 오류 행이 든 셀 — 그 안의 초기화 버튼을 찾는 시험이 쓴다
 */
async function expectErrorRow(message: string, action: string): Promise<HTMLElement> {
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveAttribute('aria-live', 'assertive');
  // 낭독 지연(DelayedStatus) 뒤 숨기지 않은 노드로 문구가 드러난다
  await waitFor(() => expect(within(alert).getByText(message)).not.toHaveAttribute('aria-hidden'));
  const cell = alert.closest('td') as HTMLElement;
  expect(within(cell).getByRole('button', { name: action })).toBeInTheDocument();
  // 동작 버튼은 alert 밖 같은 셀에 있다 — DelayedStatus 갈아 끼우기가 초점을 끊지 않게 하는 규칙이다
  expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  return cell;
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
