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
import { pressTabThenReturnFocus } from '@/test/tabPress';

import { createSavedQueryListItem } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { listOutcome } from './analyticsTest.test-helpers';
import QueryListPage from './QueryListPage';

const SEARCH_PLACEHOLDER = '쿼리 검색...';

/** 내 권한 조회 — E2E authenticated fixture 와 같은 빈 목록(워크스페이스 전체 탭 없음). 화면이 읽는 유일한 부가 조회다 */
const permissionsHandler = http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([]));

/** 폴더 목록 — 폴더까지 골라 초기화가 폴더까지 푸는지 보게 하기 위해 실제 폴더 하나를 준다(리뷰 후속 ③) */
const foldersHandler = http.get('/api/v1/analytics/queries/folders', () => HttpResponse.json(['매출 폴더']));

/** 목록 API 경로 — 공용 listCapture·listOutcome 에 넘긴다 */
const LIST_API = '/analytics/queries';

describe('쿼리 목록 — 오류 행 검색 초기화 (WD-1422)', () => {
  it('검색이 걸린 오류 행의 「검색 초기화」를 누르면 검색이 풀리고 목록이 다시 조회된다', async () => {
    const list = listOutcome(LIST_API);
    const { user } = renderScreen(<QueryListPage />, {
      path: '/analytics/queries',
      handlers: [list.handler, foldersHandler, permissionsHandler],
    });

    // 첫 조회 500 — 오류 행(alert)이 뜬다. 아직 검색어가 없어 초기화 버튼은 없다
    expect(await screen.findByRole('alert')).toHaveTextContent('서버 오류');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();

    // 검색어가 걸리면 오류 행에 초기화가 붙는다 — 검색어만으로 목록이 비면 갇히지 않게 (WD-1422 반려 지적 ④)
    // 폴더까지 함께 골라 둔다 — 초기화가 검색어뿐 아니라 폴더도 푸는지 요청 파라미터로 보게 하기 위함(리뷰 후속 ③)
    await user.click(screen.getByRole('combobox', { name: '폴더 필터' }));
    await user.click(await screen.findByRole('option', { name: '매출 폴더' }));
    // 폴더가 걸린 요청이 나갔는지 먼저 확인 — 초기화 뒤 없어지는 쪽이어야 공짜 단언이 아니다
    await expect.poll(() => list.seen.some((url) => new URL(url).searchParams.get('folder') === '매출 폴더'), {
      timeout: 5_000,
    }).toBe(true);

    // 폴더가 아닌 검색어가 걸렸으므로 이름은 「필터 초기화」가 아니라 「검색 초기화」다 (WD-1241 기준)
    await user.type(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), '검색어');
    const reset = await screen.findByRole('button', { name: '검색 초기화' }, { timeout: 5_000 });

    // 걸린 검색어는 목록 요청에도 실렸다 — 주소(q=) 단언은 검색어를 URL 에 안 써서 늘 통과하므로(리뷰 후속 ②) API 로 실려 갔는지로 잡는다
    await expect.poll(() => list.seen.some((url) => new URL(url).searchParams.get('search') === '검색어'), {
      timeout: 5_000,
    }).toBe(true);

    // 누르기 전에 다음 응답을 성공으로 바꿔 둔다 — 재조회 없이는 성공 행이 나올 수 없다
    list.setOutcome({ status: 200, body: createPageResponse([createSavedQueryListItem({ id: 1, name: '복구 쿼리' })]) });
    await user.click(reset);

    // 검색이 풀렸고 성공 응답을 받아 오류 행 대신 행이 보인다
    expect(await screen.findByText('복구 쿼리', { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveValue('');
    // 초기화 뒤 재조회는 검색어·폴더 없이 간다 — 주소(q=) 단언은 늘 통과한다(리뷰 후속 ②).
    // 「필터/검색 → API 파라미터 검증」대로 마지막 요청 파라미터로 확인한다(리뷰 후속 ③)
    const afterReset = new URL(list.seen.at(-1) ?? '');
    expect(afterReset.searchParams.has('search')).toBe(false);
    expect(afterReset.searchParams.has('folder')).toBe(false);
    expect(afterReset.searchParams.get('page')).toBe('0');
  });
});

describe('쿼리 목록 — 탭 초점 가드 (WD-1902)', () => {
  it('토스트가 되돌린 초점이 누른 탭을 되돌리지 않는다 (WD-1902)', async () => {
    renderScreen(<QueryListPage />, {
      path: '/analytics/queries',
      handlers: [listOutcome(LIST_API).handler, foldersHandler, permissionsHandler],
    });
    const mine = await screen.findByRole('tab', { name: '내 쿼리' });
    const shared = screen.getByRole('tab', { name: '공유됨' });
    pressTabThenReturnFocus(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), shared, mine);
    expect(shared).toHaveAttribute('aria-selected', 'true');
    expect(shared).toHaveFocus();
  });

  it('지금 탭을 다시 눌러도 검색어가 남는다 (WD-1902)', async () => {
    const list = listOutcome(LIST_API);
    const { user } = renderScreen(<QueryListPage />, {
      path: '/analytics/queries',
      handlers: [list.handler, foldersHandler, permissionsHandler],
    });
    const mine = await screen.findByRole('tab', { name: '내 쿼리' });
    const search = screen.getByPlaceholderText(SEARCH_PLACEHOLDER);
    await user.type(search, '검색어');
    // 검색이 요청에 실린 뒤에 누른다 — 늦게 도는 디바운스가 지워진 값을 되살려 통과하지 않게
    await expect.poll(() => list.seen.some((url) => new URL(url).searchParams.get('search') === '검색어'), {
      timeout: 5_000,
    }).toBe(true);
    await user.click(mine);
    expect(search).toHaveValue('검색어');
  });
});
