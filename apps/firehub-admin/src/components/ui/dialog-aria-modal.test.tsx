import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from './alert-dialog';
import { Dialog, DialogContent, DialogTitle } from './dialog';

/**
 * 공용 DialogContent·AlertDialogContent aria-modal 단위 테스트(WD-1388).
 *
 * Radix Content 는 aria-modal 을 달지 않아 스크린리더가 뒤쪽 내용을 계속 탐색한다.
 * 기본값 "true" 와 호출처 덮어쓰기(`{...props}` 가 뒤에 오는 순서)를 고정한다.
 */
describe('DialogContent — aria-modal (WD-1388)', () => {
  it('열린 대화상자는 aria-modal="true" 를 갖는다', () => {
    render(
      <Dialog open>
        <DialogContent showCloseButton={false} aria-describedby={undefined}>
          <DialogTitle>제목</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true');
  });

  it('호출처가 aria-modal={false} 를 주면 그 값을 쓴다', () => {
    render(
      <Dialog open>
        <DialogContent showCloseButton={false} aria-describedby={undefined} aria-modal={false}>
          <DialogTitle>제목</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('false');
  });

  it('Root 가 modal={false} 면 aria-modal 을 달지 않는다', () => {
    render(
      <Dialog open modal={false}>
        <DialogContent showCloseButton={false} aria-describedby={undefined}>
          <DialogTitle>제목</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByRole('dialog').hasAttribute('aria-modal')).toBe(false);
  });
});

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
