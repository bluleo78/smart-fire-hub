/**
 * reportLinks — 리포트 문서 안 링크 클릭의 판정·동작 (WD-1775)
 *
 * 왜: srcdoc 문서의 기준 주소는 앱 주소라, 링크를 그냥 두면 iframe 이 이동해 리포트가 사라진다.
 * 실제 새 탭·스크롤은 E2E ai-notification-panel·execution-detail 이 지킨다.
 */
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { handleReportLinkClick } from './reportLinks';

/** 앱 주소를 기준 주소로 가진 리포트 문서. handleReportLinkClick 을 click 리스너로 단다 */
function report(body: string) {
  const doc = document.implementation.createHTMLDocument();
  doc.head.innerHTML = '<base href="https://hub.test/app">';
  doc.body.innerHTML = body;
  doc.addEventListener('click', handleReportLinkClick);
  return doc;
}

/** #t 요소를 누른다 — 돌려준 이벤트의 defaultPrevented 로 iframe 이동을 막았는지 본다 */
function click(doc: Document, init: MouseEventInit = {}) {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
  doc.querySelector('#t')!.dispatchEvent(event);
  return event;
}

describe('handleReportLinkClick (WD-1775)', () => {
  let open: MockInstance<typeof window.open>;
  const onError = vi.fn();
  beforeEach(() => {
    open = vi.spyOn(window, 'open').mockReturnValue(null);
  });
  afterEach(() => {
    window.removeEventListener('error', onError);
    onError.mockReset();
    vi.restoreAllMocks();
  });

  const EXTERNAL = [['https://example.com/a', '_blank', 'noopener']];

  it.each([
    ['외부 링크', '<a id="t" href="https://example.com/a">외부</a>'],
    ['target=_blank', '<a id="t" href="https://example.com/a" target="_blank">외부</a>'],
    ['링크 안 자식 요소', '<a href="https://example.com/a"><b id="t">글자</b></a>'],
    ['이미지 맵 area', '<map name="m"><area id="t" href="https://example.com/a"></map>'],
    ['SVG href', '<svg><a href="https://example.com/a"><text id="t">도형</text></a></svg>'],
    ['SVG xlink:href', '<svg><a xlink:href="https://example.com/a"><text id="t">도형</text></a></svg>'],
  ])('%s 는 새 탭(noopener)으로 연다', (_, body) => {
    const event = click(report(body));

    expect(open.mock.calls).toEqual(EXTERNAL);
    expect(event.defaultPrevented).toBe(true);
  });

  it('상대 주소는 문서 기준 주소로 풀어 새 탭으로 연다', () => {
    const event = click(report('<a id="t" href="/data/1">데이터</a>'));

    expect(open.mock.calls).toEqual([['https://hub.test/data/1', '_blank', 'noopener']]);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ['#detail', '<h2 id="detail">상세</h2>'],
    ['#old', '<a name="old">옛 앵커</a>'],
    ['#상세', '<h2 id="상세">상세</h2>'],
    ['#%EC%83%81%EC%84%B8', '<h2 id="상세">상세</h2>'],
    ['#top', '<h2 id="top">차례</h2>'],
  ])('목차 %s 는 그 요소로 스크롤하고 초점을 옮긴다', (href, target) => {
    const doc = report(`<a id="t" href="${href}">목차</a>${target}`);
    const scroll = vi.fn();
    const el = doc.body.lastElementChild as HTMLElement;
    const focus = vi.spyOn(el, 'focus');
    el.scrollIntoView = scroll;

    const event = click(doc);

    expect(scroll).toHaveBeenCalledTimes(1);
    // 스스로 초점을 받지 못하는 대상의 tabindex 는 happy-dom 이 실제와 달라 E2E 가 본다
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(open).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ['링크', '<a id="ref" href="https://example.com/a">참고 문헌</a>'],
    ['버튼', '<button id="ref">참고</button>'],
  ])('목차 대상이 %s 면 초점만 옮기고 Tab 순서에서 빼지 않는다', (_, target) => {
    const doc = report(`<a id="t" href="#ref">목차</a>${target}`);
    const el = doc.querySelector<HTMLElement>('#ref')!;
    el.scrollIntoView = vi.fn();

    click(doc);

    expect(doc.activeElement).toBe(el);
    expect(el.hasAttribute('tabindex')).toBe(false);
  });

  it('접힌 details 안의 목차 대상은 바깥 details 까지 펼친다', () => {
    const doc = report(
      '<a id="t" href="#raw">부록</a><details><details><h2 id="raw">원자료</h2></details></details><details></details>',
    );

    click(doc);

    expect(Array.from(doc.querySelectorAll('details'), (d) => d.open)).toEqual([true, true, false]);
  });

  it.each(['#', '#top', '#TOP'])('%s 는 문서 맨 위로 스크롤한다', (href) => {
    const doc = report(`<a id="t" href="${href}">맨 위</a>`);
    const scroll = vi.fn();
    doc.documentElement.scrollIntoView = scroll;

    const event = click(doc);

    expect(scroll).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it.each(['#없음', '#100%'])('맞는 곳이 없는 목차 %s 는 아무 일도 하지 않는다', (href) => {
    const doc = report(`<a id="t" href="${href}">목차</a>`);
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    window.addEventListener('error', onError);

    const event = click(doc);

    expect(scroll).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it.each(['javascript:alert(1)', 'data:text/html,x', 'blob:https://hub.test/1', 'http://[', ''])(
    '「%s」 는 막고 window.open 에 넘기지 않는다',
    (href) => {
      const event = click(report(`<a id="t" href="${href}">링크</a>`));

      expect(open).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(true);
    },
  );

  // _self 로 열면 저장하지 않은 편집이 있을 때 이탈 확인이 뜬다 — 실제 브라우저 동작은 E2E 가 본다
  it.each(['mailto:a@b.c', 'tel:119'])('%s 는 바깥 창을 옮기지 않고 새 탭으로 연다', (href) => {
    const event = click(report(`<a id="t" href="${href}">연락처</a>`));

    expect(open.mock.calls).toEqual([[href, '_blank', 'noopener']]);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ['href 없는 a', '<a id="t">이름만</a>'],
    ['링크 밖 글자', '<p id="t">본문</p>'],
  ])('%s 는 손대지 않는다', (_, body) => {
    const event = click(report(body));

    expect(open).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it.each(['ctrlKey', 'metaKey', 'shiftKey'])('외부 링크 + %s 는 브라우저에 맡긴다', (key) => {
    const event = click(report('<a id="t" href="https://example.com/a">외부</a>'), { [key]: true });

    expect(open).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});
