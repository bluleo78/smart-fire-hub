import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { startTransition } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { accountsApi } from '@/api/accounts';
import { CreateAccountDialog } from '@/components/CreateAccountDialog';

// startTransition 을 스파이로 바꿔 "닫기 요청이 전환 콜백 안에서 onOpenChange(false) 를 부르는지"를 본다(WD-1597).
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  startTransition: vi.fn((cb: () => void) => cb()),
}));

function renderDialog(onOpenChange: (open: boolean) => void) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <CreateAccountDialog open onOpenChange={onOpenChange} finishLabel="확인" />
    </QueryClientProvider>,
  );
}

/** 전환 콜백 실행 전후의 onOpenChange 호출 수를 기록하는 스파이 구현 — 콜백 안에서 호출됐는지 가른다. */
function trackTransition(onOpenChange: ReturnType<typeof vi.fn>) {
  const counts: { before: number; after: number }[] = [];
  vi.mocked(startTransition).mockImplementation((cb: () => void) => {
    const before = onOpenChange.mock.calls.length;
    cb();
    counts.push({ before, after: onOpenChange.mock.calls.length });
  });
  return counts;
}

// Esc 닫기가 keydown 안에서 동기 커밋(대화상자 언마운트 + 목록 재렌더)을 일으키지 않도록
// 닫기 요청을 전환으로 감싼다 — 그 계약을 지킨다(WD-1597).
describe('CreateAccountDialog 닫기 요청', () => {
  beforeEach(() => {
    vi.mocked(startTransition).mockReset();
    vi.mocked(startTransition).mockImplementation((cb: () => void) => cb());
  });
  // 실패한 시험이 accountsApi 스파이를 다음 시험에 남기지 않게 한다
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('취소 버튼 클릭 → onOpenChange(false) 한 번이 startTransition 콜백 안에서 불린다', () => {
    const onOpenChange = vi.fn();
    const counts = trackTransition(onOpenChange);
    renderDialog(onOpenChange);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(counts).toEqual([{ before: 0, after: 1 }]);
  });

  it('Escape 키 → onOpenChange(false) 가 startTransition 콜백 안에서 불린다', () => {
    const onOpenChange = vi.fn();
    const counts = trackTransition(onOpenChange);
    renderDialog(onOpenChange);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(counts).toEqual([{ before: 0, after: 1 }]);
  });

  it('대조: 닫기를 예약하지 않았으면 같은 입력의 제출이 계정 생성 요청을 보낸다', async () => {
    // 아래 시험이 「검증 실패」가 아니라 closingRef 때문에 요청을 막는다는 것을 보이려는 대조군이다.
    const create = vi.spyOn(accountsApi, 'create').mockReturnValue(new Promise(() => {}));
    renderDialog(vi.fn());
    fireEvent.change(screen.getByLabelText(/이메일/), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText(/^이름/), { target: { value: '홍길동' } });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });

  it('닫기를 예약했지만 아직 커밋 전이면 제출해도 계정을 만들지 않는다', async () => {
    const create = vi.spyOn(accountsApi, 'create');
    const onOpenChange = vi.fn();
    // 전환 콜백을 바로 실행하지 않고 보관 — 닫기가 예약만 되고 커밋 전인 틈을 만든다.
    const held: (() => void)[] = [];
    vi.mocked(startTransition).mockImplementation((cb: () => void) => {
      held.push(cb);
    });
    renderDialog(onOpenChange);
    fireEvent.change(screen.getByLabelText(/이메일/), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText(/^이름/), { target: { value: '홍길동' } });
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(held).toHaveLength(1);
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    // 검증은 비동기이므로 제출 처리가 끝날 만큼 기다린 뒤에도 요청이 없어야 한다.
    await new Promise((r) => setTimeout(r, 100));
    expect(create).not.toHaveBeenCalled();
  });

  it('조합 중 Escape 는 닫기를 예약하지 않고 입력을 남긴다 (WD-1772)', async () => {
    const create = vi.spyOn(accountsApi, 'create').mockReturnValue(new Promise(() => {}));
    const onOpenChange = vi.fn();
    renderDialog(onOpenChange);
    const email = screen.getByLabelText(/이메일/);
    const name = screen.getByLabelText(/^이름/);
    fireEvent.change(email, { target: { value: 'a@b.com' } });
    fireEvent.change(name, { target: { value: '홍길동' } });

    fireEvent.keyDown(name, { key: 'Escape', isComposing: true });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(email).toHaveValue('a@b.com');
    expect(name).toHaveValue('홍길동');

    // 닫기가 예약됐다면(closingRef) 제출이 막힌다 — 요청이 나가야 예약되지 않은 것이다.
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });
});
