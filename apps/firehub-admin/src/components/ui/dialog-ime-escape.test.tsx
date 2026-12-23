import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

// 한글 조합 중 Escape 는 조합 취소용이라 창을 닫지 않아야 한다(WD-1772).
// 조합 중 표시는 브라우저에 따라 isComposing 또는 keyCode 229 로 오므로 두 형태를 모두 본다.
const COMPOSING_ESCAPES = [
  { form: 'isComposing', event: { key: 'Escape', isComposing: true } },
  { form: 'keyCode 229', event: { key: 'Escape', keyCode: 229 } },
];

/** 글자를 친 입력에 조합 중 Escape 를 눌러도 입력과 친 글자가 남는지 확인한다. */
function expectKeptOnComposingEscape(input: HTMLElement, event: object) {
  fireEvent.change(input, { target: { value: '화재 출' } });
  fireEvent.keyDown(input, event);
  expect(input).toBeInTheDocument();
  expect(input).toHaveValue('화재 출');
}

type EscapeHandler = (e: KeyboardEvent) => void;

/** 두 공용 창은 같은 계약을 지켜야 하므로 같은 시험을 돌린다 — 다른 것은 그리는 부품과 role 뿐이다. */
const WINDOWS = [
  {
    name: 'DialogContent',
    role: 'dialog',
    renderWindow: (onOpenChange: (open: boolean) => void, onEscapeKeyDown?: EscapeHandler) =>
      render(
        <Dialog defaultOpen onOpenChange={onOpenChange}>
          <DialogContent aria-describedby={undefined} onEscapeKeyDown={onEscapeKeyDown}>
            <DialogTitle>제목</DialogTitle>
            <input aria-label="이름" />
          </DialogContent>
        </Dialog>,
      ),
  },
  {
    name: 'AlertDialogContent',
    role: 'alertdialog',
    renderWindow: (onOpenChange: (open: boolean) => void, onEscapeKeyDown?: EscapeHandler) =>
      render(
        <AlertDialog defaultOpen onOpenChange={onOpenChange}>
          <AlertDialogContent onEscapeKeyDown={onEscapeKeyDown}>
            <AlertDialogTitle>제목</AlertDialogTitle>
            <AlertDialogDescription>설명</AlertDialogDescription>
            <input aria-label="이름" />
          </AlertDialogContent>
        </AlertDialog>,
      ),
  },
];

describe.each(WINDOWS)('$name — 조합 중 Escape (WD-1772)', ({ role, renderWindow }) => {
  it.each(COMPOSING_ESCAPES)(
    '조합 중 Escape($form) 는 창과 친 글자를 남기고, 이어 누른 보통 Escape 는 닫는다',
    ({ event }) => {
      const onOpenChange = vi.fn();
      renderWindow(onOpenChange);
      const input = screen.getByLabelText('이름');
      expectKeptOnComposingEscape(input, event);
      expect(onOpenChange).not.toHaveBeenCalled();

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
      expect(screen.queryByRole(role)).not.toBeInTheDocument();
    },
  );

  it.each(COMPOSING_ESCAPES)(
    '호출처 onEscapeKeyDown 은 조합 중 Escape($form) 에도 보통 Escape 에도 한 번씩 불린다',
    ({ event }) => {
      // 처리기가 불린 때 이미 막혀 있었는지 적는다 — 조합 차단보다 호출처가 먼저여야 한다.
      const preventedWhenCalled: boolean[] = [];
      renderWindow(vi.fn(), (e) => preventedWhenCalled.push(e.defaultPrevented));
      const input = screen.getByLabelText('이름');
      fireEvent.keyDown(input, event);
      expect(preventedWhenCalled).toEqual([false]);
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(preventedWhenCalled).toEqual([false, false]);
    },
  );

  it('호출처가 보통 Escape 를 preventDefault 하면 닫지 않는다', () => {
    const onOpenChange = vi.fn();
    renderWindow(onOpenChange, (e) => e.preventDefault());
    fireEvent.keyDown(screen.getByLabelText('이름'), { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole(role)).toBeInTheDocument();
  });
});

describe('겹친 창 — 조합 중 Escape (WD-1772)', () => {
  it.each(COMPOSING_ESCAPES)(
    '대화상자 위 확인 창 — 조합 중 Escape($form) 는 둘 다 남기고 보통 Escape 는 확인 창만 닫는다',
    ({ event }) => {
      const onDialogOpenChange = vi.fn();
      const onAlertOpenChange = vi.fn();
      render(
        <Dialog defaultOpen onOpenChange={onDialogOpenChange}>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>대화상자</DialogTitle>
            <AlertDialog defaultOpen onOpenChange={onAlertOpenChange}>
              <AlertDialogContent>
                <AlertDialogTitle>확인 창</AlertDialogTitle>
                <AlertDialogDescription>설명</AlertDialogDescription>
                <input aria-label="확인 문구" />
              </AlertDialogContent>
            </AlertDialog>
          </DialogContent>
        </Dialog>,
      );
      const input = screen.getByLabelText('확인 문구');
      expectKeptOnComposingEscape(input, event);
      expect(onDialogOpenChange).not.toHaveBeenCalled();
      expect(onAlertOpenChange).not.toHaveBeenCalled();

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(onAlertOpenChange).toHaveBeenCalledExactlyOnceWith(false);
      expect(onDialogOpenChange).not.toHaveBeenCalled();
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    },
  );
});
