/**
 * MSW 서버(WD-1429) — 화면 테스트가 네트워크 대신 쓰는 가짜 서버.
 * vitest.setup.ts 는 msw 를 import 하지 않고 `globalThis.__firehubMsw` 표식만 읽는다.
 * 그래야 MSW 를 쓰지 않는 단위 테스트가 msw 로딩 비용을 내지 않는다.
 */
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

/** 핸들러가 없던 요청 목록("GET /api/v1/…" 모양). afterEach 훅이 비우면서 있으면 테스트를 실패시킨다. */
export const unhandledRequests: string[] = [];

/**
 * 마지막 받이 — 테스트가 얹은 핸들러(server.use, 앞에 붙는다)가 받지 않은 요청을 모두 여기서 받는다.
 * 모아 두고 네트워크 오류로 끝낸다: 실제 네트워크(happy-dom 기본 origin localhost:3000)로 나가면
 * 그 자리에 떠 있는 다른 서비스가 진짜 POST·DELETE 를 받을 수 있기 때문이다.
 * 던지지 않고 모으는 이유: 앱 코드의 catch 에 삼켜져 놓치기 쉬워, afterEach 가 한꺼번에 실패로 알린다.
 * 초기 핸들러라 server.resetHandlers() 뒤에도 남는다.
 */
const unhandledFallback = http.all('*', ({ request }) => {
  unhandledRequests.push(`${request.method} ${new URL(request.url).pathname}`);
  return HttpResponse.error();
});

/** 공용 서버 인스턴스 — 핸들러는 테스트마다 server.use 로 얹고 afterEach 에서 되돌린다. */
export const server = setupServer(unhandledFallback);

let started = false;

/** 서버를 한 번만 켠다(워커 하나당 한 번). 미처리 요청은 unhandledFallback 이 모으고 막는다. */
export function startMswServer(): void {
  if (started) return;
  started = true;
  server.listen({ onUnhandledRequest: 'bypass' });
  (globalThis as Record<string, unknown>).__firehubMsw = { server, unhandledRequests };
}
