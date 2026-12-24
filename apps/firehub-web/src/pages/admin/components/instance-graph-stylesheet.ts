import type cytoscape from 'cytoscape';

import { graphChrome, type TypePalette } from '@/lib/ontology-colors';

/**
 * (WD-1282) 평탄 모드에서 검색·타입 필터로 걸러진 요소에 붙이는 cytoscape 클래스 이름 — 이 클래스는 display:none 이다.
 * 스타일 선택자와 InstanceGraph.tsx 의 토글이 같은 상수를 쓴다. E2E(ontology-instance-filter-perf.spec.ts)는 dev 빌드의
 * window.__ontologyCy 를 직접 조회하므로 리터럴 'filtered-out' 을 쓴다 — 이름을 바꾸면 그 스펙도 함께 고쳐야 한다.
 */
export const FILTERED_OUT = 'filtered-out';

/**
 * (WD-1687) 평탄 배치 워커 경로에서 「아직 배치·드러내기 전」인 요소에 붙이는 cytoscape 클래스 이름 — display:none 이다.
 * 왜: 요소를 흩뿌림 좌표로 보이게 넣으면 cytoscape 가 다음 프레임에 500요소를 한 번에 처음 그려(버려지는 그림) 긴 작업이 된다.
 * 숨긴 채 청크로 넣고, 배치 결과를 적용한 뒤 노드 몇십 개씩 프레임마다 이 클래스를 벗겨 첫 그리기를 나눈다.
 * FILTERED_OUT(필터 숨김)과는 서로 독립이다 — 필터 토글이 이 클래스를 건드리지 않고, 이 클래스도 필터 판정에 쓰지 않는다.
 */
export const LAYOUT_PENDING = 'layout-pending';

/** 가리킨 노드에 붙이는 강조 클래스 이름 — 이름 층(graph-name-overlay)도 이 클래스로 가리킨 노드를 알아낸다(WD-1826) */
export const SPOTLIGHT = 'spotlight';

/**
 * (WD-1698) 노드 한 변 크기(px)·타입 박스(compound 부모) 안쪽 여백(px) — 스타일시트와 묶기 배치 워커 계산(groupedLayoutCompute)이 같이 쓴다.
 * 왜: 워커의 헤드리스 cytoscape 는 앱 스타일시트가 없어 크기·여백이 기본값이 되고, 그러면 fcose 결과가 실제 캔버스와 달라진다.
 */
export const GRAPH_NODE_SIZE = 34;
export const GROUP_PADDING_PX = 12;

/** (WD-1826) cytoscape 이름을 감추고 되살리는 데 쓰는 속성 — 0 이면 늘 그리고, 아주 크면 그리지 않는다 */
const NAME_MIN_SIZE = 'min-zoomed-font-size';

/**
 * (WD-1826) cytoscape 가 그리는 이름을 되살리거나(true) 다시 감추는(false) 함수를 만든다. 처음은 스타일시트대로 감춘 상태다.
 * 왜 스타일시트를 바꾸지 않나: 통째로 다시 넣으면 모든 요소의 모든 속성을 다시 계산해, 노드 3천 개에서 배율 1 을 넘나들 때마다
 * 1초 넘게 멈춘다. 속성 하나만 요소에 덮어쓰면 그 계산이 없고, 테마가 바뀌어 스타일시트를 다시 넣어도 덮어쓴 값은 남는다.
 */
export function createNameSwitch(cy: cytoscape.Core): (shown: boolean) => void {
  let shown = false;
  // 나중에 들어온 요소(필터·새로고침)도 지금 상태에 맞춘다. 접기·펼치기 플러그인은 빼 두었던 요소를 그대로 다시 넣으므로,
  // 이름이 보이던 때 접은 요소가 감춘 때 돌아오면 남은 덮어쓰기를 떼어 이름이 두 번 그려지지 않게 한다.
  cy.on('add', (evt) => {
    const ele = evt.target as cytoscape.SingularElementReturnValue;
    if (shown) ele.style(NAME_MIN_SIZE, 0);
    else if (ele.numericStyle(NAME_MIN_SIZE) === 0) ele.removeStyle(NAME_MIN_SIZE);
  });
  return (next) => {
    if (next === shown) return;
    shown = next;
    cy.batch(() => {
      if (shown) cy.elements().style(NAME_MIN_SIZE, 0);
      else cy.elements().removeStyle(NAME_MIN_SIZE);
    });
  };
}

// cytoscape 스타일시트 생성 — 노드 색은 data(color)(타입색), 라벨/엣지 색은 테마 크롬에서.
// 크롬 색은 SchemaGraph와 공유하는 단일 소스(ontology-colors.ts)에서 가져온다 (#377).
// 컴포넌트 파일(.tsx)에서 분리한 이유: react-refresh는 컴포넌트 외 export가 섞이면 fast refresh가
// 깨진다는 lint 규칙(react-refresh/only-export-components)이 있어, 유닛 테스트에서 직접 호출할 수
// 있도록 export가 필요한 순수 함수는 별도 모듈로 뺀다 (#418).
// background: (#507) 실제 페이지 배경(--background) 계산값. 자세한 이유는 graphChrome 참고.
// (WD-1826) 노드·관계·묶음 상자 이름은 늘 감춘 채로 만든다 — 배율 1 이상에서는 createNameSwitch 가 요소마다 덮어써 보이게 한다.
export function buildStylesheet(
  isDark: boolean,
  palette: TypePalette,
  background?: string,
): cytoscape.StylesheetJson {
  const c = graphChrome(isDark, background);
  // (WD-1826) label·text-opacity 를 건드리지 않고 「이 크기보다 작게 보이면 그리지 않는다」를 크게 잡아 감춘다 —
  // 이름 데이터와 .faded 의 흐림 규칙이 그대로 남는다.
  const nameHiding = { [NAME_MIN_SIZE]: 9999 };
  return [
    {
      selector: 'node',
      style: {
        'background-color': 'data(color)',
        width: GRAPH_NODE_SIZE,
        height: GRAPH_NODE_SIZE,
        label: 'data(label)',
        ...nameHiding,
        color: c.label,
        'font-size': 11,
        'font-weight': 500,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 4,
        'text-wrap': 'ellipsis',
        'text-max-width': '120px',
        // #377: 기존 보더는 표면색 헤일로(노드 겹침 분리용)였으나, 그 결과 원형의 경계가
        // 타입색 자체뿐이라 라이트에서 Cause 2.15 / Equipment 2.54:1로 SC 1.4.11에 미달했다.
        // 타입별 AA 검증 shade를 윤곽선으로 둘러 캔버스 대비 5:1 이상을 확보하면서
        // 겹침 분리 기능도 유지한다.
        // 윤곽선은 요소 data가 아니라 **스타일시트 함수 매퍼**로 계산한다 — 노드 data는
        // 테마 전환 시 재생성되지 않지만(레이아웃 보존), 스타일시트는 테마마다 다시 만든다.
        'border-width': 2,
        'border-color': (ele: cytoscape.NodeSingular) => palette.contour(ele.data('type'), isDark),
      },
    },
    { selector: 'node:selected', style: { 'border-color': c.ring, 'border-width': 3.5 } },
    {
      selector: 'edge',
      style: {
        width: 1.5,
        'line-color': c.edge,
        'target-arrow-color': c.edge,
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.9,
        'curve-style': 'bezier',
        label: 'data(label)',
        ...nameHiding,
        'font-size': 9,
        color: c.muted,
        'text-background-color': c.bg,
        'text-background-opacity': 0.85,
        'text-background-padding': '2px',
        // #418: 노드 라벨과 동일하게 폭 제한 — 긴 관계명이 인접 노드를 뒤덮는 것을 방지.
        'text-wrap': 'ellipsis',
        'text-max-width': '120px',
      },
    },
    { selector: 'edge:selected', style: { 'line-color': c.ring, 'target-arrow-color': c.ring, width: 2 } },
    // (WD-377) 타입 묶기에서 같은 관계 여러 건을 합친 엣지 — 건수가 많을수록 굵게(2~6px) 그려 비중을 보인다.
    // edge:selected 뒤에 두어, 선택해도 굵기(비중)가 2px 로 줄지 않게 한다.
    { selector: 'edge[count > 1]', style: { width: 'mapData(count, 2, 50, 2, 6)' } },
    // hover 스포트라이트 — 이웃 아닌 요소는 흐리게(.faded), 호버 노드는 강조(.spotlight)해 hairball에서 초점을 살린다.
    { selector: '.faded', style: { opacity: 0.12, 'text-opacity': 0.12 } },
    { selector: `.${SPOTLIGHT}`, style: { 'border-color': c.ring, 'border-width': 3, 'font-weight': 700 } },
    // 타입 묶기 compound 부모 — 타입색 옅은 박스에 상단 라벨. 접힌 메타노드는 부모 스타일을 상속한다.
    {
      selector: ':parent',
      style: {
        shape: 'round-rectangle',
        'background-color': 'data(color)',
        'background-opacity': 0.08,
        // #377: 타입 묶기 박스의 테두리도 base(500)로는 라이트에서 2.15:1까지 떨어진다.
        // 부모 노드의 label이 곧 타입명이므로 같은 윤곽선 색을 쓴다.
        // (WD-377) 라벨에 노드 수가 붙어 라벨로는 타입을 알 수 없으므로 data(type)으로 고른다(groupNodeData 가 늘 넣는다).
        'border-color': (ele: cytoscape.NodeSingular) => palette.contour(ele.data('type'), isDark),
        'border-width': 1,
        label: 'data(label)',
        ...nameHiding,
        color: c.label,
        'font-size': 12,
        'font-weight': 700,
        'text-valign': 'top',
        'text-halign': 'center',
        padding: `${GROUP_PADDING_PX}px`,
      },
    },
    // WD-1282: 검색·타입 필터로 걸러진 노드·엣지 — 요소를 지우지 않고 숨김 클래스만 붙여 필터 변경 비용을 줄인다.
    // 반드시 마지막에 둔다(다른 규칙의 display 보다 우선해야 한다).
    { selector: `.${FILTERED_OUT}`, style: { display: 'none' } },
    // (WD-1687) 배치 대기 요소 — 필터 숨김과 같이 맨 끝에 둔다(LAYOUT_PENDING 주석).
    { selector: `.${LAYOUT_PENDING}`, style: { display: 'none' } },
  ];
}
