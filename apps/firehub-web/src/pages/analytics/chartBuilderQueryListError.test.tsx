/**
 * 차트 빌더 — 저장 쿼리 목록 조회 실패 시 오류 표시·기존 쿼리 보존 (#738, E2E chart-builder-query-list-error 를 옮김)
 *
 * 예전에는 `GET /analytics/queries` 실패를 빈 목록으로 삼켜 "저장된 쿼리" 드롭다운이 비고,
 * 기존 차트의 쿼리 칸도 빈 칸이 됐다. 사용자는 "쿼리 없음"과 "조회 실패"를 구분할 수 없었다.
 * 조회 실패 시 오류 안내가 보이고, 기존 쿼리 이름이 유지되며, 드롭다운 선택이 막히고,
 * 쿼리 실행이 원래 쿼리 id 로 요청되는지 검증한다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import { createChart } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import ChartBuilderPage from './ChartBuilderPage';

/** 저장 쿼리 목록 조회를 항상 500 으로 실패시킨다 */
const queryListFailure = http.get('/api/v1/analytics/queries', () =>
  HttpResponse.json({ status: 500, error: 'Internal Server Error', message: '서버 오류' }, { status: 500 }),
);

describe('차트 빌더 — 저장 쿼리 목록 조회 실패 (#738)', () => {
  it('기존 차트: 오류 안내가 보이고 쿼리 칸은 원래 쿼리 이름을 유지하며 다른 쿼리로 바꿀 수 없다', async () => {
    const paths: string[] = [];
    const { user } = renderScreen(<ChartBuilderPage />, {
      path: '/analytics/charts/1',
      route: '/analytics/charts/:id',
      handlers: [
      http.get('/api/v1/analytics/charts/1', () =>
        HttpResponse.json(createChart({ id: 1, savedQueryId: 44, savedQueryName: '지역별 화재 통계' })),
      ),
      queryListFailure,
      // 차트 빌더가 부르는 대시보드 목록(대시보드 추가 창용) — 빈 성공 응답
      http.get('/api/v1/analytics/dashboards', () => HttpResponse.json(createPageResponse([]))),
      http.post('/api/v1/analytics/queries/:qid/execute', ({ request }) => {
        paths.push(new URL(request.url).pathname);
        return HttpResponse.json({
          columns: ['name', 'value'],
          rows: [{ name: 'a', value: 1 }],
          rowCount: 1,
          executionTimeMs: 1,
          truncated: false,
        });
      }),
      ],
    });

    // 조회 실패를 빈 목록으로 위장하지 않고 오류로 안내한다
    expect(await screen.findByRole('alert')).toHaveTextContent('저장 쿼리 목록을 불러오지 못했습니다.');

    // 기존 차트의 쿼리 칸은 빈 칸이 아니라 차트가 쓰는 쿼리 이름을 보인다
    const combobox = screen.getByRole('combobox', { name: '저장된 쿼리' });
    expect(combobox).toHaveTextContent('지역별 화재 통계');
    // 목록을 모르는 상태에서 다른 쿼리로 덮어쓰지 못하도록 선택을 막는다
    expect(combobox).toBeDisabled();

    // 쿼리 실행은 목록 실패와 무관하게 차트가 쓰는 원래 쿼리(44)로 요청된다
    await user.click(screen.getByRole('button', { name: '쿼리 실행' }));
    await waitFor(() => expect(paths).toEqual(['/api/v1/analytics/queries/44/execute']));
  });

  it('새 차트: 오류 안내가 보이고 쿼리 드롭다운은 선택할 수 없다', async () => {
    renderScreen(<ChartBuilderPage />, {
      path: '/analytics/charts/new',
      route: '/analytics/charts/new',
      handlers: [queryListFailure],
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('저장 쿼리 목록을 불러오지 못했습니다.');
    expect(screen.getByRole('combobox', { name: '저장된 쿼리' })).toBeDisabled();
  });
});
