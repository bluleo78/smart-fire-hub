/**
 * 관문 시험(WD-1429): happy-dom 에서 MSW 가 axios(XHR)와 fetch 를 모두 가로채는지 확인한다.
 * 화면 테스트 도구 전체의 전제이므로, 이게 깨지면 renderScreen 계열을 쓸 수 없다.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';

import { client, postRefresh } from '@/api/client';

import { authHandlers } from './baseHandlers';
import { server, startMswServer, unhandledRequests } from './server';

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
});
