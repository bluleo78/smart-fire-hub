import { describe, expect, it } from 'vitest';

import { LIST_SYNC_INTERVAL_MS, listSyncInterval } from './list-sync';

// 시험용 hasRows: 배열 데이터가 비어 있지 않으면 보일 행이 있다.
const hasRows = (d?: number[]) => (d?.length ?? 0) > 0;
const interval = listSyncInterval<number[]>(hasRows);
const err = (status: number) => ({ isAxiosError: true, response: { status } });

describe('listSyncInterval (WD-1612)', () => {
  it('주기 상수는 60초다', () => {
    expect(LIST_SYNC_INTERVAL_MS).toBe(60_000);
  });

  it('성공 상태는 행이 있든 빈 목록이든 60초', () => {
    expect(interval({ state: { status: 'success', data: [1], error: null } })).toBe(60_000);
    expect(interval({ state: { status: 'success', data: [], error: null } })).toBe(60_000);
  });

  it('행이 보이는 일시 실패(500)는 계속 돌아 다음 주기에 회복한다', () => {
    expect(interval({ state: { status: 'error', data: [1], error: err(500) } })).toBe(60_000);
  });

  it('403 이면 행이 보여도 멈춘다', () => {
    expect(interval({ state: { status: 'error', data: [1], error: err(403) } })).toBe(false);
  });

  it('401·404 같은 4xx 도 행이 보여도 멈춘다 — main.tsx 재시도와 같은 기준', () => {
    expect(interval({ state: { status: 'error', data: [1], error: err(401) } })).toBe(false);
    expect(interval({ state: { status: 'error', data: [1], error: err(404) } })).toBe(false);
  });

  it('첫 조회 실패(데이터 없음)·빈 목록 실패는 멈춘다', () => {
    expect(interval({ state: { status: 'error', data: undefined, error: err(500) } })).toBe(false);
    expect(interval({ state: { status: 'error', data: [], error: err(500) } })).toBe(false);
  });
});
