// @vitest-environment jsdom
// WD-1426: tabindex=-1 인 main 에 초점이 가는지를 단언하는데 happy-dom 의 focus() 는 tabindex 를 따지지 않아 회귀를 못 잡으므로 jsdom 으로 고정한다.
import { afterEach, describe, expect, it } from 'vitest';

import { focusMainContent, isFocusDropped, isFocusLost, isMainContent, returnFocusWhenLost } from './focus-lost';

/** isFocusLost — body 뿐 아니라 건너뛰기 대상 main 으로 돌아온 포커스도 「잃음」으로 본다 (WD-968 리뷰 후속) */
describe('isFocusLost', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('activeElement 가 없거나 body 면 잃은 것이다', () => {
    expect(isFocusLost(null)).toBe(true);
    expect(isFocusLost(document.body)).toBe(true);
  });

  it('본문 main#main-content 자체에 있으면 잃은 것이다', () => {
    document.body.innerHTML = '<main id="main-content" tabindex="-1"><button>안</button></main>';
    const main = document.getElementById('main-content')!;
    main.focus();
    expect(document.activeElement).toBe(main);
    expect(isFocusLost()).toBe(true);
  });

  it('main 안의 컨트롤이나 다른 요소에 있으면 잃지 않은 것이다', () => {
    document.body.innerHTML = '<main id="main-content"><button>안</button></main>';
    const btn = document.querySelector('button')!;
    btn.focus();
    expect(isFocusLost()).toBe(false);
    // 같은 id 라도 main 이 아니면 본문 자리가 아니다
    const div = document.createElement('div');
    div.id = 'main-content';
    expect(isFocusLost(div)).toBe(false);
  });
});

/** isFocusDropped — body·null 만 true, 본문 main 은 잃음으로 보지 않는다(초점을 끌어오는 쪽용, WD-1138) */
describe('isFocusDropped', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('activeElement 가 없거나 body 면 떨어진 것이다', () => {
    expect(isFocusDropped(null)).toBe(true);
    expect(isFocusDropped(document.body)).toBe(true);
  });

  it('본문 main#main-content 에 있으면 떨어진 것이 아니다', () => {
    document.body.innerHTML = '<main id="main-content" tabindex="-1"></main>';
    const main = document.getElementById('main-content')!;
    main.focus();
    expect(isFocusDropped()).toBe(false);
    expect(isFocusLost()).toBe(true);
  });
});

/** isMainContent — main#main-content 만 true (body·null·같은 id 의 다른 태그는 false) */
describe('isMainContent', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('main#main-content 만 true 다', () => {
    document.body.innerHTML = '<main id="main-content"></main><div id="main-content"></div>';
    expect(isMainContent(document.querySelector('main'))).toBe(true);
    expect(isMainContent(document.querySelector('div'))).toBe(false);
    expect(isMainContent(document.body)).toBe(false);
    expect(isMainContent(null)).toBe(false);
  });
});

/** focusMainContent — tabindex 가 없을 때만 -1 을 붙이고 초점을 준다 (WD-1039) */
describe('focusMainContent', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('focusMainContent 는 tabindex 가 없는 main 에 tabindex=-1 을 붙이고 초점을 준다', () => {
    document.body.innerHTML = '<main id="main-content"></main>';
    const main = document.getElementById('main-content')!;
    focusMainContent(main);
    expect(main.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(main);
  });

  it('focusMainContent 는 이미 있는 tabindex 를 바꾸지 않는다', () => {
    document.body.innerHTML = '<main id="main-content" tabindex="-1"></main>';
    const main = document.getElementById('main-content')!;
    focusMainContent(main);
    expect(main.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(main);
  });
});

/** returnFocusWhenLost — 사용자가 누르거나 키를 치면 그만둔다 (WD-1875) */
describe('returnFocusWhenLost', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const frames = () => new Promise((resolve) => setTimeout(resolve, 100));

  function makeTarget() {
    document.body.innerHTML = '<button>칩</button>';
    return document.querySelector('button')!;
  }

  it('초점을 잃었으면 대상으로 돌려준다', async () => {
    const target = makeTarget();
    returnFocusWhenLost(target, 50);
    await frames();
    expect(document.activeElement).toBe(target);
  });

  it.each(['pointerdown', 'keydown'])('%s 뒤에는 끌어오지 않는다', async (type) => {
    const target = makeTarget();
    returnFocusWhenLost(target, 50);
    document.body.dispatchEvent(new Event(type, { bubbles: true }));
    await frames();
    expect(document.activeElement).toBe(document.body);
  });

  it('누르고 있는 키의 자동 반복에는 그만두지 않는다 (WD-1978)', async () => {
    const target = makeTarget();
    returnFocusWhenLost(target, 50);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, repeat: true }));
    await frames();
    expect(document.activeElement).toBe(target);
  });
});
