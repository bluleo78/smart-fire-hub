import { describe, expect, it } from 'vitest';

import { type Box, type NameNode, overlaps, placeNames } from './graph-name-layout';

/** 보이는 영역 — 따로 적지 않으면 모든 이름이 넉넉히 들어오는 크기 */
const VIEW: Box = { x1: 0, y1: 0, x2: 800, y2: 600 };

/** 폭 100·높이 18, 반지름 10인 아래쪽 이름 노드 */
function node(id: string, over: Partial<NameNode> = {}): NameNode {
  return {
    id,
    x: 400,
    y: 300,
    half: 10,
    width: 100,
    height: 18,
    side: 'below',
    rank: 'other',
    degree: 0,
    ...over,
  };
}

function place(input: Partial<Parameters<typeof placeNames>[0]>) {
  return placeNames({
    hovered: null,
    nodes: [],
    edges: [],
    edgeAvoid: [],
    view: VIEW,
    ...input,
  });
}

const ids = (input: Partial<Parameters<typeof placeNames>[0]>) => place(input).map((p) => p.id);

/** (400, 300) 노드의 네 자리 상자 */
const BELOW: Box = { x1: 350, y1: 314, x2: 450, y2: 332 };
const ABOVE: Box = { x1: 350, y1: 268, x2: 450, y2: 286 };
const RIGHT: Box = { x1: 414, y1: 291, x2: 514, y2: 309 };
const LEFT: Box = { x1: 286, y1: 291, x2: 386, y2: 309 };

/** 상자 한가운데의 작은 노드 원 — 그 자리만 막는다 */
const blocker = (b: Box): Box => {
  const cx = (b.x1 + b.x2) / 2;
  const cy = (b.y1 + b.y2) / 2;
  return { x1: cx - 2, y1: cy - 2, x2: cx + 2, y2: cy + 2 };
};

describe('overlaps', () => {
  it('변만 닿는 것은 겹침이 아니다', () => {
    const a = { x1: 0, y1: 0, x2: 10, y2: 10 };
    expect(overlaps(a, { x1: 10, y1: 0, x2: 20, y2: 10 })).toBe(false);
    expect(overlaps(a, { x1: 0, y1: 10, x2: 10, y2: 20 })).toBe(false);
    expect(overlaps(a, { x1: 9, y1: 9, x2: 20, y2: 20 })).toBe(true);
  });
});

describe('placeNames', () => {
  it('겹치면 관계가 많은 노드의 이름만 남는다', () => {
    expect(ids({ nodes: [node('a', { degree: 1 }), node('b', { degree: 5 })] })).toEqual(['b']);
  });

  it('순서는 고른 노드 → 이어진 노드 → 묶음 → 관계 수', () => {
    const other = node('other', { rank: 'other', degree: 9 });
    const group = node('group', { rank: 'group', degree: 2 });
    const linked = node('linked', { rank: 'linked', degree: 1 });
    const selected = node('selected', { rank: 'selected', degree: 0 });

    expect(ids({ nodes: [other, group, linked, selected] })).toEqual(['selected']);
    expect(ids({ nodes: [other, group, linked] })).toEqual(['linked']);
    expect(ids({ nodes: [other, group] })).toEqual(['group']);
  });

  it('관계 수가 같으면 먼저 온 노드가 남는다', () => {
    expect(ids({ nodes: [node('first'), node('second')] })).toEqual(['first']);
  });

  it('변만 닿은 이름은 둘 다 보인다', () => {
    expect(ids({ nodes: [node('a'), node('b', { x: 500 })] })).toEqual(['a', 'b']);
    expect(ids({ nodes: [node('a'), node('b', { y: 318 })] })).toEqual(['a', 'b']);
  });

  it('위쪽 이름은 노드 위에, 관계 이름은 좌표를 가운데에 둔다', () => {
    const placed = place({
      nodes: [node('g', { side: 'above' })],
      edges: [{ id: 'e', x: 100, y: 100, width: 40, height: 18 }],
    });

    expect(placed).toEqual([
      { id: 'g', kind: 'node', hovered: false, box: ABOVE },
      {
        id: 'e',
        kind: 'edge',
        hovered: false,
        box: { x1: 80, y1: 91, x2: 120, y2: 109 },
      },
    ]);
  });

  it('가리킨 이름은 언제나 놓이고 겹치는 고른 노드 이름이 빠진다', () => {
    const placed = place({
      hovered: { ...node('hover'), avoid: [] },
      nodes: [node('selected', { rank: 'selected' })],
    });

    expect(placed).toEqual([{ id: 'hover', kind: 'node', hovered: true, box: BELOW }]);
  });

  const hoveredBox = (over: Partial<NameNode>, avoid: Box[], view: Box = VIEW) =>
    place({ hovered: { ...node('hover', over), avoid }, view })[0].box;

  it('아래에 이어진 노드가 있으면 위로 옮긴다', () => {
    expect(hoveredBox({}, [blocker(BELOW)])).toEqual(ABOVE);
  });

  it('위·아래가 막히면 오른쪽, 오른쪽도 막히면 왼쪽', () => {
    expect(hoveredBox({}, [blocker(BELOW), blocker(ABOVE)])).toEqual(RIGHT);
    expect(hoveredBox({}, [blocker(BELOW), blocker(ABOVE), blocker(RIGHT)])).toEqual(LEFT);
  });

  it('네 자리가 모두 막히면 아래', () => {
    const avoid = [BELOW, ABOVE, RIGHT, LEFT].map(blocker);
    expect(hoveredBox({}, avoid)).toEqual(BELOW);
  });

  it('기본 자리가 위인 노드는 위를 먼저 보고 다음이 아래다', () => {
    expect(hoveredBox({ side: 'above' }, [])).toEqual(ABOVE);
    expect(hoveredBox({ side: 'above' }, [blocker(ABOVE)])).toEqual(BELOW);
  });

  it('맨 아래 노드를 가리키면 위에 놓아 보이는 영역 안에 있다', () => {
    const box = hoveredBox({ y: 590 }, []);

    expect(box.y2).toBe(576);
    expect(box.y2).toBeLessThanOrEqual(VIEW.y2);
  });

  it('왼쪽 끝 노드의 이름표는 영역 안으로 당긴다', () => {
    expect(hoveredBox({ x: 5 }, [])).toEqual({
      x1: 0,
      y1: 314,
      x2: 100,
      y2: 332,
    });
    expect(hoveredBox({ x: 795 }, [])).toEqual({
      x1: 700,
      y1: 314,
      x2: 800,
      y2: 332,
    });
  });

  it('영역 안 자리가 없으면 아래를 영역 안으로 당긴다', () => {
    const view = { x1: 0, y1: 0, x2: 120, y2: 30 };
    expect(hoveredBox({ x: 60, y: 15 }, [], view)).toEqual({
      x1: 10,
      y1: 12,
      x2: 110,
      y2: 30,
    });
  });

  it('관계 이름은 노드 이름·edgeAvoid·먼저 놓인 관계 이름을 피한다', () => {
    const edge = (id: string, x: number, y: number) => ({
      id,
      x,
      y,
      width: 40,
      height: 18,
    });

    expect(
      ids({
        nodes: [node('n')],
        edges: [edge('onName', 400, 323), edge('onCircle', 100, 100), edge('free', 200, 100), edge('onFree', 210, 100)],
        edgeAvoid: [{ x1: 90, y1: 90, x2: 110, y2: 110 }],
      }),
    ).toEqual(['n', 'free']);
  });

  it('폭 0 인 이름은 넣지 않는다', () => {
    expect(
      place({
        hovered: { ...node('hover', { width: 0 }), avoid: [] },
        nodes: [node('empty', { width: 0 })],
        edges: [{ id: 'e', x: 100, y: 100, width: 0, height: 18 }],
      }),
    ).toEqual([]);
  });

  it('노드 3000개에서도 놓인 이름끼리 겹치지 않는다', () => {
    // 선형 합동 의사난수 — 실행마다 같은 좌표
    let seed = 1;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const nodes = Array.from({ length: 3000 }, (_, i) =>
      node(`n${i}`, {
        x: random() * 4000 - 2000,
        y: random() * 3000 - 1500,
        width: 20 + random() * 200,
        degree: Math.floor(random() * 10),
      }),
    );

    const placed = place({ nodes });
    const collisions = placed.flatMap((a, i) => placed.slice(i + 1).filter((b) => overlaps(a.box, b.box)));

    expect(placed.length).toBeGreaterThan(100);
    expect(collisions).toEqual([]);
  });
});
