/**
 * 필드 탭(DatasetColumnsTab) 화면 시험 (WD-1436) — 아래 E2E 를 옮겼다.
 *  - e2e/pages/data/dataset-columns-tab.spec.ts (필드 목록·확장 통계·필드 추가/수정/삭제·기본 키·병합 파이프라인 경고. 대표 정상 흐름 1건만 @wiring 으로 E2E 에 남김)
 *  - e2e/pages/data/dataset-columns-stats.spec.ts (상세 탭 전환·타입별 확장 통계·100% NULL 강조. spec 은 비어 삭제)
 *  - e2e/pages/data/dataset-column-name-duplicate.spec.ts 의 필드 탭 5건 (생성 화면 2건은 DatasetCreatePage.test.tsx 로 갔고 spec 은 삭제)
 * 대화상자 높이는 happy-dom 이 재지 못해 dataset-field-dialog-viewport.spec.ts 에 @layout 으로 남았다.
 * 왜 화면 하나에 모았나: 화면 시험은 파일마다 모듈 로딩에 수 초가 들어 잘게 나누지 않는다.
 */
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { type ReactElement, useEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { AINotificationPanel } from '@/components/ai/AINotificationPanel';
import { useDataset } from '@/hooks/queries/useDatasets';
import { offlineMessage } from '@/hooks/useOnlineStatus';
import { COMPOSING_ENTER, COMPOSING_ESCAPES, PLAIN_ENTER, pressEnterWhileComposing } from '@/test/ime';
import { renderScreen } from '@/test/renderScreen';
import type { DatasetDetailResponse } from '@/types/dataset';

import {
  createColumn,
  createColumnStats,
  createDatasetDetail,
  createDatasetReferences,
} from '../../../../e2e/factories/dataset.factory';
import { createGate, sleep } from '../../admin/adminShared.test-helpers';
import { API,captureRequests, dataBaseHandlers, datasetDetailHandlers, expectNoRequest, expectQueriesSettled, renderDatasetDetail, renderDataTabScreen, stubVirtualizerSize } from '../dataTest.test-helpers';
import { DatasetColumnsTab } from './DatasetColumnsTab';


/** 세 필드(id=PK·NOT NULL, name=NOT NULL, amount=NULL 허용)를 가진 데이터 있는 데이터셋 — E2E dataset-columns-tab 의 목업과 같다 */
const DATASET_5 = createDatasetDetail({
  id: 5,
  rowCount: 100,
  columns: [
    createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true, isNullable: false, columnOrder: 0 }),
    createColumn({ id: 2, columnName: 'name', displayName: '이름', dataType: 'TEXT', isPrimaryKey: false, isNullable: false, columnOrder: 1 }),
    createColumn({ id: 3, columnName: 'amount', displayName: '금액', dataType: 'INTEGER', isPrimaryKey: false, isNullable: true, columnOrder: 2 }),
  ],
});

/** name·amount 두 필드만 통계가 있다(id 는 없어 확장하면 통계 없음 안내가 나온다) */
const STATS_5 = [
  {
    columnName: 'name', dataType: 'TEXT', totalCount: 100, nullCount: 5, nullPercent: 5, distinctCount: 95,
    minValue: null, maxValue: null, avgValue: null,
    topValues: [{ value: 'Alice', count: 20 }, { value: 'Bob', count: 15 }], sampled: false,
  },
  {
    columnName: 'amount', dataType: 'INTEGER', totalCount: 100, nullCount: 0, nullPercent: 0, distinctCount: 50,
    minValue: '10', maxValue: '1000', avgValue: 305.5, topValues: [], sampled: false,
  },
];

/**
 * 필드 탭을 단독으로 올린다 — 통계·참조·상세 조회와 기본 조회(권한·저장소 기능)를 함께 건다.
 * @param opts.stats 통계 응답(기본 빈 목록)
 * @param opts.handlers 이 시험의 핸들러(아래 기본보다 우선)
 * @param opts.permissions 내 권한 코드(기본: 데이터셋 쓰기 권한 전체)
 * @param opts.ui 탭을 감싸 그릴 때(기본: 탭 단독)
 */
function renderColumnsTab(
  dataset: DatasetDetailResponse,
  opts: { stats?: unknown[]; handlers?: RequestHandler[]; permissions?: string[]; ui?: ReactElement } = {},
) {
  const { stats = [], handlers = [], permissions, ui } = opts;
  return renderScreen(ui ?? <DatasetColumnsTab dataset={dataset} datasetId={dataset.id} />, {
    handlers: [
      ...handlers,
      http.get(`${API}/datasets/${dataset.id}/stats`, () => HttpResponse.json(stats)),
      http.get(`${API}/datasets/${dataset.id}/references`, () =>
        HttpResponse.json(createDatasetReferences({ datasetId: dataset.id })),
      ),
      ...datasetDetailHandlers(dataset.id, { detail: dataset }),
      ...dataBaseHandlers({ permissions }),
    ],
  });
}

/** 필드명 칸이 정확히 columnName 인 표 행 — 「name」이 「amount」 같은 다른 행과 섞이지 않게 칸 글자로 찾는다 */
function rowOf(columnName: string): HTMLElement {
  const row = screen.getAllByRole('row').find((r) => within(r).queryByText(columnName, { exact: true }));
  if (!row) throw new Error(`필드 행을 찾지 못했습니다: ${columnName}`);
  return row;
}

/** 목록과 권한 조회가 끝날 때까지 기다린다 — 쓰기 진입점(필드 추가)은 내 권한이 도착해야 그려진다(WD-139) */
async function findColumnsHeading() {
  const heading = await screen.findByRole('heading', { name: /필드 목록/ });
  await screen.findByRole('button', { name: '필드 추가' });
  return heading;
}

/**
 * 같은 탭 인스턴스를 둔 채 데이터 건수만 바꾸는 시험용 틀 (WD-1837) — renderScreen 의 rerender 는 Provider 를 벗기므로 쓰지 않는다.
 */
function RowCountHost({ dataset }: { dataset: DatasetDetailResponse }) {
  const [rowCount, setRowCount] = useState(dataset.rowCount);
  return (
    <>
      <button type="button" onClick={() => setRowCount(0)}>시험: 0건</button>
      <button type="button" onClick={() => setRowCount(100)}>시험: 100건</button>
      <DatasetColumnsTab dataset={{ ...dataset, rowCount }} datasetId={dataset.id} />
    </>
  );
}

/** 탭을 떠나 필드 탭이 사라지는 것을 흉내 내는 틀 — 알림 영역은 남는다 (WD-1870) */
function LeavableTab({ dataset }: { dataset: DatasetDetailResponse }) {
  const [left, setLeft] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setLeft(true)}>시험: 탭 떠나기</button>
      {!left && <DatasetColumnsTab dataset={dataset} datasetId={dataset.id} />}
    </>
  );
}

/** 상세 조회를 따라 다시 그리는 틀 — 순서 저장 뒤 재조회한 새 순서가 표에 반영되는지 보려면 필요하다 (WD-1853) */
function LiveColumnsTab({ id }: { id: number }) {
  const { data } = useDataset(id);
  return data ? <DatasetColumnsTab dataset={data} datasetId={id} /> : null;
}

/**
 * 순서 저장을 붙들 수 있는 상태 서버를 건 필드 탭 (WD-1853) — 저장이 성공하면 상세 재조회가 새 순서로 답한다.
 * @param opts.status 순서 저장 응답 코드(기본 200)
 * @returns release — 붙든 순서 저장을 푼다(그 뒤의 저장은 붙들지 않는다)
 */
async function renderReorderTab(opts: { status?: number } = {}) {
  const { status = 200 } = opts;
  let columns = DATASET_5.columns;
  const gate = createGate();
  const put = captureRequests('put', '/datasets/5/columns/reorder', async ({ body }) => {
    await gate.promise;
    if (status !== 200) return HttpResponse.json({ message: '순서 저장 실패' }, { status });
    const { columnIds } = body as { columnIds: number[] };
    columns = columnIds.map((id) => columns.find((c) => c.id === id)!);
    return HttpResponse.json({});
  });
  const view = renderColumnsTab(DATASET_5, {
    stats: STATS_5,
    ui: <LiveColumnsTab id={5} />,
    handlers: [put.handler, http.get(`${API}/datasets/5`, () => HttpResponse.json({ ...DATASET_5, columns }))],
  });
  await findColumnsHeading();
  return { ...view, put, release: () => gate.release() };
}

/** 펼치기 버튼을 이름·펼침 상태로 찾는다 */
function expandToggle(column: string, expanded: boolean) {
  return screen.getByRole('button', { name: `${column} 통계 펼치기`, expanded });
}

describe('필드 탭 — 목록·확장 통계', () => {
  it('필드 목록이 렌더링되고 PK / 데이터 타입 / null 허용 여부 / Distinct 가 표시된다', async () => {
    renderColumnsTab(DATASET_5, { stats: STATS_5 });

    expect(await screen.findByRole('heading', { name: /필드 목록 \(3개\)/ })).toBeInTheDocument();
    expect(screen.getByText('PK', { exact: true })).toBeInTheDocument();
    // id 는 NOT NULL(불허), amount 는 NULL 허용 — 행마다 글자가 맞아야 한다
    expect(within(rowOf('id')).getByText('불허')).toBeInTheDocument();
    expect(within(rowOf('amount')).getByText('허용')).toBeInTheDocument();
    // 필드명 칸
    expect(screen.getByRole('cell', { name: 'name' })).toBeInTheDocument();
    // Distinct 배지 — 통계가 도착한 뒤
    expect(await screen.findByText('95')).toBeInTheDocument();
    expect(screen.getByText('50')).toBeInTheDocument();
  });

  // WD-1255: 빈 머리글 칸이라 스크린리더가 열 이름을 읽지 못했다 — sr-only 이름이 머리글(thead)에 정확히 하나 있어야 한다.
  it('필드 표 펼치기 열 머리글이 스크린리더 이름을 가진다 (WD-1255)', async () => {
    renderColumnsTab(DATASET_5, { stats: STATS_5 });
    await findColumnsHeading();

    expect(screen.getAllByRole('columnheader', { name: '펼치기' })).toHaveLength(1);
  });

  it('NullProgressBar — nullPercent 가 표시된다', async () => {
    renderColumnsTab(DATASET_5, { stats: STATS_5 });
    await findColumnsHeading();

    expect(await screen.findByText('5.0%')).toBeInTheDocument();
    expect(screen.getAllByText('0.0%').length).toBeGreaterThan(0);
  });

  it('행 확장 버튼 클릭 시 문자열 통계(상위 빈도 값)가 렌더된다', async () => {
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5 });
    await screen.findByText('5.0%');

    await user.click(within(rowOf('name')).getAllByRole('button')[0]);

    expect((await screen.findAllByText('Alice')).length).toBeGreaterThan(0);
  });

  it('숫자 컬럼 확장 시 최솟값/최댓값/평균값이 표시된다', async () => {
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5 });
    await screen.findByText('5.0%');

    await user.click(within(rowOf('amount')).getAllByRole('button')[0]);

    expect((await screen.findAllByText('최솟값')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('최댓값').length).toBeGreaterThan(0);
    expect(screen.getAllByText('평균값').length).toBeGreaterThan(0);
    // 통계 응답 값: minValue='10', maxValue='1000', avgValue=305.5
    expect(screen.getAllByText('10').length).toBeGreaterThan(0);
    expect(screen.getAllByText('1000').length).toBeGreaterThan(0);
    expect(screen.getAllByText('305.50').length).toBeGreaterThan(0);
  });

  // 스크린 리더의 버튼 목록에서 어느 필드의 동작인지 구별되어야 한다. 비활성 버튼(첫 행의 위로 이동 등)도 이름은 갖는다
  it('행 버튼 이름에 필드 이름이 들어가 행마다 다르다 (WD-1838)', async () => {
    renderColumnsTab(DATASET_5, { stats: STATS_5 });
    await findColumnsHeading();

    for (const col of ['id', 'name', 'amount']) {
      const row = within(rowOf(col));
      for (const action of ['위로 이동', '아래로 이동', '편집', '삭제']) {
        expect(row.getByRole('button', { name: `${col} ${action}` })).toBeInTheDocument();
      }
    }
  });

  it('통계 확장 — 정수 필드는 NULL 요약과 최솟값/최댓값/평균값 카드, 응답 값이 그대로 보인다', async () => {
    const { user } = renderColumnsTab(createDatasetDetail({ id: 1 }), { stats: createColumnStats() });
    await screen.findByText('0.0%');

    await user.click(within(rowOf('id')).getAllByRole('button')[0]);

    expect(await screen.findByText(/NULL: 0 \/ 100/)).toBeInTheDocument();
    expect(screen.getByText('최솟값')).toBeInTheDocument();
    expect(screen.getByText('최댓값')).toBeInTheDocument();
    expect(screen.getByText('평균값')).toBeInTheDocument();
    // minValue='1', maxValue='100', avgValue=50.5
    expect(screen.getByText('50.50')).toBeInTheDocument();
  });

  it('Distinct 배지가 통계 값(id 100, name 95)으로 렌더링된다', async () => {
    renderColumnsTab(createDatasetDetail({ id: 1 }), { stats: createColumnStats() });

    expect(await screen.findByText('100')).toBeInTheDocument();
    expect(screen.getByText('95')).toBeInTheDocument();
  });

  it('통계가 없을 때(rowCount=0) 확장 버튼이 비활성화된다', async () => {
    renderColumnsTab(createDatasetDetail({ id: 1, rowCount: 0 }));
    await findColumnsHeading();

    expect(within(rowOf('id')).getAllByRole('button')[0]).toBeDisabled();
  });

  // WD-1820: 펼치기 버튼은 아이콘뿐이라 스크린리더가 「버튼」으로만 읽었다 — 필드별 이름과 펼침 상태가 있어야 한다.
  it('펼치기 버튼은 필드마다 다른 이름을 갖고 펼침 상태를 알린다 (WD-1820)', async () => {
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5 });
    await screen.findByText('5.0%');
    const toggle = (name: string, expanded: boolean) =>
      screen.getByRole('button', { name: `${name} 통계 펼치기`, expanded });

    for (const name of ['id', 'name', 'amount']) {
      expect(toggle(name, false)).toBeInTheDocument();
    }

    await user.click(toggle('name', false));
    expect(toggle('name', true)).toBeInTheDocument();
    expect((await screen.findAllByText('Alice')).length).toBeGreaterThan(0);

    await user.click(toggle('amount', false));
    expect(toggle('amount', true)).toBeInTheDocument();
    expect(toggle('name', false)).toBeInTheDocument();

    await user.click(toggle('amount', true));
    expect(toggle('amount', false)).toBeInTheDocument();
  });

  it('데이터가 없으면 펼치기 버튼은 이름이 있는 채 꺼져 있고 접힌 상태다 (WD-1820)', async () => {
    const { user } = renderColumnsTab(createDatasetDetail({ id: 1, rowCount: 0 }));
    await findColumnsHeading();

    const toggle = screen.getByRole('button', { name: 'id 통계 펼치기' });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('통계가 없는 필드를 펼치면 없다는 안내가 보인다 (WD-1837)', async () => {
    // STATS_5 에는 id 의 통계가 없다
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5 });
    await screen.findByText('5.0%');

    await user.click(expandToggle('id', false));

    expect(await screen.findByText('이 필드의 통계가 없습니다.')).toBeInTheDocument();
    expect(expandToggle('id', true)).toBeInTheDocument();
    expect(rowOf('id')).toHaveClass('bg-muted');
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();

    await user.click(expandToggle('id', true));

    expect(screen.queryByText('이 필드의 통계가 없습니다.')).not.toBeInTheDocument();
    expect(expandToggle('id', false)).toBeInTheDocument();
    expect(rowOf('id')).not.toHaveClass('bg-muted');
  });

  it('불러오는 중에 펼치면 까닭을 보이고 통계가 오면 그대로 패널로 바뀐다 (WD-1837)', async () => {
    const gate = createGate();
    const { user } = renderColumnsTab(DATASET_5, {
      handlers: [
        http.get(`${API}/datasets/5/stats`, async () => {
          await gate.promise;
          return HttpResponse.json(STATS_5);
        }),
      ],
    });
    await findColumnsHeading();

    await user.click(expandToggle('name', false));

    expect(await screen.findByText('통계를 불러오는 중입니다.')).toBeInTheDocument();
    expect(expandToggle('name', true)).toBeInTheDocument();

    gate.release();

    expect((await screen.findAllByText('Alice')).length).toBeGreaterThan(0);
    expect(screen.queryByText('통계를 불러오는 중입니다.')).not.toBeInTheDocument();
    expect(expandToggle('name', true)).toBeInTheDocument();
  });

  it('통계 조회가 실패하면 까닭과 다시 시도가 보이고, 다시 시도하면 통계가 열린다 (WD-1837)', async () => {
    let calls = 0;
    const { user } = renderColumnsTab(DATASET_5, {
      handlers: [
        http.get(`${API}/datasets/5/stats`, () => {
          calls += 1;
          return calls === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(STATS_5);
        }),
      ],
    });
    await findColumnsHeading();

    await user.click(expandToggle('name', false));
    expect(await screen.findByText('통계를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(expandToggle('name', true)).toBeInTheDocument();

    screen.getByRole('button', { name: '다시 시도' }).focus();
    await user.keyboard('{Enter}');

    expect((await screen.findAllByText('Alice')).length).toBeGreaterThan(0);
    expect(expandToggle('name', true)).toHaveFocus();
  });

  it('「다시 시도」에 초점이 있을 때 저절로 재조회돼도 초점은 펼치기 버튼에 남는다 (WD-1837)', async () => {
    const gate = createGate();
    let calls = 0;
    const { user, queryClient } = renderColumnsTab(DATASET_5, {
      handlers: [
        http.get(`${API}/datasets/5/stats`, async () => {
          calls += 1;
          if (calls === 1) return new HttpResponse(null, { status: 500 });
          await gate.promise;
          return HttpResponse.json(STATS_5);
        }),
      ],
    });
    await findColumnsHeading();
    await user.click(expandToggle('name', false));
    (await screen.findByRole('button', { name: '다시 시도' })).focus();

    // 다시 연결·캐시 무효화처럼 사용자가 누르지 않은 재조회
    act(() => {
      void queryClient.invalidateQueries({ queryKey: ['datasets', 5, 'stats'] });
    });

    expect(await screen.findByText('통계를 불러오는 중입니다.')).toBeInTheDocument();
    expect(expandToggle('name', true)).toHaveFocus();
    gate.release();
  });

  it('통계가 있으면 뒤 재조회가 실패해도 통계를 그대로 보인다 (WD-1837)', async () => {
    let calls = 0;
    const { user, queryClient } = renderColumnsTab(DATASET_5, {
      handlers: [
        http.get(`${API}/datasets/5/stats`, () => {
          calls += 1;
          return calls === 1 ? HttpResponse.json(STATS_5) : new HttpResponse(null, { status: 500 });
        }),
      ],
    });
    await screen.findByText('5.0%');
    await user.click(expandToggle('name', false));
    expect(await screen.findByText('상위 빈도 값')).toBeInTheDocument();

    act(() => {
      void queryClient.invalidateQueries({ queryKey: ['datasets', 5, 'stats'] });
    });
    await waitFor(() => expect(queryClient.getQueryState(['datasets', 5, 'stats'])?.status).toBe('error'));

    expect(screen.getByText('상위 빈도 값')).toBeInTheDocument();
    expect(screen.queryByText('통계를 불러오지 못했습니다.')).not.toBeInTheDocument();
  });

  it('다시 해도 같은 실패(404)에는 까닭만 보이고 다시 시도는 없다 (WD-1837)', async () => {
    const { user } = renderColumnsTab(DATASET_5, {
      handlers: [http.get(`${API}/datasets/5/stats`, () => new HttpResponse(null, { status: 404 }))],
    });
    await findColumnsHeading();

    await user.click(expandToggle('name', false));

    expect(await screen.findByText('통계를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('통계를 볼 권한이 없으면 권한 안내만 보이고 다시 시도는 없다 (WD-1837)', async () => {
    const { user } = renderColumnsTab(DATASET_5, {
      handlers: [http.get(`${API}/datasets/5/stats`, () => new HttpResponse(null, { status: 403 }))],
    });
    await findColumnsHeading();

    await user.click(expandToggle('name', false));

    expect(await screen.findByText('통계를 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toBeInTheDocument();
    expect(expandToggle('name', true)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('옛 통계에 없는 필드는 재조회가 끝날 때까지 불러오는 중으로 보인다 (WD-1837)', async () => {
    const gate = createGate();
    let calls = 0;
    const { user, queryClient } = renderColumnsTab(DATASET_5, {
      handlers: [
        http.get(`${API}/datasets/5/stats`, async () => {
          calls += 1;
          if (calls === 1) return HttpResponse.json(STATS_5);
          await gate.promise;
          return HttpResponse.json([...STATS_5, { ...STATS_5[1], columnName: 'id' }]);
        }),
      ],
    });
    await screen.findByText('5.0%');
    await user.click(expandToggle('id', false));
    expect(await screen.findByText('이 필드의 통계가 없습니다.')).toBeInTheDocument();

    act(() => {
      void queryClient.invalidateQueries({ queryKey: ['datasets', 5, 'stats'] });
    });

    expect(await screen.findByText('통계를 불러오는 중입니다.')).toBeInTheDocument();

    gate.release();

    expect(await screen.findByText('최솟값')).toBeInTheDocument();
    expect(screen.queryByText('통계를 불러오는 중입니다.')).not.toBeInTheDocument();
    expect(expandToggle('id', true)).toBeInTheDocument();
  });

  it('펼친 채 데이터가 0건이 되면 패널이 닫히고, 다시 생겨도 저절로 열리지 않는다 (WD-1837)', async () => {
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5, ui: <RowCountHost dataset={DATASET_5} /> });
    await screen.findByText('5.0%');
    await user.click(expandToggle('name', false));
    expect(await screen.findByText('상위 빈도 값')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '시험: 0건' }));

    expect(screen.queryByText('상위 빈도 값')).not.toBeInTheDocument();
    expect(expandToggle('name', false)).toBeDisabled();

    await user.click(screen.getByRole('button', { name: '시험: 100건' }));

    expect(expandToggle('name', false)).toBeEnabled();
    expect(screen.queryByText('상위 빈도 값')).not.toBeInTheDocument();
  });

  it('데이터가 0건이 되면 행과 머리에 옛 통계가 남지 않는다 (WD-1852)', async () => {
    // name 은 전부 NULL — 「비어있음」 표식과 빈 열 개수까지 함께 확인한다
    const stats = [{ ...STATS_5[0], nullCount: 100, nullPercent: 100 }, STATS_5[1]];
    const { user } = renderColumnsTab(DATASET_5, { stats, ui: <RowCountHost dataset={DATASET_5} /> });
    expect(await screen.findByTestId('empty-column-count')).toBeInTheDocument();
    expect(screen.getByTestId('empty-column-row')).toBeInTheDocument();
    expect(screen.getByText('비어있음')).toBeInTheDocument();
    expect(within(rowOf('amount')).getByText('50')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '시험: 0건' }));

    expect(screen.queryByTestId('empty-column-count')).not.toBeInTheDocument();
    expect(screen.queryByTestId('empty-column-row')).not.toBeInTheDocument();
    expect(screen.queryByText('비어있음')).not.toBeInTheDocument();
    expect(within(rowOf('amount')).queryByText('50')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '시험: 100건' }));

    expect(screen.getByTestId('empty-column-count')).toBeInTheDocument();
  });

  it('인터넷 연결이 없어 통계를 못 받으면 연결 안내를 보인다 (WD-1837)', async () => {
    const empty = { ...DATASET_5, rowCount: 0 };
    const { user } = renderColumnsTab(empty, { stats: STATS_5, ui: <RowCountHost dataset={empty} /> });
    // 0건이면 통계를 묻지 않는다 — 다른 조회를 마친 뒤 끊고 데이터를 만들어 통계 조회만 멈추게 한다
    await findColumnsHeading();
    try {
      act(() => onlineManager.setOnline(false));
      await user.click(screen.getByRole('button', { name: '시험: 100건' }));
      await user.click(expandToggle('name', false));

      expect(await screen.findByText(offlineMessage('통계를'))).toBeInTheDocument();
      expect(expandToggle('name', true)).toBeInTheDocument();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });

  // 조회 전용에는 「필드 추가」가 없어 findColumnsHeading 대신 통계 도착을 기다린다.
  it('조회 전용이어도 펼치기 버튼의 이름과 펼침 상태가 같다 (WD-1820)', async () => {
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5, permissions: ['dataset:read'] });
    await screen.findByText('5.0%');

    await user.click(screen.getByRole('button', { name: 'name 통계 펼치기', expanded: false }));

    expect(screen.getByRole('button', { name: 'name 통계 펼치기', expanded: true })).toBeInTheDocument();
  });

  /** 한 필드짜리 데이터셋과 그 통계를 올려 첫 행을 확장한다 */
  async function expandSingle(column: Parameters<typeof createColumn>[0], stat: Record<string, unknown>) {
    const dataset = createDatasetDetail({ id: 1, columns: [createColumn({ id: 1, isPrimaryKey: false, columnOrder: 0, ...column })] });
    const view = renderColumnsTab(dataset, {
      stats: [{ totalCount: 100, nullCount: 0, nullPercent: 0, minValue: null, maxValue: null, avgValue: null, topValues: [], sampled: false, ...stat }],
    });
    // 행의 NULL 비율이 보이면 통계가 도착한 것 — 시험마다 비율이 다르다
    await screen.findByText(`${Number(stat.nullPercent ?? 0).toFixed(1)}%`);
    await view.user.click(within(rowOf(column?.columnName ?? 'id')).getAllByRole('button')[0]);
    return view;
  }

  it.each([
    [0.004, '0.004'],
    [20.25, '20.25'],
  ])('DECIMAL 컬럼의 평균 %s 는 평균값 칸에 「%s」로 보인다 (WD-1881)', async (avgValue, text) => {
    await expandSingle(
      { columnName: 'rate', displayName: '비율', dataType: 'DECIMAL' },
      { columnName: 'rate', dataType: 'DECIMAL', distinctCount: 7, minValue: '0.001000', maxValue: '0.007000', avgValue },
    );

    expect((await screen.findByText('평균값')).nextElementSibling?.textContent).toBe(text);
  });

  it('TEXT 컬럼 확장 패널에서 상위 빈도 값이 표시된다', async () => {
    await expandSingle(
      { columnName: 'status', displayName: '상태', dataType: 'TEXT' },
      {
        columnName: 'status', dataType: 'TEXT', totalCount: 200, distinctCount: 3,
        topValues: [{ value: 'ACTIVE', count: 100 }, { value: 'INACTIVE', count: 60 }, { value: 'PENDING', count: 40 }],
      },
    );

    expect(await screen.findByText('상위 빈도 값')).toBeInTheDocument();
    expect(screen.getByText('ACTIVE', { exact: true })).toBeInTheDocument();
  });

  it('BOOLEAN 컬럼 확장 패널에서 True/False 비율이 표시된다', async () => {
    await expandSingle(
      { columnName: 'is_active', displayName: '활성', dataType: 'BOOLEAN' },
      {
        columnName: 'is_active', dataType: 'BOOLEAN', distinctCount: 2,
        topValues: [{ value: 'true', count: 75 }, { value: 'false', count: 25 }],
      },
    );

    expect(await screen.findByText('True / False 비율')).toBeInTheDocument();
    expect(screen.getByText(/T:75 \/ F:25/)).toBeInTheDocument();
  });

  it('DATE 컬럼 확장 패널에서 날짜 범위가 표시된다', async () => {
    await expandSingle(
      { columnName: 'created_at', displayName: '생성일', dataType: 'DATE' },
      { columnName: 'created_at', dataType: 'DATE', totalCount: 500, distinctCount: 365, minValue: '2023-01-01', maxValue: '2023-12-31' },
    );

    expect(await screen.findByText('2023-01-01')).toBeInTheDocument();
    expect(screen.getByText('2023-12-31')).toBeInTheDocument();
  });

  // (WD-1871) NULL 줄의 뒤 숫자도 표본의 행 수라, 안내가 첫 숫자보다 앞에 있어야 한다. 값이 모두 빈 열도 같다
  it.each([
    ['값이 있는', { nullCount: 0, nullPercent: 0, minValue: '0', maxValue: '100', avgValue: 55.3, topValues: [{ value: '50', count: 300 }] }],
    ['값이 모두 빈', { nullCount: 100000, nullPercent: 100, topValues: [] }],
  ])('표본으로 구한 통계는 안내가 첫 숫자(NULL 줄)보다 앞에 보인다 — %s 열 (WD-1871)', async (_kind, stat) => {
    await expandSingle(
      { columnName: 'score', displayName: '점수', dataType: 'INTEGER' },
      { columnName: 'score', dataType: 'INTEGER', totalCount: 100000, distinctCount: 1000, sampled: true, ...stat },
    );

    const notice = await screen.findByText(/샘플링된 통계/);
    const nullLine = screen.getByText(/^NULL:/);
    expect(notice.compareDocumentPosition(nullLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('전체로 구한 통계에는 표본 안내가 없다 (WD-1871)', async () => {
    await expandSingle(
      { columnName: 'score', displayName: '점수', dataType: 'INTEGER' },
      { columnName: 'score', dataType: 'INTEGER', distinctCount: 10, sampled: false },
    );

    expect(await screen.findByText(/^NULL:/)).toBeInTheDocument();
    expect(screen.queryByText(/샘플링된 통계/)).not.toBeInTheDocument();
  });
});

describe('필드 탭 — 통계 도착 알림 (WD-1852)', () => {
  /** 통계 응답을 gate 로 붙잡고 탭을 올린다 — 「불러오는 중에 펼침」을 만든다 */
  async function renderGated() {
    const gate = createGate();
    const view = renderColumnsTab(DATASET_5, {
      handlers: [
        http.get(`${API}/datasets/5/stats`, async () => {
          await gate.promise;
          return HttpResponse.json(STATS_5);
        }),
      ],
    });
    await findColumnsHeading();
    return { ...view, gate };
  }

  /** 도착 알림 영역 */
  const arrival = () => screen.getByTestId('column-stats-arrival');

  it('불러오는 중에 펼치면 도착했을 때 같은 status 영역이 필드 이름으로 알린다 (WD-1852)', async () => {
    const { user, gate } = await renderGated();
    // 영역은 도착 전부터 떠 있어야 낭독된다(WD-815)
    const region = arrival();
    expect(region).toHaveAttribute('role', 'status');

    await user.click(expandToggle('name', false));
    expect(await screen.findByText('통계를 불러오는 중입니다.')).toBeInTheDocument();
    expect(region).toBeEmptyDOMElement();

    gate.release();

    await waitFor(() => expect(region).toHaveTextContent('name 통계를 불러왔습니다.'));
    expect(arrival()).toBe(region);
  });

  it('통계가 이미 있던 필드를 펼치면 알리지 않고, 알린 뒤 접었다 다시 펼쳐도 알리지 않는다 (WD-1852)', async () => {
    const { user, gate } = await renderGated();
    await user.click(expandToggle('name', false));
    gate.release();
    await waitFor(() => expect(arrival()).toHaveTextContent('name 통계를 불러왔습니다.'));

    await user.click(expandToggle('name', true));
    expect(arrival()).toBeEmptyDOMElement();
    await user.click(expandToggle('name', false));
    expect(arrival()).toBeEmptyDOMElement();

    // 기다린 적 없이 펼친 다른 필드
    await user.click(expandToggle('amount', false));
    expect(arrival()).toBeEmptyDOMElement();
  });

  it('기다리다 접으면 도착해도 알리지 않는다 (WD-1852)', async () => {
    const { user, gate } = await renderGated();
    await user.click(expandToggle('name', false));
    await user.click(expandToggle('name', true));

    gate.release();

    expect(await screen.findByText('5.0%')).toBeInTheDocument();
    expect(arrival()).toBeEmptyDOMElement();
  });

  it('기다리다 다른 필드로 옮기면 지금 펼친 필드만 알린다 (WD-1852)', async () => {
    const { user, gate } = await renderGated();
    await user.click(expandToggle('name', false));
    await user.click(expandToggle('amount', false));

    gate.release();

    await waitFor(() => expect(arrival().textContent).toBe('amount 통계를 불러왔습니다.'));
  });

  it('실패 뒤 「다시 시도」로 도착해도 알린다 (WD-1852)', async () => {
    let calls = 0;
    const { user } = renderColumnsTab(DATASET_5, {
      handlers: [
        http.get(`${API}/datasets/5/stats`, () => {
          calls += 1;
          return calls === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(STATS_5);
        }),
      ],
    });
    await findColumnsHeading();
    await user.click(expandToggle('name', false));
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    expect(arrival()).toBeEmptyDOMElement();

    await user.click(retry);

    await waitFor(() => expect(arrival()).toHaveTextContent('name 통계를 불러왔습니다.'));
  });

  it('도착했는데 그 필드 통계만 없으면 「불러왔습니다」를 알리지 않는다 (WD-1852)', async () => {
    // STATS_5 에는 id 의 통계가 없다
    const { user, gate } = await renderGated();
    await user.click(expandToggle('id', false));

    gate.release();

    expect(await screen.findByText('이 필드의 통계가 없습니다.')).toBeInTheDocument();
    expect(arrival()).toBeEmptyDOMElement();
  });
});

describe('필드 탭 — 데이터 탭 미니 차트 팝오버', () => {
  it('데이터 탭 미니 차트 클릭 시 팝오버 통계 패널이 표시된다', async () => {
    const restore = stubVirtualizerSize();
    try {
      const dataset = createDatasetDetail({ id: 1 });
      renderDataTabScreen(dataset, [{ id: 1, name: '항목 1' }], {
        handlers: [http.get(`${API}/datasets/1/stats`, () => HttpResponse.json(createColumnStats()))],
      });

      // 컬럼 헤더의 미니 차트 — 「… 통계 보기」 이름의 버튼(WD-1805)
      fireEvent.click((await screen.findAllByRole('button', { name: /통계 보기/ }))[0]);

      expect(await screen.findByText('Total')).toBeInTheDocument();
      expect(screen.getByText('Null')).toBeInTheDocument();
      expect(screen.getByText('Distinct')).toBeInTheDocument();
    } finally {
      restore();
    }
  });
});

// (#91) 100% NULL 컬럼 시각 강조 — 행 강조 + 「비어있음」 배지 + 헤더 카운터
describe('필드 탭 — Null 100% 컬럼 강조 (#91)', () => {
  const dataset = createDatasetDetail({ id: 1 });
  const empty = { nullCount: 100, nullPercent: 100, distinctCount: 0, topValues: [] };

  it('nullPercent=100인 필드 행에 강조 + 「비어있음」 배지 + 헤더 카운터가 노출된다', async () => {
    renderColumnsTab(dataset, { stats: createColumnStats({ name: empty }) });

    // 헤더 카운터: 제목 밖 별도 요소에 「값이 모두 비어 있는 필드 1개」 (WD-1084)
    expect(await screen.findByTestId('empty-column-count')).toHaveTextContent(/^값이 모두 비어 있는 필드 1개$/);
    // 제목 이름에 경고 문구가 섞이지 않는다 (WD-1084)
    expect(screen.getByRole('heading', { level: 2, name: '필드 목록 (2개)' })).toBeInTheDocument();
    expect(screen.getAllByTestId('empty-column-row')).toHaveLength(1);
    expect(screen.getByText('비어있음', { exact: true })).toBeInTheDocument();
    // 샘플이 아닌 데이터셋의 배지 글자가 「샘플에서 비어있음」으로 바뀌지 않음을 지킨다 (WD-1093)
    expect(screen.queryByText('샘플에서 비어있음')).not.toBeInTheDocument();
  });

  it('빈 필드가 2개면 표시가 「값이 모두 비어 있는 필드 2개」다 (WD-1084)', async () => {
    renderColumnsTab(dataset, { stats: createColumnStats({ id: empty, name: empty }) });

    expect(await screen.findByTestId('empty-column-count')).toHaveTextContent(/^값이 모두 비어 있는 필드 2개$/);
    expect(screen.getAllByTestId('empty-column-row')).toHaveLength(2);
  });

  it('샘플 통계(10만 행 초과)로 센 빈 필드는 「샘플 기준」을 붙여 단정하지 않는다 (WD-1084)', async () => {
    renderColumnsTab(dataset, {
      stats: createColumnStats({ id: { sampled: true }, name: { ...empty, sampled: true } }),
    });

    expect(await screen.findByTestId('empty-column-count')).toHaveTextContent(/^값이 모두 비어 있는 필드 1개 \(샘플 기준\)$/);
  });

  it('100% NULL 컬럼이 없으면 카운터/배지/강조가 모두 노출되지 않는다', async () => {
    renderColumnsTab(dataset, { stats: createColumnStats() });
    await screen.findByText('95');

    expect(screen.queryByTestId('empty-column-count')).not.toBeInTheDocument();
    expect(screen.queryByTestId('empty-column-row')).not.toBeInTheDocument();
    // 부분 일치를 일부러 쓴다 — 「비어있음」·「샘플에서 비어있음」 어느 배지도 없어야 한다 (WD-1093)
    expect(screen.queryByText(/비어있음/)).not.toBeInTheDocument();
  });

  it('샘플 통계로 100% NULL 인 행은 「샘플에서 비어있음」 배지를 보인다 (WD-1093)', async () => {
    renderColumnsTab(dataset, {
      stats: createColumnStats({ id: { sampled: true }, name: { ...empty, sampled: true } }),
    });

    const emptyRow = await screen.findByTestId('empty-column-row');
    expect(within(emptyRow).getByText('샘플에서 비어있음', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('비어있음', { exact: true })).not.toBeInTheDocument();
  });
});

describe('필드 탭 — 필드 추가', () => {
  /** 필드 추가 대화상자를 연다 */
  async function openAddDialog(dataset: DatasetDetailResponse, handlers: RequestHandler[] = []) {
    const view = renderColumnsTab(dataset, { stats: STATS_5, handlers });
    await findColumnsHeading();
    await view.user.click(screen.getByRole('button', { name: '필드 추가' }));
    const dialog = await screen.findByRole('dialog');
    return { ...view, dialog };
  }

  it('필드 추가 버튼 클릭 시 ColumnDialog(add) 가 열린다', async () => {
    const { dialog } = await openAddDialog(DATASET_5);

    expect(dialog).toBeInTheDocument();
  });

  /** score 의 추가(POST)를 붙잡아 둔 채 창을 Esc 로 닫은 상태까지 만든다 — respond 는 gate 를 푼 뒤 보낼 응답이다 (WD-1870) */
  async function closeWhileAddingScore(respond: () => Response) {
    const gate = createGate();
    const add = captureRequests('post', '/datasets/5/columns', async () => {
      await gate.promise;
      return respond();
    });
    const { user, dialog } = await openAddDialog(DATASET_5, [add.handler]);
    await user.type(within(dialog).getByRole('textbox', { name: '필드명' }), 'score');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    await waitFor(() => expect(add.calls).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    return { user, gate };
  }

  it('필드 추가를 저장 중에 닫았다 다시 열면 저장 중인 폼이 보이고 끝나면 닫힌다 (WD-1870)', async () => {
    const { user, gate } = await closeWhileAddingScore(() => HttpResponse.json({}));

    await user.click(screen.getByRole('button', { name: '필드 추가' }));
    const reopened = await screen.findByRole('dialog');
    expect(within(reopened).getByRole('textbox', { name: '필드명' })).toHaveValue('score');

    gate.release();

    expect(await screen.findByText('「score」 필드가 추가되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '필드 추가' }));
    expect(within(await screen.findByRole('dialog')).getByRole('textbox', { name: '필드명' })).toHaveValue('');
  });

  it('필드 추가를 저장 중에 다시 열어 새로 친 이름은 앞 추가가 끝나도 창과 함께 남는다 (WD-1870)', async () => {
    const { user, gate } = await closeWhileAddingScore(() => HttpResponse.json({}));
    await user.click(screen.getByRole('button', { name: '필드 추가' }));
    const name = within(await screen.findByRole('dialog')).getByRole('textbox', { name: '필드명' });
    await user.clear(name);
    await user.type(name, 'age');

    gate.release();

    expect(await screen.findByText('「score」 필드가 추가되었습니다.')).toBeInTheDocument();
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByRole('button', { name: '추가' })).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: '필드명' })).toHaveValue('age');
  });

  it('필드 추가를 저장 중에 다시 열어 친 이름을 닫아 버리면 또 열어도 보낸 이름이다 (WD-1870)', async () => {
    const { user, gate } = await closeWhileAddingScore(() => HttpResponse.json({}));
    await user.click(screen.getByRole('button', { name: '필드 추가' }));
    const name = within(await screen.findByRole('dialog')).getByRole('textbox', { name: '필드명' });
    await user.clear(name);
    await user.type(name, 'age');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '필드 추가' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('textbox', { name: '필드명' })).toHaveValue('score');
    expect(within(dialog).getByRole('button', { name: '추가 중...' })).toBeInTheDocument();

    gate.release();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('표시명이 100자를 넘으면 칸 아래에 까닭을 보이고 요청을 보내지 않는다 (WD-1870)', async () => {
    const add = captureRequests('post', '/datasets/5/columns');
    const { user, dialog } = await openAddDialog(DATASET_5, [add.handler]);
    await user.type(within(dialog).getByRole('textbox', { name: '필드명' }), 'score');
    await user.click(within(dialog).getByRole('textbox', { name: '표시명' }));
    await user.paste('가'.repeat(101));
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    expect(await within(dialog).findByText('표시 이름은 100자 이하여야 합니다')).toBeInTheDocument();
    expect(add.calls).toHaveLength(0);
  });

  it('필드 추가를 저장 중에 닫은 채 실패하면 이름 든 알림을 보이고 다시 열면 빈 폼이다 (WD-1870)', async () => {
    const { user, gate } = await closeWhileAddingScore(() => HttpResponse.json({ message: '저장할 수 없습니다.' }, { status: 409 }));

    gate.release();

    expect(await screen.findByText('「score」 필드 추가에 실패했습니다 — 사유: 저장할 수 없습니다.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '필드 추가' }));
    expect(within(await screen.findByRole('dialog')).getByRole('textbox', { name: '필드명' })).toHaveValue('');
  });

  it('VARCHAR 타입 선택 시 최대 길이 입력 필드가 나타난다', async () => {
    const { user, dialog } = await openAddDialog(DATASET_5);

    // 기본 타입(TEXT)에서는 최대 길이 필드가 없다
    expect(within(dialog).queryByRole('spinbutton', { name: '최대 길이' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: '문자열(크기지정)' }));

    expect(await within(dialog).findByRole('spinbutton', { name: '최대 길이' })).toBeInTheDocument();
  });

  it('POST payload 검증 (필드명·표시명·타입)', async () => {
    const add = captureRequests('post', '/datasets/5/columns', () =>
      HttpResponse.json({ id: 10, columnName: 'score', displayName: '점수', dataType: 'INTEGER', maxLength: null, isNullable: true, isIndexed: false, isPrimaryKey: false, description: null, columnOrder: 3 }),
    );
    const { user, dialog } = await openAddDialog(DATASET_5, [add.handler]);

    await user.type(within(dialog).getByRole('textbox', { name: '필드명' }), 'score');
    await user.type(within(dialog).getByLabelText('표시명'), '점수');
    await user.click(within(dialog).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: '정수' }));
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    await waitFor(() => expect(add.calls).toHaveLength(1));
    expect(add.calls[0].body).toMatchObject({ columnName: 'score', displayName: '점수', dataType: 'INTEGER' });
  });

  // WD-95: 63자를 넘는 필드명은 PostgreSQL 이 잘라 저장해 값이 "-" 로 보였다 — 제출 단계에서 막고 POST 를 보내지 않는다.
  it('64자 필드명은 메시지가 보이고 POST 요청이 발생하지 않는다 (WD-95)', async () => {
    const add = captureRequests('post', '/datasets/5/columns');
    const { user, dialog } = await openAddDialog(DATASET_5, [add.handler]);

    await user.click(within(dialog).getByRole('textbox', { name: '필드명' }));
    await user.paste('c_' + 'x'.repeat(62));
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    expect(await screen.findByText('필드명은 63자 이하여야 합니다')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await expectNoRequest(add.calls);
  });

  // WD-99: 예약어는 서버 왕복 전에 이름 칸에서 막고, 중복 안내보다 먼저 보인다 — 목업은 "id" 를 일반 필드로 갖고 있어
  // 중복 검사가 먼저면 「이미 있는 필드명입니다」로 진짜 이유(예약어)를 가린다.
  it('예약 컬럼명(id) 제출 시 중복이 아니라 예약어 안내가 보이고 POST 요청이 발생하지 않는다', async () => {
    const add = captureRequests('post', '/datasets/5/columns');
    const { user, dialog } = await openAddDialog(DATASET_5, [add.handler]);

    await user.type(within(dialog).getByRole('textbox', { name: '필드명' }), 'id');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    expect(await within(dialog).findByText(/시스템 예약어라 쓸 수 없는 이름입니다/)).toBeInTheDocument();
    expect(within(dialog).queryByText('이미 있는 필드명입니다')).not.toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
    await expectNoRequest(add.calls);
  });

  it('지오메트리(좌표) 옵션을 선택할 수 있다 (#118)', async () => {
    const { user, dialog } = await openAddDialog(DATASET_5);

    await user.click(within(dialog).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: '지오메트리(좌표)' }));

    expect(within(dialog).getByRole('combobox')).toHaveTextContent('지오메트리(좌표)');
  });
});

describe('필드 탭 — 필드 수정', () => {
  /** 이름이 columnName 인 행의 편집 대화상자를 연다 */
  async function openEditDialog(dataset: DatasetDetailResponse, columnName: string, handlers: RequestHandler[] = []) {
    const view = renderColumnsTab(dataset, { stats: STATS_5, handlers });
    await findColumnsHeading();
    await view.user.click(within(rowOf(columnName)).getByRole('button', { name: `${columnName} 편집` }));
    const dialog = await screen.findByRole('dialog');
    return { ...view, dialog };
  }

  it('필드 편집 버튼 클릭 시 ColumnDialog(edit) 가 열리고 기존 값이 채워진다', async () => {
    const { dialog } = await openEditDialog(DATASET_5, 'name');

    expect(within(dialog).getByRole('heading', { name: '필드 수정' })).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: '필드명' })).toHaveValue('name');
  });

  // 설명 255자 초과 시 zod 검증에서 막히고, 에러 메시지가 화면에 표시되어야 한다 (#557)
  it('설명 255자 초과 시 에러 메시지가 표시되고 PUT 요청이 발생하지 않는다 (#557)', async () => {
    const update = captureRequests('put', '/datasets/5/columns/2');
    const { user, dialog } = await openEditDialog(DATASET_5, 'name', [update.handler]);

    // maxlength HTML 속성이 300자 입력을 막으므로 떼고 붙여 넣어 zod 검증이 실제로 동작하는지 본다
    const description = within(dialog).getByLabelText('설명');
    description.removeAttribute('maxlength');
    await user.click(description);
    await user.paste('x'.repeat(300));
    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    expect(await screen.findByText('설명은 255자 이하여야 합니다')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await expectNoRequest(update.calls);
  });

  // 수정 대화상자도 이름 칸 라벨(「필드명」)대로 안내해야 한다 (WD-1947 리뷰 후속)
  it('필드명을 비우고 수정하면 「필드명을 입력하세요」가 표시되고 PUT 요청이 발생하지 않는다', async () => {
    const update = captureRequests('put', '/datasets/5/columns/2');
    const { user, dialog } = await openEditDialog({ ...DATASET_5, rowCount: 0 }, 'name', [update.handler]);

    await user.clear(within(dialog).getByRole('textbox', { name: '필드명' }));
    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    expect(await screen.findByText('필드명을 입력하세요')).toBeInTheDocument();
    await expectNoRequest(update.calls);
  });

  // ColumnDialog 에서 PK 토글은 제거되었다 — PK 변경은 PrimaryKeysDialog 로 일원화 (#117)
  it('편집 대화상자에는 기본 키(PK) 체크박스가 노출되지 않는다 (#117)', async () => {
    const { dialog } = await openEditDialog(DATASET_5, 'name');

    expect(within(dialog).queryByRole('checkbox', { name: /기본 키/ })).not.toBeInTheDocument();
  });

  // 데이터 보유 데이터셋에서도 NULL 허용 토글은 활성화되어 있어야 한다 (#117)
  it('데이터 보유 데이터셋에서 NULL 허용 토글이 활성화되어 있다 (#117)', async () => {
    const { dialog } = await openEditDialog(DATASET_5, 'name');

    expect(within(dialog).getByRole('checkbox', { name: 'NULL 허용' })).toBeEnabled();
  });

  // 데이터 있는 데이터셋 경고 메시지에 "NULL 허용 여부"가 포함되면 안 된다 (#198)
  it('데이터 있는 경우 경고 메시지에 「NULL 허용 여부」가 없고 실제 비활성 필드만 언급한다 (#198)', async () => {
    const { dialog } = await openEditDialog(DATASET_5, 'name');

    expect(within(dialog).queryByText('NULL 허용 여부')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/필드명, 데이터 타입, 길이는 변경할 수 없습니다/)).toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox', { name: 'NULL 허용' })).toBeEnabled();
  });

  // NULL 허용 토글 후 저장 시 isNullable 이 payload 에 담긴다 (#117)
  it('NULL 허용 변경 후 수정 저장 시 isNullable 이 PUT payload 에 담긴다 (#117)', async () => {
    const update = captureRequests('put', '/datasets/5/columns/3', () =>
      HttpResponse.json({ id: 3, columnName: 'amount', displayName: '금액', dataType: 'INTEGER', maxLength: null, isNullable: false, isIndexed: false, isPrimaryKey: false, description: null, columnOrder: 2 }),
    );
    const { user, dialog } = await openEditDialog(DATASET_5, 'amount', [update.handler]);

    await user.click(within(dialog).getByRole('checkbox', { name: 'NULL 허용' }));
    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).toMatchObject({ isNullable: false });
  });

  // 서버는 없는 값을 「안 바꿈」, 빈 문자열을 「비우기」로 받는다
  it('표시명을 비워 저장하면 빈 값을 보낸다 (WD-1870)', async () => {
    const update = captureRequests('put', '/datasets/5/columns/2');
    const { user, dialog } = await openEditDialog(DATASET_5, 'name', [update.handler]);

    await user.clear(within(dialog).getByRole('textbox', { name: '표시명' }));
    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).toMatchObject({ displayName: '' });
  });

  it('원래 비어 있던 설명·표시명은 요청에 넣지 않는다 (WD-1870)', async () => {
    const dataset = createDatasetDetail({
      id: 5,
      columns: [createColumn({ id: 2, columnName: 'name', displayName: null, description: null, dataType: 'TEXT' })],
    });
    const update = captureRequests('put', '/datasets/5/columns/2');
    const { user, dialog } = await openEditDialog(dataset, 'name', [update.handler]);

    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).not.toHaveProperty('displayName');
    expect(update.calls[0].body).not.toHaveProperty('description');
  });

  // 이 창에는 기본 키 칸이 없다 — 화면이 아는 값을 보내면 그사이 바뀐 기본 키를 옛 값으로 되돌린다
  it.each([[true], [false]])('수정 요청에 기본 키를 넣지 않는다 — 화면이 아는 값 %s (WD-1923)', async (isPrimaryKey) => {
    const dataset = createDatasetDetail({
      id: 5,
      columns: [createColumn({ id: 2, columnName: 'name', dataType: 'TEXT', isNullable: false, isPrimaryKey })],
    });
    const update = captureRequests('put', '/datasets/5/columns/2');
    const { user, dialog } = await openEditDialog(dataset, 'name', [update.handler]);

    await user.type(within(dialog).getByRole('textbox', { name: '설명' }), '새 설명');
    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).not.toHaveProperty('isPrimaryKey');
  });

  // WD-186: 매핑 속성 자료형과 맞지 않는 타입 변경도 서버가 409 로 막는다 — 편집 창에서 그 문구가 그대로 보여야 한다.
  it('매핑 속성과 맞지 않는 필드 수정 — 서버 409 문구가 그대로 보이고 편집 창은 닫히지 않는다 (WD-186)', async () => {
    const message =
      "'amount' 필드는 이 데이터셋의 지식그래프 매핑에서 숫자 속성 Building.amount에 연결되어 있어 텍스트 타입(TEXT)으로 바꿀 수 없습니다. 매핑 탭에서 연결을 먼저 해제하세요.";
    const update = captureRequests('put', '/datasets/5/columns/3', () =>
      HttpResponse.json({ status: 409, code: 'DATASET_COLUMN_TYPE_CONFLICTS_WITH_MAPPING', message }, { status: 409 }),
    );
    const { user, dialog } = await openEditDialog(DATASET_5, 'amount', [update.handler]);

    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('필드 수정에 실패했습니다.')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: '필드 수정' })).toBeInTheDocument();
  });
});

// GEOMETRY 로/에서의 타입 변환은 PostgreSQL이 CAST를 지원하지 않아 항상 실패한다.
// 편집 다이얼로그에서 애초에 선택 불가능하도록 막아야 한다 (#539).
describe('필드 수정 다이얼로그 — GEOMETRY 변환 차단 (#539)', () => {
  // 이슈 재현 조건과 동일: 데이터가 없는(rowCount=0) 데이터셋의 TEXT/GEOMETRY 필드
  const geometryDataset = createDatasetDetail({
    id: 55,
    rowCount: 0,
    columns: [
      createColumn({ id: 237, columnName: 'item_name', displayName: null, dataType: 'TEXT', isPrimaryKey: false, isNullable: true, columnOrder: 0 }),
      createColumn({ id: 258, columnName: 'geo_col', displayName: '지리', dataType: 'GEOMETRY', isPrimaryKey: false, isNullable: true, columnOrder: 1 }),
    ],
  });

  it('데이터 없는 TEXT 필드 편집 — 「지오메트리(좌표)」 옵션이 비활성화되어 선택할 수 없다', async () => {
    const { user } = renderColumnsTab(geometryDataset);
    await findColumnsHeading();
    await user.click(within(rowOf('item_name')).getByRole('button', { name: 'item_name 편집' }));
    const dialog = await screen.findByRole('dialog');

    // 데이터가 없으므로(rowCount=0) 데이터 타입 select 자체는 활성 상태
    const combobox = within(dialog).getAllByRole('combobox')[0];
    expect(combobox).toBeEnabled();
    await user.click(combobox);
    const geometryOption = await screen.findByRole('option', { name: '지오메트리(좌표)' });
    expect(geometryOption).toHaveAttribute('aria-disabled', 'true');

    // 활성 옵션(정수 등)은 여전히 선택 가능해야 한다 — 비활성화가 전체가 아닌 GEOMETRY 한정임을 확인
    await user.click(screen.getByRole('option', { name: '정수' }));
    expect(within(dialog).getAllByRole('combobox')[0]).toHaveTextContent('정수');
  });

  it('GEOMETRY 필드 편집 — 데이터 타입 select 전체가 비활성화되고 안내 문구가 표시된다', async () => {
    const { user } = renderColumnsTab(geometryDataset);
    await findColumnsHeading();
    await user.click(within(rowOf('geo_col')).getByRole('button', { name: 'geo_col 편집' }));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getAllByRole('combobox')[0]).toBeDisabled();
    expect(within(dialog).getByText(/지오메트리\(좌표\) 타입은 다른 타입으로 변환할 수 없습니다/)).toBeInTheDocument();
  });
});

describe('필드 탭 — 필드 삭제·순서', () => {
  it('필드 순서 위로 이동 버튼 클릭 시 reorder API 가 호출된다', async () => {
    const reorder = captureRequests('put', '/datasets/5/columns/reorder');
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5, handlers: [reorder.handler] });
    await findColumnsHeading();

    await user.click(within(rowOf('name')).getByRole('button', { name: 'name 위로 이동' }));

    await waitFor(() => expect(reorder.calls).toHaveLength(1));
    expect(reorder.calls[0].url.pathname).toBe('/api/v1/datasets/5/columns/reorder');
    // name(2) 을 위로 올린 새 순서
    expect(reorder.calls[0].body).toEqual({ columnIds: [2, 1, 3] });
  });

  it('필드 삭제 버튼 클릭 시 삭제 확인 다이얼로그가 열린다', async () => {
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5 });
    await findColumnsHeading();

    await user.click(within(rowOf('amount')).getByRole('button', { name: 'amount 삭제' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('필드 삭제')).toBeInTheDocument();
  });

  // WD-186: 지식그래프 매핑이 쓰는 필드 삭제는 서버가 409(코드 + 문구)로 막는다 — 그 문구가 일반 실패 문구로 묻히지 않고
  // 그대로 보여야 사용자가 「매핑 탭에서 연결을 먼저 해제」할 수 있다.
  it('매핑이 쓰는 필드 삭제 — 서버 409 문구가 일반 실패 문구 대신 그대로 보인다 (WD-186)', async () => {
    const message =
      "'amount' 필드는 이 데이터셋의 지식그래프 매핑(Building.amount)에 연결되어 있어 삭제할 수 없습니다. 매핑 탭에서 연결을 먼저 해제하세요.";
    const del = captureRequests('delete', '/datasets/5/columns/3', () =>
      HttpResponse.json({ status: 409, code: 'DATASET_COLUMN_IN_USE_BY_MAPPING', message }, { status: 409 }),
    );
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5, handlers: [del.handler] });
    await findColumnsHeading();

    await user.click(within(rowOf('amount')).getByRole('button', { name: 'amount 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('필드 삭제에 실패했습니다.')).not.toBeInTheDocument();
  });

  // WD-522: 필드 삭제 확인 창은 공용 DeleteConfirmDialog 를 쓰지 않아 WD-507 가드가 닿지 않았다 — 더블클릭하면 DELETE 가
  // 두 번 나가 「필드가 삭제되었습니다.」와 「필드를 찾을 수 없습니다」가 함께 떴다.
  // 주의: happy-dom 의 user.dblClick 은 첫 클릭 뒤 창이 닫히는 애니메이션이 없어 가드(OnceAlertDialogAction)를 없애도 통과한다.
  // 그래서 이 시험은 가드를 증명하지 않고 「DELETE 1번·성공 토스트만·창을 다시 열면 확인 버튼이 켜짐」만 확인한다.
  // 진짜 더블클릭 보호는 E2E(e2e/pages/data 의 @input 시험)와 아래 같은 틱 이중 클릭 시험(describe '같은 틱 이중 클릭 가드')이 맡는다.
  it('삭제 확인 창에서 더블클릭해도 DELETE 는 한 번이고 오류 토스트가 없으며 창을 다시 열면 확인 버튼이 켜진다 (WD-522 결과 확인)', async () => {
    let count = 0;
    const del = captureRequests('delete', '/datasets/5/columns/3', () => {
      count += 1;
      if (count === 1) return new HttpResponse(null, { status: 204 });
      return HttpResponse.json({ status: 404, error: 'Not Found', message: '필드를 찾을 수 없습니다: 3' }, { status: 404 });
    });
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5, handlers: [del.handler] });
    await findColumnsHeading();

    const trigger = within(rowOf('amount')).getByRole('button', { name: 'amount 삭제' });
    await user.click(trigger);
    await user.dblClick(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('필드가 삭제되었습니다.')).toBeInTheDocument();
    // 두 번째 요청이 늦게 나가는 경우까지 잡도록 잠시 기다린 뒤 횟수를 본다.
    await sleep(300);
    expect(del.calls).toHaveLength(1);
    expect(screen.queryByText('필드를 찾을 수 없습니다')).not.toBeInTheDocument();

    // 가드는 창이 열릴 때마다 새로 시작한다 — 다시 열면 확인 버튼이 켜져 있다.
    await user.click(trigger);
    expect(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' })).toBeEnabled();
  });

  /**
   * amount 의 DELETE 를 gate 로 붙잡은 채 삭제를 확인한다 (WD-1870) — 확인 창은 바로 닫혀 그사이 다른 창을 열 수 있다.
   * @param respond gate 가 풀린 뒤의 DELETE 응답
   */
  async function confirmGatedDelete(
    respond: () => Response = () => new HttpResponse(null, { status: 204 }),
  ) {
    const gate = createGate();
    const del = captureRequests('delete', '/datasets/5/columns/3', async () => {
      await gate.promise;
      return respond();
    });
    const put = captureRequests('put', '/datasets/5/columns/2');
    const view = renderColumnsTab(DATASET_5, {
      stats: STATS_5,
      ui: <LeavableTab dataset={DATASET_5} />,
      handlers: [del.handler, put.handler],
    });
    await findColumnsHeading();
    await view.user.click(within(rowOf('amount')).getByRole('button', { name: 'amount 삭제' }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    return { ...view, gate, put };
  }

  /** name 의 편집 창을 열고 「설명」에 새 글을 친다 */
  async function typeNameDescription(user: Awaited<ReturnType<typeof confirmGatedDelete>>['user']) {
    await user.click(within(rowOf('name')).getByRole('button', { name: 'name 편집' }));
    const input = within(await screen.findByRole('dialog')).getByRole('textbox', { name: '설명' });
    await user.clear(input);
    await user.type(input, '새 설명');
  }

  it('삭제가 늦게 끝나도 그사이 연 다른 필드의 수정 창과 입력이 남고 「수정」이 요청을 보낸다 (WD-1870)', async () => {
    const { user, gate, put } = await confirmGatedDelete();
    await typeNameDescription(user);

    gate.release();

    expect(await screen.findByText('「amount」 필드가 삭제되었습니다.')).toBeInTheDocument();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('textbox', { name: '설명' })).toHaveValue('새 설명');
    await user.click(within(dialog).getByRole('button', { name: '수정' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ description: '새 설명' });
  });

  it('삭제가 늦게 끝나도 그사이 연 다른 필드의 삭제 창은 그대로다 (WD-1870)', async () => {
    const { user, gate } = await confirmGatedDelete();
    await user.click(within(rowOf('name')).getByRole('button', { name: 'name 삭제' }));
    await screen.findByRole('alertdialog');

    gate.release();

    expect(await screen.findByText('「amount」 필드가 삭제되었습니다.')).toBeInTheDocument();
    expect(
      within(screen.getByRole('alertdialog')).getByText(/'name' 필드를 삭제하시겠습니까\?/),
    ).toBeInTheDocument();
  });

  it('삭제가 늦게 실패하면 어느 필드인지 알리고 열린 창은 그대로다 (WD-1870)', async () => {
    const { user, gate } = await confirmGatedDelete(() =>
      HttpResponse.json({ message: '삭제할 수 없습니다.' }, { status: 409 }),
    );
    await typeNameDescription(user);

    gate.release();

    expect(
      await screen.findByText('「amount」 필드 삭제에 실패했습니다 — 사유: 삭제할 수 없습니다.'),
    ).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByRole('textbox', { name: '설명' })).toHaveValue('새 설명');
  });

  it('삭제를 보내고 탭을 떠나도 결과 알림에 필드 이름이 있다 (WD-1870)', async () => {
    const { user, gate } = await confirmGatedDelete();
    await user.click(screen.getByRole('button', { name: '시험: 탭 떠나기' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'name 편집' })).not.toBeInTheDocument());

    gate.release();

    expect(await screen.findByText('「amount」 필드가 삭제되었습니다.')).toBeInTheDocument();
  });

  it('삭제를 보내고 탭을 떠난 뒤 실패해도 알림에 필드 이름이 있다 (WD-1870)', async () => {
    const { user, gate } = await confirmGatedDelete(() =>
      HttpResponse.json({ message: '삭제할 수 없습니다.' }, { status: 409 }),
    );
    await user.click(screen.getByRole('button', { name: '시험: 탭 떠나기' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'name 편집' })).not.toBeInTheDocument());

    gate.release();

    expect(
      await screen.findByText('「amount」 필드 삭제에 실패했습니다 — 사유: 삭제할 수 없습니다.'),
    ).toBeInTheDocument();
  });

  it('삭제 중인 필드의 수정 창을 다시 열어 두면 삭제가 끝날 때 닫힌다 (WD-1870)', async () => {
    const { user, gate } = await confirmGatedDelete();
    await user.click(within(rowOf('amount')).getByRole('button', { name: 'amount 편집' }));
    await screen.findByRole('dialog');

    gate.release();

    expect(await screen.findByText('필드가 삭제되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('필드 탭 — 순서 이동 버튼의 초점 (WD-1853)', () => {
  const up = () => screen.getByRole('button', { name: 'amount 위로 이동' });

  it('키보드로 옮기면 저장 중에도 초점이 누른 버튼에 남고, 거듭 눌러도 요청은 하나다 (WD-1853)', async () => {
    const { user, put, release, queryClient } = await renderReorderTab();

    up().focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await waitFor(() => expect(up()).toHaveAttribute('aria-disabled', 'true'));
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    await expectNoRequest(() => put.calls.slice(1));

    expect(up()).toHaveFocus();
    expect(up()).not.toBeDisabled();
    release();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  });

  it('저장이 끝나면 이어 눌러 맨 위까지 옮기고, 맨 위에서도 초점이 남는다 (WD-1853)', async () => {
    const { user, put, release, queryClient } = await renderReorderTab();

    up().focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    release();
    await waitFor(() => expect(within(rowOf('amount')).getAllByRole('cell')[1]).toHaveTextContent('2'));
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(up()).not.toHaveAttribute('aria-disabled'));

    await user.keyboard('{Enter}');
    await waitFor(() => expect(put.calls).toHaveLength(2));
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    expect(put.calls.map((c) => c.body)).toEqual([{ columnIds: [1, 3, 2] }, { columnIds: [3, 1, 2] }]);
    expect(within(rowOf('amount')).getAllByRole('cell')[1]).toHaveTextContent('1');
    expect(up()).toHaveAttribute('aria-disabled', 'true');
    expect(up()).not.toBeDisabled();
    expect(up()).toHaveFocus();

    await user.keyboard('{Enter}');
    await expectNoRequest(() => put.calls.slice(2));
  });

  it('순서 변경이 실패해도 초점은 그 필드의 버튼에 남는다 (WD-1853)', async () => {
    const { user, put, release } = await renderReorderTab({ status: 500 });

    up().focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await waitFor(() => expect(up()).toHaveAttribute('aria-disabled', 'true'));
    expect(up()).not.toBeDisabled();
    release();

    expect(await screen.findByText('순서 저장 실패')).toBeInTheDocument();
    await waitFor(() => expect(up()).not.toHaveAttribute('aria-disabled'));
    expect(within(rowOf('amount')).getAllByRole('cell')[1]).toHaveTextContent('3');
    expect(up()).toHaveFocus();
  });
});

// WD-522 의 같은 순간 이중 클릭 — happy-dom 은 닫힘 애니메이션이 없어 실제 더블클릭(두 번째 클릭이 애니메이션 중 남은 버튼에 닿음)을
// 못 흉내 내므로, 같은 틱에 두 번 누르는 경우로 확인 버튼의 한 번만 가드(OnceAlertDialogAction)를 지킨다. 실제 더블클릭은 E2E @input 이 맡는다.
describe('필드 삭제 확인 — 같은 틱 이중 클릭 가드 (WD-522)', () => {
  it('삭제 확인을 같은 틱에 두 번 눌러도 DELETE 는 한 번만 나간다', async () => {
    const del = captureRequests('delete', '/datasets/5/columns/3', () => new HttpResponse(null, { status: 204 }));
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5, handlers: [del.handler] });
    await findColumnsHeading();

    await user.click(within(rowOf('amount')).getByRole('button', { name: 'amount 삭제' }));
    const confirm = within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' });
    act(() => {
      confirm.click();
      confirm.click();
    });

    expect(await screen.findByText('필드가 삭제되었습니다.')).toBeInTheDocument();
    await sleep(300);
    expect(del.calls).toHaveLength(1);
  });
});

/**
 * 기본값이면 오프라인의 추가·삭제가 안내 없이 멈췄다가, 그만둔 뒤에도 연결되면 뒤늦게 나간다 (WD-1882).
 * 바로 보내는 것은 앱 기본값(lib/query-client.ts)이고 시험용 클라이언트도 같은 값을 쓴다 (WD-1901).
 */
describe('필드 탭 — 인터넷 연결이 없을 때의 추가·삭제 (WD-1882)', () => {
  /** 탭을 띄우고 필드 목록이 그려질 때까지 기다린다 */
  async function openTab(handler: RequestHandler) {
    const view = renderColumnsTab(DATASET_5, { stats: STATS_5, handlers: [handler] });
    await findColumnsHeading();
    return view;
  }

  it('추가는 바로 실패를 알리고 입력이 남으며, 다시 연결돼도 뒤늦게 나가지 않는다', async () => {
    const add = captureRequests('post', '/datasets/5/columns', () => HttpResponse.error());
    const { user, queryClient } = await openTab(add.handler);
    await user.click(screen.getByRole('button', { name: '필드 추가' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: '필드명' }), 'memo');
    await user.type(within(dialog).getByLabelText('표시명'), '메모');
    try {
      act(() => onlineManager.setOnline(false));
      await user.click(within(dialog).getByRole('button', { name: '추가' }));

      expect(await screen.findByText('필드 추가에 실패했습니다.')).toBeInTheDocument();
      expect(within(dialog).getByRole('textbox', { name: '필드명' })).toHaveValue('memo');
      expect(within(dialog).getByLabelText('표시명')).toHaveValue('메모');
      expect(await within(dialog).findByRole('button', { name: '추가' })).toBeEnabled();
      expect(queryClient.isMutating()).toBe(0);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    expect(add.calls).toHaveLength(1);
    await expectNoRequest(() => add.calls.slice(1));
  });

  it('삭제는 바로 실패를 알리고 필드가 남으며, 다시 연결돼도 뒤늦게 나가지 않는다', async () => {
    const del = captureRequests('delete', '/datasets/5/columns/3', () => HttpResponse.error());
    const { user, queryClient } = await openTab(del.handler);
    await user.click(within(rowOf('amount')).getByRole('button', { name: 'amount 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    try {
      act(() => onlineManager.setOnline(false));
      await user.click(within(dialog).getByRole('button', { name: '삭제' }));

      expect(await screen.findByText('필드 삭제에 실패했습니다.')).toBeInTheDocument();
      expect(rowOf('amount')).toBeInTheDocument();
      expect(queryClient.isMutating()).toBe(0);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    expect(del.calls).toHaveLength(1);
    await expectNoRequest(() => del.calls.slice(1));
  });
});

describe('필드 탭 — 기본 키 일괄 설정', () => {
  /** 기본 키 일괄 설정 대화상자를 연다 */
  async function openPkDialog(handlers: RequestHandler[] = [], dataset = DATASET_5) {
    const view = renderColumnsTab(dataset, { stats: STATS_5, handlers });
    await findColumnsHeading();
    await view.user.click(screen.getByRole('button', { name: /기본 키 설정/ }));
    const dialog = await screen.findByRole('dialog', { name: /기본 키 일괄 설정/ });
    return { ...view, dialog };
  }

  it('「기본 키 설정」 클릭 시 PrimaryKeysDialog 가 열리고 현재 PK 가 체크되어 있다 (#117)', async () => {
    const { dialog } = await openPkDialog();

    expect(within(dialog).getByRole('checkbox', { name: /id 기본 키 토글/ })).toBeChecked();
    // name 컬럼은 NOT NULL 이므로 토글 가능
    expect(within(dialog).getByRole('checkbox', { name: /name 기본 키 토글/ })).toBeEnabled();
    expect(within(dialog).getByRole('checkbox', { name: /name 기본 키 토글/ })).not.toBeChecked();
    // amount 컬럼은 NULL 허용이라 비활성화
    expect(within(dialog).getByRole('checkbox', { name: /amount 기본 키 토글/ })).toBeDisabled();
  });

  it('복합 키(id+name) 적용 시 PUT payload 에 두 컬럼 ID 가 담긴다 (#117)', async () => {
    const put = captureRequests('put', '/datasets/5/primary-keys');
    const { user, dialog } = await openPkDialog([put.handler]);

    await user.click(within(dialog).getByRole('checkbox', { name: /name 기본 키 토글/ }));
    await user.click(within(dialog).getByRole('button', { name: '적용' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ columnIds: [1, 2] });
  });
});

/**
 * WD-441: 있던 기본 키를 모두 해제하거나 마지막 기본 키 필드를 지우면, 이 데이터셋에 병합(MERGE) 적재하는 파이프라인이 매 실행 실패한다.
 * 그 파이프라인 이름을 미리 보여 준다(막지는 않는다). 병합 파이프라인이 없으면 경고를 그리지 않는다.
 */
describe('기본 키 해제 — 병합 적재 파이프라인 안내 (WD-441)', () => {
  const mergeRefs = createDatasetReferences({
    datasetId: 5,
    pipelines: [
      { id: 37, name: '병합키삭제 파이프라인' },
      { id: 21, name: '일일 병합' },
      { id: 50, name: '읽기만 하는 파이프라인' },
    ],
    mergeOutputPipelines: [
      { id: 37, name: '병합키삭제 파이프라인' },
      { id: 21, name: '일일 병합' },
    ],
  });
  const refsHandler = (refs: ReturnType<typeof createDatasetReferences>) =>
    http.get(`${API}/datasets/5/references`, () => HttpResponse.json(refs));

  it('기본 키를 모두 해제하면 병합 파이프라인 이름이 경고로 뜬다', async () => {
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5, handlers: [refsHandler(mergeRefs)] });
    await findColumnsHeading();
    await user.click(screen.getByRole('button', { name: /기본 키 설정/ }));
    const dialog = await screen.findByRole('dialog', { name: /기본 키 일괄 설정/ });
    // 열었을 때(기본 키 id 가 체크된 상태)는 아직 경고가 없다.
    expect(within(dialog).queryByTestId('merge-load-pk-warning')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('checkbox', { name: /id 기본 키 토글/ }));
    const warning = await within(dialog).findByTestId('merge-load-pk-warning');
    expect(warning).toHaveTextContent('병합 적재 파이프라인 2개');
    expect(within(warning).getByRole('link', { name: '병합키삭제 파이프라인' })).toHaveAttribute('href', '/pipelines/37');
    expect(within(warning).getByRole('link', { name: '일일 병합' })).toBeInTheDocument();
    // 병합 출력이 아니라 읽기만 하는 파이프라인은 이 경고에 넣지 않는다.
    expect(warning).not.toHaveTextContent('읽기만 하는 파이프라인');

    // 다시 기본 키를 지정하면 경고가 사라진다.
    await user.click(within(dialog).getByRole('checkbox', { name: /id 기본 키 토글/ }));
    expect(within(dialog).queryByTestId('merge-load-pk-warning')).not.toBeInTheDocument();
  });

  it('병합 적재 파이프라인이 없으면 기본 키를 모두 해제해도 경고가 없다', async () => {
    const { user } = renderColumnsTab(DATASET_5, {
      stats: STATS_5,
      handlers: [refsHandler(createDatasetReferences({ datasetId: 5 }))],
    });
    await findColumnsHeading();
    await user.click(screen.getByRole('button', { name: /기본 키 설정/ }));
    const dialog = await screen.findByRole('dialog', { name: /기본 키 일괄 설정/ });

    await user.click(within(dialog).getByRole('checkbox', { name: /id 기본 키 토글/ }));
    expect(within(dialog).getByRole('checkbox', { name: /id 기본 키 토글/ })).not.toBeChecked();
    // 참조 조회가 끝난 뒤에도 경고가 없어야 거짓 통과가 아니다
    await sleep(300);
    expect(within(dialog).queryByTestId('merge-load-pk-warning')).not.toBeInTheDocument();
  });

  it('마지막 기본 키 필드를 지우는 확인 창에 병합 파이프라인 이름이 경고로 뜬다', async () => {
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5, handlers: [refsHandler(mergeRefs)] });
    await findColumnsHeading();

    await user.click(within(rowOf('id')).getByRole('button', { name: 'id 삭제' }));
    const dialog = await screen.findByRole('alertdialog');

    expect(await within(dialog).findByTestId('merge-load-pk-warning')).toHaveTextContent('병합 적재 파이프라인 2개');
    expect(within(dialog).getByRole('link', { name: '일일 병합' })).toBeInTheDocument();
  });

  it('기본 키가 아닌 필드를 지우는 확인 창에는 경고가 없다', async () => {
    const refs = captureRequests('get', '/datasets/5/references', () => HttpResponse.json(mergeRefs));
    const { user } = renderColumnsTab(DATASET_5, { stats: STATS_5, handlers: [refs.handler] });
    await findColumnsHeading();

    await user.click(within(rowOf('name')).getByRole('button', { name: 'name 삭제' }));
    const dialog = await screen.findByRole('alertdialog');

    // 경고가 있다면 참조 조회 뒤에 그려지므로, 조회가 일어날 시간을 준 뒤에도 없는지 본다
    await sleep(300);
    expect(within(dialog).queryByTestId('merge-load-pk-warning')).not.toBeInTheDocument();
  });
});

describe('필드 탭 — 필드 추가·수정 이름 중복과 NULL 허용 잠금 (WD-99)', () => {
  const FIELD_DUPLICATE_MESSAGE = '이미 있는 필드명입니다';
  const NULLABLE_LOCK_MESSAGE = '데이터가 있는 데이터셋에는 NULL 허용을 끈 필드를 추가할 수 없습니다.';

  /** title·body 두 필드를 가진 데이터셋 — rowCount 로 데이터 유무를 바꾼다 */
  function datasetWith(rowCount: number) {
    return createDatasetDetail({
      id: 5,
      rowCount,
      columns: [
        createColumn({ id: 1, columnName: 'title', displayName: '제목', dataType: 'TEXT', columnOrder: 0 }),
        createColumn({ id: 2, columnName: 'body', displayName: '본문', dataType: 'TEXT', columnOrder: 1 }),
      ],
    });
  }

  it('필드 추가 — 기존 필드명(title)은 안내가 뜨고 POST 요청을 보내지 않는다', async () => {
    const add = captureRequests('post', '/datasets/5/columns');
    const { user } = renderColumnsTab(datasetWith(100), { handlers: [add.handler] });
    await findColumnsHeading();

    await user.click(screen.getByRole('button', { name: '필드 추가' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: '필드명' }), 'title');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    expect(await within(dialog).findByText(FIELD_DUPLICATE_MESSAGE)).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
    await expectNoRequest(add.calls);
  });

  it('필드 수정 — 다른 기존 필드명으로 바꾸면 안내가 뜨고 PUT 요청을 보내지 않는다', async () => {
    const put = captureRequests('put', '/datasets/5/columns/2');
    // 데이터가 없어야 필드명 입력이 잠기지 않는다.
    const { user } = renderColumnsTab(datasetWith(0), { handlers: [put.handler] });
    await findColumnsHeading();

    await user.click(within(rowOf('body')).getByRole('button', { name: 'body 편집' }));
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByRole('textbox', { name: '필드명' });
    await user.clear(name);
    await user.type(name, 'title');
    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    expect(await within(dialog).findByText(FIELD_DUPLICATE_MESSAGE)).toBeInTheDocument();
    await expectNoRequest(put.calls);
  });

  it('필드 수정 — 자기 이름을 그대로 두면 중복이 아니다(PUT 을 보낸다)', async () => {
    const put = captureRequests('put', '/datasets/5/columns/2');
    const { user } = renderColumnsTab(datasetWith(0), { handlers: [put.handler] });
    await findColumnsHeading();

    await user.click(within(rowOf('body')).getByRole('button', { name: 'body 편집' }));
    const dialog = await screen.findByRole('dialog');
    const display = within(dialog).getByLabelText('표시명');
    await user.clear(display);
    await user.type(display, '본문 수정');
    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ columnName: 'body', displayName: '본문 수정' });
    expect(screen.queryByText(FIELD_DUPLICATE_MESSAGE)).not.toBeInTheDocument();
  });

  it('데이터가 있으면 필드 추가의 NULL 허용이 켜진 채 잠기고 이유가 보인다', async () => {
    const add = captureRequests('post', '/datasets/5/columns', () =>
      HttpResponse.json({ id: 10, columnName: 'memo', displayName: null, dataType: 'TEXT', maxLength: null, isNullable: true, isIndexed: false, isPrimaryKey: false, description: null, columnOrder: 2 }),
    );
    const { user } = renderColumnsTab(datasetWith(100), { handlers: [add.handler] });
    await findColumnsHeading();

    await user.click(screen.getByRole('button', { name: '필드 추가' }));
    const dialog = await screen.findByRole('dialog');
    const nullable = within(dialog).getByRole('checkbox', { name: 'NULL 허용' });
    expect(nullable).toBeChecked();
    expect(nullable).toBeDisabled();
    expect(within(dialog).getByText(NULLABLE_LOCK_MESSAGE)).toBeInTheDocument();

    // 잠긴 채로 추가하면 NULL 허용으로 보낸다.
    await user.type(within(dialog).getByRole('textbox', { name: '필드명' }), 'memo');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    await waitFor(() => expect(add.calls).toHaveLength(1));
    expect(add.calls[0].body).toMatchObject({ columnName: 'memo', isNullable: true });
  });

  it('데이터가 없으면 필드 추가의 NULL 허용을 끌 수 있고 잠금 안내가 없다', async () => {
    const { user } = renderColumnsTab(datasetWith(0));
    await findColumnsHeading();

    await user.click(screen.getByRole('button', { name: '필드 추가' }));
    const dialog = await screen.findByRole('dialog');
    const nullable = within(dialog).getByRole('checkbox', { name: 'NULL 허용' });
    expect(nullable).toBeEnabled();
    await user.click(nullable);
    expect(nullable).not.toBeChecked();
    expect(within(dialog).queryByText(NULLABLE_LOCK_MESSAGE)).not.toBeInTheDocument();
  });
});

describe('상세 화면 — 탭 전환', () => {
  /** 상세 화면을 기본 조회와 함께 올린다 */
  function renderDetail() {
    return renderDatasetDetail(1, { handlers: [...datasetDetailHandlers(1), http.get(`${API}/datasets/1/references`, () => HttpResponse.json(createDatasetReferences()))] });
  }

  it('데이터셋 이름이 페이지 제목에 표시된다', async () => {
    renderDetail();

    expect(await screen.findByRole('heading', { name: '테스트 데이터셋' })).toBeInTheDocument();
  });

  it('기본 탭은 정보(info) 탭이다', async () => {
    renderDetail();

    expect(await screen.findByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'active');
  });

  it('필드 탭 클릭 시 컬럼 목록(필드명 id·name, 필드 추가 버튼, PK 배지)이 렌더링된다', async () => {
    const { user } = renderDetail();

    await user.click(await screen.findByRole('tab', { name: '필드' }));

    expect(await screen.findByText(/필드 목록/)).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'PK id' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'name' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '필드 추가' })).toBeInTheDocument();
    expect(screen.getByText('PK')).toBeInTheDocument();
  });

  it('탭 전환: 정보 → 필드 → 데이터 순서로 이동한다', async () => {
    const restore = stubVirtualizerSize();
    try {
      const { user } = renderDetail();

      await user.click(await screen.findByRole('tab', { name: '필드' }));
      expect(screen.getByRole('tab', { name: '필드' })).toHaveAttribute('data-state', 'active');

      await user.click(screen.getByRole('tab', { name: '데이터' }));
      expect(screen.getByRole('tab', { name: '데이터' })).toHaveAttribute('data-state', 'active');
      // 탭 표시만이 아니라 데이터 탭 내용(조회한 행)까지 바뀌어야 한다
      expect(await screen.findByText('항목 1')).toBeInTheDocument();
    } finally {
      restore();
    }
  });
});

describe('필드 설명 칸 — Esc (WD-1751, WD-1754)', () => {
  const dataset = createDatasetDetail({
    id: 5,
    columns: [createColumn({ id: 1, columnName: 'title', displayName: '제목', dataType: 'TEXT', description: '처음 설명', columnOrder: 0 })],
  });

  it('보통 Esc 는 편집만 취소하고 AI 알림 패널은 열린 채로 둔다 (WD-1754)', async () => {
    // 패널의 Escape 리스너는 document 에 걸려 있어, 필드 탭과 함께 올려야 한 번 누름이 두 겹에 닿는지 잴 수 있다
    const onClose = vi.fn();
    renderScreen(
      <>
        <DatasetColumnsTab dataset={dataset} datasetId={dataset.id} />
        <AINotificationPanel onClose={onClose} onAskAI={() => {}} />
      </>,
      {
        handlers: [
          http.get(`${API}/proactive/messages`, () => HttpResponse.json([])),
          http.get(`${API}/proactive/messages/unread-count`, () => HttpResponse.json({ count: 0 })),
          http.get(`${API}/datasets/5/stats`, () => HttpResponse.json([])),
          ...datasetDetailHandlers(dataset.id, { detail: dataset }),
          ...dataBaseHandlers(),
        ],
      },
    );
    await findColumnsHeading();

    // user.click 은 mousedown 이 패널의 바깥 클릭으로 세어져 onClose 를 부르므로 click 만 보낸다
    fireEvent.click(screen.getByText('처음 설명'));
    const input = screen.getByDisplayValue('처음 설명');

    fireEvent.keyDown(input, { key: 'Escape' });

    expect(input).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    // 편집이 끝난 뒤의 Esc 는 패널이 받는다 — 시험이 패널 리스너를 실제로 거치는지 확인
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each(COMPOSING_ESCAPES)('조합 중 Esc($form)는 편집을 유지하고, 이어 누른 보통 Esc 가 되돌린다 (WD-1751)', async ({ event }) => {
    const put = captureRequests('put', '/datasets/5/columns/1');
    const { user } = renderColumnsTab(dataset, { handlers: [put.handler] });
    await findColumnsHeading();

    await user.click(screen.getByText('처음 설명'));
    const input = screen.getByDisplayValue('처음 설명');
    fireEvent.change(input, { target: { value: '화재 출' } });
    // 소비(preventDefault)하지 않아야 입력기가 조합을 스스로 취소한다 — fireEvent 는 그때 true 를 돌려준다 (WD-1754)
    expect(fireEvent.keyDown(input, event)).toBe(true);

    expect(input).toBeInTheDocument();
    expect(input).toHaveValue('화재 출');

    fireEvent.keyDown(input, { key: 'Escape' });

    expect(input).not.toBeInTheDocument();
    expect(screen.getByText('처음 설명')).toBeInTheDocument();
    await expectNoRequest(put.calls);
  });
});

describe('필드 설명 칸 — 한글 조합 중 Enter (WD-1755)', () => {
  const dataset = createDatasetDetail({
    id: 5,
    columns: [createColumn({ id: 1, columnName: 'title', displayName: '제목', dataType: 'TEXT', description: '처음 설명', columnOrder: 0 })],
  });
  /** 설명 칸을 편집 상태로 연다 — 「화재 출」까지 친 상태 */
  async function openDescription() {
    const put = captureRequests('put', '/datasets/5/columns/1');
    const { user } = renderColumnsTab(dataset, { handlers: [put.handler] });
    await findColumnsHeading();
    await user.click(screen.getByText('처음 설명'));
    const input = screen.getByDisplayValue<HTMLInputElement>('처음 설명');
    fireEvent.change(input, { target: { value: '화재 출' } });
    return { user, input, put };
  }

  it('조합 중 Enter 한 번이 마지막 글자까지 한 번만 저장한다 (WD-1755)', async () => {
    const { input, put } = await openDescription();

    pressEnterWhileComposing(input, '화재 출동');

    await waitFor(() => expect(input).not.toBeInTheDocument());
    await expectNoRequest(() => put.calls.slice(1));
    expect(put.calls[0].body).toEqual({ description: '화재 출동', expected: { description: '처음 설명' } });
  });

  it('조합이 아닌 Enter 는 그대로 한 번 저장한다 (WD-1755)', async () => {
    const { input, put } = await openDescription();

    // fireEvent 는 preventDefault 가 불리면 false 를 돌려준다
    expect(fireEvent.keyDown(input, PLAIN_ENTER)).toBe(false);

    await waitFor(() => expect(input).not.toBeInTheDocument());
    await expectNoRequest(() => put.calls.slice(1));
    expect(put.calls[0].body).toEqual({ description: '화재 출', expected: { description: '처음 설명' } });
  });

  it('조합 중 Enter 는 기본 동작을 막지 않고 IME 에 맡긴다 (WD-1755)', async () => {
    const { input } = await openDescription();

    fireEvent.compositionStart(input);
    expect(fireEvent.keyDown(input, COMPOSING_ENTER)).toBe(true);
  });

  it('저장한 뒤 같은 칸을 다시 열어 바로 누른 Enter 도 저장한다 (WD-1755)', async () => {
    const { user, input, put } = await openDescription();

    // 저장 중 입력이 꺼지면 뒤따르는 Enter·keyup 이 오지 않는다 — 거르기 표시가 남는 순서
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, COMPOSING_ENTER);
    fireEvent.compositionEnd(input);
    await waitFor(() => expect(input).not.toBeInTheDocument());

    await user.click(screen.getByText('처음 설명'));
    fireEvent.keyDown(screen.getByDisplayValue('처음 설명'), PLAIN_ENTER);

    await waitFor(() => expect(put.calls).toHaveLength(2));
  });
});

describe('필드 설명 칸 — 저장 실패·겹친 편집 (WD-1771)', () => {
  const dataset = createDatasetDetail({
    id: 5,
    columns: [
      createColumn({ id: 1, columnName: 'title', displayName: '제목', dataType: 'TEXT', description: '제목 설명', columnOrder: 0 }),
      createColumn({ id: 2, columnName: 'body', displayName: '본문', dataType: 'TEXT', description: '본문 설명', columnOrder: 1 }),
    ],
  });

  /** 제목 설명 칸을 편집 상태로 연다. 첫 저장만 gate 가 풀린 뒤 status(기본 500 실패)로 답하고 그 뒤는 200 이다. */
  async function openTitle(status = 500, gate?: Promise<void>, ui?: ReactElement) {
    let count = 0;
    const put = captureRequests('put', '/datasets/5/columns/1', async () => {
      count += 1;
      if (count > 1) return HttpResponse.json({});
      await gate;
      return HttpResponse.json({ message: '저장 실패' }, { status });
    });
    const { user } = renderColumnsTab(dataset, { handlers: [put.handler], ui });
    await findColumnsHeading();
    await user.click(screen.getByText('제목 설명'));
    const input = screen.getByDisplayValue<HTMLInputElement>('제목 설명');
    return { input, put, user };
  }

  /** 실패 응답이 처리돼 입력칸 잠금(readOnly)이 풀릴 때까지 기다린다 */
  async function waitForFailure(input: HTMLInputElement, put: Awaited<ReturnType<typeof openTitle>>['put']) {
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'));
  }

  it('저장에 실패하면 입력칸과 친 글이 남고 다시 Enter 로 저장된다 (WD-1771)', async () => {
    const { input, put } = await openTitle();

    fireEvent.change(input, { target: { value: '새 설명' } });
    fireEvent.keyDown(input, PLAIN_ENTER);
    await waitForFailure(input, put);
    expect(input).toBeInTheDocument();
    expect(input).toHaveValue('새 설명');

    fireEvent.keyDown(input, PLAIN_ENTER);

    await waitFor(() => expect(input).not.toBeInTheDocument());
    expect(put.calls).toHaveLength(2);
    expect(put.calls[1].body).toEqual({ description: '새 설명', expected: { description: '제목 설명' } });
  });

  it('조합 확정 Enter 저장이 실패해도 마지막 글자가 남고 다음 Enter 한 번이 저장한다 (WD-1771)', async () => {
    const { input, put } = await openTitle();

    pressEnterWhileComposing(input, '화재 출동');
    await waitForFailure(input, put);
    expect(input).toHaveValue('화재 출동');

    fireEvent.keyDown(input, PLAIN_ENTER);

    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toEqual({ description: '화재 출동', expected: { description: '제목 설명' } });
  });

  it('저장 중 뒤따르는 Enter·keyup 이 오지 않고 실패해도 다음 Enter 한 번이 저장한다 (WD-1771)', async () => {
    const { input, put } = await openTitle();

    // 저장 중 입력이 꺼지면 뒤따르는 Enter·keyup 이 오지 않는다 — 거르기 표시가 남는 순서
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, COMPOSING_ENTER);
    fireEvent.compositionEnd(input);
    await waitForFailure(input, put);

    fireEvent.keyDown(input, PLAIN_ENTER);

    await waitFor(() => expect(put.calls).toHaveLength(2));
  });

  it('저장하는 동안 누른 Enter·Esc 는 무시하고, 응답이 오면 닫힌다 (WD-1771)', async () => {
    const gate = createGate();
    const { input, put } = await openTitle(200, gate.promise);
    fireEvent.change(input, { target: { value: '새 설명' } });
    fireEvent.keyDown(input, PLAIN_ENTER);
    await waitFor(() => expect(input).toHaveAttribute('readonly'));

    fireEvent.keyDown(input, PLAIN_ENTER);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('새 설명');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await expectNoRequest(() => put.calls.slice(1));

    gate.release();
    await waitFor(() => expect(input).not.toBeInTheDocument());
  });

  it('실패로 남은 칸에서 Esc 는 옛 설명으로 되돌린다 (WD-1771)', async () => {
    const { input, put } = await openTitle();

    fireEvent.change(input, { target: { value: '새 설명' } });
    fireEvent.keyDown(input, PLAIN_ENTER);
    await waitForFailure(input, put);

    fireEvent.keyDown(input, { key: 'Escape' });

    expect(input).not.toBeInTheDocument();
    expect(screen.getByText('제목 설명')).toBeInTheDocument();
    expect(put.calls).toHaveLength(1);
  });

  /**
   * 제목(A)에 「A 새 설명」을 보내 응답을 붙잡아 둔 채, 본문(B)을 열어 「B 새 설명」까지 친다.
   * release() 가 A 의 첫 응답을 status 로 푼다. 그 뒤의 A 저장은 200.
   */
  async function saveTitleThenOpenBody(status: number) {
    const gate = createGate();
    const { input: title, put } = await openTitle(status, gate.promise);
    fireEvent.change(title, { target: { value: 'A 새 설명' } });
    fireEvent.keyDown(title, PLAIN_ENTER);
    await waitFor(() => expect(put.calls).toHaveLength(1));

    fireEvent.click(screen.getByText('본문 설명'));
    const body = screen.getByDisplayValue<HTMLInputElement>('본문 설명');
    fireEvent.change(body, { target: { value: 'B 새 설명' } });
    return { title, body, put, release: gate.release };
  }

  it('A 를 저장하는 동안 연 B 의 글은 A 저장이 끝나도 남는다 (WD-1771)', async () => {
    const { title, body, release } = await saveTitleThenOpenBody(200);

    release();

    await waitFor(() => expect(title).not.toBeInTheDocument());
    expect(body).toBeInTheDocument();
    expect(body).toHaveValue('B 새 설명');
  });

  it('A 를 저장하는 동안 B 를 열었는데 A 가 실패하면 두 글이 모두 남고 초점은 B 에 있다 (WD-1771)', async () => {
    const { title, body, put, release } = await saveTitleThenOpenBody(500);

    release();

    await waitFor(() => expect(title).not.toHaveAttribute('readonly'));
    expect(title).toBeInTheDocument();
    expect(title).toHaveValue('A 새 설명');
    expect(body).toHaveValue('B 새 설명');
    expect(body).toHaveFocus();
    // 함께 열린 두 칸을 스크린리더가 필드 이름으로 구분한다
    expect(title).toHaveAccessibleName('title 설명');
    expect(body).toHaveAccessibleName('body 설명');

    // 남은 A 를 다시 저장하면 A 만 닫힌다
    fireEvent.keyDown(title, PLAIN_ENTER);

    await waitFor(() => expect(title).not.toBeInTheDocument());
    expect(put.calls).toHaveLength(2);
    expect(body).toBeInTheDocument();
    expect(body).toHaveValue('B 새 설명');
  });

  it('실패로 남은 A 에서 Esc 를 누르면 A 만 닫히고 B 의 글은 남는다 (WD-1771)', async () => {
    const { title, body, put, release } = await saveTitleThenOpenBody(500);
    release();
    await waitFor(() => expect(title).not.toHaveAttribute('readonly'));

    fireEvent.keyDown(title, { key: 'Escape' });

    expect(title).not.toBeInTheDocument();
    expect(screen.getByText('제목 설명')).toBeInTheDocument();
    expect(body).toHaveValue('B 새 설명');
    expect(put.calls).toHaveLength(1);
  });

  const titleBox = () => screen.queryByRole('textbox', { name: 'title 설명' });
  const bodyBox = () => screen.queryByRole('textbox', { name: 'body 설명' });

  it('치던 칸은 다른 칸을 열어도 글이 남고 초점은 새 칸에 있다 (WD-1803)', async () => {
    const { input, put, user } = await openTitle();
    fireEvent.change(input, { target: { value: '치던 글' } });

    await user.click(screen.getByText('본문 설명'));

    expect(titleBox()).toHaveValue('치던 글');
    expect(bodyBox()).toHaveValue('본문 설명');
    expect(bodyBox()).toHaveFocus();
    await expectNoRequest(put.calls);
  });

  it.each([
    { how: '열기만 한', typed: [] },
    { how: '원래 글로 되돌린', typed: ['치던 글', '제목 설명'] },
  ])('고치지 않은 칸($how)은 다른 칸을 열면 닫힌다 (WD-1803)', async ({ typed }) => {
    const { input, put, user } = await openTitle();
    for (const value of typed) fireEvent.change(input, { target: { value } });

    await user.click(screen.getByText('본문 설명'));

    expect(titleBox()).not.toBeInTheDocument();
    expect(screen.getByText('제목 설명')).toBeInTheDocument();
    await expectNoRequest(put.calls);
  });

  /** 제목에 「치던 글」을 남긴 채 본문 칸을 연다 */
  async function leaveTitleDraft(status = 500, ui?: ReactElement) {
    const view = await openTitle(status, undefined, ui);
    fireEvent.change(view.input, { target: { value: '치던 글' } });
    await view.user.click(screen.getByText('본문 설명'));
    expect(view.input).toBeInTheDocument();
    return view;
  }

  it('남아 있는 칸을 다시 눌러 원래 글로 되돌려도 입력칸이 남고, 손대지 않은 칸은 닫힌다 (WD-1803)', async () => {
    const { input, user } = await leaveTitleDraft();

    await user.click(input);
    expect(bodyBox()).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: '제목 설명' } });
    expect(input).toBeInTheDocument();
    expect(input).toHaveFocus();
  });

  it('두 칸에 친 글 중 하나를 저장하면 그 칸만 닫힌다 (WD-1803)', async () => {
    const { input, put, user } = await leaveTitleDraft(200);
    fireEvent.change(bodyBox()!, { target: { value: 'B 새 설명' } });

    await user.click(input);
    fireEvent.keyDown(input, PLAIN_ENTER);

    await waitFor(() => expect(titleBox()).not.toBeInTheDocument());
    expect(bodyBox()).toHaveValue('B 새 설명');
    expect(put.calls).toHaveLength(1);
    expect(put.calls[0].body).toEqual({ description: '치던 글', expected: { description: '제목 설명' } });
  });

  it('남아 있는 칸에서 Esc 는 그 칸만 옛 설명으로 되돌린다 (WD-1803)', async () => {
    const { input, put, user } = await leaveTitleDraft();
    fireEvent.change(bodyBox()!, { target: { value: 'B 새 설명' } });

    await user.click(input);
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(titleBox()).not.toBeInTheDocument();
    expect(screen.getByText('제목 설명')).toBeInTheDocument();
    expect(bodyBox()).toHaveValue('B 새 설명');
    await expectNoRequest(put.calls);
  });

  it('저장에 실패한 칸도 원래 글로 되돌리면 다른 칸을 열 때 닫힌다 (WD-1803)', async () => {
    const { input, put, user } = await openTitle();
    fireEvent.change(input, { target: { value: '새 설명' } });
    fireEvent.keyDown(input, PLAIN_ENTER);
    await waitForFailure(input, put);

    fireEvent.change(input, { target: { value: '제목 설명' } });
    await user.click(screen.getByText('본문 설명'));

    expect(titleBox()).not.toBeInTheDocument();
    expect(screen.getByText('제목 설명')).toBeInTheDocument();
    expect(bodyBox()).toBeInTheDocument();
  });

  it('남아 있는 칸의 글과 같은 설명이 서버에서 오면 그 칸은 닫힌다 (WD-1803)', async () => {
    // 재조회로 새 dataset 이 내려오는 상황 — 상태를 바꿔 같은 화면에 다시 넣는다
    let receive: (next: DatasetDetailResponse) => void = () => {};
    function ServerDataset() {
      const [current, setCurrent] = useState(dataset);
      useEffect(() => {
        receive = setCurrent;
      }, []);
      return <DatasetColumnsTab dataset={current} datasetId={current.id} />;
    }
    await leaveTitleDraft(500, <ServerDataset />);
    expect(titleBox()).toBeInTheDocument();

    act(() =>
      receive({
        ...dataset,
        columns: dataset.columns.map((c) => (c.id === 1 ? { ...c, description: '치던 글' } : c)),
      }),
    );

    expect(titleBox()).not.toBeInTheDocument();
    expect(screen.getByText('치던 글')).toBeInTheDocument();
    expect(bodyBox()).toBeInTheDocument();
  });
});

/**
 * 설명 칸의 편집 충돌 보호(WD-1953 리뷰 후속) — 고치기 시작할 때 본 설명을 expected 로 싣는다.
 * 서버는 expected.description 이 지금 설명과 다르면 409 EDIT_CONFLICT 를 낸다. 화면은 상세 조회를 따라 다시 그린다.
 */
describe('필드 설명 칸 — 편집 충돌 보호 (WD-1953)', () => {
  const CONFLICT_MESSAGE = '이 필드는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.';
  type PutBody = { description: string; expected?: { description: string | null } };

  async function openCell() {
    const server = { description: '처음 설명', detailStatus: 200, putGate: null as Promise<void> | null };
    const detail = () =>
      createDatasetDetail({
        id: 5,
        columns: [createColumn({ id: 1, columnName: 'title', displayName: '제목', dataType: 'TEXT', description: server.description, columnOrder: 0 })],
      });
    const put = captureRequests('put', '/datasets/5/columns/1', async ({ body }) => {
      if (server.putGate) await server.putGate;
      const { description, expected } = body as PutBody;
      if (expected && (expected.description ?? '') !== server.description && description !== server.description) {
        return HttpResponse.json({ code: 'EDIT_CONFLICT', message: CONFLICT_MESSAGE }, { status: 409 });
      }
      server.description = description;
      return HttpResponse.json({});
    });
    const { user, queryClient } = renderColumnsTab(detail(), {
      ui: <LiveColumnsTab id={5} />,
      handlers: [
        put.handler,
        http.get(`${API}/datasets/5`, () =>
          server.detailStatus === 200
            ? HttpResponse.json(detail())
            : HttpResponse.json({ message: '상세 조회 실패' }, { status: server.detailStatus }),
        ),
      ],
    });
    await findColumnsHeading();
    await user.click(screen.getByText('처음 설명'));
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'title 설명' });
    return { server, put, user, queryClient, input };
  }

  const bodyOf = (put: Awaited<ReturnType<typeof openCell>>['put'], index: number) => put.calls[index].body as PutBody;

  it('치는 사이 재조회가 새 설명을 가져와도 고치기 시작할 때 본 설명을 보낸다', async () => {
    const { server, put, queryClient, input } = await openCell();
    fireEvent.change(input, { target: { value: '내 설' } });
    server.description = '남의 설명';
    await act(() => queryClient.refetchQueries({ queryKey: ['datasets', 5] }));
    fireEvent.change(input, { target: { value: '내 설명' } });
    fireEvent.keyDown(input, PLAIN_ENTER);

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(bodyOf(put, 0)).toEqual({ description: '내 설명', expected: { description: '처음 설명' } });
    expect(server.description).toBe('남의 설명');
  });

  it('충돌이면 남이 바꾼 설명을 알리고 친 글을 남기며, 다시 Enter 를 누르면 저장된다', async () => {
    const { server, put, input } = await openCell();
    fireEvent.change(input, { target: { value: '내 설명' } });
    server.description = '남의 설명';
    fireEvent.keyDown(input, PLAIN_ENTER);

    expect(await screen.findByText(/「title」 설명이 다른 곳에서 먼저 바뀌었습니다.*남의 설명/)).toBeInTheDocument();
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'));
    expect(input).toHaveValue('내 설명');
    expect(server.description).toBe('남의 설명');

    fireEvent.keyDown(input, PLAIN_ENTER);

    await waitFor(() => expect(input).not.toBeInTheDocument());
    expect(bodyOf(put, 1)).toEqual({ description: '내 설명', expected: { description: '남의 설명' } });
    expect(server.description).toBe('내 설명');
  });

  it('「필드 수정」 창의 내 저장이 끝나기 전에 고치기 시작한 칸은 그 저장과 충돌하지 않는다', async () => {
    const { server, put, user, input } = await openCell();
    fireEvent.keyDown(input, { key: 'Escape' });
    const gate = createGate();
    server.putGate = gate.promise;
    await user.click(within(rowOf('title')).getByRole('button', { name: 'title 편집' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: '설명' }), { target: { value: '창에서 고친 설명' } });
    await user.click(within(dialog).getByRole('button', { name: '수정' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByText('처음 설명'));
    const cell = screen.getByRole('textbox', { name: 'title 설명' });
    fireEvent.change(cell, { target: { value: '칸에서 고친 설명' } });
    server.putGate = null;
    gate.release();
    await screen.findByText('「title」 필드가 수정되었습니다.');

    fireEvent.keyDown(cell, PLAIN_ENTER);

    await waitFor(() => expect(cell).not.toBeInTheDocument());
    expect(bodyOf(put, 1)).toEqual({ description: '칸에서 고친 설명', expected: { description: '창에서 고친 설명' } });
  });

  it('「필드 수정」 창의 내 저장이 설명을 바꾸지 않았으면, 치던 칸은 남이 바꾼 설명을 여전히 충돌로 가린다', async () => {
    const { server, put, user, queryClient, input } = await openCell();
    fireEvent.change(input, { target: { value: '내 설명' } });
    server.description = '남의 설명';
    await act(() => queryClient.refetchQueries({ queryKey: ['datasets', 5] }));
    // 창은 남의 설명을 보인 채 인덱스만 바꿔 저장한다 — 고치지 않은 설명도 함께 실린다
    await user.click(screen.getByRole('button', { name: 'title 편집' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox', { name: '인덱스 생성' }));
    await user.click(within(dialog).getByRole('button', { name: '수정' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bodyOf(put, 0).description).toBe('남의 설명');

    fireEvent.keyDown(input, PLAIN_ENTER);

    await screen.findByText(/「title」 설명이 다른 곳에서 먼저 바뀌었습니다/);
    expect(bodyOf(put, 1).expected).toEqual({ description: '처음 설명' });
    expect(server.description).toBe('남의 설명');
  });

  it('충돌 안내 뒤 Esc 를 누르면 남이 바꾼 설명이 보인다', async () => {
    const { server, input } = await openCell();
    fireEvent.change(input, { target: { value: '내 설명' } });
    server.description = '남의 설명';
    fireEvent.keyDown(input, PLAIN_ENTER);
    await screen.findByText(/먼저 바뀌었습니다/);
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'));

    fireEvent.keyDown(input, { key: 'Escape' });

    expect(await screen.findByRole('button', { name: 'title 설명 편집: 남의 설명' })).toBeInTheDocument();
  });

  it('충돌 뒤 지금 설명을 못 읽으면 서버 문구로 알리고, 다시 저장해도 못 본 설명을 덮지 않는다', async () => {
    const { server, put, input } = await openCell();
    fireEvent.change(input, { target: { value: '내 설명' } });
    server.description = '남의 설명';
    server.detailStatus = 500;
    fireEvent.keyDown(input, PLAIN_ENTER);

    expect(await screen.findByText(`「title」 설명 저장에 실패했습니다 — 사유: ${CONFLICT_MESSAGE}`)).toBeInTheDocument();
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'));
    expect(input).toHaveValue('내 설명');
    server.detailStatus = 200;
    fireEvent.keyDown(input, PLAIN_ENTER);

    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(bodyOf(put, 1).expected).toEqual({ description: '처음 설명' });
    expect(server.description).toBe('남의 설명');
  });
});

describe('필드 설명 칸 — 키보드로 열기 (WD-1790)', () => {
  /** title 필드 하나만 있는 데이터셋 — 설명만 바꿔 쓴다 */
  const titleDataset = (description: string) =>
    createDatasetDetail({
      id: 5,
      columns: [createColumn({ id: 1, columnName: 'title', displayName: '제목', dataType: 'TEXT', description, columnOrder: 0 })],
    });

  it('설명이 있으면 필드명과 설명이 든 이름의 버튼이다', async () => {
    const { user } = renderColumnsTab(titleDataset('제목 설명'));
    await findColumnsHeading();

    await user.click(screen.getByRole('button', { name: 'title 설명 편집: 제목 설명' }));

    expect(screen.getByRole('textbox', { name: 'title 설명' })).toBeInTheDocument();
  });

  it('설명이 비어 있으면 「title 설명 편집」 버튼이다', async () => {
    renderColumnsTab(titleDataset(''));
    await findColumnsHeading();

    expect(screen.getByRole('button', { name: 'title 설명 편집' })).toBeInTheDocument();
  });

  it('쓰기 권한이 없으면 버튼 없이 글만 보인다', async () => {
    // 권한이 오기 전에는 누구에게나 버튼이 없다 — 권한 응답이 반영된 뒤에 「없음」을 본다
    const perm = captureRequests('get', '/auth/me/permissions', () => HttpResponse.json([]));
    const { queryClient } = renderColumnsTab(titleDataset('제목 설명'), { handlers: [perm.handler] });
    await waitFor(() => expect(perm.calls.length).toBeGreaterThan(0));
    await expectQueriesSettled(queryClient);

    expect(screen.getByText('제목 설명')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /설명 편집/ })).not.toBeInTheDocument();
  });
});
