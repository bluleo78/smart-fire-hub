// 워커 안에서 문서를 이어 쓰는 E2E page(WD-1431, 원본 smart-workplace WP-1002 df37ba913·d6bce8ee6·0b5cf2647 의 reuse-app.ts 이식).
// 기본으로 끈다 — E2E_REUSE_APP=1 일 때만 켠다(옵트인). 켬이 시간은 줄이지만 flaky 를 늘려 이슈 기준(「flaky 를 늘리면 기본으로 켜지 않는다」)에 따라
// 기본 끔이다(측정은 apps/firehub-web/CLAUDE.md 「E2E 앱 이어 쓰기」). E2E_COVERAGE=1 이면 켜도 늘 끈다 — 커버리지는 테스트마다 새 컨텍스트 경로로만 검증했다.
// 왜: 테스트마다 새 컨텍스트에서 page.goto 로 앱을 처음 열면 HTML·번들 해석·실행·첫 렌더를 매번 되풀이한다.
// 같은 워커의 다음 테스트는 문서를 그대로 두고 앱(React 트리)만 처음부터 다시 띄운다(main.tsx 의 __e2eRemount) —
// 쿼리 캐시·인증·화면 상태·localStorage·sessionStorage 는 테스트마다 처음 상태다.
//
// 문서 시작부터 손대야 하는 테스트는 알아서 예전처럼 연다: 테스트가 page.addInitScript·page.clock·exposeFunction·
// emulateMedia, 또는 context 의 시작 스크립트·권한·쿠키·라우트·오프라인 등을 쓰면 그 테스트는 「더럽힘」으로 표시돼 goto 가
// 실제로 문서를 새로 열고, 끝나면 그 컨텍스트를 버려 다음 테스트에 남지 않는다. API 감싸기로 잡히지 않는 더럽힘(evaluate 로
// navigator.onLine 을 바꾸는 등)은 markReusedPageDirty 로 직접 표시한다.
// 켬 전체에서 드러난 새는 곳(WD-1431): addStyleTag·addScriptTag(head 에 남음)도 더럽힘이고, page.route 가 앞 테스트들이 받아 둔
// 청크를 겨누면(모듈 캐시라 다시 요청하지 않음) 문서를 새로 연다(화면을 이미 만진 뒤면 던진다). evaluate 로 window·document 에 단
// 리스너는 테스트 끝에 뗀다 — 이 떼기는 V8 스택 문구에 기대므로 reuse-app-state-leak.spec.ts 의 카나리가 지킨다.
import {
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
  type PlaywrightWorkerArgs,
  type Request,
  type Route,
  test as playwrightBase,
  type TestInfo,
} from '@playwright/test';

import { REFRESH_LOCK_NAME } from '../../src/api/refresh-lock';

export const REUSE_APP = process.env.E2E_REUSE_APP === '1' && process.env.E2E_COVERAGE !== '1';

/** E2E_REUSE_DEBUG=1 이면 더럽힘 원인·문서 새로 열기·칸별 집계를 콘솔에 남긴다(이어 쓰기가 실제로 먹는지 볼 때). */
const DEBUG = process.env.E2E_REUSE_DEBUG === '1';

/** 다시 띄울 때 저장소로 줄 값을 쿠키로 넘기는 이름 — 문서를 새로 여는 첫 goto 에서 시작 스크립트가 읽는다. */
const STORAGE_COOKIE = '__e2e_ls';

/** 테스트 시작 저장소 값 — main.tsx __e2eRemount 의 storage 인자와 같은 모양(src/types/build-constants.d.ts). */
type StorageSeed = E2EStorageSeed;

/** 칸 하나의 집계 — 앱만 다시 띄운 수·문서를 새로 연 수. */
type SlotStats = {
  remount: number;
  fresh: number;
  /** page.route 가 받아 둔 청크를 겨눠 더럽힘이 된 수 — 넓은 라우트 조건의 오탐이 늘 보이게 워커 끝에 늘 찍는다(WD-1431 Task 4 리뷰 I1). */
  routeTargeted: number;
};

type Slot = {
  context: BrowserContext;
  page: Page;
  /** 이 문서에 앱이 한 번이라도 떴는가 — 그 뒤 goto 는 다시 띄우기로 바뀐다. */
  booted: boolean;
  /** 이번 테스트가 문서 시작부터 손댔는가 — goto 는 실제로 열고, 끝나면 컨텍스트를 버린다. */
  dirty: boolean;
  /** 이번 테스트의 저장소 시작 값(hasSession 등). */
  storage: StorageSeed;
  /** 이번 테스트에서 이미 goto 했는가 — 두 번째부터는 새로고침처럼 저장소를 그대로 두고 앱만 다시 띄운다. */
  navigated: boolean;
  /**
   * 이번 테스트의 첫 다시 띄우기가 쓴 히스토리 항목의 키(Navigation API) — 이 항목 앞은 앞 테스트들의 항목이다. 다시 띄우기로 열지
   * 않았으면 null. 원본은 라우터 idx === 0 으로 보았지만, 테스트 안의 하드 리로드(로그아웃의 /login 리로드 등)도 idx 를 0 으로 되돌려
   * 첫 항목이 아닌데 about:blank 로 나갔다(WD-1431) — 항목 키는 리로드·replace 에도 그대로라 첫 항목만 가린다.
   */
  firstEntryKey: string | null;
  /** 이번 테스트가 단 page 이벤트 리스너 — 끝나면 뗀다. */
  listeners: Array<[string, (...args: unknown[]) => void]>;
  /** 이번 테스트가 context 에 단 이벤트 리스너(context.on('page') 등) — page 리스너처럼 끝나면 뗀다(WD-1431 리뷰 후속). */
  contextListeners: Array<[string, (...args: unknown[]) => void]>;
  viewport: { width: number; height: number } | null;
  /** 터치 기기 컨텍스트인가(hasTouch) — 호버 자리 비우기를 건너뛰고 핀치 확대를 되돌린다(원본 그대로, 지금 이 저장소 사용 0건). */
  hasTouch: boolean;
  stats: SlotStats;
  /** 지금 문서가 받은 스크립트·스타일시트 주소 — 문서를 새로 열면 비운다(page.route 감싸기가 본다, WD-1431). */
  loadedAssets: Set<string>;
  /** 그중 앞 테스트들이 받아 둔 것 — 모듈 캐시에 이미 있어 이번 테스트의 라우트로는 다시 붙잡을 수 없다. */
  inheritedAssets: Set<string>;
  /** 감싸기 전 context.newCDPSession — 시작 정리가 쓰면 더럽힘으로 치지 않게(WD-1431). */
  newCDPSession: BrowserContext['newCDPSession'];
  /** 앱 출처(baseURL 의 origin) — 테스트가 이 출처 밖에서 끝났는지 가린다(WD-1431 리뷰 3). baseURL 이 없으면 null. */
  appOrigin: string | null;
};

const emptyStorage = (): StorageSeed => ({ local: {}, session: {} });

/** page.route 의 주소 조건·핸들러 모양(Playwright 공개 타입에 이름이 없어 적는다). */
type RouteUrl = Parameters<Page['route']>[0];
type RouteHandler = (route: Route, request: Request) => unknown;

/** glob 문자열을 정규식으로 — Playwright 의 `**`(아무 글자)·`*`(/ 를 뺀 글자)·`?`·`{a,b}` 만 다룬다. */
function globToRegExp(glob: string): RegExp {
  let pattern = '';
  let inGroup = false;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      const double = glob[i + 1] === '*';
      if (double) i++;
      pattern += double ? '.*' : '[^/]*';
    } else if (c === '?') pattern += '.';
    else if (c === '{') {
      inGroup = true;
      pattern += '(';
    } else if (c === '}' && inGroup) {
      inGroup = false;
      pattern += ')';
    } else if (c === ',' && inGroup) pattern += '|';
    else pattern += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${pattern}$`);
}

/** 청크(스크립트·스타일시트) 요청인가 — 모듈 캐시에 남아 다시 띄워도 다시 받지 않는 것(WD-1431). */
function isChunkRequest(request: Request): boolean {
  const type = request.resourceType();
  return type === 'script' || type === 'stylesheet';
}

/**
 * 라우트 주소 조건을 「이 주소에 걸리는가」 판정 함수로 한 번 바꾼다(page.route 감싸기가 「이미 받은 청크를 겨누는가」를 볼 때만 쓴다).
 * 받아 둔 청크마다 glob 을 다시 풀지 않게 라우트 한 번에 한 번만 만든다.
 * 어림셈이다 — glob 은 Playwright 와 조금 다르게 푼다(상대 glob 을 baseURL 로 풀지 않는 등). 놓치면 그 테스트가 예전처럼 어긋날 수 있을
 * 뿐이고, 지금 청크를 겨누는 라우트는 모두 정규식·함수 조건이다.
 * 함수 조건이 던지면 걸리지 않은 것으로 본다. glob 이 없는 문자열은 baseURL 기준으로 풀어 그대로 비교한다.
 */
function routeUrlMatcher(matcher: RouteUrl, baseURL: string | undefined): (url: string) => boolean {
  if (matcher instanceof RegExp) {
    return (url) => {
      matcher.lastIndex = 0;
      return matcher.test(url);
    };
  }
  if (typeof matcher === 'function') {
    return (url) => {
      try {
        return !!(matcher as (u: URL) => boolean)(new URL(url));
      } catch {
        return false;
      }
    };
  }
  // URLPattern 조건(이 저장소 사용 0건)
  if (typeof matcher !== 'string') {
    const pattern = matcher as unknown as { test: (u: string) => boolean };
    return (url) => pattern.test(url);
  }
  if (!/[*?{]/.test(matcher)) {
    // baseURL 이 없으면 비교할 주소를 기준으로 풀어야 해서 주소마다 푼다
    return (url) => {
      try {
        return new URL(matcher, baseURL ?? url).href === url;
      } catch {
        return false;
      }
    };
  }
  const glob = globToRegExp(matcher);
  return (url) => glob.test(url);
}

const slotByPage = new WeakMap<Page, Slot>();
const slotByContext = new WeakMap<BrowserContext, Slot>();

/** 이 page 가 이어 쓰는 page 인가. */
export function isReusedPage(page: Page): boolean {
  return slotByPage.has(page);
}

/**
 * 이번 테스트의 저장소 시작 값을 정한다. 이어 쓰는 page 면 칸에 적어 두었다가 테스트의 첫 goto(다시 띄우기·새로 열기 모두)에서 넣고,
 * 아니면 addInitScript 로 문서마다 넣는다(이어 쓰기를 끈 실행).
 */
export async function setReusedStorage(page: Page, key: string, value: string, area: 'local' | 'session' = 'local'): Promise<void> {
  const slot = slotByPage.get(page);
  if (slot) {
    slot.storage[area][key] = value;
    return;
  }
  await page.addInitScript(
    ([k, v, a]) => (a === 'session' ? window.sessionStorage : window.localStorage).setItem(k, v),
    [key, value, area] as const,
  );
}

/**
 * API 감싸기로 잡히지 않게 문서·전역 상태를 바꾼 테스트를 더럽힘으로 표시한다(evaluate 로 navigator.onLine·visibilityState 를
 * 바꾸거나, 문서를 열 때만 도는 스크립트에 목을 거는 경우). 이후 goto 는 실제로 열고, 끝나면 컨텍스트를 버린다.
 */
export function markReusedPageDirty(page: Page): void {
  const slot = slotByPage.get(page);
  if (!slot) return;
  if (DEBUG && !slot.dirty) console.log('[e2e reuse] dirty by markReusedPageDirty');
  slot.dirty = true;
}

// 문서 시작부터 손대는 API — 부르면 이번 테스트는 더럽힘(원본 목록 그대로).
// setContent 처럼 문서를 통째로 덮는 것은 일부러 넣지 않는다 — 컨텍스트는 멀쩡해 버릴 까닭이 없고, 아래 goto 가
// 다시 띄울 앱이 문서에 없음을 보고 같은 컨텍스트에서 문서를 새로 연다(원본 WP-1516).
// addStyleTag·addScriptTag 는 <head> 에 태그를 남기는데, 다시 띄우기는 body 만 치우고 head 는 손대지 않는다(Vite 가 넣은 스타일도
// head 에 있어 함부로 걷을 수 없다) — 앞 테스트의 letter-spacing 스타일이 다음 테스트의 breadcrumb 폭을 바꿨다(WD-1431).
const DIRTY_PAGE_METHODS = [
  'addInitScript',
  'exposeFunction',
  'exposeBinding',
  'emulateMedia',
  'setExtraHTTPHeaders',
  'routeWebSocket',
  'addStyleTag',
  'addScriptTag',
] as const;
const DIRTY_CLOCK_METHODS = ['install', 'setFixedTime', 'setSystemTime', 'fastForward', 'runFor', 'pauseAt', 'resume'] as const;
const DIRTY_CONTEXT_METHODS = [
  'addInitScript',
  'addCookies',
  'clearCookies',
  'grantPermissions',
  'clearPermissions',
  'route',
  'routeFromHAR',
  'routeWebSocket',
  'setOffline',
  'setGeolocation',
  'setExtraHTTPHeaders',
  'exposeFunction',
  'exposeBinding',
  'newPage',
  // CDP 세션으로 건 에뮬레이션(CPU 느리게 하기 등)은 세션이 살아 있는 동안 이 page 에 남는다 — 다시 띄우기로 되돌릴 수 없다(WD-1431).
  'newCDPSession',
] as const;

/**
 * on·once·addListener 로 단 리스너를 store() 가 돌려주는 목록에 모은다 — 테스트 끝에 그 목록대로 떼기 위해서다.
 * 목록은 테스트마다 새 배열로 바뀌므로(beginReusedTest·endReusedTest) 배열을 그대로 받지 않고 부를 때마다 읽는다.
 */
function trackListeners(target: Page | BrowserContext, store: () => Array<[string, (...args: unknown[]) => void]>) {
  for (const name of ['on', 'once', 'addListener'] as const) {
    const original = target[name].bind(target) as (event: string, fn: (...args: unknown[]) => void) => unknown;
    (target as unknown as Record<string, unknown>)[name] = (event: string, fn: (...args: unknown[]) => void) => {
      store().push([event, fn]);
      return original(event, fn);
    };
  }
}

/** 워커당(옵션 조합당) 컨텍스트·page 하나를 만들고 API 를 감싼다. */
async function createSlot(browser: PlaywrightWorkerArgs['browser'], options: BrowserContextOptions, stats: SlotStats): Promise<Slot> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const slot: Slot = {
    context,
    page,
    booted: false,
    dirty: false,
    storage: emptyStorage(),
    navigated: false,
    firstEntryKey: null,
    listeners: [],
    contextListeners: [],
    viewport: page.viewportSize(),
    hasTouch: !!options.hasTouch,
    stats,
    loadedAssets: new Set(),
    inheritedAssets: new Set(),
    newCDPSession: context.newCDPSession.bind(context),
    appOrigin: options.baseURL ? new URL(options.baseURL).origin : null,
  };
  slotByPage.set(page, slot);
  slotByContext.set(context, slot);

  // 다시 띄우기 장치를 켜고(main.tsx 가 부팅 때 이 플래그를 본다), 문서를 새로 열 때는 쿠키로 받은 저장소 시작 값을 넣는다(쿠키는 바로 지운다).
  // 감싸기 전 원래 addInitScript 로 칸마다 한 번만 깐다.
  await page.addInitScript((cookieName) => {
    window.__E2E_REUSE_APP__ = true;
    const raw = document.cookie.split('; ').find((c) => c.startsWith(cookieName + '='));
    if (!raw) return;
    document.cookie = `${cookieName}=; path=/; max-age=0`;
    // 비우지는 않는다 — 시작 스크립트끼리의 순서는 정해져 있지 않아, 여기서 비우면 테스트가 단 시작 스크립트의 값까지 지울 수 있다.
    // 앞 테스트의 저장소는 goto 가 이동 전에 비운다.
    const values = JSON.parse(decodeURIComponent(raw.slice(cookieName.length + 1))) as E2EStorageSeed;
    for (const [key, value] of Object.entries(values.local)) window.localStorage.setItem(key, value);
    for (const [key, value] of Object.entries(values.session)) window.sessionStorage.setItem(key, value);
  }, STORAGE_COOKIE);

  // 테스트가 page.evaluate 안에서 window·document·<html>·<body> 에 단 리스너를 모아 두었다가 테스트 끝에 뗀다(WD-1431).
  // 왜: 이 넷은 다시 띄우기에도 그대로 남는 대상이라, 앞 테스트가 단 「Enter·Space 기본 동작 막기」 캡처 리스너가 다음 테스트의
  // 실제 Enter·Space(스텝 삽입·연결 끊기·이름 입력의 공백)를 삼켰다. 새 탭이면 문서와 함께 사라진다.
  // 가르는 기준: 리스너를 단 바로 위 호출 프레임이 Playwright evaluate 가 만든 함수(`eval at evaluate`)인가 — 앱 코드는 http 주소
  // 프레임, Playwright 주입 스크립트는 InjectedScript 프레임이라 걸리지 않는다(앱 코드를 evaluate 가 불러 단 리스너도 앱 프레임이 위라 둔다).
  // 시작 스크립트(addInitScript)가 단 것은 이미 더럽힘이라 컨텍스트째 버려진다.
  await page.addInitScript(() => {
    const added: Array<[EventTarget, string, EventListenerOrEventListenerObject, boolean | EventListenerOptions | undefined]> = [];
    const original = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (listener && (this === window || this === document || this === document.documentElement || this === document.body)) {
        // [0] 「Error」, [1] 이 감싸기, [2] 리스너를 단 호출처
        const caller = (new Error().stack ?? '').split('\n')[2] ?? '';
        if (caller.includes('eval at evaluate')) added.push([this, type, listener, options]);
      }
      return original.call(this, type, listener, options);
    };
    // 문서가 받은 사용자 입력(클릭·키·입력값) 수 — page.route 감싸기가 「테스트가 화면을 이미 만졌는가」를 본다(다시 띄우면 0 으로).
    window.__e2eInputCount = 0;
    for (const type of ['pointerdown', 'keydown', 'input']) {
      original.call(window, type, () => (window.__e2eInputCount = (window.__e2eInputCount ?? 0) + 1), true);
    }
    window.__e2eDropTestListeners = () => {
      for (const [target, type, listener, options] of added.splice(0)) target.removeEventListener(type, listener, options);
    };
  });

  // 이 fixture 가 직접 부르는 쿠키 넣기는 감싸기 전 원래 함수를 쓴다(더럽힘으로 치지 않게).
  const addCookies = context.addCookies.bind(context);
  const markDirty = <T extends object>(target: T, names: readonly string[]) => {
    for (const name of names) {
      const original = (target as Record<string, unknown>)[name];
      if (typeof original !== 'function') continue;
      (target as Record<string, unknown>)[name] = (...args: unknown[]) => {
        if (DEBUG && !slot.dirty) console.log(`[e2e reuse] dirty by ${name}`);
        slot.dirty = true;
        return (original as (...a: unknown[]) => unknown).apply(target, args);
      };
    }
  };
  markDirty(page, DIRTY_PAGE_METHODS);
  markDirty(page.clock, DIRTY_CLOCK_METHODS);
  markDirty(context, DIRTY_CONTEXT_METHODS);

  // 문서가 받은 스크립트·스타일시트를 적어 둔다 — page.route 감싸기(아래)가 「이미 모듈 캐시에 든 청크를 겨누는 라우트」를 가린다.
  // 메인 프레임이 문서를 새로 받으면 모듈 캐시도 새로 시작하므로 비운다. 아래 on 감싸기 전에 달아 테스트 끝 리스너 떼기에 걸리지 않는다.
  // (performance 리소스 항목은 버퍼 250개가 워커 중간에 차서 쓰지 않는다.)
  page.on('request', (request) => {
    if (isChunkRequest(request)) {
      slot.loadedAssets.add(request.url());
    } else if (request.resourceType() === 'document' && request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      slot.loadedAssets.clear();
      slot.inheritedAssets.clear();
    }
  });

  // 이벤트 리스너는 이번 테스트 것만 모아 두었다가 끝에 뗀다(다음 테스트의 요청·대화상자를 엿듣지 않게).
  // context 리스너(context.on('page') 등)도 같다 — 떼지 않으면 다음 테스트의 새 탭·팝업에도 앞 테스트의 콜백이 불린다(WD-1431 리뷰 후속).
  trackListeners(page, () => slot.listeners);
  trackListeners(context, () => slot.contextListeners);

  // goto — 앱이 이미 뜬 문서면 다시 띄우기, 아니면(첫 테스트·더럽힘) 실제로 연다.
  // 앞 테스트가 setContent·document.write 로 문서를 덮었거나 data:·다른 출처로 이동했으면 다시 띄울 앱이 없다(원본 WP-1516) —
  // __e2eRemount 가 없거나(다른 문서) false(옛 root 가 문서에서 떨어짐)를 돌리면 아래로 내려가 같은 컨텍스트에서 문서를 실제로 연다.
  // 컨텍스트 상태(쿠키·권한 등)는 그대로라 버리지 않는다. 다만 앞 테스트가 data:·다른 출처에서 끝났으면 endReusedTest 가 이미
  // 컨텍스트를 버려(앱 출처 저장소를 비울 수 없어서, WD-1431 리뷰 3) 이 길은 같은 테스트 안의 이동과 setContent·document.write 만 탄다.
  const originalGoto = page.goto.bind(page);
  // 지금 히스토리 항목의 키 — goBack 감싸기가 「이번 테스트의 첫 항목」을 가리는 데 쓴다.
  const currentEntryKey = () =>
    page.evaluate(() => window.navigation?.currentEntry?.key ?? null).catch(() => null);
  page.goto = async (url, gotoOptions) => {
    const target = new URL(url, options.baseURL);
    const sameOrigin = target.origin === new URL(options.baseURL ?? target.origin).origin;
    if (slot.booted && !slot.dirty && sameOrigin && !page.url().startsWith('about:')) {
      let remounted = false;
      try {
        // 테스트 안 두 번째부터의 goto 는 실제 goto 처럼 히스토리 항목을 하나 더 쌓고 그 위에 다시 띄운다 — __e2eRemount 는 지금 항목을
        // replaceState 로 바꾸므로, 그대로면 이 테스트의 이동이 한 항목으로 겹쳐 「뒤로」가 실제 탭과 다른 곳(테스트 첫 항목 앞)으로
        // 간다(logout-session-reset 「뒤로」, WD-1431). 라우터는 pushState 를 듣지 않고 곧 내려가므로 화면에는 영향이 없다.
        remounted = await page.evaluate(
          async ([path, storage, push]) => {
            if (!window.__e2eRemount) return false;
            if (push) window.history.pushState(null, '', window.location.href);
            const ok = await window.__e2eRemount(path, storage);
            // 다시 띄운 앱은 아직 아무도 만지지 않았다(page.route 감싸기가 본다)
            if (ok) window.__e2eInputCount = 0;
            return ok;
          },
          [target.pathname + target.search + target.hash, slot.navigated ? null : slot.storage, slot.navigated] as const,
        );
      } catch (error) {
        // 다시 띄우기가 도중에 던졌다(리셋 실패 등) — 앱이 반쯤 내려간 문서를 믿을 수 없으니 이번 테스트는 문서를 실제로 열고,
        // 끝나면 컨텍스트를 버린다(WD-1431 Task 1 리뷰 Minor #1).
        slot.dirty = true;
        if (DEBUG) console.log(`[e2e reuse] remount threw — opening fresh: ${String(error)}`);
      }
      if (remounted) {
        if (!slot.navigated) slot.firstEntryKey = await currentEntryKey();
        slot.navigated = true;
        slot.stats.remount++;
        return null;
      }
      if (DEBUG && !slot.dirty) console.log('[e2e reuse] remount skipped — document replaced, opening fresh');
    }
    // 테스트의 첫 이동일 때만 저장소 시작 값을 넘긴다 — 두 번째부터는 새로고침처럼 저장소를 그대로 둔다.
    // 앞 테스트가 이 출처에 남긴 저장소는 이동 전에 비운다(새 탭이면 비어 있다).
    if (!slot.navigated && slot.booted && page.url().startsWith(target.origin)) {
      await page.evaluate(() => {
        window.localStorage.clear();
        window.sessionStorage.clear();
      });
    }
    // 씨앗 쿠키는 앱 출처로 가는 첫 이동에만 넣는다 — about:blank·data: 는 origin 이 'null' 이라 addCookies 가 던지고, 다른 출처면 쿠키가
    // 엉뚱한 출처에 붙은 채 첫 이동이 끝나 다음 앱 이동이 씨앗 없이(로그아웃 상태로) 뜬다(WD-1431 리뷰 2).
    if (!slot.navigated && sameOrigin) await addCookies([{ name: STORAGE_COOKIE, value: encodeURIComponent(JSON.stringify(slot.storage)), url: target.origin }]);
    slot.stats.fresh++;
    // 이 문서에 앞 테스트들의 항목이 쌓여 있는가 — 앱이 이미 떴던 칸(더럽힘·문서 덮음으로 실제로 여는 경우)이면 그렇다.
    const hasEarlierEntries = slot.booted;
    const response = await originalGoto(url, gotoOptions);
    // 테스트의 첫 이동을 실제로 열었어도 같은 탭의 히스토리에는 앞 테스트들의 항목이 남는다 — 이 항목을 첫 항목으로 남겨
    // goBack 이 앞 테스트의 화면으로 가지 않고 새 탭처럼 about:blank 로 나가게 한다(WD-1431 셀프 리뷰 2). 새 컨텍스트의 첫 이동은
    // 앞 항목이 about:blank 하나뿐이라 브라우저 그대로 둔다.
    if (!slot.navigated && hasEarlierEntries && sameOrigin) slot.firstEntryKey = await currentEntryKey();
    // 앱 출처로 처음 간 이동만 「첫 이동」이다 — 앱 밖 주소로 먼저 가면 씨앗 쿠키·시작 저장소를 첫 앱 출처 이동까지 미룬다.
    if (sameOrigin) {
      slot.booted = true;
      slot.navigated = true;
    }
    return response;
  };

  // goBack — 이번 테스트의 첫 항목(firstEntryKey)에서 뒤로 가면 새 탭은 about:blank 로 나가지만, 이어 쓰는 문서는
  // 앞 테스트의 마지막 주소로 간다. 새 탭과 같게 about:blank 로 보내고, 문서가 바뀌었으니 끝나면 컨텍스트를 버린다.
  const originalGoBack = page.goBack.bind(page);
  page.goBack = async (goBackOptions) => {
    const firstEntryKey = slot.firstEntryKey;
    if (firstEntryKey && (await currentEntryKey()) === firstEntryKey) {
      slot.dirty = true;
      await originalGoto('about:blank');
      return null;
    }
    return originalGoBack(goBackOptions);
  };

  // page.route — 지연 청크(lazy 화면·패널 코드)를 붙잡거나 끊는 테스트는 새 탭이라야 뜻이 있다: 이어 쓰는 문서에서는 앞 테스트가 이미
  // 그 청크를 받아 모듈 캐시에 들어 있어 동적 import 가 요청을 다시 내지 않고, 라우트는 끝내 불리지 않는다(알림 패널 「코드를 못 받으면」·
  // 사이드 패널 지연 폴백·생성 화면의 상세/홈 청크 붙잡기가 이래서 어긋났다, WD-1431).
  // - 라우트가 앞 테스트들이 받아 둔 스크립트·스타일시트를 겨누면 더럽힘이다.
  //   · 아직 이동 전이면 다음 goto 가 문서를 새로 연다.
  //   · 이동했어도 화면을 아직 만지지 않았으면(beforeEach 의 goto 뿐 — 클릭·키·입력 0회) 그 자리에서 문서를 새로 연다. 잃을 화면 상태가 없어
  //     「새 탭에서 라우트를 걸고 이동한 것」과 같다.
  //   · 이미 화면을 만졌으면 몰래 새로 열지 않고 던진다 — 새로 열면 열린 대화상자·입력·캐시가 사라져 테스트의 뜻이 바뀐다(Task 4 리뷰 I1).
  //     그 테스트 맨 앞에 markReusedPageDirty(page) 를 두라는 문구로 알린다.
  // - 라우트 핸들러가 스크립트·스타일시트 요청을 실제로 받았으면 그 모듈 캐시 상태(끊김·늦음)가 다음 테스트로 새지 않게 더럽힘이다.
  // - 핸들러를 감싸므로 page.unroute(url, handler) 가 같은 감싼 함수를 찾도록 핸들러→감싼 함수 짝을 둔다(리뷰 M1).
  const wrappedHandlers = new WeakMap<RouteHandler, RouteHandler>();
  const wrapHandler = (handler: RouteHandler): RouteHandler => {
    let wrapped = wrappedHandlers.get(handler);
    if (!wrapped) {
      wrapped = (route, request) => {
        if (isChunkRequest(request)) {
          if (DEBUG && !slot.dirty) console.log(`[e2e reuse] dirty by route handling ${request.resourceType()} ${request.url()}`);
          slot.dirty = true;
        }
        return handler(route, request);
      };
      wrappedHandlers.set(handler, wrapped);
    }
    return wrapped;
  };
  const originalRoute = page.route.bind(page);
  page.route = async (url, handler, routeOptions) => {
    const disposable = await originalRoute(url, wrapHandler(handler), routeOptions);
    const matches = routeUrlMatcher(url, options.baseURL);
    let hit: string | undefined;
    for (const asset of slot.inheritedAssets) {
      if (matches(asset)) {
        hit = asset;
        break;
      }
    }
    if (!hit) return disposable;
    slot.dirty = true;
    slot.stats.routeTargeted++;
    if (slot.navigated && !page.url().startsWith('about:')) {
      const inputs = await page.evaluate(() => window.__e2eInputCount ?? 0).catch(() => 0);
      if (inputs > 0) {
        throw new Error(
          `[e2e reuse] page.route 가 이 문서가 이미 받아 둔 ${hit} 를 겨누는데, 테스트가 화면을 이미 만졌다(입력 ${inputs}회) — ` +
            '이어 쓰는 문서의 모듈 캐시라 라우트가 불리지 않는다. 이 테스트 맨 앞(첫 goto 전)에 markReusedPageDirty(page) 를 두어 새 문서에서 열라(WD-1431).',
        );
      }
      console.log(`[e2e reuse] page.route 가 받아 둔 청크를 겨눠 문서를 새로 연다(화면 손대기 전): ${hit}`);
      slot.stats.fresh++;
      await originalGoto(page.url());
      // 화면을 만지기 전이라 「새 탭에서 라우트를 걸고 이 주소로 연 것」과 같다 — 새로 연 항목을 이번 테스트의 첫 항목으로 삼아
      // goBack 이 앞 테스트의 화면으로 가지 않게 한다(리뷰 M4 의 null 은 감싸기를 꺼 앞 테스트 항목으로 갔다, WD-1431 셀프 리뷰 2).
      slot.firstEntryKey = await currentEntryKey();
    } else {
      console.log(`[e2e reuse] page.route 가 받아 둔 청크를 겨눠 다음 goto 가 문서를 새로 연다: ${hit}`);
    }
    return disposable;
  };
  const originalUnroute = page.unroute.bind(page);
  page.unroute = (url, handler) => originalUnroute(url, handler ? (wrappedHandlers.get(handler) ?? handler) : undefined);
  return slot;
}

type ReuseHolder = {
  get: (options: BrowserContextOptions) => Promise<Slot>;
  discard: (slot: Slot) => Promise<void>;
};

/**
 * 워커 fixture 본체 — 브라우저 설정(뷰포트·로캘·시간대 등) 조합마다 컨텍스트 하나를 이어 쓴다. 파일이 test.use 로 설정을 바꾸면
 * 그 조합의 컨텍스트를 따로 만들어 쓰므로 설정이 섞이지 않는다. 워커가 끝날 때 모두 닫는다.
 */
/* eslint-disable react-hooks/rules-of-hooks -- Playwright fixture의 use()는 React Hook이 아님 */
async function reuseSlotFixture({ browser }: PlaywrightWorkerArgs, use: (holder: ReuseHolder) => Promise<void>) {
  const slots = new Map<string, Slot>();
  // 칸(옵션 조합)별 집계 — 버린 컨텍스트를 같은 조합으로 다시 만들어도 이어서 센다.
  const statsByKey = new Map<string, SlotStats>();
  const holder: ReuseHolder = {
    get: async (options) => {
      const key = JSON.stringify(options);
      let slot = slots.get(key);
      if (!slot || slot.page.isClosed()) {
        let stats = statsByKey.get(key);
        if (!stats) {
          stats = { remount: 0, fresh: 0, routeTargeted: 0 };
          statsByKey.set(key, stats);
        }
        slot = await createSlot(browser, options, stats);
        slots.set(key, slot);
      }
      return slot;
    },
    discard: async (slot) => {
      for (const [key, value] of slots) if (value === slot) slots.delete(key);
      await slot.context.close().catch(() => {});
    },
  };
  await use(holder);
  for (const slot of slots.values()) await slot.context.close().catch(() => {});
  // 라우트가 받아 둔 청크를 겨눈 수는 늘 찍는다 — 0 이 아니면 어느 테스트인지는 그때마다 찍은 줄에 있다.
  let routeTargeted = 0;
  for (const stats of statsByKey.values()) routeTargeted += stats.routeTargeted;
  if (routeTargeted > 0) console.log(`[e2e reuse] 워커 집계: page.route 가 받아 둔 청크를 겨눠 더럽힘이 된 테스트 ${routeTargeted}건`);
  if (DEBUG) {
    let index = 0;
    for (const [key, stats] of statsByKey) {
      const { viewport, timezoneId, locale } = JSON.parse(key) as BrowserContextOptions;
      console.log(`[e2e reuse] slot#${index++} remount=${stats.remount} fresh=${stats.fresh} ${JSON.stringify({ viewport, timezoneId, locale })}`);
    }
  }
}
/* eslint-enable react-hooks/rules-of-hooks */

/** 테스트 시작 — 앞 테스트의 라우트를 걷고 뷰포트·상태를 되돌린다. 목은 이 뒤에 auth fixture 등이 다시 깐다. */
async function beginReusedTest(slot: Slot) {
  slot.dirty = false;
  slot.navigated = false;
  slot.firstEntryKey = null;
  slot.storage = emptyStorage();
  slot.listeners = [];
  slot.contextListeners = [];
  // 지금까지 이 문서가 받은 스크립트·스타일시트는 모두 앞 테스트들 몫이다 — 이번 테스트의 page.route 가 이것을 겨누면 문서를 새로 연다(WD-1431).
  for (const asset of slot.loadedAssets) slot.inheritedAssets.add(asset);
  await slot.page.unrouteAll({ behavior: 'ignoreErrors' });
  // 앞 테스트가 남긴 저장소를 비운다 — goto 는 이동 때 비우지만, page 없이 context.newPage 로 새 탭을 여는 테스트는 그 길을 거치지
  // 않아 앞 테스트의 localStorage 를 이어받는다(새 컨텍스트라면 비어 있다, WD-1431). 앱 밖 주소(about:blank 등)면 비울 것이 없다.
  // 새로 만든 탭(앱이 아직 안 뜸)은 되돌릴 것이 없다 — 아래 정리는 모두 이어 쓰는 문서에만 한다.
  if (slot.booted) {
    await slot.page
      .evaluate(() => {
        window.localStorage.clear();
        window.sessionStorage.clear();
      })
      .catch(() => {});
    // 앞 테스트가 마우스를 올려 둔 자리를 비운다 — 앱을 다시 띄워도 마우스가 이미 그 요소 위에 있으면 브라우저가 호버 이벤트를
    // 새로 내지 않아, 「올리면 나타난다」류 단언이 새 문서에서 어긋난다.
    // 터치 기기에는 호버가 없고, 새로 만든 탭은 비울 자리가 없다 — 이때 마우스를 움직이면 오히려 포인터 이벤트가 생긴다.
    if (!slot.hasTouch) await slot.page.mouse.move(0, 0);
    // 브라우저는 마지막 입력이 마우스였는지 키보드였는지를 문서가 바뀌어도 기억해, 스크립트로 준 초점의 :focus-visible 이 달라진다.
    // 새 탭은 키보드 쪽으로 본다 — 아무 동작에도 묶이지 않은 키(이 앱에 F9 단축키 없음)를 한 번 눌러 같은 상태로 돌린다.
    await slot.page.keyboard.press('F9');
    // 앞 테스트가 핀치·두 번 탭으로 확대한 배율은 문서를 다시 그려도 남는다 — 새 탭처럼 1배로 되돌린다.
    if (slot.hasTouch) {
      const cdp = await slot.newCDPSession(slot.page);
      await cdp.send('Emulation.resetPageScaleFactor').finally(() => cdp.detach());
    }
  }
  // 원본의 「서비스워커를 켠 컨텍스트는 늘 더럽힘」 분기는 뺐다 — 원본 설정은 serviceWorkers: 'block' 이 기본이지만 이 저장소 설정은
  // Playwright 기본('allow')이라 그대로 두면 모든 테스트가 더럽힘이 된다. 이 앱은 서비스워커를 등록하지 않는다(src 사용 0건).
  // 앞 테스트가 setViewportSize 로 바꾼 크기를 칸의 처음 크기로 되돌린다.
  if (slot.viewport) {
    const now = slot.page.viewportSize();
    if (!now || now.width !== slot.viewport.width || now.height !== slot.viewport.height) await slot.page.setViewportSize(slot.viewport);
  }
}

/** 테스트 끝 — 리스너·라우트를 걷고, 더럽혔거나 실패했으면 컨텍스트를 버린다(다음 테스트·재시도는 새로 연다). */
async function endReusedTest(slot: Slot, testInfo: TestInfo, discard: (slot: Slot) => Promise<void>) {
  for (const [event, fn] of slot.listeners) slot.page.off(event as 'request', fn);
  slot.listeners = [];
  // context 리스너도 뗀다 — 감싸기로 모은 것만 뗀다(fixture 는 context 에 리스너를 달지 않는다).
  for (const [event, fn] of slot.contextListeners) slot.context.off(event as 'page', fn);
  slot.contextListeners = [];
  const failed = testInfo.status !== testInfo.expectedStatus;
  // 앱이 연 팝업(window.open·target=_blank)·context.newPage 로 연 탭이 남아 있으면 버린다 — 다음 테스트는 page 하나만 이어 쓴다고 보고
  // 시작하므로, 남은 탭은 다음 테스트의 새 탭·팝업 대기에 섞인다(WD-1431 리뷰 후속).
  if (!slot.dirty && !failed && !slot.page.isClosed() && slot.context.pages().filter((p) => !p.isClosed()).length > 1) {
    if (DEBUG) console.log('[e2e reuse] dirty by extra pages left open at test end — discarding context');
    slot.dirty = true;
  }
  // 앱을 띄운 문서가 앱 출처 밖(data:·about:·다른 출처)에서 끝났으면 버린다 — 다음 테스트의 시작 정리(저장소 비우기)는 그 문서에서
  // 앱 출처 저장소에 닿지 못하고(data: 는 localStorage 접근이 던진다), goto 도 앱 출처일 때만 비워, 다음 테스트가 앞 테스트들의
  // localStorage·sessionStorage 를 이어받았다(WD-1431 리뷰 3). 새 컨텍스트면 저장소가 비어 새 탭과 같다.
  // baseURL 이 없어 앱 출처를 모를 때(appOrigin null)도 http(s) 가 아닌 주소(data:·about:·file:)에서 끝났으면 버린다 — 검사가 조용히 빠지면
  // 앞 리뷰 3 의 저장소 이어받음이 돌아온다(WD-1431 리뷰 4).
  if (!slot.dirty && slot.booted && !slot.page.isClosed()) {
    const endUrl = slot.page.url();
    const endedOutsideApp = slot.appOrigin ? !endUrl.startsWith(slot.appOrigin + '/') : !/^https?:\/\//.test(endUrl);
    if (endedOutsideApp) {
      if (DEBUG) console.log(`[e2e reuse] dirty by ending outside app origin (${endUrl.slice(0, 40)}) — discarding context`);
      slot.dirty = true;
    }
  }
  if (slot.dirty || failed || slot.page.isClosed()) {
    await discard(slot);
    return;
  }
  // 라우트를 걷기 전에 앱을 내린다 — 언마운트 정리가 보내는 요청(SSE 끊기 등)이 이 테스트의 목에서 끝나고,
  // 다음 테스트의 요청 추적에 섞이지 않는다. 짧은 지연은 정리가 건 0초 타이머까지 돌게 한다.
  if (slot.booted) {
    // 토큰 갱신 잠금(Web Lock)은 문서가 쥔다 — 이 테스트가 /auth/refresh 를 붙잡은 채 끝나면 잠금이 풀리지 않아, 같은 문서에서
    // 다시 띄운 다음 테스트의 부팅 갱신이 잠금을 영원히 기다린다. 언마운트 정리 요청이 401 을 받아 갱신을 새로 시작할 수도 있으므로
    // 확인은 앱을 내리고 기다린 뒤에(같은 evaluate 안에서) 한다 — 쥐었거나 기다리는 요청이 있으면 문서를 버린다(WD-1431 셀프 리뷰 3·리뷰 후속).
    const refreshLockBusy = await slot.page
      .evaluate(async (name) => {
        window.__e2eUnmount?.();
        // 이 테스트가 evaluate 로 window·document 에 단 리스너를 뗀다(createSlot 의 시작 스크립트, WD-1431).
        window.__e2eDropTestListeners?.();
        await new Promise((r) => setTimeout(r, 50));
        const state = await navigator.locks?.query();
        return Boolean(state && [...(state.held ?? []), ...(state.pending ?? [])].some((lock) => lock.name === name));
      }, REFRESH_LOCK_NAME)
      .catch(() => false); // 앱 밖 주소(about:blank 등)면 내릴 앱도 확인할 잠금도 없다
    if (refreshLockBusy) {
      if (DEBUG) console.log(`[e2e reuse] dirty by ${REFRESH_LOCK_NAME} lock still held after unmount — discarding context`);
      await discard(slot);
      return;
    }
  }
  await slot.page.unrouteAll({ behavior: 'ignoreErrors' });
}

/**
 * 이어 쓰기를 켠 기본 test — page·context 를 워커 안에서 이어 쓴다. 브라우저 설정은 Playwright 기본 page 와 같은 option fixture 에서
 * 읽는다 — 파일의 test.use(뷰포트·시간대 등)가 그대로 먹는다. 꺼져 있으면 Playwright 기본(테스트마다 새 컨텍스트) 그대로다.
 * base.fixture 의 base 와 auth.fixture 의 test 가 이것을 바탕으로 해 같은 이어 쓰기 page 를 쓴다(원본은 auth.fixture 의 withReuse).
 */
/* eslint-disable react-hooks/rules-of-hooks -- Playwright fixture의 use()는 React Hook이 아님 */
export const withReuse = REUSE_APP
  ? playwrightBase.extend<object, { _reuseSlot: ReuseHolder }>({
      _reuseSlot: [reuseSlotFixture, { scope: 'worker' }],
      context: async (
        {
          _reuseSlot,
          contextOptions,
          baseURL,
          viewport,
          hasTouch,
          isMobile,
          deviceScaleFactor,
          userAgent,
          locale,
          timezoneId,
          colorScheme,
          serviceWorkers,
          permissions,
          geolocation,
          offline,
          extraHTTPHeaders,
          javaScriptEnabled,
          storageState,
          acceptDownloads,
          ignoreHTTPSErrors,
          bypassCSP,
          httpCredentials,
          proxy,
        },
        use,
        testInfo,
      ) => {
        const options = { ...contextOptions, baseURL, viewport, hasTouch, isMobile, deviceScaleFactor, userAgent, locale, timezoneId, colorScheme, serviceWorkers, permissions, geolocation, offline, extraHTTPHeaders, javaScriptEnabled, storageState, acceptDownloads, ignoreHTTPSErrors, bypassCSP, httpCredentials, proxy };
        // acceptDownloads 등은 Playwright 기본 context fixture 가 넘기는 옵션이다 — 빠뜨리면 이어 쓰기 켬/끔의 다운로드 허용·HTTPS 오류 무시·CSP 우회 등이 달라진다(WD-1431 Task 2 리뷰).
        // screen 은 Playwright 기본 context fixture 도 넘기지 않는 값(playwright/lib/index.js 에 없음)이라 켬/끔이 같아 넣지 않는다.
        // 시작·끝 정리는 page 가 아니라 context 에 둔다 — page 없이 context 만 받아 새 탭을 여는 테스트(multi-tab-logout 등)도
        // 더럽힘 초기화·컨텍스트 버리기를 거치게 한다(원본은 page 에 두어 그런 테스트가 앞 테스트의 저장소를 이어받았다, WD-1431).
        const slot = await _reuseSlot.get(options);
        // 시작 정리(뷰포트 되돌리기·CDP 등)가 던지면 반쯤 정리된 칸을 다음 테스트에 넘기지 않는다 — 칸을 버리고 에러를 그대로 올린다
        // (endReusedTest 의 버리기와 같은 길, WD-1431 Task 2 리뷰). 재시도는 새 컨텍스트에서 시작한다.
        try {
          await beginReusedTest(slot);
        } catch (error) {
          await _reuseSlot.discard(slot);
          throw error;
        }
        await use(slot.context);
        await endReusedTest(slot, testInfo, _reuseSlot.discard);
      },
      page: async ({ context }, use) => {
        await use(slotByContext.get(context)!.page);
      },
    })
  : playwrightBase;
/* eslint-enable react-hooks/rules-of-hooks */
