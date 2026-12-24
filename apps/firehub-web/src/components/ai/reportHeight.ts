/**
 * 리포트 높이 고정·재기 (WD-1824).
 *
 * 실행 상세는 HTML 리포트를 내용 높이의 iframe 으로 보여 준다. 리포트가 vh 나 html·body 의 100% 높이를 쓰면
 * 내용 높이가 iframe 높이에 기대어, iframe 을 늘린 만큼 내용이 다시 늘어 맞는 높이가 없다.
 * 그래서 화면에서만 그 의존을 끊고 잰다. 덮는 규칙은 모두 @media screen 안이거나 변수가 없으면 원래 단위라
 * 인쇄 결과는 바뀌지 않는다. autoHeight 가 아닌 리포트에는 부르지 않는다.
 */

/**
 * 앞의 세 갈래(문자열, url(), 이미 바꾼 var())는 먼저 삼켜 그 속의 「100vh」·「1vh」를 그대로 둔다 — 두 번 바꿔도 같다.
 * 마지막 갈래가 화면 높이 값이다 — 앞 글자가 식별자·소수점이면 이름(--x100vh)이나 수의 중간이라 고르지 않는다.
 */
const TOKEN =
  /("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|url\(\s*(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[^)]*)\s*\)|var\(--report-vh,\s*1vh\))|(?<![\w.-])([+-]?(?:\d*\.)?\d+)(?:s|l|d)?vh(?![\w-])/gi;

/** 화면 높이 단위(vh·svh·lvh·dvh)를 --report-vh 로 바꾼다. 변수가 없는 곳(인쇄)에서는 1vh 로 돌아간다 */
export function replaceViewportHeightUnits(css: string): string {
  return css.replace(TOKEN, (match, literal: string | undefined, value: string) =>
    literal ? match : `calc(${value} * var(--report-vh, 1vh))`,
  );
}

/** cssText 의 「이름:」 — 문자열 속을 잘못 골라도 없는 속성이라 값이 비어 넘어간다 */
const DECLARED_NAME = /(?:^|;)\s*([^\s:;"'()]+)\s*:/g;

/**
 * 선언 묶음의 화면 높이 단위를 바꾼다. 단위가 든 속성만 하나씩 바꿔 쓴다 — cssText 를 통째로 다시 쓰면,
 * var() 축약 속성을 일부 덮은 블록은 Chromium 이 빈 longhand 로 내놓아 그 여백을 잃는다.
 */
function replaceInDeclaration(style: CSSStyleDeclaration) {
  // 대부분의 규칙에는 화면 높이 단위가 없다 — 큰 스타일시트에서 속성을 하나씩 읽지 않게 먼저 거른다
  if (!/vh/i.test(style.cssText)) return;
  const replace = (name: string) => {
    const value = style.getPropertyValue(name);
    const next = replaceViewportHeightUnits(value);
    if (next !== value) style.setProperty(name, next, style.getPropertyPriority(name));
  };
  Array.from(style).forEach(replace);
  // 축약 속성 하나에 vh 와 var() 가 함께 있으면 longhand 값이 비어 위에서 잡히지 않는다 — cssText 에 적힌 이름으로도 읽는다
  for (const [, name] of Array.from(style.cssText.matchAll(DECLARED_NAME))) replace(name);
}

/**
 * 규칙과 그 안의 규칙(@media·@keyframes·중첩 CSS)을 모두 바꾼다.
 * 리포트 문서의 규칙은 realm 이 달라 instanceof 로 가릴 수 없어 속성이 있는지로 본다.
 */
function replaceInRules(rules: CSSRuleList) {
  for (const rule of Array.from(rules)) {
    if ('style' in rule) replaceInDeclaration(rule.style as CSSStyleDeclaration);
    if ('cssRules' in rule) replaceInRules(rule.cssRules as CSSRuleList);
  }
}

/**
 * iframe 높이를 잠깐 줄이는 run 동안 지금 높이만큼 바깥 여백을 채워 바깥 화면의 스크롤 위치가 잘리지 않게 한다.
 * 모두 동기라 그려지지 않는다.
 */
export function keepOuterSpace<T>(iframe: HTMLIFrameElement, run: () => T): T {
  const { marginBottom } = iframe.style;
  iframe.style.marginBottom = `${iframe.offsetHeight}px`;
  const result = run();
  iframe.style.marginBottom = marginBottom;
  return result;
}

/** iframe 을 주어진 높이들로 바꿔 가며 읽은 값들. 재느라 바꾼 iframe 높이는 되돌린다 */
function readAtHeights<T>(iframe: HTMLIFrameElement, heights: number[], read: () => T): T[] {
  return keepOuterSpace(iframe, () => {
    const { height } = iframe.style;
    const results = heights.map((probe) => {
      iframe.style.height = `${probe}px`;
      return read();
    });
    iframe.style.height = height;
    return results;
  });
}

/** 아주 낮은 iframe 과 아주 높은 iframe — 두 곳에서 값이 같으면 iframe 높이에 기대지 않는다 */
const EXTREMES = [150, 100000];

/** 높이가 iframe 높이를 따라가는 요소(html·body) */
interface HeightFollower {
  element: HTMLElement;
  /** 최소 높이도 iframe 높이를 따라가나 — px 로 정한 최소 높이는 리포트가 뜻한 것이라 남긴다 */
  minHeight: boolean;
}

/** html·body 중 높이가 iframe 높이를 따라가는 요소를 찾는다 */
function findHeightFollowers(iframe: HTMLIFrameElement, doc: Document): HeightFollower[] {
  const elements = [doc.documentElement, doc.body].filter(Boolean);
  const [short, tall] = readAtHeights(iframe, EXTREMES, () =>
    elements.map((element) => ({ height: element.offsetHeight, minHeight: getComputedStyle(element).minHeight })),
  );
  return elements.flatMap((element, i) => {
    if (short[i].height === tall[i].height) return [];
    // % 는 계산된 값도 % 라 두 높이에서 같게 읽힌다
    return [{ element, minHeight: short[i].minHeight !== tall[i].minHeight || short[i].minHeight.includes('%') }];
  });
}

/** 리포트 안 요소들의 높이. SVG 안의 요소는 offsetHeight 가 없어 뺀다 */
function readHeights(doc: Document): Map<HTMLElement, number> {
  const elements = Array.from(doc.body.querySelectorAll<HTMLElement>('*'));
  return new Map(
    elements
      .filter((element) => typeof element.offsetHeight === 'number')
      .map((element) => [element, element.offsetHeight]),
  );
}

/**
 * 높이를 풀어 내용이 사라졌나 — 화면을 채우던 absolute·%높이 상자가 내용이 있는데도 0 이 됐거나, 안을 자르거나
 * 스크롤하는 상자가 줄어 내용이 가려졌는지 본다. 넘친 내용이 그대로 보이는 상자와 빈 장식이 줄어든 것은 세지 않는다.
 */
function hasVanishedContent(filled: Map<HTMLElement, number>): boolean {
  return Array.from(filled).some(([element, before]) => {
    const after = element.offsetHeight;
    if (after >= before) return false;
    if (after === 0) return element.scrollHeight > 0 || !!element.querySelector('img,svg,canvas,video');
    return element.scrollHeight > element.clientHeight && getComputedStyle(element).overflowY !== 'visible';
  });
}

/** 리포트 문서에 <style> 을 덧붙인다 */
function appendStyle(doc: Document, css: string): HTMLStyleElement {
  const style = doc.createElement('style');
  style.textContent = css;
  (doc.head ?? doc.documentElement).appendChild(style);
  return style;
}

/**
 * 리포트의 전환을 끈 채 run 을 한다 — iframe 높이나 스타일을 바꾸며 재면 전환이 막 시작해 덜 바뀐 높이를 읽는다.
 * 끝난 모습을 전환 없이 반영시킨 뒤에 전환을 되살린다.
 */
export function withoutTransitions<T>(doc: Document, run: () => T): T {
  const style = appendStyle(doc, '*,*::before,*::after{transition:none!important}');
  const result = run();
  void doc.documentElement.offsetHeight;
  style.remove();
  return result;
}

/**
 * 리포트 문서의 높이를 화면에서만 iframe 높이와 떼어 놓는다. 문서마다 한 번 부른다.
 * vh 의 기준은 바깥 창 높이가 된다.
 * 다 떼었으면 true. vmax·높이 미디어 쿼리·읽을 수 없는 시트의 vh 처럼 떼지 못한 것이 남아 내용 높이가 아직
 * iframe 높이를 따라가면 false — 그런 리포트를 지금 높이에서 되풀이해 재면 잴 때마다 자란다.
 */
export function detachViewportHeight(iframe: HTMLIFrameElement, doc: Document): boolean {
  return withoutTransitions(doc, () => {
    // 치환하기 전에 견줘야 리포트가 원래 iframe 높이를 따라가던 요소를 알 수 있다
    const followers = findHeightFollowers(iframe, doc);
    // 높이를 풀기 전과 푼 뒤를 같은 화면 높이에서 견줘야 position:fixed 처럼 화면에 맞춘 상자를 줄었다고 잘못 보지 않는다
    const screen = [window.innerHeight];
    const [filled] = followers.length ? readAtHeights(iframe, screen, () => readHeights(doc)) : [];

    for (const sheet of Array.from(doc.styleSheets)) {
      // 다른 출처 스타일시트는 규칙을 읽으면 던진다 — 그 시트만 넘긴다
      try {
        replaceInRules(sheet.cssRules);
      } catch {
        continue;
      }
    }
    for (const element of Array.from(doc.querySelectorAll<HTMLElement>('[style]'))) {
      replaceInDeclaration(element.style);
    }

    const style = appendStyle(doc, '');
    /** 화면 높이 변수와 html·body 를 덮는 규칙을 쓴다 — 덮지 않으면 리포트가 vh 로 정한 높이가 창 높이 기준의 px 로 남는다 */
    const write = (releases = '') => {
      style.textContent = `@media screen{:root{--report-vh:${window.innerHeight / 100}px}${releases}}`;
    };
    const apply = (fill: { height: string; minHeight: string }, targets = followers) => {
      const releases = targets.map(({ element, minHeight }) => {
        const min = minHeight ? `min-height:${fill.minHeight}!important` : '';
        return `${element.tagName.toLowerCase()}{height:${fill.height}!important;${min}}`;
      });
      write(releases.join(''));
    };
    // html·body 가 0 이면 안이 absolute 뿐이라 내용 높이로 잴 것이 없다
    const showsContent = (before: Map<HTMLElement, number>) =>
      followers.every(({ element }) => element.offsetHeight > 0) && !hasVanishedContent(before);

    apply({ height: 'auto', minHeight: '0' });
    if (filled && !readAtHeights(iframe, screen, () => showsContent(filled))[0]) {
      // 다 풀면 본문이 사라지는 리포트는 창 높이를 남긴다 — 앞의 것이 긴 내용을 덜 자른다
      const screenHeight = 'calc(100 * var(--report-vh))';
      const fixed = { height: screenHeight, minHeight: '0' };
      const shown = [{ height: 'auto', minHeight: screenHeight }, fixed].some((fill) => {
        apply(fill);
        return readAtHeights(iframe, screen, () => showsContent(filled))[0];
      });
      if (!shown) {
        // 150vh 처럼 창보다 큰 body 는 창 높이로도 본문이 줄어든다 — 리포트가 정한 높이를 그대로 두고,
        // 그래도 iframe 높이를 따라가는 것(%)만 창 높이로 둔다. 다 풀면 본문이 사라진다
        write();
        apply(fixed, findHeightFollowers(iframe, doc));
      }
    }

    const [short, tall] = readAtHeights(iframe, EXTREMES, () => measureReportHeight(doc));
    return short === tall;
  });
}

/**
 * 리포트의 내용 높이(여유를 뺀 값).
 * html 상자 높이는 body 바깥 여백까지 담고, body 의 scrollHeight 는 body 가 스크롤 상자인 리포트의 가려진 내용까지 담아 큰 쪽을 쓴다.
 * documentElement.scrollHeight 는 iframe 높이보다 작아지지 않아 짧은 리포트에 빈 자리를 남기므로 쓰지 않는다.
 * 재는 동안만 스크롤 막대를 숨긴다 — 자리를 차지하는 막대가 있으면 폭이 좁아진 채로 재게 된다.
 * overflow 는 건드리지 않는다 — html 의 overflow 를 바꾸면 body 의 overflow 가 화면으로 옮겨 가지 않아 여백 겹침이 풀린다.
 */
export function measureReportHeight(doc: Document): number {
  const { style } = doc.documentElement;
  const value = style.getPropertyValue('scrollbar-width');
  const priority = style.getPropertyPriority('scrollbar-width');
  style.setProperty('scrollbar-width', 'none', 'important');
  const height = Math.max(doc.documentElement.offsetHeight, doc.body.scrollHeight);
  if (value) style.setProperty('scrollbar-width', value, priority);
  else style.removeProperty('scrollbar-width');
  return height;
}
