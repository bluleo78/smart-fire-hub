import type cytoscape from 'cytoscape';

/**
 * 평탄 모드 euler 레이아웃 옵션 — 메인 스레드 동기 배치(InstanceGraph)와 워커 계산(eulerLayoutCompute)이 함께 쓴다.
 * 왜 한 모듈: 두 곳의 값이 어긋나면 워커 경로와 동기 대체 경로의 배치가 달라지므로 단일 원본으로 둔다.
 * 이 파일은 cytoscape 확장을 등록하지 않는다(타입만 가져온다) — 메인 번들에 헤드리스 계산 모듈이 따라 들어오지 않게 한다.
 * 화면 맞춤 여백(padding)은 여기 두지 않는다 — 워커는 헤드리스라 쓰지 않고, 동기 배치는 InstanceGraph 가 FIT_PADDING 을 넣는다(WD-1766).
 * (옵션 선택 근거·fcose 에서 euler 로 바꾼 이유는 InstanceGraph.tsx 의 EULER_LAYOUT 주석 참고)
 */
export const EULER_LAYOUT_OPTIONS = {
  name: 'euler',
  animate: false,
  randomize: false,
  springLength: 90, // fcose의 idealEdgeLength와 동일한 목표 엣지 길이
  maxIterations: 1000,
  maxSimulationTime: 4000,
  fit: true,
} as unknown as cytoscape.LayoutOptions;
