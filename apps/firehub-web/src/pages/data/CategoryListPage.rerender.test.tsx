/**
 * 카테고리 목록 행 재렌더 시험(WD-1987) — 추가·수정 창의 열기·입력·닫기 같은 페이지 상태가 바뀔 때 목록 행이 다시 그려지지 않는지
 * (행 memo + 안정된 콜백)를 「행이 렌더했는가」라는 결정적 사실로 검증한다. 시간(ms)은 재지 않는다.
 *
 * 세는 법(본보기 DatasetListPage.rerender.test.tsx): './components/CategoryRow' 를 vi.mock 해, 실제 행을 감싸는 memo 껍데기로 바꾼다.
 * 껍데기는 실제 행과 같은 얕은 props 비교를 하므로 껍데기의 렌더 횟수가 곧 「행이 다시 그려졌는가」다. 행 id 별로 쌓아 어느 행인지 가린다.
 * 한계: 실제 행의 memo 자체를 지워도 껍데기 memo 에 가려 렌더 수로는 못 잡는다 — 그래서 실제 행이 memo 컴포넌트인지를 따로 단언한다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { memo } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import { createCategory } from '../../../e2e/factories/dataset.factory';
import CategoryListPage from './CategoryListPage';
import type { CategoryRowProps } from './components/CategoryRow';
import { API, dataBaseHandlers, waitForRowRendersSettled } from './dataTest.test-helpers';

const ROW_COUNT = 30;

/** 행 id 별 실제 행 렌더 횟수 — vi.mock 팩토리가 끌어올려져도 쓸 수 있게 vi.hoisted 안에서 만든다 */
const rowRenders = await vi.hoisted(async () => (await import('./rowRenderCounter.test-helpers')).createRowRenderCounter());

vi.mock('./components/CategoryRow', async () => {
  const actual = await vi.importActual<typeof import('./components/CategoryRow')>('./components/CategoryRow');
  const Real = actual.CategoryRow;
  /** 렌더될 때마다 행 id 별로 센 뒤 실제 행을 그린다 */
  const CountingRow = memo(function CountingRow(props: CategoryRowProps) {
    rowRenders.record(props.category.id);
    return <Real {...props} />;
  });
  return { ...actual, CategoryRow: CountingRow };
});

afterEach(() => {
  rowRenders.reset();
});

/**
 * 카테고리 30개를 쓰기·삭제 권한(dataBaseHandlers 기본값)으로 열고 렌더가 가라앉을 때까지 기다린다.
 * changed 를 켜면 그 뒤 조회는 카테고리 7 의 설명만 바꿔 답한다.
 */
async function openList() {
  const server = { changed: false };
  const list = http.get(`${API}/dataset-categories`, () =>
    HttpResponse.json(
      Array.from({ length: ROW_COUNT }, (_, i) =>
        createCategory({
          id: i + 1,
          name: `카테고리 ${i + 1}`,
          description: server.changed && i + 1 === 7 ? '바뀐 설명' : `설명 ${i + 1}`,
        }),
      ),
    ),
  );
  const view = renderScreen(<CategoryListPage />, {
    path: '/data/categories',
    handlers: [list, ...dataBaseHandlers()],
  });
  await waitFor(() => expect(screen.getAllByRole('button', { name: /편집$/ })).toHaveLength(ROW_COUNT));
  await waitForRowRendersSettled(rowRenders, view.queryClient);
  return { server, view };
}

describe('카테고리 목록 행 재렌더 없음 (WD-1987)', () => {
  it('CategoryRow 는 memo 컴포넌트다', async () => {
    const actual = await vi.importActual<typeof import('./components/CategoryRow')>('./components/CategoryRow');
    expect((actual.CategoryRow as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for('react.memo'));
  });

  it('추가 창 열기·첫 글자 입력·닫기는 행을 다시 그리지 않는다', async () => {
    const { view } = await openList();
    const before = rowRenders.snapshot();
    // 센 것이 전 행을 실제로 봤다 — 못 봤다면 아래 0 단언이 공허하다
    expect(Object.keys(before.byId)).toHaveLength(ROW_COUNT);

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '새 카테고리' }));
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByRole('textbox', { name: /^이름/ });
    await user.type(name, '가나다라');
    expect(name).toHaveValue('가나다라');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitForRowRendersSettled(rowRenders, view.queryClient);

    expect(rowRenders.total - before.total).toBe(0);
  });

  it('수정 창 열기·입력·닫기는 행을 다시 그리지 않는다', async () => {
    const { view } = await openList();
    const before = rowRenders.snapshot();
    expect(Object.keys(before.byId)).toHaveLength(ROW_COUNT);

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '카테고리 5 편집' }));
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByRole('textbox', { name: /^이름/ });
    await user.type(name, ' 고침');
    expect(name).toHaveValue('카테고리 5 고침');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitForRowRendersSettled(rowRenders, view.queryClient);

    expect(rowRenders.total - before.total).toBe(0);
  });

  it('재조회에서 한 카테고리만 바뀌면 그 행만 다시 그린다', async () => {
    const { server, view } = await openList();
    const before = rowRenders.snapshot();
    expect(Object.keys(before.byId)).toHaveLength(ROW_COUNT);

    server.changed = true;
    await view.queryClient.invalidateQueries({ queryKey: ['categories'] });
    expect(await screen.findByRole('cell', { name: '바뀐 설명' })).toBeInTheDocument();
    await waitForRowRendersSettled(rowRenders, view.queryClient);

    const rerendered = Object.keys(rowRenders.byId)
      .map(Number)
      .filter((id) => rowRenders.byId[id] > (before.byId[id] ?? 0));
    expect(rerendered).toEqual([7]);
  });
});
