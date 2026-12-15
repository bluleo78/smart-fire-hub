/**
 * 알림 SSE 스트림 구독 시험 (WD-1440 Task 8) — e2e/pages/notification-stream.spec.ts 에서 「받은 알림을 화면이 어떻게 반영하는가」를 옮겼다.
 * 옮긴 것: 이벤트 종류별 토스트(PROACTIVE_MESSAGE·CRITICAL·WARNING·DOCUMENT_INGESTED/FAILED)·중복 방지(#157)·
 *   대시보드/분석/문서 쿼리 무효화(PIPELINE_COMPLETED·DATASET_CHANGED·DOCUMENT_*)·Authorization 헤더 전송(#172).
 * 남긴 것(E2E @platform): 연결 오류 재연결·403 재시도 중단·401/503 재시도 — 실제 연결의 시간 흐름(지수 백오프)이라 흉내 내면 의미가 없다.
 *
 * 왜 앱 전체(renderPage)인가: 훅은 AppLayout 이 부른다 — 셸이 훅을 부르지 않으면 알림이 와도 아무 일도 없으므로 셸까지 올려 본다.
 * 스트림은 MSW 가 fetch 응답 본문(ReadableStream)으로 흉내 낸다 — 훅이 fetch+ReadableStream 으로 읽기 때문이다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { API, resetAuthGlobals } from '@/pages/commonTest.test-helpers';
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';

import { createDashboardStats } from '../../e2e/factories/dashboard.factory';
import { createPageResponse } from '../../e2e/fixtures/api-mock';

afterEach(() => {
  // 모듈 전역 토큰·갱신 대기가 다음 시험으로 새지 않게 비운다
  resetAuthGlobals();
});

/** 공통 알림 필드 — E2E baseNotification 과 같다 */
const baseNotification = {
  id: 'notif-1',
  entityType: 'PIPELINE',
  entityId: 1,
  metadata: {},
  occurredAt: '2026-04-13T10:00:00',
};

/** SSE 이벤트 하나를 text/event-stream 본문으로 만든다 — "event: <name>\ndata: <json>\n\n" */
function makeSseBody(eventName: string, data: object): string {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** 스트림 요청에서 읽은 값 — 요청 주소와 Authorization 헤더 */
interface StreamCapture {
  urls: string[];
  auth: (string | null)[];
}

/**
 * 알림 스트림 핸들러 — send() 를 부르면 그때 이벤트를 흘려 보내고, 연결은 연 채로 둔다(닫으면 훅이 재연결 루프를 돈다).
 * 왜 늦게 보내나: 홈이 쿼리를 읽기 전에 이벤트가 오면 무효화할 관찰자가 없어 「다시 조회」가 일어나지 않는다 — 시험이 홈이 뜬 뒤 보낸다.
 * 요청이 abort(언마운트)되면 닫는다.
 */
function sseStream(capture?: StreamCapture) {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const pending: string[] = [];
  const handler = http.get(`${API}/notifications/stream`, ({ request }) => {
    capture?.urls.push(request.url);
    capture?.auth.push(request.headers.get('authorization'));
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        for (const body of pending.splice(0)) c.enqueue(new TextEncoder().encode(body));
        request.signal.addEventListener('abort', () => {
          try {
            c.close();
          } catch {
            // 이미 닫힌 스트림이면 무시
          }
        });
      },
    });
    return new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } });
  });
  return {
    handler,
    send(body: string) {
      if (controller) controller.enqueue(new TextEncoder().encode(body));
      else pending.push(body);
    },
  };
}

/**
 * 홈을 올리고 제목이 그려진 뒤 알림 한 건을 흘려 보낸다.
 * @param ready 이벤트를 보내기 전에 기다릴 조건(예: 홈이 통계를 한 번 읽었다)
 * @param beforeSend 보내기 직전 훅(스파이 걸기)
 */
async function renderHomeWithNotification(
  eventName: string,
  notification: object,
  handlers: RequestHandler[] = [],
  ready?: () => void,
  beforeSend?: (view: ReturnType<typeof renderPage>) => void,
) {
  const sse = sseStream();
  const view = renderPage('/', { handlers: [sse.handler, ...handlers] });
  expect(await screen.findByRole('heading', { name: '홈' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
  if (ready) await waitFor(ready);
  beforeSend?.(view);
  sse.send(makeSseBody(eventName, notification));
  return view;
}

/** 호출 횟수를 세는 GET 핸들러 */
function counted(path: string, body: unknown) {
  const hits = { count: 0 };
  return {
    hits,
    handler: http.get(`${API}${path}`, () => {
      hits.count += 1;
      return HttpResponse.json(body as object);
    }),
  };
}

describe('알림 스트림 — 이벤트가 만드는 토스트', () => {
  it('PROACTIVE_MESSAGE 를 받으면 제목이 토스트로 뜬다', async () => {
    await renderHomeWithNotification('notification', {
      ...baseNotification,
      eventType: 'PROACTIVE_MESSAGE',
      severity: 'INFO',
      title: '새 인사이트 발견',
      description: '데이터 패턴에서 이상 징후가 감지되었습니다.',
    }, [http.get(`${API}/proactive/messages/unread-count`, () => HttpResponse.json({ count: 1 }))]);

    expect(await screen.findByText('새 인사이트 발견')).toBeInTheDocument();
    // 제목과 함께 설명이 토스트 본문에 실린다
    expect(await screen.findByText('데이터 패턴에서 이상 징후가 감지되었습니다.')).toBeInTheDocument();
  });

  it('CRITICAL 심각도 이벤트는 오류 토스트(제목·설명)로 뜬다', async () => {
    await renderHomeWithNotification('notification', {
      ...baseNotification,
      eventType: 'PIPELINE_FAILED',
      severity: 'CRITICAL',
      title: '긴급: 파이프라인 장애',
      description: '핵심 파이프라인이 중단되었습니다.',
    });

    const title = await screen.findByText('긴급: 파이프라인 장애');
    // sonner 는 종류를 data-type 으로 단다 — CRITICAL 은 error 여야 한다
    expect(title.closest('[data-sonner-toast]')).toHaveAttribute('data-type', 'error');
    expect(screen.getByText('핵심 파이프라인이 중단되었습니다.')).toBeInTheDocument();
  });

  it('WARNING 심각도 이벤트는 경고 토스트로 뜬다', async () => {
    await renderHomeWithNotification('notification', {
      ...baseNotification,
      eventType: 'IMPORT_FAILED',
      severity: 'WARNING',
      title: '가져오기 지연',
      description: '데이터 가져오기가 예상보다 오래 걸리고 있습니다.',
    });

    const title = await screen.findByText('가져오기 지연');
    expect(title.closest('[data-sonner-toast]')).toHaveAttribute('data-type', 'warning');
  });

  it('PROACTIVE_MESSAGE + CRITICAL 이어도 토스트는 1개만 뜬다 — info 토스트 하나 (#157 중복 방지 회귀)', async () => {
    await renderHomeWithNotification('notification', {
      ...baseNotification,
      eventType: 'PROACTIVE_MESSAGE',
      severity: 'CRITICAL',
      title: '중요 인사이트',
      description: 'CRITICAL 등급의 프로액티브 메시지입니다.',
    }, [http.get(`${API}/proactive/messages/unread-count`, () => HttpResponse.json({ count: 1 }))]);

    const title = await screen.findByText('중요 인사이트');
    // 두 토스트가 떴다면 같은 렌더에서 이미 둘 다 있다 — 한 개뿐이고 종류는 info 다
    expect(screen.getAllByText('중요 인사이트')).toHaveLength(1);
    expect(title.closest('[data-sonner-toast]')).toHaveAttribute('data-type', 'info');
  });

  it('DOCUMENT_INGESTED 는 성공 토스트를 띄우고 문서 목록 쿼리를 무효화한다 (#285)', async () => {
    let spy: ReturnType<typeof vi.spyOn> | null = null;
    await renderHomeWithNotification('notification', {
      ...baseNotification,
      eventType: 'DOCUMENT_INGESTED',
      severity: 'INFO',
      entityType: 'DOCUMENT',
      entityId: 42,
      title: '문서 처리 완료',
      description: 'report.pdf 인제스션이 완료되었습니다.',
    }, [], undefined, (view) => {
      spy = vi.spyOn(view.queryClient, 'invalidateQueries');
    });

    const title = await screen.findByText('문서 처리 완료');
    expect(title.closest('[data-sonner-toast]')).toHaveAttribute('data-type', 'success');
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['documents'] }));
  });

  it('DOCUMENT_INGEST_FAILED 는 오류 토스트를 띄운다 (#285)', async () => {
    await renderHomeWithNotification('notification', {
      ...baseNotification,
      eventType: 'DOCUMENT_INGEST_FAILED',
      severity: 'WARNING',
      entityType: 'DOCUMENT',
      entityId: 43,
      title: '문서 처리 실패',
      description: 'corrupted.pdf 인제스션 중 오류가 발생했습니다.',
    });

    const title = await screen.findByText('문서 처리 실패');
    // severity 는 WARNING 이지만 명시 case 가 오류 토스트로 처리한다
    expect(title.closest('[data-sonner-toast]')).toHaveAttribute('data-type', 'error');
  });
});

describe('알림 스트림 — 이벤트가 만드는 쿼리 갱신', () => {
  it('PIPELINE_COMPLETED 를 받으면 대시보드 통계를 다시 조회한다', async () => {
    const stats = counted('/dashboard/stats', createDashboardStats());
    await renderHomeWithNotification('notification', {
      ...baseNotification,
      eventType: 'PIPELINE_COMPLETED',
      severity: 'INFO',
      title: '파이프라인 완료',
      description: '파이프라인이 성공적으로 완료되었습니다.',
    }, [stats.handler], () => expect(stats.hits.count).toBe(1));

    // 홈이 처음 한 번 읽고, 이벤트로 무효화돼 한 번 더 읽는다
    await waitFor(() => expect(stats.hits.count).toBeGreaterThanOrEqual(2));
  });

  it('DATASET_CHANGED 를 받으면 분석 대시보드 목록을 다시 조회한다', async () => {
    const dashboards = counted('/analytics/dashboards', createPageResponse([], { size: 5 }));
    await renderHomeWithNotification('notification', {
      ...baseNotification,
      eventType: 'DATASET_CHANGED',
      severity: 'INFO',
      title: '데이터셋 변경',
      description: '소방서 위치 데이터셋이 업데이트되었습니다.',
    }, [dashboards.handler], () => expect(dashboards.hits.count).toBe(1));

    await waitFor(() => expect(dashboards.hits.count).toBeGreaterThanOrEqual(2));
  });
});

describe('알림 스트림 — 요청 보안 (#172)', () => {
  it('Authorization 헤더로 토큰을 보내고 URL 에는 토큰을 싣지 않는다', async () => {
    const capture: StreamCapture = { urls: [], auth: [] };
    const sse = sseStream(capture);
    renderPage('/', { handlers: [sse.handler] });
    expect(await screen.findByRole('heading', { name: '홈' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();

    await waitFor(() => expect(capture.urls.length).toBeGreaterThanOrEqual(1));
    // URL 쿼리에 token 이 없어야 한다
    for (const url of capture.urls) expect(url).not.toMatch(/[?&]token=/);
    // Bearer 토큰이 헤더로 실린다
    for (const auth of capture.auth) expect(auth).toMatch(/^Bearer\s+\S+/);
  });
});
