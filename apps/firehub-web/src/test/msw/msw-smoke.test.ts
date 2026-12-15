/**
 * 관문 시험(WD-1429): happy-dom 에서 MSW 가 axios(XHR)와 fetch 를 모두 가로채는지 확인한다.
 * 화면 테스트 도구 전체의 전제이므로, 이게 깨지면 renderScreen 계열을 쓸 수 없다.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { delay, http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { client, postRefresh } from '@/api/client';

import { createTestQueryClient } from '../renderScreen';
import { authHandlers } from './baseHandlers';
import { server, settle, startMswServer, unhandledRequests } from './server';

/** 끝나지 않는 핸들러 — settle 의 상한 동작을 보는 시험이 쓴다(WD-1562). */
const neverHandler = (path: string) =>
  http.get(path, async () => {
    await new Promise(() => {});
    return HttpResponse.json({});
  });

describe('MSW 관문', () => {
  beforeAll(() => startMswServer());

  it('axios client 요청이 MSW 응답을 받는다', async () => {
    server.use(http.get('/api/v1/ping', () => HttpResponse.json({ ok: true })));
    const { data } = await client.get('/ping');
    expect(data).toEqual({ ok: true });
  });

  it('fetch 요청도 가로챈다(알림 스트림 경로)', async () => {
    server.use(http.get('/api/v1/notifications/stream', () => HttpResponse.text('x')));
    expect(await (await fetch('/api/v1/notifications/stream')).text()).toBe('x');
  });

  it('실제 토큰 갱신(postRefresh — bare axios + 탭 간 잠금)이 MSW 응답을 받는다', async () => {
    server.use(...authHandlers());
    const { data } = await postRefresh();
    expect(data.activeTenantId).toBe(1);
  });

  it('핸들러가 없는 요청은 unhandledRequests 에 남는다', async () => {
    await client.get('/nope').catch(() => {});
    // 목록을 직접 비우므로 afterEach 훅이 던지지 않는다
    expect(unhandledRequests.splice(0)).toEqual(['GET /api/v1/nope']);
  });

  it('핸들러가 없는 요청은 실제 서버에 닿지 않는다', async () => {
    // 진짜 로컬 서버를 띄워 두고, 핸들러 없는 POST 가 그 서버에 닿는지 센다(닿으면 실제 변경이 일어날 수 있다)
    let hits = 0;
    const real = createServer((_req, res) => {
      hits += 1;
      res.end('real');
    });
    await new Promise<void>((resolve) => real.listen(0, '127.0.0.1', resolve));
    const { port } = real.address() as AddressInfo;
    try {
      await client.post(`http://127.0.0.1:${port}/mutate`).catch(() => {});
      expect(hits).toBe(0);
      expect(unhandledRequests.splice(0)).toEqual(['POST /mutate']);
    } finally {
      await new Promise<void>((resolve) => real.close(() => resolve()));
    }
  });

  it('settle 은 기다리지 않고 늦게 나간 미처리 요청을 afterEach 가 읽기 전에 모은다 (리뷰 후속)', async () => {
    // cleanup 뒤 늦게 나간 요청(refetchOnMount 등)처럼 기다리지 않고 보낸다
    void client.get('/late-unhandled').catch(() => {});
    await settle();
    expect(unhandledRequests.splice(0)).toEqual(['GET /api/v1/late-unhandled']);
  });

  it('settle 은 등록된 QueryClient 의 진행 중 쿼리를 취소하고 캐시를 비운다 (리뷰 후속)', async () => {
    server.use(
      http.get('/api/v1/slow', async () => {
        await delay(300);
        return HttpResponse.json({ ok: true });
      }),
    );
    const qc = createTestQueryClient();
    const outcome = qc
      .fetchQuery({ queryKey: ['slow'], queryFn: ({ signal }) => client.get('/slow', { signal }) })
      .then(
        () => 'resolved',
        (e: unknown) => (e as { constructor: { name: string } }).constructor.name,
      );
    const t = Date.now();
    await settle();
    // 취소된 요청도 핸들러(300ms)가 끝날 때까지 기다린다(MSW 가 끊김을 보지 않는다, WD-1562) — 하한으로 보이고, 상한(2000ms) 안에 끝난다
    const elapsed = Date.now() - t;
    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(2000);
    expect(await outcome).toBe('CancelledError');
    expect(qc.getQueryCache().getAll()).toHaveLength(0);
  });

  it('settle 은 핸들러 없는 진행 중 쿼리 요청을 취소로 숨기지 않고 기록한다 (리뷰 후속)', async () => {
    const qc = createTestQueryClient();
    void qc
      .fetchQuery({ queryKey: ['no-handler'], queryFn: ({ signal }) => client.get('/no-handler-query', { signal }) })
      .catch(() => {});
    await settle();
    expect(unhandledRequests.splice(0)).toEqual(['GET /api/v1/no-handler-query']);
  });

  it('settle 은 지연 응답 핸들러로 나간 요청이 끝날 때까지 기다린다 (WD-1562)', async () => {
    server.use(
      http.get('/api/v1/late-ok', async () => {
        await delay(80);
        return HttpResponse.json({ ok: true });
      }),
    );
    let done = false;
    void client.get('/late-ok').then(() => {
      done = true;
    });
    await settle();
    expect(done).toBe(true);
  });

  it('settle 은 끝나지 않는 핸들러가 있어도 상한 안에 끝난다 (WD-1562)', async () => {
    server.use(neverHandler('/api/v1/never'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      void client.get('/never').catch(() => {});
      const t = Date.now();
      await settle(200);
      const elapsed = Date.now() - t;
      expect(elapsed).toBeGreaterThanOrEqual(150);
      expect(elapsed).toBeLessThan(1500);
      // 버린 요청을 알려 늦은 거절의 원인을 찾을 수 있게 한다
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('GET /api/v1/never'));
    } finally {
      warn.mockRestore();
    }
  });

  it('핸들러가 던진 요청은 상한까지 기다리지 않는다 (WD-1562 리뷰)', async () => {
    server.use(
      http.get('/api/v1/throws', () => {
        throw new Error('핸들러 오류');
      }),
    );
    void client.get('/throws').catch(() => {});
    const t = Date.now();
    await settle(1000);
    expect(Date.now() - t).toBeLessThan(500);
  });

  it('가짜 타이머가 켜진 채 끝나지 않는 요청이 있어도 settle 이 상한 안에 끝난다 (WD-1562 리뷰)', async () => {
    server.use(neverHandler('/api/v1/never-fake'));
    // 가짜 타이머가 Date 를 바꾸기 전에 진짜 시계를 잡아 둔다 — 멈춤이 시험 시간 초과가 아니라 단언 실패로 드러나게
    const realNow = Date.now;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      void client.get('/never-fake').catch(() => {});
      await vi.advanceTimersByTimeAsync(0);
      const t = realNow();
      await settle(200);
      expect(realNow() - t).toBeLessThan(1500);
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
    }
  });

  it('가짜 타이머가 켜진 채여도 settle 이 끝난다 (리뷰 후속)', async () => {
    vi.useFakeTimers();
    try {
      await settle();
    } finally {
      vi.useRealTimers();
    }
  });
});
