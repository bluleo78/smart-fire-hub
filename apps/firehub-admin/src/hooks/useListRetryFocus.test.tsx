/**
 * useListRetryFocus 단위 테스트 (WD-1351, 출처 web WD-987)
 *
 * 「다시 시도」 를 누르면 표로 초점을 옮기고, 재조회가 다시 실패했을 때만(사용자가 그 사이 초점을 옮기지 않았다면)
 * 버튼으로 되돌리는지, 표 mousedown 에서 tabindex 를 언제 떼는지 확인한다.
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { StrictMode } from 'react';
import { createPortal } from 'react-dom';
import { describe, expect, it, vi } from 'vitest';

import { useListRetryFocus } from './useListRetryFocus';

interface Props {
  isPending: boolean;
  isPlaceholderData?: boolean;
  hasRows: boolean;
  isError: boolean;
  isFetching: boolean;
  error: unknown;
  refetch: () => unknown;
}

// 훅을 표·버튼·바깥 입력에 연결하는 시험용 컴포넌트 — 실제 페이지처럼 tableProps·retryAction 을 그대로 펼쳐 단다
// rowKey 를 바꾸면 버튼을 감싼 요소가 다시 마운트된다(부모가 오류 행을 새로 그리는 경우 시늉)
function Harness({ rowKey = 'a', ...props }: Props & { rowKey?: string }) {
  const { tableProps, retryAction, staleBanner } = useListRetryFocus(props);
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
  hasRows: false,
  error: new Error('x'),
  refetch,
});
// 재조회 중 — 쿼리가 pending 이고 실패 상태가 아니다(버튼 없음)
const PENDING = { isPending: true, isError: false, isFetching: true, error: null } as const;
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

  it('재조회가 다시 실패(isPending true→false, 보일 행이 없는 non-403 실패)하면 버튼으로 초점', () => {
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
    rerender(<Harness {...p} isError={false} error={null} />);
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
  // — 창 포커스 refetch 는 앱(main.tsx)에서 꺼져 있어 해당하지 않는다 (WD-1005)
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
    rerender(<Harness {...p} isError={false} error={null} />);
    await flushMicrotasks();
    const table = screen.getByRole('table');
    expect(document.activeElement).toBe(table);
    // 재조회를 기다리는 표시가 없으므로, 나중에 실패로 바뀌어도 버튼으로 옮기지 않는다
    rerender(<Harness {...p} error={new Error('later')} />);
    expect(document.activeElement).toBe(table);
  });

  // 버튼이 사라진 뒤 초점이 body 에 떨어져도 표로 옮긴다 (admin 셸 main 에는 id 가 없어 body 기준만 본다)
  it('저절로 재조회돼 버튼이 사라진 뒤 초점이 body 에 떨어지면 표로 초점', async () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} />);
    screen.getByRole('button', { name: '다시 시도' }).focus();
    rerender(<Harness {...p} {...PENDING} />);
    expect(document.activeElement).toBe(document.body);
    await flushMicrotasks();
    const table = screen.getByRole('table');
    expect(document.activeElement).toBe(table);
    expect(table.getAttribute('tabindex')).toBe('-1');
  });

  // 리뷰 후속(PR #1218 ②): 화면이 준 className 이 포커스 링을 덮지 않고 합쳐진다
  it('tableClassName 은 포커스 링 className 과 합쳐진다', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), tableClassName: 'min-w-[600px]' }));
    expect(result.current.tableProps.className).toContain('focus-visible:outline-ring');
    expect(result.current.tableProps.className).toContain('min-w-[600px]');
  });

  it('isPlaceholderData 여도 흐림·aria-busy 를 주지 않고 bodyProps 를 돌려주지 않는다 (WD-1351)', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), isPlaceholderData: true }));
    expect(result.current.tableProps.className).not.toContain('opacity-60');
    expect('aria-busy' in result.current.tableProps).toBe(false);
    expect('bodyProps' in result.current).toBe(false);
  });

  it('hasRows=false 이고 오류면 showRetry (WD-1351)', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), hasRows: false }));
    expect(result.current.showRetry).toBe(true);
    expect(result.current.retryAction).toBeDefined();
  });

  it('hasRows=true 이고 오류면 showRetry 아님 (WD-1351)', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), hasRows: true }));
    expect(result.current.showRetry).toBe(false);
  });

  it('hasRows=false 여도 403 이면 showRetry 아님 (WD-1351)', () => {
    const { result } = renderHook(() =>
      useListRetryFocus({ ...failed(), error: forbidden(), hasRows: false }),
    );
    expect(result.current.showRetry).toBe(false);
  });

  // 리뷰 후속: keepPreviousData 목록은 재조회 중 placeholder 로 isPending 이 false 여도 pending 으로 봐야 재실패 때 초점이 돌아온다
  it('isPlaceholderData 로 pending 처리돼 재실패하면 버튼으로 초점', () => {
    const p = failed();
    const { rerender } = render(<Harness {...p} isPlaceholderData />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    rerender(<Harness {...p} isPending={false} isFetching isError={false} error={null} isPlaceholderData />);
    rerender(<Harness {...p} error={new Error('y')} isPlaceholderData={false} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 시도' }));
  });

  it('403 이면 showRetry 가 false 이고 retryAction 이 없다', () => {
    const { result } = renderHook(() => useListRetryFocus({ ...failed(), error: forbidden() }));
    expect(result.current.showRetry).toBe(false);
    expect(result.current.retryAction).toBeUndefined();
  });

  describe('낡은 목록 배너 (WD-1393)', () => {
    // 행이 보이는 채 재조회가 실패한 상태
    const stale = (error: unknown): Props => ({ ...failed(), hasRows: true, error });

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
});
