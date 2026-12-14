/**
 * 대시보드 목록 화면 — 오류 행 검색 초기화 (WD-1422) — E2E dashboard-list.spec.ts 의 같은 제목 시험을 happy-dom + MSW 로 옮긴 것.
 * 판정(「테스트 종류 판정」WD-1429): URL 상태·실패 상태·문구 → 새 테스트 기본인 vitest.
 * 흐름은 E2E 와 같다 — 목록 500 으로 진입해 오류 행이 뜨고 → 검색어를 넣으면 오류 행에 「검색 초기화」가 생기고 →
 * 누르면 검색어·쪽이 풀리며 성공 응답으로 다시 조회해 행이 보인다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { authHandlers, shellHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';

import { createDashboardListItem } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import DashboardListPage from './DashboardListPage';

const SEARCH_PLACEHOLDER = '대시보드 검색...';

/** 내 권한 조회 — E2E authenticated fixture 와 같은 빈 목록(워크스페이스 전체 탭 없음). 화면이 읽는 유일한 부가 조회다 */
const permissionsHandler = http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([]));

/**
 * 목록 GET 응답을 시험 중에 바꿀 수 있는 핸들러 — E2E fixtures/list-retry 의 enterWithListError 와 같은 역할.
 * 처음엔 500(오류 행), setOutcome 이후 성공 응답을 돌려 재조회 결과를 만든다.
 */
function listOutcome() {
  let current: { status: number; body: unknown } = { status: 500, body: { message: '서버 오류' } };
  /** 시험 중에 들어온 목록 GET 주소 — 초기화 뒤 재조회가 어떤 파라미터로 갔는지 잡아 보는 기록(리뷰 후속 ②·③) */
  const seen: string[] = [];
  const handler = http.get('/api/v1/analytics/dashboards', ({ request }) => {
    seen.push(request.url);
    return HttpResponse.json(current.body as object, { status: current.status });
  });
  return {
    handler,
    seen,
    setOutcome: (next: { status: number; body: unknown }) => {
      current = next;
    },
  };
}

describe('대시보드 목록 — 오류 행 검색 초기화 (WD-1422)', () => {
  it('검색이 걸린 오류 행의 「검색 초기화」를 누르면 검색이 풀리고 목록이 다시 조회된다', async () => {
    const list = listOutcome();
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
