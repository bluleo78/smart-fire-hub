/**
 * 그래프 탐색의 이름 층(WD-1826) — 배율 1 미만에서 노드·관계 이름을 cytoscape 대신 별도 canvas 에 화면 고정 px 로 그린다.
 *
 * 왜 따로 그리나: cytoscape 이름은 배율에 따라 작아져 축소하면 읽을 수 없고, 배율마다 font-size 를 바꾸면 모든 노드의
 * 스타일·글자 텍스처를 다시 만들어 느리다.
 * 왜 둘로 나누나: 겹침 계산(고르기)은 노드 수만큼 비싸므로 움직임이 멈춘 뒤에만 하고, cytoscape 가 그릴 때마다(render)
 * 는 이미 고른 이름을 옮겨 그리기만 한다 — 노드가 수백 개여도 화면 옮기기·확대가 느려지지 않게 하려는 것이다.
 */
import type cytoscape from 'cytoscape';

import { type Box, isNameLayerZoom, LINE_HEIGHT, type NameNode, PADDING, placeNames } from './graph-name-layout';
import { sheetCoveredHeight } from './graphViewport';
import { SPOTLIGHT } from './instance-graph-stylesheet';

export const NAMES_SCRATCH = '_graphNames';

/** 시험·디버그용 상태(cy.scratch) — active: 이름 층이 그리는 중(배율 < 1), computes: 고르기를 돌린 횟수 */
export interface NameOverlayState {
  active: boolean;
  computes: number;
  /** box 는 마지막으로 그린 화면 자리(화면 밖이라 건너뛴 이름도 자리는 갱신한다) */
  names: {
    id: string;
    kind: 'node' | 'edge';
    hovered: boolean;
    text: string;
    lines: string[];
    fontPx: number;
    box: Box;
  }[];
}

export interface NameOverlayColors {
  label: string;
  muted: string;
  bg: string;
}

export interface NameOverlay {
  setColors(colors: NameOverlayColors): void;
  destroy(): void;
}

/** 마지막 변화 뒤 이만큼 조용하면 이름을 다시 고른다 */
const SETTLE_MS = 100;
/** 이 배율부터는 가리키지 않아도 관계 이름을 (겹치지 않는 만큼) 모두 그린다 */
const EDGE_NAMES_ZOOM = 0.9;

/** 상자의 최대 폭(여백 포함) */
const MAX_WIDTH = 100;
const HOVERED_MAX_WIDTH = 240;
/** 가리킨 이름의 최대 폭을 정할 때 보이는 폭에서 빼는 양쪽 여백의 합 */
const VIEW_MARGIN = 16;
const BACKGROUND_OPACITY = 0.85;
/** 재 둔 이름이 이보다 많아지면 비운다 — 그래프를 여러 번 바꿔도 메모리가 계속 늘지 않게 */
const CACHE_LIMIT = 10_000;

/** 다시 고르기를 미뤄 거는 이벤트 — 클래스는 필터 숨김·배치 대기, data 는 묶인 관계의 이름·건수가 바뀔 때다 */
const CHANGE_EVENTS = 'zoom resize add remove position class data';

type GraphElement = cytoscape.NodeSingular | cytoscape.EdgeSingular;

interface Font {
  px: number;
  weight: number;
}
const NODE_FONT: Font = { px: 11, weight: 500 };
const TITLE_FONT: Font = { px: 12, weight: 700 };
const HOVERED_FONT: Font = { px: 11, weight: 700 };
const EDGE_FONT: Font = { px: 10, weight: 400 };

/** cytoscape 기본 글꼴과 같게 해, 배율 1 을 넘나들 때 글자 모양이 바뀌지 않게 한다 */
const cssFont = ({ px, weight }: Font) => `${weight} ${px}px Helvetica Neue, Helvetica, sans-serif`;

/** 글꼴과 줄이 정해진 이름. width·height 는 안쪽 여백을 포함하고, 그릴 글자가 없으면 0 이다 */
interface Label {
  text: string;
  lines: string[];
  font: Font;
  width: number;
  height: number;
}

/**
 * 고른 이름 하나 — 그릴 때마다 요소의 지금 자리에서 상자를 다시 놓는 데 필요한 값.
 * 기준점은 이름이 붙은 쪽의 노드 가장자리다. 노드 가운데를 기준으로 삼으면 확대하는 동안 커진 노드가 이름을 덮는다.
 * 가장자리까지의 거리는 담아 두지 않고 그릴 때 잰다 — 펼친 상자는 안의 노드를 끄는 동안 크기가 바뀐다.
 */
interface Placed {
  ele: GraphElement;
  font: Font;
  /** 이름이 붙은 쪽(-1 왼쪽·위, 1 오른쪽·아래, 0 가운데). 기준점: 요소 가운데 + side × 지금 노드 높이의 절반 */
  side: { x: -1 | 0 | 1; y: -1 | 0 | 1 };
  /** 기준점에서 상자 왼쪽 위까지(화면 px) */
  offset: { x: number; y: number };
  name: NameOverlayState['names'][number];
}

/** 요소의 이름 — 줄바꿈·겹친 공백은 한 칸으로 줄인다 */
function labelText(ele: GraphElement): string {
  return String(ele.data('label') ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** maxWidth 를 넘으면 들어가는 만큼만 남기고 '…' 를 붙인다(이분 탐색) */
function ellipsize(text: string, maxWidth: number, measure: (s: string) => number): string {
  if (measure(text) <= maxWidth) return text;
  const chars = Array.from(text);
  let fits = 0;
  let over = chars.length;
  while (over - fits > 1) {
    const mid = (fits + over) >> 1;
    if (measure(chars.slice(0, mid).join('') + '…') <= maxWidth) fits = mid;
    else over = mid;
  }
  return chars.slice(0, fits).join('').trimEnd() + '…';
}

/** 낱말 단위로 줄을 바꾸고, 한 줄보다 긴 낱말만 글자 단위로 나눈다 */
function wrap(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const joined = line ? `${line} ${word}` : word;
    if (measure(joined) <= maxWidth) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    for (const char of Array.from(word)) {
      // 줄이 비었으면 폭이 모자라도 한 글자는 넣는다 — 폭이 아주 좁아도 글자가 빠지거나 끝없이 돌지 않게
      if (line && measure(line + char) > maxWidth) {
        lines.push(line);
        line = char;
      } else {
        line += char;
      }
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** 관계선 가운데(모델 좌표) — 렌더러가 없으면(headless) 휜 정도를 알 수 없어 두 끝의 중간을 쓴다 */
function edgeCenter(edge: cytoscape.EdgeSingular): cytoscape.Position {
  // headless() 는 공식 타입에 없어 단언한다
  if (!(edge.cy() as cytoscape.Core & { headless(): boolean }).headless()) {
    const mid = edge.midpoint();
    // 두 노드가 포개져 선을 그리지 못하면 값이 없을 수 있다
    if (Number.isFinite(mid?.x) && Number.isFinite(mid?.y)) return mid;
  }
  const a = edge.source().position();
  const b = edge.target().position();
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * 이름 층을 만들어 cy 에 붙인다. 처음은 「그리는 중」(active)으로 시작하고, 배율이 1 을 넘나들면 onActiveChange 로 알려
 * 부르는 쪽이 cytoscape 이름을 감추거나 되살리게 한다.
 * 가리킨 노드는 강조 클래스(.spotlight)로 알아낸다.
 */
export function createNameOverlay(
  cy: cytoscape.Core,
  canvas: HTMLCanvasElement,
  opts: {
    hiddenClasses: string[];
    colors: NameOverlayColors;
    onActiveChange: (active: boolean) => void;
  },
): NameOverlay {
  const context = canvas.getContext('2d');
  if (!context) {
    // 그릴 수 없는 환경 — 이름이 아예 사라지지 않게 cytoscape 이름을 되살린다
    opts.onActiveChange(false);
    return { setColors: () => {}, destroy: () => {} };
  }
  const ctx = context;

  let colors = opts.colors;
  let placed: Placed[] = [];
  /** 가리키기·선택이 바뀌어 다음 render 에서 바로 다시 골라야 하는가 */
  let dirty = false;
  /** 마지막으로 고른 뒤 다시 고를 변화가 있었는가 — 가리키면 render 에서 이미 골랐으므로 타이머가 같은 계산을 되풀이하지 않게 한다 */
  let stale = true;
  /** 마지막으로 고를 때 가리키고 있던 노드 */
  let hoveredId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settleAt = 0;
  const state: NameOverlayState = { active: true, computes: 0, names: [] };
  cy.scratch(NAMES_SCRATCH, state);

  const isVisible = (ele: GraphElement) => !opts.hiddenClasses.some((name) => ele.hasClass(name));

  // ── 글자 재기 ──
  const measureWith = (font: Font) => {
    ctx.font = cssFont(font);
    return (s: string) => ctx.measureText(s).width;
  };
  const toLabel = (text: string, lines: string[], font: Font, textWidth: number): Label => ({
    text,
    lines,
    font,
    width: text ? textWidth + 2 * PADDING : 0,
    height: lines.length * LINE_HEIGHT + 2 * PADDING,
  });
  // (글꼴, 이름) → 말줄임까지 마친 결과. 말줄임 도중에 재는 앞부분 글자들은 다시 쓸 일이 없어 담지 않는다.
  const shortLabels = new Map<string, Label>();
  /** 한 줄로 말줄임한 보통 이름 */
  const shortLabel = (raw: string, font: Font): Label => {
    const key = `${cssFont(font)}|${raw}`;
    const cached = shortLabels.get(key);
    if (cached) return cached;
    const measure = measureWith(font);
    const text = ellipsize(raw, MAX_WIDTH - 2 * PADDING, measure);
    const label = toLabel(text, [text], font, measure(text));
    if (shortLabels.size >= CACHE_LIMIT) shortLabels.clear();
    shortLabels.set(key, label);
    return label;
  };
  /** 말줄임 없이 줄바꿈한 가리킨 이름 */
  const hoveredLabel = (raw: string): Label => {
    const measure = measureWith(HOVERED_FONT);
    const maxWidth = Math.min(HOVERED_MAX_WIDTH, cy.width() - VIEW_MARGIN) - 2 * PADDING;
    const lines = wrap(raw, maxWidth, measure);
    return toLabel(raw, lines, HOVERED_FONT, Math.max(0, ...lines.map(measure)));
  };

  /** 고른 이름을 바꾼다 — 시험·디버그용 상태도 늘 함께 맞춘다 */
  const setPlaced = (next: Placed[]) => {
    placed = next;
    state.names = next.map((p) => p.name);
  };

  // ── 고르기 ──
  /** 지금 화면에서 보일 이름과 자리를 정한다. 화면 밖 노드도 후보에 넣는다 — 옮겨 들어올 때 다시 고르지 않으려는 것이다 */
  function selectNames(): void {
    dirty = false;
    stale = false;
    state.computes += 1;
    const zoom = cy.zoom();
    const pan = cy.pan();
    const toScreen = (p: cytoscape.Position) => ({ x: p.x * zoom + pan.x, y: p.y * zoom + pan.y });

    const nodes: cytoscape.NodeSingular[] = [];
    const visibleIds = new Set<string>();
    let hovered: cytoscape.NodeSingular | undefined;
    cy.nodes().forEach((node) => {
      if (!isVisible(node)) return;
      nodes.push(node);
      visibleIds.add(node.id());
      if (node.hasClass(SPOTLIGHT)) hovered = node;
    });
    hoveredId = hovered?.id();

    // 보이는 관계를 한 번만 훑어 노드별 관계 수·가리킨 노드의 이웃·이름을 그릴 관계를 함께 모은다
    const degree = new Map<string, number>();
    const linked = new Set<string>();
    const edges: cytoscape.EdgeSingular[] = [];
    const allEdgeNames = zoom >= EDGE_NAMES_ZOOM;
    cy.edges().forEach((edge) => {
      const source = edge.data('source') as string;
      const target = edge.data('target') as string;
      if (!isVisible(edge) || !visibleIds.has(source) || !visibleIds.has(target)) return;
      // 묶기에서 합친 관계는 건수만큼 센다
      const count = Number(edge.data('count') ?? 1);
      degree.set(source, (degree.get(source) ?? 0) + count);
      degree.set(target, (degree.get(target) ?? 0) + count);
      if (hoveredId === undefined) {
        if (allEdgeNames) edges.push(edge);
      } else if (source === hoveredId || target === hoveredId) {
        edges.push(edge);
        linked.add(source === hoveredId ? target : source);
      }
    });
    if (hoveredId !== undefined) linked.delete(hoveredId); // 자기 자신을 잇는 관계

    // 놓인 이름(id)에서 요소·글자·가운데 자리를 되찾는 표. half 는 관계면 0 이다
    const sources = new Map<string, { ele: GraphElement; label: Label; x: number; y: number; half: number }>();
    const toNameNode = (node: cytoscape.NodeSingular): NameNode => {
      const id = node.id();
      const isBox = node.isParent();
      const text = labelText(node);
      const label = id === hoveredId ? hoveredLabel(text) : shortLabel(text, isBox ? TITLE_FONT : NODE_FONT);
      const place = { ...toScreen(node.position()), half: (node.outerHeight() * zoom) / 2 };
      sources.set(id, { ele: node, label, ...place });
      return {
        id,
        ...place,
        width: label.width,
        height: label.height,
        side: isBox ? 'above' : 'below',
        rank: node.selected() ? 'selected' : linked.has(id) ? 'linked' : node.data('isGroup') ? 'group' : 'other',
        degree: degree.get(id) ?? 0,
      };
    };
    const circle = (n: NameNode): Box => ({ x1: n.x - n.half, y1: n.y - n.half, x2: n.x + n.half, y2: n.y + n.half });

    const hoveredNode = hovered && toNameNode(hovered);
    const candidates = nodes
      .filter((n) => n.id() !== hoveredId && (hoveredId === undefined || n.selected() || linked.has(n.id())))
      .map(toNameNode);
    const avoid = candidates.filter((n) => linked.has(n.id)).map(circle);
    // 관계 이름은 노드를 덮지 않는다. 가리킨 노드가 없으면 보이는 노드를 모두 피하되, 펼친 상자는 뺀다 — 상자까지 피하면
    // 그 안의 관계 이름이 모두 사라진다. 관계 이름을 그리지 않는 배율에서는 피할 것도 모으지 않는다.
    let edgeAvoid: Box[] = [];
    if (hoveredNode) edgeAvoid = [circle(hoveredNode), ...avoid];
    else if (allEdgeNames) edgeAvoid = candidates.filter((n) => n.side === 'below').map(circle);
    const nameEdges = edges.map((edge) => {
      const label = shortLabel(labelText(edge), EDGE_FONT);
      const center = toScreen(edgeCenter(edge));
      sources.set(edge.id(), { ele: edge, label, ...center, half: 0 });
      return { id: edge.id(), ...center, width: label.width, height: label.height };
    });

    // 시트가 가린 높이는 DOM 을 재야 하고 가리킨 이름의 자리에만 쓰이므로, 가리킨 노드가 있을 때만 잰다
    const covered = hoveredNode ? sheetCoveredHeight(cy.container()) : 0;
    const next = placeNames({
      hovered: hoveredNode ? { ...hoveredNode, avoid } : null,
      nodes: candidates,
      edges: nameEdges,
      edgeAvoid,
      view: { x1: 0, y1: 0, x2: cy.width(), y2: cy.height() - covered },
    }).map(({ id, kind, hovered: isHovered, box }): Placed => {
      const { ele, label, half, ...center } = sources.get(id)!;
      // 이름이 노드의 어느 쪽에 붙었는지 — 아래·위를 먼저 보고, 둘 다 아니면 오른쪽·왼쪽이다. 관계 이름은 가운데(0)다
      const sideOf = (low: number, high: number, at: number) => (low >= at + half ? 1 : high <= at - half ? -1 : 0);
      const vertical = kind === 'node' ? sideOf(box.y1, box.y2, center.y) : 0;
      const horizontal = kind === 'node' && vertical === 0 ? sideOf(box.x1, box.x2, center.x) : 0;
      return {
        ele,
        font: label.font,
        side: { x: horizontal, y: vertical },
        offset: { x: box.x1 - center.x - horizontal * half, y: box.y1 - center.y - vertical * half },
        name: {
          id,
          kind,
          hovered: isHovered,
          text: label.text,
          lines: label.lines,
          fontPx: label.font.px,
          box: { ...box },
        },
      };
    });
    setPlaced(next);
  }

  // ── 그리기 ──
  /** canvas 의 실제 픽셀 수를 화면 크기 × 화면 배율로 맞추고(바뀌었을 때만) 지운다 */
  function clear(): void {
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(cy.width() * ratio);
    const height = Math.round(cy.height() * ratio);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, cy.width(), cy.height());
  }

  /** 그래프에서 빠졌거나 숨은 요소, 한쪽 끝이 숨은 관계의 이름은 다시 고르기를 기다리지 않고 버린다 */
  const isAlive = ({ ele }: Placed) =>
    !ele.removed() && isVisible(ele) && (!ele.isEdge() || (isVisible(ele.source()) && isVisible(ele.target())));

  /** 이미 고른 이름을 요소의 지금 자리로 옮겨 그린다 */
  function draw(): void {
    clear();
    if (!placed.every(isAlive)) setPlaced(placed.filter(isAlive));
    const zoom = cy.zoom();
    const pan = cy.pan();
    const viewWidth = cy.width();
    const viewHeight = cy.height();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // 앞선 이름일수록 나중에 그린다 — 확대·축소 도중 잠깐 겹쳐도 가리킨 이름이 맨 위에 온다
    for (let i = placed.length - 1; i >= 0; i -= 1) {
      const { ele, font, side, offset, name } = placed[i];
      const center = ele.isEdge() ? edgeCenter(ele) : ele.position();
      const half = ele.isEdge() ? 0 : ele.outerHeight() / 2;
      const { box } = name;
      const width = box.x2 - box.x1;
      const height = box.y2 - box.y1;
      box.x1 = (center.x + side.x * half) * zoom + pan.x + offset.x;
      box.y1 = (center.y + side.y * half) * zoom + pan.y + offset.y;
      box.x2 = box.x1 + width;
      box.y2 = box.y1 + height;
      if (box.x2 < 0 || box.y2 < 0 || box.x1 > viewWidth || box.y1 > viewHeight) continue;
      ctx.globalAlpha = name.hovered ? 1 : BACKGROUND_OPACITY;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(box.x1, box.y1, width, height);
      ctx.globalAlpha = 1;
      ctx.fillStyle = name.kind === 'edge' ? colors.muted : colors.label;
      ctx.font = cssFont(font);
      name.lines.forEach((line, row) => {
        ctx.fillText(line, box.x1 + width / 2, box.y1 + PADDING + LINE_HEIGHT * (row + 0.5));
      });
    }
  }

  // ── 언제 고르고 언제 그리나 ──
  /** 움직임이 멈춘 뒤: 배율에 맞는 상태로 바꾸고, 다시 골라 그린다 */
  function refresh(): void {
    const active = isNameLayerZoom(cy.zoom());
    // 보이는 노드가 없으면(배치 결과를 기다리는 중) 상태를 바꾸지 않는다 — 맞추기 전의 배율 1 을 보고 바꿨다가
    // 첫 맞춤 뒤 되돌리면 모든 요소의 스타일을 두 번 다시 계산한다.
    if (
      active !== state.active &&
      cy
        .nodes()
        .toArray()
        .some((node) => isVisible(node as cytoscape.NodeSingular))
    ) {
      state.active = active;
      opts.onActiveChange(active);
    }
    if (state.active) {
      selectNames();
      draw();
    } else if (placed.length > 0) {
      setPlaced([]);
      clear();
    }
  }

  /**
   * 다시 고르기를 마지막 변화 100ms 뒤로 미뤄 건다. 강조·필터는 요소 수만큼 이벤트를 내므로, 이벤트마다 타이머를 새로
   * 걸지 않고 마감 시각만 미룬 뒤 타이머가 울렸을 때 남은 만큼 더 기다린다.
   */
  function schedule(): void {
    stale = true;
    settleAt = performance.now() + SETTLE_MS;
    timer ??= setTimeout(onTimer, SETTLE_MS);
  }
  function onTimer(): void {
    timer = undefined;
    if (cy.destroyed()) return;
    const rest = settleAt - performance.now();
    if (rest > 0) timer = setTimeout(onTimer, rest);
    else if (stale || isNameLayerZoom(cy.zoom()) !== state.active) refresh();
  }

  const onPan = () => {
    // 가리킨 이름은 화면 안에 들어오게 자리를 정하므로, 화면을 옮기면 자리를 다시 정해야 한다
    if (placed[0]?.name.hovered) schedule();
  };
  const markDirty = () => {
    dirty = true;
  };
  // 강조가 붙거나 떨어지면 100ms 를 기다리지 않고 다음 그리기에서 바로 고른다. 마우스 이벤트가 아니라 클래스를 보는 까닭:
  // 캔버스를 벗어나거나 필터가 바뀔 때처럼 노드의 mouseout 없이 강조가 풀리는 길이 있다.
  const onNodeClass = (evt: cytoscape.EventObject) => {
    const node = evt.target as cytoscape.NodeSingular;
    if (node.hasClass(SPOTLIGHT) !== (node.id() === hoveredId)) dirty = true;
  };
  const onRender = () => {
    if (!state.active) return;
    if (dirty) selectNames();
    draw();
  };
  cy.on(CHANGE_EVENTS, schedule);
  cy.on('pan', onPan);
  cy.on('class', 'node', onNodeClass);
  cy.on('select unselect', markDirty);
  cy.on('render', onRender);

  return {
    setColors(next) {
      colors = next;
      if (state.active) draw();
    },
    destroy() {
      clearTimeout(timer);
      timer = undefined;
      if (cy.destroyed()) return;
      cy.off(CHANGE_EVENTS, schedule);
      cy.off('pan', onPan);
      cy.off('class', 'node', onNodeClass);
      cy.off('select unselect', markDirty);
      cy.off('render', onRender);
    },
  };
}
