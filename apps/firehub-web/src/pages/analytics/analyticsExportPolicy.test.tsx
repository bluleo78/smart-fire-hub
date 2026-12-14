/**
 * 분석 화면 내보내기 정책(S4) — 차트 빌더·대시보드 (WD-1437, E2E query-export-policy 의 뒷부분을 옮김)
 *
 * 조회자 기준 exportAllowed !== true 면 주 버튼(차트 빌더 「차트 다운로드」)은 비활성+툴팁, 보조(대시보드 PDF)는 숨긴다(스펙 §5-4).
 * 쿼리 편집기 쪽 내보내기 정책은 QueryEditorPage.result.test.tsx 에 있다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { API, captureRequests, chartBuilderHandlers, renderAnalytics } from './analyticsTest.test-helpers';
import ChartBuilderPage from './ChartBuilderPage';
import DashboardEditorPage from './DashboardEditorPage';

const BLOCKED = '보안 등급 정책상 이 데이터는 내보낼 수 없습니다.';

describe('차트 빌더 다운로드 정책', () => {
  /** 새 차트 빌더 → 저장 쿼리 선택 → 실행. 실행 응답의 exportAllowed 만 바꾼다. */
  async function runChartQuery(exportAllowed: boolean | undefined) {
    const result = createQueryResult({
      columns: ['category', 'amount'],
      rows: [
        { category: 'A', amount: 10 },
        { category: 'B', amount: 20 },
      ],
      totalRows: 2,
      exportAllowed,
      runId: null,
    });
    const view = renderAnalytics(
      <Routes>
        <Route path="/analytics/charts/new" element={<ChartBuilderPage />} />
      </Routes>,
      { path: '/analytics/charts/new', handlers: chartBuilderHandlers({ result }) },
    );
    await view.user.click(await screen.findByRole('combobox', { name: '저장된 쿼리' }));
    await view.user.click(await screen.findByRole('option', { name: '저장 쿼리 1' }));
    await view.user.click(screen.getByRole('button', { name: '쿼리 실행' }));
    expect(await screen.findByText('2개 컬럼, 2개 행 로드됨')).toBeVisible();
    return view;
  }

  it('exportAllowed=false 면 비활성 + 정책 툴팁', async () => {
    const { user } = await runChartQuery(false);
    expect(screen.getByRole('button', { name: '차트 다운로드' })).toBeDisabled();
    await user.hover(screen.getByRole('group', { name: `차트 다운로드 — ${BLOCKED}` }));
    expect((await screen.findByRole('tooltip')).textContent).toBe(BLOCKED);
  });

  it('exportAllowed=true 면 메뉴가 열린다(양성 대조)', async () => {
    const { user } = await runChartQuery(true);
    await user.click(screen.getByRole('button', { name: '차트 다운로드' }));
    expect(await screen.findByRole('menuitem', { name: 'PNG 이미지로 저장' })).toBeVisible();
  });
});

describe('대시보드 PDF 정책', () => {
  /** 위젯 2개 대시보드 — 두 번째 위젯의 chartData 만 바꿔 끼운다. */
  async function openDashboard(second: { exportAllowed?: boolean; denied?: boolean }) {
    const w1 = createWidget({ id: 1, chartId: 1, chartName: '출동 건수', width: 6, height: 4 });
    const w2 = createWidget({ id: 2, chartId: 2, chartName: '월별 인건비', positionX: 6, width: 6, height: 4 });
    const c1 = createChart({ id: 1, name: '출동 건수', config: { xAxis: 'm', yAxis: ['v'] } });
    const c2 = createChart({ id: 2, name: '월별 인건비', config: { xAxis: 'm', yAxis: ['v'] } });
    const qr = createQueryResult({ columns: ['m', 'v'], rows: [{ m: '1월', v: 3 }], totalRows: 1 });
    const data2 = captureRequests('GET', '/analytics/charts/2/data', () => ({ chart: c2, queryResult: qr, ...second }));
    renderAnalytics(
      <Routes>
        <Route path="/analytics/dashboards/:id" element={<DashboardEditorPage />} />
      </Routes>,
      {
        path: '/analytics/dashboards/1',
        handlers: [
          http.get(`${API}/analytics/dashboards/1`, () => HttpResponse.json(createDashboard({ id: 1, widgets: [w1, w2] }))),
          http.get(`${API}/analytics/charts/1`, () => HttpResponse.json(c1)),
          http.get(`${API}/analytics/charts/2`, () => HttpResponse.json(c2)),
          http.get(`${API}/analytics/charts/1/data`, () => HttpResponse.json({ chart: c1, queryResult: qr, exportAllowed: true })),
          data2.handler,
          http.get(`${API}/analytics/charts`, () => HttpResponse.json(createPageResponse([]))),
        ],
      },
    );
    expect(await screen.findByRole('heading', { name: '테스트 대시보드' })).toBeVisible();
    // 두 번째 위젯 데이터가 실제로 도착한 뒤 판정한다(그 전엔 판정 대상이 아님)
    await waitFor(() => expect(data2.calls.length).toBeGreaterThan(0));
  }

  it('exportAllowed=false 위젯이 하나라도 있으면 PDF 를 숨기고 다른 툴바 버튼은 그대로다', async () => {
    await openDashboard({ exportAllowed: false });
    // 위젯이 렌더된 뒤에도(데이터 반영 후) 버튼이 없어야 한다
    // 위젯 2 의 데이터 응답이 화면에 반영된 뒤(차트 내용이 그려진 뒤)에 판정한다 — 반영 전엔 버튼이 없는 게 당연해 거짓 통과한다
    const card = await screen.findByText('월별 인건비');
    expect(card).toBeVisible();
    await waitFor(() => expect(screen.getAllByTestId('dashboard-widget-chart-area')).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('button', { name: '공유 링크 복사' })).toBeVisible());
    expect(screen.queryByRole('button', { name: 'PDF로 내보내기' })).not.toBeInTheDocument();
  });

  it('denied 위젯이 있어도 PDF 를 숨긴다(exportAllowed=true 로 denied 분기만 단독 검증)', async () => {
    await openDashboard({ denied: true, exportAllowed: true });
    expect(await screen.findByTestId('widget-denied')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'PDF로 내보내기' })).not.toBeInTheDocument();
  });

  it('위젯이 모두 허용이면 PDF 가 보인다(양성 대조)', async () => {
    await openDashboard({ exportAllowed: true });
    expect(await screen.findByRole('button', { name: 'PDF로 내보내기' })).toBeVisible();
  });
});
