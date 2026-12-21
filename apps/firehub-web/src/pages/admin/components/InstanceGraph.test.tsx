import { act, fireEvent, render, screen } from '@testing-library/react';
import type cytoscape from 'cytoscape';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTypePalette } from '@/lib/ontology-colors';
import type { GraphData } from '@/types/ontology';

// 캔버스(Cytoscape)는 jsdom 에서 그려지지 않으므로 어떤 호출에도 자기 자신을 돌려주는 가짜로 대체한다.
// 이 테스트는 0건 오버레이의 분기·문구·콜백만 본다(WD-1127).
// (WD-1685) layout 접근 횟수를 세어 평탄 배치가 언제 도는지 본다.
const layoutSpy = vi.hoisted(() => ({ calls: 0, throwOnLayout: false }));
// (WD-1686 리뷰) cy.nodes() 가 돌려줄 가짜 노드 목록 — null 이면 기존처럼 빈 컬렉션 동작. 회귀 테스트가 노드별 id·숨김을 직접 정한다.
const nodeHolder = vi.hoisted(() => ({ nodes: null as null | { id: string; hidden: boolean }[] }));
// (WD-1687) 청크 추가·드러내기는 요소·클래스·좌표 상태를 봐야 하므로, on 이면 가짜 대신 실제 cytoscape 를 헤드리스로 만든다.
// adds: cy.add 한 번에 넣은 요소 수(호출 순서대로), log: fit·animate 호출 순서(최종 fit 뒤 중앙 이동인지 본다).
const realCy = vi.hoisted(() => ({
  on: false,
  cy: null as unknown,
  adds: [] as number[],
  log: [] as { op: 'fit' | 'animate'; size?: number; padding?: number }[],
}));
vi.mock('cytoscape', async (importOriginal) => {
  const actual = ((await importOriginal()) as { default: (opts: Record<string, unknown>) => Record<string, unknown> }).default;
  /** 실제 cytoscape 를 컨테이너 없이(헤드리스) 만들고, 목이 끈 확장(expand-collapse)과 관찰용 감싸기를 붙인다. */
  const makeReal = (opts: Record<string, unknown>) => {
    const rest = { ...opts };
    delete rest.container;
    const cy = actual({ ...rest, headless: true, styleEnabled: true });
    cy.expandCollapse = () => ({ collapseAll() {}, expandAll() {} });
    const add = (cy.add as (e: unknown[]) => unknown).bind(cy);
    cy.add = (eles: unknown[]) => {
      realCy.adds.push(eles.length);
      return add(eles);
    };
    const fit = (cy.fit as (e: unknown, p: unknown) => unknown).bind(cy);
    cy.fit = (eles: { length?: number } | undefined, padding: number) => {
      realCy.log.push({ op: 'fit', size: eles?.length, padding });
      return fit(eles, padding);
    };
    cy.animate = () => {
      realCy.log.push({ op: 'animate' });
      return cy;
    };
    realCy.cy = cy;
    return cy;
  };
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
  const cytoscape = Object.assign((opts: Record<string, unknown>) => (realCy.on ? makeReal(opts) : fake), { use: () => {} });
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

describe('InstanceGraph 평탄 배치 청크 추가·드러내기 (WD-1687)', () => {
  type Deferred = { resolve: (v: unknown) => void; reject: (e: Error) => void };
  type Req = { nodes: { id: string; locked: boolean }[]; edges: unknown[] };
  let pending: Deferred[];
  let requests: Req[];
  // 워커 요청이 나간 순간까지 cy.add 가 몇 번 불렸는가 — 요청이 마지막 청크 뒤에 나가는지 본다.
  let addsAtRequest: number[];
  let abort: ReturnType<typeof vi.fn<() => void>>;
  let errSpy: ReturnType<typeof vi.spyOn>;

  /** 타입 A 노드 nA 개·타입 B 노드 nB 개와, 노드를 차례로 잇는 관계 nEdges 개의 그래프. */
  function makeGraph(nA: number, nB: number, nEdges: number): GraphData {
    const node = (key: string, type: string) => ({
      key,
      type,
      name: key,
      sourceChunkCount: 1,
      schemaVersion: 1,
      ontologyId: 1,
    });
    const nodes = [
      ...Array.from({ length: nA }, (_, i) => node(`a-${i}`, 'A')),
      ...Array.from({ length: nB }, (_, i) => node(`b-${i}`, 'B')),
    ];
    const edges = Array.from({ length: nEdges }, (_, i) => ({
      subjectKey: nodes[i % nodes.length].key,
      type: 'R',
      objectKey: nodes[(i + 1) % nodes.length].key,
    }));
    return { nodes, edges };
  }

  const palette = createTypePalette(['A', 'B']);
  // types 에 Set 을 넘기면 그 객체를 그대로 쓴다 — 같은 Set 이면 필터 결과가 바뀌지 않아 배치 effect 가 다시 돌지 않는다.
  const ui = (
    g: GraphData,
    types: string[] | Set<string>,
    extra: { selectedKey?: string; focusSeq?: number } = {},
  ) => (
    <InstanceGraph
      graph={g}
      palette={palette}
      onNodeSelect={() => {}}
      activeTypes={types instanceof Set ? types : new Set(types)}
      search=""
      {...extra}
    />
  );
  const cy = () => realCy.cy as cytoscape.Core;
  const pendingCount = () => cy().elements('.layout-pending').length;
  const isLayingOut = () => screen.queryByText('배치 중…') !== null;

  beforeEach(() => {
    realCy.on = true;
    realCy.adds = [];
    realCy.log = [];
    pending = [];
    requests = [];
    addsAtRequest = [];
    abort = vi.fn<() => void>();
    clientHolder.client = {
      run: (req) => {
        requests.push(req as Req);
        addsAtRequest.push(realCy.adds.length);
        return new Promise((resolve, reject) => pending.push({ resolve, reject }));
      },
      terminate: () => {},
      abort,
    };
    errSpy = vi.spyOn(console, 'error');
    vi.useFakeTimers();
  });

  afterEach(() => {
    // 어느 단계의 취소·드러내기에서도 오류가 나지 않아야 한다.
    expect(errSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
    realCy.on = false;
    realCy.cy = null;
    clientHolder.client = null;
    vi.useRealTimers();
  });

  /** 프레임·타이머를 ms 만큼 흘린다. */
  function advance(ms: number) {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  /** 결과 Promise 를 풀어 preset 적용(layoutstop)까지 진행한다. */
  async function resolveRequest(i: number, positions: Record<string, { x: number; y: number }> = {}) {
    await act(async () => {
      pending[i].resolve({ positions });
    });
  }

  it('한 청크를 넘는 그래프는 요소를 50개씩 여러 태스크에 숨긴 채 넣고, 마지막 청크 뒤에 워커 요청을 보낸다', () => {
    const g = makeGraph(60, 60, 130); // 노드 50·50·20 + 엣지 50·50·30 = 6청크
    render(ui(g, ['A', 'B']));
    advance(40); // rAF①·rAF② → run: 첫 청크
    expect(realCy.adds).toEqual([50]);
    expect(requests).toHaveLength(0);
    // 넣은 보일 요소는 모두 「배치 대기」로 숨어 있다(흩뿌림 좌표의 첫 그리기를 없앤다).
    expect(pendingCount()).toBe(50);
    advance(500);
    expect(realCy.adds).toEqual([50, 50, 20, 50, 50, 30]);
    expect(requests).toHaveLength(1);
    expect(addsAtRequest[0]).toBe(6);
    expect(requests[0].nodes).toHaveLength(120);
    expect(requests[0].edges).toHaveLength(130);
    expect(cy().nodes()).toHaveLength(120);
    expect(isLayingOut()).toBe(true);
  });

  it('결과 적용 뒤 노드 25개씩 여러 프레임에 드러내고, 마지막 청크·fit(32) 뒤에야 「배치 중…」이 내려가며 layoutstop 은 한 번이다', async () => {
    const g = makeGraph(60, 60, 130);
    render(ui(g, ['A', 'B']));
    advance(600);
    let stops = 0;
    cy().on('layoutstop', () => {
      stops += 1;
    });
    const positions = Object.fromEntries(g.nodes.map((n, i) => [n.key, { x: i * 10, y: (i % 7) * 10 }]));
    await resolveRequest(0, positions);
    // 첫 청크(노드 25개)만 드러났다 — 표시는 그대로다.
    expect(cy().nodes('.layout-pending')).toHaveLength(95);
    expect(isLayingOut()).toBe(true);
    // 숨은 노드에도 결과 좌표는 이미 적용됐다(드러날 때 배치된 자리에 나타난다).
    expect(cy().getElementById('b-59').position()).toEqual(positions['b-59']);
    const seen: number[] = [];
    for (let i = 0; i < 20 && pendingCount() > 0; i += 1) {
      advance(17);
      seen.push(cy().nodes('.layout-pending').length);
    }
    // 여러 프레임에 걸쳐 줄었다(한 번에 다 드러나지 않음).
    expect(new Set(seen.filter((n) => n > 0)).size).toBeGreaterThanOrEqual(2);
    expect(pendingCount()).toBe(0);
    expect(isLayingOut()).toBe(false);
    expect(stops).toBe(1);
    // 마지막 fit 은 보일 요소 전체(노드 120 + 엣지 130)에 여백 32 다.
    const fits = realCy.log.filter((l) => l.op === 'fit');
    expect(fits[fits.length - 1]).toEqual({ op: 'fit', size: 250, padding: 32 });
  });

  it('배치 중에 노드 이동을 걸면 마지막 청크를 드러내고 fit 한 뒤에 그 노드를 중앙으로 옮긴다', async () => {
    const g = makeGraph(60, 60, 130);
    const types = new Set(['A', 'B']);
    const { rerender } = render(ui(g, types));
    advance(600);
    await resolveRequest(0);
    // 드러내기 도중 서랍 이동(이동 순번 증가) — 필터는 그대로다.
    rerender(ui(g, types, { selectedKey: 'b-59', focusSeq: 1 }));
    expect(requests).toHaveLength(1);
    expect(realCy.log.some((l) => l.op === 'animate')).toBe(false);
    advance(200);
    expect(pendingCount()).toBe(0);
    const ops = realCy.log.map((l) => l.op);
    expect(ops.filter((o) => o === 'animate')).toHaveLength(1);
    // 중앙 이동은 마지막 fit 뒤다(fit 이 덮어쓰지 않게).
    expect(ops[ops.length - 1]).toBe('animate');
    expect(ops[ops.length - 2]).toBe('fit');
    expect(cy().getElementById('b-59').selected()).toBe(true);
  });

  it('청크 추가 중에 필터가 바뀌면 남은 청크가 멈추고, 다음 배치가 처음부터 다시 그린다', async () => {
    const g = makeGraph(60, 60, 130);
    const { rerender } = render(ui(g, ['A', 'B']));
    advance(40);
    expect(realCy.adds).toEqual([50]);
    rerender(ui(g, ['A']));
    advance(600);
    // 앞 배치는 요청을 내지 않았고, 새 배치가 요소를 처음부터(지우고 6청크) 다시 넣었다.
    expect(requests).toHaveLength(1);
    expect(realCy.adds).toEqual([50, 50, 50, 20, 50, 50, 30]);
    expect(cy().nodes()).toHaveLength(120);
    // 이번에는 A 만 보인다 — B 는 필터 숨김, 대기 클래스는 보일 요소에만.
    expect(requests[0].nodes).toHaveLength(60);
    expect(cy().nodes('.filtered-out')).toHaveLength(60);
    await resolveRequest(0);
    advance(200);
    expect(pendingCount()).toBe(0);
    expect(isLayingOut()).toBe(false);
  });

  it('워커 대기 중에 필터가 바뀌면 워커를 끊고, 낡은 결과는 버리며 다음 배치가 다시 그린다', async () => {
    const g = makeGraph(60, 60, 130);
    const { rerender } = render(ui(g, ['A', 'B']));
    advance(600);
    expect(requests).toHaveLength(1);
    rerender(ui(g, ['A']));
    expect(abort).toHaveBeenCalledTimes(1);
    advance(600);
    expect(requests).toHaveLength(2);
    expect(realCy.adds).toHaveLength(12); // 처음부터 다시 6청크
    await resolveRequest(0); // 낡은 결과 — 무시
    expect(cy().nodes('.layout-pending')).toHaveLength(60);
    expect(isLayingOut()).toBe(true);
    await resolveRequest(1);
    advance(200);
    expect(pendingCount()).toBe(0);
    expect(isLayingOut()).toBe(false);
  });

  it('드러내기 중에 필터가 바뀌면 남은 청크가 멈추고, 드러나지 않은 노드는 좌표 캐시에 담기지 않아 다음 배치가 다시 맡는다', async () => {
    const g = makeGraph(60, 60, 130);
    const { rerender } = render(ui(g, ['A', 'B']));
    advance(600);
    await resolveRequest(0);
    expect(pendingCount()).toBeGreaterThan(0);
    const addsBefore = realCy.adds.length;
    rerender(ui(g, ['A']));
    advance(600);
    // 다음 배치는 처음부터 다시 그렸고(요소 재추가), 이전 배치가 끝내지 못했으므로 어떤 노드도 캐시에서 잠기지 않는다.
    expect(realCy.adds.length).toBe(addsBefore + 6);
    expect(requests).toHaveLength(2);
    expect(requests[1].nodes.every((n) => !n.locked)).toBe(true);
    await resolveRequest(1);
    advance(200);
    expect(pendingCount()).toBe(0);
    expect(isLayingOut()).toBe(false);
  });

  it('청크 경계 — 노드 수가 50·25 의 배수여도 빈 청크 없이 모두 드러나고 한 번 마감한다', async () => {
    const g = makeGraph(50, 50, 100);
    render(ui(g, ['A', 'B']));
    advance(600);
    expect(realCy.adds).toEqual([50, 50, 50, 50]);
    await resolveRequest(0);
    advance(200);
    expect(pendingCount()).toBe(0);
    expect(isLayingOut()).toBe(false);
    expect(realCy.log.filter((l) => l.size === 200)).toHaveLength(1);
  });

  it('청크 크기 이하 그래프는 지금처럼 한 번에 넣고 preset 이 fit 까지 한다(대기 클래스 없음)', async () => {
    const g = makeGraph(20, 20, 30);
    render(ui(g, ['A', 'B']));
    advance(100);
    expect(realCy.adds).toEqual([70]);
    expect(pendingCount()).toBe(0);
    await resolveRequest(0);
    expect(isLayingOut()).toBe(false);
  });

  it('필터 fast path — 새로 보일 노드가 25개를 넘으면 숨긴 채 배치하고 배치된 자리에 청크로 드러낸다', async () => {
    const g = makeGraph(60, 60, 130);
    const { rerender } = render(ui(g, ['A']));
    advance(600);
    await resolveRequest(0);
    advance(200);
    expect(pendingCount()).toBe(0);
    const addsBefore = realCy.adds.length;
    // B 를 켠다 — 캐시에 없는 B 60개가 새로 보인다.
    rerender(ui(g, ['A', 'B']));
    expect(realCy.adds.length).toBe(addsBefore); // 요소는 그대로(fast path)
    expect(cy().nodes('.layout-pending')).toHaveLength(60);
    expect(requests).toHaveLength(2);
    expect(requests[1].nodes.filter((n) => !n.locked)).toHaveLength(60);
    const positions = Object.fromEntries(g.nodes.slice(60).map((n, i) => [n.key, { x: 1000 + i, y: 500 }]));
    await resolveRequest(1, positions);
    expect(cy().nodes('.layout-pending').length).toBeGreaterThan(0);
    // 드러나기 전에도 이미 배치된 자리에 있다 — 흩뿌림 자리에서 옮겨지지 않는다.
    expect(cy().getElementById('b-59').position()).toEqual(positions['b-59']);
    advance(200);
    expect(pendingCount()).toBe(0);
  });

  it('필터 fast path 드러내기 중 필터가 바뀌어도 숨은 노드가 남지 않고 다음 배치가 다시 맡는다', async () => {
    const g = makeGraph(60, 60, 130);
    const { rerender } = render(ui(g, ['A']));
    advance(600);
    await resolveRequest(0);
    advance(200);
    rerender(ui(g, ['A', 'B']));
    await resolveRequest(1);
    expect(pendingCount()).toBeGreaterThan(0);
    // 타입 B 만 보이게 — 아직 캐시에 없는 B 는 다시 배치 대상이다.
    rerender(ui(g, ['B']));
    expect(requests).toHaveLength(3);
    expect(requests[2].nodes.every((n) => !n.locked)).toBe(true);
    await resolveRequest(2);
    advance(200);
    expect(pendingCount()).toBe(0);
    // 걸러진 A 는 필터 숨김만 — 대기 클래스와 독립이다.
    expect(cy().nodes('.filtered-out')).toHaveLength(60);
  });
});
