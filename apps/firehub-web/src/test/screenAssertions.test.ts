/**
 * 화면 시험 공용 단언(screenAssertions) 시험 — 요청 붙잡기·「요청 없음」 대기·조회 끝 대기·토스트 단언이 약속대로 동작하는지 본다.
 * 왜 따로 시험하나: 이 도구가 거짓으로 통과하면(늦은 요청을 놓치거나 토스트 없음을 잘못 통과시키면) 쓰는 모든 화면 시험이 같이 약해진다.
 */
import { QueryClient } from '@tanstack/react-query';
import { HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { server, startMswServer } from './msw/server';
import { captureRequests, expectNoRequest, expectNoToast, expectQueriesSettled, findToast } from './screenAssertions';

/** 붙잡힌 핸들러로 실제 fetch 를 한 번 보낸다 */
async function send(method: string, path: string, body?: unknown) {
  return fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe('captureRequests', () => {
  it('나간 요청의 주소(쿼리 포함)와 JSON 본문을 쌓고 기본 응답은 200 빈 객체다', async () => {
    startMswServer();
    const { handler, calls } = captureRequests('POST', '/things');
    server.use(handler);

    const res = await send('POST', '/api/v1/things?limit=20', { name: '가' });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
    expect(calls).toHaveLength(1);
    expect(calls[0].url.searchParams.get('limit')).toBe('20');
    expect(calls[0].body).toEqual({ name: '가' });
  });

  it('respond 를 주면 그 응답을 돌려주고 본문이 없으면 body 는 undefined 다', async () => {
    startMswServer();
    const { handler, calls } = captureRequests('get', '/things', () => HttpResponse.json({ ok: 1 }, { status: 201 }));
    server.use(handler);

    const res = await send('GET', '/api/v1/things');

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: 1 });
    expect(calls[0].body).toBeUndefined();
  });
});

describe('expectNoRequest', () => {
  it('기다린 뒤에도 0건이면 통과한다', async () => {
    await expectNoRequest([], 20);
  });

  it('기다리는 동안 늦게 쌓인 요청을 놓치지 않고 실패한다(배열을 그대로 넘겨도, 함수로 넘겨도)', async () => {
    const late: unknown[] = [];
    setTimeout(() => late.push('늦은 요청'), 5);
    await expect(expectNoRequest(late, 40)).rejects.toThrow();

    const other: unknown[] = [];
    setTimeout(() => other.push('늦은 요청'), 5);
    // 함수는 기다린 뒤에 불려 그 시점의 값을 읽는다 — 미리 합친 사본이면 놓친다
    await expect(expectNoRequest(() => [...other], 40)).rejects.toThrow();
  });

  it('기본(0)에서는 호출 전에 이미 나간 요청이 있으면 곧바로 실패한다', async () => {
    await expect(expectNoRequest(['먼저 쌓인 요청'], 20)).rejects.toThrow(/기준\(from\)/);
  });

  it('from 을 주면 그 수가 유지될 때 통과하고, 늘거나 줄면 실패한다', async () => {
    const calls: unknown[] = ['먼저 쌓인 요청'];
    await expectNoRequest(calls, 20, { from: 1 });

    // 기준보다 많거나 적어도 실패
    await expect(expectNoRequest(calls, 20, { from: 0 })).rejects.toThrow();
    await expect(expectNoRequest(calls, 20, { from: 2 })).rejects.toThrow();

    setTimeout(() => calls.push('늦은 요청'), 5);
    await expect(expectNoRequest(calls, 40, { from: 1 })).rejects.toThrow(/추가/);
  });
});

describe('expectQueriesSettled', () => {
  it('진행 중 조회가 끝나면 통과한다', async () => {
    const client = new QueryClient();
    const pending = client.fetchQuery({ queryKey: ['x'], queryFn: () => new Promise((r) => setTimeout(() => r(1), 20)) });
    await expectQueriesSettled(client);
    expect(client.isFetching()).toBe(0);
    await pending;
  });
});

describe('captureRequests respond 감싸기', () => {
  it('respond 가 Response 가 아닌 값을 돌려주면(async 포함) JSON 응답으로 감싼다', async () => {
    startMswServer();
    const plain = captureRequests('get', '/plain', () => ({ a: 1 }));
    const later = captureRequests('get', '/later', async () => [1, 2]);
    server.use(plain.handler, later.handler);

    expect(await (await send('GET', '/api/v1/plain')).json()).toEqual({ a: 1 });
    expect(await (await send('GET', '/api/v1/later')).json()).toEqual([1, 2]);
  });
});

describe('토스트 단언', () => {
  it('findToast 는 g 플래그 RegExp 를 여러 번 써도 lastIndex 에 흔들리지 않고 같은 토스트를 찾는다', async () => {
    const first = document.createElement('div');
    first.setAttribute('data-sonner-toast', '');
    first.textContent = '저장 1건 완료';
    const second = document.createElement('div');
    second.setAttribute('data-sonner-toast', '');
    second.textContent = '저장 3건 완료';
    document.body.append(first, second);
    try {
      const re = /저장 \d건/g;
      expect(await findToast(re)).toBe(first);
      expect(await findToast(re)).toBe(first);
      expect(await findToast(/저장 3건/g)).toBe(second);
    } finally {
      first.remove();
      second.remove();
    }
  }, 10_000);

  it('findToast 는 토스트가 여럿이어도 하나라도 맞으면 그 요소를 돌려주고 RegExp 도 받는다', async () => {
    const first = document.createElement('div');
    first.setAttribute('data-sonner-toast', '');
    first.textContent = '다른 토스트';
    const second = document.createElement('div');
    second.setAttribute('data-sonner-toast', '');
    second.textContent = '저장 3건 완료';
    document.body.append(first, second);
    try {
      expect(await findToast('저장 3건')).toBe(second);
      expect(await findToast(/저장 \d건/)).toBe(second);
      await expect(findToast('없는 글자')).rejects.toThrow();
    } finally {
      first.remove();
      second.remove();
    }
  }, 10_000);

  it('findToast 는 토스트 글자가 뜰 때까지 기다리고 expectNoToast 는 없을 때만 통과한다', async () => {
    await expectNoToast(20);
    const el = document.createElement('div');
    el.setAttribute('data-sonner-toast', '');
    document.body.appendChild(el);
    try {
      setTimeout(() => { el.textContent = '저장했습니다'; }, 20);
      await findToast('저장했습니다');
      await expect(expectNoToast(20)).rejects.toThrow();
    } finally {
      el.remove();
    }
  });
});
