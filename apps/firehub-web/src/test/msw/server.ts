/**
 * MSW 서버(WD-1429) — 화면·컴포넌트 테스트가 네트워크 대신 쓰는 가짜 서버.
 * renderScreen·renderPage 가 켜고, 그 밖의 *.test.tsx 는 vitest.setup.ts 의 beforeAll 이 자동으로 켠다(WD-1473).
 * vitest.setup.ts 는 이 모듈을 정적으로 import 하지 않고 `globalThis.__firehubMsw` 표식만 읽는다.
 * 그래야 *.test.ts 같이 MSW 를 안 켜는 단위 테스트가 msw 로딩 비용을 내지 않는다.
 */
import type { QueryClient } from '@tanstack/react-query';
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

/** 이 테스트에서 만든 QueryClient — settle() 이 진행 중 쿼리를 끝내려고 모은다. */
const trackedClients = new Set<QueryClient>();

/** mountWithQueryClient 가 만든 클라이언트를 등록한다 — afterEach 의 settle() 대상이 된다. */
export function trackQueryClient(client: QueryClient): void {
  trackedClients.add(client);
}

/** 모듈을 읽을 때의 진짜 setTimeout — 테스트가 vi.useFakeTimers() 를 켠 채 끝나도 settle() 이 멈추지 않게 한다. */
const realSetTimeout = globalThis.setTimeout;
const flushMacrotask = () => new Promise<void>((resolve) => realSetTimeout(resolve, 0));

/**
 * MSW 가 받았지만 아직 응답하지 않은 요청 — id → Request(WD-1562).
 * settle() 이 끝나기 전에 응답이 환경 해체 뒤로 밀리면 MSW 가 XHR 이벤트를 만들다 ProgressEvent 가 없어 처리 안 된 거절이 난다.
 * Request 를 그대로 두고, 상한을 넘겨 버릴 때만 "GET /api/v1/…" 로 만든다(요청마다 URL 을 파싱하지 않게).
 */
const inflightRequests = new Map<string, Request>();

/** 진행 중 요청을 기다리며 확인하는 간격(실제 시간). */
const TICK_MS = 10;

server.events.on('request:start', ({ request, requestId }) => {
  inflightRequests.set(requestId, request);
});
// 끝난 요청을 뺀다. 끊긴 요청도 request:end 까지 남긴다 — MSW 는 XHR abort 를 보지 않고 핸들러가 끝나면 응답 이벤트를 만든다
// (환경 해체 뒤면 같은 ReferenceError). 핸들러가 던지면 MSW 는 request:end 없이 unhandledException 만 내므로 거기서도 뺀다.
const dropInflight = ({ requestId }: { requestId: string }) => {
  inflightRequests.delete(requestId);
};
server.events.on('request:end', dropInflight);
server.events.on('unhandledException', dropInflight);

/**
 * 진행 중 요청이 빌 때까지 진짜 타이머로 기다린 뒤 응답 이벤트 전달까지 흘린다. 진행 중 요청이 없으면 바로 돌아온다.
 * 상한은 Date.now() 가 아니라 진짜 setTimeout 틱 횟수로 센다 — 시험이 vi.useFakeTimers() 를 켠 채 끝나면 Date 도 가짜라
 * 시각 비교 루프가 끝나지 않기 때문이다.
 */
async function drainInflight(maxWaitMs: number): Promise<void> {
  if (inflightRequests.size === 0) return;
  for (let tick = 0; tick < Math.ceil(maxWaitMs / TICK_MS) && inflightRequests.size > 0; tick += 1) {
    await new Promise<void>((resolve) => realSetTimeout(resolve, TICK_MS));
  }
  if (inflightRequests.size > 0) {
    // 풀지 않은 gate·끝나지 않는 핸들러 같은 의도된 미응답은 다음 시험의 settle 까지 끌고 가지 않는다.
    // 다만 상한보다 늦게라도 끝나는 핸들러는 환경 해체 뒤 같은 거절을 낼 수 있으니, 원인을 찾을 수 있게 버린 요청을 알린다.
    const dropped = [...inflightRequests.values()].map((r) => `${r.method} ${new URL(r.url).pathname}`);
    console.warn(`[msw settle] ${maxWaitMs}ms 안에 끝나지 않은 요청을 기다리지 않고 넘어갑니다: ${dropped.join(', ')}`);
    inflightRequests.clear();
  }
  // request:end 는 MSW 가 응답을 돌려주기 직전에 나고, XHR 의 load·loadend 이벤트는 그 뒤 respondWith 안의 await(본문 길이 계산·스트림 읽기)를
  // 지나서 나간다. 그래서 매크로태스크를 몇 번 더 흘려 이벤트 전달까지 끝낸다.
  for (let i = 0; i < 3; i += 1) await flushMacrotask();
}

/**
 * 테스트가 남긴 요청을 마무리한다(WD-1429 리뷰 후속).
 * cleanup() 뒤에도 lazy 라우트·refetchOnMount·재연결 요청이 늦게 나가면, 미처리 목록을 바로 읽을 때 놓쳤다가
 * 다음(무관한) 테스트에서 실패로 터진다. 그래서
 *  1) 매크로태스크 한 번을 먼저 흘려 이미 나간 요청이 마지막 받이에 닿아 기록되게 하고
 *     (먼저 취소하면 요청이 받이에 닿기 전에 끊겨 누출이 숨는다),
 *  2) 진행 중 쿼리를 취소·비워 그 뒤로 새 요청이 나가지 않게 한 다음
 *  3) 진행 중 MSW 요청이 끝날 때까지(상한 maxWaitMs, 실제 시간) 기다린 뒤 한 번 더 흘려 취소 처리까지 끝내고
 *     afterEach 가 목록을 읽게 한다. 진행 중 MSW 요청 대기(WD-1562) 이유: 환경 해체 뒤 늦게 온 응답을 MSW 가 이벤트로
 *     바꾸다 전역 ProgressEvent 가 없어 ReferenceError(처리 안 된 거절)가 나기 때문이다.
 */
export async function settle(maxWaitMs = 2000): Promise<void> {
  await flushMacrotask();
  const clients = [...trackedClients];
  trackedClients.clear();
  // 등록된 클라이언트가 없으면(대부분의 단위 시험) 취소할 것도 없으니 두 번째 흘림을 건너뛴다.
  if (clients.length > 0) {
    await Promise.all(clients.map((c) => c.cancelQueries()));
    for (const c of clients) c.clear();
    await flushMacrotask();
  }
  await drainInflight(maxWaitMs);
}

/** 서버를 한 번만 켠다(워커 하나당 한 번). 미처리 요청은 unhandledFallback 이 모으고 막는다. */
export function startMswServer(): void {
  if (started) return;
  started = true;
  // 평소에는 마지막 받이(unhandledFallback)가 먼저 가로채 이 값에 닿지 않는다. 받이가 빠지는 실수가 생겨도 조용히 실제 네트워크로
  // 나가지 않고(bypass) 오류가 나게 'error' 로 둔다(WD-1473). 미처리 요청을 시험 실패로 만드는 것은 받이 + afterEach 가 맡는다.
  server.listen({ onUnhandledRequest: 'error' });
  (globalThis as Record<string, unknown>).__firehubMsw = { server, unhandledRequests, settle };
}
