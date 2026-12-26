import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { readListPosition, saveListPosition } from '@/lib/list-position';

import { type SettleStatus, useLoadMoreLimit } from './useLoadMoreLimit';

type Status = SettleStatus;
const E1 = new Error('첫 실패');
const E2 = new Error('둘째 실패');
const OK: Status = { isError: false, isSuccess: true, refetchPending: false, error: null };
const FAIL: Status = { isError: true, isSuccess: false, refetchPending: false, error: E1 };
const PENDING: Status = { isError: false, isSuccess: false, refetchPending: false, error: null };

/**
 * 화면처럼 매 렌더에 「지금 limit 의 조회 상태」를 settle 로 넘기는 훅.
 * statuses 는 limit 별 조회 결과이며 없으면 조회 중으로 본다(limit 이 바뀌면 상태도 함께 바뀌는 실제 흐름과 같다).
 */
function setup(statuses: Record<number, Status>, options?: Parameters<typeof useLoadMoreLimit>[0]) {
  return renderHook(() => {
    const api = useLoadMoreLimit(options);
    api.settle(statuses[api.limit] ?? PENDING);
    return api;
  });
}

describe('useLoadMoreLimit', () => {
  it('초기 limit 은 20 이고 실패 상태가 아니다', () => {
    const { result } = setup({ 20: OK });
    expect(result.current.limit).toBe(20);
    expect(result.current.failed).toBe(false);
  });

  it('새 limit 이 낡은 캐시(isSuccess)로 재조회 중이면 성공으로 세지 않고 재조회 실패는 failed 로 알린다 (WD-1019)', () => {
    const statuses: Record<number, Status> = { 20: OK, 40: { isError: false, isSuccess: true, refetchPending: true, error: null } };
    const { result, rerender } = setup(statuses);
    act(() => result.current.loadMore());
    // 재조회 중: 낡은 캐시를 성공으로 세지 않아 limit 이 유지된다
    expect(result.current.limit).toBe(40);
    expect(result.current.failed).toBe(false);
    // 재조회 실패: 되돌리고 failed
    statuses[40] = FAIL;
    rerender();
    expect(result.current.limit).toBe(20);
    expect(result.current.failed).toBe(true);
    // 「다시 시도」: 오류 캐시를 다시 열어 isError·refetchPending 이 함께 오면 되돌리지 않고 재조회를 기다린다 (WD-1019 리뷰)
    statuses[40] = { isError: true, isSuccess: false, refetchPending: true, error: E1 };
    act(() => result.current.loadMore());
    expect(result.current.limit).toBe(40);
    expect(result.current.pending).toBe(true);
  });

  it('「더 보기」 조회가 실패하면 마지막 성공 limit 으로 되돌리고 failed 로 둔다', () => {
    const { result } = setup({ 20: OK, 40: FAIL });
    act(() => result.current.loadMore());
    expect(result.current.limit).toBe(20);
    expect(result.current.failed).toBe(true);
  });

  it('failed 상태에서 되돌린 limit 의 성공 보고가 와도 failed 를 유지한다', () => {
    const { result, rerender } = setup({ 20: OK, 40: FAIL });
    act(() => result.current.loadMore());
    rerender();
    expect(result.current.failed).toBe(true);
    expect(result.current.limit).toBe(20);
  });

  it('실패 뒤 loadMore 는 failed 를 유지한 채 limit 만 늘리고 재시도 조회 중에는 pending 이다 (WD-956 리뷰 후속)', () => {
    // 40 은 처음엔 실패, retry 뒤에는 조회 중(PENDING)인 상황
    const statuses: Record<number, Status> = { 20: OK, 40: FAIL };
    const { result } = setup(statuses);
    act(() => result.current.loadMore());
    expect(result.current.failed).toBe(true);
    expect(result.current.pending).toBe(false);
    statuses[40] = PENDING;
    act(() => result.current.loadMore());
    expect(result.current.limit).toBe(40);
    expect(result.current.failed).toBe(true);
    expect(result.current.pending).toBe(true);
  });

  it('다시 시도 조회가 성공하면 failed 가 지워지고 pending 이 꺼진다', () => {
    const statuses: Record<number, Status> = { 20: OK, 40: FAIL };
    const { result } = setup(statuses);
    act(() => result.current.loadMore());
    expect(result.current.failed).toBe(true);
    statuses[40] = OK;
    act(() => result.current.loadMore());
    expect(result.current.limit).toBe(40);
    expect(result.current.failed).toBe(false);
    expect(result.current.pending).toBe(false);
  });

  it('다시 시도 조회가 다시 실패하면 마지막 성공 limit 으로 되돌리고 failed 를 유지한다', () => {
    const { result } = setup({ 20: OK, 40: FAIL });
    act(() => result.current.loadMore());
    act(() => result.current.loadMore());
    expect(result.current.limit).toBe(20);
    expect(result.current.failed).toBe(true);
    expect(result.current.pending).toBe(false);
  });

  it('성공한 limit 을 기록해 그 뒤 실패는 그 값으로 되돌린다', () => {
    const { result } = setup({ 20: OK, 40: OK, 60: FAIL });
    act(() => result.current.loadMore());
    act(() => result.current.loadMore());
    expect(result.current.limit).toBe(40);
    expect(result.current.failed).toBe(true);
  });

  it('첫 조회 실패는 되돌리지 않는다', () => {
    const { result } = setup({ 20: FAIL });
    expect(result.current.limit).toBe(20);
    expect(result.current.failed).toBe(false);
  });
  it('자리표시 데이터의 성공은 새 limit 의 성공으로 세지 않아 그 뒤 실패는 이전 성공 limit 으로 되돌린다', () => {
    const PLACEHOLDER: Status = { isError: false, isSuccess: true, isPlaceholderData: true, refetchPending: false, error: null };
    const { result } = setup({ 20: OK, 40: PLACEHOLDER, 60: FAIL });
    act(() => result.current.loadMore());
    act(() => result.current.loadMore());
    expect(result.current.limit).toBe(20);
    expect(result.current.failed).toBe(true);
  });

  it('다시 그려지기 전에 두 번 불러도 한 단계만 는다 (WD-1857)', () => {
    const { result } = setup({ 20: OK });
    act(() => {
      result.current.loadMore();
      result.current.loadMore();
    });
    expect(result.current.limit).toBe(40);
  });

  it('reset 은 늘린 limit 과 실패 표시를 처음으로 되돌린다 (WD-1857)', () => {
    const { result } = setup({ 20: OK, 40: OK, 60: FAIL });
    act(() => result.current.loadMore());
    act(() => result.current.loadMore());
    expect(result.current.failed).toBe(true);
    act(() => result.current.reset());
    expect(result.current.limit).toBe(20);
    expect(result.current.failed).toBe(false);
  });

  it('reset 뒤의 실패는 처음 limit 으로 되돌린다 (WD-1857)', () => {
    // 앞 조건에서 40 까지 성공했어도 reset 뒤에는 그 기록으로 되돌리지 않는다
    const statuses: Record<number, Status> = { 20: OK, 40: OK };
    const { result } = setup(statuses);
    act(() => result.current.loadMore());
    // reset 직후의 20 은 조회 중으로 둔다 — 성공이 먼저 오면 settle 이 기록을 덮어 reset 의 되돌림을 확인할 수 없다
    statuses[20] = PENDING;
    statuses[40] = FAIL;
    act(() => result.current.reset());
    act(() => result.current.loadMore());
    expect(result.current.limit).toBe(20);
    expect(result.current.failed).toBe(true);
  });

  it('settle 은 새 limit 이 확정되기 전 재조회 중일 때만 잠금(true)을 돌려준다 (WD-1037 리뷰)', () => {
    const statuses: Record<number, Status> = { 20: OK, 40: { isError: false, isSuccess: true, refetchPending: true, error: null } };
    const { result, rerender } = renderHook(() => {
      const api = useLoadMoreLimit();
      const locked = api.settle(statuses[api.limit] ?? PENDING);
      return { ...api, locked };
    });
    // 확정된 limit 의 조회는 잠그지 않는다
    expect(result.current.locked).toBe(false);
    act(() => result.current.loadMore());
    // 낡은 캐시로 먼저 보인 40 의 재조회 중 — 잠근다
    expect(result.current.locked).toBe(true);
    // 재조회가 끝나 40 이 확정되면 풀린다
    statuses[40] = OK;
    rerender();
    expect(result.current.locked).toBe(false);
  });

  it('실패한 오류와 횟수를 기억하고, 성공·reset 이 지운다 (WD-1878)', () => {
    const statuses: Record<number, Status> = { 20: OK, 40: FAIL };
    const { result, rerender } = setup(statuses);
    act(() => result.current.loadMore());
    expect(result.current.failure).toEqual({ error: E1, count: 1 });
    statuses[40] = { ...FAIL, error: E2 };
    act(() => result.current.loadMore());
    expect(result.current.failure).toEqual({ error: E2, count: 2 });
    // 재시도 중에는 앞 값 그대로
    statuses[40] = PENDING;
    act(() => result.current.loadMore());
    expect(result.current.failure).toEqual({ error: E2, count: 2 });
    statuses[40] = OK;
    rerender();
    expect(result.current.failure).toBeNull();
    statuses[60] = FAIL;
    act(() => result.current.loadMore());
    expect(result.current.failure).toEqual({ error: E1, count: 1 });
    act(() => result.current.reset());
    expect(result.current.failure).toBeNull();
  });
});

describe('자리 되살리기 (WD-2060)', () => {
  it('성공한 건수를 저장하고 같은 키로 다시 뜨면 그 건수로 시작한다 (WD-2060)', () => {
    const first = setup({ 20: OK, 40: OK }, { restoreKey: 'a' });
    act(() => first.result.current.loadMore());
    first.unmount();

    const again = setup({ 20: OK, 40: OK }, { restoreKey: 'a' });
    expect(again.result.current.limit).toBe(40);
    again.unmount();

    const other = setup({ 20: OK, 40: OK }, { restoreKey: 'b' });
    expect(other.result.current.limit).toBe(20);
  });

  it('실패한 건수는 저장하지 않는다 (WD-2060)', () => {
    const first = setup({ 20: OK, 40: FAIL }, { restoreKey: 'a' });
    act(() => first.result.current.loadMore());
    first.unmount();

    expect(setup({ 20: OK }, { restoreKey: 'a' }).result.current.limit).toBe(20);
  });

  it('되살린 건수의 재조회가 실패해도 접히지 않고 실패 안내도 없다 (WD-2060)', () => {
    saveListPosition('a', { limit: 60 });
    const { result } = setup({ 60: FAIL }, { restoreKey: 'a' });
    expect(result.current.limit).toBe(60);
    expect(result.current.failed).toBe(false);
  });

  it.each([
    ['낡은 캐시', { isError: false, isSuccess: true, refetchPending: true, error: null }],
    ['오류가 남은 캐시', { isError: true, isSuccess: false, refetchPending: true, error: E1 }],
  ])('%s로 늘어난 행이 보인 채 재조회가 끝나기 전에 떠나도 보인 건수로 돌아온다 (WD-2060)', (_name, stale) => {
    const first = setup({ 20: OK, 40: stale }, { restoreKey: 'a' });
    act(() => first.result.current.loadMore());
    first.unmount();

    expect(setup({ 20: OK, 40: OK }, { restoreKey: 'a' }).result.current.limit).toBe(40);
  });

  it('낡은 캐시로 보인 뒤 재조회가 실패하면 되돌린 건수를 저장한다 (WD-2060)', () => {
    const statuses: Record<number, Status> = { 20: OK, 40: { isError: false, isSuccess: true, refetchPending: true, error: null } };
    const first = setup(statuses, { restoreKey: 'a' });
    act(() => first.result.current.loadMore());
    statuses[40] = FAIL;
    first.rerender();
    expect(readListPosition('a')?.limit).toBe(20);
  });

  it('보이기만 한 건수로 돌아온 뒤 재조회가 실패하면 성공한 건수로 되돌리고 알린다 (WD-2060)', () => {
    const statuses: Record<number, Status> = { 20: OK, 40: { isError: false, isSuccess: true, refetchPending: true, error: null } };
    const first = setup(statuses, { restoreKey: 'a' });
    act(() => first.result.current.loadMore());
    first.unmount();

    const again = setup(statuses, { restoreKey: 'a' });
    expect(again.result.current.limit).toBe(40);
    statuses[40] = FAIL;
    again.rerender();
    expect(again.result.current.limit).toBe(20);
    expect(again.result.current.failure).toEqual({ error: E1, count: 1 });
  });

  it('자리표시 행으로 기다리다 떠나면 앞 건수로 돌아온다 (WD-2060)', () => {
    const waiting: Status = { isError: false, isSuccess: true, isPlaceholderData: true, refetchPending: true, error: null };
    const first = setup({ 20: OK, 40: waiting }, { restoreKey: 'a' });
    act(() => first.result.current.loadMore());
    first.unmount();

    expect(readListPosition('a')?.limit).toBe(20);
  });

  it('restoreKey 가 없으면 되살리지 않는다 (WD-2060)', () => {
    const first = setup({ 20: OK, 40: OK });
    act(() => first.result.current.loadMore());
    first.unmount();

    expect(setup({ 20: OK }).result.current.limit).toBe(20);
  });

  it('다시 마운트되지 않고 키만 바뀌면 저장한 건수가 있을 때만 옮겨 가고 앞 키의 건수를 덮지 않는다 (WD-2060)', () => {
    saveListPosition('old', { limit: 60 });
    const { result, rerender } = renderHook(
      ({ restoreKey }) => {
        const api = useLoadMoreLimit({ restoreKey });
        api.settle(OK);
        return api;
      },
      { initialProps: { restoreKey: 'now' } },
    );
    expect(result.current.limit).toBe(20);

    // 기록을 건너뛰어 앞의 목록으로 돌아온 경우
    rerender({ restoreKey: 'old' });
    expect(result.current.limit).toBe(60);
    expect(readListPosition('old')?.limit).toBe(60);
    expect(readListPosition('now')?.limit).toBe(20);

    // 목록에서 메뉴를 다시 누른 경우 — 저장한 것이 없으면 보던 건수를 둔다
    rerender({ restoreKey: 'new' });
    expect(result.current.limit).toBe(60);
  });

  it('reset 하면 저장한 건수도 처음 값이 된다 (WD-2060)', () => {
    const first = setup({ 20: OK, 40: OK }, { restoreKey: 'a' });
    act(() => first.result.current.loadMore());
    act(() => first.result.current.reset());
    first.unmount();

    expect(setup({ 20: OK, 40: OK }, { restoreKey: 'a' }).result.current.limit).toBe(20);
  });
});
