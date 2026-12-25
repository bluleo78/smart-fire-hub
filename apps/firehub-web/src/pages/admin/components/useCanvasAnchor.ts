import type cytoscape from 'cytoscape';
import { type RefObject, useCallback, useSyncExternalStore } from 'react';

/** 캔버스 위 인라인 입력이 붙어 있을 자리 — 노드에 붙으면 그 노드를, 빈 곳이면 도식 좌표를 따라간다. */
export interface CanvasAnchor {
  nodeId?: string;
  /** 도식(모델) 좌표 — 화면 좌표와 달리 화면을 옮기거나 확대해도 바뀌지 않는다. 노드가 사라졌을 때의 자리이기도 하다. */
  point: cytoscape.Position;
}

/** 입력 상자(CanvasInlineInput 의 w-40)의 반폭 — 이만큼 안쪽에 두어야 상자가 좌우로 잘리지 않는다. */
const INPUT_HALF_WIDTH = 80;
/** 입력 상자(h-8)와 그 아래 오류 한 줄이 들어갈 높이 */
const INPUT_HEIGHT = 56;

/** 그 노드에 붙는 자리 */
export const nodeAnchor = (node: cytoscape.NodeSingular): CanvasAnchor => ({ nodeId: node.id(), point: { ...node.position() } });

/** 값을 [min, max] 안에 둔다. 캔버스가 상자보다 작으면(숨은 동안 등) 놓을 곳이 없으므로 그대로 둔다. */
function keepWithin(value: number, min: number, max: number) {
  return max < min ? value : Math.min(Math.max(value, min), max);
}

/** 붙을 자리의 지금 화면 좌표 — 자리가 캔버스 밖이면 입력이 온전히 보이는 가장 가까운 가장자리다. */
export function anchorPosition(cy: cytoscape.Core, { nodeId, point }: CanvasAnchor): cytoscape.Position {
  const node = nodeId === undefined ? undefined : cy.getElementById(nodeId);
  const at = node?.nonempty() ? node.position() : point;
  const zoom = cy.zoom();
  const pan = cy.pan();
  return {
    x: keepWithin(at.x * zoom + pan.x, INPUT_HALF_WIDTH, cy.width() - INPUT_HALF_WIDTH),
    y: keepWithin(at.y * zoom + pan.y, 0, cy.height() - INPUT_HEIGHT),
  };
}

/**
 * 인라인 입력의 화면 좌표(WD-1961). 저장을 기다리는 동안에는 다른 타입을 고르거나 패널을 여닫을 수 있어 도식이 움직인다 —
 * 연 때의 좌표를 그대로 쓰면 입력만 처음 자리에 남아 다른 타입 위에 놓이므로, 캔버스가 다시 그려질 때마다 붙은 자리에서 다시 잰다.
 */
export function useCanvasAnchor(cyRef: RefObject<cytoscape.Core | null>, anchor: CanvasAnchor) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const cy = cyRef.current;
      if (!cy) return () => {};
      // render 는 화면을 옮기거나 확대할 때뿐 아니라 크기가 바뀌거나 노드가 다시 배치될 때도 온다
      cy.on('render', onChange);
      return () => {
        cy.off('render', onChange);
      };
    },
    [cyRef],
  );
  // 스냅숏은 값으로 견준다 — 가로·세로를 숫자로 따로 읽어, 자리가 같으면 다시 그리지 않는다.
  const read = (axis: 'x' | 'y') => (cyRef.current ? anchorPosition(cyRef.current, anchor)[axis] : 0);
  const x = useSyncExternalStore(subscribe, () => read('x'));
  const y = useSyncExternalStore(subscribe, () => read('y'));
  return { x, y };
}
