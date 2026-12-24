/**
 * 대시보드 목록 화면 — 오류 행 검색 초기화 (WD-1422) — E2E dashboard-list.spec.ts 의 같은 제목 시험을 happy-dom + MSW 로 옮긴 것.
 * 판정(「테스트 종류 판정」WD-1429): URL 상태·실패 상태·문구 → 새 테스트 기본인 vitest.
 *
 * 아래 두 번째 묶음부터는 WD-1437 로 E2E dashboard-list·dashboard-name-hint 에서 옮긴 시험이다.
 * 옮기지 않은 것(E2E 에 판정 태그로 남음): 첫 화면 대표 흐름(@wiring), 생성·삭제 확인 창 더블클릭 연타·첫 실패 오류의 초점 닿는 순간·재시도 뒤 초점(@input),
 * 키보드 Tab·Enter 이동(@input), 닫힌 삭제 창 래퍼의 상자 크기·말줄임·히트 영역·폭 넘침·포커스 링 여백(@layout).
 * 검색어가 search 로 한 번만 나가는 시험은 analyticsListShared.test.tsx(세 목록 공통)가 이미 단언해 옮기지 않고 지웠다.
 * 흐름은 E2E 와 같다 — 목록 500 으로 진입해 오류 행이 뜨고 → 검색어를 넣으면 오류 행에 「검색 초기화」가 생기고 →
 * 누르면 검색어·쪽이 풀리며 성공 응답으로 다시 조회해 행이 보인다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { authHandlers, shellHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';
import { expectSelectedTabControlsPanel } from '@/test/screenAssertions';
import { pressTabThenReturnFocus } from '@/test/tabPress';

import { createDashboard, createDashboardListItem } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import {
  API,
  captureRequests,
  dashboardListHandlers,
  deleteImpactHandler,
  expectNoRequest,
  expectNoToast,
  expectTableErrorAlert,
  fill,
  findToast,
  listCapture,
  listOutcome,
  numberedItems,
  openSettings,
  renderAnalytics,
  type UserEvent,
} from './analyticsTest.test-helpers';
import DashboardListPage from './DashboardListPage';

const SEARCH_PLACEHOLDER = '대시보드 검색...';

/** 내 권한 조회 — E2E authenticated fixture 와 같은 빈 목록(워크스페이스 전체 탭 없음). 화면이 읽는 유일한 부가 조회다 */
const permissionsHandler = http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([]));

/** 목록 API 경로 — 공용 listCapture·listOutcome 에 넘긴다 */
const LIST_API = '/analytics/dashboards';

describe('대시보드 목록 — 오류 행 검색 초기화 (WD-1422)', () => {
  it('검색이 걸린 오류 행의 「검색 초기화」를 누르면 검색이 풀리고 목록이 다시 조회된다', async () => {
    const list = listOutcome(LIST_API);
    const { user } = renderScreen(<DashboardListPage />, {
      path: '/analytics/dashboards',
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
    list.setOutcome({
      status: 200,
      body: createPageResponse([createDashboardListItem({ id: 1, name: '복구 대시보드' })]),
    });
    await user.click(reset);

    // 검색이 풀렸고 성공 응답을 받아 오류 행 대신 행이 보인다
    expect(await screen.findByText('복구 대시보드', { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveValue('');
    // 초기화 뒤 재조회는 검색어 없이 간다 — 주소(q=) 단언은 늘 통과한다(리뷰 후속 ②).
    // 「필터/검색 → API 파라미터 검증」대로 마지막 요청 파라미터로 확인한다(리뷰 후속 ③)
    const afterReset = new URL(list.seen.at(-1) ?? '');
    expect(afterReset.searchParams.has('search')).toBe(false);
    expect(afterReset.searchParams.get('page')).toBe('0');
  });
});

/**
 * 홈 「만들기」 진입 — `?new=1` 로 들어오면 만들기 대화상자를 바로 연다 (WD-1505).
 * 홈 빈 상태의 「만들기」가 목록만 열어 한 번 더 눌러야 하던 문제 — 누른 자리에서 바로 만들기가 떠야 한다.
 */
describe('대시보드 목록 — ?new=1 로 만들기 대화상자 열기 (WD-1505)', () => {
  /** 목록은 셸 기본 응답(빈 목록) — 이 시험은 대화상자와 주소만 본다 */
  const handlers = [...authHandlers(), ...shellHandlers];

  // 다른 쿼리 파라미터는 그대로 두고 new 만 지운다
  it.each([
    ['/analytics/dashboards?new=1', '/analytics/dashboards'],
    ['/analytics/dashboards?new=1&tab=x', '/analytics/dashboards?tab=x'],
  ])('%s 로 들어오면 만들기 대화상자가 열리고 주소는 %s 가 된다', async (path, expected) => {
    const { location } = renderScreen(<DashboardListPage />, { path, handlers });

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await waitFor(() => expect(location()).toBe(expected));
  });

  it('new 값이 1 이 아니면(?new=0) 열지도 지우지도 않는다', async () => {
    const { location } = renderScreen(<DashboardListPage />, {
      path: '/analytics/dashboards?new=0',
      handlers,
    });

    // 목록(빈 상태)이 뜰 때까지 기다린 뒤에도 대화상자가 없고 주소는 그대로다
    expect((await screen.findAllByRole('button', { name: '새 대시보드 만들기' })).length).toBeGreaterThan(0);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(location()).toBe('/analytics/dashboards?new=0');
  });

  it('열린 대화상자를 취소로 닫으면 다시 열리지 않는다', async () => {
    const { user, location } = renderScreen(<DashboardListPage />, {
      path: '/analytics/dashboards?new=1',
      handlers,
    });

    const dialog = await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(location()).toBe('/analytics/dashboards');
  });
});

// ───────────────────────── WD-1437: E2E dashboard-list·dashboard-name-hint 에서 옮긴 시험 ─────────────────────────

const LIST = '/analytics/dashboards';
const NAME_FIELD = '이름';
const REFRESH_LABEL = '자동 새로고침 (초)';
const HINT = '5~86400초(24시간) 사이의 정수. 비워 두면 수동 새로고침';
const ERR_MIN = '자동 새로고침은 5 이상의 정수(초)로 입력해 주세요.';
const ERR_MAX = '자동 새로고침은 86400초(24시간) 이하로 입력해 주세요.';
/** 공유 영향 조회 — 설정 창이 열 때 부르며 이 묶음의 관심사가 아니라 「영향 없음」으로 답한다 */
const NO_SHARE_IMPACT = { privateChartCount: 0, privateQueryCount: 0, sharedChartCount: 0, sharedQueryCount: 0 };

/** 대시보드 목록 화면을 그린다 — 시험 핸들러가 base(권한·폴더)보다 먼저 매칭된다 */
function renderList(handlers: Parameters<typeof renderAnalytics>[1]['handlers']) {
  return renderAnalytics(<DashboardListPage />, { path: LIST, handlers });
}

/** 설정 창이 열 때 부르는 부가 조회 — 상세(버전 갱신용)와 공유 영향 */
function settingsExtras(item: ReturnType<typeof createDashboardListItem>) {
  return [
    http.get(`${API}/analytics/dashboards/${item.id}`, () => HttpResponse.json(createDashboard({ ...item, widgets: [] }))),
    http.get(`${API}/analytics/dashboards/${item.id}/share-impact`, () => HttpResponse.json(NO_SHARE_IMPACT)),
  ];
}

/** 창 안 요소(id)의 글자 — 없으면 null. 오류·안내 문구를 정확히 비교한다 */
function textOf(root: HTMLElement, selector: string): string | null {
  return root.querySelector(selector)?.textContent ?? null;
}

/** 「새 대시보드」 창을 연다 */
async function openCreate(user: UserEvent) {
  await user.click(await screen.findByRole('button', { name: '새 대시보드' }));
  return screen.findByRole('dialog');
}

describe('대시보드 목록 — 표시 (WD-1437)', () => {
  it('빈 목록이면 빈 상태 문구를 보인다', async () => {
    renderList(dashboardListHandlers([]));
    expect(await screen.findByText('대시보드가 없습니다.')).toBeInTheDocument();
  });

  it('「내 대시보드」·「공유됨」 탭이 보인다', async () => {
    renderList(dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 2)));
    expect(await screen.findByRole('tab', { name: '내 대시보드' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '공유됨' })).toBeInTheDocument();
  });

  it('공유 대시보드에는 「공유」 뱃지가, 자동 갱신이 켜진 대시보드에는 「30초」 뱃지가 보인다', async () => {
    renderList(
      dashboardListHandlers([
        createDashboardListItem({ id: 1, name: '공유 대시보드', isShared: true }),
        createDashboardListItem({ id: 2, name: '자동갱신 대시보드', autoRefreshSeconds: 30 }),
      ]),
    );
    const shared = await screen.findByRole('row', { name: /공유 대시보드/ });
    expect(Array.from(shared.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent)).toEqual(['공유']);
    const auto = screen.getByRole('row', { name: /자동갱신 대시보드/ });
    expect(Array.from(auto.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent)).toContain('30초');
  });

  it('「내 대시보드」 탭은 mineOnly=true 만, 「공유됨」 탭은 sharedOnly=true 만 API 에 전달된다 (WD-328)', async () => {
    const list = listCapture(LIST_API);
    const { user } = renderList([list.handler]);
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(0));
    // 기본(「내 대시보드」): mineOnly=true, sharedOnly 없음 — 필터 없이 부르면 서버가 남의 공유 대시보드까지 섞어 준다
    expect(list.calls[0].url.searchParams.get('mineOnly')).toBe('true');
    expect(list.calls[0].url.searchParams.get('sharedOnly')).toBeNull();

    const before = list.calls.length;
    await user.click(screen.getByRole('tab', { name: '공유됨' }));
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(before));
    // 「공유됨」: sharedOnly=true, mineOnly 없음 — 내 공유 대시보드도 포함되는 기존 동작 유지
    const last = list.calls.at(-1)!.url.searchParams;
    expect(last.get('sharedOnly')).toBe('true');
    expect(last.get('mineOnly')).toBeNull();
  });

  it('남이 공유한 대시보드: 이름 링크가 상세로 가는 유일한 길이다 — href 가 맞고 행은 키보드 대상이 아니며 편집 버튼이 없다 (WD-933, Tab·Enter 는 E2E)', async () => {
    const { user } = renderList([
      listCapture(LIST_API, [createDashboardListItem({ id: 7, name: '남의 공유 대시보드', createdBy: 999, isShared: true })]).handler,
    ]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));

    const link = await screen.findByRole('link', { name: '남의 공유 대시보드' });
    expect(link).toHaveAttribute('href', '/analytics/dashboards/7');
    const row = screen.getByRole('row', { name: /남의 공유 대시보드/ });
    expect(row).not.toHaveAttribute('role');
    expect(row).not.toHaveAttribute('tabindex');
    // 이 시험의 전제 — 남의 공유 항목 행에는 편집 버튼이 없다(작성자 행에서만 그려진다)
    expect(within(row).queryByRole('button', { name: / 편집$/ })).not.toBeInTheDocument();
  });

  it('이름 링크 클릭은 한 번만 이동한다 — 뒤로 가면 목록이고, 다른 칸 클릭은 행 경로로 간다 (WD-933)', async () => {
    const { user, location } = renderList(dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 2)));
    await user.click(await screen.findByRole('link', { name: '테스트 대시보드 1' }));
    expect(location()).toMatch(/\/analytics\/dashboards\/1$/);

    // 링크 클릭이 행 onClick 으로 번져 두 번 push 되면 한 번 뒤로로는 목록에 못 온다
    window.history.back();
    await waitFor(() => expect(location()).toMatch(/\/analytics\/dashboards$/));

    // 링크 밖 칸(위젯 수)을 누르면 행 경로로 상세에 간다
    await user.click(within(screen.getAllByRole('row')[1]).getAllByRole('cell')[1]);
    expect(location()).toMatch(/\/analytics\/dashboards\/1$/);
  });

  it('남의 대시보드 줄은 편집·설정·삭제가 없고 내 줄은 있다 — 줄 클릭 보기는 그대로 (WD-196)', async () => {
    const { user, location } = renderList(
      dashboardListHandlers([
        createDashboardListItem({ id: 1, name: '내 대시보드' }),
        createDashboardListItem({ id: 2, name: '남의 대시보드', isShared: true, createdBy: 999, createdByName: '작성자B' }),
      ]),
    );
    const mine = await screen.findByRole('row', { name: /내 대시보드/ });
    const others = screen.getByRole('row', { name: /남의 대시보드/ });
    // 행 버튼 이름은 「<이름> 편집·설정·삭제」(WD-1647·WD-1639)라 끝 낱말로 찾는다
    for (const name of [/ 편집$/, / 설정$/, / 삭제$/]) {
      expect(within(mine).getAllByRole('button', { name })).toHaveLength(1);
      expect(within(others).queryByRole('button', { name })).not.toBeInTheDocument();
    }
    // 이름은 링크라(WD-933) 행 이동은 이름 밖 칸으로 본다
    await user.click(within(others).getAllByRole('cell')[1]);
    expect(location()).toBe('/analytics/dashboards/2');
  });
});

describe('대시보드 목록 — 만들기 (WD-1437)', () => {
  it('「새 대시보드」를 누르면 만들기 창이 열리고 이름·설명 칸이 있으며, 만들기는 이름을 payload 로 POST 한다', async () => {
    const post = captureRequests('POST', '/analytics/dashboards', () => createDashboard({ id: 10, name: '테스트 대시보드' }));
    const { user } = renderList([post.handler, ...dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 2))]);
    const dialog = await openCreate(user);
    expect(within(dialog).getByRole('heading', { name: '새 대시보드' })).toBeInTheDocument();
    // 설명 칸은 서버 상한(2,000자)에서 입력을 막는다 (WD-425)
    expect(within(dialog).getByLabelText('설명')).toHaveAttribute('maxlength', '2000');

    await fill(user, within(dialog).getByRole('textbox', { name: NAME_FIELD }), '테스트 대시보드');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ name: '테스트 대시보드' });
  });

  it.each([
    ['폭 없는 문자(U+200B)', '​', '​대시보드', 'WD-1114'],
    ['한글 채움 문자(U+3164)', 'ㅤ', 'aㅤ', 'WD-1124'],
  ])('이름이 %s 만이면 만들기 버튼이 꺼지고, 보이는 글자가 섞이면 켜진다 (%s)', async (_label, invisible, mixed) => {
    const { user } = renderList(dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 1)));
    const dialog = await openCreate(user);
    const input = within(dialog).getByRole('textbox', { name: NAME_FIELD });
    await fill(user, input, invisible);
    expect(within(dialog).getByRole('button', { name: '만들기' })).toBeDisabled();
    await fill(user, input, mixed);
    expect(within(dialog).getByRole('button', { name: '만들기' })).toBeEnabled();
  });

  it('새 대시보드 — 이름이 비면 안내가 보이고 칸에 이어지며, 이름을 쓰면 안내와 연결이 풀린다 (WD-1213)', async () => {
    const { user } = renderList(dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 1)));
    const dialog = await openCreate(user);
    const input = dialog.querySelector('#dash-name') as HTMLElement;
    const createBtn = within(dialog).getByRole('button', { name: '만들기' });

    expect(textOf(dialog, '#dash-name-hint')).toBe('이름을 입력하면 만들 수 있습니다.');
    expect(input.getAttribute('aria-describedby')).toMatch(/dash-name-hint/);
    expect(createBtn).toBeDisabled();

    await fill(user, input, '​');
    expect(textOf(dialog, '#dash-name-hint')).toBe('이름을 입력하면 만들 수 있습니다.');
    expect(createBtn).toBeDisabled();

    await fill(user, input, '새 이름');
    expect(dialog.querySelector('#dash-name-hint')).toBeNull();
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(createBtn).toBeEnabled();
  });

  it('새 대시보드 — 409 뒤 오류만 보이고(안내 없음), 이름을 지우면 다시 안내가 돌아온다 (WD-1213·WD-824)', async () => {
    const post = captureRequests('POST', '/analytics/dashboards', () =>
      HttpResponse.json(
        { status: 409, error: 'Conflict', code: 'DUPLICATE_NAME', message: '이미 있는 대시보드 이름입니다. 다른 이름을 입력하세요.' },
        { status: 409 },
      ),
    );
    const { user } = renderList([post.handler, ...dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 1))]);
    const dialog = await openCreate(user);
    const input = dialog.querySelector('#dash-name') as HTMLElement;

    await fill(user, input, '겹치는 이름');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(dialog.querySelector('#dash-name-error')).not.toBeNull());
    expect(dialog.querySelector('#dash-name-hint')).toBeNull();
    expect(input).toHaveAttribute('aria-describedby', 'dash-name-error');

    await fill(user, input, '');
    await waitFor(() => expect(dialog.querySelector('#dash-name-error')).toBeNull());
    expect(dialog.querySelector('#dash-name-hint')).not.toBeNull();
  });

  it('공개 대시보드 스위치를 켜기 전에는 공유 안내가 없고, 켜면 함께 공개된다는 안내가 보인다 (WD-325)', async () => {
    const { user } = renderList(dashboardListHandlers([]));
    const dialog = await openCreate(user);
    expect(within(dialog).queryByTestId('dashboard-share-notice')).not.toBeInTheDocument();
    await user.click(within(dialog).getByLabelText('공개 대시보드'));
    expect(within(dialog).getByTestId('dashboard-share-notice').textContent).toBe(
      '이 대시보드에 넣는 내 차트·저장 쿼리도 함께 공개됩니다.',
    );
  });
});

describe('대시보드 목록 — 삭제 (WD-1437)', () => {
  /** 첫 행 삭제 확인 창을 열고, 영향 범위 조회가 끝나 확인 버튼이 켜질 때까지 기다려 창을 돌려준다 */
  async function openFirstDelete(user: UserEvent) {
    await screen.findByText('테스트 대시보드 1');
    await user.click(screen.getAllByRole('button', { name: / 삭제$/ })[0]);
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    return dialog;
  }

  it('삭제 확인 창에서 「삭제」를 누르면 DELETE 가 그 대시보드 주소로 나간다', async () => {
    const del = captureRequests('DELETE', '/analytics/dashboards/1');
    const { user } = renderList([del.handler, ...dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 2))]);
    const dialog = await openFirstDelete(user);
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/analytics/dashboards/1');
  });

  it('삭제 확인 창의 배경을 눌러도 상세로 이동하지 않고 창은 남으며 DELETE 는 없다 (WD-943)', async () => {
    const del = captureRequests('DELETE', '/analytics/dashboards/1');
    const { user, location } = renderList([del.handler, ...dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 2))]);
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
    const del = captureRequests('DELETE', '/analytics/dashboards/1');
    const { user } = renderList([del.handler, ...dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 2))]);
    let dialog = await openFirstDelete(user);
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    dialog = await openFirstDelete(user);
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    expect(await findToast(/대시보드 "테스트 대시보드 1".*삭제되었습니다/)).toBeInTheDocument();
    await expectNoRequest(del.calls);
    expect(del.calls.map((c) => c.url.pathname)).toEqual(['/api/v1/analytics/dashboards/1']);
  });

  it('마지막 쪽의 유일한 항목을 지우면 이전 쪽으로 돌아가 남은 항목을 보인다 (#549)', async () => {
    // 총 11건 → size=10 기준 2쪽. 삭제 뒤 쪽을 보정하지 않으면 없는 page=1 을 다시 요청해 「결과 없음」으로 오표시된다
    const firstPage = numberedItems(createDashboardListItem, '테스트 대시보드', 10);
    const last = createDashboardListItem({ id: 11, name: '테스트 대시보드 11' });
    let deleted = false;
    const { user } = renderList([
      http.get(`${API}/analytics/dashboards`, ({ request }) => {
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
      http.delete(`${API}/analytics/dashboards/11`, () => HttpResponse.json({})),
      deleteImpactHandler(),
    ]);
    await screen.findByText('테스트 대시보드 1', { exact: true });
    await user.click(screen.getByRole('button', { name: '2 페이지' }));
    await screen.findByText('테스트 대시보드 11');

    await user.click(screen.getByRole('button', { name: / 삭제$/ }));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    deleted = true;
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('테스트 대시보드 1', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('테스트 대시보드 10', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('대시보드가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '2 페이지' })).not.toBeInTheDocument();
  });
});

describe('대시보드 목록 — 설정 창 (WD-1437)', () => {
  it('설정 — 이름을 비우면 저장 안내가 보이고 칸에 이어지며, 다시 쓰면 풀린다 (WD-1213)', async () => {
    const item = createDashboardListItem({ id: 1, name: '설정 대상' });
    const { user } = renderList([...settingsExtras(item), ...dashboardListHandlers([item])]);
    const dialog = await openSettings(user, /설정 대상/);
    const input = dialog.querySelector('#edit-dash-name') as HTMLElement;

    await fill(user, input, '');
    expect(textOf(dialog, '#edit-dash-name-hint')).toBe('이름을 입력하면 저장할 수 있습니다.');
    expect(input.getAttribute('aria-describedby')).toMatch(/edit-dash-name-hint/);
    expect(within(dialog).getByRole('button', { name: '저장' })).toBeDisabled();

    await fill(user, input, '다시 쓴 이름');
    expect(dialog.querySelector('#edit-dash-name-hint')).toBeNull();
    expect(input.getAttribute('aria-describedby') ?? '').not.toMatch(/edit-dash-name-hint/);
    expect(within(dialog).getByRole('button', { name: '저장' })).toBeEnabled();
  });

  it('설정의 설명 칸도 서버 상한(2,000자)에서 입력을 막는다 (WD-425)', async () => {
    const item = createDashboardListItem({ id: 1, name: '상한 확인 대시보드', description: '설명' });
    const { user } = renderList([...settingsExtras(item), ...dashboardListHandlers([item])]);
    const dialog = await openSettings(user, /상한 확인 대시보드/);
    expect(within(dialog).getByLabelText('설명')).toHaveAttribute('maxlength', '2000');
  });

  it('자동 새로고침 값을 지우고 저장하면 clearAutoRefresh 플래그와 함께 전송된다 (#568)', async () => {
    // 이전에는 autoRefreshSeconds: null 만 보내 백엔드가 「미제공」으로 오인, 값이 그대로 남았다
    const item = createDashboardListItem({ id: 1, name: '갱신 대시보드', autoRefreshSeconds: 30 });
    const put = captureRequests('PUT', '/analytics/dashboards/1', () => ({ ...item, autoRefreshSeconds: null }));
    const { user } = renderList([put.handler, ...settingsExtras(item), ...dashboardListHandlers([item])]);
    const dialog = await openSettings(user, /갱신 대시보드/);

    const input = within(dialog).getByLabelText(REFRESH_LABEL);
    expect(input).toHaveValue('30');
    await fill(user, input, '');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ autoRefreshSeconds: null, clearAutoRefresh: true });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '대시보드 설정' })).not.toBeInTheDocument());
  });

  it('공백뿐인 칸은 「수동」으로 저장해 기존 주기를 해제한다 (WD-888)', async () => {
    const item = createDashboardListItem({ id: 1, name: '공백 대시보드', autoRefreshSeconds: 30 });
    const put = captureRequests('PUT', '/analytics/dashboards/1', () => item);
    const { user } = renderList([put.handler, ...settingsExtras(item), ...dashboardListHandlers([item])]);
    const dialog = await openSettings(user, /공백 대시보드/);
    await fill(user, within(dialog).getByLabelText(REFRESH_LABEL), '   ');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ autoRefreshSeconds: null, clearAutoRefresh: true });
  });

  it('설명을 지우고 저장하면 빈 문자열로 전송된다 (WD-197)', async () => {
    // 이전에는 지운 설명을 undefined 로 보내 필드가 빠졌고, 서버가 「변경 없음」으로 보고 옛 설명을 남겼다
    const item = createDashboardListItem({ id: 1, name: '설명 대시보드', description: '지울 설명' });
    const put = captureRequests('PUT', '/analytics/dashboards/1', () => ({ ...item, description: null }));
    const { user } = renderList([put.handler, ...settingsExtras(item), ...dashboardListHandlers([item])]);
    const dialog = await openSettings(user, /설명 대시보드/);
    const desc = within(dialog).getByLabelText('설명');
    expect(desc).toHaveValue('지울 설명');
    await fill(user, desc, '');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ description: '' });
  });

  it('설정 창을 취소 후 다시 열면 미저장 입력이 아니라 저장된 값이 보이고 PUT 은 없다 (#553)', async () => {
    // 부모가 같은 참조의 dashboard 를 다시 넘겨 「변경 없음」으로 오인하면 취소 직전 입력이 남던 회귀
    const item = createDashboardListItem({ id: 1, name: '원본 이름', description: '원본 설명' });
    const put = captureRequests('PUT', '/analytics/dashboards/1', () => item);
    const { user } = renderList([put.handler, ...settingsExtras(item), ...dashboardListHandlers([item])]);

    let dialog = await openSettings(user, /원본 이름/);
    await fill(user, within(dialog).getByRole('textbox', { name: NAME_FIELD }), 'DIRTY_UNSAVED_NAME');
    await fill(user, within(dialog).getByLabelText('설명'), 'DIRTY_UNSAVED_DESC');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '대시보드 설정' })).not.toBeInTheDocument());

    dialog = await openSettings(user, /원본 이름/);
    expect(within(dialog).getByRole('textbox', { name: NAME_FIELD })).toHaveValue('원본 이름');
    expect(within(dialog).getByLabelText('설명')).toHaveValue('원본 설명');
    await expectNoRequest(put.calls);
    expect(put.calls).toHaveLength(0);
  });
});

describe('대시보드 설정·만들기 — 자동 새로고침 인라인 오류 (WD-876·WD-888·WD-327)', () => {
  /** 만들기 창을 열고 이름을 채우며 POST 캡처를 건다 */
  async function createReady() {
    const post = captureRequests('POST', '/analytics/dashboards', () => createDashboard({ id: 10, name: '운영 현황' }));
    const view = renderList([post.handler, ...dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 1))]);
    const dialog = await openCreate(view.user);
    await fill(view.user, within(dialog).getByRole('textbox', { name: NAME_FIELD }), '운영 현황');
    return { ...view, post, dialog, input: within(dialog).getByLabelText(REFRESH_LABEL) };
  }

  it('설정 — 소수점(5.5)은 저장을 거부하고 칸 아래 오류를 보이며 PUT 은 없다 (#568)', async () => {
    const item = createDashboardListItem({ id: 1, name: '소수점 대시보드', autoRefreshSeconds: null });
    const put = captureRequests('PUT', '/analytics/dashboards/1', () => item);
    const { user } = renderList([put.handler, ...settingsExtras(item), ...dashboardListHandlers([item])]);
    const dialog = await openSettings(user, /소수점 대시보드/);
    await fill(user, within(dialog).getByLabelText(REFRESH_LABEL), '5.5');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(textOf(dialog, '#edit-dash-refresh-error')).toBe(ERR_MIN));
    expect(dialog).toBeInTheDocument();
    await expectNoRequest(put.calls);
    expect(put.calls).toHaveLength(0);
  });

  it('설정 — 24시간(86400초)을 넘으면 저장을 막고 86400초는 그대로 저장한다 (WD-327)', async () => {
    // 상한이 없으면 2500000초 같은 값이 저장돼 브라우저 타이머가 넘쳐 위젯 데이터를 쉬지 않고 다시 요청했다
    const item = createDashboardListItem({ id: 1, name: '상한 대시보드', autoRefreshSeconds: null });
    const put = captureRequests('PUT', '/analytics/dashboards/1', () => ({ ...item, autoRefreshSeconds: 86400 }));
    const { user } = renderList([put.handler, ...settingsExtras(item), ...dashboardListHandlers([item])]);
    const dialog = await openSettings(user, /상한 대시보드/);
    const input = within(dialog).getByLabelText(REFRESH_LABEL);

    await fill(user, input, '86401');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(textOf(dialog, '#edit-dash-refresh-error')).toBe(ERR_MAX));
    expect(dialog).toBeInTheDocument();
    await expectNoRequest(put.calls);
    expect(put.calls).toHaveLength(0);

    await fill(user, input, '86400');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ autoRefreshSeconds: 86400 });
  });

  it('설정 — 숫자가 덜 된 값(1e)은 오류로 막고 저장된 주기를 지우지 않는다 (WD-888)', async () => {
    const item = createDashboardListItem({ id: 1, name: '주기 대시보드', autoRefreshSeconds: 30 });
    const put = captureRequests('PUT', '/analytics/dashboards/1', () => item);
    const { user } = renderList([put.handler, ...settingsExtras(item), ...dashboardListHandlers([item])]);
    const dialog = await openSettings(user, /주기 대시보드/);
    const input = within(dialog).getByLabelText(REFRESH_LABEL);
    expect(input).toHaveAttribute('inputmode', 'numeric');
    await fill(user, input, '1e');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(textOf(dialog, '#edit-dash-refresh-error')).toBe(ERR_MIN));
    expect(dialog).toBeInTheDocument();
    await expectNoRequest(put.calls);
    expect(put.calls).toHaveLength(0);
  });

  it('설정 — 칸 아래 오류는 창을 닫았다 다시 열면 사라진다', async () => {
    const item = createDashboardListItem({ id: 1, name: '재열기 대시보드', autoRefreshSeconds: null });
    const { user } = renderList([...settingsExtras(item), ...dashboardListHandlers([item])]);
    let dialog = await openSettings(user, /재열기 대시보드/);
    const input = within(dialog).getByLabelText(REFRESH_LABEL);
    await fill(user, input, '5.5');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(textOf(dialog, '#edit-dash-refresh-error')).toBe(ERR_MIN));
    expect(input).toHaveAttribute('aria-invalid', 'true');

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '대시보드 설정' })).not.toBeInTheDocument());

    dialog = await openSettings(user, /재열기 대시보드/);
    expect(dialog.querySelector('#edit-dash-refresh-error')).toBeNull();
  });

  it('만들기 — 범위를 벗어난 값은 칸 아래 오류로 알리고(role=alert 없이 aria-describedby), 고치면 사라지고 올바른 값은 POST 된다', async () => {
    const { user, post, dialog, input } = await createReady();
    expect(input).toHaveAccessibleDescription(HINT);

    await fill(user, input, '3');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(textOf(dialog, '#dash-refresh-error')).toBe(ERR_MIN));
    // 오류는 칸 포커스로 aria-describedby 가 읽는다 — role=alert 까지 두면 두 번 낭독된다(WD-876 리뷰 후속)
    expect(dialog.querySelector('#dash-refresh-error')).not.toHaveAttribute('role', 'alert');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    // 오류와 범위 안내를 둘 다 읽는다 — 공용 FormField 규칙대로 오류가 먼저
    expect(input).toHaveAccessibleDescription(ERR_MIN + ' ' + HINT);
    await expectNoToast();
    await expectNoRequest(post.calls);
    expect(post.calls).toHaveLength(0);

    // 값을 고치면 오류가 사라지고, 올바른 값으로는 POST 가 간다
    await fill(user, input, '10');
    expect(dialog.querySelector('#dash-refresh-error')).toBeNull();
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ name: '운영 현황', autoRefreshSeconds: 10 });
  });

  it('만들기 — 24시간을 넘는 값도 칸 아래에 알린다', async () => {
    const { user, post, dialog, input } = await createReady();
    await fill(user, input, '86401');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(textOf(dialog, '#dash-refresh-error')).toBe(ERR_MAX));
    await expectNoRequest(post.calls);
    expect(post.calls).toHaveLength(0);
  });

  it('만들기 — 숫자가 덜 된 값(-·5.·1e3·+5·abc)은 오류로 막고, 아주 긴 숫자는 상한으로 알린다 (WD-888)', async () => {
    const { user, post, dialog, input } = await createReady();
    const cases: Array<[string, string]> = [
      ['-', ERR_MIN],
      ['5.', ERR_MIN],
      ['1e3', ERR_MIN],
      ['+5', ERR_MIN],
      ['abc', ERR_MIN],
      ['99999999999999999999999', ERR_MAX],
    ];
    for (const [bad, message] of cases) {
      await fill(user, input, bad);
      // 값을 고치면 이전 오류가 사라진다 — 매 반복이 다시 검증됨을 보인다
      expect(dialog.querySelector('#dash-refresh-error')).toBeNull();
      await user.click(within(dialog).getByRole('button', { name: '만들기' }));
      await waitFor(() => expect(textOf(dialog, '#dash-refresh-error')).toBe(message));
    }
    await expectNoRequest(post.calls);
    expect(post.calls).toHaveLength(0);
  });

  it.each([' 30 ', '３０'])('만들기 — 앞뒤 공백·전각 숫자(%j)는 30 으로 받는다 (WD-888)', async (raw) => {
    const { user, post, dialog, input } = await createReady();
    await fill(user, input, raw);
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ autoRefreshSeconds: 30 });
  });
});

/** 공유됨 0건에서만 보이는 공유 조건 안내 줄 — 문구가 바뀌면 여기 한 곳만 고친다(WD-1236·WD-1584 시험이 함께 쓴다) */
const SHARED_HINT = '대시보드를 만들 때나 설정에서 「공개 대시보드」를 켜면 여기에 표시됩니다.';
/** 내 대시보드 0건 설명 줄(WD-1584) */
const MY_HINT = '새 대시보드를 만들어 시작하세요.';

/** 제목으로 시작하는 빈 상태 라이브 리전 — 「공유된 대시보드가 없습니다.」도 「대시보드가 없습니다.」를 품어 앞에서부터 맞춘다 */
function findStatus(title: string) {
  const region = screen.getAllByRole('status').find((el) => el.textContent?.trim().startsWith(title));
  // 리전이 없으면 TypeError 대신 읽을 수 있는 실패로 끝나게 먼저 단언한다
  expect(region, `「${title}」로 시작하는 status 리전`).toBeDefined();
  return region!;
}

describe('대시보드 목록 — 「공유됨」 탭 빈 상태 (WD-1236·WD-1242)', () => {
  it('공유됨 탭 0건이면 탭 문구·공유 조건 안내(같은 라이브 리전, 버튼은 리전 밖)를 보이고 sharedOnly=true 로 불렀다 — 만들기 버튼이 창을 연다', async () => {
    const list = listCapture(LIST_API, []);
    const { user } = renderList([list.handler]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));

    const panel = await screen.findByRole('tabpanel');
    expect(await within(panel).findByText('공유된 대시보드가 없습니다.')).toBeInTheDocument();
    expect(within(panel).getByText(SHARED_HINT)).toBeInTheDocument();
    // WD-1242: 안내가 빈 상태 문구와 같은 라이브 리전 안에서 낭독된다 — 버튼은 리전 밖
    const status = screen.getAllByRole('status').find((el) => el.textContent?.includes('공유된 대시보드가 없습니다.'))!;
    expect(status).toHaveTextContent(SHARED_HINT);
    expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText('대시보드가 없습니다.', { exact: true })).not.toBeInTheDocument();
    expect(list.calls.at(-1)!.url.searchParams.get('sharedOnly')).toBe('true');

    // 빈 상태 버튼이 만들기 창을 연다
    await user.click(within(panel).getByRole('button', { name: '새 대시보드 만들기' }));
    expect(await screen.findByRole('heading', { name: '새 대시보드' })).toBeInTheDocument();
  });

  it('내 대시보드 탭 0건 — 공유 안내가 끼지 않고 status 글자가 제목+설명과 정확히 같다', async () => {
    renderList(dashboardListHandlers([]));
    expect(await screen.findByText('대시보드가 없습니다.', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(SHARED_HINT)).not.toBeInTheDocument();
    // 부분 일치·부정 단언은 다른 리전을 잡아도 통과할 수 있어 낭독 글 전체가 문구와 같음을 단언한다
    // WD-1584: 내 대시보드 빈 상태에 설명이 더해졌으므로 같은 리전의 낭독 글은 제목 + 설명이다(공유 안내는 여전히 없다)
    const myStatus = findStatus('대시보드가 없습니다.');
    expect(myStatus.textContent?.trim()).toBe(`대시보드가 없습니다.${MY_HINT}`);
    // 만들기 버튼은 공유 상수로 옮겼으므로 「내 …」 탭에도 그대로 남는지 본다(WD-1236)
    expect(screen.getAllByRole('button', { name: '새 대시보드 만들기' }).length).toBeGreaterThan(0);
  });

  it('공유됨 탭 검색 0건이면 안내·버튼이 없다', async () => {
    const { user } = renderList(dashboardListHandlers([]));
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    await user.type(screen.getByPlaceholderText('대시보드 검색...'), '없는대시보드');

    // 검색어가 디바운스(300ms)로 반영되면 탭 문구 대신 「검색 결과 없음」 문구가 나온다
    expect(await screen.findByText(/에 대한 결과가 없습니다\./, undefined, { timeout: 5_000 })).toBeInTheDocument();
    expect(screen.queryByText(SHARED_HINT)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 대시보드 만들기' })).not.toBeInTheDocument();
  });

  it('공유됨 탭 조회 실패면 실패 안내 — 탭 빈 상태 문구는 없다', async () => {
    const { user } = renderList([
      http.get(`${API}/analytics/dashboards`, ({ request }) =>
        new URL(request.url).searchParams.get('sharedOnly') === 'true'
          ? HttpResponse.json({ message: '서버 오류' }, { status: 500 })
          : HttpResponse.json(createPageResponse([])),
      ),
    ]);
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    await expectTableErrorAlert('서버 오류', { action: '다시 시도' });
    expect(screen.queryByText('공유된 대시보드가 없습니다.')).not.toBeInTheDocument();
  });
});

describe('대시보드 목록 — 첫 사용 빈 상태 4요소 (WD-1584)', () => {

  /**
   * 리전이 든 빈 상태 셀에 장식 아이콘이 정확히 하나이고 그것이 iconClass 인지 단언한다.
   * 버튼 안 아이콘(「새 대시보드 만들기」의 + 등)은 빈 상태 요소가 아니라 뺀다.
   * aria-hidden 이 빠진 아이콘도 세어야 「둘이 보이는」 회귀를 잡으므로 모든 svg 를 센 뒤 장식인지 따로 본다.
   */
  function expectSingleEmptyIcon(inside: HTMLElement, iconClass: string) {
    const cell = inside.closest('[data-slot="table-visible-content"]') as HTMLElement;
    const icons = Array.from(cell.querySelectorAll('svg')).filter((el) => !el.closest('button'));
    expect(icons).toHaveLength(1);
    expect(icons[0]).toHaveClass(iconClass);
    expect(icons[0]).toHaveAttribute('aria-hidden', 'true');
  }

  it('내 대시보드 0건이면 LayoutDashboard 아이콘·굵은 제목·설명이 있고 아이콘·버튼은 status 밖이다', async () => {
    renderList(dashboardListHandlers([]));
    const title = await screen.findByText('대시보드가 없습니다.', { exact: true });
    const status = findStatus('대시보드가 없습니다.');
    expect(status).toHaveTextContent(MY_HINT);
    expect(title).toHaveClass('font-medium');
    expect(status.querySelector('svg')).toBeNull();
    expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    expectSingleEmptyIcon(status, 'lucide-layout-dashboard');
    expect(screen.getByRole('button', { name: '새 대시보드 만들기' })).toBeInTheDocument();
  });

  it('공유됨 0건이면 Share2 아이콘·굵은 제목·공유 안내가 있고 내 대시보드 설명은 없다', async () => {
    const { user } = renderList(dashboardListHandlers([]));
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    const title = await screen.findByText('공유된 대시보드가 없습니다.', { exact: true });
    const status = findStatus('공유된 대시보드가 없습니다.');
    expect(status).toHaveTextContent(SHARED_HINT);
    expect(status).not.toHaveTextContent(MY_HINT);
    expect(title).toHaveClass('font-medium');
    expect(status.querySelector('svg')).toBeNull();
    expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    expectSingleEmptyIcon(status, 'lucide-share-2');
    expect(screen.getByRole('button', { name: '새 대시보드 만들기' })).toBeInTheDocument();
  });

  it('공유됨에서 내 대시보드로 돌아오면 LayoutDashboard 와 내 대시보드 설명으로 바뀐다', async () => {
    const { user } = renderList(dashboardListHandlers([]));
    await user.click(await screen.findByRole('tab', { name: '공유됨' }));
    await screen.findByText(SHARED_HINT);
    await user.click(screen.getByRole('tab', { name: '내 대시보드' }));
    await screen.findByText(MY_HINT);
    expectSingleEmptyIcon(findStatus('대시보드가 없습니다.'), 'lucide-layout-dashboard');
    expect(screen.queryByText(SHARED_HINT)).not.toBeInTheDocument();
  });

  it('검색 0건이면 SearchX 하나만 있고 빈 상태 아이콘·설명은 없다', async () => {
    const { user } = renderList(dashboardListHandlers([]));
    await screen.findByText(MY_HINT);
    await user.type(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), '없는대시보드');
    // 검색어가 디바운스(300ms)로 반영된 뒤에 검색 0건 문구가 나온다
    const msg = await screen.findByText('에 대한 결과가 없습니다.', undefined, { timeout: 5_000 });
    expectSingleEmptyIcon(msg, 'lucide-search-x');
    expect(screen.queryByText(MY_HINT)).not.toBeInTheDocument();
  });
});

describe('대시보드 목록 — 조회 실패 (WD-978·WD-987)', () => {
  it('목록 조회가 실패하면 빈 목록 대신 실패 안내를 보인다 — 「새 대시보드 만들기」도 없다 (WD-978)', async () => {
    renderList([http.get(`${API}/analytics/dashboards`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))]);
    await expectTableErrorAlert('서버 오류', { action: '다시 시도' });
    expect(screen.queryByText('대시보드가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 대시보드 만들기' })).not.toBeInTheDocument();
  });

  it('목록 조회가 403 이면 권한 없음 안내를 흐린 톤으로 보이고 다시 시도 버튼은 없다 (WD-978 리뷰 후속·WD-987)', async () => {
    renderList([http.get(`${API}/analytics/dashboards`, () => HttpResponse.json({ message: '권한이 없습니다' }, { status: 403 }))]);
    const msg = '대시보드 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';
    await expectTableErrorAlert(msg, { tone: 'muted' });
    expect(within(screen.getByRole('status')).getByText(msg)).toHaveClass('text-muted-foreground');
    expect(screen.queryByText('대시보드가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 대시보드 만들기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });
});

/**
 * 탭 aria-controls → tabpanel 연결 (WD-514) — e2e/pages/tabs-aria-controls.spec.ts 의 「대시보드 목록」 을 옮긴 것이다.
 * 선택된 탭은 존재하는 role=tabpanel 을 가리키고, 그 패널의 aria-labelledby 는 탭의 id 여야 한다.
 */
describe('대시보드 목록 — 탭 aria-controls (WD-514)', () => {
  it('필터 탭 전환 전후 모두 선택 탭이 목록 패널을 가리킨다', async () => {
    const { user } = renderList(dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 2)));
    expectSelectedTabControlsPanel(await screen.findByRole('tab', { name: '내 대시보드' }));
    expect(await within(screen.getByRole('tabpanel')).findByText('테스트 대시보드 1')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '공유됨' }));
    expectSelectedTabControlsPanel(screen.getByRole('tab', { name: '공유됨' }));
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
  });
});

/**
 * 머무는 동안의 동기화(WD-1604) — 다른 세션이 만든·지운 대시보드가 화면을 떠나지 않고도 60초 안에 반영돼야 한다.
 * fake timers 는 이 describe 안에서만 켜고 끝나면 되돌린다.
 */
describe('대시보드 목록 — 다른 세션 변경 반영 (WD-1604)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('머무는 동안 60초가 지나면 다른 세션이 만든 대시보드가 보이고 지워진 대시보드는 사라진다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const list = listOutcome(LIST_API);
    // 첫 응답은 200 으로 먼저 정한다(listOutcome 기본은 500)
    list.setOutcome({ status: 200, body: createPageResponse([createDashboardListItem({ id: 1, name: '지울 대시보드' })]) });
    renderScreen(<DashboardListPage />, {
      path: '/analytics/dashboards',
      handlers: [list.handler, permissionsHandler],
    });

    expect(await screen.findByText('지울 대시보드')).toBeInTheDocument();
    const before = list.seen.length;

    // 다른 세션이 1건을 지우고 새로 만든 상태로 바꾼다
    list.setOutcome({ status: 200, body: createPageResponse([createDashboardListItem({ id: 2, name: '새 대시보드B' })]) });

    // 주기 절반(30초)까지는 다시 조회하지 않는다(과도 폴링 방지) — shouldAdvanceTime 이라 느린 실행에서도 실제 경과 시간이
    // 끼어들므로 여유를 넉넉히 둔다. 정확한 60_000ms 주기는 훅 테스트(useAnalytics.refetch.test.tsx)가 고정한다
    await vi.advanceTimersByTimeAsync(30_000);
    expect(list.seen.length).toBe(before);

    await vi.advanceTimersByTimeAsync(31_000);
    expect(await screen.findByText('새 대시보드B')).toBeInTheDocument();
    expect(screen.queryByText('지울 대시보드')).not.toBeInTheDocument();
    // 재조회 요청의 쿼리 조건이 첫 요청과 같다
    expect(new URL(list.seen.at(-1)!).search).toBe(new URL(list.seen[0]).search);
  });

  it('목록 조회가 실패한 동안(403)에는 주기 재조회를 멈춘다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const list = listOutcome(LIST_API);
    list.setOutcome({ status: 403, body: { status: 403, message: '권한이 없습니다.' } });
    renderScreen(<DashboardListPage />, {
      path: '/analytics/dashboards',
      handlers: [list.handler, permissionsHandler],
    });

    // 첫 조회(403)가 끝나 실패 상태가 될 때까지 기다린다 — 403 은 「다시 시도」 없는 권한 안내라 alert 역할이 아닐 수 있다
    await waitFor(() => expect(list.seen.length).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(100);
    const before = list.seen.length;
    // 두 주기(120초)를 흘려도 같은 실패를 되풀이하지 않는다
    await vi.advanceTimersByTimeAsync(120_000);
    expect(list.seen.length).toBe(before);
  });

  it('다른 세션이 지워 보던 뒤쪽이 비면 주기 재조회 뒤 남은 마지막 쪽으로 옮긴다 (#549 재조회판)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // 총 11건 → size=10 기준 2쪽. 다른 세션이 11번째를 지우면 page=1 은 빈 쪽이 된다
    const firstPage = numberedItems(createDashboardListItem, '테스트 대시보드', 10);
    const last = createDashboardListItem({ id: 11, name: '테스트 대시보드 11' });
    let deletedElsewhere = false;
    const { user } = renderList([
      http.get(`${API}/analytics/dashboards`, ({ request }) => {
        const p = new URL(request.url).searchParams.get('page') ?? '0';
        if (!deletedElsewhere) {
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
    ]);
    await screen.findByText('테스트 대시보드 1', { exact: true });
    await user.click(screen.getByRole('button', { name: '2 페이지' }));
    await screen.findByText('테스트 대시보드 11');

    deletedElsewhere = true;
    await vi.advanceTimersByTimeAsync(61_000);

    expect(await screen.findByText('테스트 대시보드 1', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('테스트 대시보드 11')).not.toBeInTheDocument();
    expect(screen.queryByText('대시보드가 없습니다.')).not.toBeInTheDocument();
  });
});

describe('대시보드 목록 — 행 삭제 버튼 이름 (WD-1639)', () => {
  it('행 삭제 버튼 이름에 항목 이름이 들어간다 (WD-1639)', async () => {
    renderList(dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 2)));
    expect(await screen.findByRole('button', { name: '테스트 대시보드 1 삭제' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '테스트 대시보드 2 삭제' })).toBeInTheDocument();
    // 맨 「삭제」 이름의 행 버튼은 없다 — 전체 일치 질의라 확인 창 없이 0 이어야 한다
    expect(screen.queryAllByRole('button', { name: '삭제' })).toHaveLength(0);
  });
});

describe('대시보드 목록 — 행 편집·설정 버튼 이름 (WD-1647)', () => {
  it('행 편집·설정 버튼 접근 이름에 항목 이름이 들어가 행마다 다르다 (WD-1647)', async () => {
    renderList(dashboardListHandlers(numberedItems(createDashboardListItem, '테스트 대시보드', 2)));
    const first = await screen.findByRole('row', { name: /테스트 대시보드 1/ });
    const second = screen.getByRole('row', { name: /테스트 대시보드 2/ });
    for (const action of ['편집', '설정']) {
      expect(within(first).getByRole('button', { name: `테스트 대시보드 1 ${action}` })).toBeInTheDocument();
      expect(within(second).getByRole('button', { name: `테스트 대시보드 2 ${action}` })).toBeInTheDocument();
    }
    // 맨 「편집」·「설정」 이름의 행 버튼은 없다 — 전체 일치 질의
    expect(screen.queryAllByRole('button', { name: '편집' })).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: '설정' })).toHaveLength(0);
  });
});

describe('대시보드 목록 — 탭 초점 가드 (WD-1902)', () => {
  it('토스트가 되돌린 초점이 누른 탭을 되돌리지 않는다 (WD-1902)', async () => {
    renderList(dashboardListHandlers());
    const mine = await screen.findByRole('tab', { name: '내 대시보드' });
    const shared = screen.getByRole('tab', { name: '공유됨' });
    pressTabThenReturnFocus(screen.getByPlaceholderText(/대시보드 검색/), shared, mine);
    expect(shared).toHaveAttribute('aria-selected', 'true');
    expect(shared).toHaveFocus();
  });
});
