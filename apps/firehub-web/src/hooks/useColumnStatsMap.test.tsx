/**
 * useColumnStatsMap 시험 (WD-1852) — 조회를 꺼도 캐시에 남은 옛 통계가 새어 나가지 않아야 한다.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { createTestQueryClient } from '@/test/renderScreen';

import { useColumnStatsMap } from './useColumnStatsMap';

describe('useColumnStatsMap', () => {
  it('꺼지면 캐시에 응답이 있어도 빈 통계다 (WD-1852)', () => {
    // 방금 넣은 캐시는 useColumnStats 의 staleTime(5분) 안이라 다시 켜도 요청이 나가지 않는다
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(['datasets', 5, 'stats'], [{ columnName: 'name' }]);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result, rerender } = renderHook(({ enabled }) => useColumnStatsMap(5, enabled), {
      wrapper,
      initialProps: { enabled: true },
    });
    expect(result.current.get('name')).toBeDefined();

    rerender({ enabled: false });
    expect(result.current.size).toBe(0);

    rerender({ enabled: true });
    expect(result.current.get('name')).toBeDefined();
  });
});
