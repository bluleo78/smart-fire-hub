// 반영이 끝난(lastSyncedAt 이 바뀐) 때에만 그래프를 다시 받는 규칙을 검증한다(WD-1834).
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GraphSyncStatus } from '@/types/ontology';

import { createGraphSyncStatus } from '../../../e2e/factories/ontology.factory';
import { useGraphSyncRefresh } from './useGraphSyncRefresh';

/** 지금에서 ms 만큼 지난 시각. */
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const HOUR = 3_600_000;
const OLD = ago(HOUR);
const NEWER = ago(HOUR / 2);

const sync = (datasetId: number, lastSyncedAt: string | null, state: GraphSyncStatus['state'] = 'SYNCED') =>
  createGraphSyncStatus({ datasetId, datasetName: `데이터셋 ${datasetId}`, state, lastSyncedAt });

type Props = Omit<Parameters<typeof useGraphSyncRefresh>[0], 'refetchGraph'>;

function setup(syncs: GraphSyncStatus[] | undefined, graph: Partial<Props> = {}) {
  const refetchGraph = vi.fn();
  // 호출부가 렌더마다 새 함수를 넘겨도 되는지 보려고 매번 감싼다.
  let props: Props = {
    ontologyId: 1, syncs, syncsUpdatedAt: 1, graphUpdatedAt: Date.now(), graphRequestedAt: Date.now() - 1_000, graphFetching: false, canRetry: true, ...graph,
  };
  let startedAt = 0;
  const view = renderHook((p: Props) => useGraphSyncRefresh({ ...p, refetchGraph: () => refetchGraph() }), { initialProps: props });
  const set = (next: Partial<Props>) => {
    // 앞뒤 일의 시각이 겹치지 않게 시계를 조금 옮긴다
    vi.setSystemTime(Date.now() + 10);
    props = { ...props, ...next };
    view.rerender(props);
  };
  /** 상태를 한 번 더 물어 받았다 — 내용이 같아도 받은 시각은 바뀐다. */
  const update = (next: GraphSyncStatus[] | undefined, ontologyId = 1) =>
    set({ syncs: next, ontologyId, syncsUpdatedAt: props.syncsUpdatedAt + 1 });
  /** 그래프 요청이 출발했다. */
  const start = () => {
    set({ graphFetching: true });
    startedAt = Date.now();
  };
  /** 그래프 요청이 끝났다 — 실패·취소면 시각들이 그대로다. */
  const finish = (ok: boolean) =>
    set({ graphFetching: false, ...(ok ? { graphUpdatedAt: Date.now(), graphRequestedAt: startedAt } : {}) });
  return { set, update, start, finish, refetchGraph };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useGraphSyncRefresh (WD-1834)', () => {
  it('첫 관찰은 기준만 적는다', () => {
    const { update, refetchGraph } = setup(undefined);
    update([sync(1, OLD)]);
    expect(refetchGraph).toHaveBeenCalledTimes(0);
  });

  it.each([
    ['5초 전', 5_000],
    ['시계 차이로 5초 뒤', -5_000],
  ])('첫 관찰의 반영 시각이 %s이면 한 번 받는다', (_name, ms) => {
    const { refetchGraph } = setup([sync(1, ago(ms))]);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
  });

  // 상태 조회가 한동안 실패하다 성공하면, 그사이 끝난 반영은 「방금」이 아니어도 화면의 그래프보다 새것이다
  it.each([
    ['그래프를 받은 뒤 끝났으면 받는다', 5 * 60_000, 1],
    ['그래프를 받기 전에 끝났으면 받지 않는다', 20 * 60_000, 0],
  ])('첫 관찰의 반영이 %s', (_name, syncedAgo, calls) => {
    const { refetchGraph } = setup([sync(1, ago(syncedAgo))], { graphRequestedAt: Date.now() - 10 * 60_000 });
    expect(refetchGraph).toHaveBeenCalledTimes(calls);
  });

  // 시간대 없는 문자열을 로컬(vitest TZ=Asia/Seoul)로 읽으면 9시간 어긋나 「방금」으로 보이지 않는다
  it('첫 관찰의 반영 시각에 시간대가 없으면 UTC 로 읽는다', () => {
    const { refetchGraph } = setup([sync(1, ago(5_000).replace('Z', ''))]);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
  });

  it('상태가 그대로여도 lastSyncedAt 이 바뀌면 받고, 그 뒤 같은 값에는 받지 않는다', () => {
    const { update, start, finish, refetchGraph } = setup([sync(1, OLD)]);
    update([sync(1, NEWER)]);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
    start();
    finish(true);
    update([sync(1, NEWER)]);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
  });

  it('상태만 바뀌면 받지 않는다', () => {
    const { update, refetchGraph } = setup([sync(1, OLD)]);
    update([sync(1, OLD, 'SYNCING')]);
    expect(refetchGraph).toHaveBeenCalledTimes(0);
  });

  it('두 데이터셋이 함께 바뀌어도 한 번만 받는다', () => {
    const { update, refetchGraph } = setup([sync(1, OLD), sync(2, OLD)]);
    update([sync(1, NEWER), sync(2, NEWER)]);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
  });

  it('온톨로지를 바꾼 것만으로는 받지 않는다', () => {
    const { update, refetchGraph } = setup([sync(1, OLD)]);
    update(undefined, 2);
    update([sync(2, NEWER)], 2);
    update([sync(1, OLD)], 1);
    expect(refetchGraph).toHaveBeenCalledTimes(0);
  });

  it('데이터셋이 목록에서 빠진 것만으로는 받지 않는다', () => {
    const { update, refetchGraph } = setup([sync(1, OLD), sync(2, OLD)]);
    update([sync(1, OLD)]);
    expect(refetchGraph).toHaveBeenCalledTimes(0);
  });

  it.each([
    ['반영한 적이 있으면 받는다', OLD, 1],
    ['반영한 적이 없으면 받지 않는다', null, 0],
  ])('새로 나타난 데이터셋은 %s', (_name, lastSyncedAt, calls) => {
    const { update, refetchGraph } = setup([sync(1, OLD)]);
    update([sync(1, OLD), sync(2, lastSyncedAt)]);
    expect(refetchGraph).toHaveBeenCalledTimes(calls);
  });

  // 진행 중인 요청을 버리지 않는다 — 반영이 잇달아 끝날 때마다 버리면 그래프가 끝내 오지 않는다(WD-1834 리뷰 후속)
  it('받는 중에 반영이 잇달아 끝나면 그 요청이 끝난 뒤 한 번만 더 받는다', () => {
    const { update, start, finish, refetchGraph } = setup([sync(1, OLD), sync(2, OLD)]);
    start();
    update([sync(1, NEWER), sync(2, OLD)]);
    update([sync(1, NEWER), sync(2, NEWER)]);
    expect(refetchGraph).toHaveBeenCalledTimes(0);
    finish(true);
    expect(refetchGraph).toHaveBeenCalledTimes(1);

    start();
    finish(true);
    update([sync(1, NEWER), sync(2, NEWER)]);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
  });

  it('반영 뒤에 받기가 실패하면 다음에 상태를 물을 때 다시 받고, 성공하면 그만 받는다', () => {
    const { update, start, finish, refetchGraph } = setup([sync(1, OLD)]);
    update([sync(1, NEWER)]);
    start();
    finish(false);
    // 곧바로 되풀이하지 않는다
    expect(refetchGraph).toHaveBeenCalledTimes(1);
    update([sync(1, NEWER)]);
    expect(refetchGraph).toHaveBeenCalledTimes(2);

    start();
    // 받는 중에는 또 부르지 않는다
    update([sync(1, NEWER)]);
    finish(true);
    update([sync(1, NEWER)]);
    expect(refetchGraph).toHaveBeenCalledTimes(2);
  });

  it('반영 전에 출발한 요청이 실패해도 다음에 상태를 물을 때 다시 받는다', () => {
    const { update, start, finish, refetchGraph } = setup([sync(1, OLD)]);
    start();
    update([sync(1, NEWER)]);
    finish(false);
    expect(refetchGraph).toHaveBeenCalledTimes(0);
    update([sync(1, NEWER)]);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
  });

  it('다시 받아도 소용없는 상태면 상태를 물을 때마다 다시 받지 않는다', () => {
    const { set, update, start, finish, refetchGraph } = setup([sync(1, OLD)]);
    update([sync(1, NEWER)]);
    start();
    finish(false);
    set({ canRetry: false });
    update([sync(1, NEWER)]);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
  });

  it('받지 못한 채 온톨로지를 바꿨다 돌아오면 그때 다시 받는다', () => {
    const { update, start, finish, refetchGraph } = setup([sync(1, OLD)]);
    update([sync(1, NEWER)]);
    start();
    finish(false);
    update([sync(2, OLD)], 2);
    update([sync(2, OLD)], 2);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
    update([sync(1, NEWER)], 1);
    expect(refetchGraph).toHaveBeenCalledTimes(2);
  });

  // 다시 들어온 화면은 옛 그래프를 보인 채 받는다 — 그 받기가 실패하면 옛 그래프가 남는다
  it('첫 관찰 때 받는 중이던 요청이 실패하면, 보이는 그래프 뒤에 끝난 반영을 다음에 상태를 물을 때 받는다', () => {
    const synced = [sync(1, ago(5 * 60_000))];
    const { update, finish, refetchGraph } = setup(synced, { graphRequestedAt: Date.now() - 10 * 60_000, graphFetching: true });
    finish(false);
    expect(refetchGraph).toHaveBeenCalledTimes(0);
    update(synced);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
  });

  it('첫 관찰 때 받는 중이던 요청이 성공하면 그 전에 끝난 반영으로는 더 받지 않는다', () => {
    const synced = [sync(1, ago(5 * 60_000))];
    const { update, start, finish, refetchGraph } = setup(synced, { graphRequestedAt: Date.now() - 10 * 60_000, graphFetching: true });
    start();
    finish(true);
    update(synced);
    expect(refetchGraph).toHaveBeenCalledTimes(0);
  });
});
