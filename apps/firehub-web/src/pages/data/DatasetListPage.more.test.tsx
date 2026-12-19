/**
 * 데이터셋 목록 화면(DatasetListPage) 시험 — 목록 B(WD-1436): 권한별 진입점·행 클릭·쪽 이동 유지·보안 등급 필터·내보내기·빈 등급 배지·낡은 목록.
 * 옮긴 E2E: dataset-list-permissions · dataset-list-row-click · dataset-list-pagination-hold · dataset-list-security · dataset-list-export-action ·
 * dataset-list-long-name · list-stale-banner 중 happy-dom 으로 지킬 수 있는 시험.
 * 남긴 것(폭·초점·호버·글자 선택·IME·오프라인·다운로드 등 happy-dom 이 못 재는 것)은 각 spec 파일 머리에 사유와 함께 적었다.
 *
 * 화면이 늘 부르는 조회(권한·카테고리 등)는 dataTest.test-helpers 의 dataBaseHandlers 가 맡고(renderDatasetList), 시험 핸들러는 그 앞에 둔다.
 * 권한은 빈 목록(조회 전용)으로 시작하고 쓰기·삭제 시험만 권한 코드를 준다. 생성 주소 가드·홈 퀵 액션은 앱 전체(renderPage)를 올려 본다.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';

import { createDataset, createDatasets } from '../../../e2e/factories/dataset.factory';
import { createLevels, createLevelSummary } from '../../../e2e/factories/security-level.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { createGate, sleep } from '../admin/adminShared.test-helpers';
import { API, captureRequests, dataBaseHandlers, expectNoRequest, expectQueriesSettled,listCapture, renderDatasetList } from './dataTest.test-helpers';

const SEARCH = '데이터셋 검색...';

/** 권한 조합 — 서버가 요구하는 코드(생성·수정 dataset:write, 삭제 dataset:delete)와 같다 */
const READ_ONLY = ['dataset:read', 'data:read'];
const WRITE_ONLY = [...READ_ONLY, 'dataset:write'];
const DELETE_ONLY = [...READ_ONLY, 'dataset:delete'];
const WRITE_AND_DELETE = [...READ_ONLY, 'dataset:write', 'dataset:delete'];

afterEach(() => {
  // 최근 접근 이력은 localStorage 에 쌓이므로 시험 사이에 비운다
  localStorage.clear();
  vi.restoreAllMocks();
});

/**
 * 권한별 쓰기 진입점 노출 (WD-144) — E2E dataset-list-permissions.spec.ts 에서 옮김.
 * 모든 경우가 같은 준비 절차(값이 그려진 뒤 권한 응답까지 처리)를 타고, 쓰기 권한 대조군이 같은 절차에서 버튼을 보인다.
 */
describe('데이터셋 목록 — 권한별 추가·삭제 노출 (WD-144)', () => {
  /** 5건 목록을 열고 행 값이 그려진 뒤 권한 응답까지 처리될 때까지 기다린다 */
  async function openList(permissions: string[]) {
    const list = listCapture(() => createPageResponse(createDatasets(5)));
    const view = renderDatasetList('/data/datasets', [list.handler], { permissions });
    expect(await screen.findByRole('heading', { name: '데이터셋 관리' })).toBeInTheDocument();
    expect(await screen.findByRole('cell', { name: '데이터셋 1' })).toBeInTheDocument();
    await expectQueriesSettled(view.queryClient);
    return view;
  }

  /** 빈 목록(필터 없음)을 열고 빈 안내가 그려진 뒤 권한 응답까지 처리될 때까지 기다린다 */
  async function openEmptyList(permissions: string[]) {
    const list = listCapture(() => createPageResponse([]));
    const view = renderDatasetList('/data/datasets', [list.handler], { permissions });
    expect(await screen.findByText(/^데이터셋이 없습니다\./)).toBeInTheDocument();
    await expectQueriesSettled(view.queryClient);
    return view;
  }

  const addButton = () => screen.queryAllByRole('button', { name: '새 데이터셋' });
  const trashButtons = () => screen.queryAllByRole('button', { name: / 삭제$/ });

  it('조회 전용이면 「데이터셋 추가」와 행 휴지통이 없고 조회 동작(미리보기)은 남는다', async () => {
    await openList(READ_ONLY);

    expect(addButton()).toHaveLength(0);
    expect(trashButtons()).toHaveLength(0);
    // 조회 동작은 그대로 — 행마다 미리보기 버튼이 있다
    expect(screen.getAllByRole('button', { name: / 미리보기$/ })).toHaveLength(5);
  });

  // WD-1647: 행마다 같은 「미리보기」·「프로파일」·「내보내기」면 스크린리더가 행을 구분할 수 없어 데이터셋 이름이 앞에 붙는다
  it('행 미리보기·프로파일·내보내기 버튼 접근 이름에 데이터셋 이름이 들어간다 (WD-1647)', async () => {
    await openList(READ_ONLY);

    // createDatasets(5) 픽스처는 exportAllowed=true 라 세 버튼이 모두 그려진다
    for (const verb of ['미리보기', '프로파일', '내보내기']) {
      expect(screen.getByRole('button', { name: `데이터셋 1 ${verb}` })).toBeInTheDocument();
      // 다른 행은 그 행의 이름으로 — 행마다 접근 이름이 다르다
      expect(screen.getByRole('button', { name: `데이터셋 2 ${verb}` })).toBeInTheDocument();
      // 이름 없는 옛 접근 이름은 더 이상 없다
      expect(screen.queryByRole('button', { name: verb })).not.toBeInTheDocument();
    }
  });

  // WD-1649: 행마다 같은 「즐겨찾기 추가/해제」면 스크린리더가 행을 구분할 수 없어 데이터셋 이름이 앞에 붙는다
  it('행 즐겨찾기 버튼 접근 이름에 데이터셋 이름이 들어간다 (WD-1649)', async () => {
    await openList(READ_ONLY);

    // createDatasets(5) 픽스처의 isFavorite 은 모두 false 라 「추가」로 그려진다
    expect(screen.getByRole('button', { name: '데이터셋 1 즐겨찾기 추가' })).toBeInTheDocument();
    // 다른 행은 그 행의 이름으로 — 행마다 접근 이름이 다르다
    expect(screen.getByRole('button', { name: '데이터셋 2 즐겨찾기 추가' })).toBeInTheDocument();
    // 이름 없는 옛 접근 이름은 더 이상 없다
    expect(screen.queryByRole('button', { name: '즐겨찾기 추가' })).not.toBeInTheDocument();
  });

  it('쓰기·삭제 권한이 있으면 같은 준비 후 「데이터셋 추가」와 행마다 휴지통이 보인다(대조군)', async () => {
    await openList(WRITE_AND_DELETE);

    expect(addButton()).toHaveLength(1);
    expect(trashButtons()).toHaveLength(5);
  });

  it('dataset:write 만 있으면 「데이터셋 추가」는 보이고 휴지통은 없다', async () => {
    await openList(WRITE_ONLY);

    expect(addButton()).toHaveLength(1);
    expect(trashButtons()).toHaveLength(0);
  });

  it('dataset:delete 만 있으면 휴지통은 보이고 「데이터셋 추가」는 없다', async () => {
    await openList(DELETE_ONLY);

    expect(trashButtons()).toHaveLength(5);
    expect(addButton()).toHaveLength(0);
  });

  it('빈 목록: 조회 전용이면 안내 문구만 있고 「새 데이터셋 만들기」가 없다', async () => {
    await openEmptyList(READ_ONLY);

    expect(screen.queryByRole('button', { name: '새 데이터셋 만들기' })).not.toBeInTheDocument();
    expect(addButton()).toHaveLength(0);
  });

  it('빈 목록: dataset:write 가 있으면 같은 준비 후 「새 데이터셋 만들기」가 보인다(대조군)', async () => {
    await openEmptyList(WRITE_ONLY);

    expect(screen.getAllByRole('button', { name: '새 데이터셋 만들기' })).toHaveLength(1);
  });
});

/**
 * 데이터셋 생성 주소 직접 진입 — 권한 가드 (WD-144). 가드는 App 의 라우트 조립이라 앱 전체를 올려 본다.
 * E2E dataset-list-permissions.spec.ts 에서 옮김.
 */
describe('데이터셋 생성 주소 직접 진입 — 권한 가드 (WD-144)', () => {
  /** 생성 주소로 앱을 연다 — 내 권한 응답은 dataBaseHandlers 가 같은 값으로 준다 */
  function openCreate(permissions: string[], path = '/data/datasets/new') {
    return renderPage(path, { permissions, handlers: dataBaseHandlers({ permissions }) });
  }

  it('조회 전용이면 레이아웃 안에서 권한 안내를 보이고 양식을 그리지 않는다', async () => {
    openCreate(READ_ONLY, '/data/datasets/new?storageType=TABLE&originType=SOURCE');

    const forbidden = await screen.findByTestId('screen-forbidden', {}, { timeout: PAGE_LOAD_TIMEOUT });
    expect(forbidden).toHaveTextContent('이 화면을 볼 권한이 없습니다');
    // 레이아웃(사이드바) 안에 머문다 — 홈으로 튕기지 않는다
    expect(window.location.pathname).toBe('/data/datasets/new');
    expect(screen.getAllByRole('link', { name: '데이터셋' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', { name: '새 데이터셋' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/데이터셋 이름/)).not.toBeInTheDocument();
  });

  it('dataset:delete 만으로는 열리지 않는다 — 생성은 dataset:write 기준', async () => {
    openCreate(DELETE_ONLY);

    expect(await screen.findByTestId('screen-forbidden', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(screen.queryByLabelText(/데이터셋 이름/)).not.toBeInTheDocument();
  });

  it('dataset:write 가 있으면 같은 준비 후 생성 양식이 열린다(대조군)', async () => {
    openCreate(WRITE_ONLY, '/data/datasets/new?storageType=TABLE&originType=SOURCE');

    expect(await screen.findByRole('heading', { name: '새 데이터셋' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(screen.getByLabelText(/데이터셋 이름/)).toBeInTheDocument();
    expect(screen.queryByTestId('screen-forbidden')).not.toBeInTheDocument();
  });

  it('권한 조회가 실패하면 「권한 없음」이 아니라 불러오기 실패를 알린다', async () => {
    renderPage('/data/datasets/new', {
      handlers: [http.get(API + '/auth/me/permissions', () => HttpResponse.json({ message: 'error' }, { status: 500 }))],
    });

    expect(await screen.findByTestId('screen-permission-error', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(screen.queryByTestId('screen-forbidden')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/데이터셋 이름/)).not.toBeInTheDocument();
  });
});

/**
 * 홈 퀵 액션 — 데이터셋 생성 바로가기 (WD-144). 홈은 앱 셸 안의 화면이라 앱 전체를 올려 본다.
 * 홈 기본 조회(대시보드 통계·최근 데이터셋 빈 목록)는 renderPage 의 셸 핸들러가 준다.
 */
describe('홈 퀵 액션 — 데이터셋 생성 바로가기 (WD-144)', () => {
  /** 홈을 열고 같은 묶음의 다른 버튼(쿼리 목록)이 그려진 뒤 권한 응답까지 처리될 때까지 기다린다 — 묶음이 안 그려져서 없는 것과 구분한다 */
  async function openHome(permissions: string[]) {
    const view = renderPage('/', { permissions });
    expect(await screen.findByRole('button', { name: /쿼리 목록/ }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    await expectQueriesSettled(view.queryClient);
    return view;
  }

  it('조회 전용이면 「새 데이터셋」 퀵 액션이 없고 다른 퀵 액션은 남는다', async () => {
    await openHome(READ_ONLY);

    expect(screen.queryByRole('button', { name: /새 데이터셋/ })).not.toBeInTheDocument();
  });

  it('dataset:write 가 있으면 같은 준비 후 「새 데이터셋」 퀵 액션이 보인다(대조군)', async () => {
    await openHome(WRITE_ONLY);

    expect(screen.getAllByRole('button', { name: /새 데이터셋/ })).toHaveLength(1);
  });

  // 홈 기본 조회의 데이터셋 목록은 비어 있어 최근 데이터셋 카드가 빈 안내를 보인다
  it('빈 최근 데이터셋 카드: 조회 전용이면 안내만 있고 「만들기」 링크가 없다', async () => {
    await openHome(READ_ONLY);
    expect(await screen.findByText('데이터셋이 없습니다.')).toBeInTheDocument();

    // 홈에는 대시보드 「만들기」 링크도 있어 이름이 아니라 생성 화면 주소로 고른다
    expect(document.querySelector('a[href="/data/datasets/new"]')).toBeNull();
    // 다른 카드의 「만들기」 링크는 남는다 — 링크가 통째로 안 그려진 것이 아님을 확인
    expect(screen.getAllByRole('link', { name: '만들기' })).toHaveLength(1);
  });

  it('빈 최근 데이터셋 카드: dataset:write 가 있으면 같은 준비 후 「만들기」 링크가 생성 화면을 가리킨다(대조군)', async () => {
    await openHome(WRITE_ONLY);
    expect(await screen.findByText('데이터셋이 없습니다.')).toBeInTheDocument();

    expect(document.querySelector('a[href="/data/datasets/new"]')).toHaveTextContent('만들기');
  });
});

/**
 * 행 클릭 판정 (WD-1290) — E2E dataset-list-row-click.spec.ts 에서 옮김.
 * Ctrl/Cmd·가운데 클릭은 새 탭(window.open), 일반 클릭은 같은 탭 이동, 링크·즐겨찾기 칸의 가운데 클릭은 행이 가로채지 않는다.
 * 남긴 것(@input): 칸 글자를 끌어 고르는 동작·고른 글자 위 Shift 클릭·고른 글자를 다시 누르는 동작 — happy-dom 은 실제 글자 선택을 만들지 못한다.
 */
/** 가운데 클릭(auxclick) — fireEvent 에 auxClick 단축이 없어 이벤트를 직접 만든다 */
const auxClick = (el: Element) => fireEvent(el, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));

describe('데이터셋 목록 행 클릭 (WD-1290)', () => {
  const LIST_URL = '/data/datasets?q=데이터셋&status=CERTIFIED';

  /** 목록을 열고 window.open 을 가로챈다 — 새 탭은 열리지 않고 부른 인자만 남는다 */
  async function openList() {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const list = listCapture(() => createPageResponse(createDatasets(5)));
    const view = renderDatasetList(LIST_URL, [list.handler]);
    const row = (await screen.findAllByRole('row'))[1];
    await screen.findByRole('link', { name: '데이터셋 1' });
    // 6번째 칸(카테고리) — 링크·버튼이 아닌 평범한 칸
    const cell = within(screen.getAllByRole('row')[1]).getAllByRole('cell')[5];
    return { ...view, openSpy, row, cell };
  }

  /** 목록 주소·검색어가 그대로 남았는지 */
  async function expectStillOnList(location: () => string) {
    expect(location()).toBe(LIST_URL.replace('데이터셋', encodeURIComponent('데이터셋')));
    // 주소가 그대로인 자리 — 화면 단언이 렌더 뒤에 읽히도록 기다려 읽는다 (WD-1663)
    await waitFor(() => expect(screen.getByPlaceholderText(SEARCH)).toHaveValue('데이터셋'));
  }

  it('Ctrl 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다', async () => {
    const { user, openSpy, cell, location } = await openList();

    await user.keyboard('{Control>}');
    await user.click(cell);
    await user.keyboard('{/Control}');

    expect(openSpy.mock.calls).toEqual([['/data/datasets/1', '_blank', 'noopener']]);
    await expectStillOnList(location);
  });

  it('가운데 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다', async () => {
    const { openSpy, cell, location } = await openList();

    auxClick(cell);

    expect(openSpy.mock.calls).toEqual([['/data/datasets/1', '_blank', 'noopener']]);
    await expectStillOnList(location);
  });

  it('글자를 고르지 않은 일반 클릭은 같은 탭에서 상세로 이동한다', async () => {
    const { user, openSpy, cell, location } = await openList();

    await user.click(cell);

    await waitFor(() => expect(location()).toBe('/data/datasets/1'));
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('이름 링크 가운데 클릭은 window.open 을 부르지 않는다', async () => {
    const { openSpy, location } = await openList();

    auxClick(within(screen.getAllByRole('row')[1]).getAllByRole('link')[0]);

    await expectNoRequest(() => openSpy.mock.calls, 100);
    await expectStillOnList(location);
  });

  it('즐겨찾기 버튼 가운데 클릭은 새 탭을 열지 않는다', async () => {
    const { openSpy, location } = await openList();

    auxClick(screen.getAllByRole('button', { name: /즐겨찾기/ })[0]);

    await expectNoRequest(() => openSpy.mock.calls, 100);
    await expectStillOnList(location);
  });

  it('즐겨찾기 칸의 버튼 밖 여백 가운데 클릭은 새 탭을 열지 않는다', async () => {
    const { openSpy, location } = await openList();

    // 버튼이 아닌 칸 자체(왼쪽 여백)가 받는 가운데 클릭
    auxClick(within(screen.getAllByRole('row')[1]).getAllByRole('cell')[0]);

    await expectNoRequest(() => openSpy.mock.calls, 100);
    await expectStillOnList(location);
  });
});

/**
 * 쪽 이동 유지 (WD-982) — E2E dataset-list-pagination-hold.spec.ts 에서 옮김.
 * 이동 중 검색어·쪽 크기를 바꾸면 이전 조건의 행이 남지 않고, 응답 전에 이전 쪽의 전체 쪽 수로 주소를 되돌리지 않는다.
 * 남긴 것: 이동 중 초점·inert(@input), 다음 쪽 실패 뒤 페이지네이션 초점(@input), 오프라인·탭 숨김 안내(@platform).
 */
describe('데이터셋 목록 — 쪽 이동 유지 (WD-982)', () => {
  const FIRST_ROW = '데이터셋 1쪽 행';

  /** 쪽마다 다른 행 하나를 돌려주는 3쪽(총 25건)짜리 목록 — hold 가 켜져 있는 동안 모든 목록 요청을 붙잡는다 */
  function pagedList(totalPages = 3, totalElements = 25) {
    const state: { gate: ReturnType<typeof createGate> | null; totalPages: number; totalElements: number } = {
      gate: null,
      totalPages,
      totalElements,
    };
    const list = captureRequests('get', '/datasets', async (call) => {
      const gate = state.gate;
      if (gate) await gate.promise;
      const p = Number(call.url.searchParams.get('page') ?? '0');
      const row = createDataset({ id: p + 1, name: '데이터셋 ' + (p + 1) + '쪽 행', tableName: 'ds_' + (p + 1) });
      return HttpResponse.json(createPageResponse([row], { page: p, size: 10, totalElements: state.totalElements, totalPages: state.totalPages }));
    });
    return { ...list, state };
  }

  it('쪽 이동 중 검색어를 바꾸면 이전 행이 남지 않는다', async () => {
    const list = pagedList();
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    expect(await screen.findByText(FIRST_ROW, { exact: true })).toBeInTheDocument();

    const held = createGate();
    list.state.gate = held;
    try {
      await user.click(within(screen.getByRole('navigation', { name: '페이지네이션' })).getByRole('button', { name: '다음 페이지' }));
      await waitFor(() => expect(list.calls.length).toBeGreaterThan(1));
      const before = list.calls.length;
      await user.type(screen.getByPlaceholderText(SEARCH), '다른 조건');
      await waitFor(() => expect(list.calls.length).toBeGreaterThan(before));
      expect(list.calls.at(-1)?.url.searchParams.get('search')).toBe('다른 조건');
      // 응답 전에도 이전 조건의 행은 보이지 않는다
      expect(screen.queryByText(FIRST_ROW, { exact: true })).not.toBeInTheDocument();
    } finally {
      held.release();
    }
  });

  it('쪽 이동 중 쪽 크기를 바꾸면 이전 행이 남지 않는다', async () => {
    const list = pagedList();
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    expect(await screen.findByText(FIRST_ROW, { exact: true })).toBeInTheDocument();

    const held = createGate();
    list.state.gate = held;
    try {
      await user.click(within(screen.getByRole('navigation', { name: '페이지네이션' })).getByRole('button', { name: '다음 페이지' }));
      await waitFor(() => expect(list.calls.length).toBeGreaterThan(1));
      const before = list.calls.length;
      await user.click(screen.getByRole('combobox', { name: '페이지당' }));
      await user.click(await screen.findByRole('option', { name: '20' }));
      await waitFor(() => expect(list.calls.length).toBeGreaterThan(before));
      expect(list.calls.at(-1)?.url.searchParams.get('size')).toBe('20');
      expect(screen.queryByText(FIRST_ROW, { exact: true })).not.toBeInTheDocument();
    } finally {
      held.release();
    }
  });

  it('캐시된 목록이 3쪽인데 서버가 6쪽이 된 뒤 5쪽 주소로 가도 옛 마지막 쪽으로 돌아가지 않는다', async () => {
    const list = pagedList();
    renderDatasetList('/data/datasets', [list.handler]);
    expect(await screen.findByText(FIRST_ROW, { exact: true })).toBeInTheDocument();

    // 이후 요청부터 서버는 전체 6쪽을 주고, 응답은 붙잡아 둔다
    list.state.totalPages = 6;
    list.state.totalElements = 55;
    const held = createGate();
    list.state.gate = held;
    try {
      // 앱 안 이동(뒤로가기와 같은 popstate)으로 옛 totalPages(3) 밖인 5쪽(page=4)으로 간다
      act(() => {
        window.history.pushState(window.history.state, '', '/data/datasets?page=4');
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
      });
      await waitFor(() => expect(list.calls.some((c) => c.url.searchParams.get('page') === '4')).toBe(true));
      // 응답 전에 이전 쪽 placeholder 의 totalPages 로 범위 밖 판정해 주소를 옛 마지막 쪽으로 바꾸면 안 된다 — 늦은 이동까지 보려고 잠깐 더 지켜본다
      await sleep(300);
      expect(window.location.search).toMatch(/page=4/);
    } finally {
      held.release();
    }

    expect(await screen.findByText('데이터셋 5쪽 행', { exact: true })).toBeInTheDocument();
    expect(window.location.search).toMatch(/page=4/);
  });
});

/**
 * 보안 등급 열·필터 — E2E dataset-list-security.spec.ts 에서 옮김.
 * 등급 열이 보이고, 필터는 securityLevelId 쿼리로 나가며, 필터 자리 표시는 다른 필터처럼 「전체 보안 등급」이다(WD-1119).
 */
describe('데이터셋 목록 — 보안 등급', () => {
  /** 등급이 다른 두 데이터셋(내부·기밀) 목록 + 등급 목록 */
  function openTwoLevelList() {
    const list = listCapture(() =>
      createPageResponse([
        createDataset({ id: 1, name: '출동_기록', securityLevel: createLevelSummary('내부') }),
        createDataset({ id: 2, name: '인사_평가_2026', securityLevel: createLevelSummary('기밀') }),
      ]),
    );
    const levels: RequestHandler = http.get(API + '/security-levels', () => HttpResponse.json(createLevels()));
    const view = renderDatasetList('/data/datasets', [levels, list.handler]);
    return { ...view, list };
  }

  const lastLevelId = (calls: { url: URL }[]) => calls.at(-1)?.url.searchParams.get('securityLevelId') ?? null;

  it('등급 열이 보이고 필터는 securityLevelId 쿼리로 나간다', async () => {
    const { user, list } = openTwoLevelList();

    expect(await screen.findByRole('columnheader', { name: '보안 등급' })).toBeInTheDocument();
    const row = await screen.findByRole('row', { name: /인사_평가_2026/ });
    expect(within(row).getByTestId('security-level-badge')).toHaveTextContent('기밀');
    await user.click(screen.getByRole('combobox', { name: '보안 등급 필터' }));
    await user.click(await screen.findByRole('option', { name: '기밀' }));

    await waitFor(() => expect(lastLevelId(list.calls)).toBe('4'));
  });

  it('보안 등급 필터는 다른 필터처럼 「전체 보안 등급」으로 보이고, 고르면 등급 이름만 보인다 (WD-1119)', async () => {
    const { user, list } = openTwoLevelList();
    const trigger = await screen.findByRole('combobox', { name: '보안 등급 필터' });
    await screen.findByRole('row', { name: /인사_평가_2026/ });
    expect(trigger).toHaveTextContent('전체 보안 등급');

    await user.click(trigger);
    expect((await screen.findAllByRole('option'))[0]).toHaveTextContent('전체 보안 등급');
    await user.click(screen.getByRole('option', { name: '기밀' }));
    await waitFor(() => expect(trigger).toHaveTextContent(/^기밀$/));
    await waitFor(() => expect(lastLevelId(list.calls)).toBe('4'));

    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: '전체 보안 등급' }));
    await waitFor(() => expect(trigger).toHaveTextContent('전체 보안 등급'));
    // 전체로 돌리면 캐시된 목록을 써 새 요청이 없을 수 있다 — 주소와 두 행으로 확인한다
    await waitFor(() => expect(window.location.search).not.toMatch(/securityLevel=/));
    expect(screen.getByRole('row', { name: /출동_기록/ })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /인사_평가_2026/ })).toBeInTheDocument();
  });
});

/**
 * 호버 내보내기 액션 (#95) — E2E dataset-list-export-action.spec.ts 에서 옮김.
 * 상세로 이동하지 않고 ExportDialog 를 연다. 대용량(비동기) 내보내기의 다운로드는 @platform 으로 E2E 에 남았다.
 */
describe('데이터셋 목록 — 호버 내보내기 액션', () => {
  it('호버 내보내기 버튼 클릭 시 ExportDialog 가 열린다 (#95)', async () => {
    const list = listCapture(() =>
      createPageResponse([createDataset({ id: 1, name: '고객 데이터셋', storageType: 'TABLE', originType: 'SOURCE', status: 'CERTIFIED' })]),
    );
    // ExportDialog 가 estimate API 를 호출한다
    const estimate = captureRequests('get', '/datasets/1/export/estimate', () =>
      HttpResponse.json({
        rowCount: 100,
        async: false,
        hasGeometryColumn: false,
        columns: [
          { columnName: 'id', displayName: 'ID', isGeometry: false },
          { columnName: 'name', displayName: '이름', isGeometry: false },
        ],
      }),
    );
    const { user, location } = renderDatasetList('/data/datasets', [estimate.handler, list.handler]);
    expect(await screen.findByRole('heading', { name: /데이터셋/ })).toBeInTheDocument();

    // 호버 액션의 '내보내기' 버튼 — opacity-0 이라 눈에는 안 보이지만 DOM 으로 누른다
    await user.click((await screen.findAllByRole('button', { name: / 내보내기$/ }))[0]);

    // 상세 페이지로 navigate 하지 않고 목록 URL 유지, ExportDialog 의 타이틀 노출
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('데이터 내보내기')).toBeInTheDocument();
    expect(location()).toMatch(/^\/data\/datasets($|\?)/);
    await waitFor(() => expect(estimate.calls).toHaveLength(1));
  });
});

/**
 * 보안 등급 이름이 빈 행 (WD-658) — E2E dataset-list-long-name.spec.ts 에서 옮김.
 * 빈 등급 이름은 예전처럼 빈칸이다 — 「-」를 그리지 않고 title 도 없다. 긴 이름 말줄임·표 폭은 @layout 으로 E2E 에 남았다.
 */
describe('데이터셋 목록 — 빈 보안 등급 이름 (WD-658)', () => {
  it('보안 등급 이름이 비면 배지에 「-」를 그리지 않고 title 도 두지 않는다', async () => {
    const list = listCapture(() =>
      createPageResponse([createDataset({ id: 1, name: '119 출동 기록 원천 데이터 2025', securityLevel: { ...createLevelSummary('기밀'), name: '' } })]),
    );
    renderDatasetList('/data/datasets', [list.handler]);

    const row = await screen.findByRole('row', { name: /119 출동 기록 원천 데이터 2025/ });
    const badge = within(row).getByTestId('security-level-badge');
    expect(badge.textContent).toBe('');
    expect(badge.querySelector('[title]')).toBeNull();
    expect(badge).not.toHaveAttribute('title');
  });
});

/**
 * 낡은 목록 배너 — 데이터셋 목록 (WD-1393) — E2E list-stale-banner.spec.ts 에서 옮김.
 * 쪽 이동 중 실패(placeholder)는 배너 없이 기존 오류 처리를 보인다. 보이는 목록의 재조회 실패 배너는 연결을 껐다 켜는 흐름이라 @platform 으로 남았다.
 */
describe('낡은 목록 배너 — 데이터셋 목록 (WD-1393)', () => {
  it('쪽 이동 중 실패(placeholder)는 배너 없이 기존 오류 처리를 보인다', async () => {
    const all = Array.from({ length: 15 }, (_, i) => createDataset({ id: i + 1, name: '데이터셋 ' + (i + 1), tableName: 'dataset_' + (i + 1) }));
    const list = captureRequests('get', '/datasets', (call) => {
      const p = Number(call.url.searchParams.get('page') ?? '0');
      if (p === 1) return HttpResponse.json({ message: '실패' }, { status: 500 });
      return HttpResponse.json(createPageResponse(all.slice(p * 10, p * 10 + 10), { page: p, totalElements: 15, totalPages: 2 }));
    });
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    expect(await screen.findByText('데이터셋 1', { exact: true })).toBeInTheDocument();

    await user.click(within(screen.getByRole('navigation')).getByRole('button', { name: '다음 페이지' }));

    // 다음 쪽 조회가 실패해 오류 행(다시 시도)이 뜰 때까지 배너는 한 번도 없어야 한다
    const alert = await screen.findByRole('alert');
    expect(within(alert.closest('td') as HTMLElement).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    // 배너 문구는 뒤에 「보이는 내용이 최신이 아닐 수 있습니다.」가 이어지므로 앞부분으로 본다
    expect(screen.queryByText(/목록을 새로 불러오지 못했습니다/)).not.toBeInTheDocument();
  });
});
