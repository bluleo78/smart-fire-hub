import type cytoscape from 'cytoscape';
import type { RefObject } from 'react';

import CanvasInlineInput, { type CanvasInlineInputProps } from './model-editor/CanvasInlineInput';
import { type CanvasAnchor, useCanvasAnchor } from './useCanvasAnchor';

interface Props extends Omit<CanvasInlineInputProps, 'x' | 'y'> {
  cyRef: RefObject<cytoscape.Core | null>;
  anchor: CanvasAnchor;
}

/**
 * 캔버스의 타입(또는 빈 자리)에 붙어 도식을 따라 움직이는 인라인 입력(WD-1961).
 * 자리를 재는 일을 SchemaGraph 에 두지 않는 까닭: 화면이 움직이는 프레임마다 캔버스 전체가 아니라 입력만 다시 그리게 한다.
 */
export default function AnchoredInlineInput({ cyRef, anchor, ...input }: Props) {
  const { x, y } = useCanvasAnchor(cyRef, anchor);
  return <CanvasInlineInput {...input} x={x} y={y} />;
}
