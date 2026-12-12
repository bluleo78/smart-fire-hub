/**
 * 차트 빌더 — 지도를 거쳐 다른 타입으로 돌아와도 사용자가 고른 설정이 유지된다 (WD-1501)
 *
 * 예전에는 지도로 바꾸는 순간 설정 전체를 기본값으로 다시 만들어, 막대 차트에서 고른 Y축·범례 설정이
 * 지도에서 돌아올 때 말없이 사라졌다. 지도 진입 직전 설정을 맡겨 두었다가 돌아올 때 되살린다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import { createQueryResult, createSavedQueryList } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import ChartBuilderPage from './ChartBuilderPage';

describe('차트 빌더 — 막대 → 지도 → 막대 (WD-1501)', () => {
  it('지도를 거쳐 막대로 돌아와도 고른 Y축·범례 설정이 그대로다', async () => {
    const { user } = renderScreen(<ChartBuilderPage />, {
      path: '/analytics/charts/new',
      route: '/analytics/charts/new',
      handlers: [
        http.get('/api/v1/analytics/queries', () =>
          HttpResponse.json(createPageResponse(createSavedQueryList(1))),
        ),
        http.get('/api/v1/analytics/dashboards', () => HttpResponse.json(createPageResponse([]))),
        http.post('/api/v1/analytics/queries/:qid/execute', () =>
          HttpResponse.json(
            createQueryResult({
              columns: ['year_month', 'revenue', 'cost'],
              rows: [
                { year_month: '2025-01', revenue: 1000000, cost: 400000 },
                { year_month: '2025-02', revenue: 1200000, cost: 500000 },
              ],
              totalRows: 2,
            }),
          ),
        ),
      ],
    });

    await user.click(await screen.findByRole('combobox', { name: '저장된 쿼리' }));
    await user.click(await screen.findByRole('option', { name: '저장 쿼리 1' }));
    await user.click(screen.getByRole('button', { name: '쿼리 실행' }));
    await screen.findByText('3개 컬럼, 2개 행 로드됨');

    await user.click(screen.getByRole('button', { name: '막대 차트' }));

    // 사용자 설정: Y 는 cost 만, 범례는 끈다
    const revenueY = await screen.findByRole('checkbox', { name: 'revenue' });
    const costY = screen.getByRole('checkbox', { name: 'cost' });
    if (costY.getAttribute('data-state') === 'unchecked') await user.click(costY);
    if (revenueY.getAttribute('data-state') === 'checked') await user.click(revenueY);
    const legend = screen.getByRole('switch', { name: '범례 표시' });
    if (legend.getAttribute('data-state') === 'checked') await user.click(legend);
    expect(revenueY).toHaveAttribute('data-state', 'unchecked');
    expect(costY).toHaveAttribute('data-state', 'checked');
    expect(legend).toHaveAttribute('data-state', 'unchecked');

    // 지도를 거쳐 막대로 돌아와도 설정이 그대로여야 한다
    await user.click(screen.getByRole('button', { name: '지도' }));
    await user.click(screen.getByRole('button', { name: '막대 차트' }));
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'revenue' })).toHaveAttribute('data-state', 'unchecked');
    });
    expect(screen.getByRole('checkbox', { name: 'cost' })).toHaveAttribute('data-state', 'checked');
    expect(screen.getByRole('switch', { name: '범례 표시' })).toHaveAttribute('data-state', 'unchecked');
  });

  /** 새 차트 화면을 띄우고, 실행 때마다 `results.current` 의 현재 결과를 돌려주는 핸들러를 쓴다 */
  function setup(results: { current: ReturnType<typeof createQueryResult> }) {
    return renderScreen(<ChartBuilderPage />, {
      path: '/analytics/charts/new',
      route: '/analytics/charts/new',
      handlers: [
        http.get('/api/v1/analytics/queries', () =>
          HttpResponse.json(createPageResponse(createSavedQueryList(2))),
        ),
        http.get('/api/v1/analytics/dashboards', () => HttpResponse.json(createPageResponse([]))),
        http.post('/api/v1/analytics/queries/:qid/execute', () => HttpResponse.json(results.current)),
      ],
    });
  }
  const threeCols = createQueryResult({
    columns: ['year_month', 'revenue', 'cost'],
    rows: [
      { year_month: '2025-01', revenue: 1000000, cost: 400000 },
      { year_month: '2025-02', revenue: 1200000, cost: 500000 },
    ],
    totalRows: 2,
  });

  it('Y축을 안 쓰는 히스토그램도 지도를 거쳐 돌아오면 범례 설정을 이어 받는다 (리뷰 후속)', async () => {
    const results = { current: threeCols };
    const { user } = setup(results);
    await user.click(await screen.findByRole('combobox', { name: '저장된 쿼리' }));
    await user.click(await screen.findByRole('option', { name: '저장 쿼리 1' }));
    await user.click(screen.getByRole('button', { name: '쿼리 실행' }));
    await screen.findByText('3개 컬럼, 2개 행 로드됨');

    await user.click(screen.getByRole('button', { name: '히스토그램' }));
    const legend = await screen.findByRole('switch', { name: '범례 표시' });
    if (legend.getAttribute('data-state') === 'checked') await user.click(legend);
    expect(screen.getByRole('switch', { name: '범례 표시' })).toHaveAttribute('data-state', 'unchecked');

    await user.click(screen.getByRole('button', { name: '지도' }));
    await user.click(screen.getByRole('button', { name: '히스토그램' }));
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: '범례 표시' })).toHaveAttribute('data-state', 'unchecked');
    });
  });

  it('지도에 있는 동안 쿼리를 바꿔 다시 실행하면 옛 설정은 되살아나지 않는다 (리뷰 후속)', async () => {
    const results = { current: threeCols };
    const { user } = setup(results);
    await user.click(await screen.findByRole('combobox', { name: '저장된 쿼리' }));
    await user.click(await screen.findByRole('option', { name: '저장 쿼리 1' }));
    await user.click(screen.getByRole('button', { name: '쿼리 실행' }));
    await screen.findByText('3개 컬럼, 2개 행 로드됨');

    await user.click(screen.getByRole('button', { name: '막대 차트' }));
    const legend = await screen.findByRole('switch', { name: '범례 표시' });
    if (legend.getAttribute('data-state') === 'checked') await user.click(legend);

    await user.click(screen.getByRole('button', { name: '지도' }));
    // 쿼리를 바꿔 같은 컬럼의 결과를 다시 받아도, 이미 다른 쿼리라 옛 설정을 되살리면 안 된다
    await user.click(screen.getByRole('combobox', { name: '저장된 쿼리' }));
    await user.click(await screen.findByRole('option', { name: '저장 쿼리 2' }));
    await user.click(screen.getByRole('button', { name: '쿼리 실행' }));
    await screen.findByText('3개 컬럼, 2개 행 로드됨');
    await user.click(screen.getByRole('button', { name: '막대 차트' }));
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: '범례 표시' })).toHaveAttribute('data-state', 'checked');
    });
  });

  it('지도에 있는 동안 다시 실행한 결과에서 Y축 컬럼이 사라지면 기본값으로 만든다 (리뷰 후속)', async () => {
    const results = { current: threeCols };
    const { user } = setup(results);
    await user.click(await screen.findByRole('combobox', { name: '저장된 쿼리' }));
    await user.click(await screen.findByRole('option', { name: '저장 쿼리 1' }));
    await user.click(screen.getByRole('button', { name: '쿼리 실행' }));
    await screen.findByText('3개 컬럼, 2개 행 로드됨');

    await user.click(screen.getByRole('button', { name: '막대 차트' }));
    const costY = await screen.findByRole('checkbox', { name: 'cost' });
    if (costY.getAttribute('data-state') === 'unchecked') await user.click(costY);

    await user.click(screen.getByRole('button', { name: '지도' }));
    results.current = createQueryResult({
      columns: ['year_month', 'revenue'],
      rows: [{ year_month: '2025-01', revenue: 1 }],
      totalRows: 1,
    });
    await user.click(screen.getByRole('button', { name: '쿼리 실행' }));
    await screen.findByText('2개 컬럼, 1개 행 로드됨');
    await user.click(screen.getByRole('button', { name: '막대 차트' }));
    await waitFor(() => {
      expect(screen.queryByRole('checkbox', { name: 'cost' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('checkbox', { name: 'revenue' })).toHaveAttribute('data-state', 'checked');
  });
});
