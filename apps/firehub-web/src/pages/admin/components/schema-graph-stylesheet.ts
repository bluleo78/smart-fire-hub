import type cytoscape from 'cytoscape';

import { graphChrome, nodeTintAlpha } from '@/lib/ontology-colors';

/** WD-1722: 첫 채우기 중 아직 드러내지 않은 요소 클래스 — 숨긴 채 넣어 배치 전 겹친 노드가 비치지 않게 한다. */
export const SCHEMA_FILLING = 'schema-filling';

/** WD-1281: 타입 필터로 꺼진 요소 클래스 — 스타일시트(display:none)와 필터 적용·배치·재맞춤이 같은 이름을 쓴다. */
export const FILTERED_OUT = 'filtered-out';

// 스키마 그래프 스타일시트 — 타입 노드는 data(bg)=불투명 base 색(옅기는 background-opacity = nodeTintAlpha),
// data(border)=윤곽선, data(text)=대비 텍스트. bg 에 rgba 를 넣지 않는다 — cytoscape 가 알파를 버린다(WD-1070). 엣지는 크롬 색.
// 크롬 색은 InstanceGraph와 공유하는 단일 소스(ontology-colors.ts)에서 가져온다 (#377).
// 컴포넌트 파일(.tsx)에서 분리한 이유: react-refresh는 컴포넌트 외 export가 섞이면 fast refresh가
// 깨진다는 lint 규칙(react-refresh/only-export-components)이 있어, 유닛 테스트에서 직접 호출할 수
// 있도록 export가 필요한 순수 함수는 별도 모듈로 뺀다 (#418).
// background: (#507) 실제 페이지 배경(--background) 계산값. 자세한 이유는 graphChrome 참고.
export function buildStylesheet(isDark: boolean, background?: string): cytoscape.StylesheetJson {
  const c = graphChrome(isDark, background);
  return [
    {
      selector: 'node',
      style: {
        shape: 'round-rectangle',
        // WD-1070: cytoscape 는 background-color 의 rgba 알파를 버려 rgba tint 를 넘기면 원색으로 칠해진다.
        // data(bg)에는 불투명 base 색을 담고, 옅기는 background-opacity 로 표현한다.
        // node:selected 규칙은 이 두 속성을 건드리지 않아야 선택 노드도 tint 를 유지한다.
        'background-color': 'data(bg)',
        'background-opacity': nodeTintAlpha(isDark),
        'border-color': 'data(border)',
        'border-width': 1.5,
        label: 'data(label)',
        color: 'data(text)',
        'font-size': 12,
        'font-weight': 600,
        'text-valign': 'center',
        'text-halign': 'center',
        width: 'label',
        height: 'label',
        padding: '10px',
        'text-wrap': 'ellipsis',
        'text-max-width': '150px',
        // WD-1699: 타입 이름에는 min-zoomed-font-size 를 주지 않는다 — 200개 규모는 첫 맞춤이 최소 배율(0.2)이라
        // 임계를 두면 1배 화면에서 이름이 하나도 그려지지 않는다. 생략은 관계 라벨에만 한다(아래 edge).
      },
    },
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
        'font-size': 11,
        color: c.muted,
        'text-background-color': c.bg,
        'text-background-opacity': 0.8,
        'text-background-padding': '2px',
        // #418: 노드 라벨과 동일하게 폭 제한 — 긴 관계명이 인접 노드를 뒤덮는 것을 방지.
        // 잘린 전체 이름은 상세 패널/툴팁에서 확인 가능하므로 사용성 손실 적음.
        'text-wrap': 'ellipsis',
        'text-max-width': '120px',
        // WD-1699: 많이 축소돼 읽을 수 없는 관계 라벨은 그리지 않아 큰 스키마의 그리기 비용을 줄인다. cytoscape 는
        // 「font-size × 2^ceil(log2(zoom × 픽셀비))」 를 이 값과 비교하므로(화면 px 가 아니다), 11px 글꼴은
        // 1배 화면에서 zoom ≤ 0.25, 2배 화면에서 zoom ≤ 0.125 일 때 사라진다.
        'min-zoomed-font-size': 4,
      },
    },
    // WD-2086: 자기 관계의 고리는 타입 상자 위쪽에 둔다. cytoscape 는 고리의 두 제어점을 타입 중심에서 56px(1.4 × step 40)에
    // 두는데, 기본 방향(-45deg, 벌림 -90deg)은 하나가 정왼쪽이라 반폭이 56px 를 넘는 긴 이름 상자 안에 묻혀 선이 그려지지 않는다.
    // 이 각도면 두 제어점이 (0,-56)·(-48.5,-28) 로 높이가 일정한(한 줄 글자) 상자의 위쪽에 놓여 폭과 무관하다.
    { selector: 'edge:loop', style: { 'loop-direction': '-30deg', 'loop-sweep': '-60deg' } },
    // WD-1960: 겹치는 관계 이름은 선을 따라(자기 관계는 타입 바깥쪽으로) 옮긴다 — 값은 SchemaGraph 의 arrangeEdgeLabels 가 정하고, 없는 관계는 한가운데 그대로다.
    // 타입 정의는 숫자만 받지만 cytoscape 는 data() 매핑 문자열을 받는다.
    {
      selector: 'edge[labelDx]',
      style: { 'text-margin-x': 'data(labelDx)' as unknown as number, 'text-margin-y': 'data(labelDy)' as unknown as number },
    },
    // 편집 모드 선택 강조 — cytoscape 내장 :selected 상태를 그대로 쓴다(InstanceGraph와 동일 패턴).
    // read 모드는 selected를 절대 넘기지 않으므로(.select()가 호출되지 않으므로) 이 규칙은 조용히 무관하다.
    { selector: 'node:selected', style: { 'border-color': c.ring, 'border-width': 3 } },
    { selector: 'edge:selected', style: { 'line-color': c.ring, 'target-arrow-color': c.ring, width: 2.5 } },
    // WD-1281: 타입 필터로 꺼진 노드·엣지 — 요소를 지우지 않고 숨김 클래스만 붙여 칩 토글 비용을 줄인다.
    // 반드시 마지막에 둔다(다른 규칙의 display 보다 우선해야 한다).
    { selector: `.${FILTERED_OUT}`, style: { display: 'none' } },
    // WD-1722: 채우는 중 — visibility:hidden 은 크기를 유지해 배치는 맞고 그려지지 않는다. filtered-out 과 클래스가 달라 서로 덮지 않는다.
    { selector: `.${SCHEMA_FILLING}`, style: { visibility: 'hidden' } },
  ];
}
