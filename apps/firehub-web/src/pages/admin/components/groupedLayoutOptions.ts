import type cytoscape from 'cytoscape';

/**
 * 타입 묶기(compound) fcose 레이아웃 옵션 — 메인 스레드 동기 배치(InstanceGraph)와 워커 계산(groupedLayoutCompute)이 함께 쓴다.
 * 왜 한 모듈: 두 곳의 값이 어긋나면 워커 경로와 동기 대체 경로의 배치 품질이 달라지므로 단일 원본으로 둔다.
 * 이 파일은 cytoscape 확장을 등록하지 않는다(타입만 가져온다) — 메인 번들에 헤드리스 계산 모듈이 따라 들어오지 않게 한다.
 * 화면 맞춤 여백(padding)은 여기 두지 않는다 — 워커는 헤드리스라 쓰지 않고, 동기 배치는 InstanceGraph 가 FIT_PADDING 을 넣는다(WD-1766).
 *
 * [왜 묶기 모드만 euler 대신 fcose 인가] 묶기 모드는 타입마다 compound 부모(grp:<타입>)를 만들어 자식을
 * 담는데, euler에는 compound 개념이 없다. euler는 비-부모 노드로만 body를 만들고 실제 엣지로만
 * 스프링을 거는데, 우리 엣지는 노드↔노드라 grp: 부모에는 스프링이 하나도 걸리지 않는다. 결과적으로
 * "같은 타입끼리 모이고 다른 타입과는 떨어지는" 힘이 없어 타입 박스가 서로 포개진다.
 * 운영 그래프(3,053노드/7종 타입)로 측정한 타입 박스 겹침 비율(작은 쪽 면적 기준)과 접은 뒤
 * 메타노드 최소 중심간 거리: euler 0.963 / 21쌍 중 21쌍이 절반 이상 겹침 / 47px,
 * fcose 0.24 / 21쌍 중 5쌍 / 223px. euler 쪽은 접어도 덩어리가 한 점에 쌓여 읽을 수 없다.
 * 시작 좌표를 타입별로 뭉쳐 주는 우회(타입 중심을 원 위에 배치)도 측정했으나 0.974로 오히려
 * 나빴다 — 힘 계산에 타입 개념이 없어 4초 시뮬레이션이 엣지를 따라 다시 섞어버리기 때문이다.
 * fcose는 compound를 인지해 그룹을 분리해 주므로 묶기 모드만 fcose를 유지한다. 다만 (WD-378) 운영 신고에서
 * 3천 노드 묶기가 fcose만 39.6초 걸려 탭이 멈췄으므로, 자식까지 fcose로 배치하는 것은
 * GROUPED_FULL_LAYOUT_MAX_NODES(InstanceGraph.tsx) 이하 그래프로 한정하고 그 위는 타입별 요약 노드만 그린다.
 * randomize:false 는 #508 spectral 초기 배치 우회다(InstanceGraph.tsx 의 EULER_LAYOUT 주석의 붕괴 사유와 같다).
 */
export const FCOSE_GROUPED_LAYOUT_OPTIONS = {
  name: 'fcose',
  animate: false,
  quality: 'default',
  randomize: false, // (#508) spectral 초기 배치 우회 — 기존 값 그대로
  nodeSeparation: 80,
  idealEdgeLength: 90,
  fit: true,
} as unknown as cytoscape.LayoutOptions;
