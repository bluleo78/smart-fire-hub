// @vitest-environment jsdom
// WD-1426: 표·main 같은 비네이티브 요소의 초점(tabindex=-1)을 activeElement 로 단언하는데 happy-dom 의 focus() 는 tabindex 를 따지지 않아 회귀를 못 잡으므로 jsdom 으로 고정한다.
/**
 * useListRetryFocus 단위 테스트 (WD-987)
 *
 * 「다시 시도」 를 누르면 표로 초점을 옮기고, 재조회가 다시 실패했을 때만(사용자가 그 사이 초점을 옮기지 않았다면)
 * 버튼으로 되돌리는지, 표 mousedown 에서 tabindex 를 언제 떼는지 확인한다.
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { StrictMode, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { describe, expect, it, vi } from 'vitest';

import { MAIN_CONTENT_ID } from '../lib/focus-lost';
import { useListRetryFocus } from './useListRetryFocus';

interface Props {
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  isPaused?: boolean;
  hasCachedData?: boolean;
  data: unknown;
  error: unknown;
  refetch: () => unknown;
  infinite?: { pageCount: number; dataUpdatedAt: number; resetKey: string; isFetchNextPageError: boolean };
  errorUpdatedAt?: number;
}

// 훅을 표·버튼·바깥 입력에 연결하는 시험용 컴포넌트 — 실제 페이지처럼 tableProps·retryAction 을 그대로 펼쳐 단다
// rowKey 를 바꾸면 버튼을 감싼 요소가 다시 마운트된다(부모가 오류 행을 새로 그리는 경우 시늉)
function Harness({
  rowKey = 'a',
  apiRef,
  ...props
}: Props & { rowKey?: string; apiRef?: { current: ReturnType<typeof useListRetryFocus> | null } }) {
  const api = useListRetryFocus(props);
  // 렌더 중 ref 쓰기를 피해 effect 에서 훅 반환값을 노출한다
  useEffect(() => {
    if (apiRef) apiRef.current = api;
  });
  const { tableProps, retryAction, staleBanner } = api;
  return (
    <div>
      {staleBanner}
      <table aria-label="표" {...tableProps}>
        <tbody>
          <tr>
            <td>
              <span key={rowKey}>{retryAction}</span>
              <span data-testid="cell">셀</span>
              {createPortal(<span data-testid="portal">포털</span>, document.body)}
            </td>
          </tr>
        </tbody>
      </table>
      <input aria-label="밖" />
    </div>
  );
}

// 데이터 없이 5xx 로 실패한 상태 — 「다시 시도」 가 보인다
const failed = (refetch = vi.fn()): Props => ({
  isPending: false,
  isError: true,
  isFetching: false,
  data: undefined,
  error: new Error('x'),
  refetch,
});
// 재조회 중 — 쿼리가 pending 이고 실패 상태가 아니다(버튼 없음)
const PENDING = { isPending: true, isError: false, isFetching: true, error: null } as const;
// 오프라인이라 조회가 시작되자마자 멈춘 상태 — 데이터 없이 pending, isFetching 은 false, isPaused 는 true
const PAUSED = { isPending: true, isError: false, isFetching: false, isPaused: true, error: null } as const;
// 버튼 ref 정리 함수가 미룬 판단(queueMicrotask)이 돌 때까지 기다린다
const flushMicrotasks = () => act(async () => {});
// 403 로 실패한 상태 — 버튼을 두지 않는다
const forbidden = () =>
  new AxiosError('forbidden', 'ERR_BAD_REQUEST', undefined, undefined, { status: 403 } as AxiosResponse);

describe('useListRetryFocus', () => {
  it('retryList 누르면 표로 초점이 가고 tabindex=-1, refetch 1회', () => {
    const refetch = vi.fn();
    render(<Harness {...failed(refetch)} />);
    const button = screen.getByRole('button', { name: '다시 시도' });
    button.focus();
    fireEvent.click(button);
    const table = screen.getByRole('table');
    expect(document.activeElement).toBe(table);
    expect(table.getAttribute('tabindex')).toBe('-1');
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('캐시 데이터가 남은 재조회에서는 버튼 초점을 유지한다', () => {
    const refetch = vi.fn();
    render(<Harness {...failed(refetch)} hasCachedData />);
    const retryButton = screen.getByRole('button', { name: '다시 시도' });
    retryButton.focus();

    fireEvent.click(retryButton);

    expect(document.activeElement).toBe(retryButton);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('재조회가 다시 실패(isPending true→false, 데이터 없는 non-403 실패)하면 버튼으로 초점', () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    rerender(<Harness {...p} {...PENDING} />);
    rerender(<Harness {...p} error={new Error('y')} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 시도' }));
  });

  it('재조회 성공(데이터 도착)이면 표에 남음', () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    rerender(<Harness {...p} {...PENDING} />);
    rerender(<Harness {...p} isError={false} data={[]} error={null} />);
    expect(document.activeElement).toBe(screen.getByRole('table'));
  });

  it('재조회가 403(버튼 없음)이면 표에 남음', () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    rerender(<Harness {...p} {...PENDING} />);
    rerender(<Harness {...p} error={forbidden()} />);
    expect(document.activeElement).toBe(screen.getByRole('table'));
  });

  it('그 사이 사용자가 밖 input 으로 옮겼으면 다시 실패해도 초점 유지', () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    rerender(<Harness {...p} {...PENDING} />);
    const input = screen.getByLabelText('밖');
    input.focus();
    rerender(<Harness {...p} error={new Error('y')} />);
    expect(document.activeElement).toBe(input);
  });

  it('한 번 판단한 뒤 이후의 실패(isPending 다시 true→false)는 초점을 옮기지 않음', () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    rerender(<Harness {...p} {...PENDING} />);
    rerender(<Harness {...p} error={new Error('y')} />);
    // 판단 끝 — 사용자가 표로 초점을 옮긴 뒤 또 한 번 실패해도 버튼으로 옮기지 않는다
    screen.getByRole('table').focus();
    rerender(<Harness {...p} {...PENDING} />);
    rerender(<Harness {...p} error={new Error('z')} />);
    expect(document.activeElement).toBe(screen.getByRole('table'));
  });

  // 리뷰 후속(PR #1218 ①): 누르지 않고 저절로 다시 불러올 때(다시 연결 refetch·무효화·다시 마운트)
  // — 창 포커스 refetch 는 앱 기본값(lib/query-client.ts)에서 꺼져 있어 해당하지 않는다 (WD-1005)
  it('저절로 재조회돼 초점 가진 버튼이 사라지면 표로 초점, 다시 실패하면 버튼으로', async () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />);
    screen.getByRole('button', { name: '다시 시도' }).focus();
    rerender(<Harness {...p} {...PENDING} />);
    // 버튼이 실제로 빠졌는지는 커밋 뒤 마이크로태스크에서 판단한다
    await flushMicrotasks();
    const table = screen.getByRole('table');
    expect(document.activeElement).toBe(table);
    expect(table.getAttribute('tabindex')).toBe('-1');
    rerender(<Harness {...p} error={new Error('y')} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 시도' }));
  });

  it('저절로 재조회될 때 버튼에 초점이 없었으면 초점을 옮기지 않음', async () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />);
    const input = screen.getByLabelText('밖');
    input.focus();
    rerender(<Harness {...p} {...PENDING} />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(input);
    rerender(<Harness {...p} error={new Error('y')} />);
    expect(document.activeElement).toBe(input);
  });

  // 개발 모드 StrictMode 는 새 버튼의 ref 를 떼었다 다시 붙인다 — 그때 초점을 표로 빼앗지 않아야 한다(E2E 회귀로 발견)
  it('StrictMode 에서도 다시 실패하면 초점이 새 버튼에 남는다', async () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />, { wrapper: StrictMode });
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    rerender(<Harness {...p} {...PENDING} />);
    rerender(<Harness {...p} error={new Error('y')} />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 시도' }));
  });

  it('StrictMode 에서도 저절로 재조회돼 버튼이 사라지면 표로 초점', async () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />, { wrapper: StrictMode });
    screen.getByRole('button', { name: '다시 시도' }).focus();
    rerender(<Harness {...p} {...PENDING} />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('table'));
  });

  it('재조회 없이 버튼이 다시 마운트되면 초점이 새 버튼으로 간다', async () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />);
    screen.getByRole('button', { name: '다시 시도' }).focus();
    rerender(<Harness {...p} rowKey="b" />);
    await flushMicrotasks();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 시도' }));
  });

  it('재조회 없이 버튼이 사라지면(데이터를 직접 채움) 표로만 옮기고, 이후 실패가 초점을 끌어가지 않는다', async () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />);
    screen.getByRole('button', { name: '다시 시도' }).focus();
    rerender(<Harness {...p} isError={false} data={[]} error={null} />);
    await flushMicrotasks();
    const table = screen.getByRole('table');
    expect(document.activeElement).toBe(table);
    // 재조회를 기다리는 표시가 없으므로, 나중에 실패로 바뀌어도 버튼으로 옮기지 않는다
    rerender(<Harness {...p} error={new Error('later')} />);
    expect(document.activeElement).toBe(table);
  });

  // WD-980: 버튼이 사라진 뒤 포커스가 body 가 아니라 본문 main#main-content(건너뛰기 뒤 tabindex=-1 이 남은 것)에 떨어져도 표로 옮긴다.
  // 같은 틱(마이크로태스크 전)에 main 에 포커스를 둬 시늉한다. 'body' 는 기존 동작 회귀 확인.
  it.each(['main', 'body'] as const)('저절로 재조회돼 버튼이 사라진 뒤 초점이 %s 에 떨어져도 표로 초점', async (landing) => {
    const main = document.createElement('main');
    main.id = MAIN_CONTENT_ID;
    main.tabIndex = -1;
    document.body.appendChild(main);
    try {
      const p = failed();
      const { rerender } = render(<Harness {...p} />);
      screen.getByRole('button', { name: '다시 시도' }).focus();
      rerender(<Harness {...p} {...PENDING} />);
      if (landing === 'main') main.focus();
      expect(document.activeElement).toBe(landing === 'main' ? main : document.body);
      await flushMicrotasks();
      const table = screen.getByRole('table');
      expect(document.activeElement).toBe(table);
      expect(table.getAttribute('tabindex')).toBe('-1');
    } finally {
      main.remove();
    }
  });

  // 리뷰 후속(PR #1218 ②): 화면이 준 className 이 포커스 링을 덮지 않고 합쳐진다
  it('tableClassName 은 포커스 링 className 과 합쳐진다', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), tableClassName: 'min-w-[600px]' }));
    expect(result.current.tableProps.className).toContain('focus-visible:outline-ring');
    expect(result.current.tableProps.className).toContain('min-w-[600px]');
  });

  it('isPlaceholderData 면 흐림·aria-busy·tbody inert 를 돌려주고, 기본값에서는 아니다 (WD-982)', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), isPlaceholderData: true }));
    expect(result.current.tableProps.className).toContain('pointer-events-none opacity-60');
    expect(result.current.tableProps['aria-busy']).toBe(true);
    expect(result.current.bodyProps.inert).toBe(true);
    // placeholder 는 pending 으로 본다 — 데이터가 없는 실패여도 이동 중에는 아직 끝나지 않은 것
    const { result: dflt } = renderHook(() => useListRetryFocus(failed()));
    expect(dflt.current.tableProps.className).not.toContain('opacity-60');
    expect(dflt.current.tableProps['aria-busy']).toBeUndefined();
    expect(dflt.current.bodyProps.inert).toBe(false);
  });

  it('403 이면 showRetry 가 false 이고 retryAction 이 없다', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), error: forbidden() }));
    expect(result.current.showRetry).toBe(false);
    expect(result.current.retryAction).toBeUndefined();
  });

  describe('낡은 목록 배너 (WD-1393)', () => {
    // 행이 보이는 채 재조회가 실패한 상태
    const stale = (error: unknown): Props => ({ ...failed(), data: ['행'], error });

    it('non-403 이면 기본 제목과 「다시 시도」 버튼을 보인다', () => {
      render(<Harness {...stale(new Error('x'))} />);
      expect(screen.getByText('목록을 새로 불러오지 못했습니다. 보이는 내용이 최신이 아닐 수 있습니다.')).toBeTruthy();
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
    });

    it('403 이면 배너를 권한 안내 제목으로 남기고 「다시 시도」 버튼은 두지 않는다', () => {
      render(<Harness {...stale(forbidden())} />);
      expect(screen.getByRole('status').textContent).toContain('목록을 새로 불러올 권한이 없습니다.');
      expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    });

    it('초점을 가진 배너 「다시 시도」 가 403 으로 사라져도 초점이 body 가 아니라 표로 간다', async () => {
      const { rerender } = render(<Harness {...stale(new Error('x'))} />);
      screen.getByRole('button', { name: '다시 시도' }).focus();
      rerender(<Harness {...stale(forbidden())} />);
      await flushMicrotasks();
      expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
      expect(screen.getByRole('status')).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole('table'));
    });
  });

  // 빈 목록 재조회 실패도 오류 행을 보이게 — admin 과 같은 보이는 행 기준(!hasVisibleRows) 으로 판단하는지 (WD-1422)
  it('캐시된 빈 목록([]) 위 재조회 실패면 오류 행과 다시 시도를 준다 (WD-1422)', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), data: [] }));
    expect(result.current.showRetry).toBe(true);
    expect(result.current.retryAction).toBeDefined();
    expect(result.current.staleBanner).toBeNull();
  });

  it('content 가 빈 쪽 응답도 오류 행을 준다 (WD-1422)', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), data: { content: [] } }));
    expect(result.current.showRetry).toBe(true);
  });

  it('보이는 행이 있는 실패에는 오류 행 대신 배너만 뜬다 (WD-1422)', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), data: [{ id: 1 }] }));
    expect(result.current.showRetry).toBe(false);
    expect(result.current.staleBanner).not.toBeNull();
  });

  it('403 실패에는 오류 행이 없다 (WD-1422)', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), data: [], error: forbidden() }));
    expect(result.current.showRetry).toBe(false);
  });

  // content 외 모양(무한 쪽 목록 InfiniteData 등)은 값이 있으면 행으로 본다 — 페일세이브를 고정해 두고,
  // 그 형태의 빈 목록 결함은 별도 이슈로 남긴다(DatasetObjectsTab, WD-1422 리뷰 지적)
  it('content 외 모양(무한 쪽 목록)은 값이 있으면 행으로 본다 (WD-1422)', () => {
    const { result } = renderHook(() =>
      useListRetryFocus({ ...failed(), data: { pages: [{ objects: [] }], pageParams: [null] } }),
    );
    expect(result.current.showRetry).toBe(false);
    expect(result.current.staleBanner).not.toBeNull();
  });

  it('조회가 paused 면 재시도를 막고 버튼 초점을 유지한다', () => {
    const refetch = vi.fn();
    render(<Harness {...failed(refetch)} isPaused />);
    const retryButton = screen.getByRole('button', { name: '다시 시도' });
    retryButton.focus();

    fireEvent.click(retryButton);

    expect(retryButton).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(retryButton);
    expect(refetch).not.toHaveBeenCalled();
  });

  it('focusTableForRefetch 뒤 새 조회가 다시 실패하면 재시도 버튼으로 초점', () => {
    const p = failed();
    const apiRef: { current: ReturnType<typeof useListRetryFocus> | null } = { current: null };
    const { rerender } = render(<Harness {...p} apiRef={apiRef} />);
    // 버튼을 거치지 않는 재조회(예: 필터 초기화) 직전에 호출 — 표로 초점을 옮기고 결과를 기다린다
    act(() => apiRef.current!.focusTableForRefetch());
    expect(document.activeElement).toBe(screen.getByRole('table'));
    rerender(<Harness {...p} {...PENDING} apiRef={apiRef} />);
    rerender(<Harness {...p} error={new Error('y')} apiRef={apiRef} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 시도' }));
  });

  it('결과 대기 표시를 세운 뒤 조회가 시작되지 않으면 거둬, 나중의 무관한 실패가 초점을 끌지 않는다', () => {
    vi.useFakeTimers();
    try {
      const p = failed();
      const apiRef: { current: ReturnType<typeof useListRetryFocus> | null } = { current: null };
      const { rerender } = render(<Harness {...p} apiRef={apiRef} />);
      // 신선한 캐시로 바로 그려지는 초기화처럼 조회 없이 표시만 선 경우
      act(() => apiRef.current!.focusTableForRefetch());
      const table = screen.getByRole('table');
      expect(document.activeElement).toBe(table);
      act(() => vi.advanceTimersByTime(300));
      // 한참 뒤 무관한 재조회가 실패해도 표에 있던 초점을 버튼으로 옮기지 않는다
      rerender(<Harness {...p} {...PENDING} apiRef={apiRef} />);
      rerender(<Harness {...p} error={new Error('later')} apiRef={apiRef} />);
      expect(document.activeElement).toBe(table);
    } finally {
      vi.useRealTimers();
    }
  });

  it('결과 대기 표시 뒤 조회가 시작됐으면 시간이 지나도 결과를 기다린다', () => {
    vi.useFakeTimers();
    try {
      const p = failed();
      const apiRef: { current: ReturnType<typeof useListRetryFocus> | null } = { current: null };
      const { rerender } = render(<Harness {...p} apiRef={apiRef} />);
      act(() => apiRef.current!.focusTableForRefetch());
      rerender(<Harness {...p} {...PENDING} apiRef={apiRef} />);
      // 느린 응답 — 기다리는 시간이 지나도 시작된 조회의 결과는 기다린다
      act(() => vi.advanceTimersByTime(5_000));
      rerender(<Harness {...p} error={new Error('slow')} apiRef={apiRef} />);
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 시도' }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('결과 대기 표시 뒤 조회가 오프라인으로 멈추면(paused) 시간이 지나도 표시를 지키고, 재연결 뒤 다시 실패하면 버튼으로 (WD-1349 리뷰 후속)', () => {
    vi.useFakeTimers();
    try {
      const p = failed();
      const apiRef: { current: ReturnType<typeof useListRetryFocus> | null } = { current: null };
      const { rerender } = render(<Harness {...p} apiRef={apiRef} />);
      act(() => apiRef.current!.focusTableForRefetch());
      // 오프라인이라 조회가 시작되자마자 멈춘다 — isFetching 은 false, isPaused 는 true
      rerender(<Harness {...p} {...PAUSED} apiRef={apiRef} />);
      act(() => vi.advanceTimersByTime(5_000));
      expect(document.activeElement).toBe(screen.getByRole('table'));
      // 다시 연결돼 이어 간 조회가 또 실패하면 새 「다시 시도」 로 초점이 돌아온다
      rerender(<Harness {...p} {...PENDING} apiRef={apiRef} />);
      rerender(<Harness {...p} error={new Error('after-reconnect')} apiRef={apiRef} />);
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 시도' }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('같은 틱의 연속 클릭은 refetch 를 한 번만 부른다', () => {
    const refetch = vi.fn();
    render(<Harness {...failed(refetch)} />);
    const button = screen.getByRole('button', { name: '다시 시도' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('재조회 표시가 남은 채 쿼리가 비활성이 돼도 다음 다시 시도는 refetch 한다', async () => {
    const refetch = vi.fn();
    const p = failed(refetch);
    const { rerender } = render(<Harness {...p} />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(refetch).toHaveBeenCalledTimes(1);
    // 같은 틱 연속 입력 가드가 풀리는 시점(별개의 사용자 입력)까지 기다린다
    await flushMicrotasks();
    // 비활성 쿼리 — pending 이지만 조회(isFetching)는 일어나지 않는다
    rerender(<Harness {...p} isPending isError={false} isFetching={false} error={null} />);
    rerender(<Harness {...p} error={new Error('z')} />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  describe('recurringActionRef — 오류 행↔빈 행으로 옮겨 그려지는 동작 버튼 (WD-1349 리뷰 후속)', () => {
    // 오류 행·빈 행 자리에 같은 동작 버튼(필터 초기화 시늉)을 그리는 시험용 컴포넌트 — rowKey 가 바뀌면 다른 노드다
    function ActionHarness({ action, ...props }: Props & { action?: string }) {
      const { tableProps, recurringActionRef } = useListRetryFocus(props);
      return (
        <table aria-label="표" {...tableProps}>
          <tbody>
            <tr>
              <td>
                {action && (
                  <button key={action} ref={recurringActionRef}>
                    필터 초기화
                  </button>
                )}
              </td>
            </tr>
          </tbody>
        </table>
      );
    }
    // 재조회가 끝나 0건 빈 행이 그려진 상태
    const EMPTY = { isPending: false, isError: false, isFetching: false, data: { content: [] }, error: null } as const;

    it('초점 가진 버튼이 재조회로 사라졌다가 다음 커밋에 빈 행에 다시 붙으면 새 버튼으로 초점', async () => {
      const p = failed();
      const { rerender } = render(<ActionHarness {...p} action="error" />);
      screen.getByRole('button', { name: '필터 초기화' }).focus();
      // 데이터 없는 재조회는 스켈레톤을 거친다 — 버튼이 사라지면 우선 표로
      rerender(<ActionHarness {...p} {...PENDING} />);
      await flushMicrotasks();
      expect(document.activeElement).toBe(screen.getByRole('table'));
      rerender(<ActionHarness {...p} {...EMPTY} action="empty" />);
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '필터 초기화' }));
    });

    it('같은 커밋에서 다른 행으로 바뀌어도 새 버튼으로 초점', async () => {
      const p = failed();
      const { rerender } = render(<ActionHarness {...p} action="error" />);
      screen.getByRole('button', { name: '필터 초기화' }).focus();
      rerender(<ActionHarness {...p} {...EMPTY} action="empty" />);
      await flushMicrotasks();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '필터 초기화' }));
    });

    it('조회가 버튼 없이 끝나면 대기를 거둬, 나중에 생긴 버튼이 초점을 끌지 않는다', async () => {
      const p = failed();
      const { rerender } = render(<ActionHarness {...p} action="error" />);
      screen.getByRole('button', { name: '필터 초기화' }).focus();
      rerender(<ActionHarness {...p} {...PENDING} />);
      await flushMicrotasks();
      // 행이 와서 버튼 없이 끝남
      rerender(<ActionHarness {...p} {...EMPTY} data={{ content: [1] }} />);
      const table = screen.getByRole('table');
      expect(document.activeElement).toBe(table);
      // 한참 뒤 다른 조건으로 빈 행이 되어 버튼이 생겨도 표의 초점은 그대로
      rerender(<ActionHarness {...p} {...EMPTY} action="later" />);
      expect(document.activeElement).toBe(table);
    });

    it('기다리는 동안 사용자가 표 밖으로 옮긴 초점은 빼앗지 않는다', async () => {
      const p = failed();
      const { rerender } = render(
        <>
          <ActionHarness {...p} action="error" />
          <input aria-label="밖" />
        </>,
      );
      screen.getByRole('button', { name: '필터 초기화' }).focus();
      rerender(
        <>
          <ActionHarness {...p} {...PENDING} />
          <input aria-label="밖" />
        </>,
      );
      await flushMicrotasks();
      const outside = screen.getByLabelText('밖');
      outside.focus();
      rerender(
        <>
          <ActionHarness {...p} {...EMPTY} action="empty" />
          <input aria-label="밖" />
        </>,
      );
      expect(document.activeElement).toBe(outside);
    });
  });

  describe('표 mousedown', () => {
    it('초점이 표에 없으면 tabindex 제거', () => {
      render(<Harness {...failed()} />);
      const table = screen.getByRole('table');
      table.tabIndex = -1;
      screen.getByLabelText('밖').focus();
      fireEvent.mouseDown(screen.getByTestId('cell'));
      expect(table.hasAttribute('tabindex')).toBe(false);
    });

    it('초점이 표에 있으면 유지', () => {
      render(<Harness {...failed()} />);
      const table = screen.getByRole('table');
      table.tabIndex = -1;
      table.focus();
      fireEvent.mouseDown(screen.getByTestId('cell'));
      expect(table.getAttribute('tabindex')).toBe('-1');
    });

    it('target 이 표 밖(포털 시늉)이면 무시', () => {
      render(<Harness {...failed()} />);
      const table = screen.getByRole('table');
      table.tabIndex = -1;
      screen.getByLabelText('밖').focus();
      // 포털 안 요소의 mousedown 은 합성 이벤트로 표 핸들러까지 버블링되지만 DOM 상 표 밖이다
      fireEvent.mouseDown(screen.getByTestId('portal'));
      expect(table.getAttribute('tabindex')).toBe('-1');
    });
  });

  describe('무한 조회 — 전체 재조회 실패 기억 (WD-1712)', () => {
    const MSG_500 = '목록을 새로 불러오지 못했습니다. 보이는 내용이 최신이 아닐 수 있습니다.';
    const MSG_403 = '목록을 새로 불러올 권한이 없습니다. 보이는 내용이 최신이 아닐 수 있습니다.';
    const ROWS1 = [{ id: 1 }];
    const ROWS2 = [{ id: 1 }, { id: 2 }];
    const base = { isPending: false, refetch: vi.fn() };
    // 무한 조회 인자 — 기본은 1쪽·성공 시각 1·쿼리 'all'
    const inf = (over: Partial<NonNullable<Props['infinite']>> = {}) => ({
      pageCount: 1, dataUpdatedAt: 1, resetKey: 'all', isFetchNextPageError: false, ...over,
    });
    // 행이 보이는 성공 상태(1쪽) — 조회가 끝날 때마다 dataUpdatedAt(성공)·errorUpdatedAt(실패)이 커진다
    const ok = {
      ...base, isError: false, isFetching: false, data: ROWS1, error: null, infinite: inf(), errorUpdatedAt: 0,
    };
    // 앞 페이지 전체 재조회 중 / 실패(errorUpdatedAt 2)
    const fullFetching = { ...ok, isFetching: true };
    const fullFailed = (error: unknown = new Error('500')) => ({ ...ok, isError: true, error, errorUpdatedAt: 2 });
    // 「더 보기」 성공(dataUpdatedAt 3, 쪽이 1 → 2) — 조회 중 렌더 없이 곧바로 온다
    const nextDone = { ...ok, data: ROWS2, infinite: inf({ pageCount: 2, dataUpdatedAt: 3 }), errorUpdatedAt: 2 };
    // 전체 재조회 성공(dataUpdatedAt 3, 쪽 수는 그대로)
    const fullDone = { ...ok, infinite: inf({ dataUpdatedAt: 3 }), errorUpdatedAt: 2 };
    // 「더 보기」 실패(errorUpdatedAt 3)
    const nextFailed = { ...ok, isError: true, error: new Error('next'), errorUpdatedAt: 3, infinite: inf({ isFetchNextPageError: true }) };

    // 전체 실패 상태까지 만들어 두고 rerender 를 돌려준다
    function renderFailed(error?: unknown) {
      const r = render(<Harness {...ok} />);
      r.rerender(<Harness {...fullFetching} />);
      r.rerender(<Harness {...fullFailed(error)} />);
      return r;
    }

    it('keeps banner after next page success even without any fetching render', () => {
      const { rerender } = renderFailed();
      expect(screen.getByText(MSG_500)).toBeInTheDocument();
      // 조회 중 렌더 없이 타임스탬프·쪽 수만 바뀐다
      rerender(<Harness {...nextDone} />);
      expect(screen.getByText(MSG_500)).toBeInTheDocument();
    });

    it('clears banner after full refetch success', () => {
      const { rerender } = renderFailed();
      rerender(<Harness {...nextDone} />);
      // 이어서 전체 재조회가 성공 — 쪽 수가 같거나 적다
      rerender(<Harness {...nextDone} infinite={inf({ pageCount: 2, dataUpdatedAt: 4 })} />);
      expect(screen.queryByText(MSG_500)).not.toBeInTheDocument();
    });

    it('clears banner when a cancelled next page is followed by a full refetch success (b)', () => {
      const { rerender } = renderFailed();
      // 취소된 「더 보기」는 타임스탬프를 바꾸지 않고, 곧바로 전체 재조회 성공(쪽 수 같음)이 온다
      rerender(<Harness {...fullDone} />);
      expect(screen.queryByText(MSG_500)).not.toBeInTheDocument();
    });

    it('keeps latched banner when next page fails', () => {
      const { rerender } = renderFailed();
      rerender(<Harness {...nextFailed} />);
      expect(screen.getByText(MSG_500)).toBeInTheDocument();
    });

    it('shows no banner while a full refetch runs after a next page failure, then latches its failure (WD-1711 리뷰 후속 1)', () => {
      const { rerender } = render(<Harness {...ok} />);
      rerender(<Harness {...nextFailed} />);
      // 무효화 재조회가 도는 동안 — RQ 는 isError 를 true 로 둔 채 isFetchNextPageError 를 false 로 바꾼다
      const refetching = { ...nextFailed, isFetching: true, infinite: inf() };
      rerender(<Harness {...refetching} />);
      expect(screen.queryByText(MSG_500)).not.toBeInTheDocument();
      // 그 재조회가 실패하면(errorUpdatedAt 4) 그때 기억해 배너를 보인다
      rerender(<Harness {...refetching} isFetching={false} error={new Error('500')} errorUpdatedAt={4} />);
      expect(screen.getByText(MSG_500)).toBeInTheDocument();
    });

    it('next page failure alone shows no banner', () => {
      const { rerender } = render(<Harness {...ok} />);
      rerender(<Harness {...nextFailed} />);
      expect(screen.queryByText(MSG_500)).not.toBeInTheDocument();
    });

    it('paused full refetch keeps banner until success', () => {
      const { rerender } = renderFailed();
      rerender(<Harness {...fullFailed()} isPaused />);
      expect(screen.getByText(MSG_500)).toBeInTheDocument();
      rerender(<Harness {...fullFetching} />);
      rerender(<Harness {...fullDone} />);
      expect(screen.queryByText(MSG_500)).not.toBeInTheDocument();
    });

    it('drops the latch when resetKey changes during next page fetch (c)', () => {
      const { rerender } = renderFailed();
      // 「더 보기」 중 탭을 바꾼다 — 새 쿼리(신선한 캐시)는 다른 dataUpdatedAt 으로 온다
      rerender(<Harness {...ok} infinite={inf({ resetKey: 'x', dataUpdatedAt: 9 })} data={[{ id: 9 }]} errorUpdatedAt={0} />);
      expect(screen.queryByText(MSG_500)).not.toBeInTheDocument();
    });

    it('latched 403 keeps forbidden banner without retry', () => {
      const { rerender } = renderFailed(forbidden());
      expect(screen.getByText(MSG_403)).toBeInTheDocument();
      rerender(<Harness {...nextDone} />);
      expect(screen.getByText(MSG_403)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    });

    it('latches full failure without a fetching render, keeps it after next page success', () => {
      // 응답이 빨라 「조회 중」 렌더 없이 곧바로 실패 렌더가 온다
      const { rerender } = render(<Harness {...ok} />);
      rerender(<Harness {...fullFailed()} />);
      expect(screen.getByText(MSG_500)).toBeInTheDocument();
      rerender(<Harness {...nextDone} />);
      expect(screen.getByText(MSG_500)).toBeInTheDocument();
    });

    it('plain list unchanged', () => {
      const plain = { isPending: false, isFetching: false, data: ROWS1, refetch: vi.fn() };
      const { rerender } = render(<Harness {...plain} isError error={new Error('x')} />);
      expect(screen.getByText(MSG_500)).toBeInTheDocument();
      rerender(<Harness {...plain} isError={false} error={null} />);
      expect(screen.queryByText(MSG_500)).not.toBeInTheDocument();
    });
  });
});
