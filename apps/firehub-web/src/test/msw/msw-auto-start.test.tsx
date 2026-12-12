/** WD-1473: renderScreen·renderPage 없이 RTL render 한 평범한 컴포넌트 시험도 핸들러 없는 요청이 마지막 받이에 잡힌다(vitest.setup.ts 의 자동 기동). */
import { render } from '@testing-library/react';
import { useEffect } from 'react';
import { describe, expect, it } from 'vitest';

import { client } from '@/api/client';

import { unhandledRequests } from './server';

/** 마운트 때 핸들러 없는 요청을 보내고 실패를 삼키는 컴포넌트 — 실제 컴포넌트의 catch 삼킴을 흉내 낸다. */
function Probe() {
  useEffect(() => {
    client.get('/auto-start-probe').catch(() => {});
  }, []);
  return null;
}

describe('*.test.tsx MSW 자동 기동', () => {
  it('렌더 헬퍼 없이도 핸들러 없는 요청이 미처리 목록에 잡힌다', async () => {
    render(<Probe />);
    await expect
      .poll(() => [...unhandledRequests])
      .toEqual(['GET /api/v1/auto-start-probe']);
    // 의도한 미처리 요청이므로 비워 afterEach 가 던지지 않게 한다(실패 전파는 msw-smoke 가 따로 본다).
    unhandledRequests.splice(0);
  });
});
