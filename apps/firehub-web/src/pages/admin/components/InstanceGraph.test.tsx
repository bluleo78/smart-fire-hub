import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import type cytoscape from 'cytoscape';
import { useEffect } from 'react';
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
  fcoseRuns: 0,
  // (WD-1698) 가짜 fcose 가 돌 때 보이던(배치 대기가 아닌) 요소 수 — 동기 대체가 숨김을 풀고 배치하는지 본다.
  fcoseVisible: -1,
  // (WD-1698) 가짜 euler(평탄 동기 배치) 실행 수 — 묶기 해제가 배치 없이 드러내기만 하는지 본다.
  eulerRuns: 0,
  // (WD-1698) 켜면 가짜 fcose 가 던진다 — 동기 대체 실패 경로를 본다.
  fcoseThrow: false,
  collapses: 0,
  log: [] as { op: 'fit' | 'animate'; size?: number; padding?: number }[],
}));
vi.mock('cytoscape', async (importOriginal) => {
  const actual = ((await importOriginal()) as { default: (opts: Record<string, unknown>) => Record<string, unknown> }).default;
  /** 실제 cytoscape 를 컨테이너 없이(헤드리스) 만들고, 목이 끈 확장(expand-collapse)과 관찰용 감싸기를 붙인다. */
  const makeReal = (opts: Record<string, unknown>) => {
    const rest = { ...opts };
    delete rest.container;
    const cy = actual({ ...rest, headless: true, styleEnabled: true });
    // (WD-1698) collapse 는 그룹별 접기를 볼 수 있게 플러그인 결과를 흉내 낸다 — 자식(과 붙은 엣지)을 빼 보관하고 접힘 클래스를 단다.
    // 실제 플러그인처럼 메타 엣지를 다시 잇지는 않는다(이 시험은 접힌 번들 수·숨김·취소만 본다).
    realCy.collapses = 0;
    cy.expandCollapse = () => ({
      collapseAll() {},
      expandAll() {},
      collapse(eles: { forEach: (cb: (g: cytoscape.NodeSingular) => void) => void }) {
        eles.forEach((g) => {
          realCy.collapses += 1;
          const kids = g.descendants();
          g.data('collapsedChildren', kids.union(kids.connectedEdges()).remove());
          g.addClass('cy-expand-collapse-collapsed-node');
        });
      },
    });
    const add = (cy.add as (e: unknown[]) => unknown).bind(cy);
    cy.add = (eles: unknown[]) => {
      realCy.adds.push(eles.length);
      return add(eles);
    };
    // (WD-1826) 탐색의 맞춤은 요소 모음 대신 이름을 뺀 경계 상자를 fit 에 넘긴다 — 상자에 「몇 요소로 잰 것인지」를 적어 둔다.
    // 이름을 뺄지 넣을지는 배율에 따라 갈리며 graphViewport.test.ts 가 본다 — 여기서는 어느 요소로 쟀는지만 본다.
    const proto = Object.getPrototypeOf((cy.collection as () => object)()) as {
      boundingBox: ((this: { length: number }, o?: { includeLabels?: boolean }) => object) & { tagged?: boolean };
    };
    if (!proto.boundingBox.tagged) {
      const boundingBox = proto.boundingBox;
      proto.boundingBox = function (o) {
        const box = boundingBox.call(this, o);
        return Object.assign(box, { measured: this.length });
      };
      proto.boundingBox.tagged = true;
    }
    const fit = (cy.fit as (e: unknown, p: unknown) => unknown).bind(cy);
    cy.fit = (target: { length?: number; measured?: number } | undefined, padding: number) => {
      realCy.log.push({ op: 'fit', size: target?.length ?? target?.measured, padding });
      return fit(target, padding);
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
      // 시트에 가린 높이를 재는 코드가 실제 DOM 이 아닌 가짜를 받지 않게, 컨테이너는 없다고 답한다(WD-1763).
      if (prop === 'container') return () => null;
      // 화면 맞춤이 캔버스 크기를 본다(WD-1786) — 보이는 캔버스 크기로 답한다
      if (prop === 'width' || prop === 'height') return () => 600;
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
  // (WD-1698) 실제 cytoscape 에는 fcose 확장이 목이라 없으므로, 동기 fcose 대체 경로를 볼 수 있게 layoutstop 만 내는 가짜 레이아웃을 등록한다.
  // cytoscape 는 확장 레이아웃을 new 없이 부르므로 클래스가 아닌 생성자 함수 + prototype 으로 만든다.
  function FakeFcose(this: { options: unknown }, options: unknown) {
    this.options = options;
  }
  FakeFcose.prototype.run = function (this: { trigger: (e: string) => void }) {
    realCy.fcoseRuns += 1;
    if (realCy.fcoseThrow) throw new Error('fcose boom');
    const c = realCy.cy as { elements(): { not(s: string): { length: number } } } | null;
    realCy.fcoseVisible = c ? c.elements().not('.layout-pending').length : -1;
    this.trigger('layoutstop');
    return this;
  };
  (actual as unknown as (k: string, n: string, f: unknown) => void)('layout', 'fcose', FakeFcose);
  // (WD-1698) 평탄 동기 배치(euler)도 목이라 없으므로 layoutstop 만 내는 가짜를 등록해 실행 수를 센다.
  function FakeEuler(this: { options: unknown }, options: unknown) {
    this.options = options;
  }
  FakeEuler.prototype.run = function (this: { trigger: (e: string) => void }) {
    realCy.eulerRuns += 1;
    this.trigger('layoutstop');
    return this;
  };
  (actual as unknown as (k: string, n: string, f: unknown) => void)('layout', 'euler', FakeEuler);
  const cytoscape = Object.assign((opts: Record<string, unknown>) => (realCy.on ? makeReal(opts) : fake), { use: () => {} });
  return { default: cytoscape };
});
// (WD-1686) 워커 클라이언트 목 — 기본은 null(Worker 없는 환경, 동기 배치). 테스트가 holder.client 를 바꿔 끼운다.
const clientHolder = vi.hoisted(() => ({
    client: null as null | {
      run: (req: unknown) => Promise<unknown>;
      runGrouped?: (req: unknown) => Promise<unknown>;
      terminate: () => void;
      abort: () => void;
    },
  }));
vi.mock('./eulerLayoutClient', () => ({ createEulerLayoutClient: () => clientHolder.client }));
vi.mock('cytoscape-euler', () => ({ default: {} }));
vi.mock('cytoscape-expand-collapse', () => ({ default: {} }));
vi.mock('cytoscape-fcose', () => ({ default: {} }));
// (WD-1826) 테마 전환을 볼 수 있게 값을 바꿔 끼울 수 있는 목으로 둔다 — 기본은 라이트다.
const themeHolder = vi.hoisted(() => ({ theme: 'light' }));
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: themeHolder.theme }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

// jsdom 에는 ResizeObserver 가 없다 — 빈 구현을 두고, 크기 변경 시험이 직접 부를 수 있게 콜백만 모아 둔다.
const resizeCallbacks: (() => void)[] = [];
vi.stubGlobal(
  'ResizeObserver',
  class {
    constructor(cb: () => void) {
      resizeCallbacks.push(cb);
    }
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

describe('InstanceGraph 이름 층 (WD-1826)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    realCy.on = false;
    realCy.cy = null;
    themeHolder.theme = 'light';
  });

  it('이름 층 canvas 가 aria-hidden 이고 클릭을 막지 않는다', () => {
    renderGraph({ activeTypes: new Set(['A']), search: '' });
    const canvas = screen.getByTestId('instance-graph-names');
    expect(canvas.tagName).toBe('CANVAS');
    expect(canvas).toHaveAttribute('aria-hidden', 'true');
    expect(canvas).toHaveClass('pointer-events-none');
  });

  /** cytoscape 가 이름을 그리지 않는지 — 노드를 하나 넣어 본다(상태가 바뀐 뒤 들어온 요소도 같은 상태여야 한다) */
  const hidesNames = () => {
    const probe = (realCy.cy as cytoscape.Core).add({ data: { color: '#ff0000' } });
    const hidden = probe.numericStyle('min-zoomed-font-size') > 0;
    probe.remove();
    return hidden;
  };
  const ui = (search = '') => (
    <InstanceGraph
      graph={graph}
      palette={createTypePalette(['A', 'B'])}
      onNodeSelect={() => {}}
      activeTypes={null}
      search={search}
    />
  );

  it('테마가 바뀌어도 이름 감춤이 유지된다', () => {
    realCy.on = true;
    const context: unknown = new Proxy({}, {
      get: (_t, prop) => (prop === 'measureText' ? (s: string) => ({ width: s.length * 6 }) : () => context),
      set: () => true,
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    const { rerender } = render(ui());
    expect(hidesNames()).toBe(true);
    themeHolder.theme = 'dark';
    rerender(ui(' '));
    expect(hidesNames()).toBe(true);
    const node = (realCy.cy as cytoscape.Core).add({ data: { id: 'probe', color: '#ff0000' } });
    expect(node.style('color')).toBe('rgb(229,231,235)'); // 다크 이름색(graphChrome) — 스타일시트가 실제로 다시 들어갔다
  });

  it('가리킨 채 캔버스를 벗어나면 강조를 풀어 이름이 돌아오고, 같은 노드로 되돌아오면 다시 강조한다', () => {
    realCy.on = true;
    clientHolder.client = null;
    vi.useFakeTimers();
    try {
      const context: unknown = new Proxy({}, {
        get: (_t, prop) => (prop === 'measureText' ? (s: string) => ({ width: s.length * 6 }) : () => context),
        set: () => true,
      });
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
      const node = (key: string) => ({ key, type: 'A', name: key, sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 });
      const three: GraphData = { nodes: ['a', 'b', 'c'].map(node), edges: [{ subjectKey: 'a', type: 'R', objectKey: 'b' }] };
      const { unmount } = render(
        <InstanceGraph graph={three} palette={createTypePalette(['A'])} onNodeSelect={() => {}} activeTypes={null} search="" />,
      );
      act(() => void vi.advanceTimersByTime(500));
      const cy = realCy.cy as cytoscape.Core;
      ['a', 'b', 'c'].forEach((id, i) => cy.getElementById(id).position({ x: i * 2000, y: 0 }));
      cy.zoom(0.5);
      act(() => void vi.advanceTimersByTime(200));
      const a = cy.getElementById('a');
      const names = () => {
        cy.emit('render');
        const { names: shown } = cy.scratch('_graphNames') as { names: { id: string; kind: string }[] };
        return shown.filter((n) => n.kind === 'node').map((n) => n.id).sort();
      };
      const highlighted = () => cy.elements('.faded, .spotlight').length > 0;
      const container = screen.getByTestId('instance-graph-names').previousElementSibling!;
      const leave = () => container.dispatchEvent(new MouseEvent('mouseleave'));
      // cytoscape 처럼 원래 DOM 이벤트를 함께 싣는다. 같은 노드로 돌아오면 mouseover 없이 mousemove 만 온다
      const move = (buttons: number) =>
        a.emit({ type: 'mousemove', originalEvent: new MouseEvent('mousemove', { buttons }) } as never);

      a.emit('mouseover');
      expect(names()).toEqual(['a', 'b']);
      leave();
      expect(highlighted()).toBe(false);
      expect(names()).toEqual(['a', 'b', 'c']);

      move(0);
      expect(a.hasClass('spotlight')).toBe(true);
      expect(names()).toEqual(['a', 'b']);

      // 노드를 끄는 채 벗어나도 풀리고, 단추를 놓기 전에는 다시 강조하지 않는다
      leave();
      move(1);
      expect(highlighted()).toBe(false);
      move(0);
      expect(a.hasClass('spotlight')).toBe(true);

      // 정리 뒤의 늦은 이벤트는 파기된 cy 를 건드리지 않는다
      const removed = vi.spyOn(container, 'removeEventListener');
      unmount();
      expect(removed).toHaveBeenCalledWith('mouseleave', expect.any(Function));
      expect(leave).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('배율 1 을 넘나들면 스타일시트를 다시 넣지 않고 cytoscape 이름을 되살리고 감춘다', () => {
    realCy.on = true;
    vi.useFakeTimers();
    try {
      const context: unknown = new Proxy({}, {
        get: (_t, prop) => (prop === 'measureText' ? (s: string) => ({ width: s.length * 6 }) : () => context),
        set: () => true,
      });
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
      const { rerender } = render(ui());
      act(() => void vi.advanceTimersByTime(500));
      const cy = realCy.cy as cytoscape.Core;
      const setStyle = vi.spyOn(cy, 'setStyle' as never);
      const zoomTo = (zoom: number) => {
        cy.zoom(zoom);
        act(() => void vi.advanceTimersByTime(200));
      };
      zoomTo(0.5);
      expect(hidesNames()).toBe(true);
      zoomTo(1.2);
      expect(hidesNames()).toBe(false);
      expect(cy.getElementById('a-1').numericStyle('min-zoomed-font-size')).toBe(0);
      expect(setStyle).not.toHaveBeenCalled();
      // 이름이 보이는 배율에서 테마를 바꿔도 이름이 남는다
      themeHolder.theme = 'dark';
      rerender(ui(' '));
      expect(setStyle).toHaveBeenCalledTimes(1);
      expect(cy.getElementById('a-1').numericStyle('min-zoomed-font-size')).toBe(0);
      zoomTo(0.5);
      expect(cy.getElementById('a-1').numericStyle('min-zoomed-font-size')).toBeGreaterThan(0);
      expect(setStyle).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('이름 층을 쓸 수 없으면 cytoscape 이름을 감추지 않는다', () => {
    realCy.on = true;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    render(ui());
    expect(hidesNames()).toBe(false);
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
    extra: { selectedKey?: string | null; focusKey?: string; focusSeq?: number; search?: string } = {},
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

  it('결과 적용 뒤 노드 25개씩 여러 프레임에 드러내고, 마지막 청크·fit(48) 뒤에야 「배치 중…」이 내려가며 layoutstop 은 한 번이다', async () => {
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
    // 마지막 fit 은 보일 요소 전체(노드 120 + 엣지 130)에 여백 48(전체 보기와 같은 값, WD-1766)이다.
    const fits = realCy.log.filter((l) => l.op === 'fit');
    expect(fits[fits.length - 1]).toEqual({ op: 'fit', size: 250, padding: 48 });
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

  /** A 만 보이는 배치를 끝낸 화면에서 숨은 b-59 를 연 상태 — 좁은 화면의 「그래프에서 보기」 직전(WD-1748). */
  async function openHiddenNode() {
    const g = makeGraph(60, 60, 130);
    const view = render(ui(g, ['A']));
    advance(600);
    await resolveRequest(0);
    advance(200);
    view.rerender(ui(g, ['A'], { selectedKey: 'b-59' }));
    realCy.log = [];
    return { g, rerender: view.rerender };
  }
  const animateCount = () => realCy.log.filter((l) => l.op === 'animate').length;

  /** 한 번의 rerender 로 B 를 켜고 선택을 비운 채 b-59 로 이동을 걸고, 배치·드러내기를 끝낸다. */
  async function focusAfterClosing() {
    const { g, rerender } = await openHiddenNode();
    rerender(ui(g, ['A', 'B'], { selectedKey: null, focusKey: 'b-59', focusSeq: 1 }));
    await resolveRequest(1);
    advance(200);
    return { g, rerender };
  }

  it('선택이 비어도 focusKey 노드를 가운데로 옮기고 선택은 만들지 않는다 (WD-1748)', async () => {
    await focusAfterClosing();
    expect(animateCount()).toBe(1);
    expect(cy().nodes(':selected')).toHaveLength(0);
  });

  /** 켜진 커밋의 effect 안에서 시간을 흘려, 지연된 필터가 따라오기 전에 앞 배치를 끝낸다. */
  function FinishLayoutOnCommit({ on }: { on: boolean }) {
    useEffect(() => {
      if (on) vi.advanceTimersByTime(200);
    }, [on]);
    return null;
  }

  /** A 만 드러내는 중(앞 배치가 아직 끝나지 않음)인 화면 — 필터가 바뀌는 커밋에서 앞 배치를 끝내 볼 때 쓴다. */
  async function renderWhileRevealing() {
    const g = makeGraph(60, 60, 130);
    const onlyA = new Set(['A']);
    const view = (types: string[] | Set<string>, on: boolean, extra?: Parameters<typeof ui>[2]) => (
      <>
        {ui(g, types, extra)}
        <FinishLayoutOnCommit on={on} />
      </>
    );
    const { rerender } = render(view(onlyA, false));
    advance(600);
    await resolveRequest(0);
    expect(isLayingOut()).toBe(true);
    return { view, rerender, onlyA };
  }

  it('필터를 풀며 이동을 건 직후 앞 배치가 끝나도 이동이 사라지지 않는다 (WD-1748)', async () => {
    const { view, rerender } = await renderWhileRevealing();
    rerender(view(['A', 'B'], true, { selectedKey: null, focusKey: 'b-59', focusSeq: 1 }));
    await resolveRequest(1);
    advance(200);
    expect(animateCount()).toBe(1);
  });

  it('검색어에 공백만 더해져 다시 그리지 않으면, 앞 배치가 끝날 때 숨은 노드로의 이동을 버린다 (WD-1748)', async () => {
    const { view, rerender, onlyA } = await renderWhileRevealing();
    const extra = { selectedKey: null, focusKey: 'b-59', focusSeq: 1, search: ' ' };
    rerender(view(onlyA, true, extra));
    expect(isLayingOut()).toBe(false);
    // 나중에 무관하게 필터를 켜 그 노드가 보여도 화면이 갑자기 옮겨 가지 않는다
    rerender(view(['A', 'B'], true, extra));
    await resolveRequest(1);
    advance(200);
    expect(animateCount()).toBe(0);
  });

  it('옮긴 뒤 필터를 바꿔 다시 그려도 다시 옮기지 않는다 (WD-1748)', async () => {
    const { g, rerender } = await focusAfterClosing();
    const extra = { selectedKey: null, focusKey: 'b-59', focusSeq: 1 };
    rerender(ui(g, ['A'], extra));
    advance(200);
    rerender(ui(g, ['A', 'B'], extra));
    advance(200);
    expect(animateCount()).toBe(1);
  });

  it('숨은 노드로 옮기기를 걸어 둔 채 서랍을 닫으면 그 노드가 다시 보여도 옮기지 않는다 (WD-1748)', async () => {
    const { g, rerender } = await openHiddenNode();
    rerender(ui(g, ['A'], { selectedKey: 'b-59', focusKey: 'b-59', focusSeq: 1 }));
    rerender(ui(g, ['A'], { selectedKey: null, focusKey: 'b-59', focusSeq: 1 }));
    rerender(ui(g, ['A', 'B'], { selectedKey: null, focusKey: 'b-59', focusSeq: 1 }));
    await resolveRequest(1);
    advance(200);
    expect(animateCount()).toBe(0);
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

describe('InstanceGraph 화면 조절 버튼·키보드 (WD-1696)', () => {
  type Deferred = { resolve: (v: unknown) => void };
  let pending: Deferred[];
  let errSpy: ReturnType<typeof vi.spyOn>;

  // 타입 A 노드 3개(서로 이어짐)와 타입 B 노드 2개 — B 를 필터로 숨겨 「전체 보기」 기준에서 빠지는지 본다.
  const node = (key: string, type: string) => ({ key, type, name: key, sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 });
  const g: GraphData = {
    nodes: [node('a-0', 'A'), node('a-1', 'A'), node('a-2', 'A'), node('b-0', 'B'), node('b-1', 'B')],
    edges: [
      { subjectKey: 'a-0', type: 'R', objectKey: 'a-1' },
      { subjectKey: 'a-1', type: 'R', objectKey: 'a-2' },
    ],
  };
  // 워커 배치 결과 좌표 — 배율이 한계(2.5)에 바로 닿지 않을 만큼 넓게 벌린다.
  const positions = {
    'a-0': { x: 0, y: 0 },
    'a-1': { x: 600, y: 100 },
    'a-2': { x: 300, y: 500 },
    'b-0': { x: 900, y: 0 },
    'b-1': { x: 0, y: 900 },
  };
  const palette = createTypePalette(['A', 'B']);
  const cy = () => realCy.cy as cytoscape.Core;
  const isLayingOut = () => screen.queryByText('배치 중…') !== null;
  const group = () => screen.queryByRole('group', { name: '그래프 화면 조절' });
  const btn = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

  /** 탭 패널(role=tabpanel, tabindex=0) 안에 검색 입력과 InstanceGraph 를 둔 화면 — OntologyPage 의 그래프 탭 구조를 흉내 낸다. */
  function Host({ graph = g, types = ['A', 'B'], show = true }: { graph?: GraphData; types?: string[]; show?: boolean }) {
    return (
      <div role="tabpanel" tabIndex={0} data-testid="panel">
        <input aria-label="그래프 검색" />
        {show && (
          <InstanceGraph graph={graph} palette={palette} onNodeSelect={() => {}} activeTypes={new Set(types)} search="" />
        )}
      </div>
    );
  }

  beforeEach(() => {
    realCy.on = true;
    realCy.adds = [];
    realCy.log = [];
    pending = [];
    clientHolder.client = {
      run: () => new Promise((resolve) => pending.push({ resolve })),
      terminate: () => {},
      abort: () => {},
    };
    errSpy = vi.spyOn(console, 'error');
    vi.useFakeTimers();
  });

  afterEach(() => {
    // 버튼·키 조작과 cy 이벤트 구독 어디에서도 오류(act 경고 포함)가 나지 않아야 한다.
    expect(errSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
    realCy.on = false;
    realCy.cy = null;
    clientHolder.client = null;
    vi.useRealTimers();
  });

  function advance(ms: number) {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  /** 헤드리스 cytoscape 는 컨테이너가 없어 화면 크기가 1×1 이다 — 800×600 화면으로 정해 이동·맞춤 값을 잴 수 있게 한다. */
  function setViewportSize() {
    (cy() as unknown as { _private: { sizeCache: unknown } })._private.sizeCache = { width: 800, height: 600 };
  }

  /** 그리고 배치(워커 결과 적용)까지 끝낸 상태로 만든다. */
  async function renderReady(props: { types?: string[] } = {}) {
    const utils = render(<Host {...props} />);
    setViewportSize();
    advance(100);
    await act(async () => {
      pending[0].resolve({ positions });
    });
    advance(200);
    expect(isLayingOut()).toBe(false);
    return utils;
  }

  /** 대상에 keydown 을 보내고 기본 동작이 막혔는지 돌려준다. */
  function press(target: Element, init: KeyboardEventInit): boolean {
    const ev = createEvent.keyDown(target, init);
    fireEvent(target, ev);
    return ev.defaultPrevented;
  }

  /** 뷰포트를 배율 1·이동 0 으로 되돌린다(zoom 이벤트가 버튼 상태를 갱신하므로 act 로 감싼다). */
  function resetViewport() {
    act(() => {
      cy().viewport({ zoom: 1, pan: { x: 0, y: 0 } });
    });
  }

  it('그래프가 그려지면 확대·축소·전체 보기 버튼이 role=group 「그래프 화면 조절」 안에 보인다', async () => {
    await renderReady();
    const grp = group();
    expect(grp).not.toBeNull();
    const buttons = within(grp as HTMLElement).getAllByRole('button');
    // 파이프라인 컨트롤과 같은 순서·이름·단축키 안내
    expect(buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['확대', '축소', '전체 보기']);
    expect(buttons.map((b) => b.getAttribute('title'))).toEqual(['확대 (+)', '축소 (-)', '전체 보기 (0)']);
    // 32×32(size-8) 버튼
    for (const b of buttons) expect(b.className).toContain('size-8');
  });

  it('확대를 누르면 화면 가운데 기준으로 배율이 1.25배가 되고 최대 배율에서 확대 버튼이 비활성이 된다', async () => {
    await renderReady();
    resetViewport();
    // 화면 가운데(400,300)가 가리키는 모델 좌표 — 확대 뒤에도 같아야 가운데 기준이다.
    const centerModel = () => ({ x: (400 - cy().pan().x) / cy().zoom(), y: (300 - cy().pan().y) / cy().zoom() });
    const before = centerModel();
    fireEvent.click(btn('확대'));
    expect(cy().zoom()).toBeCloseTo(1.25, 6);
    expect(centerModel().x).toBeCloseTo(before.x, 6);
    expect(centerModel().y).toBeCloseTo(before.y, 6);
    fireEvent.click(btn('축소'));
    expect(cy().zoom()).toBeCloseTo(1, 6);

    // 끝까지 확대하면 maxZoom(2.5)에서 멈추고 확대 버튼이 비활성이 된다.
    for (let i = 0; i < 10 && !btn('확대').disabled; i += 1) fireEvent.click(btn('확대'));
    expect(cy().zoom()).toBe(2.5);
    expect(btn('확대')).toBeDisabled();
    expect(btn('축소')).toBeEnabled();
    // 한계에 닿아 방금 누른 확대 버튼이 비활성이 돼도 포커스가 본문으로 떨어지지 않고 축소 버튼으로 옮겨 간다(키 조작 이어짐).
    expect(btn('축소')).toHaveFocus();

    // 휠 줌처럼 버튼 밖에서 배율이 바뀌어도 비활성 상태가 실제 배율을 따라간다(zoom 이벤트 구독).
    act(() => {
      cy().zoom(1);
    });
    expect(btn('확대')).toBeEnabled();
    act(() => {
      cy().zoom(2.5);
    });
    expect(btn('확대')).toBeDisabled();
    act(() => {
      cy().zoom(0.2);
    });
    expect(btn('확대')).toBeEnabled();
    expect(btn('축소')).toBeDisabled();
    // 비활성 직전 한계에서 키로 눌러도 minZoom 아래로 내려가지 않는다(클램프).
    press(screen.getByTestId('panel'), { key: '-' });
    expect(cy().zoom()).toBe(0.2);
  });

  it('크기가 바뀌면 보이는 요소에 다시 맞추되, 고른 노드로 옮기는 중이면 그 이동을 끊지 않는다 (WD-1763)', async () => {
    resizeCallbacks.length = 0;
    await renderReady();
    // happy-dom 은 배치가 없어 컨테이너 크기가 0(=숨음, WD-1786)이므로 보이는 크기를 준다
    const size = { width: 800, height: 600 };
    // 컨테이너는 헤드리스 cy 가 돌려주지 않으므로 요소 공통 속성을 덮고 시험 끝에 되돌린다
    const spies = [
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => size.width),
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => size.height),
    ];
    const resize = () => {
      act(() => resizeCallbacks.forEach((cb) => cb()));
      setViewportSize(); // cy.resize() 가 크기 캐시를 비운다
      advance(200);
    };
    const animated = vi.spyOn(cy(), 'animated').mockReturnValue(true);
    realCy.log = [];
    resize();
    expect(realCy.log).toEqual([]);

    animated.mockReturnValue(false);
    resize();
    expect(realCy.log).toEqual([{ op: 'fit', size: cy().elements().length, padding: 48 }]);

    // (WD-1786) 본문이 숨었다가(0×0) 같은 크기로 돌아오면 다시 맞추지 않아 보던 배율·위치가 남는다
    realCy.log = [];
    Object.assign(size, { width: 0, height: 0 });
    resize();
    Object.assign(size, { width: 800, height: 600 });
    resize();
    expect(realCy.log).toEqual([]);
    spies.forEach((spy) => spy.mockRestore());
  });

  it('전체 보기를 누르면 확대 전처럼 보이는 요소에 맞춰지고 필터로 숨긴 노드는 기준에서 빠진다', async () => {
    await renderReady({ types: ['A'] });
    // 숨긴 B 노드를 아주 멀리 둔다 — 기준에 들어가면 배율이 크게 작아진다.
    act(() => {
      cy().getElementById('b-0').position({ x: 20000, y: 20000 });
    });
    fireEvent.click(btn('확대'));
    fireEvent.click(btn('확대'));
    realCy.log = [];
    fireEvent.click(btn('전체 보기'));

    const visible = cy().elements().not('.filtered-out');
    expect(visible.length).toBeLessThan(cy().elements().length);
    // 보이는 요소(노드 3 + 관계 2)에 여백 48 으로 맞췄다.
    expect(realCy.log).toEqual([{ op: 'fit', size: visible.length, padding: 48 }]);
    expect(visible.length).toBe(5);
    // 보이는 요소는 모두 화면 안(여백 48 안쪽)에 들어오고, 숨긴 노드는 화면 밖이다.
    const bb = visible.renderedBoundingBox();
    expect(bb.x1).toBeGreaterThanOrEqual(47);
    expect(bb.y1).toBeGreaterThanOrEqual(47);
    expect(bb.x2).toBeLessThanOrEqual(753);
    expect(bb.y2).toBeLessThanOrEqual(553);
    expect(cy().getElementById('b-0').renderedPosition().x).toBeGreaterThan(800);
  });

  it('그래프 탭 패널에 포커스가 있을 때 →·Shift+→·↓·+·=·-·0 이 캔버스를 바꾸고 기본 동작을 막는다', async () => {
    await renderReady();
    const panel = screen.getByTestId('panel');
    panel.focus();
    resetViewport();

    // → : 화면 폭의 10%(80px)만큼 뷰가 오른쪽으로 — 콘텐츠는 왼쪽으로 밀린다.
    expect(press(panel, { key: 'ArrowRight' })).toBe(true);
    expect(cy().pan()).toEqual({ x: -80, y: 0 });
    // Shift+→ : 30%(240px)
    expect(press(panel, { key: 'ArrowRight', shiftKey: true })).toBe(true);
    expect(cy().pan()).toEqual({ x: -320, y: 0 });
    // ↓ : 높이의 10%(60px)
    expect(press(panel, { key: 'ArrowDown' })).toBe(true);
    expect(cy().pan()).toEqual({ x: -320, y: -60 });
    // ← ↑ 는 반대 방향
    expect(press(panel, { key: 'ArrowLeft' })).toBe(true);
    expect(press(panel, { key: 'ArrowUp' })).toBe(true);
    expect(cy().pan()).toEqual({ x: -240, y: 0 });

    resetViewport();
    expect(press(panel, { key: '+' })).toBe(true);
    expect(cy().zoom()).toBeCloseTo(1.25, 6);
    expect(press(panel, { key: '=' })).toBe(true);
    expect(cy().zoom()).toBeCloseTo(1.5625, 6);
    expect(press(panel, { key: '-' })).toBe(true);
    expect(cy().zoom()).toBeCloseTo(1.25, 6);

    realCy.log = [];
    expect(press(panel, { key: '0' })).toBe(true);
    expect(realCy.log).toEqual([{ op: 'fit', size: cy().elements().length, padding: 48 }]);

    // 버튼 묶음에 포커스가 있을 때도 같은 키가 동작한다(버튼은 패널 안이라 이벤트가 올라온다).
    resetViewport();
    const zoomIn = btn('확대');
    zoomIn.focus();
    expect(press(zoomIn, { key: 'ArrowRight' })).toBe(true);
    expect(cy().pan()).toEqual({ x: -80, y: 0 });
  });

  it('노드 목록 안의 ↓, 검색 입력 안의 키, Ctrl·Meta·Alt 조합은 캔버스를 움직이지 않는다', async () => {
    await renderReady();
    const panel = screen.getByTestId('panel');
    resetViewport();

    // 노드 목록(GraphKeyboardList) 은 ↓ 로 항목을 옮긴다 — 캔버스는 그대로다.
    const item = screen.getByTestId('instance-graph-node-list').querySelector('button') as HTMLButtonElement;
    // 포커스가 들어오면 목록이 오버레이로 드러난다(상태 변경) — act 로 감싼다.
    act(() => {
      item.focus();
    });
    press(item, { key: 'ArrowDown' });
    press(item, { key: '+' });
    expect(cy().pan()).toEqual({ x: 0, y: 0 });
    expect(cy().zoom()).toBe(1);

    // 검색 입력 안에서는 글자·방향키를 가로채지 않는다.
    const input = screen.getByRole('textbox', { name: '그래프 검색' });
    expect(press(input, { key: 'ArrowRight' })).toBe(false);
    expect(press(input, { key: '0' })).toBe(false);
    expect(press(input, { key: '-' })).toBe(false);
    expect(cy().pan()).toEqual({ x: 0, y: 0 });
    expect(cy().zoom()).toBe(1);

    // 브라우저 확대(Ctrl+-)·그 밖의 조합키는 건드리지 않는다.
    expect(press(panel, { key: '-', ctrlKey: true })).toBe(false);
    expect(press(panel, { key: '=', metaKey: true })).toBe(false);
    expect(press(panel, { key: 'ArrowRight', altKey: true })).toBe(false);
    expect(cy().pan()).toEqual({ x: 0, y: 0 });
    expect(cy().zoom()).toBe(1);
  });

  it('빈 그래프·필터 0건 안내에서는 버튼 묶음이 없고 키도 가로채지 않는다', () => {
    const { rerender } = render(<Host graph={{ nodes: [], edges: [] }} />);
    expect(screen.getByTestId('instance-graph-empty')).toBeInTheDocument();
    expect(group()).toBeNull();
    expect(press(screen.getByTestId('panel'), { key: 'ArrowRight' })).toBe(false);

    rerender(<Host types={['C']} />);
    advance(300);
    expect(screen.getByTestId('instance-graph-no-results')).toBeInTheDocument();
    expect(group()).toBeNull();
    expect(press(screen.getByTestId('panel'), { key: '+' })).toBe(false);
  });

  it('「배치 중…」 동안 버튼이 disabled 이고 키가 무시된다', () => {
    render(<Host />);
    setViewportSize();
    advance(100);
    expect(isLayingOut()).toBe(true);
    for (const name of ['확대', '축소', '전체 보기']) expect(btn(name)).toBeDisabled();
    const before = { pan: cy().pan(), zoom: cy().zoom() };
    expect(press(screen.getByTestId('panel'), { key: 'ArrowRight' })).toBe(false);
    expect(press(screen.getByTestId('panel'), { key: '+' })).toBe(false);
    expect(cy().pan()).toEqual(before.pan);
    expect(cy().zoom()).toBe(before.zoom);
  });

  it('버튼에 포커스가 있다가 「배치 중…」으로 disabled 가 되면 포커스가 탭 패널로 옮겨 키 조작이 이어진다', async () => {
    const { rerender } = await renderReady();
    btn('확대').focus();
    expect(btn('확대')).toHaveFocus();
    // 노드 구성이 달라진 새 그래프 → 다시 배치(「배치 중…」) 로 버튼이 disabled 가 된다.
    const g2: GraphData = { nodes: [...g.nodes, node('a-9', 'A')], edges: g.edges };
    rerender(<Host graph={g2} />);
    advance(100);
    expect(isLayingOut()).toBe(true);
    expect(btn('확대')).toBeDisabled();
    expect(screen.getByTestId('panel')).toHaveFocus();
  });

  it('언마운트 뒤 탭 패널 keydown 이 cy 를 건드리지 않는다(리스너 해제)', async () => {
    const { rerender } = await renderReady();
    // 탭 패널에서 keydown 리스너를 떼는지 본다 — cyRef 가 null 이 되어 막히는 것과 별개로 리스너 자체가 남지 않아야 한다.
    const removeSpy = vi.spyOn(screen.getByTestId('panel'), 'removeEventListener');
    const old = cy();
    const panBy = vi.spyOn(old, 'panBy');
    const zoom = vi.spyOn(old, 'zoom');
    rerender(<Host show={false} />);
    const panel = screen.getByTestId('panel');
    zoom.mockClear();
    expect(press(panel, { key: 'ArrowRight' })).toBe(false);
    expect(press(panel, { key: '+' })).toBe(false);
    expect(panBy).not.toHaveBeenCalled();
    expect(zoom).not.toHaveBeenCalled();
    expect(removeSpy.mock.calls.filter((c) => c[0] === 'keydown')).toHaveLength(1);
  });

  it('탭 패널이 없으면 그래프 루트에 키를 단다', async () => {
    render(<InstanceGraph graph={g} palette={palette} onNodeSelect={() => {}} activeTypes={new Set(['A', 'B'])} search="" />);
    setViewportSize();
    advance(100);
    await act(async () => {
      pending[0].resolve({ positions });
    });
    advance(200);
    resetViewport();
    expect(press(btn('확대'), { key: 'ArrowDown' })).toBe(true);
    expect(cy().pan()).toEqual({ x: 0, y: -60 });
  });
});

describe('InstanceGraph 타입 묶기 워커·해제 경로 (WD-1698)', () => {
  type Deferred = { resolve: (v: unknown) => void; reject: (e: Error) => void };
  type GroupedReq = { parents: string[]; nodes: { id: string; parent: string }[]; edges: unknown[] };
  let flatPending: Deferred[];
  let groupedPending: Deferred[];
  let groupedReqs: GroupedReq[];
  let abort: ReturnType<typeof vi.fn<() => void>>;
  let errSpy: ReturnType<typeof vi.spyOn>;

  /** 타입 A·B 노드 각 n 개와 관계 몇 개. */
  function makeGraph(n: number): GraphData {
    const node = (key: string, type: string) => ({ key, type, name: key, sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 });
    const nodes = [
      ...Array.from({ length: n }, (_, i) => node(`a-${i}`, 'A')),
      ...Array.from({ length: n }, (_, i) => node(`b-${i}`, 'B')),
    ];
    const edges = Array.from({ length: 5 }, (_, i) => ({ subjectKey: nodes[i].key, type: 'R', objectKey: nodes[i + n].key }));
    return { nodes, edges };
  }
  const palette = createTypePalette(['A', 'B']);
  const ui = (g: GraphData, grouped: boolean, types: string[] = ['A', 'B']) => (
    <InstanceGraph
      graph={g}
      palette={palette}
      onNodeSelect={() => {}}
      activeTypes={new Set(types)}
      search=""
      grouped={grouped}
    />
  );
  const cy = () => realCy.cy as cytoscape.Core;
  const isLayingOut = () => screen.queryByTestId('instance-graph-laying-out') !== null;
  const collapsedCount = () => cy().nodes('.cy-expand-collapse-collapsed-node').length;
  const pendingCount = () => cy().elements('.layout-pending').length;
  function advance(ms = 100) {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  beforeEach(() => {
    realCy.on = true;
    realCy.adds = [];
    realCy.log = [];
    realCy.fcoseRuns = 0;
    realCy.eulerRuns = 0;
    flatPending = [];
    groupedPending = [];
    groupedReqs = [];
    abort = vi.fn<() => void>();
    clientHolder.client = {
      run: () => new Promise((resolve, reject) => flatPending.push({ resolve, reject })),
      runGrouped: (req) => {
        groupedReqs.push(req as GroupedReq);
        return new Promise((resolve, reject) => groupedPending.push({ resolve, reject }));
      },
      terminate: () => {},
      abort,
    };
    errSpy = vi.spyOn(console, 'error');
    vi.useFakeTimers();
  });

  afterEach(() => {
    expect(errSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
    realCy.on = false;
    realCy.cy = null;
    clientHolder.client = null;
    vi.useRealTimers();
  });

  it('묶기를 켜면 runGrouped 가 한 번 불리고 요청에 타입별 부모와 grp:<타입> 부모를 가진 자식이 담긴다', async () => {
    render(ui(makeGraph(10), true));
    advance();
    expect(groupedReqs).toHaveLength(1);
    expect(groupedReqs[0].parents.sort()).toEqual(['grp:A', 'grp:B']);
    expect(groupedReqs[0].nodes).toHaveLength(20);
    for (const n of groupedReqs[0].nodes) expect(n.parent).toBe(`grp:${n.id.startsWith('a') ? 'A' : 'B'}`);
    expect(groupedReqs[0].edges).toHaveLength(5);
    expect(isLayingOut()).toBe(true);
    expect(realCy.fcoseRuns).toBe(0);

    // 결과를 적용하면 자식 좌표가 들어가고, 그룹별 접기·마감이 끝난 뒤 표시가 내려간다.
    await act(async () => {
      groupedPending[0].resolve({ positions: { 'a-0': { x: 11, y: 22 } } });
    });
    expect(cy().getElementById('a-0').position()).toEqual({ x: 11, y: 22 });
    expect(isLayingOut()).toBe(true);
    advance(200);
    expect(isLayingOut()).toBe(false);
    expect(collapsedCount()).toBe(2);
    expect(realCy.fcoseRuns).toBe(0);
  });

  it('runGrouped 가 거절되면 동기 fcose 로 대체돼 묶기 화면이 그려지고 표시가 내려간다', async () => {
    render(ui(makeGraph(10), true));
    advance();
    await act(async () => {
      groupedPending[0].reject(new Error('worker failed'));
    });
    expect(realCy.fcoseRuns).toBe(1);
    expect(cy().nodes().length).toBe(22); // 부모 2 + 자식 20 — 접기 전
    advance(200);
    // 동기 대체 경로도 같은 그룹별 마감을 탄다 — 접힌 번들 2개만 남고 숨김이 풀린다.
    expect(cy().nodes().length).toBe(2);
    expect(collapsedCount()).toBe(2);
    expect(pendingCount()).toBe(0);
    expect(isLayingOut()).toBe(false);
  });

  // (WD-1808) 「그래프에서 보기」는 묶기를 바로 끄지만 옛 검색(0건)은 한 렌더 늦게 풀린다 — 그 사이 렌더가 클릭 안에서 전체 요소를 넣으면 화면이 멈춘다.
  it('보이는 노드가 0개일 때 묶기를 꺼도 전체 요소를 그 자리에서 넣지 않고 나눠 넣는다', async () => {
    const g = makeGraph(60);
    const view = render(ui(g, true));
    advance();
    await act(async () => {
      groupedPending[0].resolve({ positions: {} });
    });
    advance(200);
    view.rerender(ui(g, true, []));
    advance(200);

    view.rerender(ui(g, false, []));

    expect(cy().getElementById('a-0').empty()).toBe(true); // 클릭 안에서는 아직 넣지 않았다
    // 화면에는 결과 없음 안내만 있으므로, 넣는 동안에도 「배치 중…」을 켜지 않는다(스크린 리더가 어긋난 상태를 읽지 않게).
    for (let i = 0; i < 30; i += 1) {
      advance(16);
      expect(isLayingOut()).toBe(false);
    }
    expect(cy().nodes(':parent').length).toBe(0);
    expect(cy().nodes().length).toBe(120);
    expect(pendingCount()).toBe(0);
    expect(cy().nodes().filter((n) => n.visible()).length).toBe(0);
    expect(isLayingOut()).toBe(false);
    expect(flatPending).toHaveLength(0); // 보일 노드가 없어 배치를 부르지 않는다

    // 다시 보이게 하면 그때 배치한다
    view.rerender(ui(g, false));
    advance(200);
    expect(flatPending).toHaveLength(1);
  });

  // (WD-1808 리뷰 후속) 「그래프에서 보기」는 묶기 해제가 먼저, 검색·필터 해제가 나중에 닿는다 — 앞의 나눠 넣기가 끊긴 뒤에도 나눠 넣어야 한다.
  it('묶기를 끄고 나눠 넣는 도중에 필터가 바뀌어도 전체 요소를 한 번에 넣지 않고 다시 나눠 넣는다', async () => {
    const g = makeGraph(60);
    const view = render(ui(g, false));
    advance();
    // 평탄 좌표를 모두 캐시에 담아 둔다 — 캐시가 다 있을 때만 배치 없이 그리는 길로 간다.
    await act(async () => {
      flatPending[0].resolve({ positions: Object.fromEntries(g.nodes.map((n, i) => [n.key, { x: i * 10, y: i }])) });
    });
    advance(500);
    view.rerender(ui(g, true));
    advance();
    await act(async () => {
      groupedPending[0].resolve({ positions: {} });
    });
    advance(200);
    view.rerender(ui(g, true, ['A']));
    advance(200);

    view.rerender(ui(g, false, ['A']));
    realCy.adds = [];
    for (let i = 0; i < 30 && realCy.adds.length === 0; i += 1) advance(4);
    const chunk = realCy.adds[0];
    expect(cy().nodes().length).toBeLessThan(120); // 아직 다 넣지 않았다

    realCy.adds = [];
    view.rerender(ui(g, false));

    expect(realCy.adds).toEqual([]); // 바뀐 필터를 받은 그 자리에서는 넣지 않는다
    advance(500);
    expect(Math.max(...realCy.adds)).toBe(chunk);
    expect(cy().nodes().filter((n) => n.visible()).length).toBe(120);
    expect(cy().getElementById('b-0').position()).toEqual({ x: 600, y: 60 });
    expect(pendingCount()).toBe(0);
    expect(isLayingOut()).toBe(false);
    expect(flatPending).toHaveLength(1); // 좌표가 다 있어 배치를 다시 부르지 않는다
  });

  it('보이는 노드가 0개인 채 그래프가 새것으로 바뀌어도 전체 요소를 한 번에 넣지 않는다', () => {
    const view = render(ui(makeGraph(60), false, []));
    advance(500);
    realCy.adds = [];

    view.rerender(ui(makeGraph(60), false, []));

    expect(realCy.adds).toEqual([]);
    advance(500);
    expect(realCy.adds.length).toBeGreaterThan(1);
    expect(cy().nodes().length).toBe(120);
    expect(cy().nodes().filter((n) => n.visible()).length).toBe(0);
  });

  it('노드가 하나도 없는 그래프에서 묶기를 켰다 꺼도 오류 없이 빈 화면이다', () => {
    const g: GraphData = { nodes: [], edges: [] };
    const view = render(ui(g, true));
    advance(200);
    view.rerender(ui(g, false));
    advance(500);
    expect(cy().elements().length).toBe(0);
    expect(isLayingOut()).toBe(false);
  });

  it('결과 전에 묶기를 끄면 늦게 resolve 한 결과는 버려지고 워커는 끊긴다', async () => {
    const g = makeGraph(10);
    const view = render(ui(g, true));
    advance();
    view.rerender(ui(g, false));
    expect(abort).toHaveBeenCalledTimes(1);
    advance();
    // 해제 뒤 평탄 경로가 실제로 워커를 불렀는지 본다(옵셔널 호출이면 평탄 경로가 안 돌아도 통과한다).
    expect(flatPending).toHaveLength(1);
    await act(async () => {
      flatPending[0].resolve({ positions: {} });
      groupedPending[0].resolve({ positions: { 'a-0': { x: 999, y: 999 } } });
    });
    expect(cy().nodes(':parent').length).toBe(0); // 평탄 화면
    expect(cy().getElementById('a-0').position()).not.toEqual({ x: 999, y: 999 });
    expect(realCy.fcoseRuns).toBe(0);
    expect(isLayingOut()).toBe(false);
  });

  it('묶기 → 해제는 평탄 청크 경로로 그려져 노드 수가 전체이고 배치 대기 요소가 남지 않는다', async () => {
    const g = makeGraph(60); // 노드 120 > 청크 50
    const view = render(ui(g, false));
    advance(500);
    await act(async () => {
      flatPending[0].resolve({ positions: {} });
    });
    advance(1000); // 드러내기 청크가 끝나야 평탄 좌표 캐시가 채워진다
    view.rerender(ui(g, true));
    advance();
    await act(async () => {
      groupedPending[0].resolve({ positions: {} });
    });
    advance(200);
    expect(isLayingOut()).toBe(false);
    const addsBefore = realCy.adds.length;

    view.rerender(ui(g, false));
    advance(1000);
    // 해제 뒤 요소가 한 번에 한꺼번에 들어가지 않고 여러 청크로 들어간다.
    expect(realCy.adds.length - addsBefore).toBeGreaterThan(2);
    // 보일 노드가 모두 평탄 캐시에 있어 워커 배치를 다시 부르지 않는다(드러내기만).
    expect(flatPending).toHaveLength(1);
    advance(1000);
    expect(cy().nodes().length).toBe(120);
    expect(cy().nodes(':parent').length).toBe(0);
    expect(cy().elements('.layout-pending').length).toBe(0);
    expect(isLayingOut()).toBe(false);
  });

  it('결과 적용 뒤 그룹을 프레임마다 하나씩 접고, 다 접을 때까지 요소가 숨어 있다가 마지막에 접힌 번들만 드러난다', async () => {
    const g = makeGraph(10);
    render(ui(g, true));
    advance();
    // 요소는 「배치 대기」로 숨긴 채 들어간다(펼친 자식의 첫 그리기를 하지 않는다).
    expect(pendingCount()).toBe(cy().elements().length);
    await act(async () => {
      groupedPending[0].resolve({ positions: {} });
    });
    // 결과 적용과 같은 태스크에서는 접지 않는다(다른 프레임으로 나눈다).
    expect(realCy.collapses).toBe(0);
    // 1ms 씩 흘리며 접기 수가 바뀌는 순간마다 보이는 요소 수를 기록한다 — 접는 도중에는 하나도 보이지 않아야 한다.
    const seen: { collapses: number; visible: number; layingOut: boolean }[] = [];
    for (let t = 0; t < 300 && isLayingOut(); t += 1) {
      const before = realCy.collapses;
      advance(1);
      if (realCy.collapses !== before) {
        seen.push({ collapses: realCy.collapses, visible: cy().elements().not('.layout-pending').length, layingOut: isLayingOut() });
      }
    }
    // 그룹(타입) 둘을 서로 다른 프레임에서 하나씩 접었다.
    expect(seen).toEqual([
      { collapses: 1, visible: 0, layingOut: true },
      { collapses: 2, visible: 0, layingOut: true },
    ]);
    // 마감 — 접힌 번들 수가 타입 수이고, 숨김이 풀리고, 표시가 내려간다. 자식 좌표는 묶기 캐시 경로로 남는다(접힌 자식 보관).
    expect(isLayingOut()).toBe(false);
    expect(collapsedCount()).toBe(2);
    expect(cy().nodes().length).toBe(2);
    expect(pendingCount()).toBe(0);
    expect(realCy.log.filter((l) => l.op === 'fit')).toHaveLength(1);
  });

  it('접는 도중 묶기를 끄면 남은 접기가 멈추고 평탄 화면(노드 전체·배치 대기 0)이 된다', async () => {
    const g = makeGraph(10);
    const view = render(ui(g, true));
    advance();
    await act(async () => {
      groupedPending[0].resolve({ positions: {} });
    });
    // 첫 그룹을 접을 때까지만 흘린다.
    for (let t = 0; t < 300 && realCy.collapses === 0; t += 1) advance(1);
    expect(realCy.collapses).toBe(1);
    view.rerender(ui(g, false));
    // 응답을 이미 받았으므로 워커를 끊지 않는다.
    expect(abort).not.toHaveBeenCalled();
    advance(500);
    expect(realCy.collapses).toBe(1); // 남은 접기는 돌지 않았다
    expect(flatPending).toHaveLength(1);
    await act(async () => {
      flatPending[0].resolve({ positions: {} });
    });
    advance(500);
    expect(realCy.collapses).toBe(1);
    expect(cy().nodes().length).toBe(20);
    expect(cy().nodes(':parent').length).toBe(0);
    expect(collapsedCount()).toBe(0);
    expect(pendingCount()).toBe(0);
    expect(isLayingOut()).toBe(false);
  });

  it('결과 전에 필터가 바뀌면 워커를 한 번 끊고 늦은 결과의 좌표·접기는 버려진다', async () => {
    const g = makeGraph(10);
    const view = render(ui(g, true));
    advance();
    view.rerender(ui(g, true, ['A']));
    expect(abort).toHaveBeenCalledTimes(1);
    advance();
    expect(groupedPending).toHaveLength(2);
    await act(async () => {
      groupedPending[0].resolve({ positions: { 'a-0': { x: 999, y: 999 } } });
    });
    advance(200);
    // 낡은 결과로는 좌표를 넣지도, 접지도 않는다 — 새 요청이 아직 진행 중이다.
    expect(cy().getElementById('a-0').position()).not.toEqual({ x: 999, y: 999 });
    expect(realCy.collapses).toBe(0);
    expect(isLayingOut()).toBe(true);
    await act(async () => {
      groupedPending[1].resolve({ positions: { 'a-0': { x: 5, y: 6 } } });
    });
    advance(200);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(collapsedCount()).toBe(1); // 타입 A 하나
    expect(isLayingOut()).toBe(false);
  });

  it('결과 전에 언마운트하면 워커를 한 번 끊고 늦은 결과는 파기된 cy 를 건드리지 않는다', async () => {
    const view = render(ui(makeGraph(10), true));
    advance();
    const old = cy();
    const before = old.getElementById('a-0').position();
    view.unmount();
    expect(abort).toHaveBeenCalledTimes(1);
    await act(async () => {
      groupedPending[0].resolve({ positions: { 'a-0': { x: 999, y: 999 } } });
    });
    advance(500);
    expect(old.destroyed()).toBe(true);
    expect(before).not.toEqual({ x: 999, y: 999 });
    expect(realCy.collapses).toBe(0);
    // console.error 가 없음은 afterEach 가 단언한다.
  });

  it('접는 도중 언마운트하면 남은 접기가 멈추고 오류가 없다', async () => {
    const view = render(ui(makeGraph(10), true));
    advance();
    await act(async () => {
      groupedPending[0].resolve({ positions: {} });
    });
    for (let t = 0; t < 300 && realCy.collapses === 0; t += 1) advance(1);
    view.unmount();
    advance(500);
    expect(realCy.collapses).toBe(1);
    expect(abort).not.toHaveBeenCalled();
  });

  it('묶기 요소는 숨긴 채 청크로 나눠 넣고, 결과가 먼저 와도 다 넣은 뒤에 적용한다', async () => {
    const g = makeGraph(60); // 부모 2 + 노드 120 + 엣지 5 = 127 → 청크 50 으로 3번
    render(ui(g, true));
    // 예약(프레임 양보) 뒤 첫 청크까지만 흘린다 — 요청은 첫 청크와 같은 태스크에서 나간다.
    for (let t = 0; t < 300 && realCy.adds.length === 0; t += 1) advance(1);
    expect(realCy.adds).toEqual([50]);
    expect(groupedReqs).toHaveLength(1);
    expect(groupedReqs[0].nodes).toHaveLength(120);
    // 결과가 청크 추가보다 먼저 와도 아직 넣지 않은 노드가 있으므로 적용하지 않는다.
    await act(async () => {
      groupedPending[0].resolve({ positions: { 'b-59': { x: 7, y: 8 } } });
    });
    expect(cy().getElementById('b-59').empty()).toBe(true);
    expect(pendingCount()).toBe(cy().elements().length); // 넣은 요소는 모두 숨어 있다
    advance(300);
    expect(realCy.adds).toEqual([50, 50, 27]);
    // 추가가 끝나면 이미 온 워커 결과와 프라미스로 만난다(같은 태스크의 마이크로태스크) — 그것을 흘린 뒤 접기 프레임을 진행한다.
    await act(async () => {});
    advance(300);
    // 다 넣은 뒤 적용·접기·마감 — 자식 좌표는 묶기 캐시로 남고(접힌 번들 2개), 숨김이 풀린다.
    expect(collapsedCount()).toBe(2);
    expect(pendingCount()).toBe(0);
    expect(isLayingOut()).toBe(false);
  });

  it('동기 fcose 대체는 숨김을 풀고 배치한 뒤 같은 태스크에서 다시 숨겨, 접기 전 펼친 자식이 보이지 않는다', async () => {
    realCy.fcoseVisible = -1;
    render(ui(makeGraph(10), true));
    advance();
    await act(async () => {
      groupedPending[0].reject(new Error('worker failed'));
    });
    // fcose 는 부모 2 + 자식 20 + 엣지 5 가 모두 보이는 상태에서 돌았다(배치 입력이 기존과 같다).
    expect(realCy.fcoseRuns).toBe(1);
    expect(realCy.fcoseVisible).toBe(27);
    // fcose 가 끝난 태스크에서 곧바로 다시 숨는다 — 아직 접지 않았고, 보이는 요소가 없다.
    expect(realCy.collapses).toBe(0);
    expect(cy().elements().not('.layout-pending').length).toBe(0);
    expect(isLayingOut()).toBe(true);
    // 접는 프레임마다도 보이는 요소가 없다가, 마감에서 접힌 번들만 드러난다.
    for (let t = 0; t < 300 && isLayingOut(); t += 1) {
      advance(1);
      if (isLayingOut()) expect(cy().elements().not('.layout-pending').length).toBe(0);
    }
    expect(realCy.collapses).toBe(2);
    expect(collapsedCount()).toBe(2);
    expect(pendingCount()).toBe(0);
  });

  it('워커·동기 대체가 모두 실패하면 흩뿌림 좌표를 묶기 캐시에 담지 않아, 다음 판정이 다시 배치한다', async () => {
    const g = makeGraph(10);
    const view = render(ui(g, true));
    advance();
    realCy.fcoseThrow = true;
    try {
      await act(async () => {
        groupedPending[0].reject(new Error('worker failed'));
      });
    } finally {
      realCy.fcoseThrow = false;
    }
    // 실패 — 표시가 내려가고 숨김이 풀려 오류와 함께 화면이 보인다(오류 로그는 기대한 것이라 지운다).
    expect(isLayingOut()).toBe(false);
    expect(pendingCount()).toBe(0);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockClear();
    // 묶기 중 필터를 바꾸면, 실패로 남은 흩뿌림 좌표가 캐시에 없으므로 즉시 복원(배치 없이 접기)이 아니라 다시 배치 요청을 낸다.
    view.rerender(ui(g, true, ['A']));
    advance();
    expect(groupedReqs).toHaveLength(2);
    expect(groupedReqs[1].nodes).toHaveLength(10);
    await act(async () => {
      groupedPending[1].resolve({ positions: {} });
    });
    advance(200);
    expect(collapsedCount()).toBe(1);
    expect(isLayingOut()).toBe(false);
  });

  it('워커가 없어도 묶기 해제 때 보일 노드가 모두 평탄 캐시에 있으면 동기 euler 없이 청크로 드러내기만 한다', async () => {
    clientHolder.client = null;
    const g = makeGraph(60); // 노드 120 — 청크 여러 개
    const view = render(ui(g, false));
    advance(500);
    // 첫 평탄 그리기는 워커가 없어 동기 euler 로 배치한다(평탄 캐시가 채워진다).
    expect(realCy.eulerRuns).toBe(1);
    // (WD-1766) 동기 대체 배치 뒤의 화면 맞춤 여백도 「전체 보기」와 같은 48 이다.
    expect(realCy.log.filter((l) => l.op === 'fit').at(-1)?.padding).toBe(48);
    view.rerender(ui(g, true));
    advance(500);
    expect(realCy.fcoseRuns).toBe(1); // 묶기는 동기 fcose 대체
    expect(isLayingOut()).toBe(false);
    expect(collapsedCount()).toBe(2);
    const addsBefore = realCy.adds.length;
    realCy.log = [];

    view.rerender(ui(g, false));
    advance(2000);
    // 배치(euler)는 다시 돌지 않고, 요소는 청크로 들어가 모두 드러난다. 드러낸 뒤 화면 맞춤은 한 번(설계 결정).
    expect(realCy.eulerRuns).toBe(1);
    expect(realCy.adds.length - addsBefore).toBeGreaterThan(2);
    expect(cy().nodes().length).toBe(120);
    expect(cy().nodes(':parent').length).toBe(0);
    expect(pendingCount()).toBe(0);
    expect(isLayingOut()).toBe(false);
    const fits = realCy.log.filter((l) => l.op === 'fit');
    expect(fits.at(-1)).toEqual({ op: 'fit', size: cy().elements().length, padding: 48 });
  });

  it('워커가 있어도 묶기 해제 때 보일 노드가 모두 평탄 캐시에 있으면 워커 배치(run)를 부르지 않는다', async () => {
    const g = makeGraph(10); // 한 청크 이하의 작은 그래프도 같은 판정
    const view = render(ui(g, false));
    advance(500);
    expect(flatPending).toHaveLength(1);
    await act(async () => {
      flatPending[0].resolve({ positions: {} });
    });
    advance(500);
    view.rerender(ui(g, true));
    advance();
    await act(async () => {
      groupedPending[0].resolve({ positions: {} });
    });
    advance(300);
    expect(isLayingOut()).toBe(false);

    view.rerender(ui(g, false));
    advance(1000);
    expect(flatPending).toHaveLength(1); // 해제 뒤 run 호출 없음
    expect(realCy.eulerRuns).toBe(0);
    expect(cy().nodes().length).toBe(20);
    expect(pendingCount()).toBe(0);
    expect(isLayingOut()).toBe(false);
  });
});
