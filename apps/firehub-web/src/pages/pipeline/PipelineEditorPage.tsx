import { useQueryClient } from '@tanstack/react-query';
import { Ban, Clock, Code, Database, GitBranch, Globe, History, Link, TriangleAlert, User } from 'lucide-react';
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo,useRef, useState } from 'react';
import { Link as RouterLink, useNavigate,useParams } from 'react-router-dom';
import { toast } from 'sonner';

import { EditConflictDialog } from '@/components/EditConflictDialog';
import { Breadcrumb } from '@/components/layout/Breadcrumb';
import { DetailPageTitle } from '@/components/PageTitleSync';
import { PendingButton } from '@/components/PendingButton';
import { DurationText } from '@/components/pipeline/DurationText';
import { ResourceEntryFailure } from '@/components/ResourceEntryFailure';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { InlineBanner } from '@/components/ui/inline-banner';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SimplePagination } from '@/components/ui/simple-pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent,TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAllDatasets } from '@/hooks/queries/useDatasets';
import { useInvalidateListsOnEntryNotFound } from '@/hooks/queries/useInvalidateListsOnEntryNotFound';
import { PIPELINE_LIST_KEY, useCancelExecution, useCancellingExecutionIds, useExecutePipeline, useExecution, useExecutions,usePipeline, usePipelinePermissions } from '@/hooks/queries/usePipelines';
import { useRefetchErrorToast } from '@/hooks/queries/useRefetchErrorToast';
import { IntegerDraftContext, integerDraftStepPrefix, useIntegerDrafts } from '@/hooks/useIntegerDrafts';
import { useRemovedItemFocus } from '@/hooks/useRemovedItemFocus';
import { useTabFocusGuard } from '@/hooks/useTabFocusGuard';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { extractApiError, handleApiError, isGoneError, isNotFoundError } from '@/lib/api-error';
import { focusFirstInvalidInteger } from '@/lib/focus-invalid-integer';
import { isFocusLost } from '@/lib/focus-lost';
import { formatDate, getStatusBadgeVariant, getStatusLabel, parseUtcDate } from '@/lib/formatters';
import { ignoreEnterRepeat } from '@/lib/ignoreEnterRepeat';
import { parseRouteId } from '@/lib/route-id';
import { rowClickProps } from '@/lib/row-click';
import type { PipelineExecutionResponse } from '@/types/pipeline';

import { CancelExecutionDialog } from './components/CancelExecutionDialog';
import { EditorHeader } from './components/EditorHeader';
import { ExecutionStatusLine } from './components/ExecutionStatusLine';
import { ExecutionStepPanel } from './components/ExecutionStepPanel';
import { type InsertFocusOutcome, PipelineCanvas } from './components/PipelineCanvas';
import { preloadScriptEditor } from './components/script-editor-loader';
import { StaleExecutionBanner } from './components/StaleExecutionBanner';
import StepConfigPanel from './components/StepConfigPanel';
import TriggerTab from './components/TriggerTab';
import { type EditorAction, usePipelineEditor } from './hooks/usePipelineEditor';
import { isPipelineNameBlank } from './hooks/usePipelineValidation';
import { usePipelineWithRunOutputs } from './hooks/usePipelineWithRunOutputs';
import { getExecutionCancelState } from './utils/execution-cancel';

/**
 * 다른 파이프라인으로 옮기면 본문을 다시 마운트해 앞 파이프라인의 편집 상태·늦은 응답을 이어받지 않는다(WD-1746).
 * 키는 파이프라인 조각(id)만 본다 — 같은 파이프라인의 실행 상세(execId)를 오갈 때는 입력이 남아야 한다.
 */
export default function PipelineEditorPage() {
  const { id } = useParams<{ id: string }>();
  // 보던 탭은 편집 내용이 아니라 보기 위치라 다시 마운트해도 이어 간다 — 실행 이력을 보다 옮기면 새 파이프라인의 실행 이력(WD-884)
  const [lastTab, setLastTab] = useState('overview');
  return <PipelineEditorPageContent key={id ?? 'new'} initialTab={lastTab} onTabChange={setLastTab} />;
}

function PipelineEditorPageContent({
  initialTab,
  onTabChange,
}: {
  initialTab: string;
  onTabChange: (tab: string) => void;
}) {
  const { id, execId } = useParams<{ id: string; execId: string }>();
  // id가 'abc'처럼 숫자로 변환 불가능한 경우 — Number()가 NaN을 반환하면
  // NaN은 falsy라서 pipelineId가 있는 것으로 쓰이는 모든 조건(isEditing, headingText,
  // `{pipelineId && (...)}` 등)이 "신규 생성"으로 잘못 분류되고, `NaN && expr`는
  // false가 아니라 NaN 자체를 반환해 React가 리터럴 "NaN" 텍스트를 그대로 렌더링한다
  // (#544). #543/#545와 동일 원인 클래스라 같은 isInvalidId 플래그로 분리한다.
  // 공백(`%20`)·`0` 은 `Number()` 가 0 이라 `Number.isFinite` 를 통과했고, 0 이 falsy 라 「새 파이프라인」 화면이 열려
  // 저장하면 새 파이프라인이 생겼다(WD-568). 실행 id 와 같은 parseRouteId 로 읽어 숫자만·양의 정수만 받는다.
  // id 파라미터가 없는 `/pipelines/new` 는 undefined 라 그대로 새로 만들기다.
  const parsedPipelineId = parseRouteId(id);
  const isInvalidId = parsedPipelineId === null;
  const pipelineId = parsedPipelineId ?? undefined;
  // 실행 id 도 같은 이유로 엄격하게 읽는다(WD-434) — NaN 이면 아래 렌더 중 상태 조정의 `NaN !== NaN` 이 늘 참이라
  // 매 렌더 setState 로 무한 렌더가 되어 앱 전체가 오류 화면이 됐다. 숫자가 아니면 없는 실행 id 와 같게 안내한다.
  const parsedExecutionId = parseRouteId(execId);
  const isInvalidExecutionId = parsedExecutionId === null;
  const executionId = parsedExecutionId ?? undefined;

  const navigate = useNavigate();

  // 조회/편집 모드: 신규 생성은 항상 편집, 기존 파이프라인은 조회 모드에서 시작
  const [isEditing, setIsEditing] = useState(!pipelineId);
  const readOnly = !!executionId || !isEditing;

  // 미저장 변경사항 취소 확인 다이얼로그 표시 여부 (#132)
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);

  // 실행 상세 진입 시 실행 이력 탭, 그 외에는 앞에서 보던 탭(새 파이프라인은 탭이 없으므로 개요)
  const [activeTab, setActiveTab] = useState(executionId ? 'executions' : pipelineId ? initialTab : 'overview');
  // 토스트가 되돌린 초점이 탭을 고르지 않게 한다 (WD-1902)
  const guardTab = useTabFocusGuard(() => activeTab);
  useEffect(() => {
    onTabChange(activeTab);
  }, [activeTab, onTabChange]);

  // 실행 취소 확인 창의 대상 실행 id(WD-153) — null 이면 닫힘. 상세 헤더·실행 이력 행이 같은 창을 쓴다.
  // (미저장 변경 취소 확인 showCancelConfirm 과는 별개다.)
  const [cancelTargetExecId, setCancelTargetExecId] = useState<number | null>(null);

  // 실행 상세 진입 시 수정 모드 해제 (render-time state adjustment)
  const [prevExecutionId, setPrevExecutionId] = useState(executionId);
  if (prevExecutionId !== executionId) {
    setPrevExecutionId(executionId);
    // 앞 화면에서 연 취소 확인 창은 닫는다 — 남으면 다른 화면에서 앞 실행을 취소하게 된다(WD-2020)
    setCancelTargetExecId(null);
    if (executionId) {
      setIsEditing(false);
      setActiveTab('executions');
    }
  }

  const {
    state,
    dispatch,
    save,
    overwrite,
    reloadLatest,
    editConflict,
    dismissEditConflict,
    loadFromApi,
    beginEdit,
    cancelEdit,
    isSaving,
    saveError,
  } = usePipelineEditor(pipelineId);
  // 저장 요청이 도는 동안 편집을 막는다 — 저장은 누른 순간의 상태를 보내고 응답 뒤 MARK_SAVED 가
  // 그 사이 편집까지 저장됨으로 표시해, 재조회가 그 편집을 조용히 지웠다(WD-953).
  // 캔버스·설정 패널은 기존 readOnly 경로를 그대로 쓴다.
  const editLocked = readOnly || isSaving;
  // 저장 중 잠금(disabled)이 걸리면 포커스가 있던 칸·저장 버튼이 포커스를 잃는다. 저장이 실패·충돌로 끝나 잠금이 풀려도
  // 포커스가 body 에 남아 키보드 사용자가 처음부터 다시 Tab 해야 하므로, 잠그기 직전 포커스를 기억했다가 풀릴 때 되돌린다(WD-953).
  const focusBeforeSaveRef = useRef<HTMLElement | null>(null);
  // 저장 시작 때 활성 요소가 body 면(macOS Safari·Firefox 는 버튼 클릭이 포커스를 주지 않는다) 대신 복원할 저장 버튼 ref
  const saveButtonRef = useRef<HTMLButtonElement | null>(null);
  // 실패로 끝난 저장이 복원을 기다리는 중인지 — 복원(또는 포기)하면 false 로 되돌려, 이후 성공 직후의 잠금 해제 렌더에서 복원하지 않게 한다
  const restorePendingRef = useRef(false);
  // 충돌 창(409)이 떴을 때 기억해 둔 복원 대상 — 창이 닫힌 뒤 Radix FocusScope 가 포커스를 body 로 되돌리므로 창의 onCloseAutoFocus 가 이 칸으로 옮긴다
  const conflictTargetRef = useRef<HTMLElement | null>(null);
  // 저장 중 handleSave 가 다시 불려도 기억한 포커스를 덮어쓰지 않도록 막는 즉시 반영 플래그(state 는 다음 렌더에야 바뀐다)
  const saveInFlightRef = useRef(false);
  // 실패가 일어날 때마다 올려 아래 effect 를 깨우는 트리거 값 — 가드는 restorePendingRef 가 맡는다
  const [focusRestoreSeq, setFocusRestoreSeq] = useState(0);
  /** 기억한 포커스·복원 대기를 모두 지운다 — 성공(보기 모드 전환)·포기 때 이후 렌더에서 복원하지 않게 한다 */
  const clearFocusRestore = () => {
    clearPendingRestore();
    conflictTargetRef.current = null;
  };
  /**
   * 복원 대기(restorePendingRef·focusBeforeSaveRef)만 지운다 — conflictTargetRef 는 남긴다(WD-992).
   * 충돌 창은 퇴장 애니메이션이 끝난 뒤에야 onCloseAutoFocus 를 부르는데, 그 전에 effect 가 대상을 지우면 복원이 사라진다.
   */
  const clearPendingRestore = () => {
    focusBeforeSaveRef.current = null;
    restorePendingRef.current = false;
  };
  /** 실패로 끝난 저장·덮어쓰기가 잠금 해제 뒤 복원을 시도하도록 effect 를 깨운다 */
  const requestFocusRestore = () => {
    restorePendingRef.current = true;
    setFocusRestoreSeq((n) => n + 1);
  };
  /** 포커스를 되돌려도 되는 대상인지 — 아직 화면에 있고 잠기지 않았어야 한다 */
  const isRestorable = (el: HTMLElement | null): el is HTMLElement =>
    !!el && el.isConnected && !(el as HTMLInputElement).disabled;
  // 성공(보기 모드로 전환)이면 복원하지 않아 기존 동작을 유지하고, 실패·충돌일 때만 복원한다.
  // 검증 실패는 StepConfigPanel 이 잠금 해제 뒤 첫 오류 칸으로 포커스를 옮기므로(오류가 남아 있는 동안) 덮어쓰지 않는다.
  useEffect(() => {
    // 충돌 창이 뜨면 대상을 창의 onCloseAutoFocus 용으로 따로 기억한다(저장 중에도 기억해 둘 수 있게 가드보다 먼저 한다)
    if (editConflict) {
      conflictTargetRef.current = focusBeforeSaveRef.current ?? conflictTargetRef.current;
      return;
    }
    if (!restorePendingRef.current || isSaving) return;
    // 충돌 창을 거친 저장이면 창이 닫힐 때 onCloseAutoFocus 가 복원한다 — 대상(conflictTargetRef)은 그쪽이 읽고 지우도록 남기고
    // 여기서는 복원 대기만 끝낸다(WD-992: 창 퇴장 애니메이션 전에 대상을 지우면 Radix 기본 복귀(body)로 끝났다)
    if (conflictTargetRef.current) {
      clearPendingRestore();
      return;
    }
    const target = focusBeforeSaveRef.current;
    // 대상이 없거나 포기(보기 모드·검증 오류 등)면 대기를 지운다 — 이후 렌더에서 복원하지 않게
    if (!target || readOnly || state.focusRequest || state.validationErrors.length > 0) {
      clearPendingRestore();
      return;
    }
    // 다음 프레임에 복원하되, 그 사이 사용자가 포커스를 옮겼거나 대상이 사라졌으면 하지 않는다.
    // 대기 해제는 프레임 안에서 한다 — 의존값이 바뀌어 cleanup 이 프레임을 취소하면 ref 가 그대로 남아 다음 실행이 다시 시도한다(WD-992)
    const frame = requestAnimationFrame(() => {
      // 잠금이 풀린 렌더와 이 프레임 사이에 새 저장이 시작됐으면(handleSave 가 focusBeforeSaveRef 를 새로 씀)
      // 그 저장의 기억을 지우지도, 포커스를 옮기지도 않는다 — 앞 프레임이 새 저장의 복원 정보를 지우던 경합을 막는다(WD-992 리뷰)
      if (saveInFlightRef.current || focusBeforeSaveRef.current !== target) return;
      clearPendingRestore();
      // 사용자가 옮기지 않은 「잃은 포커스」(body·건너뛰기 뒤 본문 main — WD-980)일 때만 복원한다
      if (!isRestorable(target) || !isFocusLost()) return;
      target.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 실패 트리거·잠금·충돌 창 상태가 바뀔 때만 복원을 시도한다. readOnly·state.focusRequest·state.validationErrors 는 그 시점의 값만 필요하고(바뀔 때마다 복원하면 사용자 포커스를 빼앗는다) 복원 여부 판단용으로만 읽는다
  }, [focusRestoreSeq, isSaving, editConflict]);
  /** 충돌 창이 닫힌 뒤 포커스를 저장 전 칸으로 옮긴다 — Radix 의 기본 복귀(body)를 막고 사용자가 옮긴 포커스는 존중한다 */
  const handleConflictCloseAutoFocus = (event: Event) => {
    const target = conflictTargetRef.current;
    conflictTargetRef.current = null;
    if (!isRestorable(target) || readOnly) return;
    const active = document.activeElement;
    const content = event.target instanceof HTMLElement ? event.target : null;
    // 포커스가 잃은 상태(body·본문 main — WD-980)이거나 사라질 창 안에 있을 때만 — 그 밖(탭·링크 등)이면 사용자가 옮긴 것이다
    if (!isFocusLost(active) && !(content && content.contains(active))) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
  };
  // 편집 충돌 창의 「다시 불러오기」 진행 중 — 저장 중(isSaving)과 함께 창의 버튼을 막는다
  const [isReloading, setIsReloading] = useState(false);

  // 조회 결과 전체 — 조회 실패 화면(ResourceEntryFailure)이 오류·재조회 진행·실패 시각을 함께 쓴다 (WD-1228)
  const pipelineResult = usePipeline(pipelineId!);
  // isError: 존재하지 않는 파이프라인 ID(404 등) 접근 시 에러 상태를 감지한다.
  const {
    data: pipelineData,
    isLoading: pipelineLoading,
    isError: pipelineError,
    isLoadingError: isPipelineLoadingError,
    error: pipelineFetchError,
  } = pipelineResult;
  // 이미 불러온 파이프라인의 재조회 실패는 편집기를 두고 토스트로만 알린다 (WD-1233)
  useRefetchErrorToast(pipelineResult, '파이프라인 정보를 불러오지 못했습니다.');
  useInvalidateListsOnEntryNotFound({ isLoadingError: isPipelineLoadingError, error: pipelineFetchError }, PIPELINE_LIST_KEY);
  const {
    data: executionData,
    isLoadingError: isExecutionLoadingError,
    isRefetchError: isExecutionRefetchError,
    error: executionFetchError,
    refetch: refetchExecution,
  } = useExecution(pipelineId!, executionId!);
  // 상세를 보여 줄 수 없는 경우만 — 첫 조회 실패(없는 실행 ID 등)와 보는 중의 404(삭제)·403(권한 회수).
  // 이미 읽은 상세의 재조회가 잠깐 실패한 것(5xx·연결 오류)은 화면을 두고 폴링에 맡기며, 상세 위 배너(StaleExecutionBanner)로 알린다 (WD-2037)
  const executionUnavailable = isExecutionLoadingError || isGoneError(executionFetchError);
  // 실행 상세 패널용 정의 — 실행이 도는 중에 만들어진 출력 데이터셋도 바로 나온다 (WD-1957)
  const executionPipeline = usePipelineWithRunOutputs(pipelineData, executionData);
  const executeMutation = useExecutePipeline(pipelineId!);
  // 개요에서 「실행」한 라이브 실행(WD-1549) — 성공 응답의 data.id 로만 채운다(요청 실패 때는 줄이 생기지 않는다).
  // 라우트의 executionId(실행 상세)와는 다른 쿼리 키라 두 조회가 섞이지 않고, 닫기 버튼이 null 로 지우면 폴링도 멈춘다.
  const [liveExecId, setLiveExecId] = useState<number | null>(null);
  const liveExecution = useExecution(pipelineId ?? 0, liveExecId ?? 0);
  const cancelExecutionMutation = useCancelExecution(pipelineId!);
  // 「취소 중…」은 요청한 실행에만 보인다 — 상세 머리글·이력 행 모두 이 목록으로 판정한다(WD-2020)
  const cancellingExecutionIds = useCancellingExecutionIds();
  // 화면 제목 — 실행이 끝나 「실행 취소」 버튼이 사라질 때 초점을 받는다(WD-1980)
  const headingRef = useRef<HTMLHeadingElement>(null);
  // 취소 확인 창을 연 자리(누른 버튼과, 실행 이력에서 열었으면 그 행) — 실행 id 가 바뀌면 버린다(WD-2020)
  const cancelOriginRef = useRef<{ button: HTMLElement; row: HTMLTableRowElement | null } | null>(null);
  useLayoutEffect(() => {
    cancelOriginRef.current = null;
  }, [executionId]);
  /** 누른 자리를 기억하고 취소 확인 창을 연다 — 상세 머리글과 실행 이력 행이 함께 쓴다 */
  const openCancelDialog = (targetExecId: number, button: HTMLElement) => {
    cancelOriginRef.current = { button, row: button.closest('tr') };
    setCancelTargetExecId(targetExecId);
  };
  /**
   * 취소 확인 창이 닫힐 때 초점을 직접 돌려준다: 누른 버튼 → (실행이 끝나 버튼이 사라졌으면) 그 행의 번호 링크 → 화면 제목(WD-2020).
   * 공용 초점 복원에 맡기지 않는 까닭: macOS Safari 는 마우스로 누른 버튼 대신 탭 패널에 초점을 줘, 공용 복원이 그 패널로 되돌린다.
   * 실행 id 가 바뀌어 닫힌 창은 곧바로 새 화면 제목으로 보낸다 — 상세를 읽는 동안 남아 있는 앞 화면의 버튼으로 돌아가면
   * 그 버튼이 사라질 때 초점이 body 로 떨어진다.
   */
  const handleCancelDialogCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    const origin = cancelOriginRef.current;
    const rowLink = origin?.row?.isConnected ? origin.row.querySelector('a') : null;
    const target = origin?.button.isConnected ? origin.button : (rowLink ?? headingRef.current);
    // 공용 복원처럼 스크롤하지 않는다 — 가로로 밀어 둔 표가 번호 링크 쪽으로 튀지 않게
    target?.focus({ preventScroll: true });
  };
  // 서버 목록 상한(100)을 넘어도 전부 보이도록 전 페이지를 모은다 (#732)
  const { data: allDatasets } = useAllDatasets();
  // 실행 이력 탭의 현재 페이지(WD-532) — 이력을 한 번에 다 받지 않고 페이지로 나눠 받는다.
  // 다른 파이프라인으로 옮기면 본문이 다시 마운트돼 첫 페이지부터 본다(WD-884 리뷰 후속, WD-1746).
  const [executionPage, setExecutionPage] = useState(0);
  // 실행 목록이 화면에 보이는지(WD-1194) — 실행 이력 탭이고 실행 상세(DAG·스텝 패널)가 아닐 때만 다시 읽는다.
  const isExecutionListVisible = activeTab === 'executions' && !executionId;
  const {
    data: executionPageData,
    isPlaceholderData: isExecutionPlaceholder,
    isError: isExecutionsError,
    error: executionsError,
    refetch: refetchExecutions,
  } = useExecutions(pipelineId ?? 0, executionPage, { watching: isExecutionListVisible });
  const executions = executionPageData?.content;
  // 첫 페이지 응답이 와서 비어 있음이 확인됐는지(WD-884) — 로딩 중·조회 실패·빈 뒤쪽 페이지는 기록 유무를 모르므로
  // 빈 상태의 「첫 실행」 안내를 이때만 보인다.
  // WD-884 리뷰 후속: 같은 파이프라인의 다른 페이지로 옮기는 동안 남는 이전 페이지 데이터(placeholder)는 이 페이지가 비었다는
  // 확인이 아니므로 제외한다. 다른 파이프라인의 placeholder 는 useExecutions 가 이미 끊는다.
  const isConfirmedEmpty =
    executionPage === 0 && !isExecutionPlaceholder && executionPageData?.content.length === 0;
  // 404 는 다시 받아도 같다(파이프라인이 삭제됨) — 트리거 탭(WD-244)처럼 서버 문구를 보이고 다시 시도는 두지 않는다.
  const executionsNotFound = isNotFoundError(executionsError);
  // 조회 실패(500/404 등)는 「기록 없음」이 아니다 — 데이터가 없고 에러일 때 오류 안내를 보인다(WD-884 리뷰 후속).
  // 404 는 받은 목록이 있어도 안내로 바꾼다 — 재조회가 멈춰(WD-1194 리뷰 후속) 지워진 파이프라인의 옛 행(RUNNING 포함)이 그대로 남지 않게.
  // 페이지 이동 중 새 페이지 요청이 실패하면 쿼리가 오류 상태가 되어 placeholder(옛 페이지 행)가 사라지므로(`!executionPageData`) 옛 행 위 배너 대신 전체 오류 화면이 보인다(WD-1203 리뷰) — 별도 placeholder 조건은 두지 않는다.
  const showExecutionsError =
    isExecutionsError && (!executionPageData || executionsNotFound);
  // 받은 목록이 있는데 갱신만 실패(500 등)한 경우 — 옛 행을 그대로 두되 최신이 아닐 수 있음을 표 위 배너로 알린다(WD-1203).
  // 오류 뒤에는 폴링이 30초 주기로 느려지므로(RUNNING 행이 한동안 「실행 중」으로 남음) 사용자가 직접 다시 받을 길도 함께 둔다. 빈 목록이어도 같은 조건으로 보인다. 404 는 위 안내 분기가 맡는다.
  // 배너는 InlineBanner 기본 role=status(지속 안내는 polite)를 그대로 쓴다. 빈 목록·표 두 분기에서 같은 조건으로 재사용한다.
  // 실행 상세 뷰(executionId && executionData)에서는 목록이 보이지 않으므로 띄우지 않는다.
  // 「다시 시도」는 사용자가 누른 재시도 중에만 끈다 — 백그라운드 재조회(30초 주기) 중에 꺼지면 눌러도 반응이 없어 보인다(WD-1203 리뷰 후속).
  const [isRetryingExecutions, setIsRetryingExecutions] = useState(false);
  const retryExecutions = useCallback(() => {
    setIsRetryingExecutions(true);
    void refetchExecutions().finally(() => setIsRetryingExecutions(false));
  }, [refetchExecutions]);
  const staleExecutionsBanner = isExecutionsError && !showExecutionsError && !(executionId && executionData) ? (
    <InlineBanner
      variant="warning"
      className="m-2"
      icon={<TriangleAlert />}
      actions={
        <Button variant="outline" size="sm" disabled={isRetryingExecutions} onClick={retryExecutions}>
          다시 시도
        </Button>
      }
    >
      목록을 새로 받지 못했습니다. 표시된 실행 상태가 최신이 아닐 수 있습니다.
    </InlineBanner>
  ) : null;
  const executionsErrorFallback = executionsNotFound
    ? '파이프라인을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'
    : '실행 이력을 불러오지 못했습니다.';
  // 보던 페이지가 사라지면(보존 기간 정리로 이력이 줄어든 경우 등) 마지막 페이지로 옮긴다 — 빈 페이지에 머물면 「실행 기록이
  // 없습니다」만 보이고 페이지 나눔도 사라져 앞 페이지로 돌아갈 수 없다.
  // 다른 페이지의 캐시는 이력이 줄기 전 값이라(기본 staleTime 30초 동안 다시 받지 않는다) 이력 쿼리를 무효화해 새로 받게 한다.
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!executionPageData || executionPage === 0 || executionPageData.content.length > 0) return;
    queryClient.invalidateQueries({ queryKey: ['pipelines', pipelineId ?? 0, 'executions'] });
    setExecutionPage(Math.max(0, executionPageData.totalPages - 1));
  }, [executionPageData, executionPage, pipelineId, queryClient, setExecutionPage]);
  // 실행 이력 행의 「실행 취소」는 pipeline:execute 가 있을 때만 보인다(WD-219) — 헤더 버튼과 같은 기준.
  // 트리거 추가 안내는 트리거를 쓸 수 있는 사용자(trigger:write — 트리거 탭 「새 트리거」와 같은 기준)에게만 보인다(WD-884 리뷰 후속).
  const { canExecutePipeline, canWriteTrigger } = usePipelinePermissions();
  // 빈 상태 안내(WD-884) — 실행 권한이 없으면 헤더의 「실행」 버튼이 숨겨지므로(WD-219) 그 버튼을 가리키는 문구 대신 기록이 쌓이는 때를
  // 안내하고, 트리거 쓰기 권한이 있을 때만 트리거 추가를 덧붙인다(WD-884 리뷰 후속).
  const runHint = canExecutePipeline
    ? `상단의 「실행」 버튼으로 첫 실행을 시작할 수 있습니다.${canWriteTrigger ? ' 트리거를 추가하면 자동으로 실행됩니다.' : ''}`
    : '실행 권한이 있는 사용자가 실행하거나 트리거가 실행하면 이곳에 기록이 쌓입니다.';

  /** 실행 상세를 보여 줄 수 없거나(executionUnavailable) id 가 틀리면 toast 알림 후 파이프라인 페이지로 리다이렉트 — ApiConnectionDetailPage와 동일 패턴 */
  useEffect(() => {
    // 파이프라인 id 부터 틀리면 아래 「파이프라인을 찾을 수 없습니다」가 맡는다(돌아갈 파이프라인이 없다)
    if (pipelineId === undefined || (!executionUnavailable && !isInvalidExecutionId)) return;
    // 숫자가 아닌 id 는 마운트 즉시 알린다 — 개발 모드 StrictMode 의 이중 실행에도 토스트가 하나만 남게 id 를 준다
    toast.error('실행 정보를 불러오는 데 실패했습니다.', { id: 'pipeline-execution-not-found' });
    // 볼 수 없는 실행 주소를 기록에 남기지 않는다 — 남으면 뒤로 가기가 그 주소로 돌아가 다시 내보내져 앞 화면으로 나가지 못한다(WD-2037 리뷰 후속)
    navigate(`/pipelines/${pipelineId}`, { replace: true });
  }, [executionUnavailable, isInvalidExecutionId, navigate, pipelineId]);

  // 서버 상세를 받을 때마다(최초 로드 + 저장/실행 완료 후 재조회) 편집기에 반영한다 (#742).
  // 미저장 변경이 있으면 화면은 그대로 두고 취소 기준만 갱신한다(usePipelineEditor.loadFromApi 참고).
  // 같은 응답 객체를 다시 반영하지 않도록 마지막으로 반영한 참조를 기억한다 — react-query 는 내용이
  // 같으면 같은 참조를 돌려주므로(structural sharing) 실제로 바뀐 재조회만 반영된다.
  const appliedDataRef = useRef<typeof pipelineData>(undefined);
  // 첫 반영(상세를 편집기 상태로 옮김)이 끝났는지. dagre 자동 배치는 이 반영이 아니라 캔버스가 크기를 알릴 때 리듀서에서 돈다(WD-1969) — 미룬 사이에 빈 편집기 상태가 「스텝 없음」으로 비치지 않게 막는 용도(WD-1293)
  const [firstDetailApplied, setFirstDetailApplied] = useState(false);
  // 미룬 첫 반영이 던진 오류 — 타이머 콜백의 throw 는 오류 경계에 닿지 않아 스켈레톤이 영영 남으므로 상태에 담아 렌더에서 다시 던진다
  const [firstApplyError, setFirstApplyError] = useState<{ error: unknown } | null>(null);
  useEffect(() => {
    if (!pipelineData || appliedDataRef.current === pipelineData) return;
    const isFirstApply = appliedDataRef.current === undefined;
    appliedDataRef.current = pipelineData;
    if (!isFirstApply) {
      // 재조회(저장·실행 뒤, 「다시 불러오기」)는 지금처럼 바로 반영한다 — 편집 충돌 흐름이 동기 반영에 기대고 있다
      loadFromApi(pipelineData);
      return;
    }
    // 첫 반영만 다음 작업으로 미룬다 — 조회 응답·셸 그리기와 상세 반영(이어지는 캔버스 크기 측정·dagre 배치, WD-1969)이
    // 한 작업에 묶여 진입 긴 작업이 되던 것을 둘로 나눈다(WD-1293).
    // StrictMode 의 effect 이중 실행에서는 cleanup 이 첫 타이머를 지우므로, 되살리려면 기록한 참조를 되돌려 둘째 실행이 다시 예약하게 한다.
    let fired = false;
    const timer = setTimeout(() => {
      fired = true;
      try {
        loadFromApi(pipelineData);
        setFirstDetailApplied(true);
      } catch (error) {
        // 예전엔 effect 안에서 던져 오류 경계가 받았다 — 같은 화면이 나오도록 렌더 중에 다시 던진다(아래)
        setFirstApplyError({ error });
      }
    }, 0);
    return () => {
      clearTimeout(timer);
      // 이미 반영한 뒤의 cleanup 은 기록을 건드리지 않는다 — 지우면 다음 재조회가 「첫 반영」으로 오인돼 미뤄진다
      if (!fired) appliedDataRef.current = undefined;
    };
  }, [pipelineData, loadFromApi]);
  // 미룬 첫 반영이 실패하면 렌더에서 던져 기존 오류 경계가 오류 화면을 보여 주게 한다
  if (firstApplyError) throw firstApplyError.error;

  /**
   * 「스텝 추가」 뒤 새 스텝 이름 입력으로 포커스 옮기기(WD-545, WCAG 2.4.3).
   * 빈 상태의 「스텝 추가」 버튼은 스텝이 생기면 사라져 키보드 포커스가 <body> 로 떨어지고, 툴바 버튼도 포커스가 버튼에 남아
   * 키보드·스크린리더 사용자가 새 스텝을 찾아가야 했다. 추가 액션(ADD_STEP·ADD_STEP_AFTER·INSERT_STEP_BETWEEN — 셋 다 새 스텝을
   * 선택한다)을 보낼 때만 "한 번만" 표시를 켜 두고, 그 선택이 그려진 뒤의 effect 에서 이름 입력에 포커스를 준다.
   * 카드 클릭 선택(SELECT_STEP)·첫 로드·서버 재조회·실행 상세(읽기 전용 캔버스는 원래 dispatch 를 받는다)는 표시를 켜지 않으므로 포커스를 뺏지 않는다.
   *
   * WD-666: 표시는 「추가를 보낸 그때 있던 스텝 id 묶음」이다. 리듀서가 추가를 무시하면(지워진 원본·대상을 가리킨 옛 콜백) 새 스텝이 없어
   * 예전 불리언 표시는 선택이 바뀔 때까지 남았고, 나중의 카드 클릭이 이름 입력으로 포커스를 뺏었다. 이제 표시를 켠 뒤 처음 스텝·선택이
   * 바뀌는 커밋에서 표시를 무조건 지우고, 선택된 스텝이 그 묶음에 없을 때(= 실제로 새로 생긴 스텝)만 포커스를 준다.
   *
   * WD-672: 추가가 혼자 무시되면 리듀서가 같은 상태를 돌려줘 다시 그려지지 않고, 표시를 지울 effect 도 돌지 않았다 — 표시가 남아 있다가
   * 나중의 서버 재조회(그때는 tempId 가 새로 만들어졌다 — WD-2005 부터는 같은 스텝의 tempId 를 지킨다)를 새 스텝으로 오인해 포커스를 뺏었다. 그래서 추가를
   * 보낼 때 요청 번호(state)도 함께 올려, 추가가 반영됐든 무시됐든 그 커밋에서 effect 가 반드시 돌아 표시를 소비·제거하게 한다.
   * 「그때 있던 스텝」 묶음도 추가를 보낼 때만 만든다 — 예전처럼 매 커밋(이름 입력 한 글자마다)마다 Set 을 새로 만들지 않는다.
   */
  const pendingNameFocusRef = useRef<ReadonlySet<string> | null>(null);
  /** 추가 요청 번호 — 값 자체는 쓰지 않고, 무시된 추가에도 다시 그려져 아래 effect 가 돌게 하는 용도다 */
  const [addRequestSeq, setAddRequestSeq] = useState(0);
  /** 마지막 커밋의 스텝 배열 참조(복사 없음) — 추가를 보낼 때 이것으로 「그때 있던 스텝」 묶음을 만든다 */
  const committedStepsRef = useRef(state.steps);
  // WD-674: 레이아웃 effect 로 갱신한다. 일반 effect 는 그리기 뒤로 미뤄질 수 있어(서버 재조회처럼 비긴급 갱신의 커밋), 그 사이 들어온
  // 클릭이 「스텝 추가」를 보내면 옛 스텝 묶음을 읽어 방금 바뀐 id 를 새 스텝으로 오인할 수 있었다. 레이아웃 effect 는 커밋과 같은 동기
  // 구간에서 돌아 어떤 이벤트 처리기보다 먼저 끝난다. 렌더 중 ref 대입은 react-hooks/refs 규칙이 막고(버려진 렌더 값이 남을 수 있음),
  // 디스패치 콜백이 state.steps 를 캡처하면 붙잡힌 옛 콜백(지워진 스텝 — 아래 E2E)이 옛 묶음을 쓰므로 둘 다 쓰지 않는다.
  useLayoutEffect(() => {
    committedStepsRef.current = state.steps;
  }, [state.steps]);
  const stepNameInputRef = useRef<HTMLInputElement>(null);
  // 패널이 자기 ref(WD-560)와 함께 이 콜백으로 이름 입력을 넘겨준다 — 객체 ref 를 prop 으로 넘기면 패널이 고칠 수 없다
  const setStepNameInput = useCallback((el: HTMLInputElement | null) => {
    stepNameInputRef.current = el;
  }, []);
  // 캔버스가 키보드 「스텝 삽입」의 초점(새 노드)을 아직 쥐고 있는가(WD-1374) — 쥐고 있는 동안 아래 이름 입력 초점 효과는
  // 초점을 건드리지 않고 기다린다. 효과가 돌 때의 activeElement 를 보고 가르면 「+」 가 사라져 새 노드가 그려지기 전의 초점(body)과
  // 구별되지 않아, 지연 패널이 먼저 따라잡을 때 이름 입력이 초점을 받았다가 다음 프레임에 캔버스 체인이 노드로 다시 옮기는 깜빡임이 생긴다.
  // 그래서 추가가 어떻게 시작됐는지(표지)와 캔버스의 「초점 예약이 끝났다」 알림(handleInsertFocusSettled)으로 가른다.
  const canvasHoldsFocusRef = useRef(false);
  // 추가를 보낸 순간 초점이 있던 요소(WD-2019) — 지연 패널이 늦게 따라잡는 사이 사용자가 초점을 옮겼으면 이름 입력이 뺏지 않는다.
  // 이름 입력은 초점이 이 요소에 그대로 있거나 갈 곳을 잃었을 때만 가져온다(PipelineCanvas 의 PendingNodeFocus.origin 과 같은 규칙).
  // null 이면(캔버스가 포기하고 넘긴 경우 — WD-1374) 초점을 잃었을 때만 옮긴다.
  const nameFocusOriginRef = useRef<Element | null>(null);
  const editorDispatch = useCallback(
    (action: EditorAction) => {
      if (action.type === 'ADD_STEP' || action.type === 'ADD_STEP_AFTER' || action.type === 'INSERT_STEP_BETWEEN') {
        pendingNameFocusRef.current = new Set(committedStepsRef.current.map((s) => s.tempId));
        canvasHoldsFocusRef.current = action.type === 'INSERT_STEP_BETWEEN' && action.payload.fromKeyboard === true;
        // dispatch 전에 읽어야 한다 — 그려진 뒤에는 누른 버튼이 사라져 초점이 body 로 떨어질 수 있다
        nameFocusOriginRef.current = document.activeElement;
        setAddRequestSeq((n) => n + 1);
      }
      dispatch(action);
    },
    [dispatch],
  );
  // 캔버스의 삽입 초점 예약이 끝났다는 알림(WD-1374) — 노드에 초점이 갔거나(focused) 사용자가 옮겼으면(moved) 이름 입력이 할 일은 없다.
  // 캔버스가 끝내 못 옮겼고(gaveUp) 초점이 여전히 갈 곳을 잃은 상태면 키보드 사용자가 자리를 잃지 않게 이름 입력으로 돌린다 —
  // 이름 입력 초점 효과를 다시 돌려(요청 번호 증가) 패널이 따라잡았으면 바로, 아직이면 따라잡는 커밋에서 옮기게 한다.
  const handleInsertFocusSettled = useCallback((outcome: InsertFocusOutcome) => {
    if (!canvasHoldsFocusRef.current) return;
    canvasHoldsFocusRef.current = false;
    if (outcome === 'gaveUp' && isFocusLost()) {
      // 캔버스가 노드로 옮기려던 초점이라 추가 때의 자리는 비교하지 않고, 잃었을 때만 이름 입력으로 옮긴다
      nameFocusOriginRef.current = null;
      setAddRequestSeq((n) => n + 1);
    } else {
      pendingNameFocusRef.current = null;
    }
  }, []);
  // 설정 패널이 따라가는 선택 id(WD-1292) — 캔버스 강조는 state.selectedStepId 로 즉시 커밋하고, 큰 패널은 이 지연 값으로
  // 뒤따르는(중단 가능한) 렌더에서 그린다. 둘이 다르면 패널은 아직 이전 스텝을 보여주는 중이다.
  // 선택 해제(null)는 지연하지 않는다 — 닫기·삭제 뒤 초점 복귀(focusWhenLost)는 닫기 버튼이 같은 커밋에서 사라져
  // 초점이 body 로 떨어진다는 전제라, 지연하면 inert 가 된 옛 패널의 버튼이 남아 복귀가 일어나지 않는다. 개요 패널은 가벼워 지연 이득도 없다.
  const deferredStepId = useDeferredValue(state.selectedStepId);
  // WD-1373: 직전에 커밋된 패널이 개요였는가. 선택 해제 직후 다른 스텝을 고르면 지연 값(deferredStepId)이
  // 아직 해제 전의 옛 스텝 id 를 들고 있어, 그대로 쓰면 옛 스텝 설정이 잠깐 비친다.
  // 개요에서 넘어오는 중이면 지연 값이 선택값을 따라잡기 전까지 개요(null)를 유지한다.
  const panelShownOverviewRef = useRef(true);
  const panelStepId =
    state.selectedStepId === null
      ? null
      : panelShownOverviewRef.current && deferredStepId !== state.selectedStepId
        ? null
        : deferredStepId;
  // 커밋마다 "지금 패널이 개요인가"를 기록한다 (렌더 중에는 쓰지 않고 레이아웃 이펙트에서 갱신).
  useLayoutEffect(() => {
    panelShownOverviewRef.current = panelStepId === null;
  });
  const panelPending = panelStepId !== state.selectedStepId;
  // 패널이 지연 id 로 커밋된 뒤에야 새 스텝의 이름 입력이 DOM 에 있다 — 부모 effect 는 자식(StepConfigPanel) 커밋 뒤에 돌므로
  // 패널이 따라잡은 커밋(panelStepId === state.selectedStepId)에서 포커스하면 시간 추측(setTimeout) 없이 맞는 입력을 잡는다.
  // 따라잡기 전(지연 중)에는 표시를 지우지 않고 기다린다: 지우면 옛 스텝의 이름 칸에 포커스하거나 포커스를 놓친다(WD-1292).
  // 좁은 화면에서 패널은 캔버스 아래에 쌓이므로 preventScroll 을 쓰지 않는다: 입력이 화면 밖이면 브라우저가 보이는 곳까지만 스크롤해 준다.
  useEffect(() => {
    const knownBeforeAdd = pendingNameFocusRef.current;
    if (!knownBeforeAdd) return;
    // 패널이 아직 지연 id 를 그리는 중이면 표시를 남기고 다음 커밋(따라잡은 커밋)에서 다시 판정한다
    if (panelPending) return;
    // 키보드 「스텝 삽입」은 캔버스가 새 노드로 초점을 옮기는데(WD-1034), 지연 패널(WD-1292)이 늦게 따라잡으면
    // 이 효과가 그 사이에 이름 입력으로 초점을 뺏었다(WD-1374). 캔버스가 초점을 쥐고 있는 동안에는 표시를 남긴 채 기다린다 —
    // 캔버스가 끝나면 handleInsertFocusSettled 가 표시를 지우거나(노드에 초점이 갔음·사용자가 옮김), 끝내 못 옮겼을 때만 이 효과를 다시 돌린다.
    // 툴바·「다음 스텝 추가」·마우스 「+」 경로는 쥐는 쪽이 없어, 사용자가 그 사이 초점을 옮기지 않았으면(아래 userMoved) 이름 입력으로 간다.
    if (canvasHoldsFocusRef.current) return;
    // 추가가 반영됐든 무시됐든 한 번만 쓴다 — 남겨 두면 나중 선택 변경이 포커스를 뺏는다
    pendingNameFocusRef.current = null;
    const origin = nameFocusOriginRef.current;
    nameFocusOriginRef.current = null;
    const selected = state.selectedStepId;
    // 패널이 따라오는 사이 사용자가 초점을 다른 곳으로 옮겼으면 그대로 둔다(WD-2019)
    const userMoved = document.activeElement !== origin && !isFocusLost();
    if (selected && !knownBeforeAdd.has(selected) && !userMoved) {
      stepNameInputRef.current?.focus();
    }
  }, [addRequestSeq, panelPending, state.selectedStepId]);

  // 편집기 데이터가 준비되면 한가한 때 ScriptEditor(CodeMirror) 청크를 미리 받는다 — 처음 스크립트 스텝을 고를 때
  // 청크 로딩을 기다리며 느려지는 것을 막는다(WD-1292). 실패는 무시한다(고를 때 lazy 가 다시 시도한다).
  const editorDataReady = !pipelineId || firstDetailApplied;
  useEffect(() => {
    if (!editorDataReady) return;
    const preload = () => {
      preloadScriptEditor().catch(() => {});
    };
    if (typeof requestIdleCallback === 'function') {
      const handle = requestIdleCallback(preload);
      return () => cancelIdleCallback(handle);
    }
    const timer = setTimeout(preload, 1);
    return () => clearTimeout(timer);
  }, [editorDataReady]);

  // 미저장 변경사항(dirty) 이탈 가드 (#550) — 브라우저 새로고침/닫기(beforeunload)뿐 아니라
  // 사이드바 SPA 링크 클릭·뒤로가기(popstate)도 가로채 확인 다이얼로그를 띄운다.
  // 기존엔 beforeunload만 등록해 SPA 내부 이동 시 dirty 상태가 무경고로 유실됐다(이슈 #86과 동일 결함).
  const { dialog: unsavedChangesDialog } = useUnsavedChangesGuard(state.isDirty);

  // 스텝 설정 숫자 칸의 무효 원문(표기 오류·하한 미만)을 편집기가 맡아 둔다 — 마지막 올바른 값이 말없이 저장되지 않게 저장을 막는다 (WD-906 후속).
  // 칸이 들고 있으면 다른 스텝 클릭·고급 설정 접기·탭 전환으로 칸이 언마운트될 때 무효가 풀려 옛 값이 저장됐다(반려 지적).
  const {
    drafts: integerDrafts,
    store: integerDraftStore,
    clear: clearIntegerDrafts,
    reveal: revealIntegerDrafts,
    revealSeq: integerRevealSeq,
  } = useIntegerDrafts();
  // 무효 원문이 맡겨진 스텝들 — 지금 있는 스텝이고 그 스텝의 지금 종류 칸인 것만 센다.
  // 그래서 스텝을 지우면(또는 종류를 바꾸면) 그 스텝의 무효는 저장을 막지 않는다.
  const invalidIntegerStepIds = useMemo(() => {
    const ids = new Set<string>();
    if (integerDrafts.size === 0) return ids;
    const keys = [...integerDrafts.keys()];
    for (const s of state.steps) {
      const prefix = `${integerDraftStepPrefix(s)}/`;
      if (keys.some((k) => k.startsWith(prefix))) ids.add(s.tempId);
    }
    return ids;
  }, [integerDrafts, state.steps]);
  // 진행 중인 reveal 이 가리키는 스텝 — 재시도 중 사용자가 다른 스텝을 고르면 아래 effect 가 이 값과 비교해 멈춘다
  const integerRevealTargetRef = useRef<string | null>(null);
  /**
   * 숫자 칸 오류가 있으면 이유를 알리고 오류 칸을 다시 보여 준 뒤 true(저장 중단).
   * 오류 칸이 지금 화면에 없을 수 있으므로(다른 스텝 선택·절 접힘·다른 탭) 개요 탭으로 돌아가 그 스텝을 고르고 절을 펴 달라고 요청한다.
   * 초점 이동은 칸이 그려진 뒤 아래 effect 가 맡는다.
   */
  const blockedByInvalidInteger = () => {
    if (invalidIntegerStepIds.size === 0) return false;
    toast.error('스텝 설정의 숫자 칸 오류를 고친 뒤 저장하세요.', { id: 'pipeline-integer-invalid' });
    // 지금 고른 스텝에 오류가 있으면 그 스텝을, 아니면 캔버스 순서상 첫 오류 스텝을 보인다
    const target =
      state.selectedStepId && invalidIntegerStepIds.has(state.selectedStepId)
        ? state.selectedStepId
        : state.steps.find((s) => invalidIntegerStepIds.has(s.tempId))?.tempId;
    setActiveTab('overview');
    if (target && target !== state.selectedStepId) dispatch({ type: 'SELECT_STEP', payload: { tempId: target } });
    // reveal 이 가리키는 스텝을 적어 둔다 — 재시도 중 사용자가 다른 스텝을 고르면 effect 가 이 값과 달라진 선택을 보고 멈춘다
    integerRevealTargetRef.current = target ?? state.selectedStepId;
    revealIntegerDrafts();
    return true;
  };
  // reveal 요청이 그려진 뒤(스텝 패널·펴진 절이 커밋된 뒤) 첫 오류 칸으로 초점을 옮긴다. 부모 effect 는 자식 커밋 뒤에 돈다.
  // 다른 탭(트리거·실행 이력)에서 저장해 개요 탭이 새로 마운트될 때는 칸이 그 커밋보다 늦게 그려질 수 있어
  // (탭 패널·지연 로드 스텝 설정), 칸이 나타날 때까지 몇 프레임 더 시도한다.
  // 오류 스텝으로 선택을 옮긴 reveal 은 패널이 지연 렌더로 그 스텝을 그린 뒤에야 칸이 생긴다 — 저사양에서 지연이 30프레임을 넘으면
  // 시도가 먼저 바닥나 칸에 초점이 가지 않으므로, 패널이 따라잡은 뒤부터 센다. 끝낸(성공·포기) 요청은 다시 시도하지 않는다(WD-1292).
  const handledIntegerRevealSeqRef = useRef(0);
  useEffect(() => {
    if (integerRevealSeq === 0 || integerRevealSeq === handledIntegerRevealSeqRef.current) return;
    // 사용자가 reveal 대상이 아닌 다른 스텝을 골랐으면 그 요청은 끝낸 것으로 친다 — 새 스텝 칸으로 초점이 뺏기지 않게.
    // 선택이 비는 경우(패널 닫기 등)는 다른 스텝을 고른 것이 아니라 끊지 않는다 — 칸이 없으면 30번 시도 뒤 스스로 그만둔다.
    const revealTarget = integerRevealTargetRef.current;
    if (revealTarget && state.selectedStepId && state.selectedStepId !== revealTarget) {
      handledIntegerRevealSeqRef.current = integerRevealSeq;
      return;
    }
    if (panelPending) return;
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      if (focusFirstInvalidInteger() || ++tries >= 30) {
        handledIntegerRevealSeqRef.current = integerRevealSeq;
        return;
      }
      frame = requestAnimationFrame(attempt);
    };
    attempt();
    return () => cancelAnimationFrame(frame);
  }, [integerRevealSeq, panelPending, state.selectedStepId]);

  // 패널 안에 초점이 있는 채로 선택이 (검증 실패 등으로) 코드에서 바뀌면, 지연 중 inert 가 된 패널이 초점을 body 로 떨어뜨린다.
  // 그렇게 잃은 초점은 패널이 새 스텝을 그린 뒤 그 스텝 이름 칸으로 돌려준다 — 키보드 사용자가 자리를 잃지 않게(WD-1292, WCAG 2.4.3).
  // 오류 칸 포커스(focusRequest)는 자식 effect 가 먼저 돌아 초점이 잡히므로 isFocusLost 가 거짓이라 덮어쓰지 않는다.
  const panelFocusDroppedRef = useRef(false);
  const panelRegionRef = useRef<HTMLDivElement>(null);
  // 패널 영역 안에서 마지막으로 초점을 받은 요소를 추적한다 — Firefox·WebKit 은 inert 전환 때 blur 를 내지 않을 수 있어 blur 에만 기대지 않는다.
  // 불리언이 아니라 요소를 쥐는 까닭: 초점 받은 요소가 언마운트되면(패널 닫기·스텝 삭제) blur 없이 사라지므로, isConnected 로 낡은 값을 가린다.
  const lastPanelFocusRef = useRef<HTMLElement | null>(null);
  const handlePanelRegionBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    // 지연 중의 갈 곳 없는 blur(relatedTarget 없음)는 inert 가 만든 것일 수 있어 "안에 있었음"을 유지한다.
    // 그 밖의 blur(다른 곳을 누름·지연 아님)는 사용자가 초점을 옮긴 것이다.
    if (panelPending && event.relatedTarget === null) return;
    lastPanelFocusRef.current = null;
  };
  // 지연이 켜지는 순간(inert 적용 커밋) 초점이 패널 안이었는지 확정한다 — 이미 body 로 떨어졌어도 추적한 요소로 안다.
  // 추적한 요소가 아직 문서에 붙어 패널 안에 있고 초점이 갈 곳을 잃었을 때만 inert 가 떨어뜨린 것으로 본다.
  useLayoutEffect(() => {
    if (!panelPending) return;
    const region = panelRegionRef.current;
    const active = document.activeElement;
    const last = lastPanelFocusRef.current;
    const activeInside = !!active && !!region?.contains(active);
    const droppedByInert = !!last && last.isConnected && !!region?.contains(last) && isFocusLost();
    panelFocusDroppedRef.current = activeInside || droppedByInert;
  }, [panelPending]);
  useEffect(() => {
    if (panelPending || !panelFocusDroppedRef.current) return;
    panelFocusDroppedRef.current = false;
    // 추적 값도 비운다 — 복구하지 않은 채 남으면 다음 지연에서 낡은 값이 초점을 뺏을 수 있다
    lastPanelFocusRef.current = null;
    if (!isFocusLost()) return;
    stepNameInputRef.current?.focus({ preventScroll: true });
  }, [panelPending]);

  /** 저장하고 성공 여부를 돌려준다 — 「저장 후 실행」이 실패·무시된 저장 뒤에 실행하지 않도록 호출측이 결과를 본다 */
  const handleSave = async (): Promise<boolean> => {
    // 저장이 이미 도는 중이면 무시한다 — 기억한 포커스를 덮어쓰거나 복원 트리거를 올리지 않게 맨 앞에서 돌아간다
    if (saveInFlightRef.current || isSaving) return false;
    if (blockedByInvalidInteger()) return false;
    saveInFlightRef.current = true;
    try {
      // 잠금(disabled)이 걸리면 브라우저가 포커스를 body 로 옮기므로, 저장을 시작하는 이 시점에 포커스를 기억한다.
      // 포커스를 잃은 상태면(body — Safari·Firefox 맥은 버튼 클릭이 포커스를 주지 않는다 — 또는 건너뛰기 뒤 본문 main, WD-980) 저장 버튼을 대신 기억한다.
      const active = document.activeElement;
      focusBeforeSaveRef.current =
        active instanceof HTMLElement && !isFocusLost(active) ? active : saveButtonRef.current;
      conflictTargetRef.current = null;
      const ok = await save();
      if (ok) {
        clearFocusRestore();
        setIsEditing(false);
      } else {
        requestFocusRestore();
      }
      return ok;
    } finally {
      saveInFlightRef.current = false;
    }
  };

  /** 편집 충돌(WD-353) — 「내 변경으로 덮어쓰기」: 기준 버전 없이 다시 저장하고, 성공하면 보기 모드로 돌아간다 */
  const handleOverwrite = async () => {
    if (blockedByInvalidInteger()) return;
    const ok = await overwrite();
    if (ok) {
      clearFocusRestore();
      setIsEditing(false);
    } else {
      // 덮어쓰기도 실패하면 처음 저장을 시작한 칸으로 포커스를 되돌린다(기억해 둔 칸이 남아 있을 때만 동작)
      requestFocusRestore();
    }
  };

  /** 편집 충돌(WD-353) — 「다시 불러오기」: 최신 내용으로 바꾸고 내 변경을 버린다. 편집 모드는 유지해 이어 고칠 수 있게 한다 */
  const handleReloadLatest = async () => {
    setIsReloading(true);
    try {
      // 조회 중 충돌 창을 닫아 버려졌으면(false) 입력 중인 원문도 그대로 둔다(WD-1740)
      if (!(await reloadLatest())) return;
      // 내 변경을 버렸으므로 맡겨 둔 숫자 칸 무효 원문도 버린다 (WD-906 후속)
      clearIntegerDrafts();
    } catch (error) {
      handleApiError(error, '최신 내용을 불러오지 못했습니다.');
      // 지워진 대상은 다시 불러올 것도 덮어쓸 것도 없으니 충돌 창을 닫는다(WD-2063) — 입력은 화면에 남는다
      if (isNotFoundError(error)) dismissEditConflict();
    } finally {
      setIsReloading(false);
    }
  };

  /**
   * 취소 버튼 핸들러 (#132).
   * 미저장 변경사항(isDirty)이 있을 경우 AlertDialog로 확인 후 취소.
   * 변경사항이 없으면 즉시 편집 모드 종료.
   */
  const handleCancelEdit = () => {
    if (state.isDirty) {
      setShowCancelConfirm(true);
    } else {
      cancelEdit();
      clearIntegerDrafts();
      setIsEditing(false);
    }
  };

  /** 미저장 변경사항 폐기 확정 — AlertDialog "변경사항 취소" 버튼 핸들러 */
  const handleConfirmCancel = () => {
    setShowCancelConfirm(false);
    cancelEdit();
    // 편집을 버렸으므로 맡겨 둔 숫자 칸 무효 원문도 버린다 (WD-906 후속)
    clearIntegerDrafts();
    setIsEditing(false);
  };

  /**
   * 수동 실행 요청이 진행 중인지 표시하는 플래그(WD-208) — 「실행」·「재실행」·「저장 후 실행」이 함께 쓴다.
   * 버튼 잠금(PendingButton 의 aria-disabled, mutation isPending)은 다시 그려진 뒤에야 반영돼, 더블클릭의 두 번째 클릭이
   * 그 전에 들어오면 같은 초에 수동 실행이 2건 생기고 APPEND 출력 행이 두 배가 됐다. ref 는 클릭 즉시 바뀌므로
   * 요청이 끝날 때(성공·실패 모두)까지 들어온 클릭을 무시할 수 있다.
   */
  const executeInFlightRef = useRef(false);

  const handleExecute = async () => {
    // 이미 실행 요청을 보내는 중이면 무시한다(더블클릭 중복 실행 방지, WD-208).
    if (executeInFlightRef.current) return;
    executeInFlightRef.current = true;
    try {
      const res = await executeMutation.mutateAsync();
      // 개요 상태 줄은 성공 응답의 id 로만 뜬다 — 실패(403 등) 분기에서는 세팅하지 않아 줄이 생기지 않는다(WD-1549)
      setLiveExecId(res.data.id);
      toast.success('파이프라인 실행이 시작되었습니다.');
    } catch (error) {
      // 서버가 보낸 사유(비활성 파이프라인·보안 등급 403 등)를 그대로 보여 준다(WD-110).
      // 예전엔 사유를 버리고 고정 문구만 띄워 왜 실패했는지 알 수 없었다. 사유가 없을 때만 고정 문구를 쓴다.
      handleApiError(error, '파이프라인 실행에 실패했습니다.');
    } finally {
      executeInFlightRef.current = false;
    }
  };

  /**
   * 실행 상세에서 "재실행" 버튼 핸들러 (이슈 #84).
   * 같은 파이프라인을 지금 저장된 정의로 다시 실행한다 — 실행 이력에 정의 스냅샷이 없어 그때 설정을 재현하지는 않는다(WD-418).
   * 새 실행이 시작되면 응답의 새 execution id로 이동하여 진행 상황을 볼 수 있게 한다.
   */
  const handleRerun = async () => {
    // 「실행」과 같은 플래그로 진행 중 재클릭을 무시한다 — 더블클릭하면 새 실행이 2건 생기던 결함(WD-208).
    if (executeInFlightRef.current) return;
    executeInFlightRef.current = true;
    const startedAt = window.location.pathname;
    try {
      const res = await executeMutation.mutateAsync();
      const newExecId = res.data.id;
      toast.success('현재 설정으로 파이프라인을 다시 실행했습니다.');
      // 떠난 뒤 온 응답은 토스트만 남긴다 — 지금 보는 화면(다른 파이프라인, 같은 파이프라인의 개요·다른 실행)을 끌고 가지 않는다(WD-1746)
      if (window.location.pathname !== startedAt) return;
      navigate(`/pipelines/${pipelineId}/executions/${newExecId}`);
    } catch (error) {
      // 실행 버튼과 같은 이유로 서버 사유를 보여 준다(WD-110).
      handleApiError(error, '재실행에 실패했습니다.');
    } finally {
      executeInFlightRef.current = false;
    }
  };

  /**
   * 실행 취소 확정(WD-153) — 확인 창에서 「실행 취소」를 눌렀을 때만 호출된다.
   * 202 CANCELLED(대기 중이라 즉시 취소)와 RUNNING(요청 기록, 진행 중 작업이 끝나면 멈춤)을 다른 문구로 알린다 —
   * RUNNING 은 화면 상태가 바로 바뀌지 않으므로 "곧 멈춘다"는 것을 알려야 사용자가 다시 누르지 않는다.
   * 409(이미 끝난 실행) 등의 실패 사유는 useCancelExecution 이 알린다.
   */
  const handleConfirmCancelExecution = async () => {
    const targetId = cancelTargetExecId;
    setCancelTargetExecId(null);
    if (targetId === null) return;
    try {
      const res = await cancelExecutionMutation.mutateAsync(targetId);
      if (res.status === 'CANCELLED') {
        toast.success('실행을 취소했습니다.');
      } else {
        toast.success('취소를 요청했습니다. 진행 중인 작업이 끝나는 대로 멈춥니다.');
      }
    } catch {
      // 실패 안내는 useCancelExecution 의 onError 가 이미 했다
    }
  };

  /** 종료 상태(FAILED/COMPLETED/CANCELLED)에서만 재실행 버튼 노출 — RUNNING/PENDING은 진행 중이므로 제외 */
  /**
   * 이 실행 뒤에 파이프라인이 수정됐는지 — 파이프라인 수정 시각이 실행 생성 시각보다 뒤면 참이다. 두 곳에서 쓴다.
   * 재실행(WD-418)은 지금 저장된 정의로 돌기 때문에 「그때 설정을 재현하지 않는다」고 먼저 확인받고,
   * 실행 스텝 패널(WD-1957)은 결과 데이터셋이 지금 설정의 것이라고 알린다.
   */
  const definitionChangedSinceRun =
    !!executionData &&
    !!executionPipeline?.updatedAt &&
    parseUtcDate(executionPipeline.updatedAt).getTime() > parseUtcDate(executionData.createdAt).getTime();
  const canRerun =
    !!executionData &&
    (executionData.status === 'FAILED' ||
      executionData.status === 'COMPLETED' ||
      executionData.status === 'CANCELLED');

  const datasetOptions = useMemo(
    () =>
      allDatasets?.map((d) => ({
        id: d.id,
        name: d.name,
        tableName: d.tableName,
        // 출력 선택 목록이 자동 생성 임시 데이터셋(TEMP)을 거르는 데 쓴다(WD-224) — 입력 목록·숨김 판정은 전체 목록 그대로.
        originType: d.originType,
      })) ?? [],
    [allDatasets],
  );

  // 실행 상세 패널에 넘길 선택 스텝 — 이름(헤더 표시)과 서버 id(실행 기록 조회 키, WD-108)를 함께 넘긴다
  const selectedEditorStep = state.selectedStepId
    ? state.steps.find((s) => s.tempId === state.selectedStepId)
    : undefined;

  // 패널 memo 가 선택 변경 렌더를 건너뛰려면 참조가 안정적이어야 한다 — 매 렌더 새 객체를 만들지 않는다(WD-1292)
  const pipelineInfo = useMemo(
    () =>
      pipelineData
        ? {
            createdBy: pipelineData.createdBy,
            createdAt: pipelineData.createdAt,
            updatedBy: pipelineData.updatedBy,
            updatedAt: pipelineData.updatedAt,
          }
        : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 표시에 쓰는 네 필드가 바뀔 때만 새로 만든다(pipelineData 전체 참조는 재조회마다 바뀐다)
    [pipelineData?.createdBy, pipelineData?.createdAt, pipelineData?.updatedBy, pipelineData?.updatedAt],
  );

  // 기존 파이프라인 ID가 있으나 로딩 중인 경우: 스켈레톤 표시
  // 첫 상세 반영이 끝나기 전(미룬 한 틱)에도 같은 스켈레톤을 둔다 — 빈 편집기가 「스텝 없음」으로 깜빡이지 않게(WD-1293)
  if (pipelineId && (pipelineLoading || (pipelineData && !firstDetailApplied))) {
    return (
      <div className="space-y-4 p-4">
        <div className="h-8 w-64 animate-pulse rounded bg-muted" />
        <div className="h-96 w-full animate-pulse rounded bg-muted" />
      </div>
    );
  }

  // 기존 파이프라인 ID가 있으나 에러(404 등)이거나, 애초에 숫자로 변환 불가능한 ID(#544)인 경우:
  // 존재하지 않는 페이지 안내. isInvalidId는 pipelineId를 undefined로 정규화시켜 usePipeline
  // 쿼리 자체가 실행되지 않으므로(enabled:!!id), pipelineError만으로는 잡히지 않아 별도로 합류시킨다.
  // 공용 「찾을 수 없음」 안내(제목 h1)로 그린다.
  // 404·잘못된 id 만 「찾을 수 없음」, 서버 오류·권한 없음·네트워크 끊김 등은 다시 시도할 수 있는 조회 실패 화면 (WD-1228)
  // 데이터가 이미 있으면(저장 뒤 재조회 실패 등) 실패 화면으로 바꾸지 않는다 — 저장 안 한 편집을 잃지 않게 (WD-1233)
  if ((pipelineError && !pipelineData) || isInvalidId) {
    return (
      <ResourceEntryFailure
        icon={GitBranch}
        noun="파이프라인"
        notFoundMessage="파이프라인을 찾을 수 없습니다."
        query={pipelineResult}
        notFound={isInvalidId}
        onBackToList={() => navigate('/pipelines')}
      />
    );
  }

  // 페이지 식별을 위한 시멘틱 h1 — WCAG 2.4.6 (Headings and Labels) 준수.
  // EditorHeader 내부 파이프라인 이름은 input/span 으로만 렌더되어 heading 의미가 없으므로,
  // 신규 생성("새 파이프라인")과 편집(파이프라인 이름) 모두를 sr-only h1로 보강하여 스크린리더에 노출한다.
  // 보이는 글자가 없는 옛 이름은 읽을 것이 없으므로 이름이 없을 때와 같은 대체 이름을 쓴다(WD-2072).
  const existingHeadingText = isPipelineNameBlank(state.name) ? '파이프라인 편집' : state.name;
  const headingText = pipelineId ? existingHeadingText : '새 파이프라인';

  // 개요 패널 공용 클래스(WD-919) — 저장 후 <TabsContent> 와 저장 전 일반 <div> 가 같은 테두리·라운드·스크롤·반응형 배치를 쓴다.
  // rounded-md 는 <TabsContent> 기본 클래스(tabs.tsx)의 상단 6px 라운드다 — 저장 후엔 twMerge 가 기본값과 중복을 잡아
  // 출력이 그대로이고, 저장 전 일반 <div> 에서는 이걸 빼면 상단 모서리가 각져 화면이 달라지므로 공용 상수에 함께 둔다.
  // 모바일(375px)에서 캔버스 width=0px 붕괴 방지: 모바일은 세로 스택(flex-col), lg+ 에서 가로 배치(flex-row).
  // 좁은 화면에서는 실행 상세(WD-309)처럼 캔버스를 위(고정 높이)·설정 패널을 아래(내용 높이)로 쌓고 전체를 세로 스크롤한다 —
  // 캔버스가 남은 높이를 다 차지하면 패널이 화면 맨 아래 118px 에 갇혀 SQL·데이터셋 칸을 한두 줄씩만 보며 고쳐야 했다(WD-456).
  const overviewPanelClassName =
    'flex-1 flex flex-col min-h-0 overflow-y-auto lg:flex-row lg:overflow-hidden mt-0 border rounded-md rounded-b-lg';

  // 개요 본문(캔버스 + 스텝 설정 패널)을 한 곳에 둔다(WD-919) — 저장 전 <div> 와 저장 후 <TabsContent> 두 갈래가
  // 같은 마크업을 그리게 해 중복을 막는다.
  const overviewPanelBody = (
    <>
      {/* Canvas: 가로 배치 시 남은 너비, 세로 배치(모바일) 시 320px 고정 높이 */}
      <div className="h-[320px] shrink-0 min-w-0 lg:h-auto lg:flex-1 lg:shrink">
        <PipelineCanvas
          state={state}
          dispatch={editorDispatch}
          readOnly={editLocked}
          onInsertFocusSettled={handleInsertFocusSettled}
        />
      </div>

      {/* Right panel — 숫자 칸 무효 원문 보관소를 내려 준다(스텝 범위로 좁히는 것은 패널이 한다) (WD-906 후속) */}
      <IntegerDraftContext.Provider value={integerDraftStore}>
        {/* 지연 중(panelPending)에는 패널을 흐리게·조작 불가(inert)로 둔다 — 이전 스텝 칸에 타이핑이 들어가지 않게(WD-1292).
            contents 라 레이아웃은 그대로이고(contents 박스는 opacity 가 안 먹어) 자식 루트에 흐림을 건다 */}
        <div
          data-testid="step-config-panel-region"
          className={panelPending ? 'contents [&>*]:opacity-60' : 'contents'}
          inert={panelPending}
          aria-busy={panelPending || undefined}
          ref={panelRegionRef}
          onFocus={(event) => {
            panelFocusDroppedRef.current = false;
            lastPanelFocusRef.current = event.target instanceof HTMLElement ? event.target : null;
          }}
          onBlur={handlePanelRegionBlur}
        >
        <StepConfigPanel
          state={state}
          selectedStepId={panelStepId}
          dispatch={dispatch}
          readOnly={editLocked}
          nameInputRef={setStepNameInput}
          datasets={datasetOptions}
          datasetsLoaded={allDatasets !== undefined}
          pipelineInfo={pipelineInfo}
          pipelineId={pipelineId}
          serverSteps={pipelineData?.steps}
        />
        </div>
      </IntegerDraftContext.Provider>
    </>
  );

  return (
    <div className="h-[calc(100vh-64px)] w-full overflow-hidden flex flex-col">
      <h1 ref={headingRef} tabIndex={-1} className="sr-only">
        {headingText}
      </h1>
      {/* 탭 제목에 서버에서 불러온 저장된 이름을 붙인다 (WD-534) */}
      {/* 보이는 글자가 없는 옛 이름은 넘기지 않아 탭 제목이 빈 이름으로 시작하지 않게 한다(WD-2072) */}
      <DetailPageTitle name={isPipelineNameBlank(pipelineData?.name ?? '') ? null : pipelineData?.name} />

      {/* 미저장 변경사항 이탈 가드 다이얼로그 (#550) — 사이드바 링크 클릭/뒤로가기/새로고침 가로채기 */}
      {unsavedChangesDialog}

      {/* 미저장 변경사항 취소 확인 다이얼로그 (#132) — isDirty 상태에서 취소 버튼 클릭 시 표시 */}
      <AlertDialog open={showCancelConfirm} onOpenChange={setShowCancelConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>변경사항을 취소하시겠습니까?</AlertDialogTitle>
            <AlertDialogDescription>
              저장하지 않은 변경사항이 모두 사라집니다. 이 작업은 되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>계속 편집</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmCancel}>변경사항 취소</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* 편집 충돌 안내 창(WD-353) — 저장이 409 EDIT_CONFLICT 로 거부되면 뜬다 */}
      <EditConflictDialog
        open={editConflict}
        onOpenChange={(open) => {
          if (!open) dismissEditConflict();
        }}
        resourceLabel="파이프라인"
        onCloseAutoFocus={handleConflictCloseAutoFocus}
        onReload={handleReloadLatest}
        onOverwrite={handleOverwrite}
        pending={isSaving || isReloading}
      />
      {/* 실행 취소 확인 창(WD-153) — 행 클릭 이동과 섞이지 않도록 목록 밖 페이지 수준에 하나만 둔다 */}
      <CancelExecutionDialog
        open={cancelTargetExecId !== null}
        onOpenChange={(open) => {
          if (!open) setCancelTargetExecId(null);
        }}
        onConfirm={handleConfirmCancelExecution}
        executionId={cancelTargetExecId}
        onCloseAutoFocus={handleCancelDialogCloseAutoFocus}
      />
      {/* 상위 경로 표시용 breadcrumb (#101) — 캔버스가 화면을 가득 채우는 에디터에서도 위치 인지를 돕는다 */}
      <div className="px-4 pt-3">
        <Breadcrumb
          items={[
            { label: '파이프라인', to: '/pipelines' },
            { label: headingText },
          ]}
        />
      </div>
      {/* Header */}
      <EditorHeader
        state={state}
        dispatch={dispatch}
        readOnly={readOnly}
        isEditing={isEditing}
        executionId={executionId}
        canRerun={canRerun}
        onSave={handleSave}
        saveButtonRef={saveButtonRef}
        onCancelEdit={handleCancelEdit}
        onEdit={() => {
          // 취소가 돌아갈 스텝 자리를 수정 시작 시점으로 기억한다(WD-1969)
          beginEdit();
          setIsEditing(true);
        }}
        onExecute={handleExecute}
        onRerun={handleRerun}
        rerunDefinitionChanged={definitionChangedSinceRun}
        cancelState={executionData ? getExecutionCancelState(executionData) : 'hidden'}
        onCancelExecution={(button) => executionData && openCancelDialog(executionData.id, button)}
        isCancelling={executionId !== undefined && cancellingExecutionIds.includes(executionId)}
        headingRef={headingRef}
        isSaving={isSaving}
        isExecuting={executeMutation.isPending}
        pipelineId={state.pipelineId}
      />

      {/* 서버 저장 거절 사유 (WD-1503, WD-1491 선례) — 잠깐뿐인 토스트가 사라진 뒤에도 헤더 아래 한 줄로 남는 role=alert 안내.
          사유 없는 실패는 saveError 가 빈 문자열이라 일반 문구만 남고, 409 편집 충돌은 충돌 창(WD-353)이 담당해 이 자리를 쓰지 않는다. */}
      {saveError !== null && (
        <p role="alert" className="mx-4 mb-2 text-sm text-destructive">
          파이프라인 저장에 실패했습니다.{saveError ? ` ${saveError}` : ''}
        </p>
      )}

      {/* 개요 헤더 아래 실행 상태 줄(WD-1549) — 개요 탭에서만 그린다(범위: 「개요 탭 헤더 아래」).
          execution 이 undefined 면 컴포넌트 자신이 null 을 돌려, 실행 전·요청 실패 때는 자리만 남지 않는다. */}
      {pipelineId && activeTab === 'overview' && (
        <ExecutionStatusLine execution={liveExecution.data} onDismiss={() => setLiveExecId(null)} />
      )}

      {/* Main content with tabs */}
      {/* 저장 전(/pipelines/new)에는 탭 목록이 없으므로 탭 목록·패널을 그리지 않는다(WD-919) — 표시는 지금과 같게 */}
      {pipelineId ? (
        <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 flex flex-col min-h-0">
          <TabsList className="border-b justify-start px-4 shrink-0">
            <TabsTrigger
              value="overview"
              {...guardTab('overview')}
              onPointerDown={() => {
                if (executionId) {
                  navigate(`/pipelines/${pipelineId}`);
                }
              }}
            >
              개요
            </TabsTrigger>
            <TabsTrigger
              value="triggers"
              {...guardTab('triggers')}
              onPointerDown={() => {
                if (executionId) {
                  navigate(`/pipelines/${pipelineId}`);
                }
              }}
            >
              트리거
            </TabsTrigger>
            <TabsTrigger
              value="executions"
              {...guardTab('executions')}
              onPointerDown={() => {
                if (executionId) {
                  navigate(`/pipelines/${pipelineId}`);
                }
              }}
            >
              실행 이력
            </TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className={overviewPanelClassName}>{overviewPanelBody}</TabsContent>

          <TabsContent value="triggers" className="flex-1 overflow-hidden mt-0 border rounded-b-lg">
            <TriggerTab pipelineId={pipelineId} />
          </TabsContent>

          <TabsContent value="executions" className="flex-1 overflow-hidden mt-0 border rounded-b-lg">
            {/* 배너는 ScrollArea 밖(위)에 둬 길게 내려 본 목록에서도 보인다 — 빈 목록·표 분기가 한 곳을 공유한다(WD-1203 리뷰) */}
            <div className="flex h-full flex-col">
            {staleExecutionsBanner}
            {executionId && (
              <StaleExecutionBanner
                key={executionId}
                stale={isExecutionRefetchError && !executionUnavailable}
                onRetry={refetchExecution}
                headingRef={headingRef}
              />
            )}
            {executionId && executionData ? (
              /*
                실행 상세 뷰: 캔버스 + 사이드패널. lg+ 는 가로 배치, 좁은 화면(모바일)은 DAG 를 위(고정 높이)·패널을 아래로
                쌓고 전체를 세로 스크롤한다 — 가로 배치면 400px 패널이 화면을 다 차지해 DAG 가 폭 0 이 되었다(WD-309).
              */
              <div className="flex-1 flex flex-col min-h-0 overflow-y-auto lg:flex-row lg:overflow-hidden">
                <div className="h-[320px] shrink-0 min-w-0 lg:h-auto lg:flex-1 lg:shrink">
                  <PipelineCanvas
                    state={state}
                    dispatch={dispatch}
                    readOnly={true}
                    executionData={executionData}
                  />
                </div>
                <ExecutionStepPanel
                  execution={executionData}
                  selectedStep={
                    selectedEditorStep ? { id: selectedEditorStep.id, name: selectedEditorStep.name } : undefined
                  }
                  onClose={() => dispatch({ type: 'SELECT_STEP', payload: { tempId: null } })}
                  /* 서버가 준 저장된 정의 — 편집 중인 미저장 상태가 아니라 저장본에서 출력 데이터셋 이름을 찾는다(WD-209) */
                  pipelineSteps={executionPipeline?.steps}
                  definitionChanged={definitionChangedSinceRun}
                />
              </div>
            ) : showExecutionsError ? (
              /* 조회 실패는 「기록 없음」과 구분해 알리고 다시 받게 한다(WD-884 리뷰 후속) — 트리거 탭 조회 실패(WD-244)와 같은 role=alert·아이콘 모양. */
              <div role="alert" className="flex flex-col items-center justify-center flex-1 min-h-0 px-4 text-center">
                <History className="h-12 w-12 text-muted-foreground/30 mb-4" aria-hidden="true" />
                <p className="text-muted-foreground text-sm">
                  {extractApiError(executionsError, executionsErrorFallback)}
                </p>
                <div className="mt-3 flex gap-2">
                  {!executionsNotFound && (
                    <Button variant="outline" size="sm" disabled={isRetryingExecutions} onClick={retryExecutions}>
                      다시 시도
                    </Button>
                  )}
                  {/* 뒤쪽 페이지가 실패하면 표·페이지 나눔이 사라져 같은 페이지만 다시 받게 된다 — 첫 페이지로 나갈 길을 둔다 */}
                  {executionPage > 0 && (
                    <Button variant="outline" size="sm" onClick={() => setExecutionPage(0)}>
                      첫 페이지로
                    </Button>
                  )}
                </div>
              </div>
            ) : !executions || executions.length === 0 ? (
              /* 빈 상태 안내(WD-884) — 한 줄만 보이던 것을 트리거 탭 빈 상태와 같은 모양(아이콘+상태+다음 행동)으로 맞춘다.
                 실행 권한이 없으면 헤더의 「실행」 버튼이 숨겨지므로(WD-219) 그 버튼을 가리키는 문구 대신
                 기록이 쌓이는 때를 안내한다. 트리거 쓰기 권한이 없으면 트리거 추가 안내도 뺀다. */
              <div className="flex flex-col items-center justify-center flex-1 min-h-0 px-4 text-center">
                <History className="h-12 w-12 text-muted-foreground/30 mb-4" aria-hidden="true" />
                <p className="text-muted-foreground text-sm">실행 기록이 없습니다.</p>
                {/* 다음 행동 안내는 빈 결과가 확인됐을 때만(isConfirmedEmpty, WD-884) */}
                {isConfirmedEmpty && (
                  <p className="text-muted-foreground text-xs mt-1">
                    {runHint}
                  </p>
                )}
              </div>
            ) : (
              <ScrollArea className="min-h-0 flex-1">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-16">#ID</TableHead>
                      <TableHead>상태</TableHead>
                      <TableHead>트리거</TableHead>
                      <TableHead>실행자</TableHead>
                      <TableHead>시작시간</TableHead>
                      <TableHead>소요시간</TableHead>
                      {/* 진행 중 실행의 「실행 취소」 버튼 열(WD-153) — 화면에는 머리글 글자를 보이지 않고 보조기기에만 알린다 */}
                      <TableHead className="w-32">
                        <span className="sr-only">작업</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {executions.map((exec: PipelineExecutionResponse) => (
                      <TableRow
                        key={exec.id}
                        className="cursor-pointer hover:bg-muted/50"
                        // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290)
                        {...rowClickProps(`/pipelines/${state.pipelineId}/executions/${exec.id}`, navigate)}
                      >
                        <TableCell className="font-mono text-xs">
                          {/* 키보드 접근성(WD-436): 행 클릭은 마우스로만 열리므로 실행 번호를 실행 상세 링크로 둔다 — Tab 으로 닿고
                              Enter 로 열린다. 링크 이름은 번호 그대로 둔다(칸 이름이 바뀌지 않게 — 「ID」 열 머리글이 함께 읽힌다).
                              클릭은 행 onClick 과 겹쳐 두 번 이동하지 않게 번지지 않게 막는다. */}
                          <RouterLink
                            to={`/pipelines/${state.pipelineId}/executions/${exec.id}`}
                            className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {exec.id}
                          </RouterLink>
                        </TableCell>
                        <TableCell>
                          <Badge variant={getStatusBadgeVariant(exec.status)}>
                            {getStatusLabel(exec.status)}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                            {exec.triggeredBy === 'SCHEDULE' && <><Clock className="h-3 w-3" />스케줄</>}
                            {exec.triggeredBy === 'API' && <><Code className="h-3 w-3" />API</>}
                            {exec.triggeredBy === 'PIPELINE_CHAIN' && <><Link className="h-3 w-3" />연쇄</>}
                            {exec.triggeredBy === 'WEBHOOK' && <><Globe className="h-3 w-3" />웹훅</>}
                            {exec.triggeredBy === 'DATASET_CHANGE' && <><Database className="h-3 w-3" />데이터 변경</>}
                            {(!exec.triggeredBy || exec.triggeredBy === 'MANUAL') && <><User className="h-3 w-3" />수동</>}
                          </span>
                        </TableCell>
                        <TableCell className="text-sm">{exec.executedBy}</TableCell>
                        <TableCell className="text-sm">{formatDate(exec.startedAt)}</TableCell>
                        <TableCell className="text-sm">
                          <DurationText
                            startedAt={exec.startedAt}
                            completedAt={exec.completedAt}
                            running={exec.status === 'RUNNING'}
                          />
                        </TableCell>
                        <TableCell className="text-right">
                          <ExecutionRowCancelButton
                            state={canExecutePipeline ? getExecutionCancelState(exec) : 'hidden'}
                            pending={cancellingExecutionIds.includes(exec.id)}
                            executionId={exec.id}
                            headingRef={headingRef}
                            onClick={(button) => openCancelDialog(exec.id, button)}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {/* 실행 이력 페이지 나눔·총 건수(WD-532) — 한 페이지만 그려 이력이 쌓여도 표가 끝없이 길어지지 않는다. */}
                <SimplePagination
                  page={executionPage}
                  totalPages={executionPageData?.totalPages ?? 0}
                  totalElements={executionPageData?.totalElements}
                  pageSize={executionPageData?.size}
                  onPageChange={setExecutionPage}
                />
              </ScrollArea>
            )}
            </div>
          </TabsContent>
        </Tabs>
      ) : (
        // 저장 전에는 탭 목록이 없으므로 탭 패널 역할을 주지 않는다(WD-919) — 표시는 지금과 같게
        <div className={overviewPanelClassName}>{overviewPanelBody}</div>
      )}
    </div>
  );
}

/**
 * 실행 이력 행의 「실행 취소」 버튼(WD-153) — 진행 중(PENDING/RUNNING) 실행에만 보인다.
 * 행 전체가 상세 이동 링크라 클릭 전파를 막아야 버튼을 눌렀을 때 상세로 넘어가지 않는다.
 * 취소 요청이 이미 기록됐으면 「취소 요청됨」으로 잠가 표시한다(실행기가 멈출 때까지 다시 보내지 않게).
 * 잠금은 disabled 가 아니라 aria-disabled(PendingButton) — 누른 버튼의 초점을 지킨다(WD-2020).
 * 잠긴(「취소 요청됨」·「취소 중…」) 상태의 클릭이 행으로 번져 상세로 이동하지 않게 버튼을 span 으로 감싼다(WD-1441).
 * 실행이 끝나 초점이 있던 버튼이 사라지면 그 행의 실행 번호 링크로 초점을 옮긴다(WD-2020).
 */
function ExecutionRowCancelButton({
  state,
  pending,
  executionId,
  headingRef,
  onClick,
}: {
  state: ReturnType<typeof getExecutionCancelState>;
  pending: boolean;
  executionId: number;
  /** 행을 찾지 못할 때 초점을 받을 화면 제목 */
  headingRef: React.RefObject<HTMLElement | null>;
  onClick: (button: HTMLButtonElement) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const removedFocus = useRemovedItemFocus({
    selector: '[data-cancel-execution]',
    fallbackFocusRef: () => boxRef.current?.closest('tr')?.querySelector('a') ?? headingRef.current,
    preventScroll: true,
  });
  const locked = state === 'requested' || pending;
  return (
    // 버튼이 사라져도 남아 초점을 지켜보는 상자 — contents 라 칸의 배치에는 끼어들지 않는다
    <div ref={boxRef} className="contents" {...removedFocus}>
      {state !== 'hidden' && (
        // WD-1441: 이벤트가 닿는 바깥 span 에서 왼쪽 클릭(onClick)을 끊어 행 이동을 막는다. onAuxClick 은 예방용이다 — 지금 행은 click 만
        // 듣지만 가운데 클릭을 새 탭으로 여는 행 클릭 판정(WD-1290)이 들어오면 같은 누수가 생기므로 미리 막는다. cursor-default 는 행의
        // cursor-pointer 가 상속돼 눌러도 아무 일 없는 잠긴 버튼 위에서 손가락 모양이 뜨지 않게 한다 — 활성 버튼은 Button 자체
        // 커서(손가락)를 그대로 쓰도록 잠겼을 때만 붙인다(WD-1441 리뷰 후속).
        <span className={locked ? 'inline-flex cursor-default' : 'inline-flex'} onClick={(e) => e.stopPropagation()} onAuxClick={(e) => e.stopPropagation()}>
          <PendingButton
            data-cancel-execution
            variant="outline"
            size="sm"
            aria-haspopup="dialog"
            pending={locked}
            onKeyDown={ignoreEnterRepeat}
            aria-label={
              state === 'requested'
                ? `실행 #${executionId} 취소 요청됨`
                : pending
                  ? `실행 #${executionId} 취소 중`
                  : `실행 #${executionId} 실행 취소`
            }
            onClick={(e) => {
              e.stopPropagation();
              onClick(e.currentTarget);
            }}
          >
            <Ban className="h-3.5 w-3.5" />
            {state === 'requested' ? '취소 요청됨' : pending ? '취소 중…' : '실행 취소'}
          </PendingButton>
        </span>
      )}
    </div>
  );
}
