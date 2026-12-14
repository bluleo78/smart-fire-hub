/**
 * 홈 「최근 대시보드」 빈 상태의 「만들기」 링크 (WD-1505) — 목록으로 가면서 `?new=1` 을 실어
 * 대시보드 목록이 만들기 대화상자를 바로 열게 한다(목록만 열려 한 번 더 누르던 문제).
 * 판정(「테스트 종류 판정」WD-1429): 링크 목적지 단언 → vitest.
 */
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { authHandlers, shellHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';

import HomePage from './HomePage';

describe('홈 — 대시보드 빈 상태 「만들기」 (WD-1505)', () => {
  it('대시보드가 없으면 「만들기」 링크가 /analytics/dashboards?new=1 로 간다', async () => {
    renderScreen(<HomePage />, {
      path: '/',
      // 홈이 부르는 조회는 셸 기본 응답(대시보드·데이터셋 빈 목록)을 그대로 쓴다 — E2E 응답과 어긋나지 않게
      handlers: [...authHandlers(), ...shellHandlers],
    });

    const link = await screen.findByRole('link', { name: '만들기' });
    expect(link).toHaveAttribute('href', '/analytics/dashboards?new=1');
  });
});
