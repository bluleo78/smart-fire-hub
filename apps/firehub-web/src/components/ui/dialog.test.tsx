import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COMPOSING_ESCAPES, expectKeptOnComposingEscape } from '@/test/ime';

import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';

/**
 * 공용 DialogContent 구조 단위 테스트(WD-1120).
 * 스크롤 컨테이너 안에서 닫기 X 를 sticky 로 고정하려면 flex-col 이어야 하고(grid 는 sticky 앵커의 음수 마진이 안 먹는다),
 * 닫기 X 는 DOM 마지막(자식 뒤)에 있되 order-first 로 시각상 맨 위에 놓인 sticky 앵커 안에 있어야 한다
 * (DOM 순서를 유지해 기존 탭 순서·초점 동작을 건드리지 않는다).
 */
describe('DialogContent — 제목·닫기 X sticky 구조 (WD-1120)', () => {
  function renderDialog() {
    render(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>제목</DialogTitle>
          <button type="button">본문 버튼</button>
        </DialogContent>
      </Dialog>,
    );
    return document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
  }

  it('기본 클래스가 flex-col 이고 grid 가 아니다 (WD-1120)', () => {
    const content = renderDialog();
    expect(content.classList.contains('flex')).toBe(true);
    expect(content.classList.contains('flex-col')).toBe(true);
    expect(content.classList.contains('grid')).toBe(false);
  });

  it('닫기 X 는 sticky 앵커 안에 있고 DOM 에서 자식 뒤에 온다 (WD-1120)', () => {
    const content = renderDialog();
    const anchor = content.querySelector('[data-slot="dialog-close-anchor"]') as HTMLElement;
    expect(anchor).not.toBeNull();
    expect(within(anchor).getByRole('button', { name: '닫기' })).toBeInTheDocument();
    // 앵커가 Content 의 마지막 자식이고, 본문 버튼은 앵커보다 앞에 있다.
    expect(content.lastElementChild).toBe(anchor);
    const bodyButton = screen.getByRole('button', { name: '본문 버튼' });
    expect(bodyButton.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('헤더 sticky 는 직계 첫 자식 헤더만 겨냥하고 높이 상한이 있다 (WD-1120)', () => {
    const content = renderDialog();
    const tokens = Array.from(content.classList);
    const direct = '[&>[data-slot=dialog-header]:first-child]';
    expect(tokens).toContain(direct + ':sticky');
    expect(tokens).toContain(direct + ':max-h-[40dvh]');
    // overflow 를 가진 헤더가 flex 로 찌그러지지 않게 shrink-0 이 반드시 있어야 한다.
    expect(tokens).toContain(direct + ':shrink-0');
    // 후손 전체([&_...])에 sticky 를 걸면 중첩·중간 헤더가 고정돼 앞 내용을 가린다.
    expect(tokens).not.toContain('[&_[data-slot=dialog-header]]:sticky');
  });
});

/**
 * 공용 DialogContent 높이 제한·세로 스크롤 단위 테스트(WD-1110).
 *
 * 내용이 길면 대화상자가 뷰포트를 벗어나 제목·닫기 버튼이 화면 밖으로 밀려나고,
 * Radix 가 <body> 에 overflow: hidden 을 걸어 문서 스크롤도 막힌다.
 * 그래서 기본 클래스에 높이 제한(max-h)과 세로 스크롤(overflow-y-auto)이 반드시 있는지 고정한다.
 * 실제 브라우저에서 스크롤이 되는지는 E2E(작업 2)가 맡는다.
 */
describe('DialogContent — 높이 제한·세로 스크롤 (WD-1110)', () => {
  /** data-testid 없는 공용 요소는 data-slot 선택자로 찾는다 — 슬롯 속성이 그대로 있는지도 함께 확인된다. */
  function getContent(): HTMLElement {
    const el = document.querySelector('[data-slot="dialog-content"]');
    if (!el) throw new Error('dialog-content 요소를 찾지 못했다');
    return el as HTMLElement;
  }

  it('기본 클래스에 max-h-[calc(100dvh-4rem)] 와 overflow-y-auto 가 모두 있다', () => {
    render(
      <Dialog open>
        {/* Description 없이 여는 테스트 — aria-describedby 를 끌어 Radix 의 "Missing Description" 경고를 내보내지 않는다 */}
        <DialogContent showCloseButton={false} aria-describedby={undefined}>
          <DialogTitle>긴 제목</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const content = getContent();
    // 클래스 **토큰**과 정확히 비교한다 — className 전체를 contain 로 검사하면
    // 'hover:overflow-y-auto' 같은 변형 클래스만 있어도 통과해, 기본 클래스가 빠진 회귀를 놓친다.
    expect(content.classList.contains('max-h-[calc(100dvh-4rem)]')).toBe(true);
    expect(content.classList.contains('overflow-y-auto')).toBe(true);
  });

  it('자식과 닫기 버튼이 그대로 렌더링되고 클릭이 전달된다', () => {
    const onClick = vi.fn();
    render(
      <Dialog open>
        {/* 내장 닫기(X) 와 이름이 겹치지 않게 끈다 — 여기서는 자식으로 넣은 닫기 버튼을 검증한다 */}
        <DialogContent showCloseButton={false} aria-describedby={undefined}>
          <DialogTitle>긴 제목</DialogTitle>
          <button type="button" onClick={onClick}>
            닫기
          </button>
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByText('긴 제목')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

/**
 * 열 때 초점 보정 단위 테스트(WD-1120).
 * Radix 는 첫 탭 대상에 preventScroll 로 초점을 줘서, 그 대상이 스크롤 영역 밖이면 화면 밖에 초점이 남는다.
 * jsdom 은 레이아웃이 없으므로 getBoundingClientRect 를 바꿔 「영역 안/밖」을 흉내 낸다.
 */
describe('DialogContent — 열 때 화면 밖 초점 보정 (WD-1120)', () => {
  /**
   * 대화상자 박스는 0~100(스크롤 영역: scrollHeight 500 > clientHeight 100), 본문 버튼은 buttonTop 에 있다고 가정해 연다.
   * 스크롤이 없으면 보정이 측정을 건너뛰므로 scrollHeight/clientHeight 도 흉내 낸다.
   */
  async function openWith(buttonTop: number, onOpenAutoFocus?: (e: Event) => void) {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const isContent = this.getAttribute('data-slot') === 'dialog-content';
      const top = isContent ? 0 : buttonTop;
      const height = isContent ? 100 : 20;
      return { top, bottom: top + height, left: 0, right: 10, width: 10, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    render(
      <Dialog open>
        <DialogContent showCloseButton={false} aria-describedby={undefined} onOpenAutoFocus={onOpenAutoFocus}>
          <DialogTitle>제목</DialogTitle>
          <button type="button">본문 버튼</button>
        </DialogContent>
      </Dialog>,
    );
    // 보정은 다음 프레임에 일어난다.
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
  }

  afterEach(() => vi.restoreAllMocks());

  it('첫 탭 대상이 영역 밖이면 대화상자 자체에 초점을 둔다', async () => {
    await openWith(500);
    expect(document.activeElement).toBe(document.querySelector('[data-slot="dialog-content"]'));
  });

  it('첫 탭 대상이 영역 안이면 그대로 둔다', async () => {
    await openWith(10);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '본문 버튼' }));
  });

  it('onOpenAutoFocus 에서 preventDefault 하면 손대지 않는다', async () => {
    await openWith(500, (e) => e.preventDefault());
    expect(document.activeElement).not.toBe(document.querySelector('[data-slot="dialog-content"]'));
  });
});

/**
 * 열기·초점 핸들러의 동기 레이아웃 읽기 없음(WD-1593).
 * 클릭이 대화상자를 여는 같은 작업 안에서 scrollHeight 를 읽으면 브라우저가 레이아웃을 강제로 계산한다(4x 장기 작업).
 * 그래서 스크롤 여부 확인을 requestAnimationFrame 안으로 미뤘다 — rAF 를 모아 두기만 하고 실행 전 getter 호출 수를 센다.
 */
describe('DialogContent — 열기·초점 핸들러의 동기 레이아웃 읽기 없음 (WD-1593)', () => {
  let rafCallbacks: FrameRequestCallback[] = [];
  let scrollHeightGetter: ReturnType<typeof vi.spyOn>;
  let rafSpy: ReturnType<typeof vi.spyOn>;

  /** 모아 둔 rAF 콜백을 한꺼번에 실행한다(실행 중 새로 예약된 것은 다음 호출로 남긴다). */
  async function flushFrames() {
    const pending = rafCallbacks;
    rafCallbacks = [];
    await act(async () => {
      pending.forEach((cb) => cb(0));
    });
  }

  /** scrollHeight·clientHeight·박스를 흉내 낸다. 본문 요소는 모두 buttonTop 에 있다고 본다(대화상자 박스는 0~100). */
  function mockLayout(scrollHeight: number, buttonTop: number) {
    scrollHeightGetter = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(scrollHeight);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const isContent = this.getAttribute('data-slot') === 'dialog-content';
      const top = isContent ? 0 : buttonTop;
      const height = isContent ? 100 : 20;
      return { top, bottom: top + height, left: 0, right: 10, width: 10, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
  }

  beforeEach(() => {
    rafCallbacks = [];
    rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('열 때 onOpenAutoFocus 가 동기로 scrollHeight 를 읽지 않는다', async () => {
    mockLayout(500, 500);
    render(
      <Dialog open>
        <DialogContent showCloseButton={false} aria-describedby={undefined}>
          <DialogTitle>제목</DialogTitle>
          <button type="button">본문 버튼</button>
        </DialogContent>
      </Dialog>,
    );
    // rAF 콜백을 실행하기 전에는 레이아웃을 읽지 않는다.
    expect(scrollHeightGetter).not.toHaveBeenCalled();
    await flushFrames();
    // 실행한 뒤에는 기존 WD-1120 보정이 그대로 일어난다 — 첫 탭 대상이 영역 밖이면 대화상자 자체에 초점.
    expect(document.activeElement).toBe(document.querySelector('[data-slot="dialog-content"]'));
  });

  it('스크롤이 없으면(scrollHeight 100 = clientHeight 100) rAF 뒤에도 초점을 옮기지 않는다', async () => {
    mockLayout(100, 500);
    render(
      <Dialog open>
        <DialogContent showCloseButton={false} aria-describedby={undefined}>
          <DialogTitle>제목</DialogTitle>
          <button type="button">본문 버튼</button>
        </DialogContent>
      </Dialog>,
    );
    await flushFrames();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '본문 버튼' }));
  });

  it('본문 요소에 초점이 들어올 때 onFocusCapture 가 동기로 scrollHeight 를 읽지 않는다', async () => {
    mockLayout(500, 10);
    render(
      <Dialog open>
        <DialogContent showCloseButton={false} aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>제목</DialogTitle>
          </DialogHeader>
          <input aria-label="첫째" />
          <input aria-label="둘째" />
        </DialogContent>
      </Dialog>,
    );
    // 열기 때 예약분을 먼저 비우고, 호출 수를 0 으로 되돌려 이후 동기 읽기만 센다.
    await flushFrames();
    scrollHeightGetter.mockClear();
    const framesBefore = rafSpy.mock.calls.length;
    act(() => screen.getByLabelText('둘째').focus());
    expect(rafSpy.mock.calls.length).toBe(framesBefore + 1);
    expect(scrollHeightGetter).not.toHaveBeenCalled();
    await flushFrames();
    // 프레임 안에서는 스크롤 여부를 확인한다.
    expect(scrollHeightGetter).toHaveBeenCalled();
  });

  it('헤더·닫기 X 로 들어온 초점은 rAF 를 예약하지 않는다', async () => {
    mockLayout(500, 10);
    render(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>제목</DialogTitle>
          </DialogHeader>
          <input aria-label="첫째" />
        </DialogContent>
      </Dialog>,
    );
    await flushFrames();
    const framesBefore = rafSpy.mock.calls.length;
    act(() => screen.getByRole('button', { name: '닫기' }).focus());
    expect(rafSpy.mock.calls.length).toBe(framesBefore);
  });
});

/**
 * 공용 DialogContent aria-modal 단위 테스트(WD-1388).
 *
 * Radix Content 는 aria-modal 을 달지 않아, 스크린리더가 뒤쪽 내용을 계속 탐색 대상으로 본다.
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

/**
 * 한글 조합 중 Escape(WD-1767) — 조합 취소용 Escape 에 대화상자가 닫히면 창과 앞서 친 글자가 사라진다.
 * 호출처의 onEscapeKeyDown 은 그대로 불리고, 보통 Escape 의 동작은 바뀌지 않아야 한다.
 */
describe('DialogContent — 조합 중 Escape (WD-1767)', () => {
  function renderDialog(onEscapeKeyDown?: (event: KeyboardEvent) => void) {
    const onOpenChange = vi.fn();
    render(
      <Dialog defaultOpen onOpenChange={onOpenChange}>
        <DialogContent aria-describedby={undefined} onEscapeKeyDown={onEscapeKeyDown}>
          <DialogTitle>제목</DialogTitle>
          <input aria-label="이름" />
        </DialogContent>
      </Dialog>,
    );
    return { onOpenChange, input: screen.getByRole('textbox', { name: '이름' }) };
  }

  it.each(COMPOSING_ESCAPES)('조합 중 Escape($form) 는 창과 친 글자를 남기고, 이어 누른 보통 Escape 는 닫는다', ({ event }) => {
    const { onOpenChange, input } = renderDialog();
    expectKeptOnComposingEscape(input, event);
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each(COMPOSING_ESCAPES)('호출처 onEscapeKeyDown 은 조합 중 Escape($form) 에도 보통 Escape 에도 한 번씩 불린다', ({ event }) => {
    const spy = vi.fn();
    const { input } = renderDialog(spy);
    expectKeptOnComposingEscape(input, event);
    expect(spy).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('호출처가 보통 Escape 를 preventDefault 하면 닫지 않는다', () => {
    const { onOpenChange, input } = renderDialog((event) => event.preventDefault());
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
