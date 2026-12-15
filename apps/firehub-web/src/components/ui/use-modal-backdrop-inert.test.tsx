import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AlertDialog, AlertDialogContent, AlertDialogTitle } from './alert-dialog';
import { Dialog, DialogContent, DialogTitle } from './dialog';
import { resetModalBackdropInertForTest } from './use-modal-backdrop-inert';

/**
 * WD-1387 — 모달이 열리면 #root 직계 자식(앱 본문)이 inert 가 되고 닫히면 풀린다.
 * 본문 안에 aria-live 영역이 있어도(Radix aria-hidden 이 그 가지를 숨기지 않는다) 배경이 접근성 트리에서 빠져야 한다.
 */
function App({ kind }: { kind: 'dialog' | 'alert' }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <main>
        <div role="status" aria-live="polite">배경 안내</div>
        <button onClick={() => setOpen(true)}>열기</button>
      </main>
      <section aria-live="polite" data-testid="toaster">토스트</section>
      {kind === 'dialog' ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent><DialogTitle>제목</DialogTitle></DialogContent>
        </Dialog>
      ) : (
        <AlertDialog open={open} onOpenChange={setOpen}>
          <AlertDialogContent><AlertDialogTitle>제목</AlertDialogTitle></AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

/** 모달 둘을 독립적으로 여닫는 앱 — 겹침(참조 수) 검증용. */
function TwoModals() {
  const [a, setA] = useState(true);
  const [b, setB] = useState(true);
  return (
    <>
      <main>본문</main>
      <Dialog open={a} onOpenChange={setA}>
        <DialogContent><DialogTitle>A</DialogTitle></DialogContent>
      </Dialog>
      <Dialog open={b} onOpenChange={setB}>
        <DialogContent><DialogTitle>B</DialogTitle></DialogContent>
      </Dialog>
      <button data-testid="close-a" onClick={() => setA(false)} />
      <button data-testid="close-b" onClick={() => setB(false)} />
    </>
  );
}

function makeRoot() {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.appendChild(root);
  return root;
}

afterEach(() => {
  resetModalBackdropInertForTest();
  document.getElementById('root')?.remove();
});

describe('모달 열림 중 배경 inert (WD-1387)', () => {
  it.each(['dialog', 'alert'] as const)('%s: 열려 있는 동안 본문 컨테이너가 inert, 라이브 토스트 영역은 그대로', async (kind) => {
    const root = makeRoot();
    const { unmount } = render(<App kind={kind} />, { container: root });
    // WD-1561: aria-hidden 은 열린 직후 동기, inert 는 다음 페인트 뒤
    expect(root.querySelector('main')?.getAttribute('aria-hidden')).toBe('true');
    await waitFor(() => expect(root.querySelector('main')?.hasAttribute('inert')).toBe(true));
    expect(screen.getByTestId('toaster').hasAttribute('inert')).toBe(false);
    unmount();
  });

  it('닫힌 모달 래퍼가 마운트돼 있어도 본문을 inert 로 만들지 않는다', () => {
    const root = makeRoot();
    const { unmount } = render(
      <>
        <main>본문</main>
        <AlertDialog open={false}>
          <AlertDialogContent><AlertDialogTitle>제목</AlertDialogTitle></AlertDialogContent>
        </AlertDialog>
      </>,
      { container: root },
    );
    expect(root.querySelector('main')?.hasAttribute('inert')).toBe(false);
    unmount();
  });

  it('Escape 로 닫으면 inert·aria-hidden 을 푼다', async () => {
    const root = makeRoot();
    const { unmount } = render(<App kind="alert" />, { container: root });
    const main = root.querySelector('main')!;
    await waitFor(() => expect(main.hasAttribute('inert')).toBe(true));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(main.hasAttribute('inert')).toBe(false);
    expect(main.hasAttribute('aria-hidden')).toBe(false);
    unmount();
  });

  it('모달이 겹치면 하나를 닫아도 inert 를 유지하고 둘 다 닫아야 푼다', async () => {
    const root = makeRoot();
    const { unmount } = render(<TwoModals />, { container: root });
    const main = root.querySelector('main')!;
    await waitFor(() => expect(main.hasAttribute('inert')).toBe(true));
    // 모달이 열리면 바깥 버튼은 pointer-events 가 막히므로 DOM 클릭으로 닫는다.
    (screen.getByTestId('close-a') as HTMLButtonElement).click();
    await waitFor(() => expect(screen.queryByText('A')).toBeNull());
    expect(main.hasAttribute('inert')).toBe(true);
    (screen.getByTestId('close-b') as HTMLButtonElement).click();
    await waitFor(() => expect(screen.queryByText('B')).toBeNull());
    expect(main.hasAttribute('inert')).toBe(false);
    expect(main.hasAttribute('aria-hidden')).toBe(false);
    unmount();
  });

  // WD-1387 리뷰 후속 — 이미 aria-hidden 이 있는 본문(퇴장 중인 다른 Radix 레이어가 남긴 것)도 inert 를 걸고, 풀 때 그 값을 그대로 돌려준다.
  it.each([['true', null], ['false', 'false']])('걸기 전 aria-hidden="%s" 인 본문에도 inert 를 걸고, 닫으면 "false" 만 되돌리고 "true" 는 지운다', async (prev, after) => {
    const root = makeRoot();
    const user = userEvent.setup();
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <main aria-hidden={prev as 'true' | 'false'}>본문</main>
          <AlertDialog open={open} onOpenChange={setOpen}>
            <AlertDialogContent><AlertDialogTitle>제목</AlertDialogTitle></AlertDialogContent>
          </AlertDialog>
        </>
      );
    }
    const { unmount } = render(<Harness />, { container: root });
    const main = root.querySelector('main')!;
    await waitFor(() => expect(main.hasAttribute('inert')).toBe(true));
    expect(main.getAttribute('aria-hidden')).toBe('true');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(main.hasAttribute('inert')).toBe(false));
    expect(main.getAttribute('aria-hidden')).toBe(after);
    unmount();
    root.remove();
    resetModalBackdropInertForTest();
  });

  // WD-1561 — inert 를 다음 페인트 뒤로 미뤘으므로, 걸리기 전에 닫아도 inert 가 뒤늦게 남지 않아야 한다.
  it('rAF 가 멈춘 숨은 탭에서도 대체 타이머로 inert 를 건다', async () => {
    // 브라우저는 숨은 탭에서 requestAnimationFrame 을 돌리지 않는다 — 영영 돌지 않는 rAF 로 흉내 낸다.
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
    try {
      const root = makeRoot();
      render(<App kind="dialog" />, { container: root });
      const main = root.querySelector('main')!;
      expect(main.hasAttribute('inert')).toBe(false);
      await waitFor(() => expect(main.hasAttribute('inert')).toBe(true));
    } finally {
      raf.mockRestore();
    }
  });

  it('열고 inert 가 걸리기 전에 닫으면 inert 가 남지 않는다', async () => {
    const root = makeRoot();
    const { unmount } = render(
      <>
        <main>본문</main>
        <AlertDialog open>
          <AlertDialogContent><AlertDialogTitle>제목</AlertDialogTitle></AlertDialogContent>
        </AlertDialog>
      </>,
      { container: root },
    );
    const main = root.querySelector('main')!;
    // 열린 직후(동기): aria-hidden 은 있고 inert 는 아직 없다
    expect(main.getAttribute('aria-hidden')).toBe('true');
    expect(main.hasAttribute('inert')).toBe(false);
    unmount();
    // 대체 타이머(100ms)까지 지나도 걸리지 않아야 한다
    await new Promise((r) => setTimeout(r, 150));
    expect(main.hasAttribute('inert')).toBe(false);
    expect(main.hasAttribute('aria-hidden')).toBe(false);
  });
});
