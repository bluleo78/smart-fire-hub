import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTypePalette } from '@/lib/ontology-colors';
import type { GraphData } from '@/types/ontology';

// 캔버스(Cytoscape)는 jsdom 에서 그려지지 않으므로 어떤 호출에도 자기 자신을 돌려주는 가짜로 대체한다.
// 이 테스트는 0건 오버레이의 분기·문구·콜백만 본다(WD-1127).
// (WD-1685) layout 접근 횟수를 세어 평탄 배치가 언제 도는지 본다.
const layoutSpy = vi.hoisted(() => ({ calls: 0, throwOnLayout: false }));
// (WD-1686 리뷰) cy.nodes() 가 돌려줄 가짜 노드 목록 — null 이면 기존처럼 빈 컬렉션 동작. 회귀 테스트가 노드별 id·숨김을 직접 정한다.
const nodeHolder = vi.hoisted(() => ({ nodes: null as null | { id: string; hidden: boolean }[] }));
vi.mock('cytoscape', () => {
  const fake: unknown = new Proxy(function () {}, {
    get: (_t, prop) => {
      if (prop === 'layout') {
        layoutSpy.calls += 1;
        if (layoutSpy.throwOnLayout) throw new Error('layout boom');
      }
      // 노드 목록을 쓰는 테스트에서만 batch 콜백을 실제로 실행한다(applyFlatFilter 가 batch 안에서 숨김 클래스를 바꾼다).
      if (prop === 'batch' && nodeHolder.nodes) return (cb: () => void) => cb();
      // 노드 목록이 주어졌으면 nodes() 가 그 노드들을 순회하는 컬렉션을 돌려준다(그 밖의 메서드는 가짜 자기 자신).
      if (prop === 'nodes' && nodeHolder.nodes) {
        const make = (list: { id: string; hidden: boolean }[]): unknown => {
          const items = list.map(
            (n) =>
              new Proxy(function () {}, {
                get: (_x, p) => {
                  if (p === 'id') return () => n.id;
                  if (p === 'position') return () => 1;
                  if (p === 'data') return () => undefined; // isGroup 아님(평탄 노드)
                  if (p === 'hasClass') return () => n.hidden;
                  // applyFlatFilter 가 필터 결과로 숨김 클래스를 켜고 끄는 것을 따라가, 필터 변경 전후의 숨김 상태를 실제처럼 만든다.
                  if (p === 'toggleClass')
                    return (_cls: string, on: boolean) => {
                      n.hidden = on;
                      return fake;
                    };
                  if (p === 'then') return undefined;
                  return fake;
                },
                apply: () => fake,
              }),
          );
          const collection: unknown = new Proxy(function () {}, {
            get: (_x, p) => {
              if (p === 'forEach') return (cb: (n: unknown) => void) => items.forEach(cb);
              // not('.filtered-out') — 숨은 노드를 뺀 컬렉션(실제 cy 와 같게)
              if (p === 'not') return () => make(list.filter((n) => !n.hidden));
              if (p === 'length') return 0;
              if (p === 'then') return undefined;
              return fake;
            },
            apply: () => fake,
          });
          return collection;
        };
        return () => make(nodeHolder.nodes ?? []);
      }
      // (WD-1686) layoutstop 은 가짜 cy 에서 오지 않으므로 one(이벤트, 콜백) 은 콜백을 즉시 부른다 — 배치 마감(표시 내림)을 볼 수 있게 한다.
      if (prop === 'one') return (_ev: unknown, cb: () => void) => (cb(), fake);
      return prop === 'length' ? 0 : prop === 'then' ? undefined : fake;
    },
    apply: () => fake,
  });
  const cytoscape = Object.assign(() => fake, { use: () => {} });
  return { default: cytoscape };
});
// (WD-1686) 워커 클라이언트 목 — 기본은 null(Worker 없는 환경, 동기 배치). 테스트가 holder.client 를 바꿔 끼운다.
const clientHolder = vi.hoisted(() => ({
    client: null as null | { run: (req: unknown) => Promise<unknown>; terminate: () => void; abort: () => void },
  }));
vi.mock('./eulerLayoutClient', () => ({ createEulerLayoutClient: () => clientHolder.client }));
vi.mock('cytoscape-euler', () => ({ default: {} }));
vi.mock('cytoscape-expand-collapse', () => ({ default: {} }));
vi.mock('cytoscape-fcose', () => ({ default: {} }));
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

// jsdom 에는 ResizeObserver 가 없다 — 크기 감시는 이 테스트와 무관하므로 빈 구현을 둔다.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

import InstanceGraph from './InstanceGraph';

const graph: GraphData = {
  nodes: [{ key: 'a-1', type: 'A', name: '노드 하나', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 }],
  edges: [],
};

/** 타입 A 노드만 있는 그래프에 주어진 필터·검색을 걸어 렌더한다. */
function renderGraph(props: { activeTypes: Set<string>; search: string; onResetTypes?: () => void }) {
  return render(
    <InstanceGraph
      graph={graph}
      palette={createTypePalette(['A', 'B'])}
      onNodeSelect={() => {}}
      {...props}
    />,
  );
}

describe('InstanceGraph 0건 오버레이 (WD-1127)', () => {
  it('검색어 없이 타입 필터만으로 0건이면 타입 안내와 「타입 필터 초기화」를 보이고 클릭 시 onResetTypes 를 부른다', () => {
    const onResetTypes = vi.fn();
    renderGraph({ activeTypes: new Set(['B']), search: '', onResetTypes });

    const overlay = screen.getByTestId('instance-graph-no-results');
    expect(overlay).toHaveTextContent('선택한 타입에 맞는 노드가 없습니다.');
    fireEvent.click(screen.getByRole('button', { name: '타입 필터 초기화' }));
    expect(onResetTypes).toHaveBeenCalledTimes(1);
  });

  it('검색어가 있으면 타입 필터가 걸려 있어도 검색 쪽 안내(검색어 인용, 타입 필터 초기화 없음)', () => {
    renderGraph({ activeTypes: new Set(['B']), search: '  zzz  ', onResetTypes: () => {} });

    const overlay = screen.getByTestId('instance-graph-no-results');
    expect(overlay).toHaveTextContent("'zzz'");
    expect(screen.queryByRole('button', { name: '타입 필터 초기화' })).not.toBeInTheDocument();
  });

  it('검색어가 다른 타입 노드에는 맞는데 타입 필터가 숨겨 0건이면 타입 안내(검색 초기화 없음)', () => {
    renderGraph({ activeTypes: new Set(['B']), search: '하나', onResetTypes: () => {} });

    const overlay = screen.getByTestId('instance-graph-no-results');
    expect(overlay).toHaveTextContent('선택한 타입에 맞는 노드가 없습니다.');
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '타입 필터 초기화' })).toBeInTheDocument();
  });
});

describe('InstanceGraph 평탄 배치 지연 (WD-1685)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 노드가 있는 평탄 그래프를 가짜 타이머 아래에서 그린다. 그리기 직전 배치 호출 수를 0으로 맞춘다. */
  function renderFlatWithFakeTimers() {
    vi.useFakeTimers();
    layoutSpy.calls = 0;
    return renderGraph({ activeTypes: new Set(['A']), search: '' });
  }

  it('새 그래프를 그린 직후에는 배치가 돌지 않고, 프레임·타이머가 지나야 1회 돌며 「배치 중…」 표시가 올랐다 내려간다', () => {
    renderFlatWithFakeTimers();
    // 동기로는 배치하지 않는다 — 클릭 핸들러가 배치에 막히지 않게 하는 것이 목적이다.
    expect(layoutSpy.calls).toBe(0);

    act(() => {
      vi.advanceTimersByTime(20); // rAF① — 표시를 올린다
    });
    expect(screen.getByText('배치 중…')).toBeInTheDocument();
    expect(layoutSpy.calls).toBe(0);

    act(() => {
      vi.advanceTimersByTime(60); // rAF② → setTimeout(0) — 배치 실행
    });
    expect(layoutSpy.calls).toBe(1);
    expect(screen.queryByText('배치 중…')).not.toBeInTheDocument();
  });

  it('배치 전에 언마운트하면 예약이 취소돼 배치가 돌지 않는다', () => {
    const { unmount } = renderFlatWithFakeTimers();
    unmount();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(layoutSpy.calls).toBe(0);
  });

  it('배치 전에 필터가 바뀌면 이전 예약은 취소되고 새 예약만 1회 돈다', () => {
    const { rerender } = renderFlatWithFakeTimers();
    act(() => {
      vi.advanceTimersByTime(20);
    });
    rerender(
      <InstanceGraph
        graph={graph}
        palette={createTypePalette(['A', 'B'])}
        onNodeSelect={() => {}}
        activeTypes={new Set(['A', 'B'])}
        search="노드"
      />,
    );
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(layoutSpy.calls).toBe(1);
    expect(screen.queryByText('배치 중…')).not.toBeInTheDocument();
  });
});

describe('InstanceGraph 평탄 배치 워커 통합 (WD-1686)', () => {
  type Deferred = { resolve: (v: unknown) => void; reject: (e: Error) => void };
  let pending: Deferred[];
  let terminate: ReturnType<typeof vi.fn<() => void>>;
  let abort: ReturnType<typeof vi.fn<() => void>>;
  let requests: { nodes: { id: string; locked: boolean }[] }[];

  /** 결과를 테스트가 수동으로 resolve/reject 하는 가짜 워커 클라이언트를 끼운다. */
  function installManualClient() {
    pending = [];
    requests = [];
    terminate = vi.fn<() => void>();
    abort = vi.fn<() => void>();
    clientHolder.client = {
      run: (req) => {
        requests.push(req as { nodes: { id: string; locked: boolean }[] });
        return new Promise((resolve, reject) => pending.push({ resolve, reject }));
      },
      terminate,
      abort,
    };
  }

  afterEach(() => {
    clientHolder.client = null;
    nodeHolder.nodes = null;
    vi.useRealTimers();
  });

  /** 프레임·타이머를 흘려 배치 요청이 워커로 나가는 시점까지 진행한다. */
  function advanceToRequest() {
    act(() => {
      vi.advanceTimersByTime(100);
    });
  }

  function renderWith(types: string[], search = '') {
    return (
      <InstanceGraph
        graph={graph}
        palette={createTypePalette(['A', 'B'])}
        onNodeSelect={() => {}}
        activeTypes={new Set(types)}
        search={search}
      />
    );
  }

  it('결과가 오기 전에는 「배치 중…」이 유지되고, 결과를 적용한 뒤 한 번 내려간다', async () => {
    installManualClient();
    vi.useFakeTimers();
    layoutSpy.calls = 0;
    render(renderWith(['A']));
    advanceToRequest();
    expect(pending).toHaveLength(1);
    expect(screen.getByText('배치 중…')).toBeInTheDocument();
    expect(layoutSpy.calls).toBe(0);

    await act(async () => {
      pending[0].resolve({ positions: {} });
    });
    expect(layoutSpy.calls).toBe(1); // preset 적용
    expect(screen.queryByText('배치 중…')).not.toBeInTheDocument();
  });

  it('결과 전에 필터가 바뀌면 앞 결과는 버려지고 마지막 결과 뒤에만 표시가 내려간다', async () => {
    installManualClient();
    vi.useFakeTimers();
    layoutSpy.calls = 0;
    const { rerender } = render(renderWith(['A']));
    advanceToRequest();
    rerender(renderWith(['A', 'B'], '노드'));
    advanceToRequest();
    expect(pending).toHaveLength(2);

    await act(async () => {
      pending[0].resolve({ positions: {} }); // 낡은 결과
    });
    expect(layoutSpy.calls).toBe(0);
    expect(screen.getByText('배치 중…')).toBeInTheDocument();

    await act(async () => {
      pending[1].resolve({ positions: {} });
    });
    expect(layoutSpy.calls).toBe(1);
    expect(screen.queryByText('배치 중…')).not.toBeInTheDocument();
  });

  it('결과 전에 언마운트해도 오류가 없고 늦은 결과는 cy 를 건드리지 않는다', async () => {
    installManualClient();
    vi.useFakeTimers();
    layoutSpy.calls = 0;
    const { unmount } = render(renderWith(['A']));
    advanceToRequest();
    unmount();
    expect(terminate).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending[0].resolve({ positions: {} });
    });
    expect(layoutSpy.calls).toBe(0);
  });

  it('워커가 실패하면 동기 배치로 이어지고 표시가 내려간다', async () => {
    installManualClient();
    vi.useFakeTimers();
    layoutSpy.calls = 0;
    render(renderWith(['A']));
    advanceToRequest();
    expect(screen.getByText('배치 중…')).toBeInTheDocument();

    await act(async () => {
      pending[0].reject(new Error('worker failed'));
    });
    expect(layoutSpy.calls).toBe(1); // 동기 euler 배치
    expect(screen.queryByText('배치 중…')).not.toBeInTheDocument();
  });

  it('결과 적용·동기 대체가 모두 예외여도 「배치 중…」 표시는 내려간다', async () => {
    installManualClient();
    vi.useFakeTimers();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    layoutSpy.calls = 0;
    render(renderWith(['A']));
    advanceToRequest();
    expect(screen.getByText('배치 중…')).toBeInTheDocument();

    layoutSpy.throwOnLayout = true;
    try {
      await act(async () => {
        pending[0].resolve({ positions: {} });
      });
    } finally {
      layoutSpy.throwOnLayout = false;
    }
    expect(screen.queryByText('배치 중…')).not.toBeInTheDocument();
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('client 가 없으면(Worker 불가) 기존처럼 동기 배치한다', () => {
    clientHolder.client = null;
    vi.useFakeTimers();
    layoutSpy.calls = 0;
    render(renderWith(['A']));
    advanceToRequest();
    expect(layoutSpy.calls).toBe(1);
    expect(screen.queryByText('배치 중…')).not.toBeInTheDocument();
  });

  it('결과 전에 취소돼 흩뿌림 좌표로 남은 노드는 다음 배치에서 다시 배치 요청(unlocked)에 담긴다', async () => {
    installManualClient();
    vi.useFakeTimers();
    const g2: GraphData = {
      nodes: [
        { key: 'a-1', type: 'A', name: '노드 하나', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
        { key: 'b-1', type: 'B', name: '노드 둘', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
      ],
      edges: [],
    };
    const palette = createTypePalette(['A', 'B']); // 같은 팔레트여야 fast path(요소 유지·부분 배치)를 탄다
    const ui = (types: string[], search: string) => (
      <InstanceGraph
        graph={g2}
        palette={palette}
        onNodeSelect={() => {}}
        activeTypes={new Set(types)}
        search={search}
      />
    );

    // 1) 타입 A 만 보이는 첫 배치를 끝내 a-1 을 캐시에 올린다.
    nodeHolder.nodes = [
      { id: 'a-1', hidden: false },
      { id: 'b-1', hidden: true },
    ];
    const { rerender } = render(ui(['A'], ''));
    advanceToRequest();
    await act(async () => {
      pending[0].resolve({ positions: {} });
    });

    // 2) 타입 B 를 켜면 b-1 만 새로 나타나 부분 배치를 요청한다(숨김 해제는 applyFlatFilter 가 가짜 노드에 반영).
    //    결과를 받기 전에 필터를 다시 바꿔 취소한다.
    rerender(ui(['A', 'B'], ''));
    advanceToRequest();
    expect(requests).toHaveLength(2);
    expect(requests[1].nodes.find((n) => n.id === 'b-1')?.locked).toBe(false);
    rerender(ui(['A', 'B'], '노드'));
    advanceToRequest();
    // 취소된 요청은 워커를 끊는다(abort).
    expect(abort).toHaveBeenCalledTimes(1);

    // 3) b-1 은 아직 한 번도 배치되지 않았으므로 취소 때 흩뿌림 좌표가 캐시에 담기면 안 된다 — 다음 배치에 unlocked 로 다시 담겨야 한다.
    expect(requests).toHaveLength(3);
    expect(requests[2].nodes.find((n) => n.id === 'b-1')?.locked).toBe(false);
    expect(requests[2].nodes.find((n) => n.id === 'a-1')?.locked).toBe(true);
  });
});
