import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';

import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  Download,
  Eye,
  LayoutDashboard,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  RefreshCw,
  Share2,
  X,
} from 'lucide-react';
import { type Ref, type RefObject, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { LayoutItem, ResponsiveLayouts } from 'react-grid-layout';
import { ResponsiveGridLayout, useContainerWidth } from 'react-grid-layout';
import { useNavigate,useParams } from 'react-router-dom';
import { toast } from 'sonner';

import { DashboardWidgetCard } from '../../components/analytics/DashboardWidgetCard';
import { widgetDisplayTitle } from '../../components/analytics/widget-title';
import { EditConflictDialog } from '../../components/EditConflictDialog';
import { DetailPageTitle } from '../../components/PageTitleSync';
import { PendingButton } from '../../components/PendingButton';
import { ResourceEntryFailure } from '../../components/ResourceEntryFailure';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../components/ui/alert-dialog';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { LoadMoreOfflineNotice } from '../../components/ui/load-more-failure';
import { Skeleton } from '../../components/ui/skeleton';
import { DelayedStatus, SearchNoResult } from '../../components/ui/table-empty';
import {
  CHART_LIST_KEY,
  DASHBOARD_LIST_KEY,
  dashboardDetailKey,
  dashboardDetailQueryOptions,
  useAddWidget,
  useChartsInfinite,
  useDashboard,
  useDashboardExportAllowed,
  useRemoveWidget,
  useUpdateWidget,
} from '../../hooks/queries/useAnalytics';
import { useInvalidateListsOnEntryNotFound } from '../../hooks/queries/useInvalidateListsOnEntryNotFound';
import { useRefetchErrorToast } from '../../hooks/queries/useRefetchErrorToast';
import { useConflictReload } from '../../hooks/useConflictReload';
import { useEditModeFocus } from '../../hooks/useEditModeFocus';
import { useIsOwner } from '../../hooks/useIsOwner';
import { offlineListMessage, useOfflinePaused } from '../../hooks/useOnlineStatus';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import {
  extractApiError,
  handleApiError,
  isConflictError,
  isEditConflict,
  isNotFoundError,
  isRetryableLoadError,
  listLoadErrorProps,
} from '../../lib/api-error';
import {
  classifyLayoutEcho,
  DASHBOARD_GRID_COLS,
  describeLayoutItem,
  drainKeyboardQueue,
  type KeyboardLayoutAction,
  sameLayoutGeometry,
} from '../../lib/dashboard-layout-keyboard';
import {
  bottomOf,
  changedItems,
  mergeServerLayout,
  touchedIds,
  widgetsToLayoutItems,
  withGeometry,
} from '../../lib/dashboard-layout-merge';
import { isFocusDropped, returnFocusWhenLost } from '../../lib/focus-lost';
import { formatDateTimeMinute } from '../../lib/formatters';
import { ignoreEnterRepeat } from '../../lib/ignoreEnterRepeat';
import { parseRouteId } from '../../lib/route-id';
import type { ChartListItem, DashboardWidget } from '../../types/analytics';

/** 격자 한 행의 높이(px)와 위젯 간격(px) — 쌓기 보기도 같은 값으로 높이를 맞춘다. */
const ROW_HEIGHT = 80;
const GRID_GAP = 8;
/** 이 폭(px)보다 좁으면 보기 모드에서 위젯을 한 줄에 하나씩 쌓는다(WD-321, Tailwind sm 경계). */
const STACK_BELOW_WIDTH = 640;
// 「완료」 저장 중·저장 실패 때 키보드 배치 안내 영역에 넣는 문구(WD-823) — 저장 중에는 배치 입력을 받지 않는다
const SAVING_ANNOUNCEMENT = '배치를 저장하는 중입니다. 저장이 끝날 때까지 위젯을 옮길 수 없습니다.';
const SAVE_FAILED_ANNOUNCEMENT = '저장에 실패해 편집을 이어 갑니다. 위젯을 계속 옮기거나 다시 「완료」를 누를 수 있습니다.';

// Sub-component that owns width measurement for ResponsiveGridLayout
interface GridAreaProps {
  widgets: DashboardWidget[];
  isEditing: boolean;
  layouts: ResponsiveLayouts;
  onLayoutChange: (layout: readonly LayoutItem[], allLayouts: ResponsiveLayouts) => void;
  onRemove: (widgetId: number) => void;
  onKeyboardLayout: (widgetId: number, action: KeyboardLayoutAction) => void;
  /** 마우스 끌기·크기 조절이 시작될 때 — 키보드 배치 대기열을 비우게 한다(WD-823) */
  onInteractionStart: () => void;
  /** 끌기·크기 조절이 끝날 때 — 그 사이에는 서버와 맞춰도 자리를 바꾸지 않는다(WD-2001) */
  onInteractionEnd: () => void;
  /** 「완료」 저장 중 — 끌기·크기 조절을 잠근다(키·삭제는 페이지가 ref 로 막는다, WD-823) */
  locked?: boolean;
  autoRefreshSeconds?: number | null;
}

function GridArea({
  widgets,
  isEditing,
  layouts,
  onLayoutChange,
  onRemove,
  onKeyboardLayout,
  onInteractionStart,
  onInteractionEnd,
  locked = false,
  autoRefreshSeconds,
}: GridAreaProps) {
  // measureBeforeMount: mounted 를 false 로 시작해 실제 폭을 처음 잰 때 true 로 바꾼다 — 주지 않으면 첫 렌더부터 true 라
  // data-grid-measured 가 측정 전에도 붙는다(WD-1396 리뷰). 격자 그리기는 mounted 를 보지 않아 그대로다.
  const { width: measuredWidth, mounted: gridMeasured, containerRef: gridRef } = useContainerWidth({
    initialWidth: 1280,
    measureBeforeMount: true,
  });
  // 본문이 숨으면(AI 전체 화면) 폭이 0 으로 온다 — 그대로 쓰면 쌓기로 바뀌며 위젯이 모두 다시 만들어져 지도 위치·표 스크롤을 잃는다.
  // 한 번 잰 뒤의 0 은 버리고 마지막으로 보인 폭을 둔다(WD-1786).
  const [shownWidth, setShownWidth] = useState(0);
  if (gridMeasured && measuredWidth > 0 && measuredWidth !== shownWidth) setShownWidth(measuredWidth);
  const width = measuredWidth || shownWidth;
  // 마우스 끌기·크기 조절을 받을지 — 편집 중이고 저장 중이 아닐 때만(WD-823)
  const pointerLayoutEnabled = isEditing && !locked;

  // 터치가 끊기면(전화·알림 등) 끌던 자리에서 놓은 것으로 끝낸다(WD-2001 리뷰 후속). react-draggable 은 touchcancel 을 듣지 않아 끌기가 격자 안에
  // 남고, 다음 터치가 그 끌기를 끝내며 옛 배치를 알려 그사이 맞춘 다른 위젯의 자리를 되돌린다. 끝은 document 의 touchend 로 듣는다.
  // 손가락·펜의 pointercancel 은 touchcancel 과 함께 오고 마우스에는 오지 않아 따로 듣지 않는다.
  useEffect(() => {
    const grid = gridRef.current;
    if (!isEditing || !grid) return;
    const finishCanceledTouch = (event: TouchEvent) => {
      document.dispatchEvent(new TouchEvent('touchend', { changedTouches: Array.from(event.changedTouches) }));
    };
    grid.addEventListener('touchcancel', finishCanceledTouch);
    return () => grid.removeEventListener('touchcancel', finishCanceledTouch);
  }, [isEditing, gridRef]);

  // 좁은 화면(모바일)의 보기 모드는 12칸 좌표를 비례 축소하지 않고 위젯을 한 줄에 하나씩 쌓는다(WD-321).
  // 4칸 위젯이 95px 로 찌그러져 읽을 수 없었기 때문이다. 순서는 데스크톱 배치의 위→아래, 왼→오른쪽이고,
  // 높이는 저장된 행 수를 그대로 쓴다. 편집 모드는 저장 좌표를 직접 다루므로 12칸 격자를 유지한다(#529 — lg 고정).
  // 폭 측정 ref 는 늘 같은 바깥 요소에 둔다 — 쌓기·격자를 오갈 때 측정 대상이 바뀌면 폭이 옛 값에 멈춘다.
  const stacked = !isEditing && width < STACK_BELOW_WIDTH;
  const ordered = stacked
    ? [...widgets].sort((a, b) => a.positionY - b.positionY || a.positionX - b.positionX)
    : widgets;

  // 인쇄(WD-424): 편집 중 react-grid-layout 이 붙이는 모서리 크기 조절 손잡이는 종이에 의미가 없으므로 숨긴다
  return (
    // data-grid-measured: 실제 폭을 한 번이라도 잰 뒤에만 붙는다 — 처음 1280 배치 뒤 측정 폭으로 다시 배치하므로, 자리를 읽는 쪽(E2E
    // waitForGridSettled)이 측정 전의 임시 배치를 「멈춘 자리」로 오인하지 않게 하는 표시다(WD-1396 리뷰 후속).
    <div
      ref={gridRef}
      className="print:[&_.react-resizable-handle]:hidden"
      data-grid-measured={gridMeasured ? '' : undefined}
    >
      {stacked ? (
        <div className="flex flex-col gap-2" data-testid="dashboard-stacked">
          {ordered.map((widget) => (
            <div
              key={String(widget.id)}
              style={{ height: widget.height * ROW_HEIGHT + (widget.height - 1) * GRID_GAP }}
            >
              <DashboardWidgetCard
                widget={widget}
                isEditing={false}
                onRemove={onRemove}
                autoRefreshSeconds={autoRefreshSeconds}
              />
            </div>
          ))}
        </div>
      ) : (
        <ResponsiveGridLayout
          width={width}
          // 대시보드 레이아웃은 항상 "lg" 브레이크포인트(12컬럼) 기준으로만 저장/복원한다
          // (handleSaveEdit이 localLayouts.lg만 서버에 반영).
          // 과거에는 md/sm 브레이크포인트도 함께 선언했는데, 편집 영역의 실제 컨테이너 폭이
          // sidebar/padding 때문에 lg 임계값(1200px)보다 좁은 경우가 흔해 react-grid-layout이
          // 내부적으로 "md" 브레이크포인트를 활성화했다. 이 상태에서 위젯을 리사이즈하면
          // onLayoutChange가 allLayouts.md만 갱신하고 allLayouts.lg는 기존 값 그대로 남아,
          // "완료" 클릭 시 리사이즈 이전 값이 그대로 저장되는 버그가 있었다(#529).
          // 임계값을 0으로 두어 컨테이너 폭과 무관하게 항상 "lg"만 활성화되도록 고정한다.
          breakpoints={{ lg: 0 }}
          cols={{ lg: DASHBOARD_GRID_COLS }}
          rowHeight={ROW_HEIGHT}
          // 저장 중(locked)에는 마우스 배치도 잠근다 — 키보드 손잡이는 포커스를 잃지 않게 그대로 두고 handleKeyboardLayout 이 막는다
          dragConfig={{ enabled: pointerLayoutEnabled, bounded: false, handle: '.drag-handle' }}
          // WD-1222: 핸들이 무슨 동작인지 마우스를 올리면 알 수 있게 title 을 준다(기본 핸들은 title 이 없다) — 모양·클래스는 라이브러리 기본과 같다
          resizeConfig={{
            enabled: pointerLayoutEnabled,
            handles: ['se'],
            handleComponent: (axis, ref) => (
              <span
                ref={ref as Ref<HTMLSpanElement>}
                className={`react-resizable-handle react-resizable-handle-${axis}`}
                title="드래그: 크기 조절"
              />
            ),
          }}
          layouts={layouts}
          onLayoutChange={onLayoutChange}
          // WD-823: 끌기·크기 조절이 시작되면 그 결과가 배치를 정하므로 아직 처리 안 된 키보드 배치를 버린다
          onDragStart={onInteractionStart}
          onResizeStart={onInteractionStart}
          onDragStop={onInteractionEnd}
          onResizeStop={onInteractionEnd}
          margin={[GRID_GAP, GRID_GAP]}
        >
          {widgets.map((widget) => (
            <div key={String(widget.id)}>
              <DashboardWidgetCard
                widget={widget}
                isEditing={isEditing}
                onRemove={onRemove}
                onKeyboardLayout={onKeyboardLayout}
                autoRefreshSeconds={autoRefreshSeconds}
              />
            </div>
          ))}
        </ResponsiveGridLayout>
      )}
    </div>
  );
}

/** 지금 시각을 「YYYY-MM-DD HH:mm」로 — 인쇄 시각 표시용(WD-424) */
function nowMinute(): string {
  return formatDateTimeMinute(new Date().toISOString());
}

/**
 * 인쇄 시각 줄(WD-424) — 화면에서는 숨고 인쇄(PDF 내보내기)에서만 대시보드 이름 아래에 보인다.
 * 종이로 옮긴 위젯은 신선도 바(「N분 전」)가 없으므로 언제 기준의 숫자인지 이 줄로 알린다.
 * 화면을 열어 둔 채 나중에 인쇄해도 실제 인쇄 시각이 찍히도록 beforeprint 에서 다시 잰다.
 * flushSync — 인쇄 미리보기 배치 전에 새 시각이 DOM 에 반영되게 이벤트 안에서 바로 그린다.
 */
function PrintTimestamp() {
  const [printedAt, setPrintedAt] = useState(nowMinute);

  useEffect(() => {
    const handleBeforePrint = () => flushSync(() => setPrintedAt(nowMinute()));
    window.addEventListener('beforeprint', handleBeforePrint);
    return () => window.removeEventListener('beforeprint', handleBeforePrint);
  }, []);

  return (
    <p className="hidden print:block text-xs text-muted-foreground" data-testid="dashboard-print-time">
      인쇄 시각: {printedAt}
    </p>
  );
}

/** 「완료」가 보낼 배치 항목 — 기준과 다르고 서버에 남아 있는 위젯만. 저장과 이탈 확인이 같은 규칙을 쓰도록 한곳에 둔다(WD-1956·WD-2001). */
function itemsToSave(base: DashboardWidget[], local: readonly LayoutItem[], server: DashboardWidget[]): LayoutItem[] {
  const serverIds = new Set(server.map((w) => String(w.id)));
  return changedItems(base, local).filter((item) => serverIds.has(item.i));
}

/**
 * 위젯을 지운 뒤 초점이 갈 후보의 순서(WD-1978) — 다음 위젯들, 이어 앞 위젯들(가까운 것부터).
 * 지우기 전에 불러야 한다(지운 뒤에는 순번을 알 수 없다). 요소가 아니라 id 를 돌려주는 까닭: 응답을 기다리는 사이 옆 위젯도 지워질 수 있다.
 */
function widgetRemoveFocusCandidates(widgetId: number): string[] {
  const ids = Array.from(document.querySelectorAll<HTMLElement>('[data-widget-remove]'), (b) => b.dataset.widgetRemove ?? '');
  const index = ids.indexOf(String(widgetId));
  return index < 0 ? ids : [...ids.slice(index + 1), ...ids.slice(0, index).reverse()];
}

/**
 * 지운 카드의 삭제 버튼과 함께 초점이 body 로 빠지지 않게(WD-1978), 화면에 남은 첫 후보의 삭제 버튼으로,
 * 없으면 편집 영역의 첫 버튼(「차트 추가」)으로 옮긴다. 삭제가 화면에 반영된 다음 프레임에 고른다.
 */
function focusAfterWidgetRemoved(candidates: string[], editRegion: RefObject<HTMLElement | null>): void {
  requestAnimationFrame(() => {
    const target =
      candidates.map((id) => document.querySelector<HTMLElement>(`[data-widget-remove="${id}"]`)).find(Boolean) ??
      editRegion.current?.querySelector<HTMLElement>('button');
    if (!target) return;
    // returnFocusWhenLost 는 스크롤을 옮기지 않는다 — 화면 밖 위젯이면 초점 링이 안 보이므로 먼저 끌어온다
    target.scrollIntoView({ block: 'nearest' });
    returnFocusWhenLost(target);
  });
}

interface AddWidgetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (chartId: number, chartType?: string) => void;
  isPending: boolean;
  /** 이미 대시보드에 위젯으로 있는 차트 id 집합 — 목록에서 「추가됨」으로 보이고 선택할 수 없다(WD-1220). */
  addedChartIds: ReadonlySet<number>;
}

/**
 * 「차트 추가」 목록 첫 조회 실패 안내 (WD-1267).
 * 서버 사유(없으면 기본 문구)를 alert 로 알리고, 다시 하면 나아질 수 있는 실패(5xx·네트워크)에만 「다시 시도」를 둔다.
 * 재시도 중에는 react-query v5 가 데이터 없는 쿼리를 pending 으로 되돌려 isLoading 이 켜지지만, 호출부가 마지막 실패(lastFailure)를 기억해
 * 이 블록을 유지하고 버튼만 진행 중(aria-disabled)으로 두어 초점을 지킨다. 오프라인으로 멈춘(paused) 재시도도 같다.
 * announceKey(실패 시각)가 바뀌면 같은 사유로 다시 실패해도 새 노드로 갈아 끼워 다시 낭독한다.
 * 버튼은 DelayedStatus 밖 형제로 둔다 — 안에 넣으면 지연 뒤 노드 교체로 버튼이 다시 만들어져 초점이 끊긴다.
 * 「더 보기」(다음 페이지) 실패(WD-1277)에도 같은 블록을 쓴다 — 목록 아래라 간격을 좁히도록 className 으로 바깥 div 클래스를 바꿀 수 있다.
 * 단 이 경우는 받아 둔 페이지가 있어 재시도 중에도 쿼리가 error 로 남으므로 lastFailure 없이 error·errorUpdatedAt 을 그대로 넘긴다.
 */
function ChartListLoadFailure({
  error,
  announceKey,
  retrying,
  onRetry,
  className = 'flex flex-col items-center gap-3 py-8 text-center',
}: {
  error: unknown;
  announceKey: string;
  retrying: boolean;
  onRetry: () => void;
  className?: string;
}) {
  const { tone, message } = listLoadErrorProps(error, '차트');
  const muted = tone === 'muted';
  return (
    <div className={className}>
      {/* 403 같은 흐린 안내는 장애가 아니라 정보라 status, 오류만 alert (TableErrorRow 와 같은 규칙) */}
      <DelayedStatus
        key={tone}
        announceKey={announceKey}
        role={muted ? 'status' : 'alert'}
        className={muted ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}
      >
        {message}
      </DelayedStatus>
      {isRetryableLoadError(error) && (
        <PendingButton pending={retrying} variant="outline" size="sm" onClick={onRetry}>
          다시 시도
        </PendingButton>
      )}
    </div>
  );
}

function AddWidgetDialog({ open, onOpenChange, onAdd, isPending, addedChartIds }: AddWidgetDialogProps) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  // WD-1521: 검색어가 걸려 0건이 된 것과 차트가 아예 없는 것을 가른다 — 검색 0건은 공용 SearchNoResult 로 안내하고
  // 「차트가 없습니다.」 는 검색어가 없을 때만 쓴다(대시보드 목록·차트 목록과 같은 규칙).
  // WD-1529: 쿼리에 보내는 값도 같은 판정을 쓴다(아래 useChartsInfinite) — 공백만 입력한 값은 검색어 없음이다.
  const hasSearch = search.trim() !== '';
  const [selected, setSelected] = useState<number | null>(null);
  // 대화상자 안에서 시작한 다음 페이지 요청 상태는 검색어별로 기억한다. 배경 재조회가 먼저 진행 중이면
  // 그 재조회 promise 를 받는 대신 요청을 큐에 두고, 재조회가 끝난 뒤 다음 페이지를 이어서 부른다.
  const [pendingNextPageSearches, setPendingNextPageSearches] = useState<Set<string>>(() => new Set());
  const queuedNextPageSearches = useRef(new Set<string>());
  // 첫 조회가 실패한 검색어와 그 사유 — react-query v5 는 데이터 없는 오류 쿼리를 다시 부르면 status 를 pending 으로 되돌려
  // isError 가 꺼지고 isLoading 이 켜진다. 그 사이 실패 블록이 스피너로 바뀌면 누른 「다시 시도」 가 사라져 초점이 body 로 떨어지므로 기억해 둔다.
  const [lastFailure, setLastFailure] = useState<{ search: string; error: unknown; at: number } | null>(null);
  // WD-1227: 다이얼로그를 다시 열 때 앞 회차의 검색어·선택을 비운다. 이 컴포넌트는 닫혀도 언마운트되지 않아 상태가 남고,
  // 부모가 추가 성공 후 setAddWidgetOpen(false) 로 직접 닫는 경로도 있어 onOpenChange 래핑만으로는 모자라다.
  // 열릴 때 비우는 까닭: 닫힐 때 비우면 닫힘 애니메이션 동안 검색창·강조가 비고 전체 목록으로 바뀌며 깜빡인다.
  // effect 대신 렌더 중 prop 변화를 감지해 맞춘다(React 「prop 이 바뀔 때 상태 맞추기」) — 열린 첫 화면부터 빈 값이다.
  const [prevOpen, setPrevOpen] = useState(open);
  // WD-1267: 다시 열 때 받은 목록 없이 실패해 있는 쿼리는 새로 부른다 — 이 컴포넌트는 닫혀도 남아 쿼리 관찰이 이어지므로
  // react-query 가 스스로 다시 부르지 않아 옛 실패가 그대로 뜬다. 열린 뒤 그 재조회가 시작될 때까지는 옛 실패 대신 스피너를 보인다.
  const [refetchOnOpen, setRefetchOnOpen] = useState(false);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setSearch('');
      setSelected(null);
      // WD-1267: 앞 회차의 실패 기억도 비운다 — 다시 열어 새로 부르는 조회가 누르지 않은 「재시도 중」 블록으로 보이지 않게
      setLastFailure(null);
      setRefetchOnOpen(true);
    } else {
      // 닫힌 대화상자의 일시정지 요청이 같은 검색어로 다시 열었을 때 버튼을 잠그지 않게 한다.
      setPendingNextPageSearches(new Set());
    }
  }
  // #537: 단일 페이지(useCharts) 대신 무한스크롤 훅을 사용해 20건 초과 차트도
  // 검색 없이 "더 보기"로 접근 가능하게 한다.
  const {
    data: chartsData,
    isLoading,
    isError,
    error,
    errorUpdatedAt,
    isPaused,
    refetch,
    isFetching,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
  } = useChartsInfinite({
    // WD-1529: 공백만 입력한 값은 검색어 없음으로 보낸다(hasSearch 와 같은 기준) — 서버는 공백 검색을 필터 없음으로 보는데
    // 원본을 보내면 쿼리 키만 갈려 불필요한 재조회가 생겼다. 실제 검색어는 앞뒤 공백까지 그대로 보낸다.
    search: hasSearch ? search : undefined,
    size: 20,
  });
  // paused 상태나 배경 재조회 중 큐에 넣은 요청은 isFetchingNextPage에서 빠지므로,
  // 이 버튼에서 시작한 요청만 검색어별로 기억해 로딩 표시와 중복 입력을 막는다.
  const nextPagePending = isFetchingNextPage || pendingNextPageSearches.has(search);
  const charts = useMemo(
    () => chartsData?.pages.flatMap((p) => p.content) ?? [],
    [chartsData],
  );
  const totalElements = chartsData?.pages[0]?.totalElements ?? 0;

  // WD-1277: 「더 보기」(다음 페이지) 실패 표시. 다시 열 때 앞 회차의 실패 alert 가 되살아나 낭독되지 않도록(쿼리는 error 로 남는다)
  // 열리는 순간의 실패 시각을 기억해 그 실패는 표시하지 않는다 — 렌더 중 prop 변화 감지(위 prevOpen 과 같은 패턴). 새 실패는 시각이 달라 다시 보인다.
  // 열린 렌더의 쿼리는 아직 앞 회차 검색어의 것이다(위 prevOpen 블록의 setSearch('') 는 다음 렌더에 반영) — 그 렌더에서 판정하면
  // 다른 쿼리의 실패를 숨긴다. 그래서 열릴 때는 판정할 차례만 세워 두고(armDismiss), 검색어가 비워진 다음 렌더의 쿼리로 숨길 실패를 정한다.
  // 숨길 실패는 {검색어, 실패 시각} 으로 기억해 같은 검색어의 그 실패만 가린다.
  const [armDismiss, setArmDismiss] = useState(false);
  const [dismissedFailure, setDismissedFailure] = useState<{ search: string; at: number } | null>(null);
  const [prevOpenForNext, setPrevOpenForNext] = useState(open);
  // 받아 둔 목록이 있는 채 조회가 실패한 것(「더 보기」 실패, 그 뒤 재연결·무효화 재조회의 실패 포함)과 그것을 숨길지
  const dataFailed = isError && !!chartsData;
  const dismissed = dismissedFailure?.search === search && dismissedFailure.at === errorUpdatedAt;
  // 실패 표시는 첫 조회의 lastFailure 처럼 컴포넌트 상태로 기억한다 — 쿼리의 error 에만 기대면 실패 뒤 전체 재조회(재연결·무효화)가 시작될 때
  // 실패 블록이 사라지며 누른 「다시 시도」와 함께 초점이 body 로 떨어지고, 그 재조회가 또 실패해도 알릴 곳이 없다.
  // 조회가 끝나 더는 실패가 아니면 비운다(멈춘 paused 재시도는 끝난 것이 아니다). 한 번의 렌더에는 아래 갈래 하나만 탄다.
  const [nextFailure, setNextFailure] = useState<{ search: string; error: unknown; at: number } | null>(null);
  if (open !== prevOpenForNext) {
    setPrevOpenForNext(open);
    setArmDismiss(open);
  } else if (armDismiss) {
    setArmDismiss(false);
    if (isFetchNextPageError) setDismissedFailure({ search, at: errorUpdatedAt });
    setNextFailure(null);
  } else if (dataFailed && !dismissed) {
    if (nextFailure?.search !== search || nextFailure.at !== errorUpdatedAt) {
      setNextFailure({ search, error, at: errorUpdatedAt });
    }
  } else if (!dataFailed && !isFetching && !isPaused && nextFailure !== null) {
    setNextFailure(null);
  }
  // 보일 실패 — 같은 검색어의 기억한 실패를, 지금 실패했거나 다시 조회하는 중(재시도·재조회, 오프라인 대기 포함)일 때 보인다
  const shownNextFailure =
    nextFailure !== null && nextFailure.search === search && (dataFailed || isFetching || isPaused) ? nextFailure : null;

  // WD-1277: 「더 보기」·「다시 시도」를 누른 뒤 그 버튼이 사라져도(실패 블록이 나타나며 「더 보기」가 빠지거나, 재시도가 성공해 실패 블록이 빠지거나,
  // 마지막 페이지라 「더 보기」가 빠지거나, 재조회가 끝나 실패 블록이 빠짐) 키보드 초점이 body 로 떨어지지 않게 한다(WCAG 2.4.3).
  // 누른 시점의 차트 수(loadMoreFromRef)나 초점이 이 영역에 있었다는 기억(focusInMoreRef)이 있으면, 조회가 끝난 뒤 초점이 실제로 떨어졌을 때만
  // (body 또는 대화상자 틀 — 사용자가 검색 입력·취소 등으로 옮겨 둔 초점은 건드리지 않는다) 옮긴다.
  // 순서: 새로 붙은 첫 활성 차트(「추가됨」 비활성은 건너뜀) → 남은 버튼(다시 시도·더 보기) → 마지막 활성 차트 → 검색 입력.
  const listRef = useRef<HTMLDivElement>(null);
  const moreAreaRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const loadMoreFromRef = useRef<number | null>(null);
  const focusInMoreRef = useRef(false);
  const clearPendingNextPage = useCallback((searchToClear: string) => {
    setPendingNextPageSearches((pending) => {
      const next = new Set(pending);
      next.delete(searchToClear);
      return next;
    });
  }, []);
  const fetchNextPageForSearch = useCallback((searchToClear: string) => {
    void fetchNextPage({ cancelRefetch: false }).then(
      () => clearPendingNextPage(searchToClear),
      () => clearPendingNextPage(searchToClear),
    );
  }, [clearPendingNextPage, fetchNextPage]);
  useEffect(() => {
    if (!open) queuedNextPageSearches.current.clear();
  }, [open]);
  useEffect(() => {
    if (!open || isFetching || isPaused || !queuedNextPageSearches.current.has(search)) return;
    queuedNextPageSearches.current.delete(search);
    fetchNextPageForSearch(search);
  }, [fetchNextPageForSearch, isFetching, isPaused, open, search]);
  const loadMore = () => {
    loadMoreFromRef.current = charts.length;
    setPendingNextPageSearches((pending) => new Set(pending).add(search));
    if (isFetching && !isFetchingNextPage) {
      queuedNextPageSearches.current.add(search);
      return;
    }
    if (isPaused) {
      queuedNextPageSearches.current.add(search);
      return;
    }
    fetchNextPageForSearch(search);
  };
  useLayoutEffect(() => {
    // 조회 중·오프라인으로 멈춘 재시도 중엔 버튼이 그대로라 기다린다
    if (isFetching || isPaused) return;
    const before = loadMoreFromRef.current;
    if (before === null && !focusInMoreRef.current) return;
    loadMoreFromRef.current = null;
    const active = document.activeElement;
    const lost = !active || active === document.body || active.getAttribute('role') === 'dialog';
    if (!lost) return;
    focusInMoreRef.current = false;
    const chartButtons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>(':scope > button') ?? []);
    const target =
      chartButtons.slice(before ?? chartButtons.length).find((b) => !b.disabled) ??
      moreAreaRef.current?.querySelector<HTMLElement>('button:not(:disabled):not([aria-disabled="true"])') ??
      [...chartButtons].reverse().find((b) => !b.disabled) ??
      searchInputRef.current;
    target?.focus();
  });

  // 선택해 둔 차트가 그 사이 위젯으로 추가됐다면(다른 경로로 대시보드가 갱신된 경우) 선택으로 치지 않는다 —
  // 어차피 중복이라 막힐 요청이므로 「추가」 버튼을 꺼 오류 토스트가 뜨는 길을 없앤다.
  // WD-1227: 고른 차트는 지금 목록에서 찾는다 — 목록에 없는 차트(검색으로 가려짐·지워져 404 뒤 목록에서 빠짐)는 선택으로 치지 않아
  // 보이지 않는 차트를 추가하지 않고, 위젯 크기를 정하는 chartType 도 늘 보이는 그 차트의 것이다.
  const selectedChart =
    selected !== null && !addedChartIds.has(selected) ? (charts.find((c) => c.id === selected) ?? null) : null;

  // 낭독용 status 에 담을 문구 — 로딩이 끝난 뒤에만 건수 또는 0건을 말한다
  // WD-1267: 첫 조회(검색 포함) 실패를 빈 목록과 가른다 — 받아 둔 페이지가 있으면 목록을 유지한다(다음 페이지 실패는 범위 밖, 「더 보기」로 다시 누를 수 있다).
  // 실패 동안 건수·0건 status 는 말하지 않는다(실패 안내의 alert 가 알린다).
  // 다시 열어 새로 부를 옛 실패는 실패로 치지 않는다(아래 effect 가 다시 부른다). 재조회가 시작됐거나(오프라인 대기 포함) 실패가 아니면 표시를 푼다.
  const staleFailure = isError && !chartsData;
  if (refetchOnOpen && (isFetching || isPaused || !staleFailure)) setRefetchOnOpen(false);
  const loadFailed = staleFailure && !refetchOnOpen;
  const refetchStaleFailure = useEffectEvent(() => {
    // cancelRefetch:false — StrictMode 개발 모드의 effect 두 번 실행이 앞 요청을 취소하고 다시 보내지 않게
    if (staleFailure) void refetch({ cancelRefetch: false });
  });
  useEffect(() => {
    if (refetchOnOpen) refetchStaleFailure();
  }, [refetchOnOpen]);
  // WD-1532: 열릴 때마다 차트 목록을 새로 받는다 — 닫혀도 언마운트되지 않아 쿼리 관찰이 이어지는데 react-query 가 스스로 다시 부르지 않아,
  // 닫은 사이 다른 곳에서 만든 차트가 목록에 안 나왔다(WD-1267 은 받은 목록 없는 실패만 다룬다). invalidate 는 옛 목록을 유지한 채 바꿔 끼워
  // 깜빡임이 없고, cancelRefetch:false 로 진행·오프라인 대기 중인 「더 보기」를 취소하지 않는다.
  useEffect(() => {
    if (open) {
      void queryClient.invalidateQueries({ queryKey: [...CHART_LIST_KEY, 'infinite'] }, { cancelRefetch: false });
    }
  }, [open, queryClient]);
  // 렌더 중 상태 조정(React 권장 패턴) — 실패하면 기억하고, 조회가 끝나 더는 실패가 아니면 비운다.
  // 오프라인으로 멈춘(paused) 재시도는 isFetching 이 false 여도 아직 끝나지 않았으므로 비우지 않는다(버튼이 사라져 초점이 body 로 떨어지는 것을 막는다).
  if (loadFailed) {
    if (lastFailure?.search !== search || lastFailure.at !== errorUpdatedAt) {
      setLastFailure({ search, error, at: errorUpdatedAt });
    }
  } else if (!isFetching && !isPaused && lastFailure !== null) {
    setLastFailure(null);
  }
  // 받은 목록 없이 멈춘 조회 — 오프라인이면 연결 대기 안내, 온라인(탭 숨김)이면 곧 이어질 조회라 스피너 (공용 규칙)
  const { offline, waiting } = useOfflinePaused({ data: chartsData, isPaused });
  // 보일 실패 — 지금 실패했거나, 같은 검색어를 다시 부르는 중(재시도, 오프라인 대기 포함)이면 기억한 실패를 보인다.
  // 실패한 렌더에서는 위 상태 조정으로 커밋 전에 lastFailure 가 이미 채워지므로 한 곳(lastFailure)에서만 읽는다.
  // 검색어가 바뀐 새 조회는 해당하지 않아 스피너·연결 안내로 보인다.
  const shownFailure =
    lastFailure !== null && lastFailure.search === search && (loadFailed || isLoading || offline || waiting)
      ? lastFailure
      : null;
  // WD-1267(#1603 리뷰): 첫 조회 「다시 시도」가 성공하면 실패 블록과 함께 누른 버튼이 사라진다 — 초점이 body·대화상자 틀로 떨어졌으면
  // 첫 활성 차트(없으면 검색 입력)로 옮긴다. 재시도를 눌렀다는 기억은 실패 블록이 실제로 사라질 때까지 둔다(조회 시작 알림보다 먼저 온
  // 다른 렌더에서 지우면 성공 뒤 옮길 곳을 잃는다). 검색어를 바꿔 사라진 경우엔 초점이 입력에 있어 건드리지 않는다.
  const retryFocusRef = useRef(false);
  useLayoutEffect(() => {
    if (!retryFocusRef.current || shownFailure !== null) return;
    retryFocusRef.current = false;
    const active = document.activeElement;
    if (!isFocusDropped(active) && active?.getAttribute('role') !== 'dialog') return;
    (listRef.current?.querySelector<HTMLButtonElement>(':scope > button:not(:disabled)') ?? searchInputRef.current)?.focus();
  });
  // 실패·연결 대기 동안엔 건수도 0건도 말하지 않는다(WD-1267)
  const settled = !isLoading && !refetchOnOpen && !loadFailed && !offline && !waiting;
  const showCount = settled && totalElements > 0;
  const showNoResults = settled && charts.length === 0;
  // 검색어를 바꾸는 경로 하나 — 입력 onChange 와 「검색 초기화」 가 같은 결과를 낸다.
  const applySearch = (value: string) => {
    setSearch(value);
    // WD-1227: 검색어가 바뀌면 선택을 푼다 — 가려진 차트는 selectedChart 가 이미 선택으로 치지 않지만,
    // 검색을 지워 다시 보일 때 앞 선택이 말없이 되살아나 「추가」 가 켜지지 않게 한다(검색을 바꾸면 새로 고르는 것으로 본다).
    setSelected(null);
    // WD-1267: 검색어를 바꾸면 실패 기억을 비운다 — 바꿨다 되돌린 검색어의 새 조회가 「재시도 중」 블록이 아니라 스피너로 보이게
    setLastFailure(null);
  };

  const handleConfirm = () => {
    if (selectedChart !== null) {
      onAdd(selectedChart.id, selectedChart.chartType);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>차트 추가</DialogTitle>
          <DialogDescription className="sr-only">대시보드에 추가할 차트를 선택합니다.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <input
            ref={searchInputRef}
            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            placeholder="차트 검색..."
            value={search}
            onChange={(e) => applySearch(e.target.value)}
          />
          <div ref={listRef} className="max-h-72 overflow-y-auto space-y-1 border rounded-md p-1">
            {shownFailure ? (
              <ChartListLoadFailure
                error={shownFailure.error}
                announceKey={String(shownFailure.at)}
                retrying={isFetching || isPaused}
                onRetry={() => {
                  // 재시도가 성공하면 이 블록과 함께 누른 버튼이 사라진다 — 위 retryFocusRef effect 가 초점을 옮긴다
                  retryFocusRef.current = true;
                  void refetch();
                }}
              />
            ) : isLoading || waiting || refetchOnOpen ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : offline ? (
              // 실패가 아닌 중립 대기 상태라 status 로 알린다. 연결되면 자동 재조회한다(WD-1267, 다른 목록과 같은 규칙).
              <div className="py-8 text-center">
                <DelayedStatus className="text-sm text-muted-foreground">{offlineListMessage('차트')}</DelayedStatus>
              </div>
            ) : charts.length === 0 ? (
              // WD-1521: 검색어가 걸린 0건은 공용 SearchNoResult — 검색어 인용 문구 + 「검색 초기화」(초점은 검색 입력으로, WD-985).
              // role=group 으로 감싸 스크린리더가 어느 검색의 초기화 버튼인지 알게 한다(타입 필터 패널·개요 섹션과 같은 방식).
              hasSearch ? (
                <div
                  role="group"
                  aria-label="차트 검색 결과"
                  className="flex flex-col items-center gap-3 py-8 text-center text-muted-foreground"
                >
                  <SearchNoResult
                    searchKeyword={search}
                    announceKey={search}
                    onResetSearch={() => applySearch('')}
                    resetFocusRef={searchInputRef}
                  />
                </div>
              ) : (
                // WD-1266: 0건 낭독은 아래 늘 마운트된 status 가 맡는다(처음부터 글이 든 채 새로 생긴 status 는 일부 스크린리더가 읽지 않는다) — 여기는 눈에 보이는 문구라 낭독에서 뺀다
                <p aria-hidden="true" className="text-sm text-muted-foreground text-center py-8">
                  차트가 없습니다.
                </p>
              )
            ) : (
              <>
                {charts.map((chart: ChartListItem) => {
                  // 이미 위젯인 차트는 비활성 + 「추가됨」 배지로 목록이 곧 상태를 말하게 한다(WD-1220, 디자인 가이드 §2.5).
                  const added = addedChartIds.has(chart.id);
                  return (
                    <button
                      key={chart.id}
                      type="button"
                      disabled={added}
                      // WD-1266: 고른 차트를 배경색만이 아니라 상태(aria-pressed)로도 알린다 — 추가됨 비활성 항목은 false
                      aria-pressed={selectedChart?.id === chart.id}
                      className={`group w-full text-left px-3 py-2 rounded-sm text-sm transition-colors ${
                        added
                          ? 'cursor-not-allowed'
                          : selectedChart?.id === chart.id
                            ? 'bg-primary text-primary-foreground'
                            : 'hover:bg-accent hover:text-accent-foreground'
                      }`}
                      onClick={() => setSelected(chart.id)}
                    >
                      <div className="flex items-center justify-between gap-2">
                        {/* 이름 줄만 말줄임이 빠져 긴 이름이 여러 줄로 부풀던 편차(WD-1219) — truncate 로 한 줄에 끊고(배지 옆이라 min-w-0), 잘린 전체는 title 에 */}
                        <div className="font-medium truncate min-w-0 group-disabled:opacity-60" title={chart.name}>{chart.name}</div>
                        {added && (
                          <Badge variant="secondary" className="text-xs shrink-0">추가됨</Badge>
                        )}
                      </div>
                      {/* WD-2080: 설명·쿼리명 줄의 투명도는 위계용이라 고른 상태(primary 배경)에서는 푼다 — 남기면 12px 글자 대비가 4.5:1 에 못 미친다.
                          마우스를 올린 상태(accent 배경)에서는 쿼리명 60% 만 모자라 설명과 같은 70% 로 올린다 */}
                      {chart.description && (
                        // 말줄임된 설명을 마우스 올리면 전체로 볼 수 있게 title 부여(WD-1003)
                        <div className="text-xs opacity-70 group-aria-pressed:opacity-100 group-disabled:opacity-50 truncate" title={chart.description}>{chart.description}</div>
                      )}
                      {/* 쿼리명 줄도 말줄임이 없어 길면 넘치고, 같은 목록의 이름·설명 줄과 달랐다(WD-1219) — truncate 로 한 줄에 끊고, 잘린 전체는 title 에 */}
                      <div className="text-xs opacity-60 group-hover:opacity-70 group-aria-pressed:opacity-100 group-disabled:opacity-40 truncate" title={chart.savedQueryName}>{chart.savedQueryName}</div>
                    </button>
                  );
                })}
                {/* WD-1277: 「더 보기」(다음 페이지) 실패는 받아 둔 목록 아래에 사유 alert·「다시 시도」로 알린다.
                    받아 둔 페이지가 있어 재시도 중에도 status 가 pending 으로 돌아가지 않고 오류가 유지되므로(첫 조회와 달리)
                    lastFailure 로 따로 기억하지 않아도 블록·버튼(초점)이 그대로다. 다시 시도가 무의미한 실패(4xx)는 「더 보기」를 그대로 둔다.
                    버튼이 바뀌는 순간(「더 보기」→「다시 시도」, 재시도 성공)의 초점은 위 loadMore·useLayoutEffect 가 옮긴다 */}
                <div
                  ref={moreAreaRef}
                  // 초점이 이 영역에 있었다는 기억 — 버튼이 사라져 blur 가 안 오는 경우(relatedTarget 없음)는 유지하고, 다른 곳으로 옮겼을 때만 지운다
                  onFocus={() => { focusInMoreRef.current = true; }}
                  onBlur={(e) => {
                    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) focusInMoreRef.current = false;
                  }}
                >
                  {shownNextFailure && (
                    <ChartListLoadFailure
                      error={shownNextFailure.error}
                      announceKey={String(shownNextFailure.at)}
                      // 다시 조회하는 중(오프라인으로 멈춘 paused 포함)이면 진행 중으로 보인다 — 첫 조회 경로와 같다
                      retrying={isFetching || isPaused}
                      // 다음 페이지 실패면 다음 페이지를, 그 뒤 재조회가 실패한 것이면 전체를 다시 부른다
                      onRetry={() => (isFetchNextPageError ? loadMore() : refetch())}
                      className="flex flex-col items-center gap-3 py-3 text-center"
                    />
                  )}
                  {hasNextPage && !(shownNextFailure && isRetryableLoadError(shownNextFailure.error)) && (
                    <PendingButton
                      type="button"
                      variant="ghost"
                      onClick={loadMore}
                      // WD-1289: 불러오는 동안(오프라인 paused 포함) 네이티브 disabled 대신 aria-disabled 로 잠가 초점을 지킨다
                      pending={nextPagePending}
                      className="mx-auto block h-auto rounded-md px-3 py-1.5 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                    >
                      {nextPagePending ? '불러오는 중…' : '더 보기'}
                    </PendingButton>
                  )}
                  <LoadMoreOfflineNotice waiting={nextPagePending} isPaused={isPaused} label="차트" />
                </div>
              </>
            )}
          </div>
          {/* WD-1266: 검색 결과 변화(건수·0건)는 늘 마운트된 status 하나로 두고 내용만 바꿔야 낭독된다.
              0건 낭독은 위 목록의 눈에 보이는 「차트가 없습니다.」 와 겹치지 않는 문구로 sr-only 로 읽게 하고, 비어 있을 땐(로딩 중) :empty 라 자리를 차지하지 않는다 */}
          <p role="status" className={`text-xs text-muted-foreground empty:sr-only${showNoResults ? ' sr-only' : ''}`}>
            {showCount ? (
              <>
                전체 {totalElements}건 중 {charts.length}건 표시
                {hasNextPage && ' — 검색으로 나머지를 바로 찾을 수 있습니다'}
              </>
            ) : showNoResults && !hasSearch ? (
              '표시할 차트가 0건입니다.'
            ) : null}
            {/* WD-1521: 검색어가 걸린 0건의 낭독은 위 SearchNoResult 안의 status 가 맡는다 — 여기까지 말하면 같은 안내를
                두 번 읽으므로(중복 낭독) 문구를 비운다. 검색어 없는 0건은 여전히 이 status 가 담당한다(WD-1266). */}
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            취소
          </Button>
          <Button onClick={handleConfirm} disabled={selectedChart === null || isPending}>
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            추가
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 대시보드가 바뀌면 화면을 새로 만든다(WD-1956 리뷰 후속) — 같은 라우트라 key 가 없으면 편집 모드·편집 중 위젯·배치가 남아,
 * 다른 대시보드 제목 아래에 앞 대시보드의 위젯이 보이고 삭제·저장이 엉뚱한 대시보드로 나갔다.
 */
export default function DashboardEditorPage() {
  const { id } = useParams<{ id: string }>();
  return <DashboardEditorPageContent key={id} id={id} />;
}

/** 대시보드 하나의 보기·편집 화면 본문 — id 마다 새로 만들어지므로 편집 상태가 다른 대시보드로 넘어가지 않는다 */
function DashboardEditorPageContent({ id }: { id: string | undefined }) {
  // 주소의 id 는 양의 정수만 받는다(WD-581) — parseInt('3x')=3 이 다른 대시보드를 열었다. 잘못된 id 는 null 이라 조회하지 않고 아래에서 「찾을 수 없음」으로 그린다.
  const dashboardId = parseRouteId(id);
  const navigate = useNavigate();

  const queryClient = useQueryClient();
  // 조회 결과 전체 — 조회 실패 화면(ResourceEntryFailure)이 오류·재조회 진행·실패 시각을 함께 쓴다 (WD-1228)
  const dashboardResult = useDashboard(dashboardId);
  const {
    data: dashboard,
    isLoading,
    isError: isDashboardError,
    isLoadingError: isDashboardLoadingError,
    error: dashboardError,
    refetch,
  } = dashboardResult;

  // 새로고침 실패 1회성 토스트 — 데이터가 남아 있을 때만(첫 조회 실패는 화면 안 안내가 담당). 규칙은 공용 훅 주석 참고 (#566, WD-581, WD-1228)
  useRefetchErrorToast(dashboardResult, '대시보드 정보를 불러오지 못했습니다.');
  useInvalidateListsOnEntryNotFound({ isLoadingError: isDashboardLoadingError, error: dashboardError }, DASHBOARD_LIST_KEY);

  // 위젯 데이터 중 내보내기 불가(정책 차단·열람 불가)가 하나라도 있으면 PDF 내보내기를 숨긴다(보조 다운로드 → 숨김, S4).
  // 볼 수 없는 차트의 위젯(accessible=false, WD-195)은 데이터를 받지 않고 안내 문구만 그리므로 내보낼 데이터가 없다 — 판정에서 뺀다.
  const pdfExportAllowed = useDashboardExportAllowed(
    (dashboard?.widgets ?? []).filter((w) => w.accessible !== false).map((w) => w.chartId),
  );

  // 작성자만 위젯 추가·삭제·배치를 고칠 수 있다(서버는 남의 요청을 404 로 거절) — 남이 공유한 대시보드는 읽기 전용으로 보인다(WD-196).
  // 새로고침·PDF·전체화면·링크 복사처럼 보기 성격의 기능은 그대로 둔다.
  const isOwner = useIsOwner();
  const canEdit = dashboard != null && isOwner(dashboard.createdBy);

  const addWidgetMutation = useAddWidget(dashboardId!);
  const removeWidgetMutation = useRemoveWidget(dashboardId!);
  const updateWidgetMutation = useUpdateWidget(dashboardId!);

  const [isEditing, setIsEditing] = useState(false);
  // WD-1978: 「편집」「완료」「편집 취소」를 누르면 그 버튼이 사라져 초점이 body 로 빠졌다 — 편집에 들어가면 「차트 추가」, 나오면 「편집」으로 옮긴다
  const { editButtonRef, editRegionRef } = useEditModeFocus(isEditing);
  // 비동기 재동기화가 끝났을 때 아직 편집 중인지 보려는 최신값(WD-367) — 그사이 「완료」·「편집 취소」로 편집이 끝났으면 편집 상태를 되살리지 않는다
  const isEditingRef = useRef(false);
  useEffect(() => {
    isEditingRef.current = isEditing;
  }, [isEditing]);
  // 「완료」 배치 저장 요청이 도는 중 — 두 번 눌러 같은 PUT 을 거듭 보내지 않게 버튼을 잠근다(WD-330)
  const [savingLayout, setSavingLayout] = useState(false);
  // 저장 중 표시의 ref 사본(WD-823) — 키·클릭은 다시 그리기 전에 올 수 있어 입력을 막는 판단은 이 값으로 한다.
  // 저장 중에 받은 배치 변경은 저장 성공 뒤 편집이 끝나며 말없이 버려지므로 키·삭제·「완료」 재진입을 모두 막는다.
  const savingLayoutRef = useRef(false);
  /** 저장 중 표시의 상태(버튼·그리드 잠금 렌더용)와 ref(입력 가드용)를 늘 함께 바꾼다 */
  const setSaving = useCallback((saving: boolean) => {
    savingLayoutRef.current = saving;
    setSavingLayout(saving);
  }, []);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [addWidgetOpen, setAddWidgetOpen] = useState(false);

  // 위젯 삭제 확인 창의 대상(WD-1994) — 창을 열 때의 id·이름을 함께 고정한다. 닫을 때도 남겨 둬 닫히는 동안 문구가 바뀌지 않는다
  const [removeTarget, setRemoveTarget] = useState<{ id: number; title: string } | null>(null);
  // 확인 창 열림 여부 — 대상과 따로 둔다(위 주석)
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);

  // 편집 중 로컬 위젯 목록 — 편집을 시작한(또는 서버와 다시 맞춘) 때의 위젯. null이면 편집 중이 아님
  // 좌표는 「내가 바꾼 위젯」을 가리는 기준이다(WD-1956) — 최신 서버 값과 견주면 다른 곳에서 옮긴 위젯까지 내 변경으로 보여 되돌려 저장했다
  const [editingWidgets, setEditingWidgets] = useState<DashboardWidget[] | null>(null);

  // 배치 저장 충돌 창(WD-2001)
  const [layoutConflict, setLayoutConflict] = useState(false);
  const [isReloading, setIsReloading] = useState(false);
  const { fetchLatest } = useConflictReload(layoutConflict);
  // 창이 닫힌 뒤 초점을 돌릴 곳 — 창을 연 버튼이 따로 없어(저장 응답이 연다) 직접 정한다. 덮어쓰기로 편집이 끝났으면 「편집」
  const doneButtonRef = useRef<HTMLButtonElement>(null);
  // 저장에 실패한 「손댄 위젯」(WD-2001) — 성공한 위젯의 기준만 올리면 기준끼리 겹쳐, 정렬한 기준으로는 손대지 않은 것처럼 보일 수 있다
  const touchedRef = useRef(new Set<string>());

  // Local layout state (breakpoint → LayoutItem[])
  const [localLayouts, setLocalLayouts] = useState<ResponsiveLayouts>({});
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 키보드 배치는 한 번에 하나씩만 react-grid-layout(RGL)에 보내고, 그 배치의 메아리(onLayoutChange)를 받은 뒤 다음 키를 처리한다(WD-823).
  // RGL 은 부모 layouts 를 effect 에서 늦게 따라온 뒤 메아리로 돌려보내므로, 연타하면 늦은 메아리가 앞 키 결과를 덮어 화면과 저장 배치가 어긋난다.
  // 메아리 판정 규칙은 classifyLayoutEcho 문서 참고.
  // 보낸 배치 목록 — 마지막 ack 로 정리되기 전의 키보드 배치들(안전장치가 다음 키를 보내도 앞 배치의 늦은 메아리를 stale 로 거르려고 남긴다)
  const sentKeyboardLayoutsRef = useRef<LayoutItem[][]>([]);
  // 대기열 — 날아간 배치가 있는 동안 눌린 키(메아리 또는 안전장치 뒤에 차례로 처리)
  const keyboardQueueRef = useRef<{ widgetId: number; action: KeyboardLayoutAction }[]>([]);
  // 다음 키의 출발 배치 — 마지막으로 넣은 키보드 배치 또는 받아들인 외부 배치(null 이면 localLayouts 에서 출발)
  const keyboardBaseLayoutRef = useRef<LayoutItem[] | null>(null);
  // 메아리 대기 타이머 겸 「날아간 배치 있음」 표시 — 메아리가 안 오는 경우(RGL 이 onLayoutChange 를 안 부름)의 300ms 안전장치.
  // 날아간 배치가 있는 동안에만 non-null 이다.
  const keyboardAckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 최신 상태 — 안정 콜백(pumpKeyboardQueue)과 handleSaveEdit 이 상태를 의존성으로 갖지 않고 읽게 한다(WD-823).
  // 렌더 중 ref 쓰기는 react-hooks 규칙에 어긋나므로 아래 layout effect 에서 채운다(RGL 의 effect 보다 먼저 돌아 최신이다).
  const latestRef = useRef({ isEditing, dashboard, editingWidgets, localLayouts });
  useLayoutEffect(() => {
    latestRef.current = { isEditing, dashboard, editingWidgets, localLayouts };
  }, [isEditing, dashboard, editingWidgets, localLayouts]);

  // 키보드 배치가 모두 자리 잡기를 기다리는 쪽(서버 배치 맞추기, WD-2001)
  const keyboardIdleWaitersRef = useRef<(() => void)[]>([]);
  // 편집 목록을 갈아 끼운 횟수(편집 시작·취소·다시 불러오기·위젯 삭제) — 기다리는 사이 바뀌었으면 서버 배치 맞추기를 그만둔다(WD-2001)
  const editingEpochRef = useRef(0);
  /** 날아간 키보드 배치도 남은 키도 없으면 기다리던 쪽을 깨운다(WD-2001) */
  const wakeKeyboardIdleWaiters = useCallback(() => {
    if (keyboardAckTimerRef.current !== null || keyboardQueueRef.current.length > 0) return;
    keyboardIdleWaitersRef.current.splice(0).forEach((wake) => wake());
  }, []);
  /** 누른 키가 모두 화면 배치에 들어갈 때까지 기다린다 — 처리 중에 배치를 바꾸면 늦은 메아리와 서로 덮는다(WD-2001) */
  const waitForKeyboardIdle = useCallback(
    () =>
      new Promise<void>((resolve) => {
        keyboardIdleWaitersRef.current.push(resolve);
        wakeKeyboardIdleWaiters();
      }),
    [wakeKeyboardIdleWaiters]
  );

  /** 메아리 대기 타이머를 끈다 — 날아간 배치도 없어진다(WD-823) */
  const stopKeyboardAckTimer = useCallback(() => {
    if (keyboardAckTimerRef.current) clearTimeout(keyboardAckTimerRef.current);
    keyboardAckTimerRef.current = null;
  }, []);

  /**
   * 날아간 배치·보낸 배치 목록·타이머를 비운다(WD-823). keepQueue 면 대기열·출발 배치는 둔다(RGL 이 스스로 낸 배치를 받을 때).
   * 기본은 대기열·출발 배치까지 모두 비운다 — 배치를 통째로 바꾸거나 끌기가 시작될 때.
   */
  const resetKeyboardLayoutFlight = useCallback((keepQueue = false) => {
    stopKeyboardAckTimer();
    sentKeyboardLayoutsRef.current = [];
    if (keepQueue) return;
    keyboardQueueRef.current = [];
    keyboardBaseLayoutRef.current = null;
    wakeKeyboardIdleWaiters();
  }, [stopKeyboardAckTimer, wakeKeyboardIdleWaiters]);
  // 언마운트 때 안전장치 타이머를 정리한다(WD-823)
  useEffect(() => () => resetKeyboardLayoutFlight(), [resetKeyboardLayoutFlight]);
  // 마우스로 끌거나 크기를 조절하는 중(WD-2001) — 그 사이 서버와 맞추면 손에 쥔 배치가 바뀐다
  const interactingRef = useRef(false);
  // 끌기·크기 조절 시작 — 아직 처리 안 된 키보드 배치를 모두 버린다(RGL 이벤트 인자는 무시)
  const handleInteractionStart = useCallback(() => {
    interactingRef.current = true;
    resetKeyboardLayoutFlight();
  }, [resetKeyboardLayoutFlight]);
  const handleInteractionEnd = useCallback(() => {
    interactingRef.current = false;
  }, []);

  // 보기 모드에서는 서버 위젯 목록이 바뀔 때마다 배치를 다시 맞춘다(WD-1956).
  // id 가 바뀔 때만 맞추면, 캐시의 옛 목록(빈 목록 등)으로 먼저 그린 뒤 재조회로 들어온 위젯이 배치에 없어 1×1 로 보였다.
  // react-query 의 구조 공유로 내용이 같은 재조회는 배열 참조도 같아 다시 맞추지 않는다.
  // 편집 중에는 표시도 바꾸지 않는다 — 바꾸던 배치를 덮지 않고, 편집이 끝나면 그사이 바뀐 목록으로 맞춘다.
  const [syncedWidgets, setSyncedWidgets] = useState<DashboardWidget[] | null>(null);
  if (dashboard && !isEditing && dashboard.widgets !== syncedWidgets) {
    setSyncedWidgets(dashboard.widgets);
    const items = widgetsToLayoutItems(dashboard.widgets);
    setLocalLayouts({ lg: items, md: items, sm: items });
  }

  // 자동 새로고침은 각 위젯의 단건 쿼리(useChartData)의 refetchInterval 이 담당한다(DashboardWidgetCard).
  // 과거 여기서 일괄 쿼리(`/dashboards/{id}/data`)를 주기적으로 무효화했지만, 그 응답은 계약 불일치로
  // 화면에 쓰이지 않으면서 서버에서 모든 저장 쿼리를 한 번 더 실행시켰다(#778) — 일괄 호출 자체를 제거했다.

  // Fullscreen API
  const containerRef = useRef<HTMLDivElement>(null);

  const toggleFullscreen = useCallback(async () => {
    if (!document.fullscreenElement) {
      try {
        await containerRef.current?.requestFullscreen();
        setIsFullscreen(true);
      } catch {
        // Browser may deny fullscreen
      }
    } else {
      await document.exitFullscreen();
      setIsFullscreen(false);
    }
  }, []);

  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  // 키보드로 바꾼 위치·크기 안내(WD-324) — 화면 읽기 프로그램이 읽도록 aria-live 영역에 둔다
  const [layoutAnnouncement, setLayoutAnnouncement] = useState('');

  /**
   * 키보드 키들을 출발 배치에 차례로 적용하고 마지막 키의 결과를 안내한다(WD-823).
   * 펌프(키 하나씩)와 「완료」(남은 키 모두)가 같은 출발점·안내 규칙을 쓰도록 한 곳에 모았다.
   * 출발 배치: 마지막으로 넣은 키보드 배치 → 최신 lg 배치 → 위젯 목록 순.
   */
  const applyKeyboardKeys = useCallback(
    (keys: { widgetId: number; action: KeyboardLayoutAction }[], widgets: DashboardWidget[]) => {
      const from =
        keyboardBaseLayoutRef.current ??
        (latestRef.current.localLayouts.lg as LayoutItem[] | undefined) ??
        widgetsToLayoutItems(widgets);
      const { layout: to, last } = drainKeyboardQueue(from, keys);
      if (last) {
        const widget = widgets.find((w) => w.id === last.widgetId);
        setLayoutAnnouncement(describeLayoutItem(widget?.chartName ?? '위젯', last.item));
      }
      return { from, to };
    },
    []
  );

  /**
   * 키보드 배치 대기열을 처리한다(WD-823). 날아간 배치가 없을 때만 앞에서부터 하나를 꺼내 출발 배치에 적용하고,
   * 결과가 출발 배치와 같으면(그리드 끝 등) 보낼 것이 없으니 안내만 하고 다음 키로 넘어간다.
   * 다르면 그 배치를 부모 상태에 넣고 멈춘다 — 메아리(handleLayoutChange 의 ack)나 300ms 안전장치가 다시 부른다.
   * 최신 상태는 latestRef 로 읽는 안정 콜백이라 타이머·메아리 같은 옛 클로저에서 불러도 최신이다.
   */
  const pumpKeyboardQueue = useCallback(function pump() {
    const { isEditing, dashboard, editingWidgets } = latestRef.current;
    if (!isEditing || !dashboard) {
      // 편집이 끝났으면 대기열만이 아니라 타이머·보낸 배치 목록·출발 배치까지 모두 비운다 — 다음 편집이 옛 출발 배치에서 시작하지 않게
      resetKeyboardLayoutFlight();
      return;
    }
    const widgets = editingWidgets ?? dashboard.widgets;
    while (keyboardAckTimerRef.current === null && keyboardQueueRef.current.length > 0) {
      const key = keyboardQueueRef.current.shift()!;
      const { from: current, to: next } = applyKeyboardKeys([key], widgets);
      if (sameLayoutGeometry(current, next)) continue;
      keyboardBaseLayoutRef.current = next;
      sentKeyboardLayoutsRef.current.push(next);
      setLocalLayouts((prev) => ({ ...prev, lg: next }));
      // 안전장치: 메아리가 오지 않으면 300ms 뒤 날아간 배치를 비우고 대기열을 이어 처리한다.
      // 보낸 배치 목록에서는 빼지 않는다 — 그 메아리가 뒤늦게 오면 stale 로 걸러야 한다.
      keyboardAckTimerRef.current = setTimeout(() => {
        keyboardAckTimerRef.current = null;
        pump(); // 자기 자신 — 안정 콜백이라 옛 클로저여도 같은 함수다
      }, 300);
    }
    wakeKeyboardIdleWaiters();
  }, [resetKeyboardLayoutFlight, applyKeyboardKeys, wakeKeyboardIdleWaiters]);

  // onLayoutChange: 편집 모드에서는 로컬 layouts만 갱신하고 서버에는 즉시 저장하지 않는다.
  // "완료" 클릭 시 handleSaveEdit에서 일괄 서버 반영.
  const handleLayoutChange = useCallback(
    (_layout: readonly LayoutItem[], allLayouts: ResponsiveLayouts) => {
      if (!isEditing || !dashboard) return;
      // WD-823: ack=마지막 보낸 배치의 메아리 → 목록을 그 배치 하나로 줄이고 다음 키 처리, stale=늦은 메아리 → 무시,
      // external=RGL 이 스스로 낸 배치(끌기 등) → 그 배치를 새 기준으로 받고 남은 키는 이어 처리
      const sent = sentKeyboardLayoutsRef.current;
      const verdict = classifyLayoutEcho(allLayouts.lg ?? [], sent);
      if (verdict === 'stale') return;
      if (verdict === 'ack') {
        sentKeyboardLayoutsRef.current = [sent[sent.length - 1]];
        stopKeyboardAckTimer();
        pumpKeyboardQueue();
        return;
      }
      resetKeyboardLayoutFlight(true);
      // 끌기 중에 서버에서 들어온 위젯은 RGL 이 끝낼 때 알리는 배치에 없다 — 그대로 받으면 1×1 로 줄어 저장된다(WD-2001)
      const reported = (allLayouts.lg as LayoutItem[] | undefined) ?? [];
      const reportedIds = new Set(reported.map((item) => item.i));
      const editingIds = new Set(latestRef.current.editingWidgets?.map((w) => String(w.id)));
      const missing = ((latestRef.current.localLayouts.lg as LayoutItem[] | undefined) ?? []).filter(
        (item) => editingIds.has(item.i) && !reportedIds.has(item.i),
      );
      const lg = [...reported, ...missing];
      keyboardBaseLayoutRef.current = lg;
      setLocalLayouts({ ...allLayouts, lg });
      // 남은 키는 새 기준에서 이어 처리 — 위 setLocalLayouts 뒤에 쌓이므로 그 결과가 최종 상태가 된다
      pumpKeyboardQueue();
    },
    [isEditing, dashboard, pumpKeyboardQueue, stopKeyboardAckTimer, resetKeyboardLayoutFlight]
  );

  // 이동 손잡이 화살표 키(WD-324): 끌기와 같은 규칙(밀어내기·세로 압축)으로 lg 레이아웃만 바꾸고, 저장은 끌기처럼
  // 「완료」 때 handleSaveEdit 이 한다. 바뀐 위치·크기를 알려 보지 않고도 결과를 알 수 있게 한다.
  // WD-823: 키는 대기열에 넣고, 날아간 배치가 없을 때만 바로 처리한다(pumpKeyboardQueue).
  const handleKeyboardLayout = useCallback(
    (widgetId: number, action: KeyboardLayoutAction) => {
      if (!isEditing || !dashboard) return;
      // 저장 중 키는 받지 않는다 — 까닭은 저장 시작 때 SAVING_ANNOUNCEMENT 로 한 번 알렸다(같은 문구는 다시 읽히지 않는다)
      if (savingLayoutRef.current) return;
      keyboardQueueRef.current.push({ widgetId, action });
      pumpKeyboardQueue();
    },
    [isEditing, dashboard, pumpKeyboardQueue]
  );

  // 위젯 삭제 버튼 클릭 시: 즉시 삭제하지 않고 확인 다이얼로그를 표시한다.
  const handleRemoveWidget = useCallback(
    (widgetId: number) => {
      if (savingLayoutRef.current) return;
      // 어느 위젯을 지우는지 말하려고 이름을 함께 고정한다(WD-1994). 목록은 latestRef 로 읽어 콜백 참조를 안정하게 둔다(카드 memo, WD-1396)
      const widget = latestRef.current.editingWidgets?.find((w) => w.id === widgetId);
      setRemoveTarget({ id: widgetId, title: widget ? widgetDisplayTitle(widget) : '' });
      setRemoveConfirmOpen(true);
    },
    []
  );

  // 저장·삭제와 겹쳐 건너뛴 맞추기의 요청 번호(WD-2001 리뷰 후속) — 끝난 뒤 아래 effect 가 한 번 다시 맞춘다. 여러 번 건너뛰어도 한 번이면 된다
  const [resyncRequest, setResyncRequest] = useState(0);
  const handledResyncRef = useRef(0);

  /**
   * 서버의 대시보드를 다시 읽어 편집 중 위젯 목록·배치를 맞춘다 — 위젯 추가 성공 뒤와, 추가·삭제가 서버 상태와 어긋나 실패했을 때 쓴다(WD-367).
   * 손댄 위젯은 편집 중 배치를 그대로 두고(WD-331), 손대지 않은 위젯은 다른 곳에서 바꾼 배치를 따른다(mergeServerLayout, WD-2001).
   * 저장 중이거나 그사이 위젯이 삭제됐으면 건너뛰고, 끝난 뒤 다시 맞추도록 맡긴다(resyncRequest). 다시 읽기에 실패하면 null 을 돌려준다. 헤더 「새로고침」도 편집 중에는 이것을 쓴다.
   * @param fresh 이미 도는 조회에 합류하지 않고 새로 읽는다 — 「새로고침」은 누른 뒤의 서버 값을 보여야 한다
   */
  const syncEditingWithServer = useCallback(async (fresh = false): Promise<DashboardWidget[] | null> => {
    // 저장 중에 보낸 조회는 저장 전 배치를 들고 저장 뒤에 도착할 수 있다
    const savingAtStart = savingLayoutRef.current;
    // 다시 읽기가 실패해도 refetch 결과의 data 는 직전 값이라, 오류면 맞추지 않는다(대시보드가 없어진 경우 등).
    // 추가 성공 직후에는 useAddWidget 의 무효화가 이미 다시 읽는 중이라, 취소하고 새로 보내지 않고 그 결과를 기다린다.
    const { data: updated, isError } = await refetch({ cancelRefetch: fresh });
    if (isError || !updated) return null;
    const epoch = editingEpochRef.current;
    await waitForKeyboardIdle();
    // 취소·삭제가 이 기다림을 깨웠으면 아직 다시 그리기 전이라 아래 값들이 옛것이다 — 버린 편집이나 지운 위젯을 되살리지 않는다
    // 저장 중에는 보낸 배치와 견줄 기준을 바꾸지 않는다(WD-2001)
    if (epoch !== editingEpochRef.current || savingAtStart || savingLayoutRef.current) {
      setResyncRequest((n) => n + 1);
      return updated.widgets;
    }
    if (!isEditingRef.current) return updated.widgets;
    const { editingWidgets, localLayouts } = latestRef.current;
    if (!editingWidgets) return updated.widgets;
    const merged = mergeServerLayout({
      base: editingWidgets,
      // 방금 자리 잡은 키보드 배치는 아직 렌더 전일 수 있다
      local: keyboardBaseLayoutRef.current ?? (localLayouts.lg as LayoutItem[] | undefined) ?? [],
      server: updated.widgets,
      hold: interactingRef.current,
      touched: touchedRef.current,
    });
    // 다음 키는 (다시 그리기 전이어도) 맞춘 배치에서 출발한다. 보낸 배치 목록은 남겨 늦은 메아리가 맞춘 배치를 덮지 않게 한다(WD-823)
    keyboardBaseLayoutRef.current = merged.items;
    setEditingWidgets(merged.widgets);
    setLocalLayouts({ lg: merged.items, md: merged.items, sm: merged.items });
    return updated.widgets;
  }, [refetch, waitForKeyboardIdle]);

  // 건너뛴 맞추기를 저장·삭제가 화면에 반영된 뒤 한 번 다시 한다(WD-2001 리뷰 후속). 편집이 끝났으면 보기 모드가 서버 값을 따르므로 버린다.
  // 저장 전에 보낸 조회에 합류하면 옛 배치로 맞추게 되어 새로 읽는다.
  useEffect(() => {
    if (savingLayout || handledResyncRef.current === resyncRequest) return;
    handledResyncRef.current = resyncRequest;
    if (isEditing) void syncEditingWithServer(true);
  }, [savingLayout, resyncRequest, isEditing, syncEditingWithServer]);

  /**
   * 헤더 새로고침 — 대시보드 메타와 이 대시보드 모든 위젯의 표시 데이터(`/charts/{id}/data`)를 실제로 다시 조회한다.
   * 과거엔 메타(`/dashboards/{id}`)만 다시 불러 위젯 데이터는 그대로였다(#778).
   * 보이지 않아 비활성인 위젯 쿼리는 무효화만 되어, 화면에 들어올 때 새로 조회된다.
   * 실패한 위젯은 각 카드의 신선도 바에 "새로고침 실패"로 남고, 여기서는 1회 토스트로만 알린다(#566).
   */
  const handleRefreshAll = useCallback(async () => {
    // 볼 수 없는 차트의 위젯(WD-195)은 데이터 쿼리가 없으므로 다시 조회할 대상에서 뺀다 — 넣으면 404 로 "불러오지 못했습니다" 토스트가 뜬다.
    const chartIds = [
      ...new Set((dashboard?.widgets ?? []).filter((w) => w.accessible !== false).map((w) => w.chartId)),
    ];
    try {
      await Promise.all([
        // 메타 조회 실패는 위쪽 useEffect 가 이미 토스트하므로 여기서 다시 throw 하지 않는다(중복 토스트 방지)
        // 편집 중에는 다시 읽은 배치를 편집 화면에도 맞춘다(WD-2001)
        isEditingRef.current ? syncEditingWithServer(true) : refetch(),
        ...chartIds.map((chartId) =>
          queryClient.invalidateQueries(
            { queryKey: ['analytics', 'charts', chartId, 'data'] },
            { throwOnError: true },
          ),
        ),
      ]);
    } catch (err) {
      handleApiError(err, '위젯 데이터를 불러오지 못했습니다.');
    }
  }, [dashboard?.widgets, queryClient, refetch, syncEditingWithServer]);

  // 삭제 확인 다이얼로그에서 "삭제" 클릭 시: 즉시 서버에 DELETE 요청을 보낸다.
  // 위젯 추가(handleAddWidget)와 동일하게 즉시 서버 반영하여 동작 일관성을 유지한다.
  // 이전에는 로컬 상태에만 저장하고 "완료" 버튼 클릭 시 일괄 반영했으나,
  // 추가는 즉시 반영, 삭제는 지연 반영하여 동작이 불일치하는 버그(#133)를 수정한다.
  const handleConfirmDelete = useCallback(async () => {
    // 저장 중에는 편집을 바꾸는 입력을 모두 막는다 — 키·삭제 버튼·취소와 같은 가드(WD-823)
    if (savingLayoutRef.current) return;
    // 닫히는 중인 창의 「삭제」를 다시 눌러도 DELETE 를 거듭 보내지 않는다
    if (!removeConfirmOpen || removeTarget === null) return;
    const { id } = removeTarget;
    setRemoveConfirmOpen(false);
    // 카드가 사라지기 전에, 지운 뒤 초점을 옮길 자리를 미리 정해 둔다(WD-1978)
    const focusCandidates = widgetRemoveFocusCandidates(id);
    try {
      await removeWidgetMutation.mutateAsync(id);
      // 서버 DELETE 성공 후 로컬 editingWidgets에서도 제거하여 UI 동기화
      setEditingWidgets((prev) => (prev ? prev.filter((w) => w.id !== id) : prev));
      editingEpochRef.current += 1;
      // WD-823: 배치를 통째로 바꾸므로 날아간 키보드 배치·대기열은 버린다
      resetKeyboardLayoutFlight();
      // 레이아웃은 편집 중 배치에서 지운 위젯만 뺀다 — 편집 시작 때 목록으로 다시 만들면
      // 그 사이 바꿔 둔 다른 위젯의 크기·위치가 안내 없이 되돌아갔다(WD-331).
      setLocalLayouts((prev) => {
        const items = ((prev.lg as LayoutItem[] | undefined) ?? []).filter((i) => i.i !== String(id));
        return { lg: items, md: items, sm: items };
      });
      toast.success('위젯이 제거되었습니다.');
      focusAfterWidgetRemoved(focusCandidates, editRegionRef);
    } catch (error) {
      // WD-367: 다른 탭·사용자가 먼저 지운 위젯이면(서버 404) 실패 토스트만 띄우고 끝내면 위젯이 화면에 남아 다시 눌러도 같은 오류가 되풀이됐다.
      // 404 면 서버 목록을 다시 읽어 맞추고, 정말 서버에 없으면 「이미 삭제됨」으로 안내한다. 대시보드 자체가 없어진 404 는 다시 읽기도 실패해 원래 오류를 보인다.
      // 404 가 아닌 실패(500·연결 끊김)는 서버 상태를 알 수 없으므로 원래 오류만 보인다.
      const serverWidgets = isNotFoundError(error) ? await syncEditingWithServer() : null;
      if (serverWidgets && !serverWidgets.some((w) => w.id === id)) {
        toast.info('다른 곳에서 이미 삭제된 위젯이라 화면에서도 뺐습니다.');
        focusAfterWidgetRemoved(focusCandidates, editRegionRef);
      } else {
        handleApiError(error, '위젯 제거에 실패했습니다.');
      }
    }
  }, [removeConfirmOpen, removeTarget, removeWidgetMutation, syncEditingWithServer, resetKeyboardLayoutFlight, editRegionRef]);

  const handleAddWidget = useCallback(
    async (chartId: number, chartType?: string) => {
      if (!dashboard) return;
      // 현재 편집 중인 위젯 목록 기준으로 최대 Y 계산 (로컬 삭제 반영)
      const currentWidgets = editingWidgets ?? dashboard.widgets;

      // 이미 대시보드에 동일한 chartId의 위젯이 존재하면 중복 추가를 막고 경고 표시 (다이얼로그가 막는 길의 방어 검사, WD-1220)
      if (currentWidgets.some((w) => w.chartId === chartId)) {
        toast.error('이미 대시보드에 추가된 차트입니다.');
        return;
      }
      // 맨 아래 위치는 편집 중 배치(localLayouts) 기준 — 서버 좌표로 재면 크기를 늘려 둔 위젯과 겹친다(WD-331)
      const editingItems = (localLayouts.lg as LayoutItem[] | undefined) ?? widgetsToLayoutItems(currentWidgets);
      const maxY = bottomOf(editingItems);
      // MAP 차트는 전체 폭, 큰 높이로 배치
      const isMapChart = chartType === 'MAP';
      try {
        await addWidgetMutation.mutateAsync({
          chartId,
          positionX: 0,
          positionY: maxY,
          width: isMapChart ? 12 : 6,
          height: isMapChart ? 6 : 4,
        });
        toast.success('차트가 대시보드에 추가되었습니다.');
        setAddWidgetOpen(false);
        await syncEditingWithServer();
      } catch (error) {
        handleApiError(error, '위젯 추가에 실패했습니다.');
        // WD-367: 다른 탭에서 먼저 추가했거나(409) 차트가 지워졌으면(404) 화면이 서버와 어긋난 것이다 —
        // 대시보드를 다시 읽어 그 위젯을 보인다(지워진 차트를 고르기 목록에서 빼는 것은 useAddWidget 의 onError 가 한다).
        if (isConflictError(error) || isNotFoundError(error)) {
          await syncEditingWithServer();
        }
      }
    },
    [dashboard, editingWidgets, localLayouts, addWidgetMutation, syncEditingWithServer]
  );

  /** 편집의 화면·기준을 주어진 서버 위젯으로 새로 세운다 — 편집 시작과 충돌 창 「다시 불러오기」가 함께 쓴다(WD-2001) */
  const resetEditSession = useCallback((widgets: DashboardWidget[]) => {
    editingEpochRef.current += 1;
    touchedRef.current.clear();
    // 끌기의 끝 신호를 놓쳤어도 새 편집까지 남지 않게 한다
    interactingRef.current = false;
    // WD-823: 서버 배치에서 출발 — 앞서 쌓인 키보드 배치 대기열을 버린다
    resetKeyboardLayoutFlight();
    // 지난 안내(저장 실패 등)를 가져오지 않는다 — 편집에 들어서자마자 옛 문구가 읽히지 않게(WD-823)
    setLayoutAnnouncement('');
    setEditingWidgets(widgets);
    const items = widgetsToLayoutItems(widgets);
    setLocalLayouts({ lg: items, md: items, sm: items });
  }, [resetKeyboardLayoutFlight]);

  /**
   * 편집 모드 진입: 현재 서버 위젯 목록을 스냅샷으로 저장하여 취소 시 롤백에 사용.
   */
  const handleStartEdit = useCallback(() => {
    // 남의 대시보드는 편집 모드에 들어가지 않는다(버튼도 숨기지만 진입점을 한 곳에서 막아 둔다, WD-196)
    if (!dashboard || !canEdit) return;
    // 전체화면은 대시보드 영역만 띄우므로, 문서 본문에 붙는 「차트 추가」·위젯 삭제 대화상자가 보이지 않고
    // 클릭만 삼킨다 — 편집은 전체화면을 풀고 시작한다(WD-329). 상태는 fullscreenchange 가 맞춘다.
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    resetEditSession(dashboard.widgets);
    setIsEditing(true);
  }, [dashboard, canEdit, resetEditSession]);

  /**
   * 편집 취소(X 버튼): 로컬 변경사항(삭제·레이아웃)을 버리고 스냅샷으로 복원.
   * 서버에는 아무것도 반영하지 않는다.
   */
  const handleCancelEdit = useCallback(() => {
    // 버튼 disabled 는 다시 그린 뒤에야 걸려 ref 로도 막는다 — 늦게 끝난 저장이 새 편집을 닫지 않게(WD-823)
    if (savingLayoutRef.current) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    // editingWidgets를 버리고 서버 원본 상태로 복원
    editingEpochRef.current += 1;
    // WD-823: 취소하면 키보드 배치 대기열도 버려 다시 편집할 때 옛 배치가 끼어들지 않게 한다
    resetKeyboardLayoutFlight();
    if (dashboard) {
      const items = widgetsToLayoutItems(dashboard.widgets);
      setLocalLayouts({ lg: items, md: items, sm: items });
    }
    setEditingWidgets(null);
    setIsEditing(false);
  }, [dashboard, resetKeyboardLayoutFlight]);

  /**
   * 편집 완료(완료 버튼): 레이아웃 변경사항을 서버에 일괄 반영한다.
   * 삭제는 확인 시 즉시 서버에 반영되므로 여기서는 레이아웃 PATCH만 처리한다.
   * 저장 요청을 모두 기다려, 하나라도 실패하면 사유를 알리고 편집 모드를 유지한다(WD-330) —
   * 예전에는 결과를 기다리지 않고 편집을 닫아, 403·400·500 이 나도 저장된 것처럼 보이다 새로고침하면 원래대로 돌아갔다.
   * 편집을 시작한 뒤 바꾼 위젯만, 그때의 배치(expected)와 함께 보낸다(WD-2001) — 손대지 않은 위젯을 보내면 다른 곳의 변경을 되돌린다.
   * 같은 위젯을 다른 곳에서도 바꿨으면(409 EDIT_CONFLICT) 충돌 창을 띄운다.
   * @param force 충돌 창의 「덮어쓰기」 — 손댄 위젯은 expected 없이 보낸다
   */
  const handleSaveEdit = useCallback(async (force = false) => {
    // 버튼 잠금(aria-disabled)은 다시 그린 뒤에야 걸려, 그 전에 다시 불려도 같은 PUT 을 거듭 보내지 않게 ref 로 막는다
    if (savingLayoutRef.current) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (!dashboard || !editingWidgets) {
      setIsEditing(false);
      setEditingWidgets(null);
      return;
    }

    // WD-823: 저장할 배치 = 최신 기준 배치에 대기열에 남은 키를 모두 차례로 적용한 최종 배치.
    // 키를 연달아 누르고 곧바로 「완료」를 누르면 아직 RGL 에 보내지 못한 키가 남아 있다 — 버리면 누른 키 일부가 저장되지 않는다.
    // 대기열·날아간 배치는 스냅숏 직후(await 전에) 비워 저장을 기다리는 동안 펌프가 배치를 바꾸지 않게 한다.
    const pendingKeys = keyboardQueueRef.current;
    const { to: lgItems } = applyKeyboardKeys(pendingKeys, editingWidgets);
    if (pendingKeys.length > 0) setLocalLayouts((prev) => ({ ...prev, lg: lgItems }));
    resetKeyboardLayoutFlight();

    // 레이아웃 변경 서버에 반영 (lg 기준) — 현재 편집 목록에 있고 기준(편집을 시작한 때)과 다른 위젯만.
    // 다른 곳에서 지워진 것을 이미 아는 위젯은 뺀다 — 보내면 404 로 저장이 실패한다
    const changed = itemsToSave(editingWidgets, lgItems, dashboard.widgets);
    const baseById = new Map(editingWidgets.map((w) => [String(w.id), w]));
    // 손댄 위젯만 충돌을 묻는다. 정렬로만 바뀐 위젯은 늘 expected 를 실어 충돌이면 서버 값을 둔다
    const touched = touchedIds(editingWidgets, lgItems, touchedRef.current);

    // finally 에서 끈다 — 중간에 예외가 나도 저장 중 표시가 남아 입력이 영영 막히지 않게
    setSaving(true);
    // 저장 중 키를 받지 않는 까닭을 화면 읽기 프로그램 사용자에게 미리 알린다
    if (changed.length > 0) setLayoutAnnouncement(SAVING_ANNOUNCEMENT);
    let results: PromiseSettledResult<unknown>[];
    try {
      results = await Promise.allSettled(
        changed.map((item) => {
          const { positionX, positionY, width, height } = baseById.get(item.i)!;
          return updateWidgetMutation.mutateAsync({
            widgetId: parseInt(item.i, 10),
            data: {
              positionX: item.x,
              positionY: item.y,
              width: item.w,
              height: item.h,
              ...(force && touched.has(item.i) ? {} : { expected: { positionX, positionY, width, height } }),
            },
          });
        })
      );
    } finally {
      setSaving(false);
    }

    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    const failed = rejected.filter((r) => !isEditConflict(r.reason));
    const conflicted = results.some(
      (r, index) => r.status === 'rejected' && isEditConflict(r.reason) && touched.has(changed[index].i),
    );
    // 실제로 저장된 위젯 — 기준에는 이것만 적는다. 상세 캐시는 저장마다 useUpdateWidget 이 적는다(WD-1956)
    const savedById = new Map(
      changed.filter((_, index) => results[index].status === 'fulfilled').map((item) => [Number(item.i), item]),
    );
    const applySaved = (widgets: DashboardWidget[]) =>
      widgets.map((w) => {
        const saved = savedById.get(w.id);
        return saved ? withGeometry(w, saved) : w;
      });
    // 충돌이 났으면 서버 값이 화면이 아는 것과 다르다 — 상세를 다시 읽는다
    if (rejected.length > failed.length) void queryClient.invalidateQueries({ queryKey: dashboardDetailKey(dashboard.id) });
    setLayoutConflict(conflicted);
    if (failed.length > 0 || conflicted) {
      // 안내 영역에 「저장하는 중」이 거짓으로 남지 않게 바꾼다
      setLayoutAnnouncement(SAVE_FAILED_ANNOUNCEMENT);
      // 편집 모드와 화면의 배치는 그대로 둔다 — 다시 「완료」를 누르거나 「편집 취소」로 서버 값으로 되돌릴 수 있다.
      // 성공한 위젯은 기준을 저장한 값으로 올려 다음 시도에서 빠진다(WD-2001).
      setEditingWidgets((prev) => prev && applySaved(prev));
      touched.forEach((id) => touchedRef.current.add(id));
      savedById.forEach((_, id) => touchedRef.current.delete(String(id)));
      if (failed.length > 0) {
        const what =
          failed.length === changed.length
            ? '배치를 저장하지 못했습니다'
            : `위젯 ${changed.length}개 중 ${failed.length}개의 배치를 저장하지 못했습니다`;
        toast.error(`${what} — ${extractApiError(failed[0].reason, '잠시 후 다시 시도해 주세요.')}`);
      }
      // WD-367: 다른 곳에서 지운 위젯(404)이 섞였으면 서버 목록으로 맞춰 그 위젯을 빼 둔다 — 그대로 두면 「완료」가 같은 이유로 끝없이 실패했다
      if (failed.some((r) => isNotFoundError(r.reason))) await syncEditingWithServer();
      return;
    }

    // 편집이 끝나므로 저장을 기다리는 사이 RGL 메아리로 바뀌었을 수 있는 출발 배치·타이머도 정리한다(WD-823)
    resetKeyboardLayoutFlight();
    // 「저장하는 중」 안내가 남으면 다음 편집에서 안내 영역이 그 문구로 다시 읽힌다(WD-823 #1090 리뷰) — 성공으로 끝낼 때 비운다
    setLayoutAnnouncement('');
    setEditingWidgets(null);
    setIsEditing(false);
  }, [dashboard, editingWidgets, updateWidgetMutation, queryClient, syncEditingWithServer, resetKeyboardLayoutFlight, applyKeyboardKeys, setSaving]);

  /** 충돌 창 「다시 불러오기」(WD-2001) — 최신 배치를 화면·기준으로 삼고 편집은 이어 간다 */
  const handleReloadLatest = async () => {
    if (!dashboard) return;
    setIsReloading(true);
    try {
      const latest = await fetchLatest(
        dashboardDetailKey(dashboard.id),
        dashboardDetailQueryOptions(dashboard.id).queryFn,
      );
      // 그사이 충돌 창이 닫혔다
      if (!latest) return;
      resetEditSession(latest.widgets);
      setLayoutConflict(false);
    } catch (error) {
      handleApiError(error, '최신 내용을 불러오지 못했습니다.');
    } finally {
      setIsReloading(false);
    }
  };

  /**
   * 편집 모드에서 「완료」 전에 바꾼 배치가 있는지(WD-323). 배치·크기는 완료를 눌러야 서버에 가므로, 이 값이 참인 채로 다른 화면으로 가면
   * 변경이 사라진다 — 다른 편집 화면처럼 이탈 확인을 띄운다. 위젯 추가·삭제는 즉시 서버에 반영되므로 세지 않는다.
   * 기준(편집을 시작한 때의 좌표)과 로컬 lg 배치를 「완료」와 같은 규칙으로 비교한다(WD-2001) — react-grid-layout 이 마운트 때 같은 값으로 onLayoutChange 를 부르므로 「호출 여부」로는 판단할 수 없다.
   */
  const layoutDirty = useMemo(() => {
    if (!isEditing || !editingWidgets || !dashboard) return false;
    const items = (localLayouts.lg as LayoutItem[] | undefined) ?? [];
    return itemsToSave(editingWidgets, items, dashboard.widgets).length > 0;
  }, [isEditing, editingWidgets, dashboard, localLayouts]);
  const { dialog: unsavedChangesDialog, requestNavigate } = useUnsavedChangesGuard(layoutDirty);

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  // 대시보드가 없으면 주소는 그대로 두고 화면 안 안내 + 「목록으로」를 보인다 — 데이터셋·사용자·역할 상세와 같은 공용 안내로
  // 그려 안내 문구가 제목(h1)으로 스크린리더에 잡히게 한다 (WD-581).
  // 404 만 「찾을 수 없음」, 그 밖의 조회 실패는 사유와 「다시 시도」가 있는 화면으로 구분한다 (WD-1228)
  // 오류 없이 데이터가 없으면(잘못된 id 로 조회를 하지 않음) 「찾을 수 없음」이다
  if (!dashboard) {
    return (
      <ResourceEntryFailure
        icon={LayoutDashboard}
        noun="대시보드"
        notFoundMessage="대시보드를 찾을 수 없습니다."
        query={dashboardResult}
        notFound={!isDashboardError}
        onBackToList={() => navigate('/analytics/dashboards')}
      />
    );
  }

  // 편집 중에는 로컬 editingWidgets를 렌더링 소스로 사용하고,
  // 비편집 중에는 서버 원본 dashboard.widgets를 사용한다.
  const displayWidgets = editingWidgets ?? dashboard.widgets;
  // 차트 추가 다이얼로그가 이미 추가된 차트를 「추가됨」으로 보이게 넘기는 집합 — handleAddWidget 의 중복 검사와 같은 기준(현재 화면의 위젯)이다.
  const addedChartIds = new Set(displayWidgets.map((w) => w.chartId));

  const lgItems = (localLayouts.lg as LayoutItem[] | undefined) ?? widgetsToLayoutItems(displayWidgets);
  const currentLayouts: ResponsiveLayouts = { ...localLayouts, lg: lgItems };

  // 위젯 0개 빈 상태의 안내 문구 — 남의 대시보드는 편집을 권하지 않고(WD-196), 편집 중에는 이미 하는 일 대신 「차트 추가」를 가리킨다(WD-1360)
  const emptyHint = !canEdit
    ? '작성자가 아직 차트를 추가하지 않았습니다.'
    : isEditing
      ? '「차트 추가」로 차트를 넣어 보세요.'
      : '「편집」을 눌러 차트를 추가하세요.';

  return (
    // 인쇄(WD-424): 화면 높이에 맞춘 h-full·flex 를 풀어 위젯 격자 전체가 종이에 이어서 찍히게 한다
    <div ref={containerRef} className="flex flex-col h-full min-h-0 bg-background print:block print:h-auto">
      {/* 탭 제목에 서버에서 불러온 저장된 이름을 붙인다 (WD-534) */}
      <DetailPageTitle name={dashboard.name} />
      {/* Toolbar — 인쇄에서는 이름·설명·인쇄 시각만 남기고 「←」·배지·조작 버튼은 숨긴다(WD-424) */}
      {/* 좁은 화면에서는 버튼 묶음이 다음 줄로 내려가 이름이 읽히고 「완료」·「편집 취소」가 화면 밖으로 밀리지 않는다(WD-321) */}
      {/* data-testid: 빈 상태에도 같은 이름 「편집」 버튼이 있어 E2E 가 툴바 쪽만 집게 한다(WD-1360 리뷰 후속) */}
      <div data-testid="dashboard-toolbar" className="flex flex-wrap items-center gap-2 px-4 py-2 border-b shrink-0 bg-background">
        <Button
          variant="ghost"
          size="icon"
          // 아이콘만 있는 버튼이라 이름을 붙인다 — 쿼리 편집기·차트 빌더와 같은 문구 (WD-401)
          aria-label="목록으로 돌아가기"
          title="목록으로 돌아가기"
          // 화면 안 「←」도 미저장 배치 확인을 거친다(WD-323) — navigate 직접 호출은 가드를 우회한다
          onClick={() => requestNavigate('/analytics/dashboards')}
          className="h-8 w-8 print:hidden"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </Button>

        <div className="flex-1 min-w-40">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {/* 인쇄에서는 말줄임 없이 이름 전체를 줄바꿈해 보인다(WD-424) — 종이에서는 title 툴팁을 볼 수 없다 */}
            <h1 className="text-lg font-semibold truncate min-w-0 print:whitespace-normal" title={dashboard.name}>
              {dashboard.name}
            </h1>
            {dashboard.isShared && (
              <Badge variant="secondary" className="text-xs shrink-0 print:hidden">공유</Badge>
            )}
            {dashboard.autoRefreshSeconds && (
              <Badge variant="outline" className="text-xs gap-1 shrink-0 print:hidden">
                <RefreshCw className="h-2.5 w-2.5" />
                {dashboard.autoRefreshSeconds}초
              </Badge>
            )}
            {/* 남이 공유한 대시보드 — 편집 버튼 대신 읽기 전용임을 알린다(WD-196). 누가 공유했는지 함께 보여 줘 「왜 못 고치는지」를 바로 알게 한다. */}
            {!canEdit && (
              <Badge
                variant="outline"
                className="text-xs gap-1 shrink-0 print:hidden"
                title={`${dashboard.createdByName}님이 공유한 대시보드입니다. 작성자만 고칠 수 있습니다.`}
                data-testid="dashboard-readonly-badge"
              >
                <Eye className="h-2.5 w-2.5" />
                보기 전용
              </Badge>
            )}
          </div>
          {dashboard.description && (
            // 말줄임된 설명을 마우스 올리면 전체로 볼 수 있게 title 부여(WD-1003)
            <p className="text-xs text-muted-foreground truncate" title={dashboard.description}>{dashboard.description}</p>
          )}
          <PrintTimestamp />
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1.5 ml-auto print:hidden">
          {/* 공유 (#99, #522) — 현재 URL을 클립보드에 복사하여 협업 시 빠른 링크 공유 지원.
              clipboard API 미지원 환경에서는 텍스트 영역 fallback.
              단, 백엔드(AnalyticsDashboardRepository.findById)는 소유자이거나
              isShared=true인 경우만 조회를 허용하므로, 비공개 대시보드에서는
              링크를 복사해도 받는 사람이 열 수 없다 — 이를 사용자에게 명확히 안내한다. */}
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              if (!dashboard.isShared) {
                toast.error(
                  // WD-1537: 「공개 대시보드」 스위치는 목록 행의 「설정」 다이얼로그에 있으므로 그 위치를 정확히 안내
                  '이 대시보드는 비공개입니다. 다른 사용자와 공유하려면 목록의 「설정」에서 「공개 대시보드」를 먼저 켜세요.',
                );
                return;
              }
              const url = window.location.href;
              try {
                await navigator.clipboard.writeText(url);
                toast.success('대시보드 링크가 복사되었습니다.');
              } catch {
                // clipboard 미지원/거부 시 사용자에게 URL을 직접 보여줌
                toast.error(`복사 실패. URL: ${url}`);
              }
            }}
            title={dashboard.isShared ? '공유 링크 복사' : '비공개 대시보드 (공유 링크 복사 불가)'}
            className="h-8"
            aria-label="공유 링크 복사"
          >
            <Share2 className="h-3.5 w-3.5" />
          </Button>

          {/* PDF 내보내기 (#99) — window.print()로 브라우저 인쇄 다이얼로그를 띄워
              "PDF로 저장" 옵션을 사용자가 선택하도록 한다. 별도 라이브러리 없이
              가장 가벼운 1차 구현. 추후 puppeteer 기반 server-side 렌더링 추천.
              내보내기 불가 위젯이 있으면 숨긴다(S4 UI 수준 차단 — 브라우저 인쇄 자체는 막을 수 없다). */}
          {pdfExportAllowed && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => window.print()}
              title="PDF로 내보내기 (인쇄 다이얼로그)"
              className="h-8"
              aria-label="PDF로 내보내기"
            >
              <Download className="h-3.5 w-3.5" />
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleRefreshAll()}
            title="새로고침"
            className="h-8"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>

          {/* 편집 중에는 전체화면을 막는다 — 전체화면 안에서는 편집 대화상자가 보이지 않는다(WD-329) */}
          {!isEditing && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void toggleFullscreen()}
              title={isFullscreen ? '전체화면 종료' : '전체화면'}
              className="h-8"
            >
              {isFullscreen ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </Button>
          )}

          {/* 편집 진입·차트 추가·완료·취소는 작성자에게만 보인다(WD-196) */}
          {!canEdit ? null : isEditing ? (
            // contents: 배치는 그대로 두고 초점을 옮길 영역만 만든다(WD-1978). 초점이 옮겨 온 버튼이 누르고 있는 Enter 에 다시 실행되지 않게 반복을 버린다
            <div
              ref={(el) => {
                editRegionRef.current = el;
              }}
              className="contents"
            >
              <Button
                size="sm"
                variant="outline"
                onClick={() => setAddWidgetOpen(true)}
                onKeyDown={ignoreEnterRepeat}
                className="h-8"
                disabled={savingLayout}
              >
                <Plus className="h-3.5 w-3.5" />
                차트 추가
              </Button>
              {/* 완료: 로컬 변경사항(삭제·레이아웃)을 서버에 일괄 반영 */}
              {/* 저장 중 잠금은 aria-disabled — disabled 는 초점을 body 로 떨어뜨려 저장 실패 뒤에도 돌아오지 않는다(WD-1978) */}
              <PendingButton
                ref={doneButtonRef}
                size="sm"
                pending={savingLayout}
                onClick={() => void handleSaveEdit()}
                onKeyDown={ignoreEnterRepeat}
                className="h-8"
              >
                <Check className="h-3.5 w-3.5" />
                완료
              </PendingButton>
              {/* 취소: 로컬 변경사항을 버리고 원래 상태로 복원. 저장 중에는 잠근다 — 늦게 끝난 저장이 새 편집을 닫지 않게(WD-823) */}
              <Button
                size="sm"
                variant="ghost"
                onClick={handleCancelEdit}
                onKeyDown={ignoreEnterRepeat}
                className="h-8"
                title="편집 취소"
                disabled={savingLayout}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          ) : (
            <Button
              ref={editButtonRef}
              size="sm"
              variant="outline"
              onClick={handleStartEdit}
              onKeyDown={ignoreEnterRepeat}
              className="h-8"
            >
              <Pencil className="h-3.5 w-3.5" />
              편집
            </Button>
          )}
        </div>
      </div>

      {/* Grid — 편집 중에는 로컬 displayWidgets로 렌더링하여 즉시 UI 반영 */}
      {/* 인쇄(WD-424): 스크롤 상자를 풀어 화면 밖 위젯까지 모두 찍히게 한다 */}
      <div className="flex-1 overflow-auto p-3 print:overflow-visible">
        {displayWidgets.length === 0 ? (
          <div data-testid="dashboard-empty-state" className="flex flex-col items-center justify-center gap-4 py-20 text-center">
            <LayoutDashboard className="h-12 w-12 text-muted-foreground" />
            <div>
              <p className="text-muted-foreground font-medium">위젯이 없습니다.</p>
              <p className="text-sm text-muted-foreground mt-1">{emptyHint}</p>
            </div>
            {canEdit && !isEditing && (
              <Button variant="outline" onClick={handleStartEdit} onKeyDown={ignoreEnterRepeat}>
                <Pencil className="h-4 w-4" />
                편집
              </Button>
            )}
          </div>
        ) : (
          <GridArea
            widgets={displayWidgets}
            isEditing={isEditing}
            layouts={currentLayouts}
            onLayoutChange={handleLayoutChange}
            onRemove={handleRemoveWidget}
            onKeyboardLayout={handleKeyboardLayout}
            onInteractionStart={handleInteractionStart}
            onInteractionEnd={handleInteractionEnd}
            locked={savingLayout}
            autoRefreshSeconds={dashboard.autoRefreshSeconds}
          />
        )}
        {/* 키보드 배치 조작 결과 안내(WD-324) — 보이지 않고 화면 읽기 프로그램만 읽는다 */}
        <div role="status" aria-live="polite" className="sr-only" data-testid="dashboard-layout-announcement">
          {isEditing ? layoutAnnouncement : ''}
        </div>
      </div>

      {unsavedChangesDialog}

      {/* 다른 곳에서 같은 위젯의 배치를 먼저 바꿨다(WD-2001) */}
      <EditConflictDialog
        open={layoutConflict}
        onOpenChange={setLayoutConflict}
        resourceLabel="위젯 배치"
        onReload={handleReloadLatest}
        onOverwrite={() => handleSaveEdit(true)}
        pending={savingLayout || isReloading}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (doneButtonRef.current ?? editButtonRef.current)?.focus();
        }}
      />

      <AddWidgetDialog
        open={addWidgetOpen}
        onOpenChange={setAddWidgetOpen}
        onAdd={handleAddWidget}
        isPending={addWidgetMutation.isPending}
        addedChartIds={addedChartIds}
      />

      {/* 위젯 삭제 확인 다이얼로그 — 실수 삭제 방지 */}
      <AlertDialog
        open={removeConfirmOpen}
        onOpenChange={setRemoveConfirmOpen}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>위젯 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              {/* 이름이 없는 위젯은 빈 「」 대신 「이 위젯」으로 부른다(WD-1994) */}
              {removeTarget?.title ? `「${removeTarget.title}」 위젯` : '이 위젯'}을 삭제하시겠습니까? 삭제 즉시 서버에 반영되며 되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => void handleConfirmDelete()}
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
