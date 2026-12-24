import cytoscape from 'cytoscape';
import euler from 'cytoscape-euler';
import expandCollapse from 'cytoscape-expand-collapse';
import fcose from 'cytoscape-fcose';
import { Loader2, Network, SearchX } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { Button } from '@/components/ui/button';
import { DelayedStatus, ResetButton, SearchNoResult, type SearchResetProps } from '@/components/ui/table-empty';
import { useCanvasBackground } from '@/hooks/useCanvasBackground';
import { isEditableTarget } from '@/lib/editable-target';
import { filterGraphByNode } from '@/lib/graph-scope';
import { graphChrome, type TypePalette } from '@/lib/ontology-colors';
import type { GraphData, GraphNode } from '@/types/ontology';

import { createEulerLayoutClient, type EulerLayoutClient } from './eulerLayoutClient';
import type { EulerLayoutRequest } from './eulerLayoutCompute';
import { EULER_LAYOUT_OPTIONS } from './eulerLayoutOptions';
import { createNameOverlay, type NameOverlay } from './graph-name-overlay';
import GraphKeyboardList from './GraphKeyboardList';
import {
  createHideAwareResize,
  EXPAND_CUE_SIZE,
  expandCueCenter,
  fitAboveSheet,
  fitVisibleWithoutNames,
  hasMissedFit,
  panAboveSheet,
  panBundleIntoView,
  panByFraction,
  panCueIntoView,
  sheetCoveredHeight,
  snapshotResize,
  viewportKeyAction,
  zoomByStep,
} from './graphViewport';
import GraphViewportControls from './GraphViewportControls';
import type { GroupedLayoutResult } from './groupedLayoutCompute';
import { FCOSE_GROUPED_LAYOUT_OPTIONS } from './groupedLayoutOptions';
import { readLastJudgement, rememberJudgement } from './instance-graph-announce';
import { createNameMatcher } from './instance-graph-filter';
import { buildStylesheet, createNameSwitch, FILTERED_OUT, LAYOUT_PENDING, SPOTLIGHT } from './instance-graph-stylesheet';

// 레이아웃 2종(euler/fcose) + expand-collapse(타입 묶기) 확장을 모듈 로드 시 1회 등록
// (중복 등록은 cytoscape가 무시). 둘을 모두 쓰는 이유는 groupedLayoutOptions.ts 의 FCOSE_GROUPED_LAYOUT_OPTIONS 주석 참고.
cytoscape.use(euler);
cytoscape.use(fcose);
cytoscape.use(expandCollapse);

// expand-collapse 확장이 Core에 추가하는 메서드 — 공식 타입이 없어 최소 형태로 선언한다.
// (WD-1698) collapse — 묶기 마감에서 그룹(타입) 하나씩 프레임을 나눠 접을 때 쓴다(collapseAll 과 같은 옵션·결과).
type ExpandCollapseApi = { collapseAll(): void; expandAll(): void; collapse(eles: cytoscape.CollectionArgument): void };
type CyWithExpandCollapse = cytoscape.Core & {
  expandCollapse(opts: Record<string, unknown>): ExpandCollapseApi;
};

type Props = SearchResetProps & {
  graph: GraphData;
  // WD-1641: null = 전체, 빈 Set = 0개 선택(노드 0건).
  activeTypes: Set<string> | null;
  search: string;
  onNodeSelect: (n: GraphNode) => void;
  // 서랍이 보여 주는 노드 키 — 캔버스 선택의 단일 원본(WD-1398). null 이면 선택을 모두 푼다(서랍 닫힘).
  selectedKey?: string | null;
  // (WD-1796) 그 서랍의 DOM id — 대체 목록의 열린 행이 aria-controls 로 가리킨다.
  detailPanelId?: string;
  // 관계 클릭 이동 순번 — 값이 오른 변경만 "이동"으로 보고 화면 중앙으로 옮긴다(같은 키 재이동 포함).
  focusSeq?: number;
  // (WD-1748) focusSeq 가 오를 때 가운데로 옮길 노드 — 선택과 따로 받는다(좁은 화면은 모달을 닫아 선택이 비어도
  // 옮겨야 한다). 없으면 selectedKey 를 옮긴다.
  focusKey?: string | null;
  // 타입 묶기 — true면 타입별 compound 부모로 묶고 접어(bundle) hairball을 줄인다.
  grouped?: boolean;
  // (#396) 타입 색 팔레트 — OntologyPage가 현재 온톨로지 타입 목록으로 한 번 만들어 내려준다.
  palette: TypePalette;
  // (WD-1127) 0건 오버레이의 타입 필터 되돌리기(「타입 필터 초기화」). 검색 쪽은 SearchResetProps(초점 ref 는 둘이 함께 쓴다).
  onResetTypes?: () => void;
  // (WD-1353) 0건 빈 오버레이의 「지식 모델로 이동」 액션 — 그래프가 비는 원인(지식 모델에 연결한 데이터가 아직 적재되지 않음)을
  // 고치는 곳으로 보내는 길. 넘기지 않으면 버튼 없이 제목·설명만 보인다.
  onOpenModel?: () => void;
};

// 평탄(묶기 OFF) 모드의 레이아웃 옵션 — 코어 타입에 euler 옵션이 없어 단언(cast)으로 전달한다.
//
// [왜 fcose에서 euler로 바꿨나] fcose는 매 틱 모든 노드 쌍의 반발력을 계산해 O(n²)이라,
// 운영 그래프(3,053노드/7,313엣지)에서 배치에만 35.7초가 걸려 페이지가 40초 넘게 멈췄다.
// euler는 쿼드트리 Barnes-Hut 근사로 먼 노드 뭉치를 질량중심 하나로 묶어 O(n log n)이라
// 같은 데이터에서 4.1초로 떨어진다(측정: 500→1,000→3,053노드에서 fcose는 1.2/3.6/35.7초로
// 제곱 증가, euler는 3,000→30,000노드에서 4.3→6.9초). 근사라 배치 품질은 미세하게 낮지만,
// fcose의 35.7초짜리 결과는 아웃라이어 때문에 fit()이 끝까지 줌아웃해 실제로는 더 안 읽혔다.
//
// (#508) 체인형(사건→피해→원인→시설→장비→법규) 그래프가 대각선 하나로 붕괴하던 문제는
// fcose의 spectral(라플라시안 고유벡터) 초기 배치가 원인이었다. euler에는 spectral 단계 자체가
// 없어 이 경로가 아예 존재하지 않는다. 240노드 순수 체인으로 재검증한 결과(PCA 분산비, 1=원형
// /0=대각선 붕괴): fcose quality:'draft' 0.21(붕괴 재현), euler 0.98~0.99(전 엔진 중 최고).
// euler는 같은 위치에 겹친 노드를 내부적으로 밀어내는 가드가 있어, 시작 좌표 없이 전 노드를
// 원점에 겹쳐 둔 경우에도 0.99로 대칭을 스스로 깬다.
//
// randomize:false는 euler의 기본값이자 우리에게 필요한 동작이다 — 아래 positionsRef로 복원한
// 기존 좌표를 시작점으로 그대로 쓴다(true면 전부 무시하고 새로 흩뿌려 #496 좌표 유지가 깨진다).
//
// maxSimulationTime은 "수렴 시간"이 아니라 하드 캡이다 — 4초가 지나면 수렴 여부와 무관하게
// 중단한다. 위 4.1초/6.9초 측정치도 이 캡에 걸린 값이므로, 그래프가 더 커져도 배치 대기시간은
// 4초대에서 더 늘지 않는 대신 배치가 덜 다듬어진 상태로 끝난다.
// (WD-1686) 옵션 값은 워커 계산과 공유하는 eulerLayoutOptions.ts 가 단일 원본이다 — 동기 대체 경로와 워커 경로의 배치가 어긋나지 않게.
const EULER_LAYOUT = EULER_LAYOUT_OPTIONS;

// 타입 묶기(grouped) 모드 전용 레이아웃은 fcose 다 — 옵션 값과 선택 근거(euler 로 못 바꾸는 이유·측정치)는
// groupedLayoutOptions.ts 의 FCOSE_GROUPED_LAYOUT_OPTIONS 주석이 단일 원본이다(워커 계산과 동기 대체 경로가 같이 쓴다).

// (WD-378) 묶기 모드에서 자식 노드까지 그려 fcose로 배치하고 expand-collapse로 접는 최대 노드 수.
// 이보다 크면 자식을 캔버스에 올리지 않고, 타입별 요약 노드(번들)와 타입 쌍별 요약 관계만 그린다.
//
// [왜 fcose 옵션 조정으로는 안 되나] fcose는 시간 상한이 없고 반복 횟수도 numIter와 무관하게
// max(노드 수×5, numIter)로 바닥이 정해진다(cose-base FDLayout.initSpringEmbedder) — 3천 노드면 최소 1만 5천 회라
// numIter를 낮춰도 줄지 않는다. quality:'draft'는 randomize:false와 함께 쓰면 fcose 내부에서 예외가 나고
// (spectral 결과 없이 relocateComponent 호출), randomize:true로 켜면 #508 대각선 붕괴 경로(spectral)를 다시 탄다.
// packComponents는 randomize:true에서만 동작한다. 즉 옵션만 낮춘 fcose로는 "상한"을 보장할 수 없다.
// [왜 expand-collapse도 안 쓰나] fcose를 빼고 자식을 바로 접어 봐도(3,071노드/5,086관계 측정) 접기만 3초였다 —
// expand-collapse는 자식을 하나씩 지우며 접힌 자식 컬렉션에 매번 합집합을 만들어(자식 수의 제곱) 느리고,
// 자식 관계 5천 개를 메타노드 사이 평행선으로 다시 걸어 그 뒤 검색 한 번의 다시 그리기에도 3초씩 걸렸다.
// 요약 노드는 O(노드+관계) 집계 한 번으로 캔버스에 타입 수만큼의 노드만 남겨, 그래프 모양과 무관하게 짧게 끝난다.
// 운영 신고(3천 노드)의 묶기 fcose가 39.6초였고 비용이 노드 수의 제곱에 가깝게 늘므로(위 평탄 측정 500→1,000노드
// 1.2→3.6초와 같은 경향) 500노드면 같은 모양의 그래프에서도 자식까지 배치하는 쪽이 약 1초 안팎일 것으로 추정한다
// (500노드 자체는 실측하지 않은 외삽값이다).
const GROUPED_FULL_LAYOUT_MAX_NODES = 500;

// 요약 노드끼리 원 위에서 떨어뜨릴 간격(px) — 34px 노드와 아래 라벨, 요약 관계 라벨이 서로 겹치지 않을 만큼.
const BUNDLE_RING_SPACING = 220;

// 요약 노드 배치 — 타입 수(보통 10개 미만)만큼의 노드를 원 위에 등간격으로 둔다(첫 타입이 12시 방향).
// 노드 수가 타입 수로 고정돼 힘 계산이 필요 없고, 결정적이라 매번 같은 자리에 나타난다.
// (6개 요약 노드에 fcose를 돌려 보니 한 직선 위에 늘어서는 #508 증상이 재현돼 쓰지 않는다.)
function bundleRingPositions(ids: string[]): Map<string, { x: number; y: number }> {
  const k = ids.length;
  const radius = k > 1 ? Math.max(BUNDLE_RING_SPACING / (2 * Math.sin(Math.PI / k)), BUNDLE_RING_SPACING * 0.75) : 0;
  return new Map(
    ids.map((id, i) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * i) / k;
      return [id, { x: radius * Math.cos(angle), y: radius * Math.sin(angle) }];
    }),
  );
}

// 요약 화면 요소 — 타입별 노드(라벨에 노드 수)와 타입 쌍별 관계 하나(라벨에 관계 타입과 개수).
// 같은 타입 안의 관계는 요약 노드의 자기 루프가 되므로 그리지 않는다.
function buildBundleSummary(nodes: GraphNode[], edges: GraphData['edges']) {
  const typeOf = new Map(nodes.map((n) => [n.key, n.type]));
  const counts = new Map<string, number>();
  for (const n of nodes) counts.set(n.type, (counts.get(n.type) ?? 0) + 1);
  const pairs = new Map<string, { source: string; target: string; count: number; relTypes: Set<string> }>();
  for (const e of edges) {
    const a = typeOf.get(e.subjectKey);
    const b = typeOf.get(e.objectKey);
    if (!a || !b || a === b) continue;
    // 방향은 첫 관계 기준으로 고정하고, 반대 방향 관계도 같은 쌍으로 센다(선 하나만 그린다).
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const pair = pairs.get(key) ?? { source: `grp:${a}`, target: `grp:${b}`, count: 0, relTypes: new Set<string>() };
    pair.count += 1;
    pair.relTypes.add(e.type);
    pairs.set(key, pair);
  }
  return {
    types: [...counts.entries()].map(([type, count]) => ({ type, count })),
    links: [...pairs.entries()].map(([key, p]) => ({
      id: `agg:${key}`,
      source: p.source,
      target: p.target,
      label: `${[...p.relTypes].join(', ')} (${p.count.toLocaleString()})`,
      // (WD-377) 묶기(compound) 화면의 합친 엣지와 같이 건수로 굵기를 정한다(스타일시트 edge[count])
      count: p.count,
    })),
  };
}

// 타입 묶기 메타노드(요약 노드·compound 부모 공통) 데이터 — 라벨은 「타입 (노드 수)」, 윤곽선 색은 data(type)으로 고른다(WD-377).
function groupNodeData(type: string, count: number, color: string) {
  return { id: `grp:${type}`, label: `${type} (${count.toLocaleString()})`, type, isGroup: true, color };
}

/** (WD-1282) 호버 강조가 붙이는 cytoscape 클래스 묶음 — 해제 지점(호버 mouseout·필터 반영)이 같은 문자열을 쓰도록 한곳에 둔다. */
const HOVER_CLASSES = `faded ${SPOTLIGHT}`;

/** (WD-1282) 호버 스포트라이트 — 노드의 닫힌 이웃(자신+인접 노드/엣지) 외 요소를 흐리게 하고 노드 자신을 강조한다. mouseover 와 필터 반영이 함께 쓴다. */
function applyHoverHighlight(node: cytoscape.NodeSingular): void {
  const cy = node.cy();
  cy.elements().difference(node.closedNeighborhood()).addClass('faded');
  node.addClass(SPOTLIGHT);
}

/** (WD-1826) 호버 강조를 모두 푼다 — mouseout·캔버스 벗어남·필터 반영이 함께 쓴다. */
function clearHoverHighlight(cy: cytoscape.Core): void {
  cy.elements(`.faded, .${SPOTLIGHT}`).removeClass(HOVER_CLASSES);
}

/**
 * (WD-1282) 평탄 모드 필터 반영 — 요소를 지우고 다시 만들지 않고 숨김 클래스만 바꾼다.
 * 노드는 보일 키 집합에 없으면 숨기고, 엣지는 양 끝 중 하나라도 숨으면 숨긴다(걸러진 쪽 관계가 허공에 남지 않게).
 * batch 로 묶어 요소마다 스타일 재계산이 일어나지 않게 한다. 되돌릴 때도 같은 함수로 클래스를 뗀다.
 */
function applyFlatFilter(cy: cytoscape.Core, visibleKeys: Set<string>): void {
  cy.batch(() => {
    cy.nodes().forEach((n) => {
      n.toggleClass(FILTERED_OUT, !visibleKeys.has(n.id()));
    });
    cy.edges().forEach((e) => {
      // 노드 id 는 key 와 같으므로 보일 키 집합으로 바로 판정한다(엣지마다 source()/target() 컬렉션을 만들지 않는다).
      e.toggleClass(FILTERED_OUT, !(visibleKeys.has(e.data('source')) && visibleKeys.has(e.data('target'))));
    });
    // (WD-1282) 요소를 다시 만들지 않으므로 이전 요소 교체가 자연스럽게 지워 주던 상태를 직접 정리한다.
    // - 호버 faded/spotlight: 숨은 노드는 mouseout 을 못 받아 흐림이 남을 수 있다.
    // - 숨은 채 선택(:selected) 유지: 다시 보일 때 선택된 채로 나타나는 것을 막는다(요소 재생성 시 선택이 풀리던 기존 동작과 동일).
    // 호버 노드가 아직 보이면 강조를 다시 건다 — 포인터는 그 자리에 있어 mouseout 이 오지 않으므로 지우기만 하면 강조가 사라진 채 남는다.
    const hovered = cy.nodes(`.${SPOTLIGHT}`).first();
    clearHoverHighlight(cy);
    if (hovered.nonempty() && !hovered.hasClass(FILTERED_OUT)) applyHoverHighlight(hovered);
    cy.$(':selected').filter(`.${FILTERED_OUT}`).unselect();
  });
}

// (WD-1687) 평탄 배치 워커 경로의 청크 크기. 요소 추가는 노드·엣지 각각 ELEMENT_ADD_CHUNK 개씩 태스크마다 숨긴 채(LAYOUT_PENDING) 넣고,
// 결과 적용 뒤 노드 REVEAL_CHUNK 개(그 노드끼리 잇는 엣지 포함)씩 프레임마다 드러낸다.
// 근거(이슈 WD-1687 시제품 측정, 200노드·300관계, CPU 4x, 운영 빌드): 지금(한 번에 추가·첫 그리기) 최장 작업 290~340ms →
// 드러내기만 25개씩 169~188ms(숨긴 500요소의 첫 스타일 계산 프레임 약 145ms 가 남음) → 추가 50 + 드러내기 25 는 62~86ms,
// 추가 100 + 드러내기 25 는 89~93ms. 그래서 추가와 드러내기를 함께 쪼개고 가장 짧았던 50·25 를 쓴다.
const ELEMENT_ADD_CHUNK = 50;
const REVEAL_CHUNK = 25;
// 화면 맞춤 여백(px) — 노드가 경계에 붙지 않게 주는 값. 배치 마감·크기 감지(리사이즈)·「전체 보기」가 모두 이 하나를 쓴다.
// (WD-1766) 왜 하나여야 하나: 크기 감지 맞춤과 배치 마감 맞춤은 어느 쪽이 마지막인지가 부하에 따라 바뀐다.
// 값이 다르면 처음 화면의 배율이 실행마다 달라지고, 「전체 보기」를 누르면 화면이 움직인다.
// 왜 48 인가: 왼쪽 아래 화면 조절 버튼(GraphViewportControls, bottom-3 left-3 + 32px 버튼)이 캔버스 가장자리에서 44px 까지 온다.
// 여백이 그보다 작으면 배치에 따라 노드가 버튼 밑에 들어간다(ontology-graph-viewport.spec.ts 가 이 관계를 단언한다).
const FIT_PADDING = 48;

/**
 * (WD-1687) 다음 프레임이 칠해질 틈을 준 뒤 fn 을 부른다 — scheduleDeferred 와 같은 setTimeout(0) → rAF → setTimeout(0) 순서.
 * 청크 사이에 입력 처리·그리기가 끼어들게 하는 것이 목적이다. 반환하는 함수로 아직 오지 않은 호출을 취소한다.
 */
function yieldFrame(fn: () => void): () => void {
  let raf = 0;
  let inner: ReturnType<typeof setTimeout> | undefined;
  const outer = setTimeout(() => {
    raf = requestAnimationFrame(() => {
      inner = setTimeout(fn, 0);
    });
  }, 0);
  return () => {
    clearTimeout(outer);
    cancelAnimationFrame(raf);
    clearTimeout(inner);
  };
}

/**
 * (WD-1687) 필터 fast path 에서 새로 보이게 된 노드(와 그 노드에 붙은 보이는 엣지)를 「배치 대기」로 숨긴다 —
 * 흩뿌림 좌표로 한 번 보였다가 옮겨지지 않고, 배치된 자리에 청크로 드러나게 한다(layoutVisiblePartially 의 드러내기).
 */
function hideForReveal(cy: cytoscape.Core, keys: string[]): void {
  cy.batch(() => {
    keys.forEach((key) => {
      const n = cy.getElementById(key);
      n.addClass(LAYOUT_PENDING);
      n.connectedEdges().not(`.${FILTERED_OUT}`).addClass(LAYOUT_PENDING);
    });
  });
}

/**
 * (WD-1698) 프레임 단계 실행기 — step(0), step(1)… 을 차례로 부르고, step 이 true(할 일이 남음)를 돌려주면 yieldFrame 으로
 * 프레임을 양보한 뒤 다음 단계를 부른다. false 면 같은 태스크에서 onDone, 던지면 onError 를 부른다.
 * yieldFirst 면 첫 단계도 한 프레임 뒤에 부른다. alive 가 false 를 돌려주면(cy 파기 등) 조용히 멈춘다.
 * 반환하는 함수로 남은 단계를 멈춘다(onDone·onError 를 부르지 않는다).
 * 왜 한 곳에: 청크 추가(평탄·묶기)·그룹별 접기·청크 드러내기가 같은 커서·취소·예외 처리를 되풀이하지 않게 한다.
 */
function runFrameSteps(
  step: (i: number) => boolean,
  onDone: () => void,
  onError: (e: unknown) => void,
  opts: { yieldFirst?: boolean; alive?: () => boolean } = {},
): () => void {
  let cancelled = false;
  let cancelNext: (() => void) | undefined;
  let i = 0;
  const run = () => {
    cancelNext = undefined;
    if (cancelled || (opts.alive && !opts.alive())) return;
    let more: boolean;
    try {
      more = step(i);
    } catch (e) {
      onError(e);
      return;
    }
    i += 1;
    if (more) {
      cancelNext = yieldFrame(run);
      return;
    }
    onDone();
  };
  if (opts.yieldFirst) cancelNext = yieldFrame(run);
  else run();
  return () => {
    cancelled = true;
    cancelNext?.();
  };
}

/** (WD-1698) 정의 목록을 ELEMENT_ADD_CHUNK 개씩 나눈다 — 청크 추가 경로(평탄·묶기)가 함께 쓴다. */
function chunkDefs(defs: cytoscape.ElementDefinition[]): cytoscape.ElementDefinition[][] {
  const chunks: cytoscape.ElementDefinition[][] = [];
  for (let i = 0; i < defs.length; i += ELEMENT_ADD_CHUNK) chunks.push(defs.slice(i, i + ELEMENT_ADD_CHUNK));
  return chunks;
}

/**
 * (WD-1687) 「배치 대기」(LAYOUT_PENDING)로 숨긴 노드 revealIds 를 REVEAL_CHUNK 개씩 프레임마다 드러낸다 — 양 끝이 모두 드러난
 * 대기 엣지도 함께 벗긴다. 시작 전에 노드 중심 범위로 대략 맞춰(청크가 이전 뷰포트에 그려졌다가 마지막 fit 에서 크게 튀지 않게),
 * 마지막 청크 뒤 남은 대기 요소를 벗기고 보일 요소 전체에 fit 한 다음 onDone 을 부른다. 예외는 onError 로 넘긴다.
 * (WD-1698) 워커 배치 결과 적용(layoutVisiblePartially)과 묶기 해제의 「배치 없이 드러내기만」 경로가 함께 쓴다.
 * 반환하는 함수로 남은 청크를 멈춘다(onDone 을 부르지 않는다).
 */
function revealPendingInChunks(
  cy: cytoscape.Core,
  revealIds: string[],
  onDone: () => void,
  onError: (e: unknown) => void,
): () => void {
  return runFrameSteps(
    (i) => {
      if (i === 0) {
        const bb = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
        cy.nodes().forEach((n) => {
          if (n.hasClass(FILTERED_OUT)) return;
          const p = n.position();
          bb.x1 = Math.min(bb.x1, p.x);
          bb.y1 = Math.min(bb.y1, p.y);
          bb.x2 = Math.max(bb.x2, p.x);
          bb.y2 = Math.max(bb.y2, p.y);
        });
        if (bb.x2 > bb.x1 && bb.y2 > bb.y1) {
          fitAboveSheet(cy, { ...bb, w: bb.x2 - bb.x1, h: bb.y2 - bb.y1 }, FIT_PADDING);
        }
      }
      const end = (i + 1) * REVEAL_CHUNK;
      // 청크 노드를 한 컬렉션으로 모아 한 번에 벗기고, 그 노드에 붙은 대기 엣지 중 양 끝이 모두 드러난 것만 벗긴다.
      const chunk = cy.collection();
      for (const id of revealIds.slice(i * REVEAL_CHUNK, end)) chunk.merge(cy.getElementById(id));
      cy.batch(() => {
        chunk.removeClass(LAYOUT_PENDING);
        chunk
          .connectedEdges(`.${LAYOUT_PENDING}`)
          .filter((e) => !e.source().hasClass(LAYOUT_PENDING) && !e.target().hasClass(LAYOUT_PENDING))
          .removeClass(LAYOUT_PENDING);
      });
      if (end < revealIds.length) return true;
      // 마지막 청크 — 남은 대기 요소(끝점이 대기였던 적 없는 엣지 등)를 벗기고, 보일 요소 전체에 맞춘 뒤 마감한다.
      // 마감(onDone)이 「배치 중…」·비동기 재그리기 표시를 내리고 중앙 이동을 하므로 반드시 이 fit 뒤에 부른다.
      cy.elements(`.${LAYOUT_PENDING}`).removeClass(LAYOUT_PENDING);
      fitVisibleWithoutNames(cy, FIT_PADDING, FILTERED_OUT);
      return false;
    },
    onDone,
    onError,
  );
}

/**
 * (WD-1282) 보이는(숨김 클래스 없는) 요소에만 평탄 레이아웃을 돌린다. 좌표 캐시에 있는 노드는 잠가 제자리에 두므로
 * 결과적으로 캐시에 없던 새 노드만 배치된다(#496 partial-layout). 끝나면 잠금을 풀고 보이는 노드 좌표를 캐시에 담아,
 * 다음 필터 변경이 "새로 나타난 노드 없음"을 정확히 판정해 fast path 를 타게 한다.
 * (#508) randomize:false라 spectral 초기 배치를 타지 않는다 — 복원한 기존 좌표(또는 흩뿌림 좌표)에서 힘-기반 리파인만 한다.
 * 평탄 모드(euler)는 4초 하드 캡이 있다. (WD-1686) client 가 있으면 계산을 Web Worker 에서 하고 결과를 preset 으로 적용하며,
 * 반환하는 함수로 취소할 수 있다(취소되면 결과를 버린다). client 가 없거나 워커가 실패하면 즉시 동기 실행한다.
 * (WD-1398) onStop — 배치가 끝난 뒤에 부를 일(중앙 이동 마감)을 넘긴다. layoutstop 이 즉시 오든 몇 프레임
 * 뒤에 오든 배치가 완전히 끝난 시점에 한 번 부른다.
 * (WD-1687) 워커 경로에서 「배치 대기」(LAYOUT_PENDING) 노드가 있으면 preset 은 화면 맞춤 없이 좌표만 적용하고(숨은 요소는
 * 경계 상자가 없어 fit 이 틀린다), 노드 REVEAL_CHUNK 개씩 프레임마다 드러낸 뒤 마지막에 보일 요소 전체에 fit 하고 마감한다.
 * 취소되면 남은 드러내기를 멈춘다 — 마감(좌표 캐시)을 하지 않으므로 드러나지 않은 노드가 캐시에 들어가지 않는다.
 */
function layoutVisiblePartially(
  cy: cytoscape.Core,
  cache: Map<string, { x: number; y: number }>,
  onStop: (() => void) | undefined,
  client: EulerLayoutClient | null,
  unlaid: Set<string>,
): () => void {
  // 배치가 끝났을 때(동기든 preset 적용이든) 공통으로 하는 마감 — 잠금 해제, 보이는 노드 좌표 캐시, onStop.
  let finalized = false;
  const finishLayout = () => {
    // 한 번만 마감한다 — 정상 종료(layoutstop)와 예외 뒤의 안전 마감이 겹쳐도 onStop(표시 내림·중앙 이동)이 두 번 불리지 않게.
    if (finalized) return;
    finalized = true;
    // (WD-1687) 안전망 — 예외로 일찍 마감해도 숨은 채 남는 요소가 없게 「배치 대기」를 모두 벗긴다(정상 종료면 이미 없다).
    cy.elements(`.${LAYOUT_PENDING}`).removeClass(LAYOUT_PENDING);
    // 배치가 끝났으니 "아직 배치되지 않은 채 캔버스에 있는 노드" 표식을 모두 지운다.
    unlaid.clear();
    cy.nodes().unlock();
    cy.nodes().not(`.${FILTERED_OUT}`).forEach((n) => {
      cache.set(n.id(), { x: n.position('x'), y: n.position('y') });
    });
    onStop?.();
  };
  // 기존 동기 경로 — client 가 없거나(워커 불가) 워커가 실패했을 때 쓴다.
  const runSync = () => {
    // (WD-1687) 동기 배치는 한 번에 그리므로 「배치 대기」로 숨긴 요소를 먼저 모두 드러낸다(워커 오류 뒤 대체 경로).
    cy.elements(`.${LAYOUT_PENDING}`).removeClass(LAYOUT_PENDING);
    cy.nodes().forEach((n) => {
      if (cache.has(n.id())) n.lock();
    });
    const layout = cy.elements().not(`.${FILTERED_OUT}`).layout({ ...EULER_LAYOUT, fit: false } as cytoscape.LayoutOptions);
    layout.one('layoutstop', () => {
      fitVisibleWithoutNames(cy, FIT_PADDING, FILTERED_OUT);
      finishLayout();
    });
    layout.run();
  };
  if (!client) {
    runSync();
    return () => {};
  }

  // 워커 경로 — 보이는 노드·엣지만 순수 데이터로 보내 계산하고, 결과는 한 태스크 안에서 preset 으로 적용한다.
  // 캐시 좌표가 있는 노드는 locked 로 보내 워커 안에서 고정한다(메인 cy 는 잠그지 않는다 — 결과에 없는 노드는 현재 좌표를 그대로 쓴다).
  let cancelled = false;
  // cytoscape 의 filter/map 콜백 타입은 느슨해서(SingularElementArgument) forEach 로 좁은 타입의 요소를 직접 모은다.
  const req: EulerLayoutRequest = { nodes: [], edges: [] };
  cy.nodes().forEach((n) => {
    if (n.hasClass(FILTERED_OUT)) return;
    req.nodes.push({
      id: n.id(),
      x: n.position('x'),
      y: n.position('y'),
      locked: cache.has(n.id()),
    });
  });
  cy.edges().forEach((e) => {
    if (e.hasClass(FILTERED_OUT)) return;
    req.edges.push({ source: e.source().id(), target: e.target().id() });
  });
  // (WD-1686 리뷰) 결과를 받기 전에 취소되면 이 노드들은 흩뿌림 좌표로 캔버스에 남는다. 다음 effect 의 좌표 캡처가 그 좌표를
  // 평탄 캐시에 담아 버리면 "새로 나타난 노드 없음"으로 판정돼 영영 배치되지 않으므로, 배치가 끝날 때까지 표식을 남겨 캡처에서 뺀다.
  req.nodes.forEach((n) => {
    if (!n.locked) unlaid.add(n.id);
  });
  let finished = false; // 워커 응답(성공·실패)을 받았는가 — 받은 뒤의 취소는 워커를 끊을 필요가 없다
  // (WD-1687) 예약된 다음 드러내기 청크의 취소 함수 — 취소 때 남은 청크를 멈춘다.
  let cancelReveal: (() => void) | undefined;
  // 결과·오류 콜백에서 예외가 나도(preset 적용·동기 대체 모두 실패 등) 「배치 중…」 표시가 영구히 남지 않게, 마감이 아직 안 됐으면
  // 마감(잠금 해제·표시 내림)하고 오류를 기록한다.
  const settleOnThrow = <A,>(fn: (arg: A) => void) => (arg: A) => {
    try {
      fn(arg);
    } catch (e) {
      finishLayout();
      // 처리되지 않은 Promise 거절로 번지지 않게 오류만 남긴다.
      console.error('[InstanceGraph] euler 배치 결과 처리 실패', e);
    }
  };
  client.run(req).then(
    settleOnThrow((res) => {
      finished = true;
      // 취소(필터 재변경·언마운트)된 요청의 결과는 버린다 — 낡은 좌표가 새 화면에 섞이지 않게 한다.
      if (cancelled) return;
      // preset 으로 좌표를 적용하고(화면 맞춤은 layoutstop 뒤 fitVisibleWithoutNames), 동기 경로와 똑같이 layoutstop 이 한 번 발생하게 한다.
      // 적용 도중 예외가 나면 「배치 중…」이 남지 않도록 동기 배치로 대체한다(layoutstop 이 오기 전에 던진 경우만 해당).
      let stopped = false;
      // (WD-1687) 숨긴 채 들어온 「배치 대기」 노드 — 있으면 preset 뒤 청크로 드러낸다(없으면 layoutstop 에서 바로 맞춘다).
      const revealIds: string[] = [];
      cy.nodes(`.${LAYOUT_PENDING}`).forEach((n) => {
        revealIds.push(n.id());
      });
      const reveal = revealIds.length > 0;
      try {
        const layout = cy
          .elements()
          .not(`.${FILTERED_OUT}`)
          .layout({
            name: 'preset',
            positions: (n: cytoscape.NodeSingular) =>
              res.positions[n.id()] ?? {
                x: n.position('x'),
                y: n.position('y'),
              },
            animate: false,
            // 화면 맞춤은 layoutstop 뒤에 따로 한다 — 숨은 요소는 경계 상자가 없고(WD-1687), 레이아웃의 fit 은 상세 시트가 가린 높이를 모른다(WD-1763).
            fit: false,
          } as cytoscape.LayoutOptions);
        layout.one('layoutstop', () => {
          stopped = true;
          if (!reveal) {
            fitVisibleWithoutNames(cy, FIT_PADDING, FILTERED_OUT);
            finishLayout();
            return;
          }
          // (WD-1687) 숨긴 「배치 대기」 노드를 청크로 드러내고 마지막 fit 뒤 마감한다(revealPendingInChunks). 실패는 마감·오류 기록.
          cancelReveal = revealPendingInChunks(cy, revealIds, finishLayout, (e) => {
            finishLayout();
            console.error('[InstanceGraph] euler 배치 결과 처리 실패', e);
          });
        });
        layout.run();
      } catch (e) {
        if (!stopped) runSync();
        else throw e;
      }
    }),
    settleOnThrow(() => {
      finished = true;
      // 워커 오류 — 취소가 아니면 기존 동기 배치로 대체한다.
      if (cancelled) return;
      runSync();
    }),
  );
  return () => {
    if (cancelled) return;
    cancelled = true;
    // (WD-1687) 드러내기 중이면 남은 청크를 멈춘다.
    cancelReveal?.();
    // 아직 결과가 오지 않았다면 워커가 버려질 계산을 끝까지(최대 4초) 돌며 뒤 요청을 막지 않게 워커를 끊는다(다음 run 때 새로 만든다).
    if (!finished) client.abort();
  };
}

/**
 * (WD-1698 리뷰 후속) 좌표 캐시 값을 요소 정의에 넘길 새 객체로 복사한다. cytoscape 는 정의의 position 객체를 노드 좌표로
 * 그대로 쥐고 끌기·배치 때 고쳐 쓰므로, 캐시 객체를 넘기면 캐시가 캡처 없이 바뀐다(묶기 배치가 평탄 캐시를 덮는 등). 없으면 undefined.
 */
function copyPosition(p: { x: number; y: number } | undefined): { x: number; y: number } | undefined {
  return p ? { x: p.x, y: p.y } : undefined;
}

// 캔버스에 보이는 실제 노드 좌표를 캐시에 담는다(묶기 부모 grp:* 자체는 제외).
// 접힌 메타노드의 자식은 그래프에서 빠져 collapsedChildren에 보관되고 좌표는 접기 직전 값 그대로다 —
// 접은 뒤 메타노드가 움직였다면(드래그) 그 이동량만큼 자식 좌표도 옮겨 담아야 다시 그릴 때 그 자리를
// 지킨다(expand-collapse가 펼칠 때 쓰는 보정과 동일: 현재 위치 - position-before-collapse).
// (WD-1698) includePending — 묶기 마감처럼 배치가 끝났지만 아직 「배치 대기」로 숨겨 둔 노드도 담을 때 켠다.
function captureCanvasPositions(
  nodes: cytoscape.NodeCollection,
  cache: Map<string, { x: number; y: number }>,
  skip?: ReadonlySet<string>,
  includePending = false,
) {
  nodes.forEach((n) => {
    // (WD-1686) 워커 배치가 끝나기 전에 취소돼 아직 배치되지 않은 노드는 흩뿌림 좌표라 캐시에 담지 않는다.
    if (skip?.has(n.id())) return;
    // (WD-1687) 아직 드러나지 않은 「배치 대기」 노드도 담지 않는다 — 다음 배치가 다시 맡는다.
    if (!includePending && n.hasClass(LAYOUT_PENDING)) return;
    // (WD-1282) 필터로 숨은 노드는 건너뛴다 — 숨은 동안의 좌표는 레이아웃 전의 흩뿌림 값일 수 있어 캐시를 더럽히면 안 된다.
    // 캐시에서 지우지는 않는다(다시 보일 때 예전 좌표로 돌아와야 한다).
    if (n.hasClass(FILTERED_OUT)) return;
    if (!n.data('isGroup')) {
      cache.set(n.id(), { x: n.position('x'), y: n.position('y') });
      return;
    }
    const before = n.data('position-before-collapse') as { x: number; y: number } | null | undefined;
    const children = n.data('collapsedChildren') as cytoscape.Collection | null | undefined;
    if (!before || !children) return;
    const dx = n.position('x') - before.x;
    const dy = n.position('y') - before.y;
    children.nodes().forEach((c) => {
      cache.set(c.id(), { x: c.position('x') + dx, y: c.position('y') + dy });
    });
  });
}

// cytoscape 컬렉션의 compound 경계 갱신 메서드 — 공식 타입에 없어 한 번만 선언하고 단언해 쓴다.
type CompoundBoundsCollection = { updateCompoundBounds(force?: boolean): void };

// 접기 공통 준비 — expand-collapse로 접기 직전에 compound 부모의 위치·크기를 자식 기준으로 갱신한다. cytoscape는 부모 좌표를
// 그리기 단계에서 늦게 계산하므로, 레이아웃 없이 요소를 넣자마자 접으면 부모가 아직 (0,0)이라
// 메타노드가 전부 원점에 겹친다(접기는 그 부모 좌표를 메타노드 자리로 쓴다). 접는 동안에는 BULK_COLLAPSE_SCRATCH 를 켜
// 단일 토글 리스너(관계 합치기·되돌리기)를 건너뛴다 — 관계 합치기는 호출자가 모든 접기 뒤 한 번만 한다.
// 묶기 즉시 경로(collapseAllGroups — collapseAll 한 번)와 그룹별 마감(collapseGroupWhileHidden)이 함께 쓴다.
function collapseBundled(cy: cytoscape.Core, bounds: cytoscape.NodeCollection, collapse: () => void) {
  (bounds as unknown as CompoundBoundsCollection).updateCompoundBounds(true);
  cy.scratch(BULK_COLLAPSE_SCRATCH, true);
  try {
    collapse();
  } finally {
    cy.scratch(BULK_COLLAPSE_SCRATCH, false);
  }
}

// 모든 타입 부모를 한 번에 접고 관계를 합친다(묶기 즉시 경로 — 배치 없이 좌표만 복원한 화면).
// collapseAll 한 번으로 접는다 — 플러그인이 접기 호출마다 전체 스타일을 갱신하므로 그룹별로 나눠 부르면 그 비용이 그룹 수만큼 든다.
function collapseAllGroups(cy: cytoscape.Core, api: ExpandCollapseApi | null) {
  if (!api) return;
  collapseBundled(cy, cy.nodes(), () => api.collapseAll());
  mergeCollapsedEdges(cy);
}

/**
 * (WD-1698) 묶기 마감의 그룹 하나 접기 — 「배치 대기」(LAYOUT_PENDING, display:none)로 숨겨 둔 그룹 부모·자식·자식에 붙은 엣지의
 * 숨김을 풀고 같은 태스크에서 곧바로 접은 뒤, 접힌 메타노드를 다시 숨긴다. 같은 태스크라 펼친 자식이 한 프레임도 칠해지지 않고,
 * 메타노드는 모든 그룹을 접은 마지막 단계에서 한꺼번에 드러난다(접히는 도중 일부만 보이지 않게).
 * 숨김을 먼저 푸는 이유: 접기는 부모의 경계(자식 경계로 계산)를 메타노드 자리로 쓰는데, display:none 자식은 경계 계산에서 빠진다.
 * 접힌 자식(collapsedChildren)·자식 엣지에는 숨김 클래스가 남지 않아 나중에 번들을 펼쳐도 보인다.
 * 관계 합치기(mergeCollapsedEdges)는 collapseAllGroups 와 같이 모든 그룹을 접은 뒤 한 번만 한다(BULK_COLLAPSE_SCRATCH).
 */
function collapseGroupWhileHidden(cy: cytoscape.Core, api: ExpandCollapseApi, group: cytoscape.NodeSingular) {
  const kids = group.descendants();
  group.union(kids).union(kids.connectedEdges()).removeClass(LAYOUT_PENDING);
  collapseBundled(cy, group, () => api.collapse(group));
  group.addClass(LAYOUT_PENDING);
}

// (WD-377) 접은 뒤 같은 (출발 메타노드, 관계 이름, 도착 메타노드) 엣지를 한 줄로 합친다.
// expand-collapse 는 접힌 자식의 엣지를 하나씩 메타노드에 다시 이어 그려, 타입 쌍 사이에 같은 관계 곡선이 수십 가닥
// 부채꼴로 퍼지고 관계 이름이 수십 번 겹쳐 찍혔다(밀집을 줄이려는 묶기의 목적과 반대). 한 가닥만 남기고 라벨에
// 건수를 붙이며(요약 화면의 「관계 (N)」 형식과 같게), 굵기는 count 로 키운다(스타일시트 edge[count]).
// 합쳐 뺀 엣지는 지우지 않고 남긴 엣지의 mergedEdges 에 보관한다 — 메타노드 하나를 펼치면(확장 큐)
// unmergeAllEdges 가 되살려, 펼친 자식마다 원래 관계가 다시 이어진다(플러그인 repairEdges 는 메타 엣지만 옮긴다).
// 플러그인 내장 groupEdgesOfSameTypeOnCollapse 는 건수 라벨이 없고, 노드를 펼칠 때 되살리지도 않아 쓰지 않는다.
function mergeCollapsedEdges(cy: cytoscape.Core) {
  const groups = new Map<string, cytoscape.EdgeCollection>();
  cy.edges().forEach((e) => {
    const key = `${e.source().id()}\u0000${e.data('label')}\u0000${e.target().id()}`;
    // merge 는 제자리에 더해 그룹이 커져도 매번 새 컬렉션을 만들지 않는다
    const group = groups.get(key);
    if (group) group.merge(e);
    else groups.set(key, cy.collection().merge(e));
  });
  cy.batch(() => {
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const keep = group.first();
      keep.data({
        baseLabel: keep.data('label'),
        label: `${keep.data('label')} (${group.length.toLocaleString()})`,
        count: group.length,
        mergedEdges: group.difference(keep).remove(),
      });
    }
  });
}

// 합친 엣지를 모두 원래 엣지들로 되돌린다(mergeCollapsedEdges 의 반대). 메타노드 하나를 펼치거나 접기 직전에 부른다 —
// 보관한 엣지의 양 끝은 합칠 당시의 노드라, 그 노드가 접히거나 펼쳐진 뒤에는 되살릴 수 없기 때문이다.
function unmergeAllEdges(cy: cytoscape.Core) {
  cy.batch(() => {
    cy.edges('[count > 1]').forEach((e) => {
      (e.data('mergedEdges') as cytoscape.Collection | undefined)?.restore();
      e.data({
        label: e.data('baseLabel'),
        count: undefined,
        baseLabel: undefined,
        mergedEdges: undefined,
      });
    });
  });
}

// collapseAll 이 메타노드마다 접기 이벤트를 쏘는 동안에는 이벤트로 되돌리고 합치지 않는다 — 다 접은 뒤 한 번만 합친다.
const BULK_COLLAPSE_SCRATCH = '_wd377BulkCollapse';

// 캐시된 좌표가 없는(=새로 나타난) 노드의 힘-기반 리파인 시작점 — 원점 근처에 겹쳐 놓으면
// 대칭을 못 깨고 뭉칠 수 있어, 노드 수에 비례해 넓게 흩뿌린다. 위 0.99처럼 euler의 겹침 가드만으로도
// 동작은 하지만, 시작점이 흩어져 있을수록 4초 캡 안에서 더 잘 수렴한다.
function randomScatterPosition(nodeCount: number): { x: number; y: number } {
  const spread = 120 * Math.sqrt(Math.max(nodeCount, 1));
  return {
    x: (Math.random() - 0.5) * spread,
    y: (Math.random() - 0.5) * spread,
  };
}

// 인스턴스 그래프 캔버스 — 개체·관계를 Cytoscape.js(Canvas)로 렌더링하며, 레이아웃은 모드에 따라
// 평탄 모드는 euler·묶기 모드는 fcose를 쓴다(선택 근거는 groupedLayoutOptions.ts 의 FCOSE_GROUPED_LAYOUT_OPTIONS 주석 참고). 단 (WD-378) 묶기 모드에서
// 노드가 GROUPED_FULL_LAYOUT_MAX_NODES를 넘으면 자식 없이 타입별 요약 노드만 원 위에 그린다.
// activeTypes(null이면 전체, 빈 Set이면 0개 선택)·search(이름 부분일치, 대소문자 무시)로 필터링하며, 노드 tap 시 상세 드로어 오픈을 위임한다.
// 캔버스는 DOM 노드가 없으므로 테스트/디버그를 위해 컨테이너에 data-node-count를 노출하고, dev에서 cy 인스턴스를 window에 싣는다.
export default function InstanceGraph(props: Props) {
  const { graph, activeTypes, search, onNodeSelect, selectedKey, detailPanelId, focusKey, focusSeq = 0, grouped, palette, onResetTypes, resetFocusRef, onOpenModel } = props;
  // (WD-1282) 캔버스 갱신은 입력 커밋 뒤로 미룬다. discrete 입력(키 입력·칩 클릭)이 일으킨 커밋의 effect 는 paint 전에
  // 동기로 비워져 입력 직후 프레임을 cytoscape 필터 작업이 막는다. 지연값의 커밋은 non-discrete lane 이라 paint 뒤에 돈다.
  // 검색 입력값·칩 pressed 상태는 부모가 props 원본으로 즉시 그리므로 여기서는 캔버스·0건 안내만 지연값을 쓴다.
  const deferredSearch = useDeferredValue(search);
  const deferredActiveTypes = useDeferredValue(activeTypes);
  // 검색어 앞뒤 공백을 한 번만 걷어 필터·0건 안내가 같이 쓴다(WD-1127)
  const q = deferredSearch.trim();
  // 「검색 초기화」 콜백과 초점 ref 는 타입상 짝이라 갈라 넘기지 않고 한 객체로 묶는다(WD-1127)
  const resetProps: SearchResetProps = props.onResetSearch
    ? { onResetSearch: props.onResetSearch, resetFocusRef: props.resetFocusRef }
    : {};
  const { resolvedTheme } = useTheme();
  // (#507) 실제 페이지 배경(--background)을 읽어 엣지 라벨 배경(text-background-color)에 반영 —
  // 테마 컬러(indigo/ocean/sunset)마다 다른 실제 배경과 리터럴 크롬 색이 어긋나던 문제 수정.
  const canvasBackground = useCanvasBackground();
  const containerRef = useRef<HTMLDivElement>(null);
  // (WD-1826) 배율 1 미만에서 이름을 화면 고정 px 로 그리는 이름 층과 그 canvas.
  const nameCanvasRef = useRef<HTMLCanvasElement>(null);
  const nameOverlayRef = useRef<NameOverlay | null>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);
  const expandCollapseRef = useRef<ExpandCollapseApi | null>(null); // 타입 묶기 API
  // tap 핸들러가 최신 콜백·노드맵을 참조하도록 ref로 보관(핸들러는 mount 시 1회만 바인딩).
  const onSelectRef = useRef(onNodeSelect);
  const nodeMapRef = useRef<Map<string, GraphNode>>(new Map());
  // 생성 effect(mount 1회)가 최초 스타일시트를 만들 때만 쓰는 팔레트 참조 — 이후 팔레트가 바뀌면
  // 아래 테마/팔레트 effect가 스타일시트를 통째로 다시 적용하므로 stale해질 여지가 없다.
  const paletteRef = useRef(palette);
  // (#496) 노드 id → 마지막 캔버스 좌표 캐시. 검색/타입 필터로 요소를 지웠다 다시 그릴 때
  // 이 좌표를 복원해, 사용자가 드래그로 옮긴 위치가 필터 조작만으로 초기화되지 않게 한다.
  const positionsRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  // 직전 렌더의 graph 참조 — 참조가 바뀌면(온톨로지 전환 등 실제 새 데이터셋 로드) "완전히 새로운
  // 그래프"로 간주해 좌표 캐시를 비우고 전체를 새로 배치한다. 참조가 그대로면(검색/타입 필터/
  // 묶기 토글 등 파생 상태만 바뀐 경우) 기존 좌표를 유지한다.
  const prevGraphRef = useRef<GraphData | null>(null);
  // (WD-378) 묶기 모드 전용 좌표 캐시 — 묶기 레이아웃이 타입별로 모아 둔 자식 노드 좌표.
  // 평탄 캐시(positionsRef)와 분리하는 이유: ① 묶기 중 검색/필터가 바뀌어도 레이아웃을 다시 돌리지 않고
  // 이 좌표로 복원해야 타입 박스가 다시 섞이지 않는다(평탄 좌표로 복원하면 타입이 뒤섞여 메타노드가 겹친다).
  // ② 묶기를 끄면 예전처럼 묶기 전 평탄 배치로 돌아가야 하므로, 평탄 캐시를 묶기 좌표로 덮어쓰면 안 된다.
  const groupedPositionsRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  // 캔버스에 "실제로" 그려져 있는 그래프·모드. 묶기 재배치는 프레임을 양보한 뒤 실행되므로(아래 effect),
  // 예약이 취소되면 React 상태(grouped)와 캔버스가 어긋난다. 좌표 캡처는 반드시 캔버스 기준으로 해야
  // 평탄 좌표가 묶기 캐시로(또는 그 반대로) 새어 들어가지 않는다.
  const canvasGraphRef = useRef<GraphData | null>(null);
  const canvasGroupedRef = useRef(false);
  // 캔버스의 묶기 화면이 요약 노드 화면(큰 그래프, GROUPED_FULL_LAYOUT_MAX_NODES 주석)인지. 요약 화면에는 자식이
  // 없으므로 좌표 캐시도 요약 노드(grp:<타입>) 단위로 따로 둔다 — 드래그로 옮긴 요약 노드 자리를 필터 변경에도 지킨다.
  const canvasSummaryRef = useRef(false);
  // (WD-1282) 캔버스 요소를 만들 때 쓴 팔레트 — 팔레트가 바뀌면 노드 색(data.color)을 다시 칠해야 하므로 fast path 를 못 탄다.
  const canvasPaletteRef = useRef<TypePalette | null>(null);
  // (WD-1282) cy 가 막 만들어져 아직 한 번도 화면을 맞추지 않았는지 — 개발 StrictMode 재마운트처럼 캐시 좌표는 다 있는데
  // cy 만 새것인 경우 배치(=화면 맞춤)가 생략되면 캔버스가 프레임 없이 뜨므로, 이 표식이 있으면 한 번은 배치·맞춤을 한다.
  const cyFreshRef = useRef(true);
  const bundlePositionsRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  // (WD-378) 묶기 레이아웃 진행 표시 — 묶기 배치는 메인 스레드를 동기로 점유하므로, 시작 전에 프레임을 양보해
  // 이 표시를 먼저 그린 뒤 배치한다(그렇지 않으면 탭이 멈춘 채 아무 안내도 없다).
  const [layingOut, setLayingOut] = useState(false);
  // (WD-1696) 화면 조절 버튼 묶음에 넘길 cy — cyRef 는 바뀌어도 다시 그리지 않으므로, 버튼이 생성·파기를 알 수 있게 상태로도 둔다.
  const [cyInstance, setCyInstance] = useState<cytoscape.Core | null>(null);
  // (WD-1696) 키보드 이동·확대를 받아도 되는지 — 그래프가 그려져 있고(빈/0건 안내 아님) 「배치 중…」이 아닐 때만 true.
  // keydown 리스너는 마운트 때 한 번만 달고 이 ref 로 최신 상태를 읽는다(상태가 바뀔 때마다 리스너를 다시 달지 않으려는 것).
  const viewportKeysEnabledRef = useRef(false);

  // (WD-1398) 서랍 상태 → 캔버스 선택 동기화용 값 ref — effect 밖(renderElements 끝)에서도 최신 값을
  // 읽어야 하므로 ref 로 두고, 확정된 커밋의 값으로 갱신한다(아래 useLayoutEffect — 지적 5).
  const selectedKeyRef = useRef(selectedKey);
  const focusSeqRef = useRef(focusSeq);
  const focusKeyRef = useRef(focusKey);
  // (WD-1748) 지연된 검색·필터가 아직 캔버스에 닿지 않았는지 — 이때 끝난 배치는 옛 필터의 것이라 이동 대기를 버리는 근거가 못 된다.
  const filterStaleRef = useRef(false);
  // (WD-1398 지적 4) syncCanvasSelection 이 만드는 select/unselect 이벤트인지 가려낸다 — 캔버스 자체
  // 선택 리스너가 자기가 만든 이벤트에 다시 반응하면 재귀로 되풀이된다.
  const syncingSelectionRef = useRef(false);
  // 중앙 이동을 아직 못한 이동의 focusSeq — 요소가 아직 안 그려져 대기를 유지한 이동이면 그 순번,
  // 대기 중인 이동이 없으면 -1. 중앙으로 옮겼거나, 순번 없이 선택만 바뀌면(서랍 닫힘·캔버스 탭) -1로 되돌린다.
  const pendingCenterSeqRef = useRef(-1);
  // 직전에 "이동"으로 본 focusSeq — 캔버스 탭·서랍 닫기는 순번을 바꾸지 않으므로 이 값 비교로 가른다.
  // (WD-1398 지적 3) 마운트 시점의 focusSeq 로 시작한다 — 0으로 시작하면 그래프 탭을 떠났다가
  // 돌아와 InstanceGraph 가 재마운트될 때 focusSeq(부모 상태에 남아 있음)와 달라 첫 effect 를
  // "이동"으로 오인해, 화면 맞춤(fit)을 덮고 옛 노드로 확대해 버린다.
  const prevFocusSeqRef = useRef(focusSeq);
  // (WD-1398 지적 1) 묶기·평탄(WD-1685) 배치는 rAF·setTimeout 뒤에 도착하는 비동기 재그리기다 — 그동안 선택 effect 는
  // 중앙 이동을 미루고, 배치 끝(layoutstop)에서 접기·fit 이후 중앙으로 옮기게 한다.
  const asyncRedrawRef = useRef(false);
  // (WD-1686) 평탄 euler 배치를 계산하는 워커 클라이언트 — 마운트 때 한 번 만들어 재사용한다(Worker 불가면 null → 동기 배치).
  const eulerClientRef = useRef<EulerLayoutClient | null>(null);
  // (WD-1686) 평탄 워커 결과를 받기 전에 취소돼 흩뿌림 좌표로 남은 노드 id — 좌표 캡처가 캐시를 더럽히지 않게 건너뛴다(layoutVisiblePartially 주석).
  const unlaidFlatRef = useRef<Set<string>>(new Set());
  // (WD-1698 리뷰 후속) 묶기 배치가 끝나기 전의 노드 id — 평탄 표식과 나눠 둔다. 하나를 함께 쓰면 묶기 배치를 마치기 전에 취소(재토글·필터
  // 변경·워커 실패)했을 때 남은 id 를 평탄 화면의 좌표 캡처도 건너뛰어, 평탄 화면에서 끌어 둔 위치가 다음 다시 그리기에서 사라진다.
  // 각 표식은 그 화면 종류의 캐시를 캡처할 때만 쓰고, 그 화면의 배치가 끝날 때만 지운다(묶기는 finishGrouped, 평탄은 layoutVisiblePartially).
  const unlaidGroupedRef = useRef<Set<string>>(new Set());
  // (WD-1398 지적 5) 렌더 본문에서 ref 에 값을 넣으면 렌더가 중간에 어긋나는(StrictMode 이중 렌더·중단) 경우
  // 화면에 그려지지 않은 값이 ref 에 남을 수 있다 — useLayoutEffect 에서 갱신해 항상 확정된 커밋의 값을 쓴다.
  // 레이아웃 이펙트는 어떤 패시브 이펙트보다 먼저 도착하므로, 아래 선택·배치 이펙트가 읽을 때는 이미 최신이다.
  useLayoutEffect(() => {
    selectedKeyRef.current = selectedKey;
    focusSeqRef.current = focusSeq;
    focusKeyRef.current = focusKey;
  }, [selectedKey, focusKey, focusSeq]);

  // 서랍이 보여 주는 노드(selectedKey)를 캔버스 선택의 단일 원본으로 맞춘다.
  // 1) 대상이 없으면 선택을 모두 푼다(서랍 닫힘) 2) 아직 안 그려졌으면 선택만 미루고(중앙 이동은
  // consumePendingCenter 가 재그리기 끝에서 마감) 3) 그려졌으면 선택한다 — 중앙 이동은 이 함수가
  // 담당하지 않는다(WD-1398 지적 1: 배치(layout) 전에 옮기면 euler·fcose 와 fit 이 덮어버린다).
  // getElementById는 셀렉터 파싱이 없어 콜론(:) 포함 키도 안전하다(cy.$('#..')는 이스케이프 필요).
  const syncCanvasSelection = () => {
    const cy = cyRef.current;
    if (!cy) return;
    syncingSelectionRef.current = true;
    try {
      const key = selectedKeyRef.current;
      if (!key) {
        // (WD-1748) 중앙 이동 대기는 여기서 비우지 않는다 — focusKey 이동은 선택이 빈 채로 기다린다.
        // 서랍 닫힘은 순번 없이 선택만 바뀐 것이라 선택 effect 가 이미 비운다.
        cy.$(':selected').unselect();
        return;
      }
      const node = cy.getElementById(key);
      // (WD-1282) 평탄 화면은 전체 그래프를 올리고 필터로 숨긴다 — 없거나 숨은 노드는 선택할 수 없다.
      if (node.empty() || node.hasClass(FILTERED_OUT)) {
        // 서랍 노드가 캔버스에 없으면(숨은 대상·아직 안 그려진 요소) 선택할 수 없다 — 남은 선택을
        // 비워 서랍과 어긋나게 두지 않는다. 요소가 다시 보이면 재그리기 끝의 재시도가 다시 맞춘다
        // (중앙 이동 대기(pendingCenterSeqRef)는 살려야 "다시 보일 때 옮긴다"가 유지된다).
        cy.$(':selected').unselect();
        return;
      }
      // 불변식은 "캔버스 선택 == {selectedKey}" — 선택 가드를 두면 시프트-박스 선택 등으로 남은 노드가
      // 그대로 남아 서랍과 어긋난다. 옛 코드처럼 무조건 교체하고, 선택 리스너는 위 표시로 건너뛴다.
      cy.$(':selected').unselect();
      node.select();
    } finally {
      syncingSelectionRef.current = false;
    }
  };

  // 대기 중인 중앙 이동을 마감한다 — 배치가 있으면 그 끝(layoutstop)에서, 없으면 요소를 그린 직후에 부른다.
  // dropIfEmpty: 재그리기 끝에서 부를 때 true — 지금 그릴 수 없는 대상이면 대기를 버린다(WD-1398 지적 2:
  // 이동 뒤 첫 재그리기에서만 대기를 존중해, 나중의 무관한 재그리기(검색 글자·필터 토글)에서 갑자기
  // 그 노드로 이동·확대하지 않는다). 선택 effect 에서 부를 때는 false — 아직 한 번도 재그리기가 없어
  // "첫 재그리기"를 기다리는 상태라 대기를 유지한다(숨은 대상 이동 → 다시 보이면 그때 옮긴다).
  // (WD-1748) 필터를 풀며 이동을 건 직후 옛 필터의 배치가 끝난 것이면 버리지 않는다 — 곧 풀린 필터의 재그리기가 온다.
  const consumePendingCenter = (dropIfEmpty: boolean) => {
    if (pendingCenterSeqRef.current !== focusSeqRef.current) return; // 대기 중인 이동 없음
    const cy = cyRef.current;
    // (WD-1748) 이동 순번이 가리키는 노드 — focusKey 가 없으면 서랍 노드를 옮긴다(선택 맞추기는 늘 selectedKey).
    const key = focusKeyRef.current ?? selectedKeyRef.current;
    const node = cy && key ? cy.getElementById(key) : null;
    // 필터로 숨은 노드는 화면에 없으므로 중앙으로 옮길 수 없다 — 이 경로의 재그리기가 "첫 재그리기"다.
    if (!cy || !node || node.empty() || node.hasClass(FILTERED_OUT)) {
      if (dropIfEmpty && !filterStaleRef.current) pendingCenterSeqRef.current = -1;
      return;
    }
    cy.stop(true); // 앞선 이동이 남아 있으면 두 애니메이션이 화면 위치를 다툰다
    const zoom = Math.max(cy.zoom(), 1);
    const covered = sheetCoveredHeight(containerRef.current);
    if (covered > 0) {
      // (WD-1763) 상세가 아래 시트면 시트에 가리지 않은 위쪽의 가운데로 옮긴다 — 캔버스 한가운데는 시트 뒤다.
      const { x, y } = node.position();
      const pan = { x: cy.width() / 2 - x * zoom, y: (cy.height() - covered) / 2 - y * zoom };
      cy.animate({ zoom, pan }, { duration: 300 });
    } else {
      cy.animate({ center: { eles: node }, zoom }, { duration: 300 });
    }
    pendingCenterSeqRef.current = -1;
  };
  // 이 함수는 ref 만 읽으므로 값이 늘 최신이다 — effect 와 renderElements() 는 자신이 만든 닫힘으로
  // 불러도 결과가 같아, 같은 함수를 가리키는 ref 를 따로 둘 필요가 없다(WD-1398).

  // 타입 토글·검색 필터 적용(activeTypes 가 null 이면 전체 표시, 빈 Set 이면 아무것도 표시하지 않음 — WD-1641).
  // (WD-1127) searchHasMatch — 검색어가 타입 필터와 무관하게 전체 노드 중 하나라도 맞는지(검색어가 비면 true).
  // 같은 부분일치 판정을 한 번만 돌려 얻는다: 검색어가 맞는 노드가 있는데 타입 필터가 숨겨 0건이 된 경우
  // 검색어를 탓하면 안 되므로(오해 유발) 0건 안내 갈래를 이걸로 가른다.
  const { filteredNodes, filteredEdges, searchHasMatch } = useMemo(() => {
    const matchesName = createNameMatcher(q); // (WD-1748) 「숨겨진 노드」 안내와 같은 판정
    let hasMatch = q === '';
    // 노드 필터 → 양끝 생존 엣지만 유지하는 공용 규칙은 filterGraphByNode에 있다(OntologyPage의
    // 온톨로지 스코프 필터와 동일한 패턴을 여기서도 재사용).
    const { nodes, edges } = filterGraphByNode(graph, (n) => {
      const nameMatches = matchesName(n.name);
      if (nameMatches) hasMatch = true;
      return (deferredActiveTypes === null || deferredActiveTypes.has(n.type)) && nameMatches;
    });
    return {
      filteredNodes: nodes,
      filteredEdges: edges,
      searchHasMatch: hasMatch,
    };
  }, [graph, deferredActiveTypes, q]);

  // (WD-1682) 이름 검색·타입 필터로 결과가 바뀌면 요약(노드·관계 수)을 스크린리더에 한 번 안내한다 —
  // 화면(개수·목록)만 바뀌어 낭독되지 않던 문제. 이름 검색·타입 필터·그래프 데이터가 filteredNodes/
  // filteredEdges 로 모이는 단일 지점이라 어디서 바뀌어도 이 안내 영역 한 곳에서 대응한다(WD-1660 패턴의
  // 문구·DelayedStatus 구성 — 스킵 방식은 아래 참조 비교로 다르다).
  // - 0건(그래프는 있는데 결과 0)은 오버레이(검색 0건·타입 필터 0건)가 자기 status 로 안내하므로 여기서
  //   문구를 비운다 — 같은 polite 안내가 두 영역에서 겹쳐 낭독되기 때문이다.
  // - seq 는 DelayedStatus 의 announceKey 라서 문구가 같아도(칩 끈다/켜기 반복) 새 노드로 갈아껴 다시 낭독된다.
  const [resultAnnouncement, setResultAnnouncement] = useState({ text: '', seq: 0 });
  // 마지막으로 판정한 요약 키·graph 참조 — 안내를 «값이 바뀔 때»로 제한하는 판정값(ModelOutline의 이전 값
  // 비교와 같은 방식 — 한 번만 소비하는 skip ref 를 쓰면 개발 StrictMode(main.tsx)의 effect 마운트→정리→
  // 재실행에서 두 번째 실행이 스킵을 통과해 마운트 직후 「전체 — …」를 낭독한다. SchemaGraph WD-1660 은
  // render 중 값 비교라 디바운스 effect 인 여기와 형태가 다르다).
  // - 판정값은 컴포넌트 로컬 ref 가 아니라 instance-graph-announce 모듈 스코프다 — OntologyPage 는
  //   온톨로지 전환(캐시 미스) 시 로딩 중 이 컴포넌트를 unmount 했다가 새 그래프와 함께 재마운트 하는데,
  //   로컬 ref 는 재마운트마다 리셋되어 첫 실행이 «마운트 첫 실행» 스킵을 타고 완전히 다른 그래프도
  //   안내하지 않는다(warm 전환만 안내되는 캐시 유무 갈림). 모듈 스코프인 까닭·동시 두 인스턴스가 없다는
  //   근거는 해당 모듈 머리 주석(instance-graph-announce.ts)에 적었다.
  // - 판정 이력이 없는 첫 마운트(앱 첫 진입)는 기록만 하고 안내하지 않으며, 같은 값의 재실행(StrictMode
  //   이중 실행·집합 identity 변화 등)은 기록만 한 값과 같아 스킵된다.
  // - graph 는 키 문자열(q|typesKey|nodes|edges)이 같아도 참조가 다르면 «바뀜»으로 판정한다 — 설계
  //   «그래프 데이터가 바뀌어(온톨로지 전환 등) 요약이 같아도 안내» 를 지키기 위해서다(키 문자열은 그대로).
  useEffect(() => {
    const typesKey = deferredActiveTypes === null ? '*' : [...deferredActiveTypes].sort().join(',');
    const key = `${q}|${typesKey}|${filteredNodes.length}|${filteredEdges.length}`;
    const prev = readLastJudgement();
    if (prev === null) {
      // 판정 이력 없는 첫 마운트 — 초기 요약은 안내하지 않고 판정값만 남긴다(이후 같은 값의 재실행이 여기서 스킵된다).
      // 재마운트(온톨로지 전환 등)에서는 이력이 이미 남아 있으므로 이 갈래를 타지 않고 아래 비교로 넘어간다.
      rememberJudgement({ key, graph });
      return;
    }
    if (prev.key === key && prev.graph === graph) return; // 값이 안 바뀐 실행(StrictMode 이중 실행·집합 identity 변화 등)은 스킵
    // 300ms 디바운스 — 검색은 글자마다 결과가 바뀌므로 타이핑이 멈춘 뒤 한 번만 안내한다.
    // 이전 타이머는 클린업에서 취소되고, 판정값은 실제로 낭독될 때 기록한다 — 취소된 중간 상태는 판정에 남지 않는다.
    const timer = setTimeout(() => {
      rememberJudgement({ key, graph });
      const summary = `지식그래프 노드 ${filteredNodes.length}개, 관계 ${filteredEdges.length}개`;
      const text =
        graph.nodes.length > 0 && filteredNodes.length === 0
          ? '' // 0건은 오버레이 안내 몫 — 우리 영역은 비운다(낡은 개수도 남지 않게 seq 는 올린다)
          : q !== ''
            ? `이름 검색 "${q}" — ${summary}`
            : deferredActiveTypes !== null
              ? `타입 필터 적용 — ${summary}`
              : `전체 — ${summary}`;
      setResultAnnouncement((prevAnnouncement) => ({ text, seq: prevAnnouncement.seq + 1 }));
    }, 300);
    return () => clearTimeout(timer);
  }, [q, deferredActiveTypes, filteredNodes.length, filteredEdges.length, graph]);

  const nodeMap = useMemo(() => new Map(filteredNodes.map((n) => [n.key, n])), [filteredNodes]);
  // (WD-1696) 그래프가 실제로 그려지는 상태 — 빈 그래프 안내·필터 0건 안내 때는 화면 조절 버튼도 키도 쓰지 않는다.
  const graphDrawn = graph.nodes.length > 0 && filteredNodes.length > 0;
  // keydown 리스너(마운트 때 1회 부착)가 읽는 값 — 확정된 커밋의 값으로 갱신한다(렌더 본문에서 ref 를 쓰지 않는다).
  useLayoutEffect(() => {
    viewportKeysEnabledRef.current = graphDrawn && !layingOut;
  }, [graphDrawn, layingOut]);

  // 캔버스 텍스트 대체 목록(#326) — 필터·검색 결과와 동일한 노드만 노출한다(숨긴 노드가 SR에 새면 안 됨).
  // 라벨에 타입·인접 관계 수를 함께 담아, 시각으로만 알 수 있던 정보를 키보드/SR 사용자도 얻게 한다.
  // (#405) degree는 반드시 graph.edges(필터되지 않은 전체)로 계산한다 — filteredEdges로 계산하면
  // "상대 노드가 검색어에 매칭되지 않아 화면에서 사라짐"과 "이 노드가 관계가 없음"이 뒤섞여, 실제로는
  // 관계가 있는 노드도 검색 필터링만으로 "관계 0개"처럼 보이게 된다. filteredEdges는 캔버스에 실제로
  // 그릴 엣지 선정에만 쓴다(아래 cy.add 이펙트).
  const keyboardItems = useMemo(() => {
    const degree = new Map<string, number>();
    for (const e of graph.edges) {
      degree.set(e.subjectKey, (degree.get(e.subjectKey) ?? 0) + 1);
      degree.set(e.objectKey, (degree.get(e.objectKey) ?? 0) + 1);
    }
    return filteredNodes.map((n) => ({
      id: n.key,
      label: `${n.name} (${n.type}) — 관계 ${degree.get(n.key) ?? 0}개`,
    }));
  }, [filteredNodes, graph.edges]);

  // 대체 목록 항목 활성화 → 캔버스 tap과 동일한 선택 경로.
  const selectByKey = (key: string) => {
    const raw = nodeMap.get(key);
    if (raw) onNodeSelect(raw);
    // 이미 열린 노드를 다시 고르면 선택이 그대로라 아래 선택 effect 가 돌지 않는다 — 시트에 가렸으면 여기서 올린다(WD-1763).
    const cy = cyRef.current;
    if (!cy || key !== selectedKey) return;
    const node = cy.getElementById(key);
    if (node.nonempty()) panAboveSheet(cy, node, { nameLayer: true });
  };

  useEffect(() => {
    onSelectRef.current = onNodeSelect;
  }, [onNodeSelect]);
  useEffect(() => {
    paletteRef.current = palette;
  }, [palette]);
  useEffect(() => {
    nodeMapRef.current = nodeMap;
  }, [nodeMap]);

  // cy 인스턴스 생성(mount 시 1회) — tap 핸들러 바인딩 + dev용 window 노출. unmount 시 파기.
  useEffect(() => {
    const container = containerRef.current;
    const nameCanvas = nameCanvasRef.current;
    if (!container || !nameCanvas) return;
    const cy = cytoscape({
      container,
      style: buildStylesheet(resolvedTheme === 'dark', paletteRef.current, canvasBackground),
      minZoom: 0.2,
      maxZoom: 2.5,
      wheelSensitivity: 0.2,
    });
    // 노드 tap → 원본 GraphNode를 찾아 상세 드로어 오픈 위임(최신 값은 ref에서).
    cy.on('tap', 'node', (evt) => {
      const raw = nodeMapRef.current.get(evt.target.id());
      // (WD-1398 지적 3) 서랍이 없는 노드(요약 노드 grp:*·번들/부모)를 눌러도 서랍은 그대로다 —
      // 서랍이 움직이지도 않은 자리에서 관계 이동 대기(pendingCenterSeqRef)만 비워, 원래 가려던
      // 이동이 이 탭에 소비되지 않는다. 서랍이 실제로 바뀌는 때(onSelect 가 있는 곳)에만 비운다.
      if (raw) {
        // 사용자가 캔버스에서 직접 노드를 누르면 관계 이동 대기를 버린다 — 서랍 선택이
        // 바뀌어 effect 가 순번 없이 다시 돌기 전에, 무관한 재그리기가 그 대기를 소비해 옛 노드로 이동하지 않는다
        // (WD-1282 의 pendingFocusRef 를 대체하는 자리).
        pendingCenterSeqRef.current = -1;
        onSelectRef.current(raw);
      }
    });
    // hover 스포트라이트 — 호버 노드의 닫힌 이웃(자신+인접 노드/엣지) 외 요소를 흐리게 한다.
    cy.on('mouseover', 'node', (evt) => {
      applyHoverHighlight(evt.target);
    });
    cy.on('mouseout', 'node', () => {
      clearHoverHighlight(cy);
    });
    // (WD-1826) 포인터가 캔버스를 벗어나면(상세 패널·겹친 화면 조절 버튼 포함) 강조를 푼다. cytoscape 는 캔버스 밖의 움직임을 보지 않아
    // 이때 노드의 mouseout 을 내지 않는다 — 그대로 두면 강조가 남아 이웃이 아닌 노드의 이름이 계속 숨는다.
    const onPointerLeave = () => clearHoverHighlight(cy);
    container.addEventListener('mouseleave', onPointerLeave);
    // cytoscape 는 마지막으로 가리킨 노드를 기억해, 벗어났다가 같은 노드로 돌아오면 mouseover 를 다시 내지 않는다 — 강조가 하나도 없을 때
    // 노드 위에서 움직이면 가리킨 것으로 본다. 단추를 누른 동안(끌기)은 뺀다: 캔버스 밖까지 따라오는 끌기의 움직임으로 다시 강조하면
    // 밖에서 놓았을 때 풀 기회가 없다.
    cy.on('mousemove', 'node', (evt) => {
      const node = evt.target as cytoscape.NodeSingular;
      if ((evt.originalEvent as MouseEvent | undefined)?.buttons || node.hasClass(SPOTLIGHT)) return;
      if (cy.nodes(`.${SPOTLIGHT}`).empty()) applyHoverHighlight(node);
    });
    // (WD-1826) 이름 층 — 배율 1 미만에서 이름을 화면 고정 px 로 그린다.
    const showCyNames = createNameSwitch(cy);
    const nameOverlay = createNameOverlay(cy, nameCanvas, {
      hiddenClasses: [FILTERED_OUT, LAYOUT_PENDING],
      colors: graphChrome(resolvedTheme === 'dark', canvasBackground),
      // 배율이 1 을 넘나들면 이름을 그리는 쪽이 바뀐다 — cytoscape 이름을 감추거나 되살린다.
      onActiveChange: (active) => showCyNames(!active),
    });
    nameOverlayRef.current = nameOverlay;
    // (WD-1398 지적 4) 캔버스 자체 선택이 바뀌면(빈 곳 탭으로 전 선택이 풀림·간선 탭·시프트-박스 선택)
    // 서랍과 어긋난다 — 어긋난 선택은 다음 재그리기에서 조용히 서랍 쪽으로 되돌아와 사용자가 한 선택이
    // 사라진다. 그래서 서랍(selectedKey)을 단일 원본으로 삼아 캔버스를 다시 맞춘다(뷰포트는 건드리지 않는다).
    // autounselectify 는 쓸 수 없다 — cytoscape 는 그 옵션이 켜지면 프로그래밍 select() 까지 막는다.
    cy.on('select unselect', () => {
      if (syncingSelectionRef.current) return; // 프로그램적 선택 조작(syncCanvasSelection·beforecollapse 자식 해제)이 만든 이벤트 — 재귀 방지
      // 묶기 bulk 접기 도중 플러그인이 자식을 unselect 한다 — 그 자식 가운데 서랍 노드가 있으면 리스너가
      // 되살려, 그 노드가 selected 상태로 collapsedChildren 에 들어갈 수 있다. 접기 중에는 개입하지 않는다.
      if (cy.scratch(BULK_COLLAPSE_SCRATCH)) return;
      // 플러그인 확장 큐(펼치기·접기 버튼)는 "선택이 정확히 1개이고 그 노드가 부모/접힘"일 때만 그린다 —
      // 큐는 묶기 모드에서 번들을 여는 유일한 경로라, 큐 대상이 선택돼 있으면 그 노드만 남기고 서랍
      // 재매칭을 건너뛴다. 그 선택은 서랍이 아니라 캔버스 도구 상태다.
      const selected = cy.nodes(':selected');
      const cueTargets = selected.filter((n) => n.isParent() || n.hasClass('cy-expand-collapse-collapsed-node'));
      if (cueTargets.length > 0) {
        const cueTarget = cueTargets[0];
        if (selected.length > 1) {
          syncingSelectionRef.current = true;
          try {
            selected.difference(cueTarget).unselect(); // 큐 조건 = 정확히 1개 선택
          } finally {
            syncingSelectionRef.current = false;
          }
        }
        return;
      }
      // (WD-1398 지적 2) 서랍이 가리킬 수 없는 요소만 선택돼 있으면 되돌리지 않는다 — 요약 화면의
      // grp:* 요약 노드와 합친 간선(agg:*)에는 서랍 항목이 없어, 재동기화가 계속 되돌리면 사용자가 고른
      // 것을 고를 수 없다(WD-1453 리뷰 지적 1 은 요약·묶기를 모두 예전 판정으로 두었다).
      // (WD-1453 리뷰 후속 1) 예외를 묶기 화면 전체(canvasGroupedRef)로 잡으면, 요약이 아닌 묶기 화면에서
      // 펼친 번들의 실제 자식 간선(e*)을 서랍이 닫힌 채 탭해도 예외에 들어가 선택이 남았다 — 요약 화면은
      // 화면 종류로, 그 밖은 요소 종류로 갈라 서랍이 가리킬 수 없는 요소(그룹·접힘 노드·합친 간선)만 예외로
      // 남긴다. 평탄에서는 예외 요소가 없어 늘 되돌린다(서랍이 닫혔거나 서랍 노드가 필터로 숨은 채 간선을
      // 탭하면 선택이 남아 서랍과 어긋난 표시가 그대로 남던 증상).
      const onlyDrawerless = (() => {
        const sel = cy.$(':selected');
        if (sel.length === 0) return false;
        // 요약 화면 — 화면에 요약 노드(grp:*)와 합친 간선(agg:*)만 있어 서랍 항목이 없다.
        if (canvasSummaryRef.current) {
          return sel.filter((el) => el.isEdge() || !nodeMapRef.current.has(el.id())).length === sel.length;
        }
        // 묶기·평탄 — 예외는 서랍이 가리킬 수 없는 요소 종류뿐이다.
        return sel.filter((el) => {
          if (el.isEdge()) return el.id().startsWith('agg:');
          return el.data('isGroup') === true || el.hasClass('cy-expand-collapse-collapsed-node');
        }).length === sel.length;
      })();
      const key = selectedKeyRef.current;
      const target = key ? cy.getElementById(key) : null;
      if (key && target && !target.empty()) {
        // 캔버스 선택이 서랍 노드 하나뿐이면(간선까지 포함한 전체 선택) 건너뛴다 — 박스 선택처럼
        // 이벤트가 요소마다 한 번씩 오면 N 번 재동기화 대신 한 번으로 줄어든다(재동기화는
        // O(그래프 크기) 셀렉터를 쓴다). 간선이 하나라도 더 선택돼 있으면 뒤의 재매칭으로 비운다.
        const allSelected = cy.$(':selected');
        if (allSelected.length === 1 && allSelected[0].id() === key) return;
        if (onlyDrawerless) return;
        syncCanvasSelection(); // 서랍이 가리키는 노드로 다시 맞춘다
        return;
      }
      // 서랍이 가리키는 노드가 지금 캔버스에 없거나(숨은 대상) 서랍이 닫혀 있으면 맞출 대상이 없다 —
      // 캔버스에 남은 선택을 비워 서랍 상태와 어긋나지 않게 한다(서랍 항목 없는 요소만 고른 것은 제외).
      if (onlyDrawerless) return;
      syncingSelectionRef.current = true;
      try {
        cy.$(':selected').unselect();
      } finally {
        syncingSelectionRef.current = false;
      }
    });
    cyRef.current = cy;
    // (WD-1696) 버튼 묶음이 새 cy 를 구독하도록 알린다 — 외부 객체(cy) 생성 결과를 React 로 옮기는 것이라 effect 가 맞다.
    setCyInstance(cy);
    // (WD-1282) 새 cy 는 비어 있다 — 개발 StrictMode 의 마운트→해제→재마운트처럼 cy 가 다시 만들어지면 이전 cy 에 그렸던
    // "캔버스 상태" 표식이 거짓이 되므로 지운다(안 지우면 요소를 다시 그리지 않고 숨김 클래스만 바꾸는 fast path 를 잘못 타 빈 화면이 된다).
    // 좌표 캐시(positionsRef 등)는 cy 와 무관하게 유지한다.
    canvasGraphRef.current = null;
    canvasGroupedRef.current = false;
    canvasSummaryRef.current = false;
    canvasPaletteRef.current = null;
    cyFreshRef.current = true;
    // 타입 묶기(compound 접기/펼치기) API 초기화 — layoutBy null로 접을 때 자동 재배치는 하지 않는다(위치 유지).
    expandCollapseRef.current = (cy as CyWithExpandCollapse).expandCollapse({
      layoutBy: null,
      fisheye: false,
      animate: false,
      undoable: false,
      // (WD-1896) 접기 버튼의 크기·자리를 panCueIntoView 의 계산과 한 값·한 식으로 쓴다
      expandCollapseCueSize: EXPAND_CUE_SIZE,
      expandCollapseCuePosition: expandCueCenter,
    });
    // (WD-377) 확장 큐로 메타노드 하나를 펼치거나 다시 접을 때도 합친 관계를 되돌리고 다시 합친다(mergeCollapsedEdges 주석).
    // 펼치거나 접기 직전에 모두 되돌리고, 끝나면 그때 화면 기준으로 다시 합친다(collapseAll 중에는 건너뛴다).
    const singleToggle = (fn: (c: cytoscape.Core) => void) => () => {
      if (!cy.scratch(BULK_COLLAPSE_SCRATCH)) fn(cy);
    };
    cy.on('expandcollapse.beforeexpand expandcollapse.beforecollapse', 'node', singleToggle(unmergeAllEdges));
    // (WD-1452) 접히는 순간 자식 선택을 비운다 — collapsedChildren 에 남은 선택은
    // syncCanvasSelection 의 cy.$(':selected') 가 닿지 않아 재펼침 때 되살아난다.
    // syncingSelectionRef 로 가려야 한다 — 이 unselect 로 쏘는 select/unselect 이벤트를 캔버스 선택
    // 리스너가 받아들이면 서랍이 그 자식을 가리키는 중이라 syncCanvasSelection 이 곧바로 되살려,
    // 제거된 뒤 selected 로 남는다. 실제로 마스크가 쓰이는 곳은 서랍 자식이 캔버스에서 선택된 채
    // 접힐 때(플러그인 API 접기·bulk 접기)다 — 순수 큐 접기는 고른 자식이 번들 하나뿐이라 자식이
    // 선택돼 있지 않다. bulk 접기(collapseAllGroups)도 같은 이벤트를 타므로 리스너 자체엔 가드를
    // 두지 않는다 — unselect 는 멱등하고, 리스너는 BULK_COLLAPSE_SCRATCH·큐 대상 조기 반환에서 건너뛴다.
    cy.on('expandcollapse.beforecollapse', 'node', (evt) => {
      // (WD-1452 리뷰 2) 이미 동기화 중이면 끝날 때 그 상태로 되돌린다 — syncCanvasSelection 은 지금
      // 전부 동기라 진행 중 접기가 들어오지는 않지만, 혹시 마스크가 켜진 채 접기가 와도 바깥의 마스크를
      // 일찍 풀지 않게 한다(밑의 finally 도 같은 뜻의 방어다).
      const prev = syncingSelectionRef.current;
      syncingSelectionRef.current = true;
      try {
        evt.target.descendants().unselect();
      } finally {
        syncingSelectionRef.current = prev;
      }
    });
    cy.on('expandcollapse.afterexpand expandcollapse.aftercollapse', 'node', singleToggle(mergeCollapsedEdges));
    // (WD-1452) 재펼침 직후 서랍과 캔버스를 다시 맞춘다 — 서랍이 A 를 가리킨 채 접었다가 다시 펼치면
    // beforecollapse 에서 비운 자식 선택이 그대로 남아 캔버스만 비고 서랍과 어긋난다(서랍 유지 재펼침에서
    // 선택이 사라지지 않게). 서랍을 옮긴 WD-1452 원 결함에서는 sync 가 옛 자식을 되살리지 않는다 —
    // 대상은 지금 서랍 노드뿐이고, 옛 자식 선택은 beforecollapse 에서 이미 비워 두었다.
    // 다만 다음 셋에서는 동기화를 건너뛴다 — syncCanvasSelection 은 불변식이 "캔버스 선택 == 서랍 노드"라
    // 그 선택이 지금의 큐 조건(「선택 1개 + 부모/접힘」)을 깨 접기 버튼이 곧 사라진다:
    // 1) 큐로 펼친 경우(리뷰 2) — 큐는 그 번들 자신이 선택돼 있을 때만 그려지므로, 번들 선택을 지킨다.
    //    서랍 유지 재펼침의 A 복원은 번들이 선택되지 않은 채(플러그인 API 재펼침) 펼친 경우에만 남는다.
    // 2) 서랍이 닫힌 경우(리뷰 1) — !key 분기는 선택을 통째로 비운다.
    // 3) 서랍이 펼친 번들 밖을 가리키는 경우(리뷰 1) — 비후손이면 캔버스에 없는(또는 어긋난) 서랍
    //    노드로 맞추며 선택이 비거나 옮겨간다.
    // 도달성(리뷰 재검): 지금 화면의 단일 번들 펼침은 큐뿐이라 실행 경로는 1번에서 대부분 끝난다 —
    // 2·3 은 앞으로 생길 비큐 펼침(플러그인 API·새 기능)을 막는 방어다. 3번의 sync 쪽(서랍이 번들 안,
    // 번들 미선택)만 플러그인 API 재펼침에서 실제로 돈다(E2E 큐 접기 테스트 2-1).
    // bulk 접기는 singleToggle 가드와 같은 조건으로 건너뛴다(대량 접기의 빈 캔버스는 범위 밖).
    cy.on('expandcollapse.afterexpand', 'node', (evt) => {
      if (cy.scratch(BULK_COLLAPSE_SCRATCH)) return;
      const bundle = evt.target as cytoscape.NodeSingular;
      // 1) 큐로 펼침 — 펼친 번들 자신이 선택돼 있다(위 주석 1). 동기화는 하지 않고, 접기 버튼(펼친 상자의 왼쪽 위)이
      // 화면 밖이거나 가려졌으면 보이는 만큼만 화면을 옮긴다(WD-1896) — 가장자리 번들도 곧바로 다시 접을 수 있게.
      if (bundle.selected()) {
        panCueIntoView(cy, bundle);
        return;
      }
      const key = selectedKeyRef.current;
      // 2) 서랍 닫힘 — 아래 syncCanvasSelection 의 !key 분기는 선택을 통째로 비운다(위 주석 2).
      if (!key) return;
      const drawerNode = cy.getElementById(key);
      if (drawerNode.empty()) return;
      // 3) 서랍 노드가 방금 펼친 번들 안일 때만 — 그 밖의 동기화는 큐 조건을 깬다(위 주석 3).
      // id 동등 분기는 번들 자신을 서랍이 가리킬 경우(미래 대비) — 지금은 서랍 키가 항상 실노드다.
      if (drawerNode.id() === bundle.id() || drawerNode.ancestors().contains(bundle)) {
        syncCanvasSelection();
      }
    });
    // (WD-1896 리뷰 후속) 접기 버튼으로 접은 번들(그 번들이 선택돼 있다)은 펼친 상자의 가운데에 놓인다 — 상자가 크면 화면 밖이라,
    // 보일 만큼만 화면을 옮겨 곧바로 다시 펼칠 수 있게 한다. 모두 접기는 뒤이어 전체를 맞추므로 건너뛴다.
    // 이 이벤트는 플러그인의 batch 안에서 와 접힌 모양·자리가 아직 적용되지 않았다(펼친 상자의 여백까지 재진다) — 접기가 끝난 뒤에 잰다.
    cy.on('expandcollapse.aftercollapse', 'node', (evt) => {
      if (cy.scratch(BULK_COLLAPSE_SCRATCH)) return;
      const bundle = evt.target as cytoscape.NodeSingular;
      queueMicrotask(() => {
        if (!cy.destroyed() && bundle.inside() && bundle.selected()) panBundleIntoView(cy, bundle);
      });
    });
    // 테스트/디버그용: canvas라 DOM 셀렉터가 없으므로 dev 서버와 E2E 빌드(preview 포함)에서만 cy를 노출한다(WD-257).
    if (import.meta.env.DEV || __E2E__) {
      (window as unknown as { __ontologyCy?: cytoscape.Core }).__ontologyCy = cy;
    }

    // 컨테이너 크기 변화(상세 드로어 도킹·창 리사이즈·사이드바 토글) 대응.
    // cytoscape는 최초 레이아웃에서만 fit하므로, 리사이즈 후 재측정·재맞춤하지 않으면 내용이 잘린다.
    let fitTimer: ReturnType<typeof setTimeout> | undefined;
    const judgeResize = createHideAwareResize();
    const ro = new ResizeObserver(() => {
      const c = cyRef.current;
      if (!c) return;
      // 본문이 숨어 크기가 0 이 되면 맞추지 않고, 그대로 돌아오면 보던 배율·위치를 둔다(WD-1786).
      const action = judgeResize(snapshotResize(container, c, fitTimer !== undefined));
      if (action !== 'hidden') c.resize(); // 캔버스 픽셀 크기를 컨테이너에 즉시 재동기화
      clearTimeout(fitTimer);
      fitTimer = undefined;
      // 크기가 그대로여도 숨은 동안 데이터가 바뀌어 맞춤이 헛돌았으면 다시 맞춘다(WD-1786). 배치 좌표는 캔버스 크기를 쓰지 않아 그대로 둔다.
      if (action === 'hidden' || (action === 'unchanged' && !hasMissedFit(c))) return;
      // 잦은 리사이즈 이벤트를 디바운스한 뒤 여백을 포함해 다시 맞춘다.
      fitTimer = setTimeout(() => {
        fitTimer = undefined;
        // 고른 노드로 옮기는 중이면 그 이동에 맡긴다 — 여기서 맞추면 이동이 끊겨 노드가 가운데로 오지 않는다(WD-1763).
        if (c.animated()) return;
        // (WD-1282) 숨은 요소는 빼고 보이는 요소에만 맞춘다. 보이는 게 없으면 맞추지 않는다.
        fitVisibleWithoutNames(c, FIT_PADDING, FILTERED_OUT);
      }, 150);
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      clearTimeout(fitTimer);
      container.removeEventListener('mouseleave', onPointerLeave);
      if (import.meta.env.DEV || __E2E__) delete (window as unknown as { __ontologyCy?: cytoscape.Core }).__ontologyCy;
      // expand-collapse 플러그인은 큐 캔버스(z-index 999)를 컨테이너에 붙이기만 하고 지우지 않으며
      // cy.destroy() 도 지우지 않는다 — 재마운트(개발 StrictMode 등 컨테이너 재사용) 때 낡은 999 캔버스가 남지 않게 직접 제거한다.
      container.querySelectorAll('canvas.expand-collapse-canvas').forEach((el) => el.remove());
      nameOverlay.destroy(); // cy 보다 먼저 — 남은 타이머·리스너가 파기된 cy 를 건드리지 않게 한다
      nameOverlayRef.current = null;
      cy.destroy();
      cyRef.current = null;
      setCyInstance(null);
    };
    // 생성은 1회만 — 이후 요소/스타일은 별도 effect에서 갱신한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // (WD-1696) 키보드 화면 조절 — 그래프 탭 패널([role=tabpanel])에 keydown 을 달아 방향키 이동·+/-/0 확대·축소·전체 보기를 한다.
  // 왜 탭 패널인가: 캔버스는 aria-hidden 이라 포커스를 받지 못하고, 탭 패널(tabindex=0)이나 그 안의 버튼 묶음에 포커스가 있을 때
  // 키가 올라오는 곳이 탭 패널이다(OntologyPage 를 바꾸지 않으려고 InstanceGraph 가 직접 찾는다). 패널이 없으면 루트 div 에 단다.
  // 마운트 때 한 번만 달고 언마운트 때 떼어 리스너가 남지 않게 하며, 동작 대상 cy 는 이벤트 때마다 cyRef 에서 읽어 cy 재생성 뒤에도 맞는다.
  useEffect(() => {
    const container = containerRef.current;
    const target = container?.closest('[role=tabpanel]') ?? container?.parentElement;
    if (!target) return;
    const onKeyDown = (ev: Event) => {
      const e = ev as KeyboardEvent;
      // 다른 요소가 이미 처리한 키(노드 목록의 ↑/↓ 등)는 다시 처리하지 않는다.
      if (e.defaultPrevented) return;
      const cy = cyRef.current;
      if (!cy || !viewportKeysEnabledRef.current) return;
      // 글자 입력 중(검색 입력 등)·노드 목록 안에서는 그 요소의 키 동작을 지킨다.
      if (isEditableTarget(e.target)) return;
      if (e.target instanceof Element && e.target.closest('[data-testid="instance-graph-node-list"]')) return;
      const action = viewportKeyAction(e);
      if (!action) return;
      // 처리한 키는 페이지 스크롤(방향키)·기본 입력을 막는다. 이동·확대는 애니메이션 없이 즉시 한다(WD-1696 내가 정한 것).
      e.preventDefault();
      if (action.type === 'pan') panByFraction(cy, action.dx, action.dy, action.large);
      else if (action.type === 'zoom') zoomByStep(cy, action.direction);
      else fitVisibleWithoutNames(cy, FIT_PADDING, FILTERED_OUT);
    };
    target.addEventListener('keydown', onKeyDown);
    return () => target.removeEventListener('keydown', onKeyDown);
  }, []);

  // (WD-1686) 배치 워커 클라이언트 생성·정리. 아래 배치 effect 보다 먼저 선언해 그 effect 가 항상 만들어진 client 를 본다.
  useEffect(() => {
    eulerClientRef.current = createEulerLayoutClient();
    return () => {
      eulerClientRef.current?.terminate();
      eulerClientRef.current = null;
    };
  }, []);

  // (WD-1748) 필터가 캔버스보다 앞섰는지 적는다. layout effect 가 아니라 아래 재그리기 effect 바로 앞의 effect 여야 한다 —
  // 지연값이 닿은 커밋에서 표시를 내리는 때가 앞 배치의 취소(재그리기 effect 의 정리)보다 이르면, 그 틈에 끝난 앞 배치가 대기를 버린다.
  // 검색어는 재그리기 기준(q)과 같게 공백을 걷어 견준다 — 공백만 바뀌면 재그리기가 없어 대기를 남길 까닭도 없다.
  useEffect(() => {
    filterStaleRef.current = search.trim() !== q || activeTypes !== deferredActiveTypes;
  }, [search, q, activeTypes, deferredActiveTypes]);

  // 필터 결과(요소) 갱신 → 요소 교체 후 모드에 맞는 레이아웃(평탄 euler / 묶기 fcose)으로 재배치.
  // grouped면 타입별 compound 부모로 묶는다(큰 그래프는 타입별 요약 노드).
  // (#496) graph 참조가 바뀐 "진짜 새 데이터셋" 로드일 때만 전체 랜덤 재배치를 하고,
  // 검색/타입 필터처럼 같은 graph에서 파생된 부분집합만 바뀐 경우엔 기존 노드 위치를 그대로 복원한다.
  // (WD-378) 묶기 모드도 같은 원칙을 따른다 — 재배치는 새 그래프·묶기 켜기·새 노드 등장 때만 하고,
  // 묶기 중 검색/타입 필터 변경은 묶기 좌표 캐시로 복원한 뒤 다시 접기만 한다.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    const isNewGraph = prevGraphRef.current !== graph;
    prevGraphRef.current = graph;
    if (isNewGraph) {
      // 새 데이터셋 로드 — 이전 그래프의 좌표는 의미가 없으므로 캐시를 모두 비운다.
      positionsRef.current.clear();
      groupedPositionsRef.current.clear();
      bundlePositionsRef.current.clear();
      unlaidFlatRef.current.clear();
      unlaidGroupedRef.current.clear();
    } else if (canvasGraphRef.current === graph) {
      // 필터/묶기 등으로 인한 재렌더 — 지우기 전에 현재 캔버스에 실제로 보이는 좌표를 캐시에 반영한다
      // (드래그는 React state를 거치지 않고 cy를 직접 변형하므로, 여기서 캡처해야 최신 값을 놓치지 않는다).
      // 캔버스가 보여 주는 화면 종류(평탄/묶기/요약)의 캐시에만 담는다 — 서로 덮어쓰지 않는다.
      if (canvasSummaryRef.current) {
        cy.nodes().forEach((n) => {
          bundlePositionsRef.current.set(n.id(), {
            x: n.position('x'),
            y: n.position('y'),
          });
        });
      } else {
        // 담는 캐시와 같은 화면 종류의 「배치 안 됨」 표식만 건너뛴다(WD-1698 리뷰 후속 — 묶기 표식이 평탄 캡처를 막지 않게).
        captureCanvasPositions(
          cy.nodes(),
          canvasGroupedRef.current ? groupedPositionsRef.current : positionsRef.current,
          canvasGroupedRef.current ? unlaidGroupedRef.current : unlaidFlatRef.current,
        );
      }
    }

    // (WD-1282) fast path — 캔버스에 같은 그래프의 평탄 화면이 이미 떠 있고 팔레트도 같으면, 요소는 그대로 두고
    // 숨김 클래스만 바꾼다(검색·타입 칩 변경마다 요소 수천 개를 지우고 다시 만들던 비용을 없앤다).
    // 위치 캡처 블록 "뒤"에 둔다: 캡처는 숨은 노드를 빼고 보이는 노드의 현재 좌표(드래그 포함)만 캐시에 담으므로,
    // 앞에 두면 드래그한 뒤 칩 끄기→묶기 켜기→끄기→칩 켜기 순서에서 드래그 전 좌표로 돌아간다.
    // cyFreshRef 가 켜져 있으면(새 cy 가 아직 한 번도 프레임에 맞춰지지 않음) fast path 를 타지 않는다 — 아래 일반 경로가 배치·fit 을 보장한다.
    // (WD-1282) fast path·재배치 판정·요소 재구성이 같은 값을 쓰도록 한 번만 계산한다(노드 수천 개를 반복 순회하지 않는다).
    const visibleKeys = new Set(filteredNodes.map((n) => n.key));    const hasUncachedNode = filteredNodes.some((n) => !positionsRef.current.has(n.key));
    if (
      !grouped &&
      !canvasGroupedRef.current &&
      !cyFreshRef.current &&
      canvasGraphRef.current === graph &&
      canvasPaletteRef.current === palette
    ) {
      applyFlatFilter(cy, visibleKeys);
      // (WD-1398) 이 경로는 renderElements() 를 건너뛴다(WD-1282 fast path) — 필터로 다시 보이게 된 대상을
      // 서랍과 맞추고 대기 중이던 중앙 이동을 마감한다. 숨겼던 대상이 다시 보일 때 선택·이동이 되는 길이다.
      syncCanvasSelection();
      // 숨은 채 들어와 좌표 캐시에 없던 노드가 이번에 보이게 됐으면 그 노드만 부분 배치한다. 없으면 배치·화면 맞춤 없이 끝낸다.
      if (hasUncachedNode) {
        // (WD-1687) 워커 경로에서 새로 보일 노드가 드러내기 청크보다 많으면 숨긴 채 배치하고 청크로 드러낸다 —
        // 흩뿌림 자리에 한 번 그려졌다가 옮겨지지 않고, 많은 노드의 첫 그리기가 한 프레임에 몰리지 않게 한다.
        if (eulerClientRef.current) {
          const newKeys = filteredNodes.filter((n) => !positionsRef.current.has(n.key)).map((n) => n.key);
          if (newKeys.length > REVEAL_CHUNK) hideForReveal(cy, newKeys);
        }
        // (WD-1686) 워커 결과가 비동기로 오므로 그동안 선택 effect 가 중앙 이동을 미루게 표시하고, 결과 적용 뒤(중앙 이동 전)에 내린다.
        asyncRedrawRef.current = true;
        const cancelLayout = layoutVisiblePartially(
          cy,
          positionsRef.current,
          () => {
            asyncRedrawRef.current = false;
            consumePendingCenter(true);
          },
          eulerClientRef.current,
          unlaidFlatRef.current,
        );
        // 필터 재변경·언마운트 때 대기 중인 결과를 버리고 표시를 내린다.
        return () => {
          cancelLayout();
          asyncRedrawRef.current = false;
          // (WD-1687) 드러내기 전에 취소되면 「배치 대기」 노드가 숨은 채 남아 다음 fast path(필터 클래스만 토글)에서 영영 안 보인다 —
          // 여기서 벗긴다. 이 노드들은 마감 전이라 좌표 캐시에 없고 unlaid 표식도 남아 있어 다음 배치가 다시 맡으며,
          // 다음 effect 가 같은 태스크에서 곧바로 다시 숨기므로(hideForReveal) 흩뿌림 자리가 그려지지 않는다.
          // 언마운트 때는 cy 가 먼저 파괴됐을 수 있어 건드리지 않는다.
          if (!cy.destroyed()) cy.elements(`.${LAYOUT_PENDING}`).removeClass(LAYOUT_PENDING);
        };
      } else {
        consumePendingCenter(true);
      }
      return;
    }

    // 이번에 그릴 화면 종류와 재배치 필요 여부를 정한다.
    // - 평탄: 평탄 캐시에 없던(=새로 나타난) 노드가 있을 때만 배치(#496).
    // - 묶기(같은 그래프의 묶기 화면이 이미 떠 있음): 화면 종류를 유지하고, 그 캐시에 없는 노드(요약 화면은 새 타입)가
    //   나타났을 때만 재배치한다. 재배치하게 되면 그때 노드 수로 화면 종류를 다시 고른다.
    // - 묶기를 막 켰거나 새 그래프: 항상 재배치하고 노드 수로 화면 종류를 고른다.
    // (WD-378) 예전에는 grouped면 항상 재배치해, 검색어 한 글자·타입 필터 토글마다 3천 노드 fcose가 처음부터 다시 돌았다.
    const hasNodes = filteredNodes.length > 0;
    const large = filteredNodes.length > GROUPED_FULL_LAYOUT_MAX_NODES;
    const groupedCanvasShown = !isNewGraph && canvasGraphRef.current === graph && canvasGroupedRef.current;
    let summary = false;
    let needsLayout: boolean;
    // (WD-1698) 평탄 좌표 캐시만으로 지금 화면을 그릴 수 있는가 — 새 그래프·새 cy·캐시에 없는 보일 노드가 하나도 없다.
    // 평탄 재그리기 판정(needsLayout)과 묶기 해제의 「배치 없이 드러내기만」(flatRevealOnly) 판정이 함께 쓴다.
    // (WD-1808) 보일 노드가 0개면 배치할 것이 없으므로 캐시가 다 있는 것과 같다.
    const flatCacheComplete = !hasNodes || (!isNewGraph && !cyFreshRef.current && !hasUncachedNode);
    // (WD-1808 리뷰 후속) 평탄 요소를 전부 다시 넣어야 하는가 — 그렇다면 좌표가 다 있거나 보일 노드가 없어도 나눠 넣는다.
    // 묶기 화면이 떠 있거나, 캔버스에 이 그래프의 완성된 화면이 없을 때다(새 그래프, 또는 나눠 넣기가 도중에 끊겨 canvasGraphRef 가 빔).
    // 「그래프에서 보기」는 묶기 해제가 먼저, 검색·필터 해제가 나중에 닿아 앞의 나눠 넣기를 끊는다.
    const flatRedraw = groupedCanvasShown || canvasGraphRef.current !== graph;
    if (!grouped) {
      // (WD-1698) 캔버스가 같은 그래프의 묶기 화면이었으면(groupedCanvasShown) 좌표 캐시가 다 있어도 요소를 다시 그려야 한다 —
      // 안 그러면 renderElements() 가 클릭 처리 안에서 전체 요소를 동기로 한 번에 넣어(300노드 4x 에서 160~227ms) 화면이 멈춘다.
      // 재그림이 필요하다고 판정하면 평탄 청크 경로(scheduleDeferred → runFlatLayout)를 탄다.
      // (WD-1808) 보일 노드가 0개여도 같다 — 숨길 요소까지 전체를 넣는 것은 그대로다. 「그래프에서 보기」가 묶기를 바로 끄고
      // 0건 검색은 한 렌더 늦게 풀 때 이 갈래를 지난다.
      needsLayout = flatRedraw || !flatCacheComplete;
    } else if (groupedCanvasShown && canvasSummaryRef.current) {
      summary = true;
      needsLayout = hasNodes && filteredNodes.some((n) => !bundlePositionsRef.current.has(`grp:${n.type}`));
    } else if (groupedCanvasShown) {
      needsLayout = hasNodes && filteredNodes.some((n) => !groupedPositionsRef.current.has(n.key));
      summary = needsLayout && large;
    } else {
      needsLayout = hasNodes;
      summary = large;
    }

    // 캔버스 요소를 현재 필터 결과로 교체한다. 묶기·평탄 재배치는 프레임 양보 뒤에 이 함수를 부르므로,
    // 예약이 취소되면 캔버스는 이전 화면을 그대로 유지한다(canvas*Ref도 그대로).
    // 수천 개 요소의 제거·추가는 batch로 묶어 요소마다 스타일·경계 재계산이 일어나지 않게 한다.
    // (WD-1687) 평탄 화면의 전체 그래프 요소 정의 — 한 번에 넣는 일반 경로(renderElements)와 청크로 넣는 워커 경로가 함께 쓴다.
    // pendingVisible 이면 보일 요소에 「배치 대기」, 걸러진 요소에 필터 숨김 클래스를 정의 단계에서 붙인다(넣은 뒤 다시 순회하지 않게).
    const flatElementDefs = (full: GraphData, pendingVisible: boolean) => {
      const nodeDefs: cytoscape.ElementDefinition[] = full.nodes.map((n) => ({
        group: 'nodes',
        data: {
          id: n.key,
          label: n.name,
          type: n.type,
          color: palette.color(n.type),
        },
        // 흩뿌림 크기는 전체 노드 수 기준이다 — 숨은 채 들어온 노드가 보이는 수만큼의 좁은 상자에서 시작하면 드러날 때 배치가 나쁘다.
        // (WD-1698 리뷰 후속) 캐시 값은 복사해 넘긴다(copyPosition 주석).
        position: copyPosition(positionsRef.current.get(n.key)) ?? randomScatterPosition(full.nodes.length),
        ...(pendingVisible ? { classes: visibleKeys.has(n.key) ? LAYOUT_PENDING : FILTERED_OUT } : {}),
      }));
      const edgeDefs: cytoscape.ElementDefinition[] = full.edges.map((e, i) => ({
        group: 'edges',
        data: {
          id: `e${i}`,
          source: e.subjectKey,
          target: e.objectKey,
          label: e.type,
        },
        ...(pendingVisible
          ? {
              classes:
                visibleKeys.has(e.subjectKey) && visibleKeys.has(e.objectKey) ? LAYOUT_PENDING : FILTERED_OUT,
            }
          : {}),
      }));
      return { nodeDefs, edgeDefs };
    };
    // 요소를 다 넣은 뒤 캔버스 상태 표식을 갱신한다 — 일반 경로는 요소 교체 직후, 청크 경로는 배치·드러내기를 마친 뒤에 부른다.
    const markCanvasRendered = () => {
      canvasGraphRef.current = graph;
      canvasGroupedRef.current = !!grouped;
      canvasSummaryRef.current = summary;
      canvasPaletteRef.current = palette;
      // (WD-1282) 보이는 노드가 하나도 없으면 맞출 화면이 없었으므로 fresh 표식을 유지한다 — 나중에 처음 노드가 보일 때 배치·fit 을 받게 한다.
      if (hasNodes) cyFreshRef.current = false;
      // 요소를 다시 그린 뒤에는 서랍 선택을 다시 맞춘다 — 숨겼던 노드가 다시 보이면 지금이 처음
      // 선택될 때다. (WD-1398 지적 4) 묶기 모드는 여기서 맞추지 않는다 — 이 시점에 자식이 아직
      // 펼쳐져 있어 선택하면 그대로 접힌 뒤 selected 로 남아, 번들을 펼쳤을 때 어긋난 선택이 드러난다.
      // 묶기는 접기가 끝난 자리(아래 두 곳)에서 맞추고, 요약 화면은 서랍 노드가 없어 맞출 대상이 없다.
      if (!grouped) syncCanvasSelection();
    };
    // 묶기 화면(compound) 요소 정의 — 한 번에 넣는 일반 경로(renderElements)와 청크로 넣는 묶기 소형 경로가 함께 쓴다.
    // (WD-1698) hide 면 부모·자식·엣지 모두 「배치 대기」(display:none)로 정의한다(runGroupedBody 의 청크 추가 주석).
    const groupedElementDefs = (hide: boolean) => {
      const hiddenClass = hide ? { classes: LAYOUT_PENDING } : {};
      // 타입 묶기 ON: 화면에 존재하는 타입마다 compound 부모 노드를 만들고 각 노드에 parent를 부여한다.
      // (WD-377) 접힌 메타노드 라벨에 안에 든 노드 수를 붙인다(groupNodeData) — 예전에는 타입 이름만 보여 몇 개가 묶였는지 알 수 없었다.
      const typeCounts = new Map<string, number>();
      for (const n of filteredNodes) typeCounts.set(n.type, (typeCounts.get(n.type) ?? 0) + 1);
      const parentDefs: cytoscape.ElementDefinition[] = [...typeCounts.entries()].map(([type, count]) => ({
        data: groupNodeData(type, count, palette.color(type)),
        ...hiddenClass,
      }));
      const modeCache = groupedPositionsRef.current;
      const nodeDefs = filteredNodes.map((n) => ({
        group: 'nodes' as const,
        data: {
          id: n.key,
          label: n.name,
          type: n.type,
          color: palette.color(n.type),
          parent: `grp:${n.type}`,
        },
        // 캐시된 좌표가 있으면 그 자리에 다시 배치 — 없으면(새로 나타난 노드) (#508) 원점에 겹쳐
        // 놓지 않고 랜덤 흩뿌림 좌표에서 시작시켜, 아래 레이아웃(힘 기반 리파인)이 대칭
        // 붕괴 없이 빈 자리를 찾아가게 한다. 묶기 모드는 묶기 좌표가 없으면 평탄 좌표에서 출발한다.
        // (WD-1698 리뷰 후속) 캐시 값은 복사해 넘긴다(copyPosition 주석) — 평탄 좌표에서 출발할 때 묶기 배치가 평탄 캐시를 덮지 않게.
        position:
          copyPosition(modeCache.get(n.key) ?? positionsRef.current.get(n.key)) ??
          randomScatterPosition(filteredNodes.length),
        ...hiddenClass,
      }));
      const edgeDefs: cytoscape.ElementDefinition[] = filteredEdges.map((e, i) => ({
        data: {
          id: `e${i}`,
          source: e.subjectKey,
          target: e.objectKey,
          label: e.type,
        },
        ...hiddenClass,
      }));
      return { parentDefs, nodeDefs, edgeDefs };
    };
    const renderElements = () => {
      cy.batch(() => {
        cy.elements().remove();
        if (summary) {
          // 요약 화면 — 자식은 올리지 않는다. 좌표는 요약 캐시에서 복원하고, 없으면 아래 레이아웃이 정한다.
          const { types, links } = buildBundleSummary(filteredNodes, filteredEdges);
          cy.add([
            ...types.map(({ type, count }) => ({
              data: groupNodeData(type, count, palette.color(type)),
              // 캐시 값은 복사해 넘긴다(copyPosition 주석).
              position: copyPosition(bundlePositionsRef.current.get(`grp:${type}`)) ?? {
                x: 0,
                y: 0,
              },
            })),
            ...links.map((l) => ({ data: l })),
          ]);
          return;
        }
        if (!grouped) {
          // (WD-1282) 평탄 화면 — 필터 결과가 아니라 "전체" 그래프를 올리고 걸러진 것은 숨김 클래스로 가린다.
          // 이래야 이후 필터 변경이 요소 재생성 없이 클래스 토글만으로 끝난다. 엣지 id 는 전체 배열의 인덱스다.
          // 좌표는 캐시에 있으면 그 값, 없으면(숨은 채 들어온 노드 포함) 흩뿌림 좌표다 — 보일 때 부분 배치된다.
          const { nodeDefs, edgeDefs } = flatElementDefs(filterGraphByNode(graph, () => true), false);
          cy.add([...nodeDefs, ...edgeDefs]);
          applyFlatFilter(cy, visibleKeys);
          return;
        }
        const { parentDefs, nodeDefs, edgeDefs } = groupedElementDefs(false);
        cy.add([...parentDefs, ...nodeDefs, ...edgeDefs]);
      });
      markCanvasRendered();
    };
    if (!needsLayout) {
      renderElements();
      // 재배치 없이 좌표만 복원한 묶기(compound) 화면 — 레이아웃 종료 콜백을 타지 않으므로 여기서 직접 다시 접는다.
      // 화면 맞춤(fit)은 하지 않는다: 평탄 모드의 필터 변경과 같이 사용자가 보던 뷰포트를 유지한다.
      // (WD-1698) 묶기 해제는 이 경로를 타지 않는다 — 평탄 청크 경로(runFlatChunked)가 드러낸 뒤 화면 맞춤을 한 번 한다(설계 결정).
      if (grouped && !summary && hasNodes) {
        collapseAllGroups(cy, expandCollapseRef.current);
        // (WD-1398 지적 4) 접기 뒤에 서랍 선택을 맞춘다 — 접기 전에 자식을 선택하면 접힌 뒤에도 selected 로 남는다.
        syncCanvasSelection();
      }
      // 배치가 없는 경로라 여기서 중앙 이동을 마감한다 — 접기 뒤에 부른다(접혀 안 보이는 대상은
      // 대기를 버린다). 배치가 있는 경로는 각 layoutstop 에서 마감한다(WD-1398 지적 1).
      consumePendingCenter(true);
      return;
    }

    // (WD-378) 배치(요소 교체·접기·레이아웃)는 animate:false로 메인 스레드를 끝날 때까지 점유한다. 바로 실행하면
    // 「배치 중…」 표시가 그려질 틈이 없으므로, 표시 상태를 올리는 프레임과 그것이 실제로 칠해지는 프레임을
    // 하나씩 양보한 뒤 실행한다: rAF①에서 flushSync로 상태를 올려 그 자리에서 DOM에 커밋하고(이 프레임의 칠하기에
    // 포함된다), rAF②가 오면 그 프레임이 칠해진 것이므로 setTimeout(0)으로 다음 태스크에서 배치를 시작한다.
    // flushSync를 쓰는 이유: 일반 setState는 React가 별도 태스크에서 커밋하는데, 부하가 크면 그 태스크가 rAF②
    // 뒤로 밀려 표시가 칠해지기 전에 배치가 시작될 수 있다(E2E에서 실제로 재현됨).
    // 실행 전에 필터가 또 바뀌거나 언마운트되면 반환한 cleanup이 예약을 취소해, 지나간 필터 결과로
    // 배치·접기가 뒤늦게 도는 일을 막는다(그동안 캔버스는 이전 화면을 반투명 막 아래에 유지한다).
    // (WD-1685) 묶기·평탄 일반 경로가 함께 쓰도록 함수로 뽑았다.
    function scheduleDeferred(run: (done: () => void) => (() => void) | void): () => void {
      let cancelled = false;
      // (WD-1686) run 이 돌려준 취소 함수 — 워커 결과를 기다리는 중이면 cleanup 이 불러 결과를 버린다.
      let cancelRun: (() => void) | void;
      // 배치가 끝났음을 알린다 — 「배치 중…」 표시와 비동기 재그리기 표시를 내린다. 취소된 뒤의 늦은 호출은 새 예약을 건드리지 않게 무시한다.
      // (WD-1698) 한 번만 처리한다 — 여러 마감·실패 경로가 불러도 두 번째부터는 아무 일도 하지 않는다.
      let doneCalled = false;
      const done = () => {
        if (cancelled || doneCalled) return;
        doneCalled = true;
        asyncRedrawRef.current = false;
        setLayingOut(false);
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      let raf2 = 0;
      // (WD-1398 지적 1) 비동기 재그리기가 예약됐다 — 선택 effect 는 이 표시를 보고 중앙 이동을 미룬다.
      asyncRedrawRef.current = true;
      const raf1 = requestAnimationFrame(() => {
        // (WD-1808 리뷰 후속) 보일 노드가 0개면 켜지 않는다 — 화면에는 결과 없음 안내만 있는데 스크린 리더가 「배치 중…」을 읽게 된다.
        if (hasNodes) flushSync(() => setLayingOut(true));
        raf2 = requestAnimationFrame(() => {
          timer = setTimeout(() => {
            if (cancelled) return;
            // 표시는 run 이 부르는 done 이 내린다(묶기는 끝에서, 평탄은 워커 결과 적용 뒤 또는 대체 동기 배치 뒤).
            // run 이 던지면 표시가 영원히 남지 않게 여기서도 내린다.
            try {
              cancelRun = run(done);
            } catch (e) {
              done();
              throw e;
            }
          }, 0);
        });
      });
      return () => {
        cancelled = true;
        if (cancelRun) cancelRun();
        asyncRedrawRef.current = false;
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
        clearTimeout(timer);
        setLayingOut(false);
      };
    }

    // (WD-1685) 평탄 일반 경로도 묶기 경로와 같이 프레임을 양보한 뒤 그리고 배치한다 — euler 배치가 클릭 핸들러
    // 안에서 동기로 돌아 뷰 전환 클릭이 막히던 것을 없앤다(4x 에서 클릭 440~592ms·long task 279~361ms).
    // 아래 예약 코드는 묶기 경로와 공용이다(scheduleDeferred).
    if (!grouped) {
      // (WD-1687) 평탄 요소를 숨긴 채 청크로 넣는다(노드를 모두 넣은 뒤 엣지 — 엣지는 끝점 노드가 있어야 들어간다).
      // 다 넣으면 onAdded 가 다음 단계(워커 배치 또는 드러내기만)를 시작하고 그 취소 함수를 돌려준다.
      // 취소(필터·그래프 변경·언마운트)되면 남은 추가·다음 단계를 멈춘다. 이때 캔버스는 부분 요소 상태라
      // canvas*Ref 를 시작에서 비워 두고 끝에서만 채운다 — 다음 effect 가 fast path·좌표 캡처를 타지 않고 처음부터 다시 그린다.
      const addFlatChunks = (done: () => void, onAdded: () => () => void) => {
        canvasGraphRef.current = null;
        const { nodeDefs, edgeDefs } = flatElementDefs(filterGraphByNode(graph, () => true), true);
        const chunks = [...chunkDefs(nodeDefs), ...chunkDefs(edgeDefs)];
        // 프레임 양보 뒤의 태스크라 scheduleDeferred 의 예외 처리 밖이다 — 「배치 중…」이 남지 않게 내리고 오류만 남긴다.
        // canvas*Ref 는 비어 있으므로 다음 effect 가 처음부터 다시 그린다.
        const fail = (e: unknown) => {
          done();
          console.error('[InstanceGraph] 평탄 요소 청크 추가 실패', e);
        };
        let cancelNext: (() => void) | undefined;
        const cancelAdd = runFrameSteps(
          (i) => {
            cy.batch(() => {
              // 이전 화면 요소는 첫 청크와 같은 태스크에서 지운다 — 그 전까지는 막 아래에 이전 화면이 남는다.
              if (i === 0) cy.elements().remove();
              if (chunks[i]) cy.add(chunks[i]); // 노드가 없는 그래프는 지우기만 한다
            });
            return i + 1 < chunks.length;
          },
          () => {
            try {
              cancelNext = onAdded();
            } catch (e) {
              fail(e);
            }
          },
          fail,
        );
        return () => {
          cancelAdd();
          cancelNext?.();
        };
      };
      // 평탄 마감 — 캔버스 표식·중앙 이동(드러내기·fit 뒤, WD-1398 지적 1)·표시 내림.
      const finishFlatChunked = (done: () => void) => {
        markCanvasRendered();
        consumePendingCenter(true);
        done();
      };
      // (WD-1687) 워커 경로 + 한 청크를 넘는 그래프 — 다 넣은 뒤 워커 배치를 요청하고, 결과 적용 뒤 layoutVisiblePartially 가
      // 청크로 드러내고 마지막에 fit·마감한다(onStop 에서 표시를 내린다). 기존 위치가 있던 노드는 워커 안에서 고정된다(#496).
      const runFlatChunked = (done: () => void, client: EulerLayoutClient) =>
        addFlatChunks(done, () =>
          layoutVisiblePartially(cy, positionsRef.current, () => finishFlatChunked(done), client, unlaidFlatRef.current),
        );
      // (WD-1698) 묶기 해제인데 보일 노드가 모두 평탄 좌표 캐시에 있으면 배치(워커·동기 euler)를 건너뛰고 숨긴 채 넣은 요소를
      // 청크로 드러내기만 한다(모두 잠긴 euler 를 워커 왕복이나 메인 스레드 4초 상한으로 돌리던 낭비를 없앤다).
      // 좌표가 모두 캐시 값이라 캐시 갱신은 필요 없다. 드러낸 뒤의 화면 맞춤은 배치 경로와 같이 한 번 한다(revealPendingInChunks).
      const runFlatRevealOnly = (done: () => void) =>
        addFlatChunks(done, () =>
          revealPendingInChunks(
            cy,
            filteredNodes.map((n) => n.key),
            () => finishFlatChunked(done),
            (e) => {
              // 실패해도 숨은 요소가 남지 않게 벗기고 표시를 내린다. canvas*Ref 는 비어 있어 다음 effect 가 처음부터 다시 그린다.
              cy.elements(`.${LAYOUT_PENDING}`).removeClass(LAYOUT_PENDING);
              done();
              console.error('[InstanceGraph] 평탄 드러내기 실패', e);
            },
          ),
        );
      // (WD-1698) 묶기 해제 + 평탄 캐시만으로 그릴 수 있음 — 배치 없이 드러내기만 한다(runFlatRevealOnly 주석).
      // 나눠 넣기가 끊긴 뒤의 다시 그리기도 같다(WD-1808 리뷰 후속).
      const flatRevealOnly = flatRedraw && flatCacheComplete;
      const runFlatLayout = (done: () => void) => {
        const client = eulerClientRef.current;
        if (flatRevealOnly) return runFlatRevealOnly(done);
        if (client && (graph.nodes.length > ELEMENT_ADD_CHUNK || graph.edges.length > ELEMENT_ADD_CHUNK)) {
          return runFlatChunked(done, client);
        }
        renderElements();
        // 기존 위치가 있던 노드는 잠가 레이아웃이 건드리지 못하게 한다 — 결과적으로 새 노드만
        // 배치 대상이 되는 partial-layout이 되어, 드래그로 옮긴 위치가 유지된다(#496). 배치는 보이는 요소에만 돈다.
        // (WD-1398 지적 1) 중앙 이동은 배치가 끝난 뒤에 — 배치 전에 옮기면 euler 가 노드를 다시 배치해
        // 옮긴 자리가 보장되지 않는다. onStop 은 배치가 동기든 비동기든 layoutstop 에서 한 번 부른다.
        // (WD-1686) 워커 결과를 적용한 뒤(또는 대체 동기 배치 뒤) 중앙 이동을 마감하고 표시를 내린다. 반환값은 취소 함수다.
        return layoutVisiblePartially(
          cy,
          positionsRef.current,
          () => {
            consumePendingCenter(true);
            done();
          },
          eulerClientRef.current,
          unlaidFlatRef.current,
        );
      };
      return scheduleDeferred(runFlatLayout);
    }

    // 묶기 재배치. 묶기 모드에서는 노드를 잠그지 않는다 — 타입별로 노드를 다시 모아야 하는데 기존 좌표로 전부
    // 잠그면 레이아웃이 한 노드도 못 움직여, 평탄 모드에서 타입과 무관하게 흩어져 있던 배치가
    // 그대로 굳는다. 그러면 타입 박스끼리 포개져 접었을 때 메타노드가 한 점에 쌓인다
    // (운영 3,053노드 측정: 잠그면 박스 겹침 0.995·메타노드 최소 거리 16px에 14초가 걸리지만,
    // 안 잠그면 0.284·389px에 9.6초). 묶기 모드는 개별 노드가 번들 안에 접혀 보이지 않으므로
    // 개별 드래그 위치를 지킬 실익도 없다.
    const runGroupedBody = (done: () => void): (() => void) | void => {
      if (summary) {
        renderElements();
        // 큰 그래프: 요약 노드를 원 위에 등간격으로 둔다(bundleRingPositions 주석). preset 레이아웃으로 적용해
        // 다른 경로와 똑같이 layoutstop·fit을 거치게 한다.
        const ring = bundleRingPositions(cy.nodes().map((n) => n.id()));
        const layout = cy.layout({
          name: 'preset',
          positions: (n: cytoscape.NodeSingular) => ring.get(n.id()) ?? { x: 0, y: 0 },
          animate: false,
          fit: false, // layoutstop 에서 상세 시트가 가린 높이를 빼고 맞춘다(WD-1763)
        } as cytoscape.LayoutOptions);
        layout.one('layoutstop', () => {
          bundlePositionsRef.current.clear();
          cy.nodes().forEach((n) => {
            bundlePositionsRef.current.set(n.id(), {
              x: n.position('x'),
              y: n.position('y'),
            });
          });
          fitVisibleWithoutNames(cy, FIT_PADDING, FILTERED_OUT);
          // (WD-1398 지적 1) 원 배치·화면 맞춤이 끝난 뒤에 중앙 이동을 마감한다.
          consumePendingCenter(true);
        });
        try {
          layout.run();
        } finally {
          done();
        }
        return;
      }
      // 작은 그래프: compound를 인지하는 fcose로 자식까지 배치한 뒤 접는다(FCOSE_GROUPED_LAYOUT_OPTIONS 주석 참고).
      // (WD-1698) 요소를 「배치 대기」로 숨긴 채 청크로 넣고(아래 addStep), 배치 결과 적용, 그룹별 접기, 드러내기·마감을
      // 서로 다른 프레임으로 나눠 한 태스크가 100ms 를 넘지 않게 한다(4x 에서 collapseAll 한 번이 94~132ms 였다).
      // 「배치 중…」 표시는 모든 접기와 마감이 끝난 뒤(settle) 내린다. 취소(필터·묶기 재토글·언마운트)되면 남은 단계를 멈추고 done 을 부르지 않는다.
      const client = eulerClientRef.current;
      let cancelled = false;
      let responded = false; // 워커 응답(성공·실패)을 받았는가 — 받은 뒤의 취소는 워커를 끊을 필요가 없다
      let cancelStep: (() => void) | undefined; // 진행 중인 프레임 단계(청크 추가·그룹별 접기)의 취소
      const alive = () => !cancelled && !cy.destroyed();
      // 마감이 끝났거나 실패해도 「배치 중…」 표시가 남지 않게 done 을 부른다(done 은 한 번만 처리하고, 취소됐으면 부르지 않는다).
      // unlaid 표식은 여기서 지우지 않는다 — 배치가 끝난 좌표가 되는 순간(finishGrouped 의 캐시 담기)에만 지운다.
      // 실패하면 표식이 남아, 흩뿌림 좌표가 다음 effect 의 좌표 캡처로 묶기 캐시에 들어가지 않고 다음 판정이 다시 배치한다.
      const settle = () => {
        if (!cancelled) done();
      };
      // 실패 때 숨김을 풀어 캔버스가 빈 채로 남지 않게 한다(어긋난 화면이라도 오류와 함께 보이게 — 기존 실패 때와 같다).
      const failVisible = (msg: string, e: unknown) => {
        if (!cy.destroyed()) cy.elements(`.${LAYOUT_PENDING}`).removeClass(LAYOUT_PENDING);
        console.error(msg, e);
        settle();
      };
      // 배치 마감 — 동기 fcose 와 워커 결과 적용이 같은 함수를 쓴다. 순서는 기존과 같다(좌표 캐시 → 접기 → 선택 → fit → 중앙 이동).
      const finishGrouped = () => {
        const api = expandCollapseRef.current;
        let groups: cytoscape.NodeSingular[] = [];
        try {
          // 접기 전에 자식 좌표를 묶기 캐시에 담아 둔다 — 접고 나면 자식이 그래프에서 빠져 cy.nodes()로 읽을 수 없다.
          // 자식은 아직 「배치 대기」로 숨어 있어 그 노드도 담게 한다(includePending). 이제 배치된 좌표라 묶기 unlaid 표식도 지운다.
          const nodes = cy.nodes();
          captureCanvasPositions(nodes, groupedPositionsRef.current, undefined, true);
          unlaidGroupedRef.current.clear();
          if (api) groups = nodes.filter((n) => n.isParent()).toArray() as cytoscape.NodeSingular[];
        } catch (e) {
          failVisible('[InstanceGraph] 묶기 배치 마감 실패', e);
          return;
        }
        // 한 단계에 그룹 하나를 접고 다음 프레임으로 넘긴다. 다 접은 뒤 한 단계에서 드러내기·관계 합치기·선택·fit·중앙 이동을 한다.
        // 배치 결과 적용(이번 태스크)과 첫 접기는 다른 프레임에서 한다(yieldFirst).
        cancelStep = runFrameSteps(
          (i) => {
            if (api && i < groups.length) {
              collapseGroupWhileHidden(cy, api, groups[i]);
              return true;
            }
            cy.elements(`.${LAYOUT_PENDING}`).removeClass(LAYOUT_PENDING);
            if (api) mergeCollapsedEdges(cy);
            // (WD-1398 지적 4) 접기 뒤에 서랍 선택을 맞춘다 — 접기 전에 자식을 선택하면 접힌 뒤에도
            // selected 로 남아 번들을 펼쳤을 때 어긋난 선택이 드러난다(평탄 화면과 선택이 달라진다).
            syncCanvasSelection();
            fitVisibleWithoutNames(cy, FIT_PADDING, FILTERED_OUT);
            // (WD-1398 지적 1) 접기·화면 맞춤 뒤에 중앙 이동을 마감한다 — 배치 전에 옮겼다면 이 fit 이 덮어버린다.
            consumePendingCenter(true);
            return false;
          },
          settle,
          (e) => failVisible('[InstanceGraph] 묶기 배치 마감 실패', e),
          { yieldFirst: true, alive },
        );
      };
      // 기존 동기 fcose — 워커가 없거나 실패했을 때 쓴다. 숨은(display:none) 요소는 경계 계산에서 빠지므로 배치 입력이 기존과 같도록
      // 숨김을 풀고 돌린 뒤, layoutstop(같은 태스크)에서 다시 숨긴다 — 펼친 자식이 칠해지기 전에 다시 숨는다.
      const runSyncFcose = () => {
        try {
          cy.elements(`.${LAYOUT_PENDING}`).removeClass(LAYOUT_PENDING);
          const layout = cy.layout({ ...FCOSE_GROUPED_LAYOUT_OPTIONS, padding: FIT_PADDING } as cytoscape.LayoutOptions);
          layout.one('layoutstop', () => {
            cy.elements().addClass(LAYOUT_PENDING);
            finishGrouped();
          });
          layout.run();
        } catch (e) {
          failVisible('[InstanceGraph] 묶기 동기 배치 실패', e);
        }
      };
      // 워커 결과 적용 — 부모는 cytoscape 가 자식 경계로 계산하므로 자식 좌표만 preset 으로 준다.
      // 요소가 숨어 있어 화면 맞춤은 마감의 fit 이 한다. preset 이 던지면 동기 fcose 로 대체한다(finishGrouped 는 자기 오류를 스스로 처리한다).
      const applyResult = (res: GroupedLayoutResult) => {
        try {
          const layout = cy.nodes().not(':parent').layout({
            name: 'preset',
            positions: (n: cytoscape.NodeSingular) => res.positions[n.id()] ?? { x: n.position('x'), y: n.position('y') },
            animate: false,
            fit: false,
          } as cytoscape.LayoutOptions);
          layout.one('layoutstop', finishGrouped);
          layout.run();
        } catch (e) {
          console.warn('[InstanceGraph] 묶기 워커 결과 적용 실패 — 동기 배치로 대체', e);
          runSyncFcose();
        }
      };

      // (WD-1698) 요소를 「배치 대기」로 숨긴 채 ELEMENT_ADD_CHUNK 개씩 프레임마다 넣는다(평탄 청크 경로와 같은 크기).
      // 4x 운영 빌드에서 한 번에 넣으면 넣은 직후 그리기 프레임의 첫 스타일 계산(요소 540개)이 한 태스크 257~326ms 였다.
      // 부모를 먼저 넣어 자식이 들어갈 때 부모가 있게 하고, 엣지는 끝점 노드를 다 넣은 뒤 넣는다.
      const { parentDefs, nodeDefs, edgeDefs } = groupedElementDefs(true);
      const chunks = chunkDefs([...parentDefs, ...nodeDefs, ...edgeDefs]);
      // 아직 묶기 좌표가 없는 노드에 「배치 안 됨」 표식을 남긴다 — 결과 전 취소나 실패(동기 대체 포함)로 흩뿌림 좌표가 남아도
      // 묶기 캐시에 담기지 않게 한다(배치가 끝나면 finishGrouped 에서 지운다).
      for (const d of nodeDefs) if (!groupedPositionsRef.current.has(d.data.id)) unlaidGroupedRef.current.add(d.data.id);
      // (WD-1698) 워커 경로 — 요소 정의의 시작 좌표(캐시 또는 흩뿌림, cy.add 가 그대로 쓴다)를 보내 동기 fcose 와 같은 입력이 되게 한다.
      // 요청은 청크 추가 전에 보내 워커 계산과 청크 추가를 겹쳐 돌린다. 워커 오류는 null(동기 fcose 대체)로 바꿔 둔다.
      const layoutResult: Promise<GroupedLayoutResult | null> | null = client
        ? client
            .runGrouped({
              parents: [...new Set(filteredNodes.map((n) => `grp:${n.type}`))],
              nodes: nodeDefs.map((d) => ({ id: d.data.id, parent: d.data.parent, x: d.position.x, y: d.position.y })),
              edges: filteredEdges.map((e) => ({ source: e.subjectKey, target: e.objectKey })),
            })
            .then(
              (res) => {
                responded = true;
                return res;
              },
              () => {
                responded = true;
                return null;
              },
            )
        : null;
      cancelStep = runFrameSteps(
        (i) => {
          cy.batch(() => {
            // 이전 화면 요소는 첫 청크와 같은 태스크에서 지운다 — 그 전까지는 막 아래에 이전 화면이 남는다.
            if (i === 0) cy.elements().remove();
            if (chunks[i]) cy.add(chunks[i]);
          });
          // 캔버스 표식은 첫 청크에서 묶기 화면으로 바꾼다 — 추가 도중 취소돼도 다음 effect 가 「묶기 화면이었음」으로 보고
          // 좌표 캡처(숨은 노드는 건너뜀)·재그리기 판정을 한다(해제면 평탄 청크 경로, WD-1698 groupedCanvasShown).
          if (i === 0) markCanvasRendered();
          return i + 1 < chunks.length;
        },
        // 다 넣었으면 워커 결과(성공 res·실패 null)와 만난다. 워커가 없으면 같은 태스크에서 동기 fcose 로 대체한다.
        // 취소(필터·묶기 재토글·언마운트)된 뒤 온 결과는 버린다 — 낡은 좌표·접기가 새 화면에 섞이지 않게 한다.
        () => {
          if (!layoutResult) {
            runSyncFcose();
            return;
          }
          void layoutResult.then((res) => {
            if (cancelled) return;
            if (res) applyResult(res);
            else runSyncFcose();
          });
        },
        (e) => failVisible('[InstanceGraph] 묶기 요소 청크 추가 실패', e),
        { alive },
      );
      return () => {
        if (cancelled) return;
        cancelled = true;
        cancelStep?.();
        // 아직 결과가 오지 않았다면 버려질 계산이 뒤 요청을 막지 않게 워커를 끊는다(다음 run 때 새로 만든다).
        if (client && !responded) client.abort();
      };
    };

    return scheduleDeferred((done) => {
      // 요약 화면은 끝나면(예외 포함) runGroupedBody 안에서 done 을 부른다. 작은 그래프(워커·동기 대체)는 그룹별 접기·마감 뒤 부른다.
      try {
        return runGroupedBody(done);
      } catch (e) {
        done();
        throw e;
      }
    });
  }, [filteredNodes, filteredEdges, grouped, palette, graph]);

  // 테마 전환 → 스타일시트만 갱신(레이아웃은 유지해 노드 위치가 흔들리지 않게 한다).
  useEffect(() => {
    const isDark = resolvedTheme === 'dark';
    // (WD-1826) 이름을 감추거나 되살린 상태는 요소에 덮어쓴 값이라 스타일시트를 바꿔도 남는다. 이름 층의 색도 함께 바꾼다.
    cyRef.current?.style(buildStylesheet(isDark, palette, canvasBackground));
    nameOverlayRef.current?.setColors(graphChrome(isDark, canvasBackground));
  }, [resolvedTheme, palette, canvasBackground]);

  // 서랍 선택/닫힘·이동 순번이 바뀌면 캔버스 선택을 서랍과 맞춘다(WD-1398 단일 원본).
  // (WD-1282) 필터는 useDeferredValue 로 한 렌더 늦게 캔버스에 닿는다 — 지연 반영 전에는 대상이 숨어 있을 수 있어
  // 이 effect 는 선택만 맞추고 중앙 이동 대기(pendingCenterSeqRef)를 남긴다. 지연 반영이 끝나면 그 렌더의
  // 재그리기(fast path 또는 renderElements) 끝에서 syncCanvasSelection 이 다시 맞추고 consumePendingCenter 가
  // 대기를 마감(또는 첫 재그리기에서 대상을 못 그리면 버림)한다 — 지연 값이 따라잡기 전에 한 번 더 시도하는
  // 별도 대기 기록(pendingFocusRef)이 필요 없는 이유다. 숨은 노드로의 "다시 보일 때 이동"도 같은 경로를 쓴다.
  useEffect(() => {
    // 이동 순번이 오른 이번 변경만 "이동"으로 본다 — 캔버스 탭·닫기는 순번을 바꾸지 않는다.
    const centering = focusSeq !== prevFocusSeqRef.current;
    if (centering) {
      prevFocusSeqRef.current = focusSeq;
      pendingCenterSeqRef.current = focusSeq;
    } else {
      // 순번 없이 선택만 바뀐 것은 캔버스 탭이다 — 아직 안 그려진 곳으로의 남은 이동 대기를
      // 이 탭에 소비되지 않게 버린다(숨은 대상 이동은 순번이 오른 지점에 남아 재그리기를 기다린다).
      // (WD-1748) 서랍 닫힘(selectedKey=null)으로 남은 이동 대기를 푸는 것도 이 분기가 맡는다.
      pendingCenterSeqRef.current = -1;
    }
    syncCanvasSelection();
    // (WD-1398 지적 1) 묶기 배치(비동기 재그리기)가 예약돼 있으면 중앙 이동은 그 끝(layoutstop)에서
    // 마감한다 — 지금 옮겨도 그 뒤의 배치·접기·fit 이 덮어버린다.
    if (asyncRedrawRef.current) return;
    // (WD-1398 지적 1) 재그리기가 예약돼 있지 않은데 대상이 캔버스에 없으면(묶기 모드에서 접힌 번들 안 자식)
    // 대기가 남았다가 나중에 무관한 재그리기(모드 전환·필터 토글)에서 갑자기 그 노드로 이동한다 —
    // 지금 그릴 계획이 없으므로 대기를 버린다. 필터로 숨긴 요소(평탄 모드 FILTERED_OUT)는
    // "다시 보일 때 옮긴다"를 위해 첫 재그리기를 기다리므로 여기서 버리지 않는다(WD-1398 지적 2).
    const cyNow = cyRef.current;
    // (WD-1748) 이동이면 이동 대상(focusKey 우선)이 캔버스에 있는지 본다. 이동이 아닌 변경은 서랍 노드만 본다.
    const targetKey = centering ? (focusKeyRef.current ?? selectedKeyRef.current) : selectedKeyRef.current;
    const targetNode = targetKey ? cyNow?.getElementById(targetKey) : null;
    if (!targetNode || targetNode.empty()) {
      pendingCenterSeqRef.current = -1;
      return;
    }
    // (WD-1398 지적 2) 여기까지 왔다는 건 대상이 캔버스에 있다는 뜻이다 — 보이면 지금 바로 중앙으로 옮기고,
    // 필터로 아직 숨어 있으면(요소는 있는데 안 보임) 첫 재그리기까지 대기를 유지한다. 캔버스에 없는
    // 대상(요약 화면에서의 실제 노드·접힌 번들 안 자식)의 대기는 위 단락에서 이미 버렸다.
    consumePendingCenter(false);
    // (WD-1763) 캔버스 탭·노드 목록으로 연 노드는 가운데로 옮기지 않지만, 아래 시트에 가리면 보이는 자리로 올린다.
    if (cyNow && !centering && !targetNode.hasClass(FILTERED_OUT)) panAboveSheet(cyNow, targetNode, { nameLayer: true });
  }, [selectedKey, focusSeq]);

  return (
    <div className="relative h-full w-full" data-testid="instance-graph" data-node-count={filteredNodes.length}>
      {/* Cytoscape 캔버스 마운트 지점 — 항상 렌더해 cy 라이프사이클을 단순하게 유지한다.
          canvas는 대체 텍스트가 없어 접근성 트리에서 제외하고, 아래 GraphKeyboardList가 텍스트 대체물을 담당한다.
          isolate: expand-collapse 플러그인의 큐 캔버스가 250ms 뒤 z-index 999 로 컨테이너 안에 붙는데, 쌓임 맥락이 없으면
          그 값이 컨테이너 밖 오버레이(모바일 타입 필터 칩 z-10)까지 덮는다 — 컨테이너를 쌓임 맥락으로 가둬 막는다 (WD-922).
          [&>canvas.expand-collapse-canvas]:absolute·top-0·left-0: 그 큐 캔버스는 위치 지정 없이 덧붙었다가 디바운스된 sizeCanvas 가
          뒤늦게 absolute/top/left 를 인라인으로 넣어, 흐름 안에 있다가 튀어나가며 화면이 밀렸다(레이아웃 시프트 약 0.26).
          플러그인이 나중에 넣는 값과 같은 위치로 처음부터 고정해 시프트를 없앤다 (WD-822). */}
      <div
        ref={containerRef}
        className="isolate h-full w-full [&>canvas.expand-collapse-canvas]:absolute [&>canvas.expand-collapse-canvas]:top-0 [&>canvas.expand-collapse-canvas]:left-0"
        aria-hidden="true"
      />
      {/* (WD-1826) 이름 층 — 축소했을 때 이름을 화면 고정 크기로 그린다. 그래프 캔버스 위에 겹치되 클릭·드래그는 아래로 통과시킨다.
          이름은 GraphKeyboardList 가 텍스트로 제공하므로 접근성 트리에서 뺀다. */}
      <canvas
        ref={nameCanvasRef}
        className="pointer-events-none absolute inset-0 h-full w-full"
        aria-hidden="true"
        data-testid="instance-graph-names"
      />

      {/* (WD-1696) 화면 조절 버튼 묶음(확대·축소·전체 보기) — DOM 은 노드 목록 앞에 둬(위치는 absolute 라 그대로) 목록→인스펙터 핸들의 탭 인접(#332)을 깨지 않는다. 그래프가 그려질 때만 두고, 「배치 중…」 동안은 비활성이다. */}
      {graphDrawn && (
        <GraphViewportControls cy={cyInstance} disabled={layingOut} fitPadding={FIT_PADDING} hiddenClass={FILTERED_OUT} />
      )}

      {/* 키보드·스크린리더 전용 노드 목록(#326) — 포커스 시 오버레이로 드러난다. */}
      <GraphKeyboardList
        label={`지식그래프 노드 ${filteredNodes.length}개, 관계 ${filteredEdges.length}개`}
        items={keyboardItems}
        onActivate={selectByKey}
        expandedId={selectedKey}
        controlsId={detailPanelId}
        data-testid="instance-graph-node-list"
      />

      {/* (WD-1682) 결과 변경 안내 — 화면에는 보이지 않는(sr-only) 단일 리전. resultAnnouncement 가 바뀔 때만
          DelayedStatus(WD-815 지연 낭독 규약)가 문구를 갈아끼워 낭독한다. 0건이면 text 가 비어 있어
          오버레이(검색 0건·타입 필터 0건)의 status 와 polite 안내가 겹치지 않는다. */}
      <div className="sr-only" data-testid="instance-graph-result-status">
        {resultAnnouncement.text && (
          <DelayedStatus announceKey={String(resultAnnouncement.seq)}>{resultAnnouncement.text}</DelayedStatus>
        )}
      </div>

      {/* (WD-378) 묶기 레이아웃 진행 표시 — 캔버스를 반투명 막으로 덮어 배치 전의 펼쳐진 중간 상태를 가리고,
          가운데에 스피너+문구를 둔다(디자인 시스템 06 위젯 스피너 + 상태 알림 접근성 role=status/aria-live).
          배치 중에는 메인 스레드가 막혀 JS 애니메이션은 멈추지만, CSS transform 회전은 컴포지터에서 돌아 스피너가 계속 돈다. */}
      {layingOut && (
        <div
          className="absolute inset-0 flex items-center justify-center bg-background/70"
          data-testid="instance-graph-laying-out"
        >
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm text-muted-foreground shadow-sm"
          >
            <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            배치 중…
          </div>
        </div>
      )}

      {/* 적재된 그래프가 아예 없는 빈 상태 — 디자인 시스템 빈 상태 규격(아이콘+제목+설명+액션, WD-1353). */}
      {graph.nodes.length === 0 && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background px-4 text-center"
          data-testid="instance-graph-empty"
        >
          <Network className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
          <div className="space-y-1">
            <p className="text-sm font-medium">적재된 그래프가 없습니다</p>
            <p className="max-w-sm text-xs text-muted-foreground">
              지식 모델에 연결한 데이터가 적재되면 이곳에 그래프가 표시됩니다.
            </p>
          </div>
          {onOpenModel && (
            <Button onClick={onOpenModel}>지식 모델로 이동</Button>
          )}
        </div>
      )}

      {/* 그래프는 있으나 필터/검색 결과가 0건인 경우 — 안내 메시지 오버레이. */}
      {graph.nodes.length > 0 && filteredNodes.length === 0 && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background text-center"
          data-testid="instance-graph-no-results"
        >
          {/* (WD-1127) 검색어가 전체 노드 어디에도 안 맞을 때만 목록 표준의 검색 0건 안내(검색어 인용·초기화, 표 칸처럼 흐린 글자색으로 감쌈).
              검색어가 맞는 노드가 있는데 타입 필터가 숨긴 경우·검색어 없는 경우는 타입 필터 0건 안내 — 검색어를 탓하지 않는다. */}
          {q !== '' && !searchHasMatch ? (
            <div className="flex max-w-full flex-col items-center gap-3 px-4 text-muted-foreground">
              {/* onResetSearch 와 초점 ref 는 타입상 짝이라 한 객체로 묶어 한 번에 넘긴다 */}
              <SearchNoResult {...resetProps} searchKeyword={q} iconClassName="h-10 w-10 text-muted-foreground" />
            </div>
          ) : (
            <>
              <SearchX className="h-10 w-10 text-muted-foreground" />
              {/* 0건인 채 다른 타입 조합으로 바뀌어도 다시 낭독되도록 선택 타입 집합을 key 로 */}
              <DelayedStatus announceKey={deferredActiveTypes === null ? '*' : [...deferredActiveTypes].sort().join(',')}>
                <p className="text-sm font-medium">선택한 타입에 맞는 노드가 없습니다.</p>
              </DelayedStatus>
              {onResetTypes && (
                // 노드가 돌아오면 오버레이·버튼이 사라져 초점이 body 로 떨어지므로 검색 입력으로 옮긴다(WD-985 와 같은 이유)
                <ResetButton label="타입 필터 초기화" onReset={onResetTypes} focusRef={resetFocusRef} />
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
