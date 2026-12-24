// @vitest-environment jsdom
// WD-1426: tabindex=-1 인 main 의 초점 유지·이동을 단언하는데 happy-dom 의 focus() 는 tabindex 를 따지지 않아 회귀를 못 잡으므로 jsdom 으로 고정한다.
/**
 * ChatInput 열림 포커스 단위 테스트 (WD-579)
 *
 * 패널 열림 여부(focusOnOpen)가 false→true 로 바뀔 때 입력창에 포커스하는 동작을 검증한다.
 * 스트리밍 SSE 를 E2E 로 붙잡아 두기 어려워 disabled→enabled 전환·가드는 여기서 다룬다.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RefObject } from 'react';
import { StrictMode } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_CHAT_MESSAGE_LENGTH } from '../../lib/ai-chat-limits';
import { MAIN_CONTENT_ID } from '../../lib/focus-lost';
import { type ChatInputStore, createChatInputStore } from './chat-input-store';
import { ChatInput } from './ChatInput';

/** 실제 AIChatPanel 처럼 data-ai-chat-panel 경계 안에 ChatInput 을 둔다 */
function Panel(props: {
  focusOnOpen?: boolean;
  isStreaming?: boolean;
  focusOriginRef?: RefObject<Element | null>;
  draftStore?: ChatInputStore;
}) {
  return (
    <div>
      <input aria-label="바깥 입력" />
      <div data-ai-chat-panel>
        <button type="button">패널 안 버튼</button>
        <ChatInput onSend={vi.fn()} {...props} />
      </div>
    </div>
  );
}

const textarea = () => screen.getByPlaceholderText('메시지를 입력하세요...');

afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur();
});

describe('ChatInput focusOnOpen (WD-579)', () => {
  it('닫힌 상태(focusOnOpen=false)로 마운트되면 포커스하지 않는다(닫힌 채 마운트되는 사이드 패널)', () => {
    render(<Panel focusOnOpen={false} />);
    expect(textarea()).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });

  it('열린 상태로 마운트되면 포커스한다(fullscreen 처럼 열리며 마운트)', () => {
    render(<Panel focusOnOpen />);
    expect(textarea()).toHaveFocus();
  });

  it('열릴 때마다 포커스하고, preventScroll 로 호출한다', () => {
    const { rerender } = render(<Panel focusOnOpen={false} />);
    const spy = vi.spyOn(HTMLTextAreaElement.prototype, 'focus');
    rerender(<Panel focusOnOpen />);
    expect(textarea()).toHaveFocus();
    expect(spy).toHaveBeenLastCalledWith({ preventScroll: true });

    // 같은 값의 재렌더는 새 요청이 아니다 — 패널 안 다른 컨트롤에서 포커스를 끌어오지 않는다.
    screen.getByRole('button', { name: '패널 안 버튼' }).focus();
    rerender(<Panel focusOnOpen />);
    expect(screen.getByRole('button', { name: '패널 안 버튼' })).toHaveFocus();

    // 닫았다가 다시 열면 → 다시 포커스.
    screen.getByRole('button', { name: '패널 안 버튼' }).focus();
    rerender(<Panel focusOnOpen={false} />);
    rerender(<Panel focusOnOpen />);
    expect(textarea()).toHaveFocus();
    spy.mockRestore();
  });

  it('스트리밍 중(disabled) 요청은 대기했다가 스트리밍이 끝나면 포커스한다', () => {
    const { rerender } = render(<Panel focusOnOpen={false} isStreaming />);
    rerender(<Panel focusOnOpen isStreaming />);
    expect(textarea()).toBeDisabled();
    expect(textarea()).not.toHaveFocus();

    rerender(<Panel focusOnOpen isStreaming={false} />);
    expect(textarea()).toHaveFocus();
  });

  it('대기 중 사용자가 패널 밖으로 포커스를 옮겼으면 빼앗지 않고 대기만 해제한다', () => {
    const { rerender } = render(<Panel focusOnOpen isStreaming />);
    const outside = screen.getByRole('textbox', { name: '바깥 입력' });
    outside.focus();

    rerender(<Panel focusOnOpen isStreaming={false} />);
    expect(outside).toHaveFocus();

    // 대기는 해제됐으므로 이후 스트리밍이 다시 시작·종료되어도 포커스를 끌어오지 않는다.
    rerender(<Panel focusOnOpen isStreaming />);
    (document.activeElement as HTMLElement | null)?.blur();
    rerender(<Panel focusOnOpen isStreaming={false} />);
    expect(textarea()).not.toHaveFocus();
  });

  it('초점이 body 면 활성화될 때 입력창으로 옮긴다', () => {
    const { rerender } = render(<Panel focusOnOpen isStreaming />);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.body).toHaveFocus();
    rerender(<Panel focusOnOpen isStreaming={false} />);
    expect(textarea()).toHaveFocus();
  });

  /** 건너뛰기 뒤처럼 main(tabindex=-1)을 공유 jsdom 문서에 붙이고, 단언이 실패해도 남지 않게 지운다 */
  function withMain(run: (main: HTMLElement) => void) {
    const main = document.createElement('main');
    main.id = MAIN_CONTENT_ID;
    main.tabIndex = -1;
    document.body.appendChild(main);
    try {
      run(main);
    } finally {
      main.remove();
    }
  }

  it('대기 중 초점이 본문 main 으로 옮겨지면 활성화돼도 빼앗지 않는다 (WD-1039)', () => {
    withMain((main) => {
      // 열던 자리는 다른 버튼이다
      const originRef: RefObject<Element | null> = { current: null };
      const { rerender } = render(<Panel focusOnOpen isStreaming focusOriginRef={originRef} />);
      originRef.current = screen.getByRole('button', { name: '패널 안 버튼' });
      main.focus();
      expect(main).toHaveFocus();
      rerender(<Panel focusOnOpen isStreaming={false} focusOriginRef={originRef} />);
      expect(main).toHaveFocus();
    });
  });

  it('열던 자리가 main 이면 활성화될 때 입력창으로 옮긴다 (WD-1039)', () => {
    withMain((main) => {
      const originRef: RefObject<Element | null> = { current: main };
      const { rerender } = render(<Panel focusOnOpen isStreaming focusOriginRef={originRef} />);
      main.focus();
      expect(main).toHaveFocus();
      rerender(<Panel focusOnOpen isStreaming={false} focusOriginRef={originRef} />);
      expect(textarea()).toHaveFocus();
    });
  });

  it('열던 순간의 자리(패널 밖, 예: AI 상태 칩)에 포커스가 그대로 있으면 입력창으로 옮긴다', () => {
    const originRef: RefObject<Element | null> = { current: null };
    const { rerender } = render(<Panel focusOnOpen={false} focusOriginRef={originRef} />);
    const outside = screen.getByRole('textbox', { name: '바깥 입력' });
    outside.focus();
    // 프로바이더가 열림 커밋에서 기록하는 값을 흉내 낸다 — 열 때의 포커스 = 바깥 요소.
    originRef.current = outside;
    rerender(<Panel focusOnOpen focusOriginRef={originRef} />);
    expect(textarea()).toHaveFocus();
  });

  it('열린 뒤 포커스가 열던 자리와 다른 패널 밖 요소로 옮겨졌으면 빼앗지 않는다', () => {
    const originRef: RefObject<Element | null> = { current: document.body };
    const { rerender } = render(<Panel focusOnOpen isStreaming focusOriginRef={originRef} />);
    const outside = screen.getByRole('textbox', { name: '바깥 입력' });
    outside.focus();
    rerender(<Panel focusOnOpen isStreaming={false} focusOriginRef={originRef} />);
    expect(outside).toHaveFocus();
  });

  it('대기 중 패널이 닫히면 대기가 해제되어, 이후 스트리밍이 끝나도 포커스하지 않는다', () => {
    const { rerender } = render(<Panel focusOnOpen isStreaming />);
    rerender(<Panel focusOnOpen={false} isStreaming />);
    rerender(<Panel focusOnOpen={false} isStreaming={false} />);
    expect(textarea()).not.toHaveFocus();
  });

  it('대기 중 포커스가 같은 채팅 패널 안에 있으면 입력창으로 옮긴다', () => {
    const { rerender } = render(<Panel focusOnOpen isStreaming />);
    screen.getByRole('button', { name: '패널 안 버튼' }).focus();
    rerender(<Panel focusOnOpen isStreaming={false} />);
    expect(textarea()).toHaveFocus();
  });
});

describe('ChatInput 입력란 이름 (WD-590·WD-643)', () => {
  it('호출부가 아무것도 넘기지 않아도 입력란은 「메시지 입력」 이름을 갖는다(AIChatPanel·AINativeMode 공통)', () => {
    // AINativeMode 는 UI 진입로가 없어 E2E 로 띄울 수 없으므로, 그 화면이 쓰는 그대로(이름 prop 없이) 여기서 지킨다.
    render(<ChatInput onSend={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: '메시지 입력' })).toBe(textarea());
  });
});

/**
 * 메시지 길이 상한 (WD-631) — 서버 상한(50,000자)을 넘으면 전송을 막고 안내를 보이되, 글은 자르지 않는다.
 * 큰 문자열 입력은 E2E 에서도 다루지만, 경계값(정확히 상한 / 공백 trim)은 여기서 빠르게 검증한다.
 */
describe('ChatInput 메시지 길이 상한 (WD-631)', () => {
  const sendButton = () => screen.getByRole('button', { name: '메시지 전송' });

  it('정확히 상한(50,000자)이면 보낼 수 있고 안내가 없다', () => {
    const onSend = vi.fn();
    render(<ChatInput onSend={onSend} />);
    fireEvent.change(textarea(), { target: { value: 'a'.repeat(MAX_CHAT_MESSAGE_LENGTH) } });
    expect(sendButton()).toBeEnabled();
    expect(screen.queryByText(/자 이하로 입력하세요/)).toBeNull();
    fireEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith('a'.repeat(MAX_CHAT_MESSAGE_LENGTH), undefined);
  });

  it('상한을 넘으면 전송 버튼이 비활성되고 현재 길이를 담은 안내가 입력창과 이어진다 — Enter 로도 보내지 않고 글은 그대로', () => {
    const onSend = vi.fn();
    render(<ChatInput onSend={onSend} />);
    const value = 'a'.repeat(MAX_CHAT_MESSAGE_LENGTH + 1);
    fireEvent.change(textarea(), { target: { value } });

    expect(sendButton()).toBeDisabled();
    const hint = screen.getByText('메시지는 50,000자 이하로 입력하세요. (현재 50,001자)');
    expect(textarea()).toHaveAttribute('aria-describedby', hint.id);
    expect(textarea()).toHaveAttribute('aria-invalid', 'true');

    fireEvent.keyDown(textarea(), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(textarea()).toHaveValue(value);
  });

  it('앞뒤 공백은 보내지 않으므로 길이에 세지 않는다', () => {
    render(<ChatInput onSend={vi.fn()} />);
    fireEvent.change(textarea(), { target: { value: `  ${'a'.repeat(MAX_CHAT_MESSAGE_LENGTH)}  ` } });
    expect(sendButton()).toBeEnabled();
  });

  it('줄여서 상한 안으로 들어오면 안내가 사라지고 다시 보낼 수 있다', () => {
    render(<ChatInput onSend={vi.fn()} />);
    fireEvent.change(textarea(), { target: { value: 'a'.repeat(MAX_CHAT_MESSAGE_LENGTH + 10) } });
    expect(sendButton()).toBeDisabled();
    fireEvent.change(textarea(), { target: { value: 'a'.repeat(10) } });
    expect(sendButton()).toBeEnabled();
    expect(screen.queryByText(/자 이하로 입력하세요/)).toBeNull();
    expect(textarea()).not.toHaveAttribute('aria-describedby');
  });
});

/** happy-dom 에 없을 수 있는 URL.createObjectURL/revokeObjectURL 대역 — 원본을 저장해 두었다가 시험이 끝나면 되돌린다 */
const originalObjectUrl = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
function stubObjectUrl() {
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
}
afterEach(() => {
  URL.createObjectURL = originalObjectUrl.create;
  URL.revokeObjectURL = originalObjectUrl.revoke;
});

describe('ChatInput 보내지 못한 글 되돌리기 (WD-1004)', () => {
  it('onSend 가 false 로 풀리면 글과 첨부를 입력창에 돌려준다', async () => {
    stubObjectUrl();
    const onSend = vi.fn(() => Promise.resolve(false));
    const { container } = render(<ChatInput onSend={onSend} />);
    fireEvent.change(textarea(), { target: { value: '안녕' } });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['a'], 'a.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByText('a.png')).toBeInTheDocument();

    fireEvent.keyDown(textarea(), { key: 'Enter' });
    // 보내자마자 비운다
    expect(textarea()).toHaveValue('');
    expect(onSend).toHaveBeenCalledWith('안녕', [file]);

    // 보내지 못했다는 결과가 오면 되돌린다
    await waitFor(() => expect(textarea()).toHaveValue('안녕'));
    expect(screen.getByText('a.png')).toBeInTheDocument();
  });

  it('그 사이 입력칸에 글이 생겼으면 못 보낸 글 뒤에 줄을 바꿔 둘 다 남긴다', async () => {
    let resolve!: (v: boolean) => void;
    const onSend = vi.fn(() => new Promise<boolean>(r => { resolve = r; }));
    render(<ChatInput onSend={onSend} />);
    fireEvent.change(textarea(), { target: { value: '첫 글' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    fireEvent.change(textarea(), { target: { value: '새 글' } });
    resolve(false);
    await waitFor(() => expect(textarea()).toHaveValue('첫 글\n새 글'));
  });

  it('첨부만 보낸 것이 실패하면 그 사이 쓴 글을 그대로 둔다', async () => {
    stubObjectUrl();
    let resolve!: (v: boolean) => void;
    const onSend = vi.fn(() => new Promise<boolean>(r => { resolve = r; }));
    const { container } = render(<ChatInput onSend={onSend} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['a'], 'a.png', { type: 'image/png' })] } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    fireEvent.change(textarea(), { target: { value: '새 글' } });
    resolve(false);
    // 첨부가 돌아온 때에는 글 되돌림도 반영돼 있다
    expect(await screen.findByText('a.png')).toBeInTheDocument();
    expect(textarea()).toHaveValue('새 글');
  });

  it('onSend 가 true 로 풀리면 비운 채로 둔다', async () => {
    const onSend = vi.fn(() => Promise.resolve(true));
    render(<ChatInput onSend={onSend} />);
    fireEvent.change(textarea(), { target: { value: '안녕' } });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    await Promise.resolve();
    await Promise.resolve();
    expect(textarea()).toHaveValue('');
  });
});

describe('ChatInput 올리는 중 끌어다 놓기 (WD-1843)', () => {
  afterEach(() => vi.restoreAllMocks());

  const drop = (isUploading: boolean) => {
    const { container } = render(<ChatInput onSend={vi.fn()} isUploading={isUploading} />);
    fireEvent.drop(container.firstElementChild!, {
      dataTransfer: { files: [new File(['b'], 'b.txt', { type: 'text/plain' })] },
    });
  };

  it('올리는 중에는 받지 않고 알린다', () => {
    const info = vi.spyOn(toast, 'info');
    drop(true);
    expect(info).toHaveBeenCalledExactlyOnceWith('파일을 올리는 중이라 잠시 뒤에 첨부할 수 있습니다.');
    expect(screen.queryByText('b.txt')).toBeNull();
  });

  it('올리는 중이 아니면 첨부한다', () => {
    drop(false);
    expect(screen.getByText('b.txt')).toBeInTheDocument();
  });
});

describe('ChatInput 보내지 못한 첨부 돌려받기 (WD-1843)', () => {
  afterEach(() => vi.restoreAllMocks());

  const txt = (name: string) => new File([name], name, { type: 'text/plain' });

  /** names 를 붙여 보내고, 결과를 기다리는 동안 late 를 끌어다 놓은 뒤 보내지 못한 것으로 끝낸다. */
  const sendThenReject = async (names: string[], late: string) => {
    let reject!: () => void;
    const onSend = () => new Promise<boolean>((resolve) => { reject = () => resolve(false); });
    const { container } = render(<ChatInput onSend={onSend} />);
    const drop = (files: File[]) => fireEvent.drop(container.firstElementChild!, { dataTransfer: { files } });
    drop(names.map(txt));
    fireEvent.click(screen.getByRole('button', { name: '메시지 전송' }));
    drop([txt(late)]);
    await act(async () => reject());
  };

  it('기다리는 동안 놓은 파일이 있어도 처음 첨부가 앞에 돌아온다', async () => {
    await sendThenReject(['a.txt'], 'b.txt');
    expect(screen.getAllByText(/^[a-d]\.txt$/).map((el) => el.textContent)).toEqual(['a.txt', 'b.txt']);
  });

  it('합쳐 3개를 넘으면 처음 첨부를 남기고 빠진 파일을 알린다', async () => {
    const error = vi.spyOn(toast, 'error');
    await sendThenReject(['a.txt', 'b.txt', 'c.txt'], 'd.txt');
    expect(screen.getAllByText(/^[a-d]\.txt$/).map((el) => el.textContent)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(error).toHaveBeenCalledExactlyOnceWith('파일은 최대 3개까지 첨부할 수 있어 뺐습니다: d.txt');
  });
});

describe('ChatInput restoreDraft (WD-1029)', () => {
  it('입력창이 비어 있으면 restoreDraft 로 채우고 한 번 소비한다', () => {
    const consumed = vi.fn();
    render(<ChatInput onSend={vi.fn()} restoreDraft="남은 글" onRestoreDraftConsumed={consumed} />);
    expect(screen.getByLabelText('메시지 입력')).toHaveValue('남은 글');
    expect(consumed).toHaveBeenCalledTimes(1);
  });

  // StrictMode 이중 실행에도 초안을 한 번만 반영한다 — 비었거나 공백뿐이면 채우고, 쓰던 글이 있으면 줄을 바꿔 이어 붙인다 (WD-1050)
  it.each([
    ['빈 입력', '', '남은 글'],
    ['공백뿐인 입력', '  ', '남은 글'],
    ['쓰던 글', '쓰던 글', '쓰던 글\n남은 글'],
  ])('StrictMode 에서 %s 일 때 초안을 한 번만 반영한다 (WD-1050)', (_name, typed, expected) => {
    const { rerender } = render(
      <StrictMode>
        <ChatInput onSend={vi.fn()} onRestoreDraftConsumed={vi.fn()} />
      </StrictMode>,
    );
    if (typed) fireEvent.change(screen.getByLabelText('메시지 입력'), { target: { value: typed } });
    rerender(
      <StrictMode>
        <ChatInput onSend={vi.fn()} restoreDraft="남은 글" onRestoreDraftConsumed={vi.fn()} />
      </StrictMode>,
    );
    expect(screen.getByLabelText('메시지 입력')).toHaveValue(expected);
  });

  it('이미 쓴 글이 있으면 줄을 바꿔 뒤에 이어 붙이고 한 번 소비한다', () => {
    const consumed = vi.fn();
    const { rerender } = render(<ChatInput onSend={vi.fn()} onRestoreDraftConsumed={consumed} />);
    fireEvent.change(screen.getByLabelText('메시지 입력'), { target: { value: '쓰던 글' } });
    rerender(<ChatInput onSend={vi.fn()} restoreDraft="남은 글" onRestoreDraftConsumed={consumed} />);
    expect(screen.getByLabelText('메시지 입력')).toHaveValue('쓰던 글\n남은 글');
    expect(consumed).toHaveBeenCalledTimes(1);
  });

  it('되돌린 글을 반영한 뒤 입력창 높이를 다시 맞춘다 (WD-1050)', () => {
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 90 });
    try {
      render(<ChatInput onSend={vi.fn()} restoreDraft={'첫 줄\n둘째 줄'} onRestoreDraftConsumed={vi.fn()} />);
      expect(screen.getByLabelText('메시지 입력').style.height).toBe('90px');
    } finally {
      if (desc) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', desc);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
    }
  });
});

const attach = (container: HTMLElement, file: File) => {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
};

/**
 * 첨부 파일 사이즈 제한(옮긴 E2E: e2e/pages/ai-chat-file-limits.spec.ts, WD-1440).
 * 파일 크기 검증은 클라이언트 로직이라 ChatInput 에 File 을 직접 넣어 시험한다 — 홈 화면에서 첨부 pill 이 뜨는 대표 흐름(7MB 이미지)은 E2E 에 남는다.
 */
describe('ChatInput 첨부 사이즈 제한 (WD-1440)', () => {
  /** n 바이트짜리 File — 실제 바이트를 채워 file.size 가 진짜 값이다 */
  const bigFile = (name: string, type: string, mb: number) =>
    new File([new Uint8Array(mb * 1024 * 1024)], name, { type });

  beforeEach(() => {
    stubObjectUrl();
  });
  afterEach(() => vi.restoreAllMocks());

  it('IMAGE 12MB 는 「최대 10.0MB」 오류 토스트로 거부되고 첨부되지 않는다', () => {
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const { container } = render(<ChatInput onSend={vi.fn()} />);
    attach(container, bigFile('large-image.png', 'image/png', 12));
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith('파일이 너무 큽니다: large-image.png (최대 10.0MB)');
    expect(screen.queryByText('large-image.png')).not.toBeInTheDocument();
  });

  it.each([
    ['IMAGE 7MB(한도 10MB)', 'test-image.png', 'image/png', 7],
    ['DATA CSV 6MB(한도 256MB)', 'data.csv', 'text/csv', 6],
    ['PDF 8MB(한도 10MB)', 'document.pdf', 'application/pdf', 8],
  ])('%s 는 오류 없이 첨부 pill 로 보인다', async (_label, name, type, mb) => {
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const { container } = render(<ChatInput onSend={vi.fn()} />);
    attach(container, bigFile(name, type, mb));
    expect(await screen.findByText(name)).toBeInTheDocument();
    expect(error).not.toHaveBeenCalled();
  });
});

describe('ChatInput 첨부 형식 (WD-1924)', () => {
  beforeEach(() => {
    stubObjectUrl();
  });
  afterEach(() => vi.restoreAllMocks());

  it('형식 이름이 빈 .md 와 엑셀 형식으로 온 .csv 는 서버가 아는 형식 이름으로 보낸다', () => {
    const onSend = vi.fn<(message: string, files?: File[]) => void>();
    const { container } = render(<ChatInput onSend={onSend} />);
    attach(container, new File(['# a'], '메모.md', { type: '' }));
    attach(container, new File(['a,b'], '매출.csv', { type: 'application/vnd.ms-excel' }));
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    expect(onSend.mock.calls[0][1]?.map((f) => [f.name, f.type])).toEqual([
      ['메모.md', 'text/markdown'],
      ['매출.csv', 'text/csv'],
    ]);
  });

  it('svg·bmp 는 이름과 함께 거절하고 같이 고른 png 는 붙인다', () => {
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const { container } = render(<ChatInput onSend={vi.fn()} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [
          new File(['<svg/>'], '로고.svg', { type: 'image/svg+xml' }),
          new File(['b'], '그림.bmp', { type: 'image/bmp' }),
          new File(['p'], '사진.png', { type: 'image/png' }),
        ],
      },
    });
    expect(error.mock.calls).toEqual([
      ['지원하지 않는 파일 형식입니다: 로고.svg'],
      ['지원하지 않는 파일 형식입니다: 그림.bmp'],
    ]);
    expect(screen.queryByText('로고.svg')).toBeNull();
    expect(screen.queryByText('그림.bmp')).toBeNull();
    expect(screen.getByText('사진.png')).toBeInTheDocument();
  });

  it('받는 확장자로 끝나는 폴더를 놓으면 이름과 함께 거절하고 같이 놓은 파일은 붙인다', () => {
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const { container } = render(<ChatInput onSend={vi.fn()} />);
    fireEvent.drop(container.firstElementChild!, {
      dataTransfer: {
        // 브라우저는 놓은 폴더도 형식 이름이 빈 File 로 준다
        files: [new File([], '백업.csv'), new File(['a'], '메모.md')],
        items: [true, false].map((isDirectory) => ({ kind: 'file', webkitGetAsEntry: () => ({ isDirectory }) })),
      },
    });
    expect(error.mock.calls).toEqual([['폴더는 첨부할 수 없습니다: 백업.csv']]);
    expect(screen.queryByText('백업.csv')).toBeNull();
    expect(screen.getByText('메모.md')).toBeInTheDocument();
  });

  it('올리는 중에 폴더만 놓아도 올리는 중이라고 알린다', () => {
    const info = vi.spyOn(toast, 'info').mockImplementation(() => '');
    const { container } = render(<ChatInput onSend={vi.fn()} isUploading />);
    fireEvent.drop(container.firstElementChild!, {
      dataTransfer: {
        files: [new File([], '백업')],
        items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) }],
      },
    });
    expect(info).toHaveBeenCalledExactlyOnceWith('파일을 올리는 중이라 잠시 뒤에 첨부할 수 있습니다.');
  });

  /** 그림 하나와 글을 함께 붙여넣는다 — 기본 붙여넣기가 막히지 않았으면 true */
  const pasteImage = (name: string, text: string) => {
    const image = new File(['p'], name, { type: 'image/png' });
    return fireEvent.paste(textarea(), {
      clipboardData: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => image }],
        files: [image],
        getData: (type: string) => (type === 'text/plain' ? text : ''),
      },
    });
  };

  it('엑셀 셀처럼 글과 그림이 함께 오면 글 붙여넣기를 막지 않고 그림은 첨부하지 않는다', () => {
    render(<ChatInput onSend={vi.fn()} />);
    expect(pasteImage('image.png', '월\t매출\r\n1월\t100')).toBe(true);
    expect(screen.queryByText('image.png')).toBeNull();
  });

  it.each([
    ['화면 캡처(글 없음)', 'image.png', ''],
    ['그림 파일 복사(글이 자모를 푼 파일 이름)', '사진.png', '사진.png'.normalize('NFD')],
    ['그림 파일 복사(글이 파일 경로)', '사진.png', '/home/u/사진.png'],
  ])('%s 는 그림을 첨부하고 글은 붙이지 않는다', (_label, name, text) => {
    render(<ChatInput onSend={vi.fn()} />);
    expect(pasteImage(name, text)).toBe(false);
    expect(screen.getByText(name)).toBeInTheDocument();
  });
});

describe('ChatInput 보내지 않은 입력 보관 (WD-1874)', () => {
  const image = () => new File(['a'], 'a.png', { type: 'image/png' });
  beforeEach(() => {
    stubObjectUrl();
  });

  /** 글·첨부를 보낸 직후 입력창이 사라진다. 돌려주는 함수로 전송을 실패시킨다 */
  function sendThenUnmount(store: ReturnType<typeof createChatInputStore>) {
    let resolve!: (sent: boolean) => void;
    const view = render(<ChatInput onSend={() => new Promise<boolean>(r => { resolve = r; })} draftStore={store} />);
    fireEvent.change(textarea(), { target: { value: '보낸 글' } });
    attach(view.container, image());
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    view.unmount();
    return async () => { await act(async () => resolve(false)); };
  }

  it('보낸 뒤 입력창이 사라지고 전송이 실패하면, 다시 열 때 글과 첨부가 보인다', async () => {
    const store = createChatInputStore();
    const fail = sendThenUnmount(store);
    await fail();

    render(<ChatInput onSend={vi.fn()} draftStore={store} />);
    expect(textarea()).toHaveValue('보낸 글');
    expect(screen.getByText('a.png')).toBeInTheDocument();
  });

  it('보낸 뒤 다른 입력창이 떠 있을 때 전송이 실패하면, 그 입력창이 글과 첨부를 받는다', async () => {
    const store = createChatInputStore();
    const fail = sendThenUnmount(store);
    render(<ChatInput onSend={vi.fn()} draftStore={store} />);
    expect(textarea()).toHaveValue('');
    await fail();

    expect(textarea()).toHaveValue('보낸 글');
    expect(screen.getByText('a.png')).toBeInTheDocument();
  });

  it('언마운트 뒤 같은 저장소로 다시 마운트하면 글과 첨부가 남는다', async () => {
    const store = createChatInputStore();
    const first = render(<ChatInput onSend={vi.fn()} draftStore={store} />);
    fireEvent.change(textarea(), { target: { value: '쓰던 글' } });
    attach(first.container, image());
    expect(await screen.findByText('a.png')).toBeInTheDocument();
    first.unmount();

    render(<ChatInput onSend={vi.fn()} draftStore={store} />);
    expect(textarea()).toHaveValue('쓰던 글');
    expect(screen.getByText('a.png')).toBeInTheDocument();
  });

  it('보낸 뒤 다시 마운트하면 비어 있다', () => {
    const store = createChatInputStore();
    const first = render(<ChatInput onSend={vi.fn()} draftStore={store} />);
    fireEvent.change(textarea(), { target: { value: '안녕' } });
    attach(first.container, image());
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    first.unmount();

    render(<ChatInput onSend={vi.fn()} draftStore={store} />);
    expect(textarea()).toHaveValue('');
    expect(screen.queryByText('a.png')).not.toBeInTheDocument();
  });

  it('남은 글이 있는 채 열리며 마운트되면 커서를 글 끝에 둔다 (WD-1875)', () => {
    const store = createChatInputStore();
    store.update((d) => ({ ...d, message: '쓰던 글' }));
    render(<Panel focusOnOpen draftStore={store} />);
    expect(textarea()).toHaveFocus();
    expect((textarea() as HTMLTextAreaElement).selectionStart).toBe('쓰던 글'.length);
  });

  it('마운트된 채 다시 열리면 쓰던 커서 자리를 바꾸지 않는다 (WD-1875)', () => {
    const store = createChatInputStore();
    store.update((d) => ({ ...d, message: '쓰던 글' }));
    const { rerender } = render(<Panel focusOnOpen draftStore={store} />);
    const el = textarea() as HTMLTextAreaElement;
    el.setSelectionRange(1, 1);
    el.blur();
    rerender(<Panel focusOnOpen={false} draftStore={store} />);
    rerender(<Panel focusOnOpen draftStore={store} />);
    expect(el).toHaveFocus();
    expect(el.selectionStart).toBe(1);
  });
});
