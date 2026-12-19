/**
 * 데이터셋 목록 행 재렌더 시험(WD-1394) — E2E dataset-list-row-rerender.spec.ts 에서 옮김.
 * 「새 데이터셋」 모달·「저장 방식」 필터 같은 페이지 상태가 바뀔 때 목록 행이 다시 그려지지 않는지(행 memo + 안정된 콜백)를
 * 「행이 렌더했는가」라는 결정적 사실로 검증한다. 시간(ms)은 재지 않는다.
 *
 * 세는 법: 제품 코드를 건드리지 않고 './components/DatasetListRow' 를 vi.mock 해, 실제 행을 감싸는 memo 껍데기로 바꾼다.
 * 껍데기는 실제 행과 같은 얕은 props 비교(memo)를 하므로, 부모가 넘기는 props(콜백·행 데이터)가 안정적이면 건너뛰고
 * 하나라도 새 참조면 렌더한다 — 껍데기의 렌더 횟수가 곧 「행이 다시 그려졌는가」다. 행 id 별로 쌓아 어느 행인지 가린다.
 * (React.Profiler 는 안쪽이 건너뛰어도 바깥 껍데기가 렌더하면 불려 쓸 수 없었다.)
 * 한계: 실제 행의 memo 자체를 지워도 껍데기 memo 가 같은 일을 해 렌더 수로는 못 잡는다 — 그래서 실제 행이 memo 컴포넌트인지를 따로 단언한다.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { memo } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDatasets } from '../../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { DATASET_WRITE_PERMISSIONS } from '../../../e2e/fixtures/dataset.fixture';
import { sleep } from '../admin/adminShared.test-helpers';
import type { DatasetListRowProps } from './components/DatasetListRow';
import { API, expectQueriesSettled, listCapture, renderDatasetList } from './dataTest.test-helpers';

const ROW_COUNT = 30;

/** 행 id 별 실제 행 렌더 횟수 — vi.mock 팩토리가 끌어올려져도 쓸 수 있게 vi.hoisted 로 둔다 */
const rowRenders = vi.hoisted(() => {
  const state = {
    byId: {} as Record<number, number>,
    total: 0,
    /** 렌더 한 번을 센다 — 컴포넌트 안에서 바깥 변수를 직접 고치지 않게 함수로 감싼다 */
    record(id: number) {
      state.byId[id] = (state.byId[id] ?? 0) + 1;
      state.total += 1;
    },
  };
  return state;
});

vi.mock('./components/DatasetListRow', async () => {
  const actual = await vi.importActual<typeof import('./components/DatasetListRow')>('./components/DatasetListRow');
  const Real = actual.DatasetListRow;
  /** 렌더될 때마다 행 id 별로 센 뒤 실제 행을 그린다 */
  const CountingRow = memo(function CountingRow(props: DatasetListRowProps) {
    rowRenders.record(props.dataset.id);
    return <Real {...props} />;
  });
  return { ...actual, DatasetListRow: CountingRow };
});

afterEach(() => {
  rowRenders.byId = {};
  rowRenders.total = 0;
  vi.restoreAllMocks();
});

/** 지금까지의 행별 렌더 횟수 사본 — 전·후를 비교하려고 복사한다 */
function snapshot() {
  return { byId: { ...rowRenders.byId }, total: rowRenders.total };
}

/**
 * 30행 목록을 쓰기 권한으로 열고 행이 다 그려져 렌더가 가라앉을 때까지 기다린다.
 * 가라앉음 = 총 렌더 수가 이어서 두 번(사이에 이벤트 루프 한 바퀴) 같음 — 고정 대기가 아니라 상태 조건이다.
 * 즐겨찾기 PUT 이 오면 그 id 만 isFavorite=true 로 응답한다.
 */
async function openList() {
  const favorited = new Set<number>();
  const puts: { method: string; path: string }[] = [];
  const list = listCapture(() =>
    createPageResponse(
      createDatasets(ROW_COUNT).map((d) => ({ ...d, isFavorite: favorited.has(d.id) })),
      { size: 50 },
    ),
  );
  const favorite = http.put(`${API}/datasets/:id/favorite`, ({ request, params }) => {
    puts.push({ method: request.method, path: new URL(request.url).pathname });
    favorited.add(Number(params.id));
    return HttpResponse.json({ favorited: true });
  });
  const view = renderDatasetList('/data/datasets?size=50', [list.handler, favorite], { permissions: DATASET_WRITE_PERMISSIONS });
  await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(ROW_COUNT + 1));
  await settled(view.queryClient);
  return { puts, view };
}

/** 조회가 모두 끝나고 렌더 수가 더 늘지 않을 때까지 기다린다 */
async function settled(queryClient: { isFetching: () => number }) {
  await expectQueriesSettled(queryClient);
  let last = -1;
  await waitFor(async () => {
    const now = rowRenders.total;
    const stable = now === last;
    last = now;
    await sleep(0);
    expect(stable).toBe(true);
  });
}

describe('데이터셋 목록 행 재렌더 없음 (WD-1394)', () => {
  it('실제 DatasetListRow 는 memo 컴포넌트다', async () => {
    const actual = await vi.importActual<typeof import('./components/DatasetListRow')>('./components/DatasetListRow');
    // memo 객체의 $$typeof — 렌더 수 시험은 껍데기 memo 에 가려 행 memo 제거를 못 보므로 여기서 직접 확인한다
    expect((actual.DatasetListRow as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for('react.memo'));
  });

  it('「새 데이터셋」 모달 열기·닫기는 목록 행을 다시 그리지 않는다', async () => {
    const { view } = await openList();
    const before = snapshot();
    // 센 것이 전 행을 실제로 봤다 — 못 봤다면 아래 0 단언이 공허하다
    expect(Object.keys(before.byId)).toHaveLength(ROW_COUNT);

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '새 데이터셋' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await settled(view.queryClient);

    expect(rowRenders.total - before.total).toBe(0);
  });

  // 회귀 가드: Radix Select 는 열림 상태를 자기 안에 두어 수정 전에도 행이 다시 그려지지 않았다(WD-1394 최종 리뷰).
  it('「저장 방식」 필터를 열어도 목록 행을 다시 그리지 않는다', async () => {
    const { view } = await openList();
    const before = snapshot();
    expect(Object.keys(before.byId)).toHaveLength(ROW_COUNT);

    const user = userEvent.setup();
    await user.click(screen.getByRole('combobox', { name: '저장 방식 필터' }));
    expect(await screen.findByRole('option', { name: '전체 저장방식' })).toBeInTheDocument();
    await settled(view.queryClient);

    expect(rowRenders.total - before.total).toBe(0);
  });

  it('즐겨찾기 토글 응답이 오면 그 행만 다시 그린다', async () => {
    const { puts, view } = await openList();
    const before = snapshot();

    fireEvent.click(screen.getByRole('button', { name: '데이터셋 1 즐겨찾기 추가' }));
    // 목록 재조회 응답이 화면에 반영될 때까지 — 첫 행 별이 「해제」로 바뀐다
    expect(await screen.findByRole('button', { name: '데이터셋 1 즐겨찾기 해제' })).toBeInTheDocument();
    await settled(view.queryClient);

    // 원하는 상태(추가)를 보내는 PUT /datasets/1/favorite (WD-388)
    expect(puts).toEqual([{ method: 'PUT', path: '/api/v1/datasets/1/favorite' }]);
    // 토글한 첫 행(id 1)은 다시 그렸고, 나머지 행은 하나도 다시 그리지 않았다
    const renderedOf = (id: number) => (rowRenders.byId[id] ?? 0) - (before.byId[id] ?? 0);
    expect(renderedOf(1)).toBeGreaterThanOrEqual(1);
    const others = Object.keys(rowRenders.byId)
      .map(Number)
      .filter((id) => id !== 1 && renderedOf(id) > 0);
    expect(others).toEqual([]);
  });
});
