/**
 * 데이터 탭 빈 상태 EmptyState 시험 (WD-1507) — 0행 자리를 디자인 시스템 06 §B 규격
 * (아이콘 + 제목 + 설명 + 권한별 액션)으로 바꾼다.
 *
 * - 제목·설명·「행 추가」 액션이 빈 카드 안에 뜨는지(툴바의 같은 이름 버튼과 섞이지 않게 카드로 범위 한정)
 * - 설명이 role="status" 라이브 리전 안에서 지연 낭독(WD-815) — 처음엔 aria-hidden 노드, 지연 뒤 낭독 노드로 갈아 끼움
 * - data:import 권한이 없으면 「행 추가」 액션이 뜨지 않고 조회자용 설명만 보이는지 —
 *   빈 상태 액션은 권한 분기의 첫 소비자다(툴바와 같은 판정을 다른 자리에서도 지켜야 한다)
 * - 권한 확정이 늦어 설명이 바뀌면 announceKey 로 새 노드가 들어와 다시 낭독되는지 —
 *   지연(100ms) 뒤의 전환은 같은 노드 텍스트 교체라 조용히 지나가기 때문이다(WD-815)
 * - 검색어로 걸러져 0건이면 0행 자리와 달리 공용 SearchNoResult(문구 + 「검색 초기화」)가 뜨는지,
 *   「행 추가」는 섞이지 않는지, 초기화 뒤 초점이 검색 입력으로 돌아오는지(WD-985)
 *
 * useColumnStatsMap 은 rowCount: 0 이라 꺼지므로 stats 핸들이 없다.
 *
 * 아래 「데이터 탭 — 행 표시·검색·정렬·선택·삭제」 묶음(WD-1436)은 e2e/pages/data/dataset-data-tab.spec.ts·dataset-selection-actions.spec.ts 에서 옮겼다.
 * 남긴 E2E: 대표 흐름 @wiring(dataset-data-tab), 확인 창 더블클릭 한 번만 삭제 @input(WD-522 — happy-dom 은 닫힘 애니메이션 동안 버튼이 남는 브라우저 동작이 없어 가드를 빼도 통과한다), 선택 행 CSV 내려받기 @platform(dataset-selection-actions),
 * 표 폭·스크롤·툴팁 초점은 @layout·@input(dataset-data-tab-scroll·-scrollbar·-resize-tooltip).
 */
import { EditorView } from '@codemirror/view';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { offlineListMessage, offlineMessage } from '@/hooks/useOnlineStatus';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';
import type { ColumnStatsResponse } from '@/types/dataset';

import { createColumn, createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../../../e2e/fixtures/api-mock';
import { createGate, permissionsHandler } from '../../admin/adminShared.test-helpers';
import { ColumnMiniChart } from '../components/ColumnStats';
import { API,captureRequests, expectNoRequest, renderDataTabScreen, stubVirtualizerSize } from '../dataTest.test-helpers';
import { DatasetDataTab } from './DatasetDataTab';


/** 0행 데이터셋의 열 — 데이터 응답과 상세에 같은 값으로 넣어 표·머리글이 어긋나지 않게 한다 */
const COLUMNS = [
  createColumn(),
  createColumn({ id: 2, columnName: 'name', displayName: '이름', dataType: 'TEXT', isPrimaryKey: false, columnOrder: 1 }),
];

/** 빈 상태 제목 — 기존 E2E 단언과 같은 문자열이라 그대로 남는다 */
const TITLE = '데이터가 없습니다.';
/** 쓰기 권한이 있을 때의 빈 상태 설명 */
const DESC_IMPORT = '행 추가·임포트·SQL 로 데이터를 넣어 보세요.';
/** 쓰기 권한이 없을 때의 빈 상태 설명 */
const DESC_READONLY = '이 데이터셋에는 아직 행이 없습니다.';

/**
 * 열린 SQL 편집기의 내용 전체를 바꾼다 — 편집기는 접근 가능한 이름으로 찾는다(WD-420).
 * 글자 입력은 편집기 상태를 직접 갱신한다(happy-dom 에서 CodeMirror 키 입력은 믿을 수 없다).
 * act 로 감싸 다시 그린 뒤 돌아온다 — 「배너가 없다」 같은 단언이 그리기 전에 통과하지 않게.
 */
async function replaceSqlEditor(sql: string): Promise<void> {
  const editor = await screen.findByRole('textbox', { name: '데이터셋 SQL 쿼리 편집' });
  const view = EditorView.findFromDOM(editor.closest('.cm-editor') as HTMLElement);
  if (!view) throw new Error('편집기 상태를 찾지 못했다');
  await act(async () => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: sql } });
  });
}

/**
 * 0행 데이터 탭을 권한과 함께 띄운다 — 화면이 마운트 때마다 읽는 조회(내 권한·데이터·저장소 기능)를
 * 모두 핸들러로 채운다. 핸들러가 없는 요청은 MSW 받이가 모아 afterEach 에서 시험을 실패시킨다.
 * @param overrides 기본 핸들러보다 먼저 보는 핸들러 — 권한 응답을 붙잡는 등 기본 권한 핸들러를 대체할 때 쓴다
 */
function renderDataTab(permissions: string[], overrides: RequestHandler[] = []): ScreenResult {
  const dataset = createDatasetDetail({ id: 1, rowCount: 0, columns: COLUMNS });
  return renderScreen(<DatasetDataTab dataset={dataset} datasetId={1} />, {
    handlers: [
      ...overrides,
      permissionsHandler(permissions),
      http.get(`${API}/datasets/1/data`, () =>
        HttpResponse.json({ columns: COLUMNS, rows: [], page: 0, size: 50, totalElements: 0, totalPages: 0 }),
      ),
      // AddRowDialog 가 마운트 때 useDataStoreFeatures 로 읽는다 — 안 막으면 미처리 요청으로 시험이 실패한다
      http.get(`${API}/data-store/capabilities`, () => HttpResponse.json({})),
    ],
  });
}

describe('데이터 탭 빈 상태 EmptyState (WD-1507)', () => {
  it('0행이면 EmptyState(아이콘·제목·설명·행 추가 버튼)가 뜬다', async () => {
    renderDataTab(['data:import']);

    // 빈 카드를 기준점으로 잡는다 — 툴바에도 같은 이름의 「행 추가」 버튼이 있어 전역 단언은 두 버튼과 싸운다
    const title = await screen.findByText(TITLE);
    const card = title.closest('[data-slot="card"]');
    expect(card).not.toBeNull();
    const emptyState = card as HTMLElement;

    // 제목·설명은 role="status" 라이브 리전 안 — 마운트 직후엔 aria-hidden 노드로 그려 있고(지연 낭독),
    // 상태가 처음 뜬 같은 틱에 잡아야 아직 숨김인 것을 볼 수 있다.
    // 권한 응답 await 전에 잡는다 — 100ms 지연이 지나면 DelayedStatus 가 이미 갈아 끼워 이 단언이 깨진다(flake)
    const status = within(emptyState).getByRole('status');
    expect(status.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(within(status).getByText(TITLE)).toBeInTheDocument();

    // 제목은 EmptyState 규격의 클래스(text-sm font-medium) — 기존 한 줄 문구(text-center muted)와 구분된다
    expect(title.className).toContain('text-sm');
    expect(title.className).toContain('font-medium');

    // 아이콘 — 규격의 Table2(장식이라 aria-hidden)
    const icon = emptyState.querySelector('svg.lucide-table-2');
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute('aria-hidden', 'true');

    // 설명 — data:import 권한이 있으면 쓰기 안내가 뜬다(권한 응답이 정착할 때까지 기다린다)
    const description = await within(emptyState).findByText(DESC_IMPORT);
    expect(description.className).toContain('text-xs');

    // 「행 추가」 액션 — 빈 카드 안에만(툴바 버튼과 구분되려면 범위 한정이 필수다)
    const addButton = within(emptyState).getByRole('button', { name: '행 추가' });
    expect(addButton).toBeInTheDocument();

    // 지연(ANNOUNCE_DELAY_MS) 뒤 낭독 노드로 갈아 끼워진다 — 리전 안에 aria-hidden 후손이 없어져야
    // 문구 노드가 접근성 트리에 드러난 것이다(WD-815, table-empty 의 hiddenFromAT 와 같은 판정)
    await waitFor(() => expect(status.querySelector('[aria-hidden="true"]')).toBeNull());
    expect(within(status).getByText(DESC_IMPORT)).toBeInTheDocument();
    // 액션은 리전 밖 — 지연 갈아 끼우기로 버튼이 다시 만들어져 초점이 끊기지 않게(table-empty 규칙)
    expect(status.contains(addButton)).toBe(false);
  });

  it('권한이 없으면 행 추가 버튼이 없다', async () => {
    renderDataTab([]);

    const description = await screen.findByText(DESC_READONLY);
    const status = description.closest('[role="status"]');
    expect(status).not.toBeNull();
    // 지연 낭독이 끝날 때까지(리전 안 aria-hidden 후손 없음) 기다린 뒤 — 그 시점에도 「행 추가」 는 어디에도 없다(툴바·빈 상태 모두)
    await waitFor(() => expect((status as HTMLElement).querySelector('[aria-hidden="true"]')).toBeNull());
    expect(screen.queryByRole('button', { name: '행 추가' })).not.toBeInTheDocument();
    expect(screen.queryByText(DESC_IMPORT)).not.toBeInTheDocument();
  });

  /**
   * 권한 확정이 지연 낭독(100ms)보다 늦으면 설명 전환은 같은 노드 안 텍스트 교체라 조용히 지나간다 —
   * announceKey 로 새 노드가 들어와야 보조기술에 「내용이 추가된 것」으로 보여 다시 낭독된다(WD-815).
   */
  it('권한 확정으로 설명이 바뀌면 status 안에서 새 노드로 다시 낭독된다', async () => {
    const gate = createGate();
    renderDataTab(['data:import'], [
      http.get(`${API}/auth/me/permissions`, async () => {
        await gate.promise;
        return HttpResponse.json(['data:import']);
      }),
    ]);

    // 권한이 오기 전 — 0행 화면은 조회자용 설명으로 뜨고, 지연 낭독이 끝나(리전 안 aria-hidden 후손 없음)
    // 낭독 노드로 갈아 끼운 뒤 그 노드를 붙잡는다 — 그래야 권한 전환 전·후 노드를 비교할 수 있다
    const readonlyDesc = await screen.findByText(DESC_READONLY);
    const status = readonlyDesc.closest('[role="status"]');
    expect(status).not.toBeNull();
    const statusEl = status as HTMLElement;
    await waitFor(() => expect(statusEl.querySelector('[aria-hidden="true"]')).toBeNull());
    const announcedBefore = statusEl.firstElementChild;
    expect(announcedBefore).not.toBeNull();
    expect(within(statusEl).getByText(DESC_READONLY)).toBeInTheDocument();

    // 권한 확정 → 쓰기 안내로 바뀐다
    gate.release();
    const importDesc = await within(statusEl).findByText(DESC_IMPORT);

    // announceKey 로 갈아 끼운다 — 같은 노드의 조용한 텍스트 교체가 아니라 이전 노드가 떨어지고 새 노드가 들어온다
    expect(statusEl.firstElementChild).not.toBe(announcedBefore);
    expect(announcedBefore?.isConnected).toBe(false);
    expect(statusEl.firstElementChild).not.toHaveAttribute('aria-hidden');
    expect(importDesc).not.toHaveAttribute('aria-hidden');
    expect(within(statusEl).queryByText(DESC_READONLY)).not.toBeInTheDocument();
    // status 노드 자체는 재마운트되지 않은 같은 라이브 리전이다
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  /**
   * 검색어가 붙은 조회에는 0건, 없으면 행을 돌려주는 핸들러 — 「원래 0행이라 빈 게 아니라
   * 검색으로 빈 것」임을 0행(비검색) 상태와 가르기 위해 search 파라미터를 읽는다.
   */
  const searchAwareDataHandler = http.get(`${API}/datasets/1/data`, ({ request }) => {
    const search = new URL(request.url).searchParams.get('search');
    const rows = search
      ? []
      : [
          { id: 1, name: '데이터1' },
          { id: 2, name: '데이터2' },
        ];
    return HttpResponse.json({
      columns: COLUMNS,
      rows,
      page: 0,
      size: 50,
      totalElements: rows.length,
      totalPages: rows.length > 0 ? 1 : 0,
    });
  });

  it('검색 0건이면 검색 초기화 버튼이 뜬다', async () => {
    const { user } = renderDataTab(['data:import'], [searchAwareDataHandler]);
    // 처음엔 행이 있다 — 뒤의 0건은 검색 때문임을 0행 상태와 구분한다
    await screen.findByRole('heading', { name: '데이터 (2행)' });

    // 300ms 디바운스 뒤 검색 조회가 0건을 돌려주고 빈 자리가 갈린다
    await user.type(screen.getByPlaceholderText('데이터 검색...'), 'zzz');

    // 검색어는 따옴표와 함께 span 으로 쪼개져 있어 role=status(라이브 리전)의 전체 문구로 단언한다
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent("'zzz'에 대한 결과가 없습니다.");
    expect(status).toHaveTextContent('다른 키워드로 검색해 보세요.');
    // 「검색 초기화」는 리전 밖(형제)에 있다 — 지연 갈아 끼우기로 버튼이 다시 만들어져 초점이 끊기지 않게
    expect(within(status).queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '검색 초기화' })).toBeInTheDocument();
  });

  it('검색 초기화를 누르면 검색어가 비고 초점이 검색 입력으로 돌아온다', async () => {
    const { user } = renderDataTab(['data:import'], [searchAwareDataHandler]);
    await screen.findByRole('heading', { name: '데이터 (2행)' });
    const searchInput = screen.getByPlaceholderText('데이터 검색...');
    await user.type(searchInput, 'zzz');
    const resetButton = await screen.findByRole('button', { name: '검색 초기화' });

    await user.click(resetButton);

    expect(searchInput).toHaveValue('');
    // 초기화로 빈 자리가 사라지면서 버튼까지 떨어지지만 초점은 검색 입력으로 돌아온다(WD-985)
    expect(searchInput).toHaveFocus();
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
  });

  it('검색 0건 자리에는 행 추가 버튼이 없다', async () => {
    const { user } = renderDataTab(['data:import'], [searchAwareDataHandler]);
    // 권한(data:import)이 살아 있음의 근거 — 툴바의 「행 추가」는 계속 보인다
    expect(await screen.findByRole('button', { name: '행 추가' })).toBeInTheDocument();
    await screen.findByRole('heading', { name: '데이터 (2행)' });

    await user.type(screen.getByPlaceholderText('데이터 검색...'), 'zzz');
    const status = await screen.findByRole('status');
    const card = status.closest('[data-slot="card"]');
    expect(card).not.toBeNull();
    // 목록 밖 액션(「행 추가」)과 섞이지 않게 빈 카드 안만 본다 — 툴바 버튼은 카드 밖이라 잡히지 않는다
    expect(within(card as HTMLElement).queryByRole('button', { name: '행 추가' })).not.toBeInTheDocument();
    expect(within(card as HTMLElement).getByRole('button', { name: '검색 초기화' })).toBeInTheDocument();
  });
});

describe('데이터 탭 — 행 표시·검색·정렬·선택·삭제 (WD-1436)', () => {
  // 가상화 표가 happy-dom 에서 행을 그리게 크기를 돌린다 — 크기·위치 단언은 하지 않는다
  let restoreSize: () => void;
  beforeEach(() => {
    restoreSize = stubVirtualizerSize();
  });
  afterEach(() => {
    restoreSize();
  });

  /** 숫자·텍스트 열 세 개 — id(PK)·이름·금액 */
  const dataset = createDatasetDetail({
    id: 1,
    rowCount: 3,
    columns: [
      createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
      createColumn({ id: 2, columnName: 'name', displayName: '이름', dataType: 'TEXT', isPrimaryKey: false, columnOrder: 1 }),
      createColumn({ id: 3, columnName: 'amount', displayName: '금액', dataType: 'INTEGER', isPrimaryKey: false, columnOrder: 2 }),
    ],
  });
  const ROWS = [
    { _id: 101, id: 1, name: 'Alice', amount: 10 },
    { _id: 102, id: 2, name: 'Bob', amount: 20 },
    { _id: 103, id: 3, name: 'Carol', amount: 30 },
  ];

  /** 선택 바(「N개 행 선택됨」 줄)에서 버튼을 찾는다 */
  const barButton = (name: string) =>
    within(screen.getByText(/개 행 선택됨/).parentElement as HTMLElement).getByRole('button', { name });

  /** 데이터 조회를 가로채 쿼리(검색·정렬)를 모두 기록하고, rows 를 돌려준다 */
  function dataCalls(rows: Record<string, unknown>[] = ROWS, filter?: (url: URL) => Record<string, unknown>[]) {
    return captureRequests('get', '/datasets/1/data', ({ url }) => {
      const picked = filter ? filter(url) : rows;
      return HttpResponse.json({
        columns: dataset.columns,
        rows: picked,
        page: 0,
        size: 50,
        totalElements: picked.length,
        totalPages: 1,
      });
    });
  }

  it('상세의 행 수(rowCount)가 있어도 데이터 조회가 0건이면 빈 상태 메시지가 표시된다', async () => {
    // rowCount=3 이므로 상세 기준이 아니라 데이터 응답(totalElements=0)을 따라 렌더링한다
    renderDataTabScreen(dataset, []);

    expect(await screen.findByText(TITLE)).toBeInTheDocument();
  });

  it('데이터 검색 입력은 디바운스 뒤 /data 에 search 파라미터로 전달되고 결과가 좁혀진다', async () => {
    const data = dataCalls(ROWS, (url) => (url.searchParams.get('search') === 'Alice' ? [ROWS[0]] : ROWS));
    const { user } = renderDataTabScreen(dataset, ROWS, { handlers: [data.handler] });
    expect(await screen.findByText('Bob')).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('데이터 검색...'), 'Alice');

    await waitFor(() => expect(screen.queryByText('Bob')).not.toBeInTheDocument());
    expect(await screen.findByText('Alice')).toBeInTheDocument();
    expect(data.calls.some((c) => c.url.searchParams.get('search') === 'Alice')).toBe(true);
  });

  it('컬럼 헤더 미니 차트를 누르면 ColumnStats 팝오버가 열리고 Escape 로 닫힌다', async () => {
    const stats = [
      {
        columnName: 'name', dataType: 'TEXT', totalCount: 3, nullCount: 0, nullPercent: 0, distinctCount: 3,
        minValue: null, maxValue: null, avgValue: null, sampled: false,
        topValues: [{ value: 'Alice', count: 1 }, { value: 'Bob', count: 1 }, { value: 'Carol', count: 1 }],
      },
    ];
    const { user } = renderDataTabScreen(dataset, ROWS, {
      handlers: [http.get(`${API}/datasets/1/stats`, () => HttpResponse.json(stats))],
    });
    await screen.findByText('Alice');

    // 첫 미니차트(name 컬럼 TEXT)의 제목으로 찾는다
    await user.click((await screen.findAllByTitle('클릭하여 통계 보기'))[0]);

    // Popover 내용: Top values 라벨과 최빈값
    expect(await screen.findByText('Top values')).toBeInTheDocument();
    // WD-1769: 접근성 이름은 happy-dom 이 공백을 스스로 넣으므로 DOM 글자를 본다
    expect(within(screen.getByRole('dialog')).getByText('name').parentElement?.textContent).toBe('name TEXT');
    expect(within(screen.getByRole('dialog')).getAllByText(/Alice|Bob|Carol/).length).toBeGreaterThan(0);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('Top values')).not.toBeInTheDocument());
  });

  /**
   * 통계 버튼 시험의 공통 준비(WD-1805) — 날짜 열(created, 표시 이름 없음)을 더하고,
   * 통계는 name 과 날짜 열(created·updated·closed)만 돌려줘 id·amount 는 「통계가 아직 없는 열」이 된다.
   */
  function renderWithStats() {
    const withDate = createDatasetDetail({
      id: 1,
      rowCount: 3,
      columns: [
        ...dataset.columns,
        createColumn({ id: 4, columnName: 'created', displayName: null, dataType: 'DATE', isPrimaryKey: false, columnOrder: 3 }),
        createColumn({ id: 5, columnName: 'updated', displayName: null, dataType: 'TIMESTAMP', isPrimaryKey: false, columnOrder: 4 }),
        createColumn({ id: 6, columnName: 'closed', displayName: null, dataType: 'DATE', isPrimaryKey: false, columnOrder: 5 }),
      ],
    });
    const base = { totalCount: 3, nullCount: 0, nullPercent: 0, distinctCount: 3, avgValue: null, sampled: false };
    const stats = [
      { ...base, columnName: 'name', dataType: 'TEXT', minValue: null, maxValue: null, topValues: [{ value: 'Alice', count: 1 }] },
      { ...base, columnName: 'created', dataType: 'DATE', minValue: '2026-01-01', maxValue: '2026-12-31', topValues: [] },
      { ...base, columnName: 'updated', dataType: 'TIMESTAMP', minValue: '2026-03-01', maxValue: null, topValues: [] },
      { ...base, columnName: 'closed', dataType: 'DATE', minValue: null, maxValue: null, topValues: [] },
    ];
    return renderDataTabScreen(withDate, ROWS, {
      handlers: [http.get(`${API}/datasets/1/stats`, () => HttpResponse.json(stats))],
    });
  }

  it('Tab 으로 통계 버튼에 닿아 Enter·Space 로 열고 Esc 로 닫으면 초점이 돌아온다 (WD-1805)', async () => {
    const { user } = renderWithStats();
    const trigger = await screen.findByRole('button', { name: '이름 통계 보기' });

    // 같은 머리글의 정렬 버튼 바로 다음 Tab 자리다
    screen.getByRole('button', { name: '이름' }).focus();
    await user.tab();
    expect(trigger).toHaveFocus();

    for (const key of ['{Enter}', ' ']) {
      await user.keyboard(key);
      expect(await screen.findByRole('dialog', { name: '이름 통계' })).toBeInTheDocument();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(trigger).toHaveFocus();
    }
    // 정렬로 번지지 않는다
    expect(screen.getByRole('columnheader', { name: '이름' })).toHaveAttribute('aria-sort', 'none');
  });

  it('통계 버튼은 열마다 이름이 다르고, 날짜 열은 보이는 범위까지, 통계가 없는 열은 버튼이 없다 (WD-1805)', async () => {
    renderWithStats();
    await screen.findByRole('button', { name: '이름 통계 보기' });

    expect(screen.getByRole('button', { name: 'created 통계 보기 2026-01-01 ~ 2026-12-31' })).toBeInTheDocument();
    // 최소만 있으면 보이는 글대로(이름의 끝 공백은 잘린다), 둘 다 없으면 범위 없이
    expect(screen.getByRole('button', { name: 'updated 통계 보기 2026-03-01 ~' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'closed 통계 보기' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^ID 통계/ })).not.toBeInTheDocument();
    // 머리글 칸은 컬럼 이름만으로 읽힌다
    expect(screen.getByRole('columnheader', { name: '이름' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'created' })).toBeInTheDocument();
  });

  it('날짜 열의 통계 창에 최소·최대가 보이고, 없는 값의 줄은 없다 (WD-1831)', async () => {
    const { user } = renderWithStats();
    await screen.findByRole('button', { name: '이름 통계 보기' });
    /** 열의 통계 창을 열어 라벨 옆 값 글자를 읽고 닫는다 — 라벨이 없으면 null */
    const readStats = async (column: string) => {
      await user.click(screen.getByRole('button', { name: new RegExp(`^${column} 통계 보기`) }));
      const dialog = await screen.findByRole('dialog', { name: `${column} 통계` });
      const valueOf = (label: string) => within(dialog).queryByText(label)?.nextElementSibling?.textContent ?? null;
      const read = { min: valueOf('Min'), max: valueOf('Max'), avg: valueOf('Avg'), nulls: valueOf('Null') };
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      return read;
    };

    expect(await readStats('created')).toEqual({ min: '2026-01-01', max: '2026-12-31', avg: null, nulls: '0 (0.0%)' });
    // TIMESTAMP 열, 최소만 있음 — 빈 Max 줄이나 「null」 글자를 만들지 않는다
    expect(await readStats('updated')).toEqual({ min: '2026-03-01', max: null, avg: null, nulls: '0 (0.0%)' });
    expect(await readStats('closed')).toEqual({ min: null, max: null, avg: null, nulls: '0 (0.0%)' });
  });

  /** 값이 모두 빈 열의 통계 — 갈래별 시험은 타입과 필요한 값만 덮어쓴다 (WD-1831) */
  const emptyStats: ColumnStatsResponse = {
    columnName: 'memo', dataType: 'TEXT', totalCount: 3, nullCount: 3, nullPercent: 100, distinctCount: 0,
    minValue: null, maxValue: null, avgValue: null, sampled: false, topValues: [],
  };

  it.each([
    [0.004, '0.004'],
    [20.25, '20.25'],
  ])('숫자 열의 통계 창은 평균 %s 를 「%s」로 보인다 (WD-1881)', async (avgValue, text) => {
    const { user } = renderScreen(<ColumnMiniChart stats={{ ...emptyStats, dataType: 'DECIMAL', avgValue }} label="비율" />);

    await user.click(screen.getByRole('button', { name: '비율 통계 보기' }));

    const dialog = await screen.findByRole('dialog', { name: '비율 통계' });
    expect(within(dialog).getByText('Avg').nextElementSibling?.textContent).toBe(text);
  });

  it.each<[string, Partial<ColumnStatsResponse>]>([
    ['숫자', { dataType: 'INTEGER' }],
    ['글자', { dataType: 'TEXT' }],
    ['참거짓', { dataType: 'BOOLEAN' }],
    ['날짜', { dataType: 'DATE' }],
    ['공간', { dataType: 'GEOMETRY' }],
    ['true/false 가 아닌 참거짓', { dataType: 'BOOLEAN', topValues: [{ value: '1', count: 3 }] }],
  ])('그릴 값이 없는 %s 열의 통계 버튼에 「-」가 보이고 누르면 통계 창이 열린다 (WD-1831)', async (_kind, overrides) => {
    const { user } = renderScreen(<ColumnMiniChart stats={{ ...emptyStats, ...overrides }} label="메모" />);

    // 표시는 낭독에서 빠져 버튼 이름은 그대로다
    const trigger = screen.getByRole('button', { name: '메모 통계 보기' });
    expect(within(trigger).getByText('-')).toHaveAttribute('aria-hidden', 'true');

    await user.click(trigger);
    expect(within(await screen.findByRole('dialog', { name: '메모 통계' })).getByText('3 (100.0%)')).toBeInTheDocument();
  });

  it('그릴 값이 있는 열의 통계 버튼에는 「-」가 없다 (WD-1831)', () => {
    renderScreen(<ColumnMiniChart stats={{ ...emptyStats, topValues: [{ value: 'Alice', count: 3 }] }} label="메모" />);
    expect(within(screen.getByRole('button', { name: '메모 통계 보기' })).queryByText('-')).not.toBeInTheDocument();
  });

  // (WD-1859) 표본으로 구한 통계는 창의 Total 까지 표본 행 수라, 값이 모두 빈 열에도 안내가 있어야 한다
  it.each<[string, ColumnStatsResponse['topValues']]>([
    ['값이 있는', [{ value: 'Alice', count: 3 }]],
    ['값이 모두 빈', []],
  ])('표본으로 구한 통계의 창에만 표본 안내가 보인다 — %s 열 (WD-1859)', async (_kind, topValues) => {
    const notice = '* 10만행 초과 데이터셋으로 샘플링된 통계입니다';
    /** 통계 창을 열어 돌려준다 */
    const openDialog = async (sampled: boolean) => {
      const view = renderScreen(<ColumnMiniChart stats={{ ...emptyStats, topValues, sampled }} label="메모" />);
      await view.user.click(screen.getByRole('button', { name: '메모 통계 보기' }));
      return { view, dialog: await screen.findByRole('dialog', { name: '메모 통계' }) };
    };

    const sampled = await openDialog(true);
    // 숫자를 읽기 전에 알아야 하므로 안내가 Total 보다 앞에 있다
    const noticeEl = within(sampled.dialog).getByText(notice);
    expect(noticeEl.compareDocumentPosition(within(sampled.dialog).getByText('Total')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    sampled.view.unmount();

    const full = await openDialog(false);
    expect(within(full.dialog).queryByText(notice)).not.toBeInTheDocument();
  });

  it('SQL 버튼으로 SQL 편집기를 연다', async () => {
    const { user } = renderDataTabScreen(dataset, [ROWS[0]]);
    await screen.findByText('Alice');

    await user.click(screen.getByRole('button', { name: /SQL/ }));

    expect((await screen.findAllByRole('button', { name: /실행|Run/ }))[0]).toBeInTheDocument();
  });

  it('행을 고르면 선택 바가 뜨고, 삭제를 누르면 파괴 스타일 확인 창이 열린다', async () => {
    const { user } = renderDataTabScreen(dataset, ROWS.slice(0, 2));
    await screen.findByText('Alice');

    await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));

    // 선택 바 — "N개 행 선택됨" 과 「삭제」
    expect(await screen.findByText(/개 행 선택됨/)).toBeInTheDocument();
    await user.click(barButton('삭제'));

    const alert = await screen.findByRole('alertdialog');
    expect(within(alert).getByText('행 삭제 확인')).toBeInTheDocument();
    // WD-13: className 흉내가 아니라 variant — data-variant 로 확인한다
    expect(within(alert).getByRole('button', { name: '삭제' })).toHaveAttribute('data-variant', 'destructive');
  });

  it('컬럼 헤더 정렬 버튼을 누르면 sortBy·sortDir 파라미터로 다시 조회한다', async () => {
    const data = dataCalls(ROWS.slice(0, 2));
    const { user } = renderDataTabScreen(dataset, ROWS.slice(0, 2), { handlers: [data.handler] });
    await screen.findByText('Alice');

    // "이름" 컬럼 헤더 버튼(displayName='이름')
    await user.click(screen.getAllByRole('button', { name: /이름/ })[0]);

    // 도착할 때까지 기다린다(WD-257)
    await waitFor(() => expect(data.calls.find((c) => c.url.searchParams.get('sortBy') === 'name')?.url.searchParams.get('sortDir')).toBe('ASC'));
  });

  it('정렬 중인 머리글에 aria-sort 로 방향을 알리고, 나머지 머리글은 none 이다 (WD-337)', async () => {
    const { user } = renderDataTabScreen(dataset, ROWS.slice(0, 2));
    // 정렬하면 다시 조회하는 동안 표가 다시 그려질 수 있어 요소를 쥐지 않고 매번 새로 찾는다
    const nameHeader = () => screen.getByRole('columnheader', { name: /이름/ });
    const idHeader = () => screen.getByRole('columnheader', { name: /^ID/ });
    await screen.findByRole('columnheader', { name: /이름/ });
    // 정렬 전에는 모두 none
    expect(nameHeader()).toHaveAttribute('aria-sort', 'none');
    expect(idHeader()).toHaveAttribute('aria-sort', 'none');

    // 한 번 → 오름차순, 두 번 → 내림차순. 다른 머리글은 none 그대로
    await user.click(within(nameHeader()).getByRole('button'));
    await waitFor(() => expect(nameHeader()).toHaveAttribute('aria-sort', 'ascending'));
    expect(idHeader()).toHaveAttribute('aria-sort', 'none');
    await user.click(within(nameHeader()).getByRole('button'));
    await waitFor(() => expect(nameHeader()).toHaveAttribute('aria-sort', 'descending'));
  });

  // 회귀(#82): 보이지 않는 행이 선택 상태로 남아 있으면 "삭제" 클릭 시 의도치 않은 행까지 삭제될 수 있다
  it('검색 필터를 바꾸면 이전에 선택된 행이 자동으로 해제된다 (refs #82)', async () => {
    const data = dataCalls(ROWS, (url) => {
      const search = url.searchParams.get('search') ?? '';
      return search ? ROWS.filter((r) => r.name.includes(search)) : ROWS;
    });
    const { user } = renderDataTabScreen(dataset, ROWS, { handlers: [data.handler] });
    await screen.findByText('Alice');

    // 1) 행 1, 2 선택 → 액션바에 "2개 행 선택됨"
    await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
    await user.click(screen.getByRole('checkbox', { name: '행 2 선택' }));
    expect(await screen.findByText('2개 행 선택됨')).toBeInTheDocument();

    // 2) 검색어 입력 → 디바운스 뒤 결과가 1행으로 줄어든다
    await user.type(screen.getByPlaceholderText('데이터 검색...'), 'Carol');
    await waitFor(() => expect(screen.queryByText('Alice')).not.toBeInTheDocument());
    expect(await screen.findByText('Carol')).toBeInTheDocument();

    // 3) 핵심: 선택된 행이 모두 초기화되어 액션바가 사라진다(보이지 않는 행 삭제 위험)
    await waitFor(() => expect(screen.queryByText(/개 행 선택됨/)).not.toBeInTheDocument());
    // 4) 남은 행의 체크박스도 해제 상태
    expect(screen.getByRole('checkbox', { name: '행 1 선택' })).not.toBeChecked();
  });

  it('전체 선택을 누르면 모든 행이 선택되고, 선택 바에 비파괴 액션과 삭제가 함께 보인다', async () => {
    const { user } = renderDataTabScreen(dataset, ROWS);
    await screen.findByText('Alice');

    await user.click(screen.getByRole('checkbox', { name: '전체 선택' }));

    expect(await screen.findByText('3개 행 선택됨')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '선택 행 CSV 내보내기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '선택 해제' })).toBeInTheDocument();
    // 파괴 액션도 함께 유지
    expect(screen.getByRole('button', { name: '삭제' })).toBeInTheDocument();

    // 선택 해제 → 액션 바가 사라진다
    await user.click(screen.getByRole('button', { name: '선택 해제' }));
    await waitFor(() => expect(screen.queryByText(/개 행 선택됨/)).not.toBeInTheDocument());
  });

  // 회귀(#13): null DB 값은 'NULL' 텍스트가 아닌 dash 로 그린다
  it('null 값은 NULL 텍스트가 아닌 dash(-)로 표시된다 (refs #13)', async () => {
    renderDataTabScreen(dataset, [
      { _id: 101, id: 1, name: 'Alice', amount: null },
      { _id: 102, id: 2, name: null, amount: 20 },
    ]);
    await screen.findByText('Alice');

    expect(screen.queryByText('NULL')).not.toBeInTheDocument();
    // null 셀은 정확히 '-' 글자만 가진 셀이다(클래스 선택자 대신 셀 역할로 확인)
    expect(screen.getAllByRole('cell', { name: '-' }).length).toBeGreaterThan(0);
  });

  // (#770) DATE/TIMESTAMP 에 JS Date 가 해석 못 하는 값(±infinity, BC, 연도 10000 등)이 한 행만 있어도
  // formatCellValue 가 RangeError 를 던져 데이터 탭 전체가 에러 화면이 됐다.
  it('±infinity·BC 등 파싱 불가 날짜가 있어도 탭이 렌더되고 원문이 표시된다 (#770)', async () => {
    const dateDetail = createDatasetDetail({
      id: 1,
      rowCount: 4,
      columns: [
        createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
        createColumn({ id: 2, columnName: 'label', displayName: '라벨', dataType: 'TEXT', columnOrder: 1 }),
        createColumn({ id: 3, columnName: 'ts', displayName: '시각', dataType: 'TIMESTAMP', columnOrder: 2 }),
        createColumn({ id: 4, columnName: 'd', displayName: '일자', dataType: 'DATE', columnOrder: 3 }),
      ],
    });
    const rows = [
      { _id: 101, id: 1, label: 'normal', ts: '2024-05-01T01:00:00.000+00:00', d: '2024-05-01' },
      // 현재 API(#769 미수정) 응답 형태
      { _id: 102, id: 2, label: 'cur-neg-inf', ts: '-292269054-12-02T23:00:00.000+00:00', d: '0000-01-01' },
      { _id: 103, id: 3, label: 'cur-bc', ts: '-0043-03-15T01:00:00.000+00:00', d: '2024-02-30' },
      // #769 이후 예상되는 PG 원문 형태
      { _id: 104, id: 4, label: 'pg-raw', ts: '0044-03-15 10:00:00 BC', d: 'infinity' },
    ];
    const { user } = renderDataTabScreen(dateDetail, rows);

    // 탭 전체 에러 화면이 아니어야 한다
    expect(await screen.findByRole('heading', { name: /데이터 \(4행\)/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '페이지를 불러오는 중 문제가 발생했습니다' })).not.toBeInTheDocument();

    // 파싱 불가 값은 원문 그대로 표시
    const table = screen.getByRole('table');
    for (const raw of [
      '-292269054-12-02T23:00:00.000+00:00',
      '0000-01-01',
      '-0043-03-15T01:00:00.000+00:00',
      '2024-02-30',
      '0044-03-15 10:00:00 BC',
      'infinity',
    ]) {
      expect(within(table).getByRole('cell', { name: raw })).toBeInTheDocument();
    }

    // 정상 행은 기존처럼 로케일 포맷(원문 ISO 문자열이 아님)
    const normalRow = within(table).getAllByRole('row').find((r) => r.textContent?.includes('normal')) as HTMLElement;
    expect(normalRow).toHaveTextContent('2024. 5. 1.');
    expect(normalRow).not.toHaveTextContent('2024-05-01');

    // SQL 편집기로 문제 행을 고칠 수 있어야 한다
    await user.click(screen.getByRole('button', { name: /SQL/ }));
    expect((await screen.findAllByRole('button', { name: /실행|Run/ }))[0]).toBeInTheDocument();
  });

  // (#774) 브라우저 시간대(서울)에 없는 벽시계 시각은 셀에 원문을 그대로 보인다 — vitest TZ 가 Asia/Seoul 로 고정이다
  it('DST 공백·표준시 전환 시각은 셀에 원문 그대로, 정상 값은 기존처럼 로컬 포맷으로 보인다 (#774)', async () => {
    const dstDataset = createDatasetDetail({
      id: 1,
      rowCount: 3,
      columns: [
        createColumn({ id: 1, columnName: 'label', displayName: 'label', dataType: 'TEXT', isPrimaryKey: false, isNullable: true, columnOrder: 0 }),
        createColumn({ id: 2, columnName: 'ts', displayName: 'ts', dataType: 'TIMESTAMP', isPrimaryKey: false, isNullable: true, columnOrder: 1 }),
      ],
    });
    renderDataTabScreen(dstDataset, [
      { id: 1, label: 'dst', ts: '1988-05-08 02:30:00' },
      { id: 2, label: 'std', ts: '1908-04-01 00:00:00' },
      { id: 3, label: 'normal', ts: '2024-01-02T01:15:00.000+00:00' },
    ]);
    await screen.findByText('dst');

    const rowOf = (label: string) => screen.getAllByRole('row').find((r) => within(r).queryByRole('cell', { name: label })) as HTMLElement;
    // 수정 전에는 '1988. 5. 8. 오전 3:30' / '1908. 4. 1. 오전 12:02' 로 보였다
    expect(within(rowOf('dst')).getByRole('cell', { name: '1988-05-08 02:30:00' })).toBeInTheDocument();
    expect(within(rowOf('std')).getByRole('cell', { name: '1908-04-01 00:00:00' })).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: /오전 3:30/ })).not.toBeInTheDocument();
    // 정상 값(UTC 01:15 = 서울 10:15)은 기존 포맷 그대로
    expect(within(rowOf('normal')).getByRole('cell', { name: '2024. 1. 2. 오전 10:15' })).toBeInTheDocument();
  });

  // (WD-101) NUMERIC(18,6)·BIGINT 값이 JSON 숫자로 오면 JS double 로 깎였다. 이제 API 는 정밀도를 잃는 값을 문자열로 보낸다.
  it('정밀도를 잃는 소수·큰 정수 문자열 응답이 그리드와 편집 대화상자에 그대로 표시된다 (WD-101)', async () => {
    const numericDetail = createDatasetDetail({
      id: 1,
      rowCount: 1,
      columns: [
        createColumn({ id: 1, columnName: 'label', displayName: '라벨', dataType: 'TEXT', isPrimaryKey: false, columnOrder: 0 }),
        createColumn({ id: 2, columnName: 'price', displayName: '가격', dataType: 'DECIMAL', isPrimaryKey: false, columnOrder: 1 }),
        createColumn({ id: 3, columnName: 'big', displayName: '큰수', dataType: 'INTEGER', isPrimaryKey: false, columnOrder: 2 }),
        createColumn({ id: 4, columnName: 'small', displayName: '작은수', dataType: 'INTEGER', isPrimaryKey: false, columnOrder: 3 }),
      ],
    });
    // 서버(DatasetRowValuesSerializer)가 보내는 모양: 소수·2^53 밖 정수는 문자열, 행 id·작은 정수는 숫자
    const { user } = renderDataTabScreen(numericDetail, [
      { id: 1, label: 'precise', price: '123456789012.123456', big: '9007199254740993', small: 5 },
    ]);
    const table = await screen.findByRole('table');

    expect(await within(table).findByRole('cell', { name: '123456789012.123456' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: '9007199254740993' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: '5' })).toBeInTheDocument();
    // 깎인 값이 어디에도 보이면 안 된다
    expect(table).not.toHaveTextContent('123456789012.12346');
    expect(table).not.toHaveTextContent('9007199254740992');

    // 편집 대화상자도 같은 값으로 열려야 한다 — 행 id 가 숫자로 남아 있어야 편집 대상이 잡힌다
    await user.dblClick(within(table).getByRole('cell', { name: 'precise' }));
    expect(await within(await screen.findByRole('dialog')).findByRole('heading', { name: /행 편집 \(ID: 1\)/ })).toBeInTheDocument();
    expect(document.querySelector('#edit-price')).toHaveValue('123456789012.123456');
    expect(document.querySelector('#edit-big')).toHaveValue('9007199254740993');
    expect(document.querySelector('#edit-small')).toHaveValue('5');
  });

  // (WD-104) SQL 탭 결과도 정밀도를 잃는 값을 문자열로(배열 원소 포함), 작은 정수는 숫자로 받는다 — 표시 회귀 가드
  it('SQL 결과 표가 정밀도를 잃는 소수·큰 정수 문자열 응답을 그대로 표시한다 (WD-104)', async () => {
    const execute = captureRequests('post', '/datasets/1/query', () =>
      HttpResponse.json({
        queryType: 'SELECT',
        columns: ['price', 'big', 'total', 'wide', 'cnt', 'arr', 'missing'],
        rows: [
          {
            price: '123456789012.123456',
            big: '9007199254740993',
            total: '9007199254740994',
            wide: '12345678901234567890123',
            cnt: 3,
            arr: ['123456789012.123456', '1.5'],
            missing: null,
          },
        ],
        affectedRows: 1,
        executionTimeMs: 4,
        error: null,
      }),
    );
    const { user } = renderDataTabScreen(dataset, [ROWS[0]], { handlers: [execute.handler] });
    await screen.findByText('Alice');
    await user.click(screen.getByRole('button', { name: /SQL/ }));

    await replaceSqlEditor('SELECT price FROM t');
    await user.click(screen.getByRole('button', { name: '실행' }));
    await waitFor(() => expect(execute.calls).toHaveLength(1));

    // SQL 결과 표는 데이터 그리드와 구분하려고 헤더 이름으로 잡는다
    const result = (await screen.findAllByRole('table')).find((tb) => within(tb).queryByRole('columnheader', { name: 'wide' })) as HTMLElement;
    expect(result).toBeDefined();
    for (const text of ['123456789012.123456', '9007199254740993', '9007199254740994', '12345678901234567890123', '3', '123456789012.123456,1.5', 'NULL']) {
      expect(within(result).getByRole('cell', { name: text })).toBeInTheDocument();
    }
    // 깎인 값이 어디에도 보이면 안 된다
    expect(result).not.toHaveTextContent('123456789012.12346');
    expect(result).not.toHaveTextContent('9007199254740992');
  });

  // (WD-2008) SQL 「실행」을 disabled 로 잠그면 누른 버튼의 초점이 body 로 떨어진다. aria-disabled 로 잠그고,
  // 초점이 남으면서 생기는 Enter 자동 반복은 버려 같은 SQL(특히 DML)이 다시 실행되지 않게 한다.
  // 초점 자체는 happy-dom 이 disabled 버튼에도 남겨 거짓 통과하므로 여기서 재지 않고 E2E(sql-run-focus.spec.ts)가 본다.
  it.each([
    ['SELECT 성공', 200, { queryType: 'SELECT', columns: ['price'], rows: [{ price: 7 }], affectedRows: 0, executionTimeMs: 4, error: null }, '1행 반환'],
    ['UPDATE 성공', 200, { queryType: 'UPDATE', columns: [], rows: [], affectedRows: 1, executionTimeMs: 4, error: null }, /1행이 영향 받았습니다/],
    ['500 실패', 500, { message: '서버 오류' }, '서버 오류'],
    ['200 오류 응답', 200, { queryType: 'SELECT', columns: [], rows: [], affectedRows: 0, executionTimeMs: 4, error: '문법 오류' }, '문법 오류'],
  ])('SQL 실행 중 「실행」을 aria-disabled 로 잠그고, %s 뒤 풀리며 Enter 반복은 다시 실행하지 않는다 (WD-2008)', async (_name, status, body, shown) => {
    const gate = createGate();
    const execute = captureRequests('post', '/datasets/1/query', async () => {
      await gate.promise;
      return HttpResponse.json(body, { status });
    });
    const { user } = renderDataTabScreen(dataset, [ROWS[0]], { handlers: [execute.handler] });
    await screen.findByText('Alice');
    await user.click(screen.getByRole('button', { name: /SQL/ }));
    await replaceSqlEditor('SELECT price FROM t');

    const button = screen.getByRole('button', { name: '실행' });
    // 편집기에 넣은 SQL 이 상태에 반영돼 버튼이 켜진 뒤에 초점을 옮긴다
    await waitFor(() => expect(button).toBeEnabled());
    button.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(execute.calls).toHaveLength(1));
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    // 실행 중 따로 한 번 더 누른 Enter 는 요청을 보내지 않는다
    await user.keyboard('{Enter}');
    expect(execute.calls).toHaveLength(1);

    gate.release();
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
    expect(await screen.findByText(shown)).toBeInTheDocument();
    expect(execute.calls).toHaveLength(1);
    // 누르고 있던 Enter 의 자동 반복은 버린다(기본 동작 = click 취소)
    expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
    // 떼고 새로 누른 Enter 는 다시 실행한다
    await user.keyboard('{Enter}');
    await waitFor(() => expect(execute.calls).toHaveLength(2));
  });

  // 실행 뒤 편집기를 고치면 화면의 결과와 다른 SQL 이 열렸다 — 결과를 낸 SQL 을 넘긴다
  it.each([
    ['분석 쿼리로 열기', '/analytics/queries/new'],
    ['차트로 만들기', '/analytics/charts/new'],
  ])('실행 뒤 SQL 을 고쳐도 「%s」는 실행한 SQL 을 넘긴다 (WD-2008)', async (name, path) => {
    const execute = captureRequests('post', '/datasets/1/query', () =>
      HttpResponse.json({ queryType: 'SELECT', columns: ['price'], rows: [{ price: 7 }], affectedRows: 0, executionTimeMs: 4, error: null }),
    );
    const { user, location } = renderDataTabScreen(dataset, [ROWS[0]], { handlers: [execute.handler] });
    await screen.findByText('Alice');
    await user.click(screen.getByRole('button', { name: /SQL/ }));
    await replaceSqlEditor('SELECT price FROM t');
    await user.click(screen.getByRole('button', { name: '실행' }));
    await screen.findByText('1행 반환');

    // 실행한 SQL 과 다르게 고친다
    await replaceSqlEditor('-- 고친 뒤\nSELECT price FROM t');
    await user.click(screen.getByRole('button', { name }));

    const url = new URL(location(), 'http://localhost');
    expect(url.pathname).toBe(path);
    expect(url.searchParams.get('sql')).toBe('SELECT price FROM t');
  });

  /** SQL 편집기를 열고 sql 을 넣는다 — 응답 본문(또는 응답을 만드는 함수)과 붙잡을 게이트를 받고, 실행은 run() 으로 한다 */
  async function openSql(body: object | (() => Response), sql = 'SELECT price FROM t', gate?: ReturnType<typeof createGate>) {
    const execute = captureRequests('post', '/datasets/1/query', async () => {
      await gate?.promise;
      return typeof body === 'function' ? body() : HttpResponse.json(body);
    });
    const { user } = renderDataTabScreen(dataset, [ROWS[0]], { handlers: [execute.handler] });
    await screen.findByText('Alice');
    await user.click(screen.getByRole('button', { name: /SQL/ }));
    await replaceSqlEditor(sql);
    return { user, execute, run: () => user.click(screen.getByRole('button', { name: '실행' })) };
  }

  // (WD-2036) 실행 뒤 SQL 을 고치면 화면의 결과와 두 링크는 앞서 실행한 SQL 의 것이다 — 배너로 알린다
  describe('이전 실행 결과 안내 (WD-2036)', () => {
    const BANNER = '이전 실행 결과 — SQL 이 바뀌어 다시 실행하세요. 아래 버튼은 고친 SQL 이 아니라 실행한 SQL 을 엽니다.';
    const BANNER_NO_RERUN = '이전 실행 결과 — SQL 이 바뀌었습니다. 아래 버튼은 고친 SQL 이 아니라 실행한 SQL 을 엽니다.';
    // 오류에는 두 링크가 없어 버튼 문장이 빠진다
    const ERROR_BANNER = '이전 실행 결과 — SQL 이 바뀌어 다시 실행하세요.';
    const ERROR_BANNER_NO_RERUN = '이전 실행 결과 — SQL 이 바뀌었습니다.';
    const SELECT_BODY = { queryType: 'SELECT', columns: ['price'], rows: [{ price: 7 }], affectedRows: 0, executionTimeMs: 4, error: null };

    /** SQL 편집기를 열고 sql 을 넣어 「실행」까지 누른다 — 응답 본문(또는 응답을 만드는 함수)과 붙잡을 게이트를 받는다 */
    async function runSql(sql: string, body: object | (() => Response) = SELECT_BODY, gate?: ReturnType<typeof createGate>) {
      const { user, execute, run } = await openSql(body, sql, gate);
      await run();
      await waitFor(() => expect(execute.calls).toHaveLength(1));
      return { user, execute };
    }

    it('SQL 을 고치면 뜨고, 되돌리거나 다시 실행하면 사라진다', async () => {
      const { user, execute } = await runSql('SELECT price FROM t');
      await screen.findByText('1행 반환');
      expect(screen.queryByText(BANNER)).not.toBeInTheDocument();

      await replaceSqlEditor('SELECT price FROM t WHERE price > 1');
      expect((await screen.findByText(BANNER)).closest('[role="status"]')).not.toBeNull();

      await replaceSqlEditor('SELECT price FROM t');
      await waitFor(() => expect(screen.queryByText(BANNER)).not.toBeInTheDocument());

      await replaceSqlEditor('SELECT price FROM t WHERE price > 1');
      expect(await screen.findByText(BANNER)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '실행' }));
      await waitFor(() => expect(execute.calls).toHaveLength(2));
      await screen.findByText('1행 반환');
      expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
      expect((execute.calls[1].body as { sql: string }).sql).toBe('SELECT price FROM t WHERE price > 1');
    });

    it('앞뒤 공백만 다르면 뜨지 않는다', async () => {
      await runSql('\n SELECT price FROM t \n');
      await screen.findByText('1행 반환');
      expect(screen.queryByText(BANNER)).not.toBeInTheDocument();

      await replaceSqlEditor('\n SELECT price FROM t \n   ');
      expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
    });

    // 비교에서 줄바꿈을 맞추지 않는 것은 편집기가 CRLF 를 곧바로 LF 로 바꿔 돌려주기 때문이다 — 그 전제가 깨지면 이 시험이 실패한다
    it('이력에서 불러온 CRLF SQL 은 고쳤다가 되돌리면 사라진다', async () => {
      const execute = captureRequests('post', '/datasets/1/query', () => HttpResponse.json(SELECT_BODY));
      const history = { id: 1, queryType: 'SELECT', sql: 'SELECT price\r\nFROM t', sqlHidden: false, success: true, affectedRows: 1, executionTimeMs: 4, error: null, executedAt: '2024-01-01T00:00:00Z' };
      const { user } = renderDataTabScreen(dataset, [ROWS[0]], {
        handlers: [execute.handler, http.get(`${API}/datasets/1/queries`, () => HttpResponse.json(createPageResponse([history])))],
      });
      await screen.findByText('Alice');
      await user.click(screen.getByRole('button', { name: /SQL/ }));
      await user.click(await screen.findByRole('button', { name: '이력' }));
      await user.click(await screen.findByText(/SELECT price\s+FROM t/));
      await user.click(screen.getByRole('button', { name: '실행' }));
      await screen.findByText('1행 반환');
      expect(screen.queryByText(BANNER)).not.toBeInTheDocument();

      await replaceSqlEditor('SELECT price\nFROM t WHERE price > 1');
      expect(await screen.findByText(BANNER)).toBeInTheDocument();
      await replaceSqlEditor('SELECT price\nFROM t');
      expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
    });

    it('편집기를 비우면 실행할 것이 없으므로 다시 실행하라고 하지 않는다', async () => {
      await runSql('SELECT price FROM t');
      await screen.findByText('1행 반환');
      await replaceSqlEditor('');
      expect(await screen.findByText(BANNER_NO_RERUN)).toBeInTheDocument();
    });

    it('응답을 기다리는 동안 고치면 결과와 함께 뜬다', async () => {
      const gate = createGate();
      await runSql('SELECT price FROM t', SELECT_BODY, gate);
      await replaceSqlEditor('SELECT price FROM t WHERE price > 1');
      // 결과가 오기 전에는 알릴 대상이 없다
      expect(screen.queryByText(BANNER)).not.toBeInTheDocument();

      gate.release();
      expect(await screen.findByText(BANNER)).toBeInTheDocument();
      expect(screen.getByText('1행 반환')).toBeInTheDocument();
    });

    // 이미 반영된 변경이라 다시 실행하라고 권하면 두 번 적용될 수 있다
    it('DML 결과에는 다시 실행하라는 말 없이 뜬다', async () => {
      await runSql('UPDATE t SET price = 1', { ...SELECT_BODY, queryType: 'UPDATE', columns: [], rows: [], affectedRows: 3 });
      await screen.findByText(/3행이 영향 받았습니다/);

      await replaceSqlEditor('UPDATE t SET price = 2');
      expect(await screen.findByText(BANNER_NO_RERUN)).toBeInTheDocument();
    });

    // 서버가 오류를 응답하면 변경은 되돌려졌다 — DML 이어도 다시 실행하라고 한다
    it.each([
      ['SELECT', 'SELECT prise FROM t', 'SELECT price FROM t'],
      ['UPDATE', 'UPDATE t SET prise = 1', 'UPDATE t SET price = 1'],
    ])('%s 가 오류로 끝난 뒤 고치면 버튼 문장 없이 뜨고, 되돌리거나 다시 실행하면 사라진다', async (queryType, failed, fixed) => {
      const { user, execute } = await runSql(failed, { ...SELECT_BODY, queryType, columns: [], rows: [], error: '문법 오류' });
      await screen.findByText('문법 오류');
      expect(screen.queryByText(/이전 실행 결과/)).not.toBeInTheDocument();

      await replaceSqlEditor(fixed);
      expect(await screen.findByText(ERROR_BANNER)).toBeInTheDocument();
      expect(screen.getByText('문법 오류')).toBeInTheDocument();

      await replaceSqlEditor('');
      expect(await screen.findByText(ERROR_BANNER_NO_RERUN)).toBeInTheDocument();
      await replaceSqlEditor(failed);
      await waitFor(() => expect(screen.queryByText(/이전 실행 결과/)).not.toBeInTheDocument());

      await replaceSqlEditor(fixed);
      await screen.findByText(ERROR_BANNER);
      await user.click(screen.getByRole('button', { name: '실행' }));
      await waitFor(() => expect(execute.calls).toHaveLength(2));
      await screen.findByText('문법 오류');
      expect(screen.queryByText(/이전 실행 결과/)).not.toBeInTheDocument();
    });

    // 응답을 받지 못하면 변경이 반영됐는지 알 수 없다 — 다시 실행하라고 권하지 않는다
    it.each([
      ['서버 오류 응답', () => HttpResponse.json({ message: '서버가 응답하지 않습니다' }, { status: 500 }), '서버가 응답하지 않습니다'],
      ['연결 끊김', () => HttpResponse.error(), '쿼리 실행에 실패했습니다.'],
    ])('요청이 실패한 뒤 고치면 다시 실행하라는 말 없이 뜬다 — %s', async (_name, respond, message) => {
      await runSql('UPDATE t SET price = 1', respond);
      await screen.findByText(message);
      expect(screen.queryByText(/이전 실행 결과/)).not.toBeInTheDocument();

      await replaceSqlEditor('UPDATE t SET price = 2');
      expect(await screen.findByText(ERROR_BANNER_NO_RERUN)).toBeInTheDocument();
      expect(screen.getByText(message)).toBeInTheDocument();
    });
  });

  // (WD-2038) 실행 오류는 화면에만 뜨고 낭독되지 않았다 — 오류 상자를 alert 로 알린다
  describe('실행 오류 낭독 (WD-2038)', () => {
    it.each([
      ['200 오류 응답', () => HttpResponse.json({ queryType: 'SELECT', columns: [], rows: [], affectedRows: 0, executionTimeMs: 4, error: '문법 오류' }), '문법 오류'],
      ['500 실패', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }), '서버 오류'],
      ['연결 끊김', () => HttpResponse.error(), '쿼리 실행에 실패했습니다.'],
    ])('%s 는 alert 로 알린다', async (_name, respond, message) => {
      const { run } = await openSql(respond);
      await run();
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
    });

    // 같은 문구가 다시 와도 낭독되려면 상자가 새 노드여야 한다
    it('같은 오류가 다시 나면 새 alert 노드로 알린다', async () => {
      const { user, execute, run } = await openSql(() => HttpResponse.json({ message: '서버 오류' }, { status: 500 }));
      await run();
      const first = await screen.findByRole('alert');

      await user.click(screen.getByRole('button', { name: '실행' }));
      await waitFor(() => expect(execute.calls).toHaveLength(2));
      await waitFor(() => expect(first).not.toBeInTheDocument());

      const second = await screen.findByRole('alert');
      expect(second).not.toBe(first);
      expect(second).toHaveTextContent('서버 오류');
    });
  });

  // (WD-2038) 실행 성공도 화면에만 뜨고 낭독되지 않았다 — 늘 그려 두는 sr-only status 로 요약을 알린다
  describe('실행 결과 요약 낭독 (WD-2038)', () => {
    const SELECT_BODY = { queryType: 'SELECT', columns: ['price'], rows: [{ price: 7 }], affectedRows: 0, executionTimeMs: 4, error: null };

    /** 화면 낭독 전용(sr-only) status — 다른 status(배너 등)와 섞이지 않게 고른다 */
    function summaryRegion() {
      const regions = screen.queryAllByRole('status').filter((el) => el.classList.contains('sr-only'));
      expect(regions).toHaveLength(1);
      return regions[0];
    }

    it.each([
      ['SELECT 1행', SELECT_BODY, '쿼리 실행 완료 — 1행, 4ms'],
      ['SELECT 0행', { ...SELECT_BODY, rows: [] }, '쿼리 실행 완료 — 결과가 없습니다. (4ms)'],
    ])('%s 결과를 요약한다 — 실행 전에는 비어 있다', async (_name, body, summary) => {
      const { run } = await openSql(body);
      const region = summaryRegion();
      expect(region).toBeEmptyDOMElement();

      await run();
      await waitFor(() => expect(region).toHaveTextContent(summary));
      // 라이브 리전은 같은 노드여야 내용 변경이 읽힌다
      expect(summaryRegion()).toBe(region);
    });

    // DML 배너까지 status 면 같은 결과를 두 번 낭독한다
    it('UPDATE 는 요약만 알리고 화면 배너는 status 가 아니다', async () => {
      const { run } = await openSql({ ...SELECT_BODY, queryType: 'UPDATE', columns: [], rows: [], affectedRows: 3 });
      await run();
      expect(await screen.findByText(/3행이 영향 받았습니다/)).toBeInTheDocument();
      expect(summaryRegion()).toHaveTextContent('3개 행이 처리되었습니다. (4ms)');
      expect(screen.getAllByRole('status').filter((el) => el.textContent?.includes('영향 받았습니다'))).toHaveLength(0);
    });

    // 같은 문장이 다시 와도 낭독되려면 새 노드여야 하고, 편집만으로는 다시 읽히면 안 된다
    it('다시 실행하면 요약이 새 노드가 되고, SQL 만 고치면 그대로다', async () => {
      const { user, execute, run } = await openSql(SELECT_BODY);
      await run();
      const first = await screen.findByText('쿼리 실행 완료 — 1행, 4ms');

      await replaceSqlEditor('SELECT price FROM t WHERE price > 1');
      await screen.findByText(/이전 실행 결과/);
      expect(screen.getByText('쿼리 실행 완료 — 1행, 4ms')).toBe(first);

      await user.click(screen.getByRole('button', { name: '실행' }));
      await waitFor(() => expect(execute.calls).toHaveLength(2));
      await waitFor(() => expect(first).not.toBeInTheDocument());
      expect(await screen.findByText('쿼리 실행 완료 — 1행, 4ms')).not.toBe(first);
    });

    // 오류는 alert 가 맡는다
    it('오류 응답에는 요약이 비어 있다', async () => {
      const { run } = await openSql({ ...SELECT_BODY, columns: [], rows: [], error: '문법 오류' });
      await run();
      await screen.findByRole('alert');
      expect(summaryRegion()).toBeEmptyDOMElement();
    });
  });

  // (WD-2039) 서버가 행 상한에서 자른 결과를 전체로 오해하지 않게 화면과 낭독 요약에 「상위 N행」을 보인다
  describe('결과 잘림 안내 (WD-2039)', () => {
    const BODY = { queryType: 'SELECT', columns: ['price'], rows: [{ price: 7 }, { price: 8 }], affectedRows: 2, executionTimeMs: 4, error: null };

    it('상한에서 잘린 결과는 화면과 요약에 「상위 N행」을 보인다', async () => {
      const { run } = await openSql({ ...BODY, truncated: true });
      await run();
      expect(await screen.findByText('2행 반환 (상위 2행)')).toBeInTheDocument();
      const summary = screen.getByText('쿼리 실행 완료 — 2행 (상위 2행), 4ms').closest('[role="status"]');
      expect(summary).toHaveClass('sr-only');
    });

    it('잘리지 않은 결과에는 「상위」 문구가 없다', async () => {
      const { run } = await openSql({ ...BODY, truncated: false });
      await run();
      expect(await screen.findByText('2행 반환')).toBeInTheDocument();
      expect(screen.getByText('쿼리 실행 완료 — 2행, 4ms')).toBeInTheDocument();
      expect(screen.queryByText(/상위/)).not.toBeInTheDocument();
    });
  });

  // WD-1087: 서버는 한 번에 1000행까지만 지우는데 확인 창은 그대로 열려 400 이 났고, 토스트도 서버 이유 없이 「삭제에 실패했습니다.」였다.
  describe('행 삭제 상한·서버 이유 (WD-1087)', () => {
    /** 행 n개를 한 응답으로 주는 화면 + 삭제 POST 붙잡기 */
    function openWithRows(count: number, respond?: () => Response) {
      const rows = Array.from({ length: count }, (_, i) => ({ _id: 1000 + i, id: i + 1, name: `row${i + 1}`, amount: i }));
      const del = captureRequests('post', '/datasets/1/data/delete', respond ?? (() => HttpResponse.json({ deletedCount: count })));
      const view = renderDataTabScreen(dataset, rows, { handlers: [del.handler] });
      return { ...view, del };
    }
    const confirmDelete = async (user: ReturnType<typeof renderDataTabScreen>['user']) => {
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    };

    it('1000개를 넘게 고르면 확인 창이 상한을 알리고 삭제를 막는다', async () => {
      const { user, del } = openWithRows(1001);
      await screen.findByText('row1', { exact: true });
      await user.click(screen.getByRole('checkbox', { name: '전체 선택' }));
      await user.click(barButton('삭제'));

      const dialog = await screen.findByRole('alertdialog');
      expect(
        within(dialog).getByText('한 번에 1000개 행까지 삭제할 수 있습니다. 지금 1001개를 선택했습니다 — 선택을 1000개 이하로 줄여 주세요.'),
      ).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();
      // 꺼진 버튼이라 누를 수 없다 — 창을 여는 동안 삭제 요청이 나가지 않았는지 늦은 요청까지 본다
      await expectNoRequest(del.calls);
    });

    it('정확히 1000개면 지금처럼 삭제된다', async () => {
      const { user, del } = openWithRows(1000);
      await screen.findByText('row1', { exact: true });
      await user.click(screen.getByRole('checkbox', { name: '전체 선택' }));
      await user.click(barButton('삭제'));
      await confirmDelete(user);

      expect(await screen.findByText('1000개 행이 삭제되었습니다.')).toBeInTheDocument();
      expect(del.calls).toHaveLength(1);
      expect((del.calls[0].body as { rowIds: number[] }).rowIds).toHaveLength(1000);
    });

    it('삭제 응답이 늦어도 그사이 새로 고른 행과 다시 연 확인 창이 남는다 (WD-1893)', async () => {
      const gate = createGate();
      const del = captureRequests('post', '/datasets/1/data/delete', async () => {
        await gate.promise;
        return HttpResponse.json({ deletedCount: 1 });
      });
      const { user } = renderDataTabScreen(dataset, ROWS, { handlers: [del.handler] });
      await screen.findByText('Alice');
      await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
      await user.click(barButton('삭제'));
      await confirmDelete(user);
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

      await user.click(screen.getByRole('checkbox', { name: '행 2 선택' }));
      await user.click(barButton('삭제'));
      await screen.findByRole('alertdialog');
      gate.release();

      expect(await screen.findByText('1개 행이 삭제되었습니다.')).toBeInTheDocument();
      // 지운 1번만 선택에서 빠지고 2번과 확인 창은 남는다
      expect(await screen.findByText(/선택한 1개 행을 삭제하시겠습니까/)).toBeInTheDocument();
      await confirmDelete(user);
      await waitFor(() => expect(del.calls).toHaveLength(2));
      expect(del.calls.map((c) => (c.body as { rowIds: number[] }).rowIds)).toEqual([[1], [2]]);
    });

    it('삭제가 도는 동안 같은 선택으로 다시 연 확인 창은 지운 뒤 닫히고, 다른 행을 골라도 저절로 뜨지 않는다 (WD-1893)', async () => {
      const gate = createGate();
      const del = captureRequests('post', '/datasets/1/data/delete', async () => {
        await gate.promise;
        return HttpResponse.json({ deletedCount: 1 });
      });
      const { user } = renderDataTabScreen(dataset, ROWS, { handlers: [del.handler] });
      await screen.findByText('Alice');
      await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
      await user.click(barButton('삭제'));
      await confirmDelete(user);
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      await user.click(barButton('삭제'));
      await screen.findByRole('alertdialog');
      gate.release();

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      await user.click(screen.getByRole('checkbox', { name: '행 2 선택' }));
      expect(await screen.findByText('1개 행 선택됨')).toBeInTheDocument();
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('삭제가 400 이면 서버 이유를 토스트로 보인다', async () => {
      const { user } = openWithRows(2, () =>
        HttpResponse.json(
          {
            status: 400,
            error: 'Bad Request',
            message: '입력값이 올바르지 않습니다.',
            errors: { rowIds: '삭제할 행을 1개 이상 1000개 이하로 선택하세요.' },
            code: 'VALIDATION_FAILED',
          },
          { status: 400 },
        ),
      );
      await screen.findByText('row1', { exact: true });
      await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
      await user.click(screen.getByRole('checkbox', { name: '행 2 선택' }));
      await user.click(barButton('삭제'));
      await confirmDelete(user);

      expect(await screen.findByText('삭제할 행을 1개 이상 1000개 이하로 선택하세요.')).toBeInTheDocument();
    });

    it('삭제가 본문 없는 500 이면 기본 문구를 보인다', async () => {
      const { user } = openWithRows(2, () => new HttpResponse('', { status: 500 }));
      await screen.findByText('row1', { exact: true });
      await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
      await user.click(barButton('삭제'));
      await confirmDelete(user);

      expect(await screen.findByText('삭제에 실패했습니다.')).toBeInTheDocument();
    });

    // 기본값(online)이면 삭제가 안내 없이 멈췄다가, 그만둔 뒤에도 연결되면 뒤늦게 나간다 (WD-1901)
    it('인터넷 연결이 없으면 삭제는 바로 실패하고 행·선택이 남으며, 연결돼도 뒤늦게 나가지 않는다', async () => {
      const { user, del, queryClient } = openWithRows(2, () => HttpResponse.error());
      await screen.findByText('row1', { exact: true });
      await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
      await user.click(barButton('삭제'));
      try {
        act(() => onlineManager.setOnline(false));
        await confirmDelete(user);

        expect(await screen.findByText('삭제에 실패했습니다.')).toBeInTheDocument();
        expect(screen.getByText('row1', { exact: true })).toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: '행 1 선택' })).toBeChecked();
        expect(queryClient.isMutating()).toBe(0);
      } finally {
        act(() => onlineManager.setOnline(true));
      }
      expect(del.calls).toHaveLength(1);
      await expectNoRequest(() => del.calls.slice(1));
    });
  });
});

describe('데이터 탭 — 행 조회 실패 (WD-1908)', () => {
  // 가상화 표가 happy-dom 에서 행을 그리게 크기를 돌린다
  let restoreSize: () => void;
  beforeEach(() => {
    restoreSize = stubVirtualizerSize();
  });
  afterEach(() => {
    restoreSize();
    onlineManager.setOnline(true);
  });

  const dataset = createDatasetDetail({ id: 1, rowCount: 0, columns: COLUMNS });
  const ROWS = [
    { id: 1, name: '데이터1' },
    { id: 2, name: '데이터2' },
  ];

  /** 행 조회 성공 응답 */
  const page = (rows: Record<string, unknown>[]) =>
    HttpResponse.json({ columns: COLUMNS, rows, page: 0, size: 50, totalElements: rows.length, totalPages: rows.length > 0 ? 1 : 0 });
  /** 행 조회 실패 응답 */
  const failure = (status: number, message = '서버 오류가 발생했습니다.') => HttpResponse.json({ status, message }, { status });

  /** 행 조회를 respond 로 바꿔 끼운 데이터 탭 */
  function renderWithData(respond: (url: URL) => Response | Promise<Response>) {
    const data = captureRequests('get', '/datasets/1/data', ({ url }) => respond(url));
    return { ...renderDataTabScreen(dataset, [], { handlers: [data.handler] }), data };
  }

  const banner = () => screen.queryByTestId('dataset-rows-error');
  const heading = () => screen.getByRole('heading', { level: 2 });
  const spinner = () => document.querySelector('.animate-spin');
  /** 받아 둔 값을 다시 읽게 하고, 조회 결과가 화면에 반영될 때까지 기다린다 */
  async function refetchRows(queryClient: ScreenResult['queryClient']) {
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['datasets', 1, 'data'] });
      // React Query 는 결과 알림을 타이머로 모아 보내므로 한 틱 넘긴다
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }

  it('500 이면 빈 상태·0행 대신 실패 안내와 「다시 시도」를 보인다', async () => {
    renderWithData(() => failure(500));

    const alert = await screen.findByTestId('dataset-rows-error');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText(/0행/)).not.toBeInTheDocument();
    expect(spinner()).toBeNull();
    expect(heading().textContent).toBe('데이터');
  });

  it('「다시 시도」가 성공하면 행을 보이고 초점이 제목으로 간다', async () => {
    const gate = createGate();
    let calls = 0;
    const { user } = renderWithData(async () => {
      calls += 1;
      if (calls === 1) return failure(500);
      await gate.promise;
      return page(ROWS);
    });
    const alert = await screen.findByTestId('dataset-rows-error');

    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    expect(await within(alert).findByRole('button', { name: '다시 시도 중…' })).toBeInTheDocument();

    gate.release();
    expect(await screen.findByRole('heading', { name: '데이터 (2행)' })).toBeInTheDocument();
    expect(await screen.findByText('데이터1')).toBeInTheDocument();
    expect(banner()).not.toBeInTheDocument();
    expect(heading()).toHaveFocus();
  });

  it('403 이면 서버 까닭만 보이고 「다시 시도」가 없다', async () => {
    renderWithData(() => failure(403, '이 데이터셋을 볼 권한이 없습니다.'));

    const alert = await screen.findByTestId('dataset-rows-error');
    expect(alert).toHaveTextContent('이 데이터셋을 볼 권한이 없습니다.');
    expect(within(alert).queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('받아 둔 행이 있으면 다시 읽기가 실패해도 행과 행 수가 그대로다', async () => {
    let fail = false;
    const { queryClient, data } = renderWithData(() => (fail ? failure(500) : page(ROWS)));
    await screen.findByText('데이터1');

    fail = true;
    await refetchRows(queryClient);

    expect(data.calls.length).toBeGreaterThan(1);
    expect(screen.getByText('데이터1')).toBeInTheDocument();
    expect(heading().textContent).toBe('데이터 (2행)');
    expect(banner()).not.toBeInTheDocument();
  });

  it('받아 둔 0행을 다시 읽다 실패하면 빈 상태 대신 실패를 알린다', async () => {
    let fail = false;
    const { queryClient } = renderWithData(() => (fail ? failure(500) : page([])));
    await screen.findByText(TITLE);

    fail = true;
    await refetchRows(queryClient);

    expect(banner()).toBeInTheDocument();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
    expect(heading().textContent).toBe('데이터');
  });

  it('받아 둔 0행을 오프라인이라 다시 읽지 못하면 빈 상태 대신 연결 대기를 알린다', async () => {
    const { queryClient } = renderWithData(() => page([]));
    await screen.findByText(TITLE);

    act(() => onlineManager.setOnline(false));
    await refetchRows(queryClient);

    const alert = screen.getByTestId('dataset-rows-error');
    expect(alert).toHaveTextContent(offlineMessage('데이터를'));
    // 연결되면 저절로 다시 읽으므로 누를 것이 없다
    expect(within(alert).queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText(/0행/)).not.toBeInTheDocument();
    expect(heading().textContent).toBe('데이터');
  });

  it('검색이 실패한 뒤 다른 검색어를 읽는 동안에는 앞 검색의 실패 안내가 남지 않는다', async () => {
    const gate = createGate();
    const { user, data } = renderWithData(async (url) => {
      const search = url.searchParams.get('search');
      if (search === 'aaa') return failure(500);
      if (search === 'bbb') {
        await gate.promise;
        return page([]);
      }
      return page(ROWS);
    });
    await screen.findByText('데이터1');
    const input = screen.getByPlaceholderText('데이터 검색...');
    await user.type(input, 'aaa');
    await screen.findByTestId('dataset-rows-error');

    await user.clear(input);
    await user.type(input, 'bbb');
    await waitFor(() => expect(data.calls.some((c) => c.url.searchParams.get('search') === 'bbb')).toBe(true));

    await waitFor(() => expect(banner()).not.toBeInTheDocument());
    expect(spinner()).not.toBeNull();
    expect(heading().textContent).toBe('데이터');

    gate.release();
    expect(await screen.findByRole('status')).toHaveTextContent("'bbb'에 대한 결과가 없습니다.");
    expect(banner()).not.toBeInTheDocument();
  });

  it('오프라인으로 멈춘 0행이 연결된 뒤에도, 새 조회가 끝날 때까지 빈 상태를 보이지 않는다 (리뷰 후속)', async () => {
    const gate = createGate();
    let hold = false;
    const { queryClient, data } = renderWithData(async () => {
      if (hold) await gate.promise;
      return page([]);
    });
    await screen.findByText(TITLE);
    act(() => onlineManager.setOnline(false));
    void queryClient.invalidateQueries({ queryKey: ['datasets', 1, 'data'] });
    await screen.findByTestId('dataset-rows-error');

    hold = true;
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(data.calls).toHaveLength(2));
    await waitFor(() => expect(banner()).not.toBeInTheDocument());

    expect(spinner()).not.toBeNull();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
    expect(heading().textContent).toBe('데이터');

    // 끝나면 확인한 0행이므로 빈 상태로 돌아온다
    gate.release();
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    expect(heading().textContent).toBe('데이터 (0행)');
  });

  it('이미 풀린 실패는 오프라인에서 돌아와 다시 읽는 동안 되살아나지 않는다 (리뷰 후속)', async () => {
    const gate = createGate();
    let calls = 0;
    const { user, queryClient } = renderWithData(async () => {
      calls += 1;
      if (calls === 1) return failure(500);
      if (calls === 3) await gate.promise;
      return page([]);
    });
    await user.click(within(await screen.findByTestId('dataset-rows-error')).getByRole('button', { name: '다시 시도' }));
    await screen.findByText(TITLE);

    act(() => onlineManager.setOnline(false));
    void queryClient.invalidateQueries({ queryKey: ['datasets', 1, 'data'] });
    await screen.findByTestId('dataset-rows-error');
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(calls).toBe(3));

    await waitFor(() => expect(banner()).not.toBeInTheDocument());
    expect(spinner()).not.toBeNull();

    gate.release();
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
  });

  it('정렬한 조회가 실패하면 배너에서 정렬을 풀 수 있고 초점이 제목으로 간다 (리뷰 후속)', async () => {
    const { user, data } = renderWithData((url) => (url.searchParams.get('sortBy') ? failure(500) : page(ROWS)));
    await screen.findByText('데이터1');

    await user.click(screen.getAllByRole('button', { name: /이름/ })[0]);
    const alert = await screen.findByTestId('dataset-rows-error');
    expect(data.calls.at(-1)?.url.searchParams.get('sortBy')).toBe('name');

    await user.click(within(alert).getByRole('button', { name: '정렬 해제' }));

    expect(await screen.findByText('데이터1')).toBeInTheDocument();
    expect(banner()).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /이름/ })).toHaveAttribute('aria-sort', 'none');
    expect(heading()).toHaveFocus();
  });

  it('정렬하지 않은 조회가 실패하면 「정렬 해제」가 없다 (리뷰 후속)', async () => {
    renderWithData(() => failure(500));

    const alert = await screen.findByTestId('dataset-rows-error');
    expect(within(alert).queryByRole('button', { name: '정렬 해제' })).not.toBeInTheDocument();
  });

  describe('다음 쪽 조회 (리뷰 후속)', () => {
    /** 표 끝이 늘 보이는 IntersectionObserver — 관찰을 시작할 때마다 교차를 알린다(실제 스크롤은 보지 않는다) */
    class AlwaysVisibleObserver {
      private timer: ReturnType<typeof setTimeout> | undefined;
      private readonly callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        this.timer = setTimeout(() => {
          act(() => this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
        }, 0);
      }
      unobserve() {}
      disconnect() {
        clearTimeout(this.timer);
      }
    }
    beforeEach(() => {
      vi.stubGlobal('IntersectionObserver', AlwaysVisibleObserver);
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const FAILURE_TEXT = '다음 목록을 불러오지 못했습니다. 다시 시도하세요.';
    /** 두 쪽짜리 목록의 한 쪽 */
    const pageOf = (index: number) =>
      HttpResponse.json({ columns: COLUMNS, rows: [ROWS[index]], page: index, size: 50, totalElements: index === 0 ? 2 : -1, totalPages: 2 });
    const nextCalls = (calls: { url: URL }[]) => calls.filter((c) => c.url.searchParams.get('page') === '1');

    it('실패하면 요청을 되풀이하지 않고, 「다시 시도」로 이어 받는다', async () => {
      const gate = createGate();
      let fail = true;
      const { user, data } = renderWithData(async (url) => {
        if (url.searchParams.get('page') !== '1') return pageOf(0);
        if (fail) return failure(500);
        await gate.promise;
        return pageOf(1);
      });

      expect(await screen.findByText(FAILURE_TEXT)).toBeInTheDocument();
      // 표 끝이 계속 보여도 저절로 다시 부르지 않는다
      await expectNoRequest(() => nextCalls(data.calls).slice(1));
      expect(nextCalls(data.calls)).toHaveLength(1);
      // 받아 둔 행과 행 수는 그대로다
      expect(screen.getByText('데이터1')).toBeInTheDocument();
      expect(banner()).not.toBeInTheDocument();

      fail = false;
      const retry = screen.getByRole('button', { name: '다시 시도' });
      await user.click(retry);
      await waitFor(() => expect(retry).toHaveAttribute('aria-disabled', 'true'));
      expect(retry).toHaveFocus();

      gate.release();
      expect(await screen.findByText('데이터2')).toBeInTheDocument();
      expect(screen.queryByText(FAILURE_TEXT)).not.toBeInTheDocument();
      expect(heading()).toHaveFocus();
      expect(nextCalls(data.calls)).toHaveLength(2);
    });

    it('실패한 뒤 전체를 다시 읽는 동안에도 「다시 시도」와 초점이 그대로다', async () => {
      const gate = createGate();
      let hold = false;
      const { queryClient, data } = renderWithData(async (url) => {
        if (url.searchParams.get('page') === '1') return failure(500);
        if (hold) await gate.promise;
        return pageOf(0);
      });
      await screen.findByText(FAILURE_TEXT);
      const retry = screen.getByRole('button', { name: '다시 시도' });
      act(() => retry.focus());

      hold = true;
      const before = data.calls.length;
      void queryClient.invalidateQueries({ queryKey: ['datasets', 1, 'data'] });
      await waitFor(() => expect(data.calls.length).toBeGreaterThan(before));
      await waitFor(() => expect(retry).toHaveAttribute('aria-disabled', 'true'));

      expect(retry).toBeInTheDocument();
      expect(retry).toHaveFocus();
      gate.release();
    });

    // 다시 해도 같은 실패라 「다시 시도」를 주지 않는다 — 문구 규칙은 공용 LoadMoreFailure 시험이 본다 (WD-1878)
    it.each([
      { status: 403, message: '데이터 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.' },
      { status: 404, message: '데이터셋을 찾을 수 없습니다.' },
    ])('$status 이면 「다시 시도」 없이 까닭만 보이고, 저절로 다시 부르지 않는다', async ({ status, message }) => {
      const { data } = renderWithData((url) =>
        url.searchParams.get('page') === '1' ? failure(status, '데이터셋을 찾을 수 없습니다.') : pageOf(0),
      );

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
      expect(screen.queryByText(FAILURE_TEXT)).not.toBeInTheDocument();
      expect(screen.getByText('데이터1')).toBeInTheDocument();
      await expectNoRequest(() => nextCalls(data.calls).slice(1));
      // 저절로 받다 난 실패라 초점은 옮기지 않는다
      expect(document.body).toHaveFocus();
    });

    it('「다시 시도」도 500 이면 다시 낭독하고, 403 이면 초점이 안내 상자로, 안내가 사라지면 제목으로 간다', async () => {
      let status = 500;
      let hasMore = true;
      const { user, queryClient } = renderWithData((url) => {
        if (url.searchParams.get('page') === '1') return failure(status);
        return hasMore ? pageOf(0) : page([ROWS[0]]);
      });
      await waitFor(() => expect(screen.getByText(FAILURE_TEXT)).not.toHaveAttribute('aria-hidden'));
      const first = screen.getByText(FAILURE_TEXT);
      const retry = screen.getByRole('button', { name: '다시 시도' });
      act(() => retry.focus());

      await user.keyboard('{Enter}');
      await waitFor(() => expect(screen.getByText(FAILURE_TEXT)).not.toBe(first));
      expect(retry).toHaveFocus();
      await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled'));

      status = 403;
      await user.keyboard('{Enter}');
      await screen.findByText('데이터 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.');
      expect(retry).not.toBeInTheDocument();
      expect(document.querySelector('[data-load-failure]')).toHaveFocus();

      hasMore = false;
      await refetchRows(queryClient);
      await waitFor(() => expect(document.querySelector('[data-load-failure]')).toBeNull());
      expect(heading()).toHaveFocus();
    });

    it('실패한 뒤 전체를 다시 읽어도 안내와 초점이 남고, 다음 쪽을 저절로 다시 부르지 않는다', async () => {
      const { queryClient, data } = renderWithData((url) =>
        url.searchParams.get('page') === '1' ? failure(500) : pageOf(0),
      );
      await screen.findByText(FAILURE_TEXT);
      const retry = screen.getByRole('button', { name: '다시 시도' });
      act(() => retry.focus());

      await refetchRows(queryClient);
      await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled'));

      expect(retry).toHaveFocus();
      await expectNoRequest(() => nextCalls(data.calls).slice(1));
    });

    it('전체 다시 읽기가 실패한 뒤 다음 쪽을 부르는 동안에는 실패 안내 대신 불러오는 중을 보인다', async () => {
      const gate = createGate();
      let firstPageCalls = 0;
      const { queryClient, data } = renderWithData(async (url) => {
        if (url.searchParams.get('page') === '1') {
          await gate.promise;
          return pageOf(1);
        }
        firstPageCalls += 1;
        return firstPageCalls === 1 ? pageOf(0) : failure(500);
      });
      await waitFor(() => expect(nextCalls(data.calls)).toHaveLength(1));
      // 도는 다음 쪽 조회를 취소하고 전체를 다시 읽다 실패한다 — 그 뒤 표 끝이 보여 다음 쪽을 다시 부른다
      void queryClient.invalidateQueries({ queryKey: ['datasets', 1, 'data'] });
      await waitFor(() => expect(nextCalls(data.calls)).toHaveLength(2));

      expect(screen.queryByText(FAILURE_TEXT)).not.toBeInTheDocument();
      expect(spinner()).not.toBeNull();

      gate.release();
      expect(await screen.findByText('데이터2')).toBeInTheDocument();
    });

    it('오프라인으로 멈추면 표 끝에 연결 대기를 알리고, 연결되면 이어 받는다', async () => {
      const gate = createGate();
      const { data } = renderWithData(async (url) => {
        if (url.searchParams.get('page') === '1') return pageOf(1);
        await gate.promise;
        return pageOf(0);
      });
      await waitFor(() => expect(data.calls).toHaveLength(1));
      // 첫 쪽 요청이 나간 뒤 끊겨, 표 끝이 보여 부른 다음 쪽만 멈춘다
      act(() => onlineManager.setOnline(false));
      gate.release();

      expect(await screen.findByText(offlineListMessage('데이터'))).toBeInTheDocument();
      expect(screen.getByText('데이터1')).toBeInTheDocument();
      expect(nextCalls(data.calls)).toHaveLength(0);

      act(() => onlineManager.setOnline(true));
      expect(await screen.findByText('데이터2')).toBeInTheDocument();
      expect(screen.queryByText(offlineListMessage('데이터'))).not.toBeInTheDocument();
    });
  });
});
