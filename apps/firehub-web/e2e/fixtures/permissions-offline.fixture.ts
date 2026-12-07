import type { Page, Route } from '@playwright/test';

import { expect } from './auth.fixture';

/**
 * WD-1234: 권한 조회(GET /auth/me/permissions)가 오프라인으로 멈춘(pending + paused) 상태를 만드는 공용 헬퍼.
 * 왜: 응답을 붙잡아 둔 채로는 fetching 이라 「멈춤」 결함이 드러나지 않는다. 그래서 요청을 붙잡았다가 abort 하고
 * 곧바로 오프라인으로 바꿔, TanStack Query 의 1초 재시도가 오프라인에서 멈추게(paused) 한다.
 */

/**
 * 브라우저 오프라인을 흉내 낸다 — navigator.onLine 과 offline/online 이벤트만 바꾼다(onlineManager 가 이 이벤트를 따른다).
 * 실제 네트워크를 끊지 않아 lazy 라우트 청크는 그대로 받아진다.
 */
export async function setBrowserOnline(page: Page, online: boolean) {
  await page.evaluate((value) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
    window.dispatchEvent(new Event(value ? 'online' : 'offline'));
  }, online);
}

/** 재시도(약 1초)가 나가거나 멈출 만큼 기다리는 시간 — 「재시도가 나가지 않았다」를 셀 때 쓴다 */
export const PAUSE_SETTLE_MS = 1500;

/**
 * 탭 보임/숨김을 흉내 낸다 — document.visibilityState 와 visibilitychange 이벤트만 바꾼다(focusManager 가 이 이벤트를 따른다).
 * 숨긴 동안 TanStack Query 의 재시도는 온라인이어도 멈춘다(paused) — WD-1234 리뷰 후속 재현용.
 */
export async function setTabVisible(page: Page, visible: boolean) {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (value ? 'visible' : 'hidden'),
    });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !value });
    // focusManager 는 window 에서 듣는다 — bubbles 로 document 에서 window 까지 올린다
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  }, visible);
}

/**
 * 권한 조회를 멈춘 채로 path 를 연다.
 * @param permissions 나중에 open() 한 뒤 응답할 권한 코드
 * @param beforeAbort 요청을 붙잡은 뒤 abort 하기 전에 기다릴 조건(화면이 그려지는 지점) — 생략하면 요청이 붙잡히는 즉시 진행
 * @param goOffline abort 뒤 오프라인으로 바꿀지 — false 면 온라인 그대로 둔다(탭 숨김으로만 멈추게 할 때)
 * @returns open: 연결 복구 + 권한 응답 허용, hits: 권한 요청이 라우트 핸들러에 닿은 횟수
 */
export async function pausePermissionsQuery(
  page: Page,
  path: string,
  permissions: string[],
  beforeAbort?: () => Promise<void>,
  goOffline = true,
) {
  const held: Route[] = [];
  let hits = 0;
  let allow = false;
  await page.route('**/api/v1/auth/me/permissions', (route) => {
    hits += 1;
    if (!allow) {
      held.push(route);
      return;
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(permissions),
    });
  });

  await page.goto(path);
  // 요청이 실제로 붙잡힌 뒤에만 abort 한다 — 비어 있으면 abort 할 것이 없어 멈춤 상태가 만들어지지 않는다
  await expect.poll(() => held.length).toBeGreaterThan(0);
  if (beforeAbort) await beforeAbort();

  await Promise.all(held.map((route) => route.abort('failed')));
  if (goOffline) await setBrowserOnline(page, false);
  // 재시도(약 1초)가 멈출 시간을 준다
  await page.waitForTimeout(PAUSE_SETTLE_MS);
  // 재시도가 나가지 않고 멈췄다는 증거 — 핸들러에 닿은 요청은 처음 하나뿐이어야 한다
  expect(hits).toBe(1);

  return {
    hits: () => hits,
    open: async () => {
      allow = true;
      await setBrowserOnline(page, true);
    },
  };
}

/**
 * 권한 조회를 「받은 적 없이 실패 → 다시 시도 뒤 성공」으로 모킹한다(WD-1238·WD-1240).
 * 반환한 succeed() 를 부르기 전까지는 500, 그 뒤부터 granted 를 200 으로 준다.
 * react-query 의 자동 재시도 횟수가 정해져 있지 않아 횟수 기반(mockFailThenSucceed) 대신 플래그로 전환한다.
 */
export async function mockPermissionsFailThenSucceed(page: Page, granted: string[]) {
  let fail = true;
  await page.route('**/api/v1/auth/me/permissions', async (route) => {
    if (fail) {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'boom' }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(granted) });
  });
  return {
    succeed: () => {
      fail = false;
    },
  };
}
