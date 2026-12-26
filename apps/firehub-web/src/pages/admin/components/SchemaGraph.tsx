import cytoscape from 'cytoscape';
import edgehandles from 'cytoscape-edgehandles';
import { SearchX } from 'lucide-react';
import { useTheme } from 'next-themes';
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { DelayedStatus, ResetButton } from '@/components/ui/table-empty';
import type { ReleaseCell, UpdateOptions } from '@/hooks/queries/useOntologyElement';
import { useCanvasBackground } from '@/hooks/useCanvasBackground';
import { isCoveredByInert } from '@/hooks/useOverlayEscape';
import { afterNextPaint } from '@/lib/after-next-paint';
import { isEditableTarget } from '@/lib/editable-target';
import type { TypePalette } from '@/lib/ontology-colors';
import {
  ONTOLOGY_NAME_MAX_LENGTH,
  validateEntityTypeName,
  validateRelationName,
  validateTripleUniqueness,
} from '@/lib/ontology-validation';
import type { OntologySchema } from '@/types/ontology';

import AnchoredInlineInput from './AnchoredInlineInput';
import { dockedPanelWidth, fitBesidePanel, panIntoView } from './dockedPanelView';
import { type EdgeLabel, type LoopLabel, placeEdgeLabels } from './edge-label-layout';
import { countRelationsByNode } from './graph-relation-count';
import GraphKeyboardList from './GraphKeyboardList';
import { createHideAwareResize, fitVisible, panAboveSheet, sheetCoveredHeight, snapshotResize } from './graphViewport';
import { buildStylesheet, FILTERED_OUT, SCHEMA_FILLING } from './schema-graph-stylesheet';
import { LAYOUT_PADDING, LAYOUT_SPACING } from './schemaBreadthfirst';
import { computeSchemaLayout } from './schemaLayout';
import { type CanvasAnchor, nodeAnchor } from './useCanvasAnchor';

// cytoscape.use는 확장을 cytoscape 모듈 자체에 등록한다(인스턴스가 아니라 라이브러리 전역) —
// 컴포넌트 effect 안에서 부르면 마운트할 때마다 같은 확장을 중복 등록해 "already registered" 류
// 경고나 예기치 않은 동작을 낳는다. 모듈이 처음 로드될 때 1회만 실행되도록 모듈 스코프에 둔다.
cytoscape.use(edgehandles);

// 편집 모드 선택 대상 — ModelOutline과 공유하는 형태(OntologyPage가 단일 selected state로 양쪽에 내려준다).
export interface SchemaGraphSelection {
  kind: 'entity' | 'relation';
  id: number;
}

interface Props {
  schema: OntologySchema;
  onTypeClick?: (type: string) => void;
  // editing이 없으면(read 모드) 아래 프롭들은 전혀 관여하지 않는다 — 기존 드릴다운 동작을 그대로 유지한다.
  editing?: boolean;
  selected?: SchemaGraphSelection | null;
  onSelectEntity?: (id: number) => void;
  onSelectRelation?: (id: number) => void;
  /** 캔버스에서 눌렀지만 선택 알림은 늦췄을 때 누른 즉시 부른다 — 그사이 온 만들기 응답이 이 선택을 덮지 않게 한다(WD-1869). */
  onCanvasPick?: () => void;
  // 캔버스 드래그 관계 생성(S3 Task 2) — 이 컴포넌트는 read 모드에서도 쓰이는 유일한 캔버스라 API
  // 계층(mutations)에 직접 결합시키지 않는다. 대신 제스처 감지·CanvasInlineInput 렌더·로컬 검증
  // (validateRelationName/validateTripleUniqueness, 이미 가진 schema prop으로 충분)까지만 이
  // 컴포넌트가 맡고, 실제 저장은 onConnect에 위임한다.
  // 성공하면 true, 실패하면 false를 resolve한다(mutations.*가 이미 쓰는 "성공=결과/실패=undefined"
  // 규약을 boolean으로 좁힌 것) — 실패 시 CanvasInlineInput을 닫지 않아 사용자가 친 이름을 잃지
  // 않는다. OntologyPage가 실제 mutations.addRelation 호출과 성공 후 선택(setModelSelected)까지 맡는다.
  onConnect?: (subjectTypeId: number, objectTypeId: number, relationName: string) => Promise<boolean>;
  // 캔버스 인라인 리네임/생성(S3 Task 3) — onConnect와 동일한 이유·동일한 계약(성공 true/실패
  // false)으로 API 계층을 이 컴포넌트 밖(OntologyPage)에 둔다. 브리프 원안의 동기 시그니처
  // (`onCreateEntityAt?: (position) => void`)는 낡았다 — 이름 없이는 addEntityType을 부를 수 없다
  // (Task 2가 onConnect를 같은 이유로 이미 이 형태로 고쳤다).
  // currentName 은 입력을 열 때 보인 이름 — 그사이 남이 바꿨는지 가르는 기준값이다(WD-1734).
  // options 는 저장 훅에 그대로 넘긴다 — 입력을 취소하면 그 칸의 실패를 거두고, 「다시 불러오기」면 입력을 닫게(WD-1734).
  onRenameEntity?: (entityTypeId: number, nextName: string, currentName: string, options: UpdateOptions) => Promise<boolean>;
  // 편집 충돌 창이 떠 있는가 — 떠 있는 동안 이름 입력을 닫지 않고 둔다(「계속 편집」으로 돌아올 수 있게, WD-1734).
  conflictOpen?: boolean;
  // 충돌 창의 「덮어쓰기」·칩 「재시도」가 나가 있는가 — 그동안 이름 입력을 잠근다. 그사이 또 보내면 옛 기준값이 실려 내 저장끼리
  // 충돌한다(WD-1734).
  resending?: boolean;
  // 열려 있는 이름 입력의 DOM — 충돌 창이 닫힐 때 초점을 돌려주고, 「재시도」 누름이 입력을 취소시키지 않게 하는 데 쓴다(WD-1734).
  renameInputRef?: RefObject<HTMLInputElement | null>;
  onCreateEntityAt?: (name: string) => Promise<boolean>;
  // Delete 키 삭제(S3 Task 4) — 확인 여부(타입은 확인 다이얼로그, 관계는 즉시)가 OntologyPage마다
  // 다르고 그 다이얼로그(DeleteTypeConfirm)도 API 계층 안에 있으므로, 이 컴포넌트는 "삭제해 달라"는
  // 요청만 올려보낸다(onConnect/onRenameEntity/onCreateEntityAt과 동일한 경계). 실제 삭제(뮤테이션
  // 호출·확인 다이얼로그 오픈)는 OntologyPage의 몫이다.
  onRequestDeleteEntity?: (entityTypeId: number) => void;
  onRequestDeleteRelation?: (relationId: number) => void;
  // WD-1781: 읽기 상세(타입 패널)로 열린 타입의 id(닫혔으면 null)와 타입을 연 횟수 — 열릴 때 시트에 가린 타입을 올리고, 닫힐 때 화면을 다시 맞춘다.
  // 횟수를 함께 받는 이유: 이미 열린 타입을 다시 고르면 id 가 그대로라 다시 올릴 때를 알 수 없다.
  detailTypeId?: number | null;
  detailOpenSeq?: number;
  // 좌측 타입 필터 패널(TypeFilterPanel)이 공유하는 활성 타입 집합(#411) — null/미전달은 전체
  // 활성, 빈 Set 은 0개 선택(TypeFilterPanel/InstanceGraph와 동일한 WD-1641 규약)이다. 인스턴스 탭과 달리 이
  // 컴포넌트는 이전까지 이 prop을 받지 않아, 칩을 꺼도 스키마 캔버스만 변화가 없었다(#411 원인).
  // WD-1641: null·미전달 = 전체, 빈 Set = 0개 선택.
  activeTypes?: Set<string> | null;
  // 0개 선택 안내(WD-1641)의 「타입 필터 초기화」 — 누르면 필터를 전체(null)로 돌린다. 안 넘기면 버튼 없이 안내만 보인다.
  onResetTypes?: () => void;
  // 「타입 필터 초기화」를 누르면 안내 오버레이와 버튼이 사라져 초점이 body 로 떨어지므로(WD-985 와 같은 이유), 초기화 뒤
  // 초점을 옮길 요소 — InstanceGraph 의 resetFocusRef 와 같은 모양이다(WD-1641). 안 넘기면 초점을 옮기지 않는다.
  resetFocusRef?: RefObject<HTMLElement | null>;
  // (WD-1785) 타입 목록의 초점 항목이 사라지고 남은 항목도 없을 때 초점을 둘 자리 — GraphKeyboardList 로 넘긴다.
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  // (WD-1785) 타입 목록이 사라질 때 초점을 쥐고 있었는지 적는 자리 — GraphKeyboardList 로 넘긴다.
  listHeldFocusRef?: RefObject<boolean>;
  // (#396) 타입 색 팔레트 — OntologyPage가 현재 온톨로지의 전체 타입 목록으로 한 번 만들어
  // 타입 필터 패널·인스펙터와 함께 공유한다. 이 캔버스가 schema.entities로 팔레트를 자체
  // 생성하면 필터로 타입을 끈 순간(activeEntities가 줄어듦) 남은 타입들의 색이 통째로 밀린다.
  palette: TypePalette;
  // WD-1697: 「타입 검색」(읽기 모드 TypeFilterPanel·편집 모드 ModelOutline)과 「관계 검색」(ModelOutline)의 검색어 —
  // 검색어는 그 컴포넌트들의 로컬 state 라 이 캔버스가 몰랐고, 목록이 줄어도 남은 개수가 낭독되지 않았다(WCAG 4.1.3).
  // OntologyPage 가 받아 내려 주면 sr-only 요약 개수와 결과 안내에 반영한다. 생략하면 빈 문자열(검색 없음)과 같다.
  // 캔버스 노드 자체는 거르지 않는다 — 패널·아웃라인의 목록 검색이지 그래프 필터가 아니기 때문이다(기존 동작 유지).
  typeSearch?: string;
  relationSearch?: string;
  // WD-1722: 지금 보여 주는 온톨로지 식별자 — 바뀌면 «처음 채우기»로 다시 센다(큰 온톨로지로 전환할 때도 점진 채우기를 쓰도록).
  // 같은 온톨로지의 편집·재조회로 요소만 바뀌는 경우는 이 값이 그대로라 깜박임 없는 한 작업 경로를 유지한다. 생략하면 전환을 구분하지 않는다.
  ontologyId?: number | null;
  /** 열려 있는 만들기 폼(없으면 null) — 새로 열리면 아직 알리지 않은 캔버스 선택을 버린다(WD-1869). */
  createForm?: 'entity' | 'relation' | null;
  /** 좁은 본문에서 목록을 펼쳤는가 — 펼치거나 접으면 아직 알리지 않은 캔버스 선택을 버린다(WD-1869). */
  outlineExpanded?: boolean;
  // 읽기 모드에서 상세 패널이 열려 있는 타입 이름 — 타입 목록의 그 항목을 펼침으로 알린다. null 이면 모두 접힘(WD-1806).
  detailType?: string | null;
  // 상세 패널 요소의 id — 펼침 항목의 aria-controls 가 이 패널을 가리킨다(WD-1806).
  detailPanelId?: string;
}

// 드래그로 막 이어진 두 타입 — 관계명을 아직 입력하지 않은 상태. CanvasInlineInput을 목적어 타입(anchor)에 띄운다.
// subjectName/objectName은 드롭 시점(ehcomplete)에 schema.entities에서 미리 조회해 둔다(리뷰 N-5) —
// 렌더 시점에 매번 다시 찾으면 그 사이 schema가 바뀌어 못 찾을 때 ''로 폴백하기 쉽고, 빈 문자열은
// validateTripleUniqueness의 비교를 전부 무력화해(둘 다 ''면 항상 매치) 서버 UNIQUE 제약 문구가
// 사용자에게 노출되는 경로를 연다. 드롭 시점에 못 찾으면 애초에 pendingConnection을 세우지 않는다.
interface PendingConnection {
  subjectTypeId: number;
  objectTypeId: number;
  subjectName: string;
  objectName: string;
  anchor: CanvasAnchor;
}

// 더블클릭으로 리네임 중인 노드 — 커밋 시 값이 currentName과 같으면(브리프 설계 노트) 요청 없이
// 닫아야 하므로 원래 이름을 들고 있는다.
interface PendingRename {
  entityTypeId: number;
  currentName: string;
  anchor: CanvasAnchor;
}

// WD-1722: 첫 채우기를 작업마다 나누는 기준 노드 수.
const PROGRESSIVE_MIN_NODES = 40;
// 한 작업에서 채우는 노드의 상한과, 상한 전이라도 끊는 시간(ms). 노드 하나의 스타일·라벨 크기 계산 비용은 기기마다 몇 배씩 달라
// 개수만으로는 저사양에서 긴 작업(50ms)을 막지 못한다 — FILL_STEP 개씩 넣어 보며 시간을 넘기면 다음 작업으로 넘긴다.
const FILL_CHUNK = 30;
const FILL_STEP = 5;
const FILL_BUDGET_MS = 16;
// 한 프레임에 드러내는 노드 수의 시작값·상한 — 비용이 이어지는 cytoscape 그리기(라벨 텍스처 만들기)에서 나와 미리 잴 수 없다.
// 적게 시작해, 직전 프레임이 REVEAL_FAST_MS 안에 끝난 기기에서만 두 배씩 늘린다.
const REVEAL_START = 10;
const REVEAL_CHUNK = 40;
const REVEAL_FAST_MS = 34;

// WD-1722: 채우는 중 노드가 아직 없을 때의 센티널 — 어떤 ontologyId(숫자·null·undefined)와도 같지 않다.
const NOT_FILLED = Symbol('not-filled');

// 요소 정의에 「채우는 중」 클래스를 미리 붙인다 — 추가와 동시에 가려져, 추가 뒤 따로 클래스를 붙이는 사이에 그려질 틈이 없다.
function asFilling<T extends object>(defs: T[]) {
  return defs.map((d) => ({ ...d, classes: SCHEMA_FILLING }));
}

/** 그래프 화면 — 배율과 위치(WD-1781). */
type GraphView = { zoom: number; pan: cytoscape.Position };
/** 수정 모드에서 고른 타입을 옮기거나, 손을 뗀 뒤 못 한 이동을 마저 하거나, 옆 패널이 없을 때 누른 타입의 선택을 알리기(WD-1869)까지 늦추는 시간 — cytoscape 의 두 번 누르기 간격(250ms)보다 길어야 한다(WD-1829). */
const REVEAL_SELECTED_DELAY_MS = 300;
/** 지금 화면을 떠 둔다. cy.pan() 은 내부 객체를 그대로 돌려줘 뒤의 이동이 값을 바꾸므로 복사한다. */
const snapshotView = (cy: cytoscape.Core): GraphView => ({ zoom: cy.zoom(), pan: { ...cy.pan() } });

/** 두 화면이 같은가 — 이동 애니메이션의 끝 위치는 보간 오차가 있어 반 픽셀까지 같다고 본다(WD-1829). */
const isSameView = (a: GraphView, b: GraphView) =>
  a.zoom === b.zoom && Math.abs(a.pan.x - b.pan.x) < 0.5 && Math.abs(a.pan.y - b.pan.y) < 0.5;

/** 캔버스가 화면에 있는가 — AI 전체 화면이 본문을 숨기면 크기가 0 이다(WD-1786). */
const isShown = (cy: cytoscape.Core) => cy.width() > 0 && cy.height() > 0;

// 캔버스 크기가 0 인 채(본문이 숨음) 배치한 인스턴스(WD-1786) — 좌표를 캔버스 크기로 내므로 그 배치는 다시 해야 한다.
const missedLayouts = new WeakSet<cytoscape.Core>();

/** 캔버스에 그린 구성(요소·이름·연결·필터) — 색만 바뀐 것과 그래프가 달라진 것을 가른다(WD-1786). */
function canvasSignature(cy: cytoscape.Core) {
  return cy
    .elements()
    .map((el) => JSON.stringify([el.id(), el.data('label'), el.data('source'), el.data('target'), el.hasClass(FILTERED_OUT)]))
    .sort()
    .join();
}

/** 0 크기에서 낸 좌표를 버리고 숨기기 전 좌표로 되돌린다(WD-1786) — 구성이 같을 때만 부른다. */
function restorePositions(cy: cytoscape.Core, positions: Map<string, cytoscape.Position>) {
  cy.nodes().positions((n) => positions.get(n.id()) ?? n.position());
  // 0 크기 좌표로 정한 관계 이름 자리도 되돌린 좌표로 다시 정한다(WD-1960).
  arrangeEdgeLabels(cy);
  missedLayouts.delete(cy);
}

/** 화면을 맞춘 때의 크기 — 뒤의 크기 변화가 옆 패널 때문인지 창 때문인지 가리는 기준(WD-1829). */
type CanvasSize = { canvasW: number; canvasH: number; bodyW: number; bodyH: number };
/**
 * 캔버스 크기는 cytoscape 가 아는 값(resize 전까지 옛 값), 본문 크기는 지금 DOM 의 지식 모델 본문(목록+캔버스+패널) 값이다.
 * 캔버스 영역이 아니라 본문을 재는 까닭(WD-1869): 편집 패널이 붙고 떨어지거나 좁은 본문에서 목록이 접히는 것은 본문 안의 일이라
 * 사용자가 확대해 둔 화면을 지켜야 하고, 본문 크기를 바꾸는 것은 창·AI 패널·사이드바뿐이다.
 * 캔버스가 숨어 있으면 본문이 보여도 0 으로 적는다 — 숨은 동안의 맞춤은 시트·패널을 재지 못해, 돌아오면 다시 맞춰야 한다.
 */
function readCanvasSize(cy: cytoscape.Core): CanvasSize {
  const container = cy.container();
  const body = container?.clientWidth ? container.closest('[class~="@container/kg-body"]')?.getBoundingClientRect() : undefined;
  return { canvasW: cy.width(), canvasH: cy.height(), bodyW: body?.width ?? 0, bodyH: body?.height ?? 0 };
}
/**
 * 컨테이너 크기가 아직 cytoscape 에 반영되지 않았거나 캔버스가 숨겨졌는가 — 그때의 화면 조정은 크기 반영 뒤로 맡긴다.
 * cytoscape 가 아는 크기도 본다: 패널을 닫고 곧바로 다시 열면 맞춘 폭은 같아도 cytoscape 는 아직 넓은 폭을 알고 있다.
 * 높이도 본다: 창 높이만 줄어든 직후 옛 높이로 옮기면 고른 타입이 시트 뒤에 남는다(WD-1851).
 */
function isResizePending(cy: cytoscape.Core, fitted: CanvasSize | null) {
  const width = cy.container()?.clientWidth ?? 0;
  const height = cy.container()?.clientHeight ?? 0;
  if (width === 0 || cy.width() !== width || cy.height() !== height) return true;
  return fitted !== null && (fitted.canvasW !== width || fitted.canvasH !== height);
}

/**
 * 보이는(필터로 꺼지지 않은) 요소에 배치를 적용한다 — 관계가 있는 타입은 계층형(하향), 관계 없는 타입은 한 줄로 읽히지 않거나
 * 옆 패널을 열 때 잘리면 그 아래 격자(WD-2052). 좌표는 computeSchemaLayout 이 내고(계층을 왜 내장 breadthfirst 로 내지 않는지는 schemaBreadthfirst.ts 참고),
 * 적용은 cytoscape 의 preset 배치에 맡겨 spacingFactor·layoutstart/layoutstop 이벤트가 그대로다.
 * 옆 패널은 열 때 다시 배치하지 않고 맞추기만 하므로, 배치할 때 지금 붙은 패널 폭을 알려 패널 자리를 미리 비워 두게 한다.
 * 화면 맞춤은 여기서 하지 않는다 — 배치의 fit 은 상세 시트가 가린 높이를 몰라, 호출부가 뒤이어 맞춘다(WD-1781).
 * 배치 영역은 지금 보이는 범위(cy.extent)가 아니라 캔버스 크기다 — 시트 위쪽에 작게 맞춘 배율이 다음 배치의 영역을 키워,
 * 되풀이하면 간격이 점점 벌어지고 배율이 하한(minZoom)에 걸린다.
 * height 는 상세 시트가 가린 만큼 뺀 높이다 — 캔버스 전체 높이로 벌려 놓으면 낮은 창에서 맞춘 배율이 하한에 걸려 아래쪽이 시트에 걸친다.
 */
function layoutUnfiltered(cy: cytoscape.Core, height: number, arrangeLabels = true) {
  // ':visible' 로 고르지 않는다 — 점진 채우기(WD-1722) 도중의 노드는 아직 가려져 있어(visibility:hidden) 빠진다.
  const eles = cy.elements().not(`.${FILTERED_OUT}`);
  const nodes = eles.nodes();
  if (nodes.length === 0) return;
  if (isShown(cy)) missedLayouts.delete(cy);
  else missedLayouts.add(cy);
  const roots = nodes.roots();
  const positions = computeSchemaLayout(
    nodes.map((n) => {
      const { w, h } = n.layoutDimensions({ nodeDimensionsIncludeLabels: false });
      const box = n.boundingBox({ includeLabels: false });
      return { id: n.id(), w, h, boxW: box.w, boxH: box.h, isRoot: roots.has(n) };
    }),
    eles.edges().map((e) => ({ source: e.source().id(), target: e.target().id() })),
    // cy.width() 는 패널이 붙은 직후 약 150ms 동안 옛 폭이라, 바로 읽히는 패널 폭과 어긋나지 않게 DOM 폭을 쓴다(숨으면 0 → cy.width()).
    { width: cy.container()?.clientWidth || cy.width(), height, docked: dockedPanelWidth(cy.container()) },
  );
  eles
    .layout({
      name: 'preset',
      positions: (n: cytoscape.NodeSingular) => positions.get(n.id()),
      spacingFactor: LAYOUT_SPACING,
      fit: false,
    } as unknown as cytoscape.LayoutOptions)
    .run();
  if (arrangeLabels) arrangeEdgeLabels(cy);
}

/**
 * 겹치는 관계 이름을 선을 따라, 자기 관계의 이름은 타입 바깥쪽으로 비켜 놓는다(WD-1960) — 좌표가 정해진 뒤에 부른다.
 * 보이는 관계·타입만 보고 정하므로 타입 필터가 바뀌면 남은 것으로 다시 정한다. 옮긴 거리는 data(labelDx·labelDy)에 둔다.
 * 자기 관계의 이름을 옮겼으면 true — 그래프의 경계 밖으로 나갈 수 있어, 이미 화면을 맞췄으면 다시 맞춰야 한다.
 */
function arrangeEdgeLabels(cy: cytoscape.Core): boolean {
  const eles = cy.elements().not(`.${FILTERED_OUT}`);
  const edges = eles.edges();
  // 타입마다 보이는 관계 수 — 선이 몰리는 끝에서 멀어지는 쪽으로 옮긴다.
  const degrees = countRelationsByNode(edges.toArray(), (e) => [e.source().id(), e.target().id()]);

  const labels: EdgeLabel[] = [];
  const loops: LoopLabel[] = [];
  const boxes = eles.nodes().map((n) => n.boundingBox({ includeLabels: false }));
  edges.forEach((e) => {
    const box = e.boundingBox({ includeNodes: false, includeEdges: false, includeLabels: true, includeOverlays: false });
    const mid = e.midpoint();
    if (e.isLoop()) {
      const center = e.source().position();
      if (mid && Number.isFinite(mid.x) && Number.isFinite(mid.y)) loops.push({ id: e.id(), center, mid, width: box.w, height: box.h });
      return;
    }
    const from = e.sourceEndpoint();
    const to = e.targetEndpoint();
    // cytoscape 가 자리를 못 주는 선(양 끝 타입이 겹친 경우 등)은 건너뛴다.
    if (![from, mid, to].every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))) return;
    const prefer = (degrees.get(e.target().id()) ?? 0) > (degrees.get(e.source().id()) ?? 0) ? 'source' : 'target';
    labels.push({ id: e.id(), from, mid, to, width: box.w, height: box.h, prefer });
  });
  const moved = placeEdgeLabels(labels, boxes, loops);

  // 다 읽은 뒤 한 번에 쓴다 — 값이 그대로인 관계는 건드리지 않아 스타일을 다시 계산하지 않게 한다.
  // 제자리로 돌아오는 이름은 값을 지우지 않고 0 을 쓴다 — removeData 는 스타일을 다시 계산하지 않아 옛 자리에 그려진 채 남는다.
  runBatch(cy, () => {
    edges.forEach((e) => {
      const { dx, dy } = moved.get(e.id()) ?? { dx: 0, dy: 0 };
      if ((e.data('labelDx') ?? 0) !== dx || (e.data('labelDy') ?? 0) !== dy) e.data({ labelDx: dx, labelDy: dy });
    });
  });
  return loops.some(({ id }) => moved.has(id));
}

/**
 * cy.batch 안에서 난 예외를 batch 가 닫힌 뒤에 던진다. cytoscape 의 batch 는 콜백이 던지면 endBatch 를 부르지 않아,
 * 그 인스턴스는 그 뒤로 화면을 갱신하지 않는다 — 오류 뒤 새 요소로 다시 그릴 때(WD-1699) 빈 캔버스로 남지 않게 한다.
 */
function runBatch(cy: cytoscape.Core, work: () => void) {
  let failure: { error: unknown } | undefined;
  cy.batch(() => {
    try {
      work();
    } catch (error) {
      failure = { error };
    }
  });
  if (failure) throw failure.error;
}

/** 선택(타입 또는 관계)에 해당하는 캔버스 요소. 없으면 빈 묶음이다. */
function selectedElement(cy: cytoscape.Core, selected: NonNullable<SchemaGraphSelection>): cytoscape.CollectionReturnValue {
  return selected.kind === 'entity'
    ? cy.$(`node[entityId = ${selected.id}]`)
    : cy.$(`edge[relationId = ${selected.id}]`);
}

/**
 * 편집 선택을 캔버스의 :selected 로 맞춘다(InstanceGraph 의 focusKey 동기화와 같은 패턴, cy 내장 select/unselect).
 * 선택 동기화 effect 와, 요소를 새로 넣는 지연 콜백(WD-1699)이 함께 쓴다.
 */
function applySelection(cy: cytoscape.Core, selected: SchemaGraphSelection | null | undefined) {
  cy.$(':selected').unselect();
  if (!selected) return;
  selectedElement(cy, selected).select();
}

// 온톨로지 스키마 다이어그램 — 타입 노드 + 허용 트리플 엣지를 Cytoscape(계층형)로 배치한다.
// editing prop(S2)에 따라 두 모드로 갈린다 — 꺼져 있으면 기존대로 노드 tap 시 onTypeClick으로
// 드릴다운을 위임하고, 켜져 있으면 노드/엣지 tap이 onSelectEntity/onSelectRelation으로 인스펙터
// 선택을 이끈다(M-1, S2 최종 리뷰 — "읽기 전용"은 더 이상 이 컴포넌트 전체를 설명하지 않는다).
// canvas라 DOM 노드가 없으므로 컨테이너에 data-node-count를 노출하고, dev에서 cy를 window에 싣는다.
export default function SchemaGraph({
  schema,
  onTypeClick,
  editing,
  selected,
  onSelectEntity,
  onSelectRelation,
  onCanvasPick,
  onConnect,
  onRenameEntity,
  conflictOpen = false,
  resending = false,
  renameInputRef,
  onCreateEntityAt,
  onRequestDeleteEntity,
  onRequestDeleteRelation,
  activeTypes,
  detailTypeId = null,
  detailOpenSeq = 0,
  onResetTypes,
  resetFocusRef,
  fallbackFocusRef,
  listHeldFocusRef,
  palette,
  typeSearch = '',
  relationSearch = '',
  ontologyId,
  createForm = null,
  outlineExpanded = false,
  detailType,
  detailPanelId,
}: Props) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';
  // (#507) 실제 페이지 배경(--background)을 읽어 엣지 라벨 배경(text-background-color)에 반영 —
  // 테마 컬러(indigo/ocean/sunset)마다 다른 실제 배경과 리터럴 크롬 색이 어긋나던 문제 수정.
  const canvasBackground = useCanvasBackground();
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);
  const ehRef = useRef<ReturnType<cytoscape.Core['edgehandles']> | null>(null);
  // WD-1699: 요소 effect 가 요소 반영(추가·필터·배치·선택)을 예약했고 아직 안 돌았으면 true.
  // 그 사이 캔버스는 비어 있거나(첫 진입) 직전 스키마라서, 필터·선택 effect 와 리사이즈 재맞춤(fit)은 건너뛴다 — 예약된 콜백이 대신 한다.
  const layoutPendingRef = useRef(false);
  // WD-1722: 온톨로지가 바뀌었는데 캔버스에는 아직 «이전 온톨로지» 그래프가 보이는 중이면 true — 그 노드를 누르면
  // 새 온톨로지에 없는 타입으로 드릴다운·선택되므로 캔버스 제스처를 받지 않는다.
  const staleCanvasRef = useRef(false);
  // WD-1699: 지연 콜백(타이머)에서 난 요소 반영·필터 재배치 예외 — 렌더 중에 다시 던져 PageErrorBoundary 가 오류 화면을 띄우게 한다.
  // 객체로 감싸는 이유: undefined·0 같은 falsy 값이 던져져도 「오류 있음」으로 판별하기 위해.
  // elements 는 오류를 낸 요소 묶음 — 요소가 바뀌면 옛 오류로 보고 무시한다(새 요소로 다시 그려 본다).
  const [elementError, setElementError] = useState<{ error: unknown; elements: unknown } | null>(null);
  // WD-1781: 이 컴포넌트가 마지막으로 맞추거나 옮긴 화면. forPanel 은 상세 시트나 옆 패널(WD-1829) 때문에 정한 화면이라는 뜻이다.
  // userView 는 사용자가 움직여 둔 화면에서 타입을 올리거나 옮겼을 때 그 원래 화면 — 시트·패널을 닫으면 여기로 되돌린다.
  const appViewRef = useRef<(GraphView & { forPanel: boolean; userView: GraphView | null }) | null>(null);
  // 마지막으로 화면을 맞춘 때의 크기(WD-1829). 숨은 캔버스에서 맞추라는 요청이 왔으면 null — 돌아올 때 다시 맞춘다.
  const fittedSizeRef = useRef<CanvasSize | null>(null);
  // 상세·편집 패널이 보여 주는 타입·관계(없으면 null) — 좁아진 폭에서 이것이 보이게 한다(WD-1829). 아래 ref 갱신 effect 가 맞춘다.
  const focusRef = useRef<SchemaGraphSelection>(null);
  // 크기 반영을 기다리느라 고른 대상 옮기기를 미뤘으면 그때의 화면(아니면 null) — 반영된 크기가 맞춘 때와 같아도 handleResized 가 옮겨 준다(WD-1829).
  // 화면을 적어 두는 까닭: 미룬 뒤 사용자가 움직인 화면은 옮기지 않는다(WD-1851).
  const revealOwedRef = useRef<GraphView | null>(null);
  // 캔버스를 누른 때의 화면(누르고 있지 않으면 null) — 관계를 긋거나 화면을 끄는 동안 저절로 옮기지 않는다(WD-1829).
  const pressViewRef = useRef<GraphView | null>(null);
  // 아직 못 한 이동(방금 골라 늦춘 것, 누름·휠 때문에 건너뛰거나 멈춘 것)이 있으면 그때의 화면 — 그 뒤에도 화면이 그대로일 때만
  // 마저 옮긴다(WD-1829, resumeSkipped).
  const skippedAtRef = useRef<GraphView | null>(null);
  // 지금 배치가 시트가 가린 높이를 빼고 놓은 것인가 — 시트가 사라지면 전체 높이로 다시 배치해야 한다.
  const compactLayoutRef = useRef(false);
  // 본문이 숨은 동안에는 배치·화면 기록을 그대로 둔다 — 배치·맞춤이 헛돌고 시트가 가린 높이도 0 으로 읽혀, 덮어쓰면 돌아와 시트를 닫아도 다시 맞지 않는다(WD-1786).
  // 배치·화면 맞춤은 모두 아래 함수들을 거친다. cy 인스턴스를 만드는 effect 가 쓰므로 참조가 바뀌지 않아야 한다.
  // 배치에 쓴 가린 높이를 돌려준다(점진 채우기가 맞춤 때 다시 견준다).
  const layoutForView = useCallback((cy: cytoscape.Core, arrangeLabels = true) => {
    const covered = sheetCoveredHeight(cy.container());
    if (isShown(cy)) compactLayoutRef.current = covered > 0;
    layoutUnfiltered(cy, cy.height() - covered, arrangeLabels);
    return covered;
  }, []);
  // 패널이 보여 주는 타입의 노드, 관계면 그 선과 양 끝 타입 — 없거나 필터로 숨었으면 null.
  const focusedTarget = useCallback((cy: cytoscape.Core) => {
    const focus = focusRef.current;
    if (!focus) return null;
    const picked = selectedElement(cy, focus).not(`.${FILTERED_OUT}`);
    if (picked.empty()) return null;
    return focus.kind === 'relation' ? picked.union(picked.connectedNodes()) : picked;
  }, []);
  // 보이는 요소에 화면을 맞춘다. 옆에 패널이 붙어 있으면 타입 이름이 읽히는 배율까지만 줄이고 고른 타입을 보이게 한다(WD-1829).
  const fitToView = useCallback(
    (cy: cytoscape.Core) => {
      // 캔버스가 숨겨진 상태(좁은 본문에서 편집 패널이 대신 차지, AI 전체 화면)면 맞출 수 없다. 크기 기록만 비워 다른 크기로 돌아오면
      // 다시 맞추게 하고, 화면 기록은 둔다 — 그대로 돌아오면 보던 화면을 지킨다(WD-1786, restoreAfterHide).
      if (!isShown(cy)) {
        fittedSizeRef.current = null;
        return;
      }
      const docked = dockedPanelWidth(cy.container());
      if (docked > 0) {
        const visible = cy.elements().not(`.${FILTERED_OUT}`);
        if (visible.nonempty()) fitBesidePanel(cy, visible, LAYOUT_PADDING, docked, focusedTarget(cy));
      } else {
        fitVisible(cy, LAYOUT_PADDING, FILTERED_OUT);
      }
      fittedSizeRef.current = readCanvasSize(cy);
      revealOwedRef.current = null;
      appViewRef.current = {
        ...snapshotView(cy),
        forPanel: docked > 0 || sheetCoveredHeight(cy.container()) > 0,
        userView: null,
      };
    },
    [focusedTarget],
  );
  // 요소·필터는 그대로인데 보이는 크기가 바뀌었을 때(창 크기·시트 닫기) — 시트와 무관하면 지금까지처럼 배치를 두고 맞추기만 한다.
  const refitToView = useCallback(
    (cy: cytoscape.Core) => {
      if (compactLayoutRef.current || sheetCoveredHeight(cy.container()) > 0) layoutForView(cy);
      fitToView(cy);
    },
    [layoutForView, fitToView],
  );
  // 지금 화면이 우리가 정한 그대로면 그 기록을, 사용자가 움직였으면 null 을 준다.
  // 이동 애니메이션 도중이면 아직 끝 위치가 아닐 뿐 우리가 정한 화면이다.
  const untouchedView = useCallback((cy: cytoscape.Core) => {
    const view = appViewRef.current;
    if (!view || cy.zoom() !== view.zoom) return null;
    return cy.animated() || isSameView(view, snapshotView(cy)) ? view : null;
  }, []);
  // 사용자가 정한 화면(WD-1851) — 지금 화면이 우리가 정한 그대로면 그 기록의 userView(없으면 null), 아니면 지금 화면.
  const readUserView = useCallback(
    (cy: cytoscape.Core) => {
      const view = untouchedView(cy);
      return view ? view.userView : snapshotView(cy);
    },
    [untouchedView],
  );
  // 고른 타입·관계를 보이는 곳으로 옮기고 기록한다. 옆 패널이면 벗어난 만큼만, 아래 시트면 시트 위로 옮긴다(배율은 그대로).
  // 캔버스를 누르고 있으면 옮기지 않고 적어 둔다 — 손을 떼면 마저 옮긴다(releasePress).
  const revealTarget = useCallback(
    (cy: cytoscape.Core, target: cytoscape.CollectionReturnValue) => {
      revealOwedRef.current = null;
      skippedAtRef.current = pressViewRef.current;
      if (pressViewRef.current) return;
      const view = untouchedView(cy);
      const current = snapshotView(cy);
      const moved =
        dockedPanelWidth(cy.container()) > 0 ? panIntoView(cy, target, LAYOUT_PADDING) : panAboveSheet(cy, target.nodes().first());
      // 옮길 필요가 없어도 앞선 이동을 도중에 멈췄을 수 있으므로, 우리가 정한 화면이면 멈춘 자리로 기록을 고친다.
      if (view) appViewRef.current = { ...view, pan: moved ?? { ...cy.pan() }, forPanel: view.forPanel || moved !== null };
      else if (moved) appViewRef.current = { zoom: current.zoom, pan: moved, forPanel: true, userView: current };
    },
    [untouchedView],
  );
  // 상세가 닫혔다 — 시트·패널 때문에 정한 화면이면 사용자가 움직여 둔 화면(없으면 전체 맞춤)으로 되돌린다. 그 뒤 사용자가 움직였으면 그대로 둔다.
  const restoreAfterPanel = useCallback(
    (cy: cytoscape.Core) => {
      const view = untouchedView(cy);
      if (!view?.forPanel) return;
      if (!view.userView) {
        refitToView(cy);
        return;
      }
      cy.stop(true);
      cy.viewport(view.userView);
      appViewRef.current = null;
    },
    [refitToView, untouchedView],
  );
  // 캔버스 크기가 cytoscape 에 반영된 뒤의 처리(WD-1829) — 본문 크기와 캔버스 높이가 그대로면(sameAround) 본문 안에서 옆 패널이 붙거나
  // 떨어지고 목록이 접히거나 펼쳐진 것(WD-1869), 그 밖은 창·주변 배치가 바뀐 것이다.
  // userViewAtResize 는 첫 크기 알림 때의 사용자 화면(없었으면 null) — 그 뒤의 조작을 늦은 맞춤이 덮지 않게 견준다(WD-1851).
  const handleResized = useCallback(
    (cy: cytoscape.Core, userViewAtResize: GraphView | null) => {
      const size = readCanvasSize(cy);
      if (size.canvasW === 0) return; // 숨겨진 동안은 화면도 기록도 건드리지 않는다
      const last = fittedSizeRef.current;
      const sameAround =
        last !== null && last.bodyW === size.bodyW && last.bodyH === size.bodyH && last.canvasH === size.canvasH;
      const hasPanel = dockedPanelWidth(cy.container()) > 0 || sheetCoveredHeight(cy.container()) > 0;
      const owedView = revealOwedRef.current;
      revealOwedRef.current = null;
      const view = untouchedView(cy);
      // 고른 것을 옮긴 뒤(또는 옮기기를 미룬 뒤) 사용자가 화면을 움직였는가 — 그 화면은 다시 옮기지 않는다(WD-1851).
      const movedAfterOpen = !view && !(owedView && isSameView(snapshotView(cy), owedView));
      if (sameAround && last.canvasW === size.canvasW) {
        // 크기는 맞춘 때와 같다 — 그사이 미뤄 둔 일(닫은 뒤 되돌리기, 닫고 곧바로 다시 연 타입 옮기기)만 한다.
        if (!hasPanel) restoreAfterPanel(cy);
        const target = owedView && !movedAfterOpen ? focusedTarget(cy) : null;
        if (target) revealTarget(cy, target);
        return;
      }
      const userView = readUserView(cy);
      // 크기 알림 뒤에 사용자가 새로 확대·이동했는가(WD-1851). 알림 전에 움직여 둔 화면은 창이 바뀐 대로 다시 맞춘다.
      const movedSinceResize = userView !== null && (!userViewAtResize || !isSameView(userView, userViewAtResize));
      // 우리가 정한 화면 그대로거나, 창이 바뀌었는데 그 뒤 사용자가 움직이지 않았으면 새 크기에 다시 맞춘다.
      // 맞춘 기록이 없으면(숨은 동안 놓친 맞춤) 언제나 맞춘다.
      if (last === null || userView === null || (!sameAround && !movedSinceResize)) {
        refitToView(cy);
        return;
      }
      fittedSizeRef.current = size;
      if (!hasPanel) {
        restoreAfterPanel(cy);
        return;
      }
      // 창이 바뀌었거나 옮기기를 미룬 사이 사용자가 움직였으면 그 화면을 둔다. 미룬 것이 없으면(수정 모드 진입 등) 아래에서 가릴 때만 옮긴다.
      if (movedAfterOpen && (!sameAround || owedView)) return;
      // 사용자가 움직여 둔 화면에 패널이 붙었거나 시트 위 높이가 바뀌었다 — 배율은 두고 고른 것이 가릴 때만 옮긴다(닫을 때 돌아갈 화면은 revealTarget 이 적는다).
      const target = focusedTarget(cy);
      if (target) revealTarget(cy, target);
    },
    [focusedTarget, readUserView, refitToView, restoreAfterPanel, revealTarget, untouchedView],
  );
  // 고른 타입·관계를 보이게 한다. 크기 반영이 밀려 있으면 handleResized 에 맡긴다(WD-1829).
  const revealFocused = useCallback(
    (cy: cytoscape.Core) => {
      if (isResizePending(cy, fittedSizeRef.current)) {
        revealOwedRef.current = snapshotView(cy);
        return;
      }
      const target = focusedTarget(cy);
      if (target) revealTarget(cy, target);
    },
    [focusedTarget, revealTarget],
  );
  // tap 핸들러가 최신 콜백을 참조하도록 ref로 보관(핸들러는 mount 시 1회만 바인딩).
  const onTypeClickRef = useRef(onTypeClick);
  const editingRef = useRef(editing);
  const onSelectEntityRef = useRef(onSelectEntity);
  const onSelectRelationRef = useRef(onSelectRelation);
  const onCanvasPickRef = useRef(onCanvasPick);
  const onConnectRef = useRef(onConnect);
  const onRenameEntityRef = useRef(onRenameEntity);
  const onCreateEntityAtRef = useRef(onCreateEntityAt);
  // Delete 키 핸들러(mount 시 1회 바인딩, 아래)가 최신 콜백·선택 상태를 참조하기 위한 ref.
  const onRequestDeleteEntityRef = useRef(onRequestDeleteEntity);
  const onRequestDeleteRelationRef = useRef(onRequestDeleteRelation);
  const selectedRef = useRef(selected);
  // ehcomplete 핸들러(mount 시 1회 바인딩)가 드롭 시점의 최신 schema.entities를 참조하기 위한 ref
  // (리뷰 N-5) — 끝점 이름을 여기서 미리 확인해, 못 찾으면 pendingConnection 자체를 세우지 않는다.
  const schemaRef = useRef(schema);
  useEffect(() => {
    onTypeClickRef.current = onTypeClick;
    editingRef.current = editing;
    onSelectEntityRef.current = onSelectEntity;
    onSelectRelationRef.current = onSelectRelation;
    onCanvasPickRef.current = onCanvasPick;
    onConnectRef.current = onConnect;
    onRenameEntityRef.current = onRenameEntity;
    onCreateEntityAtRef.current = onCreateEntityAt;
    onRequestDeleteEntityRef.current = onRequestDeleteEntity;
    onRequestDeleteRelationRef.current = onRequestDeleteRelation;
    selectedRef.current = selected;
    schemaRef.current = schema;
    // 수정 모드는 편집 패널의 선택, 읽기 모드는 상세 패널의 타입(WD-1829).
    focusRef.current = editing ? (selected ?? null) : detailTypeId != null ? { kind: 'entity', id: detailTypeId } : null;
  }, [
    onTypeClick,
    editing,
    onSelectEntity,
    onSelectRelation,
    onCanvasPick,
    onConnect,
    onRenameEntity,
    onCreateEntityAt,
    onRequestDeleteEntity,
    onRequestDeleteRelation,
    selected,
    schema,
    detailTypeId,
  ]);

  // 드래그로 막 이어진 연결 — 관계명을 입력하는 CanvasInlineInput이 이 state가 있을 때만 뜬다.
  // 이중 제출 가드(submitting)는 커밋 중 입력을 잠가 같은 트리플이 두 번 POST되는 것을 막는다
  // (S2 최종 리뷰 I-2와 같은 결함 클래스, CreateRelationForm의 submitting과 동일한 이유).
  const [pendingConnection, setPendingConnection] = useState<PendingConnection | null>(null);
  // 더블클릭 리네임/생성(S3 Task 3) — pendingConnection과 별개 state다(제스처 트리거가 다르다:
  // ehcomplete vs dbltap). 세 pending 중 최대 하나만 열려 있어야 하므로(브리프 설계 노트 — 입력이
  // 열려 있는 동안 다른 캔버스 제스처가 개입하지 않게 하라) mount 시 1회 바인딩되는 dbltap
  // 핸들러들은 아래 pendingAnyRef로 셋을 한꺼번에 확인한다.
  const [pendingRename, setPendingRename] = useState<PendingRename | null>(null);
  // 만드는 중인 타입은 자리만 있으면 된다(이름은 아직 모른다).
  const [pendingCreate, setPendingCreate] = useState<CanvasAnchor | null>(null);
  // WD-1734: 이름 입력이 낸 저장을 놓는 함수. 'reverted'(취소)는 그 칸의 실패·충돌을 거두고, 'unmounted' 는 실패를 칩 「재시도」에 남긴다.
  const renameReleaseRef = useRef<ReleaseCell | null>(null);
  const ownRenameInputRef = useRef<HTMLInputElement>(null);
  const renameInput = renameInputRef ?? ownRenameInputRef;
  const closeRename = useCallback((why: Parameters<ReleaseCell>[0]) => {
    renameReleaseRef.current?.(why);
    renameReleaseRef.current = null;
    setPendingRename(null);
  }, []);
  useEffect(() => () => renameReleaseRef.current?.('unmounted'), []);
  // submitting은 세 흐름(connect/rename/create)이 공유한다 — hasAnyPendingInput() 가드(세 dbltap/tap/
  // ehcomplete 핸들러 전부에 적용, 리뷰 I-1)가 상호 배타를 보장하므로 동시에 두 CanvasInlineInput이 뜨는
  // 경우가 없다. 흐름별로 나눌 이유가 없고, 나누면 "이중 제출 가드가 흐름마다 따로 있다 = 하나만 고치고
  // 나머지를 잊는다"는 실수 표면만 넓어진다.
  const [submitting, setSubmitting] = useState(false);
  // dbltap 핸들러(mount 시 1회 바인딩)가 "이미 다른 인라인 입력이 열려 있는가"를 최신 값으로 보기
  // 위한 ref 묶음 — 위 state들은 렌더 시점 값이라 mount 시 바인딩된 핸들러 클로저 안에서는 항상 최초
  // (null) 값으로 고정돼 있다.
  const pendingConnectionRef = useRef(pendingConnection);
  const pendingRenameRef = useRef(pendingRename);
  const pendingCreateRef = useRef(pendingCreate);
  useEffect(() => {
    pendingConnectionRef.current = pendingConnection;
    pendingRenameRef.current = pendingRename;
    pendingCreateRef.current = pendingCreate;
  }, [pendingConnection, pendingRename, pendingCreate]);
  const hasAnyPendingInput = useCallback(
    () => pendingConnectionRef.current != null || pendingRenameRef.current != null || pendingCreateRef.current != null,
    [],
  );

  // 옆에 패널이 없을 때 캔버스에서 누른 타입·관계 — 아직 선택을 알리지 않은 대상과 그 예약(WD-1869). 바로 알리면 패널이 붙어
  // 배치가 바뀌어 두 번 누르기의 두 번째 누름이 대상을 비낀다. focused 는 누를 때 초점이 있던 곳이다 — 캔버스를 눌러도 그 초점은
  // 그대로 남으므로, 그 뒤 다른 칸으로 옮겨 갔는지를 이것과 견준다. 인라인 입력을 거쳤으면 null 이다.
  const waitingSelectRef = useRef<{ target: SchemaGraphSelection; focused: Element | null } | null>(null);
  const selectTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dropWaitingSelect = useCallback(() => {
    clearTimeout(selectTimerRef.current);
    waitingSelectRef.current = null;
  }, []);
  // 늦춘 선택을 버리고, 알리지 못한 누름의 눌린 표시를 지운다(WD-1869). shown 은 대신 표시할 선택이다.
  const discardWaitingSelect = useCallback(
    (shown: SchemaGraphSelection | null | undefined) => {
      if (waitingSelectRef.current == null) return;
      dropWaitingSelect();
      if (cyRef.current) applySelection(cyRef.current, shown);
    },
    [dropWaitingSelect],
  );
  /** 캔버스에 표시할 선택 — 아직 알리지 않은 누름이 있으면 그것이다. 앞 선택이 풀리거나 다시 그려도 눌린 표시를 지킨다(WD-1869). */
  const shownSelection = useCallback(() => waitingSelectRef.current?.target ?? selectedRef.current, []);
  /** 캔버스에서 고른 타입·관계를 페이지에 알린다. */
  const notifySelect = useCallback(({ kind, id }: SchemaGraphSelection) => {
    if (kind === 'entity') onSelectEntityRef.current?.(id);
    else onSelectRelationRef.current?.(id);
  }, []);
  // 늦춘 선택을 지금 알리고 그 대상을 돌려준다(WD-1869). 수정 모드가 꺼졌거나, 캔버스가 다른 온톨로지의 옛 그래프거나, 대상이
  // 지워졌으면 버리고 null 이다. 캔버스 요소는 스키마보다 늦게 바뀌므로 지워졌는지는 스키마로 본다.
  const flushWaitingSelect = useCallback(() => {
    const target = waitingSelectRef.current?.target;
    if (!target) return null;
    const { entities, relations } = schemaRef.current;
    const exists = (target.kind === 'entity' ? entities : relations).some((item) => item.id === target.id);
    if (!editingRef.current || staleCanvasRef.current || !exists) {
      discardWaitingSelect(selectedRef.current);
      return null;
    }
    dropWaitingSelect();
    notifySelect(target);
    return target;
  }, [discardWaitingSelect, dropWaitingSelect, notifySelect]);
  // 두 번 누르기 간격 뒤에 알린다(WD-1869). 그때 인라인 입력이 열려 있거나 캔버스를 누르고 있으면 들고만 있고,
  // 입력이 닫히거나(hasInlineInput effect) 손을 뗄 때(releasePress) 다시 예약한다.
  const scheduleSelect = useCallback(() => {
    clearTimeout(selectTimerRef.current);
    if (waitingSelectRef.current == null) return;
    selectTimerRef.current = setTimeout(() => {
      const waiting = waitingSelectRef.current;
      if (!waiting || hasAnyPendingInput() || pressViewRef.current) return;
      // 누른 뒤 다른 칸(목록 검색 등)으로 옮겨 치는 중이면 버린다 — 선택하면 목록이 접혀 치던 글자와 초점이 사라진다.
      const active = document.activeElement;
      if (active !== waiting.focused && isEditableTarget(active)) discardWaitingSelect(selectedRef.current);
      else flushWaitingSelect();
    }, REVEAL_SELECTED_DELAY_MS);
  }, [discardWaitingSelect, flushWaitingSelect, hasAnyPendingInput]);
  // 수정 모드에서 캔버스의 타입·관계를 눌렀다. 옆에 패널이 붙어 있으면 눌러도 배치가 그대로라 바로 알린다. 없으면 두 번 누르기
  // 간격만큼 늦추고, 그사이 다시 누르면 마지막 것만 남긴다(WD-1869). 눌린 표시(:selected)는 cytoscape 가 바로 그린다.
  const pickOnCanvas = useCallback(
    (cy: cytoscape.Core, target: SchemaGraphSelection) => {
      dropWaitingSelect();
      if (dockedPanelWidth(cy.container()) > 0) {
        notifySelect(target);
        return;
      }
      waitingSelectRef.current = { target, focused: document.activeElement };
      onCanvasPickRef.current?.();
      scheduleSelect();
    },
    [dropWaitingSelect, notifySelect, scheduleSelect],
  );

  // 늦추거나 못 한 이동을 마저 한다(WD-1829). 그사이 사용자가 끌거나 확대했으면(또는 다른 맞춤이 돌았으면) 그 화면을 지킨다.
  // 아직 누르고 있으면 뗄 때, 이름 입력이 떠 있으면 닫힐 때 다시 본다 — 이름을 치는 동안 도식과 입력이 저절로 움직이지 않게.
  const resumeSkipped = useCallback(
    (cy: cytoscape.Core) => {
      const skippedAt = skippedAtRef.current;
      if (!skippedAt || pressViewRef.current) return;
      if (pendingConnectionRef.current || pendingRenameRef.current || pendingCreateRef.current) return;
      skippedAtRef.current = null;
      if (layoutPendingRef.current) return;
      // 앞선 이동이 아직 도는 중이면 사용자가 움직인 화면이 아니다 — 누르거나 확대했으면 이동이 먼저 멈춘다(holdView).
      if (cy.animated() || isSameView(skippedAt, snapshotView(cy))) revealFocused(cy);
    },
    [revealFocused],
  );

  // 요소(노드/엣지) — 노드 색은 테마·타입별 entityColorSet으로 미리 계산해 data에 싣는다.
  // 노드 id = entityTypeId(S3 Task 1): 예전엔 cy-id가 타입 "이름"이라 리네임 시 relations[].subject/object
  // remap이 entities[].type과 한 순간이라도 어긋나면 cytoscape가 add() 즉시 예외를 던져 PageErrorBoundary
  // 까지 크래시가 번지는 결함(S2 리뷰 C-2)이 있었다. id는 리네임으로 바뀌지 않으므로 이 이관으로 그
  // 크래시 부류 자체가 사라진다 — remap 코드(useOntologyElement.ts)는 ModelOutline 등 이름 표시 소비자를
  // 위해 그대로 둔다(이 컴포넌트만 이름 정합성 의존을 끊는다). 드릴다운(onTypeClick)은 여전히 타입
  // "이름"을 기대하므로 노드 tap 핸들러에서 data('label')로 따로 조회한다.
  // entityId/relationId(S2): 편집 모드 선택 동기화용 — id가 있는 정상 경로에서는 노드 id(entityTypeId)와
  // entityId 값이 같아지지만, 폴백 분기(`name:${type}`)에서는 entityId가 undefined라 서로 다르다.
  // 선택 동기화 effect가 쓰는 셀렉터(cy.nodes('[entityId = N]'))를 건드리면 회귀 원인이 두 갈래가
  // 되므로 필드는 유지한다.
  // 타입 필터(#411) — activeTypes가 null 이거나 안 넘어오면 전체 활성, 빈 Set 이면 모두 비활성(WD-1641; TypeFilterPanel/InstanceGraph와
  // 동일 규약). activeEntities 는 data-node-count 가, activeRelations 는 대체 목록의 「관계 N개」 라벨이 참조한다 —
  // 대체 목록(keyboardItems, WD-1701)·요약 aria-label 은 검색까지 반영한 searchedEntities 를 봐서
  // 「타입 N개」와 실제 항목 수가 검색 중에도 일치한다.
  // 캔버스는 전체 스키마로 요소를 만들고 숨김 클래스로 거르므로 이 집합을 쓰지 않는다.
  // isTypeActive(type)은 "사용자가 이 타입을 껐는가"만 판단한다.
  const isTypeActive = useCallback((type: string) => !activeTypes || activeTypes.has(type), [activeTypes]);
  const activeEntities = useMemo(() => schema.entities.filter((e) => isTypeActive(e.type)), [schema.entities, isTypeActive]);
  const activeRelations = useMemo(
    () => schema.relations.filter((r) => isTypeActive(r.subject) && isTypeActive(r.object)),
    [schema.relations, isTypeActive],
  );

  // WD-1697: 검색어 반영 개수 — 칩 필터를 통과한 목록에서 검색어로 한 번 더 거른다(두 조건의 교집합).
  // 일치 규칙은 패널·아웃라인과 똑같이 맞춘다(trim + 소문자 부분일치, 관계는 「주어 → 관계 → 목적어」 문자열) —
  // 규칙이 다르면 낭독 개수와 화면 목록 개수가 어긋난다. 타입 검색은 관계 수를 바꾸지 않는다(아웃라인의 두 검색이 독립이라).
  const trimmedTypeSearch = typeSearch.trim();
  const trimmedRelationSearch = relationSearch.trim();
  const typeQuery = trimmedTypeSearch.toLowerCase();
  const relationQuery = trimmedRelationSearch.toLowerCase();
  const searchedEntities = useMemo(
    () => (typeQuery === '' ? activeEntities : activeEntities.filter((e) => e.type.toLowerCase().includes(typeQuery))),
    [activeEntities, typeQuery],
  );
  const searchedRelations = useMemo(
    () =>
      relationQuery === ''
        ? activeRelations
        : activeRelations.filter((r) => `${r.subject} → ${r.relation} → ${r.object}`.toLowerCase().includes(relationQuery)),
    [activeRelations, relationQuery],
  );
  // 검색 0건 — 패널·아웃라인이 자기 0건 안내(SearchNoResult, role=status)를 내므로 이 영역은 비워 polite 안내가 겹치지 않게 한다.
  const searchHasNoResult =
    (typeQuery !== '' && searchedEntities.length === 0) || (relationQuery !== '' && searchedRelations.length === 0);

  // 타입을 모두 끈 상태 — 「선택한 타입이 없습니다.」 오버레이(WD-1641)와 필터 결과 안내가 같은 조건을 쓴다.
  const noTypesSelected = activeEntities.length === 0 && schema.entities.length > 0;

  // WD-1660: 타입 필터가 바뀌면 남은 타입·관계 수를 스크린리더에 한 번 안내한다 — 칩 토글은 화면의 수만 바꿔 낭독되지 않았다.
  // - 직전 activeTypes 를 상태에 함께 두고 렌더 중에 비교한다(React 「prop 이 바뀔 때 상태 조정」 패턴) — 집합이 바뀐 렌더에서만 안내한다.
  //   처음 열 때와, 필터 없이(전체) 스키마만 바뀔 때는 읽지 않는다(소음 방지).
  //   필터가 걸린 상태에서 타입을 추가·삭제·이름 변경하면 #412 동기화(OntologyPage)가 activeTypes 를 새 집합으로 바꾸므로
  //   그때는 바뀐 개수를 한 번 안내한다 — 실제로 필터 결과가 바뀐 것이라 그대로 둔다.
  // - 문구는 안내 시점에 굳혀 상태에 둔다 — 렌더마다 개수로 만들면 이후 스키마 편집에도 같은 영역이 바뀌어 다시 낭독된다.
  // - 타입을 모두 끄면 문구를 비운다 — 오버레이가 자기 status 로 안내하므로 0개 안내까지 내면 polite 안내 둘이 겹친다(낡은 개수도 남기지 않는다).
  // - seq 는 DelayedStatus 의 announceKey 라서 같은 문구(끄고 켜기를 반복)도 다시 낭독된다.
  // WD-1697: 같은 방식으로 타입·관계 검색어(trim 한 값)도 상태에 함께 두고 비교한다 — 검색으로 목록이 줄거나 늘 때도 한 번 안내한다.
  // - trim 한 값으로 비교하므로 공백만 바꾸는 입력은 안내하지 않는다. 검색어를 지우면(빈 값) 칩 기준 전체 개수를 다시 안내한다.
  // - 검색어 비교는 trim+소문자 값(typeQuery·relationQuery)으로 한다 — 대소문자만 바꿔 결과가 같을 때 같은 개수를 다시 낭독하지 않게 한다.
  // - 한 렌더에서 여럿이 바뀌면 칩 → 타입 검색 → 관계 검색 순으로 첫 것의 접두사를 쓴다(개수는 언제나 두 조건의 교집합).
  // - 검색 0건이면 문구를 비운다(위 searchHasNoResult — 0건 안내와 겹치지 않게, 칩 0개와 같은 규약).
  const [filterAnnouncement, setFilterAnnouncement] = useState({
    types: activeTypes,
    typeSearch: typeQuery,
    relationSearch: relationQuery,
    text: '',
    seq: 0,
  });
  const typesChanged = filterAnnouncement.types !== activeTypes;
  const typeSearchChanged = filterAnnouncement.typeSearch !== typeQuery;
  const relationSearchChanged = filterAnnouncement.relationSearch !== relationQuery;
  if (typesChanged || typeSearchChanged || relationSearchChanged) {
    const prefix = typesChanged ? '타입 필터 적용' : typeSearchChanged ? '타입 검색' : '관계 검색';
    setFilterAnnouncement({
      types: activeTypes,
      typeSearch: typeQuery,
      relationSearch: relationQuery,
      text:
        noTypesSelected || searchHasNoResult
          ? ''
          : `${prefix} — 지식 모델 타입 ${searchedEntities.length}개, 관계 ${searchedRelations.length}개`,
      seq: filterAnnouncement.seq + 1,
    });
  }

  const nextElements = useMemo(() => {
    // WD-1281: 타입 필터는 여기서 걸러 내지 않는다 — 스키마 전체로 요소를 만들고, 필터는 별도 effect 가
    // 숨김 클래스(filtered-out)로 처리한다(칩 토글마다 요소를 지우고 다시 만들지 않기 위해).
    // 따라서 아래 orphaned 경고는 필터와 무관하게 데이터 정합성만 본다.
    // id 해소 — 서버는 항상 채워 주지만 타입상 옵셔널이라(레거시 목 데이터) 폴백이 필요하다.
    // 폴백 id에 접두사를 붙이는 이유: 숫자 id와 섞였을 때 "3"(진짜 id)과 이름이 "3"인 타입이 충돌하는
    // 것을 막는다. Number()로 되돌릴 수 없는 형태여야 호출부가 조용히 잘못된 id를 보내지 않는다.
    const nodeIdFor = (id: number | undefined, type: string) => (id != null ? String(id) : `name:${type}`);
    const idByName = new Map(schema.entities.map((e) => [e.type, nodeIdFor(e.id, e.type)]));
    const nodes = schema.entities.map((e) => {
      // #377: 테두리는 base(500)가 아니라 윤곽선 색을 쓴다 — base는 라이트 tint 배경 위에서
      // Cause 2.15 / Equipment 2.54:1로 SC 1.4.11(3:1)에 미달한다.
      const { text, base } = palette.colorSet(e.type, isDark);
      return {
        data: {
          id: nodeIdFor(e.id, e.type),
          label: e.type,
          // WD-1070: 불투명 base — 옅기는 스타일시트의 background-opacity 가 맡는다(rgba 알파는 cytoscape 가 무시).
          bg: base,
          border: palette.contour(e.type, isDark),
          text,
          entityId: e.id,
        },
      };
    });
    // 노드 id 집합 — 엣지의 source/target이 실제로 존재하는 노드를 가리키는지 여기서 검증한다.
    // entities/relations는 캐시 낙관적 갱신(useOntologyElement.ts)이 개별 업데이터마다 손으로 유지하는데,
    // 그중 하나라도 relations[].subjectTypeId/objectTypeId를 놓치면(S2 Task 4 리뷰 C-2·N-3, 관계
    // 편집이 S2 Task 5에서 이 표면을 다시 연다 — 이 파일에는 S3 Task 1~4 주석도 섞여 있어 슬라이스를
    // 명시한다, 최종 리뷰 M-7) 존재하지 않는 노드를 잇는 엣지가 생긴다. cytoscape는 그런 엣지를
    // add()하는 즉시 예외를 던져 PageErrorBoundary까지 크래시가 번진다 — 방어망은 "이런 데이터가 생기지
    // 않게" 하는 게 아니라(그건 각 업데이터의 몫) "생기더라도 페이지 전체가 죽지 않게" 거르는 것이다.
    const nodeIds = new Set(nodes.map((n) => n.data.id));
    const orphaned: string[] = [];
    const edges = schema.relations
      .map((r, i) => ({
        data: {
          // 관계 id 로 이름 짓는다(WD-1722) — 순번(t0…)은 온톨로지마다 겹쳐, 온톨로지를 바꿀 때 이전 그래프를 남긴 채 새 엣지를 넣을 수 없다.
          id: r.id != null ? `r${r.id}` : `t${i}`,
          // subjectTypeId/objectTypeId가 있어도 그 id가 실제 노드 집합에 없으면(entities[].id가 비어
          // `name:` 폴백 노드로 렌더된 상황과 relations[]는 id가 채워진 상황이 섞이는 경우 — 실제
          // 발생 경로는 확인되지 않았지만 이관 전에는 양쪽 다 이름 기반이라 생기지 않던 조합이다) 이름
          // 폴백으로 재해소한다. 이 가드가 없으면 그런 조합에서 엣지가 전량 고아로 걸러진다.
          source: r.subjectTypeId != null && nodeIds.has(String(r.subjectTypeId)) ? String(r.subjectTypeId) : idByName.get(r.subject),
          target: r.objectTypeId != null && nodeIds.has(String(r.objectTypeId)) ? String(r.objectTypeId) : idByName.get(r.object),
          label: r.relation,
          relationId: r.id,
        },
        // 경고 문구용 — id만으로는 무엇이 걸러졌는지 사람이 추적하기 어려워 이름도 함께 들고 있는다.
        subjectName: r.subject,
        objectName: r.object,
      }))
      .filter((e) => {
        const valid = e.data.source != null && e.data.target != null && nodeIds.has(e.data.source) && nodeIds.has(e.data.target);
        if (!valid) orphaned.push(`${e.data.id}(${e.subjectName} → ${e.objectName})`);
        return valid;
      })
      .map(({ data }) => ({ data }));
    // 조용히 유실시키지 않는다 — 걸러진 엣지가 있으면 원인 추적이 가능하도록 흔적을 남긴다.
    if (orphaned.length > 0) {
      console.warn(
        `[SchemaGraph] 존재하지 않는 노드를 가리키는 관계 ${orphaned.length}건을 캔버스에서 제외했습니다: ${orphaned.join(', ')}`,
      );
    }
    return { nodes, edges };
  }, [schema.entities, schema.relations, isDark, palette]);
  // WD-1742: 속성은 캔버스에 그리지 않는데도 속성을 고치면 schema.entities 참조가 바뀌어 요소를 지우고 다시 넣고 재배치했다.
  // 내용(JSON)이 같으면 같은 참조가 나오게 해 요소 effect 가 돌지 않게 한다. 요소는 문자열·숫자뿐인 순수 데이터라 JSON 으로 옮겨도 같다
  // (id 없는 항목의 undefined 키만 빠지고, 읽으면 똑같이 undefined 다).
  const elementsKey = useMemo(() => JSON.stringify(nextElements), [nextElements]);
  const elements = useMemo(() => JSON.parse(elementsKey) as typeof nextElements, [elementsKey]);

  // cy 인스턴스 생성(mount 시 1회) — tap 핸들러 바인딩 + dev용 window 노출. unmount 시 파기.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const cy = cytoscape({
      container,
      minZoom: 0.2,
      maxZoom: 2.5,
      wheelSensitivity: 0.2,
      autoungrabify: true, // 편집 모드에서도 노드 위치는 조작 대상이 아님 — 레이아웃은 항상 computeSchemaLayout 이 계산한다
    });
    // 저절로 옮기는 도중이면 그 자리에 멈추고, 우리가 정한 화면이면 멈춘 자리로 기록을 고친다. 멈췄으면 true.
    const holdView = () => {
      if (!cy.animated()) return false;
      const view = untouchedView(cy);
      cy.stop(true);
      if (view) appViewRef.current = { ...view, pan: { ...cy.pan() } };
      return true;
    };
    // 누르거나 휠을 굴리면 이동을 멈춘다 — 끄는 손·확대와 이동이 서로 밀지 않고, 이름 입력이나 관계의 끝점이
    // 누른 뒤 움직이는 타입에서 떨어지지 않게(WD-1829).
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
    // 두 번 누르기의 두 번째 누름이 빗나가지 않게 늦추고, 다시 누르면 다음에 뗄 때로 미룬다.
    const scheduleResume = () => {
      clearTimeout(resumeTimer);
      if (skippedAtRef.current) resumeTimer = setTimeout(() => resumeSkipped(cy), REVEAL_SELECTED_DELAY_MS);
    };
    const startPress = () => {
      clearTimeout(resumeTimer);
      const held = holdView();
      pressViewRef.current ??= snapshotView(cy);
      if (held) skippedAtRef.current = pressViewRef.current;
    };
    cy.on('tapstart', startPress);
    // 휠과 사파리 트랙패드 핀치(gesturestart)는 cytoscape 가 container 의 캡처 단계에서 먼저 받아 확대한다. 그 전에 멈추려고
    // 부모의 캡처 단계에서 듣는다. 옆으로 굴리기·확대 한계처럼 화면이 그대로인 휠이면 못 한 이동을 마저 한다.
    const zoomArea = container.parentElement;
    const holdForZoom = () => {
      if (!holdView()) return;
      skippedAtRef.current = snapshotView(cy);
      scheduleResume();
    };
    zoomArea?.addEventListener('wheel', holdForZoom, { capture: true, passive: true });
    zoomArea?.addEventListener('gesturestart', holdForZoom, { capture: true, passive: true });
    // 두 손가락이 한꺼번에 닿으면 cytoscape 가 tapstart 를 내지 않아 직접 듣는다.
    const onTouchStart = (event: TouchEvent) => {
      if (container.contains(event.target as Node)) startPress();
    };
    zoomArea?.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    // 손을 떼면 그 누름 때문에 못 한 이동을 마저 한다. 캔버스를 누른 손가락이 남아 있으면 아직 뗀 것이 아니다.
    const releasePress = (event?: Event) => {
      const touches = event?.type === 'touchend' ? Array.from((event as TouchEvent).touches) : [];
      if (touches.some((touch) => container.contains(touch.target as Node))) return;
      pressViewRef.current = null;
      scheduleResume();
      // 누르고 있어 미룬 선택 알림을 다시 예약한다(WD-1869).
      scheduleSelect();
    };
    cy.on('tapend', (evt) => releasePress(evt.originalEvent));
    // 터치가 취소되거나 두 손가락을 함께 떼면 cytoscape 가 tapend 를 내지 않아 누름 표시가 남는다 — window 에서도 푼다.
    window.addEventListener('touchcancel', releasePress);
    window.addEventListener('touchend', releasePress);
    // 타입 노드 tap — 편집 모드면 인스펙터 선택(숫자 id), 아니면 기존 드릴다운(타입 이름)으로 분기.
    // 인라인 입력(연결/리네임/생성)이 열려 있는 동안에는 개입하지 않는다(브리프 설계 노트). 평범한
    // blur 취소 구간(입력이 아직 응답을 기다리지 않는 상태)에서는 이 가드가 실제로는 발동하지 않는다
    // — mousedown이 tap보다 먼저 입력의 onBlur→onCancel→setPendingRename(null)을 그 자리에서 flush
    // 시켜, cytoscape의 'tap'이 도달할 때는 이미 pendingRenameRef.current가 null이기 때문이다(가드가
    // 있든 없든 "선택 전환"은 그대로 일어난다). 가드가 진짜로 막아 주는 구간은 disabled(제출 중)다 —
    // 그때는 CanvasInlineInput의 onBlur 핸들러(`!committingRef.current && !disabled`일 때만 onCancel)가
    // 취소를 발동시키지 않으므로 pendingRename이 살아 있고, 그 상태에서 다른 노드를 tap하면 이 가드가
    // 없으면 리네임 응답을 기다리는 도중에 선택이 갈아치워진다.
    // 막은 누름의 눌린 표시를 되돌린다(WD-1869) — cytoscape 는 tap 을 알린 뒤 같은 이벤트 안에서 누른 것을 스스로 :selected 로
    // 만들므로 그 뒤에 한다. 두면 고르지 않은 것이 골라진 것처럼 보인다.
    const undoPressedMark = () =>
      queueMicrotask(() => {
        if (editingRef.current && !cy.destroyed()) applySelection(cy, shownSelection());
      });
    cy.on('tap', 'node', (evt) => {
      if (staleCanvasRef.current) return;
      if (hasAnyPendingInput()) {
        undoPressedMark();
        return;
      }
      if (editingRef.current) {
        const entityId = evt.target.data('entityId') as number | undefined;
        if (entityId == null) return;
        pickOnCanvas(cy, { kind: 'entity', id: entityId });
        return;
      }
      // 드릴다운 소비자(OntologyPage.drillDown)는 타입 "이름"을 기대한다 — id() 대신 data('label')을
      // 넘긴다. 이 한 줄을 놓치면 인스턴스 탭이 숫자 id를 타입 이름으로 잘못 조회한다.
      onTypeClickRef.current?.(evt.target.data('label') as string);
    });
    // 관계 엣지 tap — 편집 모드에서만 의미가 있다(read 모드는 엣지에 상호작용이 없었다).
    // 인라인 입력이 저장 중일 때의 규칙은 위 노드 tap 과 같다 — 선택이 바뀌면 패널이 붙어 저장을 기다리는 도식과 입력이 움직인다(WD-1869).
    cy.on('tap', 'edge', (evt) => {
      if (!editingRef.current || staleCanvasRef.current) return;
      if (hasAnyPendingInput()) {
        undoPressedMark();
        return;
      }
      const relationId = evt.target.data('relationId') as number | undefined;
      if (relationId == null) return;
      pickOnCanvas(cy, { kind: 'relation', id: relationId });
    });

    // 노드 더블클릭 → 리네임 인라인 입력(S3 Task 3). 이벤트 이름은 추측이 아니라 cytoscape 소스
    // (node_modules/cytoscape/dist/cytoscape.cjs.js — 마우스 경로는 downHandler의 'dblclick'/'dbltap'/
    // 'vdblclick' 트리거, 터치 경로는 touchmoveHandler의 'dbltap'/'vdblclick' 트리거)에서 직접 확인했다.
    // 두 경로 모두 첫 번째 클릭에서 'tap'을 먼저 쏘고(위 tap 핸들러가 그대로 선택을 수행한다) 두 번째
    // 클릭이 cy.multiClickDebounceTime()(기본 250ms) 안에 들어오면 그 뒤에 'dbltap'을 추가로 쏜다 —
    // 즉 단일 tap 선택과 dbltap 리네임은 같은 제스처 안에서 서로 다른 시점에 발생해 충돌하지 않는다
    // (첫 tap이 이미 선택을 끝낸 뒤 dbltap이 리네임 입력을 연다 — 부수효과로 선택도 함께 이뤄질 뿐
    // 막을 이유가 없다). 옆 패널이 없으면 선택 알림은 늦춰져 있다가 이 입력이 닫힌 뒤에 나간다(WD-1869).
    cy.on('dbltap', 'node', (evt) => {
      if (!editingRef.current || staleCanvasRef.current) return;
      if (hasAnyPendingInput()) return;
      // onRenameEntity가 없는 소비자에서는 애초에 pendingRename을 세우지 않는다(리뷰 M-6) —
      // ehcomplete가 끝점 이름을 못 찾으면 pendingConnection을 세우지 않는 것과 같은 방침. 콜백이
      // 없는데 열어 버리면 Enter 시 handleRenameCommit이 committingRef만 세운 채 조용히 return해
      // onBlur 취소 경로가 죽고 입력이 캔버스에 눌러앉는다.
      if (!onRenameEntityRef.current) return;
      const entityId = evt.target.data('entityId') as number | undefined;
      // 폴백 노드(`name:` 접두사, id 없음)는 리네임 대상 API(entityTypeId)가 없다 — 애초에 열지 않는다.
      if (entityId == null) return;
      const label = evt.target.data('label') as string;
      setPendingRename({ entityTypeId: entityId, currentName: label, anchor: nodeAnchor(evt.target) });
    });

    // 빈 캔버스 더블클릭 → 타입 추가 인라인 입력(S3 Task 3). 셀렉터 없이 core에 바인딩하면 노드
    // dbltap도 버블링돼 함께 들어오므로 evt.target === cy(배경 자체)일 때만 반응한다 — 흔한 cytoscape
    // "배경 클릭" 판별 패턴. evt.position은 누른 곳의 모델 좌표다 — 화면 좌표는 AnchoredInlineInput이 그때그때 잰다.
    cy.on('dbltap', (evt) => {
      if (!editingRef.current) return;
      if (evt.target !== cy) return;
      if (hasAnyPendingInput()) return;
      // onCreateEntityAt이 없는 소비자에서는 애초에 pendingCreate를 세우지 않는다(리뷰 M-6, 위
      // 노드 dbltap 핸들러와 동일한 이유).
      if (!onCreateEntityAtRef.current) return;
      setPendingCreate({ point: { ...evt.position } });
    });

    // 드래그 관계 연결(S3 Task 2) — cy 인스턴스당 1회만 만든다(effect 자체가 mount 시 1회이므로
    // 이 안에서 만들면 재마운트마다 새로 생기지만 중복 등록되지는 않는다. cytoscape.use(edgehandles)
    // 쪽의 "모듈 스코프 1회" 요구와는 다른 문제 — 그건 라이브러리 등록, 이건 인스턴스 생성).
    const eh = cy.edgehandles({
      // 자기 자신에게 연결(재귀 관계)은 온톨로지에서 정상이고 백엔드 OntologyRules에도 막는 규칙이
      // 없다(직접 확인) — 프론트가 독자적으로 막지 않는다(브리프 설계 노트). id가 없는 폴백 노드
      // (`name:` 접두사, elements useMemo 참고)만 Number.isFinite로 걸러 연결 대상에서 뺀다 — 그런
      // 노드는 실제 entityTypeId가 없어 CreateRelationRequest를 만들 수 없다.
      canConnect: (source, target) => Number.isFinite(Number(source.id())) && Number.isFinite(Number(target.id())),
      // 드래그 중 보여줄 임시 엣지 — ehcomplete에서 즉시 remove()하므로 데이터 내용은 무관하다.
      edgeParams: () => ({ data: {} }),
    });
    ehRef.current = eh;

    // 드롭 완료 — 임시 엣지를 즉시 지운다(캔버스의 진실 원본은 서버 응답 → 캐시 → elements
    // useMemo다. 지우지 않으면 성공 시 엣지가 두 개가 되고, 취소·실패 시 서버에 없는 엣지가 남는다).
    cy.on('ehcomplete', (_evt, sourceNode: cytoscape.NodeSingular, targetNode: cytoscape.NodeSingular, addedEdge: cytoscape.EdgeSingular) => {
      addedEdge.remove();
      // 다른 인라인 입력(리네임/생성)이 이미 열려 있으면 세 번째를 겹쳐 띄우지 않는다(리뷰 I-1) —
      // 특히 disabled(제출 중) 구간은 CanvasInlineInput의 onBlur 핸들러가 취소를 꺼 둬(committingRef
      // 조건) 사용자가 그 사이 드래그로 관계를 그어도 임시 엣지 제거만으로는 이 경로를 막지 못한다.
      if (hasAnyPendingInput() || staleCanvasRef.current) return;
      const subjectTypeId = Number(sourceNode.id());
      const objectTypeId = Number(targetNode.id());
      // canConnect가 이미 걸렀어야 하지만(폴백 노드 배제), 그 규칙이 나중에 느슨해지더라도 이
      // 시점에서 다시 한번 방어한다 — CreateRelationRequest는 숫자 id가 필수다.
      if (!Number.isFinite(subjectTypeId) || !Number.isFinite(objectTypeId)) return;
      // 끝점 이름을 여기서 미리 확인한다(리뷰 N-5) — schema.entities에 없으면(동시 편집으로 그
      // 사이 타입이 삭제된 등 드문 레이스) pendingConnection 자체를 세우지 않는다. 렌더 시점에 매번
      // 다시 찾다가 ''로 폴백하면 validateTripleUniqueness가 ''끼리 비교해 통과해 버려 서버 UNIQUE
      // 제약 문구가 노출되는 경로가 열린다.
      const subjectName = schemaRef.current.entities.find((e) => e.id === subjectTypeId)?.type;
      const objectName = schemaRef.current.entities.find((e) => e.id === objectTypeId)?.type;
      if (!subjectName || !objectName) return;
      // 여기서는 관계명을 아직 모른다(CanvasInlineInput 커밋 시점에야 정해진다) — onConnect는
      // "저장" 콜백이라 이 시점엔 부르지 않는다. 다른 패널을 닫는 등의 부수효과가 필요하면
      // OntologyPage가 onConnect의 성공 경로 안에서 처리한다(브리프 설계 노트).
      setPendingConnection({ subjectTypeId, objectTypeId, subjectName, objectName, anchor: nodeAnchor(targetNode) });
    });

    cyRef.current = cy;
    // dev 서버와 E2E 빌드(preview 포함)에서만 노출한다 — 운영 번들에서는 빠진다(WD-257)
    if (import.meta.env.DEV || __E2E__) {
      (window as unknown as { __ontologySchemaCy?: cytoscape.Core }).__ontologySchemaCy = cy;
    }

    // 컨테이너 크기 변화(창 리사이즈·사이드바 토글) 대응 — 최초 fit 이후 재측정·재맞춤이 없으면 잘린다.
    let fitTimer: ReturnType<typeof setTimeout> | undefined;
    let cancelResize: (() => void) | undefined;
    const judgeResize = createHideAwareResize();
    // WD-1851: 늦춘 맞춤을 예약한 첫 크기 알림 때의 사용자 화면 — 맞출 때와 견준다. undefined = 예약 없음.
    let userViewAtResize: GraphView | null | undefined;
    // 숨는 순간의 구성과 노드 좌표 — 돌아와 구성이 같으면 좌표를 되돌리고, 달라졌으면 다시 배치한다(WD-1786)
    // undefined = 보이는 중, null = 숨었지만 그때 배치 전이라 남길 것이 없음(돌아와 다시 배치한다)
    let atHide: { signature: string; positions: Map<string, cytoscape.Position> } | null | undefined;
    /** 숨는 첫 알림에서만 정한다. 뒤따르는 알림의 좌표는 0 크기에서 낸 것일 수 있어 쓰지 않는다. */
    const rememberBeforeHide = (c: cytoscape.Core) => {
      if (atHide !== undefined) return; // `??=` 는 React 컴파일러가 처리하지 못해 lint 분석이 통째로 빠지므로 쓰지 않는다
      // 요소 반영이 대기 중이면 새 요소는 아직 (0, 0) 이라 저장하지 않는다 — 저장했다 되돌리면 노드가 한 점에 겹친다.
      atHide = layoutPendingRef.current
        ? null
        : {
            signature: canvasSignature(c),
            positions: new Map(c.nodes().map((n) => [n.id(), { ...n.position() }])),
          };
    };
    /** 크기·배율·위치가 그대로 돌아왔다 — 창 크기는 같아도 숨은 동안 그래프가 바뀌었을 수 있어 그 몫만 고친다. */
    const restoreAfterHide = (c: cytoscape.Core) => {
      c.resize();
      // 대기 중인 요소 반영이 있으면 그 배치에 맡긴다.
      if (!layoutPendingRef.current) {
        const kept = atHide?.signature === canvasSignature(c) ? atHide : null;
        // 0 크기에서 낸 좌표는 버린다. 색만 바뀌었으면(테마) 숨기 전 좌표를 되돌려 보던 모습을 그대로 두고,
        // 구성이 달라졌으면 지금 크기로 다시 배치해 맞춘다.
        if (missedLayouts.has(c)) {
          if (kept) restorePositions(c, kept.positions);
          else layoutForView(c);
        }
        // 숨은 채 헛돈 맞춤(hasMissedFit)은 보지 않는다 — 색만 바뀌어도 헛돌므로, 다시 맞추면 사용자가 옮겨 둔 화면을 잃는다.
        if (!kept) refitToView(c);
        // 숨은 채 헛돈 맞춤이 비운 크기 기록을 되살린다 — 비워 두면 다음에 옆 패널이 붙을 때 움직여 둔 화면을 잃는다(WD-1829).
        else if (fittedSizeRef.current === null) fittedSizeRef.current = readCanvasSize(c);
      }
      atHide = undefined;
    };
    const ro = new ResizeObserver(() => {
      const c = cyRef.current;
      if (!c) return;
      // 본문이 숨어 크기가 0 이 되면 맞추지 않고, 그대로 돌아오면 보던 배율·위치를 둔다(WD-1786).
      const action = judgeResize(snapshotResize(container, c, fitTimer !== undefined || cancelResize !== undefined));
      if (action !== 'refit') {
        userViewAtResize = undefined;
        clearTimeout(fitTimer);
        fitTimer = undefined;
        cancelResize?.();
        cancelResize = undefined;
        if (action === 'hidden') rememberBeforeHide(c);
        else restoreAfterHide(c);
        return;
      }
      atHide = undefined;
      // 창을 끄는 동안의 뒤 알림은 덮어쓰지 않는다 — 첫 알림 뒤의 조작을 모두 「그사이」로 본다(WD-1851).
      if (userViewAtResize === undefined) userViewAtResize = readUserView(c);
      // 캔버스 픽셀 크기를 컨테이너에 재동기화하되, 전체 재그리기는 다음 페인트 뒤로 미룬다(클릭 작업 밖으로).
      // 이미 예약이 있으면 그대로 둔다(resize 는 도는 시점의 최신 크기를 읽는다) — 매번 취소하고 다시 잡으면
      // 창을 끄는 동안 예약이 계속 밀려 캔버스가 옛 크기로 멈춘다. 재맞춤(fit)만 크기 변화가 멈출 때까지 미룬다.
      clearTimeout(fitTimer);
      fitTimer = undefined;
      if (cancelResize) return;
      cancelResize = afterNextPaint(() => {
        cancelResize = undefined;
        if (c.destroyed()) return;
        c.resize();
        // fit 은 cy.width()/height() 의 크기 캐시를 읽고 그 캐시는 resize 만 비우므로, 디바운스를 resize 뒤에 시작한다.
        // 느린 기기에서 메인 스레드가 막혀도 낡은 크기로 맞추는 일이 없다.
        fitTimer = setTimeout(() => {
          fitTimer = undefined;
          const atResize = userViewAtResize ?? null;
          userViewAtResize = undefined;
          // 요소 반영이 대기 중이면 캔버스가 비었거나 직전 스키마다 — 곧 도는 배치가 fit 하므로 건너뛴다(WD-1699).
          if (c.destroyed() || layoutPendingRef.current) return;
          // 0 크기에서 낸 좌표가 남아 있으면 먼저 다시 배치해 맞춘다(WD-1786) — 좌표가 새로 나와 사용자가 움직인 화면은 뜻이 없다.
          if (missedLayouts.has(c)) {
            layoutForView(c);
            refitToView(c);
            return;
          }
          // 필터로 숨은 요소는 제외하고 보이는 요소만 맞춘다(WD-1281). 옆 패널 때문인 변화는 사용자가 움직인 화면을 지킨다(WD-1829).
          handleResized(c, atResize); // 디바운스 후 여백 포함 재맞춤
        }, 150);
      });
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      cancelResize?.();
      clearTimeout(fitTimer);
      if (import.meta.env.DEV || __E2E__) delete (window as unknown as { __ontologySchemaCy?: cytoscape.Core }).__ontologySchemaCy;
      eh.destroy();
      ehRef.current = null;
      window.removeEventListener('touchcancel', releasePress);
      window.removeEventListener('touchend', releasePress);
      zoomArea?.removeEventListener('wheel', holdForZoom, { capture: true });
      zoomArea?.removeEventListener('gesturestart', holdForZoom, { capture: true });
      zoomArea?.removeEventListener('touchstart', onTouchStart, { capture: true });
      clearTimeout(resumeTimer);
      cy.destroy();
      cyRef.current = null;
    };
    // 생성은 1회만 — 요소/스타일은 별도 effect에서 갱신한다. 의존하는 함수들은 모두 참조가 바뀌지 않는다.
  }, [handleResized, hasAnyPendingInput, layoutForView, pickOnCanvas, readUserView, refitToView, resumeSkipped, scheduleSelect, shownSelection, untouchedView]);

  // Delete 키 삭제(S3 Task 4) — 캔버스는 aria-hidden canvas라 포커스 대상이 아니므로(cytoscape
  // tap으로 노드/엣지를 "선택"할 뿐 실제 DOM 포커스는 옮기지 않는다) 키 리스너를 document에 건다.
  // 리스너를 무조건 걸어 두는 대신 아래 다섯 가드로 "지금 이 Delete/Backspace가 캔버스 선택을
  // 겨냥한 것"인지 매번 판별한다 — 하나라도 놓치면 엉뚱한 곳(인스펙터 입력 등)에서 파괴적 동작이
  // 발화하는 결함(이 저장소가 실제로 겪은 부류)이 된다:
  //   1. 편집 모드가 아니면 무시 — read 모드는 애초에 삭제 개념이 없다.
  //   2. hasAnyPendingInput()이 true면 무시 — 인라인 입력(연결/리네임/생성) 커밋 중 Delete가 그
  //      입력 안의 텍스트 편집이 아니라 캔버스 삭제로 새는 것을 막는다(tap/dbltap/ehcomplete와
  //      동일한 상호 배타 가드, 세 방향 모두 이미 이 함수를 쓴다).
  //   3. document.activeElement가 input/textarea/contenteditable이면 무시 — 인스펙터(EntityInspector/
  //      RelationInspector) 입력에서 Backspace로 글자를 지울 때 캔버스 선택까지 함께 지워지는
  //      결함(팀이 이 저장소에서 사전에 겪은 패턴)을 막는다.
  //   4. 포커스가 앱 루트(#root) 밖에 가 있으면 무시(최종 리뷰 라운드 I-1) — 처음엔 "위험한 role을
  //      열거"하는 덴리스트였다(role="alertdialog"만 → role="dialog" 추가, 리뷰 C-1). 그런데 이
  //      페이지엔 편집 모드에서도 항상 떠 있는 툴바의 온톨로지 선택 드롭다운(Radix Select →
  //      role="listbox")처럼 다이얼로그가 아닌 오버레이도 있어 덴리스트가 다시 샜다 — role을
  //      아무리 추가해도 다음 Radix 컴포넌트(DropdownMenu의 role="menu" 등)가 또 새는 구조다.
  //      그래서 판정을 뒤집는다. 첫 시도는 "캔버스 자신의 서브트리 밖이면 무시"였는데, 이건
  //      "수정 모드" 토글처럼 캔버스 밖의 평범한 툴바 버튼에 포커스가 남아 있는(클릭 후 포커스가
  //      거기 머무는) 정상 상황까지 막아 버렸다(실측 — 이 시도로 기존 통과 테스트 4개가 깨졌다).
  //      이 앱(Vite React)의 모든 오버레이는 Radix Portal이 열고, 그 Portal은 container를 넘기지
  //      않는 한 document.body의 직계 자식으로 붙는다 — index.html의 앱 루트(#root) 밖이다(이
  //      페이지의 shadcn Dialog/AlertDialog/Select 어디도 container를 오버라이드하지 않는다,
  //      직접 확인). #root 안(=포털이 아닌 통상 앱 콘텐츠)인지로 판정하면 "포털 오버레이만" 정확히
  //      걸러지고, 툴바 버튼·캔버스 자신의 서브트리(GraphKeyboardList 포함)는 전부 #root 안이라
  //      영향받지 않는다. #root가 없는 극단적 상황(테스트 더미 DOM 등)에서는 안전 쪽으로 판정을
  //      건너뛴다.
  //   5. 캔버스가 inert 영역에 가려져 있으면 무시(WD-1786) — AI 전체 화면 등이 본문을 가려도 이 컴포넌트는 마운트돼 있고
  //      초점은 body 라 위 가드를 모두 통과한다. 보이지 않는 선택을 지우지 않고 키도 가로채지 않는다.
  // 선택 대상 자체가 없으면(selectedRef.current == null) 당연히 아무 것도 하지 않는다.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      // auto-repeat 무시(리뷰 I-2) — 키를 누르고 있으면 브라우저가 초당 수십 회 keydown을 반복
      // 발화한다. 막지 않으면 관계는 첫 DELETE만 성공하고 나머지는 404(이미 삭제됨) 토스트로,
      // 타입은 다이얼로그가 다시 열렸다 확인되며 두 번째 DELETE로 이어진다 — 성공한 단일 조작이
      // 오류 더미로 보인다.
      if (e.repeat) return;
      if (isCoveredByInert(containerRef.current)) return;
      if (!editingRef.current) return;
      if (hasAnyPendingInput()) return;
      const active = document.activeElement;
      if (active) {
        const tag = active.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || (active as HTMLElement).isContentEditable) return;
      }
      // 가드 ④(포함 판정) — body이거나(캔버스 tap은 실제 DOM 포커스를 옮기지 않으므로 보통 이
      // 값이다) 앱 루트(#root) 안일 때만 통과한다. #root 밖(document.body 직계의 Radix Portal)에
      // 포커스가 있으면 무시한다.
      const appRoot = document.getElementById('root');
      if (active && active !== document.body && appRoot && !appRoot.contains(active)) return;
      // 방금 누른 것의 선택 알림을 늦추는 중이면 눌린 표시가 있는 그것이 대상이다 — 옛 선택을 지우지 않게 먼저 알린다(WD-1869).
      // 그것이 그사이 지워졌으면(앞 삭제에 딸린 관계 등) 지울 것이 없다.
      const sel = waitingSelectRef.current ? flushWaitingSelect() : selectedRef.current;
      if (!sel) return;
      // Backspace의 브라우저 기본 동작(뒤로 가기 등)이 여기까지 도달한 경우에만 막는다 — 위 가드를
      // 하나라도 못 넘기면 이 preventDefault 자체가 실행되지 않으므로 인스펙터 입력의 정상적인
      // Backspace 텍스트 삭제는 전혀 방해받지 않는다.
      e.preventDefault();
      if (sel.kind === 'entity') onRequestDeleteEntityRef.current?.(sel.id);
      else onRequestDeleteRelationRef.current?.(sel.id);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
    // mount 시 1회만 바인딩 — 최신 콜백/선택 상태는 위 ref들을 통해 참조한다(다른 mount-once
    // 핸들러들과 동일한 패턴). 핸들러 내부가 참조하는 건 ref들과 hasAnyPendingInput()(컴포넌트
    // 스코프 함수지만 그 내부도 ref만 읽는다)뿐이라 exhaustive-deps가 별도 경고를 내지 않는다 —
    // 다른 컴포넌트 스코프의 state/prop을 직접 참조하는 코드를 이 핸들러에 추가하면 그 값은
    // mount 시점 클로저에 고정되어(stale) 이 근거가 더 이상 성립하지 않는다.
  }, [flushWaitingSelect, hasAnyPendingInput]);

  // 최신 isTypeActive 를 ref 로 읽는다 — 요소 effect 가 필터 변화에 다시 돌지 않게 deps 에서 뺀다(WD-1281).
  const isTypeActiveRef = useRef(isTypeActive);
  // 렌더 중에 ref 를 쓰면 버려진 동시 렌더가 값을 바꿀 수 있어(react-hooks refs 규칙) effect 안에서 맞춘다.
  // 아래 요소 effect 보다 먼저 선언되어 같은 커밋 안에서 요소 effect 가 항상 최신 값을 읽는다.
  useEffect(() => {
    isTypeActiveRef.current = isTypeActive;
  }, [isTypeActive]);

  // 필터 적용 — 요소를 지우지 않고 filtered-out 클래스만 붙였다 뗀다. 노드는 타입 활성 여부로,
  // 엣지는 양 끝 노드 중 하나라도 숨었으면 숨긴다(cytoscape 는 숨은 노드의 엣지를 자동으로 숨기지 않는다).
  // 적용할 필터는 인자로 받는다 — 지연 작업이 잡아 둔 값과 실제 적용 값이 어긋나지 않게 한다.
  const applyFilter = useCallback((cy: cytoscape.Core, isActive: (type: string) => boolean) => {
    // 숨김 여부가 실제로 바뀌는 요소만 건드린다(WD-1722) — cytoscape 의 toggleClass(name, false) 는 그 클래스가 원래 없던 요소의
    // 스타일까지 무효로 만들어, 첫 채우기에서 미리 계산해 둔 스타일을 배치 작업에서 전부 다시 계산하게 했다.
    const setHidden = (el: cytoscape.NodeSingular | cytoscape.EdgeSingular, hidden: boolean) => {
      if (el.hasClass(FILTERED_OUT) !== hidden) el.toggleClass(FILTERED_OUT, hidden);
    };
    runBatch(cy, () => {
      cy.nodes().forEach((n) => {
        setHidden(n, !isActive(String(n.data('label'))));
      });
      cy.edges().forEach((e) => {
        setHidden(e, e.source().hasClass(FILTERED_OUT) || e.target().hasClass(FILTERED_OUT));
      });
    });
  }, []);

  // 테마 변경 → 스타일시트를 다시 적용한다. 단 elements 가 isDark·palette 에 의존하므로 테마가 바뀌면
  // 아래 요소 effect 도 요소를 다시 만들고 재배치한다. 필터 변경만으로는 스타일을 다시 적용하지 않는다
  // (WD-1281: 예전엔 필터가 바뀔 때마다 스타일까지 다시 적용해 cytoscape 경고와 비용이 컸다).
  // 첫 스타일시트도 여기서 넣는다(WD-1722) — 인스턴스를 만들 때도 넣으면 마운트 직후 같은 스타일시트를 두 번 해석한다.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.style(buildStylesheet(isDark, canvasBackground));
  }, [isDark, canvasBackground]);

  // 캔버스 작업을 다음 페인트 뒤로 미룬다(요소·필터 effect 공용). 타이머 안의 예외는 오류 경계에 닿지 않으므로
  // state 에 담아 렌더 중에 다시 던진다(WD-1699). 취소 함수를 돌려줘 effect cleanup 으로 그대로 쓴다.
  const deferCanvasWork = useCallback(
    (work: (cy: cytoscape.Core) => void) =>
      afterNextPaint(() => {
        const cy = cyRef.current;
        if (!cy || cy.destroyed()) return;
        try {
          work(cy);
        } catch (error) {
          setElementError({ error, elements });
        }
      }),
    [elements],
  );

  // 요소 갱신(스키마/테마 색 변경) → 다시 만들고 필터·선택을 함께 적용한 뒤 보이는 요소만 재배치.
  // WD-1699: 타입이 많으면 React 커밋과 cytoscape 작업(추가·필터·스타일·breadthfirst 배치·fit)이 한 작업에 몰려 화면 진입이 멈췄다.
  // cytoscape 작업 전체를 다음 페인트 뒤의 한 작업으로 미뤄 React 커밋(머리글·칩)을 먼저 그린다. 추가와 배치 사이를
  // 나누지 않는 이유: 배치만 뒤로 미루면 렌더러가 겹쳐 쌓인 노드를 한 번 더 그려 진입 정지가 줄지 않았다(측정).
  // 옛 요소 제거도 콜백 안에서 새 요소 추가와 함께 해, 스키마가 바뀔 때 빈 캔버스가 비치지 않는다.
  // WD-1722: 그래도 150유형 규모에서는 그 한 작업이 250~350ms 라 로드 직후 클릭이 밀렸다. 그래서 「한 번도 다 채운 적 없는」 첫 채우기이고
  // 노드가 PROGRESSIVE_MIN_NODES 이상이면 단계마다 다음 페인트 뒤의 작업으로 나눈다:
  //   ① 채우기: 노드·엣지를 조금씩 「채우는 중」(visibility:hidden — 크기는 유지돼 배치에 영향 없음) 클래스로 추가하고, 그 스타일·라벨
  //      크기를 그 작업에서 계산한다 — 안 그러면 첫 계산이 배치 작업에 몰린다. 다른 온톨로지에서 넘어왔으면 이전 그래프는 배치 직전까지
  //      남겨, 채우는 동안 빈 캔버스가 비치지 않게 한다. 그 뒤 첫 드러내기까지 몇 프레임만 빈다.
  //   ② 배치: 이전 그래프 제거, 필터 적용·좌표 계산·적용. 배치 전에 보이는 새 노드는 0.
  //   ③ 화면 맞춤: 배치와 나눠 fit 의 경계 계산이 따로 돈다. 여기까지 오면 「다 채움」이고 선택·필터 effect 가 다시 일한다.
  //   ④ 이름 자리: 겹치는 관계 이름을 비켜 놓는다(WD-1960). 다른 경로는 배치와 함께 한다.
  //   ⑤ 드러내기: 페인트마다 조금씩 클래스를 벗긴다.
  // cy.batch 를 여러 작업에 걸쳐 열어 두는 대안은 기각했다 — batch 안에서는 스타일 계산이 미뤄져 첫 그리기가 396ms 로 커졌다(측정).
  // 편집으로 요소가 바뀌는 경우(이미 한 번 다 채움)와 작은 스키마는 깜박임 없이 지금처럼 한 작업으로 돈다.
  // 지금 캔버스에 배치·맞춤까지 마친 그래프가 올라와 있는 온톨로지(없으면 NOT_FILLED) — 현재 ontologyId 와 같으면 「이미 다 채움」이다.
  // 그 그래프를 지우는 자리에서만 NOT_FILLED 로 되돌린다 — 채우다 말고 원래 온톨로지로 돌아오면, 아직 보이는 그 그래프를 비우지 않고 한 작업으로 바꾼다.
  // 온톨로지가 바뀌면 값이 달라져 자동으로 다른 온톨로지의 첫 채우기가 되므로 점진 경로를 다시 쓴다(WD-1722).
  // 드러내기를 마칠 때가 아니라 맞춤을 마칠 때 표시하는 이유: 드러내는 도중 테마·재조회로 요소가 바뀌면 이미 보이던 그래프가
  // 사라졌다 처음부터 다시 채워지지 않고 한 작업으로 바뀌게 한다.
  const filledOntologyRef = useRef<number | null | undefined | typeof NOT_FILLED>(NOT_FILLED);
  useEffect(() => {
    layoutPendingRef.current = true;
    const filled = filledOntologyRef.current === ontologyId;
    const { nodes: nodeDefs, edges: edgeDefs } = elements;
    // 이전 온톨로지의 그래프가 보이는 동안(지울 때까지) 캔버스 제스처를 막는다 — 첫 작업이 돌기 전의 클릭도 막도록 예약 전에 정한다.
    staleCanvasRef.current = !filled && filledOntologyRef.current !== NOT_FILLED;
    // 캔버스에 보이던 그래프(채우는 중이 아닌 요소)를 지운다.
    const removeShown = (cy: cytoscape.Core) => {
      cy.elements().not(`.${SCHEMA_FILLING}`).remove();
      filledOntologyRef.current = NOT_FILLED;
      staleCanvasRef.current = false;
    };
    // 요소 반영이 끝났거나 끊겼다 — 필터·선택·리사이즈 effect 가 다시 일할 수 있다.
    const release = () => {
      layoutPendingRef.current = false;
    };
    // 지연 작업이 던지면 «배치 대기 중» 표시가 영영 남아 필터·선택·리사이즈 effect 가 건너뛰므로, 이 effect 의 작업에서만 푼 뒤
    // 다시 던져 deferCanvasWork 의 오류 처리(setElementError)로 넘긴다(WD-1722). 다른 지연 작업이 이 표시를 건드리지 않게 여기에 둔다.
    const guarded = (work: (cy: cytoscape.Core) => void) => (cy: cytoscape.Core) => {
      try {
        work(cy);
      } catch (error) {
        release();
        throw error;
      }
    };
    if (filled || nodeDefs.length < PROGRESSIVE_MIN_NODES) {
      const cancel = deferCanvasWork(
        guarded((cy) => {
          runBatch(cy, () => {
            cy.elements().remove();
            cy.add([...nodeDefs, ...edgeDefs]);
          });
          staleCanvasRef.current = false;
          // 이 시점부터 필터 effect 가 다시 일할 수 있다. 필터는 예약 시점이 아니라 지금 값을 읽는다 —
          // 대기 중에 바뀐 필터는 필터 effect 가 건너뛰고 여기에 맡긴다.
          release();
          applyFilter(cy, isTypeActiveRef.current);
          layoutForView(cy);
          fitToView(cy);
          applySelection(cy, shownSelection());
          filledOntologyRef.current = ontologyId;
        }),
      );
      return () => {
        cancel();
        release();
      };
    }

    // 점진 경로 — 단계마다 다음 페인트 뒤로 예약하고, cleanup 은 지금 걸린 예약 하나만 취소하면 된다(한 번에 하나만 걸린다).
    let cancelStep: (() => void) | undefined;
    // deferCanvasWork 가 destroyed 가드와 오류 → setElementError 경로를 이미 갖고 있어 그대로 쓴다.
    const schedule = (step: (cy: cytoscape.Core) => void) => {
      cancelStep = deferCanvasWork(guarded(step));
    };

    // ⑤ 드러내기 — 아직 「채우는 중」인 노드 count 개의 클래스를 벗기고, 양 끝이 드러난 엣지도 벗긴다. 칩으로 끈 요소는
    // filtered-out(다른 클래스)이라 여기서 건드리지 않는다. 직전 드러내기부터 지금까지(그 사이 그리기 포함)가 짧았을 때만 개수를 늘린다.
    const reveal = (cy: cytoscape.Core, count: number, previousAt?: number) => {
      const now = performance.now();
      const next = previousAt !== undefined && now - previousAt < REVEAL_FAST_MS ? Math.min(count * 2, REVEAL_CHUNK) : count;
      const filling = cy.nodes(`.${SCHEMA_FILLING}`);
      runBatch(cy, () => {
        filling.slice(0, next).removeClass(SCHEMA_FILLING);
        cy.edges(`.${SCHEMA_FILLING}`)
          .filter((e) => !e.source().hasClass(SCHEMA_FILLING) && !e.target().hasClass(SCHEMA_FILLING))
          .removeClass(SCHEMA_FILLING);
      });
      if (filling.length > next) schedule((c) => reveal(c, next, now));
    };

    // ③ 화면 맞춤 — 배치에 쓴 필터나 시트가 가린 높이가 그 사이 바뀌었으면(필터·상세 effect 는 대기 중이라 건너뛰었다) 배치부터 다시 한다.
    const fit = (cy: cytoscape.Core, placedWith: (type: string) => boolean, placedCovered: number) => {
      if (isTypeActiveRef.current !== placedWith || sheetCoveredHeight(cy.container()) !== placedCovered) {
        place(cy);
        return;
      }
      // 배치는 숨은 채 했는데 맞추기 전에 돌아왔으면 좌표부터 다시 낸다(WD-1786). 아직 숨어 있으면 돌아올 때 ResizeObserver 가 맡는다.
      if (missedLayouts.has(cy) && cy.width() > 0) layoutForView(cy, false);
      fitToView(cy);
      release();
      applySelection(cy, shownSelection());
      filledOntologyRef.current = ontologyId;
      schedule(nameEdges);
    };

    // ④ 이름 자리 — 겹치는 관계 이름 비켜 놓기(WD-1960)를 배치와 나눠 긴 작업을 늘리지 않는다. 아직 아무것도 드러나지 않아
    // 이름이 옮겨 가는 모습은 보이지 않는다.
    const nameEdges = (cy: cytoscape.Core) => {
      // 바깥으로 나간 자기 관계의 이름이 화면 끝에서 잘리지 않게 다시 맞춘다. 그 밖의 이름은 선 위에 있어 맞춘 화면을 벗어나지 않는다.
      if (arrangeEdgeLabels(cy)) fitToView(cy);
      schedule((c) => reveal(c, REVEAL_START));
    };

    // ② 배치 — 보이던 이전 그래프를 지우고, 지금 필터를 적용해 좌표를 계산·적용한다.
    const place = (cy: cytoscape.Core) => {
      removeShown(cy);
      const isActive = isTypeActiveRef.current;
      applyFilter(cy, isActive);
      const covered = layoutForView(cy, false);
      schedule((c) => fit(c, isActive, covered));
    };

    // ① 채우기 — defs 를 FILL_STEP 개씩, 시간(FILL_BUDGET_MS)이나 개수(FILL_CHUNK)를 채울 때까지 숨긴 채 넣고 다음 작업으로 넘긴다.
    const fill = (cy: cytoscape.Core, defs: cytoscape.ElementDefinition[], from: number, done: (cy: cytoscape.Core) => void) => {
      const startedAt = performance.now();
      let next = from;
      while (next < defs.length && next - from < FILL_CHUNK && performance.now() - startedAt < FILL_BUDGET_MS) {
        const step = defs.slice(next, next + FILL_STEP);
        let added: cytoscape.CollectionReturnValue | undefined;
        runBatch(cy, () => {
          added = cy.add(asFilling(step));
        });
        // batch 밖에서 크기를 읽어 이 묶음의 스타일·라벨 크기 계산을 이 작업에서 끝낸다(좌표가 바뀌어도 라벨 크기는 캐시로 남는다).
        added?.forEach((el) => {
          el.boundingBox();
        });
        next += step.length;
      }
      schedule((c) => (next < defs.length ? fill(c, defs, next, done) : done(c)));
    };

    schedule((cy) => {
      // 도중에 끊긴 채우기가 남긴 숨은 요소부터 지운다. 남은 것은 «보이던 이전 그래프»다.
      cy.elements(`.${SCHEMA_FILLING}`).remove();
      // 타입·관계 id 는 온톨로지끼리 겹치지 않는다. id 가 없는 요소(name:…, t0…)만 겹칠 수 있고, cytoscape 는 같은 id 를 두 번 넣지 못하니 미리 비운다.
      if ([...nodeDefs, ...edgeDefs].some((d) => cy.getElementById(String(d.data.id)).nonempty())) removeShown(cy);
      fill(cy, nodeDefs, 0, (c) => fill(c, edgeDefs, 0, place));
    });

    return () => {
      cancelStep?.();
      release();
    };
  }, [elements, applyFilter, deferCanvasWork, ontologyId, layoutForView, fitToView, shownSelection]);

  // 필터 변경 → 숨김 클래스만 바꾸고 재배치. 첫 렌더·요소 변경과 같은 렌더에서는 요소 effect 의 예약이
  // 최신 필터를 읽어 적용하므로(layoutPendingRef) 여기서는 아무것도 하지 않는다(레이아웃 중복 방지).
  // WD-1281: 숨김·재배치는 칩 클릭의 다음 페인트 뒤(rAF → setTimeout)로 미룬다. React 19 는 클릭 같은 이산 입력의
  // passive effect 를 클릭 태스크 안에서 동기로 비우므로, 여기서 바로 돌리면 breadthfirst 배치·fit(4x 저사양에서
  // 수십 ms)이 칩 눌림 표시보다 먼저 끝나야 해 입력 반응(INP)이 늦어진다. 칩 상태가 먼저 그려지고 캔버스가 이어서 바뀐다.
  // 미루는 사이 필터가 또 바뀌면 cleanup 이 대기 작업을 취소해 마지막 필터로 한 번만 돈다.
  useEffect(() => {
    if (layoutPendingRef.current) return;
    return deferCanvasWork((cy) => {
      // 예약한 뒤 요소가 다시 바뀌었으면 요소 콜백에 맡긴다 — 여기서 돌면 곧 지울 옛 그래프를 배치해 두 번 돌게 된다.
      if (layoutPendingRef.current) return;
      applyFilter(cy, isTypeActive);
      layoutForView(cy);
      fitToView(cy);
    });
  }, [isTypeActive, applyFilter, deferCanvasWork, layoutForView, fitToView]);

  // WD-1781: 상세가 열리면(이미 열린 타입을 다시 골라도) 가린 타입을 배율은 그대로 두고 보이는 곳(시트 위, 옆 패널이면 캔버스 안)으로 옮긴다.
  // 닫으면 시트·패널 때문에 정한 화면을 되돌린다 — 이 탭에는 맞춤 버튼이 없어, 두면 밀리거나 작아진 채 남는다.
  // 되돌릴 곳은 사용자가 움직여 둔 화면이 있으면 그 화면, 없으면 전체 맞춤이다. 열린 동안 사용자가 확대·이동했으면 그대로 둔다.
  // effect 는 패널이 DOM 에 반영된 뒤에 돈다. 요소 반영이 대기 중이면 곧 도는 배치·맞춤에,
  // 옆 패널로 바뀐 폭이 아직 cytoscape 에 반영되지 않았으면 크기 반영(handleResized)에 맡긴다(WD-1829).
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || layoutPendingRef.current) return;
    if (detailTypeId === null) {
      // 다시 배치하는 비용이 닫기 클릭의 반응을 늦추지 않게 다음 페인트 뒤로 미룬다. 그 사이 상태가 바뀔 수 있어 도는 시점에 판정한다.
      return deferCanvasWork(() => {
        if (layoutPendingRef.current || isResizePending(cy, fittedSizeRef.current)) return;
        // 옆 패널(편집 패널)이 아직 붙어 있으면 되돌릴 때가 아니다.
        if (dockedPanelWidth(cy.container()) > 0) return;
        restoreAfterPanel(cy);
      });
    }
    revealFocused(cy);
  }, [detailTypeId, detailOpenSeq, deferCanvasWork, restoreAfterPanel, revealFocused]);

  // WD-1829: 수정 모드에서 편집 패널이 이미 붙어 있어 폭이 그대로일 때, 고른 타입·관계가 가려 있으면 보이게 옮긴다
  // (패널이 새로 붙는 경우는 크기 반영이 맡는다). 두 번 누르기(이름 고치기)의 두 번째 누름이 움직인 노드를 비껴
  // 빈 곳에 떨어지지 않게 늦춰 옮기고, 그사이 인라인 입력이 떴으면 옮기지 않는다(치는 동안 화면이 저절로 움직이지 않게). 입력이 닫히면 다시 본다.
  // 한 번 고를 때 한 번만 본다 — 이미 본 선택이면 다른 자리의 입력을 닫아도 다시 옮기지 않는다. 고른 뒤 사용자가 끌거나 확대했으면
  // 그 화면을 지킨다(resumeSkipped). 앞선 이동이 아직 도는 중이면 그 끝 화면을 기준으로 삼는다 — 그 움직임은 사용자가 한 것이 아니다.
  const hasInlineInput = pendingConnection !== null || pendingRename !== null || pendingCreate !== null;
  const revealedSelectionRef = useRef<SchemaGraphSelection>(null);
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    if (editing && selected && revealedSelectionRef.current !== selected) {
      revealedSelectionRef.current = selected;
      skippedAtRef.current = untouchedView(cy) ?? snapshotView(cy);
    }
    if (hasInlineInput) return;
    const timer = setTimeout(() => {
      if (!cy.destroyed()) resumeSkipped(cy);
    }, REVEAL_SELECTED_DELAY_MS);
    return () => clearTimeout(timer);
  }, [editing, selected, hasInlineInput, resumeSkipped, untouchedView]);

  // 늦춘 선택 알림(WD-1869)은 인라인 입력이 닫히면 다시 예약한다. 입력이 초점을 가져갔으므로 지금 다른 칸에 초점이 있으면 옮겨 간 것이다.
  useEffect(() => {
    if (hasInlineInput || !waitingSelectRef.current) return;
    waitingSelectRef.current.focused = null;
    scheduleSelect();
  }, [hasInlineInput, scheduleSelect]);
  // 수정 모드가 꺼지거나, 온톨로지가 바뀌거나, 언마운트되면 버린다(WD-1869).
  // 아래 autounselectify 가 켜지기 전에 도는 cleanup 이라 눌린 표시가 지워진다.
  useEffect(() => () => discardWaitingSelect(null), [editing, ontologyId, discardWaitingSelect]);
  // 다른 길(목록)로 새로 고르면 버린다(WD-1869) — 새 선택은 아래 선택 동기화가 표시한다. 선택이 풀린 것(앞서 고른 것의 삭제 응답)은
  // 사용자가 다른 것을 고른 게 아니므로 늦춘 선택을 남긴다.
  useEffect(() => {
    if (selected) dropWaitingSelect();
  }, [selected, dropWaitingSelect]);
  // 만들기 폼을 열거나 목록을 펼치고 접으면 버린다(WD-1869) — 선택이 그대로라 위에서 걸리지 않는데, 늦은 선택이 그 폼을 닫거나
  // 목록을 도로 접는다. 선택이 그대로이므로 눌린 표시는 지금 선택으로 되돌린다. 폼이 닫힌 것은 사용자가 다른 일을 시작한 것이
  // 아니므로 남긴다 — 이 누름이 응답을 기다리던 폼을 닫을 수 있다(onCanvasPick).
  useEffect(() => {
    if (createForm) discardWaitingSelect(selectedRef.current);
  }, [createForm, discardWaitingSelect]);
  useEffect(() => () => discardWaitingSelect(selectedRef.current), [outlineExpanded, discardWaitingSelect]);

  // read 모드에서는 cy의 tap-자체선택을 꺼 둔다(리뷰 MIN-3) — cytoscape는 autounselectify가 꺼져
  // 있으면(기본값) tap만으로도 스스로 :selected를 건다. 노드는 read 모드에서 드릴다운으로 TabsContent가
  // 언마운트돼 가려지지만, 엣지는 read 모드에 상호작용이 없어(위 tap 핸들러가 editing이 아니면 그냥
  // early-return) tap해도 아무 반응이 없어야 정상인데, cy 자체 선택 때문에 :selected 링(위 edge:selected
  // 스타일)이 남는다. editing일 때만 tap-선택을 허용한다.
  useEffect(() => {
    cyRef.current?.autounselectify(!editing);
  }, [editing]);

  // 드래그 관계 연결은 편집 모드에서만 켠다(브리프 설계 노트 — autounselectify effect와 관심사가
  // 달라 합치지 않는다: 저건 cy 자체 선택 토글, 이건 edgehandles 제스처 토글). enableDrawMode()가
  // 켜지면 노드 tap이 곧 엣지 그리기 시작점이 된다 — tapstart를 가로챌 뿐 이후 'tap' 이벤트는 그대로
  // 발생하므로(cytoscape가 별개로 합성) 위 노드 tap 핸들러의 선택/드릴다운은 방해받지 않는다(직접
  // 확인: 소스의 addCytoscapeListeners가 tapstart에서만 drawMode를 검사하고, gesture 완료 판정은
  // autoungrabify와 무관한 별도의 grabbingNode 플래그를 쓴다 — 이 값은 cy 'drag'/'free' 이벤트로만
  // 바뀌는데 노드가 애초에 autoungrabify(true)라 그 이벤트 자체가 발생하지 않아 항상 false로 남는다.
  // 즉 autoungrabify(true)와 edgehandles 드래그 시작은 서로 간섭하지 않는다). read 모드로 꺼지면
  // disableDrawMode()로 즉시 막아 핸들 자체가 나타나지 않게 한다(브리프 테스트 4).
  // pendingConnection/pendingRename/pendingCreate 정리도 이 effect 안에서 함께 한다(리뷰 I-3, S3
  // Task 3에서 리네임·생성으로 확장) — draw mode 토글의 직접적인 부산물이라 관심사가 다르지 않다
  // (브리프의 "autounselectify effect와 합치지 마라"는 그 effect 이야기지, draw mode와 그 부산물
  // 정리를 나누라는 뜻이 아니다). editing이 사용자 조작 없이도 꺼질 수 있다(archived 전환, 다른
  // 온톨로지 선택 등, OntologyPage의 canEdit) — 그때 입력이 열려 있으면 읽기 모드 캔버스 위에
  // 인라인 입력이 남고, onConnect/onRenameEntity/onCreateEntityAt은 showEditor와 무관하게 항상
  // 내려가 있어 그 상태에서 Enter를 치면 읽기 모드에서 요청이 나간다. 렌더 조건(아래 JSX)도 editing을
  // 함께 검사해 두 겹으로 막는다.
  useEffect(() => {
    // pending 정리는 edgehandles 인스턴스 존재와 무관하다(리뷰 M-5) — 아래 eh null 체크보다 앞에 둔다.
    // 오늘은 eh와 cy가 같은 mount effect에서 함께 만들어져 도달 불가능한 경로지만, 나중에 edgehandles
    // 생성이 조건부가 되거나 실패하면 이 순서가 "읽기 모드 캔버스 위에 인라인 입력이 남는" 결함을
    // 조용히 되살릴 수 있다.
    if (!editing) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 캔버스 제스처(외부 시스템) 정리와 함께 닫는다. 렌더 조건도 editing 을 함께 본다.
      setPendingConnection(null);
      closeRename('unmounted');
      setPendingCreate(null);
    }
    const eh = ehRef.current;
    if (!eh) return;
    if (editing) {
      eh.enableDrawMode();
    } else {
      eh.disableDrawMode();
    }
  }, [editing, closeRename]);

  // 선택 동기화(편집 모드) — 아웃라인 클릭으로 selected가 바뀌면 캔버스도 같은 요소를 :selected로 표시한다.
  // read 모드는 selected를 넘기지 않으므로(undefined) 매번 unselect만 하고 끝난다 — 위 autounselectify(true)와
  // 합쳐져 read 모드에서는 어떤 요소도 :selected가 되지 않는다(기존 동작 무변경).
  // WD-1699: 요소 반영이 대기 중이면 새 요소가 아직 없어 건너뛴다 — 예약된 콜백이 최신 선택(selectedRef)을 적용한다.
  // 요소가 다시 만들어질 때의 재적용도 그 콜백 몫이라 deps 에 elements 가 없다.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || layoutPendingRef.current) return;
    applySelection(cy, shownSelection());
  }, [selected, shownSelection]);

  // 캔버스 텍스트 대체 목록(#326) — 타입별 인접 관계 수를 라벨에 담아 드릴다운을 키보드로도 가능하게 한다.
  // WD-1701: 목록은 activeEntities 대신 searchedEntities(칩 ∩ 타입 검색)로 만든다 — 라벨·낭독(요약 aria-label)이
  // 이미 검색 반영 개수를 쓰는데 목록만 칩 기준이면 검색어가 있을 때 "알린 개수와 실제 항목 수"가 어긋난다.
  // 관계 검색(relationSearch)은 이 목록을 줄이지 않는다 — 타입 검색만 목록을 줄인다(아웃라인의 두 검색이 독립이라).
  const keyboardItems = useMemo(() => {
    // 자기 관계(주어=목적어)는 그 타입에 한 번만 센다(WD-1998)
    const degree = countRelationsByNode(activeRelations, (r) => [r.subject, r.object]);
    return searchedEntities.map((e) => ({
      id: e.type,
      label: `${e.type} — 관계 ${degree.get(e.type) ?? 0}개`,
    }));
  }, [searchedEntities, activeRelations]);

  // CanvasInlineInput 커밋 — 검증 순서는 validateRelationName → validateTripleUniqueness(브리프 설계
  // 노트). 로컬 검증이 실패하면 CanvasInlineInput이 이 함수를 아예 부르지 않으므로(validate prop이
  // 먼저 걸러낸다) 여기 도달했다면 이미 통과한 값이다 — 저장 자체(네트워크 호출)는 onConnect(부모,
  // OntologyPage)의 몫이다. 이 컴포넌트는 read 모드에서도 쓰이는 유일한 캔버스라 API 계층에
  // 직접 묶지 않는다(팀 확인).
  const handleConnectCommit = (value: string) => {
    const connect = onConnectRef.current;
    if (!pendingConnection || !connect) return;
    const { subjectTypeId, objectTypeId } = pendingConnection;
    setSubmitting(true);
    void connect(subjectTypeId, objectTypeId, value)
      .then((ok) => {
        // 실패(false)면 pendingConnection을 그대로 둔다 — 입력이 다시 활성화되어(finally에서
        // submitting=false) 사용자가 같은 값으로 재시도할 수 있다. 같은 CanvasInlineInput 인스턴스가
        // 유지되므로(remount 아님) 그 컴포넌트 자신이 disabled: true→false 전환에서 committingRef를
        // 되돌려야 "바깥 클릭 = 취소"가 다시 살아난다(C-1 수정, CanvasInlineInput.tsx 참고) — 여기서는
        // 그 계약이 지켜진다고 가정할 뿐 이 함수가 직접 보장하지 않는다. 에러 토스트는 onConnect 구현
        // (mutations.addRelation 내부 runMutation)이 이미 띄운다.
        if (ok) setPendingConnection(null);
      })
      .catch(() => {
        // onConnect(현재 OntologyPage 구현)는 runMutation이 모든 예외를 삼켜 reject하지 않지만,
        // 다른 onConnect 구현이 물리면 reject할 수 있다(리뷰 N-6) — unhandled rejection만 막는다.
        // pendingConnection은 그대로 둬 위와 동일하게 재시도 가능한 상태를 유지한다.
      })
      .finally(() => setSubmitting(false));
  };

  // 리네임 인라인 입력 커밋 — validate prop(validateEntityTypeName, excludeName=currentName)이 이미
  // blank·중복을 걸렀으므로 여기 도달했다면 통과한 값이다. 브리프 설계 노트: "값이 기존과 같으면
  // 요청 없이 닫는다" — CanvasInlineInput의 trimmed 값과 currentName을 비교한다(둘 다 trim된 문자열,
  // CanvasInlineInput.commit이 trim 후 넘긴다). 이 분기가 없으면 사용자가 값을 안 바꾸고 Enter만 쳐도
  // 매번 PATCH가 나간다 — 특히 blur 자동 커밋 계열(useAutosaveText)과 달리 이 흐름은 Enter=명시적
  // 제출이라 "안 바꿨다"는 신호가 값 비교 말고는 없다.
  const handleRenameCommit = (value: string) => {
    const rename = onRenameEntityRef.current;
    if (!pendingRename || !rename) return;
    if (value === pendingRename.currentName) {
      // 실패한 이름을 원래대로 되돌린 것이기도 하다 — 그 실패를 거둔다(WD-1734)
      closeRename('reverted');
      return;
    }
    const { entityTypeId } = pendingRename;
    setSubmitting(true);
    const options: UpdateOptions = {
      // 「덮어쓰기」·「재시도」로 저장돼도 입력을 닫는다. 그사이 더 고친 글자가 있으면 닫지 않고 기준값만 저장된 이름으로 맞춘다
      onSaved: () => {
        if (pendingRenameRef.current?.entityTypeId !== entityTypeId) return;
        if (renameInput.current?.value.trim() === value) closeRename('unmounted');
        else setPendingRename((cur) => cur && { ...cur, currentName: value });
      },
      // 그사이 다른 노드의 이름 입력이 열렸으면 건드리지 않는다
      onReload: () => setPendingRename((cur) => (cur?.entityTypeId === entityTypeId ? null : cur)),
      onClaim: (release) => {
        renameReleaseRef.current = release;
      },
    };
    void rename(entityTypeId, value, pendingRename.currentName, options)
      .then((ok) => {
        // 실패 시 pendingRename을 유지한다 — handleConnectCommit과 동일한 이유(사용자가 친 이름을
        // 잃지 않고 재시도할 수 있어야 한다). 서버 중복 검사 실패(#302류 동시 편집 레이스)가 여기
        // 해당한다 — validate prop은 렌더마다 새로 만들어지는 클로저라 커밋 시점의 최신 schema를
        // 보므로 "마운트 시점 목록으로 고정된다"는 뜻은 아니다. 그래도 서버가 최종 방어선인 이유는
        // 레이스의 창이 다르다: 로컬 검증을 통과한 "순간"과 서버가 그 PATCH를 실제로 처리하는
        // "순간" 사이에 다른 세션이 같은 이름으로 타입을 만들 수 있다.
        // 그사이 편집 모드를 껐다 켜 다른 노드의 입력이 열렸으면 닫지 않는다
        if (ok && pendingRenameRef.current?.entityTypeId === entityTypeId) closeRename('unmounted');
      })
      .catch(() => {
        // handleConnectCommit과 동일한 이유 — unhandled rejection만 막는다.
      })
      .finally(() => setSubmitting(false));
  };

  // 빈 캔버스 더블클릭 생성 커밋 — CreateEntityTypeForm(EntityInspector.tsx)과 같은 기본값
  // (description/naming: '', resolution: 'embedding')을 쓴다(브리프 설계 노트 — 두 생성 경로가 다른
  // 기본값을 쓰면 안 된다). description/naming 빈 문자열은 서버가 거부하지 않는다 — OntologyRules.
  // validateEntityTypeCommon은 null만 차단하고(#305) blank는 막지 않는다(firehub-api/.../OntologyRules.java
  // 직접 확인). 성공 시 selectModelElement로 선택 전환하는 것은 OntologyPage(onCreateEntityAt 구현)의
  // 몫이다 — CreateRelationForm/handleConnectCommit과 같은 이유로 이 컴포넌트는 선택 상태를 모른다.
  const handleCreateCommit = (value: string) => {
    const create = onCreateEntityAtRef.current;
    if (!pendingCreate || !create) return;
    setSubmitting(true);
    void create(value)
      .then((ok) => {
        if (ok) setPendingCreate(null);
      })
      .catch(() => {
        // handleConnectCommit과 동일한 이유 — unhandled rejection만 막는다.
      })
      .finally(() => setSubmitting(false));
  };

  // 훅을 모두 부른 뒤에 던진다. 지금 요소에서 난 오류일 때만 — 요소가 바뀌었으면 옛 오류다(WD-1699).
  if (elementError && elementError.elements === elements) throw elementError.error;

  return (
    // relative: 대체 목록이 포커스 시 캔버스 위 오버레이로 뜨는 기준 박스이자(리뷰 N-2)
    // CanvasInlineInput의 좌표계 원점이기도 하다 — renderedPosition()이 이 박스 기준이라, 입력을
    // 다른 곳(예: 부모 OntologyPage)에 렌더하면 좌표가 어긋난다. CanvasInlineInput을 이 컴포넌트
    // 안에서 렌더해야 하는 진짜 이유가 이거다.
    <div className="relative h-full w-full" data-testid="schema-graph" data-node-count={activeEntities.length}>
      {/* canvas는 대체 텍스트가 없어 접근성 트리에서 제외 — 텍스트 대체물은 GraphKeyboardList가 담당한다. */}
      <div ref={containerRef} className="h-full w-full" aria-hidden="true" />

      {/* WD-1660: 타입 필터 결과 안내 — 화면 변화는 없고(sr-only) 필터가 바뀐 뒤에만 status 가 생긴다. DelayedStatus 는 WD-815 지연 낭독 규약 */}
      <div className="sr-only" data-testid="schema-graph-filter-status">
        {filterAnnouncement.text && (
          <DelayedStatus announceKey={String(filterAnnouncement.seq)}>{filterAnnouncement.text}</DelayedStatus>
        )}
      </div>

      {/* 타입 필터가 걸렸는데 보이는 타입이 0개면(WD-1641) 캔버스가 말없이 비어 고장처럼 보였다 — 이유와 되돌릴 수단을 안내한다.
          칩을 모두 끈 빈 Set 뿐 아니라, 켜 둔 타입이 수정 모드에서 삭제돼 0개 선택이 된 경우도 있어 Set 크기가 아니라
          실제로 걸러진 목록(activeEntities)으로 판단한다. 필터가 없으면(null) 모든 타입이 보여 activeEntities 가 비지 않으므로
          따로 확인하지 않는다.
          스키마에 타입이 없는 경우(빈 상태 CTA 몫)는 제외하고, InstanceGraph 의 0건 안내와 같은 모양으로 캔버스를 덮는다.
          수정 모드에서도 뜨므로 캔버스를 통째로 덮지 않는다(WD-1641 리뷰 후속) — 바깥 틀은 배경 없이 포인터를 통과시키고
          가운데 안내 카드만 포인터를 받는다(카드 위 더블클릭이 캔버스의 새 타입 입력으로 새지 않게). */}
      {noTypesSelected && (
        <div
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
          data-testid="schema-graph-no-types"
        >
          <div
            className="pointer-events-auto flex flex-col items-center gap-3 rounded-md bg-background px-6 py-4 text-center"
          >
            <SearchX className="h-10 w-10 text-muted-foreground" />
            <DelayedStatus>
              <p className="text-sm font-medium">선택한 타입이 없습니다.</p>
            </DelayedStatus>
            {onResetTypes && <ResetButton label="타입 필터 초기화" onReset={onResetTypes} focusRef={resetFocusRef} />}
          </div>
        </div>
      )}

      {/* 드래그 관계 연결 인라인 입력(S3 Task 2) — ehcomplete가 채운 pendingConnection이 있을 때만
          뜬다. editing도 함께 검사한다(리뷰 I-3) — [editing] effect가 꺼질 때 pendingConnection을
          비워 주지만, 렌더 조건에서도 한 번 더 막아 두 겹으로 방어한다(사용자 조작 없이 editing이
          꺼지는 경로가 있다 — canEdit이 폴링/무효화로 바뀔 수 있다). */}
      {editing && pendingConnection && (
        <AnchoredInlineInput
          maxLength={ONTOLOGY_NAME_MAX_LENGTH}
          cyRef={cyRef}
          anchor={pendingConnection.anchor}
          label="관계명"
          placeholder="관계명"
          disabled={submitting}
          data-testid="canvas-connect-input"
          onCommit={handleConnectCommit}
          onCancel={() => setPendingConnection(null)}
          validate={(value) =>
            validateRelationName(value, pendingConnection.subjectName, pendingConnection.objectName) ??
            validateTripleUniqueness(schema.relations, pendingConnection.subjectName, value, pendingConnection.objectName)
          }
        />
      )}

      {/* 노드 더블클릭 리네임 인라인 입력(S3 Task 3) — dbltap 핸들러가 채운 pendingRename이 있을
          때만 뜬다. editing 이중 방어(위 pendingConnection과 동일한 이유). initialValue로 현재 이름을
          프리필해 더블클릭 직후 바로 전체 선택 상태로 편집을 시작할 수 있게 한다(CanvasInlineInput의
          mount 시 select() 재사용). */}
      {editing && pendingRename && (
        <AnchoredInlineInput
          maxLength={ONTOLOGY_NAME_MAX_LENGTH}
          cyRef={cyRef}
          anchor={pendingRename.anchor}
          initialValue={pendingRename.currentName}
          label="타입 이름"
          placeholder="타입 이름"
          disabled={submitting || resending}
          data-testid="canvas-rename-input"
          onCommit={handleRenameCommit}
          onCancel={() => closeRename('reverted')}
          held={conflictOpen}
          inputRef={renameInput}
          validate={(value) =>
            validateEntityTypeName(
              value,
              schema.entities.map((e) => e.type),
              pendingRename.currentName,
            )
          }
        />
      )}

      {/* 빈 캔버스 더블클릭 생성 인라인 입력(S3 Task 3) — dbltap 핸들러(evt.target === cy)가 채운
          pendingCreate가 있을 때만 뜬다. editing 이중 방어(위와 동일한 이유). excludeName을 넘기지
          않는다 — 새 타입이라 제외할 자기 자신이 없다(CreateEntityTypeForm의 validateEntityTypeName
          호출과 동일). */}
      {editing && pendingCreate && (
        <AnchoredInlineInput
          maxLength={ONTOLOGY_NAME_MAX_LENGTH}
          cyRef={cyRef}
          anchor={pendingCreate}
          label="새 타입 이름"
          placeholder="타입 이름"
          disabled={submitting}
          data-testid="canvas-create-input"
          onCommit={handleCreateCommit}
          onCancel={() => setPendingCreate(null)}
          validate={(value) =>
            validateEntityTypeName(
              value,
              schema.entities.map((e) => e.type),
            )
          }
        />
      )}

      {/* 키보드·스크린리더 전용 타입 목록(#326). editing이면 Enter가 인스펙터 선택(onSelectEntity)으로
          가야 한다 — 그대로 onTypeClick(드릴다운)에 묶어 두면 마우스는 선택, 키보드는 인스턴스 탭으로
          이탈해 편집기가 닫혀 버린다(리뷰 IMP-3, 같은 컨트롤이 모드에 따라 반대로 동작하는 오동작). */}
      <GraphKeyboardList
        // WD-1697: 요약은 검색까지 반영한 개수 — 검색 중 패널·아웃라인 목록 수와 맞춘다(낭독 문구와 같은 N·M).
        label={`지식 모델 타입 ${searchedEntities.length}개, 관계 ${searchedRelations.length}개`}
        items={keyboardItems}
        fallbackFocusRef={fallbackFocusRef}
        heldFocusRef={listHeldFocusRef}
        onActivate={
          editing
            ? (type) => {
                // 상호 배타 불변식의 네 번째 방향(최종 리뷰 라운드 M-2) — tap/두 dbltap/ehcomplete/
                // Delete는 전부 hasAnyPendingInput()으로 인라인 입력 커밋 중 개입을 막는데, 이
                // 목록의 Enter 활성화만 그 가드가 빠져 있었다. 커밋 중(disabled) 구간에 키보드로
                // 다른 타입을 선택하면 인스펙터가 갈아치워지고, 그 뒤 커밋이 실패하면
                // CanvasInlineInput의 재활성화 effect가 사용자 조작 없이 포커스를 입력으로 되돌려
                // 빼앗는다 — 마우스 tap 경로는 이미 이 가드로 막혀 있던 바로 그 상황이다.
                if (hasAnyPendingInput()) return;
                const id = schema.entities.find((e) => e.type === type)?.id;
                if (id != null) onSelectEntity?.(id);
              }
            : onTypeClick
        }
        // 수정 모드의 Enter 는 패널이 아니라 인스펙터 선택이라 펼침 속성을 붙이지 않는다(WD-1806).
        expandedId={editing ? undefined : detailType}
        controlsId={detailPanelId}
        data-testid="schema-graph-type-list"
      />
    </div>
  );
}
