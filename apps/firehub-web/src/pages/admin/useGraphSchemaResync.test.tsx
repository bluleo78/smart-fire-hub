// 스키마(60초 폴링)와 인스턴스 그래프(폴링 안 함)의 타입 이름이 어긋날 때 다시 받는 규칙을 검증한다(WD-1700).
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGraphSchemaResync } from './useGraphSchemaResync';

type Props = Parameters<typeof useGraphSchemaResync>[0];

const entity = (id: number, type: string) => ({ id, type });
const node = (type: string) => ({ type });

/** 기본 상태(어긋남 없음)에서 시작해 필요한 값만 덮어쓴다. */
function setup(initial: Partial<Props> = {}) {
  const refetchGraph = vi.fn();
  const refetchSchema = vi.fn();
  const base: Props = {
    ontologyId: 1,
    entities: [entity(1, 'CA03')],
    nodes: [node('CA03')],
    refetchGraph,
    refetchSchema,
    ...initial,
  };
  const view = renderHook((props: Props) => useGraphSchemaResync(props), { initialProps: base });
  let current = base;
  const update = (next: Partial<Props>) => {
    current = { ...current, ...next };
    view.rerender(current);
  };
  return { ...view, update, refetchGraph, refetchSchema };
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('useGraphSchemaResync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('어긋남이 없으면 다시 받지 않는다', async () => {
    const { refetchGraph, refetchSchema } = setup();
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(0);
    expect(refetchSchema).toHaveBeenCalledTimes(0);
  });

  it('이름이 바뀌면 0초·5초에 받고, 맞아지면 더 받지 않는다', async () => {
    const { update, refetchGraph } = setup();
    update({ entities: [entity(1, 'CA03REN')] });
    await advance(0);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
    await advance(5_000);
    expect(refetchGraph).toHaveBeenCalledTimes(2);
    update({ nodes: [node('CA03REN')] });
    await advance(30_000);
    expect(refetchGraph).toHaveBeenCalledTimes(2);
  });

  it('이름 변경의 첫 시도만 새 요청(fresh)을 요구하고, 재시도는 진행 중 요청에 합류한다', async () => {
    const { update, refetchGraph } = setup();
    update({ entities: [entity(1, 'CA03REN')] });
    await advance(60_000);
    expect(refetchGraph.mock.calls).toEqual([[{ fresh: true }], [{ fresh: false }], [{ fresh: false }]]);
  });

  it('모르는 타입뿐이면(이름 변경 아님) 첫 시도도 진행 중 요청에 합류한다', async () => {
    const { refetchGraph } = setup({ nodes: [node('고아')] });
    await advance(0);
    expect(refetchGraph.mock.calls).toEqual([[{ fresh: false }]]);
  });

  it('모르는 타입이 남으면 30초까지 세 번, 그 뒤 멈춘다(고아 타입 겸용)', async () => {
    const { update, refetchGraph } = setup({ nodes: [node('CA03'), node('고아')] });
    await advance(120_000);
    expect(refetchGraph).toHaveBeenCalledTimes(3);
    update({ entities: [entity(1, 'CA03')], nodes: [node('CA03'), node('고아')] });
    await advance(120_000);
    expect(refetchGraph).toHaveBeenCalledTimes(3);
  });

  it('그래프가 스키마보다 새로우면 스키마도 다시 받는다', async () => {
    const { update, refetchGraph, refetchSchema } = setup();
    update({ nodes: [node('CA03'), node('새타입')] });
    await advance(60_000);
    expect(refetchSchema).toHaveBeenCalledTimes(1);
    expect(refetchGraph).toHaveBeenCalledTimes(3);
  });

  it('설명만 바뀐 새 배열·타입 추가·온톨로지 전환·첫 로드는 renamed 가 아니다', async () => {
    // 첫 로드 — 로딩(undefined)에서 값이 채워지는 흐름
    const { update, refetchGraph, refetchSchema } = setup({ entities: undefined, nodes: undefined });
    update({ entities: [entity(1, 'CA03')], nodes: [node('CA03')] });
    await advance(60_000);
    // 설명만 바뀌어 같은 id:type 의 새 배열
    update({ entities: [entity(1, 'CA03')] });
    await advance(60_000);
    // 타입 추가
    update({ entities: [entity(1, 'CA03'), entity(2, 'CA04')] });
    await advance(60_000);
    // 온톨로지 전환 — 같은 id 에 다른 이름이어도 다른 온톨로지라 비교하지 않는다
    update({ ontologyId: 2, entities: undefined, nodes: undefined });
    update({ entities: [entity(1, 'X'), entity(2, 'Y')], nodes: [node('X')] });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(0);
    expect(refetchSchema).toHaveBeenCalledTimes(0);
  });

  it('언마운트하면 남은 시도를 버린다', async () => {
    const { unmount, refetchGraph } = setup({ nodes: [node('고아')] });
    await advance(0);
    unmount();
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
  });

  it('노드는 맞아도 타입이 사라지면 한 번만 받는다', async () => {
    const { update, refetchGraph, refetchSchema } = setup({
      entities: [entity(1, 'CA03'), entity(2, '미사용')],
    });
    update({ entities: [entity(1, 'CA03')] });
    await advance(120_000);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
    expect(refetchSchema).toHaveBeenCalledTimes(0);
  });

  it('콜백 참조가 바뀌어도 타이머는 재시작하지 않고 최신 콜백을 부른다', async () => {
    const { update, refetchGraph } = setup({ nodes: [node('고아')] });
    await advance(3_000);
    const next = vi.fn();
    update({ refetchGraph: next });
    await advance(2_000);
    expect(refetchGraph).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('unknown 이 풀려 닫힌 키는 다시 열린다', async () => {
    const { update, refetchGraph } = setup({ nodes: [node('새타입')] });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(3);
    update({ nodes: [node('CA03')] });
    update({ nodes: [node('새타입')] });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(6);
  });

  it('고아 타입이 있어도 이름을 되돌리면 다시 받는다', async () => {
    const nodes = [node('CA03'), node('고아')];
    const { update, refetchGraph } = setup({ nodes });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(3);
    update({ entities: [entity(1, 'CA03REN')] });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(6);
    // 이미 시도를 마친 서명으로 돌아와도 실제 이름 변경이므로 다시 받는다
    update({ entities: [entity(1, 'CA03')] });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(9);
    // 그 뒤 같은 내용의 폴링은 더 받지 않는다
    update({ entities: [entity(1, 'CA03')] });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(9);
  });

  it('멈춘 동안 시도를 다 썼어도, 풀릴 때 모르는 타입이 남아 있으면 다시 받는다', async () => {
    const { update, refetchGraph, refetchSchema } = setup({ paused: true, nodes: [node('새타입')] });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(3);
    update({ paused: false });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(6);
    expect(refetchSchema).toHaveBeenCalledTimes(2);
    // 고아 타입이 남아도 다시 여는 것은 한 번뿐 — 수정 모드를 드나들 때마다 받지 않는다
    update({ paused: true });
    update({ paused: false });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(6);
  });

  it('멈춘 채 다른 온톨로지로 갔다 돌아와도 그 서명은 다시 연다', async () => {
    const { update, refetchGraph } = setup({ paused: true, nodes: [node('새타입')] });
    await advance(60_000);
    update({ ontologyId: 2, paused: false, entities: [entity(9, 'X')], nodes: [node('X')] });
    await advance(60_000);
    update({ ontologyId: 1, entities: [entity(1, 'CA03')], nodes: [node('새타입')] });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(6);
  });

  it('어긋남이 없으면 멈춤이 풀려도 다시 받지 않는다', async () => {
    const { update, refetchGraph } = setup({ paused: true });
    update({ paused: false });
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(0);
  });

  it('StrictMode 의 effect 재실행 뒤에도 재시도가 살아 있다', async () => {
    const refetchGraph = vi.fn();
    renderHook(
      () =>
        useGraphSchemaResync({
          ontologyId: 1,
          entities: [entity(1, 'CA03')],
          nodes: [node('고아')],
          refetchGraph,
          refetchSchema: vi.fn(),
        }),
      { reactStrictMode: true },
    );
    await advance(60_000);
    expect(refetchGraph).toHaveBeenCalledTimes(3);
  });
});
