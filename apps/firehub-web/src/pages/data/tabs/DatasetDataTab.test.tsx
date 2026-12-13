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
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen, type ScreenResult } from '@/test/renderScreen';

import { createColumn, createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { createGate, permissionsHandler } from '../../admin/adminShared.test-helpers';
import { DatasetDataTab } from './DatasetDataTab';

const API = '/api/v1';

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
