/**
 * ReportIframe — 리포트 문서의 Escape 를 바깥 문서로 다시 보내기 (WD-1747)
 *
 * 왜: 초점이 sandbox iframe 안에 있으면 keydown 이 바깥 문서로 오지 않아 대화상자가 Esc 를 받지 못한다.
 * 실제 초점 이동·길게 누르기·스크립트 차단은 E2E ai-notification-panel 이 지킨다.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COMPOSING_ESCAPES } from '@/test/ime';

import ReportIframe from './ReportIframe';

/** iframe 의 contentDocument 를 주어진 문서로 바꿔 끼운 뒤 load 를 일으키고 iframe 을 돌려준다 */
function loadWith(contentDocument: Document | null, autoHeight = false) {
  render(<ReportIframe html="<p>본문</p>" autoHeight={autoHeight} />);
  const iframe = screen.getByTitle('리포트');
  Object.defineProperty(iframe, 'contentDocument', { configurable: true, get: () => contentDocument });
  fireEvent.load(iframe);
  return iframe;
}

describe('ReportIframe Escape 다시 보내기 (WD-1747)', () => {
  const outer = vi.fn<(e: KeyboardEvent) => void>();
  const onError = vi.fn();
  afterEach(() => {
    document.removeEventListener('keydown', outer);
    window.removeEventListener('error', onError);
    outer.mockReset();
    onError.mockReset();
    vi.restoreAllMocks();
  });

  /** 리포트 문서 안에서 난 keydown */
  function press(doc: Document, init: KeyboardEventInit) {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    doc.body.dispatchEvent(event);
    return event;
  }

  it('리포트 문서의 Escape 만 바깥으로 다시 보낸다', () => {
    const doc = document.implementation.createHTMLDocument();
    loadWith(doc);
    document.addEventListener('keydown', outer);

    press(doc, { key: 'Tab', code: 'Tab' });
    press(doc, { key: 'ArrowDown', code: 'ArrowDown' });
    expect(outer).not.toHaveBeenCalled();

    const init = { key: 'Escape', code: 'Escape', repeat: true, ctrlKey: true, shiftKey: true, altKey: true, metaKey: true };
    const inner = press(doc, init);
    expect(outer).toHaveBeenCalledTimes(1);
    expect(outer.mock.calls[0][0]).toMatchObject(init);
    // 바깥이 쓰지 않은 Escape 는 안쪽에서도 막지 않는다
    expect(inner.defaultPrevented).toBe(false);

    // 바깥이 preventDefault 하면 안쪽 원래 이벤트도 막는다
    outer.mockImplementation((e) => e.preventDefault());
    expect(press(doc, { key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(true);
  });

  it.each(COMPOSING_ESCAPES)('한글 조합 중 Escape($form)는 바깥으로 보내지 않는다 — 조합 취소가 창까지 닫지 않게', ({ event }) => {
    const doc = document.implementation.createHTMLDocument();
    loadWith(doc);
    document.addEventListener('keydown', outer);

    press(doc, event);

    expect(outer).not.toHaveBeenCalled();
  });

  it('리포트 문서의 외부 링크 클릭을 새 탭으로 연다 (WD-1775)', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = '<a href="https://example.com/a">외부</a>';
    loadWith(doc);

    doc.querySelector('a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(open.mock.calls).toEqual([['https://example.com/a', '_blank', 'noopener']]);
  });

  it('문서를 읽을 수 없으면(다른 출처) load 가 오류 없이 지나간다', () => {
    window.addEventListener('error', onError);

    expect(() => loadWith(null)).not.toThrow();

    expect(onError).not.toHaveBeenCalled();
  });
});

describe('ReportIframe 높이 맞추기 (WD-1807)', () => {
  /** 리포트 문서를 만들고 내용 높이를 흉내 낸다 — happy-dom 은 배치를 계산하지 않아 getter 를 덮는다 */
  function reportDoc(body: string) {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = body;
    const size = { height: 200, onRead: () => {} };
    Object.defineProperty(doc.documentElement, 'offsetHeight', {
      configurable: true,
      get: () => {
        size.onRead();
        return size.height;
      },
    });
    return { doc, size };
  }

  /** 브라우저처럼 버블하지 않는 toggle 을 낸다 */
  const toggle = (doc: Document) => doc.querySelector('details')!.dispatchEvent(new Event('toggle'));

  it('펼치면 늘고 접으면 줄어든다', () => {
    const { doc, size } = reportDoc('<details><summary>표</summary>내용</details>');
    const iframe = loadWith(doc, true);
    expect(iframe.style.height).toBe('232px');
    expect(iframe.style.marginBottom).toBe('');

    size.height = 1700;
    toggle(doc);
    expect(iframe.style.height).toBe('1732px');
    expect(iframe.style.marginBottom).toBe('');

    size.height = 200;
    toggle(doc);
    expect(iframe.style.height).toBe('232px');
    expect(iframe.style.marginBottom).toBe('');
  });

  // WD-1824: 줄였다 늘리면 높이 미디어 쿼리가 꺼졌다 켜진다
  it('화면 높이 의존을 끊은 뒤에는 iframe 높이를 바꾸지 않은 채 잰다', () => {
    const { doc, size } = reportDoc('<details><summary>표</summary>내용</details>');
    const iframe = loadWith(doc, true);
    const seen: string[][] = [];
    size.onRead = () => seen.push([iframe.style.height, iframe.style.marginBottom]);

    toggle(doc);

    // 새 높이에서 값이 같은지 한 번 더 읽는다
    expect(seen).toEqual([['232px', ''], ['232px', '']]);
  });

  it('load 전에는 iframe 을 기본 높이로 되돌리고 그만큼 바깥 여백을 채워 잰다', () => {
    const { doc, size } = reportDoc('<details><summary>표</summary>내용</details>');
    // 리스너는 load 전에도 새 문서가 생기는 대로 달린다
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    Object.defineProperty(doc, 'URL', { configurable: true, value: 'about:srcdoc' });
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentDocument', { configurable: true, get: () => doc });
    render(<ReportIframe html="<p>본문</p>" autoHeight />);
    const iframe = screen.getByTitle('리포트');
    Object.defineProperty(iframe, 'offsetHeight', { configurable: true, get: () => 500 });
    frames.forEach((callback) => callback(0));
    const seen: string[][] = [];
    size.onRead = () => seen.push([iframe.style.height, iframe.style.marginBottom]);

    toggle(doc);

    // 첫 읽기가 잰 값이다 — 그 뒤 읽기는 전환 없이 새 높이를 반영시키는 것이다
    expect(seen[0]).toEqual(['', '500px']);
    expect(iframe.style.marginBottom).toBe('');
    delete (HTMLIFrameElement.prototype as { contentDocument?: Document }).contentDocument;
    vi.unstubAllGlobals();
  });

  it('접힌 부분을 가리키는 목차 링크는 높이를 맞춘 뒤 스크롤한다', () => {
    const { doc, size } = reportDoc(
      '<a href="#deep">이동</a><details><summary>바깥</summary><details><summary>안</summary><h2 id="deep">깊은 절</h2></details></details>',
    );
    const iframe = loadWith(doc, true);
    let heightAtScroll = '';
    doc.getElementById('deep')!.scrollIntoView = () => {
      heightAtScroll = iframe.style.height;
    };
    size.height = 1700;

    doc.querySelector('a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(heightAtScroll).toBe('1732px');
  });

  it('autoHeight 가 아니면 펼쳐도 높이를 건드리지 않는다', () => {
    const { doc } = reportDoc('<details><summary>표</summary>내용</details>');
    const iframe = loadWith(doc);

    toggle(doc);

    expect(iframe.style.height).toBe('');
  });
});

describe('ReportIframe 다시 재는 때 (WD-1824)', () => {
  /** 콜백을 손으로 부를 수 있는 가짜 ResizeObserver — happy-dom 은 크기를 관찰하지 못한다 */
  let observers: { notify: () => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;

  beforeEach(() => {
    observers = [];
    frames.clear();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
        constructor(notify: () => void) {
          observers.push({ notify, observe: this.observe, disconnect: this.disconnect });
        }
      },
    );
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  });
  afterEach(() => vi.unstubAllGlobals());

  /** 잡아 둔 프레임을 모두 흘린다 */
  const flushFrames = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  };

  /** 높이를 바꾼 직후로 치는 프레임을 지나 보낸다 */
  const passFlipWindow = () => {
    for (let i = 0; i < 5; i += 1) flushFrames();
  };

  /** 전환이 끝났다고 알리고 다음 프레임까지 흘린다 */
  const endTransition = (doc: Document) => {
    doc.body.dispatchEvent(new Event('transitionend', { bubbles: true }));
    flushFrames();
  };

  /** 폭과 내용 높이를 바꿀 수 있는 리포트를 load 까지 마친 상태로 만든다 */
  function loadSized(autoHeight = true) {
    const doc = document.implementation.createHTMLDocument();
    const size = { width: 1000, height: 1700, reads: 0 };
    // happy-dom 에는 getAnimations 가 없다
    Object.assign(doc, { getAnimations: () => [] });
    Object.defineProperty(doc.documentElement, 'offsetHeight', {
      configurable: true,
      get: () => {
        size.reads += 1;
        return size.height;
      },
    });
    const view = render(<ReportIframe html="<p>본문</p>" autoHeight={autoHeight} />);
    const iframe = screen.getByTitle('리포트');
    Object.defineProperty(iframe, 'contentDocument', { configurable: true, get: () => doc });
    Object.defineProperty(iframe, 'offsetWidth', { configurable: true, get: () => size.width });
    fireEvent.load(iframe);

    /** iframe 크기가 바뀌었다고 알리고 다음 프레임까지 흘린다 */
    const resize = (width: number, height: number) => {
      Object.assign(size, { width, height });
      observers.forEach((observer) => observer.notify());
      flushFrames();
    };
    return { doc, size, iframe, view, resize };
  }

  it('폭이 같으면 다시 재지 않는다', () => {
    const { size, iframe, resize } = loadSized();
    const reads = size.reads;

    resize(1000, 2000);

    expect(size.reads).toBe(reads);
    expect(iframe.style.height).toBe('1732px');
  });

  // 높이를 바꾸면 바깥 스크롤 막대가 생겼다 없어지며 폭이 두 값을 오갈 수 있다
  it('좁은 범위의 두 폭을 오가면 큰 높이에서 멈춘다', () => {
    const { iframe, resize } = loadSized();
    resize(985, 1690);
    expect(iframe.style.height).toBe('1722px');

    for (let i = 0; i < 3; i += 1) {
      resize(1000, 1700);
      expect(iframe.style.height).toBe('1732px');
      resize(985, 1690);
      expect(iframe.style.height).toBe('1732px');
    }
  });

  // 마우스를 올려 펼친 것이 닫히며 막대가 없어지면 앞 폭으로 돌아오지만, 기억한 높이는 펼쳤을 때의 것이다
  it('앞 폭으로 돌아왔어도 내용 높이가 기억과 다르면 멈추지 않는다', () => {
    const { doc, size, iframe, resize } = loadSized();
    for (let i = 0; i < 3; i += 1) {
      size.height = 2600;
      endTransition(doc);
      resize(985, 2600);
      expect(iframe.style.height).toBe('2632px');

      size.height = 1700;
      endTransition(doc);
      resize(1000, 1700);
      expect(iframe.style.height).toBe('1732px');
      // 다음 펼치기까지 시간이 지난다
      passFlipWindow();
    }
  });

  // 끝없이 도는 애니메이션이 높이를 바꾸면 같은 폭에서도 잴 때마다 높이가 다르다
  it('잴 때마다 높이가 달라도 폭이 잇달아 돌아오면 멈춘다', () => {
    const { iframe, resize } = loadSized();
    for (let i = 1; i <= 6; i += 1) resize(i % 2 ? 985 : 1000, 1700 - i);
    const held = iframe.style.height;

    for (let i = 7; i <= 10; i += 1) {
      resize(i % 2 ? 985 : 1000, 1700 - i);
      expect(iframe.style.height).toBe(held);
    }
  });

  // 창을 조금 줄였다 되돌린 것은 스크롤 막대 탓이 아니다
  it('좁은 범위라도 높이를 바꾼 직후가 아니면 멈추지 않고 다시 잰다', () => {
    const { iframe, resize } = loadSized();
    resize(985, 1800);
    expect(iframe.style.height).toBe('1832px');
    passFlipWindow();

    resize(1000, 1700);

    expect(iframe.style.height).toBe('1732px');
  });

  it('폭 차이가 크면 오갈 때마다 다시 잰다', () => {
    const { iframe, resize } = loadSized();

    resize(700, 2400);
    expect(iframe.style.height).toBe('2432px');
    resize(1000, 1700);
    expect(iframe.style.height).toBe('1732px');
    resize(700, 2500);
    expect(iframe.style.height).toBe('2532px');
  });

  it('내용이 바뀌면 멈춘 기억을 지우고 다시 잰다', () => {
    const { doc, size, iframe, resize } = loadSized();
    resize(985, 1690);
    resize(1000, 1700);

    size.height = 900;
    doc.body.dispatchEvent(new Event('change', { bubbles: true }));
    expect(iframe.style.height).toBe('932px');
    resize(985, 890);
    expect(iframe.style.height).toBe('922px');
  });

  it.each(['change', 'transitionend', 'animationend'])('%s 마다 다시 잰다', (type) => {
    const { doc, size, iframe } = loadSized();

    size.height = 900;
    doc.body.dispatchEvent(new Event(type, { bubbles: true }));
    flushFrames();

    expect(iframe.style.height).toBe('932px');
  });

  it('전환·애니메이션 끝이 여럿 와도 프레임당 한 번만 잰다', () => {
    const { doc, size } = loadSized();
    const reads = size.reads;

    for (const type of ['transitionend', 'transitionend', 'animationend']) {
      doc.body.dispatchEvent(new Event(type, { bubbles: true }));
    }
    expect(size.reads).toBe(reads);
    flushFrames();

    expect(size.reads).toBe(reads + 1);
  });

  it('큰 높이로 멈춘 동안 전환 끝에서 내용이 더 커졌으면 늘리고, 다시 줄면 멈춘 높이까지만 줄인다', () => {
    const { doc, size, iframe, resize } = loadSized();
    resize(985, 1690);
    resize(1000, 1700);

    size.height = 2300;
    endTransition(doc);
    expect(iframe.style.height).toBe('2332px');

    resize(985, 2290);
    expect(iframe.style.height).toBe('2322px');

    size.height = 1690;
    endTransition(doc);
    expect(iframe.style.height).toBe('1732px');
  });

  // 폭 변화가 일으킨 전환의 끝이 멈춤을 풀면 높이와 폭이 다시 오간다
  it('큰 높이로 멈춘 동안에는 전환이 끝나도 줄이지 않는다', () => {
    const { doc, iframe, resize } = loadSized();
    resize(985, 1690);
    resize(1000, 1700);
    resize(985, 1690);

    endTransition(doc);

    expect(iframe.style.height).toBe('1732px');
  });

  // 접힌 곳에 숨은 의존은 load 때 드러나지 않는다
  it('새 높이에서 값이 달라지는 리포트는 그때부터 기본 높이로 되돌려 잰다', () => {
    const { doc, iframe } = loadSized();
    Object.defineProperty(doc.documentElement, 'offsetHeight', {
      configurable: true,
      get: () => (parseInt(iframe.style.height, 10) || 150) + 500,
    });

    for (let i = 0; i < 3; i += 1) {
      doc.body.dispatchEvent(new Event('change', { bubbles: true }));
      expect(iframe.style.height).toBe('682px');
    }
  });

  // 폭에 따른 전환이 있으면 높이가 전환 끝에서야 바뀌어, 그때 폭이 되돌아온다
  it('전환 끝에서 바꾼 높이가 폭을 되돌려도 큰 높이에서 멈춘다', () => {
    const { doc, size, iframe, resize } = loadSized();
    resize(985, 1700);
    size.height = 1690;
    endTransition(doc);
    expect(iframe.style.height).toBe('1722px');

    // 이 폭의 전환도 막 시작하지만, 전환을 끄고 재므로 끝난 높이가 읽힌다
    resize(1000, 1700);
    expect(iframe.style.height).toBe('1732px');
    resize(985, 1690);
    expect(iframe.style.height).toBe('1732px');
  });

  it('화면에서 사라지면 잡아 둔 다시 재기를 취소한다', () => {
    const { doc, size, view } = loadSized();
    const reads = size.reads;
    doc.body.dispatchEvent(new Event('transitionend', { bubbles: true }));

    view.unmount();
    flushFrames();

    expect(size.reads).toBe(reads);
  });

  it('두 번 load 해도 덧붙인 <style> 은 하나다', () => {
    const { doc, iframe } = loadSized();

    fireEvent.load(iframe);

    expect(doc.querySelectorAll('style')).toHaveLength(1);
  });

  it('화면에서 사라지면 관찰을 끊는다', () => {
    const { iframe, view } = loadSized();
    expect(observers[0].observe).toHaveBeenCalledWith(iframe);

    view.unmount();

    expect(observers[0].disconnect).toHaveBeenCalled();
  });

  it('autoHeight 가 아니면 관찰하지도 문서를 바꾸지도 않는다', () => {
    const { doc } = loadSized(false);

    expect(observers).toHaveLength(0);
    expect(doc.querySelector('style')).toBeNull();
  });
});
