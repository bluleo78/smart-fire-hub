/**
 * AI 답변·업로드 중 로그아웃·전환 확인 창 (WD-1821).
 * 실제 AIProvider 를 그려, 요청(action)을 시작하기 전에 앱 확인 창으로 묻는지 검증한다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiApi, streamAIChat } from '@/api/ai';
import { uploadFiles } from '@/api/files';
import { unloadBlocked } from '@/test/screenAssertions';
import type { AIStreamEvent } from '@/types/ai';

import { resetGuardRegistryForTest, runGuardedAction } from '../../lib/unsaved-changes-guard-registry';
import { AIProvider, useAI } from './AIProvider';

vi.mock('@/api/ai', () => ({
  aiApi: { createSession: vi.fn(), cancelChat: vi.fn() },
  streamAIChat: vi.fn(),
}));
vi.mock('@/api/files', () => ({ uploadFiles: vi.fn() }));

/** streamAIChat 호출마다 이벤트 콜백을 붙잡아 답변이 끝나는 시점을 시험이 정한다. */
const streams: ((e: AIStreamEvent) => void)[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  streams.length = 0;
  vi.mocked(aiApi.createSession).mockResolvedValue({} as never);
  vi.mocked(streamAIChat).mockImplementation((_msg, _sessionId, _files, onEvent) => {
    streams.push(onEvent);
    return new AbortController();
  });
});

afterEach(() => resetGuardRegistryForTest());

function Buttons({ action }: { action: () => Promise<unknown> }) {
  const { sendMessage } = useAI();
  return (
    <>
      <button onClick={() => void sendMessage('긴 답을 해줘')}>보내기</button>
      <button onClick={() => void sendMessage('요약해줘', [new File(['a'], 'a.txt')])}>파일 보내기</button>
      <button onClick={() => runGuardedAction(action)}>로그아웃</button>
    </>
  );
}

function setup(action: () => Promise<unknown>) {
  const user = userEvent.setup();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AIProvider>
          <Buttons action={action} />
        </AIProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return user;
}

const dialog = () => screen.queryByRole('alertdialog', { name: 'AI 답변 진행 중' });
const button = (name: string) => screen.getByRole('button', { name });

describe('AI 답변·업로드 중 로그아웃·전환 확인 (WD-1821)', () => {
  it('답변 중 동작은 먼저 묻고, 취소하면 실행하지 않고 답변·브라우저 확인이 그대로다', async () => {
    const action = vi.fn(async () => {});
    const user = setup(action);
    await user.click(button('보내기'));

    await user.click(button('로그아웃'));
    expect(dialog()).toHaveTextContent('AI 답변을 받거나 파일을 올리는 중입니다. 지금 이탈하면 이 화면에서 답변을 더 받을 수 없고, 올리던 파일은 전송되지 않을 수 있습니다. 이탈하시겠습니까?');

    await user.click(button('취소'));
    expect(dialog()).not.toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();
    expect(unloadBlocked()).toBe(true);

    await user.click(button('로그아웃'));
    expect(dialog()).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(dialog()).not.toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();
  });

  it('이탈하면 한 번 실행하고 그동안 브라우저 확인이 걸리지 않는다', async () => {
    // 끝나지 않는 동작 = 하드 이동을 기다리는 로그아웃
    const action = vi.fn(() => new Promise<void>(() => {}));
    const user = setup(action);
    await user.click(button('보내기'));
    await user.click(button('로그아웃'));

    // 창이 닫히는 동안 버튼이 남아 있는 실제 화면처럼 같은 버튼을 이어 누른다
    const leave = button('이탈');
    act(() => {
      leave.click();
      leave.click();
    });

    expect(action).toHaveBeenCalledTimes(1);
    expect(dialog()).not.toBeInTheDocument();
    expect(unloadBlocked()).toBe(false);
  });

  it('확인 창이 떠 있는 동안 답변이 끝나도 창이 남고 이탈하면 실행한다', async () => {
    const action = vi.fn(async () => {});
    const user = setup(action);
    await user.click(button('보내기'));
    await user.click(button('로그아웃'));

    act(() => streams[0]({ type: 'done', inputTokens: 1 }));
    expect(dialog()).toBeInTheDocument();

    await user.click(button('이탈'));
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('파일을 올리는 중에도 묻고, 업로드가 끝나 답변으로 넘어가도 창이 남아 이탈하면 실행한다', async () => {
    let finishUpload: () => void = () => {};
    vi.mocked(uploadFiles).mockReturnValue(new Promise((resolve) => { finishUpload = () => resolve([]); }));
    const action = vi.fn(async () => {});
    const user = setup(action);
    await user.click(button('파일 보내기'));
    expect(streams).toHaveLength(0); // 아직 업로드 중이다

    await user.click(button('로그아웃'));
    expect(dialog()).toBeInTheDocument();
    await act(async () => finishUpload());
    expect(streams).toHaveLength(1);
    expect(dialog()).toBeInTheDocument();

    await user.click(button('이탈'));
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('답변 중이 아니면 묻지 않고 바로 실행한다', async () => {
    const action = vi.fn(async () => {});
    const user = setup(action);

    await user.click(button('로그아웃'));

    expect(dialog()).not.toBeInTheDocument();
    expect(action).toHaveBeenCalledTimes(1);
  });
});
