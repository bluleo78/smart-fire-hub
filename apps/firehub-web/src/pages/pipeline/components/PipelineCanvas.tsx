import '@xyflow/react/dist/style.css';

import {
  Background,
  Controls,
  type Edge,
  getViewportForBounds,
  MarkerType,
  type NodeMouseHandler,
  type OnConnect,
  type OnEdgesChange,
  type OnNodeDrag,
  type OnNodesChange,
  ReactFlow,
  useReactFlow,
  useStore,
  type XYPosition,
} from '@xyflow/react';
import { LayoutGrid, Pencil,Plus } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { REVEAL_BATCH, useProgressiveReveal } from '@/hooks/useProgressiveReveal';
import { isFocusLost } from '@/lib/focus-lost';
import type { ExecutionDetailResponse } from '@/types/pipeline';

import type { EditorAction,PipelineEditorState } from '../hooks/usePipelineEditor';
import { DEFAULT_NODE_HEIGHT, DEFAULT_NODE_WIDTH, fitPadding } from '../utils/dagre-layout';
import { computeEdgeLanes } from '../utils/edge-lane';
import { applyNodeOverrides } from '../utils/node-overrides';
import { isUnnamedStep, stepDisplayName } from '../utils/step-display-name';
import { findStepExecution } from '../utils/step-execution';
import { AddStepEdge } from './AddStepEdge';
import { StepNode, type StepNodeData, type StepNodeType } from './StepNode';

/** 끄는 중 노드 위치 덮어쓰기 — 만든 때의 steps 를 함께 들고 있어 그것이 바뀌면 무효가 된다 */
interface DragOverride {
  id: string;
  position: XYPosition;
  steps: PipelineEditorState['steps'];
}

/** 선택된 연결선 id 와, 그 선택을 만든 때의 steps·모드(이것이 바뀌면 선택은 무효) */
interface EdgeSelection {
  steps: PipelineEditorState['steps'];
  readOnly: boolean;
  ids: ReadonlySet<string>;
}
const NO_EDGES: ReadonlySet<string> = new Set();

/**
 * 초점 이동 재시도 상한(WD-1034) — 새 노드는 xyflow 의 치수 측정 전까지 visibility: hidden 이라 focus() 가 무시되고,
 * 프레임마다 다시 시도해야 한다. 60Hz 기준 약 0.5초 — 측정·이름 입력 초점 효과보다 넉넉히 길게, 대신 무한 루프는 막는다.
 * 시도 횟수는 초점 예약(PendingNodeFocus.attempts)에 남겨 steps 가 바뀌어도 리셋되지 않으므로,
 * 체인이 새로 띄워져도 한 예약 전체가 이 한도로 막힌다.
 */
const MAX_FOCUS_ATTEMPTS = 30;

/** 캔버스 크기 변화가 멎었다고 보는 시간(ms) — 이 뒤에 한 번만 상태에 알린다(WD-1969) */
const RESIZE_SETTLE_MS = 150;

/** 초점 이동 예약 하나 — 대상 노드 id 와, 이 예약이 쓴 재시도 횟수를 함께 든다(WD-1034) */
interface PendingNodeFocus {
  id: string;
  /**
   * 이 예약이 쓴 재시도 횟수 — effect 본문이 아니라 예약에 남겨 두는 것이 중요하다.
   * steps 가 바뀌면 effect 가 다시 돌며 재시도 체인을 새로 띄우는데, 그때마다 0 으로 리셋되면
   * 상한이 무력화되어 예약이 오래 남아 뒤에 엉뚱한 초점 이동이 일어난다.
   */
  attempts: number;
  /**
   * 키보드 「스텝 삽입」이 만든 예약인가(WD-1374) — 이 예약만 끝났을 때(성공·포기·사용자가 옮김) 부모에게 알린다.
   * 부모(PipelineEditorPage)는 그 알림을 받기 전까지 이름 입력 초점 효과를 미뤄 두어 초점이 노드와 이름 입력 사이를 오가지 않게 한다.
   */
  fromInsert?: boolean;
  /**
   * 예약을 만든 순간 초점이 있던 요소(WD-1374) — 누른 「+」·「연결 끊기」 버튼처럼 곧 사라질 요소다. 체인의 첫 프레임까지는
   * xyflow 가 아직 그 버튼을 지우지 않아 초점이 거기 남아 있을 수 있으므로, 「사용자가 옮겼다」는 초점이 이 요소도 아니고 잃은 상태도
   * 대상 노드도 아닐 때만 본다.
   */
  origin: Element | null;
}

/** 삽입 초점 예약이 끝난 까닭(WD-1374) — focused: 새 노드에 초점이 갔다 · moved: 사용자가 그 사이 초점을 옮겼다 · gaveUp: 끝내 못 옮겼다 */
export type InsertFocusOutcome = 'focused' | 'moved' | 'gaveUp';

/**
 * 초점 이동(WD-1034, WCAG 2.4.3) — 예약한 노드를 data-id 로 찾아 초점을 옮기고, 실제로 옮겨갔는지 돌려준다.
 * 요소가 아직 안 보이면(visibility: hidden) focus() 가 조용히 무시되므로 activeElement 로 확인한다.
 * id 는 UUID·난수에서 나온 값이라 셀렉터 주입은 어렵지만, 방어로 CSS.escape 를 지난다(StepConfigPanel 과 동일).
 * 초점 이동에 tabIndex 이 필요하면 잠시 넣었다가 초점 후 원래대로 되돌린다 —
 * 원래부터 tabIndex 있던 요소는 건드리지 않는다(이미 포커스 가능하면 속성을 바꾸지 않는다).
 */
function focusNodeById(id: string): boolean {
  const el = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
  if (!el) return false;
  const hadTabIndex = el.hasAttribute('tabindex');
  if (!hadTabIndex) el.setAttribute('tabindex', '-1');
  // preventScroll — 초점 대상은 사용자가 방금 조작한 캔버스 안이라 스크롤이 필요 없고,
  // 캔버스 스크롤이 React Flow 의 자체 이동과 겹치지 않게 한다(StepConfigPanel·WD-1044 와 동일).
  el.focus({ preventScroll: true });
  if (!hadTabIndex) el.removeAttribute('tabindex');
  return document.activeElement === el;
}

/**
 * 키보드에서 온 activation 인가 — 버튼의 합성 click 은 detail 0(키보드), 마우스는 1 이상이고,
 * 키보드 Delete 로 연결선을 끊는 경로는 detail 자체가 없다. 초점 이동 예약은 이 쪽에서만 한다
 * (설계 비목표: 마우스 클릭 경로의 초점 이동 변경 — WD-1034).
 */
function isKeyboardActivation(detail?: number): boolean {
  return detail === undefined || detail === 0;
}

/**
 * 캔버스 위에 떠 있는 outline 버튼의 칠(WD-778) — 공용 outline 은 쉬는 면·hover 면이 투명/반투명이라 팬할 때 노드·격자가 비친다.
 * 불투명 바탕(bg-background)·hover 면(라이트 accent, 다크 popover)으로 칠하되, tailwind-merge 가 variant 의
 * dark:bg-input/30·dark:hover:bg-input/50 을 걷어내도록 dark:·dark:hover: 클래스를 직접 준다.
 */
const FLOATING_BUTTON_CLASS =
  'h-8 gap-1.5 bg-background shadow-sm hover:bg-accent dark:bg-background dark:hover:bg-popover';

interface PipelineCanvasProps {
  state: PipelineEditorState;
  dispatch: React.Dispatch<EditorAction>;
  readOnly: boolean;
  executionData?: ExecutionDetailResponse;
  /**
   * 키보드 「스텝 삽입」의 초점 예약이 끝났을 때 불린다(WD-1374) — 부모가 이름 입력 초점을 뺏지 않고 기다리다가,
   * 캔버스가 초점을 끝내 못 옮긴 경우(gaveUp)에만 이름 입력으로 돌릴 수 있게 한다.
   */
  onInsertFocusSettled?: (outcome: InsertFocusOutcome) => void;
}

export function PipelineCanvas({
  state,
  dispatch,
  readOnly,
  executionData,
  onInsertFocusSettled,
}: PipelineCanvasProps) {
  const { resolvedTheme } = useTheme();
  // 삭제 확인을 기다리는 스텝 — X 버튼은 즉시 지우지 않고 확인을 거쳐 실수 삭제를 막는다(#536).
  // 창은 노드가 아니라 캔버스가 한 개만 들고, onKeyDown div 의 형제로 그려 창의 이벤트가 캔버스·노드로 올라가지 않게 한다(WD-952).
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const nodeTypes = useMemo(() => ({ step: StepNode }), []);
  const edgeTypes = useMemo(() => ({ addStep: AddStepEdge }), []);

  // 모든 edge에 화살표(markerEnd)를 일괄 적용해 데이터 흐름 방향을 시각화한다.
  // color는 edge stroke와 동일한 currentColor를 사용해 테마(다크/라이트)에 자연스럽게 따라간다.
  const defaultEdgeOptions = useMemo(
    () => ({
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 18,
        height: 18,
        color: 'currentColor',
      },
    }),
    [],
  );

  // Set of step tempIds that have at least one outgoing edge (are depended upon)
  const outgoingSet = useMemo(() => {
    const set = new Set<string>();
    for (const step of state.steps) {
      for (const depId of step.dependsOnTempIds) {
        set.add(depId);
      }
    }
    return set;
  }, [state.steps]);

  /**
   * 마우스로 끄는 동안만 쓰는 로컬 위치(WD-1057) — 노드가 state.steps 로 제어돼 위치는 끌기 끝에서만 반영되므로
   * 끄는 중에는 노드가 제자리였다. 매 움직임을 reducer 에 저장하면 변경 표시·되돌리기 이력이 오염되므로
   * 끈 노드 하나(onNodeDrag 의 node)의 위치만 여기 두고 nodes 에서 덮어쓴다. 끌기 끝에서 지운다.
   */
  const [dragOverride, setDragOverride] = useState<DragOverride | null>(null);
  /**
   * 덮어쓰기는 만든 때의 steps 에 묶고 편집 모드에서만 쓴다(edgeSelection 과 같은 패턴) — onNodeDragStop 없이 끌기가 끊겨도
   * (xyflow abortDrag: 터치 두 손가락·노드 사라짐) steps 가 바뀌면(저장·자동 정렬·화살표) 옛 덮어쓰기는 저절로 무시돼
   * step.position 을 계속 가리지 않는다. 끄는 동안 steps 는 그대로라 유효하다. 덮어쓴 id 가 steps 에 없으면 아무 노드에도 쓰이지 않는다.
   */
  const liveDragOverride =
    dragOverride && !readOnly && dragOverride.steps === state.steps
      ? dragOverride
      : null;

  /** 스텝 상태로 만든 노드 — 끄는 동안 바뀌지 않아 마우스가 움직일 때마다 전체를 다시 만들지 않는다 */
  const baseNodes = useMemo<StepNodeType[]>(() =>
    state.steps.map((step, index) => ({
      id: step.tempId,
      type: 'step',
      position: step.position,
      domAttributes: STEP_DOM_ATTRS,
      // 선택 여부는 여기서 고정 false — 선택 노드만 applyNodeOverrides 가 덧씌운다(WD-1074, 화살표 키 이동 WD-1046)
      selected: false,
      data: {
        // 이름이 없으면 연결선 라벨·이동 알림과 같이 「스텝 #순번」으로 부른다 — 스크린리더가 어디서나 같은 이름을 듣게 (WD-1049)
        label: stepDisplayName(step.name, index),
        isUnnamed: isUnnamedStep(step.name),
        description: step.description || undefined,
        scriptType: step.scriptType,
        stepNumber: index + 1,
        isSelected: false,
        hasError: state.validationErrors.some((e) => e.stepTempId === step.tempId),
        hasOutgoingEdge: outgoingSet.has(step.tempId),
        // 실행 기록은 스텝 id 로 찾는다(WD-108) — 이름으로 찾으면 삭제된 동명 스텝의 기록이 새 스텝에 붙는다.
        executionStatus: findStepExecution(executionData?.stepExecutions, step.id)?.status,
        readOnly,
        onRequestDelete: readOnly ? undefined : () => setPendingDeleteId(step.tempId),
        onAddAfter: readOnly
          ? undefined
          : () => dispatch({ type: 'ADD_STEP_AFTER', payload: { sourceTempId: step.tempId } }),
      } satisfies StepNodeData,
    })),
  [state.steps, state.validationErrors, outgoingSet, executionData, readOnly, dispatch]);

  /** 선택·끌기 덧씌우기 — 선택 노드와 끄는 노드만 새 객체라 선택해도 나머지 노드는 다시 그리지 않는다(WD-1074) */
  const nodes = useMemo<StepNodeType[]>(
    () => applyNodeOverrides(baseNodes, state.selectedStepId, liveDragOverride),
    [baseNodes, state.selectedStepId, liveDragOverride],
  );

  /**
   * React Flow 가 잰 스텝 크기(WD-1969) — nodes 를 state.steps 로 제어해 node.measured 가 우리 객체에 남지 않으므로,
   * onNodesChange 의 크기 변경을 따로 모아 연결선의 빈 길 계산에 쓴다.
   */
  const [measuredSizes, setMeasuredSizes] = useState<ReadonlyMap<string, { width: number; height: number }>>(
    () => new Map(),
  );

  /**
   * 선택된 연결선 — 엣지를 state.steps 에서 매 렌더 새로 만들기 때문에 React Flow 의 선택 변경을
   * 여기서 들고 있어야 선택이 유지된다. 선택이 없으면 Backspace·Delete 로 지울 대상도 없다(WD-346).
   * 선택은 그때의 steps 에 묶어 둔다 — 연결을 끊거나 스텝을 바꾸면 steps 가 새로 만들어져 선택이 저절로 풀리므로,
   * 같은 id 의 연결을 다시 이었을 때 옛 선택이 살아나 다음 Delete 에 지워지는 일이 없다.
   */
  const [edgeSelection, setEdgeSelection] = useState<EdgeSelection>({ steps: state.steps, readOnly, ids: NO_EDGES });
  /** 지금 steps·모드에서 만든 선택만 살아 있다 — 끊기·스텝 변경·모드 전환 뒤의 옛 선택은 버린다 */
  const liveIds = (sel: EdgeSelection) =>
    !readOnly && sel.steps === state.steps && sel.readOnly === readOnly ? sel.ids : NO_EDGES;
  const selectedEdgeIds = liveIds(edgeSelection);

  // 이미 비어 있으면 그대로 둬 엣지를 다시 만들지 않는다(노드·빈 곳 클릭마다 불린다)
  const clearEdgeSelection = () => {
    if (selectedEdgeIds.size > 0) setEdgeSelection({ steps: state.steps, readOnly, ids: NO_EDGES });
  };

  const onEdgesChange: OnEdgesChange = (changes) => {
    const selectChanges = changes.filter((c) => c.type === 'select');
    if (selectChanges.length === 0) return;
    setEdgeSelection((prev) => {
      const ids = new Set(liveIds(prev));
      for (const c of selectChanges) {
        if (c.selected) ids.add(c.id);
        else ids.delete(c.id);
      }
      return { steps: state.steps, readOnly, ids };
    });
  };

  /**
   * 초점 이동 예약(WD-1034, WCAG 2.4.3) — 「연결 끊기」 버튼·키보드 Delete 로 대상이 DOM 에서 빠지면
   * 브라우저가 초점을 body 로 되돌려 키보드 사용자가 캔버스에서 자리를 잃는다. 사라지기 전에 초점 대상을
   * 예약해 두고, steps 갱신 뒤 실행되는 effect 가 렌더 이후 실제 요소에 초점을 옮긴다.
   * 예약은 노드뿐이다 — 연결선 초점은 AddStepEdge.tsx 의 focusEdgeElement 가 직접 맡는다(WD-1034).
   * 파일 안에서만 쓴다(export 안 함 — Task 도 인터페이스로 이것만 본다).
   */
  const pendingFocusRef = useRef<PendingNodeFocus | null>(null);
  /**
   * 「스텝 삽입」 초점 예약(WD-1034) — 새 스텝의 tempId 는 dispatch 를 해야 알 수 있으므로,
   * 무엇이 새로 생겼는지 대조할 원본 steps 와 기준이 되는 targetId 를 함께 보관한다.
   * (설계 접근 2번: 새 노드는 커밋 이후에야 DOM 에 존재한다.)
   */
  const pendingInsertRef = useRef<{
    beforeSteps: PipelineEditorState['steps'];
    targetId: string;
    /** 삽입을 누른 순간의 초점 요소(눌린 「+」) — 초점 예약의 origin 이 된다(WD-1374) */
    origin: Element | null;
  } | null>(null);
  /**
   * 초점 재시도 체인의 세대(WD-1034) — steps 가 바뀔 때마다 새 체인을 띄우는데, 이전 체인이 살아 있으면
   * 오래된 예약으로 초점이 다시 움직인다. 체인마다 번호를 하나씩 받아 두고, 매 프레임 그 번호가 최신인지
   * 확인해 오래된 체인은 스스로 멈춘다 — 사용자가 그 사이에 옮긴 초점을 되찾지 않게 하려는 것이다.
   */
  const focusChainSeqRef = useRef(0);
  /** 최신 onInsertFocusSettled — 초점 체인 effect 가 이 콜백 때문에 다시 돌지 않게 ref 로 읽는다(WD-1374) */
  const onInsertFocusSettledRef = useRef(onInsertFocusSettled);
  useLayoutEffect(() => {
    onInsertFocusSettledRef.current = onInsertFocusSettled;
  });
  /**
   * 노드 점진 공개(아래 useProgressiveReveal)가 끝났는지 — 초점 재시도 체인이 읽는다(WD-1293 리뷰 후속).
   * 되돌리기 등으로 노드가 묶음보다 많이 한꺼번에 늘면 초점 대상이 아직 공개 전이라 DOM 에 없을 수 있다.
   * 그동안의 프레임은 재시도 상한에 세지 않아, 공개가 끝나 대상이 그려진 뒤 초점이 옮겨가게 한다.
   */
  const revealDoneRef = useRef(true);

  /** 초점을 노드로 옮기게 예약한다 — 키보드 경로에서만 불린다(isKeyboardActivation 참고, WD-1034) */
  const queueNodeFocus = useCallback((tempId: string) => {
    pendingFocusRef.current = { id: tempId, attempts: 0, origin: document.activeElement };
  }, []);

  /** 연결 끊기 — 연결선의 「연결 끊기」 버튼과 키보드 삭제가 같은 동작을 쓴다 */
  const onRemoveEdge = useCallback(
    (sourceId: string, targetId: string, detail?: number) => {
      // 끊긴 연결의 앞(source) 노드로 초점을 옮기게 — dispatch 전에 예약해야 갱신 effect 가 이를 본다.
      if (isKeyboardActivation(detail)) queueNodeFocus(sourceId);
      dispatch({ type: 'REMOVE_EDGE', payload: { sourceTempId: sourceId, targetTempId: targetId } });
    },
    [dispatch, queueNodeFocus],
  );

  const onInsertBetween = useCallback(
    (sourceId: string, targetId: string, detail?: number) => {
      // 새 스텝 노드는 이 dispatch 다음 렌더에야 존재하므로, 원본 steps 를 예약해 두고 effect 에서
      // 새로 생긴 tempId 를 찾아 초점을 옮긴다(설계 접근 2번 — pendingInsertRef 선언부).
      if (isKeyboardActivation(detail)) {
        pendingInsertRef.current = { beforeSteps: state.steps, targetId, origin: document.activeElement };
      }
      dispatch({
        type: 'INSERT_STEP_BETWEEN',
        payload: {
          sourceTempId: sourceId,
          targetTempId: targetId,
          // 위 예약과 같은 판정 — 페이지의 이름 입력 초점 효과가 이 삽입에서는 캔버스의 노드 초점을 뺏지 않게 알린다(WD-1374)
          ...(isKeyboardActivation(detail) ? { fromKeyboard: true } : {}),
        },
      });
    },
    [dispatch, state.steps],
  );

  /**
   * 초점 이동 effect(WD-1034, WCAG 2.4.3) — steps 가 바뀔 때 예약된 초점 대상을 실제 DOM 요소로 옮긴다.
   * 「스텝 삽입」으로 생긴 새 노드는 이 렌더 이후에야 DOM 에 존재하므로 여기서 찾는다.
   * 요소가 아직 안 보이면(위 focusNodeById) requestAnimationFrame 으로 초점이 실제로 옮겨갈 때까지 다시 시도하고,
   * 한계에 닿으면 예약을 비운다. 이전 체인은 cleanup 취소와 세대 토큰 두 겹으로 끊는다(아래 체인 시작·return).
   */
  useEffect(() => {
    // 「스텝 삽입」: 원본 steps 와 대조해 새로 생긴 tempId 를 찾는다 — INSERT_STEP_BETWEEN 은 새 스텝을
    // 맨 뒤에 붙이므로 배열 위치가 아니라 추가된 것(diff)으로 찾고, target 이 그 스텝에 의존하는지로 확인한다.
    const insert = pendingInsertRef.current;
    if (insert) {
      pendingInsertRef.current = null;
      const added = state.steps.filter((s) => !insert.beforeSteps.some((b) => b.tempId === s.tempId));
      const target = state.steps.find((s) => s.tempId === insert.targetId);
      const newStep =
        added.length === 1 && target?.dependsOnTempIds.includes(added[0].tempId) ? added[0] : null;
      if (newStep) {
        pendingFocusRef.current = { id: newStep.tempId, attempts: 0, fromInsert: true, origin: insert.origin };
      } else {
        // 새 스텝을 가려내지 못했다(추가가 1개가 아니거나 대상 의존이 풀림) — 예약할 초점이 없으니 바로 포기를 알린다(WD-1374)
        onInsertFocusSettledRef.current?.('gaveUp');
      }
    }

    const pending = pendingFocusRef.current;
    if (!pending) return;

    // 새 체인 — 세대 번호를 하나 올려 이전 체인(아직 프레임을 기다리고 있을 수 있는)이 스스로 멈추게 한다.
    // 이전 체인을 멈추지 않으면 오래된 예약이 최대 30프레임(≈0.5초, 백그라운드 탭에서는 프레임이
    // 멈춰 있다 한꺼번에 훅씬 뒤에 도착한다) 동안 초점 이동을 계속 시도해 사용자가 옮긴 초점을 되찾는다 —
    // 이 이슈가 고치려는 결함 자체가 이런 오래된 체인이다(WD-1034).
    const seq = ++focusChainSeqRef.current;
    let frame = 0;
    // 새 노드는 xyflow 가 치수를 측정하기 전 visibility: hidden 이라(위) 한 번에 안 되고,
    // 스텝 삽입 시 이름 입력에 초점을 주는 기존 효과(WD-545, 부모 effect)보다 뒤에 초점을 옮겨야 초점이 노드로 남는다
    // (effect 는 다음 훅에 이어 즉시, rAF 는 그보다 뒤에 — 그래서 프레임 단위 재시도가 그 뒤를 따른다).
    // 단 WD-1292 뒤 설정 패널이 지연 렌더라 그 부모 효과가 이 체인보다 늦게 돌 수 있다 — 그 순서는 부모 쪽이 받는다:
    // 키보드 삽입(INSERT_STEP_BETWEEN 의 fromKeyboard 표지)이면 부모는 이 체인이 끝났다는 알림(onInsertFocusSettled)을 받을 때까지
    // 이름 입력 초점을 미루고, 체인이 끝내 못 옮겼을 때(gaveUp)만 이름 입력으로 돌린다(PipelineEditorPage, WD-1374).
    const attempt = () => {
      // 세대가 바뀌었으면(더 새 effect 가 체인을 띄웠거나 unmount 로 취소됐으면) 이 체인은 끝 —
      // 초점을 건드리지도 않고 물러난다. 오래된 체인의 초점 이동이 곧 이 결함이므로 맨 앞에서 끊는다.
      if (seq !== focusChainSeqRef.current) return;
      // 초점이 예약 때의 요소(곧 사라질 버튼)도, 잃은 상태(body·main)도, 대상 노드(또는 그 안)도 아니면
      // 사용자가 그 사이 다른 곳으로 옮긴 것이다 — 다시 빼앗지 않고 예약을 비우고 멈춘다(WD-1374).
      const active = document.activeElement;
      const targetEl = document.querySelector(`.react-flow__node[data-id="${CSS.escape(pending.id)}"]`);
      if (active !== pending.origin && !isFocusLost(active) && !targetEl?.contains(active)) {
        if (pendingFocusRef.current === pending) {
          pendingFocusRef.current = null;
          if (pending.fromInsert) onInsertFocusSettledRef.current?.('moved');
        }
        return;
      }
      // 대상 노드가 아직 공개 전(DOM 에 없음)이고 공개가 진행 중이면 상한에 세지 않고 다음 프레임에 다시 본다(WD-1293 리뷰 후속)
      if (
        !revealDoneRef.current &&
        !document.querySelector(`.react-flow__node[data-id="${CSS.escape(pending.id)}"]`)
      ) {
        frame = requestAnimationFrame(attempt);
        return;
      }
      // 시도 횟수를 예약에 남긴다 — steps 가 바뀌어 이 effect 가 다시 돌아도 리셋되지 않아
      // 한 예약 전체가 MAX_FOCUS_ATTEMPTS 회로 막힌다.
      pending.attempts += 1;
      if (focusNodeById(pending.id)) {
        // 초점 이동 성공 — 예약을 비운다(이미 다른 예약이 들어왔다면 그 쪽은 지우지 않는다)
        if (pendingFocusRef.current === pending) {
          pendingFocusRef.current = null;
          if (pending.fromInsert) onInsertFocusSettledRef.current?.('focused');
        }
      } else if (pending.attempts < MAX_FOCUS_ATTEMPTS) {
        // 아직 그려지지 않았거나 안 보여서 초점이 먹지 않았다 — 한 프레임 뒤 다시 시도한다
        frame = requestAnimationFrame(attempt);
      } else if (pendingFocusRef.current === pending) {
        // 한계까지 시도해도 못 옮겼다 — 예약을 비운다(남겨 두면 나중에 엉뚱한 초점 이동이 일어난다)
        pendingFocusRef.current = null;
        if (pending.fromInsert) onInsertFocusSettledRef.current?.('gaveUp');
      }
    };
    attempt();
    // 예약된 다음 프레임을 취소한다 — steps 가 다시 바뀌거나 unmount 될 때 이 체인이 살아 남으면
    // 오래된 예약의 초점 이동이 뒤에 그어진다(백그라운드 탭에선 프레임이 멈춰 있다 오랜 뒤에 한꺼번에
    // 도착하기도 한다). 두 겹(여기 취소 + 위 세대 검사)으로 오래된 초점 이동을 막는다(WD-1034).
    return () => cancelAnimationFrame(frame);
  }, [state.steps]);

  /**
   * 노드를 25개씩 나눠 xyflow 에 넘긴다(WD-1293) — 스텝 수에 비례하는 한 덩어리 렌더가 진입 긴 작업이 되지 않게 한다.
   * 엣지는 양 끝이 모두 공개된 것만 넘겨 아직 없는 노드를 가리키지 않게 한다.
   */
  const { visibleCount, done: revealDone } = useProgressiveReveal(nodes.length);
  // 첫 화면 맞추기 방식은 캔버스가 뜰 때 한 번 정한다 — fitView prop 은 처음 뜰 때만 읽히므로 이후 노드 수가 바뀌어도 그대로 둔다(WD-1293)
  const [fitByProp] = useState(() => nodes.length <= REVEAL_BATCH);
  // 초점 재시도 체인이 공개 진행 여부를 읽게 넘긴다(위 revealDoneRef) — 그리기 뒤 바로, 체인의 다음 프레임보다 먼저
  useLayoutEffect(() => {
    revealDoneRef.current = revealDone;
  }, [revealDone]);
  /**
   * 공개 중 「전체 보기」를 눌렀는지(WD-1293 리뷰 후속) — 그때는 보인 노드만 맞춰지므로 공개가 끝나면 전체로 다시 맞춘다.
   * 그 뒤 사용자가 직접 이동·줌하면(onMoveStart 의 사용자 이벤트) 그 화면을 존중해 지운다.
   */
  const fitAfterRevealRef = useRef(false);
  /** 공개 중 「전체 보기」 — 공개가 끝나면 전체로 다시 맞추게 표시한다(고정 참조라 렌더마다 xyflow 스토어를 갱신하지 않는다) */
  const handleControlsFitView = useCallback(() => {
    if (!revealDoneRef.current) fitAfterRevealRef.current = true;
  }, []);
  /** 사용자가 고른 화면은 존중한다 — 확대·축소 버튼(프로그램 이동이라 onMoveStart 의 event 가 null)도 다시 맞추기 요청을 거둔다 */
  const cancelFitAfterReveal = useCallback(() => {
    fitAfterRevealRef.current = false;
  }, []);
  /** 사용자가 직접 끌거나 휠로 옮기면(프로그램 이동은 event 가 null) 다시 맞추기 요청을 거둔다 */
  const handleMoveStart = useCallback((event: MouseEvent | TouchEvent | null) => {
    if (event) fitAfterRevealRef.current = false;
  }, []);
  const visibleNodes = useMemo(
    () => (visibleCount >= nodes.length ? nodes : nodes.slice(0, visibleCount)),
    [nodes, visibleCount],
  );

  const edges = useMemo<Edge[]>(() => {
    // 연결선 이름에 쓸 스텝 표시 이름을 스텝마다 한 번 만든다 — 이름이 없으면 「스텝 #순번」(WD-918)
    const labels = new Map(state.steps.map((s, i) => [s.tempId, stepDisplayName(s.name, i)]));
    const stepLabel = (tempId: string) => labels.get(tempId) ?? '';
    return state.steps.flatMap((step) =>
      step.dependsOnTempIds.map((depTempId) => ({
        id: `${depTempId}-${step.tempId}`,
        // xyflow 기본 영문 「Edge from … to …」 대신 스텝 이름으로 읽히게 한다(WD-918)
        ariaLabel: `「${stepLabel(depTempId)}」에서 「${stepLabel(step.tempId)}」(으)로 연결`,
        domAttributes: EDGE_DOM_ATTRS,
        source: depTempId,
        target: step.tempId,
        type: 'addStep',
        data: { readOnly, onInsertBetween, onRemoveEdge },
        selected: selectedEdgeIds.has(`${depTempId}-${step.tempId}`),
        animated:
          findStepExecution(
            executionData?.stepExecutions,
            state.steps.find((s) => s.tempId === depTempId)?.id,
          )?.status === 'RUNNING',
      })),
    );
  }, [state.steps, executionData, readOnly, onInsertBetween, onRemoveEdge, selectedEdgeIds]);

  /**
   * 줄이 바뀌거나 다른 스텝을 지나는 연결선에만 빈 길을 넣는다(WD-1969) — 끄는 중 자리까지 반영된 nodes 로 계산한다.
   * 길이 없는 연결선은 객체를 그대로 둔다.
   */
  const routedEdges = useMemo(() => {
    const lanes = computeEdgeLanes(
      nodes.map((n) => ({
        id: n.id,
        x: n.position.x,
        y: n.position.y,
        width: measuredSizes.get(n.id)?.width ?? DEFAULT_NODE_WIDTH,
        height: measuredSizes.get(n.id)?.height ?? DEFAULT_NODE_HEIGHT,
      })),
      edges,
    );
    if (lanes.size === 0) return edges;
    return edges.map((e) => {
      const lane = lanes.get(e.id);
      return lane ? { ...e, data: { ...e.data, lane } } : e;
    });
  }, [nodes, edges, measuredSizes]);

  /** 공개된 노드끼리만 잇는 연결선 — 공개가 끝나면 routedEdges 그대로 넘긴다 */
  const visibleEdges = useMemo(() => {
    if (visibleCount >= nodes.length) return routedEdges;
    const ids = new Set(visibleNodes.map((n) => n.id));
    return routedEdges.filter((e) => ids.has(e.source) && ids.has(e.target));
  }, [routedEdges, nodes.length, visibleCount, visibleNodes]);

  const onNodeClick: NodeMouseHandler = (_event, node) => {
    // SELECT_STEP is allowed in readOnly mode (non-destructive, enables ExecutionStepPanel)
    clearEdgeSelection();
    dispatch({ type: 'SELECT_STEP', payload: { tempId: node.id } });
  };

  /** 마우스로 끌린 노드 id(끌기 시작~끝) — 끌기 끝의 위치 변경과 화살표 키 이동의 위치 변경을 구분한다 */
  const draggingIdsRef = useRef<Set<string>>(new Set());
  /** 키보드(화살표)로 옮긴 결과를 알리는 한국어 문구 — 캔버스 자체 aria-live 영역에 그린다 */
  const [moveAnnouncement, setMoveAnnouncement] = useState('');

  /**
   * 마우스 끌기 끝 — 사용자가 끈 노드 하나만 저장한다.
   * xyflow 는 이미 selected 인(설정을 연) 다른 스텝도 함께 끌 대상으로 모아 그쪽 위치 변경도 보내므로,
   * onNodesChange 로 저장하면 엉뚱한 스텝이 같이 옮겨진다(WD-1046).
   */
  const onNodeDragStop: OnNodeDrag<StepNodeType> = (_event, node) => {
    // 읽기 전용이어도 덮어쓰기는 먼저 비운다(잔재 방지)
    setDragOverride(null);
    if (readOnly) return;
    dispatch({
      type: 'UPDATE_NODE_POSITION',
      payload: { tempId: node.id, position: node.position },
    });
  };

  /**
   * 끄는 동안 — 사용자가 잡은 노드(node) 하나의 위치만 덮어쓰기로 둔다(WD-1057).
   * onNodesChange 의 dragging 변경은 함께 끌린 selected 노드도 보내므로 쓰지 않는다.
   */
  const onNodeDrag: OnNodeDrag<StepNodeType> = (_event, node) => {
    if (readOnly) return;
    setDragOverride({ id: node.id, position: node.position, steps: state.steps });
  };

  /**
   * 화살표 키 이동만 steps 에 반영하고 한국어로 알린다(xyflow 영문 알림은 비워 둠, WD-1046).
   * dragging:true 를 받은 id 는 마우스 끌기이므로 기록해 두었다가, 끝(dragging:false)에서 지우기만 하고
   * 저장·알림은 하지 않는다 — 저장은 onNodeDragStop 이 끈 노드 하나만 한다.
   */
  const onNodesChange: OnNodesChange<StepNodeType> = (changes) => {
    // 잰 크기는 보기 모드에서도 필요하므로 읽기 전용 검사보다 먼저 모은다(WD-1969). 달라진 것이 없으면 상태를 그대로 둔다
    const resized = changes.flatMap((c) => (c.type === 'dimensions' && c.dimensions ? [[c.id, c.dimensions] as const] : []));
    if (resized.length > 0) {
      setMeasuredSizes((prev) => {
        const changed = resized.filter(
          ([id, size]) => prev.get(id)?.width !== size.width || prev.get(id)?.height !== size.height,
        );
        if (changed.length === 0) return prev;
        // 삭제·취소·다른 파이프라인으로 사라진 스텝의 id 는, 지금 steps 에 없으면 버려 쌓이지 않게 한다
        const stepIds = new Set(state.steps.map((s) => s.tempId));
        return new Map([...[...prev].filter(([id]) => stepIds.has(id)), ...changed]);
      });
    }
    // 읽기 전용으로 바뀌면 끝나지 않은 끌기 id 가 남지 않게 비운다
    if (readOnly) {
      draggingIdsRef.current.clear();
      return;
    }
    for (const change of changes) {
      if (change.type !== 'position' || !change.position) continue;
      if (change.dragging) {
        draggingIdsRef.current.add(change.id);
        continue;
      }
      // 끌기 끝(함께 끌린 노드 포함) — 기록만 지운다
      if (draggingIdsRef.current.delete(change.id)) continue;
      const index = state.steps.findIndex((s) => s.tempId === change.id);
      const step = state.steps[index];
      if (!step) continue;
      dispatch({
        type: 'UPDATE_NODE_POSITION',
        payload: { tempId: change.id, position: change.position },
      });
      const dx = change.position.x - step.position.x;
      const dy = change.position.y - step.position.y;
      // 위치가 그대로면(경계 등) 알릴 이동이 없다 — 저장만 하고 알림은 내지 않는다
      if (dx === 0 && dy === 0) continue;
      const direction = dx !== 0 ? (dx > 0 ? '오른쪽' : '왼쪽') : dy > 0 ? '아래' : '위';
      setMoveAnnouncement(
        // 이름이 없으면 연결선 라벨과 같이 「스텝 #순번」으로 부른다
        `「${stepDisplayName(step.name, index)}」 스텝을 ${direction}(으)로 옮겼습니다 (가로 ${Math.round(change.position.x)}, 세로 ${Math.round(change.position.y)})`,
      );
    }
  };

  const onConnect: OnConnect = (connection) => {
    if (readOnly) return;
    if (!connection.source || !connection.target) return;
    dispatch({
      type: 'ADD_EDGE',
      payload: { sourceTempId: connection.source, targetTempId: connection.target },
    });
  };

  /**
   * 선택된 연결선을 Backspace·Delete 로 끊는다. React Flow 의 deleteKeyCode 는 문서 전체 키를 들어
   * 설정 패널의 버튼에 포커스가 있을 때도 연결이 지워지므로, 캔버스 안에서 누른 키만 처리한다.
   */
  const handleCanvasKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // 노드 요소 자체에서 누른 Enter/Space 는 스텝 설정(수정)·스텝 정보(보기 — 읽기 전용 설정 또는 실행 결과) 패널을 연다 (WD-1046).
    // xyflow 는 이 키에서 내부 선택만 하고 onNodeClick 을 부르지 않아 키보드로는 패널에 닿지 못했다.
    // 노드 안 버튼·입력칸에서 온 키는 target 이 노드 요소가 아니므로 제외해 버튼 동작을 가로채지 않는다.
    // 보기 모드에서도 열려야 하므로 readOnly 검사보다 먼저 처리한다.
    if (e.key === 'Enter' || e.key === ' ') {
      const target = e.target as HTMLElement;
      const tempId = target.classList.contains('react-flow__node') ? target.dataset.id : undefined;
      if (tempId) {
        e.preventDefault(); // Space 의 페이지 스크롤 방지
        clearEdgeSelection();
        dispatch({ type: 'SELECT_STEP', payload: { tempId } });
        return;
      }
    }
    if (readOnly || (e.key !== 'Backspace' && e.key !== 'Delete')) return;
    if ((e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return;
    const targets = edges.filter((edge) => edge.selected);
    if (targets.length === 0) return;
    e.preventDefault();
    // 연결선을 하나씩 끊는다 — 각 끊기가 onRemoveEdge 안에서 초점을 앞 노드로 옮기게 예약하며(키보드 경로),
    // 여러 연결선이 한 번에 끊기면 마지막 예약이 남아 그 앞 노드로 초점이 간다(WD-1034).
    for (const edge of targets) onRemoveEdge(edge.source, edge.target);
  };

  const handleAddStep = () => {
    // 노드 카드 크기(가로 220px)보다 완전 랜덤 좌표 범위가 좁으면 신규 스텝이
    // 기존 스텝과 겹쳐 배치될 확률이 높다(#668). 기존 마지막 스텝 위치에서
    // 오른쪽/아래로 일정 간격 오프셋을 주는 계단식 배치로 겹침을 방지한다.
    const lastStep = state.steps[state.steps.length - 1];
    const position = lastStep
      ? { x: lastStep.position.x + 280, y: lastStep.position.y + 60 }
      : { x: 100, y: 100 };
    dispatch({
      type: 'ADD_STEP',
      payload: { position },
    });
  };

  const handleAutoLayout = () => {
    // 창을 바꾼 직후 눌러도 지금 크기로 배치하게, 미뤄 둔 크기 알림을 먼저 보낸다
    reportCanvasSize();
    dispatch({ type: 'AUTO_LAYOUT' });
  };

  /**
   * 캔버스 크기를 재서 알린다(WD-1969) — 불러온 파이프라인은 크기를 알아야 배치한다.
   * 첫 측정은 레이아웃 effect 안에서 보내 화면이 그려지기 전에 배치가 끝난다. 크기를 못 재는 환경(0)도 그대로 알려 대기를 푼다.
   * 스텝이 없으면 캔버스 div 가 없으므로, 생길 때 다시 단다.
   */
  const canvasRef = useRef<HTMLDivElement>(null);
  const reportCanvasSize = useCallback(() => {
    const el = canvasRef.current;
    if (el) dispatch({ type: 'SET_CANVAS_SIZE', payload: { width: el.clientWidth, height: el.clientHeight } });
  }, [dispatch]);
  const hasSteps = state.steps.length > 0;
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    reportCanvasSize();
    if (typeof ResizeObserver === 'undefined') return;
    // 창·옆 패널을 끄는 동안 매 프레임 페이지를 다시 그리지 않게, 크기 변화가 멎은 뒤 한 번만 알린다
    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(reportCanvasSize, RESIZE_SETTLE_MS);
    });
    observer.observe(el);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [hasSteps, reportCanvasSize]);

  /**
   * 전체 보기 여백(WD-1969) — 배치의 줄 수 계산과 같은 FIT_PADDING 이되, 최소 배율로도 여백 안에 다 못 넣는 축은 0 이다(fitPadding 참고).
   * 값이 바뀔 때만 새 객체를 만든다.
   */
  const { top, right, bottom, left } = fitPadding(
    state.steps.map((s) => s.position),
    state.canvasSize,
    FIT_ZOOM.minZoom,
  );
  const fitOptions = useMemo<FitOptions>(
    () => ({ ...FIT_ZOOM, padding: { top: `${top}px`, right: `${right}px`, bottom: `${bottom}px`, left: `${left}px` } }),
    [top, right, bottom, left],
  );

  // 읽기 전용이 되거나 대상 스텝이 사라지면(저장 완료·재조회) 창을 닫고 요청도 버린다 —
  // 남겨 두면 다시 열리거나, 닫히는 창의 「삭제」가 먹는다(WD-952)
  // 저장 중 잠금(WD-953) 뒤로는 저장 경로로 이 상황에 닿지 않아 방어용으로 남긴다
  const canConfirmDelete = !readOnly && state.steps.some((s) => s.tempId === pendingDeleteId);
  if (pendingDeleteId !== null && !canConfirmDelete) setPendingDeleteId(null);

  if (!hasSteps) {
    return (
      <div className="relative flex h-full w-full flex-col items-center justify-center gap-4 rounded-lg border-2 border-dashed border-border bg-muted">
        <p className="text-muted-foreground">첫 번째 스텝을 추가하세요</p>
        {!readOnly && (
          // 패널 「스텝 삭제」로 스텝이 하나도 남지 않으면 초점을 이 버튼으로 보낸다(WD-1051).
          // 속성 이름을 바꾸면 StepConfigPanel 의 선택자도 맞춘다.
          <button
            onClick={handleAddStep}
            data-canvas-add-step=""
            // 디자인 시스템 3px 초점 링(WD-1592) — 기본 1px 윤곽 대신(rounded-md 은 이미 있음)
            className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow hover:bg-primary/90 outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            <Plus className="h-5 w-5" />
            스텝 추가
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      <div ref={canvasRef} className="relative h-full w-full [&_.react-flow]:text-sm" onKeyDown={handleCanvasKeyDown}>
        {/* 배치 전에는 ReactFlow 를 띄우지 않는다(WD-1969) — 배치 전 자리가 잠깐 보이거나, 첫 맞춤이 그 자리를 읽지 않게 */}
        {!state.layoutPending && (
          <ReactFlow
            nodes={visibleNodes}
            edges={visibleEdges}
            nodeTypes={nodeTypes as never}
            edgeTypes={edgeTypes}
            defaultEdgeOptions={defaultEdgeOptions}
            onNodeClick={onNodeClick}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            onNodesChange={onNodesChange}
            onConnect={onConnect}
            onEdgesChange={onEdgesChange}
            deleteKeyCode={null}
            onPaneClick={() => {
              clearEdgeSelection();
              dispatch({ type: 'SELECT_STEP', payload: { tempId: null } });
            }}
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            elementsSelectable={!readOnly}
            maxZoom={1}
            // 좁은 화면(375px)에서 기본 최소 배율 0.5 에 걸려 「전체 보기」로도 스텝 세 개가 한 화면에 들어오지 않았다(WD-456)
            minZoom={0.2}
            // 처음 뜰 때 한 묶음(25개) 이하면 예전처럼 fitView prop 이 맞춘다(xyflow 가 측정 뒤로 미뤄 맞춤).
            // 그보다 많으면 prop 은 첫 묶음만 보고 맞춰 점진 공개와 어긋나므로 끄고 InitialFit 이 맡는다(WD-1293)
            fitView={fitByProp}
            fitViewOptions={fitOptions}
            // 사용자가 직접 화면을 옮기면 공개 뒤 다시 맞추기 요청을 거둔다(WD-1293 리뷰 후속)
            onMoveStart={handleMoveStart}
            proOptions={{ hideAttribution: true }}
            ariaLabelConfig={readOnly ? KO_ARIA_LABEL_CONFIG_VIEW : KO_ARIA_LABEL_CONFIG_EDIT}
            // WD-918: 스크린리더가 캔버스 영역을 영문 기본값 대신 한국어 이름으로 읽게 한다
            aria-label="파이프라인 다이어그램"
          >
            <Background color={resolvedTheme === 'dark' ? 'oklch(1 0 0 / 8%)' : undefined} />
            {/* WD-883: 확대·축소·전체 보기 버튼 크기는 index.css 의 .react-flow__controls-button 규칙(32×32)으로 키운다 */}
            <Controls
              showInteractive={!readOnly}
              fitViewOptions={fitOptions}
              // 공개 중 「전체 보기」는 보인 노드만 맞추므로 공개가 끝나면 전체로 다시 맞추게 표시한다(WD-1293 리뷰 후속)
              onFitView={handleControlsFitView}
              onZoomIn={cancelFitAfterReveal}
              onZoomOut={cancelFitAfterReveal}
            />
            {!fitByProp && <InitialFit nodes={nodes} done={revealDone} fitOptions={fitOptions} />}
            <FitAfterReveal done={revealDone} fitAfterRevealRef={fitAfterRevealRef} fitOptions={fitOptions} />
            <FitWhenAddedHidden steps={state.steps} selectedStepId={state.selectedStepId} fitOptions={fitOptions} />
            <FitAfterLayout layoutCount={state.layoutCount ?? 0} done={revealDone} fitOptions={fitOptions} />
          </ReactFlow>
        )}

        {/* 화살표 이동 알림 — xyflow 영문 알림 대신 한국어로 읽히게 하는 자체 알림 영역(WD-1046) */}
        <div role="status" aria-live="polite" className="sr-only" data-testid="canvas-move-announcement">
          {moveAnnouncement}
        </div>

        {/* 수정모드 표시 (좌상단) */}
        {!readOnly && (
          <div className="absolute left-3 top-3 z-10 flex items-center gap-1.5 rounded-md border bg-background/90 px-2.5 py-1 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur-sm">
            <Pencil className="h-3 w-3" />
            수정모드
          </div>
        )}

        {/* 자동 정렬 + 스텝 추가 (우상단, 실행 상세에서는 숨김) — 칠은 FLOATING_BUTTON_CLASS 참고(WD-778) */}
        {!executionData && (
          <div className="absolute right-3 top-3 z-10 flex items-center gap-1.5">
            <Button variant="outline" size="sm" className={FLOATING_BUTTON_CLASS} onClick={handleAutoLayout}>
              <LayoutGrid className="h-3.5 w-3.5" />
              자동 정렬
            </Button>
            {!readOnly && (
              <Button variant="outline" size="sm" className={FLOATING_BUTTON_CLASS} onClick={handleAddStep}>
                <Plus className="h-3.5 w-3.5" />
                스텝 추가
              </Button>
            )}
          </div>
        )}
      </div>

      {/* 스텝 삭제 확인 — 캔버스 div 의 형제여야 한다(이유는 pendingDeleteId 선언부, WD-952·#536) */}
      <AlertDialog
        open={canConfirmDelete}
        onOpenChange={(open) => { if (!open) setPendingDeleteId(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>스텝 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              정말 이 스텝을 삭제하시겠습니까? 저장하기 전까지는 취소가 가능합니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const tempId = pendingDeleteId;
                setPendingDeleteId(null);
                if (tempId) dispatch({ type: 'REMOVE_STEP', payload: { tempId } });
              }}
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** 전체 보기의 배율 범위 */
const FIT_ZOOM = { maxZoom: 1, minZoom: 0.2 } as const;
/** 전체 보기 옵션 — 첫 화면·「전체 보기」 버튼·공개 뒤 맞춤이 같은 값을 쓴다 */
type FitOptions = typeof FIT_ZOOM & { padding: Record<'top' | 'right' | 'bottom' | 'left', `${number}px`> };
/** 미리 잡은 화면과 지금 화면이 같은지 볼 때의 허용 오차(px·배율) — 부동소수 오차만 흡수한다 */
const VIEWPORT_EPSILON = 0.5;
/** 미리 잡은 화면과 지금 화면의 배율이 같은지 볼 때의 허용 오차 */
const ZOOM_EPSILON = 0.005;

/**
 * 처음 연 화면을 전체 보기로 맞춘다(WD-1293).
 * 캔버스가 뜰 때 노드가 묶음(25개)보다 많을 때만 쓴다 — 그 이하면 예전처럼 ReactFlow 의 fitView prop 이 맞춘다.
 * - 점진 공개가 필요한 많은 노드면, prop 처럼 첫 묶음만 보고 맞췄다가 나머지가 나오며 줌아웃되는 일이 없도록
 *   (dagre 위치는 이미 모든 노드에 있으므로) 전체 노드의 경계로 화면을 첫 그리기 전에 미리 잡는다.
 *   공개가 끝난 뒤의 fitView 는 실제 측정 크기로 맞추는 정밀 보정이라 눈에 띄는 변화가 거의 없다(단 사용자가 공개 중 화면을 옮겼으면 건너뛴다).
 * 맞추기는 이 캔버스가 뜬 뒤 첫 공개에서만 한다 — 이후 늘어남이 사용자가 옮긴 화면을 되돌리지 않게 한다.
 * ReactFlow 자식이라 useReactFlow 를 별도 Provider 없이 쓸 수 있다.
 */
function InitialFit({ nodes, done, fitOptions }: { nodes: StepNodeType[]; done: boolean; fitOptions: FitOptions }) {
  const { fitView, setViewport, getViewport } = useReactFlow();
  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);
  const total = nodes.length;
  const fittedRef = useRef(false); // 최종 맞추기를 이미 했는지
  const presetViewportRef = useRef<{ x: number; y: number; zoom: number } | null>(null); // 미리 잡은 화면 — 공개 중 사용자가 옮겼는지 가리는 기준

  // 공개가 필요한 크기로 처음 보이면 첫 그리기 전에 전체 경계로 화면을 잡는다
  useLayoutEffect(() => {
    if (fittedRef.current || presetViewportRef.current || total <= REVEAL_BATCH || width <= 0 || height <= 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.position.x);
      minY = Math.min(minY, n.position.y);
      maxX = Math.max(maxX, n.position.x + (n.measured?.width ?? DEFAULT_NODE_WIDTH));
      maxY = Math.max(maxY, n.position.y + (n.measured?.height ?? DEFAULT_NODE_HEIGHT));
    }
    const viewport = getViewportForBounds(
      { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
      width,
      height,
      fitOptions.minZoom,
      fitOptions.maxZoom,
      fitOptions.padding,
    );
    presetViewportRef.current = viewport;
    void setViewport(viewport);
  }, [nodes, total, width, height, setViewport, fitOptions]);

  // 점진 공개가 끝나면 한 번 정밀 보정한다
  useEffect(() => {
    // 미리 잡은 화면이 있을 때(점진 공개 경로)만 보정한다
    if (!presetViewportRef.current || !done || fittedRef.current) return;
    // 마지막 묶음의 노드 크기 측정이 끝난 뒤 맞추도록 다음 프레임에 부른다
    const frame = requestAnimationFrame(() => {
      fittedRef.current = true;
      // 공개 중 사용자가 이동·줌했다면(지금 화면이 미리 잡은 화면과 다르면) 그 화면을 존중해 다시 맞추지 않는다
      const preset = presetViewportRef.current;
      const cur = getViewport();
      const moved =
        !!preset &&
        (Math.abs(cur.x - preset.x) > VIEWPORT_EPSILON ||
          Math.abs(cur.y - preset.y) > VIEWPORT_EPSILON ||
          Math.abs(cur.zoom - preset.zoom) > ZOOM_EPSILON);
      // 공개 중 「전체 보기」로 바뀐 화면은 여기서 건너뛰어도 FitAfterReveal 이 전체로 다시 맞춘다
      if (!moved) void fitView(fitOptions);
    });
    return () => cancelAnimationFrame(frame);
  }, [done, fitView, getViewport, fitOptions]);
  return null;
}

/**
 * 노드 점진 공개 중 「전체 보기」를 눌렀으면 공개가 끝난 뒤 전체로 다시 맞춘다(WD-1293 리뷰 후속).
 * 공개 중 「전체 보기」는 그때까지 보인 노드만 맞추고, InitialFit 은 그 화면 변화를 사용자 이동으로 보아 최종 맞춤을 건너뛴다.
 * 처음 열 때뿐 아니라 되돌리기 등으로 나중에 묶음보다 많이 늘어 공개할 때도 같다.
 */
function FitAfterReveal({ done, fitAfterRevealRef, fitOptions }: { done: boolean; fitAfterRevealRef: React.MutableRefObject<boolean>; fitOptions: FitOptions }) {
  const { fitView } = useReactFlow();
  useEffect(() => {
    if (!done || !fitAfterRevealRef.current) return;
    // 마지막 묶음의 노드 크기 측정이 끝난 뒤 맞추도록 다음 프레임에 부른다
    const frame = requestAnimationFrame(() => {
      if (!fitAfterRevealRef.current) return;
      fitAfterRevealRef.current = false;
      void fitView(fitOptions);
    });
    return () => cancelAnimationFrame(frame);
  }, [done, fitView, fitAfterRevealRef, fitOptions]);
  return null;
}

/**
 * 방금 더한 스텝이 캔버스 밖에 놓이면 화면을 전체에 맞춘다(WD-1969) — 여러 줄 배치에서는 빈 자리가 맨 윗줄 위나 맨 아랫줄 아래일 수 있어,
 * 그대로면 설정 패널만 열리고 스텝이 안 보인다. 보이는 자리면 화면을 건드리지 않는다.
 * 추가 액션은 새 스텝을 목록 끝에 붙이고 선택하므로, 하나 늘고 그 끝 스텝이 선택됐으면 방금 더한 것이다.
 */
function FitWhenAddedHidden({
  steps,
  selectedStepId,
  fitOptions,
}: {
  steps: PipelineEditorState['steps'];
  selectedStepId: string | null;
  fitOptions: FitOptions;
}) {
  const { fitView, getViewport } = useReactFlow();
  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);
  const prevCountRef = useRef(steps.length);
  useEffect(() => {
    const added = steps.length === prevCountRef.current + 1 ? steps[steps.length - 1] : undefined;
    prevCountRef.current = steps.length;
    if (!added || added.tempId !== selectedStepId) return;
    const { x, y, zoom } = getViewport();
    const left = added.position.x * zoom + x;
    const top = added.position.y * zoom + y;
    const hidden =
      left < 0 || top < 0 || left + DEFAULT_NODE_WIDTH * zoom > width || top + DEFAULT_NODE_HEIGHT * zoom > height;
    // 새 노드가 xyflow 에 들어간 뒤 맞추도록 다음 프레임에 부른다
    if (hidden) requestAnimationFrame(() => void fitView(fitOptions));
  }, [steps, selectedStepId, width, height, fitView, getViewport, fitOptions]);
  return null;
}

/**
 * 보이던 그래프를 리듀서가 다시 배치하면 화면을 새 배치에 맞춘다(WD-1969) — 「자동 정렬」·「스텝 삽입」·「다시 불러오기」,
 * 스텝이나 연결이 달라진 재조회·취소. 배치 횟수가 늘 때만 맞추므로 자리를 지킨 재조회·저장·창 크기 변화에는 화면이 그대로다.
 * 노드를 나눠 공개하는 중이면 보인 노드만 맞춰지지 않게 공개가 끝난 뒤(done) 맞춘다.
 */
function FitAfterLayout({ layoutCount, done, fitOptions }: { layoutCount: number; done: boolean; fitOptions: FitOptions }) {
  const { fitView } = useReactFlow();
  // 캔버스가 뜰 때의 첫 맞춤은 fitView prop·InitialFit 이 하므로, 처음 값은 처리한 것으로 본다
  const handledRef = useRef(layoutCount);
  useEffect(() => {
    if (!done || layoutCount === handledRef.current) return;
    // 새 자리가 xyflow 에 반영된 뒤 맞추도록 다음 프레임에 부른다
    const frame = requestAnimationFrame(() => {
      handledRef.current = layoutCount;
      void fitView(fitOptions);
    });
    return () => cancelAnimationFrame(frame);
  }, [layoutCount, done, fitView, fitOptions]);
  return null;
}

/**
 * @xyflow/react 컨트롤 패널/접근성 라벨의 한국어 i18n 설정 공통 부분.
 * Controls 4개 버튼(zoomIn/zoomOut/fitView/interactive) 및 컨트롤 컨테이너의
 * aria-label/title 이 한국어로 노출된다.
 */
const KO_CONTROLS_LABELS = {
  'controls.ariaLabel': '다이어그램 컨트롤',
  'controls.zoomIn.ariaLabel': '확대',
  'controls.zoomOut.ariaLabel': '축소',
  'controls.fitView.ariaLabel': '전체 보기',
  'controls.interactive.ariaLabel': '상호작용 잠금/해제',
} as const;

/** 스크린리더가 영문 node/edge 대신 「스텝」·「연결」로 읽게 하는 역할 설명 (WD-918) */
const STEP_DOM_ATTRS = { 'aria-roledescription': '스텝' } as const;
const EDGE_DOM_ATTRS = { 'aria-roledescription': '연결' } as const;

/** xyflow 는 이동 전 좌표로 알리고 같은 글이면 다시 읽히지 않아 비우고, 캔버스 자체 영역이 알린다(WD-1046) */
const NO_MOVE_ANNOUNCEMENT = () => '';

/** 노드 안내문 — xyflow 가 키보드 켬/끔에 따라 default·keyboardDisabled 중 하나를 쓰므로 두 키에 같이 넣는다 (WD-918) */
const EDIT_NODE_DESC =
  '스텝 노드입니다. Enter 나 Space 로 스텝 설정을 열고, 설정을 연 스텝은 화살표 키로 옮깁니다(Shift 와 함께 누르면 크게). 노드 안 「다음 스텝 추가」·「스텝 삭제」 버튼은 Tab 키로 이동할 수 있습니다.';
const VIEW_NODE_DESC = '스텝 노드입니다. Enter 나 Space 로 스텝 정보를 엽니다.';

/** 수정 모드 안내문 (WD-918). 12.10 에는 handle.ariaLabel 키가 없어 연결점 이름은 바꾸지 않는다. */
const KO_ARIA_LABEL_CONFIG_EDIT = {
  ...KO_CONTROLS_LABELS,
  'node.a11yDescription.default': EDIT_NODE_DESC,
  'node.a11yDescription.keyboardDisabled': EDIT_NODE_DESC,
  'node.a11yDescription.ariaLiveMessage': NO_MOVE_ANNOUNCEMENT,
  'edge.a11yDescription.default':
    '스텝 사이 연결입니다. Enter 나 Space 로 연결을 고른 뒤 Delete 나 Backspace 로 끊고, Escape 로 선택을 풉니다.',
};

/** 보기 모드 안내문 — 조작할 수 없으므로 설명만 읽힌다 (WD-918) */
const KO_ARIA_LABEL_CONFIG_VIEW = {
  ...KO_CONTROLS_LABELS,
  'node.a11yDescription.default': VIEW_NODE_DESC,
  'node.a11yDescription.keyboardDisabled': VIEW_NODE_DESC,
  'node.a11yDescription.ariaLiveMessage': NO_MOVE_ANNOUNCEMENT,
  'edge.a11yDescription.default': '스텝 사이 연결입니다.',
};
