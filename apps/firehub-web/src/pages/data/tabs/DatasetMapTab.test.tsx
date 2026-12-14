/**
 * 데이터셋 지도 탭(DatasetMapTab) 화면 시험 (WD-1436 기타 탭) — dataset-map-tab.spec.ts 의 데이터 쪽을 옮겼다.
 *  - 옮김: OpenFreeMap 크레딧 링크, 표시 건수(「N건 표시」), 범위 밖 좌표 행 제외 안내(WD-340), GeometryCollection 행 포함(WD-341).
 *  - 지움(다른 시험과 중복): 지도 탭 표시/숨김 2건(DatasetDetailPage.test 의 「GEOMETRY 컬럼이 있는 데이터셋은 지도 탭을…」), 필드 탭 2건(DatasetColumnsTab.test).
 *  - 남김(E2E): 지도 컨테이너 대표 흐름(@wiring), 진짜 MapLibre 가 범위 밖 좌표·GeometryCollection 에서 오류 없이 경계를 잡는지(@platform — WebGL 캔버스),
 *    모바일 폭 팝업(@layout). 밝은/어두운 스타일 URL 은 MapView.test.tsx 로 옮겼다.
 * 왜 지도를 가짜로 바꾸나: happy-dom 에는 WebGL 이 없어 MapLibre 가 뜨지 않는다. 지도·도형 레이어·팝업을 빈 상자로 바꾸고
 * 이 시험은 지도에 넘길 데이터(건수·제외 건수)와 화면 문구만 본다 — 실제 그리기·경계 맞춤은 E2E 가 본다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import { createColumn, createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { API,dataBaseHandlers } from '../dataTest.test-helpers';
import { DatasetMapTab } from './DatasetMapTab';

vi.mock('@/components/map/MapView', () => ({ MapView: () => <div data-testid="map-view" /> }));
vi.mock('@/components/map/GeoJsonLayer', () => ({ GeoJsonLayer: () => null }));
vi.mock('@/components/map/FeaturePopup', () => ({ FeaturePopup: () => null }));


/** GEOMETRY 컬럼을 포함한 데이터셋 */
const dataset = createDatasetDetail({
  id: 2,
  rowCount: 1,
  columns: [
    createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true, columnOrder: 0 }),
    createColumn({ id: 2, columnName: 'geom', displayName: '공간', dataType: 'GEOMETRY', isPrimaryKey: false, columnOrder: 1 }),
  ],
});

const POINT_A = '{"type":"Point","coordinates":[126.97,37.56]}';
const POINT_B = '{"type":"Point","coordinates":[129.07,35.18]}';
const OUT_OF_RANGE = '{"type":"Point","coordinates":[999,999]}';
const COLLECTION =
  '{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[-43.2,-22.9]},{"type":"LineString","coordinates":[[-46.6,-23.5],[-43.2,-22.9]]}]}';

/** 지도 탭을 올린다 — rows 가 데이터 조회 응답이다 */
function renderMap(rows: Record<string, unknown>[]) {
  return renderScreen(<DatasetMapTab dataset={dataset} datasetId={2} />, {
    handlers: [
      http.get(API + '/datasets/2/data', () =>
        HttpResponse.json({ columns: dataset.columns, rows, page: 0, size: 2000, totalElements: rows.length, totalPages: 1 }),
      ),
      ...dataBaseHandlers(),
    ],
  });
}

describe('데이터셋 지도 탭 — 크레딧·표시 건수', () => {
  it('OpenFreeMap 크레딧 링크와 표시 건수(N건 표시)를 보인다', async () => {
    renderMap([{ _id: 1, id: 1, geom: POINT_A }]);
    expect(screen.getByTestId('map-view')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'OpenFreeMap' });
    expect(link).toHaveAttribute('href', 'https://openfreemap.org');
    // 데이터가 오면 건수가 0 에서 1 로 바뀐다 — 조회 전의 0건과 구분되게 기다린다
    await waitFor(() => expect(screen.getByText(/건 표시/)).toHaveTextContent('데이터: 1건 표시'));
  });

  it('범위 밖 좌표 행은 건수에서 빠지고 제외 건수를 안내한다 (WD-340)', async () => {
    renderMap([
      { _id: 1, id: 1, geom: POINT_A },
      { _id: 2, id: 2, geom: OUT_OF_RANGE },
      { _id: 3, id: 3, geom: POINT_B },
    ]);
    // 범위 밖 행 1건은 빠지고 2건만 그린다는 것을 표시 건수로 안내한다
    await waitFor(() => expect(screen.getByText(/데이터: 2건 표시/)).toHaveTextContent('위치를 그릴 수 없는 1건 제외'));
    expect(screen.queryByText('페이지를 불러오는 중 문제가 발생했습니다')).not.toBeInTheDocument();
  });

  it('GeometryCollection 행도 표시 건수에 포함되고 제외 안내가 없다 (WD-341)', async () => {
    renderMap([
      { _id: 1, id: 1, geom: POINT_A },
      { _id: 2, id: 2, geom: POINT_B },
      { _id: 3, id: 3, geom: COLLECTION },
    ]);
    await waitFor(() => expect(screen.getByText(/데이터: 3건 표시/)).toBeInTheDocument());
    expect(screen.getByText(/데이터: 3건 표시/)).not.toHaveTextContent('제외');
    expect(screen.queryByText('페이지를 불러오는 중 문제가 발생했습니다')).not.toBeInTheDocument();
  });
});
