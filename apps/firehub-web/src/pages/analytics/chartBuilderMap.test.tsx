/**
 * 차트 빌더 — 지도(MAP) 차트 vitest (WD-1437) — E2E chart-builder-map·chart-builder-map-heatmap 을 happy-dom + MSW 로 옮긴 것.
 * 지도 추천·공간 컬럼 검증·저장 payload·히트맵 표시 모드(필드 스왑·탭 접근성·가중치 컬럼 목록·5만 행 경고·가중치 무시 안내)를 지킨다.
 * maplibre-gl 은 WebGL 이 필요해 가짜로 막는다 — 지도 그림 자체는 이 시험의 대상이 아니다.
 * 옮기지 않은 것(E2E 에 @platform 으로 남음): 저장된 히트맵을 열면 서울 밖(부산) 데이터로 지도가 이동하는지 — 실제 WebGL 지도의 moveend 중심 좌표.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import type { RequestHandler } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { pressTabThenReturnFocus } from '@/test/tabPress';

import { createChart, createQueryResult } from '../../../e2e/factories/analytics.factory';
import {
  captureRequests,
  chartDetail,
  chooseOption,
  expectNoRequest,
  fill,
  pickAndRun as pickAndRunShared,
  renderChartBuilder,
  typeButton,
  type UserEvent,
} from './analyticsTest.test-helpers';
import ChartBuilderPage from './ChartBuilderPage';

// WebGL 이 없으므로 지도 객체를 가짜로 대신한다 — 이벤트 등록·컨트롤·해제만 받아 준다(load 는 일으키지 않아 레이어 코드는 돌지 않는다)
vi.mock('maplibre-gl', () => {
  class FakeMap {
    on() {}
    off() {}
    addControl() {}
    remove() {}
    resize() {}
    getCenter() {
      return { lng: 127, lat: 37.5 };
    }
    isStyleLoaded() {
      return false;
    }
  }
  class FakeControl {}
  return { default: { Map: FakeMap, NavigationControl: FakeControl, Popup: FakeControl }, Map: FakeMap, NavigationControl: FakeControl };
});

/** 차트 빌더를 새 차트 주소로 그린다 — 공용 renderChartBuilder 에 이 화면을 끼운 것(결과·차트는 기본 응답 설정으로) */
function renderBuilder(path: string, handlers: RequestHandler[], result?: ReturnType<typeof createQueryResult>, chart?: ReturnType<typeof createChart>) {
  return renderChartBuilder(ChartBuilderPage, path, handlers, { result, chart });
}

/** 쿼리를 고르고 실행한다 */
const pickAndRun = (user: UserEvent) => pickAndRunShared(user, /컬럼.*행 로드됨/);

/** 새 차트 저장 — 툴바 「저장」 → 이름 입력 → 「만들기」 */
async function saveAs(user: UserEvent, name: string) {
  await user.click(screen.getByRole('button', { name: '저장' }));
  const dialog = await screen.findByRole('dialog', { name: '새 차트' });
  await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), name);
  await user.click(within(dialog).getByRole('button', { name: '만들기' }));
}

/** GeoJSON 포함 쿼리 결과 — geom 컬럼이 Point(isGeoJsonColumn 은 type·coordinates 속성만 본다) */
const geoResult = createQueryResult({
  columns: ['id', 'name', 'geom'],
  rows: [
    { id: 1, name: 'A 화재', geom: { type: 'Point', coordinates: [127.0, 37.5] } },
    { id: 2, name: 'B 화재', geom: { type: 'Point', coordinates: [128.0, 37.6] } },
  ],
  totalRows: 2,
});

describe('차트 빌더 — MAP 차트 타입', () => {
  it('쿼리 결과가 GeoJSON 이면 MAP 차트가 자동 추천된다', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], geoResult);
    await pickAndRun(user);
    await screen.findByText('3개 컬럼, 2개 행 로드됨');
    // 자동 추천으로 '지도' 버튼이 default variant(선택 상태)가 된다
    expect(typeButton('지도')).toHaveAttribute('data-variant', 'default');
  });

  // WD-1955: 지도 판정은 축 후보가 아닌 전체 컬럼으로 한다 — 공간 컬럼만 있는 데이터셋의 추천이 바뀌지 않아야 한다
  it('공간 컬럼만 있는 데이터셋(시스템 컬럼 포함)은 그대로 지도가 추천된다', async () => {
    const rows = [127.0, 128.0].map((lng, i) => ({
      id: i + 1,
      import_id: null,
      geom: { type: 'Point', coordinates: [lng, 37.5] },
      created_at: '2026-12-25T10:00:00',
    }));
    const { user } = renderBuilder(
      '/analytics/charts/new',
      [],
      createQueryResult({ columns: ['id', 'import_id', 'geom', 'created_at'], rows, totalRows: rows.length }),
    );
    await pickAndRun(user);
    expect(typeButton('지도')).toHaveAttribute('data-variant', 'default');
  });

  it('지도에서 막대로 바꾸면 공간 컬럼이 아닌 컬럼이 X축이 된다 (WD-1955)', async () => {
    const rows = ['서울', '부산'].map((region, i) => ({ geom: { type: 'Point', coordinates: [127 + i, 37.5] }, region, amount: i + 1 }));
    const { user } = renderBuilder(
      '/analytics/charts/new',
      [],
      createQueryResult({ columns: ['geom', 'region', 'amount'], rows, totalRows: rows.length }),
    );
    await pickAndRun(user);
    await user.click(typeButton('막대 차트'));
    expect(screen.getByRole('combobox', { name: 'X축' })).toHaveTextContent('region');
  });

  it('비공간 컬럼을 공간 컬럼으로 선택하면 저장이 차단된다 (#122)', async () => {
    const create = captureRequests('POST', '/analytics/charts');
    const nonGeo = createQueryResult({
      columns: ['year_month', 'revenue'],
      rows: [
        { year_month: '2025-01', revenue: 1000000 },
        { year_month: '2025-02', revenue: 1200000 },
      ],
      totalRows: 2,
    });
    const { user } = renderBuilder('/analytics/charts/new', [create.handler], nonGeo);
    await pickAndRun(user);
    await screen.findByText('2개 컬럼, 2개 행 로드됨');
    await user.click(typeButton('지도'));

    // 비공간 컬럼이 공간 컬럼으로 자동 선택된 상태에서 저장 시도
    await saveAs(user, '비공간 지도');
    // 에러 토스트가 표시되고 POST /charts 는 호출되지 않아야 한다
    // 토스트 문구는 「… GEOMETRY 타입 컬럼을 선택하세요.」가 이어지므로 앞부분을 정규식으로 찾는다
    expect(await screen.findByText(/^선택한 컬럼에 공간 데이터\(GeoJSON\)가 없습니다\. GEOMETRY 타입 컬럼을 선택하세요\.$/)).toBeInTheDocument();
    await expectNoRequest(create.calls);
    expect(create.calls).toHaveLength(0);
  });

  it('MAP 차트 저장 시 spatialColumn 이 POST payload 에 포함된다', async () => {
    const created = createChart({ id: 99, name: '화재 지도', chartType: 'MAP', config: { xAxis: '', yAxis: [], spatialColumn: 'geom' } });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const { user } = renderBuilder('/analytics/charts/new', [create.handler, chartDetail(created)], geoResult);
    await pickAndRun(user);
    await screen.findByText('3개 컬럼, 2개 행 로드됨');
    // MAP 자동 추천 확인
    expect(typeButton('지도')).toHaveAttribute('data-variant', 'default');

    await saveAs(user, '화재 지도');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ name: '화재 지도', chartType: 'MAP', config: { spatialColumn: 'geom' } });
  });
});

describe('차트 빌더 — MAP 히트맵 sub-mode (#119)', () => {
  const baseGeo = createQueryResult({
    columns: ['id', 'name', 'cnt', 'geom'],
    rows: [
      { id: 1, name: 'A', cnt: 3, geom: { type: 'Point', coordinates: [127.0, 37.5] } },
      { id: 2, name: 'B', cnt: 7, geom: { type: 'Point', coordinates: [128.0, 37.6] } },
    ],
    totalRows: 2,
  });

  /** 쿼리를 실행해 지도 타입을 고른다 */
  async function openMap(result = baseGeo, handlers: RequestHandler[] = []) {
    const view = renderBuilder('/analytics/charts/new', handlers, result);
    await pickAndRun(view.user);
    await view.user.click(typeButton('지도'));
    return view;
  }
  /** 공간 컬럼을 geom 으로 두고 히트맵 탭으로 간다 */
  async function openHeatmap(result = baseGeo, handlers: RequestHandler[] = []) {
    const view = await openMap(result, handlers);
    await chooseOption(view.user, screen.getByRole('combobox', { name: '공간 컬럼' }), 'geom');
    await view.user.click(screen.getByRole('tab', { name: '히트맵' }));
    return view;
  }
  const weightCombobox = () => screen.getByRole('combobox', { name: '가중치 컬럼' });

  it('표시 모드 토글이 노출되고 기본은 점', async () => {
    await openMap();
    expect(screen.getByRole('tab', { name: '점' })).toHaveAttribute('data-state', 'active');
    expect(screen.getByRole('tab', { name: '히트맵' })).toBeInTheDocument();
  });

  it('히트맵 선택 시 colorByColumn 이 가중치 컬럼 셀렉트로 교체된다', async () => {
    const { user } = await openMap();
    expect(screen.getByText('색상 기준 (선택사항)')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '히트맵' }));
    expect(screen.queryByText('색상 기준 (선택사항)')).not.toBeInTheDocument();
    expect(screen.getByText('가중치 컬럼 (선택사항)')).toBeInTheDocument();
  });

  it('토스트가 되돌린 초점이 누른 표시 모드를 되돌리지 않아 고른 색상 기준이 남는다 (WD-1902)', async () => {
    const { user } = await openHeatmap();
    const points = screen.getByRole('tab', { name: '점' });
    const heatmap = screen.getByRole('tab', { name: '히트맵' });
    pressTabThenReturnFocus(screen.getByRole('combobox', { name: '공간 컬럼' }), points, heatmap);
    expect(points).toHaveAttribute('aria-selected', 'true');
    expect(points).toHaveFocus();

    // 색상 기준을 고른 뒤 초점만 히트맵 탭으로 돌아와도 고른 값이 지워지지 않는다
    const colorBy = screen.getByRole('combobox', { name: '색상 기준 (선택사항)' });
    await chooseOption(user, colorBy, 'name');
    act(() => colorBy.focus());
    act(() => heatmap.focus());
    expect(points).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('combobox', { name: '색상 기준 (선택사항)' })).toHaveTextContent('name');
  });

  /** 선택된 탭의 aria-controls 가 존재하는 role=tabpanel 을 가리키고, 그 패널이 aria-labelledby 로 탭을 되가리키는지 확인하고 패널을 돌려준다 */
  function selectedTabPanel(tab: HTMLElement): HTMLElement {
    expect(tab).toHaveAttribute('aria-selected', 'true');
    const controls = tab.getAttribute('aria-controls');
    const tabId = tab.getAttribute('id');
    expect(controls, 'aria-controls 가 있어야 한다').toBeTruthy();
    expect(tabId, '탭 id 가 있어야 한다').toBeTruthy();
    // Radix id 는 useId 문자(«», :)를 포함할 수 있어 CSS #id 대신 속성 선택자로 찾는다
    const panels = document.querySelectorAll('[id="' + controls + '"]');
    expect(panels).toHaveLength(1);
    expect(panels[0]).toHaveAttribute('role', 'tabpanel');
    expect(panels[0]).toHaveAttribute('aria-labelledby', tabId!);
    return panels[0] as HTMLElement;
  }

  it('표시 모드 탭의 aria-controls 가 모드별 필드 패널을 가리킨다 (WD-514)', async () => {
    const { user } = await openMap();
    const pointsPanel = selectedTabPanel(screen.getByRole('tab', { name: '점' }));
    expect(within(pointsPanel).getByText('색상 기준 (선택사항)')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '히트맵' }));
    const heatmapPanel = selectedTabPanel(screen.getByRole('tab', { name: '히트맵' }));
    expect(within(heatmapPanel).getByText('가중치 컬럼 (선택사항)')).toBeInTheDocument();
  });

  it('저장 payload 에 mapDisplayMode 와 weightColumn 이 포함된다', async () => {
    const created = createChart({
      id: 99,
      name: '히트맵 차트',
      chartType: 'MAP',
      config: { xAxis: '', yAxis: [], spatialColumn: 'geom', mapDisplayMode: 'heatmap', weightColumn: 'cnt' },
    });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const { user } = await openMap(baseGeo, [create.handler, chartDetail(created)]);
    // 공간 컬럼 선택
    await chooseOption(user, screen.getByRole('combobox', { name: '공간 컬럼' }), 'geom');
    // 히트맵 모드 진입 + 가중치 cnt 선택
    await user.click(screen.getByRole('tab', { name: '히트맵' }));
    await chooseOption(user, weightCombobox(), 'cnt');

    await saveAs(user, '히트맵 차트');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    const config = (create.calls[0].body as { config: Record<string, unknown> }).config;
    expect(config).toMatchObject({ spatialColumn: 'geom', mapDisplayMode: 'heatmap', weightColumn: 'cnt' });
    expect(config.colorByColumn).toBeUndefined();
  });

  it('행 수가 5만을 초과하면 경고 배지가 노출된다', async () => {
    const bigRows = Array.from({ length: 50_001 }, (_, i) => ({
      id: i,
      name: 'p' + i,
      cnt: 1,
      geom: { type: 'Point', coordinates: [127 + (i % 100) * 0.01, 37 + (i % 100) * 0.01] },
    }));
    const big = createQueryResult({ columns: ['id', 'name', 'cnt', 'geom'], rows: bigRows, totalRows: bigRows.length });
    await openHeatmap(big);
    const warning = await screen.findByTestId('heatmap-row-warning');
    expect(warning.textContent).toContain('50,001');
  });

  it('가중치 컬럼 목록에는 숫자 컬럼만 보인다 (WD-354)', async () => {
    const { user } = await openHeatmap(
      createQueryResult({
        columns: ['id', 'name', 'cnt', 'ratio', 'geom'],
        rows: [
          // ratio 는 DECIMAL 처럼 문자열로 오고 한 행은 비어 있다 — 그래도 숫자 컬럼이다
          { id: 1, name: 'A', cnt: 3, ratio: '0.0001', geom: { type: 'Point', coordinates: [127.0, 37.5] } },
          { id: 2, name: 'B', cnt: 7, ratio: null, geom: { type: 'Point', coordinates: [128.0, 37.6] } },
        ],
        totalRows: 2,
      }),
    );
    await user.click(weightCombobox());
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['없음 — 균등 가중치', 'id', 'cnt', 'ratio']);
    await user.click(screen.getByRole('option', { name: 'ratio' }));
    expect(weightCombobox()).toHaveTextContent('ratio');
    expect(screen.getByText(/^숫자 컬럼만 고를 수 있습니다\./)).toBeInTheDocument();
    expect(screen.queryByTestId('heatmap-weight-ignored')).not.toBeInTheDocument();
  });

  it('값이 전부 공백인 컬럼은 가중치 컬럼 목록에 없다 (WD-841)', async () => {
    const { user } = await openHeatmap(
      createQueryResult({
        columns: ['id', 'blank', 'cnt', 'geom'],
        rows: [
          { id: 1, blank: ' ', cnt: 3, geom: { type: 'Point', coordinates: [127.0, 37.5] } },
          { id: 2, blank: ' ', cnt: 7, geom: { type: 'Point', coordinates: [128.0, 37.6] } },
        ],
        totalRows: 2,
      }),
    );
    await user.click(weightCombobox());
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['없음 — 균등 가중치', 'id', 'cnt']);
  });

  it('문자 컬럼을 가중치로 저장한 차트는 균등 가중치로 그린다고 안내한다 (WD-354)', async () => {
    const saved = createChart({
      id: 36,
      chartType: 'MAP',
      config: { xAxis: '', yAxis: [], spatialColumn: 'geom', mapDisplayMode: 'heatmap', weightColumn: 'label' },
    });
    const { user } = renderBuilder(
      '/analytics/charts/36',
      [],
      createQueryResult({
        columns: ['id', 'label', 'geom'],
        rows: [
          { id: 1, label: '가', geom: { type: 'Point', coordinates: [127.0, 37.5] } },
          { id: 2, label: '나', geom: { type: 'Point', coordinates: [127.01, 37.5] } },
        ],
        totalRows: 2,
      }),
      saved,
    );
    await user.click(await screen.findByRole('button', { name: '쿼리 실행' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '히트맵' })).toHaveAttribute('data-state', 'active'));

    expect((await screen.findByTestId('heatmap-weight-ignored')).textContent).toBe(
      '가중치 컬럼 「label」에 숫자 값이 없어 균등 가중치로 표시합니다',
    );
    const alert = screen.getAllByRole('alert').find((a) => a.textContent?.includes('숫자 컬럼이 아니라'));
    expect(alert?.textContent).toContain('「label」은(는) 숫자 컬럼이 아니라 가중치로 쓸 수 없어 균등 가중치로 그립니다. 숫자 컬럼을 고르세요.');
    // 저장된 선택은 선택 상자에 그대로 보인다(빈 상자로 보이지 않게)
    expect(weightCombobox()).toHaveTextContent('label');
  });
});
