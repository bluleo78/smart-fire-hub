/**
 * 파일을 올리는 사이 대화를 옮기면 보내지 않고 글·첨부를 입력창에 돌려주는지 (WD-1843).
 * 실제 AIProvider·AIChatPanel 을 그리고 서버 호출만 모킹한다.
 */
import { act, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiApi, streamAIChat } from '@/api/ai';
import { uploadFiles } from '@/api/files';
import { renderScreen } from '@/test/renderScreen';

import { AIChatPanel } from './AIChatPanel';
import { AIProvider, useAI } from './AIProvider';

vi.mock('@/api/ai', () => ({
  aiApi: { createSession: vi.fn(), cancelChat: vi.fn(), getSessionMessages: vi.fn(), getChatStatus: vi.fn() },
  streamAIChat: vi.fn(),
}));
vi.mock('@/api/files', () => ({ uploadFiles: vi.fn() }));

const uploaded = [{ id: 7, originalName: 'a.txt', mimeType: 'text/plain', fileSize: 1, fileCategory: 'TEXT' }];

/** 올리기를 붙잡아 끝나는 시점을 시험이 정한다. */
let finishUpload: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(aiApi.getSessionMessages).mockResolvedValue({ data: [] } as never);
  vi.mocked(aiApi.getChatStatus).mockResolvedValue({ data: { running: false } } as never);
  vi.mocked(streamAIChat).mockReturnValue(new AbortController());
  vi.mocked(uploadFiles).mockReturnValue(
    new Promise((resolve) => {
      finishUpload = () => resolve(uploaded as never);
    }),
  );
});

function SwitchButtons() {
  const { startNewSession, loadSession } = useAI();
  return (
    <>
      <button onClick={startNewSession}>새 대화</button>
      <button onClick={() => void loadSession('s2')}>다른 대화</button>
    </>
  );
}

const input = () => screen.getByRole('textbox', { name: '메시지 입력' });
const button = (name: string) => screen.getByRole('button', { name });

/** 첨부 a.txt 와 글을 넣고 보낸다. 올리기는 붙잡힌 채다. */
async function sendWithFile() {
  const { container, user } = renderScreen(
    <AIProvider>
      <SwitchButtons />
      <AIChatPanel showSessionSwitcher={false} />
    </AIProvider>,
  );
  const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  await user.upload(fileInput, new File(['a'], 'a.txt', { type: 'text/plain' }));
  await user.type(input(), '요약해줘');
  await user.click(button('메시지 전송'));
  expect(uploadFiles).toHaveBeenCalledTimes(1);
  return user;
}

describe('파일을 올리는 중 대화 전환 (WD-1843)', () => {
  it.each([['새 대화'], ['다른 대화']])('파일을 올리는 사이 %s로 옮기면 글과 첨부가 입력창에 돌아온다 (WD-1843)', async (target) => {
    const user = await sendWithFile();

    await user.click(button(target));
    await act(async () => finishUpload());

    expect(streamAIChat).not.toHaveBeenCalled();
    expect(input()).toHaveValue('요약해줘');
    expect(screen.getByText('a.txt')).toBeInTheDocument();
    expect(input()).toBeEnabled();
  });

  it('대화를 바꾸지 않으면 올린 파일과 함께 보내고 입력창이 빈다', async () => {
    await sendWithFile();

    await act(async () => finishUpload());

    expect(streamAIChat).toHaveBeenCalledTimes(1);
    expect(vi.mocked(streamAIChat).mock.calls[0].slice(0, 3)).toEqual(['요약해줘', null, [7]]);
    expect(input()).toHaveValue('');
    expect(screen.getByText('요약해줘')).toBeInTheDocument();
  });
});
