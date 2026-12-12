/**
 * 쿼리 목록 화면 — 오류 행 검색 초기화 (WD-1422) — E2E query-list.spec.ts 의 같은 제목 시험을 happy-dom + MSW 로 옮긴 것.
 * 판정(「테스트 종류 판정」WD-1429): URL 상태·실패 상태·문구 → 새 테스트 기본인 vitest.
 * 흐름은 E2E 와 같다 — 목록 500 으로 진입해 오류 행이 뜨고 → 검색어를 넣으면 오류 행에 「검색 초기화」가 생기고 →
 * 누르면 검색어·쪽이 풀리며 성공 응답으로 다시 조회해 행이 보인다.
 * 같은 spec 의 기존 단언(오류 행은 검색 0건 안내가 아니다, WD-978)은 E2E 에 그대로 남는다.
 */
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import { createSavedQueryListItem } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import QueryListPage from './QueryListPage';

const SEARCH_PLACEHOLDER = '쿼리 검색...';

/** 내 권한 조회 — E2E authenticated fixture 와 같은 빈 목록(워크스페이스 전체 탭 없음). 화면이 읽는 유일한 부가 조회다 */
const permissionsHandler = http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([]));

/** 폴더 목록 — E2E setupQueryListMocks 와 같은 빈 목록. 폴더 셀은 목록 실패와 무관하게 미리 그려진다 */
const foldersHandler = http.get('/api/v1/analytics/queries/folders', () => HttpResponse.json([]));

/**
 * 목록 GET 응답을 시험 중에 바꿀 수 있는 핸들러 — E2E fixtures/list-retry 의 enterWithListError 와 같은 역할.
 * 처음엔 500(오류 행), setOutcome 이후 성공 응답을 돌려 재조회 결과를 만든다.
 */
function listOutcome() {
  let current: { status: number; body: unknown } = { status: 500, body: { message: '서버 오류' } };
  const handler = http.get('/api/v1/analytics/queries', () =>
    HttpResponse.json(current.body as object, { status: current.status }),
  );
  return {
    handler,
    setOutcome: (next: { status: number; body: unknown }) => {
      current = next;
    },
  };
}

describe('쿼리 목록 — 오류 행 검색 초기화 (WD-1422)', () => {
  it('검색이 걸린 오류 행의 「검색 초기화」를 누르면 검색이 풀리고 목록이 다시 조회된다', async () => {
    const list = listOutcome();
    const { user } = renderScreen(<QueryListPage />, {
      path: '/analytics/queries',
      handlers: [list.handler, foldersHandler, permissionsHandler],
    });

    // 첫 조회 500 — 오류 행(alert)이 뜬다. 아직 검색어가 없어 초기화 버튼은 없다
    expect(await screen.findByRole('alert')).toHaveTextContent('서버 오류');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();

    // 검색어가 걸리면 오류 행에 초기화가 붙는다 — 검색어만으로 목록이 비면 갇히지 않게 (WD-1422 반려 지적 ④)
    // 폴더가 아닌 검색어가 걸렸으므로 이름은 「필터 초기화」가 아니라 「검색 초기화」다 (WD-1241 기준)
    await user.type(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), '검색어');
    const reset = await screen.findByRole('button', { name: '검색 초기화' }, { timeout: 5_000 });

    // 누르기 전에 다음 응답을 성공으로 바꿔 둔다 — 재조회 없이는 성공 행이 나올 수 없다
    list.setOutcome({ status: 200, body: createPageResponse([createSavedQueryListItem({ id: 1, name: '복구 쿼리' })]) });
    await user.click(reset);

    // 검색이 풀렸고 성공 응답을 받아 오류 행 대신 행이 보인다
    expect(await screen.findByText('복구 쿼리', { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveValue('');
    // 검색어·쪽이 주소에 남지 않는다 — 이 목록은 검색어를 component 상태로 두므로 주소는 처음부터 쿼리를 갖지 않는다
    expect(window.location.search).not.toContain('q=');
  });
});