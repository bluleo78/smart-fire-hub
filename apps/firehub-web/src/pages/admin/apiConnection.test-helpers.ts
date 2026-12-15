/**
 * API 연결 화면 테스트 공용 도구 — 목록·상세 화면 테스트(ApiConnectionListPage.test.tsx · ApiConnectionDetailPage.test.tsx)가 함께 쓴다.
 * 왜 따로 두나: 두 화면이 같은 MSW 핸들러 모양(권한·연결 조회·요청 본문 수집)과 Radix Select 조작을 반복해서 쓰기 때문이다.
 * 공용 도구(src/test/**)는 건드리지 않고 이 화면 전용 헬퍼만 여기에 둔다.
 */
import { http, HttpResponse } from 'msw';

import type { ApiConnectionResponse } from '@/types/api-connection';

import { createApiConnections } from '../../../e2e/factories/admin.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { ADMIN_PERMISSION_CODES } from './adminShared.test-helpers';

export const API_CONNECTIONS_PATH = '/api/v1/api-connections';

/** E2E setupAdminAuth 가 주는 API 연결 관련 권한 — 쓰기·삭제 버튼이 보이게 한다(공용 관리 권한 목록의 apiconnection:* 부분) */
export const ADMIN_PERMISSIONS = ADMIN_PERMISSION_CODES.filter((code) => code.startsWith('apiconnection:'));

/** listHandler 옵션 */
export interface ListHandlerOptions {
  /** 받은 요청 URL 을 쌓는 배열 — page·size·search 쿼리 단언용 */
  requests?: URL[];
  /** true 면 쪽 나눔 없이 전부 한 쪽에 담아 돌려준다 — 행 수가 많아야 의미 있는 렌더 횟수 시험용 */
  unpaged?: boolean;
}

/**
 * 목록 조회 핸들러 — 기본은 E2E 와 같은 2건(공공 데이터 API·내부 서비스 API).
 * 서버(GET /api-connections?page=&size=&search=)처럼 쿼리를 읽어 이름 부분 일치(대소문자 무시)로 거른 뒤 쪽으로 잘라
 * PageResponse 를 돌려준다. 기본 page 0·size 20, size 상한 100.
 */
export function listHandler(connections: ApiConnectionResponse[] = createApiConnections(), options: ListHandlerOptions = {}) {
  return http.get(API_CONNECTIONS_PATH, ({ request }) => {
    const url = new URL(request.url);
    options.requests?.push(url);
    const keyword = (url.searchParams.get('search') ?? '').trim().toLowerCase();
    const filtered = keyword ? connections.filter((c) => c.name.toLowerCase().includes(keyword)) : connections;
    if (options.unpaged) {
      return HttpResponse.json(createPageResponse(filtered, { size: filtered.length }));
    }
    const page = Number(url.searchParams.get('page') ?? 0);
    const size = Math.min(Number(url.searchParams.get('size') ?? 20), 100);
    return HttpResponse.json(
      createPageResponse(filtered.slice(page * size, page * size + size), { page, size, totalElements: filtered.length }),
    );
  });
}

/** 삭제 확인 창이 열릴 때 부르는 참조 조회(WD-1334) — 기본은 쓰는 파이프라인 0건 */
export function referencesHandler(id: number, body: unknown = { apiConnectionId: id, pipelines: [], totalCount: 0 }) {
  return http.get(`${API_CONNECTIONS_PATH}/${id}/references`, () => HttpResponse.json(body as never));
}

/** 서버 오류 본문 모양(ErrorResponse) — error 는 항상 'Error', 나머지 필드는 extra 로 얹는다 */
export function apiConnectionErrorBody(status: number, message: string, extra: Record<string, unknown> = {}) {
  return { status, error: 'Error', message, ...extra };
}

/**
 * 요청 본문을 모으는 핸들러 — method·path 로 오는 요청의 JSON 본문을 bodies 에 쌓고 응답을 돌려준다.
 * 막힌 요청(클라이언트 검증)이 0건임을 bodies.length 로 단언하는 데도 쓴다.
 */
export function capture(
  method: 'post' | 'put' | 'delete',
  path: string,
  response: unknown = {},
  status = 200,
) {
  const bodies: unknown[] = [];
  const handler = http[method](path, async ({ request }) => {
    const text = await request.text();
    bodies.push(text ? JSON.parse(text) : undefined);
    return status === 204 ? new HttpResponse(null, { status }) : HttpResponse.json(response as never, { status });
  });
  return { handler, bodies };
}

/**
 * 작업 진행 추적(SSE)·상태 조회(REST 폴백)를 열린 채 두는 핸들러 — 전체 갱신 트리거만 시험하고 완료 추적은 보지 않을 때 쓴다.
 * 응답을 주지 않으면 진행 추적이 끝나지 않아 목록이 다시 그려지는 일이 없다. 요청이 abort 되면 스트림을 닫는다.
 * src/test/msw/baseHandlers.ts 의 holdStream 을 미러링한 것이다(그 파일은 건드리지 않으므로 같은 동작을 여기서 되풀이한다).
 */
export function jobProgressHold(jobId: string) {
  const hold = ({ request }: { request: Request }) => {
    const stream = new ReadableStream({
      start(controller) {
        request.signal.addEventListener('abort', () => {
          try {
            controller.close();
          } catch {
            // 이미 닫힌 스트림이면 무시
          }
        });
      },
    });
    return new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } });
  };
  return [http.get(`/api/v1/jobs/${jobId}/progress`, hold), http.get(`/api/v1/jobs/${jobId}`, hold)];
}
