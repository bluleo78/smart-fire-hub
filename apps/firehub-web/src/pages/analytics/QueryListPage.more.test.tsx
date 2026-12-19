/**
 * 쿼리 목록 화면 vitest (WD-1437) — E2E query-list.spec.ts 에서 happy-dom 으로 옮길 수 있는 시험을 옮겼다.
 * 옮기지 않은 것(E2E 에 판정 태그로 남음): 초점 이동·복원(@input), 폭·최소 크기·포커스 링 여백·고대비 outline(@layout), 화면당 @wiring 1건.
 * 기존 QueryListPage.test.tsx(오류 행 검색 초기화 WD-1422)는 건드리지 않고 이 파일에 describe 를 더했다.
 * 화면이 늘 부르는 부가 조회(내 권한·폴더 목록·삭제 영향 범위)는 analyticsTest.test-helpers 의 핸들러가 깐다.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { server } from '@/test/msw/server';
import { expectSelectedTabControlsPanel } from '@/test/screenAssertions';

import {
  createDeleteImpact,
  createQueryResult,
  createSavedQuery,
  createSavedQueryListItem,
} from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { SAVED_QUERY_LIST_POLL_MS } from '../../hooks/queries/useAnalytics';
import {
  ANALYTICS_ADMIN_PERMISSIONS,
  API,
  apiErrorBody,
  captureRequests,
  createGate,
  expectNoRequest,
  expectTableErrorAlert,
  findToast,
  listCapture,
  numberedItems,
  queryEditorHandlers,
  queryListHandlers,
  renderAnalytics,
  sleep,
} from './analyticsTest.test-helpers';
import QueryEditorPage from './QueryEditorPage';
import QueryListPage from './QueryListPage';

const LIST = '/analytics/queries';
const SEARCH = '쿼리 검색...';

/** 쿼리 목록 화면을 그린다 — 시험 핸들러가 base 보다 먼저 매칭된다 */
function renderList(handlers: Parameters<typeof renderAnalytics>[1]['handlers'], permissions?: string[]) {
  return renderAnalytics(<QueryListPage />, { path: LIST, handlers, permissions });
}

/** Radix Select 폴더 필터에서 폴더를 고른다 */
async function pickFolder(user: ReturnType<typeof renderList>['user'], name: string) {
  await user.click(screen.getByRole('combobox', { name: '폴더 필터' }));
  await user.click(await screen.findByRole('option', { name }));
}

/** 목록 API 경로 — 공용 listCapture·listOutcome 에 넘긴다 */
const LIST_API = '/analytics/queries';

describe('쿼리 목록 — 표시·탭·이동', () => {
  it('목록이 렌더링된다: 제목·열 머리·행 5개·이름·데이터셋 (WD-1437 wiring 과 같은 흐름)', async () => {
    renderList(queryListHandlers());

    expect(await screen.findByRole('heading', { name: '저장된 쿼리' })).toBeInTheDocument();
    expect(await screen.findByText('저장 쿼리 1')).toBeInTheDocument();
    for (const name of ['이름', '데이터셋', '수정일']) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    // 헤더 행(1) + 데이터 행(5)
    expect(screen.getAllByRole('row')).toHaveLength(6);
    expect(screen.getByText('저장 쿼리 5')).toBeInTheDocument();
    expect(within(screen.getAllByRole('row')[1]).getByText('테스트 데이터셋')).toBeInTheDocument();
  });

  it('빈 목록이면 빈 상태 문구를 보인다', async () => {
    renderList([http.get(`${API}/analytics/queries`, () => HttpResponse.json(createPageResponse([])))]);
    expect(await screen.findByText('저장된 쿼리가 없습니다.')).toBeInTheDocument();
  });

  it('「새 쿼리」 버튼은 쿼리 편집기 주소로 이동한다', async () => {
    const { user, location } = renderList(queryListHandlers());
    await screen.findByText('저장 쿼리 1');
    await user.click(screen.getByRole('button', { name: '새 쿼리' }));
    expect(location()).toBe('/analytics/queries/new');
  });

  it('「내 쿼리」 탭은 mineOnly=true 만, 「공유됨」 탭은 sharedOnly=true 만 API 에 전달된다 (WD-328)', async () => {
    const list = listCapture(LIST_API);
    const { user } = renderList([list.handler]);
    expect(await screen.findByRole('tab', { name: '내 쿼리' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '공유됨' })).toBeInTheDocument();

    // 기본(「내 쿼리」): mineOnly=true, sharedOnly 없음 — 필터 없이 부르면 서버가 남의 공유 쿼리까지 섞어 준다
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(0));
    expect(list.calls[0].url.searchParams.get('mineOnly')).toBe('true');
    expect(list.calls[0].url.searchParams.get('sharedOnly')).toBeNull();

    const before = list.calls.length;
    await user.click(screen.getByRole('tab', { name: '공유됨' }));
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(before));
    const last = list.calls.at(-1)!.url.searchParams;
    expect(last.get('sharedOnly')).toBe('true');
    expect(last.get('mineOnly')).toBeNull();
  });

  it('폴더 목록 요청도 탭 범위를 싣는다 — 「내 쿼리」는 mineOnly=true, 「공유됨」은 sharedOnly=true (WD-328)', async () => {
    const folders = captureRequests('GET', '/analytics/queries/folders', () => []);
    const { user } = renderList([folders.handler, listCapture(LIST_API).handler]);
    await waitFor(() => expect(folders.calls.length).toBeGreaterThan(0));
    expect(folders.calls[0].url.searchParams.get('mineOnly')).toBe('true');
    expect(folders.calls[0].url.searchParams.get('sharedOnly')).toBeNull();

    const before = folders.calls.length;
    await user.click(screen.getByRole('tab', { name: '공유됨' }));
    await waitFor(() => expect(folders.calls.length).toBeGreaterThan(before));
    const last = folders.calls.at(-1)!.url.searchParams;
    expect(last.get('sharedOnly')).toBe('true');
    expect(last.get('mineOnly')).toBeNull();
  });

  it('탭을 바꾸면 고른 폴더 필터가 풀린다 — 다른 탭 목록이 조용히 비지 않게 (WD-328)', async () => {
    const list = listCapture(LIST_API, [createSavedQueryListItem({ id: 1, folder: '분석' })]);
    const { user } = renderList([list.handler, http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json(['분석', '보고서']))]);
    await screen.findByText('테스트 쿼리');

    await pickFolder(user, '분석');
    expect(screen.getByRole('combobox', { name: '폴더 필터' })).toHaveTextContent('분석');

    await user.click(screen.getByRole('tab', { name: '공유됨' }));
    await waitFor(() => expect(list.calls.at(-1)!.url.searchParams.get('sharedOnly')).toBe('true'));
    expect(list.calls.at(-1)!.url.searchParams.get('folder')).toBeNull();
    await waitFor(() => expect(screen.getByRole('combobox', { name: '폴더 필터' })).toHaveTextContent('전체 폴더'));
  });

  it('쿼리 이름을 누르면 상세 주소로 이동한다', async () => {
    const { user, location } = renderList(queryListHandlers());
    await user.click(await screen.findByText('저장 쿼리 1'));
    expect(location()).toMatch(/\/analytics\/queries\/1/);
  });

  it('남의 공유 쿼리: 이름 링크가 상세로 가는 유일한 길이다 — href 가 맞고 행은 키보드 대상이 아니며 편집 버튼이 없다 (WD-933)', async () => {
    const list = listCapture(LIST_API, [createSavedQueryListItem({ id: 7, name: '남의 공유 쿼리', createdBy: 999, isShared: true })]);
    const { user } = renderList([list.handler]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));

    const link = await screen.findByRole('link', { name: '남의 공유 쿼리' });
    expect(link).toHaveAttribute('href', '/analytics/queries/7');
    const row = screen.getAllByRole('row')[1];
    expect(row).not.toHaveAttribute('role');
    expect(row).not.toHaveAttribute('tabindex');
    // 시험의 전제 — 남의 공유 항목 행에는 편집 버튼이 없다
    expect(within(row).queryByRole('button', { name: / 편집$/ })).not.toBeInTheDocument();
  });

  it('이름 링크 클릭은 한 번만 이동한다 — 뒤로 가면 목록이고, 다른 칸 클릭은 행 경로로 간다 (WD-933)', async () => {
    const { user, location } = renderList(queryListHandlers());
    await user.click(await screen.findByRole('link', { name: '저장 쿼리 1' }));
    expect(location()).toMatch(/\/analytics\/queries\/1$/);

    // 링크 클릭이 행 onClick 으로 번져 두 번 push 되면 한 번 뒤로로는 목록에 못 온다
    window.history.back();
    await waitFor(() => expect(location()).toMatch(/\/analytics\/queries$/));

    await user.click(within(screen.getAllByRole('row')[1]).getAllByRole('cell')[1]);
    expect(location()).toMatch(/\/analytics\/queries\/1$/);
  });

  it('공유 쿼리에 「공유」 배지가 보인다', async () => {
    renderList([listCapture(LIST_API, [createSavedQueryListItem({ id: 1, name: '공유 쿼리', isShared: true })]).handler]);
    await screen.findByText('공유 쿼리');
    const badges = Array.from(document.querySelectorAll('[data-slot="badge"]')).filter((el) => el.textContent?.trim() === '공유');
    expect(badges).toHaveLength(1);
  });

  it('볼 수 없는 연결 데이터셋은 이름 대신 「열람 권한 없음」으로, 연결 없음은 「-」로 보인다(오류 아님)', async () => {
    renderList([
      listCapture(LIST_API, [
        createSavedQueryListItem({ id: 1, name: '숨김 연결 쿼리', datasetId: 42, datasetName: null }),
        createSavedQueryListItem({ id: 2, name: '연결 없는 쿼리', datasetId: null, datasetName: null }),
        createSavedQueryListItem({ id: 3, name: '공개 연결 쿼리', datasetId: 7, datasetName: '출동 기록' }),
      ]).handler,
    ]);
    await screen.findByText('숨김 연결 쿼리');
    const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(name) });

    const restricted = within(rowOf('숨김 연결 쿼리')).getByTestId('query-dataset-restricted');
    expect(restricted).toHaveTextContent('열람 권한 없음');
    // 권한 부족은 오류가 아니다 — 오류색 대신 muted, 아이콘은 보조 기술에 숨긴다
    expect(restricted).toHaveClass('text-muted-foreground');
    expect(restricted.className).not.toMatch(/destructive/);
    expect(restricted.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(within(rowOf('숨김 연결 쿼리')).queryByTestId('query-dataset-none')).not.toBeInTheDocument();

    expect(within(rowOf('연결 없는 쿼리')).getByTestId('query-dataset-none')).toHaveTextContent('-');
    expect(within(rowOf('연결 없는 쿼리')).queryByTestId('query-dataset-restricted')).not.toBeInTheDocument();

    expect(within(rowOf('공개 연결 쿼리')).getByText('출동 기록')).toBeInTheDocument();
    expect(within(rowOf('공개 연결 쿼리')).queryByTestId('query-dataset-restricted')).not.toBeInTheDocument();

    // 토스트·경고 없음
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('행의 「실행」을 누르면 편집기로 이동해 결과가 재실행 없이 바로 보인다 (#569)', async () => {
    let executeCalls = 0;
    const result = createQueryResult({ columns: ['region', 'count'], rows: [{ region: '서울', count: 42 }], executionTimeMs: 7, totalRows: 1 });
    const { user, location } = renderAnalytics(
      <Routes>
        <Route path="/analytics/queries" element={<QueryListPage />} />
        <Route path="/analytics/queries/:id" element={<QueryEditorPage />} />
      </Routes>,
      {
        path: LIST,
        handlers: [
          http.post(`${API}/analytics/queries/1/execute`, () => {
            executeCalls += 1;
            return HttpResponse.json(result);
          }),
          ...queryEditorHandlers({ query: createSavedQuery({ id: 1 }) }),
          ...queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 1)),
        ],
      },
    );
    await screen.findByText('저장 쿼리 1');
    const row = screen.getByRole('row', { name: /저장 쿼리 1/ });
    await user.click(within(row).getByRole('button', { name: '저장 쿼리 1 실행' }));

    expect(await screen.findByText('쿼리 "저장 쿼리 1" 실행 완료')).toBeInTheDocument();
    await waitFor(() => expect(location()).toBe('/analytics/queries/1'));
    // 결과 패널이 재실행 없이 바로 표시된다 (WD-1264: sr-only status 와 구분해 region 으로 좁힌다)
    const region = await screen.findByRole('region', { name: '쿼리 결과' });
    expect(within(region).getByText('1행')).toBeInTheDocument();
    expect(within(region).getByText('7ms')).toBeInTheDocument();
    expect(await screen.findByRole('columnheader', { name: 'region' })).toBeInTheDocument();
    // 결과 격자의 셀(「서울」)은 가상화돼 happy-dom 에서 그려지지 않는다 — 그 단언은 E2E 에 남겼다(@layout)
    // 편집기가 자동 재실행하지 않는다 — 실행은 목록에서 한 번뿐
    await sleep(200);
    expect(executeCalls).toBe(1);
  });
});

describe('쿼리 목록 — 삭제', () => {
  /** 첫 행 삭제 확인 창을 열고, 영향 범위 조회가 끝나 확인 버튼이 켜질 때까지 기다려 창을 돌려준다 */
  async function openFirstDelete(user: ReturnType<typeof renderList>['user'], opts: { waitEnabled?: boolean } = {}) {
    await screen.findByText('저장 쿼리 1');
    await user.click(screen.getAllByRole('button', { name: / 삭제$/ })[0]);
    const dialog = await screen.findByRole('alertdialog');
    if (opts.waitEnabled !== false) {
      await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    }
    return dialog;
  }

  it('삭제 확인 창에서 「삭제」를 누르면 DELETE 가 그 쿼리 주소로 나간다', async () => {
    const del = captureRequests('DELETE', '/analytics/queries/1');
    const { user } = renderList([del.handler, ...queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 2))]);
    const dialog = await openFirstDelete(user);
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/analytics/queries/1');
  });

  it('삭제 확인 창의 배경을 눌러도 상세로 이동하지 않고 창은 남으며 DELETE 는 없다 (WD-943)', async () => {
    const del = captureRequests('DELETE', '/analytics/queries/1');
    const { user, location } = renderList([del.handler, ...queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 2))]);
    const dialog = await openFirstDelete(user);
    const listUrl = location();
    // 배경(overlay)의 click 은 포털이어도 React 트리를 따라 행으로 번진다 — 번짐이 막혔는지 본다
    const overlay = document.querySelector('[data-slot="alert-dialog-overlay"]');
    expect(overlay, '배경 요소가 있어야 한다').not.toBeNull();
    fireEvent.click(overlay!);
    expect(dialog).toBeInTheDocument();
    expect(location()).toBe(listUrl);

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toBe(listUrl);
    await expectNoRequest(del.calls);
    expect(del.calls).toHaveLength(0);
  });

  it('배경을 누른 뒤에도 「삭제」는 DELETE 를 한 번 보내고 상세로 이동하지 않는다 (WD-943)', async () => {
    const del = captureRequests('DELETE', '/analytics/queries/1');
    const { user, location } = renderList([del.handler, ...queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 2))]);
    const dialog = await openFirstDelete(user);
    const listUrl = location();
    fireEvent.click(document.querySelector('[data-slot="alert-dialog-overlay"]')!);
    expect(dialog).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(location()).toBe(listUrl);
  });

  // 「확인 창의 삭제를 더블클릭해도 DELETE 는 한 번」(WD-507)은 happy-dom 의 user.dblClick 이 가드(OnceAlertDialogAction)를 빼도 통과해
  // 거짓 통과가 되므로(결함 주입으로 확인) 옮기지 않고 E2E 에 @input 으로 남겼다.

  it('마지막 쪽의 유일한 항목을 지우면 이전 쪽으로 돌아가 남은 항목을 보인다 (#549)', async () => {
    // 총 11건 → size=10 기준 2쪽. 삭제 뒤 쪽을 보정하지 않으면 없는 page=1 을 다시 요청해 「결과 없음」으로 오표시된다
    const firstPage = Array.from({ length: 10 }, (_, i) => createSavedQueryListItem({ id: i + 1, name: `테스트 쿼리 ${i + 1}` }));
    const last = createSavedQueryListItem({ id: 11, name: '테스트 쿼리 11' });
    let deleted = false;
    const { user } = renderList([
      http.get(`${API}/analytics/queries`, ({ request }) => {
        const p = new URL(request.url).searchParams.get('page') ?? '0';
        if (!deleted) {
          return HttpResponse.json(
            p === '1'
              ? createPageResponse([last], { page: 1, totalElements: 11, totalPages: 2 })
              : createPageResponse(firstPage, { page: 0, totalElements: 11, totalPages: 2 }),
          );
        }
        return HttpResponse.json(
          p === '1'
            ? createPageResponse([], { page: 1, totalElements: 10, totalPages: 1 })
            : createPageResponse(firstPage, { page: 0, totalElements: 10, totalPages: 1 }),
        );
      }),
      http.delete(`${API}/analytics/queries/11`, () => HttpResponse.json({})),
      deleteImpact(),
    ]);
    await screen.findByText('테스트 쿼리 1', { exact: true });
    await user.click(screen.getByRole('button', { name: '2 페이지' }));
    await screen.findByText('테스트 쿼리 11');

    await user.click(screen.getByRole('button', { name: / 삭제$/ }));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    deleted = true;
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('테스트 쿼리 1', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('테스트 쿼리 10', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('저장된 쿼리가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '2 페이지' })).not.toBeInTheDocument();
  });
});

/** 삭제 영향 범위 기본 핸들러(연결 없음) — 시험이 앞에 다른 영향 핸들러를 두면 그쪽이 이긴다 */
function deleteImpact() {
  return http.get(`${API}/analytics/:kind/:id/delete-impact`, () => HttpResponse.json(createDeleteImpact()));
}

describe('쿼리 목록 — 검색·폴더 필터', () => {
  it('검색어를 넣으면 search 파라미터와 함께 다시 조회된다', async () => {
    const list = listCapture(LIST_API, [createSavedQueryListItem({ id: 1, name: '화재 분석 쿼리' })]);
    const { user } = renderList([list.handler]);
    await screen.findByText('화재 분석 쿼리');
    await user.type(screen.getByPlaceholderText(SEARCH), '화재');
    await waitFor(() => expect(list.calls.some((c) => c.url.searchParams.get('search') === '화재')).toBe(true));
  });

  it('폴더를 고르면 folder 파라미터와 함께 다시 조회된다', async () => {
    const list = listCapture(LIST_API, [createSavedQueryListItem({ id: 1, folder: '분석' })]);
    const { user } = renderList([list.handler, http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json(['분석', '보고서']))]);
    await screen.findByText('테스트 쿼리');
    await pickFolder(user, '분석');
    await waitFor(() => expect(list.calls.some((c) => c.url.searchParams.get('folder') === '분석')).toBe(true));
  });

  it('폴더 목록에 빈 폴더가 섞여 와도 목록이 그려지고 필터에는 전체 폴더·운영만 보인다 (WD-889)', async () => {
    const { user } = renderList([
      listCapture(LIST_API, [createSavedQueryListItem({ id: 1, name: '폴더 방어 쿼리' })]).handler,
      http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json(['', '  ', '운영'])),
    ]);
    expect(await screen.findByText('폴더 방어 쿼리')).toBeInTheDocument();
    expect(screen.queryByText('페이지를 불러오는 중 문제가 발생했습니다')).not.toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: '폴더 필터' }));
    expect(await screen.findAllByRole('option')).toHaveLength(2);
    expect(screen.getByRole('option', { name: '전체 폴더' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '운영' })).toBeInTheDocument();
  });

  it('공백만 있는 옛 폴더 쿼리는 폴더 칸에 「-」로 보인다 (WD-889)', async () => {
    renderList([listCapture(LIST_API, [createSavedQueryListItem({ id: 1, name: '공백 폴더 쿼리', folder: '   ' })]).handler]);
    const row = await screen.findByRole('row', { name: /공백 폴더 쿼리/ });
    expect(within(row).getAllByRole('cell')[1]).toHaveTextContent(/^-$/);
  });

  it('폴더 필터에 이름이 있어 값을 고른 뒤에도 「폴더 필터」로 읽힌다 (WD-398)', async () => {
    const { user } = renderList([
      listCapture(LIST_API, [createSavedQueryListItem({ id: 1, folder: '분석' })]).handler,
      http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json(['분석', '보고서'])),
    ]);
    await screen.findByText('테스트 쿼리');
    await pickFolder(user, '분석');
    expect(screen.getByRole('combobox', { name: '폴더 필터' })).toHaveTextContent('분석');
  });
});

describe('쿼리 목록 — 조회 실패 (WD-978·WD-987·WD-990)', () => {
  /** 처음엔 500, setOutcome 이후 지정한 응답 — E2E enterWithListError 와 같은 역할 */
  function failingList() {
    let outcome: { status: number; body: unknown } = { status: 500, body: { message: '서버 오류' } };
    return {
      handler: http.get(`${API}/analytics/queries`, () => HttpResponse.json(outcome.body as object, { status: outcome.status })),
      setOutcome: (o: { status: number; body: unknown }) => {
        outcome = o;
      },
    };
  }

  it('목록 조회가 실패하면 빈 목록 대신 실패 안내를 보이고 헤더 「새 쿼리」는 그대로 쓸 수 있다 (WD-978)', async () => {
    renderList([failingList().handler]);
    await expectTableErrorAlert('서버 오류', { action: '다시 시도' });
    expect(screen.queryByText('저장된 쿼리가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 쿼리 만들기' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '새 쿼리' })).toBeInTheDocument();
  });

  it('첫 조회 500 → 「다시 시도」 → 성공하면 행이 보이고 실패 안내가 사라진다 (WD-987, 초점 이동은 E2E)', async () => {
    const list = failingList();
    const { user } = renderList([list.handler]);
    await expectTableErrorAlert('서버 오류', { action: '다시 시도' });
    list.setOutcome({ status: 200, body: createPageResponse([createSavedQueryListItem({ id: 1, name: '재시도 쿼리' })]) });
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('재시도 쿼리', { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('목록 조회가 403 이면 권한 없음 안내를 흐린 톤으로 보이고 다시 시도 버튼은 없다 (WD-978 리뷰 후속·WD-987)', async () => {
    renderList([http.get(`${API}/analytics/queries`, () => HttpResponse.json({ message: '권한이 없습니다' }, { status: 403 }))]);
    const msg = '쿼리 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';
    await expectTableErrorAlert(msg, { tone: 'muted' });
    expect(screen.getByText(msg)).toHaveClass('text-muted-foreground');
    expect(screen.queryByText('저장된 쿼리가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 쿼리 만들기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('검색 중 실패하면 실패 안내, 검색어를 바꿔 성공하면 행이 보인다 (WD-978)', async () => {
    const { user } = renderList([
      http.get(`${API}/analytics/queries`, ({ request }) => {
        const search = new URL(request.url).searchParams.get('search') ?? '';
        return search.includes('fail')
          ? HttpResponse.json({ message: '서버 오류' }, { status: 500 })
          : HttpResponse.json(createPageResponse([createSavedQueryListItem({ id: 1, name: '매출 쿼리' })]));
      }),
    ]);
    await screen.findByText('매출 쿼리');
    const box = screen.getByPlaceholderText(SEARCH);
    await user.type(box, 'fail');
    await expectTableErrorAlert('서버 오류', { action: '다시 시도' });
    // 오류 행은 검색 0건 안내가 아니다 — 초기화 버튼은 붙어도 0건 안내 문구는 없다
    expect(screen.getByRole('button', { name: '검색 초기화' })).toBeInTheDocument();
    expect(screen.queryByText('저장된 쿼리가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText(/에 대한 결과가 없습니다/)).not.toBeInTheDocument();
    expect(box).toBeEnabled();

    await user.clear(box);
    await user.type(box, '매출');
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(await screen.findByText('매출 쿼리')).toBeInTheDocument();
  });

  it('폴더 목록만 실패해도 쿼리 목록은 보이고 필터는 「전체 폴더」로 남으며 실패 안내가 listbox 와 설명에 있다 (WD-978·WD-990)', async () => {
    const { user } = renderList([
      http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json({ message: 'x' }, { status: 500 })),
      ...queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 3)),
    ]);
    expect(await screen.findByText('저장 쿼리 1')).toBeInTheDocument();
    expect(screen.getByText('저장 쿼리 3')).toBeInTheDocument();
    const folder = screen.getByRole('combobox', { name: '폴더 필터' });
    expect(folder).toBeEnabled();
    expect(folder).toHaveTextContent('전체 폴더');
    // 열기 전에도 트리거 설명으로 낭독된다
    await waitFor(() => expect(folder).toHaveAccessibleDescription('폴더 목록을 불러오지 못했습니다'));
    await user.click(folder);
    expect(within(await screen.findByRole('listbox')).getByText('폴더 목록을 불러오지 못했습니다')).toBeInTheDocument();
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['전체 폴더']);
    // 쿼리 목록 실패와 섞이지 않는다
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('폴더 목록 403 은 권한 문구로 보인다 (WD-990)', async () => {
    const { user } = renderList([
      http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json({ message: 'forbidden' }, { status: 403 })),
      ...queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 3)),
    ]);
    await screen.findByText('저장 쿼리 1');
    const folder = screen.getByRole('combobox', { name: '폴더 필터' });
    await waitFor(() => expect(folder).toHaveAccessibleDescription('폴더 목록을 볼 권한이 없습니다'));
    await user.click(folder);
    expect(within(await screen.findByRole('listbox')).getByText('폴더 목록을 볼 권한이 없습니다')).toBeInTheDocument();
    expect(screen.queryByText('폴더 목록을 불러오지 못했습니다')).not.toBeInTheDocument();
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['전체 폴더']);
  });

  it('폴더 실패 안내 status 는 실패 전부터 빈 채로 있다가 글자만 바뀐다 — 같은 노드라야 낭독된다 (WD-990 리뷰 후속)', async () => {
    const gate = createGate();
    renderList([
      http.get(`${API}/analytics/queries/folders`, async () => {
        await gate.promise;
        return HttpResponse.json({ message: 'forbidden' }, { status: 403 });
      }),
      ...queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 3)),
    ]);
    await screen.findByText('저장 쿼리 1');
    const status = document.getElementById('query-folder-error')!;
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveTextContent(/^$/);
    status.setAttribute('data-wd990-mark', 'kept');

    gate.release();
    await waitFor(() => expect(status).toHaveTextContent('폴더 목록을 볼 권한이 없습니다'));
    // 노드를 갈아 끼우지 않고 글자만 바뀌었다
    expect(document.getElementById('query-folder-error')).toBe(status);
    expect(status).toHaveAttribute('data-wd990-mark', 'kept');
    expect(screen.getByRole('combobox', { name: '폴더 필터' })).toHaveAccessibleDescription('폴더 목록을 볼 권한이 없습니다');
  });
});

describe('쿼리 삭제 — 함께 삭제되는 항목 안내 (WD-86)', () => {
  type User = ReturnType<typeof renderList>['user'];
  /** 첫 행 삭제 창을 연다 — 영향 범위 조회를 기다리지 않는다 */
  async function openDialog(user: User) {
    await screen.findByText('저장 쿼리 1');
    await user.click(screen.getAllByRole('button', { name: / 삭제$/ })[0]);
    return screen.findByRole('alertdialog');
  }
  const confirmButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: '삭제' });

  it('연결된 차트·위젯이 있으면 빨간 상자에 차트·위젯·대시보드를 보이고, 확인하면 DELETE 를 호출한다', async () => {
    const impact = captureRequests('GET', '/analytics/queries/1/delete-impact', () =>
      createDeleteImpact({
        charts: [{ id: 10, name: '지역별 매출' }, { id: 11, name: '월 추이' }],
        hiddenChartCount: 1,
        widgetCount: 3,
        dashboards: [{ id: 20, name: '영업 현황' }, { id: 21, name: '경영 요약' }],
      }),
    );
    const del = captureRequests('DELETE', '/analytics/queries/1');
    const { user } = renderList([impact.handler, del.handler, ...queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 2))]);
    await screen.findByText('저장 쿼리 1');
    // 목록 진입만으로는 영향 범위를 조회하지 않는다 — 창을 열 때 해당 쿼리만 조회한다
    await expectNoRequest(impact.calls);
    const dialog = await openDialog(user);
    await waitFor(() => expect(impact.calls).toHaveLength(1));
    expect(impact.calls[0].url.pathname).toBe('/api/v1/analytics/queries/1/delete-impact');

    const box = await within(dialog).findByTestId('delete-impact');
    expect(within(box).getByText('함께 삭제되는 항목')).toBeInTheDocument();
    // 볼 수 있는 이름은 나열하고, 볼 수 없는 차트는 개수만 보인다
    const items = within(box).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('이 쿼리로 만든 차트 3개 (지역별 매출, 월 추이, 볼 수 없는 차트 1개)');
    expect(items[1]).toHaveTextContent('그 차트를 쓰는 대시보드 위젯 3개 (대시보드 2곳: 영업 현황, 경영 요약)');

    await user.click(confirmButton(dialog));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/analytics/queries/1');
  });

  it('연결된 것이 없으면 안내 상자 없이 일반 확인 창을 보인다', async () => {
    const { user } = renderList(queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 2)));
    const dialog = await openDialog(user);
    expect(within(dialog).getByText(/정말 삭제하시겠습니까\? 이 작업은 되돌릴 수 없습니다\./)).toBeInTheDocument();
    // 조회가 끝나 삭제 버튼이 켜진 뒤에도 안내 상자·로딩 문구가 없어야 한다(로딩 상태와 구분)
    await waitFor(() => expect(confirmButton(dialog)).toBeEnabled());
    expect(within(dialog).queryByTestId('delete-impact')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('함께 삭제되는 항목을 확인하는 중…')).not.toBeInTheDocument();
  });

  it('영향 범위를 확인하는 동안에는 삭제 버튼이 꺼져 있다', async () => {
    const gate = createGate();
    const { user } = renderList([
      http.get(`${API}/analytics/queries/1/delete-impact`, async () => {
        await gate.promise;
        return HttpResponse.json(createDeleteImpact({ widgetCount: 1, dashboards: [{ id: 20, name: '영업 현황' }] }));
      }),
      ...queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 2)),
    ]);
    const dialog = await openDialog(user);
    expect(await within(dialog).findByText('함께 삭제되는 항목을 확인하는 중…')).toBeInTheDocument();
    expect(confirmButton(dialog)).toBeDisabled();

    gate.release();
    expect(await within(dialog).findByTestId('delete-impact')).toBeInTheDocument();
    expect(confirmButton(dialog)).toBeEnabled();
  });

  it('창을 닫았다 다시 열면 이전 결과를 쓰지 않고 다시 확인하는 동안 삭제 버튼이 꺼져 있다', async () => {
    // 처음에는 「연결 없음」 — 다시 열 때 그 사이 생긴 연결을 확인하기 전에 옛 결과로 삭제가 켜지면 안 된다
    const { user } = renderList(queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 2)));
    const dialog = await openDialog(user);
    await waitFor(() => expect(confirmButton(dialog)).toBeEnabled());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    const gate = createGate();
    server.use(
      http.get(`${API}/analytics/queries/1/delete-impact`, async () => {
        await gate.promise;
        return HttpResponse.json(createDeleteImpact({ charts: [{ id: 10, name: '새 차트' }], widgetCount: 0 }));
      }),
    );
    const reopened = await openDialog(user);
    expect(await within(reopened).findByText('함께 삭제되는 항목을 확인하는 중…')).toBeInTheDocument();
    expect(confirmButton(reopened)).toBeDisabled();

    gate.release();
    await waitFor(() => expect(within(reopened).getByTestId('delete-impact')).toHaveTextContent('이 쿼리로 만든 차트 1개 (새 차트)'));
    expect(confirmButton(reopened)).toBeEnabled();
  });

  it('영향 범위 조회가 실패하면 함께 삭제될 수 있음을 알리고 삭제는 그대로 할 수 있다', async () => {
    const del = captureRequests('DELETE', '/analytics/queries/1');
    const { user } = renderList([
      http.get(`${API}/analytics/queries/1/delete-impact`, () => HttpResponse.json({ message: '오류' }, { status: 500 })),
      del.handler,
      ...queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 2)),
    ]);
    const dialog = await openDialog(user);
    const box = await within(dialog).findByTestId('delete-impact');
    // 실패를 「연결 없음」(상자 없음)으로 보이게 하지 않는다
    expect(within(box).getByText('함께 삭제되는 항목을 불러오지 못했습니다')).toBeInTheDocument();
    expect(box).toHaveTextContent('이 쿼리로 만든 차트와 그 차트를 쓰는 대시보드 위젯이 있다면 함께 삭제됩니다.');

    await user.click(confirmButton(dialog));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/analytics/queries/1');
  });

  // 삭제 버튼은 내 쿼리에만 있으므로 영향 조회 404 는 「남의 것」이 아니라 이미 지워진 쿼리다 (WD-1602)
  it('영향 조회가 404 면 이미 삭제된 항목이라고 알리고 삭제 버튼을 끈다', async () => {
    const del = captureRequests('DELETE', '/analytics/queries/1', () => HttpResponse.json({}, { status: 404 }));
    const { user } = renderList([
      http.get(`${API}/analytics/queries/1/delete-impact`, () => HttpResponse.json({}, { status: 404 })),
      del.handler,
      ...queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 2)),
    ]);
    const dialog = await openDialog(user);
    expect(await within(dialog).findByTestId('delete-not-owner')).toHaveTextContent('이미 삭제되었거나 찾을 수 없는 항목입니다.');
    // 서버 장애용 빨간 「함께 삭제될 수 있음」 경고와 구분된다
    expect(within(dialog).queryByTestId('delete-impact')).not.toBeInTheDocument();
    expect(confirmButton(dialog)).toBeDisabled();
    await expectNoRequest(del.calls);
    expect(del.calls).toHaveLength(0);
  });
  // 「영향 조회가 10초 안에 끝나지 않으면 조회 실패로 본다」는 axios timeout(XHR 네이티브 타이머)이라 happy-dom + MSW 에서
  // 응답 없는 요청이 끊기지 않아 거짓 통과·시간 초과가 난다 — E2E 에 @platform 으로 남겼다.
});

describe('쿼리 목록 — 「공유됨」 탭 빈 상태 (WD-1236)', () => {
  /** 공유됨 0건에서만 보이는 공유 조건 안내 줄 */
  const SHARED_HINT = '쿼리를 저장할 때 「공유 쿼리」를 켜면 여기에 표시됩니다.';

  it('공유됨 탭 0건이면 문구·안내·새 쿼리 만들기 — 안내는 같은 라이브 리전, 버튼은 리전 밖 (WD-1242)', async () => {
    const list = listCapture(LIST_API);
    const { user, location } = renderList([list.handler]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));

    const panel = await screen.findByRole('tabpanel');
    expect(await within(panel).findByText('공유된 쿼리가 없습니다.')).toBeInTheDocument();
    expect(within(panel).getByText(SHARED_HINT)).toBeInTheDocument();
    const status = screen.getAllByRole('status').find((el) => el.textContent?.includes('공유된 쿼리가 없습니다.'))!;
    expect(status).toHaveTextContent(SHARED_HINT);
    expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: '새 쿼리 만들기' })).toBeInTheDocument();
    expect(screen.queryByText('저장된 쿼리가 없습니다.')).not.toBeInTheDocument();
    expect(list.calls.at(-1)!.url.searchParams.get('sharedOnly')).toBe('true');

    // 빈 상태 버튼이 새 쿼리 작성 화면으로 이동한다
    await user.click(within(panel).getByRole('button', { name: '새 쿼리 만들기' }));
    expect(location()).toMatch(/\/analytics\/queries\/new$/);
  });

  it('내 쿼리 탭 0건에는 공유 안내가 끼지 않는다 — 시작 안내만 (WD-1582)', async () => {
    renderList([listCapture(LIST_API).handler]);
    expect(await screen.findByText('저장된 쿼리가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(SHARED_HINT)).not.toBeInTheDocument();
    // 부분 일치·부정 단언은 다른 리전을 잡아도 통과할 수 있어 낭독 글 전체가 문구와 같음을 단언한다
    const myStatus = screen.getAllByRole('status').find((el) => el.textContent?.includes('저장된 쿼리가 없습니다.'))!;
    // WD-1582: status 전체 글 = 제목 + 내 쿼리 설명(공유 안내는 끼지 않는다)
    expect(myStatus.textContent?.trim()).toBe('저장된 쿼리가 없습니다.새 쿼리를 만들어 시작하세요.');
    const buttons = screen.getAllByRole('button', { name: '새 쿼리 만들기' });
    expect(buttons.at(-1)).toBeInTheDocument();
  });

  it('공유됨 탭 검색·폴더 필터 0건이면 안내·버튼 없음', async () => {
    const { user } = renderList([
      listCapture(LIST_API).handler,
      http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json(['분석'])),
    ]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    const box = screen.getByPlaceholderText(SEARCH);
    await user.type(box, '없는쿼리');

    // 검색어가 디바운스로 반영되면 탭 문구 대신 「검색 결과 없음」 문구가 나온다
    expect(await screen.findByText('에 대한 결과가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(SHARED_HINT)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 쿼리 만들기' })).not.toBeInTheDocument();

    // 검색을 지우고 폴더 필터만 건 경우 — 폴더만 걸린 0건은 「공유됨」 탭에서도 폴더 맥락 문구(WD-1241)
    await user.clear(box);
    await pickFolder(user, '분석');
    expect(await screen.findByText("'분석' 폴더에 쿼리가 없습니다.")).toBeInTheDocument();
    expect(screen.queryByText('공유된 쿼리가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText(SHARED_HINT)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 쿼리 만들기' })).not.toBeInTheDocument();
  });

  it('공유됨 탭 조회 실패면 실패 안내', async () => {
    const { user } = renderList([
      http.get(`${API}/analytics/queries`, ({ request }) =>
        new URL(request.url).searchParams.get('sharedOnly') === 'true'
          ? HttpResponse.json({ message: '서버 오류' }, { status: 500 })
          : HttpResponse.json(createPageResponse([])),
      ),
    ]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    await expectTableErrorAlert('서버 오류', { action: '다시 시도' });
    expect(screen.queryByText('공유된 쿼리가 없습니다.')).not.toBeInTheDocument();
  });
});

/** 폴더가 걸린 조회만 0건, 폴더 없는 조회는 1건(폴더 「매출」) — 진입 뒤 폴더를 골라 0건이 되는 흐름 (WD-1241·WD-1582 공용) */
function folderEmptyList() {
  return captureRequests('GET', '/analytics/queries', ({ url }) =>
    createPageResponse(url.searchParams.get('folder') ? [] : [createSavedQueryListItem({ id: 1, folder: '매출' })]),
  );
}
const folderNamesHandler = http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json(['매출', '분석', '보고서']));

describe('쿼리 목록 — 폴더 필터 0건 빈 상태 (WD-1241)', () => {

  it('폴더만 걸려 0건이면 폴더 맥락 문구를 보인다 (WD-1241)', async () => {
    const list = folderEmptyList();
    const { user } = renderList([list.handler, folderNamesHandler]);
    await screen.findByText('테스트 쿼리');
    await pickFolder(user, '분석');
    // 폴더를 고르면 folder 파라미터를 실어 다시 부른다 — 그 응답(0건)이 폴더 문구로 그려진다
    await waitFor(() => expect(list.calls.at(-1)!.url.searchParams.get('folder')).toBe('분석'));

    expect(await screen.findByText("'분석' 폴더에 쿼리가 없습니다.")).toBeInTheDocument();
    expect(screen.queryByText('저장된 쿼리가 없습니다.')).not.toBeInTheDocument();
    // 머리말의 「새 쿼리 만들기」 와 구분하려고 표 안만 본다
    expect(within(screen.getByRole('table')).queryByRole('button', { name: '새 쿼리 만들기' })).not.toBeInTheDocument();

    await pickFolder(user, '보고서');
    expect(await screen.findByText("'보고서' 폴더에 쿼리가 없습니다.")).toBeInTheDocument();
  });

  it('「공유됨」 탭에서도 폴더만 걸린 0건은 같은 문구다 — sharedOnly·folder 를 싣고 검색어는 싣지 않는다 (WD-1241)', async () => {
    const list = folderEmptyList();
    const { user } = renderList([list.handler, folderNamesHandler]);
    await screen.findByText('테스트 쿼리');
    await user.click(screen.getByRole('tab', { name: '공유됨' }));
    await pickFolder(user, '분석');

    const sharedFolder = (c: { url: URL }) => c.url.searchParams.get('sharedOnly') === 'true' && c.url.searchParams.get('folder') === '분석';
    await waitFor(() => expect(list.calls.some(sharedFolder)).toBe(true));
    expect(list.calls.find(sharedFolder)!.url.searchParams.has('search')).toBe(false);
    expect(await screen.findByText("'분석' 폴더에 쿼리가 없습니다.")).toBeInTheDocument();
    expect(screen.queryByText('저장된 쿼리가 없습니다.')).not.toBeInTheDocument();
  });

  it('검색어와 폴더가 함께 걸린 0건은 검색 0건 안내다 — search·folder 를 싣고 sharedOnly 는 싣지 않는다 (WD-1241)', async () => {
    const list = folderEmptyList();
    const { user } = renderList([list.handler, folderNamesHandler]);
    await screen.findByText('테스트 쿼리');
    await pickFolder(user, '분석');
    await user.type(screen.getByPlaceholderText(SEARCH), '없음');

    const searchFolder = (c: { url: URL }) => c.url.searchParams.get('search') === '없음' && c.url.searchParams.get('folder') === '분석';
    await waitFor(() => expect(list.calls.some(searchFolder)).toBe(true));
    expect(list.calls.find(searchFolder)!.url.searchParams.has('sharedOnly')).toBe(false);

    expect(await screen.findByText("'없음'")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '검색 초기화' })).toBeInTheDocument();
    expect(screen.queryByText("'분석' 폴더에 쿼리가 없습니다.")).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).not.toBeInTheDocument();
  });

  it('폴더만 걸린 0건의 「필터 초기화」는 폴더를 풀어 폴더 없는 목록을 다시 조회한다 (WD-1241, 초점 이동은 E2E)', async () => {
    const list = folderEmptyList();
    const { user } = renderList([list.handler, folderNamesHandler]);
    await screen.findByText('테스트 쿼리');
    await pickFolder(user, '분석');
    expect(await screen.findByText("'분석' 폴더에 쿼리가 없습니다.")).toBeInTheDocument();

    // 폴더 없는 첫 조회 캐시(staleTime 30초)를 만료시켜 초기화 뒤 새 요청이 나가게 시계(Date)만 앞당긴다 — 앱 캐시 설정은 건드리지 않는다
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 31_000);
      const before = list.calls.length;
      await user.click(screen.getByRole('button', { name: '필터 초기화' }));
      await waitFor(() => expect(list.calls.length).toBeGreaterThan(before));
      expect(list.calls.slice(before).every((c) => c.url.searchParams.get('folder') === null)).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    await waitFor(() => expect(screen.queryByText("'분석' 폴더에 쿼리가 없습니다.")).not.toBeInTheDocument());
    expect(within(screen.getByRole('table')).getByText('테스트 쿼리')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '폴더 필터' })).toHaveTextContent('전체 폴더');
  });

  it('필터가 하나도 없는 0건은 「새 쿼리 만들기」만 있고 「필터 초기화」는 없다 (WD-1241)', async () => {
    renderList([listCapture(LIST_API).handler, folderNamesHandler]);
    expect(await screen.findByText('저장된 쿼리가 없습니다.')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByRole('button', { name: '새 쿼리 만들기' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).not.toBeInTheDocument();
  });
});

/**
 * 빈 상태 4요소(아이콘·제목·설명·버튼)를 단언하고 status 가 든 td 를 돌려준다 (WD-1582).
 * 제목·설명은 같은 status 안, 아이콘은 status 밖 aria-hidden svg 1개, 버튼은 status 밖이어야 한다.
 * iconClass 는 설치된 lucide-react 가 붙이는 클래스다(FilterX 는 별칭이라 lucide-funnel-x, Share2 는 lucide-share2) — lucide 를 올려 클래스 이름이 바뀌면 함께 고친다.
 */
async function expectEmptyFourElements(title: string, description: string, iconClass: string): Promise<HTMLElement> {
  const titleNode = await screen.findByText(title, { exact: true });
  const descNode = await screen.findByText(description, { exact: true });
  const status = titleNode.closest('[role="status"]') as HTMLElement;
  expect(status).not.toBeNull();
  await waitFor(() => expect(status).not.toHaveAttribute('aria-hidden', 'true'));
  expect(within(status).getByText(description, { exact: true })).toBe(descNode);
  expect(titleNode).toHaveClass('font-medium');
  expect(titleNode).not.toBe(descNode);
  const cell = status.closest('td') as HTMLElement;
  // 버튼 안의 장식 아이콘(＋ 등)은 빈 상태 아이콘이 아니므로 뺀다
  const icons = Array.from(cell.querySelectorAll('svg[aria-hidden="true"]')).filter((el) => !el.closest('button'));
  expect(icons).toHaveLength(1);
  expect(icons[0]).toHaveClass(iconClass);
  expect(status.contains(icons[0])).toBe(false);
  expect(within(status).queryByRole('button')).not.toBeInTheDocument();
  return cell;
}

describe('쿼리 목록 — 빈 상태 4요소 (WD-1582)', () => {
  it('내 쿼리 0건 → FileText·제목·설명·「새 쿼리 만들기」', async () => {
    renderList([listCapture(LIST_API).handler]);
    const cell = await expectEmptyFourElements('저장된 쿼리가 없습니다.', '새 쿼리를 만들어 시작하세요.', 'lucide-file-text');
    expect(within(cell).getByRole('button', { name: '새 쿼리 만들기' })).toBeInTheDocument();
  });

  it('공유됨 0건 → Share2·제목·공유 안내·「새 쿼리 만들기」', async () => {
    const { user } = renderList([listCapture(LIST_API).handler]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    const cell = await expectEmptyFourElements('공유된 쿼리가 없습니다.', '쿼리를 저장할 때 「공유 쿼리」를 켜면 여기에 표시됩니다.', 'lucide-share2');
    expect(within(cell).getByRole('button', { name: '새 쿼리 만들기' })).toBeInTheDocument();
  });

  it("폴더만 걸린 0건 → FilterX·「'분석' 폴더에 쿼리가 없습니다.」·「다른 폴더를 골라 보세요.」·「필터 초기화」", async () => {
    const { user } = renderList([folderEmptyList().handler, folderNamesHandler]);
    await screen.findByText('테스트 쿼리');
    await pickFolder(user, '분석');
    const cell = await expectEmptyFourElements("'분석' 폴더에 쿼리가 없습니다.", '다른 폴더를 골라 보세요.', 'lucide-funnel-x');
    expect(within(cell).getByRole('button', { name: '필터 초기화' })).toBeInTheDocument();
    expect(within(cell).queryByRole('button', { name: '새 쿼리 만들기' })).not.toBeInTheDocument();
  });

  it('공유됨 탭에서 폴더만 걸린 0건도 폴더 갈래 — 공유 안내 없음', async () => {
    const { user } = renderList([folderEmptyList().handler, folderNamesHandler]);
    await screen.findByText('테스트 쿼리');
    await user.click(screen.getByRole('tab', { name: '공유됨' }));
    await pickFolder(user, '분석');
    const cell = await expectEmptyFourElements("'분석' 폴더에 쿼리가 없습니다.", '다른 폴더를 골라 보세요.', 'lucide-funnel-x');
    expect(within(cell).getByRole('button', { name: '필터 초기화' })).toBeInTheDocument();
    expect(screen.queryByText('쿼리를 저장할 때 「공유 쿼리」를 켜면 여기에 표시됩니다.')).not.toBeInTheDocument();
  });

  it('검색 0건은 SearchX 하나 — 설명 없음', async () => {
    const { user } = renderList([listCapture(LIST_API).handler]);
    await user.type(await screen.findByPlaceholderText(SEARCH), '없는쿼리');
    const text = await screen.findByText('에 대한 결과가 없습니다.');
    const cell = text.closest('td') as HTMLElement;
    const icons = cell.querySelectorAll('svg[aria-hidden="true"]');
    expect(icons).toHaveLength(1);
    expect(icons[0]).toHaveClass('lucide-search-x');
    expect(screen.queryByText('새 쿼리를 만들어 시작하세요.')).not.toBeInTheDocument();
    expect(within(cell).getByRole('button', { name: '검색 초기화' })).toBeInTheDocument();
  });
});

/**
 * 탭 aria-controls → tabpanel 연결 (WD-514) — e2e/pages/tabs-aria-controls.spec.ts 의 「쿼리 목록」 중 클릭 전환 부분(방향키·Tab 이동은 E2E @input 에 남음) 을 옮긴 것이다.
 * 선택된 탭은 존재하는 role=tabpanel 을 가리키고, 그 패널의 aria-labelledby 는 탭의 id 여야 한다.
 */
describe('쿼리 목록 — 탭 aria-controls (WD-514)', () => {
  it('필터 탭을 눌러 바꿔도 선택 탭이 목록 패널을 가리킨다', async () => {
    const { user } = renderList(queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 3)));
    const mine = await screen.findByRole('tab', { name: '내 쿼리' });
    expectSelectedTabControlsPanel(mine);
    // 목록 표가 그 탭 패널 안에 있다
    expect(within(screen.getByRole('tabpanel')).getByRole('table', { name: '저장된 쿼리 목록' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '공유됨' }));
    expectSelectedTabControlsPanel(screen.getByRole('tab', { name: '공유됨' }));
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    // 필터 패널은 Tab 정지가 아니다 — tabindex=-1 (이후 Tab 이 바로 검색 입력으로 가게)
    expect(screen.getByRole('tabpanel')).toHaveAttribute('tabindex', '-1');
  });
});

/**
 * 다른 세션의 변경 반영 (WD-1602) — 목록이 60초마다 다시 불러와지고, 다른 곳에서 지워진 쿼리의 행 동작(실행·삭제)은 404 안내와 함께 목록을 바로잡는다.
 * 이름은 받침 없는 「알파」·「베타」로 두어 조사가 「를」로 정해진다(eulReul).
 */
describe('쿼리 목록 — 다른 세션 변경 반영 (WD-1602)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const ALPHA = createSavedQueryListItem({ id: 2, name: '알파' });
  const BETA = createSavedQueryListItem({ id: 1, name: '베타' });
  const GONE_TOAST = '쿼리 "알파"를 찾을 수 없습니다. 삭제되었거나 공유가 해제되어 목록을 새로 고쳤습니다.';

  /** 목록 GET 응답을 호출 순서대로 돌려주는 핸들러 — 마지막 응답은 이후 호출에 계속 쓴다 */
  function sequencedList(responses: unknown[]) {
    let index = 0;
    return captureRequests('GET', '/analytics/queries', () => responses[Math.min(index++, responses.length - 1)]);
  }

  it('실행: 다른 곳에서 지워진 쿼리면 404 안내 토스트를 띄우고 목록을 다시 불러와 그 행이 사라진다', async () => {
    const list = sequencedList([createPageResponse([ALPHA, BETA]), createPageResponse([BETA])]);
    const run = captureRequests('POST', '/analytics/queries/2/execute', () =>
      HttpResponse.json(apiErrorBody(404, '저장 쿼리를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'), { status: 404 }),
    );
    const { user, location } = renderList([run.handler, list.handler, deleteImpact()]);
    const row = (await screen.findByText('알파')).closest('tr') as HTMLElement;

    await user.click(within(row).getByRole('button', { name: '알파 실행' }));

    await findToast(GONE_TOAST);
    await waitFor(() => expect(screen.queryByText('알파')).not.toBeInTheDocument());
    expect(screen.getByText('베타')).toBeInTheDocument();
    expect(list.calls.length).toBeGreaterThanOrEqual(2);
    // 서버 원문(「저장 쿼리를 찾을 수 없습니다…」)이 아닌 이 화면의 안내이고, 편집기로 이동하지 않는다
    expect(location()).toBe(LIST);
  });

  it('삭제: 이미 지워진 쿼리면 같은 404 안내를 띄우고 행이 사라지며 「삭제되었습니다」 성공 토스트는 없다', async () => {
    const list = sequencedList([createPageResponse([ALPHA, BETA]), createPageResponse([BETA])]);
    const del = captureRequests('DELETE', '/analytics/queries/2', () =>
      HttpResponse.json(apiErrorBody(404, '저장 쿼리를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'), { status: 404 }),
    );
    const { user } = renderList([del.handler, list.handler, deleteImpact()]);
    const row = (await screen.findByText('알파')).closest('tr') as HTMLElement;

    await user.click(within(row).getByRole('button', { name: / 삭제$/ }));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    await findToast(GONE_TOAST);
    await waitFor(() => expect(screen.queryByText('알파')).not.toBeInTheDocument());
    expect(screen.getByText('베타')).toBeInTheDocument();
    expect(del.calls).toHaveLength(1);
    expect(screen.queryByText(/삭제되었습니다\./)).not.toBeInTheDocument();
  });

  it('삭제: 둘째 쪽의 유일한 행이 이미 지워졌으면 404 안내 뒤 「결과 없음」 대신 첫째 쪽 행을 보인다', async () => {
    // WD-1602: 404 라 재조회가 없는 쪽을 가리켜도, 성공 삭제와 똑같이 쪽을 앞으로 보정해야 한다(#549)
    const firstPage = Array.from({ length: 10 }, (_, i) => createSavedQueryListItem({ id: i + 10, name: `테스트 쿼리 ${i + 1}` }));
    let gone = false;
    const del = captureRequests('DELETE', '/analytics/queries/2', () => {
      gone = true;
      return HttpResponse.json(apiErrorBody(404, '저장 쿼리를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'), { status: 404 });
    });
    const { user } = renderList([
      del.handler,
      http.get(`${API}/analytics/queries`, ({ request }) => {
        const p = new URL(request.url).searchParams.get('page') ?? '0';
        if (gone) return HttpResponse.json(createPageResponse(firstPage, { page: 0, totalElements: 10, totalPages: 1 }));
        return HttpResponse.json(
          p === '1'
            ? createPageResponse([ALPHA], { page: 1, totalElements: 11, totalPages: 2 })
            : createPageResponse(firstPage, { page: 0, totalElements: 11, totalPages: 2 }),
        );
      }),
      deleteImpact(),
    ]);
    await screen.findByText('테스트 쿼리 1', { exact: true });
    await user.click(screen.getByRole('button', { name: '2 페이지' }));
    const row = (await screen.findByText('알파')).closest('tr') as HTMLElement;

    await user.click(within(row).getByRole('button', { name: / 삭제$/ }));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    await findToast(GONE_TOAST);
    expect(await screen.findByText('테스트 쿼리 1', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('저장된 쿼리가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText('알파')).not.toBeInTheDocument();
  });

  it('삭제: 창을 열 때 영향 범위 조회가 404 면 「본인 것 아님」 대신 지워진 쿼리 안내를 띄우고 목록을 바로잡는다', async () => {
    // WD-1602: 삭제 버튼은 내 쿼리에만 있으므로 영향 범위 404 는 다른 곳에서 이미 지워졌다는 뜻이다
    const list = sequencedList([createPageResponse([ALPHA, BETA]), createPageResponse([BETA])]);
    const del = captureRequests('DELETE', '/analytics/queries/2');
    const { user } = renderList([
      del.handler,
      list.handler,
      http.get(`${API}/analytics/queries/2/delete-impact`, () =>
        HttpResponse.json(apiErrorBody(404, '저장 쿼리를 찾을 수 없습니다.'), { status: 404 }),
      ),
    ]);
    const row = (await screen.findByText('알파')).closest('tr') as HTMLElement;

    await user.click(within(row).getByRole('button', { name: / 삭제$/ }));

    await findToast(GONE_TOAST);
    await waitFor(() => expect(screen.queryByText('알파')).not.toBeInTheDocument());
    expect(screen.getByText('베타')).toBeInTheDocument();
    expect(screen.queryByText('본인이 만든 항목만 삭제할 수 있습니다.')).not.toBeInTheDocument();
    expect(del.calls).toHaveLength(0);
  });

  it('폴링: 「워크스페이스 전체」 탭에서는 보이지 않는 내 쿼리 목록을 다시 불러오지 않는다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const list = sequencedList([createPageResponse([ALPHA])]);
    const { user } = renderList(
      [list.handler, http.get(`${API}/analytics/admin/queries`, () => HttpResponse.json([]))],
      ANALYTICS_ADMIN_PERMISSIONS,
    );
    await screen.findByText('알파');
    await user.click(await screen.findByRole('tab', { name: '워크스페이스 전체' }));
    await screen.findByRole('table', { name: '워크스페이스 전체 쿼리' });
    const before = list.calls.length;

    await vi.advanceTimersByTimeAsync(SAVED_QUERY_LIST_POLL_MS * 2);

    expect(list.calls.length).toBe(before);
  });

  it('실행: 404 가 아닌 오류는 목록을 다시 불러오지 않고 기존 실패 안내를 그대로 보인다', async () => {
    const list = sequencedList([createPageResponse([ALPHA, BETA])]);
    const run = captureRequests('POST', '/analytics/queries/2/execute', () =>
      HttpResponse.json(apiErrorBody(500, '실행 중 오류'), { status: 500 }),
    );
    const { user } = renderList([run.handler, list.handler, deleteImpact()]);
    const row = (await screen.findByText('알파')).closest('tr') as HTMLElement;
    const before = list.calls.length;

    await user.click(within(row).getByRole('button', { name: '알파 실행' }));

    await findToast('실행 중 오류');
    expect(screen.queryByText(GONE_TOAST)).not.toBeInTheDocument();
    await expectNoRequest(list.calls);
    expect(list.calls).toHaveLength(before);
    expect(screen.getByText('알파')).toBeInTheDocument();
  });

  it('폴링: 60초 뒤 다른 세션이 만든 쿼리가 나타나고, 재조회 동안 기존 행은 흐려지거나 비활성화되지 않는다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const NEW = createSavedQueryListItem({ id: 3, name: '새쿼리' });
    const gate = createGate();
    let calls = 0;
    renderList([
      http.get(`${API}/analytics/queries`, async () => {
        calls += 1;
        // 둘째 응답은 게이트가 열릴 때까지 붙잡아 「재조회 중」 화면을 볼 수 있게 한다
        if (calls === 2) await gate.promise;
        return HttpResponse.json(createPageResponse(calls === 1 ? [ALPHA] : [NEW, ALPHA]));
      }),
      deleteImpact(),
    ]);
    expect(await screen.findByText('알파')).toBeInTheDocument();
    expect(calls).toBe(1);

    // WD-1602: shouldAdvanceTime 이라 실시간도 가짜 시계를 흘리므로, 경계(59초)가 아닌 절반 지점에서 「아직」을 확인해 여유를 둔다
    await vi.advanceTimersByTimeAsync(SAVED_QUERY_LIST_POLL_MS / 2);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(SAVED_QUERY_LIST_POLL_MS / 2);
    await waitFor(() => expect(calls).toBe(2));

    // 재조회 중: 행은 그대로 보이고 표는 흐려지지 않으며(aria-busy·opacity-60 없음) tbody 는 inert 가 아니고 스켈레톤 행도 없다
    const table = screen.getByRole('table', { name: '저장된 쿼리 목록' });
    expect(screen.getByText('알파')).toBeInTheDocument();
    expect(table).not.toHaveAttribute('aria-busy');
    expect(table.className).not.toContain('opacity-60');
    expect(table.querySelector('tbody')).not.toHaveAttribute('inert');
    expect(table.querySelector('[class*="animate-pulse"]')).toBeNull();

    gate.release();
    expect(await screen.findByText('새쿼리')).toBeInTheDocument();
    expect(screen.getByText('알파')).toBeInTheDocument();
  });

  it('폴링: 보고 있던 마지막 쪽이 다른 세션의 삭제로 비면 빈 쪽 안내 대신 앞 쪽 행이 보인다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const firstPage = Array.from({ length: 10 }, (_, i) => createSavedQueryListItem({ id: i + 1, name: `테스트 쿼리 ${i + 1}` }));
    const last = createSavedQueryListItem({ id: 11, name: '테스트 쿼리 11' });
    let shrunk = false;
    const { user } = renderList([
      http.get(`${API}/analytics/queries`, ({ request }) => {
        const p = new URL(request.url).searchParams.get('page') ?? '0';
        if (!shrunk) {
          return HttpResponse.json(
            p === '1'
              ? createPageResponse([last], { page: 1, totalElements: 11, totalPages: 2 })
              : createPageResponse(firstPage, { page: 0, totalElements: 11, totalPages: 2 }),
          );
        }
        return HttpResponse.json(
          p === '1'
            ? createPageResponse([], { page: 1, totalElements: 10, totalPages: 1 })
            : createPageResponse(firstPage, { page: 0, totalElements: 10, totalPages: 1 }),
        );
      }),
      deleteImpact(),
    ]);
    await screen.findByText('테스트 쿼리 1', { exact: true });
    await user.click(screen.getByRole('button', { name: '2 페이지' }));
    await screen.findByText('테스트 쿼리 11');

    shrunk = true;
    await vi.advanceTimersByTimeAsync(SAVED_QUERY_LIST_POLL_MS);

    expect(await screen.findByText('테스트 쿼리 1', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('저장된 쿼리가 없습니다.')).not.toBeInTheDocument();
  });
});

describe('쿼리 목록 — 행 삭제 버튼 이름 (WD-1639)', () => {
  it('행 삭제 버튼 이름에 항목 이름이 들어간다 (WD-1639)', async () => {
    renderList(queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 2)));
    expect(await screen.findByRole('button', { name: '저장 쿼리 1 삭제' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장 쿼리 2 삭제' })).toBeInTheDocument();
    // 맨 「삭제」 이름의 행 버튼은 없다 — 전체 일치 질의라 확인 창 없이 0 이어야 한다
    expect(screen.queryAllByRole('button', { name: '삭제' })).toHaveLength(0);
  });
});

describe('쿼리 목록 — 행 실행·편집 버튼 이름 (WD-1647)', () => {
  it('행 실행·편집 버튼 접근 이름에 항목 이름이 들어가 행마다 다르다 (WD-1647)', async () => {
    renderList(queryListHandlers(numberedItems(createSavedQueryListItem, '저장 쿼리', 2)));
    const first = await screen.findByRole('row', { name: /저장 쿼리 1/ });
    const second = screen.getByRole('row', { name: /저장 쿼리 2/ });
    for (const action of ['실행', '편집']) {
      expect(within(first).getByRole('button', { name: `저장 쿼리 1 ${action}` })).toBeInTheDocument();
      expect(within(second).getByRole('button', { name: `저장 쿼리 2 ${action}` })).toBeInTheDocument();
    }
    // 맨 「실행」·「편집」 이름의 행 버튼은 없다 — 전체 일치 질의
    expect(screen.queryAllByRole('button', { name: '실행' })).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: '편집' })).toHaveLength(0);
  });
});
