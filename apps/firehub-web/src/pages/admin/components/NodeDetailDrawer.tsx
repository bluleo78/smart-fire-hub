import { EyeOff, X } from 'lucide-react';
import { type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { InlineBanner } from '@/components/ui/inline-banner';
import { useDataset } from '@/hooks/queries/useDatasets';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useDockedPanelEscape } from '@/hooks/useOverlayEscape';
import { isFocusDropped, isFocusLost } from '@/lib/focus-lost';
import { FOCUS_RING_INSET } from '@/lib/focus-ring';
import type { TypePalette } from '@/lib/ontology-colors';
import { cn } from '@/lib/utils';
import type { GraphEdge, GraphNode } from '@/types/ontology';

interface Props {
  // (WD-1796) 패널 요소의 DOM id — 이 패널을 여는 쪽이 aria-controls 로 가리킨다.
  id?: string;
  node: GraphNode | null;
  edges: GraphEdge[];
  nodesByKey: Map<string, GraphNode>;
  onClose: () => void;
  // 관계 항목 클릭 시 인접 노드로 이동(대상 노드가 그래프에 있을 때만 활성).
  onNavigate?: (key: string) => void;
  // (WD-1748) 이 노드가 이름 검색·타입 필터로 그래프에 숨은 까닭 — 있으면 안내를 그린다. 묶기가 켜져 있으면 함께 적힌다(WD-1808).
  hiddenReason?: string | null;
  // (WD-1748) 「그래프에서 보기」 — 걸린 조건과 「타입 묶기」를 풀고 캔버스를 이 노드로 옮기는 일은 부모가 한다.
  onShowInGraph?: () => void;
  // 패널 밖(목록·캔버스)에서 노드를 열 때마다 오르는 순번 — 같은 노드를 다시 연 것도 알아챈다(WD-1732).
  openSeq?: number;
  // 닫을 때 돌아갈 항목이 없으면(사라짐·캔버스로 다른 노드를 엶) 초점을 받을 대체 자리(WD-1745).
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  // 온톨로지 id → 현재 schema_version. node.ontologyId로 찾은 값과 node.schemaVersion을 비교해
  // 구버전 적재 여부를 표시한다(#678 — 노드마다 실제로 속한 온톨로지가 다를 수 있어, 하나의
  // "기본" 버전과 비교하던 이전 방식은 다른 온톨로지 소속 노드를 잘못 판정했다).
  schemaVersionByOntologyId?: Map<number, number>;
  // (#396) 타입 색 팔레트 — 캔버스·타입 필터와 같은 인스턴스를 받아야 인스펙터의 점 색이
  // 캔버스 노드와 일치한다.
  palette: TypePalette;
}

// 인스펙터 리사이즈 폭 범위(px) — AI 패널 규약(w-80=320)을 기본값으로 한다.
const MIN_WIDTH = 260;
const MAX_WIDTH = 560;
const DEFAULT_WIDTH = 320;
// 도킹 패널이 남겨 두는 캔버스 폭(px)(WD-1763).
const CANVAS_MIN_WIDTH = 280;
// 키보드(화살표) 1회 조작당 변화량(px) — 드래그와 달리 이산 조작이므로 체감 가능한 단위로 잡는다(#332).
const KEY_STEP = 16;

// (WD-372) Tailwind md(768px) 이상만 그래프 옆 도킹 패널로 둔다. 그보다 좁으면 320px 고정 패널이
// 화면 밖으로 밀려나 「닫기」·관계 버튼에 닿을 수 없었으므로, 화면 폭에 맞춘 모달(Dialog)로 띄운다.
// 창 폭은 모달 여부만 정하고, 도킹 안에서 옆/아래 시트는 캔버스 영역 폭이 정한다(WD-1763).
const DOCKED_MQ = '(min-width: 768px)';

/**
 * 표(데이터셋) 투영 노드의 출처 — 「출처 데이터셋: 이름 외 n개」(WD-382).
 * 표 투영에는 청크가 없어 예전엔 늘 「출처 청크 0개」로 보여 근거 없는 노드처럼 읽혔다. 첫 데이터셋 이름만 불러와 보이고
 * (노드 하나에 데이터셋이 여럿일 수 있다), 이름을 못 읽으면(권한 없음·삭제됨) id 로 대신한다.
 */
function DatasetProvenance({ datasetIds }: { datasetIds: number[] }) {
  const [firstId] = datasetIds;
  const { data: dataset } = useDataset(firstId);
  const rest = datasetIds.length - 1;
  return (
    <div className="mb-3 text-xs wrap-anywhere text-muted-foreground" data-testid="node-source-datasets">
      출처 데이터셋:{' '}
      <Link to={`/data/datasets/${firstId}`} className="text-primary hover:underline">
        {dataset?.name ?? `데이터셋 #${firstId}`}
      </Link>
      {rest > 0 && ` 외 ${rest}개`}
    </div>
  );
}

/** 속성 값 표시 — 수는 자릿수 구분 쉼표를 넣어 읽기 쉽게 한다(예: 9,077,284). */
const formatPropertyValue = (v: string | number) => (typeof v === 'number' ? v.toLocaleString('ko-KR') : v);

/** 폭을 허용 범위로 clamp. */
const clampWidth = (w: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w));

// 노드 상세 우측 인스펙터 — 선택 노드의 속성 + 인접 관계(들어오는/나가는 트리플)를 보여준다(읽기 전용).
// 좌측 엣지 드래그로 폭 조절(AISidePanel 패턴). 관계 항목은 대상 노드로 이동하는 버튼.
export default function NodeDetailDrawer({
  id,
  node,
  edges,
  nodesByKey,
  onClose,
  onNavigate,
  hiddenReason,
  onShowInGraph,
  openSeq = 0,
  fallbackFocusRef,
  schemaVersionByOntologyId,
  palette,
}: Props) {
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  // 지금 캔버스 영역에서 도킹 패널이 가질 수 있는 최대 폭(WD-1763)
  const [dockMax, setDockMax] = useState(MAX_WIDTH);
  // (WD-372) 도킹 가능 폭인지 — matchMedia가 없는 단위 테스트 환경은 기존 도킹 배치를 기본값으로 한다.
  const docked = useMediaQuery(DOCKED_MQ, true);
  // 드래그 시작점(clientX)과 시작 폭·그때의 상한을 보관 — null이면 드래그 중 아님.
  const dragRef = useRef<{ startX: number; startWidth: number; max: number } | null>(null);
  // (WD-1681) 지금 노드를 연 자리의 요소(트리거) — 닫을 때 초점을 여기로 되돌린다. 연 채 다른 노드를 열면 갱신한다(WD-1732).
  // 도킹 패널에서 닫으면 focus가 body로 떨어져 키보드 사용자가 자리를 잃었으므로 기억해 둔다. 좁은 화면 모달의 복원도 이 기록을 쓴다(WD-1749).
  const triggerRef = useRef<HTMLElement | null>(null);

  // (WD-1749) 닫을 때 돌아갈 자리 — 기억한 트리거가 DOM 에 있으면 그것, 없으면 대체 자리(WD-1745).
  // 모달은 닫힌 뒤에 current 를 읽으므로 값이 아니라 getter 로 둬 읽는 시점의 상태로 판정한다.
  const restoreTargetRef = useMemo<RefObject<HTMLElement | null>>(
    () => ({
      get current() {
        const trigger = triggerRef.current;
        return trigger?.isConnected ? trigger : (fallbackFocusRef?.current ?? null);
      },
    }),
    [fallbackFocusRef],
  );

  // (WD-1681) 탭 전환처럼 컴포넌트가 unmount/remount 되면 ref(인스턴스 상태)가 사라지고, 열린 채로
  // 다시 마운트되면 아래 focusin 리스너가 붙지 않아 아무것도 기록되지 않는다 — 「닫기」를 눌러도
  // 복원할 대상이 없어 초점이 body로 떨어진다(원래 결함 잔존). remount 직후의 activeElement 는
  // 방금 누른 탭 트리거라 「열기 직전 자리」로 쓸 수 있으므로, 마운트 시 기록이 비어 있을 때만 시드한다.
  useEffect(() => {
    if (triggerRef.current) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) triggerRef.current = active;
  }, []);

  // (WD-1681) 인스펙터가 닫혀 있는 동안(node falsy)에만 문서 focusin으로 마지막 포커스 요소를 기록한다.
  // 열려 있는 동안에는 리스너를 떼 둔다 — 닫혀 있는 동안만 기록해야 「닫기」 버튼 자신이 트리거로
  // 기록되는 오염이 생기지 않는다.
  useEffect(() => {
    if (node) return undefined;
    const onFocusIn = (e: Event) => {
      if (e.target instanceof HTMLElement) triggerRef.current = e.target;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [node]);

  // (WD-1725) 도킹 패널 자신 — Esc 때 가려졌는지·초점이 안에 있는지 판정하는 데 쓴다.
  const asideRef = useRef<HTMLElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  // (WD-1745) 좁은 화면 모달의 스크롤 상자 — 노드가 바뀔 때 맨 위로 올리는 데 쓴다.
  const dialogRef = useRef<HTMLDivElement>(null);
  // (WD-1745) 좁은 화면에서 관계로 옮기면 「닫기」가 초점을 받는다 — 모달 자체에 두면 Shift+Tab 이 움직이지 않는다.
  // 모달 이름은 타입이라, 설명으로 노드 이름을 이어 스크린리더가 옮겨 간 노드를 읽게 한다.
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const nameId = useId();
  // (WD-1748) 「그래프에서 보기」 버튼이 설명으로 가리키는 까닭 줄의 id.
  const hiddenReasonId = useId();

  // (WD-1732) 이번 노드 바뀜이 패널 안 관계 버튼에서 비롯했는지 표식 — 아래 effect 가 한 번 읽고 지운다.
  const navigatedInsideRef = useRef(false);

  const nodeKey = node?.key;
  // (WD-1745) 직전 노드·여는 순번 — 「밖에서 다른 노드를 열었다」를 가려낸다. 마운트 시의 값으로 시작해야
  // 탭 전환 remount 가 새로 연 것으로 읽히지 않는다.
  const prevOpenRef = useRef({ nodeKey, openSeq });
  // (WD-1732) 노드 바뀜 — 인스펙터를 연 채 목록에서 다른 노드를 열면, 닫을 때 돌아갈 자리도 그 항목으로 갱신한다.
  // 열려 있는 동안은 위의 focusin 기록이 떼어져 있어 노드가 바뀌는 순간의 초점을 여기서 읽는다.
  // 잃은 초점(캔버스 클릭 — body·본문 main)이나 패널 안 요소(「닫기」 등)는 돌아갈 자리가 아니다. 그런 채로 밖에서
  // 다른 노드를 열었으면(여는 순번과 노드가 함께 바뀜) 앞 항목은 옛 노드의 것이라 비운다(WD-1745).
  // 같은 노드 다시 열기·폭 변경·관계 버튼 이동에서는 앞 기록을 지킨다.
  // 관계 버튼으로 옮겨 이미 보이는 노드를 목록에서 다시 열면 nodeKey 는 그대로라 openSeq 로 알아챈다.
  // 관계 버튼 이동이면 초점이 어디에 있든 패널(좁은 화면은 모달의 「닫기」)이 받아 옮겨 간 노드를 알린다(복원 자리는 그대로, WD-1745).
  // 관계 버튼을 거치지 않은 바뀜(캔버스 클릭 등)에서는 초점을 빼앗지 않는다.
  // (WD-1749) 좁은 화면에서도 밖에서 다른 노드를 열면 같은 규칙으로 기록한다. Radix 가 passive effect 에서 초점을 모달로
  // 옮기기 전에 연 자리를 읽어야 하므로 layout effect 다.
  useLayoutEffect(() => {
    const navigatedInside = navigatedInsideRef.current;
    navigatedInsideRef.current = false;
    const prev = prevOpenRef.current;
    // 닫힘에서도 직전 값은 따라가야 하므로 아래 return 보다 먼저 갱신한다.
    prevOpenRef.current = { nodeKey, openSeq };
    if (nodeKey === undefined) return;
    if (navigatedInside) {
      (docked ? asideRef : closeButtonRef).current?.focus({ preventScroll: true });
      return;
    }
    const openedOtherFromOutside = openSeq !== prev.openSeq && nodeKey !== prev.nodeKey;
    // (WD-1749) 좁은 화면은 모달이라 밖에서 다른 노드를 연 때만 기록을 바꾼다 — 폭 변경·모달 안 초점은 앞 기록을 지킨다.
    if (!docked && !openedOtherFromOutside) return;
    const panel = docked ? asideRef.current : dialogRef.current;
    const active = document.activeElement;
    if (active instanceof HTMLElement && !isFocusLost(active) && !panel?.contains(active)) {
      triggerRef.current = active;
    } else if (openedOtherFromOutside) {
      triggerRef.current = null;
    }
  }, [nodeKey, openSeq, docked]);

  // (WD-1745) 노드가 바뀌면 앞 노드에서 내려 둔 스크롤을 맨 위로 — 새 노드의 이름이 화면 밖에 남지 않게, 그리기 전에 맞춘다.
  useLayoutEffect(() => {
    if (asideRef.current) asideRef.current.scrollTop = 0;
    if (dialogRef.current) dialogRef.current.scrollTop = 0;
  }, [nodeKey]);

  // (WD-1748) 이번 모달 닫힘이 「그래프에서 보기」에서 비롯했는지 표식 — 아래 닫힘 핸들러가 한 번 읽고 지운다.
  const closedByShowInGraphRef = useRef(false);

  // (WD-1749) 모달이 사라진 뒤의 초점. 노드가 제자리에서 닫힌 때(직전 노드가 비어 있음)만 공용 복원에 맡긴다.
  // 노드가 남은 채 모달만 사라지는 경우는 둘이다 — 탭·페이지가 바뀜(뒤로 가기): 「그래프 탐색」 탭은 초점만 받아도 선택돼
  // 이동이 되돌려질 수 있으므로 복원하지 않는다. 화면이 넓어짐: 이어서 보이는 도킹 패널이 초점을 받는다.
  // (WD-1748) 「그래프에서 보기」로 닫으면 연 자리로 돌아가지 않고 대체 자리(「그래프 탐색」 탭)로 보낸다 — 연 자리가 노드 목록
  // 항목이면 초점을 받아 펼쳐진 목록이 가운데로 옮겨 온 노드를 덮는다. triggerRef 를 비우는 것만으로는 안 된다:
  // 공용 복원은 모달을 열 때 따로 잡아 둔 트리거를 restoreFocusRef 보다 먼저 쓰므로, 여기서 preventDefault 로 막아야 한다.
  const handleModalCloseAutoFocus = useCallback((event: Event) => {
    if (closedByShowInGraphRef.current) {
      closedByShowInGraphRef.current = false;
      event.preventDefault();
      fallbackFocusRef?.current?.focus();
      return;
    }
    if (prevOpenRef.current.nodeKey === undefined) return;
    event.preventDefault();
    if (isFocusLost()) asideRef.current?.focus({ preventScroll: true });
  }, [fallbackFocusRef]);

  // (WD-1681) 닫기 경로(닫기 버튼·모달 닫힘·Esc)를 한 곳으로 모은 핸들 — docked(≥768px)일 때만
  // onClose() 뒤에 초점을 트리거로 되돌린다. onClose()를 먼저 불러야 부모 상태(예: setSelected(null))
  // 변경과 초점 복원의 순서가 정해지고, React 이벤트 배치 덕분에 그 뒤의 렌더링(인스펙터 제거)은
  // 핸들이 끝난 뒤에 와 초점이 흔들리지 않는다. 좁은 화면 모달은 닫힌 뒤 DialogContent 가
  // restoreFocusRef 로 같은 자리에 되돌리므로(WD-1749) 여기서는 docked 일 때만 옮긴다.
  const handleClose = useCallback(() => {
    const target = restoreTargetRef.current;
    onClose();
    if (docked) target?.focus();
  }, [docked, onClose, restoreTargetRef]);

  // (WD-1725) 도킹 패널을 Esc 로 닫는다(도움말의 「Esc — 다이얼로그/패널 닫기」). Esc 가 다른 곳의 몫인 경우는 공용 훅이 거른다.
  // 좁은 화면 모달은 Radix Dialog 가 Esc 를 처리하므로 걸지 않는다.
  const handleEscape = useCallback(() => {
    // 초점이 패널 안이거나 이미 사라졌을 때만 트리거로 되돌린다. 그 밖(다른 노드 항목·AI 패널 버튼 등)이면
    // 사용자가 지금 있는 자리이므로 닫기만 하고 초점은 건드리지 않는다.
    const active = document.activeElement;
    if (isFocusDropped(active) || asideRef.current?.contains(active)) handleClose();
    else onClose();
  }, [handleClose, onClose]);
  useDockedPanelEscape(asideRef, docked && node !== null, handleEscape);

  // (WD-1763) 시트로 바뀌며 폭 조절 핸들이 숨으면 핸들에 있던 초점을 패널이 받는다.
  // Chrome 은 숨은 요소의 초점을 먼저 떨어뜨려 blur 로 알리고, 그러지 않는 브라우저는 아래 크기 관찰에서 잡는다.
  const keepFocusFromHiddenHandle = useCallback(() => {
    const handle = handleRef.current;
    if (handle && getComputedStyle(handle).display === 'none') asideRef.current?.focus({ preventScroll: true });
  }, []);

  // (WD-1763) 도킹 폭 상한을 캔버스 영역 폭에서 구한다.
  // 레이아웃이 없는 단위 테스트(폭 0)에서는 원래 상한을 쓴다.
  const isOpen = node !== null;
  useLayoutEffect(() => {
    const area = asideRef.current?.parentElement;
    if (!docked || !isOpen || !area || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      setDockMax(area.clientWidth ? clampWidth(area.clientWidth - CANVAS_MIN_WIDTH) : MAX_WIDTH);
      if (document.activeElement === handleRef.current) keepFocusFromHiddenHandle();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, [docked, isOpen, keepFocusFromHiddenHandle]);

  // window 리스너로 캔버스 밖 드래그까지 추적한다(핸들은 mount 시 1회만 바인딩).
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      // 오른쪽 패널이므로 왼쪽으로 끌수록(clientX 감소) 넓어진다.
      // 상한까지만 저장한다 — 보이지 않던 폭이 남으면 창을 넓혔을 때 패널이 갑자기 넓어진다(WD-1763).
      setWidth(Math.min(clampWidth(d.startWidth + (d.startX - e.clientX)), d.max));
    };
    const onUp = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // (WD-1763) 상한에 묶인 실제 폭 — 화면 폭이자 드래그·키보드의 시작점이고 스크린리더에 알리는 값이다. 조작을 state 폭에서
  // 시작하면 상한에 묶인 동안 한동안 먹지 않는다.
  const shownWidth = Math.min(width, dockMax);

  const startDrag = (e: React.MouseEvent) => {
    dragRef.current = { startX: e.clientX, startWidth: shownWidth, max: dockMax };
    // 드래그 중 텍스트 선택/커서 깜빡임 방지.
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  // 키보드 폭 조절(#332) — 마우스 전용이던 리사이즈 핸들에 window-splitter 조작을 부여한다.
  // 방향 규약: 이 인스펙터는 오른쪽 고정이라 드래그도 "왼쪽으로 끌면 넓어진다". 화살표도 이를 따라
  // ←가 폭 증가 / →가 폭 감소다. aria-valuenow(=폭)와 화살표 방향이 반대로 보이지만,
  // 사용자가 보는 것은 "핸들이 움직이는 방향"이므로 마우스와 일치시키는 편이 혼란이 적다.
  const onHandleKeyDown = (e: React.KeyboardEvent) => {
    let next: number | null = null;
    if (e.key === 'ArrowLeft') next = shownWidth + KEY_STEP;
    else if (e.key === 'ArrowRight') next = shownWidth - KEY_STEP;
    // Home/End는 노출한 aria-valuemin/max에 맞춘다 — Home=최소 폭, End=최대 폭.
    else if (e.key === 'Home') next = MIN_WIDTH;
    else if (e.key === 'End') next = dockMax;
    if (next === null) return;
    // aside가 overflow-y-auto라 화살표/Home/End가 스크롤로 새는 것을 막는다.
    e.preventDefault();
    setWidth(Math.min(clampWidth(next), dockMax));
  };

  // (WD-1748) 안내는 버튼을 누르면 사라지므로 초점을 먼저 옮긴다 — 도킹 패널은 자신이 받고,
  // 좁은 화면 모달은 캔버스를 가리므로 닫는다. 이 경로의 초점은 연 자리가 아니라 대체 자리로 간다(handleModalCloseAutoFocus).
  const showInGraph = () => {
    onShowInGraph?.();
    if (docked) {
      asideRef.current?.focus({ preventScroll: true });
      return;
    }
    closedByShowInGraphRef.current = true;
    handleClose();
  };

  if (!node) return null;

  // 이 노드가 실제로 적재된 온톨로지의 현재 schema_version. ontologyId가 없는 레거시 노드는
  // 기준을 알 수 없으므로 undefined로 두어 배지를 표시하지 않는다.
  const currentSchemaVersion =
    node.ontologyId != null ? schemaVersionByOntologyId?.get(node.ontologyId) : undefined;

  // 이 노드가 주어(subject)/목적어(object)인 관계를 각각 수집한다.
  const outgoing = edges.filter((e) => e.subjectKey === node.key);
  // 자기 관계(양끝이 이 노드)는 나가는 쪽에 이미 있으므로 뺀다 — 넣으면 관계 하나가 두 줄로 보여 목록의 「관계 N개」와 어긋난다(WD-1998).
  const incoming = edges.filter((e) => e.objectKey === node.key && e.subjectKey !== node.key);
  // 출처 데이터셋·속성은 응답에 없을 수 있다(문서 노드·속성 없는 노드) — 빈 값으로 맞춰 아래 분기를 단순하게 둔다(WD-382)
  const sourceDatasetIds = node.sourceDatasetIds ?? [];
  const propertyEntries = Object.entries(node.properties ?? {});
  const nameOf = (k: string) => nodesByKey.get(k)?.name ?? k;

  // 관계 대상 렌더 — 그래프에 존재하는 노드면 클릭 이동 버튼, 아니면 plain text.
  const target = (k: string) =>
    onNavigate && nodesByKey.has(k) ? (
      <button
        type="button"
        onClick={() => {
          // (WD-1732) 자기 자신을 가리키는 관계는 노드가 안 바뀌므로 표식을 남기지 않는다(다음 바뀜에 새지 않게).
          navigatedInsideRef.current = k !== node.key;
          onNavigate(k);
        }}
        className="text-left wrap-anywhere text-primary hover:underline"
      >
        {nameOf(k)}
      </button>
    ) : (
      <span className="wrap-anywhere">{nameOf(k)}</span>
    );

  // 본문(헤더·속성·관계 목록) — 도킹 패널과 모바일 모달이 같은 내용을 쓴다(WD-372).
  // 모달에서는 제목이 Radix DialogTitle이어야 스크린리더가 대화상자 이름으로 읽으므로 제목 요소만 바꿔 끼운다.
  const renderBody = (Heading: typeof DialogTitle | 'h3') => (
    <div className="p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: palette.color(node.type) }} />
          <Heading className="text-sm font-semibold wrap-anywhere">{node.type}</Heading>
        </div>
        <Button
          ref={closeButtonRef}
          variant="ghost"
          size="icon-sm"
          onClick={handleClose}
          aria-label="닫기"
          aria-describedby={nameId}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      {/* (WD-1748) 그래프에 숨은 노드 — 이름보다 먼저 알려야 「캔버스에 왜 없지」를 바로 푼다. */}
      {hiddenReason && (
        <InlineBanner
          variant="info"
          icon={<EyeOff />}
          title="그래프에 숨겨진 노드"
          className="mb-3"
          data-testid="node-hidden-notice"
        >
          {/* 공백 없는 긴 검색어가 패널을 가로로 넘치게 하지 않도록 임의 위치에서 줄바꿈한다.
              까닭은 검색어를 칠 때마다 바뀌므로 배너(polite)의 낭독에서 뺀다 — 한 글자마다 되풀이해 읽지 않게.
              대신 버튼의 설명으로 이어, 버튼에 오면 읽힌다. */}
          <div id={hiddenReasonId} aria-live="off" className="text-xs wrap-anywhere text-muted-foreground">{hiddenReason}</div>
          <Button variant="outline" size="sm" className="mt-2" onClick={showInGraph} aria-describedby={hiddenReasonId}>
            그래프에서 보기
          </Button>
        </InlineBanner>
      )}
      {/* (WD-1724) 공백 없는 긴 값이 패널을 가로로 넘치게 하지 않도록, 긴 값을 담는 요소에만 임의 위치 줄바꿈을 준다(말줄임 없이 전체 표시). */}
      <div id={nameId} className="mb-2 text-sm wrap-anywhere">
        {node.name}
      </div>
      {/* (WD-1668) 같은 key 로 합쳐진 다른 표기 — 하나 이상일 때만 이름 바로 아래에 보인다. */}
      {node.aliases && node.aliases.length > 0 && (
        <div className="mb-2 text-xs wrap-anywhere text-muted-foreground">다른 표기 {node.aliases.join(', ')}</div>
      )}
      <div className="mb-3 break-all text-xs text-muted-foreground">{node.key}</div>
      {/* 출처: 표 투영 노드는 데이터셋, 문서 노드는 청크 수(WD-382). 두 경로로 모두 적재된 노드는 둘 다 보인다. */}
      {sourceDatasetIds.length > 0 && <DatasetProvenance datasetIds={sourceDatasetIds} />}
      {(sourceDatasetIds.length === 0 || node.sourceChunkCount > 0) && (
        <div className="mb-3 text-xs text-muted-foreground">출처 청크 {node.sourceChunkCount}개</div>
      )}
      {/* schemaVersion이 없는 노드(스탬프 도입 이전 레거시 적재)는 아무것도 표시하지 않는다 —
          "값 없음"을 0이나 구버전으로 오인하지 않기 위함. */}
      {node.schemaVersion != null && (
        <div
          className={
            currentSchemaVersion != null && node.schemaVersion < currentSchemaVersion
              ? 'mb-3 text-xs text-destructive'
              : 'mb-3 text-xs text-muted-foreground'
          }
          data-testid="node-schema-version"
        >
          적재 시점 스키마 v{node.schemaVersion}
          {currentSchemaVersion != null && node.schemaVersion < currentSchemaVersion && '(구버전)'}
        </div>
      )}
      {/* 노드에 적재된 속성(예: 피해액) — 예전엔 상세 어디에도 없었다(WD-382) */}
      {propertyEntries.length > 0 && (
        <>
          <div className="mb-1 text-xs font-medium uppercase text-muted-foreground">속성</div>
          <dl className="mb-3 grid grid-cols-[fit-content(50%)_1fr] gap-x-3 gap-y-1 text-xs" data-testid="node-properties">
            {propertyEntries.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="wrap-anywhere text-muted-foreground">{k}</dt>
                <dd className="break-all">{formatPropertyValue(v)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <div className="mb-1 text-xs font-medium uppercase text-muted-foreground">관계</div>
      {/* (WD-1745) key 에 노드를 넣어, 노드가 바뀌면 같은 자리의 버튼을 다른 대상에 재사용하지 않고 새로 만든다. */}
      <ul key={node.key} className="space-y-1 text-xs">
        {/* (WD-1724) 긴 상대 이름은 라벨을 누르지 않고 다음 줄로 내려간다(flex-wrap). 라벨은 행 전체 폭을 넘을 때만 줄바꿈한다. */}
        {outgoing.map((e, i) => (
          <li key={`o${i}`} className="flex flex-wrap items-center gap-x-1">
            <span className="wrap-anywhere text-muted-foreground">→ {e.type} →</span> {target(e.objectKey)}
          </li>
        ))}
        {incoming.map((e, i) => (
          <li key={`i${i}`} className="flex flex-wrap items-center gap-x-1">
            <span className="wrap-anywhere text-muted-foreground">← {e.type} ←</span> {target(e.subjectKey)}
          </li>
        ))}
        {outgoing.length + incoming.length === 0 && <li className="text-muted-foreground">관계 없음</li>}
      </ul>
    </div>
  );

  // (WD-372) 좁은 화면: 화면 폭에 맞춘 모달로 띄운다. Radix Dialog가 바깥 탭·Esc 닫기와 포커스 가두기를
  // 처리하고, 포털로 렌더되므로 그래프 캔버스는 폭을 빼앗기지 않는다. 리사이즈 핸들은 의미가 없어 두지 않는다.
  if (!docked) {
    return (
      <Dialog open onOpenChange={(open) => !open && handleClose()}>
        <DialogContent
          id={id}
          ref={dialogRef}
          // (WD-1749) 모달이 연 자리를 못 잡았거나(캔버스로 엶·「닫기」에 초점을 둔 채 좁힘) 그 자리가 사라졌으면 도킹 패널과 같은 자리로 되돌린다.
          restoreFocusRef={restoreTargetRef}
          onCloseAutoFocus={handleModalCloseAutoFocus}
          showCloseButton={false}
          className="max-h-[85dvh] gap-0 overflow-y-auto p-0"
          data-testid="node-detail-drawer"
        >
          {/* 시각적 설명은 본문이 대신하므로 보조기기용 설명만 둔다(Radix aria-describedby 경고 방지). */}
          <DialogDescription className="sr-only">선택한 노드의 속성과 인접 관계</DialogDescription>
          {renderBody(DialogTitle)}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <aside
      id={id}
      ref={asideRef}
      // (WD-1732) 관계 버튼으로 옮길 때 초점을 받는 자리 — 탭 순서에는 넣지 않는다.
      // 초점이 오면 스크린리더가 어느 노드인지 읽도록 이름을 붙인다.
      tabIndex={-1}
      aria-label={`${node.name} 상세`}
      // (WD-1763) 도킹은 캔버스 280px 을 남기는 폭까지만, 캔버스 영역 폭 600px 미만이면 영역 아래의 시트(높이는 OntologyPage 의 --kg-sheet-height)가 된다.
      // 같은 aside 를 CSS 로만 옮기므로 폭이 기준을 넘나들어도 열림·초점이 유지된다. 시트 폭의 `!` 는 인라인 width 를 이긴다.
      className={cn(
        'relative shrink-0 overflow-y-auto border-l bg-background',
        '@max-[600px]/kg-canvas:absolute @max-[600px]/kg-canvas:inset-x-0 @max-[600px]/kg-canvas:bottom-0 @max-[600px]/kg-canvas:z-10',
        '@max-[600px]/kg-canvas:h-(--kg-sheet-height) @max-[600px]/kg-canvas:w-full!',
        '@max-[600px]/kg-canvas:border-l-0 @max-[600px]/kg-canvas:border-t',
        FOCUS_RING_INSET,
      )}
      style={{ width: shownWidth }}
      data-testid="node-detail-drawer"
    >
      {/* 좌측 리사이즈 핸들 — 마우스 드래그 + 키보드(←/→/Home/End) 양쪽 지원(#332).
          폭 1px이라 기본 포커스 링이 보이지 않으므로 ring을 안쪽으로 명시한다. */}
      <div
        ref={handleRef}
        className="absolute bottom-0 left-0 top-0 z-10 w-1 cursor-col-resize hover:bg-primary/20 active:bg-primary/30 focus-visible:bg-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary @max-[600px]/kg-canvas:hidden"
        onMouseDown={startDrag}
        onKeyDown={onHandleKeyDown}
        onBlur={keepFocusFromHiddenHandle}
        tabIndex={0}
        role="separator"
        aria-orientation="vertical"
        aria-label="인스펙터 폭 조절"
        aria-valuenow={shownWidth}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={dockMax}
        data-testid="node-detail-resize-handle"
      />
      {renderBody('h3')}
    </aside>
  );
}
