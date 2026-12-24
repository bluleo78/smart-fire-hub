/**
 * LoadMoreFailure — 「더 보기」 실패 안내의 문구·역할·버튼, 재낭독, 버튼이 사라질 때의 초점 시험 (WD-1878).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { describe, expect, it, vi } from 'vitest';

import { LoadMoreFailure } from './load-more-failure';

const RETRY_MESSAGE = '다음 목록을 불러오지 못했습니다. 다시 시도하세요.';
const FORBIDDEN_MESSAGE = '리포트 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';

/** 서버 응답이 있는 axios 오류 */
const httpError = (status: number, message = 'boom') =>
  new AxiosError(message, 'ERR_BAD_RESPONSE', undefined, undefined, { status, data: { message } } as AxiosResponse);

const view = (error: unknown, props: { announceKey?: number; pending?: boolean } = {}) => (
  <>
    <LoadMoreFailure
      error={error}
      noun="리포트"
      announceKey={props.announceKey ?? 1}
      pending={props.pending}
      onRetry={() => {}}
    />
    <button type="button">다른 곳</button>
  </>
);

const box = () => document.querySelector<HTMLElement>('[data-load-failure]')!;
const retry = () => screen.queryByRole('button', { name: '다시 시도' });
/** 낭독 지연 뒤 낭독되는 문구 노드를 기다려 돌려준다 */
async function announced(text: string) {
  await waitFor(() => expect(screen.getByText(text)).not.toHaveAttribute('aria-hidden'));
  return screen.getByText(text);
}

describe('LoadMoreFailure (WD-1878)', () => {
  it.each([
    ['500', httpError(500)],
    ['응답 없는 네트워크 오류', new AxiosError('Network Error', 'ERR_NETWORK')],
  ])('%s 이면 재시도 문구와 「다시 시도」가 보인다', (_, error) => {
    render(view(error));
    expect(screen.getByRole('alert')).toHaveTextContent(RETRY_MESSAGE);
    expect(retry()).toBeInTheDocument();
    // 상자가 초점을 받을 수 있으면 Safari 는 마우스로 누른 버튼 대신 상자에 초점을 준다 — 버튼이 있을 때는 두지 않는다
    expect(box()).not.toHaveAttribute('tabindex');
  });

  it('403 이면 권한 안내만 보인다', () => {
    render(view(httpError(403)));
    expect(screen.getByRole('status')).toHaveTextContent(FORBIDDEN_MESSAGE);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(retry()).not.toBeInTheDocument();
  });

  it('400 이면 서버 사유만 보인다', () => {
    render(view(httpError(400, '조회 범위가 잘못되었습니다.')));
    expect(screen.getByRole('alert')).toHaveTextContent('조회 범위가 잘못되었습니다.');
    expect(retry()).not.toBeInTheDocument();
  });

  it('announceKey 가 바뀌면 같은 문구도 새 노드로 다시 낭독되고, pending 만 바뀌면 그대로다', async () => {
    const error = httpError(500);
    const { rerender } = render(view(error));
    const first = await announced(RETRY_MESSAGE);

    rerender(view(error, { pending: true }));
    expect(screen.getByText(RETRY_MESSAGE)).toBe(first);

    rerender(view(error, { announceKey: 2 }));
    expect(screen.getByText(RETRY_MESSAGE)).not.toBe(first);
  });

  it('「다시 시도」 뒤 403 으로 바뀌면 초점이 안내 상자로 간다', () => {
    const { rerender } = render(view(httpError(500)));
    retry()!.focus();
    fireEvent.click(retry()!);
    const focus = vi.spyOn(box(), 'focus');

    rerender(view(httpError(403), { announceKey: 2 }));

    expect(box()).toHaveAttribute('tabindex', '-1');
    expect(box()).toHaveFocus();
    // 기다리는 사이 스크롤한 자리를 지킨다
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  });

  it('버튼에 초점 없이 누른 뒤 403 으로 바뀌어도 초점을 옮기지 않는다', () => {
    const { rerender } = render(view(httpError(500)));
    // fireEvent.click 은 초점을 주지 않는다 — 마우스로 눌러도 버튼이 초점을 받지 않는 브라우저(Safari 등)와 같다
    fireEvent.click(retry()!);

    rerender(view(httpError(403), { announceKey: 2 }));

    expect(document.body).toHaveFocus();
  });

  it('「다시 시도」 뒤 다른 곳으로 옮긴 초점은 빼앗지 않는다', () => {
    const { rerender } = render(view(httpError(500)));
    retry()!.focus();
    fireEvent.click(retry()!);
    const other = screen.getByRole('button', { name: '다른 곳' });
    other.focus();

    rerender(view(httpError(403), { announceKey: 2 }));

    expect(other).toHaveFocus();
  });
});
