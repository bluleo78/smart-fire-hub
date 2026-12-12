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
});
