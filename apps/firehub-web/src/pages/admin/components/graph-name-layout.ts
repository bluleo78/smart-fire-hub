/**
 * 그래프 탐색 이름 층의 「어떤 이름을 어디에 둘지」 계산(WD-1826).
 * 화면을 축소하면 이름을 고정 px 로 그리므로 서로 겹친다 — 우선순위대로 놓고 겹치는 것은 숨긴다.
 * 그리기·이벤트와 떼어 둔 순수 함수다.
 */

/** 사각형 — 좌표계는 쓰는 쪽이 정한다(이름 층은 화면 px, 관계 이름 자리는 모델 좌표). (x1, y1) 이 왼쪽 위, (x2, y2) 가 오른쪽 아래 */
export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 좌표·크기는 모두 화면 px. half = 노드 높이의 절반, width/height = 여백을 포함한 이름 상자 크기 */
export interface NameNode {
  id: string;
  x: number;
  y: number;
  half: number;
  width: number;
  height: number;
  side: 'below' | 'above';
  rank: 'selected' | 'linked' | 'group' | 'other';
  degree: number;
}

/** 관계 이름 — (x, y) 가 상자의 가운데(관계선의 중간점) */
export interface NameEdge {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 화면에 놓기로 정한 이름과 그 자리. 여기 없는 이름은 숨긴다 */
export interface PlacedName {
  id: string;
  kind: 'node' | 'edge';
  hovered: boolean;
  box: Box;
}

/** 노드와 이름 사이 간격 */
export const NAME_GAP = 4;
/** 이름 한 줄의 높이 */
export const LINE_HEIGHT = 14;
/** 이름 상자의 안쪽 여백 */
export const PADDING = 2;
/** 노드 가장자리에서 한 줄 이름의 먼 쪽 변까지 — 이름이 노드 밖으로 차지하는 높이 */
export const NAME_REACH = NAME_GAP + LINE_HEIGHT + 2 * PADDING;

/** 이름을 이름 층이 그리는 배율인가. 확대·축소를 거듭해 1 에 아주 조금 못 미친 배율은 1 로 본다 */
export const isNameLayerZoom = (zoom: number): boolean => zoom < 1 - 1e-6;

/** 겹침 검사 격자의 칸 크기 */
const CELL = 128;

/** 작을수록 먼저 놓는다 */
const RANK_ORDER: Record<NameNode['rank'], number> = {
  selected: 0,
  linked: 1,
  group: 2,
  other: 3,
};

/** 변만 닿는 것은 겹침이 아니다 */
export function overlaps(a: Box, b: Box): boolean {
  return a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
}

/** 놓인 상자를 칸별로 담아, 가까운 상자끼리만 비교한다(노드 수천 개에서 모든 쌍 비교를 피한다) */
export function createGrid() {
  const cells = new Map<string, Box[]>();
  const keys = (box: Box) => {
    const result: string[] = [];
    for (let cx = Math.floor(box.x1 / CELL); cx <= Math.floor(box.x2 / CELL); cx++) {
      for (let cy = Math.floor(box.y1 / CELL); cy <= Math.floor(box.y2 / CELL); cy++) {
        result.push(`${cx},${cy}`);
      }
    }
    return result;
  };

  return {
    add(box: Box) {
      for (const key of keys(box)) {
        const cell = cells.get(key);
        if (cell) cell.push(box);
        else cells.set(key, [box]);
      }
    },
    hits: (box: Box) => keys(box).some((key) => cells.get(key)?.some((other) => overlaps(box, other))),
  };
}

type Side = 'below' | 'above' | 'right' | 'left';

/** 노드의 한쪽에 붙인 이름 상자 */
function boxAt(node: NameNode, side: Side): Box {
  const { x, y, width, height } = node;
  const off = node.half + NAME_GAP;
  switch (side) {
    case 'below':
      return {
        x1: x - width / 2,
        y1: y + off,
        x2: x + width / 2,
        y2: y + off + height,
      };
    case 'above':
      return {
        x1: x - width / 2,
        y1: y - off - height,
        x2: x + width / 2,
        y2: y - off,
      };
    case 'right':
      return {
        x1: x + off,
        y1: y - height / 2,
        x2: x + off + width,
        y2: y + height / 2,
      };
    case 'left':
      return {
        x1: x - off - width,
        y1: y - height / 2,
        x2: x - off,
        y2: y + height / 2,
      };
  }
}

/** 구간 [start, start+size] 를 [min, max] 안으로 당긴 시작점. 구간이 더 크면 min 에 맞춘다 */
function clampStart(start: number, size: number, min: number, max: number): number {
  return Math.max(min, Math.min(start, max - size));
}

/** 상자를 가로로 밀어 보이는 영역에 넣는다 */
function clampX(box: Box, view: Box): Box {
  const width = box.x2 - box.x1;
  const x1 = clampStart(box.x1, width, view.x1, view.x2);
  return { ...box, x1, x2: x1 + width };
}

/** 상자를 세로로 밀어 보이는 영역에 넣는다 */
function clampY(box: Box, view: Box): Box {
  const height = box.y2 - box.y1;
  const y1 = clampStart(box.y1, height, view.y1, view.y2);
  return { ...box, y1, y2: y1 + height };
}

/** 상자 전체가 보이는 영역 안인가 — 일부라도 잘리면 그 자리는 쓰지 않는다 */
function inside(box: Box, view: Box): boolean {
  return box.x1 >= view.x1 && box.y1 >= view.y1 && box.x2 <= view.x2 && box.y2 <= view.y2;
}

/**
 * 가리킨 이름의 자리 — 기본 자리 → 반대쪽 → 오른쪽 → 왼쪽 중, 이어진 노드 원을 가리지 않고
 * 보이는 영역 안인 첫 자리. 그런 자리가 없으면 영역 안인 첫 자리, 그것도 없으면 아래를 당겨 넣는다.
 */
function hoveredBox(node: NameNode & { avoid: Box[] }, view: Box): Box {
  const sides: Side[] =
    node.side === 'above' ? ['above', 'below', 'right', 'left'] : ['below', 'above', 'right', 'left'];
  const candidates = sides
    .map((side) => {
      const box = boxAt(node, side);
      // 위·아래는 가로로 밀어도 노드에 붙어 있으므로 영역 안으로 당긴다
      return side === 'below' || side === 'above' ? clampX(box, view) : box;
    })
    .filter((box) => inside(box, view));

  return (
    candidates.find((box) => !node.avoid.some((other) => overlaps(box, other))) ??
    candidates[0] ??
    clampY(clampX(boxAt(node, 'below'), view), view)
  );
}

/**
 * 놓을 이름과 그 상자를 정한다. 순서는 가리킨 노드 → 고른 노드 → 이어진 노드 → 묶음 →
 * 관계 수가 많은 노드 → 원래 순서이고, 관계 이름은 노드 이름 다음이다.
 */
export function placeNames(input: {
  hovered: (NameNode & { avoid: Box[] }) | null;
  nodes: NameNode[]; // 가리킨 노드는 넣지 않는다
  edges: NameEdge[];
  edgeAvoid: Box[]; // 관계 이름이 피할 노드 원
  view: Box; // 보이는 영역
}): PlacedName[] {
  const { hovered, nodes, edges, edgeAvoid, view } = input;
  const placed: PlacedName[] = [];
  const names = createGrid();
  const put = (name: PlacedName) => {
    names.add(name.box);
    placed.push(name);
  };

  // 가리킨 이름은 무엇과 겹치든 놓고, 뒤의 이름이 피한다. 폭 0 = 이름이 없어 상자도 그리지 않는다
  if (hovered && hovered.width > 0) {
    put({
      id: hovered.id,
      kind: 'node',
      hovered: true,
      box: hoveredBox(hovered, view),
    });
  }

  // sort 는 안정 정렬이라 같은 순위·관계 수는 원래 순서가 남는다
  const ordered = [...nodes].sort((a, b) => RANK_ORDER[a.rank] - RANK_ORDER[b.rank] || b.degree - a.degree);
  for (const node of ordered) {
    if (node.width <= 0) continue;
    const box = boxAt(node, node.side);
    if (!names.hits(box)) put({ id: node.id, kind: 'node', hovered: false, box });
  }

  const circles = createGrid();
  edgeAvoid.forEach(circles.add);
  for (const { id, x, y, width, height } of edges) {
    if (width <= 0) continue;
    const box = {
      x1: x - width / 2,
      y1: y - height / 2,
      x2: x + width / 2,
      y2: y + height / 2,
    };
    if (!names.hits(box) && !circles.hits(box)) put({ id, kind: 'edge', hovered: false, box });
  }

  return placed;
}
