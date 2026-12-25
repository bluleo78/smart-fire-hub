/**
 * retryableLazy 단위 테스트 (WD-2007) — 오프라인에서는 import 를 시작하지 않고, reset 뒤 다시 받는다
 */
import { render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChunkLoadBoundary } from '../components/ChunkLoadBoundary';
import { OfflineChunkError } from './chunk-load-error';
import { resetRetryableLazyForTest, type RetryableLazy, retryableLazy } from './retryable-lazy';

const Content = () => <div>내용</div>;

/** 지금의 lazy 를 경계 안에 그린다 — AppLayout 이 쓰는 모양 */
function renderLazy({ Component }: RetryableLazy, onChunkError: (error: unknown) => void = () => undefined) {
  return render(
    <ChunkLoadBoundary onChunkError={onChunkError}>
      <Suspense fallback={<div>받는 중</div>}>
        <Component />
      </Suspense>
    </ChunkLoadBoundary>,
  );
}

describe('retryableLazy (WD-2007)', () => {
  let onLine = true;

  beforeEach(() => {
    onLine = true;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onLine);
    // React 가 잡힌 오류를 콘솔에 찍는 것은 이 시험의 관심이 아니다
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('오프라인이면 load 를 부르지 않고 OfflineChunkError 로 실패한다', async () => {
    onLine = false;
    const load = vi.fn(() => Promise.resolve({ default: Content }));
    const r = retryableLazy(load);
    const onChunkError = vi.fn();
    renderLazy(r, onChunkError);

    await waitFor(() => expect(onChunkError).toHaveBeenCalledTimes(1));
    expect(onChunkError.mock.calls[0][0]).toBeInstanceOf(OfflineChunkError);
    expect(load).not.toHaveBeenCalled();
    expect(r.isLoaded()).toBe(false);
  });

  it('오프라인 실패 뒤 reset 하고 연결되면 새로 마운트할 때 내용이 보인다', async () => {
    onLine = false;
    const load = vi.fn(() => Promise.resolve({ default: Content }));
    const r = retryableLazy(load);
    const onChunkError = vi.fn();
    const first = renderLazy(r, onChunkError);
    await waitFor(() => expect(onChunkError).toHaveBeenCalled());
    first.unmount();

    r.reset();
    onLine = true;
    renderLazy(r);

    expect(await screen.findByText('내용')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
    expect(r.isLoaded()).toBe(true);
  });

  it('load 가 거절되면 isLoaded 는 false 고, reset 뒤 새로 그리면 load 를 다시 부른다', async () => {
    const load = vi
      .fn(() => Promise.resolve({ default: Content }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'));
    const r = retryableLazy(load);
    const onChunkError = vi.fn();
    const first = renderLazy(r, onChunkError);
    await waitFor(() => expect(onChunkError).toHaveBeenCalled());
    expect(r.isLoaded()).toBe(false);
    first.unmount();

    r.reset();
    renderLazy(r);

    expect(await screen.findByText('내용')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('resetRetryableLazyForTest 는 받아 둔 것을 모두 받기 전으로 되돌린다', async () => {
    const r = retryableLazy(() => Promise.resolve({ default: Content }));
    renderLazy(r);
    await screen.findByText('내용');
    expect(r.isLoaded()).toBe(true);

    resetRetryableLazyForTest();

    expect(r.isLoaded()).toBe(false);
  });

  it('reset 전에 시작한 받기가 늦게 끝나도 isLoaded 는 false 다', async () => {
    let finish: (module: { default: typeof Content }) => void = () => undefined;
    const r = retryableLazy(() => new Promise((resolve) => (finish = resolve)));
    renderLazy(r);

    r.reset();
    finish({ default: Content });

    // 옛 받기가 끝까지 처리된 뒤에 본다
    expect(await screen.findByText('내용')).toBeInTheDocument();
    expect(r.isLoaded()).toBe(false);
  });

  it('reset 전에는 Component 가 같은 참조고, reset 하면 새 lazy 로 갈고 isLoaded 는 false', async () => {
    const r = retryableLazy(() => Promise.resolve({ default: Content }));
    const before = r.Component;
    const view = renderLazy(r);
    expect(await screen.findByText('내용')).toBeInTheDocument();
    view.unmount();
    renderLazy(r);
    expect(r.Component).toBe(before);

    r.reset();
    expect(r.Component).not.toBe(before);
    expect(r.isLoaded()).toBe(false);
  });
});
