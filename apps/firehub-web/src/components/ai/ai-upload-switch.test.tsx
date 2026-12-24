/**
 * 파일을 올리는 사이 대화를 옮기면 보내지 않고 글·첨부를 입력창에 돌려주는지 (WD-1843).
 * 실제 AIProvider·AIChatPanel 을 그리고 서버 호출만 모킹한다.
 */
import { act, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

/** 올리기를 붙잡아 끝나는 시점을 시험이 정한다. 신호가 끊기면 axios 처럼 거절한다. */
let finishUpload: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(aiApi.getSessionMessages).mockResolvedValue({ data: [] } as never);
  vi.mocked(aiApi.getChatStatus).mockResolvedValue({ data: { running: false } } as never);
  vi.mocked(streamAIChat).mockReturnValue(new AbortController());
  vi.mocked(uploadFiles).mockImplementation((_files, signal) =>
    new Promise((resolve, reject) => {
      finishUpload = () => resolve(uploaded as never);
      signal?.addEventListener('abort', () => reject(new Error('canceled')));
    }),
  );
});

afterEach(() => vi.restoreAllMocks());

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
  it.each([['새 대화'], ['다른 대화']])('파일을 올리는 사이 %s로 옮기면 올리기를 끊고 글과 첨부가 바로 돌아온다 (WD-1843)', async (target) => {
    const info = vi.spyOn(toast, 'info');
    const error = vi.spyOn(toast, 'error');
    const user = await sendWithFile();

    await user.click(button(target));

    // 올리기가 끝나기를 기다리지 않는다. 끊은 것은 실패가 아니라 대화가 바뀐 것으로 알린다
    expect(info).toHaveBeenCalledExactlyOnceWith('대화가 바뀌어 보내지 않았습니다. 다시 보내 주세요.');
    expect(error).not.toHaveBeenCalled();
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

  it('올리기 요청은 신호로 끊긴다 (WD-1843)', async () => {
    const { uploadFiles: actual } = await vi.importActual<typeof import('@/api/files')>('@/api/files');
    await expect(actual([new File(['a'], 'a.txt')], AbortSignal.abort())).rejects.toMatchObject({ code: 'ERR_CANCELED' });
  });

  it('이름이 같은 이미지 둘은 올린 순서대로 각자의 미리보기를 보인다 (WD-1843)', async () => {
    const [red, blue] = ['red', 'blue'].map((body) => new File([body], '사진.png', { type: 'image/png' }));
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => (blob === red ? 'blob:red' : 'blob:blue'));
    vi.mocked(uploadFiles).mockResolvedValue(
      [7, 8].map((id) => ({ id, originalName: '사진.png', mimeType: 'image/png', fileSize: 1, fileCategory: 'IMAGE' })) as never,
    );
    const { container, user } = renderScreen(
      <AIProvider>
        <AIChatPanel showSessionSwitcher={false} />
      </AIProvider>,
    );
    await user.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, [red, blue]);
    await user.type(input(), '비교해줘');
    await user.click(button('메시지 전송'));

    await waitFor(() => expect(streamAIChat).toHaveBeenCalledTimes(1));
    // 답변이 끝나야 질문이 첨부와 함께 목록에 붙는다
    const onEvent = vi.mocked(streamAIChat).mock.calls[0].find((arg) => typeof arg === 'function') as (e: object) => void;
    act(() => onEvent({ type: 'done', inputTokens: 1 }));
    expect(screen.getAllByAltText('사진.png').map((img) => img.getAttribute('src'))).toEqual(['blob:red', 'blob:blue']);
  });
});
