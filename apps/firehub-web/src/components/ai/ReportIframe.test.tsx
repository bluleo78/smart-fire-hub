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

/** iframe 의 contentDocument 를 주어진 문서로 바꿔 끼운 뒤 load 를 일으킨다 */
function loadWith(contentDocument: Document | null) {
  render(<ReportIframe html="<p>본문</p>" />);
  const iframe = screen.getByTitle('리포트');
  Object.defineProperty(iframe, 'contentDocument', { configurable: true, get: () => contentDocument });
  fireEvent.load(iframe);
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
