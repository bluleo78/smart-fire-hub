// 출처: apps/firehub-web/e2e/fixtures/api-mock.ts 에서 복사(P7-c2a, R-2).
// PageResponse 헬퍼는 제거했다 — 플랫폼 평면 엔드포인트는 페이징 래퍼 없이 List<T> 를 준다.
import { expect, type Page } from '@playwright/test';

import { EXPECT_TIMEOUT_MS } from './timeouts';

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';

/** 캡처된 요청 정보 */
interface CapturedRequest {
  payload: unknown;
  url: URL;
  searchParams: URLSearchParams;
}

/** mockApi capture: true 반환 타입 */
export interface MockApiCapture {
  /** 캡처된 모든 요청 배열 */
  requests: CapturedRequest[];
  /** 마지막 캡처된 요청 */
  lastRequest: () => CapturedRequest | undefined;
  /** 다음 요청이 올 때까지 대기 (최대 10초) */
  waitForRequest: () => Promise<CapturedRequest>;
}

interface MockApiOptions {
  status?: number;
  headers?: Record<string, string>;
  /** true로 설정하면 MockApiCapture 객체를 반환하여 요청 캡처가 가능하다 */
  capture?: boolean;
}

/**
 * API 엔드포인트를 모킹한다. capture: true 옵션 사용 시 요청을 캡처할 수 있다.
 * @returns capture: true인 경우 MockApiCapture 반환, 아니면 void
 */
export async function mockApi(
  page: Page,
  method: HttpMethod,
  path: string,
  body: unknown,
  options: MockApiOptions & { capture: true },
): Promise<MockApiCapture>;
export async function mockApi(
  page: Page,
  method: HttpMethod,
  path: string,
  body: unknown,
  options?: MockApiOptions,
): Promise<void>;
export async function mockApi(
  page: Page,
  method: HttpMethod,
  path: string,
  body: unknown,
  options: MockApiOptions = {},
): Promise<MockApiCapture | void> {
  const { status = 200, headers = {}, capture = false } = options;

  // 캡처 객체 초기화
  const captured: CapturedRequest[] = [];
  let resolveWaiter: ((req: CapturedRequest) => void) | null = null;

  await page.route(
    (url) => url.pathname === path,
    (route) => {
      if (route.request().method() !== method) {
        return route.fallback();
      }

      // 요청 캡처
      if (capture) {
        const reqUrl = new URL(route.request().url());
        let payload: unknown = null;
        try {
          payload = route.request().postDataJSON();
        } catch {
          // GET 등 body가 없는 요청
          const postData = route.request().postData();
          payload = postData ?? null;
        }
        const capturedReq: CapturedRequest = {
          payload,
          url: reqUrl,
          searchParams: reqUrl.searchParams,
        };
        captured.push(capturedReq);
        if (resolveWaiter) {
          resolveWaiter(capturedReq);
          resolveWaiter = null;
        }
      }

      return route.fulfill({
        status,
        contentType: 'application/json',
        headers,
        body: JSON.stringify(body),
      });
    },
  );

  if (capture) {
    return {
      requests: captured,
      lastRequest: () => captured[captured.length - 1],
      waitForRequest: () => {
        // 이미 캡처된 요청이 있으면 마지막 반환
        if (captured.length > 0) {
          return Promise.resolve(captured[captured.length - 1]);
        }
        return new Promise<CapturedRequest>((resolve, reject) => {
          resolveWaiter = resolve;
          // expect 기본과 같은 상한 — 부하에서 expect 만 늘고 이 대기만 먼저 깨지지 않게(WD-1411 리뷰 후속)
          setTimeout(() => {
            resolveWaiter = null;
            reject(new Error(`mockApi capture timeout: ${method} ${path}`));
          }, EXPECT_TIMEOUT_MS);
        });
      },
    };
  }
}

/**
 * 테스트가 켜고 끌 수 있는 실패 모킹(WD-1351). failing 이 true 인 동안은 500(+ 사유 message)을, 아니면 정상 본문을 준다.
 * 호출 횟수가 아니라 스위치로 가르는 이유: 앱의 쿼리 재시도(실패 1회 재시도)가 한 번의 로드에 여러 요청을 만든다.
 * @returns setFailing 스위치와 도착한 요청 목록
 */
export async function mockApiFailable(
  page: Page,
  method: HttpMethod,
  path: string,
  okBody: unknown,
  failure: { message?: string; failing?: boolean } = {},
) {
  let failing = failure.failing ?? true;
  const requests: URL[] = [];
  await page.route(
    (url) => url.pathname === path,
    (route) => {
      if (route.request().method() !== method) return route.fallback();
      requests.push(new URL(route.request().url()));
      if (failing) {
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ status: 500, error: 'Internal Server Error', ...(failure.message ? { message: failure.message } : {}) }),
        });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(okBody) });
    },
  );
  return { setFailing: (value: boolean) => { failing = value; }, requests };
}

/**
 * 받아 둔 목록을 「오래된 캐시」로 만든 뒤 다른 메뉴로 갔다 돌아와 같은 키의 재조회를 일으킨다(WD-1351).
 * 앱 QueryClient 는 staleTime 30초·창 포커스 재조회 꺼짐이라 곧바로 돌아오면 재조회가 없다 —
 * 시계를 앞당겨(fastForward) 캐시를 stale 로 만든다. 호출 전에 테스트가 page.clock.install 을 해 두어야 한다.
 */
export async function revisitWithStaleCache(
  page: Page,
  awayLinkName: string,
  backLinkName: string,
  afterAging?: () => void,
) {
  await page.getByRole('link', { name: awayLinkName, exact: true }).click();
  // 지연 로딩 중에는 이전 화면이 마운트된 채 남으므로, 떠난 화면이 실제로 바뀐 뒤에 돌아와야 재조회가 일어난다
  await expect(page.getByRole('heading', { name: awayLinkName, exact: true })).toBeVisible();
  // WD-1612: 목록이 60초 주기로 다시 조회하므로, 목록을 떠난 뒤에 시계를 앞당긴다 — 머문 채 앞당기면 주기 조회가
  // 진행 중인 채 화면을 떠나 조회가 취소되고, 돌아온 재조회와 어긋난다. 실패 전환은 앞당긴 뒤(afterAging)에 한다.
  await page.clock.fastForward(120_000);
  afterAging?.();
  await page.getByRole('link', { name: backLinkName, exact: true }).click();
}
