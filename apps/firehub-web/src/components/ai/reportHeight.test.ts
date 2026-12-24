import { expect, it, vi } from 'vitest';

import { detachViewportHeight, measureReportHeight, replaceViewportHeightUnits } from './reportHeight';

// 리포트 높이를 화면 높이와 떼어 재는 모듈 (WD-1824)

it.each([
  ['height: 100vh', 'height: calc(100 * var(--report-vh, 1vh))'],
  ['min-height: calc(100vh - 40px)', 'min-height: calc(calc(100 * var(--report-vh, 1vh)) - 40px)'],
  [
    'height: 50.5dvh; top: -.5SVH',
    'height: calc(50.5 * var(--report-vh, 1vh)); top: calc(-.5 * var(--report-vh, 1vh))',
  ],
  ['height: 10lvh', 'height: calc(10 * var(--report-vh, 1vh))'],
])('화면 높이 단위를 변수로 바꾼다: %s', (css, expected) => expect(replaceViewportHeightUnits(css)).toBe(expected));

it.each([
  'content: "100vh"',
  "content: 'a\\'100vh'",
  'background: url(a-100vh.png)',
  'background: URL( "a 100vh.png" )',
  'width: 100vw',
  '--x100vh: 1px',
  'width: var(--gap-100vh)',
])('바꾸지 않는다: %s', (css) => expect(replaceViewportHeightUnits(css)).toBe(css));

const REPLACED = 'calc(100 * var(--report-vh, 1vh))';

/** 리포트 문서와 그것을 담은 iframe 흉내 — happy-dom 은 높이를 재지 못해 offsetHeight 는 시험이 정한다 */
function setup(body = '') {
  const iframe = document.createElement('iframe');
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML = body;
  return { iframe, doc };
}

/** 문서의 styleSheets 를 가짜로 바꾼다 */
function fakeSheets(doc: Document, sheets: unknown[]) {
  Object.defineProperty(doc, 'styleSheets', { configurable: true, value: sheets });
}

/** 요소의 offsetHeight 를 iframe 의 지금 높이에서 계산하게 한다 */
function fakeHeight(element: Element, height: () => number) {
  Object.defineProperty(element, 'offsetHeight', { configurable: true, get: height });
}

it('읽을 수 없는 시트는 넘기고 뒤 시트의 규칙·@media 안의 규칙·style 속성을 모두 바꾼다', () => {
  const { iframe, doc } = setup('<div style="height: 100vh"></div>');
  const unreadable = {
    get cssRules(): never {
      throw new Error('SecurityError');
    },
  };
  /** 진짜 선언 묶음을 가진 규칙 흉내 */
  const rule = (cssText: string) => {
    const element = document.createElement('div');
    element.style.cssText = cssText;
    return { style: element.style };
  };
  const top = rule('height: 100vh;');
  const nested = rule('min-height: 100vh;');
  // 중첩 CSS 규칙은 style 과 cssRules 를 함께 가진다
  const parent = { ...rule('top: 100vh;'), cssRules: [rule('left: 100vh;')] };
  fakeSheets(doc, [unreadable, { cssRules: [top, { cssRules: [nested] }, parent] }]);

  detachViewportHeight(iframe, doc);

  expect(top.style.cssText).toBe(`height: ${REPLACED};`);
  expect(nested.style.cssText).toBe(`min-height: ${REPLACED};`);
  expect(parent.style.cssText).toBe(`top: ${REPLACED};`);
  expect(parent.cssRules[0].style.cssText).toBe(`left: ${REPLACED};`);
  expect(doc.querySelector('div')!.getAttribute('style')).toContain(REPLACED);
});

it('덧붙인 규칙은 화면에만 걸리고 바깥 창 높이의 1% 를 준다', () => {
  const { iframe, doc } = setup();

  detachViewportHeight(iframe, doc);

  const style = doc.head.lastElementChild!;
  expect(style.tagName).toBe('STYLE');
  expect(style.textContent).toBe(`@media screen{:root{--report-vh:${window.innerHeight / 100}px}}`);
});

it('iframe 높이를 따라가는 요소만 height 를 풀고, iframe 의 원래 높이로 되돌린다', () => {
  const { iframe, doc } = setup();
  iframe.style.height = '300px';
  // html 은 iframe 높이를 따라가고 body 는 고정 높이다
  fakeHeight(doc.documentElement, () => parseInt(iframe.style.height, 10));
  fakeHeight(doc.body, () => 500);

  detachViewportHeight(iframe, doc);

  const css = doc.head.lastElementChild!.textContent;
  expect(css).toContain('html{height:auto!important');
  expect(css).not.toContain('body{');
  expect(iframe.style.height).toBe('300px');
});

it.each([
  ['html 상자', 900, 400],
  ['body 의 scrollHeight', 400, 900],
])('높이는 둘 중 큰 값이다: %s', (_, htmlHeight, bodyScrollHeight) => {
  const { doc } = setup();
  fakeHeight(doc.documentElement, () => htmlHeight);
  Object.defineProperty(doc.body, 'scrollHeight', { configurable: true, value: bodyScrollHeight });

  expect(measureReportHeight(doc)).toBe(900);
});

it.each([
  ['', ''],
  ['thin', ''],
  ['auto', 'important'],
])('재는 동안만 html 의 스크롤 막대를 숨기고 원래 값으로 되돌린다: "%s" %s', (value, priority) => {
  const { doc } = setup();
  const { style } = doc.documentElement;
  if (value) style.setProperty('scrollbar-width', value, priority);
  let during: string[] = [];
  fakeHeight(doc.documentElement, () => {
    during = [style.getPropertyValue('scrollbar-width'), style.getPropertyPriority('scrollbar-width')];
    return 100;
  });

  measureReportHeight(doc);

  expect(during).toEqual(['none', 'important']);
  expect(style.getPropertyValue('scrollbar-width')).toBe(value);
  expect(style.getPropertyPriority('scrollbar-width')).toBe(priority);
});

it('이미 바꾼 값은 다시 바꾸지 않는다 — var() 의 대체값 1vh 를 또 고르지 않는다', () => {
  expect(replaceViewportHeightUnits(REPLACED)).toBe(REPLACED);
});

it('단위가 든 속성만 우선순위를 지켜 바꾼다', () => {
  const { iframe, doc } = setup('<div style="width: 10px; height: 100vh !important"></div>');
  const { style } = doc.querySelector('div')!;
  const setProperty = vi.spyOn(style, 'setProperty');

  detachViewportHeight(iframe, doc);

  expect(setProperty.mock.calls).toEqual([['height', REPLACED, 'important']]);
});

it('전환을 끄는 <style> 은 남기지 않는다', () => {
  const { iframe, doc } = setup();

  detachViewportHeight(iframe, doc);

  expect(doc.querySelectorAll('style')).toHaveLength(1);
  expect(doc.querySelector('style')!.textContent).not.toContain('transition');
});

it('다 떼었으면 true, 내용 높이가 아직 iframe 높이를 따라가면 false 다', () => {
  const { iframe, doc } = setup();
  fakeHeight(doc.documentElement, () => 500);
  expect(detachViewportHeight(iframe, doc)).toBe(true);

  // vmax·높이 미디어 쿼리처럼 바꾸지 못한 의존
  const other = setup();
  fakeHeight(other.doc.documentElement, () => parseInt(other.iframe.style.height, 10) + 48);
  expect(detachViewportHeight(other.iframe, other.doc)).toBe(false);
});
