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

/**
 * 권한 조회를 멈춘 채로 path 를 연다.
 * @param permissions 나중에 open() 한 뒤 응답할 권한 코드
 * @param beforeAbort 요청을 붙잡은 뒤 abort 하기 전에 기다릴 조건(화면이 그려지는 지점) — 생략하면 요청이 붙잡히는 즉시 진행
 * @returns open: 연결 복구 + 권한 응답 허용, hits: 권한 요청이 라우트 핸들러에 닿은 횟수
 */
export async function pausePermissionsQuery(
  page: Page,
  path: string,
  permissions: string[],
  beforeAbort?: () => Promise<void>,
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
  await setBrowserOnline(page, false);
  // 재시도(약 1초)가 오프라인에서 멈출 시간을 준다
  await page.waitForTimeout(1500);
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
