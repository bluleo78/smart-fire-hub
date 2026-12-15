import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CreateAccountDialog } from '@/components/CreateAccountDialog';

// 지연 초점(rAF → setTimeout 0)의 취소·사용자 초점 보호를 지킨다(WD-1559).
// rAF 는 fake timers 가 다루도록 setTimeout 으로 스텁한다.
function renderDialog(open = true) {
  const client = new QueryClient();
  const ui = (o: boolean) => (
    <QueryClientProvider client={client}>
      <CreateAccountDialog open={o} onOpenChange={() => {}} finishLabel="확인" />
    </QueryClientProvider>
  );
  const result = render(ui(open));
  return { ...result, setOpen: (o: boolean) => result.rerender(ui(o)) };
}

describe('CreateAccountDialog 지연 초점', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16) as unknown as number);
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('지연 콜백 전에 닫으면(언마운트) 사라진 입력에 focus 를 부르지 않는다', async () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const { setOpen } = renderDialog();
    // 열린 직후 마운트 자체의 focus 호출(초점 가두기 등)은 제외하고, 이후 호출만 센다
    focus.mockClear();
    setOpen(false);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(focus).not.toHaveBeenCalled();
  });

  it('그 사이 사용자가 대화상자 안 다른 요소로 초점을 옮겼으면 덮어쓰지 않는다', async () => {
    renderDialog();
    const dialog = screen.getByRole('dialog');
    const other = dialog.querySelector('button') as HTMLButtonElement;
    other.focus();
    expect(document.activeElement).toBe(other);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(document.activeElement).toBe(other);
  });

  it('그 사이 대화상자 밖 포털 팝업으로 초점이 옮겨졌으면 이메일 입력으로 빼앗지 않는다', async () => {
    renderDialog();
    const email = screen.getByRole('dialog').querySelector('input');
    // 대화상자에서 연 팝업이 자기 포털(대화상자 노드 밖)에 그려진 경우를 흉내 낸다
    const popup = document.createElement('button');
    document.body.appendChild(popup);
    popup.focus();
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(document.activeElement).not.toBe(email);
    popup.remove();
  });

  it('아무도 초점을 잡지 않았으면 첫 빈 입력(이메일)에 초점을 준다', async () => {
    renderDialog();
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(document.activeElement).toBe(screen.getByRole('dialog').querySelector('input'));
  });
});
