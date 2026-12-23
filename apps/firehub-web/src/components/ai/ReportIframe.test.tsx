/**
 * ReportIframe — 리포트 문서의 Escape 를 바깥 문서로 다시 보내기 (WD-1747)
 *
 * 왜: 초점이 sandbox iframe 안에 있으면 keydown 이 바깥 문서로 오지 않아 대화상자가 Esc 를 받지 못한다.
 * 실제 초점 이동·길게 누르기·스크립트 차단은 E2E ai-notification-panel 이 지킨다.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

  it('재는 동안 iframe 을 기본 높이로 되돌리고 그만큼 바깥 여백을 채운다', () => {
    const { doc, size } = reportDoc('<details><summary>표</summary>내용</details>');
    const iframe = loadWith(doc, true);
    Object.defineProperty(iframe, 'offsetHeight', { configurable: true, get: () => 500 });
    const seen: string[][] = [];
    size.onRead = () => seen.push([iframe.style.height, iframe.style.marginBottom]);

    toggle(doc);

    expect(seen).toEqual([['', '500px']]);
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
