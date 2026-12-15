/**
 * 화면 시험 공용 단언·붙잡기 도구(WD-1438) — 요청 붙잡기, 「요청 없음」 대기, 조회 끝 대기, 토스트 단언.
 * 왜 따로 두나: 영역마다 헬퍼 파일에 같은 모양으로 복제되던 범용 도구를 페이지 모듈을 import 하지 않는 잎(leaf) 모듈로 모은다.
 * 이 파일은 앱 화면·다른 헬퍼를 import 하지 않아 가볍고 순환이 없다. data·analytics 헬퍼 통합은 후속이다.
 */
import { waitFor } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { expect } from 'vitest';

/** API 기본 경로 */
const API = '/api/v1';

/** 실제 시간으로 ms 만큼 기다린다 — 「일어나지 않았다」를 보기 전에 늦은 요청이 지나가게 할 때만 쓴다 */
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 붙잡은 요청 하나 — 주소(쿼리 포함)와 본문(JSON 이면 객체, 멀티파트면 FormData, 그 밖은 글자) */
export interface CapturedCall {
  url: URL;
  body: unknown;
}

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** 요청 본문을 형식에 맞게 읽는다 — 본문이 없으면 undefined */
async function readBody(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type') ?? '';
  if (type.includes('multipart/form-data')) return request.clone().formData();
  const text = await request.clone().text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * 요청을 붙잡는 핸들러 — 나간 요청을 calls 에 쌓고 respond 의 응답(기본 200 {})을 돌려준다.
 * @param method HTTP 메서드(대소문자 무관)
 * @param path /api/v1 뒤의 경로(예: '/proactive/jobs/1/disable')
 * @param respond 응답을 바꿀 때 — 호출 정보를 받는다(async 가능). Response 가 아닌 값을 돌려주면 HttpResponse.json 으로 감싼다. 기본은 200 빈 객체
 */
export function captureRequests(
  method: string,
  path: string,
  respond?: (call: CapturedCall) => unknown | Promise<unknown>,
): { handler: RequestHandler; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const handler = http[method.toLowerCase() as HttpMethod](`${API}${path}`, async ({ request }) => {
    const call: CapturedCall = { url: new URL(request.url), body: await readBody(request) };
    calls.push(call);
    if (!respond) return HttpResponse.json({});
    const result = await respond(call);
    return result instanceof Response ? result : HttpResponse.json(result as Parameters<typeof HttpResponse.json>[0]);
  });
  return { handler, calls };
}

/**
 * 「요청이 나가지 않았다」를 절대 기준으로 단언한다 — 기다리기 전과 기다린 뒤 모두 길이가 from(기본 0)과 같아야 한다.
 * 왜 기다리나: 동기로 보면 늦게 나가는 요청(디바운스·재조회)을 놓쳐 거짓으로 통과한다.
 * 왜 호출 시점 길이가 아니라 절대 기준인가: 호출 전에 이미 나간 요청을 「불변」으로 통과시키면 0건 단언이 약해진다.
 *   호출 전 요청이 정상적으로 이미 있는 곳(탭 복귀·폴링 기준 등)만 from 에 그 시점의 정확한 수를 명시한다.
 * 왜 함수도 받나: 여러 배열을 미리 합쳐 넘기면 합친 사본만 봐, 기다리는 동안 원본에 쌓인 늦은 요청을 놓친다. 함수는 대기 전·후에 각각 불러 그 시점의 값을 읽는다.
 * @param calls 붙잡힌 요청 배열(살아 있는 배열) 또는 그때그때 읽을 함수
 * @param ms 기다릴 시간 — 기본 300ms
 * @param opts.from 기대하는 기준 건수 — 기본 0
 */
export async function expectNoRequest(
  calls: readonly unknown[] | (() => readonly unknown[]),
  ms = 300,
  opts: { from?: number } = {},
): Promise<void> {
  const from = opts.from ?? 0;
  const read = () => (typeof calls === 'function' ? calls() : calls);
  expect(read(), '대기 전 요청 수가 기준(from)과 다르다').toHaveLength(from);
  await sleep(ms);
  expect(read(), '대기 중 요청이 추가로 나갔다').toHaveLength(from);
}

/**
 * 진행 중인 조회가 모두 끝날 때까지 기다린다 — 권한·기능 응답까지 처리돼야 「없음」 단언이 로딩 전의 숨김이 아님을 보장한다.
 * @param queryClient renderScreen 이 돌려준 QueryClient(isFetching 만 쓴다)
 */
export async function expectQueriesSettled(queryClient: { isFetching: () => number }): Promise<void> {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}

/**
 * 토스트 글자가 뜰 때까지 기다려 그 토스트 요소를 돌려준다 — 토스트가 여럿이어도 하나라도 맞으면 된다.
 * @param text 포함해야 할 글자 또는 정규식
 */
export async function findToast(text: string | RegExp): Promise<HTMLElement> {
  let found: HTMLElement | undefined;
  await waitFor(() => {
    const toasts = Array.from(document.querySelectorAll<HTMLElement>('[data-sonner-toast]'));
    found = toasts.find((t) => {
      const content = t.textContent ?? '';
      return typeof text === 'string' ? content.includes(text) : content.search(text) >= 0;
    });
    expect(found, `토스트 ${String(text)} 없음`).toBeDefined();
  });
  return found as HTMLElement;
}

/**
 * 토스트가 하나도 없는지 — 토스트는 실패 처리와 같은 틱에 그려지므로 잠깐 흘려보낸 뒤 본다.
 * @param ms 흘려보낼 시간 — 기본 100ms
 */
export async function expectNoToast(ms = 100): Promise<void> {
  await sleep(ms);
  expect(document.querySelector('[data-sonner-toast]')).toBeNull();
}
