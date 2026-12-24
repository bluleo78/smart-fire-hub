// 반영이 끝난(lastSyncedAt 이 바뀐) 때에만 그래프를 다시 받는 규칙을 검증한다(WD-1834).
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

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

type Props = { ontologyId: number; syncs: GraphSyncStatus[] | undefined };

function setup(syncs: GraphSyncStatus[] | undefined, graphUpdatedAt?: number) {
  const refetchGraph = vi.fn();
  // 호출부가 렌더마다 새 함수를 넘겨도 되는지 보려고 매번 감싼다.
  const view = renderHook(
    (props: Props) => useGraphSyncRefresh({ ...props, graphUpdatedAt, refetchGraph: () => refetchGraph() }),
    { initialProps: { ontologyId: 1, syncs } },
  );
  const update = (next: GraphSyncStatus[] | undefined, ontologyId = 1) => view.rerender({ ontologyId, syncs: next });
  return { update, refetchGraph };
}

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
    const { refetchGraph } = setup([sync(1, ago(syncedAgo))], Date.now() - 10 * 60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(calls);
  });

  // 시간대 없는 문자열을 로컬(vitest TZ=Asia/Seoul)로 읽으면 9시간 어긋나 「방금」으로 보이지 않는다
  it('첫 관찰의 반영 시각에 시간대가 없으면 UTC 로 읽는다', () => {
    const { refetchGraph } = setup([sync(1, ago(5_000).replace('Z', ''))]);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
  });

  it('상태가 그대로여도 lastSyncedAt 이 바뀌면 받고, 그 뒤 같은 값에는 받지 않는다', () => {
    const { update, refetchGraph } = setup([sync(1, OLD)]);
    update([sync(1, NEWER)]);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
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
});
