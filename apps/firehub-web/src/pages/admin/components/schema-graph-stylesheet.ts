import type cytoscape from 'cytoscape';

import { graphChrome, nodeTintAlpha } from '@/lib/ontology-colors';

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
        // WD-1699: 많이 축소돼 읽을 수 없는 라벨은 그리지 않는다. cytoscape 는 「font-size × 2^ceil(log2(zoom × 픽셀비))」
        // 를 이 값과 비교하므로(화면 px 가 아니다), 11~12px 글꼴은 1배 화면에서 zoom ≤ 0.25, 2배 화면에서 zoom ≤ 0.125 일 때 사라진다.
        // 8 로 올리면 1배 화면의 zoom 0.25~0.5(글자 3~6px)에서도 이름이 모두 사라져 어느 타입인지 알 수 없게 된다.
        // 200개 규모 첫 그리기에서 라벨 그리기를 건너뛰어 렌더 비용을 줄인다.
        'min-zoomed-font-size': 4,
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
        // WD-1699: 노드 라벨과 같은 기준(1배 화면 zoom ≤ 0.25, 2배 zoom ≤ 0.125 에서 생략) — 많이 축소된 관계 라벨 그리기를 건너뛴다.
        'min-zoomed-font-size': 4,
      },
    },
    // 편집 모드 선택 강조 — cytoscape 내장 :selected 상태를 그대로 쓴다(InstanceGraph와 동일 패턴).
    // read 모드는 selected를 절대 넘기지 않으므로(.select()가 호출되지 않으므로) 이 규칙은 조용히 무관하다.
    { selector: 'node:selected', style: { 'border-color': c.ring, 'border-width': 3 } },
    { selector: 'edge:selected', style: { 'line-color': c.ring, 'target-arrow-color': c.ring, width: 2.5 } },
    // WD-1281: 타입 필터로 꺼진 노드·엣지 — 요소를 지우지 않고 숨김 클래스만 붙여 칩 토글 비용을 줄인다.
    // 반드시 마지막에 둔다(다른 규칙의 display 보다 우선해야 한다).
    { selector: '.filtered-out', style: { display: 'none' } },
  ];
}
