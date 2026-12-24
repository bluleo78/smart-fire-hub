/**
 * 차트 목록 화면 vitest (WD-1437) — E2E chart-list.spec.ts 에서 happy-dom 으로 옮길 수 있는 시험을 옮겼다.
 * 옮기지 않은 것(E2E 에 판정 태그로 남음): 첫 화면 대표 흐름(@wiring), 초점 이동·복원·키보드 탐색·더블클릭(@input), 폭·최소 크기·포커스 링 여백(@layout).
 * 검색어가 search 로 한 번만 나가는 시험은 analyticsListShared.test.tsx(세 목록 공통)가 이미 단언해 옮기지 않고 지웠다.
 * 화면이 늘 부르는 부가 조회(내 권한·폴더 목록·삭제 영향 범위)는 analyticsTest.test-helpers 의 핸들러가 깐다.
 *
 * 아래 첫 describe 는 먼저 있던 시험 — 오류 행 검색 초기화 (WD-1422) — E2E chart-list.spec.ts 의 같은 제목 시험을 happy-dom + MSW 로 옮긴 것.
 * 판정(「테스트 종류 판정」WD-1429): URL 상태·실패 상태·문구 → 새 테스트 기본인 vitest.
 * 흐름은 E2E 와 같다 — 목록 500 으로 진입해 오류 행이 뜨고 → 검색어를 넣으면 오류 행에 「검색 초기화」가 생기고 →
 * 누르면 검색어·쪽이 풀리며 성공 응답으로 다시 조회해 행이 보인다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CHART_LIST_POLL_MS } from '@/hooks/queries/useAnalytics';
import { renderScreen } from '@/test/renderScreen';
import { expectSelectedTabControlsPanel } from '@/test/screenAssertions';
import { pressTabThenReturnFocus } from '@/test/tabPress';

import { createChartListItem, createDeleteImpact } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { advance, fakeIntervals } from '../pipeline/pipelineTest.test-helpers';
import {
  API,
  captureRequests,
  chartListHandlers,
  deleteImpactHandler,
  expectNoRequest,
  expectTableErrorAlert,
  listCapture,
  listOutcome,
  numberedItems,
  renderAnalytics,
} from './analyticsTest.test-helpers';
import ChartListPage from './ChartListPage';

const SEARCH_PLACEHOLDER = '차트 검색...';

/** 내 권한 조회 — E2E authenticated fixture 와 같은 빈 목록(워크스페이스 전체 탭 없음). 화면이 읽는 유일한 부가 조회다 */
const permissionsHandler = http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([]));

/** 목록 API 경로 — 공용 listCapture·listOutcome 에 넘긴다 */
const LIST_API = '/analytics/charts';

describe('차트 목록 — 오류 행 검색 초기화 (WD-1422)', () => {
  it('검색이 걸린 오류 행의 「검색 초기화」를 누르면 검색이 풀리고 목록이 다시 조회된다', async () => {
    const list = listOutcome(LIST_API);
    const { user } = renderScreen(<ChartListPage />, {
      path: '/analytics/charts',
      handlers: [list.handler, permissionsHandler],
    });

    // 첫 조회 500 — 오류 행(alert)이 뜬다. 아직 검색어가 없어 초기화 버튼은 없다
    expect(await screen.findByRole('alert')).toHaveTextContent('서버 오류');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();

    // 검색어가 걸리면 오류 행에 초기화가 붙는다 — 검색어만으로 목록이 비면 갇히지 않게 (WD-1422 반려 지적 ④)
    await user.type(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), '검색어');
    const reset = await screen.findByRole('button', { name: '검색 초기화' }, { timeout: 5_000 });

    // 걸린 검색어는 목록 요청에도 실렸다 — 주소(q=) 단언은 검색어를 URL 에 안 써서 늘 통과하므로(리뷰 후속 ②) API 로 실려 갔는지로 잡는다
    await expect.poll(() => list.seen.some((url) => new URL(url).searchParams.get('search') === '검색어'), { timeout: 5_000 }).toBe(true);

    // 누르기 전에 다음 응답을 성공으로 바꿔 둔다 — 재조회 없이는 성공 행이 나올 수 없다
    list.setOutcome({ status: 200, body: createPageResponse([createChartListItem({ id: 1, name: '복구 차트' })]) });
    await user.click(reset);

    // 검색이 풀렸고 성공 응답을 받아 오류 행 대신 행이 보인다
    expect(await screen.findByText('복구 차트', { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveValue('');
    // 초기화 뒤 재조회는 검색어 없이 간다 — 이 목록은 검색어를 component 상태로 두므로 주소는 처음부터 쿼리를 갖지 않고,
    // 주소 단언은 늘 통과한다(리뷰 후속 ②). 「필터/검색 → API 파라미터 검증」대로 마지막 요청 파라미터로 확인한다(리뷰 후속 ③)
    const afterReset = new URL(list.seen.at(-1) ?? '');
    expect(afterReset.searchParams.has('search')).toBe(false);
    expect(afterReset.searchParams.get('page')).toBe('0');
  });
});

const LIST = '/analytics/charts';

/** 차트 목록 화면을 그린다 — 시험 핸들러가 base 보다 먼저 매칭된다 */
function renderList(handlers: Parameters<typeof renderAnalytics>[1]['handlers']) {
  return renderAnalytics(<ChartListPage />, { path: LIST, handlers });
}

describe('차트 목록 — 표시·탭·이동', () => {
  it('빈 목록이면 빈 상태 문구를 보인다', async () => {
    renderList([listCapture(LIST_API).handler]);
    expect(await screen.findByText('차트가 없습니다.')).toBeInTheDocument();
  });

  it('「내 차트」·「공유됨」 탭이 보인다', async () => {
    renderList(chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2)));
    expect(await screen.findByRole('tab', { name: '내 차트' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '공유됨' })).toBeInTheDocument();
  });

  it('막대(BAR) 차트는 「막대 차트」 뱃지로 보인다', async () => {
    renderList(chartListHandlers([createChartListItem({ id: 1, name: '막대 차트', chartType: 'BAR' })]));
    const row = await screen.findByRole('row', { name: /막대 차트/ });
    const badges = Array.from(row.querySelectorAll('[data-slot="badge"]'));
    expect(badges.map((b) => b.textContent)).toEqual(['막대 차트']);
    // 쿼리 이름 칸도 같은 행에 보인다
    expect(within(row).getByText('테스트 쿼리')).toBeInTheDocument();
  });

  it('상속 이름·모르는 차트 타입은 함수가 아니라 타입 키 그대로 뱃지에 쓴다 (WD-831)', async () => {
    // 서버가 돌려준 chartType 이 'constructor'·'SANKEY' 처럼 표에 없는 값이어도 목록이 깨지지 않아야 한다
    renderList(
      chartListHandlers([
        createChartListItem({ id: 1, name: '상속 이름 차트', chartType: 'constructor' as unknown as 'BAR' }),
        createChartListItem({ id: 2, name: '모르는 타입 차트', chartType: 'SANKEY' as unknown as 'BAR' }),
      ]),
    );
    const first = await screen.findByRole('row', { name: /상속 이름 차트/ });
    expect(first.querySelector('[data-slot="badge"]')).toHaveTextContent(/^constructor$/);
    const second = screen.getByRole('row', { name: /모르는 타입 차트/ });
    expect(second.querySelector('[data-slot="badge"]')).toHaveTextContent(/^SANKEY$/);
    // Object.prototype.constructor 함수 소스가 화면에 새어 나오지 않는다
    expect(screen.queryByText('[native code]')).not.toBeInTheDocument();
  });

  it('「새 차트」 버튼은 차트 빌더 새 차트 주소로 이동한다', async () => {
    const { user, location } = renderList(chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 1)));
    await screen.findByText('테스트 차트 1');
    await user.click(screen.getByRole('button', { name: '새 차트' }));
    expect(location()).toBe('/analytics/charts/new');
  });

  it('「내 차트」 탭은 mineOnly=true 만, 「공유됨」 탭은 sharedOnly=true 만 API 에 전달된다 (WD-328)', async () => {
    const list = listCapture(LIST_API);
    const { user } = renderList([list.handler]);
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(0));
    // 기본(「내 차트」): mineOnly=true, sharedOnly 없음 — 필터 없이 부르면 서버가 남의 공유 차트까지 섞어 준다
    expect(list.calls[0].url.searchParams.get('mineOnly')).toBe('true');
    expect(list.calls[0].url.searchParams.get('sharedOnly')).toBeNull();

    const before = list.calls.length;
    await user.click(screen.getByRole('tab', { name: '공유됨' }));
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(before));
    // 「공유됨」: sharedOnly=true, mineOnly 없음 — 내 공유 차트도 포함되는 기존 동작 유지
    const last = list.calls.at(-1)!.url.searchParams;
    expect(last.get('sharedOnly')).toBe('true');
    expect(last.get('mineOnly')).toBeNull();
  });

  it('남이 공유한 차트: 이름 링크가 상세로 가는 유일한 길이다 — href 가 맞고 행은 키보드 대상이 아니며 편집 버튼이 없다 (WD-933, Tab·Enter 는 E2E)', async () => {
    const { user } = renderList([
      listCapture(LIST_API, [createChartListItem({ id: 7, name: '남의 공유 차트', createdBy: 999, isShared: true })]).handler,
    ]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));

    const link = await screen.findByRole('link', { name: '남의 공유 차트' });
    expect(link).toHaveAttribute('href', '/analytics/charts/7');
    const row = screen.getByRole('row', { name: /남의 공유 차트/ });
    expect(row).not.toHaveAttribute('role');
    expect(row).not.toHaveAttribute('tabindex');
    // 이 시험의 전제 — 남의 공유 항목 행에는 편집 버튼이 없다(작성자 행에서만 그려진다)
    expect(within(row).queryByRole('button', { name: / 편집$/ })).not.toBeInTheDocument();
  });

  it('이름 링크 클릭은 한 번만 이동한다 — 뒤로 가면 목록이고, 다른 칸 클릭은 행 경로로 간다 (WD-933)', async () => {
    const { user, location } = renderList(chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2)));
    await user.click(await screen.findByRole('link', { name: '테스트 차트 1' }));
    expect(location()).toMatch(/\/analytics\/charts\/1$/);

    // 링크 클릭이 행 onClick 으로 번져 두 번 push 되면 한 번 뒤로로는 목록에 못 온다
    window.history.back();
    await waitFor(() => expect(location()).toMatch(/\/analytics\/charts$/));

    // 링크 밖 칸(타입)을 누르면 행 경로로 상세에 간다
    await user.click(within(screen.getAllByRole('row')[1]).getAllByRole('cell')[1]);
    expect(location()).toMatch(/\/analytics\/charts\/1$/);
  });
});

describe('차트 목록 — 삭제', () => {
  /** 첫 행 삭제 확인 창을 열고, 영향 범위 조회가 끝나 확인 버튼이 켜질 때까지 기다려 창을 돌려준다 */
  async function openFirstDelete(user: ReturnType<typeof renderList>['user']) {
    await screen.findByText('테스트 차트 1');
    await user.click(screen.getAllByRole('button', { name: / 삭제$/ })[0]);
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    return dialog;
  }

  it('삭제 확인 창에서 「삭제」를 누르면 DELETE 가 그 차트 주소로 나간다', async () => {
    const del = captureRequests('DELETE', '/analytics/charts/1');
    const { user } = renderList([del.handler, ...chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2))]);
    const dialog = await openFirstDelete(user);
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/analytics/charts/1');
  });

  it('삭제 확인 창의 배경을 눌러도 상세로 이동하지 않고 창은 남으며 DELETE 는 없다 (WD-943)', async () => {
    const del = captureRequests('DELETE', '/analytics/charts/1');
    const { user, location } = renderList([del.handler, ...chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2))]);
    const dialog = await openFirstDelete(user);
    const listUrl = location();
    // 배경(overlay)의 click 은 포털이어도 React 트리를 따라 행으로 번진다 — 번짐이 막혔는지 본다
    const overlay = document.querySelector('[data-slot="alert-dialog-overlay"]');
    expect(overlay, '배경 요소가 있어야 한다').not.toBeNull();
    await user.pointer({ keys: '[MouseLeft]', target: overlay! });
    expect(dialog).toBeInTheDocument();
    expect(location()).toBe(listUrl);

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toBe(listUrl);
    await expectNoRequest(del.calls);
    expect(del.calls).toHaveLength(0);
  });

  it('취소로 닫았다 다시 연 확인 창에서도 삭제할 수 있다 — 한 번만 확인 가드는 창을 열 때마다 초기화된다 (WD-507)', async () => {
    const del = captureRequests('DELETE', '/analytics/charts/1');
    const { user } = renderList([del.handler, ...chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2))]);
    let dialog = await openFirstDelete(user);
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    dialog = await openFirstDelete(user);
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    expect(await screen.findByText(/차트 "테스트 차트 1".*삭제되었습니다/)).toBeInTheDocument();
    await expectNoRequest(del.calls);
    expect(del.calls.map((c) => c.url.pathname)).toEqual(['/api/v1/analytics/charts/1']);
  });

  // 「확인 창의 삭제를 더블클릭해도 DELETE 는 한 번」(WD-507)은 happy-dom 의 user.dblClick 이 가드(OnceAlertDialogAction)를 빼도 통과해
  // 거짓 통과가 되므로 옮기지 않고 E2E 에 @input 으로 남겼다.

  it('마지막 쪽의 유일한 항목을 지우면 이전 쪽으로 돌아가 남은 항목을 보인다 (#549)', async () => {
    // 총 11건 → size=10 기준 2쪽. 삭제 뒤 쪽을 보정하지 않으면 없는 page=1 을 다시 요청해 「결과 없음」으로 오표시된다
    const firstPage = numberedItems(createChartListItem, '테스트 차트', 10);
    const last = createChartListItem({ id: 11, name: '테스트 차트 11' });
    let deleted = false;
    const { user } = renderList([
      http.get(`${API}/analytics/charts`, ({ request }) => {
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
      http.delete(`${API}/analytics/charts/11`, () => HttpResponse.json({})),
      deleteImpactHandler(),
    ]);
    await screen.findByText('테스트 차트 1', { exact: true });
    await user.click(screen.getByRole('button', { name: '2 페이지' }));
    await screen.findByText('테스트 차트 11');

    await user.click(screen.getByRole('button', { name: / 삭제$/ }));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    deleted = true;
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('테스트 차트 1', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('테스트 차트 10', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('차트가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '2 페이지' })).not.toBeInTheDocument();
  });
});

describe('차트 목록 — 「공유됨」 탭 빈 상태 (WD-1215)', () => {
  /** 공유됨 0건에서만 보이는 공유 조건 안내 줄 */
  const SHARED_HINT = '차트를 저장할 때 「공유 차트」를 켜면 여기에 표시됩니다.';

  it('공유됨 탭 0건이면 「공유된 차트가 없습니다.」 — 내 차트 문구는 없다', async () => {
    const { user } = renderList([listCapture(LIST_API).handler]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    const panel = await screen.findByRole('tabpanel');
    expect(await within(panel).findByText('공유된 차트가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('차트가 없습니다.', { exact: true })).not.toBeInTheDocument();
  });

  it('공유됨 탭에 차트가 있으면 빈 상태 문구가 없다', async () => {
    const { user } = renderList(chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2)));
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    expect(await screen.findByRole('row', { name: /테스트 차트 1/ })).toBeInTheDocument();
    expect(screen.queryByText('공유된 차트가 없습니다.')).not.toBeInTheDocument();
  });

  it('공유됨 탭 목록 조회 실패면 빈 상태 문구 대신 실패 안내', async () => {
    const { user } = renderList([
      http.get(`${API}/analytics/charts`, ({ request }) =>
        new URL(request.url).searchParams.get('sharedOnly') === 'true'
          ? HttpResponse.json({ message: '서버 오류' }, { status: 500 })
          : HttpResponse.json(createPageResponse([])),
      ),
    ]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    await expectTableErrorAlert('서버 오류', { action: '다시 시도' });
    expect(screen.queryByText('공유된 차트가 없습니다.')).not.toBeInTheDocument();
  });

  it('공유됨 탭 0건이면 공유 조건 안내(같은 라이브 리전, 버튼은 리전 밖)와 「새 차트 만들기」 — 누르면 새 차트로 간다 (WD-1242)', async () => {
    const { user, location } = renderList([listCapture(LIST_API).handler]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));

    expect(await screen.findByText(SHARED_HINT)).toBeInTheDocument();
    const status = screen.getAllByRole('status').find((el) => el.textContent?.includes('공유된 차트가 없습니다.'))!;
    expect(status).toHaveTextContent(SHARED_HINT);
    expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    const create = screen.getByRole('button', { name: '새 차트 만들기' });
    await user.click(create);
    expect(location()).toMatch(/\/analytics\/charts\/new$/);
  });

  it('공유됨 탭 검색 0건이면 안내 줄이 없다', async () => {
    const { user } = renderList([listCapture(LIST_API).handler]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    await user.type(screen.getByPlaceholderText('차트 검색...'), '없는차트');

    expect(await screen.findByText('에 대한 결과가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(SHARED_HINT)).not.toBeInTheDocument();
  });

  it('공유됨에서 내 차트로 돌아오면 원래 빈 상태 — 공유 안내가 끼지 않는다 (WD-1242)', async () => {
    const { user } = renderList([listCapture(LIST_API).handler]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    expect(await screen.findByText(SHARED_HINT)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '내 차트' }));

    expect(await screen.findByText('차트가 없습니다.', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(SHARED_HINT)).not.toBeInTheDocument();
    // 부분 일치·부정 단언은 다른 리전을 잡아도 통과할 수 있어 낭독 글 전체가 문구와 같음을 단언한다
    // WD-1583: 내 차트 빈 상태에 설명이 더해졌으므로 같은 리전의 낭독 글은 제목 + 설명이다
    const myStatus = screen.getAllByRole('status').find((el) => el.textContent?.trim().startsWith('차트가 없습니다.'))!;
    expect(myStatus.textContent?.trim()).toBe('차트가 없습니다.새 차트를 만들어 시작하세요.');
  });
});

describe('차트 목록 — 첫 사용 빈 상태 4요소 (WD-1583)', () => {
  const MY_HINT = '새 차트를 만들어 시작하세요.';
  const SHARED_HINT = '차트를 저장할 때 「공유 차트」를 켜면 여기에 표시됩니다.';

  /** 제목으로 시작하는 빈 상태 라이브 리전 — 「공유된 차트가 없습니다.」도 「차트가 없습니다.」를 품어 부분 일치 대신 앞에서부터 맞춘다 */
  function findStatus(title: string) {
    return screen.getAllByRole('status').find((el) => el.textContent?.trim().startsWith(title))!;
  }

  /**
   * 리전이 든 빈 상태 셀에 장식 아이콘이 정확히 하나이고 그것이 iconClass 인지 단언한다.
   * 버튼 안 아이콘(「새 차트 만들기」의 + 등)은 빈 상태 요소가 아니라 뺀다.
   */
  function expectSingleEmptyIcon(inside: HTMLElement, iconClass: string) {
    const cell = inside.closest('[data-slot="table-visible-content"]') as HTMLElement;
    const icons = Array.from(cell.querySelectorAll('svg[aria-hidden="true"]')).filter((el) => !el.closest('button'));
    expect(icons).toHaveLength(1);
    expect(icons[0]).toHaveClass(iconClass);
  }

  it('내 차트 0건이면 BarChart2 아이콘·굵은 제목·설명이 있고 아이콘·버튼은 status 밖이다', async () => {
    renderList([listCapture(LIST_API).handler]);
    const title = await screen.findByText('차트가 없습니다.', { exact: true });
    const status = findStatus('차트가 없습니다.');
    expect(status).toHaveTextContent(MY_HINT);
    expect(title).toHaveClass('font-medium');
    expect(status.querySelector('svg')).toBeNull();
    expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    expectSingleEmptyIcon(status, 'lucide-chart-no-axes-column');
    expect(screen.getByRole('button', { name: '새 차트 만들기' })).toBeInTheDocument();
  });

  it('공유됨 0건이면 Share2 아이콘·굵은 제목·공유 안내가 있고 내 차트 설명은 없다', async () => {
    const { user } = renderList([listCapture(LIST_API).handler]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    const title = await screen.findByText('공유된 차트가 없습니다.', { exact: true });
    const status = findStatus('공유된 차트가 없습니다.');
    expect(status).toHaveTextContent(SHARED_HINT);
    expect(status).not.toHaveTextContent(MY_HINT);
    expect(title).toHaveClass('font-medium');
    expect(status.querySelector('svg')).toBeNull();
    expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    expectSingleEmptyIcon(status, 'lucide-share-2');
    expect(screen.getByRole('button', { name: '새 차트 만들기' })).toBeInTheDocument();
  });

  it('공유됨에서 내 차트로 돌아오면 BarChart2 와 내 차트 설명으로 바뀐다', async () => {
    const { user } = renderList([listCapture(LIST_API).handler]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    await screen.findByText(SHARED_HINT);
    await user.click(screen.getByRole('tab', { name: '내 차트' }));
    await screen.findByText(MY_HINT);
    expectSingleEmptyIcon(findStatus('차트가 없습니다.'), 'lucide-chart-no-axes-column');
    expect(screen.queryByText(SHARED_HINT)).not.toBeInTheDocument();
  });

  it('검색 0건이면 SearchX 하나만 있고 빈 상태 아이콘·설명은 없다', async () => {
    const { user } = renderList([listCapture(LIST_API).handler]);
    await screen.findByText(MY_HINT);
    await user.type(screen.getByPlaceholderText('차트 검색...'), '없는차트');
    const msg = await screen.findByText('에 대한 결과가 없습니다.');
    expectSingleEmptyIcon(msg, 'lucide-search-x');
    expect(screen.queryByText(MY_HINT)).not.toBeInTheDocument();
  });
});

describe('차트 목록 — 조회 실패 (WD-978·WD-987)', () => {
  it('목록 조회가 실패하면 빈 목록 대신 실패 안내를 보인다 — 「새 차트 만들기」도 없다 (WD-978)', async () => {
    renderList([http.get(`${API}/analytics/charts`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))]);
    await expectTableErrorAlert('서버 오류', { action: '다시 시도' });
    expect(screen.queryByText('차트가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 차트 만들기' })).not.toBeInTheDocument();
  });

  it('목록 조회가 403 이면 권한 없음 안내를 흐린 톤으로 보이고 다시 시도 버튼은 없다 (WD-978 리뷰 후속·WD-987)', async () => {
    renderList([http.get(`${API}/analytics/charts`, () => HttpResponse.json({ message: '권한이 없습니다' }, { status: 403 }))]);
    const msg = '차트 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';
    await expectTableErrorAlert(msg, { tone: 'muted' });
    expect(within(screen.getByRole('status')).getByText(msg)).toHaveClass('text-muted-foreground');
    expect(screen.queryByText('차트가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 차트 만들기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });
});

describe('차트 삭제 — 함께 삭제되는 항목 안내 (WD-86)', () => {
  type User = ReturnType<typeof renderList>['user'];
  /** 첫 행 삭제 창을 연다 — 영향 범위 조회를 기다리지 않는다 */
  async function openDialog(user: User) {
    await screen.findByText('테스트 차트 1');
    await user.click(screen.getAllByRole('button', { name: / 삭제$/ })[0]);
    return screen.findByRole('alertdialog');
  }
  const confirmButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: '삭제' });

  it('이 차트를 쓰는 대시보드 위젯이 있으면 빨간 상자에 위젯·대시보드를 보이고, 확인하면 DELETE 를 호출한다', async () => {
    const impact = captureRequests('GET', '/analytics/charts/1/delete-impact', () =>
      createDeleteImpact({ widgetCount: 2, dashboards: [{ id: 20, name: '영업 현황' }], hiddenDashboardCount: 1 }),
    );
    const del = captureRequests('DELETE', '/analytics/charts/1');
    const { user } = renderList([impact.handler, del.handler, ...chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2))]);
    const dialog = await openDialog(user);
    await waitFor(() => expect(impact.calls).toHaveLength(1));
    expect(impact.calls[0].url.pathname).toBe('/api/v1/analytics/charts/1/delete-impact');

    const box = await within(dialog).findByTestId('delete-impact');
    expect(within(box).getByText('함께 삭제되는 항목')).toBeInTheDocument();
    // 차트 삭제에는 「이 쿼리로 만든 차트」 줄이 없다. 볼 수 없는 대시보드는 개수만.
    const items = within(box).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0].textContent?.trim()).toBe(
      '이 차트를 쓰는 대시보드 위젯 2개 (대시보드 2곳: 영업 현황, 볼 수 없는 대시보드 1곳)',
    );

    await waitFor(() => expect(confirmButton(dialog)).toBeEnabled());
    await user.click(confirmButton(dialog));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/analytics/charts/1');
  });

  it('쓰는 대시보드가 없으면 안내 상자 없이 일반 확인 창을 보인다', async () => {
    const { user } = renderList(chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2)));
    const dialog = await openDialog(user);
    await waitFor(() => expect(confirmButton(dialog)).toBeEnabled());
    expect(within(dialog).queryByTestId('delete-impact')).not.toBeInTheDocument();
  });

  it('영향 범위 조회가 실패하면 위젯이 함께 삭제될 수 있음을 알리고 삭제는 그대로 할 수 있다', async () => {
    const del = captureRequests('DELETE', '/analytics/charts/1');
    const { user } = renderList([
      http.get(`${API}/analytics/charts/1/delete-impact`, () => HttpResponse.json({ message: '오류' }, { status: 500 })),
      del.handler,
      ...chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2)),
    ]);
    const dialog = await openDialog(user);
    const box = await within(dialog).findByTestId('delete-impact');
    // 실패를 「연결 없음」(상자 없음)으로 보이게 하지 않는다
    expect(within(box).getByText('함께 삭제되는 항목을 불러오지 못했습니다')).toBeInTheDocument();
    expect(box).toHaveTextContent('이 차트를 쓰는 대시보드 위젯이 있다면 함께 삭제됩니다.');

    await user.click(confirmButton(dialog));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/analytics/charts/1');
  });

  it('남의 공유 차트라 영향 조회가 404 면 본인 것만 지울 수 있다고 알리고 삭제 버튼을 끈다', async () => {
    const del = captureRequests('DELETE', '/analytics/charts/1');
    const { user } = renderList([
      http.get(`${API}/analytics/charts/1/delete-impact`, () => HttpResponse.json({}, { status: 404 })),
      del.handler,
      ...chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2)),
    ]);
    const dialog = await openDialog(user);
    expect((await within(dialog).findByTestId('delete-not-owner')).textContent?.trim()).toBe('본인이 만든 항목만 삭제할 수 있습니다.');
    expect(confirmButton(dialog)).toBeDisabled();
    await expectNoRequest(del.calls);
    expect(del.calls).toHaveLength(0);
  });
});

/**
 * 탭 aria-controls → tabpanel 연결 (WD-514) — e2e/pages/tabs-aria-controls.spec.ts 의 「차트 목록」 을 옮긴 것이다.
 * 선택된 탭은 존재하는 role=tabpanel 을 가리키고, 그 패널의 aria-labelledby 는 탭의 id 여야 한다.
 */
describe('차트 목록 — 탭 aria-controls (WD-514)', () => {
  it('필터 탭 전환 전후 모두 선택 탭이 목록 패널을 가리킨다', async () => {
    const { user } = renderList(chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2)));
    expectSelectedTabControlsPanel(await screen.findByRole('tab', { name: '내 차트' }));
    await user.click(screen.getByRole('tab', { name: '공유됨' }));
    expectSelectedTabControlsPanel(screen.getByRole('tab', { name: '공유됨' }));
    expect(within(screen.getByRole('tabpanel')).getByRole('table', { name: '차트 목록' })).toBeInTheDocument();
  });
});

/**
 * 차트 목록 — 다른 세션 변경 반영 (WD-1603): 목록을 연 채 다른 세션이 차트를 만들거나 지우면 60초 안팎에 행이 따라와야 한다.
 * 판정(「테스트 종류 판정」WD-1429): 캐시 갱신 → vitest. setInterval 만 가짜로 바꿔 주기를 앞당긴다.
 */
describe('차트 목록 — 다른 세션 변경 반영 (WD-1603)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('60초 뒤 다른 세션이 지운 차트 행은 사라지고 새로 만든 차트 행이 보인다', async () => {
    fakeIntervals();
    let items = [createChartListItem({ id: 1, name: '옛 차트' })];
    renderList([http.get(`${API}/analytics/charts`, () => HttpResponse.json(createPageResponse(items)))]);
    expect(await screen.findByRole('row', { name: /옛 차트/ })).toBeInTheDocument();

    // 다른 세션이 옛 차트를 지우고 새 차트를 만든 상황 — 응답만 바꾸고 주기를 한 번 진행한다
    items = [createChartListItem({ id: 2, name: '새 차트' })];
    await advance(CHART_LIST_POLL_MS);

    // 「새 차트」 는 머리말 버튼 이름과 같아 텍스트가 아니라 행으로 찾는다
    // 가짜 setInterval 아래라 testing-library waitFor/findBy 대신 vi.waitFor 로 기다린다(pipelineTest.test-helpers 주석)
    await vi.waitFor(() => expect(screen.getByRole('row', { name: /새 차트/ })).toBeInTheDocument(), { timeout: 5000 });
    expect(screen.queryByRole('row', { name: /옛 차트/ })).not.toBeInTheDocument();
  });

  it('2쪽을 보던 중 다른 세션의 삭제로 총 쪽 수가 1로 줄면 1쪽 행이 보인다', async () => {
    fakeIntervals();
    let total = 11;
    renderList([
      http.get(`${API}/analytics/charts`, ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page') ?? 0);
        const all = Array.from({ length: total }, (_, k) => createChartListItem({ id: k + 1, name: `목록 차트 ${k + 1}` }));
        const content = all.slice(page * 10, page * 10 + 10);
        return HttpResponse.json(createPageResponse(content, { page, totalElements: total }));
      }),
    ]);
    const user = userEvent.setup();
    await screen.findByRole('row', { name: /목록 차트 1\b/ });
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await screen.findByRole('row', { name: /목록 차트 11/ });

    // 다른 세션이 지워 1쪽이 꽉 찬 10건만 남았다 — 2쪽은 범위 밖이 된다
    total = 10;
    await advance(CHART_LIST_POLL_MS);

    await vi.waitFor(() => expect(screen.getByRole('row', { name: /목록 차트 1\b/ })).toBeInTheDocument(), { timeout: 5000 });
    expect(screen.queryByText('차트가 없습니다.')).not.toBeInTheDocument();
  });

  it('쪽 이동 때 옛 캐시의 작은 totalPages 가 있어도 새 응답이 그 쪽을 주면 그 쪽에 머문다', async () => {
    fakeIntervals();
    let total = 21;
    const { queryClient } = renderList([
      http.get(`${API}/analytics/charts`, ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page') ?? 0);
        const all = Array.from({ length: total }, (_, k) => createChartListItem({ id: k + 1, name: `목록 차트 ${k + 1}` }));
        const content = all.slice(page * 10, page * 10 + 10);
        return HttpResponse.json(createPageResponse(content, { page, totalElements: total }));
      }),
    ]);
    // 테스트 기본 staleTime(30초)이면 옛 캐시가 신선해 재요청이 없다 — 운영 기본(0)처럼 쪽 이동 때 재요청하게 한다
    queryClient.setDefaultOptions({ queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } });
    const user = userEvent.setup();
    await screen.findByRole('row', { name: /목록 차트 1\b/ });
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await screen.findByRole('row', { name: /목록 차트 11/ });
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await screen.findByRole('row', { name: /목록 차트 21/ });

    // 다른 세션이 지워 총 20건(2쪽) — 3쪽 쿼리가 빈 content·totalPages 2 로 캐시되고 2쪽으로 보정된다
    total = 20;
    await advance(CHART_LIST_POLL_MS);
    await vi.waitFor(() => expect(screen.getByRole('row', { name: /목록 차트 11/ })).toBeInTheDocument(), { timeout: 5000 });

    // 다른 세션이 다시 추가해 3쪽이 생겼다 — 「다음」 으로 3쪽에 가면 옛 캐시(totalPages 2)가 아니라 새 응답을 따라야 한다
    total = 21;
    await advance(CHART_LIST_POLL_MS);
    await vi.waitFor(() => expect(screen.getByRole('button', { name: '다음 페이지' })).toBeEnabled(), { timeout: 5000 });
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await vi.waitFor(() => expect(screen.getByRole('row', { name: /목록 차트 21/ })).toBeInTheDocument(), { timeout: 5000 });
  });

  it('삭제 확인창이 열려 있는 동안은 폴링이 멈춰 목록 GET 이 늘지 않고 창이 그대로 열려 있다', async () => {
    fakeIntervals();
    let gets = 0;
    renderList([
      http.get(`${API}/analytics/charts`, () => {
        gets += 1;
        return HttpResponse.json(createPageResponse([createChartListItem({ id: 1, name: '옛 차트' })]));
      }),
      deleteImpactHandler(),
    ]);
    const user = userEvent.setup();
    await screen.findByRole('row', { name: /옛 차트/ });
    await user.click(screen.getByRole('button', { name: / 삭제$/ }));
    await screen.findByRole('alertdialog');
    const before = gets;

    await advance(CHART_LIST_POLL_MS);
    await advance(CHART_LIST_POLL_MS);

    expect(gets).toBe(before);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('확인창이 열린 채 그 행이 목록에서 사라져도(창이 닫힘 알림 없이 언마운트) 폴링이 다시 돈다', async () => {
    fakeIntervals();
    let gets = 0;
    let items = [createChartListItem({ id: 1, name: '옛 차트' })];
    const { queryClient } = renderList([
      http.get(`${API}/analytics/charts`, () => {
        gets += 1;
        return HttpResponse.json(createPageResponse(items));
      }),
      deleteImpactHandler(),
    ]);
    const user = userEvent.setup();
    await screen.findByRole('row', { name: /옛 차트/ });
    await user.click(screen.getByRole('button', { name: / 삭제$/ }));
    await screen.findByRole('alertdialog');

    // 창이 열린 채 같은 탭의 다른 변경이 목록을 무효화했고, 그 행은 이미 목록에서 빠졌다 — 행과 함께 창이 언마운트된다
    items = [createChartListItem({ id: 2, name: '새 차트' })];
    await queryClient.invalidateQueries({ queryKey: ['analytics'] });
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(), { timeout: 5000 });
    const before = gets;

    // 폴링이 멈춘 채 남지 않았다면 주기가 지나면 목록 GET 이 다시 나간다
    await advance(CHART_LIST_POLL_MS);
    await vi.waitFor(() => expect(gets).toBeGreaterThan(before), { timeout: 5000 });
  });
});

describe('차트 목록 — 행 삭제 버튼 이름 (WD-1639)', () => {
  it('행 삭제 버튼 이름에 항목 이름이 들어간다 (WD-1639)', async () => {
    renderList(chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2)));
    expect(await screen.findByRole('button', { name: '테스트 차트 1 삭제' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '테스트 차트 2 삭제' })).toBeInTheDocument();
    // 맨 「삭제」 이름의 행 버튼은 없다 — 전체 일치 질의라 확인 창 없이 0 이어야 한다
    expect(screen.queryAllByRole('button', { name: '삭제' })).toHaveLength(0);
  });
});

describe('차트 목록 — 행 편집 버튼 이름 (WD-1647)', () => {
  it('행 편집 버튼 접근 이름에 항목 이름이 들어가 행마다 다르다 (WD-1647)', async () => {
    renderList(chartListHandlers(numberedItems(createChartListItem, '테스트 차트', 2)));
    const first = await screen.findByRole('row', { name: /테스트 차트 1/ });
    const second = screen.getByRole('row', { name: /테스트 차트 2/ });
    expect(within(first).getByRole('button', { name: '테스트 차트 1 편집' })).toBeInTheDocument();
    expect(within(second).getByRole('button', { name: '테스트 차트 2 편집' })).toBeInTheDocument();
    // 맨 「편집」 이름의 행 버튼은 없다 — 전체 일치 질의
    expect(screen.queryAllByRole('button', { name: '편집' })).toHaveLength(0);
  });
});

describe('차트 목록 — 탭 초점 가드 (WD-1902)', () => {
  it('토스트가 되돌린 초점이 누른 탭을 되돌리지 않는다 (WD-1902)', async () => {
    renderList(chartListHandlers());
    const mine = await screen.findByRole('tab', { name: '내 차트' });
    const shared = screen.getByRole('tab', { name: '공유됨' });
    pressTabThenReturnFocus(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), shared, mine);
    expect(shared).toHaveAttribute('aria-selected', 'true');
    expect(shared).toHaveFocus();
  });
});
