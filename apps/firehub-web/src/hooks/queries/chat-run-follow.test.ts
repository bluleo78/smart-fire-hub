/**
 * 끊긴 AI 챗 실행의 상태 조회기와 이번 답변 자리 계산 (WD-1876).
 */
import { AxiosError } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiApi } from '@/api/ai';
import type { AIMessage, AIRunStatus } from '@/types/ai';

import { activeReplyStart, followChatRun, RUN_POLL_MS } from './chat-run-follow';

vi.mock('@/api/ai', () => ({ aiApi: { getChatStatus: vi.fn() } }));

const getStatus = vi.mocked(aiApi.getChatStatus);
const answer = (status: AIRunStatus) => Promise.resolve({ data: status } as never);
const httpError = (status: number) =>
  new AxiosError('실패', 'ERR', undefined, undefined, { status, data: {} } as never);

/** 가짜 시계를 밀고 그사이 생긴 약속을 모두 처리한다 */
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

let stops: (() => void)[] = [];
function follow(onFinished: (s: AIRunStatus) => Promise<void> = () => Promise.resolve()) {
  const handlers = { onRunning: vi.fn(), onFinished: vi.fn(onFinished) };
  const handle = followChatRun('s1', handlers);
  stops.push(handle.stop);
  return { ...handlers, stop: handle.stop };
}

beforeEach(() => {
  vi.useFakeTimers();
  getStatus.mockReset();
  getStatus.mockImplementation(() => answer({ status: 'running' }));
});

afterEach(() => {
  stops.forEach(stop => stop());
  stops = [];
  delete (document as { visibilityState?: unknown }).visibilityState;
  vi.useRealTimers();
});

describe('followChatRun (WD-1876)', () => {
  it('바로 한 번 묻고 응답 뒤 5초마다 묻는다', async () => {
    const run = follow();
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(getStatus).toHaveBeenCalledWith('s1', expect.any(AbortSignal));
    await tick();
    expect(run.onRunning).toHaveBeenCalledWith({ status: 'running' });
    await tick(RUN_POLL_MS - 1);
    expect(getStatus).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(getStatus).toHaveBeenCalledTimes(2);
  });

  it('응답이 오기 전에는 겹쳐 묻지 않는다', async () => {
    getStatus.mockImplementation(() => new Promise(() => {}));
    follow();
    await tick(RUN_POLL_MS * 3);
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['네트워크 오류', new AxiosError('Network Error')],
    ['500', httpError(500)],
    ['502', httpError(502)],
    ['429', httpError(429)],
    ['408', httpError(408)],
    ['401', httpError(401)],
  ])('%s 면 끝으로 보지 않고 계속 묻는다', async (_label, error) => {
    getStatus.mockImplementation(() => Promise.reject(error));
    const run = follow();
    await tick(RUN_POLL_MS * 2);
    expect(getStatus).toHaveBeenCalledTimes(3);
    expect(run.onFinished).not.toHaveBeenCalled();
  });

  it('삼킨 실패는 콘솔에 남긴다 — 처리 코드의 결함도 흔적이 있어야 한다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = new TypeError('결함');
    getStatus.mockImplementation(() => answer({ status: 'succeeded' }));
    follow(() => Promise.reject(error));
    await tick();
    expect(warn).toHaveBeenCalledWith(expect.any(String), error);
    warn.mockRestore();
  });

  it.each([403, 404])('%i 는 확인 불가(unknown)로 끝낸다', async (code) => {
    getStatus.mockImplementation(() => Promise.reject(httpError(code)));
    const run = follow();
    await tick(RUN_POLL_MS * 2);
    expect(run.onFinished).toHaveBeenCalledExactlyOnceWith({ status: 'unknown' });
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it('끝 상태를 받으면 한 번 알리고 더 묻지 않는다', async () => {
    getStatus.mockImplementation(() => answer({ status: 'succeeded' }));
    const run = follow();
    await tick(RUN_POLL_MS * 2);
    window.dispatchEvent(new Event('online'));
    await tick();
    expect(run.onFinished).toHaveBeenCalledExactlyOnceWith({ status: 'succeeded' });
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['online', () => window.dispatchEvent(new Event('online'))],
    ['visibilitychange(visible)', () => setVisibility('visible')],
  ])('%s 면 묻던 요청을 버리고 바로 묻는다', async (_label, wake) => {
    let lateAnswer!: (v: unknown) => void;
    getStatus.mockImplementationOnce(() => new Promise(resolve => { lateAnswer = resolve; }) as never);
    const run = follow();
    wake();
    expect(getStatus).toHaveBeenCalledTimes(2);
    expect(getStatus.mock.calls[0][1]?.aborted).toBe(true);
    lateAnswer({ data: { status: 'succeeded' } });
    await tick();
    expect(run.onFinished).not.toHaveBeenCalled();
    await tick(RUN_POLL_MS);
    expect(getStatus).toHaveBeenCalledTimes(3);
  });

  it('화면이 숨겨질 때는 묻지 않는다', async () => {
    follow();
    await tick();
    setVisibility('hidden');
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it('onFinished 가 실패하면 5초 뒤 다시 묻고, 처리 중에는 깨워도 겹치지 않는다', async () => {
    getStatus.mockImplementation(() => answer({ status: 'succeeded' }));
    let fail!: () => void;
    const run = follow(() => new Promise<void>((_resolve, reject) => { fail = () => reject(new Error('기록 실패')); }));
    await tick();
    window.dispatchEvent(new Event('online'));
    await tick();
    expect(getStatus).toHaveBeenCalledTimes(1);
    fail();
    await tick(RUN_POLL_MS);
    expect(getStatus).toHaveBeenCalledTimes(2);
    expect(run.onFinished).toHaveBeenCalledTimes(2);
  });

  it('stop 뒤에는 묻지도 부르지도 않고 리스너를 뗀다', async () => {
    let lateAnswer!: (v: unknown) => void;
    getStatus.mockImplementationOnce(() => new Promise(resolve => { lateAnswer = resolve; }) as never);
    const removeWindow = vi.spyOn(window, 'removeEventListener');
    const removeDocument = vi.spyOn(document, 'removeEventListener');
    const run = follow();
    run.stop();
    lateAnswer({ data: { status: 'succeeded' } });
    window.dispatchEvent(new Event('online'));
    await tick(RUN_POLL_MS * 2);
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(run.onRunning).not.toHaveBeenCalled();
    expect(run.onFinished).not.toHaveBeenCalled();
    expect(removeWindow).toHaveBeenCalledWith('online', expect.any(Function));
    expect(removeDocument).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    removeWindow.mockRestore();
    removeDocument.mockRestore();
  });
});

describe('activeReplyStart (WD-1876)', () => {
  const message = (role: AIMessage['role'], timestamp: string): AIMessage => ({ id: timestamp, role, content: '', timestamp });
  const messages = [
    message('user', '2026-01-01T00:00:00.000Z'),
    message('assistant', '2026-01-01T00:00:05.000Z'),
    message('user', '2026-01-01T00:01:00.000Z'),
    message('assistant', '2026-01-01T00:01:05.000Z'),
  ];

  it('시작 시각이 없으면 마지막 질문 다음이다', () => {
    expect(activeReplyStart(messages, { pendingUserMessage: false })).toBe(3);
  });

  it('질문이 아직 확정 전이면 목록 끝이다', () => {
    expect(activeReplyStart(messages, { pendingUserMessage: true })).toBe(4);
  });

  it('시작 시각이 있으면 그 1초 전 이후의 첫 글이고, 없으면 목록 끝이다', () => {
    expect(activeReplyStart(messages, { pendingUserMessage: false, replyStartedAt: '2026-01-01T00:01:00.900Z' })).toBe(2);
    expect(activeReplyStart(messages, { pendingUserMessage: false, replyStartedAt: '2026-01-01T00:02:00.000Z' })).toBe(4);
  });
});
