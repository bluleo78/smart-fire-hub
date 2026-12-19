// 종료 순서 테스트 — 드라이버는 진행 중인 요청이 끝난 뒤(server.close 콜백)에만 닫는다(WD-1634 리뷰 후속).
import { describe, expect, it, vi } from 'vitest';
import { createShutdown } from './shutdown.js';

function setup(closeDriver = vi.fn().mockResolvedValue(undefined)) {
  let drained: (() => void) | undefined;
  const server = { close: vi.fn((cb: () => void) => { drained = cb; }) };
  const warmupAbort = new AbortController();
  const exit = vi.fn();
  const setTimer = vi.fn();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const shutdown = createShutdown({ warmupAbort, server, closeDriver, exit, setTimer, forceExitMs: 5000 });
  return { shutdown, server, warmupAbort, exit, setTimer, closeDriver, drain: () => drained?.() };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('createShutdown', () => {
  it('워밍업은 바로 멈추지만, 요청이 끝나기 전에는 드라이버를 닫지 않는다', () => {
    const s = setup();
    s.shutdown('SIGTERM');
    expect(s.warmupAbort.signal.aborted).toBe(true);
    expect(s.server.close).toHaveBeenCalledTimes(1);
    expect(s.closeDriver).not.toHaveBeenCalled();
    expect(s.exit).not.toHaveBeenCalled();
  });

  it('요청이 다 끝나면(server.close 콜백) 드라이버를 닫고 0 으로 끝낸다', async () => {
    const s = setup();
    s.shutdown('SIGTERM');
    s.drain();
    expect(s.closeDriver).toHaveBeenCalledTimes(1);
    await flush();
    expect(s.exit).toHaveBeenCalledWith(0);
  });

  it('드라이버 닫기가 실패해도 0 으로 끝낸다', async () => {
    const s = setup(vi.fn().mockRejectedValue(new Error('boom')));
    s.shutdown('SIGINT');
    s.drain();
    await flush();
    expect(s.exit).toHaveBeenCalledWith(0);
  });

  it('끝나지 않으면 강제 종료 타이머(5초)가 1 로 끝낸다', () => {
    const s = setup();
    s.shutdown('SIGTERM');
    expect(s.setTimer).toHaveBeenCalledWith(expect.any(Function), 5000);
    (s.setTimer.mock.calls[0][0] as () => void)();
    expect(s.exit).toHaveBeenCalledWith(1);
  });
});
