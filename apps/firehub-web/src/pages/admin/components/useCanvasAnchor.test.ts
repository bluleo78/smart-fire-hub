import type cytoscape from 'cytoscape';
import { describe, expect, it } from 'vitest';

import { anchorPosition } from './useCanvasAnchor';

/** 배율 2, (100, 50) 만큼 옮겨 둔 600×400 캔버스에 노드 7 만 있다 */
function canvas(size = { w: 600, h: 400 }) {
  return {
    zoom: () => 2,
    pan: () => ({ x: 100, y: 50 }),
    width: () => size.w,
    height: () => size.h,
    getElementById: (id: string) => ({ nonempty: () => id === '7', position: () => ({ x: 60, y: 40 }) }),
  } as unknown as cytoscape.Core;
}

describe('anchorPosition — 인라인 입력이 붙을 화면 좌표 (WD-1961)', () => {
  it('노드에 붙으면 연 때의 자리가 아니라 노드의 지금 자리를 쓴다', () => {
    expect(anchorPosition(canvas(), { nodeId: '7', point: { x: 0, y: 0 } })).toEqual({ x: 220, y: 130 });
  });

  it('노드가 없거나 빈 곳에 붙었으면 적어 둔 도식 좌표를 쓴다', () => {
    expect(anchorPosition(canvas(), { nodeId: '9', point: { x: 50, y: 10 } })).toEqual({ x: 200, y: 70 });
    expect(anchorPosition(canvas(), { point: { x: 50, y: 10 } })).toEqual({ x: 200, y: 70 });
  });

  it('자리가 캔버스 밖이면 입력이 온전히 보이는 가장자리에 둔다', () => {
    expect(anchorPosition(canvas(), { point: { x: -500, y: -500 } })).toEqual({ x: 80, y: 0 });
    expect(anchorPosition(canvas(), { point: { x: 500, y: 500 } })).toEqual({ x: 520, y: 344 });
  });

  it('캔버스가 숨어 크기가 0 이면 자리를 옮기지 않는다', () => {
    expect(anchorPosition(canvas({ w: 0, h: 0 }), { point: { x: 50, y: 10 } })).toEqual({ x: 200, y: 70 });
  });
});
