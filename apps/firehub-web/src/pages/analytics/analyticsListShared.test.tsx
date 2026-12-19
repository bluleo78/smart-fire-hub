/**
 * 분석 목록 세 화면(쿼리·차트·대시보드) 공통 vitest (WD-1437) — E2E list-row-click(WD-1290)·list-pagination-hold(WD-982·WD-1025)·
 * list-search-debounce(WD-513·WD-597) 에서 happy-dom 으로 옮길 수 있는 것을 옮겼다. 세 spec 이 쿼리·차트·대시보드를 같은 시나리오로 돌므로
 * spec 과 같은 단위(화면 목록을 도는 describe)로 한 파일에 둔다 — 화면별 파일로 쪼개면 같은 코드가 세 번 복제된다.
 * 옮기지 않은 것(E2E 에 @input 으로 남음): 글자 끌어 고르기·Shift 클릭 선택 유지·실제 새 탭(Ctrl·가운데), 쪽 이동·검색 초기화 뒤 키보드 초점.
 * 데이터셋 목록의 같은 debounce 시험은 src/pages/data/DatasetListPage.test.tsx 에 둔다.
 */
import { onlineManager } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createChartListItem,
  createDashboardListItem,
  createSavedQueryListItem,
} from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { API, createGate, expectNoRequest, renderAnalytics } from './analyticsTest.test-helpers';
import ChartListPage from './ChartListPage';
import DashboardListPage from './DashboardListPage';
import QueryListPage from './QueryListPage';

/** debounce 시험의 키 입력 간격 — 사람이 치는 속도에 가깝게 해 debounce 가 짧아진 회귀를 잡는다 */
const SLOW_KEY_DELAY_MS = 40;
const slowTyper = userEvent.setup({ delay: SLOW_KEY_DELAY_MS });

interface Screen {
  label: string;
  ui: () => ReactElement;
  path: string;
  /** API 접두사 아래 목록 경로 */
  apiPath: string;
  tableName: string;
  placeholder: string;
  /** 목록이 비었을 때의 기본 문구(검색어 없는 빈 상태) */
  emptyText: string;
  /** 행 하나 */
  item: (id: number, name: string) => unknown;
  detailUrl: string;
  /** 행 클릭 시험에 쓰는 글자 칸 번호 — 이름·작업 버튼 칸이 아닌 칸 */
  cellIndex: number;
}

const SCREENS: Screen[] = [
  {
    label: '쿼리',
    ui: () => <QueryListPage />,
    path: '/analytics/queries',
    apiPath: '/analytics/queries',
    tableName: '저장된 쿼리 목록',
    placeholder: '쿼리 검색...',
    emptyText: '저장된 쿼리가 없습니다.',
    item: (id, name) => createSavedQueryListItem({ id, name }),
    detailUrl: '/analytics/queries/1',
    cellIndex: 4,
  },
  {
    label: '차트',
    ui: () => <ChartListPage />,
    path: '/analytics/charts',
    apiPath: '/analytics/charts',
    tableName: '차트 목록',
    placeholder: '차트 검색...',
    emptyText: '차트가 없습니다.',
    item: (id, name) => createChartListItem({ id, name }),
    detailUrl: '/analytics/charts/1',
    cellIndex: 3,
  },
  {
    label: '대시보드',
    ui: () => <DashboardListPage />,
    path: '/analytics/dashboards',
    apiPath: '/analytics/dashboards',
    tableName: '대시보드 목록',
    placeholder: '대시보드 검색...',
    emptyText: '대시보드가 없습니다.',
    item: (id, name) => createDashboardListItem({ id, name }),
    detailUrl: '/analytics/dashboards/1',
    cellIndex: 3,
  },
];

afterEach(() => {
  // 오프라인 시험이 실패로 끝나도 다음 시험으로 새지 않게 되돌린다
  onlineManager.setOnline(true);
});

for (const c of SCREENS) {
  describe(`${c.label} 목록 행 클릭 — window.open 판정 (WD-1290)`, () => {
    /** 목록 1행을 그린다 */
    async function renderRow() {
      const screenResult = renderAnalytics(c.ui(), {
        path: c.path,
        handlers: [http.get(`${API}${c.apiPath}`, () => HttpResponse.json(createPageResponse([c.item(1, `${c.label} 행`)])))],
      });
      await screen.findByText(`${c.label} 행`, { exact: true });
      return { ...screenResult, row: screen.getAllByRole('row')[1] };
    }

    /** 가운데 클릭이 앱 핸들러까지 다 돈 뒤(캡처 단계 카운터)에 단언하게 하는 도우미 */
    async function middleClick(user: Awaited<ReturnType<typeof renderRow>>['user'], target: HTMLElement) {
      let aux = 0;
      const count = () => {
        aux += 1;
      };
      document.addEventListener('auxclick', count, true);
      try {
        await user.pointer({ keys: '[MouseMiddle]', target });
        await waitFor(() => expect(aux).toBe(1));
      } finally {
        document.removeEventListener('auxclick', count, true);
      }
    }

    it('글자를 고르지 않은 일반 클릭은 같은 탭에서 상세로 이동한다', async () => {
      const { user, row, location } = await renderRow();
      await user.click(within(row).getAllByRole('cell')[c.cellIndex]);
      expect(location()).toBe(c.detailUrl);
    });

    it('이름 링크 가운데 클릭은 window.open 을 부르지 않고 목록에 남는다 (대조: 칸 가운데 클릭은 새 탭으로 연다)', async () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);
      try {
        const { user, row, location } = await renderRow();
        // 대조군 — 스파이가 실제로 호출을 잡는지: 일반 칸의 가운데 클릭은 상세를 새 탭으로 연다
        await middleClick(user, within(row).getAllByRole('cell')[c.cellIndex]);
        expect(open).toHaveBeenCalledTimes(1);
        expect(open).toHaveBeenCalledWith(c.detailUrl, '_blank', 'noopener');
        open.mockClear();

        await middleClick(user, within(row).getAllByRole('link')[0]);
        expect(open).not.toHaveBeenCalled();
        expect(location()).toBe(c.path);
      } finally {
        open.mockRestore();
      }
    });

    it('편집 버튼 가운데 클릭은 새 탭을 열지 않는다', async () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);
      try {
        const { user, row, location } = await renderRow();
        await middleClick(user, within(row).getByRole('button', { name: / 편집$/ }));
        expect(open).not.toHaveBeenCalled();
        expect(location()).toBe(c.path);
      } finally {
        open.mockRestore();
      }
    });
  });

  describe(`${c.label} 목록 쪽 이동 유지 (WD-982·WD-1025)`, () => {
    const firstRowName = `${c.label} 1쪽 행`;
    const PAGE_ITEM = (p: number) => c.item(p + 1, `${c.label} ${p + 1}쪽 행`);
    const OFFLINE_NOTICE = `인터넷 연결이 없어 ${c.label} 목록을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.`;

    /** 쪽마다 다른 행 하나를 돌려주는 전체 3쪽짜리 목록 — held 가 설정되면 그 문이 열릴 때까지 응답을 붙잡는다. failPage 쪽은 500 */
    function pagedList() {
      const state: { gate?: ReturnType<typeof createGate>; failPage?: number; calls: URL[] } = { calls: [] };
      const handler = http.get(`${API}${c.apiPath}`, async ({ request }) => {
        const url = new URL(request.url);
        state.calls.push(url);
        if (state.gate) await state.gate.promise;
        const p = Number(url.searchParams.get('page') ?? '0');
        if (state.failPage === p) return HttpResponse.json({ message: '서버 오류' }, { status: 500 });
        return HttpResponse.json(createPageResponse([PAGE_ITEM(p)], { page: p, size: 10, totalElements: 25, totalPages: 3 }));
      });
      return { state, handler };
    }

    const nav = () => screen.getByRole('navigation', { name: '페이지네이션' });

    it('쪽 이동 중에도 페이지네이션이 남고 표는 aria-busy 이며 이전 행은 보이되 inert 다 (초점은 E2E)', async () => {
      const list = pagedList();
      const { user } = renderAnalytics(c.ui(), { path: c.path, handlers: [list.handler] });
      await screen.findByText(firstRowName, { exact: true });

      list.state.gate = createGate();
      const before = list.state.calls.length;
      await user.click(within(nav()).getByRole('button', { name: '다음 페이지' }));
      await waitFor(() => expect(list.state.calls.length).toBeGreaterThan(before));
      expect(nav()).toBeInTheDocument();
      const table = screen.getByRole('table', { name: c.tableName });
      expect(table).toHaveAttribute('aria-busy', 'true');
      // 이전 행은 보이되 키보드로 닿지 않는다(tbody inert)
      const old = screen.getByText(firstRowName, { exact: true });
      expect(old.closest('[inert]')).not.toBeNull();

      list.state.gate.release();
      expect(await screen.findByText(`${c.label} 2쪽 행`, { exact: true })).toBeInTheDocument();
      await waitFor(() => expect(table).not.toHaveAttribute('aria-busy', 'true'));
    });

    it('쪽 이동 중 검색어를 바꾸면 이전 행이 남지 않는다', async () => {
      const list = pagedList();
      const { user } = renderAnalytics(c.ui(), { path: c.path, handlers: [list.handler] });
      await screen.findByText(firstRowName, { exact: true });

      list.state.gate = createGate();
      await user.click(within(nav()).getByRole('button', { name: '다음 페이지' }));
      await waitFor(() => expect(list.state.calls.length).toBeGreaterThan(1));
      const before = list.state.calls.length;
      await user.type(screen.getByPlaceholderText(c.placeholder), '다른 조건');
      await waitFor(() => expect(list.state.calls.length).toBeGreaterThan(before));
      await waitFor(() => expect(screen.queryByText(firstRowName, { exact: true })).not.toBeInTheDocument());
      list.state.gate.release();
    });

    it('오프라인에서 다음 쪽으로 가면 오프라인 안내가 보이고 페이지네이션이 남으며 연결되면 채운다 (WD-982 리뷰 후속)', async () => {
      const list = pagedList();
      const { user } = renderAnalytics(c.ui(), { path: c.path, handlers: [list.handler] });
      await screen.findByText(firstRowName, { exact: true });

      onlineManager.setOnline(false);
      await user.click(within(nav()).getByRole('button', { name: '다음 페이지' }));

      // 캐시 없는 다음 쪽 조회가 오프라인에서 대기한다 — 흐린 이전 행만 남지 않고 안내를 보이며, 페이지네이션은 남는다
      const notice = await screen.findByText(OFFLINE_NOTICE);
      expect(nav()).toBeInTheDocument();
      // 안내가 흐림·inert 밖에서 노출된다 — 스크린리더에 들리고 비활성처럼 보이지 않는다
      expect(screen.getByRole('table', { name: c.tableName })).not.toHaveAttribute('aria-busy', 'true');
      const status = screen.getAllByRole('status').find((el) => el.textContent?.includes('인터넷 연결이 없어'))!;
      expect(status.closest('[inert]')).toBeNull();
      expect(notice).toBeInTheDocument();

      onlineManager.setOnline(true);
      expect(await screen.findByText(`${c.label} 2쪽 행`, { exact: true })).toBeInTheDocument();
    });

    it('오프라인에서 검색어를 바꾸면 빈 안내 대신 연결 안내가 보이고 연결되면 채운다 (WD-1025)', async () => {
      const list = pagedList();
      const { user } = renderAnalytics(c.ui(), { path: c.path, handlers: [list.handler] });
      await screen.findByText(firstRowName, { exact: true });

      // 오프라인에서 캐시 없는 검색어로 바꾸면 조회가 대기한다 — 「결과가 없습니다」로 오해시키면 안 된다
      onlineManager.setOnline(false);
      await user.type(screen.getByPlaceholderText(c.placeholder), '다른 조건');
      expect(await screen.findByText(OFFLINE_NOTICE)).toBeInTheDocument();
      expect(screen.queryByText(c.emptyText)).not.toBeInTheDocument();
      expect(screen.queryByText(/에 대한 결과가 없습니다/)).not.toBeInTheDocument();

      // 연결되면 자동으로 다시 불러와 행을 채우고 안내는 사라진다
      onlineManager.setOnline(true);
      expect(await screen.findByText(firstRowName, { exact: true })).toBeInTheDocument();
      expect(screen.queryByText(/인터넷 연결이 없어/)).not.toBeInTheDocument();
    });

    it('다음 쪽이 실패해도 페이지네이션이 남고 이전 쪽으로 돌아간다 (초점 유지는 E2E)', async () => {
      const list = pagedList();
      list.state.failPage = 1;
      const { user } = renderAnalytics(c.ui(), { path: c.path, handlers: [list.handler] });
      await screen.findByText(firstRowName, { exact: true });

      await user.click(within(nav()).getByRole('button', { name: '다음 페이지' }));
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(nav()).toBeInTheDocument();

      await user.click(within(nav()).getByRole('button', { name: '이전 페이지' }));
      expect(await screen.findByText(firstRowName, { exact: true })).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    });

    it('다음 쪽이 500 → 다시 시도 → 다시 500 이면 실패 안내와 「다시 시도」가 남는다 (초점 복귀는 E2E)', async () => {
      const list = pagedList();
      list.state.failPage = 1;
      const { user } = renderAnalytics(c.ui(), { path: c.path, handlers: [list.handler] });
      await screen.findByText(firstRowName, { exact: true });
      await user.click(within(nav()).getByRole('button', { name: '다음 페이지' }));
      expect(await screen.findByRole('alert')).toBeInTheDocument();

      const before = list.state.calls.length;
      await user.click(screen.getByRole('button', { name: '다시 시도' }));
      await waitFor(() => expect(list.state.calls.length).toBeGreaterThan(before));
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    });
  });

  describe(`${c.label} 목록 검색 debounce (WD-513·WD-597)`, () => {
    const TERM = 'abcdefghij';

    it('타이핑이 멈춘 뒤 최종 검색어로 한 번만 요청하고 중간 접두사 요청은 없다', async () => {
      const searches: string[] = [];
      renderAnalytics(c.ui(), {
        path: c.path,
        handlers: [
          http.get(`${API}${c.apiPath}`, ({ request }) => {
            const search = new URL(request.url).searchParams.get('search') ?? '';
            searches.push(search);
            return HttpResponse.json(
              createPageResponse([search ? c.item(99, `검색결과 ${search}`) : c.item(1, '초기 항목')]),
            );
          }),
        ],
      });
      await screen.findByText('초기 항목', { exact: true });

      // 키 사이 40ms 간격으로 쳐야 debounce(300ms)가 짧아졌을 때 중간 접두사 요청이 실제로 나가 잡힌다
      await slowTyper.type(screen.getByRole('textbox', { name: c.placeholder }), TERM);

      // 결과 목록이 최종 검색어 응답으로 갱신된다
      expect(await screen.findByText(`검색결과 ${TERM}`, { exact: true })).toBeInTheDocument();
      expect(screen.queryByText('초기 항목', { exact: true })).not.toBeInTheDocument();
      // 늦게 나가는 중간 요청까지 본 뒤 센다 — 최종 검색어 요청은 정확히 1회, 중간 접두사 요청은 0회
      await expectNoRequest(searches);
      const withSearch = searches.filter((s) => s !== '');
      expect(withSearch.filter((s) => s === TERM)).toHaveLength(1);
      expect(withSearch.filter((s) => s !== TERM)).toEqual([]);
    });

    it('2쪽에서 검색하면 첫 쪽으로 한 번만 요청하고, 빈 결과의 「검색 초기화」가 기다리지 않고 반영된다 (초점은 E2E)', async () => {
      const calls: { search: string; page: string }[] = [];
      const { user } = renderAnalytics(c.ui(), {
        path: c.path,
        handlers: [
          http.get(`${API}${c.apiPath}`, ({ request }) => {
            const params = new URL(request.url).searchParams;
            const search = params.get('search') ?? '';
            const page = params.get('page') ?? '0';
            calls.push({ search, page });
            // 'zzz' 로 시작하는 검색어는 결과 없음 — 빈 상태 검증용
            if (search.startsWith('zzz')) return HttpResponse.json(createPageResponse([]));
            // 검색 결과·검색 없는 목록 모두 3쪽짜리 — 페이지네이션이 보여야 현재 쪽(aria-current)을 확인할 수 있다
            return HttpResponse.json(
              search
                ? createPageResponse([c.item(99, `검색결과 ${search}`)], { page: Number(page), totalElements: 30 })
                : createPageResponse([c.item(Number(page) + 1, `항목 p${page}`)], { page: Number(page), totalElements: 30 }),
            );
          }),
        ],
      });
      await screen.findByText('항목 p0', { exact: true });
      await user.click(screen.getByRole('button', { name: '2 페이지' }));
      await screen.findByText('항목 p1', { exact: true });
      calls.length = 0;

      const input = screen.getByRole('textbox', { name: c.placeholder });
      // 키 사이 40ms 간격 — debounce 가 짧아지면 중간 접두사 요청이 나가 아래 단언이 깨진다
      await slowTyper.type(input, TERM);
      // 입력 칸은 매 글자 즉시 보인다(제어 입력)
      expect(input).toHaveValue(TERM);

      // 결과 목록이 최종 검색어 응답으로 갱신되고, 쪽은 첫 쪽으로 돌아간다
      expect(await screen.findByText(`검색결과 ${TERM}`, { exact: true })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '1 페이지' })).toHaveAttribute('aria-current', 'page');
      await expectNoRequest(calls, 400);
      // 최종 검색어 요청 1회(첫 쪽), 그 외 요청 없음 — 중간 접두사·옛 검색어+첫 쪽·새 검색어+2쪽 모두 0회
      expect(calls).toEqual([{ search: TERM, page: '0' }]);

      // 결과 없는 검색어 → 빈 상태에 검색어 표시
      await user.clear(input);
      await slowTyper.type(input, 'zzz');
      expect(await screen.findByText("'zzz'", { exact: true })).toBeInTheDocument();
      expect(screen.getByText('에 대한 결과가 없습니다.')).toBeInTheDocument();
      await expectNoRequest(calls, 400);
      calls.length = 0;

      // 「검색 초기화」: debounce 를 기다리지 않고 바로 입력 칸을 비우고 전체 목록(캐시)으로 돌아간다
      await user.click(screen.getByRole('button', { name: '검색 초기화' }));
      await waitFor(() => expect(input).toHaveValue(''), { timeout: 250 });
      expect(await screen.findByText('항목 p0', { exact: true })).toBeInTheDocument();
      // 초기화 뒤 옛 검색어(zzz)로 늦게 나가는 요청이 없다
      await expectNoRequest(calls, 400);
      expect(calls.filter((x) => x.search !== '')).toEqual([]);
    });
  });
}

describe('쿼리 목록 — 검색 중 탭 전환·지우기(X) (WD-513)', () => {
  it('검색 중 탭을 바꾸면 옛 검색어로 새 탭을 요청하지 않고, 지우기(X)는 기다리지 않고 바로 반영된다', async () => {
    const calls: { shared: boolean; search: string }[] = [];
    const { user } = renderAnalytics(<QueryListPage />, {
      path: '/analytics/queries',
      handlers: [
        http.get(`${API}/analytics/queries`, ({ request }) => {
          const params = new URL(request.url).searchParams;
          const search = params.get('search') ?? '';
          calls.push({ shared: params.get('sharedOnly') === 'true', search });
          return HttpResponse.json(
            createPageResponse([
              search ? createSavedQueryListItem({ id: 99, name: `검색결과 ${search}` }) : createSavedQueryListItem({ id: 1, name: '초기 항목' }),
            ]),
          );
        }),
      ],
    });
    await screen.findByText('초기 항목', { exact: true });
    const input = screen.getByRole('textbox', { name: '쿼리 검색...' });

    // 지우기(X): 검색이 반영된 뒤 X 를 누르면 debounce(300ms)를 기다리지 않고 바로 전체 목록으로 돌아간다.
    // (검색 없는 첫 목록은 캐시에 있어 새 요청 없이 즉시 그려진다 — 250ms 안에 보여야 대기 없이 반영된 것)
    await user.type(input, 'abc');
    await screen.findByText('검색결과 abc', { exact: true });
    await user.click(screen.getByRole('button', { name: '검색어 지우기' }));
    await waitFor(() => expect(screen.getByText('초기 항목', { exact: true })).toBeInTheDocument(), { timeout: 250 });
    expect(input).toHaveValue('');

    // 탭 전환: 검색어를 넣은 채 「공유됨」 으로 바꾸면 공유 탭 요청에 옛 검색어(abc)가 실리지 않는다
    await user.type(input, 'abc');
    await screen.findByText('검색결과 abc', { exact: true });
    await user.click(screen.getByRole('tab', { name: '공유됨' }));
    await waitFor(() => expect(calls.some((x) => x.shared)).toBe(true));
    // 공유 탭 요청이 나간 뒤에도 옛 검색어를 실은 요청이 늦게 나가지 않는다
    await expectNoRequest(() => calls.filter((x) => x.shared && x.search !== ''));
    expect(calls.filter((x) => x.shared && x.search !== '')).toEqual([]);
  });
});
