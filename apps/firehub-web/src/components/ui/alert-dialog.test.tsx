import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { COMPOSING_ESCAPES, expectKeptOnComposingEscape } from '@/test/ime';

import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from './alert-dialog';
import { Dialog, DialogContent, DialogTitle } from './dialog';

/**
 * 공용 AlertDialogContent 높이 제한·세로 스크롤 단위 테스트(WD-1123).
 *
 * 참조 목록이 길거나 뷰포트가 낮으면 확인 창이 뷰포트를 벗어나 「삭제」 버튼에 닿을 수 없다.
 * 그래서 기본 클래스에 높이 제한(max-h)과 세로 스크롤(overflow-y-auto)이 반드시 있는지 고정한다.
 * 실제 브라우저 스크롤은 e2e/pages/data/dataset-delete-references.spec.ts 가 맡는다.
 */
describe('AlertDialogContent — 높이 제한·세로 스크롤 (WD-1123)', () => {
  it('기본 클래스에 max-h-[calc(100dvh-4rem)] 와 overflow-y-auto 가 모두 있다', () => {
    render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>삭제할까요?</AlertDialogTitle>
          <AlertDialogDescription>설명</AlertDialogDescription>
        </AlertDialogContent>
      </AlertDialog>,
    );
    const content = document.querySelector('[data-slot="alert-dialog-content"]');
    if (!content) throw new Error('alert-dialog-content 요소를 찾지 못했다');
    // 클래스 토큰 정확 비교 — 변형 클래스(hover:overflow-y-auto 등)만 있는 회귀를 놓치지 않는다.
    expect(content.classList.contains('max-h-[calc(100dvh-4rem)]')).toBe(true);
    expect(content.classList.contains('overflow-y-auto')).toBe(true);
  });
});

/**
 * 공용 AlertDialogContent aria-modal 단위 테스트(WD-1388).
 * Radix Content 는 aria-modal 을 달지 않으므로 기본값 "true" 와 호출처 덮어쓰기를 고정한다.
 */
describe('AlertDialogContent — aria-modal (WD-1388)', () => {
  it('열린 대화상자는 aria-modal="true" 를 갖는다', () => {
    render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>삭제할까요?</AlertDialogTitle>
          <AlertDialogDescription>설명</AlertDialogDescription>
        </AlertDialogContent>
      </AlertDialog>,
    );
    expect(screen.getByRole('alertdialog').getAttribute('aria-modal')).toBe('true');
  });

  it('호출처가 aria-modal={false} 를 주면 그 값을 쓴다', () => {
    render(
      <AlertDialog open>
        <AlertDialogContent aria-modal={false}>
          <AlertDialogTitle>삭제할까요?</AlertDialogTitle>
          <AlertDialogDescription>설명</AlertDialogDescription>
        </AlertDialogContent>
      </AlertDialog>,
    );
    expect(screen.getByRole('alertdialog').getAttribute('aria-modal')).toBe('false');
  });
});

/**
 * 한글 조합 중 Escape(WD-1767) — 조합 취소용 Escape 에 확인 창이 닫히면 창과 앞서 친 확인 문구가 사라진다.
 * 호출처의 onEscapeKeyDown 은 그대로 불리고, 보통 Escape 의 동작은 바뀌지 않아야 한다.
 */
describe('AlertDialogContent — 조합 중 Escape (WD-1767)', () => {
  function renderAlertDialog(onEscapeKeyDown?: (event: KeyboardEvent) => void) {
    const onOpenChange = vi.fn();
    render(
      <AlertDialog defaultOpen onOpenChange={onOpenChange}>
        <AlertDialogContent onEscapeKeyDown={onEscapeKeyDown}>
          <AlertDialogTitle>삭제할까요?</AlertDialogTitle>
          <AlertDialogDescription>설명</AlertDialogDescription>
          <input aria-label="확인 문구" />
        </AlertDialogContent>
      </AlertDialog>,
    );
    return { onOpenChange, input: screen.getByRole('textbox', { name: '확인 문구' }) };
  }

  it.each(COMPOSING_ESCAPES)('조합 중 Escape($form) 는 창과 친 글자를 남기고, 이어 누른 보통 Escape 는 닫는다', ({ event }) => {
    const { onOpenChange, input } = renderAlertDialog();
    expectKeptOnComposingEscape(input, event);
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it.each(COMPOSING_ESCAPES)('호출처 onEscapeKeyDown 은 조합 중 Escape($form) 에도 보통 Escape 에도 한 번씩 불린다', ({ event }) => {
    const spy = vi.fn();
    const { input } = renderAlertDialog(spy);
    expectKeptOnComposingEscape(input, event);
    expect(spy).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it.each(COMPOSING_ESCAPES)('대화상자 위 확인 창 — 조합 중 Escape($form) 는 둘 다 남기고 보통 Escape 는 확인 창만 닫는다', ({ event }) => {
    const onDialogOpenChange = vi.fn();
    const onAlertOpenChange = vi.fn();
    render(
      <Dialog defaultOpen onOpenChange={onDialogOpenChange}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>편집</DialogTitle>
          <AlertDialog defaultOpen onOpenChange={onAlertOpenChange}>
            <AlertDialogContent>
              <AlertDialogTitle>삭제할까요?</AlertDialogTitle>
              <AlertDialogDescription>설명</AlertDialogDescription>
              <input aria-label="확인 문구" />
            </AlertDialogContent>
          </AlertDialog>
        </DialogContent>
      </Dialog>,
    );
    const input = screen.getByRole('textbox', { name: '확인 문구' });
    expectKeptOnComposingEscape(input, event);
    expect(onAlertOpenChange).not.toHaveBeenCalled();
    expect(onDialogOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onAlertOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(onDialogOpenChange).not.toHaveBeenCalled();
  });
});
