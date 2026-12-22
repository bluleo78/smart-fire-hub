import { afterEach, describe, expect, it, vi } from 'vitest';

import { createEulerLayoutClient } from './eulerLayoutClient';

const REQ = { nodes: [], edges: [] };

// 가짜 Worker — 마지막 인스턴스를 잡아 테스트가 응답·오류를 직접 흘려보낸다.
class FakeWorker {
  static last: FakeWorker;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  posted: { id: number }[] = [];
  terminated = false;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(m: { id: number }) {
    this.posted.push(m);
  }
  terminate() {
    this.terminated = true;
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('createEulerLayoutClient', () => {
  it('응답 id 가 맞는 요청만 resolve 한다', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const c = createEulerLayoutClient()!;
    const p1 = c.run(REQ);
    const p2 = c.run(REQ);
    const [m1, m2] = FakeWorker.last.posted;
    // (WD-1698) 평탄 배치 요청도 kind 를 늘 보낸다(layoutWorkerProtocol 의 구별 합집합).
    expect((m1 as { kind?: string }).kind).toBe('euler');
    FakeWorker.last.onmessage!({ data: { id: m2.id, result: { positions: { b: { x: 2, y: 2 } } } } });
    FakeWorker.last.onmessage!({ data: { id: m1.id, result: { positions: { a: { x: 1, y: 1 } } } } });
    expect((await p1).positions.a).toEqual({ x: 1, y: 1 });
    expect((await p2).positions.b).toEqual({ x: 2, y: 2 });
  });

  it('error 응답이면 reject', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const c = createEulerLayoutClient()!;
    const p = c.run(REQ);
    FakeWorker.last.onmessage!({ data: { id: FakeWorker.last.posted[0].id, error: 'boom' } });
    await expect(p).rejects.toThrow('boom');
  });

  it('onerror 면 대기 요청을 reject', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const c = createEulerLayoutClient()!;
    const p = c.run(REQ);
    FakeWorker.last.onerror!({ message: 'load fail' });
    await expect(p).rejects.toThrow('load fail');
  });

  it('onerror 뒤에는 오류 난 워커를 끊고 다음 run 이 새 워커로 동작한다', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const c = createEulerLayoutClient()!;
    const p = c.run(REQ);
    const broken = FakeWorker.last;
    broken.onerror!({ message: 'crash' });
    await expect(p).rejects.toThrow('crash');
    expect(broken.terminated).toBe(true);
    // 다음 run 은 새 워커를 만들어 보낸다(응답 없는 옛 워커에 계속 쓰지 않는다).
    const p2 = c.run(REQ);
    const fresh = FakeWorker.last;
    expect(fresh).not.toBe(broken);
    fresh.onmessage!({ data: { id: fresh.posted[0].id, result: { positions: {} } } });
    await expect(p2).resolves.toEqual({ positions: {} });
  });

  it('terminate 하면 대기 요청을 reject 하고 워커를 끝낸다', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const c = createEulerLayoutClient()!;
    const p = c.run(REQ);
    c.terminate();
    await expect(p).rejects.toThrow();
    expect(FakeWorker.last.terminated).toBe(true);
  });

  it('abort 하면 대기 요청을 reject 하고 워커를 끝내며, 이후 run 은 새 워커로 동작한다', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const c = createEulerLayoutClient()!;
    const p = c.run(REQ);
    const first = FakeWorker.last;
    c.abort();
    await expect(p).rejects.toThrow('aborted');
    expect(first.terminated).toBe(true);

    // abort 뒤의 run 은 워커를 새로 만들어 보내고, 그 워커의 응답으로 resolve 한다.
    const p2 = c.run(REQ);
    const second = FakeWorker.last;
    expect(second).not.toBe(first);
    expect(second.terminated).toBe(false);
    expect(first.posted).toHaveLength(1);
    expect(second.posted).toHaveLength(1);
    second.onmessage!({ data: { id: second.posted[0].id, result: { positions: { a: { x: 3, y: 3 } } } } });
    expect((await p2).positions.a).toEqual({ x: 3, y: 3 });
  });

  it('runGrouped 는 kind grouped 메시지를 보내고 결과로 resolve, 오류면 reject', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const c = createEulerLayoutClient()!;
    const req = { parents: ['grp:A'], nodes: [{ id: 'a', parent: 'grp:A', x: 0, y: 0 }], edges: [] };
    const p = c.runGrouped(req);
    const m = FakeWorker.last.posted[0] as { id: number; kind?: string; req?: unknown };
    expect(m.kind).toBe('grouped');
    expect(m.req).toEqual(req);
    FakeWorker.last.onmessage!({ data: { id: m.id, result: { positions: { a: { x: 5, y: 6 } } } } });
    expect((await p).positions.a).toEqual({ x: 5, y: 6 });

    const p2 = c.runGrouped(req);
    FakeWorker.last.onmessage!({ data: { id: FakeWorker.last.posted[1].id, error: 'bad' } });
    await expect(p2).rejects.toThrow('bad');
  });

  it('워커 실행 누계(__ontologyEulerWorkerRuns)는 성공 응답만 센다 (WD-1698)', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const w = window as unknown as { __ontologyEulerWorkerRuns?: number };
    w.__ontologyEulerWorkerRuns = 0;
    const c = createEulerLayoutClient()!;
    const ok = c.run(REQ);
    FakeWorker.last.onmessage!({ data: { id: FakeWorker.last.posted[0].id, result: { positions: {} } } });
    await ok;
    expect(w.__ontologyEulerWorkerRuns).toBe(1);
    // 오류 응답·빈 결과는 거절만 하고 세지 않는다.
    const bad = c.runGrouped({ parents: [], nodes: [], edges: [] });
    FakeWorker.last.onmessage!({ data: { id: FakeWorker.last.posted[1].id, error: 'bad' } });
    await expect(bad).rejects.toThrow('bad');
    const empty = c.run(REQ);
    FakeWorker.last.onmessage!({ data: { id: FakeWorker.last.posted[2].id } });
    await expect(empty).rejects.toThrow('empty result');
    expect(w.__ontologyEulerWorkerRuns).toBe(1);
    delete w.__ontologyEulerWorkerRuns;
  });

  it('Worker 가 없으면 null', () => {
    vi.stubGlobal('Worker', undefined);
    expect(createEulerLayoutClient()).toBeNull();
  });
});
